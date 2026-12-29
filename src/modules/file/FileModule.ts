import { invoke } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";
import { open as openDialog } from "@tauri-apps/plugin-dialog";
import {
  attachBlockingModalGuards,
  attachFloatingWindowDrag,
  attachLabelScrub,
  computeOptimalTimelineTiming,
  decodeRasterMediaBytes,
  deleteRecovery,
  detectRasterMediaFormat,
  extractFileNameBase,
  formatHotkeyCombo,
  hasBlockingModalOpen,
  loadExternalRasterMedia,
  loadRecovery,
  MIN_TIMELINE_FRAMES,
  packRgba,
  PRYMA_BASE_FPS_PRESETS,
  setIcon,
  showConfirmDialog,
  type DecodedMedia,
  type FolderNode,
  type LayerNode,
  type MenuDropdownController,
  type PrymaHub,
  type PrymaModule,
  type TimelineCel,
  type TimelineData,
  type TimelineTrack,
} from "../../core";
import {
  deserializePrymaDocument,
  serializePrymaDocument,
} from "./prymaFormat";
import {
  getParentDir,
  openSaveFileModal,
  recordRecentSaveDir,
} from "./SaveFileModal";

type NewCanvasBg = "transparent" | "white" | "black" | "gray";

/**
 * File module: New Canvas dialog, Open / Save .pryma projects via Tauri FS
 * (with web download/upload fallback), native macOS File menu integration,
 * and Windows/Linux top menubar dropdown.
 */
export class FileModule implements PrymaModule {
  readonly id = "mod-file";

  private hub!: PrymaHub;
  private menuWrap: HTMLElement | null = null;
  private dropdownEl: HTMLElement | null = null;
  private fileBtn: HTMLButtonElement | null = null;
  private saveMenuItem: HTMLButtonElement | null = null;
  private saveAsMenuItem: HTMLButtonElement | null = null;
  private placeEmbeddedMenuItem: HTMLButtonElement | null = null;
  private placeLinkedMenuItem: HTMLButtonElement | null = null;
  private menuCtrl: MenuDropdownController | null = null;
  private lastNewCanvasPos: { left: number; top: number } | null = null;
  private modalOverlay: HTMLElement | null = null;
  private detachNewDialogGuards: (() => void) | null = null;
  private isOpeningFile = false;
  private isSavingFile = false;
  private readonly unsubscribers: Array<() => void> = [];

  init(hub: PrymaHub): void {
    this.hub = hub;
    hub.serializeDocumentFn = (state, savedHistory) =>
      serializePrymaDocument(state, savedHistory);
    hub.deserializeDocumentFn = (bytes) => deserializePrymaDocument(bytes);
    this.mountDesktopMenuBar();
    this.bindEvents();
  }

  dispose(): void {
    if (this.hub) {
      this.hub.serializeDocumentFn = undefined;
      this.hub.deserializeDocumentFn = undefined;
    }
    for (const unsub of this.unsubscribers) {
      unsub();
    }
    this.unsubscribers.length = 0;
    this.closeNewDialog();
    this.menuWrap?.remove();
  }

  private mountDesktopMenuBar(): void {
    this.menuWrap = document.createElement("div");
    this.menuWrap.className = "pryma-menubar-item";

    this.fileBtn = document.createElement("button");
    this.fileBtn.type = "button";
    this.fileBtn.className = "pryma-menubar-btn";
    this.fileBtn.textContent = "File";

    this.dropdownEl = document.createElement("div");
    this.dropdownEl.className = "pryma-menubar-dropdown";
    this.menuCtrl = this.hub.ui.registerMenuDropdown(this.fileBtn, this.dropdownEl);

    const newItem = this.createDropdownItem(
      "New Canvas...",
      "file.new",
      () => {
        this.setDropdownOpen(false);
        this.openNewDialog();
      }
    );
    const openItem = this.createDropdownItem("Open...", "file.open", () => {
      this.setDropdownOpen(false);
      void this.handleOpen();
    });

    const importItem = this.createSimpleDropdownItem("Import...", () => {
      this.setDropdownOpen(false);
      this.hub.events.emit("import:open-request", {});
    });

    const importPsdItem = this.createSimpleDropdownItem("Import PSD...", () => {
      this.setDropdownOpen(false);
      this.hub.events.emit("psd-import:open-request", {});
    });

    const placeSep = document.createElement("div");
    placeSep.className = "pryma-menubar-sep";

    this.placeEmbeddedMenuItem = this.createSimpleDropdownItem(
      "Place Embedded...",
      () => {
        this.setDropdownOpen(false);
        this.hub.events.emit("smart-object:place-request", { kind: "embedded" });
      }
    );
    this.placeLinkedMenuItem = this.createSimpleDropdownItem(
      "Place Linked...",
      () => {
        this.setDropdownOpen(false);
        this.hub.events.emit("smart-object:place-request", { kind: "linked" });
      }
    );

    const sep = document.createElement("div");
    sep.className = "pryma-menubar-sep";

    this.saveMenuItem = this.createDropdownItem("Save", "file.save", () => {
      this.setDropdownOpen(false);
      void this.handleSave(false);
    });
    this.saveAsMenuItem = this.createDropdownItem(
      "Save As...",
      "file.save-as",
      () => {
        this.setDropdownOpen(false);
        void this.handleSave(true);
      }
    );

    this.dropdownEl.append(
      newItem,
      openItem,
      importItem,
      importPsdItem,
      placeSep,
      this.placeEmbeddedMenuItem,
      this.placeLinkedMenuItem,
      sep,
      this.saveMenuItem,
      this.saveAsMenuItem
    );

    this.menuWrap.append(this.fileBtn, this.dropdownEl);
    this.hub.ui.menuBar.appendChild(this.menuWrap);
    this.syncMenuState();
  }

  private createDropdownItem(
    label: string,
    actionId: string,
    onClick: () => void
  ): HTMLButtonElement {
    const btn = document.createElement("button");
    btn.type = "button";
    btn.className = "pryma-menubar-option";

    const lblSpan = document.createElement("span");
    lblSpan.textContent = label;
    const keySpan = document.createElement("span");
    keySpan.className = "pryma-menubar-shortcut";
    const syncKey = () => {
      keySpan.textContent = formatHotkeyCombo(this.hub.hotkeys.getCombo(actionId));
    };
    syncKey();
    this.unsubscribers.push(this.hub.events.on("hotkeys:changed", syncKey));

    btn.append(lblSpan, keySpan);
    btn.addEventListener("click", onClick);
    return btn;
  }

  private createSimpleDropdownItem(
    label: string,
    onClick: () => void
  ): HTMLButtonElement {
    const btn = document.createElement("button");
    btn.type = "button";
    btn.className = "pryma-menubar-option";
    const lblSpan = document.createElement("span");
    lblSpan.textContent = label;
    btn.append(lblSpan);
    btn.addEventListener("click", onClick);
    return btn;
  }

  private setDropdownOpen(open: boolean): void {
    this.menuCtrl?.setOpen(open);
  }

  private syncMenuState(): void {
    const hasDoc = this.hub.doc.hasActiveDocument();
    if (this.saveMenuItem) this.saveMenuItem.disabled = !hasDoc;
    if (this.saveAsMenuItem) this.saveAsMenuItem.disabled = !hasDoc;
    if (this.placeEmbeddedMenuItem) this.placeEmbeddedMenuItem.disabled = !hasDoc;
    if (this.placeLinkedMenuItem) this.placeLinkedMenuItem.disabled = !hasDoc;
  }

  private bindEvents(): void {
    const onKeyDown = (e: KeyboardEvent) => {
      if (this.hub.hotkeys.matches(e, "file.new")) {
        if (e.shiftKey || !this.hub.doc.hasActiveDocument()) {
          e.preventDefault();
          this.openNewDialog();
        }
      } else if (this.hub.hotkeys.matches(e, "file.open")) {
        e.preventDefault();
        void this.handleOpen();
      } else if (this.hub.hotkeys.matches(e, "file.save")) {
        e.preventDefault();
        void this.handleSave(false);
      } else if (this.hub.hotkeys.matches(e, "file.save-as")) {
        e.preventDefault();
        void this.handleSave(true);
      }
    };

    window.addEventListener("keydown", onKeyDown);

    if (this.isTauriRuntime()) {
      void listen<string>("menu-action", (event) => {
        const action = event.payload;
        if (action === "file-new") {
          this.openNewDialog();
        } else if (action === "file-open") {
          void this.handleOpen();
        } else if (action === "file-save") {
          void this.handleSave(false);
        } else if (action === "file-save-as") {
          void this.handleSave(true);
        }
      }).then((unlisten) => {
        this.unsubscribers.push(unlisten);
      });
    }

    this.unsubscribers.push(
      () => {
        window.removeEventListener("keydown", onKeyDown);
        this.menuCtrl?.dispose();
      },
      this.hub.events.on("tabs:changed", () => this.syncMenuState()),
      this.hub.events.on("file:new-request", () => this.openNewDialog()),
      this.hub.events.on("file:open-request", () => void this.handleOpen()),
      this.hub.events.on("file:open-path-request", ({ path }) => {
        void this.openFileByPath(path);
      }),
      this.hub.events.on(
        "file:save-request",
        ({ tabId, forceSaveAs, onDone }) => {
          void this.handleSave(Boolean(forceSaveAs), tabId)
            .then((saved) => {
              onDone?.(saved);
            })
            .catch(() => {
              onDone?.(false);
            });
        }
      )
    );
  }

  private openNewDialog(): void {
    if (this.modalOverlay || hasBlockingModalOpen()) return;

    const overlay = document.createElement("div");
    overlay.className = "pryma-modal-overlay";

    const dialog = document.createElement("div");
    dialog.className = "pryma-modal";

    const title = document.createElement("div");
    title.className = "pryma-modal-title";
    title.textContent = "New Canvas";

    const nameInput = document.createElement("input");
    nameInput.type = "text";
    nameInput.className = "pryma-modal-input";
    nameInput.value = "";
    nameInput.placeholder = "Untitled";

    const widthInput = document.createElement("input");
    widthInput.type = "number";
    widthInput.className = "pryma-modal-input";
    widthInput.min = "1";
    widthInput.max = "2048";
    widthInput.value = String(this.hub.doc.getState().width);

    const heightInput = document.createElement("input");
    heightInput.type = "number";
    heightInput.className = "pryma-modal-input";
    heightInput.min = "1";
    heightInput.max = "2048";
    heightInput.value = String(this.hub.doc.getState().height);

    let linked = false;
    let aspectRatio = 1;
    const linkBtn = document.createElement("button");
    linkBtn.type = "button";
    linkBtn.className = "pryma-btn-compact pryma-modal-link-btn";
    setIcon(linkBtn, "unlink");
    linkBtn.title = "Lock aspect ratio";
    linkBtn.addEventListener("click", () => {
      linked = !linked;
      if (linked) {
        const w = Math.max(1, Number.parseInt(widthInput.value, 10) || 32);
        const h = Math.max(1, Number.parseInt(heightInput.value, 10) || 32);
        aspectRatio = w / h;
      }
      linkBtn.classList.toggle("is-active", linked);
      setIcon(linkBtn, linked ? "link" : "unlink");
    });

    widthInput.addEventListener("input", () => {
      if (!linked) return;
      const w = Number.parseInt(widthInput.value, 10);
      if (!Number.isFinite(w) || w < 1) return;
      heightInput.value = String(
        Math.max(1, Math.min(2048, Math.round(w / aspectRatio)))
      );
    });

    heightInput.addEventListener("input", () => {
      if (!linked) return;
      const h = Number.parseInt(heightInput.value, 10);
      if (!Number.isFinite(h) || h < 1) return;
      widthInput.value = String(
        Math.max(1, Math.min(2048, Math.round(h * aspectRatio)))
      );
    });

    const widthField = this.createField("Width (px)", widthInput);
    const heightField = this.createField("Height (px)", heightInput);
    const wSpan = widthField.querySelector("span");
    const hSpan = heightField.querySelector("span");
    if (wSpan) attachLabelScrub(wSpan, widthInput, { pixelsPerStep: 1 });
    if (hSpan) attachLabelScrub(hSpan, heightInput, { pixelsPerStep: 1 });

    const dimsRow = document.createElement("div");
    dimsRow.className = "pryma-modal-dims-row";
    const dimsInputs = document.createElement("div");
    dimsInputs.className = "pryma-modal-dims-inputs";
    dimsInputs.append(widthField, heightField);

    const linkCol = document.createElement("div");
    linkCol.className = "pryma-modal-link-col";
    const topArm = document.createElement("div");
    topArm.className = "pryma-modal-link-arm is-top";
    const bottomArm = document.createElement("div");
    bottomArm.className = "pryma-modal-link-arm is-bottom";
    linkCol.append(topArm, linkBtn, bottomArm);

    // Keep bracket highlight synced with link state
    linkBtn.addEventListener("click", () => {
      linkCol.classList.toggle("is-linked", linked);
    });

    dimsRow.append(dimsInputs, linkCol);

    let bgChoice: NewCanvasBg = "transparent";
    const bgWrap = document.createElement("div");
    bgWrap.className = "pryma-modal-bg-wrap";

    const bgPreview = document.createElement("div");
    bgPreview.className = "pryma-modal-bg-preview is-transparent";

    const updateBgPreview = (choice: NewCanvasBg) => {
      bgPreview.classList.toggle("is-transparent", choice === "transparent");
      bgPreview.style.backgroundColor =
        choice === "white"
          ? "#ffffff"
          : choice === "black"
            ? "#000000"
            : choice === "gray"
              ? "#808080"
              : "transparent";
    };

    const bgGrid = document.createElement("div");
    bgGrid.className = "pryma-modal-bg-grid";
    const bgBtns = new Map<NewCanvasBg, HTMLButtonElement>();
    const bgOptions: Array<{ id: NewCanvasBg; label: string }> = [
      { id: "white", label: "White" },
      { id: "black", label: "Black" },
      { id: "gray", label: "Gray" },
      { id: "transparent", label: "Transparent" },
    ];
    for (const opt of bgOptions) {
      const btn = document.createElement("button");
      btn.type = "button";
      btn.className = "pryma-btn-compact pryma-modal-bg-btn";
      btn.textContent = opt.label;
      btn.classList.toggle("is-active", opt.id === bgChoice);
      btn.addEventListener("click", () => {
        bgChoice = opt.id;
        updateBgPreview(bgChoice);
        for (const [id, b] of bgBtns) {
          b.classList.toggle("is-active", id === bgChoice);
        }
      });
      bgBtns.set(opt.id, btn);
      bgGrid.appendChild(btn);
    }
    bgWrap.append(bgPreview, bgGrid);

    const form = document.createElement("div");
    form.className = "pryma-modal-form";
    form.append(
      this.createField("Name", nameInput, true),
      this.createField("Size", dimsRow, true),
      this.createField("Background", bgWrap, true)
    );

    const footer = document.createElement("div");
    footer.className = "pryma-modal-footer";

    const cancelBtn = document.createElement("button");
    cancelBtn.type = "button";
    cancelBtn.className = "pryma-btn-compact";
    cancelBtn.textContent = "Cancel";
    cancelBtn.addEventListener("click", () => this.closeNewDialog());

    const createBtn = document.createElement("button");
    createBtn.type = "button";
    createBtn.className = "pryma-btn-compact is-active";
    createBtn.textContent = "Create";

    const submit = () => {
      const w = Math.max(
        1,
        Math.min(2048, Number.parseInt(widthInput.value, 10) || 32)
      );
      const h = Math.max(
        1,
        Math.min(2048, Number.parseInt(heightInput.value, 10) || 32)
      );
      const name = nameInput.value.trim() || "Untitled";
      this.hub.doc.createDocument(w, h, name);
      if (bgChoice !== "transparent") {
        const bgColor =
          bgChoice === "white"
            ? packRgba(255, 255, 255, 255)
            : bgChoice === "black"
              ? packRgba(0, 0, 0, 255)
              : packRgba(128, 128, 128, 255);
        const topLayerId = this.hub.doc.getState().activeNodeId;
        const bgLayer = this.hub.doc.createLayerNode("bg", null);
        bgLayer.pixels.fill(bgColor);
        this.hub.doc.insertNode(bgLayer, null, 0);
        if (topLayerId) {
          this.hub.doc.setActiveNode(topLayerId);
        }
      }
      this.closeNewDialog();
    };

    createBtn.addEventListener("click", submit);
    footer.append(cancelBtn, createBtn);

    dialog.addEventListener("keydown", (e) => {
      if (e.key === "Enter" && !(e.target instanceof HTMLButtonElement)) {
        e.preventDefault();
        submit();
      }
    });

    dialog.append(title, form, footer);
    overlay.appendChild(dialog);
    document.body.appendChild(overlay);
    this.detachNewDialogGuards = attachBlockingModalGuards(overlay, dialog, {
      onEscape: () => this.closeNewDialog(),
      allowInputKeys: true,
    });
    attachFloatingWindowDrag(dialog, title, this.lastNewCanvasPos, (pos) => {
      this.lastNewCanvasPos = pos;
    });
    this.modalOverlay = overlay;
    widthInput.focus();
    widthInput.select();
  }

  private closeNewDialog(): void {
    if (this.detachNewDialogGuards) {
      this.detachNewDialogGuards();
      this.detachNewDialogGuards = null;
    }
    if (this.modalOverlay) {
      this.modalOverlay.remove();
      this.modalOverlay = null;
    }
  }

  private createField(
    labelText: string,
    input: HTMLElement,
    stacked = false
  ): HTMLElement {
    const label = document.createElement(stacked ? "div" : "label");
    label.className = stacked
      ? "pryma-modal-field is-stacked"
      : "pryma-modal-field";
    const span = document.createElement("span");
    span.textContent = labelText;
    label.append(span, input);
    return label;
  }

  private isTauriRuntime(): boolean {
    return typeof window !== "undefined" && "__TAURI_INTERNALS__" in window;
  }

  private async handleSave(
    forceSaveAs = false,
    targetTabId?: string
  ): Promise<boolean> {
    if (this.isSavingFile || hasBlockingModalOpen()) return false;
    this.isSavingFile = true;
    try {
      if (targetTabId && this.hub.doc.getActiveTabId() !== targetTabId) {
        this.hub.doc.switchTab(targetTabId);
      }
      if (!this.hub.doc.hasActiveDocument()) return false;
      const activeTabId = this.hub.doc.getActiveTabId();
      const activeTabInfo = activeTabId ? this.hub.doc.getTabById(activeTabId) : null;
      if (
        !forceSaveAs &&
        activeTabInfo?.smartSourceId &&
        (activeTabInfo.smartParentTabId || activeTabInfo.smartParentFilePath) &&
        this.hub.saveSmartObjectTabFn
      ) {
        this.hub.events.emit("viewport:sync-camera", {});
        return await this.hub.saveSmartObjectTabFn(activeTabInfo.id);
      }
      this.hub.events.emit("viewport:sync-camera", {});
      const state = this.hub.doc.getState();

      if (this.isTauriRuntime()) {
        const existingPath = this.hub.doc.getActiveFilePath();
        let targetPath = forceSaveAs ? null : existingPath;
        if (!targetPath) {
          const selected = await openSaveFileModal({
            title: forceSaveAs ? "Save As" : "Save Pryma Project",
            defaultName: state.name,
            initialDir: existingPath ? getParentDir(existingPath) : null,
          });
          if (!selected) return false;
          targetPath = selected;
        }

        this.hub.events.emit("file:saving", { documentId: state.id });
        this.hub.doc.setActiveFilePath(targetPath);
        const savedHistory = this.hub.saveHistoryInFile
          ? this.hub.history.exportSerialized(this.hub.savedHistoryStates)
          : undefined;
        const bytes = await serializePrymaDocument(
          this.hub.doc.getState(),
          savedHistory
        );
        await invoke("write_pryma_file", bytes, {
          headers: { "x-pryma-path": encodeURIComponent(targetPath) },
        });
        recordRecentSaveDir(targetPath);
        this.hub.doc.markActiveSaved();
        this.hub.events.emit("file:saved", {
          documentId: state.id,
          name: this.hub.doc.getState().name,
          filePath: targetPath,
        });
        return true;
      }

      // Web fallback
      this.hub.events.emit("file:saving", { documentId: state.id });
      const savedHistory = this.hub.saveHistoryInFile
        ? this.hub.history.exportSerialized(this.hub.savedHistoryStates)
        : undefined;
      const bytes = await serializePrymaDocument(state, savedHistory);
      const copy = new Uint8Array(bytes.byteLength);
      copy.set(bytes);
      const blob = new Blob([copy], { type: "application/octet-stream" });
      const url = URL.createObjectURL(blob);
      const link = document.createElement("a");
      link.href = url;
      link.download = `${state.name}.pryma`;
      link.click();
      URL.revokeObjectURL(url);
      this.hub.doc.markActiveSaved();
      this.hub.events.emit("file:saved", {
        documentId: state.id,
        name: state.name,
        filePath: null,
      });
      return true;
    } finally {
      this.isSavingFile = false;
    }
  }

  private async handleOpen(): Promise<void> {
    if (this.isOpeningFile || hasBlockingModalOpen()) return;
    if (this.isTauriRuntime()) {
      this.isOpeningFile = true;
      let selected: string | string[] | null = null;
      try {
        selected = await openDialog({
          title: "Open File",
          multiple: false,
          filters: [
            {
              name: "Supported Files",
              extensions: ["pryma", "png", "jpg", "jpeg", "webp", "gif"],
            },
            { name: "Pryma Project", extensions: ["pryma"] },
            {
              name: "Images & Animations",
              extensions: ["png", "jpg", "jpeg", "webp", "gif"],
            },
          ],
        });
      } finally {
        this.isOpeningFile = false;
      }
      if (!selected || Array.isArray(selected)) return;

      await this.openFileByPath(selected);
      return;
    }

    // Web fallback
    const input = document.createElement("input");
    input.type = "file";
    input.accept = ".pryma,.png,.jpg,.jpeg,.webp,.gif";
    input.addEventListener("change", async () => {
      const file = input.files?.[0];
      if (!file) return;
      try {
        const buf = await file.arrayBuffer();
        const bytes = new Uint8Array(buf);
        const rasterFmt = detectRasterMediaFormat(file.name);
        if (rasterFmt) {
          const media = await decodeRasterMediaBytes(bytes, rasterFmt);
          this.openDecodedMediaAsDocument(extractFileNameBase(file.name), media);
          return;
        }
        const docState = await deserializePrymaDocument(bytes);
        const baseName = file.name.replace(/\.pryma$/i, "");
        if (baseName) {
          docState.name = baseName;
        }
        this.hub.doc.loadDocument(docState, null);
      } catch (err) {
        await showConfirmDialog({
          title: "Failed to Open File",
          message: err instanceof Error ? err.message : String(err),
          buttons: [{ id: "ok", label: "OK", variant: "primary" }],
          cancelId: "ok",
          focusId: "ok",
        });
      }
    });
    input.click();
  }

  private openDecodedMediaAsDocument(baseName: string, media: DecodedMedia): void {
    const safeName = baseName.trim() || "Untitled";
    this.hub.doc.createDocument(media.width, media.height, safeName);

    if (media.frames.length <= 1) {
      const layer = this.hub.doc.getActiveNode();
      if (layer && layer.kind === "layer") {
        layer.pixels = new Uint32Array(media.frames[0].pixels);
        layer.name = safeName;
        this.hub.events.emit("layer:updated", { nodeId: layer.id });
      }
      return;
    }

    // Animated GIF / WebP: sequential frame-by-frame animation without
    // duplicate merging or clone detection, using Pryma's base FPS matching.
    const timing = computeOptimalTimelineTiming(
      media.frames.map((f) => f.delayMs),
      undefined,
      PRYMA_BASE_FPS_PRESETS
    );

    const starterNodes = [...this.hub.doc.getState().nodes];
    for (const n of starterNodes) {
      this.hub.doc.removeNode(n.id);
    }

    const folderId = crypto.randomUUID();
    const children: LayerNode[] = [];
    const cels: TimelineCel[] = [];
    let cursorFrame = 0;

    for (let i = 0; i < media.frames.length; i++) {
      const dur = Math.max(1, timing.durations[i] ?? 1);
      const layerId = crypto.randomUUID();
      children.push({
        kind: "layer",
        id: layerId,
        name: `${safeName}_${i + 1}`,
        visible: true,
        opacity: 100,
        blendMode: "normal",
        maskMode: "normal",
        parentId: folderId,
        pixels: new Uint32Array(media.frames[i].pixels),
      });
      cels.push({
        id: crypto.randomUUID(),
        layerId,
        startFrame: cursorFrame,
        duration: dur,
        isClone: false,
      });
      cursorFrame += dur;
    }

    const folder: FolderNode = {
      kind: "folder",
      id: folderId,
      name: safeName,
      visible: true,
      opacity: 100,
      blendMode: "pass-through",
      maskMode: "normal",
      parentId: null,
      children,
      expanded: true,
      isAnimated: true,
    };

    const track: TimelineTrack = {
      id: crypto.randomUUID(),
      nodeId: folderId,
      collapsed: false,
      cels,
      keyframes: [],
      opacityKeyframes: [],
    };

    this.hub.doc.insertNode(folder, null, 0);
    const tl: TimelineData = {
      version: 1,
      fps: timing.fps,
      currentFrame: 0,
      totalFrames: Math.max(MIN_TIMELINE_FRAMES, cursorFrame + 5),
      panelOpen: true,
      tracks: [track],
      playRanges: [],
      activeRangeId: null,
    };
    this.hub.doc.setTimelineData(tl, true);
    if (children[0]) {
      this.hub.doc.setSelectedNodeIds([children[0].id]);
      this.hub.doc.setActiveNode(children[0].id);
    }
  }

  private async openFileByPath(path: string): Promise<void> {
    if (!this.isTauriRuntime()) return;
    if (this.isOpeningFile || hasBlockingModalOpen()) return;

    const rasterFmt = detectRasterMediaFormat(path);
    if (rasterFmt) {
      this.isOpeningFile = true;
      try {
        const media = await loadExternalRasterMedia(path, rasterFmt);
        this.openDecodedMediaAsDocument(extractFileNameBase(path), media);
      } catch (err) {
        await showConfirmDialog({
          title: "Failed to Open File",
          message: err instanceof Error ? err.message : String(err),
          buttons: [{ id: "ok", label: "OK", variant: "primary" }],
          cancelId: "ok",
          focusId: "ok",
        });
      } finally {
        this.isOpeningFile = false;
      }
      return;
    }

    const existingTabId = this.hub.doc.findTabByFilePath(path);
    if (existingTabId) {
      this.hub.doc.switchTab(existingTabId);
      return;
    }

    this.isOpeningFile = true;
    try {
      const recoveryRes = await loadRecovery(path);
      if (recoveryRes.ok && recoveryRes.value) {
        const entry = recoveryRes.value;
        const timeStr = new Date(entry.savedAt).toLocaleString();
        const choice = await showConfirmDialog({
          title: "Recover Unsaved Changes",
          message: `"${entry.name}" has unsaved recovery changes from ${timeStr}. Restore them or open the last saved file?`,
          buttons: [
            { id: "saved", label: "Open Saved", variant: "danger" },
            { id: "cancel", label: "Cancel" },
            { id: "restore", label: "Restore Recovery", variant: "primary" },
          ],
          cancelId: "cancel",
          focusId: "restore",
        });
        if (choice === "cancel") return;
        if (choice === "restore") {
          this.hub.doc.loadDocument(entry.state, path, true);
          this.hub.events.emit("recovery:changed", {});
          return;
        }
        await deleteRecovery(path);
        this.hub.events.emit("recovery:changed", {});
      }

      const raw = await invoke<ArrayBuffer>("read_pryma_file", { path });
      const docState = await deserializePrymaDocument(new Uint8Array(raw));
      this.hub.doc.loadDocument(docState, path);
    } finally {
      this.isOpeningFile = false;
    }
  }
}
