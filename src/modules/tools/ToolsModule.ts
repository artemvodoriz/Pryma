import {
  getAirbrushMask,
  getBrushMask,
  packRgba,
  unpackRgba,
  type AirbrushShape,
  type BrushShape,
  type LayerNode,
  type PackedColor,
  type PixelPatch,
  type PrymaHub,
  type PrymaModule,
  type Rect,
  type ToolId,
  type ViewportPointerPayload,
} from "../../core";
import { HotkeyController } from "./HotkeyController";
import { TOOL_ICONS } from "./toolIcons";
import {
  bresenhamLine,
  filterPixelPerfect,
  floodFill,
  pixelStepLine,
  sampleCompositePixel,
  snapLine15Deg,
  type Point,
} from "./pixelOps";
import {
  buildLassoMask,
  buildRectMask,
  combineSelectionMasks,
  createMoveCommand,
  createSelectionCommand,
  normalizeRect,
  shiftMask,
  shiftPixels,
  type LayerBufferPatch,
  type SelectionMode,
} from "./selectionOps";

interface ToolButtonDef {
  id: ToolId;
  badge: string;
  title: string;
}

const TOOL_BUTTONS: ToolButtonDef[] = [
  { id: "pencil", badge: "B", title: "Pencil (B)" },
  { id: "eraser", badge: "E", title: "Eraser (E)" },
  { id: "airbrush", badge: "A", title: "Airbrush (A)" },
  { id: "bucket", badge: "G", title: "Bucket Fill (G)" },
  { id: "eyedropper", badge: "I", title: "Eyedropper (I / Alt)" },
  { id: "move", badge: "V", title: "Move (V)" },
  { id: "marquee", badge: "M", title: "Rectangular Marquee (M)" },
  { id: "lasso", badge: "L", title: "Lasso (L)" },
  { id: "zoom", badge: "Z", title: "Zoom (Z)" },
];

const MAX_BRUSH_SIZE = 256;

/**
 * Tools module: unified Spring-Loaded hotkey controller, left toolbar,
 * tool options bar, and raster tools (Pencil, Eraser, Bucket, Eyedropper, Zoom).
 */
export class ToolsModule implements PrymaModule {
  readonly id = "mod-tools";

  private hub!: PrymaHub;
  private hotkeys!: HotkeyController;

  private activeTool: ToolId = "pencil";
  private primaryTool: ToolId = "pencil";
  private pencilSize = 1;
  private eraserSize = 1;
  private airbrushSize = 16;
  private brushShape: BrushShape = "circle";
  private brushOpacity = 100;
  private airbrushShape: AirbrushShape = "circle";
  private airbrushSoftness = 80;
  private airbrushAngle = 0;
  private airbrushOpacity = 35;
  private airbrushBuildUp = false;
  private airbrushTimer: number | null = null;
  private pixelPerfect = true;
  private selectionMode: SelectionMode = "replace";

  private readonly buttonMap = new Map<ToolId, HTMLButtonElement>();
  private optionsWrap!: HTMLElement;
  private sizeGroup!: HTMLElement;
  private sizeInput!: HTMLInputElement;
  private shapeGroup!: HTMLElement;
  private readonly shapeButtons = new Map<BrushShape, HTMLButtonElement>();
  private airShapeGroup!: HTMLElement;
  private readonly airShapeButtons = new Map<AirbrushShape, HTMLButtonElement>();
  private angleGroup!: HTMLElement;
  private angleInput!: HTMLInputElement;
  private softnessGroup!: HTMLElement;
  private softnessInput!: HTMLInputElement;
  private softnessLabelVal!: HTMLElement;
  private opacityGroup!: HTMLElement;
  private opacityInput!: HTMLInputElement;
  private opacityLabelVal!: HTMLElement;
  private buildUpLabel!: HTMLLabelElement;
  private buildUpCheckbox!: HTMLInputElement;
  private ppLabel!: HTMLLabelElement;
  private ppCheckbox!: HTMLInputElement;
  private selModeGroup!: HTMLElement;
  private readonly selModeButtons = new Map<SelectionMode, HTMLButtonElement>();
  private moveShiftStep = 10;
  private moveStepGroup!: HTMLElement;
  private moveStepInput!: HTMLInputElement;
  private brushContextMenu: HTMLElement | null = null;
  private brushMenuOutsideHandler: ((e: PointerEvent) => void) | null = null;

  // Ctrl+Opt+Drag brush resize state
  private isResizingBrush = false;
  private resizeAnchor: Point = { x: 0, y: 0 };
  private resizeStartClientX = 0;
  private resizeStartSize = 1;

  // Scrubby zoom drag state (Z)
  private isZoomDragging = false;
  private zoomAnchor: Point = { x: 0, y: 0 };
  private zoomStartClientX = 0;
  private zoomLastClientX = 0;
  private zoomHasDragged = false;
  private opacityDigitBuffer = "";
  private opacityDigitTimer: number | null = null;
  private isZoomKeyDown = false;
  private zoomDigitBuffer = "";
  private zoomDigitTimer: number | null = null;
  private isTransforming = false;

  // Active stroke state
  private isDrawing = false;
  private pendingPickedColor: PackedColor | null = null;
  private strokeTargets: Array<{
    layerId: string;
    startBuffer: Uint32Array;
    touched: Uint8Array | null;
  }> = [];
  private strokeColor: PackedColor = 0;
  private strokeOrigin: Point = { x: 0, y: 0 };
  private strokeLastPoint: Point = { x: 0, y: 0 };
  private strokeRawPath: Point[] = [];
  private strokeDirty: { minX: number; minY: number; maxX: number; maxY: number } | null = null;
  private lastStrokeEnd: { targetKey: string; point: Point } | null = null;
  private isShiftDown = false;
  private isStepSnapDown = false;
  private lastCursor: {
    x: number;
    y: number;
    inside: boolean;
    inViewport: boolean;
  } = {
    x: -1,
    y: -1,
    inside: false,
    inViewport: false,
  };
  private hasPixelPreview = false;

  // Active selection drag state (M / L)
  private isSelecting = false;
  private selectKind: "marquee" | "lasso" = "marquee";
  private selectModeEffective: SelectionMode = "replace";
  private selectStart: Point = { x: 0, y: 0 };
  private selectEnd: Point = { x: 0, y: 0 };
  private lassoPoints: Point[] = [];

  // Active move state (V)
  private isMoving = false;
  private moveStart: Point = { x: 0, y: 0 };
  private moveDelta: Point = { x: 0, y: 0 };
  private moveMode: "selection" | "node" = "node";
  private moveLayers: Array<{ layer: LayerNode; before: Uint32Array }> = [];
  private moveStaticBase: Uint32Array | null = null;
  private moveFloating: Uint32Array | null = null;
  private moveMaskBefore: Uint8Array | null = null;

  private readonly unsubscribers: Array<() => void> = [];

  init(hub: PrymaHub): void {
    this.hub = hub;
    this.mountToolbar();
    this.mountOptions();

    this.hotkeys = new HotkeyController({
      getActiveTool: () => this.activeTool,
      setActiveTool: (toolId, temporary) => this.setTool(toolId, temporary),
      stepBrushSize: (delta) => {
        const target =
          this.activeTool === "eraser" ||
          this.activeTool === "pencil" ||
          this.activeTool === "airbrush"
            ? this.activeTool
            : this.primaryTool;
        this.setBrushSize(this.getBrushSizeForTool(target) + delta);
      },
    });

    this.bindEvents();
    this.setTool("pencil", false);
    this.hub.events.emit("tool:brush-size", { size: this.brushSize });
    this.emitAirbrushParams();
  }

  dispose(): void {
    this.stopAirbrushTimer();
    this.closeBrushContextMenu();
    this.hotkeys.dispose();
    for (const unsub of this.unsubscribers) {
      unsub();
    }
    this.unsubscribers.length = 0;

    for (const btn of this.buttonMap.values()) {
      btn.remove();
    }
    this.buttonMap.clear();
    this.optionsWrap.remove();
  }

  private mountToolbar(): void {
    for (const def of TOOL_BUTTONS) {
      const btn = document.createElement("button");
      btn.type = "button";
      btn.className = "pryma-tool-btn";
      const iconSvg = TOOL_ICONS[def.id];
      if (iconSvg) {
        btn.innerHTML = iconSvg;
      } else {
        btn.textContent = def.badge;
      }
      btn.title = def.title;
      btn.setAttribute("aria-label", def.title);
      btn.addEventListener("click", () => {
        this.setTool(def.id, false);
      });
      this.buttonMap.set(def.id, btn);
      this.hub.ui.toolsDock.appendChild(btn);
    }
  }

  private mountOptions(): void {
    this.optionsWrap = document.createElement("div");
    this.optionsWrap.className = "pryma-option-group";

    this.sizeGroup = document.createElement("label");
    this.sizeGroup.className = "pryma-option-group";
    this.sizeGroup.textContent = "Size:";

    this.sizeInput = document.createElement("input");
    this.sizeInput.type = "number";
    this.sizeInput.min = "1";
    this.sizeInput.max = String(MAX_BRUSH_SIZE);
    this.sizeInput.value = String(this.brushSize);
    this.sizeInput.className = "pryma-option-input";
    this.sizeInput.title = "Brush size ([ / ])";
    this.sizeInput.addEventListener("change", () => {
      const parsed = Number.parseInt(this.sizeInput.value, 10);
      this.setBrushSize(Number.isNaN(parsed) ? 1 : parsed);
    });
    this.sizeGroup.appendChild(this.sizeInput);

    this.shapeGroup = document.createElement("div");
    this.shapeGroup.className = "pryma-option-group";
    const shapes: Array<{ shape: BrushShape; label: string; title: string }> = [
      { shape: "circle", label: "●", title: "Round brush" },
      { shape: "square", label: "■", title: "Square brush" },
    ];
    for (const def of shapes) {
      const btn = document.createElement("button");
      btn.type = "button";
      btn.className = "pryma-btn-compact";
      btn.textContent = def.label;
      btn.title = def.title;
      btn.addEventListener("click", () => this.setBrushShape(def.shape));
      this.shapeButtons.set(def.shape, btn);
      this.shapeGroup.appendChild(btn);
    }
    this.syncBrushShapeButtons();

    this.airShapeGroup = document.createElement("div");
    this.airShapeGroup.className = "pryma-option-group";
    const airShapes: Array<{ shape: AirbrushShape; label: string; title: string }> = [
      { shape: "circle", label: "●", title: "Round airbrush" },
      { shape: "oval", label: "⬭", title: "Tilted oval airbrush" },
      { shape: "square", label: "■", title: "Tilted square airbrush" },
      { shape: "line", label: "╱", title: "Tilted flat line airbrush" },
    ];
    for (const def of airShapes) {
      const btn = document.createElement("button");
      btn.type = "button";
      btn.className = "pryma-btn-compact";
      btn.textContent = def.label;
      btn.title = def.title;
      btn.addEventListener("click", () => this.setAirbrushShape(def.shape));
      this.airShapeButtons.set(def.shape, btn);
      this.airShapeGroup.appendChild(btn);
    }
    this.syncAirbrushShapeButtons();

    this.angleGroup = document.createElement("label");
    this.angleGroup.className = "pryma-option-group";
    this.angleGroup.textContent = "Angle:";
    this.angleInput = document.createElement("input");
    this.angleInput.type = "number";
    this.angleInput.min = "0";
    this.angleInput.max = "180";
    this.angleInput.value = String(this.airbrushAngle);
    this.angleInput.className = "pryma-option-input";
    this.angleInput.title = "Airbrush tilt angle (0–180°)";
    this.angleInput.addEventListener("change", () => {
      const parsed = Number.parseInt(this.angleInput.value, 10);
      this.setAirbrushAngle(Number.isNaN(parsed) ? 0 : parsed);
    });
    this.angleGroup.appendChild(this.angleInput);

    this.softnessGroup = document.createElement("label");
    this.softnessGroup.className = "pryma-option-group";
    this.softnessGroup.textContent = "Soft:";
    this.softnessInput = document.createElement("input");
    this.softnessInput.type = "range";
    this.softnessInput.min = "0";
    this.softnessInput.max = "100";
    this.softnessInput.value = String(this.airbrushSoftness);
    this.softnessInput.className = "pryma-option-range";
    this.softnessInput.title = "Airbrush edge softness (0–100%)";
    this.softnessLabelVal = document.createElement("span");
    this.softnessLabelVal.className = "pryma-option-val";
    this.softnessLabelVal.textContent = `${this.airbrushSoftness}%`;
    this.softnessInput.addEventListener("input", () => {
      const parsed = Number.parseInt(this.softnessInput.value, 10);
      this.setAirbrushSoftness(Number.isNaN(parsed) ? 80 : parsed);
    });
    this.softnessGroup.append(this.softnessInput, this.softnessLabelVal);

    this.opacityGroup = document.createElement("label");
    this.opacityGroup.className = "pryma-option-group";
    this.opacityGroup.textContent = "Opacity:";

    this.opacityInput = document.createElement("input");
    this.opacityInput.type = "range";
    this.opacityInput.min = "1";
    this.opacityInput.max = "100";
    this.opacityInput.value = String(this.brushOpacity);
    this.opacityInput.className = "pryma-option-range";
    this.opacityInput.title = "Brush opacity (1–100%)";

    this.opacityLabelVal = document.createElement("span");
    this.opacityLabelVal.className = "pryma-option-val";
    this.opacityLabelVal.textContent = `${this.brushOpacity}%`;

    this.opacityInput.addEventListener("input", () => {
      const parsed = Number.parseInt(this.opacityInput.value, 10);
      this.setBrushOpacity(Number.isNaN(parsed) ? 100 : parsed);
    });
    this.opacityGroup.append(this.opacityInput, this.opacityLabelVal);

    this.ppLabel = document.createElement("label");
    this.ppLabel.className = "pryma-option-check";
    this.ppLabel.title = "Remove redundant L-shaped corners on 1px strokes";

    this.ppCheckbox = document.createElement("input");
    this.ppCheckbox.type = "checkbox";
    this.ppCheckbox.checked = this.pixelPerfect;
    this.ppCheckbox.addEventListener("change", () => {
      this.pixelPerfect = this.ppCheckbox.checked;
    });
    const ppText = document.createElement("span");
    ppText.textContent = "Pixel-Perfect";
    this.ppLabel.append(this.ppCheckbox, ppText);

    this.buildUpLabel = document.createElement("label");
    this.buildUpLabel.className = "pryma-option-check";
    this.buildUpLabel.title = "Accumulate spray opacity while holding in one spot";
    this.buildUpCheckbox = document.createElement("input");
    this.buildUpCheckbox.type = "checkbox";
    this.buildUpCheckbox.checked = this.airbrushBuildUp;
    this.buildUpCheckbox.addEventListener("change", () => {
      this.airbrushBuildUp = this.buildUpCheckbox.checked;
    });
    const buildUpText = document.createElement("span");
    buildUpText.textContent = "Airbrush";
    this.buildUpLabel.append(this.buildUpCheckbox, buildUpText);

    this.selModeGroup = document.createElement("div");
    this.selModeGroup.className = "pryma-option-group";
    const modes: Array<{ mode: SelectionMode; label: string; title: string }> = [
      { mode: "replace", label: "Replace", title: "Replace selection" },
      { mode: "add", label: "Add", title: "Add to selection (Shift)" },
      { mode: "subtract", label: "Sub", title: "Subtract from selection (Alt)" },
    ];
    for (const def of modes) {
      const btn = document.createElement("button");
      btn.type = "button";
      btn.className = "pryma-btn-compact";
      btn.textContent = def.label;
      btn.title = def.title;
      btn.addEventListener("click", () => {
        this.selectionMode = def.mode;
        this.syncSelectionModeButtons();
      });
      this.selModeButtons.set(def.mode, btn);
      this.selModeGroup.appendChild(btn);
    }
    this.syncSelectionModeButtons();

    this.moveStepGroup = document.createElement("label");
    this.moveStepGroup.className = "pryma-option-group";
    this.moveStepGroup.textContent = "Shift Step:";
    this.moveStepInput = document.createElement("input");
    this.moveStepInput.type = "number";
    this.moveStepInput.min = "1";
    this.moveStepInput.max = "512";
    this.moveStepInput.value = String(this.moveShiftStep);
    this.moveStepInput.className = "pryma-option-input";
    this.moveStepInput.title = "Step in pixels when moving with Shift + Arrow keys";
    this.moveStepInput.addEventListener("change", () => {
      const parsed = Number.parseInt(this.moveStepInput.value, 10);
      const clamped = Number.isNaN(parsed)
        ? 10
        : Math.max(1, Math.min(512, Math.round(parsed)));
      this.moveShiftStep = clamped;
      this.moveStepInput.value = String(clamped);
    });
    this.moveStepGroup.append(this.moveStepInput, document.createTextNode("px"));

    this.optionsWrap.append(
      this.sizeGroup,
      this.shapeGroup,
      this.airShapeGroup,
      this.angleGroup,
      this.softnessGroup,
      this.opacityGroup,
      this.buildUpLabel,
      this.ppLabel,
      this.selModeGroup,
      this.moveStepGroup
    );
    this.hub.ui.toolOptions.prepend(this.optionsWrap);
  }

  private emitAirbrushParams(): void {
    this.hub.events.emit("tool:airbrush-params", {
      shape: this.airbrushShape,
      softness: this.airbrushSoftness,
      angle: this.airbrushAngle,
      opacity: this.airbrushOpacity,
    });
  }

  private setAirbrushShape(shape: AirbrushShape): void {
    if (this.airbrushShape === shape) return;
    this.airbrushShape = shape;
    this.syncAirbrushShapeButtons();
    const showAngle =
      (this.activeTool === "airbrush" || this.primaryTool === "airbrush") &&
      shape !== "circle";
    this.angleGroup.style.display = showAngle ? "flex" : "none";
    this.emitAirbrushParams();
  }

  private syncAirbrushShapeButtons(): void {
    for (const [shape, btn] of this.airShapeButtons) {
      btn.classList.toggle("is-active", shape === this.airbrushShape);
    }
  }

  private setAirbrushAngle(next: number): void {
    const clamped = Math.max(0, Math.min(180, Math.round(next)));
    this.airbrushAngle = clamped;
    this.angleInput.value = String(clamped);
    this.emitAirbrushParams();
  }

  private setAirbrushSoftness(next: number): void {
    const clamped = Math.max(0, Math.min(100, Math.round(next)));
    this.airbrushSoftness = clamped;
    this.softnessInput.value = String(clamped);
    this.softnessLabelVal.textContent = `${clamped}%`;
    this.emitAirbrushParams();
  }

  private getActiveOpacity(): number {
    const targetTool =
      this.activeTool === "pencil" ||
      this.activeTool === "eraser" ||
      this.activeTool === "airbrush"
        ? this.activeTool
        : this.primaryTool;
    return targetTool === "airbrush" ? this.airbrushOpacity : this.brushOpacity;
  }

  private setBrushOpacity(next: number): void {
    const clamped = Math.max(1, Math.min(100, Math.round(next)));
    const targetTool =
      this.activeTool === "pencil" ||
      this.activeTool === "eraser" ||
      this.activeTool === "airbrush"
        ? this.activeTool
        : this.primaryTool;
    if (targetTool === "airbrush") {
      this.airbrushOpacity = clamped;
      this.emitAirbrushParams();
    } else {
      this.brushOpacity = clamped;
    }
    this.opacityInput.value = String(clamped);
    this.opacityLabelVal.textContent = `${clamped}%`;
    this.updateShiftLinePreview();
  }

  private handleToolOpacityDigit(digit: string): void {
    if (this.opacityDigitBuffer.length === 0) {
      this.opacityDigitBuffer = digit;
      this.setBrushOpacity(digit === "0" ? 100 : Number(digit) * 10);
      if (this.opacityDigitTimer !== null) {
        window.clearTimeout(this.opacityDigitTimer);
      }
      this.opacityDigitTimer = window.setTimeout(() => {
        this.opacityDigitBuffer = "";
        this.opacityDigitTimer = null;
      }, 550);
      return;
    }

    const val = Number.parseInt(`${this.opacityDigitBuffer}${digit}`, 10);
    this.opacityDigitBuffer = "";
    if (this.opacityDigitTimer !== null) {
      window.clearTimeout(this.opacityDigitTimer);
      this.opacityDigitTimer = null;
    }
    this.setBrushOpacity(val);
  }

  private clearZoomDigitBuffer(): void {
    this.zoomDigitBuffer = "";
    if (this.zoomDigitTimer !== null) {
      window.clearTimeout(this.zoomDigitTimer);
      this.zoomDigitTimer = null;
    }
  }

  private handleZoomDigit(digit: string): void {
    if (this.zoomDigitBuffer.length >= 4) {
      this.zoomDigitBuffer = "";
    }

    let percent: number;
    if (this.zoomDigitBuffer.length === 0) {
      this.zoomDigitBuffer = digit;
      percent = digit === "0" ? 100 : Number(digit) * 10;
    } else {
      this.zoomDigitBuffer += digit;
      percent = Number.parseInt(this.zoomDigitBuffer, 10);
    }

    if (this.zoomDigitTimer !== null) {
      window.clearTimeout(this.zoomDigitTimer);
    }
    this.zoomDigitTimer = window.setTimeout(() => {
      this.zoomDigitBuffer = "";
      this.zoomDigitTimer = null;
    }, 550);

    this.hub.events.emit("viewport:set-zoom", { zoom: percent / 100 });
  }

  private syncBrushShapeButtons(): void {
    for (const [shape, btn] of this.shapeButtons) {
      btn.classList.toggle("is-active", shape === this.brushShape);
    }
  }

  private setBrushShape(shape: BrushShape): void {
    if (this.brushShape === shape) return;
    this.brushShape = shape;
    this.syncBrushShapeButtons();
    this.hub.events.emit("tool:brush-shape", { shape });
    this.updateShiftLinePreview();
  }

  private syncSelectionModeButtons(): void {
    for (const [mode, btn] of this.selModeButtons) {
      btn.classList.toggle("is-active", mode === this.selectionMode);
    }
  }

  private bindEvents(): void {
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape" && this.brushContextMenu) {
        this.closeBrushContextMenu();
        return;
      }

      if (e.code === "ShiftLeft" || e.code === "ShiftRight") {
        if (!this.isShiftDown) {
          this.isShiftDown = true;
          this.updateShiftLinePreview();
        }
        return;
      }

      if (
        e.code === "MetaLeft" ||
        e.code === "MetaRight" ||
        e.code === "ControlLeft" ||
        e.code === "ControlRight"
      ) {
        if (!this.isStepSnapDown) {
          this.isStepSnapDown = true;
          this.updateShiftLinePreview();
        }
        return;
      }

      if ((e.ctrlKey || e.metaKey) && e.code === "KeyD") {
        const target = e.target;
        if (
          target instanceof HTMLElement &&
          (target.tagName === "INPUT" ||
            target.tagName === "TEXTAREA" ||
            target.isContentEditable)
        ) {
          return;
        }
        e.preventDefault();
        this.deselect();
        return;
      }

      if (!e.ctrlKey && !e.metaKey && !e.altKey) {
        const target = e.target;
        const isInputFocused =
          target instanceof HTMLElement &&
          (target.tagName === "INPUT" ||
            target.tagName === "TEXTAREA" ||
            target.isContentEditable);

        if (
          (e.code === "Delete" || e.code === "Backspace") &&
          !isInputFocused &&
          !this.isTransforming &&
          this.hub.doc.hasActiveDocument() &&
          this.hub.doc.getState().hasSelection
        ) {
          e.preventDefault();
          this.clearSelectionPixels();
          return;
        }

        if (
          (e.code === "ArrowLeft" ||
            e.code === "ArrowRight" ||
            e.code === "ArrowUp" ||
            e.code === "ArrowDown") &&
          !isInputFocused &&
          !this.isTransforming &&
          this.hub.doc.hasActiveDocument() &&
          this.activeTool === "move"
        ) {
          e.preventDefault();
          const step = e.shiftKey ? this.moveShiftStep : 1;
          const dx =
            e.code === "ArrowLeft" ? -step : e.code === "ArrowRight" ? step : 0;
          const dy =
            e.code === "ArrowUp" ? -step : e.code === "ArrowDown" ? step : 0;
          this.nudgeMove(dx, dy);
          return;
        }

        if (e.code === "KeyZ" && !isInputFocused) {
          this.isZoomKeyDown = true;
        }

        const digitMatch = /^(?:Digit|Numpad)([0-9])$/.exec(e.code);
        if (digitMatch) {
          if (isInputFocused) return;
          if (!this.hub.doc.hasActiveDocument()) return;
          if (this.isZoomKeyDown) {
            e.preventDefault();
            this.hotkeys?.markActionUsed();
            this.handleZoomDigit(digitMatch[1]);
            return;
          }
          if (
            this.activeTool !== "pencil" &&
            this.activeTool !== "eraser" &&
            this.activeTool !== "airbrush"
          ) {
            return;
          }
          this.handleToolOpacityDigit(digitMatch[1]);
        }
      }
    };

    const onKeyUp = (e: KeyboardEvent) => {
      if (e.code === "KeyZ") {
        this.isZoomKeyDown = false;
        this.clearZoomDigitBuffer();
      } else if (e.code === "ShiftLeft" || e.code === "ShiftRight") {
        this.isShiftDown = false;
        this.updateShiftLinePreview();
      } else if (
        e.code === "MetaLeft" ||
        e.code === "MetaRight" ||
        e.code === "ControlLeft" ||
        e.code === "ControlRight"
      ) {
        this.isStepSnapDown = false;
        this.updateShiftLinePreview();
      }
    };

    const onBlur = () => {
      this.isZoomKeyDown = false;
      this.clearZoomDigitBuffer();
      if (this.isShiftDown || this.isStepSnapDown) {
        this.isShiftDown = false;
        this.isStepSnapDown = false;
        this.updateShiftLinePreview();
      }
    };

    window.addEventListener("keydown", onKeyDown);
    window.addEventListener("keyup", onKeyUp);
    window.addEventListener("blur", onBlur);

    this.unsubscribers.push(
      () => {
        window.removeEventListener("keydown", onKeyDown);
        window.removeEventListener("keyup", onKeyUp);
        window.removeEventListener("blur", onBlur);
        if (this.opacityDigitTimer !== null) {
          window.clearTimeout(this.opacityDigitTimer);
          this.opacityDigitTimer = null;
        }
        this.clearZoomDigitBuffer();
      },
      this.hub.events.on("viewport:cursor", (cursor) => {
        this.lastCursor = cursor;
        this.updateShiftLinePreview();
      }),
      this.hub.events.on("color:changed", () => this.updateShiftLinePreview()),
      this.hub.events.on("layer:selected", () => this.updateShiftLinePreview()),
      this.hub.events.on("transform:state", ({ active }) => {
        this.isTransforming = active;
        this.hotkeys.setTransforming(active);
        if (active) {
          this.clearShiftLinePreview();
        }
      }),
      this.hub.events.on("viewport:pointerdown", (e) => this.onPointerDown(e)),
      this.hub.events.on("viewport:pointermove", (e) => this.onPointerMove(e)),
      this.hub.events.on("viewport:pointerup", (e) => this.onPointerUp(e)),
      this.hub.events.on("document:created", () => {
        this.lastStrokeEnd = null;
        this.cancelStroke();
        this.cancelSelectionDrag();
        this.cancelMove();
        this.updateShiftLinePreview();
      })
    );
  }

  private setTool(toolId: ToolId, temporary: boolean): void {
    if (this.isDrawing) {
      this.finishStroke();
    }
    if (this.isSelecting) {
      this.cancelSelectionDrag();
    }
    if (this.isMoving) {
      this.finishMove();
    }
    this.activeTool = toolId;
    if (!temporary) {
      this.primaryTool = toolId;
    }

    for (const [id, btn] of this.buttonMap) {
      btn.classList.toggle("is-active", id === this.primaryTool);
      btn.classList.toggle(
        "is-temp",
        temporary && id === toolId && id !== this.primaryTool
      );
    }

    const optionsTool = temporary ? this.primaryTool : toolId;
    const showSolidBrush = optionsTool === "pencil" || optionsTool === "eraser";
    const showAirbrush = optionsTool === "airbrush";
    const showAnyBrush = showSolidBrush || showAirbrush;
    const showSel = optionsTool === "marquee" || optionsTool === "lasso";

    this.sizeGroup.style.display = showAnyBrush ? "flex" : "none";
    this.shapeGroup.style.display = showSolidBrush ? "flex" : "none";
    this.airShapeGroup.style.display = showAirbrush ? "flex" : "none";
    this.angleGroup.style.display =
      showAirbrush && this.airbrushShape !== "circle" ? "flex" : "none";
    this.softnessGroup.style.display = showAirbrush ? "flex" : "none";
    this.opacityGroup.style.display = showAnyBrush ? "flex" : "none";
    this.buildUpLabel.style.display = showAirbrush ? "flex" : "none";
    this.ppLabel.style.display = optionsTool === "pencil" ? "flex" : "none";
    this.selModeGroup.style.display = showSel ? "flex" : "none";
    this.moveStepGroup.style.display = optionsTool === "move" ? "flex" : "none";

    if (showAnyBrush) {
      this.sizeInput.value = String(this.getBrushSizeForTool(optionsTool));
      const op =
        optionsTool === "airbrush" ? this.airbrushOpacity : this.brushOpacity;
      this.opacityInput.value = String(op);
      this.opacityLabelVal.textContent = `${op}%`;
    }
    if (toolId === "pencil" || toolId === "eraser" || toolId === "airbrush") {
      this.hub.events.emit("tool:brush-size", {
        size: this.getBrushSizeForTool(toolId),
      });
    }

    this.hub.events.emit("tool:changed", { toolId, temporary });
    this.updateShiftLinePreview();
  }

  private getBrushSizeForTool(toolId: ToolId = this.activeTool): number {
    if (toolId === "eraser") return this.eraserSize;
    if (toolId === "airbrush") return this.airbrushSize;
    return this.pencilSize;
  }

  private get brushSize(): number {
    return this.getBrushSizeForTool(this.activeTool);
  }

  private setBrushSize(next: number): void {
    const clamped = Math.max(1, Math.min(MAX_BRUSH_SIZE, Math.round(next)));
    const targetTool =
      this.activeTool === "eraser" ||
      this.activeTool === "pencil" ||
      this.activeTool === "airbrush"
        ? this.activeTool
        : this.primaryTool;
    if (clamped === this.getBrushSizeForTool(targetTool)) return;
    if (targetTool === "eraser") {
      this.eraserSize = clamped;
    } else if (targetTool === "airbrush") {
      this.airbrushSize = clamped;
    } else {
      this.pencilSize = clamped;
    }
    this.sizeInput.value = String(clamped);
    this.hub.events.emit("tool:brush-size", { size: clamped });
    this.updateShiftLinePreview();
  }

  private onPointerDown(e: ViewportPointerPayload): void {
    if (this.isTransforming && this.activeTool !== "zoom") return;
    this.hotkeys.markActionUsed();

    if (this.activeTool === "zoom") {
      if (e.button !== 0 && e.button !== 2) return;
      if (e.button === 2) {
        this.hub.events.emit("viewport:zoom-at", {
          factor: 1 / 1.5,
          px: e.x,
          py: e.y,
        });
        return;
      }
      this.isZoomDragging = true;
      this.zoomAnchor = { x: e.x, y: e.y };
      this.zoomStartClientX = e.clientX;
      this.zoomLastClientX = e.clientX;
      this.zoomHasDragged = false;
      return;
    }

    if (this.activeTool === "eyedropper") {
      this.pickColorAt(e.x, e.y, e.button === 2);
      return;
    }

    if (this.activeTool === "bucket") {
      if (e.button !== 0 && e.button !== 2) return;
      this.applyBucketFill(e.x, e.y, e.button === 2);
      return;
    }

    if (
      this.activeTool === "pencil" ||
      this.activeTool === "eraser" ||
      this.activeTool === "airbrush"
    ) {
      if (e.ctrlKey && e.altKey && (e.button === 0 || e.button === 2)) {
        this.isResizingBrush = true;
        this.resizeAnchor = { x: e.x, y: e.y };
        this.resizeStartClientX = e.clientX;
        this.resizeStartSize = this.brushSize;
        this.clearShiftLinePreview();
        this.hub.events.emit("tool:brush-resize-preview", {
          x: e.x,
          y: e.y,
          size: this.brushSize,
          shape: this.brushShape,
        });
        return;
      }
      if (e.button === 2) {
        this.openBrushContextMenu(e.clientX, e.clientY);
        return;
      }
      if (e.button !== 0) return;
      this.beginStroke(e);
      return;
    }

    if (this.activeTool === "marquee" || this.activeTool === "lasso") {
      if (e.button !== 0) return;
      this.beginSelection(e, this.activeTool);
      return;
    }

    if (this.activeTool === "move") {
      if (e.button !== 0) return;
      this.beginMove(e);
    }
  }

  private onPointerMove(e: ViewportPointerPayload): void {
    if (this.isTransforming && !this.isZoomDragging) return;
    if (this.isZoomDragging) {
      if (Math.abs(e.clientX - this.zoomStartClientX) >= 3) {
        this.zoomHasDragged = true;
      }
      const dx = e.clientX - this.zoomLastClientX;
      this.zoomLastClientX = e.clientX;
      if (this.zoomHasDragged && dx !== 0) {
        this.hub.events.emit("viewport:zoom-at", {
          factor: Math.exp(dx * 0.012),
          px: this.zoomAnchor.x,
          py: this.zoomAnchor.y,
        });
      }
      return;
    }

    if (this.isResizingBrush) {
      const deltaPx = e.clientX - this.resizeStartClientX;
      const step = Math.round(deltaPx / 6);
      this.setBrushSize(this.resizeStartSize + step);
      this.hub.events.emit("tool:brush-resize-preview", {
        x: this.resizeAnchor.x,
        y: this.resizeAnchor.y,
        size: this.brushSize,
        shape: this.brushShape,
      });
      return;
    }

    if (this.activeTool === "eyedropper" && (e.buttons & 1 || e.buttons & 2)) {
      this.pickColorAt(e.x, e.y, (e.buttons & 2) !== 0);
      return;
    }

    if (this.isSelecting) {
      this.continueSelection(e);
      return;
    }

    if (this.isMoving) {
      this.continueMove(e);
      return;
    }

    if (!this.isDrawing) return;
    this.continueStroke(e);
  }

  private onPointerUp(e: ViewportPointerPayload): void {
    if (this.pendingPickedColor !== null) {
      this.hub.events.emit("color:used", { color: this.pendingPickedColor });
      this.pendingPickedColor = null;
    }
    if (this.isTransforming && !this.isZoomDragging) return;
    if (this.isZoomDragging) {
      this.isZoomDragging = false;
      if (!this.zoomHasDragged) {
        this.hub.events.emit("viewport:zoom-at", {
          factor: e.altKey ? 1 / 1.5 : 1.5,
          px: this.zoomAnchor.x,
          py: this.zoomAnchor.y,
        });
      }
      return;
    }

    if (this.isResizingBrush) {
      this.isResizingBrush = false;
      this.hub.events.emit("tool:brush-resize-preview", null);
      this.updateShiftLinePreview();
      return;
    }
    if (this.isSelecting) {
      this.finishSelection();
      return;
    }
    if (this.isMoving) {
      this.finishMove();
      return;
    }
    if (this.isDrawing) {
      this.finishStroke();
    }
  }

  private pickColorAt(x: number, y: number, secondary: boolean): void {
    const state = this.hub.doc.getState();
    const sampled = sampleCompositePixel(
      state.nodes,
      state.width,
      state.height,
      x,
      y
    );
    if (((sampled >>> 24) & 0xff) === 0) return;

    const opaque = (sampled | 0xff000000) >>> 0;
    this.pendingPickedColor = opaque;
    if (secondary) {
      this.hub.doc.setSecondaryColor(opaque);
    } else {
      this.hub.doc.setPrimaryColor(opaque);
    }
  }

  private getDrawableTargetLayers(): LayerNode[] {
    return this.hub.doc.getSelectedLayers().filter((layer) => layer.visible);
  }

  private applyBucketFill(x: number, y: number, useSecondary: boolean): void {
    const layers = this.getDrawableTargetLayers();
    if (layers.length === 0) return;

    const state = this.hub.doc.getState();
    const fillColor = useSecondary ? state.secondaryColor : state.primaryColor;
    this.hub.events.emit("color:used", { color: fillColor });

    const patches: PixelPatch[] = [];
    let dirtyUnion: Rect | null = null;

    for (const layer of layers) {
      const beforeSnapshot = new Uint32Array(layer.pixels);
      const dirtyRect = floodFill(
        layer.pixels,
        state.width,
        state.height,
        x,
        y,
        fillColor,
        state.hasSelection,
        state.selectionMask
      );

      if (!dirtyRect) continue;

      const before = this.extractRect(beforeSnapshot, state.width, dirtyRect);
      const after = this.hub.doc.readPixelRect(layer.id, dirtyRect);
      patches.push({
        layerId: layer.id,
        rect: dirtyRect,
        before,
        after,
      });

      if (!dirtyUnion) {
        dirtyUnion = { ...dirtyRect };
      } else {
        const ux0 = Math.min(dirtyUnion.x, dirtyRect.x);
        const uy0 = Math.min(dirtyUnion.y, dirtyRect.y);
        const ux1 = Math.max(dirtyUnion.x + dirtyUnion.w, dirtyRect.x + dirtyRect.w);
        const uy1 = Math.max(dirtyUnion.y + dirtyUnion.h, dirtyRect.y + dirtyRect.h);
        dirtyUnion = { x: ux0, y: uy0, w: ux1 - ux0, h: uy1 - uy0 };
      }
    }

    if (patches.length === 0 || !dirtyUnion) return;

    this.hub.history.pushExecuted(
      createMoveCommand(this.hub.doc, "Bucket Fill", patches)
    );
    this.hub.doc.markDirty(dirtyUnion);
  }

  private beginStroke(e: ViewportPointerPayload): void {
    const layers = this.getDrawableTargetLayers();
    if (layers.length === 0) return;

    const state = this.hub.doc.getState();
    const isEraser = this.activeTool === "eraser";
    const color = isEraser
      ? 0
      : e.button === 2
        ? state.secondaryColor
        : state.primaryColor;
    if (!isEraser) {
      this.hub.events.emit("color:used", { color });
    }

    this.isDrawing = true;
    this.clearShiftLinePreview();
    const isAirbrush = this.activeTool === "airbrush";
    const needTouched =
      isAirbrush ? !this.airbrushBuildUp : this.brushOpacity < 100;
    this.strokeTargets = layers.map((layer) => ({
      layerId: layer.id,
      startBuffer: new Uint32Array(layer.pixels),
      touched: needTouched ? new Uint8Array(state.width * state.height) : null,
    }));
    this.strokeColor = color;
    this.strokeOrigin = { x: e.x, y: e.y };
    this.strokeLastPoint = { x: e.x, y: e.y };
    this.strokeDirty = null;

    const targetKey = layers.map((l) => l.id).join(",");
    if (
      e.shiftKey &&
      this.lastStrokeEnd &&
      this.lastStrokeEnd.targetKey === targetKey
    ) {
      const useSteps = e.metaKey || e.ctrlKey;
      const linePts = useSteps
        ? pixelStepLine(
            this.lastStrokeEnd.point.x,
            this.lastStrokeEnd.point.y,
            e.x,
            e.y
          )
        : bresenhamLine(
            this.lastStrokeEnd.point.x,
            this.lastStrokeEnd.point.y,
            e.x,
            e.y
          );
      this.strokeRawPath = linePts;
      for (let i = 0; i < layers.length; i++) {
        this.stampPoints(layers[i].pixels, linePts, this.strokeTargets[i]);
      }
      if (linePts.length > 0) {
        this.strokeLastPoint = { ...linePts[linePts.length - 1] };
      }
    } else {
      this.strokeRawPath = [{ x: e.x, y: e.y }];
      for (let i = 0; i < layers.length; i++) {
        if (isAirbrush) {
          this.stampAirbrushAt(layers[i].pixels, e.x, e.y, this.strokeTargets[i]);
        } else {
          this.stampBrushAt(layers[i].pixels, e.x, e.y, this.strokeTargets[i]);
        }
      }
    }

    if (isAirbrush && this.airbrushBuildUp) {
      this.startAirbrushTimer();
    }

    this.hub.doc.markDirty(this.getDirtyRect() ?? undefined);
  }

  private continueStroke(e: ViewportPointerPayload): void {
    if (this.strokeTargets.length === 0) return;

    if (e.shiftKey) {
      this.strokeDirty = null;
      const useSteps = e.metaKey || e.ctrlKey;
      const linePts = useSteps
        ? pixelStepLine(this.strokeOrigin.x, this.strokeOrigin.y, e.x, e.y)
        : (() => {
            const snapped = snapLine15Deg(
              this.strokeOrigin.x,
              this.strokeOrigin.y,
              e.x,
              e.y
            );
            return bresenhamLine(
              this.strokeOrigin.x,
              this.strokeOrigin.y,
              snapped.x,
              snapped.y
            );
          })();
      this.strokeRawPath = linePts;
      for (const target of this.strokeTargets) {
        const layer = this.hub.doc.findNode(target.layerId);
        if (!layer || layer.kind !== "layer") continue;
        layer.pixels.set(target.startBuffer);
        target.touched?.fill(0);
        this.stampPoints(layer.pixels, linePts, target);
      }
      this.strokeLastPoint =
        linePts.length > 0 ? { ...linePts[linePts.length - 1] } : { x: e.x, y: e.y };
      this.hub.doc.markDirty();
      return;
    }

    if (e.x === this.strokeLastPoint.x && e.y === this.strokeLastPoint.y) {
      return;
    }

    const segment = bresenhamLine(
      this.strokeLastPoint.x,
      this.strokeLastPoint.y,
      e.x,
      e.y
    );

    if (
      this.activeTool === "pencil" &&
      this.brushSize === 1 &&
      this.pixelPerfect
    ) {
      for (let i = 1; i < segment.length; i++) {
        this.strokeRawPath.push(segment[i]);
      }
      this.strokeDirty = null;
      const filtered = filterPixelPerfect(this.strokeRawPath);
      for (const target of this.strokeTargets) {
        const layer = this.hub.doc.findNode(target.layerId);
        if (!layer || layer.kind !== "layer") continue;
        layer.pixels.set(target.startBuffer);
        target.touched?.fill(0);
        this.stampPoints(layer.pixels, filtered, target);
      }
      this.hub.doc.markDirty();
    } else {
      const step =
        this.activeTool === "airbrush" && this.airbrushBuildUp
          ? Math.max(1, Math.floor(this.brushSize / 4))
          : 1;
      const sampledSegment =
        step > 1
          ? segment.filter((_, idx) => idx > 0 && (idx % step === 0 || idx === segment.length - 1))
          : segment;
      for (const target of this.strokeTargets) {
        const layer = this.hub.doc.findNode(target.layerId);
        if (!layer || layer.kind !== "layer") continue;
        this.stampPoints(layer.pixels, sampledSegment, target);
      }
      this.hub.doc.markDirty(this.getDirtyRect() ?? undefined);
    }

    this.strokeLastPoint = { x: e.x, y: e.y };
  }

  private finishStroke(): void {
    if (!this.isDrawing || this.strokeTargets.length === 0) {
      this.cancelStroke();
      return;
    }

    const dirtyRect = this.getDirtyRect();
    const state = this.hub.doc.getState();

    if (dirtyRect) {
      const patches: PixelPatch[] = [];
      for (const target of this.strokeTargets) {
        const before = this.extractRect(target.startBuffer, state.width, dirtyRect);
        const after = this.hub.doc.readPixelRect(target.layerId, dirtyRect);
        patches.push({
          layerId: target.layerId,
          rect: dirtyRect,
          before,
          after,
        });
      }
      const label =
        this.activeTool === "eraser"
          ? "Eraser"
          : this.activeTool === "airbrush"
            ? "Airbrush"
            : "Pencil";
      this.hub.history.pushExecuted(
        createMoveCommand(this.hub.doc, label, patches)
      );
    }

    this.lastStrokeEnd = {
      targetKey: this.strokeTargets.map((t) => t.layerId).join(","),
      point: { ...this.strokeLastPoint },
    };

    this.cancelStroke();
    this.updateShiftLinePreview();
  }

  private clearShiftLinePreview(): void {
    if (!this.hasPixelPreview) return;
    this.hasPixelPreview = false;
    this.hub.events.emit("tool:preview-pixels", null);
  }

  private updateShiftLinePreview(): void {
    const isBrushTool =
      this.activeTool === "pencil" || this.activeTool === "eraser";
    if (
      this.isDrawing ||
      !this.isShiftDown ||
      !this.lastCursor.inViewport ||
      !isBrushTool ||
      !this.lastStrokeEnd
    ) {
      this.clearShiftLinePreview();
      return;
    }

    const layers = this.getDrawableTargetLayers();
    const targetKey = layers.map((l) => l.id).join(",");
    if (layers.length === 0 || targetKey !== this.lastStrokeEnd.targetKey) {
      this.clearShiftLinePreview();
      return;
    }

    const points = this.isStepSnapDown
      ? pixelStepLine(
          this.lastStrokeEnd.point.x,
          this.lastStrokeEnd.point.y,
          this.lastCursor.x,
          this.lastCursor.y
        )
      : bresenhamLine(
          this.lastStrokeEnd.point.x,
          this.lastStrokeEnd.point.y,
          this.lastCursor.x,
          this.lastCursor.y
        );

    const [pr, pg, pb] = unpackRgba(this.hub.doc.getState().primaryColor);
    const previewColor = packRgba(
      pr,
      pg,
      pb,
      Math.round((this.brushOpacity / 100) * 255)
    );

    this.hasPixelPreview = true;
    this.hub.events.emit("tool:preview-pixels", {
      kind: this.activeTool === "eraser" ? "erase" : "draw",
      color: previewColor,
      size: this.brushSize,
      shape: this.brushShape,
      points,
    });
  }

  private startAirbrushTimer(): void {
    this.stopAirbrushTimer();
    this.airbrushTimer = window.setInterval(() => {
      if (!this.isDrawing || this.activeTool !== "airbrush" || !this.airbrushBuildUp) {
        this.stopAirbrushTimer();
        return;
      }
      for (const target of this.strokeTargets) {
        const layer = this.hub.doc.findNode(target.layerId);
        if (!layer || layer.kind !== "layer") continue;
        this.stampAirbrushAt(
          layer.pixels,
          this.strokeLastPoint.x,
          this.strokeLastPoint.y,
          target
        );
      }
      this.hub.doc.markDirty(this.getDirtyRect() ?? undefined);
    }, 45);
  }

  private stopAirbrushTimer(): void {
    if (this.airbrushTimer !== null) {
      window.clearInterval(this.airbrushTimer);
      this.airbrushTimer = null;
    }
  }

  private cancelStroke(): void {
    this.stopAirbrushTimer();
    this.isDrawing = false;
    this.strokeTargets = [];
    this.strokeRawPath = [];
    this.strokeDirty = null;
  }

  private openBrushContextMenu(clientX: number, clientY: number): void {
    this.closeBrushContextMenu();

    const menu = document.createElement("div");
    menu.className = "pryma-brush-menu";
    menu.addEventListener("pointerdown", (e) => e.stopPropagation());

    const title = document.createElement("div");
    title.className = "pryma-ruler-popover-title";
    const isAirbrush = this.activeTool === "airbrush";
    title.textContent = isAirbrush
      ? "Airbrush Settings"
      : this.activeTool === "eraser"
        ? "Eraser Settings"
        : "Pencil Settings";

    // Size row
    const sizeRow = document.createElement("div");
    sizeRow.className = "pryma-brush-menu-row";
    const sizeLbl = document.createElement("span");
    sizeLbl.className = "pryma-ruler-popover-label";
    sizeLbl.textContent = "Size";
    const sizeSlider = document.createElement("input");
    sizeSlider.type = "range";
    sizeSlider.min = "1";
    sizeSlider.max = String(MAX_BRUSH_SIZE);
    sizeSlider.value = String(this.brushSize);
    sizeSlider.className = "pryma-opacity-slider";
    const sizeVal = document.createElement("span");
    sizeVal.className = "pryma-opacity-value";
    sizeVal.textContent = `${this.brushSize}px`;
    sizeSlider.addEventListener("input", () => {
      const next = Number.parseInt(sizeSlider.value, 10) || 1;
      this.setBrushSize(next);
      sizeVal.textContent = `${this.brushSize}px`;
    });
    sizeRow.append(sizeLbl, sizeSlider, sizeVal);

    // Shape row
    const shapeRow = document.createElement("div");
    shapeRow.className = "pryma-brush-menu-row";
    const shapeLbl = document.createElement("span");
    shapeLbl.className = "pryma-ruler-popover-label";
    shapeLbl.textContent = "Shape";
    const shapeBtnsWrap = document.createElement("div");
    shapeBtnsWrap.className = "pryma-ruler-snap-row";

    const angleRow = document.createElement("div");
    angleRow.className = "pryma-brush-menu-row";

    if (isAirbrush) {
      const defs: Array<{ shape: AirbrushShape; label: string }> = [
        { shape: "circle", label: "●" },
        { shape: "oval", label: "⬭" },
        { shape: "square", label: "■" },
        { shape: "line", label: "╱" },
      ];
      const btns: Array<{ shape: AirbrushShape; btn: HTMLButtonElement }> = [];
      for (const def of defs) {
        const b = document.createElement("button");
        b.type = "button";
        b.className = `pryma-btn-compact ${
          this.airbrushShape === def.shape ? "is-active" : ""
        }`;
        b.textContent = def.label;
        b.addEventListener("click", () => {
          this.setAirbrushShape(def.shape);
          for (const item of btns) {
            item.btn.classList.toggle("is-active", item.shape === def.shape);
          }
          angleRow.style.display = def.shape === "circle" ? "none" : "flex";
        });
        btns.push({ shape: def.shape, btn: b });
        shapeBtnsWrap.appendChild(b);
      }
    } else {
      const circleBtn = document.createElement("button");
      circleBtn.type = "button";
      circleBtn.className = `pryma-btn-compact ${
        this.brushShape === "circle" ? "is-active" : ""
      }`;
      circleBtn.textContent = "● Circle";

      const squareBtn = document.createElement("button");
      squareBtn.type = "button";
      squareBtn.className = `pryma-btn-compact ${
        this.brushShape === "square" ? "is-active" : ""
      }`;
      squareBtn.textContent = "■ Square";

      circleBtn.addEventListener("click", () => {
        this.setBrushShape("circle");
        circleBtn.classList.add("is-active");
        squareBtn.classList.remove("is-active");
      });
      squareBtn.addEventListener("click", () => {
        this.setBrushShape("square");
        squareBtn.classList.add("is-active");
        circleBtn.classList.remove("is-active");
      });

      shapeBtnsWrap.append(circleBtn, squareBtn);
    }
    shapeRow.append(shapeLbl, shapeBtnsWrap);

    // Opacity row
    const activeOp = this.getActiveOpacity();
    const opRow = document.createElement("div");
    opRow.className = "pryma-brush-menu-row";
    const opLbl = document.createElement("span");
    opLbl.className = "pryma-ruler-popover-label";
    opLbl.textContent = "Opacity";
    const opSlider = document.createElement("input");
    opSlider.type = "range";
    opSlider.min = "1";
    opSlider.max = "100";
    opSlider.value = String(activeOp);
    opSlider.className = "pryma-opacity-slider";
    const opVal = document.createElement("span");
    opVal.className = "pryma-opacity-value";
    opVal.textContent = `${activeOp}%`;
    opSlider.addEventListener("input", () => {
      const next = Number.parseInt(opSlider.value, 10) || 100;
      this.setBrushOpacity(next);
      opVal.textContent = `${this.getActiveOpacity()}%`;
    });
    opRow.append(opLbl, opSlider, opVal);

    if (isAirbrush) {
      const angleLbl = document.createElement("span");
      angleLbl.className = "pryma-ruler-popover-label";
      angleLbl.textContent = "Angle";
      const angleSlider = document.createElement("input");
      angleSlider.type = "range";
      angleSlider.min = "0";
      angleSlider.max = "180";
      angleSlider.value = String(this.airbrushAngle);
      angleSlider.className = "pryma-opacity-slider";
      const angleVal = document.createElement("span");
      angleVal.className = "pryma-opacity-value";
      angleVal.textContent = `${this.airbrushAngle}°`;
      angleSlider.addEventListener("input", () => {
        const next = Number.parseInt(angleSlider.value, 10) || 0;
        this.setAirbrushAngle(next);
        angleVal.textContent = `${this.airbrushAngle}°`;
      });
      angleRow.append(angleLbl, angleSlider, angleVal);
      angleRow.style.display = this.airbrushShape === "circle" ? "none" : "flex";

      const softRow = document.createElement("div");
      softRow.className = "pryma-brush-menu-row";
      const softLbl = document.createElement("span");
      softLbl.className = "pryma-ruler-popover-label";
      softLbl.textContent = "Softness";
      const softSlider = document.createElement("input");
      softSlider.type = "range";
      softSlider.min = "0";
      softSlider.max = "100";
      softSlider.value = String(this.airbrushSoftness);
      softSlider.className = "pryma-opacity-slider";
      const softVal = document.createElement("span");
      softVal.className = "pryma-opacity-value";
      softVal.textContent = `${this.airbrushSoftness}%`;
      softSlider.addEventListener("input", () => {
        const next = Number.parseInt(softSlider.value, 10) || 0;
        this.setAirbrushSoftness(next);
        softVal.textContent = `${this.airbrushSoftness}%`;
      });
      softRow.append(softLbl, softSlider, softVal);

      const buildLabel = document.createElement("label");
      buildLabel.className = "pryma-option-check";
      const buildCheck = document.createElement("input");
      buildCheck.type = "checkbox";
      buildCheck.checked = this.airbrushBuildUp;
      buildCheck.addEventListener("change", () => {
        this.airbrushBuildUp = buildCheck.checked;
        this.buildUpCheckbox.checked = this.airbrushBuildUp;
      });
      buildLabel.append(buildCheck, document.createTextNode("Airbrush Build-up"));

      menu.append(title, sizeRow, shapeRow, angleRow, softRow, opRow, buildLabel);
    } else {
      menu.append(title, sizeRow, shapeRow, opRow);
    }
    document.body.appendChild(menu);

    const rect = menu.getBoundingClientRect();
    const left = Math.min(clientX, window.innerWidth - rect.width - 8);
    const top = Math.min(clientY, window.innerHeight - rect.height - 8);
    menu.style.left = `${Math.max(8, left)}px`;
    menu.style.top = `${Math.max(8, top)}px`;

    const onOutside = (e: PointerEvent) => {
      if (e.target instanceof Node && !menu.contains(e.target)) {
        this.closeBrushContextMenu();
      }
    };
    this.brushMenuOutsideHandler = onOutside;
    window.addEventListener("pointerdown", onOutside, true);
    this.brushContextMenu = menu;
  }

  private closeBrushContextMenu(): void {
    if (this.brushMenuOutsideHandler) {
      window.removeEventListener("pointerdown", this.brushMenuOutsideHandler, true);
      this.brushMenuOutsideHandler = null;
    }
    if (this.brushContextMenu) {
      this.brushContextMenu.remove();
      this.brushContextMenu = null;
    }
  }

  private stampPoints(
    pixels: Uint32Array,
    points: Point[],
    target: { startBuffer: Uint32Array; touched: Uint8Array | null }
  ): void {
    const isAirbrush = this.activeTool === "airbrush";
    for (let i = 0; i < points.length; i++) {
      if (isAirbrush) {
        this.stampAirbrushAt(pixels, points[i].x, points[i].y, target);
      } else {
        this.stampBrushAt(pixels, points[i].x, points[i].y, target);
      }
    }
  }

  private stampAirbrushAt(
    pixels: Uint32Array,
    cx: number,
    cy: number,
    target: { startBuffer: Uint32Array; touched: Uint8Array | null }
  ): void {
    const state = this.hub.doc.getState();
    const { width, height, hasSelection, selectionMask } = state;
    const s = this.brushSize;
    const half = Math.floor((s - 1) / 2);
    const xBase = cx - half;
    const yBase = cy - half;
    const mask = getAirbrushMask(
      s,
      this.airbrushShape,
      this.airbrushSoftness,
      this.airbrushAngle
    );

    const x0 = Math.max(0, xBase);
    const y0 = Math.max(0, yBase);
    const x1 = Math.min(width - 1, xBase + s - 1);
    const y1 = Math.min(height - 1, yBase + s - 1);
    if (x0 > x1 || y0 > y1) return;

    const opacityScale = this.airbrushOpacity / 100;
    const [sr, sg, sb] = unpackRgba(this.strokeColor);

    for (let y = y0; y <= y1; y++) {
      const rowOffset = y * width;
      const maskRow = (y - yBase) * s;
      for (let x = x0; x <= x1; x++) {
        const m = mask[maskRow + (x - xBase)];
        if (m === 0) continue;
        const idx = rowOffset + x;
        if (hasSelection && selectionMask[idx] === 0) continue;

        const sa = (m / 255) * opacityScale;
        if (sa <= 0) continue;

        if (!this.airbrushBuildUp && target.touched) {
          const alphaByte = Math.max(1, Math.round(sa * 255));
          if (alphaByte <= target.touched[idx]) continue;
          target.touched[idx] = alphaByte;
          pixels[idx] = this.alphaOverPixel(target.startBuffer[idx], sr, sg, sb, sa);
        } else {
          pixels[idx] = this.alphaOverPixel(pixels[idx], sr, sg, sb, sa);
        }

        this.expandDirty(x, y);
      }
    }
  }

  private alphaOverPixel(
    base: PackedColor,
    sr: number,
    sg: number,
    sb: number,
    sa: number
  ): PackedColor {
    if (sa >= 1) return packRgba(sr, sg, sb, 255);
    const da = ((base >>> 24) & 0xff) / 255;
    if (da <= 0) {
      return packRgba(sr, sg, sb, Math.round(sa * 255));
    }
    const invSa = 1 - sa;
    const outA = sa + da * invSa;
    const [dr, dg, db] = unpackRgba(base);
    return packRgba(
      Math.round((sr * sa + dr * da * invSa) / outA),
      Math.round((sg * sa + dg * da * invSa) / outA),
      Math.round((sb * sa + db * da * invSa) / outA),
      Math.round(outA * 255)
    );
  }

  private stampBrushAt(
    pixels: Uint32Array,
    cx: number,
    cy: number,
    target: { startBuffer: Uint32Array; touched: Uint8Array | null }
  ): void {
    const state = this.hub.doc.getState();
    const { width, height, hasSelection, selectionMask } = state;
    const s = this.brushSize;
    const half = Math.floor((s - 1) / 2);
    const xBase = cx - half;
    const yBase = cy - half;
    const mask = getBrushMask(s, this.brushShape);

    const x0 = Math.max(0, xBase);
    const y0 = Math.max(0, yBase);
    const x1 = Math.min(width - 1, xBase + s - 1);
    const y1 = Math.min(height - 1, yBase + s - 1);

    if (x0 > x1 || y0 > y1) return;

    const fullOpacity = this.brushOpacity >= 100;
    const opacityScale = this.brushOpacity / 100;
    const isEraser = this.activeTool === "eraser";
    const [sr, sg, sb] = unpackRgba(this.strokeColor);

    for (let y = y0; y <= y1; y++) {
      const rowOffset = y * width;
      const maskRow = (y - yBase) * s;
      for (let x = x0; x <= x1; x++) {
        if (mask[maskRow + (x - xBase)] === 0) continue;
        const idx = rowOffset + x;
        if (hasSelection && selectionMask[idx] === 0) continue;

        if (fullOpacity) {
          pixels[idx] = this.strokeColor;
        } else if (target.touched) {
          if (target.touched[idx] !== 0) continue;
          target.touched[idx] = 1;

          const base = target.startBuffer[idx];
          if (isEraser) {
            const baseA = (base >>> 24) & 0xff;
            const nextA = Math.round(baseA * (1 - opacityScale));
            pixels[idx] =
              nextA <= 0 ? 0 : (((nextA & 0xff) << 24) | (base & 0x00ffffff)) >>> 0;
          } else {
            pixels[idx] = this.alphaOverPixel(base, sr, sg, sb, opacityScale);
          }
        }
        this.expandDirty(x, y);
      }
    }
  }

  private expandDirty(x: number, y: number): void {
    if (!this.strokeDirty) {
      this.strokeDirty = { minX: x, minY: y, maxX: x, maxY: y };
    } else {
      if (x < this.strokeDirty.minX) this.strokeDirty.minX = x;
      if (x > this.strokeDirty.maxX) this.strokeDirty.maxX = x;
      if (y < this.strokeDirty.minY) this.strokeDirty.minY = y;
      if (y > this.strokeDirty.maxY) this.strokeDirty.maxY = y;
    }
  }

  private getDirtyRect(): Rect | null {
    if (!this.strokeDirty) return null;
    return {
      x: this.strokeDirty.minX,
      y: this.strokeDirty.minY,
      w: this.strokeDirty.maxX - this.strokeDirty.minX + 1,
      h: this.strokeDirty.maxY - this.strokeDirty.minY + 1,
    };
  }

  private extractRect(
    source: Uint32Array,
    docWidth: number,
    rect: Rect
  ): Uint32Array {
    const out = new Uint32Array(rect.w * rect.h);
    for (let y = 0; y < rect.h; y++) {
      const srcOffset = (rect.y + y) * docWidth + rect.x;
      const dstOffset = y * rect.w;
      out.set(source.subarray(srcOffset, srcOffset + rect.w), dstOffset);
    }
    return out;
  }

  private deselect(): void {
    const state = this.hub.doc.getState();
    if (!state.hasSelection) return;
    const beforeMask = new Uint8Array(state.selectionMask);
    const afterMask = new Uint8Array(state.width * state.height);
    this.hub.history.execute(
      createSelectionCommand(this.hub.doc, "Deselect", beforeMask, afterMask)
    );
  }

  private beginSelection(
    e: ViewportPointerPayload,
    kind: "marquee" | "lasso"
  ): void {
    this.isSelecting = true;
    this.selectKind = kind;
    this.selectModeEffective = e.shiftKey
      ? "add"
      : e.altKey
        ? "subtract"
        : this.selectionMode;
    this.selectStart = { x: e.x, y: e.y };
    this.selectEnd = { x: e.x, y: e.y };

    if (kind === "marquee") {
      this.hub.events.emit("selection:preview", {
        kind: "rect",
        rect: normalizeRect(e.x, e.y, e.x, e.y),
      });
    } else {
      this.lassoPoints = [{ x: e.x, y: e.y }];
      this.hub.events.emit("selection:preview", {
        kind: "lasso",
        points: this.lassoPoints,
      });
    }
  }

  private continueSelection(e: ViewportPointerPayload): void {
    this.selectEnd = { x: e.x, y: e.y };
    if (this.selectKind === "marquee") {
      this.hub.events.emit("selection:preview", {
        kind: "rect",
        rect: normalizeRect(this.selectStart.x, this.selectStart.y, e.x, e.y),
      });
    } else {
      const last = this.lassoPoints[this.lassoPoints.length - 1];
      if (!last || last.x !== e.x || last.y !== e.y) {
        this.lassoPoints.push({ x: e.x, y: e.y });
        this.hub.events.emit("selection:preview", {
          kind: "lasso",
          points: this.lassoPoints,
        });
      }
    }
  }

  private finishSelection(): void {
    if (!this.isSelecting) return;
    const state = this.hub.doc.getState();
    const beforeMask = new Uint8Array(state.selectionMask);

    let incomingMask: Uint8Array;
    const isClickWithoutDrag =
      this.selectStart.x === this.selectEnd.x &&
      this.selectStart.y === this.selectEnd.y;

    if (this.selectKind === "marquee") {
      if (isClickWithoutDrag && this.selectModeEffective === "replace") {
        this.cancelSelectionDrag();
        this.deselect();
        return;
      }
      const rect = normalizeRect(
        this.selectStart.x,
        this.selectStart.y,
        this.selectEnd.x,
        this.selectEnd.y
      );
      incomingMask = buildRectMask(state.width, state.height, rect);
    } else {
      if (this.lassoPoints.length < 3) {
        this.cancelSelectionDrag();
        if (this.selectModeEffective === "replace") {
          this.deselect();
        }
        return;
      }
      incomingMask = buildLassoMask(state.width, state.height, this.lassoPoints);
    }

    const afterMask = combineSelectionMasks(
      beforeMask,
      incomingMask,
      this.selectModeEffective
    );
    const label = this.selectKind === "marquee" ? "Marquee Select" : "Lasso Select";

    this.cancelSelectionDrag();
    this.hub.history.execute(
      createSelectionCommand(this.hub.doc, label, beforeMask, afterMask)
    );
  }

  private cancelSelectionDrag(): void {
    this.isSelecting = false;
    this.lassoPoints = [];
    this.hub.events.emit("selection:preview", null);
  }

  private nudgeMove(dx: number, dy: number): void {
    if (this.isMoving || (dx === 0 && dy === 0)) return;
    const basePayload: ViewportPointerPayload = {
      x: 0,
      y: 0,
      clientX: 0,
      clientY: 0,
      button: 0,
      buttons: 1,
      shiftKey: false,
      altKey: false,
      ctrlKey: false,
      metaKey: false,
    };
    this.beginMove(basePayload);
    if (!this.isMoving) return;
    this.continueMove({ ...basePayload, x: dx, y: dy });
    this.finishMove();
  }

  private beginMove(e: ViewportPointerPayload): void {
    const state = this.hub.doc.getState();
    this.moveStart = { x: e.x, y: e.y };
    this.moveDelta = { x: 0, y: 0 };

    if (state.hasSelection) {
      const layer = this.hub.doc.getActiveLayer();
      if (!layer || !layer.visible) return;

      const total = state.width * state.height;
      const staticBase = new Uint32Array(total);
      const floating = new Uint32Array(total);

      for (let i = 0; i < total; i++) {
        if (state.selectionMask[i] !== 0) {
          floating[i] = layer.pixels[i];
        } else {
          staticBase[i] = layer.pixels[i];
        }
      }

      this.isMoving = true;
      this.moveMode = "selection";
      this.moveLayers = [{ layer, before: new Uint32Array(layer.pixels) }];
      this.moveStaticBase = staticBase;
      this.moveFloating = floating;
      this.moveMaskBefore = new Uint8Array(state.selectionMask);
      return;
    }

    const layers = this.hub.doc.getSelectedLayers();
    if (layers.length === 0) return;

    this.isMoving = true;
    this.moveMode = "node";
    this.moveLayers = layers.map((layer) => ({
      layer,
      before: new Uint32Array(layer.pixels),
    }));
  }

  private continueMove(e: ViewportPointerPayload): void {
    const dx = e.x - this.moveStart.x;
    const dy = e.y - this.moveStart.y;
    if (dx === this.moveDelta.x && dy === this.moveDelta.y) return;
    this.moveDelta = { x: dx, y: dy };

    const state = this.hub.doc.getState();
    const { width, height } = state;

    if (
      this.moveMode === "selection" &&
      this.moveLayers.length === 1 &&
      this.moveStaticBase &&
      this.moveFloating &&
      this.moveMaskBefore
    ) {
      const layer = this.moveLayers[0].layer;
      layer.pixels.set(this.moveStaticBase);

      for (let y = 0; y < height; y++) {
        const ny = y + dy;
        if (ny < 0 || ny >= height) continue;
        const srcRow = y * width;
        const dstRow = ny * width;
        for (let x = 0; x < width; x++) {
          const nx = x + dx;
          if (nx < 0 || nx >= width) continue;
          const px = this.moveFloating[srcRow + x];
          if (px !== 0) {
            layer.pixels[dstRow + nx] = px;
          }
        }
      }

      const shiftedMask = shiftMask(this.moveMaskBefore, width, height, dx, dy);
      this.hub.doc.setSelectionMask(shiftedMask);
      this.hub.doc.markDirty();
      return;
    }

    for (const item of this.moveLayers) {
      shiftPixels(item.before, item.layer.pixels, width, height, dx, dy);
    }
    this.hub.doc.markDirty();
  }

  private finishMove(): void {
    if (!this.isMoving) return;

    const state = this.hub.doc.getState();
    const { width, height } = state;
    const moved = this.moveDelta.x !== 0 || this.moveDelta.y !== 0;

    if (moved && this.moveLayers.length > 0) {
      const patches: LayerBufferPatch[] = [];
      for (const item of this.moveLayers) {
        const diffRect = this.computeDiffRect(
          item.before,
          item.layer.pixels,
          width,
          height
        );
        if (!diffRect) continue;
        patches.push({
          layerId: item.layer.id,
          rect: diffRect,
          before: this.extractRect(item.before, width, diffRect),
          after: this.extractRect(item.layer.pixels, width, diffRect),
        });
      }

      if (patches.length > 0 || this.moveMode === "selection") {
        const label =
          this.moveMode === "selection" ? "Move Selection" : "Move Layer";
        const afterMask =
          this.moveMode === "selection"
            ? new Uint8Array(state.selectionMask)
            : undefined;
        this.hub.history.pushExecuted(
          createMoveCommand(
            this.hub.doc,
            label,
            patches,
            this.moveMaskBefore ?? undefined,
            afterMask
          )
        );
      }
    }

    this.cancelMove();
  }

  private cancelMove(): void {
    this.isMoving = false;
    this.moveLayers = [];
    this.moveStaticBase = null;
    this.moveFloating = null;
    this.moveMaskBefore = null;
  }

  private computeDiffRect(
    before: Uint32Array,
    after: Uint32Array,
    width: number,
    height: number
  ): Rect | null {
    let minX = width;
    let minY = height;
    let maxX = -1;
    let maxY = -1;

    for (let y = 0; y < height; y++) {
      const rowOffset = y * width;
      for (let x = 0; x < width; x++) {
        const idx = rowOffset + x;
        if (before[idx] !== after[idx]) {
          if (x < minX) minX = x;
          if (x > maxX) maxX = x;
          if (y < minY) minY = y;
          if (y > maxY) maxY = y;
        }
      }
    }

    if (maxX === -1) return null;
    return {
      x: minX,
      y: minY,
      w: maxX - minX + 1,
      h: maxY - minY + 1,
    };
  }

  private clearSelectionPixels(): void {
    const state = this.hub.doc.getState();
    if (!state.hasSelection) return;

    const layers = this.hub.doc.getSelectedLayers();
    if (layers.length === 0) return;

    const { width, height, selectionMask, selectionBounds } = state;
    const x0 = selectionBounds ? selectionBounds.x : 0;
    const y0 = selectionBounds ? selectionBounds.y : 0;
    const x1 = selectionBounds ? selectionBounds.x + selectionBounds.w - 1 : width - 1;
    const y1 = selectionBounds ? selectionBounds.y + selectionBounds.h - 1 : height - 1;

    const patches: Array<{
      layerId: string;
      rect: Rect;
      before: Uint32Array;
      after: Uint32Array;
    }> = [];
    let dirtyUnion: Rect | null = null;

    for (const layer of layers) {
      let minX = width;
      let minY = height;
      let maxX = -1;
      let maxY = -1;

      for (let y = y0; y <= y1; y++) {
        const rowOffset = y * width;
        for (let x = x0; x <= x1; x++) {
          const idx = rowOffset + x;
          if (selectionMask[idx] !== 0 && layer.pixels[idx] !== 0) {
            if (x < minX) minX = x;
            if (x > maxX) maxX = x;
            if (y < minY) minY = y;
            if (y > maxY) maxY = y;
          }
        }
      }

      if (maxX === -1) continue;

      const rect: Rect = {
        x: minX,
        y: minY,
        w: maxX - minX + 1,
        h: maxY - minY + 1,
      };
      const before = this.hub.doc.readPixelRect(layer.id, rect);

      for (let y = rect.y; y < rect.y + rect.h; y++) {
        const rowOffset = y * width;
        for (let x = rect.x; x < rect.x + rect.w; x++) {
          const idx = rowOffset + x;
          if (selectionMask[idx] !== 0) {
            layer.pixels[idx] = 0;
          }
        }
      }

      const after = this.hub.doc.readPixelRect(layer.id, rect);
      patches.push({ layerId: layer.id, rect, before, after });

      if (!dirtyUnion) {
        dirtyUnion = { ...rect };
      } else {
        const ux0 = Math.min(dirtyUnion.x, rect.x);
        const uy0 = Math.min(dirtyUnion.y, rect.y);
        const ux1 = Math.max(dirtyUnion.x + dirtyUnion.w, rect.x + rect.w);
        const uy1 = Math.max(dirtyUnion.y + dirtyUnion.h, rect.y + rect.h);
        dirtyUnion = { x: ux0, y: uy0, w: ux1 - ux0, h: uy1 - uy0 };
      }
    }

    if (patches.length === 0 || !dirtyUnion) return;

    this.hub.history.pushExecuted(
      createMoveCommand(this.hub.doc, "Clear Selection", patches)
    );
    this.hub.doc.markDirty(dirtyUnion);
  }
}
