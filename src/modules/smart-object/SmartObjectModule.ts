import { invoke } from "@tauri-apps/api/core";
import { open as openDialog, save as saveDialog } from "@tauri-apps/plugin-dialog";
import {
  buildUnifiedLayerBuffer,
  cloneExportCropZone,
  cloneHsb,
  cloneLevels,
  cloneSmartObjectInstance,
  cloneSmartObjectSource,
  collectSmartSourceInstanceIds,
  collectUsedSmartSourceIds,
  compositeNodeTree,
  computeNodeAutoContentBounds,
  computePlaybackEndFrame,
  computeRelativePath,
  countSmartSourceInstances,
  createDefaultSmartObjectInstance,
  evaluateTimelineOverrides,
  extractFileNameBase,
  extractWindowFromUnified,
  getIconSvg,
  isSmartObjectLayer,
  isTauriRuntime,
  loadExternalRasterMedia,
  MAX_SMART_OBJECT_DEPTH,
  packRgba,
  rasterizeShapeLayerData,
  rasterizeTextLayerData,
  readBinaryFile,
  resampleSmartBuffer,
  resolveRelativePath,
  resolveSmartObjectFrameBounds,
  resolveSmartObjectSourceFrame,
  setIcon,
  showConfirmDialog,
  SmartObjectFrameCache,
  SmartObjectRenderCache,
  translateShapeLayerData,
  type Command,
  type DocumentNode,
  type DocumentState,
  type FolderNode,
  type LayerContextSubmenu,
  type LayerNode,
  type PrymaHub,
  type PrymaModule,
  type Rect,
  type SmartObjectFormat,
  type SmartObjectInstance,
  type SmartObjectPlayRangeMeta,
  type SmartObjectSource,
  type TimelineCel,
  type TimelineData,
  type TimelineTrack,
} from "../../core";
import {
  detectSmartObjectFormat,
  statFile,
} from "./externalMediaLoader";
import { SmartObjectPanelController } from "./SmartObjectPanelController";

const PLACE_EXTENSIONS = ["pryma", "png", "webp", "jpg", "jpeg", "gif"];
const WATCH_INTERVAL_MS = 1200;
const WATCH_DEBOUNCE_MS = 140;

function extractDocumentMeta(doc: DocumentState): {
  width: number;
  height: number;
  frameCount: number;
  fps: number;
  playRanges: SmartObjectPlayRangeMeta[];
} {
  const hasTimeline = doc.timeline.tracks.some(
    (t) =>
      t.cels.length > 0 ||
      t.keyframes.length > 0 ||
      t.opacityKeyframes.length > 0 ||
      (t.levelsKeyframes && t.levelsKeyframes.length > 0) ||
      (t.hsbKeyframes && t.hsbKeyframes.length > 0) ||
      (t.transformKeyframes && t.transformKeyframes.length > 0)
  );
  const frameCount = hasTimeline
    ? Math.max(1, computePlaybackEndFrame(doc.timeline))
    : 1;
  const playRanges: SmartObjectPlayRangeMeta[] = (doc.timeline.playRanges ?? []).map(
    (r) => ({
      id: r.id,
      name: r.name,
      startFrame: r.startFrame,
      endFrame: r.endFrame,
      color: r.color,
    })
  );
  return {
    width: Math.max(1, doc.width),
    height: Math.max(1, doc.height),
    frameCount,
    fps: Math.max(1, doc.timeline.fps || 12),
    playRanges,
  };
}

function renderDocumentFramePixels(
  doc: DocumentState,
  frameIndex: number
): Uint32Array {
  const out = new Uint32Array(doc.width * doc.height);
  const savedFrame = doc.timeline.currentFrame;
  const clonedTimeline: TimelineData = {
    ...doc.timeline,
    currentFrame: Math.max(0, frameIndex),
  };
  const overrides = evaluateTimelineOverrides(clonedTimeline);
  compositeNodeTree(doc.nodes, out, doc.width, doc.height, 1, overrides);
  void savedFrame;
  return out;
}

function replaceNodeById(
  nodes: DocumentNode[],
  targetId: string,
  replacement: DocumentNode
): boolean {
  for (let i = 0; i < nodes.length; i++) {
    if (nodes[i].id === targetId) {
      nodes[i] = replacement;
      return true;
    }
    const n = nodes[i];
    if (n.kind === "folder" && replaceNodeById(n.children, targetId, replacement)) {
      return true;
    }
  }
  return false;
}

function cloneNodeDeep(node: DocumentNode, parentId: string | null): DocumentNode {
  if (node.kind === "folder") {
    const folder: FolderNode = {
      kind: "folder",
      id: node.id,
      name: node.name,
      visible: node.visible,
      ...(node.locked ? { locked: true } : {}),
      opacity: node.opacity,
      blendMode: node.blendMode,
      maskMode: node.maskMode,
      ...(node.levels ? { levels: cloneLevels(node.levels) } : {}),
      ...(node.hsb ? { hsb: cloneHsb(node.hsb) } : {}),
      ...(node.cropZone ? { cropZone: cloneExportCropZone(node.cropZone) } : {}),
      color: node.color ?? null,
      isAnimated: node.isAnimated,
      timelineRole: node.timelineRole,
      parentId,
      expanded: node.expanded,
      children: node.children.map((c) => cloneNodeDeep(c, node.id)),
    };
    return folder;
  }
  const layer: LayerNode = {
    kind: "layer",
    id: node.id,
    name: node.name,
    visible: node.visible,
    ...(node.locked ? { locked: true } : {}),
    ...(node.alphaLocked ? { alphaLocked: true } : {}),
    opacity: node.opacity,
    blendMode: node.blendMode,
    maskMode: node.maskMode,
    ...(node.levels ? { levels: cloneLevels(node.levels) } : {}),
    ...(node.hsb ? { hsb: cloneHsb(node.hsb) } : {}),
    ...(node.cropZone ? { cropZone: cloneExportCropZone(node.cropZone) } : {}),
    ...(node.shape ? { shape: structuredClone(node.shape) } : {}),
    ...(node.smart ? { smart: cloneSmartObjectInstance(node.smart) } : {}),
    color: node.color ?? null,
    isAnimated: node.isAnimated,
    timelineRole: node.timelineRole,
    parentId,
    pixels: new Uint32Array(node.pixels),
    ...(node.overscan
      ? {
          overscan: {
            offsetX: node.overscan.offsetX,
            offsetY: node.overscan.offsetY,
            width: node.overscan.width,
            height: node.overscan.height,
            pixels: new Uint32Array(node.overscan.pixels),
          },
        }
      : {}),
  };
  return layer;
}

function findNodeRecursive(
  nodes: DocumentNode[],
  id: string
): DocumentNode | null {
  for (const n of nodes) {
    if (n.id === id) return n;
    if (n.kind === "folder") {
      const found = findNodeRecursive(n.children, id);
      if (found) return found;
    }
  }
  return null;
}

function replaceNodesWithSmartLayer(
  nodes: DocumentNode[],
  targetIds: Set<string>,
  replacement: LayerNode
): boolean {
  let inserted = false;
  for (let i = nodes.length - 1; i >= 0; i--) {
    const n = nodes[i];
    if (targetIds.has(n.id)) {
      if (!inserted) {
        nodes[i] = replacement;
        inserted = true;
      } else {
        nodes.splice(i, 1);
      }
    } else if (n.kind === "folder") {
      if (replaceNodesWithSmartLayer(n.children, targetIds, replacement)) {
        inserted = true;
      }
    }
  }
  return inserted;
}

function collectLayerIdsInSubtree(node: DocumentNode, out: Set<string>): void {
  out.add(node.id);
  if (node.kind === "folder") {
    for (const c of node.children) collectLayerIdsInSubtree(c, out);
  }
}

export class SmartObjectModule implements PrymaModule {
  readonly id = "mod-smart-object";

  private hub!: PrymaHub;
  private panel!: SmartObjectPanelController;
  private isPanelVisible = false;
  private readonly frameCache = new SmartObjectFrameCache(64);
  private readonly renderCache = new SmartObjectRenderCache(96);
  private readonly decodedDocs = new Map<
    string,
    { updatedAt: number; doc: DocumentState }
  >();
  private readonly unsubscribers: Array<() => void> = [];
  private watchTimer: number | null = null;
  private watchInFlight = false;
  private readonly pendingReloadTimers = new Map<string, number>();

  init(hub: PrymaHub): void {
    this.hub = hub;

    hub.saveSmartObjectTabFn = (tabId) => this.saveNestedSmartObjectTab(tabId);
    hub.refreshSmartObjectLayerFn = (nodeId) => {
      void this.refreshActiveDocumentSmartObjects(nodeId);
    };
    hub.openSmartObjectInspectorFn = () => {
      hub.ui.openRightPanel("mod-smart-object");
    };
    hub.getSmartObjectFrameSyncFn = (nodeId) => this.getSmartObjectFrameSync(nodeId);
    hub.openGallerySmartObjectFn = (params) => this.openFromGallery(params);
    hub.getSmartSourcePreviewDataUrlFn = (sourceId) =>
      this.getSmartSourcePreviewDataUrl(sourceId);

    this.panel = new SmartObjectPanelController(hub, {
      editSource: (nodeId) => void this.openSourceForLayer(nodeId),
      makeUnique: (nodeId) => this.makeUnique([nodeId]),
      selectAllSynced: (nodeId) => this.selectAllSynced(nodeId),
      replaceSource: (nodeId) => void this.replaceSourceForLayer(nodeId),
      relinkSource: (sourceId) => void this.relinkSource(sourceId),
      embedSource: (sourceId) => void this.embedLinkedSource(sourceId),
      exportAndLink: (sourceId) => void this.exportAndLinkEmbeddedSource(sourceId),
      clearSourceHistory: (sourceId) => void this.clearEmbeddedSourceHistory(sourceId),
      unpackToFolder: (nodeId) => void this.unpackToFolder(nodeId),
      rasterizeLayer: (nodeId) => this.rasterizeLayer(nodeId),
      updateInstance: (nodeId, patch, label, fitClip) =>
        this.updateInstance(nodeId, patch, label, fitClip),
      previewInstance: (nodeId, patch) => this.previewInstance(nodeId, patch),
      resetTransform: (nodeId) => this.resetTransform(nodeId),
    });

    hub.ui.registerRightPanel({
      id: "mod-smart-object",
      title: "Smart Object",
      iconSvg: getIconSvg("smartObject", { size: 18, strokeWidth: 1.75 }),
      iconId: "smartObject",
      element: this.panel.element,
      dockable: false,
      flyoutWidth: 260,
      onShow: () => {
        this.isPanelVisible = true;
        this.panel.render();
      },
      onHide: () => {
        this.isPanelVisible = false;
      },
    });

    this.unsubscribers.push(
      hub.registerLayerBadgeContributor((node) => this.buildLayerBadge(node))
    );
    this.unsubscribers.push(
      hub.registerLayerContextMenuContributor((node) =>
        this.buildContextSubmenu(node)
      )
    );

    this.bindEvents();
    this.startLinkedFileWatcher();
  }

  dispose(): void {
    for (const unsub of this.unsubscribers) unsub();
    this.unsubscribers.length = 0;
    if (this.watchTimer !== null) {
      window.clearInterval(this.watchTimer);
      this.watchTimer = null;
    }
    for (const t of this.pendingReloadTimers.values()) {
      window.clearTimeout(t);
    }
    this.pendingReloadTimers.clear();
    this.decodedDocs.clear();
    this.frameCache.clear();
    this.renderCache.clear();
    if (this.hub) {
      this.hub.saveSmartObjectTabFn = undefined;
      this.hub.refreshSmartObjectLayerFn = undefined;
      this.hub.openSmartObjectInspectorFn = undefined;
      this.hub.getSmartObjectFrameSyncFn = undefined;
      this.hub.openGallerySmartObjectFn = undefined;
      this.hub.getSmartSourcePreviewDataUrlFn = undefined;
    }
  }

  private bindEvents(): void {
    const syncPanel = () => this.panel.render();

    this.unsubscribers.push(
      this.hub.events.on("layer:selected", () => {
        const active = this.hub.doc.hasActiveDocument()
          ? this.hub.doc.getActiveNode()
          : null;
        if (!isSmartObjectLayer(active) && this.isPanelVisible) {
          this.hub.ui.closeRightPanel("mod-smart-object");
        }
        syncPanel();
      }),
      this.hub.events.on("layers:selection-changed", syncPanel),
      this.hub.events.on("layer:updated", syncPanel),
      this.hub.events.on("layer:added", syncPanel),
      this.hub.events.on("layer:removed", syncPanel),
      this.hub.events.on("smart-object:changed", () => {
        this.panel.render();
      }),
      this.hub.events.on("document:created", () => {
        this.panel.render();
        void this.refreshActiveDocumentSmartObjects();
      }),
      this.hub.events.on("tabs:changed", () => {
        this.panel.render();
        void this.refreshActiveDocumentSmartObjects();
      }),
      this.hub.events.on("timeline:frame-changed", () => {
        void this.refreshActiveDocumentSmartObjects();
      }),
      this.hub.events.on("timeline:changed", () => {
        this.panel.render();
        void this.refreshActiveDocumentSmartObjects();
      }),
      this.hub.events.on("smart-object:place-request", ({ kind }) => {
        void this.handlePlaceDialog(kind);
      }),
      this.hub.events.on("smart-object:place-paths", ({ paths, kind }) => {
        void this.handlePlacePaths(paths, kind);
      }),
      this.hub.events.on("smart-object:open-source", ({ nodeId }) => {
        void this.openSourceForLayer(nodeId);
      }),
      this.hub.events.on("smart-object:convert-request", ({ nodeIds }) => {
        void this.convertNodesToSmartObject(nodeIds);
      }),
      this.hub.events.on("smart-object:inspect", ({ nodeId }) => {
        this.hub.doc.setActiveNode(nodeId);
        this.hub.ui.openRightPanel("mod-smart-object");
        this.panel.render();
      }),
      this.hub.events.on("file:saved", ({ filePath }) => {
        if (filePath) {
          void this.refreshLinkedPathAcrossAllTabs(filePath);
        }
      })
    );

    const onWindowFocus = () => {
      void this.pollLinkedFiles();
    };
    window.addEventListener("focus", onWindowFocus);
    this.unsubscribers.push(() => {
      window.removeEventListener("focus", onWindowFocus);
    });

    // Support drag-and-drop onto the viewport for .pryma and image files
    const onDragOver = (e: DragEvent) => {
      if (!this.hub.doc.hasActiveDocument()) return;
      if (e.dataTransfer?.types.includes("Files")) {
        e.preventDefault();
      }
    };
    const onDrop = (e: DragEvent) => {
      if (!this.hub.doc.hasActiveDocument()) return;
      const files = e.dataTransfer?.files;
      if (!files || files.length === 0) return;
      const paths: string[] = [];
      for (const f of Array.from(files)) {
        const p = (f as File & { path?: string }).path;
        if (p && detectSmartObjectFormat(p)) {
          paths.push(p);
        }
      }
      if (paths.length > 0) {
        e.preventDefault();
        void this.handlePlacePaths(paths);
      }
    };
    window.addEventListener("dragover", onDragOver);
    window.addEventListener("drop", onDrop);
    this.unsubscribers.push(() => {
      window.removeEventListener("dragover", onDragOver);
      window.removeEventListener("drop", onDrop);
    });
  }

  private buildLayerBadge(node: DocumentNode): HTMLElement | null {
    if (!isSmartObjectLayer(node)) return null;
    const state = this.hub.doc.getState();
    const source = state.smartSources?.[node.smart.sourceId];
    const wrap = document.createElement("span");
    wrap.className = "pryma-layer-smart-badges";

    const kindBadge = document.createElement("span");
    kindBadge.className =
      source?.kind === "linked"
        ? "pryma-layer-smart-badge is-linked"
        : "pryma-layer-smart-badge is-embedded";
    setIcon(
      kindBadge,
      source?.kind === "linked" ? "smartLinked" : "smartObject",
      {
        size: 14,
        strokeWidth: 1.9,
      }
    );
    kindBadge.title =
      source?.kind === "linked"
        ? `Linked Layer (${source.relativePath || source.absolutePath || source.name}) — click to inspect, double-click to edit`
        : `Smart Object (${source?.name ?? "Source"}) — click to inspect, double-click to edit`;
    kindBadge.addEventListener("pointerdown", (e) => e.stopPropagation());
    kindBadge.addEventListener("click", (e) => {
      e.stopPropagation();
      this.hub.doc.setActiveNode(node.id);
      this.hub.ui.openRightPanel("mod-smart-object");
      this.panel.render();
    });
    kindBadge.addEventListener("dblclick", (e) => {
      e.stopPropagation();
      void this.openSourceForLayer(node.id);
    });
    wrap.append(kindBadge);

    if (source) {
      const count = countSmartSourceInstances(state.nodes, source.id);
      if (count > 1) {
        const sharedBadge = document.createElement("span");
        sharedBadge.className = "pryma-layer-smart-badge is-shared";
        setIcon(sharedBadge, "smartShared", { size: 14, strokeWidth: 2 });
        sharedBadge.title = `Synced with ${count} Smart Object instances`;
        sharedBadge.addEventListener("pointerdown", (e) => e.stopPropagation());
        sharedBadge.addEventListener("click", (e) => {
          e.stopPropagation();
          this.selectAllSynced(node.id);
        });
        wrap.append(sharedBadge);
      }

      if (source.status !== "ok") {
        const warn = document.createElement("span");
        warn.className = "pryma-layer-smart-badge is-warning";
        setIcon(warn, "warning", { size: 14, strokeWidth: 2 });
        warn.title =
          source.status === "missing"
            ? "Linked file missing"
            : source.status === "cycle"
              ? "Circular Smart Object link detected"
              : source.errorMessage || "Smart Object error";
        wrap.append(warn);
      }
    }

    return wrap;
  }

  private buildContextSubmenu(node: DocumentNode): LayerContextSubmenu | null {
    const selectedIds = this.hub.doc.getSelectedNodeIds();
    const targets = selectedIds.includes(node.id) ? selectedIds : [node.id];
    const targetNodes = targets
      .map((id) => this.hub.doc.findNode(id))
      .filter((n): n is DocumentNode => n !== null);
    const smartNodes = targetNodes.filter(isSmartObjectLayer);

    if (isSmartObjectLayer(node)) {
      const source = this.hub.doc.getSmartSource(node.smart.sourceId);
      const sharedCount = source
        ? countSmartSourceInstances(this.hub.doc.getState().nodes, source.id)
        : 0;
      const items: LayerContextSubmenu["items"] = [
        {
          label: "Edit Source",
          onClick: () => void this.openSourceForLayer(node.id),
        },
        {
          label: "Inspect Smart Object",
          onClick: () => {
            this.hub.doc.setActiveNode(node.id);
            this.hub.ui.openRightPanel("mod-smart-object");
            this.panel.render();
          },
        },
        {
          label: "Make Unique",
          disabled: sharedCount <= 1,
          onClick: () => this.makeUnique(smartNodes.map((s) => s.id)),
        },
      ];

      if (smartNodes.length >= 2) {
        const distinctSources = new Set(smartNodes.map((s) => s.smart.sourceId));
        if (distinctSources.size > 1) {
          items.push({
            label: `Sync Selected to "${node.name}" Source`,
            onClick: () =>
              this.syncToSharedSource(
                smartNodes.map((s) => s.id),
                node.smart.sourceId
              ),
          });
        }
      }

      if (sharedCount > 1) {
        items.push({
          label: `Select All Synced (${sharedCount})`,
          onClick: () => this.selectAllSynced(node.id),
        });
      }

      items.push({
        label: "Replace Embedded...",
        onClick: () => void this.replaceSourceForLayer(node.id),
      });

      if (source?.kind === "linked") {
        items.push(
          {
            label: "Relink...",
            onClick: () => void this.relinkSource(source.id),
          },
          {
            label: "Embed Source",
            onClick: () => void this.embedLinkedSource(source.id),
          }
        );
      } else if (source?.kind === "embedded") {
        items.push(
          {
            label: "Link to File...",
            onClick: () => void this.relinkSource(source.id),
          },
          {
            label: "Export & Link...",
            onClick: () => void this.exportAndLinkEmbeddedSource(source.id),
          },
          {
            label: "Unpack to Folder",
            onClick: () => void this.unpackToFolder(node.id),
          }
        );
      }

      items.push({
        label: "Rasterize Smart Object",
        onClick: () => this.rasterizeLayer(node.id),
      });

      return {
        id: "smart-object",
        label: "Smart Object",
        items,
      };
    }

    // Non-smart node(s): offer Make Smart Object (Fit Bounds vs Full Canvas)
    return {
      id: "smart-object-convert",
      label: "Smart Object",
      items: [
        {
          label:
            targets.length > 1
              ? `Make ${targets.length} Items (Fit Bounds)`
              : "Make Smart Object (Fit Bounds)",
          onClick: () => void this.convertNodesToSmartObject(targets, "fit"),
        },
        {
          label:
            targets.length > 1
              ? `Make ${targets.length} Items (Full Canvas)`
              : "Make Smart Object (Full Canvas)",
          onClick: () => void this.convertNodesToSmartObject(targets, "canvas"),
        },
      ],
    };
  }

  private async handlePlaceDialog(kind: "embedded" | "linked"): Promise<void> {
    if (!this.hub.doc.hasActiveDocument() || !isTauriRuntime()) return;
    const selected = await openDialog({
      title: kind === "embedded" ? "Place Embedded" : "Place Linked",
      multiple: true,
      filters: [
        {
          name: "Supported Files",
          extensions: PLACE_EXTENSIONS,
        },
      ],
    });
    if (!selected) return;
    const paths = Array.isArray(selected) ? selected : [selected];
    await this.handlePlacePaths(paths, kind);
  }

  private async handlePlacePaths(
    paths: string[],
    explicitKind?: "embedded" | "linked"
  ): Promise<void> {
    if (!this.hub.doc.hasActiveDocument()) return;
    for (const p of paths) {
      const format = detectSmartObjectFormat(p);
      if (!format) continue;

      let kind: "embedded" | "linked" = explicitKind ?? "linked";
      if (!explicitKind && format === "pryma") {
        const choice = await showConfirmDialog({
          title: "Place Pryma File",
          message: `How do you want to place "${extractFileNameBase(p)}.pryma"?`,
          cancelId: "cancel",
          buttons: [
            { id: "cancel", label: "Cancel" },
            { id: "embedded", label: "Embedded" },
            { id: "linked", label: "Linked", variant: "primary" },
          ],
        });
        if (choice === "cancel") continue;
        kind = choice === "embedded" ? "embedded" : "linked";
      }

      await this.placeFile(p, format, kind);
    }
  }

  private async placeFile(
    filePath: string,
    format: SmartObjectFormat,
    kind: "embedded" | "linked"
  ): Promise<void> {
    const state = this.hub.doc.getState();
    const activeTabPath = this.hub.doc.getActiveFilePath();

    // Reuse existing linked source if the same file path is already linked
    if (kind === "linked" && state.smartSources) {
      for (const existing of Object.values(state.smartSources)) {
        if (existing.kind === "linked" && existing.absolutePath === filePath) {
          this.addSmartObjectInstanceLayer(existing);
          return;
        }
      }
    }

    const cycleCheck = this.detectCyclePaths(activeTabPath, filePath, 0);
    if (cycleCheck) {
      const dummy: SmartObjectSource = {
        id: crypto.randomUUID(),
        name: extractFileNameBase(filePath),
        kind: "linked",
        format,
        naturalWidth: state.width,
        naturalHeight: state.height,
        frameCount: 1,
        fps: state.timeline.fps,
        playRanges: [],
        updatedAt: Date.now(),
        relativePath: activeTabPath
          ? computeRelativePath(activeTabPath, filePath)
          : undefined,
        absolutePath: filePath,
        status: "cycle",
        errorMessage: "Circular Smart Object link detected.",
      };
      this.addSmartObjectInstanceLayer(dummy, true);
      return;
    }

    try {
      const loaded = await this.loadSourceFromDisk(
        filePath,
        format,
        kind,
        activeTabPath
      );
      this.addSmartObjectInstanceLayer(loaded.source, true, loaded.initialFrame);
    } catch (err) {
      console.error("Failed to place Smart Object:", err);
      await showConfirmDialog({
        title: "Place Failed",
        message: err instanceof Error ? err.message : String(err),
        cancelId: "ok",
        buttons: [{ id: "ok", label: "OK", variant: "primary" }],
      });
    }
  }

  private async loadSourceFromDisk(
    filePath: string,
    format: SmartObjectFormat,
    kind: "embedded" | "linked",
    parentFilePath: string | null,
    overrideId?: string
  ): Promise<{ source: SmartObjectSource; initialFrame: Uint32Array }> {
    const stat = await statFile(filePath);
    const id = overrideId ?? crypto.randomUUID();
    const name = extractFileNameBase(filePath);
    const now = Date.now();

    if (format === "pryma") {
      if (!this.hub.deserializeDocumentFn) {
        throw new Error("Pryma document codec is unavailable.");
      }
      const bytes = await readBinaryFile(filePath);
      const doc = await this.hub.deserializeDocumentFn(bytes);
      const meta = extractDocumentMeta(doc);
      const initialFrame = renderDocumentFramePixels(doc, 0);

      const source: SmartObjectSource = {
        id,
        name,
        kind,
        format: "pryma",
        naturalWidth: meta.width,
        naturalHeight: meta.height,
        frameCount: meta.frameCount,
        fps: meta.fps,
        playRanges: meta.playRanges,
        updatedAt: now,
        ...(kind === "embedded"
          ? { prymaBytes: new Uint8Array(bytes), byteLength: bytes.byteLength }
          : {
              relativePath: parentFilePath
                ? computeRelativePath(parentFilePath, filePath)
                : undefined,
              absolutePath: filePath,
              lastModifiedMs: stat?.modifiedMs,
              fileSize: stat?.size,
            }),
        status: "ok",
      };
      this.decodedDocs.set(id, { updatedAt: now, doc });
      this.frameCache.set(id, now, 0, {
        pixels: initialFrame,
        width: meta.width,
        height: meta.height,
      });
      return { source, initialFrame };
    }

    // External raster / animated media (PNG, WebP, JPG, GIF)
    const media = await loadExternalRasterMedia(filePath, format);
    let prymaBytes: Uint8Array | undefined;
    if (kind === "embedded") {
      if (!this.hub.serializeDocumentFn) {
        throw new Error("Pryma document codec is unavailable.");
      }
      const wrapped = this.buildDocumentFromMedia(name, media);
      prymaBytes = await this.hub.serializeDocumentFn(wrapped);
      this.decodedDocs.set(id, { updatedAt: now, doc: wrapped });
    }

    for (let i = 0; i < media.frames.length; i++) {
      this.frameCache.set(id, now, i, {
        pixels: media.frames[i].pixels,
        width: media.width,
        height: media.height,
      });
    }

    const source: SmartObjectSource = {
      id,
      name,
      kind,
      format: kind === "embedded" ? "pryma" : format,
      naturalWidth: media.width,
      naturalHeight: media.height,
      frameCount: media.frames.length,
      fps: media.fps,
      playRanges: [],
      updatedAt: now,
      ...(kind === "embedded"
        ? { prymaBytes, byteLength: prymaBytes?.byteLength ?? 0 }
        : {
            relativePath: parentFilePath
              ? computeRelativePath(parentFilePath, filePath)
              : undefined,
            absolutePath: filePath,
            lastModifiedMs: stat?.modifiedMs,
            fileSize: stat?.size,
          }),
      status: "ok",
    };

    return { source, initialFrame: media.frames[0].pixels };
  }

  private buildDocumentFromMedia(
    name: string,
    media: { width: number; height: number; frames: Array<{ pixels: Uint32Array }>; fps: number }
  ): DocumentState {
    const docId = crypto.randomUUID();
    const isAnim = media.frames.length > 1;
    const nodes: DocumentNode[] = [];
    const tracks: TimelineTrack[] = [];

    if (!isAnim) {
      nodes.push({
        kind: "layer",
        id: crypto.randomUUID(),
        name,
        visible: true,
        opacity: 100,
        blendMode: "normal",
        maskMode: "normal",
        color: null,
        parentId: null,
        pixels: new Uint32Array(media.frames[0].pixels),
      });
    } else {
      const folderId = crypto.randomUUID();
      const children: LayerNode[] = [];
      const cels: TimelineCel[] = [];
      media.frames.forEach((f, idx) => {
        const lid = crypto.randomUUID();
        children.push({
          kind: "layer",
          id: lid,
          name: `${name}_${idx + 1}`,
          visible: true,
          opacity: 100,
          blendMode: "normal",
          maskMode: "normal",
          color: null,
          timelineRole: "cel",
          parentId: folderId,
          pixels: new Uint32Array(f.pixels),
        });
        cels.push({
          id: crypto.randomUUID(),
          layerId: lid,
          startFrame: idx,
          duration: 1,
          isClone: false,
        });
      });
      nodes.push({
        kind: "folder",
        id: folderId,
        name,
        visible: true,
        opacity: 100,
        blendMode: "pass-through",
        maskMode: "normal",
        color: null,
        isAnimated: true,
        parentId: null,
        expanded: true,
        children,
      });
      tracks.push({
        id: crypto.randomUUID(),
        nodeId: folderId,
        collapsed: false,
        cels,
        keyframes: [],
        opacityKeyframes: [],
      });
    }

    return {
      id: docId,
      name,
      width: media.width,
      height: media.height,
      nodes,
      activeNodeId: nodes[0]?.id ?? null,
      selectionMask: new Uint8Array(media.width * media.height),
      hasSelection: false,
      selectionBounds: null,
      primaryColor: packRgba(0, 0, 0, 255),
      secondaryColor: packRgba(255, 255, 255, 255),
      colorHistory: [],
      tabColor: null,
      camera: null,
      rulers: {
        rulersVisible: false,
        guidesVisible: true,
        unit: "px",
        pixelGridMode: "off",
        snapStep: 5,
        guideColor: "#808080",
        guideStyle: "solid",
        guideOpacity: 0.7,
        guides: [],
      },
      timeline: {
        version: 1,
        fps: media.fps,
        currentFrame: 0,
        totalFrames: Math.max(24, media.frames.length),
        panelOpen: false,
        tracks,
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

  private addSmartObjectInstanceLayer(
    source: SmartObjectSource,
    registerSource = false,
    initialFrame?: Uint32Array
  ): void {
    const state = this.hub.doc.getState();
    const layerId = crypto.randomUUID();
    const inst = createDefaultSmartObjectInstance(
      source,
      state.width,
      state.height,
      "crisp"
    );

    const isAnimated = source.frameCount > 1;
    const newLayer: LayerNode = {
      kind: "layer",
      id: layerId,
      name: source.name,
      visible: true,
      opacity: 100,
      blendMode: "normal",
      maskMode: "normal",
      color: null,
      ...(isAnimated ? { timelineRole: "track" as const } : {}),
      parentId: null,
      pixels: new Uint32Array(state.width * state.height),
      smart: inst,
    };

    if (initialFrame) {
      const rendered = this.renderCache.render(
        { pixels: initialFrame, width: source.naturalWidth, height: source.naturalHeight },
        this.frameCache,
        source,
        inst,
        0,
        state.width,
        state.height
      );
      newLayer.pixels = new Uint32Array(rendered.pixels);
      newLayer.overscan = rendered.overscan
        ? { ...rendered.overscan, pixels: new Uint32Array(rendered.overscan.pixels) }
        : undefined;
    }

    const prevSource = registerSource ? undefined : state.smartSources?.[source.id];
    const prevActive = state.activeNodeId;
    const prevTimeline = structuredClone(state.timeline);

    const newTrack: TimelineTrack | null = isAnimated
      ? {
          id: crypto.randomUUID(),
          nodeId: layerId,
          collapsed: false,
          cels: [
            {
              id: crypto.randomUUID(),
              layerId,
              startFrame: state.timeline.currentFrame,
              duration: Math.max(1, source.frameCount),
              sourceStartFrame: 0,
              isClone: false,
            },
          ],
          keyframes: [],
          opacityKeyframes: [],
          transformKeyframes: [],
        }
      : null;

    const cmd: Command = {
      id: crypto.randomUUID(),
      label:
        source.kind === "linked"
          ? `Place Linked (${source.name})`
          : `Place Embedded (${source.name})`,
      execute: () => {
        if (registerSource) {
          this.hub.doc.setSmartSource(cloneSmartObjectSource(source));
        }
        state.nodes.push(newLayer);
        if (newTrack) {
          state.timeline.tracks.push(structuredClone(newTrack));
          state.timeline.totalFrames = Math.max(
            state.timeline.totalFrames,
            newTrack.cels[0].startFrame + newTrack.cels[0].duration
          );
        }
        this.hub.doc.setActiveNode(layerId);
        this.hub.events.emit("layer:added", { nodeId: layerId, parentId: null });
        this.hub.events.emit("timeline:changed", {});
        this.hub.events.emit("smart-object:changed", { sourceId: source.id, nodeId: layerId });
      },
      undo: () => {
        const idx = state.nodes.findIndex((n) => n.id === layerId);
        if (idx >= 0) state.nodes.splice(idx, 1);
        if (registerSource && !prevSource) {
          this.hub.doc.deleteSmartSource(source.id);
        }
        state.timeline = structuredClone(prevTimeline);
        this.hub.doc.setActiveNode(prevActive);
        this.hub.events.emit("layer:removed", { nodeId: layerId });
        this.hub.events.emit("timeline:changed", {});
        this.hub.events.emit("smart-object:changed", { sourceId: source.id });
      },
    };
    this.hub.history.execute(cmd);
    void this.refreshActiveDocumentSmartObjects(layerId);
  }

  private async convertNodesToSmartObject(
    nodeIds: string[],
    boundsMode: "fit" | "canvas" = "canvas"
  ): Promise<void> {
    if (!this.hub.serializeDocumentFn || nodeIds.length === 0) return;
    const state = this.hub.doc.getState();
    const idSet = new Set(nodeIds);
    const chosen: DocumentNode[] = [];
    for (const id of nodeIds) {
      const n = findNodeRecursive(state.nodes, id);
      if (n) chosen.push(n);
    }
    if (chosen.length === 0) return;

    const allSubIds = new Set<string>();
    chosen.forEach((n) => collectLayerIdsInSubtree(n, allSubIds));

    // Preserve timeline tracks that belong to the converted subtree
    const innerTracks = state.timeline.tracks
      .filter((t) => allSubIds.has(t.nodeId))
      .map((t) => structuredClone(t));

    const innerNodes = chosen.map((n) => cloneNodeDeep(n, null));
    const innerName = chosen.length === 1 ? chosen[0].name : `${chosen[0].name} Group`;
    const innerTimeline: TimelineData = {
      version: 1,
      fps: state.timeline.fps,
      currentFrame: 0,
      totalFrames: Math.max(
        24,
        computePlaybackEndFrame({ ...state.timeline, tracks: innerTracks })
      ),
      panelOpen: innerTracks.length > 0,
      tracks: innerTracks,
      playRanges: [],
      activeRangeId: null,
    };

    // Compute tight content bounds (including all animation frames & movement offsets)
    // directly in root-detached inner coordinates so parent folder offsets never leak in.
    let cropX = 0;
    let cropY = 0;
    let innerW = state.width;
    let innerH = state.height;
    if (boundsMode === "fit") {
      const tempDoc: DocumentState = {
        ...state,
        nodes: innerNodes,
        timeline: innerTimeline,
      };
      let union: Rect | null = null;
      for (const n of innerNodes) {
        const b = computeNodeAutoContentBounds(tempDoc, n);
        if (!b || b.w <= 0 || b.h <= 0) continue;
        if (!union) {
          union = { x: b.x, y: b.y, w: b.w, h: b.h };
        } else {
          const minX = Math.min(union.x, b.x);
          const minY = Math.min(union.y, b.y);
          const maxX = Math.max(union.x + union.w, b.x + b.w);
          const maxY = Math.max(union.y + union.h, b.y + b.h);
          union = { x: minX, y: minY, w: maxX - minX, h: maxY - minY };
        }
      }
      if (union && union.w > 0 && union.h > 0) {
        cropX = Math.floor(union.x);
        cropY = Math.floor(union.y);
        innerW = Math.max(1, Math.ceil(union.w));
        innerH = Math.max(1, Math.ceil(union.h));
      }
    }

    if (cropX !== 0 || cropY !== 0 || innerW !== state.width || innerH !== state.height) {
      const cropRect: Rect = { x: cropX, y: cropY, w: innerW, h: innerH };
      const reframeNode = (node: DocumentNode): void => {
        if (node.cropZone) {
          node.cropZone.x -= cropX;
          node.cropZone.y -= cropY;
          node.cropZone.anchorX -= cropX;
          node.cropZone.anchorY -= cropY;
        }
        if (node.kind === "folder") {
          for (const child of node.children) reframeNode(child);
          return;
        }
        if (node.shape) {
          translateShapeLayerData(node.shape, -cropX, -cropY);
          node.pixels = rasterizeShapeLayerData(node.shape, innerW, innerH);
          node.overscan = undefined;
          return;
        }
        if (node.text) {
          node.text.x -= cropX;
          node.text.y -= cropY;
          node.pixels = rasterizeTextLayerData(node.text, innerW, innerH);
          node.overscan = undefined;
          return;
        }
        const unified = buildUnifiedLayerBuffer(
          node.pixels,
          node.overscan,
          state.width,
          state.height
        );
        const cropped = extractWindowFromUnified(unified, cropRect);
        node.pixels = cropped.pixels;
        node.overscan = cropped.overscan;
        if (node.smart) {
          node.smart.x -= cropX;
          node.smart.y -= cropY;
        }
      };
      for (const n of innerNodes) reframeNode(n);
    }

    const innerDoc: DocumentState = {
      id: crypto.randomUUID(),
      name: innerName,
      width: innerW,
      height: innerH,
      nodes: innerNodes,
      activeNodeId: innerNodes[0]?.id ?? null,
      selectionMask: new Uint8Array(innerW * innerH),
      hasSelection: false,
      selectionBounds: null,
      primaryColor: state.primaryColor,
      secondaryColor: state.secondaryColor,
      colorHistory: [...state.colorHistory],
      tabColor: state.tabColor ?? null,
      camera: null,
      rulers: structuredClone(state.rulers),
      timeline: innerTimeline,
      references: [],
      symmetry: { enabled: false, activeSourceId: null, sources: [] },
      smartSources: state.smartSources
        ? Object.fromEntries(
            Array.from(collectUsedSmartSourceIds(innerNodes))
              .filter((sid) => state.smartSources?.[sid])
              .map((sid) => [sid, cloneSmartObjectSource(state.smartSources![sid])])
          )
        : undefined,
    };

    const bytes = await this.hub.serializeDocumentFn(innerDoc);
    const meta = extractDocumentMeta(innerDoc);
    const sourceId = crypto.randomUUID();
    const now = Date.now();
    const source: SmartObjectSource = {
      id: sourceId,
      name: innerName,
      kind: "embedded",
      format: "pryma",
      naturalWidth: meta.width,
      naturalHeight: meta.height,
      frameCount: meta.frameCount,
      fps: meta.fps,
      playRanges: meta.playRanges,
      updatedAt: now,
      prymaBytes: bytes,
      byteLength: bytes.byteLength,
      status: "ok",
    };

    const initialFrame = renderDocumentFramePixels(innerDoc, state.timeline.currentFrame);
    this.decodedDocs.set(sourceId, { updatedAt: now, doc: innerDoc });
    this.frameCache.set(sourceId, now, state.timeline.currentFrame, {
      pixels: initialFrame,
      width: meta.width,
      height: meta.height,
    });

    const layerId = crypto.randomUUID();
    const inst = createDefaultSmartObjectInstance(
      source,
      state.width,
      state.height,
      "crisp"
    );
    // Exact center placement so `Math.round(inst.x - innerW / 2) === cropX` even for odd sizes
    inst.x = cropX + innerW / 2;
    inst.y = cropY + innerH / 2;

    const placed =
      cropX === 0 && cropY === 0 && innerW === state.width && innerH === state.height
        ? { pixels: new Uint32Array(initialFrame), overscan: undefined }
        : resampleSmartBuffer(
            initialFrame,
            innerW,
            innerH,
            state.width,
            state.height,
            {
              x: inst.x,
              y: inst.y,
              scaleX: 1,
              scaleY: 1,
              angleDeg: 0,
              skewXDeg: 0,
              skewYDeg: 0,
              flipX: false,
              flipY: false,
              anchorX: 0.5,
              anchorY: 0.5,
              sampler: inst.sampler,
            }
          );

    const smartLayer: LayerNode = {
      kind: "layer",
      id: layerId,
      name: innerName,
      visible: true,
      opacity: 100,
      blendMode: "normal",
      maskMode: "normal",
      color: chosen[0].color ?? null,
      ...(meta.frameCount > 1 ? { timelineRole: "track" as const } : {}),
      parentId: chosen[0].parentId,
      pixels: placed.pixels,
      ...(placed.overscan ? { overscan: placed.overscan } : {}),
      smart: inst,
    };

    const prevNodesSnapshot = state.nodes.map((n) => cloneNodeDeep(n, null));
    const prevTimeline = structuredClone(state.timeline);
    const prevActive = state.activeNodeId;

    const cmd: Command = {
      id: crypto.randomUUID(),
      label:
        boundsMode === "fit"
          ? "Make Smart Object (Fit Bounds)"
          : "Make Smart Object (Full Canvas)",
      execute: () => {
        this.hub.doc.setSmartSource(cloneSmartObjectSource(source));
        replaceNodesWithSmartLayer(state.nodes, idSet, cloneNodeDeep(smartLayer, smartLayer.parentId) as LayerNode);
        state.timeline.tracks = state.timeline.tracks.filter(
          (t) => !allSubIds.has(t.nodeId)
        );
        if (meta.frameCount > 1) {
          state.timeline.tracks.push({
            id: crypto.randomUUID(),
            nodeId: layerId,
            collapsed: false,
            cels: [
              {
                id: crypto.randomUUID(),
                layerId,
                startFrame: 0,
                duration: meta.frameCount,
                sourceStartFrame: 0,
                isClone: false,
              },
            ],
            keyframes: [],
            opacityKeyframes: [],
            transformKeyframes: [],
          });
        }
        this.hub.doc.setActiveNode(layerId);
        this.hub.events.emit("layer:updated", { nodeId: layerId });
        this.hub.events.emit("timeline:changed", {});
        this.hub.events.emit("smart-object:changed", { sourceId, nodeId: layerId });
      },
      undo: () => {
        state.nodes.splice(0, state.nodes.length, ...prevNodesSnapshot.map((n) => cloneNodeDeep(n, null)));
        this.hub.doc.deleteSmartSource(sourceId);
        state.timeline = structuredClone(prevTimeline);
        this.hub.doc.setActiveNode(prevActive);
        this.hub.events.emit("layer:updated", { nodeId: prevActive ?? "" });
        this.hub.events.emit("timeline:changed", {});
        this.hub.events.emit("smart-object:changed", { sourceId });
      },
    };
    this.hub.history.execute(cmd);
  }

  private async openFromGallery(params: {
    parentId: string;
    parentFilePath: string | null;
    sourceId: string;
    kind: "embedded" | "linked";
    format: SmartObjectFormat;
    name: string;
    relativePath?: string;
    absolutePath?: string;
  }): Promise<void> {
    if (params.kind === "linked") {
      const resolvedPath =
        params.relativePath && params.parentFilePath
          ? resolveRelativePath(params.parentFilePath, params.relativePath)
          : params.absolutePath ?? null;
      if (!resolvedPath) {
        await showConfirmDialog({
          title: "Missing Linked File",
          message: `Could not locate "${params.name}.${params.format}". Open the parent project to relink it.`,
          cancelId: "ok",
          buttons: [{ id: "ok", label: "OK", variant: "primary" }],
        });
        return;
      }

      if (params.format === "pryma") {
        const existingTab = this.hub.doc.findTabByFilePath(resolvedPath);
        if (existingTab) {
          this.hub.doc.switchTab(existingTab);
          return;
        }
        this.hub.events.emit("file:open-path-request", { path: resolvedPath });
        return;
      }

      const choice = await showConfirmDialog({
        title: "Edit Linked File",
        message: `"${params.name}.${params.format}" is an external image. Where do you want to open it?`,
        cancelId: "cancel",
        buttons: [
          { id: "cancel", label: "Cancel" },
          { id: "pryma", label: "Open in Pryma" },
          { id: "external", label: "External Editor", variant: "primary" },
        ],
      });
      if (choice === "external" && isTauriRuntime()) {
        await invoke("open_file_externally", { path: resolvedPath });
      } else if (choice === "pryma") {
        const media = await loadExternalRasterMedia(resolvedPath, params.format);
        const doc = this.buildDocumentFromMedia(params.name, media);
        this.hub.doc.loadDocument(doc, null, true);
      }
      return;
    }

    // Embedded source: if the parent tab is already open, attach directly to it;
    // otherwise open ONLY the Smart Object tab and write back straight to the parent .pryma on save.
    const parentTab = this.hub.doc
      .getAllOpenTabs()
      .find(
        (t) =>
          t.id === params.parentId ||
          (params.parentFilePath !== null && t.filePath === params.parentFilePath)
      );

    if (!this.hub.deserializeDocumentFn) return;

    if (parentTab) {
      const source = parentTab.state.smartSources?.[params.sourceId];
      if (!source || !source.prymaBytes) return;
      const existing = this.hub.doc.findSmartObjectTab(parentTab.id, source.id);
      if (existing) {
        this.hub.doc.switchTab(existing);
        return;
      }
      const innerState = await this.hub.deserializeDocumentFn(source.prymaBytes);
      this.hub.doc.openSmartObjectTab(
        innerState,
        parentTab.id,
        source.id,
        `${source.name} (Smart)`,
        parentTab.filePath
      );
      return;
    }

    if (!params.parentFilePath) return;
    const raw = await readBinaryFile(params.parentFilePath);
    const parentDoc = await this.hub.deserializeDocumentFn(raw);
    const source = parentDoc.smartSources?.[params.sourceId];
    if (!source || !source.prymaBytes) return;

    const innerState = await this.hub.deserializeDocumentFn(source.prymaBytes);
    this.hub.doc.openSmartObjectTab(
      innerState,
      null,
      source.id,
      `${source.name} (Smart)`,
      params.parentFilePath
    );
  }

  private async openSourceForLayer(nodeId: string): Promise<void> {
    const node = this.hub.doc.findNode(nodeId);
    if (!isSmartObjectLayer(node)) return;
    const source = this.hub.doc.getSmartSource(node.smart.sourceId);
    if (!source) return;

    if (source.kind === "embedded") {
      if (!source.prymaBytes || !this.hub.deserializeDocumentFn) return;
      const parentTabId = this.hub.doc.getActiveTabId();
      if (!parentTabId) return;
      const existing = this.hub.doc.findSmartObjectTab(parentTabId, source.id);
      if (existing) {
        this.hub.doc.switchTab(existing);
        return;
      }
      const innerState = await this.hub.deserializeDocumentFn(source.prymaBytes);
      this.hub.doc.openSmartObjectTab(
        innerState,
        parentTabId,
        source.id,
        `${source.name} (Smart)`
      );
      return;
    }

    // Linked source
    const resolvedPath = this.resolveLinkedPath(
      source,
      this.hub.doc.getActiveFilePath()
    );
    if (!resolvedPath) {
      await this.relinkSource(source.id);
      return;
    }

    if (source.format === "pryma") {
      const existingTab = this.hub.doc.findTabByFilePath(resolvedPath);
      if (existingTab) {
        this.hub.doc.switchTab(existingTab);
        return;
      }
      this.hub.events.emit("file:open-path-request", { path: resolvedPath });
      return;
    }

    // Non-.pryma external format: ask user whether to open externally or in Pryma
    const choice = await showConfirmDialog({
      title: "Edit Linked File",
      message: `"${source.name}.${source.format}" is an external image. Where do you want to open it?`,
      cancelId: "cancel",
      buttons: [
        { id: "cancel", label: "Cancel" },
        { id: "pryma", label: "Open in Pryma" },
        { id: "external", label: "External Editor", variant: "primary" },
      ],
    });
    if (choice === "external" && isTauriRuntime()) {
      await invoke("open_file_externally", { path: resolvedPath });
    } else if (choice === "pryma") {
      const media = await loadExternalRasterMedia(resolvedPath, source.format);
      const doc = this.buildDocumentFromMedia(source.name, media);
      this.hub.doc.loadDocument(doc, null, true);
    }
  }

  private async saveNestedSmartObjectTab(tabId: string): Promise<boolean> {
    const info = this.hub.doc.getTabById(tabId);
    if (!info?.smartSourceId) return false;
    if (!info.smartParentTabId && !info.smartParentFilePath) return false;
    if (!this.hub.serializeDocumentFn) return false;

    const innerState = this.hub.doc.getTabState(tabId);
    if (!innerState) return false;

    const savedHistory = this.hub.saveHistoryInFile
      ? this.hub.history.exportSerialized(this.hub.savedHistoryStates)
      : undefined;
    const newBytes = await this.hub.serializeDocumentFn(innerState, savedHistory);
    const meta = extractDocumentMeta(innerState);
    const now = Date.now();

    // Resolve live parent tab (either originally linked or opened meanwhile)
    const liveParentTabId =
      (info.smartParentTabId && this.hub.doc.getTabState(info.smartParentTabId)
        ? info.smartParentTabId
        : null) ??
      (info.smartParentFilePath
        ? this.hub.doc.findTabByFilePath(info.smartParentFilePath)
        : null);

    // Standalone save back directly into the parent .pryma on disk (no parent tab needed)
    if (!liveParentTabId && info.smartParentFilePath && this.hub.deserializeDocumentFn) {
      const parentBytes = await readBinaryFile(info.smartParentFilePath);
      const parentDoc = await this.hub.deserializeDocumentFn(parentBytes);
      const oldSource = parentDoc.smartSources?.[info.smartSourceId];
      if (!oldSource) return false;

      const updatedSource: SmartObjectSource = {
        ...cloneSmartObjectSource(oldSource),
        naturalWidth: meta.width,
        naturalHeight: meta.height,
        frameCount: meta.frameCount,
        fps: meta.fps,
        playRanges: meta.playRanges,
        updatedAt: now,
        prymaBytes: newBytes,
        byteLength: newBytes.byteLength,
        status: "ok",
        errorMessage: undefined,
      };
      if (!parentDoc.smartSources) parentDoc.smartSources = {};
      parentDoc.smartSources[updatedSource.id] = updatedSource;
      this.frameCache.invalidateSource(updatedSource.id);
      this.renderCache.invalidateSource(updatedSource.id);
      this.decodedDocs.delete(updatedSource.id);
      await this.refreshSmartObjectsInState(
        parentDoc,
        updatedSource.id,
        undefined,
        info.smartParentFilePath
      );

      const outParentBytes = await this.hub.serializeDocumentFn(
        parentDoc,
        parentDoc.savedHistory
      );
      await invoke("write_pryma_file", outParentBytes, {
        headers: { "x-pryma-path": encodeURIComponent(info.smartParentFilePath) },
      });

      this.hub.doc.markTabSaved(tabId);
      this.hub.events.emit("smart-object:changed", { sourceId: info.smartSourceId });
      this.hub.events.emit("file:saved", {
        documentId: innerState.id,
        name: innerState.name,
        filePath: null,
      });
      return true;
    }

    if (!liveParentTabId) return false;
    const parentState = this.hub.doc.getTabState(liveParentTabId);
    if (!parentState) return false;
    const oldSource = parentState.smartSources?.[info.smartSourceId];
    if (!oldSource) return false;

    const updatedSource: SmartObjectSource = {
      ...cloneSmartObjectSource(oldSource),
      naturalWidth: meta.width,
      naturalHeight: meta.height,
      frameCount: meta.frameCount,
      fps: meta.fps,
      playRanges: meta.playRanges,
      updatedAt: now,
      prymaBytes: newBytes,
      byteLength: newBytes.byteLength,
      status: "ok",
      errorMessage: undefined,
    };

    const prevSourceSnapshot = cloneSmartObjectSource(oldSource);

    // Switch momentarily to parent to push a single isolated undoable blob-swap step
    const applyUpdate = (src: SmartObjectSource) => {
      if (!parentState.smartSources) parentState.smartSources = {};
      parentState.smartSources[src.id] = cloneSmartObjectSource(src);
      this.frameCache.invalidateSource(src.id);
      this.renderCache.invalidateSource(src.id);
      this.decodedDocs.delete(src.id);
    };

    applyUpdate(updatedSource);
    this.hub.doc.markTabSaved(tabId);
    this.hub.doc.markTabDirty(liveParentTabId);

    // Record a single lightweight source-swap undo step in the parent tab
    this.hub.doc.pushTabHistoryCommand(liveParentTabId, {
      id: crypto.randomUUID(),
      label: `Edit Smart Object (${updatedSource.name})`,
      execute: () => {
        applyUpdate(updatedSource);
        void this.refreshSmartObjectsInState(parentState, info.smartSourceId!);
        this.hub.events.emit("smart-object:changed", { sourceId: info.smartSourceId! });
      },
      undo: () => {
        applyUpdate(prevSourceSnapshot);
        void this.refreshSmartObjectsInState(parentState, info.smartSourceId!);
        this.hub.events.emit("smart-object:changed", { sourceId: info.smartSourceId! });
      },
    });

    this.hub.events.emit("smart-object:changed", { sourceId: info.smartSourceId });
    this.hub.events.emit("file:saved", {
      documentId: innerState.id,
      name: innerState.name,
      filePath: null,
    });

    await this.refreshSmartObjectsInState(parentState, info.smartSourceId);
    return true;
  }

  private makeUnique(nodeIds: string[]): void {
    const state = this.hub.doc.getState();
    const layers = nodeIds
      .map((id) => this.hub.doc.findNode(id))
      .filter(isSmartObjectLayer);
    if (layers.length === 0) return;

    const baseSource = state.smartSources?.[layers[0].smart.sourceId];
    if (!baseSource) return;

    const newSourceId = crypto.randomUUID();
    const clonedSource: SmartObjectSource = {
      ...cloneSmartObjectSource(baseSource),
      id: newSourceId,
      name: `${baseSource.name} Unique`,
      updatedAt: Date.now(),
    };
    const prevMap = layers.map((l) => ({
      layer: l,
      oldSourceId: l.smart.sourceId,
    }));

    const cmd: Command = {
      id: crypto.randomUUID(),
      label: "Make Smart Object Unique",
      execute: () => {
        this.hub.doc.setSmartSource(cloneSmartObjectSource(clonedSource));
        for (const item of prevMap) {
          item.layer.smart.sourceId = newSourceId;
        }
        this.hub.events.emit("smart-object:changed", { sourceId: newSourceId });
        void this.refreshActiveDocumentSmartObjects();
      },
      undo: () => {
        for (const item of prevMap) {
          item.layer.smart.sourceId = item.oldSourceId;
        }
        this.hub.doc.deleteSmartSource(newSourceId);
        this.hub.events.emit("smart-object:changed", { sourceId: baseSource.id });
        void this.refreshActiveDocumentSmartObjects();
      },
    };
    this.hub.history.execute(cmd);
  }

  private syncToSharedSource(nodeIds: string[], targetSourceId: string): void {
    const state = this.hub.doc.getState();
    const layers = nodeIds
      .map((id) => this.hub.doc.findNode(id))
      .filter(isSmartObjectLayer);
    if (layers.length < 2) return;

    const prevSources = state.smartSources
      ? Object.fromEntries(
          Object.entries(state.smartSources).map(([k, v]) => [k, cloneSmartObjectSource(v)])
        )
      : {};
    const prevAssignments = layers.map((l) => ({
      layer: l,
      oldSourceId: l.smart.sourceId,
    }));

    const cmd: Command = {
      id: crypto.randomUUID(),
      label: "Sync Smart Objects to Shared Source",
      execute: () => {
        for (const a of prevAssignments) {
          a.layer.smart.sourceId = targetSourceId;
        }
        this.pruneUnusedSources(state);
        this.hub.events.emit("smart-object:changed", { sourceId: targetSourceId });
        void this.refreshActiveDocumentSmartObjects();
      },
      undo: () => {
        state.smartSources = Object.fromEntries(
          Object.entries(prevSources).map(([k, v]) => [k, cloneSmartObjectSource(v)])
        );
        for (const a of prevAssignments) {
          a.layer.smart.sourceId = a.oldSourceId;
        }
        this.hub.events.emit("smart-object:changed", { sourceId: targetSourceId });
        void this.refreshActiveDocumentSmartObjects();
      },
    };
    this.hub.history.execute(cmd);
  }

  private selectAllSynced(nodeId: string): void {
    const node = this.hub.doc.findNode(nodeId);
    if (!isSmartObjectLayer(node)) return;
    const ids = collectSmartSourceInstanceIds(
      this.hub.doc.getState().nodes,
      node.smart.sourceId
    );
    if (ids.length > 0) {
      this.hub.doc.setSelectedNodeIds(ids);
      this.hub.doc.setActiveNode(nodeId);
      this.hub.events.emit("layers:selection-changed", {
        nodeIds: ids,
        cloneCelIds: [],
      });
    }
  }

  private async replaceSourceForLayer(nodeId: string): Promise<void> {
    if (!isTauriRuntime()) return;
    const node = this.hub.doc.findNode(nodeId);
    if (!isSmartObjectLayer(node)) return;
    const existingSource = this.hub.doc.getSmartSource(node.smart.sourceId);
    if (!existingSource) return;

    const selected = await openDialog({
      title: "Replace Embedded Smart Object",
      multiple: false,
      filters: [{ name: "Supported Files", extensions: PLACE_EXTENSIONS }],
    });
    if (!selected || typeof selected !== "string") return;
    const format = detectSmartObjectFormat(selected);
    if (!format) return;

    const loaded = await this.loadSourceFromDisk(
      selected,
      format,
      "embedded",
      this.hub.doc.getActiveFilePath(),
      existingSource.id
    );
    const prevSource = cloneSmartObjectSource(existingSource);
    const nextSource = cloneSmartObjectSource(loaded.source);
    const parentTabId = this.hub.doc.getActiveTabId();
    const state = this.hub.doc.getState();
    const instanceIds = collectSmartSourceInstanceIds(state.nodes, existingSource.id);
    const prevNames = instanceIds.map((id) => ({
      id,
      name: this.hub.doc.findNode(id)?.name ?? "",
    }));
    const shouldRename = false;

    const applySource = (
      src: SmartObjectSource,
      restoreNames?: Array<{ id: string; name: string }>
    ) => {
      if (parentTabId) {
        const staleTab = this.hub.doc.findSmartObjectTab(parentTabId, src.id);
        if (staleTab) {
          this.hub.doc.closeTab(staleTab);
          if (this.hub.doc.getActiveTabId() !== parentTabId) {
            this.hub.doc.switchTab(parentTabId);
          }
        }
      }
      this.hub.doc.setSmartSource(cloneSmartObjectSource(src));
      if (restoreNames) {
        for (const item of restoreNames) {
          const target = this.hub.doc.findNode(item.id);
          if (target) target.name = item.name;
        }
      } else if (shouldRename) {
        for (const id of instanceIds) {
          const target = this.hub.doc.findNode(id);
          if (target) target.name = src.name;
        }
      }
      this.frameCache.invalidateSource(src.id);
      this.renderCache.invalidateSource(src.id);
      this.decodedDocs.delete(src.id);
      this.hub.events.emit("smart-object:changed", { sourceId: src.id });
    };

    const cmd: Command = {
      id: crypto.randomUUID(),
      label: "Replace Embedded Smart Object",
      execute: () => {
        applySource(nextSource);
        void this.refreshActiveDocumentSmartObjects();
      },
      undo: () => {
        applySource(prevSource, prevNames);
        void this.refreshActiveDocumentSmartObjects();
      },
    };
    this.hub.history.execute(cmd);
    await this.refreshActiveDocumentSmartObjects();
  }

  private async relinkSource(sourceId: string): Promise<void> {
    if (!isTauriRuntime()) return;
    const existing = this.hub.doc.getSmartSource(sourceId);
    if (!existing) return;
    const selected = await openDialog({
      title:
        existing.kind === "linked"
          ? `Relink "${existing.name}"`
          : `Link "${existing.name}" to File`,
      multiple: false,
      filters: [{ name: "Supported Files", extensions: PLACE_EXTENSIONS }],
    });
    if (!selected || typeof selected !== "string") return;
    const format = detectSmartObjectFormat(selected);
    if (!format) return;

    const parentTabId = this.hub.doc.getActiveTabId();
    const state = this.hub.doc.getState();
    const prevSource = cloneSmartObjectSource(existing);
    const instanceIds = collectSmartSourceInstanceIds(state.nodes, sourceId);
    const prevNames = instanceIds.map((id) => ({
      id,
      name: this.hub.doc.findNode(id)?.name ?? "",
    }));

    const loaded = await this.loadSourceFromDisk(
      selected,
      format,
      "linked",
      this.hub.doc.getActiveFilePath(),
      sourceId
    );
    const nextSource = cloneSmartObjectSource(loaded.source);

    const applyRelink = (
      src: SmartObjectSource,
      restoreNames?: Array<{ id: string; name: string }>
    ) => {
      if (parentTabId) {
        const staleTab = this.hub.doc.findSmartObjectTab(parentTabId, sourceId);
        if (staleTab) {
          this.hub.doc.closeTab(staleTab);
          if (this.hub.doc.getActiveTabId() !== parentTabId) {
            this.hub.doc.switchTab(parentTabId);
          }
        }
      }
      this.hub.doc.setSmartSource(cloneSmartObjectSource(src));
      if (restoreNames) {
        for (const item of restoreNames) {
          const target = this.hub.doc.findNode(item.id);
          if (target) target.name = item.name;
        }
      } else {
        for (const id of instanceIds) {
          const target = this.hub.doc.findNode(id);
          if (target) target.name = src.name;
        }
      }
      this.frameCache.invalidateSource(sourceId);
      this.renderCache.invalidateSource(sourceId);
      this.decodedDocs.delete(sourceId);
      this.hub.events.emit("smart-object:changed", { sourceId });
    };

    this.hub.history.execute({
      id: crypto.randomUUID(),
      label: existing.kind === "linked" ? "Relink File" : "Link Smart Object to File",
      execute: () => {
        applyRelink(nextSource);
        void this.refreshActiveDocumentSmartObjects();
      },
      undo: () => {
        applyRelink(prevSource, prevNames);
        void this.refreshActiveDocumentSmartObjects();
      },
    });
    await this.refreshActiveDocumentSmartObjects();
  }

  private async embedLinkedSource(sourceId: string): Promise<void> {
    const src = this.hub.doc.getSmartSource(sourceId);
    if (!src || src.kind !== "linked") return;
    const resolved = this.resolveLinkedPath(src, this.hub.doc.getActiveFilePath());
    if (!resolved) return;

    const loaded = await this.loadSourceFromDisk(
      resolved,
      src.format,
      "embedded",
      this.hub.doc.getActiveFilePath(),
      sourceId
    );
    const prev = cloneSmartObjectSource(src);
    const next = cloneSmartObjectSource(loaded.source);

    this.hub.history.execute({
      id: crypto.randomUUID(),
      label: "Embed Smart Object",
      execute: () => {
        this.hub.doc.setSmartSource(cloneSmartObjectSource(next));
        this.hub.events.emit("smart-object:changed", { sourceId });
      },
      undo: () => {
        this.hub.doc.setSmartSource(cloneSmartObjectSource(prev));
        this.hub.events.emit("smart-object:changed", { sourceId });
      },
    });
  }

  private async exportAndLinkEmbeddedSource(sourceId: string): Promise<void> {
    if (!isTauriRuntime()) return;
    const src = this.hub.doc.getSmartSource(sourceId);
    if (!src || src.kind !== "embedded" || !src.prymaBytes) return;

    const targetPath = await saveDialog({
      title: "Export & Link Smart Object",
      defaultPath: `${src.name}.pryma`,
      filters: [{ name: "Pryma Project", extensions: ["pryma"] }],
    });
    if (!targetPath) return;

    await invoke("write_pryma_file", src.prymaBytes, {
      headers: { "x-pryma-path": encodeURIComponent(targetPath) },
    });
    const stat = await statFile(targetPath);
    const parentPath = this.hub.doc.getActiveFilePath();
    const linkedName = extractFileNameBase(targetPath);
    const prev = cloneSmartObjectSource(src);
    const next: SmartObjectSource = {
      ...cloneSmartObjectSource(src),
      name: linkedName,
      kind: "linked",
      prymaBytes: undefined,
      byteLength: undefined,
      relativePath: parentPath ? computeRelativePath(parentPath, targetPath) : undefined,
      absolutePath: targetPath,
      lastModifiedMs: stat?.modifiedMs,
      fileSize: stat?.size,
      status: "ok",
    };
    const instanceIds = collectSmartSourceInstanceIds(
      this.hub.doc.getState().nodes,
      sourceId
    );
    const prevNames = instanceIds.map((id) => ({
      id,
      name: this.hub.doc.findNode(id)?.name ?? "",
    }));

    this.hub.history.execute({
      id: crypto.randomUUID(),
      label: "Export & Link Smart Object",
      execute: () => {
        this.hub.doc.setSmartSource(cloneSmartObjectSource(next));
        for (const id of instanceIds) {
          const target = this.hub.doc.findNode(id);
          if (target) target.name = linkedName;
        }
        this.hub.events.emit("smart-object:changed", { sourceId });
      },
      undo: () => {
        this.hub.doc.setSmartSource(cloneSmartObjectSource(prev));
        for (const item of prevNames) {
          const target = this.hub.doc.findNode(item.id);
          if (target) target.name = item.name;
        }
        this.hub.events.emit("smart-object:changed", { sourceId });
      },
    });
  }

  private async clearEmbeddedSourceHistory(sourceId: string): Promise<void> {
    const src = this.hub.doc.getSmartSource(sourceId);
    if (!src || src.kind !== "embedded" || !src.prymaBytes) return;
    if (!this.hub.deserializeDocumentFn || !this.hub.serializeDocumentFn) return;

    const doc = await this.hub.deserializeDocumentFn(src.prymaBytes);
    const strippedBytes = await this.hub.serializeDocumentFn(doc, undefined);
    const prev = cloneSmartObjectSource(src);
    const next: SmartObjectSource = {
      ...cloneSmartObjectSource(src),
      prymaBytes: strippedBytes,
      byteLength: strippedBytes.byteLength,
      updatedAt: Date.now(),
    };
    this.hub.history.execute({
      id: crypto.randomUUID(),
      label: "Clear Smart Object History",
      execute: () => {
        this.hub.doc.setSmartSource(cloneSmartObjectSource(next));
        this.hub.events.emit("smart-object:changed", { sourceId });
      },
      undo: () => {
        this.hub.doc.setSmartSource(cloneSmartObjectSource(prev));
        this.hub.events.emit("smart-object:changed", { sourceId });
      },
    });
  }

  private async unpackToFolder(nodeId: string): Promise<void> {
    const node = this.hub.doc.findNode(nodeId);
    if (!isSmartObjectLayer(node) || !this.hub.deserializeDocumentFn) return;
    const src = this.hub.doc.getSmartSource(node.smart.sourceId);
    if (!src || src.kind !== "embedded" || !src.prymaBytes) return;

    const inner = await this.hub.deserializeDocumentFn(src.prymaBytes);
    const state = this.hub.doc.getState();
    const smartInst = cloneSmartObjectInstance(node.smart);
    const folderId = crypto.randomUUID();
    const isNonTranslateTransformed =
      Math.abs(smartInst.scaleX - 1) > 1e-4 ||
      Math.abs(smartInst.scaleY - 1) > 1e-4 ||
      Math.abs(smartInst.angleDeg) > 1e-4 ||
      Math.abs(smartInst.skewXDeg) > 1e-4 ||
      Math.abs(smartInst.skewYDeg) > 1e-4 ||
      smartInst.flipX ||
      smartInst.flipY ||
      Boolean(smartInst.quad) ||
      Boolean(smartInst.warp);
    const translateOffsetX = Math.round(
      smartInst.x - smartInst.anchorX * inner.width
    );
    const translateOffsetY = Math.round(
      smartInst.y - smartInst.anchorY * inner.height
    );

    const resolveUnpackedCropZone = (
      zone: DocumentNode["cropZone"]
    ): DocumentNode["cropZone"] => {
      if (!zone || isNonTranslateTransformed) return undefined;
      const cloned = cloneExportCropZone(zone);
      cloned.x += translateOffsetX;
      cloned.y += translateOffsetY;
      cloned.anchorX += translateOffsetX;
      cloned.anchorY += translateOffsetY;
      return cloned;
    };

    // Reframe every leaf layer from inner document dimensions to parent canvas
    // dimensions using the Smart Object's affine transform so pixels never shear
    // across mismatched row widths and off-canvas content stays in overscan.
    const unpackNode = (n: DocumentNode, parentId: string): DocumentNode => {
      const unpackedZone = resolveUnpackedCropZone(n.cropZone);
      if (n.kind === "folder") {
        const clonedFolder: FolderNode = {
          kind: "folder",
          id: n.id,
          name: n.name,
          visible: n.visible,
          ...(n.locked ? { locked: true } : {}),
          opacity: n.opacity,
          blendMode: n.blendMode,
          maskMode: n.maskMode,
          ...(n.levels ? { levels: cloneLevels(n.levels) } : {}),
          ...(n.hsb ? { hsb: cloneHsb(n.hsb) } : {}),
          ...(unpackedZone ? { cropZone: unpackedZone } : {}),
          color: n.color ?? null,
          isAnimated: n.isAnimated,
          timelineRole: n.timelineRole,
          parentId,
          expanded: n.expanded,
          children: n.children.map((c) => unpackNode(c, n.id)),
        };
        return clonedFolder;
      }

      const cloned = cloneNodeDeep(n, parentId) as LayerNode;
      if (unpackedZone) {
        cloned.cropZone = unpackedZone;
      } else {
        delete cloned.cropZone;
      }
      if (inner.width > 0 && inner.height > 0 && cloned.pixels.length === inner.width * inner.height) {
        const resampled = resampleSmartBuffer(
          cloned.pixels,
          inner.width,
          inner.height,
          state.width,
          state.height,
          {
            x: smartInst.x,
            y: smartInst.y,
            scaleX: smartInst.scaleX,
            scaleY: smartInst.scaleY,
            angleDeg: smartInst.angleDeg,
            skewXDeg: smartInst.skewXDeg,
            skewYDeg: smartInst.skewYDeg,
            flipX: smartInst.flipX,
            flipY: smartInst.flipY,
            anchorX: smartInst.anchorX,
            anchorY: smartInst.anchorY,
            sampler: smartInst.sampler,
            quad: smartInst.quad,
            warp: smartInst.warp,
          }
        );
        cloned.pixels = resampled.pixels;
        cloned.overscan = resampled.overscan;
      } else if (cloned.pixels.length !== state.width * state.height) {
        const resized = new Uint32Array(state.width * state.height);
        resized.set(cloned.pixels.subarray(0, resized.length));
        cloned.pixels = resized;
      }
      return cloned;
    };

    const folder: FolderNode = {
      kind: "folder",
      id: folderId,
      name: node.name,
      visible: node.visible,
      ...(node.locked ? { locked: true } : {}),
      opacity: node.opacity,
      blendMode: node.blendMode === "normal" ? "pass-through" : node.blendMode,
      maskMode: node.maskMode,
      ...(node.levels ? { levels: cloneLevels(node.levels) } : {}),
      ...(node.hsb ? { hsb: cloneHsb(node.hsb) } : {}),
      color: node.color ?? null,
      parentId: node.parentId,
      expanded: true,
      children: inner.nodes.map((n) => unpackNode(n, folderId)),
    };

    const prevNodes = state.nodes.map((n) => cloneNodeDeep(n, null));
    const prevSources = state.smartSources
      ? Object.fromEntries(
          Object.entries(state.smartSources).map(([k, v]) => [k, cloneSmartObjectSource(v)])
        )
      : undefined;

    this.hub.history.execute({
      id: crypto.randomUUID(),
      label: "Unpack Smart Object to Folder",
      execute: () => {
        replaceNodeById(state.nodes, nodeId, cloneNodeDeep(folder, folder.parentId));
        this.pruneUnusedSources(state);
        this.hub.doc.setActiveNode(folderId);
        this.hub.events.emit("layer:updated", { nodeId: folderId });
        this.hub.events.emit("smart-object:changed", {});
      },
      undo: () => {
        state.nodes.splice(0, state.nodes.length, ...prevNodes.map((n) => cloneNodeDeep(n, null)));
        if (prevSources) {
          state.smartSources = Object.fromEntries(
            Object.entries(prevSources).map(([k, v]) => [k, cloneSmartObjectSource(v)])
          );
        }
        this.hub.doc.setActiveNode(nodeId);
        this.hub.events.emit("layer:updated", { nodeId });
        this.hub.events.emit("smart-object:changed", { sourceId: smartInst.sourceId, nodeId });
      },
    });
  }

  private rasterizeLayer(nodeId: string): void {
    const node = this.hub.doc.findNode(nodeId);
    if (!isSmartObjectLayer(node)) return;
    const prevSmart = cloneSmartObjectInstance(node.smart);
    const state = this.hub.doc.getState();
    const prevSources = state.smartSources
      ? Object.fromEntries(
          Object.entries(state.smartSources).map(([k, v]) => [k, cloneSmartObjectSource(v)])
        )
      : undefined;

    this.hub.history.execute({
      id: crypto.randomUUID(),
      label: "Rasterize Smart Object",
      execute: () => {
        delete (node as LayerNode).smart;
        this.pruneUnusedSources(state);
        this.hub.events.emit("layer:updated", { nodeId });
        this.hub.events.emit("smart-object:changed", {});
      },
      undo: () => {
        if (prevSources) {
          state.smartSources = Object.fromEntries(
            Object.entries(prevSources).map(([k, v]) => [k, cloneSmartObjectSource(v)])
          );
        }
        node.smart = cloneSmartObjectInstance(prevSmart);
        this.hub.events.emit("layer:updated", { nodeId });
        this.hub.events.emit("smart-object:changed", { sourceId: prevSmart.sourceId, nodeId });
      },
    });
  }

  private previewInstance(
    nodeId: string,
    patch: Partial<SmartObjectInstance>
  ): void {
    const node = this.hub.doc.findNode(nodeId);
    if (!isSmartObjectLayer(node)) return;
    Object.assign(node.smart, patch);
    void this.refreshActiveDocumentSmartObjects(nodeId);
  }

  private updateInstance(
    nodeId: string,
    patch: Partial<SmartObjectInstance>,
    label: string,
    fitClipToRange = false
  ): void {
    const node = this.hub.doc.findNode(nodeId);
    if (!isSmartObjectLayer(node)) return;
    const state = this.hub.doc.getState();
    const prevSmart = cloneSmartObjectInstance(node.smart);
    const nextSmart: SmartObjectInstance = { ...cloneSmartObjectInstance(node.smart), ...patch };
    const prevTimeline = structuredClone(state.timeline);

    this.hub.history.execute({
      id: crypto.randomUUID(),
      label,
      execute: () => {
        node.smart = cloneSmartObjectInstance(nextSmart);
        if (fitClipToRange && nextSmart.mode === "animated") {
          const src = this.hub.doc.getSmartSource(nextSmart.sourceId);
          if (src) {
            const bounds = resolveSmartObjectFrameBounds(
              src,
              nextSmart,
              state.timeline.fps
            );
            let track = state.timeline.tracks.find((t) => t.nodeId === nodeId);
            if (!track) {
              node.timelineRole = "track";
              track = {
                id: crypto.randomUUID(),
                nodeId,
                collapsed: false,
                cels: [
                  {
                    id: crypto.randomUUID(),
                    layerId: nodeId,
                    startFrame: state.timeline.currentFrame,
                    duration: bounds.maxParentDuration,
                    sourceStartFrame: 0,
                    isClone: false,
                  },
                ],
                keyframes: [],
                opacityKeyframes: [],
                transformKeyframes: [],
              };
              state.timeline.tracks.push(track);
            } else if (track.cels.length > 0) {
              track.cels[0].sourceStartFrame = 0;
              track.cels[0].duration = bounds.maxParentDuration;
            }
          }
        }
        this.hub.events.emit("smart-object:changed", { nodeId });
        this.hub.events.emit("timeline:changed", {});
        void this.refreshActiveDocumentSmartObjects(nodeId);
      },
      undo: () => {
        node.smart = cloneSmartObjectInstance(prevSmart);
        state.timeline = structuredClone(prevTimeline);
        this.hub.events.emit("smart-object:changed", { nodeId });
        this.hub.events.emit("timeline:changed", {});
        void this.refreshActiveDocumentSmartObjects(nodeId);
      },
    });
  }

  private resetTransform(nodeId: string): void {
    const state = this.hub.doc.getState();
    this.updateInstance(
      nodeId,
      {
        x: Math.round(state.width / 2),
        y: Math.round(state.height / 2),
        scaleX: 1,
        scaleY: 1,
        angleDeg: 0,
        skewXDeg: 0,
        skewYDeg: 0,
        flipX: false,
        flipY: false,
        anchorX: 0.5,
        anchorY: 0.5,
        quad: undefined,
        warp: undefined,
      },
      "Reset Smart Object Transform"
    );
  }

  private pruneUnusedSources(state: DocumentState): void {
    if (!state.smartSources) return;
    const used = collectUsedSmartSourceIds(state.nodes);
    for (const id of Object.keys(state.smartSources)) {
      if (!used.has(id)) {
        delete state.smartSources[id];
        this.decodedDocs.delete(id);
        this.frameCache.invalidateSource(id);
        this.renderCache.invalidateSource(id);
      }
    }
    if (Object.keys(state.smartSources).length === 0) {
      delete state.smartSources;
    }
  }

  private resolveLinkedPath(
    source: SmartObjectSource,
    parentFilePath: string | null
  ): string | null {
    if (source.relativePath && parentFilePath) {
      return resolveRelativePath(parentFilePath, source.relativePath);
    }
    return source.absolutePath ?? null;
  }

  private detectCyclePaths(
    parentFilePath: string | null,
    targetPath: string,
    depth: number
  ): boolean {
    if (depth >= MAX_SMART_OBJECT_DEPTH) return true;
    if (parentFilePath && parentFilePath === targetPath) return true;
    return false;
  }

  private getSmartSourcePreviewDataUrl(sourceId: string): string | null {
    const state = this.hub.doc.getState();
    const source = state.smartSources?.[sourceId];
    if (!source) return null;

    let frame = this.frameCache.get(source.id, source.updatedAt, 0);
    if (!frame) {
      const decoded = this.decodedDocs.get(source.id);
      if (decoded && decoded.updatedAt === source.updatedAt) {
        const pixels = renderDocumentFramePixels(decoded.doc, 0);
        frame = { pixels, width: decoded.doc.width, height: decoded.doc.height };
        this.frameCache.set(source.id, source.updatedAt, 0, frame);
      }
    }
    if (!frame || frame.width <= 0 || frame.height <= 0) {
      // Fallback: extract preview from the first layer referencing this source
      const instIds = collectSmartSourceInstanceIds(state.nodes, source.id);
      if (instIds.length > 0) {
        const layer = this.hub.doc.findNode(instIds[0]);
        if (layer && layer.kind === "layer") {
          return this.renderPixelBufferToDataUrl(
            layer.pixels,
            state.width,
            state.height,
            128
          );
        }
      }
      return null;
    }

    return this.renderPixelBufferToDataUrl(
      frame.pixels,
      frame.width,
      frame.height,
      128
    );
  }

  private renderPixelBufferToDataUrl(
    pixels: Uint32Array,
    width: number,
    height: number,
    maxSide: number
  ): string | null {
    if (width <= 0 || height <= 0 || pixels.length < width * height) return null;
    const srcCanvas = document.createElement("canvas");
    srcCanvas.width = width;
    srcCanvas.height = height;
    const srcCtx = srcCanvas.getContext("2d");
    if (!srcCtx) return null;
    const imgData = new ImageData(
      new Uint8ClampedArray(pixels.buffer, pixels.byteOffset, width * height * 4).slice(),
      width,
      height
    );
    srcCtx.putImageData(imgData, 0, 0);

    const longest = Math.max(width, height);
    if (longest <= maxSide) {
      return srcCanvas.toDataURL("image/png");
    }

    const scale = maxSide / longest;
    const dstW = Math.max(1, Math.round(width * scale));
    const dstH = Math.max(1, Math.round(height * scale));
    const dstCanvas = document.createElement("canvas");
    dstCanvas.width = dstW;
    dstCanvas.height = dstH;
    const dstCtx = dstCanvas.getContext("2d");
    if (!dstCtx) return srcCanvas.toDataURL("image/png");
    dstCtx.imageSmoothingEnabled = false;
    dstCtx.drawImage(srcCanvas, 0, 0, dstW, dstH);
    return dstCanvas.toDataURL("image/png");
  }

  private getSmartObjectFrameSync(
    nodeId: string
  ): { pixels: Uint32Array; width: number; height: number } | null {
    const state = this.hub.doc.getState();
    const node = this.hub.doc.findNode(nodeId);
    if (!isSmartObjectLayer(node)) return null;
    const source = state.smartSources?.[node.smart.sourceId];
    if (!source) return null;

    const parentFrame = state.timeline.currentFrame;
    const parentFps = state.timeline.fps || 12;
    const track = state.timeline.tracks.find((t) => t.nodeId === nodeId);
    const cel =
      track?.cels.find(
        (c) => parentFrame >= c.startFrame && parentFrame < c.startFrame + c.duration
      ) ??
      track?.cels[0] ??
      null;
    const srcFrameIdx = resolveSmartObjectSourceFrame(
      source,
      node.smart,
      cel,
      parentFrame,
      parentFps
    );

    const cached = this.frameCache.get(source.id, source.updatedAt, srcFrameIdx);
    if (cached) {
      return { pixels: cached.pixels, width: cached.width, height: cached.height };
    }

    const decoded = this.decodedDocs.get(source.id);
    if (decoded && decoded.updatedAt === source.updatedAt) {
      const pixels = renderDocumentFramePixels(decoded.doc, srcFrameIdx);
      const entry = { pixels, width: decoded.doc.width, height: decoded.doc.height };
      this.frameCache.set(source.id, source.updatedAt, srcFrameIdx, entry);
      return entry;
    }

    // Trigger async warmup for next call if cold
    void this.refreshActiveDocumentSmartObjects(nodeId);
    return null;
  }

  private async ensureSourceFrame(
    state: DocumentState,
    source: SmartObjectSource,
    frameIndex: number,
    parentFilePath: string | null
  ): Promise<{ pixels: Uint32Array; width: number; height: number } | null> {
    const cached = this.frameCache.get(source.id, source.updatedAt, frameIndex);
    if (cached) return cached;

    if (source.kind === "embedded" && source.prymaBytes) {
      if (!this.hub.deserializeDocumentFn) return null;
      let entry = this.decodedDocs.get(source.id);
      if (!entry || entry.updatedAt !== source.updatedAt) {
        const doc = await this.hub.deserializeDocumentFn(source.prymaBytes);
        entry = { updatedAt: source.updatedAt, doc };
        this.decodedDocs.set(source.id, entry);
      }
      const pixels = renderDocumentFramePixels(entry.doc, frameIndex);
      const res = { pixels, width: entry.doc.width, height: entry.doc.height };
      this.frameCache.set(source.id, source.updatedAt, frameIndex, res);
      return res;
    }

    if (source.kind === "linked") {
      const path = this.resolveLinkedPath(source, parentFilePath);
      if (!path) {
        source.status = "missing";
        return null;
      }
      try {
        if (source.format === "pryma") {
          if (!this.hub.deserializeDocumentFn) return null;
          let entry = this.decodedDocs.get(source.id);
          if (!entry || entry.updatedAt !== source.updatedAt) {
            const bytes = await readBinaryFile(path);
            const doc = await this.hub.deserializeDocumentFn(bytes);
            entry = { updatedAt: source.updatedAt, doc };
            this.decodedDocs.set(source.id, entry);
          }
          const pixels = renderDocumentFramePixels(entry.doc, frameIndex);
          const res = { pixels, width: entry.doc.width, height: entry.doc.height };
          this.frameCache.set(source.id, source.updatedAt, frameIndex, res);
          source.status = "ok";
          return res;
        }
        const media = await loadExternalRasterMedia(path, source.format);
        for (let i = 0; i < media.frames.length; i++) {
          this.frameCache.set(source.id, source.updatedAt, i, {
            pixels: media.frames[i].pixels,
            width: media.width,
            height: media.height,
          });
        }
        source.status = "ok";
        const hit = this.frameCache.get(source.id, source.updatedAt, frameIndex);
        return hit ?? { pixels: media.frames[0].pixels, width: media.width, height: media.height };
      } catch (err) {
        source.status = "missing";
        source.errorMessage = err instanceof Error ? err.message : String(err);
        void state;
        return null;
      }
    }

    return null;
  }

  private async refreshActiveDocumentSmartObjects(
    onlyNodeId?: string
  ): Promise<void> {
    if (!this.hub.doc.hasActiveDocument()) return;
    await this.refreshSmartObjectsInState(
      this.hub.doc.getState(),
      undefined,
      onlyNodeId,
      this.hub.doc.getActiveFilePath()
    );
  }

  private async refreshSmartObjectsInState(
    state: DocumentState,
    onlySourceId?: string,
    onlyNodeId?: string,
    parentFilePath: string | null = null
  ): Promise<void> {
    if (!state.smartSources) return;
    const overrides = evaluateTimelineOverrides(state.timeline);
    const parentFrame = state.timeline.currentFrame;
    const parentFps = state.timeline.fps || 12;

    const layers: Array<LayerNode & { smart: SmartObjectInstance }> = [];
    const walk = (nodes: DocumentNode[]) => {
      for (const n of nodes) {
        if (n.kind === "folder") walk(n.children);
        else if (isSmartObjectLayer(n)) {
          if (onlyNodeId && n.id !== onlyNodeId) continue;
          if (onlySourceId && n.smart.sourceId !== onlySourceId) continue;
          layers.push(n);
        }
      }
    };
    walk(state.nodes);

    for (const layer of layers) {
      const source = state.smartSources[layer.smart.sourceId];
      if (!source) continue;
      const track = state.timeline.tracks.find((t) => t.nodeId === layer.id);
      const cel =
        track?.cels.find(
          (c) => parentFrame >= c.startFrame && parentFrame < c.startFrame + c.duration
        ) ??
        track?.cels[0] ??
        null;

      const srcFrameIdx = resolveSmartObjectSourceFrame(
        source,
        layer.smart,
        cel,
        parentFrame,
        parentFps
      );
      const frame = await this.ensureSourceFrame(
        state,
        source,
        srcFrameIdx,
        parentFilePath
      );
      if (!frame) continue;

      const ov = overrides.get(layer.id);
      const rendered = this.renderCache.render(
        frame,
        this.frameCache,
        source,
        layer.smart,
        srcFrameIdx,
        state.width,
        state.height,
        ov?.transformOverride
      );

      layer.pixels = new Uint32Array(rendered.pixels);
      layer.overscan = rendered.overscan
        ? {
            offsetX: rendered.overscan.offsetX,
            offsetY: rendered.overscan.offsetY,
            width: rendered.overscan.width,
            height: rendered.overscan.height,
            pixels: new Uint32Array(rendered.overscan.pixels),
          }
        : undefined;

      if (state === this.hub.doc.getState()) {
        this.hub.events.emit("layer:updated", { nodeId: layer.id });
      }
    }
  }

  private startLinkedFileWatcher(): void {
    if (!isTauriRuntime()) return;
    this.watchTimer = window.setInterval(() => {
      void this.pollLinkedFiles();
    }, WATCH_INTERVAL_MS);
  }

  private async pollLinkedFiles(): Promise<void> {
    if (this.watchInFlight || !isTauriRuntime()) return;
    this.watchInFlight = true;
    try {
      const openTabs = this.hub.doc.getAllOpenTabs();
      const pathsToCheck = new Map<string, Array<{ tabPath: string | null; state: DocumentState; source: SmartObjectSource }>>();

      for (const tab of openTabs) {
        if (!tab.state.smartSources) continue;
        for (const src of Object.values(tab.state.smartSources)) {
          if (src.kind !== "linked") continue;
          const resolved = this.resolveLinkedPath(src, tab.filePath);
          if (!resolved) continue;
          let list = pathsToCheck.get(resolved);
          if (!list) {
            list = [];
            pathsToCheck.set(resolved, list);
          }
          list.push({ tabPath: tab.filePath, state: tab.state, source: src });
        }
      }

      for (const [path, refs] of pathsToCheck.entries()) {
        const stat = await statFile(path);
        if (!stat) {
          for (const r of refs) {
            if (r.source.status !== "missing") {
              r.source.status = "missing";
              this.hub.events.emit("smart-object:changed", { sourceId: r.source.id });
            }
          }
          continue;
        }

        const changed = refs.some(
          (r) =>
            r.source.status === "missing" ||
            r.source.lastModifiedMs !== stat.modifiedMs ||
            r.source.fileSize !== stat.size
        );
        if (changed) {
          this.scheduleReloadLinkedPath(path);
        }
      }
    } finally {
      this.watchInFlight = false;
    }
  }

  private scheduleReloadLinkedPath(path: string): void {
    const prev = this.pendingReloadTimers.get(path);
    if (prev !== undefined) window.clearTimeout(prev);
    const timer = window.setTimeout(() => {
      this.pendingReloadTimers.delete(path);
      void this.refreshLinkedPathAcrossAllTabs(path);
    }, WATCH_DEBOUNCE_MS);
    this.pendingReloadTimers.set(path, timer);
  }

  private async refreshLinkedPathAcrossAllTabs(path: string): Promise<void> {
    const openTabs = this.hub.doc.getAllOpenTabs();
    const stat = await statFile(path);

    for (const tab of openTabs) {
      if (!tab.state.smartSources) continue;
      for (const src of Object.values(tab.state.smartSources)) {
        if (src.kind !== "linked") continue;
        const resolved = this.resolveLinkedPath(src, tab.filePath);
        if (resolved !== path) continue;

        if (!stat) {
          src.status = "missing";
          continue;
        }
        try {
          const reloaded = await this.loadSourceFromDisk(
            path,
            src.format,
            "linked",
            tab.filePath
          );
          src.naturalWidth = reloaded.source.naturalWidth;
          src.naturalHeight = reloaded.source.naturalHeight;
          src.frameCount = reloaded.source.frameCount;
          src.fps = reloaded.source.fps;
          src.playRanges = reloaded.source.playRanges;
          src.lastModifiedMs = stat.modifiedMs;
          src.fileSize = stat.size;
          src.updatedAt = Date.now();
          src.status = "ok";
          src.errorMessage = undefined;
          this.frameCache.invalidateSource(src.id);
          this.renderCache.invalidateSource(src.id);
          this.decodedDocs.delete(src.id);
          await this.refreshSmartObjectsInState(tab.state, src.id, undefined, tab.filePath);
          this.hub.events.emit("smart-object:changed", { sourceId: src.id });
        } catch (err) {
          src.status = "error";
          src.errorMessage = err instanceof Error ? err.message : String(err);
          this.hub.events.emit("smart-object:changed", { sourceId: src.id });
        }
      }
    }
  }
}
