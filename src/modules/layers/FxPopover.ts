import {
  BLEND_MODE_LABELS,
  FX_CATEGORY_LABELS,
  FX_KIND_LABELS,
  getFxSummary,
  getNodeFxList,
  groupFxByCategory,
  isDefaultHsb,
  isDefaultLevels,
  setIcon,
  type BlendMode,
  type DocumentNode,
  type LayerFxItem,
  type LayerFxKind,
  type TimelineTrack,
} from "../../core";

export interface FxDragPayload {
  sourceNodeId: string;
  fxId: string;
  item: LayerFxItem;
}

export interface FxPopoverCallbacks {
  getNode: (nodeId: string) => DocumentNode | null;
  getTrack: (nodeId: string) => TimelineTrack | undefined;
  isLocked: (node: DocumentNode) => boolean;
  onEditFx: (node: DocumentNode, kind: LayerFxKind, fxId?: string) => void;
  onAddFx: (node: DocumentNode, kind: LayerFxKind) => void;
  onToggleFx: (node: DocumentNode, fxId: string) => void;
  onDeleteFx: (node: DocumentNode, fxId: string) => void;
  onCopyFx: (items: LayerFxItem[]) => void;
  onPasteFx: (node: DocumentNode) => void;
  onBakeAllFx: (node: DocumentNode) => void;
  canPasteFx: () => boolean;
  canBakeFx: (node: DocumentNode) => boolean;
  onDropFx: (payload: FxDragPayload, targetNode: DocumentNode, copy: boolean) => void;
}

/**
 * Available FX items that currently have implemented editors/renderers.
 * Additional items from Steps 2–4 plug in here directly.
 */
const AVAILABLE_ADD_FX: ReadonlyArray<{
  category: "adjustment" | "style" | "filter";
  kind: LayerFxKind;
  label: string;
}> = [
  { category: "adjustment", kind: "levels", label: "Levels" },
  { category: "adjustment", kind: "hsb", label: "Hue / Saturation" },
  { category: "adjustment", kind: "gradient-map", label: "Gradient Map" },
  { category: "style", kind: "outline", label: "Outline" },
  { category: "style", kind: "overlay", label: "Overlay" },
  { category: "style", kind: "shadow-glow", label: "Shadow / Glow" },
  { category: "filter", kind: "gaussian-blur", label: "Gaussian Blur" },
  { category: "filter", kind: "motion-blur", label: "Motion Blur" },
  { category: "filter", kind: "add-noise", label: "Add Noise" },
  { category: "filter", kind: "posterize", label: "Posterize" },
  { category: "filter", kind: "mosaic", label: "Mosaic" },
];

const HOVER_CLOSE_DELAY_MS = 180;

/**
 * Single floating hover popover for inspecting and managing a node's
 * non-destructive FX stack (Adjustments / Styles / Filters) from the Layers panel.
 */
export class FxPopoverController {
  private popoverEl: HTMLElement | null = null;
  private activeNodeId: string | null = null;
  private activeAnchorEl: HTMLElement | null = null;
  private closeTimer: number | null = null;
  private addMenuOpen = false;
  private dragPayload: FxDragPayload | null = null;
  private readonly callbacks: FxPopoverCallbacks;

  private readonly onWindowPointerDown = (e: PointerEvent): void => {
    if (!this.popoverEl) return;
    const target = e.target as Node | null;
    if (
      target &&
      (this.popoverEl.contains(target) ||
        (this.activeAnchorEl && this.activeAnchorEl.contains(target)))
    ) {
      return;
    }
    this.hideNow();
  };

  private readonly onWindowKeyDown = (e: KeyboardEvent): void => {
    if (e.key === "Escape" && this.popoverEl) {
      this.hideNow();
    }
  };

  constructor(callbacks: FxPopoverCallbacks) {
    this.callbacks = callbacks;
    window.addEventListener("pointerdown", this.onWindowPointerDown, true);
    window.addEventListener("keydown", this.onWindowKeyDown, true);
  }

  dispose(): void {
    this.clearCloseTimer();
    window.removeEventListener("pointerdown", this.onWindowPointerDown, true);
    window.removeEventListener("keydown", this.onWindowKeyDown, true);
    this.popoverEl?.remove();
    this.popoverEl = null;
    this.activeNodeId = null;
    this.activeAnchorEl = null;
    this.dragPayload = null;
  }

  isDraggingFx(): boolean {
    return this.dragPayload !== null;
  }

  getDragPayload(): FxDragPayload | null {
    return this.dragPayload;
  }

  handleDropOnRow(targetNode: DocumentNode, copy: boolean): void {
    if (!this.dragPayload) return;
    const payload = this.dragPayload;
    this.dragPayload = null;
    this.callbacks.onDropFx(payload, targetNode, copy);
    this.hideNow();
  }

  attachTrigger(anchorEl: HTMLElement, nodeId: string): void {
    anchorEl.addEventListener("pointerenter", () => {
      this.clearCloseTimer();
      this.show(anchorEl, nodeId);
    });
    anchorEl.addEventListener("pointerleave", () => {
      this.scheduleClose();
    });
    anchorEl.addEventListener("click", (e) => {
      e.stopPropagation();
      this.clearCloseTimer();
      if (this.activeNodeId === nodeId && this.popoverEl) {
        this.hideNow();
      } else {
        this.show(anchorEl, nodeId);
      }
    });
  }

  refreshIfOpen(nodeId?: string): void {
    if (!this.popoverEl || !this.activeNodeId || !this.activeAnchorEl) return;
    if (nodeId && nodeId !== this.activeNodeId) return;
    if (!this.activeAnchorEl.isConnected) {
      this.hideNow();
      return;
    }
    this.render();
    this.positionPopover(this.activeAnchorEl);
  }

  hideNow(): void {
    this.clearCloseTimer();
    if (this.dragPayload) return;
    this.popoverEl?.remove();
    this.popoverEl = null;
    this.activeNodeId = null;
    this.activeAnchorEl = null;
    this.addMenuOpen = false;
  }

  private scheduleClose(): void {
    this.clearCloseTimer();
    if (this.dragPayload) return;
    this.closeTimer = window.setTimeout(() => {
      this.closeTimer = null;
      this.hideNow();
    }, HOVER_CLOSE_DELAY_MS);
  }

  private clearCloseTimer(): void {
    if (this.closeTimer !== null) {
      window.clearTimeout(this.closeTimer);
      this.closeTimer = null;
    }
  }

  private show(anchorEl: HTMLElement, nodeId: string): void {
    if (this.activeNodeId === nodeId && this.popoverEl) {
      this.activeAnchorEl = anchorEl;
      this.positionPopover(anchorEl);
      return;
    }
    this.popoverEl?.remove();
    this.activeNodeId = nodeId;
    this.activeAnchorEl = anchorEl;
    this.addMenuOpen = false;

    const el = document.createElement("div");
    el.className = "pryma-fx-popover";
    el.addEventListener("pointerenter", () => this.clearCloseTimer());
    el.addEventListener("pointerleave", () => this.scheduleClose());
    el.addEventListener("pointerdown", (e) => e.stopPropagation());
    el.addEventListener("click", (e) => e.stopPropagation());
    this.popoverEl = el;
    document.body.appendChild(el);

    this.render();
    this.positionPopover(anchorEl);
  }

  private render(): void {
    const el = this.popoverEl;
    const node = this.activeNodeId ? this.callbacks.getNode(this.activeNodeId) : null;
    if (!el || !node) {
      this.hideNow();
      return;
    }
    el.innerHTML = "";

    const locked = this.callbacks.isLocked(node);
    const fxList = getNodeFxList(node);
    const track = this.callbacks.getTrack(node.id);
    const defaultBlend: BlendMode = node.kind === "folder" ? "pass-through" : "normal";
    const hasCustomBlend = node.blendMode !== defaultBlend;

    const hasAnimLevels = Boolean(
      track?.levelsKeyframes?.some((k) => !isDefaultLevels(k.levels))
    );
    const hasAnimHsb = Boolean(
      track?.hsbKeyframes?.some((k) => !isDefaultHsb(k.hsb))
    );
    const hasStaticLevelsItem = fxList.some((i) => i.kind === "levels");
    const hasStaticHsbItem = fxList.some((i) => i.kind === "hsb");

    // Header
    const header = document.createElement("div");
    header.className = "pryma-fx-popover-header";
    const title = document.createElement("span");
    title.className = "pryma-fx-popover-title";
    title.textContent = `FX — ${node.name}`;
    header.appendChild(title);
    if (hasCustomBlend) {
      const blendBadge = document.createElement("span");
      blendBadge.className = "pryma-fx-popover-blend";
      blendBadge.textContent = BLEND_MODE_LABELS[node.blendMode];
      header.appendChild(blendBadge);
    }
    el.appendChild(header);

    // Body: grouped FX items
    const body = document.createElement("div");
    body.className = "pryma-fx-popover-body";
    const groups = groupFxByCategory(fxList);

    for (const group of groups) {
      const secTitle = document.createElement("div");
      secTitle.className = "pryma-fx-popover-section";
      secTitle.textContent = group.label;
      body.appendChild(secTitle);

      for (const item of group.items) {
        body.appendChild(this.buildFxRow(node, item, locked));
      }
    }

    // Animated-only entries (when timeline keys exist without a static FX entry)
    const animOnly: Array<{ kind: LayerFxKind; label: string }> = [];
    if (hasAnimLevels && !hasStaticLevelsItem) {
      animOnly.push({ kind: "levels", label: "Levels (animated)" });
    }
    if (hasAnimHsb && !hasStaticHsbItem) {
      animOnly.push({ kind: "hsb", label: "Hue / Saturation (animated)" });
    }
    if (animOnly.length > 0) {
      if (groups.length === 0) {
        const secTitle = document.createElement("div");
        secTitle.className = "pryma-fx-popover-section";
        secTitle.textContent = FX_CATEGORY_LABELS.adjustment;
        body.appendChild(secTitle);
      }
      for (const entry of animOnly) {
        const row = document.createElement("div");
        row.className = "pryma-fx-popover-row is-animated";
        const btn = document.createElement("button");
        btn.type = "button";
        btn.className = "pryma-fx-popover-item-btn";
        btn.textContent = entry.label;
        btn.title = "Open editor at current frame";
        btn.disabled = locked;
        btn.addEventListener("click", () => {
          this.hideNow();
          this.callbacks.onEditFx(node, entry.kind);
        });
        row.appendChild(btn);
        body.appendChild(row);
      }
    }

    if (groups.length === 0 && animOnly.length === 0) {
      const empty = document.createElement("div");
      empty.className = "pryma-fx-popover-empty";
      empty.textContent = hasCustomBlend
        ? "No stacked FX (custom blend mode only)."
        : "No FX applied.";
      body.appendChild(empty);
    }

    el.appendChild(body);

    // Optional inline Add FX list
    if (this.addMenuOpen) {
      const addList = document.createElement("div");
      addList.className = "pryma-fx-popover-add-list";
      for (const def of AVAILABLE_ADD_FX) {
        const btn = document.createElement("button");
        btn.type = "button";
        btn.className = "pryma-fx-popover-add-item";
        const name = document.createElement("span");
        name.textContent = def.label;
        const cat = document.createElement("span");
        cat.className = "pryma-fx-popover-add-cat";
        cat.textContent = FX_CATEGORY_LABELS[def.category];
        btn.append(name, cat);
        btn.disabled = locked;
        btn.addEventListener("click", () => {
          this.hideNow();
          this.callbacks.onAddFx(node, def.kind);
        });
        addList.appendChild(btn);
      }
      el.appendChild(addList);
    }

    // Footer actions
    const footer = document.createElement("div");
    footer.className = "pryma-fx-popover-footer";

    const addBtn = document.createElement("button");
    addBtn.type = "button";
    addBtn.className = this.addMenuOpen
      ? "pryma-btn-compact is-active"
      : "pryma-btn-compact";
    addBtn.textContent = "+ Add FX";
    addBtn.disabled = locked;
    addBtn.addEventListener("click", () => {
      this.addMenuOpen = !this.addMenuOpen;
      this.render();
      if (this.activeAnchorEl) this.positionPopover(this.activeAnchorEl);
    });

    const copyAllBtn = document.createElement("button");
    copyAllBtn.type = "button";
    copyAllBtn.className = "pryma-btn-compact";
    copyAllBtn.textContent = "Copy";
    copyAllBtn.title = "Copy all FX";
    copyAllBtn.disabled = fxList.length === 0;
    copyAllBtn.addEventListener("click", () => {
      this.callbacks.onCopyFx(fxList);
      this.render();
    });

    const pasteBtn = document.createElement("button");
    pasteBtn.type = "button";
    pasteBtn.className = "pryma-btn-compact";
    pasteBtn.textContent = "Paste";
    pasteBtn.title = "Paste copied FX";
    pasteBtn.disabled = locked || !this.callbacks.canPasteFx();
    pasteBtn.addEventListener("click", () => {
      this.callbacks.onPasteFx(node);
      this.render();
    });

    const bakeBtn = document.createElement("button");
    bakeBtn.type = "button";
    bakeBtn.className = "pryma-btn-compact";
    bakeBtn.textContent = "Bake";
    bakeBtn.title = "Bake enabled FX into layer pixels";
    bakeBtn.disabled = locked || !this.callbacks.canBakeFx(node);
    bakeBtn.addEventListener("click", () => {
      this.hideNow();
      this.callbacks.onBakeAllFx(node);
    });

    footer.append(addBtn, copyAllBtn, pasteBtn, bakeBtn);
    el.appendChild(footer);
  }

  private buildFxRow(
    node: DocumentNode,
    item: LayerFxItem,
    locked: boolean
  ): HTMLElement {
    const row = document.createElement("div");
    row.className = item.enabled
      ? "pryma-fx-popover-row"
      : "pryma-fx-popover-row is-disabled";
    row.draggable = !locked;
    row.title = locked
      ? "Layer is locked"
      : "Drag to another layer/folder to move (hold Alt/Opt to copy)";

    row.addEventListener("dragstart", (e) => {
      if (locked) {
        e.preventDefault();
        return;
      }
      this.clearCloseTimer();
      this.dragPayload = {
        sourceNodeId: node.id,
        fxId: item.id,
        item,
      };
      row.classList.add("is-dragging");
      if (e.dataTransfer) {
        e.dataTransfer.effectAllowed = "copyMove";
        e.dataTransfer.setData("application/x-pryma-fx", item.id);
        e.dataTransfer.setData("text/plain", FX_KIND_LABELS[item.kind]);
      }
    });

    row.addEventListener("dragend", () => {
      row.classList.remove("is-dragging");
      this.dragPayload = null;
      this.scheduleClose();
    });

    // Eye toggle
    const eyeBtn = document.createElement("button");
    eyeBtn.type = "button";
    eyeBtn.className = "pryma-fx-row-btn is-eye";
    setIcon(eyeBtn, item.enabled ? "eyeOpen" : "eyeClosed", { size: 14 });
    eyeBtn.title = item.enabled ? "Hide effect" : "Show effect";
    eyeBtn.disabled = locked;
    eyeBtn.addEventListener("click", (e) => {
      e.stopPropagation();
      this.callbacks.onToggleFx(node, item.id);
      this.render();
    });

    // Label + summary (click opens editor)
    const itemBtn = document.createElement("button");
    itemBtn.type = "button";
    itemBtn.className = "pryma-fx-popover-item-btn";
    itemBtn.disabled = locked;

    const labelSpan = document.createElement("span");
    labelSpan.className = "pryma-fx-popover-item-name";
    labelSpan.textContent = FX_KIND_LABELS[item.kind];

    const summarySpan = document.createElement("span");
    summarySpan.className = "pryma-fx-popover-item-summary";
    summarySpan.textContent = getFxSummary(item);

    itemBtn.append(labelSpan, summarySpan);
    itemBtn.addEventListener("click", () => {
      this.hideNow();
      this.callbacks.onEditFx(node, item.kind, item.id);
    });

    // Copy single FX
    const copyBtn = document.createElement("button");
    copyBtn.type = "button";
    copyBtn.className = "pryma-fx-row-btn";
    setIcon(copyBtn, "copy", { size: 13 });
    copyBtn.title = "Copy this effect";
    copyBtn.addEventListener("click", (e) => {
      e.stopPropagation();
      this.callbacks.onCopyFx([item]);
      this.render();
    });

    // Delete single FX
    const delBtn = document.createElement("button");
    delBtn.type = "button";
    delBtn.className = "pryma-fx-row-btn is-danger";
    setIcon(delBtn, "trash", { size: 13 });
    delBtn.title = "Remove effect";
    delBtn.disabled = locked;
    delBtn.addEventListener("click", (e) => {
      e.stopPropagation();
      this.callbacks.onDeleteFx(node, item.id);
      this.render();
    });

    row.append(eyeBtn, itemBtn, copyBtn, delBtn);
    return row;
  }

  private positionPopover(anchorEl: HTMLElement): void {
    const el = this.popoverEl;
    if (!el) return;
    const rect = anchorEl.getBoundingClientRect();
    const popRect = el.getBoundingClientRect();
    const vw = window.innerWidth;
    const vh = window.innerHeight;
    const gap = 6;

    // Prefer opening to the left of the Layers panel row so it doesn't cover adjacent rows
    let left = rect.left - popRect.width - gap;
    if (left < 8) {
      left = Math.min(vw - popRect.width - 8, rect.right + gap);
    }
    let top = rect.top - 6;
    if (top + popRect.height > vh - 8) {
      top = Math.max(8, vh - popRect.height - 8);
    }
    if (top < 8) top = 8;

    el.style.left = `${Math.round(left)}px`;
    el.style.top = `${Math.round(top)}px`;
  }
}
