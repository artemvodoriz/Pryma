import type { CommandManager, HistorySnapshot } from "./CommandManager";
import { EventBus } from "./EventBus";
import {
  packRgba,
  type DocumentNode,
  type DocumentState,
  type DocumentTabInfo,
  type FolderNode,
  type LayerNode,
  type PackedColor,
  type Rect,
  type RulerSettings,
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
}

/**
 * Central state store for open document tabs, node tree,
 * selection mask, and active colors. Starts with no open document (Gallery tab active).
 */
export class DocumentStore {
  private state: DocumentState;
  private tabs: OpenTab[] = [];
  private activeTabId: string | null = null;
  private layerCounter = 1;
  private folderCounter = 1;
  private isActivatingDocument = false;

  constructor(
    private readonly events: EventBus,
    private readonly history: CommandManager
  ) {
    this.state = this.buildNewDocument(32, 32, "Untitled");
    this.events.on("document:dirty", () => {
      this.markActiveDirty();
    });
  }

  hasActiveDocument(): boolean {
    return this.activeTabId !== null;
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
    }));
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

    this.emitTabsChanged();
    this.emitDocumentActivated();
    return this.state;
  }

  loadDocument(nextState: DocumentState, filePath: string | null = null): void {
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
      dirty: false,
    };
    this.tabs.push(tab);
    this.activeTabId = tab.id;
    this.state = nextState;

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

    this.emitTabsChanged();
    this.emitDocumentActivated();
  }

  private saveCurrentTabSnapshot(): void {
    if (!this.activeTabId) return;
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

  setActiveNode(nodeId: string | null): void {
    if (nodeId !== null && !this.findNode(nodeId)) return;
    if (this.state.activeNodeId === nodeId) return;
    this.state.activeNodeId = nodeId;
    this.events.emit("layer:selected", { nodeId });
  }

  createLayerNode(name?: string, parentId: string | null = null): LayerNode {
    const label = name ?? `Layer ${this.layerCounter++}`;
    return {
      kind: "layer",
      id: crypto.randomUUID(),
      name: label,
      visible: true,
      opacity: 100,
      parentId,
      pixels: new Uint32Array(this.state.width * this.state.height),
    };
  }

  createFolderNode(name?: string, parentId: string | null = null): FolderNode {
    const label = name ?? `Folder ${this.folderCounter++}`;
    return {
      kind: "folder",
      id: crypto.randomUUID(),
      name: label,
      visible: true,
      opacity: 100,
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

    if (
      this.state.activeNodeId === nodeId ||
      (node.kind === "folder" && this.isDescendant(node, this.state.activeNodeId))
    ) {
      const fallback = this.findFirstLayer(this.state.nodes);
      this.state.activeNodeId = fallback ? fallback.id : null;
      this.events.emit("layer:selected", { nodeId: this.state.activeNodeId });
    }

    this.events.emit("layer:removed", { nodeId });
    this.events.emit("document:dirty", {});
    return { node, parentId, index };
  }

  moveNode(
    nodeId: string,
    targetParentId: string | null,
    targetIndex: number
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
    });
    this.events.emit("document:dirty", {});
    return true;
  }

  updateNodeProps(
    nodeId: string,
    patch: {
      name?: string;
      visible?: boolean;
      opacity?: number;
      expanded?: boolean;
    }
  ): void {
    const node = this.findNode(nodeId);
    if (!node) return;

    if (patch.name !== undefined) node.name = patch.name;
    if (patch.visible !== undefined) node.visible = patch.visible;
    if (patch.opacity !== undefined) {
      node.opacity = Math.max(0, Math.min(100, Math.round(patch.opacity)));
    }
    if (patch.expanded !== undefined && node.kind === "folder") {
      node.expanded = patch.expanded;
    }

    this.events.emit("layer:updated", { nodeId });
    if (patch.visible !== undefined || patch.opacity !== undefined) {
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

  setSelectionMask(mask: Uint8Array): void {
    const expectedLen = this.state.width * this.state.height;
    if (mask.length !== expectedLen) {
      throw new Error(
        `Selection mask length (${mask.length}) does not match canvas (${expectedLen})`
      );
    }
    this.state.selectionMask.set(mask);
    this.recomputeSelectionBounds();
    this.events.emit("selection:changed", {
      hasSelection: this.state.hasSelection,
      bounds: this.state.selectionBounds,
    });
  }

  clearSelection(): void {
    if (!this.state.hasSelection) return;
    this.state.selectionMask.fill(0);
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

  markDirty(rect?: Rect): void {
    this.events.emit("document:dirty", { rect });
  }

  updateRulerSettings(patch: Partial<RulerSettings>): void {
    this.state.rulers = {
      ...this.state.rulers,
      ...patch,
      guides: patch.guides
        ? patch.guides.map((g) => ({ ...g }))
        : this.state.rulers.guides,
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
      tabColor: null,
      camera: null,
      rulers: {
        rulersVisible: true,
        guidesVisible: true,
        snapStep: 5,
        guideColor: "#38bdf8",
        guideStyle: "solid",
        guideOpacity: 85,
        guides: [],
      },
    };
  }

  private recomputeSelectionBounds(): void {
    const { width, height, selectionMask } = this.state;
    let minX = width;
    let minY = height;
    let maxX = -1;
    let maxY = -1;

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

    if (maxX === -1) {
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

  extractNodeSelectionPixels(node: DocumentNode): Uint32Array {
    const { width, height, selectionMask } = this.state;
    const total = width * height;
    const out = new Uint32Array(total);
    for (let idx = 0; idx < total; idx++) {
      if (selectionMask[idx] === 0) continue;
      out[idx] =
        node.kind === "layer"
          ? node.pixels[idx]
          : this.sampleSubtreeAt(node.children, idx, node.opacity / 100);
    }
    return out;
  }

  private sampleSubtreeAt(
    nodes: DocumentNode[],
    idx: number,
    parentOpacity: number
  ): PackedColor {
    let out = 0;
    for (let i = 0; i < nodes.length; i++) {
      const n = nodes[i];
      if (!n.visible || n.opacity <= 0) continue;
      const effOpacity = parentOpacity * (n.opacity / 100);

      let src: PackedColor;
      if (n.kind === "layer") {
        const raw = n.pixels[idx];
        if (effOpacity >= 1) {
          src = raw;
        } else {
          const a = Math.round(((raw >>> 24) & 0xff) * effOpacity);
          src = (((a & 0xff) << 24) | (raw & 0x00ffffff)) >>> 0;
        }
      } else {
        src = this.sampleSubtreeAt(n.children, idx, effOpacity);
      }

      const sa = ((src >>> 24) & 0xff) / 255;
      if (sa === 0) continue;
      if (sa === 1 || out === 0) {
        out = src;
        continue;
      }

      const da = ((out >>> 24) & 0xff) / 255;
      const invSa = 1 - sa;
      const outA = sa + da * invSa;
      if (outA <= 0) {
        out = 0;
        continue;
      }

      const sr = src & 0xff;
      const sg = (src >>> 8) & 0xff;
      const sb = (src >>> 16) & 0xff;
      const dr = out & 0xff;
      const dg = (out >>> 8) & 0xff;
      const db = (out >>> 16) & 0xff;

      out = packRgba(
        Math.round((sr * sa + dr * da * invSa) / outA),
        Math.round((sg * sa + dg * da * invSa) / outA),
        Math.round((sb * sa + db * da * invSa) / outA),
        Math.round(outA * 255)
      );
    }
    return out;
  }

  private extractFileName(filePath: string): string | null {
    const base = filePath.split(/[\\/]/).pop();
    if (!base) return null;
    return base.replace(/\.pryma$/i, "") || null;
  }

  private findFirstLayer(nodes: DocumentNode[]): LayerNode | null {
    for (const node of nodes) {
      if (node.kind === "layer") return node;
      const nested = this.findFirstLayer(node.children);
      if (nested) return nested;
    }
    return null;
  }
}
