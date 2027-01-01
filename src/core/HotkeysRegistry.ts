import type { EventBus } from "./EventBus";

export type HotkeyCategory =
  | "Tools"
  | "File"
  | "Edit"
  | "Layers"
  | "Selection"
  | "View"
  | "Timeline";

export interface HotkeyActionDef {
  id: string;
  category: HotkeyCategory;
  label: string;
  defaultCombo: string;
  /** Optional single-key code (for spring-loaded tool switching) */
  isTool?: boolean;
  /** Optional module ID if this hotkey belongs to an optional module */
  moduleId?: string;
}

export const HOTKEY_ACTIONS: HotkeyActionDef[] = [
  // Tools
  { id: "tool.pencil", category: "Tools", label: "Pencil", defaultCombo: "KeyB", isTool: true },
  { id: "tool.eraser", category: "Tools", label: "Eraser", defaultCombo: "KeyE", isTool: true },
  { id: "tool.airbrush", category: "Tools", label: "Airbrush", defaultCombo: "KeyA", isTool: true },
  { id: "tool.bucket", category: "Tools", label: "Paint Bucket", defaultCombo: "KeyG", isTool: true },
  { id: "tool.eyedropper", category: "Tools", label: "Eyedropper", defaultCombo: "KeyI", isTool: true },
  { id: "tool.move", category: "Tools", label: "Move", defaultCombo: "KeyV", isTool: true },
  { id: "tool.marquee", category: "Tools", label: "Marquee Select", defaultCombo: "KeyM", isTool: true },
  { id: "tool.lasso", category: "Tools", label: "Lasso", defaultCombo: "KeyL", isTool: true },
  { id: "tool.wand", category: "Tools", label: "Magic Wand", defaultCombo: "KeyW", isTool: true },
  { id: "tool.shapes", category: "Tools", label: "Shapes", defaultCombo: "KeyU", isTool: true },
  { id: "tool.pen", category: "Tools", label: "Pen", defaultCombo: "KeyP", isTool: true },
  { id: "tool.text", category: "Tools", label: "Text", defaultCombo: "KeyT", isTool: true },
  { id: "tool.crop", category: "Tools", label: "Crop", defaultCombo: "KeyC", isTool: true },
  { id: "tool.zoom", category: "Tools", label: "Zoom", defaultCombo: "KeyZ", isTool: true },
  { id: "tool.symmetry", category: "Tools", label: "Symmetry Tool", defaultCombo: "KeyS", moduleId: "mod-symmetry" },
  { id: "tool.brush-dec", category: "Tools", label: "Decrease Brush Size", defaultCombo: "BracketLeft" },
  { id: "tool.brush-inc", category: "Tools", label: "Increase Brush Size", defaultCombo: "BracketRight" },

  // File
  { id: "file.new", category: "File", label: "New Canvas", defaultCombo: "Mod+KeyN" },
  { id: "file.open", category: "File", label: "Open Project", defaultCombo: "Mod+KeyO" },
  { id: "file.save", category: "File", label: "Save", defaultCombo: "Mod+KeyS" },
  { id: "file.save-as", category: "File", label: "Save As", defaultCombo: "Mod+Shift+KeyS" },

  // Edit
  { id: "edit.undo", category: "Edit", label: "Undo", defaultCombo: "Mod+KeyZ" },
  { id: "edit.redo", category: "Edit", label: "Redo", defaultCombo: "Mod+Shift+KeyZ" },
  { id: "edit.transform", category: "Edit", label: "Free Transform", defaultCombo: "Mod+KeyT" },
  { id: "color.swap", category: "Edit", label: "Swap Primary / Secondary Color", defaultCombo: "KeyX" },
  { id: "color.reset", category: "Edit", label: "Reset Colors to Default", defaultCombo: "KeyD" },

  // Layers
  { id: "layers.new-layer", category: "Layers", label: "New Layer", defaultCombo: "Mod+Shift+KeyN" },
  { id: "layers.new-folder", category: "Layers", label: "New Folder", defaultCombo: "Mod+Shift+KeyF" },
  { id: "layers.duplicate", category: "Layers", label: "Duplicate Layer/Folder", defaultCombo: "Mod+KeyD" },
  { id: "layers.merge", category: "Layers", label: "Merge Selected", defaultCombo: "Mod+KeyE" },
  { id: "layers.levels", category: "Layers", label: "Levels Adjustment", defaultCombo: "Mod+KeyL" },
  { id: "layers.levels-last", category: "Layers", label: "Levels (Last Settings)", defaultCombo: "Mod+Alt+KeyL" },
  { id: "layers.hsb", category: "Layers", label: "Hue / Saturation Adjustment", defaultCombo: "Mod+KeyU" },
  { id: "layers.hsb-last", category: "Layers", label: "Hue / Saturation (Last Settings)", defaultCombo: "Mod+Alt+KeyU" },
  { id: "layers.search", category: "Layers", label: "Search / Filter Layers", defaultCombo: "Mod+KeyF" },

  // Selection
  { id: "selection.deselect", category: "Selection", label: "Deselect", defaultCombo: "Escape" },
  { id: "selection.clear", category: "Selection", label: "Clear Selected Pixels", defaultCombo: "Delete" },
  { id: "selection.flip-h", category: "Selection", label: "Flip Selection Horizontal", defaultCombo: "Shift+KeyH" },
  { id: "selection.flip-v", category: "Selection", label: "Flip Selection Vertical", defaultCombo: "Shift+KeyV" },

  // View
  { id: "view.rulers", category: "View", label: "Toggle Rulers", defaultCombo: "Mod+KeyR" },
  { id: "view.guides", category: "View", label: "Toggle Guides", defaultCombo: "Mod+KeyH" },
  { id: "view.flip-h", category: "View", label: "Flip View Horizontal", defaultCombo: "KeyF" },
  { id: "view.flip-v", category: "View", label: "Flip View Vertical", defaultCombo: "Shift+KeyF" },
  { id: "view.preview", category: "View", label: "Toggle Preview Window", defaultCombo: "Mod+Shift+KeyP", moduleId: "mod-preview" },
  { id: "app.settings", category: "View", label: "Open Settings", defaultCombo: "Mod+Comma" },

  // Timeline
  { id: "timeline.prev-frame", category: "Timeline", label: "Previous Frame", defaultCombo: "Comma", moduleId: "mod-timeline" },
  { id: "timeline.next-frame", category: "Timeline", label: "Next Frame", defaultCombo: "Period", moduleId: "mod-timeline" },
];

export const STORAGE_HOTKEYS_KEY = "pryma:hotkeys";
const IS_MAC =
  typeof navigator !== "undefined" && /Mac|iPhone|iPad|iPod/i.test(navigator.platform);

const CODE_LABELS: Record<string, string> = {
  BracketLeft: "[",
  BracketRight: "]",
  Comma: ",",
  Period: ".",
  Slash: "/",
  Backslash: "\\",
  Semicolon: ";",
  Quote: "'",
  Minus: "-",
  Equal: "=",
  Backquote: "`",
  Space: "Space",
  Delete: "Del",
  Backspace: "Backspace",
  Enter: "Enter",
  Escape: "Esc",
  ArrowLeft: "←",
  ArrowRight: "→",
  ArrowUp: "↑",
  ArrowDown: "↓",
};

const MODIFIER_CODES = new Set([
  "ShiftLeft",
  "ShiftRight",
  "ControlLeft",
  "ControlRight",
  "MetaLeft",
  "MetaRight",
  "AltLeft",
  "AltRight",
]);

/**
 * Converts a KeyboardEvent into a canonical hotkey string (e.g. "Mod+Shift+KeyS").
 * Returns null if only modifier keys are pressed.
 */
export function keyboardEventToCombo(e: KeyboardEvent): string | null {
  if (MODIFIER_CODES.has(e.code)) return null;
  if (!e.code) return null;

  const parts: string[] = [];
  if (e.metaKey || e.ctrlKey) parts.push("Mod");
  if (e.altKey) parts.push("Alt");
  if (e.shiftKey) parts.push("Shift");
  parts.push(e.code);
  return parts.join("+");
}

/**
 * Formats a canonical combo string for UI display (e.g. "⌘⇧S" on macOS, "Ctrl+Shift+S" elsewhere).
 */
export function formatHotkeyCombo(combo: string): string {
  if (!combo) return "Unassigned";
  const parts = combo.split("+");
  const keyCode = parts[parts.length - 1];
  const mods = parts.slice(0, -1);

  let keyLabel = CODE_LABELS[keyCode] ?? keyCode;
  if (keyCode.startsWith("Key")) {
    keyLabel = keyCode.slice(3);
  } else if (keyCode.startsWith("Digit")) {
    keyLabel = keyCode.slice(5);
  } else if (keyCode.startsWith("Numpad")) {
    keyLabel = `Num ${keyCode.slice(6)}`;
  }

  if (IS_MAC) {
    const modGlyphs = mods.map((m) =>
      m === "Mod" ? "⌘" : m === "Alt" ? "⌥" : m === "Shift" ? "⇧" : m
    );
    return `${modGlyphs.join("")}${keyLabel}`;
  }
  const modLabels = mods.map((m) => (m === "Mod" ? "Ctrl" : m));
  return [...modLabels, keyLabel].join("+");
}

/**
 * Manages customizable keyboard shortcuts, persistence, and conflict detection.
 */
export class HotkeysRegistry {
  private readonly overrides = new Map<string, string>();
  private readonly defsById = new Map<string, HotkeyActionDef>();

  constructor(private readonly events: EventBus) {
    for (const def of HOTKEY_ACTIONS) {
      this.defsById.set(def.id, def);
    }
    this.load();
  }

  getActions(): HotkeyActionDef[] {
    return HOTKEY_ACTIONS;
  }

  getCombo(actionId: string): string {
    if (this.overrides.has(actionId)) {
      return this.overrides.get(actionId)!;
    }
    return this.defsById.get(actionId)?.defaultCombo ?? "";
  }

  isModified(actionId: string): boolean {
    const def = this.defsById.get(actionId);
    if (!def) return false;
    return this.getCombo(actionId) !== def.defaultCombo;
  }

  setCombo(actionId: string, combo: string): void {
    const def = this.defsById.get(actionId);
    if (!def) return;
    if (combo === def.defaultCombo) {
      this.overrides.delete(actionId);
    } else {
      this.overrides.set(actionId, combo);
    }
    this.save();
    this.events.emit("hotkeys:changed", {});
  }

  resetAction(actionId: string): void {
    if (!this.overrides.has(actionId)) return;
    this.overrides.delete(actionId);
    this.save();
    this.events.emit("hotkeys:changed", {});
  }

  resetAll(): void {
    if (this.overrides.size === 0) return;
    this.overrides.clear();
    this.save();
    this.events.emit("hotkeys:changed", {});
  }

  /**
   * Keeps the current shortcut on `actionId` and resolves conflicts by restoring
   * conflicting actions to their defaults when possible, or unassigning them otherwise.
   */
  keepComboHere(actionId: string): void {
    const combo = this.getCombo(actionId);
    if (!combo) return;
    const conflicts = this.getConflictsFor(actionId);
    if (conflicts.length === 0) return;

    for (const cid of conflicts) {
      const defCombo = this.defsById.get(cid)?.defaultCombo ?? "";
      if (defCombo && defCombo !== combo) {
        this.overrides.delete(cid);
      } else {
        this.overrides.set(cid, "");
      }
    }
    this.save();
    this.events.emit("hotkeys:changed", {});
  }

  /**
   * Returns all other action IDs that share the same non-empty combo.
   */
  getConflictsFor(actionId: string): string[] {
    const combo = this.getCombo(actionId);
    if (!combo) return [];
    const conflicts: string[] = [];
    for (const def of HOTKEY_ACTIONS) {
      if (def.id === actionId) continue;
      if (this.getCombo(def.id) === combo) {
        conflicts.push(def.id);
      }
    }
    return conflicts;
  }

  /**
   * Checks whether `e` matches the configured combo for `actionId`.
   */
  matches(e: KeyboardEvent, actionId: string): boolean {
    const target = this.getCombo(actionId);
    if (!target) return false;
    const actual = keyboardEventToCombo(e);
    return actual === target;
  }

  /**
   * Finds a tool action ID matching a bare key code (no modifiers).
   */
  getToolForBareCode(code: string): string | null {
    for (const def of HOTKEY_ACTIONS) {
      if (!def.isTool) continue;
      if (this.getCombo(def.id) === code) {
        return def.id;
      }
    }
    return null;
  }

  private load(): void {
    try {
      const raw = localStorage.getItem(STORAGE_HOTKEYS_KEY);
      if (!raw) return;
      const parsed = JSON.parse(raw) as Record<string, unknown>;
      for (const [id, val] of Object.entries(parsed)) {
        if (typeof val === "string" && this.defsById.has(id)) {
          this.overrides.set(id, val);
        }
      }
    } catch {
      // Ignore storage errors
    }
  }

  private save(): void {
    try {
      const obj: Record<string, string> = {};
      for (const [id, val] of this.overrides) {
        obj[id] = val;
      }
      localStorage.setItem(STORAGE_HOTKEYS_KEY, JSON.stringify(obj));
    } catch {
      // Ignore storage errors
    }
  }
}
