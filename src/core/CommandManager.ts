import type { DocumentStore } from "./DocumentStore";
import type { EventBus } from "./EventBus";
import type { Command, HistoryEntry, PixelPatch } from "./types";

const DEFAULT_MAX_HISTORY = 100;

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

  constructor(
    private readonly events: EventBus,
    private readonly maxHistory = DEFAULT_MAX_HISTORY
  ) {}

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

    this.stack.push(command);
    if (this.stack.length > this.maxHistory) {
      this.stack.shift();
    } else {
      this.currentIndex++;
    }

    this.emitHistoryChanged();
  }

  undo(): boolean {
    if (!this.canUndo()) return false;
    const command = this.stack[this.currentIndex];
    command.undo();
    this.currentIndex--;
    this.emitHistoryChanged();
    return true;
  }

  redo(): boolean {
    if (!this.canRedo()) return false;
    this.currentIndex++;
    const command = this.stack[this.currentIndex];
    command.execute();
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
    this.emitHistoryChanged();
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
