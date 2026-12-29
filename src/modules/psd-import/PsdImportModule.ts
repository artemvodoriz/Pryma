import { invoke } from "@tauri-apps/api/core";
import { open as openDialog } from "@tauri-apps/plugin-dialog";
import {
  attachBlockingModalGuards,
  attachFloatingWindowDrag,
  attachLabelScrub,
  compositeNodeTree,
  createSegmentedToggle,
  createSelectDropdown,
  createToggleSwitch,
  evaluateTimelineOverrides,
  extractFileNameBase,
  hasBlockingModalOpen,
  resolveUiColor,
  setIcon,
  type PrymaHub,
  type PrymaModule,
  type SegmentedToggleHandle,
  type SelectDropdownHandle,
  type ToggleSwitchHandle,
} from "../../core";
import { createPsdImportIntoCurrentCommand } from "./psdImportCommands";
import { parsePsdBuffer } from "./psdParser";
import {
  convertPsdToPryma,
  convertPsdToPrymaWithSmartObjects,
  type PsdConversionResult,
} from "./psdToPryma";
import type {
  ParsedPsdDocument,
  ParsedPsdNode,
  PsdAdjustmentMode,
  PsdBlendFallbackMode,
  PsdImportDestination,
  PsdLayerMaskMode,
  SplitAnimationGroup,
} from "./psdTypes";
import { detectSplitAnimations } from "./splitAnimDetector";

const LARGE_PSD_THRESHOLD = 200;

/**
 * Isolated module (`mod-psd-import`) providing an interactive Photoshop
 * `.psd` / `.psb` importer with selective tree import, live animation preview,
 * split-animation folding, and structured compatibility reporting.
 */
export class PsdImportModule implements PrymaModule {
  readonly id = "mod-psd-import";
  readonly meta = {
    name: "PSD Import",
    description:
      "Import Photoshop .psd/.psb documents with selective layer tree, Video Timeline keyframes, masks, styles, and split-animation folding.",
    builtin: true,
    locked: false,
    defaultEnabled: true,
  };

  private hub!: PrymaHub;
  private unsubscribers: Array<() => void> = [];

  private overlayEl: HTMLElement | null = null;
  private removeGuards: (() => void) | null = null;
  private removeDrag: (() => void) | null = null;

  private currentDoc: ParsedPsdDocument | null = null;
  private splitGroups: SplitAnimationGroup[] = [];
  private expandedFolderIds = new Set<string>();
  private selectedNodeIds = new Set<string>();
  private disabledSplitGroupIds = new Set<string>();

  private destination: PsdImportDestination = "new";
  private maskMode: PsdLayerMaskMode = "reveal-mask";
  private blendFallback: PsdBlendFallbackMode = "approximate";
  private unclippedAdjustmentMode: PsdAdjustmentMode = "wrap";
  private foldSplitAnimations = true;
  private importWorkRange = true;
  private importVectorShapes = true;
  private importSmartObjects = true;
  private mergeIdenticalFrames = true;
  private detectClones = true;
  private targetFps = 12;
  private isCommitting = false;

  private previewConversion: PsdConversionResult | null = null;
  private previewFrame = 0;
  private previewTimer: number | null = null;
  private playTimer: number | null = null;
  private isPlaying = false;

  // UI refs
  private fileLabelEl!: HTMLElement;
  private treeContainerEl!: HTMLElement;
  private previewCanvasEl!: HTMLCanvasElement;
  private previewEmptyEl!: HTMLElement;
  private previewMetaEl!: HTMLElement;
  private playBtnEl!: HTMLButtonElement;
  private scrubberEl!: HTMLInputElement;
  private frameLabelEl!: HTMLElement;
  private fpsInputEl!: HTMLInputElement;
  private statsEl!: HTMLElement;
  private issuesEl!: HTMLElement;
  private splitListEl!: HTMLElement;
  private importBtnEl!: HTMLButtonElement;
  private destToggle!: SegmentedToggleHandle<PsdImportDestination>;
  private maskSelect!: SelectDropdownHandle<PsdLayerMaskMode>;
  private blendSelect!: SelectDropdownHandle<PsdBlendFallbackMode>;
  private adjustSelect!: SelectDropdownHandle<PsdAdjustmentMode>;
  private foldToggle!: ToggleSwitchHandle;
  private workRangeToggle!: ToggleSwitchHandle;
  private vectorShapesToggle!: ToggleSwitchHandle;
  private smartObjectsToggle!: ToggleSwitchHandle;
  private mergeIdenticalToggle!: ToggleSwitchHandle;
  private detectClonesToggle!: ToggleSwitchHandle;
  private workRangeRowEl!: HTMLElement;
  private splitHintEl!: HTMLElement;
  private largeHintEl!: HTMLElement;

  init(hub: PrymaHub): void {
    this.hub = hub;
    this.unsubscribers.push(
      hub.events.on("psd-import:open-request", (payload) => {
        if (payload?.path) {
          this.openModal();
          void this.loadPsdFromPath(payload.path);
        } else {
          void this.pickAndOpenPsd();
        }
      }),
      hub.events.on("psd-import:open-path-request", ({ path }) => {
        void this.openPsdSmartFromPath(path);
      })
    );
  }

  dispose(): void {
    for (const unsub of this.unsubscribers) unsub();
    this.unsubscribers = [];
    this.closeModal();
  }

  private async pickAndOpenPsd(): Promise<void> {
    if (this.overlayEl || hasBlockingModalOpen()) return;

    const selected = await openDialog({
      multiple: false,
      title: "Import Photoshop Document",
      filters: [{ name: "Photoshop Document", extensions: ["psd", "psb"] }],
    });
    if (!selected || typeof selected !== "string") return;
    this.openModal();
    await this.loadPsdFromPath(selected);
  }

  private async yieldForPaint(): Promise<void> {
    await new Promise<void>((resolve) => {
      requestAnimationFrame(() => resolve());
    });
  }

  private async readPsdBytesFromPath(filePath: string): Promise<Uint8Array> {
    const res = await invoke<ArrayBuffer | Uint8Array | number[]>("read_pryma_file", {
      path: filePath,
    });
    return res instanceof Uint8Array
      ? res
      : res instanceof ArrayBuffer
        ? new Uint8Array(res)
        : new Uint8Array(res);
  }

  private async openPsdSmartFromPath(filePath: string): Promise<void> {
    if (this.overlayEl || hasBlockingModalOpen()) return;
    try {
      const bytes = await this.readPsdBytesFromPath(filePath);
      const name = filePath.split(/[\\/]/).pop() || "document.psd";
      const doc = parsePsdBuffer(bytes, name, filePath);
      const hasWarnings = doc.issues.some(
        (it) => it.severity === "warning" || it.severity === "error"
      );
      const hasAnimation =
        Boolean(doc.timelineInfo?.hasMotion) ||
        doc.stats.animatedLayers > 0 ||
        doc.stats.keyframes > 0;
      const canOpenDirectly =
        !hasAnimation &&
        !hasWarnings &&
        doc.stats.videos === 0 &&
        doc.stats.smartObjects === 0 &&
        doc.totalLayers > 0 &&
        doc.totalLayers <= LARGE_PSD_THRESHOLD;

      if (canOpenDirectly) {
        const selectedIds = new Set<string>();
        const collect = (nodes: ParsedPsdNode[]) => {
          for (const n of nodes) {
            if (!n.isVideo) selectedIds.add(n.id);
            if (n.children) collect(n.children);
          }
        };
        collect(doc.children);
        const result = convertPsdToPryma(
          doc,
          {
            destination: "new",
            maskMode: "reveal-mask",
            blendFallback: "approximate",
            unclippedAdjustmentMode: "wrap",
            foldSplitAnimations: false,
            disabledSplitGroupIds: new Set(),
            importWorkRange: false,
            importVectorShapes: true,
            importSmartObjects: false,
            mergeIdenticalFrames: false,
            detectClones: false,
            fps: 12,
            selectedNodeIds: selectedIds,
          },
          []
        );
        if (result.nodes.length > 0) {
          this.openConvertedAsNewDocument(extractFileNameBase(doc.fileName), result);
          return;
        }
      }

      this.openModal();
      this.applyParsedDocument(doc);
    } catch (err) {
      if (!this.overlayEl) this.openModal();
      const msg = err instanceof Error ? err.message : String(err);
      this.showError(`Failed to read PSD: ${msg}`);
    }
  }

  private openConvertedAsNewDocument(baseName: string, result: PsdConversionResult): void {
    this.hub.doc.createDocument(result.width, result.height, baseName);
    const starterNodes = [...this.hub.doc.getState().nodes];
    for (const n of starterNodes) {
      this.hub.doc.removeNode(n.id);
    }
    for (const src of Object.values(result.smartSources)) {
      this.hub.doc.setSmartSource(src);
    }
    for (let i = 0; i < result.nodes.length; i++) {
      this.hub.doc.insertNode(result.nodes[i], null, i);
    }
    this.hub.doc.setTimelineData(result.timeline, true);
    if (result.firstLayerId) {
      this.hub.doc.setSelectedNodeIds([result.firstLayerId]);
      this.hub.doc.setActiveNode(result.firstLayerId);
    }
    this.hub.doc.markActiveDirty();
    this.hub.events.emit("viewport:fit", {});
  }

  private async loadPsdFromPath(filePath: string): Promise<void> {
    try {
      this.setLoadingState(`Loading ${extractFileNameBase(filePath)}...`);
      await this.yieldForPaint();
      const bytes = await this.readPsdBytesFromPath(filePath);
      const name = filePath.split(/[\\/]/).pop() || "document.psd";
      this.setLoadingState(`Parsing ${extractFileNameBase(filePath)}...`);
      await this.yieldForPaint();
      this.loadPsdBytes(bytes, name, filePath);
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      this.showError(`Failed to read PSD: ${msg}`);
    }
  }

  private setLoadingState(text: string): void {
    if (!this.fileLabelEl) return;
    this.fileLabelEl.textContent = text;
    this.treeContainerEl.innerHTML = "";
    const msg = document.createElement("div");
    msg.className = "pryma-psd-empty";
    msg.textContent = text;
    this.treeContainerEl.appendChild(msg);
    this.importBtnEl.disabled = true;
  }

  private showError(message: string): void {
    if (!this.treeContainerEl) return;
    this.currentDoc = null;
    this.previewConversion = null;
    this.treeContainerEl.innerHTML = "";
    const err = document.createElement("div");
    err.className = "pryma-psd-error";
    err.textContent = message;
    this.treeContainerEl.appendChild(err);
    this.previewEmptyEl.textContent = message;
    this.previewEmptyEl.style.display = "flex";
    this.previewCanvasEl.style.display = "none";
    this.importBtnEl.disabled = true;
  }

  private loadPsdBytes(bytes: Uint8Array, fileName: string, filePath: string | null): void {
    try {
      const doc = parsePsdBuffer(bytes, fileName, filePath);
      this.applyParsedDocument(doc);
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      this.showError(msg);
    }
  }

  private applyParsedDocument(doc: ParsedPsdDocument): void {
    try {
      this.currentDoc = doc;
      this.splitGroups = detectSplitAnimations(doc);
      this.disabledSplitGroupIds.clear();
      this.expandedFolderIds.clear();
      this.selectedNodeIds.clear();

      // Default FPS from PSD timeline info (rounded to integer)
      this.targetFps = doc.timelineInfo
        ? Math.max(1, Math.min(60, Math.round(doc.timelineInfo.frameRate)))
        : Math.max(1, this.hub.doc.getState().timeline.fps || 12);
      this.fpsInputEl.value = String(this.targetFps);

      // Show work range toggle only when PSD defines a valid subrange
      const hasWorkRange = Boolean(
        doc.timelineInfo &&
          doc.timelineInfo.workInFrame !== null &&
          doc.timelineInfo.workOutFrame !== null &&
          doc.timelineInfo.workOutFrame - doc.timelineInfo.workInFrame >= 2
      );
      this.workRangeRowEl.style.display = hasWorkRange ? "block" : "none";
      this.importWorkRange = hasWorkRange;
      this.workRangeToggle.setChecked(hasWorkRange);

      // Selection heuristic: select everything for normal PSDs; for giant PSDs
      // pre-select the first visible non-video top-level folder so preview stays instant.
      if (doc.totalLayers <= LARGE_PSD_THRESHOLD) {
        this.largeHintEl.style.display = "none";
        this.selectAllNodes(doc.children);
        for (const ch of doc.children) {
          if (ch.kind === "folder") this.expandedFolderIds.add(ch.id);
        }
      } else {
        this.largeHintEl.style.display = "block";
        this.largeHintEl.textContent = `Large PSD (${doc.totalLayers} layers). Select a folder or layer to preview and import quickly.`;
        const firstUseful = [...doc.children]
          .reverse()
          .find((ch) => !ch.isVideo && !ch.isAdjustment && ch.visible && ch.kind === "folder");
        if (firstUseful) {
          this.expandedFolderIds.add(firstUseful.id);
          this.setSubtreeSelected(firstUseful, true);
        } else if (doc.children.length > 0) {
          this.setSubtreeSelected(doc.children[doc.children.length - 1], true);
        }
      }

      this.fileLabelEl.textContent = `${doc.fileName} — ${doc.width}×${doc.height} px · ${doc.depth}-bit ${doc.colorModeLabel}`;
      this.renderSplitGroups();
      this.renderIssues();
      this.renderTree();
      this.schedulePreviewRebuild(true);
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      this.showError(msg);
    }
  }

  private selectAllNodes(nodes: ParsedPsdNode[]): void {
    for (const n of nodes) {
      if (!n.isVideo) this.selectedNodeIds.add(n.id);
      if (n.children) this.selectAllNodes(n.children);
    }
  }

  private setSubtreeSelected(node: ParsedPsdNode, selected: boolean): void {
    if (selected) {
      if (!node.isVideo) this.selectedNodeIds.add(node.id);
    } else {
      this.selectedNodeIds.delete(node.id);
    }
    if (node.children) {
      for (const ch of node.children) this.setSubtreeSelected(ch, selected);
    }
  }

  private getSubtreeSelectionState(node: ParsedPsdNode): "all" | "some" | "none" {
    if (node.kind === "layer") {
      return this.selectedNodeIds.has(node.id) ? "all" : "none";
    }
    const kids = node.children ?? [];
    if (kids.length === 0) {
      return this.selectedNodeIds.has(node.id) ? "all" : "none";
    }
    let any = false;
    let all = true;
    for (const k of kids) {
      if (k.isVideo) continue;
      const st = this.getSubtreeSelectionState(k);
      if (st === "all") any = true;
      else if (st === "some") {
        any = true;
        all = false;
      } else {
        all = false;
      }
    }
    if (!any) return "none";
    return all ? "all" : "some";
  }

  private openModal(): void {
    if (this.overlayEl || hasBlockingModalOpen()) return;

    const overlay = document.createElement("div");
    overlay.className = "pryma-modal-overlay is-blocking";

    const modal = document.createElement("div");
    modal.className = "pryma-modal pryma-psd-modal";

    const titleEl = document.createElement("div");
    titleEl.className = "pryma-modal-title";
    titleEl.textContent = "Import PSD";

    const subHeader = document.createElement("div");
    subHeader.className = "pryma-psd-subheader";
    this.fileLabelEl = document.createElement("span");
    this.fileLabelEl.className = "pryma-psd-file-label";
    this.fileLabelEl.textContent = "No file loaded";

    const changeFileBtn = document.createElement("button");
    changeFileBtn.type = "button";
    changeFileBtn.className = "pryma-btn-compact";
    changeFileBtn.textContent = "Choose File…";
    changeFileBtn.addEventListener("click", () => {
      void this.pickReplacementFile();
    });
    subHeader.append(this.fileLabelEl, changeFileBtn);

    const body = document.createElement("div");
    body.className = "pryma-psd-body";

    // Left column: selective layer tree
    const treeCol = document.createElement("div");
    treeCol.className = "pryma-psd-tree-col";

    const treeToolbar = document.createElement("div");
    treeToolbar.className = "pryma-psd-tree-toolbar";
    const treeHeading = document.createElement("span");
    treeHeading.className = "pryma-psd-col-title";
    treeHeading.textContent = "Layers";

    const treeActions = document.createElement("div");
    treeActions.className = "pryma-psd-tree-actions";
    const allBtn = document.createElement("button");
    allBtn.type = "button";
    allBtn.className = "pryma-btn-compact";
    allBtn.textContent = "All";
    allBtn.addEventListener("click", () => {
      if (!this.currentDoc) return;
      this.selectAllNodes(this.currentDoc.children);
      this.renderTree();
      this.schedulePreviewRebuild(false);
    });
    const noneBtn = document.createElement("button");
    noneBtn.type = "button";
    noneBtn.className = "pryma-btn-compact";
    noneBtn.textContent = "None";
    noneBtn.addEventListener("click", () => {
      this.selectedNodeIds.clear();
      this.renderTree();
      this.schedulePreviewRebuild(false);
    });
    treeActions.append(allBtn, noneBtn);
    treeToolbar.append(treeHeading, treeActions);

    this.largeHintEl = document.createElement("div");
    this.largeHintEl.className = "pryma-psd-large-hint";
    this.largeHintEl.style.display = "none";

    this.treeContainerEl = document.createElement("div");
    this.treeContainerEl.className = "pryma-psd-tree";
    treeCol.append(treeToolbar, this.largeHintEl, this.treeContainerEl);

    // Center column: live preview canvas + animation player
    const previewCol = document.createElement("div");
    previewCol.className = "pryma-psd-preview-col";

    const stage = document.createElement("div");
    stage.className = "pryma-import-stage pryma-psd-stage";
    this.previewCanvasEl = document.createElement("canvas");
    this.previewCanvasEl.className = "pryma-psd-preview-canvas";
    this.previewEmptyEl = document.createElement("div");
    this.previewEmptyEl.className = "pryma-psd-empty";
    this.previewEmptyEl.textContent = "Select layers to preview";
    stage.append(this.previewCanvasEl, this.previewEmptyEl);

    const playerBar = document.createElement("div");
    playerBar.className = "pryma-psd-player";

    const prevBtn = document.createElement("button");
    prevBtn.type = "button";
    prevBtn.className = "pryma-btn-compact pryma-psd-icon-btn";
    prevBtn.title = "Previous Frame";
    setIcon(prevBtn, "chevronLeft", { size: 13, strokeWidth: 2 });
    prevBtn.addEventListener("click", () => this.stepPreviewFrame(-1));

    this.playBtnEl = document.createElement("button");
    this.playBtnEl.type = "button";
    this.playBtnEl.className = "pryma-btn-compact pryma-psd-icon-btn";
    this.playBtnEl.title = "Play / Stop Preview";
    setIcon(this.playBtnEl, "play", { size: 13, strokeWidth: 2 });
    this.playBtnEl.addEventListener("click", () => this.togglePlayback());

    const nextBtn = document.createElement("button");
    nextBtn.type = "button";
    nextBtn.className = "pryma-btn-compact pryma-psd-icon-btn";
    nextBtn.title = "Next Frame";
    setIcon(nextBtn, "chevronRight", { size: 13, strokeWidth: 2 });
    nextBtn.addEventListener("click", () => this.stepPreviewFrame(1));

    this.scrubberEl = document.createElement("input");
    this.scrubberEl.type = "range";
    this.scrubberEl.className = "pryma-psd-scrubber";
    this.scrubberEl.min = "0";
    this.scrubberEl.max = "0";
    this.scrubberEl.value = "0";
    this.scrubberEl.addEventListener("input", () => {
      this.previewFrame = Number(this.scrubberEl.value) || 0;
      this.renderPreviewFrame();
    });

    this.frameLabelEl = document.createElement("span");
    this.frameLabelEl.className = "pryma-psd-frame-label";
    this.frameLabelEl.textContent = "1 / 1";

    playerBar.append(prevBtn, this.playBtnEl, nextBtn, this.scrubberEl, this.frameLabelEl);

    this.previewMetaEl = document.createElement("div");
    this.previewMetaEl.className = "pryma-psd-meta";
    previewCol.append(stage, playerBar, this.previewMetaEl);

    // Right column: options + split groups + warnings
    const optsCol = document.createElement("div");
    optsCol.className = "pryma-psd-opts-col";

    const destBlock = document.createElement("div");
    destBlock.className = "pryma-modal-field is-stacked";
    const destLabel = document.createElement("span");
    destLabel.textContent = "Destination";
    const destRow = document.createElement("div");
    destRow.className = "pryma-modal-field";
    const destName = document.createElement("span");
    destName.textContent = "Import To";
    const hasOpenCanvas = this.hasOpenCanvas();
    if (!hasOpenCanvas) this.destination = "new";
    this.destToggle = createSegmentedToggle<PsdImportDestination>({
      value: this.destination,
      options: [
        { value: "new", label: "New Doc" },
        { value: "current", label: "Current", title: "Insert into the active document as one Undo step" },
      ],
      onChange: (v) => {
        if (v === "current" && !this.hasOpenCanvas()) {
          this.destToggle.setValue("new");
          return;
        }
        this.destination = v;
      },
    });
    if (!hasOpenCanvas) this.destToggle.setDisabled(true);
    destRow.append(destName, this.destToggle.element);
    destBlock.append(destLabel, destRow);

    const mapBlock = document.createElement("div");
    mapBlock.className = "pryma-modal-field is-stacked";
    const mapTitle = document.createElement("span");
    mapTitle.textContent = "Conversion";

    const maskRow = document.createElement("div");
    maskRow.className = "pryma-modal-field";
    const maskLabel = document.createElement("span");
    maskLabel.textContent = "Layer Masks";
    this.maskSelect = createSelectDropdown<PsdLayerMaskMode>({
      value: this.maskMode,
      items: [
        { value: "reveal-mask", label: "Reveal Mask" },
        { value: "bake", label: "Bake to Alpha" },
        { value: "skip", label: "Skip" },
      ],
      className: "pryma-layers-select pryma-psd-select",
      onChange: (v) => {
        this.maskMode = v;
        this.schedulePreviewRebuild(false);
      },
    });
    maskRow.append(maskLabel, this.maskSelect.element);

    const blendRow = document.createElement("div");
    blendRow.className = "pryma-modal-field";
    const blendLabel = document.createElement("span");
    blendLabel.textContent = "Blend Fallback";
    this.blendSelect = createSelectDropdown<PsdBlendFallbackMode>({
      value: this.blendFallback,
      items: [
        { value: "approximate", label: "Approximate" },
        { value: "normal", label: "Normal" },
      ],
      className: "pryma-layers-select pryma-psd-select",
      onChange: (v) => {
        this.blendFallback = v;
        this.schedulePreviewRebuild(false);
      },
    });
    blendRow.append(blendLabel, this.blendSelect.element);

    const adjustRow = document.createElement("div");
    adjustRow.className = "pryma-modal-field";
    const adjustLabel = document.createElement("span");
    adjustLabel.textContent = "Adjustments";
    this.adjustSelect = createSelectDropdown<PsdAdjustmentMode>({
      value: this.unclippedAdjustmentMode,
      items: [
        { value: "wrap", label: "Wrap Lower" },
        { value: "skip", label: "Skip Unclipped" },
      ],
      className: "pryma-layers-select pryma-psd-select",
      onChange: (v) => {
        this.unclippedAdjustmentMode = v;
        this.schedulePreviewRebuild(false);
      },
    });
    adjustRow.append(adjustLabel, this.adjustSelect.element);

    const fpsRow = document.createElement("div");
    fpsRow.className = "pryma-modal-field";
    const fpsLabel = document.createElement("span");
    fpsLabel.textContent = "FPS";
    this.fpsInputEl = document.createElement("input");
    this.fpsInputEl.type = "number";
    this.fpsInputEl.className = "pryma-modal-input pryma-psd-num-input";
    this.fpsInputEl.min = "1";
    this.fpsInputEl.max = "60";
    this.fpsInputEl.value = String(this.targetFps);
    this.fpsInputEl.addEventListener("change", () => {
      this.targetFps = Math.max(1, Math.min(60, Math.round(Number(this.fpsInputEl.value) || 12)));
      this.fpsInputEl.value = String(this.targetFps);
      if (this.isPlaying) {
        this.stopPlayback();
        this.startPlayback();
      }
      this.schedulePreviewRebuild(false);
    });
    attachLabelScrub(fpsLabel, this.fpsInputEl, { pixelsPerStep: 8 });
    fpsRow.append(fpsLabel, this.fpsInputEl);

    this.workRangeRowEl = document.createElement("div");
    this.workRangeRowEl.style.display = "none";
    this.workRangeToggle = createToggleSwitch({
      label: "Work Range",
      checked: this.importWorkRange,
      title: "Import Photoshop work area as a timeline Play Range",
      onChange: (checked) => {
        this.importWorkRange = checked;
      },
    });
    this.workRangeRowEl.appendChild(this.workRangeToggle.row);

    this.vectorShapesToggle = createToggleSwitch({
      label: "Vector Shapes",
      checked: this.importVectorShapes,
      title: "Convert Photoshop vector shape layers into native editable Shape layers",
      onChange: (checked) => {
        this.importVectorShapes = checked;
        this.schedulePreviewRebuild(false);
      },
    });

    this.smartObjectsToggle = createToggleSwitch({
      label: "Smart Objects",
      checked: this.importSmartObjects,
      title: "Extract embedded .psb/raster Smart Objects into native Smart Object sources on import",
      onChange: (checked) => {
        this.importSmartObjects = checked;
      },
    });

    mapBlock.append(
      mapTitle,
      maskRow,
      blendRow,
      adjustRow,
      fpsRow,
      this.vectorShapesToggle.row,
      this.smartObjectsToggle.row,
      this.workRangeRowEl
    );

    // Split animation folding block
    const splitBlock = document.createElement("div");
    splitBlock.className = "pryma-modal-field is-stacked";
    const splitTitle = document.createElement("span");
    splitTitle.textContent = "Timeline";
    this.foldToggle = createToggleSwitch({
      label: "Fold Split Anims",
      checked: this.foldSplitAnimations,
      title: "Detect split animated layers and fold them into a single animated folder",
      onChange: (checked) => {
        this.foldSplitAnimations = checked;
        this.renderSplitGroups();
        this.schedulePreviewRebuild(false);
      },
    });
    this.mergeIdenticalToggle = createToggleSwitch({
      label: "Merge Identical",
      checked: this.mergeIdenticalFrames,
      title: "Merge consecutive 100% identical frames into a single longer cel",
      onChange: (checked) => {
        this.mergeIdenticalFrames = checked;
        this.schedulePreviewRebuild(false);
      },
    });
    this.detectClonesToggle = createToggleSwitch({
      label: "Detect Clones",
      checked: this.detectClones,
      title: "Turn non-consecutive identical frames in the same animated folder into native Pryma clones",
      onChange: (checked) => {
        this.detectClones = checked;
        this.schedulePreviewRebuild(false);
      },
    });
    this.splitHintEl = document.createElement("div");
    this.splitHintEl.className = "pryma-psd-split-hint";
    this.splitListEl = document.createElement("div");
    this.splitListEl.className = "pryma-psd-split-list";
    splitBlock.append(
      splitTitle,
      this.foldToggle.row,
      this.mergeIdenticalToggle.row,
      this.detectClonesToggle.row,
      this.splitHintEl,
      this.splitListEl
    );

    // Summary & warnings block
    const reportBlock = document.createElement("div");
    reportBlock.className = "pryma-modal-field is-stacked pryma-psd-report-block";
    const reportTitle = document.createElement("span");
    reportTitle.textContent = "Report";
    this.statsEl = document.createElement("div");
    this.statsEl.className = "pryma-psd-stats";
    this.issuesEl = document.createElement("div");
    this.issuesEl.className = "pryma-psd-issues";
    reportBlock.append(reportTitle, this.statsEl, this.issuesEl);

    optsCol.append(destBlock, mapBlock, splitBlock, reportBlock);
    body.append(treeCol, previewCol, optsCol);

    // Footer
    const footer = document.createElement("div");
    footer.className = "pryma-modal-footer";
    const cancelBtn = document.createElement("button");
    cancelBtn.type = "button";
    cancelBtn.className = "pryma-btn-compact";
    cancelBtn.textContent = "Cancel";
    cancelBtn.addEventListener("click", () => this.closeModal());

    this.importBtnEl = document.createElement("button");
    this.importBtnEl.type = "button";
    this.importBtnEl.className = "pryma-btn-compact is-active";
    this.importBtnEl.textContent = "Import";
    this.importBtnEl.disabled = true;
    this.importBtnEl.addEventListener("click", () => {
      void this.commitImport();
    });
    footer.append(cancelBtn, this.importBtnEl);

    modal.append(titleEl, subHeader, body, footer);
    overlay.appendChild(modal);
    document.body.appendChild(overlay);
    this.overlayEl = overlay;

    this.removeDrag = attachFloatingWindowDrag(modal, titleEl);
    this.removeGuards = attachBlockingModalGuards(overlay, modal, {
      onEscape: () => this.closeModal(),
    });
  }

  private async pickReplacementFile(): Promise<void> {
    const selected = await openDialog({
      multiple: false,
      title: "Import Photoshop Document",
      filters: [{ name: "Photoshop Document", extensions: ["psd", "psb"] }],
    });
    if (!selected || typeof selected !== "string") return;
    await this.loadPsdFromPath(selected);
  }

  private closeModal(): void {
    this.stopPlayback();
    if (this.previewTimer !== null) {
      window.clearTimeout(this.previewTimer);
      this.previewTimer = null;
    }
    this.removeGuards?.();
    this.removeGuards = null;
    this.removeDrag?.();
    this.removeDrag = null;
    this.overlayEl?.remove();
    this.overlayEl = null;
    this.currentDoc = null;
    this.previewConversion = null;
    this.splitGroups = [];
    this.selectedNodeIds.clear();
    this.expandedFolderIds.clear();
    this.disabledSplitGroupIds.clear();
  }

  private hasOpenCanvas(): boolean {
    return this.hub.doc.getActiveTabId() !== null;
  }

  private renderSplitGroups(): void {
    this.splitListEl.innerHTML = "";
    if (this.splitGroups.length === 0) {
      this.splitHintEl.textContent = "No split animations detected.";
      return;
    }
    this.splitHintEl.textContent = `Detected ${this.splitGroups.length} split animation${this.splitGroups.length === 1 ? "" : "s"}`;
    for (const g of this.splitGroups) {
      const row = document.createElement("label");
      row.className = "pryma-psd-split-item";
      const cb = document.createElement("input");
      cb.type = "checkbox";
      cb.disabled = !this.foldSplitAnimations;
      cb.checked = this.foldSplitAnimations && !this.disabledSplitGroupIds.has(g.id);
      cb.addEventListener("change", () => {
        if (cb.checked) this.disabledSplitGroupIds.delete(g.id);
        else this.disabledSplitGroupIds.add(g.id);
        this.schedulePreviewRebuild(false);
      });
      const text = document.createElement("span");
      text.textContent = `${g.suggestedName} (${g.nodeIds.length})`;
      text.title = `${g.variant} · frames ${g.startFrame + 1}–${g.endFrame}`;
      row.append(cb, text);
      this.splitListEl.appendChild(row);
    }
  }

  private renderIssues(): void {
    this.issuesEl.innerHTML = "";
    const doc = this.currentDoc;
    if (!doc || doc.issues.length === 0) {
      const ok = document.createElement("div");
      ok.className = "pryma-psd-issue is-info";
      ok.textContent = "No compatibility warnings.";
      this.issuesEl.appendChild(ok);
      return;
    }
    const maxShown = 60;
    const sorted = [...doc.issues].sort((a, b) => {
      const rank = { error: 0, warning: 1, info: 2 };
      return rank[a.severity] - rank[b.severity];
    });
    for (const it of sorted.slice(0, maxShown)) {
      const row = document.createElement("div");
      row.className = `pryma-psd-issue is-${it.severity}`;
      row.textContent = it.message;
      this.issuesEl.appendChild(row);
    }
    if (sorted.length > maxShown) {
      const more = document.createElement("div");
      more.className = "pryma-psd-issue is-info";
      more.textContent = `…and ${sorted.length - maxShown} more notes.`;
      this.issuesEl.appendChild(more);
    }
  }

  private renderTree(): void {
    this.treeContainerEl.innerHTML = "";
    const doc = this.currentDoc;
    if (!doc) return;

    const frag = document.createDocumentFragment();
    const renderNode = (node: ParsedPsdNode, depth: number): void => {
      const row = document.createElement("div");
      row.className = "pryma-psd-tree-row";
      if (node.isVideo) row.classList.add("is-video");
      if (!node.visible) row.classList.add("is-hidden");
      row.style.paddingLeft = `${6 + depth * 14}px`;

      // Disclosure arrow for folders
      const arrow = document.createElement("button");
      arrow.type = "button";
      arrow.className = "pryma-psd-tree-arrow";
      if (node.kind === "folder") {
        const expanded = this.expandedFolderIds.has(node.id);
        setIcon(arrow, expanded ? "chevronDown" : "chevronRight", { size: 12, strokeWidth: 2 });
        arrow.addEventListener("click", (e) => {
          e.stopPropagation();
          if (expanded) this.expandedFolderIds.delete(node.id);
          else this.expandedFolderIds.add(node.id);
          this.renderTree();
        });
      } else {
        arrow.disabled = true;
        arrow.style.visibility = "hidden";
      }

      // Checkbox
      const cb = document.createElement("input");
      cb.type = "checkbox";
      cb.className = "pryma-psd-tree-cb";
      if (node.isVideo) {
        cb.disabled = true;
        cb.checked = false;
      } else {
        const st = this.getSubtreeSelectionState(node);
        cb.checked = st === "all";
        cb.indeterminate = st === "some";
        cb.addEventListener("change", () => {
          this.setSubtreeSelected(node, cb.checked);
          this.renderTree();
          this.schedulePreviewRebuild(false);
        });
      }

      // Color dot
      if (node.color) {
        const dot = document.createElement("span");
        dot.className = "pryma-psd-color-dot";
        dot.style.backgroundColor = resolveUiColor(node.color);
        row.append(arrow, cb, dot);
      } else {
        row.append(arrow, cb);
      }

      // Icon for folder
      if (node.kind === "folder") {
        const fIcon = document.createElement("span");
        fIcon.className = "pryma-psd-node-icon";
        setIcon(fIcon, this.expandedFolderIds.has(node.id) ? "folderOpen" : "folder", {
          size: 13,
          strokeWidth: 1.75,
        });
        row.appendChild(fIcon);
      }

      const label = document.createElement("span");
      label.className = "pryma-psd-node-name";
      label.textContent = node.name;
      label.title = node.name;
      row.appendChild(label);

      // Compact badges
      const badges = document.createElement("span");
      badges.className = "pryma-psd-badges";
      const addBadge = (text: string, cls: string, title?: string) => {
        const b = document.createElement("span");
        b.className = `pryma-psd-badge ${cls}`;
        b.textContent = text;
        if (title) b.title = title;
        badges.appendChild(b);
      };
      if (node.isVideo) addBadge("Video", "is-warn", "Video layers are skipped on import");
      if (node.hasAnimation) addBadge("Anim", "is-anim", "Contains timeline animation");
      if (node.isSmartObject) addBadge("Smart", "is-smart", "Smart Object");
      if (node.isShape) addBadge("Shape", "is-shape", "Vector shape layer");
      if (node.hasPixelMask) addBadge("Mask", "is-mask", "Pixel layer mask");
      if (node.isClipped) addBadge("Clip", "is-clip", "Clipping mask");
      if (node.styles.some((s) => s.enabled)) addBadge("FX", "is-fx", "Active layer styles");
      if (node.hasWarning && !node.isVideo) addBadge("!", "is-warn", "Has compatibility warnings");
      if (badges.childNodes.length > 0) row.appendChild(badges);

      row.addEventListener("dblclick", () => {
        if (node.kind === "folder") {
          if (this.expandedFolderIds.has(node.id)) this.expandedFolderIds.delete(node.id);
          else this.expandedFolderIds.add(node.id);
          this.renderTree();
        }
      });

      frag.appendChild(row);

      if (node.kind === "folder" && node.children && this.expandedFolderIds.has(node.id)) {
        // Display top layers first (matching Layers panel / Photoshop order)
        for (let i = node.children.length - 1; i >= 0; i--) {
          renderNode(node.children[i], depth + 1);
        }
      }
    };

    for (let i = doc.children.length - 1; i >= 0; i--) {
      renderNode(doc.children[i], 0);
    }
    this.treeContainerEl.appendChild(frag);
  }

  private schedulePreviewRebuild(resetFrame: boolean): void {
    if (this.previewTimer !== null) window.clearTimeout(this.previewTimer);
    this.previewTimer = window.setTimeout(() => {
      this.previewTimer = null;
      this.rebuildPreview(resetFrame);
    }, 50);
  }

  private rebuildPreview(resetFrame: boolean): void {
    const doc = this.currentDoc;
    if (!doc) return;
    if (this.selectedNodeIds.size === 0) {
      this.previewConversion = null;
      this.previewCanvasEl.style.display = "none";
      this.previewEmptyEl.textContent = "Select at least one layer or folder";
      this.previewEmptyEl.style.display = "flex";
      this.previewMetaEl.textContent = "";
      this.statsEl.textContent = "Nothing selected.";
      this.importBtnEl.disabled = true;
      this.stopPlayback();
      return;
    }

    const result = convertPsdToPryma(
      doc,
      {
        destination: this.destination,
        maskMode: this.maskMode,
        blendFallback: this.blendFallback,
        unclippedAdjustmentMode: this.unclippedAdjustmentMode,
        foldSplitAnimations: this.foldSplitAnimations,
        disabledSplitGroupIds: this.disabledSplitGroupIds,
        importWorkRange: this.importWorkRange,
        importVectorShapes: this.importVectorShapes,
        importSmartObjects: false,
        mergeIdenticalFrames: this.mergeIdenticalFrames,
        detectClones: this.detectClones,
        fps: this.targetFps,
        selectedNodeIds: this.selectedNodeIds,
      },
      this.splitGroups
    );
    this.previewConversion = result;
    this.importBtnEl.disabled = result.nodes.length === 0;

    // Configure preview timeline bounds
    const maxF = Math.max(0, result.timeline.totalFrames - 1);
    this.scrubberEl.max = String(maxF);
    if (resetFrame || this.previewFrame > maxF) {
      this.previewFrame = result.timeline.currentFrame;
    }
    this.scrubberEl.value = String(this.previewFrame);

    this.previewCanvasEl.width = result.width;
    this.previewCanvasEl.height = result.height;
    this.previewCanvasEl.style.display = "block";
    this.previewEmptyEl.style.display = "none";

    const st = result.stats;
    this.statsEl.textContent = [
      `${st.importedLayers} layers`,
      `${st.importedFolders} folders`,
      st.animatedTracks ? `${st.animatedTracks} tracks` : null,
      st.importedFx ? `${st.importedFx} FX` : null,
      st.convertedMasks ? `${st.convertedMasks} masks` : null,
      st.bakedMasks ? `${st.bakedMasks} baked` : null,
      st.convertedShapes ? `${st.convertedShapes} shapes` : null,
      st.foldedGroups ? `${st.foldedGroups} folded` : null,
      st.mergedCels ? `${st.mergedCels} merged` : null,
      st.cloneCels ? `${st.cloneCels} clones` : null,
      st.skippedVideos ? `${st.skippedVideos} skipped video` : null,
    ]
      .filter(Boolean)
      .join(" · ");

    this.previewMetaEl.textContent = `${result.width}×${result.height} px · ${result.timeline.fps} FPS · ${result.timeline.totalFrames} frames`;
    this.renderPreviewFrame();
  }

  private renderPreviewFrame(): void {
    const conv = this.previewConversion;
    if (!conv) return;
    const total = Math.max(1, conv.timeline.totalFrames);
    const frame = ((this.previewFrame % total) + total) % total;
    this.previewFrame = frame;
    this.scrubberEl.value = String(frame);
    this.frameLabelEl.textContent = `${frame + 1} / ${total}`;

    const tl = { ...conv.timeline, currentFrame: frame };
    const overrides = evaluateTimelineOverrides(tl);
    const out = new Uint32Array(conv.width * conv.height);
    compositeNodeTree(conv.nodes, out, conv.width, conv.height, 1, overrides);

    const ctx = this.previewCanvasEl.getContext("2d");
    if (!ctx) return;
    const imgData = new ImageData(
      new Uint8ClampedArray(out.buffer, out.byteOffset, out.byteLength),
      conv.width,
      conv.height
    );
    ctx.putImageData(imgData, 0, 0);
  }

  private stepPreviewFrame(delta: number): void {
    if (!this.previewConversion) return;
    this.stopPlayback();
    this.previewFrame += delta;
    this.renderPreviewFrame();
  }

  private togglePlayback(): void {
    if (this.isPlaying) this.stopPlayback();
    else this.startPlayback();
  }

  private startPlayback(): void {
    if (!this.previewConversion || this.previewConversion.timeline.totalFrames <= 1) return;
    this.isPlaying = true;
    setIcon(this.playBtnEl, "stop", { size: 13, strokeWidth: 2 });
    const interval = Math.max(16, Math.round(1000 / Math.max(1, this.targetFps)));
    this.playTimer = window.setInterval(() => {
      if (!this.previewConversion) return;
      this.previewFrame = (this.previewFrame + 1) % this.previewConversion.timeline.totalFrames;
      this.renderPreviewFrame();
    }, interval);
  }

  private stopPlayback(): void {
    this.isPlaying = false;
    if (this.playTimer !== null) {
      window.clearInterval(this.playTimer);
      this.playTimer = null;
    }
    if (this.playBtnEl) {
      setIcon(this.playBtnEl, "play", { size: 13, strokeWidth: 2 });
    }
  }

  private async commitImport(): Promise<void> {
    const doc = this.currentDoc;
    if (!doc || this.isCommitting) return;
    if (this.selectedNodeIds.size === 0) return;

    this.isCommitting = true;
    this.importBtnEl.disabled = true;
    const prevBtnText = this.importBtnEl.textContent;
    if (this.importSmartObjects && doc.stats.smartObjects > 0) {
      this.importBtnEl.textContent = "Importing…";
    }

    try {
      const serializeFn = this.hub.serializeDocumentFn
        ? (state: Parameters<NonNullable<typeof this.hub.serializeDocumentFn>>[0]) =>
            this.hub.serializeDocumentFn!(state, undefined)
        : undefined;

      const result = await convertPsdToPrymaWithSmartObjects(
        doc,
        {
          destination: this.destination,
          maskMode: this.maskMode,
          blendFallback: this.blendFallback,
          unclippedAdjustmentMode: this.unclippedAdjustmentMode,
          foldSplitAnimations: this.foldSplitAnimations,
          disabledSplitGroupIds: this.disabledSplitGroupIds,
          importWorkRange: this.importWorkRange,
          importVectorShapes: this.importVectorShapes,
          importSmartObjects: this.importSmartObjects,
          mergeIdenticalFrames: this.mergeIdenticalFrames,
          detectClones: this.detectClones,
          fps: this.targetFps,
          selectedNodeIds: this.selectedNodeIds,
        },
        this.splitGroups,
        serializeFn
      );
      if (result.nodes.length === 0) return;

      const baseName = extractFileNameBase(doc.fileName);

      if (this.destination === "new" || !this.hasOpenCanvas()) {
        this.openConvertedAsNewDocument(baseName, result);
      } else {
        const cmd = createPsdImportIntoCurrentCommand({
          doc: this.hub.doc,
          nodes: result.nodes,
          timeline: result.timeline,
          smartSources: result.smartSources,
          firstLayerId: result.firstLayerId,
          label: `Import PSD: ${baseName}`,
        });
        this.hub.history.execute(cmd);
        this.hub.events.emit("viewport:fit", {});
      }

      this.closeModal();
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      this.showError(`Import failed: ${msg}`);
    } finally {
      this.isCommitting = false;
      if (this.importBtnEl) {
        this.importBtnEl.textContent = prevBtnText || "Import";
        this.importBtnEl.disabled = !this.currentDoc || this.selectedNodeIds.size === 0;
      }
    }
  }
}
