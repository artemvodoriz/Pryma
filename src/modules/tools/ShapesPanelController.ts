import {
  attachLabelScrub,
  cloneShapeItem,
  cloneShapeLayerData,
  createDefaultShapeLayerData,
  createSegmentedToggle,
  getIconSvg,
  isShapeLayer,
  mergeShapeItemsToPaths,
  packedToHex,
  primitiveToPathItem,
  setIcon,
  type IconId,
  type LayerNode,
  type PrymaHub,
  type SegmentedToggleHandle,
  type ShapeBoolOp,
  type ShapeItem,
  type ShapeLayerData,
} from "../../core";

const BOOL_BUTTONS: Array<{ op: ShapeBoolOp; icon: IconId; title: string }> = [
  { op: "union", icon: "boolUnion", title: "Union" },
  { op: "subtract", icon: "boolSubtract", title: "Subtract" },
  { op: "intersect", icon: "boolIntersect", title: "Intersect" },
  { op: "exclude", icon: "boolExclude", title: "Exclude (XOR)" },
];

/**
 * Right-dock panel for editing the active shape layer's rasterization mode,
 * Fill/Stroke style, boolean sub-shape stack, and rasterization actions.
 */
export class ShapesPanelController {
  private readonly hub: PrymaHub;
  private readonly panelEl: HTMLElement;
  private readonly emptyEl: HTMLElement;
  private readonly contentEl: HTMLElement;
  private readonly layerNameEl: HTMLElement;
  private readonly aaToggle: SegmentedToggleHandle<"px" | "aa">;

  private readonly fillEnableBtn: HTMLButtonElement;
  private readonly fillColorBtn: HTMLButtonElement;
  private readonly fillOpacityInput: HTMLInputElement;

  private readonly strokeEnableBtn: HTMLButtonElement;
  private readonly strokeColorBtn: HTMLButtonElement;
  private readonly strokeWidthInput: HTMLInputElement;
  private readonly strokeOpacityInput: HTMLInputElement;

  private readonly listEl: HTMLElement;
  private readonly mergeItemsBtn: HTMLButtonElement;
  private readonly rasterizeBtn: HTMLButtonElement;
  private readonly duplicateBtn: HTMLButtonElement;

  private selectedItemIds = new Set<string>();
  private lastSelectedLayerId: string | null = null;
  private isInternalEdit = false;
  private readonly unsubscribers: Array<() => void> = [];

  constructor(hub: PrymaHub) {
    this.hub = hub;

    this.panelEl = document.createElement("div");
    this.panelEl.className = "pryma-shapes-panel";

    const panelHeader = document.createElement("div");
    panelHeader.className = "pryma-panel-header";
    panelHeader.textContent = "Shapes";

    // Empty state
    this.emptyEl = document.createElement("div");
    this.emptyEl.className = "pryma-shapes-empty";
    const emptyText = document.createElement("div");
    emptyText.className = "pryma-shapes-empty-text";
    emptyText.textContent =
      "Select a shape layer or draw with Shapes (U) / Pen (P).";
    const newLayerBtn = document.createElement("button");
    newLayerBtn.type = "button";
    newLayerBtn.className = "pryma-btn-compact is-active";
    newLayerBtn.textContent = "New Shape Layer";
    newLayerBtn.addEventListener("click", () => this.createEmptyShapeLayer());
    this.emptyEl.append(emptyText, newLayerBtn);

    // Active content
    this.contentEl = document.createElement("div");
    this.contentEl.className = "pryma-shapes-content";

    // Header: layer name + PX|AA toggle
    const header = document.createElement("div");
    header.className = "pryma-shapes-header";
    this.layerNameEl = document.createElement("span");
    this.layerNameEl.className = "pryma-shapes-layer-name";
    this.aaToggle = createSegmentedToggle<"px" | "aa">({
      options: [
        { value: "px", label: "PX", title: "Aliased (hard pixel edge)" },
        { value: "aa", label: "AA", title: "Anti-Aliased (smooth edge)" },
      ],
      value: "px",
      title: "Shape rasterization mode",
      onChange: (val) => {
        this.mutateActiveShape(
          (data) => {
            data.antiAliased = val === "aa";
          },
          val === "aa"
            ? "Enable Shape Anti-Aliasing"
            : "Disable Shape Anti-Aliasing"
        );
      },
    });
    header.append(this.layerNameEl, this.aaToggle.element);

    // Style section
    const styleSection = document.createElement("div");
    styleSection.className = "pryma-shapes-section";
    const styleLabel = document.createElement("div");
    styleLabel.className = "pryma-symmetry-section-label";
    styleLabel.textContent = "Style";

    // Fill row
    const fillRow = document.createElement("div");
    fillRow.className = "pryma-shapes-style-row";
    this.fillEnableBtn = document.createElement("button");
    this.fillEnableBtn.type = "button";
    this.fillEnableBtn.className = "pryma-btn-compact pryma-shapes-style-toggle";
    this.fillEnableBtn.textContent = "Fill";
    this.fillEnableBtn.addEventListener("click", () => {
      this.mutateActiveShape((data) => {
        data.fill.enabled = !data.fill.enabled;
      }, "Toggle Shape Fill");
    });
    this.fillColorBtn = document.createElement("button");
    this.fillColorBtn.type = "button";
    this.fillColorBtn.className = "pryma-shape-color-swatch";
    this.fillColorBtn.title = "Fill color";
    this.fillColorBtn.addEventListener("click", () => {
      const layer = this.getActiveShapeLayer();
      if (!layer || this.hub.doc.isNodeLocked(layer)) return;
      const before = cloneShapeLayerData(layer.shape)!;
      const layerId = layer.id;
      this.hub.events.emit("color:pick-custom", {
        initialColor: layer.shape.fill.color,
        title: "Fill Color",
        onPreview: (color) => {
          this.previewActiveShape((data) => {
            data.fill.enabled = true;
            data.fill.color = color >>> 0;
          });
          this.render();
        },
        onCommit: (color) => {
          const after = cloneShapeLayerData(before)!;
          after.fill.enabled = true;
          after.fill.color = color >>> 0;
          this.hub.history.execute({
            id: crypto.randomUUID(),
            label: "Change Shape Fill Color",
            execute: () => {
              this.isInternalEdit = true;
              this.hub.doc.setLayerShape(layerId, after, false);
              this.isInternalEdit = false;
              this.render();
            },
            undo: () => {
              this.isInternalEdit = true;
              this.hub.doc.setLayerShape(layerId, before, false);
              this.isInternalEdit = false;
              this.render();
            },
          });
        },
        onCancel: () => {
          this.isInternalEdit = true;
          this.hub.doc.setLayerShape(layerId, before, false);
          this.isInternalEdit = false;
          this.render();
        },
      });
    });
    const fillOpLbl = document.createElement("span");
    fillOpLbl.className = "pryma-shapes-mini-label";
    fillOpLbl.textContent = "Op (%)";
    this.fillOpacityInput = document.createElement("input");
    this.fillOpacityInput.type = "number";
    this.fillOpacityInput.min = "0";
    this.fillOpacityInput.max = "100";
    this.fillOpacityInput.className = "pryma-option-input pryma-shape-num-sm";
    this.fillOpacityInput.addEventListener("change", () => {
      const val = Number.parseInt(this.fillOpacityInput.value, 10);
      const clamped = Number.isNaN(val) ? 100 : Math.max(0, Math.min(100, val));
      this.mutateActiveShape((data) => {
        data.fill.opacity = clamped;
      }, "Change Shape Fill Opacity");
    });
    attachLabelScrub(fillOpLbl, this.fillOpacityInput, { dispatchChangeLive: true });
    fillRow.append(
      this.fillEnableBtn,
      this.fillColorBtn,
      fillOpLbl,
      this.fillOpacityInput
    );

    // Stroke row
    const strokeRow = document.createElement("div");
    strokeRow.className = "pryma-shapes-style-row";
    this.strokeEnableBtn = document.createElement("button");
    this.strokeEnableBtn.type = "button";
    this.strokeEnableBtn.className = "pryma-btn-compact pryma-shapes-style-toggle";
    this.strokeEnableBtn.textContent = "Stroke";
    this.strokeEnableBtn.addEventListener("click", () => {
      this.mutateActiveShape((data) => {
        data.stroke.enabled = !data.stroke.enabled;
      }, "Toggle Shape Stroke");
    });
    this.strokeColorBtn = document.createElement("button");
    this.strokeColorBtn.type = "button";
    this.strokeColorBtn.className = "pryma-shape-color-swatch";
    this.strokeColorBtn.title = "Stroke color";
    this.strokeColorBtn.addEventListener("click", () => {
      const layer = this.getActiveShapeLayer();
      if (!layer || this.hub.doc.isNodeLocked(layer)) return;
      const before = cloneShapeLayerData(layer.shape)!;
      const layerId = layer.id;
      this.hub.events.emit("color:pick-custom", {
        initialColor: layer.shape.stroke.color,
        title: "Stroke Color",
        onPreview: (color) => {
          this.previewActiveShape((data) => {
            data.stroke.enabled = true;
            data.stroke.color = color >>> 0;
          });
          this.render();
        },
        onCommit: (color) => {
          const after = cloneShapeLayerData(before)!;
          after.stroke.enabled = true;
          after.stroke.color = color >>> 0;
          this.hub.history.execute({
            id: crypto.randomUUID(),
            label: "Change Shape Stroke Color",
            execute: () => {
              this.isInternalEdit = true;
              this.hub.doc.setLayerShape(layerId, after, false);
              this.isInternalEdit = false;
              this.render();
            },
            undo: () => {
              this.isInternalEdit = true;
              this.hub.doc.setLayerShape(layerId, before, false);
              this.isInternalEdit = false;
              this.render();
            },
          });
        },
        onCancel: () => {
          this.isInternalEdit = true;
          this.hub.doc.setLayerShape(layerId, before, false);
          this.isInternalEdit = false;
          this.render();
        },
      });
    });
    const strokeWLbl = document.createElement("span");
    strokeWLbl.className = "pryma-shapes-mini-label";
    strokeWLbl.textContent = "W";
    strokeWLbl.title = "Stroke width (px)";
    this.strokeWidthInput = document.createElement("input");
    this.strokeWidthInput.type = "number";
    this.strokeWidthInput.min = "1";
    this.strokeWidthInput.max = "128";
    this.strokeWidthInput.className = "pryma-option-input pryma-shape-num-xs";
    this.strokeWidthInput.title = "Stroke width (px)";
    this.strokeWidthInput.addEventListener("change", () => {
      const val = Number.parseInt(this.strokeWidthInput.value, 10);
      const clamped = Number.isNaN(val) ? 1 : Math.max(1, Math.min(128, val));
      this.mutateActiveShape((data) => {
        data.stroke.width = clamped;
      }, "Change Shape Stroke Width");
    });
    attachLabelScrub(strokeWLbl, this.strokeWidthInput, { dispatchChangeLive: true });
    const strokeOpLbl = document.createElement("span");
    strokeOpLbl.className = "pryma-shapes-mini-label";
    strokeOpLbl.textContent = "%";
    strokeOpLbl.title = "Stroke opacity (%)";
    this.strokeOpacityInput = document.createElement("input");
    this.strokeOpacityInput.type = "number";
    this.strokeOpacityInput.min = "0";
    this.strokeOpacityInput.max = "100";
    this.strokeOpacityInput.className = "pryma-option-input pryma-shape-num-sm";
    this.strokeOpacityInput.title = "Stroke opacity (%)";
    this.strokeOpacityInput.addEventListener("change", () => {
      const val = Number.parseInt(this.strokeOpacityInput.value, 10);
      const clamped = Number.isNaN(val) ? 100 : Math.max(0, Math.min(100, val));
      this.mutateActiveShape((data) => {
        data.stroke.opacity = clamped;
      }, "Change Shape Stroke Opacity");
    });
    attachLabelScrub(strokeOpLbl, this.strokeOpacityInput, { dispatchChangeLive: true });
    strokeRow.append(
      this.strokeEnableBtn,
      this.strokeColorBtn,
      strokeWLbl,
      this.strokeWidthInput,
      strokeOpLbl,
      this.strokeOpacityInput
    );

    styleSection.append(styleLabel, fillRow, strokeRow);

    // Items / boolean stack section
    const itemsHeader = document.createElement("div");
    itemsHeader.className = "pryma-shapes-items-header";
    const itemsLabel = document.createElement("div");
    itemsLabel.className = "pryma-symmetry-section-label";
    itemsLabel.textContent = "Boolean Stack (Top cuts ↓)";
    this.mergeItemsBtn = document.createElement("button");
    this.mergeItemsBtn.type = "button";
    this.mergeItemsBtn.className = "pryma-btn-compact pryma-shapes-merge-btn";
    this.mergeItemsBtn.textContent = "Merge";
    this.mergeItemsBtn.title = "Select 2 or more closed sub-shapes to merge into one path";
    this.mergeItemsBtn.disabled = true;
    this.mergeItemsBtn.addEventListener("click", () => this.mergeSelectedItems());
    itemsHeader.append(itemsLabel, this.mergeItemsBtn);

    this.listEl = document.createElement("div");
    this.listEl.className = "pryma-shapes-list";

    // Footer actions
    const footer = document.createElement("div");
    footer.className = "pryma-shapes-footer";
    this.duplicateBtn = document.createElement("button");
    this.duplicateBtn.type = "button";
    this.duplicateBtn.className = "pryma-btn-compact";
    this.duplicateBtn.textContent = "Duplicate";
    this.duplicateBtn.title = "Duplicate active shape layer";
    this.duplicateBtn.addEventListener("click", () => this.duplicateActiveShapeLayer());

    this.rasterizeBtn = document.createElement("button");
    this.rasterizeBtn.type = "button";
    this.rasterizeBtn.className = "pryma-btn-compact";
    this.rasterizeBtn.textContent = "Rasterize";
    this.rasterizeBtn.title = "Convert shape layer into a regular pixel layer";
    this.rasterizeBtn.addEventListener("click", () => this.rasterizeActiveShapeLayer());
    footer.append(this.duplicateBtn, this.rasterizeBtn);

    this.contentEl.append(header, styleSection, itemsHeader, this.listEl, footer);
    this.panelEl.append(panelHeader, this.emptyEl, this.contentEl);

    this.hub.ui.registerRightPanel({
      id: "shapes",
      title: "Shapes",
      iconId: "shapePanel",
      iconSvg: getIconSvg("shapePanel"),
      element: this.panelEl,
    });

    this.bindEvents();
    this.registerLayerContributions();
    this.render();
  }

  private registerLayerContributions(): void {
    this.unsubscribers.push(
      this.hub.registerLayerBadgeContributor((node) => {
        if (!isShapeLayer(node)) return null;
        const badge = document.createElement("span");
        badge.className = "pryma-layer-shape-badge";
        badge.title = `Vector Shape (${node.shape.antiAliased ? "AA" : "PX"})`;
        setIcon(badge, "shapePanel", { size: 18, strokeWidth: 1.9 });
        return badge;
      }),
      this.hub.registerLayerContextMenuContributor((node) => {
        if (!isShapeLayer(node)) return null;
        const locked = this.hub.doc.isNodeLocked(node);
        const hasPrimitive = node.shape.items.some((it) => it.kind !== "path");
        return {
          id: "shape-actions",
          label: "Shape",
          items: [
            {
              label: node.shape.antiAliased ? "Anti-Aliased (AA)" : "Aliased (PX)",
              checked: node.shape.antiAliased,
              disabled: locked,
              onClick: () => {
                this.hub.doc.setActiveNode(node.id);
                this.mutateActiveShape((data) => {
                  data.antiAliased = !data.antiAliased;
                }, "Toggle Shape Anti-Aliasing");
              },
            },
            {
              label: "Convert to Bezier",
              disabled: locked || !hasPrimitive,
              onClick: () => {
                this.hub.doc.setActiveNode(node.id);
                this.mutateActiveShape((data) => {
                  data.items = data.items.map((it) =>
                    it.kind === "path" ? it : primitiveToPathItem(cloneShapeItem(it))
                  );
                }, "Convert Shapes to Bezier");
              },
            },
            {
              label: "Rasterize Shape Layer",
              disabled: locked,
              onClick: () => {
                this.hub.doc.setActiveNode(node.id);
                this.rasterizeActiveShapeLayer();
              },
            },
          ],
        };
      })
    );
  }

  private bindEvents(): void {
    this.unsubscribers.push(
      this.hub.events.on("layer:selected", () => this.render()),
      this.hub.events.on("layer:updated", () => this.render()),
      this.hub.events.on("layer:added", () => this.render()),
      this.hub.events.on("layer:removed", () => this.render()),
      this.hub.events.on("tabs:changed", () => this.render()),
      this.hub.events.on("shapes:changed", () => {
        if (!this.isInternalEdit) this.render();
      })
    );
  }

  dispose(): void {
    for (const unsub of this.unsubscribers) unsub();
    this.unsubscribers.length = 0;
    this.panelEl.remove();
  }

  private getActiveShapeLayer(): (LayerNode & { shape: ShapeLayerData }) | null {
    if (!this.hub.doc.hasActiveDocument()) return null;
    const node = this.hub.doc.getActiveNode();
    if (!node || !isShapeLayer(node)) return null;
    return node;
  }

  private previewActiveShape(mutator: (data: ShapeLayerData) => void): void {
    const layer = this.getActiveShapeLayer();
    if (!layer || this.hub.doc.isNodeLocked(layer)) return;
    const next = cloneShapeLayerData(layer.shape)!;
    mutator(next);
    this.isInternalEdit = true;
    this.hub.doc.setLayerShape(layer.id, next, false);
    this.isInternalEdit = false;
  }

  private mutateActiveShape(
    mutator: (data: ShapeLayerData) => void,
    label: string
  ): void {
    const layer = this.getActiveShapeLayer();
    if (!layer || this.hub.doc.isNodeLocked(layer)) return;
    const layerId = layer.id;
    const before = cloneShapeLayerData(layer.shape)!;
    const after = cloneShapeLayerData(layer.shape)!;
    mutator(after);
    if (JSON.stringify(before) === JSON.stringify(after)) return;

    this.hub.history.execute({
      id: crypto.randomUUID(),
      label,
      execute: () => {
        this.isInternalEdit = true;
        this.hub.doc.setLayerShape(layerId, after, false);
        this.isInternalEdit = false;
        this.render();
      },
      undo: () => {
        this.isInternalEdit = true;
        this.hub.doc.setLayerShape(layerId, before, false);
        this.isInternalEdit = false;
        this.render();
      },
    });
  }

  private createEmptyShapeLayer(): void {
    if (!this.hub.doc.hasActiveDocument()) return;
    const doc = this.hub.doc;
    const state = doc.getState();
    const active = doc.getActiveNode();
    const parentId =
      active && active.kind === "folder" ? active.id : active?.parentId ?? null;
    const prevActiveId = active?.id ?? null;
    const shapeData = createDefaultShapeLayerData(
      state.primaryColor,
      state.secondaryColor
    );
    const layer = doc.createShapeLayerNode(shapeData, undefined, parentId);
    this.hub.history.execute({
      id: crypto.randomUUID(),
      label: "New Shape Layer",
      execute: () => {
        doc.insertNode(layer, parentId);
        doc.setActiveNode(layer.id);
      },
      undo: () => {
        doc.removeNode(layer.id);
        if (prevActiveId) doc.setActiveNode(prevActiveId);
      },
    });
    this.render();
  }

  private duplicateActiveShapeLayer(): void {
    const layer = this.getActiveShapeLayer();
    if (!layer) return;
    const doc = this.hub.doc;
    const copy = doc.createShapeLayerNode(
      cloneShapeLayerData(layer.shape),
      `${layer.name} copy`,
      layer.parentId
    );
    copy.opacity = layer.opacity;
    copy.blendMode = layer.blendMode;
    copy.maskMode = layer.maskMode;
    const prevActiveId = layer.id;
    this.hub.history.execute({
      id: crypto.randomUUID(),
      label: "Duplicate Shape Layer",
      execute: () => {
        doc.insertNode(copy, layer.parentId);
        doc.setActiveNode(copy.id);
      },
      undo: () => {
        doc.removeNode(copy.id);
        doc.setActiveNode(prevActiveId);
      },
    });
    this.render();
  }

  private rasterizeActiveShapeLayer(): void {
    const layer = this.getActiveShapeLayer();
    if (!layer || this.hub.doc.isNodeLocked(layer)) return;
    const layerId = layer.id;
    const before = cloneShapeLayerData(layer.shape)!;
    this.hub.history.execute({
      id: crypto.randomUUID(),
      label: "Rasterize Shape Layer",
      execute: () => {
        this.hub.doc.setLayerShape(layerId, undefined, true);
        this.render();
      },
      undo: () => {
        this.hub.doc.setLayerShape(layerId, before, true);
        this.render();
      },
    });
  }

  private mergeSelectedItems(): void {
    const layer = this.getActiveShapeLayer();
    if (!layer || this.hub.doc.isNodeLocked(layer)) return;

    const selectedIndices: number[] = [];
    const selectedItems: ShapeItem[] = [];
    layer.shape.items.forEach((it, idx) => {
      if (this.selectedItemIds.has(it.id)) {
        const isClosed = it.kind === "path" ? it.closed && it.anchors.length >= 2 : true;
        if (isClosed) {
          selectedIndices.push(idx);
          selectedItems.push(it);
        }
      }
    });
    if (selectedItems.length < 2) return;

    const merged = mergeShapeItemsToPaths(selectedItems);
    if (merged.length === 0) return;

    const insertAt = selectedIndices[0];
    const removeIds = new Set(selectedItems.map((it) => it.id));

    this.selectedItemIds.clear();
    for (const m of merged) {
      this.selectedItemIds.add(m.id);
    }

    this.mutateActiveShape((data) => {
      const kept = data.items.filter((it) => !removeIds.has(it.id));
      const clampedAt = Math.min(insertAt, kept.length);
      kept.splice(clampedAt, 0, ...merged);
      data.items = kept;
    }, `Merge ${selectedItems.length} Sub-Shapes`);
    this.emitItemSelection(layer.id);
  }

  private emitItemSelection(layerId: string | null): void {
    this.hub.events.emit("shapes:select-items", {
      layerId,
      itemIds: Array.from(this.selectedItemIds),
    });
  }

  private render(): void {
    const layer = this.getActiveShapeLayer();
    if (!layer) {
      if (this.selectedItemIds.size > 0 || this.lastSelectedLayerId !== null) {
        this.selectedItemIds.clear();
        this.lastSelectedLayerId = null;
        this.emitItemSelection(null);
      }
      this.emptyEl.style.display = "flex";
      this.contentEl.style.display = "none";
      return;
    }

    if (this.lastSelectedLayerId !== layer.id) {
      this.selectedItemIds.clear();
      this.lastSelectedLayerId = layer.id;
      this.emitItemSelection(layer.id);
    } else {
      const validIds = new Set(layer.shape.items.map((it) => it.id));
      let pruned = false;
      for (const id of Array.from(this.selectedItemIds)) {
        if (!validIds.has(id)) {
          this.selectedItemIds.delete(id);
          pruned = true;
        }
      }
      if (pruned) this.emitItemSelection(layer.id);
    }

    this.emptyEl.style.display = "none";
    this.contentEl.style.display = "flex";

    const locked = this.hub.doc.isNodeLocked(layer);
    const data = layer.shape;

    const selectedClosedCount = data.items.filter(
      (it) =>
        this.selectedItemIds.has(it.id) &&
        (it.kind === "path" ? it.closed && it.anchors.length >= 2 : true)
    ).length;
    this.mergeItemsBtn.disabled = locked || selectedClosedCount < 2;
    this.mergeItemsBtn.title =
      selectedClosedCount >= 2
        ? `Merge ${selectedClosedCount} selected sub-shapes into one path`
        : "Select 2 or more closed sub-shapes (Cmd/Ctrl+Click)";
    this.mergeItemsBtn.textContent =
      selectedClosedCount >= 2 ? `Merge (${selectedClosedCount})` : "Merge";

    this.layerNameEl.textContent = layer.name;
    this.aaToggle.setValue(data.antiAliased ? "aa" : "px");
    this.aaToggle.setDisabled(locked);

    this.fillEnableBtn.classList.toggle("is-active", data.fill.enabled);
    this.fillEnableBtn.disabled = locked;
    this.fillColorBtn.style.backgroundColor = packedToHex(data.fill.color);
    this.fillColorBtn.disabled = locked;
    this.fillOpacityInput.value = String(data.fill.opacity);
    this.fillOpacityInput.disabled = locked;

    this.strokeEnableBtn.classList.toggle("is-active", data.stroke.enabled);
    this.strokeEnableBtn.disabled = locked;
    this.strokeColorBtn.style.backgroundColor = packedToHex(data.stroke.color);
    this.strokeColorBtn.disabled = locked;
    this.strokeWidthInput.value = String(data.stroke.width);
    this.strokeWidthInput.disabled = locked;
    this.strokeOpacityInput.value = String(data.stroke.opacity);
    this.strokeOpacityInput.disabled = locked;

    this.rasterizeBtn.disabled = locked;

    this.listEl.innerHTML = "";
    if (data.items.length === 0) {
      const hint = document.createElement("div");
      hint.className = "pryma-shapes-empty-text";
      hint.textContent = "Empty shape layer. Draw with Shapes (U) or Pen (P).";
      this.listEl.appendChild(hint);
      return;
    }

    // Find bottom-most visible closed item (always acts as the base of the boolean stack).
    const baseItemIndex = data.items.findIndex(
      (it) => it.visible && (it.kind !== "path" || it.closed)
    );

    // Render top-to-bottom (matching Layers panel): higher items sit on top and cut downward.
    for (let index = data.items.length - 1; index >= 0; index--) {
      this.listEl.appendChild(
        this.buildItemRow(
          data.items[index],
          index,
          data.items.length,
          locked,
          index === baseItemIndex
        )
      );
    }
  }

  private buildItemRow(
    item: ShapeItem,
    index: number,
    total: number,
    locked: boolean,
    isBase: boolean
  ): HTMLElement {
    const row = document.createElement("div");
    row.className = "pryma-shapes-item";
    const isSelected = this.selectedItemIds.has(item.id);
    if (!item.visible) row.classList.add("is-hidden");
    if (isSelected) row.classList.add("is-selected");
    row.addEventListener("click", (e) => {
      if ((e.target as HTMLElement).closest("button, input, label")) return;
      if (e.metaKey || e.ctrlKey || e.shiftKey) {
        if (this.selectedItemIds.has(item.id)) {
          this.selectedItemIds.delete(item.id);
        } else {
          this.selectedItemIds.add(item.id);
        }
      } else if (this.selectedItemIds.size === 1 && this.selectedItemIds.has(item.id)) {
        this.selectedItemIds.clear();
      } else {
        this.selectedItemIds.clear();
        this.selectedItemIds.add(item.id);
      }
      this.emitItemSelection(this.lastSelectedLayerId);
      this.render();
    });

    const top = document.createElement("div");
    top.className = "pryma-shapes-item-top";

    const visBtn = document.createElement("button");
    visBtn.type = "button";
    visBtn.className = "pryma-shapes-mini-btn";
    visBtn.title = item.visible ? "Hide shape" : "Show shape";
    visBtn.disabled = locked;
    setIcon(visBtn, item.visible ? "eyeOpen" : "eyeClosed", { size: 13 });
    visBtn.addEventListener("click", () => {
      this.mutateActiveShape((data) => {
        if (data.items[index]) data.items[index].visible = !item.visible;
      }, item.visible ? "Hide Sub-Shape" : "Show Sub-Shape");
    });

    const title = document.createElement("span");
    title.className = "pryma-shapes-item-title";
    const meta =
      item.kind === "path"
        ? item.closed
          ? `path (${item.anchors.length})`
          : `open (${item.anchors.length})`
        : item.kind === "polygon"
        ? `${item.sides}-gon`
        : item.kind;
    title.textContent = `${index + 1}. ${item.name} · ${meta}`;

    const actions = document.createElement("div");
    actions.className = "pryma-shapes-item-actions";

    const upBtn = document.createElement("button");
    upBtn.type = "button";
    upBtn.className = "pryma-shapes-mini-btn";
    upBtn.textContent = "↑";
    upBtn.title = "Move up (cuts into shapes below)";
    upBtn.disabled = locked || index >= total - 1;
    upBtn.addEventListener("click", () => {
      this.mutateActiveShape((data) => {
        if (index >= data.items.length - 1) return;
        const [moved] = data.items.splice(index, 1);
        data.items.splice(index + 1, 0, moved);
      }, "Reorder Sub-Shape Up");
    });

    const downBtn = document.createElement("button");
    downBtn.type = "button";
    downBtn.className = "pryma-shapes-mini-btn";
    downBtn.textContent = "↓";
    downBtn.title = "Move down (closer to base)";
    downBtn.disabled = locked || index === 0;
    downBtn.addEventListener("click", () => {
      this.mutateActiveShape((data) => {
        if (index <= 0) return;
        const [moved] = data.items.splice(index, 1);
        data.items.splice(index - 1, 0, moved);
      }, "Reorder Sub-Shape Down");
    });

    const delBtn = document.createElement("button");
    delBtn.type = "button";
    delBtn.className = "pryma-shapes-mini-btn is-danger";
    delBtn.title = "Delete sub-shape";
    delBtn.disabled = locked;
    setIcon(delBtn, "trash", { size: 12 });
    delBtn.addEventListener("click", () => {
      this.mutateActiveShape((data) => {
        data.items.splice(index, 1);
      }, `Delete ${item.name}`);
    });

    actions.append(upBtn, downBtn, delBtn);
    top.append(visBtn, title, actions);

    // Bottom row: boolean ops + optional primitive controls (Sides / To Bezier)
    const bottom = document.createElement("div");
    bottom.className = "pryma-shapes-item-bottom";

    if (isBase) {
      const baseBadge = document.createElement("span");
      baseBadge.className = "pryma-shapes-base-badge";
      baseBadge.textContent = "Base";
      baseBadge.title = "Bottom-most closed shape — forms the base for shapes above it";
      bottom.appendChild(baseBadge);
    } else {
      const boolWrap = document.createElement("div");
      boolWrap.className = "pryma-shapes-bool-row";
      for (const def of BOOL_BUTTONS) {
        const btn = document.createElement("button");
        btn.type = "button";
        btn.className = "pryma-shapes-mini-btn pryma-shapes-bool-btn";
        if (item.boolOp === def.op) btn.classList.add("is-active");
        btn.title = def.title;
        btn.disabled = locked;
        setIcon(btn, def.icon, { size: 18, strokeWidth: 1.75 });
        btn.addEventListener("click", () => {
          this.mutateActiveShape((data) => {
            if (data.items[index]) data.items[index].boolOp = def.op;
          }, `Set Boolean Op: ${def.title}`);
        });
        boolWrap.appendChild(btn);
      }
      bottom.appendChild(boolWrap);
    }

    if (item.kind === "polygon") {
      const sidesWrap = document.createElement("label");
      sidesWrap.className = "pryma-shapes-inline-param";
      const sLbl = document.createElement("span");
      sLbl.textContent = "Sides";
      const sIn = document.createElement("input");
      sIn.type = "number";
      sIn.min = "3";
      sIn.max = "64";
      sIn.value = String(item.sides);
      sIn.className = "pryma-option-input pryma-shape-num-xs";
      sIn.disabled = locked;
      sIn.addEventListener("change", () => {
        const val = Number.parseInt(sIn.value, 10);
        const clamped = Number.isNaN(val) ? 5 : Math.max(3, Math.min(64, val));
        this.mutateActiveShape((data) => {
          const it = data.items[index];
          if (it && it.kind === "polygon") {
            it.sides = clamped;
            it.name = `${clamped}-gon`;
          }
        }, "Change Polygon Sides");
      });
      attachLabelScrub(sLbl, sIn, { dispatchChangeLive: true });
      sidesWrap.append(sLbl, sIn);
      bottom.appendChild(sidesWrap);
    }

    if (item.kind !== "path") {
      const convBtn = document.createElement("button");
      convBtn.type = "button";
      convBtn.className = "pryma-btn-compact pryma-shapes-mini-conv";
      convBtn.textContent = "Bezier";
      convBtn.title = "Convert primitive to editable Bezier path";
      convBtn.disabled = locked;
      convBtn.addEventListener("click", () => {
        this.mutateActiveShape((data) => {
          const it = data.items[index];
          if (it && it.kind !== "path") {
            data.items[index] = primitiveToPathItem(cloneShapeItem(it));
          }
        }, "Convert Shape to Bezier");
      });
      bottom.appendChild(convBtn);
    }

    row.append(top, bottom);
    return row;
  }
}
