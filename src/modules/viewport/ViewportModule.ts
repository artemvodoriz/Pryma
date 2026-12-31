import {
  blendPackedPixel,
  buildGoldenGuideGeometry,
  buildUnifiedLayerBuffer,
  clipInfiniteLineToRect,
  collectNodesWithCropZones,
  compositeNodeTree,
  computeFxPadding,
  computeTrimTransparentBounds,
  createCanvasTransformCommand,
  createDefaultGoldenGuideSettings,
  CURSOR_AIRBRUSH,
  CURSOR_AIRBRUSH_ALPHA_LOCK,
  CURSOR_AIRBRUSH_BLOCKED,
  CURSOR_BUCKET,
  CURSOR_BUCKET_BLOCKED,
  CURSOR_BUCKET_ROLLER,
  CURSOR_BUCKET_ROLLER_BLOCKED,
  CURSOR_CROSSHAIR,
  CURSOR_ERASER,
  CURSOR_ERASER_BLOCKED,
  CURSOR_EW_RESIZE,
  CURSOR_EYEDROPPER,
  CURSOR_GRAB,
  CURSOR_GRABBING,
  CURSOR_LASSO,
  CURSOR_LASSO_ADD,
  CURSOR_LASSO_POLY,
  CURSOR_LASSO_POLY_ADD,
  CURSOR_LASSO_POLY_SUBTRACT,
  CURSOR_LASSO_SUBTRACT,
  CURSOR_LAYER_PICK,
  CURSOR_MARQUEE,
  CURSOR_MOVE,
  CURSOR_NESW_RESIZE,
  CURSOR_NOT_ALLOWED,
  CURSOR_NS_RESIZE,
  CURSOR_NWSE_RESIZE,
  CURSOR_PEN,
  CURSOR_PEN_ADD,
  CURSOR_PEN_CLOSE,
  CURSOR_PEN_HANDLE,
  CURSOR_PEN_MARQUEE,
  CURSOR_PEN_MOVE,
  CURSOR_PEN_SELECT,
  CURSOR_PEN_SUBTRACT,
  CURSOR_PENCIL,
  CURSOR_PENCIL_ALPHA_LOCK,
  CURSOR_PENCIL_BLOCKED,
  CURSOR_WAND,
  CURSOR_WAND_ADD,
  CURSOR_WAND_SUBTRACT,
  CURSOR_ZOOM,
  CURSOR_ZOOM_OUT,
  resolveCursorForHandedness,
  DEFAULT_GUIDE_COLOR,
  canCloseShapePath,
  evalCubicBezier,
  evalWarpPatch,
  evaluateTimelineOverrides,
  getWarpPatchControlPoints,
  hitTestShapeSegment,
  findGuideAtViewportPoint,
  flattenShapeItem,
  computeGuideFlagLayout,
  getAirbrushMask,
  getAllTileOffsets,
  getBrushMask,
  getGoldenGuideHandles,
  getNodeTimelineOffset,
  getOnionSkinPrefs,
  getSurroundingTileOffsets,
  getSymmetryAxesFlags,
  getTiledRadius,
  getTiledRangeBounds,
  getViewportPrefs,
  GOLDEN_GUIDE_COLOR_BASE,
  GOLDEN_GUIDE_COLOR_GLINT,
  GOLDEN_GUIDE_HANDLE_RADIUS,
  GUIDE_FLAG_FONT,
  hitTestGoldenGuide,
  isAngledGuide,
  isInsideTiledPreviewBounds,
  isInputFocused,
  isNodeHiddenByTimeline,
  isSelectionPixelSet,
  isShapeLayer,
  isStrictGoldenAspect,
  isTiledX,
  isTiledY,
  mirrorShapeItemWithSymmetry,
  normalizeGoldenGuideSettings,
  normalizeGridGuidelineDiag,
  normalizeTiledGridSize,
  normalizeTiledMode,
  normalizeTiledOpacity,
  resizeGoldenGuideRect,
  resolveExportCropZoneRect,
  resolveGoldenGuideRect,
  resolveGoldenOrientation,
  ONION_SKIN_COLOR_PAIRS,
  packedToHex,
  primitiveToPathItem,
  rasterizeShapeLayerData,
  resolveUiColor,
  sampleRawLayerPixel,
  sampleReferenceColorAt,
  setIcon,
  unpackRgba,
  wrapTilePoint,
  type AirbrushParams,
  type BrushResizePreview,
  type BrushShape,
  type CoreEventMap,
  type CropOverlayState,
  type DocumentNode,
  type DocumentState,
  type EyedropperSampleMode,
  type FolderNode,
  type GoldenGuideHandle,
  type GoldenGuideRect,
  type GoldenGuideSettings,
  type GoldenMoveAxisLock,
  type GridGuidelineMode,
  type GridGuidelineSteps,
  type GuideLine,
  type GuideLineStyle,
  type LayerNode,
  type MoveOverlayState,
  type OnionSkinColorPreset,
  type OnionSkinRange,
  type PixelGridMode,
  type PrymaHub,
  type PrymaModule,
  type Rect,
  type SelectionOverscan,
  type SelectionPreview,
  type ShapeFillStyle,
  type ShapeItem,
  type ShapeLayerData,
  type ShapeStrokeStyle,
  type TiledGridSize,
  type TiledMode,
  type TimelineNodeOverride,
  type ToolId,
  type ToolPixelPreview,
  type TransformOverlayState,
} from "../../core";
import { DocumentCompositor } from "./compositor";

type PasteboardColorId = "black" | "dark-gray" | "gray";
const STORAGE_PASTEBOARD_KEY = "pryma:pasteboard-prefs";
const PASTEBOARD_RGB: Record<PasteboardColorId, [number, number, number]> = {
  black: [0, 0, 0],
  "dark-gray": [22, 22, 25],
  gray: [58, 58, 68],
};

const MIN_ZOOM = 0.25;
const MAX_ZOOM = 64;
const AUTO_GRID_THRESHOLD = 8;

const LASSO_CURSORS: Record<string, string> = {
  "free-replace": CURSOR_LASSO,
  "free-add": CURSOR_LASSO_ADD,
  "free-subtract": CURSOR_LASSO_SUBTRACT,
  "poly-replace": CURSOR_LASSO_POLY,
  "poly-add": CURSOR_LASSO_POLY_ADD,
  "poly-subtract": CURSOR_LASSO_POLY_SUBTRACT,
};
const WAND_CURSORS: Record<"replace" | "add" | "subtract", string> = {
  replace: CURSOR_WAND,
  add: CURSOR_WAND_ADD,
  subtract: CURSOR_WAND_SUBTRACT,
};
const BUCKET_ROLLER_CURSOR = CURSOR_BUCKET_ROLLER;
const TOOL_CURSORS: Partial<Record<ToolId, string>> = {
  pencil: CURSOR_PENCIL,
  eraser: CURSOR_ERASER,
  airbrush: CURSOR_AIRBRUSH,
  bucket: CURSOR_BUCKET,
  eyedropper: CURSOR_EYEDROPPER,
  move: CURSOR_MOVE,
  marquee: CURSOR_MARQUEE,
  lasso: CURSOR_LASSO,
  wand: CURSOR_WAND,
  shapes: CURSOR_CROSSHAIR,
  pen: CURSOR_PEN,
  text: CURSOR_CROSSHAIR,
  zoom: CURSOR_ZOOM,
};

/**
 * Viewport module: composites the document tree, renders pixelated canvas,
 * checkerboard transparency, pixel grid, cursor highlight, pan and zoom.
 */
export class ViewportModule implements PrymaModule {
  readonly id = "mod-viewport";

  private hub!: PrymaHub;
  private readonly compositor = new DocumentCompositor();

  private canvas!: HTMLCanvasElement;
  private ctx!: CanvasRenderingContext2D;
  private offscreenCanvas!: HTMLCanvasElement;
  private offscreenCtx!: CanvasRenderingContext2D;
  private imageData!: ImageData;
  private compositeBuffer!: Uint32Array;
  private readonly onionCanvas = document.createElement("canvas");
  private readonly onionCtx = this.onionCanvas.getContext("2d")!;
  private onionImageData: ImageData | null = null;
  private onionTintedBuffer: Uint32Array = new Uint32Array(0);
  private onionSourceBuffer: Uint32Array = new Uint32Array(0);
  private onionRange: OnionSkinRange = getOnionSkinPrefs().range;
  private onionColors: OnionSkinColorPreset = getOnionSkinPrefs().colors;
  private shapePreview: CoreEventMap["shapes:preview"] = null;
  private selectedShapeItemLayerId: string | null = null;
  private selectedShapeItemIds = new Set<string>();
  private shapeToolStyle: {
    fill: ShapeFillStyle;
    stroke: ShapeStrokeStyle;
  } | null = null;
  private readonly shapePreviewCanvas = document.createElement("canvas");
  private readonly shapePreviewCtx = this.shapePreviewCanvas.getContext("2d")!;
  private shapePreviewImgData: ImageData | null = null;
  private onionEnabledTrackIds: string[] = [];
  private needsOnionComposite = true;
  private hasOnionPixels = false;
  private isTimelinePlaying = false;
  private checkerPattern: CanvasPattern | null = null;

  private zoomOptionsWrap!: HTMLElement;
  private zoomGroup!: HTMLElement;
  private zoomInput!: HTMLInputElement;
  private fitButton!: HTMLButtonElement;
  private resizeObserver: ResizeObserver | null = null;

  private viewWidth = 0;
  private viewHeight = 0;
  private dpr = 1;

  private panX = 0;
  private panY = 0;
  private zoom = 1;
  private flipViewX = false;
  private flipViewY = false;
  private flipReferences = true;
  private readonly tabFlipState = new Map<
    string,
    { flipX: boolean; flipY: boolean }
  >();
  private flipPeek: {
    axis: "x" | "y";
    code: string;
    startTime: number;
    usedAction: boolean;
  } | null = null;
  private modeBadgesEl!: HTMLElement;
  private flipViewBadgeEl!: HTMLButtonElement;
  private symmetryBadgeEl!: HTMLButtonElement;
  private tiledBadgeEl!: HTMLButtonElement;
  private canvasMenuWrap: HTMLElement | null = null;
  private canvasMenuCtrl: { setOpen: (open: boolean) => void; dispose: () => void } | null = null;
  private readonly canvasMenuButtons: HTMLButtonElement[] = [];

  private gridMode: PixelGridMode = "off";
  private tiledMode: TiledMode = "off";
  private tiledGridSize: TiledGridSize = 3;
  private tiledOpacity = 100;
  private tiledShowBorder = true;
  private showActivePixelIndicator = false;
  private activeTool: ToolId = "pencil";
  private brushSize = 1;
  private activePressureSize: number | null = null;
  private activePressureOpacity: number | null = null;
  private brushShape: BrushShape = "circle";
  private brushOpacity = 100;
  private airbrushParams: AirbrushParams = {
    shape: "circle",
    softness: 80,
    angle: 0,
    opacity: 35,
  };
  private readonly airbrushPreviewCanvas = document.createElement("canvas");
  private readonly airbrushPreviewCtx = this.airbrushPreviewCanvas.getContext("2d")!;
  private refTransformOverlay: TransformOverlayState | null = null;
  private readonly refImageCache = new Map<string, HTMLImageElement>();
  private isPanning = false;
  private currentCursor = "";
  private isSpaceDown = false;
  private isShiftDown = false;
  private isAltDown = false;
  private isCmdDown = false;
  private isMetaDown = false;
  private isCtrlDown = false;
  private lassoPolygonal = false;
  private lassoMode: "replace" | "add" | "subtract" = "replace";
  private wandMode: "replace" | "add" | "subtract" = "replace";
  private bucketContiguous = true;
  private spacePressTime = 0;
  private spaceUsedPan = false;
  private panStartX = 0;
  private panStartY = 0;
  private panOriginX = 0;
  private panOriginY = 0;

  private cursorPx = -1;
  private cursorPy = -1;
  private cursorInside = false;
  private cursorInViewport = false;
  private mouseViewX = 0;
  private mouseViewY = 0;
  private lastClientX = -1;
  private lastClientY = -1;
  private hasPointerPos = false;
  private eyedropperSide: "left" | "right" = "left";
  private eyedropperMode: EyedropperSampleMode = "composite";
  private isTemporaryTool = false;
  private moveAxisLock: "h" | "v" | "nwse" | "nesw" | null = null;

  private needsComposite = true;
  private readonly eraseBgCanvas = document.createElement("canvas");
  private readonly eraseBgCtx = this.eraseBgCanvas.getContext("2d")!;
  private eraseBgImageData: ImageData | null = null;
  private eraseBgBuffer: Uint32Array | null = null;
  private needsEraseBgComposite = true;
  private eraseBgCacheKey = "";
  private rafId = 0;
  private selectionPreview: SelectionPreview = null;
  private pixelPreview: ToolPixelPreview | null = null;
  private resizePreview: BrushResizePreview | null = null;
  private transformOverlay: TransformOverlayState | null = null;
  private cropOverlay: CropOverlayState | null = null;
  private moveOverlay: MoveOverlayState | null = null;
  private guides: GuideLine[] = [];
  private guidePreview: GuideLine | null = null;
  private guidePreviewCursor: { x: number; y: number } | null = null;
  private guidesVisible = true;
  private hoveredGuideId: string | null = null;
  private guideHoverCursor: string | null = null;
  private symmetryEditMode = false;
  private goldenSettings: GoldenGuideSettings = createDefaultGoldenGuideSettings();
  private goldenEditMode = false;
  private goldenHoverHandle: GoldenGuideHandle | null = null;
  private goldenDrag: {
    handle: GoldenGuideHandle;
    startRect: GoldenGuideRect;
    startExactX: number;
    startExactY: number;
    orientation: "landscape" | "portrait";
    axisLock: GoldenMoveAxisLock;
  } | null = null;
  private highlightPickedLayer = getViewportPrefs().highlightPickedLayer;
  private layerPickFlash: {
    maskCanvas: HTMLCanvasElement;
    bboxX: number;
    bboxY: number;
    bboxW: number;
    bboxH: number;
    originX: number;
    originY: number;
    baseRgb: [number, number, number];
    edgeRgb: [number, number, number];
    coreRgb: [number, number, number];
    progress: number;
  } | null = null;
  private layerPickFlashRafId = 0;
  private layerPickScratchCanvas: HTMLCanvasElement | null = null;
  private selectedCropZoneNodeId: string | null = null;
  private editingCropZoneNodeId: string | null = null;
  private cropZoneHoverCursor: string | null = null;
  private cropZoneRectCache = new Map<string, Rect>();
  private cropZoneCacheDirty = true;
  private symmetryHoverCursor: string | null = null;
  private penHoverCursor: string | null = null;
  private penDragCursorLock: string | null = null;
  private guideColor = DEFAULT_GUIDE_COLOR;
  private guideStyle: GuideLineStyle = "solid";
  private guideOpacity = 85;
  private lastTransformKey = "";
  private antOffset = 0;
  private antTimerId: number | null = null;
  private pasteboardColor: PasteboardColorId = "dark-gray";
  private pasteboardReveal50 = false;
  private drawOffCanvas = false;
  private pasteboardMenuEl: HTMLElement | null = null;
  private pasteboardOutsideHandler: ((e: PointerEvent) => void) | null = null;
  private saveIndicatorEl!: HTMLElement;
  private saveIndicatorRaf = 0;
  private overscanCanvas!: HTMLCanvasElement;
  private overscanCtx!: CanvasRenderingContext2D;
  private overscanImageData: ImageData | null = null;
  private overscanBuffer: Uint32Array = new Uint32Array(0);
  private overscanBounds: { minX: number; minY: number; w: number; h: number } | null = null;
  private overscanIsPartial = false;
  private overscanPartialKey = "";
  private needsOffCanvasComposite = true;
  private readonly unsubscribers: Array<() => void> = [];

  init(hub: PrymaHub): void {
    this.hub = hub;
    this.eyedropperSide = hub.handedness === "left" ? "right" : "left";

    this.canvas = document.createElement("canvas");
    this.canvas.className = "pryma-viewport-canvas";
    this.canvas.style.display = "block";
    this.canvas.style.width = "100%";
    this.canvas.style.height = "100%";
    this.canvas.style.imageRendering = "pixelated";

    const ctx = this.canvas.getContext("2d", { alpha: false });
    if (!ctx) {
      throw new Error("Failed to acquire 2D context for viewport");
    }
    this.ctx = ctx;

    this.offscreenCanvas = document.createElement("canvas");
    const offCtx = this.offscreenCanvas.getContext("2d");
    if (!offCtx) {
      throw new Error("Failed to acquire 2D context for offscreen compositor");
    }
    this.offscreenCtx = offCtx;

    this.overscanCanvas = document.createElement("canvas");
    const ovCtx = this.overscanCanvas.getContext("2d");
    if (!ovCtx) throw new Error("Failed to acquire overscan 2D context");
    this.overscanCtx = ovCtx;
    this.loadPasteboardPrefs();

    this.checkerPattern = this.buildCheckerPattern();

    hub.ui.viewport.appendChild(this.canvas);
    this.saveIndicatorEl = document.createElement("div");
    this.saveIndicatorEl.className = "pryma-save-indicator";
    this.saveIndicatorEl.setAttribute("aria-hidden", "true");
    setIcon(this.saveIndicatorEl, "save", { size: 16 });
    hub.ui.viewport.appendChild(this.saveIndicatorEl);

    this.modeBadgesEl = document.createElement("div");
    this.modeBadgesEl.className = "pryma-mode-badges";

    this.flipViewBadgeEl = document.createElement("button");
    this.flipViewBadgeEl.type = "button";
    this.flipViewBadgeEl.className = "pryma-flip-view-badge";
    this.flipViewBadgeEl.style.display = "none";
    this.flipViewBadgeEl.title = "Click to reset Flip View";
    this.flipViewBadgeEl.addEventListener("pointerdown", (e) =>
      e.stopPropagation()
    );
    this.flipViewBadgeEl.addEventListener("click", (e) => {
      e.stopPropagation();
      this.setFlipView({ flipX: false, flipY: false });
    });

    this.symmetryBadgeEl = document.createElement("button");
    this.symmetryBadgeEl.type = "button";
    this.symmetryBadgeEl.className = "pryma-flip-view-badge";
    this.symmetryBadgeEl.style.display = "none";
    this.symmetryBadgeEl.textContent = "Symmetry";
    this.symmetryBadgeEl.title = "Click to disable Symmetry";
    this.symmetryBadgeEl.addEventListener("pointerdown", (e) =>
      e.stopPropagation()
    );
    this.symmetryBadgeEl.addEventListener("click", (e) => {
      e.stopPropagation();
      if (!this.hub.doc.hasActiveDocument()) return;
      const sym = this.hub.doc.getSymmetryState();
      if (!sym.enabled) return;
      this.hub.events.emit("symmetry:edit-mode", { active: false });
      this.hub.doc.setSymmetryState({
        ...sym,
        enabled: false,
      });
    });

    this.tiledBadgeEl = document.createElement("button");
    this.tiledBadgeEl.type = "button";
    this.tiledBadgeEl.className = "pryma-flip-view-badge";
    this.tiledBadgeEl.style.display = "none";
    this.tiledBadgeEl.title = "Click to disable Tiled Mode";
    this.tiledBadgeEl.addEventListener("pointerdown", (e) =>
      e.stopPropagation()
    );
    this.tiledBadgeEl.addEventListener("click", (e) => {
      e.stopPropagation();
      if (!this.hub.doc.hasActiveDocument() || this.tiledMode === "off") return;
      this.tiledMode = "off";
      this.hub.doc.updateRulerSettings({
        tiledMode: "off",
        tiledGridSize: this.tiledGridSize,
        tiledOpacity: this.tiledOpacity,
        tiledShowBorder: this.tiledShowBorder,
      });
      this.hub.events.emit("viewport:tiled-changed", {
        mode: "off",
        gridSize: this.tiledGridSize,
        opacity: this.tiledOpacity,
        showBorder: this.tiledShowBorder,
      });
    });

    this.modeBadgesEl.append(
      this.symmetryBadgeEl,
      this.tiledBadgeEl,
      this.flipViewBadgeEl
    );
    hub.ui.viewport.appendChild(this.modeBadgesEl);
    this.mountCanvasMenu(hub);
    this.mountControls(hub);
    this.allocateOffscreenBuffers();

    this.resizeObserver = new ResizeObserver(() => this.handleResize());
    this.resizeObserver.observe(hub.ui.viewport);
    this.handleResize();
    this.fitToViewport();

    this.bindEvents();
    this.scheduleRender();
  }

  dispose(): void {
    this.closePasteboardMenu();
    if (this.rafId !== 0) {
      cancelAnimationFrame(this.rafId);
      this.rafId = 0;
    }
    if (this.saveIndicatorRaf !== 0) {
      cancelAnimationFrame(this.saveIndicatorRaf);
      this.saveIndicatorRaf = 0;
    }
    this.stopAntTimer();
    this.stopLayerPickFlash();
    this.resizeObserver?.disconnect();
    this.resizeObserver = null;

    for (const unsub of this.unsubscribers) {
      unsub();
    }
    this.unsubscribers.length = 0;

    this.canvas.remove();
    this.saveIndicatorEl.remove();
    this.modeBadgesEl.remove();
    this.canvasMenuCtrl?.dispose();
    this.canvasMenuCtrl = null;
    this.canvasMenuWrap?.remove();
    this.canvasMenuWrap = null;
    this.canvasMenuButtons.length = 0;
    this.zoomOptionsWrap.remove();
  }

  private mountCanvasMenu(hub: PrymaHub): void {
    const wrap = document.createElement("div");
    wrap.className = "pryma-menubar-item";

    const btn = document.createElement("button");
    btn.type = "button";
    btn.className = "pryma-menubar-btn";
    btn.textContent = "Canvas";

    const dropdown = document.createElement("div");
    dropdown.className = "pryma-menubar-dropdown";
    const ctrl = hub.ui.registerMenuDropdown(btn, dropdown);

    const addAction = (label: string, op: "flip-h" | "flip-v" | "rot-cw" | "rot-ccw" | "rot-180") => {
      const item = document.createElement("button");
      item.type = "button";
      item.className = "pryma-menubar-option";
      const lbl = document.createElement("span");
      lbl.textContent = label;
      item.appendChild(lbl);
      item.addEventListener("click", () => {
        ctrl.setOpen(false);
        this.applyCanvasTransform(op);
      });
      this.canvasMenuButtons.push(item);
      dropdown.appendChild(item);
    };

    addAction("Flip Canvas Horizontal", "flip-h");
    addAction("Flip Canvas Vertical", "flip-v");

    const sep = document.createElement("div");
    sep.className = "pryma-menubar-sep";
    dropdown.appendChild(sep);

    addAction("Rotate Canvas 90° CW", "rot-cw");
    addAction("Rotate Canvas 90° CCW", "rot-ccw");
    addAction("Rotate Canvas 180°", "rot-180");

    const trimSep = document.createElement("div");
    trimSep.className = "pryma-menubar-sep";
    dropdown.appendChild(trimSep);

    const trimItem = document.createElement("button");
    trimItem.type = "button";
    trimItem.className = "pryma-menubar-option";
    const trimLbl = document.createElement("span");
    trimLbl.textContent = "Trim Transparent Pixels";
    trimItem.appendChild(trimLbl);
    trimItem.addEventListener("click", () => {
      ctrl.setOpen(false);
      this.trimTransparentPixels();
    });
    this.canvasMenuButtons.push(trimItem);
    dropdown.appendChild(trimItem);

    wrap.append(btn, dropdown);
    hub.ui.menuBar.appendChild(wrap);
    this.canvasMenuWrap = wrap;
    this.canvasMenuCtrl = ctrl;
    this.syncCanvasMenuState();
  }

  private trimTransparentPixels(): void {
    if (!this.hub.doc.hasActiveDocument() || this.transformOverlay) return;
    const rect = computeTrimTransparentBounds(this.hub.doc.getState());
    if (!rect) return;
    this.hub.events.emit("crop:apply-rect", {
      rect,
      label: `Trim Transparent (${rect.w}×${rect.h})`,
    });
  }

  private syncCanvasMenuState(): void {
    const hasDoc = this.hub.doc.hasActiveDocument();
    for (const btn of this.canvasMenuButtons) {
      btn.disabled = !hasDoc;
    }
  }

  private applyCanvasTransform(
    op: "flip-h" | "flip-v" | "rot-cw" | "rot-ccw" | "rot-180"
  ): void {
    if (!this.hub.doc.hasActiveDocument()) return;
    if (this.transformOverlay) return;
    const cmd = createCanvasTransformCommand(
      this.hub.doc,
      op,
      (nextW, nextH, hasSmart) => {
        const s = this.hub.doc.getState();
        // Keep the rotated canvas centered at the same zoom when dimensions swap
        if (s.camera) {
          s.camera = {
            zoom: this.zoom,
            panX: Math.round((this.viewWidth - nextW * this.zoom) / 2),
            panY: Math.round((this.viewHeight - nextH * this.zoom) / 2),
          };
        }
        this.hub.events.emit("document:created", {
          documentId: s.id,
          width: nextW,
          height: nextH,
        });
        this.hub.events.emit("symmetry:changed", { state: s.symmetry });
        if (hasSmart) {
          this.hub.events.emit("smart-object:changed", {});
        }
      }
    );
    this.hub.history.execute(cmd);
  }

  private mountControls(hub: PrymaHub): void {
    this.zoomOptionsWrap = document.createElement("div");
    this.zoomOptionsWrap.className = "pryma-option-group";

    this.zoomGroup = document.createElement("label");
    this.zoomGroup.className = "pryma-option-group";
    this.zoomGroup.textContent = "Zoom:";
    this.zoomGroup.style.display = "none";

    this.zoomInput = document.createElement("input");
    this.zoomInput.type = "number";
    this.zoomInput.min = String(Math.round(MIN_ZOOM * 100));
    this.zoomInput.max = String(Math.round(MAX_ZOOM * 100));
    this.zoomInput.value = String(Math.round(this.zoom * 100));
    this.zoomInput.className = "pryma-option-input";
    this.zoomInput.style.width = "54px";
    this.zoomInput.title = "Zoom percentage (25–6400%)";

    const commitZoomInput = () => {
      const parsed = Number.parseInt(this.zoomInput.value, 10);
      if (Number.isNaN(parsed)) {
        this.zoomInput.value = String(Math.round(this.zoom * 100));
        return;
      }
      this.applyZoomAroundCenter(parsed / 100);
      this.zoomInput.value = String(Math.round(this.zoom * 100));
    };

    this.zoomInput.addEventListener("focus", () => {
      this.zoomInput.select();
    });
    this.zoomInput.addEventListener("change", commitZoomInput);
    this.zoomInput.addEventListener("keydown", (e) => {
      if (e.key === "Enter") {
        e.preventDefault();
        commitZoomInput();
        this.zoomInput.blur();
      } else if (e.key === "Escape") {
        e.preventDefault();
        this.zoomInput.value = String(Math.round(this.zoom * 100));
        this.zoomInput.blur();
      }
    });

    const percentSuffix = document.createElement("span");
    percentSuffix.className = "pryma-option-val";
    percentSuffix.style.minWidth = "auto";
    percentSuffix.textContent = "%";
    this.zoomGroup.append(this.zoomInput, percentSuffix);

    this.fitButton = document.createElement("button");
    this.fitButton.type = "button";
    this.fitButton.className = "pryma-btn-compact";
    this.fitButton.textContent = "Fit";
    this.fitButton.title = "Fit canvas to viewport";
    this.fitButton.style.display = "none";
    this.fitButton.addEventListener("click", () => {
      this.fitToViewport();
    });

    this.zoomOptionsWrap.append(this.zoomGroup, this.fitButton);
    hub.ui.toolOptions.append(this.zoomOptionsWrap);
  }

  private allocateOffscreenBuffers(): void {
    const { width, height } = this.hub.doc.getState();
    this.offscreenCanvas.width = width;
    this.offscreenCanvas.height = height;
    this.imageData = this.offscreenCtx.createImageData(width, height);
    this.compositeBuffer = new Uint32Array(this.imageData.data.buffer);
    this.needsComposite = true;
    this.needsOffCanvasComposite = true;
    this.overscanBounds = null;
    this.overscanPartialKey = "";
    this.needsEraseBgComposite = true;
    this.eraseBgCacheKey = "";
  }

  private handleResize(): void {
    const rect = this.hub.ui.viewport.getBoundingClientRect();
    if (rect.width < 2 || rect.height < 2) {
      return;
    }

    const w = Math.floor(rect.width);
    const h = Math.floor(rect.height);
    const dpr = window.devicePixelRatio || 1;

    if (w === this.viewWidth && h === this.viewHeight && dpr === this.dpr) {
      return;
    }

    const prevW = this.viewWidth;
    const prevH = this.viewHeight;

    this.viewWidth = w;
    this.viewHeight = h;
    this.dpr = dpr;

    this.canvas.width = Math.round(w * dpr);
    this.canvas.height = Math.round(h * dpr);

    if (prevW > 0 && prevH > 0) {
      this.panX += (w - prevW) / 2;
      this.panY += (h - prevH) / 2;
    } else if (this.hub.doc.hasActiveDocument() && !this.hub.doc.getState().camera) {
      this.fitToViewport();
    }

    if (this.rafId !== 0) {
      cancelAnimationFrame(this.rafId);
      this.rafId = 0;
    }
    if (this.hub.doc.hasActiveDocument()) {
      this.render();
    }
  }

  private fitToViewport(): void {
    const { width, height } = this.hub.doc.getState();
    if (this.viewWidth <= 0 || this.viewHeight <= 0) return;

    const padding = 48;
    const availW = Math.max(32, this.viewWidth - padding * 2);
    const availH = Math.max(32, this.viewHeight - padding * 2);
    const rawZoom = Math.min(availW / width, availH / height);
    const snapped = rawZoom >= 1 ? Math.floor(rawZoom) : Math.max(MIN_ZOOM, rawZoom);

    this.setZoom(Math.min(MAX_ZOOM, Math.max(MIN_ZOOM, snapped)));
    this.panX = Math.round((this.viewWidth - width * this.zoom) / 2);
    this.panY = Math.round((this.viewHeight - height * this.zoom) / 2);
    this.scheduleRender();
  }

  private setZoom(nextZoom: number): void {
    const clamped = Math.min(MAX_ZOOM, Math.max(MIN_ZOOM, nextZoom));
    if (clamped === this.zoom) return;
    this.zoom = clamped;
    if (this.zoomInput && document.activeElement !== this.zoomInput) {
      this.zoomInput.value = String(Math.round(this.zoom * 100));
    }
    this.hub.events.emit("viewport:zoom", { zoom: this.zoom });
  }

  private applyZoomAroundCenter(nextZoom: number): void {
    const prevZoom = this.zoom;
    const clamped = Math.min(MAX_ZOOM, Math.max(MIN_ZOOM, nextZoom));
    if (clamped === prevZoom) return;
    const anchorX = this.viewWidth / 2;
    const anchorY = this.viewHeight / 2;
    const docX = (anchorX - this.panX) / prevZoom;
    const docY = (anchorY - this.panY) / prevZoom;
    this.setZoom(clamped);
    this.panX = Math.round(anchorX - docX * this.zoom);
    this.panY = Math.round(anchorY - docY * this.zoom);
    this.scheduleRender();
  }

  private isPreciseTrackpadScroll(e: WheelEvent): boolean {
    const nativeScroll = (
      window as unknown as {
        __prymaScroll?: { precise?: boolean };
      }
    ).__prymaScroll;
    if (typeof nativeScroll?.precise === "boolean") {
      return nativeScroll.precise;
    }
    // Fallback heuristic when native macOS NSEvent metadata is unavailable.
    if (e.deltaMode !== 0) return false;
    if (Math.abs(e.deltaX) > 0) return true;
    const isMac = /Mac|iPod|iPhone|iPad/i.test(navigator.userAgent);
    if (isMac) {
      // WKWebView reports single mouse-wheel notches as small integer pixel deltas (< 40),
      // so avoid treating vertical-only events as trackpad pans before native metadata arrives.
      return false;
    }
    if (!Number.isInteger(e.deltaY)) return true;
    return Math.abs(e.deltaY) < 40;
  }

  private readNativeTablet(e: PointerEvent): {
    pointerType: string;
    pressure: number;
    fromNative: boolean;
  } {
    // Prefer standard Web PointerEvent when the WebView already exposes a real pen.
    if (e.pointerType === "pen") {
      return {
        pointerType: "pen",
        pressure: e.pressure,
        fromNative: false,
      };
    }
    const native = (
      window as unknown as {
        __prymaTablet?: { pen?: boolean; p?: number };
      }
    ).__prymaTablet;
    if (native?.pen && typeof native.p === "number" && Number.isFinite(native.p)) {
      return {
        pointerType: "pen",
        pressure: native.p,
        fromNative: true,
      };
    }
    return {
      pointerType: e.pointerType,
      pressure: e.pressure,
      fromNative: false,
    };
  }

  private bindEvents(): void {
    const onDocumentCreated = () => {
      this.allocateOffscreenBuffers();
      this.cropZoneCacheDirty = true;
      const docState = this.hub.doc.getState();
      const prefs = getOnionSkinPrefs();
      this.onionRange = prefs.range;
      this.onionColors = prefs.colors;
      this.highlightPickedLayer = getViewportPrefs().highlightPickedLayer;
      this.stopLayerPickFlash();
      this.onionEnabledTrackIds = docState.timeline.tracks
        .filter((t) => t.onionSkin)
        .map((t) => t.id);
      this.needsOnionComposite = true;
      this.tiledMode = normalizeTiledMode(docState.rulers.tiledMode);
      this.tiledGridSize = normalizeTiledGridSize(docState.rulers.tiledGridSize);
      this.tiledOpacity = normalizeTiledOpacity(docState.rulers.tiledOpacity);
      this.tiledShowBorder = docState.rulers.tiledShowBorder ?? true;

      const savedFlip = this.tabFlipState.get(docState.id);
      this.flipViewX = savedFlip?.flipX ?? false;
      this.flipViewY = savedFlip?.flipY ?? false;
      this.flipPeek = null;
      this.syncFlipViewBadge();
      this.hub.events.emit("viewport:flip-view-changed", {
        flipX: this.flipViewX,
        flipY: this.flipViewY,
        flipReferences: this.flipReferences,
      });

      const savedCamera = docState.camera;
      if (savedCamera) {
        this.setZoom(savedCamera.zoom);
        this.panX = savedCamera.panX;
        this.panY = savedCamera.panY;
        this.hub.events.emit("viewport:zoom", { zoom: this.zoom });
      } else {
        this.fitToViewport();
      }
      this.syncCanvasMenuState();
      this.updateCursorStyle();
      this.scheduleRender();
    };

    const onDocumentDirty = () => {
      this.needsComposite = true;
      this.needsOffCanvasComposite = true;
      this.needsOnionComposite = true;
      this.needsEraseBgComposite = true;
      this.cropZoneCacheDirty = true;
      if (this.activeTool === "pen" && this.hasPointerPos) {
        this.updatePenHoverCursor(this.lastClientX, this.lastClientY);
      }
      this.updateCursorStyle();
      this.scheduleRender();
    };

    this.unsubscribers.push(
      this.hub.events.on("document:created", () => {
        this.activePressureSize = null;
        this.activePressureOpacity = null;
        onDocumentCreated();
      }),
      this.hub.events.on("document:dirty", onDocumentDirty),
      this.hub.events.on("timeline:frame-changed", onDocumentDirty),
      this.hub.events.on("timeline:changed", onDocumentDirty),
      this.hub.events.on(
        "timeline:onion-skin-changed",
        ({ enabledTrackIds }) => {
          this.onionEnabledTrackIds = enabledTrackIds;
          this.needsOnionComposite = true;
          this.scheduleRender();
        }
      ),
      this.hub.events.on("settings:onion-skin-changed", ({ range, colors }) => {
        this.onionRange = range;
        this.onionColors = colors;
        this.needsOnionComposite = true;
        this.scheduleRender();
      }),
      this.hub.events.on(
        "settings:viewport-changed",
        ({ highlightPickedLayer }) => {
          this.highlightPickedLayer = highlightPickedLayer;
          if (!highlightPickedLayer) {
            this.stopLayerPickFlash();
          }
        }
      ),
      this.hub.events.on("timeline:playback-changed", ({ playing }) => {
        this.isTimelinePlaying = playing;
        this.scheduleRender();
      }),
      this.hub.events.on("space:pan-used", () => {
        this.spaceUsedPan = true;
      }),
      this.hub.events.on("file:saving", () => {
        this.triggerSaveIndicator();
      }),
      this.hub.events.on("viewport:sync-camera", () => {
        if (!this.hub.doc.hasActiveDocument()) return;
        this.hub.doc.updateCameraState({
          panX: this.panX,
          panY: this.panY,
          zoom: this.zoom,
        });
      }),
      this.hub.events.on("tool:changed", ({ toolId, temporary }) => {
        this.activeTool = toolId;
        this.isTemporaryTool = temporary;
        this.activePressureSize = null;
        this.activePressureOpacity = null;
        if (toolId !== "move") {
          this.hoveredGuideId = null;
          this.guideHoverCursor = null;
        }
        if (toolId !== "pen") {
          this.penHoverCursor = null;
          this.penDragCursorLock = null;
        }
        if (!temporary) {
          const isZoom = toolId === "zoom";
          this.zoomGroup.style.display = isZoom ? "flex" : "none";
          this.fitButton.style.display = isZoom ? "inline-block" : "none";
        }
        if (this.hasPointerPos) {
          if (toolId === "move") {
            this.updateGuideHoverCursor(this.lastClientX, this.lastClientY);
          } else if (toolId === "pen") {
            this.updatePenHoverCursor(this.lastClientX, this.lastClientY);
          }
        }
        this.updateCursorStyle();
        this.scheduleRender();
      }),
      this.hub.events.on("tabs:changed", () => {
        this.hoveredGuideId = null;
        this.guideHoverCursor = null;
        this.symmetryHoverCursor = null;
        this.penHoverCursor = null;
        this.penDragCursorLock = null;
        this.updateCursorStyle();
      }),
      this.hub.events.on("layer:selected", () => {
        this.updateCursorStyle();
        this.scheduleRender();
      }),
      this.hub.events.on("layers:selection-changed", () => {
        this.updateCursorStyle();
        this.scheduleRender();
      }),
      this.hub.events.on("layer:removed", () => {
        this.updateCursorStyle();
        this.scheduleRender();
      }),
      this.hub.events.on("transform:state", ({ overlay }) => {
        this.transformOverlay = overlay;
        this.updateCursorStyle();
        this.scheduleRender();
      }),
      this.hub.events.on("crop:state", (state) => {
        this.cropOverlay = state.active ? state : null;
        this.updateCursorStyle();
        this.scheduleRender();
      }),
      this.hub.events.on("settings:color-scheme-changed", () => {
        this.scheduleRender();
      }),
      this.hub.events.on("settings:handedness-changed", ({ handedness }) => {
        this.eyedropperSide = handedness === "left" ? "right" : "left";
        this.updateCursorStyle();
        this.scheduleRender();
      }),
      this.hub.events.on("viewport:grid-mode", ({ mode }) => {
        this.gridMode = mode;
        this.scheduleRender();
      }),
      this.hub.events.on(
        "viewport:tiled-changed",
        ({ mode, gridSize, opacity, showBorder }) => {
          this.tiledMode = mode;
          this.tiledGridSize = normalizeTiledGridSize(gridSize);
          this.tiledOpacity = opacity;
          this.tiledShowBorder = showBorder;
          this.syncTiledBadge();
          this.scheduleRender();
        }
      ),
      this.hub.events.on("viewport:set-flip-view", (patch) => {
        this.setFlipView(patch);
      }),
      this.hub.events.on("tabs:changed", () => {
        this.syncCanvasMenuState();
      }),
      this.hub.events.on("tool:brush-size", ({ size }) => {
        this.brushSize = Math.max(1, size);
        this.scheduleRender();
      }),
      this.hub.events.on("tool:pressure-size", ({ size }) => {
        const next = size === null ? null : Math.max(1, Math.round(size));
        if (this.activePressureSize !== next) {
          this.activePressureSize = next;
          this.scheduleRender();
        }
      }),
      this.hub.events.on("tool:pressure-opacity", ({ opacity }) => {
        const next =
          opacity === null ? null : Math.max(0, Math.min(100, opacity));
        if (this.activePressureOpacity !== next) {
          this.activePressureOpacity = next;
          this.scheduleRender();
        }
      }),
      this.hub.events.on("tool:brush-shape", ({ shape }) => {
        this.brushShape = shape;
        this.scheduleRender();
      }),
      this.hub.events.on("tool:brush-opacity", ({ opacity }) => {
        this.brushOpacity = Math.max(1, Math.min(100, opacity));
        this.scheduleRender();
      }),
      this.hub.events.on("tool:airbrush-params", (params) => {
        this.airbrushParams = params;
        this.scheduleRender();
      }),
      this.hub.events.on("tool:lasso-state", ({ polygonal, mode }) => {
        this.lassoPolygonal = polygonal;
        this.lassoMode = mode;
        this.updateCursorStyle();
      }),
      this.hub.events.on("tool:wand-state", ({ mode }) => {
        this.wandMode = mode;
        this.updateCursorStyle();
      }),
      this.hub.events.on("tool:bucket-contiguous", ({ contiguous }) => {
        this.bucketContiguous = contiguous;
        this.updateCursorStyle();
      }),
      this.hub.events.on("tool:eyedropper-mode", ({ mode }) => {
        this.eyedropperMode = mode;
        if (this.activeTool === "eyedropper") {
          this.scheduleRender();
        }
      }),
      this.hub.events.on("tool:move-axis-lock", ({ axis }) => {
        if (this.moveAxisLock !== axis) {
          this.moveAxisLock = axis;
          this.updateCursorStyle();
        }
      }),
      this.hub.events.on("tool:move-overlay", (overlay) => {
        this.moveOverlay = overlay;
        this.scheduleRender();
      }),
      this.hub.events.on("tool:brush-resize-preview", (preview) => {
        this.resizePreview = preview;
        this.scheduleRender();
      }),
      this.hub.events.on("viewport:zoom-at", ({ factor, px, py }) => {
        this.zoomAtDocPoint(factor, px + 0.5, py + 0.5);
      }),
      this.hub.events.on("viewport:set-zoom", ({ zoom }) => {
        this.applyZoomAroundCenter(zoom);
      }),
      this.hub.events.on("viewport:fit", () => {
        this.fitToViewport();
      }),
      this.hub.events.on("selection:changed", ({ hasSelection }) => {
        if (hasSelection) {
          this.startAntTimer();
        } else {
          this.stopAntTimer();
        }
        this.scheduleRender();
      }),
      this.hub.events.on("selection:preview", (preview) => {
        this.selectionPreview = preview;
        this.scheduleRender();
      }),
      this.hub.events.on("tool:preview-pixels", (preview) => {
        this.pixelPreview = preview;
        this.scheduleRender();
      }),
      this.hub.events.on("refboard:changed", () => {
        this.scheduleRender();
      }),
      this.hub.events.on("refboard:transform-state", ({ overlay }) => {
        this.refTransformOverlay = overlay;
        this.updateCursorStyle();
        this.scheduleRender();
      }),
      this.hub.events.on(
        "guides:changed",
        ({ guides, preview, previewCursor, visible, color, style, opacity }) => {
          this.guides = guides;
          this.guidePreview = preview;
          this.guidePreviewCursor = previewCursor ?? null;
          this.guidesVisible = visible;
          this.guideColor = color;
          this.guideStyle = style;
          this.guideOpacity = opacity;
          if (
            this.hoveredGuideId !== null &&
            (!visible ||
              preview !== null ||
              !guides.some((g) => g.id === this.hoveredGuideId))
          ) {
            this.hoveredGuideId = null;
            this.guideHoverCursor = null;
          }
          if (this.hasPointerPos && this.activeTool === "move") {
            this.updateGuideHoverCursor(this.lastClientX, this.lastClientY);
          } else {
            this.updateCursorStyle();
          }
          this.scheduleRender();
        }
      ),
      this.hub.events.on("symmetry:changed", () => {
        if (this.symmetryEditMode) {
          if (this.hasPointerPos) {
            this.updateSymmetryHoverCursor(this.lastClientX, this.lastClientY);
          }
          this.updateCursorStyle();
        }
        this.syncSymmetryBadge();
        this.scheduleRender();
      }),
      this.hub.events.on("crop-zones:selected", ({ nodeId }) => {
        this.selectedCropZoneNodeId = nodeId;
        this.scheduleRender();
      }),
      this.hub.events.on("crop-zones:edit-mode", ({ nodeId, cursor }) => {
        this.editingCropZoneNodeId = nodeId;
        this.cropZoneHoverCursor = nodeId ? (cursor ?? null) : null;
        this.cropZoneCacheDirty = true;
        this.updateCursorStyle();
        this.scheduleRender();
      }),
      this.hub.events.on("layer:updated", () => {
        this.needsComposite = true;
        this.needsOffCanvasComposite = true;
        this.needsEraseBgComposite = true;
        this.cropZoneCacheDirty = true;
        this.updateCursorStyle();
        this.scheduleRender();
      }),
      this.hub.events.on("text:changed", () => {
        this.needsComposite = true;
        this.needsOffCanvasComposite = true;
        this.needsEraseBgComposite = true;
        this.cropZoneCacheDirty = true;
        this.scheduleRender();
      }),
      this.hub.events.on("layer:added", () => {
        this.needsOffCanvasComposite = true;
        this.cropZoneCacheDirty = true;
        this.updateCursorStyle();
        this.scheduleRender();
      }),
      this.hub.events.on("layer:reordered", () => {
        this.needsOffCanvasComposite = true;
        this.cropZoneCacheDirty = true;
        this.updateCursorStyle();
        this.scheduleRender();
      }),
      this.hub.events.on("layer:removed", () => {
        this.needsOffCanvasComposite = true;
        this.cropZoneCacheDirty = true;
        this.updateCursorStyle();
        this.scheduleRender();
      }),
      this.hub.events.on("symmetry:edit-mode", ({ active }) => {
        this.symmetryEditMode = active;
        if (!active) {
          this.symmetryHoverCursor = null;
        } else if (this.hasPointerPos) {
          this.updateSymmetryHoverCursor(this.lastClientX, this.lastClientY);
        }
        this.updateCursorStyle();
        this.scheduleRender();
      }),
      this.hub.events.on("golden-guide:changed", ({ settings }) => {
        this.goldenSettings = normalizeGoldenGuideSettings(settings);
        if (!this.goldenSettings.enabled && this.goldenEditMode) {
          this.goldenEditMode = false;
          this.goldenHoverHandle = null;
          this.goldenDrag = null;
          this.updateCursorStyle();
        }
        this.scheduleRender();
      }),
      this.hub.events.on("golden-guide:edit-mode", ({ active }) => {
        this.goldenEditMode = active;
        if (!active) {
          this.goldenHoverHandle = null;
          this.goldenDrag = null;
        } else if (this.hasPointerPos) {
          this.updateGoldenHoverHandle(this.lastClientX, this.lastClientY);
        }
        this.updateCursorStyle();
        this.scheduleRender();
      }),
      this.hub.events.on("shapes:preview", (preview) => {
        this.shapePreview = preview;
        if (this.activeTool === "pen") {
          if (this.hasPointerPos) {
            this.updatePenHoverCursor(this.lastClientX, this.lastClientY);
          } else {
            this.penHoverCursor = null;
          }
          this.updateCursorStyle();
        }
        this.scheduleRender();
      }),
      this.hub.events.on("shapes:select-items", ({ layerId, itemIds }) => {
        this.selectedShapeItemLayerId = layerId;
        this.selectedShapeItemIds = new Set(itemIds);
        this.scheduleRender();
      }),
      this.hub.events.on("shapes:tool-settings", (settings) => {
        this.shapeToolStyle = {
          fill: { ...settings.fill },
          stroke: { ...settings.stroke },
        };
        this.scheduleRender();
      })
    );

    const onPointerDown = (e: PointerEvent) => {
      if (this.flipPeek) {
        this.flipPeek.usedAction = true;
      }
      if (
        e.button === 1 ||
        (e.button === 0 && (this.isSpaceDown || this.activeTool === "hand"))
      ) {
        e.preventDefault();
        this.isPanning = true;
        this.hoveredGuideId = null;
        if (this.isSpaceDown) this.spaceUsedPan = true;
        this.panStartX = e.clientX;
        this.panStartY = e.clientY;
        this.panOriginX = this.panX;
        this.panOriginY = this.panY;
        this.setCanvasCursor(CURSOR_GRABBING);
        document.body.classList.add("pryma-cursor-grabbing");
        this.canvas.setPointerCapture(e.pointerId);
        return;
      }

      if (
        e.button === 0 &&
        e.altKey &&
        e.metaKey &&
        !e.ctrlKey &&
        !this.isSpaceDown &&
        this.hub.doc.hasActiveDocument()
      ) {
        e.preventDefault();
        const { px, py } = this.clientToDocPixel(e.clientX, e.clientY);
        const hitLayerId = this.findTopLayerAtPixel(px, py);
        if (hitLayerId) {
          this.hub.doc.setActiveNode(hitLayerId, { explicit: true });
          if (this.highlightPickedLayer) {
            const { exactX, exactY } = this.clientToDocCoords(
              e.clientX,
              e.clientY
            );
            this.triggerLayerPickFlash(hitLayerId, exactX, exactY);
          }
        }
        return;
      }

      if (
        e.button === 0 &&
        this.goldenEditMode &&
        this.goldenSettings.enabled &&
        this.guidesVisible &&
        this.hub.doc.hasActiveDocument()
      ) {
        e.preventDefault();
        const rect = this.canvas.getBoundingClientRect();
        const mx = e.clientX - rect.left;
        const my = e.clientY - rect.top;
        const doc = this.hub.doc.getState();
        const gRect = resolveGoldenGuideRect(
          this.goldenSettings,
          doc.width,
          doc.height
        );
        const strict = isStrictGoldenAspect(this.goldenSettings.mode);
        const handle = hitTestGoldenGuide(
          mx,
          my,
          gRect,
          Math.round(this.panX),
          Math.round(this.panY),
          this.zoom,
          strict
        );
        if (handle) {
          const { exactX, exactY } = this.clientToDocCoords(e.clientX, e.clientY);
          this.goldenDrag = {
            handle,
            startRect: { ...gRect },
            startExactX: exactX,
            startExactY: exactY,
            orientation: resolveGoldenOrientation(
              this.goldenSettings,
              doc.width,
              doc.height
            ),
            axisLock: null,
          };
          this.goldenHoverHandle = handle;
          this.updateCursorStyle();
          this.canvas.setPointerCapture(e.pointerId);
        }
        return;
      }

      this.updateEyedropperSideFromEvent(e);
      if (
        e.button === 0 &&
        this.activeTool === "pen" &&
        this.penHoverCursor &&
        !this.isCmdDown &&
        !this.isShiftDown &&
        !(this.isAltDown && !this.shapePreview?.draftPath)
      ) {
        this.penDragCursorLock = this.penHoverCursor;
        this.updateCursorStyle();
      }
      this.canvas.setPointerCapture(e.pointerId);
      const { px, py, exactX, exactY } = this.clientToDocCoords(e.clientX, e.clientY);
      const nativeTablet = this.readNativeTablet(e);
      this.hub.events.emit("viewport:pointerdown", {
        x: px,
        y: py,
        exactX,
        exactY,
        clientX: e.clientX,
        clientY: e.clientY,
        button: e.button,
        buttons: e.buttons,
        shiftKey: e.shiftKey,
        altKey: e.altKey,
        ctrlKey: e.ctrlKey,
        metaKey: e.metaKey,
        pressure: nativeTablet.pressure,
        pointerType: nativeTablet.pointerType,
      });
    };

    const onPointerMove = (e: PointerEvent) => {
      if (this.isPanning) {
        this.panX = Math.round(this.panOriginX + (e.clientX - this.panStartX));
        this.panY = Math.round(this.panOriginY + (e.clientY - this.panStartY));
        this.scheduleRender();
        return;
      }

      if (this.goldenDrag && this.hub.doc.hasActiveDocument()) {
        const { exactX, exactY } = this.clientToDocCoords(e.clientX, e.clientY);
        const dx = exactX - this.goldenDrag.startExactX;
        const dy = exactY - this.goldenDrag.startExactY;
        let nextAxisLock: GoldenMoveAxisLock = this.goldenDrag.axisLock;
        if (this.goldenDrag.handle === "move") {
          if (!e.shiftKey) {
            nextAxisLock = null;
          } else if (e.metaKey || e.ctrlKey) {
            if (nextAxisLock !== "nwse" && nextAxisLock !== "nesw") {
              if (Math.abs(dx) > 0.25 && Math.abs(dy) > 0.25) {
                nextAxisLock =
                  Math.abs(dx + dy) >= Math.abs(dx - dy) ? "nwse" : "nesw";
              }
            }
          } else if (nextAxisLock !== "h" && nextAxisLock !== "v") {
            if (Math.abs(dx) > 0.25 || Math.abs(dy) > 0.25) {
              nextAxisLock = Math.abs(dx) >= Math.abs(dy) ? "h" : "v";
            }
          }
          if (nextAxisLock !== this.goldenDrag.axisLock) {
            this.goldenDrag.axisLock = nextAxisLock;
            this.updateCursorStyle();
          }
        }
        const strict = isStrictGoldenAspect(this.goldenSettings.mode);
        const nextRect = resizeGoldenGuideRect(
          this.goldenDrag.startRect,
          this.goldenDrag.handle,
          dx,
          dy,
          strict,
          this.goldenDrag.orientation,
          e.shiftKey,
          nextAxisLock
        );
        this.goldenSettings = {
          ...this.goldenSettings,
          fitMode: "manual",
          rect: nextRect,
          orientation: strict
            ? this.goldenDrag.orientation
            : this.goldenSettings.orientation,
        };
        this.hub.doc.updateRulerSettings({
          goldenGuide: this.goldenSettings,
        });
        this.scheduleRender();
        return;
      }

      this.lastClientX = e.clientX;
      this.lastClientY = e.clientY;
      this.hasPointerPos = true;
      this.updateCursorCoords(e.clientX, e.clientY);
      this.updateEyedropperSideFromEvent(e);
      const nextCmdDown = e.metaKey || e.ctrlKey;
      const modChanged =
        this.isShiftDown !== e.shiftKey ||
        this.isAltDown !== e.altKey ||
        this.isMetaDown !== e.metaKey ||
        this.isCtrlDown !== e.ctrlKey ||
        this.isCmdDown !== nextCmdDown;
      this.isShiftDown = e.shiftKey;
      this.isAltDown = e.altKey;
      this.isMetaDown = e.metaKey;
      this.isCtrlDown = e.ctrlKey;
      this.isCmdDown = nextCmdDown;
      this.updateGuideHoverCursor(e.clientX, e.clientY);
      this.updateSymmetryHoverCursor(e.clientX, e.clientY);
      this.updateGoldenHoverHandle(e.clientX, e.clientY);
      this.updatePenHoverCursor(e.clientX, e.clientY);
      if (modChanged) {
        this.updateCursorStyle();
      }
      const rect = this.canvas.getBoundingClientRect();
      this.mouseViewX = e.clientX - rect.left;
      this.mouseViewY = e.clientY - rect.top;
      if (this.activeTool === "eyedropper") {
        this.scheduleRender();
      }
      const { px, py, exactX, exactY } = this.clientToDocCoords(e.clientX, e.clientY);
      const nativeTablet = this.readNativeTablet(e);
      let coalesced: Array<{ x: number; y: number; pressure: number }> | undefined;
      if (
        !nativeTablet.fromNative &&
        e.pointerType === "pen" &&
        typeof e.getCoalescedEvents === "function"
      ) {
        const rawEvents = e.getCoalescedEvents();
        if (rawEvents.length > 1) {
          coalesced = rawEvents.map((ev) => {
            const pt = this.clientToDocCoords(ev.clientX, ev.clientY);
            return { x: pt.px, y: pt.py, pressure: ev.pressure };
          });
        }
      }
      this.hub.events.emit("viewport:pointermove", {
        x: px,
        y: py,
        exactX,
        exactY,
        clientX: e.clientX,
        clientY: e.clientY,
        button: e.button,
        buttons: e.buttons,
        shiftKey: e.shiftKey,
        altKey: e.altKey,
        ctrlKey: e.ctrlKey,
        metaKey: e.metaKey,
        pressure: nativeTablet.pressure,
        pointerType: nativeTablet.pointerType,
        coalesced,
      });
    };

    const onPointerUp = (e: PointerEvent) => {
      if (this.canvas.hasPointerCapture(e.pointerId)) {
        this.canvas.releasePointerCapture(e.pointerId);
      }

      if (this.isPanning) {
        this.isPanning = false;
        document.body.classList.remove("pryma-cursor-grabbing");
        this.lastClientX = e.clientX;
        this.lastClientY = e.clientY;
        this.hasPointerPos = true;
        this.updateGuideHoverCursor(e.clientX, e.clientY);
        this.updateSymmetryHoverCursor(e.clientX, e.clientY);
        this.updatePenHoverCursor(e.clientX, e.clientY);
        this.updateCursorStyle();
        return;
      }

      if (this.goldenDrag) {
        this.goldenDrag = null;
        this.hub.events.emit("golden-guide:changed", {
          settings: normalizeGoldenGuideSettings(this.goldenSettings),
          committed: true,
        });
        this.updateGoldenHoverHandle(e.clientX, e.clientY);
        this.updateCursorStyle();
        return;
      }

      if (this.penDragCursorLock !== null) {
        this.penDragCursorLock = null;
        this.updatePenHoverCursor(e.clientX, e.clientY);
        this.updateCursorStyle();
      }

      const { px, py, exactX, exactY } = this.clientToDocCoords(e.clientX, e.clientY);
      const nativeTablet = this.readNativeTablet(e);
      this.hub.events.emit("viewport:pointerup", {
        x: px,
        y: py,
        exactX,
        exactY,
        clientX: e.clientX,
        clientY: e.clientY,
        button: e.button,
        buttons: e.buttons,
        shiftKey: e.shiftKey,
        altKey: e.altKey,
        ctrlKey: e.ctrlKey,
        metaKey: e.metaKey,
        pressure: nativeTablet.pressure,
        pointerType: nativeTablet.pointerType,
      });
    };

    const onPointerLeave = () => {
      this.hasPointerPos = false;
      this.clearGuideHover();
      let hoverChanged = false;
      if (this.symmetryHoverCursor !== null) {
        this.symmetryHoverCursor = null;
        hoverChanged = true;
      }
      if (this.penHoverCursor !== null) {
        this.penHoverCursor = null;
        hoverChanged = true;
      }
      if (hoverChanged) {
        this.updateCursorStyle();
      }
      if (this.cursorInViewport || this.cursorInside) {
        this.cursorInViewport = false;
        this.cursorInside = false;
        this.cursorPx = -1;
        this.cursorPy = -1;
        this.hub.events.emit("viewport:cursor", {
          x: -1,
          y: -1,
          inside: false,
          inViewport: false,
        });
        this.scheduleRender();
      }
    };

    const onWheel = (e: WheelEvent) => {
      e.preventDefault();
      const precise = this.isPreciseTrackpadScroll(e);
      const isZoomGesture = e.ctrlKey || e.metaKey || e.altKey;

      if (!isZoomGesture && precise) {
        // Trackpad two-finger swipe: pan the canvas in both axes
        if (e.deltaX === 0 && e.deltaY === 0) return;
        this.panX -= e.deltaX;
        this.panY -= e.deltaY;
      } else {
        // Mouse wheel, trackpad pinch (ctrlKey), or Cmd/Ctrl/Alt + wheel: zoom
        if (e.deltaY === 0) return;
        const rect = this.canvas.getBoundingClientRect();
        const mouseX = e.clientX - rect.left;
        const mouseY = e.clientY - rect.top;

        const isPinch = e.ctrlKey && !e.metaKey && !e.altKey && precise;
        const factor = isPinch
          ? Math.exp(-Math.max(-100, Math.min(100, e.deltaY)) * 0.015)
          : e.deltaY < 0
            ? 1.15
            : 1 / 1.15;
        const prevZoom = this.zoom;
        const nextZoom = Math.min(MAX_ZOOM, Math.max(MIN_ZOOM, prevZoom * factor));
        if (nextZoom === prevZoom) return;

        // Keep the canvas point under the cursor fixed during zoom
        const docX = (mouseX - this.panX) / prevZoom;
        const docY = (mouseY - this.panY) / prevZoom;

        this.setZoom(nextZoom);
        this.panX = Math.round(mouseX - docX * this.zoom);
        this.panY = Math.round(mouseY - docY * this.zoom);
      }

      this.lastClientX = e.clientX;
      this.lastClientY = e.clientY;
      this.hasPointerPos = true;
      this.updateCursorCoords(e.clientX, e.clientY);
      this.updateGuideHoverCursor(e.clientX, e.clientY);
      this.updateSymmetryHoverCursor(e.clientX, e.clientY);
      this.updateGoldenHoverHandle(e.clientX, e.clientY);
      this.updatePenHoverCursor(e.clientX, e.clientY);
      this.scheduleRender();
    };

    this.updateCursorStyle();

    const onContextMenu = (e: MouseEvent) => {
      e.preventDefault();
      if (performance.now() < this.hub.suppressPasteboardMenuUntil) return;
      if (!this.hub.doc.hasActiveDocument()) return;
      const { px, py } = this.clientToDocPixel(e.clientX, e.clientY);
      const { width: docW, height: docH } = this.hub.doc.getState();
      if (px < 0 || py < 0 || px >= docW || py >= docH) {
        e.stopPropagation();
        this.openPasteboardMenu(e.clientX, e.clientY);
      }
    };

    const onSpaceKeyDown = (e: KeyboardEvent) => {
      if (e.code !== "Space" || e.ctrlKey || e.metaKey || e.altKey) return;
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
      if (!this.isSpaceDown) {
        this.isSpaceDown = true;
        this.clearGuideHover();
        this.spacePressTime = performance.now();
        this.spaceUsedPan = false;
        this.updateCursorStyle();
        this.scheduleRender();
      }
    };

    const onSpaceKeyUp = (e: KeyboardEvent) => {
      if (e.code !== "Space") return;
      if (this.isSpaceDown) {
        const elapsed = performance.now() - this.spacePressTime;
        const isShortTap =
          !this.spaceUsedPan &&
          elapsed < 250 &&
          !this.transformOverlay &&
          this.hub.doc.hasActiveDocument();
        this.isSpaceDown = false;
        this.spaceUsedPan = false;
        this.updateCursorStyle();
        this.scheduleRender();
        if (isShortTap) {
          this.hub.events.emit("timeline:toggle-play", {});
        }
      }
    };

    const onModKeyDown = (e: KeyboardEvent) => {
      let changed = false;
      if (e.key === "Shift" && !this.isShiftDown) {
        this.isShiftDown = true;
        changed = true;
      } else if (e.key === "Alt" && !this.isAltDown) {
        this.isAltDown = true;
        changed = true;
      } else if (e.key === "Meta") {
        if (!this.isMetaDown) {
          this.isMetaDown = true;
          changed = true;
        }
        if (!this.isCmdDown) {
          this.isCmdDown = true;
          changed = true;
        }
      } else if (e.key === "Control") {
        if (!this.isCtrlDown) {
          this.isCtrlDown = true;
          changed = true;
        }
        if (!this.isCmdDown) {
          this.isCmdDown = true;
          changed = true;
        }
      }
      if (this.isShiftDown !== e.shiftKey) {
        this.isShiftDown = e.shiftKey;
        changed = true;
      }
      if (changed) {
        this.updateCursorStyle();
        if (this.activeTool === "eyedropper") {
          this.scheduleRender();
        }
      }
    };

    const onModKeyUp = (e: KeyboardEvent) => {
      let changed = false;
      if (e.key === "Shift" && this.isShiftDown) {
        this.isShiftDown = false;
        changed = true;
      } else if (e.key === "Alt" && this.isAltDown) {
        this.isAltDown = false;
        changed = true;
      } else if (e.key === "Meta") {
        if (this.isMetaDown) {
          this.isMetaDown = false;
          changed = true;
        }
        if (this.isCmdDown && !this.isCtrlDown) {
          this.isCmdDown = false;
          changed = true;
        }
      } else if (e.key === "Control") {
        if (this.isCtrlDown) {
          this.isCtrlDown = false;
          changed = true;
        }
        if (this.isCmdDown && !this.isMetaDown) {
          this.isCmdDown = false;
          changed = true;
        }
      }
      if (this.isShiftDown !== e.shiftKey) {
        this.isShiftDown = e.shiftKey;
        changed = true;
      }
      if (changed) {
        this.updateCursorStyle();
        if (this.activeTool === "eyedropper") {
          this.scheduleRender();
        }
      }
    };

    const onWindowBlur = () => {
      const hadMods =
        this.isShiftDown ||
        this.isAltDown ||
        this.isCmdDown ||
        this.isMetaDown ||
        this.isCtrlDown;
      this.isShiftDown = false;
      this.isAltDown = false;
      this.isCmdDown = false;
      this.isMetaDown = false;
      this.isCtrlDown = false;
      if (this.isPanning || this.isSpaceDown || hadMods) {
        this.isPanning = false;
        document.body.classList.remove("pryma-cursor-grabbing");
        this.isSpaceDown = false;
        this.updateCursorStyle();
        this.scheduleRender();
      }
      this.flipPeek = null;
    };

    const onFlipKeyDown = (e: KeyboardEvent) => {
      if (e.repeat) return;
      if (isInputFocused(e.target)) return;
      if (this.transformOverlay) return;
      if (!this.hub.doc.hasActiveDocument()) return;

      const isFlipH = this.hub.hotkeys.matches(e, "view.flip-h");
      const isFlipV = this.hub.hotkeys.matches(e, "view.flip-v");
      if (!isFlipH && !isFlipV) return;

      e.preventDefault();
      if (this.flipPeek) return;

      const axis: "x" | "y" = isFlipV ? "y" : "x";
      this.setFlipView(
        axis === "x"
          ? { flipX: !this.flipViewX }
          : { flipY: !this.flipViewY }
      );
      this.flipPeek = {
        axis,
        code: e.code,
        startTime: Date.now(),
        usedAction: false,
      };
    };

    const onFlipKeyUp = (e: KeyboardEvent) => {
      if (!this.flipPeek || e.code !== this.flipPeek.code) return;
      const peek = this.flipPeek;
      this.flipPeek = null;
      const heldMs = Date.now() - peek.startTime;
      // Spring-loaded peek: revert when held >= 250ms or used while drawing
      if (heldMs >= 250 || peek.usedAction) {
        this.setFlipView(
          peek.axis === "x"
            ? { flipX: !this.flipViewX }
            : { flipY: !this.flipViewY }
        );
      }
    };

    window.addEventListener("keydown", onSpaceKeyDown);
    window.addEventListener("keyup", onSpaceKeyUp);
    window.addEventListener("keydown", onModKeyDown);
    window.addEventListener("keyup", onModKeyUp);
    window.addEventListener("keydown", onFlipKeyDown);
    window.addEventListener("keyup", onFlipKeyUp);
    window.addEventListener("blur", onWindowBlur);

    this.canvas.addEventListener("pointerdown", onPointerDown);
    this.canvas.addEventListener("pointermove", onPointerMove);
    this.canvas.addEventListener("pointerup", onPointerUp);
    this.canvas.addEventListener("pointercancel", onPointerUp);
    this.canvas.addEventListener("pointerleave", onPointerLeave);
    this.canvas.addEventListener("wheel", onWheel, { passive: false });
    this.canvas.addEventListener("contextmenu", onContextMenu);

    this.unsubscribers.push(() => {
      document.body.classList.remove("pryma-cursor-grabbing");
      window.removeEventListener("keydown", onSpaceKeyDown);
      window.removeEventListener("keyup", onSpaceKeyUp);
      window.removeEventListener("keydown", onModKeyDown);
      window.removeEventListener("keyup", onModKeyUp);
      window.removeEventListener("keydown", onFlipKeyDown);
      window.removeEventListener("keyup", onFlipKeyUp);
      window.removeEventListener("blur", onWindowBlur);
      this.canvas.removeEventListener("pointerdown", onPointerDown);
      this.canvas.removeEventListener("pointermove", onPointerMove);
      this.canvas.removeEventListener("pointerup", onPointerUp);
      this.canvas.removeEventListener("pointercancel", onPointerUp);
      this.canvas.removeEventListener("pointerleave", onPointerLeave);
      this.canvas.removeEventListener("wheel", onWheel);
      this.canvas.removeEventListener("contextmenu", onContextMenu);
    });
  }

  private zoomAtDocPoint(factor: number, docX: number, docY: number): void {
    const prevZoom = this.zoom;
    const nextZoom = Math.min(MAX_ZOOM, Math.max(MIN_ZOOM, prevZoom * factor));
    if (nextZoom === prevZoom) return;

    const screenX = this.panX + docX * prevZoom;
    const screenY = this.panY + docY * prevZoom;
    this.setZoom(nextZoom);
    this.panX = screenX - docX * this.zoom;
    this.panY = screenY - docY * this.zoom;
    this.scheduleRender();
  }

  private updateSymmetryHoverCursor(clientX: number, clientY: number): void {
    if (!this.symmetryEditMode || !this.hub.doc.hasActiveDocument()) {
      if (this.symmetryHoverCursor !== null) {
        this.symmetryHoverCursor = null;
        this.updateCursorStyle();
      }
      return;
    }

    const sym = this.hub.doc.getSymmetryState();
    const rect = this.canvas.getBoundingClientRect();
    const drawX = Math.round(this.panX);
    const drawY = Math.round(this.panY);
    const hitRadius = 14;
    let bestDist = hitRadius;
    let nextCursor: string | null = null;

    const { width: symDocW, height: symDocH } = this.hub.doc.getState();
    for (const s of sym.sources) {
      const mx = this.flipViewX ? symDocW - s.cx : s.cx;
      const my = this.flipViewY ? symDocH - s.cy : s.cy;
      const sx = rect.left + drawX + mx * this.zoom;
      const sy = rect.top + drawY + my * this.zoom;
      const d = Math.hypot(clientX - sx, clientY - sy);
      if (d <= bestDist) {
        bestDist = d;
        if (s.locked) {
          nextCursor = CURSOR_NOT_ALLOWED;
        } else {
          switch (s.preset) {
            case "vertical":
              nextCursor = CURSOR_EW_RESIZE;
              break;
            case "horizontal":
              nextCursor = CURSOR_NS_RESIZE;
              break;
            case "diag-bs":
              nextCursor = CURSOR_NESW_RESIZE;
              break;
            case "diag-fs":
              nextCursor = CURSOR_NWSE_RESIZE;
              break;
            case "quad":
            case "cross-diag":
            case "octa":
            case "inverted180":
            case "pinwheel90":
            case "pinwheel90-x":
              nextCursor = CURSOR_MOVE;
              break;
          }
        }
      }
    }

    if (nextCursor !== this.symmetryHoverCursor) {
      this.symmetryHoverCursor = nextCursor;
      this.updateCursorStyle();
    }
  }

  private updatePenHoverCursor(clientX: number, clientY: number): void {
    if (this.penDragCursorLock !== null) return;
    if (
      this.activeTool !== "pen" ||
      !this.hub.doc.hasActiveDocument() ||
      !this.shapePreview ||
      this.isSpaceDown ||
      this.isPanning
    ) {
      if (this.penHoverCursor !== null) {
        this.penHoverCursor = null;
        this.updateCursorStyle();
      }
      return;
    }

    const { exactX, exactY } = this.clientToDocCoords(clientX, clientY);
    const hitR = 10 / Math.max(0.25, this.zoom);
    const state = this.hub.doc.getState();
    const overrides = evaluateTimelineOverrides(state.timeline);
    const preview = this.shapePreview;

    // When drafting a path that can close, show close cursor over anchor #0.
    if (preview.draftPath) {
      const draftNode = preview.draftOffsetNodeId
        ? this.hub.doc.findNode(preview.draftOffsetNodeId)
        : null;
      const draftOffset = draftNode
        ? getNodeTimelineOffset(state.nodes, draftNode, overrides)
        : { dx: 0, dy: 0 };
      const dx = exactX - draftOffset.dx;
      const dy = exactY - draftOffset.dy;
      const draft = preview.draftPath;
      let nextCursor: string | null = null;
      if (canCloseShapePath(draft)) {
        const first = draft.anchors[0];
        if (Math.hypot(dx - first.x, dy - first.y) <= hitR) {
          nextCursor = CURSOR_PEN_CLOSE;
        }
      }
      if (nextCursor !== this.penHoverCursor) {
        this.penHoverCursor = nextCursor;
        this.updateCursorStyle();
      }
      return;
    }

    const layerNode = preview.layerId
      ? this.hub.doc.findNode(preview.layerId)
      : null;
    if (
      layerNode &&
      (!layerNode.visible ||
        this.hub.doc.isHiddenByAncestor(layerNode) ||
        isNodeHiddenByTimeline(state.nodes, layerNode, overrides))
    ) {
      if (this.penHoverCursor !== null) {
        this.penHoverCursor = null;
        this.updateCursorStyle();
      }
      return;
    }
    const itemOffset = layerNode
      ? getNodeTimelineOffset(state.nodes, layerNode, overrides)
      : { dx: 0, dy: 0 };
    const lx = exactX - itemOffset.dx;
    const ly = exactY - itemOffset.dy;

    const items = preview.items;
    let nextCursor: string | null = null;

    // Prioritize Bezier handles over anchor nodes, matching Pen hit-testing order.
    outerHandles: for (let i = items.length - 1; i >= 0; i--) {
      const item = items[i];
      if (!item.visible) continue;
      const pathItem = item.kind === "path" ? item : primitiveToPathItem(item);
      for (const a of pathItem.anchors) {
        if (
          (a.outHandle && Math.hypot(lx - a.outHandle.x, ly - a.outHandle.y) <= hitR) ||
          (a.inHandle && Math.hypot(lx - a.inHandle.x, ly - a.inHandle.y) <= hitR)
        ) {
          nextCursor = CURSOR_PEN_HANDLE;
          break outerHandles;
        }
      }
    }

    if (!nextCursor) {
      outerAnchors: for (let i = items.length - 1; i >= 0; i--) {
        const item = items[i];
        if (!item.visible) continue;
        const pathItem = item.kind === "path" ? item : primitiveToPathItem(item);
        for (const a of pathItem.anchors) {
          if (Math.hypot(lx - a.x, ly - a.y) <= hitR) {
            nextCursor = CURSOR_PEN_MOVE;
            break outerAnchors;
          }
        }
      }
    }

    // Show "+" badge when hovering any shape segment where clicking inserts a new anchor point.
    if (!nextCursor && hitTestShapeSegment(items, { x: lx, y: ly }, hitR)) {
      nextCursor = CURSOR_PEN_ADD;
    }

    if (nextCursor !== this.penHoverCursor) {
      this.penHoverCursor = nextCursor;
      this.updateCursorStyle();
    }
  }

  private clearGuideHover(): void {
    const hadHover = this.hoveredGuideId !== null || this.guideHoverCursor !== null;
    if (this.hoveredGuideId !== null) {
      this.hoveredGuideId = null;
      this.scheduleRender();
    }
    if (this.guideHoverCursor !== null) {
      this.guideHoverCursor = null;
    }
    if (hadHover) {
      this.updateCursorStyle();
    }
  }

  private updateGuideHoverCursor(clientX: number, clientY: number): void {
    if (
      this.isPanning ||
      this.isSpaceDown ||
      !this.guidesVisible ||
      this.activeTool !== "move" ||
      this.guides.length === 0 ||
      this.guidePreview !== null ||
      !this.hub.doc.hasActiveDocument()
    ) {
      this.clearGuideHover();
      return;
    }
    const rect = this.canvas.getBoundingClientRect();
    const mx = clientX - rect.left;
    const my = clientY - rect.top;
    const drawX = Math.round(this.panX);
    const drawY = Math.round(this.panY);
    const doc = this.hub.doc.getState();
    const drawW = doc.width * this.zoom;
    const drawH = doc.height * this.zoom;

    this.ctx.save();
    this.ctx.font = GUIDE_FLAG_FONT;
    const hit = findGuideAtViewportPoint(
      this.guides,
      mx,
      my,
      drawX,
      drawY,
      drawW,
      drawH,
      this.zoom,
      (text) => this.ctx.measureText(text).width,
      undefined,
      { width: this.viewWidth, height: this.viewHeight }
    );
    this.ctx.restore();

    const nextHoverId = hit ? hit.guide.id : null;
    if (nextHoverId !== this.hoveredGuideId) {
      this.hoveredGuideId = nextHoverId;
      this.scheduleRender();
    }

    const nextGuideCursor = hit
      ? isAngledGuide(hit.guide)
        ? CURSOR_MOVE
        : hit.guide.axis === "x"
          ? CURSOR_EW_RESIZE
          : CURSOR_NS_RESIZE
      : null;

    if (nextGuideCursor !== this.guideHoverCursor) {
      this.guideHoverCursor = nextGuideCursor;
      this.updateCursorStyle();
    }
  }

  private isFolderBlockedForTool(): boolean {
    const isDrawOrFill =
      this.activeTool === "pencil" ||
      this.activeTool === "eraser" ||
      this.activeTool === "airbrush" ||
      this.activeTool === "bucket";
    if (isDrawOrFill) {
      return this.hub.doc.getDrawableTargetLayers().length === 0;
    }
    if (this.activeTool === "move") {
      const selectedIds = this.hub.doc.getSelectedNodeIds();
      if (selectedIds.length === 0) return false;
      return selectedIds.every((id) => {
        const node = this.hub.doc.findNode(id);
        return !node || this.hub.doc.isNodeLocked(node);
      });
    }
    return false;
  }

  private isLayerPickActive(): boolean {
    return (
      this.isAltDown &&
      this.isMetaDown &&
      !this.isCtrlDown &&
      !this.isSpaceDown &&
      !this.isPanning
    );
  }

  private findTopLayerAtPixel(px: number, py: number): string | null {
    const state = this.hub.doc.getState();
    const pt =
      this.tiledMode !== "off"
        ? wrapTilePoint(px, py, state.width, state.height, this.tiledMode)
        : { x: px, y: py };
    const tx = pt.x;
    const ty = pt.y;
    if (tx < 0 || ty < 0 || tx >= state.width || ty >= state.height) {
      return null;
    }
    const overrides = evaluateTimelineOverrides(state.timeline);
    const scan = (
      nodes: DocumentNode[],
      accDx: number,
      accDy: number
    ): string | null => {
      for (let i = nodes.length - 1; i >= 0; i--) {
        const node = nodes[i];
        const ov = overrides.get(node.id);
        const effNodeOpacity =
          ov?.opacityOverride !== undefined
            ? ov.opacityOverride
            : node.opacity / 100;
        if (
          !node.visible ||
          effNodeOpacity <= 0 ||
          ov?.hiddenByTimeline ||
          node.maskMode !== "normal"
        ) {
          continue;
        }
        const dx = accDx + (ov?.dx ?? 0);
        const dy = accDy + (ov?.dy ?? 0);
        if (node.kind === "folder") {
          const found = scan(node.children, dx, dy);
          if (found) return found;
        } else {
          const lx = tx - dx;
          const ly = ty - dy;
          if (lx >= 0 && ly >= 0 && lx < state.width && ly < state.height) {
            const pixel = node.pixels[ly * state.width + lx];
            if (((pixel >>> 24) & 0xff) > 0) {
              return node.id;
            }
          }
        }
      }
      return null;
    };
    return scan(state.nodes, 0, 0);
  }

  private setCanvasCursor(cursor: string): void {
    const effective = resolveCursorForHandedness(
      cursor,
      this.hub.handedness === "left"
    );
    if (this.currentCursor === effective) return;
    this.currentCursor = effective;
    this.canvas.style.cursor = effective;
  }

  private updateCursorStyle(): void {
    let nextCursor: string;
    if (this.isPanning) {
      nextCursor = CURSOR_GRABBING;
    } else if (this.isSpaceDown || this.activeTool === "hand") {
      nextCursor = CURSOR_GRAB;
    } else if (this.isLayerPickActive()) {
      nextCursor = CURSOR_LAYER_PICK;
    } else if (this.activeTool === "zoom") {
      nextCursor = this.isAltDown ? CURSOR_ZOOM_OUT : TOOL_CURSORS.zoom!;
    } else if (this.goldenEditMode) {
      nextCursor = this.getGoldenHandleCursor(this.goldenHoverHandle);
    } else if (this.symmetryEditMode) {
      const sym = this.hub.doc.hasActiveDocument()
        ? this.hub.doc.getSymmetryState()
        : null;
      const active = sym?.sources.find((s) => s.id === sym.activeSourceId);
      nextCursor =
        this.symmetryHoverCursor ??
        (active?.locked ? CURSOR_NOT_ALLOWED : CURSOR_MOVE);
    } else if (this.activeTool === "eyedropper") {
      nextCursor = TOOL_CURSORS.eyedropper!;
    } else if (this.transformOverlay) {
      nextCursor = this.transformOverlay.cursor;
    } else if (this.refTransformOverlay) {
      nextCursor = this.refTransformOverlay.cursor;
    } else if (this.editingCropZoneNodeId && this.cropZoneHoverCursor) {
      nextCursor = this.cropZoneHoverCursor;
    } else if (this.cropOverlay?.active) {
      nextCursor = this.cropOverlay.cursor;
    } else if (this.isFolderBlockedForTool()) {
      if (this.activeTool === "pencil") {
        nextCursor = CURSOR_PENCIL_BLOCKED;
      } else if (this.activeTool === "eraser") {
        nextCursor = CURSOR_ERASER_BLOCKED;
      } else if (this.activeTool === "airbrush") {
        nextCursor = CURSOR_AIRBRUSH_BLOCKED;
      } else if (this.activeTool === "bucket") {
        const contiguous = this.bucketContiguous !== this.isCmdDown;
        nextCursor = contiguous
          ? CURSOR_BUCKET_BLOCKED
          : CURSOR_BUCKET_ROLLER_BLOCKED;
      } else {
        nextCursor = CURSOR_NOT_ALLOWED;
      }
    } else if (this.activeTool === "move" && this.moveAxisLock === "h") {
      nextCursor = CURSOR_EW_RESIZE;
    } else if (this.activeTool === "move" && this.moveAxisLock === "v") {
      nextCursor = CURSOR_NS_RESIZE;
    } else if (this.activeTool === "move" && this.moveAxisLock === "nwse") {
      nextCursor = CURSOR_NWSE_RESIZE;
    } else if (this.activeTool === "move" && this.moveAxisLock === "nesw") {
      nextCursor = CURSOR_NESW_RESIZE;
    } else if (this.activeTool === "move" && this.guideHoverCursor) {
      nextCursor = this.guideHoverCursor;
    } else if (this.activeTool === "lasso") {
      const poly = this.lassoPolygonal !== this.isCmdDown;
      const effectiveMode = this.isShiftDown
        ? "add"
        : this.isAltDown
          ? "subtract"
          : this.lassoMode;
      const key = `${poly ? "poly" : "free"}-${effectiveMode}`;
      nextCursor = LASSO_CURSORS[key] ?? TOOL_CURSORS.lasso!;
    } else if (this.activeTool === "wand") {
      const effectiveMode = this.isShiftDown
        ? "add"
        : this.isAltDown
          ? "subtract"
          : this.wandMode;
      nextCursor = WAND_CURSORS[effectiveMode] ?? TOOL_CURSORS.wand!;
    } else if (this.activeTool === "bucket") {
      const contiguous = this.bucketContiguous !== this.isCmdDown;
      nextCursor = contiguous
        ? TOOL_CURSORS.bucket!
        : BUCKET_ROLLER_CURSOR;
    } else if (
      this.activeTool === "pencil" &&
      this.isCmdDown &&
      !this.isShiftDown &&
      !this.isAltDown
    ) {
      nextCursor = CURSOR_PENCIL_ALPHA_LOCK;
    } else if (
      this.activeTool === "airbrush" &&
      this.isCmdDown &&
      !this.isShiftDown &&
      !this.isAltDown
    ) {
      nextCursor = CURSOR_AIRBRUSH_ALPHA_LOCK;
    } else if (this.activeTool === "pen") {
      if (this.penDragCursorLock) {
        nextCursor = this.penDragCursorLock;
      } else if (this.isCmdDown) {
        nextCursor = CURSOR_PEN_MARQUEE;
      } else if (this.isShiftDown) {
        nextCursor = CURSOR_PEN_SELECT;
      } else if (this.isAltDown && !this.shapePreview?.draftPath) {
        nextCursor = CURSOR_PEN_SUBTRACT;
      } else if (this.penHoverCursor) {
        nextCursor = this.penHoverCursor;
      } else {
        nextCursor = TOOL_CURSORS.pen!;
      }
    } else {
      nextCursor = TOOL_CURSORS[this.activeTool] ?? CURSOR_CROSSHAIR;
    }
    this.setCanvasCursor(nextCursor);
  }

  private setFlipView(patch: {
    flipX?: boolean;
    flipY?: boolean;
    flipReferences?: boolean;
  }): void {
    let changed = false;
    if (patch.flipX !== undefined && patch.flipX !== this.flipViewX) {
      this.flipViewX = patch.flipX;
      changed = true;
    }
    if (patch.flipY !== undefined && patch.flipY !== this.flipViewY) {
      this.flipViewY = patch.flipY;
      changed = true;
    }
    if (
      patch.flipReferences !== undefined &&
      patch.flipReferences !== this.flipReferences
    ) {
      this.flipReferences = patch.flipReferences;
      changed = true;
    }
    if (!changed) return;
    if (this.hub.doc.hasActiveDocument()) {
      this.tabFlipState.set(this.hub.doc.getState().id, {
        flipX: this.flipViewX,
        flipY: this.flipViewY,
      });
    }
    this.syncFlipViewBadge();
    this.hub.events.emit("viewport:flip-view-changed", {
      flipX: this.flipViewX,
      flipY: this.flipViewY,
      flipReferences: this.flipReferences,
    });
    this.scheduleRender();
  }

  private syncFlipViewBadge(): void {
    this.syncModeBadges();
  }

  private syncModeBadges(): void {
    if (this.flipViewBadgeEl) {
      const fx = this.flipViewX;
      const fy = this.flipViewY;
      if (!fx && !fy) {
        this.flipViewBadgeEl.style.display = "none";
      } else {
        this.flipViewBadgeEl.textContent =
          fx && fy ? "Flip H+V" : fx ? "Flip H" : "Flip V";
        this.flipViewBadgeEl.style.display = "inline-flex";
      }
    }
    this.syncSymmetryBadge();
    this.syncTiledBadge();
  }

  private syncSymmetryBadge(): void {
    if (!this.symmetryBadgeEl) return;
    const enabled =
      this.hub.doc.hasActiveDocument() &&
      Boolean(this.hub.doc.getSymmetryState().enabled);
    this.symmetryBadgeEl.style.display = enabled ? "inline-flex" : "none";
  }

  private syncTiledBadge(): void {
    if (!this.tiledBadgeEl) return;
    const mode = this.hub.doc.hasActiveDocument() ? this.tiledMode : "off";
    if (mode === "off") {
      this.tiledBadgeEl.style.display = "none";
      return;
    }
    this.tiledBadgeEl.textContent =
      mode === "xy" ? "Tiled XY" : mode === "x" ? "Tiled X" : "Tiled Y";
    this.tiledBadgeEl.style.display = "inline-flex";
  }

  private clientToDocCoords(
    clientX: number,
    clientY: number
  ): { px: number; py: number; exactX: number; exactY: number } {
    const rect = this.canvas.getBoundingClientRect();
    let localX = clientX - rect.left;
    let localY = clientY - rect.top;
    const drawX = Math.round(this.panX);
    const drawY = Math.round(this.panY);
    if ((this.flipViewX || this.flipViewY) && this.hub.doc.hasActiveDocument()) {
      const { width, height } = this.hub.doc.getState();
      if (this.flipViewX) {
        localX = 2 * (drawX + (width * this.zoom) / 2) - localX;
      }
      if (this.flipViewY) {
        localY = 2 * (drawY + (height * this.zoom) / 2) - localY;
      }
    }
    return {
      px: Math.floor((localX - this.panX) / this.zoom),
      py: Math.floor((localY - this.panY) / this.zoom),
      exactX: (localX - drawX) / this.zoom,
      exactY: (localY - drawY) / this.zoom,
    };
  }

  private clientToDocPixel(
    clientX: number,
    clientY: number
  ): { px: number; py: number } {
    const { px, py } = this.clientToDocCoords(clientX, clientY);
    return { px, py };
  }

  private updateCursorCoords(clientX: number, clientY: number): void {
    const { width, height } = this.hub.doc.getState();
    const { px, py } = this.clientToDocPixel(clientX, clientY);
    const inside =
      this.tiledMode !== "off"
        ? isInsideTiledPreviewBounds(
            px,
            py,
            width,
            height,
            this.tiledMode,
            this.tiledGridSize
          )
        : px >= 0 && py >= 0 && px < width && py < height;
    const displayPt =
      this.tiledMode !== "off" && inside
        ? wrapTilePoint(px, py, width, height, this.tiledMode)
        : { x: px, y: py };

    if (
      px !== this.cursorPx ||
      py !== this.cursorPy ||
      inside !== this.cursorInside ||
      !this.cursorInViewport
    ) {
      this.cursorPx = px;
      this.cursorPy = py;
      this.cursorInside = inside;
      this.cursorInViewport = true;
      this.hub.events.emit("viewport:cursor", {
        x: displayPt.x,
        y: displayPt.y,
        inside,
        inViewport: true,
      });
      this.scheduleRender();
    }
  }

  private triggerSaveIndicator(): void {
    if (!this.saveIndicatorEl) return;
    if (this.saveIndicatorRaf !== 0) {
      cancelAnimationFrame(this.saveIndicatorRaf);
      this.saveIndicatorRaf = 0;
    }
    this.saveIndicatorEl.classList.remove("is-fading");
    this.saveIndicatorEl.classList.add("is-visible");
    void this.saveIndicatorEl.offsetWidth;
    this.saveIndicatorRaf = requestAnimationFrame(() => {
      this.saveIndicatorRaf = 0;
      this.saveIndicatorEl.classList.remove("is-visible");
      this.saveIndicatorEl.classList.add("is-fading");
    });
  }

  private scheduleRender(): void {
    if (this.rafId !== 0) return;
    this.rafId = requestAnimationFrame(() => {
      this.rafId = 0;
      this.render();
    });
  }

  private render(): void {
    if (this.viewWidth <= 0 || this.viewHeight <= 0) return;

    const state = this.hub.doc.getState();
    const { width: docW, height: docH } = state;

    if (this.needsComposite) {
      const overrides = evaluateTimelineOverrides(state.timeline);
      this.compositor.composite(
        state.nodes,
        docW,
        docH,
        this.compositeBuffer,
        overrides
      );
      this.offscreenCtx.putImageData(this.imageData, 0, 0);
      this.needsComposite = false;
    }

    const ctx = this.ctx;
    ctx.save();
    ctx.scale(this.dpr, this.dpr);

    const drawX = Math.round(this.panX);
    const drawY = Math.round(this.panY);
    const drawW = docW * this.zoom;
    const drawH = docH * this.zoom;

    // 1. Pasteboard Background (+ optional 50% off-canvas pixel reveal)
    const [pr, pg, pb] = PASTEBOARD_RGB[this.pasteboardColor];
    ctx.fillStyle = `rgb(${pr}, ${pg}, ${pb})`;
    ctx.fillRect(0, 0, this.viewWidth, this.viewHeight);

    const txKey = `${drawX},${drawY},${this.zoom},${this.viewWidth},${this.viewHeight},${this.flipViewX ? 1 : 0},${this.flipViewY ? 1 : 0},${this.flipReferences ? 1 : 0},${docW},${docH}`;
    if (txKey !== this.lastTransformKey) {
      this.lastTransformKey = txKey;
      this.hub.events.emit("viewport:transform", {
        panX: drawX,
        panY: drawY,
        zoom: this.zoom,
        viewWidth: this.viewWidth,
        viewHeight: this.viewHeight,
        flipX: this.flipViewX,
        flipY: this.flipViewY,
        flipReferences: this.flipReferences,
        docWidth: docW,
        docHeight: docH,
      });
    }

    const isFlippedView = this.flipViewX || this.flipViewY;
    ctx.save();
    if (isFlippedView) {
      const fcx = drawX + drawW / 2;
      const fcy = drawY + drawH / 2;
      ctx.translate(fcx, fcy);
      ctx.scale(this.flipViewX ? -1 : 1, this.flipViewY ? -1 : 1);
      ctx.translate(-fcx, -fcy);
    }

    if (this.pasteboardReveal50) {
      this.renderOffCanvasReveal(
        ctx,
        state,
        docW,
        docH,
        drawX,
        drawY,
        drawW,
        drawH,
        [pr, pg, pb]
      );
    }

    // 2. Transparency checkerboard inside document bounds (and surrounding tiles)
    const surroundingTiles =
      this.tiledMode !== "off" && this.tiledOpacity > 0
        ? getSurroundingTileOffsets(this.tiledMode, this.tiledGridSize)
        : [];
    const tileAlpha = this.tiledOpacity / 100;

    if (this.checkerPattern) {
      ctx.save();
      ctx.translate(drawX, drawY);
      ctx.fillStyle = this.checkerPattern;
      ctx.fillRect(0, 0, drawW, drawH);
      if (surroundingTiles.length > 0) {
        ctx.globalAlpha = tileAlpha;
        for (const t of surroundingTiles) {
          ctx.fillRect(t.tx * drawW, t.ty * drawH, drawW, drawH);
        }
      }
      ctx.restore();
    }

    // 3. Composited pixel document (crisp nearest-neighbor)
    ctx.imageSmoothingEnabled = false;
    ctx.drawImage(this.offscreenCanvas, drawX, drawY, drawW, drawH);
    if (surroundingTiles.length > 0) {
      ctx.save();
      ctx.globalAlpha = tileAlpha;
      ctx.imageSmoothingEnabled = false;
      for (const t of surroundingTiles) {
        ctx.drawImage(
          this.offscreenCanvas,
          drawX + t.tx * drawW,
          drawY + t.ty * drawH,
          drawW,
          drawH
        );
      }
      ctx.restore();
    }

    // 3.05. Brief diagonal sheen highlight for layer selected via Opt+Cmd+Click
    if (this.layerPickFlash) {
      this.renderLayerPickFlash(
        ctx,
        drawX,
        drawY,
        drawW,
        drawH,
        surroundingTiles,
        tileAlpha
      );
    }

    // 3.1. Onion Skin overlay (previous = warm red, next = cool blue)
    if (
      this.onionEnabledTrackIds.length > 0 &&
      !this.isTimelinePlaying &&
      state.timeline.tracks.length > 0
    ) {
      this.renderOnionSkin(ctx, state, docW, docH, drawX, drawY, drawW, drawH);
    }

    // 3.2. Floating Reference Board images (above canvas & pasteboard)
    if (
      this.flipReferences &&
      state.references.length > 0 &&
      this.hub.registry.isLoaded("mod-refboard")
    ) {
      this.renderReferences(ctx, drawX, drawY, state.references);
    }

    // 3.5. Shift-line pixel preview (Pencil / Eraser)
    if (this.pixelPreview && !this.isPanning) {
      this.renderToolPixelPreview(
        ctx,
        drawX,
        drawY,
        docW,
        docH,
        state.hasSelection,
        state.selectionMask,
        this.pixelPreview
      );
    }

    // 4. Pixel grid (auto >= 800% or forced on)
    const showGrid =
      this.gridMode === "on" ||
      (this.gridMode === "auto" && this.zoom >= AUTO_GRID_THRESHOLD);

    if (showGrid && this.zoom >= 3) {
      const range = getTiledRangeBounds(
        docW,
        docH,
        this.tiledMode,
        this.tiledGridSize
      );
      const visMinX = Math.max(range.minX, Math.floor(-drawX / this.zoom));
      const visMaxX = Math.min(range.maxX, Math.ceil((this.viewWidth - drawX) / this.zoom));
      const visMinY = Math.max(range.minY, Math.floor(-drawY / this.zoom));
      const visMaxY = Math.min(range.maxY, Math.ceil((this.viewHeight - drawY) / this.zoom));
      const gridLeft = drawX + range.minX * this.zoom;
      const gridRight = drawX + range.maxX * this.zoom;
      const gridTop = drawY + range.minY * this.zoom;
      const gridBottom = drawY + range.maxY * this.zoom;

      ctx.beginPath();
      ctx.strokeStyle = "rgba(255, 255, 255, 0.09)";
      ctx.lineWidth = 1;

      for (let x = visMinX + 1; x < visMaxX; x++) {
        const gx = Math.round(drawX + x * this.zoom) + 0.5;
        ctx.moveTo(gx, gridTop);
        ctx.lineTo(gx, gridBottom);
      }
      for (let y = visMinY + 1; y < visMaxY; y++) {
        const gy = Math.round(drawY + y * this.zoom) + 0.5;
        ctx.moveTo(gridLeft, gy);
        ctx.lineTo(gridRight, gy);
      }
      ctx.stroke();
    }

    // 5. Document border (outer tiled perimeter + optional center tile boundary)
    if (this.tiledMode === "off") {
      ctx.strokeStyle = "#484854";
      ctx.lineWidth = 1;
      ctx.strokeRect(
        Math.round(drawX) - 0.5,
        Math.round(drawY) - 0.5,
        Math.round(drawW) + 1,
        Math.round(drawH) + 1
      );
    } else {
      const range = getTiledRangeBounds(
        docW,
        docH,
        this.tiledMode,
        this.tiledGridSize
      );
      const outerX = Math.round(drawX + range.minX * this.zoom);
      const outerY = Math.round(drawY + range.minY * this.zoom);
      const outerW = Math.round((range.maxX - range.minX) * this.zoom);
      const outerH = Math.round((range.maxY - range.minY) * this.zoom);
      ctx.strokeStyle = "#484854";
      ctx.lineWidth = 1;
      ctx.strokeRect(outerX - 0.5, outerY - 0.5, outerW + 1, outerH + 1);

      if (this.tiledShowBorder) {
        const bx = Math.round(drawX) - 0.5;
        const by = Math.round(drawY) - 0.5;
        const bw = Math.round(drawW) + 1;
        const bh = Math.round(drawH) + 1;
        ctx.save();
        ctx.lineWidth = 1.5;
        ctx.lineCap = "round";
        ctx.setLineDash([0.1, 5]);
        ctx.strokeStyle = "rgba(56, 189, 248, 0.45)";
        ctx.strokeRect(bx, by, bw, bh);
        ctx.restore();
      }
    }

    // 6. Active selection marching ants & interactive preview
    if (state.hasSelection && state.selectionBounds) {
      if (this.tiledMode === "off" || this.tiledOpacity === 0) {
        this.renderMarchingAnts(
          ctx,
          drawX,
          drawY,
          docW,
          docH,
          state.selectionMask,
          state.selectionBounds,
          undefined,
          state.selectionOverscan
        );
      } else {
        const txOn = isTiledX(this.tiledMode);
        const tyOn = isTiledY(this.tiledMode);
        const r = getTiledRadius(this.tiledGridSize);
        const minTx = txOn ? -r : 0;
        const maxTx = txOn ? r : 0;
        const minTy = tyOn ? -r : 0;
        const maxTy = tyOn ? r : 0;
        for (const t of getAllTileOffsets(this.tiledMode, this.tiledGridSize)) {
          this.renderMarchingAnts(
            ctx,
            drawX + t.tx * drawW,
            drawY + t.ty * drawH,
            docW,
            docH,
            state.selectionMask,
            state.selectionBounds,
            {
              wrapTop: tyOn && t.ty > minTy,
              wrapBot: tyOn && t.ty < maxTy,
              wrapLeft: txOn && t.tx > minTx,
              wrapRight: txOn && t.tx < maxTx,
            },
            t.tx === 0 && t.ty === 0 ? state.selectionOverscan : undefined
          );
        }
      }
    }
    if (this.selectionPreview) {
      this.renderSelectionPreview(
        ctx,
        drawX,
        drawY,
        docW,
        docH,
        this.selectionPreview
      );
    }

    // 6.5. Grid guideline & manual guide lines
    if (this.guidesVisible) {
      if (
        (state.rulers.gridGuideVisible ?? true) &&
        (state.rulers.gridGuideV ||
          state.rulers.gridGuideH ||
          state.rulers.gridGuideDiag)
      ) {
        this.renderGridGuidelines(
          ctx,
          drawX,
          drawY,
          drawW,
          drawH,
          docW,
          docH,
          state.rulers.gridGuideMode ?? "ortho",
          state.rulers.gridGuideV,
          state.rulers.gridGuideH,
          state.rulers.gridGuideDiag ?? null
        );
      }
      if (this.guides.length > 0 || this.guidePreview) {
        this.renderGuides(ctx, drawX, drawY, drawW, drawH);
      }
      if (state.rulers.goldenGuide?.enabled) {
        this.renderGoldenGuide(
          ctx,
          state.rulers.goldenGuide,
          drawX,
          drawY,
          docW,
          docH
        );
      }
    }

    // 6.6. Symmetry Tool overlay (independent of guides visibility)
    if (
      state.symmetry &&
      (state.symmetry.enabled || this.symmetryEditMode) &&
      state.symmetry.sources.length > 0
    ) {
      this.renderSymmetryOverlay(ctx, state, drawX, drawY, drawW, drawH);
    }

    // 6.65. Export Crop Zones overlay (all zones with showOnCanvas === true)
    this.renderExportCropZones(ctx, state, drawX, drawY);

    // 6.7. Vector Shapes / Pen live preview and handle overlay
    if (this.shapePreview) {
      this.renderShapeOverlay(ctx, state, drawX, drawY, drawW, drawH);
    } else if (!this.transformOverlay && !this.cropOverlay?.active) {
      this.renderSelectedShapeLayerOverlay(ctx, drawX, drawY);
    }

    // 7. Transform bounding box OR Crop frame OR live brush resize preview OR active pixel cursor
    if (this.transformOverlay) {
      this.renderTransformBox(ctx, drawX, drawY, this.transformOverlay);
    } else if (this.refTransformOverlay) {
      this.renderTransformBox(ctx, drawX, drawY, this.refTransformOverlay);
    } else if (this.cropOverlay?.active && this.cropOverlay.rect) {
      this.renderCropOverlay(ctx, drawX, drawY, this.cropOverlay.rect);
    } else if (this.moveOverlay) {
      this.renderMoveOverlay(ctx, drawX, drawY, this.moveOverlay);
    } else if (this.resizePreview) {
      if (this.activeTool === "airbrush") {
        this.renderAirbrushPreview(
          ctx,
          drawX,
          drawY,
          this.resizePreview.x,
          this.resizePreview.y,
          this.resizePreview.size,
          state.primaryColor,
          `${this.resizePreview.size}px`
        );
      } else {
        this.renderBrushOutline(
          ctx,
          drawX,
          drawY,
          this.resizePreview.x,
          this.resizePreview.y,
          this.resizePreview.size,
          this.resizePreview.shape,
          `${this.resizePreview.size}px`,
          this.activeTool === "eraser" ? "erase" : "color",
          state.primaryColor
        );
      }
    }

    const showEyedropperLoupe =
      !this.resizePreview &&
      !this.transformOverlay &&
      !this.refTransformOverlay &&
      !(this.cropOverlay?.active && this.cropOverlay.rect) &&
      !this.moveOverlay &&
      !this.isPanning &&
      !this.isSpaceDown &&
      !this.symmetryEditMode &&
      !this.goldenEditMode &&
      this.activeTool === "eyedropper" &&
      this.cursorInViewport;
    if (showEyedropperLoupe) {
      // Drawn after mirror restore so hex codes and labels stay upright
    } else if (
      !this.resizePreview &&
      !this.transformOverlay &&
      !this.refTransformOverlay &&
      !(this.cropOverlay?.active && this.cropOverlay.rect) &&
      !this.moveOverlay &&
      !this.isPanning &&
      !this.isSpaceDown &&
      !this.symmetryEditMode &&
      !this.goldenEditMode &&
      this.activeTool !== "hand" &&
      !this.isFolderBlockedForTool()
    ) {
      const showBrush =
        this.activeTool === "pencil" ||
        this.activeTool === "eraser" ||
        this.activeTool === "airbrush";
      if (
        (showBrush && this.cursorInViewport) ||
        (!showBrush && this.showActivePixelIndicator && this.cursorInside)
      ) {
        ctx.save();
        const range = getTiledRangeBounds(
          docW,
          docH,
          this.tiledMode,
          this.tiledGridSize
        );
        if (!this.drawOffCanvas || this.tiledMode !== "off") {
          const clipMinX =
            this.drawOffCanvas && !isTiledX(this.tiledMode)
              ? -1_000_000
              : drawX + range.minX * this.zoom;
          const clipMaxX =
            this.drawOffCanvas && !isTiledX(this.tiledMode)
              ? 1_000_000
              : drawX + range.maxX * this.zoom;
          const clipMinY =
            this.drawOffCanvas && !isTiledY(this.tiledMode)
              ? -1_000_000
              : drawY + range.minY * this.zoom;
          const clipMaxY =
            this.drawOffCanvas && !isTiledY(this.tiledMode)
              ? 1_000_000
              : drawY + range.maxY * this.zoom;
          ctx.beginPath();
          ctx.rect(
            clipMinX,
            clipMinY,
            clipMaxX - clipMinX,
            clipMaxY - clipMinY
          );
          ctx.clip();
        }
        const liveBrushSize = this.activePressureSize ?? this.brushSize;
        const size = showBrush ? liveBrushSize : 1;
        const shape = showBrush ? this.brushShape : "square";
        const previewMode =
          this.activeTool === "pencil"
            ? "color"
            : this.activeTool === "eraser"
              ? "erase"
              : "outline";

        const drawBrushStampAt = (bx: number, by: number) => {
          if (this.activeTool === "airbrush") {
            this.renderAirbrushPreview(
              ctx,
              drawX,
              drawY,
              bx,
              by,
              liveBrushSize,
              state.primaryColor,
              undefined,
              this.activePressureOpacity ?? undefined
            );
          } else {
            this.renderBrushOutline(
              ctx,
              drawX,
              drawY,
              bx,
              by,
              size,
              shape,
              undefined,
              previewMode,
              state.primaryColor
            );
          }
        };

        if (this.tiledMode === "off") {
          drawBrushStampAt(this.cursorPx, this.cursorPy);
        } else {
          const base = wrapTilePoint(
            this.cursorPx,
            this.cursorPy,
            docW,
            docH,
            this.tiledMode
          );
          const half = Math.floor((size - 1) / 2);
          const padRadius = getTiledRadius(this.tiledGridSize) + 1;
          const minTx = isTiledX(this.tiledMode) ? -padRadius : 0;
          const maxTx = isTiledX(this.tiledMode) ? padRadius : 0;
          const minTy = isTiledY(this.tiledMode) ? -padRadius : 0;
          const maxTy = isTiledY(this.tiledMode) ? padRadius : 0;
          for (let ty = minTy; ty <= maxTy; ty++) {
            const cy = base.y + ty * docH;
            if (cy - half + size <= range.minY || cy - half >= range.maxY) continue;
            for (let tx = minTx; tx <= maxTx; tx++) {
              const cx = base.x + tx * docW;
              if (cx - half + size <= range.minX || cx - half >= range.maxX) continue;
              drawBrushStampAt(cx, cy);
            }
          }
        }
        ctx.restore();
      }
    }

    // Restore from Flip View mirror before drawing screen-space overlays
    ctx.restore();

    if (
      !this.flipReferences &&
      state.references.length > 0 &&
      this.hub.registry.isLoaded("mod-refboard")
    ) {
      this.renderReferences(ctx, drawX, drawY, state.references);
    }

    if (showEyedropperLoupe) {
      this.renderEyedropperLoupe(ctx, docW, docH, state.primaryColor);
    }

    ctx.restore();
  }

  private buildCheckerPattern(): CanvasPattern | null {
    const tile = document.createElement("canvas");
    const size = 8;
    tile.width = size * 2;
    tile.height = size * 2;

    const tctx = tile.getContext("2d");
    if (!tctx) return null;

    tctx.fillStyle = "#2a2a30";
    tctx.fillRect(0, 0, size * 2, size * 2);
    tctx.fillStyle = "#34343c";
    tctx.fillRect(size, 0, size, size);
    tctx.fillRect(0, size, size, size);

    return this.ctx.createPattern(tile, "repeat");
  }

  private startAntTimer(): void {
    if (this.antTimerId !== null) return;
    this.antTimerId = window.setInterval(() => {
      this.antOffset = (this.antOffset + 1) % 8;
      this.scheduleRender();
    }, 100);
  }

  private stopAntTimer(): void {
    if (this.antTimerId !== null) {
      clearInterval(this.antTimerId);
      this.antTimerId = null;
    }
  }

  private findLayerWithOffset(
    nodes: DocumentNode[],
    targetId: string,
    overrides: Map<string, TimelineNodeOverride>,
    accDx: number,
    accDy: number
  ): { node: LayerNode; dx: number; dy: number } | null {
    for (const node of nodes) {
      const ov = overrides.get(node.id);
      const dx = accDx + (ov?.dx ?? 0);
      const dy = accDy + (ov?.dy ?? 0);
      if (node.kind === "folder") {
        const found = this.findLayerWithOffset(
          node.children,
          targetId,
          overrides,
          dx,
          dy
        );
        if (found) return found;
      } else if (node.id === targetId) {
        return { node, dx, dy };
      }
    }
    return null;
  }

  private extractLayerDominantRgb(
    pixels: Uint32Array,
    docW: number,
    minX: number,
    minY: number,
    bboxW: number,
    bboxH: number,
    dx: number,
    dy: number
  ): [number, number, number] {
    // Subsample strictly <= ~4096 pixels so lookup stays O(1) even on large canvases
    const area = bboxW * bboxH;
    const stride = Math.max(1, Math.floor(Math.sqrt(area / 4096)));
    const buckets = new Uint32Array(4096); // 4 bits per RGB channel (16^3)
    let bestIdx = -1;
    let bestWeight = 0;

    for (let y = 0; y < bboxH; y += stride) {
      const rowOff = (minY + y - dy) * docW + (minX - dx);
      for (let x = 0; x < bboxW; x += stride) {
        const p = pixels[rowOff + x];
        const a = (p >>> 24) & 0xff;
        if (a < 24) continue;
        const r = p & 0xff;
        const g = (p >>> 8) & 0xff;
        const b = (p >>> 16) & 0xff;

        const max = r > g ? (r > b ? r : b) : g > b ? g : b;
        const min = r < g ? (r < b ? r : b) : g < b ? g : b;
        const sat = max - min;

        // Slightly favor vivid hues over dark outlines so the glint feels styled
        let weight = a;
        if (max < 35) {
          weight = Math.max(1, weight >> 2);
        } else if (sat > 30) {
          weight = Math.round(weight * (1 + (sat / 255) * 2.5));
        }

        const idx = ((r >> 4) << 8) | ((g >> 4) << 4) | (b >> 4);
        const nextW = buckets[idx] + weight;
        buckets[idx] = nextW;
        if (nextW > bestWeight) {
          bestWeight = nextW;
          bestIdx = idx;
        }
      }
    }

    if (bestIdx < 0) {
      return [200, 232, 255];
    }

    let r = ((bestIdx >> 8) & 0xf) * 17;
    let g = ((bestIdx >> 4) & 0xf) * 17;
    let b = (bestIdx & 0xf) * 17;

    // Lift very dark dominant colors so the outline stays readable on dark canvases
    const maxCh = Math.max(r, g, b);
    if (maxCh < 160) {
      if (maxCh === 0) {
        r = 180;
        g = 180;
        b = 180;
      } else {
        const scale = 160 / maxCh;
        r = Math.min(255, Math.round(r * scale));
        g = Math.min(255, Math.round(g * scale));
        b = Math.min(255, Math.round(b * scale));
      }
    }

    return [r, g, b];
  }

  private triggerLayerPickFlash(
    nodeId: string,
    clickX: number,
    clickY: number
  ): void {
    this.stopLayerPickFlash();
    if (!this.hub.doc.hasActiveDocument()) return;

    const state = this.hub.doc.getState();
    const { width: docW, height: docH } = state;
    const overrides = evaluateTimelineOverrides(state.timeline);
    const match = this.findLayerWithOffset(state.nodes, nodeId, overrides, 0, 0);
    if (!match) return;

    const { node, dx, dy } = match;
    const startX = Math.max(0, dx);
    const endX = Math.min(docW, docW + dx);
    const startY = Math.max(0, dy);
    const endY = Math.min(docH, docH + dy);
    if (startX >= endX || startY >= endY) return;

    let minX = endX;
    let minY = endY;
    let maxX = -1;
    let maxY = -1;

    for (let ty = startY; ty < endY; ty++) {
      const rowOff = (ty - dy) * docW;
      for (let tx = startX; tx < endX; tx++) {
        const alpha = (node.pixels[rowOff + (tx - dx)] >>> 24) & 0xff;
        if (alpha > 0) {
          if (tx < minX) minX = tx;
          if (tx > maxX) maxX = tx;
          if (ty < minY) minY = ty;
          if (ty > maxY) maxY = ty;
        }
      }
    }
    if (maxX < minX || maxY < minY) return;

    const bboxW = maxX - minX + 1;
    const bboxH = maxY - minY + 1;

    // Sample dominant color strictly in O(1) time (<= ~4096 pixels)
    const dom = this.extractLayerDominantRgb(
      node.pixels,
      docW,
      minX,
      minY,
      bboxW,
      bboxH,
      dx,
      dy
    );
    const lift = (amt: number): [number, number, number] => [
      Math.round(dom[0] + (255 - dom[0]) * amt),
      Math.round(dom[1] + (255 - dom[1]) * amt),
      Math.round(dom[2] + (255 - dom[2]) * amt),
    ];

    // Single-pass padded mask: 1 real canvas-pixel outer contour (alpha 255)
    // and whisper-light interior pixels (~24% of pixel alpha) baked together.
    const maskW = bboxW + 2;
    const maskH = bboxH + 2;
    const maskCanvas = document.createElement("canvas");
    maskCanvas.width = maskW;
    maskCanvas.height = maskH;
    const mctx = maskCanvas.getContext("2d");
    if (!mctx) return;

    const img = mctx.createImageData(maskW, maskH);
    const out32 = new Uint32Array(img.data.buffer);
    const BORDER_PIXEL = 0xffffffff;

    for (let y = 0; y < bboxH; y++) {
      const srcRowOff = (minY + y - dy) * docW + (minX - dx);
      const dstRowOff = (y + 1) * maskW + 1;
      for (let x = 0; x < bboxW; x++) {
        const alpha = (node.pixels[srcRowOff + x] >>> 24) & 0xff;
        if (alpha > 0) {
          const dst = dstRowOff + x;
          const innerAlpha = Math.max(1, Math.round(alpha * 0.24));
          out32[dst] = ((innerAlpha << 24) | 0x00ffffff) >>> 0;
          if (out32[dst - 1] === 0) out32[dst - 1] = BORDER_PIXEL;
          if (out32[dst + 1] === 0) out32[dst + 1] = BORDER_PIXEL;
          if (out32[dst - maskW] === 0) out32[dst - maskW] = BORDER_PIXEL;
          if (out32[dst + maskW] === 0) out32[dst + maskW] = BORDER_PIXEL;
        }
      }
    }
    mctx.putImageData(img, 0, 0);

    let originX = clickX;
    let originY = clickY;
    if (this.tiledMode !== "off") {
      const wrapped = wrapTilePoint(
        Math.floor(clickX),
        Math.floor(clickY),
        docW,
        docH,
        this.tiledMode
      );
      originX = wrapped.x + 0.5;
      originY = wrapped.y + 0.5;
    }

    this.layerPickFlash = {
      maskCanvas,
      bboxX: minX - 1,
      bboxY: minY - 1,
      bboxW: maskW,
      bboxH: maskH,
      originX,
      originY,
      baseRgb: lift(0.32),
      edgeRgb: lift(0.54),
      coreRgb: lift(0.84),
      progress: 0,
    };

    const durationMs = 480;
    const start = performance.now();
    const step = (now: number) => {
      const t = (now - start) / durationMs;
      if (t >= 1 || !this.layerPickFlash) {
        this.stopLayerPickFlash();
        this.scheduleRender();
        return;
      }
      this.layerPickFlash.progress = t;
      this.scheduleRender();
      this.layerPickFlashRafId = requestAnimationFrame(step);
    };
    this.scheduleRender();
    this.layerPickFlashRafId = requestAnimationFrame(step);
  }

  private stopLayerPickFlash(): void {
    if (this.layerPickFlashRafId !== 0) {
      cancelAnimationFrame(this.layerPickFlashRafId);
      this.layerPickFlashRafId = 0;
    }
    this.layerPickFlash = null;
    this.layerPickScratchCanvas = null;
  }

  private renderLayerPickFlash(
    ctx: CanvasRenderingContext2D,
    drawX: number,
    drawY: number,
    drawW: number,
    drawH: number,
    surroundingTiles: ReadonlyArray<{ tx: number; ty: number }>,
    tileAlpha: number
  ): void {
    const flash = this.layerPickFlash;
    if (!flash) return;

    const t = flash.progress;
    // Quick soft attack with silky smooth ease-out fade
    const attack = Math.min(1, t / 0.16);
    const release = 1 - Math.max(0, (t - 0.16) / 0.84);
    const env = attack * (release * release * (3 - 2 * release));
    if (env <= 0.002) return;

    // Smooth radial bloom expanding outward from the click point
    const expand = 1 - Math.pow(1 - t, 2.4);

    // Alpha is applied on top of maskCanvas (contour = 1.0, interior = 0.24)
    const baseA = 0.24 * env;
    const edgeA = 0.36 * env;
    const coreA = 0.66 * env;
    const [br, bg, bb] = flash.baseRgb;
    const [er, eg, eb] = flash.edgeRgb;
    const [cr, cg, cb] = flash.coreRgb;

    const drawOne = (ox: number, oy: number, tileOpacity: number) => {
      const sx = ox + flash.bboxX * this.zoom;
      const sy = oy + flash.bboxY * this.zoom;
      const sw = flash.bboxW * this.zoom;
      const sh = flash.bboxH * this.zoom;

      const vx = Math.max(0, Math.floor(sx));
      const vy = Math.max(0, Math.floor(sy));
      const vx2 = Math.min(this.viewWidth, Math.ceil(sx + sw));
      const vy2 = Math.min(this.viewHeight, Math.ceil(sy + sh));
      const vw = vx2 - vx;
      const vh = vy2 - vy;
      if (vw <= 0 || vh <= 0) return;

      const needW = Math.max(1, Math.ceil(vw * this.dpr));
      const needH = Math.max(1, Math.ceil(vh * this.dpr));
      if (!this.layerPickScratchCanvas) {
        this.layerPickScratchCanvas = document.createElement("canvas");
      }
      const scratch = this.layerPickScratchCanvas;
      if (scratch.width < needW) scratch.width = needW;
      if (scratch.height < needH) scratch.height = needH;
      const sctx = scratch.getContext("2d");
      if (!sctx) return;

      sctx.save();
      sctx.setTransform(1, 0, 0, 1, 0, 0);
      sctx.globalCompositeOperation = "source-over";
      sctx.globalAlpha = 1;
      sctx.clearRect(0, 0, needW, needH);
      sctx.setTransform(this.dpr, 0, 0, this.dpr, 0, 0);
      sctx.imageSmoothingEnabled = false;
      sctx.drawImage(flash.maskCanvas, sx - vx, sy - vy, sw, sh);

      // Single-pass source-in shades both the 1-canvas-px outer contour and faint interior
      // with a soft radial bloom expanding from the exact click position
      sctx.globalCompositeOperation = "source-in";
      const cx = sx + (flash.originX - flash.bboxX) * this.zoom;
      const cy = sy + (flash.originY - flash.bboxY) * this.zoom;
      const dxMax = Math.max(Math.abs(cx - sx), Math.abs(sx + sw - cx));
      const dyMax = Math.max(Math.abs(cy - sy), Math.abs(sy + sh - cy));
      const maxR = Math.max(18, Math.hypot(dxMax, dyMax));
      const crestR = expand * maxR * 1.15;
      const outerR = Math.max(20, crestR + Math.max(22, maxR * 0.42));

      const peakPos = Math.max(0.05, Math.min(0.85, crestR / outerR));
      const innerPos = Math.max(0, peakPos - 0.34);
      const outerPos = Math.min(1, peakPos + 0.32);

      const lcx = cx - vx;
      const lcy = cy - vy;
      const grad = sctx.createRadialGradient(lcx, lcy, 0, lcx, lcy, outerR);
      grad.addColorStop(0, `rgba(${br}, ${bg}, ${bb}, ${baseA.toFixed(4)})`);
      if (innerPos > 0.001) {
        grad.addColorStop(innerPos, `rgba(${br}, ${bg}, ${bb}, ${baseA.toFixed(4)})`);
      }
      grad.addColorStop(peakPos, `rgba(${cr}, ${cg}, ${cb}, ${coreA.toFixed(4)})`);
      if (outerPos < 0.999) {
        grad.addColorStop(outerPos, `rgba(${er}, ${eg}, ${eb}, ${edgeA.toFixed(4)})`);
      }
      grad.addColorStop(1, `rgba(${br}, ${bg}, ${bb}, ${baseA.toFixed(4)})`);
      sctx.fillStyle = grad;
      sctx.fillRect(0, 0, vw, vh);
      sctx.restore();

      ctx.save();
      ctx.globalAlpha = tileOpacity;
      ctx.imageSmoothingEnabled = false;
      ctx.drawImage(
        scratch,
        0,
        0,
        needW,
        needH,
        vx,
        vy,
        needW / this.dpr,
        needH / this.dpr
      );
      ctx.restore();
    };

    drawOne(drawX, drawY, 1);
    if (surroundingTiles.length > 0 && tileAlpha > 0) {
      for (const tile of surroundingTiles) {
        drawOne(drawX + tile.tx * drawW, drawY + tile.ty * drawH, tileAlpha);
      }
    }
  }

  private getGoldenHandleCursor(handle: GoldenGuideHandle | null): string {
    if (this.goldenDrag?.handle === "move" && this.goldenDrag.axisLock) {
      switch (this.goldenDrag.axisLock) {
        case "h":
          return CURSOR_EW_RESIZE;
        case "v":
          return CURSOR_NS_RESIZE;
        case "nwse":
          return CURSOR_NWSE_RESIZE;
        case "nesw":
          return CURSOR_NESW_RESIZE;
      }
    }
    switch (handle) {
      case "nw":
      case "se":
        return CURSOR_NWSE_RESIZE;
      case "ne":
      case "sw":
        return CURSOR_NESW_RESIZE;
      case "n":
      case "s":
        return CURSOR_NS_RESIZE;
      case "e":
      case "w":
        return CURSOR_EW_RESIZE;
      case "move":
        return CURSOR_MOVE;
      default:
        return CURSOR_NOT_ALLOWED;
    }
  }

  private updateGoldenHoverHandle(clientX: number, clientY: number): void {
    if (
      !this.goldenEditMode ||
      !this.goldenSettings.enabled ||
      !this.guidesVisible ||
      this.goldenDrag !== null ||
      !this.hub.doc.hasActiveDocument()
    ) {
      if (this.goldenHoverHandle !== null) {
        this.goldenHoverHandle = null;
        this.updateCursorStyle();
      }
      return;
    }
    const rect = this.canvas.getBoundingClientRect();
    const mx = clientX - rect.left;
    const my = clientY - rect.top;
    const doc = this.hub.doc.getState();
    const gRect = resolveGoldenGuideRect(
      this.goldenSettings,
      doc.width,
      doc.height
    );
    const strict = isStrictGoldenAspect(this.goldenSettings.mode);
    const next = hitTestGoldenGuide(
      mx,
      my,
      gRect,
      Math.round(this.panX),
      Math.round(this.panY),
      this.zoom,
      strict
    );
    if (next !== this.goldenHoverHandle) {
      this.goldenHoverHandle = next;
      this.updateCursorStyle();
    }
  }

  private renderGoldenGuide(
    ctx: CanvasRenderingContext2D,
    settings: GoldenGuideSettings,
    drawX: number,
    drawY: number,
    docW: number,
    docH: number
  ): void {
    const geom = buildGoldenGuideGeometry(settings, docW, docH);
    const { rect, lines, arcs, focusPoints } = geom;
    const x0 = drawX + rect.x * this.zoom;
    const y0 = drawY + rect.y * this.zoom;
    const w = rect.w * this.zoom;
    const h = rect.h * this.zoom;
    const x1 = x0 + w;
    const y1 = y0 + h;

    const alpha = Math.max(0.1, Math.min(1, settings.opacity / 100));

    ctx.save();
    ctx.lineWidth = 1;
    ctx.setLineDash([]);
    ctx.lineCap = "round";
    ctx.lineJoin = "round";

    // Outer frame (slightly softer than primary spiral/grid lines unless editing)
    ctx.globalAlpha = this.goldenEditMode ? Math.min(1, alpha + 0.15) : alpha * 0.6;
    ctx.strokeStyle = GOLDEN_GUIDE_COLOR_BASE;
    ctx.strokeRect(
      Math.round(x0) + 0.5,
      Math.round(y0) + 0.5,
      Math.max(0, Math.round(x1) - Math.round(x0)),
      Math.max(0, Math.round(y1) - Math.round(y0))
    );

    // Subtle secondary dark backing improves contrast on light sprites without heavy blurs
    ctx.globalAlpha = alpha * 0.28;
    ctx.strokeStyle = "#18181b";
    ctx.beginPath();
    for (const seg of lines) {
      ctx.moveTo(drawX + seg.x0 * this.zoom, drawY + seg.y0 * this.zoom);
      ctx.lineTo(drawX + seg.x1 * this.zoom, drawY + seg.y1 * this.zoom);
    }
    for (const arc of arcs) {
      ctx.moveTo(
        drawX + (arc.cx + Math.cos(arc.startAngle) * arc.radius) * this.zoom,
        drawY + (arc.cy + Math.sin(arc.startAngle) * arc.radius) * this.zoom
      );
      ctx.arc(
        drawX + arc.cx * this.zoom,
        drawY + arc.cy * this.zoom,
        arc.radius * this.zoom,
        arc.startAngle,
        arc.endAngle,
        arc.anticlockwise
      );
    }
    ctx.lineWidth = 2.5;
    ctx.stroke();

    // Primary gold lines and circular quarter-arcs
    ctx.globalAlpha = alpha;
    ctx.strokeStyle = GOLDEN_GUIDE_COLOR_BASE;
    ctx.lineWidth = 1;
    ctx.stroke();

    // Focus markers (spiral eye / intersections / triangle feet)
    if (settings.showFocus && focusPoints.length > 0) {
      ctx.lineWidth = 1;
      for (const pt of focusPoints) {
        const fx = drawX + pt.x * this.zoom;
        const fy = drawY + pt.y * this.zoom;
        ctx.beginPath();
        ctx.arc(fx, fy, 3, 0, Math.PI * 2);
        ctx.fillStyle = GOLDEN_GUIDE_COLOR_BASE;
        ctx.fill();
        ctx.strokeStyle = "rgba(24, 24, 27, 0.7)";
        ctx.stroke();
      }
    }

    // Interactive handles shown only when Edit Frame mode is unlocked
    if (this.goldenEditMode) {
      const strict = isStrictGoldenAspect(settings.mode);
      const handles = getGoldenGuideHandles(rect, drawX, drawY, this.zoom, strict);
      ctx.globalAlpha = 1;
      const r = GOLDEN_GUIDE_HANDLE_RADIUS;
      for (const hHandle of handles) {
        const isHot = this.goldenHoverHandle === hHandle.id;
        const hx = Math.round(hHandle.x) - r;
        const hy = Math.round(hHandle.y) - r;
        ctx.fillStyle = isHot ? GOLDEN_GUIDE_COLOR_GLINT : "#F2D272";
        ctx.strokeStyle = "#18181b";
        ctx.lineWidth = 1.5;
        ctx.fillRect(hx, hy, r * 2, r * 2);
        ctx.strokeRect(hx, hy, r * 2, r * 2);
      }
    }

    ctx.restore();
  }

  private renderMarchingAnts(
    ctx: CanvasRenderingContext2D,
    drawX: number,
    drawY: number,
    docW: number,
    docH: number,
    mask: Uint8Array,
    bounds: { x: number; y: number; w: number; h: number },
    tileWrap?: {
      wrapTop: boolean;
      wrapBot: boolean;
      wrapLeft: boolean;
      wrapRight: boolean;
    },
    overscan?: SelectionOverscan
  ): void {
    ctx.save();
    ctx.beginPath();

    const xEnd = bounds.x + bounds.w;
    const yEnd = bounds.y + bounds.h;
    const z = this.zoom;
    const wrapTop = tileWrap?.wrapTop ?? false;
    const wrapBot = tileWrap?.wrapBot ?? false;
    const wrapLeft = tileWrap?.wrapLeft ?? false;
    const wrapRight = tileWrap?.wrapRight ?? false;

    const isSelectedAt = (x: number, y: number): boolean =>
      isSelectionPixelSet(mask, overscan, docW, docH, x, y);

    // Merge horizontal boundary segments per row so line dashes stay uniform at any zoom
    for (let y = bounds.y; y < yEnd; y++) {
      const py0 = Math.round(drawY + y * z) + 0.5;
      const py1 = Math.round(drawY + (y + 1) * z) + 0.5;

      let topStart = -1;
      let botStart = -1;
      for (let x = bounds.x; x <= xEnd; x++) {
        const selected = x < xEnd && isSelectedAt(x, y);
        const topNeighborSelected =
          selected &&
          (y === 0 && wrapTop && x >= 0 && x < docW
            ? mask[(docH - 1) * docW + x] !== 0
            : isSelectedAt(x, y - 1));
        const botNeighborSelected =
          selected &&
          (y === docH - 1 && wrapBot && x >= 0 && x < docW
            ? mask[x] !== 0
            : isSelectedAt(x, y + 1));
        const hasTop = selected && !topNeighborSelected;
        const hasBot = selected && !botNeighborSelected;

        if (hasTop && topStart === -1) topStart = x;
        else if (!hasTop && topStart !== -1) {
          ctx.moveTo(Math.round(drawX + topStart * z) + 0.5, py0);
          ctx.lineTo(Math.round(drawX + x * z) + 0.5, py0);
          topStart = -1;
        }

        if (hasBot && botStart === -1) botStart = x;
        else if (!hasBot && botStart !== -1) {
          ctx.moveTo(Math.round(drawX + botStart * z) + 0.5, py1);
          ctx.lineTo(Math.round(drawX + x * z) + 0.5, py1);
          botStart = -1;
        }
      }
    }

    // Merge vertical boundary segments per column so line dashes stay uniform at any zoom
    for (let x = bounds.x; x < xEnd; x++) {
      const px0 = Math.round(drawX + x * z) + 0.5;
      const px1 = Math.round(drawX + (x + 1) * z) + 0.5;

      let leftStart = -1;
      let rightStart = -1;
      for (let y = bounds.y; y <= yEnd; y++) {
        const selected = y < yEnd && isSelectedAt(x, y);
        const leftNeighborSelected =
          selected &&
          (x === 0 && wrapLeft && y >= 0 && y < docH
            ? mask[y * docW + docW - 1] !== 0
            : isSelectedAt(x - 1, y));
        const rightNeighborSelected =
          selected &&
          (x === docW - 1 && wrapRight && y >= 0 && y < docH
            ? mask[y * docW] !== 0
            : isSelectedAt(x + 1, y));
        const hasLeft = selected && !leftNeighborSelected;
        const hasRight = selected && !rightNeighborSelected;

        if (hasLeft && leftStart === -1) leftStart = y;
        else if (!hasLeft && leftStart !== -1) {
          ctx.moveTo(px0, Math.round(drawY + leftStart * z) + 0.5);
          ctx.lineTo(px0, Math.round(drawY + y * z) + 0.5);
          leftStart = -1;
        }

        if (hasRight && rightStart === -1) rightStart = y;
        else if (!hasRight && rightStart !== -1) {
          ctx.moveTo(px1, Math.round(drawY + rightStart * z) + 0.5);
          ctx.lineTo(px1, Math.round(drawY + y * z) + 0.5);
          rightStart = -1;
        }
      }
    }

    ctx.lineWidth = 1;
    ctx.setLineDash([4, 4]);
    ctx.lineDashOffset = -this.antOffset;
    ctx.strokeStyle = "#ffffff";
    ctx.stroke();
    ctx.restore();
  }

  private renderSelectionPreview(
    ctx: CanvasRenderingContext2D,
    drawX: number,
    drawY: number,
    _docW: number,
    _docH: number,
    preview: NonNullable<SelectionPreview>
  ): void {
    ctx.save();
    ctx.lineWidth = 1;
    ctx.setLineDash([4, 4]);
    ctx.lineDashOffset = -this.antOffset;
    ctx.strokeStyle = "#ffffff";

    if (preview.kind === "rect") {
      const { x, y, w, h } = preview.rect;
      const sx = Math.round(drawX + x * this.zoom) + 0.5;
      const sy = Math.round(drawY + y * this.zoom) + 0.5;
      const sw = Math.round(w * this.zoom);
      const sh = Math.round(h * this.zoom);
      ctx.strokeRect(sx, sy, sw, sh);
    } else if (preview.points.length > 1) {
      const z = this.zoom;
      ctx.beginPath();
      let curX = Math.round(preview.points[0].x);
      let curY = Math.round(preview.points[0].y);
      ctx.moveTo(
        Math.round(drawX + curX * z) + 0.5,
        Math.round(drawY + curY * z) + 0.5
      );

      for (let i = 1; i < preview.points.length; i++) {
        const tx = Math.round(preview.points[i].x);
        const ty = Math.round(preview.points[i].y);
        let dx = Math.abs(tx - curX);
        let dy = Math.abs(ty - curY);
        const sx = curX < tx ? 1 : -1;
        const sy = curY < ty ? 1 : -1;
        let err = dx - dy;

        while (curX !== tx || curY !== ty) {
          const e2 = 2 * err;
          if (e2 > -dy) {
            err -= dy;
            curX += sx;
            ctx.lineTo(
              Math.round(drawX + curX * z) + 0.5,
              Math.round(drawY + curY * z) + 0.5
            );
          }
          if (e2 < dx) {
            err += dx;
            curY += sy;
            ctx.lineTo(
              Math.round(drawX + curX * z) + 0.5,
              Math.round(drawY + curY * z) + 0.5
            );
          }
        }
      }
      ctx.stroke();
    }

    ctx.restore();
  }

  private renderBrushOutline(
    ctx: CanvasRenderingContext2D,
    drawX: number,
    drawY: number,
    cx: number,
    cy: number,
    size: number,
    shape: BrushShape,
    label?: string,
    mode: "outline" | "color" | "erase" = "outline",
    fillColor?: number
  ): void {
    const s = Math.max(1, size);
    const half = Math.floor((s - 1) / 2);
    const xBase = cx - half;
    const yBase = cy - half;
    const z = this.zoom;

    ctx.save();
    ctx.beginPath();

    if (mode !== "outline") {
      if (shape === "square" || s <= 2) {
        const px0 = Math.round(drawX + xBase * z);
        const py0 = Math.round(drawY + yBase * z);
        const px1 = Math.round(drawX + (xBase + s) * z);
        const py1 = Math.round(drawY + (yBase + s) * z);
        ctx.rect(px0, py0, Math.max(1, px1 - px0), Math.max(1, py1 - py0));
      } else {
        const mask = getBrushMask(s, shape);
        for (let y = 0; y < s; y++) {
          const rowOffset = y * s;
          const py0 = Math.round(drawY + (yBase + y) * z);
          const py1 = Math.round(drawY + (yBase + y + 1) * z);
          let x = 0;
          while (x < s) {
            if (mask[rowOffset + x] === 0) {
              x++;
              continue;
            }
            const xStart = x;
            while (x + 1 < s && mask[rowOffset + x + 1] !== 0) {
              x++;
            }
            const px0 = Math.round(drawX + (xBase + xStart) * z);
            const px1 = Math.round(drawX + (xBase + x + 1) * z);
            ctx.rect(px0, py0, px1 - px0, py1 - py0);
            x++;
          }
        }
      }

      if (mode === "color" && fillColor !== undefined) {
        const [r, g, b, a] = unpackRgba(fillColor);
        const effAlpha = (a / 255) * (this.brushOpacity / 100);
        ctx.fillStyle = `rgba(${r}, ${g}, ${b}, ${effAlpha})`;
        ctx.fill();
      } else {
        this.fillErasePreview(ctx, drawX, drawY);
      }
    }

    if (mode === "outline" || mode === "erase") {
      ctx.beginPath();
      if (shape === "square" || s <= 2) {
        const px = Math.round(drawX + xBase * z) + 0.5;
        const py = Math.round(drawY + yBase * z) + 0.5;
        const pw = Math.round(s * z) - 1;
        ctx.rect(px, py, Math.max(1, pw), Math.max(1, pw));
      } else {
        const mask = getBrushMask(s, shape);
        for (let y = 0; y < s; y++) {
          const rowOffset = y * s;
          const py0 = Math.round(drawY + (yBase + y) * z) + 0.5;
          const py1 = Math.round(drawY + (yBase + y + 1) * z) + 0.5;
          for (let x = 0; x < s; x++) {
            const idx = rowOffset + x;
            if (mask[idx] === 0) continue;

            const px0 = Math.round(drawX + (xBase + x) * z) + 0.5;
            const px1 = Math.round(drawX + (xBase + x + 1) * z) + 0.5;

            if (x === 0 || mask[idx - 1] === 0) {
              ctx.moveTo(px0, py0);
              ctx.lineTo(px0, py1);
            }
            if (x === s - 1 || mask[idx + 1] === 0) {
              ctx.moveTo(px1, py0);
              ctx.lineTo(px1, py1);
            }
            if (y === 0 || mask[idx - s] === 0) {
              ctx.moveTo(px0, py0);
              ctx.lineTo(px1, py0);
            }
            if (y === s - 1 || mask[idx + s] === 0) {
              ctx.moveTo(px0, py1);
              ctx.lineTo(px1, py1);
            }
          }
        }
      }

      ctx.lineWidth = 1;
      ctx.strokeStyle = "rgba(0, 0, 0, 0.55)";
      ctx.stroke();
      ctx.strokeStyle = "rgba(255, 255, 255, 0.9)";
      ctx.stroke();
    }

    if (label) {
      this.drawBrushLabel(ctx, drawX, drawY, xBase, yBase, s, label);
    }

    ctx.restore();
  }

  private drawBrushLabel(
    ctx: CanvasRenderingContext2D,
    drawX: number,
    drawY: number,
    xBase: number,
    yBase: number,
    s: number,
    label: string
  ): void {
    const z = this.zoom;
    const labelX = Math.round(drawX + (xBase + s) * z) + 8;
    const labelY = Math.round(drawY + (yBase + s * 0.5) * z);
    ctx.font = "600 11px -apple-system, BlinkMacSystemFont, sans-serif";
    const metrics = ctx.measureText(label);
    const padX = 5;
    const boxW = metrics.width + padX * 2;
    const boxH = 18;
    ctx.fillStyle = "rgba(22, 22, 26, 0.9)";
    ctx.fillRect(labelX, labelY - boxH / 2, boxW, boxH);
    ctx.strokeStyle = "#4f8ff7";
    ctx.strokeRect(labelX + 0.5, labelY - boxH / 2 + 0.5, boxW - 1, boxH - 1);
    ctx.fillStyle = "#ffffff";
    ctx.textBaseline = "middle";
    ctx.fillText(label, labelX + padX, labelY);
  }

  private renderAirbrushPreview(
    ctx: CanvasRenderingContext2D,
    drawX: number,
    drawY: number,
    cx: number,
    cy: number,
    size: number,
    primaryColor: number,
    label?: string,
    opacityOverride?: number
  ): void {
    const s = Math.max(1, Math.round(size));
    const half = Math.floor((s - 1) / 2);
    const xBase = cx - half;
    const yBase = cy - half;
    const z = this.zoom;

    const { shape, softness, angle, opacity } = this.airbrushParams;
    const mask = getAirbrushMask(s, shape, softness, angle);
    const [r, g, b, pa] = unpackRgba(primaryColor);
    const effectiveOpacity = opacityOverride ?? opacity;
    const opacityScale = (effectiveOpacity / 100) * (pa / 255);

    if (this.airbrushPreviewCanvas.width !== s || this.airbrushPreviewCanvas.height !== s) {
      this.airbrushPreviewCanvas.width = s;
      this.airbrushPreviewCanvas.height = s;
    }

    const img = this.airbrushPreviewCtx.createImageData(s, s);
    const data = img.data;
    for (let i = 0; i < s * s; i++) {
      const m = mask[i];
      if (m === 0) continue;
      const off = i * 4;
      data[off] = r;
      data[off + 1] = g;
      data[off + 2] = b;
      data[off + 3] = Math.round(m * opacityScale);
    }
    this.airbrushPreviewCtx.putImageData(img, 0, 0);

    const px0 = Math.round(drawX + xBase * z);
    const py0 = Math.round(drawY + yBase * z);
    const px1 = Math.round(drawX + (xBase + s) * z);
    const py1 = Math.round(drawY + (yBase + s) * z);

    ctx.save();
    ctx.imageSmoothingEnabled = false;
    ctx.drawImage(
      this.airbrushPreviewCanvas,
      px0,
      py0,
      Math.max(1, px1 - px0),
      Math.max(1, py1 - py0)
    );
    if (label) {
      this.drawBrushLabel(ctx, drawX, drawY, xBase, yBase, s, label);
    }
    ctx.restore();
  }

  private renderToolPixelPreview(
    ctx: CanvasRenderingContext2D,
    drawX: number,
    drawY: number,
    docW: number,
    docH: number,
    hasSelection: boolean,
    selectionMask: Uint8Array,
    preview: ToolPixelPreview
  ): void {
    const s = preview.size;
    const half = Math.floor((s - 1) / 2);
    const mask = getBrushMask(s, preview.shape);
    const uniquePixels = new Set<number>();
    const STRIDE = 65536;
    const OFFSET = 32768;

    const txMode = this.tiledMode;
    const txOn = isTiledX(txMode);
    const tyOn = isTiledY(txMode);

    for (let i = 0; i < preview.points.length; i++) {
      const pt = preview.points[i];
      const xBase = pt.x - half;
      const yBase = pt.y - half;
      const x0 = this.drawOffCanvas || txOn ? xBase : Math.max(0, xBase);
      const y0 = this.drawOffCanvas || tyOn ? yBase : Math.max(0, yBase);
      const x1 =
        this.drawOffCanvas || txOn
          ? xBase + s - 1
          : Math.min(docW - 1, xBase + s - 1);
      const y1 =
        this.drawOffCanvas || tyOn
          ? yBase + s - 1
          : Math.min(docH - 1, yBase + s - 1);

      for (let y = y0; y <= y1; y++) {
        const maskRow = (y - yBase) * s;
        for (let x = x0; x <= x1; x++) {
          if (mask[maskRow + (x - xBase)] === 0) continue;
          const wrapped =
            txMode !== "off"
              ? wrapTilePoint(x, y, docW, docH, txMode)
              : { x, y };
          const wx = wrapped.x;
          const wy = wrapped.y;
          if (hasSelection) {
            if (wx < 0 || wy < 0 || wx >= docW || wy >= docH) continue;
            if (selectionMask[wy * docW + wx] === 0) continue;
          }
          uniquePixels.add((wy + OFFSET) * STRIDE + (wx + OFFSET));
        }
      }
    }

    if (uniquePixels.size === 0) return;

    // Sort pixel keys to merge contiguous horizontal spans into a single path,
    // eliminating subpixel seams and alpha overlap between individual pixel rects.
    const sorted = Array.from(uniquePixels);
    sorted.sort((a, b) => a - b);

    ctx.save();
    const z = this.zoom;
    ctx.beginPath();

    const tileOffsets =
      txMode !== "off"
        ? getAllTileOffsets(txMode, this.tiledGridSize)
        : [{ tx: 0, ty: 0 }];

    for (const tile of tileOffsets) {
      const tileOffX = tile.tx * docW;
      const tileOffY = tile.ty * docH;
      let i = 0;
      while (i < sorted.length) {
        const startKey = sorted[i];
        const y = Math.floor(startKey / STRIDE) - OFFSET;
        const xStart = (startKey % STRIDE) - OFFSET;
        let xEnd = xStart;

        const rowBase = (y + OFFSET) * STRIDE + OFFSET;
        while (i + 1 < sorted.length && sorted[i + 1] === rowBase + xEnd + 1) {
          i++;
          xEnd++;
        }

        const px0 = Math.round(drawX + (xStart + tileOffX) * z);
        const px1 = Math.round(drawX + (xEnd + 1 + tileOffX) * z);
        const py0 = Math.round(drawY + (y + tileOffY) * z);
        const py1 = Math.round(drawY + (y + 1 + tileOffY) * z);
        ctx.rect(px0, py0, px1 - px0, py1 - py0);
        i++;
      }
    }

    if (preview.kind === "draw") {
      const [r, g, b, a] = unpackRgba(preview.color);
      ctx.fillStyle = `rgba(${r}, ${g}, ${b}, ${a / 255})`;
      ctx.fill();
    } else {
      this.fillErasePreview(ctx, drawX, drawY);
    }

    ctx.restore();
  }

  private getEraseTargetLayerIds(state: DocumentState): string[] {
    const overrides = evaluateTimelineOverrides(state.timeline);
    const selectedIds = this.hub.doc.getSelectedNodeIds();
    const selectedLayers: LayerNode[] = [];
    const selectedFolders: FolderNode[] = [];
    for (const id of selectedIds) {
      const node = this.hub.doc.findNode(id);
      if (!node) continue;
      if (node.kind === "folder") {
        selectedFolders.push(node);
      } else {
        selectedLayers.push(node);
      }
    }

    if (selectedFolders.length > 0 && selectedLayers.length === 0) {
      if (selectedFolders.length === 1 && selectedFolders[0].isAnimated) {
        const active = this.hub.doc.getActiveNode();
        if (
          active &&
          active.kind === "layer" &&
          this.hub.doc.isLayerInAnimatedFolder(active, selectedFolders[0]) &&
          this.hub.doc.isLayerDrawableAtFrame(active, overrides)
        ) {
          return [active.id];
        }
      }
      return [];
    }
    if (selectedLayers.length > 1) {
      return selectedLayers
        .filter((l) => this.hub.doc.isLayerDrawableAtFrame(l, overrides))
        .map((l) => l.id);
    }
    if (selectedLayers.length === 1) {
      if (this.hub.doc.isLayerDrawableAtFrame(selectedLayers[0], overrides)) {
        return [selectedLayers[0].id];
      }
    }
    const active = this.hub.doc.getActiveNode();
    if (
      active &&
      active.kind === "layer" &&
      this.hub.doc.isLayerDrawableAtFrame(active, overrides)
    ) {
      return [active.id];
    }
    return [];
  }

  private getEraseBgCanvas(state: DocumentState): HTMLCanvasElement {
    const targetIds = this.getEraseTargetLayerIds(state);
    const key = `${state.width}x${state.height}:${targetIds.join(",")}`;
    if (this.needsEraseBgComposite || this.eraseBgCacheKey !== key) {
      if (
        this.eraseBgCanvas.width !== state.width ||
        this.eraseBgCanvas.height !== state.height ||
        !this.eraseBgImageData ||
        !this.eraseBgBuffer
      ) {
        this.eraseBgCanvas.width = state.width;
        this.eraseBgCanvas.height = state.height;
        this.eraseBgImageData = this.eraseBgCtx.createImageData(
          state.width,
          state.height
        );
        this.eraseBgBuffer = new Uint32Array(this.eraseBgImageData.data.buffer);
      }

      const overrides = evaluateTimelineOverrides(state.timeline);
      for (const id of targetIds) {
        const prev = overrides.get(id);
        overrides.set(id, {
          dx: prev?.dx ?? 0,
          dy: prev?.dy ?? 0,
          opacityOverride: prev?.opacityOverride,
          hiddenByTimeline: true,
        });
      }

      this.eraseBgBuffer.fill(0);
      compositeNodeTree(
        state.nodes,
        this.eraseBgBuffer,
        state.width,
        state.height,
        1,
        overrides
      );
      this.eraseBgCtx.putImageData(this.eraseBgImageData, 0, 0);
      this.needsEraseBgComposite = false;
      this.eraseBgCacheKey = key;
    }
    return this.eraseBgCanvas;
  }

  private fillErasePreview(
    ctx: CanvasRenderingContext2D,
    drawX: number,
    drawY: number
  ): void {
    const state = this.hub.doc.getState();
    ctx.save();
    ctx.clip();

    if (this.checkerPattern) {
      ctx.save();
      ctx.translate(drawX, drawY);
      ctx.fillStyle = this.checkerPattern;
      ctx.fill();
      ctx.restore();
    }

    const bgCanvas = this.getEraseBgCanvas(state);
    ctx.imageSmoothingEnabled = false;
    ctx.drawImage(
      bgCanvas,
      drawX,
      drawY,
      state.width * this.zoom,
      state.height * this.zoom
    );
    ctx.restore();
  }

  private renderReferences(
    ctx: CanvasRenderingContext2D,
    drawX: number,
    drawY: number,
    references: DocumentState["references"]
  ): void {
    for (const ref of references) {
      if (!ref.placed || !ref.visible) continue;
      let img = this.refImageCache.get(ref.dataUrl);
      if (!img) {
        img = new Image();
        img.onload = () => this.scheduleRender();
        img.src = ref.dataUrl;
        this.refImageCache.set(ref.dataUrl, img);
      }
      if (!img.complete || img.naturalWidth === 0) continue;

      const cx = drawX + (ref.x + ref.width / 2) * this.zoom;
      const cy = drawY + (ref.y + ref.height / 2) * this.zoom;
      const rw = ref.width * this.zoom;
      const rh = ref.height * this.zoom;

      ctx.save();
      ctx.translate(cx, cy);
      if (ref.angleDeg !== 0) {
        ctx.rotate((ref.angleDeg * Math.PI) / 180);
      }
      if (ref.skewXDeg !== 0 || ref.skewYDeg !== 0) {
        const shX = Math.tan((ref.skewXDeg * Math.PI) / 180);
        const shY = Math.tan((ref.skewYDeg * Math.PI) / 180);
        ctx.transform(1, shY, shX, 1, 0, 0);
      }
      if (ref.flipX || ref.flipY) {
        ctx.scale(ref.flipX ? -1 : 1, ref.flipY ? -1 : 1);
      }
      ctx.globalAlpha = Math.max(0, Math.min(1, ref.opacity / 100));
      ctx.imageSmoothingEnabled = true;
      ctx.imageSmoothingQuality = "high";
      ctx.drawImage(img, -rw / 2, -rh / 2, rw, rh);
      ctx.restore();
    }
  }

  private renderSelectedShapeLayerOverlay(
    ctx: CanvasRenderingContext2D,
    drawX: number,
    drawY: number
  ): void {
    const selectedIds = this.hub.doc.getSelectedNodeIds();
    const activeId = this.hub.doc.getState().activeNodeId;
    const ids = selectedIds.length > 0 ? selectedIds : activeId ? [activeId] : [];
    if (ids.length === 0) return;

    const state = this.hub.doc.getState();
    const overrides = evaluateTimelineOverrides(state.timeline);

    for (const id of ids) {
      const node = this.hub.doc.findNode(id);
      if (
        !node ||
        !isShapeLayer(node) ||
        !node.visible ||
        this.hub.doc.isHiddenByAncestor(node) ||
        isNodeHiddenByTimeline(state.nodes, node, overrides)
      ) {
        continue;
      }

      const offset = getNodeTimelineOffset(state.nodes, node, overrides);
      const toScreenX = (x: number) => drawX + (x + offset.dx) * this.zoom;
      const toScreenY = (y: number) => drawY + (y + offset.dy) * this.zoom;

      for (const item of node.shape.items) {
        if (!item.visible) continue;
        const isPrimitive = item.kind !== "path";
        const isItemSelected =
          this.selectedShapeItemLayerId === node.id &&
          this.selectedShapeItemIds.has(item.id);
        const flat = flattenShapeItem(item, 0.25);
        if (flat.points.length >= 2) {
          ctx.save();
          ctx.beginPath();
          ctx.moveTo(toScreenX(flat.points[0].x), toScreenY(flat.points[0].y));
          for (let i = 1; i < flat.points.length; i++) {
            ctx.lineTo(toScreenX(flat.points[i].x), toScreenY(flat.points[i].y));
          }
          if (flat.closed) ctx.closePath();

          if (item.boolOp === "subtract") {
            ctx.strokeStyle = "#f87171";
            ctx.setLineDash([4, 3]);
          } else if (item.boolOp === "exclude") {
            ctx.strokeStyle = "#c084fc";
            ctx.setLineDash([4, 3]);
          } else if (item.boolOp === "intersect") {
            ctx.strokeStyle = "#fbbf24";
            ctx.setLineDash([3, 2]);
          } else if (isPrimitive) {
            ctx.strokeStyle = isItemSelected
              ? "#34d399"
              : "rgba(52, 211, 153, 0.85)";
          } else {
            ctx.strokeStyle = isItemSelected
              ? "#38bdf8"
              : "rgba(79, 143, 247, 0.85)";
          }
          ctx.lineWidth = isItemSelected ? 2 : 1;
          ctx.stroke();
          ctx.restore();
        }

        const pathItem = item.kind === "path" ? item : primitiveToPathItem(item);
        ctx.save();
        ctx.fillStyle = isItemSelected
          ? isPrimitive
            ? "#34d399"
            : "#38bdf8"
          : "#ffffff";
        ctx.strokeStyle = isItemSelected
          ? "#0f172a"
          : isPrimitive
            ? "#059669"
            : "#2563eb";
        ctx.lineWidth = 1.25;
        for (const a of pathItem.anchors) {
          const ax = toScreenX(a.x);
          const ay = toScreenY(a.y);
          const isSmooth = Boolean(a.inHandle || a.outHandle);
          if (isSmooth) {
            ctx.beginPath();
            ctx.arc(ax, ay, 3.6, 0, Math.PI * 2);
            ctx.fill();
            ctx.stroke();
          } else {
            const r = 3.2;
            ctx.beginPath();
            ctx.rect(ax - r, ay - r, r * 2, r * 2);
            ctx.fill();
            ctx.stroke();
          }
        }
        ctx.restore();
      }
    }
  }

  private renderShapeOverlay(
    ctx: CanvasRenderingContext2D,
    state: DocumentState,
    drawX: number,
    drawY: number,
    drawW: number,
    drawH: number
  ): void {
    const preview = this.shapePreview;
    if (!preview) return;

    const overrides = evaluateTimelineOverrides(state.timeline);
    const layerNode = preview.layerId
      ? this.hub.doc.findNode(preview.layerId)
      : null;
    const itemOffset = layerNode
      ? getNodeTimelineOffset(state.nodes, layerNode, overrides)
      : { dx: 0, dy: 0 };
    const itemHidden = layerNode
      ? !layerNode.visible ||
        this.hub.doc.isHiddenByAncestor(layerNode) ||
        isNodeHiddenByTimeline(state.nodes, layerNode, overrides)
      : false;
    const draftNode = preview.draftOffsetNodeId
      ? this.hub.doc.findNode(preview.draftOffsetNodeId)
      : null;
    const draftOffset = draftNode
      ? getNodeTimelineOffset(state.nodes, draftNode, overrides)
      : { dx: 0, dy: 0 };

    // 1. Live rasterized pixel preview while dragging a new primitive or drafting a path.
    const liveRasterItem = preview.draftPrimitive ?? (
      preview.draftPath && preview.draftPath.anchors.length >= 2
        ? preview.draftPath
        : null
    );
    if (liveRasterItem && this.shapeToolStyle) {
      const { width, height } = state;
      const symSourceRaw = state.symmetry?.enabled
        ? state.symmetry.sources.find((s) => s.id === state.symmetry.activeSourceId) ?? null
        : null;
      const symSource = symSourceRaw
        ? {
            ...symSourceRaw,
            cx: symSourceRaw.cx - draftOffset.dx,
            cy: symSourceRaw.cy - draftOffset.dy,
          }
        : null;
      const previewItems = mirrorShapeItemWithSymmetry(liveRasterItem, symSource);
      // Only force stroke preview for the open Line primitive; Pen paths respect the layer's real stroke flag
      // so closing a path when Stroke is off never shows a fake stroke that vanishes on commit.
      const previewStroke =
        this.activeTool === "shapes" &&
        liveRasterItem.kind === "path" &&
        !liveRasterItem.closed &&
        !this.shapeToolStyle.stroke.enabled
          ? { ...this.shapeToolStyle.stroke, enabled: true }
          : this.shapeToolStyle.stroke;
      const previewData: ShapeLayerData = {
        version: 1,
        fill: this.shapeToolStyle.fill,
        stroke: previewStroke,
        items: previewItems,
      };
      const buf = rasterizeShapeLayerData(previewData, width, height);
      if (
        this.shapePreviewCanvas.width !== width ||
        this.shapePreviewCanvas.height !== height ||
        !this.shapePreviewImgData
      ) {
        this.shapePreviewCanvas.width = width;
        this.shapePreviewCanvas.height = height;
        this.shapePreviewImgData = this.shapePreviewCtx.createImageData(width, height);
      }
      const view = new Uint32Array(this.shapePreviewImgData.data.buffer);
      view.set(buf);
      this.shapePreviewCtx.putImageData(this.shapePreviewImgData, 0, 0);
      ctx.save();
      ctx.beginPath();
      ctx.rect(drawX, drawY, drawW, drawH);
      ctx.clip();
      ctx.imageSmoothingEnabled = false;
      ctx.globalAlpha = liveRasterItem.boolOp === "subtract" ? 0.55 : 0.92;
      ctx.drawImage(
        this.shapePreviewCanvas,
        drawX + draftOffset.dx * this.zoom,
        drawY + draftOffset.dy * this.zoom,
        drawW,
        drawH
      );
      ctx.restore();
    }

    // 2. Crisp screen-space vector outlines for items, active draft path, and primitive.
    const toItemScreenX = (x: number) => drawX + (x + itemOffset.dx) * this.zoom;
    const toItemScreenY = (y: number) => drawY + (y + itemOffset.dy) * this.zoom;
    const toDraftScreenX = (x: number) => drawX + (x + draftOffset.dx) * this.zoom;
    const toDraftScreenY = (y: number) => drawY + (y + draftOffset.dy) * this.zoom;

    const strokeItemOutline = (
      item: ShapeItem,
      isDraft: boolean,
      toX: (x: number) => number,
      toY: (y: number) => number
    ) => {
      const flat = flattenShapeItem(item, 0.25);
      if (flat.points.length < 2) return;
      ctx.save();
      ctx.beginPath();
      ctx.moveTo(toX(flat.points[0].x), toY(flat.points[0].y));
      for (let i = 1; i < flat.points.length; i++) {
        ctx.lineTo(toX(flat.points[i].x), toY(flat.points[i].y));
      }
      if (flat.closed) ctx.closePath();

      if (item.boolOp === "subtract") {
        ctx.strokeStyle = "#f87171";
        ctx.setLineDash([4, 3]);
      } else if (item.boolOp === "exclude") {
        ctx.strokeStyle = "#c084fc";
        ctx.setLineDash([4, 3]);
      } else if (item.boolOp === "intersect") {
        ctx.strokeStyle = "#fbbf24";
        ctx.setLineDash([3, 2]);
      } else if (item.kind !== "path") {
        ctx.strokeStyle = isDraft ? "#34d399" : "rgba(52, 211, 153, 0.85)";
      } else {
        ctx.strokeStyle = isDraft ? "#60a5fa" : "rgba(79, 143, 247, 0.85)";
      }
      ctx.lineWidth = isDraft ? 1.5 : 1;
      ctx.stroke();
      ctx.restore();
    };

    const drawPathControls = (
      item: ShapeItem,
      isDraft: boolean,
      isActiveItem: boolean,
      isHoveredItem: boolean,
      toX: (x: number) => number,
      toY: (y: number) => number
    ) => {
      // Derive display nodes for primitives (rect/ellipse/triangle/polygon) via the same conversion used by Pen editing.
      const isPrimitive = item.kind !== "path";
      const pathItem = item.kind === "path" ? item : primitiveToPathItem(item);
      ctx.save();
      for (let i = 0; i < pathItem.anchors.length; i++) {
        const a = pathItem.anchors[i];
        const ax = toX(a.x);
        const ay = toY(a.y);
        const isSmooth = Boolean(a.inHandle || a.outHandle);
        const isSelected =
          preview.selectedAnchors.some((s) => s.itemId === item.id && s.index === i) ||
          (isActiveItem && preview.selectedAnchorIndex === i);
        const isHovered = (isDraft || isHoveredItem) && preview.hoveredAnchorIndex === i;

        // Draw Bezier handles and lines
        for (const h of [a.inHandle, a.outHandle]) {
          if (!h) continue;
          const hx = toX(h.x);
          const hy = toY(h.y);
          ctx.beginPath();
          ctx.moveTo(ax, ay);
          ctx.lineTo(hx, hy);
          ctx.strokeStyle = "rgba(148, 163, 184, 0.9)";
          ctx.lineWidth = 1;
          ctx.stroke();

          ctx.beginPath();
          ctx.arc(hx, hy, 3.2, 0, Math.PI * 2);
          ctx.fillStyle = "#ffffff";
          ctx.strokeStyle = isPrimitive ? "#059669" : "#2563eb";
          ctx.lineWidth = 1.25;
          ctx.fill();
          ctx.stroke();
        }

        // Highlight ring when hovering first anchor to close draft path.
        if (isDraft && i === 0 && canCloseShapePath(pathItem) && isHovered) {
          ctx.beginPath();
          ctx.arc(ax, ay, 7.5, 0, Math.PI * 2);
          ctx.strokeStyle = "#38bdf8";
          ctx.lineWidth = 1.5;
          ctx.stroke();
        }

        // Anchor node: circle for smooth Bezier, square for sharp corner.
        ctx.fillStyle = isSelected
          ? isPrimitive
            ? "#34d399"
            : "#38bdf8"
          : isHovered
          ? isPrimitive
            ? "#6ee7b7"
            : "#60a5fa"
          : "#ffffff";
        ctx.strokeStyle = isSelected
          ? "#0f172a"
          : isPrimitive
            ? "#059669"
            : "#2563eb";
        ctx.lineWidth = 1.25;
        if (isSmooth) {
          ctx.beginPath();
          ctx.arc(ax, ay, 3.6, 0, Math.PI * 2);
          ctx.fill();
          ctx.stroke();
        } else {
          const r = 3.2;
          ctx.beginPath();
          ctx.rect(ax - r, ay - r, r * 2, r * 2);
          ctx.fill();
          ctx.stroke();
        }
      }
      ctx.restore();
    };

    if (!itemHidden) {
      for (const item of preview.items) {
        if (!item.visible) continue;
        const isAct = item.id === preview.activeItemId;
        strokeItemOutline(item, isAct, toItemScreenX, toItemScreenY);
      }
      if (this.activeTool === "pen" && preview.hoveredSegment) {
        const seg = preview.hoveredSegment;
        const rawItem = preview.items.find((it) => it.id === seg.itemId && it.visible);
        if (rawItem) {
          const pathItem = rawItem.kind === "path" ? rawItem : primitiveToPathItem(rawItem);
          const segCount = pathItem.closed
            ? pathItem.anchors.length
            : pathItem.anchors.length - 1;
          if (seg.segmentIndex >= 0 && seg.segmentIndex < segCount) {
            const a = pathItem.anchors[seg.segmentIndex];
            const b = pathItem.anchors[(seg.segmentIndex + 1) % pathItem.anchors.length];
            const steps = a.outHandle || b.inHandle ? 24 : 1;
            ctx.save();
            ctx.beginPath();
            ctx.moveTo(toItemScreenX(a.x), toItemScreenY(a.y));
            if (steps === 1) {
              ctx.lineTo(toItemScreenX(b.x), toItemScreenY(b.y));
            } else {
              const p0 = { x: a.x, y: a.y };
              const p1 = a.outHandle ?? p0;
              const p3 = { x: b.x, y: b.y };
              const p2 = b.inHandle ?? p3;
              for (let k = 1; k <= steps; k++) {
                const pt = evalCubicBezier(p0, p1, p2, p3, k / steps);
                ctx.lineTo(toItemScreenX(pt.x), toItemScreenY(pt.y));
              }
            }
            ctx.strokeStyle = rawItem.kind !== "path" ? "#34d399" : "#38bdf8";
            ctx.globalAlpha = 0.85;
            ctx.lineWidth = 2.5;
            ctx.lineCap = "round";
            ctx.stroke();
            ctx.restore();
          }
        }
      }
      for (const item of preview.items) {
        if (!item.visible) continue;
        const isAct = item.id === preview.activeItemId;
        if (this.activeTool === "pen" || this.activeTool === "shapes") {
          drawPathControls(
            item,
            false,
            isAct,
            item.id === preview.hoveredItemId,
            toItemScreenX,
            toItemScreenY
          );
        }
      }
    }
    if (preview.draftPrimitive) {
      strokeItemOutline(preview.draftPrimitive, true, toDraftScreenX, toDraftScreenY);
    }
    if (preview.draftPath) {
      strokeItemOutline(preview.draftPath, true, toDraftScreenX, toDraftScreenY);
      // Rubber-band Bezier curve from last anchor to cursor.
      if (preview.draftCursor && preview.draftPath.anchors.length > 0) {
        const last = preview.draftPath.anchors[preview.draftPath.anchors.length - 1];
        const x0 = toDraftScreenX(last.x);
        const y0 = toDraftScreenY(last.y);
        const x3 = toDraftScreenX(preview.draftCursor.x);
        const y3 = toDraftScreenY(preview.draftCursor.y);
        const c1x = last.outHandle ? toDraftScreenX(last.outHandle.x) : x0;
        const c1y = last.outHandle ? toDraftScreenY(last.outHandle.y) : y0;
        ctx.save();
        ctx.beginPath();
        ctx.moveTo(x0, y0);
        ctx.bezierCurveTo(c1x, c1y, x3, y3, x3, y3);
        ctx.strokeStyle = "rgba(96, 165, 250, 0.7)";
        ctx.setLineDash([4, 3]);
        ctx.lineWidth = 1.25;
        ctx.stroke();
        ctx.restore();
      }
      drawPathControls(preview.draftPath, true, false, false, toDraftScreenX, toDraftScreenY);
    }
    if (preview.selectBox) {
      const bx0 = toItemScreenX(Math.min(preview.selectBox.x0, preview.selectBox.x1));
      const by0 = toItemScreenY(Math.min(preview.selectBox.y0, preview.selectBox.y1));
      const bx1 = toItemScreenX(Math.max(preview.selectBox.x0, preview.selectBox.x1));
      const by1 = toItemScreenY(Math.max(preview.selectBox.y0, preview.selectBox.y1));
      ctx.save();
      ctx.fillStyle = "rgba(56, 189, 248, 0.14)";
      ctx.strokeStyle = "#38bdf8";
      ctx.lineWidth = 1;
      ctx.setLineDash([4, 3]);
      ctx.fillRect(bx0, by0, bx1 - bx0, by1 - by0);
      ctx.strokeRect(bx0, by0, bx1 - bx0, by1 - by0);
      ctx.restore();
    }
  }

  private renderExportCropZones(
    ctx: CanvasRenderingContext2D,
    state: DocumentState,
    drawX: number,
    drawY: number
  ): void {
    const nodes = collectNodesWithCropZones(state.nodes);
    if (nodes.length === 0) {
      this.cropZoneRectCache.clear();
      this.cropZoneCacheDirty = false;
      return;
    }

    if (this.cropZoneCacheDirty) {
      this.cropZoneRectCache.clear();
      for (const node of nodes) {
        if (!node.cropZone) continue;
        this.cropZoneRectCache.set(
          node.id,
          resolveExportCropZoneRect(state, node, node.cropZone)
        );
      }
      this.cropZoneCacheDirty = false;
    }

    const z = this.zoom;
    ctx.save();
    ctx.font = '600 10px -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif';
    ctx.textBaseline = "middle";

    for (const node of nodes) {
      const zone = node.cropZone;
      const isEditing = node.id === this.editingCropZoneNodeId;
      if (!zone || (!zone.showOnCanvas && !isEditing)) continue;

      const rect =
        this.cropZoneRectCache.get(node.id) ??
        resolveExportCropZoneRect(state, node, zone);
      const sx = Math.round(drawX + rect.x * z) + 0.5;
      const sy = Math.round(drawY + rect.y * z) + 0.5;
      const ex = Math.round(drawX + (rect.x + rect.w) * z) + 0.5;
      const ey = Math.round(drawY + (rect.y + rect.h) * z) + 0.5;
      const sw = Math.max(1, ex - sx);
      const sh = Math.max(1, ey - sy);

      const isSelected = node.id === this.selectedCropZoneNodeId || isEditing;
      const color = resolveUiColor(node.color ?? "#649AF2");

      // Subtle dark casing for contrast over bright pixels
      ctx.setLineDash([]);
      ctx.strokeStyle = "rgba(0, 0, 0, 0.55)";
      ctx.lineWidth = isEditing ? 4 : isSelected ? 3 : 2.5;
      ctx.strokeRect(sx, sy, sw, sh);

      // Accent border (solid when selected/editing, dashed otherwise)
      ctx.strokeStyle = color;
      ctx.lineWidth = isEditing ? 2 : isSelected ? 1.5 : 1;
      ctx.setLineDash(isSelected ? [] : [5, 4]);
      ctx.strokeRect(sx, sy, sw, sh);
      ctx.setLineDash([]);

      // Thin dashed inner padding line inside the final crop zone rect
      const { top: padT, right: padR, bottom: padB, left: padL } = zone.padding;
      if (padT > 0 || padR > 0 || padB > 0 || padL > 0) {
        const innerW = rect.w - padL - padR;
        const innerH = rect.h - padT - padB;
        if (innerW > 0 && innerH > 0) {
          const ix = Math.round(drawX + (rect.x + padL) * z) + 0.5;
          const iy = Math.round(drawY + (rect.y + padT) * z) + 0.5;
          const iw = Math.max(1, Math.round(innerW * z));
          const ih = Math.max(1, Math.round(innerH * z));
          ctx.save();
          ctx.globalAlpha = isSelected ? 0.85 : 0.55;
          ctx.strokeStyle = color;
          ctx.lineWidth = 1;
          ctx.setLineDash([3, 3]);
          ctx.strokeRect(ix, iy, iw, ih);
          ctx.restore();
        }
      }

      // Label pill above top-left corner (or tucked inside when near viewport top)
      const label = `${node.name} · ${rect.w}×${rect.h}`;
      const padX = 5;
      const pillH = 15;
      const textW = ctx.measureText(label).width;
      const pillW = Math.ceil(textW + padX * 2);
      const pillX = Math.round(sx - 0.5);
      const pillY =
        sy - pillH - 2 < 2 ? Math.round(sy + 2) : Math.round(sy - pillH - 2);

      ctx.fillStyle = "rgba(20, 20, 24, 0.88)";
      ctx.fillRect(pillX, pillY, pillW, pillH);
      ctx.strokeStyle = color;
      ctx.lineWidth = 1;
      ctx.strokeRect(pillX + 0.5, pillY + 0.5, pillW - 1, pillH - 1);

      ctx.fillStyle = "#f4f4f5";
      ctx.fillText(label, pillX + padX, pillY + pillH * 0.5 + 0.5);

      // Edge/corner resize handles when editing in Fixed mode
      if (isEditing && zone.mode === "fixed") {
        const midX = sx + sw * 0.5;
        const midY = sy + sh * 0.5;
        const handles: Array<{ x: number; y: number }> = [
          { x: sx, y: sy },
          { x: sx + sw, y: sy },
          { x: sx + sw, y: sy + sh },
          { x: sx, y: sy + sh },
        ];
        if (sw >= 24) {
          handles.push({ x: midX, y: sy }, { x: midX, y: sy + sh });
        }
        if (sh >= 24) {
          handles.push({ x: sx + sw, y: midY }, { x: sx, y: midY });
        }
        for (const pt of handles) {
          const hx = Math.round(pt.x) - 3;
          const hy = Math.round(pt.y) - 3;
          ctx.fillStyle = "rgba(20, 20, 24, 0.9)";
          ctx.fillRect(hx, hy, 6, 6);
          ctx.strokeStyle = "rgba(0, 0, 0, 0.75)";
          ctx.lineWidth = 2.5;
          ctx.strokeRect(hx, hy, 6, 6);
          ctx.strokeStyle = color;
          ctx.lineWidth = 1.5;
          ctx.strokeRect(hx, hy, 6, 6);
        }
      }

      // Static anchor crosshair (interactive handle ring when editing)
      if (isSelected) {
        const ax = Math.round(drawX + zone.anchorX * z) + 0.5;
        const ay = Math.round(drawY + zone.anchorY * z) + 0.5;
        const arm = isEditing ? 8 : 6;

        if (isEditing && zone.mode === "auto") {
          ctx.beginPath();
          ctx.arc(ax, ay, 5.5, 0, Math.PI * 2);
          ctx.fillStyle = "rgba(20, 20, 24, 0.85)";
          ctx.fill();
          ctx.strokeStyle = "rgba(0, 0, 0, 0.75)";
          ctx.lineWidth = 3;
          ctx.stroke();
          ctx.strokeStyle = color;
          ctx.lineWidth = 1.5;
          ctx.stroke();
        }

        ctx.strokeStyle = "rgba(0, 0, 0, 0.75)";
        ctx.lineWidth = 3;
        ctx.beginPath();
        ctx.moveTo(ax - arm, ay);
        ctx.lineTo(ax + arm, ay);
        ctx.moveTo(ax, ay - arm);
        ctx.lineTo(ax, ay + arm);
        ctx.stroke();

        ctx.strokeStyle = color;
        ctx.lineWidth = 1.5;
        ctx.beginPath();
        ctx.moveTo(ax - arm, ay);
        ctx.lineTo(ax + arm, ay);
        ctx.moveTo(ax, ay - arm);
        ctx.lineTo(ax, ay + arm);
        ctx.stroke();
      }
    }

    ctx.restore();
  }

  private renderSymmetryOverlay(
    ctx: CanvasRenderingContext2D,
    state: DocumentState,
    drawX: number,
    drawY: number,
    drawW: number,
    drawH: number
  ): void {
    const sym = state.symmetry;
    if (!sym || sym.sources.length === 0) return;

    const span = this.viewWidth + this.viewHeight + 200;
    const sourcesToDraw = this.symmetryEditMode
      ? sym.sources
      : sym.sources.filter((s) => sym.enabled && s.id === sym.activeSourceId);

    // Target box just outside the canvas edges, clamped inside the viewport
    const badgePad = 18;
    const vpPad = 16;
    const boxLeft = Math.max(vpPad, drawX - badgePad);
    const boxRight = Math.min(this.viewWidth - vpPad, drawX + drawW + badgePad);
    const boxTop = Math.max(vpPad, drawY - badgePad);
    const boxBottom = Math.min(this.viewHeight - vpPad, drawY + drawH + badgePad);

    const drawEndpointBadge = (
      x: number,
      y: number,
      ux: number,
      uy: number,
      hex: string,
      isRotate: boolean,
      isClipped: boolean,
      alpha: number
    ): void => {
      const angle = Math.atan2(uy, ux);
      const r = 8.5;
      ctx.save();
      ctx.globalAlpha = alpha;
      ctx.translate(x, y);

      // Perpendicular stop bar on the canvas-facing side for Segment-Clipped
      if (isClipped) {
        ctx.save();
        ctx.rotate(angle);
        ctx.strokeStyle = hex;
        ctx.lineWidth = 2;
        ctx.setLineDash([]);
        ctx.beginPath();
        ctx.moveTo(-r - 2.5, -5.5);
        ctx.lineTo(-r - 2.5, 5.5);
        ctx.stroke();
        ctx.restore();
      }

      // Badge background & boundary ring (solid = clipped, dashed = cross-segment)
      ctx.fillStyle = "rgba(24, 24, 27, 0.92)";
      ctx.beginPath();
      ctx.arc(0, 0, r, 0, Math.PI * 2);
      ctx.fill();

      ctx.strokeStyle = hex;
      ctx.lineWidth = isClipped ? 1.5 : 1.25;
      ctx.setLineDash(isClipped ? [] : [2.5, 2]);
      ctx.stroke();
      ctx.setLineDash([]);

      // Inner glyph: Mirror (opposing triangles) or Rotate (curved arrow)
      ctx.fillStyle = hex;
      ctx.strokeStyle = hex;
      if (isRotate) {
        ctx.lineWidth = 1.4;
        ctx.beginPath();
        ctx.arc(0, 0, 3.8, -Math.PI * 0.65, Math.PI * 0.95);
        ctx.stroke();
        // Tiny arrowhead at arc end (angle ~ 0.95 * pi)
        const ax = Math.cos(Math.PI * 0.95) * 3.8;
        const ay = Math.sin(Math.PI * 0.95) * 3.8;
        ctx.beginPath();
        ctx.moveTo(ax, ay);
        ctx.lineTo(ax - 1.5, ay - 3.2);
        ctx.lineTo(ax + 2.5, ay - 1.8);
        ctx.closePath();
        ctx.fill();
      } else {
        ctx.rotate(angle);
        // Divider line along the symmetry axis
        ctx.lineWidth = 1;
        ctx.beginPath();
        ctx.moveTo(-4.8, 0);
        ctx.lineTo(4.8, 0);
        ctx.stroke();
        // Opposing triangles flanking the axis
        ctx.beginPath();
        ctx.moveTo(0, -1.6);
        ctx.lineTo(-2.6, -4.6);
        ctx.lineTo(2.6, -4.6);
        ctx.closePath();
        ctx.fill();
        ctx.beginPath();
        ctx.moveTo(0, 1.6);
        ctx.lineTo(-2.6, 4.6);
        ctx.lineTo(2.6, 4.6);
        ctx.closePath();
        ctx.fill();
      }

      ctx.restore();
    };

    const drawAxisIndicators = (
      sx: number,
      sy: number,
      ux: number,
      uy: number,
      hex: string,
      isRotate: boolean,
      isClipped: boolean,
      alpha: number
    ): void => {
      if (boxRight <= boxLeft || boxBottom <= boxTop) return;
      for (const sign of [-1, 1]) {
        const dx = ux * sign;
        const dy = uy * sign;
        const tX = dx > 0 ? (boxRight - sx) / dx : dx < 0 ? (boxLeft - sx) / dx : Infinity;
        const tY = dy > 0 ? (boxBottom - sy) / dy : dy < 0 ? (boxTop - sy) / dy : Infinity;
        const t = Math.min(tX, tY);
        if (!Number.isFinite(t) || t < 12) continue;
        const ex = sx + dx * t;
        const ey = sy + dy * t;
        if (ex < -20 || ey < -20 || ex > this.viewWidth + 20 || ey > this.viewHeight + 20) {
          continue;
        }
        drawEndpointBadge(ex, ey, dx, dy, hex, isRotate, isClipped, alpha);
      }
    };

    ctx.save();
    for (const s of sourcesToDraw) {
      const isActive = s.id === sym.activeSourceId;
      const sx = Math.round(drawX + s.cx * this.zoom) + 0.5;
      const sy = Math.round(drawY + s.cy * this.zoom) + 0.5;
      const hex = resolveUiColor(s.color);
      const flags = getSymmetryAxesFlags(s.preset);
      const isRotate =
        s.preset === "inverted180" ||
        s.preset === "pinwheel90" ||
        s.preset === "pinwheel90-x";
      const isClipped = s.clipMode === "clipped";
      const badgeAlpha = this.symmetryEditMode ? (isActive ? 0.98 : 0.5) : 0.88;

      ctx.save();
      ctx.strokeStyle = hex;
      ctx.lineWidth = isActive && this.symmetryEditMode ? 1.5 : 1;
      ctx.globalAlpha = this.symmetryEditMode ? (isActive ? 0.85 : 0.4) : 0.45;
      ctx.setLineDash(isClipped ? [] : [5, 4]);

      ctx.beginPath();
      if (flags.vertical) {
        ctx.moveTo(sx, sy - span);
        ctx.lineTo(sx, sy + span);
      }
      if (flags.horizontal) {
        ctx.moveTo(sx - span, sy);
        ctx.lineTo(sx + span, sy);
      }
      if (flags.diagBackslash) {
        ctx.moveTo(sx - span, sy - span);
        ctx.lineTo(sx + span, sy + span);
      }
      if (flags.diagSlash) {
        ctx.moveTo(sx - span, sy + span);
        ctx.lineTo(sx + span, sy - span);
      }
      ctx.stroke();

      // Draw off-canvas Mirror/Rotate + Cross/Clipped badges at both ends of each axis
      if (flags.vertical) {
        drawAxisIndicators(sx, sy, 0, 1, hex, isRotate, isClipped, badgeAlpha);
      }
      if (flags.horizontal) {
        drawAxisIndicators(sx, sy, 1, 0, hex, isRotate, isClipped, badgeAlpha);
      }
      if (flags.diagBackslash) {
        const inv = Math.SQRT1_2;
        drawAxisIndicators(sx, sy, inv, inv, hex, isRotate, isClipped, badgeAlpha);
      }
      if (flags.diagSlash) {
        const inv = Math.SQRT1_2;
        drawAxisIndicators(sx, sy, inv, -inv, hex, isRotate, isClipped, badgeAlpha);
      }

      // Center crosshair / draggable handle (also carries Rotate+Clip indicator for 180°)
      ctx.setLineDash([]);
      if (s.preset === "inverted180") {
        drawEndpointBadge(sx, sy, 1, 0, hex, true, isClipped, badgeAlpha);
      } else if (this.symmetryEditMode) {
        ctx.globalAlpha = isActive ? 0.98 : 0.7;
        ctx.fillStyle = "#18181b";
        ctx.beginPath();
        ctx.arc(sx, sy, isActive ? 7 : 5, 0, Math.PI * 2);
        ctx.fill();
        ctx.strokeStyle = hex;
        ctx.lineWidth = isActive ? 2 : 1.5;
        ctx.setLineDash(isClipped ? [] : [2.5, 2]);
        ctx.stroke();
        ctx.setLineDash([]);

        ctx.beginPath();
        ctx.moveTo(sx - 4, sy);
        ctx.lineTo(sx + 4, sy);
        ctx.moveTo(sx, sy - 4);
        ctx.lineTo(sx, sy + 4);
        ctx.stroke();
      } else {
        ctx.globalAlpha = 0.65;
        ctx.beginPath();
        ctx.moveTo(sx - 5, sy);
        ctx.lineTo(sx + 5, sy);
        ctx.moveTo(sx, sy - 5);
        ctx.lineTo(sx, sy + 5);
        ctx.stroke();
      }
      ctx.restore();
    }
    ctx.restore();
  }

  private renderGuides(
    ctx: CanvasRenderingContext2D,
    drawX: number,
    drawY: number,
    drawW: number,
    drawH: number
  ): void {
    ctx.save();
    ctx.lineWidth = 1;
    const viewportBounds = { width: this.viewWidth, height: this.viewHeight };

    const drawFlag = (
      guide: GuideLine,
      hex: string,
      alpha: number,
      isHovered: boolean
    ) => {
      ctx.save();
      ctx.font = GUIDE_FLAG_FONT;
      const layout = computeGuideFlagLayout(
        guide,
        drawX,
        drawY,
        drawW,
        drawH,
        this.zoom,
        (text) => ctx.measureText(text).width,
        viewportBounds
      );
      if (!layout) {
        ctx.restore();
        return;
      }

      ctx.translate(layout.cx, layout.cy);
      ctx.rotate(layout.angleRad);
      ctx.setLineDash([]);
      ctx.globalAlpha = isHovered ? 1 : Math.max(0.75, alpha);
      ctx.fillStyle = isHovered
        ? "rgba(38, 38, 46, 0.96)"
        : "rgba(22, 22, 26, 0.92)";
      ctx.fillRect(-layout.width / 2, -layout.height / 2, layout.width, layout.height);
      if (isHovered) {
        ctx.fillStyle = "rgba(255, 255, 255, 0.08)";
        ctx.fillRect(-layout.width / 2, -layout.height / 2, layout.width, layout.height);
      }
      ctx.strokeStyle = hex;
      ctx.lineWidth = isHovered ? 1.5 : 1;
      ctx.strokeRect(
        -layout.width / 2 + 0.5,
        -layout.height / 2 + 0.5,
        layout.width - 1,
        layout.height - 1
      );
      ctx.fillStyle = isHovered ? "#ffffff" : "#e0f2fe";
      ctx.textAlign = "center";
      ctx.textBaseline = "middle";
      ctx.fillText(layout.label, 0, 0.5);
      ctx.restore();
    };

    const drawLine = (guide: GuideLine, isPreview: boolean, isHovered: boolean) => {
      const hex = resolveUiColor(guide.color ?? this.guideColor);
      const style = guide.style ?? this.guideStyle;
      const opacity = guide.opacity ?? this.guideOpacity;

      const clean = hex.replace("#", "");
      const r = parseInt(clean.slice(0, 2), 16);
      const g = parseInt(clean.slice(2, 4), 16);
      const b = parseInt(clean.slice(4, 6), 16);
      const rr = Number.isNaN(r) ? 56 : r;
      const gg = Number.isNaN(g) ? 189 : g;
      const bb = Number.isNaN(b) ? 248 : b;
      const baseAlpha = opacity / 100;
      const alpha = isPreview
        ? Math.max(0.8, baseAlpha)
        : isHovered
          ? Math.min(1, Math.max(baseAlpha + 0.25, 0.9))
          : baseAlpha;

      const dashPattern =
        style === "dotted" ? [2, 3] : style === "dashed" ? [7, 4] : [];
      const appliedDash =
        isPreview && dashPattern.length === 0 ? [4, 3] : dashPattern;

      const traceGuidePath = (): boolean => {
        ctx.beginPath();
        if (isAngledGuide(guide)) {
          const rad = ((guide.angleDeg as number) * Math.PI) / 180;
          const ux = Math.cos(rad);
          const uy = Math.sin(rad);
          const sx = drawX + guide.pos * this.zoom;
          const sy = drawY + (guide.anchorY ?? 0) * this.zoom;
          const seg = clipInfiniteLineToRect(
            sx,
            sy,
            ux,
            uy,
            -4,
            -4,
            this.viewWidth + 4,
            this.viewHeight + 4
          );
          if (!seg) return false;
          ctx.moveTo(seg.x0, seg.y0);
          ctx.lineTo(seg.x1, seg.y1);
        } else if (guide.axis === "x") {
          const gx = Math.round(drawX + guide.pos * this.zoom) + 0.5;
          ctx.moveTo(gx, 0);
          ctx.lineTo(gx, this.viewHeight);
        } else {
          const gy = Math.round(drawY + guide.pos * this.zoom) + 0.5;
          ctx.moveTo(0, gy);
          ctx.lineTo(this.viewWidth, gy);
        }
        return true;
      };

      ctx.setLineDash(appliedDash);
      if (isHovered && !isPreview) {
        ctx.lineWidth = 3;
        ctx.strokeStyle = `rgba(${rr}, ${gg}, ${bb}, ${alpha * 0.28})`;
        if (traceGuidePath()) ctx.stroke();
      }

      ctx.lineWidth = 1;
      ctx.strokeStyle = `rgba(${rr}, ${gg}, ${bb}, ${alpha})`;
      if (traceGuidePath()) ctx.stroke();

      if (guide.label) {
        drawFlag(guide, hex, alpha, isHovered || isPreview);
      }

      if (isPreview && !isAngledGuide(guide)) {
        const label = `${guide.axis.toUpperCase()}: ${guide.pos}px`;
        ctx.font = GUIDE_FLAG_FONT;
        const w = Math.ceil(ctx.measureText(label).width) + 10;
        const h = 18;
        const offset = 12;
        const cursorX = this.guidePreviewCursor?.x ?? this.mouseViewX;
        const cursorY = this.guidePreviewCursor?.y ?? this.mouseViewY;
        const isLeftHanded = this.hub.handedness === "left";

        // Place badge away from the working hand: top-left for right-handed, top-right for left-handed
        const minX = isLeftHanded ? 6 : 24;
        const maxX = isLeftHanded ? this.viewWidth - w - 24 : this.viewWidth - w - 6;
        let bx = isLeftHanded ? cursorX + offset : cursorX - w - offset;
        if (isLeftHanded && bx > maxX) {
          bx = cursorX - w - offset;
        } else if (!isLeftHanded && bx < minX) {
          bx = cursorX + offset;
        }

        let by = cursorY - h - offset;
        if (by < 24) {
          by = cursorY + offset;
        }

        bx = Math.round(Math.min(maxX, Math.max(minX, bx)));
        by = Math.round(Math.min(this.viewHeight - h - 6, Math.max(24, by)));

        ctx.setLineDash([]);
        ctx.fillStyle = "rgba(22, 22, 26, 0.92)";
        ctx.fillRect(bx, by, w, h);
        ctx.strokeStyle = hex;
        ctx.strokeRect(bx + 0.5, by + 0.5, w - 1, h - 1);
        ctx.fillStyle = "#e0f2fe";
        ctx.textAlign = "left";
        ctx.textBaseline = "middle";
        ctx.fillText(label, bx + 5, by + h / 2);
      }
    };

    const hoverId =
      this.activeTool === "move" && !this.guidePreview
        ? this.hoveredGuideId
        : null;
    let hoveredGuide: GuideLine | null = null;
    for (let i = 0; i < this.guides.length; i++) {
      const guide = this.guides[i];
      if (hoverId !== null && guide.id === hoverId) {
        hoveredGuide = guide;
        continue;
      }
      drawLine(guide, false, false);
    }
    if (hoveredGuide) {
      drawLine(hoveredGuide, false, true);
    }
    if (this.guidePreview) {
      drawLine(this.guidePreview, true, false);
    }

    ctx.restore();
  }

  private renderGridGuidelines(
    ctx: CanvasRenderingContext2D,
    drawX: number,
    drawY: number,
    drawW: number,
    drawH: number,
    docW: number,
    docH: number,
    mode: GridGuidelineMode,
    vSteps: GridGuidelineSteps | undefined,
    hSteps: GridGuidelineSteps | undefined,
    diagStep: number | null
  ): void {
    const minY = Math.max(0, drawY);
    const maxY = Math.min(this.viewHeight, drawY + drawH);
    const minX = Math.max(0, drawX);
    const maxX = Math.min(this.viewWidth, drawX + drawW);
    if (maxX <= minX || maxY <= minY) return;

    const hex = resolveUiColor(this.guideColor);
    const clean = hex.replace("#", "");
    const r = parseInt(clean.slice(0, 2), 16);
    const g = parseInt(clean.slice(2, 4), 16);
    const b = parseInt(clean.slice(4, 6), 16);
    const strokeStyle = `rgba(${Number.isNaN(r) ? 56 : r}, ${Number.isNaN(g) ? 189 : g}, ${Number.isNaN(b) ? 248 : b}, ${this.guideOpacity / 100})`;
    const dashPattern =
      this.guideStyle === "dotted"
        ? [2, 3]
        : this.guideStyle === "dashed"
          ? [7, 4]
          : [];

    if (mode === "ortho") {
      const collectSteps = (steps?: GridGuidelineSteps): number[] => {
        if (!steps) return [];
        const out: number[] = [];
        for (let i = 0; i < steps.length; i++) {
          const v = steps[i];
          if (typeof v === "number" && Number.isFinite(v) && v >= 1) {
            out.push(Math.round(v));
          }
        }
        return out;
      };

      const firstSteps = collectSteps(vSteps);
      const secondSteps = collectSteps(hSteps);
      if (firstSteps.length === 0 && secondSteps.length === 0) return;

      ctx.save();
      ctx.beginPath();
      ctx.strokeStyle = strokeStyle;
      ctx.lineWidth = 1;
      ctx.setLineDash(dashPattern);

      if (firstSteps.length > 0) {
        let x = 0;
        let idx = 0;
        let lastGx = Number.NaN;
        while (true) {
          x += firstSteps[idx];
          if (x >= docW) break;
          const gx = Math.round(drawX + x * this.zoom) + 0.5;
          if (gx >= -1 && gx <= this.viewWidth + 1 && gx !== lastGx) {
            lastGx = gx;
            ctx.moveTo(gx, minY);
            ctx.lineTo(gx, maxY);
          }
          idx = (idx + 1) % firstSteps.length;
        }
      }

      if (secondSteps.length > 0) {
        let y = 0;
        let idx = 0;
        let lastGy = Number.NaN;
        while (true) {
          y += secondSteps[idx];
          if (y >= docH) break;
          const gy = Math.round(drawY + y * this.zoom) + 0.5;
          if (gy >= -1 && gy <= this.viewHeight + 1 && gy !== lastGy) {
            lastGy = gy;
            ctx.moveTo(minX, gy);
            ctx.lineTo(maxX, gy);
          }
          idx = (idx + 1) % secondSteps.length;
        }
      }

      ctx.stroke();
      ctx.restore();
      return;
    }

    // Thin 1px screen-space diagonal / isometric grid (1:1, 2:1, 3:1)
    // Single tile width snapped to a multiple of 2*k guarantees every crossing
    // lands strictly on an integer pixel-grid corner intersection.
    const step = normalizeGridGuidelineDiag(diagStep, mode);
    if (step === null || step * this.zoom < 2) return;
    const k = mode === "1:1" ? 1 : mode === "2:1" ? 2 : 3;

    const yVisMin = Math.max(0, (minY - drawY) / this.zoom);
    const yVisMax = Math.min(docH, (maxY - drawY) / this.zoom);
    const xVisMin = Math.max(0, (minX - drawX) / this.zoom);
    const xVisMax = Math.min(docW, (maxX - drawX) / this.zoom);
    if (yVisMax <= yVisMin || xVisMax <= xVisMin) return;

    ctx.save();
    ctx.beginPath();
    ctx.rect(minX, minY, maxX - minX, maxY - minY);
    ctx.clip();

    // Single path stroke guarantees uniform opacity even where / and \ cross.
    // +0.5 offset aligns vector crossings precisely onto the pixel-grid lines.
    ctx.beginPath();
    ctx.strokeStyle = strokeStyle;
    ctx.lineWidth = 1;
    ctx.setLineDash(dashPattern);

    const ox = drawX + 0.5;
    const oy = drawY + 0.5;
    const sy0 = oy + yVisMin * this.zoom;
    const sy1 = oy + yVisMax * this.zoom;

    // / ascending lines: x(y) = a - k * y
    const slashStart = Math.floor((xVisMin + k * yVisMin) / step) * step;
    const slashEnd = xVisMax + k * yVisMax;
    for (let a = slashStart; a <= slashEnd; a += step) {
      ctx.moveTo(ox + (a - k * yVisMin) * this.zoom, sy0);
      ctx.lineTo(ox + (a - k * yVisMax) * this.zoom, sy1);
    }

    // \ descending lines: x(y) = a + k * y
    const backStart = Math.floor((xVisMin - k * yVisMax) / step) * step;
    const backEnd = xVisMax - k * yVisMin;
    for (let a = backStart; a <= backEnd; a += step) {
      ctx.moveTo(ox + (a + k * yVisMin) * this.zoom, sy0);
      ctx.lineTo(ox + (a + k * yVisMax) * this.zoom, sy1);
    }

    ctx.stroke();
    ctx.restore();
  }

  private renderMoveOverlay(
    ctx: CanvasRenderingContext2D,
    drawX: number,
    drawY: number,
    overlay: MoveOverlayState
  ): void {
    const left = Math.round(drawX + (overlay.originX + overlay.dx) * this.zoom) + 0.5;
    const top = Math.round(drawY + (overlay.originY + overlay.dy) * this.zoom) + 0.5;
    const bw = Math.max(1, Math.round(overlay.width * this.zoom));
    const bh = Math.max(1, Math.round(overlay.height * this.zoom));

    const origCX = overlay.originX + overlay.width / 2;
    const origCY = overlay.originY + overlay.height / 2;
    const ox = Math.round(drawX + origCX * this.zoom) + 0.5;
    const oy = Math.round(drawY + origCY * this.zoom) + 0.5;
    const cx = Math.round(drawX + (origCX + overlay.dx) * this.zoom) + 0.5;
    const cy = Math.round(drawY + (origCY + overlay.dy) * this.zoom) + 0.5;

    ctx.save();

    // 0. 20% opacity ghost of the sprite at its initial position
    if (overlay.ghostCanvas && (overlay.dx !== 0 || overlay.dy !== 0)) {
      ctx.save();
      ctx.globalAlpha = 0.2;
      ctx.imageSmoothingEnabled = false;
      ctx.drawImage(
        overlay.ghostCanvas,
        drawX + overlay.originX * this.zoom,
        drawY + overlay.originY * this.zoom,
        overlay.width * this.zoom,
        overlay.height * this.zoom
      );
      ctx.restore();
    }

    // 1. Thin bounding box around the moving sprite
    ctx.strokeStyle = "rgba(0, 0, 0, 0.45)";
    ctx.lineWidth = 2;
    ctx.strokeRect(left, top, bw, bh);
    ctx.strokeStyle = "rgba(79, 143, 247, 0.9)";
    ctx.lineWidth = 1;
    ctx.strokeRect(left, top, bw, bh);

    // 2. Current center dot (without dashed connector line)
    if (overlay.dx !== 0 || overlay.dy !== 0) {
      ctx.fillStyle = "#4f8ff7";
      ctx.strokeStyle = "#ffffff";
      ctx.lineWidth = 1;
      ctx.beginPath();
      ctx.arc(cx, cy, 3, 0, Math.PI * 2);
      ctx.fill();
      ctx.stroke();
    }

    // 3. Origin center crosshair
    const arm = 5;
    ctx.strokeStyle = "rgba(0, 0, 0, 0.65)";
    ctx.lineWidth = 3;
    ctx.beginPath();
    ctx.moveTo(ox - arm, oy);
    ctx.lineTo(ox + arm, oy);
    ctx.moveTo(ox, oy - arm);
    ctx.lineTo(ox, oy + arm);
    ctx.stroke();

    ctx.strokeStyle = "#f8fafc";
    ctx.lineWidth = 1;
    ctx.beginPath();
    ctx.moveTo(ox - arm, oy);
    ctx.lineTo(ox + arm, oy);
    ctx.moveTo(ox, oy - arm);
    ctx.lineTo(ox, oy + arm);
    ctx.stroke();

    // 4. Origin canvas position badge (to the left of the origin point)
    ctx.font = "600 11px -apple-system, BlinkMacSystemFont, sans-serif";
    const origPosX = Math.round(origCX);
    const origPosY = Math.round(origCY);
    const origLabel = `${origPosX}, ${origPosY}`;
    const origTextW = ctx.measureText(origLabel).width;
    const origPadX = 6;
    const origPillW = origTextW + origPadX * 2;
    const origPillH = 20;
    const origPillX = Math.max(
      6,
      Math.min(this.viewWidth - origPillW - 6, ox - origPillW - 10)
    );
    const origPillY = Math.max(
      6,
      Math.min(this.viewHeight - origPillH - 6, oy - origPillH / 2)
    );

    ctx.fillStyle = "rgba(18, 20, 26, 0.84)";
    ctx.strokeStyle = "rgba(255, 255, 255, 0.28)";
    ctx.lineWidth = 1;
    ctx.beginPath();
    ctx.roundRect(origPillX, origPillY, origPillW, origPillH, 4);
    ctx.fill();
    ctx.stroke();

    ctx.fillStyle = "#cbd5e1";
    ctx.textBaseline = "middle";
    ctx.fillText(origLabel, origPillX + origPadX, origPillY + origPillH / 2 + 0.5);

    // 5. Current displacement & canvas position badge
    if (overlay.dx !== 0 || overlay.dy !== 0) {
      const signX = overlay.dx > 0 ? "+" : "";
      const signY = overlay.dy > 0 ? "+" : "";
      const deltaLabel = `ΔX: ${signX}${overlay.dx}  ΔY: ${signY}${overlay.dy}`;
      const curPosX = Math.round(origCX + overlay.dx);
      const curPosY = Math.round(origCY + overlay.dy);
      const posLabel = `Pos: ${curPosX}, ${curPosY}`;
      const textW = Math.max(
        ctx.measureText(deltaLabel).width,
        ctx.measureText(posLabel).width
      );
      const padX = 7;
      const pillW = textW + padX * 2;
      const pillH = 34;
      const pillX = Math.max(
        6,
        Math.min(this.viewWidth - pillW - 6, cx + 10)
      );
      const pillY = Math.max(
        6,
        Math.min(this.viewHeight - pillH - 6, cy + 10)
      );

      ctx.fillStyle = "rgba(18, 20, 26, 0.88)";
      ctx.strokeStyle = "rgba(79, 143, 247, 0.65)";
      ctx.lineWidth = 1;
      ctx.beginPath();
      ctx.roundRect(pillX, pillY, pillW, pillH, 4);
      ctx.fill();
      ctx.stroke();

      ctx.textBaseline = "middle";
      ctx.fillStyle = "#f8fafc";
      ctx.fillText(deltaLabel, pillX + padX, pillY + 11);
      ctx.fillStyle = "#93c5fd";
      ctx.fillText(posLabel, pillX + padX, pillY + 24);
    }

    ctx.restore();
  }

  private renderCropOverlay(
    ctx: CanvasRenderingContext2D,
    drawX: number,
    drawY: number,
    rect: { x: number; y: number; w: number; h: number }
  ): void {
    const left = Math.round(drawX + rect.x * this.zoom);
    const top = Math.round(drawY + rect.y * this.zoom);
    const w = Math.max(1, Math.round(rect.w * this.zoom));
    const h = Math.max(1, Math.round(rect.h * this.zoom));
    const right = left + w;
    const bottom = top + h;

    ctx.save();
    ctx.fillStyle = "rgba(0, 0, 0, 0.55)";
    if (top > 0) ctx.fillRect(0, 0, this.viewWidth, top);
    if (bottom < this.viewHeight) {
      ctx.fillRect(0, bottom, this.viewWidth, this.viewHeight - bottom);
    }
    if (left > 0) ctx.fillRect(0, top, left, h);
    if (right < this.viewWidth) {
      ctx.fillRect(right, top, this.viewWidth - right, h);
    }

    ctx.strokeStyle = "#ffffff";
    ctx.lineWidth = 1;
    ctx.strokeRect(left - 0.5, top - 0.5, w + 1, h + 1);

    ctx.strokeStyle = "rgba(0, 0, 0, 0.7)";
    ctx.setLineDash([4, 4]);
    ctx.strokeRect(left + 0.5, top + 0.5, Math.max(0, w - 1), Math.max(0, h - 1));
    ctx.setLineDash([]);

    const midX = left + w * 0.5;
    const midY = top + h * 0.5;
    const handles = [
      { x: left, y: top },
      { x: midX, y: top },
      { x: right, y: top },
      { x: right, y: midY },
      { x: right, y: bottom },
      { x: midX, y: bottom },
      { x: left, y: bottom },
      { x: left, y: midY },
    ];
    for (const pt of handles) {
      ctx.fillStyle = "#ffffff";
      ctx.strokeStyle = "#18181c";
      ctx.lineWidth = 1;
      ctx.fillRect(Math.round(pt.x) - 3.5, Math.round(pt.y) - 3.5, 7, 7);
      ctx.strokeRect(Math.round(pt.x) - 3.5, Math.round(pt.y) - 3.5, 7, 7);
    }
    ctx.restore();
  }

  private loadPasteboardPrefs(): void {
    try {
      const raw = localStorage.getItem(STORAGE_PASTEBOARD_KEY);
      if (!raw) return;
      const parsed = JSON.parse(raw) as {
        color?: PasteboardColorId;
        reveal50?: boolean;
        drawOffCanvas?: boolean;
      };
      if (
        parsed.color === "black" ||
        parsed.color === "dark-gray" ||
        parsed.color === "gray"
      ) {
        this.pasteboardColor = parsed.color;
      }
      this.pasteboardReveal50 = Boolean(parsed.reveal50);
      this.drawOffCanvas = Boolean(parsed.drawOffCanvas);
      this.hub.drawOffCanvas = this.drawOffCanvas;
    } catch {
      // Ignore storage errors
    }
  }

  private savePasteboardPrefs(): void {
    try {
      localStorage.setItem(
        STORAGE_PASTEBOARD_KEY,
        JSON.stringify({
          color: this.pasteboardColor,
          reveal50: this.pasteboardReveal50,
          drawOffCanvas: this.drawOffCanvas,
        })
      );
    } catch {
      // Ignore storage errors
    }
  }

  private openPasteboardMenu(clientX: number, clientY: number): void {
    this.closePasteboardMenu();
    const menu = document.createElement("div");
    menu.className = "pryma-context-menu";

    const addItem = (label: string, onClick: () => void, checked = false) => {
      const btn = document.createElement("button");
      btn.type = "button";
      btn.className = "pryma-context-item";
      const labelEl = document.createElement("span");
      labelEl.textContent = label;
      btn.appendChild(labelEl);
      if (checked) {
        const checkEl = document.createElement("span");
        checkEl.className = "pryma-context-check";
        checkEl.textContent = "✓";
        btn.appendChild(checkEl);
      }
      btn.addEventListener("click", () => {
        this.closePasteboardMenu();
        onClick();
      });
      menu.appendChild(btn);
    };

    const colors: Array<{ id: PasteboardColorId; label: string }> = [
      { id: "black", label: "Black" },
      { id: "dark-gray", label: "Dark Gray" },
      { id: "gray", label: "Gray" },
    ];
    for (const c of colors) {
      addItem(
        c.label,
        () => {
          this.pasteboardColor = c.id;
          this.savePasteboardPrefs();
          this.scheduleRender();
        },
        this.pasteboardColor === c.id
      );
    }

    const div = document.createElement("div");
    div.className = "pryma-context-divider";
    menu.appendChild(div);

    addItem(
      "Show Off-Canvas (50%)",
      () => {
        this.pasteboardReveal50 = !this.pasteboardReveal50;
        this.needsOffCanvasComposite = true;
        this.savePasteboardPrefs();
        this.scheduleRender();
      },
      this.pasteboardReveal50
    );

    addItem(
      "Draw Off-Canvas",
      () => {
        this.drawOffCanvas = !this.drawOffCanvas;
        this.hub.drawOffCanvas = this.drawOffCanvas;
        this.savePasteboardPrefs();
        this.hub.events.emit("viewport:draw-off-canvas", {
          enabled: this.drawOffCanvas,
        });
        this.scheduleRender();
      },
      this.drawOffCanvas
    );

    document.body.appendChild(menu);
    const rect = menu.getBoundingClientRect();
    menu.style.left = `${Math.max(8, Math.min(clientX, window.innerWidth - rect.width - 8))}px`;
    menu.style.top = `${Math.max(8, Math.min(clientY, window.innerHeight - rect.height - 8))}px`;

    const onOutside = (ev: PointerEvent) => {
      if (ev.target instanceof Node && !menu.contains(ev.target)) {
        this.closePasteboardMenu();
      }
    };
    this.pasteboardOutsideHandler = onOutside;
    window.addEventListener("pointerdown", onOutside, true);
    this.pasteboardMenuEl = menu;
  }

  private closePasteboardMenu(): void {
    if (this.pasteboardOutsideHandler) {
      window.removeEventListener(
        "pointerdown",
        this.pasteboardOutsideHandler,
        true
      );
      this.pasteboardOutsideHandler = null;
    }
    if (this.pasteboardMenuEl) {
      this.pasteboardMenuEl.remove();
      this.pasteboardMenuEl = null;
    }
  }

  private filterNodesForOnionSkin(
    nodes: DocumentNode[],
    allowedIds: Set<string>
  ): DocumentNode[] {
    const out: DocumentNode[] = [];
    for (const node of nodes) {
      if (!node.visible) continue;
      if (allowedIds.has(node.id)) {
        out.push(node);
        continue;
      }
      if (node.kind === "folder") {
        const filteredChildren = this.filterNodesForOnionSkin(
          node.children,
          allowedIds
        );
        if (filteredChildren.length > 0) {
          out.push({ ...node, children: filteredChildren });
        }
      }
    }
    return out;
  }

  private resolveOnionTargetNodes(state: DocumentState): DocumentNode[] {
    const tl = state.timeline;
    const enabledIds = new Set(this.onionEnabledTrackIds);
    const allowedIds = new Set<string>();
    for (const track of tl.tracks) {
      if (enabledIds.has(track.id) || track.onionSkin) {
        allowedIds.add(track.nodeId);
      }
    }
    if (allowedIds.size === 0) return [];
    return this.filterNodesForOnionSkin(state.nodes, allowedIds);
  }

  private renderOnionSkin(
    ctx: CanvasRenderingContext2D,
    state: DocumentState,
    docW: number,
    docH: number,
    drawX: number,
    drawY: number,
    drawW: number,
    drawH: number
  ): void {
    const pixelCount = docW * docH;
    const sizeChanged =
      this.onionCanvas.width !== docW ||
      this.onionCanvas.height !== docH ||
      !this.onionImageData;

    if (sizeChanged) {
      this.onionCanvas.width = docW;
      this.onionCanvas.height = docH;
      this.onionImageData = this.onionCtx.createImageData(docW, docH);
      this.onionTintedBuffer = new Uint32Array(this.onionImageData.data.buffer);
      this.needsOnionComposite = true;
    }

    if (this.needsOnionComposite) {
      this.needsOnionComposite = false;
      this.hasOnionPixels = false;
      this.onionTintedBuffer.fill(0);

      const targetNodes = this.resolveOnionTargetNodes(state);
      if (targetNodes.length > 0) {
        if (this.onionSourceBuffer.length !== pixelCount) {
          this.onionSourceBuffer = new Uint32Array(pixelCount);
        }

        const tl = state.timeline;
        const offsets =
          this.onionRange === 3
            ? [-3, -2, -1, 1, 2, 3]
            : this.onionRange === 2
              ? [-2, -1, 1, 2]
              : [-1, 1];
        const colorPair = ONION_SKIN_COLOR_PAIRS[this.onionColors];
        const dst = this.onionTintedBuffer;
        const activeRange = tl.activeRangeId
          ? tl.playRanges?.find((r) => r.id === tl.activeRangeId)
          : undefined;
        const wrapRange =
          activeRange &&
          activeRange.endFrame > activeRange.startFrame &&
          tl.currentFrame >= activeRange.startFrame &&
          tl.currentFrame <= activeRange.endFrame
            ? activeRange
            : null;
        const rangeLen = wrapRange
          ? wrapRange.endFrame - wrapRange.startFrame + 1
          : 0;

        for (const offset of offsets) {
          let targetFrame = tl.currentFrame + offset;
          if (wrapRange) {
            const rel = targetFrame - wrapRange.startFrame;
            targetFrame =
              wrapRange.startFrame + (((rel % rangeLen) + rangeLen) % rangeLen);
            if (targetFrame === tl.currentFrame) continue;
          } else if (targetFrame < 0 || targetFrame >= tl.totalFrames) {
            continue;
          }

          const frameOverrides = evaluateTimelineOverrides({
            ...tl,
            currentFrame: targetFrame,
          });

          this.onionSourceBuffer.fill(0);
          compositeNodeTree(
            targetNodes,
            this.onionSourceBuffer,
            docW,
            docH,
            1,
            frameOverrides
          );

          const isPrev = offset < 0;
          const [tintR, tintG, tintB] = isPrev ? colorPair.prev : colorPair.next;
          const dist = Math.abs(offset);
          const alphaScale = dist === 1 ? 0.36 : dist === 2 ? 0.21 : 0.11;
          const src = this.onionSourceBuffer;

          for (let i = 0; i < pixelCount; i++) {
            const px = src[i];
            const a = (px >>> 24) & 0xff;
            if (a === 0) continue;

            this.hasOnionPixels = true;
            const r = px & 0xff;
            const g = (px >>> 8) & 0xff;
            const b = (px >>> 16) & 0xff;
            const sr = Math.round(r * 0.25 + tintR * 0.75);
            const sg = Math.round(g * 0.25 + tintG * 0.75);
            const sb = Math.round(b * 0.25 + tintB * 0.75);
            const sa = Math.max(1, Math.round(a * alphaScale));

            const dstPx = dst[i];
            const da = (dstPx >>> 24) & 0xff;
            if (da === 0) {
              dst[i] = ((sa << 24) | (sb << 16) | (sg << 8) | sr) >>> 0;
            } else {
              const dr = dstPx & 0xff;
              const dg = (dstPx >>> 8) & 0xff;
              const db = (dstPx >>> 16) & 0xff;
              const saF = sa / 255;
              const daF = da / 255;
              const outAF = saF + daF * (1 - saF);
              const invSa = 1 - saF;
              const outR = Math.round((sr * saF + dr * daF * invSa) / outAF);
              const outG = Math.round((sg * saF + dg * daF * invSa) / outAF);
              const outB = Math.round((sb * saF + db * daF * invSa) / outAF);
              const outA = Math.round(outAF * 255);
              dst[i] = ((outA << 24) | (outB << 16) | (outG << 8) | outR) >>> 0;
            }
          }
        }
      }

      if (this.hasOnionPixels && this.onionImageData) {
        this.onionCtx.putImageData(this.onionImageData, 0, 0);
      }
    }

    if (!this.hasOnionPixels) return;

    ctx.save();
    ctx.imageSmoothingEnabled = false;
    ctx.drawImage(this.onionCanvas, drawX, drawY, drawW, drawH);
    if (this.tiledMode !== "off" && this.tiledOpacity > 0) {
      ctx.globalAlpha = this.tiledOpacity / 100;
      for (const t of getSurroundingTileOffsets(
        this.tiledMode,
        this.tiledGridSize
      )) {
        ctx.drawImage(
          this.onionCanvas,
          drawX + t.tx * drawW,
          drawY + t.ty * drawH,
          drawW,
          drawH
        );
      }
    }
    ctx.restore();
  }

  private renderOffCanvasReveal(
    ctx: CanvasRenderingContext2D,
    state: DocumentState,
    docW: number,
    docH: number,
    drawX: number,
    drawY: number,
    drawW: number,
    drawH: number,
    bgRgb: [number, number, number]
  ): void {
    const viewMinX = Math.floor(-drawX / this.zoom) - 1;
    const viewMinY = Math.floor(-drawY / this.zoom) - 1;
    const viewMaxX = Math.ceil((this.viewWidth - drawX) / this.zoom) + 1;
    const viewMaxY = Math.ceil((this.viewHeight - drawY) / this.zoom) + 1;
    const partialKey = `${viewMinX},${viewMinY},${viewMaxX},${viewMaxY}`;

    const needsRebuild =
      this.needsOffCanvasComposite ||
      (this.overscanIsPartial && partialKey !== this.overscanPartialKey);

    if (needsRebuild) {
      this.needsOffCanvasComposite = false;
      this.overscanBounds = null;
      this.overscanIsPartial = false;
      this.overscanPartialKey = "";

      const overrides = evaluateTimelineOverrides(state.timeline);
      let minX = 0;
      let minY = 0;
      let maxX = docW;
      let maxY = docH;

      const scanBounds = (
        nodes: DocumentNode[],
        parentDx: number,
        parentDy: number,
        parentOpacity: number,
        padLeft: number,
        padTop: number,
        padRight: number,
        padBottom: number
      ): boolean => {
        let foundVisible = false;
        let i = 0;
        while (i < nodes.length) {
          const base = nodes[i];
          let j = i + 1;
          while (j < nodes.length && nodes[j].maskMode !== "normal") {
            j++;
          }

          const ov = overrides.get(base.id);
          const ownOpacity =
            ov?.opacityOverride !== undefined ? ov.opacityOverride : base.opacity / 100;
          const effOpacity = parentOpacity * ownOpacity;
          if (ov?.hiddenByTimeline || !base.visible || effOpacity <= 0) {
            i = j;
            continue;
          }

          const fxPad = computeFxPadding(base.fx);
          const nPadL = padLeft + fxPad.left;
          const nPadT = padTop + fxPad.top;
          const nPadR = padRight + fxPad.right;
          const nPadB = padBottom + fxPad.bottom;
          const dx = parentDx + (ov?.dx ?? 0);
          const dy = parentDy + (ov?.dy ?? 0);

          if (base.kind === "folder") {
            const hasVisibleChild = scanBounds(
              base.children,
              dx,
              dy,
              effOpacity,
              nPadL,
              nPadT,
              nPadR,
              nPadB
            );
            if (hasVisibleChild) foundVisible = true;
          } else {
            foundVisible = true;
            const lx0 = (base.overscan ? -base.overscan.offsetX : 0) + dx - nPadL;
            const ly0 = (base.overscan ? -base.overscan.offsetY : 0) + dy - nPadT;
            const lx1 =
              (base.overscan ? -base.overscan.offsetX + base.overscan.width : docW) +
              dx +
              nPadR;
            const ly1 =
              (base.overscan ? -base.overscan.offsetY + base.overscan.height : docH) +
              dy +
              nPadB;
            if (lx0 < minX) minX = lx0;
            if (ly0 < minY) minY = ly0;
            if (lx1 > maxX) maxX = lx1;
            if (ly1 > maxY) maxY = ly1;
          }

          // Include attached visible mask nodes when scanning bounds for erase/alpha-mask or clip
          for (let k = i + 1; k < j; k++) {
            const m = nodes[k];
            const mOv = overrides.get(m.id);
            const mOwnOpacity =
              mOv?.opacityOverride !== undefined ? mOv.opacityOverride : m.opacity / 100;
            const mEffOpacity = parentOpacity * mOwnOpacity;
            if (mOv?.hiddenByTimeline || !m.visible || mEffOpacity <= 0) continue;
            if (m.maskMode === "clip") continue;

            const mFxPad = computeFxPadding(m.fx);
            const mDx = parentDx + (mOv?.dx ?? 0);
            const mDy = parentDy + (mOv?.dy ?? 0);
            if (m.kind === "folder") {
              scanBounds(
                m.children,
                mDx,
                mDy,
                mEffOpacity,
                padLeft + mFxPad.left,
                padTop + mFxPad.top,
                padRight + mFxPad.right,
                padBottom + mFxPad.bottom
              );
            } else {
              const mx0 = (m.overscan ? -m.overscan.offsetX : 0) + mDx - padLeft - mFxPad.left;
              const my0 = (m.overscan ? -m.overscan.offsetY : 0) + mDy - padTop - mFxPad.top;
              const mx1 =
                (m.overscan ? -m.overscan.offsetX + m.overscan.width : docW) +
                mDx +
                padRight +
                mFxPad.right;
              const my1 =
                (m.overscan ? -m.overscan.offsetY + m.overscan.height : docH) +
                mDy +
                padBottom +
                mFxPad.bottom;
              if (mx0 < minX) minX = mx0;
              if (my0 < minY) minY = my0;
              if (mx1 > maxX) maxX = mx1;
              if (my1 > maxY) maxY = my1;
            }
          }

          i = j;
        }
        return foundVisible;
      };
      scanBounds(state.nodes, 0, 0, 1, 0, 0, 0, 0);

      // Nothing visible extends outside the canvas bounds on this frame; skip off-canvas compositing.
      const hasOutside = minX < 0 || minY < 0 || maxX > docW || maxY > docH;
      if (!hasOutside) return;

      const fullW = maxX - minX;
      const fullH = maxY - minY;
      const useFullCache = fullW * fullH <= 2048 * 2048;

      const rMinX = useFullCache ? minX : Math.max(viewMinX, minX);
      const rMinY = useFullCache ? minY : Math.max(viewMinY, minY);
      const rMaxX = useFullCache ? maxX : Math.min(viewMaxX, maxX);
      const rMaxY = useFullCache ? maxY : Math.min(viewMaxY, maxY);
      const rW = rMaxX - rMinX;
      const rH = rMaxY - rMinY;
      if (rW <= 0 || rH <= 0 || rW * rH > 2048 * 2048) return;

      const shiftedOverrides = new Map<string, TimelineNodeOverride>();
      const mapSingleNode = (
        n: DocumentNode,
        parentDx: number,
        parentDy: number,
        parentOpacity: number
      ): DocumentNode | null => {
        const ov = overrides.get(n.id);
        const ownOpacity =
          ov?.opacityOverride !== undefined ? ov.opacityOverride : n.opacity / 100;
        const effOpacity = parentOpacity * ownOpacity;
        if (ov?.hiddenByTimeline || !n.visible || effOpacity <= 0) return null;

        const effDx = parentDx + (ov?.dx ?? 0);
        const effDy = parentDy + (ov?.dy ?? 0);
        if (ov) {
          shiftedOverrides.set(n.id, { ...ov, dx: 0, dy: 0 });
        }
        if (n.kind === "folder") {
          const children = mapTree(n.children, effDx, effDy, effOpacity);
          if (children.length === 0) return null;
          const f: FolderNode = { ...n, children };
          return f;
        }

        const u = buildUnifiedLayerBuffer(n.pixels, n.overscan, docW, docH);
        const buf = new Uint32Array(rW * rH);
        const uLeft = u.minX + effDx;
        const uTop = u.minY + effDy;
        const copyMinX = Math.max(rMinX, uLeft);
        const copyMinY = Math.max(rMinY, uTop);
        const copyMaxX = Math.min(rMaxX, uLeft + u.width);
        const copyMaxY = Math.min(rMaxY, uTop + u.height);
        const copyW = copyMaxX - copyMinX;
        if (copyW > 0 && copyMaxY > copyMinY) {
          for (let y = copyMinY; y < copyMaxY; y++) {
            const srcStart = (y - uTop) * u.width + (copyMinX - uLeft);
            const dstStart = (y - rMinY) * rW + (copyMinX - rMinX);
            buf.set(u.pixels.subarray(srcStart, srcStart + copyW), dstStart);
          }
        }
        const l: LayerNode = { ...n, pixels: buf, overscan: undefined };
        return l;
      };

      const mapTree = (
        nodes: DocumentNode[],
        parentDx: number,
        parentDy: number,
        parentOpacity: number
      ): DocumentNode[] => {
        const result: DocumentNode[] = [];
        let i = 0;
        while (i < nodes.length) {
          const base = nodes[i];
          let j = i + 1;
          while (j < nodes.length && nodes[j].maskMode !== "normal") {
            j++;
          }

          const mappedBase = mapSingleNode(base, parentDx, parentDy, parentOpacity);
          if (!mappedBase) {
            // Mirror compositeNodeTree: a hidden base skips its attached mask nodes.
            i = j;
            continue;
          }
          result.push(mappedBase);

          for (let k = i + 1; k < j; k++) {
            const mappedMask = mapSingleNode(nodes[k], parentDx, parentDy, parentOpacity);
            if (mappedMask) {
              result.push(mappedMask);
            }
          }
          i = j;
        }
        return result;
      };

      const tempNodes = mapTree(state.nodes, 0, 0, 1);

      if (
        this.overscanCanvas.width !== rW ||
        this.overscanCanvas.height !== rH ||
        !this.overscanImageData
      ) {
        this.overscanCanvas.width = rW;
        this.overscanCanvas.height = rH;
        this.overscanImageData = this.overscanCtx.createImageData(rW, rH);
        this.overscanBuffer = new Uint32Array(this.overscanImageData.data.buffer);
      }
      this.overscanBuffer.fill(0);
      compositeNodeTree(
        tempNodes,
        this.overscanBuffer,
        rW,
        rH,
        1,
        shiftedOverrides
      );
      this.overscanCtx.putImageData(this.overscanImageData, 0, 0);

      this.overscanBounds = { minX: rMinX, minY: rMinY, w: rW, h: rH };
      this.overscanIsPartial = !useFullCache;
      if (!useFullCache) {
        this.overscanPartialKey = partialKey;
      }
    }

    const bounds = this.overscanBounds;
    if (!bounds) return;

    ctx.save();
    ctx.imageSmoothingEnabled = false;
    ctx.drawImage(
      this.overscanCanvas,
      drawX + bounds.minX * this.zoom,
      drawY + bounds.minY * this.zoom,
      bounds.w * this.zoom,
      bounds.h * this.zoom
    );

    ctx.fillStyle = `rgba(${bgRgb[0]}, ${bgRgb[1]}, ${bgRgb[2]}, 0.5)`;
    if (drawY > 0) ctx.fillRect(0, 0, this.viewWidth, drawY);
    if (drawY + drawH < this.viewHeight) {
      ctx.fillRect(0, drawY + drawH, this.viewWidth, this.viewHeight - (drawY + drawH));
    }
    if (drawX > 0) ctx.fillRect(0, drawY, drawX, drawH);
    if (drawX + drawW < this.viewWidth) {
      ctx.fillRect(drawX + drawW, drawY, this.viewWidth - (drawX + drawW), drawH);
    }
    ctx.restore();
  }

  private renderTransformBox(
    ctx: CanvasRenderingContext2D,
    drawX: number,
    drawY: number,
    tr: TransformOverlayState
  ): void {
    // Specialized Distort (projective quad) overlay
    if (tr.mode === "distort" && tr.quad) {
      const q = tr.quad;
      const sc = (p: { x: number; y: number }): [number, number] => [
        drawX + p.x * this.zoom,
        drawY + p.y * this.zoom,
      ];
      const nw = sc(q.nw);
      const ne = sc(q.ne);
      const se = sc(q.se);
      const sw = sc(q.sw);
      const mid = (a: [number, number], b: [number, number]): [number, number] => [
        (a[0] + b[0]) * 0.5,
        (a[1] + b[1]) * 0.5,
      ];
      const n = mid(nw, ne);
      const e = mid(ne, se);
      const s = mid(se, sw);
      const wPt = mid(sw, nw);

      ctx.save();
      ctx.beginPath();
      ctx.rect(0, 0, this.canvas.clientWidth, this.canvas.clientHeight);
      ctx.moveTo(nw[0], nw[1]);
      ctx.lineTo(ne[0], ne[1]);
      ctx.lineTo(se[0], se[1]);
      ctx.lineTo(sw[0], sw[1]);
      ctx.closePath();
      ctx.fillStyle = "rgba(0, 0, 0, 0.38)";
      ctx.fill("evenodd");

      ctx.strokeStyle = "#4f8ff7";
      ctx.lineWidth = 1.5;
      ctx.beginPath();
      ctx.moveTo(nw[0], nw[1]);
      ctx.lineTo(ne[0], ne[1]);
      ctx.lineTo(se[0], se[1]);
      ctx.lineTo(sw[0], sw[1]);
      ctx.closePath();
      ctx.stroke();

      // Subtle perspective diagonals
      ctx.save();
      ctx.strokeStyle = "rgba(79, 143, 247, 0.35)";
      ctx.lineWidth = 1;
      ctx.setLineDash([4, 4]);
      ctx.beginPath();
      ctx.moveTo(nw[0], nw[1]);
      ctx.lineTo(se[0], se[1]);
      ctx.moveTo(ne[0], ne[1]);
      ctx.lineTo(sw[0], sw[1]);
      ctx.stroke();
      ctx.restore();

      // Edge midpoint handles (smaller squares)
      const es = 6;
      for (const [hx, hy] of [n, e, s, wPt]) {
        ctx.fillStyle = "#ffffff";
        ctx.strokeStyle = "#4f8ff7";
        ctx.lineWidth = 1.25;
        ctx.fillRect(hx - es / 2, hy - es / 2, es, es);
        ctx.strokeRect(hx - es / 2, hy - es / 2, es, es);
      }

      // Corner distort handles (accent diamonds/squares)
      const cs = 8;
      for (const [hx, hy] of [nw, ne, se, sw]) {
        ctx.fillStyle = "#ffffff";
        ctx.strokeStyle = "#38bdf8";
        ctx.lineWidth = 1.75;
        ctx.fillRect(hx - cs / 2, hy - cs / 2, cs, cs);
        ctx.strokeRect(hx - cs / 2, hy - cs / 2, cs, cs);
      }
      ctx.restore();
      return;
    }

    // Specialized Warp (bicubic Bezier patch mesh) overlay
    if (tr.mode === "warp" && tr.warp) {
      const mesh = tr.warp;
      const sx = (x: number) => drawX + x * this.zoom;
      const sy = (y: number) => drawY + y * this.zoom;
      const cp = new Float64Array(32);
      const pt = { x: 0, y: 0 };
      const stride = mesh.cols + 1;

      ctx.save();

      // Dim outside the curved outer boundary of the warp mesh
      const edgeSteps = 16;
      ctx.beginPath();
      ctx.rect(0, 0, this.canvas.clientWidth, this.canvas.clientHeight);
      let moved = false;
      const tracePoint = (x: number, y: number) => {
        if (!moved) {
          ctx.moveTo(sx(x), sy(y));
          moved = true;
        } else {
          ctx.lineTo(sx(x), sy(y));
        }
      };
      // Top edge (left -> right)
      for (let ci = 0; ci < mesh.cols; ci++) {
        getWarpPatchControlPoints(mesh, ci, 0, cp);
        for (let k = ci === 0 ? 0 : 1; k <= edgeSteps; k++) {
          evalWarpPatch(cp, k / edgeSteps, 0, pt);
          tracePoint(pt.x, pt.y);
        }
      }
      // Right edge (top -> bottom)
      for (let ri = 0; ri < mesh.rows; ri++) {
        getWarpPatchControlPoints(mesh, mesh.cols - 1, ri, cp);
        for (let k = 1; k <= edgeSteps; k++) {
          evalWarpPatch(cp, 1, k / edgeSteps, pt);
          tracePoint(pt.x, pt.y);
        }
      }
      // Bottom edge (right -> left)
      for (let ci = mesh.cols - 1; ci >= 0; ci--) {
        getWarpPatchControlPoints(mesh, ci, mesh.rows - 1, cp);
        for (let k = 1; k <= edgeSteps; k++) {
          evalWarpPatch(cp, 1 - k / edgeSteps, 1, pt);
          tracePoint(pt.x, pt.y);
        }
      }
      // Left edge (bottom -> top)
      for (let ri = mesh.rows - 1; ri >= 0; ri--) {
        getWarpPatchControlPoints(mesh, 0, ri, cp);
        for (let k = 1; k < edgeSteps; k++) {
          evalWarpPatch(cp, 0, 1 - k / edgeSteps, pt);
          tracePoint(pt.x, pt.y);
        }
      }
      ctx.closePath();
      ctx.fillStyle = "rgba(0, 0, 0, 0.38)";
      ctx.fill("evenodd");

      // Classic Photoshop subtle 3x3 internal guide lines when grid is 1x1
      if (mesh.cols === 1 && mesh.rows === 1) {
        getWarpPatchControlPoints(mesh, 0, 0, cp);
        ctx.strokeStyle = "rgba(255, 255, 255, 0.3)";
        ctx.lineWidth = 1;
        for (const frac of [1 / 3, 2 / 3]) {
          ctx.beginPath();
          for (let k = 0; k <= 20; k++) {
            evalWarpPatch(cp, frac, k / 20, pt);
            if (k === 0) ctx.moveTo(sx(pt.x), sy(pt.y));
            else ctx.lineTo(sx(pt.x), sy(pt.y));
          }
          ctx.stroke();

          ctx.beginPath();
          for (let k = 0; k <= 20; k++) {
            evalWarpPatch(cp, k / 20, frac, pt);
            if (k === 0) ctx.moveTo(sx(pt.x), sy(pt.y));
            else ctx.lineTo(sx(pt.x), sy(pt.y));
          }
          ctx.stroke();
        }
      }

      // Draw exact cubic Bezier patch edges
      for (let ri = 0; ri <= mesh.rows; ri++) {
        const isBorder = ri === 0 || ri === mesh.rows;
        ctx.strokeStyle = isBorder ? "#4f8ff7" : "rgba(96, 165, 250, 0.72)";
        ctx.lineWidth = isBorder ? 1.5 : 1.1;
        for (let ci = 0; ci < mesh.cols; ci++) {
          const n0 = mesh.nodes[ri * stride + ci];
          const n1 = mesh.nodes[ri * stride + ci + 1];
          const c1x = n0.x + (n0.outX ? n0.outX.x : (n1.x - n0.x) / 3);
          const c1y = n0.y + (n0.outX ? n0.outX.y : (n1.y - n0.y) / 3);
          const c2x = n1.x + (n1.inX ? n1.inX.x : (n0.x - n1.x) / 3);
          const c2y = n1.y + (n1.inX ? n1.inX.y : (n0.y - n1.y) / 3);
          ctx.beginPath();
          ctx.moveTo(sx(n0.x), sy(n0.y));
          ctx.bezierCurveTo(
            sx(c1x), sy(c1y),
            sx(c2x), sy(c2y),
            sx(n1.x), sy(n1.y)
          );
          ctx.stroke();
        }
      }

      for (let ci = 0; ci <= mesh.cols; ci++) {
        const isBorder = ci === 0 || ci === mesh.cols;
        ctx.strokeStyle = isBorder ? "#4f8ff7" : "rgba(96, 165, 250, 0.72)";
        ctx.lineWidth = isBorder ? 1.5 : 1.1;
        for (let ri = 0; ri < mesh.rows; ri++) {
          const n0 = mesh.nodes[ri * stride + ci];
          const n1 = mesh.nodes[(ri + 1) * stride + ci];
          const c1x = n0.x + (n0.outY ? n0.outY.x : (n1.x - n0.x) / 3);
          const c1y = n0.y + (n0.outY ? n0.outY.y : (n1.y - n0.y) / 3);
          const c2x = n1.x + (n1.inY ? n1.inY.x : (n0.x - n1.x) / 3);
          const c2y = n1.y + (n1.inY ? n1.inY.y : (n0.y - n1.y) / 3);
          ctx.beginPath();
          ctx.moveTo(sx(n0.x), sy(n0.y));
          ctx.bezierCurveTo(
            sx(c1x), sy(c1y),
            sx(c2x), sy(c2y),
            sx(n1.x), sy(n1.y)
          );
          ctx.stroke();
        }
      }

      // Draw tangent handle stems & dots
      const hKeys: Array<"inX" | "outX" | "inY" | "outY"> = [
        "inX",
        "outX",
        "inY",
        "outY",
      ];
      for (let i = 0; i < mesh.nodes.length; i++) {
        const node = mesh.nodes[i];
        const nx = sx(node.x);
        const ny = sy(node.y);
        for (const key of hKeys) {
          const h = node[key];
          if (!h) continue;
          const hx = sx(node.x + h.x);
          const hy = sy(node.y + h.y);
          const isActiveHandle =
            mesh.activeHandle?.nodeIndex === i && mesh.activeHandle.key === key;
          ctx.strokeStyle = isActiveHandle
            ? "#38bdf8"
            : "rgba(147, 197, 253, 0.85)";
          ctx.lineWidth = isActiveHandle ? 1.5 : 1;
          ctx.beginPath();
          ctx.moveTo(nx, ny);
          ctx.lineTo(hx, hy);
          ctx.stroke();

          ctx.fillStyle = isActiveHandle ? "#38bdf8" : "#ffffff";
          ctx.strokeStyle = isActiveHandle ? "#0284c7" : "#4f8ff7";
          ctx.lineWidth = 1.4;
          ctx.beginPath();
          ctx.arc(hx, hy, isActiveHandle ? 4.5 : 3.5, 0, Math.PI * 2);
          ctx.fill();
          ctx.stroke();
        }
      }

      // Draw Bezier mesh nodes
      for (let i = 0; i < mesh.nodes.length; i++) {
        const node = mesh.nodes[i];
        const nx = sx(node.x);
        const ny = sy(node.y);
        const isActive = mesh.activeNodeIndex === i;
        const ns = isActive ? 9 : 8;
        ctx.fillStyle = isActive ? "#38bdf8" : "#ffffff";
        ctx.strokeStyle = isActive ? "#0369a1" : "#2563eb";
        ctx.lineWidth = 1.6;
        ctx.fillRect(nx - ns / 2, ny - ns / 2, ns, ns);
        ctx.strokeRect(nx - ns / 2, ny - ns / 2, ns, ns);
      }

      ctx.restore();
      return;
    }

    const rad = (tr.angleDeg * Math.PI) / 180;
    const cos = Math.cos(rad);
    const sin = Math.sin(rad);
    const shX = Math.tan((tr.skewXDeg * Math.PI) / 180);
    const shY = Math.tan((tr.skewYDeg * Math.PI) / 180);

    const cxDoc = tr.x + tr.width / 2;
    const cyDoc = tr.y + tr.height / 2;
    const oxDoc = (tr.anchorRatioX - 0.5) * tr.width;
    const oyDoc = (tr.anchorRatioY - 0.5) * tr.height;
    const axScreen = drawX + (cxDoc + oxDoc * cos - oyDoc * sin) * this.zoom;
    const ayScreen = drawY + (cyDoc + oxDoc * sin + oyDoc * cos) * this.zoom;

    const toScreen = (lx: number, ly: number): [number, number] => {
      const lxRel = (lx - tr.anchorRatioX) * tr.width * this.zoom;
      const lyRel = (ly - tr.anchorRatioY) * tr.height * this.zoom;
      const sx = lxRel + shX * lyRel;
      const sy = lyRel + shY * lxRel;
      return [
        axScreen + sx * cos - sy * sin,
        ayScreen + sx * sin + sy * cos,
      ];
    };

    const nw = toScreen(0, 0);
    const ne = toScreen(1, 0);
    const se = toScreen(1, 1);
    const sw = toScreen(0, 1);
    const n = toScreen(0.5, 0);
    const e = toScreen(1, 0.5);
    const s = toScreen(0.5, 1);
    const wPt = toScreen(0, 0.5);

    ctx.save();

    // Isolate transform area by dimming everything outside the quad (keeps pixel edges unobstructed)
    ctx.beginPath();
    ctx.rect(0, 0, this.canvas.clientWidth, this.canvas.clientHeight);
    ctx.moveTo(nw[0], nw[1]);
    ctx.lineTo(ne[0], ne[1]);
    ctx.lineTo(se[0], se[1]);
    ctx.lineTo(sw[0], sw[1]);
    ctx.closePath();
    ctx.fillStyle = "rgba(0, 0, 0, 0.38)";
    ctx.fill("evenodd");

    // 8 resize handles
    const hs = 7;
    const pts = [nw, n, ne, e, se, s, sw, wPt];
    for (const [hx, hy] of pts) {
      ctx.fillStyle = "#ffffff";
      ctx.strokeStyle = "#4f8ff7";
      ctx.lineWidth = 1.5;
      ctx.fillRect(hx - hs / 2, hy - hs / 2, hs, hs);
      ctx.strokeRect(hx - hs / 2, hy - hs / 2, hs, hs);
    }

    // Outward unit directions for rotation & skew handles
    const outwardHandle = (
      base: [number, number],
      lxOut: number,
      lyOut: number,
      dist: number
    ): [number, number] => {
      const pOut = toScreen(lxOut, lyOut);
      const dx = pOut[0] - base[0];
      const dy = pOut[1] - base[1];
      const len = Math.hypot(dx, dy) || 1;
      return [base[0] + (dx / len) * dist, base[1] + (dy / len) * dist];
    };

    // Rotation stem & circular handle above top-center (24px badge)
    const badgeRadius = 12;
    const badgeDist = 28;
    const rotPt = outwardHandle(n, 0.5, -0.2, badgeDist);
    ctx.strokeStyle = "#4f8ff7";
    ctx.lineWidth = 1.5;
    ctx.beginPath();
    ctx.moveTo(n[0], n[1]);
    ctx.lineTo(rotPt[0], rotPt[1]);
    ctx.stroke();

    ctx.fillStyle = "#ffffff";
    ctx.strokeStyle = "#4f8ff7";
    ctx.lineWidth = 1.75;
    ctx.beginPath();
    ctx.arc(rotPt[0], rotPt[1], badgeRadius, 0, Math.PI * 2);
    ctx.fill();
    ctx.stroke();

    // Circular arrow icon inside rotation handle
    ctx.strokeStyle = "#1e1e24";
    ctx.fillStyle = "#1e1e24";
    ctx.lineWidth = 1.75;
    ctx.beginPath();
    ctx.arc(rotPt[0], rotPt[1], 6, -Math.PI * 0.8, Math.PI * 0.55);
    ctx.stroke();
    const arrowAngle = Math.PI * 0.55;
    const ax = rotPt[0] + Math.cos(arrowAngle) * 6;
    const ay = rotPt[1] + Math.sin(arrowAngle) * 6;
    ctx.beginPath();
    ctx.moveTo(ax - 3.5, ay - 2);
    ctx.lineTo(ax + 1.5, ay + 2.5);
    ctx.lineTo(ax + 3, ay - 3);
    ctx.closePath();
    ctx.fill();

    // Skew handles: circular badges with skewed parallelogram icons
    const drawSkewBadge = (pt: [number, number], axis: "x" | "y") => {
      ctx.fillStyle = "#ffffff";
      ctx.strokeStyle = "#eab308";
      ctx.lineWidth = 1.75;
      ctx.beginPath();
      ctx.arc(pt[0], pt[1], badgeRadius, 0, Math.PI * 2);
      ctx.fill();
      ctx.stroke();

      ctx.strokeStyle = "#1e1e24";
      ctx.fillStyle = "rgba(250, 204, 21, 0.45)";
      ctx.lineWidth = 1.5;
      ctx.beginPath();
      if (axis === "x") {
        // Horizontally skewed rectangle
        ctx.moveTo(pt[0] - 3, pt[1] - 4.5);
        ctx.lineTo(pt[0] + 6, pt[1] - 4.5);
        ctx.lineTo(pt[0] + 3, pt[1] + 4.5);
        ctx.lineTo(pt[0] - 6, pt[1] + 4.5);
      } else {
        // Vertically skewed rectangle
        ctx.moveTo(pt[0] - 4.5, pt[1] - 3);
        ctx.lineTo(pt[0] + 4.5, pt[1] - 6);
        ctx.lineTo(pt[0] + 4.5, pt[1] + 3);
        ctx.lineTo(pt[0] - 4.5, pt[1] + 6);
      }
      ctx.closePath();
      ctx.fill();
      ctx.stroke();
    };

    if (!tr.hideSkew) {
      const skewBottomPt = outwardHandle(s, 0.5, 1.2, badgeDist);
      ctx.strokeStyle = "rgba(234, 179, 8, 0.85)";
      ctx.lineWidth = 1.5;
      ctx.beginPath();
      ctx.moveTo(s[0], s[1]);
      ctx.lineTo(skewBottomPt[0], skewBottomPt[1]);
      ctx.stroke();
      drawSkewBadge(skewBottomPt, "x");

      const skewRightPt = outwardHandle(e, 1.2, 0.5, badgeDist);
      ctx.strokeStyle = "rgba(234, 179, 8, 0.85)";
      ctx.lineWidth = 1.5;
      ctx.beginPath();
      ctx.moveTo(e[0], e[1]);
      ctx.lineTo(skewRightPt[0], skewRightPt[1]);
      ctx.stroke();
      drawSkewBadge(skewRightPt, "y");
    }

    // Draggable anchor / pivot point
    ctx.fillStyle = "rgba(30, 30, 35, 0.85)";
    ctx.strokeStyle = "#4f8ff7";
    ctx.lineWidth = 1.5;
    ctx.beginPath();
    ctx.arc(axScreen, ayScreen, 5, 0, Math.PI * 2);
    ctx.fill();
    ctx.stroke();

    ctx.strokeStyle = "#ffffff";
    ctx.lineWidth = 1.25;
    ctx.beginPath();
    ctx.moveTo(axScreen - 7, ayScreen);
    ctx.lineTo(axScreen + 7, ayScreen);
    ctx.moveTo(axScreen, ayScreen - 7);
    ctx.lineTo(axScreen, ayScreen + 7);
    ctx.stroke();

    ctx.restore();
  }

  private updateEyedropperSideFromEvent(e: PointerEvent): void {
    // Positive tiltX = pen top tilts right (right-handed) -> show loupe on the left.
    // Negative tiltX = pen top tilts left (left-handed) -> show loupe on the right.
    let tiltX = e.tiltX;
    if (
      tiltX === 0 &&
      "altitudeAngle" in e &&
      "azimuthAngle" in e &&
      typeof (e as PointerEvent & { altitudeAngle?: number }).altitudeAngle ===
        "number" &&
      typeof (e as PointerEvent & { azimuthAngle?: number }).azimuthAngle ===
        "number"
    ) {
      const alt = (e as PointerEvent & { altitudeAngle: number }).altitudeAngle;
      const azm = (e as PointerEvent & { azimuthAngle: number }).azimuthAngle;
      if (alt < Math.PI / 2 - 0.08) {
        tiltX = Math.cos(azm) * ((Math.PI / 2 - alt) * (180 / Math.PI));
      }
    }

    if (tiltX <= -5) {
      this.eyedropperSide = "right";
    } else if (tiltX >= 5) {
      this.eyedropperSide = "left";
    }
  }

  private renderEyedropperLoupe(
    ctx: CanvasRenderingContext2D,
    docW: number,
    docH: number,
    primaryColor: number
  ): void {
    const useRaw = this.isTemporaryTool
      ? this.isShiftDown
      : this.eyedropperMode === "raw" || this.isShiftDown;
    const state = this.hub.doc.getState();
    const activeNode = useRaw ? this.hub.doc.getActiveNode() : null;
    const hasRefs =
      state.references.length > 0 && this.hub.registry.isLoaded("mod-refboard");
    const onRefReady = () => this.scheduleRender();
    const refDocX = (px: number) =>
      this.flipReferences || !this.flipViewX
        ? px + 0.5
        : docW - (px + 0.5);
    const refDocY = (py: number) =>
      this.flipReferences || !this.flipViewY
        ? py + 0.5
        : docH - (py + 0.5);

    const sampleAt = (px: number, py: number): number => {
      const pt =
        this.tiledMode !== "off"
          ? wrapTilePoint(px, py, docW, docH, this.tiledMode)
          : { x: px, y: py };
      const sx = pt.x;
      const sy = pt.y;
      const inCanvas = sx >= 0 && sy >= 0 && sx < docW && sy < docH;
      const canvasPx = inCanvas ? (this.compositeBuffer[sy * docW + sx] ?? 0) : 0;

      if (useRaw) {
        const rawPx = inCanvas
          ? sampleRawLayerPixel(state.nodes, activeNode, docW, docH, sx, sy)
          : 0;
        if (((rawPx >>> 24) & 0xff) > 0) return rawPx;
        return hasRefs
          ? sampleReferenceColorAt(state.references, refDocX(px), refDocY(py), onRefReady)
          : 0;
      }

      if (hasRefs) {
        const refPx = sampleReferenceColorAt(
          state.references,
          refDocX(px),
          refDocY(py),
          onRefReady
        );
        const refAlpha = (refPx >>> 24) & 0xff;
        if (refAlpha === 255) return refPx;
        if (refAlpha > 0) {
          return ((canvasPx >>> 24) & 0xff) > 0
            ? blendPackedPixel(canvasPx, refPx, "normal")
            : refPx;
        }
      }
      return canvasPx;
    };

    const outerR = 38;
    const innerR = 25;
    const pillW = useRaw ? 84 : 64;
    const pillH = 20;
    const pillGap = 8;
    const isLeft = this.eyedropperSide === "left";
    const cx = isLeft
      ? Math.max(
          outerR + pillW + pillGap + 8,
          Math.min(this.viewWidth - outerR - 8, Math.round(this.mouseViewX - 46))
        )
      : Math.max(
          outerR + 8,
          Math.min(
            this.viewWidth - outerR - pillW - pillGap - 8,
            Math.round(this.mouseViewX + 46)
          )
        );
    const cy = Math.max(
      outerR + 8,
      Math.min(this.viewHeight - outerR - 8, Math.round(this.mouseViewY - 42))
    );

    const sampledColor = sampleAt(this.cursorPx, this.cursorPy);
    const [pr, pg, pb, pa] = unpackRgba(primaryColor);
    const [sr, sg, sb, sa] = unpackRgba(sampledColor);

    ctx.save();

    // Outer comparison ring: top = current primary color, bottom = hovered sample color
    const drawHalfRing = (
      startAngle: number,
      endAngle: number,
      r: number,
      g: number,
      b: number,
      a: number
    ) => {
      ctx.save();
      ctx.beginPath();
      ctx.arc(cx, cy, outerR, startAngle, endAngle);
      ctx.arc(cx, cy, innerR, endAngle, startAngle, true);
      ctx.closePath();
      ctx.clip();
      if (this.checkerPattern) {
        ctx.fillStyle = this.checkerPattern;
        ctx.fillRect(cx - outerR, cy - outerR, outerR * 2, outerR * 2);
      }
      ctx.fillStyle = `rgba(${r}, ${g}, ${b}, ${a / 255})`;
      ctx.fillRect(cx - outerR, cy - outerR, outerR * 2, outerR * 2);
      ctx.restore();
    };

    drawHalfRing(Math.PI, Math.PI * 2, pr, pg, pb, pa);
    drawHalfRing(0, Math.PI, sr, sg, sb, sa);

    // Center magnified pixel lens (5x5 neighborhood around cursorPx, cursorPy)
    ctx.save();
    ctx.beginPath();
    ctx.arc(cx, cy, innerR, 0, Math.PI * 2);
    ctx.clip();

    ctx.fillStyle = "#18181b";
    ctx.fillRect(cx - innerR, cy - innerR, innerR * 2, innerR * 2);

    const sampleRadius = 2;
    const gridCount = sampleRadius * 2 + 1;
    const cellSize = (innerR * 2) / gridCount;
    ctx.imageSmoothingEnabled = false;
    for (let dy = -sampleRadius; dy <= sampleRadius; dy++) {
      for (let dx = -sampleRadius; dx <= sampleRadius; dx++) {
        const px = this.cursorPx + dx;
        const py = this.cursorPy + dy;
        const col = sampleAt(px, py);
        const [cr, cg, cb, ca] = unpackRgba(col);
        if (ca === 0) continue;
        ctx.fillStyle = `rgba(${cr}, ${cg}, ${cb}, ${ca / 255})`;
        ctx.fillRect(
          cx + (dx - 0.5) * cellSize,
          cy + (dy - 0.5) * cellSize,
          Math.ceil(cellSize),
          Math.ceil(cellSize)
        );
      }
    }

    // Center target pixel outline inside lens
    ctx.strokeStyle = "rgba(0, 0, 0, 0.3)";
    ctx.lineWidth = 1;
    ctx.strokeRect(cx - cellSize / 2, cy - cellSize / 2, cellSize, cellSize);
    ctx.restore();

    // Uniform 30% black contour on outer ring, inner lens, and semicircle dividers
    ctx.strokeStyle = "rgba(0, 0, 0, 0.3)";
    ctx.lineWidth = 1;
    ctx.beginPath();
    ctx.arc(cx, cy, outerR, 0, Math.PI * 2);
    ctx.moveTo(cx + innerR, cy);
    ctx.arc(cx, cy, innerR, 0, Math.PI * 2);
    ctx.moveTo(cx - outerR, cy);
    ctx.lineTo(cx - innerR, cy);
    ctx.moveTo(cx + innerR, cy);
    ctx.lineTo(cx + outerR, cy);
    ctx.stroke();

    // Two color hex readout pills next to the ring (left or right depending on pen tilt)
    const currentHex = packedToHex(primaryColor).toUpperCase();
    const rawSampleText =
      sa === 0 ? "EMPTY" : packedToHex(sampledColor).toUpperCase();
    const sampleHex = useRaw ? `RAW ${rawSampleText}` : rawSampleText;
    const pillX = isLeft ? cx - outerR - pillGap - pillW : cx + outerR + pillGap;
    const drawCodePill = (py: number, hex: string, highlightRaw = false) => {
      ctx.fillStyle = "rgba(28, 28, 34, 0.92)";
      ctx.strokeStyle = highlightRaw
        ? "rgba(244, 114, 182, 0.75)"
        : "rgba(255, 255, 255, 0.16)";
      ctx.lineWidth = 1;
      ctx.beginPath();
      ctx.roundRect(pillX, py, pillW, pillH, 4);
      ctx.fill();
      ctx.stroke();

      ctx.fillStyle = highlightRaw ? "#fbcfe8" : "#f4f4f5";
      ctx.font = "600 10px ui-monospace, SFMono-Regular, Menlo, monospace";
      ctx.textAlign = "center";
      ctx.textBaseline = "middle";
      ctx.fillText(hex, pillX + pillW / 2, py + pillH / 2 + 0.5);
    };

    drawCodePill(cy - pillH - 2, currentHex, false);
    drawCodePill(cy + 2, sampleHex, useRaw);

    ctx.restore();
  }
}
