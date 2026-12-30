import { invoke } from "@tauri-apps/api/core";
import {
  attachLabelScrub,
  createAnchorPicker,
  CURSOR_EW_RESIZE,
  CURSOR_MOVE,
  CURSOR_NESW_RESIZE,
  CURSOR_NS_RESIZE,
  CURSOR_NWSE_RESIZE,
  CURSOR_ROTATE,
  getIconSvg,
  setIcon,
  type AnchorPickerHandle,
  type PrymaHub,
  type PrymaModule,
  type ReferenceItem,
  type TransformOverlayState,
  type ViewportTransform,
} from "../../core";

const MAX_REF_DIM = 1000;
const TARGET_MAX_DATA_URL_CHARS = 136_000; // ~100 KB binary payload
const HANDLE_HIT_PX = 10;
const BADGE_HIT_PX = 14;
const BADGE_DIST_PX = 28;

type DragMode =
  | "move"
  | "rotate"
  | "skew-x"
  | "skew-y"
  | "scale-tl"
  | "scale-tc"
  | "scale-tr"
  | "scale-mr"
  | "scale-br"
  | "scale-bc"
  | "scale-bl"
  | "scale-ml";

interface HandleDef {
  mode: DragMode;
  rx: number;
  ry: number;
  cursor: string;
}

const SCALE_HANDLES: HandleDef[] = [
  { mode: "scale-tl", rx: 0, ry: 0, cursor: CURSOR_NWSE_RESIZE },
  { mode: "scale-tc", rx: 0.5, ry: 0, cursor: CURSOR_NS_RESIZE },
  { mode: "scale-tr", rx: 1, ry: 0, cursor: CURSOR_NESW_RESIZE },
  { mode: "scale-mr", rx: 1, ry: 0.5, cursor: CURSOR_EW_RESIZE },
  { mode: "scale-br", rx: 1, ry: 1, cursor: CURSOR_NWSE_RESIZE },
  { mode: "scale-bc", rx: 0.5, ry: 1, cursor: CURSOR_NS_RESIZE },
  { mode: "scale-bl", rx: 0, ry: 1, cursor: CURSOR_NESW_RESIZE },
  { mode: "scale-ml", rx: 0, ry: 0.5, cursor: CURSOR_EW_RESIZE },
];

/** Internal clipboard for copying a reference + its transform across documents. */
let copiedRefClipboard: ReferenceItem | null = null;
let preferInternalClipboard = false;

/**
 * Reference Board module (`mod-refboard`):
 * Floating, non-destructive reference images above canvas and pasteboard
 * with import optimization (max 1000px, WebP/JPEG <= 100KB), drag-to-place, Transform + Opacity HUD,
 * cross-document Copy/Paste, Duplicate, and Copy to Layers.
 */
export class RefBoardModule implements PrymaModule {
  readonly id = "mod-refboard";

  private hub!: PrymaHub;
  private panelEl!: HTMLElement;
  private listEl!: HTMLElement;
  private pasteBtn!: HTMLButtonElement;
  private fileInput!: HTMLInputElement;
  private contextMenuEl: HTMLElement | null = null;
  private contextOutsideHandler: ((e: PointerEvent) => void) | null = null;

  private viewportTransform: ViewportTransform = {
    panX: 0,
    panY: 0,
    zoom: 1,
    viewWidth: 0,
    viewHeight: 0,
  };

  // Active Transform + Opacity edit state
  private editingRefId: string | null = null;
  private editSnapshot: ReferenceItem | null = null;
  private localHistory: ReferenceItem[] = [];
  private localHistoryIdx = -1;
  private anchorRatioX = 0.5;
  private anchorRatioY = 0.5;
  private hoverCursor = "default";
  private dragState: {
    mode: DragMode;
    startClientX: number;
    startClientY: number;
    orig: ReferenceItem;
    startAngleRad: number;
  } | null = null;

  // Bottom Transform + Opacity HUD
  private hudEl!: HTMLElement;
  private anchorPicker!: AnchorPickerHandle;
  private xInput!: HTMLInputElement;
  private yInput!: HTMLInputElement;
  private wInput!: HTMLInputElement;
  private hInput!: HTMLInputElement;
  private angleInput!: HTMLInputElement;
  private opacityInput!: HTMLInputElement;

  private readonly unsubscribers: Array<() => void> = [];

  init(hub: PrymaHub): void {
    this.hub = hub;
    this.mountPanel();
    this.mountHud();
    this.bindEvents();
    this.renderList();
  }

  dispose(): void {
    this.cancelEdit();
    this.closeContextMenu();
    for (const unsub of this.unsubscribers) {
      unsub();
    }
    this.unsubscribers.length = 0;
    this.anchorPicker.close();
    this.hudEl.remove();
    this.panelEl.remove();
  }

  private mountPanel(): void {
    this.panelEl = document.createElement("div");
    this.panelEl.className = "pryma-refboard-panel";

    const header = document.createElement("div");
    header.className = "pryma-panel-header";
    header.textContent = "References";

    const toolbar = document.createElement("div");
    toolbar.className = "pryma-refboard-toolbar";

    const addBtn = document.createElement("button");
    addBtn.type = "button";
    addBtn.className = "pryma-btn-compact";
    addBtn.textContent = "+ Add Image";
    addBtn.title = "Import reference image (optimized to max 1000px)";

    this.pasteBtn = document.createElement("button");
    this.pasteBtn.type = "button";
    this.pasteBtn.className = "pryma-btn-compact";
    this.pasteBtn.textContent = "Paste";
    this.pasteBtn.title = "Paste image from clipboard or paste copied reference";

    this.fileInput = document.createElement("input");
    this.fileInput.type = "file";
    this.fileInput.accept = "image/*";
    this.fileInput.multiple = true;
    this.fileInput.style.display = "none";
    this.fileInput.addEventListener("change", () => {
      if (this.fileInput.files && this.fileInput.files.length > 0) {
        void this.importFiles(Array.from(this.fileInput.files));
        this.fileInput.value = "";
      }
    });

    addBtn.addEventListener("click", () => this.fileInput.click());
    this.pasteBtn.addEventListener("click", () => void this.handlePasteAction());

    toolbar.append(addBtn, this.pasteBtn, this.fileInput);

    this.listEl = document.createElement("div");
    this.listEl.className = "pryma-refboard-list";

    this.panelEl.append(header, toolbar, this.listEl);

    this.hub.ui.registerRightPanel({
      id: "refboard",
      title: "References",
      iconId: "refboardPanel",
      iconSvg: getIconSvg("refboardPanel"),
      element: this.panelEl,
    });
  }

  private mountHud(): void {
    this.hudEl = document.createElement("div");
    this.hudEl.className = "pryma-transform-hud";
    this.hudEl.style.display = "none";
    this.hudEl.addEventListener("pointerdown", (e) => e.stopPropagation());

    this.anchorPicker = createAnchorPicker({
      initialX: this.anchorRatioX,
      initialY: this.anchorRatioY,
      title: "Anchor Point",
      onChange: (ax, ay) => {
        this.anchorRatioX = ax;
        this.anchorRatioY = ay;
        this.emitTransformState();
      },
    });

    const createField = (
      labelText: string,
      onCommit: (val: number) => void,
      min?: number,
      max?: number
    ): HTMLInputElement => {
      const wrap = document.createElement("label");
      wrap.className = "pryma-option-group";
      const lbl = document.createElement("span");
      lbl.textContent = labelText;
      const input = document.createElement("input");
      input.type = "number";
      input.className = "pryma-option-input";
      if (min !== undefined) input.min = String(min);
      if (max !== undefined) input.max = String(max);
      attachLabelScrub(lbl, input, { dispatchChangeLive: true });
      input.addEventListener("change", () => {
        const val = Number.parseFloat(input.value);
        if (Number.isFinite(val)) onCommit(val);
      });
      wrap.append(lbl, input);
      this.hudEl.appendChild(wrap);
      return input;
    };

    this.hudEl.appendChild(this.anchorPicker.element);

    this.xInput = createField("X", (val) => {
      const ref = this.getEditingRef();
      if (!ref) return;
      ref.x = val;
      this.pushLocalHistory(ref);
      this.syncHudAndEmit();
    });
    this.yInput = createField("Y", (val) => {
      const ref = this.getEditingRef();
      if (!ref) return;
      ref.y = val;
      this.pushLocalHistory(ref);
      this.syncHudAndEmit();
    });
    this.wInput = createField(
      "W",
      (val) => {
        const ref = this.getEditingRef();
        if (!ref) return;
        ref.width = Math.max(1, val);
        this.pushLocalHistory(ref);
        this.syncHudAndEmit();
      },
      1
    );
    this.hInput = createField(
      "H",
      (val) => {
        const ref = this.getEditingRef();
        if (!ref) return;
        ref.height = Math.max(1, val);
        this.pushLocalHistory(ref);
        this.syncHudAndEmit();
      },
      1
    );
    this.angleInput = createField("°", (val) => {
      const ref = this.getEditingRef();
      if (!ref) return;
      ref.angleDeg = ((val % 360) + 360) % 360;
      this.pushLocalHistory(ref);
      this.syncHudAndEmit();
    });
    this.opacityInput = createField(
      "Opacity (%)",
      (val) => {
        const ref = this.getEditingRef();
        if (!ref) return;
        ref.opacity = Math.max(0, Math.min(100, Math.round(val)));
        this.pushLocalHistory(ref);
        this.syncHudAndEmit();
      },
      0,
      100
    );

    const flipHBtn = document.createElement("button");
    flipHBtn.type = "button";
    flipHBtn.className = "pryma-btn-compact";
    flipHBtn.textContent = "⇄";
    flipHBtn.title = "Flip Horizontal";
    flipHBtn.addEventListener("click", () => {
      const ref = this.getEditingRef();
      if (!ref) return;
      ref.flipX = !ref.flipX;
      this.pushLocalHistory(ref);
      this.syncHudAndEmit();
    });

    const flipVBtn = document.createElement("button");
    flipVBtn.type = "button";
    flipVBtn.className = "pryma-btn-compact";
    flipVBtn.textContent = "⇅";
    flipVBtn.title = "Flip Vertical";
    flipVBtn.addEventListener("click", () => {
      const ref = this.getEditingRef();
      if (!ref) return;
      ref.flipY = !ref.flipY;
      this.pushLocalHistory(ref);
      this.syncHudAndEmit();
    });

    const cancelBtn = document.createElement("button");
    cancelBtn.type = "button";
    cancelBtn.className = "pryma-btn-compact";
    cancelBtn.textContent = "✕";
    cancelBtn.title = "Cancel (Esc)";
    cancelBtn.addEventListener("click", () => this.cancelEdit());

    const applyBtn = document.createElement("button");
    applyBtn.type = "button";
    applyBtn.className = "pryma-btn-compact is-active";
    applyBtn.textContent = "✓";
    applyBtn.title = "Apply (Enter)";
    applyBtn.addEventListener("click", () => this.commitEdit());

    this.hudEl.append(flipHBtn, flipVBtn, cancelBtn, applyBtn);
    this.hub.ui.viewport.appendChild(this.hudEl);
  }

  private bindEvents(): void {
    this.unsubscribers.push(
      this.hub.events.on("viewport:transform", (tx) => {
        this.viewportTransform = tx;
      }),
      this.hub.events.on("document:created", () => {
        this.cancelEdit();
        this.renderList();
      }),
      this.hub.events.on("refboard:changed", () => {
        this.renderList();
      })
    );

    const isViewportCanvasTarget = (target: EventTarget | null): boolean =>
      target instanceof HTMLCanvasElement &&
      target.parentElement === this.hub.ui.viewport &&
      !target.classList.contains("pryma-ruler");

    const onViewportDown = (e: PointerEvent) => {
      if (!this.editingRefId) return;
      if (!isViewportCanvasTarget(e.target)) return;
      if (e.button !== 0) return;

      const ref = this.getEditingRef();
      if (!ref) return;
      const mode = this.hitTestEditHandle(ref, e.clientX, e.clientY);
      if (!mode) {
        this.commitEdit();
        return;
      }

      e.preventDefault();
      e.stopPropagation();

      const center = this.docToClient(
        ref.x + ref.width / 2,
        ref.y + ref.height / 2
      );
      this.dragState = {
        mode,
        startClientX: e.clientX,
        startClientY: e.clientY,
        orig: { ...ref },
        startAngleRad: Math.atan2(e.clientY - center.y, e.clientX - center.x),
      };
    };

    const onWindowMove = (e: PointerEvent) => {
      if (!this.editingRefId) return;
      const ref = this.getEditingRef();
      if (!ref) return;

      if (this.dragState) {
        this.applyDragTransform(ref, e);
        this.syncHudAndEmit();
        return;
      }

      if (isViewportCanvasTarget(e.target)) {
        const hit = this.hitTestEditHandle(ref, e.clientX, e.clientY);
        const nextCursor = hit ? this.cursorForMode(hit) : "default";
        if (nextCursor !== this.hoverCursor) {
          this.hoverCursor = nextCursor;
          this.emitTransformState();
        }
      }
    };

    const onWindowUp = () => {
      if (this.dragState) {
        this.dragState = null;
        const ref = this.getEditingRef();
        if (ref) {
          this.pushLocalHistory(ref);
        }
      }
    };

    const onKeyDown = (e: KeyboardEvent) => {
      if (!this.editingRefId) return;
      const target = e.target;
      const isInput =
        target instanceof HTMLElement &&
        (target.tagName === "INPUT" || target.tagName === "TEXTAREA");

      if (!isInput) {
        if (this.hub.hotkeys.matches(e, "edit.undo")) {
          e.preventDefault();
          e.stopPropagation();
          this.undoLocalHistory();
          return;
        }
        if (
          this.hub.hotkeys.matches(e, "edit.redo") ||
          ((e.ctrlKey || e.metaKey) && !e.altKey && !e.shiftKey && e.code === "KeyY")
        ) {
          e.preventDefault();
          e.stopPropagation();
          this.redoLocalHistory();
          return;
        }
      }

      if (e.key === "Escape") {
        e.preventDefault();
        e.stopPropagation();
        this.cancelEdit();
      } else if (e.key === "Enter" && !isInput) {
        e.preventDefault();
        e.stopPropagation();
        this.commitEdit();
      }
    };

    const onWindowBlur = () => {
      // If user leaves Pryma (e.g. to copy an image externally), prefer OS clipboard on next Paste
      preferInternalClipboard = false;
    };

    this.hub.ui.viewport.addEventListener("pointerdown", onViewportDown, true);
    window.addEventListener("pointermove", onWindowMove);
    window.addEventListener("pointerup", onWindowUp);
    window.addEventListener("keydown", onKeyDown, true);
    window.addEventListener("blur", onWindowBlur);

    this.unsubscribers.push(() => {
      this.hub.ui.viewport.removeEventListener(
        "pointerdown",
        onViewportDown,
        true
      );
      window.removeEventListener("pointermove", onWindowMove);
      window.removeEventListener("pointerup", onWindowUp);
      window.removeEventListener("keydown", onKeyDown, true);
      window.removeEventListener("blur", onWindowBlur);
    });
  }

  private async importFiles(files: File[]): Promise<void> {
    if (!this.hub.doc.hasActiveDocument()) return;
    const refs = [...this.hub.doc.getState().references];

    for (const file of files) {
      if (!file.type.startsWith("image/")) continue;
      const item = await this.optimizeBlobToReference(
        file,
        file.name.replace(/\.[^.]+$/, "") || "Reference"
      );
      if (item) {
        refs.push(item);
      }
    }

    this.hub.doc.setReferences(refs);
  }

  private async handlePasteAction(): Promise<void> {
    if (!this.hub.doc.hasActiveDocument()) return;

    const pasteInternal = () => {
      if (!copiedRefClipboard) return false;
      const cloned: ReferenceItem = {
        ...copiedRefClipboard,
        id: crypto.randomUUID(),
        name: copiedRefClipboard.name,
      };
      const refs = [...this.hub.doc.getState().references, cloned];
      this.hub.doc.setReferences(refs);
      return true;
    };

    if (preferInternalClipboard && pasteInternal()) {
      return;
    }

    // Read system clipboard image via Tauri backend (avoids WebKit floating Paste popup)
    if (typeof window !== "undefined" && "__TAURI_INTERNALS__" in window) {
      try {
        const b64 = await invoke<string | null>("read_clipboard_image");
        if (b64) {
          const bin = atob(b64);
          const bytes = new Uint8Array(bin.length);
          for (let i = 0; i < bin.length; i++) {
            bytes[i] = bin.charCodeAt(i);
          }
          const blob = new Blob([bytes], { type: "image/png" });
          const item = await this.optimizeBlobToReference(blob, "Pasted Ref");
          if (item) {
            const refs = [...this.hub.doc.getState().references, item];
            this.hub.doc.setReferences(refs);
            return;
          }
        }
      } catch {
        // Fall through to internal ref clipboard
      }
    }

    pasteInternal();
  }

  private async optimizeBlobToReference(
    blob: Blob,
    name: string
  ): Promise<ReferenceItem | null> {
    try {
      const url = URL.createObjectURL(blob);
      const img = await new Promise<HTMLImageElement>((resolve, reject) => {
        const el = new Image();
        el.onload = () => resolve(el);
        el.onerror = () => reject(new Error("Image decode failed"));
        el.src = url;
      });
      URL.revokeObjectURL(url);

      const maxSide = Math.max(img.naturalWidth, img.naturalHeight);
      const scale = maxSide > MAX_REF_DIM ? MAX_REF_DIM / maxSide : 1;
      const w = Math.max(1, Math.round(img.naturalWidth * scale));
      const h = Math.max(1, Math.round(img.naturalHeight * scale));

      const canvas = document.createElement("canvas");
      canvas.width = w;
      canvas.height = h;
      const ctx = canvas.getContext("2d");
      if (!ctx) return null;
      ctx.fillStyle = "#232328";
      ctx.fillRect(0, 0, w, h);
      ctx.imageSmoothingEnabled = true;
      ctx.imageSmoothingQuality = "high";
      ctx.drawImage(img, 0, 0, w, h);

      const encodeLossy = (quality: number): string => {
        const webp = canvas.toDataURL("image/webp", quality);
        if (webp.startsWith("data:image/webp")) return webp;
        return canvas.toDataURL("image/jpeg", quality);
      };

      let dataUrl = encodeLossy(0.68);
      for (const q of [0.56, 0.44, 0.34]) {
        if (dataUrl.length <= TARGET_MAX_DATA_URL_CHARS) break;
        dataUrl = encodeLossy(q);
      }

      if (scale === 1 && blob.type.startsWith("image/")) {
        const origDataUrl = await new Promise<string>((resolve, reject) => {
          const reader = new FileReader();
          reader.onload = () => resolve(String(reader.result ?? ""));
          reader.onerror = () => reject(new Error("FileReader failed"));
          reader.readAsDataURL(blob);
        });
        if (origDataUrl && origDataUrl.length < dataUrl.length) {
          dataUrl = origDataUrl;
        }
      }

      return {
        id: crypto.randomUUID(),
        name,
        dataUrl,
        naturalWidth: w,
        naturalHeight: h,
        placed: false,
        visible: true,
        x: 0,
        y: 0,
        width: w,
        height: h,
        angleDeg: 0,
        skewXDeg: 0,
        skewYDeg: 0,
        flipX: false,
        flipY: false,
        opacity: 100,
      };
    } catch {
      return null;
    }
  }

  private renderList(): void {
    this.listEl.innerHTML = "";
    if (!this.hub.doc.hasActiveDocument()) {
      const empty = document.createElement("div");
      empty.className = "pryma-refboard-empty";
      empty.textContent = "Open a document to manage references.";
      this.listEl.appendChild(empty);
      return;
    }

    const refs = this.hub.doc.getState().references;
    if (refs.length === 0) {
      const empty = document.createElement("div");
      empty.className = "pryma-refboard-empty";
      empty.textContent =
        "Add or paste images, then drag them onto the canvas or pasteboard.";
      this.listEl.appendChild(empty);
      return;
    }

    for (let i = refs.length - 1; i >= 0; i--) {
      const ref = refs[i];
      const row = document.createElement("div");
      row.className = "pryma-refboard-item";
      row.dataset.refId = ref.id;
      if (this.editingRefId === ref.id) row.classList.add("is-editing");

      const thumb = document.createElement("img");
      thumb.className = "pryma-refboard-thumb";
      thumb.src = ref.dataUrl;
      thumb.alt = ref.name;
      thumb.draggable = false;

      row.title = ref.placed
        ? "Drag onto canvas/pasteboard to reposition"
        : "Drag onto canvas or pasteboard";

      row.addEventListener("pointerdown", (e) => {
        if (e.button !== 0) return;
        const target = e.target;
        if (target instanceof HTMLElement && target.closest("button, input")) {
          return;
        }
        const startX = e.clientX;
        const startY = e.clientY;
        const onThresholdMove = (mv: PointerEvent) => {
          if (Math.hypot(mv.clientX - startX, mv.clientY - startY) >= 4) {
            cleanup();
            this.beginDragFromPanel(ref, mv);
          }
        };
        const cleanup = () => {
          window.removeEventListener("pointermove", onThresholdMove);
          window.removeEventListener("pointerup", cleanup);
        };
        window.addEventListener("pointermove", onThresholdMove);
        window.addEventListener("pointerup", cleanup);
      });

      const info = document.createElement("div");
      info.className = "pryma-refboard-info";

      const nameEl = document.createElement("div");
      nameEl.className = "pryma-refboard-name";
      nameEl.textContent = ref.name;
      nameEl.title = "Double-click to rename";
      nameEl.addEventListener("dblclick", () => this.startInlineRename(ref, nameEl));

      const metaEl = document.createElement("div");
      metaEl.className = "pryma-refboard-meta";
      metaEl.textContent = ref.placed
        ? `${Math.round(ref.width)}×${Math.round(ref.height)} • ${ref.opacity}%`
        : `${ref.naturalWidth}×${ref.naturalHeight} (in list)`;

      info.append(nameEl, metaEl);

      const actions = document.createElement("div");
      actions.className = "pryma-refboard-actions";

      if (ref.placed) {
        const visBtn = document.createElement("button");
        visBtn.type = "button";
        visBtn.className = "pryma-btn-compact pryma-refboard-icon-btn";
        setIcon(visBtn, ref.visible ? "eyeOpen" : "eyeSlash", { strokeWidth: 1.75 });
        visBtn.title = ref.visible ? "Hide reference" : "Show reference";
        visBtn.addEventListener("click", () => {
          ref.visible = !ref.visible;
          this.hub.events.emit("refboard:changed", {});
        });

        const editBtn = document.createElement("button");
        editBtn.type = "button";
        editBtn.className = `pryma-btn-compact pryma-refboard-icon-btn ${
          this.editingRefId === ref.id ? "is-active" : ""
        }`;
        setIcon(editBtn, "edit", { strokeWidth: 1.75 });
        editBtn.title = "Edit Transform & Opacity";
        editBtn.addEventListener("click", () => {
          if (this.editingRefId === ref.id) {
            this.commitEdit();
          } else {
            this.startEdit(ref.id);
          }
        });

        actions.append(visBtn, editBtn);
      }

      const menuBtn = document.createElement("button");
      menuBtn.type = "button";
      menuBtn.className = "pryma-btn-compact pryma-refboard-icon-btn";
      menuBtn.textContent = "⋯";
      menuBtn.title = "Reference actions";
      menuBtn.addEventListener("click", (e) => {
        e.stopPropagation();
        const r = menuBtn.getBoundingClientRect();
        this.openRowContextMenu(ref, r.right, r.bottom + 4, nameEl);
      });
      actions.appendChild(menuBtn);

      row.addEventListener("contextmenu", (e) => {
        e.preventDefault();
        e.stopPropagation();
        this.openRowContextMenu(ref, e.clientX, e.clientY, nameEl);
      });

      row.append(thumb, info, actions);
      this.listEl.appendChild(row);
    }
  }

  private beginDragFromPanel(ref: ReferenceItem, startEvent: PointerEvent): void {
    const ghost = document.createElement("img");
    ghost.src = ref.dataUrl;
    ghost.className = "pryma-refboard-drag-ghost";
    const positionGhost = (clientX: number, clientY: number) => {
      const offsetX = this.hub.handedness === "left" ? 12 : -12;
      ghost.style.left = `${clientX + offsetX}px`;
      ghost.style.top = `${clientY + 12}px`;
      ghost.style.transform =
        this.hub.handedness === "left" ? "none" : "translateX(-100%)";
    };
    positionGhost(startEvent.clientX, startEvent.clientY);
    document.body.appendChild(ghost);

    let dropTargetId: string | null = null;
    let dropPos: "above" | "below" | null = null;

    const clearDropHighlights = () => {
      const items = this.listEl.querySelectorAll(".pryma-refboard-item");
      for (const item of items) {
        item.classList.remove("is-drop-above", "is-drop-below");
      }
    };

    const onMove = (ev: PointerEvent) => {
      positionGhost(ev.clientX, ev.clientY);

      clearDropHighlights();
      dropTargetId = null;
      dropPos = null;

      const listRect = this.listEl.getBoundingClientRect();
      if (
        ev.clientX >= listRect.left &&
        ev.clientX <= listRect.right &&
        ev.clientY >= listRect.top &&
        ev.clientY <= listRect.bottom
      ) {
        const items = this.listEl.querySelectorAll<HTMLElement>(".pryma-refboard-item");
        for (const item of items) {
          const r = item.getBoundingClientRect();
          if (ev.clientY >= r.top && ev.clientY <= r.bottom) {
            const id = item.dataset.refId;
            if (id && id !== ref.id) {
              dropTargetId = id;
              dropPos = ev.clientY < r.top + r.height / 2 ? "above" : "below";
              item.classList.add(
                dropPos === "above" ? "is-drop-above" : "is-drop-below"
              );
            }
            break;
          }
        }
      }
      ghost.style.opacity = dropTargetId ? "0.45" : "0.9";
    };

    const onUp = (ev: PointerEvent) => {
      window.removeEventListener("pointermove", onMove);
      window.removeEventListener("pointerup", onUp);
      clearDropHighlights();
      ghost.remove();

      if (dropTargetId && dropPos) {
        const current = [...this.hub.doc.getState().references];
        const fromIdx = current.findIndex((r) => r.id === ref.id);
        if (fromIdx >= 0) {
          const [moved] = current.splice(fromIdx, 1);
          const toIdx = current.findIndex((r) => r.id === dropTargetId);
          if (toIdx >= 0) {
            // List is rendered top-to-bottom in reverse of `references` array:
            // "above" in UI = higher Z-order = after target in array (toIdx + 1)
            const insertIdx = dropPos === "above" ? toIdx + 1 : toIdx;
            current.splice(insertIdx, 0, moved);
            this.hub.doc.setReferences(current);
          }
        }
        return;
      }

      const vpRect = this.hub.ui.viewport.getBoundingClientRect();
      if (
        ev.clientX >= vpRect.left &&
        ev.clientX <= vpRect.right &&
        ev.clientY >= vpRect.top &&
        ev.clientY <= vpRect.bottom
      ) {
        const { panX, panY, zoom, flipX, flipY, flipReferences, docWidth, docHeight } = this.viewportTransform;
        const doFlipX = Boolean(flipX && flipReferences !== false);
        const doFlipY = Boolean(flipY && flipReferences !== false);
        const docW = docWidth ?? (this.hub.doc.hasActiveDocument() ? this.hub.doc.getState().width : 0);
        const docH = docHeight ?? (this.hub.doc.hasActiveDocument() ? this.hub.doc.getState().height : 0);
        const rawX = (ev.clientX - vpRect.left - panX) / zoom;
        const rawY = (ev.clientY - vpRect.top - panY) / zoom;
        const docX = doFlipX ? docW - rawX : rawX;
        const docY = doFlipY ? docH - rawY : rawY;

        const snapshotBeforeDrop: ReferenceItem = { ...ref };
        if (!ref.placed) {
          // Place at a compact initial size so the user can scale up as desired
          const targetScreenMax = 176;
          const targetDocMax = Math.max(8, targetScreenMax / zoom);
          const scale = targetDocMax / Math.max(ref.naturalWidth, ref.naturalHeight);
          ref.width = Math.max(2, ref.naturalWidth * scale);
          ref.height = Math.max(2, ref.naturalHeight * scale);
          ref.placed = true;
          ref.visible = true;
        }
        ref.x = docX - ref.width / 2;
        ref.y = docY - ref.height / 2;
        this.hub.events.emit("refboard:changed", {});
        this.startEdit(ref.id, snapshotBeforeDrop);
      }
    };

    window.addEventListener("pointermove", onMove);
    window.addEventListener("pointerup", onUp);
  }

  private startInlineRename(ref: ReferenceItem, nameEl: HTMLElement): void {
    const input = document.createElement("input");
    input.type = "text";
    input.value = ref.name;
    input.className = "pryma-option-input";
    input.style.width = "100%";

    const commit = () => {
      const next = input.value.trim();
      if (next) ref.name = next;
      this.hub.events.emit("refboard:changed", {});
    };

    input.addEventListener("keydown", (e) => {
      if (e.key === "Enter") {
        e.preventDefault();
        commit();
      } else if (e.key === "Escape") {
        e.preventDefault();
        this.renderList();
      }
    });
    input.addEventListener("blur", commit);
    nameEl.replaceWith(input);
    input.focus();
    input.select();
  }

  private openRowContextMenu(
    ref: ReferenceItem,
    clientX: number,
    clientY: number,
    nameEl: HTMLElement
  ): void {
    this.closeContextMenu();
    const menu = document.createElement("div");
    menu.className = "pryma-context-menu";

    const addItem = (label: string, onClick: () => void, danger = false) => {
      const btn = document.createElement("button");
      btn.type = "button";
      btn.className = "pryma-context-item";
      if (danger) btn.style.color = "#fca5a5";
      btn.textContent = label;
      btn.addEventListener("click", () => {
        this.closeContextMenu();
        onClick();
      });
      menu.appendChild(btn);
    };

    if (ref.placed) {
      addItem("Edit Transform", () => this.startEdit(ref.id));
    }
    addItem("Copy", () => {
      copiedRefClipboard = { ...ref };
      preferInternalClipboard = true;
    });
    addItem("Duplicate", () => {
      const refs = [...this.hub.doc.getState().references];
      const dup: ReferenceItem = {
        ...ref,
        id: crypto.randomUUID(),
        name: `${ref.name} copy`,
        x: ref.placed ? ref.x + 6 : ref.x,
        y: ref.placed ? ref.y + 6 : ref.y,
      };
      refs.push(dup);
      this.hub.doc.setReferences(refs);
    });
    if (ref.placed) {
      addItem("Copy to Layers", () => void this.copyRefToLayer(ref));
    }
    addItem("Rename", () => this.startInlineRename(ref, nameEl));

    const div = document.createElement("div");
    div.className = "pryma-context-divider";
    menu.appendChild(div);

    addItem(
      "Delete",
      () => {
        if (this.editingRefId === ref.id) this.cancelEdit();
        const refs = this.hub.doc
          .getState()
          .references.filter((r) => r.id !== ref.id);
        this.hub.doc.setReferences(refs);
      },
      true
    );

    document.body.appendChild(menu);
    const rect = menu.getBoundingClientRect();
    menu.style.left = `${Math.max(8, Math.min(clientX, window.innerWidth - rect.width - 8))}px`;
    menu.style.top = `${Math.max(8, Math.min(clientY, window.innerHeight - rect.height - 8))}px`;

    const onOutside = (ev: PointerEvent) => {
      if (ev.target instanceof Node && !menu.contains(ev.target)) {
        this.closeContextMenu();
      }
    };
    this.contextOutsideHandler = onOutside;
    window.addEventListener("pointerdown", onOutside, true);
    this.contextMenuEl = menu;
  }

  private closeContextMenu(): void {
    if (this.contextOutsideHandler) {
      window.removeEventListener("pointerdown", this.contextOutsideHandler, true);
      this.contextOutsideHandler = null;
    }
    if (this.contextMenuEl) {
      this.contextMenuEl.remove();
      this.contextMenuEl = null;
    }
  }

  private async copyRefToLayer(ref: ReferenceItem): Promise<void> {
    if (!this.hub.doc.hasActiveDocument()) return;
    const state = this.hub.doc.getState();
    const { width: docW, height: docH } = state;

    const img = await new Promise<HTMLImageElement>((resolve, reject) => {
      const el = new Image();
      el.onload = () => resolve(el);
      el.onerror = () => reject(new Error("Failed to decode reference"));
      el.src = ref.dataUrl;
    });

    const canvas = document.createElement("canvas");
    canvas.width = docW;
    canvas.height = docH;
    const ctx = canvas.getContext("2d");
    if (!ctx) return;

    const cx = ref.x + ref.width / 2;
    const cy = ref.y + ref.height / 2;
    ctx.save();
    ctx.translate(cx, cy);
    if (ref.angleDeg !== 0) ctx.rotate((ref.angleDeg * Math.PI) / 180);
    if (ref.skewXDeg !== 0 || ref.skewYDeg !== 0) {
      const shX = Math.tan((ref.skewXDeg * Math.PI) / 180);
      const shY = Math.tan((ref.skewYDeg * Math.PI) / 180);
      ctx.transform(1, shY, shX, 1, 0, 0);
    }
    if (ref.flipX || ref.flipY) ctx.scale(ref.flipX ? -1 : 1, ref.flipY ? -1 : 1);
    ctx.globalAlpha = Math.max(0, Math.min(1, ref.opacity / 100));
    ctx.imageSmoothingEnabled = true;
    ctx.imageSmoothingQuality = "high";
    ctx.drawImage(img, -ref.width / 2, -ref.height / 2, ref.width, ref.height);
    ctx.restore();

    const imgData = ctx.getImageData(0, 0, docW, docH);
    const pixels = new Uint32Array(
      imgData.data.buffer,
      imgData.data.byteOffset,
      docW * docH
    );

    const layer = this.hub.doc.createLayerNode(ref.name, null);
    layer.pixels.set(pixels);
    this.hub.doc.insertNode(layer, null, 0);
  }

  private getEditingRef(): ReferenceItem | undefined {
    if (!this.editingRefId || !this.hub.doc.hasActiveDocument()) return undefined;
    return this.hub.doc
      .getState()
      .references.find((r) => r.id === this.editingRefId);
  }

  private startEdit(refId: string, overrideSnapshot?: ReferenceItem): void {
    if (this.editingRefId && this.editingRefId !== refId) {
      this.commitEdit();
    }
    const ref = this.hub.doc.getState().references.find((r) => r.id === refId);
    if (!ref || !ref.placed) return;

    this.editingRefId = refId;
    this.editSnapshot = overrideSnapshot ? { ...overrideSnapshot } : { ...ref };
    this.localHistory = [{ ...ref }];
    this.localHistoryIdx = 0;
    this.hoverCursor = "default";
    this.hudEl.style.display = "flex";
    this.syncHudAndEmit();
    this.renderList();
  }

  private pushLocalHistory(ref: ReferenceItem): void {
    const prev = this.localHistory[this.localHistoryIdx];
    if (
      prev &&
      prev.x === ref.x &&
      prev.y === ref.y &&
      prev.width === ref.width &&
      prev.height === ref.height &&
      prev.angleDeg === ref.angleDeg &&
      prev.skewXDeg === ref.skewXDeg &&
      prev.skewYDeg === ref.skewYDeg &&
      prev.flipX === ref.flipX &&
      prev.flipY === ref.flipY &&
      prev.opacity === ref.opacity
    ) {
      return;
    }
    this.localHistory = this.localHistory.slice(0, this.localHistoryIdx + 1);
    this.localHistory.push({ ...ref });
    this.localHistoryIdx = this.localHistory.length - 1;
  }

  private undoLocalHistory(): void {
    if (this.localHistoryIdx <= 0) return;
    const ref = this.getEditingRef();
    if (!ref) return;
    this.localHistoryIdx--;
    Object.assign(ref, this.localHistory[this.localHistoryIdx]);
    this.syncHudAndEmit();
  }

  private redoLocalHistory(): void {
    if (this.localHistoryIdx + 1 >= this.localHistory.length) return;
    const ref = this.getEditingRef();
    if (!ref) return;
    this.localHistoryIdx++;
    Object.assign(ref, this.localHistory[this.localHistoryIdx]);
    this.syncHudAndEmit();
  }

  private commitEdit(): void {
    if (!this.editingRefId) return;
    this.editingRefId = null;
    this.editSnapshot = null;
    this.localHistory = [];
    this.localHistoryIdx = -1;
    this.dragState = null;
    this.hudEl.style.display = "none";
    this.emitTransformState();
    this.hub.events.emit("refboard:changed", {});
  }

  private cancelEdit(): void {
    if (!this.editingRefId) return;
    const ref = this.getEditingRef();
    if (ref && this.editSnapshot) {
      Object.assign(ref, this.editSnapshot);
    }
    this.editingRefId = null;
    this.editSnapshot = null;
    this.localHistory = [];
    this.localHistoryIdx = -1;
    this.dragState = null;
    this.hudEl.style.display = "none";
    this.emitTransformState();
    this.hub.events.emit("refboard:changed", {});
  }

  private syncHudAndEmit(): void {
    const ref = this.getEditingRef();
    if (ref) {
      this.xInput.value = String(Math.round(ref.x * 10) / 10);
      this.yInput.value = String(Math.round(ref.y * 10) / 10);
      this.wInput.value = String(Math.round(ref.width * 10) / 10);
      this.hInput.value = String(Math.round(ref.height * 10) / 10);
      this.angleInput.value = String(Math.round(ref.angleDeg));
      this.opacityInput.value = String(Math.round(ref.opacity));
    }
    this.emitTransformState();
    this.hub.events.emit("refboard:changed", {});
  }

  private emitTransformState(): void {
    const ref = this.getEditingRef();
    const overlay: TransformOverlayState | null = ref
      ? {
          x: ref.x,
          y: ref.y,
          width: ref.width,
          height: ref.height,
          angleDeg: ref.angleDeg,
          skewXDeg: ref.skewXDeg,
          skewYDeg: ref.skewYDeg,
          anchorRatioX: this.anchorRatioX,
          anchorRatioY: this.anchorRatioY,
          cursor: this.dragState
            ? this.cursorForMode(this.dragState.mode)
            : this.hoverCursor,
        }
      : null;
    this.hub.events.emit("refboard:transform-state", {
      active: Boolean(overlay),
      overlay,
      refId: this.editingRefId,
    });
  }

  private docToClient(docX: number, docY: number): { x: number; y: number } {
    const rect = this.hub.ui.viewport.getBoundingClientRect();
    const { panX, panY, zoom, flipX, flipY, flipReferences, docWidth, docHeight } = this.viewportTransform;
    const doFlipX = Boolean(flipX && flipReferences !== false);
    const doFlipY = Boolean(flipY && flipReferences !== false);
    const docW = docWidth ?? (this.hub.doc.hasActiveDocument() ? this.hub.doc.getState().width : 0);
    const docH = docHeight ?? (this.hub.doc.hasActiveDocument() ? this.hub.doc.getState().height : 0);
    const mappedX = doFlipX ? docW - docX : docX;
    const mappedY = doFlipY ? docH - docY : docY;
    return {
      x: rect.left + panX + mappedX * zoom,
      y: rect.top + panY + mappedY * zoom,
    };
  }

  private hitTestEditHandle(
    ref: ReferenceItem,
    clientX: number,
    clientY: number
  ): DragMode | null {
    const cxDoc = ref.x + ref.width / 2;
    const cyDoc = ref.y + ref.height / 2;
    const center = this.docToClient(cxDoc, cyDoc);
    const rad = (ref.angleDeg * Math.PI) / 180;
    const cos = Math.cos(rad);
    const sin = Math.sin(rad);
    const shX = Math.tan((ref.skewXDeg * Math.PI) / 180);
    const shY = Math.tan((ref.skewYDeg * Math.PI) / 180);
    const halfW = (ref.width * this.viewportTransform.zoom) / 2;
    const halfH = (ref.height * this.viewportTransform.zoom) / 2;

    const toScreen = (rx: number, ry: number): [number, number] => {
      const lx = (rx - 0.5) * 2 * halfW;
      const ly = (ry - 0.5) * 2 * halfH;
      const sx = lx + shX * ly;
      const sy = shY * lx + ly;
      return [
        center.x + sx * cos - sy * sin,
        center.y + sx * sin + sy * cos,
      ];
    };

    const outwardHandle = (
      base: [number, number],
      lxOut: number,
      lyOut: number,
      dist: number
    ): [number, number] => {
      const pOut = toScreen(lxOut, lyOut);
      const dx = pOut[0] - base[0];
      const dy = pOut[1] - base[1];
      const len = Math.hypot(dx, dy) || 1;
      return [base[0] + (dx / len) * dist, base[1] + (dy / len) * dist];
    };

    const sPt = toScreen(0.5, 1);
    const skewBottomPt = outwardHandle(sPt, 0.5, 1.2, BADGE_DIST_PX);
    if (Math.hypot(clientX - skewBottomPt[0], clientY - skewBottomPt[1]) <= BADGE_HIT_PX) {
      return "skew-x";
    }

    const ePt = toScreen(1, 0.5);
    const skewRightPt = outwardHandle(ePt, 1.2, 0.5, BADGE_DIST_PX);
    if (Math.hypot(clientX - skewRightPt[0], clientY - skewRightPt[1]) <= BADGE_HIT_PX) {
      return "skew-y";
    }

    const nPt = toScreen(0.5, 0);
    const rotPt = outwardHandle(nPt, 0.5, -0.2, BADGE_DIST_PX);
    if (Math.hypot(clientX - rotPt[0], clientY - rotPt[1]) <= BADGE_HIT_PX) {
      return "rotate";
    }

    for (const h of SCALE_HANDLES) {
      const pt = toScreen(h.rx, h.ry);
      if (Math.hypot(clientX - pt[0], clientY - pt[1]) <= HANDLE_HIT_PX) {
        return h.mode;
      }
    }

    const dx = clientX - center.x;
    const dy = clientY - center.y;
    const unrotX = dx * cos + dy * sin;
    const unrotY = -dx * sin + dy * cos;
    const det = 1 - shX * shY;
    if (Math.abs(det) > 1e-4) {
      const lx = (unrotX - shX * unrotY) / det;
      const ly = (-shY * unrotX + unrotY) / det;
      if (Math.abs(lx) <= halfW && Math.abs(ly) <= halfH) {
        return "move";
      }
    }
    return null;
  }

  private cursorForMode(mode: DragMode): string {
    if (mode === "move") return CURSOR_MOVE;
    if (mode === "rotate") return CURSOR_ROTATE;
    if (mode === "skew-x") return CURSOR_EW_RESIZE;
    if (mode === "skew-y") return CURSOR_NS_RESIZE;
    return SCALE_HANDLES.find((h) => h.mode === mode)?.cursor ?? "default";
  }

  private applyDragTransform(ref: ReferenceItem, e: PointerEvent): void {
    const ds = this.dragState;
    if (!ds) return;
    const { zoom } = this.viewportTransform;
    const orig = ds.orig;

    if (ds.mode === "move") {
      ref.x = orig.x + (e.clientX - ds.startClientX) / zoom;
      ref.y = orig.y + (e.clientY - ds.startClientY) / zoom;
      return;
    }

    if (ds.mode === "rotate") {
      const center = this.docToClient(
        orig.x + orig.width / 2,
        orig.y + orig.height / 2
      );
      const curRad = Math.atan2(e.clientY - center.y, e.clientX - center.x);
      let deg = orig.angleDeg + ((curRad - ds.startAngleRad) * 180) / Math.PI;
      if (e.shiftKey) {
        deg = Math.round(deg / 15) * 15;
      }
      ref.angleDeg = ((deg % 360) + 360) % 360;
      return;
    }

    if (ds.mode === "skew-x" || ds.mode === "skew-y") {
      const rad = (orig.angleDeg * Math.PI) / 180;
      const cos = Math.cos(rad);
      const sin = Math.sin(rad);
      const ddx = (e.clientX - ds.startClientX) / zoom;
      const ddy = (e.clientY - ds.startClientY) / zoom;
      const localDx = ddx * cos + ddy * sin;
      const localDy = -ddx * sin + ddy * cos;

      if (ds.mode === "skew-x") {
        const lever = Math.max(4, orig.height / 2);
        const nextTan = Math.tan((orig.skewXDeg * Math.PI) / 180) + localDx / lever;
        const deg = (Math.atan(nextTan) * 180) / Math.PI;
        ref.skewXDeg = Math.max(-75, Math.min(75, Math.round(deg * 10) / 10));
      } else {
        const lever = Math.max(4, orig.width / 2);
        const nextTan = Math.tan((orig.skewYDeg * Math.PI) / 180) + localDy / lever;
        const deg = (Math.atan(nextTan) * 180) / Math.PI;
        ref.skewYDeg = Math.max(-75, Math.min(75, Math.round(deg * 10) / 10));
      }
      return;
    }

    // Scale in local rotated space
    const rad = (orig.angleDeg * Math.PI) / 180;
    const cos = Math.cos(rad);
    const sin = Math.sin(rad);
    const ddx = (e.clientX - ds.startClientX) / zoom;
    const ddy = (e.clientY - ds.startClientY) / zoom;
    const localDx = ddx * cos + ddy * sin;
    const localDy = -ddx * sin + ddy * cos;

    const h = SCALE_HANDLES.find((item) => item.mode === ds.mode);
    if (!h) return;

    let nextW = orig.width;
    let nextH = orig.height;
    let shiftLocalX = 0;
    let shiftLocalY = 0;

    if (h.rx === 0) {
      nextW = Math.max(2, orig.width - localDx);
      shiftLocalX = (orig.width - nextW) / 2;
    } else if (h.rx === 1) {
      nextW = Math.max(2, orig.width + localDx);
      shiftLocalX = (nextW - orig.width) / 2;
    }

    if (h.ry === 0) {
      nextH = Math.max(2, orig.height - localDy);
      shiftLocalY = (orig.height - nextH) / 2;
    } else if (h.ry === 1) {
      nextH = Math.max(2, orig.height + localDy);
      shiftLocalY = (nextH - orig.height) / 2;
    }

    if (e.shiftKey && orig.width > 0 && orig.height > 0) {
      const aspect = orig.width / orig.height;
      if (h.rx !== 0.5 && h.ry !== 0.5) {
        if (Math.abs(nextW - orig.width) / orig.width > Math.abs(nextH - orig.height) / orig.height) {
          nextH = Math.max(2, nextW / aspect);
          shiftLocalY = h.ry === 0 ? (orig.height - nextH) / 2 : (nextH - orig.height) / 2;
        } else {
          nextW = Math.max(2, nextH * aspect);
          shiftLocalX = h.rx === 0 ? (orig.width - nextW) / 2 : (nextW - orig.width) / 2;
        }
      }
    }

    const worldShiftX = shiftLocalX * cos - shiftLocalY * sin;
    const worldShiftY = shiftLocalX * sin + shiftLocalY * cos;

    ref.width = nextW;
    ref.height = nextH;
    ref.x = orig.x + (orig.width - nextW) / 2 + worldShiftX;
    ref.y = orig.y + (orig.height - nextH) / 2 + worldShiftY;
  }
}
