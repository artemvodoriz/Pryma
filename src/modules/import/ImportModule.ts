import { open as openDialog } from "@tauri-apps/plugin-dialog";
import {
  attachBlockingModalGuards,
  attachFloatingWindowDrag,
  attachLabelScrub,
  buildImportPlan,
  centerFrameInCanvas,
  computeOptimalTimelineTiming,
  createSegmentedToggle,
  createToggleSwitch,
  decodeRasterMediaBytes,
  deriveCommonSequenceName,
  detectRasterMediaFormat,
  detectSpriteSheetGrid,
  extractFileNameBase,
  getAllowedImportFpsForDoc,
  hasBlockingModalOpen,
  isTauriRuntime,
  loadExternalRasterMedia,
  MIN_TIMELINE_FRAMES,
  naturalCompareNames,
  PRYMA_BASE_FPS_PRESETS,
  resolveGridFromColsRows,
  setIcon,
  sliceSpriteSheet,
  type DecodedMedia,
  type FolderNode,
  type ImportFramePlanItem,
  type ImportPlan,
  type LayerNode,
  type PrymaHub,
  type PrymaModule,
  type SegmentedToggleHandle,
  type SpriteSheetGridConfig,
  type SpriteSheetSlice,
  type TimelineCel,
  type TimelineData,
  type TimelineTrack,
  type ToggleSwitchHandle,
} from "../../core";
import { createImportAnimationCommand } from "./importCommands";

type ImportMode = "spritesheet" | "animation" | "sequence";
type ImportDestination = "new" | "current";

interface SequenceEntry {
  id: string;
  name: string;
  path: string | null;
  width: number;
  height: number;
  pixels: Uint32Array;
  delayMs: number;
  thumbCanvas: HTMLCanvasElement;
}

interface SheetState {
  fileName: string;
  width: number;
  height: number;
  pixels: Uint32Array;
  grid: SpriteSheetGridConfig;
  autoDetected: boolean;
  detectMessage: string;
  fps: number;
  slices: SpriteSheetSlice[];
}

interface AnimState {
  fileName: string;
  media: DecodedMedia;
  autoFps: number;
  fps: number;
  useAutoFps: boolean;
}

const IMAGE_EXTENSIONS = ["png", "webp", "jpg", "jpeg", "gif"];
const ANIM_EXTENSIONS = ["gif", "webp"];
const DEFAULT_FPS = 12;

function renderPixelsToCanvas(
  pixels: Uint32Array,
  width: number,
  height: number
): HTMLCanvasElement {
  const canvas = document.createElement("canvas");
  canvas.width = Math.max(1, width);
  canvas.height = Math.max(1, height);
  const ctx = canvas.getContext("2d");
  if (ctx) {
    const copy = new Uint8ClampedArray(pixels.length * 4);
    copy.set(new Uint8ClampedArray(pixels.buffer, pixels.byteOffset, copy.length));
    ctx.putImageData(new ImageData(copy, canvas.width, canvas.height), 0, 0);
  }
  return canvas;
}

function makeThumbCanvas(
  pixels: Uint32Array,
  width: number,
  height: number,
  maxSize = 34
): HTMLCanvasElement {
  const src = renderPixelsToCanvas(pixels, width, height);
  const scale = Math.min(maxSize / width, maxSize / height, 2);
  const dw = Math.max(1, Math.round(width * scale));
  const dh = Math.max(1, Math.round(height * scale));
  const out = document.createElement("canvas");
  out.width = dw;
  out.height = dh;
  const ctx = out.getContext("2d");
  if (ctx) {
    ctx.imageSmoothingEnabled = false;
    ctx.drawImage(src, 0, 0, dw, dh);
  }
  return out;
}

function cloneThumbCanvas(src: HTMLCanvasElement): HTMLCanvasElement {
  const out = document.createElement("canvas");
  out.width = src.width;
  out.height = src.height;
  const ctx = out.getContext("2d");
  if (ctx) {
    ctx.imageSmoothingEnabled = false;
    ctx.drawImage(src, 0, 0);
  }
  return out;
}

function formatItemTooltip(item: ImportFramePlanItem): string {
  switch (item.status) {
    case "merged":
      return `Merged with #${item.matchLayerNumber} — click to keep as separate layer`;
    case "split":
      return `Split from #${item.matchLayerNumber} — click to re-merge`;
    case "clone":
      return `Clone of #${item.matchLayerNumber} — click to make unique layer`;
    case "uncloned":
      return `Matches #${item.matchLayerNumber} — click to link as clone`;
    case "empty":
      return "Empty transparent cell (skipped)";
    default:
      return "";
  }
}

/**
 * Import module (`mod-import`):
 * Unified `.pryma-modal` dialog for importing:
 * 1) Sprite sheets with automatic grid detection and manual fallback
 * 2) Animated GIF / WebP files preserving variable frame delays
 * 3) Sequences of separate image files into a single animation
 *
 * Supports automatic merging of consecutive 100% identical frames and
 * creating native Pryma clone cels (`isClone: true`) for non-adjacent
 * identical frames, both toggleable globally and individually by clicking
 * directly in the preview.
 */
export class ImportModule implements PrymaModule {
  readonly id = "mod-import";

  private hub!: PrymaHub;
  private overlayEl: HTMLElement | null = null;
  private detachGuards: (() => void) | null = null;
  private lastWindowPos: { left: number; top: number } | null = null;
  private readonly unsubscribers: Array<() => void> = [];
  private readonly onWindowResize = () => {
    this.sheetFitScale = null;
    if (this.overlayEl && this.mode === "spritesheet" && this.sheet) {
      this.renderSheetPreview();
    }
  };

  // Modal session state
  private mode: ImportMode = "spritesheet";
  private destination: ImportDestination = "new";
  private nameValue = "";
  private skipEmpty = true;
  private mergeIdentical = true;
  private detectClones = true;
  private toggledMergeKeys = new Set<string>();
  private toggledCloneKeys = new Set<string>();
  private isLoading = false;
  private errorText = "";

  private sheet: SheetState | null = null;
  private sheetDrawScale = 1;
  /** Cached one-shot Fit scale for the static preview stage (reset on new file, Fit click, or window resize). */
  private sheetFitScale: number | null = null;
  /** Manual zoom multiplier for the sprite sheet preview (`null` = auto Fit). */
  private sheetZoom: number | null = null;
  private anim: AnimState | null = null;
  private sequence: SequenceEntry[] = [];
  private seqFps = DEFAULT_FPS;
  /** Selected FPS step when importing into an existing document (must divide doc FPS). */
  private docStepFps = DEFAULT_FPS;
  private seqDragId: string | null = null;

  private plan: ImportPlan = {
    cels: [],
    items: [],
    uniqueLayerCount: 0,
    cloneCelCount: 0,
    mergedCount: 0,
    emptySkippedCount: 0,
  };
  private computedFps = DEFAULT_FPS;
  private computedDurations: number[] = [];
  private totalTimelineFrames = 0;

  // Animation preview player
  private previewPlaying = true;
  private previewTimer: number | null = null;
  private previewFrameIndex = 0;

  // UI refs
  private modeButtons = new Map<ImportMode, HTMLButtonElement>();
  private previewStageEl!: HTMLElement;
  private sheetCanvasWrapEl!: HTMLElement;
  private sheetCanvasEl!: HTMLCanvasElement;
  private sheetZoomBarEl!: HTMLElement;
  private sheetZoomLabelEl!: HTMLElement;
  private listWrapEl!: HTMLElement;
  private listEl!: HTMLElement;
  private emptyHintEl!: HTMLElement;
  private playerBarEl!: HTMLElement;
  private playerThumbCanvas!: HTMLCanvasElement;
  private playerPlayBtn!: HTMLButtonElement;
  private playerMetaEl!: HTMLElement;
  private summaryEl!: HTMLElement;
  private errorEl!: HTMLElement;
  private chooseBtn!: HTMLButtonElement;
  private addMoreBtn!: HTMLButtonElement;
  private sortSeqBtn!: HTMLButtonElement;
  private sourceLabelEl!: HTMLElement;

  // Mode-specific control cards
  private sheetCardEl!: HTMLElement;
  private colsInput!: HTMLInputElement;
  private rowsInput!: HTMLInputElement;
  private offsetXInput!: HTMLInputElement;
  private offsetYInput!: HTMLInputElement;
  private spacingXInput!: HTMLInputElement;
  private spacingYInput!: HTMLInputElement;
  private frameDimEl!: HTMLElement;
  private detectHintEl!: HTMLElement;
  private sheetFpsPresetsEl!: HTMLElement;

  private animCardEl!: HTMLElement;
  private animFpsPresetsEl!: HTMLElement;
  private animTimingHintEl!: HTMLElement;

  private seqCardEl!: HTMLElement;
  private seqFpsPresetsEl!: HTMLElement;

  // Shared controls
  private skipEmptyToggle!: ToggleSwitchHandle;
  private mergeToggle!: ToggleSwitchHandle;
  private cloneToggle!: ToggleSwitchHandle;
  private destToggle!: SegmentedToggleHandle<ImportDestination>;
  private nameInput!: HTMLInputElement;
  private destInfoEl!: HTMLElement;
  private importBtn!: HTMLButtonElement;

  init(hub: PrymaHub): void {
    this.hub = hub;
    this.unsubscribers.push(
      hub.events.on("import:open-request", (payload) => {
        this.openModal(payload.mode);
      })
    );
  }

  dispose(): void {
    for (const unsub of this.unsubscribers) {
      unsub();
    }
    this.unsubscribers.length = 0;
    this.closeModal();
  }

  private clearManualOverrides(): void {
    this.toggledMergeKeys.clear();
    this.toggledCloneKeys.clear();
  }

  private openModal(initialMode?: ImportMode): void {
    if (this.overlayEl || hasBlockingModalOpen()) return;

    const hasDoc = this.hub.doc.hasActiveDocument();
    this.mode = initialMode ?? "spritesheet";
    this.destination = hasDoc ? "current" : "new";
    this.nameValue = "";
    this.skipEmpty = true;
    this.mergeIdentical = true;
    this.detectClones = true;
    this.clearManualOverrides();
    this.errorText = "";
    this.sheet = null;
    this.anim = null;
    this.sequence = [];
    this.seqFps = hasDoc
      ? this.hub.doc.getState().timeline.fps || DEFAULT_FPS
      : DEFAULT_FPS;
    this.docStepFps = this.seqFps;
    this.plan = {
      cels: [],
      items: [],
      uniqueLayerCount: 0,
      cloneCelCount: 0,
      mergedCount: 0,
      emptySkippedCount: 0,
    };
    this.computedFps = this.seqFps;
    this.computedDurations = [];
    this.totalTimelineFrames = 0;
    this.previewFrameIndex = 0;
    this.previewPlaying = true;

    const overlay = document.createElement("div");
    overlay.className = "pryma-modal-overlay";

    const dialog = document.createElement("div");
    dialog.className = "pryma-modal pryma-import-modal";

    const title = document.createElement("div");
    title.className = "pryma-modal-title";
    title.textContent = "Import Animation / Sprite Sheet";

    const body = document.createElement("div");
    body.className = "pryma-import-body";

    const leftCol = this.buildPreviewColumn();
    const rightCol = this.buildControlsColumn(hasDoc);
    body.append(leftCol, rightCol);

    const footer = document.createElement("div");
    footer.className = "pryma-modal-footer";

    const cancelBtn = document.createElement("button");
    cancelBtn.type = "button";
    cancelBtn.className = "pryma-btn-compact";
    cancelBtn.textContent = "Cancel";
    cancelBtn.addEventListener("click", () => this.closeModal());

    this.importBtn = document.createElement("button");
    this.importBtn.type = "button";
    this.importBtn.className = "pryma-btn-compact is-active";
    this.importBtn.textContent = "Import";
    this.importBtn.disabled = true;
    this.importBtn.addEventListener("click", () => this.executeImport());

    footer.append(cancelBtn, this.importBtn);
    dialog.append(title, body, footer);
    overlay.appendChild(dialog);
    document.body.appendChild(overlay);

    this.overlayEl = overlay;
    this.detachGuards = attachBlockingModalGuards(overlay, dialog, {
      onEscape: () => this.closeModal(),
      allowInputKeys: true,
    });
    attachFloatingWindowDrag(dialog, title, this.lastWindowPos, (pos) => {
      this.lastWindowPos = pos;
    });
    window.addEventListener("resize", this.onWindowResize);

    this.refreshAll();
    this.restartPreviewTimer();
  }

  private closeModal(): void {
    this.stopPreviewTimer();
    window.removeEventListener("resize", this.onWindowResize);
    if (this.detachGuards) {
      this.detachGuards();
      this.detachGuards = null;
    }
    if (this.overlayEl) {
      this.overlayEl.remove();
      this.overlayEl = null;
    }
  }

  private buildPreviewColumn(): HTMLElement {
    const col = document.createElement("div");
    col.className = "pryma-import-preview-col";

    this.previewStageEl = document.createElement("div");
    this.previewStageEl.className = "pryma-import-stage";

    this.emptyHintEl = document.createElement("div");
    this.emptyHintEl.className = "pryma-import-empty-hint";

    const emptyIcon = document.createElement("div");
    emptyIcon.className = "pryma-import-empty-icon";
    setIcon(emptyIcon, "fileImport", { size: 32, strokeWidth: 1.5 });
    const emptyTitle = document.createElement("div");
    emptyTitle.className = "pryma-import-empty-title";
    emptyTitle.textContent = "Choose a file to preview";
    const emptySub = document.createElement("div");
    emptySub.className = "pryma-import-empty-sub";
    emptySub.textContent = "PNG, WebP, JPG, or GIF";
    this.emptyHintEl.append(emptyIcon, emptyTitle, emptySub);

    this.sheetCanvasWrapEl = document.createElement("div");
    this.sheetCanvasWrapEl.className = "pryma-import-sheet-wrap";
    this.sheetCanvasEl = document.createElement("canvas");
    this.sheetCanvasEl.className = "pryma-import-sheet-canvas";
    this.sheetCanvasEl.addEventListener("mousemove", (e) => {
      this.handleSheetCanvasHover(e);
    });
    this.sheetCanvasEl.addEventListener("mouseleave", () => {
      this.sheetCanvasEl.style.cursor = "";
      this.sheetCanvasEl.title = "";
    });
    this.sheetCanvasEl.addEventListener("click", (e) => {
      this.handleSheetCanvasClick(e);
    });
    this.sheetCanvasWrapEl.addEventListener(
      "wheel",
      (e) => {
        if (!this.sheet) return;
        e.preventDefault();
        const factor = e.deltaY < 0 ? 1.2 : 1 / 1.2;
        const base = this.sheetZoom ?? this.sheetDrawScale;
        this.setSheetZoom(base * factor);
      },
      { passive: false }
    );
    this.sheetCanvasWrapEl.appendChild(this.sheetCanvasEl);

    // Compact floating zoom bar for sprite sheet preview
    this.sheetZoomBarEl = document.createElement("div");
    this.sheetZoomBarEl.className = "pryma-import-zoom-bar";
    const zoomOutBtn = document.createElement("button");
    zoomOutBtn.type = "button";
    zoomOutBtn.className = "pryma-btn-compact pryma-import-zoom-btn";
    zoomOutBtn.textContent = "−";
    zoomOutBtn.title = "Zoom out";
    zoomOutBtn.addEventListener("click", () => {
      const base = this.sheetZoom ?? this.sheetDrawScale;
      this.setSheetZoom(base / 1.25);
    });

    this.sheetZoomLabelEl = document.createElement("span");
    this.sheetZoomLabelEl.className = "pryma-import-zoom-label";
    this.sheetZoomLabelEl.textContent = "Fit";

    const zoomInBtn = document.createElement("button");
    zoomInBtn.type = "button";
    zoomInBtn.className = "pryma-btn-compact pryma-import-zoom-btn";
    zoomInBtn.textContent = "+";
    zoomInBtn.title = "Zoom in";
    zoomInBtn.addEventListener("click", () => {
      const base = this.sheetZoom ?? this.sheetDrawScale;
      this.setSheetZoom(base * 1.25);
    });

    const zoomFitBtn = document.createElement("button");
    zoomFitBtn.type = "button";
    zoomFitBtn.className = "pryma-btn-compact pryma-import-zoom-fit";
    zoomFitBtn.textContent = "Fit";
    zoomFitBtn.title = "Fit sprite sheet to preview window";
    zoomFitBtn.addEventListener("click", () => {
      this.setSheetZoom(null);
    });

    this.sheetZoomBarEl.append(zoomOutBtn, this.sheetZoomLabelEl, zoomInBtn, zoomFitBtn);

    this.listWrapEl = document.createElement("div");
    this.listWrapEl.className = "pryma-import-list-wrap";
    this.listEl = document.createElement("div");
    this.listEl.className = "pryma-import-frame-list";
    this.listWrapEl.appendChild(this.listEl);

    this.previewStageEl.append(
      this.emptyHintEl,
      this.sheetCanvasWrapEl,
      this.sheetZoomBarEl,
      this.listWrapEl
    );

    // Compact animation playback bar
    this.playerBarEl = document.createElement("div");
    this.playerBarEl.className = "pryma-import-player";

    const thumbWrap = document.createElement("div");
    thumbWrap.className = "pryma-import-player-thumb";
    this.playerThumbCanvas = document.createElement("canvas");
    thumbWrap.appendChild(this.playerThumbCanvas);

    this.playerPlayBtn = document.createElement("button");
    this.playerPlayBtn.type = "button";
    this.playerPlayBtn.className = "pryma-icon-btn pryma-import-play-btn";
    this.playerPlayBtn.title = "Play / Stop preview";
    setIcon(this.playerPlayBtn, "stop", { size: 14 });
    this.playerPlayBtn.addEventListener("click", () => {
      this.previewPlaying = !this.previewPlaying;
      setIcon(this.playerPlayBtn, this.previewPlaying ? "stop" : "play", {
        size: 14,
      });
      this.restartPreviewTimer();
    });

    this.playerMetaEl = document.createElement("div");
    this.playerMetaEl.className = "pryma-import-player-meta";

    this.summaryEl = document.createElement("div");
    this.summaryEl.className = "pryma-import-summary";

    const playerInfoCol = document.createElement("div");
    playerInfoCol.className = "pryma-import-player-info";
    const playerControlsRow = document.createElement("div");
    playerControlsRow.className = "pryma-import-player-controls";
    playerControlsRow.append(this.playerPlayBtn, this.playerMetaEl);
    playerInfoCol.append(playerControlsRow, this.summaryEl);

    this.playerBarEl.append(thumbWrap, playerInfoCol);

    this.errorEl = document.createElement("div");
    this.errorEl.className = "pryma-import-error";

    col.append(this.previewStageEl, this.playerBarEl, this.errorEl);
    return col;
  }

  private buildControlsColumn(hasDoc: boolean): HTMLElement {
    const col = document.createElement("div");
    col.className = "pryma-import-controls-col";

    // Mode selector card
    const modeCard = this.createCard("Mode");
    const modeBar = document.createElement("div");
    modeBar.className = "pryma-import-mode-tabs";
    const modes: Array<{ id: ImportMode; label: string }> = [
      { id: "spritesheet", label: "Sheet" },
      { id: "animation", label: "GIF/WebP" },
      { id: "sequence", label: "Sequence" },
    ];
    this.modeButtons.clear();
    for (const m of modes) {
      const btn = document.createElement("button");
      btn.type = "button";
      btn.className = "pryma-btn-compact pryma-import-mode-btn";
      btn.textContent = m.label;
      btn.addEventListener("click", () => {
        if (this.mode === m.id) return;
        this.mode = m.id;
        this.clearManualOverrides();
        this.errorText = "";
        this.syncNameFromCurrentSource();
        this.recomputePipeline();
        this.refreshAll();
      });
      this.modeButtons.set(m.id, btn);
      modeBar.appendChild(btn);
    }
    modeCard.appendChild(modeBar);

    // Source file card
    const srcCard = this.createCard("Source");
    const srcBtns = document.createElement("div");
    srcBtns.className = "pryma-import-src-btns";

    this.chooseBtn = document.createElement("button");
    this.chooseBtn.type = "button";
    this.chooseBtn.className = "pryma-btn-compact is-active";
    this.chooseBtn.textContent = "Choose File…";
    this.chooseBtn.addEventListener("click", () => {
      void this.handlePickFiles(false);
    });

    this.addMoreBtn = document.createElement("button");
    this.addMoreBtn.type = "button";
    this.addMoreBtn.className = "pryma-btn-compact";
    this.addMoreBtn.textContent = "Add…";
    this.addMoreBtn.title = "Append more files to sequence";
    this.addMoreBtn.addEventListener("click", () => {
      void this.handlePickFiles(true);
    });

    this.sortSeqBtn = document.createElement("button");
    this.sortSeqBtn.type = "button";
    this.sortSeqBtn.className = "pryma-btn-compact";
    this.sortSeqBtn.textContent = "A→Z";
    this.sortSeqBtn.title = "Sort files naturally by filename";
    this.sortSeqBtn.addEventListener("click", () => {
      this.sequence.sort((a, b) => naturalCompareNames(a.name, b.name));
      this.clearManualOverrides();
      this.recomputePipeline();
      this.refreshAll();
    });

    srcBtns.append(this.chooseBtn, this.addMoreBtn, this.sortSeqBtn);

    this.sourceLabelEl = document.createElement("div");
    this.sourceLabelEl.className = "pryma-import-source-label";
    this.sourceLabelEl.textContent = "No file selected";
    srcCard.append(srcBtns, this.sourceLabelEl);

    // Sprite sheet settings card
    this.sheetCardEl = this.createCard("Sprite Sheet Grid");

    const gridRow = document.createElement("div");
    gridRow.className = "pryma-import-pair-grid";
    this.colsInput = this.createNumInput(1, 256, 1);
    this.rowsInput = this.createNumInput(1, 256, 1);
    gridRow.append(
      this.createCompactNumField("Cols", this.colsInput),
      this.createCompactNumField("Rows", this.rowsInput)
    );

    const offRow = document.createElement("div");
    offRow.className = "pryma-import-pair-grid";
    this.offsetXInput = this.createNumInput(0, 4096, 0);
    this.offsetYInput = this.createNumInput(0, 4096, 0);
    offRow.append(
      this.createCompactNumField("Off X", this.offsetXInput),
      this.createCompactNumField("Off Y", this.offsetYInput)
    );

    const spRow = document.createElement("div");
    spRow.className = "pryma-import-pair-grid";
    this.spacingXInput = this.createNumInput(0, 256, 0);
    this.spacingYInput = this.createNumInput(0, 256, 0);
    spRow.append(
      this.createCompactNumField("Gap X", this.spacingXInput),
      this.createCompactNumField("Gap Y", this.spacingYInput)
    );

    const onGridInput = () => {
      if (!this.sheet) return;
      this.sheet.grid = resolveGridFromColsRows(
        this.sheet.width,
        this.sheet.height,
        Number.parseInt(this.colsInput.value, 10) || 1,
        Number.parseInt(this.rowsInput.value, 10) || 1,
        Number.parseInt(this.offsetXInput.value, 10) || 0,
        Number.parseInt(this.offsetYInput.value, 10) || 0,
        Number.parseInt(this.spacingXInput.value, 10) || 0,
        Number.parseInt(this.spacingYInput.value, 10) || 0
      );
      this.sheet.autoDetected = true;
      this.sheet.detectMessage = "Manual grid";
      this.clearManualOverrides();
      this.resliceSheet();
      this.recomputePipeline();
      this.refreshPreviewAndSummary();
    };
    for (const inp of [
      this.colsInput,
      this.rowsInput,
      this.offsetXInput,
      this.offsetYInput,
      this.spacingXInput,
      this.spacingYInput,
    ]) {
      inp.addEventListener("input", onGridInput);
    }

    const metaRow = document.createElement("div");
    metaRow.className = "pryma-import-row";
    this.frameDimEl = document.createElement("span");
    this.frameDimEl.className = "pryma-import-muted";
    this.frameDimEl.textContent = "Frame: —";
    const autoBtn = document.createElement("button");
    autoBtn.type = "button";
    autoBtn.className = "pryma-btn-compact";
    autoBtn.title = "Re-run automatic grid detection";
    autoBtn.textContent = "Auto";
    autoBtn.addEventListener("click", () => {
      if (!this.sheet) return;
      const detected = detectSpriteSheetGrid(
        this.sheet.pixels,
        this.sheet.width,
        this.sheet.height
      );
      this.sheet.grid = {
        cols: detected.cols,
        rows: detected.rows,
        frameWidth: detected.frameWidth,
        frameHeight: detected.frameHeight,
        offsetX: detected.offsetX,
        offsetY: detected.offsetY,
        spacingX: detected.spacingX,
        spacingY: detected.spacingY,
      };
      this.sheet.autoDetected = detected.autoDetected;
      this.sheet.detectMessage = detected.autoDetected
        ? `Auto-detected (${detected.reason.replace("-", " ")})`
        : "Could not auto-detect grid — set Cols/Rows manually";
      this.clearManualOverrides();
      this.syncSheetInputs();
      this.resliceSheet();
      this.recomputePipeline();
      this.refreshPreviewAndSummary();
    });
    metaRow.append(this.frameDimEl, autoBtn);

    this.detectHintEl = document.createElement("div");
    this.detectHintEl.className = "pryma-import-hint";

    const sheetFpsRow = document.createElement("div");
    sheetFpsRow.className = "pryma-modal-field";
    const sheetFpsLbl = document.createElement("span");
    sheetFpsLbl.textContent = "FPS";
    this.sheetFpsPresetsEl = document.createElement("div");
    this.sheetFpsPresetsEl.className = "pryma-import-fps-presets";
    sheetFpsRow.append(sheetFpsLbl, this.sheetFpsPresetsEl);

    this.sheetCardEl.append(
      gridRow,
      offRow,
      spRow,
      metaRow,
      this.detectHintEl,
      sheetFpsRow
    );

    // Animation settings card (GIF / WebP)
    this.animCardEl = this.createCard("Animation Timing");
    const animFpsRow = document.createElement("div");
    animFpsRow.className = "pryma-modal-field";
    const animFpsLbl = document.createElement("span");
    animFpsLbl.textContent = "FPS";
    this.animFpsPresetsEl = document.createElement("div");
    this.animFpsPresetsEl.className = "pryma-import-fps-presets";
    animFpsRow.append(animFpsLbl, this.animFpsPresetsEl);

    this.animTimingHintEl = document.createElement("div");
    this.animTimingHintEl.className = "pryma-import-hint";
    this.animCardEl.append(animFpsRow, this.animTimingHintEl);

    // Sequence settings card
    this.seqCardEl = this.createCard("Sequence Timing");
    const seqFpsRow = document.createElement("div");
    seqFpsRow.className = "pryma-modal-field";
    const seqFpsLbl = document.createElement("span");
    seqFpsLbl.textContent = "FPS";
    this.seqFpsPresetsEl = document.createElement("div");
    this.seqFpsPresetsEl.className = "pryma-import-fps-presets";
    seqFpsRow.append(seqFpsLbl, this.seqFpsPresetsEl);
    this.seqCardEl.appendChild(seqFpsRow);

    // Options card
    const optCard = this.createCard("Options");
    this.skipEmptyToggle = createToggleSwitch({
      label: "Skip empty frames",
      checked: this.skipEmpty,
      title: "Do not add completely transparent frames or cells",
      onChange: (checked) => {
        this.skipEmpty = checked;
        this.recomputePipeline();
        this.refreshPreviewAndSummary();
      },
    });
    this.mergeToggle = createToggleSwitch({
      label: "Merge identical",
      checked: this.mergeIdentical,
      title:
        "Collapse 100% identical consecutive frames into a single cel (click frames in preview to override)",
      onChange: (checked) => {
        this.mergeIdentical = checked;
        this.toggledMergeKeys.clear();
        this.recomputePipeline();
        this.refreshPreviewAndSummary();
      },
    });
    this.cloneToggle = createToggleSwitch({
      label: "Detect clones",
      checked: this.detectClones,
      title:
        "Link non-adjacent 100% identical frames as Pryma clone cels sharing one layer (click frames in preview to override)",
      onChange: (checked) => {
        this.detectClones = checked;
        this.toggledCloneKeys.clear();
        this.recomputePipeline();
        this.refreshPreviewAndSummary();
      },
    });
    const overrideHint = document.createElement("div");
    overrideHint.className = "pryma-import-hint is-subtle";
    overrideHint.append(
      document.createTextNode("Click any duplicate or clone"),
      document.createElement("br"),
      document.createTextNode("in preview to toggle it.")
    );
    optCard.append(
      this.skipEmptyToggle.row,
      this.mergeToggle.row,
      this.cloneToggle.row,
      overrideHint
    );

    // Destination card
    const destCard = this.createCard("Destination");
    const targetRow = document.createElement("div");
    targetRow.className = "pryma-modal-field";
    const targetLbl = document.createElement("span");
    targetLbl.textContent = "Target";
    this.destToggle = createSegmentedToggle<ImportDestination>({
      options: [
        { value: "new", label: "New Doc", title: "Create a new document tab" },
        {
          value: "current",
          label: "Current",
          title: hasDoc
            ? "Insert as an animated folder in the active document (1 Undo step)"
            : "No document is currently open",
        },
      ],
      value: this.destination,
      onChange: (val) => {
        if (val === "current" && !this.hub.doc.hasActiveDocument()) {
          this.destToggle.setValue("new");
          return;
        }
        this.destination = val;
        if (val === "current") {
          this.ensureValidDocStepFps();
        }
        this.syncFpsControls();
        this.recomputePipeline();
        this.refreshPreviewAndSummary();
        this.restartPreviewTimer();
      },
    });
    if (!hasDoc) {
      this.destToggle.setDisabled(true);
    }
    targetRow.append(targetLbl, this.destToggle.element);

    const nameRow = document.createElement("label");
    nameRow.className = "pryma-modal-field";
    const nameLbl = document.createElement("span");
    nameLbl.textContent = "Name";
    this.nameInput = document.createElement("input");
    this.nameInput.type = "text";
    this.nameInput.className = "pryma-modal-input pryma-import-name-input";
    this.nameInput.placeholder = "Imported";
    this.nameInput.addEventListener("input", () => {
      this.nameValue = this.nameInput.value;
    });
    nameRow.append(nameLbl, this.nameInput);

    this.destInfoEl = document.createElement("div");
    this.destInfoEl.className = "pryma-import-hint";

    destCard.append(targetRow, nameRow, this.destInfoEl);

    col.append(
      modeCard,
      srcCard,
      this.sheetCardEl,
      this.animCardEl,
      this.seqCardEl,
      optCard,
      destCard
    );
    return col;
  }

  private createCard(title: string): HTMLElement {
    const card = document.createElement("div");
    card.className = "pryma-modal-field is-stacked pryma-import-card";
    const span = document.createElement("span");
    span.textContent = title;
    card.appendChild(span);
    return card;
  }

  private createNumInput(min: number, max: number, value: number): HTMLInputElement {
    const inp = document.createElement("input");
    inp.type = "number";
    inp.className = "pryma-modal-input pryma-import-num-input";
    inp.min = String(min);
    inp.max = String(max);
    inp.value = String(value);
    return inp;
  }

  private createCompactNumField(
    labelText: string,
    input: HTMLInputElement
  ): HTMLElement {
    const row = document.createElement("label");
    row.className = "pryma-import-pair-field";
    const span = document.createElement("span");
    span.textContent = labelText;
    attachLabelScrub(span, input, { pixelsPerStep: 4 });
    row.append(span, input);
    return row;
  }

  private toggleItemOverride(item: ImportFramePlanItem): void {
    if (item.canToggleMerge) {
      if (this.toggledMergeKeys.has(item.key)) {
        this.toggledMergeKeys.delete(item.key);
      } else {
        this.toggledMergeKeys.add(item.key);
      }
      this.recomputePipeline();
      this.refreshPreviewAndSummary();
      this.restartPreviewTimer();
      return;
    }
    if (item.canToggleClone) {
      if (this.toggledCloneKeys.has(item.key)) {
        this.toggledCloneKeys.delete(item.key);
      } else {
        this.toggledCloneKeys.add(item.key);
      }
      this.recomputePipeline();
      this.refreshPreviewAndSummary();
      this.restartPreviewTimer();
    }
  }

  private hitTestSheetSlice(e: MouseEvent): SpriteSheetSlice | null {
    if (!this.sheet) return null;
    const rect = this.sheetCanvasEl.getBoundingClientRect();
    if (rect.width <= 0 || rect.height <= 0) return null;
    const scaleX = this.sheetCanvasEl.width / rect.width;
    const scaleY = this.sheetCanvasEl.height / rect.height;
    const cx = (e.clientX - rect.left) * scaleX;
    const cy = (e.clientY - rect.top) * scaleY;
    const sx = cx / this.sheetDrawScale;
    const sy = cy / this.sheetDrawScale;
    const g = this.sheet.grid;

    for (const s of this.sheet.slices) {
      if (sx >= s.x && sx < s.x + g.frameWidth && sy >= s.y && sy < s.y + g.frameHeight) {
        return s;
      }
    }
    return null;
  }

  private handleSheetCanvasHover(e: MouseEvent): void {
    const slice = this.hitTestSheetSlice(e);
    if (!slice) {
      this.sheetCanvasEl.style.cursor = "";
      this.sheetCanvasEl.title = "";
      return;
    }
    const item = this.plan.items.find((it) => it.key === String(slice.index));
    if (!item) {
      this.sheetCanvasEl.style.cursor = "";
      this.sheetCanvasEl.title = "";
      return;
    }
    const clickable = item.canToggleMerge || item.canToggleClone;
    this.sheetCanvasEl.style.cursor = clickable ? "var(--cursor-pointer)" : "";
    this.sheetCanvasEl.title = formatItemTooltip(item);
  }

  private handleSheetCanvasClick(e: MouseEvent): void {
    const slice = this.hitTestSheetSlice(e);
    if (!slice) return;
    const item = this.plan.items.find((it) => it.key === String(slice.index));
    if (!item || (!item.canToggleMerge && !item.canToggleClone)) return;
    this.toggleItemOverride(item);
  }

  private async handlePickFiles(append: boolean): Promise<void> {
    if (this.isLoading) return;
    this.errorText = "";

    const multiple = this.mode === "sequence";
    const extensions =
      this.mode === "animation" ? ANIM_EXTENSIONS : IMAGE_EXTENSIONS;

    if (isTauriRuntime()) {
      const selected = await openDialog({
        title:
          this.mode === "spritesheet"
            ? "Import Sprite Sheet"
            : this.mode === "animation"
              ? "Import Animated GIF / WebP"
              : "Import Image Sequence",
        multiple,
        filters: [{ name: "Images", extensions }],
      });
      if (!selected) return;
      const paths = Array.isArray(selected) ? selected : [selected];
      if (paths.length === 0) return;
      await this.loadFromPaths(paths, append);
      return;
    }

    // Web fallback
    const input = document.createElement("input");
    input.type = "file";
    input.multiple = multiple;
    input.accept = extensions.map((ext) => `.${ext}`).join(",");
    input.addEventListener("change", () => {
      const files = input.files ? Array.from(input.files) : [];
      if (files.length > 0) {
        void this.loadFromWebFiles(files, append);
      }
    });
    input.click();
  }

  private async loadFromPaths(paths: string[], append: boolean): Promise<void> {
    this.isLoading = true;
    this.errorText = "";
    this.refreshPreviewAndSummary();

    try {
      if (this.mode === "spritesheet") {
        const path = paths[0];
        const fmt = detectRasterMediaFormat(path);
        if (!fmt) throw new Error("Unsupported image format.");
        const media = await loadExternalRasterMedia(path, fmt);
        this.applySheetMedia(extractFileNameBase(path), media);
      } else if (this.mode === "animation") {
        const path = paths[0];
        const fmt = detectRasterMediaFormat(path);
        if (fmt !== "gif" && fmt !== "webp") {
          throw new Error("Please select a GIF or WebP animation file.");
        }
        const media = await loadExternalRasterMedia(path, fmt);
        this.applyAnimMedia(extractFileNameBase(path), media);
      } else {
        const sorted = [...paths].sort((a, b) =>
          naturalCompareNames(
            a.split(/[\\/]/).pop() ?? a,
            b.split(/[\\/]/).pop() ?? b
          )
        );
        const entries: SequenceEntry[] = [];
        for (const path of sorted) {
          const fmt = detectRasterMediaFormat(path);
          if (!fmt) continue;
          const media = await loadExternalRasterMedia(path, fmt);
          const first = media.frames[0];
          const baseName = path.split(/[\\/]/).pop() ?? path;
          entries.push({
            id: crypto.randomUUID(),
            name: baseName,
            path,
            width: media.width,
            height: media.height,
            pixels: first.pixels,
            delayMs: first.delayMs,
            thumbCanvas: makeThumbCanvas(first.pixels, media.width, media.height),
          });
        }
        if (entries.length === 0) {
          throw new Error("No supported image files found.");
        }
        this.sequence = append ? [...this.sequence, ...entries] : entries;
        if (!append) this.clearManualOverrides();
        if (!append || !this.nameValue.trim()) {
          this.nameValue = deriveCommonSequenceName(
            this.sequence.map((s) => s.name)
          );
          this.nameInput.value = this.nameValue;
        }
      }

      this.recomputePipeline();
      this.previewFrameIndex = 0;
      this.isLoading = false;
      this.refreshAll();
      this.restartPreviewTimer();
    } catch (err) {
      this.isLoading = false;
      this.errorText = err instanceof Error ? err.message : String(err);
      this.refreshAll();
    } finally {
      this.isLoading = false;
      this.importBtn.disabled = this.plan.cels.length === 0;
    }
  }

  private async loadFromWebFiles(files: File[], append: boolean): Promise<void> {
    this.isLoading = true;
    this.errorText = "";
    try {
      if (this.mode === "spritesheet") {
        const file = files[0];
        const fmt = detectRasterMediaFormat(file.name);
        if (!fmt) throw new Error("Unsupported image format.");
        const bytes = new Uint8Array(await file.arrayBuffer());
        const media = await decodeRasterMediaBytes(bytes, fmt);
        this.applySheetMedia(extractFileNameBase(file.name), media);
      } else if (this.mode === "animation") {
        const file = files[0];
        const fmt = detectRasterMediaFormat(file.name);
        if (fmt !== "gif" && fmt !== "webp") {
          throw new Error("Please select a GIF or WebP animation file.");
        }
        const bytes = new Uint8Array(await file.arrayBuffer());
        const media = await decodeRasterMediaBytes(bytes, fmt);
        this.applyAnimMedia(extractFileNameBase(file.name), media);
      } else {
        const sorted = [...files].sort((a, b) => naturalCompareNames(a.name, b.name));
        const entries: SequenceEntry[] = [];
        for (const file of sorted) {
          const fmt = detectRasterMediaFormat(file.name);
          if (!fmt) continue;
          const bytes = new Uint8Array(await file.arrayBuffer());
          const media = await decodeRasterMediaBytes(bytes, fmt);
          const first = media.frames[0];
          entries.push({
            id: crypto.randomUUID(),
            name: file.name,
            path: null,
            width: media.width,
            height: media.height,
            pixels: first.pixels,
            delayMs: first.delayMs,
            thumbCanvas: makeThumbCanvas(first.pixels, media.width, media.height),
          });
        }
        if (entries.length === 0) {
          throw new Error("No supported image files found.");
        }
        this.sequence = append ? [...this.sequence, ...entries] : entries;
        if (!append) this.clearManualOverrides();
        if (!append || !this.nameValue.trim()) {
          this.nameValue = deriveCommonSequenceName(
            this.sequence.map((s) => s.name)
          );
          this.nameInput.value = this.nameValue;
        }
      }

      this.recomputePipeline();
      this.previewFrameIndex = 0;
      this.isLoading = false;
      this.refreshAll();
      this.restartPreviewTimer();
    } catch (err) {
      this.isLoading = false;
      this.errorText = err instanceof Error ? err.message : String(err);
      this.refreshAll();
    } finally {
      this.isLoading = false;
      this.importBtn.disabled = this.plan.cels.length === 0;
    }
  }

  private setSheetZoom(zoom: number | null): void {
    if (zoom === null) {
      this.sheetZoom = null;
      this.sheetFitScale = null;
    } else {
      this.sheetZoom = Math.max(0.25, Math.min(16, zoom));
    }
    if (this.sheet) {
      this.renderSheetPreview();
    }
  }

  private applySheetMedia(baseName: string, media: DecodedMedia): void {
    const first = media.frames[0];
    const detected = detectSpriteSheetGrid(first.pixels, media.width, media.height);
    const hasDoc = this.hub.doc.hasActiveDocument();
    const defaultFps = hasDoc
      ? this.hub.doc.getState().timeline.fps || DEFAULT_FPS
      : DEFAULT_FPS;
    const sheetFps = (PRYMA_BASE_FPS_PRESETS as readonly number[]).includes(
      defaultFps
    )
      ? defaultFps
      : DEFAULT_FPS;

    this.clearManualOverrides();
    this.sheetZoom = null;
    this.sheetFitScale = null;
    this.sheet = {
      fileName: baseName,
      width: media.width,
      height: media.height,
      pixels: first.pixels,
      grid: {
        cols: detected.cols,
        rows: detected.rows,
        frameWidth: detected.frameWidth,
        frameHeight: detected.frameHeight,
        offsetX: detected.offsetX,
        offsetY: detected.offsetY,
        spacingX: detected.spacingX,
        spacingY: detected.spacingY,
      },
      autoDetected: detected.autoDetected,
      detectMessage: detected.autoDetected
        ? `Auto-detected (${detected.reason.replace("-", " ")})`
        : "Could not auto-detect grid — set Cols/Rows manually",
      fps: sheetFps,
      slices: [],
    };
    this.resliceSheet();
    this.syncSheetInputs();
    this.nameValue = baseName;
    this.nameInput.value = baseName;
  }

  private applyAnimMedia(baseName: string, media: DecodedMedia): void {
    this.clearManualOverrides();
    const timing = computeOptimalTimelineTiming(
      media.frames.map((f) => f.delayMs),
      undefined,
      PRYMA_BASE_FPS_PRESETS
    );
    this.anim = {
      fileName: baseName,
      media,
      autoFps: timing.fps,
      fps: timing.fps,
      useAutoFps: true,
    };
    this.nameValue = baseName;
    this.nameInput.value = baseName;
  }

  private resliceSheet(): void {
    if (!this.sheet) return;
    this.sheet.slices = sliceSpriteSheet(
      this.sheet.pixels,
      this.sheet.width,
      this.sheet.height,
      this.sheet.grid,
      "row-major"
    );
  }

  private syncSheetInputs(): void {
    if (!this.sheet) return;
    const g = this.sheet.grid;
    this.colsInput.value = String(g.cols);
    this.rowsInput.value = String(g.rows);
    this.offsetXInput.value = String(g.offsetX);
    this.offsetYInput.value = String(g.offsetY);
    this.spacingXInput.value = String(g.spacingX);
    this.spacingYInput.value = String(g.spacingY);
  }

  private syncNameFromCurrentSource(): void {
    if (this.mode === "spritesheet" && this.sheet) {
      this.nameValue = this.sheet.fileName;
    } else if (this.mode === "animation" && this.anim) {
      this.nameValue = this.anim.fileName;
    } else if (this.mode === "sequence" && this.sequence.length > 0) {
      this.nameValue = deriveCommonSequenceName(this.sequence.map((s) => s.name));
    } else {
      this.nameValue = "";
    }
    this.nameInput.value = this.nameValue;
  }

  private isDocFpsLocked(): boolean {
    return this.destination === "current" && this.hub.doc.hasActiveDocument();
  }

  private getActiveDocFps(): number {
    return Math.max(1, Math.round(this.hub.doc.getState().timeline.fps || DEFAULT_FPS));
  }

  private ensureValidDocStepFps(): void {
    if (!this.isDocFpsLocked()) return;
    const docFps = this.getActiveDocFps();
    const allowed = getAllowedImportFpsForDoc(docFps);
    if (!allowed.includes(this.docStepFps)) {
      this.docStepFps = docFps;
    }
  }

  private renderFpsPresetButtons(
    container: HTMLElement,
    targetMode: ImportMode
  ): void {
    container.innerHTML = "";
    const locked = this.isDocFpsLocked();

    if (locked) {
      const docFps = this.getActiveDocFps();
      const allowed = getAllowedImportFpsForDoc(docFps);
      this.ensureValidDocStepFps();

      for (const preset of allowed) {
        const step = Math.max(1, Math.round(docFps / preset));
        const btn = document.createElement("button");
        btn.type = "button";
        btn.className = "pryma-btn-compact pryma-import-fps-btn";
        btn.classList.toggle("is-active", preset === this.docStepFps);
        btn.textContent = allowed.length > 1 ? `${preset} (${step}f)` : `${preset}`;
        btn.title =
          step > 1
            ? `Place each frame on ${step} timeline frames at ${docFps} FPS`
            : `Place each frame on 1 timeline frame at ${docFps} FPS`;
        btn.disabled = allowed.length === 1;
        btn.addEventListener("click", () => {
          if (this.docStepFps === preset) return;
          this.docStepFps = preset;
          this.syncFpsControls();
          this.recomputePipeline();
          this.refreshPreviewAndSummary();
          this.restartPreviewTimer();
        });
        container.appendChild(btn);
      }
      return;
    }

    // New document mode: strictly base Pryma FPS presets (10, 12, 20, 24)
    const activeFps =
      targetMode === "spritesheet"
        ? (this.sheet?.fps ?? DEFAULT_FPS)
        : targetMode === "animation"
          ? (this.anim?.fps ?? DEFAULT_FPS)
          : this.seqFps;

    if (targetMode === "animation" && this.anim) {
      const autoBtn = document.createElement("button");
      autoBtn.type = "button";
      autoBtn.className = "pryma-btn-compact pryma-import-fps-btn";
      autoBtn.classList.toggle("is-active", this.anim.useAutoFps);
      autoBtn.textContent = "Auto";
      autoBtn.title = "Pick the closest base FPS preset (10/12/20/24)";
      autoBtn.addEventListener("click", () => {
        if (!this.anim) return;
        this.anim.useAutoFps = true;
        this.recomputePipeline();
        this.syncFpsControls();
        this.refreshPreviewAndSummary();
        this.restartPreviewTimer();
      });
      container.appendChild(autoBtn);
    }

    for (const preset of PRYMA_BASE_FPS_PRESETS) {
      const btn = document.createElement("button");
      btn.type = "button";
      btn.className = "pryma-btn-compact pryma-import-fps-btn";
      const isActive =
        targetMode === "animation" && this.anim
          ? !this.anim.useAutoFps && this.anim.fps === preset
          : activeFps === preset;
      btn.classList.toggle("is-active", isActive);
      btn.textContent = String(preset);
      btn.title = `Set ${preset} FPS`;
      btn.addEventListener("click", () => {
        if (targetMode === "spritesheet" && this.sheet) {
          this.sheet.fps = preset;
        } else if (targetMode === "animation" && this.anim) {
          this.anim.useAutoFps = false;
          this.anim.fps = preset;
        } else if (targetMode === "sequence") {
          this.seqFps = preset;
        }
        this.syncFpsControls();
        this.recomputePipeline();
        this.refreshPreviewAndSummary();
        this.restartPreviewTimer();
      });
      container.appendChild(btn);
    }
  }

  private syncFpsControls(): void {
    this.renderFpsPresetButtons(this.sheetFpsPresetsEl, "spritesheet");
    this.renderFpsPresetButtons(this.animFpsPresetsEl, "animation");
    this.renderFpsPresetButtons(this.seqFpsPresetsEl, "sequence");
  }

  private recomputePipeline(): void {
    const emptyPlan: ImportPlan = {
      cels: [],
      items: [],
      uniqueLayerCount: 0,
      cloneCelCount: 0,
      mergedCount: 0,
      emptySkippedCount: 0,
    };

    const locked = this.isDocFpsLocked();
    if (locked) {
      this.ensureValidDocStepFps();
    }
    const docFps = locked ? this.getActiveDocFps() : DEFAULT_FPS;
    const stepMult = locked
      ? Math.max(1, Math.round(docFps / this.docStepFps))
      : 1;

    if (this.mode === "spritesheet") {
      if (!this.sheet) {
        this.plan = emptyPlan;
        this.computedDurations = [];
        this.totalTimelineFrames = 0;
        return;
      }
      const effFps = locked ? this.docStepFps : this.sheet.fps;
      const frameMs = 1000 / Math.max(1, effFps);
      const inputs = this.sheet.slices.map((s) => ({
        key: String(s.index),
        pixels: s.pixels,
        width: s.width,
        height: s.height,
        delayMs: frameMs,
      }));
      this.plan = buildImportPlan(inputs, {
        skipEmpty: this.skipEmpty,
        mergeIdentical: this.mergeIdentical,
        detectClones: this.detectClones,
        toggledMergeKeys: this.toggledMergeKeys,
        toggledCloneKeys: this.toggledCloneKeys,
      });
      this.computedFps = locked ? docFps : this.sheet.fps;
      this.computedDurations = this.plan.cels.map((c) =>
        Math.max(1, c.repeatCount * stepMult)
      );
      this.totalTimelineFrames = this.computedDurations.reduce((a, b) => a + b, 0);
      return;
    }

    if (this.mode === "animation") {
      if (!this.anim) {
        this.plan = emptyPlan;
        this.computedDurations = [];
        this.totalTimelineFrames = 0;
        return;
      }
      const inputs = this.anim.media.frames.map((f, idx) => ({
        key: String(idx),
        pixels: f.pixels,
        width: this.anim!.media.width,
        height: this.anim!.media.height,
        delayMs: f.delayMs,
      }));
      this.plan = buildImportPlan(inputs, {
        skipEmpty: this.skipEmpty,
        mergeIdentical: this.mergeIdentical,
        detectClones: this.detectClones,
        toggledMergeKeys: this.toggledMergeKeys,
        toggledCloneKeys: this.toggledCloneKeys,
      });
      if (locked) {
        const timing = computeOptimalTimelineTiming(
          this.plan.cels.map((c) => c.delayMs),
          this.docStepFps
        );
        this.computedFps = docFps;
        this.computedDurations = timing.durations.map((d) =>
          Math.max(1, d * stepMult)
        );
        this.totalTimelineFrames = this.computedDurations.reduce((a, b) => a + b, 0);
      } else {
        const timing = computeOptimalTimelineTiming(
          this.plan.cels.map((c) => c.delayMs),
          this.anim.useAutoFps ? undefined : this.anim.fps,
          PRYMA_BASE_FPS_PRESETS
        );
        if (this.anim.useAutoFps) {
          this.anim.autoFps = timing.fps;
          this.anim.fps = timing.fps;
        }
        this.computedFps = timing.fps;
        this.computedDurations = timing.durations;
        this.totalTimelineFrames = timing.totalFrames;
      }
      return;
    }

    // Sequence mode
    if (this.sequence.length === 0) {
      this.plan = emptyPlan;
      this.computedDurations = [];
      this.totalTimelineFrames = 0;
      return;
    }
    const effSeqFps = locked ? this.docStepFps : this.seqFps;
    const frameMs = 1000 / Math.max(1, effSeqFps);
    const inputs = this.sequence.map((s) => ({
      key: s.id,
      pixels: s.pixels,
      width: s.width,
      height: s.height,
      delayMs: frameMs,
      label: s.name,
    }));
    this.plan = buildImportPlan(inputs, {
      skipEmpty: this.skipEmpty,
      mergeIdentical: this.mergeIdentical,
      detectClones: this.detectClones,
      toggledMergeKeys: this.toggledMergeKeys,
      toggledCloneKeys: this.toggledCloneKeys,
    });
    this.computedFps = locked ? docFps : this.seqFps;
    this.computedDurations = this.plan.cels.map((c) =>
      Math.max(1, c.repeatCount * stepMult)
    );
    this.totalTimelineFrames = this.computedDurations.reduce((a, b) => a + b, 0);
  }

  private getTargetCanvasSize(): { width: number; height: number } {
    if (this.destination === "current" && this.hub.doc.hasActiveDocument()) {
      const s = this.hub.doc.getState();
      return { width: s.width, height: s.height };
    }
    let maxW = 1;
    let maxH = 1;
    for (const c of this.plan.cels) {
      if (c.width > maxW) maxW = c.width;
      if (c.height > maxH) maxH = c.height;
    }
    return { width: maxW, height: maxH };
  }

  private refreshAll(): void {
    for (const [id, btn] of this.modeButtons) {
      btn.classList.toggle("is-active", id === this.mode);
    }

    this.sheetCardEl.style.display = this.mode === "spritesheet" ? "" : "none";
    this.animCardEl.style.display = this.mode === "animation" ? "" : "none";
    this.seqCardEl.style.display = this.mode === "sequence" ? "" : "none";

    this.chooseBtn.textContent =
      this.mode === "sequence" ? "Choose Files…" : "Choose File…";
    this.addMoreBtn.style.display = this.mode === "sequence" ? "" : "none";
    this.sortSeqBtn.style.display =
      this.mode === "sequence" && this.sequence.length > 1 ? "" : "none";

    if (this.mode === "spritesheet") {
      this.sourceLabelEl.textContent = this.sheet
        ? `${this.sheet.fileName} (${this.sheet.width}×${this.sheet.height}px)`
        : "No sprite sheet selected";
    } else if (this.mode === "animation") {
      this.sourceLabelEl.textContent = this.anim
        ? `${this.anim.fileName} (${this.anim.media.width}×${this.anim.media.height}px, ${this.anim.media.frames.length}f)`
        : "No GIF/WebP animation selected";
    } else {
      this.sourceLabelEl.textContent =
        this.sequence.length > 0
          ? `${this.sequence.length} file${this.sequence.length === 1 ? "" : "s"} selected`
          : "No image files selected";
    }

    this.syncFpsControls();
    this.refreshPreviewAndSummary();
  }

  private refreshPreviewAndSummary(): void {
    const hasData =
      (this.mode === "spritesheet" && this.sheet !== null) ||
      (this.mode === "animation" && this.anim !== null) ||
      (this.mode === "sequence" && this.sequence.length > 0);

    this.emptyHintEl.style.display = hasData ? "none" : "flex";
    this.sheetCanvasWrapEl.style.display =
      hasData && this.mode === "spritesheet" ? "flex" : "none";
    this.sheetZoomBarEl.style.display =
      hasData && this.mode === "spritesheet" ? "flex" : "none";
    this.listWrapEl.style.display =
      hasData && this.mode !== "spritesheet" ? "block" : "none";
    this.playerBarEl.style.display =
      hasData && this.plan.cels.length > 0 ? "flex" : "none";

    this.errorEl.textContent = this.errorText;
    this.errorEl.style.display = this.errorText ? "block" : "none";

    if (this.plan.cels.length > 0) {
      const clonePart =
        this.plan.cloneCelCount > 0 ? `, ${this.plan.cloneCelCount} clones` : "";
      const mergedPart =
        this.plan.mergedCount > 0 ? `, ${this.plan.mergedCount} merged` : "";
      this.summaryEl.textContent = `${this.plan.uniqueLayerCount} layers${clonePart}${mergedPart} • ${this.totalTimelineFrames}f @ ${this.computedFps} FPS`;
    } else {
      this.summaryEl.textContent = hasData ? "No non-empty frames" : "";
    }

    this.importBtn.disabled = this.plan.cels.length === 0 || this.isLoading;
    this.refreshDestinationInfo();

    // Draw player bar first so its final height is settled before sizing the sheet preview
    this.drawPlayerFrame();

    if (this.mode === "spritesheet" && this.sheet) {
      this.frameDimEl.textContent = `Frame: ${this.sheet.grid.frameWidth}×${this.sheet.grid.frameHeight}px`;
      this.detectHintEl.textContent = this.sheet.detectMessage;
      this.detectHintEl.classList.toggle("is-warn", !this.sheet.autoDetected);
      this.renderSheetPreview();
    } else if (this.mode === "animation" && this.anim) {
      const durSec =
        this.totalTimelineFrames > 0
          ? (this.totalTimelineFrames / this.computedFps).toFixed(2)
          : "0";
      if (this.isDocFpsLocked()) {
        const docFps = this.getActiveDocFps();
        const step = Math.max(1, Math.round(docFps / this.docStepFps));
        this.animTimingHintEl.textContent =
          step > 1
            ? `Document ${docFps} FPS (step ${step}f @ ${this.docStepFps} FPS) • ${durSec}s total`
            : `Document ${docFps} FPS • ${durSec}s total`;
      } else {
        this.animTimingHintEl.textContent = this.anim.useAutoFps
          ? `Auto-matched ${this.computedFps} FPS • ${durSec}s total`
          : `Preset ${this.computedFps} FPS • ${durSec}s total`;
      }
      this.renderAnimationFrameList();
    } else if (this.mode === "sequence") {
      this.renderSequenceList();
    }
  }

  private refreshDestinationInfo(): void {
    if (this.plan.cels.length === 0) {
      this.destInfoEl.textContent = "";
      return;
    }
    const { width, height } = this.getTargetCanvasSize();
    if (this.destination === "new") {
      this.destInfoEl.textContent = `New canvas: ${width}×${height}px • 1 animated folder`;
      this.destInfoEl.classList.remove("is-warn");
      return;
    }
    const overflows = this.plan.cels.some(
      (c) => c.width > width || c.height > height
    );
    this.destInfoEl.textContent = overflows
      ? `Fits inside ${width}×${height}px (extra pixels in overscan)`
      : `Inserts into ${width}×${height}px canvas (1 Undo step)`;
    this.destInfoEl.classList.toggle("is-warn", overflows);
  }

  private renderSheetPreview(): void {
    if (!this.sheet) return;
    const sheet = this.sheet;
    const innerW = this.previewStageEl.clientWidth;
    const innerH = this.previewStageEl.clientHeight;
    const padTotal = 14; // 6px padding each side + 2px buffer against scrollbar flicker

    if (this.sheetZoom === null && innerW > 0 && innerH > 0) {
      const availW = Math.max(120, Math.floor(innerW - padTotal));
      const availH = Math.max(120, Math.floor(innerH - padTotal));
      if (
        this.sheetFitScale === null ||
        sheet.width * this.sheetFitScale > availW + 0.5 ||
        sheet.height * this.sheetFitScale > availH + 0.5
      ) {
        const fit = Math.min(availW / sheet.width, availH / sheet.height);
        this.sheetFitScale = Math.max(0.1, Math.min(16, fit));
      }
    }

    const scale = this.sheetZoom ?? this.sheetFitScale ?? 1;
    this.sheetDrawScale = scale;
    this.sheetZoomLabelEl.textContent = `${Math.round(scale * 100)}%`;

    const drawW = Math.max(1, Math.round(sheet.width * scale));
    const drawH = Math.max(1, Math.round(sheet.height * scale));

    const canvas = this.sheetCanvasEl;
    if (canvas.width !== drawW || canvas.height !== drawH) {
      canvas.width = drawW;
      canvas.height = drawH;
      canvas.style.width = `${drawW}px`;
      canvas.style.height = `${drawH}px`;
    }
    const ctx = canvas.getContext("2d");
    if (!ctx) return;

    ctx.clearRect(0, 0, drawW, drawH);
    const srcCanvas = renderPixelsToCanvas(sheet.pixels, sheet.width, sheet.height);
    ctx.imageSmoothingEnabled = false;
    ctx.drawImage(srcCanvas, 0, 0, drawW, drawH);

    const itemByKey = new Map<string, ImportFramePlanItem>();
    for (const item of this.plan.items) {
      itemByKey.set(item.key, item);
    }

    const g = sheet.grid;
    ctx.font = "bold 10px system-ui, -apple-system, sans-serif";
    ctx.textBaseline = "top";

    for (const s of sheet.slices) {
      // Derive edges from rounded endpoints clamped to canvas bounds so the
      // bottom/right 1px dashed stroke never falls outside the canvas by +1px.
      const rx = Math.max(0, Math.min(drawW - 1, Math.round(s.x * scale)));
      const ry = Math.max(0, Math.min(drawH - 1, Math.round(s.y * scale)));
      const x1 = Math.max(
        rx + 1,
        Math.min(drawW, Math.round((s.x + g.frameWidth) * scale))
      );
      const y1 = Math.max(
        ry + 1,
        Math.min(drawH, Math.round((s.y + g.frameHeight) * scale))
      );
      const rw = x1 - rx;
      const rh = y1 - ry;
      const item = itemByKey.get(String(s.index));
      const cel =
        item && item.celIndex !== null ? this.plan.cels[item.celIndex] : null;

      let label = "";
      let fillOverlay: string | null = null;
      let strokeColor = sheet.autoDetected
        ? "rgba(79, 143, 247, 0.9)"
        : "rgba(248, 113, 113, 0.9)";
      let dashed = false;
      let badgeBg = "rgba(24, 24, 27, 0.84)";
      let badgeFg = "#f4f4f5";

      if (!item || item.status === "empty") {
        label = "∅";
        fillOverlay = "rgba(0, 0, 0, 0.5)";
        strokeColor = "rgba(255, 255, 255, 0.22)";
        badgeBg = "rgba(24, 24, 27, 0.72)";
        badgeFg = "rgba(255, 255, 255, 0.45)";
      } else if (item.status === "merged") {
        label = `=${item.matchLayerNumber}`;
        fillOverlay = "rgba(250, 204, 21, 0.14)";
        strokeColor = "rgba(250, 204, 21, 0.85)";
        dashed = true;
        badgeBg = "rgba(113, 63, 18, 0.88)";
        badgeFg = "#fde047";
      } else if (item.status === "split") {
        label = `#${item.layerNumber}≠`;
        strokeColor = "rgba(250, 204, 21, 0.7)";
        badgeBg = "rgba(39, 39, 42, 0.88)";
        badgeFg = "#fde047";
      } else if (item.status === "clone") {
        const rep = cel && cel.repeatCount > 1 ? ` ×${cel.repeatCount}` : "";
        label = `C${item.matchLayerNumber}${rep}`;
        fillOverlay = "rgba(167, 139, 250, 0.15)";
        strokeColor = "rgba(167, 139, 250, 0.92)";
        dashed = true;
        badgeBg = "rgba(76, 29, 149, 0.88)";
        badgeFg = "#ddd6fe";
      } else if (item.status === "uncloned") {
        label = `#${item.layerNumber}≠C`;
        strokeColor = "rgba(167, 139, 250, 0.7)";
        badgeBg = "rgba(39, 39, 42, 0.88)";
        badgeFg = "#c4b5fd";
      } else {
        const rep = cel && cel.repeatCount > 1 ? ` ×${cel.repeatCount}` : "";
        label = `#${item.layerNumber}${rep}`;
      }

      if (fillOverlay) {
        ctx.fillStyle = fillOverlay;
        ctx.fillRect(rx, ry, rw, rh);
      }
      ctx.strokeStyle = strokeColor;
      ctx.lineWidth = 1;
      if (dashed) ctx.setLineDash([3, 2]);
      ctx.strokeRect(
        rx + 0.5,
        ry + 0.5,
        Math.max(0, rw - 1),
        Math.max(0, rh - 1)
      );
      if (dashed) ctx.setLineDash([]);

      if (label && rw >= 20 && rh >= 16) {
        const textW = Math.ceil(ctx.measureText(label).width);
        ctx.fillStyle = badgeBg;
        ctx.fillRect(rx + 2, ry + 2, Math.min(rw - 4, textW + 6), 13);
        ctx.fillStyle = badgeFg;
        ctx.fillText(label, rx + 5, ry + 3);
      }
    }
  }

  private createStatusPill(item: ImportFramePlanItem, dur: number | null): HTMLElement {
    const isToggle = item.canToggleMerge || item.canToggleClone;
    const el = document.createElement(isToggle ? "button" : "span");
    if (el instanceof HTMLButtonElement) {
      el.type = "button";
    }
    el.className = "pryma-import-status-pill";
    el.title = formatItemTooltip(item);

    if (item.status === "merged") {
      el.classList.add("is-merged");
      el.textContent = `=${item.matchLayerNumber} Merged`;
    } else if (item.status === "split") {
      el.classList.add("is-split");
      el.textContent = `#${item.layerNumber} Split`;
    } else if (item.status === "clone") {
      el.classList.add("is-clone");
      el.textContent = `C${item.matchLayerNumber} Clone`;
    } else if (item.status === "uncloned") {
      el.classList.add("is-uncloned");
      el.textContent = `#${item.layerNumber} Unique`;
    } else {
      el.classList.add("is-unique");
      el.textContent = dur !== null ? `#${item.layerNumber} • ${dur}f` : `#${item.layerNumber}`;
    }

    if (isToggle) {
      el.classList.add("is-clickable");
      el.addEventListener("click", (e) => {
        e.stopPropagation();
        this.toggleItemOverride(item);
      });
    }
    return el;
  }

  private renderAnimationFrameList(): void {
    this.listEl.innerHTML = "";
    if (!this.anim) return;

    const anim = this.anim;
    for (const item of this.plan.items) {
      if (item.status === "empty") continue;
      const frame = anim.media.frames[item.sourceIndex];
      if (!frame) continue;
      const cel = item.celIndex !== null ? this.plan.cels[item.celIndex] : null;
      const dur =
        item.celIndex !== null ? (this.computedDurations[item.celIndex] ?? 1) : null;

      const row = document.createElement("div");
      row.className = `pryma-import-frame-row is-status-${item.status}`;
      if (item.canToggleMerge || item.canToggleClone) {
        row.classList.add("is-clickable");
        row.title = formatItemTooltip(item);
        row.addEventListener("click", () => this.toggleItemOverride(item));
      }

      const idxBadge = document.createElement("span");
      idxBadge.className = "pryma-import-seq-index";
      idxBadge.textContent = String(item.sourceIndex + 1);

      const thumbBox = document.createElement("div");
      thumbBox.className = "pryma-import-frame-thumb";
      thumbBox.appendChild(
        makeThumbCanvas(frame.pixels, anim.media.width, anim.media.height, 34)
      );

      const info = document.createElement("div");
      info.className = "pryma-import-frame-info";
      const titleEl = document.createElement("div");
      titleEl.className = "pryma-import-frame-title";
      titleEl.textContent = `Frame ${item.sourceIndex + 1}`;
      const subEl = document.createElement("div");
      subEl.className = "pryma-import-frame-sub";
      if (item.status === "merged") {
        subEl.textContent = `${Math.round(frame.delayMs)} ms (added to #${item.matchLayerNumber})`;
      } else if (cel && cel.repeatCount > 1 && dur !== null) {
        subEl.textContent = `${Math.round(frame.delayMs)} ms → ${dur}f total (${Math.round(cel.delayMs)} ms)`;
      } else {
        subEl.textContent =
          dur !== null
            ? `${Math.round(frame.delayMs)} ms → ${dur}f`
            : `${Math.round(frame.delayMs)} ms`;
      }
      info.append(titleEl, subEl);

      const pill = this.createStatusPill(item, dur);
      row.append(idxBadge, thumbBox, info, pill);
      this.listEl.appendChild(row);
    }
  }

  private renderSequenceList(): void {
    this.listEl.innerHTML = "";
    const itemByKey = new Map<string, ImportFramePlanItem>();
    for (const item of this.plan.items) {
      itemByKey.set(item.key, item);
    }

    this.sequence.forEach((entry, idx) => {
      const item = itemByKey.get(entry.id);
      const status = item?.status ?? "unique";
      const cel =
        item && item.celIndex !== null ? this.plan.cels[item.celIndex] : null;
      const dur =
        item && item.celIndex !== null
          ? (this.computedDurations[item.celIndex] ?? 1)
          : null;

      const row = document.createElement("div");
      row.className = `pryma-import-frame-row is-draggable is-status-${status}`;
      row.draggable = true;

      if (item && (item.canToggleMerge || item.canToggleClone)) {
        row.title = formatItemTooltip(item);
      }

      row.addEventListener("dragstart", (e) => {
        this.seqDragId = entry.id;
        row.classList.add("is-dragging");
        e.dataTransfer?.setData("text/plain", entry.id);
      });
      row.addEventListener("dragend", () => {
        this.seqDragId = null;
        row.classList.remove("is-dragging");
      });
      row.addEventListener("dragover", (e) => {
        if (!this.seqDragId || this.seqDragId === entry.id) return;
        e.preventDefault();
        row.classList.add("is-drop-target");
      });
      row.addEventListener("dragleave", () => {
        row.classList.remove("is-drop-target");
      });
      row.addEventListener("drop", (e) => {
        e.preventDefault();
        row.classList.remove("is-drop-target");
        if (!this.seqDragId || this.seqDragId === entry.id) return;
        const fromIdx = this.sequence.findIndex((s) => s.id === this.seqDragId);
        const toIdx = this.sequence.findIndex((s) => s.id === entry.id);
        if (fromIdx < 0 || toIdx < 0) return;
        const [moved] = this.sequence.splice(fromIdx, 1);
        this.sequence.splice(toIdx, 0, moved);
        this.recomputePipeline();
        this.refreshAll();
      });

      const idxBadge = document.createElement("span");
      idxBadge.className = "pryma-import-seq-index";
      idxBadge.textContent = String(idx + 1);

      const thumbBox = document.createElement("div");
      thumbBox.className = "pryma-import-frame-thumb";
      thumbBox.appendChild(cloneThumbCanvas(entry.thumbCanvas));

      const info = document.createElement("div");
      info.className = "pryma-import-frame-info";
      const titleEl = document.createElement("div");
      titleEl.className = "pryma-import-frame-title";
      titleEl.textContent = entry.name;
      const subEl = document.createElement("div");
      subEl.className = "pryma-import-frame-sub";
      const repInfo =
        cel && cel.repeatCount > 1 && status !== "merged"
          ? ` • ${cel.repeatCount}f`
          : "";
      subEl.textContent = `${entry.width}×${entry.height}px${repInfo}`;
      info.append(titleEl, subEl);

      const rightControls = document.createElement("div");
      rightControls.className = "pryma-import-seq-actions";

      if (item && item.status !== "empty") {
        rightControls.appendChild(this.createStatusPill(item, dur));
      } else {
        const emptyBadge = document.createElement("span");
        emptyBadge.className = "pryma-import-status-pill is-empty";
        emptyBadge.textContent = "∅ Empty";
        rightControls.appendChild(emptyBadge);
      }

      const upBtn = document.createElement("button");
      upBtn.type = "button";
      upBtn.className = "pryma-icon-btn";
      upBtn.title = "Move up";
      upBtn.disabled = idx === 0;
      setIcon(upBtn, "arrowUp", { size: 12, strokeWidth: 2 });
      upBtn.addEventListener("click", (e) => {
        e.stopPropagation();
        if (idx <= 0) return;
        const tmp = this.sequence[idx - 1];
        this.sequence[idx - 1] = this.sequence[idx];
        this.sequence[idx] = tmp;
        this.recomputePipeline();
        this.refreshAll();
      });

      const downBtn = document.createElement("button");
      downBtn.type = "button";
      downBtn.className = "pryma-icon-btn";
      downBtn.title = "Move down";
      downBtn.disabled = idx === this.sequence.length - 1;
      setIcon(downBtn, "arrowDown", { size: 12, strokeWidth: 2 });
      downBtn.addEventListener("click", (e) => {
        e.stopPropagation();
        if (idx >= this.sequence.length - 1) return;
        const tmp = this.sequence[idx + 1];
        this.sequence[idx + 1] = this.sequence[idx];
        this.sequence[idx] = tmp;
        this.recomputePipeline();
        this.refreshAll();
      });

      const delBtn = document.createElement("button");
      delBtn.type = "button";
      delBtn.className = "pryma-icon-btn";
      delBtn.title = "Remove from import";
      setIcon(delBtn, "close", { size: 12, strokeWidth: 2 });
      delBtn.addEventListener("click", (e) => {
        e.stopPropagation();
        this.sequence.splice(idx, 1);
        this.toggledMergeKeys.delete(entry.id);
        this.toggledCloneKeys.delete(entry.id);
        if (this.sequence.length === 0) {
          this.syncNameFromCurrentSource();
        }
        this.recomputePipeline();
        this.refreshAll();
      });

      rightControls.append(upBtn, downBtn, delBtn);
      row.append(idxBadge, thumbBox, info, rightControls);
      this.listEl.appendChild(row);
    });
  }

  private drawPlayerFrame(): void {
    const canvas = this.playerThumbCanvas;
    if (this.plan.cels.length === 0 || this.totalTimelineFrames <= 0) {
      this.playerMetaEl.textContent = "";
      const ctx = canvas.getContext("2d");
      ctx?.clearRect(0, 0, canvas.width, canvas.height);
      return;
    }

    const framePos = this.previewFrameIndex % this.totalTimelineFrames;
    let cursor = 0;
    let chosenIdx = 0;
    for (let i = 0; i < this.plan.cels.length; i++) {
      const dur = Math.max(1, this.computedDurations[i] ?? 1);
      if (framePos < cursor + dur) {
        chosenIdx = i;
        break;
      }
      cursor += dur;
    }

    const cel = this.plan.cels[chosenIdx];
    const src = renderPixelsToCanvas(cel.pixels, cel.width, cel.height);
    const targetScale = 2;
    const rawW = cel.width * targetScale;
    const rawH = cel.height * targetScale;
    const maxPreviewW = 260;
    const maxPreviewH = 180;
    const cap = Math.min(1, maxPreviewW / rawW, maxPreviewH / rawH);
    const dw = Math.max(1, Math.round(rawW * cap));
    const dh = Math.max(1, Math.round(rawH * cap));
    if (canvas.width !== dw || canvas.height !== dh) {
      canvas.width = dw;
      canvas.height = dh;
      canvas.style.width = `${dw}px`;
      canvas.style.height = `${dh}px`;
    }
    const ctx = canvas.getContext("2d");
    if (ctx) {
      ctx.clearRect(0, 0, dw, dh);
      ctx.imageSmoothingEnabled = false;
      ctx.drawImage(src, 0, 0, dw, dh);
    }

    const dur = Math.max(1, this.computedDurations[chosenIdx] ?? 1);
    const tag = cel.isClone ? `C${cel.layerNumber}` : `#${cel.layerNumber}`;
    const scalePct = Math.round(targetScale * cap * 100);
    this.playerMetaEl.textContent = `F${framePos + 1}/${this.totalTimelineFrames} • ${tag} (${dur}f) • ${cel.width}×${cel.height} @ ${scalePct}%`;
  }

  private restartPreviewTimer(): void {
    this.stopPreviewTimer();
    if (!this.previewPlaying || !this.overlayEl) return;
    const fps = Math.max(1, Math.min(60, this.computedFps || DEFAULT_FPS));
    const intervalMs = Math.max(16, Math.round(1000 / fps));
    this.previewTimer = window.setInterval(() => {
      if (this.totalTimelineFrames <= 1) return;
      this.previewFrameIndex = (this.previewFrameIndex + 1) % this.totalTimelineFrames;
      this.drawPlayerFrame();
    }, intervalMs);
  }

  private stopPreviewTimer(): void {
    if (this.previewTimer !== null) {
      window.clearInterval(this.previewTimer);
      this.previewTimer = null;
    }
  }

  private executeImport(): void {
    if (this.plan.cels.length === 0) return;

    const baseName = this.nameValue.trim() || "Imported";
    const dest =
      this.destination === "current" && this.hub.doc.hasActiveDocument()
        ? "current"
        : "new";

    const { width: canvasW, height: canvasH } = this.getTargetCanvasSize();
    const fps = Math.max(1, Math.min(60, Math.round(this.computedFps || DEFAULT_FPS)));

    // Build animated folder + unique layers + native Pryma clone cels
    const folderId = crypto.randomUUID();
    const children: LayerNode[] = [];
    const cels: TimelineCel[] = [];
    const layerIdByNumber = new Map<number, string>();

    let cursorFrame = 0;
    for (let i = 0; i < this.plan.cels.length; i++) {
      const celPlan = this.plan.cels[i];
      const dur = Math.max(1, this.computedDurations[i] ?? 1);

      if (celPlan.isClone && celPlan.cloneOfLayerNumber !== null) {
        const originalLayerId = layerIdByNumber.get(celPlan.cloneOfLayerNumber);
        if (originalLayerId) {
          cels.push({
            id: crypto.randomUUID(),
            layerId: originalLayerId,
            startFrame: cursorFrame,
            duration: dur,
            isClone: true,
          });
          cursorFrame += dur;
          continue;
        }
      }

      const centered = centerFrameInCanvas(
        celPlan.pixels,
        celPlan.width,
        celPlan.height,
        canvasW,
        canvasH
      );
      const layerId = crypto.randomUUID();
      const layer: LayerNode = {
        kind: "layer",
        id: layerId,
        name: `${baseName}_${children.length + 1}`,
        visible: true,
        opacity: 100,
        blendMode: "normal",
        maskMode: "normal",
        parentId: folderId,
        pixels: centered.pixels,
        ...(centered.overscan ? { overscan: centered.overscan } : {}),
      };
      children.push(layer);
      layerIdByNumber.set(celPlan.layerNumber, layerId);
      cels.push({
        id: crypto.randomUUID(),
        layerId,
        startFrame: cursorFrame,
        duration: dur,
        isClone: false,
      });
      cursorFrame += dur;
    }

    const folder: FolderNode = {
      kind: "folder",
      id: folderId,
      name: baseName,
      visible: true,
      opacity: 100,
      blendMode: "pass-through",
      maskMode: "normal",
      parentId: null,
      children,
      expanded: true,
      isAnimated: true,
    };

    const track: TimelineTrack = {
      id: crypto.randomUUID(),
      nodeId: folderId,
      collapsed: false,
      cels,
      keyframes: [],
      opacityKeyframes: [],
    };

    const firstLayerId = children[0]?.id ?? null;

    if (dest === "new") {
      this.hub.doc.createDocument(canvasW, canvasH, baseName);
      const starterNodes = [...this.hub.doc.getState().nodes];
      for (const n of starterNodes) {
        this.hub.doc.removeNode(n.id);
      }
      this.hub.doc.insertNode(folder, null, 0);
      const tl: TimelineData = {
        version: 1,
        fps,
        currentFrame: 0,
        totalFrames: Math.max(MIN_TIMELINE_FRAMES, cursorFrame + 5),
        panelOpen: true,
        tracks: [track],
        playRanges: [],
        activeRangeId: null,
      };
      this.hub.doc.setTimelineData(tl, true);
      if (firstLayerId) {
        this.hub.doc.setSelectedNodeIds([firstLayerId]);
        this.hub.doc.setActiveNode(firstLayerId);
      }
      this.hub.doc.markActiveDirty();
    } else {
      const state = this.hub.doc.getState();
      const cmdLabel =
        this.mode === "spritesheet"
          ? `Import Sprite Sheet (${baseName})`
          : this.mode === "animation"
            ? `Import Animation (${baseName})`
            : `Import Sequence (${baseName})`;
      const cmd = createImportAnimationCommand({
        doc: this.hub.doc,
        folder,
        track,
        parentId: null,
        insertIndex: state.nodes.length,
        label: cmdLabel,
        firstLayerId,
      });
      this.hub.history.execute(cmd);
    }

    this.closeModal();
  }
}
