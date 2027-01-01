import {
  applyGradientMapToBuffer,
  applyHsbToBuffer,
  applyLevelsToBuffer,
  attachLabelScrub,
  BLEND_MODE_LABELS,
  cloneFxItem,
  cloneFxList,
  cloneLayerOverscan,
  createSelectDropdown,
  createToggleSwitch,
  DEFAULT_GRADIENT_MAP,
  DEFAULT_HSB,
  DEFAULT_LEVELS,
  findTrackAtNode,
  FX_CATEGORY_LABELS,
  FX_CATEGORY_ORDER,
  FX_KIND_LABELS,
  generateFxId,
  getFxSummary,
  getIconSvg,
  getNodeFxList,
  isDefaultHsb,
  isDefaultLevels,
  lockEwResizeCursor,
  packRgba,
  sampleGradientMapColor,
  setIcon,
  type BlendMode,
  type Command,
  type DocumentNode,
  type FxCategory,
  type GradientMapDither,
  type GradientMapEffect,
  type GradientMapStop,
  type LayerFxItem,
  type LayerFxKind,
  type OutlineAdaptPalette,
  type OutlineCornerMode,
  type OutlinePixelMode,
  type OutlinePosition,
  type PrymaHub,
} from "../../core";
import { collectNestedLayers } from "./bakeAdjustment";
import { bakeFilterIntoLayerBuffers, type FilterFxItem } from "./FilterModal";
import { bakeStyleIntoLayerBuffers, type StyleFxItem } from "./StyleModal";

const AVAILABLE_FX_DEFS: ReadonlyArray<{
  category: FxCategory;
  kind: LayerFxKind;
  label: string;
  repeatable: boolean;
}> = [
  { category: "adjustment", kind: "levels", label: "Levels", repeatable: false },
  { category: "adjustment", kind: "hsb", label: "Hue / Saturation", repeatable: false },
  { category: "adjustment", kind: "gradient-map", label: "Gradient Map", repeatable: true },
  { category: "style", kind: "outline", label: "Outline", repeatable: true },
  { category: "style", kind: "overlay", label: "Overlay", repeatable: true },
  { category: "style", kind: "shadow-glow", label: "Shadow / Glow", repeatable: true },
  { category: "filter", kind: "gaussian-blur", label: "Gaussian Blur", repeatable: true },
  { category: "filter", kind: "motion-blur", label: "Motion Blur", repeatable: true },
  { category: "filter", kind: "add-noise", label: "Add Noise", repeatable: true },
  { category: "filter", kind: "posterize", label: "Posterize", repeatable: true },
  { category: "filter", kind: "mosaic", label: "Mosaic", repeatable: true },
];

const FX_BLEND_MODES: readonly BlendMode[] = [
  "normal",
  "multiply",
  "darken",
  "deep-shadow",
  "screen",
  "linear-dodge",
  "surface-light",
  "neon",
  "overlay",
  "soft-light",
  "color",
  "difference",
  "saturation",
];

const GRAD_MAP_PRESETS: ReadonlyArray<{
  label: string;
  stops: GradientMapStop[];
}> = [
  {
    label: "B&W",
    stops: [
      { position: 0, color: packRgba(0, 0, 0, 255) },
      { position: 1, color: packRgba(255, 255, 255, 255) },
    ],
  },
  {
    label: "Sepia",
    stops: [
      { position: 0, color: packRgba(34, 21, 14, 255) },
      { position: 0.55, color: packRgba(166, 118, 72, 255) },
      { position: 1, color: packRgba(246, 229, 194, 255) },
    ],
  },
  {
    label: "Sunset",
    stops: [
      { position: 0, color: packRgba(28, 16, 48, 255) },
      { position: 0.5, color: packRgba(214, 68, 92, 255) },
      { position: 1, color: packRgba(255, 214, 108, 255) },
    ],
  },
  {
    label: "Cyber",
    stops: [
      { position: 0, color: packRgba(15, 18, 46, 255) },
      { position: 0.5, color: packRgba(156, 56, 210, 255) },
      { position: 1, color: packRgba(72, 240, 232, 255) },
    ],
  },
  {
    label: "Ice",
    stops: [
      { position: 0, color: packRgba(16, 30, 56, 255) },
      { position: 0.55, color: packRgba(82, 168, 224, 255) },
      { position: 1, color: packRgba(230, 248, 255, 255) },
    ],
  },
];

function packedToHex(packed: number): string {
  const r = (packed & 0xff).toString(16).padStart(2, "0");
  const g = ((packed >>> 8) & 0xff).toString(16).padStart(2, "0");
  const b = ((packed >>> 16) & 0xff).toString(16).padStart(2, "0");
  return `#${r}${g}${b}`;
}

function stopsToCssGradient(stops: GradientMapStop[]): string {
  const sorted = [...stops].sort((a, b) => a.position - b.position);
  return `linear-gradient(90deg, ${sorted
    .map((s) => `${packedToHex(s.color)} ${(s.position * 100).toFixed(1)}%`)
    .join(", ")})`;
}

function createDefaultFxItem(kind: LayerFxKind): LayerFxItem {
  const id = generateFxId(kind);
  switch (kind) {
    case "levels":
      return { id, category: "adjustment", kind, enabled: true, params: { ...DEFAULT_LEVELS } };
    case "hsb":
      return { id, category: "adjustment", kind, enabled: true, params: { ...DEFAULT_HSB } };
    case "gradient-map":
      return {
        id,
        category: "adjustment",
        kind,
        enabled: true,
        params: {
          ...DEFAULT_GRADIENT_MAP,
          stops: DEFAULT_GRADIENT_MAP.stops.map((s) => ({ ...s })),
        },
      };
    case "outline":
      return {
        id,
        category: "style",
        kind,
        enabled: true,
        params: {
          color: packRgba(0, 0, 0, 255),
          size: 1,
          position: "outside",
          opacity: 100,
          pixelMode: "crisp",
          corners: "round",
          blendMode: "normal",
        },
      };
    case "overlay":
      return {
        id,
        category: "style",
        kind,
        enabled: true,
        params: {
          mode: "solid",
          color: packRgba(255, 255, 255, 255),
          stops: [
            { position: 0, color: packRgba(255, 196, 84, 255) },
            { position: 1, color: packRgba(240, 78, 128, 255) },
          ],
          angleDeg: 90,
          blendMode: "normal",
          opacity: 100,
        },
      };
    case "shadow-glow":
      return {
        id,
        category: "style",
        kind,
        enabled: true,
        params: {
          mode: "outer",
          color: packRgba(0, 0, 0, 255),
          offsetX: 2,
          offsetY: 2,
          blur: 0,
          spread: 0,
          opacity: 55,
          blendMode: "normal",
        },
      };
    case "gaussian-blur":
      return { id, category: "filter", kind, enabled: true, params: { radius: 2 } };
    case "motion-blur":
      return { id, category: "filter", kind, enabled: true, params: { angleDeg: 0, distance: 8 } };
    case "add-noise":
      return {
        id,
        category: "filter",
        kind,
        enabled: true,
        params: { amount: 20, monochrome: true, seed: Math.floor(Math.random() * 10000) },
      };
    case "posterize":
      return { id, category: "filter", kind, enabled: true, params: { levels: 4 } };
    case "mosaic":
      return { id, category: "filter", kind, enabled: true, params: { blockSize: 4 } };
  }
}

function computeHistogram(hub: PrymaHub, node: DocumentNode): Uint32Array {
  const bins = new Uint32Array(256);
  const layers =
    node.kind === "layer" ? [node] : hub.doc.collectLayersFromNodes([node]);
  for (const layer of layers) {
    if (!layer.visible) continue;
    const px = layer.pixels;
    for (let i = 0; i < px.length; i++) {
      const c = px[i];
      if (((c >>> 24) & 0xff) === 0) continue;
      const lum = Math.min(
        255,
        Math.round(0.299 * (c & 0xff) + 0.587 * ((c >>> 8) & 0xff) + 0.114 * ((c >>> 16) & 0xff))
      );
      bins[lum]++;
    }
  }
  return bins;
}

function drawHistogramCanvas(
  canvas: HTMLCanvasElement,
  bins: Uint32Array,
  inBlack: number,
  inWhite: number
): void {
  const ctx = canvas.getContext("2d");
  if (!ctx) return;
  const w = canvas.width;
  const h = canvas.height;
  ctx.clearRect(0, 0, w, h);

  let maxBin = 1;
  for (let i = 0; i < 256; i++) {
    if (bins[i] > maxBin) maxBin = bins[i];
  }

  ctx.fillStyle = "rgba(255, 255, 255, 0.06)";
  const bX = (inBlack / 255) * w;
  const wX = (inWhite / 255) * w;
  ctx.fillRect(bX, 0, Math.max(0, wX - bX), h);

  // Subtle horizontal reference grid for reading peaks
  ctx.strokeStyle = "rgba(255, 255, 255, 0.07)";
  ctx.lineWidth = 1;
  for (const frac of [0.25, 0.5, 0.75]) {
    const gy = Math.round(h * frac) + 0.5;
    ctx.beginPath();
    ctx.moveTo(0, gy);
    ctx.lineTo(w, gy);
    ctx.stroke();
  }

  ctx.fillStyle = "rgba(192, 132, 252, 0.65)";
  const barW = Math.max(1, w / 256);
  for (let i = 0; i < 256; i++) {
    const val = bins[i];
    if (val === 0) continue;
    const norm = Math.sqrt(val / maxBin);
    const barH = Math.max(1, Math.round(norm * (h - 6)));
    ctx.fillRect((i / 256) * w, h - barH, barW, barH);
  }
}

export interface FxHubCallbacks {
  onOpenTimelineLevels: (nodeId: string, frame: number) => void;
  onOpenTimelineHsb: (nodeId: string, frame: number) => void;
  onBakeAllFx: (node: DocumentNode) => void;
}

/**
 * Two-pane non-blocking right-dock FX Hub.
 * Left floating window lists all available effects grouped by category
 * (Adjustments / Styles / Filters) with multi-instance support; the right
 * flyout displays the live settings for the selected effect and commits
 * changes directly to the global document Undo/Redo stack.
 */
export class FxHubPanel {
  private readonly hub: PrymaHub;
  private readonly callbacks: FxHubCallbacks;
  private readonly panelEl: HTMLElement;
  private readonly targetEl: HTMLElement;
  private readonly bodyEl: HTMLElement;
  private readonly footerEl: HTMLElement;
  private readonly listWinEl: HTMLElement;
  private readonly listBodyEl: HTMLElement;

  private isPanelVisible = false;
  private openedForNodeId: string | null = null;
  private selectedKind: LayerFxKind = "outline";
  private selectedFxId: string | null = null;
  private draftItem: LayerFxItem | null = null;
  private readonly selectedGradStop = new Map<string, number>();
  private readonly singleClipboard = new Map<LayerFxKind, LayerFxItem>();
  private stackClipboard: LayerFxItem[] = [];

  private suppressNextStyleClick = false;
  private suppressRenderDepth = 0;
  private pendingEdit: {
    nodeId: string;
    label: string;
    beforeFx: LayerFxItem[] | undefined;
    beforeJson: string;
  } | null = null;

  private readonly onWindowResize = () => this.positionListWindow();
  private readonly unsubscribers: Array<() => void> = [];

  constructor(hub: PrymaHub, callbacks: FxHubCallbacks) {
    this.hub = hub;
    this.callbacks = callbacks;

    // Right pane (inside RightDockManager flyout)
    this.panelEl = document.createElement("div");
    this.panelEl.className = "pryma-fx-hub-panel";

    const header = document.createElement("div");
    header.className = "pryma-panel-header";
    const title = document.createElement("span");
    title.textContent = "FX";
    header.appendChild(title);

    this.targetEl = document.createElement("div");
    this.targetEl.className = "pryma-fx-hub-target";

    this.bodyEl = document.createElement("div");
    this.bodyEl.className = "pryma-fx-hub-body";

    this.footerEl = document.createElement("div");
    this.footerEl.className = "pryma-fx-hub-footer";

    this.panelEl.append(header, this.targetEl, this.bodyEl, this.footerEl);

    // Left floating catalog window (anchored beside the right-dock flyout)
    this.listWinEl = document.createElement("div");
    this.listWinEl.className = "pryma-fx-list-window";
    this.listWinEl.hidden = true;

    const listHeader = document.createElement("div");
    listHeader.className = "pryma-panel-header";
    const listTitle = document.createElement("span");
    listTitle.textContent = "Effects";
    listHeader.appendChild(listTitle);

    this.listBodyEl = document.createElement("div");
    this.listBodyEl.className = "pryma-fx-list-body";
    this.listWinEl.append(listHeader, this.listBodyEl);
    document.body.appendChild(this.listWinEl);

    this.hub.ui.registerRightPanel({
      id: "fx",
      title: "FX",
      iconId: "fxPanel",
      iconSvg: getIconSvg("fxPanel"),
      element: this.panelEl,
      flyoutWidth: 380,
      onShow: () => {
        this.isPanelVisible = true;
        this.openedForNodeId = this.hub.doc.hasActiveDocument()
          ? this.hub.doc.getState().activeNodeId
          : null;
        this.render();
        this.listWinEl.hidden = !this.hub.doc.hasActiveDocument();
        this.positionListWindow();
        requestAnimationFrame(() => this.positionListWindow());
      },
      onHide: () => {
        this.isPanelVisible = false;
        this.openedForNodeId = null;
        this.listWinEl.hidden = true;
      },
    });

    window.addEventListener("resize", this.onWindowResize);

    const onRefresh = () => {
      if (this.suppressRenderDepth > 0) return;
      this.render();
      if (this.isPanelVisible) {
        this.listWinEl.hidden = !this.hub.doc.hasActiveDocument();
        this.positionListWindow();
      }
    };
    this.unsubscribers.push(
      this.hub.events.on("document:created", onRefresh),
      this.hub.events.on("tabs:changed", () => {
        this.pendingEdit = null;
        this.render();
        if (this.isPanelVisible) {
          this.listWinEl.hidden = !this.hub.doc.hasActiveDocument();
          this.positionListWindow();
        }
      }),
      this.hub.events.on("tabs:will-change", () => {
        this.listWinEl.hidden = true;
      }),
      this.hub.events.on("layer:selected", ({ nodeId, fromTimelineScrub }) => {
        if (
          this.isPanelVisible &&
          !fromTimelineScrub &&
          nodeId !== this.openedForNodeId
        ) {
          this.hub.ui.closeRightPanel("fx");
          return;
        }
        onRefresh();
      }),
      this.hub.events.on("layer:updated", onRefresh),
      this.hub.events.on("layer:added", onRefresh),
      this.hub.events.on("layer:removed", onRefresh),
      this.hub.events.on("layer:reordered", onRefresh),
      this.hub.events.on("timeline:changed", onRefresh),
      this.hub.events.on("history:changed", onRefresh)
    );

    this.render();
  }

  dispose(): void {
    window.removeEventListener("resize", this.onWindowResize);
    for (const unsub of this.unsubscribers) unsub();
    this.unsubscribers.length = 0;
    this.listWinEl.remove();
    this.panelEl.remove();
  }

  /**
   * Opens the two-pane FX Hub, selects the target effect (creating it if
   * triggered by a shortcut like Cmd+L / Cmd+U), and displays its settings.
   */
  openAndFocus(nodeId: string, kind?: LayerFxKind, fxId?: string): void {
    const node = this.hub.doc.hasActiveDocument()
      ? this.hub.doc.findNode(nodeId)
      : null;

    if (node) {
      const list = getNodeFxList(node);
      if (fxId) {
        const match = list.find((i) => i.id === fxId);
        if (match) {
          this.selectedKind = match.kind;
          this.selectedFxId = match.id;
          this.draftItem = null;
        }
      } else if (kind) {
        this.selectedKind = kind;
        const existing = list.find((i) => i.kind === kind);
        if (existing) {
          this.selectedFxId = existing.id;
          this.draftItem = null;
        } else {
          // Show settings immediately as a draft; only attach once modified.
          this.selectedFxId = null;
          this.draftItem = createDefaultFxItem(kind);
        }
      } else if (list.length > 0) {
        const matchingSelected = list.find((i) => i.id === this.selectedFxId);
        const first = matchingSelected ?? list[0];
        this.selectedKind = first.kind;
        this.selectedFxId = first.id;
        this.draftItem = null;
      }
    }

    this.isPanelVisible = true;
    this.openedForNodeId = nodeId;
    this.hub.ui.openRightPanel("fx");
    this.render();
    this.listWinEl.hidden = !this.hub.doc.hasActiveDocument();
    this.positionListWindow();
    requestAnimationFrame(() => this.positionListWindow());
  }

  copyItems(items: LayerFxItem[]): void {
    this.stackClipboard = items.map((item) => cloneFxItem(item, false));
    this.renderFooter();
  }

  hasClipboard(): boolean {
    return this.stackClipboard.length > 0;
  }

  pasteIntoNode(node: DocumentNode): void {
    if (this.hub.doc.isNodeLocked(node) || this.stackClipboard.length === 0) return;
    const beforeFx = cloneFxList(getNodeFxList(node));
    const afterFx = this.mergeFxItems(beforeFx ?? [], this.stackClipboard);
    this.executeFxCommand(node.id, "Paste FX", beforeFx, afterFx);
  }

  private positionListWindow(): void {
    if (this.listWinEl.hidden) return;
    const host =
      this.panelEl.closest<HTMLElement>(".pryma-right-flyout") ?? this.panelEl;
    const rect = host.getBoundingClientRect();
    if (rect.width === 0 || rect.height === 0) {
      this.listWinEl.hidden = true;
      return;
    }
    const winW = this.listWinEl.offsetWidth || 220;
    const gap = 8;
    const left =
      this.hub.handedness === "left"
        ? Math.min(window.innerWidth - winW - 8, Math.round(rect.right + gap))
        : Math.max(8, Math.round(rect.left - winW - gap));
    const top = Math.max(8, Math.round(rect.top));
    const maxH = Math.max(160, Math.round(window.innerHeight - top - 12));
    this.listWinEl.style.left = `${left}px`;
    this.listWinEl.style.top = `${top}px`;
    this.listWinEl.style.maxHeight = `${maxH}px`;
  }

  private getTargetNode(): DocumentNode | null {
    if (!this.hub.doc.hasActiveDocument()) return null;
    const active = this.hub.doc.getActiveNode();
    if (active) return active;
    const selectedIds = this.hub.doc.getSelectedNodeIds();
    if (selectedIds.length > 0) {
      return this.hub.doc.findNode(selectedIds[0]);
    }
    return null;
  }

  private syncSelectionForNode(node: DocumentNode | null): LayerFxItem | null {
    if (!node) {
      this.selectedFxId = null;
      this.draftItem = null;
      return null;
    }
    const list = getNodeFxList(node);
    if (this.selectedFxId) {
      const exact = list.find((i) => i.id === this.selectedFxId);
      if (exact) {
        this.selectedKind = exact.kind;
        this.draftItem = null;
        return exact;
      }
    }
    const byKind = list.find((i) => i.kind === this.selectedKind);
    if (byKind) {
      this.selectedFxId = byKind.id;
      this.draftItem = null;
      return byKind;
    }
    this.selectedFxId = null;
    if (!this.draftItem || this.draftItem.kind !== this.selectedKind) {
      this.draftItem = createDefaultFxItem(this.selectedKind);
    }
    return null;
  }

  private mergeFxItems(baseList: LayerFxItem[], incoming: LayerFxItem[]): LayerFxItem[] {
    const next = baseList.map((i) => cloneFxItem(i));
    for (const raw of incoming) {
      const item = cloneFxItem(raw, true);
      if (item.kind === "levels" || item.kind === "hsb") {
        const idx = next.findIndex((i) => i.kind === item.kind);
        if (idx !== -1) {
          next[idx] = { ...item, id: next[idx].id };
          continue;
        }
      }
      next.push(item);
    }
    return next;
  }

  private executeFxCommand(
    nodeId: string,
    label: string,
    beforeFx: LayerFxItem[] | undefined,
    afterFx: LayerFxItem[] | undefined
  ): void {
    const cmd: Command = {
      id: `fx-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 6)}`,
      label,
      execute: () => this.hub.doc.updateNodeProps(nodeId, { fx: cloneFxList(afterFx) }),
      undo: () => this.hub.doc.updateNodeProps(nodeId, { fx: cloneFxList(beforeFx) }),
    };
    this.hub.history.execute(cmd);
  }

  private beginPendingEdit(node: DocumentNode, label: string): void {
    if (this.pendingEdit && this.pendingEdit.nodeId === node.id) return;
    const beforeFx = cloneFxList(getNodeFxList(node));
    this.pendingEdit = {
      nodeId: node.id,
      label,
      beforeFx,
      beforeJson: JSON.stringify(beforeFx ?? []),
    };
  }

  private previewFxList(
    nodeId: string,
    nextFx: LayerFxItem[] | undefined,
    summaryEl?: HTMLElement | null,
    summaryItem?: LayerFxItem
  ): void {
    this.suppressRenderDepth += 1;
    try {
      this.hub.doc.updateNodeProps(nodeId, { fx: cloneFxList(nextFx) });
    } finally {
      this.suppressRenderDepth -= 1;
    }
    if (summaryEl && summaryItem) {
      summaryEl.textContent = getFxSummary(summaryItem);
    }
  }

  private commitPendingEdit(nodeId: string, afterFx: LayerFxItem[] | undefined): void {
    const pending = this.pendingEdit;
    this.pendingEdit = null;
    if (!pending || pending.nodeId !== nodeId) return;
    const normalizedAfter = afterFx && afterFx.length > 0 ? cloneFxList(afterFx) : undefined;
    const afterJson = JSON.stringify(normalizedAfter ?? []);
    if (afterJson === pending.beforeJson) return;

    if (this.draftItem && normalizedAfter) {
      const attached = normalizedAfter.find((i) => i.id === this.draftItem!.id);
      if (attached) {
        this.selectedKind = attached.kind;
        this.selectedFxId = attached.id;
        this.draftItem = null;
      }
    }

    const beforeFx = pending.beforeFx;
    const cmd: Command = {
      id: `fx-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 6)}`,
      label: pending.label,
      execute: () => this.hub.doc.updateNodeProps(nodeId, { fx: cloneFxList(normalizedAfter) }),
      undo: () => this.hub.doc.updateNodeProps(nodeId, { fx: cloneFxList(beforeFx) }),
    };
    this.hub.history.pushExecuted(cmd);
  }

  private cancelPendingEdit(): void {
    const pending = this.pendingEdit;
    this.pendingEdit = null;
    if (!pending) return;
    this.hub.doc.updateNodeProps(pending.nodeId, { fx: cloneFxList(pending.beforeFx) });
  }

  private mutateSingleItem(
    node: DocumentNode,
    fxId: string,
    mutator: (item: LayerFxItem) => void
  ): { nextList: LayerFxItem[]; nextItem: LayerFxItem } | null {
    const list = cloneFxList(getNodeFxList(node)) ?? [];
    const idx = list.findIndex((i) => i.id === fxId);
    if (idx !== -1) {
      const nextItem = cloneFxItem(list[idx]);
      mutator(nextItem);
      list[idx] = nextItem;
      return { nextList: list, nextItem };
    }
    if (this.draftItem && this.draftItem.id === fxId) {
      const nextItem = cloneFxItem(this.draftItem);
      mutator(nextItem);
      list.push(nextItem);
      return { nextList: list, nextItem };
    }
    return null;
  }

  private commitSingleMutation(
    node: DocumentNode,
    label: string,
    beforeFx: LayerFxItem[] | undefined,
    res: { nextList: LayerFxItem[]; nextItem: LayerFxItem }
  ): void {
    if (this.draftItem && this.draftItem.id === res.nextItem.id) {
      this.selectedKind = res.nextItem.kind;
      this.selectedFxId = res.nextItem.id;
      this.draftItem = null;
    }
    this.executeFxCommand(node.id, label, beforeFx, res.nextList);
  }

  private addFxToNode(node: DocumentNode, kind: LayerFxKind): LayerFxItem | null {
    if (this.hub.doc.isNodeLocked(node)) return null;
    const beforeFx = cloneFxList(getNodeFxList(node));
    const current = beforeFx ? cloneFxList(beforeFx)! : [];
    const def = AVAILABLE_FX_DEFS.find((d) => d.kind === kind);
    if (def && !def.repeatable) {
      const existing = current.find((i) => i.kind === kind);
      if (existing) {
        this.selectedKind = existing.kind;
        this.selectedFxId = existing.id;
        this.render();
        return existing;
      }
    }
    const item = createDefaultFxItem(kind);
    current.push(item);
    this.selectedKind = item.kind;
    this.selectedFxId = item.id;
    this.executeFxCommand(node.id, `Add ${FX_KIND_LABELS[kind]}`, beforeFx, current);
    return item;
  }

  private toggleFx(node: DocumentNode, fxId: string): void {
    if (this.hub.doc.isNodeLocked(node)) return;
    const beforeFx = cloneFxList(getNodeFxList(node));
    if (!beforeFx) return;
    const target = beforeFx.find((i) => i.id === fxId);
    if (!target) return;
    const afterFx = beforeFx.map((i) =>
      i.id === fxId ? { ...cloneFxItem(i), enabled: !i.enabled } : cloneFxItem(i)
    );
    this.executeFxCommand(
      node.id,
      `${!target.enabled ? "Enable" : "Disable"} ${FX_KIND_LABELS[target.kind]}`,
      beforeFx,
      afterFx
    );
  }

  private deleteFx(node: DocumentNode, fxId: string): void {
    if (this.hub.doc.isNodeLocked(node)) return;
    const beforeFx = cloneFxList(getNodeFxList(node));
    if (!beforeFx) return;
    const target = beforeFx.find((i) => i.id === fxId);
    if (!target) return;
    const filtered = beforeFx.filter((i) => i.id !== fxId);
    if (this.selectedFxId === fxId) {
      const nextSame = filtered.find((i) => i.kind === target.kind);
      this.selectedFxId = nextSame?.id ?? null;
    }
    this.executeFxCommand(
      node.id,
      `Remove ${FX_KIND_LABELS[target.kind]}`,
      beforeFx,
      filtered.length > 0 ? filtered : undefined
    );
  }

  private reorderFx(node: DocumentNode, sourceId: string, targetId: string, after: boolean): void {
    if (sourceId === targetId || this.hub.doc.isNodeLocked(node)) return;
    const beforeFx = cloneFxList(getNodeFxList(node));
    if (!beforeFx) return;
    const fromIdx = beforeFx.findIndex((i) => i.id === sourceId);
    const toIdx = beforeFx.findIndex((i) => i.id === targetId);
    if (fromIdx === -1 || toIdx === -1) return;
    const afterFx = cloneFxList(beforeFx)!;
    const [moved] = afterFx.splice(fromIdx, 1);
    let insertIdx = afterFx.findIndex((i) => i.id === targetId);
    if (insertIdx === -1) return;
    if (after) insertIdx += 1;
    afterFx.splice(insertIdx, 0, moved);
    this.executeFxCommand(node.id, `Reorder ${FX_KIND_LABELS[moved.kind]}`, beforeFx, afterFx);
  }

  private bakeSingleFx(node: DocumentNode, fxId: string): void {
    if (this.hub.doc.isNodeLocked(node)) return;
    const beforeFx = cloneFxList(getNodeFxList(node));
    if (!beforeFx) return;
    const item = beforeFx.find((i) => i.id === fxId);
    if (!item) return;

    const remainingFx = beforeFx.filter((i) => i.id !== fxId);
    const { width: docW, height: docH } = this.hub.doc.getState();
    const layers = collectNestedLayers(node);

    const snapshots = layers.map((layer) => {
      const beforePixels = new Uint32Array(layer.pixels);
      const beforeOverscan = layer.overscan ? cloneLayerOverscan(layer.overscan) : undefined;
      let afterPixels: Uint32Array = new Uint32Array(layer.pixels);
      let afterOverscan = layer.overscan ? cloneLayerOverscan(layer.overscan) : undefined;

      if (item.category === "filter") {
        const res = bakeFilterIntoLayerBuffers(
          afterPixels,
          afterOverscan,
          docW,
          docH,
          item as FilterFxItem
        );
        afterPixels = res.pixels;
        afterOverscan = res.overscan;
      } else if (item.category === "style") {
        const res = bakeStyleIntoLayerBuffers(
          afterPixels,
          afterOverscan,
          docW,
          docH,
          item as StyleFxItem
        );
        afterPixels = res.pixels;
        afterOverscan = res.overscan;
      } else if (item.kind === "levels") {
        applyLevelsToBuffer(afterPixels, item.params);
        if (afterOverscan) applyLevelsToBuffer(afterOverscan.pixels, item.params);
      } else if (item.kind === "hsb") {
        applyHsbToBuffer(afterPixels, item.params);
        if (afterOverscan) applyHsbToBuffer(afterOverscan.pixels, item.params);
      } else if (item.kind === "gradient-map") {
        applyGradientMapToBuffer(afterPixels, item.params, docW);
        if (afterOverscan) {
          applyGradientMapToBuffer(afterOverscan.pixels, item.params, afterOverscan.width);
        }
      }

      return { layer, beforePixels, afterPixels, beforeOverscan, afterOverscan };
    });

    const emitUpdates = () => {
      for (const snap of snapshots) {
        if (snap.layer.id !== node.id) {
          this.hub.events.emit("layer:updated", { nodeId: snap.layer.id });
        }
      }
      this.hub.events.emit("document:dirty", {});
    };

    const cmd: Command = {
      id: `bake-fx-${Date.now().toString(36)}`,
      label: `Bake ${FX_KIND_LABELS[item.kind]}`,
      execute: () => {
        for (const snap of snapshots) {
          snap.layer.pixels.set(snap.afterPixels);
          snap.layer.overscan = snap.afterOverscan
            ? cloneLayerOverscan(snap.afterOverscan)
            : undefined;
        }
        this.hub.doc.updateNodeProps(node.id, {
          fx: remainingFx.length > 0 ? cloneFxList(remainingFx) : undefined,
        });
        emitUpdates();
      },
      undo: () => {
        for (const snap of snapshots) {
          snap.layer.pixels.set(snap.beforePixels);
          snap.layer.overscan = snap.beforeOverscan
            ? cloneLayerOverscan(snap.beforeOverscan)
            : undefined;
        }
        this.hub.doc.updateNodeProps(node.id, { fx: cloneFxList(beforeFx) });
        emitUpdates();
      },
    };
    if (this.selectedFxId === fxId) {
      this.selectedFxId = null;
    }
    this.hub.history.execute(cmd);
  }

  private render(): void {
    const node = this.getTargetNode();
    const locked = !node || this.hub.doc.isNodeLocked(node);
    const activeItem = this.syncSelectionForNode(node);

    this.renderLeftCatalog(node, locked, activeItem);
    this.renderRightInspector(node, locked, activeItem);
    this.renderFooter();
  }

  private renderLeftCatalog(
    node: DocumentNode | null,
    locked: boolean,
    activeItem: LayerFxItem | null
  ): void {
    this.listBodyEl.innerHTML = "";
    const fxList = node ? getNodeFxList(node) : [];

    for (const category of FX_CATEGORY_ORDER) {
      const defs = AVAILABLE_FX_DEFS.filter((d) => d.category === category);
      const groupEl = document.createElement("div");
      groupEl.className = "pryma-fx-group";

      const groupTitle = document.createElement("div");
      groupTitle.className = "pryma-fx-group-title";
      groupTitle.textContent = FX_CATEGORY_LABELS[category];
      groupEl.appendChild(groupTitle);

      if (category === "style") {
        const attachedStyles = fxList.filter((i) => i.category === "style");
        const countByKind = new Map<LayerFxKind, number>();
        for (const inst of attachedStyles) {
          countByKind.set(inst.kind, (countByKind.get(inst.kind) ?? 0) + 1);
        }
        const seenByKind = new Map<LayerFxKind, number>();

        // Render attached styles in exact order added (no unexpected jumping),
        // with Pointer-Event drag-and-drop reordering for reliable Tauri/WKWebView support.
        const instanceIndexMap = new Map<string, number>();
        for (const inst of attachedStyles) {
          const idx = (seenByKind.get(inst.kind) ?? 0) + 1;
          seenByKind.set(inst.kind, idx);
          instanceIndexMap.set(inst.id, idx);
        }

        if (node) {
          for (const inst of attachedStyles) {
            const idx = instanceIndexMap.get(inst.id) ?? 1;
            const total = countByKind.get(inst.kind) ?? 1;
            const row = document.createElement("div");
            row.className = "pryma-fx-list-row pryma-fx-style-row";
            row.dataset.fxId = inst.id;
            if (activeItem?.id === inst.id) row.classList.add("is-selected");
            if (!inst.enabled) row.classList.add("is-disabled");

            if (!locked && attachedStyles.length > 1) {
              row.addEventListener("pointerdown", (e) => {
                if (e.button !== 0) return;
                if ((e.target as HTMLElement).closest("button")) return;
                const startY = e.clientY;
                const srcId = inst.id;
                let dragging = false;
                let dropTargetId: string | null = null;
                let dropAfter = false;

                const clearIndicators = () => {
                  this.listBodyEl
                    .querySelectorAll(".is-drop-before, .is-drop-after")
                    .forEach((el) => el.classList.remove("is-drop-before", "is-drop-after"));
                };

                const onMove = (ev: PointerEvent) => {
                  if (!dragging) {
                    if (Math.abs(ev.clientY - startY) < 4) return;
                    dragging = true;
                    row.classList.add("is-dragging");
                  }
                  ev.preventDefault();
                  clearIndicators();
                  const rows = Array.from(
                    this.listBodyEl.querySelectorAll<HTMLElement>(".pryma-fx-style-row")
                  );
                  let targetRow: HTMLElement | null = null;
                  for (const r of rows) {
                    const rect = r.getBoundingClientRect();
                    if (ev.clientY >= rect.top && ev.clientY <= rect.bottom) {
                      targetRow = r;
                      break;
                    }
                  }
                  if (!targetRow && rows.length > 0) {
                    const firstRect = rows[0].getBoundingClientRect();
                    targetRow = ev.clientY < firstRect.top ? rows[0] : rows[rows.length - 1];
                  }
                  if (!targetRow || !targetRow.dataset.fxId || targetRow.dataset.fxId === srcId) {
                    dropTargetId = null;
                    return;
                  }
                  const rect = targetRow.getBoundingClientRect();
                  dropTargetId = targetRow.dataset.fxId;
                  dropAfter = ev.clientY >= rect.top + rect.height * 0.5;
                  targetRow.classList.toggle("is-drop-before", !dropAfter);
                  targetRow.classList.toggle("is-drop-after", dropAfter);
                };

                const onUp = () => {
                  window.removeEventListener("pointermove", onMove);
                  window.removeEventListener("pointerup", onUp);
                  window.removeEventListener("pointercancel", onUp);
                  row.classList.remove("is-dragging");
                  clearIndicators();
                  if (dragging) {
                    this.suppressNextStyleClick = true;
                    if (dropTargetId && dropTargetId !== srcId) {
                      this.reorderFx(node, srcId, dropTargetId, dropAfter);
                    }
                  }
                };

                window.addEventListener("pointermove", onMove);
                window.addEventListener("pointerup", onUp);
                window.addEventListener("pointercancel", onUp);
              });
            }

            if (attachedStyles.length > 1) {
              const grip = document.createElement("span");
              grip.className = "pryma-fx-hub-drag-grip";
              grip.textContent = "⋮";
              grip.title = "Drag to reorder style layer";
              row.appendChild(grip);
            }

            const toggleBtn = document.createElement("button");
            toggleBtn.type = "button";
            toggleBtn.className = inst.enabled
              ? "pryma-fx-list-toggle is-on"
              : "pryma-fx-list-toggle is-off";
            toggleBtn.disabled = locked;
            setIcon(toggleBtn, inst.enabled ? "eyeOpen" : "eyeClosed");
            toggleBtn.title = inst.enabled ? "Disable style" : "Enable style";
            toggleBtn.addEventListener("click", (e) => {
              e.stopPropagation();
              this.toggleFx(node, inst.id);
            });

            const labelEl = document.createElement("span");
            labelEl.className = "pryma-fx-list-label";
            labelEl.textContent =
              total > 1
                ? `${FX_KIND_LABELS[inst.kind]} #${idx}`
                : FX_KIND_LABELS[inst.kind];

            row.append(toggleBtn, labelEl);

            if (inst.kind === "outline") {
              const addMoreBtn = document.createElement("button");
              addMoreBtn.type = "button";
              addMoreBtn.className = "pryma-icon-btn pryma-fx-list-mini-btn";
              addMoreBtn.title = "Add another Outline";
              addMoreBtn.disabled = locked;
              setIcon(addMoreBtn, "plusSquare");
              addMoreBtn.addEventListener("click", (e) => {
                e.stopPropagation();
                this.addFxToNode(node, "outline");
              });
              row.appendChild(addMoreBtn);
            }

            const delBtn = document.createElement("button");
            delBtn.type = "button";
            delBtn.className = "pryma-icon-btn pryma-fx-list-mini-btn";
            delBtn.title = "Remove style";
            delBtn.disabled = locked;
            setIcon(delBtn, "trash");
            delBtn.addEventListener("click", (e) => {
              e.stopPropagation();
              this.deleteFx(node, inst.id);
            });
            row.appendChild(delBtn);

            row.addEventListener("click", () => {
              if (this.suppressNextStyleClick) {
                this.suppressNextStyleClick = false;
                return;
              }
              this.selectedKind = inst.kind;
              this.selectedFxId = inst.id;
              this.draftItem = null;
              this.render();
            });
            groupEl.appendChild(row);
          }
        }

        // Render unattached style kinds below the active style stack.
        for (const def of defs) {
          if (countByKind.has(def.kind)) continue;
          const isRowSelected =
            this.selectedKind === def.kind && this.selectedFxId === null;
          const row = document.createElement("div");
          row.className = "pryma-fx-list-row";
          if (isRowSelected) row.classList.add("is-selected");

          const toggleBtn = document.createElement("button");
          toggleBtn.type = "button";
          toggleBtn.className = "pryma-fx-list-toggle";
          toggleBtn.disabled = locked;
          toggleBtn.title = `Add and enable ${def.label}`;
          toggleBtn.addEventListener("click", (e) => {
            e.stopPropagation();
            if (!node || locked) return;
            this.addFxToNode(node, def.kind);
          });

          const labelEl = document.createElement("span");
          labelEl.className = "pryma-fx-list-label";
          labelEl.textContent = def.label;
          row.append(toggleBtn, labelEl);

          if (def.kind === "outline") {
            const addBtn = document.createElement("button");
            addBtn.type = "button";
            addBtn.className = "pryma-icon-btn pryma-fx-list-mini-btn";
            addBtn.title = "Add Outline";
            addBtn.disabled = locked;
            setIcon(addBtn, "plusSquare");
            addBtn.addEventListener("click", (e) => {
              e.stopPropagation();
              if (!node || locked) return;
              this.addFxToNode(node, "outline");
            });
            row.appendChild(addBtn);
          }

          row.addEventListener("click", () => {
            this.selectedKind = def.kind;
            this.selectedFxId = null;
            this.draftItem = createDefaultFxItem(def.kind);
            this.render();
          });
          groupEl.appendChild(row);
        }

        this.listBodyEl.appendChild(groupEl);
        continue;
      }

      for (const def of defs) {
        const instances = fxList.filter((i) => i.kind === def.kind);
        const hasAny = instances.length > 0;
        const primary = instances[0] ?? null;
        const isRowSelected =
          this.selectedKind === def.kind &&
          (instances.length <= 1 || this.selectedFxId === null);

        const row = document.createElement("div");
        row.className = "pryma-fx-list-row";
        if (isRowSelected) row.classList.add("is-selected");
        if (primary && !primary.enabled && instances.length === 1) {
          row.classList.add("is-disabled");
        }

        const toggleBtn = document.createElement("button");
        toggleBtn.type = "button";
        toggleBtn.className = "pryma-fx-list-toggle";
        toggleBtn.disabled = locked;
        if (primary) {
          const allEnabled = instances.some((i) => i.enabled);
          toggleBtn.classList.add(allEnabled ? "is-on" : "is-off");
          setIcon(toggleBtn, allEnabled ? "eyeOpen" : "eyeClosed");
          toggleBtn.title = allEnabled ? `Disable ${def.label}` : `Enable ${def.label}`;
        } else {
          toggleBtn.title = `Add and enable ${def.label}`;
        }
        toggleBtn.addEventListener("click", (e) => {
          e.stopPropagation();
          if (!node || locked) return;
          if (!primary) {
            this.addFxToNode(node, def.kind);
          } else {
            const targetId =
              activeItem && activeItem.kind === def.kind ? activeItem.id : primary.id;
            this.toggleFx(node, targetId);
          }
        });

        const labelEl = document.createElement("span");
        labelEl.className = "pryma-fx-list-label";
        labelEl.textContent = def.label;

        row.append(toggleBtn, labelEl);

        if (instances.length > 1) {
          const countEl = document.createElement("span");
          countEl.className = "pryma-fx-list-count";
          countEl.textContent = String(instances.length);
          row.appendChild(countEl);
        }

        if (def.repeatable && hasAny) {
          const addMoreBtn = document.createElement("button");
          addMoreBtn.type = "button";
          addMoreBtn.className = "pryma-icon-btn pryma-fx-list-mini-btn";
          addMoreBtn.title = `Add another ${def.label}`;
          addMoreBtn.disabled = locked;
          setIcon(addMoreBtn, "plusSquare");
          addMoreBtn.addEventListener("click", (e) => {
            e.stopPropagation();
            if (!node || locked) return;
            this.addFxToNode(node, def.kind);
          });
          row.appendChild(addMoreBtn);
        }

        row.addEventListener("click", () => {
          this.selectedKind = def.kind;
          this.selectedFxId = primary?.id ?? null;
          this.draftItem = primary ? null : createDefaultFxItem(def.kind);
          this.render();
        });

        groupEl.appendChild(row);

        // Show individually selectable/reorderable rows when multiple instances are stacked
        if (instances.length > 1 && node) {
          instances.forEach((inst, instIdx) => {
            const subRow = document.createElement("div");
            subRow.className = "pryma-fx-list-row is-instance";
            subRow.dataset.fxId = inst.id;
            if (activeItem?.id === inst.id) subRow.classList.add("is-selected");
            if (!inst.enabled) subRow.classList.add("is-disabled");

            if (!locked) {
              subRow.addEventListener("pointerdown", (e) => {
                if (e.button !== 0) return;
                if ((e.target as HTMLElement).closest("button")) return;
                const startY = e.clientY;
                const srcId = inst.id;
                let dragging = false;
                let dropTargetId: string | null = null;
                let dropAfter = false;

                const clearIndicators = () => {
                  groupEl
                    .querySelectorAll(".is-drop-before, .is-drop-after")
                    .forEach((el) => el.classList.remove("is-drop-before", "is-drop-after"));
                };

                const onMove = (ev: PointerEvent) => {
                  if (!dragging) {
                    if (Math.abs(ev.clientY - startY) < 4) return;
                    dragging = true;
                    subRow.classList.add("is-dragging");
                  }
                  ev.preventDefault();
                  clearIndicators();
                  const rows = Array.from(
                    groupEl.querySelectorAll<HTMLElement>(".pryma-fx-list-row.is-instance")
                  );
                  let targetRow: HTMLElement | null = null;
                  for (const r of rows) {
                    const rect = r.getBoundingClientRect();
                    if (ev.clientY >= rect.top && ev.clientY <= rect.bottom) {
                      targetRow = r;
                      break;
                    }
                  }
                  if (!targetRow || !targetRow.dataset.fxId || targetRow.dataset.fxId === srcId) {
                    dropTargetId = null;
                    return;
                  }
                  const rect = targetRow.getBoundingClientRect();
                  dropTargetId = targetRow.dataset.fxId;
                  dropAfter = ev.clientY >= rect.top + rect.height * 0.5;
                  targetRow.classList.toggle("is-drop-before", !dropAfter);
                  targetRow.classList.toggle("is-drop-after", dropAfter);
                };

                const onUp = () => {
                  window.removeEventListener("pointermove", onMove);
                  window.removeEventListener("pointerup", onUp);
                  window.removeEventListener("pointercancel", onUp);
                  subRow.classList.remove("is-dragging");
                  clearIndicators();
                  if (dragging) {
                    this.suppressNextStyleClick = true;
                    if (dropTargetId && dropTargetId !== srcId) {
                      this.reorderFx(node, srcId, dropTargetId, dropAfter);
                    }
                  }
                };

                window.addEventListener("pointermove", onMove);
                window.addEventListener("pointerup", onUp);
                window.addEventListener("pointercancel", onUp);
              });
            }

            const subToggle = document.createElement("button");
            subToggle.type = "button";
            subToggle.className = inst.enabled
              ? "pryma-fx-list-toggle is-on"
              : "pryma-fx-list-toggle is-off";
            subToggle.disabled = locked;
            setIcon(subToggle, inst.enabled ? "eyeOpen" : "eyeClosed");
            subToggle.addEventListener("click", (e) => {
              e.stopPropagation();
              this.toggleFx(node, inst.id);
            });

            const subLbl = document.createElement("span");
            subLbl.className = "pryma-fx-list-label";
            subLbl.textContent = `#${instIdx + 1} · ${getFxSummary(inst)}`;

            const subDel = document.createElement("button");
            subDel.type = "button";
            subDel.className = "pryma-icon-btn pryma-fx-list-mini-btn";
            subDel.title = "Remove instance";
            subDel.disabled = locked;
            setIcon(subDel, "trash");
            subDel.addEventListener("click", (e) => {
              e.stopPropagation();
              this.deleteFx(node, inst.id);
            });

            subRow.append(subToggle, subLbl, subDel);
            subRow.addEventListener("click", () => {
              if (this.suppressNextStyleClick) {
                this.suppressNextStyleClick = false;
                return;
              }
              this.selectedKind = inst.kind;
              this.selectedFxId = inst.id;
              this.render();
            });
            groupEl.appendChild(subRow);
          });
        }
      }

      this.listBodyEl.appendChild(groupEl);
    }
  }

  private renderRightInspector(
    node: DocumentNode | null,
    locked: boolean,
    activeItem: LayerFxItem | null
  ): void {
    this.targetEl.innerHTML = "";
    this.bodyEl.innerHTML = "";

    if (!node) {
      const nameEl = document.createElement("span");
      nameEl.className = "pryma-fx-hub-target-name";
      nameEl.textContent = "No layer selected";
      this.targetEl.appendChild(nameEl);

      const empty = document.createElement("div");
      empty.className = "pryma-fx-hub-empty";
      empty.textContent = "Select a layer or folder to inspect and configure effects.";
      this.bodyEl.appendChild(empty);
      return;
    }

    const nameEl = document.createElement("span");
    nameEl.className = "pryma-fx-hub-target-name";
    nameEl.textContent = node.name;
    nameEl.title = node.name;

    const badge = document.createElement("span");
    badge.className = locked
      ? "pryma-fx-hub-target-badge is-locked"
      : "pryma-fx-hub-target-badge";
    badge.textContent = locked
      ? "Locked"
      : node.kind === "folder"
        ? "Folder"
        : "Layer";
    this.targetEl.append(nameEl, badge);

    const track = findTrackAtNode(this.hub.doc.getState().timeline, node.id);
    const isDraft = activeItem === null;
    const displayItem = activeItem ?? this.draftItem ?? createDefaultFxItem(this.selectedKind);
    if (isDraft) {
      this.draftItem = displayItem;
    }

    const frame = this.hub.doc.getState().timeline.currentFrame;
    if (isDraft && this.selectedKind === "levels" && track?.levelsKeyframes?.length) {
      const keyRow = document.createElement("div");
      keyRow.className = "pryma-fx-hub-anim-row";
      const lbl = document.createElement("span");
      lbl.textContent = "Levels (animated keyframe)";
      const keyBtn = document.createElement("button");
      keyBtn.type = "button";
      keyBtn.className = "pryma-btn-compact";
      keyBtn.textContent = "Edit Key";
      keyBtn.addEventListener("click", () =>
        this.callbacks.onOpenTimelineLevels(node.id, frame)
      );
      keyRow.append(lbl, keyBtn);
      this.bodyEl.appendChild(keyRow);
    } else if (isDraft && this.selectedKind === "hsb" && track?.hsbKeyframes?.length) {
      const keyRow = document.createElement("div");
      keyRow.className = "pryma-fx-hub-anim-row";
      const lbl = document.createElement("span");
      lbl.textContent = "Hue / Saturation (animated keyframe)";
      const keyBtn = document.createElement("button");
      keyBtn.type = "button";
      keyBtn.className = "pryma-btn-compact";
      keyBtn.textContent = "Edit Key";
      keyBtn.addEventListener("click", () =>
        this.callbacks.onOpenTimelineHsb(node.id, frame)
      );
      keyRow.append(lbl, keyBtn);
      this.bodyEl.appendChild(keyRow);
    }

    const cardBody = document.createElement("div");
    cardBody.className = "pryma-fx-card-body";
    const summaryEl = document.createElement("div");
    summaryEl.hidden = true;
    this.populateCardBody(cardBody, node, displayItem, locked, summaryEl);

    const cardFooter = document.createElement("div");
    cardFooter.className = "pryma-fx-card-footer";

    const resetBtn = document.createElement("button");
    resetBtn.type = "button";
    resetBtn.className = "pryma-btn-compact";
    resetBtn.textContent = "Reset";
    resetBtn.title = "Reset and remove this effect from the layer/folder";
    resetBtn.disabled = locked || isDraft;
    resetBtn.addEventListener("click", () => {
      if (isDraft || !activeItem) return;
      this.selectedFxId = null;
      this.draftItem = createDefaultFxItem(activeItem.kind);
      this.deleteFx(node, activeItem.id);
    });

    const copyBtn = document.createElement("button");
    copyBtn.type = "button";
    copyBtn.className = "pryma-btn-compact";
    copyBtn.textContent = "Copy";
    copyBtn.addEventListener("click", () => {
      this.singleClipboard.set(displayItem.kind, cloneFxItem(displayItem, false));
      this.stackClipboard = [cloneFxItem(displayItem, false)];
      pasteBtn.disabled = locked || !this.singleClipboard.has(displayItem.kind);
      this.renderFooter();
    });

    const pasteBtn = document.createElement("button");
    pasteBtn.type = "button";
    pasteBtn.className = "pryma-btn-compact";
    pasteBtn.textContent = "Paste";
    pasteBtn.disabled = locked || !this.singleClipboard.has(displayItem.kind);
    pasteBtn.addEventListener("click", () => {
      const saved = this.singleClipboard.get(displayItem.kind);
      if (!saved) return;
      const beforeFx = cloneFxList(getNodeFxList(node));
      const res = this.mutateSingleItem(node, displayItem.id, (target) => {
        Object.assign(target, { ...cloneFxItem(saved, false), id: target.id, enabled: true });
      });
      if (res) {
        this.commitSingleMutation(node, `Paste ${FX_KIND_LABELS[displayItem.kind]}`, beforeFx, res);
      }
    });

    const bakeBtn = document.createElement("button");
    bakeBtn.type = "button";
    bakeBtn.className = "pryma-btn-compact";
    bakeBtn.textContent = "Bake";
    bakeBtn.title = "Destructively apply this effect into layer pixels";
    bakeBtn.disabled = locked || isDraft;
    bakeBtn.addEventListener("click", () => {
      if (activeItem) this.bakeSingleFx(node, activeItem.id);
    });

    cardFooter.append(resetBtn, copyBtn, pasteBtn, bakeBtn);
    cardBody.appendChild(cardFooter);
    this.bodyEl.appendChild(cardBody);
  }

  private renderFooter(): void {
    this.footerEl.innerHTML = "";
    const node = this.getTargetNode();
    const locked = !node || this.hub.doc.isNodeLocked(node);
    const fxList = node ? getNodeFxList(node) : [];

    const copyBtn = document.createElement("button");
    copyBtn.type = "button";
    copyBtn.className = "pryma-btn-compact";
    copyBtn.textContent = "Copy All";
    copyBtn.disabled = fxList.length === 0;
    copyBtn.addEventListener("click", () => {
      if (fxList.length === 0) return;
      this.stackClipboard = fxList.map((i) => cloneFxItem(i, false));
      this.renderFooter();
    });

    const pasteBtn = document.createElement("button");
    pasteBtn.type = "button";
    pasteBtn.className = "pryma-btn-compact";
    pasteBtn.textContent = "Paste";
    pasteBtn.disabled = locked || this.stackClipboard.length === 0;
    pasteBtn.addEventListener("click", () => {
      if (node) this.pasteIntoNode(node);
    });

    const bakeBtn = document.createElement("button");
    bakeBtn.type = "button";
    bakeBtn.className = "pryma-btn-compact";
    bakeBtn.textContent = "Bake All";
    bakeBtn.disabled = locked || !fxList.some((i) => i.enabled);
    bakeBtn.addEventListener("click", () => {
      if (node) this.callbacks.onBakeAllFx(node);
    });

    const clearBtn = document.createElement("button");
    clearBtn.type = "button";
    clearBtn.className = "pryma-btn-compact";
    clearBtn.textContent = "Clear";
    clearBtn.disabled = locked || fxList.length === 0;
    clearBtn.addEventListener("click", () => {
      if (!node || fxList.length === 0) return;
      this.selectedFxId = null;
      this.executeFxCommand(node.id, "Clear All FX", cloneFxList(fxList), undefined);
    });

    this.footerEl.append(copyBtn, pasteBtn, bakeBtn, clearBtn);
  }

  private pickColorForFx(
    node: DocumentNode,
    fxId: string,
    title: string,
    initialColor: number,
    applyColor: (item: LayerFxItem, color: number) => void,
    swatchEl: HTMLElement,
    summaryEl: HTMLElement
  ): void {
    if (this.hub.doc.isNodeLocked(node)) return;
    this.beginPendingEdit(node, `Edit ${title}`);
    this.hub.events.emit("color:pick-custom", {
      initialColor,
      title,
      onPreview: (c) => {
        const col = c >>> 0;
        const res = this.mutateSingleItem(node, fxId, (target) => applyColor(target, col));
        if (!res) return;
        swatchEl.style.backgroundColor = packedToHex(col);
        this.previewFxList(node.id, res.nextList, summaryEl, res.nextItem);
      },
      onCommit: (c) => {
        const col = c >>> 0;
        const res = this.mutateSingleItem(node, fxId, (target) => applyColor(target, col));
        if (!res) {
          this.cancelPendingEdit();
          return;
        }
        swatchEl.style.backgroundColor = packedToHex(col);
        this.previewFxList(node.id, res.nextList, summaryEl, res.nextItem);
        this.commitPendingEdit(node.id, res.nextList);
      },
      onCancel: () => {
        this.cancelPendingEdit();
      },
    });
  }

  private makeNumField(opts: {
    node: DocumentNode;
    item: LayerFxItem;
    label: string;
    min: number;
    max: number;
    step?: number;
    locked: boolean;
    summaryEl: HTMLElement;
    get: (item: LayerFxItem) => number;
    set: (item: LayerFxItem, val: number) => void;
    format?: (v: number) => string;
  }): HTMLElement {
    const group = document.createElement("div");
    group.className = "pryma-option-group";
    const lbl = document.createElement("span");
    lbl.className = "pryma-option-label";
    lbl.textContent = opts.label;

    const input = document.createElement("input");
    input.type = "number";
    input.min = String(opts.min);
    input.max = String(opts.max);
    if (opts.step !== undefined) input.step = String(opts.step);
    input.disabled = opts.locked;
    input.className = "pryma-option-input pryma-levels-num-input";
    const fmt = opts.format ?? ((v: number) => String(Math.round(v)));
    input.value = fmt(opts.get(opts.item));

    const clamp = (v: number) => {
      const clamped = Math.max(opts.min, Math.min(opts.max, v));
      return opts.step && opts.step < 1 ? Math.round(clamped * 100) / 100 : Math.round(clamped);
    };

    if (!opts.locked) {
      attachLabelScrub(lbl, input, { dispatchChangeLive: false });
    }

    input.addEventListener("input", () => {
      const parsed = Number(input.value);
      if (Number.isNaN(parsed)) return;
      const val = clamp(parsed);
      this.beginPendingEdit(opts.node, `Edit ${FX_KIND_LABELS[opts.item.kind]}`);
      const res = this.mutateSingleItem(opts.node, opts.item.id, (target) => opts.set(target, val));
      if (!res) return;
      this.previewFxList(opts.node.id, res.nextList, opts.summaryEl, res.nextItem);
    });

    input.addEventListener("change", () => {
      const parsed = Number(input.value);
      const val = Number.isNaN(parsed) ? opts.get(opts.item) : clamp(parsed);
      input.value = fmt(val);
      this.beginPendingEdit(opts.node, `Edit ${FX_KIND_LABELS[opts.item.kind]}`);
      const res = this.mutateSingleItem(opts.node, opts.item.id, (target) => opts.set(target, val));
      if (!res) return;
      this.previewFxList(opts.node.id, res.nextList, opts.summaryEl, res.nextItem);
      this.commitPendingEdit(opts.node.id, res.nextList);
    });

    group.append(lbl, input);
    return group;
  }

  private makeRangeRow(opts: {
    node: DocumentNode;
    item: LayerFxItem;
    label: string;
    min: number;
    max: number;
    locked: boolean;
    summaryEl: HTMLElement;
    rangeClass?: string;
    get: (item: LayerFxItem) => number;
    set: (item: LayerFxItem, val: number) => void;
    onAfterChange?: (val: number) => void;
  }): HTMLElement {
    const wrap = document.createElement("div");
    wrap.className = "pryma-fx-hub-range-row";
    const top = document.createElement("div");
    top.className = "pryma-fx-hub-range-top";

    const lbl = document.createElement("span");
    lbl.className = "pryma-option-label";
    lbl.textContent = opts.label;

    const input = document.createElement("input");
    input.type = "number";
    input.min = String(opts.min);
    input.max = String(opts.max);
    input.disabled = opts.locked;
    input.className = "pryma-option-input pryma-levels-num-input";
    input.value = String(Math.round(opts.get(opts.item)));

    const range = document.createElement("input");
    range.type = "range";
    range.min = String(opts.min);
    range.max = String(opts.max);
    range.disabled = opts.locked;
    range.className = opts.rangeClass
      ? `pryma-fx-hub-range ${opts.rangeClass}`
      : "pryma-fx-hub-range";
    range.value = String(Math.round(opts.get(opts.item)));

    const clamp = (v: number) => Math.max(opts.min, Math.min(opts.max, Math.round(v)));
    const applyLive = (val: number) => {
      this.beginPendingEdit(opts.node, `Edit ${FX_KIND_LABELS[opts.item.kind]}`);
      const res = this.mutateSingleItem(opts.node, opts.item.id, (target) => opts.set(target, val));
      if (!res) return null;
      this.previewFxList(opts.node.id, res.nextList, opts.summaryEl, res.nextItem);
      opts.onAfterChange?.(val);
      return res;
    };

    if (!opts.locked) {
      attachLabelScrub(lbl, input, { dispatchChangeLive: false });
    }
    input.addEventListener("input", () => {
      const parsed = Number(input.value);
      if (Number.isNaN(parsed)) return;
      const val = clamp(parsed);
      range.value = String(val);
      applyLive(val);
    });
    input.addEventListener("change", () => {
      const parsed = Number(input.value);
      const val = Number.isNaN(parsed) ? opts.get(opts.item) : clamp(parsed);
      input.value = String(val);
      range.value = String(val);
      const res = applyLive(val);
      if (res) this.commitPendingEdit(opts.node.id, res.nextList);
    });
    range.addEventListener("input", () => {
      const val = clamp(Number(range.value));
      input.value = String(val);
      applyLive(val);
    });
    range.addEventListener("change", () => {
      const val = clamp(Number(range.value));
      input.value = String(val);
      const res = applyLive(val);
      if (res) this.commitPendingEdit(opts.node.id, res.nextList);
    });

    top.append(lbl, input);
    wrap.append(top, range);
    return wrap;
  }

  /**
   * Renders a Gradient-Map-style gradient bar with a diamond handle and
   * synced numeric input for bipolar controls such as Hue Shift and Chroma.
   */
  private makeDiamondBarRow(opts: {
    node: DocumentNode;
    item: LayerFxItem;
    label: string;
    barClass: string;
    min: number;
    max: number;
    locked: boolean;
    summaryEl: HTMLElement;
    get: (item: LayerFxItem) => number;
    set: (item: LayerFxItem, val: number) => void;
  }): HTMLElement {
    const wrap = document.createElement("div");
    wrap.className = "pryma-fx-hub-range-row";

    const header = document.createElement("div");
    header.className = "pryma-levels-nums";
    const lbl = document.createElement("span");
    lbl.className = "pryma-option-label";
    lbl.textContent = opts.label;
    const input = document.createElement("input");
    input.type = "number";
    input.min = String(opts.min);
    input.max = String(opts.max);
    input.disabled = opts.locked;
    input.className = "pryma-option-input pryma-levels-num-input";

    const clamp = (v: number) => Math.max(opts.min, Math.min(opts.max, Math.round(v)));
    const span = Math.max(1, opts.max - opts.min);
    const initial = clamp(opts.get(opts.item));
    input.value = String(initial);
    if (!opts.locked) attachLabelScrub(lbl, input, { dispatchChangeLive: false });

    const barWrap = document.createElement("div");
    barWrap.className = "pryma-levels-bar-wrap";
    const bar = document.createElement("div");
    bar.className = `pryma-levels-bar ${opts.barClass}`;
    const handle = document.createElement("div");
    handle.className = "pryma-levels-handle is-gamma";
    handle.style.left = `${((initial - opts.min) / span) * 100}%`;
    bar.appendChild(handle);
    barWrap.appendChild(bar);

    const applyLive = (raw: number) => {
      const val = clamp(raw);
      input.value = String(val);
      handle.style.left = `${((val - opts.min) / span) * 100}%`;
      this.beginPendingEdit(opts.node, `Edit ${FX_KIND_LABELS[opts.item.kind]}`);
      const res = this.mutateSingleItem(opts.node, opts.item.id, (target) => opts.set(target, val));
      if (!res) return null;
      this.previewFxList(opts.node.id, res.nextList, opts.summaryEl, res.nextItem);
      return res;
    };

    if (!opts.locked) {
      barWrap.addEventListener("pointerdown", (e) => {
        if (e.button !== 0) return;
        e.preventDefault();
        e.stopPropagation();
        const unlock = lockEwResizeCursor();
        let lastRes: { nextList: LayerFxItem[]; nextItem: LayerFxItem } | null = null;
        const updateAt = (clientX: number) => {
          const rect = bar.getBoundingClientRect();
          const t = Math.max(0, Math.min(1, (clientX - rect.left) / Math.max(1, rect.width)));
          lastRes = applyLive(opts.min + t * span);
        };
        updateAt(e.clientX);
        const onMove = (ev: PointerEvent) => updateAt(ev.clientX);
        const onUp = () => {
          window.removeEventListener("pointermove", onMove);
          window.removeEventListener("pointerup", onUp);
          unlock();
          if (lastRes) this.commitPendingEdit(opts.node.id, lastRes.nextList);
          else this.pendingEdit = null;
        };
        window.addEventListener("pointermove", onMove);
        window.addEventListener("pointerup", onUp);
      });
    }

    input.addEventListener("input", () => {
      const parsed = Number(input.value);
      if (Number.isNaN(parsed)) return;
      applyLive(parsed);
    });
    input.addEventListener("change", () => {
      const parsed = Number(input.value);
      const res = applyLive(Number.isNaN(parsed) ? opts.get(opts.item) : parsed);
      if (res) this.commitPendingEdit(opts.node.id, res.nextList);
    });

    header.append(lbl, input);
    wrap.append(header, barWrap);
    return wrap;
  }

  private populateCardBody(
    body: HTMLElement,
    node: DocumentNode,
    item: LayerFxItem,
    locked: boolean,
    summaryEl: HTMLElement
  ): void {
    switch (item.kind) {
      case "levels":
        this.buildLevelsBody(body, node, item, locked, summaryEl);
        break;
      case "hsb":
        this.buildHsbBody(body, node, item, locked, summaryEl);
        break;
      case "gradient-map":
        this.buildGradientMapBody(body, node, item, locked, summaryEl);
        break;
      case "outline":
        this.buildOutlineBody(body, node, item, locked, summaryEl);
        break;
      case "overlay":
        this.buildOverlayBody(body, node, item, locked, summaryEl);
        break;
      case "shadow-glow":
        this.buildShadowGlowBody(body, node, item, locked, summaryEl);
        break;
      case "gaussian-blur":
        body.appendChild(
          this.makeRangeRow({
            node,
            item,
            label: "Radius",
            min: 0,
            max: 32,
            locked,
            summaryEl,
            get: (i) => (i.kind === "gaussian-blur" ? i.params.radius : 0),
            set: (i, v) => {
              if (i.kind === "gaussian-blur") i.params.radius = v;
            },
          })
        );
        break;
      case "motion-blur": {
        body.append(
          this.makeRangeRow({
            node,
            item,
            label: "Distance",
            min: 0,
            max: 64,
            locked,
            summaryEl,
            get: (i) => (i.kind === "motion-blur" ? i.params.distance : 0),
            set: (i, v) => {
              if (i.kind === "motion-blur") i.params.distance = v;
            },
          }),
          this.makeRangeRow({
            node,
            item,
            label: "Angle (°)",
            min: 0,
            max: 360,
            locked,
            summaryEl,
            get: (i) => (i.kind === "motion-blur" ? i.params.angleDeg : 0),
            set: (i, v) => {
              if (i.kind === "motion-blur") i.params.angleDeg = v;
            },
          })
        );
        break;
      }
      case "add-noise": {
        body.appendChild(
          this.makeRangeRow({
            node,
            item,
            label: "Amount (%)",
            min: 0,
            max: 100,
            locked,
            summaryEl,
            get: (i) => (i.kind === "add-noise" ? i.params.amount : 0),
            set: (i, v) => {
              if (i.kind === "add-noise") i.params.amount = v;
            },
          })
        );
        const optRow = document.createElement("div");
        optRow.className = "pryma-filter-opt-row";
        const mono = createToggleSwitch({
          label: "Mono",
          checked: item.params.monochrome,
          onChange: (checked) => {
            if (locked) return;
            const beforeFx = cloneFxList(getNodeFxList(node));
            const res = this.mutateSingleItem(node, item.id, (target) => {
              if (target.kind === "add-noise") target.params.monochrome = checked;
            });
            if (res) {
              this.commitSingleMutation(node, "Toggle Noise Monochrome", beforeFx, res);
            }
          },
        });
        mono.setDisabled(locked);
        const reseedBtn = document.createElement("button");
        reseedBtn.type = "button";
        reseedBtn.className = "pryma-btn-compact";
        reseedBtn.textContent = "Reseed";
        reseedBtn.disabled = locked;
        reseedBtn.addEventListener("click", () => {
          const beforeFx = cloneFxList(getNodeFxList(node));
          const res = this.mutateSingleItem(node, item.id, (target) => {
            if (target.kind === "add-noise") {
              target.params.seed = Math.floor(Math.random() * 100000);
            }
          });
          if (res) {
            this.commitSingleMutation(node, "Reseed Noise", beforeFx, res);
          }
        });
        optRow.append(mono.row, reseedBtn);
        body.appendChild(optRow);
        break;
      }
      case "posterize":
        body.appendChild(
          this.makeRangeRow({
            node,
            item,
            label: "Levels",
            min: 2,
            max: 32,
            locked,
            summaryEl,
            get: (i) => (i.kind === "posterize" ? i.params.levels : 4),
            set: (i, v) => {
              if (i.kind === "posterize") i.params.levels = v;
            },
          })
        );
        break;
      case "mosaic":
        body.appendChild(
          this.makeRangeRow({
            node,
            item,
            label: "Block Size",
            min: 1,
            max: 64,
            locked,
            summaryEl,
            get: (i) => (i.kind === "mosaic" ? i.params.blockSize : 4),
            set: (i, v) => {
              if (i.kind === "mosaic") i.params.blockSize = v;
            },
          })
        );
        break;
    }
  }

  private buildLevelsBody(
    body: HTMLElement,
    node: DocumentNode,
    item: Extract<LayerFxItem, { kind: "levels" }>,
    locked: boolean,
    summaryEl: HTMLElement
  ): void {
    const bins = computeHistogram(this.hub, node);
    const histWrap = document.createElement("div");
    histWrap.className = "pryma-levels-hist-wrap";
    const canvas = document.createElement("canvas");
    canvas.className = "pryma-levels-hist";
    canvas.width = 320;
    canvas.height = 140;
    histWrap.appendChild(canvas);
    body.appendChild(histWrap);

    let local = { ...item.params };
    drawHistogramCanvas(canvas, bins, local.inBlack, local.inWhite);

    const inputTitle = document.createElement("div");
    inputTitle.className = "pryma-levels-section-label";
    inputTitle.textContent = "Input Levels";
    body.appendChild(inputTitle);

    const inBarWrap = document.createElement("div");
    inBarWrap.className = "pryma-levels-bar-wrap";
    const inBar = document.createElement("div");
    inBar.className = "pryma-levels-bar";
    const hBlack = document.createElement("div");
    hBlack.className = "pryma-levels-handle is-black";
    const hGamma = document.createElement("div");
    hGamma.className = "pryma-levels-handle is-gamma";
    const hWhite = document.createElement("div");
    hWhite.className = "pryma-levels-handle is-white";
    inBar.append(hBlack, hGamma, hWhite);
    inBarWrap.appendChild(inBar);
    body.appendChild(inBarWrap);

    const outputTitle = document.createElement("div");
    outputTitle.className = "pryma-levels-section-label";
    outputTitle.textContent = "Output Levels";

    const outBarWrap = document.createElement("div");
    outBarWrap.className = "pryma-levels-bar-wrap";
    const outBar = document.createElement("div");
    outBar.className = "pryma-levels-bar";
    const hOutBlack = document.createElement("div");
    hOutBlack.className = "pryma-levels-handle is-black";
    const hOutWhite = document.createElement("div");
    hOutWhite.className = "pryma-levels-handle is-white";
    outBar.append(hOutBlack, hOutWhite);
    outBarWrap.appendChild(outBar);

    // Match LevelsModal gamma curve so gamma = 1.0 sits exactly at 50% between black and white.
    const syncHandles = () => {
      hBlack.style.left = `${(local.inBlack / 255) * 100}%`;
      hWhite.style.left = `${(local.inWhite / 255) * 100}%`;
      const gFrac = Math.pow(0.5, local.gamma);
      const gVal = local.inBlack + gFrac * (local.inWhite - local.inBlack);
      hGamma.style.left = `${(gVal / 255) * 100}%`;
      hOutBlack.style.left = `${(local.outBlack / 255) * 100}%`;
      hOutWhite.style.left = `${(local.outWhite / 255) * 100}%`;
      drawHistogramCanvas(canvas, bins, local.inBlack, local.inWhite);
    };
    syncHandles();

    const bindHandleDrag = (
      barEl: HTMLElement,
      el: HTMLElement,
      mode: "black" | "gamma" | "white" | "out-black" | "out-white"
    ) => {
      if (locked) return;
      el.addEventListener("pointerdown", (e) => {
        if (e.button !== 0) return;
        e.preventDefault();
        e.stopPropagation();
        this.beginPendingEdit(node, "Edit Levels");
        const unlock = lockEwResizeCursor();
        let lastRes: { nextList: LayerFxItem[]; nextItem: LayerFxItem } | null = null;
        const onMove = (ev: PointerEvent) => {
          const rect = barEl.getBoundingClientRect();
          const t = Math.max(0, Math.min(1, (ev.clientX - rect.left) / Math.max(1, rect.width)));
          const byte = Math.round(t * 255);
          if (mode === "black") {
            local.inBlack = Math.max(0, Math.min(local.inWhite - 2, byte));
          } else if (mode === "white") {
            local.inWhite = Math.min(255, Math.max(local.inBlack + 2, byte));
          } else if (mode === "gamma") {
            const span = Math.max(2, local.inWhite - local.inBlack);
            const ratio = Math.max(0.02, Math.min(0.98, (t * 255 - local.inBlack) / span));
            const g = Math.log(ratio) / Math.log(0.5);
            local.gamma = Math.max(0.1, Math.min(9.99, Math.round(g * 100) / 100));
          } else if (mode === "out-black") {
            local.outBlack = Math.max(0, Math.min(255, byte));
          } else {
            local.outWhite = Math.max(0, Math.min(255, byte));
          }
          syncHandles();
          const res = this.mutateSingleItem(node, item.id, (target) => {
            if (target.kind === "levels") target.params = { ...local };
          });
          if (res) {
            lastRes = res;
            this.previewFxList(node.id, res.nextList, summaryEl, res.nextItem);
          }
        };
        const onUp = () => {
          window.removeEventListener("pointermove", onMove);
          window.removeEventListener("pointerup", onUp);
          unlock();
          if (lastRes) {
            this.commitPendingEdit(node.id, lastRes.nextList);
          } else {
            this.pendingEdit = null;
          }
        };
        window.addEventListener("pointermove", onMove);
        window.addEventListener("pointerup", onUp);
      });
    };
    bindHandleDrag(inBar, hBlack, "black");
    bindHandleDrag(inBar, hGamma, "gamma");
    bindHandleDrag(inBar, hWhite, "white");
    bindHandleDrag(outBar, hOutBlack, "out-black");
    bindHandleDrag(outBar, hOutWhite, "out-white");

    const inRow = document.createElement("div");
    inRow.className = "pryma-levels-nums";
    inRow.append(
      this.makeNumField({
        node,
        item,
        label: "Black",
        min: 0,
        max: 253,
        locked,
        summaryEl,
        get: () => local.inBlack,
        set: (i, v) => {
          local.inBlack = Math.min(local.inWhite - 2, v);
          if (i.kind === "levels") i.params.inBlack = local.inBlack;
          syncHandles();
        },
      }),
      this.makeNumField({
        node,
        item,
        label: "Gamma",
        min: 0.1,
        max: 5,
        step: 0.05,
        locked,
        summaryEl,
        format: (v) => v.toFixed(2),
        get: () => local.gamma,
        set: (i, v) => {
          local.gamma = v;
          if (i.kind === "levels") i.params.gamma = v;
          syncHandles();
        },
      }),
      this.makeNumField({
        node,
        item,
        label: "White",
        min: 2,
        max: 255,
        locked,
        summaryEl,
        get: () => local.inWhite,
        set: (i, v) => {
          local.inWhite = Math.max(local.inBlack + 2, v);
          if (i.kind === "levels") i.params.inWhite = local.inWhite;
          syncHandles();
        },
      })
    );

    const outRow = document.createElement("div");
    outRow.className = "pryma-levels-nums";
    outRow.append(
      this.makeNumField({
        node,
        item,
        label: "Black",
        min: 0,
        max: 255,
        locked,
        summaryEl,
        get: () => local.outBlack,
        set: (i, v) => {
          local.outBlack = v;
          if (i.kind === "levels") i.params.outBlack = v;
          syncHandles();
        },
      }),
      this.makeNumField({
        node,
        item,
        label: "White",
        min: 0,
        max: 255,
        locked,
        summaryEl,
        get: () => local.outWhite,
        set: (i, v) => {
          local.outWhite = v;
          if (i.kind === "levels") i.params.outWhite = v;
          syncHandles();
        },
      })
    );

    body.append(inRow, outputTitle, outBarWrap, outRow);
  }

  private buildHsbBody(
    body: HTMLElement,
    node: DocumentNode,
    item: Extract<LayerFxItem, { kind: "hsb" }>,
    locked: boolean,
    summaryEl: HTMLElement
  ): void {
    body.append(
      this.makeRangeRow({
        node,
        item,
        label: "Hue",
        min: -180,
        max: 180,
        locked,
        summaryEl,
        rangeClass: "is-hue",
        get: (i) => (i.kind === "hsb" ? i.params.hue : 0),
        set: (i, v) => {
          if (i.kind === "hsb") i.params.hue = v;
        },
      }),
      this.makeRangeRow({
        node,
        item,
        label: "Saturation",
        min: -100,
        max: 100,
        locked,
        summaryEl,
        rangeClass: "is-sat",
        get: (i) => (i.kind === "hsb" ? i.params.saturation : 0),
        set: (i, v) => {
          if (i.kind === "hsb") i.params.saturation = v;
        },
      }),
      this.makeRangeRow({
        node,
        item,
        label: "Brightness",
        min: -100,
        max: 100,
        locked,
        summaryEl,
        rangeClass: "is-bri",
        get: (i) => (i.kind === "hsb" ? i.params.brightness : 0),
        set: (i, v) => {
          if (i.kind === "hsb") i.params.brightness = v;
        },
      })
    );
  }

  private buildGradientMapBody(
    body: HTMLElement,
    node: DocumentNode,
    item: Extract<LayerFxItem, { kind: "gradient-map" }>,
    locked: boolean,
    summaryEl: HTMLElement
  ): void {
    let working: GradientMapEffect = {
      ...item.params,
      stops: item.params.stops.map((s) => ({ ...s })),
    };
    let selIdx = Math.min(
      working.stops.length - 1,
      Math.max(0, this.selectedGradStop.get(item.id) ?? 0)
    );

    const barLabel = document.createElement("div");
    barLabel.className = "pryma-levels-section-label";
    barLabel.textContent = "Gradient Stops (click bar to add)";
    body.appendChild(barLabel);

    const barWrap = document.createElement("div");
    barWrap.className = "pryma-gradmap-bar-wrap";
    const barEl = document.createElement("canvas");
    barEl.width = 256;
    barEl.height = 1;
    barEl.className = "pryma-gradmap-bar";
    const stopsHost = document.createElement("div");
    stopsHost.className = "pryma-gradmap-stops";
    barWrap.append(barEl, stopsHost);
    body.appendChild(barWrap);

    const renderBarPreview = (): void => {
      const ctx = barEl.getContext("2d");
      if (!ctx) return;
      const img = ctx.createImageData(256, 1);
      const out32 = new Uint32Array(img.data.buffer);
      const steps =
        working.steps && working.steps >= 2
          ? Math.max(2, Math.min(32, Math.round(working.steps)))
          : 0;
      const artistic = Boolean(working.artistic);
      const hueShift = working.hueShift ?? 0;
      for (let x = 0; x < 256; x++) {
        let t = x / 255;
        if (steps >= 2) {
          t = Math.round(t * (steps - 1)) / (steps - 1);
        }
        out32[x] = sampleGradientMapColor(working.stops, t, artistic, hueShift);
      }
      ctx.putImageData(img, 0, 0);
    };

    const stopRow = document.createElement("div");
    stopRow.className = "pryma-gradmap-stop-row";

    const swatchBtn = document.createElement("button");
    swatchBtn.type = "button";
    swatchBtn.className = "pryma-gradmap-swatch";
    swatchBtn.disabled = locked;
    swatchBtn.title = "Pick selected stop color";

    const posGroup = document.createElement("div");
    posGroup.className = "pryma-option-group";
    const posLbl = document.createElement("span");
    posLbl.className = "pryma-option-label";
    posLbl.textContent = "Pos %";
    const posInput = document.createElement("input");
    posInput.type = "number";
    posInput.min = "0";
    posInput.max = "100";
    posInput.disabled = locked;
    posInput.className = "pryma-option-input pryma-levels-num-input";
    if (!locked) attachLabelScrub(posLbl, posInput, { dispatchChangeLive: false });
    posGroup.append(posLbl, posInput);

    const delStopBtn = document.createElement("button");
    delStopBtn.type = "button";
    delStopBtn.className = "pryma-btn-compact";
    delStopBtn.textContent = "Remove";
    delStopBtn.title = "Remove selected stop";

    const revBtn = document.createElement("button");
    revBtn.type = "button";
    revBtn.className = "pryma-btn-compact";
    revBtn.textContent = "Reverse";
    revBtn.title = "Reverse gradient direction";
    revBtn.disabled = locked;

    stopRow.append(swatchBtn, posGroup, delStopBtn, revBtn);
    body.appendChild(stopRow);

    // Blend Mode + Opacity row
    const mixRow = document.createElement("div");
    mixRow.className = "pryma-gradmap-mix-row";
    const blendSelect = createSelectDropdown<BlendMode>({
      className: "pryma-layers-select pryma-gradmap-blend-select",
      items: FX_BLEND_MODES.map((m) => ({ value: m, label: BLEND_MODE_LABELS[m] })),
      value: working.blendMode,
      onChange: (m) => {
        if (locked) return;
        const beforeFx = cloneFxList(getNodeFxList(node));
        const res = this.mutateSingleItem(node, item.id, (target) => {
          if (target.kind === "gradient-map") target.params.blendMode = m;
        });
        if (res) {
          this.commitSingleMutation(node, "Change Blend Mode", beforeFx, res);
        }
      },
    });
    mixRow.append(
      blendSelect.element,
      this.makeNumField({
        node,
        item,
        label: "Opacity",
        min: 0,
        max: 100,
        locked,
        summaryEl,
        get: (i) => (i.kind === "gradient-map" ? i.params.opacity : 100),
        set: (i, v) => {
          working.opacity = v;
          if (i.kind === "gradient-map") i.params.opacity = v;
        },
      })
    );
    body.appendChild(mixRow);

    // Pixel Ramp row (Steps + OKLCH + Dither)
    const pixelLabel = document.createElement("div");
    pixelLabel.className = "pryma-levels-section-label";
    pixelLabel.textContent = "Pixel Ramp";
    body.appendChild(pixelLabel);

    const pixelRow = document.createElement("div");
    pixelRow.className = "pryma-gradmap-pixel-row";

    const stepsInput = document.createElement("input");
    stepsInput.type = "number";
    stepsInput.min = "2";
    stepsInput.max = "32";
    stepsInput.className = "pryma-option-input pryma-levels-num-input";
    stepsInput.value = String(working.steps && working.steps >= 2 ? working.steps : 6);

    const stepToggle = createToggleSwitch({
      label: "Steps",
      checked: Boolean(working.steps && working.steps >= 2),
      onChange: (checked) => {
        if (locked) return;
        const nextSteps = checked
          ? Math.max(2, Math.min(32, Number(stepsInput.value) || 6))
          : 0;
        const beforeFx = cloneFxList(getNodeFxList(node));
        working.steps = nextSteps;
        const res = this.mutateSingleItem(node, item.id, (target) => {
          if (target.kind === "gradient-map") target.params.steps = nextSteps;
        });
        if (res) {
          this.commitSingleMutation(node, "Toggle Gradient Steps", beforeFx, res);
        }
      },
    });
    stepToggle.setDisabled(locked);

    const okSwitch = createToggleSwitch({
      label: "OKLCH",
      checked: Boolean(working.artistic),
      title: "Interpolate colors in OKLCH space for richer, non-linear artistic ramps",
      onChange: (checked) => {
        if (locked) return;
        const beforeFx = cloneFxList(getNodeFxList(node));
        working.artistic = checked;
        const res = this.mutateSingleItem(node, item.id, (target) => {
          if (target.kind === "gradient-map") target.params.artistic = checked;
        });
        if (res) {
          this.commitSingleMutation(node, "Toggle OKLCH", beforeFx, res);
        }
      },
    });
    okSwitch.setDisabled(locked);

    const ditherSelect = createSelectDropdown<GradientMapDither>({
      className: "pryma-layers-select pryma-gradmap-dither-select",
      items: [
        { value: "none", label: "No Dither" },
        { value: "bayer2", label: "Bayer 2×2" },
        { value: "bayer4", label: "Bayer 4×4" },
      ],
      value: working.dither ?? "none",
      onChange: (d) => {
        if (locked) return;
        const beforeFx = cloneFxList(getNodeFxList(node));
        working.dither = d;
        const res = this.mutateSingleItem(node, item.id, (target) => {
          if (target.kind === "gradient-map") target.params.dither = d;
        });
        if (res) {
          this.commitSingleMutation(node, "Change Dither", beforeFx, res);
        }
      },
    });

    const steppedOn = Boolean(working.steps && working.steps >= 2);
    stepsInput.disabled = locked || !steppedOn;
    ditherSelect.setDisabled(locked || !steppedOn);

    stepsInput.addEventListener("input", () => {
      const n = Math.max(2, Math.min(32, Math.round(Number(stepsInput.value) || 2)));
      working.steps = n;
      renderBarPreview();
      this.beginPendingEdit(node, "Edit Gradient Steps");
      const res = this.mutateSingleItem(node, item.id, (target) => {
        if (target.kind === "gradient-map") target.params.steps = n;
      });
      if (res) this.previewFxList(node.id, res.nextList, summaryEl, res.nextItem);
    });
    stepsInput.addEventListener("change", () => {
      const n = Math.max(2, Math.min(32, Math.round(Number(stepsInput.value) || 2)));
      working.steps = n;
      stepsInput.value = String(n);
      renderBarPreview();
      this.beginPendingEdit(node, "Edit Gradient Steps");
      const res = this.mutateSingleItem(node, item.id, (target) => {
        if (target.kind === "gradient-map") target.params.steps = n;
      });
      if (res) {
        this.previewFxList(node.id, res.nextList, summaryEl, res.nextItem);
        this.commitPendingEdit(node.id, res.nextList);
      }
    });

    pixelRow.append(stepToggle.row, stepsInput, okSwitch.row, ditherSelect.element);
    body.appendChild(pixelRow);

    // Hue Shift (Shadow -> Light) bar with diamond handle
    const hueHeader = document.createElement("div");
    hueHeader.className = "pryma-levels-nums";
    const hueLbl = document.createElement("span");
    hueLbl.className = "pryma-levels-section-label";
    hueLbl.textContent = "Hue Shift (Shadow → Light)";
    const hueInput = document.createElement("input");
    hueInput.type = "number";
    hueInput.min = "-90";
    hueInput.max = "90";
    hueInput.disabled = locked;
    hueInput.className = "pryma-option-input pryma-levels-num-input";
    hueInput.value = String(working.hueShift ?? 0);
    if (!locked) attachLabelScrub(hueLbl, hueInput, { dispatchChangeLive: false });
    hueHeader.append(hueLbl, hueInput);
    body.appendChild(hueHeader);

    const hueBarWrap = document.createElement("div");
    hueBarWrap.className = "pryma-levels-bar-wrap";
    const hueBar = document.createElement("div");
    hueBar.className = "pryma-levels-bar is-gradmap-hue";
    const hueHandle = document.createElement("div");
    hueHandle.className = "pryma-levels-handle is-gamma";
    hueHandle.style.left = `${(((working.hueShift ?? 0) + 90) / 180) * 100}%`;
    hueBar.appendChild(hueHandle);
    hueBarWrap.appendChild(hueBar);
    body.appendChild(hueBarWrap);

    const applyHueLive = (deg: number) => {
      working.hueShift = deg;
      hueInput.value = String(deg);
      hueHandle.style.left = `${((deg + 90) / 180) * 100}%`;
      renderBarPreview();
      this.beginPendingEdit(node, "Edit Hue Shift");
      const res = this.mutateSingleItem(node, item.id, (target) => {
        if (target.kind === "gradient-map") target.params.hueShift = deg;
      });
      if (res) {
        this.previewFxList(node.id, res.nextList, summaryEl, res.nextItem);
      }
      return res;
    };

    if (!locked) {
      hueBarWrap.addEventListener("pointerdown", (e) => {
        if (e.button !== 0) return;
        e.preventDefault();
        e.stopPropagation();
        const unlock = lockEwResizeCursor();
        let lastRes: { nextList: LayerFxItem[]; nextItem: LayerFxItem } | null = null;
        const updateAt = (clientX: number) => {
          const rect = hueBar.getBoundingClientRect();
          const t = Math.max(0, Math.min(1, (clientX - rect.left) / Math.max(1, rect.width)));
          lastRes = applyHueLive(Math.round(t * 180 - 90));
        };
        updateAt(e.clientX);
        const onMove = (ev: PointerEvent) => updateAt(ev.clientX);
        const onUp = () => {
          window.removeEventListener("pointermove", onMove);
          window.removeEventListener("pointerup", onUp);
          unlock();
          if (lastRes) this.commitPendingEdit(node.id, lastRes.nextList);
          else this.pendingEdit = null;
        };
        window.addEventListener("pointermove", onMove);
        window.addEventListener("pointerup", onUp);
      });
    }

    hueInput.addEventListener("input", () => {
      const deg = Math.max(-90, Math.min(90, Math.round(Number(hueInput.value) || 0)));
      applyHueLive(deg);
    });
    hueInput.addEventListener("change", () => {
      const deg = Math.max(-90, Math.min(90, Math.round(Number(hueInput.value) || 0)));
      const res = applyHueLive(deg);
      if (res) this.commitPendingEdit(node.id, res.nextList);
    });

    // Visual gradient swatch presets (5-column grid)
    const presetsRow = document.createElement("div");
    presetsRow.className = "pryma-gradmap-presets";
    for (const preset of GRAD_MAP_PRESETS) {
      const btn = document.createElement("button");
      btn.type = "button";
      btn.className = "pryma-gradmap-preset";
      btn.title = preset.label;
      btn.style.background = stopsToCssGradient(preset.stops);
      btn.disabled = locked;
      btn.addEventListener("click", () => {
        const beforeFx = cloneFxList(getNodeFxList(node));
        this.selectedGradStop.set(item.id, 0);
        const res = this.mutateSingleItem(node, item.id, (target) => {
          if (target.kind === "gradient-map") {
            target.params.stops = preset.stops.map((s) => ({ ...s }));
          }
        });
        if (res) {
          this.commitSingleMutation(node, `Preset ${preset.label}`, beforeFx, res);
        }
      });
      presetsRow.appendChild(btn);
    }
    body.appendChild(presetsRow);

    const renderStops = () => {
      renderBarPreview();
      stopsHost.innerHTML = "";
      working.stops.forEach((stop, idx) => {
        const dot = document.createElement("button");
        dot.type = "button";
        dot.className =
          idx === selIdx ? "pryma-gradmap-stop is-selected" : "pryma-gradmap-stop";
        dot.style.left = `${(stop.position * 100).toFixed(2)}%`;
        dot.style.backgroundColor = packedToHex(stop.color);
        dot.title = `Stop ${Math.round(stop.position * 100)}% (drag down to remove)`;

        dot.addEventListener("pointerdown", (e) => {
          if (e.button !== 0 || locked) return;
          e.preventDefault();
          e.stopPropagation();
          selIdx = idx;
          this.selectedGradStop.set(item.id, selIdx);
          renderStops();
          this.beginPendingEdit(node, "Edit Gradient Map");
          let lastRes: { nextList: LayerFxItem[]; nextItem: LayerFxItem } | null = null;
          let removed = false;
          const startY = e.clientY;
          const onMove = (ev: PointerEvent) => {
            const rect = barEl.getBoundingClientRect();
            if (working.stops.length > 2 && ev.clientY - startY > 36) {
              removed = true;
              dot.style.opacity = "0.25";
              return;
            }
            removed = false;
            dot.style.opacity = "1";
            const pos = Math.max(0, Math.min(1, (ev.clientX - rect.left) / Math.max(1, rect.width)));
            working.stops[selIdx].position = pos;
            dot.style.left = `${(pos * 100).toFixed(2)}%`;
            posInput.value = String(Math.round(pos * 100));
            renderBarPreview();
            const res = this.mutateSingleItem(node, item.id, (target) => {
              if (target.kind === "gradient-map") {
                target.params.stops = working.stops.map((s) => ({ ...s }));
              }
            });
            if (res) {
              lastRes = res;
              this.previewFxList(node.id, res.nextList, summaryEl, res.nextItem);
            }
          };
          const onUp = () => {
            window.removeEventListener("pointermove", onMove);
            window.removeEventListener("pointerup", onUp);
            if (removed && working.stops.length > 2) {
              working.stops.splice(selIdx, 1);
              selIdx = Math.max(0, selIdx - 1);
              this.selectedGradStop.set(item.id, selIdx);
              const res = this.mutateSingleItem(node, item.id, (target) => {
                if (target.kind === "gradient-map") {
                  target.params.stops = working.stops.map((s) => ({ ...s }));
                }
              });
              if (res) {
                lastRes = res;
                this.previewFxList(node.id, res.nextList, summaryEl, res.nextItem);
              }
              renderStops();
            }
            if (lastRes) {
              this.commitPendingEdit(node.id, lastRes.nextList);
            } else {
              this.pendingEdit = null;
            }
          };
          window.addEventListener("pointermove", onMove);
          window.addEventListener("pointerup", onUp);
        });
        stopsHost.appendChild(dot);
      });
      const sel = working.stops[selIdx];
      if (sel) {
        swatchBtn.style.backgroundColor = packedToHex(sel.color);
        posInput.value = String(Math.round(sel.position * 100));
      }
      delStopBtn.disabled = locked || working.stops.length <= 2;
    };

    barEl.addEventListener("pointerdown", (e) => {
      if (locked) return;
      e.stopPropagation();
      const rect = barEl.getBoundingClientRect();
      const pos = Math.max(0, Math.min(1, (e.clientX - rect.left) / Math.max(1, rect.width)));
      const sampledColor = sampleGradientMapColor(
        working.stops,
        pos,
        Boolean(working.artistic),
        0
      );
      const beforeFx = cloneFxList(getNodeFxList(node));
      working.stops.push({ position: pos, color: sampledColor });
      selIdx = working.stops.length - 1;
      this.selectedGradStop.set(item.id, selIdx);
      const res = this.mutateSingleItem(node, item.id, (target) => {
        if (target.kind === "gradient-map") {
          target.params.stops = working.stops.map((s) => ({ ...s }));
        }
      });
      if (res) {
        this.commitSingleMutation(node, "Add Gradient Stop", beforeFx, res);
      }
    });

    swatchBtn.addEventListener("click", () => {
      const sel = working.stops[selIdx];
      if (!sel) return;
      this.pickColorForFx(
        node,
        item.id,
        `Stop Color (${Math.round(sel.position * 100)}%)`,
        sel.color,
        (target, col) => {
          if (target.kind === "gradient-map" && target.params.stops[selIdx]) {
            target.params.stops[selIdx].color = col;
            working.stops[selIdx].color = col;
            renderBarPreview();
          }
        },
        swatchBtn,
        summaryEl
      );
    });

    posInput.addEventListener("input", () => {
      const pct = Math.max(0, Math.min(100, Number(posInput.value) || 0));
      working.stops[selIdx].position = pct / 100;
      renderStops();
      this.beginPendingEdit(node, "Move Gradient Stop");
      const res = this.mutateSingleItem(node, item.id, (target) => {
        if (target.kind === "gradient-map") {
          target.params.stops = working.stops.map((s) => ({ ...s }));
        }
      });
      if (res) this.previewFxList(node.id, res.nextList, summaryEl, res.nextItem);
    });
    posInput.addEventListener("change", () => {
      const pct = Math.max(0, Math.min(100, Number(posInput.value) || 0));
      working.stops[selIdx].position = pct / 100;
      this.beginPendingEdit(node, "Move Gradient Stop");
      const res = this.mutateSingleItem(node, item.id, (target) => {
        if (target.kind === "gradient-map") {
          target.params.stops = working.stops.map((s) => ({ ...s }));
        }
      });
      if (res) {
        this.previewFxList(node.id, res.nextList, summaryEl, res.nextItem);
        this.commitPendingEdit(node.id, res.nextList);
      }
    });

    revBtn.addEventListener("click", () => {
      const beforeFx = cloneFxList(getNodeFxList(node));
      working.stops = working.stops.map((s) => ({
        ...s,
        position: Math.max(0, Math.min(1, 1 - s.position)),
      }));
      const res = this.mutateSingleItem(node, item.id, (target) => {
        if (target.kind === "gradient-map") {
          target.params.stops = working.stops.map((s) => ({ ...s }));
        }
      });
      if (res) {
        this.commitSingleMutation(node, "Reverse Gradient Map", beforeFx, res);
      }
    });

    delStopBtn.addEventListener("click", () => {
      if (working.stops.length <= 2) return;
      const beforeFx = cloneFxList(getNodeFxList(node));
      working.stops.splice(selIdx, 1);
      selIdx = Math.max(0, selIdx - 1);
      this.selectedGradStop.set(item.id, selIdx);
      const res = this.mutateSingleItem(node, item.id, (target) => {
        if (target.kind === "gradient-map") {
          target.params.stops = working.stops.map((s) => ({ ...s }));
        }
      });
      if (res) {
        this.commitSingleMutation(node, "Remove Gradient Stop", beforeFx, res);
      }
    });

    renderStops();
  }

  private buildOutlineBody(
    body: HTMLElement,
    node: DocumentNode,
    item: Extract<LayerFxItem, { kind: "outline" }>,
    locked: boolean,
    summaryEl: HTMLElement
  ): void {
    // --- Stroke (Position, Pixel Mode, Corners, Size, Blending) ---
    const strokeLabel = document.createElement("div");
    strokeLabel.className = "pryma-levels-section-label";
    strokeLabel.textContent = "Stroke";
    body.appendChild(strokeLabel);

    const row1 = document.createElement("div");
    row1.className = "pryma-filter-opt-row";
    const posSelect = createSelectDropdown<OutlinePosition>({
      className: "pryma-layers-select pryma-gradmap-blend-select",
      items: [
        { value: "outside", label: "Outside" },
        { value: "inside", label: "Inside" },
      ],
      value: item.params.position === "inside" ? "inside" : "outside",
      onChange: (pos) => {
        if (locked) return;
        const beforeFx = cloneFxList(getNodeFxList(node));
        const res = this.mutateSingleItem(node, item.id, (target) => {
          if (target.kind === "outline") target.params.position = pos;
        });
        if (res) {
          this.commitSingleMutation(node, "Outline Position", beforeFx, res);
        }
      },
    });
    const modeSelect = createSelectDropdown<OutlinePixelMode>({
      className: "pryma-layers-select pryma-gradmap-dither-select",
      items: [
        { value: "crisp", label: "Crisp" },
        { value: "smooth", label: "Smooth" },
      ],
      value: item.params.pixelMode,
      onChange: (pm) => {
        if (locked) return;
        const beforeFx = cloneFxList(getNodeFxList(node));
        const res = this.mutateSingleItem(node, item.id, (target) => {
          if (target.kind === "outline") target.params.pixelMode = pm;
        });
        if (res) {
          this.commitSingleMutation(node, "Outline Mode", beforeFx, res);
        }
      },
    });
    row1.append(posSelect.element, modeSelect.element);
    body.appendChild(row1);

    const cornerRow = document.createElement("div");
    cornerRow.className = "pryma-fx-hub-card-color-row";
    const cornerLbl = document.createElement("span");
    cornerLbl.className = "pryma-option-label";
    cornerLbl.textContent = "Corners";
    const cornerSelect = createSelectDropdown<OutlineCornerMode>({
      className: "pryma-layers-select pryma-gradmap-blend-select",
      items: [
        { value: "round", label: "Round" },
        { value: "sharp", label: "Sharp" },
        { value: "smart", label: "Smart 90°" },
      ],
      value: item.params.corners ?? "round",
      onChange: (corners) => {
        if (locked) return;
        const beforeFx = cloneFxList(getNodeFxList(node));
        const res = this.mutateSingleItem(node, item.id, (target) => {
          if (target.kind === "outline") target.params.corners = corners;
        });
        if (res) {
          summaryEl.textContent = getFxSummary(res.nextItem);
          this.commitSingleMutation(node, "Outline Corners", beforeFx, res);
        }
      },
    });
    cornerRow.append(cornerLbl, cornerSelect.element);
    body.appendChild(cornerRow);

    body.appendChild(
      this.makeRangeRow({
        node,
        item,
        label: "Size (px)",
        min: 1,
        max: 32,
        locked,
        summaryEl,
        get: (i) => (i.kind === "outline" ? i.params.size : 1),
        set: (i, v) => {
          if (i.kind === "outline") i.params.size = v;
        },
      })
    );

    const mixRow = document.createElement("div");
    mixRow.className = "pryma-gradmap-mix-row";
    const blendSelect = createSelectDropdown<BlendMode>({
      className: "pryma-layers-select pryma-gradmap-blend-select",
      items: FX_BLEND_MODES.map((m) => ({ value: m, label: BLEND_MODE_LABELS[m] })),
      value: item.params.blendMode ?? "normal",
      onChange: (m) => {
        if (locked) return;
        const beforeFx = cloneFxList(getNodeFxList(node));
        const res = this.mutateSingleItem(node, item.id, (target) => {
          if (target.kind === "outline") target.params.blendMode = m;
        });
        if (res) {
          this.commitSingleMutation(node, "Outline Blend Mode", beforeFx, res);
        }
      },
    });
    mixRow.append(
      blendSelect.element,
      this.makeNumField({
        node,
        item,
        label: "Opacity",
        min: 0,
        max: 100,
        locked,
        summaryEl,
        get: (i) => (i.kind === "outline" ? i.params.opacity : 100),
        set: (i, v) => {
          if (i.kind === "outline") i.params.opacity = v;
        },
      })
    );
    body.appendChild(mixRow);

    // --- Color (Solid | Adaptive) ---
    const colorHeader = document.createElement("div");
    colorHeader.className = "pryma-levels-section-label";
    colorHeader.textContent = "Color";
    body.appendChild(colorHeader);

    const isAdaptiveMode = item.params.colorMode === "adaptive";
    const colorRow = document.createElement("div");
    colorRow.className = "pryma-fx-hub-card-color-row";
    colorRow.style.display = isAdaptiveMode ? "none" : "";
    const colorLbl = document.createElement("span");
    colorLbl.className = "pryma-option-label";
    colorLbl.textContent = "Color";
    const swatch = document.createElement("button");
    swatch.type = "button";
    swatch.className = "pryma-gradmap-swatch";
    swatch.style.backgroundColor = packedToHex(item.params.color);
    swatch.disabled = locked;
    swatch.addEventListener("click", () => {
      this.pickColorForFx(
        node,
        item.id,
        "Outline Color",
        item.params.color,
        (target, col) => {
          if (target.kind === "outline") target.params.color = col;
        },
        swatch,
        summaryEl
      );
    });
    colorRow.append(colorLbl, swatch);

    const adaptPaletteVal: OutlineAdaptPalette = item.params.adaptPalette ?? "auto";
    const isAutoPalette = adaptPaletteVal === "auto";
    const autoOnlyWrap = document.createElement("div");
    autoOnlyWrap.style.display = isAutoPalette ? "flex" : "none";
    autoOnlyWrap.style.flexDirection = "column";
    autoOnlyWrap.style.gap = "6px";
    autoOnlyWrap.append(
      this.makeRangeRow({
        node,
        item,
        label: "Colors",
        min: 1,
        max: 16,
        locked,
        summaryEl,
        get: (i) => (i.kind === "outline" ? (i.params.adaptColors ?? 4) : 4),
        set: (i, v) => {
          if (i.kind === "outline") i.params.adaptColors = v;
        },
      }),
      this.makeRangeRow({
        node,
        item,
        label: "Group Tone (%)",
        min: 0,
        max: 100,
        locked,
        summaryEl,
        get: (i) => (i.kind === "outline" ? (i.params.adaptGroup ?? 60) : 60),
        set: (i, v) => {
          if (i.kind === "outline") i.params.adaptGroup = v;
        },
      })
    );

    const paletteRow = document.createElement("div");
    paletteRow.className = "pryma-fx-hub-card-color-row";
    const paletteLbl = document.createElement("span");
    paletteLbl.className = "pryma-option-label";
    paletteLbl.textContent = "Palette";
    const paletteSelect = createSelectDropdown<OutlineAdaptPalette>({
      className: "pryma-layers-select pryma-gradmap-blend-select",
      items: [
        { value: "auto", label: "Auto (Cluster)" },
        { value: "p2", label: "2 Colors" },
        { value: "p4", label: "4 Colors" },
        { value: "p12", label: "12 Colors" },
        { value: "p24", label: "24 Colors" },
        { value: "p32", label: "32 Colors" },
      ],
      value: adaptPaletteVal,
      onChange: (pal) => {
        if (locked) return;
        autoOnlyWrap.style.display = pal === "auto" ? "flex" : "none";
        const beforeFx = cloneFxList(getNodeFxList(node));
        const res = this.mutateSingleItem(node, item.id, (target) => {
          if (target.kind === "outline") target.params.adaptPalette = pal;
        });
        if (res) {
          summaryEl.textContent = getFxSummary(res.nextItem);
          this.commitSingleMutation(node, "Outline Palette", beforeFx, res);
        }
      },
    });
    paletteRow.append(paletteLbl, paletteSelect.element);

    const adaptSection = document.createElement("div");
    adaptSection.style.display = isAdaptiveMode ? "flex" : "none";
    adaptSection.style.flexDirection = "column";
    adaptSection.style.gap = "6px";
    adaptSection.append(
      paletteRow,
      autoOnlyWrap,
      this.makeRangeRow({
        node,
        item,
        label: "Lightness (%)",
        min: -100,
        max: 50,
        locked,
        summaryEl,
        get: (i) => (i.kind === "outline" ? (i.params.adaptLightness ?? -55) : -55),
        set: (i, v) => {
          if (i.kind === "outline") i.params.adaptLightness = v;
        },
      }),
      this.makeRangeRow({
        node,
        item,
        label: "Contrast (%)",
        min: -100,
        max: 100,
        locked,
        summaryEl,
        get: (i) => (i.kind === "outline" ? (i.params.adaptContrast ?? 0) : 0),
        set: (i, v) => {
          if (i.kind === "outline") i.params.adaptContrast = v;
        },
      }),
      this.makeDiamondBarRow({
        node,
        item,
        label: "Hue Shift (°)",
        barClass: "is-gradmap-hue",
        min: -60,
        max: 60,
        locked,
        summaryEl,
        get: (i) => (i.kind === "outline" ? (i.params.adaptHueShift ?? 0) : 0),
        set: (i, v) => {
          if (i.kind === "outline") i.params.adaptHueShift = v;
        },
      }),
      this.makeDiamondBarRow({
        node,
        item,
        label: "Chroma (%)",
        barClass: "is-outline-chroma",
        min: -100,
        max: 100,
        locked,
        summaryEl,
        get: (i) => (i.kind === "outline" ? (i.params.adaptChroma ?? 15) : 15),
        set: (i, v) => {
          if (i.kind === "outline") i.params.adaptChroma = v;
        },
      })
    );

    const modeRow = document.createElement("div");
    modeRow.className = "pryma-style-seg";
    const solidBtn = document.createElement("button");
    solidBtn.type = "button";
    solidBtn.className = isAdaptiveMode ? "pryma-btn-compact" : "pryma-btn-compact is-active";
    solidBtn.textContent = "Solid";
    solidBtn.disabled = locked;
    const adaptBtn = document.createElement("button");
    adaptBtn.type = "button";
    adaptBtn.className = isAdaptiveMode ? "pryma-btn-compact is-active" : "pryma-btn-compact";
    adaptBtn.textContent = "Adaptive";
    adaptBtn.disabled = locked;

    const setMode = (nextMode: "solid" | "adaptive") => {
      if (locked) return;
      solidBtn.classList.toggle("is-active", nextMode === "solid");
      adaptBtn.classList.toggle("is-active", nextMode === "adaptive");
      colorRow.style.display = nextMode === "solid" ? "" : "none";
      adaptSection.style.display = nextMode === "adaptive" ? "flex" : "none";
      const beforeFx = cloneFxList(getNodeFxList(node));
      const res = this.mutateSingleItem(node, item.id, (target) => {
        if (target.kind === "outline") target.params.colorMode = nextMode;
      });
      if (res) {
        summaryEl.textContent = getFxSummary(res.nextItem);
        this.commitSingleMutation(node, "Outline Color Mode", beforeFx, res);
      }
    };
    solidBtn.addEventListener("click", () => setMode("solid"));
    adaptBtn.addEventListener("click", () => setMode("adaptive"));
    modeRow.append(solidBtn, adaptBtn);

    body.append(modeRow, colorRow, adaptSection);

    // --- Light & Hard Breaks ---
    const lightHeader = document.createElement("div");
    lightHeader.className = "pryma-levels-section-label";
    lightHeader.textContent = "Light & Breaks";
    body.appendChild(lightHeader);

    const lightDetails = document.createElement("div");
    lightDetails.style.display = item.params.lightEnabled ? "flex" : "none";
    lightDetails.style.flexDirection = "column";
    lightDetails.style.gap = "6px";

    const lightToggle = createToggleSwitch({
      label: "Directional Light",
      checked: Boolean(item.params.lightEnabled),
      onChange: (checked) => {
        if (locked) return;
        lightDetails.style.display = checked ? "flex" : "none";
        const beforeFx = cloneFxList(getNodeFxList(node));
        const res = this.mutateSingleItem(node, item.id, (target) => {
          if (target.kind === "outline") {
            target.params.lightEnabled = checked;
            if (checked && target.params.lightColor === undefined) {
              target.params.lightColor = packRgba(255, 230, 168, 255);
            }
          }
        });
        if (res) {
          summaryEl.textContent = getFxSummary(res.nextItem);
          this.commitSingleMutation(node, "Outline Light", beforeFx, res);
        }
      },
    });
    lightToggle.setDisabled(locked);
    body.appendChild(lightToggle.row);

    const lightColorRow = document.createElement("div");
    lightColorRow.className = "pryma-fx-hub-card-color-row";
    const lightColorLbl = document.createElement("span");
    lightColorLbl.className = "pryma-option-label";
    lightColorLbl.textContent = "Light Color";
    const lightSwatch = document.createElement("button");
    lightSwatch.type = "button";
    lightSwatch.className = "pryma-gradmap-swatch";
    lightSwatch.style.backgroundColor = packedToHex(
      item.params.lightColor ?? packRgba(255, 230, 168, 255)
    );
    lightSwatch.disabled = locked;
    lightSwatch.addEventListener("click", () => {
      this.pickColorForFx(
        node,
        item.id,
        "Outline Light Color",
        item.params.lightColor ?? packRgba(255, 230, 168, 255),
        (target, col) => {
          if (target.kind === "outline") target.params.lightColor = col;
        },
        lightSwatch,
        summaryEl
      );
    });
    lightColorRow.append(lightColorLbl, lightSwatch);

    lightDetails.append(
      lightColorRow,
      this.makeRangeRow({
        node,
        item,
        label: "Angle (°)",
        min: 0,
        max: 360,
        locked,
        summaryEl,
        get: (i) => (i.kind === "outline" ? (i.params.lightAngle ?? 225) : 225),
        set: (i, v) => {
          if (i.kind === "outline") i.params.lightAngle = v;
        },
      }),
      this.makeRangeRow({
        node,
        item,
        label: "Strength (%)",
        min: 0,
        max: 100,
        locked,
        summaryEl,
        get: (i) => (i.kind === "outline" ? (i.params.lightStrength ?? 60) : 60),
        set: (i, v) => {
          if (i.kind === "outline") i.params.lightStrength = v;
        },
      }),
      this.makeRangeRow({
        node,
        item,
        label: "Lit Break (%)",
        min: 0,
        max: 100,
        locked,
        summaryEl,
        get: (i) => (i.kind === "outline" ? (i.params.litBreak ?? 0) : 0),
        set: (i, v) => {
          if (i.kind === "outline") i.params.litBreak = v;
        },
      }),
      this.makeRangeRow({
        node,
        item,
        label: "Skip Highlights (%)",
        min: 0,
        max: 100,
        locked,
        summaryEl,
        get: (i) => (i.kind === "outline" ? (i.params.skipHighlights ?? 0) : 0),
        set: (i, v) => {
          if (i.kind === "outline") i.params.skipHighlights = v;
        },
      })
    );
    body.appendChild(lightDetails);
  }

  private buildOverlayBody(
    body: HTMLElement,
    node: DocumentNode,
    item: Extract<LayerFxItem, { kind: "overlay" }>,
    locked: boolean,
    summaryEl: HTMLElement
  ): void {
    const modeRow = document.createElement("div");
    modeRow.className = "pryma-style-seg";
    const solidBtn = document.createElement("button");
    solidBtn.type = "button";
    solidBtn.className =
      item.params.mode === "solid" ? "pryma-btn-compact is-active" : "pryma-btn-compact";
    solidBtn.textContent = "Solid";
    solidBtn.disabled = locked;
    const gradBtn = document.createElement("button");
    gradBtn.type = "button";
    gradBtn.className =
      item.params.mode === "gradient" ? "pryma-btn-compact is-active" : "pryma-btn-compact";
    gradBtn.textContent = "Gradient";
    gradBtn.disabled = locked;

    solidBtn.addEventListener("click", () => {
      const beforeFx = cloneFxList(getNodeFxList(node));
      const res = this.mutateSingleItem(node, item.id, (target) => {
        if (target.kind === "overlay") target.params.mode = "solid";
      });
      if (res) this.commitSingleMutation(node, "Overlay Solid", beforeFx, res);
    });
    gradBtn.addEventListener("click", () => {
      const beforeFx = cloneFxList(getNodeFxList(node));
      const res = this.mutateSingleItem(node, item.id, (target) => {
        if (target.kind === "overlay") {
          target.params.mode = "gradient";
          if (!target.params.stops || target.params.stops.length < 2) {
            target.params.stops = [
              { position: 0, color: target.params.color },
              { position: 1, color: packRgba(255, 255, 255, 255) },
            ];
          }
        }
      });
      if (res) this.commitSingleMutation(node, "Overlay Gradient", beforeFx, res);
    });
    modeRow.append(solidBtn, gradBtn);
    body.appendChild(modeRow);

    if (item.params.mode === "solid") {
      const row = document.createElement("div");
      row.className = "pryma-fx-hub-card-color-row";
      const lbl = document.createElement("span");
      lbl.className = "pryma-option-label";
      lbl.textContent = "Color";
      const swatch = document.createElement("button");
      swatch.type = "button";
      swatch.className = "pryma-gradmap-swatch";
      swatch.style.backgroundColor = packedToHex(item.params.color);
      swatch.disabled = locked;
      swatch.addEventListener("click", () => {
        this.pickColorForFx(
          node,
          item.id,
          "Overlay Color",
          item.params.color,
          (target, col) => {
            if (target.kind === "overlay") target.params.color = col;
          },
          swatch,
          summaryEl
        );
      });
      row.append(lbl, swatch);
      body.appendChild(row);
    } else {
      const gRow = document.createElement("div");
      gRow.className = "pryma-style-grad-wrap";
      const s0 = item.params.stops?.[0]?.color ?? item.params.color;
      const s1 = item.params.stops?.[1]?.color ?? packRgba(255, 255, 255, 255);
      const swA = document.createElement("button");
      swA.type = "button";
      swA.className = "pryma-gradmap-swatch";
      swA.style.backgroundColor = packedToHex(s0);
      swA.disabled = locked;
      swA.addEventListener("click", () => {
        this.pickColorForFx(
          node,
          item.id,
          "Start Color",
          s0,
          (target, col) => {
            if (target.kind === "overlay" && target.params.stops?.[0]) {
              target.params.stops[0].color = col;
            }
          },
          swA,
          summaryEl
        );
      });
      const swB = document.createElement("button");
      swB.type = "button";
      swB.className = "pryma-gradmap-swatch";
      swB.style.backgroundColor = packedToHex(s1);
      swB.disabled = locked;
      swB.addEventListener("click", () => {
        this.pickColorForFx(
          node,
          item.id,
          "End Color",
          s1,
          (target, col) => {
            if (target.kind === "overlay" && target.params.stops?.[1]) {
              target.params.stops[1].color = col;
            }
          },
          swB,
          summaryEl
        );
      });
      gRow.append(
        swA,
        swB,
        this.makeNumField({
          node,
          item,
          label: "Angle",
          min: 0,
          max: 360,
          locked,
          summaryEl,
          get: (i) => (i.kind === "overlay" ? i.params.angleDeg ?? 90 : 90),
          set: (i, v) => {
            if (i.kind === "overlay") i.params.angleDeg = v;
          },
        })
      );
      body.appendChild(gRow);
    }

    const mixRow = document.createElement("div");
    mixRow.className = "pryma-gradmap-mix-row";
    const blendSelect = createSelectDropdown<BlendMode>({
      className: "pryma-layers-select pryma-gradmap-blend-select",
      items: FX_BLEND_MODES.map((m) => ({ value: m, label: BLEND_MODE_LABELS[m] })),
      value: item.params.blendMode,
      onChange: (m) => {
        if (locked) return;
        const beforeFx = cloneFxList(getNodeFxList(node));
        const res = this.mutateSingleItem(node, item.id, (target) => {
          if (target.kind === "overlay") target.params.blendMode = m;
        });
        if (res) {
          this.commitSingleMutation(node, "Overlay Blend Mode", beforeFx, res);
        }
      },
    });
    mixRow.append(
      blendSelect.element,
      this.makeNumField({
        node,
        item,
        label: "Op",
        min: 0,
        max: 100,
        locked,
        summaryEl,
        get: (i) => (i.kind === "overlay" ? i.params.opacity : 100),
        set: (i, v) => {
          if (i.kind === "overlay") i.params.opacity = v;
        },
      })
    );
    body.appendChild(mixRow);
  }

  private buildShadowGlowBody(
    body: HTMLElement,
    node: DocumentNode,
    item: Extract<LayerFxItem, { kind: "shadow-glow" }>,
    locked: boolean,
    summaryEl: HTMLElement
  ): void {
    const presetRow = document.createElement("div");
    presetRow.className = "pryma-style-seg";
    const shBtn = document.createElement("button");
    shBtn.type = "button";
    shBtn.className = "pryma-btn-compact";
    shBtn.textContent = "Shadow";
    shBtn.disabled = locked;
    shBtn.addEventListener("click", () => {
      const beforeFx = cloneFxList(getNodeFxList(node));
      const res = this.mutateSingleItem(node, item.id, (target) => {
        if (target.kind === "shadow-glow") {
          target.params = {
            mode: "outer",
            color: packRgba(0, 0, 0, 255),
            offsetX: 2,
            offsetY: 2,
            blur: 0,
            spread: 0,
            opacity: 55,
            blendMode: "normal",
          };
        }
      });
      if (res) this.commitSingleMutation(node, "Shadow Preset", beforeFx, res);
    });

    const glBtn = document.createElement("button");
    glBtn.type = "button";
    glBtn.className = "pryma-btn-compact";
    glBtn.textContent = "Glow";
    glBtn.disabled = locked;
    glBtn.addEventListener("click", () => {
      const beforeFx = cloneFxList(getNodeFxList(node));
      const res = this.mutateSingleItem(node, item.id, (target) => {
        if (target.kind === "shadow-glow") {
          target.params = {
            mode: "outer",
            color: packRgba(96, 196, 255, 255),
            offsetX: 0,
            offsetY: 0,
            blur: 4,
            spread: 0,
            opacity: 85,
            blendMode: "screen",
          };
        }
      });
      if (res) this.commitSingleMutation(node, "Glow Preset", beforeFx, res);
    });
    presetRow.append(shBtn, glBtn);
    body.appendChild(presetRow);

    const topRow = document.createElement("div");
    topRow.className = "pryma-filter-opt-row";
    const modeSelect = createSelectDropdown<"outer" | "inner">({
      className: "pryma-layers-select pryma-gradmap-blend-select",
      items: [
        { value: "outer", label: "Outer" },
        { value: "inner", label: "Inner" },
      ],
      value: item.params.mode,
      onChange: (m) => {
        if (locked) return;
        const beforeFx = cloneFxList(getNodeFxList(node));
        const res = this.mutateSingleItem(node, item.id, (target) => {
          if (target.kind === "shadow-glow") target.params.mode = m;
        });
        if (res) {
          this.commitSingleMutation(node, "Shadow / Glow Mode", beforeFx, res);
        }
      },
    });
    const swatch = document.createElement("button");
    swatch.type = "button";
    swatch.className = "pryma-gradmap-swatch";
    swatch.style.backgroundColor = packedToHex(item.params.color);
    swatch.disabled = locked;
    swatch.addEventListener("click", () => {
      this.pickColorForFx(
        node,
        item.id,
        "Shadow / Glow Color",
        item.params.color,
        (target, col) => {
          if (target.kind === "shadow-glow") target.params.color = col;
        },
        swatch,
        summaryEl
      );
    });
    topRow.append(modeSelect.element, swatch);
    body.appendChild(topRow);

    const offsetRow = document.createElement("div");
    offsetRow.className = "pryma-filter-opt-row";
    offsetRow.append(
      this.makeNumField({
        node,
        item,
        label: "X",
        min: -64,
        max: 64,
        locked,
        summaryEl,
        get: (i) => (i.kind === "shadow-glow" ? i.params.offsetX : 0),
        set: (i, v) => {
          if (i.kind === "shadow-glow") i.params.offsetX = v;
        },
      }),
      this.makeNumField({
        node,
        item,
        label: "Y",
        min: -64,
        max: 64,
        locked,
        summaryEl,
        get: (i) => (i.kind === "shadow-glow" ? i.params.offsetY : 0),
        set: (i, v) => {
          if (i.kind === "shadow-glow") i.params.offsetY = v;
        },
      })
    );
    body.appendChild(offsetRow);

    body.append(
      this.makeRangeRow({
        node,
        item,
        label: "Blur",
        min: 0,
        max: 32,
        locked,
        summaryEl,
        get: (i) => (i.kind === "shadow-glow" ? i.params.blur : 0),
        set: (i, v) => {
          if (i.kind === "shadow-glow") i.params.blur = v;
        },
      }),
      this.makeRangeRow({
        node,
        item,
        label: "Spread",
        min: 0,
        max: 24,
        locked,
        summaryEl,
        get: (i) => (i.kind === "shadow-glow" ? i.params.spread : 0),
        set: (i, v) => {
          if (i.kind === "shadow-glow") i.params.spread = v;
        },
      })
    );

    const mixRow = document.createElement("div");
    mixRow.className = "pryma-gradmap-mix-row";
    const blendSelect = createSelectDropdown<BlendMode>({
      className: "pryma-layers-select pryma-gradmap-blend-select",
      items: FX_BLEND_MODES.map((m) => ({ value: m, label: BLEND_MODE_LABELS[m] })),
      value: item.params.blendMode,
      onChange: (m) => {
        if (locked) return;
        const beforeFx = cloneFxList(getNodeFxList(node));
        const res = this.mutateSingleItem(node, item.id, (target) => {
          if (target.kind === "shadow-glow") target.params.blendMode = m;
        });
        if (res) {
          this.commitSingleMutation(node, "Shadow / Glow Blend", beforeFx, res);
        }
      },
    });
    mixRow.append(
      blendSelect.element,
      this.makeNumField({
        node,
        item,
        label: "Op",
        min: 0,
        max: 100,
        locked,
        summaryEl,
        get: (i) => (i.kind === "shadow-glow" ? i.params.opacity : 100),
        set: (i, v) => {
          if (i.kind === "shadow-glow") i.params.opacity = v;
        },
      })
    );
    body.appendChild(mixRow);
  }
}

export function isNodeLevelsOrHsbDefault(node: Pick<DocumentNode, "levels" | "hsb">): boolean {
  return isDefaultLevels(node.levels) && isDefaultHsb(node.hsb);
}
