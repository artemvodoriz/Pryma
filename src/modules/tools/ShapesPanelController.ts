import {
  attachLabelScrub,
  cloneShapeItem,
  cloneShapeLayerData,
  createToggleSwitch,
  getClampedRectCornerRadii,
  getIconSvg,
  isLinePrimitiveItem,
  isShapeLayer,
  mergeShapeItemsToPaths,
  nextShapeItemId,
  packedToHex,
  setIcon,
  type IconId,
  type LayerNode,
  type PrymaHub,
  type ShapeBoolOp,
  type ShapeItem,
  type ShapeLayerData,
  type ToggleSwitchHandle,
} from "../../core";

const BOOL_BUTTONS: Array<{ op: ShapeBoolOp; icon: IconId; title: string }> = [
  { op: "union", icon: "boolUnion", title: "Union" },
  { op: "subtract", icon: "boolSubtract", title: "Subtract" },
  { op: "intersect", icon: "boolIntersect", title: "Intersect" },
  { op: "exclude", icon: "boolExclude", title: "Exclude (XOR)" },
];

/**
 * Right-dock panel for editing the active shape layer's rasterization mode,
 * Fill/Stroke style, and boolean shape stack.
 */
export class ShapesPanelController {
  private readonly hub: PrymaHub;
  private readonly panelEl: HTMLElement;
  private readonly emptyEl: HTMLElement;
  private readonly contentEl: HTMLElement;
  private readonly layerNameEl: HTMLElement;

  private readonly fillSwitch: ToggleSwitchHandle;
  private readonly fillColorBtn: HTMLButtonElement;
  private readonly fillOpacityInput: HTMLInputElement;

  private readonly strokeSwitch: ToggleSwitchHandle;
  private readonly strokeColorBtn: HTMLButtonElement;
  private readonly strokeWidthInput: HTMLInputElement;
  private readonly strokeOpacityInput: HTMLInputElement;

  private readonly listEl: HTMLElement;
  private readonly primitiveInspectorEl: HTMLElement;
  private readonly mergeItemsBtn: HTMLButtonElement;

  private selectedItemIds = new Set<string>();
  private lastSelectedLayerId: string | null = null;
  private lastInspectedItemId: string | null = null;
  private cornersLinked = true;
  private ellipseLinked = true;
  private polygonLinked = true;
  private starLinked = true;
  private isPanelVisible = false;
  private isInternalEdit = false;
  private isEmittingSelection = false;
  private itemMenuEl: HTMLDivElement | null = null;
  private itemMenuCleanup: (() => void) | null = null;
  private readonly onWindowResize = () => this.positionPrimitiveInspector();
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
    this.emptyEl.append(emptyText);

    // Active content
    this.contentEl = document.createElement("div");
    this.contentEl.className = "pryma-shapes-content";

    // Header: active shape layer name
    const header = document.createElement("div");
    header.className = "pryma-shapes-header";
    this.layerNameEl = document.createElement("span");
    this.layerNameEl.className = "pryma-shapes-layer-name";
    header.append(this.layerNameEl);

    // Style section (no heading)
    const styleSection = document.createElement("div");
    styleSection.className = "pryma-shapes-section";

    // Fill group
    const fillGroup = document.createElement("div");
    fillGroup.className = "pryma-shapes-style-group";
    this.fillSwitch = createToggleSwitch({
      label: "Fill",
      checked: true,
      title: "Toggle shape fill",
      onChange: (checked) => {
        this.mutateActiveShape((data) => {
          data.fill.enabled = checked;
        }, "Toggle Shape Fill");
      },
    });
    const fillRow = document.createElement("div");
    fillRow.className = "pryma-shapes-style-row";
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
    fillOpLbl.title = "Fill opacity (%)";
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
    const fillParams = document.createElement("div");
    fillParams.className = "pryma-shapes-style-params";
    fillParams.append(fillOpLbl, this.fillOpacityInput);
    fillRow.append(this.fillColorBtn, fillParams);
    fillGroup.append(this.fillSwitch.row, fillRow);

    // Stroke group
    const strokeGroup = document.createElement("div");
    strokeGroup.className = "pryma-shapes-style-group";
    this.strokeSwitch = createToggleSwitch({
      label: "Stroke",
      checked: true,
      title: "Toggle shape stroke",
      onChange: (checked) => {
        this.mutateActiveShape((data) => {
          data.stroke.enabled = checked;
        }, "Toggle Shape Stroke");
      },
    });
    const strokeRow = document.createElement("div");
    strokeRow.className = "pryma-shapes-style-row";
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
    strokeWLbl.textContent = "W (px)";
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
    strokeOpLbl.textContent = "Op (%)";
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
    const strokeParams = document.createElement("div");
    strokeParams.className = "pryma-shapes-style-params";
    strokeParams.append(
      strokeWLbl,
      this.strokeWidthInput,
      strokeOpLbl,
      this.strokeOpacityInput
    );
    strokeRow.append(this.strokeColorBtn, strokeParams);
    strokeGroup.append(this.strokeSwitch.row, strokeRow);

    styleSection.append(fillGroup, strokeGroup);

    // Items / boolean stack section
    const itemsHeader = document.createElement("div");
    itemsHeader.className = "pryma-shapes-items-header";
    const itemsLabel = document.createElement("div");
    itemsLabel.className = "pryma-symmetry-section-label";
    itemsLabel.textContent = "Boolean Stack";
    this.mergeItemsBtn = document.createElement("button");
    this.mergeItemsBtn.type = "button";
    this.mergeItemsBtn.className = "pryma-btn-compact pryma-shapes-merge-btn";
    this.mergeItemsBtn.textContent = "Merge";
    this.mergeItemsBtn.title = "Select 2 or more closed shapes to merge into one shape";
    this.mergeItemsBtn.disabled = true;
    this.mergeItemsBtn.addEventListener("click", () => this.mergeSelectedItems());
    itemsHeader.append(itemsLabel, this.mergeItemsBtn);

    this.listEl = document.createElement("div");
    this.listEl.className = "pryma-shapes-list";
    this.listEl.addEventListener("contextmenu", (e) => {
      e.preventDefault();
    });

    this.primitiveInspectorEl = document.createElement("div");
    this.primitiveInspectorEl.className = "pryma-shapes-inspector-win";
    this.primitiveInspectorEl.hidden = true;
    this.primitiveInspectorEl.addEventListener("pointerdown", (e) => e.stopPropagation());
    this.primitiveInspectorEl.addEventListener("contextmenu", (e) => e.preventDefault());
    document.body.appendChild(this.primitiveInspectorEl);
    window.addEventListener("resize", this.onWindowResize);

    this.contentEl.append(
      header,
      styleSection,
      itemsHeader,
      this.listEl
    );
    this.panelEl.append(panelHeader, this.emptyEl, this.contentEl);

    this.hub.ui.registerRightPanel({
      id: "shapes",
      title: "Shapes",
      iconId: "shapePanel",
      iconSvg: getIconSvg("shapePanel"),
      element: this.panelEl,
      onShow: () => {
        this.isPanelVisible = true;
        this.render();
      },
      onHide: () => {
        this.isPanelVisible = false;
        this.closeItemContextMenu();
        this.primitiveInspectorEl.hidden = true;
      },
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
        badge.title = "Vector Shape — click to open Shapes panel";
        setIcon(badge, "shapePanel", { size: 14, strokeWidth: 1.9 });
        badge.addEventListener("pointerdown", (e) => e.stopPropagation());
        badge.addEventListener("click", (e) => {
          e.stopPropagation();
          this.hub.doc.setActiveNode(node.id);
          this.hub.ui.openRightPanel("shapes");
          this.render();
        });
        return badge;
      }),
      this.hub.registerLayerContextMenuContributor((node) => {
        if (!isShapeLayer(node)) return null;
        const locked = this.hub.doc.isNodeLocked(node);
        return {
          id: "shape-actions",
          label: "Shape",
          items: [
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
      this.hub.events.on("layer:selected", () => {
        this.closeItemContextMenu();
        const layer = this.getActiveShapeLayer();
        if (!layer && this.isPanelVisible) {
          this.hub.ui.closeRightPanel("shapes");
        }
        this.render();
      }),
      this.hub.events.on("layer:updated", () => this.render()),
      this.hub.events.on("layer:added", () => this.render()),
      this.hub.events.on("layer:removed", () => this.render()),
      this.hub.events.on("tabs:changed", () => this.render()),
      this.hub.events.on("settings:handedness-changed", () => {
        requestAnimationFrame(() => this.positionPrimitiveInspector());
      }),
      this.hub.events.on("shapes:changed", () => {
        if (!this.isInternalEdit) this.render();
      }),
      this.hub.events.on("shapes:select-items", ({ layerId, itemIds }) => {
        if (this.isEmittingSelection) return;
        const layer = this.getActiveShapeLayer();
        if (!layer || !layerId || layer.id !== layerId) {
          this.selectedItemIds.clear();
          this.lastSelectedLayerId = layer?.id ?? null;
          this.render();
          return;
        }
        const validIds = new Set(layer.shape.items.map((it) => it.id));
        this.lastSelectedLayerId = layer.id;
        this.selectedItemIds = new Set(itemIds.filter((id) => validIds.has(id)));
        this.render();
      })
    );
  }

  dispose(): void {
    this.closeItemContextMenu();
    window.removeEventListener("resize", this.onWindowResize);
    this.primitiveInspectorEl.remove();
    if (this.hub.selectedShapeItems?.layerId === this.lastSelectedLayerId) {
      this.hub.selectedShapeItems = null;
    }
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
    }, `Merge ${selectedItems.length} Shapes`);
    this.emitItemSelection(layer.id);
  }

  private emitItemSelection(layerId: string | null): void {
    const itemIds = layerId ? Array.from(this.selectedItemIds) : [];
    this.hub.selectedShapeItems =
      layerId && itemIds.length > 0 ? { layerId, itemIds } : null;
    this.isEmittingSelection = true;
    try {
      this.hub.events.emit("shapes:select-items", {
        layerId,
        itemIds,
      });
    } finally {
      this.isEmittingSelection = false;
    }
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
      this.primitiveInspectorEl.hidden = true;
      return;
    }

    if (this.lastSelectedLayerId !== layer.id) {
      this.selectedItemIds.clear();
      if (layer.shape.items.length === 1) {
        this.selectedItemIds.add(layer.shape.items[0].id);
      }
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
        ? `Merge ${selectedClosedCount} selected shapes into one shape`
        : "Select 2 or more closed shapes (Cmd/Ctrl+Click)";
    this.mergeItemsBtn.textContent =
      selectedClosedCount >= 2 ? `Merge (${selectedClosedCount})` : "Merge";

    this.layerNameEl.textContent = layer.name;

    this.fillSwitch.setChecked(data.fill.enabled);
    this.fillSwitch.setDisabled(locked);
    this.fillColorBtn.style.backgroundColor = packedToHex(data.fill.color);
    this.fillColorBtn.disabled = locked;
    this.fillOpacityInput.value = String(data.fill.opacity);
    this.fillOpacityInput.disabled = locked;

    this.strokeSwitch.setChecked(data.stroke.enabled);
    this.strokeSwitch.setDisabled(locked);
    this.strokeColorBtn.style.backgroundColor = packedToHex(data.stroke.color);
    this.strokeColorBtn.disabled = locked;
    this.strokeWidthInput.value = String(data.stroke.width);
    this.strokeWidthInput.disabled = locked;
    this.strokeOpacityInput.value = String(data.stroke.opacity);
    this.strokeOpacityInput.disabled = locked;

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

    this.renderPrimitiveInspector(layer, locked);
  }

  private createInspectorNumericField(options: {
    label: string;
    value: number;
    min: number;
    max: number;
    step?: number;
    disabled: boolean;
    title?: string;
    onPreview: (val: number) => void;
    onCommit: (before: ShapeLayerData, val: number) => void;
  }): { wrap: HTMLElement; input: HTMLInputElement } {
    const wrap = document.createElement("div");
    wrap.className = "pryma-shapes-insp-field";

    const lbl = document.createElement("span");
    lbl.className = "pryma-shapes-mini-label";
    lbl.textContent = options.label;
    if (options.title) lbl.title = options.title;

    const input = document.createElement("input");
    input.type = "number";
    input.min = String(options.min);
    input.max = String(options.max);
    input.step = String(options.step ?? 1);
    input.value = String(Math.round(options.value * 100) / 100);
    input.className = "pryma-option-input pryma-shapes-insp-input";
    input.disabled = options.disabled;
    if (options.title) input.title = options.title;

    let pendingBefore: ShapeLayerData | null = null;
    const clamp = (raw: string): number => {
      const n = Number.parseFloat(raw);
      if (!Number.isFinite(n)) return options.value;
      return Math.max(options.min, Math.min(options.max, n));
    };

    input.addEventListener("input", () => {
      if (options.disabled) return;
      const layer = this.getActiveShapeLayer();
      if (!layer) return;
      if (!pendingBefore) {
        pendingBefore = cloneShapeLayerData(layer.shape)!;
      }
      options.onPreview(clamp(input.value));
    });

    input.addEventListener("change", () => {
      if (options.disabled) return;
      const layer = this.getActiveShapeLayer();
      if (!layer) return;
      const before = pendingBefore ?? cloneShapeLayerData(layer.shape)!;
      pendingBefore = null;
      const val = clamp(input.value);
      input.value = String(Math.round(val * 100) / 100);
      options.onCommit(before, val);
    });

    input.addEventListener("keydown", (e) => {
      if (e.key === "Enter") {
        e.preventDefault();
        input.blur();
      } else if (e.key === "Escape" && pendingBefore) {
        e.preventDefault();
        e.stopPropagation();
        const layer = this.getActiveShapeLayer();
        if (layer) {
          this.isInternalEdit = true;
          this.hub.doc.setLayerShape(layer.id, pendingBefore, false);
          this.isInternalEdit = false;
        }
        pendingBefore = null;
        this.render();
        input.blur();
      }
    });

    attachLabelScrub(lbl, input, { dispatchChangeLive: false, pixelsPerStep: 4 });
    wrap.append(lbl, input);
    return { wrap, input };
  }

  private commitInspectorEdit(
    layerId: string,
    before: ShapeLayerData,
    mutator: (data: ShapeLayerData) => void,
    label: string
  ): void {
    const after = cloneShapeLayerData(before)!;
    mutator(after);
    if (JSON.stringify(before) === JSON.stringify(after)) {
      this.render();
      return;
    }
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

  private positionPrimitiveInspector(): void {
    if (this.primitiveInspectorEl.hidden) return;
    const host = this.panelEl.closest<HTMLElement>(".pryma-right-flyout") ?? this.panelEl;
    const rect = host.getBoundingClientRect();
    if (rect.width === 0 || rect.height === 0) {
      this.primitiveInspectorEl.hidden = true;
      return;
    }
    const winW = this.primitiveInspectorEl.offsetWidth || 204;
    const gap = 8;
    const left =
      this.hub.handedness === "left"
        ? Math.min(window.innerWidth - winW - 8, Math.round(rect.right + gap))
        : Math.max(8, Math.round(rect.left - winW - gap));
    const top = Math.max(8, Math.round(rect.top));
    this.primitiveInspectorEl.style.left = `${left}px`;
    this.primitiveInspectorEl.style.top = `${top}px`;
  }

  private renderPrimitiveInspector(
    layer: LayerNode & { shape: ShapeLayerData },
    locked: boolean
  ): void {
    if (!this.isPanelVisible || this.selectedItemIds.size !== 1) {
      this.lastInspectedItemId = null;
      this.primitiveInspectorEl.hidden = true;
      this.primitiveInspectorEl.innerHTML = "";
      return;
    }

    const selId = Array.from(this.selectedItemIds)[0];
    const index = layer.shape.items.findIndex((it) => it.id === selId);
    const item = index !== -1 ? layer.shape.items[index] : null;
    if (!item || (item.kind === "path" && !isLinePrimitiveItem(item))) {
      this.lastInspectedItemId = null;
      this.primitiveInspectorEl.hidden = true;
      this.primitiveInspectorEl.innerHTML = "";
      return;
    }

    if (item.id !== this.lastInspectedItemId) {
      this.lastInspectedItemId = item.id;
      if (item.kind === "rect") {
        const r = getClampedRectCornerRadii(item);
        this.cornersLinked =
          Math.abs(r[0] - r[1]) < 1e-3 &&
          Math.abs(r[0] - r[2]) < 1e-3 &&
          Math.abs(r[0] - r[3]) < 1e-3;
      } else if (item.kind === "ellipse") {
        this.ellipseLinked = Math.abs(item.rx - item.ry) < 1e-3;
      } else if (item.kind === "polygon") {
        this.polygonLinked = Math.abs(item.rx - item.ry) < 1e-3;
      } else if (item.kind === "star") {
        this.starLinked = Math.abs(item.rx - item.ry) < 1e-3;
      }
    }

    const layerId = layer.id;
    const primitiveTitle =
      item.kind === "rect"
        ? "Rectangle"
        : item.kind === "ellipse"
        ? "Ellipse"
        : item.kind === "triangle"
        ? "Triangle"
        : item.kind === "polygon"
        ? "Polygon"
        : item.kind === "star"
        ? "Star"
        : "Line";

    this.primitiveInspectorEl.innerHTML = "";
    const panelHeader = document.createElement("div");
    panelHeader.className = "pryma-panel-header";
    panelHeader.textContent = primitiveTitle;
    const bodyEl = document.createElement("div");
    bodyEl.className = "pryma-shapes-inspector-body";
    this.primitiveInspectorEl.append(panelHeader, bodyEl);
    this.primitiveInspectorEl.hidden = false;

    const headerTitle = { textContent: primitiveTitle };

    if (item.kind === "rect") {
      const sizeGrid = document.createElement("div");
      sizeGrid.className = "pryma-shapes-insp-grid";
      const wField = this.createInspectorNumericField({
        label: "W (px)",
        value: item.w,
        min: 1,
        max: 4096,
        disabled: locked,
        title: "Rectangle width (px)",
        onPreview: (val) => {
          this.previewActiveShape((d) => {
            const it = d.items[index];
            if (it && it.kind === "rect") {
              const cx = it.x + it.w / 2;
              it.w = val;
              it.x = cx - val / 2;
            }
          });
        },
        onCommit: (before, val) => {
          this.commitInspectorEdit(
            layerId,
            before,
            (d) => {
              const it = d.items[index];
              if (it && it.kind === "rect") {
                const cx = it.x + it.w / 2;
                it.w = val;
                it.x = cx - val / 2;
              }
            },
            "Change Rectangle Width"
          );
        },
      });
      const hField = this.createInspectorNumericField({
        label: "H (px)",
        value: item.h,
        min: 1,
        max: 4096,
        disabled: locked,
        title: "Rectangle height (px)",
        onPreview: (val) => {
          this.previewActiveShape((d) => {
            const it = d.items[index];
            if (it && it.kind === "rect") {
              const cy = it.y + it.h / 2;
              it.h = val;
              it.y = cy - val / 2;
            }
          });
        },
        onCommit: (before, val) => {
          this.commitInspectorEdit(
            layerId,
            before,
            (d) => {
              const it = d.items[index];
              if (it && it.kind === "rect") {
                const cy = it.y + it.h / 2;
                it.h = val;
                it.y = cy - val / 2;
              }
            },
            "Change Rectangle Height"
          );
        },
      });
      sizeGrid.append(wField.wrap, hField.wrap);
      bodyEl.appendChild(sizeGrid);

      // Corner radius controls
      const cornersHeader = document.createElement("div");
      cornersHeader.className = "pryma-shapes-insp-subheader";
      const cornersLbl = document.createElement("span");
      cornersLbl.className = "pryma-shapes-mini-label";
      cornersLbl.textContent = "Corners (px)";
      const linkBtn = document.createElement("button");
      linkBtn.type = "button";
      linkBtn.className = "pryma-icon-btn pryma-shapes-row-btn";
      if (this.cornersLinked) linkBtn.classList.add("is-active");
      linkBtn.disabled = locked;
      linkBtn.title = this.cornersLinked
        ? "Unlink corners to edit individually"
        : "Link all corners together";
      setIcon(linkBtn, this.cornersLinked ? "link" : "unlink");
      linkBtn.addEventListener("click", () => {
        this.cornersLinked = !this.cornersLinked;
        if (this.cornersLinked) {
          const r = getClampedRectCornerRadii(item);
          const unified = Math.max(r[0], r[1], r[2], r[3]);
          this.mutateActiveShape((d) => {
            const it = d.items[index];
            if (!it || it.kind !== "rect") return;
            if (unified <= 1e-4) delete it.cornerRadii;
            else it.cornerRadii = [unified, unified, unified, unified];
          }, "Link Rectangle Corners");
        } else {
          this.render();
        }
      });
      cornersHeader.append(cornersLbl, linkBtn);
      bodyEl.appendChild(cornersHeader);

      const maxR = Math.max(0, Math.floor((Math.min(item.w, item.h) / 2) * 100) / 100);
      const radii = getClampedRectCornerRadii(item);
      const cornersGrid = document.createElement("div");
      cornersGrid.className = "pryma-shapes-insp-grid";
      const cornerDefs: Array<{ label: string; idx: 0 | 1 | 2 | 3; title: string }> = [
        { label: "TL", idx: 0, title: "Top-left corner radius (px)" },
        { label: "TR", idx: 1, title: "Top-right corner radius (px)" },
        { label: "BL", idx: 3, title: "Bottom-left corner radius (px)" },
        { label: "BR", idx: 2, title: "Bottom-right corner radius (px)" },
      ];
      const cornerInputs: HTMLInputElement[] = [];
      const applyRadii = (
        d: ShapeLayerData,
        cornerIdx: 0 | 1 | 2 | 3,
        val: number
      ) => {
        const it = d.items[index];
        if (!it || it.kind !== "rect") return;
        const next: [number, number, number, number] = this.cornersLinked
          ? [val, val, val, val]
          : (() => {
              const cur = getClampedRectCornerRadii(it);
              cur[cornerIdx] = val;
              return cur;
            })();
        if (next.every((r) => r <= 1e-4)) delete it.cornerRadii;
        else it.cornerRadii = next;
      };
      for (const def of cornerDefs) {
        const field = this.createInspectorNumericField({
          label: def.label,
          value: radii[def.idx],
          min: 0,
          max: maxR,
          disabled: locked,
          title: def.title,
          onPreview: (val) => {
            if (this.cornersLinked) {
              const formatted = String(Math.round(val * 100) / 100);
              for (const ci of cornerInputs) ci.value = formatted;
            }
            this.previewActiveShape((d) => applyRadii(d, def.idx, val));
          },
          onCommit: (before, val) => {
            this.commitInspectorEdit(
              layerId,
              before,
              (d) => applyRadii(d, def.idx, val),
              this.cornersLinked
                ? "Change Rectangle Corner Radius"
                : `Change Rectangle ${def.label} Radius`
            );
          },
        });
        cornerInputs.push(field.input);
        cornersGrid.appendChild(field.wrap);
      }
      if (this.cornersLinked && !locked && cornerInputs[0]) {
        attachLabelScrub(cornersLbl, cornerInputs[0], {
          dispatchChangeLive: false,
          pixelsPerStep: 4,
        });
        cornersLbl.title = "Drag left/right to adjust all corners";
      }
      bodyEl.appendChild(cornersGrid);
      this.positionPrimitiveInspector();
      return;
    }

    if (item.kind === "ellipse") {
      const linkBtn = document.createElement("button");
      linkBtn.type = "button";
      linkBtn.className = "pryma-icon-btn pryma-shapes-row-btn";
      if (this.ellipseLinked) linkBtn.classList.add("is-active");
      linkBtn.disabled = locked;
      linkBtn.title = this.ellipseLinked
        ? "Unlink X/Y radii"
        : "Link X/Y radii (circle)";
      setIcon(linkBtn, this.ellipseLinked ? "link" : "unlink");
      linkBtn.addEventListener("click", () => {
        this.ellipseLinked = !this.ellipseLinked;
        if (this.ellipseLinked && Math.abs(item.rx - item.ry) >= 1e-3) {
          const r = Math.max(item.rx, item.ry);
          this.mutateActiveShape((d) => {
            const it = d.items[index];
            if (it && it.kind === "ellipse") {
              it.rx = r;
              it.ry = r;
            }
          }, "Make Ellipse Circular");
        } else {
          this.render();
        }
      });
      const ellipseRowHeader = document.createElement("div");
      ellipseRowHeader.className = "pryma-shapes-insp-subheader";
      const ellipseLbl = document.createElement("span");
      ellipseLbl.className = "pryma-shapes-mini-label";
      ellipseLbl.textContent = "Radii (px)";
      ellipseRowHeader.append(ellipseLbl, linkBtn);
      bodyEl.appendChild(ellipseRowHeader);

      const grid = document.createElement("div");
      grid.className = "pryma-shapes-insp-grid";
      let ryInput: HTMLInputElement | null = null;
      let rxInput: HTMLInputElement | null = null;
      const rxField = this.createInspectorNumericField({
        label: "RX (px)",
        value: item.rx,
        min: 0.5,
        max: 2048,
        step: 0.5,
        disabled: locked,
        title: "Horizontal radius (px)",
        onPreview: (val) => {
          if (this.ellipseLinked && ryInput) {
            ryInput.value = String(Math.round(val * 100) / 100);
          }
          this.previewActiveShape((d) => {
            const it = d.items[index];
            if (it && it.kind === "ellipse") {
              it.rx = val;
              if (this.ellipseLinked) it.ry = val;
            }
          });
        },
        onCommit: (before, val) => {
          this.commitInspectorEdit(
            layerId,
            before,
            (d) => {
              const it = d.items[index];
              if (it && it.kind === "ellipse") {
                it.rx = val;
                if (this.ellipseLinked) it.ry = val;
              }
            },
            "Change Ellipse Radius"
          );
        },
      });
      const ryField = this.createInspectorNumericField({
        label: "RY (px)",
        value: item.ry,
        min: 0.5,
        max: 2048,
        step: 0.5,
        disabled: locked,
        title: "Vertical radius (px)",
        onPreview: (val) => {
          if (this.ellipseLinked && rxInput) {
            rxInput.value = String(Math.round(val * 100) / 100);
          }
          this.previewActiveShape((d) => {
            const it = d.items[index];
            if (it && it.kind === "ellipse") {
              it.ry = val;
              if (this.ellipseLinked) it.rx = val;
            }
          });
        },
        onCommit: (before, val) => {
          this.commitInspectorEdit(
            layerId,
            before,
            (d) => {
              const it = d.items[index];
              if (it && it.kind === "ellipse") {
                it.ry = val;
                if (this.ellipseLinked) it.rx = val;
              }
            },
            "Change Ellipse Radius"
          );
        },
      });
      rxInput = rxField.input;
      ryInput = ryField.input;
      grid.append(rxField.wrap, ryField.wrap);
      bodyEl.appendChild(grid);
      this.positionPrimitiveInspector();
      return;
    }

    if (item.kind === "triangle" || item.kind === "polygon") {
      if (item.kind === "polygon") {
        const sizeHeader = document.createElement("div");
        sizeHeader.className = "pryma-shapes-insp-subheader";
        const sizeLbl = document.createElement("span");
        sizeLbl.className = "pryma-shapes-mini-label";
        sizeLbl.textContent = "Size (px)";
        const linkBtn = document.createElement("button");
        linkBtn.type = "button";
        linkBtn.className = "pryma-icon-btn pryma-shapes-row-btn";
        if (this.polygonLinked) linkBtn.classList.add("is-active");
        linkBtn.disabled = locked;
        linkBtn.title = this.polygonLinked
          ? "Unlink width and height"
          : "Link width and height";
        setIcon(linkBtn, this.polygonLinked ? "link" : "unlink");
        linkBtn.addEventListener("click", () => {
          this.polygonLinked = !this.polygonLinked;
          if (this.polygonLinked && Math.abs(item.rx - item.ry) >= 1e-3) {
            const r = Math.max(item.rx, item.ry);
            this.mutateActiveShape((d) => {
              const it = d.items[index];
              if (it && it.kind === "polygon") {
                it.rx = r;
                it.ry = r;
              }
            }, "Make Polygon Equal Size");
          } else {
            this.render();
          }
        });
        sizeHeader.append(sizeLbl, linkBtn);
        bodyEl.appendChild(sizeHeader);
      }

      const grid = document.createElement("div");
      grid.className = "pryma-shapes-insp-grid";
      const isLinked = item.kind === "polygon" && this.polygonLinked;
      let wInput: HTMLInputElement | null = null;
      let hInput: HTMLInputElement | null = null;
      const wField = this.createInspectorNumericField({
        label: "W (px)",
        value: item.rx * 2,
        min: 1,
        max: 4096,
        disabled: locked,
        title: `${headerTitle.textContent} width (px)`,
        onPreview: (val) => {
          if (isLinked && hInput) {
            hInput.value = String(Math.round(val * 100) / 100);
          }
          this.previewActiveShape((d) => {
            const it = d.items[index];
            if (it && (it.kind === "triangle" || it.kind === "polygon")) {
              it.rx = val / 2;
              if (isLinked) it.ry = val / 2;
            }
          });
        },
        onCommit: (before, val) => {
          this.commitInspectorEdit(
            layerId,
            before,
            (d) => {
              const it = d.items[index];
              if (it && (it.kind === "triangle" || it.kind === "polygon")) {
                it.rx = val / 2;
                if (isLinked) it.ry = val / 2;
              }
            },
            isLinked
              ? `Change ${headerTitle.textContent} Size`
              : `Change ${headerTitle.textContent} Width`
          );
        },
      });
      const hField = this.createInspectorNumericField({
        label: "H (px)",
        value: item.ry * 2,
        min: 1,
        max: 4096,
        disabled: locked,
        title: `${headerTitle.textContent} height (px)`,
        onPreview: (val) => {
          if (isLinked && wInput) {
            wInput.value = String(Math.round(val * 100) / 100);
          }
          this.previewActiveShape((d) => {
            const it = d.items[index];
            if (it && (it.kind === "triangle" || it.kind === "polygon")) {
              it.ry = val / 2;
              if (isLinked) it.rx = val / 2;
            }
          });
        },
        onCommit: (before, val) => {
          this.commitInspectorEdit(
            layerId,
            before,
            (d) => {
              const it = d.items[index];
              if (it && (it.kind === "triangle" || it.kind === "polygon")) {
                it.ry = val / 2;
                if (isLinked) it.rx = val / 2;
              }
            },
            isLinked
              ? `Change ${headerTitle.textContent} Size`
              : `Change ${headerTitle.textContent} Height`
          );
        },
      });
      wInput = wField.input;
      hInput = hField.input;
      grid.append(wField.wrap, hField.wrap);
      bodyEl.appendChild(grid);

      if (item.kind === "polygon") {
        const sidesField = this.createInspectorNumericField({
          label: "Sides",
          value: item.sides,
          min: 3,
          max: 64,
          disabled: locked,
          title: "Number of polygon sides",
          onPreview: (val) => {
            const s = Math.max(3, Math.min(64, Math.round(val)));
            this.previewActiveShape((d) => {
              const it = d.items[index];
              if (it && it.kind === "polygon") {
                it.sides = s;
                it.name = `${s}-gon`;
              }
            });
          },
          onCommit: (before, val) => {
            const s = Math.max(3, Math.min(64, Math.round(val)));
            this.commitInspectorEdit(
              layerId,
              before,
              (d) => {
                const it = d.items[index];
                if (it && it.kind === "polygon") {
                  it.sides = s;
                  it.name = `${s}-gon`;
                }
              },
              "Change Polygon Sides"
            );
          },
        });
        bodyEl.appendChild(sidesField.wrap);
      }

      const maxCornerR = Math.max(
        0,
        Math.floor(Math.min(item.rx, item.ry) * 100) / 100
      );
      const cornerField = this.createInspectorNumericField({
        label: "Corners (px)",
        value: item.cornerRadius ?? 0,
        min: 0,
        max: maxCornerR,
        disabled: locked,
        title: `Uniform ${headerTitle.textContent.toLowerCase()} corner radius (px)`,
        onPreview: (val) => {
          this.previewActiveShape((d) => {
            const it = d.items[index];
            if (it && (it.kind === "triangle" || it.kind === "polygon")) {
              if (val <= 1e-4) delete it.cornerRadius;
              else it.cornerRadius = val;
            }
          });
        },
        onCommit: (before, val) => {
          this.commitInspectorEdit(
            layerId,
            before,
            (d) => {
              const it = d.items[index];
              if (it && (it.kind === "triangle" || it.kind === "polygon")) {
                if (val <= 1e-4) delete it.cornerRadius;
                else it.cornerRadius = val;
              }
            },
            `Change ${headerTitle.textContent} Corner Radius`
          );
        },
      });
      bodyEl.appendChild(cornerField.wrap);
      this.positionPrimitiveInspector();
      return;
    }

    if (item.kind === "star") {
      const sizeHeader = document.createElement("div");
      sizeHeader.className = "pryma-shapes-insp-subheader";
      const sizeLbl = document.createElement("span");
      sizeLbl.className = "pryma-shapes-mini-label";
      sizeLbl.textContent = "Size (px)";
      const linkBtn = document.createElement("button");
      linkBtn.type = "button";
      linkBtn.className = "pryma-icon-btn pryma-shapes-row-btn";
      if (this.starLinked) linkBtn.classList.add("is-active");
      linkBtn.disabled = locked;
      linkBtn.title = this.starLinked
        ? "Unlink width and height"
        : "Link width and height";
      setIcon(linkBtn, this.starLinked ? "link" : "unlink");
      linkBtn.addEventListener("click", () => {
        this.starLinked = !this.starLinked;
        if (this.starLinked && Math.abs(item.rx - item.ry) >= 1e-3) {
          const r = Math.max(item.rx, item.ry);
          this.mutateActiveShape((d) => {
            const it = d.items[index];
            if (it && it.kind === "star") {
              it.rx = r;
              it.ry = r;
            }
          }, "Make Star Equal Size");
        } else {
          this.render();
        }
      });
      sizeHeader.append(sizeLbl, linkBtn);
      bodyEl.appendChild(sizeHeader);

      const sizeGrid = document.createElement("div");
      sizeGrid.className = "pryma-shapes-insp-grid";
      let wInput: HTMLInputElement | null = null;
      let hInput: HTMLInputElement | null = null;
      const wField = this.createInspectorNumericField({
        label: "W (px)",
        value: item.rx * 2,
        min: 1,
        max: 4096,
        disabled: locked,
        title: "Star width (px)",
        onPreview: (val) => {
          if (this.starLinked && hInput) {
            hInput.value = String(Math.round(val * 100) / 100);
          }
          this.previewActiveShape((d) => {
            const it = d.items[index];
            if (it && it.kind === "star") {
              it.rx = val / 2;
              if (this.starLinked) it.ry = val / 2;
            }
          });
        },
        onCommit: (before, val) => {
          this.commitInspectorEdit(
            layerId,
            before,
            (d) => {
              const it = d.items[index];
              if (it && it.kind === "star") {
                it.rx = val / 2;
                if (this.starLinked) it.ry = val / 2;
              }
            },
            this.starLinked ? "Change Star Size" : "Change Star Width"
          );
        },
      });
      const hField = this.createInspectorNumericField({
        label: "H (px)",
        value: item.ry * 2,
        min: 1,
        max: 4096,
        disabled: locked,
        title: "Star height (px)",
        onPreview: (val) => {
          if (this.starLinked && wInput) {
            wInput.value = String(Math.round(val * 100) / 100);
          }
          this.previewActiveShape((d) => {
            const it = d.items[index];
            if (it && it.kind === "star") {
              it.ry = val / 2;
              if (this.starLinked) it.rx = val / 2;
            }
          });
        },
        onCommit: (before, val) => {
          this.commitInspectorEdit(
            layerId,
            before,
            (d) => {
              const it = d.items[index];
              if (it && it.kind === "star") {
                it.ry = val / 2;
                if (this.starLinked) it.rx = val / 2;
              }
            },
            this.starLinked ? "Change Star Size" : "Change Star Height"
          );
        },
      });
      wInput = wField.input;
      hInput = hField.input;
      sizeGrid.append(wField.wrap, hField.wrap);
      bodyEl.appendChild(sizeGrid);

      const starParamsGrid = document.createElement("div");
      starParamsGrid.className = "pryma-shapes-insp-grid";
      const pointsField = this.createInspectorNumericField({
        label: "Points",
        value: item.points,
        min: 3,
        max: 64,
        disabled: locked,
        title: "Number of star points",
        onPreview: (val) => {
          const p = Math.max(3, Math.min(64, Math.round(val)));
          this.previewActiveShape((d) => {
            const it = d.items[index];
            if (it && it.kind === "star") {
              it.points = p;
              it.name = `${p}-pt Star`;
            }
          });
        },
        onCommit: (before, val) => {
          const p = Math.max(3, Math.min(64, Math.round(val)));
          this.commitInspectorEdit(
            layerId,
            before,
            (d) => {
              const it = d.items[index];
              if (it && it.kind === "star") {
                it.points = p;
                it.name = `${p}-pt Star`;
              }
            },
            "Change Star Points"
          );
        },
      });
      const innerRatioField = this.createInspectorNumericField({
        label: "Inner (%)",
        value: Math.round(item.innerRatio * 100),
        min: 5,
        max: 95,
        disabled: locked,
        title: "Inner radius ratio relative to outer radius (%)",
        onPreview: (val) => {
          const r = Math.max(0.05, Math.min(0.95, val / 100));
          this.previewActiveShape((d) => {
            const it = d.items[index];
            if (it && it.kind === "star") it.innerRatio = r;
          });
        },
        onCommit: (before, val) => {
          const r = Math.max(0.05, Math.min(0.95, val / 100));
          this.commitInspectorEdit(
            layerId,
            before,
            (d) => {
              const it = d.items[index];
              if (it && it.kind === "star") it.innerRatio = r;
            },
            "Change Star Inner Radius"
          );
        },
      });
      starParamsGrid.append(pointsField.wrap, innerRatioField.wrap);
      bodyEl.appendChild(starParamsGrid);

      const maxStarR = Math.max(
        0,
        Math.floor(Math.min(item.rx, item.ry) * 100) / 100
      );
      const radiiGrid = document.createElement("div");
      radiiGrid.className = "pryma-shapes-insp-grid";
      const outerRField = this.createInspectorNumericField({
        label: "Outer R (px)",
        value: item.outerRadius ?? 0,
        min: 0,
        max: maxStarR,
        disabled: locked,
        title: "Outer tip rounding radius (px)",
        onPreview: (val) => {
          this.previewActiveShape((d) => {
            const it = d.items[index];
            if (it && it.kind === "star") {
              if (val <= 1e-4) delete it.outerRadius;
              else it.outerRadius = val;
            }
          });
        },
        onCommit: (before, val) => {
          this.commitInspectorEdit(
            layerId,
            before,
            (d) => {
              const it = d.items[index];
              if (it && it.kind === "star") {
                if (val <= 1e-4) delete it.outerRadius;
                else it.outerRadius = val;
              }
            },
            "Change Star Outer Rounding"
          );
        },
      });
      const innerRField = this.createInspectorNumericField({
        label: "Inner R (px)",
        value: item.innerRadius ?? 0,
        min: 0,
        max: maxStarR,
        disabled: locked,
        title: "Inner valley rounding radius (px)",
        onPreview: (val) => {
          this.previewActiveShape((d) => {
            const it = d.items[index];
            if (it && it.kind === "star") {
              if (val <= 1e-4) delete it.innerRadius;
              else it.innerRadius = val;
            }
          });
        },
        onCommit: (before, val) => {
          this.commitInspectorEdit(
            layerId,
            before,
            (d) => {
              const it = d.items[index];
              if (it && it.kind === "star") {
                if (val <= 1e-4) delete it.innerRadius;
                else it.innerRadius = val;
              }
            },
            "Change Star Inner Rounding"
          );
        },
      });
      radiiGrid.append(outerRField.wrap, innerRField.wrap);
      bodyEl.appendChild(radiiGrid);

      this.positionPrimitiveInspector();
      return;
    }

    if (isLinePrimitiveItem(item)) {
      const a = item.anchors[0];
      const b = item.anchors[1];
      const dx = b.x - a.x;
      const dy = b.y - a.y;
      const curLen = Math.max(1, Math.hypot(dx, dy));
      const applyLength = (d: ShapeLayerData, val: number) => {
        const it = d.items[index];
        if (!it || !isLinePrimitiveItem(it)) return;
        const p0 = it.anchors[0];
        const p1 = it.anchors[1];
        const lx = p1.x - p0.x;
        const ly = p1.y - p0.y;
        const len = Math.hypot(lx, ly);
        const ux = len > 1e-4 ? lx / len : 1;
        const uy = len > 1e-4 ? ly / len : 0;
        const mx = (p0.x + p1.x) / 2;
        const my = (p0.y + p1.y) / 2;
        const half = val / 2;
        p0.x = mx - ux * half;
        p0.y = my - uy * half;
        p1.x = mx + ux * half;
        p1.y = my + uy * half;
      };
      const lenField = this.createInspectorNumericField({
        label: "Length (px)",
        value: curLen,
        min: 1,
        max: 8192,
        disabled: locked,
        title: "Line length (px)",
        onPreview: (val) => {
          this.previewActiveShape((d) => applyLength(d, val));
        },
        onCommit: (before, val) => {
          this.commitInspectorEdit(
            layerId,
            before,
            (d) => applyLength(d, val),
            "Change Line Length"
          );
        },
      });
      bodyEl.appendChild(lenField.wrap);
      this.positionPrimitiveInspector();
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
    row.addEventListener("contextmenu", (e) => {
      e.preventDefault();
      e.stopPropagation();
      if (!this.selectedItemIds.has(item.id)) {
        this.selectedItemIds.clear();
        this.selectedItemIds.add(item.id);
        this.emitItemSelection(this.lastSelectedLayerId);
        this.render();
      }
      this.openItemContextMenu(e.clientX, e.clientY, item, index, total, locked, isBase);
    });

    const top = document.createElement("div");
    top.className = "pryma-shapes-item-top";

    const visBtn = document.createElement("button");
    visBtn.type = "button";
    visBtn.className = "pryma-icon-btn pryma-shapes-row-btn";
    visBtn.title = item.visible ? "Hide shape" : "Show shape";
    visBtn.disabled = locked;
    setIcon(visBtn, item.visible ? "eyeOpen" : "eyeClosed");
    visBtn.addEventListener("click", () => {
      this.mutateActiveShape((data) => {
        if (data.items[index]) data.items[index].visible = !item.visible;
      }, item.visible ? "Hide Shape" : "Show Shape");
    });

    const title = document.createElement("span");
    title.className = "pryma-shapes-item-title";
    const label =
      item.kind === "path"
        ? item.closed
          ? `${item.name} (${item.anchors.length})`
          : item.name === "Line" && item.anchors.length === 2
          ? "Line"
          : `Open ${item.name} (${item.anchors.length})`
        : item.kind === "polygon"
        ? `Polygon (${item.sides})`
        : item.kind === "star"
        ? `Star (${item.points})`
        : item.name;
    title.textContent = `${index + 1}. ${label}`;

    const actions = document.createElement("div");
    actions.className = "pryma-shapes-item-actions";

    const upBtn = document.createElement("button");
    upBtn.type = "button";
    upBtn.className = "pryma-icon-btn pryma-shapes-row-btn";
    upBtn.title = "Move up (cuts into shapes below)";
    upBtn.disabled = locked || index >= total - 1;
    setIcon(upBtn, "chevronUp");
    upBtn.addEventListener("click", () => {
      this.mutateActiveShape((data) => {
        if (index >= data.items.length - 1) return;
        const [moved] = data.items.splice(index, 1);
        data.items.splice(index + 1, 0, moved);
      }, "Reorder Shape Up");
    });

    const downBtn = document.createElement("button");
    downBtn.type = "button";
    downBtn.className = "pryma-icon-btn pryma-shapes-row-btn";
    downBtn.title = "Move down (closer to base)";
    downBtn.disabled = locked || index === 0;
    setIcon(downBtn, "chevronDown");
    downBtn.addEventListener("click", () => {
      this.mutateActiveShape((data) => {
        if (index <= 0) return;
        const [moved] = data.items.splice(index, 1);
        data.items.splice(index - 1, 0, moved);
      }, "Reorder Shape Down");
    });

    const delBtn = document.createElement("button");
    delBtn.type = "button";
    delBtn.className = "pryma-icon-btn pryma-shapes-row-btn is-danger";
    delBtn.title = "Delete shape";
    delBtn.disabled = locked;
    setIcon(delBtn, "trash");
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
        btn.className = "pryma-icon-btn pryma-shapes-row-btn";
        if (item.boolOp === def.op) btn.classList.add("is-active");
        btn.title = def.title;
        btn.disabled = locked;
        setIcon(btn, def.icon);
        btn.addEventListener("click", () => {
          this.mutateActiveShape((data) => {
            if (data.items[index]) data.items[index].boolOp = def.op;
          }, `Set Boolean Op: ${def.title}`);
        });
        boolWrap.appendChild(btn);
      }
      bottom.appendChild(boolWrap);
    }

    row.append(top, bottom);
    return row;
  }

  private closeItemContextMenu(): void {
    if (this.itemMenuCleanup) {
      this.itemMenuCleanup();
      this.itemMenuCleanup = null;
    }
    if (this.itemMenuEl) {
      this.itemMenuEl.remove();
      this.itemMenuEl = null;
    }
  }

  private openItemContextMenu(
    clientX: number,
    clientY: number,
    item: ShapeItem,
    index: number,
    total: number,
    locked: boolean,
    isBase: boolean
  ): void {
    this.closeItemContextMenu();

    const menu = document.createElement("div");
    menu.className = "pryma-context-menu";
    menu.addEventListener("pointerdown", (ev) => ev.stopPropagation());
    menu.addEventListener("contextmenu", (ev) => ev.preventDefault());

    const addItem = (
      label: string,
      onClick: () => void,
      options?: { disabled?: boolean; checked?: boolean; danger?: boolean }
    ) => {
      const btn = document.createElement("button");
      btn.type = "button";
      btn.className = "pryma-context-item";
      if (options?.danger) btn.classList.add("is-danger");
      btn.disabled = Boolean(options?.disabled);
      const labelEl = document.createElement("span");
      labelEl.textContent = label;
      btn.appendChild(labelEl);
      if (options?.checked) {
        const checkEl = document.createElement("span");
        checkEl.className = "pryma-context-check";
        checkEl.textContent = "✓";
        btn.appendChild(checkEl);
      }
      btn.addEventListener("click", () => {
        this.closeItemContextMenu();
        onClick();
      });
      menu.appendChild(btn);
    };

    const addDivider = () => {
      const div = document.createElement("div");
      div.className = "pryma-context-divider";
      menu.appendChild(div);
    };

    const isTop = index >= total - 1;
    const isBottom = index <= 0;

    // 1. Reorder actions
    addItem(
      "Move Up",
      () => {
        this.mutateActiveShape((data) => {
          if (index >= data.items.length - 1) return;
          const [moved] = data.items.splice(index, 1);
          data.items.splice(index + 1, 0, moved);
        }, "Reorder Shape Up");
      },
      { disabled: locked || isTop }
    );
    addItem(
      "Move Down",
      () => {
        this.mutateActiveShape((data) => {
          if (index <= 0) return;
          const [moved] = data.items.splice(index, 1);
          data.items.splice(index - 1, 0, moved);
        }, "Reorder Shape Down");
      },
      { disabled: locked || isBottom }
    );
    addItem(
      "Bring to Top",
      () => {
        this.mutateActiveShape((data) => {
          if (index >= data.items.length - 1) return;
          const [moved] = data.items.splice(index, 1);
          data.items.push(moved);
        }, "Bring Shape to Top");
      },
      { disabled: locked || isTop }
    );
    addItem(
      "Send to Bottom",
      () => {
        this.mutateActiveShape((data) => {
          if (index <= 0) return;
          const [moved] = data.items.splice(index, 1);
          data.items.unshift(moved);
        }, "Send Shape to Bottom");
      },
      { disabled: locked || isBottom }
    );

    // 2. Boolean mode switches
    addDivider();
    for (const def of BOOL_BUTTONS) {
      addItem(
        def.title,
        () => {
          this.mutateActiveShape((data) => {
            if (data.items[index]) data.items[index].boolOp = def.op;
          }, `Set Boolean Op: ${def.title}`);
        },
        {
          disabled: locked || isBase,
          checked: !isBase && item.boolOp === def.op,
        }
      );
    }

    // 3. Duplicate & Extract
    addDivider();
    addItem(
      "Duplicate Shape",
      () => {
        const prefix = item.kind === "path" ? "path" : item.kind;
        const copy = cloneShapeItem(item);
        copy.id = nextShapeItemId(prefix);
        this.selectedItemIds.clear();
        this.selectedItemIds.add(copy.id);
        this.mutateActiveShape((data) => {
          data.items.splice(Math.min(index + 1, data.items.length), 0, copy);
        }, `Duplicate ${item.name}`);
        this.emitItemSelection(this.lastSelectedLayerId);
      },
      { disabled: locked }
    );
    addItem(
      "Extract to New Layer",
      () => this.extractItemToNewLayer(index),
      { disabled: locked || total <= 1 }
    );

    // 4. Destructive delete
    addDivider();
    addItem(
      "Delete Shape",
      () => {
        this.mutateActiveShape((data) => {
          data.items.splice(index, 1);
        }, `Delete ${item.name}`);
      },
      { disabled: locked, danger: true }
    );

    document.body.appendChild(menu);
    const rect = menu.getBoundingClientRect();
    const x = Math.min(clientX, window.innerWidth - rect.width - 8);
    const y = Math.min(clientY, window.innerHeight - rect.height - 8);
    menu.style.left = `${Math.max(8, x)}px`;
    menu.style.top = `${Math.max(8, y)}px`;

    const onPointerDown = (ev: PointerEvent) => {
      if (ev.target instanceof Node && !menu.contains(ev.target)) {
        this.closeItemContextMenu();
      }
    };
    const onKeyDown = (ev: KeyboardEvent) => {
      if (ev.key === "Escape") {
        ev.preventDefault();
        ev.stopPropagation();
        this.closeItemContextMenu();
      }
    };
    window.addEventListener("pointerdown", onPointerDown, true);
    window.addEventListener("keydown", onKeyDown, true);
    this.itemMenuEl = menu;
    this.itemMenuCleanup = () => {
      window.removeEventListener("pointerdown", onPointerDown, true);
      window.removeEventListener("keydown", onKeyDown, true);
    };
  }

  private extractItemToNewLayer(index: number): void {
    const layer = this.getActiveShapeLayer();
    if (!layer || this.hub.doc.isNodeLocked(layer)) return;
    if (layer.shape.items.length <= 1) return;
    const target = layer.shape.items[index];
    if (!target) return;

    const doc = this.hub.doc;
    const layerId = layer.id;
    const loc = doc.getNodeLocation(layerId);
    if (!loc) return;

    const beforeSource = cloneShapeLayerData(layer.shape)!;
    const afterSource = cloneShapeLayerData(layer.shape)!;
    afterSource.items.splice(index, 1);

    const extractedItem = cloneShapeItem(target);
    extractedItem.boolOp = "union";
    const newShape: ShapeLayerData = {
      version: 1,
      fill: { ...layer.shape.fill },
      stroke: { ...layer.shape.stroke },
      items: [extractedItem],
    };
    const newLayer = doc.createShapeLayerNode(newShape, target.name, loc.parentId);
    newLayer.opacity = layer.opacity;
    newLayer.blendMode = layer.blendMode;
    newLayer.maskMode = layer.maskMode;
    const insertIndex = loc.index + 1;

    this.hub.history.execute({
      id: crypto.randomUUID(),
      label: `Extract ${target.name} to New Layer`,
      execute: () => {
        this.isInternalEdit = true;
        doc.setLayerShape(layerId, afterSource, false);
        doc.insertNode(newLayer, loc.parentId, insertIndex);
        doc.setActiveNode(newLayer.id);
        this.isInternalEdit = false;
        this.selectedItemIds.clear();
        this.selectedItemIds.add(extractedItem.id);
        this.lastSelectedLayerId = newLayer.id;
        this.emitItemSelection(newLayer.id);
        this.render();
      },
      undo: () => {
        this.isInternalEdit = true;
        doc.removeNode(newLayer.id);
        doc.setLayerShape(layerId, beforeSource, false);
        doc.setActiveNode(layerId);
        this.isInternalEdit = false;
        this.selectedItemIds.clear();
        this.selectedItemIds.add(target.id);
        this.lastSelectedLayerId = layerId;
        this.emitItemSelection(layerId);
        this.render();
      },
    });
  }
}
