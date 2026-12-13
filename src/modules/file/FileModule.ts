import { invoke } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";
import { open as openDialog, save as saveDialog } from "@tauri-apps/plugin-dialog";
import {
  packRgba,
  type PrymaHub,
  type PrymaModule,
} from "../../core";
import {
  deserializePrymaDocument,
  serializePrymaDocument,
} from "./prymaFormat";

const LINK_ON_SVG =
  '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.75" stroke-linecap="round" stroke-linejoin="round"><path d="M9 15l6 -6"/><path d="M11 6l.463 -.536a5 5 0 0 1 7.071 7.072l-.534 .464"/><path d="M13 18l-.397 .534a5.068 5.068 0 0 1 -7.127 0a4.972 4.972 0 0 1 0 -7.071l.524 -.463"/></svg>';
const LINK_OFF_SVG =
  '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.75" stroke-linecap="round" stroke-linejoin="round"><path d="M9 15l3 -3m2 -2l1 -1"/><path d="M11 6l.463 -.536a5 5 0 0 1 7.071 7.072l-.534 .464"/><path d="M3 3l18 18"/><path d="M13 18l-.397 .534a5.068 5.068 0 0 1 -7.127 0a4.972 4.972 0 0 1 0 -7.071l.524 -.463"/></svg>';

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
  private dropdownOpen = false;
  private modalOverlay: HTMLElement | null = null;
  private readonly unsubscribers: Array<() => void> = [];

  init(hub: PrymaHub): void {
    this.hub = hub;
    if (!(this.isTauriRuntime() && this.isMacPlatform())) {
      this.mountDesktopMenuBar();
    }
    this.bindEvents();
  }

  dispose(): void {
    for (const unsub of this.unsubscribers) {
      unsub();
    }
    this.unsubscribers.length = 0;
    this.closeNewDialog();
    this.menuWrap?.remove();
  }

  private isMacPlatform(): boolean {
    return /Mac|iPhone|iPad|iPod/i.test(navigator.platform || navigator.userAgent);
  }

  private mountDesktopMenuBar(): void {
    this.menuWrap = document.createElement("div");
    this.menuWrap.className = "pryma-menubar-item";

    this.fileBtn = document.createElement("button");
    this.fileBtn.type = "button";
    this.fileBtn.className = "pryma-menubar-btn";
    this.fileBtn.textContent = "File";
    this.fileBtn.addEventListener("pointerdown", (e) => e.stopPropagation());
    this.fileBtn.addEventListener("click", (e) => {
      e.stopPropagation();
      this.setDropdownOpen(!this.dropdownOpen);
    });

    this.dropdownEl = document.createElement("div");
    this.dropdownEl.className = "pryma-menubar-dropdown";
    this.dropdownEl.style.display = "none";
    this.dropdownEl.addEventListener("pointerdown", (e) => e.stopPropagation());

    const newItem = this.createDropdownItem("New Canvas...", "Ctrl+N", () => {
      this.setDropdownOpen(false);
      this.openNewDialog();
    });
    const openItem = this.createDropdownItem("Open...", "Ctrl+O", () => {
      this.setDropdownOpen(false);
      void this.handleOpen();
    });

    const sep = document.createElement("div");
    sep.className = "pryma-menubar-sep";

    this.saveMenuItem = this.createDropdownItem("Save", "Ctrl+S", () => {
      this.setDropdownOpen(false);
      void this.handleSave(false);
    });
    this.saveAsMenuItem = this.createDropdownItem(
      "Save As...",
      "Ctrl+Shift+S",
      () => {
        this.setDropdownOpen(false);
        void this.handleSave(true);
      }
    );

    this.dropdownEl.append(
      newItem,
      openItem,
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
    shortcut: string,
    onClick: () => void
  ): HTMLButtonElement {
    const btn = document.createElement("button");
    btn.type = "button";
    btn.className = "pryma-menubar-option";

    const lblSpan = document.createElement("span");
    lblSpan.textContent = label;
    const keySpan = document.createElement("span");
    keySpan.className = "pryma-menubar-shortcut";
    keySpan.textContent = shortcut;

    btn.append(lblSpan, keySpan);
    btn.addEventListener("click", onClick);
    return btn;
  }

  private setDropdownOpen(open: boolean): void {
    this.dropdownOpen = open;
    if (this.dropdownEl) {
      this.dropdownEl.style.display = open ? "flex" : "none";
    }
    this.fileBtn?.classList.toggle("is-active", open);
  }

  private syncMenuState(): void {
    const hasDoc = this.hub.doc.hasActiveDocument();
    if (this.saveMenuItem) this.saveMenuItem.disabled = !hasDoc;
    if (this.saveAsMenuItem) this.saveAsMenuItem.disabled = !hasDoc;
  }

  private bindEvents(): void {
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape" && this.dropdownOpen) {
        this.setDropdownOpen(false);
        return;
      }

      // On macOS Tauri, native menu accelerators handle Cmd+Shift+N / Cmd+O / Cmd+S via "menu-action"
      if (this.isTauriRuntime() && this.isMacPlatform()) {
        // Allow Cmd+N to open New Canvas only when in Gallery (no active document)
        if (
          e.metaKey &&
          !e.ctrlKey &&
          !e.altKey &&
          !e.shiftKey &&
          e.code === "KeyN" &&
          !this.hub.doc.hasActiveDocument()
        ) {
          e.preventDefault();
          this.openNewDialog();
        }
        return;
      }

      if (!(e.ctrlKey || e.metaKey) || e.altKey) return;

      if (e.code === "KeyN") {
        if (e.shiftKey || !this.hub.doc.hasActiveDocument()) {
          e.preventDefault();
          this.openNewDialog();
        }
      } else if (e.code === "KeyO") {
        e.preventDefault();
        void this.handleOpen();
      } else if (e.code === "KeyS") {
        e.preventDefault();
        void this.handleSave(e.shiftKey);
      }
    };

    const onOutsidePointer = (e: PointerEvent) => {
      if (!this.dropdownOpen || !this.menuWrap) return;
      if (e.target instanceof Node && !this.menuWrap.contains(e.target)) {
        this.setDropdownOpen(false);
      }
    };

    window.addEventListener("keydown", onKeyDown);
    window.addEventListener("pointerdown", onOutsidePointer);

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
        window.removeEventListener("pointerdown", onOutsidePointer);
      },
      this.hub.events.on("tabs:changed", () => this.syncMenuState()),
      this.hub.events.on("file:new-request", () => this.openNewDialog()),
      this.hub.events.on("file:open-request", () => void this.handleOpen()),
      this.hub.events.on("file:open-path-request", ({ path }) => {
        void this.openFileByPath(path);
      })
    );
  }

  private openNewDialog(): void {
    if (this.modalOverlay) return;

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
    linkBtn.innerHTML = LINK_OFF_SVG;
    linkBtn.title = "Lock aspect ratio";
    linkBtn.addEventListener("click", () => {
      linked = !linked;
      if (linked) {
        const w = Math.max(1, Number.parseInt(widthInput.value, 10) || 32);
        const h = Math.max(1, Number.parseInt(heightInput.value, 10) || 32);
        aspectRatio = w / h;
      }
      linkBtn.classList.toggle("is-active", linked);
      linkBtn.innerHTML = linked ? LINK_ON_SVG : LINK_OFF_SVG;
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
    this.attachLabelScrub(widthField, widthInput);
    this.attachLabelScrub(heightField, heightInput);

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

    overlay.addEventListener("click", (e) => {
      if (e.target === overlay) this.closeNewDialog();
    });
    overlay.addEventListener("keydown", (e) => {
      if (e.key === "Escape") {
        e.preventDefault();
        this.closeNewDialog();
      } else if (e.key === "Enter") {
        e.preventDefault();
        submit();
      }
    });

    dialog.append(title, form, footer);
    overlay.appendChild(dialog);
    document.body.appendChild(overlay);
    this.modalOverlay = overlay;
    widthInput.focus();
    widthInput.select();
  }

  private closeNewDialog(): void {
    if (this.modalOverlay) {
      this.modalOverlay.remove();
      this.modalOverlay = null;
    }
  }

  private attachLabelScrub(
    fieldEl: HTMLElement,
    inputEl: HTMLInputElement
  ): void {
    const labelSpan = fieldEl.querySelector("span");
    if (!labelSpan) return;

    labelSpan.addEventListener("pointerdown", (e) => {
      if (e.button !== 0) return;
      e.preventDefault();
      const startX = e.clientX;
      const startVal = Math.max(
        1,
        Math.min(2048, Number.parseInt(inputEl.value, 10) || 32)
      );

      const onMove = (ev: PointerEvent) => {
        const multiplier = ev.shiftKey ? 4 : 1;
        const delta = Math.round((ev.clientX - startX) * multiplier);
        const next = Math.max(1, Math.min(2048, startVal + delta));
        if (String(next) !== inputEl.value) {
          inputEl.value = String(next);
          inputEl.dispatchEvent(new Event("input"));
        }
      };

      const onUp = () => {
        window.removeEventListener("pointermove", onMove);
        window.removeEventListener("pointerup", onUp);
        window.removeEventListener("pointercancel", onUp);
      };

      window.addEventListener("pointermove", onMove);
      window.addEventListener("pointerup", onUp);
      window.addEventListener("pointercancel", onUp);
    });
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

  private async handleSave(forceSaveAs = false): Promise<void> {
    if (!this.hub.doc.hasActiveDocument()) return;
    this.hub.events.emit("viewport:sync-camera", {});
    const state = this.hub.doc.getState();

    if (this.isTauriRuntime()) {
      let targetPath = forceSaveAs ? null : this.hub.doc.getActiveFilePath();
      if (!targetPath) {
        const selected = await saveDialog({
          title: "Save Pryma Project",
          defaultPath: `${state.name}.pryma`,
          filters: [{ name: "Pryma Project", extensions: ["pryma"] }],
        });
        if (!selected) return;
        targetPath = selected;
      }

      this.hub.doc.setActiveFilePath(targetPath);
      const bytes = await serializePrymaDocument(this.hub.doc.getState());
      await invoke("write_pryma_file", {
        path: targetPath,
        data: Array.from(bytes),
      });
      this.hub.doc.markActiveSaved();
      this.hub.events.emit("file:saved", {
        documentId: state.id,
        name: this.hub.doc.getState().name,
        filePath: targetPath,
      });
      return;
    }

    // Web fallback
    const bytes = await serializePrymaDocument(state);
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
  }

  private async handleOpen(): Promise<void> {
    if (this.isTauriRuntime()) {
      const selected = await openDialog({
        title: "Open Pryma Project",
        multiple: false,
        filters: [{ name: "Pryma Project", extensions: ["pryma"] }],
      });
      if (!selected || Array.isArray(selected)) return;

      await this.openFileByPath(selected);
      return;
    }

    // Web fallback
    const input = document.createElement("input");
    input.type = "file";
    input.accept = ".pryma";
    input.addEventListener("change", async () => {
      const file = input.files?.[0];
      if (!file) return;
      const buf = await file.arrayBuffer();
      const docState = await deserializePrymaDocument(new Uint8Array(buf));
      const baseName = file.name.replace(/\.pryma$/i, "");
      if (baseName) {
        docState.name = baseName;
      }
      this.hub.doc.loadDocument(docState, null);
    });
    input.click();
  }

  private async openFileByPath(path: string): Promise<void> {
    if (!this.isTauriRuntime()) return;
    const existingTabId = this.hub.doc.findTabByFilePath(path);
    if (existingTabId) {
      this.hub.doc.switchTab(existingTabId);
      return;
    }
    const raw = await invoke<number[]>("read_pryma_file", { path });
    const docState = await deserializePrymaDocument(new Uint8Array(raw));
    this.hub.doc.loadDocument(docState, path);
  }
}
