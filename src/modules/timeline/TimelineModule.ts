import { listen } from "@tauri-apps/api/event";
import {
  cloneTimelineData,
  computePlaybackEndFrame,
  computeTimelineMaxFrame,
  createDefaultTimelineData,
  findNextFreeFrame,
  getFolderSpanRange,
  insertCelAtFrame,
  makeOneFrameCel,
  pushCelWithTail,
  pushSelectedCelsGroup,
  reorderCel,
  reorderSelectedCelsGroup,
  reorderTrackCelsToMatchFolder,
  rescaleTimelineFps,
  resizeCelLeft,
  resizeCelRight,
  rollAdjacentCels,
  shiftClipSubtree,
  staggerTimeline,
  syncTimelineWithDocument,
  trimCelLeft,
  trimCelRight,
  type FlattenedTimelineRow,
} from "./TimelineModel";
import {
  attachLabelScrub,
  createDefaultEaseSide,
  CUSTOM_PLAY_RANGE_ID,
  DEFAULT_HSB,
  DEFAULT_LEVELS,
  DEFAULT_PLAY_RANGE_COLOR,
  evaluateHsbAtFrame,
  evaluateLevelsAtFrame,
  evaluateOpacityAtFrame,
  evaluateTransformAtFrame,
  getUiColors,
  hexToPacked,
  isInputFocused,
  isSmartObjectLayer,
  lockEwResizeCursor,
  resolveActivePlayRange,
  resolveCustomPlayRange,
  resolveSmartObjectFrameBounds,
  resolveUiColor,
  setIcon,
  STORAGE_TIMELINE_HEIGHT_KEY,
  STORAGE_TIMELINE_TRACKS_WIDTH_KEY,
  UI_COLORS,
  unpackRgba,
  type Command,
  type DocumentNode,
  type FolderNode,
  type LayerNode,
  type PrymaHub,
  type PrymaModule,
  type TimelineCel,
  type TimelineData,
  type TimelineEaseSide,
  type TimelineHsbKey,
  type TimelineLayerRole,
  type TimelineLevelsKey,
  type TimelineOpacityKey,
  type TimelinePlayRange,
  type TimelineTrack,
  type TimelineTransformKey,
} from "../../core";
import { BezierPopover } from "./BezierPopover";

const DEFAULT_HEIGHT = 220;
const MIN_HEIGHT = 120;
const FALLBACK_MAX_HEIGHT = 800;
const MAX_PLAY_RANGE_NAME_LENGTH = 30;

const TOOLBAR_CLEARANCE_PX = 10;
const DEFAULT_TRACKS_WIDTH = 190;
const MIN_TRACKS_WIDTH = 130;
const MAX_TRACKS_WIDTH = 360;
const CELL_WIDTH = 28;

type DragEditMode =
  | {
      kind: "cel-move" | "cel-reorder" | "cel-left" | "cel-right";
      trackId: string;
      celId: string;
      origData: TimelineData;
      origStart: number;
      origDuration: number;
      startClientX: number;
      moved: boolean;
      lastFrameDelta?: number;
    }
  | {
      kind: "cel-group-move" | "cel-group-reorder";
      celIds: Set<string>;
      minStart: number;
      origData: TimelineData;
      startClientX: number;
      moved: boolean;
      lastFrameDelta?: number;
    }
  | {
      kind: "cel-pair-roll";
      trackId: string;
      leftCelId: string;
      rightCelId: string;
      origData: TimelineData;
      startClientX: number;
      moved: boolean;
      lastFrameDelta?: number;
    }
  | {
      kind: "folder-span";
      rowIndex: number;
      origData: TimelineData;
      startClientX: number;
      moved: boolean;
      lastFrameDelta?: number;
    }
  | {
      kind: "key-move";
      channel: "T" | "O" | "L" | "H";
      trackId: string;
      keyIndex: number;
      origFrame: number;
      origData: TimelineData;
      startClientX: number;
      moved: boolean;
    };

/**
 * Timeline module (`mod-timeline`): bottom animation dock with frame cel editing
 * (push, reorder, left/right resize), linked clones, container folder spans,
 * collapsible nested tracks, ruler scrubbing, short-Space Play/Stop, and Comma/Period stepping.
 */
export class TimelineModule implements PrymaModule {
  readonly id = "mod-timeline";

  private hub!: PrymaHub;
  private rootEl!: HTMLElement;
  private fabBtn!: HTMLButtonElement;
  private resizerEl!: HTMLElement;
  private headerEl!: HTMLElement;
  private footerToolbarEl!: HTMLElement;
  private toggleBtn!: HTMLButtonElement;
  private toggleIconEl!: HTMLElement;
  private playBtn!: HTMLButtonElement;
  private prevFrameBtn!: HTMLButtonElement;
  private nextFrameBtn!: HTMLButtonElement;
  private revBtn!: HTMLButtonElement;
  private speedDecBtn!: HTMLButtonElement;
  private speedValBtn!: HTMLButtonElement;
  private speedIncBtn!: HTMLButtonElement;
  private frameReadoutEl!: HTMLElement;
  private addAnimBtn!: HTMLButtonElement;
  private lastOnionEmitKey = "";
  private fpsButtons = new Map<number, HTMLButtonElement>();
  private workspaceEl!: HTMLElement;
  private tracksColEl!: HTMLElement;
  private colResizerEl!: HTMLElement;
  private trackListEl!: HTMLElement;
  private rangeTabsBarEl!: HTMLElement;
  private rightColEl!: HTMLElement;
  private rulerScrollEl!: HTMLElement;
  private rulerInnerEl!: HTMLElement;
  private rangeTrackEl!: HTMLElement;
  private ticksRowEl!: HTMLElement;
  private gridScrollEl!: HTMLElement;
  private gridInnerEl!: HTMLElement;
  private lanesEl!: HTMLElement;
  private playheadCapEl!: HTMLElement;
  private playheadStemEl!: HTMLElement;
  private playheadEl!: HTMLElement;
  private rulerRangeHighlightEl!: HTMLElement;
  private rangeHighlightEl!: HTMLElement;
  private emptyHintEl!: HTMLElement;
  private rangeSelectBtn!: HTMLButtonElement;
  private rangeDropdownEl: HTMLElement | null = null;
  private rangeDropdownOutside: ((e: PointerEvent) => void) | null = null;
  private contextMenuEl: HTMLElement | null = null;
  private contextOutsideHandler: ((e: PointerEvent) => void) | null = null;
  private bezierPopover: BezierPopover | null = null;
  private expandedMoveTracks = new Set<string>();
  private expandedOpacityTracks = new Set<string>();
  private expandedLevelsTracks = new Set<string>();
  private expandedHsbTracks = new Set<string>();

  private collapsed = true;
  private dockHeight = DEFAULT_HEIGHT;
  private tracksWidth = DEFAULT_TRACKS_WIDTH;
  private rows: FlattenedTimelineRow[] = [];

  private isPlaying = false;
  private playReturnFrame = 0;
  private playTimerId: number | null = null;
  private playbackSpeed = 1;
  private isReversed = false;
  private isScrubbing = false;
  private isSpacePanHeld = false;
  private isTimelinePanning = false;
  private stopTimelinePanFn: (() => void) | null = null;
  private isTransforming = false;
  private isSyncingOrder = false;
  private isSyncingNames = false;
  private isSyncingSelection = false;
  private isSyncingMultiSelection = false;
  private suppressNextCelClick = false;
  private dragEdit: DragEditMode | null = null;
  private dragStartScrollLeft: number | null = null;
  private dragLastClientX = 0;
  private dragAutoScrollRaf = 0;
  private selectedCelIds = new Set<string>();
  private lastSelectedCelAnchor: { rowIndex: number; startFrame: number; celId?: string } | null = null;
  private preferredTrackId: string | null = null;

  private readonly unsubscribers: Array<() => void> = [];

  init(hub: PrymaHub): void {
    this.hub = hub;
    this.loadLayoutPrefs();
    this.mountUI();
    this.bindEvents();
    this.registerLayerExtensions();
    this.syncAndRender();
  }

  dispose(): void {
    this.stopTimelinePanFn?.();
    this.stopTimelinePanFn = null;
    this.isSpacePanHeld = false;
    this.rootEl?.classList.remove("is-pan-ready");
    this.unlockDragCursor();
    this.closeContextMenu();
    this.closeRangeDropdown();
    this.bezierPopover?.close();
    this.stopDragAutoScroll();
    this.stopPlayback(false);
    for (const unsub of this.unsubscribers) {
      unsub();
    }
    this.unsubscribers.length = 0;
    this.fabBtn.remove();
    this.rootEl.remove();
  }

  private loadLayoutPrefs(): void {
    try {
      const savedH = Number(localStorage.getItem(STORAGE_TIMELINE_HEIGHT_KEY));
      if (Number.isFinite(savedH) && savedH >= MIN_HEIGHT && savedH <= 4000) {
        this.dockHeight = Math.round(savedH);
      }
      const savedW = Number(localStorage.getItem(STORAGE_TIMELINE_TRACKS_WIDTH_KEY));
      if (
        Number.isFinite(savedW) &&
        savedW >= MIN_TRACKS_WIDTH &&
        savedW <= MAX_TRACKS_WIDTH
      ) {
        this.tracksWidth = Math.round(savedW);
      }
    } catch {
      // Ignore storage failures
    }
  }

  private setCollapsed(next: boolean): void {
    if (this.collapsed === next) return;
    this.collapsed = next;
    if (this.hub.doc.hasActiveDocument()) {
      const tl = this.getTimelineData();
      this.hub.doc.setTimelineData({ ...tl, panelOpen: !next }, false);
    }
    this.syncDockLayout();
  }

  private mountUI(): void {
    this.rootEl = document.createElement("div");
    this.rootEl.className = "pryma-timeline-shell";
    this.rootEl.style.setProperty("--tl-tracks-width", `${this.tracksWidth}px`);
    this.rootEl.style.setProperty("--tl-cell-width", `${CELL_WIDTH}px`);
    this.rootEl.addEventListener("contextmenu", (e) => {
      e.preventDefault();
    });

    this.resizerEl = document.createElement("div");
    this.resizerEl.className = "pryma-timeline-resizer";
    this.resizerEl.title = "Resize timeline height";

    this.headerEl = document.createElement("div");
    this.headerEl.className = "pryma-timeline-toolbar";

    this.toggleBtn = document.createElement("button");
    this.toggleBtn.type = "button";
    this.toggleBtn.className = "pryma-timeline-toggle";
    this.toggleBtn.title = "Expand / Collapse Timeline";
    this.toggleIconEl = document.createElement("span");
    this.toggleIconEl.className = "pryma-timeline-toggle-icon";
    const toggleLabel = document.createElement("span");
    toggleLabel.textContent = "Timeline";
    this.toggleBtn.append(this.toggleIconEl, toggleLabel);
    this.toggleBtn.addEventListener("click", () => {
      this.setCollapsed(!this.collapsed);
    });

    const controlsGroup = document.createElement("div");
    controlsGroup.className = "pryma-timeline-controls";
    controlsGroup.dataset.noOverlayScrollbar = "true";

    const speedGroup = document.createElement("div");
    speedGroup.className = "pryma-timeline-fps-group";

    this.speedDecBtn = document.createElement("button");
    this.speedDecBtn.type = "button";
    this.speedDecBtn.className = "pryma-btn-compact";
    this.speedDecBtn.textContent = "-";
    this.speedDecBtn.title = "Decrease Playback Speed";
    this.speedDecBtn.addEventListener("click", () => this.stepSpeed(-1));

    this.speedValBtn = document.createElement("button");
    this.speedValBtn.type = "button";
    this.speedValBtn.className = "pryma-btn-compact pryma-timeline-speed-val";
    this.speedValBtn.textContent = "1x";
    this.speedValBtn.title = "Playback Speed (click to reset to 1x)";
    this.speedValBtn.addEventListener("click", () => this.setSpeed(1));

    this.speedIncBtn = document.createElement("button");
    this.speedIncBtn.type = "button";
    this.speedIncBtn.className = "pryma-btn-compact";
    this.speedIncBtn.textContent = "+";
    this.speedIncBtn.title = "Increase Playback Speed";
    this.speedIncBtn.addEventListener("click", () => this.stepSpeed(1));

    speedGroup.append(this.speedDecBtn, this.speedValBtn, this.speedIncBtn);

    this.frameReadoutEl = document.createElement("span");
    this.frameReadoutEl.className = "pryma-timeline-frame-readout";
    this.frameReadoutEl.textContent = "F: 1 / 24";

    const rangeGroup = document.createElement("div");
    rangeGroup.className = "pryma-timeline-fps-group";

    this.rangeSelectBtn = document.createElement("button");
    this.rangeSelectBtn.type = "button";
    this.rangeSelectBtn.className = "pryma-btn-compact pryma-timeline-range-btn";
    this.rangeSelectBtn.textContent = "Range: None ▾";
    this.rangeSelectBtn.title = "Select or manage playback ranges";
    this.rangeSelectBtn.addEventListener("click", (e) => {
      e.stopPropagation();
      this.toggleRangeDropdown();
    });

    const addRangeBtn = document.createElement("button");
    addRangeBtn.type = "button";
    addRangeBtn.className = "pryma-btn-compact";
    addRangeBtn.textContent = "+ Range";
    addRangeBtn.title = "Create new play range at current frame";
    addRangeBtn.addEventListener("click", () => this.createRangeAtCurrentFrame());

    rangeGroup.append(this.rangeSelectBtn, addRangeBtn);

    const fpsGroup = document.createElement("div");
    fpsGroup.className = "pryma-timeline-fps-group";
    for (const fps of [10, 20, 12, 24]) {
      const btn = document.createElement("button");
      btn.type = "button";
      btn.className = "pryma-btn-compact";
      btn.textContent = String(fps);
      btn.title = `Set ${fps} FPS (rescale timing; Alt+Click for raw FPS)`;
      btn.addEventListener("click", (e) => this.handleFpsClick(fps, e.altKey));
      this.fpsButtons.set(fps, btn);
      fpsGroup.appendChild(btn);
    }

    const toolsGroup = document.createElement("div");
    toolsGroup.className = "pryma-timeline-fps-group";
    const addToolBtn = (
      label: string,
      title: string,
      onClick: () => void
    ): void => {
      const btn = document.createElement("button");
      btn.type = "button";
      btn.className = "pryma-btn-compact";
      btn.textContent = label;
      btn.title = title;
      btn.addEventListener("click", onClick);
      toolsGroup.appendChild(btn);
    };
    addToolBtn("1F", "Make One Frame", () => this.handleMakeOneFrame());
    addToolBtn("[|", "Trim Left to Playhead", () => this.handleTrimCel("left"));
    addToolBtn("|]", "Trim Right to Playhead", () => this.handleTrimCel("right"));
    addToolBtn("Dup-", "Duplicate Cel Before (-1)", () =>
      this.handleDuplicateCelStep(-1)
    );
    addToolBtn("Dup+", "Duplicate Cel After (+1)", () =>
      this.handleDuplicateCelStep(1)
    );
    addToolBtn("Stg↑", "Stagger Up", () => this.handleStagger("up"));
    addToolBtn("Stg↓", "Stagger Down", () => this.handleStagger("down"));

    this.addAnimBtn = document.createElement("button");
    this.addAnimBtn.type = "button";
    this.addAnimBtn.className = "pryma-btn-compact";
    this.addAnimBtn.textContent = "+ Anim";
    this.addAnimBtn.title = "Toggle animation on selected folder";
    this.addAnimBtn.addEventListener("click", () => this.handleToggleAnimActive());

    controlsGroup.append(
      speedGroup,
      this.frameReadoutEl,
      rangeGroup,
      fpsGroup,
      toolsGroup,
      this.addAnimBtn
    );
    this.headerEl.append(this.toggleBtn);

    this.footerToolbarEl = document.createElement("div");
    this.footerToolbarEl.className = "pryma-timeline-footer";
    this.footerToolbarEl.append(controlsGroup);

    // Workspace area: left tracks column + right static range tabs & scrollable ruler/grid
    this.workspaceEl = document.createElement("div");
    this.workspaceEl.className = "pryma-timeline-workspace";

    const leftCol = document.createElement("div");
    leftCol.className = "pryma-timeline-left-col";

    const tracksHeader = document.createElement("div");
    tracksHeader.className = "pryma-timeline-tracks-header";

    const jumpStartBtn = document.createElement("button");
    jumpStartBtn.type = "button";
    jumpStartBtn.className = "pryma-tl-transport-btn";
    jumpStartBtn.title = "Jump to Start (or Range Start)";
    setIcon(jumpStartBtn, "skipStart");
    jumpStartBtn.addEventListener("click", () => this.jumpToRangeEdge("start"));

    this.prevFrameBtn = document.createElement("button");
    this.prevFrameBtn.type = "button";
    this.prevFrameBtn.className = "pryma-tl-transport-btn";
    this.prevFrameBtn.title = "Previous Frame (,)";
    setIcon(this.prevFrameBtn, "chevronLeft");
    this.prevFrameBtn.addEventListener("click", () => this.stepFrame(-1));

    this.revBtn = document.createElement("button");
    this.revBtn.type = "button";
    this.revBtn.className = "pryma-tl-transport-btn is-primary";
    this.revBtn.title = "Play Reverse / Stop";
    this.revBtn.addEventListener("click", () => this.playInDirection(true));

    this.playBtn = document.createElement("button");
    this.playBtn.type = "button";
    this.playBtn.className = "pryma-tl-transport-btn is-primary";
    this.playBtn.title = "Play Forward / Stop (Space)";
    this.playBtn.addEventListener("click", () => this.playInDirection(false));

    this.nextFrameBtn = document.createElement("button");
    this.nextFrameBtn.type = "button";
    this.nextFrameBtn.className = "pryma-tl-transport-btn";
    this.nextFrameBtn.title = "Next Frame (.)";
    setIcon(this.nextFrameBtn, "chevronRight");
    this.nextFrameBtn.addEventListener("click", () => this.stepFrame(1));

    const jumpEndBtn = document.createElement("button");
    jumpEndBtn.type = "button";
    jumpEndBtn.className = "pryma-tl-transport-btn";
    jumpEndBtn.title = "Jump to End (or Range End)";
    setIcon(jumpEndBtn, "skipEnd");
    jumpEndBtn.addEventListener("click", () => this.jumpToRangeEdge("end"));

    tracksHeader.append(
      jumpStartBtn,
      this.prevFrameBtn,
      this.revBtn,
      this.playBtn,
      this.nextFrameBtn,
      jumpEndBtn
    );
    this.syncTransportButtons();

    this.tracksColEl = document.createElement("div");
    this.tracksColEl.className = "pryma-timeline-tracks-col";
    this.trackListEl = document.createElement("div");
    this.trackListEl.className = "pryma-timeline-track-list";
    this.tracksColEl.appendChild(this.trackListEl);

    leftCol.append(tracksHeader, this.tracksColEl);

    this.colResizerEl = document.createElement("div");
    this.colResizerEl.className = "pryma-timeline-col-resizer";
    this.colResizerEl.title = "Resize tracks column";

    const rightWrap = document.createElement("div");
    rightWrap.className = "pryma-timeline-right-wrap";

    this.rangeTabsBarEl = document.createElement("div");
    this.rangeTabsBarEl.className = "pryma-timeline-range-tabs";

    this.rightColEl = document.createElement("div");
    this.rightColEl.className = "pryma-timeline-right-col";

    this.rulerScrollEl = document.createElement("div");
    this.rulerScrollEl.className = "pryma-timeline-ruler-scroll";
    this.rulerInnerEl = document.createElement("div");
    this.rulerInnerEl.className = "pryma-timeline-ruler-inner";
    this.rangeTrackEl = document.createElement("div");
    this.rangeTrackEl.className = "pryma-timeline-ranges-bar";
    this.rangeTrackEl.title = "Drag to create play range; click a range to activate";
    this.ticksRowEl = document.createElement("div");
    this.ticksRowEl.className = "pryma-timeline-ticks-row";
    this.playheadStemEl = document.createElement("div");
    this.playheadStemEl.className = "pryma-timeline-playhead-stem";
    this.playheadCapEl = document.createElement("div");
    this.playheadCapEl.className = "pryma-timeline-playhead-cap";
    this.rulerRangeHighlightEl = document.createElement("div");
    this.rulerRangeHighlightEl.className = "pryma-timeline-range-highlight is-ruler";
    this.rulerRangeHighlightEl.style.display = "none";
    this.rulerInnerEl.append(
      this.rangeTrackEl,
      this.rulerRangeHighlightEl,
      this.ticksRowEl,
      this.playheadStemEl,
      this.playheadCapEl
    );
    this.rulerScrollEl.appendChild(this.rulerInnerEl);

    this.gridScrollEl = document.createElement("div");
    this.gridScrollEl.className = "pryma-timeline-grid-scroll";
    this.gridScrollEl.dataset.noOverlayScrollbar = "true";
    this.gridInnerEl = document.createElement("div");
    this.gridInnerEl.className = "pryma-timeline-grid-inner";

    this.lanesEl = document.createElement("div");
    this.lanesEl.className = "pryma-timeline-lanes";

    this.playheadEl = document.createElement("div");
    this.playheadEl.className = "pryma-timeline-playhead";

    this.rangeHighlightEl = document.createElement("div");
    this.rangeHighlightEl.className = "pryma-timeline-range-highlight";
    this.rangeHighlightEl.style.display = "none";

    this.emptyHintEl = document.createElement("div");
    this.emptyHintEl.className = "pryma-timeline-empty";
    this.emptyHintEl.textContent =
      "Select a folder and click + Anim (or right-click folder → Add to Timeline)";

    this.gridInnerEl.append(
      this.rangeHighlightEl,
      this.lanesEl,
      this.playheadEl,
      this.emptyHintEl
    );
    this.gridScrollEl.appendChild(this.gridInnerEl);
    this.rightColEl.append(this.rulerScrollEl, this.gridScrollEl);
    rightWrap.append(this.rangeTabsBarEl, this.rightColEl);

    this.workspaceEl.append(leftCol, this.colResizerEl, rightWrap);

    this.rootEl.append(
      this.resizerEl,
      this.headerEl,
      this.workspaceEl,
      this.footerToolbarEl
    );
    this.hub.ui.timeline.appendChild(this.rootEl);

    this.fabBtn = document.createElement("button");
    this.fabBtn.type = "button";
    this.fabBtn.className = "pryma-ruler-fab pryma-timeline-fab";
    setIcon(this.fabBtn, "timelineFab");
    this.fabBtn.title = "Toggle Timeline";
    this.fabBtn.setAttribute("aria-label", "Toggle Timeline");
    this.fabBtn.addEventListener("pointerdown", (e) => e.stopPropagation());
    this.fabBtn.addEventListener("click", (e) => {
      e.stopPropagation();
      this.setCollapsed(!this.collapsed);
    });
    this.hub.ui.viewport.appendChild(this.fabBtn);

    this.attachInteractions();
    this.syncDockLayout();
  }

  private attachInteractions(): void {
    this.resizerEl.addEventListener("pointerdown", (e) => {
      if (e.button !== 0 || this.collapsed) return;
      e.preventDefault();
      const startY = e.clientY;
      const startH = this.dockHeight;

      const onMove = (ev: PointerEvent) => {
        const maxH = this.getMaxDockHeight();
        const nextH = Math.max(
          MIN_HEIGHT,
          Math.min(maxH, Math.round(startH - (ev.clientY - startY)))
        );
        this.dockHeight = nextH;
        this.syncDockLayout();
      };
      const onUp = () => {
        window.removeEventListener("pointermove", onMove);
        window.removeEventListener("pointerup", onUp);
        try {
          localStorage.setItem(STORAGE_TIMELINE_HEIGHT_KEY, String(this.dockHeight));
        } catch {
          // Ignore
        }
      };
      window.addEventListener("pointermove", onMove);
      window.addEventListener("pointerup", onUp);
    });

    this.colResizerEl.addEventListener("pointerdown", (e) => {
      if (e.button !== 0) return;
      e.preventDefault();
      const startX = e.clientX;
      const startW = this.tracksWidth;
      const releaseCursor = lockEwResizeCursor();

      const onMove = (ev: PointerEvent) => {
        const nextW = Math.max(
          MIN_TRACKS_WIDTH,
          Math.min(MAX_TRACKS_WIDTH, Math.round(startW + (ev.clientX - startX)))
        );
        this.tracksWidth = nextW;
        this.rootEl.style.setProperty("--tl-tracks-width", `${nextW}px`);
      };
      const onUp = () => {
        releaseCursor();
        window.removeEventListener("pointermove", onMove);
        window.removeEventListener("pointerup", onUp);
        window.removeEventListener("pointercancel", onUp);
        try {
          localStorage.setItem(STORAGE_TIMELINE_TRACKS_WIDTH_KEY, String(this.tracksWidth));
        } catch {
          // Ignore
        }
      };
      window.addEventListener("pointermove", onMove);
      window.addEventListener("pointerup", onUp);
      window.addEventListener("pointercancel", onUp);
    });

    // Synchronize vertical scroll between tracks list and grid
    this.gridScrollEl.addEventListener("scroll", () => {
      this.tracksColEl.scrollTop = this.gridScrollEl.scrollTop;
    });
    this.tracksColEl.addEventListener("scroll", () => {
      this.gridScrollEl.scrollTop = this.tracksColEl.scrollTop;
    });

    // Ruler click/drag scrubbing
    const frameFromClientX = (clientX: number): number => {
      const rect = this.rulerInnerEl.getBoundingClientRect();
      const x = clientX - rect.left;
      const maxFrame = computeTimelineMaxFrame(this.getTimelineData()) - 1;
      return Math.max(0, Math.min(maxFrame, Math.floor(x / CELL_WIDTH)));
    };

    this.rulerScrollEl.addEventListener("pointerdown", (e) => {
      if (e.button !== 0 || !this.hub.doc.hasActiveDocument()) return;
      if (e.target instanceof Node && this.rangeTrackEl.contains(e.target)) return;
      e.preventDefault();
      this.isScrubbing = true;
      this.rulerScrollEl.setPointerCapture(e.pointerId);
      this.goToFrame(frameFromClientX(e.clientX), false);
    });

    // Drag on empty range track to create a new play range
    this.rangeTrackEl.addEventListener("pointerdown", (e) => {
      if (e.button !== 0 || !this.hub.doc.hasActiveDocument()) return;
      if (e.target !== this.rangeTrackEl) return;
      e.preventDefault();
      e.stopPropagation();

      const startClientX = e.clientX;
      const startF = frameFromClientX(e.clientX);
      let endF = startF;
      let dragged = false;
      const previewEl = document.createElement("div");
      previewEl.className = "pryma-timeline-range-preview";
      const updatePreview = () => {
        const minF = Math.min(startF, endF);
        const maxF = Math.max(startF, endF);
        previewEl.style.left = `${minF * CELL_WIDTH}px`;
        previewEl.style.width = `${(maxF - minF + 1) * CELL_WIDTH}px`;
        previewEl.textContent = `${maxF - minF + 1}f`;
      };
      updatePreview();
      this.rangeTrackEl.appendChild(previewEl);

      const onMove = (ev: PointerEvent) => {
        if (Math.abs(ev.clientX - startClientX) >= 4) {
          dragged = true;
        }
        endF = frameFromClientX(ev.clientX);
        updatePreview();
      };
      const onUp = () => {
        window.removeEventListener("pointermove", onMove);
        window.removeEventListener("pointerup", onUp);
        previewEl.remove();
        const minF = Math.min(startF, endF);
        const maxF = Math.max(startF, endF);
        if (dragged && maxF > minF) {
          this.addPlayRange(minF, maxF);
        }
      };
      window.addEventListener("pointermove", onMove);
      window.addEventListener("pointerup", onUp);
    });
    this.rulerScrollEl.addEventListener("pointermove", (e) => {
      if (this.isScrubbing) {
        this.goToFrame(frameFromClientX(e.clientX), false);
      } else if (e.shiftKey && this.hub.doc.hasActiveDocument()) {
        this.goToFrame(frameFromClientX(e.clientX), false);
      }
    });
    const endScrub = (e: PointerEvent) => {
      if (!this.isScrubbing) return;
      this.isScrubbing = false;
      if (this.rulerScrollEl.hasPointerCapture(e.pointerId)) {
        this.rulerScrollEl.releasePointerCapture(e.pointerId);
      }
    };
    this.rulerScrollEl.addEventListener("pointerup", endScrub);
    this.rulerScrollEl.addEventListener("pointercancel", endScrub);

    // Canvas-style 2D panning on the timeline via Middle Mouse drag or Space + Left drag
    const syncPanReadyClass = () => {
      this.rootEl.classList.toggle(
        "is-pan-ready",
        this.isSpacePanHeld && !this.collapsed && this.hub.doc.hasActiveDocument()
      );
    };
    const onPanKeyDown = (e: KeyboardEvent) => {
      if (e.code !== "Space" || e.ctrlKey || e.metaKey || e.altKey) return;
      if (isInputFocused(e.target)) return;
      if (!this.isSpacePanHeld) {
        this.isSpacePanHeld = true;
        syncPanReadyClass();
      }
    };
    const onPanKeyUp = (e: KeyboardEvent) => {
      if (e.code !== "Space") return;
      if (this.isSpacePanHeld) {
        this.isSpacePanHeld = false;
        syncPanReadyClass();
      }
    };
    const onPanWindowBlur = () => {
      this.isSpacePanHeld = false;
      syncPanReadyClass();
      this.stopTimelinePanFn?.();
    };
    window.addEventListener("keydown", onPanKeyDown);
    window.addEventListener("keyup", onPanKeyUp);
    window.addEventListener("blur", onPanWindowBlur);
    this.unsubscribers.push(() => {
      window.removeEventListener("keydown", onPanKeyDown);
      window.removeEventListener("keyup", onPanKeyUp);
      window.removeEventListener("blur", onPanWindowBlur);
    });

    this.rootEl.addEventListener(
      "auxclick",
      (e) => {
        if (e.button === 1) {
          e.preventDefault();
        }
      },
      true
    );

    this.rootEl.addEventListener(
      "pointerdown",
      (e) => {
        if (this.collapsed || !this.hub.doc.hasActiveDocument()) return;
        const isMiddle = e.button === 1;
        const isSpaceLeft = e.button === 0 && this.isSpacePanHeld;
        if (!isMiddle && !isSpaceLeft) return;
        if (isInputFocused(e.target) && !isMiddle) return;

        e.preventDefault();
        e.stopPropagation();

        if (isSpaceLeft) {
          this.hub.events.emit("space:pan-used", {});
        }

        const startX = e.clientX;
        const startY = e.clientY;
        const startScrollLeft = this.rightColEl.scrollLeft;
        const startScrollTop = this.gridScrollEl.scrollTop;
        this.isTimelinePanning = true;
        document.body.style?.setProperty?.("--tl-active-drag-cursor", "var(--cursor-grabbing)");
        document.body.classList?.add("pryma-tl-drag-cursor-lock");

        const onPanMove = (ev: PointerEvent) => {
          if (!this.isTimelinePanning) return;
          const dx = ev.clientX - startX;
          const dy = ev.clientY - startY;
          this.rightColEl.scrollLeft = Math.max(0, startScrollLeft - dx);
          const nextTop = Math.max(0, startScrollTop - dy);
          this.gridScrollEl.scrollTop = nextTop;
          this.tracksColEl.scrollTop = nextTop;
        };

        const stopPan = () => {
          if (!this.isTimelinePanning) return;
          this.isTimelinePanning = false;
          this.stopTimelinePanFn = null;
          window.removeEventListener("pointermove", onPanMove);
          window.removeEventListener("pointerup", stopPan);
          window.removeEventListener("pointercancel", stopPan);
          this.unlockDragCursor();
          syncPanReadyClass();
        };

        this.stopTimelinePanFn = stopPan;
        window.addEventListener("pointermove", onPanMove);
        window.addEventListener("pointerup", stopPan);
        window.addEventListener("pointercancel", stopPan);
      },
      true
    );

    // Wheel routing: tracks = vertical scroll, cells = horizontal scroll, ruler/rest = frame scrub
    this.rootEl.addEventListener(
      "wheel",
      (e) => {
        if (this.collapsed || !this.hub.doc.hasActiveDocument()) return;
        if (isInputFocused(e.target)) return;
        e.preventDefault();
        const target = e.target instanceof Node ? e.target : null;
        if (target && this.tracksColEl.contains(target)) {
          const dy = Math.abs(e.deltaY) >= Math.abs(e.deltaX) ? e.deltaY : e.deltaX;
          this.tracksColEl.scrollTop += dy;
          return;
        }
        if (target && this.gridScrollEl.contains(target)) {
          const dx = Math.abs(e.deltaX) > Math.abs(e.deltaY) ? e.deltaX : e.deltaY;
          this.rightColEl.scrollLeft += dx;
          return;
        }
        const delta = e.deltaY > 0 || e.deltaX > 0 ? 1 : -1;
        this.stepFrame(delta);
      },
      { passive: false }
    );

    this.lanesEl.addEventListener("pointerdown", (e) => {
      if (e.button !== 0) return;
      if (this.selectedCelIds.size > 0) {
        this.selectedCelIds.clear();
        this.lastSelectedCelAnchor = null;
        this.emitSelectedCelsToLayers();
        this.syncAndRender();
      }
    });

    // Global cel/folder-span drag handling
    window.addEventListener("pointermove", (e) => this.handleDragMove(e));
    window.addEventListener("pointerup", () => this.handleDragEnd());
    window.addEventListener("pointercancel", () => this.handleDragCancel());
  }

  private registerLayerExtensions(): void {
    const unsubBadge = this.hub.registerLayerBadgeContributor((node) => {
      if (node.kind === "folder") {
        if (node.isAnimated) {
          const animBadge = document.createElement("span");
          animBadge.className = "pryma-layer-anim-badge";
          setIcon(animBadge, "timelineFab");
          animBadge.title = "Animated folder in Timeline";
          return animBadge;
        }
        return null;
      }

      if (node.timelineRole === "track") {
        const badge = document.createElement("span");
        badge.className = "pryma-layer-role-badge is-track";
        badge.textContent = "TRK";
        badge.title = "Independent timeline track";
        return badge;
      }
      return null;
    });

    const unsubMenu = this.hub.registerLayerContextMenuContributor((node) => {
      if (node.kind === "folder") {
        const isAdded = Boolean(node.isAnimated);
        const isIgnored = !node.isAnimated;
        return {
          id: "timeline",
          label: "Timeline",
          items: [
            {
              label: "Add to Timeline",
              checked: isAdded,
              onClick: () => {
                this.executeFolderTimelineToggle(
                  node.id,
                  true,
                  "cel",
                  "Add Folder to Timeline"
                );
              },
            },
            {
              label: "Ignore in Timeline",
              checked: isIgnored,
              disabled: this.hasAnimatedDescendant(node),
              onClick: () => {
                this.executeFolderTimelineToggle(
                  node.id,
                  false,
                  undefined,
                  "Ignore Folder in Timeline"
                );
              },
            },
          ],
        };
      }

      const inAnimFolder = this.isInsideAnimatedFolder(node);
      const isTrack = node.timelineRole === "track";
      const curRole: TimelineLayerRole | undefined = node.timelineRole;
      const effectiveRole: "cel" | "track" | "ignore" = isTrack
        ? "track"
        : !inAnimFolder || curRole === "ignore"
          ? "ignore"
          : "cel";

      const setLayerRole = (nextRole: "cel" | "track" | "ignore") => {
        if (effectiveRole === nextRole) return;
        const targetRole: TimelineLayerRole | undefined =
          nextRole === "ignore" ? undefined : nextRole;

        const parentFolder = node.parentId
          ? this.hub.doc.findNode(node.parentId)
          : null;
        const shouldMoveToBottom =
          nextRole === "track" &&
          parentFolder &&
          parentFolder.kind === "folder" &&
          Boolean(parentFolder.isAnimated);

        const topAnim =
          nextRole === "ignore" ? this.findTopAnimatedAncestor(node) : null;

        const prevParentId = node.parentId;
        const prevSiblings = prevParentId
          ? (() => {
              const p = this.hub.doc.findNode(prevParentId);
              return p && p.kind === "folder" ? p.children : [];
            })()
          : this.hub.doc.getState().nodes;
        const prevIndex = prevSiblings.findIndex((c) => c.id === node.id);

        const beforeTl = cloneTimelineData(this.getTimelineData());
        const beforeMeta = this.captureAllNodeMeta();

        const cmd: Command = {
          id: crypto.randomUUID(),
          label:
            nextRole === "ignore" ? "Ignore Layer in Timeline" : "Set Timeline Role",
          execute: () => {
            if (topAnim) {
              this.hub.doc.moveNode(
                node.id,
                topAnim.parentId,
                topAnim.indexInParent
              );
            } else if (shouldMoveToBottom && parentFolder && prevIndex > 0) {
              this.hub.doc.moveNode(node.id, parentFolder.id, 0);
            }
            this.hub.doc.updateNodeProps(node.id, { timelineRole: targetRole });
          },
          undo: () => {
            if (topAnim && prevIndex >= 0) {
              this.hub.doc.moveNode(node.id, prevParentId, prevIndex);
            } else if (shouldMoveToBottom && parentFolder && prevIndex > 0) {
              this.hub.doc.moveNode(node.id, parentFolder.id, prevIndex + 1);
            }
            this.restoreAllNodeMeta(beforeMeta);
            this.hub.doc.setTimelineData(cloneTimelineData(beforeTl), false);
            this.hub.doc.updateNodeProps(node.id, { timelineRole: curRole });
          },
        };
        this.hub.history.execute(cmd);
      };

      return {
        id: "timeline",
        label: "Timeline",
        items: [
          {
            label: "Cel (Frame)",
            checked: inAnimFolder && effectiveRole === "cel",
            disabled: !inAnimFolder,
            onClick: () => {
              if (!inAnimFolder) return;
              setLayerRole("cel");
            },
          },
          {
            label: "Independent Track",
            checked: effectiveRole === "track",
            onClick: () => setLayerRole("track"),
          },
          {
            label: "Ignore in Timeline",
            checked: effectiveRole === "ignore",
            onClick: () => setLayerRole("ignore"),
          },
        ],
      };
    });

    this.unsubscribers.push(unsubBadge, unsubMenu);
  }

  private bindEvents(): void {
    const syncAndRefresh = () => this.syncAndRender();
    this.unsubscribers.push(
      this.hub.events.on("document:created", () => {
        this.selectedCelIds.clear();
        this.lastSelectedCelAnchor = null;
        this.stopPlayback(false);
        this.collapsed = !Boolean(this.getTimelineData().panelOpen);
        this.syncDockLayout();
        this.syncAndRender();
      }),
      this.hub.events.on("tabs:changed", () => {
        this.bezierPopover?.close();
        if (!this.hub.doc.hasActiveDocument()) return;
        this.collapsed = !Boolean(this.getTimelineData().panelOpen);
        this.syncDockLayout();
      }),
      this.hub.events.on("layer:added", syncAndRefresh),
      this.hub.events.on("layer:removed", syncAndRefresh),
      this.hub.events.on("layer:updated", () => {
        if (this.isSyncingNames) return;
        this.syncAndRender();
      }),
      this.hub.events.on("layer:reordered", ({ parentId, timelineAlreadySynced }) =>
        this.handleLayerReordered(parentId, timelineAlreadySynced)
      ),
      this.hub.events.on("layer:selected", ({ nodeId, fromTimelineScrub }) => {
        if (!fromTimelineScrub && nodeId) {
          const tl = this.getTimelineData();
          const owner = tl.tracks.find(
            (t) => t.nodeId === nodeId || t.cels.some((c) => c.layerId === nodeId)
          );
          if (owner) {
            this.preferredTrackId = owner.id;
          }
        }
        const isManual = !fromTimelineScrub && !this.isSyncingSelection && !this.isPlaying && Boolean(nodeId);
        if (isManual && nodeId) {
          this.expandAncestorTracks(nodeId);
          this.jumpToClosestFrameForLayer(nodeId);
        }
        this.renderTracksAndGrid();
        if (isManual && nodeId) {
          this.scrollNodeIntoView(nodeId);
        }
      }),
      this.hub.events.on("timeline:changed", () => this.syncAndRender()),
      this.hub.events.on("timeline:frame-changed", () => {
        if (this.isPlaying) {
          this.renderPlayheadOnly();
        } else {
          this.render();
        }
      }),
      this.hub.events.on("timeline:toggle-play", () => this.togglePlayback()),
      this.hub.events.on("timeline:add-cel-to-folder", ({ folderId }) => {
        this.addNewCelToAnimatedFolder(folderId);
      }),
      this.hub.events.on("timeline:clone-layer", ({ layerId }) => {
        const tl = this.getTimelineData();
        for (const track of tl.tracks) {
          const cel = track.cels.find((c) => c.layerId === layerId && !c.isClone)
            ?? track.cels.find((c) => c.layerId === layerId);
          if (cel) {
            this.cloneCel(track.id, cel);
            return;
          }
        }
      }),
      this.hub.events.on("transform:state", ({ active }) => {
        this.isTransforming = active;
      }),
      this.hub.events.on("settings:color-scheme-changed", () => {
        this.syncAndRender();
      }),
      this.hub.events.on("layers:selection-changed", ({ nodeIds, cloneCelIds }) => {
        if (this.isSyncingMultiSelection) return;
        this.isSyncingMultiSelection = true;
        try {
          let scrollTargetNodeId: string | null = null;
          let scrollTargetCelId: string | undefined;
          if (!this.isPlaying) {
            if (nodeIds.length === 1 && cloneCelIds.length === 0) {
              scrollTargetNodeId = nodeIds[0];
              this.expandAncestorTracks(nodeIds[0]);
            } else if (nodeIds.length === 0 && cloneCelIds.length === 1) {
              scrollTargetCelId = cloneCelIds[0];
              const tlNow = this.getTimelineData();
              for (const track of tlNow.tracks) {
                const targetCel = track.cels.find((c) => c.id === scrollTargetCelId);
                if (targetCel) {
                  scrollTargetNodeId = targetCel.layerId;
                  this.expandAncestorTracks(track.nodeId);
                  break;
                }
              }
            }
          }
          const nodeSet = new Set(nodeIds);
          const cloneSet = new Set(cloneCelIds);
          const tl = this.getTimelineData();
          this.selectedCelIds.clear();
          let firstAnchor: { rowIndex: number; startFrame: number; celId?: string } | null = null;
          for (let rIdx = 0; rIdx < this.rows.length; rIdx++) {
            const r = this.rows[rIdx];
            if (r.hiddenInUi || r.isContainer) continue;
            for (const cel of r.track.cels) {
              if (
                (!cel.isClone && nodeSet.has(cel.layerId)) ||
                (cel.isClone && cloneSet.has(cel.id))
              ) {
                this.selectedCelIds.add(cel.id);
                if (!firstAnchor) {
                  firstAnchor = { rowIndex: rIdx, startFrame: cel.startFrame, celId: cel.id };
                }
              }
            }
          }
          if (this.selectedCelIds.size === 0) {
            for (const track of tl.tracks) {
              for (const cel of track.cels) {
                if (
                  (!cel.isClone && nodeSet.has(cel.layerId)) ||
                  (cel.isClone && cloneSet.has(cel.id))
                ) {
                  this.selectedCelIds.add(cel.id);
                }
              }
            }
          }
          this.lastSelectedCelAnchor = firstAnchor;
          if (nodeIds.length === 0 && cloneCelIds.length === 1 && !this.isPlaying) {
            const targetCid = cloneCelIds[0];
            for (const track of tl.tracks) {
              const targetCel = track.cels.find((c) => c.id === targetCid);
              if (targetCel) {
                const curF = tl.currentFrame;
                if (
                  curF < targetCel.startFrame ||
                  curF >= targetCel.startFrame + Math.max(1, targetCel.duration)
                ) {
                  this.goToFrame(targetCel.startFrame, false);
                }
                break;
              }
            }
          }
          this.renderTracksAndGrid();
          if (scrollTargetNodeId) {
            this.scrollNodeIntoView(scrollTargetNodeId, scrollTargetCelId);
          }
        } finally {
          this.isSyncingMultiSelection = false;
        }
      })
    );

    const onKeyDown = (e: KeyboardEvent) => {
      if (!this.hub.doc.hasActiveDocument() || this.isTransforming) return;
      if (isInputFocused(e.target)) return;

      if (this.hub.hotkeys.matches(e, "timeline.prev-frame")) {
        e.preventDefault();
        this.stepFrame(-1);
      } else if (this.hub.hotkeys.matches(e, "timeline.next-frame")) {
        e.preventDefault();
        this.stepFrame(1);
      }
    };

    window.addEventListener("keydown", onKeyDown);
    if (typeof window !== "undefined" && "__TAURI_INTERNALS__" in window) {
      let unlisten: (() => void) | null = null;
      void listen<string>("menu-action", (event) => {
        if (!this.bezierPopover) return;
        if (event.payload === "edit-undo" || event.payload === "edit-redo") {
          this.bezierPopover.handleMenuUndoRedo(event.payload);
        }
      }).then((fn) => {
        unlisten = fn;
      });
      this.unsubscribers.push(() => {
        if (unlisten) unlisten();
      });
    }
    this.unsubscribers.push(() => {
      window.removeEventListener("keydown", onKeyDown);
    });
  }

  private handleLayerReordered(
    parentId: string | null,
    timelineAlreadySynced?: boolean
  ): void {
    if (this.isSyncingOrder) return;
    this.syncAndRender();
    if (timelineAlreadySynced) return;
    if (!parentId || !this.hub.doc.hasActiveDocument()) return;
    const folder = this.hub.doc.findNode(parentId);
    if (!folder || folder.kind !== "folder" || !folder.isAnimated) return;

    const reordered = reorderTrackCelsToMatchFolder(
      this.getTimelineData(),
      folder
    );
    if (!reordered) return;

    this.hub.doc.setTimelineData(reordered, false);
    this.syncAndRender();
    this.hub.events.emit("timeline:frame-changed", {
      frame: reordered.currentFrame,
    });
  }

  private stopDragAutoScroll(): void {
    if (this.dragAutoScrollRaf !== 0) {
      window.cancelAnimationFrame(this.dragAutoScrollRaf);
      this.dragAutoScrollRaf = 0;
    }
  }

  private updateDragAutoScroll(): void {
    if (!this.dragEdit) {
      this.stopDragAutoScroll();
      return;
    }
    const rect = this.rightColEl.getBoundingClientRect();
    const edge = CELL_WIDTH;
    const nearRight = this.dragLastClientX > rect.right - edge;
    const nearLeft = this.dragLastClientX < rect.left + edge;
    if (!nearRight && !nearLeft) {
      this.stopDragAutoScroll();
      return;
    }
    if (this.dragAutoScrollRaf !== 0) return;

    const tick = () => {
      if (!this.dragEdit) {
        this.dragAutoScrollRaf = 0;
        return;
      }
      const r = this.rightColEl.getBoundingClientRect();
      let step = 0;
      if (this.dragLastClientX > r.right - edge) {
        const depth = Math.min(edge * 2, this.dragLastClientX - (r.right - edge));
        step = Math.max(3, Math.round((depth / edge) * 8));
      } else if (this.dragLastClientX < r.left + edge) {
        const depth = Math.min(edge * 2, r.left + edge - this.dragLastClientX);
        step = -Math.max(3, Math.round((depth / edge) * 8));
      }
      if (step === 0) {
        this.dragAutoScrollRaf = 0;
        return;
      }
      const prev = this.rightColEl.scrollLeft;
      this.rightColEl.scrollLeft = Math.max(0, prev + step);
      if (this.rightColEl.scrollLeft !== prev) {
        this.applyDragFrameDelta(this.dragLastClientX);
      }
      this.dragAutoScrollRaf = window.requestAnimationFrame(tick);
    };
    this.dragAutoScrollRaf = window.requestAnimationFrame(tick);
  }

  private beginDragEdit(next: DragEditMode): void {
    this.dragEdit = next;
    const cursorVar =
      next.kind === "cel-left"
        ? "var(--cursor-tl-left)"
        : next.kind === "cel-right"
          ? "var(--cursor-tl-right)"
          : next.kind === "cel-pair-roll"
            ? "var(--cursor-tl-pair)"
            : next.kind === "cel-reorder" || next.kind === "cel-group-reorder"
              ? "var(--cursor-tl-reorder)"
              : "var(--cursor-grabbing)";
    document.body.style?.setProperty?.("--tl-active-drag-cursor", cursorVar);
    document.body.classList?.add("pryma-tl-drag-cursor-lock");
  }

  private unlockDragCursor(): void {
    document.body.classList?.remove("pryma-tl-drag-cursor-lock");
    document.body.style?.removeProperty?.("--tl-active-drag-cursor");
  }

  private handleDragMove(e: PointerEvent): void {
    if (!this.dragEdit) return;
    if (typeof e.buttons === "number" && (e.buttons & 1) === 0) {
      this.handleDragEnd();
      return;
    }
    if (this.dragStartScrollLeft === null) {
      this.dragStartScrollLeft = this.rightColEl.scrollLeft;
    }
    this.dragLastClientX = e.clientX;
    this.updateDragAutoScroll();
    this.applyDragFrameDelta(e.clientX);
  }

  private applyDragFrameDelta(clientX: number): void {
    if (!this.dragEdit) return;
    const scrollDelta =
      this.rightColEl.scrollLeft -
      (this.dragStartScrollLeft ?? this.rightColEl.scrollLeft);
    const dxPx = clientX - this.dragEdit.startClientX + scrollDelta;
    const frameDelta = Math.round(dxPx / CELL_WIDTH);
    const prevDelta =
      "lastFrameDelta" in this.dragEdit ? (this.dragEdit.lastFrameDelta ?? 0) : 0;
    if (frameDelta === prevDelta) {
      return;
    }
    if ("lastFrameDelta" in this.dragEdit || this.dragEdit.kind !== "key-move") {
      (this.dragEdit as { lastFrameDelta?: number }).lastFrameDelta = frameDelta;
    }
    if (frameDelta !== 0) {
      this.dragEdit.moved = true;
    }

    const drag = this.dragEdit;
    if (drag.kind === "cel-group-move" || drag.kind === "cel-group-reorder") {
      const { celIds, minStart, origData, kind } = drag;
      const delta = Math.max(-minStart, frameDelta);
      const next = cloneTimelineData(origData);
      for (const t of next.tracks) {
        if (t.cels.some((c) => celIds.has(c.id))) {
          t.cels =
            kind === "cel-group-reorder"
              ? reorderSelectedCelsGroup(t.cels, celIds, delta)
              : pushSelectedCelsGroup(t.cels, celIds, delta);
        }
      }
      next.totalFrames = computeTimelineMaxFrame(next);
      this.hub.doc.setTimelineData(next, false);
      this.syncActiveLayerAtFrame(next.currentFrame);
      this.syncAndRender();
      return;
    }

    if (drag.kind === "cel-pair-roll") {
      const next = cloneTimelineData(drag.origData);
      const track = next.tracks.find((t) => t.id === drag.trackId);
      if (!track) return;
      track.cels = rollAdjacentCels(
        track.cels,
        drag.leftCelId,
        drag.rightCelId,
        frameDelta
      );
      next.totalFrames = computeTimelineMaxFrame(next);
      this.hub.doc.setTimelineData(next, false);
      this.syncActiveLayerAtFrame(next.currentFrame);
      this.syncAndRender();
      return;
    }

    if (drag.kind === "folder-span") {
      const shifted = shiftClipSubtree(
        drag.origData,
        this.rows,
        drag.rowIndex,
        frameDelta
      );
      this.hub.doc.setTimelineData(shifted, false);
      this.syncActiveLayerAtFrame(shifted.currentFrame);
      this.syncAndRender();
      return;
    }

    if (drag.kind === "key-move") {
      const { channel, trackId, keyIndex, origFrame, origData } = drag;
      const next = cloneTimelineData(origData);
      const track = next.tracks.find((t) => t.id === trackId);
      if (!track) return;
      const targetFrame = Math.max(0, origFrame + frameDelta);
      if (channel === "T" && track.keyframes[keyIndex]) {
        track.keyframes[keyIndex].frame = targetFrame;
      } else if (channel === "O" && track.opacityKeyframes[keyIndex]) {
        track.opacityKeyframes[keyIndex].frame = targetFrame;
      } else if (channel === "L" && track.levelsKeyframes?.[keyIndex]) {
        track.levelsKeyframes[keyIndex].frame = targetFrame;
      } else if (channel === "H" && track.hsbKeyframes?.[keyIndex]) {
        track.hsbKeyframes[keyIndex].frame = targetFrame;
      }
      next.totalFrames = computeTimelineMaxFrame(next);
      this.hub.doc.setTimelineData(next, false);
      this.hub.events.emit("timeline:frame-changed", { frame: next.currentFrame });
      this.syncAndRender();
      return;
    }

    if (
      drag.kind !== "cel-move" &&
      drag.kind !== "cel-reorder" &&
      drag.kind !== "cel-left" &&
      drag.kind !== "cel-right"
    ) {
      return;
    }

    const { trackId, celId, origData, origStart, origDuration, kind } = drag;
    const next = cloneTimelineData(origData);
    const track = next.tracks.find((t) => t.id === trackId);
    if (!track) return;

    if (kind === "cel-move") {
      track.cels = pushCelWithTail(track.cels, celId, origStart + frameDelta);
    } else if (kind === "cel-reorder") {
      track.cels = reorderCel(track.cels, celId, origStart + frameDelta);
    } else if (kind === "cel-right") {
      const node = this.hub.doc.findNode(track.nodeId);
      let maxDur: number | undefined;
      if (isSmartObjectLayer(node) && node.smart.mode === "animated") {
        const src = this.hub.doc.getSmartSource(node.smart.sourceId);
        if (src) {
          maxDur = resolveSmartObjectFrameBounds(src, node.smart, next.fps).maxParentDuration;
        }
      }
      track.cels = resizeCelRight(track.cels, celId, origDuration + frameDelta, maxDur);
    } else if (kind === "cel-left") {
      const node = this.hub.doc.findNode(track.nodeId);
      const isAnimSmart =
        isSmartObjectLayer(node) && node.smart.mode === "animated";
      track.cels = resizeCelLeft(track.cels, celId, origStart + frameDelta, isAnimSmart);
    }

    next.totalFrames = computeTimelineMaxFrame(next);
    this.hub.doc.setTimelineData(next, false);
    this.syncActiveLayerAtFrame(next.currentFrame);
    this.syncAndRender();
  }

  private handleDragEnd(): void {
    this.stopDragAutoScroll();
    this.dragStartScrollLeft = null;
    this.unlockDragCursor();
    if (!this.dragEdit) return;
    const drag = this.dragEdit;
    this.dragEdit = null;

    if (drag.moved) {
      this.suppressNextCelClick = true;
      queueMicrotask(() => {
        this.suppressNextCelClick = false;
      });
      const afterData = cloneTimelineData(this.getTimelineData());
      if (drag.kind === "key-move") {
        // Deduplicate any keyframe at the same frame if dropped onto another
        const track = afterData.tracks.find((t) => t.id === drag.trackId);
        if (track) {
          if (drag.channel === "T") {
            const movedKey = track.keyframes[drag.keyIndex];
            if (movedKey) {
              track.keyframes = track.keyframes.filter(
                (k, idx) => idx === drag.keyIndex || k.frame !== movedKey.frame
              );
              track.keyframes.sort((a, b) => a.frame - b.frame);
            }
          } else if (drag.channel === "O") {
            const movedKey = track.opacityKeyframes[drag.keyIndex];
            if (movedKey) {
              track.opacityKeyframes = track.opacityKeyframes.filter(
                (k, idx) => idx === drag.keyIndex || k.frame !== movedKey.frame
              );
              track.opacityKeyframes.sort((a, b) => a.frame - b.frame);
            }
            const node = this.hub.doc.findNode(track.nodeId);
            const evOp = evaluateOpacityAtFrame(
              track.opacityKeyframes,
              afterData.currentFrame
            );
            if (node && evOp !== null) {
              node.opacity = Math.max(0, Math.min(100, Math.round(evOp)));
            }
          } else if (drag.channel === "L" && track.levelsKeyframes) {
            const movedKey = track.levelsKeyframes[drag.keyIndex];
            if (movedKey) {
              track.levelsKeyframes = track.levelsKeyframes.filter(
                (k, idx) => idx === drag.keyIndex || k.frame !== movedKey.frame
              );
              track.levelsKeyframes.sort((a, b) => a.frame - b.frame);
            }
          } else if (drag.channel === "H" && track.hsbKeyframes) {
            const movedKey = track.hsbKeyframes[drag.keyIndex];
            if (movedKey) {
              track.hsbKeyframes = track.hsbKeyframes.filter(
                (k, idx) => idx === drag.keyIndex || k.frame !== movedKey.frame
              );
              track.hsbKeyframes.sort((a, b) => a.frame - b.frame);
            }
          }
          this.hub.doc.setTimelineData(afterData, false);
        }
      }

      // Skip history entry when tracks/cels/keyframes did not actually change
      if (
        JSON.stringify(drag.origData.tracks) ===
        JSON.stringify(afterData.tracks)
      ) {
        this.hub.doc.setTimelineData(cloneTimelineData(drag.origData), false);
        this.syncAndRender();
        return;
      }

      const label =
        drag.kind === "folder-span"
          ? "Timeline: Move Clip"
          : drag.kind === "cel-group-move"
            ? "Timeline: Move Cels"
          : drag.kind === "cel-group-reorder"
            ? "Timeline: Reorder Cels"
          : drag.kind === "cel-pair-roll"
            ? "Timeline: Adjust Cel Boundary"
          : drag.kind === "key-move"
            ? `Timeline: Move ${drag.channel === "T" ? "M" : drag.channel === "O" ? "O" : drag.channel === "L" ? "L" : "H"} Keyframe`
            : drag.kind === "cel-reorder"
              ? "Timeline: Reorder Cel"
              : drag.kind === "cel-left" || drag.kind === "cel-right"
                ? "Timeline: Resize Cel"
                : "Timeline: Move Cel";

      const targetTracks: TimelineTrack[] =
        drag.kind === "cel-move" || drag.kind === "cel-reorder"
          ? afterData.tracks.filter((t) => t.id === drag.trackId)
          : drag.kind === "cel-group-move" || drag.kind === "cel-group-reorder"
            ? afterData.tracks.filter((t) =>
                t.cels.some((c) => drag.celIds.has(c.id))
              )
            : [];
      const folderOrderDiffs = targetTracks
        .map((t) => this.computeFolderOrderFromTrack(t))
        .filter((d): d is NonNullable<typeof d> => d !== null);

      if (folderOrderDiffs.length > 0) {
        for (const d of folderOrderDiffs) {
          this.applyFolderChildrenOrder(d.folderId, d.afterChildren);
        }

        const beforeSnap = cloneTimelineData(drag.origData);
        const afterSnap = cloneTimelineData(afterData);
        const cmd: Command = {
          id: crypto.randomUUID(),
          label,
          execute: () => {
            for (const d of folderOrderDiffs) {
              this.applyFolderChildrenOrder(d.folderId, d.afterChildren);
            }
            this.hub.doc.setTimelineData(cloneTimelineData(afterSnap));
            this.applyFrameToDocument(afterSnap.currentFrame);
          },
          undo: () => {
            for (const d of folderOrderDiffs) {
              this.applyFolderChildrenOrder(d.folderId, d.beforeChildren);
            }
            this.hub.doc.setTimelineData(cloneTimelineData(beforeSnap));
            this.applyFrameToDocument(beforeSnap.currentFrame);
          },
        };
        this.hub.history.pushExecuted(cmd);
      } else {
        this.pushTimelineCommand(label, drag.origData, afterData);
      }

      this.applyFrameToDocument(afterData.currentFrame);
      this.hub.events.emit("timeline:changed", {});
      this.hub.events.emit("timeline:frame-changed", { frame: afterData.currentFrame });
    }
  }

  private computeFolderOrderFromTrack(track: TimelineTrack): {
    folderId: string;
    beforeChildren: DocumentNode[];
    afterChildren: DocumentNode[];
  } | null {
    const folder = this.hub.doc.findNode(track.nodeId);
    if (!folder || folder.kind !== "folder" || !folder.isAnimated) return null;

    const celSlotIndices: number[] = [];
    const celById = new Map<string, LayerNode>();
    for (let i = folder.children.length - 1; i >= 0; i--) {
      const ch = folder.children[i];
      if (ch.kind === "layer" && (ch.timelineRole ?? "cel") === "cel") {
        celSlotIndices.push(i);
        celById.set(ch.id, ch);
      }
    }

    const orderedOrig = track.cels
      .filter((c) => !c.isClone && celById.has(c.layerId))
      .sort((a, b) => a.startFrame - b.startFrame);

    if (celSlotIndices.length !== orderedOrig.length || orderedOrig.length <= 1) {
      return null;
    }

    const afterChildren = [...folder.children];
    let changed = false;
    for (let k = 0; k < celSlotIndices.length; k++) {
      const slotIdx = celSlotIndices[k];
      const targetLayer = celById.get(orderedOrig[k].layerId);
      if (!targetLayer) return null;
      if (afterChildren[slotIdx].id !== targetLayer.id) {
        changed = true;
      }
      afterChildren[slotIdx] = targetLayer;
    }
    if (!changed) return null;

    return {
      folderId: folder.id,
      beforeChildren: [...folder.children],
      afterChildren,
    };
  }

  private applyFolderChildrenOrder(
    folderId: string,
    children: DocumentNode[]
  ): void {
    const folder = this.hub.doc.findNode(folderId);
    if (!folder || folder.kind !== "folder") return;
    folder.children = [...children];
    this.isSyncingOrder = true;
    try {
      this.hub.events.emit("layer:reordered", {
        nodeId: folder.id,
        parentId: folder.parentId,
        index: 0,
      });
      this.hub.events.emit("document:dirty", {});
    } finally {
      this.isSyncingOrder = false;
    }
  }

  private handleDragCancel(): void {
    this.stopDragAutoScroll();
    this.dragStartScrollLeft = null;
    this.unlockDragCursor();
    if (!this.dragEdit) return;
    const orig = this.dragEdit.origData;
    this.dragEdit = null;
    this.hub.doc.setTimelineData(orig, false);
    this.syncAndRender();
  }

  private pushTimelineCommand(
    label: string,
    before: TimelineData,
    after: TimelineData
  ): void {
    const beforeSnap = cloneTimelineData(before);
    const afterSnap = cloneTimelineData(after);
    const cmd: Command = {
      id: crypto.randomUUID(),
      label,
      execute: () => {
        this.hub.doc.setTimelineData(cloneTimelineData(afterSnap));
        this.applyFrameToDocument(afterSnap.currentFrame);
      },
      undo: () => {
        this.hub.doc.setTimelineData(cloneTimelineData(beforeSnap));
        this.applyFrameToDocument(beforeSnap.currentFrame);
      },
    };
    this.hub.history.pushExecuted(cmd);
  }

  private captureAllNodeMeta(): Map<
    string,
    {
      timelineRole: TimelineLayerRole | undefined;
      isAnimated: boolean | undefined;
      name: string;
    }
  > {
    const map = new Map<
      string,
      {
        timelineRole: TimelineLayerRole | undefined;
        isAnimated: boolean | undefined;
        name: string;
      }
    >();
    if (!this.hub.doc.hasActiveDocument()) return map;
    const walk = (nodes: DocumentNode[]) => {
      for (const n of nodes) {
        map.set(n.id, {
          timelineRole: n.timelineRole,
          isAnimated: n.isAnimated,
          name: n.name,
        });
        if (n.kind === "folder") walk(n.children);
      }
    };
    walk(this.hub.doc.getState().nodes);
    return map;
  }

  private restoreAllNodeMeta(
    meta: Map<
      string,
      {
        timelineRole: TimelineLayerRole | undefined;
        isAnimated: boolean | undefined;
        name: string;
      }
    >
  ): void {
    if (!this.hub.doc.hasActiveDocument()) return;
    const changedIds: string[] = [];
    const walk = (nodes: DocumentNode[]) => {
      for (const n of nodes) {
        const prev = meta.get(n.id);
        if (prev) {
          n.timelineRole = prev.timelineRole;
          n.isAnimated = prev.isAnimated;
          if (n.name !== prev.name) {
            n.name = prev.name;
            changedIds.push(n.id);
          }
        }
        if (n.kind === "folder") walk(n.children);
      }
    };
    walk(this.hub.doc.getState().nodes);
    if (changedIds.length > 0) {
      this.isSyncingNames = true;
      try {
        for (const id of changedIds) {
          this.hub.events.emit("layer:updated", { nodeId: id });
        }
      } finally {
        this.isSyncingNames = false;
      }
    }
  }

  private hasAnimatedDescendant(folder: FolderNode): boolean {
    for (const ch of folder.children) {
      if (ch.kind === "folder") {
        if (ch.isAnimated || this.hasAnimatedDescendant(ch)) return true;
      } else if (ch.timelineRole === "track") {
        return true;
      }
    }
    return false;
  }

  private findTopAnimatedAncestor(node: DocumentNode): {
    folder: FolderNode;
    parentId: string | null;
    indexInParent: number;
  } | null {
    let top: FolderNode | null = null;
    let curId = node.parentId;
    while (curId) {
      const parent = this.hub.doc.findNode(curId);
      if (!parent || parent.kind !== "folder") break;
      if (parent.isAnimated) {
        top = parent;
      }
      curId = parent.parentId;
    }
    if (!top) return null;
    const list = top.parentId
      ? (() => {
          const p = this.hub.doc.findNode(top.parentId);
          return p && p.kind === "folder" ? p.children : [];
        })()
      : this.hub.doc.getState().nodes;
    const indexInParent = list.findIndex((n) => n.id === top!.id);
    return {
      folder: top,
      parentId: top.parentId,
      indexInParent: Math.max(0, indexInParent),
    };
  }

  private executeFolderTimelineToggle(
    folderId: string,
    nextAnimated: boolean,
    nextRole: TimelineLayerRole | undefined,
    label: string
  ): void {
    const folder = this.hub.doc.findNode(folderId);
    if (!folder || folder.kind !== "folder") return;
    if (!nextAnimated && this.hasAnimatedDescendant(folder)) return;

    const prevAnim = Boolean(folder.isAnimated);
    const prevRole = folder.timelineRole;
    const topAnim = !nextAnimated ? this.findTopAnimatedAncestor(folder) : null;
    const prevParentId = folder.parentId;
    const prevSiblings = prevParentId
      ? (() => {
          const p = this.hub.doc.findNode(prevParentId);
          return p && p.kind === "folder" ? p.children : [];
        })()
      : this.hub.doc.getState().nodes;
    const prevIndex = prevSiblings.findIndex((c) => c.id === folder.id);
    const beforeTl = cloneTimelineData(this.getTimelineData());
    const beforeMeta = this.captureAllNodeMeta();

    const cmd: Command = {
      id: crypto.randomUUID(),
      label,
      execute: () => {
        if (topAnim) {
          this.hub.doc.moveNode(
            folderId,
            topAnim.parentId,
            topAnim.indexInParent
          );
        }
        this.hub.doc.updateNodeProps(folderId, {
          isAnimated: nextAnimated,
          timelineRole: nextRole,
        });
        if (nextAnimated) {
          this.setCollapsed(false);
        }
      },
      undo: () => {
        if (topAnim && prevIndex >= 0) {
          this.hub.doc.moveNode(folderId, prevParentId, prevIndex);
        }
        this.restoreAllNodeMeta(beforeMeta);
        this.hub.doc.setTimelineData(cloneTimelineData(beforeTl), false);
        this.hub.doc.updateNodeProps(folderId, {
          isAnimated: prevAnim,
          timelineRole: prevRole,
        });
      },
    };
    this.hub.history.execute(cmd);
  }

  private handleToggleAnimActive(): void {
    if (!this.hub.doc.hasActiveDocument()) return;
    const active = this.hub.doc.getActiveNode();
    if (!active) return;

    let targetFolder: DocumentNode | null = null;
    if (active.kind === "folder") {
      targetFolder = active;
    } else if (active.parentId) {
      targetFolder = this.hub.doc.findNode(active.parentId);
    }

    if (!targetFolder || targetFolder.kind !== "folder") return;

    const next = !targetFolder.isAnimated;
    this.executeFolderTimelineToggle(
      targetFolder.id,
      next,
      next ? "cel" : undefined,
      next ? "Add Folder to Timeline" : "Remove Folder from Timeline"
    );
  }

  private stepFrame(delta: number): void {
    if (!this.hub.doc.hasActiveDocument()) return;
    if (this.isPlaying) {
      this.stopPlayback(false);
    }
    const tl = this.getTimelineData();
    const activeRange = resolveActivePlayRange(tl);
    if (activeRange) {
      const start = Math.max(0, activeRange.startFrame);
      const end = Math.max(start, activeRange.endFrame);
      if (tl.currentFrame < start || tl.currentFrame > end) {
        this.goToFrame(delta >= 0 ? start : end);
        return;
      }
      const span = Math.max(1, end - start + 1);
      const rel = tl.currentFrame - start;
      const nextRel = (((rel + delta) % span) + span) % span;
      this.goToFrame(start + nextRel);
      return;
    }
    const maxFrame = computeTimelineMaxFrame(tl) - 1;
    const next = Math.max(0, Math.min(maxFrame, tl.currentFrame + delta));
    this.goToFrame(next);
  }

  private emitSelectedCelsToLayers(): void {
    if (this.isSyncingMultiSelection) return;
    const tl = this.getTimelineData();
    const layerIds = new Set<string>();
    const cloneCelIds = new Set<string>();
    for (const track of tl.tracks) {
      for (const cel of track.cels) {
        if (!this.selectedCelIds.has(cel.id)) continue;
        if (cel.isClone) {
          cloneCelIds.add(cel.id);
        } else {
          layerIds.add(cel.layerId);
        }
      }
    }
    this.isSyncingMultiSelection = true;
    try {
      this.hub.events.emit("timeline:cels-selected", {
        layerIds: Array.from(layerIds),
        cloneCelIds: Array.from(cloneCelIds),
      });
    } finally {
      this.isSyncingMultiSelection = false;
    }
  }

  private selectCelsForManipulation(
    celIds: string[],
    anchor: { rowIndex: number; startFrame: number; celId?: string }
  ): void {
    this.selectedCelIds.clear();
    for (const id of celIds) {
      this.selectedCelIds.add(id);
    }
    this.lastSelectedCelAnchor = anchor;
    this.emitSelectedCelsToLayers();
    const isMulti = this.selectedCelIds.size > 1;
    for (const el of this.lanesEl.querySelectorAll<HTMLElement>(".pryma-timeline-cel")) {
      const sel = this.selectedCelIds.has(el.dataset.celId ?? "");
      el.classList.toggle("is-selected", sel);
      el.classList.toggle(
        "is-active",
        isMulti
          ? sel && el.dataset.underScrubberVisible === "1"
          : el.dataset.drawActiveSingle === "1"
      );
    }
  }

  private goToFrame(frame: number, clearSelection = true): void {
    if (!this.hub.doc.hasActiveDocument()) return;
    const hadSelection = clearSelection && this.selectedCelIds.size > 0;
    if (hadSelection) {
      this.selectedCelIds.clear();
      this.lastSelectedCelAnchor = null;
      this.emitSelectedCelsToLayers();
    }
    const tl = this.getTimelineData();
    const clamped = Math.max(0, Math.min(computeTimelineMaxFrame(tl) - 1, frame));
    if (clamped === tl.currentFrame) {
      const prevActive = this.hub.doc.getState().activeNodeId;
      if (!this.isPlaying) {
        this.syncActiveLayerAtFrame(clamped);
      }
      const activeChanged = this.hub.doc.getState().activeNodeId !== prevActive;
      if (activeChanged) {
        this.hub.events.emit("timeline:frame-changed", { frame: clamped });
      }
      if (hadSelection || activeChanged) {
        this.renderTracksAndGrid();
      }
      return;
    }
    this.hub.doc.setTimelineData({ ...tl, currentFrame: clamped }, false);
    if (!this.isPlaying) {
      this.syncActiveLayerAtFrame(clamped);
    }
    this.hub.events.emit("timeline:frame-changed", { frame: clamped });
  }

  private applyFrameToDocument(frame: number): void {
    if (!this.isPlaying) {
      this.syncActiveLayerAtFrame(frame);
    }
    this.hub.events.emit("timeline:frame-changed", { frame });
  }

  private isNodeVisibleInTree(nodeId: string): boolean {
    const node = this.hub.doc.findNode(nodeId);
    return Boolean(node && node.visible && !this.hub.doc.isHiddenByAncestor(node));
  }

  private syncActiveLayerAtFrame(frame: number): void {
    const tl = this.getTimelineData();
    const activeId = this.hub.doc.getState().activeNodeId;

    // Keep Layers node.opacity synced to animated O keyframes at current frame
    for (const track of tl.tracks) {
      if (track.opacityKeyframes.length === 0) continue;
      const n = this.hub.doc.findNode(track.nodeId);
      if (!n) continue;
      const evOp = evaluateOpacityAtFrame(track.opacityKeyframes, frame);
      if (evOp !== null) {
        n.opacity = Math.max(0, Math.min(100, Math.round(evOp)));
      }
    }

    // If a single animated folder is explicitly selected, keep scrubbing pinned to its track
    const selectedIds = this.hub.doc.getSelectedNodeIds();
    let pinnedAnimFolderTrackId: string | null = null;
    if (selectedIds.length === 1) {
      const selNode = this.hub.doc.findNode(selectedIds[0]);
      if (selNode?.kind === "folder" && selNode.isAnimated) {
        const folderTrack = tl.tracks.find((t) => t.nodeId === selNode.id);
        if (folderTrack) {
          pinnedAnimFolderTrackId = folderTrack.id;
          this.preferredTrackId = folderTrack.id;
        }
      }
    }

    // Track which animated track owns the current active node
    if (activeId && !pinnedAnimFolderTrackId) {
      const owningTrack = tl.tracks.find(
        (t) => t.nodeId === activeId || t.cels.some((c) => c.layerId === activeId)
      );
      if (owningTrack) {
        this.preferredTrackId = owningTrack.id;
      }
    }

    // 1. Prefer the active folder/track so overlapping background tracks do not block frame 1
    if (this.preferredTrackId) {
      const prefTrack = tl.tracks.find((t) => t.id === this.preferredTrackId);
      if (prefTrack && this.isNodeVisibleInTree(prefTrack.nodeId)) {
        const prefCel = prefTrack.cels.find(
          (c) =>
            frame >= c.startFrame &&
            frame < c.startFrame + Math.max(1, c.duration) &&
            this.isNodeVisibleInTree(c.layerId)
        );
        if (prefCel) {
          if (prefCel.layerId !== activeId) {
            this.isSyncingSelection = true;
            try {
              this.hub.doc.setActiveNode(prefCel.layerId, { fromTimelineScrub: true });
            } finally {
              this.isSyncingSelection = false;
            }
          }
          return;
        }
      }
      if (pinnedAnimFolderTrackId) {
        if (activeId !== null) {
          this.isSyncingSelection = true;
          try {
            this.hub.doc.setActiveNode(null, { fromTimelineScrub: true });
          } finally {
            this.isSyncingSelection = false;
          }
        }
        return;
      }
    }

    // 2. Fallback: find visible cels across visible animated tracks
    const celsAtFrame: Array<{ trackId: string; cel: TimelineCel }> = [];
    for (const track of tl.tracks) {
      if (!this.isNodeVisibleInTree(track.nodeId)) continue;
      for (const c of track.cels) {
        if (
          frame >= c.startFrame &&
          frame < c.startFrame + Math.max(1, c.duration) &&
          this.isNodeVisibleInTree(c.layerId)
        ) {
          celsAtFrame.push({ trackId: track.id, cel: c });
        }
      }
    }

    if (celsAtFrame.length === 1) {
      const only = celsAtFrame[0];
      this.preferredTrackId = only.trackId;
      if (only.cel.layerId !== activeId) {
        this.isSyncingSelection = true;
        try {
          this.hub.doc.setActiveNode(only.cel.layerId, { fromTimelineScrub: true });
        } finally {
          this.isSyncingSelection = false;
        }
      }
      return;
    }

    // If frame is empty or has overlapping cels across tracks, clear activeId if it was a cel not on this frame
    if (
      activeId !== null &&
      !celsAtFrame.some(({ cel }) => cel.layerId === activeId) &&
      tl.tracks.some((t) => t.cels.some((c) => c.layerId === activeId))
    ) {
      this.isSyncingSelection = true;
      try {
        this.hub.doc.setActiveNode(null, { fromTimelineScrub: true });
      } finally {
        this.isSyncingSelection = false;
      }
    }
  }

  private expandAncestorTracks(nodeId: string): boolean {
    if (!this.hub.doc.hasActiveDocument()) return false;
    const ancestorIds = new Set<string>();
    let cur = this.hub.doc.findNode(nodeId);
    while (cur && cur.parentId) {
      ancestorIds.add(cur.parentId);
      cur = this.hub.doc.findNode(cur.parentId);
    }
    if (ancestorIds.size === 0) return false;
    const tl = this.getTimelineData();
    let changed = false;
    const nextTracks = tl.tracks.map((t) => {
      if (t.collapsed && ancestorIds.has(t.nodeId)) {
        changed = true;
        return { ...t, collapsed: false };
      }
      return t;
    });
    if (!changed) return false;
    const nextData = { ...tl, tracks: nextTracks };
    this.hub.doc.setTimelineData(nextData, false);
    const state = this.hub.doc.getState();
    const res = syncTimelineWithDocument(nextData, state.nodes, (id) =>
      this.hub.doc.findNode(id)
    );
    this.rows = res.rows;
    return true;
  }

  private scrollNodeIntoView(nodeId: string, preferredCelId?: string): void {
    if (this.collapsed || !this.hub.doc.hasActiveDocument()) return;
    const targetRow =
      this.rows.find((r) => !r.hiddenInUi && r.node.id === nodeId) ??
      this.rows.find(
        (r) =>
          !r.hiddenInUi &&
          r.track.cels.some((c) =>
            preferredCelId
              ? c.id === preferredCelId
              : !c.isClone && c.layerId === nodeId
          )
      );
    if (!targetRow) return;

    const rowEl = this.trackListEl.querySelector<HTMLElement>(
      `.pryma-timeline-track-row[data-track-id="${targetRow.track.id}"]`
    );
    if (rowEl && this.tracksColEl.clientHeight > 0) {
      const rowTop = rowEl.offsetTop;
      const rowBottom = rowTop + rowEl.offsetHeight;
      const viewTop = this.tracksColEl.scrollTop;
      const viewBottom = viewTop + this.tracksColEl.clientHeight;
      if (rowTop < viewTop) {
        this.tracksColEl.scrollTop = rowTop;
        this.gridScrollEl.scrollTop = rowTop;
      } else if (rowBottom > viewBottom) {
        const nextTop = rowBottom - this.tracksColEl.clientHeight;
        this.tracksColEl.scrollTop = nextTop;
        this.gridScrollEl.scrollTop = nextTop;
      }
    }

    const cel = preferredCelId
      ? targetRow.track.cels.find((c) => c.id === preferredCelId)
      : targetRow.track.cels.find((c) => !c.isClone && c.layerId === nodeId);
    if (cel && this.rightColEl.clientWidth > 0) {
      const pad = 24;
      const celLeft = cel.startFrame * CELL_WIDTH;
      const celRight = (cel.startFrame + Math.max(1, cel.duration)) * CELL_WIDTH;
      const viewLeft = this.rightColEl.scrollLeft;
      const viewRight = viewLeft + this.rightColEl.clientWidth;
      if (celLeft - pad < viewLeft) {
        this.rightColEl.scrollLeft = Math.max(0, celLeft - pad);
      } else if (celRight + pad > viewRight) {
        this.rightColEl.scrollLeft = Math.max(
          0,
          celRight + pad - this.rightColEl.clientWidth
        );
      }
    }
  }

  private jumpToClosestFrameForLayer(layerId: string): void {
    if (!this.hub.doc.hasActiveDocument()) return;
    const tl = this.getTimelineData();
    const cur = tl.currentFrame;

    const matchingCels: TimelineCel[] = [];
    for (const track of tl.tracks) {
      for (const cel of track.cels) {
        if (cel.layerId === layerId) {
          matchingCels.push(cel);
        }
      }
    }
    if (matchingCels.length === 0) return;

    // Already visible at current frame?
    for (const cel of matchingCels) {
      const dur = Math.max(1, cel.duration);
      if (cur >= cel.startFrame && cur < cel.startFrame + dur) {
        return;
      }
    }

    // Find closest frame among all cels referencing this layer
    let bestFrame = matchingCels[0].startFrame;
    let bestDist = Infinity;
    for (const cel of matchingCels) {
      const start = cel.startFrame;
      const end = cel.startFrame + Math.max(1, cel.duration) - 1;
      const candidate = Math.max(start, Math.min(end, cur));
      const dist = Math.abs(candidate - cur);
      if (dist < bestDist) {
        bestDist = dist;
        bestFrame = candidate;
      }
    }

    this.isSyncingSelection = true;
    try {
      this.goToFrame(bestFrame, false);
    } finally {
      this.isSyncingSelection = false;
    }
  }

  private togglePlayback(): void {
    if (!this.hub.doc.hasActiveDocument()) return;
    if (this.isPlaying) {
      this.stopPlayback(false);
    } else {
      this.startPlayback();
    }
  }

  private getActivePlayRangeBounds(tl: TimelineData): { start: number; end: number } {
    const active = resolveActivePlayRange(tl);
    if (active) {
      const start = Math.max(0, active.startFrame);
      const end = Math.max(start, active.endFrame);
      return { start, end };
    }
    return {
      start: 0,
      end: Math.max(0, computePlaybackEndFrame(tl) - 1),
    };
  }

  private syncTransportButtons(): void {
    const playingForward = this.isPlaying && !this.isReversed;
    const playingReverse = this.isPlaying && this.isReversed;

    setIcon(this.playBtn, playingForward ? "stop" : "play");
    this.playBtn.classList.toggle("is-active", playingForward);

    setIcon(this.revBtn, playingReverse ? "stop" : "playBack");
    this.revBtn.classList.toggle("is-active", playingReverse);
  }

  private playInDirection(reverse: boolean): void {
    if (!this.hub.doc.hasActiveDocument()) return;
    if (this.isPlaying) {
      if (this.isReversed === reverse) {
        this.stopPlayback(false);
      } else {
        this.isReversed = reverse;
        this.syncTransportButtons();
        this.restartPlayInterval();
      }
      return;
    }
    this.isReversed = reverse;
    this.startPlayback();
  }

  private jumpToRangeEdge(edge: "start" | "end"): void {
    if (!this.hub.doc.hasActiveDocument()) return;
    const tl = this.getTimelineData();
    const { start, end } = this.getActivePlayRangeBounds(tl);
    this.goToFrame(edge === "start" ? start : end);
  }

  private startPlayback(): void {
    if (this.isPlaying || this.rows.length === 0) return;
    const tl = this.getTimelineData();
    this.isPlaying = true;
    this.playReturnFrame = tl.currentFrame;
    this.hub.events.emit("timeline:playback-changed", { playing: true });
    const { start, end } = this.getActivePlayRangeBounds(tl);
    if (tl.currentFrame < start || tl.currentFrame > end) {
      this.goToFrame(this.isReversed ? end : start);
    }
    this.renderTracksAndGrid();
    this.syncTransportButtons();
    this.restartPlayInterval();
  }

  private restartPlayInterval(): void {
    if (this.playTimerId !== null) {
      window.clearInterval(this.playTimerId);
    }
    const fps = Math.max(1, this.getTimelineData().fps);
    const speed = this.playbackSpeed;
    const baseMs = 1000 / fps;
    const rawMs = speed >= 1 ? baseMs / speed : baseMs * Math.abs(speed);
    const intervalMs = Math.max(8, Math.round(rawMs));

    this.playTimerId = window.setInterval(() => {
      if (!this.isPlaying || !this.hub.doc.hasActiveDocument()) return;
      const tl = this.getTimelineData();
      const { start, end } = this.getActivePlayRangeBounds(tl);
      const span = Math.max(1, end - start + 1);
      const step = this.isReversed ? -1 : 1;
      const rel = tl.currentFrame - start;
      const nextRel = (((rel + step) % span) + span) % span;
      this.goToFrame(start + nextRel);
    }, intervalMs);
  }

  private stepSpeed(dir: -1 | 1): void {
    const steps = [-5, -4, -3, -2, 1, 2, 3, 4, 5];
    const idx = steps.indexOf(this.playbackSpeed);
    const nextIdx = Math.max(0, Math.min(steps.length - 1, idx + dir));
    this.setSpeed(steps[nextIdx]);
  }

  private setSpeed(speed: number): void {
    this.playbackSpeed = speed;
    this.speedValBtn.textContent =
      speed === 1 ? "1x" : speed > 1 ? `+${speed}x` : `${speed}x`;
    this.speedValBtn.classList.toggle("is-active", speed !== 1);
    if (this.isPlaying) {
      this.restartPlayInterval();
    }
  }

  private handleFpsClick(fps: number, rawOnly: boolean): void {
    if (!this.hub.doc.hasActiveDocument()) return;
    const before = cloneTimelineData(this.getTimelineData());
    if (before.fps === fps) return;

    if (rawOnly) {
      const after = { ...cloneTimelineData(before), fps };
      this.hub.doc.setTimelineData(after);
      this.pushTimelineCommand(`Timeline: Raw FPS (${fps})`, before, after);
    } else {
      const after = rescaleTimelineFps(before, fps);
      this.hub.doc.setTimelineData(after);
      this.pushTimelineCommand(
        `Timeline: Rescale FPS (${before.fps}→${fps})`,
        before,
        after
      );
      this.applyFrameToDocument(after.currentFrame);
    }

    if (this.isPlaying) {
      this.restartPlayInterval();
    }
    this.syncAndRender();
  }

  private findTargetTrackAndCel(): {
    track: TimelineTrack;
    cel: TimelineCel;
  } | null {
    const tl = this.getTimelineData();
    const state = this.hub.doc.getState();
    const activeId = state.activeNodeId;
    const frame = tl.currentFrame;

    // 1. Cel matching activeNodeId at currentFrame
    for (const row of this.rows) {
      const track = tl.tracks.find((t) => t.id === row.track.id);
      if (!track) continue;
      for (const cel of track.cels) {
        if (
          cel.layerId === activeId &&
          frame >= cel.startFrame &&
          frame < cel.startFrame + Math.max(1, cel.duration)
        ) {
          return { track, cel };
        }
      }
    }

    // 2. Any cel matching activeNodeId
    for (const row of this.rows) {
      const track = tl.tracks.find((t) => t.id === row.track.id);
      if (!track) continue;
      const match = track.cels.find((c) => c.layerId === activeId);
      if (match) return { track, cel: match };
    }

    // 3. First cel at currentFrame
    for (const row of this.rows) {
      const track = tl.tracks.find((t) => t.id === row.track.id);
      if (!track) continue;
      for (const cel of track.cels) {
        if (
          frame >= cel.startFrame &&
          frame < cel.startFrame + Math.max(1, cel.duration)
        ) {
          return { track, cel };
        }
      }
    }

    return null;
  }

  private handleMakeOneFrame(): void {
    const found = this.findTargetTrackAndCel();
    if (!found || found.cel.duration <= 1) return;

    const before = cloneTimelineData(this.getTimelineData());
    const after = cloneTimelineData(before);
    const track = after.tracks.find((t) => t.id === found.track.id);
    if (!track) return;

    track.cels = makeOneFrameCel(track.cels, found.cel.id);
    after.totalFrames = computeTimelineMaxFrame(after);
    this.hub.doc.setTimelineData(after);
    this.pushTimelineCommand("Timeline: Make One Frame", before, after);
    this.applyFrameToDocument(after.currentFrame);
    this.syncAndRender();
  }

  private handleTrimCel(side: "left" | "right"): void {
    const found = this.findTargetTrackAndCel();
    if (!found) return;

    const before = cloneTimelineData(this.getTimelineData());
    const after = cloneTimelineData(before);
    const track = after.tracks.find((t) => t.id === found.track.id);
    if (!track) return;

    const frame = after.currentFrame;
    const nextCels =
      side === "left"
        ? trimCelLeft(track.cels, found.cel.id, frame)
        : trimCelRight(track.cels, found.cel.id, frame);
    if (JSON.stringify(nextCels) === JSON.stringify(track.cels)) return;

    track.cels = nextCels;
    after.totalFrames = computeTimelineMaxFrame(after);
    this.hub.doc.setTimelineData(after);
    this.pushTimelineCommand(
      side === "left" ? "Timeline: Trim Left" : "Timeline: Trim Right",
      before,
      after
    );
    this.applyFrameToDocument(after.currentFrame);
    this.syncAndRender();
  }

  private handleDuplicateCelStep(offset: -1 | 1): void {
    const found = this.findTargetTrackAndCel();
    if (!found) return;

    const srcNode = this.hub.doc.findNode(found.cel.layerId);
    const folder = this.hub.doc.findNode(found.track.nodeId);
    if (!srcNode || srcNode.kind !== "layer" || !folder || folder.kind !== "folder") {
      return;
    }

    const newLayer: LayerNode = {
      kind: "layer",
      id: crypto.randomUUID(),
      name: `${srcNode.name} dup`,
      visible: srcNode.visible,
      opacity: srcNode.opacity,
      blendMode: srcNode.blendMode,
      maskMode: srcNode.maskMode,
      color: srcNode.color ?? null,
      timelineRole: "cel",
      parentId: folder.id,
      pixels: new Uint32Array(srcNode.pixels),
    };

    const beforeTl = cloneTimelineData(this.getTimelineData());
    const afterTl = cloneTimelineData(beforeTl);
    const targetTrack = afterTl.tracks.find((t) => t.id === found.track.id);
    if (!targetTrack) return;

    const targetFrame =
      offset === -1
        ? found.cel.startFrame
        : found.cel.startFrame + Math.max(1, found.cel.duration);

    const newCel: TimelineCel = {
      id: `cel_${newLayer.id}`,
      layerId: newLayer.id,
      startFrame: targetFrame,
      duration: 1,
      isClone: false,
    };

    targetTrack.cels = insertCelAtFrame(targetTrack.cels, newCel, targetFrame);
    afterTl.currentFrame = targetFrame;
    afterTl.totalFrames = computeTimelineMaxFrame(afterTl);

    const cmd: Command = {
      id: crypto.randomUUID(),
      label: offset === -1 ? "Timeline: Dup -1" : "Timeline: Dup +1",
      execute: () => {
        this.hub.doc.insertNode(newLayer, folder.id, 0);
        this.hub.doc.setTimelineData(cloneTimelineData(afterTl));
        this.hub.doc.setActiveNode(newLayer.id);
        this.applyFrameToDocument(afterTl.currentFrame);
      },
      undo: () => {
        this.hub.doc.removeNode(newLayer.id);
        this.hub.doc.setTimelineData(cloneTimelineData(beforeTl));
        this.applyFrameToDocument(beforeTl.currentFrame);
      },
    };
    this.hub.history.execute(cmd);
    this.syncAndRender();
  }

  private handleStagger(direction: "up" | "down"): void {
    if (!this.hub.doc.hasActiveDocument() || this.rows.length === 0) return;

    const active = this.hub.doc.getActiveNode();
    let targetFolderId: string | null = null;
    if (active) {
      if (active.kind === "folder" && active.isAnimated) {
        targetFolderId = active.id;
      } else if (active.parentId) {
        const parent = this.hub.doc.findNode(active.parentId);
        if (parent && parent.kind === "folder" && parent.isAnimated) {
          targetFolderId = parent.id;
        }
      }
    }

    // Collect animated cel-tracks inside the selected folder's subtree, or all visible animated tracks
    let trackIds: string[] = [];
    if (targetFolderId) {
      const startIdx = this.rows.findIndex((r) => r.track.nodeId === targetFolderId);
      if (startIdx !== -1) {
        const baseDepth = this.rows[startIdx].depth;
        if (this.rows[startIdx].track.cels.length > 0) {
          trackIds.push(this.rows[startIdx].track.id);
        }
        for (let i = startIdx + 1; i < this.rows.length; i++) {
          if (this.rows[i].depth <= baseDepth) break;
          if (this.rows[i].track.cels.length > 0) {
            trackIds.push(this.rows[i].track.id);
          }
        }
      }
    }
    if (trackIds.length === 0) {
      trackIds = this.rows
        .filter((r) => r.track.cels.length > 0)
        .map((r) => r.track.id);
    }
    if (trackIds.length === 0) return;

    const before = cloneTimelineData(this.getTimelineData());
    const after = staggerTimeline(before, trackIds, direction);
    if (JSON.stringify(before.tracks) === JSON.stringify(after.tracks)) return;

    this.hub.doc.setTimelineData(after);
    this.pushTimelineCommand(
      direction === "up" ? "Timeline: Stagger Up" : "Timeline: Stagger Down",
      before,
      after
    );
    this.applyFrameToDocument(after.currentFrame);
    this.syncAndRender();
  }

  private stopPlayback(returnToStart: boolean): void {
    if (this.playTimerId !== null) {
      window.clearInterval(this.playTimerId);
      this.playTimerId = null;
    }
    if (!this.isPlaying) return;
    this.isPlaying = false;
    this.syncTransportButtons();
    if (returnToStart && this.hub.doc.hasActiveDocument()) {
      const tl = this.getTimelineData();
      // Built-in Custom and user play ranges always stop in place; only "None" returns to start
      if (!resolveActivePlayRange(tl)) {
        const { start, end } = this.getActivePlayRangeBounds(tl);
        if (this.playReturnFrame >= start && this.playReturnFrame <= end) {
          this.goToFrame(this.playReturnFrame);
        }
      }
    }
    if (this.hub.doc.hasActiveDocument()) {
      this.applyFrameToDocument(this.getTimelineData().currentFrame);
      this.hub.events.emit("timeline:playback-changed", { playing: false });
      this.renderTracksAndGrid();
    } else {
      this.hub.events.emit("timeline:playback-changed", { playing: false });
    }
  }

  private getMaxDockHeight(): number {
    const dockRect = this.hub.ui.timeline.getBoundingClientRect();
    const toolsDock = this.hub.ui.viewport.querySelector(".pryma-tools-dock");
    if (toolsDock instanceof HTMLElement && dockRect.bottom > 0) {
      const toolsRect = toolsDock.getBoundingClientRect();
      if (toolsRect.height > 0) {
        return Math.max(
          MIN_HEIGHT,
          Math.floor(dockRect.bottom - toolsRect.bottom - TOOLBAR_CLEARANCE_PX)
        );
      }
    }
    return FALLBACK_MAX_HEIGHT;
  }

  private syncDockLayout(): void {
    this.rootEl.classList.toggle("is-collapsed", this.collapsed);
    this.rootEl.style.display = this.collapsed ? "none" : "flex";
    this.resizerEl.style.display = this.collapsed ? "none" : "block";
    this.workspaceEl.style.display = this.collapsed ? "none" : "flex";
    this.footerToolbarEl.style.display = this.collapsed ? "none" : "flex";
    const clampedH = this.collapsed
      ? 0
      : Math.max(MIN_HEIGHT, Math.min(this.dockHeight, this.getMaxDockHeight()));
    this.rootEl.style.height = `${clampedH}px`;
    this.fabBtn.style.display = "flex";
    this.fabBtn.classList.toggle("is-active", !this.collapsed);
    this.fabBtn.title = this.collapsed ? "Open Timeline" : "Close Timeline";
    this.fabBtn.setAttribute("aria-pressed", String(!this.collapsed));
    setIcon(this.toggleIconEl, this.collapsed ? "chevronUp" : "chevronDown");
  }

  private getTimelineData(): TimelineData {
    if (!this.hub.doc.hasActiveDocument()) {
      return createDefaultTimelineData();
    }
    return this.hub.doc.getState().timeline;
  }

  private syncAndRender(): void {
    if (!this.hub.doc.hasActiveDocument()) {
      this.rows = [];
      this.render();
      return;
    }
    const state = this.hub.doc.getState();
    const wantCollapsed = !Boolean(state.timeline.panelOpen);
    if (this.collapsed !== wantCollapsed) {
      this.collapsed = wantCollapsed;
      this.syncDockLayout();
    }
    this.ensureNestedAnimatedFolders(state.nodes, false);
    const res = syncTimelineWithDocument(state.timeline, state.nodes, (id) =>
      this.hub.doc.findNode(id)
    );
    this.rows = res.rows;
    if (res.changed) {
      this.hub.doc.setTimelineData(res.data, false);
    }
    if (res.promotedLayerIds.length > 0 && !this.isSyncingNames) {
      this.isSyncingNames = true;
      try {
        for (const id of res.promotedLayerIds) {
          this.hub.events.emit("layer:updated", { nodeId: id });
        }
      } finally {
        this.isSyncingNames = false;
      }
    }
    this.syncAnimatedFolderLayerNames();
    this.syncLinkedPlayRanges();
    this.render();
  }

  private ensureNestedAnimatedFolders(
    nodes: DocumentNode[],
    inAnimatedParent: boolean
  ): void {
    const updatedIds: string[] = [];

    // 1. Bottom-up: any folder containing an animated folder or Track layer
    // automatically becomes animated so nested timeline data is never dropped.
    const propagateUp = (list: DocumentNode[]): boolean => {
      let anyAnimated = false;
      for (const node of list) {
        if (node.kind === "folder") {
          const childHasAnim = propagateUp(node.children);
          if (childHasAnim && !node.isAnimated) {
            node.isAnimated = true;
            if (node.timelineRole === "ignore") {
              node.timelineRole = "cel";
            }
            updatedIds.push(node.id);
          }
          if (node.isAnimated || childHasAnim) {
            anyAnimated = true;
          }
        } else if (node.timelineRole === "track") {
          anyAnimated = true;
        }
      }
      return anyAnimated;
    };
    propagateUp(nodes);

    // 2. Top-down: nested folders inside an animated folder become animated
    // unless explicitly ignored (and without animated descendants).
    const walkDown = (list: DocumentNode[], parentAnimated: boolean) => {
      for (const node of list) {
        if (node.kind !== "folder") continue;
        if (node.timelineRole === "ignore") continue;
        if (parentAnimated && !node.isAnimated) {
          node.isAnimated = true;
          updatedIds.push(node.id);
        }
        walkDown(node.children, parentAnimated || Boolean(node.isAnimated));
      }
    };
    walkDown(nodes, inAnimatedParent);

    if (updatedIds.length > 0 && !this.isSyncingNames) {
      this.isSyncingNames = true;
      try {
        for (const id of updatedIds) {
          this.hub.events.emit("layer:updated", { nodeId: id });
        }
      } finally {
        this.isSyncingNames = false;
      }
    }
  }

  private syncAnimatedFolderLayerNames(): void {
    if (this.isSyncingNames || !this.hub.doc.hasActiveDocument()) return;
    const renamedIds: string[] = [];

    for (const row of this.rows) {
      if (row.node.kind !== "folder" || !row.node.isAnimated) continue;
      const folder = row.node;
      const baseSlug = folder.name.trim().toLowerCase().replace(/\s+/g, "_");
      let seq = 1;
      for (let i = folder.children.length - 1; i >= 0; i--) {
        const ch = folder.children[i];
        if (ch.kind !== "layer" || (ch.timelineRole ?? "cel") !== "cel") continue;
        const expected = `${baseSlug}_${seq}`;
        seq++;
        if (ch.name !== expected) {
          ch.name = expected;
          renamedIds.push(ch.id);
        }
      }
    }

    if (renamedIds.length > 0) {
      this.isSyncingNames = true;
      try {
        for (const id of renamedIds) {
          this.hub.events.emit("layer:updated", { nodeId: id });
        }
      } finally {
        this.isSyncingNames = false;
      }
    }
  }

  /**
   * Lightweight frame update used during playback so timeline DOM nodes (cels, handles,
   * keyframes) are not destroyed and recreated on every tick — eliminates hover flashing.
   */
  private renderPlayheadOnly(): void {
    const tl = this.getTimelineData();
    const totalFrames = computeTimelineMaxFrame(tl);
    this.frameReadoutEl.textContent = `F: ${tl.currentFrame + 1} / ${totalFrames}`;

    const ticks = this.ticksRowEl.children;
    for (let f = 0; f < ticks.length; f++) {
      ticks[f].classList.toggle("is-current", f === tl.currentFrame);
    }

    const playheadLeft = tl.currentFrame * CELL_WIDTH + 1;
    const playheadWidth = CELL_WIDTH - 3;
    this.playheadStemEl.style.left = `${playheadLeft}px`;
    this.playheadStemEl.style.width = `${playheadWidth}px`;
    this.playheadCapEl.style.left = `${playheadLeft}px`;
    this.playheadCapEl.style.width = `${playheadWidth}px`;
    this.playheadEl.style.left = `${playheadLeft}px`;
    this.playheadEl.style.width = `${playheadWidth}px`;
  }

  private render(): void {
    const tl = this.getTimelineData();
    const totalFrames = computeTimelineMaxFrame(tl);
    const step = tl.fps === 10 || tl.fps === 20 ? 5 : 6;

    this.frameReadoutEl.textContent = `F: ${tl.currentFrame + 1} / ${totalFrames}`;
    for (const [fps, btn] of this.fpsButtons) {
      btn.classList.toggle("is-active", tl.fps === fps);
    }

    const totalWidth = totalFrames * CELL_WIDTH;
    this.rulerInnerEl.style.width = `${totalWidth}px`;
    this.gridInnerEl.style.width = `${totalWidth}px`;

    this.ticksRowEl.innerHTML = "";
    for (let f = 0; f < totalFrames; f++) {
      const tick = document.createElement("div");
      tick.className = "pryma-timeline-tick";
      tick.style.width = `${CELL_WIDTH}px`;
      tick.textContent = String(f + 1);
      const isMajor = f === 0 || (f + 1) % step === 0;
      if (isMajor) {
        tick.classList.add("is-major");
      }
      if (f === tl.currentFrame) {
        tick.classList.add("is-current");
      }
      this.ticksRowEl.appendChild(tick);
    }

    this.renderPlayRanges(tl);
    this.syncRangeButton(tl);
    this.syncOnionSkinControls(tl);

    const playheadLeft = tl.currentFrame * CELL_WIDTH + 1;
    const playheadWidth = CELL_WIDTH - 3;
    this.playheadStemEl.style.left = `${playheadLeft}px`;
    this.playheadStemEl.style.width = `${playheadWidth}px`;

    this.playheadCapEl.style.left = `${playheadLeft}px`;
    this.playheadCapEl.style.width = `${playheadWidth}px`;

    this.playheadEl.style.left = `${playheadLeft}px`;
    this.playheadEl.style.width = `${playheadWidth}px`;
    this.syncRangeHighlight(tl);
    this.emptyHintEl.style.display = this.rows.length === 0 ? "flex" : "none";

    this.renderTracksAndGrid();
  }

  private renderPlayRanges(tl: TimelineData): void {
    this.rangeTabsBarEl.innerHTML = "";
    this.rangeTrackEl.innerHTML = "";
    const maxEndFrame = Math.max(0, computePlaybackEndFrame(tl) - 1);
    const allRange: TimelinePlayRange = {
      id: "__all__",
      name: "None",
      startFrame: 0,
      endFrame: maxEndFrame,
      color: DEFAULT_PLAY_RANGE_COLOR,
    };
    const defaultCustomRange = resolveCustomPlayRange(tl);

    const userRanges = tl.playRanges ?? [];
    const activeRange = resolveActivePlayRange(tl);

    const allTopRanges: TimelinePlayRange[] = [
      allRange,
      defaultCustomRange,
      ...userRanges,
    ];

    // 1. Top tier: static range tabs in non-scrolling header bar
    let suppressTabClick = false;
    const topTabEls: Array<{ id: string; el: HTMLElement }> = [];
    const isBuiltinId = (id: string) =>
      id === "__all__" || id === CUSTOM_PLAY_RANGE_ID;

    for (let idx = 0; idx < allTopRanges.length; idx++) {
      const r = allTopRanges[idx];
      const isBuiltin = isBuiltinId(r.id);
      const isTabActive =
        (r.id === "__all__" && !activeRange) ||
        (activeRange !== null && r.id === activeRange.id);
      const displayName = r.name.slice(0, MAX_PLAY_RANGE_NAME_LENGTH);

      const tab = document.createElement("div");
      tab.className = `pryma-timeline-range-tab is-top ${isTabActive ? "is-active" : "is-inactive"}`;
      tab.style.zIndex = String(Math.max(1, 30 - idx));
      tab.style.setProperty("--range-color", resolveUiColor(r.color));
      tab.title =
        r.id === "__all__"
          ? "No active play range (full timeline)"
          : r.id === CUSTOM_PLAY_RANGE_ID
            ? `Custom (${r.startFrame + 1}–${r.endFrame + 1}) — Click to activate`
            : `${r.name} (${r.startFrame + 1}–${r.endFrame + 1}) — Click to activate, drag to reorder`;

      if (r.linkedNodeId || r.locked) {
        const iconSpan = document.createElement("span");
        iconSpan.className = "pryma-timeline-range-icon";
        setIcon(iconSpan, r.linkedNodeId ? "link" : "lock");
        tab.appendChild(iconSpan);
      }

      const lbl = document.createElement("span");
      lbl.className = "pryma-timeline-range-label";
      lbl.textContent = displayName;
      tab.appendChild(lbl);

      topTabEls.push({ id: r.id, el: tab });

      if (!isBuiltin) {
        tab.addEventListener("pointerdown", (e) => {
          if (e.button !== 0) return;
          e.stopPropagation();
          const startX = e.clientX;
          let dragging = false;
          const customCenters = topTabEls
            .filter((t) => !isBuiltinId(t.id))
            .map((t) => {
              const rect = t.el.getBoundingClientRect();
              return { id: t.id, centerX: rect.left + rect.width / 2 };
            });
          const selfCenterX =
            customCenters.find((c) => c.id === r.id)?.centerX ?? startX;

          const onMove = (ev: PointerEvent) => {
            const dx = ev.clientX - startX;
            if (!dragging && Math.abs(dx) >= 5) {
              dragging = true;
              tab.style.opacity = "0.95";
              tab.style.zIndex = "60";
            }
            if (dragging) {
              tab.style.transform = `translateX(${dx}px)`;
            }
          };

          const onUp = (ev: PointerEvent) => {
            window.removeEventListener("pointermove", onMove);
            window.removeEventListener("pointerup", onUp);
            if (!dragging) return;

            suppressTabClick = true;
            queueMicrotask(() => {
              suppressTabClick = false;
            });

            const list = tl.playRanges ?? [];
            const fromIdx = list.findIndex((item) => item.id === r.id);
            if (fromIdx === -1) {
              this.syncAndRender();
              return;
            }

            const dropCenterX = selfCenterX + (ev.clientX - startX);
            let targetCustomPos = 0;
            for (const ct of customCenters) {
              if (ct.id === r.id) continue;
              if (dropCenterX > ct.centerX) {
                targetCustomPos++;
              }
            }
            const [moved] = list.splice(fromIdx, 1);
            list.splice(Math.max(0, Math.min(list.length, targetCustomPos)), 0, moved);
            this.hub.doc.markDirty();
            this.syncAndRender();
          };

          window.addEventListener("pointermove", onMove);
          window.addEventListener("pointerup", onUp);
        });
      }

      tab.addEventListener("click", (e) => {
        e.stopPropagation();
        if (suppressTabClick) return;
        this.setActivePlayRange(r.id === "__all__" ? null : r.id);
      });

      if (!isBuiltin) {
        tab.addEventListener("contextmenu", (e) => {
          e.preventDefault();
          e.stopPropagation();
          this.openRangeContextMenu(r, e.clientX, e.clientY);
        });
      }

      this.rangeTabsBarEl.appendChild(tab);
    }

    // 2. Active range bar inside the ranges strip (handles on edges + drag body to move for user ranges)
    if (activeRange) {
      const startX = Math.max(0, activeRange.startFrame * CELL_WIDTH);
      const spanW = Math.max(
        CELL_WIDTH,
        (activeRange.endFrame - activeRange.startFrame + 1) * CELL_WIDTH
      );
      const isDefaultCustom = activeRange.id === CUSTOM_PLAY_RANGE_ID;
      const isEditable =
        isDefaultCustom || (!activeRange.linkedNodeId && !activeRange.locked);

      const activeBar = document.createElement("div");
      activeBar.className = `pryma-timeline-range-active${isEditable ? "" : " is-locked"}`;
      activeBar.style.left = `${startX}px`;
      activeBar.style.width = `${spanW}px`;
      activeBar.style.setProperty("--range-color", resolveUiColor(activeRange.color));
      activeBar.title = isEditable
        ? `${activeRange.name} (${activeRange.startFrame + 1}–${activeRange.endFrame + 1}) — Drag to move, drag edges to resize`
        : `${activeRange.name} (${activeRange.startFrame + 1}–${activeRange.endFrame + 1})`;

      const activeLen = Math.max(
        1,
        activeRange.endFrame - activeRange.startFrame + 1
      );
      const textEl = document.createElement("span");
      textEl.className = "pryma-timeline-range-bar-label";
      textEl.textContent = `${activeLen}f`;
      activeBar.appendChild(textEl);

      activeBar.addEventListener("pointerdown", (e) => {
        if (e.button !== 0) return;
        e.preventDefault();
        e.stopPropagation();
        if (!isEditable) return;
        this.beginMoveRange(activeRange, e.clientX);
      });

      if (isEditable) {
        const leftHandle = document.createElement("div");
        leftHandle.className = "pryma-timeline-range-handle is-left";
        leftHandle.title = `Start: frame ${activeRange.startFrame + 1} — Drag to adjust start`;
        leftHandle.addEventListener("pointerdown", (e) => {
          if (e.button !== 0) return;
          e.preventDefault();
          e.stopPropagation();
          this.beginResizeRange(activeRange, "left", e.clientX);
        });

        const rightHandle = document.createElement("div");
        rightHandle.className = "pryma-timeline-range-handle is-right";
        rightHandle.title = `End: frame ${activeRange.endFrame + 1} — Drag to adjust end`;
        rightHandle.addEventListener("pointerdown", (e) => {
          if (e.button !== 0) return;
          e.preventDefault();
          e.stopPropagation();
          this.beginResizeRange(activeRange, "right", e.clientX);
        });

        activeBar.append(leftHandle, rightHandle);
      }

      this.rangeTrackEl.appendChild(activeBar);
    }
  }

  private beginMoveRange(range: TimelinePlayRange, startClientX: number): void {
    const tl = this.getTimelineData();
    const isDefaultCustom = range.id === CUSTOM_PLAY_RANGE_ID;
    const before = isDefaultCustom ? cloneTimelineData(tl) : null;
    const hadCustomRange = Boolean(tl.customRange);

    if (isDefaultCustom && !tl.customRange) {
      tl.customRange = {
        startFrame: range.startFrame,
        endFrame: range.endFrame,
      };
    }

    const targetBounds = isDefaultCustom ? tl.customRange! : range;
    const origStart = targetBounds.startFrame;
    const origEnd = targetBounds.endFrame;
    const span = Math.max(0, origEnd - origStart);
    const maxFrame = computeTimelineMaxFrame(tl) - 1;

    const onMove = (ev: PointerEvent) => {
      const df = Math.round((ev.clientX - startClientX) / CELL_WIDTH);
      const nextStart = Math.max(0, Math.min(maxFrame - span, origStart + df));
      targetBounds.startFrame = nextStart;
      targetBounds.endFrame = nextStart + span;
      this.syncAndRender();
    };

    const onUp = () => {
      window.removeEventListener("pointermove", onMove);
      window.removeEventListener("pointerup", onUp);
      const changed =
        targetBounds.startFrame !== origStart ||
        targetBounds.endFrame !== origEnd;
      if (isDefaultCustom && !changed && !hadCustomRange) {
        delete tl.customRange;
        return;
      }
      if (isDefaultCustom && changed && before) {
        this.pushTimelineCommand(
          "Timeline: Move Play Range",
          before,
          cloneTimelineData(tl)
        );
      }
      this.hub.doc.markDirty();
    };

    window.addEventListener("pointermove", onMove);
    window.addEventListener("pointerup", onUp);
  }

  private beginResizeRange(
    range: TimelinePlayRange,
    side: "left" | "right",
    startClientX: number
  ): void {
    const tl = this.getTimelineData();
    const isDefaultCustom = range.id === CUSTOM_PLAY_RANGE_ID;
    const before = isDefaultCustom ? cloneTimelineData(tl) : null;
    const hadCustomRange = Boolean(tl.customRange);

    if (isDefaultCustom && !tl.customRange) {
      tl.customRange = {
        startFrame: range.startFrame,
        endFrame: range.endFrame,
      };
    }

    const targetBounds = isDefaultCustom ? tl.customRange! : range;
    if (!isDefaultCustom && range.linkedNodeId) {
      // Manual handle drag detaches the range from automatic track tracking
      delete range.linkedNodeId;
    }

    const origStart = targetBounds.startFrame;
    const origEnd = targetBounds.endFrame;
    const maxFrame = computeTimelineMaxFrame(tl) - 1;

    const onMove = (ev: PointerEvent) => {
      const df = Math.round((ev.clientX - startClientX) / CELL_WIDTH);
      if (side === "left") {
        targetBounds.startFrame = Math.max(0, Math.min(origEnd - 1, origStart + df));
      } else {
        targetBounds.endFrame = Math.max(origStart + 1, Math.min(maxFrame, origEnd + df));
      }
      this.syncAndRender();
    };

    const onUp = () => {
      window.removeEventListener("pointermove", onMove);
      window.removeEventListener("pointerup", onUp);
      const changed =
        targetBounds.startFrame !== origStart ||
        targetBounds.endFrame !== origEnd;
      if (isDefaultCustom && !changed && !hadCustomRange) {
        delete tl.customRange;
        return;
      }
      if (isDefaultCustom && changed && before) {
        this.pushTimelineCommand(
          "Timeline: Resize Play Range",
          before,
          cloneTimelineData(tl)
        );
      }
      this.hub.doc.markDirty();
    };

    window.addEventListener("pointermove", onMove);
    window.addEventListener("pointerup", onUp);
  }

  private toggleTrackOnionSkin(trackId: string): void {
    if (!this.hub.doc.hasActiveDocument()) return;
    const tl = this.getTimelineData();
    const nextTracks = tl.tracks.map((t) =>
      t.id === trackId ? { ...t, onionSkin: !t.onionSkin } : t
    );
    this.hub.doc.setTimelineData({ ...tl, tracks: nextTracks }, false);
    this.syncAndRender();
  }

  private syncOnionSkinControls(tl: TimelineData, forceEmit = false): void {
    const enabledTrackIds = tl.tracks.filter((t) => t.onionSkin).map((t) => t.id);
    const emitKey = enabledTrackIds.join(",");
    if (forceEmit || emitKey !== this.lastOnionEmitKey) {
      this.lastOnionEmitKey = emitKey;
      this.hub.events.emit("timeline:onion-skin-changed", {
        enabledTrackIds,
      });
    }
  }

  private syncRangeButton(tl: TimelineData): void {
    const active = resolveActivePlayRange(tl);
    if (active) {
      const len = Math.max(1, active.endFrame - active.startFrame + 1);
      this.rangeSelectBtn.textContent = `${active.name} (${len}f) ▾`;
      this.rangeSelectBtn.classList.add("is-active");
    } else {
      this.rangeSelectBtn.textContent = "Range: None ▾";
      this.rangeSelectBtn.classList.remove("is-active");
    }
  }

  private addPlayRange(startFrame: number, endFrame: number): void {
    if (!this.hub.doc.hasActiveDocument()) return;
    const normStart = Math.max(0, startFrame);
    if (endFrame <= normStart) return;
    const before = cloneTimelineData(this.getTimelineData());
    const after = cloneTimelineData(before);
    const list = after.playRanges ?? (after.playRanges = []);
    const palette = [UI_COLORS[4], UI_COLORS[3], UI_COLORS[1], UI_COLORS[6], UI_COLORS[0]];
    const newRange: TimelinePlayRange = {
      id: crypto.randomUUID(),
      name: `Range ${list.length + 1}`,
      startFrame: normStart,
      endFrame,
      color: palette[list.length % palette.length],
    };
    list.push(newRange);
    after.activeRangeId = newRange.id;
    this.hub.doc.setTimelineData(after);
    this.pushTimelineCommand("Timeline: Add Play Range", before, after);
    this.syncAndRender();
  }

  private createRangeAtCurrentFrame(): void {
    const tl = this.getTimelineData();
    const maxF = computeTimelineMaxFrame(tl) - 1;
    const start = Math.max(0, Math.min(maxF - 1, tl.currentFrame));
    const end = Math.min(maxF, start + 3);
    this.addPlayRange(start, end);
  }

  private setActivePlayRange(rangeId: string | null): void {
    if (!this.hub.doc.hasActiveDocument()) return;
    const tl = this.getTimelineData();
    tl.activeRangeId = rangeId;
    const r = resolveActivePlayRange(tl);
    if (r) {
      if (r.linkedNodeId && this.hub.doc.findNode(r.linkedNodeId)) {
        this.hub.doc.setActiveNode(r.linkedNodeId);
      }
      if (tl.currentFrame < r.startFrame || tl.currentFrame > r.endFrame) {
        this.goToFrame(r.startFrame);
      }
    }
    this.hub.doc.markDirty();
    this.syncAndRender();
  }

  private closeRangeDropdown(): void {
    if (this.rangeDropdownOutside) {
      window.removeEventListener("pointerdown", this.rangeDropdownOutside, true);
      this.rangeDropdownOutside = null;
    }
    if (this.rangeDropdownEl) {
      this.rangeDropdownEl.remove();
      this.rangeDropdownEl = null;
    }
  }

  private toggleRangeDropdown(): void {
    if (this.rangeDropdownEl) {
      this.closeRangeDropdown();
      return;
    }
    const tl = this.getTimelineData();
    const ranges = tl.playRanges ?? [];
    const menu = document.createElement("div");
    menu.className = "pryma-context-menu pryma-range-dropdown";

    const addOpt = (
      label: string,
      active: boolean,
      onClick: () => void,
      color?: string,
      onDelete?: () => void
    ) => {
      const row = document.createElement("div");
      row.className = "pryma-range-dropdown-row";
      const btn = document.createElement("button");
      btn.type = "button";
      btn.className = `pryma-context-item ${active ? "is-active" : ""}`;
      if (color) {
        const dot = document.createElement("span");
        dot.className = "pryma-range-dot";
        dot.style.backgroundColor = color;
        btn.appendChild(dot);
      }
      const txt = document.createElement("span");
      txt.textContent = label;
      btn.appendChild(txt);
      btn.addEventListener("click", () => {
        this.closeRangeDropdown();
        onClick();
      });
      row.appendChild(btn);

      if (onDelete) {
        const del = document.createElement("button");
        del.type = "button";
        del.className = "pryma-btn-compact pryma-range-del-btn";
        del.textContent = "✕";
        del.title = "Delete range";
        del.addEventListener("click", (e) => {
          e.stopPropagation();
          this.closeRangeDropdown();
          onDelete();
        });
        row.appendChild(del);
      }
      menu.appendChild(row);
    };

    const defaultCustomRange = resolveCustomPlayRange(tl);
    addOpt("None", !tl.activeRangeId, () => this.setActivePlayRange(null));
    addOpt(
      `Custom (${defaultCustomRange.startFrame + 1}–${defaultCustomRange.endFrame + 1})`,
      tl.activeRangeId === CUSTOM_PLAY_RANGE_ID,
      () => this.setActivePlayRange(CUSTOM_PLAY_RANGE_ID),
      resolveUiColor(defaultCustomRange.color)
    );

    if (ranges.length > 0) {
      const div = document.createElement("div");
      div.className = "pryma-context-divider";
      menu.appendChild(div);
    }

    for (const r of ranges) {
      addOpt(
        `${r.name} (${r.startFrame + 1}–${r.endFrame + 1})`,
        tl.activeRangeId === r.id,
        () => this.setActivePlayRange(r.id),
        resolveUiColor(r.color),
        () => this.deletePlayRange(r.id)
      );
    }

    const div2 = document.createElement("div");
    div2.className = "pryma-context-divider";
    menu.appendChild(div2);
    addOpt("+ New Range at Current Frame", false, () =>
      this.createRangeAtCurrentFrame()
    );

    document.body.appendChild(menu);
    const btnRect = this.rangeSelectBtn.getBoundingClientRect();
    const menuRect = menu.getBoundingClientRect();
    menu.style.left = `${Math.max(8, Math.min(btnRect.left, window.innerWidth - menuRect.width - 8))}px`;
    menu.style.top = `${Math.max(8, btnRect.top - menuRect.height - 4)}px`;

    const onOut = (ev: PointerEvent) => {
      if (
        ev.target instanceof Node &&
        !menu.contains(ev.target) &&
        !this.rangeSelectBtn.contains(ev.target)
      ) {
        this.closeRangeDropdown();
      }
    };
    this.rangeDropdownOutside = onOut;
    window.addEventListener("pointerdown", onOut, true);
    this.rangeDropdownEl = menu;
  }

  private openRangeContextMenu(
    range: TimelinePlayRange,
    clientX: number,
    clientY: number
  ): void {
    this.closeContextMenu();
    this.closeRangeDropdown();

    const menu = document.createElement("div");
    menu.className = "pryma-guide-menu";

    const title = document.createElement("div");
    title.className = "pryma-ruler-popover-title";
    title.textContent = "Play Range";

    const originalName = range.name;
    const nameField = document.createElement("label");
    nameField.className = "pryma-modal-field is-stacked";
    const nameLbl = document.createElement("span");
    nameLbl.textContent = "Name";
    const nameInput = document.createElement("input");
    nameInput.type = "text";
    nameInput.className = "pryma-modal-input";
    nameInput.maxLength = MAX_PLAY_RANGE_NAME_LENGTH;
    nameInput.value = range.name.slice(0, MAX_PLAY_RANGE_NAME_LENGTH);
    nameInput.addEventListener("input", () => {
      const next = nameInput.value.trim().slice(0, MAX_PLAY_RANGE_NAME_LENGTH);
      if (next) {
        delete range.linkedNodeId;
        range.name = next;
        this.hub.doc.markDirty();
        this.syncAndRender();
      }
    });
    nameInput.addEventListener("keydown", (e) => {
      if (e.key === "Enter") {
        e.preventDefault();
        this.closeContextMenu();
      } else if (e.key === "Escape") {
        e.preventDefault();
        range.name = originalName;
        this.hub.doc.markDirty();
        this.syncAndRender();
        this.closeContextMenu();
      }
    });
    nameField.append(nameLbl, nameInput);

    const stateSlot = document.createElement("div");
    const renderStateSlot = () => {
      stateSlot.innerHTML = "";
      if (range.linkedNodeId) {
        const unlinkBtn = document.createElement("button");
        unlinkBtn.type = "button";
        unlinkBtn.className = "pryma-btn-compact";
        unlinkBtn.style.width = "100%";
        unlinkBtn.textContent = "Unlink from Track";
        unlinkBtn.title = "Detach from track so this range can be edited freely";
        unlinkBtn.addEventListener("click", () => {
          delete range.linkedNodeId;
          this.hub.doc.markDirty();
          this.syncAndRender();
          renderStateSlot();
        });
        stateSlot.appendChild(unlinkBtn);
      } else {
        const lockRow = document.createElement("div");
        lockRow.className = "pryma-switch-row";
        const lockLbl = document.createElement("span");
        lockLbl.className = "pryma-switch-label";
        lockLbl.textContent = "Lock Range";
        const lockSwitch = document.createElement("button");
        lockSwitch.type = "button";
        lockSwitch.className = `pryma-switch ${range.locked ? "is-on" : ""}`;
        const thumb = document.createElement("span");
        thumb.className = "pryma-switch-thumb";
        lockSwitch.appendChild(thumb);
        lockRow.addEventListener("click", (e) => {
          e.preventDefault();
          range.locked = !range.locked;
          lockSwitch.classList.toggle("is-on", Boolean(range.locked));
          this.hub.doc.markDirty();
          this.syncAndRender();
        });
        lockRow.append(lockLbl, lockSwitch);
        stateSlot.appendChild(lockRow);
      }
    };
    renderStateSlot();

    const colorLabel = document.createElement("div");
    colorLabel.className = "pryma-ruler-popover-label";
    colorLabel.textContent = "Color";

    const colorGrid = document.createElement("div");
    colorGrid.className = "pryma-ruler-color-grid is-cols-7";
    const colorDots: HTMLButtonElement[] = [];
    const resolvedRangeColor = resolveUiColor(range.color).toLowerCase();
    for (const hex of getUiColors()) {
      const dot = document.createElement("button");
      dot.type = "button";
      dot.className = `pryma-ruler-color-dot ${
        resolvedRangeColor === hex.toLowerCase() ? "is-selected" : ""
      }`;
      dot.style.backgroundColor = hex;
      dot.title = hex;
      dot.addEventListener("click", () => {
        delete range.linkedNodeId;
        range.color = hex;
        for (const d of colorDots) {
          d.classList.toggle("is-selected", d === dot);
        }
        this.hub.doc.markDirty();
        this.syncAndRender();
      });
      colorDots.push(dot);
      colorGrid.appendChild(dot);
    }

    const deleteBtn = document.createElement("button");
    deleteBtn.type = "button";
    deleteBtn.className = "pryma-btn-compact pryma-guide-delete-btn";
    deleteBtn.textContent = "Delete Range";
    deleteBtn.addEventListener("click", () => {
      this.closeContextMenu();
      this.deletePlayRange(range.id);
    });

    menu.append(
      title,
      nameField,
      stateSlot,
      colorLabel,
      colorGrid,
      deleteBtn
    );

    document.body.appendChild(menu);
    const rect = menu.getBoundingClientRect();
    menu.style.left = `${Math.max(8, Math.min(clientX, window.innerWidth - rect.width - 8))}px`;
    menu.style.top = `${Math.max(8, Math.min(clientY, window.innerHeight - rect.height - 8))}px`;

    const onOut = (ev: PointerEvent) => {
      if (ev.target instanceof Node && !menu.contains(ev.target)) {
        this.closeContextMenu();
        this.closeRangeDropdown();
      }
    };
    this.contextOutsideHandler = onOut;
    window.addEventListener("pointerdown", onOut, true);
    this.contextMenuEl = menu;
  }

  private computeTrackRangeBounds(
    nodeId: string
  ): { startFrame: number; endFrame: number } | null {
    const rowIndex = this.rows.findIndex((r) => r.node.id === nodeId);
    if (rowIndex === -1) return null;
    const row = this.rows[rowIndex];
    if (row.isContainer) {
      const span = getFolderSpanRange(this.rows, rowIndex);
      if (span) {
        return {
          startFrame: Math.max(0, span.start),
          endFrame: Math.max(span.start, span.end - 1),
        };
      }
      return { startFrame: 0, endFrame: 0 };
    }

    const cels = row.track.cels;
    if (cels.length > 0) {
      let minStart = Infinity;
      let maxEnd = 0;
      for (const cel of cels) {
        minStart = Math.min(minStart, cel.startFrame);
        maxEnd = Math.max(maxEnd, cel.startFrame + Math.max(1, cel.duration) - 1);
      }
      return {
        startFrame: Math.max(0, minStart),
        endFrame: Math.max(minStart, maxEnd),
      };
    }

    let minF = Infinity;
    let maxF = 0;
    for (const k of row.track.keyframes) {
      minF = Math.min(minF, k.frame);
      maxF = Math.max(maxF, k.frame);
    }
    for (const k of row.track.opacityKeyframes) {
      minF = Math.min(minF, k.frame);
      maxF = Math.max(maxF, k.frame);
    }
    for (const k of row.track.levelsKeyframes ?? []) {
      minF = Math.min(minF, k.frame);
      maxF = Math.max(maxF, k.frame);
    }
    for (const k of row.track.hsbKeyframes ?? []) {
      minF = Math.min(minF, k.frame);
      maxF = Math.max(maxF, k.frame);
    }
    if (minF !== Infinity) {
      return { startFrame: Math.max(0, minF), endFrame: Math.max(minF, maxF) };
    }
    return { startFrame: 0, endFrame: 0 };
  }

  private syncLinkedPlayRanges(): void {
    if (!this.hub.doc.hasActiveDocument()) return;
    const tl = this.getTimelineData();
    const list = tl.playRanges;
    if (!list || list.length === 0) return;

    let changed = false;
    const kept: TimelinePlayRange[] = [];
    for (const r of list) {
      if (!r.linkedNodeId) {
        kept.push(r);
        continue;
      }
      const node = this.hub.doc.findNode(r.linkedNodeId);
      if (!node) {
        changed = true;
        if (tl.activeRangeId === r.id) {
          tl.activeRangeId = null;
        }
        continue;
      }
      const nextName = node.name.slice(0, MAX_PLAY_RANGE_NAME_LENGTH);
      if (r.name !== nextName) {
        r.name = nextName;
        changed = true;
      }
      if (node.color && r.color !== node.color) {
        r.color = node.color;
        changed = true;
      }
      const bounds = this.computeTrackRangeBounds(node.id);
      if (
        bounds &&
        (r.startFrame !== bounds.startFrame || r.endFrame !== bounds.endFrame)
      ) {
        r.startFrame = bounds.startFrame;
        r.endFrame = bounds.endFrame;
        changed = true;
      }
      kept.push(r);
    }
    if (kept.length !== list.length) {
      tl.playRanges = kept;
    }
    if (changed) {
      this.hub.doc.setTimelineData(tl, false);
    }
  }

  private createOrActivateTrackPlayRange(nodeId: string): void {
    if (!this.hub.doc.hasActiveDocument()) return;
    const node = this.hub.doc.findNode(nodeId);
    if (!node) return;
    const tl = this.getTimelineData();
    const existing = tl.playRanges?.find((r) => r.linkedNodeId === nodeId);
    if (existing) {
      this.setActivePlayRange(existing.id);
      return;
    }

    const before = cloneTimelineData(tl);
    const after = cloneTimelineData(before);
    const list = after.playRanges ?? (after.playRanges = []);
    const palette = [UI_COLORS[4], UI_COLORS[3], UI_COLORS[1], UI_COLORS[6], UI_COLORS[0]];
    const bounds = this.computeTrackRangeBounds(nodeId) ?? {
      startFrame: 0,
      endFrame: 0,
    };
    const newRange: TimelinePlayRange = {
      id: crypto.randomUUID(),
      name: node.name.slice(0, MAX_PLAY_RANGE_NAME_LENGTH),
      startFrame: bounds.startFrame,
      endFrame: bounds.endFrame,
      color: node.color ?? palette[list.length % palette.length],
      linkedNodeId: nodeId,
    };
    list.push(newRange);
    after.activeRangeId = newRange.id;
    this.hub.doc.setTimelineData(after);
    this.pushTimelineCommand(
      `Timeline: Link Range (${newRange.name})`,
      before,
      after
    );
    this.syncAndRender();
  }

  private openTrackContextMenu(
    row: FlattenedTimelineRow,
    clientX: number,
    clientY: number
  ): void {
    this.closeContextMenu();
    this.closeRangeDropdown();

    const tl = this.getTimelineData();
    const existing = tl.playRanges?.find((r) => r.linkedNodeId === row.node.id);

    const menu = document.createElement("div");
    menu.className = "pryma-context-menu";

    const btn = document.createElement("button");
    btn.type = "button";
    btn.className = "pryma-context-item";
    btn.textContent = existing ? "Activate Track Play Range" : "Create Play Range";
    btn.addEventListener("click", () => {
      this.closeContextMenu();
      this.createOrActivateTrackPlayRange(row.node.id);
    });
    menu.appendChild(btn);

    const freshTrack = tl.tracks.find((t) => t.id === row.track.id) ?? row.track;
    const onionBtn = document.createElement("button");
    onionBtn.type = "button";
    onionBtn.className = "pryma-context-item";

    const onionLabel = document.createElement("span");
    onionLabel.textContent = "Onion Skin";
    onionBtn.appendChild(onionLabel);

    if (freshTrack.onionSkin) {
      const checkEl = document.createElement("span");
      checkEl.className = "pryma-context-check";
      checkEl.textContent = "✓";
      onionBtn.appendChild(checkEl);
    }

    onionBtn.addEventListener("click", () => {
      this.closeContextMenu();
      this.toggleTrackOnionSkin(row.track.id);
    });
    menu.appendChild(onionBtn);

    document.body.appendChild(menu);
    const rect = menu.getBoundingClientRect();
    menu.style.left = `${Math.max(8, Math.min(clientX, window.innerWidth - rect.width - 8))}px`;
    menu.style.top = `${Math.max(8, Math.min(clientY, window.innerHeight - rect.height - 8))}px`;

    const onOut = (ev: PointerEvent) => {
      if (ev.target instanceof Node && !menu.contains(ev.target)) {
        this.closeContextMenu();
      }
    };
    this.contextOutsideHandler = onOut;
    window.addEventListener("pointerdown", onOut, true);
    this.contextMenuEl = menu;
  }

  private deletePlayRange(rangeId: string): void {
    if (rangeId === CUSTOM_PLAY_RANGE_ID) return;
    const before = cloneTimelineData(this.getTimelineData());
    const after = cloneTimelineData(before);
    after.playRanges = (after.playRanges ?? []).filter((r) => r.id !== rangeId);
    if (after.activeRangeId === rangeId) {
      after.activeRangeId = null;
    }
    this.hub.doc.setTimelineData(after);
    this.pushTimelineCommand("Timeline: Delete Play Range", before, after);
    this.syncAndRender();
  }

  private renderTracksAndGrid(): void {
    this.trackListEl.innerHTML = "";
    this.lanesEl.classList.toggle("is-playing", this.isPlaying);
    if (
      this.dragEdit &&
      this.dragEdit.kind !== "key-move" &&
      this.dragEdit.kind !== "folder-span" &&
      this.dragEdit.kind !== "cel-group-move" &&
      this.dragEdit.kind !== "cel-group-reorder"
    ) {
      this.lanesEl.classList.add("is-cel-dragging");
    } else {
      this.lanesEl.classList.remove("is-cel-dragging");
    }
    this.lanesEl.innerHTML = "";

    const activeNodeId = this.hub.doc.hasActiveDocument()
      ? this.hub.doc.getState().activeNodeId
      : null;
    const currentFrame = this.hub.doc.hasActiveDocument()
      ? this.getTimelineData().currentFrame
      : 0;

    let visibleRowIndex = 0;
    for (let rowIndex = 0; rowIndex < this.rows.length; rowIndex++) {
      const row = this.rows[rowIndex];
      if (row.hiddenInUi) continue;

      const isOddRow = visibleRowIndex % 2 === 1;
      visibleRowIndex++;

      const isTrackActive =
        !this.isPlaying &&
        activeNodeId !== null &&
        (row.node.id === activeNodeId ||
          row.track.cels.some((c) => c.layerId === activeNodeId));

      const trackRow = document.createElement("div");
      trackRow.className = "pryma-timeline-track-row";
      trackRow.dataset.trackId = row.track.id;
      trackRow.dataset.nodeId = row.node.id;
      if (isOddRow) trackRow.classList.add("is-odd");
      if (isTrackActive) {
        trackRow.classList.add("is-active");
      }
      trackRow.style.paddingLeft = `${8 + row.depth * 12}px`;
      trackRow.addEventListener("contextmenu", (e) => {
        e.preventDefault();
        e.stopPropagation();
        this.openTrackContextMenu(row, e.clientX, e.clientY);
      });

      const visBtn = document.createElement("button");
      visBtn.type = "button";
      visBtn.className = "pryma-layer-vis";
      const hiddenByAncestor = row.node.visible && this.hub.doc.isHiddenByAncestor(row.node);
      setIcon(
        visBtn,
        !row.node.visible
          ? "eyeClosed"
          : hiddenByAncestor
            ? "eyeDotted"
            : row.track.onionSkin
              ? "eyeTimelineOnion"
              : "eyeOpen"
      );
      visBtn.title = !row.node.visible
        ? "Show (Right-click: toggle Onion Skin)"
        : hiddenByAncestor
          ? "Hidden by parent folder (Right-click: toggle Onion Skin)"
          : row.track.onionSkin
            ? "Hide (Onion Skin ON · Right-click to toggle)"
            : "Hide (Right-click: toggle Onion Skin)";
      if (row.node.color) {
        visBtn.style.color = resolveUiColor(row.node.color);
      }
      visBtn.addEventListener("contextmenu", (e) => {
        e.preventDefault();
        e.stopPropagation();
        this.toggleTrackOnionSkin(row.track.id);
      });
      visBtn.addEventListener("click", (e) => {
        e.stopPropagation();
        const nodeId = row.node.id;
        const wasVisible = row.node.visible;
        const cmd: Command = {
          id: crypto.randomUUID(),
          label: wasVisible ? "Hide Layer" : "Show Layer",
          execute: () => {
            this.hub.doc.updateNodeProps(nodeId, { visible: !wasVisible });
          },
          undo: () => {
            this.hub.doc.updateNodeProps(nodeId, { visible: wasVisible });
          },
        };
        this.hub.history.execute(cmd);
      });
      trackRow.appendChild(visBtn);

      if (row.hasAnimatedChildren) {
        const collapseBtn = document.createElement("button");
        collapseBtn.type = "button";
        collapseBtn.className = "pryma-timeline-collapse-btn";
        collapseBtn.textContent = row.track.collapsed ? "▸" : "▾";
        collapseBtn.title = row.track.collapsed ? "Expand group" : "Collapse group";
        collapseBtn.addEventListener("click", (e) => {
          e.stopPropagation();
          const tl = this.getTimelineData();
          const nextTracks = tl.tracks.map((t) =>
            t.id === row.track.id ? { ...t, collapsed: !t.collapsed } : t
          );
          this.hub.doc.setTimelineData({ ...tl, tracks: nextTracks });
          this.syncAndRender();
        });
        trackRow.appendChild(collapseBtn);
      }

      const nameEl = document.createElement("span");
      nameEl.className = "pryma-timeline-track-name";
      nameEl.textContent = row.node.name;
      trackRow.appendChild(nameEl);

      const hasMoveKeys = row.track.keyframes.length > 0;
      const isMoveExpanded = this.expandedMoveTracks.has(row.track.id);
      const moveBtn = document.createElement("button");
      moveBtn.type = "button";
      moveBtn.className = "pryma-timeline-keys-btn";
      if (hasMoveKeys) {
        moveBtn.classList.add("has-keys");
        moveBtn.style.color = resolveUiColor("palette:3");
      }
      if (isMoveExpanded) moveBtn.classList.add("is-active");
      setIcon(moveBtn, "move");
      moveBtn.title = "Toggle Movement sub-track";
      moveBtn.addEventListener("click", (e) => {
        e.stopPropagation();
        if (this.expandedMoveTracks.has(row.track.id)) {
          this.expandedMoveTracks.delete(row.track.id);
        } else {
          this.expandedMoveTracks.add(row.track.id);
        }
        this.renderTracksAndGrid();
      });

      const hasOpacityKeys = row.track.opacityKeyframes.length > 0;
      const isOpacityExpanded = this.expandedOpacityTracks.has(row.track.id);
      const opacityBtn = document.createElement("button");
      opacityBtn.type = "button";
      opacityBtn.className = "pryma-timeline-keys-btn";
      if (hasOpacityKeys) {
        opacityBtn.classList.add("has-keys");
        opacityBtn.style.color = resolveUiColor("palette:2");
      }
      if (isOpacityExpanded) opacityBtn.classList.add("is-active");
      setIcon(opacityBtn, "opacityKey");
      opacityBtn.title = "Toggle Opacity sub-track";
      opacityBtn.addEventListener("click", (e) => {
        e.stopPropagation();
        if (this.expandedOpacityTracks.has(row.track.id)) {
          this.expandedOpacityTracks.delete(row.track.id);
        } else {
          this.expandedOpacityTracks.add(row.track.id);
        }
        this.renderTracksAndGrid();
      });

      const hasLevelsKeys = Boolean(
        row.track.levelsKeyframes && row.track.levelsKeyframes.length > 0
      );
      const isLevelsExpanded = this.expandedLevelsTracks.has(row.track.id);
      const levelsBtn = document.createElement("button");
      levelsBtn.type = "button";
      levelsBtn.className = "pryma-timeline-keys-btn";
      if (hasLevelsKeys) {
        levelsBtn.classList.add("has-keys");
        levelsBtn.style.color = "#c084fc";
      }
      if (isLevelsExpanded) levelsBtn.classList.add("is-active");
      setIcon(levelsBtn, "levelsKey");
      levelsBtn.title = "Toggle Levels sub-track";
      levelsBtn.addEventListener("click", (e) => {
        e.stopPropagation();
        if (this.expandedLevelsTracks.has(row.track.id)) {
          this.expandedLevelsTracks.delete(row.track.id);
        } else {
          this.expandedLevelsTracks.add(row.track.id);
        }
        this.renderTracksAndGrid();
      });

      const hasHsbKeys = Boolean(
        row.track.hsbKeyframes && row.track.hsbKeyframes.length > 0
      );
      const isHsbExpanded = this.expandedHsbTracks.has(row.track.id);
      const hsbBtn = document.createElement("button");
      hsbBtn.type = "button";
      hsbBtn.className = "pryma-timeline-keys-btn";
      if (hasHsbKeys) {
        hsbBtn.classList.add("has-keys");
        hsbBtn.style.color = "#f472b6";
      }
      if (isHsbExpanded) hsbBtn.classList.add("is-active");
      setIcon(hsbBtn, "hsbKey");
      hsbBtn.title = "Toggle Hue / Saturation sub-track";
      hsbBtn.addEventListener("click", (e) => {
        e.stopPropagation();
        if (this.expandedHsbTracks.has(row.track.id)) {
          this.expandedHsbTracks.delete(row.track.id);
        } else {
          this.expandedHsbTracks.add(row.track.id);
        }
        this.renderTracksAndGrid();
      });

      trackRow.append(moveBtn, opacityBtn, levelsBtn, hsbBtn);

      trackRow.addEventListener("click", () => {
        this.preferredTrackId = row.track.id;
        this.hub.doc.setActiveNode(row.node.id);
      });
      this.trackListEl.appendChild(trackRow);

      // Right grid lane
      const laneRow = document.createElement("div");
      laneRow.className = "pryma-timeline-lane-row";
      if (isOddRow) laneRow.classList.add("is-odd");
      if (isTrackActive) {
        laneRow.classList.add("is-active");
      }

      if (this.dragEdit && this.dragEdit.moved) {
        const isTrackDragged =
          (this.dragEdit.kind === "cel-move" ||
            this.dragEdit.kind === "cel-reorder" ||
            this.dragEdit.kind === "cel-left" ||
            this.dragEdit.kind === "cel-right") &&
          this.dragEdit.trackId === row.track.id;
        const isFolderDragged = this.dragEdit.kind === "folder-span";
        const isGroupDragged =
          this.dragEdit.kind === "cel-group-move" ||
          this.dragEdit.kind === "cel-group-reorder";
        if (isTrackDragged || isFolderDragged || isGroupDragged) {
          const origTrack = this.dragEdit.origData.tracks.find(
            (t) => t.id === row.track.id
          );
          if (origTrack) {
            for (const origCel of origTrack.cels) {
              if (
                isGroupDragged &&
                (this.dragEdit.kind === "cel-group-move" ||
                  this.dragEdit.kind === "cel-group-reorder") &&
                !this.dragEdit.celIds.has(origCel.id)
              ) {
                continue;
              }
              const ghostEl = document.createElement("div");
              ghostEl.className = "pryma-timeline-cel-ghost";
              const ghostPad = origCel.startFrame === 0 ? 2 : 1;
              ghostEl.style.left = `${origCel.startFrame * CELL_WIDTH + ghostPad}px`;
              ghostEl.style.width = `${Math.max(6, origCel.duration * CELL_WIDTH - (ghostPad + 2))}px`;
              laneRow.appendChild(ghostEl);
            }
          }
        }
      }

      if (row.isContainer) {
        const span = getFolderSpanRange(this.rows, rowIndex);
        if (span) {
          const spanEl = document.createElement("div");
          spanEl.className = "pryma-timeline-folder-span";
          spanEl.style.left = `${span.start * CELL_WIDTH + 1}px`;
          spanEl.style.width = `${Math.max(1, span.end - span.start) * CELL_WIDTH - 3}px`;
          if (row.node.color) {
            const [r, g, b] = unpackRgba(hexToPacked(resolveUiColor(row.node.color)));
            spanEl.style.backgroundColor = `rgba(${r}, ${g}, ${b}, 0.3)`;
            spanEl.style.borderColor = `rgba(${r}, ${g}, ${b}, 0.65)`;
          }
          spanEl.title = `${row.node.name} clip (${span.end - span.start}f) — Drag to shift subtree`;
          spanEl.addEventListener("pointerdown", (e) => {
            if (e.button !== 0) return;
            e.preventDefault();
            e.stopPropagation();
            this.beginDragEdit({
              kind: "folder-span",
              rowIndex,
              origData: cloneTimelineData(this.getTimelineData()),
              startClientX: e.clientX,
              moved: false,
            });
          });
          laneRow.appendChild(spanEl);
        }
      }

      // Build sequential layer numbering (1, 2, 3...) and per-layer clone hierarchy (1, 2, ...)
      const origNumByLayerId = new Map<string, number>();
      if (row.node.kind === "folder") {
        let seq = 1;
        for (let i = row.node.children.length - 1; i >= 0; i--) {
          const ch = row.node.children[i];
          if (ch.kind === "layer" && (ch.timelineRole ?? "cel") === "cel") {
            origNumByLayerId.set(ch.id, seq++);
          }
        }
      }
      const sortedCels = [...row.track.cels].sort((a, b) => a.startFrame - b.startFrame);

      const handlesByCelId = new Map<
        string,
        { left: HTMLElement; right: HTMLElement }
      >();
      const isMultiCelSelected = this.selectedCelIds.size > 1;
      for (const cel of row.track.cels) {
        const celEl = document.createElement("div");
        celEl.className = "pryma-timeline-cel";
        celEl.dataset.celId = cel.id;
        if (
          this.dragEdit &&
          (("celId" in this.dragEdit && this.dragEdit.celId === cel.id) ||
            ((this.dragEdit.kind === "cel-group-move" ||
              this.dragEdit.kind === "cel-group-reorder") &&
              this.dragEdit.celIds.has(cel.id)))
        ) {
          celEl.classList.add("is-drag-target");
        }
        const isCelSelected = this.selectedCelIds.has(cel.id);
        if (isCelSelected) {
          celEl.classList.add("is-selected");
        }
        const containsCurrentFrame =
          currentFrame >= cel.startFrame &&
          currentFrame < cel.startFrame + Math.max(1, cel.duration);
        const layerNode = this.hub.doc.findNode(cel.layerId);
        const layerVisible = Boolean(
          layerNode?.visible && !this.hub.doc.isHiddenByAncestor(layerNode)
        );
        const underScrubberVisible = containsCurrentFrame && layerVisible;
        const singleDrawActive =
          cel.layerId === activeNodeId && underScrubberVisible;
        celEl.dataset.underScrubberVisible = underScrubberVisible ? "1" : "0";
        celEl.dataset.drawActiveSingle = singleDrawActive ? "1" : "0";
        const isDrawActive = this.isPlaying
          ? false
          : isMultiCelSelected
            ? isCelSelected && underScrubberVisible
            : singleDrawActive;
        if (isDrawActive) {
          celEl.classList.add("is-active");
        }
        if (cel.isClone) {
          celEl.classList.add("is-clone");
        }
        const leftPad = cel.startFrame === 0 ? 2 : 1;
        celEl.style.left = `${cel.startFrame * CELL_WIDTH + leftPad}px`;
        celEl.style.width = `${Math.max(1, cel.duration) * CELL_WIDTH - (leftPad + 2)}px`;
        if (layerNode?.color) {
          const [r, g, b] = unpackRgba(hexToPacked(resolveUiColor(layerNode.color)));
          celEl.style.backgroundColor = cel.isClone
            ? `rgba(${r}, ${g}, ${b}, 0.16)`
            : `rgba(${r}, ${g}, ${b}, 0.3)`;
          const borderAlpha = cel.isClone ? 0.38 : 0.72;
          celEl.style.setProperty(
            "--cel-handle-color",
            `rgba(${r}, ${g}, ${b}, ${borderAlpha})`
          );
          celEl.style.setProperty(
            "--cel-handle-color-hover",
            `rgba(${r}, ${g}, ${b}, ${Math.min(1, borderAlpha + 0.18)})`
          );
        }
        celEl.title = `${layerNode?.name ?? "Cel"}${cel.isClone ? " [Clone]" : ""} (F${cel.startFrame + 1}, ${cel.duration}f)`;

        const reorderHandle = document.createElement("div");
        reorderHandle.className = "pryma-timeline-cel-reorder";
        reorderHandle.title = "Drag to reorder / insert cel";
        reorderHandle.addEventListener("pointerdown", (e) => {
          if (e.button !== 0) return;
          e.preventDefault();
          e.stopPropagation();
          if (this.selectedCelIds.size > 1 && this.selectedCelIds.has(cel.id)) {
            const tlNow = cloneTimelineData(this.getTimelineData());
            let minStart = Infinity;
            for (const t of tlNow.tracks) {
              for (const c of t.cels) {
                if (this.selectedCelIds.has(c.id)) {
                  minStart = Math.min(minStart, c.startFrame);
                }
              }
            }
            this.beginDragEdit({
              kind: "cel-group-reorder",
              celIds: new Set(this.selectedCelIds),
              minStart: Number.isFinite(minStart) ? minStart : 0,
              origData: tlNow,
              startClientX: e.clientX,
              moved: false,
            });
          } else {
            this.selectCelsForManipulation([cel.id], {
              rowIndex,
              startFrame: cel.startFrame,
            });
            this.beginDragEdit({
              kind: "cel-reorder",
              trackId: row.track.id,
              celId: cel.id,
              origData: cloneTimelineData(this.getTimelineData()),
              origStart: cel.startFrame,
              origDuration: cel.duration,
              startClientX: e.clientX,
              moved: false,
            });
          }
        });

        const leftHandle = document.createElement("div");
        leftHandle.className = "pryma-timeline-cel-handle is-left";
        if (
          this.dragEdit?.kind === "cel-pair-roll" &&
          this.dragEdit.rightCelId === cel.id
        ) {
          leftHandle.classList.add("is-pair-active");
        }
        leftHandle.addEventListener("pointerdown", (e) => {
          if (e.button !== 0) return;
          e.preventDefault();
          e.stopPropagation();
          this.selectCelsForManipulation([cel.id], {
            rowIndex,
            startFrame: cel.startFrame,
          });
          this.beginDragEdit({
            kind: "cel-left",
            trackId: row.track.id,
            celId: cel.id,
            origData: cloneTimelineData(this.getTimelineData()),
            origStart: cel.startFrame,
            origDuration: cel.duration,
            startClientX: e.clientX,
            moved: false,
          });
        });

        const rightHandle = document.createElement("div");
        rightHandle.className = "pryma-timeline-cel-handle is-right";
        if (
          this.dragEdit?.kind === "cel-pair-roll" &&
          this.dragEdit.leftCelId === cel.id
        ) {
          rightHandle.classList.add("is-pair-active");
        }
        rightHandle.addEventListener("pointerdown", (e) => {
          if (e.button !== 0) return;
          e.preventDefault();
          e.stopPropagation();
          this.selectCelsForManipulation([cel.id], {
            rowIndex,
            startFrame: cel.startFrame,
          });
          this.beginDragEdit({
            kind: "cel-right",
            trackId: row.track.id,
            celId: cel.id,
            origData: cloneTimelineData(this.getTimelineData()),
            origStart: cel.startFrame,
            origDuration: cel.duration,
            startClientX: e.clientX,
            moved: false,
          });
        });

        celEl.append(reorderHandle, leftHandle, rightHandle);
        handlesByCelId.set(cel.id, { left: leftHandle, right: rightHandle });

        const origNum = origNumByLayerId.get(cel.layerId);
        if (cel.isClone) {
          const cloneBadge = document.createElement("span");
          cloneBadge.className = "pryma-timeline-cel-clone-badge";
          cloneBadge.textContent = "C";
          celEl.appendChild(cloneBadge);
        }

        if (!row.isIndependentTrack) {
          const labelEl = document.createElement("span");
          labelEl.className = "pryma-timeline-cel-label";
          labelEl.textContent =
            origNum !== undefined ? String(origNum) : (layerNode?.name ?? "");
          celEl.appendChild(labelEl);
        }

        celEl.addEventListener("pointerdown", (e) => {
          if (e.button !== 0) return;
          e.preventDefault();
          e.stopPropagation();

          if (e.shiftKey) {
            let anchor = this.lastSelectedCelAnchor;
            if (!anchor) {
              const curActiveId = this.hub.doc.getState().activeNodeId;
              for (let rIdx = 0; rIdx < this.rows.length; rIdx++) {
                const r = this.rows[rIdx];
                if (r.hiddenInUi || r.isContainer) continue;
                const found = r.track.cels.find(
                  (c) => this.selectedCelIds.has(c.id) || (!c.isClone && c.layerId === curActiveId)
                );
                if (found) {
                  anchor = { rowIndex: rIdx, startFrame: found.startFrame, celId: found.id };
                  this.lastSelectedCelAnchor = anchor;
                  break;
                }
              }
            }

            if (anchor) {
              if (!(e.metaKey || e.ctrlKey)) {
                this.selectedCelIds.clear();
              }
              // Select linearly in reading order (top-to-bottom track rows, left-to-right frames)
              // to match the hierarchical layer sequence in the Layers panel.
              const orderedCels: Array<{ id: string; rowIndex: number; startFrame: number }> = [];
              for (let rIdx = 0; rIdx < this.rows.length; rIdx++) {
                const targetRow = this.rows[rIdx];
                if (!targetRow || targetRow.hiddenInUi || targetRow.isContainer) continue;
                const sorted = [...targetRow.track.cels].sort(
                  (a, b) => a.startFrame - b.startFrame
                );
                for (const c of sorted) {
                  orderedCels.push({
                    id: c.id,
                    rowIndex: rIdx,
                    startFrame: c.startFrame,
                  });
                }
              }

              const targetIdx = orderedCels.findIndex((item) => item.id === cel.id);
              let anchorIdx = anchor.celId
                ? orderedCels.findIndex((item) => item.id === anchor.celId)
                : -1;
              if (anchorIdx === -1) {
                anchorIdx = orderedCels.findIndex(
                  (item) =>
                    item.rowIndex === anchor.rowIndex &&
                    item.startFrame === anchor.startFrame
                );
              }
              if (anchorIdx !== -1 && targetIdx !== -1) {
                const lo = Math.min(anchorIdx, targetIdx);
                const hi = Math.max(anchorIdx, targetIdx);
                for (let i = lo; i <= hi; i++) {
                  this.selectedCelIds.add(orderedCels[i].id);
                }
              } else {
                this.selectedCelIds.add(cel.id);
              }
            } else {
              this.selectedCelIds.add(cel.id);
              this.lastSelectedCelAnchor = {
                rowIndex,
                startFrame: cel.startFrame,
                celId: cel.id,
              };
            }
            this.emitSelectedCelsToLayers();
            this.syncAndRender();
            return;
          }

          if (e.metaKey || e.ctrlKey) {
            if (this.selectedCelIds.has(cel.id)) {
              this.selectedCelIds.delete(cel.id);
            } else {
              this.selectedCelIds.add(cel.id);
            }
            this.lastSelectedCelAnchor = {
              rowIndex,
              startFrame: cel.startFrame,
              celId: cel.id,
            };
            this.emitSelectedCelsToLayers();
            this.syncAndRender();
            return;
          }

          if (!this.selectedCelIds.has(cel.id)) {
            this.selectCelsForManipulation([cel.id], {
              rowIndex,
              startFrame: cel.startFrame,
              celId: cel.id,
            });
          }

          if (this.selectedCelIds.size > 1) {
            const tlNow = cloneTimelineData(this.getTimelineData());
            let minStart = Infinity;
            for (const t of tlNow.tracks) {
              for (const c of t.cels) {
                if (this.selectedCelIds.has(c.id)) {
                  minStart = Math.min(minStart, c.startFrame);
                }
              }
            }
            this.beginDragEdit({
              kind: "cel-group-move",
              celIds: new Set(this.selectedCelIds),
              minStart: Number.isFinite(minStart) ? minStart : 0,
              origData: tlNow,
              startClientX: e.clientX,
              moved: false,
            });
          } else {
            this.beginDragEdit({
              kind: "cel-move",
              trackId: row.track.id,
              celId: cel.id,
              origData: cloneTimelineData(this.getTimelineData()),
              origStart: cel.startFrame,
              origDuration: cel.duration,
              startClientX: e.clientX,
              moved: false,
            });
          }
        });

        celEl.addEventListener("click", (e) => {
          e.stopPropagation();
          if (this.suppressNextCelClick || e.shiftKey || e.metaKey || e.ctrlKey) {
            return;
          }
          if (this.selectedCelIds.size > 1) {
            this.selectedCelIds.clear();
            this.selectedCelIds.add(cel.id);
            this.lastSelectedCelAnchor = { rowIndex, startFrame: cel.startFrame, celId: cel.id };
            this.emitSelectedCelsToLayers();
            this.syncAndRender();
          } else {
            this.lastSelectedCelAnchor = { rowIndex, startFrame: cel.startFrame, celId: cel.id };
          }
          this.preferredTrackId = row.track.id;
          this.isSyncingSelection = true;
          try {
            this.hub.doc.setActiveNode(cel.layerId);
          } finally {
            this.isSyncingSelection = false;
          }
          this.goToFrame(cel.startFrame, false);
        });

        celEl.addEventListener("contextmenu", (e) => {
          e.preventDefault();
          e.stopPropagation();
          this.openCelContextMenu(e.clientX, e.clientY, row.track, cel);
        });

        laneRow.appendChild(celEl);
      }

      for (let i = 0; i < sortedCels.length - 1; i++) {
        const leftCel = sortedCels[i];
        const rightCel = sortedCels[i + 1];
        const boundaryFrame = leftCel.startFrame + Math.max(1, leftCel.duration);
        if (boundaryFrame !== rightCel.startFrame) continue;

        const leftPairHandle = handlesByCelId.get(leftCel.id)?.right;
        const rightPairHandle = handlesByCelId.get(rightCel.id)?.left;
        const pairHandle = document.createElement("div");
        pairHandle.className = "pryma-timeline-cel-pair-handle";
        pairHandle.style.left = `${boundaryFrame * CELL_WIDTH - 3}px`;
        pairHandle.title = "Drag to adjust shared boundary between cels";

        pairHandle.addEventListener("pointerenter", () => {
          leftPairHandle?.classList.add("is-pair-active");
          rightPairHandle?.classList.add("is-pair-active");
        });
        pairHandle.addEventListener("pointerleave", () => {
          if (this.dragEdit?.kind === "cel-pair-roll") return;
          leftPairHandle?.classList.remove("is-pair-active");
          rightPairHandle?.classList.remove("is-pair-active");
        });
        pairHandle.addEventListener("pointerdown", (e) => {
          if (e.button !== 0) return;
          e.preventDefault();
          e.stopPropagation();
          this.selectCelsForManipulation([leftCel.id, rightCel.id], {
            rowIndex,
            startFrame: leftCel.startFrame,
          });
          this.beginDragEdit({
            kind: "cel-pair-roll",
            trackId: row.track.id,
            leftCelId: leftCel.id,
            rightCelId: rightCel.id,
            origData: cloneTimelineData(this.getTimelineData()),
            startClientX: e.clientX,
            moved: false,
          });
        });
        laneRow.appendChild(pairHandle);
      }

      if (row.isFolder && !row.isContainer && !row.isIndependentTrack) {
        const endFrame = findNextFreeFrame(row.track.cels);
        const addCelBtn = document.createElement("button");
        addCelBtn.type = "button";
        addCelBtn.className = "pryma-timeline-add-cel-btn";
        addCelBtn.style.left = `${endFrame * CELL_WIDTH + 1}px`;
        addCelBtn.style.width = `${CELL_WIDTH - 3}px`;
        addCelBtn.textContent = "+";
        addCelBtn.title = "Add new layer cel at end of track";
        addCelBtn.addEventListener("pointerdown", (e) => e.stopPropagation());
        addCelBtn.addEventListener("click", (e) => {
          e.stopPropagation();
          this.addNewCelAtTrackEnd(row.track);
        });
        laneRow.appendChild(addCelBtn);
      }

      this.lanesEl.appendChild(laneRow);

      if (isMoveExpanded || isOpacityExpanded || isLevelsExpanded || isHsbExpanded) {
        this.renderKeySubtracks(
          row,
          isMoveExpanded,
          isOpacityExpanded,
          isLevelsExpanded,
          isHsbExpanded
        );
      }
    }
  }

  private syncRangeHighlight(tlData: TimelineData): void {
    const activeRange = resolveActivePlayRange(tlData);

    if (!activeRange) {
      this.rulerRangeHighlightEl.style.display = "none";
      this.rangeHighlightEl.style.display = "none";
      return;
    }

    const startX = Math.max(0, activeRange.startFrame * CELL_WIDTH);
    const spanW = Math.max(
      CELL_WIDTH,
      (activeRange.endFrame - activeRange.startFrame + 1) * CELL_WIDTH
    );
    const rangeColor = resolveUiColor(activeRange.color);
    for (const el of [this.rulerRangeHighlightEl, this.rangeHighlightEl]) {
      el.style.display = "block";
      el.style.left = `${startX}px`;
      el.style.width = `${spanW}px`;
      el.style.setProperty("--range-color", rangeColor);
    }
  }

  private renderKeySubtracks(
    row: FlattenedTimelineRow,
    showMove: boolean,
    showOpacity: boolean,
    showLevels: boolean,
    showHsb: boolean
  ): void {
    const tl = this.getTimelineData();
    const currentFrame = tl.currentFrame;
    const track = row.track;

    // 1. Transform / Movement sub-track (always first when visible)
    if (showMove) {
      this.renderSingleKeySubtrack(row, "T", track.keyframes, currentFrame);
    }

    // 2. Opacity sub-track (always second when visible)
    if (showOpacity) {
      this.renderSingleKeySubtrack(row, "O", track.opacityKeyframes, currentFrame);
    }

    // 3. Levels sub-track (lilac #c084fc)
    if (showLevels) {
      this.renderSingleKeySubtrack(
        row,
        "L",
        track.levelsKeyframes ?? [],
        currentFrame
      );
    }

    // 4. HSB sub-track (rose #f472b6)
    if (showHsb) {
      this.renderSingleKeySubtrack(
        row,
        "H",
        track.hsbKeyframes ?? [],
        currentFrame
      );
    }
  }

  private renderSingleKeySubtrack(
    row: FlattenedTimelineRow,
    channel: "T" | "O" | "L" | "H",
    keyframes: Array<
      TimelineTransformKey | TimelineOpacityKey | TimelineLevelsKey | TimelineHsbKey
    >,
    currentFrame: number
  ): void {
    const track = row.track;
    const hasAtCurrent = keyframes.some((k) => k.frame === currentFrame);

    const channelName =
      channel === "T"
        ? "Movement"
        : channel === "O"
          ? "Opacity"
          : channel === "L"
            ? "Levels"
            : "Hue / Saturation";

    // Left sub-track header
    const subRow = document.createElement("div");
    subRow.className = "pryma-timeline-subtrack-row";
    subRow.style.paddingLeft = `${16 + row.depth * 12}px`;

    const nav = document.createElement("div");
    nav.className = "pryma-timeline-key-nav";

    const prevBtn = document.createElement("button");
    prevBtn.type = "button";
    prevBtn.className = "pryma-timeline-key-nav-btn";
    prevBtn.textContent = "‹";
    prevBtn.title = `Previous ${channelName} keyframe`;
    prevBtn.addEventListener("click", (e) => {
      e.stopPropagation();
      this.jumpToAdjacentKey(keyframes, -1);
    });

    const addBtn = document.createElement("button");
    addBtn.type = "button";
    addBtn.className = "pryma-timeline-key-nav-btn";
    addBtn.classList.toggle("is-active", hasAtCurrent);
    addBtn.textContent = "◆";
    addBtn.title = hasAtCurrent
      ? `Remove ${channelName} keyframe at frame ${currentFrame + 1}`
      : `Add ${channelName} keyframe at frame ${currentFrame + 1}`;
    addBtn.addEventListener("click", (e) => {
      e.stopPropagation();
      if (hasAtCurrent) {
        this.removeKeyAtFrame(track.id, channel, currentFrame);
      } else {
        this.addInterpolatedKeyAtFrame(track.id, channel, currentFrame);
      }
    });

    const nextBtn = document.createElement("button");
    nextBtn.type = "button";
    nextBtn.className = "pryma-timeline-key-nav-btn";
    nextBtn.textContent = "›";
    nextBtn.title = `Next ${channelName} keyframe`;
    nextBtn.addEventListener("click", (e) => {
      e.stopPropagation();
      this.jumpToAdjacentKey(keyframes, 1);
    });

    nav.append(prevBtn, addBtn, nextBtn);

    const inputsWrap = document.createElement("div");
    inputsWrap.className = "pryma-timeline-key-inputs";

    if (channel === "T") {
      const val = evaluateTransformAtFrame(track.keyframes, currentFrame);
      const xLbl = document.createElement("span");
      xLbl.className = "pryma-timeline-key-lbl";
      xLbl.textContent = "X:";
      xLbl.title = "Drag horizontally to adjust X";
      const xIn = this.makeNumInput(Math.round(val.dx), "Movement X offset (px)", (nx) => {
        this.upsertTransformKey(track.id, currentFrame, nx, Math.round(val.dy));
      });
      attachLabelScrub(xLbl, xIn, { dispatchChangeLive: false });

      const yLbl = document.createElement("span");
      yLbl.className = "pryma-timeline-key-lbl";
      yLbl.textContent = "Y:";
      yLbl.title = "Drag horizontally to adjust Y";
      const yIn = this.makeNumInput(Math.round(val.dy), "Movement Y offset (px)", (ny) => {
        this.upsertTransformKey(track.id, currentFrame, Math.round(val.dx), ny);
      });
      attachLabelScrub(yLbl, yIn, { dispatchChangeLive: false });

      inputsWrap.append(xLbl, xIn, yLbl, yIn);
    } else if (channel === "O") {
      const val = evaluateOpacityAtFrame(track.opacityKeyframes, currentFrame) ?? row.node.opacity;
      const oLbl = document.createElement("span");
      oLbl.className = "pryma-timeline-key-lbl";
      oLbl.textContent = "Opacity:";
      oLbl.title = "Drag horizontally to adjust Opacity";
      const oIn = this.makeNumInput(
        Math.round(val),
        "Opacity keyframe (%)",
        (no) => {
          this.upsertOpacityKey(
            track.id,
            currentFrame,
            Math.max(0, Math.min(100, no))
          );
        },
        0,
        100
      );
      attachLabelScrub(oLbl, oIn, { dispatchChangeLive: false });

      inputsWrap.append(oLbl, oIn);
    } else if (channel === "L") {
      const lv =
        evaluateLevelsAtFrame(track.levelsKeyframes, currentFrame) ??
        row.node.levels ??
        DEFAULT_LEVELS;
      const lLbl = document.createElement("span");
      lLbl.className = "pryma-timeline-key-lbl";
      lLbl.textContent = "Levels:";
      const editBtn = document.createElement("button");
      editBtn.type = "button";
      editBtn.className = "pryma-timeline-levels-edit-btn";
      editBtn.textContent = `${Math.round(lv.inBlack)}/${lv.gamma.toFixed(1)}/${Math.round(lv.inWhite)}`;
      editBtn.title = "Edit Levels at current frame (Cmd/Ctrl+L)";
      editBtn.addEventListener("click", (e) => {
        e.stopPropagation();
        this.hub.events.emit("levels:open", {
          nodeId: row.node.id,
          frame: currentFrame,
        });
      });
      inputsWrap.append(lLbl, editBtn);
    } else {
      const hsb =
        evaluateHsbAtFrame(track.hsbKeyframes, currentFrame) ??
        row.node.hsb ??
        DEFAULT_HSB;
      const hLbl = document.createElement("span");
      hLbl.className = "pryma-timeline-key-lbl";
      hLbl.textContent = "HSB:";
      const editBtn = document.createElement("button");
      editBtn.type = "button";
      editBtn.className = "pryma-timeline-hsb-edit-btn";
      editBtn.textContent = `${Math.round(hsb.hue)}°/${Math.round(hsb.saturation)}/${Math.round(hsb.brightness)}`;
      editBtn.title = "Edit Hue / Saturation at current frame (Cmd/Ctrl+U)";
      editBtn.addEventListener("click", (e) => {
        e.stopPropagation();
        this.hub.events.emit("hsb:open", {
          nodeId: row.node.id,
          frame: currentFrame,
        });
      });
      inputsWrap.append(hLbl, editBtn);
    }

    subRow.append(nav, inputsWrap);
    this.trackListEl.appendChild(subRow);

    // Right sub-track lane
    const subLane = document.createElement("div");
    subLane.className = "pryma-timeline-sublane-row";
    subLane.title =
      keyframes.length === 0
        ? `Click to add first ${channelName} keyframe`
        : `Double-click to add ${channelName} keyframe`;

    subLane.addEventListener("click", (e) => {
      if (keyframes.length > 0) return;
      e.stopPropagation();
      const rect = subLane.getBoundingClientRect();
      const frame = Math.max(0, Math.floor((e.clientX - rect.left) / CELL_WIDTH));
      this.addInterpolatedKeyAtFrame(track.id, channel, frame);
    });

    subLane.addEventListener("dblclick", (e) => {
      e.stopPropagation();
      const rect = subLane.getBoundingClientRect();
      const frame = Math.max(0, Math.floor((e.clientX - rect.left) / CELL_WIDTH));
      this.addInterpolatedKeyAtFrame(track.id, channel, frame);
    });

    const channelColor =
      channel === "L"
        ? "#c084fc"
        : channel === "H"
          ? "#f472b6"
          : resolveUiColor(channel === "T" ? "palette:3" : "palette:2");
    const sortedKeys = [...keyframes].sort((a, b) => a.frame - b.frame);
    for (let keyIdx = 0; keyIdx < sortedKeys.length - 1; keyIdx++) {
      const a = sortedKeys[keyIdx];
      const b = sortedKeys[keyIdx + 1];
      const x1 = a.frame * CELL_WIDTH + CELL_WIDTH * 0.5;
      const x2 = b.frame * CELL_WIDTH + CELL_WIDTH * 0.5;
      if (x2 <= x1) continue;
      const segHit = document.createElement("div");
      segHit.className = "pryma-timeline-key-seg";
      segHit.style.left = `${x1}px`;
      segHit.style.width = `${x2 - x1}px`;

      const line = document.createElement("span");
      line.className = "pryma-timeline-key-line";
      const inLabel = b.inEase.type === "hold" ? "lin" : b.inEase.type;
      if (a.outEase.type === "hold") {
        line.classList.add("is-hold");
        line.style.borderTopColor = channelColor;
      } else {
        if (a.outEase.type === "bezier" || b.inEase.type === "bezier") {
          line.classList.add("is-bezier");
        }
        line.style.backgroundColor = channelColor;
      }
      segHit.title = `Segment F${a.frame + 1}→F${b.frame + 1} (Start: ${a.outEase.type}, End: ${inLabel}) — Right-click / Shift+Click for segment ease, Double-click to add keyframe`;
      segHit.addEventListener("click", (e) => {
        if (!e.shiftKey) return;
        e.stopPropagation();
        this.openBezierForSegment(e.clientX, e.clientY, track.id, channel, a.frame, b.frame);
      });
      segHit.addEventListener("contextmenu", (e) => {
        e.preventDefault();
        e.stopPropagation();
        this.openBezierForSegment(e.clientX, e.clientY, track.id, channel, a.frame, b.frame);
      });

      segHit.appendChild(line);
      subLane.appendChild(segHit);
    }

    for (let keyIdx = 0; keyIdx < keyframes.length; keyIdx++) {
      const kf = keyframes[keyIdx];
      const diamond = document.createElement("button");
      diamond.type = "button";
      diamond.className = "pryma-timeline-key-diamond";
      diamond.style.color = channelColor;
      if (kf.frame === currentFrame) {
        diamond.classList.add("is-current");
      }

      const inType = kf.inEase.type === "hold" ? "linear" : kf.inEase.type;
      const outType = kf.outEase.type;
      diamond.appendChild(this.buildSplitKeyDiamondSvg(inType, outType, channelColor));

      diamond.style.left = `${kf.frame * CELL_WIDTH + CELL_WIDTH * 0.5}px`;
      const easeSummary = `In: ${inType} • Out: ${outType}`;
      diamond.title =
        channel === "T"
          ? `M @ F${kf.frame + 1}: (${(kf as TimelineTransformKey).x}, ${(kf as TimelineTransformKey).y}) [${easeSummary}] — Drag to move, Right-click / Shift+Click for ease curve`
          : channel === "O"
            ? `O @ F${kf.frame + 1}: ${(kf as TimelineOpacityKey).opacity}% [${easeSummary}] — Drag to move, Right-click / Shift+Click for ease curve`
            : channel === "L"
              ? `L @ F${kf.frame + 1}: Levels (${Math.round((kf as TimelineLevelsKey).levels.inBlack)}/${(kf as TimelineLevelsKey).levels.gamma.toFixed(2)}/${Math.round((kf as TimelineLevelsKey).levels.inWhite)}) [${easeSummary}] — Double-click to edit, Drag to move, Right-click / Shift+Click for ease curve`
              : `H @ F${kf.frame + 1}: HSB (${Math.round((kf as TimelineHsbKey).hsb.hue)}°/${Math.round((kf as TimelineHsbKey).hsb.saturation)}/${Math.round((kf as TimelineHsbKey).hsb.brightness)}) [${easeSummary}] — Double-click to edit, Drag to move, Right-click / Shift+Click for ease curve`;

      if (channel === "L" || channel === "H") {
        diamond.addEventListener("dblclick", (e) => {
          e.stopPropagation();
          this.hub.events.emit(channel === "L" ? "levels:open" : "hsb:open", {
            nodeId: row.node.id,
            frame: kf.frame,
          });
        });
      }

      diamond.addEventListener("pointerdown", (e) => {
        if (e.button !== 0) return;
        e.preventDefault();
        e.stopPropagation();
        this.beginDragEdit({
          kind: "key-move",
          channel,
          trackId: track.id,
          keyIndex: keyIdx,
          origFrame: kf.frame,
          origData: cloneTimelineData(this.getTimelineData()),
          startClientX: e.clientX,
          moved: false,
        });
      });

      diamond.addEventListener("click", (e) => {
        e.stopPropagation();
        if (e.shiftKey) {
          this.openBezierForKey(e.clientX, e.clientY, track.id, channel, kf.frame);
        } else {
          this.goToFrame(kf.frame);
        }
      });

      diamond.addEventListener("contextmenu", (e) => {
        e.preventDefault();
        e.stopPropagation();
        this.openBezierForKey(e.clientX, e.clientY, track.id, channel, kf.frame);
      });

      subLane.appendChild(diamond);
    }

    this.lanesEl.appendChild(subLane);
  }

  private makeNumInput(
    value: number,
    title: string,
    onCommit: (nextVal: number) => void,
    min?: number,
    max?: number
  ): HTMLInputElement {
    const input = document.createElement("input");
    input.type = "number";
    input.className = "pryma-timeline-key-input";
    input.value = String(value);
    input.title = title;
    if (min !== undefined) input.min = String(min);
    if (max !== undefined) input.max = String(max);
    input.addEventListener("click", (e) => e.stopPropagation());
    input.addEventListener("change", () => {
      const parsed = Number(input.value);
      if (!Number.isFinite(parsed)) {
        input.value = String(value);
        return;
      }
      onCommit(Math.round(parsed));
    });
    return input;
  }

  private jumpToAdjacentKey(
    keyframes: Array<{ frame: number }>,
    dir: -1 | 1
  ): void {
    if (keyframes.length === 0) return;
    const sorted = [...keyframes].sort((a, b) => a.frame - b.frame);
    const cur = this.getTimelineData().currentFrame;
    if (dir === -1) {
      const prev = [...sorted].reverse().find((k) => k.frame < cur);
      if (prev) this.goToFrame(prev.frame);
    } else {
      const next = sorted.find((k) => k.frame > cur);
      if (next) this.goToFrame(next.frame);
    }
  }

  private addInterpolatedKeyAtFrame(
    trackId: string,
    channel: "T" | "O" | "L" | "H",
    frame: number
  ): void {
    const tl = this.getTimelineData();
    const track = tl.tracks.find((t) => t.id === trackId);
    if (!track) return;

    if (channel === "T") {
      const { dx, dy } = evaluateTransformAtFrame(track.keyframes, frame);
      this.upsertTransformKey(trackId, frame, Math.round(dx), Math.round(dy));
    } else if (channel === "O") {
      const node = this.hub.doc.findNode(track.nodeId);
      const op =
        evaluateOpacityAtFrame(track.opacityKeyframes, frame) ??
        node?.opacity ??
        100;
      this.upsertOpacityKey(trackId, frame, Math.round(op));
    } else if (channel === "L") {
      const node = this.hub.doc.findNode(track.nodeId);
      const lv =
        evaluateLevelsAtFrame(track.levelsKeyframes, frame) ??
        node?.levels ??
        DEFAULT_LEVELS;
      this.upsertLevelsKey(trackId, frame, { ...lv });
    } else {
      const node = this.hub.doc.findNode(track.nodeId);
      const hsb =
        evaluateHsbAtFrame(track.hsbKeyframes, frame) ??
        node?.hsb ??
        DEFAULT_HSB;
      this.upsertHsbKey(trackId, frame, { ...hsb });
    }
  }

  private upsertHsbKey(
    trackId: string,
    frame: number,
    hsb: { hue: number; saturation: number; brightness: number }
  ): void {
    const before = cloneTimelineData(this.getTimelineData());
    const after = cloneTimelineData(before);
    const track = after.tracks.find((t) => t.id === trackId);
    if (!track) return;
    if (!track.hsbKeyframes) track.hsbKeyframes = [];

    const existing = track.hsbKeyframes.find((k) => k.frame === frame);
    if (existing) {
      existing.hsb = { ...hsb };
    } else {
      track.hsbKeyframes.push({
        frame,
        hsb: { ...hsb },
        inEase: createDefaultEaseSide("linear"),
        outEase: createDefaultEaseSide("linear"),
      });
      track.hsbKeyframes.sort((a, b) => a.frame - b.frame);
    }
    after.totalFrames = computeTimelineMaxFrame(after);
    this.hub.doc.setTimelineData(after);
    this.pushTimelineCommand("Timeline: Set H Keyframe", before, after);
    this.hub.events.emit("timeline:frame-changed", { frame: after.currentFrame });
    this.syncAndRender();
  }

  private upsertLevelsKey(
    trackId: string,
    frame: number,
    levels: {
      inBlack: number;
      gamma: number;
      inWhite: number;
      outBlack: number;
      outWhite: number;
    }
  ): void {
    const before = cloneTimelineData(this.getTimelineData());
    const after = cloneTimelineData(before);
    const track = after.tracks.find((t) => t.id === trackId);
    if (!track) return;
    if (!track.levelsKeyframes) track.levelsKeyframes = [];

    const existing = track.levelsKeyframes.find((k) => k.frame === frame);
    if (existing) {
      existing.levels = { ...levels };
    } else {
      track.levelsKeyframes.push({
        frame,
        levels: { ...levels },
        inEase: createDefaultEaseSide("linear"),
        outEase: createDefaultEaseSide("linear"),
      });
      track.levelsKeyframes.sort((a, b) => a.frame - b.frame);
    }
    after.totalFrames = computeTimelineMaxFrame(after);
    this.hub.doc.setTimelineData(after);
    this.pushTimelineCommand("Timeline: Set L Keyframe", before, after);
    this.hub.events.emit("timeline:frame-changed", { frame: after.currentFrame });
    this.syncAndRender();
  }

  private upsertTransformKey(
    trackId: string,
    frame: number,
    x: number,
    y: number
  ): void {
    const before = cloneTimelineData(this.getTimelineData());
    const after = cloneTimelineData(before);
    const track = after.tracks.find((t) => t.id === trackId);
    if (!track) return;

    const existing = track.keyframes.find((k) => k.frame === frame);
    if (existing) {
      existing.x = x;
      existing.y = y;
    } else {
      track.keyframes.push({
        frame,
        x,
        y,
        inEase: createDefaultEaseSide("linear"),
        outEase: createDefaultEaseSide("linear"),
      });
      track.keyframes.sort((a, b) => a.frame - b.frame);
    }
    after.totalFrames = computeTimelineMaxFrame(after);
    this.hub.doc.setTimelineData(after);
    this.pushTimelineCommand("Timeline: Set M Keyframe", before, after);
    this.hub.events.emit("timeline:frame-changed", { frame: after.currentFrame });
    this.syncAndRender();
  }

  private upsertOpacityKey(
    trackId: string,
    frame: number,
    opacity: number
  ): void {
    const before = cloneTimelineData(this.getTimelineData());
    const after = cloneTimelineData(before);
    const track = after.tracks.find((t) => t.id === trackId);
    if (!track) return;

    const existing = track.opacityKeyframes.find((k) => k.frame === frame);
    if (existing) {
      existing.opacity = opacity;
    } else {
      track.opacityKeyframes.push({
        frame,
        opacity,
        inEase: createDefaultEaseSide("linear"),
        outEase: createDefaultEaseSide("linear"),
      });
      track.opacityKeyframes.sort((a, b) => a.frame - b.frame);
    }
    after.totalFrames = computeTimelineMaxFrame(after);
    const node = this.hub.doc.findNode(track.nodeId);
    const prevNodeOpacity = node?.opacity ?? 100;
    const nextNodeOpacity = Math.max(
      0,
      Math.min(
        100,
        Math.round(
          evaluateOpacityAtFrame(track.opacityKeyframes, after.currentFrame) ?? opacity
        )
      )
    );
    const afterSnap = cloneTimelineData(after);
    const beforeSnap = cloneTimelineData(before);
    const cmd: Command = {
      id: crypto.randomUUID(),
      label: "Timeline: Set O Keyframe",
      execute: () => {
        if (node) {
          this.hub.doc.updateNodeProps(track.nodeId, { opacity: nextNodeOpacity });
        }
        this.hub.doc.setTimelineData(cloneTimelineData(afterSnap));
        this.hub.events.emit("timeline:frame-changed", { frame: afterSnap.currentFrame });
      },
      undo: () => {
        if (node) {
          this.hub.doc.updateNodeProps(track.nodeId, { opacity: prevNodeOpacity });
        }
        this.hub.doc.setTimelineData(cloneTimelineData(beforeSnap));
        this.hub.events.emit("timeline:frame-changed", { frame: beforeSnap.currentFrame });
      },
    };
    this.hub.history.execute(cmd);
    this.syncAndRender();
  }

  private removeKeyAtFrame(
    trackId: string,
    channel: "T" | "O" | "L" | "H",
    frame: number
  ): void {
    const before = cloneTimelineData(this.getTimelineData());
    const after = cloneTimelineData(before);
    const track = after.tracks.find((t) => t.id === trackId);
    if (!track) return;

    if (channel === "T") {
      track.keyframes = track.keyframes.filter((k) => k.frame !== frame);
      after.totalFrames = computeTimelineMaxFrame(after);
      this.hub.doc.setTimelineData(after);
      this.pushTimelineCommand("Timeline: Remove M Keyframe", before, after);
      this.hub.events.emit("timeline:frame-changed", { frame: after.currentFrame });
      this.syncAndRender();
      return;
    }

    if (channel === "L") {
      track.levelsKeyframes = (track.levelsKeyframes ?? []).filter(
        (k) => k.frame !== frame
      );
      after.totalFrames = computeTimelineMaxFrame(after);
      this.hub.doc.setTimelineData(after);
      this.pushTimelineCommand("Timeline: Remove L Keyframe", before, after);
      this.hub.events.emit("timeline:frame-changed", { frame: after.currentFrame });
      this.syncAndRender();
      return;
    }

    if (channel === "H") {
      track.hsbKeyframes = (track.hsbKeyframes ?? []).filter(
        (k) => k.frame !== frame
      );
      after.totalFrames = computeTimelineMaxFrame(after);
      this.hub.doc.setTimelineData(after);
      this.pushTimelineCommand("Timeline: Remove H Keyframe", before, after);
      this.hub.events.emit("timeline:frame-changed", { frame: after.currentFrame });
      this.syncAndRender();
      return;
    }

    track.opacityKeyframes = track.opacityKeyframes.filter((k) => k.frame !== frame);
    after.totalFrames = computeTimelineMaxFrame(after);
    const node = this.hub.doc.findNode(track.nodeId);
    const prevNodeOpacity = node?.opacity ?? 100;
    const nextNodeOpacity = Math.max(
      0,
      Math.min(
        100,
        Math.round(
          evaluateOpacityAtFrame(track.opacityKeyframes, after.currentFrame) ?? 100
        )
      )
    );
    const afterSnap = cloneTimelineData(after);
    const beforeSnap = cloneTimelineData(before);
    const cmd: Command = {
      id: crypto.randomUUID(),
      label: "Timeline: Remove O Keyframe",
      execute: () => {
        if (node) {
          this.hub.doc.updateNodeProps(track.nodeId, { opacity: nextNodeOpacity });
        }
        this.hub.doc.setTimelineData(cloneTimelineData(afterSnap));
        this.hub.events.emit("timeline:frame-changed", { frame: afterSnap.currentFrame });
      },
      undo: () => {
        if (node) {
          this.hub.doc.updateNodeProps(track.nodeId, { opacity: prevNodeOpacity });
        }
        this.hub.doc.setTimelineData(cloneTimelineData(beforeSnap));
        this.hub.events.emit("timeline:frame-changed", { frame: beforeSnap.currentFrame });
      },
    };
    this.hub.history.execute(cmd);
    this.syncAndRender();
  }

  /**
   * Builds a split 16x16 keyframe glyph icon in a single channel color:
   * - linear -> diamond half
   * - bezier -> circle half
   * - hold   -> square half on the right
   */
  private buildSplitKeyDiamondSvg(
    inType: "linear" | "bezier",
    outType: "linear" | "bezier" | "hold",
    channelColor: string
  ): SVGSVGElement {
    const ns = "http://www.w3.org/2000/svg";
    const svg = document.createElementNS(ns, "svg");
    svg.setAttribute("viewBox", "0 0 16 16");
    svg.setAttribute("width", "16");
    svg.setAttribute("height", "16");
    svg.setAttribute("class", "pryma-timeline-key-svg");

    const leftPath = document.createElementNS(ns, "path");
    leftPath.setAttribute("class", "pryma-timeline-key-half");
    leftPath.setAttribute(
      "d",
      inType === "bezier"
        ? "M8,1.5 A6.5,6.5 0 0 0 8,14.5 Z"
        : "M1.5,8 L8,1.5 L8,14.5 Z"
    );
    leftPath.setAttribute("fill", channelColor);

    const rightPath = document.createElementNS(ns, "path");
    rightPath.setAttribute("class", "pryma-timeline-key-half");
    rightPath.setAttribute(
      "d",
      outType === "hold"
        ? "M8,2.2 L13.8,2.2 L13.8,13.8 L8,13.8 Z"
        : outType === "bezier"
          ? "M8,1.5 A6.5,6.5 0 0 1 8,14.5 Z"
          : "M8,1.5 L14.5,8 L8,14.5 Z"
    );
    rightPath.setAttribute("fill", channelColor);

    const splitLine = document.createElementNS(ns, "line");
    splitLine.setAttribute("x1", "8");
    splitLine.setAttribute("y1", "1.6");
    splitLine.setAttribute("x2", "8");
    splitLine.setAttribute("y2", "14.4");
    splitLine.setAttribute("stroke", "rgba(0,0,0,0.45)");
    splitLine.setAttribute("stroke-width", "0.9");

    svg.append(leftPath, rightPath, splitLine);
    return svg;
  }

  private getChannelKeyframes(
    track: TimelineTrack | undefined,
    channel: "T" | "O" | "L" | "H"
  ): Array<{ frame: number; inEase: TimelineEaseSide; outEase: TimelineEaseSide }> {
    if (!track) return [];
    const list =
      channel === "T"
        ? track.keyframes
        : channel === "O"
          ? track.opacityKeyframes
          : channel === "L"
            ? (track.levelsKeyframes ?? [])
            : (track.hsbKeyframes ?? []);
    return list;
  }

  private openBezierForKey(
    clientX: number,
    clientY: number,
    trackId: string,
    channel: "T" | "O" | "L" | "H",
    frame: number
  ): void {
    this.bezierPopover?.close();
    const beforeSnap = cloneTimelineData(this.getTimelineData());
    const track = beforeSnap.tracks.find((t) => t.id === trackId);
    if (!track) return;

    const sorted = [...this.getChannelKeyframes(track, channel)].sort(
      (a, b) => a.frame - b.frame
    );
    const idx = sorted.findIndex((k) => k.frame === frame);
    if (idx === -1) return;
    const kf = sorted[idx];
    const prevKf = idx > 0 ? sorted[idx - 1] : undefined;
    const nextKf = idx < sorted.length - 1 ? sorted[idx + 1] : undefined;

    const origOut = { ...kf.outEase };
    const origIn = { ...kf.inEase };
    const easeEqual = (a: TimelineEaseSide, b: TimelineEaseSide) =>
      a.type === b.type &&
      Math.abs(a.x - b.x) < 1e-4 &&
      Math.abs(a.y - b.y) < 1e-4;
    const prevHistoryLocked = this.hub.isGlobalHistoryLocked;
    let historyLockRestored = false;
    const restoreHistoryLock = () => {
      if (historyLockRestored) return;
      historyLockRestored = true;
      this.hub.isGlobalHistoryLocked = prevHistoryLocked;
    };
    this.hub.isGlobalHistoryLocked = true;

    let deleted = false;
    const chCode =
      channel === "T" ? "M" : channel === "O" ? "O" : channel === "L" ? "L" : "H";
    this.bezierPopover = new BezierPopover({
      mode: "node",
      anchorX: clientX,
      anchorY: clientY,
      title: `${chCode} Node @ F${frame + 1}`,
      outEase: kf.outEase,
      inEase: kf.inEase,
      hasPrev: Boolean(prevKf),
      prevOutEase: prevKf?.outEase,
      hasNext: Boolean(nextKf),
      nextInEase: nextKf?.inEase,
      onChange: (outEase: TimelineEaseSide, inEase: TimelineEaseSide) => {
        const next = cloneTimelineData(this.getTimelineData());
        const t = next.tracks.find((tr) => tr.id === trackId);
        const k = this.getChannelKeyframes(t, channel).find((item) => item.frame === frame);
        if (!t || !k) return;
        k.outEase = outEase;
        k.inEase = inEase;
        this.hub.doc.setTimelineData(next, false);
        for (const r of this.rows) {
          if (r.track.id === trackId) r.track = t;
        }
        this.hub.events.emit("timeline:frame-changed", { frame: next.currentFrame });
        if (this.isPlaying) this.renderTracksAndGrid();
      },
      onDelete: () => {
        deleted = true;
        restoreHistoryLock();
        this.removeKeyAtFrame(trackId, channel, frame);
      },
      onClose: () => {
        this.bezierPopover = null;
        restoreHistoryLock();
        if (deleted) return;
        const afterSnap = cloneTimelineData(this.getTimelineData());
        const t = afterSnap.tracks.find((tr) => tr.id === trackId);
        const k = this.getChannelKeyframes(t, channel).find((item) => item.frame === frame);
        if (!k || (easeEqual(origOut, k.outEase) && easeEqual(origIn, k.inEase))) {
          return;
        }
        this.pushTimelineCommand(`Timeline: Edit ${chCode} Node Ease`, beforeSnap, afterSnap);
      },
    });
  }

  private openBezierForSegment(
    clientX: number,
    clientY: number,
    trackId: string,
    channel: "T" | "O" | "L" | "H",
    frameA: number,
    frameB: number
  ): void {
    this.bezierPopover?.close();
    const beforeSnap = cloneTimelineData(this.getTimelineData());
    const track = beforeSnap.tracks.find((t) => t.id === trackId);
    if (!track) return;

    const list = this.getChannelKeyframes(track, channel);
    const kA = list.find((item) => item.frame === frameA);
    const kB = list.find((item) => item.frame === frameB);
    if (!kA || !kB) return;

    const origOut = { ...kA.outEase };
    const origIn = { ...kB.inEase };
    const easeEqual = (a: TimelineEaseSide, b: TimelineEaseSide) =>
      a.type === b.type &&
      Math.abs(a.x - b.x) < 1e-4 &&
      Math.abs(a.y - b.y) < 1e-4;
    const prevHistoryLocked = this.hub.isGlobalHistoryLocked;
    this.hub.isGlobalHistoryLocked = true;

    const chCode =
      channel === "T" ? "M" : channel === "O" ? "O" : channel === "L" ? "L" : "H";
    this.bezierPopover = new BezierPopover({
      mode: "segment",
      anchorX: clientX,
      anchorY: clientY,
      title: `${chCode} Seg F${frameA + 1}→F${frameB + 1}`,
      outEase: kA.outEase,
      inEase: kB.inEase,
      onChange: (outEase: TimelineEaseSide, inEase: TimelineEaseSide) => {
        const next = cloneTimelineData(this.getTimelineData());
        const t = next.tracks.find((tr) => tr.id === trackId);
        const curList = this.getChannelKeyframes(t, channel);
        const a = curList.find((item) => item.frame === frameA);
        const b = curList.find((item) => item.frame === frameB);
        if (!t || !a || !b) return;
        a.outEase = outEase;
        b.inEase = inEase;
        this.hub.doc.setTimelineData(next, false);
        for (const r of this.rows) {
          if (r.track.id === trackId) r.track = t;
        }
        this.hub.events.emit("timeline:frame-changed", { frame: next.currentFrame });
        if (this.isPlaying) this.renderTracksAndGrid();
      },
      onClose: () => {
        this.bezierPopover = null;
        this.hub.isGlobalHistoryLocked = prevHistoryLocked;
        const afterSnap = cloneTimelineData(this.getTimelineData());
        const t = afterSnap.tracks.find((tr) => tr.id === trackId);
        const curList = this.getChannelKeyframes(t, channel);
        const a = curList.find((item) => item.frame === frameA);
        const b = curList.find((item) => item.frame === frameB);
        if (!a || !b || (easeEqual(origOut, a.outEase) && easeEqual(origIn, b.inEase))) {
          return;
        }
        this.pushTimelineCommand(`Timeline: Edit ${chCode} Segment Ease`, beforeSnap, afterSnap);
      },
    });
  }

  private openCelContextMenu(
    clientX: number,
    clientY: number,
    track: TimelineTrack,
    cel: TimelineCel
  ): void {
    this.closeContextMenu();
    this.closeRangeDropdown();

    const menu = document.createElement("div");
    menu.className = "pryma-context-menu";

    const addItem = (label: string, onClick: () => void, disabled = false) => {
      const btn = document.createElement("button");
      btn.type = "button";
      btn.className = "pryma-context-item";
      btn.textContent = label;
      btn.disabled = disabled;
      btn.addEventListener("click", () => {
        this.closeContextMenu();
    this.closeRangeDropdown();
        onClick();
      });
      menu.appendChild(btn);
    };

    const ownerNode = this.hub.doc.findNode(track.nodeId);
    const isFolderTrack = ownerNode?.kind === "folder";
    addItem("Clone Cel", () => this.cloneCel(track.id, cel));
    addItem("Duplicate Cel", () => this.duplicateCel(track, cel), !isFolderTrack);
    addItem(
      "Make New Layer",
      () => this.makeNewLayerFromClone(track, cel),
      !cel.isClone || !isFolderTrack
    );
    const div = document.createElement("div");
    div.className = "pryma-context-divider";
    menu.appendChild(div);
    addItem("Delete Cel", () => this.deleteCel(track, cel));

    document.body.appendChild(menu);
    const rect = menu.getBoundingClientRect();
    menu.style.left = `${Math.max(8, Math.min(clientX, window.innerWidth - rect.width - 8))}px`;
    menu.style.top = `${Math.max(8, Math.min(clientY, window.innerHeight - rect.height - 8))}px`;

    const onOutside = (ev: PointerEvent) => {
      if (ev.target instanceof Node && !menu.contains(ev.target)) {
        this.closeContextMenu();
    this.closeRangeDropdown();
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

  private addNewCelToAnimatedFolder(folderId: string): void {
    const folder = this.hub.doc.findNode(folderId);
    if (!folder || folder.kind !== "folder" || !folder.isAnimated) return;

    const tl = this.getTimelineData();
    const track = tl.tracks.find((t) => t.nodeId === folder.id);
    if (track) {
      this.addNewCelAtTrackEnd(track);
      return;
    }

    const state = this.hub.doc.getState();
    const prevActiveId = state.activeNodeId;
    const prevExpanded = folder.expanded;
    const beforeTl = cloneTimelineData(state.timeline);
    const beforeMeta = this.captureAllNodeMeta();
    const newLayer: LayerNode = {
      kind: "layer",
      id: crypto.randomUUID(),
      name: `Frame ${folder.children.length + 1}`,
      visible: true,
      opacity: 100,
      blendMode: "normal",
      maskMode: "normal",
      color: folder.color ?? null,
      timelineRole: "cel",
      parentId: folder.id,
      pixels: new Uint32Array(state.width * state.height),
    };
    let afterTl: TimelineData | null = null;
    let afterMeta: ReturnType<typeof this.captureAllNodeMeta> | null = null;

    const cmd: Command = {
      id: crypto.randomUUID(),
      label: "Timeline: Add Frame Layer",
      execute: () => {
        if (!folder.expanded) {
          this.hub.doc.updateNodeProps(folder.id, { expanded: true });
        }
        this.hub.doc.insertNode(newLayer, folder.id, 0);
        if (afterTl && afterMeta) {
          this.restoreAllNodeMeta(afterMeta);
          this.hub.doc.setTimelineData(cloneTimelineData(afterTl), true);
        }
        this.hub.doc.setActiveNode(newLayer.id);
        this.goToFrame(0);
        if (!afterTl) {
          afterTl = cloneTimelineData(this.getTimelineData());
          afterMeta = this.captureAllNodeMeta();
        }
      },
      undo: () => {
        this.hub.doc.removeNode(newLayer.id);
        this.restoreAllNodeMeta(beforeMeta);
        this.hub.doc.setTimelineData(cloneTimelineData(beforeTl), true);
        if (!prevExpanded) {
          this.hub.doc.updateNodeProps(folder.id, { expanded: false });
        }
        this.hub.doc.setActiveNode(prevActiveId);
      },
    };
    this.hub.history.execute(cmd);
    this.syncAndRender();
  }

  private addNewCelAtTrackEnd(track: TimelineTrack): void {
    const folder = this.hub.doc.findNode(track.nodeId);
    if (!folder || folder.kind !== "folder") return;

    const state = this.hub.doc.getState();
    const prevActiveId = state.activeNodeId;
    const prevExpanded = folder.expanded;
    const beforeTl = cloneTimelineData(state.timeline);
    const beforeMeta = this.captureAllNodeMeta();
    const endFrame = findNextFreeFrame(track.cels);
    const newLayer: LayerNode = {
      kind: "layer",
      id: crypto.randomUUID(),
      name: `Frame ${folder.children.length + 1}`,
      visible: true,
      opacity: 100,
      blendMode: "normal",
      maskMode: "normal",
      color: folder.color ?? null,
      timelineRole: "cel",
      parentId: folder.id,
      pixels: new Uint32Array(state.width * state.height),
    };
    let afterTl: TimelineData | null = null;
    let afterMeta: ReturnType<typeof this.captureAllNodeMeta> | null = null;

    const cmd: Command = {
      id: crypto.randomUUID(),
      label: "Timeline: Add Frame Layer",
      execute: () => {
        if (!folder.expanded) {
          this.hub.doc.updateNodeProps(folder.id, { expanded: true });
        }
        this.hub.doc.insertNode(newLayer, folder.id, 0);
        if (afterTl && afterMeta) {
          this.restoreAllNodeMeta(afterMeta);
          this.hub.doc.setTimelineData(cloneTimelineData(afterTl), true);
        }
        this.hub.doc.setActiveNode(newLayer.id);
        this.goToFrame(endFrame);
        if (!afterTl) {
          afterTl = cloneTimelineData(this.getTimelineData());
          afterMeta = this.captureAllNodeMeta();
        }
      },
      undo: () => {
        this.hub.doc.removeNode(newLayer.id);
        this.restoreAllNodeMeta(beforeMeta);
        this.hub.doc.setTimelineData(cloneTimelineData(beforeTl), true);
        if (!prevExpanded) {
          this.hub.doc.updateNodeProps(folder.id, { expanded: false });
        }
        this.hub.doc.setActiveNode(prevActiveId);
      },
    };
    this.hub.history.execute(cmd);
    this.syncAndRender();
  }

  private cloneCel(trackId: string, cel: TimelineCel): void {
    const before = cloneTimelineData(this.getTimelineData());
    const after = cloneTimelineData(before);
    const targetTrack = after.tracks.find((t) => t.id === trackId);
    if (!targetTrack) return;

    const startFrame = findNextFreeFrame(targetTrack.cels);
    targetTrack.cels.push({
      id: `cel_${crypto.randomUUID().slice(0, 8)}`,
      layerId: cel.layerId,
      startFrame,
      duration: 1,
      isClone: true,
    });
    after.totalFrames = computeTimelineMaxFrame(after);

    this.hub.doc.setTimelineData(after);
    this.pushTimelineCommand("Timeline: Clone Cel", before, after);
    this.syncAndRender();
  }

  private duplicateCel(track: TimelineTrack, cel: TimelineCel): void {
    const srcNode = this.hub.doc.findNode(cel.layerId);
    const folder = this.hub.doc.findNode(track.nodeId);
    if (!srcNode || srcNode.kind !== "layer" || !folder || folder.kind !== "folder") {
      return;
    }

    const newLayer: LayerNode = {
      kind: "layer",
      id: crypto.randomUUID(),
      name: `${srcNode.name} dup`,
      visible: srcNode.visible,
      opacity: srcNode.opacity,
      blendMode: srcNode.blendMode,
      maskMode: srcNode.maskMode,
      color: srcNode.color ?? null,
      timelineRole: "cel",
      parentId: folder.id,
      pixels: new Uint32Array(srcNode.pixels),
    };

    const prevActiveId = this.hub.doc.getState().activeNodeId;
    const beforeMeta = this.captureAllNodeMeta();
    const beforeTl = cloneTimelineData(this.getTimelineData());
    const afterTl = cloneTimelineData(beforeTl);
    const targetTrack = afterTl.tracks.find((t) => t.id === track.id);
    if (!targetTrack) return;

    const startFrame = findNextFreeFrame(targetTrack.cels);
    targetTrack.cels.push({
      id: `cel_${newLayer.id}`,
      layerId: newLayer.id,
      startFrame,
      duration: 1,
      isClone: false,
    });
    afterTl.totalFrames = computeTimelineMaxFrame(afterTl);

    const cmd: Command = {
      id: crypto.randomUUID(),
      label: "Timeline: Duplicate Cel",
      execute: () => {
        this.hub.doc.insertNode(newLayer, folder.id, 0);
        this.hub.doc.setTimelineData(cloneTimelineData(afterTl));
        this.hub.doc.setActiveNode(newLayer.id);
      },
      undo: () => {
        this.hub.doc.removeNode(newLayer.id);
        this.restoreAllNodeMeta(beforeMeta);
        this.hub.doc.setTimelineData(cloneTimelineData(beforeTl));
        this.hub.doc.setActiveNode(prevActiveId);
      },
    };
    this.hub.history.execute(cmd);
    this.syncAndRender();
  }

  private makeNewLayerFromClone(track: TimelineTrack, cel: TimelineCel): void {
    if (!cel.isClone) return;
    const srcNode = this.hub.doc.findNode(cel.layerId);
    const folder = this.hub.doc.findNode(track.nodeId);
    if (!srcNode || srcNode.kind !== "layer" || !folder || folder.kind !== "folder") {
      return;
    }

    const newLayer: LayerNode = {
      kind: "layer",
      id: crypto.randomUUID(),
      name: `${srcNode.name} split`,
      visible: srcNode.visible,
      opacity: srcNode.opacity,
      blendMode: srcNode.blendMode,
      maskMode: srcNode.maskMode,
      color: srcNode.color ?? null,
      timelineRole: "cel",
      parentId: folder.id,
      pixels: new Uint32Array(srcNode.pixels),
    };

    const prevActiveId = this.hub.doc.getState().activeNodeId;
    const beforeMeta = this.captureAllNodeMeta();
    const beforeTl = cloneTimelineData(this.getTimelineData());
    const afterTl = cloneTimelineData(beforeTl);
    const targetTrack = afterTl.tracks.find((t) => t.id === track.id);
    const targetCel = targetTrack?.cels.find((c) => c.id === cel.id);
    if (!targetCel) return;

    targetCel.layerId = newLayer.id;
    targetCel.isClone = false;

    const cmd: Command = {
      id: crypto.randomUUID(),
      label: "Timeline: Make New Layer",
      execute: () => {
        this.hub.doc.insertNode(newLayer, folder.id, 0);
        this.hub.doc.setTimelineData(cloneTimelineData(afterTl));
        this.hub.doc.setActiveNode(newLayer.id);
      },
      undo: () => {
        this.hub.doc.removeNode(newLayer.id);
        this.restoreAllNodeMeta(beforeMeta);
        this.hub.doc.setTimelineData(cloneTimelineData(beforeTl));
        this.hub.doc.setActiveNode(prevActiveId);
      },
    };
    this.hub.history.execute(cmd);
    this.syncAndRender();
  }

  private deleteCel(track: TimelineTrack, cel: TimelineCel): void {
    const beforeTl = cloneTimelineData(this.getTimelineData());
    const afterTl = cloneTimelineData(beforeTl);
    const targetTrack = afterTl.tracks.find((t) => t.id === track.id);
    if (!targetTrack) return;

    const idx = targetTrack.cels.findIndex((c) => c.id === cel.id);
    if (idx === -1) return;
    targetTrack.cels.splice(idx, 1);

    const remainingSameLayer = targetTrack.cels.filter(
      (c) => c.layerId === cel.layerId
    );

    if (cel.isClone || remainingSameLayer.length > 0) {
      if (!cel.isClone && remainingSameLayer.length > 0) {
        remainingSameLayer[0].isClone = false;
      }
      afterTl.totalFrames = computeTimelineMaxFrame(afterTl);
      this.hub.doc.setTimelineData(afterTl);
      this.pushTimelineCommand("Timeline: Delete Cel", beforeTl, afterTl);
      this.syncAndRender();
      return;
    }

    // No clones left: remove the backing layer too in a single undoable command
    let removedSnapshot: {
      node: DocumentNode;
      parentId: string | null;
      index: number;
    } | null = null;

    afterTl.totalFrames = computeTimelineMaxFrame(afterTl);
    const cmd: Command = {
      id: crypto.randomUUID(),
      label: "Timeline: Delete Cel",
      execute: () => {
        const removed = this.hub.doc.removeNode(cel.layerId);
        if (removed && !removedSnapshot) removedSnapshot = removed;
        this.hub.doc.setTimelineData(cloneTimelineData(afterTl));
      },
      undo: () => {
        if (removedSnapshot) {
          this.hub.doc.insertNode(
            removedSnapshot.node,
            removedSnapshot.parentId,
            removedSnapshot.index
          );
        }
        this.hub.doc.setTimelineData(cloneTimelineData(beforeTl));
      },
    };
    this.hub.history.execute(cmd);
    this.syncAndRender();
  }

  private isInsideAnimatedFolder(node: DocumentNode): boolean {
    let parentId = node.parentId;
    while (parentId) {
      const parent = this.hub.doc.findNode(parentId);
      if (!parent) break;
      if (parent.kind === "folder" && parent.isAnimated && parent.timelineRole !== "ignore") {
        return true;
      }
      parentId = parent.parentId;
    }
    return false;
  }
}
