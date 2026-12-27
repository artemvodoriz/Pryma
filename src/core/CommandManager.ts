import { scheduleCompressHistoryStep } from "./historySerializer";
import type { DocumentStore } from "./DocumentStore";
import type { EventBus } from "./EventBus";
import type {
  Command,
  HistoryEntry,
  PixelPatch,
  SerializedHistoryData,
  SerializedHistoryStep,
} from "./types";

const DEFAULT_MAX_HISTORY = 50;

export interface HistorySnapshot {
  stack: Command[];
  currentIndex: number;
}

/**
 * Unified Undo/Redo command stack supporting dirtyRect pixel patches
 * and structural document operations.
 */
export class CommandManager {
  private stack: Command[] = [];
  private currentIndex = -1;
  private maxHistory: number;
  private serializedHistoryLimit = 20;
  private captureStepFn: ((id: string, label: string) => SerializedHistoryStep | null) | null = null;
  private syncCacheFn: (() => void) | null = null;

  constructor(
    private readonly events: EventBus,
    maxHistory = DEFAULT_MAX_HISTORY
  ) {
    this.maxHistory = Math.max(10, Math.min(500, Math.round(maxHistory)));
  }

  bindDocumentHooks(
    captureStep: (id: string, label: string) => SerializedHistoryStep | null,
    syncCache: () => void
  ): void {
    this.captureStepFn = captureStep;
    this.syncCacheFn = syncCache;
  }

  setSerializedHistoryLimit(limit: number): void {
    const next = Math.max(0, Math.min(50, Math.round(limit)));
    const wasZero = this.serializedHistoryLimit === 0;
    this.serializedHistoryLimit = next;
    this.pruneSerializedDeltas();
    if (wasZero && next > 0) {
      this.syncCacheFn?.();
    } else if (next === 0) {
      this.syncCacheFn?.();
    }
  }

  getSerializedHistoryLimit(): number {
    return this.serializedHistoryLimit;
  }

  private pruneSerializedDeltas(): void {
    if (this.serializedHistoryLimit <= 0) {
      for (const cmd of this.stack) {
        cmd.serializedDelta = undefined;
      }
      return;
    }
    const cutoff = Math.max(0, this.stack.length - this.serializedHistoryLimit);
    for (let i = 0; i < cutoff; i++) {
      this.stack[i].serializedDelta = undefined;
    }
  }

  setMaxHistory(max: number): void {
    this.maxHistory = Math.max(10, Math.min(500, Math.round(max)));
    if (this.stack.length > this.maxHistory) {
      const drop = this.stack.length - this.maxHistory;
      this.stack = this.stack.slice(drop);
      this.currentIndex = Math.max(-1, this.currentIndex - drop);
      this.emitHistoryChanged();
    }
  }

  execute(command: Command): void {
    command.execute();
    this.pushExecuted(command);
  }

  /**
   * Records a command that has already been applied interactively
   * (e.g., at the end of a brush stroke on pointerup).
   */
  pushExecuted(command: Command): void {
    if (this.currentIndex < this.stack.length - 1) {
      this.stack = this.stack.slice(0, this.currentIndex + 1);
    }

    if (this.serializedHistoryLimit > 0 && !command.serializedDelta && this.captureStepFn) {
      const step = this.captureStepFn(command.id, command.label);
      if (step) {
        command.serializedDelta = step;
        scheduleCompressHistoryStep(step);
      }
    }

    this.stack.push(command);
    if (this.stack.length > this.maxHistory) {
      this.stack.shift();
    } else {
      this.currentIndex++;
    }
    this.pruneSerializedDeltas();

    this.emitHistoryChanged();
  }

  undo(): boolean {
    if (!this.canUndo()) return false;
    const command = this.stack[this.currentIndex];
    command.undo();
    this.currentIndex--;
    this.syncCacheFn?.();
    this.emitHistoryChanged();
    return true;
  }

  /**
   * Undoes and drops the latest command if it matches the given id,
   * leaving no redo entry behind (e.g. when cancelling a live paste transform).
   */
  undoAndDiscard(commandId: string): boolean {
    if (!this.canUndo()) return false;
    const command = this.stack[this.currentIndex];
    if (command.id !== commandId) return false;
    command.undo();
    this.stack.pop();
    this.currentIndex--;
    this.syncCacheFn?.();
    this.emitHistoryChanged();
    return true;
  }

  redo(): boolean {
    if (!this.canRedo()) return false;
    this.currentIndex++;
    const command = this.stack[this.currentIndex];
    command.execute();
    this.syncCacheFn?.();
    this.emitHistoryChanged();
    return true;
  }

  /**
   * Jumps directly to a target history index (-1 means initial state).
   */
  jumpTo(targetIndex: number): void {
    const clamped = Math.max(-1, Math.min(targetIndex, this.stack.length - 1));
    while (this.currentIndex > clamped) {
      this.stack[this.currentIndex].undo();
      this.currentIndex--;
    }
    while (this.currentIndex < clamped) {
      this.currentIndex++;
      this.stack[this.currentIndex].execute();
    }
    this.syncCacheFn?.();
    this.emitHistoryChanged();
  }

  canUndo(): boolean {
    return this.currentIndex >= 0;
  }

  canRedo(): boolean {
    return this.currentIndex < this.stack.length - 1;
  }

  getIndex(): number {
    return this.currentIndex;
  }

  getEntries(): HistoryEntry[] {
    return this.stack.map((cmd) => ({ id: cmd.id, label: cmd.label }));
  }

  clear(): void {
    this.stack = [];
    this.currentIndex = -1;
    this.emitHistoryChanged();
  }

  snapshot(): HistorySnapshot {
    return {
      stack: [...this.stack],
      currentIndex: this.currentIndex,
    };
  }

  restore(snap: HistorySnapshot): void {
    this.stack = [...snap.stack];
    this.currentIndex = snap.currentIndex;
    this.syncCacheFn?.();
    this.emitHistoryChanged();
  }

  exportSerialized(maxStates: number): SerializedHistoryData | undefined {
    const limit = Math.max(1, Math.min(50, Math.round(maxStates)));
    if (this.stack.length === 0) return undefined;
    const start = Math.max(0, this.stack.length - limit);
    const slice = this.stack.slice(start);
    const steps: SerializedHistoryStep[] = [];
    for (const cmd of slice) {
      if (cmd.serializedDelta) {
        steps.push(cmd.serializedDelta);
      }
    }
    if (steps.length === 0) return undefined;
    const adjustedIdx = Math.max(
      -1,
      Math.min(steps.length - 1, this.currentIndex - start)
    );
    return { index: adjustedIdx, steps };
  }

  private emitHistoryChanged(): void {
    this.events.emit("history:changed", {
      index: this.currentIndex,
      length: this.stack.length,
      canUndo: this.canUndo(),
      canRedo: this.canRedo(),
    });
  }
}

/**
 * Creates a dirtyRect-based command for raster edits (pencil, eraser, bucket, move).
 */
export function createPixelEditCommand(
  doc: DocumentStore,
  label: string,
  patch: PixelPatch
): Command {
  return {
    id: crypto.randomUUID(),
    label,
    execute(): void {
      doc.applyPixelPatch(patch.layerId, patch.rect, patch.after);
    },
    undo(): void {
      doc.applyPixelPatch(patch.layerId, patch.rect, patch.before);
    },
  };
}
