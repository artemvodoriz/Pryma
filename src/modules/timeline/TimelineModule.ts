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
  reorderCel,
  reorderTrackCelsToMatchFolder,
  rescaleTimelineFps,
  resizeCelLeft,
  resizeCelRight,
  shiftClipSubtree,
  staggerTimeline,
  syncTimelineWithDocument,
  trimCelLeft,
  trimCelRight,
  type FlattenedTimelineRow,
} from "./TimelineModel";
import {
  createDefaultEaseSide,
  evaluateOpacityAtFrame,
  evaluateTransformAtFrame,
  hexToPacked,
  unpackRgba,
  type Command,
  type DocumentNode,
  type LayerNode,
  type PrymaHub,
  type PrymaModule,
  type TimelineCel,
  type TimelineData,
  type TimelineEaseSide,
  type TimelineOpacityKey,
  type TimelineTrack,
  type TimelineTransformKey,
} from "../../core";
import { BezierPopover } from "./BezierPopover";

const STORAGE_HEIGHT_KEY = "pryma:timeline-height";
const STORAGE_TRACKS_WIDTH_KEY = "pryma:timeline-tracks-width";

const DEFAULT_HEIGHT = 220;
const MIN_HEIGHT = 120;
const FALLBACK_MAX_HEIGHT = 800;
const TOOLBAR_CLEARANCE_PX = 10;
const DEFAULT_TRACKS_WIDTH = 190;
const MIN_TRACKS_WIDTH = 130;
const MAX_TRACKS_WIDTH = 360;
const CELL_WIDTH = 28;

const CHEVRON_UP_SVG =
  '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.75" stroke-linecap="round" stroke-linejoin="round"><path d="M6 15l6 -6l6 6"/></svg>';
const CHEVRON_DOWN_SVG =
  '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.75" stroke-linecap="round" stroke-linejoin="round"><path d="M6 9l6 6l6 -6"/></svg>';
const TIMELINE_FAB_SVG =
  '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.75" stroke-linecap="round" stroke-linejoin="round"><path d="M4 4m0 2a2 2 0 0 1 2 -2h12a2 2 0 0 1 2 2v12a2 2 0 0 1 -2 2h-12a2 2 0 0 1 -2 -2z"/><path d="M8 4l0 16"/><path d="M16 4l0 16"/><path d="M4 8l4 0"/><path d="M4 16l4 0"/><path d="M4 12l16 0"/><path d="M16 8l4 0"/><path d="M16 16l4 0"/></svg>';
const EYE_OPEN_SVG =
  '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-linecap="round" stroke-linejoin="round"><path d="M10 12a2 2 0 1 0 4 0a2 2 0 0 0 -4 0"/><path d="M21 12c-2.4 4 -5.4 6 -9 6c-3.6 0 -6.6 -2 -9 -6c2.4 -4 5.4 -6 9 -6c3.6 0 6.6 2 9 6"/></svg>';
const EYE_CLOSED_SVG =
  '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-linecap="round" stroke-linejoin="round"><path d="M21 9c-2.4 2.667 -5.4 4 -9 4c-3.6 0 -6.6 -1.333 -9 -4"/><path d="M3 15l2.5 -3.8"/><path d="M21 14.976l-2.492 -3.776"/><path d="M9 17l.5 -4"/><path d="M15 17l-.5 -4"/></svg>';
const EYE_DOTTED_SVG =
  '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-linecap="round" stroke-linejoin="round"><path d="M10 12a2 2 0 1 0 4 0a2 2 0 0 0 -4 0"/><path d="M21 12h.01"/><path d="M3 12h.01"/><path d="M5 15h.01"/><path d="M5 9h.01"/><path d="M19 15h.01"/><path d="M12 18h.01"/><path d="M12 6h.01"/><path d="M8 17h.01"/><path d="M8 7h.01"/><path d="M16 17h.01"/><path d="M16 7h.01"/><path d="M19 9h.01"/></svg>';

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
    }
  | {
      kind: "folder-span";
      rowIndex: number;
      origData: TimelineData;
      startClientX: number;
      moved: boolean;
    }
  | {
      kind: "key-move";
      channel: "T" | "O";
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
  private fpsButtons = new Map<number, HTMLButtonElement>();
  private workspaceEl!: HTMLElement;
  private tracksColEl!: HTMLElement;
  private colResizerEl!: HTMLElement;
  private trackListEl!: HTMLElement;
  private rulerScrollEl!: HTMLElement;
  private rulerInnerEl!: HTMLElement;
  private gridScrollEl!: HTMLElement;
  private gridInnerEl!: HTMLElement;
  private lanesEl!: HTMLElement;
  private playheadCapEl!: HTMLElement;
  private playheadEl!: HTMLElement;
  private emptyHintEl!: HTMLElement;
  private contextMenuEl: HTMLElement | null = null;
  private contextOutsideHandler: ((e: PointerEvent) => void) | null = null;
  private bezierPopover: BezierPopover | null = null;
  private expandedKeyTracks = new Set<string>();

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
  private isTransforming = false;
  private isSyncingOrder = false;
  private isSyncingNames = false;
  private isSyncingSelection = false;
  private dragEdit: DragEditMode | null = null;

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
    this.closeContextMenu();
    this.bezierPopover?.close();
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
      const savedH = Number(localStorage.getItem(STORAGE_HEIGHT_KEY));
      if (Number.isFinite(savedH) && savedH >= MIN_HEIGHT && savedH <= 4000) {
        this.dockHeight = Math.round(savedH);
      }
      const savedW = Number(localStorage.getItem(STORAGE_TRACKS_WIDTH_KEY));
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

    const transportGroup = document.createElement("div");
    transportGroup.className = "pryma-timeline-fps-group";

    this.prevFrameBtn = document.createElement("button");
    this.prevFrameBtn.type = "button";
    this.prevFrameBtn.className = "pryma-btn-compact";
    this.prevFrameBtn.textContent = "‹";
    this.prevFrameBtn.title = "Previous Frame (,)";
    this.prevFrameBtn.addEventListener("click", () => this.stepFrame(-1));

    this.playBtn = document.createElement("button");
    this.playBtn.type = "button";
    this.playBtn.className = "pryma-btn-compact";
    this.playBtn.textContent = "▶ Play";
    this.playBtn.title = "Play / Stop Animation (Space)";
    this.playBtn.addEventListener("click", () => this.togglePlayback());

    this.nextFrameBtn = document.createElement("button");
    this.nextFrameBtn.type = "button";
    this.nextFrameBtn.className = "pryma-btn-compact";
    this.nextFrameBtn.textContent = "›";
    this.nextFrameBtn.title = "Next Frame (.)";
    this.nextFrameBtn.addEventListener("click", () => this.stepFrame(1));

    this.revBtn = document.createElement("button");
    this.revBtn.type = "button";
    this.revBtn.className = "pryma-btn-compact";
    this.revBtn.textContent = "◀ Rev";
    this.revBtn.title = "Toggle Reverse Playback";
    this.revBtn.addEventListener("click", () => this.toggleReverse());

    transportGroup.append(
      this.prevFrameBtn,
      this.playBtn,
      this.nextFrameBtn,
      this.revBtn
    );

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
      transportGroup,
      speedGroup,
      this.frameReadoutEl,
      fpsGroup,
      toolsGroup,
      this.addAnimBtn
    );
    this.headerEl.append(this.toggleBtn, controlsGroup);

    // Workspace area: left tracks column + right ruler & grid
    this.workspaceEl = document.createElement("div");
    this.workspaceEl.className = "pryma-timeline-workspace";

    const topHeadersRow = document.createElement("div");
    topHeadersRow.className = "pryma-timeline-headers-row";

    const tracksHeader = document.createElement("div");
    tracksHeader.className = "pryma-timeline-tracks-header";
    tracksHeader.textContent = "Tracks";

    const headerSpacer = document.createElement("div");
    headerSpacer.className = "pryma-timeline-header-spacer";

    this.rulerScrollEl = document.createElement("div");
    this.rulerScrollEl.className = "pryma-timeline-ruler-scroll";
    this.rulerInnerEl = document.createElement("div");
    this.rulerInnerEl.className = "pryma-timeline-ruler-inner";
    this.playheadCapEl = document.createElement("div");
    this.playheadCapEl.className = "pryma-timeline-playhead-cap";
    this.rulerInnerEl.appendChild(this.playheadCapEl);
    this.rulerScrollEl.appendChild(this.rulerInnerEl);

    topHeadersRow.append(tracksHeader, headerSpacer, this.rulerScrollEl);

    const bodyRow = document.createElement("div");
    bodyRow.className = "pryma-timeline-body-row";

    this.tracksColEl = document.createElement("div");
    this.tracksColEl.className = "pryma-timeline-tracks-col";
    this.trackListEl = document.createElement("div");
    this.trackListEl.className = "pryma-timeline-track-list";
    this.tracksColEl.appendChild(this.trackListEl);

    this.colResizerEl = document.createElement("div");
    this.colResizerEl.className = "pryma-timeline-col-resizer";
    this.colResizerEl.title = "Resize tracks column";

    this.gridScrollEl = document.createElement("div");
    this.gridScrollEl.className = "pryma-timeline-grid-scroll";
    this.gridInnerEl = document.createElement("div");
    this.gridInnerEl.className = "pryma-timeline-grid-inner";

    this.lanesEl = document.createElement("div");
    this.lanesEl.className = "pryma-timeline-lanes";

    this.playheadEl = document.createElement("div");
    this.playheadEl.className = "pryma-timeline-playhead";

    this.emptyHintEl = document.createElement("div");
    this.emptyHintEl.className = "pryma-timeline-empty";
    this.emptyHintEl.textContent =
      "Select a folder and click + Anim (or right-click folder → Animate Folder)";

    this.gridInnerEl.append(this.lanesEl, this.playheadEl, this.emptyHintEl);
    this.gridScrollEl.appendChild(this.gridInnerEl);

    bodyRow.append(this.tracksColEl, this.colResizerEl, this.gridScrollEl);
    this.workspaceEl.append(topHeadersRow, bodyRow);

    this.rootEl.append(this.resizerEl, this.headerEl, this.workspaceEl);
    this.hub.ui.timeline.appendChild(this.rootEl);

    this.fabBtn = document.createElement("button");
    this.fabBtn.type = "button";
    this.fabBtn.className = "pryma-ruler-fab pryma-timeline-fab";
    this.fabBtn.innerHTML = TIMELINE_FAB_SVG;
    this.fabBtn.title = "Open Timeline";
    this.fabBtn.setAttribute("aria-label", "Open Timeline");
    this.fabBtn.addEventListener("pointerdown", (e) => e.stopPropagation());
    this.fabBtn.addEventListener("click", (e) => {
      e.stopPropagation();
      this.setCollapsed(false);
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
          localStorage.setItem(STORAGE_HEIGHT_KEY, String(this.dockHeight));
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

      const onMove = (ev: PointerEvent) => {
        const nextW = Math.max(
          MIN_TRACKS_WIDTH,
          Math.min(MAX_TRACKS_WIDTH, Math.round(startW + (ev.clientX - startX)))
        );
        this.tracksWidth = nextW;
        this.rootEl.style.setProperty("--tl-tracks-width", `${nextW}px`);
      };
      const onUp = () => {
        window.removeEventListener("pointermove", onMove);
        window.removeEventListener("pointerup", onUp);
        try {
          localStorage.setItem(STORAGE_TRACKS_WIDTH_KEY, String(this.tracksWidth));
        } catch {
          // Ignore
        }
      };
      window.addEventListener("pointermove", onMove);
      window.addEventListener("pointerup", onUp);
    });

    // Synchronize horizontal and vertical scroll
    this.gridScrollEl.addEventListener("scroll", () => {
      this.rulerScrollEl.scrollLeft = this.gridScrollEl.scrollLeft;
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
      e.preventDefault();
      this.isScrubbing = true;
      this.rulerScrollEl.setPointerCapture(e.pointerId);
      this.goToFrame(frameFromClientX(e.clientX));
    });
    this.rulerScrollEl.addEventListener("pointermove", (e) => {
      if (this.isScrubbing) {
        this.goToFrame(frameFromClientX(e.clientX));
      } else if (e.shiftKey && this.hub.doc.hasActiveDocument()) {
        this.goToFrame(frameFromClientX(e.clientX));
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

    // Wheel scrubbing anywhere over the timeline panel (toolbar, tracks, ruler, grid)
    this.rootEl.addEventListener(
      "wheel",
      (e) => {
        if (this.collapsed || !this.hub.doc.hasActiveDocument()) return;
        if (this.isInputFocused(e.target)) return;
        e.preventDefault();
        const delta = e.deltaY > 0 || e.deltaX > 0 ? 1 : -1;
        this.stepFrame(delta);
      },
      { passive: false }
    );

    // Shift + mouse move over grid area
    this.gridScrollEl.addEventListener("pointermove", (e) => {
      if (
        !e.shiftKey ||
        this.isScrubbing ||
        this.dragEdit ||
        !this.hub.doc.hasActiveDocument()
      ) {
        return;
      }
      const rect = this.gridInnerEl.getBoundingClientRect();
      const x = e.clientX - rect.left;
      const maxFrame = computeTimelineMaxFrame(this.getTimelineData()) - 1;
      const frame = Math.max(0, Math.min(maxFrame, Math.floor(x / CELL_WIDTH)));
      this.goToFrame(frame);
    });

    // Global cel/folder-span drag handling
    window.addEventListener("pointermove", (e) => this.handleDragMove(e));
    window.addEventListener("pointerup", () => this.handleDragEnd());
    window.addEventListener("pointercancel", () => this.handleDragCancel());
  }

  private registerLayerExtensions(): void {
    const unsubBadge = this.hub.registerLayerBadgeContributor((node) => {
      if (node.kind === "folder") {
        if (node.timelineRole === "ignore") {
          const badge = document.createElement("span");
          badge.className = "pryma-layer-role-badge is-ignore";
          badge.textContent = "IGN";
          badge.title = "Ignored in Timeline";
          return badge;
        }
        if (node.isAnimated) {
          const animBadge = document.createElement("span");
          animBadge.className = "pryma-layer-anim-badge";
          animBadge.innerHTML = TIMELINE_FAB_SVG;
          animBadge.title = "Animated folder in Timeline";
          return animBadge;
        }
        return null;
      }

      if (node.timelineRole === "track" || node.timelineRole === "ignore") {
        const badge = document.createElement("span");
        badge.className = `pryma-layer-role-badge is-${node.timelineRole}`;
        badge.textContent = node.timelineRole === "track" ? "TRK" : "IGN";
        badge.title =
          node.timelineRole === "track"
            ? "Independent timeline track"
            : "Ignored in Timeline";
        return badge;
      }
      return null;
    });

    const unsubMenu = this.hub.registerLayerContextMenuContributor((node) => {
      if (node.kind === "folder") {
        const isAdded = Boolean(node.isAnimated) && node.timelineRole !== "ignore";
        const isIgnored = !node.isAnimated || node.timelineRole === "ignore";
        return {
          id: "timeline",
          label: "Timeline",
          items: [
            {
              label: "Add to Timeline",
              checked: isAdded,
              onClick: () => {
                const prevAnim = Boolean(node.isAnimated);
                const prevRole = node.timelineRole;
                const cmd: Command = {
                  id: crypto.randomUUID(),
                  label: "Add Folder to Timeline",
                  execute: () => {
                    this.hub.doc.updateNodeProps(node.id, {
                      isAnimated: true,
                      timelineRole: "cel",
                    });
                  },
                  undo: () => {
                    this.hub.doc.updateNodeProps(node.id, {
                      isAnimated: prevAnim,
                      timelineRole: prevRole,
                    });
                  },
                };
                this.hub.history.execute(cmd);
              },
            },
            {
              label: "Ignore in Timeline",
              checked: isIgnored,
              onClick: () => {
                const prevAnim = Boolean(node.isAnimated);
                const prevRole = node.timelineRole;
                const cmd: Command = {
                  id: crypto.randomUUID(),
                  label: "Ignore Folder in Timeline",
                  execute: () => {
                    this.hub.doc.updateNodeProps(node.id, {
                      isAnimated: false,
                      timelineRole: "ignore",
                    });
                  },
                  undo: () => {
                    this.hub.doc.updateNodeProps(node.id, {
                      isAnimated: prevAnim,
                      timelineRole: prevRole,
                    });
                  },
                };
                this.hub.history.execute(cmd);
              },
            },
          ],
        };
      }

      const curRole = node.timelineRole ?? "cel";
      const setLayerRole = (nextRole: "cel" | "track" | "ignore") => {
        if (curRole === nextRole) return;
        const parentFolder = node.parentId
          ? this.hub.doc.findNode(node.parentId)
          : null;
        const shouldMoveToBottom =
          nextRole === "track" &&
          parentFolder &&
          parentFolder.kind === "folder" &&
          Boolean(parentFolder.isAnimated);

        const prevIndex =
          parentFolder && parentFolder.kind === "folder"
            ? parentFolder.children.findIndex((c) => c.id === node.id)
            : -1;

        const cmd: Command = {
          id: crypto.randomUUID(),
          label: "Set Timeline Role",
          execute: () => {
            this.hub.doc.updateNodeProps(node.id, { timelineRole: nextRole });
            if (shouldMoveToBottom && parentFolder && prevIndex > 0) {
              this.hub.doc.moveNode(node.id, parentFolder.id, 0);
            }
          },
          undo: () => {
            this.hub.doc.updateNodeProps(node.id, { timelineRole: curRole });
            if (shouldMoveToBottom && parentFolder && prevIndex > 0) {
              this.hub.doc.moveNode(node.id, parentFolder.id, prevIndex + 1);
            }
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
            checked: curRole === "cel",
            onClick: () => setLayerRole("cel"),
          },
          {
            label: "Independent Track",
            checked: curRole === "track",
            onClick: () => setLayerRole("track"),
          },
          {
            label: "Ignore in Timeline",
            checked: curRole === "ignore",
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
        this.stopPlayback(false);
        this.collapsed = !Boolean(this.getTimelineData().panelOpen);
        this.syncDockLayout();
        this.syncAndRender();
      }),
      this.hub.events.on("tabs:changed", () => {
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
      this.hub.events.on("layer:reordered", ({ parentId }) =>
        this.handleLayerReordered(parentId)
      ),
      this.hub.events.on("layer:selected", ({ nodeId }) => {
        if (!this.isSyncingSelection && !this.isPlaying && nodeId) {
          this.jumpToClosestFrameForLayer(nodeId);
        }
        this.renderTracksAndGrid();
      }),
      this.hub.events.on("timeline:changed", () => this.syncAndRender()),
      this.hub.events.on("timeline:frame-changed", () => this.render()),
      this.hub.events.on("timeline:toggle-play", () => this.togglePlayback()),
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
      })
    );

    const onKeyDown = (e: KeyboardEvent) => {
      if (!this.hub.doc.hasActiveDocument() || this.isTransforming) return;
      if (this.isInputFocused(e.target)) return;
      if (e.ctrlKey || e.metaKey || e.altKey || e.shiftKey) return;

      if (e.code === "Comma") {
        e.preventDefault();
        this.stepFrame(-1);
      } else if (e.code === "Period") {
        e.preventDefault();
        this.stepFrame(1);
      }
    };

    window.addEventListener("keydown", onKeyDown);
    this.unsubscribers.push(() => {
      window.removeEventListener("keydown", onKeyDown);
    });
  }

  private handleLayerReordered(parentId: string | null): void {
    if (this.isSyncingOrder) return;
    this.syncAndRender();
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

  private handleDragMove(e: PointerEvent): void {
    if (!this.dragEdit) return;
    const dxPx = e.clientX - this.dragEdit.startClientX;
    const frameDelta = Math.round(dxPx / CELL_WIDTH);
    if (frameDelta !== 0) {
      this.dragEdit.moved = true;
    }

    if (this.dragEdit.kind === "folder-span") {
      const shifted = shiftClipSubtree(
        this.dragEdit.origData,
        this.rows,
        this.dragEdit.rowIndex,
        frameDelta
      );
      this.hub.doc.setTimelineData(shifted, false);
      this.syncAndRender();
      return;
    }

    if (this.dragEdit.kind === "key-move") {
      const { channel, trackId, keyIndex, origFrame, origData } = this.dragEdit;
      const next = cloneTimelineData(origData);
      const track = next.tracks.find((t) => t.id === trackId);
      if (!track) return;
      const targetFrame = Math.max(0, origFrame + frameDelta);
      if (channel === "T" && track.keyframes[keyIndex]) {
        track.keyframes[keyIndex].frame = targetFrame;
      } else if (channel === "O" && track.opacityKeyframes[keyIndex]) {
        track.opacityKeyframes[keyIndex].frame = targetFrame;
      }
      next.totalFrames = computeTimelineMaxFrame(next);
      this.hub.doc.setTimelineData(next, false);
      this.hub.events.emit("timeline:frame-changed", { frame: next.currentFrame });
      this.syncAndRender();
      return;
    }

    const { trackId, celId, origData, origStart, origDuration, kind } = this.dragEdit;
    const next = cloneTimelineData(origData);
    const track = next.tracks.find((t) => t.id === trackId);
    if (!track) return;

    if (kind === "cel-move") {
      track.cels = pushCelWithTail(track.cels, celId, origStart + frameDelta);
    } else if (kind === "cel-reorder") {
      track.cels = reorderCel(track.cels, celId, origStart + frameDelta);
    } else if (kind === "cel-right") {
      track.cels = resizeCelRight(track.cels, celId, origDuration + frameDelta);
    } else if (kind === "cel-left") {
      track.cels = resizeCelLeft(track.cels, celId, origStart + frameDelta);
    }

    next.totalFrames = computeTimelineMaxFrame(next);
    this.hub.doc.setTimelineData(next, false);
    this.syncAndRender();
  }

  private handleDragEnd(): void {
    if (!this.dragEdit) return;
    const drag = this.dragEdit;
    this.dragEdit = null;

    if (drag.moved) {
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
          } else {
            const movedKey = track.opacityKeyframes[drag.keyIndex];
            if (movedKey) {
              track.opacityKeyframes = track.opacityKeyframes.filter(
                (k, idx) => idx === drag.keyIndex || k.frame !== movedKey.frame
              );
              track.opacityKeyframes.sort((a, b) => a.frame - b.frame);
            }
          }
          this.hub.doc.setTimelineData(afterData, false);
        }
      }
      const label =
        drag.kind === "folder-span"
          ? "Timeline: Move Clip"
          : drag.kind === "key-move"
            ? `Timeline: Move ${drag.channel} Keyframe`
            : drag.kind === "cel-reorder"
              ? "Timeline: Reorder Cel"
              : drag.kind === "cel-left" || drag.kind === "cel-right"
                ? "Timeline: Resize Cel"
                : "Timeline: Move Cel";

      const afterTrack =
        drag.kind === "cel-move" || drag.kind === "cel-reorder"
          ? afterData.tracks.find((t) => t.id === drag.trackId)
          : undefined;
      const folderOrderDiff = afterTrack
        ? this.computeFolderOrderFromTrack(afterTrack)
        : null;

      if (folderOrderDiff && afterTrack) {
        const { folderId, beforeChildren, afterChildren } = folderOrderDiff;
        this.applyFolderChildrenOrder(folderId, afterChildren);

        const beforeSnap = cloneTimelineData(drag.origData);
        const afterSnap = cloneTimelineData(afterData);
        const cmd: Command = {
          id: crypto.randomUUID(),
          label,
          execute: () => {
            this.applyFolderChildrenOrder(folderId, afterChildren);
            this.hub.doc.setTimelineData(cloneTimelineData(afterSnap));
            this.applyFrameToDocument(afterSnap.currentFrame);
          },
          undo: () => {
            this.applyFolderChildrenOrder(folderId, beforeChildren);
            this.hub.doc.setTimelineData(cloneTimelineData(beforeSnap));
            this.applyFrameToDocument(beforeSnap.currentFrame);
          },
        };
        this.hub.history.pushExecuted(cmd);
      } else {
        this.pushTimelineCommand(label, drag.origData, afterData);
      }

      this.applyFrameToDocument(afterData.currentFrame);
      this.hub.events.emit("timeline:frame-changed", { frame: afterData.currentFrame });
      this.renderTracksAndGrid();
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
    this.hub.doc.updateNodeProps(targetFolder.id, { isAnimated: next });
    if (next) {
      this.setCollapsed(false);
    }
    this.syncAndRender();
    this.applyFrameToDocument(this.getTimelineData().currentFrame);
  }

  private stepFrame(delta: number): void {
    if (!this.hub.doc.hasActiveDocument()) return;
    if (this.isPlaying) {
      this.stopPlayback(false);
    }
    const tl = this.getTimelineData();
    const maxFrame = computeTimelineMaxFrame(tl) - 1;
    const next = Math.max(0, Math.min(maxFrame, tl.currentFrame + delta));
    this.goToFrame(next);
  }

  private goToFrame(frame: number): void {
    if (!this.hub.doc.hasActiveDocument()) return;
    const tl = this.getTimelineData();
    const clamped = Math.max(0, Math.min(computeTimelineMaxFrame(tl) - 1, frame));
    if (clamped === tl.currentFrame) {
      if (!this.isPlaying) {
        this.syncActiveLayerAtFrame(clamped);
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

  private syncActiveLayerAtFrame(frame: number): void {
    if (this.rows.length === 0) return;
    const activeId = this.hub.doc.getState().activeNodeId;

    // 1. Prefer the animated track that owns `activeId` (either as folder or cel)
    let preferredRow = this.rows.find(
      (r) =>
        r.track.mode === "animated" &&
        (r.track.nodeId === activeId ||
          r.track.cels.some((c) => c.layerId === activeId))
    );

    // 2. Fallback to the first animated track with a cel at `frame`
    if (!preferredRow) {
      preferredRow = this.rows.find(
        (r) =>
          r.track.mode === "animated" &&
          r.track.cels.some(
            (c) =>
              frame >= c.startFrame &&
              frame < c.startFrame + Math.max(1, c.duration)
          )
      );
    }

    if (!preferredRow || preferredRow.track.mode !== "animated") return;

    const celAtFrame = preferredRow.track.cels.find(
      (c) =>
        frame >= c.startFrame &&
        frame < c.startFrame + Math.max(1, c.duration)
    );
    if (celAtFrame && celAtFrame.layerId !== activeId) {
      this.isSyncingSelection = true;
      try {
        this.hub.doc.setActiveNode(celAtFrame.layerId);
      } finally {
        this.isSyncingSelection = false;
      }
    }
  }

  private jumpToClosestFrameForLayer(layerId: string): void {
    if (!this.hub.doc.hasActiveDocument()) return;
    const tl = this.getTimelineData();
    const cur = tl.currentFrame;

    const matchingCels: TimelineCel[] = [];
    for (const track of tl.tracks) {
      if (track.mode !== "animated") continue;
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
      this.goToFrame(bestFrame);
    } finally {
      this.isSyncingSelection = false;
    }
  }

  private togglePlayback(): void {
    if (!this.hub.doc.hasActiveDocument()) return;
    if (this.isPlaying) {
      this.stopPlayback(true);
    } else {
      this.startPlayback();
    }
  }

  private startPlayback(): void {
    if (this.isPlaying || this.rows.length === 0) return;
    const tl = this.getTimelineData();
    this.isPlaying = true;
    this.playReturnFrame = tl.currentFrame;
    this.playBtn.textContent = "■ Stop";
    this.playBtn.classList.add("is-active");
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
      const endFrame = Math.max(1, computePlaybackEndFrame(tl));
      const step = this.isReversed ? -1 : 1;
      const next = (tl.currentFrame + step + endFrame) % endFrame;
      this.goToFrame(next);
    }, intervalMs);
  }

  private toggleReverse(): void {
    this.isReversed = !this.isReversed;
    this.revBtn.classList.toggle("is-active", this.isReversed);
    if (this.isPlaying) {
      this.restartPlayInterval();
    }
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
    this.playBtn.textContent = "▶ Play";
    this.playBtn.classList.remove("is-active");
    if (returnToStart && this.hub.doc.hasActiveDocument()) {
      this.goToFrame(this.playReturnFrame);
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
    const clampedH = this.collapsed
      ? 0
      : Math.max(MIN_HEIGHT, Math.min(this.dockHeight, this.getMaxDockHeight()));
    this.rootEl.style.height = `${clampedH}px`;
    this.fabBtn.style.display = this.collapsed ? "flex" : "none";
    this.toggleIconEl.innerHTML = this.collapsed ? CHEVRON_UP_SVG : CHEVRON_DOWN_SVG;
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
    this.render();
  }

  private ensureNestedAnimatedFolders(
    nodes: DocumentNode[],
    inAnimatedParent: boolean
  ): void {
    const updatedIds: string[] = [];
    const walk = (list: DocumentNode[], parentAnimated: boolean) => {
      for (const node of list) {
        if (node.kind !== "folder") continue;
        if (node.timelineRole === "ignore") continue;
        if (parentAnimated && !node.isAnimated) {
          node.isAnimated = true;
          updatedIds.push(node.id);
        }
        walk(node.children, parentAnimated || Boolean(node.isAnimated));
      }
    };
    walk(nodes, inAnimatedParent);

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

    this.rulerInnerEl.innerHTML = "";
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
      this.rulerInnerEl.appendChild(tick);
    }

    const playheadLeft = tl.currentFrame * CELL_WIDTH - 2;
    const playheadWidth = CELL_WIDTH + 3;
    this.playheadCapEl.style.left = `${playheadLeft}px`;
    this.playheadCapEl.style.width = `${playheadWidth}px`;
    this.rulerInnerEl.appendChild(this.playheadCapEl);

    this.playheadEl.style.left = `${playheadLeft}px`;
    this.playheadEl.style.width = `${playheadWidth}px`;
    this.emptyHintEl.style.display = this.rows.length === 0 ? "flex" : "none";

    this.renderTracksAndGrid();
  }

  private renderTracksAndGrid(): void {
    this.trackListEl.innerHTML = "";
    this.lanesEl.innerHTML = "";

    const activeNodeId = this.hub.doc.hasActiveDocument()
      ? this.hub.doc.getState().activeNodeId
      : null;

    let visibleRowIndex = 0;
    for (let rowIndex = 0; rowIndex < this.rows.length; rowIndex++) {
      const row = this.rows[rowIndex];
      if (row.hiddenInUi) continue;

      const isOddRow = visibleRowIndex % 2 === 1;
      visibleRowIndex++;

      const trackRow = document.createElement("div");
      trackRow.className = "pryma-timeline-track-row";
      if (isOddRow) trackRow.classList.add("is-odd");
      if (row.node.id === activeNodeId) {
        trackRow.classList.add("is-active");
      }
      trackRow.style.paddingLeft = `${8 + row.depth * 12}px`;

      const visBtn = document.createElement("button");
      visBtn.type = "button";
      visBtn.className = "pryma-layer-vis";
      const hiddenByAncestor = row.node.visible && this.isHiddenByAncestor(row.node);
      visBtn.innerHTML = !row.node.visible
        ? EYE_CLOSED_SVG
        : hiddenByAncestor
          ? EYE_DOTTED_SVG
          : EYE_OPEN_SVG;
      visBtn.title = !row.node.visible
        ? "Show"
        : hiddenByAncestor
          ? "Hidden by parent folder"
          : "Hide";
      if (row.node.color) {
        visBtn.style.color = row.node.color;
      }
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

      if (row.isFolder && !row.isContainer) {
        const modeBtn = document.createElement("button");
        modeBtn.type = "button";
        modeBtn.className = "pryma-timeline-mode-btn";
        modeBtn.textContent = row.track.mode === "animated" ? "A" : "S";
        modeBtn.title =
          row.track.mode === "animated"
            ? "Animated (switch cel visibility per frame)"
            : "Static (keep layer visibility unchanged)";
        modeBtn.addEventListener("click", (e) => {
          e.stopPropagation();
          const nextMode: "animated" | "static" =
            row.track.mode === "animated" ? "static" : "animated";
          const tl = this.getTimelineData();
          const nextTracks = tl.tracks.map((t) =>
            t.id === row.track.id ? { ...t, mode: nextMode } : t
          );
          this.hub.doc.setTimelineData({ ...tl, tracks: nextTracks });
          this.syncAndRender();
        });
        trackRow.appendChild(modeBtn);
      }

      const hasAnyKeys =
        row.track.keyframes.length > 0 || row.track.opacityKeyframes.length > 0;
      const isKeysExpanded = this.expandedKeyTracks.has(row.track.id);
      const keysBtn = document.createElement("button");
      keysBtn.type = "button";
      keysBtn.className = "pryma-timeline-keys-btn";
      if (hasAnyKeys) keysBtn.classList.add("has-keys");
      if (isKeysExpanded) keysBtn.classList.add("is-active");
      keysBtn.textContent = "◆";
      keysBtn.title = "Toggle Transform (T) / Opacity (O) keyframe sub-tracks";
      keysBtn.addEventListener("click", (e) => {
        e.stopPropagation();
        if (this.expandedKeyTracks.has(row.track.id)) {
          this.expandedKeyTracks.delete(row.track.id);
        } else {
          this.expandedKeyTracks.add(row.track.id);
        }
        this.renderTracksAndGrid();
      });
      trackRow.appendChild(keysBtn);

      trackRow.addEventListener("click", () => {
        this.hub.doc.setActiveNode(row.node.id);
      });
      this.trackListEl.appendChild(trackRow);

      // Right grid lane
      const laneRow = document.createElement("div");
      laneRow.className = "pryma-timeline-lane-row";
      if (isOddRow) laneRow.classList.add("is-odd");

      if (this.dragEdit && this.dragEdit.moved) {
        const isTrackDragged =
          (this.dragEdit.kind === "cel-move" ||
            this.dragEdit.kind === "cel-reorder" ||
            this.dragEdit.kind === "cel-left" ||
            this.dragEdit.kind === "cel-right") &&
          this.dragEdit.trackId === row.track.id;
        const isFolderDragged = this.dragEdit.kind === "folder-span";
        if (isTrackDragged || isFolderDragged) {
          const origTrack = this.dragEdit.origData.tracks.find(
            (t) => t.id === row.track.id
          );
          if (origTrack) {
            for (const origCel of origTrack.cels) {
              const ghostEl = document.createElement("div");
              ghostEl.className = "pryma-timeline-cel-ghost";
              ghostEl.style.left = `${origCel.startFrame * CELL_WIDTH + 1}px`;
              ghostEl.style.width = `${Math.max(6, origCel.duration * CELL_WIDTH - 3)}px`;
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
            const [r, g, b] = unpackRgba(hexToPacked(row.node.color));
            spanEl.style.backgroundColor = `rgba(${r}, ${g}, ${b}, 0.3)`;
            spanEl.style.borderColor = `rgba(${r}, ${g}, ${b}, 0.65)`;
          }
          spanEl.title = `${row.node.name} clip (${span.end - span.start}f) — Drag to shift subtree`;
          spanEl.addEventListener("pointerdown", (e) => {
            if (e.button !== 0) return;
            e.preventDefault();
            e.stopPropagation();
            this.dragEdit = {
              kind: "folder-span",
              rowIndex,
              origData: cloneTimelineData(this.getTimelineData()),
              startClientX: e.clientX,
              moved: false,
            };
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
      const cloneRankByCelId = new Map<string, number>();
      const cloneCounterByLayer = new Map<string, number>();
      const sortedCels = [...row.track.cels].sort((a, b) => a.startFrame - b.startFrame);
      for (const c of sortedCels) {
        if (!c.isClone) continue;
        const rank = (cloneCounterByLayer.get(c.layerId) ?? 0) + 1;
        cloneCounterByLayer.set(c.layerId, rank);
        cloneRankByCelId.set(c.id, rank);
      }

      for (const cel of row.track.cels) {
        const celEl = document.createElement("div");
        celEl.className = "pryma-timeline-cel";
        if (cel.layerId === activeNodeId) {
          celEl.classList.add("is-active");
        }
        if (cel.isClone) {
          celEl.classList.add("is-clone");
        }
        celEl.style.left = `${cel.startFrame * CELL_WIDTH + 1}px`;
        celEl.style.width = `${Math.max(1, cel.duration) * CELL_WIDTH - 3}px`;
        const layerNode = this.hub.doc.findNode(cel.layerId);
        if (layerNode?.color) {
          const [r, g, b] = unpackRgba(hexToPacked(layerNode.color));
          celEl.style.backgroundColor = cel.isClone
            ? `rgba(${r}, ${g}, ${b}, 0.16)`
            : `rgba(${r}, ${g}, ${b}, 0.3)`;
          const borderAlpha = cel.isClone ? 0.38 : 0.72;
          celEl.style.borderLeftColor = `rgba(${r}, ${g}, ${b}, ${borderAlpha})`;
          celEl.style.borderRightColor = `rgba(${r}, ${g}, ${b}, ${borderAlpha})`;
        }
        celEl.title = `${layerNode?.name ?? "Cel"}${cel.isClone ? " [Clone]" : ""} (F${cel.startFrame + 1}, ${cel.duration}f)`;

        const reorderHandle = document.createElement("div");
        reorderHandle.className = "pryma-timeline-cel-reorder";
        reorderHandle.title = "Drag to reorder / insert cel";
        reorderHandle.addEventListener("pointerdown", (e) => {
          if (e.button !== 0) return;
          e.preventDefault();
          e.stopPropagation();
          this.dragEdit = {
            kind: "cel-reorder",
            trackId: row.track.id,
            celId: cel.id,
            origData: cloneTimelineData(this.getTimelineData()),
            origStart: cel.startFrame,
            origDuration: cel.duration,
            startClientX: e.clientX,
            moved: false,
          };
        });

        const leftHandle = document.createElement("div");
        leftHandle.className = "pryma-timeline-cel-handle is-left";
        leftHandle.addEventListener("pointerdown", (e) => {
          if (e.button !== 0) return;
          e.preventDefault();
          e.stopPropagation();
          this.dragEdit = {
            kind: "cel-left",
            trackId: row.track.id,
            celId: cel.id,
            origData: cloneTimelineData(this.getTimelineData()),
            origStart: cel.startFrame,
            origDuration: cel.duration,
            startClientX: e.clientX,
            moved: false,
          };
        });

        const rightHandle = document.createElement("div");
        rightHandle.className = "pryma-timeline-cel-handle is-right";
        rightHandle.addEventListener("pointerdown", (e) => {
          if (e.button !== 0) return;
          e.preventDefault();
          e.stopPropagation();
          this.dragEdit = {
            kind: "cel-right",
            trackId: row.track.id,
            celId: cel.id,
            origData: cloneTimelineData(this.getTimelineData()),
            origStart: cel.startFrame,
            origDuration: cel.duration,
            startClientX: e.clientX,
            moved: false,
          };
        });

        celEl.append(reorderHandle, leftHandle, rightHandle);

        const origNum = origNumByLayerId.get(cel.layerId);
        if (cel.isClone) {
          const cloneBadge = document.createElement("span");
          cloneBadge.className = "pryma-timeline-cel-clone-badge";
          cloneBadge.textContent = "C";
          celEl.appendChild(cloneBadge);
        }

        const labelEl = document.createElement("span");
        labelEl.className = "pryma-timeline-cel-label";
        if (cel.isClone) {
          const cloneRank = cloneRankByCelId.get(cel.id) ?? 1;
          labelEl.textContent =
            origNum !== undefined ? `${origNum}.${cloneRank}` : String(cloneRank);
        } else {
          labelEl.textContent =
            origNum !== undefined ? String(origNum) : (layerNode?.name ?? "");
        }
        celEl.appendChild(labelEl);

        celEl.addEventListener("pointerdown", (e) => {
          if (e.button !== 0) return;
          e.preventDefault();
          e.stopPropagation();
          this.hub.doc.setActiveNode(cel.layerId);
          this.dragEdit = {
            kind: "cel-move",
            trackId: row.track.id,
            celId: cel.id,
            origData: cloneTimelineData(this.getTimelineData()),
            origStart: cel.startFrame,
            origDuration: cel.duration,
            startClientX: e.clientX,
            moved: false,
          };
        });

        celEl.addEventListener("click", (e) => {
          e.stopPropagation();
          this.hub.doc.setActiveNode(cel.layerId);
          this.goToFrame(cel.startFrame);
        });

        celEl.addEventListener("contextmenu", (e) => {
          e.preventDefault();
          e.stopPropagation();
          this.openCelContextMenu(e.clientX, e.clientY, row.track, cel);
        });

        laneRow.appendChild(celEl);
      }

      if (row.isFolder && !row.isContainer) {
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

      if (isKeysExpanded) {
        this.renderKeySubtracks(row);
      }
    }
  }

  private renderKeySubtracks(row: FlattenedTimelineRow): void {
    const tl = this.getTimelineData();
    const currentFrame = tl.currentFrame;
    const track = row.track;

    // 1. Transform (T) sub-track
    this.renderSingleKeySubtrack(row, "T", track.keyframes, currentFrame);

    // 2. Opacity (O) sub-track
    this.renderSingleKeySubtrack(row, "O", track.opacityKeyframes, currentFrame);
  }

  private renderSingleKeySubtrack(
    row: FlattenedTimelineRow,
    channel: "T" | "O",
    keyframes: Array<TimelineTransformKey | TimelineOpacityKey>,
    currentFrame: number
  ): void {
    const track = row.track;
    const hasAtCurrent = keyframes.some((k) => k.frame === currentFrame);

    // Left sub-track header
    const subRow = document.createElement("div");
    subRow.className = "pryma-timeline-subtrack-row";
    subRow.style.paddingLeft = `${16 + row.depth * 12}px`;

    const lbl = document.createElement("span");
    lbl.className = "pryma-timeline-subtrack-label";
    lbl.textContent = channel;

    const nav = document.createElement("div");
    nav.className = "pryma-timeline-key-nav";

    const prevBtn = document.createElement("button");
    prevBtn.type = "button";
    prevBtn.className = "pryma-timeline-key-nav-btn";
    prevBtn.textContent = "‹";
    prevBtn.title = `Previous ${channel} keyframe`;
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
      ? `Remove ${channel} keyframe at frame ${currentFrame + 1}`
      : `Add ${channel} keyframe at frame ${currentFrame + 1}`;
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
    nextBtn.title = `Next ${channel} keyframe`;
    nextBtn.addEventListener("click", (e) => {
      e.stopPropagation();
      this.jumpToAdjacentKey(keyframes, 1);
    });

    nav.append(prevBtn, addBtn, nextBtn);

    const inputsWrap = document.createElement("div");
    inputsWrap.className = "pryma-timeline-key-inputs";

    if (channel === "T") {
      const val = evaluateTransformAtFrame(track.keyframes, currentFrame);
      const xIn = this.makeNumInput(Math.round(val.dx), "Transform X offset (px)", (nx) => {
        this.upsertTransformKey(track.id, currentFrame, nx, Math.round(val.dy));
      });
      const yIn = this.makeNumInput(Math.round(val.dy), "Transform Y offset (px)", (ny) => {
        this.upsertTransformKey(track.id, currentFrame, Math.round(val.dx), ny);
      });
      inputsWrap.append(xIn, yIn);
    } else {
      const val = evaluateOpacityAtFrame(track.opacityKeyframes, currentFrame) ?? 100;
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
      inputsWrap.append(oIn);
    }

    subRow.append(lbl, nav, inputsWrap);
    this.trackListEl.appendChild(subRow);

    // Right sub-track lane
    const subLane = document.createElement("div");
    subLane.className = "pryma-timeline-sublane-row";
    subLane.title = `Double-click to add ${channel} keyframe`;

    subLane.addEventListener("dblclick", (e) => {
      e.stopPropagation();
      const rect = subLane.getBoundingClientRect();
      const frame = Math.max(0, Math.floor((e.clientX - rect.left) / CELL_WIDTH));
      this.addInterpolatedKeyAtFrame(track.id, channel, frame);
    });

    for (let keyIdx = 0; keyIdx < keyframes.length; keyIdx++) {
      const kf = keyframes[keyIdx];
      const diamond = document.createElement("button");
      diamond.type = "button";
      diamond.className = "pryma-timeline-key-diamond";
      if (kf.frame === currentFrame) {
        diamond.classList.add("is-current");
      }
      if (kf.outEase.type === "bezier" || kf.inEase.type === "bezier") {
        diamond.classList.add("is-bezier");
      } else if (kf.outEase.type === "hold") {
        diamond.classList.add("is-hold");
      }

      diamond.style.left = `${kf.frame * CELL_WIDTH + CELL_WIDTH * 0.5}px`;
      diamond.textContent = "◆";
      diamond.title =
        channel === "T"
          ? `T @ F${kf.frame + 1}: (${(kf as TimelineTransformKey).x}, ${(kf as TimelineTransformKey).y}) — Drag to move, Right-click for ease curve`
          : `O @ F${kf.frame + 1}: ${(kf as TimelineOpacityKey).opacity}% — Drag to move, Right-click for ease curve`;

      diamond.addEventListener("pointerdown", (e) => {
        if (e.button !== 0) return;
        e.preventDefault();
        e.stopPropagation();
        this.dragEdit = {
          kind: "key-move",
          channel,
          trackId: track.id,
          keyIndex: keyIdx,
          origFrame: kf.frame,
          origData: cloneTimelineData(this.getTimelineData()),
          startClientX: e.clientX,
          moved: false,
        };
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
    keyframes: Array<TimelineTransformKey | TimelineOpacityKey>,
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
    channel: "T" | "O",
    frame: number
  ): void {
    const tl = this.getTimelineData();
    const track = tl.tracks.find((t) => t.id === trackId);
    if (!track) return;

    if (channel === "T") {
      const { dx, dy } = evaluateTransformAtFrame(track.keyframes, frame);
      this.upsertTransformKey(trackId, frame, Math.round(dx), Math.round(dy));
    } else {
      const op = evaluateOpacityAtFrame(track.opacityKeyframes, frame) ?? 100;
      this.upsertOpacityKey(trackId, frame, Math.round(op));
    }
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
    this.pushTimelineCommand("Timeline: Set T Keyframe", before, after);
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
    this.hub.doc.setTimelineData(after);
    this.pushTimelineCommand("Timeline: Set O Keyframe", before, after);
    this.hub.events.emit("timeline:frame-changed", { frame: after.currentFrame });
    this.syncAndRender();
  }

  private removeKeyAtFrame(
    trackId: string,
    channel: "T" | "O",
    frame: number
  ): void {
    const before = cloneTimelineData(this.getTimelineData());
    const after = cloneTimelineData(before);
    const track = after.tracks.find((t) => t.id === trackId);
    if (!track) return;

    if (channel === "T") {
      track.keyframes = track.keyframes.filter((k) => k.frame !== frame);
    } else {
      track.opacityKeyframes = track.opacityKeyframes.filter((k) => k.frame !== frame);
    }
    after.totalFrames = computeTimelineMaxFrame(after);
    this.hub.doc.setTimelineData(after);
    this.pushTimelineCommand(`Timeline: Remove ${channel} Keyframe`, before, after);
    this.hub.events.emit("timeline:frame-changed", { frame: after.currentFrame });
    this.syncAndRender();
  }

  private openBezierForKey(
    clientX: number,
    clientY: number,
    trackId: string,
    channel: "T" | "O",
    frame: number
  ): void {
    this.bezierPopover?.close();
    const beforeSnap = cloneTimelineData(this.getTimelineData());
    const track = beforeSnap.tracks.find((t) => t.id === trackId);
    if (!track) return;

    const kf =
      channel === "T"
        ? track.keyframes.find((k) => k.frame === frame)
        : track.opacityKeyframes.find((k) => k.frame === frame);
    if (!kf) return;

    let changed = false;
    this.bezierPopover = new BezierPopover({
      anchorX: clientX,
      anchorY: clientY,
      title: `${channel} Ease @ F${frame + 1}`,
      outEase: kf.outEase,
      inEase: kf.inEase,
      onChange: (outEase: TimelineEaseSide, inEase: TimelineEaseSide) => {
        changed = true;
        const next = cloneTimelineData(this.getTimelineData());
        const t = next.tracks.find((tr) => tr.id === trackId);
        const k =
          channel === "T"
            ? t?.keyframes.find((item) => item.frame === frame)
            : t?.opacityKeyframes.find((item) => item.frame === frame);
        if (!k) return;
        k.outEase = outEase;
        k.inEase = inEase;
        this.hub.doc.setTimelineData(next, false);
        this.hub.events.emit("timeline:frame-changed", { frame: next.currentFrame });
        this.renderTracksAndGrid();
      },
      onDelete: () => {
        changed = false;
        this.removeKeyAtFrame(trackId, channel, frame);
      },
      onClose: () => {
        this.bezierPopover = null;
        if (changed) {
          const afterSnap = cloneTimelineData(this.getTimelineData());
          this.pushTimelineCommand(`Timeline: Edit ${channel} Ease`, beforeSnap, afterSnap);
        }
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
        onClick();
      });
      menu.appendChild(btn);
    };

    addItem("Clone Cel", () => this.cloneCel(track.id, cel));
    addItem("Duplicate Cel", () => this.duplicateCel(track, cel));
    addItem(
      "Make New Layer",
      () => this.makeNewLayerFromClone(track, cel),
      !cel.isClone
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

  private addNewCelAtTrackEnd(track: TimelineTrack): void {
    const folder = this.hub.doc.findNode(track.nodeId);
    if (!folder || folder.kind !== "folder") return;

    const state = this.hub.doc.getState();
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

    const cmd: Command = {
      id: crypto.randomUUID(),
      label: "Timeline: Add Frame Layer",
      execute: () => {
        this.hub.doc.insertNode(newLayer, folder.id, 0);
        this.hub.doc.setActiveNode(newLayer.id);
        this.goToFrame(endFrame);
      },
      undo: () => {
        this.hub.doc.removeNode(newLayer.id);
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
        this.hub.doc.setTimelineData(cloneTimelineData(beforeTl));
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
        this.hub.doc.setTimelineData(cloneTimelineData(beforeTl));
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

  private isHiddenByAncestor(node: DocumentNode): boolean {
    let parentId = node.parentId;
    while (parentId) {
      const parent = this.hub.doc.findNode(parentId);
      if (!parent) break;
      if (!parent.visible) return true;
      parentId = parent.parentId;
    }
    return false;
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
