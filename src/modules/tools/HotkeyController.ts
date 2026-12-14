import type { ToolId } from "../../core";

const SPRING_HOLD_MS = 250;

const KEY_TO_TOOL: Record<string, ToolId> = {
  KeyB: "pencil",
  KeyE: "eraser",
  KeyA: "airbrush",
  KeyG: "bucket",
  KeyI: "eyedropper",
  KeyV: "move",
  KeyM: "marquee",
  KeyL: "lasso",
  KeyC: "crop",
  KeyZ: "zoom",
};

export interface HotkeyCallbacks {
  getActiveTool(): ToolId;
  setActiveTool(toolId: ToolId, temporary: boolean): void;
  stepBrushSize(delta: number): void;
  getToolForKeyCode?(code: string): ToolId | null;
  matchesBrushDec?(e: KeyboardEvent): boolean;
  matchesBrushInc?(e: KeyboardEvent): boolean;
}

/**
 * Unified Spring-Loaded hotkey controller:
 * - Short tap (< 250ms, no pointer action): permanently switches tool.
 * - Hold (>= 250ms or pointer action performed while held): temporarily switches
 *   and restores previous tool on keyup.
 * - Space always acts as temporary Hand tool.
 * - Alt temporarily switches to Eyedropper while using drawing tools.
 */
export class HotkeyController {
  private heldCode: string | null = null;
  private previousTool: ToolId | null = null;
  private pressTime = 0;
  private actionUsed = false;
  private altEyedropperActive = false;
  private isTransforming = false;

  private readonly onKeyDownBound: (e: KeyboardEvent) => void;
  private readonly onKeyUpBound: (e: KeyboardEvent) => void;
  private readonly onBlurBound: () => void;

  constructor(private readonly callbacks: HotkeyCallbacks) {
    this.onKeyDownBound = (e) => this.handleKeyDown(e);
    this.onKeyUpBound = (e) => this.handleKeyUp(e);
    this.onBlurBound = () => this.releaseAll();

    window.addEventListener("keydown", this.onKeyDownBound);
    window.addEventListener("keyup", this.onKeyUpBound);
    window.addEventListener("blur", this.onBlurBound);
  }

  markActionUsed(): void {
    if (this.heldCode !== null) {
      this.actionUsed = true;
    }
  }

  setTransforming(active: boolean): void {
    this.isTransforming = active;
  }

  dispose(): void {
    window.removeEventListener("keydown", this.onKeyDownBound);
    window.removeEventListener("keyup", this.onKeyUpBound);
    window.removeEventListener("blur", this.onBlurBound);
  }

  private handleKeyDown(e: KeyboardEvent): void {
    if (this.isInputFocused(e.target)) return;

    // Brush size shortcuts [ and ]
    const isDec = this.callbacks.matchesBrushDec
      ? this.callbacks.matchesBrushDec(e)
      : e.code === "BracketLeft" && !e.ctrlKey && !e.metaKey;
    if (isDec) {
      e.preventDefault();
      this.callbacks.stepBrushSize(-1);
      return;
    }
    const isInc = this.callbacks.matchesBrushInc
      ? this.callbacks.matchesBrushInc(e)
      : e.code === "BracketRight" && !e.ctrlKey && !e.metaKey;
    if (isInc) {
      e.preventDefault();
      this.callbacks.stepBrushSize(1);
      return;
    }

    if (e.repeat) return;

    // Cancel Alt Eyedropper if Ctrl (Ctrl+Opt brush resize) or Meta (Opt+Cmd layer pick) is pressed
    if (
      (e.code === "ControlLeft" ||
        e.code === "ControlRight" ||
        e.code === "MetaLeft" ||
        e.code === "MetaRight") &&
      this.altEyedropperActive &&
      this.previousTool
    ) {
      const restore = this.previousTool;
      this.altEyedropperActive = false;
      this.previousTool = null;
      this.callbacks.setActiveTool(restore, false);
      return;
    }

    // Alt temporary Eyedropper for drawing tools (only when Ctrl/Meta are not held)
    if (
      (e.code === "AltLeft" || e.code === "AltRight") &&
      this.heldCode === null &&
      !e.ctrlKey &&
      !e.metaKey
    ) {
      const current = this.callbacks.getActiveTool();
      if (
        current === "pencil" ||
        current === "eraser" ||
        current === "airbrush" ||
        current === "bucket"
      ) {
        e.preventDefault();
        this.altEyedropperActive = true;
        this.previousTool = current;
        this.callbacks.setActiveTool("eyedropper", true);
      }
      return;
    }

    if (e.ctrlKey || e.metaKey || e.altKey) return;

    const mapped = this.callbacks.getToolForKeyCode
      ? this.callbacks.getToolForKeyCode(e.code)
      : KEY_TO_TOOL[e.code];
    if (!mapped) return;

    if (this.isTransforming && e.code !== "KeyZ") {
      return;
    }

    if (this.heldCode !== null) return;

    const current = this.callbacks.getActiveTool();
    if (mapped === current) return;

    this.heldCode = e.code;
    this.previousTool = current;
    this.pressTime = performance.now();
    this.actionUsed = false;

    this.callbacks.setActiveTool(mapped, true);
  }

  private handleKeyUp(e: KeyboardEvent): void {
    if (e.code === "AltLeft" || e.code === "AltRight") {
      if (this.altEyedropperActive && this.previousTool) {
        const restore = this.previousTool;
        this.altEyedropperActive = false;
        this.previousTool = null;
        this.callbacks.setActiveTool(restore, false);
      }
      return;
    }

    if (this.heldCode !== e.code) return;

    const elapsed = performance.now() - this.pressTime;
    const isSpring =
      this.isTransforming ||
      this.actionUsed ||
      elapsed >= SPRING_HOLD_MS;

    const restore = this.previousTool;
    const targetTool = this.callbacks.getActiveTool();

    this.heldCode = null;
    this.previousTool = null;
    this.actionUsed = false;

    if (isSpring && restore) {
      this.callbacks.setActiveTool(restore, false);
    } else {
      // Lock in permanent switch
      this.callbacks.setActiveTool(targetTool, false);
    }
  }

  private releaseAll(): void {
    if ((this.heldCode !== null || this.altEyedropperActive) && this.previousTool) {
      const restore = this.previousTool;
      this.heldCode = null;
      this.altEyedropperActive = false;
      this.previousTool = null;
      this.actionUsed = false;
      this.callbacks.setActiveTool(restore, false);
    }
  }

  private isInputFocused(target: EventTarget | null): boolean {
    if (!(target instanceof HTMLElement)) return false;
    const tag = target.tagName;
    return (
      tag === "INPUT" ||
      tag === "TEXTAREA" ||
      tag === "SELECT" ||
      target.isContentEditable
    );
  }
}
