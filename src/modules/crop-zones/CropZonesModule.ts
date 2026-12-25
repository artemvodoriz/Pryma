import {
  ANCHOR_3X3_LIST,
  adaptExportCropZoneForTarget,
  attachLabelScrub,
  cloneExportCropZone,
  collectNodesWithCropZones,
  computeNodeAutoContentBounds,
  createDefaultExportCropZone,
  createSegmentedToggle,
  CURSOR_EW_RESIZE,
  CURSOR_GRAB,
  CURSOR_GRABBING,
  CURSOR_MOVE,
  CURSOR_NESW_RESIZE,
  CURSOR_NS_RESIZE,
  CURSOR_NWSE_RESIZE,
  getAnchorRatios,
  getIconSvg,
  getNodeAnimationFrameBounds,
  getNodeFolderDepth,
  isInputFocused,
  isNodeInAnimatedHierarchy,
  resolveExportCropZoneRect,
  resolveUiColor,
  setIcon,
  syncAnchorFromRect,
  type Anchor3x3,
  type Command,
  type DocumentNode,
  type ExportCropSizeSnap,
  type ExportCropZone,
  type PrymaHub,
  type PrymaModule,
  type Rect,
  type SegmentedToggleHandle,
  type ToolId,
  type ViewportTransform,
} from "../../core";

const DEFAULT_ZONE_COLOR = "#649AF2";
const ANCHOR_HIT_RADIUS_PX = 11;
const ZONE_HIT_MARGIN_PX = 6;

type CropHandleId = "nw" | "n" | "ne" | "e" | "se" | "s" | "sw" | "w";
type CropZoneDragTarget = "anchor" | "zone" | CropHandleId;
type AxisLock = "h" | "v" | "nwse" | "nesw" | null;

/**
 * Export Crop Zones module (`mod-crop-zones`):
 * Centralizes all node-attached `ExportCropZone` entries in the right dock panel
 * without adding extra clutter to the Layers context menu or creating helper layers.
 * Rendering happens in `mod-viewport`; future `mod-export` reads `BaseNode.cropZone`.
 */
export class CropZonesModule implements PrymaModule {
  readonly id = "mod-crop-zones";

  private hub!: PrymaHub;
  private panelEl!: HTMLElement;
  private zonesWinEl!: HTMLElement;
  private emptyHintEl!: HTMLElement;
  private addBtn!: HTMLButtonElement;
  private toggleAllBtn!: HTMLButtonElement;
  private copyZoneBtn!: HTMLButtonElement;
  private pasteZoneBtn!: HTMLButtonElement;
  private listEl!: HTMLElement;
  private inspectorEl!: HTMLElement;

  private modeToggle!: SegmentedToggleHandle<"auto" | "fixed">;
  private sizeSnapToggle!: SegmentedToggleHandle<ExportCropSizeSnap>;
  private frameModeToggle!: SegmentedToggleHandle<"auto" | "custom">;
  private anchorButtons = new Map<Anchor3x3, HTMLButtonElement>();
  private axInput!: HTMLInputElement;
  private ayInput!: HTMLInputElement;
  private wFieldEl!: HTMLElement;
  private hFieldEl!: HTMLElement;
  private wInput!: HTMLInputElement;
  private hInput!: HTMLInputElement;
  private padTopInput!: HTMLInputElement;
  private padRightInput!: HTMLInputElement;
  private padBottomInput!: HTMLInputElement;
  private padLeftInput!: HTMLInputElement;
  private padLinkVEl!: HTMLElement;
  private padLinkVBtn!: HTMLButtonElement;
  private padLinkHEl!: HTMLElement;
  private padLinkHBtn!: HTMLButtonElement;
  private animSectionEl!: HTMLElement;
  private frameRangeRowEl!: HTMLElement;
  private startFrameInput!: HTMLInputElement;
  private endFrameInput!: HTMLInputElement;
  private animHintEl!: HTMLElement;
  private inspectorTitleEl!: HTMLElement;

  private selectedNodeId: string | null = null;
  private editingNodeId: string | null = null;
  private copiedZone: {
    zone: ExportCropZone;
    sourceDepth: number;
    sourceName: string;
  } | null = null;
  private copyFeedbackTimer: number | null = null;
  private activeTool: ToolId = "pencil";
  private isSpaceDown = false;
  private zoomHeldCode: string | null = null;
  private manualPadLinks = new Map<string, { v: boolean; h: boolean }>();
  private hoverCursor: string | null = null;
  private viewportTransform: ViewportTransform = {
    panX: 0,
    panY: 0,
    zoom: 1,
    viewWidth: 0,
    viewHeight: 0,
  };
  private dragState: {
    nodeId: string;
    target: CropZoneDragTarget;
    startClientX: number;
    startClientY: number;
    origZone: ExportCropZone;
    origResolved: Rect;
    lastDx: number;
    lastDy: number;
    lockedAxis: AxisLock;
  } | null = null;
  private pendingInputSession: {
    docId: string;
    nodeId: string;
    input: HTMLInputElement;
    before: ExportCropZone;
    label: string;
  } | null = null;
  private isPanelVisible = false;
  private isSyncingInputs = false;
  private readonly onWindowResize = () => this.positionZonesWindow();
  private readonly unsubscribers: Array<() => void> = [];

  init(hub: PrymaHub): void {
    this.hub = hub;
    this.mountPanel();
    this.bindEvents();
    this.render();
  }

  dispose(): void {
    this.commitPendingInputSession();
    this.stopEdit();
    if (this.copyFeedbackTimer !== null) {
      window.clearTimeout(this.copyFeedbackTimer);
      this.copyFeedbackTimer = null;
    }
    window.removeEventListener("resize", this.onWindowResize);
    for (const unsub of this.unsubscribers) {
      unsub();
    }
    this.unsubscribers.length = 0;
    this.zonesWinEl.remove();
    this.panelEl.remove();
  }

  private mountPanel(): void {
    this.panelEl = document.createElement("div");
    this.panelEl.className = "pryma-crop-zones-panel";

    const header = document.createElement("div");
    header.className = "pryma-panel-header pryma-crop-zones-header";
    const title = document.createElement("span");
    title.textContent = "Crop Zones";

    const inspectorActions = document.createElement("div");
    inspectorActions.className = "pryma-panel-actions";

    this.copyZoneBtn = document.createElement("button");
    this.copyZoneBtn.type = "button";
    this.copyZoneBtn.className = "pryma-icon-btn pryma-crop-zones-icon-btn";
    this.copyZoneBtn.title = "Copy selected crop zone settings";
    setIcon(this.copyZoneBtn, "copy");
    this.copyZoneBtn.addEventListener("click", () => this.copySelectedZone());

    this.pasteZoneBtn = document.createElement("button");
    this.pasteZoneBtn.type = "button";
    this.pasteZoneBtn.className = "pryma-icon-btn pryma-crop-zones-icon-btn";
    this.pasteZoneBtn.title = "Paste crop zone settings (replaces selected zone)";
    setIcon(this.pasteZoneBtn, "paste");
    this.pasteZoneBtn.addEventListener("click", () => this.pasteToSelectedZone());

    inspectorActions.append(this.copyZoneBtn, this.pasteZoneBtn);
    header.append(title, inspectorActions);

    // Separate floating mini-window for the crop zones list (matches Export & Shapes)
    this.zonesWinEl = document.createElement("div");
    this.zonesWinEl.className = "pryma-crop-zones-win";
    this.zonesWinEl.hidden = true;
    this.zonesWinEl.addEventListener("pointerdown", (e) => e.stopPropagation());
    this.zonesWinEl.addEventListener("contextmenu", (e) => e.preventDefault());

    const winHeader = document.createElement("div");
    winHeader.className = "pryma-panel-header pryma-crop-zones-header";
    const winTitle = document.createElement("span");
    winTitle.textContent = "Zones";

    const headerActions = document.createElement("div");
    headerActions.className = "pryma-panel-actions";

    this.toggleAllBtn = document.createElement("button");
    this.toggleAllBtn.type = "button";
    this.toggleAllBtn.className = "pryma-icon-btn pryma-crop-zones-icon-btn";
    this.toggleAllBtn.title = "Show or hide all crop zones on canvas";
    setIcon(this.toggleAllBtn, "eyeOpen");
    this.toggleAllBtn.addEventListener("click", () => this.toggleAllVisibility());

    this.addBtn = document.createElement("button");
    this.addBtn.type = "button";
    this.addBtn.className = "pryma-icon-btn pryma-crop-zones-icon-btn";
    this.addBtn.title = "Add crop zone for the selected layer or folder";
    setIcon(this.addBtn, "plusSquare");
    this.addBtn.addEventListener("click", () => this.addZoneForActiveNode());

    headerActions.append(this.toggleAllBtn, this.addBtn);
    winHeader.append(winTitle, headerActions);

    this.listEl = document.createElement("div");
    this.listEl.className = "pryma-crop-zones-list";
    this.zonesWinEl.append(winHeader, this.listEl);
    document.body.appendChild(this.zonesWinEl);
    window.addEventListener("resize", this.onWindowResize);

    this.emptyHintEl = document.createElement("div");
    this.emptyHintEl.className = "pryma-crop-zones-empty";
    this.emptyHintEl.textContent = "Select a zone or click + in Zones.";

    this.inspectorEl = this.buildInspector();
    this.panelEl.append(header, this.emptyHintEl, this.inspectorEl);

    this.hub.ui.registerRightPanel({
      id: "crop-zones",
      title: "Crop Zones",
      iconId: "crop",
      iconSvg: getIconSvg("crop"),
      element: this.panelEl,
      onShow: () => {
        this.isPanelVisible = true;
        this.render();
      },
      onHide: () => {
        this.isPanelVisible = false;
        this.zonesWinEl.hidden = true;
        this.stopEdit();
      },
    });
  }

  private buildInspector(): HTMLElement {
    const wrap = document.createElement("div");
    wrap.className = "pryma-crop-zones-inspector";

    this.inspectorTitleEl = document.createElement("div");
    this.inspectorTitleEl.className = "pryma-crop-zones-inspector-title";
    wrap.appendChild(this.inspectorTitleEl);

    // Unified card helper matching UI_RULES.md (.pryma-modal-field.is-stacked)
    const createBlock = (heading: string, ...children: HTMLElement[]): HTMLElement => {
      const block = document.createElement("div");
      block.className = "pryma-modal-field is-stacked";
      const header = document.createElement("span");
      header.textContent = heading;
      block.append(header, ...children);
      return block;
    };

    // Mode block: Auto/Fixed and Size snap share one grid so all toggle halves match the widest button
    const modeGrid = document.createElement("div");
    modeGrid.className = "pryma-crop-zones-mode-grid";

    const modeLabel = document.createElement("span");
    modeLabel.className = "pryma-crop-zones-label";
    modeLabel.textContent = "Mode";
    this.modeToggle = createSegmentedToggle<"auto" | "fixed">({
      options: [
        {
          value: "auto",
          label: "Auto",
          title: "Automatically fit content symmetrically around the static anchor",
        },
        {
          value: "fixed",
          label: "Fixed",
          title: "Keep manual crop zone position and dimensions",
        },
      ],
      value: "auto",
      onChange: (mode) => this.updateSelectedZoneMode(mode),
    });

    const sizeTypeLabel = document.createElement("span");
    sizeTypeLabel.className = "pryma-crop-zones-label";
    sizeTypeLabel.textContent = "Size";
    this.sizeSnapToggle = createSegmentedToggle<ExportCropSizeSnap>({
      options: [
        {
          value: "multiple-of-4",
          label: "Mult. of 4",
          title: "Round width and height up to a multiple of 4 (Unity-friendly)",
        },
        {
          value: "exact",
          label: "Exact",
          title: "Keep exact pixel dimensions",
        },
      ],
      value: "multiple-of-4",
      onChange: (sizeSnap) => this.updateSelectedSizeSnap(sizeSnap),
    });

    modeGrid.append(
      modeLabel,
      this.modeToggle.element,
      sizeTypeLabel,
      this.sizeSnapToggle.element
    );
    wrap.appendChild(createBlock("Mode", modeGrid));

    // Anchor 3x3 + static coordinates
    const anchorContent = document.createElement("div");
    anchorContent.className = "pryma-crop-zones-anchor-content";

    const grid = document.createElement("div");
    grid.className = "pryma-anchor-grid pryma-crop-zones-anchor-grid";
    for (const anchor of ANCHOR_3X3_LIST) {
      const btn = document.createElement("button");
      btn.type = "button";
      btn.className = "pryma-anchor-dot";
      btn.title = `Anchor: ${anchor}`;
      btn.addEventListener("click", () => this.updateSelectedAnchor(anchor));
      this.anchorButtons.set(anchor, btn);
      grid.appendChild(btn);
    }

    const anchorCoords = document.createElement("div");
    anchorCoords.className = "pryma-crop-zones-coord-col";
    const axGroup = this.makeNumberField(
      "Pos X",
      -8192,
      8192,
      (z, _node, v) => {
        const dx = v - z.anchorX;
        z.anchorX = v;
        if (z.mode === "fixed") {
          z.x += dx;
        }
      },
      "Move Crop Zone Anchor"
    );
    this.axInput = axGroup.input;
    const ayGroup = this.makeNumberField(
      "Pos Y",
      -8192,
      8192,
      (z, _node, v) => {
        const dy = v - z.anchorY;
        z.anchorY = v;
        if (z.mode === "fixed") {
          z.y += dy;
        }
      },
      "Move Crop Zone Anchor"
    );
    this.ayInput = ayGroup.input;
    anchorCoords.append(axGroup.el, ayGroup.el);

    anchorContent.append(grid, anchorCoords);

    const centerAnchorBtn = document.createElement("button");
    centerAnchorBtn.type = "button";
    centerAnchorBtn.className = "pryma-btn-compact";
    centerAnchorBtn.textContent = "Center on Content";
    centerAnchorBtn.title = "Align anchor to the center of the layer or folder content";
    centerAnchorBtn.addEventListener("click", () => this.centerSelectedAnchor());

    wrap.appendChild(createBlock("Anchor Position", anchorContent, centerAnchorBtn));

    // Size (W, H) — always visible, read-only & dimmed in Auto mode
    const sizeGrid = document.createElement("div");
    sizeGrid.className = "pryma-crop-zones-grid-2";

    const wField = this.makeNumberField(
      "W",
      1,
      16384,
      (z, _node, v) => {
        z.width = Math.max(1, v);
        const { rx } = getAnchorRatios(z.anchor);
        z.x = Math.round(z.anchorX - z.width * rx);
      },
      "Resize Crop Zone"
    );
    this.wFieldEl = wField.el;
    this.wInput = wField.input;

    const hField = this.makeNumberField(
      "H",
      1,
      16384,
      (z, _node, v) => {
        z.height = Math.max(1, v);
        const { ry } = getAnchorRatios(z.anchor);
        z.y = Math.round(z.anchorY - z.height * ry);
      },
      "Resize Crop Zone"
    );
    this.hFieldEl = hField.el;
    this.hInput = hField.input;

    sizeGrid.append(wField.el, hField.el);
    wrap.appendChild(createBlock("Size (px)", sizeGrid));

    // Padding (px) — paired like New Canvas dimensions with link brackets
    const padPairs = document.createElement("div");
    padPairs.className = "pryma-crop-zones-pad-pairs";

    const pt = this.makeNumberField(
      "Top",
      0,
      2048,
      (z, node, v) => {
        const val = Math.max(0, v);
        const updates: Partial<ExportCropZone["padding"]> = { top: val };
        if (this.isAxisLinked(node.id, z, "v")) {
          updates.bottom = val;
        }
        this.applyPaddingWithAnchorSync(z, updates);
      },
      "Change Crop Zone Padding"
    );
    this.padTopInput = pt.input;
    const pr = this.makeNumberField(
      "Right",
      0,
      2048,
      (z, node, v) => {
        const val = Math.max(0, v);
        const updates: Partial<ExportCropZone["padding"]> = { right: val };
        if (this.isAxisLinked(node.id, z, "h")) {
          updates.left = val;
        }
        this.applyPaddingWithAnchorSync(z, updates);
      },
      "Change Crop Zone Padding"
    );
    this.padRightInput = pr.input;
    const pb = this.makeNumberField(
      "Bottom",
      0,
      2048,
      (z, node, v) => {
        const val = Math.max(0, v);
        const updates: Partial<ExportCropZone["padding"]> = { bottom: val };
        if (this.isAxisLinked(node.id, z, "v")) {
          updates.top = val;
        }
        this.applyPaddingWithAnchorSync(z, updates);
      },
      "Change Crop Zone Padding"
    );
    this.padBottomInput = pb.input;
    const pl = this.makeNumberField(
      "Left",
      0,
      2048,
      (z, node, v) => {
        const val = Math.max(0, v);
        const updates: Partial<ExportCropZone["padding"]> = { left: val };
        if (this.isAxisLinked(node.id, z, "h")) {
          updates.right = val;
        }
        this.applyPaddingWithAnchorSync(z, updates);
      },
      "Change Crop Zone Padding"
    );
    this.padLeftInput = pl.input;

    const makePadLinkCol = (
      axis: "v" | "h"
    ): { col: HTMLElement; btn: HTMLButtonElement } => {
      const col = document.createElement("div");
      col.className = "pryma-modal-link-col pryma-crop-zones-pad-link-col";
      const topArm = document.createElement("div");
      topArm.className = "pryma-modal-link-arm is-top";
      const btn = document.createElement("button");
      btn.type = "button";
      btn.className = "pryma-btn-compact pryma-modal-link-btn";
      setIcon(btn, "unlink");
      btn.addEventListener("click", () => this.toggleManualPadLink(axis));
      const bottomArm = document.createElement("div");
      bottomArm.className = "pryma-modal-link-arm is-bottom";
      col.append(topArm, btn, bottomArm);
      return { col, btn };
    };

    const padVRow = document.createElement("div");
    padVRow.className = "pryma-modal-dims-row";
    const padVInputs = document.createElement("div");
    padVInputs.className = "pryma-modal-dims-inputs";
    padVInputs.append(pt.el, pb.el);
    const linkV = makePadLinkCol("v");
    this.padLinkVEl = linkV.col;
    this.padLinkVBtn = linkV.btn;
    padVRow.append(padVInputs, this.padLinkVEl);

    const padHRow = document.createElement("div");
    padHRow.className = "pryma-modal-dims-row";
    const padHInputs = document.createElement("div");
    padHInputs.className = "pryma-modal-dims-inputs";
    padHInputs.append(pl.el, pr.el);
    const linkH = makePadLinkCol("h");
    this.padLinkHEl = linkH.col;
    this.padLinkHBtn = linkH.btn;
    padHRow.append(padHInputs, this.padLinkHEl);

    padPairs.append(padVRow, padHRow);
    wrap.appendChild(createBlock("Padding (px)", padPairs));

    // Animation frame range (shown only for animated folders & their children)
    const animModeRow = document.createElement("div");
    animModeRow.className = "pryma-crop-zones-row";
    const animModeText = document.createElement("span");
    animModeText.className = "pryma-crop-zones-label";
    animModeText.textContent = "Frames";
    this.frameModeToggle = createSegmentedToggle<"auto" | "custom">({
      options: [
        {
          value: "auto",
          label: "Auto",
          title: "Use the folder's full duration on the timeline",
        },
        {
          value: "custom",
          label: "Custom",
          title: "Specify a custom frame range for this crop zone",
        },
      ],
      value: "auto",
      onChange: (mode) => this.updateSelectedFrameRangeMode(mode),
    });
    animModeRow.append(animModeText, this.frameModeToggle.element);

    this.frameRangeRowEl = document.createElement("div");
    this.frameRangeRowEl.className = "pryma-crop-zones-grid-2";

    const sf = this.makeNumberField(
      "Start",
      1,
      9999,
      (z, node, v) => {
        const autoBounds = getNodeAnimationFrameBounds(
          this.hub.doc.getState(),
          node
        ) ?? {
          startFrame: 0,
          endFrame: Math.max(0, (this.hub.doc.getState().timeline?.totalFrames ?? 1) - 1),
        };
        const start0 = Math.max(0, v - 1);
        const currentEnd = z.frameRange?.endFrame ?? autoBounds.endFrame;
        const end0 = Math.max(start0, currentEnd);
        z.frameRange = { mode: "custom", startFrame: start0, endFrame: end0 };
      },
      "Change Crop Zone Frame Range"
    );
    this.startFrameInput = sf.input;

    const ef = this.makeNumberField(
      "End",
      1,
      9999,
      (z, node, v) => {
        const autoBounds = getNodeAnimationFrameBounds(
          this.hub.doc.getState(),
          node
        ) ?? {
          startFrame: 0,
          endFrame: Math.max(0, (this.hub.doc.getState().timeline?.totalFrames ?? 1) - 1),
        };
        const currentStart = z.frameRange?.startFrame ?? autoBounds.startFrame;
        const start0 = Math.max(0, currentStart);
        const end0 = Math.max(start0, v - 1);
        z.frameRange = { mode: "custom", startFrame: start0, endFrame: end0 };
      },
      "Change Crop Zone Frame Range"
    );
    this.endFrameInput = ef.input;
    this.frameRangeRowEl.append(sf.el, ef.el);

    this.animHintEl = document.createElement("div");
    this.animHintEl.className = "pryma-crop-zones-hint";

    this.animSectionEl = createBlock(
      "Animation Range",
      animModeRow,
      this.frameRangeRowEl,
      this.animHintEl
    );
    wrap.appendChild(this.animSectionEl);

    return wrap;
  }

  private makeNumberField(
    labelText: string,
    min: number,
    max: number,
    onMutate: (zone: ExportCropZone, node: DocumentNode, val: number) => void,
    actionLabel: string
  ): { el: HTMLElement; input: HTMLInputElement } {
    const el = document.createElement("label");
    el.className = "pryma-option-group pryma-crop-zones-field";
    const span = document.createElement("span");
    span.className = "pryma-crop-zones-field-label";
    span.textContent = labelText;

    const input = document.createElement("input");
    input.type = "number";
    input.className = "pryma-option-input pryma-crop-zones-num";
    input.min = String(min);
    input.max = String(max);
    input.step = "1";

    const parseClamped = (): number | null => {
      const raw = input.value.trim();
      if (raw === "" || raw === "-") return null;
      const parsed = Math.round(Number(raw));
      if (!Number.isFinite(parsed)) return null;
      return Math.max(min, Math.min(max, parsed));
    };

    input.addEventListener("input", () => {
      if (
        this.isSyncingInputs ||
        !this.selectedNodeId ||
        !this.hub.doc.hasActiveDocument()
      ) {
        return;
      }
      const val = parseClamped();
      if (val === null) return;
      const node = this.hub.doc.findNode(this.selectedNodeId);
      if (!node || !node.cropZone) return;
      const docId = this.hub.doc.getState().id;
      if (
        !this.pendingInputSession ||
        this.pendingInputSession.input !== input ||
        this.pendingInputSession.nodeId !== node.id ||
        this.pendingInputSession.docId !== docId
      ) {
        this.commitPendingInputSession();
        this.pendingInputSession = {
          docId,
          nodeId: node.id,
          input,
          before: cloneExportCropZone(node.cropZone),
          label: actionLabel,
        };
      }
      const next = cloneExportCropZone(this.pendingInputSession.before);
      onMutate(next, node, val);
      this.hub.doc.updateNodeProps(node.id, { cropZone: next });
    });

    const finalize = () => {
      if (this.isSyncingInputs) return;
      if (this.pendingInputSession && this.pendingInputSession.input === input) {
        this.commitPendingInputSession();
        this.render();
        return;
      }
      const val = parseClamped();
      if (val === null) {
        this.render();
        return;
      }
      this.patchSelectedZone((z, node) => onMutate(z, node, val), actionLabel);
    };

    input.addEventListener("change", finalize);
    input.addEventListener("blur", () => {
      if (this.pendingInputSession && this.pendingInputSession.input === input) {
        this.commitPendingInputSession();
      }
      this.render();
    });
    input.addEventListener("keydown", (e) => {
      if (e.key === "Enter") {
        e.preventDefault();
        e.stopPropagation();
        input.blur();
      } else if (e.key === "Escape") {
        if (this.pendingInputSession && this.pendingInputSession.input === input) {
          e.preventDefault();
          e.stopPropagation();
          this.revertPendingInputSession();
          input.blur();
        }
      }
    });

    attachLabelScrub(span, input, {
      pixelsPerStep: 4,
      shiftMultiplier: 5,
      dispatchChangeLive: false,
    });

    el.append(span, input);
    return { el, input };
  }

  private commitPendingInputSession(): void {
    const session = this.pendingInputSession;
    if (!session) return;
    this.pendingInputSession = null;

    if (!this.hub.doc.hasActiveDocument()) return;
    if (this.hub.doc.getState().id !== session.docId) return;
    const node = this.hub.doc.findNode(session.nodeId);
    if (!node || !node.cropZone) return;
    if (JSON.stringify(session.before) === JSON.stringify(node.cropZone)) {
      return;
    }
    this.commitZoneChange(
      session.nodeId,
      session.before,
      node.cropZone,
      session.label
    );
  }

  private revertPendingInputSession(): void {
    const session = this.pendingInputSession;
    if (!session) return;
    this.pendingInputSession = null;

    if (!this.hub.doc.hasActiveDocument()) return;
    if (this.hub.doc.getState().id !== session.docId) return;
    this.hub.doc.updateNodeProps(session.nodeId, { cropZone: session.before });
    this.render();
  }

  private bindEvents(): void {
    const rerender = () => this.render();
    this.unsubscribers.push(
      this.hub.events.on("viewport:transform", (tx) => {
        this.viewportTransform = tx;
      }),
      this.hub.events.on("tool:changed", ({ toolId }) => {
        this.activeTool = toolId;
        if (this.dragState && (toolId === "hand" || toolId === "zoom")) {
          this.finishDrag(false);
        }
      }),
      this.hub.events.on("crop-zones:focus", ({ nodeId }) => {
        this.hub.ui.openRightPanel("crop-zones");
        this.setSelectedNodeId(nodeId);
        this.render();
      }),
      this.hub.events.on("document:created", () => {
        this.pendingInputSession = null;
        this.stopEdit();
        this.setSelectedNodeId(null);
        this.render();
      }),
      this.hub.events.on("tabs:changed", () => {
        this.pendingInputSession = null;
        this.stopEdit();
        this.setSelectedNodeId(null);
        this.render();
      }),
      this.hub.events.on("document:dirty", rerender),
      this.hub.events.on("layer:added", rerender),
      this.hub.events.on("layer:removed", rerender),
      this.hub.events.on("layer:updated", rerender),
      this.hub.events.on("layer:selected", rerender),
      this.hub.events.on("layers:selection-changed", rerender),
      this.hub.events.on("timeline:changed", rerender),
      this.hub.events.on("timeline:frame-changed", rerender),
      this.hub.events.on("history:changed", rerender),
      this.hub.events.on("settings:color-scheme-changed", rerender),
      this.hub.events.on("settings:handedness-changed", () => {
        requestAnimationFrame(() => this.positionZonesWindow());
      })
    );

    const isViewportCanvasTarget = (target: EventTarget | null): boolean =>
      target instanceof HTMLCanvasElement &&
      target.parentElement === this.hub.ui.viewport &&
      !target.classList.contains("pryma-ruler");

    const onViewportDown = (e: PointerEvent) => {
      if (!this.editingNodeId) return;
      if (!isViewportCanvasTarget(e.target)) return;
      if (e.button !== 0) return;
      // Preserve edit mode and let viewport handle pan/zoom even over the zone.
      if (this.isPanOrZoomActive()) return;
      if (!this.hub.doc.hasActiveDocument()) return;

      const node = this.hub.doc.findNode(this.editingNodeId);
      if (!node || !node.cropZone) {
        this.stopEdit();
        return;
      }

      const target = this.hitTestEditTarget(node, node.cropZone, e.clientX, e.clientY);
      if (!target) {
        this.stopEdit();
        return;
      }

      e.preventDefault();
      e.stopPropagation();

      const state = this.hub.doc.getState();
      const origResolved = resolveExportCropZoneRect(state, node, node.cropZone);
      this.dragState = {
        nodeId: node.id,
        target,
        startClientX: e.clientX,
        startClientY: e.clientY,
        origZone: cloneExportCropZone(node.cropZone),
        origResolved,
        lastDx: 0,
        lastDy: 0,
        lockedAxis: null,
      };
      this.setHoverCursor(this.cursorForEditTarget(target, true));
    };

    const onWindowMove = (e: PointerEvent) => {
      if (!this.editingNodeId || !this.hub.doc.hasActiveDocument()) return;
      const node = this.hub.doc.findNode(this.editingNodeId);
      if (!node || !node.cropZone) {
        this.stopEdit();
        return;
      }

      if (this.isPanOrZoomActive()) {
        if (this.dragState) {
          this.finishDrag(false);
        }
        return;
      }

      if (this.dragState) {
        const zoom = Math.max(0.01, this.viewportTransform.zoom);
        let dx = Math.round((e.clientX - this.dragState.startClientX) / zoom);
        let dy = Math.round((e.clientY - this.dragState.startClientY) / zoom);
        const isMoveTarget =
          this.dragState.target === "anchor" || this.dragState.target === "zone";

        if (!isMoveTarget) {
          if (dx === this.dragState.lastDx && dy === this.dragState.lastDy) return;
          this.dragState.lastDx = dx;
          this.dragState.lastDy = dy;
          const next = this.applyFixedResizeDrag(
            this.dragState.origZone,
            this.dragState.origResolved,
            this.dragState.target as CropHandleId,
            dx,
            dy
          );
          this.hub.doc.updateNodeProps(this.dragState.nodeId, { cropZone: next });
          return;
        }

        if (!e.shiftKey) {
          if (this.dragState.lockedAxis !== null) {
            this.dragState.lockedAxis = null;
            this.setHoverCursor(
              this.cursorForEditTarget(this.dragState.target, true)
            );
          }
        } else if (e.metaKey || e.ctrlKey) {
          if (
            this.dragState.lockedAxis !== "nwse" &&
            this.dragState.lockedAxis !== "nesw"
          ) {
            if (dx === 0 || dy === 0) return;
            this.dragState.lockedAxis =
              Math.abs(dx + dy) >= Math.abs(dx - dy) ? "nwse" : "nesw";
            this.setHoverCursor(this.cursorForAxisLock(this.dragState.lockedAxis));
          }
          if (this.dragState.lockedAxis === "nwse") {
            const t = Math.round((dx + dy) / 2);
            dx = t;
            dy = t;
          } else {
            const t = Math.round((dx - dy) / 2);
            dx = t;
            dy = -t;
          }
        } else {
          if (
            this.dragState.lockedAxis !== "h" &&
            this.dragState.lockedAxis !== "v"
          ) {
            if (dx === 0 && dy === 0) return;
            this.dragState.lockedAxis =
              Math.abs(dx) >= Math.abs(dy) ? "h" : "v";
            this.setHoverCursor(this.cursorForAxisLock(this.dragState.lockedAxis));
          }
          if (this.dragState.lockedAxis === "h") {
            dy = 0;
          } else {
            dx = 0;
          }
        }

        if (dx === this.dragState.lastDx && dy === this.dragState.lastDy) return;
        this.dragState.lastDx = dx;
        this.dragState.lastDy = dy;

        const next = cloneExportCropZone(this.dragState.origZone);
        if (this.dragState.target === "anchor") {
          next.anchorX = this.dragState.origZone.anchorX + dx;
          next.anchorY = this.dragState.origZone.anchorY + dy;
        } else {
          next.anchorX = this.dragState.origZone.anchorX + dx;
          next.anchorY = this.dragState.origZone.anchorY + dy;
          next.x = this.dragState.origZone.x + dx;
          next.y = this.dragState.origZone.y + dy;
        }
        this.hub.doc.updateNodeProps(this.dragState.nodeId, { cropZone: next });
        return;
      }

      if (isViewportCanvasTarget(e.target)) {
        const hit = this.hitTestEditTarget(node, node.cropZone, e.clientX, e.clientY);
        this.setHoverCursor(hit ? this.cursorForEditTarget(hit, false) : null);
      } else {
        this.setHoverCursor(null);
      }
    };

    const onWindowUp = () => {
      this.finishDrag(true);
    };

    const onKeyDown = (e: KeyboardEvent) => {
      const isInput = isInputFocused(e.target);

      if (!isInput && !e.ctrlKey && !e.metaKey && !e.altKey) {
        if (e.code === "Space") {
          this.isSpaceDown = true;
          if (this.dragState) {
            this.finishDrag(false);
          }
          return;
        }
        if (this.isZoomKeyCode(e.code)) {
          this.zoomHeldCode = e.code;
          if (this.dragState) {
            this.finishDrag(false);
          }
          return;
        }
      }

      if (!this.editingNodeId) return;

      if ((e.key === "Escape" || e.key === "Enter") && !isInput) {
        e.preventDefault();
        e.stopPropagation();
        this.stopEdit();
        return;
      }

      if (
        !isInput &&
        !e.ctrlKey &&
        !e.metaKey &&
        !e.altKey &&
        (e.code === "ArrowLeft" ||
          e.code === "ArrowRight" ||
          e.code === "ArrowUp" ||
          e.code === "ArrowDown")
      ) {
        e.preventDefault();
        e.stopPropagation();
        if (!this.hub.doc.hasActiveDocument()) return;
        const node = this.hub.doc.findNode(this.editingNodeId);
        if (!node || !node.cropZone) {
          this.stopEdit();
          return;
        }
        const step = e.shiftKey ? 10 : 1;
        const dx =
          e.code === "ArrowLeft" ? -step : e.code === "ArrowRight" ? step : 0;
        const dy =
          e.code === "ArrowUp" ? -step : e.code === "ArrowDown" ? step : 0;
        const next = cloneExportCropZone(node.cropZone);
        next.anchorX += dx;
        next.anchorY += dy;
        next.x += dx;
        next.y += dy;
        this.commitZoneChange(
          node.id,
          node.cropZone,
          next,
          "Move Crop Zone"
        );
      }
    };

    const onKeyUp = (e: KeyboardEvent) => {
      if (e.code === "Space") {
        this.isSpaceDown = false;
      } else if (this.zoomHeldCode !== null && e.code === this.zoomHeldCode) {
        this.zoomHeldCode = null;
      }
    };

    const onWindowBlur = () => {
      this.isSpaceDown = false;
      this.zoomHeldCode = null;
    };

    this.hub.ui.viewport.addEventListener("pointerdown", onViewportDown, true);
    window.addEventListener("pointermove", onWindowMove);
    window.addEventListener("pointerup", onWindowUp);
    window.addEventListener("keydown", onKeyDown, true);
    window.addEventListener("keyup", onKeyUp, true);
    window.addEventListener("blur", onWindowBlur);

    this.unsubscribers.push(() => {
      this.isSpaceDown = false;
      this.zoomHeldCode = null;
      this.hub.ui.viewport.removeEventListener("pointerdown", onViewportDown, true);
      window.removeEventListener("pointermove", onWindowMove);
      window.removeEventListener("pointerup", onWindowUp);
      window.removeEventListener("keydown", onKeyDown, true);
      window.removeEventListener("keyup", onKeyUp, true);
      window.removeEventListener("blur", onWindowBlur);
    });
  }

  private isZoomKeyCode(code: string): boolean {
    return this.hub.hotkeys.getToolForBareCode(code) === "tool.zoom";
  }

  private isPanOrZoomActive(): boolean {
    return (
      this.isSpaceDown ||
      this.zoomHeldCode !== null ||
      this.activeTool === "hand" ||
      this.activeTool === "zoom"
    );
  }

  private cursorForAxisLock(axis: Exclude<AxisLock, null>): string {
    switch (axis) {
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

  private cursorForEditTarget(target: CropZoneDragTarget, active: boolean): string {
    if (target === "anchor") return active ? CURSOR_GRABBING : CURSOR_GRAB;
    if (target === "zone") return CURSOR_MOVE;
    if (target === "nw" || target === "se") return CURSOR_NWSE_RESIZE;
    if (target === "ne" || target === "sw") return CURSOR_NESW_RESIZE;
    if (target === "n" || target === "s") return CURSOR_NS_RESIZE;
    return CURSOR_EW_RESIZE;
  }

  private applyFixedResizeDrag(
    origZone: ExportCropZone,
    origResolved: Rect,
    handle: CropHandleId,
    dx: number,
    dy: number
  ): ExportCropZone {
    const next = cloneExportCropZone(origZone);
    const snap4 = origZone.sizeSnap !== "exact";
    const snapDim = (raw: number) =>
      snap4
        ? Math.max(4, Math.round(Math.max(1, raw) / 4) * 4)
        : Math.max(1, raw);

    let x = origResolved.x;
    let y = origResolved.y;
    let w = origResolved.w;
    let h = origResolved.h;
    const origRight = origResolved.x + origResolved.w;
    const origBottom = origResolved.y + origResolved.h;

    if (handle.includes("w")) {
      w = snapDim(origResolved.w - dx);
      x = origRight - w;
    } else if (handle.includes("e")) {
      w = snapDim(origResolved.w + dx);
    }

    if (handle.includes("n")) {
      h = snapDim(origResolved.h - dy);
      y = origBottom - h;
    } else if (handle.includes("s")) {
      h = snapDim(origResolved.h + dy);
    }

    next.x = x;
    next.y = y;
    next.width = w;
    next.height = h;
    const a = syncAnchorFromRect({ x, y, w, h }, next.anchor);
    next.anchorX = a.anchorX;
    next.anchorY = a.anchorY;
    return next;
  }

  private finishDrag(restoreCursor: boolean): void {
    if (!this.dragState) return;
    const { nodeId, target, origZone, origResolved, lastDx, lastDy } =
      this.dragState;
    this.dragState = null;

    if (lastDx !== 0 || lastDy !== 0) {
      if (target === "anchor" || target === "zone") {
        const finalZone = cloneExportCropZone(origZone);
        if (target === "anchor") {
          finalZone.anchorX = origZone.anchorX + lastDx;
          finalZone.anchorY = origZone.anchorY + lastDy;
        } else {
          finalZone.anchorX = origZone.anchorX + lastDx;
          finalZone.anchorY = origZone.anchorY + lastDy;
          finalZone.x = origZone.x + lastDx;
          finalZone.y = origZone.y + lastDy;
        }
        this.commitZoneChange(
          nodeId,
          origZone,
          finalZone,
          target === "anchor" ? "Move Crop Zone Anchor" : "Move Crop Zone"
        );
      } else {
        const finalZone = this.applyFixedResizeDrag(
          origZone,
          origResolved,
          target,
          lastDx,
          lastDy
        );
        if (JSON.stringify(origZone) !== JSON.stringify(finalZone)) {
          this.commitZoneChange(nodeId, origZone, finalZone, "Resize Crop Zone");
        }
      }
    }

    if (restoreCursor && this.editingNodeId) {
      this.setHoverCursor(this.cursorForEditTarget(target, false));
    }
  }

  private setSelectedNodeId(nodeId: string | null): void {
    if (this.selectedNodeId === nodeId) return;
    this.commitPendingInputSession();
    this.selectedNodeId = nodeId;
    this.hub.events.emit("crop-zones:selected", { nodeId });
  }

  private startEdit(nodeId: string): void {
    const node = this.hub.doc.findNode(nodeId);
    if (!node || !node.cropZone) return;
    this.setSelectedNodeId(nodeId);
    this.editingNodeId = nodeId;
    this.hoverCursor = null;
    this.hub.events.emit("crop-zones:edit-mode", {
      nodeId: this.editingNodeId,
      cursor: null,
    });
    this.render();
  }

  private stopEdit(): void {
    if (!this.editingNodeId && !this.dragState && !this.hoverCursor) return;
    this.editingNodeId = null;
    this.dragState = null;
    this.hoverCursor = null;
    this.hub.events.emit("crop-zones:edit-mode", {
      nodeId: null,
      cursor: null,
    });
    this.render();
  }

  private setHoverCursor(cursor: string | null): void {
    if (this.hoverCursor === cursor) return;
    this.hoverCursor = cursor;
    this.hub.events.emit("crop-zones:edit-mode", {
      nodeId: this.editingNodeId,
      cursor,
    });
  }

  private docToClient(docX: number, docY: number): { x: number; y: number } {
    const rect = this.hub.ui.viewport.getBoundingClientRect();
    return {
      x:
        rect.left +
        this.viewportTransform.panX +
        docX * this.viewportTransform.zoom,
      y:
        rect.top +
        this.viewportTransform.panY +
        docY * this.viewportTransform.zoom,
    };
  }

  private hitTestEditTarget(
    node: DocumentNode,
    zone: ExportCropZone,
    clientX: number,
    clientY: number
  ): CropZoneDragTarget | null {
    // Only allow moving the anchor independently in Auto mode.
    // In Fixed mode the anchor stays locked to its 3x3 preset on the zone.
    if (zone.mode === "auto") {
      const anchorScreen = this.docToClient(zone.anchorX, zone.anchorY);
      if (
        Math.hypot(clientX - anchorScreen.x, clientY - anchorScreen.y) <=
        ANCHOR_HIT_RADIUS_PX
      ) {
        return "anchor";
      }
    }

    const state = this.hub.doc.getState();
    const resolved = resolveExportCropZoneRect(state, node, zone);
    const tl = this.docToClient(resolved.x, resolved.y);
    const br = this.docToClient(resolved.x + resolved.w, resolved.y + resolved.h);
    const left = tl.x;
    const top = tl.y;
    const right = br.x;
    const bottom = br.y;

    if (
      clientX < left - ZONE_HIT_MARGIN_PX ||
      clientX > right + ZONE_HIT_MARGIN_PX ||
      clientY < top - ZONE_HIT_MARGIN_PX ||
      clientY > bottom + ZONE_HIT_MARGIN_PX
    ) {
      return null;
    }

    if (zone.mode === "fixed") {
      const innerX = Math.min(ZONE_HIT_MARGIN_PX, Math.max(2, (right - left) * 0.25));
      const innerY = Math.min(ZONE_HIT_MARGIN_PX, Math.max(2, (bottom - top) * 0.25));

      let nearLeft = clientX <= left + innerX;
      let nearRight = clientX >= right - innerX;
      if (nearLeft && nearRight) {
        if (Math.abs(clientX - left) <= Math.abs(clientX - right)) {
          nearRight = false;
        } else {
          nearLeft = false;
        }
      }

      let nearTop = clientY <= top + innerY;
      let nearBottom = clientY >= bottom - innerY;
      if (nearTop && nearBottom) {
        if (Math.abs(clientY - top) <= Math.abs(clientY - bottom)) {
          nearBottom = false;
        } else {
          nearTop = false;
        }
      }

      if (nearTop && nearLeft) return "nw";
      if (nearTop && nearRight) return "ne";
      if (nearBottom && nearLeft) return "sw";
      if (nearBottom && nearRight) return "se";
      if (nearTop) return "n";
      if (nearBottom) return "s";
      if (nearLeft) return "w";
      if (nearRight) return "e";
    }

    return "zone";
  }

  private commitZoneChange(
    nodeId: string,
    before: ExportCropZone | undefined,
    after: ExportCropZone | undefined,
    label: string
  ): void {
    const beforeCopy = before ? cloneExportCropZone(before) : undefined;
    const afterCopy = after ? cloneExportCropZone(after) : undefined;
    const cmd: Command = {
      id: crypto.randomUUID(),
      label,
      execute: () => {
        this.hub.doc.updateNodeProps(nodeId, { cropZone: afterCopy });
      },
      undo: () => {
        this.hub.doc.updateNodeProps(nodeId, { cropZone: beforeCopy });
      },
    };
    this.hub.history.execute(cmd);
  }

  private addZoneForActiveNode(): void {
    if (!this.hub.doc.hasActiveDocument()) return;
    const state = this.hub.doc.getState();
    const activeId = state.activeNodeId;
    if (!activeId) return;
    const node = this.hub.doc.findNode(activeId);
    if (!node || node.cropZone) return;

    const zone = createDefaultExportCropZone(state, node);
    this.commitZoneChange(node.id, undefined, zone, "Add Export Crop Zone");
    this.setSelectedNodeId(node.id);
    this.render();
  }

  private removeZone(nodeId: string): void {
    const node = this.hub.doc.findNode(nodeId);
    if (!node || !node.cropZone) return;
    if (this.editingNodeId === nodeId) {
      this.stopEdit();
    }
    this.commitZoneChange(
      nodeId,
      node.cropZone,
      undefined,
      "Remove Export Crop Zone"
    );
    if (this.selectedNodeId === nodeId) {
      this.setSelectedNodeId(null);
    }
    this.render();
  }

  private copySelectedZone(): void {
    if (!this.hub.doc.hasActiveDocument() || !this.selectedNodeId) return;
    const state = this.hub.doc.getState();
    const node = this.hub.doc.findNode(this.selectedNodeId);
    if (!node || !node.cropZone) return;

    this.copiedZone = {
      zone: cloneExportCropZone(node.cropZone),
      sourceDepth: getNodeFolderDepth(state, node),
      sourceName: node.name,
    };

    if (this.copyFeedbackTimer !== null) {
      window.clearTimeout(this.copyFeedbackTimer);
    }
    this.copyZoneBtn.classList.add("is-active");
    this.copyFeedbackTimer = window.setTimeout(() => {
      this.copyFeedbackTimer = null;
      this.copyZoneBtn.classList.remove("is-active");
    }, 650);

    this.render();
  }

  private pasteToSelectedZone(): void {
    if (!this.hub.doc.hasActiveDocument() || !this.selectedNodeId || !this.copiedZone) {
      return;
    }
    const state = this.hub.doc.getState();
    const node = this.hub.doc.findNode(this.selectedNodeId);
    if (!node || !node.cropZone) return;

    const adapted = adaptExportCropZoneForTarget(
      state,
      this.copiedZone.zone,
      node,
      this.copiedZone.sourceDepth
    );
    this.commitZoneChange(
      node.id,
      node.cropZone,
      adapted,
      "Paste Export Crop Zone"
    );
  }

  private toggleZoneVisibility(nodeId: string): void {
    this.stopEdit();
    const node = this.hub.doc.findNode(nodeId);
    if (!node || !node.cropZone) return;
    const next = cloneExportCropZone(node.cropZone);
    next.showOnCanvas = !next.showOnCanvas;
    this.commitZoneChange(
      nodeId,
      node.cropZone,
      next,
      next.showOnCanvas ? "Show Crop Zone on Canvas" : "Hide Crop Zone on Canvas"
    );
  }

  private toggleAllVisibility(): void {
    this.stopEdit();
    if (!this.hub.doc.hasActiveDocument()) return;
    const state = this.hub.doc.getState();
    const nodes = collectNodesWithCropZones(state.nodes);
    if (nodes.length === 0) return;

    const anyVisible = nodes.some((n) => n.cropZone?.showOnCanvas);
    const targetVisible = !anyVisible;
    const snapshots = nodes.map((n) => ({
      nodeId: n.id,
      before: n.cropZone ? cloneExportCropZone(n.cropZone) : undefined,
      after: n.cropZone
        ? { ...cloneExportCropZone(n.cropZone), showOnCanvas: targetVisible }
        : undefined,
    }));

    const cmd: Command = {
      id: crypto.randomUUID(),
      label: targetVisible
        ? "Show All Crop Zones on Canvas"
        : "Hide All Crop Zones on Canvas",
      execute: () => {
        for (const s of snapshots) {
          this.hub.doc.updateNodeProps(s.nodeId, { cropZone: s.after });
        }
      },
      undo: () => {
        for (const s of snapshots) {
          this.hub.doc.updateNodeProps(s.nodeId, { cropZone: s.before });
        }
      },
    };
    this.hub.history.execute(cmd);
  }

  private patchSelectedZone(
    mutator: (zone: ExportCropZone, node: DocumentNode) => void,
    label: string
  ): void {
    if (!this.selectedNodeId) return;
    const node = this.hub.doc.findNode(this.selectedNodeId);
    if (!node || !node.cropZone) return;
    const next = cloneExportCropZone(node.cropZone);
    mutator(next, node);
    this.commitZoneChange(node.id, node.cropZone, next, label);
  }

  private updateSelectedZoneMode(mode: "auto" | "fixed"): void {
    if (!this.selectedNodeId) return;
    const state = this.hub.doc.getState();
    const node = this.hub.doc.findNode(this.selectedNodeId);
    if (!node || !node.cropZone || node.cropZone.mode === mode) return;

    const next = cloneExportCropZone(node.cropZone);
    if (mode === "fixed") {
      // Snapshot the resolved auto rect so switching to fixed preserves exact bounds.
      const resolved = resolveExportCropZoneRect(state, node, node.cropZone);
      next.x = resolved.x;
      next.y = resolved.y;
      next.width = resolved.w;
      next.height = resolved.h;
      const a = syncAnchorFromRect(resolved, next.anchor);
      next.anchorX = a.anchorX;
      next.anchorY = a.anchorY;
    }
    next.mode = mode;
    if (mode === "auto") {
      this.syncSymmetricPadding(next);
    }
    this.commitZoneChange(
      node.id,
      node.cropZone,
      next,
      mode === "auto" ? "Set Crop Zone Auto Mode" : "Set Crop Zone Fixed Mode"
    );
  }

  private updateSelectedSizeSnap(sizeSnap: ExportCropSizeSnap): void {
    if (!this.selectedNodeId) return;
    const node = this.hub.doc.findNode(this.selectedNodeId);
    if (!node || !node.cropZone || node.cropZone.sizeSnap === sizeSnap) return;

    const next = cloneExportCropZone(node.cropZone);
    next.sizeSnap = sizeSnap;
    this.commitZoneChange(
      node.id,
      node.cropZone,
      next,
      sizeSnap === "multiple-of-4"
        ? "Snap Crop Zone to Multiple of 4"
        : "Set Crop Zone Exact Size"
    );
  }

  private updateSelectedAnchor(anchor: Anchor3x3): void {
    if (!this.selectedNodeId) return;
    const state = this.hub.doc.getState();
    const node = this.hub.doc.findNode(this.selectedNodeId);
    if (!node || !node.cropZone) return;
    const resolved = resolveExportCropZoneRect(state, node, node.cropZone);
    const next = cloneExportCropZone(node.cropZone);
    next.anchor = anchor;
    const a = syncAnchorFromRect(resolved, anchor);
    next.anchorX = a.anchorX;
    next.anchorY = a.anchorY;
    if (next.mode === "fixed") {
      const { rx, ry } = getAnchorRatios(anchor);
      next.x = Math.round(next.anchorX - next.width * rx);
      next.y = Math.round(next.anchorY - next.height * ry);
    } else {
      this.syncSymmetricPadding(next);
    }
    this.commitZoneChange(
      node.id,
      node.cropZone,
      next,
      "Change Crop Zone Anchor"
    );
  }

  private centerSelectedAnchor(): void {
    if (!this.selectedNodeId) return;
    const state = this.hub.doc.getState();
    const node = this.hub.doc.findNode(this.selectedNodeId);
    if (!node || !node.cropZone) return;

    const bounds = computeNodeAutoContentBounds(
      state,
      node,
      node.cropZone.frameRange
    ) ?? {
      x: 0,
      y: 0,
      w: Math.max(1, state.width),
      h: Math.max(1, state.height),
    };

    const next = cloneExportCropZone(node.cropZone);
    next.anchor = "center";
    next.anchorX = Math.round(bounds.x + bounds.w * 0.5);
    next.anchorY = Math.round(bounds.y + bounds.h * 0.5);
    if (next.mode === "fixed") {
      next.x = Math.round(next.anchorX - next.width * 0.5);
      next.y = Math.round(next.anchorY - next.height * 0.5);
    } else {
      this.syncSymmetricPadding(next);
    }

    this.commitZoneChange(
      node.id,
      node.cropZone,
      next,
      "Center Crop Zone Anchor"
    );
  }

  private getManualPadLink(nodeId: string): { v: boolean; h: boolean } {
    let entry = this.manualPadLinks.get(nodeId);
    if (!entry) {
      entry = { v: false, h: false };
      this.manualPadLinks.set(nodeId, entry);
    }
    return entry;
  }

  private isAxisLinked(
    nodeId: string,
    zone: ExportCropZone,
    axis: "v" | "h"
  ): boolean {
    const { rx, ry } = getAnchorRatios(zone.anchor);
    const autoLinked =
      zone.mode === "auto" && (axis === "v" ? ry === 0.5 : rx === 0.5);
    if (autoLinked) return true;
    const manual = this.manualPadLinks.get(nodeId);
    return axis === "v" ? Boolean(manual?.v) : Boolean(manual?.h);
  }

  private applyPaddingWithAnchorSync(
    z: ExportCropZone,
    updates: Partial<ExportCropZone["padding"]>
  ): void {
    const prev = { ...z.padding };
    Object.assign(z.padding, updates);
    if (z.mode === "auto") {
      const { rx, ry } = getAnchorRatios(z.anchor);
      if (rx === 0) z.anchorX -= z.padding.left - prev.left;
      else if (rx === 1) z.anchorX += z.padding.right - prev.right;
      if (ry === 0) z.anchorY -= z.padding.top - prev.top;
      else if (ry === 1) z.anchorY += z.padding.bottom - prev.bottom;
    }
  }

  private toggleManualPadLink(axis: "v" | "h"): void {
    if (!this.selectedNodeId) return;
    const node = this.hub.doc.findNode(this.selectedNodeId);
    if (!node || !node.cropZone) return;
    const { rx, ry } = getAnchorRatios(node.cropZone.anchor);
    const autoLinked =
      node.cropZone.mode === "auto" && (axis === "v" ? ry === 0.5 : rx === 0.5);
    if (autoLinked) return;

    const entry = this.getManualPadLink(node.id);
    const nextState = axis === "v" ? !entry.v : !entry.h;
    if (axis === "v") entry.v = nextState;
    else entry.h = nextState;

    if (nextState) {
      this.patchSelectedZone((z) => {
        if (axis === "v") {
          const val = Math.max(z.padding.top, z.padding.bottom);
          this.applyPaddingWithAnchorSync(z, { top: val, bottom: val });
        } else {
          const val = Math.max(z.padding.left, z.padding.right);
          this.applyPaddingWithAnchorSync(z, { left: val, right: val });
        }
      }, "Link Crop Zone Padding");
    } else {
      this.render();
    }
  }

  private syncSymmetricPadding(zone: ExportCropZone): void {
    if (zone.mode !== "auto") return;
    const { rx, ry } = getAnchorRatios(zone.anchor);
    if (rx === 0.5) {
      const h = Math.max(zone.padding.left, zone.padding.right);
      zone.padding.left = h;
      zone.padding.right = h;
    }
    if (ry === 0.5) {
      const v = Math.max(zone.padding.top, zone.padding.bottom);
      zone.padding.top = v;
      zone.padding.bottom = v;
    }
  }

  private updateSelectedFrameRangeMode(mode: "auto" | "custom"): void {
    if (!this.selectedNodeId) return;
    const state = this.hub.doc.getState();
    const node = this.hub.doc.findNode(this.selectedNodeId);
    if (!node || !node.cropZone) return;

    const next = cloneExportCropZone(node.cropZone);
    if (mode === "custom") {
      const autoBounds = getNodeAnimationFrameBounds(state, node) ?? {
        startFrame: 0,
        endFrame: Math.max(0, (state.timeline?.totalFrames ?? 1) - 1),
      };
      next.frameRange = {
        mode: "custom",
        startFrame: next.frameRange?.startFrame ?? autoBounds.startFrame,
        endFrame: next.frameRange?.endFrame ?? autoBounds.endFrame,
      };
    } else {
      next.frameRange = { mode: "auto" };
    }
    this.commitZoneChange(
      node.id,
      node.cropZone,
      next,
      "Change Crop Zone Frame Range"
    );
  }

  private positionZonesWindow(): void {
    if (this.zonesWinEl.hidden) return;
    const host =
      this.panelEl.closest<HTMLElement>(".pryma-right-flyout") ?? this.panelEl;
    const rect = host.getBoundingClientRect();
    if (rect.width === 0 || rect.height === 0) {
      this.zonesWinEl.hidden = true;
      return;
    }
    const winW = this.zonesWinEl.offsetWidth || 224;
    const gap = 8;
    const left =
      this.hub.handedness === "left"
        ? Math.min(window.innerWidth - winW - 8, Math.round(rect.right + gap))
        : Math.max(8, Math.round(rect.left - winW - gap));
    const top = Math.max(8, Math.round(rect.top));
    const maxH = Math.max(120, Math.round(window.innerHeight - top - 12));
    this.zonesWinEl.style.left = `${left}px`;
    this.zonesWinEl.style.top = `${top}px`;
    this.zonesWinEl.style.maxHeight = `${maxH}px`;
  }

  private render(): void {
    if (!this.panelEl.isConnected) {
      this.zonesWinEl.hidden = true;
      return;
    }
    if (!this.hub.doc.hasActiveDocument()) {
      this.addBtn.disabled = true;
      this.toggleAllBtn.disabled = true;
      this.copyZoneBtn.disabled = true;
      this.pasteZoneBtn.disabled = true;
      this.listEl.innerHTML = "";
      this.zonesWinEl.hidden = true;
      this.emptyHintEl.style.display = "block";
      this.inspectorEl.style.display = "none";
      return;
    }

    const state = this.hub.doc.getState();
    const nodes = collectNodesWithCropZones(state.nodes);
    const activeNode = state.activeNodeId
      ? this.hub.doc.findNode(state.activeNodeId)
      : null;

    this.addBtn.disabled = !activeNode || Boolean(activeNode.cropZone);
    this.addBtn.title = !activeNode
      ? "Select a layer or folder first"
      : activeNode.cropZone
        ? "Selected node already has a crop zone"
        : `Add crop zone for "${activeNode.name}"`;

    this.toggleAllBtn.disabled = nodes.length === 0;
    const anyVisible = nodes.some((n) => n.cropZone?.showOnCanvas);
    setIcon(this.toggleAllBtn, anyVisible ? "eyeOpen" : "eyeClosed");
    this.toggleAllBtn.classList.toggle("is-active", anyVisible);

    // Keep selection valid
    if (
      this.selectedNodeId &&
      !nodes.some((n) => n.id === this.selectedNodeId)
    ) {
      this.setSelectedNodeId(nodes[0]?.id ?? null);
    } else if (!this.selectedNodeId && nodes.length > 0) {
      this.setSelectedNodeId(nodes[0].id);
    }

    this.listEl.innerHTML = "";
    if (nodes.length === 0) {
      const empty = document.createElement("div");
      empty.className = "pryma-crop-zones-empty";
      empty.append("No crop zones yet.", document.createElement("br"), "Select a layer or folder and click +.");
      this.listEl.appendChild(empty);
      this.copyZoneBtn.disabled = true;
      this.pasteZoneBtn.disabled = true;
      this.pasteZoneBtn.title = this.copiedZone
        ? "Select a crop zone to replace"
        : "Copy a crop zone first";
      this.emptyHintEl.style.display = "block";
      this.inspectorEl.style.display = "none";
      if (this.isPanelVisible) {
        this.zonesWinEl.hidden = false;
        this.positionZonesWindow();
      } else {
        this.zonesWinEl.hidden = true;
      }
      return;
    }

    for (const node of nodes) {
      const zone = node.cropZone!;
      const isSelected = node.id === this.selectedNodeId;
      const isEditing = node.id === this.editingNodeId;
      const color = resolveUiColor(node.color ?? DEFAULT_ZONE_COLOR);

      const row = document.createElement("div");
      row.className = "pryma-crop-zone-row";
      row.classList.toggle("is-selected", isSelected);
      row.classList.toggle("is-editing", isEditing);
      row.classList.toggle("is-hidden", !zone.showOnCanvas);
      row.addEventListener("click", () => {
        this.setSelectedNodeId(node.id);
        this.render();
      });

      const dot = document.createElement("span");
      dot.className = "pryma-crop-zone-dot";
      dot.style.backgroundColor = color;

      const name = document.createElement("span");
      name.className = "pryma-crop-zone-name";
      name.textContent = node.name;
      name.title = `${node.name} (${node.kind})`;

      const eyeBtn = document.createElement("button");
      eyeBtn.type = "button";
      eyeBtn.className = "pryma-icon-btn pryma-crop-zone-row-btn";
      eyeBtn.title = zone.showOnCanvas
        ? "Hide crop zone overlay on canvas"
        : "Show crop zone overlay on canvas";
      setIcon(eyeBtn, zone.showOnCanvas ? "eyeOpen" : "eyeClosed");
      eyeBtn.addEventListener("click", (e) => {
        e.stopPropagation();
        this.toggleZoneVisibility(node.id);
      });

      const editBtn = document.createElement("button");
      editBtn.type = "button";
      editBtn.className = "pryma-icon-btn pryma-crop-zone-row-btn";
      editBtn.classList.toggle("is-active", isEditing);
      editBtn.title = isEditing
        ? "Done editing crop zone (Enter / Esc)"
        : "Edit crop zone & anchor on canvas";
      setIcon(editBtn, "edit");
      editBtn.addEventListener("click", (e) => {
        e.stopPropagation();
        if (this.editingNodeId === node.id) {
          this.stopEdit();
        } else {
          this.startEdit(node.id);
        }
      });

      const delBtn = document.createElement("button");
      delBtn.type = "button";
      delBtn.className = "pryma-icon-btn pryma-crop-zone-row-btn is-danger";
      delBtn.title = "Remove crop zone";
      setIcon(delBtn, "trash");
      delBtn.addEventListener("click", (e) => {
        e.stopPropagation();
        this.removeZone(node.id);
      });

      row.append(dot, name, eyeBtn, editBtn, delBtn);
      this.listEl.appendChild(row);
    }

    const selectedNode = nodes.find((n) => n.id === this.selectedNodeId);
    if (this.isPanelVisible) {
      this.zonesWinEl.hidden = false;
      this.positionZonesWindow();
    } else {
      this.zonesWinEl.hidden = true;
    }
    if (!selectedNode || !selectedNode.cropZone) {
      this.copyZoneBtn.disabled = true;
      this.pasteZoneBtn.disabled = true;
      this.pasteZoneBtn.title = this.copiedZone
        ? "Select a crop zone to replace"
        : "Copy a crop zone first";
      this.emptyHintEl.style.display = "block";
      this.inspectorEl.style.display = "none";
      return;
    }

    this.copyZoneBtn.disabled = false;
    this.copyZoneBtn.title = `Copy crop zone settings from "${selectedNode.name}"`;
    this.pasteZoneBtn.disabled = !this.copiedZone;
    this.pasteZoneBtn.title = this.copiedZone
      ? `Paste crop zone from "${this.copiedZone.sourceName}" (replaces "${selectedNode.name}")`
      : "Copy a crop zone first";

    this.emptyHintEl.style.display = "none";
    this.inspectorEl.style.display = "flex";
    const zone = selectedNode.cropZone;
    const resolved = resolveExportCropZoneRect(state, selectedNode, zone);

    this.isSyncingInputs = true;
    try {
      this.inspectorTitleEl.textContent = selectedNode.name;
      this.modeToggle.setValue(zone.mode);
      this.sizeSnapToggle.setValue(zone.sizeSnap === "exact" ? "exact" : "multiple-of-4");

      for (const [anchor, btn] of this.anchorButtons) {
        btn.classList.toggle("is-active", anchor === zone.anchor);
      }
      const setInputVal = (input: HTMLInputElement, val: string) => {
        if (document.activeElement !== input) {
          input.value = val;
        }
      };

      setInputVal(this.axInput, String(zone.anchorX));
      setInputVal(this.ayInput, String(zone.anchorY));

      const isAuto = zone.mode === "auto";
      const isFixedMult4 = !isAuto && zone.sizeSnap !== "exact";
      this.wInput.disabled = isAuto;
      this.hInput.disabled = isAuto;
      this.wInput.min = isFixedMult4 ? "4" : "1";
      this.wInput.step = isFixedMult4 ? "4" : "1";
      this.hInput.min = isFixedMult4 ? "4" : "1";
      this.hInput.step = isFixedMult4 ? "4" : "1";
      this.wFieldEl.classList.toggle("is-disabled", isAuto);
      this.hFieldEl.classList.toggle("is-disabled", isAuto);
      setInputVal(this.wInput, String(resolved.w));
      setInputVal(this.hInput, String(resolved.h));

      setInputVal(this.padTopInput, String(zone.padding.top));
      setInputVal(this.padRightInput, String(zone.padding.right));
      setInputVal(this.padBottomInput, String(zone.padding.bottom));
      setInputVal(this.padLeftInput, String(zone.padding.left));

      const { rx, ry } = getAnchorRatios(zone.anchor);
      const autoSyncV = isAuto && ry === 0.5;
      const autoSyncH = isAuto && rx === 0.5;
      const linkedV = this.isAxisLinked(selectedNode.id, zone, "v");
      const linkedH = this.isAxisLinked(selectedNode.id, zone, "h");

      this.padLinkVEl.classList.toggle("is-linked", linkedV);
      this.padLinkVBtn.classList.toggle("is-active", linkedV);
      this.padLinkVBtn.disabled = autoSyncV;
      setIcon(this.padLinkVBtn, linkedV ? "link" : "unlink");
      this.padLinkVBtn.title = autoSyncV
        ? "Top & Bottom padding are linked automatically for center anchor"
        : linkedV
          ? "Unlink Top & Bottom padding"
          : "Link Top & Bottom padding";

      this.padLinkHEl.classList.toggle("is-linked", linkedH);
      this.padLinkHBtn.classList.toggle("is-active", linkedH);
      this.padLinkHBtn.disabled = autoSyncH;
      setIcon(this.padLinkHBtn, linkedH ? "link" : "unlink");
      this.padLinkHBtn.title = autoSyncH
        ? "Left & Right padding are linked automatically for center anchor"
        : linkedH
          ? "Unlink Left & Right padding"
          : "Link Left & Right padding";

      this.padTopInput.title = linkedV
        ? "Top & Bottom padding (linked)"
        : "Top padding";
      this.padBottomInput.title = linkedV
        ? "Top & Bottom padding (linked)"
        : "Bottom padding";
      this.padLeftInput.title = linkedH
        ? "Left & Right padding (linked)"
        : "Left padding";
      this.padRightInput.title = linkedH
        ? "Left & Right padding (linked)"
        : "Right padding";

      const isAnim = isNodeInAnimatedHierarchy(state, selectedNode.id);
      this.animSectionEl.style.display = isAnim ? "flex" : "none";
      if (isAnim) {
        const autoBounds = getNodeAnimationFrameBounds(state, selectedNode) ?? {
          startFrame: 0,
          endFrame: Math.max(0, (state.timeline?.totalFrames ?? 1) - 1),
        };
        const frMode = zone.frameRange?.mode ?? "auto";
        this.frameModeToggle.setValue(frMode);
        this.frameRangeRowEl.style.display =
          frMode === "custom" ? "grid" : "none";
        const s0 =
          frMode === "custom" && zone.frameRange?.startFrame !== undefined
            ? zone.frameRange.startFrame
            : autoBounds.startFrame;
        const e0 =
          frMode === "custom" && zone.frameRange?.endFrame !== undefined
            ? zone.frameRange.endFrame
            : autoBounds.endFrame;
        setInputVal(this.startFrameInput, String(s0 + 1));
        setInputVal(this.endFrameInput, String(e0 + 1));
        this.animHintEl.textContent =
          frMode === "auto"
            ? `Auto range: ${autoBounds.startFrame + 1}–${autoBounds.endFrame + 1}f`
            : `Timeline duration: ${autoBounds.startFrame + 1}–${autoBounds.endFrame + 1}f`;
      }
    } finally {
      this.isSyncingInputs = false;
    }
  }
}
