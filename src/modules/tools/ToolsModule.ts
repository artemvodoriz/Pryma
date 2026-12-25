import {
  attachLabelScrub,
  blendPackedPixel,
  buildUnifiedLayerBuffer,
  cloneExportCropZone,
  cloneLayerOverscan,
  cloneShapeLayerData,
  compositeNodeTree,
  createDefaultEaseSide,
  createToggleSwitch,
  ensureUnifiedBounds,
  evaluateTimelineOverrides,
  evaluateTransformAtFrame,
  extractWindowFromUnified,
  getAirbrushMask,
  getBrushMask,
  getSymmetrySectorIndex,
  getTiledRangeBounds,
  isInsideTiledPreviewBounds,
  isPointInSymmetrySector,
  isTiledX,
  isTiledY,
  mapSymmetryPoints,
  nearestPeriodicPoint,
  normalizeTiledMode,
  packRgba,
  rasterizeShapeLayerData,
  sampleRawLayerPixel,
  sampleReferenceColorAt,
  setIcon,
  shiftLayerNonDestructive,
  shiftLayerTiled,
  shiftMaskTiled,
  STORAGE_PRESSURE_PREFS_KEY,
  syncUnifiedToLayer,
  translateShapeItem,
  translateShapeLayerData,
  unpackRgba,
  wrapTileCoord,
  wrapTilePoint,
  type AirbrushShape,
  type BrushShape,
  type Command,
  type DocumentNode,
  type ExportCropZone,
  type EyedropperSampleMode,
  type IconId,
  type LayerNode,
  type LayerOverscan,
  type MoveOverlayState,
  type PackedColor,
  type PixelPatch,
  type PrymaHub,
  type PrymaModule,
  type Rect,
  type ShapeLayerData,
  type SymmetrySource,
  type TiledMode,
  type TimelineData,
  type TimelineTransformKey,
  type ToggleSwitchHandle,
  type ToolId,
  type UnifiedLayerBuffer,
  type ViewportPointerPayload,
} from "../../core";
import { HotkeyController } from "./HotkeyController";
import { ShapeToolsController } from "./ShapeToolsController";
import { ShapesPanelController } from "./ShapesPanelController";
import { getToolIconSvg } from "./toolIcons";
import {
  bresenhamLine,
  collectMatchedRgbIndices,
  collectMatchedRgbIndicesUnified,
  filterPixelPerfect,
  floodFill,
  floodFillUnified,
  pixelStepLine,
  snapLine15Deg,
  type FloodFillSectorClip,
  type Point,
} from "./pixelOps";
import {
  computeEffectiveBrushSize,
  lerpBrushSize,
  loadPressurePrefs,
  normalizePressure,
  savePressurePrefs,
  smoothPressure,
  type PressureToolPrefs,
} from "./pressureMath";
import {
  buildLassoMask,
  buildRectMask,
  combineSelectionMasks,
  createMoveCommand,
  createSelectionCommand,
  normalizeRect,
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
  { id: "shapes", badge: "U", title: "Shapes (U)" },
  { id: "pen", badge: "P", title: "Pen (P)" },
  { id: "crop", badge: "C", title: "Crop (C)" },
  { id: "zoom", badge: "Z", title: "Zoom (Z)" },
];

/** Tools whose toolbar icon mirrors horizontally in left-handed mode to match their canvas cursor. */
const MIRRORABLE_TOOL_ICONS = new Set<ToolId>([
  "pencil",
  "eraser",
  "airbrush",
  "bucket",
  "eyedropper",
  "lasso",
  "pen",
  "zoom",
]);

const MAX_BRUSH_SIZE = 256;

/**
 * Tools module: unified Spring-Loaded hotkey controller, left toolbar,
 * tool options bar, and raster tools (Pencil, Eraser, Bucket, Eyedropper, Zoom).
 */
export class ToolsModule implements PrymaModule {
  readonly id = "mod-tools";

  private hub!: PrymaHub;
  private hotkeys!: HotkeyController;
  private shapeTools!: ShapeToolsController;
  private shapesPanel!: ShapesPanelController;

  private activeTool: ToolId = "pencil";
  private primaryTool: ToolId = "pencil";
  private pencilSize = 1;
  private eraserSize = 1;
  private airbrushSize = 16;
  private brushShape: BrushShape = "circle";
  private brushOpacity = 100;
  private eraserOpacity = 100;
  private bucketOpacity = 100;
  private airbrushShape: AirbrushShape = "circle";
  private airbrushSoftness = 80;
  private airbrushAngle = 0;
  private airbrushOpacity = 35;
  private airbrushBuildUp = false;
  private airbrushTimer: number | null = null;
  private pixelPerfect = true;
  private eraserPixelPerfect = true;
  private pressurePrefs: PressureToolPrefs = {
    pencil: false,
    eraser: false,
    airbrush: false,
  };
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
  private opacityGroup!: HTMLElement;
  private opacityInput!: HTMLInputElement;
  private buildUpSwitch!: ToggleSwitchHandle;
  private ppSwitch!: ToggleSwitchHandle;
  private pressureSwitch!: ToggleSwitchHandle;
  private bucketMode: "fill" | "replace" = "fill";
  private bucketModeGroup!: HTMLElement;
  private readonly bucketModeButtons = new Map<
    "fill" | "replace",
    HTMLButtonElement
  >();
  private replaceSessionActive = false;
  private bucketContiguous = true;
  private bucketContiguousSwitch!: ToggleSwitchHandle;
  private selModeGroup!: HTMLElement;
  private readonly selModeButtons = new Map<SelectionMode, HTMLButtonElement>();
  private eyedropperMode: EyedropperSampleMode = "composite";
  private eyedropperModeGroup!: HTMLElement;
  private readonly eyedropperModeButtons = new Map<
    EyedropperSampleMode,
    HTMLButtonElement
  >();
  private isTemporaryTool = false;
  private cachedCompositeBuf: Uint32Array | null = null;
  private compositeCacheDirty = true;
  private moveShiftStep = 10;
  private moveStepGroup!: HTMLElement;
  private moveStepInput!: HTMLInputElement;
  private moveWithCropZone = false;
  private moveWithCropZoneSwitch!: ToggleSwitchHandle;
  private selectionHudEl!: HTMLElement;
  private cropToLayerBtn!: HTMLButtonElement;
  private copyToLayerBtn!: HTMLButtonElement;
  private brushContextMenu: HTMLElement | null = null;
  private brushMenuOutsideHandler: ((e: PointerEvent) => void) | null = null;

  // Ctrl+Opt+Drag brush resize state
  private isResizingBrush = false;
  private resizeAnchor: Point = { x: 0, y: 0 };
  private resizeStartClientX = 0;
  private resizeStartSize = 1;

  // Scrubby zoom drag state (Z)
  private isZoomDragging = false;
  private currentZoom = 1;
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
  private strokeOffCanvas = false;
  private strokeTiledMode: TiledMode = "off";
  private strokeSymmetry: SymmetrySource | null = null;
  private strokeSymmetrySector = 0;
  private pendingPickedColor: PackedColor | null = null;
  private strokeTargets: Array<{
    layerId: string;
    alphaLocked: boolean;
    startBuffer: Uint32Array;
    startOverscan: LayerOverscan | undefined;
    startUnified: UnifiedLayerBuffer | null;
    unified: UnifiedLayerBuffer | null;
    touched: Uint8Array | null;
  }> = [];
  private strokeColor: PackedColor = 0;
  private strokeOrigin: Point = { x: 0, y: 0 };
  private strokeOriginSize = 1;
  private strokeIsShiftClickLine = false;
  private strokeLastPoint: Point = { x: 0, y: 0 };
  private strokeLastEffectiveSize = 1;
  private strokePressureActive = false;
  private strokeRawPressure = 1;
  private lastEmittedPressureSize: number | null = null;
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

  private polygonalLasso = false;
  private polyLassoSwitch!: ToggleSwitchHandle;
  // Active selection drag state (M / L)
  private isSelecting = false;
  private isPolygonalSelecting = false;
  private selectKind: "marquee" | "lasso" = "marquee";
  private selectModeEffective: SelectionMode = "replace";
  private selectStart: Point = { x: 0, y: 0 };
  private selectEnd: Point = { x: 0, y: 0 };
  private selectSymmetry: SymmetrySource | null = null;
  private selectSymmetrySector = 0;
  private lassoPoints: Point[] = [];
  private polyHoverPoint: Point = { x: 0, y: 0 };
  private lastPolyClickTime = 0;

  // Active move state (V)
  private isMoving = false;
  private moveStart: Point = { x: 0, y: 0 };
  private moveLockedAxis: "h" | "v" | "nwse" | "nesw" | null = null;
  private moveOverlayOrigin: Omit<MoveOverlayState, "dx" | "dy"> | null = null;
  private moveDelta: Point = { x: 0, y: 0 };
  private moveMode: "selection" | "node" | "timeline-folder" = "node";
  private moveLayers: Array<{
    layer: LayerNode;
    before: Uint32Array;
    beforeOverscan?: LayerOverscan;
    beforeShape?: ShapeLayerData;
    selectedItemIds?: string[];
  }> = [];
  private moveCropZones: Array<{
    nodeId: string;
    before: ExportCropZone;
  }> = [];
  private moveFolderTracks: Array<{
    trackId: string;
    baseDx: number;
    baseDy: number;
  }> = [];
  private moveFolderFrame = 0;
  private moveFolderBeforeTl: TimelineData | null = null;
  private moveStaticBase: Uint32Array | null = null;
  private moveStaticBaseUnified: UnifiedLayerBuffer | null = null;
  private moveFloating: Uint32Array | null = null;
  private moveMaskBefore: Uint8Array | null = null;

  private readonly unsubscribers: Array<() => void> = [];

  init(hub: PrymaHub): void {
    this.hub = hub;
    this.pressurePrefs = loadPressurePrefs(STORAGE_PRESSURE_PREFS_KEY);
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
      getToolForKeyCode: (code) => {
        const actionId = this.hub.hotkeys.getToolForBareCode(code);
        if (!actionId || !actionId.startsWith("tool.")) return null;
        return actionId.slice(5) as ToolId;
      },
      matchesBrushDec: (e) => this.hub.hotkeys.matches(e, "tool.brush-dec"),
      matchesBrushInc: (e) => this.hub.hotkeys.matches(e, "tool.brush-inc"),
    });

    this.mountSelectionHud();
    this.shapesPanel = new ShapesPanelController(this.hub);
    this.bindEvents();
    this.setTool("pencil", false);
    this.hub.events.emit("tool:brush-size", { size: this.brushSize });
    this.emitAirbrushParams();
    this.hub.events.emit("tool:brush-opacity", { opacity: this.brushOpacity });
  }

  dispose(): void {
    this.stopAirbrushTimer();
    this.closeBrushContextMenu();
    this.shapesPanel.dispose();
    this.shapeTools.dispose();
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
    this.selectionHudEl.remove();
  }

  private mountToolbar(): void {
    for (const def of TOOL_BUTTONS) {
      const btn = document.createElement("button");
      btn.type = "button";
      btn.className = MIRRORABLE_TOOL_ICONS.has(def.id)
        ? "pryma-tool-btn is-mirrorable"
        : "pryma-tool-btn";
      if (getToolIconSvg(def.id as IconId)) {
        setIcon(btn, def.id as IconId);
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
    const sizeLbl = document.createElement("span");
    sizeLbl.textContent = "Size (px):";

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
    attachLabelScrub(sizeLbl, this.sizeInput, { dispatchChangeLive: true });
    this.sizeGroup.append(sizeLbl, this.sizeInput);

    this.shapeGroup = document.createElement("div");
    this.shapeGroup.className = "pryma-option-group";
    const shapeLbl = document.createElement("span");
    shapeLbl.textContent = "Shape:";
    this.shapeGroup.appendChild(shapeLbl);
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
    const airShapeLbl = document.createElement("span");
    airShapeLbl.textContent = "Shape:";
    this.airShapeGroup.appendChild(airShapeLbl);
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
    const angleLbl = document.createElement("span");
    angleLbl.textContent = "Angle (°):";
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
    attachLabelScrub(angleLbl, this.angleInput, { dispatchChangeLive: true });
    this.angleGroup.append(angleLbl, this.angleInput);

    this.softnessGroup = document.createElement("label");
    this.softnessGroup.className = "pryma-option-group";
    const softLbl = document.createElement("span");
    softLbl.textContent = "Softness (%):";
    this.softnessInput = document.createElement("input");
    this.softnessInput.type = "number";
    this.softnessInput.min = "0";
    this.softnessInput.max = "100";
    this.softnessInput.value = String(this.airbrushSoftness);
    this.softnessInput.className = "pryma-option-input";
    this.softnessInput.title = "Airbrush edge softness (0–100%)";
    this.softnessInput.addEventListener("change", () => {
      const parsed = Number.parseInt(this.softnessInput.value, 10);
      this.setAirbrushSoftness(Number.isNaN(parsed) ? 80 : parsed);
    });
    attachLabelScrub(softLbl, this.softnessInput, { dispatchChangeLive: true });
    this.softnessGroup.append(softLbl, this.softnessInput);

    this.opacityGroup = document.createElement("label");
    this.opacityGroup.className = "pryma-option-group";
    const opLbl = document.createElement("span");
    opLbl.textContent = "Opacity (%):";

    this.opacityInput = document.createElement("input");
    this.opacityInput.type = "number";
    this.opacityInput.min = "1";
    this.opacityInput.max = "100";
    this.opacityInput.value = String(this.brushOpacity);
    this.opacityInput.className = "pryma-option-input";
    this.opacityInput.title = "Opacity (1–100%)";
    attachLabelScrub(opLbl, this.opacityInput, { dispatchChangeLive: true });

    this.opacityInput.addEventListener("change", () => {
      const parsed = Number.parseInt(this.opacityInput.value, 10);
      this.setBrushOpacity(Number.isNaN(parsed) ? 100 : parsed);
    });
    this.opacityGroup.append(opLbl, this.opacityInput);

    this.ppSwitch = createToggleSwitch({
      label: "Pixel-Perfect",
      checked: this.pixelPerfect,
      title: "Remove redundant L-shaped corners on 1px strokes",
      onChange: (checked) => {
        if (this.activeTool === "eraser") {
          this.eraserPixelPerfect = checked;
        } else {
          this.pixelPerfect = checked;
        }
      },
    });

    this.pressureSwitch = createToggleSwitch({
      label: "Pressure",
      checked: this.getPressureEnabledForTool(this.activeTool),
      title: "Scale brush size with pen pressure (max = current Size)",
      onChange: (checked) => {
        const target = this.isTemporaryTool ? this.primaryTool : this.activeTool;
        this.setPressureEnabledForTool(target, checked);
      },
    });

    this.buildUpSwitch = createToggleSwitch({
      label: "Airbrush",
      checked: this.airbrushBuildUp,
      title: "Accumulate spray opacity while holding in one spot",
      onChange: (checked) => {
        this.airbrushBuildUp = checked;
      },
    });

    this.bucketModeGroup = document.createElement("div");
    this.bucketModeGroup.className = "pryma-option-group";
    const bucketModes: Array<{
      mode: "fill" | "replace";
      label: string;
      title: string;
    }> = [
      {
        mode: "fill",
        label: "Fill",
        title: "Fill with Primary color (right-click for Secondary)",
      },
      {
        mode: "replace",
        label: "Replace",
        title: "Click a color to replace its RGB across matching pixels with live preview",
      },
    ];
    for (const def of bucketModes) {
      const btn = document.createElement("button");
      btn.type = "button";
      btn.className = "pryma-btn-compact";
      btn.textContent = def.label;
      btn.title = def.title;
      btn.addEventListener("click", () => {
        this.bucketMode = def.mode;
        this.syncBucketModeButtons();
        this.updateBucketToolbarIcon();
        if (this.activeTool === "bucket") {
          const isFill = this.bucketMode === "fill";
          this.opacityGroup.style.display = isFill ? "flex" : "none";
          this.bucketContiguousSwitch.row.style.display = isFill
            ? "flex"
            : "none";
        }
      });
      this.bucketModeButtons.set(def.mode, btn);
      this.bucketModeGroup.appendChild(btn);
    }
    this.syncBucketModeButtons();

    this.bucketContiguousSwitch = createToggleSwitch({
      label: "Contiguous",
      checked: this.bucketContiguous,
      title: "Affect only connected pixels (hold Cmd to toggle all matching pixels)",
      onChange: (checked) => {
        this.bucketContiguous = checked;
        this.updateBucketToolbarIcon();
        this.hub.events.emit("tool:bucket-contiguous", { contiguous: checked });
      },
    });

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
        this.emitLassoState();
      });
      this.selModeButtons.set(def.mode, btn);
      this.selModeGroup.appendChild(btn);
    }
    this.syncSelectionModeButtons();

    this.polyLassoSwitch = createToggleSwitch({
      label: "Polygonal",
      checked: this.polygonalLasso,
      title: "Polygonal Lasso mode (or hold Cmd while using Lasso)",
      onChange: (checked) => {
        this.setPolygonalLasso(checked);
      },
    });

    this.moveStepGroup = document.createElement("label");
    this.moveStepGroup.className = "pryma-option-group";
    const stepLbl = document.createElement("span");
    stepLbl.textContent = "Shift Step (px):";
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
    attachLabelScrub(stepLbl, this.moveStepInput, { dispatchChangeLive: true });
    this.moveStepGroup.append(stepLbl, this.moveStepInput);

    this.moveWithCropZoneSwitch = createToggleSwitch({
      label: "Move Crop Zone",
      checked: this.moveWithCropZone,
      title: "Move attached Export Crop Zone along with the layer or folder",
      onChange: (checked) => {
        this.moveWithCropZone = checked;
      },
    });

    this.eyedropperModeGroup = document.createElement("div");
    this.eyedropperModeGroup.className = "pryma-option-group";
    const eyeModes: Array<{
      mode: EyedropperSampleMode;
      label: string;
      title: string;
    }> = [
      {
        mode: "composite",
        label: "Composite",
        title: "Sample final visible color with all layer effects (Option while drawing)",
      },
      {
        mode: "raw",
        label: "Raw Layer",
        title: "Sample raw un-adjusted pixel from the active layer (Shift+Option while drawing)",
      },
    ];
    for (const def of eyeModes) {
      const btn = document.createElement("button");
      btn.type = "button";
      btn.className = "pryma-btn-compact";
      btn.textContent = def.label;
      btn.title = def.title;
      btn.addEventListener("click", () => {
        this.eyedropperMode = def.mode;
        this.syncEyedropperModeButtons();
        this.hub.events.emit("tool:eyedropper-mode", { mode: def.mode });
      });
      this.eyedropperModeButtons.set(def.mode, btn);
      this.eyedropperModeGroup.appendChild(btn);
    }
    this.syncEyedropperModeButtons();

    this.optionsWrap.append(
      this.shapeGroup,
      this.airShapeGroup,
      this.angleGroup,
      this.sizeGroup,
      this.opacityGroup,
      this.softnessGroup,
      this.buildUpSwitch.row,
      this.ppSwitch.row,
      this.pressureSwitch.row,
      this.bucketModeGroup,
      this.bucketContiguousSwitch.row,
      this.selModeGroup,
      this.polyLassoSwitch.row,
      this.moveStepGroup,
      this.moveWithCropZoneSwitch.row,
      this.eyedropperModeGroup
    );
    this.shapeTools = new ShapeToolsController(this.hub);
    this.optionsWrap.appendChild(this.shapeTools.root);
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
    this.hub.events.emit("tool:brush-opacity", { opacity: this.brushOpacity });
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
    this.hub.events.emit("tool:brush-opacity", { opacity: this.brushOpacity });
  }

  private setAirbrushSoftness(next: number): void {
    const clamped = Math.max(0, Math.min(100, Math.round(next)));
    this.airbrushSoftness = clamped;
    this.softnessInput.value = String(clamped);
    this.emitAirbrushParams();
    this.hub.events.emit("tool:brush-opacity", { opacity: this.brushOpacity });
  }

  private getActiveOpacity(): number {
    const targetTool =
      this.activeTool === "pencil" ||
      this.activeTool === "eraser" ||
      this.activeTool === "airbrush" ||
      this.activeTool === "bucket"
        ? this.activeTool
        : this.primaryTool;
    if (targetTool === "airbrush") return this.airbrushOpacity;
    if (targetTool === "bucket") return this.bucketOpacity;
    if (targetTool === "eraser") return this.eraserOpacity;
    return this.brushOpacity;
  }

  private setBrushOpacity(next: number): void {
    const clamped = Math.max(1, Math.min(100, Math.round(next)));
    const targetTool =
      this.activeTool === "pencil" ||
      this.activeTool === "eraser" ||
      this.activeTool === "airbrush" ||
      this.activeTool === "bucket"
        ? this.activeTool
        : this.primaryTool;
    if (targetTool === "airbrush") {
      this.airbrushOpacity = clamped;
      this.emitAirbrushParams();
    } else if (targetTool === "bucket") {
      this.bucketOpacity = clamped;
    } else if (targetTool === "eraser") {
      this.eraserOpacity = clamped;
      this.hub.events.emit("tool:brush-opacity", { opacity: clamped });
    } else {
      this.brushOpacity = clamped;
      this.hub.events.emit("tool:brush-opacity", { opacity: clamped });
    }
    this.opacityInput.value = String(clamped);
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

  private syncBucketModeButtons(): void {
    for (const [mode, btn] of this.bucketModeButtons) {
      btn.classList.toggle("is-active", mode === this.bucketMode);
    }
  }

  private updateBucketToolbarIcon(): void {
    const bucketBtn = this.buttonMap.get("bucket");
    if (!bucketBtn) return;
    if (this.activeTool === "bucket" && this.bucketMode === "replace") {
      setIcon(bucketBtn, "bucketRoller");
      return;
    }
    const contiguous =
      this.activeTool === "bucket"
        ? this.bucketContiguous !== this.isStepSnapDown
        : this.bucketContiguous;
    setIcon(bucketBtn, contiguous ? "bucket" : "bucketRoller");
  }

  private updateLassoToolbarIcon(): void {
    const lassoBtn = this.buttonMap.get("lasso");
    if (!lassoBtn) return;
    const poly =
      this.activeTool === "lasso"
        ? this.polygonalLasso !== this.isStepSnapDown
        : this.polygonalLasso;
    setIcon(lassoBtn, poly ? "lassoPoly" : "lasso");
  }

  private setPolygonalLasso(checked: boolean): void {
    this.polygonalLasso = checked;
    this.polyLassoSwitch.setChecked(checked);
    this.updateLassoToolbarIcon();
    this.emitLassoState();
  }

  private emitLassoState(): void {
    this.hub.events.emit("tool:lasso-state", {
      polygonal: this.polygonalLasso,
      mode: this.selectionMode,
    });
  }

  private bindEvents(): void {
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape" && this.brushContextMenu) {
        this.closeBrushContextMenu();
        return;
      }

      if (this.shapeTools?.onKeyDown(e)) {
        return;
      }

      if (this.isPolygonalSelecting) {
        if (e.key === "Escape") {
          e.preventDefault();
          this.cancelSelectionDrag();
          return;
        }
        if (e.key === "Enter") {
          e.preventDefault();
          this.finishSelection();
          return;
        }
        if (e.key === "Backspace") {
          e.preventDefault();
          if (this.lassoPoints.length > 1) {
            this.lassoPoints.pop();
            this.emitLassoPreview([...this.lassoPoints, this.polyHoverPoint]);
          } else {
            this.cancelSelectionDrag();
          }
          return;
        }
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
          this.updateLassoToolbarIcon();
          this.updateBucketToolbarIcon();
        }
        return;
      }

      if (this.hub.hotkeys.matches(e, "selection.deselect")) {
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

      if (
        this.hub.hotkeys.matches(e, "selection.clear") ||
        (!e.ctrlKey &&
          !e.metaKey &&
          !e.altKey &&
          (e.code === "Backspace" ||
            e.code === "Delete" ||
            e.key === "Backspace" ||
            e.key === "Delete"))
      ) {
        const target = e.target;
        const isInputFocused =
          target instanceof HTMLElement &&
          (target.tagName === "INPUT" ||
            target.tagName === "TEXTAREA" ||
            target.isContentEditable);

        if (
          !isInputFocused &&
          !this.isTransforming &&
          this.hub.doc.hasActiveDocument()
        ) {
          e.preventDefault();
          if (this.hub.doc.getState().hasSelection) {
            this.clearSelectionPixels();
          } else {
            this.hub.events.emit("layers:delete-active", {});
          }
          return;
        }
      }

      if (!e.ctrlKey && !e.metaKey && !e.altKey) {
        const target = e.target;
        const isInputFocused =
          target instanceof HTMLElement &&
          (target.tagName === "INPUT" ||
            target.tagName === "TEXTAREA" ||
            target.isContentEditable);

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

        if (
          this.isZoomKeyDown &&
          !isInputFocused &&
          this.hub.doc.hasActiveDocument()
        ) {
          const isZoomIn =
            e.code === "Equal" || e.code === "NumpadAdd" || e.key === "+";
          const isZoomOut =
            e.code === "Minus" || e.code === "NumpadSubtract" || e.key === "-";
          if (isZoomIn || isZoomOut) {
            e.preventDefault();
            this.hotkeys?.markActionUsed();
            this.clearZoomDigitBuffer();
            const factor = this.computeZoomClickFactor(isZoomIn ? 1 : -1, false);
            this.hub.events.emit("viewport:set-zoom", {
              zoom: this.currentZoom * factor,
            });
            return;
          }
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
        this.updateLassoToolbarIcon();
        this.updateBucketToolbarIcon();
      }
    };

    const onBlur = () => {
      this.isZoomKeyDown = false;
      this.clearZoomDigitBuffer();
      if (this.isShiftDown || this.isStepSnapDown) {
        this.isShiftDown = false;
        this.isStepSnapDown = false;
        this.updateShiftLinePreview();
        this.updateLassoToolbarIcon();
        this.updateBucketToolbarIcon();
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
      this.hub.events.on("layer:selected", () => {
        this.updateShiftLinePreview();
        this.syncSelectionHud();
        this.syncMoveCropZoneOption();
      }),
      this.hub.events.on("layers:selection-changed", () => {
        this.syncMoveCropZoneOption();
      }),
      this.hub.events.on("layer:updated", () => {
        this.compositeCacheDirty = true;
        this.syncSelectionHud();
        if (!this.isMoving) {
          this.syncMoveCropZoneOption();
        }
      }),
      this.hub.events.on("selection:changed", () => {
        this.syncSelectionHud();
        this.syncMoveCropZoneOption();
      }),
      this.hub.events.on("history:changed", () => {
        this.syncMoveCropZoneOption();
      }),
      this.hub.events.on("tabs:changed", () => {
        this.syncMoveCropZoneOption();
      }),
      this.hub.events.on("transform:state", ({ active }) => {
        this.isTransforming = active;
        this.hotkeys.setTransforming(active);
        if (active) {
          this.clearShiftLinePreview();
        }
        this.syncSelectionHud();
      }),
      this.hub.events.on("tool:select", ({ toolId }) => {
        this.setTool(toolId, false);
      }),
      this.hub.events.on("viewport:zoom", ({ zoom }) => {
        this.currentZoom = zoom;
      }),
      this.hub.events.on("viewport:pointerdown", (e) => this.onPointerDown(e)),
      this.hub.events.on("viewport:pointermove", (e) => this.onPointerMove(e)),
      this.hub.events.on("viewport:pointerup", (e) => this.onPointerUp(e)),
      this.hub.events.on("document:created", () => {
        this.compositeCacheDirty = true;
        this.lastStrokeEnd = null;
        this.cancelStroke();
        this.cancelSelectionDrag();
        this.cancelMove();
        this.updateShiftLinePreview();
        this.syncSelectionHud();
        this.syncMoveCropZoneOption();
      }),
      this.hub.events.on("document:dirty", () => {
        this.compositeCacheDirty = true;
      }),
      this.hub.events.on("layer:added", () => {
        this.compositeCacheDirty = true;
        this.syncMoveCropZoneOption();
      }),
      this.hub.events.on("layer:removed", () => {
        this.compositeCacheDirty = true;
        this.syncMoveCropZoneOption();
      }),
      this.hub.events.on("layer:reordered", () => {
        this.compositeCacheDirty = true;
      }),
      this.hub.events.on("timeline:changed", () => {
        this.compositeCacheDirty = true;
      }),
      this.hub.events.on("timeline:frame-changed", () => {
        this.compositeCacheDirty = true;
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
    this.isTemporaryTool = temporary;
    if (!temporary) {
      this.primaryTool = toolId;
    }

    if (this.brushContextMenu && !temporary) {
      const rect = this.brushContextMenu.getBoundingClientRect();
      if (
        toolId === "pencil" ||
        toolId === "eraser" ||
        toolId === "airbrush"
      ) {
        this.openBrushContextMenu(rect.left, rect.top);
      } else {
        this.closeBrushContextMenu();
      }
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
    this.pressureSwitch.row.style.display = showAnyBrush ? "flex" : "none";
    if (showAnyBrush) {
      this.pressureSwitch.setChecked(this.getPressureEnabledForTool(optionsTool));
    }
    this.shapeGroup.style.display = showSolidBrush ? "flex" : "none";
    this.airShapeGroup.style.display = showAirbrush ? "flex" : "none";
    this.angleGroup.style.display =
      showAirbrush && this.airbrushShape !== "circle" ? "flex" : "none";
    this.softnessGroup.style.display = showAirbrush ? "flex" : "none";
    this.opacityGroup.style.display =
      showAnyBrush || (optionsTool === "bucket" && this.bucketMode === "fill")
        ? "flex"
        : "none";
    this.buildUpSwitch.row.style.display = showAirbrush ? "flex" : "none";
    this.ppSwitch.row.style.display = showSolidBrush ? "flex" : "none";
    this.bucketModeGroup.style.display =
      optionsTool === "bucket" ? "flex" : "none";
    this.bucketContiguousSwitch.row.style.display =
      optionsTool === "bucket" && this.bucketMode === "fill" ? "flex" : "none";
    if (optionsTool === "bucket") {
      this.updateBucketToolbarIcon();
    }
    if (showSolidBrush) {
      this.ppSwitch.setChecked(
        optionsTool === "eraser" ? this.eraserPixelPerfect : this.pixelPerfect
      );
    }
    this.selModeGroup.style.display = showSel ? "flex" : "none";
    this.polyLassoSwitch.row.style.display =
      optionsTool === "lasso" ? "flex" : "none";
    this.moveStepGroup.style.display = optionsTool === "move" ? "flex" : "none";
    this.syncMoveCropZoneOption();
    this.eyedropperModeGroup.style.display =
      optionsTool === "eyedropper" ? "flex" : "none";
    const showShapeOptions = !temporary || toolId === this.primaryTool;
    this.shapeTools.setActiveTool(toolId, showShapeOptions);

    if (showAnyBrush) {
      this.sizeInput.value = String(this.getBrushSizeForTool(optionsTool));
    }
    if (showAnyBrush || optionsTool === "bucket") {
      const op =
        optionsTool === "airbrush"
          ? this.airbrushOpacity
          : optionsTool === "bucket"
            ? this.bucketOpacity
            : optionsTool === "eraser"
              ? this.eraserOpacity
              : this.brushOpacity;
      this.opacityInput.value = String(op);
    }
    if (toolId === "pencil" || toolId === "eraser" || toolId === "airbrush") {
      this.hub.events.emit("tool:brush-size", {
        size: this.getBrushSizeForTool(toolId),
      });
    }
    if (toolId === "pencil" || toolId === "eraser") {
      this.hub.events.emit("tool:brush-opacity", {
        opacity: toolId === "eraser" ? this.eraserOpacity : this.brushOpacity,
      });
    }

    this.hub.events.emit("tool:changed", { toolId, temporary });
    this.syncSelectionHud();
    this.updateShiftLinePreview();
  }

  private getBrushSizeForTool(toolId: ToolId = this.activeTool): number {
    if (toolId === "eraser") return this.eraserSize;
    if (toolId === "airbrush") return this.airbrushSize;
    return this.pencilSize;
  }

  private getPressureEnabledForTool(toolId: ToolId = this.activeTool): boolean {
    if (toolId === "eraser") return this.pressurePrefs.eraser;
    if (toolId === "airbrush") return this.pressurePrefs.airbrush;
    if (toolId === "pencil") return this.pressurePrefs.pencil;
    return false;
  }

  private setPressureEnabledForTool(toolId: ToolId, enabled: boolean): void {
    if (toolId === "eraser") {
      this.pressurePrefs.eraser = enabled;
    } else if (toolId === "airbrush") {
      this.pressurePrefs.airbrush = enabled;
    } else if (toolId === "pencil") {
      this.pressurePrefs.pencil = enabled;
    } else {
      return;
    }
    savePressurePrefs(STORAGE_PRESSURE_PREFS_KEY, this.pressurePrefs);
    this.pressureSwitch.setChecked(enabled);
  }

  private emitPressureSize(size: number | null): void {
    if (this.lastEmittedPressureSize === size) return;
    this.lastEmittedPressureSize = size;
    this.hub.events.emit("tool:pressure-size", { size });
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
    if (this.hub.symmetryEditActive && this.activeTool !== "zoom") return;
    if (this.isTransforming && this.activeTool !== "zoom") return;
    this.hotkeys.markActionUsed();

    if (this.activeTool === "zoom") {
      if (e.button !== 0 && e.button !== 2) return;
      if (e.button === 2) {
        if (e.altKey) {
          this.hub.events.emit("viewport:set-zoom", { zoom: 1 });
        } else {
          this.hub.events.emit("viewport:zoom-at", {
            factor: this.computeZoomClickFactor(-1, e.shiftKey),
            px: e.x,
            py: e.y,
          });
        }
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
      this.pickColorAt(e.x, e.y, e.button === 2, e.shiftKey);
      return;
    }

    if (this.activeTool === "bucket") {
      if (this.bucketMode === "replace") {
        if (e.button !== 0) return;
        this.applyReplaceColor(e.x, e.y);
        return;
      }
      if (e.button !== 0 && e.button !== 2) return;
      this.applyBucketFill(e.x, e.y, e.button === 2, e.metaKey || e.ctrlKey);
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
        const { width, height } = this.hub.doc.getState();
        const tiledMode = this.getTiledMode();
        const inCanvas =
          tiledMode !== "off"
            ? isInsideTiledPreviewBounds(e.x, e.y, width, height, tiledMode)
            : e.x >= 0 && e.y >= 0 && e.x < width && e.y < height;
        if (inCanvas) {
          this.openBrushContextMenu(e.clientX, e.clientY);
        }
        return;
      }
      if (e.button !== 0) return;
      this.beginStroke(e);
      return;
    }

    if (this.activeTool === "marquee" || this.activeTool === "lasso") {
      if (this.activeTool === "lasso" && this.isPolygonalSelecting) {
        if (e.button === 2) {
          this.hub.suppressPasteboardMenuUntil = performance.now() + 250;
          this.finishSelection();
          return;
        }
        if (e.button === 0) {
          this.addPolygonalPoint(e);
        }
        return;
      }
      if (e.button === 2) {
        const { width, height } = this.hub.doc.getState();
        const tiledMode = this.getTiledMode();
        const inCanvas =
          tiledMode !== "off"
            ? isInsideTiledPreviewBounds(e.x, e.y, width, height, tiledMode)
            : e.x >= 0 && e.y >= 0 && e.x < width && e.y < height;
        if (inCanvas) {
          this.deselect();
        }
        return;
      }
      if (e.button !== 0) return;
      this.beginSelection(e, this.activeTool);
      return;
    }

    if (this.activeTool === "shapes" || this.activeTool === "pen") {
      this.shapeTools.onPointerDown(e);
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
      this.pickColorAt(e.x, e.y, (e.buttons & 2) !== 0, e.shiftKey);
      return;
    }

    if (this.isSelecting) {
      this.continueSelection(e);
      return;
    }

    if (this.activeTool === "shapes" || this.activeTool === "pen") {
      this.shapeTools.onPointerMove(e);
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
        if (e.altKey) {
          this.hub.events.emit("viewport:fit", {});
        } else {
          this.hub.events.emit("viewport:zoom-at", {
            factor: this.computeZoomClickFactor(1, e.shiftKey),
            px: this.zoomAnchor.x,
            py: this.zoomAnchor.y,
          });
        }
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
      if (!this.isPolygonalSelecting) {
        this.finishSelection();
      }
      return;
    }
    if (this.activeTool === "shapes" || this.activeTool === "pen") {
      this.shapeTools.onPointerUp(e);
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

  private syncEyedropperModeButtons(): void {
    for (const [mode, btn] of this.eyedropperModeButtons) {
      btn.classList.toggle("is-active", mode === this.eyedropperMode);
    }
  }

  private getCompositePixelAt(x: number, y: number): PackedColor {
    const state = this.hub.doc.getState();
    const total = state.width * state.height;
    if (x < 0 || y < 0 || x >= state.width || y >= state.height) return 0;
    if (
      this.compositeCacheDirty ||
      !this.cachedCompositeBuf ||
      this.cachedCompositeBuf.length !== total
    ) {
      if (!this.cachedCompositeBuf || this.cachedCompositeBuf.length !== total) {
        this.cachedCompositeBuf = new Uint32Array(total);
      } else {
        this.cachedCompositeBuf.fill(0);
      }
      const overrides = evaluateTimelineOverrides(state.timeline);
      compositeNodeTree(
        state.nodes,
        this.cachedCompositeBuf,
        state.width,
        state.height,
        1,
        overrides
      );
      this.compositeCacheDirty = false;
    }
    return this.cachedCompositeBuf[y * state.width + x] ?? 0;
  }

  private getTiledMode(): TiledMode {
    if (!this.hub.doc.hasActiveDocument()) return "off";
    return normalizeTiledMode(this.hub.doc.getState().rulers.tiledMode);
  }

  private pickColorAt(
    x: number,
    y: number,
    secondary: boolean,
    shiftKey = false
  ): void {
    const state = this.hub.doc.getState();
    const tiledMode = this.getTiledMode();
    const pt =
      tiledMode !== "off"
        ? wrapTilePoint(x, y, state.width, state.height, tiledMode)
        : { x, y };
    const sx = pt.x;
    const sy = pt.y;
    const useRaw = this.isTemporaryTool
      ? shiftKey
      : this.eyedropperMode === "raw" || shiftKey;
    const hasRefs =
      state.references.length > 0 && this.hub.registry.isLoaded("mod-refboard");

    let sampled: PackedColor = 0;
    if (useRaw) {
      sampled = sampleRawLayerPixel(
        state.nodes,
        this.hub.doc.getActiveNode(),
        state.width,
        state.height,
        sx,
        sy
      );
      if (((sampled >>> 24) & 0xff) === 0 && hasRefs) {
        sampled = sampleReferenceColorAt(state.references, x + 0.5, y + 0.5);
      }
    } else {
      const refPx = hasRefs
        ? sampleReferenceColorAt(state.references, x + 0.5, y + 0.5)
        : 0;
      const refAlpha = (refPx >>> 24) & 0xff;
      if (refAlpha === 255) {
        sampled = refPx;
      } else if (refAlpha > 0) {
        const bg = this.getCompositePixelAt(sx, sy);
        sampled = ((bg >>> 24) & 0xff) > 0 ? blendPackedPixel(bg, refPx, "normal") : refPx;
      } else {
        sampled = this.getCompositePixelAt(sx, sy);
      }
    }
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
    return this.hub.doc.getDrawableTargetLayers();
  }

  private applyBucketFill(
    x: number,
    y: number,
    useSecondary: boolean,
    cmdToggle = false
  ): void {
    const layers = this.getDrawableTargetLayers();
    if (layers.length === 0) return;

    const contiguous = cmdToggle
      ? !this.bucketContiguous
      : this.bucketContiguous;
    const state = this.hub.doc.getState();
    const tiledMode = this.getTiledMode();
    const clickPt =
      tiledMode !== "off"
        ? wrapTilePoint(x, y, state.width, state.height, tiledMode)
        : { x, y };
    const fillColor = useSecondary ? state.secondaryColor : state.primaryColor;
    this.hub.events.emit("color:used", { color: fillColor });

    const activeSym = this.hub.doc.getActiveSymmetrySource();
    const startPoints = activeSym
      ? mapSymmetryPoints(clickPt.x, clickPt.y, activeSym, true)
      : [clickPt];

    if (this.hub.drawOffCanvas && tiledMode !== "xy") {
      const snaps: Array<{
        layer: LayerNode;
        beforePixels: Uint32Array;
        beforeOverscan: LayerOverscan | undefined;
        afterPixels: Uint32Array;
        afterOverscan: LayerOverscan | undefined;
      }> = [];

      for (const layer of layers) {
        const beforePixels = new Uint32Array(layer.pixels);
        const beforeOverscan = cloneLayerOverscan(layer.overscan);
        const unified = buildUnifiedLayerBuffer(
          layer.pixels,
          layer.overscan,
          state.width,
          state.height
        );
        let anyChanged = false;
        for (const sp of startPoints) {
          const sectorClip =
            activeSym && activeSym.clipMode === "clipped"
              ? {
                  source: activeSym,
                  sectorIndex: getSymmetrySectorIndex(sp.x, sp.y, activeSym),
                }
              : undefined;
          const changed = floodFillUnified(
            unified,
            state.width,
            state.height,
            sp.x,
            sp.y,
            fillColor,
            state.hasSelection,
            state.selectionMask,
            this.bucketOpacity,
            Boolean(layer.alphaLocked),
            contiguous,
            sectorClip,
            tiledMode
          );
          if (changed) anyChanged = true;
          if (!contiguous && (!activeSym || activeSym.clipMode !== "clipped")) {
            break;
          }
        }
        if (!anyChanged) continue;

        const next = extractWindowFromUnified(unified, {
          x: 0,
          y: 0,
          w: state.width,
          h: state.height,
        });
        layer.pixels = next.pixels;
        layer.overscan = next.overscan;
        snaps.push({
          layer,
          beforePixels,
          beforeOverscan,
          afterPixels: new Uint32Array(next.pixels),
          afterOverscan: cloneLayerOverscan(next.overscan),
        });
      }

      if (snaps.length === 0) return;

      const doc = this.hub.doc;
      this.hub.history.pushExecuted({
        id: crypto.randomUUID(),
        label: "Bucket Fill",
        execute() {
          for (const s of snaps) {
            s.layer.pixels = new Uint32Array(s.afterPixels);
            s.layer.overscan = cloneLayerOverscan(s.afterOverscan);
          }
          doc.markDirty();
        },
        undo() {
          for (const s of snaps) {
            s.layer.pixels = new Uint32Array(s.beforePixels);
            s.layer.overscan = cloneLayerOverscan(s.beforeOverscan);
          }
          doc.markDirty();
        },
      });
      this.hub.doc.markDirty();
      return;
    }

    const patches: PixelPatch[] = [];
    let dirtyUnion: Rect | null = null;

    for (const layer of layers) {
      const beforeSnapshot = new Uint32Array(layer.pixels);
      let layerDirty: Rect | null = null;
      for (const sp of startPoints) {
        const sectorClip =
          activeSym && activeSym.clipMode === "clipped"
            ? {
                source: activeSym,
                sectorIndex: getSymmetrySectorIndex(sp.x, sp.y, activeSym),
              }
            : undefined;
        const dr = floodFill(
          layer.pixels,
          state.width,
          state.height,
          sp.x,
          sp.y,
          fillColor,
          state.hasSelection,
          state.selectionMask,
          this.bucketOpacity,
          Boolean(layer.alphaLocked),
          contiguous,
          sectorClip,
          tiledMode
        );
        if (dr) {
          if (!layerDirty) {
            layerDirty = { ...dr };
          } else {
            const lx0 = Math.min(layerDirty.x, dr.x);
            const ly0 = Math.min(layerDirty.y, dr.y);
            const lx1 = Math.max(layerDirty.x + layerDirty.w, dr.x + dr.w);
            const ly1 = Math.max(layerDirty.y + layerDirty.h, dr.y + dr.h);
            layerDirty = { x: lx0, y: ly0, w: lx1 - lx0, h: ly1 - ly0 };
          }
        }
        if (!contiguous && (!activeSym || activeSym.clipMode !== "clipped")) {
          break;
        }
      }

      if (!layerDirty) continue;

      const before = this.extractRect(beforeSnapshot, state.width, layerDirty);
      const after = this.hub.doc.readPixelRect(layer.id, layerDirty);
      patches.push({
        layerId: layer.id,
        rect: layerDirty,
        before,
        after,
      });

      if (!dirtyUnion) {
        dirtyUnion = { ...layerDirty };
      } else {
        const ux0 = Math.min(dirtyUnion.x, layerDirty.x);
        const uy0 = Math.min(dirtyUnion.y, layerDirty.y);
        const ux1 = Math.max(dirtyUnion.x + dirtyUnion.w, layerDirty.x + layerDirty.w);
        const uy1 = Math.max(dirtyUnion.y + dirtyUnion.h, layerDirty.y + layerDirty.h);
        dirtyUnion = { x: ux0, y: uy0, w: ux1 - ux0, h: uy1 - uy0 };
      }
    }

    if (patches.length === 0 || !dirtyUnion) return;

    this.hub.history.pushExecuted(
      createMoveCommand(this.hub.doc, "Bucket Fill", patches)
    );
    this.hub.doc.markDirty(dirtyUnion);
  }

  private applyReplaceColor(x: number, y: number): void {
    if (this.replaceSessionActive) {
      document.querySelector<HTMLElement>(".pryma-color-modal")?.focus();
      return;
    }
    if (this.hub.isGlobalHistoryLocked) return;

    const layers = this.getDrawableTargetLayers();
    if (layers.length === 0) return;

    const state = this.hub.doc.getState();
    const tiledMode = this.getTiledMode();
    const clickPt =
      tiledMode !== "off"
        ? wrapTilePoint(x, y, state.width, state.height, tiledMode)
        : { x, y };
    const cx = clickPt.x;
    const cy = clickPt.y;
    if (
      state.hasSelection &&
      (cx < 0 ||
        cy < 0 ||
        cx >= state.width ||
        cy >= state.height ||
        state.selectionMask[cy * state.width + cx] === 0)
    ) {
      return;
    }

    // Replace mode always targets all matching RGB pixels regardless of Contiguous.
    const contiguous = false;
    const activeSym = this.hub.doc.getActiveSymmetrySource();
    const startPoints = activeSym
      ? mapSymmetryPoints(cx, cy, activeSym, true)
      : [{ x: cx, y: cy }];
    const clippedSectors: FloodFillSectorClip[] | undefined =
      activeSym && activeSym.clipMode === "clipped"
        ? startPoints.map((sp) => ({
            source: activeSym,
            sectorIndex: getSymmetrySectorIndex(sp.x, sp.y, activeSym),
          }))
        : undefined;

    const doc = this.hub.doc;

    if (this.hub.drawOffCanvas && tiledMode !== "xy") {
      const prepared = layers.map((layer) => ({
        layer,
        unified: buildUnifiedLayerBuffer(
          layer.pixels,
          layer.overscan,
          state.width,
          state.height
        ),
      }));

      let seedColor = 0;
      for (const item of prepared) {
        const ux = cx - item.unified.minX;
        const uy = cy - item.unified.minY;
        if (
          ux < 0 ||
          uy < 0 ||
          ux >= item.unified.width ||
          uy >= item.unified.height
        ) {
          continue;
        }
        const px = item.unified.pixels[uy * item.unified.width + ux];
        if (((px >>> 24) & 0xff) > 0) {
          seedColor = px;
          break;
        }
      }
      if (((seedColor >>> 24) & 0xff) === 0) return;

      const seedRgb = seedColor & 0x00ffffff;
      const targets: Array<{
        layer: LayerNode;
        unified: UnifiedLayerBuffer;
        indices: Int32Array;
        beforeColors: Uint32Array;
        beforePixels: Uint32Array;
        beforeOverscan: LayerOverscan | undefined;
      }> = [];

      for (const item of prepared) {
        const indices = collectMatchedRgbIndicesUnified(
          item.unified,
          state.width,
          state.height,
          startPoints,
          seedRgb,
          state.hasSelection,
          state.selectionMask,
          contiguous,
          clippedSectors,
          tiledMode
        );
        if (!indices) continue;

        const beforeColors = new Uint32Array(indices.length);
        for (let i = 0; i < indices.length; i++) {
          beforeColors[i] = item.unified.pixels[indices[i]];
        }
        targets.push({
          layer: item.layer,
          unified: item.unified,
          indices,
          beforeColors,
          beforePixels: new Uint32Array(item.layer.pixels),
          beforeOverscan: cloneLayerOverscan(item.layer.overscan),
        });
      }

      if (targets.length === 0) return;

      const applyRgb = (newRgb: number): void => {
        for (const t of targets) {
          for (let i = 0; i < t.indices.length; i++) {
            t.unified.pixels[t.indices[i]] =
              ((t.beforeColors[i] & 0xff000000) | newRgb) >>> 0;
          }
          const next = extractWindowFromUnified(t.unified, {
            x: 0,
            y: 0,
            w: state.width,
            h: state.height,
          });
          t.layer.pixels = next.pixels;
          t.layer.overscan = next.overscan;
        }
        doc.markDirty();
      };

      const restoreBefore = (): void => {
        for (const t of targets) {
          t.layer.pixels = new Uint32Array(t.beforePixels);
          t.layer.overscan = cloneLayerOverscan(t.beforeOverscan);
        }
        doc.markDirty();
      };

      this.replaceSessionActive = true;
      this.hub.events.emit("color:pick-custom", {
        initialColor: ((seedColor | 0xff000000) >>> 0),
        title: "Replace Color",
        onPreview: (color) => {
          applyRgb(color & 0x00ffffff);
        },
        onCancel: () => {
          this.replaceSessionActive = false;
          restoreBefore();
        },
        onCommit: (color) => {
          this.replaceSessionActive = false;
          const newRgb = color & 0x00ffffff;
          if (newRgb === seedRgb) {
            restoreBefore();
            return;
          }
          applyRgb(newRgb);
          const snaps = targets.map((t) => ({
            layer: t.layer,
            beforePixels: t.beforePixels,
            beforeOverscan: t.beforeOverscan,
            afterPixels: new Uint32Array(t.layer.pixels),
            afterOverscan: cloneLayerOverscan(t.layer.overscan),
          }));
          this.hub.events.emit("color:used", {
            color: ((color | 0xff000000) >>> 0),
          });
          this.hub.history.pushExecuted({
            id: crypto.randomUUID(),
            label: "Replace Color",
            execute() {
              for (const s of snaps) {
                s.layer.pixels = new Uint32Array(s.afterPixels);
                s.layer.overscan = cloneLayerOverscan(s.afterOverscan);
              }
              doc.markDirty();
            },
            undo() {
              for (const s of snaps) {
                s.layer.pixels = new Uint32Array(s.beforePixels);
                s.layer.overscan = cloneLayerOverscan(s.beforeOverscan);
              }
              doc.markDirty();
            },
          });
          doc.markDirty();
        },
      });
      return;
    }

    if (cx < 0 || cy < 0 || cx >= state.width || cy >= state.height) return;

    const seedIdx = cy * state.width + cx;
    let seedColor = 0;
    for (const layer of layers) {
      const px = layer.pixels[seedIdx];
      if (((px >>> 24) & 0xff) > 0) {
        seedColor = px;
        break;
      }
    }
    if (((seedColor >>> 24) & 0xff) === 0) return;

    const seedRgb = seedColor & 0x00ffffff;
    const targets: Array<{
      layer: LayerNode;
      indices: Int32Array;
      beforeColors: Uint32Array;
      dirtyRect: Rect;
    }> = [];
    let dirtyUnion: Rect | null = null;

    for (const layer of layers) {
      const res = collectMatchedRgbIndices(
        layer.pixels,
        state.width,
        state.height,
        startPoints,
        seedRgb,
        state.hasSelection,
        state.selectionMask,
        contiguous,
        clippedSectors,
        tiledMode
      );
      if (!res) continue;

      const beforeColors = new Uint32Array(res.indices.length);
      for (let i = 0; i < res.indices.length; i++) {
        beforeColors[i] = layer.pixels[res.indices[i]];
      }
      targets.push({
        layer,
        indices: res.indices,
        beforeColors,
        dirtyRect: res.dirtyRect,
      });

      if (!dirtyUnion) {
        dirtyUnion = { ...res.dirtyRect };
      } else {
        const ux0 = Math.min(dirtyUnion.x, res.dirtyRect.x);
        const uy0 = Math.min(dirtyUnion.y, res.dirtyRect.y);
        const ux1 = Math.max(
          dirtyUnion.x + dirtyUnion.w,
          res.dirtyRect.x + res.dirtyRect.w
        );
        const uy1 = Math.max(
          dirtyUnion.y + dirtyUnion.h,
          res.dirtyRect.y + res.dirtyRect.h
        );
        dirtyUnion = { x: ux0, y: uy0, w: ux1 - ux0, h: uy1 - uy0 };
      }
    }

    if (targets.length === 0 || !dirtyUnion) return;
    const unionRect = dirtyUnion;

    const applyRgb = (newRgb: number): void => {
      for (const t of targets) {
        for (let i = 0; i < t.indices.length; i++) {
          t.layer.pixels[t.indices[i]] =
            ((t.beforeColors[i] & 0xff000000) | newRgb) >>> 0;
        }
      }
      doc.markDirty(unionRect);
    };

    const restoreBefore = (): void => {
      for (const t of targets) {
        for (let i = 0; i < t.indices.length; i++) {
          t.layer.pixels[t.indices[i]] = t.beforeColors[i];
        }
      }
      doc.markDirty(unionRect);
    };

    this.replaceSessionActive = true;
    this.hub.events.emit("color:pick-custom", {
      initialColor: ((seedColor | 0xff000000) >>> 0),
      title: "Replace Color",
      onPreview: (color) => {
        applyRgb(color & 0x00ffffff);
      },
      onCancel: () => {
        this.replaceSessionActive = false;
        restoreBefore();
      },
      onCommit: (color) => {
        this.replaceSessionActive = false;
        const newRgb = color & 0x00ffffff;
        if (newRgb === seedRgb) {
          restoreBefore();
          return;
        }
        const patches: PixelPatch[] = [];
        for (const t of targets) {
          for (let i = 0; i < t.indices.length; i++) {
            t.layer.pixels[t.indices[i]] = t.beforeColors[i];
          }
          const before = this.extractRect(
            t.layer.pixels,
            state.width,
            t.dirtyRect
          );
          for (let i = 0; i < t.indices.length; i++) {
            t.layer.pixels[t.indices[i]] =
              ((t.beforeColors[i] & 0xff000000) | newRgb) >>> 0;
          }
          const after = this.extractRect(
            t.layer.pixels,
            state.width,
            t.dirtyRect
          );
          patches.push({
            layerId: t.layer.id,
            rect: t.dirtyRect,
            before,
            after,
          });
        }
        this.hub.events.emit("color:used", {
          color: ((color | 0xff000000) >>> 0),
        });
        this.hub.history.pushExecuted(
          createMoveCommand(doc, "Replace Color", patches)
        );
        doc.markDirty(unionRect);
      },
    });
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
    const tiledMode = this.getTiledMode();
    this.strokeTiledMode = tiledMode;
    const offCanvas = this.hub.drawOffCanvas && tiledMode !== "xy";
    this.strokeOffCanvas = offCanvas;
    const activeSym = this.hub.doc.getActiveSymmetrySource();
    this.strokeSymmetry = activeSym ? { ...activeSym } : null;
    const symOrigin =
      tiledMode !== "off"
        ? wrapTilePoint(e.x, e.y, state.width, state.height, tiledMode)
        : { x: e.x, y: e.y };
    this.strokeSymmetrySector = activeSym
      ? getSymmetrySectorIndex(symOrigin.x, symOrigin.y, activeSym)
      : 0;
    this.clearShiftLinePreview();
    const isAirbrush = this.activeTool === "airbrush";
    // Holding Cmd/Ctrl (without Shift, which uses Shift+Cmd for pixel-step lines) enables temporary Alpha Lock for this stroke.
    const tempAlphaLock =
      (this.activeTool === "pencil" || isAirbrush) &&
      (e.metaKey || e.ctrlKey) &&
      !e.shiftKey;
    const activeOpacity = this.getActiveOpacity();
    const needTouched =
      isAirbrush ? !this.airbrushBuildUp : activeOpacity < 100;
    this.strokeTargets = layers.map((layer) => {
      const startUnified = offCanvas
        ? buildUnifiedLayerBuffer(
            layer.pixels,
            layer.overscan,
            state.width,
            state.height
          )
        : null;
      const unified = startUnified
        ? { ...startUnified, pixels: new Uint32Array(startUnified.pixels) }
        : null;
      const touchedLen = needTouched
        ? unified
          ? unified.width * unified.height
          : state.width * state.height
        : 0;
      return {
        layerId: layer.id,
        alphaLocked: Boolean(layer.alphaLocked) || tempAlphaLock,
        startBuffer: new Uint32Array(layer.pixels),
        startOverscan: offCanvas ? cloneLayerOverscan(layer.overscan) : undefined,
        startUnified,
        unified,
        touched: needTouched ? new Uint8Array(touchedLen) : null,
      };
    });
    this.strokeColor = color;
    this.strokeOrigin = { x: e.x, y: e.y };
    this.strokeLastPoint = { x: e.x, y: e.y };
    this.strokeDirty = null;

    const pressureEnabled = this.getPressureEnabledForTool(this.activeTool);
    const isPen = e.pointerType === "pen";
    this.strokePressureActive = pressureEnabled && isPen && this.brushSize > 1;
    const normPressure = normalizePressure(
      e.pressure,
      e.pointerType,
      pressureEnabled && isPen
    );
    this.strokeRawPressure = normPressure;
    const initialSize = this.strokePressureActive
      ? computeEffectiveBrushSize(this.brushSize, normPressure)
      : this.brushSize;
    this.strokeOriginSize = initialSize;
    this.strokeLastEffectiveSize = initialSize;
    this.emitPressureSize(this.strokePressureActive ? initialSize : null);

    const targetKey = layers.map((l) => l.id).join(",");
    if (
      e.shiftKey &&
      this.lastStrokeEnd &&
      this.lastStrokeEnd.targetKey === targetKey
    ) {
      this.strokeIsShiftClickLine = true;
      const startPt = nearestPeriodicPoint(
        this.lastStrokeEnd.point.x,
        this.lastStrokeEnd.point.y,
        e.x,
        e.y,
        state.width,
        state.height,
        tiledMode
      );
      this.strokeOrigin = { ...startPt };
      const useSteps = e.metaKey || e.ctrlKey;
      const linePts = useSteps
        ? pixelStepLine(startPt.x, startPt.y, e.x, e.y)
        : bresenhamLine(startPt.x, startPt.y, e.x, e.y);
      this.strokeRawPath = linePts;
      for (let i = 0; i < layers.length; i++) {
        this.stampPoints(
          layers[i].pixels,
          linePts,
          this.strokeTargets[i],
          initialSize
        );
        if (offCanvas && this.strokeTargets[i].unified) {
          syncUnifiedToLayer(
            this.strokeTargets[i].unified!,
            layers[i],
            state.width,
            state.height
          );
        }
      }
      if (linePts.length > 0) {
        this.strokeLastPoint = { ...linePts[linePts.length - 1] };
      }
    } else {
      this.strokeIsShiftClickLine = false;
      this.strokeRawPath = [{ x: e.x, y: e.y }];
      for (let i = 0; i < layers.length; i++) {
        if (isAirbrush) {
          this.stampAirbrushAt(
            layers[i].pixels,
            e.x,
            e.y,
            this.strokeTargets[i],
            initialSize
          );
        } else {
          this.stampBrushAt(
            layers[i].pixels,
            e.x,
            e.y,
            this.strokeTargets[i],
            initialSize
          );
        }
        if (offCanvas && this.strokeTargets[i].unified) {
          syncUnifiedToLayer(
            this.strokeTargets[i].unified!,
            layers[i],
            state.width,
            state.height
          );
        }
      }
    }

    if (isAirbrush && this.airbrushBuildUp) {
      this.startAirbrushTimer();
    }

    this.hub.doc.markDirty(offCanvas ? undefined : (this.getDirtyRect() ?? undefined));
  }

  private continueStroke(e: ViewportPointerPayload): void {
    if (this.strokeTargets.length === 0) return;

    if (e.shiftKey) {
      this.strokeDirty = null;
      const useSteps = e.metaKey || e.ctrlKey;
      const linePts = useSteps
        ? pixelStepLine(this.strokeOrigin.x, this.strokeOrigin.y, e.x, e.y)
        : this.strokeIsShiftClickLine
          ? bresenhamLine(this.strokeOrigin.x, this.strokeOrigin.y, e.x, e.y)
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
      const state = this.hub.doc.getState();
      let lineSizes: number | number[] = this.brushSize;
      if (this.strokePressureActive) {
        const norm = normalizePressure(e.pressure, e.pointerType, true);
        this.strokeRawPressure = smoothPressure(this.strokeRawPressure, norm);
        const endSize = computeEffectiveBrushSize(
          this.brushSize,
          this.strokeRawPressure
        );
        this.strokeLastEffectiveSize = endSize;
        this.emitPressureSize(endSize);
        if (linePts.length > 0) {
          const maxLen = Math.max(1, linePts.length - 1);
          lineSizes = linePts.map((_, idx) =>
            lerpBrushSize(
              this.strokeOriginSize,
              endSize,
              idx / maxLen,
              this.brushSize
            )
          );
        } else {
          lineSizes = endSize;
        }
      }
      for (const target of this.strokeTargets) {
        const layer = this.hub.doc.findNode(target.layerId);
        if (!layer || layer.kind !== "layer") continue;
        this.resetStrokeTargetToStart(target, layer);
        this.stampPoints(layer.pixels, linePts, target, lineSizes);
        if (this.strokeOffCanvas && target.unified) {
          syncUnifiedToLayer(target.unified, layer, state.width, state.height);
        }
      }
      this.strokeLastPoint =
        linePts.length > 0 ? { ...linePts[linePts.length - 1] } : { x: e.x, y: e.y };
      this.hub.doc.markDirty();
      return;
    }

    const samples =
      this.strokePressureActive && e.coalesced && e.coalesced.length > 1
        ? e.coalesced
        : [{ x: e.x, y: e.y, pressure: e.pressure ?? 1 }];
    const state = this.hub.doc.getState();
    const usePixelPerfect =
      (this.activeTool === "pencil" && this.pixelPerfect) ||
      (this.activeTool === "eraser" && this.eraserPixelPerfect);
    let anyChanged = false;

    for (const sample of samples) {
      let nextSize = this.brushSize;
      if (this.strokePressureActive) {
        const norm = normalizePressure(sample.pressure, "pen", true);
        this.strokeRawPressure = smoothPressure(this.strokeRawPressure, norm);
        nextSize = computeEffectiveBrushSize(
          this.brushSize,
          this.strokeRawPressure
        );
        this.emitPressureSize(nextSize);
      }

      if (
        sample.x === this.strokeLastPoint.x &&
        sample.y === this.strokeLastPoint.y
      ) {
        if (
          this.strokePressureActive &&
          nextSize !== this.strokeLastEffectiveSize
        ) {
          for (const target of this.strokeTargets) {
            const layer = this.hub.doc.findNode(target.layerId);
            if (!layer || layer.kind !== "layer") continue;
            if (this.activeTool === "airbrush") {
              this.stampAirbrushAt(
                layer.pixels,
                sample.x,
                sample.y,
                target,
                nextSize
              );
            } else {
              this.stampBrushAt(
                layer.pixels,
                sample.x,
                sample.y,
                target,
                nextSize
              );
            }
            if (this.strokeOffCanvas && target.unified) {
              syncUnifiedToLayer(target.unified, layer, state.width, state.height);
            }
          }
          this.strokeLastEffectiveSize = nextSize;
          anyChanged = true;
        }
        continue;
      }

      const segment = bresenhamLine(
        this.strokeLastPoint.x,
        this.strokeLastPoint.y,
        sample.x,
        sample.y
      );

      if (usePixelPerfect && this.brushSize === 1) {
        for (let i = 1; i < segment.length; i++) {
          this.strokeRawPath.push(segment[i]);
        }
        this.strokeDirty = null;
        const filtered = filterPixelPerfect(this.strokeRawPath);
        for (const target of this.strokeTargets) {
          const layer = this.hub.doc.findNode(target.layerId);
          if (!layer || layer.kind !== "layer") continue;
          this.resetStrokeTargetToStart(target, layer);
          this.stampPoints(layer.pixels, filtered, target, 1);
          if (this.strokeOffCanvas && target.unified) {
            syncUnifiedToLayer(target.unified, layer, state.width, state.height);
          }
        }
      } else {
        const size0 = this.strokeLastEffectiveSize;
        const size1 = nextSize;
        const maxLen = Math.max(1, segment.length - 1);
        const step =
          this.activeTool === "airbrush" && this.airbrushBuildUp
            ? Math.max(1, Math.floor(Math.min(size0, size1) / 4))
            : 1;
        const sampledSegment: Point[] = [];
        const sampledSizes: number[] = [];
        for (let idx = 0; idx < segment.length; idx++) {
          if (
            step > 1 &&
            (idx === 0 || (idx % step !== 0 && idx !== segment.length - 1))
          ) {
            continue;
          }
          sampledSegment.push(segment[idx]);
          sampledSizes.push(
            this.strokePressureActive
              ? lerpBrushSize(size0, size1, idx / maxLen, this.brushSize)
              : this.brushSize
          );
        }
        for (const target of this.strokeTargets) {
          const layer = this.hub.doc.findNode(target.layerId);
          if (!layer || layer.kind !== "layer") continue;
          this.stampPoints(layer.pixels, sampledSegment, target, sampledSizes);
          if (this.strokeOffCanvas && target.unified) {
            syncUnifiedToLayer(target.unified, layer, state.width, state.height);
          }
        }
      }

      this.strokeLastPoint = { x: sample.x, y: sample.y };
      this.strokeLastEffectiveSize = nextSize;
      anyChanged = true;
    }

    if (anyChanged) {
      this.hub.doc.markDirty(
        this.strokeOffCanvas ? undefined : (this.getDirtyRect() ?? undefined)
      );
    }
  }

  private finishStroke(): void {
    if (!this.isDrawing || this.strokeTargets.length === 0) {
      this.cancelStroke();
      return;
    }

    const dirtyRect = this.getDirtyRect();
    const state = this.hub.doc.getState();

    if (dirtyRect) {
      const label =
        this.activeTool === "eraser"
          ? "Eraser"
          : this.activeTool === "airbrush"
            ? "Airbrush"
            : "Pencil";

      if (this.strokeOffCanvas) {
        const snaps: Array<{
          layer: LayerNode;
          beforePixels: Uint32Array;
          beforeOverscan: LayerOverscan | undefined;
          afterPixels: Uint32Array;
          afterOverscan: LayerOverscan | undefined;
        }> = [];
        for (const target of this.strokeTargets) {
          const layer = this.hub.doc.findNode(target.layerId);
          if (!layer || layer.kind !== "layer" || !target.unified) continue;
          const finalWin = extractWindowFromUnified(target.unified, {
            x: 0,
            y: 0,
            w: state.width,
            h: state.height,
          });
          layer.pixels = finalWin.pixels;
          layer.overscan = finalWin.overscan;
          snaps.push({
            layer,
            beforePixels: target.startBuffer,
            beforeOverscan: target.startOverscan,
            afterPixels: new Uint32Array(finalWin.pixels),
            afterOverscan: cloneLayerOverscan(finalWin.overscan),
          });
        }
        if (snaps.length > 0) {
          const cmd: Command = {
            id: crypto.randomUUID(),
            label,
            execute: () => {
              for (const s of snaps) {
                s.layer.pixels = new Uint32Array(s.afterPixels);
                s.layer.overscan = cloneLayerOverscan(s.afterOverscan);
              }
              this.hub.doc.markDirty();
            },
            undo: () => {
              for (const s of snaps) {
                s.layer.pixels = new Uint32Array(s.beforePixels);
                s.layer.overscan = cloneLayerOverscan(s.beforeOverscan);
              }
              this.hub.doc.markDirty();
            },
          };
          this.hub.history.pushExecuted(cmd);
        }
        this.hub.doc.markDirty();
      } else {
        const patches: PixelPatch[] = [];
        for (const target of this.strokeTargets) {
          const before = this.extractRect(
            target.startBuffer,
            state.width,
            dirtyRect
          );
          const after = this.hub.doc.readPixelRect(target.layerId, dirtyRect);
          patches.push({
            layerId: target.layerId,
            rect: dirtyRect,
            before,
            after,
          });
        }
        this.hub.history.pushExecuted(
          createMoveCommand(this.hub.doc, label, patches)
        );
      }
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

    const docState = this.hub.doc.getState();
    const tiledMode = this.getTiledMode();
    const startPt = nearestPeriodicPoint(
      this.lastStrokeEnd.point.x,
      this.lastStrokeEnd.point.y,
      this.lastCursor.x,
      this.lastCursor.y,
      docState.width,
      docState.height,
      tiledMode
    );
    const points = this.isStepSnapDown
      ? pixelStepLine(
          startPt.x,
          startPt.y,
          this.lastCursor.x,
          this.lastCursor.y
        )
      : bresenhamLine(
          startPt.x,
          startPt.y,
          this.lastCursor.x,
          this.lastCursor.y
        );

    const [pr, pg, pb] = unpackRgba(this.hub.doc.getState().primaryColor);
    const previewColor = packRgba(
      pr,
      pg,
      pb,
      Math.round((this.getActiveOpacity() / 100) * 255)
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
      const state = this.hub.doc.getState();
      for (const target of this.strokeTargets) {
        const layer = this.hub.doc.findNode(target.layerId);
        if (!layer || layer.kind !== "layer") continue;
        this.stampAirbrushAt(
          layer.pixels,
          this.strokeLastPoint.x,
          this.strokeLastPoint.y,
          target,
          this.strokeLastEffectiveSize
        );
        if (this.strokeOffCanvas && target.unified) {
          syncUnifiedToLayer(target.unified, layer, state.width, state.height);
        }
      }
      this.hub.doc.markDirty(
        this.strokeOffCanvas ? undefined : (this.getDirtyRect() ?? undefined)
      );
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
    this.strokePressureActive = false;
    this.strokeRawPressure = 1;
    this.strokeOriginSize = this.brushSize;
    this.strokeLastEffectiveSize = this.brushSize;
    this.emitPressureSize(null);
    this.strokeOffCanvas = false;
    this.strokeTiledMode = "off";
    this.strokeSymmetry = null;
    this.strokeSymmetrySector = 0;
    this.strokeTargets = [];
    this.strokeRawPath = [];
    this.strokeDirty = null;
  }

  private resetStrokeTargetToStart(
    target: ToolsModule["strokeTargets"][number],
    layer: LayerNode
  ): void {
    if (this.strokeOffCanvas && target.startUnified && target.unified) {
      target.unified.minX = target.startUnified.minX;
      target.unified.minY = target.startUnified.minY;
      target.unified.width = target.startUnified.width;
      target.unified.height = target.startUnified.height;
      target.unified.pixels = new Uint32Array(target.startUnified.pixels);
      if (target.touched) {
        target.touched = new Uint8Array(
          target.unified.width * target.unified.height
        );
      }
      return;
    }
    layer.pixels.set(target.startBuffer);
    target.touched?.fill(0);
  }

  private ensureTargetUnified(
    target: ToolsModule["strokeTargets"][number],
    x0: number,
    y0: number,
    x1: number,
    y1: number
  ): void {
    const u = target.unified;
    if (!u) return;
    const res = ensureUnifiedBounds(u, x0, y0, x1 + 1, y1 + 1);
    if (res.expanded && target.touched) {
      const nextTouched = new Uint8Array(u.width * u.height);
      const offX = res.oldMinX - u.minX;
      const offY = res.oldMinY - u.minY;
      for (let y = 0; y < res.oldHeight; y++) {
        const srcRow = y * res.oldWidth;
        const dstRow = (offY + y) * u.width + offX;
        nextTouched.set(
          target.touched.subarray(srcRow, srcRow + res.oldWidth),
          dstRow
        );
      }
      target.touched = nextTouched;
    }
  }

  private readTargetStartPixel(
    target: ToolsModule["strokeTargets"][number],
    x: number,
    y: number,
    docWidth: number
  ): PackedColor {
    if (this.strokeOffCanvas && target.startUnified) {
      const su = target.startUnified;
      const sx = x - su.minX;
      const sy = y - su.minY;
      if (sx < 0 || sy < 0 || sx >= su.width || sy >= su.height) return 0;
      return su.pixels[sy * su.width + sx];
    }
    return target.startBuffer[y * docWidth + x];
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

    const createNumberRow = (
      labelText: string,
      value: number,
      min: number,
      max: number,
      fallback: number,
      onChange: (val: number) => void
    ) => {
      const row = document.createElement("label");
      row.className = "pryma-brush-menu-row";
      const lbl = document.createElement("span");
      lbl.className = "pryma-ruler-popover-label";
      lbl.textContent = labelText;
      const input = document.createElement("input");
      input.type = "number";
      input.min = String(min);
      input.max = String(max);
      input.value = String(value);
      input.className = "pryma-option-input";
      attachLabelScrub(lbl, input, { dispatchChangeLive: true });
      input.addEventListener("change", () => {
        const parsed = Number.parseInt(input.value, 10);
        const next = Number.isNaN(parsed) ? fallback : parsed;
        onChange(next);
      });
      row.append(lbl, input);
      return { row, input };
    };

    // Shape row
    const shapeRow = document.createElement("div");
    shapeRow.className = "pryma-brush-menu-row";
    const shapeLbl = document.createElement("span");
    shapeLbl.className = "pryma-ruler-popover-label";
    shapeLbl.textContent = "Shape";
    const shapeBtnsWrap = document.createElement("div");
    shapeBtnsWrap.className = "pryma-ruler-snap-row";

    const angleRowObj = createNumberRow(
      "Angle (°):",
      this.airbrushAngle,
      0,
      180,
      0,
      (next) => {
        this.setAirbrushAngle(next);
        angleRowObj.input.value = String(this.airbrushAngle);
      }
    );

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
          angleRowObj.row.style.display = def.shape === "circle" ? "none" : "flex";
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

    const sizeRowObj = createNumberRow(
      "Size (px):",
      this.brushSize,
      1,
      MAX_BRUSH_SIZE,
      1,
      (next) => {
        this.setBrushSize(next);
        sizeRowObj.input.value = String(this.brushSize);
      }
    );

    const opRowObj = createNumberRow(
      "Opacity (%):",
      this.getActiveOpacity(),
      1,
      100,
      100,
      (next) => {
        this.setBrushOpacity(next);
        opRowObj.input.value = String(this.getActiveOpacity());
      }
    );

    if (isAirbrush) {
      angleRowObj.row.style.display =
        this.airbrushShape === "circle" ? "none" : "flex";

      const softRowObj = createNumberRow(
        "Softness (%):",
        this.airbrushSoftness,
        0,
        100,
        80,
        (next) => {
          this.setAirbrushSoftness(next);
          softRowObj.input.value = String(this.airbrushSoftness);
        }
      );

      const buildSwitch = createToggleSwitch({
        label: "Airbrush",
        checked: this.airbrushBuildUp,
        title: "Accumulate spray opacity while holding in one spot",
        onChange: (checked) => {
          this.airbrushBuildUp = checked;
          this.buildUpSwitch.setChecked(checked);
        },
      });

      const pressureMenuSwitch = createToggleSwitch({
        label: "Pressure",
        checked: this.getPressureEnabledForTool("airbrush"),
        title: "Scale brush size with pen pressure (max = current Size)",
        onChange: (checked) => {
          this.setPressureEnabledForTool("airbrush", checked);
        },
      });

      menu.append(
        title,
        shapeRow,
        angleRowObj.row,
        sizeRowObj.row,
        opRowObj.row,
        softRowObj.row,
        buildSwitch.row,
        pressureMenuSwitch.row
      );
    } else {
      const ppMenuSwitch = createToggleSwitch({
        label: "Pixel-Perfect",
        checked:
          this.activeTool === "eraser"
            ? this.eraserPixelPerfect
            : this.pixelPerfect,
        title: "Remove redundant L-shaped corners on 1px strokes",
        onChange: (checked) => {
          if (this.activeTool === "eraser") {
            this.eraserPixelPerfect = checked;
          } else {
            this.pixelPerfect = checked;
          }
          this.ppSwitch.setChecked(checked);
        },
      });
      const targetTool = this.activeTool === "eraser" ? "eraser" : "pencil";
      const pressureMenuSwitch = createToggleSwitch({
        label: "Pressure",
        checked: this.getPressureEnabledForTool(targetTool),
        title: "Scale brush size with pen pressure (max = current Size)",
        onChange: (checked) => {
          this.setPressureEnabledForTool(targetTool, checked);
        },
      });
      menu.append(
        title,
        shapeRow,
        sizeRowObj.row,
        opRowObj.row,
        ppMenuSwitch.row,
        pressureMenuSwitch.row
      );
    }
    document.body.appendChild(menu);

    const rect = menu.getBoundingClientRect();
    const rawLeft =
      this.hub.handedness === "left" ? clientX - rect.width : clientX;
    const left = Math.min(rawLeft, window.innerWidth - rect.width - 8);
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
    target: ToolsModule["strokeTargets"][number],
    sizeOrSizes: number | number[] = this.brushSize
  ): void {
    const isAirbrush = this.activeTool === "airbrush";
    const isArray = Array.isArray(sizeOrSizes);
    for (let i = 0; i < points.length; i++) {
      const s = isArray ? sizeOrSizes[i] : sizeOrSizes;
      if (isAirbrush) {
        this.stampAirbrushAt(pixels, points[i].x, points[i].y, target, s);
      } else {
        this.stampBrushAt(pixels, points[i].x, points[i].y, target, s);
      }
    }
  }

  private stampAirbrushAt(
    pixels: Uint32Array,
    cx: number,
    cy: number,
    target: ToolsModule["strokeTargets"][number],
    size: number = this.brushSize
  ): void {
    const state = this.hub.doc.getState();
    const { width, height, hasSelection, selectionMask } = state;
    const s = Math.max(1, Math.round(size));
    const half = Math.floor((s - 1) / 2);
    const xBase = cx - half;
    const yBase = cy - half;
    const mask = getAirbrushMask(
      s,
      this.airbrushShape,
      this.airbrushSoftness,
      this.airbrushAngle
    );

    const offCanvas = this.strokeOffCanvas && target.unified !== null;
    const tiledMode = this.strokeTiledMode;
    const sym = this.strokeSymmetry;
    const clipToSector = sym !== null && sym.clipMode === "clipped";
    const opacityScale = this.airbrushOpacity / 100;
    const [sr, sg, sb] = unpackRgba(this.strokeColor);
    // Deduplicate overlapping axis/diagonal writes within the same stamp
    const stampSeen =
      sym && (this.airbrushBuildUp || !target.touched) ? new Set<number>() : null;

    if (offCanvas) {
      let minPx = isTiledX(tiledMode) ? 0 : xBase;
      let minPy = isTiledY(tiledMode) ? 0 : yBase;
      let maxPx = isTiledX(tiledMode) ? width - 1 : xBase + s - 1;
      let maxPy = isTiledY(tiledMode) ? height - 1 : yBase + s - 1;
      if (sym) {
        const corners = [
          { x: xBase, y: yBase },
          { x: xBase + s - 1, y: yBase },
          { x: xBase, y: yBase + s - 1 },
          { x: xBase + s - 1, y: yBase + s - 1 },
        ];
        for (const c of corners) {
          for (const mp of mapSymmetryPoints(c.x, c.y, sym, false)) {
            if (!isTiledX(tiledMode)) {
              if (mp.x < minPx) minPx = mp.x;
              if (mp.x > maxPx) maxPx = mp.x;
            }
            if (!isTiledY(tiledMode)) {
              if (mp.y < minPy) minPy = mp.y;
              if (mp.y > maxPy) maxPy = mp.y;
            }
          }
        }
      }
      this.ensureTargetUnified(target, minPx, minPy, maxPx, maxPy);
    }

    const buf = offCanvas ? target.unified!.pixels : pixels;
    const bufMinX = offCanvas ? target.unified!.minX : 0;
    const bufMinY = offCanvas ? target.unified!.minY : 0;
    const bufW = offCanvas ? target.unified!.width : width;

    const writePixel = (rawX: number, rawY: number, m: number): void => {
      const wp =
        tiledMode !== "off"
          ? wrapTilePoint(rawX, rawY, width, height, tiledMode)
          : { x: rawX, y: rawY };
      const px = wp.x;
      const py = wp.y;
      if (!offCanvas && (px < 0 || py < 0 || px >= width || py >= height)) {
        return;
      }
      if (hasSelection) {
        if (px < 0 || py < 0 || px >= width || py >= height) return;
        if (selectionMask[py * width + px] === 0) return;
      }
      const idx = (py - bufMinY) * bufW + (px - bufMinX);
      if (stampSeen) {
        if (stampSeen.has(idx)) return;
        stampSeen.add(idx);
      }

      const sa = (m / 255) * opacityScale;
      if (sa <= 0) return;

      if (!this.airbrushBuildUp && target.touched) {
        const alphaByte = Math.max(1, Math.round(sa * 255));
        if (alphaByte <= target.touched[idx]) return;
        const base = this.readTargetStartPixel(target, px, py, width);
        const baseA = (base >>> 24) & 0xff;
        if (target.alphaLocked && baseA === 0) return;
        target.touched[idx] = alphaByte;
        const nextPx = this.alphaOverPixel(base, sr, sg, sb, sa);
        buf[idx] = target.alphaLocked
          ? ((nextPx & 0x00ffffff) | (baseA << 24)) >>> 0
          : nextPx;
      } else {
        const cur = buf[idx];
        const curA = (cur >>> 24) & 0xff;
        if (target.alphaLocked && curA === 0) return;
        const nextPx = this.alphaOverPixel(cur, sr, sg, sb, sa);
        buf[idx] = target.alphaLocked
          ? ((nextPx & 0x00ffffff) | (curA << 24)) >>> 0
          : nextPx;
      }
      this.expandDirty(px, py);
    };

    for (let y = yBase; y < yBase + s; y++) {
      const maskRow = (y - yBase) * s;
      for (let x = xBase; x < xBase + s; x++) {
        const m = mask[maskRow + (x - xBase)];
        if (m === 0) continue;
        if (clipToSector && !isPointInSymmetrySector(x, y, this.strokeSymmetrySector, sym!)) {
          continue;
        }
        if (sym) {
          const pts = mapSymmetryPoints(x, y, sym, true);
          for (let i = 0; i < pts.length; i++) {
            writePixel(pts[i].x, pts[i].y, m);
          }
        } else {
          writePixel(x, y, m);
        }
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
    target: ToolsModule["strokeTargets"][number],
    size: number = this.brushSize
  ): void {
    const state = this.hub.doc.getState();
    const { width, height, hasSelection, selectionMask } = state;
    const s = Math.max(1, Math.round(size));
    const half = Math.floor((s - 1) / 2);
    const xBase = cx - half;
    const yBase = cy - half;
    const mask = getBrushMask(s, this.brushShape);

    const offCanvas = this.strokeOffCanvas && target.unified !== null;
    const tiledMode = this.strokeTiledMode;
    const sym = this.strokeSymmetry;
    const clipToSector = sym !== null && sym.clipMode === "clipped";

    if (offCanvas) {
      let minPx = isTiledX(tiledMode) ? 0 : xBase;
      let minPy = isTiledY(tiledMode) ? 0 : yBase;
      let maxPx = isTiledX(tiledMode) ? width - 1 : xBase + s - 1;
      let maxPy = isTiledY(tiledMode) ? height - 1 : yBase + s - 1;
      if (sym) {
        const corners = [
          { x: xBase, y: yBase },
          { x: xBase + s - 1, y: yBase },
          { x: xBase, y: yBase + s - 1 },
          { x: xBase + s - 1, y: yBase + s - 1 },
        ];
        for (const c of corners) {
          for (const mp of mapSymmetryPoints(c.x, c.y, sym, false)) {
            if (!isTiledX(tiledMode)) {
              if (mp.x < minPx) minPx = mp.x;
              if (mp.x > maxPx) maxPx = mp.x;
            }
            if (!isTiledY(tiledMode)) {
              if (mp.y < minPy) minPy = mp.y;
              if (mp.y > maxPy) maxPy = mp.y;
            }
          }
        }
      }
      this.ensureTargetUnified(target, minPx, minPy, maxPx, maxPy);
    }

    const buf = offCanvas ? target.unified!.pixels : pixels;
    const bufMinX = offCanvas ? target.unified!.minX : 0;
    const bufMinY = offCanvas ? target.unified!.minY : 0;
    const bufW = offCanvas ? target.unified!.width : width;

    const isEraser = this.activeTool === "eraser";
    const activeOpacity = isEraser ? this.eraserOpacity : this.brushOpacity;
    const fullOpacity = activeOpacity >= 100;
    const opacityScale = activeOpacity / 100;
    const [sr, sg, sb] = unpackRgba(this.strokeColor);

    const writePixel = (rawX: number, rawY: number): void => {
      const wp =
        tiledMode !== "off"
          ? wrapTilePoint(rawX, rawY, width, height, tiledMode)
          : { x: rawX, y: rawY };
      const px = wp.x;
      const py = wp.y;
      if (!offCanvas && (px < 0 || py < 0 || px >= width || py >= height)) {
        return;
      }
      if (hasSelection) {
        if (px < 0 || py < 0 || px >= width || py >= height) return;
        if (selectionMask[py * width + px] === 0) return;
      }
      const idx = (py - bufMinY) * bufW + (px - bufMinX);

      if (target.alphaLocked) {
        const base = target.touched
          ? this.readTargetStartPixel(target, px, py, width)
          : buf[idx];
        const baseA = (base >>> 24) & 0xff;
        if (baseA === 0) return;
        if (fullOpacity) {
          if (isEraser) {
            buf[idx] = 0;
          } else {
            buf[idx] = ((this.strokeColor & 0x00ffffff) | (baseA << 24)) >>> 0;
          }
        } else if (target.touched) {
          if (target.touched[idx] !== 0) return;
          target.touched[idx] = 1;
          if (isEraser) {
            const nextA = Math.round(baseA * (1 - opacityScale));
            buf[idx] =
              nextA <= 0 ? 0 : (((nextA & 0xff) << 24) | (base & 0x00ffffff)) >>> 0;
          } else {
            const nextPx = this.alphaOverPixel(base, sr, sg, sb, opacityScale);
            buf[idx] = ((nextPx & 0x00ffffff) | (baseA << 24)) >>> 0;
          }
        }
      } else if (fullOpacity) {
        buf[idx] = this.strokeColor;
      } else if (target.touched) {
        if (target.touched[idx] !== 0) return;
        target.touched[idx] = 1;

        const base = this.readTargetStartPixel(target, px, py, width);
        if (isEraser) {
          const baseA = (base >>> 24) & 0xff;
          const nextA = Math.round(baseA * (1 - opacityScale));
          buf[idx] =
            nextA <= 0 ? 0 : (((nextA & 0xff) << 24) | (base & 0x00ffffff)) >>> 0;
        } else {
          buf[idx] = this.alphaOverPixel(base, sr, sg, sb, opacityScale);
        }
      }
      this.expandDirty(px, py);
    };

    for (let y = yBase; y < yBase + s; y++) {
      const maskRow = (y - yBase) * s;
      for (let x = xBase; x < xBase + s; x++) {
        if (mask[maskRow + (x - xBase)] === 0) continue;
        if (clipToSector && !isPointInSymmetrySector(x, y, this.strokeSymmetrySector, sym!)) {
          continue;
        }
        if (sym) {
          const pts = mapSymmetryPoints(x, y, sym, true);
          for (let i = 0; i < pts.length; i++) {
            writePixel(pts[i].x, pts[i].y);
          }
        } else {
          writePixel(x, y);
        }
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

  private computeZoomClickFactor(dir: -1 | 1, shiftKey: boolean): number {
    if (!shiftKey) {
      return dir === 1 ? 1.5 : 1 / 1.5;
    }
    const zoom = Math.max(0.01, this.currentZoom);
    const pct = Math.round(zoom * 100);
    if (dir === 1) {
      const nextPct = pct % 100 === 0 ? pct + 100 : Math.ceil(pct / 100) * 100;
      return nextPct / 100 / zoom;
    }
    const nextPct = pct % 100 === 0 ? pct - 100 : Math.floor(pct / 100) * 100;
    return nextPct >= 100 ? nextPct / 100 / zoom : 1 / 1.5;
  }

  private clampPointForSelection(
    x: number,
    y: number,
    clampToSymSector = false
  ): Point {
    let px = x;
    let py = y;
    const state = this.hub.doc.getState();
    const tiledMode = this.getTiledMode();
    if (!this.hub.drawOffCanvas) {
      if (tiledMode === "off") {
        px = Math.max(0, Math.min(state.width - 1, px));
        py = Math.max(0, Math.min(state.height - 1, py));
      } else {
        const range = getTiledRangeBounds(state.width, state.height, tiledMode);
        px = Math.max(range.minX, Math.min(range.maxX - 1, px));
        py = Math.max(range.minY, Math.min(range.maxY - 1, py));
      }
    }

    // While dragging a selection with symmetry active, keep axis-aligned drags inside the starting sector
    if (clampToSymSector && this.selectSymmetry) {
      const sym = this.selectSymmetry;
      const cx = Math.round(sym.cx);
      const cy = Math.round(sym.cy);
      const s = this.selectSymmetrySector;
      if (sym.preset === "vertical") {
        px = s === 1 ? Math.max(cx, px) : Math.min(cx - 1, px);
      } else if (sym.preset === "horizontal") {
        py = s === 1 ? Math.max(cy, py) : Math.min(cy - 1, py);
      } else if (sym.preset === "quad" || sym.preset === "pinwheel90") {
        px = (s & 1) !== 0 ? Math.max(cx, px) : Math.min(cx - 1, px);
        py = (s & 2) !== 0 ? Math.max(cy, py) : Math.min(cy - 1, py);
      }
    }
    return { x: px, y: py };
  }

  private beginSelection(
    e: ViewportPointerPayload,
    kind: "marquee" | "lasso"
  ): void {
    const pt = this.clampPointForSelection(e.x, e.y, false);
    const activeSym = this.hub.doc.getActiveSymmetrySource();
    this.selectSymmetry = activeSym ? { ...activeSym } : null;
    this.selectSymmetrySector = activeSym
      ? getSymmetrySectorIndex(pt.x, pt.y, activeSym)
      : 0;
    this.isSelecting = true;
    this.selectKind = kind;
    this.selectModeEffective = e.shiftKey
      ? "add"
      : e.altKey
        ? "subtract"
        : this.selectionMode;
    this.selectStart = { x: pt.x, y: pt.y };
    this.selectEnd = { x: pt.x, y: pt.y };

    if (kind === "marquee") {
      this.isPolygonalSelecting = false;
      this.hub.events.emit("selection:preview", {
        kind: "rect",
        rect: normalizeRect(pt.x, pt.y, pt.x, pt.y),
      });
    } else {
      const poly = this.polygonalLasso !== (e.metaKey || e.ctrlKey);
      this.isPolygonalSelecting = poly;
      this.lassoPoints = [{ x: pt.x, y: pt.y }];
      this.polyHoverPoint = { x: pt.x, y: pt.y };
      this.lastPolyClickTime = performance.now();
      this.emitLassoPreview(
        poly ? [this.lassoPoints[0], this.polyHoverPoint] : this.lassoPoints
      );
    }
  }

  private addPolygonalPoint(e: ViewportPointerPayload): void {
    const pt = this.clampPointForSelection(e.x, e.y, true);
    const now = performance.now();
    const first = this.lassoPoints[0];
    const last = this.lassoPoints[this.lassoPoints.length - 1];
    const isCloseToFirst =
      this.lassoPoints.length >= 3 &&
      first !== undefined &&
      Math.hypot(pt.x - first.x, pt.y - first.y) <= 2;
    const isDoubleClick =
      this.lassoPoints.length >= 3 &&
      last !== undefined &&
      now - this.lastPolyClickTime < 320 &&
      Math.hypot(pt.x - last.x, pt.y - last.y) <= 1;

    if (isCloseToFirst || isDoubleClick) {
      this.finishSelection();
      return;
    }

    this.lastPolyClickTime = now;
    if (!last || last.x !== pt.x || last.y !== pt.y) {
      this.lassoPoints.push({ x: pt.x, y: pt.y });
    }
    this.polyHoverPoint = { x: pt.x, y: pt.y };
    this.emitLassoPreview([...this.lassoPoints, this.polyHoverPoint]);
  }

  private continueSelection(e: ViewportPointerPayload): void {
    const pt = this.clampPointForSelection(e.x, e.y, true);
    this.selectEnd = { x: pt.x, y: pt.y };
    if (this.selectKind === "marquee") {
      this.hub.events.emit("selection:preview", {
        kind: "rect",
        rect: normalizeRect(this.selectStart.x, this.selectStart.y, pt.x, pt.y),
      });
    } else if (this.isPolygonalSelecting) {
      this.polyHoverPoint = { x: pt.x, y: pt.y };
      this.emitLassoPreview([...this.lassoPoints, this.polyHoverPoint]);
    } else {
      const last = this.lassoPoints[this.lassoPoints.length - 1];
      if (!last || last.x !== pt.x || last.y !== pt.y) {
        this.lassoPoints.push({ x: pt.x, y: pt.y });
        this.emitLassoPreview(this.lassoPoints);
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

    const tiledMode = this.getTiledMode();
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
      incomingMask = buildRectMask(state.width, state.height, rect, tiledMode);
    } else {
      if (this.lassoPoints.length < 3) {
        this.cancelSelectionDrag();
        if (this.selectModeEffective === "replace") {
          this.deselect();
        }
        return;
      }
      incomingMask = buildLassoMask(
        state.width,
        state.height,
        this.lassoPoints,
        tiledMode
      );
    }

    // With symmetry active, clip selection strictly to the starting sector and mirror it
    if (this.selectSymmetry) {
      const sym = this.selectSymmetry;
      const sector = this.selectSymmetrySector;
      const w = state.width;
      const h = state.height;
      const mirrored = new Uint8Array(w * h);
      for (let y = 0; y < h; y++) {
        const rowOff = y * w;
        for (let x = 0; x < w; x++) {
          if (incomingMask[rowOff + x] === 0) continue;
          if (!isPointInSymmetrySector(x, y, sector, sym)) continue;
          const pts = mapSymmetryPoints(x, y, sym, true);
          for (let i = 0; i < pts.length; i++) {
            const mp = pts[i];
            if (mp.x >= 0 && mp.y >= 0 && mp.x < w && mp.y < h) {
              mirrored[mp.y * w + mp.x] = 1;
            }
          }
        }
      }
      incomingMask = mirrored;
    }

    const afterMask = combineSelectionMasks(
      beforeMask,
      incomingMask,
      this.selectModeEffective
    );
    const label =
      this.selectKind === "marquee"
        ? "Marquee Select"
        : this.isPolygonalSelecting
          ? "Polygonal Lasso Select"
          : "Lasso Select";

    this.cancelSelectionDrag();
    this.hub.history.execute(
      createSelectionCommand(this.hub.doc, label, beforeMask, afterMask)
    );
  }

  private cancelSelectionDrag(): void {
    this.isSelecting = false;
    this.isPolygonalSelecting = false;
    this.selectSymmetry = null;
    this.selectSymmetrySector = 0;
    this.lassoPoints = [];
    this.hub.events.emit("selection:preview", null);
  }

  private emitLassoPreview(points: Point[]): void {
    this.hub.events.emit("selection:preview", { kind: "lasso", points });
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
    this.moveLockedAxis = null;
    this.hub.events.emit("tool:move-axis-lock", { axis: null });
    this.moveDelta = { x: 0, y: 0 };

    if (state.hasSelection) {
      const layer = this.hub.doc.getActiveLayer();
      if (!layer || !layer.visible || this.hub.doc.isNodeLocked(layer)) return;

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
      this.moveLayers = [
        {
          layer,
          before: new Uint32Array(layer.pixels),
          beforeOverscan: cloneLayerOverscan(layer.overscan),
        },
      ];
      this.moveStaticBase = staticBase;
      this.moveStaticBaseUnified = buildUnifiedLayerBuffer(
        staticBase,
        layer.overscan,
        state.width,
        state.height
      );
      this.moveFloating = floating;
      this.moveMaskBefore = new Uint8Array(state.selectionMask);
      const bounds = this.computePixelBufferBounds(
        floating,
        state.width,
        state.height
      );
      this.moveOverlayOrigin = bounds
        ? {
            ...bounds,
            ghostCanvas: this.buildBufferGhostCanvas(
              bounds,
              floating,
              state.width,
              state.height
            ),
          }
        : null;
      this.emitMoveOverlay(0, 0);
      return;
    }

    // Record movement into Timeline Movement (M) keyframes only when the track
    // already has at least one Movement keyframe enabled.
    const selectedIds = this.hub.doc.getSelectedNodeIds();
    if (selectedIds.length > 0) {
      const trackTargets: Array<{
        trackId: string;
        baseDx: number;
        baseDy: number;
      }> = [];
      let allTimelineTrackNodes = true;
      for (const id of selectedIds) {
        const node = this.hub.doc.findNode(id);
        const isTrackOwner =
          node && (node.kind === "folder" || node.timelineRole === "track");
        const track = isTrackOwner
          ? state.timeline.tracks.find((t) => t.nodeId === node.id)
          : undefined;
        if (
          !isTrackOwner ||
          !track ||
          track.keyframes.length === 0 ||
          this.hub.doc.isNodeLocked(node)
        ) {
          allTimelineTrackNodes = false;
          break;
        }
        const cur = evaluateTransformAtFrame(
          track.keyframes,
          state.timeline.currentFrame
        );
        trackTargets.push({
          trackId: track.id,
          baseDx: Math.round(cur.dx),
          baseDy: Math.round(cur.dy),
        });
      }
      if (allTimelineTrackNodes && trackTargets.length > 0) {
        this.isMoving = true;
        this.moveMode = "timeline-folder";
        this.moveFolderTracks = trackTargets;
        this.moveFolderFrame = state.timeline.currentFrame;
        this.moveFolderBeforeTl = this.cloneTimelineSnapshot(state.timeline);
        this.moveCropZones = this.snapshotMoveCropZones();
        const selectedNodes = selectedIds
          .map((id) => this.hub.doc.findNode(id))
          .filter((n): n is NonNullable<typeof n> => n !== null);
        const folderLayers = this.hub.doc.collectLayersFromNodes(selectedNodes);
        const rawBounds = this.computeLayersBounds(
          folderLayers,
          state.width,
          state.height
        );
        this.moveOverlayOrigin = rawBounds
          ? {
              ...rawBounds,
              originX: rawBounds.originX + trackTargets[0].baseDx,
              originY: rawBounds.originY + trackTargets[0].baseDy,
              ghostCanvas: this.buildLayersGhostCanvas(
                {
                  ...rawBounds,
                  originX: rawBounds.originX + trackTargets[0].baseDx,
                  originY: rawBounds.originY + trackTargets[0].baseDy,
                },
                folderLayers,
                state.width,
                state.height,
                trackTargets[0].baseDx,
                trackTargets[0].baseDy
              ),
            }
          : null;
        this.emitMoveOverlay(0, 0);
        return;
      }
    }

    let layers = this.getDrawableTargetLayers();
    if (layers.length === 0 && selectedIds.length > 0) {
      const selectedNodes = selectedIds
        .map((id) => this.hub.doc.findNode(id))
        .filter((n): n is NonNullable<typeof n> => n !== null);
      layers = this.hub.doc
        .collectLayersFromNodes(selectedNodes)
        .filter((l) => l.visible && !this.hub.doc.isNodeLocked(l));
    }
    if (layers.length === 0) return;

    const activeShapeSel =
      layers.length === 1 &&
      layers[0].shape &&
      this.hub.selectedShapeItems?.layerId === layers[0].id
        ? layers[0].shape.items
            .filter((it) => this.hub.selectedShapeItems!.itemIds.includes(it.id))
            .map((it) => it.id)
        : [];
    const selectedShapeIds = activeShapeSel.length > 0 ? activeShapeSel : undefined;

    this.isMoving = true;
    this.moveMode = "node";
    this.moveCropZones = selectedShapeIds ? [] : this.snapshotMoveCropZones();
    this.moveLayers = layers.map((layer) => ({
      layer,
      before: new Uint32Array(layer.pixels),
      beforeOverscan: layer.overscan
        ? { ...layer.overscan, pixels: new Uint32Array(layer.overscan.pixels) }
        : undefined,
      beforeShape: layer.shape ? cloneShapeLayerData(layer.shape) : undefined,
      selectedItemIds: selectedShapeIds,
    }));
    const bounds = this.computeLayersBounds(
      layers,
      state.width,
      state.height
    );
    this.moveOverlayOrigin = bounds
      ? {
          ...bounds,
          ghostCanvas: this.buildLayersGhostCanvas(
            bounds,
            layers,
            state.width,
            state.height,
            0,
            0
          ),
        }
      : null;
    this.emitMoveOverlay(0, 0);
  }

  private continueMove(e: ViewportPointerPayload): void {
    let dx = e.x - this.moveStart.x;
    let dy = e.y - this.moveStart.y;
    if (!e.shiftKey) {
      if (this.moveLockedAxis !== null) {
        this.moveLockedAxis = null;
        this.hub.events.emit("tool:move-axis-lock", { axis: null });
      }
    } else if (e.metaKey || e.ctrlKey) {
      if (this.moveLockedAxis !== "nwse" && this.moveLockedAxis !== "nesw") {
        if (dx === 0 || dy === 0) return;
        this.moveLockedAxis =
          Math.abs(dx + dy) >= Math.abs(dx - dy) ? "nwse" : "nesw";
        this.hub.events.emit("tool:move-axis-lock", {
          axis: this.moveLockedAxis,
        });
      }
      if (this.moveLockedAxis === "nwse") {
        const t = Math.round((dx + dy) / 2);
        dx = t;
        dy = t;
      } else {
        const t = Math.round((dx - dy) / 2);
        dx = t;
        dy = -t;
      }
    } else {
      if (this.moveLockedAxis !== "h" && this.moveLockedAxis !== "v") {
        if (dx === 0 && dy === 0) return;
        this.moveLockedAxis = Math.abs(dx) >= Math.abs(dy) ? "h" : "v";
        this.hub.events.emit("tool:move-axis-lock", {
          axis: this.moveLockedAxis,
        });
      }
      if (this.moveLockedAxis === "h") {
        dy = 0;
      } else {
        dx = 0;
      }
    }
    if (dx === this.moveDelta.x && dy === this.moveDelta.y) return;
    this.moveDelta = { x: dx, y: dy };
    this.emitMoveOverlay(dx, dy);

    const state = this.hub.doc.getState();
    const { width, height } = state;
    const tiledMode = this.getTiledMode();
    const tx = isTiledX(tiledMode);
    const ty = isTiledY(tiledMode);

    if (
      this.moveMode === "selection" &&
      this.moveLayers.length === 1 &&
      this.moveStaticBase &&
      this.moveStaticBaseUnified &&
      this.moveFloating &&
      this.moveMaskBefore
    ) {
      const layer = this.moveLayers[0].layer;
      // Preserve floating selection pixels moved outside canvas bounds in overscan
      // while wrapping cyclically along active tiled axes.
      const dst: UnifiedLayerBuffer = {
        minX: this.moveStaticBaseUnified.minX,
        minY: this.moveStaticBaseUnified.minY,
        width: this.moveStaticBaseUnified.width,
        height: this.moveStaticBaseUnified.height,
        pixels: new Uint32Array(this.moveStaticBaseUnified.pixels),
      };
      ensureUnifiedBounds(
        dst,
        tx ? 0 : dx,
        ty ? 0 : dy,
        tx ? width : width + dx,
        ty ? height : height + dy,
        0
      );

      for (let y = 0; y < height; y++) {
        const ny = ty ? wrapTileCoord(y + dy, height) : y + dy;
        const srcRow = y * width;
        const dstRow = (ny - dst.minY) * dst.width;
        for (let x = 0; x < width; x++) {
          const px = this.moveFloating[srcRow + x];
          if (px !== 0) {
            const nx = tx ? wrapTileCoord(x + dx, width) : x + dx;
            dst.pixels[dstRow + (nx - dst.minX)] = px;
          }
        }
      }

      const next = extractWindowFromUnified(dst, { x: 0, y: 0, w: width, h: height });
      layer.pixels = next.pixels;
      layer.overscan = next.overscan;

      const shiftedMask = shiftMaskTiled(
        this.moveMaskBefore,
        width,
        height,
        dx,
        dy,
        tiledMode
      );
      this.hub.doc.setSelectionMask(shiftedMask);
      this.hub.doc.markDirty();
      return;
    }

    if (this.moveMode === "timeline-folder" && this.moveFolderBeforeTl) {
      const nextTl = this.buildMovedFolderTimeline(
        this.moveFolderBeforeTl,
        this.moveFolderFrame,
        dx,
        dy
      );
      this.hub.doc.setTimelineData(nextTl, false);
      this.applyMovedCropZones(dx, dy);
      this.hub.events.emit("timeline:frame-changed", {
        frame: this.moveFolderFrame,
      });
      return;
    }

    for (const item of this.moveLayers) {
      if (item.beforeShape) {
        const nextShape = cloneShapeLayerData(item.beforeShape)!;
        if (item.selectedItemIds && item.selectedItemIds.length > 0) {
          const selSet = new Set(item.selectedItemIds);
          for (const shp of nextShape.items) {
            if (selSet.has(shp.id)) translateShapeItem(shp, dx, dy);
          }
        } else {
          translateShapeLayerData(nextShape, dx, dy);
        }
        item.layer.shape = nextShape;
        item.layer.pixels = rasterizeShapeLayerData(nextShape, width, height);
        continue;
      }
      const shifted =
        tiledMode !== "off"
          ? shiftLayerTiled(
              { ...item.layer, pixels: item.before, overscan: item.beforeOverscan },
              width,
              height,
              dx,
              dy,
              tiledMode
            )
          : shiftLayerNonDestructive(
              { ...item.layer, pixels: item.before, overscan: item.beforeOverscan },
              width,
              height,
              dx,
              dy
            );
      item.layer.pixels = shifted.pixels;
      item.layer.overscan = shifted.overscan;
    }
    this.applyMovedCropZones(dx, dy);
    this.hub.doc.markDirty();
  }

  private finishMove(): void {
    if (!this.isMoving) return;

    const state = this.hub.doc.getState();
    const moved = this.moveDelta.x !== 0 || this.moveDelta.y !== 0;

    if (this.moveMode === "timeline-folder" && this.moveFolderBeforeTl) {
      const beforeTl = this.moveFolderBeforeTl;
      const frame = this.moveFolderFrame;
      const zoneSnaps = moved
        ? this.buildCropZoneSnaps(this.moveDelta.x, this.moveDelta.y)
        : [];
      this.moveFolderBeforeTl = null;
      this.moveCropZones = [];
      if (moved) {
        const afterTl = this.buildMovedFolderTimeline(
          beforeTl,
          frame,
          this.moveDelta.x,
          this.moveDelta.y
        );
        this.hub.doc.setTimelineData(this.cloneTimelineSnapshot(afterTl), true);
        const cmd: Command = {
          id: crypto.randomUUID(),
          label: "Move Folder (Movement)",
          execute: () => {
            this.hub.doc.setTimelineData(this.cloneTimelineSnapshot(afterTl), true);
            for (const z of zoneSnaps) {
              this.hub.doc.updateNodeProps(z.nodeId, {
                cropZone: cloneExportCropZone(z.after),
              });
            }
            this.hub.events.emit("timeline:frame-changed", { frame });
          },
          undo: () => {
            this.hub.doc.setTimelineData(this.cloneTimelineSnapshot(beforeTl), true);
            for (const z of zoneSnaps) {
              this.hub.doc.updateNodeProps(z.nodeId, {
                cropZone: cloneExportCropZone(z.before),
              });
            }
            this.hub.events.emit("timeline:frame-changed", { frame });
          },
        };
        this.hub.history.pushExecuted(cmd);
      }
      this.cancelMove();
      return;
    }

    if (moved && this.moveLayers.length > 0) {
      if (this.moveMode === "node") {
        const zoneSnaps = this.buildCropZoneSnaps(
          this.moveDelta.x,
          this.moveDelta.y
        );
        this.moveCropZones = [];
        const snaps = this.moveLayers.map((item) => ({
          layer: item.layer,
          beforePixels: item.before,
          beforeOverscan: item.beforeOverscan,
          beforeShape: item.beforeShape ? cloneShapeLayerData(item.beforeShape) : undefined,
          afterPixels: new Uint32Array(item.layer.pixels),
          afterOverscan: cloneLayerOverscan(item.layer.overscan),
          afterShape: item.layer.shape ? cloneShapeLayerData(item.layer.shape) : undefined,
        }));
        const cmd: Command = {
          id: crypto.randomUUID(),
          label: "Move Layer",
          execute: () => {
            for (const s of snaps) {
              s.layer.pixels = new Uint32Array(s.afterPixels);
              s.layer.overscan = cloneLayerOverscan(s.afterOverscan);
              if (s.afterShape) {
                s.layer.shape = cloneShapeLayerData(s.afterShape);
                this.hub.events.emit("shapes:changed", { layerId: s.layer.id });
              }
            }
            for (const z of zoneSnaps) {
              this.hub.doc.updateNodeProps(z.nodeId, {
                cropZone: cloneExportCropZone(z.after),
              });
            }
            this.hub.doc.markDirty();
          },
          undo: () => {
            for (const s of snaps) {
              s.layer.pixels = new Uint32Array(s.beforePixels);
              s.layer.overscan = cloneLayerOverscan(s.beforeOverscan);
              if (s.beforeShape) {
                s.layer.shape = cloneShapeLayerData(s.beforeShape);
                this.hub.events.emit("shapes:changed", { layerId: s.layer.id });
              }
            }
            for (const z of zoneSnaps) {
              this.hub.doc.updateNodeProps(z.nodeId, {
                cropZone: cloneExportCropZone(z.before),
              });
            }
            this.hub.doc.markDirty();
          },
        };
        this.hub.history.pushExecuted(cmd);
      } else {
        const item = this.moveLayers[0];
        const beforePixels = item.before;
        const beforeOverscan = item.beforeOverscan;
        const afterPixels = new Uint32Array(item.layer.pixels);
        const afterOverscan = cloneLayerOverscan(item.layer.overscan);
        const beforeMask = this.moveMaskBefore
          ? new Uint8Array(this.moveMaskBefore)
          : undefined;
        const afterMask = new Uint8Array(state.selectionMask);
        const doc = this.hub.doc;

        this.hub.history.pushExecuted({
          id: crypto.randomUUID(),
          label: "Move Selection",
          execute() {
            item.layer.pixels = new Uint32Array(afterPixels);
            item.layer.overscan = cloneLayerOverscan(afterOverscan);
            if (afterMask) doc.setSelectionMask(afterMask);
            doc.markDirty();
          },
          undo() {
            item.layer.pixels = new Uint32Array(beforePixels);
            item.layer.overscan = cloneLayerOverscan(beforeOverscan);
            if (beforeMask) doc.setSelectionMask(beforeMask);
            doc.markDirty();
          },
        });
      }
    }

    this.cancelMove();
  }

  private cancelMove(): void {
    if (this.moveMode === "timeline-folder" && this.moveFolderBeforeTl) {
      const frame = this.moveFolderFrame;
      this.hub.doc.setTimelineData(this.cloneTimelineSnapshot(this.moveFolderBeforeTl), false);
      this.hub.events.emit("timeline:frame-changed", { frame });
    }
    if (
      this.moveCropZones.length > 0 &&
      (this.moveDelta.x !== 0 || this.moveDelta.y !== 0)
    ) {
      for (const item of this.moveCropZones) {
        this.hub.doc.updateNodeProps(item.nodeId, {
          cropZone: cloneExportCropZone(item.before),
        });
      }
    }
    this.isMoving = false;
    this.moveLockedAxis = null;
    this.moveOverlayOrigin = null;
    this.hub.events.emit("tool:move-axis-lock", { axis: null });
    this.hub.events.emit("tool:move-overlay", null);
    this.moveLayers = [];
    this.moveCropZones = [];
    this.moveFolderTracks = [];
    this.moveFolderBeforeTl = null;
    this.moveStaticBase = null;
    this.moveStaticBaseUnified = null;
    this.moveFloating = null;
    this.moveMaskBefore = null;
  }

  private collectSelectedCropZoneTargets(): Array<{
    nodeId: string;
    cropZone: ExportCropZone;
  }> {
    if (!this.hub.doc.hasActiveDocument()) return [];
    const state = this.hub.doc.getState();
    if (state.hasSelection) return [];
    const selectedIds = this.hub.doc.getSelectedNodeIds();
    const out: Array<{ nodeId: string; cropZone: ExportCropZone }> = [];
    const seen = new Set<string>();
    const visit = (node: DocumentNode) => {
      if (seen.has(node.id) || this.hub.doc.isNodeLocked(node)) return;
      seen.add(node.id);
      if (node.cropZone) {
        out.push({
          nodeId: node.id,
          cropZone: cloneExportCropZone(node.cropZone),
        });
      }
      if (node.kind === "folder") {
        for (const child of node.children) {
          visit(child);
        }
      }
    };
    for (const id of selectedIds) {
      const node = this.hub.doc.findNode(id);
      if (node) visit(node);
    }
    return out;
  }

  private syncMoveCropZoneOption(): void {
    const optionsTool = this.isTemporaryTool ? this.primaryTool : this.activeTool;
    const show =
      optionsTool === "move" && this.collectSelectedCropZoneTargets().length > 0;
    this.moveWithCropZoneSwitch.row.style.display = show ? "flex" : "none";
  }

  private snapshotMoveCropZones(): Array<{
    nodeId: string;
    before: ExportCropZone;
  }> {
    if (!this.moveWithCropZone) return [];
    return this.collectSelectedCropZoneTargets().map((t) => ({
      nodeId: t.nodeId,
      before: t.cropZone,
    }));
  }

  private applyMovedCropZones(dx: number, dy: number): void {
    for (const item of this.moveCropZones) {
      const next = cloneExportCropZone(item.before);
      next.anchorX += dx;
      next.anchorY += dy;
      next.x += dx;
      next.y += dy;
      this.hub.doc.updateNodeProps(item.nodeId, { cropZone: next });
    }
  }

  private buildCropZoneSnaps(
    dx: number,
    dy: number
  ): Array<{ nodeId: string; before: ExportCropZone; after: ExportCropZone }> {
    return this.moveCropZones.map((item) => {
      const after = cloneExportCropZone(item.before);
      after.anchorX += dx;
      after.anchorY += dy;
      after.x += dx;
      after.y += dy;
      return {
        nodeId: item.nodeId,
        before: cloneExportCropZone(item.before),
        after,
      };
    });
  }

  private mountSelectionHud(): void {
    this.selectionHudEl = document.createElement("div");
    this.selectionHudEl.className = "pryma-transform-hud pryma-selection-hud";
    this.selectionHudEl.style.display = "none";
    this.selectionHudEl.addEventListener("pointerdown", (e) =>
      e.stopPropagation()
    );

    this.cropToLayerBtn = document.createElement("button");
    this.cropToLayerBtn.type = "button";
    this.cropToLayerBtn.className = "pryma-btn-compact";
    this.cropToLayerBtn.textContent = "Crop to Layer";
    this.cropToLayerBtn.title = "Cut selected pixels into a new layer";
    this.cropToLayerBtn.addEventListener("click", () =>
      this.extractSelectionToLayer("cut")
    );

    this.copyToLayerBtn = document.createElement("button");
    this.copyToLayerBtn.type = "button";
    this.copyToLayerBtn.className = "pryma-btn-compact";
    this.copyToLayerBtn.textContent = "Copy to Layer";
    this.copyToLayerBtn.title = "Copy selected pixels into a new layer";
    this.copyToLayerBtn.addEventListener("click", () =>
      this.extractSelectionToLayer("copy")
    );

    this.selectionHudEl.append(this.cropToLayerBtn, this.copyToLayerBtn);
    this.hub.ui.viewport.appendChild(this.selectionHudEl);
  }

  private syncSelectionHud(): void {
    if (!this.selectionHudEl) return;
    const hasDoc = this.hub.doc.hasActiveDocument();
    const state = hasDoc ? this.hub.doc.getState() : null;
    const isSelectionTool =
      this.activeTool === "marquee" || this.activeTool === "lasso";
    const visible = Boolean(
      state?.hasSelection && isSelectionTool && !this.isTransforming
    );
    this.selectionHudEl.style.display = visible ? "flex" : "none";
    if (!visible) return;

    const layer = this.hub.doc.getActiveLayer();
    const locked = !layer || this.hub.doc.isNodeLocked(layer);
    this.copyToLayerBtn.disabled = !layer;
    this.cropToLayerBtn.disabled = locked;
  }

  private extractSelectionToLayer(mode: "cut" | "copy"): void {
    if (!this.hub.doc.hasActiveDocument()) return;
    const state = this.hub.doc.getState();
    if (!state.hasSelection) return;
    const layer = this.hub.doc.getActiveLayer();
    if (!layer) return;
    if (mode === "cut" && this.hub.doc.isNodeLocked(layer)) return;

    const total = state.width * state.height;
    const copiedPixels = new Uint32Array(total);
    let hasContent = false;
    for (let i = 0; i < total; i++) {
      if (state.selectionMask[i] !== 0) {
        const px = layer.pixels[i];
        if (px !== 0) {
          copiedPixels[i] = px;
          hasContent = true;
        }
      }
    }
    if (!hasContent) return;

    const beforeMask = new Uint8Array(state.selectionMask);
    const beforePixels =
      mode === "cut" ? new Uint32Array(layer.pixels) : null;
    const afterPixels =
      mode === "cut" ? new Uint32Array(layer.pixels) : null;
    if (afterPixels) {
      for (let i = 0; i < total; i++) {
        if (beforeMask[i] !== 0) {
          afterPixels[i] = 0;
        }
      }
    }

    const parentNode = layer.parentId
      ? this.hub.doc.findNode(layer.parentId)
      : null;
    const container =
      parentNode && parentNode.kind === "folder"
        ? parentNode.children
        : state.nodes;
    const srcIdx = container.findIndex((n) => n.id === layer.id);
    const insertIdx = srcIdx >= 0 ? srcIdx + 1 : container.length;

    const newLayer = this.hub.doc.createLayerNode(
      `${layer.name} (${mode === "cut" ? "Cut" : "Copy"})`,
      layer.parentId
    );
    newLayer.pixels.set(copiedPixels);
    if (layer.color) {
      newLayer.color = layer.color;
    }

    const cmd: Command = {
      id: crypto.randomUUID(),
      label: mode === "cut" ? "Crop to Layer" : "Copy to Layer",
      execute: () => {
        if (afterPixels) {
          layer.pixels.set(afterPixels);
        }
        this.hub.doc.insertNode(newLayer, layer.parentId, insertIdx);
        this.hub.doc.setActiveNode(newLayer.id);
        this.hub.doc.clearSelection();
        this.hub.doc.markDirty();
      },
      undo: () => {
        this.hub.doc.removeNode(newLayer.id);
        if (beforePixels) {
          layer.pixels.set(beforePixels);
        }
        this.hub.doc.setActiveNode(layer.id);
        this.hub.doc.setSelectionMask(beforeMask);
        this.hub.doc.markDirty();
      },
    };
    this.hub.history.execute(cmd);
  }

  private emitMoveOverlay(dx: number, dy: number): void {
    if (!this.moveOverlayOrigin) {
      this.hub.events.emit("tool:move-overlay", null);
      return;
    }
    this.hub.events.emit("tool:move-overlay", {
      ...this.moveOverlayOrigin,
      dx,
      dy,
    });
  }

  private computePixelBufferBounds(
    pixels: Uint32Array,
    width: number,
    height: number
  ): Omit<MoveOverlayState, "dx" | "dy"> | null {
    let minX = width;
    let minY = height;
    let maxX = -1;
    let maxY = -1;
    for (let y = 0; y < height; y++) {
      const row = y * width;
      for (let x = 0; x < width; x++) {
        if (pixels[row + x] !== 0) {
          if (x < minX) minX = x;
          if (x > maxX) maxX = x;
          if (y < minY) minY = y;
          if (y > maxY) maxY = y;
        }
      }
    }
    if (maxX < minX) return null;
    return {
      originX: minX,
      originY: minY,
      width: maxX - minX + 1,
      height: maxY - minY + 1,
    };
  }

  private computeLayersBounds(
    layers: LayerNode[],
    docW: number,
    docH: number
  ): Omit<MoveOverlayState, "dx" | "dy"> | null {
    let minX = Infinity;
    let minY = Infinity;
    let maxX = -Infinity;
    let maxY = -Infinity;

    for (const layer of layers) {
      const px = layer.pixels;
      for (let y = 0; y < docH; y++) {
        const row = y * docW;
        for (let x = 0; x < docW; x++) {
          if (px[row + x] !== 0) {
            if (x < minX) minX = x;
            if (x > maxX) maxX = x;
            if (y < minY) minY = y;
            if (y > maxY) maxY = y;
          }
        }
      }
      if (layer.overscan) {
        const ov = layer.overscan;
        for (let y = 0; y < ov.height; y++) {
          const row = y * ov.width;
          for (let x = 0; x < ov.width; x++) {
            if (ov.pixels[row + x] !== 0) {
              const gx = ov.offsetX + x;
              const gy = ov.offsetY + y;
              if (gx < minX) minX = gx;
              if (gx > maxX) maxX = gx;
              if (gy < minY) minY = gy;
              if (gy > maxY) maxY = gy;
            }
          }
        }
      }
    }

    if (!Number.isFinite(minX)) return null;
    return {
      originX: minX,
      originY: minY,
      width: maxX - minX + 1,
      height: maxY - minY + 1,
    };
  }

  private buildBufferGhostCanvas(
    bounds: Omit<MoveOverlayState, "dx" | "dy" | "ghostCanvas">,
    pixels: Uint32Array,
    docW: number,
    docH: number
  ): HTMLCanvasElement | undefined {
    const canvas = document.createElement("canvas");
    canvas.width = bounds.width;
    canvas.height = bounds.height;
    const ctx = canvas.getContext("2d");
    if (!ctx) return undefined;
    const img = ctx.createImageData(bounds.width, bounds.height);
    const out = new Uint32Array(img.data.buffer);

    for (let y = 0; y < bounds.height; y++) {
      const sy = bounds.originY + y;
      if (sy < 0 || sy >= docH) continue;
      const srcRow = sy * docW;
      const dstRow = y * bounds.width;
      for (let x = 0; x < bounds.width; x++) {
        const sx = bounds.originX + x;
        if (sx < 0 || sx >= docW) continue;
        out[dstRow + x] = pixels[srcRow + sx];
      }
    }
    ctx.putImageData(img, 0, 0);
    return canvas;
  }

  private buildLayersGhostCanvas(
    bounds: Omit<MoveOverlayState, "dx" | "dy" | "ghostCanvas">,
    layers: LayerNode[],
    docW: number,
    docH: number,
    offsetX: number,
    offsetY: number
  ): HTMLCanvasElement | undefined {
    const canvas = document.createElement("canvas");
    canvas.width = bounds.width;
    canvas.height = bounds.height;
    const ctx = canvas.getContext("2d");
    if (!ctx) return undefined;
    const img = ctx.createImageData(bounds.width, bounds.height);
    const out = new Uint32Array(img.data.buffer);

    const stamp = (
      src: Uint32Array,
      srcW: number,
      srcH: number,
      baseX: number,
      baseY: number
    ) => {
      for (let y = 0; y < srcH; y++) {
        const dy = baseY + y + offsetY - bounds.originY;
        if (dy < 0 || dy >= bounds.height) continue;
        const srcRow = y * srcW;
        const dstRow = dy * bounds.width;
        for (let x = 0; x < srcW; x++) {
          const dx = baseX + x + offsetX - bounds.originX;
          if (dx < 0 || dx >= bounds.width) continue;
          const px = src[srcRow + x];
          if (px !== 0) {
            out[dstRow + dx] = px;
          }
        }
      }
    };

    for (const layer of layers) {
      if (layer.overscan) {
        stamp(
          layer.overscan.pixels,
          layer.overscan.width,
          layer.overscan.height,
          layer.overscan.offsetX,
          layer.overscan.offsetY
        );
      }
      stamp(layer.pixels, docW, docH, 0, 0);
    }

    ctx.putImageData(img, 0, 0);
    return canvas;
  }

  private buildMovedFolderTimeline(
    baseTl: TimelineData,
    frame: number,
    dx: number,
    dy: number
  ): TimelineData {
    const next = this.cloneTimelineSnapshot(baseTl);
    for (const target of this.moveFolderTracks) {
      const track = next.tracks.find((t) => t.id === target.trackId);
      if (!track) continue;
      const nx = Math.round(target.baseDx + dx);
      const ny = Math.round(target.baseDy + dy);
      const existing = track.keyframes.find((k) => k.frame === frame);
      if (existing) {
        existing.x = nx;
        existing.y = ny;
      } else {
        const key: TimelineTransformKey = {
          frame,
          x: nx,
          y: ny,
          inEase: createDefaultEaseSide("linear"),
          outEase: createDefaultEaseSide("linear"),
        };
        track.keyframes.push(key);
        track.keyframes.sort((a, b) => a.frame - b.frame);
      }
    }
    next.totalFrames = Math.max(next.totalFrames, frame + 1);
    return next;
  }

  private cloneTimelineSnapshot(data: TimelineData): TimelineData {
    return {
      ...data,
      playRanges: data.playRanges?.map((r) => ({ ...r })),
      tracks: data.tracks.map((t) => ({
        ...t,
        cels: t.cels.map((c) => ({ ...c })),
        keyframes: t.keyframes.map((k) => ({
          ...k,
          inEase: { ...k.inEase },
          outEase: { ...k.outEase },
        })),
        opacityKeyframes: t.opacityKeyframes.map((k) => ({
          ...k,
          inEase: { ...k.inEase },
          outEase: { ...k.outEase },
        })),
      })),
    };
  }

  private clearSelectionPixels(): void {
    const state = this.hub.doc.getState();
    if (!state.hasSelection) return;

    const layers = this.getDrawableTargetLayers();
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
