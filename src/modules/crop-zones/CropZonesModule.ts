import {
  ANCHOR_3X3_LIST,
  attachLabelScrub,
  cloneExportCropZone,
  collectNodesWithCropZones,
  createDefaultExportCropZone,
  createSegmentedToggle,
  getIconSvg,
  getNodeAnimationFrameBounds,
  isNodeInAnimatedHierarchy,
  resolveExportCropZoneRect,
  resolveUiColor,
  setIcon,
  syncAnchorFromRect,
  type Anchor3x3,
  type Command,
  type DocumentNode,
  type ExportCropZone,
  type PrymaHub,
  type PrymaModule,
  type SegmentedToggleHandle,
} from "../../core";

const DEFAULT_ZONE_COLOR = "#649AF2";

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
  private addBtn!: HTMLButtonElement;
  private toggleAllBtn!: HTMLButtonElement;
  private listEl!: HTMLElement;
  private inspectorEl!: HTMLElement;

  private modeToggle!: SegmentedToggleHandle<"auto" | "fixed">;
  private frameModeToggle!: SegmentedToggleHandle<"auto" | "custom">;
  private anchorButtons = new Map<Anchor3x3, HTMLButtonElement>();
  private axInput!: HTMLInputElement;
  private ayInput!: HTMLInputElement;
  private fixedGroupEl!: HTMLElement;
  private xInput!: HTMLInputElement;
  private yInput!: HTMLInputElement;
  private wInput!: HTMLInputElement;
  private hInput!: HTMLInputElement;
  private padTopInput!: HTMLInputElement;
  private padRightInput!: HTMLInputElement;
  private padBottomInput!: HTMLInputElement;
  private padLeftInput!: HTMLInputElement;
  private animSectionEl!: HTMLElement;
  private frameRangeRowEl!: HTMLElement;
  private startFrameInput!: HTMLInputElement;
  private endFrameInput!: HTMLInputElement;
  private animHintEl!: HTMLElement;
  private inspectorTitleEl!: HTMLElement;

  private selectedNodeId: string | null = null;
  private isSyncingInputs = false;
  private readonly unsubscribers: Array<() => void> = [];

  init(hub: PrymaHub): void {
    this.hub = hub;
    this.mountPanel();
    this.bindEvents();
    this.render();
  }

  dispose(): void {
    for (const unsub of this.unsubscribers) {
      unsub();
    }
    this.unsubscribers.length = 0;
    this.panelEl.remove();
  }

  private mountPanel(): void {
    this.panelEl = document.createElement("div");
    this.panelEl.className = "pryma-crop-zones-panel";

    const header = document.createElement("div");
    header.className = "pryma-panel-header pryma-crop-zones-header";
    const title = document.createElement("span");
    title.textContent = "Crop Zones";

    const headerActions = document.createElement("div");
    headerActions.className = "pryma-panel-actions";

    this.toggleAllBtn = document.createElement("button");
    this.toggleAllBtn.type = "button";
    this.toggleAllBtn.className = "pryma-icon-btn pryma-crop-zones-icon-btn";
    this.toggleAllBtn.title = "Show or hide all crop zones on canvas";
    setIcon(this.toggleAllBtn, "eyeOpen", { size: 14, strokeWidth: 1.8 });
    this.toggleAllBtn.addEventListener("click", () => this.toggleAllVisibility());

    this.addBtn = document.createElement("button");
    this.addBtn.type = "button";
    this.addBtn.className = "pryma-icon-btn pryma-crop-zones-icon-btn";
    this.addBtn.title = "Add crop zone for the selected layer or folder";
    setIcon(this.addBtn, "plusSquare", { size: 14, strokeWidth: 1.8 });
    this.addBtn.addEventListener("click", () => this.addZoneForActiveNode());

    headerActions.append(this.toggleAllBtn, this.addBtn);
    header.append(title, headerActions);

    this.listEl = document.createElement("div");
    this.listEl.className = "pryma-crop-zones-list";

    this.inspectorEl = this.buildInspector();
    this.panelEl.append(header, this.listEl, this.inspectorEl);

    this.hub.ui.registerRightPanel({
      id: "crop-zones",
      title: "Crop Zones",
      iconId: "crop",
      iconSvg: getIconSvg("crop"),
      element: this.panelEl,
      onShow: () => this.render(),
    });
  }

  private buildInspector(): HTMLElement {
    const wrap = document.createElement("div");
    wrap.className = "pryma-crop-zones-inspector";

    this.inspectorTitleEl = document.createElement("div");
    this.inspectorTitleEl.className = "pryma-crop-zones-inspector-title";
    wrap.appendChild(this.inspectorTitleEl);

    // Mode: Auto vs Fixed
    const modeRow = document.createElement("div");
    modeRow.className = "pryma-crop-zones-row";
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
    modeRow.append(modeLabel, this.modeToggle.element);
    wrap.appendChild(modeRow);

    // Anchor 3x3 + static coordinates
    const anchorBlock = document.createElement("div");
    anchorBlock.className = "pryma-crop-zones-anchor-block";

    const anchorLabel = document.createElement("div");
    anchorLabel.className = "pryma-crop-zones-section-label";
    anchorLabel.textContent = "Anchor";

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
    const axGroup = this.makeNumberField("X", -8192, 8192, (v) =>
      this.patchSelectedZone((z) => {
        z.anchorX = v;
      }, "Move Crop Zone Anchor")
    );
    this.axInput = axGroup.input;
    const ayGroup = this.makeNumberField("Y", -8192, 8192, (v) =>
      this.patchSelectedZone((z) => {
        z.anchorY = v;
      }, "Move Crop Zone Anchor")
    );
    this.ayInput = ayGroup.input;
    anchorCoords.append(axGroup.el, ayGroup.el);

    anchorContent.append(grid, anchorCoords);
    anchorBlock.append(anchorLabel, anchorContent);
    wrap.appendChild(anchorBlock);

    // Fixed bounds X, Y, W, H
    this.fixedGroupEl = document.createElement("div");
    this.fixedGroupEl.className = "pryma-crop-zones-subsection";
    const fixedLabel = document.createElement("div");
    fixedLabel.className = "pryma-crop-zones-section-label";
    fixedLabel.textContent = "Bounds (px)";
    const fixedGrid = document.createElement("div");
    fixedGrid.className = "pryma-crop-zones-grid-2";

    const xField = this.makeNumberField("X", -8192, 8192, (v) =>
      this.patchSelectedZone((z) => {
        z.x = v;
        const a = syncAnchorFromRect(
          { x: z.x, y: z.y, w: z.width, h: z.height },
          z.anchor
        );
        z.anchorX = a.anchorX;
        z.anchorY = a.anchorY;
      }, "Move Crop Zone")
    );
    this.xInput = xField.input;

    const yField = this.makeNumberField("Y", -8192, 8192, (v) =>
      this.patchSelectedZone((z) => {
        z.y = v;
        const a = syncAnchorFromRect(
          { x: z.x, y: z.y, w: z.width, h: z.height },
          z.anchor
        );
        z.anchorX = a.anchorX;
        z.anchorY = a.anchorY;
      }, "Move Crop Zone")
    );
    this.yInput = yField.input;

    const wField = this.makeNumberField("W", 1, 16384, (v) =>
      this.patchSelectedZone((z) => {
        z.width = Math.max(1, v);
        const a = syncAnchorFromRect(
          { x: z.x, y: z.y, w: z.width, h: z.height },
          z.anchor
        );
        z.anchorX = a.anchorX;
        z.anchorY = a.anchorY;
      }, "Resize Crop Zone")
    );
    this.wInput = wField.input;

    const hField = this.makeNumberField("H", 1, 16384, (v) =>
      this.patchSelectedZone((z) => {
        z.height = Math.max(1, v);
        const a = syncAnchorFromRect(
          { x: z.x, y: z.y, w: z.width, h: z.height },
          z.anchor
        );
        z.anchorX = a.anchorX;
        z.anchorY = a.anchorY;
      }, "Resize Crop Zone")
    );
    this.hInput = hField.input;

    fixedGrid.append(xField.el, yField.el, wField.el, hField.el);
    this.fixedGroupEl.append(fixedLabel, fixedGrid);
    wrap.appendChild(this.fixedGroupEl);

    // Padding (px)
    const padSection = document.createElement("div");
    padSection.className = "pryma-crop-zones-subsection";
    const padLabel = document.createElement("div");
    padLabel.className = "pryma-crop-zones-section-label";
    padLabel.textContent = "Padding (px)";
    const padGrid = document.createElement("div");
    padGrid.className = "pryma-crop-zones-grid-2";

    const pt = this.makeNumberField("T", 0, 2048, (v) =>
      this.patchSelectedZone((z) => {
        z.padding.top = Math.max(0, v);
      }, "Change Crop Zone Padding")
    );
    this.padTopInput = pt.input;
    const pr = this.makeNumberField("R", 0, 2048, (v) =>
      this.patchSelectedZone((z) => {
        z.padding.right = Math.max(0, v);
      }, "Change Crop Zone Padding")
    );
    this.padRightInput = pr.input;
    const pb = this.makeNumberField("B", 0, 2048, (v) =>
      this.patchSelectedZone((z) => {
        z.padding.bottom = Math.max(0, v);
      }, "Change Crop Zone Padding")
    );
    this.padBottomInput = pb.input;
    const pl = this.makeNumberField("L", 0, 2048, (v) =>
      this.patchSelectedZone((z) => {
        z.padding.left = Math.max(0, v);
      }, "Change Crop Zone Padding")
    );
    this.padLeftInput = pl.input;

    padGrid.append(pt.el, pr.el, pb.el, pl.el);
    padSection.append(padLabel, padGrid);
    wrap.appendChild(padSection);

    // Animation frame range (shown only for animated folders & their children)
    this.animSectionEl = document.createElement("div");
    this.animSectionEl.className = "pryma-crop-zones-subsection";
    const animLabel = document.createElement("div");
    animLabel.className = "pryma-crop-zones-section-label";
    animLabel.textContent = "Animation Range";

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

    const sf = this.makeNumberField("Start", 1, 9999, (v) =>
      this.patchSelectedZone((z, node) => {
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
      }, "Change Crop Zone Frame Range")
    );
    this.startFrameInput = sf.input;

    const ef = this.makeNumberField("End", 1, 9999, (v) =>
      this.patchSelectedZone((z, node) => {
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
      }, "Change Crop Zone Frame Range")
    );
    this.endFrameInput = ef.input;
    this.frameRangeRowEl.append(sf.el, ef.el);

    this.animHintEl = document.createElement("div");
    this.animHintEl.className = "pryma-crop-zones-hint";

    this.animSectionEl.append(
      animLabel,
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
    onCommit: (val: number) => void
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

    const commit = () => {
      if (this.isSyncingInputs) return;
      const parsed = Math.round(Number(input.value));
      if (!Number.isFinite(parsed)) return;
      const clamped = Math.max(min, Math.min(max, parsed));
      onCommit(clamped);
    };
    input.addEventListener("change", commit);

    attachLabelScrub(span, input, {
      pixelsPerStep: 4,
      shiftMultiplier: 5,
    });

    el.append(span, input);
    return { el, input };
  }

  private bindEvents(): void {
    const rerender = () => this.render();
    this.unsubscribers.push(
      this.hub.events.on("crop-zones:focus", ({ nodeId }) => {
        this.hub.ui.openRightPanel("crop-zones");
        this.setSelectedNodeId(nodeId);
        this.render();
      }),
      this.hub.events.on("document:created", () => {
        this.setSelectedNodeId(null);
        this.render();
      }),
      this.hub.events.on("tabs:changed", () => {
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
      this.hub.events.on("settings:color-scheme-changed", rerender)
    );
  }

  private setSelectedNodeId(nodeId: string | null): void {
    if (this.selectedNodeId === nodeId) return;
    this.selectedNodeId = nodeId;
    this.hub.events.emit("crop-zones:selected", { nodeId });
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

  private toggleZoneVisibility(nodeId: string): void {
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
    this.commitZoneChange(
      node.id,
      node.cropZone,
      next,
      mode === "auto" ? "Set Crop Zone Auto Mode" : "Set Crop Zone Fixed Mode"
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
    this.commitZoneChange(
      node.id,
      node.cropZone,
      next,
      "Change Crop Zone Anchor"
    );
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

  private render(): void {
    if (!this.panelEl.isConnected) return;
    if (!this.hub.doc.hasActiveDocument()) {
      this.addBtn.disabled = true;
      this.toggleAllBtn.disabled = true;
      this.listEl.innerHTML = "";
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
    setIcon(this.toggleAllBtn, anyVisible ? "eyeOpen" : "eyeClosed", {
      size: 14,
      strokeWidth: 1.8,
    });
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
      empty.textContent = "No crop zones yet. Select a layer or folder and click +.";
      this.listEl.appendChild(empty);
      this.inspectorEl.style.display = "none";
      return;
    }

    for (const node of nodes) {
      const zone = node.cropZone!;
      const resolved = resolveExportCropZoneRect(state, node, zone);
      const isSelected = node.id === this.selectedNodeId;
      const color = resolveUiColor(node.color ?? DEFAULT_ZONE_COLOR);

      const row = document.createElement("div");
      row.className = "pryma-crop-zone-row";
      row.classList.toggle("is-selected", isSelected);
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

      const size = document.createElement("span");
      size.className = "pryma-crop-zone-size";
      size.textContent = `${resolved.w}×${resolved.h}`;

      const badge = document.createElement("span");
      badge.className = "pryma-crop-zone-badge";
      badge.textContent = zone.mode === "auto" ? "A" : "F";
      badge.title = zone.mode === "auto" ? "Auto mode" : "Fixed mode";

      const eyeBtn = document.createElement("button");
      eyeBtn.type = "button";
      eyeBtn.className = "pryma-icon-btn pryma-crop-zone-row-btn";
      eyeBtn.title = zone.showOnCanvas
        ? "Hide crop zone overlay on canvas"
        : "Show crop zone overlay on canvas";
      setIcon(eyeBtn, zone.showOnCanvas ? "eyeOpen" : "eyeClosed", {
        size: 13,
        strokeWidth: 1.8,
      });
      eyeBtn.addEventListener("click", (e) => {
        e.stopPropagation();
        this.toggleZoneVisibility(node.id);
      });

      const delBtn = document.createElement("button");
      delBtn.type = "button";
      delBtn.className = "pryma-icon-btn pryma-crop-zone-row-btn is-danger";
      delBtn.title = "Remove crop zone";
      setIcon(delBtn, "trash", { size: 12, strokeWidth: 1.8 });
      delBtn.addEventListener("click", (e) => {
        e.stopPropagation();
        this.removeZone(node.id);
      });

      row.append(dot, name, size, badge, eyeBtn, delBtn);
      this.listEl.appendChild(row);
    }

    const selectedNode = nodes.find((n) => n.id === this.selectedNodeId);
    if (!selectedNode || !selectedNode.cropZone) {
      this.inspectorEl.style.display = "none";
      return;
    }

    this.inspectorEl.style.display = "flex";
    const zone = selectedNode.cropZone;
    const resolved = resolveExportCropZoneRect(state, selectedNode, zone);

    this.isSyncingInputs = true;
    try {
      this.inspectorTitleEl.textContent = selectedNode.name;
      this.modeToggle.setValue(zone.mode);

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

      this.fixedGroupEl.style.display = zone.mode === "fixed" ? "flex" : "none";
      setInputVal(this.xInput, String(resolved.x));
      setInputVal(this.yInput, String(resolved.y));
      setInputVal(this.wInput, String(resolved.w));
      setInputVal(this.hInput, String(resolved.h));

      setInputVal(this.padTopInput, String(zone.padding.top));
      setInputVal(this.padRightInput, String(zone.padding.right));
      setInputVal(this.padBottomInput, String(zone.padding.bottom));
      setInputVal(this.padLeftInput, String(zone.padding.left));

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
