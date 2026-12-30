import {
  attachLabelScrub,
  buildUnifiedSelectionBuffer,
  cloneSelectionLayerMasks,
  cloneSelectionOverscan,
  cloneShapeLayerData,
  cloneTextLayerData,
  createAnchorPicker,
  CURSOR_CROSSHAIR,
  CURSOR_EW_RESIZE,
  CURSOR_MOVE,
  CURSOR_NESW_RESIZE,
  CURSOR_NS_RESIZE,
  CURSOR_NWSE_RESIZE,
  extractSelectionWindowFromUnified,
  isInputFocused,
  rasterizeShapeLayerData,
  rasterizeTextLayerData,
  setIcon,
  translateShapeLayerData,
  translateTextLayerData,
  type AnchorPickerHandle,
  type Command,
  type CropOverlayState,
  type DocumentNode,
  type GuideLine,
  type LayerNode,
  type LayerOverscan,
  type LayerSelectionMask,
  type PrymaHub,
  type PrymaModule,
  type Rect,
  type ShapeLayerData,
  type TextLayerData,
  type ToolId,
  type ViewportPointerPayload,
  type ViewportTransform,
} from "../../core";

type CropHandleId = "nw" | "n" | "ne" | "e" | "se" | "s" | "sw" | "w";

type CropDragMode =
  | { kind: "move"; startX: number; startY: number; origRect: Rect }
  | { kind: "resize"; handle: CropHandleId; origRect: Rect }
  | { kind: "draw"; startX: number; startY: number };

interface LayerCropSnapshot {
  layer: LayerNode;
  prevPixels: Uint32Array;
  prevOverscan: LayerOverscan | undefined;
  prevShape?: ShapeLayerData;
  prevText?: TextLayerData;
  nextPixels: Uint32Array;
  nextOverscan: LayerOverscan | undefined;
  nextShape?: ShapeLayerData;
  nextText?: TextLayerData;
}

interface CropHistoryEntry {
  rect: Rect | null;
  anchorDocX: number;
  anchorDocY: number;
}

/**
 * Non-destructive Crop module (`C`):
 * - Activating Crop (`C`) immediately opens the editable crop frame (from current selection bounds if any, or full canvas).
 * - Pressing `Escape` clears the frame to allow drawing a custom crop rectangle; a second `Escape` exits Crop.
 * - Cropping smaller preserves off-canvas pixels in `layer.overscan` so expanding later restores them non-destructively.
 */
export class CropModule implements PrymaModule {
  readonly id = "mod-crop";

  private hub!: PrymaHub;
  private active = false;
  private rect: Rect | null = null;
  private drag: CropDragMode | null = null;
  private prevTool: ToolId = "pencil";
  private activeTool: ToolId = "pencil";
  private anchorX = 0.5;
  private anchorY = 0.5;
  private anchorDocX = 0;
  private anchorDocY = 0;
  private localHistory: CropHistoryEntry[] = [];
  private localHistoryIndex = -1;
  private transform: ViewportTransform = {
    panX: 0,
    panY: 0,
    zoom: 1,
    viewWidth: 0,
    viewHeight: 0,
  };

  private optionsEl!: HTMLElement;
  private widthInput!: HTMLInputElement;
  private heightInput!: HTMLInputElement;
  private aspectLinkBtn!: HTMLButtonElement;
  private aspectLocked = false;
  private aspectRatio = 1;
  private sizeEditBefore: {
    rect: Rect | null;
    anchorDocX: number;
    anchorDocY: number;
  } | null = null;
  private revertingSizeEdit = false;
  private anchorPicker!: AnchorPickerHandle;

  private readonly unsubscribers: Array<() => void> = [];

  init(hub: PrymaHub): void {
    this.hub = hub;
    this.mountOptionsUI();
    this.bindEvents();
  }

  dispose(): void {
    this.deactivate(false);
    for (const unsub of this.unsubscribers) {
      unsub();
    }
    this.unsubscribers.length = 0;
    this.optionsEl.remove();
  }

  private mountOptionsUI(): void {
    this.optionsEl = document.createElement("div");
    this.optionsEl.className = "pryma-transform-hud pryma-crop-options";
    this.optionsEl.style.display = "none";
    this.optionsEl.addEventListener("pointerdown", (e) => e.stopPropagation());
    this.optionsEl.addEventListener("contextmenu", (e) => {
      e.preventDefault();
      e.stopPropagation();
    });

    this.anchorPicker = createAnchorPicker({
      initialX: this.anchorX,
      initialY: this.anchorY,
      title: "Crop anchor preset",
      onChange: (ax, ay) => {
        this.anchorX = ax;
        this.anchorY = ay;
        this.syncAnchorDocFromRect();
      },
    });

    const captureSizeBefore = () => {
      if (this.sizeEditBefore) return;
      this.sizeEditBefore = {
        rect: this.rect ? { ...this.rect } : null,
        anchorDocX: this.anchorDocX,
        anchorDocY: this.anchorDocY,
      };
    };
    const clearSizeBefore = () => {
      if (this.revertingSizeEdit) return;
      this.sizeEditBefore = null;
    };

    const wLabel = document.createElement("label");
    wLabel.className = "pryma-option-group";
    const wSpan = document.createElement("span");
    wSpan.textContent = "W:";
    this.widthInput = document.createElement("input");
    this.widthInput.type = "number";
    this.widthInput.min = "1";
    this.widthInput.max = "4096";
    this.widthInput.className = "pryma-input-compact pryma-crop-num-input";
    this.widthInput.addEventListener("focus", captureSizeBefore);
    this.widthInput.addEventListener("blur", clearSizeBefore);
    this.widthInput.addEventListener("input", () => this.onSizeInputChange("w", false));
    this.widthInput.addEventListener("change", () => this.onSizeInputChange("w", true));
    attachLabelScrub(wSpan, this.widthInput, { dispatchChangeLive: true });
    wLabel.append(wSpan, this.widthInput);

    this.aspectLinkBtn = document.createElement("button");
    this.aspectLinkBtn.type = "button";
    this.aspectLinkBtn.className = "pryma-option-btn pryma-transform-link-btn";
    this.aspectLinkBtn.title = "Lock current aspect ratio";
    setIcon(this.aspectLinkBtn, "unlink");
    this.aspectLinkBtn.addEventListener("click", () => {
      this.aspectLocked = !this.aspectLocked;
      if (this.aspectLocked) {
        const base = this.rect ?? this.getDocFallbackRect();
        this.aspectRatio = base.w / Math.max(1e-6, base.h);
      }
      this.syncAspectLinkBtn();
    });

    const hLabel = document.createElement("label");
    hLabel.className = "pryma-option-group";
    const hSpan = document.createElement("span");
    hSpan.textContent = "H:";
    this.heightInput = document.createElement("input");
    this.heightInput.type = "number";
    this.heightInput.min = "1";
    this.heightInput.max = "4096";
    this.heightInput.className = "pryma-input-compact pryma-crop-num-input";
    this.heightInput.addEventListener("focus", captureSizeBefore);
    this.heightInput.addEventListener("blur", clearSizeBefore);
    this.heightInput.addEventListener("input", () => this.onSizeInputChange("h", false));
    this.heightInput.addEventListener("change", () => this.onSizeInputChange("h", true));
    attachLabelScrub(hSpan, this.heightInput, { dispatchChangeLive: true });
    hLabel.append(hSpan, this.heightInput);

    const applyBtn = document.createElement("button");
    applyBtn.type = "button";
    applyBtn.className = "pryma-option-btn is-active";
    applyBtn.textContent = "✓ Apply";
    applyBtn.title = "Apply Non-Destructive Crop (Enter)";
    applyBtn.addEventListener("click", () => this.commitCrop());

    const cancelBtn = document.createElement("button");
    cancelBtn.type = "button";
    cancelBtn.className = "pryma-option-btn";
    cancelBtn.textContent = "✕ Cancel";
    cancelBtn.title = "Cancel Crop (Esc)";
    cancelBtn.addEventListener("click", () => this.cancelAndExit());

    this.optionsEl.append(
      this.anchorPicker.element,
      wLabel,
      this.aspectLinkBtn,
      hLabel,
      applyBtn,
      cancelBtn
    );
    this.hub.ui.viewport.appendChild(this.optionsEl);
  }

  private bindEvents(): void {
    this.unsubscribers.push(
      this.hub.events.on("viewport:transform", (t) => {
        this.transform = t;
      }),
      this.hub.events.on("tool:changed", ({ toolId, temporary }) => {
        if (temporary) return;
        if (toolId === "crop") {
          if (this.activeTool !== "crop") {
            this.prevTool = this.activeTool;
          }
          this.activeTool = "crop";
          this.activate();
        } else {
          this.activeTool = toolId;
          if (this.active) {
            this.deactivate(false);
          }
        }
      }),
      this.hub.events.on("document:created", () => {
        if (this.active) {
          this.initCropRectFromDoc();
          this.syncOptionsUI();
          this.emitState();
        }
      }),
      this.hub.events.on("crop:apply-rect", ({ rect, label }) => {
        this.applyCropRect(rect, label);
      }),
      this.hub.events.on("viewport:pointerdown", (e) => this.onPointerDown(e)),
      this.hub.events.on("viewport:pointermove", (e) => this.onPointerMove(e)),
      this.hub.events.on("viewport:pointerup", (e) => this.onPointerUp(e))
    );

    const onKeyDown = (e: KeyboardEvent) => {
      if (!this.active || !this.hub.doc.hasActiveDocument()) return;
      if (isInputFocused(e.target)) {
        if (e.key === "Enter") {
          e.preventDefault();
          (e.target as HTMLElement).blur();
          this.commitCrop();
        } else if (e.key === "Escape") {
          e.preventDefault();
          e.stopPropagation();
          if (
            (e.target === this.widthInput || e.target === this.heightInput) &&
            this.sizeEditBefore
          ) {
            this.rect = this.sizeEditBefore.rect
              ? { ...this.sizeEditBefore.rect }
              : null;
            this.anchorDocX = this.sizeEditBefore.anchorDocX;
            this.anchorDocY = this.sizeEditBefore.anchorDocY;
            this.revertingSizeEdit = true;
            try {
              (e.target as HTMLElement).blur();
            } finally {
              this.revertingSizeEdit = false;
              this.sizeEditBefore = null;
            }
            this.syncOptionsUI();
            this.emitState();
            return;
          }
          (e.target as HTMLElement).blur();
        }
        return;
      }

      if ((e.metaKey || e.ctrlKey) && !e.altKey && e.code === "KeyZ") {
        e.preventDefault();
        e.stopPropagation();
        if (e.shiftKey) {
          this.redoLocal();
        } else {
          this.undoLocal();
        }
        return;
      }

      if (e.key === "Enter") {
        e.preventDefault();
        this.commitCrop();
      } else if (e.key === "Escape") {
        e.preventDefault();
        if (this.rect !== null) {
          // Clear frame so user can drag-draw a custom crop rectangle
          this.rect = null;
          this.drag = null;
          this.syncAnchorDocFromRect();
          this.pushLocalHistory();
          this.syncOptionsUI();
          this.emitState(CURSOR_CROSSHAIR);
        } else {
          this.cancelAndExit();
        }
      }
    };

    window.addEventListener("keydown", onKeyDown, true);
    this.unsubscribers.push(() => {
      window.removeEventListener("keydown", onKeyDown, true);
    });
  }

  private activate(): void {
    if (!this.hub.doc.hasActiveDocument()) return;
    this.active = true;
    this.drag = null;
    this.initCropRectFromDoc();
    this.localHistory = [
      {
        rect: this.rect ? { ...this.rect } : null,
        anchorDocX: this.anchorDocX,
        anchorDocY: this.anchorDocY,
      },
    ];
    this.localHistoryIndex = 0;
    this.optionsEl.style.display = "flex";
    this.syncOptionsUI();
    this.emitState(CURSOR_CROSSHAIR);
  }

  private deactivate(switchTool: boolean): void {
    this.active = false;
    this.rect = null;
    this.drag = null;
    this.localHistory = [];
    this.localHistoryIndex = -1;
    this.anchorPicker.close();
    this.optionsEl.style.display = "none";
    this.emitState();
    if (switchTool && this.activeTool === "crop") {
      const target = this.prevTool === "crop" ? "pencil" : this.prevTool;
      this.hub.events.emit("tool:select", { toolId: target });
    }
  }

  private cancelAndExit(): void {
    this.deactivate(true);
  }

  private getDocFallbackRect(): Rect {
    const state = this.hub.doc.getState();
    return { x: 0, y: 0, w: state.width, h: state.height };
  }

  /**
   * Captures the exact floating-point anchor coordinate from the current crop
   * rectangle so intermediate typing/scrubbing steps never accumulate rounding drift.
   */
  private syncAnchorDocFromRect(): void {
    const r = this.rect ?? this.getDocFallbackRect();
    this.anchorDocX = r.x + r.w * this.anchorX;
    this.anchorDocY = r.y + r.h * this.anchorY;
  }

  private initCropRectFromDoc(): void {
    const state = this.hub.doc.getState();
    if (state.hasSelection && state.selectionBounds) {
      this.rect = { ...state.selectionBounds };
    } else {
      this.rect = { x: 0, y: 0, w: state.width, h: state.height };
    }
    this.syncAnchorDocFromRect();
  }

  private syncAspectLinkBtn(): void {
    this.aspectLinkBtn.classList.toggle("is-active", this.aspectLocked);
    setIcon(this.aspectLinkBtn, this.aspectLocked ? "link" : "unlink");
    this.aspectLinkBtn.title = this.aspectLocked
      ? "Unlock aspect ratio"
      : "Lock current aspect ratio";
  }

  private onSizeInputChange(axis: "w" | "h", commit = true): void {
    if (!this.active || this.revertingSizeEdit) return;
    const base = this.rect ?? this.getDocFallbackRect();
    const parsedW = Number.parseInt(this.widthInput.value, 10);
    const parsedH = Number.parseInt(this.heightInput.value, 10);
    if (axis === "w" && !commit && (!Number.isFinite(parsedW) || parsedW < 1)) {
      return;
    }
    if (axis === "h" && !commit && (!Number.isFinite(parsedH) || parsedH < 1)) {
      return;
    }
    let nextW = Math.max(
      1,
      Math.min(4096, Number.isFinite(parsedW) ? parsedW : base.w)
    );
    let nextH = Math.max(
      1,
      Math.min(4096, Number.isFinite(parsedH) ? parsedH : base.h)
    );
    if (this.aspectLocked && this.aspectRatio > 0) {
      if (axis === "w") {
        nextH = Math.max(1, Math.min(4096, Math.round(nextW / this.aspectRatio)));
        this.heightInput.value = String(nextH);
      } else {
        nextW = Math.max(1, Math.min(4096, Math.round(nextH * this.aspectRatio)));
        this.widthInput.value = String(nextW);
      }
    }
    const nextX = Math.round(this.anchorDocX - nextW * this.anchorX) || 0;
    const nextY = Math.round(this.anchorDocY - nextH * this.anchorY) || 0;
    this.rect = { x: nextX, y: nextY, w: nextW, h: nextH };
    if (commit) {
      this.sizeEditBefore = {
        rect: { ...this.rect },
        anchorDocX: this.anchorDocX,
        anchorDocY: this.anchorDocY,
      };
      this.pushLocalHistory();
      this.syncOptionsUI();
    }
    this.emitState();
  }

  private syncOptionsUI(): void {
    this.anchorPicker.setAnchor(this.anchorX, this.anchorY);
    if (this.rect) {
      this.widthInput.value = String(this.rect.w);
      this.heightInput.value = String(this.rect.h);
    } else {
      this.widthInput.value = "";
      this.heightInput.value = "";
    }
  }

  private onPointerDown(e: ViewportPointerPayload): void {
    if (!this.active || e.button !== 0 || !this.hub.doc.hasActiveDocument()) return;

    const px = Math.floor(e.x);
    const py = Math.floor(e.y);

    if (!this.rect) {
      this.drag = { kind: "draw", startX: px, startY: py };
      this.rect = { x: px, y: py, w: 1, h: 1 };
      this.syncAnchorDocFromRect();
      this.syncOptionsUI();
      this.emitState(CURSOR_CROSSHAIR);
      return;
    }

    const handle = this.hitTestHandle(e.clientX, e.clientY, this.rect);
    if (handle) {
      this.drag = {
        kind: "resize",
        handle,
        origRect: { ...this.rect },
      };
      this.emitState(this.cursorForHandle(handle));
      return;
    }

    if (this.isInsideRect(e.x, e.y, this.rect)) {
      this.drag = {
        kind: "move",
        startX: px,
        startY: py,
        origRect: { ...this.rect },
      };
      this.emitState(CURSOR_MOVE);
      return;
    }

    // Dragging outside existing crop rect starts drawing a new crop rectangle
    this.drag = { kind: "draw", startX: px, startY: py };
    this.rect = { x: px, y: py, w: 1, h: 1 };
    this.syncAnchorDocFromRect();
    this.syncOptionsUI();
    this.emitState(CURSOR_CROSSHAIR);
  }

  private onPointerMove(e: ViewportPointerPayload): void {
    if (!this.active || !this.hub.doc.hasActiveDocument()) return;

    if (!this.drag) {
      if (!this.rect) {
        this.emitState(CURSOR_CROSSHAIR);
        return;
      }
      const handle = this.hitTestHandle(e.clientX, e.clientY, this.rect);
      if (handle) {
        this.emitState(this.cursorForHandle(handle));
      } else if (this.isInsideRect(e.x, e.y, this.rect)) {
        this.emitState(CURSOR_MOVE);
      } else {
        this.emitState(CURSOR_CROSSHAIR);
      }
      return;
    }

    const px = Math.floor(e.x);
    const py = Math.floor(e.y);

    if (this.drag.kind === "draw") {
      const x0 = Math.min(this.drag.startX, px);
      const y0 = Math.min(this.drag.startY, py);
      const x1 = Math.max(this.drag.startX, px) + 1;
      const y1 = Math.max(this.drag.startY, py) + 1;
      this.rect = {
        x: x0,
        y: y0,
        w: Math.max(1, x1 - x0),
        h: Math.max(1, y1 - y0),
      };
      this.syncAnchorDocFromRect();
      this.syncOptionsUI();
      this.emitState(CURSOR_CROSSHAIR);
      return;
    }

    if (this.drag.kind === "move") {
      const dx = px - this.drag.startX;
      const dy = py - this.drag.startY;
      this.rect = {
        ...this.drag.origRect,
        x: this.drag.origRect.x + dx,
        y: this.drag.origRect.y + dy,
      };
      this.syncAnchorDocFromRect();
      this.syncOptionsUI();
      this.emitState(CURSOR_MOVE);
      return;
    }

    if (this.drag.kind === "resize") {
      const r = { ...this.drag.origRect };
      const right = r.x + r.w;
      const bottom = r.y + r.h;
      const h = this.drag.handle;

      if (h.includes("w")) {
        const nextX = Math.min(right - 1, Math.round(e.x));
        r.w = right - nextX;
        r.x = nextX;
      } else if (h.includes("e")) {
        r.w = Math.max(1, Math.round(e.x) - r.x);
      }

      if (h.includes("n")) {
        const nextY = Math.min(bottom - 1, Math.round(e.y));
        r.h = bottom - nextY;
        r.y = nextY;
      } else if (h.includes("s")) {
        r.h = Math.max(1, Math.round(e.y) - r.y);
      }

      this.rect = r;
      this.syncAnchorDocFromRect();
      this.syncOptionsUI();
      this.emitState(this.cursorForHandle(h));
    }
  }

  private onPointerUp(e: ViewportPointerPayload): void {
    if (!this.active || !this.drag) return;
    this.drag = null;
    this.syncAnchorDocFromRect();
    this.pushLocalHistory();
    if (!this.rect) {
      this.emitState(CURSOR_CROSSHAIR);
      return;
    }
    const handle = this.hitTestHandle(e.clientX, e.clientY, this.rect);
    if (handle) {
      this.emitState(this.cursorForHandle(handle));
    } else if (this.isInsideRect(e.x, e.y, this.rect)) {
      this.emitState(CURSOR_MOVE);
    } else {
      this.emitState(CURSOR_CROSSHAIR);
    }
  }

  private pushLocalHistory(): void {
    const snap = this.rect ? { ...this.rect } : null;
    const cur = this.localHistory[this.localHistoryIndex]?.rect ?? null;
    const same =
      (cur === null && snap === null) ||
      (cur !== null &&
        snap !== null &&
        cur.x === snap.x &&
        cur.y === snap.y &&
        cur.w === snap.w &&
        cur.h === snap.h);
    if (same) return;

    this.localHistory = this.localHistory.slice(0, this.localHistoryIndex + 1);
    this.localHistory.push({
      rect: snap,
      anchorDocX: this.anchorDocX,
      anchorDocY: this.anchorDocY,
    });
    this.localHistoryIndex = this.localHistory.length - 1;
  }

  private undoLocal(): void {
    if (this.localHistoryIndex <= 0) return;
    this.localHistoryIndex--;
    const entry = this.localHistory[this.localHistoryIndex];
    this.rect = entry.rect ? { ...entry.rect } : null;
    this.anchorDocX = entry.anchorDocX;
    this.anchorDocY = entry.anchorDocY;
    this.syncOptionsUI();
    this.emitState(CURSOR_CROSSHAIR);
  }

  private redoLocal(): void {
    if (this.localHistoryIndex >= this.localHistory.length - 1) return;
    this.localHistoryIndex++;
    const entry = this.localHistory[this.localHistoryIndex];
    this.rect = entry.rect ? { ...entry.rect } : null;
    this.anchorDocX = entry.anchorDocX;
    this.anchorDocY = entry.anchorDocY;
    this.syncOptionsUI();
    this.emitState(CURSOR_CROSSHAIR);
  }

  private commitCrop(): void {
    if (!this.active || !this.rect || !this.hub.doc.hasActiveDocument()) {
      this.deactivate(true);
      return;
    }
    const targetRect = { ...this.rect };
    this.deactivate(true);
    this.applyCropRect(targetRect);
  }

  private applyCropRect(rawRect: Rect, label?: string): void {
    if (!this.hub.doc.hasActiveDocument()) return;

    const state = this.hub.doc.getState();
    const crop = {
      x: Math.round(rawRect.x),
      y: Math.round(rawRect.y),
      w: Math.max(1, Math.round(rawRect.w)),
      h: Math.max(1, Math.round(rawRect.h)),
    };

    if (
      crop.x === 0 &&
      crop.y === 0 &&
      crop.w === state.width &&
      crop.h === state.height
    ) {
      return;
    }

    const oldW = state.width;
    const oldH = state.height;
    const newW = crop.w;
    const newH = crop.h;

    const layerSnapshots: LayerCropSnapshot[] = [];
    this.collectLayerSnapshots(state.nodes, oldW, oldH, crop, layerSnapshots);

    const prevMask = new Uint8Array(state.selectionMask);
    const prevSelectionOverscan = cloneSelectionOverscan(state.selectionOverscan);
    const prevSelectionLayerMasks = cloneSelectionLayerMasks(
      state.selectionLayerMasks
    );
    const prevHasSelection = state.hasSelection;
    const prevSelectionBounds = state.selectionBounds
      ? { ...state.selectionBounds }
      : null;

    let nextMask: Uint8Array = new Uint8Array(newW * newH);
    let nextSelectionOverscan: ReturnType<typeof cloneSelectionOverscan> = undefined;
    let nextSelectionLayerMasks: Map<string, LayerSelectionMask> | undefined =
      undefined;
    let nextHasSel = false;
    let nextSelectionBounds: Rect | null = null;
    if (prevHasSelection) {
      const selUnified = buildUnifiedSelectionBuffer(
        prevMask,
        prevSelectionOverscan,
        oldW,
        oldH
      );
      const croppedSel = extractSelectionWindowFromUnified(selUnified, crop);
      nextMask = croppedSel.mask;
      nextSelectionOverscan = croppedSel.overscan;
      if (prevSelectionLayerMasks && prevSelectionLayerMasks.size > 0) {
        nextSelectionLayerMasks = new Map<string, LayerSelectionMask>();
        for (const [layerId, entry] of prevSelectionLayerMasks) {
          const entryU = buildUnifiedSelectionBuffer(
            entry.mask,
            entry.overscan,
            oldW,
            oldH
          );
          const croppedEntry = extractSelectionWindowFromUnified(entryU, crop);
          nextSelectionLayerMasks.set(layerId, {
            mask: croppedEntry.mask,
            overscan: croppedEntry.overscan,
          });
        }
      }
      let minX = Infinity;
      let minY = Infinity;
      let maxX = -Infinity;
      let maxY = -Infinity;
      for (let y = 0; y < newH; y++) {
        const rowOff = y * newW;
        for (let x = 0; x < newW; x++) {
          if (nextMask[rowOff + x] !== 0) {
            if (x < minX) minX = x;
            if (x > maxX) maxX = x;
            if (y < minY) minY = y;
            if (y > maxY) maxY = y;
          }
        }
      }
      if (nextSelectionOverscan) {
        const ovMinX = -nextSelectionOverscan.offsetX;
        const ovMinY = -nextSelectionOverscan.offsetY;
        for (let oy = 0; oy < nextSelectionOverscan.height; oy++) {
          const wy = ovMinY + oy;
          const rowOff = oy * nextSelectionOverscan.width;
          for (let ox = 0; ox < nextSelectionOverscan.width; ox++) {
            if (nextSelectionOverscan.mask[rowOff + ox] === 0) continue;
            const wx = ovMinX + ox;
            if (wx < minX) minX = wx;
            if (wx > maxX) maxX = wx;
            if (wy < minY) minY = wy;
            if (wy > maxY) maxY = wy;
          }
        }
      }
      if (maxX >= minX && maxY >= minY) {
        nextHasSel = true;
        nextSelectionBounds = {
          x: minX,
          y: minY,
          w: maxX - minX + 1,
          h: maxY - minY + 1,
        };
      }
    }

    const prevGuides = state.rulers.guides.map((g) => ({ ...g }));
    const nextGuides: GuideLine[] = state.rulers.guides.map((g) => {
      if (g.angleDeg !== undefined) {
        return {
          ...g,
          pos: g.pos - crop.x,
          anchorY: (g.anchorY ?? 0) - crop.y,
        };
      }
      return {
        ...g,
        pos: g.axis === "x" ? g.pos - crop.x : g.pos - crop.y,
      };
    });

    const applySnapshot = (forward: boolean) => {
      const s = this.hub.doc.getState();
      const targetW = forward ? newW : oldW;
      const targetH = forward ? newH : oldH;
      const dx = forward ? crop.x : -crop.x;
      const dy = forward ? crop.y : -crop.y;

      s.width = targetW;
      s.height = targetH;
      for (const snap of layerSnapshots) {
        if (snap.prevShape && snap.nextShape) {
          snap.layer.shape = cloneShapeLayerData(
            forward ? snap.nextShape : snap.prevShape
          );
          snap.layer.pixels = rasterizeShapeLayerData(
            snap.layer.shape!,
            targetW,
            targetH
          );
          snap.layer.overscan = undefined;
          this.hub.events.emit("shapes:changed", { layerId: snap.layer.id });
          continue;
        }
        if (snap.prevText && snap.nextText) {
          snap.layer.text = cloneTextLayerData(
            forward ? snap.nextText : snap.prevText
          );
          snap.layer.pixels = rasterizeTextLayerData(
            snap.layer.text!,
            targetW,
            targetH
          );
          snap.layer.overscan = undefined;
          this.hub.events.emit("text:changed", { layerId: snap.layer.id });
          continue;
        }
        snap.layer.pixels = new Uint32Array(
          forward ? snap.nextPixels : snap.prevPixels
        );
        const ov = forward ? snap.nextOverscan : snap.prevOverscan;
        snap.layer.overscan = ov
          ? { ...ov, pixels: new Uint32Array(ov.pixels) }
          : undefined;
      }

      s.selectionMask = new Uint8Array(forward ? nextMask : prevMask);
      s.selectionOverscan = cloneSelectionOverscan(
        forward ? nextSelectionOverscan : prevSelectionOverscan
      );
      s.selectionLayerMasks = cloneSelectionLayerMasks(
        forward
          ? nextHasSel
            ? nextSelectionLayerMasks
            : undefined
          : prevSelectionLayerMasks
      );
      s.hasSelection = forward ? nextHasSel : prevHasSelection;
      s.selectionBounds = forward
        ? nextSelectionBounds
          ? { ...nextSelectionBounds }
          : null
        : prevSelectionBounds
          ? { ...prevSelectionBounds }
          : null;

      s.rulers.guides = (forward ? nextGuides : prevGuides).map((g) => ({
        ...g,
      }));
      if (s.camera) {
        s.camera.panX += dx * s.camera.zoom;
        s.camera.panY += dy * s.camera.zoom;
      }

      // Shift export crop zones and Smart Object anchors to stay anchored after canvas crop
      const shiftCropZones = (nodes: DocumentNode[]) => {
        for (const n of nodes) {
          if (n.cropZone) {
            n.cropZone.anchorX -= dx;
            n.cropZone.anchorY -= dy;
            n.cropZone.x -= dx;
            n.cropZone.y -= dy;
          }
          if (n.kind === "layer" && n.smart) {
            n.smart.x -= dx;
            n.smart.y -= dy;
          }
          if (n.kind === "folder") {
            shiftCropZones(n.children);
          }
        }
      };
      if (dx !== 0 || dy !== 0) {
        shiftCropZones(s.nodes);
        if (s.symmetry?.sources.length > 0) {
          for (const src of s.symmetry.sources) {
            src.cx -= dx;
            src.cy -= dy;
          }
        }
      }

      this.hub.events.emit("document:created", {
        documentId: s.id,
        width: targetW,
        height: targetH,
      });
      this.hub.events.emit("selection:changed", {
        hasSelection: s.hasSelection,
        bounds: s.selectionBounds,
      });
      this.hub.events.emit("guides:changed", {
        guides: s.rulers.guides,
        preview: null,
        visible: s.rulers.guidesVisible,
        color: s.rulers.guideColor,
        style: s.rulers.guideStyle,
        opacity: s.rulers.guideOpacity,
      });
      if ((dx !== 0 || dy !== 0) && s.symmetry?.sources.length > 0) {
        this.hub.events.emit("symmetry:changed", { state: s.symmetry });
      }
      this.hub.events.emit("document:dirty", {});
    };

    const cmd: Command = {
      id: crypto.randomUUID(),
      label: label ?? `Crop (${newW}×${newH})`,
      execute: () => applySnapshot(true),
      undo: () => applySnapshot(false),
    };

    this.hub.history.execute(cmd);
  }

  private collectLayerSnapshots(
    nodes: DocumentNode[],
    oldW: number,
    oldH: number,
    crop: Rect,
    out: LayerCropSnapshot[]
  ): void {
    for (const node of nodes) {
      if (node.kind === "folder") {
        this.collectLayerSnapshots(node.children, oldW, oldH, crop, out);
        continue;
      }

      if (node.shape) {
        const prevShape = cloneShapeLayerData(node.shape)!;
        const nextShape = cloneShapeLayerData(node.shape)!;
        translateShapeLayerData(nextShape, -crop.x, -crop.y);
        out.push({
          layer: node,
          prevPixels: new Uint32Array(node.pixels),
          prevOverscan: undefined,
          prevShape,
          nextPixels: rasterizeShapeLayerData(nextShape, crop.w, crop.h),
          nextOverscan: undefined,
          nextShape,
        });
        continue;
      }

      if (node.text) {
        const prevText = cloneTextLayerData(node.text)!;
        const nextText = cloneTextLayerData(node.text)!;
        translateTextLayerData(nextText, -crop.x, -crop.y);
        out.push({
          layer: node,
          prevPixels: new Uint32Array(node.pixels),
          prevOverscan: undefined,
          prevText,
          nextPixels: rasterizeTextLayerData(nextText, crop.w, crop.h),
          nextOverscan: undefined,
          nextText,
        });
        continue;
      }

      const prevPixels = new Uint32Array(node.pixels);
      const prevOverscan = node.overscan
        ? { ...node.overscan, pixels: new Uint32Array(node.overscan.pixels) }
        : undefined;

      // 1. Build unified buffer combining previous overscan + current visible layer pixels
      const ovMinX = prevOverscan ? -prevOverscan.offsetX : 0;
      const ovMinY = prevOverscan ? -prevOverscan.offsetY : 0;
      const ovMaxX = prevOverscan ? ovMinX + prevOverscan.width : oldW;
      const ovMaxY = prevOverscan ? ovMinY + prevOverscan.height : oldH;

      const uMinX = Math.min(0, ovMinX);
      const uMinY = Math.min(0, ovMinY);
      const uMaxX = Math.max(oldW, ovMaxX);
      const uMaxY = Math.max(oldH, ovMaxY);
      const uW = uMaxX - uMinX;
      const uH = uMaxY - uMinY;
      const unified = new Uint32Array(uW * uH);

      if (prevOverscan) {
        for (let y = 0; y < prevOverscan.height; y++) {
          const dstY = ovMinY - uMinY + y;
          const srcRow = y * prevOverscan.width;
          const dstRow = dstY * uW + (ovMinX - uMinX);
          unified.set(
            prevOverscan.pixels.subarray(srcRow, srcRow + prevOverscan.width),
            dstRow
          );
        }
      }

      for (let y = 0; y < oldH; y++) {
        const dstY = -uMinY + y;
        const srcRow = y * oldW;
        const dstRow = dstY * uW + -uMinX;
        unified.set(prevPixels.subarray(srcRow, srcRow + oldW), dstRow);
      }

      // 2. Sample new canvas pixels
      const nextPixels = new Uint32Array(crop.w * crop.h);
      for (let ny = 0; ny < crop.h; ny++) {
        const uy = crop.y - uMinY + ny;
        if (uy < 0 || uy >= uH) continue;
        for (let nx = 0; nx < crop.w; nx++) {
          const ux = crop.x - uMinX + nx;
          if (ux < 0 || ux >= uW) continue;
          nextPixels[ny * crop.w + nx] = unified[uy * uW + ux];
        }
      }

      // 3. Check if any non-zero pixels fall outside the new canvas bounds
      let hasOutside = false;
      for (let uy = 0; uy < uH && !hasOutside; uy++) {
        const worldY = uMinY + uy;
        const outsideY = worldY < crop.y || worldY >= crop.y + crop.h;
        for (let ux = 0; ux < uW; ux++) {
          if (unified[uy * uW + ux] === 0) continue;
          const worldX = uMinX + ux;
          if (outsideY || worldX < crop.x || worldX >= crop.x + crop.w) {
            hasOutside = true;
            break;
          }
        }
      }

      const nextOverscan: LayerOverscan | undefined = hasOutside
        ? {
            offsetX: crop.x - uMinX,
            offsetY: crop.y - uMinY,
            width: uW,
            height: uH,
            pixels: unified,
          }
        : undefined;

      out.push({
        layer: node,
        prevPixels,
        prevOverscan,
        nextPixels,
        nextOverscan,
      });
    }
  }

  private hitTestHandle(
    clientX: number,
    clientY: number,
    rect: Rect
  ): CropHandleId | null {
    const viewEl = this.hub.ui.viewport.querySelector("canvas");
    if (!viewEl) return null;
    const canvasRect = viewEl.getBoundingClientRect();
    const sx = clientX - canvasRect.left;
    const sy = clientY - canvasRect.top;

    const { panX, panY, zoom } = this.transform;
    const left = panX + rect.x * zoom;
    const top = panY + rect.y * zoom;
    const right = left + rect.w * zoom;
    const bottom = top + rect.h * zoom;
    const midX = (left + right) * 0.5;
    const midY = (top + bottom) * 0.5;

    const handles: Array<{ id: CropHandleId; x: number; y: number }> = [
      { id: "nw", x: left, y: top },
      { id: "n", x: midX, y: top },
      { id: "ne", x: right, y: top },
      { id: "e", x: right, y: midY },
      { id: "se", x: right, y: bottom },
      { id: "s", x: midX, y: bottom },
      { id: "sw", x: left, y: bottom },
      { id: "w", x: left, y: midY },
    ];

    const hitRadius = 8;
    for (const h of handles) {
      if (Math.abs(sx - h.x) <= hitRadius && Math.abs(sy - h.y) <= hitRadius) {
        return h.id;
      }
    }
    return null;
  }

  private isInsideRect(x: number, y: number, r: Rect): boolean {
    return x >= r.x && x < r.x + r.w && y >= r.y && y < r.y + r.h;
  }

  private cursorForHandle(h: CropHandleId): string {
    if (h === "nw" || h === "se") return CURSOR_NWSE_RESIZE;
    if (h === "ne" || h === "sw") return CURSOR_NESW_RESIZE;
    if (h === "n" || h === "s") return CURSOR_NS_RESIZE;
    return CURSOR_EW_RESIZE;
  }

  private emitState(cursor = "default"): void {
    const state: CropOverlayState = {
      active: this.active,
      rect: this.rect ? { ...this.rect } : null,
      drawing: this.drag?.kind === "draw",
      cursor,
    };
    this.hub.events.emit("crop:state", state);
  }
}
