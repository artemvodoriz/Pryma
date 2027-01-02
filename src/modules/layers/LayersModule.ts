import {
  adaptExportCropZoneForTarget,
  applyGradientMapToBuffer,
  applyHsbToBuffer,
  applyLevelsToBuffer,
  attachLabelScrub,
  BLEND_MODE_LABELS,
  buildUnifiedLayerBuffer,
  cloneExportCropZone,
  cloneFxList,
  cloneLayerOverscan,
  cloneShapeItem,
  cloneShapeLayerData,
  cloneTimelineData,
  compositeNodeTree,
  createDefaultEaseSide,
  createSelectDropdown,
  evaluateOpacityAtFrame,
  evaluateTimelineOverrides,
  extractWindowFromUnified,
  findTrackAtNode,
  FX_KIND_LABELS,
  getIconSvg,
  getNodeFolderDepth,
  getNodeFxList,
  getUiColors,
  hasEnabledFx,
  isDefaultHsb,
  isDefaultLevels,
  isInputFocused,
  isShapeLayer,
  isSmartObjectLayer,
  isTextLayer,
  cloneSmartObjectInstance,
  MASK_MODE_LABELS,
  nextShapeItemId,
  resolveNodeInsertPlacement,
  resolveUiColor,
  setIcon,
  type BlendMode,
  type Command,
  type DocumentNode,
  type FolderNode,
  type IconId,
  type LayerFxItem,
  type LayerFxKind,
  type LayerNode,
  type MaskMode,
  type PrymaHub,
  type SelectDropdownHandle,
  type SelectDropdownOption,
  type PrymaModule,
  type TimelineCel,
  type TimelineData,
  type TimelineOpacityKey,
  type TimelineTrack,
} from "../../core";
import {
  createAddNodeCommand,
  createGroupNodesCommand,
  createMergeNodesCommand,
  createMoveNodeCommand,
  createRemoveNodeCommand,
  createSetNodeColorCommand,
  createUngroupFolderCommand,
  createUpdateNodePropCommand,
  type GroupEntrySource,
} from "./layerCommands";
import { openHsbModal } from "./HsbModal";
import { openLevelsModal } from "./LevelsModal";
import {
  bakeFilterIntoLayerBuffers,
  type FilterFxItem,
} from "./FilterModal";
import {
  bakeStyleIntoLayerBuffers,
  type StyleFxItem,
} from "./StyleModal";
import { FxHubPanel } from "./FxHubPanel";
import { collectNestedLayers } from "./bakeAdjustment";

type DropPosition = "above" | "below" | "inside";
type LayerTypeFilter = "raster" | "shape" | "text" | "smart" | "folder";

interface FilterMatchSets {
  visibleIds: Set<string>;
  matchedIds: Set<string>;
  matchedCloneIds: Set<string>;
}

const LAYER_TYPE_FILTER_OPTIONS: ReadonlyArray<{
  id: LayerTypeFilter;
  label: string;
}> = [
  { id: "raster", label: "Raster" },
  { id: "shape", label: "Shape" },
  { id: "text", label: "Text" },
  { id: "smart", label: "Smart" },
  { id: "folder", label: "Folder" },
];

interface RowMeta {
  node: DocumentNode;
  parentId: string | null;
  index: number;
  cloneCelId?: string;
}

interface PointerDragState {
  sourceId: string;
  sourceRow: HTMLElement;
  sourceBadge?: HTMLElement;
  label: string;
  startX: number;
  startY: number;
  active: boolean;
  ghostEl: HTMLElement | null;
  targetRow: HTMLElement | null;
  dropPos: DropPosition | null;
  dropRootBottom: boolean;
  dropDelete?: boolean;
  cloneCel?: { celId: string; trackNodeId: string };
  cropZoneTransfer?: boolean;
}

const MASK_RAIL_COLORS: Record<Exclude<MaskMode, "normal">, string> = {
  clip: "#4f8ff7",
  erase: "#f87171",
  "alpha-mask": "#c084fc",
};

/**
 * Layers module: manages the hierarchical Layer & Folder tree UI,
 * visibility, opacity, inline rename, creation/deletion, and drag-and-drop reordering.
 */
export class LayersModule implements PrymaModule {
  readonly id = "mod-layers";

  private hub!: PrymaHub;
  private panelEl!: HTMLElement;
  private treeEl!: HTMLElement;
  private alphaLockBtn!: HTMLButtonElement;
  private lockBtn!: HTMLButtonElement;
  private opacityInput!: HTMLInputElement;
  private blendModeSelect!: SelectDropdownHandle<BlendMode | "__mixed__">;
  private maskModeSelect!: SelectDropdownHandle<MaskMode | "__mixed__">;
  private searchBtn!: HTMLButtonElement;
  private searchBarEl!: HTMLElement;
  private searchInput!: HTMLInputElement;
  private searchClearBtn!: HTMLButtonElement;
  private filterBtn!: HTMLButtonElement;
  private filterPopoverEl: HTMLElement | null = null;
  private filterOutsideHandler: ((e: PointerEvent) => void) | null = null;
  private filterEscapeHandler: ((e: KeyboardEvent) => void) | null = null;
  private searchOpen = false;
  private searchQuery = "";
  private readonly filterTypes = new Set<LayerTypeFilter>();
  private filterHasFx = false;
  private filterHasMask = false;
  private readonly filterColorIndices = new Set<number>();
  private filterNoColor = false;
  private activeFilterSets: FilterMatchSets | null = null;
  private deleteBtn!: HTMLButtonElement;

  private pointerDrag: PointerDragState | null = null;
  private suppressNextClick = false;
  private suppressNextVisClick = false;
  private readonly rowMeta = new Map<HTMLElement, RowMeta>();
  private readonly selectedIds = new Set<string>();
  private readonly selectedCloneCelIds = new Set<string>();
  private lastClickedId: string | null = null;
  private visibleNodeOrder: string[] = [];
  private contextMenuEl: HTMLElement | null = null;
  private fxHub!: FxHubPanel;
  private lastCopyAt = 0;
  private lastPasteAt = 0;
  private isSyncingMultiSelection = false;
  private isTimelinePlaying = false;
  private soloTriggerNodeId: string | null = null;
  private soloHiddenNodeIds = new Set<string>();
  private pendingOpacitySession: {
    beforeTl: TimelineData;
    nodeSnapshots: Array<{
      id: string;
      prevOpacity: number;
      hasAnimatedOpacity: boolean;
    }>;
  } | null = null;
  private readonly unsubscribers: Array<() => void> = [];

  init(hub: PrymaHub): void {
    this.hub = hub;
    this.fxHub = new FxHubPanel(hub, {
      onOpenTimelineLevels: (nodeId, frame) => {
        const target = this.resolveAdjustmentTarget(nodeId);
        if (!target) return;
        openLevelsModal({ hub: this.hub, node: target, timelineFrame: frame });
      },
      onOpenTimelineHsb: (nodeId, frame) => {
        const target = this.resolveAdjustmentTarget(nodeId);
        if (!target) return;
        openHsbModal(this.hub, { nodeId: target.id, frame });
      },
      onBakeAllFx: (node) => this.handleBakeAllFx(node),
    });
    this.mountPanel();
    this.bindEvents();
    this.renderTree();
    this.syncDeleteButton();
    this.syncTopToolbarButtons();
  }

  dispose(): void {
    this.closeContextMenu();
    this.closeFilterPopover();
    this.fxHub?.dispose();
    for (const unsub of this.unsubscribers) {
      unsub();
    }
    this.unsubscribers.length = 0;
    this.panelEl.remove();
  }

  private mountPanel(): void {
    this.panelEl = document.createElement("section");
    this.panelEl.className = "pryma-panel pryma-panel-layers";

    const header = document.createElement("div");
    header.className = "pryma-panel-header";

    const title = document.createElement("span");
    title.textContent = "Layers";

    const actions = document.createElement("div");
    actions.className = "pryma-panel-actions";

    this.searchBtn = document.createElement("button");
    this.searchBtn.type = "button";
    this.searchBtn.className = "pryma-icon-btn pryma-layers-search-toggle";
    setIcon(this.searchBtn, "search");
    this.searchBtn.title = "Search & Filter Layers (Cmd/Ctrl+F)";
    this.searchBtn.addEventListener("click", (e) => {
      e.stopPropagation();
      this.setSearchOpen(!this.searchOpen, true);
    });
    actions.appendChild(this.searchBtn);

    header.append(title, actions);

    const topToolbar = document.createElement("div");
    topToolbar.className = "pryma-layers-toolbar";

    this.alphaLockBtn = document.createElement("button");
    this.alphaLockBtn.type = "button";
    this.alphaLockBtn.className = "pryma-icon-btn";
    setIcon(this.alphaLockBtn, "alphaLock");
    this.alphaLockBtn.title = "Alpha Lock (preserve transparent pixels)";
    this.alphaLockBtn.addEventListener("click", () =>
      this.toggleSelectedAlphaLock()
    );

    this.lockBtn = document.createElement("button");
    this.lockBtn.type = "button";
    this.lockBtn.className = "pryma-icon-btn";
    setIcon(this.lockBtn, "lock");
    this.lockBtn.title = "Lock Layer / Folder";
    this.lockBtn.addEventListener("click", () => this.toggleSelectedLock());

    const opacityGroup = document.createElement("div");
    opacityGroup.className = "pryma-layers-opacity-group";

    const opacityLbl = document.createElement("span");
    opacityLbl.className = "pryma-layers-opacity-label";
    opacityLbl.textContent = "Opacity";

    this.opacityInput = document.createElement("input");
    this.opacityInput.type = "text";
    this.opacityInput.inputMode = "numeric";
    this.opacityInput.min = "0";
    this.opacityInput.max = "100";
    this.opacityInput.maxLength = 3;
    this.opacityInput.value = "100";
    this.opacityInput.className = "pryma-option-input pryma-layers-opacity-input";
    this.opacityInput.title = "Selected Layer/Folder Opacity";

    attachLabelScrub(opacityLbl, this.opacityInput, { dispatchChangeLive: false });

    this.opacityInput.addEventListener("input", () => {
      const parsed = Number.parseInt(this.opacityInput.value.trim(), 10);
      if (Number.isNaN(parsed)) return;
      const nextVal = Math.max(0, Math.min(100, parsed));
      this.previewSelectedOpacity(nextVal);
    });
    this.opacityInput.addEventListener("change", () => {
      const parsed = Number.parseInt(this.opacityInput.value.trim(), 10);
      const nextVal = Number.isNaN(parsed)
        ? 100
        : Math.max(0, Math.min(100, parsed));
      this.opacityInput.value = String(nextVal);
      this.applySelectedOpacity(nextVal);
    });
    this.opacityInput.addEventListener("keydown", (e) => {
      if (e.key === "Enter") {
        e.preventDefault();
        this.opacityInput.blur();
      } else if (e.key === "Escape") {
        e.preventDefault();
        this.revertPendingOpacity();
        this.syncTopToolbarOpacity();
        this.opacityInput.blur();
      }
    });

    opacityGroup.append(opacityLbl, this.opacityInput);

    topToolbar.append(this.alphaLockBtn, this.lockBtn, opacityGroup);

    const fxToolbar = document.createElement("div");
    fxToolbar.className = "pryma-layers-toolbar pryma-layers-fx-toolbar";

    this.blendModeSelect = createSelectDropdown<BlendMode | "__mixed__">({
      items: [],
      value: "normal",
      className: "pryma-layers-select pryma-layers-blend-select",
      title: "Blend Mode",
      onChange: (val) => {
        if (!val || val === "__mixed__") return;
        this.applySelectedBlendMode(val as BlendMode);
      },
    });

    this.maskModeSelect = createSelectDropdown<MaskMode | "__mixed__">({
      items: [],
      value: "normal",
      className: "pryma-layers-select pryma-layers-mask-select",
      title: "Mask Mode",
      onChange: (val) => {
        if (!val || val === "__mixed__") return;
        this.applySelectedMaskMode(val as MaskMode);
      },
    });

    fxToolbar.append(this.blendModeSelect.element, this.maskModeSelect.element);

    this.searchBarEl = document.createElement("div");
    this.searchBarEl.className = "pryma-layers-toolbar pryma-layers-search-bar";
    this.searchBarEl.hidden = true;

    const searchWrap = document.createElement("div");
    searchWrap.className = "pryma-layers-search-wrap";

    const searchLeadIcon = document.createElement("span");
    searchLeadIcon.className = "pryma-layers-search-icon";
    setIcon(searchLeadIcon, "search");

    this.searchInput = document.createElement("input");
    this.searchInput.type = "text";
    this.searchInput.className = "pryma-layers-search-input";
    this.searchInput.placeholder = "Search layers...";
    this.searchInput.spellcheck = false;
    this.searchInput.autocomplete = "off";
    this.searchInput.addEventListener("input", () => {
      this.searchQuery = this.searchInput.value;
      this.syncSearchControls();
      this.renderTree();
    });
    this.searchInput.addEventListener("keydown", (e) => {
      if (e.key === "Escape") {
        e.preventDefault();
        e.stopPropagation();
        if (this.filterPopoverEl) {
          this.closeFilterPopover();
        } else if (this.searchQuery.length > 0) {
          this.searchQuery = "";
          this.searchInput.value = "";
          this.syncSearchControls();
          this.renderTree();
        } else if (!this.isFilterActive()) {
          this.setSearchOpen(false);
        } else {
          this.searchInput.blur();
        }
      } else if (e.key === "Enter") {
        e.preventDefault();
        this.searchInput.blur();
      }
    });

    this.searchClearBtn = document.createElement("button");
    this.searchClearBtn.type = "button";
    this.searchClearBtn.className = "pryma-layers-search-clear";
    setIcon(this.searchClearBtn, "close");
    this.searchClearBtn.title = "Clear search";
    this.searchClearBtn.hidden = true;
    this.searchClearBtn.addEventListener("click", (e) => {
      e.stopPropagation();
      this.searchQuery = "";
      this.searchInput.value = "";
      this.syncSearchControls();
      this.renderTree();
      this.searchInput.focus();
    });

    searchWrap.append(searchLeadIcon, this.searchInput, this.searchClearBtn);

    this.filterBtn = document.createElement("button");
    this.filterBtn.type = "button";
    this.filterBtn.className = "pryma-icon-btn pryma-layers-filter-btn";
    setIcon(this.filterBtn, "filter");
    this.filterBtn.title = "Filter layers by type, FX, mask, or color";
    this.filterBtn.addEventListener("click", (e) => {
      e.stopPropagation();
      this.toggleFilterPopover();
    });

    this.searchBarEl.append(searchWrap, this.filterBtn);

    this.treeEl = document.createElement("div");
    this.treeEl.className = "pryma-layers-tree";
    this.treeEl.addEventListener("click", (e) => {
      if (e.target !== this.treeEl) return;
      this.selectedIds.clear();
      this.selectedCloneCelIds.clear();
      this.lastClickedId = null;
      this.hub.doc.setSelectedNodeIds([]);
      this.hub.doc.setActiveNode(null);
      this.renderTree();
      this.emitSelectionChanged();
      this.syncDeleteButton();
      this.syncTopToolbarButtons();
    });

    const footer = document.createElement("div");
    footer.className = "pryma-layers-footer";

    const addLayerBtn = document.createElement("button");
    addLayerBtn.type = "button";
    addLayerBtn.className = "pryma-icon-btn";
    setIcon(addLayerBtn, "plusSquare");
    addLayerBtn.title = "New Layer (Cmd/Ctrl+Shift+N)";
    addLayerBtn.addEventListener("click", () => this.handleAddNode("layer"));

    const addFolderBtn = document.createElement("button");
    addFolderBtn.type = "button";
    addFolderBtn.className = "pryma-icon-btn";
    setIcon(addFolderBtn, "folderPlus");
    addFolderBtn.title = "New Folder (Cmd/Ctrl+Shift+F)";
    addFolderBtn.addEventListener("click", () => this.handleAddNode("folder"));

    this.deleteBtn = document.createElement("button");
    this.deleteBtn.type = "button";
    this.deleteBtn.className = "pryma-icon-btn";
    setIcon(this.deleteBtn, "trash");
    this.deleteBtn.title = "Delete Active Layer/Folder";
    this.deleteBtn.addEventListener("click", () => this.handleDeleteActive());

    footer.append(addLayerBtn, addFolderBtn, this.deleteBtn);

    this.panelEl.append(header, this.searchBarEl, topToolbar, fxToolbar, this.treeEl, footer);
    this.panelEl.addEventListener("contextmenu", (e) => {
      e.preventDefault();
      e.stopPropagation();
      this.openContextMenu(e.clientX, e.clientY);
    });
    this.hub.ui.registerRightPanel({
      id: "layers",
      title: "Layers",
      iconId: "layersPanel",
      iconSvg: getIconSvg("layersPanel"),
      element: this.panelEl,
      dockable: true,
    });
  }

  private bindEvents(): void {
    const refresh = () => {
      this.syncSelectionWithDocument();
      this.renderTree();
      this.syncDeleteButton();
      this.syncTopToolbarButtons();
    };

    this.unsubscribers.push(
      this.hub.events.on("document:created", () => {
        this.soloTriggerNodeId = null;
        this.soloHiddenNodeIds.clear();
        this.closeFilterPopover();
        this.resetSearchAndFilters(false);
        refresh();
      }),
      this.hub.events.on("layer:added", refresh),
      this.hub.events.on("layer:removed", refresh),
      this.hub.events.on("layer:updated", refresh),
      this.hub.events.on("smart-object:changed", refresh),
      this.hub.events.on("layer:reordered", refresh),
      this.hub.events.on("timeline:changed", refresh),
      this.hub.events.on("timeline:frame-changed", () => {
        this.updateDrawEditableIconsInDom();
      }),
      this.hub.events.on("timeline:playback-changed", ({ playing }) => {
        this.isTimelinePlaying = playing;
        this.updateDrawEditableIconsInDom();
      }),
      this.hub.events.on("layer:selected", ({ nodeId, fromTimelineScrub, explicit }) => {
        if (this.isSyncingMultiSelection) return;
        if (fromTimelineScrub) {
          this.updateDrawEditableIconsInDom();
          return;
        }
        if (nodeId && (explicit || !this.selectedIds.has(nodeId))) {
          this.selectedCloneCelIds.clear();
          this.selectedIds.clear();
          this.selectedIds.add(nodeId);
          this.lastClickedId = nodeId;
        }
        let expandedChanged = false;
        if (nodeId) {
          let cur = this.hub.doc.findNode(nodeId);
          while (cur && cur.parentId) {
            const parent = this.hub.doc.findNode(cur.parentId);
            if (!parent) break;
            if (parent.kind === "folder" && !parent.expanded) {
              parent.expanded = true;
              expandedChanged = true;
            }
            cur = parent;
          }
        }
        if (expandedChanged) {
          this.renderTree();
          this.emitSelectionChanged();
        } else {
          this.updateSelectionClasses();
        }
        if (nodeId) {
          for (const [el, meta] of this.rowMeta) {
            if (meta.node.id === nodeId) {
              el.scrollIntoView({ block: "nearest" });
              break;
            }
          }
        }
        this.syncDeleteButton();
        this.syncTopToolbarButtons();
      }),
      this.hub.events.on("layers:delete-active", () => {
        this.handleDeleteActive();
      }),
      this.hub.events.on("levels:open", ({ nodeId, frame }) => {
        this.handleOpenLevels(nodeId, frame);
      }),
      this.hub.events.on("hsb:open", ({ nodeId, frame }) => {
        this.handleOpenHsb(nodeId, frame);
      }),
      this.hub.events.on("settings:color-scheme-changed", () => {
        this.renderTree();
        if (this.filterPopoverEl) {
          this.renderFilterPopoverContent(this.filterPopoverEl);
        }
      }),
      this.hub.events.on("timeline:cels-selected", ({ layerIds, cloneCelIds }) => {
        if (this.isSyncingMultiSelection) return;
        this.isSyncingMultiSelection = true;
        try {
          this.selectedIds.clear();
          for (const id of layerIds) {
            if (this.hub.doc.findNode(id)) {
              this.selectedIds.add(id);
            }
          }
          this.selectedCloneCelIds.clear();
          for (const cid of cloneCelIds) {
            this.selectedCloneCelIds.add(cid);
          }
          if (layerIds.length > 0) {
            this.lastClickedId = layerIds[layerIds.length - 1];
          }
          this.updateSelectionClasses();
          this.syncDeleteButton();
          this.syncTopToolbarButtons();
        } finally {
          this.isSyncingMultiSelection = false;
        }
      })
    );

    const onKeyDown = (e: KeyboardEvent) => {
      if (!this.hub.doc.hasActiveDocument()) return;

      if (
        this.hub.hotkeys.matches(e, "layers.search") &&
        (e.target === this.searchInput || !isInputFocused(e.target))
      ) {
        e.preventDefault();
        this.hub.ui.openRightPanel("layers");
        this.setSearchOpen(true, true);
        return;
      }

      if (isInputFocused(e.target)) return;

      if (this.hub.hotkeys.matches(e, "layers.new-layer")) {
        e.preventDefault();
        this.handleAddNode("layer");
        return;
      }
      if (this.hub.hotkeys.matches(e, "layers.new-folder")) {
        e.preventDefault();
        this.handleAddNode("folder");
        return;
      }
      if (this.hub.hotkeys.matches(e, "layers.duplicate")) {
        e.preventDefault();
        this.handleDuplicate();
        return;
      }
      if (this.hub.hotkeys.matches(e, "layers.merge")) {
        e.preventDefault();
        this.handleMergeSelected();
        return;
      }
      if (this.hub.hotkeys.matches(e, "layers.levels-last")) {
        e.preventDefault();
        this.handleOpenLevels(undefined, undefined, true);
        return;
      }
      if (this.hub.hotkeys.matches(e, "layers.levels")) {
        e.preventDefault();
        this.handleOpenLevels();
        return;
      }
      if (this.hub.hotkeys.matches(e, "layers.hsb-last")) {
        e.preventDefault();
        this.handleOpenHsb(undefined, undefined, true);
        return;
      }
      if (this.hub.hotkeys.matches(e, "layers.hsb")) {
        e.preventDefault();
        this.handleOpenHsb();
        return;
      }

      if (!(e.ctrlKey || e.metaKey) || e.altKey || e.shiftKey) return;

      if (e.code === "KeyG") {
        e.preventDefault();
        if (this.selectedIds.size > 1) {
          this.handleGroupSelected();
        } else {
          this.handleAddNode("folder");
        }
      } else if (e.code === "KeyC") {
        e.preventDefault();
        this.lastCopyAt = performance.now();
        this.handleCopy();
      } else if (e.code === "KeyV") {
        e.preventDefault();
        this.lastPasteAt = performance.now();
        void this.handlePaste();
      }
    };

    const onCopy = (e: ClipboardEvent) => {
      if (!this.hub.doc.hasActiveDocument()) return;
      if (isInputFocused(e.target)) return;
      e.preventDefault();
      if (performance.now() - this.lastCopyAt < 80) return;
      this.handleCopy();
    };

    const onPaste = (e: ClipboardEvent) => {
      if (!this.hub.doc.hasActiveDocument()) return;
      if (isInputFocused(e.target)) return;
      e.preventDefault();
      if (performance.now() - this.lastPasteAt < 80) return;
      const items = e.clipboardData?.items;
      let imageBlob: Blob | undefined;
      if (items) {
        for (const item of items) {
          if (item.type.startsWith("image/")) {
            imageBlob = item.getAsFile() ?? undefined;
            break;
          }
        }
      }
      void this.handlePaste(imageBlob);
    };

    const onWindowBlur = () => {
      // If user switches to another app (e.g. Photoshop or browser), prefer OS clipboard on next Paste
      this.hub.clipboard.onWindowBlur();
    };

    window.addEventListener("keydown", onKeyDown);
    document.addEventListener("copy", onCopy);
    document.addEventListener("paste", onPaste);
    window.addEventListener("blur", onWindowBlur);
    window.addEventListener("pointermove", this.onWindowPointerMove);
    window.addEventListener("pointerup", this.onWindowPointerUp);
    this.unsubscribers.push(() => {
      window.removeEventListener("keydown", onKeyDown);
      document.removeEventListener("copy", onCopy);
      document.removeEventListener("paste", onPaste);
      window.removeEventListener("blur", onWindowBlur);
      window.removeEventListener("pointermove", this.onWindowPointerMove);
      window.removeEventListener("pointerup", this.onWindowPointerUp);
    });
  }

  private handleAddNode(kind: "layer" | "folder"): void {
    const state = this.hub.doc.getState();
    const active = this.hub.doc.getActiveNode();
    const prevActiveId = state.activeNodeId;
    const { parentId, index: insertIndex } = resolveNodeInsertPlacement(
      state.nodes,
      active,
      kind
    );

    const node =
      kind === "folder"
        ? this.hub.doc.createFolderNode(undefined, parentId)
        : this.hub.doc.createLayerNode(undefined, parentId);

    this.hub.history.execute(
      createAddNodeCommand(this.hub.doc, node, parentId, insertIndex, prevActiveId)
    );
  }

  private resolveAdjustmentTarget(nodeId?: string): DocumentNode | null {
    if (!this.hub.doc.hasActiveDocument()) return null;
    const targets = this.getTargetSelectedNodes();
    const target = nodeId
      ? this.hub.doc.findNode(nodeId)
      : (this.hub.doc.getActiveNode() ?? targets[0] ?? null);
    if (!target || this.hub.doc.isNodeLocked(target)) return null;
    if (
      !nodeId &&
      target.kind === "layer" &&
      !this.isRowDrawEditable(target.id) &&
      !this.selectedIds.has(target.id)
    ) {
      return null;
    }
    return target;
  }

  private handleOpenLevels(
    nodeId?: string,
    frame?: number,
    applyLast = false
  ): void {
    const target = this.resolveAdjustmentTarget(nodeId);
    if (!target) return;
    if (frame !== undefined) {
      openLevelsModal({
        hub: this.hub,
        node: target,
        timelineFrame: frame,
        applyLast,
      });
      return;
    }
    this.openFxEditor(target.id, "levels");
  }

  private handleOpenHsb(
    nodeId?: string,
    frame?: number,
    applyLast = false
  ): void {
    const target = this.resolveAdjustmentTarget(nodeId);
    if (!target) return;
    if (frame !== undefined) {
      openHsbModal(this.hub, {
        nodeId: target.id,
        frame,
        applyLast,
      });
      return;
    }
    this.openFxEditor(target.id, "hsb");
  }

  private handleDeleteActive(explicitTargetIds?: string[]): void {
    const state = this.hub.doc.getState();

    // Delete any selected clone cels cleanly without touching original source layers
    const hadOnlyCloneSelection =
      !explicitTargetIds &&
      this.selectedCloneCelIds.size > 0 &&
      this.selectedIds.size === 0;
    if (!explicitTargetIds && this.selectedCloneCelIds.size > 0) {
      const removeSet = new Set(this.selectedCloneCelIds);
      const beforeTl = state.timeline;
      const beforeSnap: TimelineData = {
        ...beforeTl,
        tracks: beforeTl.tracks.map((t) => this.cloneTimelineTrack(t)),
        playRanges: beforeTl.playRanges?.map((r) => ({ ...r })),
        ...(beforeTl.customRange ? { customRange: { ...beforeTl.customRange } } : {}),
      };
      const afterSnap: TimelineData = {
        ...beforeTl,
        tracks: beforeTl.tracks.map((t) => ({
          ...this.cloneTimelineTrack(t),
          cels: t.cels
            .filter((c) => !(c.isClone && removeSet.has(c.id)))
            .map((c) => ({ ...c })),
        })),
        playRanges: beforeTl.playRanges?.map((r) => ({ ...r })),
        ...(beforeTl.customRange ? { customRange: { ...beforeTl.customRange } } : {}),
      };
      let maxFrame = 1;
      for (const t of afterSnap.tracks) {
        for (const c of t.cels) {
          maxFrame = Math.max(maxFrame, c.startFrame + Math.max(1, c.duration));
        }
      }
      afterSnap.totalFrames = maxFrame;

      this.selectedCloneCelIds.clear();
      const cmd: Command = {
        id: crypto.randomUUID(),
        label: "Layers: Delete Clone Cel",
        execute: () => {
          this.hub.doc.setTimelineData(afterSnap);
        },
        undo: () => {
          this.hub.doc.setTimelineData(beforeSnap);
        },
      };
      this.hub.history.execute(cmd);
      if (hadOnlyCloneSelection) {
        this.updateSelectionClasses();
        this.syncDeleteButton();
        return;
      }
    }

    const targetIds = explicitTargetIds
      ? [...explicitTargetIds]
      : Array.from(this.selectedIds);
    if (targetIds.length === 0) return;

    const targetSet = new Set(targetIds);
    // Filter out descendants whose ancestor folder is already in the deletion set
    const topTargets = targetIds.filter((id) => {
      let cur = this.hub.doc.findNode(id);
      while (cur && cur.parentId) {
        if (targetSet.has(cur.parentId)) return false;
        cur = this.hub.doc.findNode(cur.parentId);
      }
      return true;
    });

    // Ensure at least one root node remains in the document
    const rootDeletes = topTargets.filter((id) => {
      const n = this.hub.doc.findNode(id);
      return n?.parentId === null;
    });
    if (state.nodes.length - rootDeletes.length < 1) {
      if (topTargets.length === 1) return;
      // Skip the last root node if deleting multiple
      const skipId = rootDeletes[rootDeletes.length - 1];
      const idx = topTargets.indexOf(skipId);
      if (idx !== -1) topTargets.splice(idx, 1);
    }

    for (const id of topTargets) {
      const targetNode = this.hub.doc.findNode(id);
      if (targetNode && !this.hub.doc.isNodeLocked(targetNode)) {
        this.hub.history.execute(createRemoveNodeCommand(this.hub.doc, id));
      }
    }
    this.emitSelectionChanged();
  }

  private syncDeleteButton(): void {
    const state = this.hub.doc.getState();
    const hasDeletableSelectedNode = Array.from(this.selectedIds).some((id) => {
      const node = this.hub.doc.findNode(id);
      return (
        node !== null &&
        !this.hub.doc.isNodeLocked(node) &&
        !(state.nodes.length <= 1 && node.parentId === null)
      );
    });
    const canDelete =
      this.selectedCloneCelIds.size > 0 || hasDeletableSelectedNode;
    this.deleteBtn.disabled = !canDelete;
  }

  private getTargetSelectedNodes(): DocumentNode[] {
    if (!this.hub.doc.hasActiveDocument()) return [];
    const ids =
      this.selectedIds.size > 0
        ? Array.from(this.selectedIds)
        : (() => {
            const active = this.hub.doc.getActiveNode();
            return active ? [active.id] : [];
          })();
    const out: DocumentNode[] = [];
    for (const id of ids) {
      const node = this.hub.doc.findNode(id);
      if (node) out.push(node);
    }
    return out;
  }

  private syncTopToolbarButtons(): void {
    if (!this.alphaLockBtn || !this.lockBtn) return;
    const targets = this.getTargetSelectedNodes();
    const layerTargets = targets.filter((n) => n.kind === "layer");

    const alphaActive =
      layerTargets.length > 0 && layerTargets.every((l) => Boolean(l.alphaLocked));
    this.alphaLockBtn.disabled = layerTargets.length === 0;
    this.alphaLockBtn.classList.toggle("is-active", alphaActive);

    const lockActive =
      targets.length > 0 && targets.every((n) => Boolean(n.locked));
    this.lockBtn.disabled = targets.length === 0;
    this.lockBtn.classList.toggle("is-active", lockActive);

    this.syncTopToolbarOpacity();
    this.syncTopToolbarFx();
  }

  private syncTopToolbarOpacity(): void {
    if (!this.opacityInput) return;
    const targets = this.getTargetSelectedNodes();
    this.opacityInput.disabled = targets.length === 0;
    if (document.activeElement === this.opacityInput) return;
    if (targets.length === 0) {
      this.opacityInput.value = "100";
      return;
    }
    const primary =
      this.hub.doc.getActiveNode() ?? targets[0];
    this.opacityInput.value = String(this.resolveNodeDisplayOpacity(primary));
  }

  private syncTopToolbarFx(): void {
    if (!this.blendModeSelect || !this.maskModeSelect) return;
    const targets = this.getTargetSelectedNodes();
    const hasTargets = targets.length > 0;
    this.blendModeSelect.setDisabled(!hasTargets);
    this.maskModeSelect.setDisabled(!hasTargets);

    const allFolders = hasTargets && targets.every((n) => n.kind === "folder");
    const coreBlendModes: BlendMode[] = [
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
    const blendModes: BlendMode[] = allFolders
      ? ["pass-through", ...coreBlendModes]
      : coreBlendModes;

    const distinctBlends = new Set(targets.map((n) => n.blendMode));
    const isMixedBlend = distinctBlends.size > 1;
    const blendItems: SelectDropdownOption<BlendMode | "__mixed__">[] = [];
    if (isMixedBlend) {
      blendItems.push({ value: "__mixed__", label: "Mixed", disabled: true });
    }
    for (const mode of blendModes) {
      blendItems.push({ value: mode, label: BLEND_MODE_LABELS[mode] });
    }
    this.blendModeSelect.setItems(blendItems);
    if (!hasTargets) {
      this.blendModeSelect.setValue("normal");
    } else if (isMixedBlend) {
      this.blendModeSelect.setValue("__mixed__");
    } else {
      this.blendModeSelect.setValue(targets[0].blendMode);
    }

    const maskModes: MaskMode[] = ["normal", "clip", "erase", "alpha-mask"];
    const distinctMasks = new Set(targets.map((n) => n.maskMode));
    const isMixedMask = distinctMasks.size > 1;
    const maskItems: SelectDropdownOption<MaskMode | "__mixed__">[] = [];
    if (isMixedMask) {
      maskItems.push({ value: "__mixed__", label: "Mixed", disabled: true });
    }
    for (const mode of maskModes) {
      maskItems.push({ value: mode, label: MASK_MODE_LABELS[mode] });
    }
    this.maskModeSelect.setItems(maskItems);
    if (!hasTargets) {
      this.maskModeSelect.setValue("normal");
    } else if (isMixedMask) {
      this.maskModeSelect.setValue("__mixed__");
    } else {
      this.maskModeSelect.setValue(targets[0].maskMode);
    }
  }

  private applySelectedBlendMode(mode: BlendMode): void {
    const targets = this.getTargetSelectedNodes().filter((n) => {
      if (mode === "pass-through" && n.kind !== "folder") return false;
      return n.blendMode !== mode;
    });
    if (targets.length === 0) return;

    if (targets.length === 1) {
      const node = targets[0];
      this.hub.history.execute(
        createUpdateNodePropCommand(
          this.hub.doc,
          node.id,
          `Blend: ${BLEND_MODE_LABELS[mode]}`,
          { blendMode: node.blendMode },
          { blendMode: mode }
        )
      );
      return;
    }

    const snapshot = targets.map((n) => ({ id: n.id, before: n.blendMode }));
    const cmd: Command = {
      id: crypto.randomUUID(),
      label: `Blend: ${BLEND_MODE_LABELS[mode]}`,
      execute: () => {
        for (const item of snapshot) {
          this.hub.doc.updateNodeProps(item.id, { blendMode: mode });
        }
      },
      undo: () => {
        for (const item of snapshot) {
          this.hub.doc.updateNodeProps(item.id, { blendMode: item.before });
        }
      },
    };
    this.hub.history.execute(cmd);
  }

  private applySelectedMaskMode(mode: MaskMode): void {
    const targets = this.getTargetSelectedNodes().filter((n) => n.maskMode !== mode);
    if (targets.length === 0) return;

    if (targets.length === 1) {
      const node = targets[0];
      this.hub.history.execute(
        createUpdateNodePropCommand(
          this.hub.doc,
          node.id,
          `Mask: ${MASK_MODE_LABELS[mode]}`,
          { maskMode: node.maskMode },
          { maskMode: mode }
        )
      );
      return;
    }

    const snapshot = targets.map((n) => ({ id: n.id, before: n.maskMode }));
    const cmd: Command = {
      id: crypto.randomUUID(),
      label: `Mask: ${MASK_MODE_LABELS[mode]}`,
      execute: () => {
        for (const item of snapshot) {
          this.hub.doc.updateNodeProps(item.id, { maskMode: mode });
        }
      },
      undo: () => {
        for (const item of snapshot) {
          this.hub.doc.updateNodeProps(item.id, { maskMode: item.before });
        }
      },
    };
    this.hub.history.execute(cmd);
  }

  private toggleSelectedAlphaLock(): void {
    const layers = this.getTargetSelectedNodes().filter((n) => n.kind === "layer");
    if (layers.length === 0) return;
    const nextVal = !layers.every((l) => Boolean(l.alphaLocked));
    const snapshot = layers.map((l) => ({
      id: l.id,
      before: Boolean(l.alphaLocked),
    }));
    const cmd: Command = {
      id: crypto.randomUUID(),
      label: nextVal ? "Enable Alpha Lock" : "Disable Alpha Lock",
      execute: () => {
        for (const item of snapshot) {
          this.hub.doc.updateNodeProps(item.id, { alphaLocked: nextVal });
        }
      },
      undo: () => {
        for (const item of snapshot) {
          this.hub.doc.updateNodeProps(item.id, { alphaLocked: item.before });
        }
      },
    };
    this.hub.history.execute(cmd);
  }

  private toggleSelectedLock(): void {
    const nodes = this.getTargetSelectedNodes();
    if (nodes.length === 0) return;
    const nextVal = !nodes.every((n) => Boolean(n.locked));
    const snapshot = nodes.map((n) => ({
      id: n.id,
      before: Boolean(n.locked),
    }));
    const cmd: Command = {
      id: crypto.randomUUID(),
      label: nextVal ? "Lock" : "Unlock",
      execute: () => {
        for (const item of snapshot) {
          this.hub.doc.updateNodeProps(item.id, { locked: nextVal });
        }
      },
      undo: () => {
        for (const item of snapshot) {
          this.hub.doc.updateNodeProps(item.id, { locked: item.before });
        }
      },
    };
    this.hub.history.execute(cmd);
  }

  private cloneTimelineForOpacity(src: TimelineData): TimelineData {
    return {
      ...src,
      playRanges: src.playRanges?.map((r) => ({ ...r })),
      ...(src.customRange ? { customRange: { ...src.customRange } } : {}),
      tracks: src.tracks.map((t) => ({
        ...this.cloneTimelineTrack(t),
        keyframes: t.keyframes.map((k) => ({
          ...k,
          inEase: { ...k.inEase },
          outEase: { ...k.outEase },
        })),
        opacityKeyframes: t.opacityKeyframes.map((k) => ({
          ...k,
          inEase: { ...k.inEase },
          outEase: { ...k.outEase },
        })),
      })),
    };
  }

  private captureOpacitySession(): {
    beforeTl: TimelineData;
    nodeSnapshots: Array<{
      id: string;
      prevOpacity: number;
      hasAnimatedOpacity: boolean;
    }>;
  } | null {
    const targets = this.getTargetSelectedNodes();
    if (targets.length === 0) return null;
    const state = this.hub.doc.getState();
    return {
      beforeTl: this.cloneTimelineForOpacity(state.timeline),
      nodeSnapshots: targets.map((node) => {
        const tr = state.timeline.tracks.find((t) => t.nodeId === node.id);
        return {
          id: node.id,
          prevOpacity: node.opacity,
          hasAnimatedOpacity: Boolean(tr && tr.opacityKeyframes.length > 0),
        };
      }),
    };
  }

  private buildAfterOpacityTimeline(
    baseTl: TimelineData,
    nodeSnapshots: Array<{ id: string; hasAnimatedOpacity: boolean }>,
    clamped: number
  ): TimelineData {
    const frame = baseTl.currentFrame;
    const afterTl = this.cloneTimelineForOpacity(baseTl);
    for (const snap of nodeSnapshots) {
      if (!snap.hasAnimatedOpacity) continue;
      const targetTrack = afterTl.tracks.find((t) => t.nodeId === snap.id);
      if (!targetTrack) continue;
      const existing = targetTrack.opacityKeyframes.find(
        (k) => k.frame === frame
      );
      if (existing) {
        existing.opacity = clamped;
      } else {
        const key: TimelineOpacityKey = {
          frame,
          opacity: clamped,
          inEase: createDefaultEaseSide("linear"),
          outEase: createDefaultEaseSide("linear"),
        };
        targetTrack.opacityKeyframes.push(key);
        targetTrack.opacityKeyframes.sort((a, b) => a.frame - b.frame);
      }
      afterTl.totalFrames = Math.max(afterTl.totalFrames, frame + 1);
    }
    return afterTl;
  }

  private previewSelectedOpacity(nextOpacity: number): void {
    if (!this.pendingOpacitySession) {
      this.pendingOpacitySession = this.captureOpacitySession();
    }
    const session = this.pendingOpacitySession;
    if (!session) return;

    const clamped = Math.max(0, Math.min(100, Math.round(nextOpacity)));
    const anyHasTrack = session.nodeSnapshots.some((s) => s.hasAnimatedOpacity);

    for (const snap of session.nodeSnapshots) {
      this.hub.doc.updateNodeProps(snap.id, { opacity: clamped });
    }
    if (anyHasTrack) {
      const afterTl = this.buildAfterOpacityTimeline(
        session.beforeTl,
        session.nodeSnapshots,
        clamped
      );
      this.hub.doc.setTimelineData(afterTl, true);
    }
  }

  private revertPendingOpacity(): void {
    const session = this.pendingOpacitySession;
    if (!session) return;
    this.pendingOpacitySession = null;

    const anyHasTrack = session.nodeSnapshots.some((s) => s.hasAnimatedOpacity);
    for (const snap of session.nodeSnapshots) {
      this.hub.doc.updateNodeProps(snap.id, { opacity: snap.prevOpacity });
    }
    if (anyHasTrack) {
      this.hub.doc.setTimelineData(
        this.cloneTimelineForOpacity(session.beforeTl),
        true
      );
    }
  }

  private applySelectedOpacity(nextOpacity: number): void {
    const session = this.pendingOpacitySession ?? this.captureOpacitySession();
    this.pendingOpacitySession = null;
    if (!session) return;

    const clamped = Math.max(0, Math.min(100, Math.round(nextOpacity)));
    const { beforeTl, nodeSnapshots } = session;
    const anyHasTrack = nodeSnapshots.some((s) => s.hasAnimatedOpacity);

    if (anyHasTrack) {
      const afterTl = this.buildAfterOpacityTimeline(
        beforeTl,
        nodeSnapshots,
        clamped
      );

      const cmd: Command = {
        id: crypto.randomUUID(),
        label: "Layer Opacity",
        execute: () => {
          for (const snap of nodeSnapshots) {
            this.hub.doc.updateNodeProps(snap.id, { opacity: clamped });
          }
          this.hub.doc.setTimelineData(
            this.cloneTimelineForOpacity(afterTl),
            true
          );
        },
        undo: () => {
          for (const snap of nodeSnapshots) {
            this.hub.doc.updateNodeProps(snap.id, { opacity: snap.prevOpacity });
          }
          this.hub.doc.setTimelineData(
            this.cloneTimelineForOpacity(beforeTl),
            true
          );
        },
      };
      this.hub.history.execute(cmd);
    } else {
      const changed = nodeSnapshots.some((s) => s.prevOpacity !== clamped);
      if (!changed) return;

      const cmd: Command = {
        id: crypto.randomUUID(),
        label: "Layer Opacity",
        execute: () => {
          for (const snap of nodeSnapshots) {
            this.hub.doc.updateNodeProps(snap.id, { opacity: clamped });
          }
        },
        undo: () => {
          for (const snap of nodeSnapshots) {
            this.hub.doc.updateNodeProps(snap.id, { opacity: snap.prevOpacity });
          }
        },
      };
      this.hub.history.execute(cmd);
    }
  }

  private renderTree(): void {
    const state = this.hub.doc.getState();
    this.syncSelectionWithDocument();
    this.visibleNodeOrder = [];
    this.rowMeta.clear();
    this.treeEl.innerHTML = "";

    const filterSets = this.isFilterActive()
      ? this.computeFilterMatchSets(state.nodes, state.timeline)
      : null;
    this.activeFilterSets = filterSets;
    this.treeEl.classList.toggle("is-filter-active", filterSets !== null);

    if (
      filterSets &&
      filterSets.visibleIds.size === 0 &&
      filterSets.matchedCloneIds.size === 0
    ) {
      const empty = document.createElement("div");
      empty.className = "pryma-layers-empty";

      const msg = document.createElement("span");
      msg.textContent = "No matching layers";

      const resetBtn = document.createElement("button");
      resetBtn.type = "button";
      resetBtn.className = "pryma-btn-compact";
      resetBtn.textContent = "Reset filters";
      resetBtn.addEventListener("click", () => this.resetSearchAndFilters(true));

      empty.append(msg, resetBtn);
      this.treeEl.appendChild(empty);
      return;
    }

    this.renderNodeList(state.nodes, null, [], state.activeNodeId);
  }

  private isFilterActive(): boolean {
    return (
      this.searchQuery.trim().length > 0 ||
      this.filterTypes.size > 0 ||
      this.filterHasFx ||
      this.filterHasMask ||
      this.filterColorIndices.size > 0 ||
      this.filterNoColor
    );
  }

  private hasNonTextFilter(): boolean {
    return (
      this.filterTypes.size > 0 ||
      this.filterHasFx ||
      this.filterHasMask ||
      this.filterColorIndices.size > 0 ||
      this.filterNoColor
    );
  }

  private setSearchOpen(open: boolean, focusInput = false): void {
    this.searchOpen = open;
    this.searchBarEl.hidden = !open;
    if (!open) {
      this.closeFilterPopover();
    }
    this.syncSearchControls();
    if (open && focusInput) {
      requestAnimationFrame(() => {
        this.searchInput.focus();
        this.searchInput.select();
      });
    }
  }

  private syncSearchControls(): void {
    const anyActive = this.isFilterActive();
    const nonTextActive = this.hasNonTextFilter();
    this.searchBtn.classList.toggle("is-active", this.searchOpen);
    this.searchBtn.classList.toggle("has-active-filter", anyActive);
    this.searchClearBtn.hidden = this.searchQuery.length === 0;
    this.filterBtn.classList.toggle("is-active", this.filterPopoverEl !== null);
    this.filterBtn.classList.toggle("has-active-filter", nonTextActive);
  }

  private resetSearchAndFilters(rerender: boolean): void {
    this.searchQuery = "";
    this.searchInput.value = "";
    this.filterTypes.clear();
    this.filterHasFx = false;
    this.filterHasMask = false;
    this.filterColorIndices.clear();
    this.filterNoColor = false;
    this.syncSearchControls();
    if (this.filterPopoverEl) {
      this.renderFilterPopoverContent(this.filterPopoverEl);
    }
    if (rerender) {
      this.renderTree();
    }
  }

  private getNodeTypeCategory(node: DocumentNode): LayerTypeFilter {
    if (node.kind === "folder") return "folder";
    if (isShapeLayer(node)) return "shape";
    if (isTextLayer(node)) return "text";
    if (isSmartObjectLayer(node)) return "smart";
    return "raster";
  }

  private getNodeColorIndex(node: DocumentNode): number {
    if (!node.color) return -1;
    const resolved = resolveUiColor(node.color).toLowerCase();
    return getUiColors().findIndex((c) => c.toLowerCase() === resolved);
  }

  private getNodeFxState(node: DocumentNode, timeline?: TimelineData): {
    hasCustomBlend: boolean;
    hasStackedFx: boolean;
    hasActiveStackedFx: boolean;
    hasStaticLevels: boolean;
    hasAnimLevels: boolean;
    hasStaticHsb: boolean;
    hasAnimHsb: boolean;
    hasCustomMask: boolean;
    hasAnyFx: boolean;
  } {
    const defaultBlend: BlendMode =
      node.kind === "folder" ? "pass-through" : "normal";
    const hasCustomBlend = node.blendMode !== defaultBlend;
    const tl =
      timeline ??
      (this.hub.doc.hasActiveDocument()
        ? this.hub.doc.getState().timeline
        : undefined);
    const nodeTrack = tl ? findTrackAtNode(tl, node.id) : undefined;
    const fxList = getNodeFxList(node);
    const hasStackedFx = fxList.length > 0;
    const hasActiveStackedFx = hasEnabledFx(node);
    const hasStaticLevels = fxList.some((i) => i.kind === "levels");
    const hasAnimLevels = Boolean(
      nodeTrack?.levelsKeyframes?.some((k) => !isDefaultLevels(k.levels))
    );
    const hasStaticHsb = fxList.some((i) => i.kind === "hsb");
    const hasAnimHsb = Boolean(
      nodeTrack?.hsbKeyframes?.some((k) => !isDefaultHsb(k.hsb))
    );
    const hasCustomLevels = hasStaticLevels || hasAnimLevels;
    const hasCustomHsb = hasStaticHsb || hasAnimHsb;
    const hasCustomMask = node.maskMode !== "normal";
    return {
      hasCustomBlend,
      hasStackedFx,
      hasActiveStackedFx,
      hasStaticLevels,
      hasAnimLevels,
      hasStaticHsb,
      hasAnimHsb,
      hasCustomMask,
      hasAnyFx: hasCustomBlend || hasStackedFx || hasCustomLevels || hasCustomHsb,
    };
  }

  private nodeMatchesFilter(
    node: DocumentNode,
    queryLower: string,
    timeline: TimelineData
  ): boolean {
    if (queryLower && !node.name.toLowerCase().includes(queryLower)) {
      return false;
    }
    if (
      this.filterTypes.size > 0 &&
      !this.filterTypes.has(this.getNodeTypeCategory(node))
    ) {
      return false;
    }
    if (this.filterHasFx && !this.getNodeFxState(node, timeline).hasAnyFx) {
      return false;
    }
    if (this.filterHasMask && node.maskMode === "normal") {
      return false;
    }
    if (this.filterColorIndices.size > 0 || this.filterNoColor) {
      const idx = this.getNodeColorIndex(node);
      const matchNone = this.filterNoColor && idx === -1;
      const matchColor = idx !== -1 && this.filterColorIndices.has(idx);
      if (!matchNone && !matchColor) return false;
    }
    return true;
  }

  private computeFilterMatchSets(
    roots: DocumentNode[],
    timeline: TimelineData
  ): FilterMatchSets {
    const queryLower = this.searchQuery.trim().toLowerCase();
    const visibleIds = new Set<string>();
    const matchedIds = new Set<string>();
    const matchedCloneIds = new Set<string>();

    const walk = (list: DocumentNode[]): boolean => {
      let anyVisible = false;
      for (const node of list) {
        const selfMatch = this.nodeMatchesFilter(node, queryLower, timeline);
        if (selfMatch) matchedIds.add(node.id);

        let childVisible = false;
        if (node.kind === "folder") {
          if (walk(node.children)) childVisible = true;
          if (node.isAnimated) {
            const track = timeline.tracks.find((t) => t.nodeId === node.id);
            if (track) {
              for (const cel of track.cels) {
                if (!cel.isClone) continue;
                const src =
                  node.children.find((c) => c.id === cel.layerId) ??
                  this.hub.doc.findNode(cel.layerId);
                if (src && this.nodeMatchesFilter(src, queryLower, timeline)) {
                  matchedCloneIds.add(cel.id);
                  childVisible = true;
                }
              }
            }
          }
        }

        if (selfMatch || childVisible) {
          visibleIds.add(node.id);
          anyVisible = true;
        }
      }
      return anyVisible;
    };

    walk(roots);
    return { visibleIds, matchedIds, matchedCloneIds };
  }

  private toggleFilterPopover(): void {
    if (this.filterPopoverEl) {
      this.closeFilterPopover();
      return;
    }

    const pop = document.createElement("div");
    pop.className = "pryma-context-menu pryma-layers-filter-popover";
    pop.addEventListener("pointerdown", (e) => e.stopPropagation());
    pop.addEventListener("contextmenu", (e) => {
      e.preventDefault();
      e.stopPropagation();
    });

    this.renderFilterPopoverContent(pop);
    document.body.appendChild(pop);

    const anchor = this.filterBtn.getBoundingClientRect();
    const popRect = pop.getBoundingClientRect();
    const left = Math.max(
      8,
      Math.min(anchor.right - popRect.width, window.innerWidth - popRect.width - 8)
    );
    const top = Math.max(
      8,
      Math.min(anchor.bottom + 4, window.innerHeight - popRect.height - 8)
    );
    pop.style.left = `${left}px`;
    pop.style.top = `${top}px`;

    this.filterOutsideHandler = (ev: PointerEvent) => {
      if (
        ev.target instanceof Node &&
        !pop.contains(ev.target) &&
        !this.filterBtn.contains(ev.target)
      ) {
        this.closeFilterPopover();
      }
    };
    window.addEventListener("pointerdown", this.filterOutsideHandler, true);
    this.filterEscapeHandler = (ev: KeyboardEvent) => {
      if (ev.key === "Escape") {
        ev.preventDefault();
        ev.stopPropagation();
        this.closeFilterPopover();
      }
    };
    window.addEventListener("keydown", this.filterEscapeHandler, true);
    this.filterPopoverEl = pop;
    this.syncSearchControls();
  }

  private closeFilterPopover(): void {
    if (this.filterOutsideHandler) {
      window.removeEventListener("pointerdown", this.filterOutsideHandler, true);
      this.filterOutsideHandler = null;
    }
    if (this.filterEscapeHandler) {
      window.removeEventListener("keydown", this.filterEscapeHandler, true);
      this.filterEscapeHandler = null;
    }
    if (this.filterPopoverEl) {
      this.filterPopoverEl.remove();
      this.filterPopoverEl = null;
    }
    if (this.searchBtn && this.filterBtn) {
      this.syncSearchControls();
    }
  }

  private renderFilterPopoverContent(pop: HTMLElement): void {
    pop.innerHTML = "";

    const header = document.createElement("div");
    header.className = "pryma-layers-filter-header";

    const heading = document.createElement("span");
    heading.className = "pryma-context-section-title";
    heading.textContent = "Filter Layers";

    const resetBtn = document.createElement("button");
    resetBtn.type = "button";
    resetBtn.className = "pryma-btn-compact pryma-layers-filter-reset";
    resetBtn.textContent = "Reset";
    resetBtn.disabled = !this.isFilterActive();
    resetBtn.addEventListener("click", () => {
      this.resetSearchAndFilters(true);
    });

    header.append(heading, resetBtn);
    pop.appendChild(header);

    // Type section
    const typeSection = document.createElement("div");
    typeSection.className = "pryma-layers-filter-section";
    const typeLabel = document.createElement("span");
    typeLabel.className = "pryma-layers-filter-label";
    typeLabel.textContent = "Type";
    const typeChips = document.createElement("div");
    typeChips.className = "pryma-layers-filter-chips";
    for (const opt of LAYER_TYPE_FILTER_OPTIONS) {
      const chip = document.createElement("button");
      chip.type = "button";
      chip.className = "pryma-btn-compact pryma-layers-filter-chip";
      if (this.filterTypes.has(opt.id)) chip.classList.add("is-active");
      chip.textContent = opt.label;
      chip.addEventListener("click", () => {
        if (this.filterTypes.has(opt.id)) {
          this.filterTypes.delete(opt.id);
        } else {
          this.filterTypes.add(opt.id);
        }
        this.syncSearchControls();
        this.renderFilterPopoverContent(pop);
        this.renderTree();
      });
      typeChips.appendChild(chip);
    }
    typeSection.append(typeLabel, typeChips);
    pop.appendChild(typeSection);

    // Effects section
    const fxSection = document.createElement("div");
    fxSection.className = "pryma-layers-filter-section";
    const fxLabel = document.createElement("span");
    fxLabel.className = "pryma-layers-filter-label";
    fxLabel.textContent = "Effects";
    const fxChips = document.createElement("div");
    fxChips.className = "pryma-layers-filter-chips";

    const fxBtn = document.createElement("button");
    fxBtn.type = "button";
    fxBtn.className = "pryma-btn-compact pryma-layers-filter-chip";
    if (this.filterHasFx) fxBtn.classList.add("is-active");
    fxBtn.textContent = "Has FX";
    fxBtn.addEventListener("click", () => {
      this.filterHasFx = !this.filterHasFx;
      this.syncSearchControls();
      this.renderFilterPopoverContent(pop);
      this.renderTree();
    });

    const maskBtn = document.createElement("button");
    maskBtn.type = "button";
    maskBtn.className = "pryma-btn-compact pryma-layers-filter-chip";
    if (this.filterHasMask) maskBtn.classList.add("is-active");
    maskBtn.textContent = "Has Mask";
    maskBtn.addEventListener("click", () => {
      this.filterHasMask = !this.filterHasMask;
      this.syncSearchControls();
      this.renderFilterPopoverContent(pop);
      this.renderTree();
    });

    fxChips.append(fxBtn, maskBtn);
    fxSection.append(fxLabel, fxChips);
    pop.appendChild(fxSection);

    // Color tag section
    const colorSection = document.createElement("div");
    colorSection.className = "pryma-layers-filter-section";
    const colorLabelRow = document.createElement("div");
    colorLabelRow.className = "pryma-layers-filter-label-row";
    const colorLabel = document.createElement("span");
    colorLabel.className = "pryma-layers-filter-label";
    colorLabel.textContent = "Color Tag";
    const noColorChip = document.createElement("button");
    noColorChip.type = "button";
    noColorChip.className = "pryma-btn-compact pryma-layers-filter-chip is-mini";
    if (this.filterNoColor) noColorChip.classList.add("is-active");
    noColorChip.textContent = "No Color";
    noColorChip.addEventListener("click", () => {
      this.filterNoColor = !this.filterNoColor;
      this.syncSearchControls();
      this.renderFilterPopoverContent(pop);
      this.renderTree();
    });
    colorLabelRow.append(colorLabel, noColorChip);

    const colorGrid = document.createElement("div");
    colorGrid.className = "pryma-tab-color-grid";
    const uiColors = getUiColors();
    for (let i = 0; i < uiColors.length; i++) {
      const hex = uiColors[i];
      const swatch = document.createElement("button");
      swatch.type = "button";
      swatch.className = "pryma-tab-color-swatch";
      if (this.filterColorIndices.has(i)) swatch.classList.add("is-selected");
      swatch.style.backgroundColor = hex;
      swatch.title = `Filter color ${i + 1}`;
      swatch.addEventListener("click", () => {
        if (this.filterColorIndices.has(i)) {
          this.filterColorIndices.delete(i);
        } else {
          this.filterColorIndices.add(i);
        }
        this.syncSearchControls();
        this.renderFilterPopoverContent(pop);
        this.renderTree();
      });
      colorGrid.appendChild(swatch);
    }
    colorSection.append(colorLabelRow, colorGrid);
    pop.appendChild(colorSection);
  }

  private renderNodeList(
    nodes: DocumentNode[],
    parentId: string | null,
    ancestorHasMore: boolean[],
    activeId: string | null,
    inheritedModes: Array<Exclude<MaskMode, "normal">> = [],
    inheritedOwners: string[] = [],
    parentIsIsolated = true,
    hasOuterContentBelow = false
  ): void {
    const parentNode = parentId ? this.hub.doc.findNode(parentId) : null;
    const animTrack =
      parentNode && parentNode.kind === "folder" && parentNode.isAnimated
        ? this.hub.doc.getState().timeline.tracks.find((t) => t.nodeId === parentNode.id)
        : undefined;

    if (animTrack && animTrack.cels.length > 0) {
      type DisplayEntry =
        | { kind: "node"; node: DocumentNode; index: number }
        | { kind: "clone"; source: DocumentNode; cel: TimelineCel };

      const entries: DisplayEntry[] = [];
      const orderedCels = [...animTrack.cels].sort(
        (a, b) => a.startFrame - b.startFrame
      );
      const addedOrigIds = new Set<string>();
      let celsInserted = false;

      const pushOrderedCels = () => {
        if (celsInserted) return;
        celsInserted = true;
        for (const cel of orderedCels) {
          if (!cel.isClone) {
            const idx = nodes.findIndex((n) => n.id === cel.layerId);
            if (idx !== -1 && !addedOrigIds.has(nodes[idx].id)) {
              addedOrigIds.add(nodes[idx].id);
              entries.push({ kind: "node", node: nodes[idx], index: idx });
            }
          } else {
            const src =
              nodes.find((n) => n.id === cel.layerId) ??
              this.hub.doc.findNode(cel.layerId);
            if (src) {
              entries.push({ kind: "clone", source: src, cel });
            }
          }
        }
        // Append any cel-role layers not yet present on the track
        for (let k = nodes.length - 1; k >= 0; k--) {
          const ch = nodes[k];
          if (
            ch.kind === "layer" &&
            (ch.timelineRole ?? "cel") === "cel" &&
            !addedOrigIds.has(ch.id)
          ) {
            addedOrigIds.add(ch.id);
            entries.push({ kind: "node", node: ch, index: k });
          }
        }
      };

      for (let i = nodes.length - 1; i >= 0; i--) {
        const ch = nodes[i];
        if (ch.kind === "layer" && (ch.timelineRole ?? "cel") === "cel") {
          pushOrderedCels();
        } else {
          entries.push({ kind: "node", node: ch, index: i });
        }
      }
      pushOrderedCels();

      const filterSets = this.activeFilterSets;
      const visibleEntries = filterSets
        ? entries.filter((entry) =>
            entry.kind === "clone"
              ? filterSets.matchedCloneIds.has(entry.cel.id)
              : filterSets.visibleIds.has(entry.node.id)
          )
        : entries;

      for (let idx = 0; idx < visibleEntries.length; idx++) {
        const entry = visibleEntries[idx];
        const hasMoreSiblings = idx < visibleEntries.length - 1;
        if (entry.kind === "clone") {
          this.treeEl.appendChild(
            this.createCloneCelRow(
              entry.source,
              entry.cel,
              parentId,
              ancestorHasMore,
              hasMoreSiblings
            )
          );
        } else {
          this.renderSingleNode(
            nodes,
            entry.node,
            entry.index,
            parentId,
            ancestorHasMore,
            hasMoreSiblings,
            activeId,
            inheritedModes,
            inheritedOwners,
            parentIsIsolated,
            hasOuterContentBelow
          );
        }
      }
      return;
    }

    // Top-most layers in render order appear first in the UI list
    const filterSets = this.activeFilterSets;
    const visibleIndices: number[] = [];
    for (let i = nodes.length - 1; i >= 0; i--) {
      if (!filterSets || filterSets.visibleIds.has(nodes[i].id)) {
        visibleIndices.push(i);
      }
    }
    for (let idx = 0; idx < visibleIndices.length; idx++) {
      const i = visibleIndices[idx];
      this.renderSingleNode(
        nodes,
        nodes[i],
        i,
        parentId,
        ancestorHasMore,
        idx < visibleIndices.length - 1,
        activeId,
        inheritedModes,
        inheritedOwners,
        parentIsIsolated,
        hasOuterContentBelow
      );
    }
  }

  private renderSingleNode(
    nodes: DocumentNode[],
    node: DocumentNode,
    i: number,
    parentId: string | null,
    ancestorHasMore: boolean[],
    hasMoreSiblings: boolean,
    activeId: string | null,
    inheritedModes: Array<Exclude<MaskMode, "normal">>,
    inheritedOwners: string[],
    parentIsIsolated: boolean,
    hasOuterContentBelow: boolean
  ): void {
      const directBaseMaskMode: Exclude<MaskMode, "normal"> | null =
        node.maskMode === "normal" &&
        i + 1 < nodes.length &&
        nodes[i + 1].maskMode !== "normal"
          ? (nodes[i + 1].maskMode as Exclude<MaskMode, "normal">)
          : null;
      const isMaskBase = directBaseMaskMode !== null;

      let maskBaseId: string | null = null;
      if (node.maskMode !== "normal") {
        for (let k = i - 1; k >= 0; k--) {
          if (nodes[k].maskMode === "normal") {
            maskBaseId = nodes[k].id;
            break;
          }
        }
      }

      const hasSiblingContentBelow = nodes
        .slice(0, i)
        .some((n) => n.visible && n.opacity > 0 && n.maskMode === "normal");

      let fxWarning: string | null = null;
      if (node.maskMode === "clip" && !maskBaseId) {
        fxWarning = "Clipping Mask has no base layer or folder below it";
      } else if (
        (node.maskMode === "erase" || node.maskMode === "alpha-mask") &&
        !maskBaseId &&
        (parentIsIsolated || !hasOuterContentBelow)
      ) {
        fxWarning = "Nothing below this layer/folder to mask or erase";
      } else if (
        node.kind === "folder" &&
        node.children.length === 0 &&
        (node.maskMode !== "normal" || node.blendMode !== "pass-through")
      ) {
        fxWarning = "Empty folder effect has no content to apply";
      }

      const railModes: Array<Exclude<MaskMode, "normal">> = [...inheritedModes];
      if (node.maskMode !== "normal") {
        railModes.push(node.maskMode);
      } else if (directBaseMaskMode) {
        railModes.push(directBaseMaskMode);
      }

      const rowOwners = [...inheritedOwners];
      if (isMaskBase) {
        rowOwners.push(node.id);
      }

      const childInheritedModes =
        node.maskMode === "normal" && directBaseMaskMode
          ? [...inheritedModes, directBaseMaskMode]
          : inheritedModes;
      const childOwners =
        node.maskMode === "normal" && isMaskBase
          ? [...inheritedOwners, node.id]
          : inheritedOwners;

      this.visibleNodeOrder.push(node.id);
      const row = this.createNodeRow(
        node,
        parentId,
        i,
        ancestorHasMore,
        hasMoreSiblings,
        node.id === activeId,
        isMaskBase,
        maskBaseId,
        railModes,
        rowOwners,
        fxWarning
      );
      this.treeEl.appendChild(row);

      if (node.kind === "folder" && (node.expanded || this.activeFilterSets !== null)) {
        const folderIsolated =
          node.blendMode !== "pass-through" || node.maskMode !== "normal";
        const folderOuterBelow = folderIsolated
          ? false
          : hasSiblingContentBelow || (!parentIsIsolated && hasOuterContentBelow);
        this.renderNodeList(
          node.children,
          node.id,
          [...ancestorHasMore, hasMoreSiblings],
          activeId,
          childInheritedModes,
          childOwners,
          folderIsolated,
          folderOuterBelow
        );
      }
  }

  private createCloneCelRow(
    source: DocumentNode,
    cel: TimelineCel,
    parentId: string | null,
    ancestorHasMore: boolean[],
    hasMoreSiblings: boolean
  ): HTMLElement {
    const row = document.createElement("div");
    row.className = "pryma-layer-row is-clone-cel";
    row.dataset.cloneCelId = cel.id;
    if (this.selectedCloneCelIds.has(cel.id)) {
      row.classList.add("is-selected");
    }
    row.style.paddingLeft = "8px";
    row.title = `Clone of ${source.name} (Frame ${cel.startFrame + 1})`;

    const visStub = document.createElement("span");
    visStub.className = "pryma-layer-vis is-clone-stub";
    const cloneEditable = this.isRowDrawEditable(source.id, cel.id);
    if (cloneEditable) {
      row.classList.add("is-draw-editable");
      visStub.classList.add("is-draw-editable");
    }
    setIcon(visStub, this.resolveEyeIconId(source, cloneEditable));
    if (source.color) {
      visStub.style.color = resolveUiColor(source.color);
    }
    row.appendChild(visStub);

    const depth = ancestorHasMore.length;
    for (let d = 0; d < depth; d++) {
      const guide = document.createElement("span");
      guide.className = "pryma-tree-guide";
      if (d < depth - 1) {
        if (ancestorHasMore[d]) guide.classList.add("is-pipe");
      } else {
        guide.classList.add(hasMoreSiblings ? "is-branch" : "is-elbow");
      }
      row.appendChild(guide);
    }

    const nameSpan = document.createElement("span");
    nameSpan.className = "pryma-layer-name";
    nameSpan.textContent = source.name;
    row.appendChild(nameSpan);

    const badge = document.createElement("span");
    badge.className = "pryma-layer-role-badge is-clone";
    badge.textContent = "Clone";
    badge.title = `Clone of ${source.name}`;
    row.appendChild(badge);

    row.addEventListener("click", (e) => {
      e.stopPropagation();
      if (this.suppressNextClick) return;
      if (e.metaKey || e.ctrlKey) {
        if (this.selectedCloneCelIds.has(cel.id)) {
          this.selectedCloneCelIds.delete(cel.id);
        } else {
          this.selectedCloneCelIds.add(cel.id);
        }
      } else {
        this.selectedIds.clear();
        this.selectedCloneCelIds.clear();
        this.selectedCloneCelIds.add(cel.id);
      }
      this.isSyncingMultiSelection = true;
      try {
        this.hub.doc.setSelectedNodeIds(Array.from(this.selectedIds));
        this.hub.doc.setActiveNode(source.id);
      } finally {
        this.isSyncingMultiSelection = false;
      }
      this.updateSelectionClasses();
      this.syncDeleteButton();
    });

    this.rowMeta.set(row, {
      node: source,
      parentId,
      index: -1,
      cloneCelId: cel.id,
    });

    if (parentId) {
      row.addEventListener("pointerdown", (e: PointerEvent) => {
        if (e.button !== 0 || this.activeFilterSets !== null) return;
        const target = e.target as HTMLElement;
        if (target.closest("button, input")) return;
        this.pointerDrag = {
          sourceId: cel.id,
          sourceRow: row,
          label: `${source.name} [Clone]`,
          startX: e.clientX,
          startY: e.clientY,
          active: false,
          ghostEl: null,
          targetRow: null,
          dropPos: null,
          dropRootBottom: false,
          cloneCel: { celId: cel.id, trackNodeId: parentId },
        };
      });
    }

    return row;
  }

  private createNodeRow(
    node: DocumentNode,
    parentId: string | null,
    index: number,
    ancestorHasMore: boolean[],
    hasMoreSiblings: boolean,
    isActive: boolean,
    isMaskBase: boolean,
    maskBaseId: string | null,
    railModes: Array<Exclude<MaskMode, "normal">>,
    rowOwners: string[],
    fxWarning: string | null
  ): HTMLElement {
    const row = document.createElement("div");
    row.className = "pryma-layer-row";
    row.dataset.nodeId = node.id;
    if (rowOwners.length > 0) {
      row.dataset.maskOwners = rowOwners.join(" ");
    }
    if (isActive) row.classList.add("is-active");
    if (this.selectedIds.has(node.id)) row.classList.add("is-selected");
    if (!node.visible) row.classList.add("is-hidden");
    if (isMaskBase) row.classList.add("is-mask-base");
    if (this.activeFilterSets && !this.activeFilterSets.matchedIds.has(node.id)) {
      row.classList.add("is-filter-context");
    }

    if (railModes.length > 0) {
      const shadows: string[] = [];
      for (let r = 0; r < railModes.length; r++) {
        const start = r * 3;
        shadows.push(`inset ${start + 2}px 0 0 ${MASK_RAIL_COLORS[railModes[r]]}`);
        if (r < railModes.length - 1) {
          shadows.push(`inset ${start + 3}px 0 0 #1e1e24`);
        }
      }
      row.style.boxShadow = shadows.join(", ");
    }

    if (node.maskMode !== "normal") {
      row.classList.add("is-masked-child");
    }
    row.style.paddingLeft = "8px";

    const visBtn = document.createElement("button");
    visBtn.type = "button";
    visBtn.className = "pryma-layer-vis";
    visBtn.dataset.nodeId = node.id;
    const hiddenByAncestor = node.visible && this.hub.doc.isHiddenByAncestor(node);
    const nodeEditable = this.isRowDrawEditable(node.id);
    if (nodeEditable) {
      row.classList.add("is-draw-editable");
      visBtn.classList.add("is-draw-editable");
    }
    setIcon(visBtn, this.resolveEyeIconId(node, nodeEditable));
    const baseVisTitle = !node.visible
      ? "Show"
      : hiddenByAncestor
        ? "Hidden by parent folder"
        : "Hide";
    visBtn.title = `${baseVisTitle} (Cmd/Ctrl+Click: Select Pixels, Alt+Click: Solo)`;
    if (hiddenByAncestor) row.classList.add("is-ancestor-hidden");
    if (node.color) {
      visBtn.style.color = resolveUiColor(node.color);
    }
    visBtn.addEventListener("pointerdown", (e) => {
      if (e.button !== 0 || e.metaKey || e.ctrlKey || e.altKey) return;
      e.preventDefault();
      e.stopPropagation();
      this.startEyeDrag(node.id, visBtn.getBoundingClientRect());
    });
    visBtn.addEventListener("click", (e) => {
      e.stopPropagation();
      if (this.suppressNextVisClick) {
        this.suppressNextVisClick = false;
        return;
      }
      if (e.metaKey || e.ctrlKey) {
        this.selectNodePixelsOnCanvas(node, e.shiftKey);
        return;
      }
      if (e.altKey) {
        this.toggleSoloVisibility(node);
        return;
      }
      this.hub.history.execute(
        createUpdateNodePropCommand(
          this.hub.doc,
          node.id,
          node.visible ? "Hide Layer" : "Show Layer",
          { visible: node.visible },
          { visible: !node.visible }
        )
      );
    });

    row.appendChild(visBtn);

    const depth = ancestorHasMore.length;
    for (let d = 0; d < depth; d++) {
      const guide = document.createElement("span");
      guide.className = "pryma-tree-guide";
      if (d < depth - 1) {
        if (ancestorHasMore[d]) {
          guide.classList.add("is-pipe");
        }
      } else {
        guide.classList.add(hasMoreSiblings ? "is-branch" : "is-elbow");
      }
      row.appendChild(guide);
    }

    if (node.maskMode !== "normal") {
      const maskArrow = document.createElement("span");
      maskArrow.className = `pryma-layer-mask-arrow mask-${node.maskMode}`;
      setIcon(maskArrow, "maskArrow");
      const baseNode = maskBaseId ? this.hub.doc.findNode(maskBaseId) : null;
      maskArrow.title = baseNode
        ? `${MASK_MODE_LABELS[node.maskMode]} → ${baseNode.name}`
        : MASK_MODE_LABELS[node.maskMode];
      row.appendChild(maskArrow);
    }

    if (node.kind === "folder") {
      const hasChildren = node.children.length > 0;
      const isExpandedWithChildren =
        hasChildren && (node.expanded || this.activeFilterSets !== null);
      const expBtn = document.createElement("button");
      expBtn.type = "button";
      expBtn.className = "pryma-folder-toggle";
      setIcon(expBtn, isExpandedWithChildren ? "folderOpen" : "folder");
      expBtn.title = !hasChildren
        ? "Empty group"
        : node.expanded
          ? "Collapse group"
          : "Expand group";
      expBtn.addEventListener("click", (e) => {
        e.stopPropagation();
        if (!hasChildren) return;
        this.hub.doc.updateNodeProps(node.id, { expanded: !node.expanded });
      });
      row.appendChild(expBtn);
    }

    const nameSpan = document.createElement("span");
    nameSpan.className = "pryma-layer-name";
    nameSpan.textContent = node.name;
    row.appendChild(nameSpan);

    for (const badge of this.hub.getLayerBadges(node)) {
      row.appendChild(badge);
    }

    if (node.kind === "folder" && node.isAnimated) {
      const addCelBtn = document.createElement("button");
      addCelBtn.type = "button";
      addCelBtn.className = "pryma-layer-state-badge is-add-cel";
      addCelBtn.textContent = "+";
      addCelBtn.title = "Add new frame cel at end of animated folder";
      addCelBtn.addEventListener("pointerdown", (e) => e.stopPropagation());
      addCelBtn.addEventListener("click", (e) => {
        e.stopPropagation();
        this.hub.events.emit("timeline:add-cel-to-folder", {
          folderId: node.id,
        });
      });
      row.appendChild(addCelBtn);
    }

    const {
      hasCustomBlend,
      hasActiveStackedFx,
      hasStaticLevels,
      hasAnimLevels,
      hasStaticHsb,
      hasAnimHsb,
      hasCustomMask,
    } = this.getNodeFxState(node);
    const fxList = getNodeFxList(node);
    const hasStackedFx = fxList.length > 0;
    const hasCustomLevels = hasStaticLevels || hasAnimLevels;
    const hasCustomHsb = hasStaticHsb || hasAnimHsb;

    if (fxWarning) {
      const warnIcon = document.createElement("span");
      warnIcon.className = "pryma-layer-fx-warning";
      setIcon(warnIcon, "warning");
      warnIcon.title = fxWarning;
      row.appendChild(warnIcon);
    }
    if (hasCustomMask) {
      const maskIcon = document.createElement("span");
      maskIcon.className = `pryma-layer-mask-indicator mask-${node.maskMode}`;
      setIcon(maskIcon, "maskFrame");
      const baseNode = maskBaseId ? this.hub.doc.findNode(maskBaseId) : null;
      maskIcon.title = baseNode
        ? `Mask: ${MASK_MODE_LABELS[node.maskMode]} → ${baseNode.name}`
        : `Mask: ${MASK_MODE_LABELS[node.maskMode]}`;
      row.appendChild(maskIcon);
    }
    if (hasCustomBlend || hasStackedFx || hasCustomLevels || hasCustomHsb) {
      const fxIndicator = document.createElement("button");
      fxIndicator.type = "button";
      fxIndicator.className =
        hasCustomBlend || hasActiveStackedFx || hasAnimLevels || hasAnimHsb
          ? "pryma-layer-fx-indicator"
          : "pryma-layer-fx-indicator is-muted";
      fxIndicator.textContent = "fx";
      const fxParts: string[] = [];
      if (hasCustomBlend) fxParts.push(`Blend: ${BLEND_MODE_LABELS[node.blendMode]}`);
      for (const item of fxList) {
        fxParts.push(
          item.enabled
            ? FX_KIND_LABELS[item.kind]
            : `${FX_KIND_LABELS[item.kind]} (off)`
        );
      }
      if (hasAnimLevels && !hasStaticLevels) fxParts.push("Levels (animated)");
      if (hasAnimHsb && !hasStaticHsb) fxParts.push("Hue / Saturation (animated)");
      fxIndicator.title = `${fxParts.join(" • ")} — click to open FX Hub`;
      fxIndicator.addEventListener("pointerdown", (e) => e.stopPropagation());
      fxIndicator.addEventListener("click", (e) => {
        e.stopPropagation();
        this.hub.doc.setActiveNode(node.id);
        this.fxHub.openAndFocus(node.id);
      });
      row.appendChild(fxIndicator);
    }
    if (node.kind === "layer" && node.alphaLocked) {
      const alphaBadge = document.createElement("button");
      alphaBadge.type = "button";
      alphaBadge.className = "pryma-layer-state-badge is-alpha-lock";
      setIcon(alphaBadge, "alphaLock");
      alphaBadge.title = "Alpha Lock enabled (click to unlock)";
      alphaBadge.addEventListener("click", (e) => {
        e.stopPropagation();
        this.hub.history.execute(
          createUpdateNodePropCommand(
            this.hub.doc,
            node.id,
            "Disable Alpha Lock",
            { alphaLocked: true },
            { alphaLocked: false }
          )
        );
      });
      row.appendChild(alphaBadge);
    }

    const lockedByAncestor = !node.locked && this.hub.doc.isNodeLocked(node);
    if (node.locked || lockedByAncestor) {
      const lockBadge = document.createElement("button");
      lockBadge.type = "button";
      lockBadge.className = "pryma-layer-state-badge is-lock";
      if (lockedByAncestor) lockBadge.classList.add("is-inherited");
      setIcon(lockBadge, "lock");
      lockBadge.title = node.locked
        ? "Locked (click to unlock)"
        : "Locked by parent folder";
      if (node.locked) {
        lockBadge.addEventListener("click", (e) => {
          e.stopPropagation();
          this.hub.history.execute(
            createUpdateNodePropCommand(
              this.hub.doc,
              node.id,
              node.kind === "folder" ? "Unlock Folder" : "Unlock Layer",
              { locked: true },
              { locked: false }
            )
          );
        });
      }
      row.appendChild(lockBadge);
    }

    if (node.cropZone) {
      const cropBadge = document.createElement("button");
      cropBadge.type = "button";
      cropBadge.className = "pryma-layer-state-badge is-crop-zone";
      if (!node.cropZone.showOnCanvas) {
        cropBadge.classList.add("is-hidden");
      }
      setIcon(cropBadge, "crop");
      cropBadge.title = node.cropZone.showOnCanvas
        ? "Export Crop Zone (click to edit, drag to move, Alt+drag to copy, right-click to hide)"
        : "Export Crop Zone hidden on canvas (click to edit, drag to move, Alt+drag to copy, right-click to show)";
      cropBadge.addEventListener("pointerdown", (e) => {
        if (e.button !== 0) return;
        e.stopPropagation();
        this.pointerDrag = {
          sourceId: node.id,
          sourceRow: row,
          sourceBadge: cropBadge,
          label: node.name,
          startX: e.clientX,
          startY: e.clientY,
          active: false,
          ghostEl: null,
          targetRow: null,
          dropPos: null,
          dropRootBottom: false,
          cropZoneTransfer: true,
        };
      });
      cropBadge.addEventListener("click", (e) => {
        if (this.suppressNextClick) {
          this.suppressNextClick = false;
          e.stopPropagation();
          return;
        }
        e.stopPropagation();
        this.hub.events.emit("crop-zones:focus", { nodeId: node.id });
      });
      cropBadge.addEventListener("contextmenu", (e) => {
        e.preventDefault();
        e.stopPropagation();
        if (!node.cropZone) return;
        const before = cloneExportCropZone(node.cropZone);
        const after = cloneExportCropZone(node.cropZone);
        after.showOnCanvas = !after.showOnCanvas;
        this.hub.history.execute(
          createUpdateNodePropCommand(
            this.hub.doc,
            node.id,
            after.showOnCanvas
              ? "Show Crop Zone on Canvas"
              : "Hide Crop Zone on Canvas",
            { cropZone: before },
            { cropZone: after }
          )
        );
      });
      row.appendChild(cropBadge);
    }

    row.addEventListener("dblclick", (e) => {
      const target = e.target as HTMLElement;
      if (target.closest("button, input")) return;
      e.stopPropagation();
      this.startInlineRename(nameSpan, node);
    });

    row.addEventListener("click", (e) => {
      if (this.suppressNextClick) {
        this.suppressNextClick = false;
        return;
      }
      this.handleRowClick(e, node.id);
    });

    row.addEventListener("contextmenu", (e) => {
      e.preventDefault();
      e.stopPropagation();
      if (!this.selectedIds.has(node.id)) {
        this.selectedIds.clear();
        this.selectedIds.add(node.id);
        this.lastClickedId = node.id;
        this.hub.doc.setSelectedNodeIds(Array.from(this.selectedIds));
        this.hub.doc.setActiveNode(node.id);
      }
      this.openContextMenu(e.clientX, e.clientY, node, nameSpan);
    });

    this.attachDragEvents(row, node, parentId, index);
    return row;
  }

  private startInlineRename(nameSpan: HTMLElement, node: DocumentNode): void {
    const input = document.createElement("input");
    input.type = "text";
    input.className = "pryma-layer-rename";
    input.value = node.name;

    let committed = false;
    const commit = () => {
      if (committed) return;
      committed = true;
      const nextName = input.value.trim() || node.name;
      if (nextName !== node.name) {
        this.hub.history.execute(
          createUpdateNodePropCommand(
            this.hub.doc,
            node.id,
            "Rename Layer",
            { name: node.name },
            { name: nextName }
          )
        );
      } else {
        this.renderTree();
      }
    };

    input.addEventListener("blur", commit);
    input.addEventListener("keydown", (e) => {
      if (e.key === "Enter") {
        e.preventDefault();
        input.blur();
      } else if (e.key === "Escape") {
        committed = true;
        this.renderTree();
      }
    });

    nameSpan.replaceWith(input);
    input.focus();
    input.select();
  }

  private attachDragEvents(
    row: HTMLElement,
    targetNode: DocumentNode,
    targetParentId: string | null,
    targetIndex: number
  ): void {
    this.rowMeta.set(row, {
      node: targetNode,
      parentId: targetParentId,
      index: targetIndex,
    });

    row.addEventListener("pointerdown", (e: PointerEvent) => {
      if (e.button !== 0 || this.activeFilterSets !== null) return;
      const target = e.target as HTMLElement;
      if (target.closest("button, input")) return;

      this.pointerDrag = {
        sourceId: targetNode.id,
        sourceRow: row,
        label: targetNode.kind === "folder" ? `📁 ${targetNode.name}` : targetNode.name,
        startX: e.clientX,
        startY: e.clientY,
        active: false,
        ghostEl: null,
        targetRow: null,
        dropPos: null,
        dropRootBottom: false,
      };
    });
  }

  private readonly onWindowPointerMove = (e: PointerEvent): void => {
    const drag = this.pointerDrag;
    if (!drag) return;

    if (!drag.active) {
      if (Math.hypot(e.clientX - drag.startX, e.clientY - drag.startY) < 5) {
        return;
      }
      drag.active = true;
      if (drag.cropZoneTransfer) {
        drag.sourceBadge?.classList.add("is-dragging");
      } else {
        drag.sourceRow.classList.add("is-dragging");
      }

      const ghost = document.createElement("div");
      ghost.className = "pryma-right-drag-ghost";
      if (drag.cropZoneTransfer) {
        ghost.innerHTML = getIconSvg("crop");
        const text = document.createElement("span");
        text.textContent = drag.label;
        ghost.appendChild(text);
      } else {
        ghost.textContent = drag.label;
      }
      document.body.appendChild(ghost);
      drag.ghostEl = ghost;
    }

    this.updatePointerDropTarget(e.clientX, e.clientY);

    if (drag.ghostEl) {
      const isDelete = Boolean(drag.cropZoneTransfer && drag.dropDelete);
      const isCopy = !isDelete && e.altKey && !drag.cloneCel;
      if (drag.cropZoneTransfer) {
        const textEl = drag.ghostEl.querySelector("span");
        if (textEl) {
          textEl.textContent = isDelete
            ? `Delete: ${drag.label}`
            : isCopy
              ? `Copy: ${drag.label}`
              : `Move: ${drag.label}`;
        }
      } else {
        drag.ghostEl.textContent = isCopy ? `+ ${drag.label}` : drag.label;
      }
      drag.ghostEl.classList.toggle("is-copy", isCopy);
      drag.ghostEl.classList.toggle("is-danger", isDelete);

      const ghostRect = drag.ghostEl.getBoundingClientRect();
      const left =
        this.hub.handedness === "right"
          ? Math.max(8, e.clientX - ghostRect.width - 12)
          : Math.min(window.innerWidth - ghostRect.width - 8, e.clientX + 12);
      const top = Math.min(
        window.innerHeight - ghostRect.height - 8,
        Math.max(8, e.clientY + 12)
      );
      drag.ghostEl.style.left = `${left}px`;
      drag.ghostEl.style.top = `${top}px`;
    }
  };

  private readonly onWindowPointerUp = (e: PointerEvent): void => {
    const drag = this.pointerDrag;
    if (!drag) return;
    this.pointerDrag = null;

    if (!drag.active) return;

    this.suppressNextClick = true;
    queueMicrotask(() => {
      this.suppressNextClick = false;
    });

    drag.ghostEl?.remove();
    drag.sourceRow.classList.remove("is-dragging");
    drag.sourceBadge?.classList.remove("is-dragging");
    this.clearDropIndicators();

    if (drag.cropZoneTransfer) {
      this.handleDropCropZone(drag, e.altKey);
      return;
    }

    if (drag.cloneCel) {
      this.handleDropCloneCel(drag.cloneCel.trackNodeId, drag.cloneCel.celId, drag);
      return;
    }

    const isCopyDrag = e.altKey;
    const state = this.hub.doc.getState();
    const fromLoc = this.findLocation(state.nodes, drag.sourceId, null);
    if (!fromLoc) return;
    const srcNode = this.hub.doc.findNode(drag.sourceId);
    if (!srcNode) return;

    if (drag.dropRootBottom) {
      if (isCopyDrag) {
        const copy = this.cloneNode(srcNode, null, true, `${srcNode.name} copy`);
        this.hub.history.execute(
          createAddNodeCommand(this.hub.doc, copy, null, 0, state.activeNodeId)
        );
        return;
      }
      if (fromLoc.parentId === null && fromLoc.index === 0) return;
      this.hub.history.execute(
        createMoveNodeCommand(
          this.hub.doc,
          drag.sourceId,
          fromLoc.parentId,
          fromLoc.index,
          null,
          0
        )
      );
      return;
    }

    if (!drag.targetRow || !drag.dropPos) return;
    const meta = this.rowMeta.get(drag.targetRow);
    if (!meta) return;
    if (!isCopyDrag && meta.node.id === drag.sourceId) return;

    let destParentId = meta.parentId;
    let destIndex = meta.index;
    const droppedIntoFolderTop =
      meta.node.kind === "folder" &&
      (drag.dropPos === "inside" ||
        (drag.dropPos === "below" && meta.node.expanded));

    if (droppedIntoFolderTop && meta.node.kind === "folder") {
      destParentId = meta.node.id;
      destIndex = meta.node.children.length;
      if (!meta.node.expanded) {
        this.hub.doc.updateNodeProps(meta.node.id, { expanded: true });
      }
    } else if (drag.dropPos === "above") {
      // UI renders higher array indices at the top
      destIndex = meta.index + 1;
    }

    const destFolderNode = destParentId
      ? this.hub.doc.findNode(destParentId)
      : null;
    const isAnimatedDest =
      destFolderNode?.kind === "folder" && Boolean(destFolderNode.isAnimated);

    if (isCopyDrag) {
      const copy = this.cloneNode(
        srcNode,
        destParentId,
        true,
        `${srcNode.name} copy`
      );
      let copyTracks: TimelineTrack[] | undefined;
      if (
        isAnimatedDest &&
        copy.kind === "layer" &&
        (copy.timelineRole ?? "cel") === "cel" &&
        destFolderNode
      ) {
        const afterTl = this.buildAnimatedFolderDropTimeline(
          state.timeline,
          copy.id,
          null,
          destFolderNode.id,
          meta,
          drag.dropPos,
          droppedIntoFolderTop,
          true
        );
        const destTrack = afterTl?.tracks.find(
          (t) => t.nodeId === destFolderNode.id
        );
        if (destTrack) {
          copyTracks = [destTrack];
        }
      }
      this.hub.history.execute(
        createAddNodeCommand(
          this.hub.doc,
          copy,
          destParentId,
          destIndex,
          state.activeNodeId,
          copyTracks
        )
      );
      return;
    }

    const afterTlForMove =
      isAnimatedDest &&
      srcNode.kind === "layer" &&
      (srcNode.timelineRole ?? "cel") === "cel" &&
      destFolderNode
        ? this.buildAnimatedFolderDropTimeline(
            state.timeline,
            srcNode.id,
            fromLoc.parentId,
            destFolderNode.id,
            meta,
            drag.dropPos,
            droppedIntoFolderTop,
            false
          )
        : undefined;

    if (
      destParentId === fromLoc.parentId &&
      destIndex === fromLoc.index &&
      !afterTlForMove
    ) {
      return;
    }

    this.hub.history.execute(
      createMoveNodeCommand(
        this.hub.doc,
        drag.sourceId,
        fromLoc.parentId,
        fromLoc.index,
        destParentId,
        destIndex,
        afterTlForMove
      )
    );
  };

  /**
   * Builds an updated TimelineData snapshot that places a dropped cel-role layer
   * at the exact visual slot inside an animated folder, ignoring stale independent
   * track positions (`prevIndep`) and desynchronized `folder.children` indices.
   */
  private buildAnimatedFolderDropTimeline(
    beforeTl: TimelineData,
    layerId: string,
    fromParentId: string | null,
    destFolderId: string,
    meta: { node: DocumentNode; parentId: string | null; index: number; cloneCelId?: string },
    dropPos: DropPosition,
    droppedIntoFolderTop: boolean,
    isCopy: boolean
  ): TimelineData {
    const afterTl = cloneTimelineData(beforeTl);

    let duration = 1;
    let movedCel: TimelineCel | null = null;

    if (!isCopy) {
      // Remove any stale cel/track belonging to this layer from other folders
      // or from an independent track so `syncTimelineWithDocument` cannot snap it back.
      const prevIndepIdx = afterTl.tracks.findIndex((t) => t.nodeId === layerId);
      if (prevIndepIdx !== -1) {
        const prevIndep = afterTl.tracks[prevIndepIdx];
        if (prevIndep.cels.length > 0) {
          duration = Math.max(1, prevIndep.cels[0].duration);
        }
        afterTl.tracks.splice(prevIndepIdx, 1);
      }

      if (fromParentId && fromParentId !== destFolderId) {
        const srcTrack = afterTl.tracks.find((t) => t.nodeId === fromParentId);
        if (srcTrack) {
          const idx = srcTrack.cels.findIndex(
            (c) => !c.isClone && c.layerId === layerId
          );
          if (idx !== -1) {
            const [removed] = srcTrack.cels.splice(idx, 1);
            duration = Math.max(1, removed.duration);
            movedCel = removed;
          }
        }
      }
    }

    let destTrack = afterTl.tracks.find((t) => t.nodeId === destFolderId);
    if (!destTrack) {
      destTrack = {
        id: `trk_${destFolderId}`,
        nodeId: destFolderId,
        collapsed: false,
        cels: [],
        keyframes: [],
        opacityKeyframes: [],
        levelsKeyframes: [],
        hsbKeyframes: [],
      };
      afterTl.tracks.push(destTrack);
    }

    const destOrdered = [...destTrack.cels].sort(
      (a, b) => a.startFrame - b.startFrame
    );

    let insertIdx = 0;
    if (!droppedIntoFolderTop) {
      let targetIdx = -1;
      if (meta.cloneCelId) {
        targetIdx = destOrdered.findIndex((c) => c.id === meta.cloneCelId);
      } else {
        targetIdx = destOrdered.findIndex(
          (c) => !c.isClone && c.layerId === meta.node.id
        );
      }
      if (targetIdx !== -1) {
        insertIdx = dropPos === "below" ? targetIdx + 1 : targetIdx;
      } else {
        insertIdx = 0;
      }
    }

    if (!isCopy && fromParentId === destFolderId) {
      const oldIdx = destOrdered.findIndex(
        (c) => !c.isClone && c.layerId === layerId
      );
      if (oldIdx !== -1) {
        const [existing] = destOrdered.splice(oldIdx, 1);
        duration = Math.max(1, existing.duration);
        movedCel = existing;
        if (oldIdx < insertIdx) {
          insertIdx -= 1;
        }
      }
    }

    const insertedCel: TimelineCel = movedCel
      ? { ...movedCel, layerId, duration, isClone: false }
      : {
          id: `cel_${layerId}`,
          layerId,
          startFrame: 0,
          duration,
          isClone: false,
        };

    destOrdered.splice(insertIdx, 0, insertedCel);

    if (insertIdx === destOrdered.length - 1) {
      let maxEnd = 0;
      for (let i = 0; i < destOrdered.length - 1; i++) {
        maxEnd = Math.max(
          maxEnd,
          destOrdered[i].startFrame + Math.max(1, destOrdered[i].duration)
        );
      }
      insertedCel.startFrame = maxEnd;
    } else {
      if (insertIdx === 0) {
        insertedCel.startFrame = 0;
      } else {
        const prev = destOrdered[insertIdx - 1];
        insertedCel.startFrame = prev.startFrame + Math.max(1, prev.duration);
      }
      for (let i = insertIdx + 1; i < destOrdered.length; i++) {
        const prevEnd =
          destOrdered[i - 1].startFrame + Math.max(1, destOrdered[i - 1].duration);
        if (destOrdered[i].startFrame < prevEnd) {
          destOrdered[i].startFrame = prevEnd;
        }
      }
    }

    destTrack.cels = destOrdered;

    let maxFrame = afterTl.totalFrames;
    for (const tr of afterTl.tracks) {
      for (const c of tr.cels) {
        maxFrame = Math.max(maxFrame, c.startFrame + Math.max(1, c.duration));
      }
      for (const k of tr.keyframes) {
        maxFrame = Math.max(maxFrame, k.frame + 1);
      }
      for (const k of tr.opacityKeyframes) {
        maxFrame = Math.max(maxFrame, k.frame + 1);
      }
      for (const k of tr.levelsKeyframes ?? []) {
        maxFrame = Math.max(maxFrame, k.frame + 1);
      }
      for (const k of tr.hsbKeyframes ?? []) {
        maxFrame = Math.max(maxFrame, k.frame + 1);
      }
      for (const k of tr.transformKeyframes ?? []) {
        maxFrame = Math.max(maxFrame, k.frame + 1);
      }
    }
    afterTl.totalFrames = maxFrame;

    return afterTl;
  }

  /**
   * Reorders a clone cel within its animated folder or moves it into another
   * animated folder while preserving its source layerId and display name.
   */
  private handleDropCloneCel(
    srcFolderId: string,
    celId: string,
    drag: PointerDragState
  ): void {
    if (!drag.targetRow || !drag.dropPos) return;
    const meta = this.rowMeta.get(drag.targetRow);
    if (!meta || meta.cloneCelId === celId) return;

    let destFolderId: string | null = meta.parentId;
    let insertAtEnd = false;
    if (
      meta.node.kind === "folder" &&
      (drag.dropPos === "inside" ||
        (drag.dropPos === "below" && meta.node.expanded))
    ) {
      destFolderId = meta.node.id;
      insertAtEnd = true;
      if (!meta.node.expanded) {
        this.hub.doc.updateNodeProps(meta.node.id, { expanded: true });
      }
    }

    if (!destFolderId) return;
    const destFolder = this.hub.doc.findNode(destFolderId);
    if (!destFolder || destFolder.kind !== "folder" || !destFolder.isAnimated) {
      return;
    }

    const beforeTl = this.hub.doc.getState().timeline;
    const afterTl: TimelineData = {
      ...beforeTl,
      tracks: beforeTl.tracks.map((t) => this.cloneTimelineTrack(t)),
      playRanges: beforeTl.playRanges?.map((r) => ({ ...r })),
      ...(beforeTl.customRange ? { customRange: { ...beforeTl.customRange } } : {}),
    };

    const srcTrack = afterTl.tracks.find((t) => t.nodeId === srcFolderId);
    let destTrack = afterTl.tracks.find((t) => t.nodeId === destFolderId);
    if (!srcTrack) return;

    const srcIdx = srcTrack.cels.findIndex((c) => c.id === celId && c.isClone);
    if (srcIdx === -1) return;
    const [movedCel] = srcTrack.cels.splice(srcIdx, 1);

    if (!destTrack) {
      destTrack = {
        id: `trk_${destFolderId}`,
        nodeId: destFolderId,
        collapsed: false,
        cels: [],
        keyframes: [],
        opacityKeyframes: [],
      };
      afterTl.tracks.push(destTrack);
    }

    const destOrdered = [...destTrack.cels].sort(
      (a, b) => a.startFrame - b.startFrame
    );

    let insertIdx = destOrdered.length;
    if (!insertAtEnd) {
      let targetIdx = -1;
      if (meta.cloneCelId) {
        targetIdx = destOrdered.findIndex((c) => c.id === meta.cloneCelId);
      } else {
        targetIdx = destOrdered.findIndex(
          (c) => !c.isClone && c.layerId === meta.node.id
        );
      }
      if (targetIdx !== -1) {
        insertIdx = drag.dropPos === "below" ? targetIdx + 1 : targetIdx;
      }
    }

    destOrdered.splice(insertIdx, 0, movedCel);

    if (insertIdx === destOrdered.length - 1) {
      let maxEnd = 0;
      for (let i = 0; i < destOrdered.length - 1; i++) {
        maxEnd = Math.max(
          maxEnd,
          destOrdered[i].startFrame + Math.max(1, destOrdered[i].duration)
        );
      }
      movedCel.startFrame = maxEnd;
    } else {
      if (insertIdx === 0) {
        movedCel.startFrame = 0;
      } else {
        const prev = destOrdered[insertIdx - 1];
        movedCel.startFrame = prev.startFrame + Math.max(1, prev.duration);
      }
      for (let i = insertIdx + 1; i < destOrdered.length; i++) {
        const prevEnd =
          destOrdered[i - 1].startFrame + Math.max(1, destOrdered[i - 1].duration);
        if (destOrdered[i].startFrame < prevEnd) {
          destOrdered[i].startFrame = prevEnd;
        }
      }
    }

    destTrack.cels = destOrdered;

    let maxFrame = 1;
    for (const track of afterTl.tracks) {
      for (const c of track.cels) {
        maxFrame = Math.max(maxFrame, c.startFrame + Math.max(1, c.duration));
      }
    }
    afterTl.totalFrames = maxFrame;

    const beforeSnapshot: TimelineData = {
      ...beforeTl,
      tracks: beforeTl.tracks.map((t) => this.cloneTimelineTrack(t)),
      playRanges: beforeTl.playRanges?.map((r) => ({ ...r })),
      ...(beforeTl.customRange ? { customRange: { ...beforeTl.customRange } } : {}),
    };

    const cmd: Command = {
      id: crypto.randomUUID(),
      label: "Layers: Move Clone Cel",
      execute: () => {
        this.hub.doc.setTimelineData(afterTl);
      },
      undo: () => {
        this.hub.doc.setTimelineData(beforeSnapshot);
      },
    };
    this.hub.history.execute(cmd);
  }

  private updatePointerDropTarget(clientX: number, clientY: number): void {
    const drag = this.pointerDrag;
    if (!drag) return;

    this.clearDropIndicators();
    drag.targetRow = null;
    drag.dropPos = null;
    drag.dropRootBottom = false;
    drag.dropDelete = false;

    if (drag.cropZoneTransfer && this.deleteBtn.isConnected) {
      const delRect = this.deleteBtn.getBoundingClientRect();
      if (
        clientX >= delRect.left - 6 &&
        clientX <= delRect.right + 6 &&
        clientY >= delRect.top - 6 &&
        clientY <= delRect.bottom + 6
      ) {
        drag.dropDelete = true;
        this.deleteBtn.classList.add("is-drop-delete");
        return;
      }
    }

    const treeRect = this.treeEl.getBoundingClientRect();
    if (clientX < treeRect.left - 24 || clientX > treeRect.right + 24) {
      return;
    }

    const rows = Array.from(this.treeEl.querySelectorAll<HTMLElement>(".pryma-layer-row"));
    if (drag.cropZoneTransfer) {
      for (const row of rows) {
        const rect = row.getBoundingClientRect();
        if (clientY >= rect.top - 1 && clientY <= rect.bottom + 1) {
          const meta = this.rowMeta.get(row);
          if (!meta || meta.cloneCelId) return;
          if (meta.node.id === drag.sourceId) return;
          drag.targetRow = row;
          drag.dropPos = "inside";
          row.classList.add("drop-inside");
          return;
        }
      }
      return;
    }

    for (let i = 0; i < rows.length; i++) {
      const row = rows[i];
      const rect = row.getBoundingClientRect();
      if (clientY >= rect.top - 2 && clientY <= rect.bottom + 2) {
        let targetRow = row;
        let meta = this.rowMeta.get(targetRow);
        if (!meta) return;

        let pos = this.computeDropPosition(
          clientY,
          rect,
          meta.node.kind === "folder",
          meta.node.kind === "folder" && meta.node.expanded
        );

        // Canonicalize "below" on a row to "above" on the next sibling row at the same parent level
        // so every boundary between two rows has a single unified drop zone.
        if (pos === "below" && i + 1 < rows.length) {
          const nextRow = rows[i + 1];
          const nextMeta = this.rowMeta.get(nextRow);
          if (nextMeta && nextMeta.parentId === meta.parentId) {
            targetRow = nextRow;
            meta = nextMeta;
            pos = "above";
          }
        }

        if (drag.cloneCel) {
          if (meta.cloneCelId === drag.cloneCel.celId) return;
          if (
            meta.node.kind === "folder" &&
            (pos === "inside" || (pos === "below" && meta.node.expanded))
          ) {
            if (!meta.node.isAnimated) return;
          } else {
            const parentFolder = meta.parentId
              ? this.hub.doc.findNode(meta.parentId)
              : null;
            if (!parentFolder || parentFolder.kind !== "folder" || !parentFolder.isAnimated) {
              return;
            }
          }
        } else if (meta.node.id === drag.sourceId) {
          return;
        }
        drag.targetRow = targetRow;
        drag.dropPos = pos;
        targetRow.classList.add(`drop-${pos}`);
        return;
      }
    }

    // Dropping below the last row pulls the node out to root level (bottom)
    if (
      !drag.cloneCel &&
      rows.length > 0 &&
      clientY > rows[rows.length - 1].getBoundingClientRect().bottom &&
      clientY <= treeRect.bottom + 24
    ) {
      drag.dropRootBottom = true;
      rows[rows.length - 1].classList.add("drop-below");
    }
  }

  private computeDropPosition(
    clientY: number,
    rect: DOMRect,
    isFolder: boolean,
    isExpandedFolder: boolean
  ): DropPosition {
    const relY = (clientY - rect.top) / Math.max(1, rect.height);
    if (isFolder) {
      if (relY < 0.28) return "above";
      if (isExpandedFolder || relY < 0.72) return "inside";
      return "below";
    }
    return relY < 0.5 ? "above" : "below";
  }

  private handleDropCropZone(drag: PointerDragState, isCopy: boolean): void {
    const state = this.hub.doc.getState();
    const srcNode = this.hub.doc.findNode(drag.sourceId);
    if (!srcNode || !srcNode.cropZone) return;

    const srcBefore = cloneExportCropZone(srcNode.cropZone);

    if (drag.dropDelete) {
      this.hub.history.execute(
        createUpdateNodePropCommand(
          this.hub.doc,
          srcNode.id,
          "Remove Export Crop Zone",
          { cropZone: srcBefore },
          { cropZone: undefined }
        )
      );
      return;
    }

    if (!drag.targetRow) return;
    const meta = this.rowMeta.get(drag.targetRow);
    if (!meta || meta.cloneCelId) return;
    const targetNode = meta.node;
    if (targetNode.id === drag.sourceId) return;

    const targetBefore = targetNode.cropZone
      ? cloneExportCropZone(targetNode.cropZone)
      : undefined;
    const adapted = adaptExportCropZoneForTarget(
      state,
      srcBefore,
      targetNode,
      getNodeFolderDepth(state, srcNode)
    );

    if (isCopy) {
      this.hub.history.execute(
        createUpdateNodePropCommand(
          this.hub.doc,
          targetNode.id,
          "Copy Export Crop Zone",
          { cropZone: targetBefore },
          { cropZone: adapted }
        )
      );
      return;
    }

    const srcId = srcNode.id;
    const targetId = targetNode.id;
    const cmd: Command = {
      id: crypto.randomUUID(),
      label: "Move Export Crop Zone",
      execute: () => {
        this.hub.doc.updateNodeProps(srcId, { cropZone: undefined });
        this.hub.doc.updateNodeProps(targetId, { cropZone: adapted });
      },
      undo: () => {
        this.hub.doc.updateNodeProps(targetId, { cropZone: targetBefore });
        this.hub.doc.updateNodeProps(srcId, { cropZone: srcBefore });
      },
    };
    this.hub.history.execute(cmd);
  }

  private clearDropIndicators(): void {
    const rows = this.treeEl.querySelectorAll(".pryma-layer-row");
    for (const r of rows) {
      r.classList.remove("drop-above", "drop-below", "drop-inside");
    }
    this.deleteBtn?.classList.remove("is-drop-delete");
  }

  private findLocation(
    nodes: DocumentNode[],
    nodeId: string,
    parentId: string | null
  ): { parentId: string | null; index: number } | null {
    for (let i = 0; i < nodes.length; i++) {
      const n = nodes[i];
      if (n.id === nodeId) {
        return { parentId, index: i };
      }
      if (n.kind === "folder") {
        const found = this.findLocation(n.children, nodeId, n.id);
        if (found) return found;
      }
    }
    return null;
  }

  private handleRowClick(e: MouseEvent, nodeId: string): void {
    if (!(e.metaKey || e.ctrlKey) && !e.shiftKey) {
      this.selectedCloneCelIds.clear();
    }
    if (e.shiftKey && this.lastClickedId && this.visibleNodeOrder.length > 0) {
      const startIdx = this.visibleNodeOrder.indexOf(this.lastClickedId);
      const endIdx = this.visibleNodeOrder.indexOf(nodeId);
      if (startIdx !== -1 && endIdx !== -1) {
        const [lo, hi] = startIdx < endIdx ? [startIdx, endIdx] : [endIdx, startIdx];
        if (!(e.metaKey || e.ctrlKey)) {
          this.selectedIds.clear();
        }
        for (let i = lo; i <= hi; i++) {
          this.selectedIds.add(this.visibleNodeOrder[i]);
        }
        this.hub.doc.setSelectedNodeIds(Array.from(this.selectedIds));
        this.hub.doc.setActiveNode(nodeId);
        this.updateSelectionClasses();
        return;
      }
    }

    if (e.metaKey || e.ctrlKey) {
      if (this.selectedIds.has(nodeId)) {
        if (this.selectedIds.size > 1) {
          this.selectedIds.delete(nodeId);
          const next = Array.from(this.selectedIds)[0];
          this.hub.doc.setSelectedNodeIds(Array.from(this.selectedIds));
          if (this.hub.doc.getState().activeNodeId === nodeId && next) {
            this.hub.doc.setActiveNode(next);
          }
        }
      } else {
        this.selectedIds.add(nodeId);
        this.hub.doc.setSelectedNodeIds(Array.from(this.selectedIds));
        this.hub.doc.setActiveNode(nodeId);
      }
      this.lastClickedId = nodeId;
      this.updateSelectionClasses();
      return;
    }

    this.selectedIds.clear();
    this.selectedIds.add(nodeId);
    this.lastClickedId = nodeId;
    this.hub.doc.setSelectedNodeIds(Array.from(this.selectedIds));
    this.hub.doc.setActiveNode(nodeId);
    this.updateSelectionClasses();
  }

  private emitSelectionChanged(): void {
    if (this.isSyncingMultiSelection) return;
    this.isSyncingMultiSelection = true;
    try {
      this.hub.events.emit("layers:selection-changed", {
        nodeIds: Array.from(this.selectedIds),
        cloneCelIds: Array.from(this.selectedCloneCelIds),
      });
    } finally {
      this.isSyncingMultiSelection = false;
    }
  }

  /**
   * Computes which layer rows and clone cel rows are currently draw-editable at `currentFrame`.
   * Matches ToolsModule.getDrawableTargetLayers():
   * - Never marks layers inside a selected folder as draw-editable when only folder(s) are selected.
   * - For multi-selected layers, marks ALL selected layers that are visible & under the scrubber.
   */
  private computeDrawEditableSets(): {
    editableLayerIds: Set<string>;
    editableCloneIds: Set<string>;
  } {
    const editableLayerIds = new Set<string>();
    const editableCloneIds = new Set<string>();
    if (!this.hub.doc.hasActiveDocument() || this.isTimelinePlaying) {
      return { editableLayerIds, editableCloneIds };
    }

    const state = this.hub.doc.getState();
    const tl = state.timeline;
    const frame = tl.currentFrame;
    const overrides = evaluateTimelineOverrides(tl);

    const markOriginalLayerIfAtFrame = (layer: LayerNode) => {
      let hasOriginalAnimatedCel = false;
      for (const track of tl.tracks) {
        for (const c of track.cels) {
          if (c.layerId !== layer.id || c.isClone) continue;
          hasOriginalAnimatedCel = true;
          if (
            frame >= c.startFrame &&
            frame < c.startFrame + Math.max(1, c.duration)
          ) {
            editableLayerIds.add(layer.id);
          }
        }
      }
      if (!hasOriginalAnimatedCel) {
        editableLayerIds.add(layer.id);
      }
    };

    const markActiveLayerOrClone = (layer: LayerNode) => {
      let hasAnimatedCels = false;
      for (const track of tl.tracks) {
        for (const c of track.cels) {
          if (c.layerId !== layer.id) continue;
          hasAnimatedCels = true;
          const inFrame =
            frame >= c.startFrame && frame < c.startFrame + Math.max(1, c.duration);
          if (!inFrame) continue;
          if (c.isClone) {
            editableCloneIds.add(c.id);
          } else {
            editableLayerIds.add(layer.id);
          }
        }
      }
      if (!hasAnimatedCels) {
        editableLayerIds.add(layer.id);
      }
    };

    const selectedLayers: LayerNode[] = [];
    const selectedFolders: FolderNode[] = [];
    for (const id of this.selectedIds) {
      const node = this.hub.doc.findNode(id);
      if (!node) continue;
      if (node.kind === "folder") {
        selectedFolders.push(node);
      } else {
        selectedLayers.push(node);
      }
    }

    if (this.selectedCloneCelIds.size > 0) {
      for (const track of tl.tracks) {
        for (const c of track.cels) {
          if (!c.isClone || !this.selectedCloneCelIds.has(c.id)) continue;
          const inFrame =
            frame >= c.startFrame && frame < c.startFrame + Math.max(1, c.duration);
          if (!inFrame) continue;
          const src = this.hub.doc.findNode(c.layerId);
          if (src?.kind === "layer" && this.hub.doc.isLayerDrawableAtFrame(src, overrides)) {
            editableCloneIds.add(c.id);
          }
        }
      }
    }

    if (selectedFolders.length > 0 && selectedLayers.length === 0 && this.selectedCloneCelIds.size === 0) {
      if (selectedFolders.length === 1 && selectedFolders[0].isAnimated) {
        const active = this.hub.doc.getActiveNode();
        if (
          active?.kind === "layer" &&
          this.hub.doc.isLayerInAnimatedFolder(active, selectedFolders[0]) &&
          this.hub.doc.isLayerDrawableAtFrame(active, overrides)
        ) {
          markActiveLayerOrClone(active);
        }
      }
      return { editableLayerIds, editableCloneIds };
    }

    if (selectedLayers.length + this.selectedCloneCelIds.size > 1) {
      for (const layer of selectedLayers) {
        if (this.hub.doc.isLayerDrawableAtFrame(layer, overrides)) {
          markOriginalLayerIfAtFrame(layer);
        }
      }
      return { editableLayerIds, editableCloneIds };
    }

    if (selectedLayers.length === 1) {
      if (this.hub.doc.isLayerDrawableAtFrame(selectedLayers[0], overrides)) {
        markActiveLayerOrClone(selectedLayers[0]);
      } else {
        const active = this.hub.doc.getActiveNode();
        if (
          active?.kind === "layer" &&
          this.hub.doc.isLayerDrawableAtFrame(active, overrides)
        ) {
          markActiveLayerOrClone(active);
        }
      }
      return { editableLayerIds, editableCloneIds };
    }

    if (this.selectedCloneCelIds.size === 0) {
      const active = this.hub.doc.getActiveNode();
      if (active?.kind === "layer" && this.hub.doc.isLayerDrawableAtFrame(active, overrides)) {
        markActiveLayerOrClone(active);
      }
    }
    return { editableLayerIds, editableCloneIds };
  }

  /**
   * Returns true when this layer (or clone cel row) is draw-editable under the scrubber.
   */
  private isRowDrawEditable(nodeId: string, cloneCelId?: string): boolean {
    const { editableLayerIds, editableCloneIds } = this.computeDrawEditableSets();
    return cloneCelId
      ? editableCloneIds.has(cloneCelId)
      : editableLayerIds.has(nodeId);
  }

  private startEyeDrag(
    initialNodeId: string,
    initialEyeRect: DOMRect
  ): void {
    this.suppressNextVisClick = true;
    const eyeColLeft = initialEyeRect.left - 2;
    const eyeColRight = initialEyeRect.right + 2;
    const visitedIds = new Set<string>();
    const changes: Array<{ id: string; before: boolean; after: boolean }> = [];

    const applyToNode = (nodeId: string) => {
      if (visitedIds.has(nodeId)) return;
      visitedIds.add(nodeId);
      const target = this.hub.doc.findNode(nodeId);
      if (!target) return;
      const nextVisible = !target.visible;
      changes.push({ id: nodeId, before: target.visible, after: nextVisible });
      this.hub.doc.updateNodeProps(nodeId, { visible: nextVisible });
    };

    applyToNode(initialNodeId);

    const onMove = (ev: PointerEvent) => {
      const hitEl = document.elementFromPoint(ev.clientX, ev.clientY);
      if (!(hitEl instanceof Element)) return;
      const eyeEl = hitEl.closest<HTMLElement>(".pryma-layer-vis[data-node-id]");
      if (eyeEl?.dataset.nodeId) {
        applyToNode(eyeEl.dataset.nodeId);
        return;
      }
      if (ev.clientX >= eyeColLeft && ev.clientX <= eyeColRight) {
        const rowEl = hitEl.closest<HTMLElement>(".pryma-layer-row[data-node-id]");
        if (rowEl?.dataset.nodeId) {
          applyToNode(rowEl.dataset.nodeId);
        }
      }
    };

    const onUp = () => {
      window.removeEventListener("pointermove", onMove);
      window.removeEventListener("pointerup", onUp);
      window.removeEventListener("pointercancel", onUp);
      queueMicrotask(() => {
        this.suppressNextVisClick = false;
      });
      if (changes.length === 0) return;
      const label =
        changes.length === 1
          ? changes[0].after
            ? "Show Layer"
            : "Hide Layer"
          : "Toggle Layers Visibility";
      const snapshot = [...changes];
      const cmd: Command = {
        id: crypto.randomUUID(),
        label,
        execute: () => {
          for (const c of snapshot) {
            this.hub.doc.updateNodeProps(c.id, { visible: c.after });
          }
        },
        undo: () => {
          for (const c of snapshot) {
            this.hub.doc.updateNodeProps(c.id, { visible: c.before });
          }
        },
      };
      this.hub.history.pushExecuted(cmd);
    };

    window.addEventListener("pointermove", onMove);
    window.addEventListener("pointerup", onUp);
    window.addEventListener("pointercancel", onUp);
  }

  private resolveEyeIconId(node: DocumentNode, isDrawEditable: boolean): IconId {
    if (!node.visible) return "eyeClosed";
    if (this.hub.doc.isHiddenByAncestor(node)) return "eyeDotted";
    return isDrawEditable ? "eyeEdit" : "eyeOpen";
  }

  private resolveNodeDisplayOpacity(node: DocumentNode): number {
    if (!this.hub.doc.hasActiveDocument()) return node.opacity;
    const tl = this.hub.doc.getState().timeline;
    const track = tl.tracks.find((t) => t.nodeId === node.id);
    if (track && track.opacityKeyframes.length > 0) {
      const evaluated = evaluateOpacityAtFrame(
        track.opacityKeyframes,
        tl.currentFrame
      );
      if (evaluated !== null) {
        return Math.max(0, Math.min(100, Math.round(evaluated)));
      }
    }
    return node.opacity;
  }

  private updateDrawEditableIconsInDom(): void {
    const { editableLayerIds, editableCloneIds } = this.computeDrawEditableSets();
    const rows = this.treeEl.querySelectorAll<HTMLElement>(".pryma-layer-row");
    for (const row of rows) {
      const visEl = row.querySelector<HTMLElement>(".pryma-layer-vis");
      const meta = this.rowMeta.get(row);
      if (!visEl || !meta) continue;
      const cloneId = row.dataset.cloneCelId;
      const editable = cloneId
        ? editableCloneIds.has(cloneId)
        : editableLayerIds.has(meta.node.id);
      row.classList.toggle("is-draw-editable", editable);
      visEl.classList.toggle("is-draw-editable", editable);
      setIcon(visEl, this.resolveEyeIconId(meta.node, editable));
    }
    this.syncTopToolbarOpacity();
    this.syncTopToolbarFx();
  }

  private updateSelectionClasses(): void {
    this.hub.doc.setSelectedNodeIds(Array.from(this.selectedIds));
    const activeId = this.hub.doc.getState().activeNodeId;
    const rows = this.treeEl.querySelectorAll<HTMLElement>(".pryma-layer-row");
    for (const row of rows) {
      if (row.dataset.cloneCelId) {
        row.classList.remove("is-active");
        row.classList.toggle("is-selected", this.selectedCloneCelIds.has(row.dataset.cloneCelId));
        continue;
      }
      const id = row.dataset.nodeId ?? "";
      row.classList.toggle(
        "is-active",
        id === activeId &&
          this.selectedCloneCelIds.size === 0 &&
          (this.selectedIds.size === 0 || this.selectedIds.has(id))
      );
      row.classList.toggle("is-selected", this.selectedIds.has(id));
    }
    this.updateDrawEditableIconsInDom();
    this.emitSelectionChanged();
  }

  private selectNodePixelsOnCanvas(
    node: DocumentNode,
    additive: boolean
  ): void {
    if (!this.hub.doc.hasActiveDocument()) return;
    const state = this.hub.doc.getState();
    const total = state.width * state.height;
    const layers =
      node.kind === "layer"
        ? [node]
        : this.hub.doc.collectLayersFromNodes([node]);

    const mask =
      additive && state.hasSelection
        ? new Uint8Array(state.selectionMask)
        : new Uint8Array(total);
    let anySelected = false;
    for (const layer of layers) {
      const px = layer.pixels;
      for (let i = 0; i < total; i++) {
        if (px[i] !== 0) {
          mask[i] = 1;
          anySelected = true;
        }
      }
    }
    if (!anySelected && !(additive && state.hasSelection)) {
      this.hub.doc.clearSelection();
      return;
    }
    this.hub.doc.setSelectionMask(
      mask,
      additive && state.hasSelection ? state.selectionOverscan : undefined
    );
  }

  private toggleSoloVisibility(target: DocumentNode): void {
    if (!this.hub.doc.hasActiveDocument()) return;
    const state = this.hub.doc.getState();

    if (this.soloTriggerNodeId === target.id) {
      const changes: Array<{ id: string; before: boolean; after: boolean }> = [];
      for (const id of this.soloHiddenNodeIds) {
        const n = this.hub.doc.findNode(id);
        if (n && !n.visible) {
          changes.push({ id, before: false, after: true });
        }
      }
      const prevTrigger = this.soloTriggerNodeId;
      const prevHidden = new Set(this.soloHiddenNodeIds);
      const cmd: Command = {
        id: crypto.randomUUID(),
        label: "Exit Solo Visibility",
        execute: () => {
          for (const c of changes) {
            this.hub.doc.updateNodeProps(c.id, { visible: c.after });
          }
          this.soloTriggerNodeId = null;
          this.soloHiddenNodeIds.clear();
        },
        undo: () => {
          for (const c of changes) {
            this.hub.doc.updateNodeProps(c.id, { visible: c.before });
          }
          this.soloTriggerNodeId = prevTrigger;
          this.soloHiddenNodeIds = new Set(prevHidden);
        },
      };
      this.hub.history.execute(cmd);
      return;
    }

    const keepVisibleIds = new Set<string>([target.id]);
    let cur: DocumentNode | null = target;
    while (cur && cur.parentId) {
      keepVisibleIds.add(cur.parentId);
      cur = this.hub.doc.findNode(cur.parentId);
    }
    const addDescendants = (n: DocumentNode) => {
      if (n.kind !== "folder") return;
      for (const child of n.children) {
        keepVisibleIds.add(child.id);
        addDescendants(child);
      }
    };
    addDescendants(target);

    const allNodes: DocumentNode[] = [];
    const collectAll = (list: DocumentNode[]) => {
      for (const n of list) {
        allNodes.push(n);
        if (n.kind === "folder") collectAll(n.children);
      }
    };
    collectAll(state.nodes);

    const changes: Array<{ id: string; before: boolean; after: boolean }> = [];
    const nextHidden = new Set<string>(this.soloHiddenNodeIds);

    for (const n of allNodes) {
      if (keepVisibleIds.has(n.id)) {
        const wasSoloHidden = nextHidden.delete(n.id);
        if (
          !n.visible &&
          (n.id === target.id ||
            wasSoloHidden ||
            !this.isDescendantOf(n, target))
        ) {
          changes.push({ id: n.id, before: false, after: true });
        }
      } else if (n.visible) {
        changes.push({ id: n.id, before: true, after: false });
        nextHidden.add(n.id);
      }
    }

    const prevTrigger = this.soloTriggerNodeId;
    const prevHidden = new Set(this.soloHiddenNodeIds);
    const cmd: Command = {
      id: crypto.randomUUID(),
      label: "Solo Layer Visibility",
      execute: () => {
        for (const c of changes) {
          this.hub.doc.updateNodeProps(c.id, { visible: c.after });
        }
        this.soloTriggerNodeId = target.id;
        this.soloHiddenNodeIds = new Set(nextHidden);
      },
      undo: () => {
        for (const c of changes) {
          this.hub.doc.updateNodeProps(c.id, { visible: c.before });
        }
        this.soloTriggerNodeId = prevTrigger;
        this.soloHiddenNodeIds = new Set(prevHidden);
      },
    };
    this.hub.history.execute(cmd);
  }

  private isDescendantOf(node: DocumentNode, ancestor: DocumentNode): boolean {
    if (ancestor.kind !== "folder") return false;
    let cur: DocumentNode | null = node;
    while (cur && cur.parentId) {
      if (cur.parentId === ancestor.id) return true;
      cur = this.hub.doc.findNode(cur.parentId);
    }
    return false;
  }

  private syncSelectionWithDocument(): void {
    const state = this.hub.doc.getState();
    const valid = new Set<string>();
    const collect = (nodes: DocumentNode[]) => {
      for (const n of nodes) {
        valid.add(n.id);
        if (n.kind === "folder") collect(n.children);
      }
    };
    collect(state.nodes);

    for (const id of Array.from(this.selectedIds)) {
      if (!valid.has(id)) {
        this.selectedIds.delete(id);
      }
    }
    const validCloneIds = new Set<string>();
    for (const track of state.timeline.tracks) {
      for (const cel of track.cels) {
        if (cel.isClone) validCloneIds.add(cel.id);
      }
    }
    for (const cid of Array.from(this.selectedCloneCelIds)) {
      if (!validCloneIds.has(cid)) {
        this.selectedCloneCelIds.delete(cid);
      }
    }
    this.hub.doc.setSelectedNodeIds(Array.from(this.selectedIds));
  }

  private collectTopLevelSelectedEntries(): Array<
    GroupEntrySource & { node: DocumentNode }
  > {
    const state = this.hub.doc.getState();
    const entries: Array<GroupEntrySource & { node: DocumentNode }> = [];
    const collect = (nodes: DocumentNode[], parentId: string | null) => {
      for (let i = 0; i < nodes.length; i++) {
        const n = nodes[i];
        if (this.selectedIds.has(n.id)) {
          entries.push({ id: n.id, parentId, index: i, node: n });
          // Skip children if parent folder itself is already selected
          continue;
        }
        if (n.kind === "folder") {
          collect(n.children, n.id);
        }
      }
    };
    collect(state.nodes, null);
    return entries;
  }

  private canMergeSelected(): boolean {
    if (!this.hub.doc.hasActiveDocument() || this.hub.isGlobalHistoryLocked) {
      return false;
    }
    if (this.selectedIds.size < 2) return false;
    const entries = this.collectTopLevelSelectedEntries();
    if (entries.length < 2) return false;
    return entries.every((entry) => !this.hub.doc.isNodeLocked(entry.node));
  }

  private handleMergeSelected(): void {
    if (!this.canMergeSelected()) return;
    const state = this.hub.doc.getState();
    const entries = this.collectTopLevelSelectedEntries();
    if (entries.length < 2) return;

    const topmost = entries[entries.length - 1];
    const targetParentId = topmost.parentId;
    const targetIndex = topmost.index + 1;
    const allShapeLayers = entries.every(
      (entry) => entry.node.kind === "layer" && isShapeLayer(entry.node)
    );

    let mergedLayer: LayerNode;
    let mergeLabel = "Merge Layers";

    if (allShapeLayers && isShapeLayer(topmost.node)) {
      // Keep vector shapes editable when merging multiple shape layers together.
      const mergedShape = cloneShapeLayerData(topmost.node.shape)!;
      const seenItemIds = new Set<string>();
      const combinedItems: typeof mergedShape.items = [];
      for (const entry of entries) {
        if (!isShapeLayer(entry.node)) continue;
        for (const it of entry.node.shape.items) {
          const cloned = cloneShapeItem(it);
          if (seenItemIds.has(cloned.id)) {
            cloned.id = nextShapeItemId(cloned.kind);
          }
          seenItemIds.add(cloned.id);
          combinedItems.push(cloned);
        }
      }
      mergedShape.items = combinedItems;
      mergedLayer = this.hub.doc.createShapeLayerNode(
        mergedShape,
        topmost.node.name,
        targetParentId
      );
      mergedLayer.opacity = topmost.node.opacity;
      mergedLayer.blendMode = topmost.node.blendMode;
      mergedLayer.maskMode = topmost.node.maskMode;
      if (topmost.node.color) {
        mergedLayer.color = topmost.node.color;
      }
      mergeLabel = "Merge Shape Layers";
    } else {
      mergedLayer = this.hub.doc.createLayerNode(
        topmost.node.name,
        targetParentId
      );
      if (topmost.node.color) {
        mergedLayer.color = topmost.node.color;
      }
      const selectedNodes = entries.map((entry) => entry.node);
      compositeNodeTree(
        selectedNodes,
        mergedLayer.pixels,
        state.width,
        state.height,
        1
      );
    }

    this.hub.history.execute(
      createMergeNodesCommand(
        this.hub.doc,
        entries,
        mergedLayer,
        targetParentId,
        targetIndex,
        state.activeNodeId,
        mergeLabel
      )
    );

    this.selectedIds.clear();
    this.selectedIds.add(mergedLayer.id);
    this.lastClickedId = mergedLayer.id;
    this.hub.doc.setSelectedNodeIds([mergedLayer.id]);
    this.renderTree();
    this.emitSelectionChanged();
  }

  private handleGroupSelected(): void {
    const state = this.hub.doc.getState();
    if (this.selectedIds.size === 0) return;

    const entries = this.collectTopLevelSelectedEntries();
    if (entries.length === 0) return;

    const topmost = entries[entries.length - 1];
    const targetParentId = topmost.parentId;
    const targetIndex = topmost.index + 1;
    const folder = this.hub.doc.createFolderNode(undefined, targetParentId);

    this.hub.history.execute(
      createGroupNodesCommand(
        this.hub.doc,
        entries,
        folder,
        targetParentId,
        targetIndex,
        state.activeNodeId
      )
    );

    this.selectedIds.clear();
    this.selectedIds.add(folder.id);
    this.lastClickedId = folder.id;
    this.hub.doc.setSelectedNodeIds([folder.id]);
    this.renderTree();
    this.emitSelectionChanged();
  }

  private handleUngroupFolder(folder: FolderNode): void {
    const state = this.hub.doc.getState();
    const loc = this.findLocation(state.nodes, folder.id, null);
    if (!loc) return;

    this.hub.history.execute(
      createUngroupFolderCommand(
        this.hub.doc,
        folder,
        loc.parentId,
        loc.index,
        state.activeNodeId
      )
    );
  }

  private openContextMenu(
    x: number,
    y: number,
    node?: DocumentNode,
    nameSpan?: HTMLElement
  ): void {
    this.closeContextMenu();

    const menu = document.createElement("div");
    menu.className = "pryma-context-menu";

    const addItem = (
      label: string,
      onClick: () => void,
      disabled = false,
      checked = false,
      isDanger = false
    ): HTMLButtonElement => {
      const btn = document.createElement("button");
      btn.type = "button";
      btn.className = isDanger
        ? "pryma-context-item is-danger"
        : "pryma-context-item";
      const labelEl = document.createElement("span");
      labelEl.textContent = label;
      btn.appendChild(labelEl);
      if (checked) {
        const checkEl = document.createElement("span");
        checkEl.className = "pryma-context-check";
        checkEl.textContent = "✓";
        btn.appendChild(checkEl);
      }
      btn.disabled = disabled;
      btn.addEventListener("click", () => {
        this.closeContextMenu();
        onClick();
      });
      menu.appendChild(btn);
      return btn;
    };

    const addDivider = () => {
      const div = document.createElement("div");
      div.className = "pryma-context-divider";
      menu.appendChild(div);
    };

    const addPasteItem = (label: string, onClick: () => void) => {
      const hasInternal = this.hub.clipboard.hasInternal();
      const btn = addItem(label, onClick, !hasInternal);
      if (!hasInternal) {
        void this.hub.clipboard
          .probeSystemImageAvailable()
          .then((hasSystemImg) => {
            if (hasSystemImg && this.contextMenuEl === menu) {
              btn.disabled = false;
            }
          });
      }
      return btn;
    };

    if (!node || !nameSpan) {
      addItem("New Layer", () => this.handleAddNode("layer"));
      addItem("New Folder", () => this.handleAddNode("folder"));
      addDivider();
      addPasteItem("Paste", () => void this.handlePaste());
    }

    if (node && nameSpan) {
      const submenus = this.hub.getLayerContextSubmenus(node);
      const shapeSubmenus = submenus.filter((s) => s.id === "shape-actions");
      const otherSubmenus = submenus.filter((s) => s.id !== "shape-actions");

      const secLayers = document.createElement("div");
      secLayers.className = "pryma-context-section-title";
      secLayers.textContent = "Layers";
      menu.appendChild(secLayers);

      addItem("Duplicate", () => this.handleDuplicateNode(node));
      if (node.kind === "layer") {
        addItem("Clone Layer", () => this.handleCloneLayer(node));
      }
      addItem("Copy", () => this.handleCopy());
      const internalClip = this.hub.clipboard.getInternal();
      const pasteAsSeparateAbove =
        node.kind === "layer" &&
        (this.hub.doc.isNodeLocked(node) ||
          isShapeLayer(node) ||
          isTextLayer(node) ||
          isSmartObjectLayer(node) ||
          (this.hub.clipboard.preferInternal &&
            internalClip !== null &&
            this.shouldPasteClipboardAsSeparateNode(internalClip)));
      const pasteLabel =
        node.kind === "folder"
          ? "Paste into Folder"
          : pasteAsSeparateAbove
            ? "Paste Above"
            : "Paste into Layer";
      addPasteItem(pasteLabel, () => {
        if (node.kind === "folder") {
          void this.handlePaste(undefined, node.id);
        } else {
          void this.handlePasteIntoLayer(node.id);
        }
      });
      addItem(
        this.selectedIds.size > 1
          ? node.kind === "folder"
            ? `Group Selected (${this.selectedIds.size})`
            : `Group Layers (${this.selectedIds.size})`
          : node.kind === "folder"
            ? "Group Folder"
            : "Group Layer",
        () => this.handleGroupSelected()
      );
      if (node.kind === "folder" && node.children.length > 0) {
        addItem("Ungroup", () => this.handleUngroupFolder(node));
      }
      if (this.selectedIds.size > 1) {
        addItem(
          "Merge",
          () => this.handleMergeSelected(),
          !this.canMergeSelected()
        );
      }
      for (const sub of shapeSubmenus) {
        for (const item of sub.items) {
          addItem(
            item.label,
            item.onClick,
            Boolean(item.disabled),
            Boolean(item.checked)
          );
        }
      }

      addDivider();
      if (node.kind === "layer") {
        const nextAlpha = !node.alphaLocked;
        addItem(
          "Alpha Lock",
          () => {
            this.hub.history.execute(
              createUpdateNodePropCommand(
                this.hub.doc,
                node.id,
                nextAlpha ? "Enable Alpha Lock" : "Disable Alpha Lock",
                { alphaLocked: Boolean(node.alphaLocked) },
                { alphaLocked: nextAlpha }
              )
            );
          },
          false,
          Boolean(node.alphaLocked)
        );
      }
      const nextLock = !node.locked;
      addItem(
        node.kind === "folder" ? "Lock Folder" : "Lock Layer",
        () => {
          this.hub.history.execute(
            createUpdateNodePropCommand(
              this.hub.doc,
              node.id,
              nextLock
                ? node.kind === "folder"
                  ? "Lock Folder"
                  : "Lock Layer"
                : node.kind === "folder"
                  ? "Unlock Folder"
                  : "Unlock Layer",
              { locked: Boolean(node.locked) },
              { locked: nextLock }
            )
          );
        },
        false,
        Boolean(node.locked)
      );

      if (otherSubmenus.length > 0) {
        for (const sub of otherSubmenus) {
          addDivider();
          const secLabel = document.createElement("div");
          secLabel.className = "pryma-context-section-title";
          secLabel.textContent = sub.label;
          menu.appendChild(secLabel);

          for (const item of sub.items) {
            addItem(
              item.label,
              item.onClick,
              Boolean(item.disabled),
              Boolean(item.checked)
            );
          }
        }
      }

      addDivider();
      const colorSection = document.createElement("div");
      colorSection.className = "pryma-layer-color-section";

      const colorGrid = document.createElement("div");
      colorGrid.className = "pryma-tab-color-grid";
      const resolvedNodeColor = node.color
        ? resolveUiColor(node.color).toLowerCase()
        : null;
      for (const hex of getUiColors()) {
        const swatch = document.createElement("button");
        swatch.type = "button";
        swatch.className = "pryma-tab-color-swatch";
        if (resolvedNodeColor === hex.toLowerCase()) swatch.classList.add("is-selected");
        swatch.style.backgroundColor = hex;
        swatch.title = hex;
        swatch.addEventListener("click", () => {
          this.closeContextMenu();
          this.applyNodeColor(node, hex);
        });
        colorGrid.appendChild(swatch);
      }

      const resetBtn = document.createElement("button");
      resetBtn.type = "button";
      resetBtn.className = "pryma-btn-compact pryma-tab-color-reset";
      resetBtn.textContent = "Default";
      resetBtn.addEventListener("click", () => {
        this.closeContextMenu();
        this.applyNodeColor(node, null);
      });

      colorSection.append(colorGrid, resetBtn);
      menu.appendChild(colorSection);

      addDivider();
      addItem("Rename", () => this.startInlineRename(nameSpan, node));
      if (node.kind === "layer") {
        addItem("Clear Layer", () => this.handleClearLayer(node));
      }

      addDivider();
      const state = this.hub.doc.getState();
      const canDelete = !(state.nodes.length <= 1 && node.parentId === null);
      addItem(
        "Delete",
        () => {
          const targets = this.selectedIds.has(node.id)
            ? Array.from(this.selectedIds)
            : [node.id];
          this.handleDeleteActive(targets);
        },
        !canDelete,
        false,
        true
      );
    }

    document.body.appendChild(menu);

    const rect = menu.getBoundingClientRect();
    const clampedX = Math.min(x, window.innerWidth - rect.width - 8);
    const clampedY = Math.min(y, window.innerHeight - rect.height - 8);
    menu.style.left = `${Math.max(8, clampedX)}px`;
    menu.style.top = `${Math.max(8, clampedY)}px`;

    const onOutside = (ev: PointerEvent) => {
      if (ev.target instanceof Node && !menu.contains(ev.target)) {
        this.closeContextMenu();
        window.removeEventListener("pointerdown", onOutside, true);
        window.removeEventListener("keydown", onEsc);
      }
    };
    const onEsc = (ev: KeyboardEvent) => {
      if (ev.key === "Escape") {
        this.closeContextMenu();
        window.removeEventListener("pointerdown", onOutside, true);
        window.removeEventListener("keydown", onEsc);
      }
    };

    window.addEventListener("pointerdown", onOutside, true);
    window.addEventListener("keydown", onEsc);
    this.contextMenuEl = menu;
  }

  private handleDuplicateNode(node: DocumentNode): void {
    const state = this.hub.doc.getState();
    const loc = this.findLocation(state.nodes, node.id, null);
    if (!loc) return;
    const parent = loc.parentId ? this.hub.doc.findNode(loc.parentId) : null;
    const inAnimatedFolder =
      parent?.kind === "folder" && Boolean(parent.isAnimated);
    const insertIndex = inAnimatedFolder ? loc.index : loc.index + 1;
    const copy = this.cloneNode(node, loc.parentId, true, `${node.name} copy`);
    this.hub.history.execute(
      createAddNodeCommand(
        this.hub.doc,
        copy,
        loc.parentId,
        insertIndex,
        state.activeNodeId
      )
    );
  }

  private handleCloneLayer(node: DocumentNode): void {
    if (node.kind !== "layer") return;
    const parent = node.parentId ? this.hub.doc.findNode(node.parentId) : null;
    if (
      parent &&
      parent.kind === "folder" &&
      parent.isAnimated &&
      (node.timelineRole ?? "cel") === "cel"
    ) {
      this.hub.events.emit("timeline:clone-layer", { layerId: node.id });
      return;
    }
    this.handleDuplicateNode(node);
  }

  private handleClearLayer(node: DocumentNode): void {
    if (node.kind !== "layer") return;
    const before = new Uint32Array(node.pixels);
    const hasPixels = before.some((px) => px !== 0);
    if (!hasPixels) return;

    this.hub.history.execute({
      id: crypto.randomUUID(),
      label: "Clear Layer",
      execute: () => {
        node.pixels.fill(0);
        this.hub.events.emit("layer:updated", { nodeId: node.id });
        this.hub.events.emit("document:dirty", {});
      },
      undo: () => {
        node.pixels.set(before);
        this.hub.events.emit("layer:updated", { nodeId: node.id });
        this.hub.events.emit("document:dirty", {});
      },
    });
  }

  private closeContextMenu(): void {
    if (this.contextMenuEl) {
      this.contextMenuEl.remove();
      this.contextMenuEl = null;
    }
  }

  private handleCopy(): void {
    const state = this.hub.doc.getState();
    const active = this.hub.doc.getActiveNode();
    if (!active) return;

    if (state.hasSelection) {
      const pixels = this.hub.doc.extractNodeSelectionPixels(active);
      let hasContent = false;
      for (let i = 0; i < pixels.length; i++) {
        if (((pixels[i] >>> 24) & 0xff) !== 0) {
          hasContent = true;
          break;
        }
      }
      if (hasContent) {
        this.hub.clipboard.setInternal({
          kind: "pixels",
          name: active.name,
          pixels,
          width: state.width,
          height: state.height,
        });
        void this.hub.clipboard.writeSystemImagePixels(
          state.width,
          state.height,
          pixels
        );
      }
      return;
    }

    this.hub.clipboard.setInternal({
      kind: "node",
      node: this.cloneNode(active, active.parentId, false),
      tracks: this.captureSubtreeTracks(active),
      sourceWidth: state.width,
      sourceHeight: state.height,
    });
  }

  private handleDuplicate(): void {
    const state = this.hub.doc.getState();
    const active = this.hub.doc.getActiveNode();
    if (!active) return;

    const loc = this.findLocation(state.nodes, active.id, null);
    const parentId = loc ? loc.parentId : null;
    const insertIndex = loc ? loc.index + 1 : state.nodes.length;
    const prevActiveId = state.activeNodeId;

    const idMap = new Map<string, string>();
    const dupNode = this.cloneNode(
      active,
      parentId,
      true,
      `${active.name} Copy`,
      undefined,
      undefined,
      undefined,
      undefined,
      idMap
    );
    const tracks = this.remapTimelineTracks(
      this.captureSubtreeTracks(active),
      idMap
    );
    this.hub.history.execute(
      createAddNodeCommand(
        this.hub.doc,
        dupNode,
        parentId,
        insertIndex,
        prevActiveId,
        tracks,
        dupNode.kind === "folder" ? "Duplicate Folder" : "Duplicate Layer"
      )
    );
  }

  private shouldPasteClipboardAsSeparateNode(
    clip: NonNullable<ReturnType<typeof this.hub.clipboard.getInternal>>
  ): boolean {
    if (clip.kind !== "node") return false;
    if (clip.node.kind === "folder") return true;
    return (
      isShapeLayer(clip.node) ||
      isTextLayer(clip.node) ||
      isSmartObjectLayer(clip.node)
    );
  }

  private async handlePasteIntoLayer(targetLayerId: string): Promise<void> {
    if (!this.hub.doc.hasActiveDocument()) return;

    const target = this.hub.doc.findNode(targetLayerId);
    if (!target || target.kind !== "layer") return;

    // Shape, Smart Object, and locked targets cannot receive merged raster pixels,
    // so fall back to inserting the clipboard content as a separate layer above them.
    if (
      this.hub.doc.isNodeLocked(target) ||
      isShapeLayer(target) ||
      isTextLayer(target) ||
      isSmartObjectLayer(target)
    ) {
      await this.handlePaste(undefined, undefined, target.id);
      return;
    }

    const startOverlay = (pixels: Uint32Array, width: number, height: number) => {
      this.selectedIds.clear();
      this.selectedIds.add(target.id);
      this.lastClickedId = target.id;
      this.hub.doc.setSelectedNodeIds([target.id]);
      this.hub.doc.setActiveNode(target.id);
      this.hub.events.emit("transform:start", {
        layerId: target.id,
        pasteOverlay: {
          pixels,
          width,
          height,
          label: "Paste into Layer",
        },
      });
    };

    const internal = this.hub.clipboard.getInternal();

    // Never rasterize copied Shape layers, Smart Objects, or folders when pasting onto a layer.
    if (this.hub.clipboard.preferInternal && internal) {
      if (this.shouldPasteClipboardAsSeparateNode(internal)) {
        await this.handlePaste(undefined, undefined, target.id);
        return;
      }
      const resolved = this.hub.clipboard.resolveInternalPixels(internal);
      if (resolved) {
        startOverlay(resolved.pixels, resolved.width, resolved.height);
      }
      return;
    }

    const osImage = await this.hub.clipboard.readSystemImagePixels();
    if (!this.hub.doc.hasActiveDocument()) return;
    if (osImage) {
      startOverlay(osImage.pixels, osImage.width, osImage.height);
      return;
    }

    if (internal) {
      if (this.shouldPasteClipboardAsSeparateNode(internal)) {
        await this.handlePaste(undefined, undefined, target.id);
        return;
      }
      const resolved = this.hub.clipboard.resolveInternalPixels(internal);
      if (resolved) {
        startOverlay(resolved.pixels, resolved.width, resolved.height);
      }
    }
  }

  private async handlePaste(
    externalBlob?: Blob,
    targetFolderId?: string,
    targetNodeId?: string
  ): Promise<void> {
    if (!this.hub.doc.hasActiveDocument()) return;

    const getInsertionTarget = () => {
      const state = this.hub.doc.getState();
      const explicitTarget = targetFolderId
        ? this.hub.doc.findNode(targetFolderId)
        : targetNodeId
          ? this.hub.doc.findNode(targetNodeId)
          : null;
      const active = explicitTarget ?? this.hub.doc.getActiveNode();
      const prevActiveId = state.activeNodeId;

      let parentId: string | null = null;
      let insertIndex: number;
      let wasCollapsedFolderId: string | null = null;
      const prevSelectedIds = Array.from(this.selectedIds);

      if (targetNodeId !== undefined && active && active.kind === "folder") {
        // Explicit "Paste into Folder": regular folders place at the top;
        // animated folders append at the end of the sequence (index = 0).
        parentId = active.id;
        insertIndex = active.isAnimated ? 0 : active.children.length;
        if (!active.expanded) {
          wasCollapsedFolderId = active.id;
          this.hub.doc.updateNodeProps(active.id, { expanded: true });
        }
      } else {
        const placement = resolveNodeInsertPlacement(
          state.nodes,
          active,
          "layer"
        );
        parentId = placement.parentId;
        insertIndex = placement.index;
        if (parentId) {
          const parentFolder = this.hub.doc.findNode(parentId);
          if (parentFolder && parentFolder.kind === "folder" && !parentFolder.expanded) {
            wasCollapsedFolderId = parentFolder.id;
            this.hub.doc.updateNodeProps(parentFolder.id, { expanded: true });
          }
        }
      }

      return {
        state,
        prevActiveId,
        prevSelectedIds,
        parentId,
        insertIndex,
        wasCollapsedFolderId,
      };
    };

    const emitTransformForPastedLayer = (
      layerId: string,
      cmd: Command,
      prevSelectedIds: string[],
      wasCollapsedFolderId: string | null
    ) => {
      this.hub.events.emit("transform:start", {
        layerId,
        onCancel: () => {
          if (this.hub.history.undoAndDiscard(cmd.id)) {
            this.selectedIds.clear();
            for (const id of prevSelectedIds) {
              if (this.hub.doc.findNode(id)) this.selectedIds.add(id);
            }
            this.hub.doc.setSelectedNodeIds(Array.from(this.selectedIds));
            if (wasCollapsedFolderId) {
              this.hub.doc.updateNodeProps(wasCollapsedFolderId, {
                expanded: false,
              });
            }
            this.hub.events.emit("document:dirty", {});
          }
        },
      });
    };

    const pasteInternal = (): boolean => {
      const clip = this.hub.clipboard.getInternal();
      if (!clip) return false;
      const {
        state,
        prevActiveId,
        prevSelectedIds,
        parentId,
        insertIndex,
        wasCollapsedFolderId,
      } = getInsertionTarget();

      if (clip.kind === "pixels") {
        const layer = this.hub.doc.createLayerNode(clip.name, parentId);
        const dstX = Math.floor((state.width - clip.width) / 2);
        const dstY = Math.floor((state.height - clip.height) / 2);
        const { pixels, overscan } = extractWindowFromUnified(
          {
            minX: dstX,
            minY: dstY,
            width: clip.width,
            height: clip.height,
            pixels: new Uint32Array(clip.pixels),
          },
          { x: 0, y: 0, w: state.width, h: state.height }
        );
        layer.pixels.set(pixels);
        layer.overscan = overscan;
        const cmd = createAddNodeCommand(
          this.hub.doc,
          layer,
          parentId,
          insertIndex,
          prevActiveId
        );
        this.hub.history.execute(cmd);
        emitTransformForPastedLayer(
          layer.id,
          cmd,
          prevSelectedIds,
          wasCollapsedFolderId
        );
        return true;
      }

      const idMap = new Map<string, string>();
      const pastedNode = this.cloneNode(
        clip.node,
        parentId,
        true,
        clip.node.name,
        clip.sourceWidth,
        clip.sourceHeight,
        state.width,
        state.height,
        idMap
      );
      const pastedSubtreeIds = this.collectSubtreeIds(pastedNode);
      const tracks = this.remapTimelineTracks(clip.tracks, idMap).filter((t) =>
        pastedSubtreeIds.has(t.nodeId)
      );
      const cmd = createAddNodeCommand(
        this.hub.doc,
        pastedNode,
        parentId,
        insertIndex,
        prevActiveId,
        tracks,
        pastedNode.kind === "folder" ? "Paste Folder" : "Paste Layer"
      );
      this.hub.history.execute(cmd);
      if (pastedNode.kind === "layer") {
        emitTransformForPastedLayer(
          pastedNode.id,
          cmd,
          prevSelectedIds,
          wasCollapsedFolderId
        );
      }
      return true;
    };

    if (this.hub.clipboard.preferInternal && pasteInternal()) {
      return;
    }

    const decoded = await this.hub.clipboard.readSystemImagePixels(externalBlob);
    if (decoded && this.hub.doc.hasActiveDocument()) {
      const {
        state,
        prevActiveId,
        prevSelectedIds,
        parentId,
        insertIndex,
        wasCollapsedFolderId,
      } = getInsertionTarget();
      const layer = this.hub.doc.createLayerNode("Pasted Image", parentId);
      const dstX = Math.floor((state.width - decoded.width) / 2);
      const dstY = Math.floor((state.height - decoded.height) / 2);
      const { pixels, overscan } = extractWindowFromUnified(
        {
          minX: dstX,
          minY: dstY,
          width: decoded.width,
          height: decoded.height,
          pixels: decoded.pixels,
        },
        { x: 0, y: 0, w: state.width, h: state.height }
      );
      layer.pixels.set(pixels);
      layer.overscan = overscan;
      const cmd = createAddNodeCommand(
        this.hub.doc,
        layer,
        parentId,
        insertIndex,
        prevActiveId,
        undefined,
        "Paste Image"
      );
      this.hub.history.execute(cmd);
      emitTransformForPastedLayer(
        layer.id,
        cmd,
        prevSelectedIds,
        wasCollapsedFolderId
      );
      return;
    }

    pasteInternal();
  }

  private collectSubtreeIds(
    node: DocumentNode,
    out = new Set<string>()
  ): Set<string> {
    out.add(node.id);
    if (node.kind === "folder") {
      for (const child of node.children) {
        this.collectSubtreeIds(child, out);
      }
    }
    return out;
  }

  private cloneTimelineTrack(track: TimelineTrack): TimelineTrack {
    return {
      id: track.id,
      nodeId: track.nodeId,
      collapsed: track.collapsed,
      cels: track.cels.map((c) => ({ ...c })),
      keyframes: track.keyframes.map((k) => ({
        ...k,
        inEase: { ...k.inEase },
        outEase: { ...k.outEase },
      })),
      opacityKeyframes: track.opacityKeyframes.map((k) => ({
        ...k,
        inEase: { ...k.inEase },
        outEase: { ...k.outEase },
      })),
    };
  }

  private captureSubtreeTracks(node: DocumentNode): TimelineTrack[] {
    const tl = this.hub.doc.getState().timeline;
    if (!tl || tl.tracks.length === 0) return [];
    const ids = this.collectSubtreeIds(node);
    return tl.tracks
      .filter(
        (t) =>
          ids.has(t.nodeId) || t.cels.some((c) => ids.has(c.layerId))
      )
      .map((t) => this.cloneTimelineTrack(t));
  }

  private remapTimelineTracks(
    tracks: TimelineTrack[],
    idMap: Map<string, string>
  ): TimelineTrack[] {
    return tracks.map((t) => ({
      id: crypto.randomUUID(),
      nodeId: idMap.get(t.nodeId) ?? t.nodeId,
      collapsed: t.collapsed,
      cels: t.cels.map((c) => ({
        ...c,
        id: crypto.randomUUID(),
        layerId: idMap.get(c.layerId) ?? c.layerId,
      })),
      keyframes: t.keyframes.map((k) => ({
        ...k,
        inEase: { ...k.inEase },
        outEase: { ...k.outEase },
      })),
      opacityKeyframes: t.opacityKeyframes.map((k) => ({
        ...k,
        inEase: { ...k.inEase },
        outEase: { ...k.outEase },
      })),
    }));
  }

  private cloneNode(
    node: DocumentNode,
    parentId: string | null,
    freshIds: boolean,
    overrideName?: string,
    srcW?: number,
    srcH?: number,
    dstW?: number,
    dstH?: number,
    idMap?: Map<string, string>
  ): DocumentNode {
    const id = freshIds ? crypto.randomUUID() : node.id;
    idMap?.set(node.id, id);
    const name = overrideName ?? node.name;

    if (node.kind === "layer") {
      const resized =
        srcW !== undefined &&
        srcH !== undefined &&
        dstW !== undefined &&
        dstH !== undefined &&
        (srcW !== dstW || srcH !== dstH);
      let pixels: Uint32Array;
      let overscan = cloneLayerOverscan(node.overscan);
      if (resized) {
        // Preserve off-canvas pixels when pasting a layer into a differently sized document
        const unified = buildUnifiedLayerBuffer(
          node.pixels,
          node.overscan,
          srcW,
          srcH
        );
        const extracted = extractWindowFromUnified(unified, {
          x: 0,
          y: 0,
          w: dstW,
          h: dstH,
        });
        pixels = extracted.pixels;
        overscan = extracted.overscan;
      } else {
        pixels = new Uint32Array(node.pixels);
      }
      return {
        kind: "layer",
        id,
        name,
        visible: node.visible,
        opacity: node.opacity,
        blendMode: node.blendMode,
        maskMode: node.maskMode,
        locked: node.locked,
        alphaLocked: node.alphaLocked,
        levels: node.levels ? { ...node.levels } : undefined,
        hsb: node.hsb ? { ...node.hsb } : undefined,
        fx: cloneFxList(node.fx, true),
        cropZone: node.cropZone ? cloneExportCropZone(node.cropZone) : undefined,
        ...(node.smart ? { smart: cloneSmartObjectInstance(node.smart) } : {}),
        color: node.color ?? null,
        isAnimated: node.isAnimated ?? false,
        timelineRole: node.timelineRole,
        parentId,
        pixels,
        overscan,
      };
    }

    const children = node.children.map((child) =>
      this.cloneNode(
        child,
        id,
        freshIds,
        undefined,
        srcW,
        srcH,
        dstW,
        dstH,
        idMap
      )
    );
    return {
      kind: "folder",
      id,
      name,
      visible: node.visible,
      opacity: node.opacity,
      blendMode: node.blendMode,
      maskMode: node.maskMode,
      locked: node.locked,
      alphaLocked: node.alphaLocked,
      levels: node.levels ? { ...node.levels } : undefined,
      hsb: node.hsb ? { ...node.hsb } : undefined,
      fx: cloneFxList(node.fx, true),
      cropZone: node.cropZone ? cloneExportCropZone(node.cropZone) : undefined,
      color: node.color ?? null,
      isAnimated: node.isAnimated ?? false,
      parentId,
      expanded: node.expanded,
      children,
    };
  }

  private applyNodeColor(targetNode: DocumentNode, color: string | null): void {
    const roots: DocumentNode[] = [];
    if (this.selectedIds.size > 1 && this.selectedIds.has(targetNode.id)) {
      for (const id of this.selectedIds) {
        const found = this.hub.doc.findNode(id);
        if (found) roots.push(found);
      }
    } else {
      roots.push(targetNode);
    }

    const updates: Array<{ id: string; before: string | null; after: string | null }> = [];
    const seen = new Set<string>();
    const collect = (node: DocumentNode) => {
      if (!seen.has(node.id)) {
        seen.add(node.id);
        const before = node.color ?? null;
        if (before !== color) {
          updates.push({ id: node.id, before, after: color });
        }
      }
      if (node.kind === "folder") {
        for (const child of node.children) {
          collect(child);
        }
      }
    };

    for (const root of roots) {
      collect(root);
    }

    if (updates.length === 0) return;
    this.hub.history.execute(createSetNodeColorCommand(this.hub.doc, updates));
  }

  private openFxEditor(nodeId: string, kind: LayerFxKind, fxId?: string): void {
    const target = this.hub.doc.findNode(nodeId);
    if (!target) return;
    if (this.hub.doc.getState().activeNodeId !== nodeId) {
      this.hub.doc.setActiveNode(nodeId);
    }
    this.fxHub.openAndFocus(nodeId, kind, fxId);
  }

  private handleBakeAllFx(node: DocumentNode): void {
    if (this.hub.doc.isNodeLocked(node)) return;
    const beforeFx = cloneFxList(getNodeFxList(node));
    if (!beforeFx) return;
    const filterItems = beforeFx.filter(
      (i): i is FilterFxItem => i.category === "filter" && i.enabled
    );
    const styleItems = beforeFx.filter(
      (i): i is StyleFxItem => i.category === "style" && i.enabled
    );
    const levelsItem = beforeFx.find(
      (i): i is Extract<LayerFxItem, { kind: "levels" }> =>
        i.kind === "levels" && i.enabled
    );
    const hsbItem = beforeFx.find(
      (i): i is Extract<LayerFxItem, { kind: "hsb" }> =>
        i.kind === "hsb" && i.enabled
    );
    const gradMapItems = beforeFx.filter(
      (i): i is Extract<LayerFxItem, { kind: "gradient-map" }> =>
        i.kind === "gradient-map" && i.enabled
    );
    if (
      filterItems.length === 0 &&
      styleItems.length === 0 &&
      !levelsItem &&
      !hsbItem &&
      gradMapItems.length === 0
    ) {
      return;
    }

    const bakedIds = new Set<string>();
    for (const f of filterItems) bakedIds.add(f.id);
    for (const s of styleItems) bakedIds.add(s.id);
    if (levelsItem) bakedIds.add(levelsItem.id);
    if (hsbItem) bakedIds.add(hsbItem.id);
    for (const gm of gradMapItems) bakedIds.add(gm.id);

    const remainingFx = beforeFx.filter((i) => !bakedIds.has(i.id));
    const layers = collectNestedLayers(node);
    const { width: docWidth, height: docHeight } = this.hub.doc.getState();
    const applyAdjustments = (buf: Uint32Array, width: number) => {
      if (levelsItem) applyLevelsToBuffer(buf, levelsItem.params);
      if (hsbItem) applyHsbToBuffer(buf, hsbItem.params);
      for (const gm of gradMapItems) applyGradientMapToBuffer(buf, gm.params, width);
    };

    const snapshots = layers.map((layer) => {
      const beforePixels = new Uint32Array(layer.pixels);
      const beforeOverscan = layer.overscan
        ? cloneLayerOverscan(layer.overscan)
        : undefined;

      let workPixels: Uint32Array = new Uint32Array(layer.pixels);
      let workOverscan = layer.overscan
        ? cloneLayerOverscan(layer.overscan)
        : undefined;
      for (const f of filterItems) {
        const res = bakeFilterIntoLayerBuffers(
          workPixels,
          workOverscan,
          docWidth,
          docHeight,
          f
        );
        workPixels = res.pixels;
        workOverscan = res.overscan;
      }
      applyAdjustments(workPixels, docWidth);
      if (workOverscan) {
        applyAdjustments(workOverscan.pixels, workOverscan.width);
      }
      for (const s of styleItems) {
        const res = bakeStyleIntoLayerBuffers(
          workPixels,
          workOverscan,
          docWidth,
          docHeight,
          s
        );
        workPixels = res.pixels;
        workOverscan = res.overscan;
      }

      return {
        layer,
        beforePixels,
        afterPixels: workPixels,
        beforeOverscan,
        afterOverscan: workOverscan,
      };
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
      label: "Bake FX",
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
        this.hub.doc.updateNodeProps(node.id, {
          fx: cloneFxList(beforeFx),
        });
        emitUpdates();
      },
    };
    this.hub.history.execute(cmd);
  }
}
