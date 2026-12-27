import { listen } from "@tauri-apps/api/event";
import {
  attachLabelScrub,
  buildUnifiedLayerBuffer,
  cloneLayerOverscan,
  cloneShapeItem,
  cloneShapeLayerData,
  cloneSmartObjectInstance,
  createSelectDropdown,
  CURSOR_CROSSHAIR,
  CURSOR_MOVE,
  CURSOR_ROTATE,
  ensureUnifiedBounds,
  extractWindowFromUnified,
  getLayerSelectionMask,
  getRotatedResizeCursor,
  getShapeItemBounds,
  getSymmetrySectorIndex,
  getSymmetryTransforms,
  isInputFocused,
  isPointInSymmetrySector,
  isSelectionPixelSet,
  isShapeLayer,
  isSmartObjectLayer,
  isTiledX,
  isTiledY,
  normalizeTiledMode,
  packRgba,
  rasterizeShapeLayerData,
  setIcon,
  showConfirmDialog,
  syncUnifiedToLayer,
  transformShapeItem,
  trimOpaquePixelBuffer,
  wrapTileCoord,
  wrapTilePoint,
  type Command,
  type GuideLine,
  type LayerNode,
  type SelectDropdownHandle,
  type LayerOverscan,
  type PackedColor,
  type PrymaHub,
  type PrymaModule,
  type ShapeItem,
  type ShapeLayerData,
  type ShapeVec2,
  type SmartObjectInstance,
  type SymmetrySource,
  type TiledMode,
  type ToolId,
  type TransformOverlayState,
  type UnifiedLayerBuffer,
  type ViewportPointerPayload,
  type ViewportTransform,
} from "../../core";
import {
  buildCrispStructure,
  buildRotSpriteBuffer,
  renderCrispRegion,
  resampleSmartBuffer,
  sampleBicubic,
  sampleBilinear,
  sampleRotSpriteMode,
  type CrispStructure,
  type RotSpriteBuffer,
} from "./rotSprite";

type TransformSamplingMode =
  | "crisp"
  | "rotsprite"
  | "nearest"
  | "bilinear"
  | "bicubic";

type HandleId = "nw" | "n" | "ne" | "e" | "se" | "s" | "sw" | "w";
type DragMode =
  | { kind: "move"; startX: number; startY: number; origX: number; origY: number }
  | {
      kind: "resize";
      handle: HandleId;
      origX: number;
      origY: number;
      origW: number;
      origH: number;
      anchorLocalX: number;
      anchorLocalY: number;
    }
  | { kind: "rotate"; startAngleRad: number; origAngleDeg: number }
  | { kind: "skewX"; startLocalX: number; origSkewXDeg: number; leverY: number }
  | { kind: "skewY"; startLocalY: number; origSkewYDeg: number; leverX: number }
  | { kind: "anchor"; startClientX: number; startClientY: number; moved: boolean };

interface TransformBranch {
  srcPixels: Uint32Array;
  rotCache: RotSpriteBuffer | null;
  crispCache: CrispStructure | null;
}

interface TransformLayerTarget {
  layerId: string;
  beforePixels: Uint32Array;
  beforeOverscan: LayerOverscan | undefined;
  /** Present when transforming a non-destructive vector shape layer directly */
  beforeShape?: ShapeLayerData;
  /** Present when transforming a non-destructive Smart Object instance directly */
  beforeSmart?: SmartObjectInstance;
  smartSrcPixels?: Uint32Array;
  smartSrcW?: number;
  smartSrcH?: number;
  smartRotCache?: RotSpriteBuffer | null;
  smartCrispCache?: CrispStructure | null;
  /** When set, only these shape item IDs inside the shape layer are transformed */
  selectedItemIds?: string[];
  /** When true, compositing respects the target layer's alpha lock (used by paste overlays). */
  respectAlphaLock?: boolean;
  baseUnified: UnifiedLayerBuffer;
  /** Branch 0 is always the primary sector; additional branches hold each mirrored sector's own pixels */
  branches: TransformBranch[];
}

interface ActiveTransform {
  targets: TransformLayerTarget[];
  symmetry: SymmetrySource | null;
  primarySector: number;
  docW: number;
  docH: number;
  origMinX: number;
  origMinY: number;
  srcW: number;
  srcH: number;
  x: number;
  y: number;
  width: number;
  height: number;
  angleDeg: number;
  skewXDeg: number;
  skewYDeg: number;
  flipX: boolean;
  flipY: boolean;
  anchorRatioX: number;
  anchorRatioY: number;
  aspectLocked: boolean;
  aspectRatio: number;
  scalePercent: number | null;
  /** True when transforming a single primitive in its own local rotated axes (skew disabled). */
  skewDisabled: boolean;
  /** Set when transforming a single primitive so move/rotate/scale/flip stay lossless. */
  singlePrimitiveItemId: string | null;
  /** Restored when cancelling a Smart Object transform so global raster mode isn't altered. */
  prevSamplingMode?: TransformSamplingMode;
  /** World center of the Smart Object when Free Transform opened (preserves prior Move placement). */
  smartOrigCenterW?: { x: number; y: number };
  /** Optional custom History command label on commit (e.g. "Paste into Layer"). */
  commitLabel?: string;
  /** Optional callback fired when the user cancels the active transform (Esc / X). */
  onCancel?: () => void;
}

function computeCyclicSpan(
  active: Uint8Array,
  counts: Uint32Array,
  size: number
): { min: number; max: number } | null {
  let activeCount = 0;
  for (let i = 0; i < size; i++) {
    if (active[i] !== 0) activeCount++;
  }
  if (activeCount === 0) return null;
  if (activeCount === size) return { min: 0, max: size - 1 };

  let bestGapLen = 0;
  let bestGapEnd = -1;
  let curLen = 0;
  for (let i = 0; i < size * 2; i++) {
    const idx = i % size;
    if (active[idx] === 0) {
      curLen++;
      if (curLen > bestGapLen && curLen < size) {
        bestGapLen = curLen;
        bestGapEnd = idx;
      }
    } else {
      curLen = 0;
    }
  }

  if (bestGapLen === 0 || bestGapEnd === -1) {
    return { min: 0, max: size - 1 };
  }

  const start = (bestGapEnd + 1) % size;
  const spanLen = size - bestGapLen;
  const end = start + spanLen - 1;
  if (end < size) {
    return { min: start, max: end };
  }

  let rightWeight = 0;
  let leftWeight = 0;
  for (let i = start; i < size; i++) rightWeight += counts[i];
  for (let i = 0; i <= end - size; i++) leftWeight += counts[i];
  if (leftWeight > rightWeight) {
    return { min: start - size, max: end - size };
  }
  return { min: start, max: end };
}

interface TransformSnapshot {
  x: number;
  y: number;
  width: number;
  height: number;
  angleDeg: number;
  skewXDeg: number;
  skewYDeg: number;
  flipX: boolean;
  flipY: boolean;
  anchorRatioX: number;
  anchorRatioY: number;
  scalePercent: number | null;
}

/**
 * Free Transform module (Cmd/Ctrl+T and auto-activate on paste):
 * supports pixel-accurate nearest-neighbor move, resize, rotate, snapping, and Undo/Redo.
 */
export class TransformModule implements PrymaModule {
  readonly id = "mod-transform";

  private hub!: PrymaHub;
  private active: ActiveTransform | null = null;
  private shapePromptOpen = false;
  private commitPromptOpen = false;
  private drag: DragMode | null = null;
  private localHistory: TransformSnapshot[] = [];
  private localHistoryIndex = -1;
  private lastUndoRedoAt = 0;
  private snapEnabled = true;
  private isShiftDown = false;
  private isAltDown = false;
  private lastInsideClickAt = 0;
  private lastInsideClickClientX = 0;
  private lastInsideClickClientY = 0;
  private activeTool: ToolId = "pencil";
  private transform: ViewportTransform = {
    panX: 0,
    panY: 0,
    zoom: 16,
    viewWidth: 0,
    viewHeight: 0,
  };
  private guides: GuideLine[] = [];
  private guidesVisible = true;
  private currentCursor = CURSOR_MOVE;

  private hudEl!: HTMLElement;
  private anchorTriggerBtn!: HTMLButtonElement;
  private readonly anchorTriggerDots: HTMLElement[] = [];
  private anchorPopoverEl: HTMLElement | null = null;
  private contextMenuEl: HTMLElement | null = null;
  private contextMenuCleanup: (() => void) | null = null;
  private snapCheckbox!: HTMLInputElement;
  private widthInput!: HTMLInputElement;
  private aspectLinkBtn!: HTMLButtonElement;
  private heightInput!: HTMLInputElement;
  private scaleInput!: HTMLInputElement;
  private angleInput!: HTMLInputElement;
  private sxGroupEl!: HTMLElement;
  private syGroupEl!: HTMLElement;
  private skewXInput!: HTMLInputElement;
  private skewYInput!: HTMLInputElement;
  private flipXBtn!: HTMLButtonElement;
  private flipYBtn!: HTMLButtonElement;
  private samplingMode: TransformSamplingMode = "crisp";
  private samplingDropdown!: SelectDropdownHandle<TransformSamplingMode>;
  private restoreBtn!: HTMLButtonElement;
  private readonly unsubscribers: Array<() => void> = [];

  init(hub: PrymaHub): void {
    this.hub = hub;
    this.mountHud();
    this.bindEvents();
  }

  dispose(): void {
    this.closeAnchorPopover();
    this.samplingDropdown?.close();
    if (this.active) {
      this.cancelTransform();
    }
    for (const unsub of this.unsubscribers) {
      unsub();
    }
    this.unsubscribers.length = 0;
    this.hudEl.remove();
  }

  private mountHud(): void {
    this.hudEl = document.createElement("div");
    this.hudEl.className = "pryma-transform-hud";
    this.hudEl.style.display = "none";
    this.hudEl.addEventListener("pointerdown", (e) => e.stopPropagation());
    this.hudEl.addEventListener("contextmenu", (e) => {
      e.preventDefault();
      e.stopPropagation();
    });

    this.anchorTriggerBtn = document.createElement("button");
    this.anchorTriggerBtn.type = "button";
    this.anchorTriggerBtn.className = "pryma-anchor-trigger";
    this.anchorTriggerBtn.title = "Transform anchor preset";
    for (let i = 0; i < 9; i++) {
      const dot = document.createElement("span");
      dot.className = "pryma-anchor-trigger-dot";
      this.anchorTriggerDots.push(dot);
      this.anchorTriggerBtn.appendChild(dot);
    }
    this.anchorTriggerBtn.addEventListener("click", (e) => {
      e.stopPropagation();
      const rect = this.anchorTriggerBtn.getBoundingClientRect();
      this.openAnchorPopover(rect.left, rect.top - 10);
    });

    const snapLabel = document.createElement("label");
    snapLabel.className = "pryma-option-check";
    snapLabel.title = "Snap to pixel grid, guides, and canvas edges";
    this.snapCheckbox = document.createElement("input");
    this.snapCheckbox.type = "checkbox";
    this.snapCheckbox.checked = this.snapEnabled;
    this.snapCheckbox.addEventListener("change", () => {
      this.snapEnabled = this.snapCheckbox.checked;
    });
    snapLabel.append(this.snapCheckbox, document.createTextNode("Snap"));

    const wGroup = document.createElement("label");
    wGroup.className = "pryma-option-group";
    const wLbl = document.createElement("span");
    wLbl.textContent = "W:";
    this.widthInput = document.createElement("input");
    this.widthInput.type = "number";
    this.widthInput.min = "1";
    this.widthInput.className = "pryma-transform-num";
    this.widthInput.title = "Width in pixels";
    this.widthInput.addEventListener("input", () =>
      this.applyDimensionInput("w", false)
    );
    this.widthInput.addEventListener("change", () =>
      this.applyDimensionInput("w", true)
    );
    attachLabelScrub(wLbl, this.widthInput, { dispatchChangeLive: false });
    wGroup.append(wLbl, this.widthInput, document.createTextNode("px"));

    this.aspectLinkBtn = document.createElement("button");
    this.aspectLinkBtn.type = "button";
    this.aspectLinkBtn.className = "pryma-option-btn pryma-transform-link-btn";
    this.aspectLinkBtn.title = "Lock current aspect ratio";
    setIcon(this.aspectLinkBtn, "unlink");
    this.aspectLinkBtn.addEventListener("click", () => {
      if (!this.active) return;
      this.active.aspectLocked = !this.active.aspectLocked;
      if (this.active.aspectLocked) {
        this.active.aspectRatio =
          this.active.width / Math.max(1e-6, this.active.height);
      }
      this.syncAspectLinkBtn();
    });

    const hGroup = document.createElement("label");
    hGroup.className = "pryma-option-group";
    const hLbl = document.createElement("span");
    hLbl.textContent = "H:";
    this.heightInput = document.createElement("input");
    this.heightInput.type = "number";
    this.heightInput.min = "1";
    this.heightInput.className = "pryma-transform-num";
    this.heightInput.title = "Height in pixels";
    this.heightInput.addEventListener("input", () =>
      this.applyDimensionInput("h", false)
    );
    this.heightInput.addEventListener("change", () =>
      this.applyDimensionInput("h", true)
    );
    attachLabelScrub(hLbl, this.heightInput, { dispatchChangeLive: false });
    hGroup.append(hLbl, this.heightInput, document.createTextNode("px"));

    const scaleGroup = document.createElement("label");
    scaleGroup.className = "pryma-option-group";
    const scaleLbl = document.createElement("span");
    scaleLbl.textContent = "Scale:";
    this.scaleInput = document.createElement("input");
    this.scaleInput.type = "number";
    this.scaleInput.min = "1";
    this.scaleInput.step = "1";
    this.scaleInput.placeholder = "—";
    this.scaleInput.className = "pryma-transform-num";
    this.scaleInput.title = "Scale percentage relative to initial size";
    this.scaleInput.addEventListener("input", () => this.applyScaleInput(false));
    this.scaleInput.addEventListener("change", () => this.applyScaleInput(true));
    attachLabelScrub(scaleLbl, this.scaleInput, {
      dispatchChangeLive: false,
      fallbackValue: 100,
    });
    scaleGroup.append(scaleLbl, this.scaleInput, document.createTextNode("%"));

    const aGroup = document.createElement("label");
    aGroup.className = "pryma-option-group";
    const aLbl = document.createElement("span");
    aLbl.textContent = "Angle:";
    this.angleInput = document.createElement("input");
    this.angleInput.type = "number";
    this.angleInput.min = "-360";
    this.angleInput.max = "360";
    this.angleInput.step = "1";
    this.angleInput.className = "pryma-transform-num";
    this.angleInput.title = "Rotation angle in degrees";
    this.angleInput.addEventListener("change", () => {
      if (!this.active) return;
      const val = Number(this.angleInput.value) || 0;
      this.setAngleAroundAnchor(this.active, this.normalizeAngle(val));
      this.applyPreview();
      this.pushLocalSnapshot();
    });
    attachLabelScrub(aLbl, this.angleInput, { dispatchChangeLive: true });
    aGroup.append(aLbl, this.angleInput);

    const sxGroup = document.createElement("label");
    sxGroup.className = "pryma-option-group";
    this.sxGroupEl = sxGroup;
    const sxLbl = document.createElement("span");
    sxLbl.textContent = "SX:";
    this.skewXInput = document.createElement("input");
    this.skewXInput.type = "number";
    this.skewXInput.min = "-75";
    this.skewXInput.max = "75";
    this.skewXInput.step = "1";
    this.skewXInput.className = "pryma-transform-num";
    this.skewXInput.title = "Horizontal skew in degrees";
    this.skewXInput.addEventListener("change", () => {
      if (!this.active) return;
      const val = Number(this.skewXInput.value) || 0;
      this.active.skewXDeg = Math.max(-75, Math.min(75, val));
      this.applyPreview();
      this.pushLocalSnapshot();
    });
    attachLabelScrub(sxLbl, this.skewXInput, { dispatchChangeLive: true });
    sxGroup.append(sxLbl, this.skewXInput);

    const syGroup = document.createElement("label");
    syGroup.className = "pryma-option-group";
    this.syGroupEl = syGroup;
    const syLbl = document.createElement("span");
    syLbl.textContent = "SY:";
    this.skewYInput = document.createElement("input");
    this.skewYInput.type = "number";
    this.skewYInput.min = "-75";
    this.skewYInput.max = "75";
    this.skewYInput.step = "1";
    this.skewYInput.className = "pryma-transform-num";
    this.skewYInput.title = "Vertical skew in degrees";
    this.skewYInput.addEventListener("change", () => {
      if (!this.active) return;
      const val = Number(this.skewYInput.value) || 0;
      this.active.skewYDeg = Math.max(-75, Math.min(75, val));
      this.applyPreview();
      this.pushLocalSnapshot();
    });
    attachLabelScrub(syLbl, this.skewYInput, { dispatchChangeLive: true });
    syGroup.append(syLbl, this.skewYInput);

    const flipGroup = document.createElement("div");
    flipGroup.className = "pryma-option-group";

    this.flipXBtn = document.createElement("button");
    this.flipXBtn.type = "button";
    this.flipXBtn.className = "pryma-option-btn";
    this.flipXBtn.title = "Flip Horizontal";
    setIcon(this.flipXBtn, "flipH");
    this.flipXBtn.addEventListener("click", () => {
      if (!this.active) return;
      this.active.flipX = !this.active.flipX;
      this.applyPreview();
      this.pushLocalSnapshot();
    });

    this.flipYBtn = document.createElement("button");
    this.flipYBtn.type = "button";
    this.flipYBtn.className = "pryma-option-btn";
    this.flipYBtn.title = "Flip Vertical";
    setIcon(this.flipYBtn, "flipV");
    this.flipYBtn.addEventListener("click", () => {
      if (!this.active) return;
      this.active.flipY = !this.active.flipY;
      this.applyPreview();
      this.pushLocalSnapshot();
    });

    flipGroup.append(this.flipXBtn, this.flipYBtn);

    const methodGroup = document.createElement("div");
    methodGroup.className = "pryma-option-group";
    const methods: Array<{ mode: TransformSamplingMode; label: string; title: string }> = [
      {
        mode: "crisp",
        label: "Crisp",
        title: "Crisp pixel-art preserving sampling",
      },
      {
        mode: "rotsprite",
        label: "RotSprite",
        title: "RotSprite pixel-art preserving sampling",
      },
      {
        mode: "nearest",
        label: "Nearest",
        title: "Nearest-neighbor sampling",
      },
      {
        mode: "bilinear",
        label: "Bilinear",
        title: "Bilinear smooth sampling",
      },
      {
        mode: "bicubic",
        label: "Bicubic",
        title: "Bicubic Mitchell-Netravali smooth sampling for soft brushes",
      },
    ];
    this.samplingDropdown = createSelectDropdown<TransformSamplingMode>({
      items: methods.map((m) => ({
        value: m.mode,
        label: m.label,
        title: m.title,
      })),
      value: this.samplingMode,
      className: "pryma-layers-select",
      title: "Resampling method",
      preferAbove: true,
      onChange: (next) => {
        if (this.samplingMode === next) return;
        this.samplingMode = next;
        this.applyPreview();
      },
    });
    methodGroup.appendChild(this.samplingDropdown.element);

    this.restoreBtn = document.createElement("button");
    this.restoreBtn.type = "button";
    this.restoreBtn.className = "pryma-btn-compact";
    this.restoreBtn.textContent = "Restore";
    this.restoreBtn.title =
      "Restore Smart Object transform while preserving its Move position";
    this.restoreBtn.style.display = "none";
    this.restoreBtn.addEventListener("click", () => {
      this.restoreSmartTransform();
    });

    const applyBtn = document.createElement("button");
    applyBtn.type = "button";
    applyBtn.className = "pryma-option-btn is-active";
    applyBtn.textContent = "✓";
    applyBtn.title = "Apply Transform (Enter)";
    applyBtn.addEventListener("click", () => this.commitTransform());

    const cancelBtn = document.createElement("button");
    cancelBtn.type = "button";
    cancelBtn.className = "pryma-option-btn";
    cancelBtn.textContent = "✕";
    cancelBtn.title = "Cancel Transform (Esc)";
    cancelBtn.addEventListener("click", () => this.cancelTransform());

    this.hudEl.append(
      this.anchorTriggerBtn,
      snapLabel,
      wGroup,
      this.aspectLinkBtn,
      hGroup,
      scaleGroup,
      aGroup,
      sxGroup,
      syGroup,
      flipGroup,
      methodGroup,
      this.restoreBtn,
      applyBtn,
      cancelBtn
    );
    this.hub.ui.viewport.appendChild(this.hudEl);
  }

  private bindEvents(): void {
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.code === "ShiftLeft" || e.code === "ShiftRight") {
        this.isShiftDown = true;
      }
      if (e.code === "AltLeft" || e.code === "AltRight") {
        this.isAltDown = true;
      }

      if (!this.hub.doc.hasActiveDocument()) return;

      if (this.active) {
        if ((e.ctrlKey || e.metaKey) && !e.altKey && e.code === "KeyZ") {
          e.preventDefault();
          e.stopImmediatePropagation();
          this.lastUndoRedoAt = performance.now();
          if (e.shiftKey) {
            this.redoLocal();
          } else {
            this.undoLocal();
          }
          return;
        }
        if (e.key === "Enter") {
          e.preventDefault();
          if (document.activeElement instanceof HTMLInputElement) {
            document.activeElement.dispatchEvent(new Event("change"));
          }
          this.commitTransform();
          return;
        }
        if (e.key === "Escape") {
          e.preventDefault();
          this.cancelTransform();
          return;
        }
        if (
          !isInputFocused(e.target) &&
          (e.key === "ArrowLeft" ||
            e.key === "ArrowRight" ||
            e.key === "ArrowUp" ||
            e.key === "ArrowDown")
        ) {
          e.preventDefault();
          e.stopImmediatePropagation();
          this.handleArrowKey(e);
          return;
        }
      }

      if (isInputFocused(e.target)) return;
      if (this.hub.hotkeys.matches(e, "edit.transform")) {
        e.preventDefault();
        if (this.active) {
          this.commitTransform();
        }
        this.startTransform();
      }
    };

    const onKeyUp = (e: KeyboardEvent) => {
      if (e.code === "ShiftLeft" || e.code === "ShiftRight") {
        this.isShiftDown = false;
      }
      if (e.code === "AltLeft" || e.code === "AltRight") {
        this.isAltDown = false;
      }
    };

    window.addEventListener("keydown", onKeyDown, true);
    window.addEventListener("keyup", onKeyUp);

    if (typeof window !== "undefined" && "__TAURI_INTERNALS__" in window) {
      let unlisten: (() => void) | null = null;
      void listen<string>("menu-action", (event) => {
        if (!this.active) return;
        if (performance.now() - this.lastUndoRedoAt < 80) return;
        if (event.payload === "edit-undo") {
          this.lastUndoRedoAt = performance.now();
          this.undoLocal();
        } else if (event.payload === "edit-redo") {
          this.lastUndoRedoAt = performance.now();
          this.redoLocal();
        }
      }).then((fn) => {
        unlisten = fn;
      });
      this.unsubscribers.push(() => {
        if (unlisten) unlisten();
      });
    }

    this.unsubscribers.push(
      () => {
        window.removeEventListener("keydown", onKeyDown, true);
        window.removeEventListener("keyup", onKeyUp);
      },
      this.hub.events.on("transform:start", ({ layerId, pasteOverlay, onCancel }) => {
        if (this.active) {
          this.commitTransform();
        }
        if (pasteOverlay && layerId) {
          this.startPasteOverlayTransform(layerId, pasteOverlay, onCancel);
          return;
        }
        this.startTransform(layerId, onCancel);
      }),
      this.hub.events.on("tool:changed", ({ toolId }) => {
        this.activeTool = toolId;
      }),
      this.hub.events.on("viewport:transform", (t) => {
        this.transform = t;
      }),
      this.hub.events.on("guides:changed", ({ guides, visible }) => {
        this.guides = guides;
        this.guidesVisible = visible;
      }),
      this.hub.events.on("document:created", () => {
        if (this.active) {
          this.clearTransformState();
        }
      }),
      this.hub.events.on("viewport:pointerdown", (e) => this.onPointerDown(e)),
      this.hub.events.on("viewport:pointermove", (e) => this.onPointerMove(e)),
      this.hub.events.on("viewport:pointerup", (e) => this.onPointerUp(e))
    );
  }

  private async promptAndTransformShapeSelection(
    requestedLayerId: string | undefined,
    shapeTargets: Array<LayerNode & { shape: ShapeLayerData }>
  ): Promise<void> {
    if (this.shapePromptOpen) return;
    this.shapePromptOpen = true;
    try {
      const count = shapeTargets.length;
      const choice = await showConfirmDialog<"rasterize" | "copy" | "cancel">({
        title: "Transform Shape Selection",
        message:
          count === 1
            ? "A selection is active on a vector shape layer. How would you like to transform the selected area?"
            : `A selection is active on ${count} vector shape layers. How would you like to transform the selected area?`,
        buttons: [
          { id: "cancel", label: "Cancel", variant: "default" },
          { id: "copy", label: "Raster Copy", variant: "default" },
          { id: "rasterize", label: "Rasterize", variant: "primary" },
        ],
        cancelId: "cancel",
        focusId: "rasterize",
      });

      if (choice === "cancel") {
        // Abort transform while keeping the current selection intact
        return;
      }

      if (choice === "rasterize") {
        const snapshots = shapeTargets.map((layer) => ({
          id: layer.id,
          beforeShape: cloneShapeLayerData(layer.shape)!,
        }));
        this.hub.history.execute({
          id: crypto.randomUUID(),
          label: count === 1 ? "Rasterize Shape Layer" : "Rasterize Shape Layers",
          execute: () => {
            for (const snap of snapshots) {
              this.hub.doc.setLayerShape(snap.id, undefined, true);
            }
          },
          undo: () => {
            for (const snap of snapshots) {
              this.hub.doc.setLayerShape(snap.id, snap.beforeShape, true);
            }
          },
        });
        this.startTransform(requestedLayerId);
        return;
      }

      // choice === "copy": place a rasterized copy above each shape layer and hide the original underneath
      const doc = this.hub.doc;
      const prevSelectedIds = [...doc.getSelectedNodeIds()];
      const prevActiveId = doc.getState().activeNodeId;
      const entries = shapeTargets
        .map((layer) => {
          const loc = doc.getNodeLocation(layer.id);
          if (!loc) return null;
          const copy = doc.createLayerNode(`${layer.name} Raster`, loc.parentId);
          copy.pixels = new Uint32Array(layer.pixels);
          copy.overscan = cloneLayerOverscan(layer.overscan);
          copy.opacity = layer.opacity;
          copy.blendMode = layer.blendMode;
          copy.maskMode = layer.maskMode;
          copy.alphaLocked = layer.alphaLocked;
          return {
            shapeId: layer.id,
            prevVisible: layer.visible,
            parentId: loc.parentId,
            insertIndex: loc.index + 1,
            copy,
          };
        })
        .filter((item): item is NonNullable<typeof item> => item !== null);

      if (entries.length === 0) return;

      const copyByShapeId = new Map<string, string>();
      for (const e of entries) copyByShapeId.set(e.shapeId, e.copy.id);

      const nextSelectedIds = prevSelectedIds.map(
        (id) => copyByShapeId.get(id) ?? id
      );
      if (nextSelectedIds.length === 0) {
        nextSelectedIds.push(...entries.map((e) => e.copy.id));
      }
      const nextActiveId =
        (prevActiveId && copyByShapeId.get(prevActiveId)) ||
        entries[entries.length - 1].copy.id;

      // Sort descending by index so inserting multiple copies in the same container doesn't shift indices
      const orderedEntries = [...entries].sort((a, b) => b.insertIndex - a.insertIndex);

      this.hub.history.execute({
        id: crypto.randomUUID(),
        label: count === 1 ? "Create Raster Copy of Shape" : "Create Raster Copies of Shapes",
        execute: () => {
          for (const e of orderedEntries) {
            doc.insertNode(e.copy, e.parentId, e.insertIndex);
            doc.updateNodeProps(e.shapeId, { visible: false });
          }
          doc.setSelectedNodeIds(nextSelectedIds);
          doc.setActiveNode(nextActiveId);
        },
        undo: () => {
          for (const e of entries) {
            doc.removeNode(e.copy.id);
            doc.updateNodeProps(e.shapeId, { visible: e.prevVisible });
          }
          doc.setSelectedNodeIds(prevSelectedIds);
          if (prevActiveId) doc.setActiveNode(prevActiveId);
        },
      });

      const nextLayerId = requestedLayerId
        ? copyByShapeId.get(requestedLayerId) ?? requestedLayerId
        : undefined;
      this.startTransform(nextLayerId);
    } finally {
      this.shapePromptOpen = false;
    }
  }

  private startTransform(layerId?: string, onCancel?: () => void): void {
    const state = this.hub.doc.getState();
    const layers = (layerId
      ? (() => {
          const target = this.hub.doc.findNode(layerId);
          return target ? this.hub.doc.collectLayersFromNodes([target]) : [];
        })()
      : this.hub.doc.getSelectedLayers()
    ).filter((l) => !this.hub.doc.isNodeLocked(l));
    if (layers.length === 0) return;

    // Non-destructive Free Transform for a single Smart Object layer
    if (
      !state.hasSelection &&
      layers.length === 1 &&
      isSmartObjectLayer(layers[0])
    ) {
      this.startSmartObjectTransform(layers[0], onCancel);
      return;
    }

    const shapeTargets = layers.filter(
      (l): l is LayerNode & { shape: ShapeLayerData } => isShapeLayer(l)
    );
    if (state.hasSelection && shapeTargets.length > 0) {
      void this.promptAndTransformShapeSelection(layerId, shapeTargets);
      return;
    }

    const docW = state.width;
    const docH = state.height;
    const tiledMode: TiledMode = normalizeTiledMode(state.rulers.tiledMode);
    const tx = isTiledX(tiledMode);
    const ty = isTiledY(tiledMode);
    const activeSymRaw = this.hub.doc.getActiveSymmetrySource();
    const sym: SymmetrySource | null = activeSymRaw ? { ...activeSymRaw } : null;
    const symTransforms = sym ? getSymmetryTransforms(sym.preset) : null;

    const unifiedByLayer = new Map<string, UnifiedLayerBuffer>();
    for (const layer of layers) {
      unifiedByLayer.set(
        layer.id,
        buildUnifiedLayerBuffer(layer.pixels, layer.overscan, docW, docH)
      );
    }

    // Choose a deterministic primary sector when symmetry is active
    let primarySector = 0;
    if (sym) {
      let foundAnchor = false;
      if (state.hasSelection) {
        outerSel: for (let y = 0; y < docH; y++) {
          const rowOff = y * docW;
          for (let x = 0; x < docW; x++) {
            if (state.selectionMask[rowOff + x] !== 0) {
              primarySector = getSymmetrySectorIndex(x, y, sym);
              foundAnchor = true;
              break outerSel;
            }
          }
        }
      }
      if (!foundAnchor) {
        outerPx: for (const layer of layers) {
          const u = unifiedByLayer.get(layer.id)!;
          for (let uy = 0; uy < u.height; uy++) {
            const rowOff = uy * u.width;
            for (let ux = 0; ux < u.width; ux++) {
              if (u.pixels[rowOff + ux] !== 0) {
                primarySector = getSymmetrySectorIndex(
                  u.minX + ux,
                  u.minY + uy,
                  sym
                );
                foundAnchor = true;
                break outerPx;
              }
            }
          }
        }
      }
    }

    const inPrimary = (wx: number, wy: number): boolean =>
      !sym || isPointInSymmetrySector(wx, wy, primarySector, sym);

    let minX = Infinity;
    let minY = Infinity;
    let maxX = -Infinity;
    let maxY = -Infinity;

    const activeShapeSelection =
      !state.hasSelection &&
      layers.length === 1 &&
      layers[0].shape &&
      this.hub.selectedShapeItems?.layerId === layers[0].id
        ? layers[0].shape.items
            .filter(
              (it) =>
                it.visible &&
                this.hub.selectedShapeItems!.itemIds.includes(it.id)
            )
            .map((it) => it.id)
        : [];
    const selectedShapeItemSet =
      activeShapeSelection.length > 0 ? new Set(activeShapeSelection) : null;

    // Single-primitive transform: align frame to the primitive's own local axes and disable skew
    // so move, rotate, scale, and flip stay 100% non-destructive.
    let singlePrimitive: Exclude<ShapeItem, { kind: "path" }> | null = null;
    if (!state.hasSelection && layers.length === 1 && layers[0].shape) {
      const visibleItems = layers[0].shape.items.filter(
        (it) => it.visible && (!selectedShapeItemSet || selectedShapeItemSet.has(it.id))
      );
      if (visibleItems.length === 1 && visibleItems[0].kind !== "path") {
        singlePrimitive = visibleItems[0];
      }
    }

    let initialAngleDeg = 0;
    let primW = 0;
    let primH = 0;

    if (singlePrimitive) {
      initialAngleDeg = singlePrimitive.rotationDeg ?? 0;
      const origCx =
        singlePrimitive.kind === "rect"
          ? singlePrimitive.x + singlePrimitive.w / 2
          : singlePrimitive.cx;
      const origCy =
        singlePrimitive.kind === "rect"
          ? singlePrimitive.y + singlePrimitive.h / 2
          : singlePrimitive.cy;
      primW = Math.max(
        1,
        singlePrimitive.kind === "rect" ? singlePrimitive.w : singlePrimitive.rx * 2
      );
      primH = Math.max(
        1,
        singlePrimitive.kind === "rect" ? singlePrimitive.h : singlePrimitive.ry * 2
      );
      minX = origCx - primW / 2;
      minY = origCy - primH / 2;
      maxX = origCx + primW / 2;
      maxY = origCy + primH / 2;
    } else if (state.hasSelection && state.selectionBounds) {
      if (!sym && (tx || ty)) {
        const activeCols = new Uint8Array(docW);
        const colCounts = new Uint32Array(docW);
        const activeRows = new Uint8Array(docH);
        const rowCounts = new Uint32Array(docH);
        let anyPixel = false;

        for (const layer of layers) {
          const layerSel = getLayerSelectionMask(
            state.selectionMask,
            state.selectionOverscan,
            state.selectionLayerMasks,
            layer.id
          );
          for (let y = 0; y < docH; y++) {
            const rowOff = y * docW;
            for (let x = 0; x < docW; x++) {
              const idx = rowOff + x;
              if (layerSel.mask[idx] !== 0 && layer.pixels[idx] !== 0) {
                anyPixel = true;
                activeCols[x] = 1;
                colCounts[x]++;
                activeRows[y] = 1;
                rowCounts[y]++;
              }
            }
          }
        }

        if (!anyPixel) {
          for (let y = 0; y < docH; y++) {
            const rowOff = y * docW;
            for (let x = 0; x < docW; x++) {
              const idx = rowOff + x;
              if (state.selectionMask[idx] !== 0) {
                activeCols[x] = 1;
                colCounts[x]++;
                activeRows[y] = 1;
                rowCounts[y]++;
              }
            }
          }
        }

        const spanX = tx ? computeCyclicSpan(activeCols, colCounts, docW) : null;
        const spanY = ty ? computeCyclicSpan(activeRows, rowCounts, docH) : null;

        if (spanX) {
          minX = spanX.min;
          maxX = spanX.max;
        } else {
          for (let x = 0; x < docW; x++) {
            if (activeCols[x] !== 0) {
              if (x < minX) minX = x;
              if (x > maxX) maxX = x;
            }
          }
        }
        if (spanY) {
          minY = spanY.min;
          maxY = spanY.max;
        } else {
          for (let y = 0; y < docH; y++) {
            if (activeRows[y] !== 0) {
              if (y < minY) minY = y;
              if (y > maxY) maxY = y;
            }
          }
        }
        if (maxX < minX || maxY < minY) {
          minX = state.selectionBounds.x;
          minY = state.selectionBounds.y;
          maxX = state.selectionBounds.x + state.selectionBounds.w - 1;
          maxY = state.selectionBounds.y + state.selectionBounds.h - 1;
        }
      } else {
        const sb = state.selectionBounds;
        const bx0 = sb.x;
        const by0 = sb.y;
        const bx1 = sb.x + sb.w - 1;
        const by1 = sb.y + sb.h - 1;
        for (const layer of layers) {
          const layerSel = getLayerSelectionMask(
            state.selectionMask,
            state.selectionOverscan,
            state.selectionLayerMasks,
            layer.id
          );
          const u = unifiedByLayer.get(layer.id)!;
          for (let y = by0; y <= by1; y++) {
            for (let x = bx0; x <= bx1; x++) {
              if (
                !isSelectionPixelSet(
                  layerSel.mask,
                  layerSel.overscan,
                  docW,
                  docH,
                  x,
                  y
                ) ||
                !inPrimary(x, y)
              ) {
                continue;
              }
              const ux = x - u.minX;
              const uy = y - u.minY;
              if (ux < 0 || uy < 0 || ux >= u.width || uy >= u.height) continue;
              if (u.pixels[uy * u.width + ux] !== 0) {
                if (x < minX) minX = x;
                if (y < minY) minY = y;
                if (x > maxX) maxX = x;
                if (y > maxY) maxY = y;
              }
            }
          }
        }
        if (maxX < minX && sym) {
          for (let y = by0; y <= by1; y++) {
            for (let x = bx0; x <= bx1; x++) {
              if (
                isSelectionPixelSet(
                  state.selectionMask,
                  state.selectionOverscan,
                  docW,
                  docH,
                  x,
                  y
                ) &&
                inPrimary(x, y)
              ) {
                if (x < minX) minX = x;
                if (y < minY) minY = y;
                if (x > maxX) maxX = x;
                if (y > maxY) maxY = y;
              }
            }
          }
        }
        if (maxX < minX) {
          minX = state.selectionBounds.x;
          minY = state.selectionBounds.y;
          maxX = state.selectionBounds.x + state.selectionBounds.w - 1;
          maxY = state.selectionBounds.y + state.selectionBounds.h - 1;
        }
      }
    } else {
      // Scan unified buffers so off-canvas overscan pixels and vector shapes are included in bounds
      const canUseCyclicLayerBounds =
        !sym &&
        (tx || ty) &&
        layers.every((l) => !l.shape || l.shape.items.length === 0);

      if (canUseCyclicLayerBounds) {
        const activeCols = new Uint8Array(docW);
        const colCounts = new Uint32Array(docW);
        const activeRows = new Uint8Array(docH);
        const rowCounts = new Uint32Array(docH);
        let hasOutX = false;
        let hasOutY = false;

        for (const layer of layers) {
          const u = unifiedByLayer.get(layer.id)!;
          for (let uy = 0; uy < u.height; uy++) {
            const rowOff = uy * u.width;
            const worldY = u.minY + uy;
            for (let ux = 0; ux < u.width; ux++) {
              if (u.pixels[rowOff + ux] === 0) continue;
              const worldX = u.minX + ux;
              if (worldX < 0 || worldX >= docW) {
                hasOutX = true;
              } else {
                activeCols[worldX] = 1;
                colCounts[worldX]++;
              }
              if (worldY < 0 || worldY >= docH) {
                hasOutY = true;
              } else {
                activeRows[worldY] = 1;
                rowCounts[worldY]++;
              }
              if (worldX < minX) minX = worldX;
              if (worldY < minY) minY = worldY;
              if (worldX > maxX) maxX = worldX;
              if (worldY > maxY) maxY = worldY;
            }
          }
        }

        if (tx && !hasOutX) {
          const spanX = computeCyclicSpan(activeCols, colCounts, docW);
          if (spanX) {
            minX = spanX.min;
            maxX = spanX.max;
          }
        }
        if (ty && !hasOutY) {
          const spanY = computeCyclicSpan(activeRows, rowCounts, docH);
          if (spanY) {
            minY = spanY.min;
            maxY = spanY.max;
          }
        }
      } else {
        for (const layer of layers) {
          if (layer.shape && layer.shape.items.length > 0) {
            for (const item of layer.shape.items) {
              if (!item.visible) continue;
              if (selectedShapeItemSet && !selectedShapeItemSet.has(item.id)) continue;
              const b = getShapeItemBounds(item);
              if (!b) continue;
              if (b.minX < minX) minX = Math.floor(b.minX);
              if (b.minY < minY) minY = Math.floor(b.minY);
              if (b.maxX > maxX) maxX = Math.ceil(b.maxX) - 1;
              if (b.maxY > maxY) maxY = Math.ceil(b.maxY) - 1;
            }
            continue;
          }
          const u = unifiedByLayer.get(layer.id)!;
          for (let uy = 0; uy < u.height; uy++) {
            const rowOff = uy * u.width;
            const worldY = u.minY + uy;
            for (let ux = 0; ux < u.width; ux++) {
              if (u.pixels[rowOff + ux] === 0) continue;
              const worldX = u.minX + ux;
              if (!inPrimary(worldX, worldY)) continue;
              if (worldX < minX) minX = worldX;
              if (worldY < minY) minY = worldY;
              if (worldX > maxX) maxX = worldX;
              if (worldY > maxY) maxY = worldY;
            }
          }
        }
      }
    }

    if (maxX < minX || maxY < minY) return;

    const srcW = singlePrimitive ? primW : maxX - minX + 1;
    const srcH = singlePrimitive ? primH : maxY - minY + 1;
    const targets: TransformLayerTarget[] = [];

    for (const layer of layers) {
      const beforePixels = new Uint32Array(layer.pixels);
      const beforeOverscan = cloneLayerOverscan(layer.overscan);
      const u = unifiedByLayer.get(layer.id)!;

      let baseUnified: UnifiedLayerBuffer;
      const layerSel = getLayerSelectionMask(
        state.selectionMask,
        state.selectionOverscan,
        state.selectionLayerMasks,
        layer.id
      );
      if (state.hasSelection && state.selectionBounds) {
        baseUnified = {
          minX: u.minX,
          minY: u.minY,
          width: u.width,
          height: u.height,
          pixels: new Uint32Array(u.pixels),
        };
        const sb = state.selectionBounds;
        const bx0 = Math.max(baseUnified.minX, sb.x);
        const by0 = Math.max(baseUnified.minY, sb.y);
        const bx1 = Math.min(baseUnified.minX + baseUnified.width - 1, sb.x + sb.w - 1);
        const by1 = Math.min(baseUnified.minY + baseUnified.height - 1, sb.y + sb.h - 1);
        for (let y = by0; y <= by1; y++) {
          const dstRow = (y - baseUnified.minY) * baseUnified.width - baseUnified.minX;
          for (let x = bx0; x <= bx1; x++) {
            if (
              isSelectionPixelSet(
                layerSel.mask,
                layerSel.overscan,
                docW,
                docH,
                x,
                y
              )
            ) {
              baseUnified.pixels[dstRow + x] = 0;
            }
          }
        }
      } else {
        baseUnified = {
          minX: 0,
          minY: 0,
          width: docW,
          height: docH,
          pixels: new Uint32Array(docW * docH),
        };
      }

      // Capture each mirrored sector's own pixels in primary-box local coordinates
      const branchCount = symTransforms ? symTransforms.length : 1;
      const branches: TransformBranch[] = [];
      for (let bi = 0; bi < branchCount; bi++) {
        const srcPixels = new Uint32Array(srcW * srcH);
        const tf = symTransforms ? symTransforms[bi] : null;
        for (let sy = 0; sy < srcH; sy++) {
          const rawY = minY + sy;
          const pwy = ty ? wrapTileCoord(rawY, docH) : rawY;
          for (let sx = 0; sx < srcW; sx++) {
            const rawX = minX + sx;
            const pwx = tx ? wrapTileCoord(rawX, docW) : rawX;
            if (sym && !inPrimary(pwx, pwy)) continue;
            if (state.hasSelection) {
              if (
                !isSelectionPixelSet(
                  layerSel.mask,
                  layerSel.overscan,
                  docW,
                  docH,
                  pwx,
                  pwy
                )
              ) {
                continue;
              }
            }
            const mapped = tf ? tf(pwx, pwy, sym!.cx, sym!.cy) : { x: pwx, y: pwy };
            const ux = mapped.x - u.minX;
            const uy = mapped.y - u.minY;
            if (ux < 0 || uy < 0 || ux >= u.width || uy >= u.height) continue;
            srcPixels[sy * srcW + sx] = u.pixels[uy * u.width + ux];
          }
        }
        branches.push({ srcPixels, rotCache: null, crispCache: null });
      }

      targets.push({
        layerId: layer.id,
        beforePixels,
        beforeOverscan,
        beforeShape:
          !state.hasSelection && layer.shape
            ? cloneShapeLayerData(layer.shape)
            : undefined,
        selectedItemIds:
          selectedShapeItemSet && layer.id === layers[0].id
            ? activeShapeSelection
            : undefined,
        baseUnified,
        branches,
      });
    }

    if (state.hasSelection) {
      this.hub.doc.clearSelection();
    }

    this.active = {
      targets,
      symmetry: sym,
      primarySector,
      docW,
      docH,
      origMinX: minX,
      origMinY: minY,
      srcW,
      srcH,
      x: minX,
      y: minY,
      width: srcW,
      height: srcH,
      angleDeg: initialAngleDeg,
      skewXDeg: 0,
      skewYDeg: 0,
      flipX: false,
      flipY: false,
      anchorRatioX: 0.5,
      anchorRatioY: 0.5,
      aspectLocked: false,
      aspectRatio: srcW / Math.max(1, srcH),
      scalePercent: 100,
      skewDisabled: Boolean(singlePrimitive),
      singlePrimitiveItemId: singlePrimitive ? singlePrimitive.id : null,
      onCancel,
    };

    this.sxGroupEl.style.display = this.active.skewDisabled ? "none" : "flex";
    this.syGroupEl.style.display = this.active.skewDisabled ? "none" : "flex";
    this.restoreBtn.style.display = "none";
    this.syncSamplingButtons();
    this.localHistory = [];
    this.localHistoryIndex = -1;
    this.lastInsideClickAt = 0;
    this.hudEl.style.display = "flex";
    this.syncInputs();
    this.applyPreview();
    this.pushLocalSnapshot();
  }

  /**
   * Starts a live Free Transform session that composites pasted pixels directly over
   * an existing raster layer without creating a new layer. Cancelling restores the layer.
   */
  private startPasteOverlayTransform(
    layerId: string,
    pasteOverlay: {
      pixels: Uint32Array;
      width: number;
      height: number;
      label?: string;
    },
    onCancel?: () => void
  ): void {
    const state = this.hub.doc.getState();
    const target = this.hub.doc.findNode(layerId);
    if (
      !target ||
      target.kind !== "layer" ||
      this.hub.doc.isNodeLocked(target) ||
      isShapeLayer(target) ||
      isSmartObjectLayer(target)
    ) {
      return;
    }

    const trim = trimOpaquePixelBuffer(
      pasteOverlay.width,
      pasteOverlay.height,
      pasteOverlay.pixels
    );
    if (!trim) return;

    const srcW = trim.w;
    const srcH = trim.h;
    const srcPixels = new Uint32Array(srcW * srcH);
    for (let y = 0; y < srcH; y++) {
      const srcOff = (trim.y + y) * pasteOverlay.width + trim.x;
      srcPixels.set(pasteOverlay.pixels.subarray(srcOff, srcOff + srcW), y * srcW);
    }

    const docW = state.width;
    const docH = state.height;
    const x = Math.floor((docW - srcW) / 2);
    const y = Math.floor((docH - srcH) / 2);

    this.active = {
      targets: [
        {
          layerId: target.id,
          beforePixels: new Uint32Array(target.pixels),
          beforeOverscan: cloneLayerOverscan(target.overscan),
          respectAlphaLock: Boolean(target.alphaLocked),
          baseUnified: buildUnifiedLayerBuffer(
            target.pixels,
            target.overscan,
            docW,
            docH
          ),
          branches: [
            {
              srcPixels,
              rotCache: null,
              crispCache: null,
            },
          ],
        },
      ],
      symmetry: null,
      primarySector: 0,
      docW,
      docH,
      origMinX: x,
      origMinY: y,
      srcW,
      srcH,
      x,
      y,
      width: srcW,
      height: srcH,
      angleDeg: 0,
      skewXDeg: 0,
      skewYDeg: 0,
      flipX: false,
      flipY: false,
      anchorRatioX: 0.5,
      anchorRatioY: 0.5,
      aspectLocked: false,
      aspectRatio: srcW / Math.max(1, srcH),
      scalePercent: 100,
      skewDisabled: false,
      singlePrimitiveItemId: null,
      commitLabel: pasteOverlay.label ?? "Paste into Layer",
      onCancel,
    };

    this.sxGroupEl.style.display = "flex";
    this.syGroupEl.style.display = "flex";
    this.restoreBtn.style.display = "none";
    this.syncSamplingButtons();
    this.localHistory = [];
    this.localHistoryIndex = -1;
    this.lastInsideClickAt = 0;
    this.hudEl.style.display = "flex";
    this.syncInputs();
    this.applyPreview();
    this.pushLocalSnapshot();
  }

  private syncSamplingButtons(): void {
    this.samplingDropdown?.setValue(this.samplingMode);
  }

  private restoreSmartTransform(): void {
    const cur = this.active;
    if (!cur || cur.targets.length !== 1 || !cur.targets[0].beforeSmart) return;
    const center =
      cur.smartOrigCenterW ??
      this.localToWorld(cur, cur.width / 2, cur.height / 2);
    cur.width = cur.srcW;
    cur.height = cur.srcH;
    cur.anchorRatioX = 0.5;
    cur.anchorRatioY = 0.5;
    cur.x = center.x - cur.width / 2;
    cur.y = center.y - cur.height / 2;
    cur.angleDeg = 0;
    cur.skewXDeg = 0;
    cur.skewYDeg = 0;
    cur.flipX = false;
    cur.flipY = false;
    cur.scalePercent = 100;
    this.samplingMode = "crisp";
    this.syncSamplingButtons();
    this.applyPreview();
    this.pushLocalSnapshot();
  }

  private startSmartObjectTransform(
    layer: LayerNode & { smart: SmartObjectInstance },
    onCancel?: () => void
  ): void {
    const state = this.hub.doc.getState();
    const docW = state.width;
    const docH = state.height;
    const frame = this.hub.getSmartObjectFrameSyncFn?.(layer.id) ?? null;

    // Fall back to current cached canvas pixels using matching docW x docH
    // so mismatched source dimensions can never shear or wrap rows.
    const srcW = frame ? frame.width : docW;
    const srcH = frame ? frame.height : docH;
    const srcPixels = frame ? new Uint32Array(frame.pixels) : new Uint32Array(layer.pixels);

    const inst = layer.smart;
    const width = Math.max(1, Math.round(srcW * inst.scaleX));
    const height = Math.max(1, Math.round(srcH * inst.scaleY));
    const anchorRatioX = inst.anchorX;
    const anchorRatioY = inst.anchorY;
    const x = inst.x - anchorRatioX * width;
    const y = inst.y - anchorRatioY * height;

    const prevSamplingMode = this.samplingMode;
    this.samplingMode = inst.sampler;
    this.syncSamplingButtons();

    this.active = {
      targets: [
        {
          layerId: layer.id,
          beforePixels: new Uint32Array(layer.pixels),
          beforeOverscan: cloneLayerOverscan(layer.overscan),
          beforeSmart: cloneSmartObjectInstance(inst),
          smartSrcPixels: srcPixels,
          smartSrcW: srcW,
          smartSrcH: srcH,
          smartRotCache: null,
          smartCrispCache: null,
          baseUnified: buildUnifiedLayerBuffer(layer.pixels, layer.overscan, docW, docH),
          branches: [],
        },
      ],
      symmetry: null,
      primarySector: 0,
      docW,
      docH,
      origMinX: x,
      origMinY: y,
      srcW,
      srcH,
      x,
      y,
      width,
      height,
      angleDeg: inst.angleDeg,
      skewXDeg: inst.skewXDeg,
      skewYDeg: inst.skewYDeg,
      flipX: inst.flipX,
      flipY: inst.flipY,
      anchorRatioX,
      anchorRatioY,
      aspectLocked: false,
      aspectRatio: width / Math.max(1, height),
      scalePercent: Math.round(((inst.scaleX + inst.scaleY) * 0.5) * 100),
      skewDisabled: false,
      singlePrimitiveItemId: null,
      prevSamplingMode,
      onCancel,
    };
    this.active.smartOrigCenterW = this.localToWorld(
      this.active,
      width / 2,
      height / 2
    );

    this.sxGroupEl.style.display = "flex";
    this.syGroupEl.style.display = "flex";
    this.restoreBtn.style.display = "inline-flex";
    this.localHistory = [];
    this.localHistoryIndex = -1;
    this.lastInsideClickAt = 0;
    this.hudEl.style.display = "flex";
    this.syncInputs();
    this.applyPreview();
    this.pushLocalSnapshot();
  }

  private async commitTransform(): Promise<void> {
    if (!this.active || this.commitPromptOpen) return;
    const tr = this.active;
    if (this.samplingMode === "crisp") {
      this.applyPreview(false, true);
    }

    const convertedCount = this.countConvertedPrimitives(tr);
    if (convertedCount > 0) {
      this.commitPromptOpen = true;
      try {
        const choice = await showConfirmDialog<"convert" | "cancel">({
          title:
            convertedCount === 1
              ? "Convert Primitive to Shape?"
              : "Convert Primitives to Shapes?",
          message:
            convertedCount === 1
              ? "Non-uniform scaling or skewing will permanently convert 1 nested primitive into a shape and remove its primitive properties."
              : `Non-uniform scaling or skewing will permanently convert ${convertedCount} nested primitives into shapes and remove their primitive properties.`,
          buttons: [
            { id: "cancel", label: "Cancel", variant: "default" },
            { id: "convert", label: "Convert & Apply", variant: "primary" },
          ],
          cancelId: "cancel",
          focusId: "convert",
        });
        if (choice !== "convert" || this.active !== tr) {
          return;
        }
      } finally {
        this.commitPromptOpen = false;
      }
    }

    const canvasRect = { x: 0, y: 0, w: tr.docW, h: tr.docH };
    const snaps: Array<{
      layerId: string;
      beforePixels: Uint32Array;
      beforeOverscan: LayerOverscan | undefined;
      beforeShape?: ShapeLayerData;
      beforeSmart?: SmartObjectInstance;
      afterPixels: Uint32Array;
      afterOverscan: LayerOverscan | undefined;
      afterShape?: ShapeLayerData;
      afterSmart?: SmartObjectInstance;
    }> = [];

    for (const target of tr.targets) {
      const node = this.hub.doc.findNode(target.layerId);
      if (!node || node.kind !== "layer") continue;
      if (target.beforeSmart && node.smart) {
        const afterSmart = cloneSmartObjectInstance(node.smart);
        const afterPixels = new Uint32Array(node.pixels);
        const afterOverscan = cloneLayerOverscan(node.overscan);
        snaps.push({
          layerId: target.layerId,
          beforePixels: target.beforePixels,
          beforeOverscan: target.beforeOverscan,
          beforeSmart: cloneSmartObjectInstance(target.beforeSmart),
          afterPixels,
          afterOverscan,
          afterSmart,
        });
        this.hub.events.emit("smart-object:changed", { nodeId: target.layerId });
        continue;
      }
      if (target.beforeShape && node.shape) {
        const afterShape = cloneShapeLayerData(node.shape)!;
        const afterPixels = rasterizeShapeLayerData(afterShape, tr.docW, tr.docH);
        node.shape = afterShape;
        node.pixels = afterPixels;
        node.overscan = undefined;
        this.hub.events.emit("shapes:changed", { layerId: target.layerId });
        snaps.push({
          layerId: target.layerId,
          beforePixels: target.beforePixels,
          beforeOverscan: target.beforeOverscan,
          beforeShape: cloneShapeLayerData(target.beforeShape),
          afterPixels: new Uint32Array(afterPixels),
          afterOverscan: undefined,
          afterShape: cloneShapeLayerData(afterShape),
        });
        continue;
      }
      // Trim overscan tightly around non-zero off-canvas pixels on commit
      const unified = buildUnifiedLayerBuffer(
        node.pixels,
        node.overscan,
        tr.docW,
        tr.docH
      );
      const trimmed = extractWindowFromUnified(unified, canvasRect);
      node.pixels = trimmed.pixels;
      node.overscan = trimmed.overscan;
      snaps.push({
        layerId: target.layerId,
        beforePixels: target.beforePixels,
        beforeOverscan: target.beforeOverscan,
        afterPixels: new Uint32Array(trimmed.pixels),
        afterOverscan: cloneLayerOverscan(trimmed.overscan),
      });
    }

    if (snaps.length > 0) {
      const doc = this.hub.doc;
      const events = this.hub.events;
      const cmd: Command = {
        id: crypto.randomUUID(),
        label:
          tr.commitLabel ??
          (snaps.length > 1 ? "Free Transform Group" : "Free Transform"),
        execute(): void {
          for (const s of snaps) {
            const node = doc.findNode(s.layerId);
            if (!node || node.kind !== "layer") continue;
            node.pixels = new Uint32Array(s.afterPixels);
            node.overscan = cloneLayerOverscan(s.afterOverscan);
            if (s.afterShape) {
              node.shape = cloneShapeLayerData(s.afterShape);
              events.emit("shapes:changed", { layerId: s.layerId });
            }
            if (s.afterSmart) {
              node.smart = cloneSmartObjectInstance(s.afterSmart);
              events.emit("smart-object:changed", { nodeId: s.layerId });
            }
          }
          doc.markDirty();
        },
        undo(): void {
          for (const s of snaps) {
            const node = doc.findNode(s.layerId);
            if (!node || node.kind !== "layer") continue;
            node.pixels = new Uint32Array(s.beforePixels);
            node.overscan = cloneLayerOverscan(s.beforeOverscan);
            if (s.beforeShape) {
              node.shape = cloneShapeLayerData(s.beforeShape);
              events.emit("shapes:changed", { layerId: s.layerId });
            }
            if (s.beforeSmart) {
              node.smart = cloneSmartObjectInstance(s.beforeSmart);
              events.emit("smart-object:changed", { nodeId: s.layerId });
            }
          }
          doc.markDirty();
        },
      };
      this.hub.history.pushExecuted(cmd);
    }

    this.hub.events.emit("document:dirty", {});
    this.clearTransformState();
  }

  private cancelTransform(): void {
    if (!this.active) return;
    const tr = this.active;
    for (const target of tr.targets) {
      const node = this.hub.doc.findNode(target.layerId);
      if (node && node.kind === "layer") {
        node.pixels = new Uint32Array(target.beforePixels);
        node.overscan = cloneLayerOverscan(target.beforeOverscan);
        if (target.beforeShape) {
          node.shape = cloneShapeLayerData(target.beforeShape);
          this.hub.events.emit("shapes:changed", { layerId: target.layerId });
        }
        if (target.beforeSmart) {
          node.smart = cloneSmartObjectInstance(target.beforeSmart);
          this.hub.events.emit("smart-object:changed", { nodeId: target.layerId });
        }
      }
    }
    if (tr.prevSamplingMode) {
      this.samplingMode = tr.prevSamplingMode;
      this.syncSamplingButtons();
    }
    this.hub.events.emit("document:dirty", {});
    const onCancel = tr.onCancel;
    this.clearTransformState();
    onCancel?.();
  }

  private clearTransformState(): void {
    this.closeAnchorPopover();
    this.closeContextMenu();
    this.samplingDropdown?.close();
    this.active = null;
    this.drag = null;
    this.localHistory = [];
    this.localHistoryIndex = -1;
    this.lastInsideClickAt = 0;
    this.hudEl.style.display = "none";
    this.hub.events.emit("transform:state", { active: false, overlay: null });
  }

  private onPointerDown(e: ViewportPointerPayload): void {
    if (!this.active) return;
    if (this.activeTool === "hand" || this.activeTool === "zoom") return;
    this.closeAnchorPopover();
    this.closeContextMenu();
    this.samplingDropdown?.close();

    const hit = this.hitTest(e.x, e.y);
    if (e.button === 2) {
      this.hub.suppressPasteboardMenuUntil = performance.now() + 250;
      if (hit.isAnchor) {
        this.openAnchorPopover(e.clientX, e.clientY);
      } else {
        this.openContextMenu(e.clientX, e.clientY);
      }
      return;
    }
    if (e.button !== 0) return;

    if (hit.isAnchor) {
      this.drag = {
        kind: "anchor",
        startClientX: e.clientX,
        startClientY: e.clientY,
        moved: false,
      };
      return;
    }

    if (hit.isRotateHandle) {
      const anchorWorld = this.getAnchorWorld(this.active);
      this.drag = {
        kind: "rotate",
        startAngleRad: Math.atan2(e.y - anchorWorld.y, e.x - anchorWorld.x),
        origAngleDeg: this.active.angleDeg,
      };
      return;
    }

    if (hit.skewAxis === "x") {
      const unskewed = this.worldToUnskewedLocal(this.active, e.x, e.y);
      const leverY = Math.max(
        1,
        Math.abs((1 - this.active.anchorRatioY) * this.active.height)
      );
      this.drag = {
        kind: "skewX",
        startLocalX: unskewed.x,
        origSkewXDeg: this.active.skewXDeg,
        leverY,
      };
      return;
    }

    if (hit.skewAxis === "y") {
      const unskewed = this.worldToUnskewedLocal(this.active, e.x, e.y);
      const leverX = Math.max(
        1,
        Math.abs((1 - this.active.anchorRatioX) * this.active.width)
      );
      this.drag = {
        kind: "skewY",
        startLocalY: unskewed.y,
        origSkewYDeg: this.active.skewYDeg,
        leverX,
      };
      return;
    }

    if (hit.handle) {
      const tr = this.active;
      const anchor = this.getOppositeAnchor(hit.handle, tr.width, tr.height);
      this.drag = {
        kind: "resize",
        handle: hit.handle,
        origX: tr.x,
        origY: tr.y,
        origW: tr.width,
        origH: tr.height,
        anchorLocalX: anchor.x,
        anchorLocalY: anchor.y,
      };
      return;
    }

    if (hit.inside) {
      const now = performance.now();
      if (
        now - this.lastInsideClickAt <= 350 &&
        Math.hypot(
          e.clientX - this.lastInsideClickClientX,
          e.clientY - this.lastInsideClickClientY
        ) <= 6
      ) {
        this.lastInsideClickAt = 0;
        this.drag = null;
        if (document.activeElement instanceof HTMLInputElement) {
          document.activeElement.dispatchEvent(new Event("change"));
        }
        this.commitTransform();
        return;
      }
      this.lastInsideClickAt = now;
      this.lastInsideClickClientX = e.clientX;
      this.lastInsideClickClientY = e.clientY;
      this.drag = {
        kind: "move",
        startX: e.x,
        startY: e.y,
        origX: this.active.x,
        origY: this.active.y,
      };
      return;
    }

    const anchorWorld = this.getAnchorWorld(this.active);
    this.drag = {
      kind: "rotate",
      startAngleRad: Math.atan2(e.y - anchorWorld.y, e.x - anchorWorld.x),
      origAngleDeg: this.active.angleDeg,
    };
  }

  private onPointerMove(e: ViewportPointerPayload): void {
    if (!this.active) return;
    if ((this.activeTool === "hand" || this.activeTool === "zoom") && !this.drag) {
      return;
    }

    if (!this.drag) {
      const hit = this.hitTest(e.x, e.y);
      if (hit.cursor !== this.currentCursor) {
        this.currentCursor = hit.cursor;
        this.emitOverlayState();
      }
      return;
    }

    const tr = this.active;
    if (this.drag.kind === "anchor") {
      if (!this.drag.moved) {
        if (Math.hypot(e.clientX - this.drag.startClientX, e.clientY - this.drag.startClientY) < 4) {
          return;
        }
        this.drag.moved = true;
      }
      const rad = (-tr.angleDeg * Math.PI) / 180;
      const cos = Math.cos(rad);
      const sin = Math.sin(rad);
      const cx = tr.x + tr.width / 2;
      const cy = tr.y + tr.height / 2;
      const dx = e.x - cx;
      const dy = e.y - cy;
      let lx = dx * cos - dy * sin + tr.width / 2;
      let ly = dx * sin + dy * cos + tr.height / 2;

      if (this.snapEnabled) {
        const snapTol = 6 / Math.max(1, this.transform.zoom);
        const snapAxis = (val: number, len: number): number => {
          for (const target of [0, len / 2, len]) {
            if (Math.abs(val - target) <= snapTol) return target;
          }
          return Math.round(val);
        };
        lx = snapAxis(lx, tr.width);
        ly = snapAxis(ly, tr.height);
      }

      tr.anchorRatioX = lx / Math.max(1, tr.width);
      tr.anchorRatioY = ly / Math.max(1, tr.height);
      this.emitOverlayState();
      return;
    }

    if (this.drag.kind === "move") {
      let nx = this.drag.origX + (e.x - this.drag.startX);
      let ny = this.drag.origY + (e.y - this.drag.startY);
      if (this.snapEnabled) {
        nx = Math.round(nx);
        ny = Math.round(ny);
        const snapped = this.snapBoxPosition(nx, ny, tr.width, tr.height);
        nx = snapped.x;
        ny = snapped.y;
      }
      tr.x = nx;
      tr.y = ny;
      this.applyPreview();
      return;
    }

    if (this.drag.kind === "rotate") {
      const aw = this.getAnchorWorld(tr);
      const curAngle = Math.atan2(e.y - aw.y, e.x - aw.x);
      let deg = this.drag.origAngleDeg + ((curAngle - this.drag.startAngleRad) * 180) / Math.PI;
      if (this.isShiftDown) {
        deg = Math.round(deg / 5) * 5;
      } else if (this.snapEnabled) {
        deg = Math.round(deg);
      }
      this.setAngleAroundAnchor(tr, this.normalizeAngle(deg));
      this.applyPreview();
      return;
    }

    if (this.drag.kind === "skewX") {
      const unskewed = this.worldToUnskewedLocal(tr, e.x, e.y);
      const deltaX = unskewed.x - this.drag.startLocalX;
      const baseTan = Math.tan((this.drag.origSkewXDeg * Math.PI) / 180);
      let deg = (Math.atan(baseTan + deltaX / this.drag.leverY) * 180) / Math.PI;
      if (this.isShiftDown) {
        deg = Math.round(deg / 5) * 5;
      } else if (this.snapEnabled) {
        deg = Math.round(deg);
      }
      tr.skewXDeg = Math.max(-75, Math.min(75, deg));
      this.applyPreview();
      return;
    }

    if (this.drag.kind === "skewY") {
      const unskewed = this.worldToUnskewedLocal(tr, e.x, e.y);
      const deltaY = unskewed.y - this.drag.startLocalY;
      const baseTan = Math.tan((this.drag.origSkewYDeg * Math.PI) / 180);
      let deg = (Math.atan(baseTan + deltaY / this.drag.leverX) * 180) / Math.PI;
      if (this.isShiftDown) {
        deg = Math.round(deg / 5) * 5;
      } else if (this.snapEnabled) {
        deg = Math.round(deg);
      }
      tr.skewYDeg = Math.max(-75, Math.min(75, deg));
      this.applyPreview();
      return;
    }

    // Resize in local rotated space
    const rad = (tr.angleDeg * Math.PI) / 180;
    const cos = Math.cos(-rad);
    const sin = Math.sin(-rad);
    const cx = this.drag.origX + this.drag.origW / 2;
    const cy = this.drag.origY + this.drag.origH / 2;
    const dx = e.x - cx;
    const dy = e.y - cy;
    const localX = dx * cos - dy * sin + this.drag.origW / 2;
    const localY = dx * sin + dy * cos + this.drag.origH / 2;
    const h = this.drag.handle;

    if (!this.isAltDown) {
      // Default: resize symmetrically around the active anchor
      const axLocal = tr.anchorRatioX * this.drag.origW;
      const ayLocal = tr.anchorRatioY * this.drag.origH;
      let newW = this.drag.origW;
      let newH = this.drag.origH;

      if (h.includes("e") || h.includes("w")) {
        const origDistX = (h.includes("e") ? this.drag.origW : 0) - axLocal;
        if (Math.abs(origDistX) > 0.001) {
          const scaleX = (localX - axLocal) / origDistX;
          newW = Math.max(1, this.drag.origW * scaleX);
        }
      }
      if (h.includes("s") || h.includes("n")) {
        const origDistY = (h.includes("s") ? this.drag.origH : 0) - ayLocal;
        if (Math.abs(origDistY) > 0.001) {
          const scaleY = (localY - ayLocal) / origDistY;
          newH = Math.max(1, this.drag.origH * scaleY);
        }
      }

      if (this.isShiftDown || tr.aspectLocked) {
        const aspect = tr.aspectLocked
          ? tr.aspectRatio
          : this.drag.origW / Math.max(1, this.drag.origH);
        if (h === "n" || h === "s") {
          newW = newH * aspect;
        } else if (h === "e" || h === "w") {
          newH = newW / aspect;
        } else if (newW / newH > aspect) {
          newH = newW / aspect;
        } else {
          newW = newH * aspect;
        }
      }

      if (this.snapEnabled) {
        newW = Math.max(1, Math.round(newW));
        newH = Math.max(1, Math.round(newH));
      }

      this.setSizeAroundAnchor(tr, newW, newH);
      this.updateScalePercentFromSize(tr);
      this.applyPreview();
      return;
    }

    // Option/Alt held: resize only the dragged edge/corner (anchor opposite side)
    let minLX = 0;
    let maxLX = this.drag.origW;
    let minLY = 0;
    let maxLY = this.drag.origH;

    if (h.includes("w")) minLX = Math.min(this.drag.origW - 1, localX);
    if (h.includes("e")) maxLX = Math.max(1, localX);
    if (h.includes("n")) minLY = Math.min(this.drag.origH - 1, localY);
    if (h.includes("s")) maxLY = Math.max(1, localY);

    let newW = Math.max(1, maxLX - minLX);
    let newH = Math.max(1, maxLY - minLY);

    if (this.isShiftDown || tr.aspectLocked) {
      const aspect = tr.aspectLocked
        ? tr.aspectRatio
        : this.drag.origW / Math.max(1, this.drag.origH);
      if (h === "n" || h === "s") {
        newW = newH * aspect;
      } else if (h === "e" || h === "w") {
        newH = newW / aspect;
      } else if (newW / newH > aspect) {
        newH = newW / aspect;
      } else {
        newW = newH * aspect;
      }
      if (h.includes("w")) minLX = maxLX - newW;
      if (h.includes("n")) minLY = maxLY - newH;
    }

    if (this.snapEnabled) {
      newW = Math.max(1, Math.round(newW));
      newH = Math.max(1, Math.round(newH));
      minLX = Math.round(minLX);
      minLY = Math.round(minLY);
    }

    const offsetCenterX = minLX + newW / 2 - this.drag.origW / 2;
    const offsetCenterY = minLY + newH / 2 - this.drag.origH / 2;
    const wCos = Math.cos(rad);
    const wSin = Math.sin(rad);
    const newCX = cx + offsetCenterX * wCos - offsetCenterY * wSin;
    const newCY = cy + offsetCenterX * wSin + offsetCenterY * wCos;

    tr.width = newW;
    tr.height = newH;
    tr.x = this.snapEnabled ? Math.round(newCX - newW / 2) : newCX - newW / 2;
    tr.y = this.snapEnabled ? Math.round(newCY - newH / 2) : newCY - newH / 2;
    this.updateScalePercentFromSize(tr);
    this.applyPreview();
  }

  private onPointerUp(e: ViewportPointerPayload): void {
    const drag = this.drag;
    this.drag = null;
    if (!drag) return;
    if (drag.kind === "anchor" && !drag.moved) {
      this.openAnchorPopover(e.clientX, e.clientY);
      return;
    }
    if (this.samplingMode === "crisp") {
      this.applyPreview(false, true);
    }
    this.pushLocalSnapshot();
  }

  private applyPreview(
    preserveFocusedInput = false,
    refine = this.drag === null
  ): void {
    if (!this.active) return;
    const tr = this.active;

    // Fast synchronous non-destructive path for Smart Objects
    if (tr.targets.length === 1 && tr.targets[0].beforeSmart) {
      const target = tr.targets[0];
      const node = this.hub.doc.findNode(target.layerId);
      if (node && node.kind === "layer" && node.smart && target.smartSrcPixels) {
        const srcW = target.smartSrcW ?? tr.srcW;
        const srcH = target.smartSrcH ?? tr.srcH;
        const aw = this.getAnchorWorld(tr);
        const scaleX = Math.max(0.001, tr.width / Math.max(1, srcW));
        const scaleY = Math.max(0.001, tr.height / Math.max(1, srcH));

        node.smart.x = aw.x;
        node.smart.y = aw.y;
        node.smart.scaleX = scaleX;
        node.smart.scaleY = scaleY;
        node.smart.angleDeg = tr.angleDeg;
        node.smart.skewXDeg = tr.skewXDeg;
        node.smart.skewYDeg = tr.skewYDeg;
        node.smart.flipX = tr.flipX;
        node.smart.flipY = tr.flipY;
        node.smart.anchorX = tr.anchorRatioX;
        node.smart.anchorY = tr.anchorRatioY;
        node.smart.sampler = this.samplingMode;

        if (this.samplingMode === "rotsprite" && !target.smartRotCache) {
          target.smartRotCache = buildRotSpriteBuffer(
            target.smartSrcPixels,
            srcW,
            srcH
          );
        }
        if (this.samplingMode === "crisp" && !target.smartCrispCache) {
          target.smartCrispCache = buildCrispStructure(
            target.smartSrcPixels,
            srcW,
            srcH
          );
        }

        const rendered = resampleSmartBuffer(
          target.smartSrcPixels,
          srcW,
          srcH,
          tr.docW,
          tr.docH,
          {
            x: aw.x,
            y: aw.y,
            scaleX,
            scaleY,
            angleDeg: tr.angleDeg,
            skewXDeg: tr.skewXDeg,
            skewYDeg: tr.skewYDeg,
            flipX: tr.flipX,
            flipY: tr.flipY,
            anchorX: tr.anchorRatioX,
            anchorY: tr.anchorRatioY,
            sampler: this.samplingMode,
          },
          this.samplingMode === "rotsprite" ? target.smartRotCache ?? undefined : undefined,
          this.samplingMode === "crisp" ? target.smartCrispCache ?? undefined : undefined,
          refine
        );
        node.pixels = rendered.pixels;
        node.overscan = rendered.overscan;
      }

      this.syncInputs(preserveFocusedInput);
      this.hub.events.emit("document:dirty", {});
      this.emitOverlayState();
      return;
    }

    const corners = [
      this.localToWorld(tr, 0, 0),
      this.localToWorld(tr, tr.width, 0),
      this.localToWorld(tr, tr.width, tr.height),
      this.localToWorld(tr, 0, tr.height),
    ];
    let minX = Infinity;
    let maxX = -Infinity;
    let minY = Infinity;
    let maxY = -Infinity;
    for (const c of corners) {
      if (c.x < minX) minX = c.x;
      if (c.x > maxX) maxX = c.x;
      if (c.y < minY) minY = c.y;
      if (c.y > maxY) maxY = c.y;
    }

    const minPX = Math.floor(minX) - 1;
    const maxPX = Math.ceil(maxX) + 1;
    const minPY = Math.floor(minY) - 1;
    const maxPY = Math.ceil(maxY) + 1;

    const sym = tr.symmetry;
    const symTransforms = sym ? getSymmetryTransforms(sym.preset) : null;
    const clipToSector = sym !== null && sym.clipMode === "clipped";
    const tiledMode: TiledMode = normalizeTiledMode(
      this.hub.doc.getState().rulers.tiledMode
    );
    const tx = isTiledX(tiledMode);
    const ty = isTiledY(tiledMode);

    // Expand destination bounds to cover all mirrored branch bounding boxes
    let reqMinX = minPX;
    let reqMinY = minPY;
    let reqMaxX = maxPX + 1;
    let reqMaxY = maxPY + 1;
    if (sym && symTransforms) {
      const boxCorners = [
        { x: minPX, y: minPY },
        { x: maxPX, y: minPY },
        { x: minPX, y: maxPY },
        { x: maxPX, y: maxPY },
      ];
      for (const c of boxCorners) {
        for (let bi = 1; bi < symTransforms.length; bi++) {
          const mp = symTransforms[bi](c.x, c.y, sym.cx, sym.cy);
          if (mp.x < reqMinX) reqMinX = mp.x;
          if (mp.y < reqMinY) reqMinY = mp.y;
          if (mp.x + 1 > reqMaxX) reqMaxX = mp.x + 1;
          if (mp.y + 1 > reqMaxY) reqMaxY = mp.y + 1;
        }
      }
    }
    if (tx) {
      reqMinX = 0;
      reqMaxX = tr.docW;
    }
    if (ty) {
      reqMinY = 0;
      reqMaxY = tr.docH;
    }

    const normalizedAngle = ((tr.angleDeg % 360) + 360) % 360;
    const isOrthoAngle =
      normalizedAngle === 0 ||
      normalizedAngle === 90 ||
      normalizedAngle === 180 ||
      normalizedAngle === 270;
    const isOrthoNoSkew =
      tr.skewXDeg === 0 && tr.skewYDeg === 0 && isOrthoAngle;
    const isPureMoveOrOrtho1x =
      isOrthoNoSkew && tr.width === tr.srcW && tr.height === tr.srcH;
    const tryCrisp = this.samplingMode === "crisp" && !isOrthoNoSkew;
    const tryRotSprite = this.samplingMode === "rotsprite" && !isOrthoNoSkew;
    const tryBilinear =
      this.samplingMode === "bilinear" && !isPureMoveOrOrtho1x;
    const tryBicubic =
      this.samplingMode === "bicubic" && !isPureMoveOrOrtho1x;

    const l0 = this.worldToLocal(tr, 0, 0);
    const lx1 = this.worldToLocal(tr, 1, 0);
    const ly1 = this.worldToLocal(tr, 0, 1);

    // For axis-aligned nearest sampling, align half-pixel box origins (e.g. odd size
    // centered on an even sprite) to integer pixel centers so all four edges are
    // sampled symmetrically without cropping the right/bottom border.
    const boxW = maxX - minX;
    const boxH = maxY - minY;
    const snapWorldX =
      isOrthoNoSkew && !tryBicubic && Math.abs(boxW - Math.round(boxW)) < 1e-4;
    const snapWorldY =
      isOrthoNoSkew && !tryBicubic && Math.abs(boxH - Math.round(boxH)) < 1e-4;
    const sampleShiftX = snapWorldX
      ? minX - Math.floor(minX + 0.5 - 1e-6)
      : 0;
    const sampleShiftY = snapWorldY
      ? minY - Math.floor(minY + 0.5 - 1e-6)
      : 0;

    for (const target of tr.targets) {
      const node = this.hub.doc.findNode(target.layerId);
      if (!node || node.kind !== "layer") continue;

      // Lossless vector transform for non-destructive shape layers.
      if (target.beforeShape) {
        const { nextShape } = this.buildTransformedShapeData(tr, target);
        node.shape = nextShape;
        node.pixels = rasterizeShapeLayerData(nextShape, tr.docW, tr.docH);
        node.overscan = undefined;
        continue;
      }

      // Always write into a unified buffer so off-canvas pixels are preserved in overscan
      const dst: UnifiedLayerBuffer = {
        minX: target.baseUnified.minX,
        minY: target.baseUnified.minY,
        width: target.baseUnified.width,
        height: target.baseUnified.height,
        pixels: new Uint32Array(target.baseUnified.pixels),
      };
      ensureUnifiedBounds(dst, reqMinX, reqMinY, reqMaxX, reqMaxY, 0);

      for (let bi = 0; bi < target.branches.length; bi++) {
        const branch = target.branches[bi];
        const tf = symTransforms ? symTransforms[bi] : null;

        if (tryCrisp) {
          if (!branch.crispCache) {
            branch.crispCache = buildCrispStructure(branch.srcPixels, tr.srcW, tr.srcH);
          }
          renderCrispRegion(branch.crispCache, {
            minX: minPX,
            maxX: maxPX,
            minY: minPY,
            maxY: maxPY,
            acceptPixel: clipToSector
              ? (px, py) => isPointInSymmetrySector(px, py, tr.primarySector, sym!)
              : undefined,
            inverseMap: (wx, wy, out) => {
              const local = this.worldToLocal(
                tr,
                wx + sampleShiftX,
                wy + sampleShiftY
              );
              if (!local) return false;
              out.fx = tr.flipX
                ? ((tr.width - local.x) / tr.width) * tr.srcW
                : (local.x / tr.width) * tr.srcW;
              out.fy = tr.flipY
                ? ((tr.height - local.y) / tr.height) * tr.srcH
                : (local.y / tr.height) * tr.srcH;
              return true;
            },
            refine,
            writePixel: (px, py, src) => {
              const rawDp = tf ? tf(px, py, sym!.cx, sym!.cy) : { x: px, y: py };
              const dp =
                tiledMode !== "off"
                  ? wrapTilePoint(rawDp.x, rawDp.y, tr.docW, tr.docH, tiledMode)
                  : rawDp;
              const idx = (dp.y - dst.minY) * dst.width + (dp.x - dst.minX);
              dst.pixels[idx] = this.blendPixel(
                dst.pixels[idx],
                src,
                Boolean(target.respectAlphaLock)
              );
            },
          });
          continue;
        }

        if (tryRotSprite && !branch.rotCache) {
          branch.rotCache = buildRotSpriteBuffer(branch.srcPixels, tr.srcW, tr.srcH);
        }

        const rot = tryRotSprite ? branch.rotCache : null;
        const useRot = Boolean(rot && rot.factor > 1 && l0 && lx1 && ly1);
        const samplePixels = useRot ? rot!.pixels : branch.srcPixels;
        const sampleW = useRot ? rot!.width : tr.srcW;
        const sampleH = useRot ? rot!.height : tr.srcH;

        const rawStepXx = l0 && lx1 ? ((lx1.x - l0.x) / tr.width) * sampleW : 0;
        const rawStepXy = l0 && lx1 ? ((lx1.y - l0.y) / tr.height) * sampleH : 0;
        const rawStepYx = l0 && ly1 ? ((ly1.x - l0.x) / tr.width) * sampleW : 0;
        const rawStepYy = l0 && ly1 ? ((ly1.y - l0.y) / tr.height) * sampleH : 0;
        const stepXx = tr.flipX ? -rawStepXx : rawStepXx;
        const stepXy = tr.flipY ? -rawStepXy : rawStepXy;
        const stepYx = tr.flipX ? -rawStepYx : rawStepYx;
        const stepYy = tr.flipY ? -rawStepYy : rawStepYy;

        for (let py = minPY; py <= maxPY; py++) {
          for (let px = minPX; px <= maxPX; px++) {
            if (
              clipToSector &&
              !isPointInSymmetrySector(px, py, tr.primarySector, sym!)
            ) {
              continue;
            }
            const local = this.worldToLocal(
              tr,
              px + 0.5 + sampleShiftX,
              py + 0.5 + sampleShiftY
            );
            if (!local) continue;

            const fx = tr.flipX
              ? ((tr.width - local.x) / tr.width) * sampleW
              : (local.x / tr.width) * sampleW;
            const fy = tr.flipY
              ? ((tr.height - local.y) / tr.height) * sampleH
              : (local.y / tr.height) * sampleH;

            let src: number;
            if (useRot) {
              if (fx < -1 || fy < -1 || fx > sampleW + 1 || fy > sampleH + 1) continue;
              src = sampleRotSpriteMode(
                samplePixels,
                sampleW,
                sampleH,
                fx,
                fy,
                stepXx,
                stepXy,
                stepYx,
                stepYy
              );
            } else if (tryBilinear) {
              if (fx < -1 || fy < -1 || fx > sampleW + 1 || fy > sampleH + 1) continue;
              src = sampleBilinear(samplePixels, sampleW, sampleH, fx, fy);
            } else if (tryBicubic) {
              if (fx < -1.5 || fy < -1.5 || fx > sampleW + 1.5 || fy > sampleH + 1.5) continue;
              src = sampleBicubic(samplePixels, sampleW, sampleH, fx, fy);
            } else {
              const sx = Math.floor(fx);
              const sy = Math.floor(fy);
              if (sx < 0 || sy < 0 || sx >= sampleW || sy >= sampleH) continue;
              src = samplePixels[sy * sampleW + sx];
            }

            if (src === 0) continue;

            const rawDp = tf ? tf(px, py, sym!.cx, sym!.cy) : { x: px, y: py };
            const dp =
              tiledMode !== "off"
                ? wrapTilePoint(rawDp.x, rawDp.y, tr.docW, tr.docH, tiledMode)
                : rawDp;
            const idx = (dp.y - dst.minY) * dst.width + (dp.x - dst.minX);
            dst.pixels[idx] = this.blendPixel(
              dst.pixels[idx],
              src,
              Boolean(target.respectAlphaLock)
            );
          }
        }
      }

      syncUnifiedToLayer(dst, node, tr.docW, tr.docH);
    }

    this.syncInputs(preserveFocusedInput);
    this.hub.events.emit("document:dirty", {});
    this.emitOverlayState();
  }

  private blendPixel(
    dst: PackedColor,
    src: PackedColor,
    alphaLocked = false
  ): PackedColor {
    const dstA = (dst >>> 24) & 0xff;
    if (alphaLocked && dstA === 0) return dst;
    if (dst === 0) return src;
    const sa = ((src >>> 24) & 0xff) / 255;
    if (sa >= 1) {
      return alphaLocked
        ? (((src & 0x00ffffff) | (dstA << 24)) >>> 0)
        : src;
    }
    if (sa <= 0) return dst;
    const da = dstA / 255;
    const invSa = 1 - sa;
    const outA = sa + da * invSa;
    if (outA <= 0) return 0;

    const r = Math.round(((src & 0xff) * sa + (dst & 0xff) * da * invSa) / outA);
    const g = Math.round((((src >>> 8) & 0xff) * sa + ((dst >>> 8) & 0xff) * da * invSa) / outA);
    const b = Math.round((((src >>> 16) & 0xff) * sa + ((dst >>> 16) & 0xff) * da * invSa) / outA);
    const finalA = alphaLocked ? dstA : Math.round(outA * 255);
    return packRgba(r, g, b, finalA);
  }

  private snapBoxPosition(
    x: number,
    y: number,
    w: number,
    h: number
  ): { x: number; y: number } {
    const threshold = Math.max(0.5, 6 / Math.max(1, this.transform.zoom));
    const docW = this.active?.docW ?? 0;
    const docH = this.active?.docH ?? 0;

    const snapXTargets = [0, docW];
    const snapYTargets = [0, docH];
    if (this.guidesVisible) {
      for (const g of this.guides) {
        if (g.angleDeg !== undefined && g.angleDeg !== 0 && g.angleDeg !== 90) continue;
        if (g.axis === "x") snapXTargets.push(g.pos);
        else snapYTargets.push(g.pos);
      }
    }

    let bestX = x;
    let bestDX = threshold;
    for (const target of snapXTargets) {
      if (Math.abs(x - target) < bestDX) {
        bestDX = Math.abs(x - target);
        bestX = target;
      }
      if (Math.abs(x + w - target) < bestDX) {
        bestDX = Math.abs(x + w - target);
        bestX = target - w;
      }
    }

    let bestY = y;
    let bestDY = threshold;
    for (const target of snapYTargets) {
      if (Math.abs(y - target) < bestDY) {
        bestDY = Math.abs(y - target);
        bestY = target;
      }
      if (Math.abs(y + h - target) < bestDY) {
        bestDY = Math.abs(y + h - target);
        bestY = target - h;
      }
    }

    return { x: bestX, y: bestY };
  }

  private hitTest(
    rawX: number,
    rawY: number
  ): {
    handle: HandleId | null;
    skewAxis: "x" | "y" | null;
    isRotateHandle: boolean;
    isAnchor: boolean;
    inside: boolean;
    cursor: string;
  } {
    if (!this.active) {
      return {
        handle: null,
        skewAxis: null,
        isRotateHandle: false,
        isAnchor: false,
        inside: false,
        cursor: "default",
      };
    }
    const tr = this.active;
    const zoom = Math.max(1, this.transform.zoom);
    const tol = 7 / zoom;

    const anchorW = this.getAnchorWorld(tr);
    if (Math.hypot(rawX - anchorW.x, rawY - anchorW.y) <= tol + 1 / zoom) {
      return {
        handle: null,
        skewAxis: null,
        isRotateHandle: false,
        isAnchor: true,
        inside: true,
        cursor: CURSOR_CROSSHAIR,
      };
    }

    // Skew handles: bottom-center (horizontal shear) & right-center (vertical shear)
    const badgeTol = 14 / zoom;
    const badgeDist = 28 / zoom;
    if (!tr.skewDisabled) {
      const bottomCenter = this.localToWorld(tr, tr.width / 2, tr.height);
      const bottomOuter = this.localToWorld(tr, tr.width / 2, tr.height + 1);
      const bLen = Math.hypot(bottomOuter.x - bottomCenter.x, bottomOuter.y - bottomCenter.y) || 1;
      const skewBottomX = bottomCenter.x + ((bottomOuter.x - bottomCenter.x) / bLen) * badgeDist;
      const skewBottomY = bottomCenter.y + ((bottomOuter.y - bottomCenter.y) / bLen) * badgeDist;
      if (Math.hypot(rawX - skewBottomX, rawY - skewBottomY) <= badgeTol) {
        const bStart = this.localToWorld(tr, 0, tr.height);
        const bEnd = this.localToWorld(tr, tr.width, tr.height);
        const bDeg = (Math.atan2(bEnd.y - bStart.y, bEnd.x - bStart.x) * 180) / Math.PI;
        return {
          handle: null,
          skewAxis: "x",
          isRotateHandle: false,
          isAnchor: false,
          inside: false,
          cursor: getRotatedResizeCursor(bDeg),
        };
      }

      const rightCenter = this.localToWorld(tr, tr.width, tr.height / 2);
      const rightOuter = this.localToWorld(tr, tr.width + 1, tr.height / 2);
      const rLen = Math.hypot(rightOuter.x - rightCenter.x, rightOuter.y - rightCenter.y) || 1;
      const skewRightX = rightCenter.x + ((rightOuter.x - rightCenter.x) / rLen) * badgeDist;
      const skewRightY = rightCenter.y + ((rightOuter.y - rightCenter.y) / rLen) * badgeDist;
      if (Math.hypot(rawX - skewRightX, rawY - skewRightY) <= badgeTol) {
        const rStart = this.localToWorld(tr, tr.width, 0);
        const rEnd = this.localToWorld(tr, tr.width, tr.height);
        const rDeg = (Math.atan2(rEnd.y - rStart.y, rEnd.x - rStart.x) * 180) / Math.PI;
        return {
          handle: null,
          skewAxis: "y",
          isRotateHandle: false,
          isAnchor: false,
          inside: false,
          cursor: getRotatedResizeCursor(rDeg),
        };
      }
    }

    const topCenter = this.localToWorld(tr, tr.width / 2, 0);
    const topOuter = this.localToWorld(tr, tr.width / 2, -1);
    const tLen = Math.hypot(topOuter.x - topCenter.x, topOuter.y - topCenter.y) || 1;
    const rotHandleX = topCenter.x + ((topOuter.x - topCenter.x) / tLen) * badgeDist;
    const rotHandleY = topCenter.y + ((topOuter.y - topCenter.y) / tLen) * badgeDist;
    if (Math.hypot(rawX - rotHandleX, rawY - rotHandleY) <= badgeTol) {
      return {
        handle: null,
        skewAxis: null,
        isRotateHandle: true,
        isAnchor: false,
        inside: false,
        cursor: CURSOR_ROTATE,
      };
    }

    const handles: Array<{ id: HandleId; x: number; y: number }> = [
      { id: "nw", x: 0, y: 0 },
      { id: "n", x: tr.width / 2, y: 0 },
      { id: "ne", x: tr.width, y: 0 },
      { id: "e", x: tr.width, y: tr.height / 2 },
      { id: "se", x: tr.width, y: tr.height },
      { id: "s", x: tr.width / 2, y: tr.height },
      { id: "sw", x: 0, y: tr.height },
      { id: "w", x: 0, y: tr.height / 2 },
    ];

    const centerW = this.localToWorld(tr, tr.width / 2, tr.height / 2);
    const getHandleCursor = (h: { id: HandleId; x: number; y: number }, hw: { x: number; y: number }): string => {
      if (h.id === "n" || h.id === "s") {
        // Compute vector strictly perpendicular to the top/bottom edge in screen space.
        const eStart = this.localToWorld(tr, 0, h.y);
        const eEnd = this.localToWorld(tr, tr.width, h.y);
        const tx = eEnd.x - eStart.x;
        const ty = eEnd.y - eStart.y;
        const normalDeg = (Math.atan2(tx, -ty) * 180) / Math.PI;
        return getRotatedResizeCursor(normalDeg);
      }
      if (h.id === "e" || h.id === "w") {
        // Compute vector strictly perpendicular to the left/right edge in screen space.
        const eStart = this.localToWorld(tr, h.x, 0);
        const eEnd = this.localToWorld(tr, h.x, tr.height);
        const tx = eEnd.x - eStart.x;
        const ty = eEnd.y - eStart.y;
        const normalDeg = (Math.atan2(tx, -ty) * 180) / Math.PI;
        return getRotatedResizeCursor(normalDeg);
      }
      // Corner handle: orient along the diagonal from box center to corner in screen space.
      const diagDeg = (Math.atan2(hw.y - centerW.y, hw.x - centerW.x) * 180) / Math.PI;
      return getRotatedResizeCursor(diagDeg);
    };

    for (const h of handles) {
      const hw = this.localToWorld(tr, h.x, h.y);
      if (Math.abs(rawX - hw.x) <= tol && Math.abs(rawY - hw.y) <= tol) {
        return {
          handle: h.id,
          skewAxis: null,
          isRotateHandle: false,
          isAnchor: false,
          inside: true,
          cursor: getHandleCursor(h, hw),
        };
      }
    }

    const local = this.worldToLocal(tr, rawX, rawY);
    const inside =
      local !== null &&
      local.x >= 0 &&
      local.x <= tr.width &&
      local.y >= 0 &&
      local.y <= tr.height;
    return {
      handle: null,
      skewAxis: null,
      isRotateHandle: false,
      isAnchor: false,
      inside,
      cursor: inside ? CURSOR_MOVE : CURSOR_ROTATE,
    };
  }

  private localToWorld(
    tr: ActiveTransform,
    lx: number,
    ly: number
  ): { x: number; y: number } {
    const aw = this.getAnchorWorld(tr);
    const lxRel = lx - tr.anchorRatioX * tr.width;
    const lyRel = ly - tr.anchorRatioY * tr.height;
    const shX = Math.tan((tr.skewXDeg * Math.PI) / 180);
    const shY = Math.tan((tr.skewYDeg * Math.PI) / 180);
    const sx = lxRel + shX * lyRel;
    const sy = lyRel + shY * lxRel;
    const rad = (tr.angleDeg * Math.PI) / 180;
    const cos = Math.cos(rad);
    const sin = Math.sin(rad);
    return {
      x: aw.x + sx * cos - sy * sin,
      y: aw.y + sx * sin + sy * cos,
    };
  }

  private worldToLocal(
    tr: ActiveTransform,
    wx: number,
    wy: number
  ): { x: number; y: number } | null {
    const aw = this.getAnchorWorld(tr);
    const dx = wx - aw.x;
    const dy = wy - aw.y;
    const rad = (-tr.angleDeg * Math.PI) / 180;
    const cos = Math.cos(rad);
    const sin = Math.sin(rad);
    const sx = dx * cos - dy * sin;
    const sy = dx * sin + dy * cos;

    const shX = Math.tan((tr.skewXDeg * Math.PI) / 180);
    const shY = Math.tan((tr.skewYDeg * Math.PI) / 180);
    const det = 1 - shX * shY;
    if (Math.abs(det) < 1e-4) return null;

    const lxRel = (sx - shX * sy) / det;
    const lyRel = (sy - shY * sx) / det;
    return {
      x: lxRel + tr.anchorRatioX * tr.width,
      y: lyRel + tr.anchorRatioY * tr.height,
    };
  }

  private worldToUnskewedLocal(
    tr: ActiveTransform,
    wx: number,
    wy: number
  ): { x: number; y: number } {
    const aw = this.getAnchorWorld(tr);
    const dx = wx - aw.x;
    const dy = wy - aw.y;
    const rad = (-tr.angleDeg * Math.PI) / 180;
    const cos = Math.cos(rad);
    const sin = Math.sin(rad);
    return {
      x: dx * cos - dy * sin + tr.anchorRatioX * tr.width,
      y: dx * sin + dy * cos + tr.anchorRatioY * tr.height,
    };
  }

  private getOppositeAnchor(
    handle: HandleId,
    w: number,
    h: number
  ): { x: number; y: number } {
    return {
      x: handle.includes("w") ? w : handle.includes("e") ? 0 : w / 2,
      y: handle.includes("n") ? h : handle.includes("s") ? 0 : h / 2,
    };
  }

  private syncInputs(preserveFocusedInput = false): void {
    if (!this.active) return;
    if (!preserveFocusedInput || document.activeElement !== this.widthInput) {
      this.widthInput.value = String(Math.round(this.active.width));
    }
    if (!preserveFocusedInput || document.activeElement !== this.heightInput) {
      this.heightInput.value = String(Math.round(this.active.height));
    }
    if (!preserveFocusedInput || document.activeElement !== this.scaleInput) {
      this.scaleInput.value =
        this.active.scalePercent !== null
          ? String(this.active.scalePercent)
          : "";
    }
    this.angleInput.value = String(Math.round(this.active.angleDeg));
    this.skewXInput.value = String(Math.round(this.active.skewXDeg));
    this.skewYInput.value = String(Math.round(this.active.skewYDeg));
    this.flipXBtn.classList.toggle("is-active", this.active.flipX);
    this.flipYBtn.classList.toggle("is-active", this.active.flipY);
    this.syncAspectLinkBtn();
  }

  private syncAspectLinkBtn(): void {
    const linked = Boolean(this.active?.aspectLocked);
    this.aspectLinkBtn.classList.toggle("is-active", linked);
    this.aspectLinkBtn.title = linked
      ? "Unlock aspect ratio"
      : "Lock current aspect ratio";
    setIcon(this.aspectLinkBtn, linked ? "link" : "unlink");
  }

  private applyDimensionInput(axis: "w" | "h", commit: boolean): void {
    if (!this.active) return;
    const tr = this.active;
    const input = axis === "w" ? this.widthInput : this.heightInput;
    const rawStr = input.value.trim();
    if (rawStr === "") {
      if (commit) this.syncInputs(false);
      return;
    }
    const raw = Number(rawStr);
    if (!Number.isFinite(raw) || raw < 1) {
      if (commit) this.syncInputs(false);
      return;
    }

    const val = Math.max(1, Math.round(raw));
    let nextW = tr.width;
    let nextH = tr.height;
    if (axis === "w") {
      nextW = val;
      if (tr.aspectLocked) {
        nextH = Math.max(1, Math.round(nextW / tr.aspectRatio));
      }
    } else {
      nextH = val;
      if (tr.aspectLocked) {
        nextW = Math.max(1, Math.round(nextH * tr.aspectRatio));
      }
    }

    this.setSizeAroundAnchor(tr, nextW, nextH);
    this.updateScalePercentFromSize(tr);
    this.applyPreview(!commit);
    if (commit) {
      this.pushLocalSnapshot();
    }
  }

  private applyScaleInput(commit: boolean): void {
    if (!this.active) return;
    const tr = this.active;
    const rawStr = this.scaleInput.value.trim();
    if (rawStr === "") {
      if (commit) this.syncInputs(false);
      return;
    }
    const raw = Number(rawStr);
    if (!Number.isFinite(raw) || raw < 1) {
      if (commit) this.syncInputs(false);
      return;
    }

    const pct = Math.max(1, Math.round(raw * 10) / 10);
    const nextW = Math.max(1, Math.round((tr.srcW * pct) / 100));
    const origRatio = tr.srcW / Math.max(1, tr.srcH);
    const hasCustomLockedRatio =
      tr.aspectLocked && Math.abs(tr.aspectRatio - origRatio) > 1e-4;
    const nextH = hasCustomLockedRatio
      ? Math.max(1, Math.round(nextW / tr.aspectRatio))
      : Math.max(1, Math.round((tr.srcH * pct) / 100));

    tr.scalePercent = pct;
    this.setSizeAroundAnchor(tr, nextW, nextH);
    this.applyPreview(!commit);
    if (commit) {
      this.pushLocalSnapshot();
    }
  }

  private updateScalePercentFromSize(tr: ActiveTransform): void {
    const pctX = (tr.width / Math.max(1, tr.srcW)) * 100;
    const pctY = (tr.height / Math.max(1, tr.srcH)) * 100;
    const avgPct = (pctX + pctY) / 2;
    const rounded = Math.max(1, Math.round(avgPct * 10) / 10);
    const intPct = Math.max(1, Math.round(avgPct));
    const checkPct =
      Math.round((tr.srcW * intPct) / 100) === tr.width &&
      Math.round((tr.srcH * intPct) / 100) === tr.height
        ? intPct
        : rounded;
    const isUniform =
      Math.round((tr.srcW * checkPct) / 100) === tr.width &&
      Math.round((tr.srcH * checkPct) / 100) === tr.height;
    if (isUniform) {
      tr.scalePercent = checkPct;
    } else if (Math.abs(pctX - pctY) < 0.5) {
      tr.scalePercent = rounded;
    } else {
      tr.scalePercent = null;
    }
  }

  private getAnchorWorld(tr: ActiveTransform): { x: number; y: number } {
    const cx = tr.x + tr.width / 2;
    const cy = tr.y + tr.height / 2;
    const ox = (tr.anchorRatioX - 0.5) * tr.width;
    const oy = (tr.anchorRatioY - 0.5) * tr.height;
    const rad = (tr.angleDeg * Math.PI) / 180;
    const cos = Math.cos(rad);
    const sin = Math.sin(rad);
    return {
      x: cx + ox * cos - oy * sin,
      y: cy + ox * sin + oy * cos,
    };
  }

  private setAngleAroundAnchor(tr: ActiveTransform, nextAngleDeg: number): void {
    const anchor = this.getAnchorWorld(tr);
    const ox = (tr.anchorRatioX - 0.5) * tr.width;
    const oy = (tr.anchorRatioY - 0.5) * tr.height;
    const rad = (nextAngleDeg * Math.PI) / 180;
    const cos = Math.cos(rad);
    const sin = Math.sin(rad);
    const newCX = anchor.x - (ox * cos - oy * sin);
    const newCY = anchor.y - (ox * sin + oy * cos);
    tr.angleDeg = nextAngleDeg;
    tr.x = newCX - tr.width / 2;
    tr.y = newCY - tr.height / 2;
  }

  private setSizeAroundAnchor(
    tr: ActiveTransform,
    nextW: number,
    nextH: number
  ): void {
    const anchor = this.getAnchorWorld(tr);
    const ox = (tr.anchorRatioX - 0.5) * nextW;
    const oy = (tr.anchorRatioY - 0.5) * nextH;
    const rad = (tr.angleDeg * Math.PI) / 180;
    const cos = Math.cos(rad);
    const sin = Math.sin(rad);
    const newCX = anchor.x - (ox * cos - oy * sin);
    const newCY = anchor.y - (ox * sin + oy * cos);
    tr.width = nextW;
    tr.height = nextH;
    tr.x = newCX - nextW / 2;
    tr.y = newCY - nextH / 2;
  }

  private handleArrowKey(e: KeyboardEvent): void {
    if (!this.active) return;
    const tr = this.active;
    const isMod = e.metaKey || e.ctrlKey;
    const isAlt = e.altKey;
    const step = e.shiftKey ? 10 : 1;

    if (isAlt && !isMod) {
      if (e.key === "ArrowLeft") {
        if (this.active.skewDisabled) return;
        tr.skewXDeg = Math.max(-75, Math.min(75, tr.skewXDeg - step));
      } else if (e.key === "ArrowRight") {
        if (this.active.skewDisabled) return;
        tr.skewXDeg = Math.max(-75, Math.min(75, tr.skewXDeg + step));
      } else if (e.key === "ArrowUp") {
        if (this.active.skewDisabled) return;
        tr.skewYDeg = Math.max(-75, Math.min(75, tr.skewYDeg - step));
      } else if (e.key === "ArrowDown") {
        if (this.active.skewDisabled) return;
        tr.skewYDeg = Math.max(-75, Math.min(75, tr.skewYDeg + step));
      }
    } else if (isMod && !isAlt) {
      if (e.key === "ArrowLeft") {
        this.setAngleAroundAnchor(tr, this.normalizeAngle(tr.angleDeg - step));
      } else if (e.key === "ArrowRight") {
        this.setAngleAroundAnchor(tr, this.normalizeAngle(tr.angleDeg + step));
      } else {
        return;
      }
    } else if (!isMod && !isAlt) {
      if (e.key === "ArrowLeft") {
        tr.x -= step;
      } else if (e.key === "ArrowRight") {
        tr.x += step;
      } else if (e.key === "ArrowUp") {
        tr.y -= step;
      } else if (e.key === "ArrowDown") {
        tr.y += step;
      }
    } else {
      return;
    }

    this.applyPreview();
    this.syncInputs();
    this.pushLocalSnapshot();
  }

  private closeContextMenu(): void {
    if (this.contextMenuCleanup) {
      this.contextMenuCleanup();
      this.contextMenuCleanup = null;
    }
    if (this.contextMenuEl) {
      this.contextMenuEl.remove();
      this.contextMenuEl = null;
    }
  }

  private openContextMenu(clientX: number, clientY: number): void {
    this.closeContextMenu();
    const tr = this.active;
    if (!tr) return;

    const menu = document.createElement("div");
    menu.className = "pryma-context-menu";
    menu.addEventListener("pointerdown", (ev) => ev.stopPropagation());
    menu.addEventListener("contextmenu", (ev) => ev.preventDefault());

    const addItem = (label: string, onClick: () => void, title?: string) => {
      const btn = document.createElement("button");
      btn.type = "button";
      btn.className = "pryma-context-item";
      if (title) btn.title = title;
      const lbl = document.createElement("span");
      lbl.textContent = label;
      btn.appendChild(lbl);
      btn.addEventListener("click", () => {
        this.closeContextMenu();
        onClick();
      });
      menu.appendChild(btn);
    };

    addItem("Flip Horizontal", () => {
      if (!this.active) return;
      this.active.flipX = !this.active.flipX;
      this.applyPreview();
      this.pushLocalSnapshot();
    });

    addItem("Flip Vertical", () => {
      if (!this.active) return;
      this.active.flipY = !this.active.flipY;
      this.applyPreview();
      this.pushLocalSnapshot();
    });

    const isSmart =
      tr.targets.length === 1 && Boolean(tr.targets[0].beforeSmart);
    if (isSmart) {
      const div = document.createElement("div");
      div.className = "pryma-context-divider";
      menu.appendChild(div);
      addItem(
        "Restore",
        () => this.restoreSmartTransform(),
        "Restore Smart Object transform while preserving its Move position"
      );
    }

    document.body.appendChild(menu);
    const rect = menu.getBoundingClientRect();
    const left = Math.max(8, Math.min(window.innerWidth - rect.width - 8, clientX));
    const top = Math.max(8, Math.min(window.innerHeight - rect.height - 8, clientY));
    menu.style.left = `${left}px`;
    menu.style.top = `${top}px`;

    const onOutsideDown = (ev: PointerEvent) => {
      if (!menu.contains(ev.target as Node)) {
        this.closeContextMenu();
      }
    };
    const onKeyDown = (ev: KeyboardEvent) => {
      if (ev.key === "Escape") {
        ev.stopPropagation();
        this.closeContextMenu();
      }
    };
    window.addEventListener("pointerdown", onOutsideDown, true);
    window.addEventListener("keydown", onKeyDown, true);

    this.contextMenuEl = menu;
    this.contextMenuCleanup = () => {
      window.removeEventListener("pointerdown", onOutsideDown, true);
      window.removeEventListener("keydown", onKeyDown, true);
    };
  }

  private openAnchorPopover(clientX: number, clientY: number): void {
    this.closeAnchorPopover();
    if (!this.active) return;

    const pop = document.createElement("div");
    pop.className = "pryma-anchor-popover";
    pop.addEventListener("pointerdown", (e) => e.stopPropagation());
    pop.addEventListener("contextmenu", (e) => {
      e.preventDefault();
      e.stopPropagation();
    });

    const grid = document.createElement("div");
    grid.className = "pryma-anchor-grid";
    const ratios = [0, 0.5, 1];
    for (const ry of ratios) {
      for (const rx of ratios) {
        const btn = document.createElement("button");
        btn.type = "button";
        btn.className = "pryma-anchor-dot";
        const match =
          Math.abs(rx - this.active.anchorRatioX) < 0.01 &&
          Math.abs(ry - this.active.anchorRatioY) < 0.01;
        if (match) btn.classList.add("is-active");
        btn.addEventListener("click", () => {
          if (!this.active) return;
          this.active.anchorRatioX = rx;
          this.active.anchorRatioY = ry;
          this.closeAnchorPopover();
          this.emitOverlayState();
          this.pushLocalSnapshot();
        });
        grid.appendChild(btn);
      }
    }

    pop.appendChild(grid);
    document.body.appendChild(pop);

    const rect = pop.getBoundingClientRect();
    const rawX =
      this.hub.handedness === "left"
        ? clientX - rect.width - 14
        : clientX + 14;
    const x = Math.max(8, Math.min(rawX, window.innerWidth - rect.width - 8));
    const y = Math.max(8, Math.min(clientY - rect.height / 2, window.innerHeight - rect.height - 8));
    pop.style.left = `${x}px`;
    pop.style.top = `${y}px`;

    const onOutside = (ev: PointerEvent) => {
      if (ev.target instanceof Node && !pop.contains(ev.target)) {
        this.closeAnchorPopover();
        window.removeEventListener("pointerdown", onOutside, true);
      }
    };
    window.addEventListener("pointerdown", onOutside, true);
    this.anchorPopoverEl = pop;
  }

  private closeAnchorPopover(): void {
    if (this.anchorPopoverEl) {
      this.anchorPopoverEl.remove();
      this.anchorPopoverEl = null;
    }
  }

  private syncAnchorTrigger(): void {
    if (!this.active) return;
    const ratios = [0, 0.5, 1];
    let idx = 0;
    for (const ry of ratios) {
      for (const rx of ratios) {
        const match =
          Math.abs(rx - this.active.anchorRatioX) < 0.01 &&
          Math.abs(ry - this.active.anchorRatioY) < 0.01;
        this.anchorTriggerDots[idx]?.classList.toggle("is-active", match);
        idx++;
      }
    }
  }

  private emitOverlayState(): void {
    if (!this.active) return;
    this.syncAnchorTrigger();
    const overlay: TransformOverlayState = {
      x: this.active.x,
      y: this.active.y,
      width: this.active.width,
      height: this.active.height,
      angleDeg: this.active.angleDeg,
      skewXDeg: this.active.skewXDeg,
      skewYDeg: this.active.skewYDeg,
      anchorRatioX: this.active.anchorRatioX,
      anchorRatioY: this.active.anchorRatioY,
      cursor: this.currentCursor,
      hideSkew: this.active.skewDisabled,
    };
    this.hub.events.emit("transform:state", { active: true, overlay });
  }

  private flipRectCornerRadii(
    radii: [number, number, number, number] | undefined,
    flipX: boolean,
    flipY: boolean
  ): [number, number, number, number] | undefined {
    if (!radii) return undefined;
    let next: [number, number, number, number] = [
      radii[0],
      radii[1],
      radii[2],
      radii[3],
    ];
    if (flipX) next = [next[1], next[0], next[3], next[2]];
    if (flipY) next = [next[3], next[2], next[1], next[0]];
    return next;
  }

  private normalizeOptionalAngle(deg: number): number | undefined {
    const a = this.normalizeAngle(deg);
    return Math.abs(a) < 1e-4 ? undefined : a;
  }

  private countConvertedPrimitives(tr: ActiveTransform): number {
    let total = 0;
    for (const target of tr.targets) {
      if (!target.beforeShape) continue;
      total += this.buildTransformedShapeData(tr, target).convertedCount;
    }
    return total;
  }

  private buildTransformedShapeData(
    tr: ActiveTransform,
    target: TransformLayerTarget
  ): { nextShape: ShapeLayerData; convertedCount: number } {
    const selectedSet = target.selectedItemIds
      ? new Set(target.selectedItemIds)
      : null;
    const safeSrcW = Math.max(1e-6, tr.srcW);
    const safeSrcH = Math.max(1e-6, tr.srcH);
    const scaleX = tr.width / safeSrcW;
    const scaleY = tr.height / safeSrcH;
    const hasSkew =
      Math.abs(tr.skewXDeg) > 1e-4 || Math.abs(tr.skewYDeg) > 1e-4;
    const isUniformScale =
      Math.abs(scaleX - scaleY) <= 1e-3 * Math.max(1, scaleX, scaleY);
    const mapPoint = (p: ShapeVec2): ShapeVec2 => {
      const u = (p.x - tr.origMinX) / safeSrcW;
      const v = (p.y - tr.origMinY) / safeSrcH;
      const lx = (tr.flipX ? 1 - u : u) * tr.width;
      const ly = (tr.flipY ? 1 - v : v) * tr.height;
      return this.localToWorld(tr, lx, ly);
    };

    let convertedCount = 0;
    const nextShape = cloneShapeLayerData(target.beforeShape)!;
    nextShape.items = nextShape.items.map((item): ShapeItem => {
      if (selectedSet && !selectedSet.has(item.id)) return item;

      // Single-primitive local-axis transform is always 100% lossless.
      if (
        tr.singlePrimitiveItemId &&
        item.id === tr.singlePrimitiveItemId &&
        item.kind !== "path"
      ) {
        const newCx = tr.x + tr.width / 2;
        const newCy = tr.y + tr.height / 2;
        if (item.kind === "rect") {
          const radii = this.flipRectCornerRadii(
            item.cornerRadii,
            tr.flipX,
            tr.flipY
          );
          const rot = this.normalizeOptionalAngle(tr.angleDeg);
          const out: ShapeItem = {
            ...cloneShapeItem(item),
            kind: "rect",
            x: newCx - tr.width / 2,
            y: newCy - tr.height / 2,
            w: tr.width,
            h: tr.height,
          };
          if (rot !== undefined) out.rotationDeg = rot;
          else delete out.rotationDeg;
          if (radii) out.cornerRadii = radii;
          else delete out.cornerRadii;
          return out;
        }
        const flipOddV =
          tr.flipY &&
          (item.kind === "triangle" ||
            (item.kind === "polygon" && item.sides % 2 === 1) ||
            (item.kind === "star" && item.points % 2 === 1));
        const rot = this.normalizeOptionalAngle(
          flipOddV ? tr.angleDeg + 180 : tr.angleDeg
        );
        const out = {
          ...item,
          cx: newCx,
          cy: newCy,
          rx: tr.width / 2,
          ry: tr.height / 2,
        };
        if (rot !== undefined) out.rotationDeg = rot;
        else delete out.rotationDeg;
        return out;
      }

      if (item.kind === "path") {
        return transformShapeItem(item, mapPoint);
      }

      const itemRot = item.rotationDeg ?? 0;
      const snappedRight = Math.round(itemRot / 90) * 90;
      const isAxisAligned = Math.abs(itemRot - snappedRight) < 1e-3;
      const canKeep = !hasSkew && (isUniformScale || isAxisAligned);

      if (!canKeep) {
        convertedCount += 1;
        return transformShapeItem(item, mapPoint);
      }

      const normRight = ((snappedRight % 360) + 360) % 360;
      const swapped = isAxisAligned && (normRight === 90 || normRight === 270);
      const localScaleX = swapped ? scaleY : scaleX;
      const localScaleY = swapped ? scaleX : scaleY;
      const localFlipX = swapped ? tr.flipY : tr.flipX;
      const localFlipY = swapped ? tr.flipX : tr.flipY;
      const mirrored = tr.flipX !== tr.flipY;
      const baseRot = (mirrored ? -itemRot : itemRot) + tr.angleDeg;

      if (item.kind === "rect") {
        const pc = mapPoint({ x: item.x + item.w / 2, y: item.y + item.h / 2 });
        const nextW = Math.max(0.5, item.w * localScaleX);
        const nextH = Math.max(0.5, item.h * localScaleY);
        const radii = this.flipRectCornerRadii(
          item.cornerRadii,
          localFlipX,
          localFlipY
        );
        const rot = this.normalizeOptionalAngle(baseRot);
        const out: ShapeItem = {
          ...cloneShapeItem(item),
          kind: "rect",
          x: pc.x - nextW / 2,
          y: pc.y - nextH / 2,
          w: nextW,
          h: nextH,
        };
        if (rot !== undefined) out.rotationDeg = rot;
        else delete out.rotationDeg;
        if (radii) out.cornerRadii = radii;
        else delete out.cornerRadii;
        return out;
      }

      const pc = mapPoint({ x: item.cx, y: item.cy });
      const flipOddV =
        localFlipY &&
        (item.kind === "triangle" ||
          (item.kind === "polygon" && item.sides % 2 === 1) ||
          (item.kind === "star" && item.points % 2 === 1));
      const rot = this.normalizeOptionalAngle(flipOddV ? baseRot + 180 : baseRot);
      const out = {
        ...item,
        cx: pc.x,
        cy: pc.y,
        rx: Math.max(0.25, item.rx * localScaleX),
        ry: Math.max(0.25, item.ry * localScaleY),
      };
      if (rot !== undefined) out.rotationDeg = rot;
      else delete out.rotationDeg;
      return out;
    });

    return { nextShape, convertedCount };
  }

  private pushLocalSnapshot(): void {
    if (!this.active) return;
    const snap: TransformSnapshot = {
      x: this.active.x,
      y: this.active.y,
      width: this.active.width,
      height: this.active.height,
      angleDeg: this.active.angleDeg,
      skewXDeg: this.active.skewXDeg,
      skewYDeg: this.active.skewYDeg,
      flipX: this.active.flipX,
      flipY: this.active.flipY,
      anchorRatioX: this.active.anchorRatioX,
      anchorRatioY: this.active.anchorRatioY,
      scalePercent: this.active.scalePercent,
    };

    const current = this.localHistory[this.localHistoryIndex];
    if (
      current &&
      current.x === snap.x &&
      current.y === snap.y &&
      current.width === snap.width &&
      current.height === snap.height &&
      current.angleDeg === snap.angleDeg &&
      current.skewXDeg === snap.skewXDeg &&
      current.skewYDeg === snap.skewYDeg &&
      current.flipX === snap.flipX &&
      current.flipY === snap.flipY &&
      current.anchorRatioX === snap.anchorRatioX &&
      current.anchorRatioY === snap.anchorRatioY &&
      current.scalePercent === snap.scalePercent
    ) {
      return;
    }

    this.localHistory.length = this.localHistoryIndex + 1;
    this.localHistory.push(snap);
    this.localHistoryIndex = this.localHistory.length - 1;
  }

  private undoLocal(): void {
    if (!this.active || this.localHistoryIndex <= 0) return;
    this.localHistoryIndex -= 1;
    this.restoreSnapshot(this.localHistory[this.localHistoryIndex]);
  }

  private redoLocal(): void {
    if (!this.active || this.localHistoryIndex >= this.localHistory.length - 1) return;
    this.localHistoryIndex += 1;
    this.restoreSnapshot(this.localHistory[this.localHistoryIndex]);
  }

  private restoreSnapshot(snap: TransformSnapshot): void {
    if (!this.active) return;
    this.active.x = snap.x;
    this.active.y = snap.y;
    this.active.width = snap.width;
    this.active.height = snap.height;
    this.active.angleDeg = snap.angleDeg;
    this.active.skewXDeg = snap.skewXDeg;
    this.active.skewYDeg = snap.skewYDeg;
    this.active.flipX = snap.flipX;
    this.active.flipY = snap.flipY;
    this.active.anchorRatioX = snap.anchorRatioX;
    this.active.anchorRatioY = snap.anchorRatioY;
    this.active.scalePercent = snap.scalePercent;
    this.applyPreview();
  }

  private normalizeAngle(deg: number): number {
    let a = ((deg + 180) % 360 + 360) % 360 - 180;
    if (a === -180) a = 180;
    return a;
  }
}
