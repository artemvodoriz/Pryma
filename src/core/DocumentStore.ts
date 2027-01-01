import {
  evaluateTimelineOverrides,
  type TimelineNodeOverride,
} from "./timelineEval";
import { compositeNodeTree } from "./blendOps";
import {
  cloneSelectionLayerMasks,
  cloneSelectionOverscan,
  getLayerSelectionMask,
} from "./layerOverscan";
import { cloneExportCropZone, cloneExportZoneSettings } from "./exportCropZone";
import {
  cloneFxList,
  deriveLegacyAdjustmentsFromFx,
  upsertLegacyAdjustmentInFx,
} from "./fxOps";
import {
  createDefaultGoldenGuideSettings,
  normalizeGoldenGuideSettings,
} from "./goldenGuide";
import {
  normalizeTiledGridSize,
  normalizeTiledMode,
  normalizeTiledOpacity,
} from "./tiled";
import type { CommandManager, HistorySnapshot } from "./CommandManager";
import { EventBus } from "./EventBus";
import {
  computeHistoryStep,
  reconstructCommand,
  snapshotStateCache,
  type HistoryStateCache,
} from "./historySerializer";
import {
  cloneShapeLayerData,
  createDefaultShapeLayerData,
  isShapeLayer,
} from "./shapeMath";
import { isSmartObjectLayer } from "./smartObject";
import { rasterizeShapeLayerData } from "./shapeRasterizer";
import {
  cloneTextLayerData,
  createDefaultTextLayerData,
  isTextLayer,
} from "./textMath";
import { rasterizeTextLayerData } from "./textRasterizer";
import {
  DEFAULT_GUIDE_COLOR,
  MAX_COLOR_HISTORY,
  normalizeColorHistory,
  normalizeGridGuidelineDiag,
  normalizeGridGuidelineMode,
  normalizeGridGuidelineSteps,
  packRgba,
  type BlendMode,
  type Command,
  type DocumentNode,
  type DocumentState,
  type DocumentTabInfo,
  type ExportCropZone,
  type ExportZoneSettings,
  type FolderNode,
  type HsbEffect,
  type LayerFxItem,
  type LayerNode,
  type LevelsEffect,
  type MaskMode,
  type PackedColor,
  type Rect,
  type RulerSettings,
  type SmartObjectSource,
  type TimelineData,
  type TimelineLayerRole,
  type ViewportCamera,
} from "./types";

const DEFAULT_PRIMARY = packRgba(0, 0, 0, 255);
const DEFAULT_SECONDARY = packRgba(255, 255, 255, 255);

interface OpenTab {
  id: string;
  state: DocumentState;
  filePath: string | null;
  history: HistorySnapshot;
  dirty: boolean;
  smartParentTabId?: string | null;
  smartParentFilePath?: string | null;
  smartSourceId?: string | null;
}

/**
 * Central state store for open document tabs, node tree,
 * selection mask, and active colors. Starts with no open document (Gallery tab active).
 */
export class DocumentStore {
  private state: DocumentState;
  private selectedNodeIds: string[] = [];
  private tabs: OpenTab[] = [];
  private activeTabId: string | null = null;
  private layerCounter = 1;
  private folderCounter = 1;
  private isActivatingDocument = false;
  private historyCache: HistoryStateCache | null = null;

  constructor(
    private readonly events: EventBus,
    private readonly history: CommandManager
  ) {
    this.state = this.buildNewDocument(32, 32, "Untitled");
    this.history.bindDocumentHooks(
      (id, label) => {
        if (!this.activeTabId || this.history.getSerializedHistoryLimit() === 0) {
          return null;
        }
        if (!this.historyCache) {
          this.historyCache = snapshotStateCache(this.state);
        }
        const { step, nextCache } = computeHistoryStep(
          id,
          label,
          this.historyCache,
          this.state
        );
        this.historyCache = nextCache;
        return step;
      },
      () => {
        if (this.activeTabId && this.history.getSerializedHistoryLimit() > 0) {
          this.historyCache = snapshotStateCache(this.state, this.historyCache);
        } else {
          this.historyCache = null;
        }
      }
    );
    this.events.on("document:dirty", () => {
      this.markActiveDirty();
    });
  }

  hasActiveDocument(): boolean {
    return this.activeTabId !== null;
  }

  /**
   * Clears all recorded undo/redo history for the active document, resets the
   * serialized baseline cache to the current state, and marks the document dirty.
   */
  clearHistory(): void {
    if (!this.activeTabId) return;
    this.history.clear();
    this.historyCache =
      this.history.getSerializedHistoryLimit() > 0
        ? snapshotStateCache(this.state)
        : null;
    this.markDirty();
  }

  getActiveTabId(): string | null {
    return this.activeTabId;
  }

  getTabs(): DocumentTabInfo[] {
    return this.tabs.map((t) => ({
      id: t.id,
      name: t.state.name,
      filePath: t.filePath,
      tabColor: t.state.tabColor ?? null,
      dirty: t.dirty,
      smartParentTabId: t.smartParentTabId ?? null,
      smartParentFilePath: t.smartParentFilePath ?? null,
      smartSourceId: t.smartSourceId ?? null,
    }));
  }

  getTabById(tabId: string): DocumentTabInfo | null {
    const t = this.tabs.find((tab) => tab.id === tabId);
    if (!t) return null;
    return {
      id: t.id,
      name: t.state.name,
      filePath: t.filePath,
      tabColor: t.state.tabColor ?? null,
      dirty: t.dirty,
      smartParentTabId: t.smartParentTabId ?? null,
      smartParentFilePath: t.smartParentFilePath ?? null,
      smartSourceId: t.smartSourceId ?? null,
    };
  }

  getTabState(tabId: string): DocumentState | null {
    const t = this.tabs.find((tab) => tab.id === tabId);
    return t ? t.state : null;
  }

  getTabFilePath(tabId: string): string | null {
    const t = this.tabs.find((tab) => tab.id === tabId);
    return t ? t.filePath : null;
  }

  getAllOpenTabs(): Array<{
    id: string;
    state: DocumentState;
    filePath: string | null;
    dirty: boolean;
    smartParentTabId: string | null;
    smartSourceId: string | null;
  }> {
    return this.tabs.map((t) => ({
      id: t.id,
      state: t.state,
      filePath: t.filePath,
      dirty: t.dirty,
      smartParentTabId: t.smartParentTabId ?? null,
      smartSourceId: t.smartSourceId ?? null,
    }));
  }

  markTabDirty(tabId: string): void {
    const tab = this.tabs.find((t) => t.id === tabId);
    if (!tab || tab.dirty) return;
    tab.dirty = true;
    this.emitTabsChanged();
  }

  markTabSaved(tabId: string): void {
    const tab = this.tabs.find((t) => t.id === tabId);
    if (!tab || !tab.dirty) return;
    tab.dirty = false;
    this.emitTabsChanged();
  }

  /**
   * Appends an already-applied command onto another open tab's isolated history
   * stack (used when saving an embedded Smart Object back to its parent tab).
   */
  pushTabHistoryCommand(tabId: string, cmd: Command): void {
    const tab = this.tabs.find((t) => t.id === tabId);
    if (!tab) return;
    if (this.activeTabId === tabId) {
      this.history.execute(cmd);
      return;
    }
    const maxLen = this.maxHistoryStepsFallback();
    const stack = tab.history.stack.slice(0, tab.history.currentIndex + 1);
    stack.push(cmd);
    while (stack.length > maxLen) stack.shift();
    tab.history = {
      stack,
      currentIndex: stack.length - 1,
    };
  }

  private maxHistoryStepsFallback(): number {
    return 50;
  }

  findSmartObjectTab(parentTabId: string, sourceId: string): string | null {
    const found = this.tabs.find(
      (t) => t.smartParentTabId === parentTabId && t.smartSourceId === sourceId
    );
    return found ? found.id : null;
  }

  openSmartObjectTab(
    nextState: DocumentState,
    parentTabId: string | null,
    sourceId: string,
    title: string,
    parentFilePath: string | null = null
  ): string {
    if (parentTabId) {
      const existingId = this.findSmartObjectTab(parentTabId, sourceId);
      if (existingId) {
        this.switchTab(existingId);
        return existingId;
      }
    } else if (parentFilePath) {
      const existingStandalone = this.tabs.find(
        (t) =>
          t.smartParentFilePath === parentFilePath && t.smartSourceId === sourceId
      );
      if (existingStandalone) {
        this.switchTab(existingStandalone.id);
        return existingStandalone.id;
      }
    }

    this.saveCurrentTabSnapshot();
    this.history.clear();

    // Give the virtual tab its own unique ID while preserving the inner state ID on save
    const tabId = `smart:${parentTabId ?? parentFilePath ?? "standalone"}:${sourceId}`;
    nextState.name = title;

    const tab: OpenTab = {
      id: tabId,
      state: nextState,
      filePath: null,
      history: this.history.snapshot(),
      dirty: false,
      smartParentTabId: parentTabId,
      smartParentFilePath: parentFilePath,
      smartSourceId: sourceId,
    };
    this.tabs.push(tab);
    this.activeTabId = tab.id;
    this.state = nextState;
    this.historyCache =
      this.history.getSerializedHistoryLimit() > 0
        ? snapshotStateCache(this.state)
        : null;

    if (nextState.savedHistory && nextState.savedHistory.steps.length > 0) {
      const stack = nextState.savedHistory.steps.map((s) =>
        reconstructCommand(this, s)
      );
      this.history.restore({
        stack,
        currentIndex: nextState.savedHistory.index,
      });
      tab.history = this.history.snapshot();
      delete nextState.savedHistory;
    }

    this.emitTabsChanged();
    this.emitDocumentActivated();
    return tab.id;
  }

  getSmartSources(): Record<string, SmartObjectSource> {
    if (!this.state.smartSources) {
      this.state.smartSources = {};
    }
    return this.state.smartSources;
  }

  getSmartSource(sourceId: string): SmartObjectSource | undefined {
    return this.state.smartSources?.[sourceId];
  }

  setSmartSource(source: SmartObjectSource): void {
    if (!this.state.smartSources) {
      this.state.smartSources = {};
    }
    this.state.smartSources[source.id] = source;
  }

  deleteSmartSource(sourceId: string): void {
    if (!this.state.smartSources) return;
    delete this.state.smartSources[sourceId];
    if (Object.keys(this.state.smartSources).length === 0) {
      delete this.state.smartSources;
    }
  }

  markActiveDirty(): void {
    if (this.isActivatingDocument || !this.activeTabId) return;
    const tab = this.tabs.find((t) => t.id === this.activeTabId);
    if (!tab || tab.dirty) return;
    tab.dirty = true;
    this.emitTabsChanged();
  }

  markActiveSaved(): void {
    if (!this.activeTabId) return;
    const tab = this.tabs.find((t) => t.id === this.activeTabId);
    if (!tab || !tab.dirty) return;
    tab.dirty = false;
    this.emitTabsChanged();
  }

  setFullCanvasExport(settings: ExportZoneSettings | undefined): void {
    if (!this.activeTabId) return;
    this.state.fullCanvasExport = settings
      ? cloneExportZoneSettings(settings)
      : undefined;
    this.markActiveDirty();
    this.events.emit("export:changed", {});
  }

  getActiveFilePath(): string | null {
    if (!this.activeTabId) return null;
    const tab = this.tabs.find((t) => t.id === this.activeTabId);
    return tab ? tab.filePath : null;
  }

  setActiveFilePath(filePath: string | null): void {
    if (!this.activeTabId) return;
    const tab = this.tabs.find((t) => t.id === this.activeTabId);
    if (!tab) return;
    tab.filePath = filePath;
    if (filePath) {
      const base = this.extractFileName(filePath);
      if (base) {
        tab.state.name = base;
      }
    }
    this.emitTabsChanged();
  }

  setTabColor(tabId: string, color: string | null): void {
    const tab = this.tabs.find((t) => t.id === tabId);
    if (!tab) return;
    tab.state.tabColor = color;
    tab.dirty = true;
    this.emitTabsChanged();
  }

  findTabByFilePath(filePath: string): string | null {
    const found = this.tabs.find((t) => t.filePath === filePath);
    return found ? found.id : null;
  }

  getState(): DocumentState {
    return this.state;
  }

  createDocument(width: number, height: number, name = "Untitled"): DocumentState {
    this.saveCurrentTabSnapshot();
    this.layerCounter = 1;
    this.folderCounter = 1;
    const nextState = this.buildNewDocument(width, height, name);
    this.history.clear();

    const tab: OpenTab = {
      id: nextState.id,
      state: nextState,
      filePath: null,
      history: this.history.snapshot(),
      dirty: false,
    };
    this.tabs.push(tab);
    this.activeTabId = tab.id;
    this.state = nextState;
    this.historyCache =
      this.history.getSerializedHistoryLimit() > 0
        ? snapshotStateCache(this.state)
        : null;

    this.emitTabsChanged();
    this.emitDocumentActivated();
    return this.state;
  }

  loadDocument(
    nextState: DocumentState,
    filePath: string | null = null,
    initialDirty = false
  ): void {
    if (filePath) {
      const existingId = this.findTabByFilePath(filePath);
      if (existingId) {
        this.switchTab(existingId);
        return;
      }
      const fileName = this.extractFileName(filePath);
      if (fileName) {
        nextState.name = fileName;
      }
    }

    this.saveCurrentTabSnapshot();
    this.history.clear();

    const tab: OpenTab = {
      id: nextState.id,
      state: nextState,
      filePath,
      history: this.history.snapshot(),
      dirty: initialDirty,
    };
    this.tabs.push(tab);
    this.activeTabId = tab.id;
    this.state = nextState;
    this.historyCache =
      this.history.getSerializedHistoryLimit() > 0
        ? snapshotStateCache(this.state)
        : null;

    if (nextState.savedHistory && nextState.savedHistory.steps.length > 0) {
      const stack = nextState.savedHistory.steps.map((s) =>
        reconstructCommand(this, s)
      );
      this.history.restore({
        stack,
        currentIndex: nextState.savedHistory.index,
      });
      tab.history = this.history.snapshot();
      delete nextState.savedHistory;
    }

    this.emitTabsChanged();
    this.emitDocumentActivated();
  }

  switchTab(tabId: string | null): void {
    if (tabId === this.activeTabId) return;
    this.saveCurrentTabSnapshot();

    if (tabId === null) {
      this.activeTabId = null;
      this.emitTabsChanged();
      return;
    }

    const target = this.tabs.find((t) => t.id === tabId);
    if (!target) return;

    this.activeTabId = target.id;
    this.state = target.state;
    this.history.restore(target.history);
    this.historyCache =
      this.history.getSerializedHistoryLimit() > 0
        ? snapshotStateCache(this.state)
        : null;

    this.emitTabsChanged();
    this.emitDocumentActivated();
  }

  closeTab(tabId: string): void {
    const idx = this.tabs.findIndex((t) => t.id === tabId);
    if (idx === -1) return;

    const wasActive = this.activeTabId === tabId;
    if (wasActive) {
      this.events.emit("viewport:sync-camera", {});
    }
    this.tabs.splice(idx, 1);

    if (!wasActive) {
      this.emitTabsChanged();
      return;
    }

    if (this.tabs.length === 0) {
      this.activeTabId = null;
      this.history.clear();
      this.emitTabsChanged();
      return;
    }

    const nextTab = this.tabs[Math.min(idx, this.tabs.length - 1)];
    this.activeTabId = nextTab.id;
    this.state = nextTab.state;
    this.history.restore(nextTab.history);
    this.historyCache =
      this.history.getSerializedHistoryLimit() > 0
        ? snapshotStateCache(this.state)
        : null;

    this.emitTabsChanged();
    this.emitDocumentActivated();
  }

  private saveCurrentTabSnapshot(): void {
    if (!this.activeTabId) return;
    this.events.emit("tabs:will-change", { fromTabId: this.activeTabId });
    this.events.emit("viewport:sync-camera", {});
    const current = this.tabs.find((t) => t.id === this.activeTabId);
    if (current) {
      current.state = this.state;
      current.history = this.history.snapshot();
    }
  }

  private emitTabsChanged(): void {
    this.events.emit("tabs:changed", {
      tabs: this.getTabs(),
      activeTabId: this.activeTabId,
    });
  }

  private emitDocumentActivated(): void {
    this.isActivatingDocument = true;
    this.selectedNodeIds = this.state.activeNodeId ? [this.state.activeNodeId] : [];
    try {
      this.events.emit("document:created", {
        documentId: this.state.id,
        width: this.state.width,
        height: this.state.height,
      });
      this.events.emit("layer:selected", { nodeId: this.state.activeNodeId });
      this.events.emit("selection:changed", {
        hasSelection: this.state.hasSelection,
        bounds: this.state.selectionBounds,
      });
      this.events.emit("color:changed", {
        primary: this.state.primaryColor,
        secondary: this.state.secondaryColor,
      });
      this.events.emit("document:dirty", {});
    } finally {
      this.isActivatingDocument = false;
    }
  }

  findNode(nodeId: string): DocumentNode | null {
    return this.findNodeInList(this.state.nodes, nodeId);
  }

  getActiveNode(): DocumentNode | null {
    if (!this.state.activeNodeId) return null;
    return this.findNode(this.state.activeNodeId);
  }

  getActiveLayer(): LayerNode | null {
    const node = this.getActiveNode();
    return node && node.kind === "layer" ? node : null;
  }

  setActiveNode(
    nodeId: string | null,
    options?: { fromTimelineScrub?: boolean; explicit?: boolean }
  ): void {
    if (nodeId !== null && !this.findNode(nodeId)) return;
    if (!options?.explicit && this.state.activeNodeId === nodeId) return;
    this.state.activeNodeId = nodeId;
    if (options?.explicit) {
      this.selectedNodeIds = nodeId ? [nodeId] : [];
    }
    this.events.emit("layer:selected", {
      nodeId,
      fromTimelineScrub: options?.fromTimelineScrub,
      explicit: options?.explicit,
    });
  }

  getSelectedNodeIds(): string[] {
    if (this.selectedNodeIds.length > 0) {
      return [...this.selectedNodeIds];
    }
    return this.state.activeNodeId ? [this.state.activeNodeId] : [];
  }

  setSelectedNodeIds(nodeIds: string[]): void {
    const valid: string[] = [];
    const seen = new Set<string>();
    for (const id of nodeIds) {
      if (seen.has(id) || !this.findNode(id)) continue;
      seen.add(id);
      valid.push(id);
    }
    this.selectedNodeIds = valid;
  }

  /**
   * Returns true if any ancestor folder of `node` is hidden (`visible === false`).
   */
  isHiddenByAncestor(node: DocumentNode): boolean {
    let parentId = node.parentId;
    while (parentId) {
      const parent = this.findNode(parentId);
      if (!parent) break;
      if (!parent.visible) return true;
      parentId = parent.parentId;
    }
    return false;
  }

  /**
   * Returns true if `node` or any of its ancestors is locked.
   */
  isNodeLocked(node: DocumentNode): boolean {
    if (node.locked) return true;
    let parentId = node.parentId;
    while (parentId) {
      const parent = this.findNode(parentId);
      if (!parent) break;
      if (parent.locked) return true;
      parentId = parent.parentId;
    }
    return false;
  }

  /**
   * Returns true if `layer` and all of its ancestors are visible both in the
   * layer tree and at the evaluated timeline frame (`overrides`), and not locked.
   */
  isLayerDrawableAtFrame(
    layer: LayerNode,
    overrides: Map<string, TimelineNodeOverride>
  ): boolean {
    if (!layer.visible || layer.locked || overrides.get(layer.id)?.hiddenByTimeline) {
      return false;
    }
    let curId = layer.parentId;
    while (curId) {
      const parent = this.findNode(curId);
      if (!parent) break;
      if (!parent.visible || parent.locked || overrides.get(parent.id)?.hiddenByTimeline) {
        return false;
      }
      curId = parent.parentId;
    }
    return true;
  }

  /**
   * Resolves all unique leaf LayerNodes from a set of nodes (expanding folders recursively).
   */
  collectLayersFromNodes(nodes: DocumentNode[]): LayerNode[] {
    const out: LayerNode[] = [];
    const seen = new Set<string>();
    const walk = (list: DocumentNode[]) => {
      for (const node of list) {
        if (node.kind === "layer") {
          if (!seen.has(node.id)) {
            seen.add(node.id);
            out.push(node);
          }
        } else {
          walk(node.children);
        }
      }
    };
    walk(nodes);
    return out;
  }

  /**
   * Returns all unique LayerNodes currently targeted by multi-selection or the active node.
   */
  getSelectedLayers(): LayerNode[] {
    const ids = this.getSelectedNodeIds();
    const nodes: DocumentNode[] = [];
    for (const id of ids) {
      const node = this.findNode(id);
      if (node) nodes.push(node);
    }
    if (nodes.length === 0) {
      const active = this.getActiveNode();
      if (active) nodes.push(active);
    }
    return this.collectLayersFromNodes(nodes);
  }

  /**
   * Returns true if `layer` belongs to the given animated folder (as a descendant
   * or as a cel/clone referenced on that folder's timeline track).
   */
  isLayerInAnimatedFolder(layer: LayerNode, folder: FolderNode): boolean {
    if (!folder.isAnimated) return false;
    if (this.isDescendant(folder, layer.id)) return true;
    const track = this.state.timeline.tracks.find((t) => t.nodeId === folder.id);
    return Boolean(track?.cels.some((c) => c.layerId === layer.id));
  }

  /**
   * Returns raster LayerNodes eligible for direct drawing or bucket filling at the current frame.
   * Non-animated folders and non-destructive vector/smart layers never resolve to implicit targets;
   * a single selected animated folder allows drawing into the scrub-active cel inside it.
   */
  getDrawableTargetLayers(): LayerNode[] {
    const overrides = evaluateTimelineOverrides(this.state.timeline);
    const selectedIds = this.getSelectedNodeIds();

    const selectedLayers: LayerNode[] = [];
    const selectedFolders: FolderNode[] = [];
    let hasOtherBlockedSelection = false;
    for (const id of selectedIds) {
      const node = this.findNode(id);
      if (!node) continue;
      if (node.kind === "folder") {
        selectedFolders.push(node);
      } else if (
        isShapeLayer(node) ||
        isTextLayer(node) ||
        isSmartObjectLayer(node)
      ) {
        hasOtherBlockedSelection = true;
      } else {
        selectedLayers.push(node);
      }
    }

    if (
      (selectedFolders.length > 0 || hasOtherBlockedSelection) &&
      selectedLayers.length === 0
    ) {
      if (
        !hasOtherBlockedSelection &&
        selectedFolders.length === 1 &&
        selectedFolders[0].isAnimated
      ) {
        const active = this.getActiveNode();
        if (
          active &&
          active.kind === "layer" &&
          !isShapeLayer(active) &&
          !isTextLayer(active) &&
          !isSmartObjectLayer(active) &&
          this.isLayerInAnimatedFolder(active, selectedFolders[0]) &&
          this.isLayerDrawableAtFrame(active, overrides)
        ) {
          return [active];
        }
      }
      return [];
    }

    if (selectedLayers.length > 1) {
      return selectedLayers.filter((l) =>
        this.isLayerDrawableAtFrame(l, overrides)
      );
    }

    if (selectedLayers.length === 1) {
      if (this.isLayerDrawableAtFrame(selectedLayers[0], overrides)) {
        return [selectedLayers[0]];
      }
      // Single selection can trail behind a timeline scrub; allow active cel under scrubber if any
      const active = this.getActiveNode();
      if (
        active &&
        active.kind === "layer" &&
        !isShapeLayer(active) &&
        !isTextLayer(active) &&
        !isSmartObjectLayer(active) &&
        this.isLayerDrawableAtFrame(active, overrides)
      ) {
        return [active];
      }
      return [];
    }

    const active = this.getActiveNode();
    if (
      active &&
      active.kind === "layer" &&
      !isShapeLayer(active) &&
      !isTextLayer(active) &&
      !isSmartObjectLayer(active) &&
      this.isLayerDrawableAtFrame(active, overrides)
    ) {
      return [active];
    }
    return [];
  }

  createLayerNode(name?: string, parentId: string | null = null): LayerNode {
    const label = name ?? `Layer ${this.layerCounter++}`;
    return {
      kind: "layer",
      id: crypto.randomUUID(),
      name: label,
      visible: true,
      opacity: 100,
      blendMode: "normal",
      maskMode: "normal",
      parentId,
      pixels: new Uint32Array(this.state.width * this.state.height),
    };
  }

  /**
   * Creates a new non-destructive vector shape layer and rasterizes its initial pixel cache.
   */
  createShapeLayerNode(
    shape?: import("./types").ShapeLayerData,
    name?: string,
    parentId: string | null = null
  ): LayerNode {
    const label = name ?? `Shape ${this.layerCounter++}`;
    const data = shape
      ? cloneShapeLayerData(shape)!
      : createDefaultShapeLayerData(
          this.state.primaryColor,
          this.state.secondaryColor
        );
    const pixels = rasterizeShapeLayerData(
      data,
      this.state.width,
      this.state.height
    );
    return {
      kind: "layer",
      id: crypto.randomUUID(),
      name: label,
      visible: true,
      opacity: 100,
      blendMode: "normal",
      maskMode: "normal",
      parentId,
      pixels,
      shape: data,
    };
  }

  /**
   * Replaces a layer's vector shape definition and updates its rasterized pixel cache.
   */
  setLayerShape(
    layerId: string,
    shape: import("./types").ShapeLayerData | undefined,
    emitLayerUpdated = false
  ): void {
    const node = this.findNode(layerId);
    if (!node || node.kind !== "layer") return;
    if (shape) {
      node.shape = cloneShapeLayerData(shape);
      node.pixels = rasterizeShapeLayerData(
        node.shape!,
        this.state.width,
        this.state.height
      );
    } else {
      node.shape = undefined;
    }
    this.events.emit("shapes:changed", { layerId });
    if (emitLayerUpdated) {
      this.events.emit("layer:updated", { nodeId: layerId });
    }
    this.events.emit("document:dirty", {});
  }

  /**
   * Re-rasterizes a shape layer's pixel buffer from its vector data (e.g. after resize/crop).
   */
  rerasterizeShapeLayer(layerId: string): void {
    const node = this.findNode(layerId);
    if (!node || node.kind !== "layer" || !node.shape) return;
    node.pixels = rasterizeShapeLayerData(
      node.shape,
      this.state.width,
      this.state.height
    );
    this.events.emit("document:dirty", {});
  }

  /**
   * Creates a new non-destructive text layer and rasterizes its initial pixel cache.
   */
  createTextLayerNode(
    text?: Partial<import("./types").TextLayerData>,
    name?: string,
    parentId: string | null = null
  ): LayerNode {
    const label = name ?? `Text ${this.layerCounter++}`;
    const data = createDefaultTextLayerData(text);
    const pixels = rasterizeTextLayerData(
      data,
      this.state.width,
      this.state.height
    );
    return {
      kind: "layer",
      id: crypto.randomUUID(),
      name: label,
      visible: true,
      opacity: 100,
      blendMode: "normal",
      maskMode: "normal",
      parentId,
      pixels,
      text: data,
    };
  }

  /**
   * Replaces a layer's text definition and updates its rasterized pixel cache.
   */
  setLayerText(
    layerId: string,
    text: import("./types").TextLayerData | undefined,
    emitLayerUpdated = false
  ): void {
    const node = this.findNode(layerId);
    if (!node || node.kind !== "layer") return;
    if (text) {
      node.text = cloneTextLayerData(text);
      node.pixels = rasterizeTextLayerData(
        node.text!,
        this.state.width,
        this.state.height
      );
    } else {
      node.text = undefined;
    }
    this.events.emit("text:changed", { layerId });
    if (emitLayerUpdated) {
      this.events.emit("layer:updated", { nodeId: layerId });
    }
    this.events.emit("document:dirty", {});
  }

  /**
   * Re-rasterizes a text layer's pixel buffer from its text metadata (e.g. after font load or crop).
   */
  rerasterizeTextLayer(layerId: string): void {
    const node = this.findNode(layerId);
    if (!node || node.kind !== "layer" || !node.text) return;
    node.pixels = rasterizeTextLayerData(
      node.text,
      this.state.width,
      this.state.height
    );
    this.events.emit("text:changed", { layerId });
    this.events.emit("document:dirty", {});
  }

  createFolderNode(name?: string, parentId: string | null = null): FolderNode {
    const label = name ?? `Folder ${this.folderCounter++}`;
    return {
      kind: "folder",
      id: crypto.randomUUID(),
      name: label,
      visible: true,
      opacity: 100,
      blendMode: "pass-through",
      maskMode: "normal",
      parentId,
      children: [],
      expanded: true,
    };
  }

  addLayer(name?: string, parentId: string | null = null, index?: number): LayerNode {
    const layer = this.createLayerNode(name, parentId);
    this.insertNode(layer, parentId, index);
    this.setActiveNode(layer.id);
    return layer;
  }

  addFolder(name?: string, parentId: string | null = null, index?: number): FolderNode {
    const folder = this.createFolderNode(name, parentId);
    this.insertNode(folder, parentId, index);
    this.setActiveNode(folder.id);
    return folder;
  }

  getNodeLocation(
    nodeId: string
  ): { parentId: string | null; index: number } | null {
    const located = this.locateNode(this.state.nodes, nodeId, null);
    if (!located) return null;
    return { parentId: located.parentId, index: located.index };
  }

  insertNode(node: DocumentNode, parentId: string | null, index?: number): void {
    const container = this.getContainerList(parentId);
    node.parentId = parentId;
    const insertAt =
      index === undefined
        ? container.length
        : Math.max(0, Math.min(index, container.length));
    container.splice(insertAt, 0, node);
    this.events.emit("layer:added", { nodeId: node.id, parentId });
    this.events.emit("document:dirty", {});
  }

  removeNode(
    nodeId: string
  ): { node: DocumentNode; parentId: string | null; index: number } | null {
    const located = this.locateNode(this.state.nodes, nodeId, null);
    if (!located) return null;

    const { list, index, node, parentId } = located;
    list.splice(index, 1);

    const removedIds = new Set<string>([nodeId]);
    if (node.kind === "folder") {
      const collect = (folder: FolderNode) => {
        for (const child of folder.children) {
          removedIds.add(child.id);
          if (child.kind === "folder") collect(child);
        }
      };
      collect(node);
    }
    this.selectedNodeIds = this.selectedNodeIds.filter((id) => !removedIds.has(id));

    if (
      this.state.activeNodeId === nodeId ||
      (node.kind === "folder" && this.isDescendant(node, this.state.activeNodeId))
    ) {
      this.state.activeNodeId = null;
      this.events.emit("layer:selected", { nodeId: null });
    }

    this.events.emit("layer:removed", { nodeId });
    this.events.emit("document:dirty", {});
    return { node, parentId, index };
  }

  moveNode(
    nodeId: string,
    targetParentId: string | null,
    targetIndex: number,
    options?: { timelineAlreadySynced?: boolean }
  ): boolean {
    if (nodeId === targetParentId) return false;
    const located = this.locateNode(this.state.nodes, nodeId, null);
    if (!located) return false;

    if (
      located.node.kind === "folder" &&
      targetParentId !== null &&
      this.isDescendant(located.node, targetParentId)
    ) {
      return false;
    }

    const targetList = this.getContainerList(targetParentId);
    const sameParent = located.parentId === targetParentId;

    located.list.splice(located.index, 1);
    let adjustedIndex = targetIndex;
    if (sameParent && located.index < targetIndex) {
      adjustedIndex -= 1;
    }
    const clampedIndex = Math.max(0, Math.min(adjustedIndex, targetList.length));

    located.node.parentId = targetParentId;
    targetList.splice(clampedIndex, 0, located.node);

    this.events.emit("layer:reordered", {
      nodeId,
      parentId: targetParentId,
      index: clampedIndex,
      ...(options?.timelineAlreadySynced
        ? { timelineAlreadySynced: true }
        : {}),
    });
    this.events.emit("document:dirty", {});
    return true;
  }

  updateNodeProps(
    nodeId: string,
    patch: {
      name?: string;
      visible?: boolean;
      locked?: boolean;
      alphaLocked?: boolean;
      opacity?: number;
      blendMode?: BlendMode;
      maskMode?: MaskMode;
      levels?: LevelsEffect;
      hsb?: HsbEffect;
      fx?: LayerFxItem[];
      cropZone?: ExportCropZone;
      color?: string | null;
      isAnimated?: boolean;
      timelineRole?: TimelineLayerRole;
      expanded?: boolean;
    }
  ): void {
    const node = this.findNode(nodeId);
    if (!node) return;

    if (patch.name !== undefined) node.name = patch.name;
    if (patch.visible !== undefined) node.visible = patch.visible;
    if (patch.locked !== undefined) {
      node.locked = patch.locked;
    }
    if (patch.alphaLocked !== undefined) {
      node.alphaLocked = patch.alphaLocked;
    }
    if (patch.opacity !== undefined) {
      node.opacity = Math.max(0, Math.min(100, Math.round(patch.opacity)));
    }
    if (patch.blendMode !== undefined) {
      node.blendMode = patch.blendMode;
    }
    if (patch.maskMode !== undefined) {
      node.maskMode = patch.maskMode;
    }
    if ("fx" in patch) {
      node.fx = cloneFxList(patch.fx);
      const legacy = deriveLegacyAdjustmentsFromFx(node.fx);
      node.levels = legacy.levels;
      node.hsb = legacy.hsb;
    } else {
      if ("levels" in patch) {
        node.levels = patch.levels ? { ...patch.levels } : undefined;
        node.fx = upsertLegacyAdjustmentInFx(node.fx, "levels", node.levels);
      }
      if ("hsb" in patch) {
        node.hsb = patch.hsb ? { ...patch.hsb } : undefined;
        node.fx = upsertLegacyAdjustmentInFx(node.fx, "hsb", node.hsb);
      }
    }
    if ("cropZone" in patch) {
      node.cropZone = patch.cropZone
        ? cloneExportCropZone(patch.cropZone)
        : undefined;
    }
    if (patch.color !== undefined) {
      node.color = patch.color;
    }
    if (patch.isAnimated !== undefined) {
      node.isAnimated = patch.isAnimated;
    }
    if ("timelineRole" in patch) {
      node.timelineRole = patch.timelineRole;
    }
    if (patch.expanded !== undefined && node.kind === "folder") {
      node.expanded = patch.expanded;
    }

    this.events.emit("layer:updated", { nodeId });
    if (
      patch.color !== undefined ||
      patch.isAnimated !== undefined ||
      patch.locked !== undefined ||
      patch.alphaLocked !== undefined ||
      "timelineRole" in patch ||
      "cropZone" in patch
    ) {
      this.markActiveDirty();
    }
    if (
      patch.visible !== undefined ||
      patch.opacity !== undefined ||
      patch.blendMode !== undefined ||
      patch.maskMode !== undefined ||
      "levels" in patch ||
      "hsb" in patch ||
      "fx" in patch
    ) {
      this.events.emit("document:dirty", {});
    }
  }

  /**
   * Copies a rectangular pixel patch into the target layer buffer.
   */
  applyPixelPatch(layerId: string, rect: Rect, buffer: Uint32Array): void {
    const node = this.findNode(layerId);
    if (!node || node.kind !== "layer") return;

    const docW = this.state.width;
    const docH = this.state.height;
    const x0 = Math.max(0, rect.x);
    const y0 = Math.max(0, rect.y);
    const x1 = Math.min(docW, rect.x + rect.w);
    const y1 = Math.min(docH, rect.y + rect.h);

    for (let y = y0; y < y1; y++) {
      const srcRowOffset = (y - rect.y) * rect.w + (x0 - rect.x);
      const dstRowOffset = y * docW + x0;
      const rowLength = x1 - x0;
      node.pixels.set(
        buffer.subarray(srcRowOffset, srcRowOffset + rowLength),
        dstRowOffset
      );
    }

    this.events.emit("document:dirty", { rect });
  }

  /**
   * Extracts a rectangular region from the target layer buffer.
   */
  readPixelRect(layerId: string, rect: Rect): Uint32Array {
    const out = new Uint32Array(rect.w * rect.h);
    const node = this.findNode(layerId);
    if (!node || node.kind !== "layer") return out;

    const docW = this.state.width;
    const docH = this.state.height;
    const x0 = Math.max(0, rect.x);
    const y0 = Math.max(0, rect.y);
    const x1 = Math.min(docW, rect.x + rect.w);
    const y1 = Math.min(docH, rect.y + rect.h);

    for (let y = y0; y < y1; y++) {
      const srcRowOffset = y * docW + x0;
      const dstRowOffset = (y - rect.y) * rect.w + (x0 - rect.x);
      const rowLength = x1 - x0;
      out.set(
        node.pixels.subarray(srcRowOffset, srcRowOffset + rowLength),
        dstRowOffset
      );
    }

    return out;
  }

  setSelectionMask(
    mask: Uint8Array,
    overscan?: import("./types").SelectionOverscan,
    layerMasks?: Map<string, import("./types").LayerSelectionMask>,
    symmetrySector?: number
  ): void {
    const expectedLen = this.state.width * this.state.height;
    if (mask.length !== expectedLen) {
      throw new Error(
        `Selection mask length (${mask.length}) does not match canvas (${expectedLen})`
      );
    }
    this.state.selectionMask.set(mask);
    this.state.selectionOverscan = cloneSelectionOverscan(overscan);
    this.state.selectionLayerMasks = cloneSelectionLayerMasks(layerMasks);
    this.state.selectionSymmetrySector = symmetrySector;
    this.recomputeSelectionBounds();
    this.events.emit("selection:changed", {
      hasSelection: this.state.hasSelection,
      bounds: this.state.selectionBounds,
    });
  }

  clearSelection(): void {
    if (
      !this.state.hasSelection &&
      !this.state.selectionOverscan &&
      !this.state.selectionLayerMasks &&
      this.state.selectionSymmetrySector === undefined
    ) {
      return;
    }
    this.state.selectionMask.fill(0);
    this.state.selectionOverscan = undefined;
    this.state.selectionLayerMasks = undefined;
    this.state.selectionSymmetrySector = undefined;
    this.state.hasSelection = false;
    this.state.selectionBounds = null;
    this.events.emit("selection:changed", {
      hasSelection: false,
      bounds: null,
    });
  }

  setPrimaryColor(color: PackedColor): void {
    if (this.state.primaryColor === color) return;
    this.state.primaryColor = color;
    this.events.emit("color:changed", {
      primary: this.state.primaryColor,
      secondary: this.state.secondaryColor,
    });
  }

  setSecondaryColor(color: PackedColor): void {
    if (this.state.secondaryColor === color) return;
    this.state.secondaryColor = color;
    this.events.emit("color:changed", {
      primary: this.state.primaryColor,
      secondary: this.state.secondaryColor,
    });
  }

  swapColors(): void {
    const prevPrimary = this.state.primaryColor;
    this.state.primaryColor = this.state.secondaryColor;
    this.state.secondaryColor = prevPrimary;
    this.events.emit("color:changed", {
      primary: this.state.primaryColor,
      secondary: this.state.secondaryColor,
    });
  }

  resetColors(): void {
    this.state.primaryColor = DEFAULT_PRIMARY;
    this.state.secondaryColor = DEFAULT_SECONDARY;
    this.events.emit("color:changed", {
      primary: this.state.primaryColor,
      secondary: this.state.secondaryColor,
    });
  }

  recordColorHistory(color: PackedColor): void {
    const opaque = (color | 0xff000000) >>> 0;
    const list = this.state.colorHistory;
    if (list[0] === opaque) return;
    const existingIdx = list.indexOf(opaque);
    if (existingIdx > 0) {
      list.splice(existingIdx, 1);
    }
    list.unshift(opaque);
    if (list.length > MAX_COLOR_HISTORY) {
      list.length = MAX_COLOR_HISTORY;
    }
  }

  markDirty(rect?: Rect): void {
    this.events.emit("document:dirty", { rect });
  }

  updateRulerSettings(patch: Partial<RulerSettings>): void {
    const nextMode = normalizeGridGuidelineMode(
      patch.gridGuideMode ?? this.state.rulers.gridGuideMode
    );
    const nextDiagRaw =
      "gridGuideDiag" in patch
        ? patch.gridGuideDiag
        : this.state.rulers.gridGuideDiag;
    this.state.rulers = {
      ...this.state.rulers,
      ...patch,
      guides: patch.guides
        ? patch.guides.map((g) => ({ ...g }))
        : this.state.rulers.guides,
      gridGuideMode: nextMode,
      gridGuideV: patch.gridGuideV
        ? normalizeGridGuidelineSteps(patch.gridGuideV)
        : normalizeGridGuidelineSteps(this.state.rulers.gridGuideV),
      gridGuideH: patch.gridGuideH
        ? normalizeGridGuidelineSteps(patch.gridGuideH)
        : normalizeGridGuidelineSteps(this.state.rulers.gridGuideH),
      gridGuideDiag: normalizeGridGuidelineDiag(nextDiagRaw, nextMode),
      tiledMode: normalizeTiledMode(
        patch.tiledMode ?? this.state.rulers.tiledMode
      ),
      tiledGridSize: normalizeTiledGridSize(
        patch.tiledGridSize ?? this.state.rulers.tiledGridSize
      ),
      tiledOpacity: normalizeTiledOpacity(
        patch.tiledOpacity ?? this.state.rulers.tiledOpacity
      ),
      tiledShowBorder:
        patch.tiledShowBorder ?? this.state.rulers.tiledShowBorder ?? true,
      goldenGuide: patch.goldenGuide
        ? normalizeGoldenGuideSettings(patch.goldenGuide)
        : normalizeGoldenGuideSettings(this.state.rulers.goldenGuide),
    };
  }

  updateCameraState(camera: ViewportCamera): void {
    if (this.activeTabId === null) return;
    this.state.camera = {
      panX: camera.panX,
      panY: camera.panY,
      zoom: camera.zoom,
    };
  }

  setTimelineData(timeline: TimelineData, emit = true): void {
    this.state.timeline = timeline;
    if (emit) {
      this.events.emit("timeline:changed", {});
    }
  }

  setReferences(references: DocumentState["references"], emit = true): void {
    this.state.references = references;
    if (emit) {
      this.events.emit("refboard:changed", {});
      this.events.emit("document:dirty", {});
    }
  }

  getSymmetryState(): DocumentState["symmetry"] {
    return this.state.symmetry;
  }

  getActiveSymmetrySource(): DocumentState["symmetry"]["sources"][number] | null {
    const sym = this.state.symmetry;
    if (!sym || !sym.enabled || !sym.activeSourceId) return null;
    return sym.sources.find((s) => s.id === sym.activeSourceId) ?? null;
  }

  /**
   * Updates the document's symmetry state.
   * When enabling symmetry or switching active source/preset while a selection exists,
   * clears the selection automatically to prevent overlapping selection zones.
   */
  setSymmetryState(
    next: DocumentState["symmetry"],
    options?: { emit?: boolean; markDirty?: boolean }
  ): void {
    const prev = this.state.symmetry;
    const prevActive =
      prev?.enabled && prev.activeSourceId
        ? prev.sources.find((s) => s.id === prev.activeSourceId) ?? null
        : null;
    const nextActive =
      next.enabled && next.activeSourceId
        ? next.sources.find((s) => s.id === next.activeSourceId) ?? null
        : null;

    const shouldClearSelection =
      next.enabled &&
      this.state.hasSelection &&
      (!prev?.enabled ||
        prevActive?.id !== nextActive?.id ||
        prevActive?.preset !== nextActive?.preset ||
        prevActive?.cx !== nextActive?.cx ||
        prevActive?.cy !== nextActive?.cy);

    this.state.symmetry = {
      enabled: Boolean(next.enabled),
      activeSourceId: next.activeSourceId,
      sources: next.sources.map((s) => ({
        ...s,
        cx: Math.round(s.cx),
        cy: Math.round(s.cy),
      })),
    };

    if (shouldClearSelection) {
      this.clearSelection();
    }

    if (options?.markDirty !== false) {
      this.markActiveDirty();
    }
    if (options?.emit !== false) {
      this.events.emit("symmetry:changed", { state: this.state.symmetry });
      this.events.emit("document:dirty", {});
    }
  }

  applySerializedStructure(
    width: number,
    height: number,
    activeNodeId: string | null,
    nodes: DocumentNode[]
  ): void {
    const dimChanged = this.state.width !== width || this.state.height !== height;
    this.state.width = width;
    this.state.height = height;
    this.state.activeNodeId = activeNodeId;
    this.state.nodes = nodes;
    this.selectedNodeIds = activeNodeId ? [activeNodeId] : [];
    if (dimChanged) {
      this.state.selectionMask = new Uint8Array(width * height);
      this.state.selectionOverscan = undefined;
      this.state.selectionLayerMasks = undefined;
      this.state.selectionSymmetrySector = undefined;
      this.state.hasSelection = false;
      this.state.selectionBounds = null;
      this.events.emit("document:created", {
        documentId: this.state.id,
        width,
        height,
      });
    }
    this.events.emit("layer:selected", { nodeId: activeNodeId });
    this.events.emit("document:dirty", {});
  }

  private buildNewDocument(
    width: number,
    height: number,
    name: string
  ): DocumentState {
    const initialLayer: LayerNode = {
      kind: "layer",
      id: crypto.randomUUID(),
      name: `Layer ${this.layerCounter++}`,
      visible: true,
      opacity: 100,
      blendMode: "normal",
      maskMode: "normal",
      parentId: null,
      pixels: new Uint32Array(width * height),
    };

    return {
      id: crypto.randomUUID(),
      name,
      width,
      height,
      nodes: [initialLayer],
      activeNodeId: initialLayer.id,
      selectionMask: new Uint8Array(width * height),
      hasSelection: false,
      selectionBounds: null,
      primaryColor: DEFAULT_PRIMARY,
      secondaryColor: DEFAULT_SECONDARY,
      colorHistory: normalizeColorHistory([]),
      tabColor: null,
      camera: null,
      rulers: {
        rulersVisible: true,
        guidesVisible: true,
        pixelGridMode: "off",
        snapStep: 5,
        guideColor: DEFAULT_GUIDE_COLOR,
        guideStyle: "solid",
        guideOpacity: 85,
        guides: [],
        gridGuideVisible: true,
        gridGuideMode: "ortho",
        gridGuideV: [null, null, null, null],
        gridGuideH: [null, null, null, null],
        gridGuideDiag: null,
        tiledMode: "off",
        tiledGridSize: 3,
        tiledOpacity: 100,
        tiledShowBorder: true,
        goldenGuide: createDefaultGoldenGuideSettings(),
      },
      timeline: {
        version: 1,
        fps: 12,
        currentFrame: 0,
        totalFrames: 24,
        panelOpen: false,
        tracks: [],
        playRanges: [],
        activeRangeId: null,
      },
      references: [],
      symmetry: {
        enabled: false,
        activeSourceId: null,
        sources: [],
      },
    };
  }

  private recomputeSelectionBounds(): void {
    const { width, height, selectionMask, selectionOverscan } = this.state;
    let minX = Infinity;
    let minY = Infinity;
    let maxX = -Infinity;
    let maxY = -Infinity;

    for (let y = 0; y < height; y++) {
      const rowOffset = y * width;
      for (let x = 0; x < width; x++) {
        if (selectionMask[rowOffset + x] !== 0) {
          if (x < minX) minX = x;
          if (x > maxX) maxX = x;
          if (y < minY) minY = y;
          if (y > maxY) maxY = y;
        }
      }
    }

    if (selectionOverscan) {
      const ovMinX = -selectionOverscan.offsetX;
      const ovMinY = -selectionOverscan.offsetY;
      for (let oy = 0; oy < selectionOverscan.height; oy++) {
        const wy = ovMinY + oy;
        const rowOff = oy * selectionOverscan.width;
        for (let ox = 0; ox < selectionOverscan.width; ox++) {
          if (selectionOverscan.mask[rowOff + ox] === 0) continue;
          const wx = ovMinX + ox;
          if (wx >= 0 && wy >= 0 && wx < width && wy < height) continue;
          if (wx < minX) minX = wx;
          if (wx > maxX) maxX = wx;
          if (wy < minY) minY = wy;
          if (wy > maxY) maxY = wy;
        }
      }
    }

    if (maxX < minX || maxY < minY) {
      this.state.selectionOverscan = undefined;
      this.state.selectionLayerMasks = undefined;
      this.state.selectionSymmetrySector = undefined;
      this.state.hasSelection = false;
      this.state.selectionBounds = null;
    } else {
      this.state.hasSelection = true;
      this.state.selectionBounds = {
        x: minX,
        y: minY,
        w: maxX - minX + 1,
        h: maxY - minY + 1,
      };
    }
  }

  private findNodeInList(
    nodes: DocumentNode[],
    nodeId: string
  ): DocumentNode | null {
    for (const node of nodes) {
      if (node.id === nodeId) return node;
      if (node.kind === "folder") {
        const found = this.findNodeInList(node.children, nodeId);
        if (found) return found;
      }
    }
    return null;
  }

  private locateNode(
    nodes: DocumentNode[],
    nodeId: string,
    parentId: string | null
  ): {
    list: DocumentNode[];
    index: number;
    node: DocumentNode;
    parentId: string | null;
  } | null {
    for (let i = 0; i < nodes.length; i++) {
      const node = nodes[i];
      if (node.id === nodeId) {
        return { list: nodes, index: i, node, parentId };
      }
      if (node.kind === "folder") {
        const found = this.locateNode(node.children, nodeId, node.id);
        if (found) return found;
      }
    }
    return null;
  }

  private getContainerList(parentId: string | null): DocumentNode[] {
    if (parentId === null) return this.state.nodes;
    const parent = this.findNode(parentId);
    if (parent && parent.kind === "folder") {
      return parent.children;
    }
    return this.state.nodes;
  }

  private isDescendant(folder: FolderNode, targetId: string | null): boolean {
    if (!targetId) return false;
    for (const child of folder.children) {
      if (child.id === targetId) return true;
      if (child.kind === "folder" && this.isDescendant(child, targetId)) {
        return true;
      }
    }
    return false;
  }

  private findNodeRenderContext(
    nodes: DocumentNode[],
    targetId: string,
    overrides: Map<string, TimelineNodeOverride> | undefined,
    parentDx = 0,
    parentDy = 0
  ): {
    target: DocumentNode;
    maskSiblings: DocumentNode[];
    parentDx: number;
    parentDy: number;
  } | null {
    for (let i = 0; i < nodes.length; i++) {
      const node = nodes[i];
      if (node.id === targetId) {
        const maskSiblings: DocumentNode[] = [];
        if (node.maskMode === "normal") {
          for (let j = i + 1; j < nodes.length && nodes[j].maskMode !== "normal"; j++) {
            maskSiblings.push(nodes[j]);
          }
        }
        return { target: node, maskSiblings, parentDx, parentDy };
      }
      if (node.kind === "folder") {
        const ov = overrides?.get(node.id);
        const found = this.findNodeRenderContext(
          node.children,
          targetId,
          overrides,
          parentDx + (ov?.dx ?? 0),
          parentDy + (ov?.dy ?? 0)
        );
        if (found) return found;
      }
    }
    return null;
  }

  private collectDescendantLayerIds(
    node: DocumentNode,
    out: string[] = []
  ): string[] {
    if (node.kind === "layer") {
      out.push(node.id);
      return out;
    }
    for (const child of node.children) {
      this.collectDescendantLayerIds(child, out);
    }
    return out;
  }

  /**
   * Extracts the visible pixels of a node inside the active selection with all
   * non-destructive FX (filters, adjustments, styles), clipping/mask siblings,
   * opacity, and timeline overrides baked into the returned canvas-sized buffer.
   */
  extractNodeSelectionPixels(node: DocumentNode): Uint32Array {
    const {
      width,
      height,
      nodes,
      timeline,
      selectionMask,
      selectionOverscan,
      selectionLayerMasks,
    } = this.state;
    const total = width * height;
    const out = new Uint32Array(total);
    const overrides = evaluateTimelineOverrides(timeline);
    const ctx = this.findNodeRenderContext(nodes, node.id, overrides);
    const targetNode = ctx?.target ?? node;
    const maskSiblings = ctx?.maskSiblings ?? [];
    const parentDx = ctx?.parentDx ?? 0;
    const parentDy = ctx?.parentDy ?? 0;

    // Normalize the copied root node so it always renders cleanly onto a transparent buffer.
    const renderNode: DocumentNode = {
      ...targetNode,
      visible: true,
      blendMode: "normal",
      maskMode: "normal",
    };

    const targetOv = overrides?.get(targetNode.id);
    let renderOverrides = overrides;
    if (targetOv?.hiddenByTimeline) {
      renderOverrides = new Map(overrides);
      renderOverrides.set(targetNode.id, {
        ...targetOv,
        hiddenByTimeline: false,
      });
    }

    const rendered = new Uint32Array(total);
    compositeNodeTree(
      [renderNode, ...maskSiblings],
      rendered,
      width,
      height,
      1,
      renderOverrides,
      parentDx,
      parentDy
    );

    if (targetNode.kind === "layer") {
      const sel = getLayerSelectionMask(
        selectionMask,
        selectionOverscan,
        selectionLayerMasks,
        targetNode.id
      );
      for (let idx = 0; idx < total; idx++) {
        if (sel.mask[idx] !== 0) {
          out[idx] = rendered[idx];
        }
      }
      return out;
    }

    if (selectionLayerMasks && selectionLayerMasks.size > 0) {
      const layerIds = this.collectDescendantLayerIds(targetNode);
      const unionMask = new Uint8Array(total);
      for (const id of layerIds) {
        const sel = getLayerSelectionMask(
          selectionMask,
          selectionOverscan,
          selectionLayerMasks,
          id
        );
        for (let idx = 0; idx < total; idx++) {
          if (sel.mask[idx] !== 0) unionMask[idx] = 1;
        }
      }
      for (let idx = 0; idx < total; idx++) {
        if (unionMask[idx] !== 0) {
          out[idx] = rendered[idx];
        }
      }
      return out;
    }

    for (let idx = 0; idx < total; idx++) {
      if (selectionMask[idx] !== 0) {
        out[idx] = rendered[idx];
      }
    }
    return out;
  }

  private extractFileName(filePath: string): string | null {
    const base = filePath.split(/[\\/]/).pop();
    if (!base) return null;
    return base.replace(/\.pryma$/i, "") || null;
  }
}
