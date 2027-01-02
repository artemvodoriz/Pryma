import {
  compositeNodeTree,
  computePlaybackEndFrame,
  createSegmentedToggle,
  CUSTOM_PLAY_RANGE_ID,
  evaluateTimelineOverrides,
  hasTimelineAnimation,
  resolveActivePlayRange,
  resolveCustomPlayRange,
  resolveUiColor,
  setIcon,
  STORAGE_PREVIEW_PREFS_KEY,
  type PrymaHub,
  type PrymaModule,
  type SegmentedToggleHandle,
  type TimelineData,
  type TimelinePlayRange,
} from "../../core";

type PreviewMode = "static" | "anim";
type PreviewBgMode = "checker" | "black" | "dark-gray" | "gray" | "light";
/** "follow" tracks timeline.activeRangeId; "all" ignores ranges; any other string is a PlayRange id. */
type PreviewRangeSource = "follow" | "all" | string;
type ResizeEdge = "n" | "s" | "e" | "w" | "nw" | "ne" | "sw" | "se";

interface SavedPreviewPrefs {
  visible: boolean;
  left: number | null;
  top: number | null;
  width: number;
  height: number;
  mode: PreviewMode;
  fit: boolean;
  scale: number;
  bgMode: PreviewBgMode;
  showBorder: boolean;
}

const DEFAULT_WIDTH = 248;
const DEFAULT_HEIGHT = 248;
const MIN_WIDTH = 188;
const MIN_HEIGHT = 168;
const MIN_SCALE = 0.25;
const MAX_SCALE = 32;
const FIT_PADDING_PX = 10;
const EXACT_SCALES: readonly number[] = [
  0.25,
  0.5,
  ...Array.from({ length: MAX_SCALE }, (_, i) => i + 1),
];

const BG_SOLID_COLORS: Record<Exclude<PreviewBgMode, "checker">, string> = {
  black: "#000000",
  "dark-gray": "#161619",
  gray: "#3a3a44",
  light: "#d4d4d8",
};

const BG_OPTIONS: Array<{ id: PreviewBgMode; label: string }> = [
  { id: "checker", label: "Checkerboard" },
  { id: "black", label: "Black" },
  { id: "dark-gray", label: "Dark Gray" },
  { id: "gray", label: "Gray" },
  { id: "light", label: "Light" },
];

/**
 * Floating integer-scaled Preview Window module (`mod-preview`):
 * renders static or independently animated artwork with exact integer zoom,
 * pan positioning, window resizing, Play Range selection, and RMB background switching.
 */
export class PreviewModule implements PrymaModule {
  readonly id = "mod-preview";

  private hub!: PrymaHub;
  private fabBtn!: HTMLButtonElement;
  private windowEl!: HTMLDivElement;
  private headerEl!: HTMLDivElement;
  private metaEl!: HTMLSpanElement;
  private closeBtn!: HTMLButtonElement;
  private stageEl!: HTMLDivElement;
  private canvas!: HTMLCanvasElement;
  private ctx!: CanvasRenderingContext2D;
  private controlsEl!: HTMLDivElement;
  private modeToggle!: SegmentedToggleHandle<PreviewMode>;
  private rangeBtn!: HTMLButtonElement;
  private rangeDotEl!: HTMLSpanElement;
  private rangeLabelEl!: HTMLSpanElement;
  private frameReadoutEl!: HTMLSpanElement;
  private zoomOutBtn!: HTMLButtonElement;
  private scaleReadoutEl!: HTMLSpanElement;
  private zoomInBtn!: HTMLButtonElement;
  private fitBtn!: HTMLButtonElement;
  private centerBtn!: HTMLButtonElement;

  private offscreenCanvas!: HTMLCanvasElement;
  private offscreenCtx!: CanvasRenderingContext2D;
  private imageData: ImageData | null = null;
  private compositeBuffer = new Uint32Array(0);
  private checkerPattern: CanvasPattern | null = null;

  private prefs: SavedPreviewPrefs = {
    visible: false,
    left: null,
    top: null,
    width: DEFAULT_WIDTH,
    height: DEFAULT_HEIGHT,
    mode: "static",
    fit: true,
    scale: 1,
    bgMode: "checker",
    showBorder: true,
  };

  /** Per-tab Play Range override ("follow" | "all" | rangeId). */
  private readonly tabRangeSource = new Map<string, PreviewRangeSource>();
  /** Per-tab pan offset relative to stage center. */
  private readonly tabPanOffset = new Map<string, { x: number; y: number }>();

  private offsetX = 0;
  private offsetY = 0;
  private stageWidth = 0;
  private stageHeight = 0;
  private dpr = 1;

  private animFrame = 0;
  private animTimerId: number | null = null;
  private renderRafId = 0;
  private needsComposite = true;
  private lastCompositeKey = "";
  private savePrefsTimer: number | null = null;

  private contextMenuEl: HTMLElement | null = null;
  private contextOutsideHandler: ((e: PointerEvent) => void) | null = null;
  private resizeObserver: ResizeObserver | null = null;
  private viewportResizeObserver: ResizeObserver | null = null;
  private readonly unsubscribers: Array<() => void> = [];

  init(hub: PrymaHub): void {
    this.hub = hub;
    this.loadPrefs();
    this.buildUI();
    this.bindEvents();
    this.syncVisibility();
    this.syncModeControls();
    this.scheduleRender();
  }

  dispose(): void {
    this.stopAnimTimer();
    this.closeContextMenu();
    if (this.renderRafId !== 0) {
      cancelAnimationFrame(this.renderRafId);
      this.renderRafId = 0;
    }
    if (this.savePrefsTimer !== null) {
      window.clearTimeout(this.savePrefsTimer);
      this.savePrefsTimer = null;
      this.savePrefs();
    }
    this.resizeObserver?.disconnect();
    this.resizeObserver = null;
    this.viewportResizeObserver?.disconnect();
    this.viewportResizeObserver = null;
    for (const unsub of this.unsubscribers) {
      unsub();
    }
    this.unsubscribers.length = 0;
    this.fabBtn.remove();
    this.windowEl.remove();
  }

  private buildUI(): void {
    // Bottom-left FAB beside the Dynamic Palette button
    this.fabBtn = document.createElement("button");
    this.fabBtn.type = "button";
    this.fabBtn.className = "pryma-ruler-fab pryma-preview-fab";
    this.fabBtn.title = "Toggle Preview Window";
    this.fabBtn.setAttribute("aria-label", "Toggle Preview Window");
    setIcon(this.fabBtn, "previewWindow", { size: 18, strokeWidth: 1.75 });
    this.fabBtn.addEventListener("pointerdown", (e) => e.stopPropagation());
    this.fabBtn.addEventListener("click", (e) => {
      e.stopPropagation();
      this.setVisible(!this.prefs.visible);
    });
    this.hub.ui.viewport.appendChild(this.fabBtn);

    // Floating window styled with Pryma's standard .pryma-modal surface
    this.windowEl = document.createElement("div");
    this.windowEl.className = "pryma-modal pryma-preview-window";
    this.windowEl.hidden = true;
    this.windowEl.addEventListener("pointerdown", (e) => e.stopPropagation());
    this.windowEl.addEventListener("wheel", (e) => e.stopPropagation(), {
      passive: true,
    });
    this.windowEl.addEventListener("contextmenu", (e) => {
      e.preventDefault();
      e.stopPropagation();
    });

    // Header (drag handle)
    this.headerEl = document.createElement("div");
    this.headerEl.className = "pryma-modal-title pryma-preview-header";

    const titleSpan = document.createElement("span");
    titleSpan.className = "pryma-preview-title-text";
    titleSpan.textContent = "Preview";

    this.metaEl = document.createElement("span");
    this.metaEl.className = "pryma-preview-meta";
    this.metaEl.textContent = "";

    this.closeBtn = document.createElement("button");
    this.closeBtn.type = "button";
    this.closeBtn.className = "pryma-btn-compact pryma-preview-close-btn";
    this.closeBtn.textContent = "×";
    this.closeBtn.title = "Close Preview Window";
    this.closeBtn.addEventListener("click", () => this.setVisible(false));

    this.headerEl.append(titleSpan, this.metaEl, this.closeBtn);

    // Stage canvas
    this.stageEl = document.createElement("div");
    this.stageEl.className = "pryma-preview-stage";

    this.canvas = document.createElement("canvas");
    this.canvas.className = "pryma-preview-canvas";
    const ctx = this.canvas.getContext("2d", { alpha: false });
    if (!ctx) {
      throw new Error("Failed to acquire 2D context for preview canvas");
    }
    this.ctx = ctx;
    this.checkerPattern = this.buildCheckerPattern();

    this.offscreenCanvas = document.createElement("canvas");
    const offCtx = this.offscreenCanvas.getContext("2d");
    if (!offCtx) {
      throw new Error("Failed to acquire offscreen 2D context for preview");
    }
    this.offscreenCtx = offCtx;

    this.stageEl.appendChild(this.canvas);

    // Controls footer
    this.controlsEl = document.createElement("div");
    this.controlsEl.className = "pryma-preview-controls";

    const rowTop = document.createElement("div");
    rowTop.className = "pryma-preview-controls-row";

    this.modeToggle = createSegmentedToggle<PreviewMode>({
      options: [
        { value: "static", label: "Static", title: "Show current timeline frame" },
        { value: "anim", label: "Anim", title: "Play animation loop in preview" },
      ],
      value: this.prefs.mode,
      onChange: (mode) => this.setPreviewMode(mode),
    });

    this.rangeBtn = document.createElement("button");
    this.rangeBtn.type = "button";
    this.rangeBtn.className = "pryma-btn-compact pryma-preview-range-btn";
    this.rangeBtn.title = "Select animation playback range";

    this.rangeDotEl = document.createElement("span");
    this.rangeDotEl.className = "pryma-range-dot";
    this.rangeDotEl.hidden = true;

    this.rangeLabelEl = document.createElement("span");
    this.rangeLabelEl.className = "pryma-preview-range-label";
    this.rangeLabelEl.textContent = "Follow";

    const rangeChevron = document.createElement("span");
    rangeChevron.className = "pryma-preview-range-caret";
    setIcon(rangeChevron, "chevronDown", { size: 12, strokeWidth: 2 });

    this.rangeBtn.append(this.rangeDotEl, this.rangeLabelEl, rangeChevron);
    this.rangeBtn.addEventListener("click", (e) => {
      e.stopPropagation();
      this.openRangeMenu();
    });

    this.frameReadoutEl = document.createElement("span");
    this.frameReadoutEl.className = "pryma-preview-frame-readout";
    this.frameReadoutEl.textContent = "F1";

    rowTop.append(this.modeToggle.element, this.rangeBtn, this.frameReadoutEl);

    const rowBottom = document.createElement("div");
    rowBottom.className = "pryma-preview-controls-row";

    const zoomGroup = document.createElement("div");
    zoomGroup.className = "pryma-preview-zoom-group";

    this.zoomOutBtn = document.createElement("button");
    this.zoomOutBtn.type = "button";
    this.zoomOutBtn.className = "pryma-btn-compact pryma-preview-step-btn";
    this.zoomOutBtn.textContent = "−";
    this.zoomOutBtn.title = "Step down to nearest exact scale";
    this.zoomOutBtn.addEventListener("click", () => this.stepExactScale(-1));

    this.scaleReadoutEl = document.createElement("span");
    this.scaleReadoutEl.className = "pryma-preview-scale-readout";
    this.scaleReadoutEl.textContent = "100%";
    this.scaleReadoutEl.title = "Current preview scale";

    this.zoomInBtn = document.createElement("button");
    this.zoomInBtn.type = "button";
    this.zoomInBtn.className = "pryma-btn-compact pryma-preview-step-btn";
    this.zoomInBtn.textContent = "+";
    this.zoomInBtn.title = "Step up to nearest exact scale";
    this.zoomInBtn.addEventListener("click", () => this.stepExactScale(1));

    zoomGroup.append(this.zoomOutBtn, this.scaleReadoutEl, this.zoomInBtn);

    const alignGroup = document.createElement("div");
    alignGroup.className = "pryma-preview-align-group";

    this.fitBtn = document.createElement("button");
    this.fitBtn.type = "button";
    this.fitBtn.className = "pryma-btn-compact";
    this.fitBtn.textContent = "Fit";
    this.fitBtn.title = "Fit artwork inside preview window";
    this.fitBtn.addEventListener("click", () => {
      this.prefs.fit = !this.prefs.fit;
      if (this.prefs.fit) {
        this.offsetX = 0;
        this.offsetY = 0;
        this.saveCurrentTabPan();
      } else {
        this.prefs.scale = this.getEffectiveScale();
      }
      this.savePrefs();
      this.syncScaleControls();
      this.scheduleRender();
    });

    this.centerBtn = document.createElement("button");
    this.centerBtn.type = "button";
    this.centerBtn.className = "pryma-btn-compact pryma-preview-icon-btn";
    this.centerBtn.title = "Center artwork in preview window";
    setIcon(this.centerBtn, "centerView", { size: 14, strokeWidth: 1.75 });
    this.centerBtn.addEventListener("click", () => this.centerArtwork());

    alignGroup.append(this.fitBtn, this.centerBtn);
    rowBottom.append(zoomGroup, alignGroup);

    this.controlsEl.append(rowTop, rowBottom);
    this.windowEl.append(this.headerEl, this.stageEl, this.controlsEl);

    // 8 resize handles along edges and corners
    const edges: ResizeEdge[] = ["n", "s", "e", "w", "nw", "ne", "sw", "se"];
    for (const edge of edges) {
      const handle = document.createElement("div");
      handle.className = `pryma-preview-resize is-${edge}`;
      if (edge === "se") {
        handle.setAttribute("aria-hidden", "true");
      }
      this.bindResizeHandle(handle, edge);
      this.windowEl.appendChild(handle);
    }

    document.body.appendChild(this.windowEl);

    this.attachHeaderDrag();
    this.attachStageInteractions();

    this.resizeObserver = new ResizeObserver(() => this.handleStageResize());
    this.resizeObserver.observe(this.stageEl);

    // Re-clamp preview window when timeline opens, closes, or resizes
    this.viewportResizeObserver = new ResizeObserver(() => {
      if (!this.windowEl.hidden) {
        this.applyWindowBounds();
      }
    });
    this.viewportResizeObserver.observe(this.hub.ui.viewport);
  }

  private bindEvents(): void {
    const markDirtyAndRender = () => {
      this.needsComposite = true;
      this.scheduleRender();
    };

    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape" && this.contextMenuEl) {
        e.preventDefault();
        e.stopPropagation();
        this.closeContextMenu();
        return;
      }
      if (this.hub.hotkeys.matches(e, "view.preview")) {
        e.preventDefault();
        this.setVisible(!this.prefs.visible);
      }
    };
    window.addEventListener("keydown", onKeyDown);

    const onWindowResize = () => {
      this.applyWindowBounds();
      this.handleStageResize();
    };
    window.addEventListener("resize", onWindowResize);

    const onVisibilityChange = () => {
      if (document.hidden) {
        this.stopAnimTimer();
      } else {
        this.syncPlaybackTimer();
        this.scheduleRender();
      }
    };
    document.addEventListener("visibilitychange", onVisibilityChange);

    this.unsubscribers.push(
      () => window.removeEventListener("keydown", onKeyDown),
      () => window.removeEventListener("resize", onWindowResize),
      () => document.removeEventListener("visibilitychange", onVisibilityChange),
      this.hub.events.on("tabs:changed", ({ tabs, activeTabId }) => {
        this.closeContextMenu();
        const openIds = new Set(tabs.map((t) => t.id));
        for (const id of this.tabRangeSource.keys()) {
          if (!openIds.has(id)) this.tabRangeSource.delete(id);
        }
        for (const id of this.tabPanOffset.keys()) {
          if (!openIds.has(id)) this.tabPanOffset.delete(id);
        }
        if (activeTabId) {
          const savedPan = this.tabPanOffset.get(activeTabId);
          this.offsetX = savedPan?.x ?? 0;
          this.offsetY = savedPan?.y ?? 0;
        }
        this.syncVisibility();
        this.syncRangeButton();
        this.syncModeControls();
        this.syncPlaybackTimer();
        this.needsComposite = true;
        this.scheduleRender();
      }),
      this.hub.events.on("document:created", () => {
        this.offsetX = 0;
        this.offsetY = 0;
        this.animFrame = 0;
        this.syncRangeButton();
        this.syncModeControls();
        this.syncPlaybackTimer();
        this.needsComposite = true;
        this.scheduleRender();
      }),
      this.hub.events.on("document:dirty", markDirtyAndRender),
      this.hub.events.on("history:changed", markDirtyAndRender),
      this.hub.events.on("layer:added", markDirtyAndRender),
      this.hub.events.on("layer:removed", markDirtyAndRender),
      this.hub.events.on("layer:updated", markDirtyAndRender),
      this.hub.events.on("layer:reordered", markDirtyAndRender),
      this.hub.events.on("timeline:changed", () => {
        this.syncRangeButton();
        this.syncModeControls();
        this.syncPlaybackTimer();
        this.needsComposite = true;
        this.scheduleRender();
      }),
      this.hub.events.on("timeline:frame-changed", () => {
        if (this.prefs.mode === "static") {
          this.needsComposite = true;
          this.scheduleRender();
        }
      }),
      this.hub.events.on("settings:color-scheme-changed", () => {
        this.syncRangeButton();
      }),
      this.hub.events.on("settings:handedness-changed", () => {
        if (!this.windowEl.hidden) {
          this.applyWindowBounds();
        }
      }),
      this.hub.events.on("guides:changed", () => {
        if (!this.windowEl.hidden && this.prefs.left === null) {
          this.applyWindowBounds();
        }
      })
    );
  }

  private attachHeaderDrag(): void {
    this.headerEl.addEventListener("pointerdown", (e) => {
      if (e.button !== 0) return;
      if (
        e.target instanceof HTMLElement &&
        e.target.closest("button, input, select")
      ) {
        return;
      }
      e.preventDefault();
      const rect = this.windowEl.getBoundingClientRect();
      const startX = e.clientX;
      const startY = e.clientY;
      const origLeft = rect.left;
      const origTop = rect.top;

      const onMove = (ev: PointerEvent) => {
        const clamped = this.clampWindowPosition(
          origLeft + (ev.clientX - startX),
          origTop + (ev.clientY - startY),
          rect.width,
          rect.height
        );
        this.prefs.left = clamped.left;
        this.prefs.top = clamped.top;
        this.windowEl.style.left = `${clamped.left}px`;
        this.windowEl.style.top = `${clamped.top}px`;
      };

      const onUp = () => {
        window.removeEventListener("pointermove", onMove);
        window.removeEventListener("pointerup", onUp);
        this.savePrefs();
      };

      window.addEventListener("pointermove", onMove);
      window.addEventListener("pointerup", onUp);
    });
  }

  private getResizeCursorVar(edge: ResizeEdge): string {
    switch (edge) {
      case "n":
      case "s":
        return "var(--cursor-ns-resize)";
      case "e":
      case "w":
        return "var(--cursor-ew-resize)";
      case "nw":
      case "se":
        return "var(--cursor-nwse-resize)";
      case "ne":
      case "sw":
        return "var(--cursor-nesw-resize)";
    }
  }

  private bindResizeHandle(handle: HTMLElement, edge: ResizeEdge): void {
    handle.addEventListener("pointerdown", (e) => {
      if (e.button !== 0) return;
      e.preventDefault();
      e.stopPropagation();

      const startRect = this.windowEl.getBoundingClientRect();
      const startX = e.clientX;
      const startY = e.clientY;
      const maxW = Math.max(MIN_WIDTH, Math.round(window.innerWidth * 0.8));
      const maxH = Math.max(MIN_HEIGHT, Math.round(window.innerHeight * 0.8));
      document.documentElement.style.setProperty(
        "--preview-resize-cursor",
        this.getResizeCursorVar(edge)
      );
      document.body.classList.add("pryma-preview-resizing");

      const onMove = (ev: PointerEvent) => {
        const dx = ev.clientX - startX;
        const dy = ev.clientY - startY;

        let nextLeft = startRect.left;
        let nextTop = startRect.top;
        let nextW = startRect.width;
        let nextH = startRect.height;

        if (edge.includes("e")) {
          nextW = Math.max(MIN_WIDTH, Math.min(maxW, Math.round(startRect.width + dx)));
        }
        if (edge.includes("s")) {
          nextH = Math.max(MIN_HEIGHT, Math.min(maxH, Math.round(startRect.height + dy)));
        }
        if (edge.includes("w")) {
          const rawW = Math.round(startRect.width - dx);
          nextW = Math.max(MIN_WIDTH, Math.min(maxW, rawW));
          nextLeft = Math.round(startRect.right - nextW);
        }
        if (edge.includes("n")) {
          const rawH = Math.round(startRect.height - dy);
          nextH = Math.max(MIN_HEIGHT, Math.min(maxH, rawH));
          nextTop = Math.round(startRect.bottom - nextH);
        }

        const clamped = this.clampWindowPosition(nextLeft, nextTop, nextW, nextH);
        this.prefs.left = clamped.left;
        this.prefs.top = clamped.top;
        this.prefs.width = nextW;
        this.prefs.height = nextH;

        this.windowEl.style.left = `${clamped.left}px`;
        this.windowEl.style.top = `${clamped.top}px`;
        this.windowEl.style.width = `${nextW}px`;
        this.windowEl.style.height = `${nextH}px`;
      };

      const onUp = () => {
        document.body.classList.remove("pryma-preview-resizing");
        window.removeEventListener("pointermove", onMove);
        window.removeEventListener("pointerup", onUp);
        window.removeEventListener("pointercancel", onUp);
        this.savePrefs();
      };

      window.addEventListener("pointermove", onMove);
      window.addEventListener("pointerup", onUp);
      window.addEventListener("pointercancel", onUp);
    });
  }

  private attachStageInteractions(): void {
    // Pan artwork inside preview stage (LMB or Middle Mouse drag)
    this.stageEl.addEventListener("pointerdown", (e) => {
      e.stopPropagation();
      if (e.button !== 0 && e.button !== 1) return;
      e.preventDefault();
      this.closeContextMenu();

      const startX = e.clientX;
      const startY = e.clientY;
      const origOffsetX = this.offsetX;
      const origOffsetY = this.offsetY;
      this.stageEl.classList.add("is-panning");
      document.body.classList.add("pryma-cursor-grabbing");

      const onMove = (ev: PointerEvent) => {
        this.offsetX = Math.round(origOffsetX + (ev.clientX - startX));
        this.offsetY = Math.round(origOffsetY + (ev.clientY - startY));
        this.clampPanOffset();
        this.scheduleRender();
      };

      const onUp = () => {
        this.stageEl.classList.remove("is-panning");
        document.body.classList.remove("pryma-cursor-grabbing");
        window.removeEventListener("pointermove", onMove);
        window.removeEventListener("pointerup", onUp);
        window.removeEventListener("pointercancel", onUp);
        this.saveCurrentTabPan();
      };

      window.addEventListener("pointermove", onMove);
      window.addEventListener("pointerup", onUp);
      window.addEventListener("pointercancel", onUp);
    });

    // Double-click centers artwork
    this.stageEl.addEventListener("dblclick", (e) => {
      e.preventDefault();
      e.stopPropagation();
      this.centerArtwork();
    });

    // Smooth continuous scroll/pinch zoom anchored at cursor
    this.stageEl.addEventListener(
      "wheel",
      (e) => {
        e.preventDefault();
        e.stopPropagation();
        if (!this.hub.doc.hasActiveDocument() || e.deltaY === 0) return;

        const nativeScroll = (
          window as Window & { __prymaScroll?: { precise?: boolean } }
        ).__prymaScroll;
        const isPrecise =
          nativeScroll !== undefined
            ? Boolean(nativeScroll.precise)
            : e.deltaMode === 0 &&
              (Math.abs(e.deltaX) > 0 ||
                !Number.isInteger(e.deltaY) ||
                Math.abs(e.deltaY) < 40);

        const isPinch = e.ctrlKey && !e.metaKey && !e.altKey && isPrecise;
        const clampedDelta = Math.max(-100, Math.min(100, e.deltaY));
        const factor = isPinch
          ? Math.exp(-clampedDelta * 0.015)
          : isPrecise
            ? Math.exp(-clampedDelta * 0.008)
            : e.deltaY < 0
              ? 1.15
              : 1 / 1.15;

        const rect = this.stageEl.getBoundingClientRect();
        const cursorX = e.clientX - rect.left;
        const cursorY = e.clientY - rect.top;
        this.zoomSmoothAt(factor, cursorX, cursorY);
      },
      { passive: false }
    );

    // RMB context menu for background switching and quick actions
    this.stageEl.addEventListener("contextmenu", (e) => {
      e.preventDefault();
      e.stopPropagation();
      this.openStageContextMenu(e.clientX, e.clientY);
    });
  }

  private setVisible(visible: boolean): void {
    this.prefs.visible = visible;
    this.savePrefs();
    this.syncVisibility();
    this.syncPlaybackTimer();
    if (visible) {
      this.needsComposite = true;
      this.handleStageResize();
      this.scheduleRender();
    }
  }

  private syncVisibility(): void {
    const hasDoc = this.hub.doc.hasActiveDocument();
    const shown = hasDoc && this.prefs.visible;
    this.windowEl.hidden = !shown;
    this.fabBtn.classList.toggle("is-active", this.prefs.visible);
    if (shown) {
      this.applyWindowBounds();
    } else {
      this.closeContextMenu();
      this.stopAnimTimer();
    }
  }

  private setPreviewMode(mode: PreviewMode): void {
    if (this.prefs.mode === mode) return;
    this.prefs.mode = mode;
    this.savePrefs();
    this.syncModeControls();
    if (mode === "anim" && this.hub.doc.hasActiveDocument()) {
      const bounds = this.getPreviewPlaybackBounds(this.hub.doc.getState().timeline);
      if (this.animFrame < bounds.start || this.animFrame > bounds.end) {
        this.animFrame = bounds.start;
      }
    }
    this.syncPlaybackTimer();
    this.needsComposite = true;
    this.scheduleRender();
  }

  private syncModeControls(): void {
    this.modeToggle.setValue(this.prefs.mode);
    const hasDoc = this.hub.doc.hasActiveDocument();
    const hasAnim = hasDoc && hasTimelineAnimation(this.hub.doc.getState().timeline);
    this.rangeBtn.disabled = !hasDoc || this.prefs.mode !== "anim";
    this.rangeBtn.classList.toggle("is-muted", !hasAnim && this.prefs.mode === "anim");
  }

  private getCurrentRangeSource(): PreviewRangeSource {
    const tabId = this.hub.doc.getActiveTabId();
    if (!tabId) return "follow";
    const source = this.tabRangeSource.get(tabId) ?? "follow";
    if (source !== "follow" && source !== "all") {
      if (source === CUSTOM_PLAY_RANGE_ID) {
        return source;
      }
      const tl = this.hub.doc.getState().timeline;
      const exists = tl.playRanges?.some((r) => r.id === source);
      if (!exists) {
        this.tabRangeSource.set(tabId, "follow");
        return "follow";
      }
    }
    return source;
  }

  private setCurrentRangeSource(source: PreviewRangeSource): void {
    const tabId = this.hub.doc.getActiveTabId();
    if (!tabId) return;
    this.tabRangeSource.set(tabId, source);
    if (this.hub.doc.hasActiveDocument()) {
      const bounds = this.getPreviewPlaybackBounds(this.hub.doc.getState().timeline);
      if (this.animFrame < bounds.start || this.animFrame > bounds.end) {
        this.animFrame = bounds.start;
      }
    }
    this.syncRangeButton();
    this.syncPlaybackTimer();
    this.needsComposite = true;
    this.scheduleRender();
  }

  private resolveActiveRangeForPreview(tl: TimelineData): TimelinePlayRange | null {
    const source = this.getCurrentRangeSource();
    if (source === "all") return null;
    if (source === "follow") {
      return resolveActivePlayRange(tl);
    }
    if (source === CUSTOM_PLAY_RANGE_ID) {
      return resolveCustomPlayRange(tl);
    }
    return tl.playRanges?.find((r) => r.id === source) ?? null;
  }

  private getPreviewPlaybackBounds(tl: TimelineData): {
    start: number;
    end: number;
    hasAnim: boolean;
  } {
    const range = this.resolveActiveRangeForPreview(tl);
    if (range) {
      const start = Math.max(0, range.startFrame);
      const end = Math.max(start, range.endFrame);
      return { start, end, hasAnim: end > start };
    }
    const hasAnim = hasTimelineAnimation(tl);
    if (!hasAnim) {
      const frame = Math.max(0, tl.currentFrame);
      return { start: frame, end: frame, hasAnim: false };
    }
    return {
      start: 0,
      end: Math.max(0, computePlaybackEndFrame(tl) - 1),
      hasAnim: true,
    };
  }

  private syncRangeButton(): void {
    if (!this.hub.doc.hasActiveDocument()) {
      this.rangeDotEl.hidden = true;
      this.rangeLabelEl.textContent = "Follow";
      return;
    }
    const tl = this.hub.doc.getState().timeline;
    const source = this.getCurrentRangeSource();
    const resolvedRange = this.resolveActiveRangeForPreview(tl);

    if (source === "all") {
      this.rangeDotEl.hidden = true;
      this.rangeLabelEl.textContent = "All";
      this.rangeBtn.title = "Playing all frames (ignoring timeline Play Range)";
      return;
    }

    if (resolvedRange) {
      this.rangeDotEl.hidden = false;
      this.rangeDotEl.style.backgroundColor = resolveUiColor(resolvedRange.color);
      this.rangeLabelEl.textContent =
        source === "follow" ? `Follow: ${resolvedRange.name}` : resolvedRange.name;
      this.rangeBtn.title = `Range: ${resolvedRange.name} (${resolvedRange.startFrame + 1}–${resolvedRange.endFrame + 1})`;
    } else {
      this.rangeDotEl.hidden = true;
      this.rangeLabelEl.textContent = "Follow (All)";
      this.rangeBtn.title = "Following timeline active Play Range";
    }
  }

  private syncPlaybackTimer(): void {
    this.stopAnimTimer();
    if (
      document.hidden ||
      !this.prefs.visible ||
      !this.hub.doc.hasActiveDocument() ||
      this.prefs.mode !== "anim"
    ) {
      return;
    }

    const tl = this.hub.doc.getState().timeline;
    const bounds = this.getPreviewPlaybackBounds(tl);
    if (!bounds.hasAnim) {
      this.animFrame = bounds.start;
      return;
    }

    const fps = Math.max(1, tl.fps || 12);
    const intervalMs = Math.max(8, Math.round(1000 / fps));
    this.animTimerId = window.setInterval(() => {
      if (!this.prefs.visible || !this.hub.doc.hasActiveDocument()) return;
      const curTl = this.hub.doc.getState().timeline;
      const b = this.getPreviewPlaybackBounds(curTl);
      if (!b.hasAnim) {
        this.animFrame = b.start;
        return;
      }
      const span = Math.max(1, b.end - b.start + 1);
      const rel = this.animFrame - b.start;
      const nextRel = rel >= 0 && rel < span ? (rel + 1) % span : 0;
      this.animFrame = b.start + nextRel;
      this.needsComposite = true;
      this.scheduleRender();
    }, intervalMs);
  }

  private stopAnimTimer(): void {
    if (this.animTimerId !== null) {
      window.clearInterval(this.animTimerId);
      this.animTimerId = null;
    }
  }

  private getEffectiveScale(): number {
    if (!this.hub.doc.hasActiveDocument()) return 1;
    if (!this.prefs.fit) {
      return Math.max(MIN_SCALE, Math.min(MAX_SCALE, this.prefs.scale));
    }
    const { width: docW, height: docH } = this.hub.doc.getState();
    const availW = Math.max(1, this.stageWidth - FIT_PADDING_PX * 2);
    const availH = Math.max(1, this.stageHeight - FIT_PADDING_PX * 2);
    const rawFit = Math.min(availW / docW, availH / docH);
    if (rawFit >= 1) {
      return Math.min(MAX_SCALE, Math.floor(rawFit));
    }
    return Math.max(MIN_SCALE, rawFit);
  }

  private stepExactScale(dir: -1 | 1): void {
    if (!this.hub.doc.hasActiveDocument()) return;
    const current = this.getEffectiveScale();
    const eps = 1e-4;
    let next = current;

    if (dir > 0) {
      next = MAX_SCALE;
      for (const candidate of EXACT_SCALES) {
        if (candidate > current + eps) {
          next = candidate;
          break;
        }
      }
    } else {
      next = MIN_SCALE;
      for (let i = EXACT_SCALES.length - 1; i >= 0; i--) {
        const candidate = EXACT_SCALES[i];
        if (candidate < current - eps) {
          next = candidate;
          break;
        }
      }
    }

    if (this.prefs.fit || Math.abs(next - current) > eps) {
      this.prefs.fit = false;
      this.prefs.scale = next;
      this.clampPanOffset();
      this.saveCurrentTabPan();
      this.savePrefs();
      this.syncScaleControls();
      this.scheduleRender();
    }
  }

  private zoomSmoothAt(factor: number, cursorX: number, cursorY: number): void {
    if (!this.hub.doc.hasActiveDocument()) return;
    const oldScale = this.getEffectiveScale();
    const nextScale = Math.max(MIN_SCALE, Math.min(MAX_SCALE, oldScale * factor));
    if (Math.abs(nextScale - oldScale) < 1e-5 && !this.prefs.fit) return;

    const cx = cursorX - this.stageWidth / 2;
    const cy = cursorY - this.stageHeight / 2;
    const artX = (cx - this.offsetX) / oldScale;
    const artY = (cy - this.offsetY) / oldScale;

    this.prefs.fit = false;
    this.prefs.scale = nextScale;
    this.offsetX = Math.round(cx - artX * nextScale);
    this.offsetY = Math.round(cy - artY * nextScale);
    this.clampPanOffset();
    this.saveCurrentTabPan();
    this.scheduleSavePrefs();
    this.syncScaleControls();
    this.scheduleRender();
  }

  private formatScaleLabel(scale: number): string {
    return `${Math.round(scale * 100)}%`;
  }

  private scheduleSavePrefs(): void {
    if (this.savePrefsTimer !== null) {
      window.clearTimeout(this.savePrefsTimer);
    }
    this.savePrefsTimer = window.setTimeout(() => {
      this.savePrefsTimer = null;
      this.savePrefs();
    }, 200);
  }

  private centerArtwork(): void {
    this.offsetX = 0;
    this.offsetY = 0;
    this.saveCurrentTabPan();
    this.scheduleRender();
  }

  private clampPanOffset(): void {
    if (!this.hub.doc.hasActiveDocument() || this.stageWidth <= 0 || this.stageHeight <= 0) {
      return;
    }
    const { width: docW, height: docH } = this.hub.doc.getState();
    const scale = this.getEffectiveScale();
    const drawW = docW * scale;
    const drawH = docH * scale;
    const visibleKeep = 20;
    const maxOffsetX = Math.max(0, Math.round((this.stageWidth + drawW) / 2 - visibleKeep));
    const maxOffsetY = Math.max(0, Math.round((this.stageHeight + drawH) / 2 - visibleKeep));
    this.offsetX = Math.max(-maxOffsetX, Math.min(maxOffsetX, this.offsetX));
    this.offsetY = Math.max(-maxOffsetY, Math.min(maxOffsetY, this.offsetY));
  }

  private saveCurrentTabPan(): void {
    const tabId = this.hub.doc.getActiveTabId();
    if (!tabId) return;
    this.tabPanOffset.set(tabId, { x: this.offsetX, y: this.offsetY });
  }

  private syncScaleControls(): void {
    const scale = this.getEffectiveScale();
    this.scaleReadoutEl.textContent = this.formatScaleLabel(scale);
    this.fitBtn.classList.toggle("is-active", this.prefs.fit);
    this.zoomOutBtn.disabled = !this.prefs.fit && scale <= MIN_SCALE + 1e-4;
    this.zoomInBtn.disabled = !this.prefs.fit && scale >= MAX_SCALE - 1e-4;
  }

  private openStageContextMenu(clientX: number, clientY: number): void {
    this.closeContextMenu();
    const menu = document.createElement("div");
    menu.className = "pryma-context-menu";
    menu.addEventListener("pointerdown", (e) => e.stopPropagation());
    menu.addEventListener("contextmenu", (e) => {
      e.preventDefault();
      e.stopPropagation();
    });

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
        this.closeContextMenu();
        onClick();
      });
      menu.appendChild(btn);
    };

    for (const bg of BG_OPTIONS) {
      addItem(
        bg.label,
        () => {
          this.prefs.bgMode = bg.id;
          this.savePrefs();
          this.scheduleRender();
        },
        this.prefs.bgMode === bg.id
      );
    }

    const div1 = document.createElement("div");
    div1.className = "pryma-context-divider";
    menu.appendChild(div1);

    addItem(
      "Canvas Border",
      () => {
        this.prefs.showBorder = !this.prefs.showBorder;
        this.savePrefs();
        this.scheduleRender();
      },
      this.prefs.showBorder
    );

    const div2 = document.createElement("div");
    div2.className = "pryma-context-divider";
    menu.appendChild(div2);

    addItem("Center Artwork", () => this.centerArtwork());
    addItem(
      "Fit to Window",
      () => {
        this.prefs.fit = true;
        this.offsetX = 0;
        this.offsetY = 0;
        this.saveCurrentTabPan();
        this.savePrefs();
        this.syncScaleControls();
        this.scheduleRender();
      },
      this.prefs.fit
    );

    this.mountContextMenu(menu, clientX, clientY);
  }

  private openRangeMenu(): void {
    if (!this.hub.doc.hasActiveDocument()) return;
    this.closeContextMenu();

    const tl = this.hub.doc.getState().timeline;
    const ranges = tl.playRanges ?? [];
    const currentSource = this.getCurrentRangeSource();
    const activeTlRange = resolveActivePlayRange(tl);
    const defaultCustomRange = resolveCustomPlayRange(tl);

    const menu = document.createElement("div");
    menu.className = "pryma-context-menu pryma-preview-range-menu";
    menu.addEventListener("pointerdown", (e) => e.stopPropagation());
    menu.addEventListener("contextmenu", (e) => {
      e.preventDefault();
      e.stopPropagation();
    });

    const addOption = (
      label: string,
      checked: boolean,
      onClick: () => void,
      color?: string
    ) => {
      const btn = document.createElement("button");
      btn.type = "button";
      btn.className = "pryma-context-item";
      const left = document.createElement("span");
      left.className = "pryma-preview-range-menu-left";
      if (color) {
        const dot = document.createElement("span");
        dot.className = "pryma-range-dot";
        dot.style.backgroundColor = color;
        left.appendChild(dot);
      }
      const txt = document.createElement("span");
      txt.textContent = label;
      left.appendChild(txt);
      btn.appendChild(left);

      if (checked) {
        const checkEl = document.createElement("span");
        checkEl.className = "pryma-context-check";
        checkEl.textContent = "✓";
        btn.appendChild(checkEl);
      }
      btn.addEventListener("click", () => {
        this.closeContextMenu();
        onClick();
      });
      menu.appendChild(btn);
    };

    const followLabel = activeTlRange
      ? `Follow Timeline (${activeTlRange.name})`
      : "Follow Timeline (All)";
    addOption(followLabel, currentSource === "follow", () =>
      this.setCurrentRangeSource("follow")
    );
    addOption("All Frames (Ignore Range)", currentSource === "all", () =>
      this.setCurrentRangeSource("all")
    );
    addOption(
      `Custom (${defaultCustomRange.startFrame + 1}–${defaultCustomRange.endFrame + 1})`,
      currentSource === CUSTOM_PLAY_RANGE_ID,
      () => this.setCurrentRangeSource(CUSTOM_PLAY_RANGE_ID),
      resolveUiColor(defaultCustomRange.color)
    );

    if (ranges.length > 0) {
      const div = document.createElement("div");
      div.className = "pryma-context-divider";
      menu.appendChild(div);

      for (const r of ranges) {
        addOption(
          `${r.name} (${r.startFrame + 1}–${r.endFrame + 1})`,
          currentSource === r.id,
          () => this.setCurrentRangeSource(r.id),
          resolveUiColor(r.color)
        );
      }
    }

    const btnRect = this.rangeBtn.getBoundingClientRect();
    this.mountContextMenu(menu, btnRect.left, btnRect.top - 4, true);
  }

  private mountContextMenu(
    menu: HTMLElement,
    anchorX: number,
    anchorY: number,
    preferAbove = false
  ): void {
    document.body.appendChild(menu);
    const rect = menu.getBoundingClientRect();
    const left = Math.max(8, Math.min(anchorX, window.innerWidth - rect.width - 8));
    let top = preferAbove ? anchorY - rect.height : anchorY;
    if (top < 8) {
      top = Math.min(window.innerHeight - rect.height - 8, anchorY + 28);
    }
    top = Math.max(8, Math.min(top, window.innerHeight - rect.height - 8));
    menu.style.left = `${left}px`;
    menu.style.top = `${top}px`;

    const onOutside = (ev: PointerEvent) => {
      if (ev.target instanceof Node && !menu.contains(ev.target)) {
        this.closeContextMenu();
      }
    };
    this.contextOutsideHandler = onOutside;
    window.addEventListener("pointerdown", onOutside, true);
    this.contextMenuEl = menu;
  }

  private closeContextMenu(): void {
    if (this.contextOutsideHandler) {
      window.removeEventListener("pointerdown", this.contextOutsideHandler, true);
      this.contextOutsideHandler = null;
    }
    if (this.contextMenuEl) {
      this.contextMenuEl.remove();
      this.contextMenuEl = null;
    }
  }

  private handleStageResize(): void {
    if (this.windowEl.hidden) return;
    const rect = this.stageEl.getBoundingClientRect();
    if (rect.width <= 0 || rect.height <= 0) return;

    const dpr = window.devicePixelRatio || 1;
    const nextW = Math.round(rect.width);
    const nextH = Math.round(rect.height);

    if (nextW === this.stageWidth && nextH === this.stageHeight && dpr === this.dpr) {
      return;
    }

    this.stageWidth = nextW;
    this.stageHeight = nextH;
    this.dpr = dpr;
    this.canvas.width = Math.max(1, Math.round(nextW * dpr));
    this.canvas.height = Math.max(1, Math.round(nextH * dpr));
    this.clampPanOffset();
    this.syncScaleControls();
    this.scheduleRender();
  }

  private scheduleRender(): void {
    if (!this.prefs.visible || !this.hub.doc.hasActiveDocument()) return;
    if (this.renderRafId !== 0) return;
    this.renderRafId = requestAnimationFrame(() => {
      this.renderRafId = 0;
      this.render();
    });
  }

  private ensureBuffers(docW: number, docH: number): void {
    const needed = docW * docH;
    if (
      this.offscreenCanvas.width !== docW ||
      this.offscreenCanvas.height !== docH ||
      this.compositeBuffer.length !== needed ||
      !this.imageData
    ) {
      this.offscreenCanvas.width = docW;
      this.offscreenCanvas.height = docH;
      this.imageData = this.offscreenCtx.createImageData(docW, docH);
      this.compositeBuffer = new Uint32Array(this.imageData.data.buffer);
      this.needsComposite = true;
    }
  }

  private render(): void {
    if (!this.prefs.visible || !this.hub.doc.hasActiveDocument()) return;
    if (this.stageWidth <= 0 || this.stageHeight <= 0) return;

    const state = this.hub.doc.getState();
    const { width: docW, height: docH, timeline } = state;
    this.ensureBuffers(docW, docH);

    let renderFrame = timeline.currentFrame;
    if (this.prefs.mode === "anim") {
      const bounds = this.getPreviewPlaybackBounds(timeline);
      if (!bounds.hasAnim) {
        renderFrame = bounds.start;
      } else {
        if (this.animFrame < bounds.start || this.animFrame > bounds.end) {
          this.animFrame = bounds.start;
        }
        renderFrame = this.animFrame;
      }
      this.frameReadoutEl.textContent = bounds.hasAnim
        ? `F${renderFrame + 1}/${bounds.end + 1}`
        : `F${renderFrame + 1}`;
    } else {
      this.frameReadoutEl.textContent = `F${renderFrame + 1}`;
    }

    const compKey = `${state.id}:${docW}x${docH}:${renderFrame}`;
    if (this.needsComposite || compKey !== this.lastCompositeKey) {
      const evalTimeline =
        renderFrame === timeline.currentFrame
          ? timeline
          : { ...timeline, currentFrame: renderFrame };
      const overrides = evaluateTimelineOverrides(evalTimeline);
      this.compositeBuffer.fill(0);
      compositeNodeTree(state.nodes, this.compositeBuffer, docW, docH, 1, overrides);
      if (this.imageData) {
        this.offscreenCtx.putImageData(this.imageData, 0, 0);
      }
      this.needsComposite = false;
      this.lastCompositeKey = compKey;
    }

    const scale = this.getEffectiveScale();
    this.syncScaleControls();
    this.metaEl.textContent = `${docW}×${docH} • ${this.formatScaleLabel(scale)}`;

    const drawW = Math.max(1, Math.round(docW * scale));
    const drawH = Math.max(1, Math.round(docH * scale));
    const drawX = Math.round(this.stageWidth / 2 - drawW / 2 + this.offsetX);
    const drawY = Math.round(this.stageHeight / 2 - drawH / 2 + this.offsetY);

    const ctx = this.ctx;
    ctx.save();
    ctx.setTransform(this.dpr, 0, 0, this.dpr, 0, 0);

    // 1. Background fill
    if (this.prefs.bgMode === "checker") {
      ctx.fillStyle = "#161619";
      ctx.fillRect(0, 0, this.stageWidth, this.stageHeight);
      if (this.checkerPattern) {
        ctx.save();
        ctx.translate(drawX, drawY);
        ctx.fillStyle = this.checkerPattern;
        ctx.fillRect(0, 0, drawW, drawH);
        ctx.restore();
      }
    } else {
      ctx.fillStyle = BG_SOLID_COLORS[this.prefs.bgMode];
      ctx.fillRect(0, 0, this.stageWidth, this.stageHeight);
    }

    // 2. Integer-scaled pixelated artwork
    ctx.imageSmoothingEnabled = false;
    ctx.drawImage(
      this.offscreenCanvas,
      0,
      0,
      docW,
      docH,
      drawX,
      drawY,
      drawW,
      drawH
    );

    // 3. Optional subtle 1px canvas border
    if (this.prefs.showBorder) {
      ctx.strokeStyle =
        this.prefs.bgMode === "light"
          ? "rgba(0, 0, 0, 0.25)"
          : "rgba(255, 255, 255, 0.16)";
      ctx.lineWidth = 1;
      ctx.strokeRect(drawX - 0.5, drawY - 0.5, drawW + 1, drawH + 1);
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

  private applyWindowBounds(): void {
    const vpRect = this.hub.ui.viewport.getBoundingClientRect();
    if (vpRect.width <= 0 || vpRect.height <= 0) return;

    const maxW = Math.max(MIN_WIDTH, Math.round(window.innerWidth * 0.8));
    const maxH = Math.max(MIN_HEIGHT, Math.round(window.innerHeight * 0.8));
    const w = Math.max(MIN_WIDTH, Math.min(maxW, Math.round(this.prefs.width)));
    const h = Math.max(MIN_HEIGHT, Math.min(maxH, Math.round(this.prefs.height)));

    const hasRulers = this.hub.ui.viewport.classList.contains("pryma-has-rulers");
    const isLeft = this.hub.handedness === "left";
    const sideOffset = hasRulers ? 26 : 8;
    const fabClearance = 50;

    let left = this.prefs.left;
    let top = this.prefs.top;

    if (left === null || top === null) {
      left = isLeft
        ? Math.round(vpRect.right - w - sideOffset)
        : Math.round(vpRect.left + sideOffset);
      top = Math.round(vpRect.bottom - h - fabClearance);
    } else {
      // Lift window above timeline / bottom FABs when viewport bottom shrinks,
      // and restore downward toward saved prefs.top when timeline collapses.
      const fabRect = this.fabBtn.getBoundingClientRect();
      const stripLeft = isLeft ? fabRect.left - 8 : vpRect.left;
      const stripRight = isLeft ? vpRect.right : fabRect.right + 8;
      const overlapsBottomFabs =
        fabRect.width > 0 && left < stripRight && left + w > stripLeft;
      const bottomClearance = overlapsBottomFabs ? fabClearance : 8;
      const minTop = Math.max(36, Math.round(vpRect.top + 8));
      const maxTopAboveTimeline = Math.round(vpRect.bottom - h - bottomClearance);
      if (maxTopAboveTimeline >= minTop) {
        top = Math.min(top, maxTopAboveTimeline);
      } else {
        top = minTop;
      }
    }

    const clamped = this.clampWindowPosition(left, top, w, h);
    this.prefs.width = w;
    this.prefs.height = h;
    this.windowEl.style.width = `${w}px`;
    this.windowEl.style.height = `${h}px`;
    this.windowEl.style.left = `${clamped.left}px`;
    this.windowEl.style.top = `${clamped.top}px`;
  }

  private clampWindowPosition(
    left: number,
    top: number,
    width: number,
    height: number
  ): { left: number; top: number } {
    const maxLeft = Math.max(8, window.innerWidth - width - 8);
    const maxTop = Math.max(36, window.innerHeight - height - 8);
    return {
      left: Math.max(8, Math.min(maxLeft, Math.round(left))),
      top: Math.max(36, Math.min(maxTop, Math.round(top))),
    };
  }

  private loadPrefs(): void {
    try {
      const raw = localStorage.getItem(STORAGE_PREVIEW_PREFS_KEY);
      if (!raw) return;
      const parsed = JSON.parse(raw) as Partial<SavedPreviewPrefs>;
      if (typeof parsed.visible === "boolean") this.prefs.visible = parsed.visible;
      if (typeof parsed.left === "number" && Number.isFinite(parsed.left)) {
        this.prefs.left = parsed.left;
      }
      if (typeof parsed.top === "number" && Number.isFinite(parsed.top)) {
        this.prefs.top = parsed.top;
      }
      if (typeof parsed.width === "number" && Number.isFinite(parsed.width)) {
        this.prefs.width = Math.max(MIN_WIDTH, Math.round(parsed.width));
      }
      if (typeof parsed.height === "number" && Number.isFinite(parsed.height)) {
        this.prefs.height = Math.max(MIN_HEIGHT, Math.round(parsed.height));
      }
      if (parsed.mode === "static" || parsed.mode === "anim") {
        this.prefs.mode = parsed.mode;
      }
      if (typeof parsed.fit === "boolean") this.prefs.fit = parsed.fit;
      if (typeof parsed.scale === "number" && Number.isFinite(parsed.scale)) {
        this.prefs.scale = Math.max(MIN_SCALE, Math.min(MAX_SCALE, parsed.scale));
      }
      if (
        parsed.bgMode === "checker" ||
        parsed.bgMode === "black" ||
        parsed.bgMode === "dark-gray" ||
        parsed.bgMode === "gray" ||
        parsed.bgMode === "light"
      ) {
        this.prefs.bgMode = parsed.bgMode;
      }
      if (typeof parsed.showBorder === "boolean") {
        this.prefs.showBorder = parsed.showBorder;
      }
    } catch {
      // ignore storage errors
    }
  }

  private savePrefs(): void {
    try {
      localStorage.setItem(STORAGE_PREVIEW_PREFS_KEY, JSON.stringify(this.prefs));
    } catch {
      // ignore storage errors
    }
  }
}
