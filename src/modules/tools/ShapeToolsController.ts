import {
  attachLabelScrub,
  canCloseShapePath,
  cloneShapeAnchor,
  cloneShapeItem,
  cloneShapeLayerData,
  closeShapePath,
  createDefaultShapeLayerData,
  createToggleSwitch,
  deleteShapePathSegment,
  evaluateTimelineOverrides,
  getNodeTimelineOffset,
  hasBezierHandles,
  hexToPacked,
  hitTestShapeSegment,
  isInputFocused,
  isNodeHiddenByTimeline,
  isShapeLayer,
  mirrorShapeItemWithSymmetry,
  nextShapeItemId,
  packedToHex,
  primitiveToPathItem,
  reverseShapePath,
  setIcon,
  shapeLayerDataEqual,
  showConfirmDialog,
  splitCubicBezier,
  translateShapeItem,
  type DocumentNode,
  type IconId,
  type LayerNode,
  type PrymaHub,
  type ShapeAnchor,
  type ShapeBoolOp,
  type ShapeFillStyle,
  type ShapeItem,
  type ShapeLayerData,
  type ShapePathItem,
  type ShapePrimitiveKind,
  type ShapeStrokeStyle,
  type ShapeVec2,
  type ToggleSwitchHandle,
  type ToolId,
  type ViewportPointerPayload,
} from "../../core";

export type ShapeTargetMode = "new" | ShapeBoolOp;

const PRIMITIVE_DEFS: Array<{
  kind: ShapePrimitiveKind;
  icon: IconId;
  title: string;
}> = [
  { kind: "rect", icon: "shapeRect", title: "Rectangle / Square (Shift: square, Alt: center)" },
  { kind: "ellipse", icon: "shapeEllipse", title: "Ellipse / Circle (Shift: circle, Alt: center)" },
  { kind: "triangle", icon: "shapeTriangle", title: "Triangle (Shift: equal sides, Alt: center)" },
  { kind: "polygon", icon: "shapePolygon", title: "Polygon (variable sides, Alt: center)" },
  { kind: "star", icon: "shapeStar", title: "Star (variable points, Alt: center)" },
  { kind: "line", icon: "shapeLine", title: "Line (Shift: 45° angle, Alt: center)" },
];

const BOOL_OP_DEFS: Array<{
  mode: ShapeTargetMode;
  icon: IconId;
  title: string;
}> = [
  { mode: "new", icon: "plusSquare", title: "Mode: New Layer" },
  { mode: "union", icon: "boolUnion", title: "Union (add to active shape layer)" },
  { mode: "subtract", icon: "boolSubtract", title: "Subtract (cut from active shape layer)" },
  { mode: "intersect", icon: "boolIntersect", title: "Intersect with active shape layer)" },
  { mode: "exclude", icon: "boolExclude", title: "Exclude / XOR with active shape layer" },
];

const PRIMITIVE_LABELS: Record<ShapePrimitiveKind, string> = {
  rect: "Rectangle",
  ellipse: "Ellipse",
  triangle: "Triangle",
  polygon: "Polygon",
  star: "Star",
  line: "Line",
};

type SelectedAnchorRef = { itemId: string; index: number };

type PenDragState =
  | {
      kind: "draft-handle";
      anchorIndex: number;
      startPos: ShapeVec2;
      moved: boolean;
    }
  | {
      kind: "box-select";
      startPos: ShapeVec2;
      additive: boolean;
      baseSelection: SelectedAnchorRef[];
    }
  | {
      kind: "edit-anchor";
      layerId: string;
      itemId: string;
      anchorIndex: number;
      startPos: ShapeVec2;
      origAnchor: ShapeAnchor;
      beforeShape: ShapeLayerData;
      moved: boolean;
      altMode: boolean;
      group?: Array<{ itemId: string; index: number; origAnchor: ShapeAnchor }>;
    }
  | {
      kind: "edit-handle";
      layerId: string;
      itemId: string;
      anchorIndex: number;
      side: "in" | "out";
      origAnchor: ShapeAnchor;
      beforeShape: ShapeLayerData;
      breakSymmetry: boolean;
      moved: boolean;
    }
  | {
      kind: "edit-segment";
      layerId: string;
      itemId: string;
      segmentIndex: number;
      t: number;
      startPos: ShapeVec2;
      origA: ShapeAnchor;
      origB: ShapeAnchor;
      beforeShape: ShapeLayerData;
      moved: boolean;
    };

/**
 * Coordinates the Shapes (U) and Pen (P) vector tools inside ToolsModule.
 * Uses non-destructive ShapeLayerData stored on LayerNode with live pixel rasterization.
 */
export class ShapeToolsController {
  private readonly hub: PrymaHub;
  private activeTool: ToolId = "pencil";
  private zoom = 1;

  // Persistent tool settings
  private primitive: ShapePrimitiveKind = "rect";
  private sides = 5;
  private starPoints = 5;
  private starInnerRatio = 0.45;
  private targetMode: ShapeTargetMode = "new";
  private fill: ShapeFillStyle = {
    enabled: true,
    color: hexToPacked("#5acfed", 255),
    opacity: 100,
  };
  private stroke: ShapeStrokeStyle = {
    enabled: true,
    color: hexToPacked("#18181b", 255),
    width: 1,
    opacity: 100,
  };

  // Dragging state for primitive creation (Shapes)
  private isDraggingPrimitive = false;
  private dragStart: ShapeVec2 = { x: 0, y: 0 };
  private dragItem: ShapeItem | null = null;
  private dragItemId: string | null = null;
  private dragOffsetNodeId: string | null = null;

  // Pen drafting & Bezier editing state
  private draftPath: ShapePathItem | null = null;
  private draftCursor: ShapeVec2 | null = null;
  private draftOffsetNodeId: string | null = null;
  private draftEditOrigin: {
    layerId: string;
    itemId: string;
    beforeShape: ShapeLayerData;
  } | null = null;
  private activeItemId: string | null = null;
  private selectedAnchorIndex: number | null = null;
  private selectedAnchors: SelectedAnchorRef[] = [];
  private selectBox: { x0: number; y0: number; x1: number; y1: number } | null = null;
  private hoveredItemId: string | null = null;
  private hoveredAnchorIndex: number | null = null;
  private hoveredSegment: { itemId: string; segmentIndex: number } | null = null;
  private penDrag: PenDragState | null = null;

  // UI elements mounted inside ToolsModule's options bar
  readonly root: HTMLElement;
  private readonly primitiveGroup: HTMLElement;
  private readonly primitiveButtons = new Map<ShapePrimitiveKind, HTMLButtonElement>();
  private readonly sidesGroup: HTMLElement;
  private readonly sidesLabel: HTMLSpanElement;
  private readonly sidesInput: HTMLInputElement;
  private readonly boolGroup: HTMLElement;
  private readonly boolButtons = new Map<ShapeTargetMode, HTMLButtonElement>();

  private readonly fillSwitch: ToggleSwitchHandle;
  private readonly fillColorBtn: HTMLButtonElement;
  private readonly fillOpacityInput: HTMLInputElement;

  private readonly strokeSwitch: ToggleSwitchHandle;
  private readonly strokeColorBtn: HTMLButtonElement;
  private readonly strokeWidthInput: HTMLInputElement;
  private readonly strokeOpacityInput: HTMLInputElement;

  private isSyncingUi = false;
  private convertPromptOpen = false;
  private lastTabId: string | null = null;
  private anchorMenuEl: HTMLDivElement | null = null;
  private anchorMenuCleanup: (() => void) | null = null;
  private readonly unsubscribers: Array<() => void> = [];

  constructor(hub: PrymaHub) {
    this.hub = hub;

    const docState = this.hub.doc.getState();
    this.fill.color = docState.primaryColor >>> 0;
    this.stroke.color = docState.secondaryColor >>> 0;

    this.root = document.createElement("div");
    this.root.className = "pryma-option-group pryma-shape-options";
    this.root.style.display = "none";

    // 1. Primitive buttons (visible for Shapes tool)
    this.primitiveGroup = document.createElement("div");
    this.primitiveGroup.className = "pryma-option-group";
    for (const def of PRIMITIVE_DEFS) {
      const btn = document.createElement("button");
      btn.type = "button";
      btn.className = "pryma-btn-compact pryma-shape-icon-btn";
      btn.title = def.title;
      btn.setAttribute("aria-label", def.title);
      setIcon(btn, def.icon, { size: 14, strokeWidth: 1.9 });
      btn.addEventListener("click", () => {
        this.primitive = def.kind;
        this.syncUi();
        this.emitSettings();
      });
      this.primitiveButtons.set(def.kind, btn);
      this.primitiveGroup.appendChild(btn);
    }

    // 2. Polygon sides / Star points input
    this.sidesGroup = document.createElement("label");
    this.sidesGroup.className = "pryma-option-group";
    this.sidesLabel = document.createElement("span");
    this.sidesLabel.textContent = "Sides:";
    this.sidesInput = document.createElement("input");
    this.sidesInput.type = "number";
    this.sidesInput.min = "3";
    this.sidesInput.max = "64";
    this.sidesInput.value = String(this.sides);
    this.sidesInput.className = "pryma-option-input pryma-shape-num-sm";
    this.sidesInput.addEventListener("change", () => {
      const val = Number.parseInt(this.sidesInput.value, 10);
      const clamped = Number.isNaN(val) ? 5 : Math.max(3, Math.min(64, val));
      if (this.primitive === "star") {
        this.starPoints = clamped;
      } else {
        this.sides = clamped;
      }
      this.sidesInput.value = String(clamped);
      this.emitSettings();
    });
    attachLabelScrub(this.sidesLabel, this.sidesInput, { dispatchChangeLive: true });
    this.sidesGroup.append(this.sidesLabel, this.sidesInput);

    // 3. Target mode / boolean operation buttons
    this.boolGroup = document.createElement("div");
    this.boolGroup.className = "pryma-option-group";
    for (const def of BOOL_OP_DEFS) {
      const btn = document.createElement("button");
      btn.type = "button";
      btn.className = "pryma-btn-compact pryma-shape-icon-btn";
      btn.title = def.title;
      btn.setAttribute("aria-label", def.title);
      setIcon(btn, def.icon, { size: 14, strokeWidth: 1.85 });
      btn.addEventListener("click", () => {
        this.targetMode = def.mode;
        this.syncUi();
        this.emitSettings();
      });
      this.boolButtons.set(def.mode, btn);
      this.boolGroup.appendChild(btn);
    }

    // 4. Fill style controls
    const fillGroup = document.createElement("div");
    fillGroup.className = "pryma-option-group";
    this.fillSwitch = createToggleSwitch({
      label: "Fill",
      checked: this.fill.enabled,
      title: "Toggle shape fill",
      onChange: (checked) => {
        this.fill.enabled = checked;
        this.applyStyleToActiveShape("Toggle Shape Fill");
        this.syncUi();
        this.emitSettings();
      },
    });
    this.fillColorBtn = document.createElement("button");
    this.fillColorBtn.type = "button";
    this.fillColorBtn.className = "pryma-shape-color-swatch";
    this.fillColorBtn.title = "Fill color";
    this.fillColorBtn.addEventListener("click", () => {
      const prevColor = this.fill.color;
      const prevEnabled = this.fill.enabled;
      const activeLayer = this.getActiveEditableShapeLayer();
      const beforeShape = activeLayer ? cloneShapeLayerData(activeLayer.shape) : undefined;
      this.hub.events.emit("color:pick-custom", {
        initialColor: this.fill.color,
        title: "Fill Color",
        onPreview: (color) => {
          this.fill.color = color >>> 0;
          this.fill.enabled = true;
          this.previewStyleOnActiveShape();
          this.syncUi();
          this.emitSettings();
        },
        onCommit: (color) => {
          this.fill.color = color >>> 0;
          this.fill.enabled = true;
          if (activeLayer && beforeShape) {
            const after = cloneShapeLayerData(activeLayer.shape)!;
            after.fill.color = this.fill.color;
            after.fill.enabled = true;
            this.commitShapeLayerEdit(activeLayer.id, beforeShape, after, "Change Shape Fill Color");
          }
          this.syncUi();
          this.emitSettings();
        },
        onCancel: () => {
          this.fill.color = prevColor;
          this.fill.enabled = prevEnabled;
          if (activeLayer && beforeShape) {
            this.hub.doc.setLayerShape(activeLayer.id, beforeShape, false);
          }
          this.syncUi();
          this.emitSettings();
        },
      });
    });
    const fillOpLbl = document.createElement("span");
    fillOpLbl.textContent = "%:";
    fillOpLbl.title = "Fill opacity (%)";
    this.fillOpacityInput = document.createElement("input");
    this.fillOpacityInput.type = "number";
    this.fillOpacityInput.min = "0";
    this.fillOpacityInput.max = "100";
    this.fillOpacityInput.value = String(this.fill.opacity);
    this.fillOpacityInput.className = "pryma-option-input pryma-shape-num-sm";
    this.fillOpacityInput.title = "Fill opacity (%)";
    this.fillOpacityInput.addEventListener("change", () => {
      const val = Number.parseInt(this.fillOpacityInput.value, 10);
      this.fill.opacity = Number.isNaN(val) ? 100 : Math.max(0, Math.min(100, val));
      this.fillOpacityInput.value = String(this.fill.opacity);
      this.applyStyleToActiveShape("Change Shape Fill Opacity");
      this.emitSettings();
    });
    attachLabelScrub(fillOpLbl, this.fillOpacityInput, { dispatchChangeLive: true });
    fillGroup.append(this.fillSwitch.row, this.fillColorBtn, fillOpLbl, this.fillOpacityInput);

    // 5. Stroke style controls
    const strokeGroup = document.createElement("div");
    strokeGroup.className = "pryma-option-group";
    this.strokeSwitch = createToggleSwitch({
      label: "Stroke",
      checked: this.stroke.enabled,
      title: "Toggle shape stroke",
      onChange: (checked) => {
        this.stroke.enabled = checked;
        this.applyStyleToActiveShape("Toggle Shape Stroke");
        this.syncUi();
        this.emitSettings();
      },
    });
    this.strokeColorBtn = document.createElement("button");
    this.strokeColorBtn.type = "button";
    this.strokeColorBtn.className = "pryma-shape-color-swatch";
    this.strokeColorBtn.title = "Stroke color";
    this.strokeColorBtn.addEventListener("click", () => {
      const prevColor = this.stroke.color;
      const prevEnabled = this.stroke.enabled;
      const activeLayer = this.getActiveEditableShapeLayer();
      const beforeShape = activeLayer ? cloneShapeLayerData(activeLayer.shape) : undefined;
      this.hub.events.emit("color:pick-custom", {
        initialColor: this.stroke.color,
        title: "Stroke Color",
        onPreview: (color) => {
          this.stroke.color = color >>> 0;
          this.stroke.enabled = true;
          this.previewStyleOnActiveShape();
          this.syncUi();
          this.emitSettings();
        },
        onCommit: (color) => {
          this.stroke.color = color >>> 0;
          this.stroke.enabled = true;
          if (activeLayer && beforeShape) {
            const after = cloneShapeLayerData(activeLayer.shape)!;
            after.stroke.color = this.stroke.color;
            after.stroke.enabled = true;
            this.commitShapeLayerEdit(activeLayer.id, beforeShape, after, "Change Shape Stroke Color");
          }
          this.syncUi();
          this.emitSettings();
        },
        onCancel: () => {
          this.stroke.color = prevColor;
          this.stroke.enabled = prevEnabled;
          if (activeLayer && beforeShape) {
            this.hub.doc.setLayerShape(activeLayer.id, beforeShape, false);
          }
          this.syncUi();
          this.emitSettings();
        },
      });
    });
    const strokeWLbl = document.createElement("span");
    strokeWLbl.textContent = "W:";
    strokeWLbl.title = "Stroke width (px)";
    this.strokeWidthInput = document.createElement("input");
    this.strokeWidthInput.type = "number";
    this.strokeWidthInput.min = "1";
    this.strokeWidthInput.max = "128";
    this.strokeWidthInput.value = String(this.stroke.width);
    this.strokeWidthInput.className = "pryma-option-input pryma-shape-num-xs";
    this.strokeWidthInput.title = "Stroke width (px)";
    this.strokeWidthInput.addEventListener("change", () => {
      const val = Number.parseInt(this.strokeWidthInput.value, 10);
      this.stroke.width = Number.isNaN(val) ? 1 : Math.max(1, Math.min(128, val));
      this.strokeWidthInput.value = String(this.stroke.width);
      this.applyStyleToActiveShape("Change Shape Stroke Width");
      this.emitSettings();
    });
    attachLabelScrub(strokeWLbl, this.strokeWidthInput, { dispatchChangeLive: true });
    const strokeOpLbl = document.createElement("span");
    strokeOpLbl.textContent = "%:";
    strokeOpLbl.title = "Stroke opacity (%)";
    this.strokeOpacityInput = document.createElement("input");
    this.strokeOpacityInput.type = "number";
    this.strokeOpacityInput.min = "0";
    this.strokeOpacityInput.max = "100";
    this.strokeOpacityInput.value = String(this.stroke.opacity);
    this.strokeOpacityInput.className = "pryma-option-input pryma-shape-num-sm";
    this.strokeOpacityInput.title = "Stroke opacity (%)";
    this.strokeOpacityInput.addEventListener("change", () => {
      const val = Number.parseInt(this.strokeOpacityInput.value, 10);
      this.stroke.opacity = Number.isNaN(val) ? 100 : Math.max(0, Math.min(100, val));
      this.strokeOpacityInput.value = String(this.stroke.opacity);
      this.applyStyleToActiveShape("Change Shape Stroke Opacity");
      this.emitSettings();
    });
    attachLabelScrub(strokeOpLbl, this.strokeOpacityInput, { dispatchChangeLive: true });
    strokeGroup.append(
      this.strokeSwitch.row,
      this.strokeColorBtn,
      strokeWLbl,
      this.strokeWidthInput,
      strokeOpLbl,
      this.strokeOpacityInput
    );

    this.root.append(
      this.primitiveGroup,
      this.sidesGroup,
      this.boolGroup,
      fillGroup,
      strokeGroup
    );

    this.bindEvents();
    this.syncUi();
  }

  private bindEvents(): void {
    this.unsubscribers.push(
      this.hub.events.on("viewport:zoom", ({ zoom }) => {
        if (zoom > 0) this.zoom = zoom;
      }),
      this.hub.events.on("viewport:transform", ({ zoom }) => {
        if (zoom > 0) this.zoom = zoom;
      }),
      this.hub.events.on("layer:selected", () => {
        this.closeAnchorContextMenu();
        if (this.activeTool === "shapes" || this.activeTool === "pen") {
          this.clearAnchorSelection();
          this.hoveredItemId = null;
          this.hoveredAnchorIndex = null;
          this.syncFromActiveLayer();
          this.emitPreview();
        }
      }),
      this.hub.events.on("shapes:changed", () => {
        if (!this.isSyncingUi && (this.activeTool === "shapes" || this.activeTool === "pen")) {
          this.syncFromActiveLayer();
          this.pruneStaleSelection();
          this.emitPreview();
        }
      }),
      this.hub.events.on("shapes:select-items", ({ layerId, itemIds }) => {
        const activeLayer = this.getActiveEditableShapeLayer();
        if (!activeLayer || !layerId || activeLayer.id !== layerId) {
          this.clearAnchorSelection();
          if (this.activeTool === "shapes" || this.activeTool === "pen") {
            this.emitPreview();
          }
          return;
        }
        const selectedSet = new Set(itemIds);
        const refs: SelectedAnchorRef[] = [];
        let lastItemId: string | null = null;
        for (const it of activeLayer.shape.items) {
          if (!selectedSet.has(it.id)) continue;
          const pathItem = it.kind === "path" ? it : primitiveToPathItem(it);
          for (let i = 0; i < pathItem.anchors.length; i++) {
            refs.push({ itemId: it.id, index: i });
          }
          lastItemId = it.id;
        }
        this.selectedAnchors = refs;
        this.activeItemId = lastItemId;
        this.selectedAnchorIndex = null;
        if (this.activeTool === "shapes" || this.activeTool === "pen") {
          this.emitPreview();
        }
      }),
      this.hub.events.on("tabs:changed", () => {
        const currentTabId = this.hub.doc.getActiveTabId();
        if (currentTabId === this.lastTabId) return;
        this.lastTabId = currentTabId;
        this.closeAnchorContextMenu();
        if (this.activeTool === "shapes" || this.activeTool === "pen") {
          this.clearAnchorSelection();
          this.hoveredItemId = null;
          this.hoveredAnchorIndex = null;
          this.hoveredSegment = null;
          this.draftPath = null;
          this.draftCursor = null;
          this.draftOffsetNodeId = null;
          this.draftEditOrigin = null;
          this.selectBox = null;
          this.penDrag = null;
          this.syncFromActiveLayer();
          this.emitPreview();
        }
      })
    );
  }

  dispose(): void {
    this.closeAnchorContextMenu();
    this.cancelDrag();
    for (const unsub of this.unsubscribers) unsub();
    this.unsubscribers.length = 0;
    this.root.remove();
  }

  setActiveTool(toolId: ToolId, showOptions = true): void {
    if (toolId !== this.activeTool) {
      this.closeAnchorContextMenu();
      if (this.isDraggingPrimitive) this.cancelDrag();
      if (this.penDrag && toolId !== "pen") {
        this.finalizeActivePenDrag();
      }
      if (this.draftPath && toolId !== "pen") {
        this.draftPath = null;
        this.draftCursor = null;
        this.draftOffsetNodeId = null;
        this.draftEditOrigin = null;
      }
      this.hoveredItemId = null;
      this.hoveredAnchorIndex = null;
      this.hoveredSegment = null;
    }
    this.activeTool = toolId;
    this.lastTabId = this.hub.doc.getActiveTabId();
    const isShapeTool = toolId === "shapes" || toolId === "pen";
    if (showOptions) {
      this.root.style.display = isShapeTool ? "flex" : "none";
      this.primitiveGroup.style.display = toolId === "shapes" ? "flex" : "none";
    }
    this.syncUi();
    if (isShapeTool) {
      this.syncFromActiveLayer();
      this.emitSettings();
      this.emitPreview();
    } else {
      this.hub.events.emit("shapes:preview", null);
    }
  }

  onKeyDown(e: KeyboardEvent): boolean {
    if (this.activeTool !== "pen" && this.activeTool !== "shapes") return false;
    if (isInputFocused(e.target)) return false;

    if (this.draftPath) {
      if (e.key === "Escape") {
        e.preventDefault();
        this.draftPath = null;
        this.draftCursor = null;
        this.draftOffsetNodeId = null;
        this.draftEditOrigin = null;
        this.penDrag = null;
        this.syncUi();
        this.emitPreview();
        return true;
      }
      if (e.key === "Enter") {
        e.preventDefault();
        this.commitDraftPath(false);
        return true;
      }
      if (e.key === "Backspace" || e.key === "Delete") {
        e.preventDefault();
        if (this.draftPath.anchors.length > 1) {
          this.draftPath.anchors.pop();
        } else {
          this.draftPath = null;
          this.draftCursor = null;
          this.draftOffsetNodeId = null;
          this.draftEditOrigin = null;
        }
        this.syncUi();
        this.emitPreview();
        return true;
      }
    }

    if (
      this.activeTool === "pen" &&
      this.selectedAnchors.length > 0 &&
      e.key === "Escape"
    ) {
      e.preventDefault();
      this.clearAnchorSelection();
      this.syncUi();
      this.emitPreview();
      return true;
    }

    if (
      this.activeTool === "pen" &&
      (this.selectedAnchors.length > 0 || (this.selectedAnchorIndex !== null && this.activeItemId !== null)) &&
      (e.key === "Backspace" || e.key === "Delete")
    ) {
      e.preventDefault();
      this.deleteSelectedAnchor();
      return true;
    }

    return false;
  }

  onPointerDown(e: ViewportPointerPayload): boolean {
    if (this.activeTool === "shapes") {
      return this.onShapesPointerDown(e);
    }
    if (this.activeTool === "pen") {
      return this.onPenPointerDown(e);
    }
    return false;
  }

  onPointerMove(e: ViewportPointerPayload): boolean {
    if (this.activeTool === "shapes") {
      return this.onShapesPointerMove(e);
    }
    if (this.activeTool === "pen") {
      return this.onPenPointerMove(e);
    }
    return false;
  }

  onPointerUp(e: ViewportPointerPayload): boolean {
    if (this.activeTool === "shapes") {
      return this.onShapesPointerUp(e);
    }
    if (this.activeTool === "pen") {
      return this.onPenPointerUp(e);
    }
    return false;
  }

  cancelDrag(): void {
    const drag = this.penDrag;
    this.penDrag = null;
    if (
      drag &&
      (drag.kind === "edit-anchor" ||
        drag.kind === "edit-handle" ||
        drag.kind === "edit-segment") &&
      drag.moved &&
      this.hub.doc.hasActiveDocument()
    ) {
      this.hub.doc.setLayerShape(drag.layerId, drag.beforeShape, false);
    }
    this.isDraggingPrimitive = false;
    this.dragItem = null;
    this.dragItemId = null;
    this.dragOffsetNodeId = null;
    this.draftPath = null;
    this.draftCursor = null;
    this.draftOffsetNodeId = null;
    this.draftEditOrigin = null;
    this.selectBox = null;
    this.hoveredItemId = null;
    this.hoveredAnchorIndex = null;
    this.hoveredSegment = null;
    this.hub.events.emit("shapes:preview", null);
  }

  private finalizeActivePenDrag(): void {
    const drag = this.penDrag;
    this.penDrag = null;
    if (
      !drag ||
      (drag.kind !== "edit-anchor" &&
        drag.kind !== "edit-handle" &&
        drag.kind !== "edit-segment") ||
      !drag.moved
    ) {
      return;
    }
    const layer = this.getActiveEditableShapeLayer();
    if (!layer || layer.id !== drag.layerId) return;
    const after = cloneShapeLayerData(layer.shape)!;
    if (shapeLayerDataEqual(drag.beforeShape, after)) return;
    const label =
      drag.kind === "edit-anchor"
        ? "Move Anchor Point"
        : drag.kind === "edit-handle"
          ? "Edit Bezier Handle"
          : "Move Segment";
    this.commitShapeLayerEdit(layer.id, drag.beforeShape, after, label);
  }

  private getExactPos(e: ViewportPointerPayload): ShapeVec2 {
    return { x: e.exactX ?? e.x, y: e.exactY ?? e.y };
  }

  private getLayerOffset(nodeId: string | null): { dx: number; dy: number } {
    if (!nodeId || !this.hub.doc.hasActiveDocument()) {
      return { dx: 0, dy: 0 };
    }
    const state = this.hub.doc.getState();
    const node = this.hub.doc.findNode(nodeId);
    if (!node) return { dx: 0, dy: 0 };
    const overrides = evaluateTimelineOverrides(state.timeline);
    return getNodeTimelineOffset(state.nodes, node, overrides);
  }

  private isNodeEffectivelyVisible(node: DocumentNode): boolean {
    if (!node.visible || this.hub.doc.isHiddenByAncestor(node)) return false;
    const state = this.hub.doc.getState();
    const overrides = evaluateTimelineOverrides(state.timeline);
    return !isNodeHiddenByTimeline(state.nodes, node, overrides);
  }

  private getDraftOffsetNodeId(): string | null {
    if (this.draftEditOrigin) {
      return this.draftEditOrigin.layerId;
    }
    const doc = this.hub.doc;
    if (!doc.hasActiveDocument()) return null;
    const activeNode = doc.getActiveNode();
    const canCombine =
      this.targetMode !== "new" &&
      activeNode &&
      isShapeLayer(activeNode) &&
      !doc.isNodeLocked(activeNode);
    if (canCombine) {
      return activeNode.id;
    }
    return activeNode && activeNode.kind === "folder"
      ? activeNode.id
      : activeNode?.parentId ?? null;
  }

  private toLocalPos(
    worldPos: ShapeVec2,
    offset: { dx: number; dy: number }
  ): ShapeVec2 {
    return { x: worldPos.x - offset.dx, y: worldPos.y - offset.dy };
  }

  // ── Shapes (U) pointer handlers ────────────────────────────────────────────

  private onShapesPointerDown(e: ViewportPointerPayload): boolean {
    if (e.button !== 0 || !this.hub.doc.hasActiveDocument()) return false;
    this.dragOffsetNodeId = this.getDraftOffsetNodeId();
    const raw = this.toLocalPos(
      this.getExactPos(e),
      this.getLayerOffset(this.dragOffsetNodeId)
    );
    const p = this.snapCoord(raw.x, raw.y);
    this.isDraggingPrimitive = true;
    this.dragStart = p;
    this.dragItemId = nextShapeItemId(this.primitive);
    this.dragItem = this.buildPrimitiveItem(p, p, e.shiftKey, e.altKey);
    this.emitPreview();
    return true;
  }

  private onShapesPointerMove(e: ViewportPointerPayload): boolean {
    if (!this.isDraggingPrimitive) return false;
    const raw = this.toLocalPos(
      this.getExactPos(e),
      this.getLayerOffset(this.dragOffsetNodeId)
    );
    const p = this.snapCoord(raw.x, raw.y);
    this.dragItem = this.buildPrimitiveItem(this.dragStart, p, e.shiftKey, e.altKey);
    this.emitPreview();
    return true;
  }

  private onShapesPointerUp(e: ViewportPointerPayload): boolean {
    if (!this.isDraggingPrimitive) return false;
    const raw = this.toLocalPos(
      this.getExactPos(e),
      this.getLayerOffset(this.dragOffsetNodeId)
    );
    const p = this.snapCoord(raw.x, raw.y);
    const item = this.buildPrimitiveItem(this.dragStart, p, e.shiftKey, e.altKey);
    this.isDraggingPrimitive = false;
    this.dragItem = null;
    this.dragItemId = null;
    this.dragOffsetNodeId = null;

    if (item && this.isItemNonDegenerate(item)) {
      this.commitShapeItem(item);
    }
    this.emitPreview();
    return true;
  }

  // ── Pen (P) pointer handlers ───────────────────────────────────────────────

  private getHitRadiusDoc(): number {
    return 10 / Math.max(0.25, this.zoom);
  }

  private onPenPointerDown(e: ViewportPointerPayload): boolean {
    if (!this.hub.doc.hasActiveDocument()) return false;

    const worldRaw = this.getExactPos(e);
    const activeLayerRaw = this.getActiveEditableShapeLayer();
    const activeLayer =
      activeLayerRaw && this.isNodeEffectivelyVisible(activeLayerRaw)
        ? activeLayerRaw
        : null;
    const layerOff = activeLayer
      ? this.getLayerOffset(activeLayer.id)
      : { dx: 0, dy: 0 };
    const raw = this.toLocalPos(worldRaw, layerOff);
    const hitR = this.getHitRadiusDoc();

    // Right-click while drafting commits an open stroke path;
    // right-click on a handle removes it; right-click on an anchor opens the node context menu.
    if (e.button === 2) {
      if (this.draftPath) {
        this.hub.suppressPasteboardMenuUntil = performance.now() + 250;
        this.commitDraftPath(false);
        return true;
      }
      if (!activeLayer) return false;

      const handleHit = this.hitTestHandles(activeLayer.shape.items, raw, hitR);
      if (handleHit) {
        this.closeAnchorContextMenu();
        this.hub.suppressPasteboardMenuUntil = performance.now() + 250;
        this.removeBezierHandleAt(
          activeLayer,
          handleHit.itemId,
          handleHit.anchorIndex,
          handleHit.side
        );
        return true;
      }

      const anchorHit = this.hitTestAnchors(activeLayer.shape.items, raw, hitR);
      if (anchorHit) {
        this.hub.suppressPasteboardMenuUntil = performance.now() + 250;
        if (!this.isAnchorSelected(anchorHit.itemId, anchorHit.anchorIndex)) {
          this.selectedAnchors = [{ itemId: anchorHit.itemId, index: anchorHit.anchorIndex }];
          this.activeItemId = anchorHit.itemId;
          this.selectedAnchorIndex = anchorHit.anchorIndex;
          this.syncUi();
          this.emitPreview();
        }
        this.openAnchorContextMenu(
          e.clientX,
          e.clientY,
          activeLayer,
          anchorHit.itemId,
          anchorHit.anchorIndex
        );
        return true;
      }

      const segHit = hitTestShapeSegment(activeLayer.shape.items, raw, hitR);
      if (segHit) {
        this.hub.suppressPasteboardMenuUntil = performance.now() + 250;
        this.openSegmentContextMenu(
          e.clientX,
          e.clientY,
          activeLayer,
          segHit.itemId,
          segHit.segmentIndex
        );
        return true;
      }

      this.closeAnchorContextMenu();
      return false;
    }
    this.closeAnchorContextMenu();
    if (e.button !== 0) return false;

    // 1. If actively drafting a path, check closing on anchor #0 (3+ points, or 2 with Bezier handles).
    if (this.draftPath) {
      const draftOff = this.getLayerOffset(this.draftOffsetNodeId);
      const draftRaw = this.toLocalPos(worldRaw, draftOff);
      const draftSnapped = this.snapCoord(draftRaw.x, draftRaw.y);
      if (canCloseShapePath(this.draftPath)) {
        const first = this.draftPath.anchors[0];
        if (Math.hypot(draftRaw.x - first.x, draftRaw.y - first.y) <= hitR) {
          this.commitDraftPath(true);
          return true;
        }
      }
      const newIdx = this.draftPath.anchors.length;
      this.draftPath.anchors.push({
        x: draftSnapped.x,
        y: draftSnapped.y,
        inHandle: null,
        outHandle: null,
      });
      this.penDrag = {
        kind: "draft-handle",
        anchorIndex: newIdx,
        startPos: draftSnapped,
        moved: false,
      };
      this.draftCursor = draftSnapped;
      this.syncUi();
      this.emitPreview();
      return true;
    }

    // 1b. Cmd/Ctrl + Drag box-selects anchors across visible sub-shapes on the active shape layer.
    if (activeLayer && (e.metaKey || e.ctrlKey)) {
      const baseSelection = e.shiftKey ? this.selectedAnchors.map((s) => ({ ...s })) : [];
      if (!e.shiftKey) {
        this.clearAnchorSelection();
      }
      this.selectBox = { x0: raw.x, y0: raw.y, x1: raw.x, y1: raw.y };
      this.penDrag = {
        kind: "box-select",
        startPos: raw,
        additive: e.shiftKey,
        baseSelection,
      };
      this.syncUi();
      this.emitPreview();
      return true;
    }

    // 2. Hit-test existing active Shape Layer handles / anchors / segments / primitives.
    if (activeLayer) {
      // 2a. Bezier handles on editable paths and primitive ellipse nodes
      const handleHit = this.hitTestHandles(activeLayer.shape.items, raw, hitR);
      if (handleHit) {
        const before = cloneShapeLayerData(activeLayer.shape)!;
        const rawItem = activeLayer.shape.items.find((it) => it.id === handleHit.itemId);
        if (rawItem) {
          const item = rawItem.kind === "path" ? rawItem : primitiveToPathItem(rawItem);
          const orig = item.anchors[handleHit.anchorIndex];
          this.activeItemId = rawItem.id;
          this.selectedAnchorIndex = handleHit.anchorIndex;
          this.penDrag = {
            kind: "edit-handle",
            layerId: activeLayer.id,
            itemId: rawItem.id,
            anchorIndex: handleHit.anchorIndex,
            side: handleHit.side,
            origAnchor: cloneShapeAnchor(orig),
            beforeShape: before,
            breakSymmetry: e.altKey,
            moved: false,
          };
          this.syncUi();
          this.emitPreview();
          return true;
        }
      }

      // 2b. Existing path or primitive anchors (primitives convert to Bezier on edit)
      const anchorHit = this.hitTestAnchors(activeLayer.shape.items, raw, hitR);
      if (anchorHit) {
        if (e.shiftKey) {
          this.toggleAnchorSelection(anchorHit.itemId, anchorHit.anchorIndex);
          this.syncUi();
          this.emitPreview();
          return true;
        }
        const before = cloneShapeLayerData(activeLayer.shape)!;
        const rawItem = activeLayer.shape.items.find((it) => it.id === anchorHit.itemId);
        if (rawItem) {
          const item = rawItem.kind === "path" ? rawItem : primitiveToPathItem(rawItem);
          const orig = item.anchors[anchorHit.anchorIndex];
          const wasSelected = this.isAnchorSelected(anchorHit.itemId, anchorHit.anchorIndex);
          let group: Array<{ itemId: string; index: number; origAnchor: ShapeAnchor }> | undefined;
          if (!wasSelected || this.selectedAnchors.length <= 1 || e.altKey) {
            this.selectedAnchors = [{ itemId: rawItem.id, index: anchorHit.anchorIndex }];
          } else {
            group = [];
            for (const ref of this.selectedAnchors) {
              const gRaw = activeLayer.shape.items.find((it) => it.id === ref.itemId);
              if (!gRaw) continue;
              const gPath = gRaw.kind === "path" ? gRaw : primitiveToPathItem(gRaw);
              const gAnchor = gPath.anchors[ref.index];
              if (gAnchor) {
                group.push({ itemId: ref.itemId, index: ref.index, origAnchor: cloneShapeAnchor(gAnchor) });
              }
            }
          }
          this.activeItemId = rawItem.id;
          this.selectedAnchorIndex = anchorHit.anchorIndex;
          this.penDrag = {
            kind: "edit-anchor",
            layerId: activeLayer.id,
            itemId: rawItem.id,
            anchorIndex: anchorHit.anchorIndex,
            startPos: raw,
            origAnchor: cloneShapeAnchor(orig),
            beforeShape: before,
            moved: false,
            altMode: e.altKey,
            group,
          };
          this.syncUi();
          this.emitPreview();
          return true;
        }
      }

      // In Alt (delete) mode, clicking a segment deletes it; never insert anchors or start a new path.
      if (e.altKey) {
        const segDeleteHit = hitTestShapeSegment(activeLayer.shape.items, raw, hitR);
        if (segDeleteHit) {
          this.deleteSegmentAt(
            activeLayer,
            segDeleteHit.itemId,
            segDeleteHit.segmentIndex
          );
        }
        return true;
      }

      // 2c. Segment click inserts an anchor on pointerup; dragging moves the segment rigidly.
      const segHit = hitTestShapeSegment(activeLayer.shape.items, raw, hitR);
      if (segHit) {
        const rawItem = activeLayer.shape.items.find((it) => it.id === segHit.itemId);
        if (rawItem) {
          const pathItem = rawItem.kind === "path" ? rawItem : primitiveToPathItem(rawItem);
          if (pathItem.anchors.length >= 2) {
            const aIdx = segHit.segmentIndex;
            const bIdx = (aIdx + 1) % pathItem.anchors.length;
            this.hoveredItemId = null;
            this.hoveredAnchorIndex = null;
            this.hoveredSegment = {
              itemId: segHit.itemId,
              segmentIndex: segHit.segmentIndex,
            };
            this.penDrag = {
              kind: "edit-segment",
              layerId: activeLayer.id,
              itemId: segHit.itemId,
              segmentIndex: segHit.segmentIndex,
              t: segHit.t,
              startPos: raw,
              origA: cloneShapeAnchor(pathItem.anchors[aIdx]),
              origB: cloneShapeAnchor(pathItem.anchors[bIdx]),
              beforeShape: cloneShapeLayerData(activeLayer.shape)!,
              moved: false,
            };
            this.emitPreview();
            return true;
          }
        }
      }
    }

    // Do not start a new draft path while Alt (delete) mode is held.
    if (e.altKey) {
      return true;
    }

    // 3. Otherwise start a fresh draft path.
    this.draftOffsetNodeId = this.getDraftOffsetNodeId();
    const draftOff = this.getLayerOffset(this.draftOffsetNodeId);
    const draftRaw = this.toLocalPos(worldRaw, draftOff);
    const draftSnapped = this.snapCoord(draftRaw.x, draftRaw.y);
    const boolOp: ShapeBoolOp =
      this.targetMode === "new" ? "union" : this.targetMode;
    this.activeItemId = null;
    this.selectedAnchorIndex = null;
    this.draftPath = {
      id: nextShapeItemId("path"),
      name: "Path",
      kind: "path",
      visible: true,
      boolOp,
      closed: false,
      anchors: [
        {
          x: draftSnapped.x,
          y: draftSnapped.y,
          inHandle: null,
          outHandle: null,
        },
      ],
    };
    this.draftCursor = draftSnapped;
    this.penDrag = {
      kind: "draft-handle",
      anchorIndex: 0,
      startPos: draftSnapped,
      moved: false,
    };
    this.syncUi();
    this.emitPreview();
    return true;
  }

  private onPenPointerMove(e: ViewportPointerPayload): boolean {
    const worldRaw = this.getExactPos(e);

    if (this.penDrag?.kind === "draft-handle" && this.draftPath) {
      const raw = this.toLocalPos(
        worldRaw,
        this.getLayerOffset(this.draftOffsetNodeId)
      );
      const snapped = this.snapCoord(raw.x, raw.y);
      const anchor = this.draftPath.anchors[this.penDrag.anchorIndex];
      if (!anchor) return true;
      if (Math.hypot(raw.x - this.penDrag.startPos.x, raw.y - this.penDrag.startPos.y) >= 2.0 / Math.max(0.25, this.zoom)) {
        this.penDrag.moved = true;
      }
      if (this.penDrag.moved) {
        const handlePt = e.shiftKey ? this.snapHandleAngle45(anchor, snapped) : snapped;
        const hx = handlePt.x - anchor.x;
        const hy = handlePt.y - anchor.y;
        anchor.outHandle = { x: anchor.x + hx, y: anchor.y + hy };
        anchor.inHandle = { x: anchor.x - hx, y: anchor.y - hy };
      }
      this.draftCursor = snapped;
      this.emitPreview();
      return true;
    }

    if (this.penDrag?.kind === "box-select") {
      const drag = this.penDrag;
      const activeLayer = this.getActiveEditableShapeLayer();
      const raw = this.toLocalPos(
        worldRaw,
        this.getLayerOffset(activeLayer?.id ?? null)
      );
      this.selectBox = {
        x0: drag.startPos.x,
        y0: drag.startPos.y,
        x1: raw.x,
        y1: raw.y,
      };
      const minX = Math.min(drag.startPos.x, raw.x);
      const maxX = Math.max(drag.startPos.x, raw.x);
      const minY = Math.min(drag.startPos.y, raw.y);
      const maxY = Math.max(drag.startPos.y, raw.y);

      const nextSel: SelectedAnchorRef[] = drag.additive
        ? drag.baseSelection.map((s) => ({ ...s }))
        : [];
      if (activeLayer && this.isNodeEffectivelyVisible(activeLayer)) {
        for (const item of activeLayer.shape.items) {
          if (!item.visible) continue;
          const pathItem = item.kind === "path" ? item : primitiveToPathItem(item);
          for (let i = 0; i < pathItem.anchors.length; i++) {
            const a = pathItem.anchors[i];
            if (a.x >= minX && a.x <= maxX && a.y >= minY && a.y <= maxY) {
              if (!nextSel.some((s) => s.itemId === item.id && s.index === i)) {
                nextSel.push({ itemId: item.id, index: i });
              }
            }
          }
        }
      }
      this.selectedAnchors = nextSel;
      const last = nextSel[nextSel.length - 1] ?? null;
      this.activeItemId = last ? last.itemId : null;
      this.selectedAnchorIndex = last ? last.index : null;
      this.syncUi();
      this.emitPreview();
      return true;
    }

    if (this.penDrag?.kind === "edit-anchor") {
      const drag = this.penDrag;
      const raw = this.toLocalPos(worldRaw, this.getLayerOffset(drag.layerId));
      const snapped = this.snapCoord(raw.x, raw.y);
      const dx = raw.x - drag.startPos.x;
      const dy = raw.y - drag.startPos.y;
      if (!drag.moved && Math.hypot(dx, dy) < 2.5 / Math.max(0.25, this.zoom)) {
        return true;
      }
      drag.moved = true;

      const layer = this.getActiveEditableShapeLayer();
      if (!layer || layer.id !== drag.layerId) return true;
      const next = cloneShapeLayerData(layer.shape)!;

      if (!drag.altMode && drag.group && drag.group.length > 1) {
        const mx = Math.round(drag.origAnchor.x + dx) - drag.origAnchor.x;
        const my = Math.round(drag.origAnchor.y + dy) - drag.origAnchor.y;
        for (const entry of drag.group) {
          const itemIdx = next.items.findIndex((it) => it.id === entry.itemId);
          if (itemIdx === -1) continue;
          const item =
            next.items[itemIdx].kind === "path"
              ? (next.items[itemIdx] as ShapePathItem)
              : primitiveToPathItem(next.items[itemIdx]);
          next.items[itemIdx] = item;
          const a = item.anchors[entry.index];
          if (!a) continue;
          a.x = entry.origAnchor.x + mx;
          a.y = entry.origAnchor.y + my;
          a.inHandle = entry.origAnchor.inHandle
            ? { x: entry.origAnchor.inHandle.x + mx, y: entry.origAnchor.inHandle.y + my }
            : null;
          a.outHandle = entry.origAnchor.outHandle
            ? { x: entry.origAnchor.outHandle.x + mx, y: entry.origAnchor.outHandle.y + my }
            : null;
        }
        this.isSyncingUi = true;
        this.hub.doc.setLayerShape(layer.id, next, false);
        this.isSyncingUi = false;
        this.emitPreview();
        return true;
      }

      const itemIdx = next.items.findIndex((it) => it.id === drag.itemId);
      if (itemIdx === -1) return true;
      const item =
        next.items[itemIdx].kind === "path"
          ? (next.items[itemIdx] as ShapePathItem)
          : primitiveToPathItem(next.items[itemIdx]);
      next.items[itemIdx] = item;
      const anchor = item.anchors[drag.anchorIndex];
      if (!anchor) return true;

      if (drag.altMode) {
        // Alt+drag pulls out fresh symmetric Bezier handles from this anchor.
        const handlePt = e.shiftKey ? this.snapHandleAngle45(anchor, snapped) : snapped;
        const hx = handlePt.x - drag.origAnchor.x;
        const hy = handlePt.y - drag.origAnchor.y;
        anchor.outHandle = { x: anchor.x + hx, y: anchor.y + hy };
        anchor.inHandle = { x: anchor.x - hx, y: anchor.y - hy };
      } else {
        // Unified pixel-center convention: anchor nodes always land at (x + 0.5, y + 0.5).
        const targetX = Math.round(drag.origAnchor.x + dx - 0.5) + 0.5;
        const targetY = Math.round(drag.origAnchor.y + dy - 0.5) + 0.5;
        const mx = targetX - drag.origAnchor.x;
        const my = targetY - drag.origAnchor.y;
        anchor.x = targetX;
        anchor.y = targetY;
        anchor.inHandle = drag.origAnchor.inHandle
          ? {
              x: drag.origAnchor.inHandle.x + mx,
              y: drag.origAnchor.inHandle.y + my,
            }
          : null;
        anchor.outHandle = drag.origAnchor.outHandle
          ? {
              x: drag.origAnchor.outHandle.x + mx,
              y: drag.origAnchor.outHandle.y + my,
            }
          : null;
      }
      this.isSyncingUi = true;
      this.hub.doc.setLayerShape(layer.id, next, false);
      this.isSyncingUi = false;
      this.emitPreview();
      return true;
    }

    if (this.penDrag?.kind === "edit-handle") {
      const drag = this.penDrag;
      const raw = this.toLocalPos(worldRaw, this.getLayerOffset(drag.layerId));
      const snapped = this.snapCoord(raw.x, raw.y);
      const layer = this.getActiveEditableShapeLayer();
      if (!layer || layer.id !== drag.layerId) return true;
      const next = cloneShapeLayerData(layer.shape)!;
      const itemIdx = next.items.findIndex((it) => it.id === drag.itemId);
      if (itemIdx === -1) return true;
      const item =
        next.items[itemIdx].kind === "path"
          ? (next.items[itemIdx] as ShapePathItem)
          : primitiveToPathItem(next.items[itemIdx]);
      next.items[itemIdx] = item;
      const anchor = item.anchors[drag.anchorIndex];
      if (!anchor) return true;

      const pt = e.shiftKey ? this.snapHandleAngle45(anchor, snapped) : snapped;
      const syncOppositeHandle = (
        origDragged: ShapeVec2 | null,
        origOpp: ShapeVec2 | null
      ): ShapeVec2 | null => {
        if (!origOpp) return null;
        const dxNew = pt.x - anchor.x;
        const dyNew = pt.y - anchor.y;
        const lenNew = Math.hypot(dxNew, dyNew);
        if (lenNew <= 1e-4) return { x: origOpp.x, y: origOpp.y };

        // Rotate the opposite handle by the same angular delta around the anchor
        // so both its length and any Alt-broken angle offset are preserved.
        if (origDragged) {
          const dxOrig = origDragged.x - drag.origAnchor.x;
          const dyOrig = origDragged.y - drag.origAnchor.y;
          if (Math.hypot(dxOrig, dyOrig) > 1e-4) {
            const deltaAngle = Math.atan2(dyNew, dxNew) - Math.atan2(dyOrig, dxOrig);
            const cos = Math.cos(deltaAngle);
            const sin = Math.sin(deltaAngle);
            const ox = origOpp.x - drag.origAnchor.x;
            const oy = origOpp.y - drag.origAnchor.y;
            return {
              x: anchor.x + ox * cos - oy * sin,
              y: anchor.y + ox * sin + oy * cos,
            };
          }
        }

        const origLen = Math.hypot(origOpp.x - anchor.x, origOpp.y - anchor.y);
        return {
          x: anchor.x - (dxNew / lenNew) * origLen,
          y: anchor.y - (dyNew / lenNew) * origLen,
        };
      };

      if (drag.side === "out") {
        anchor.outHandle = pt;
        if (!drag.breakSymmetry && !e.altKey && drag.origAnchor.inHandle) {
          anchor.inHandle = syncOppositeHandle(
            drag.origAnchor.outHandle,
            drag.origAnchor.inHandle
          );
        }
      } else {
        anchor.inHandle = pt;
        if (!drag.breakSymmetry && !e.altKey && drag.origAnchor.outHandle) {
          anchor.outHandle = syncOppositeHandle(
            drag.origAnchor.inHandle,
            drag.origAnchor.outHandle
          );
        }
      }
      this.penDrag.moved = true;
      this.isSyncingUi = true;
      this.hub.doc.setLayerShape(layer.id, next, false);
      this.isSyncingUi = false;
      this.emitPreview();
      return true;
    }

    if (this.penDrag?.kind === "edit-segment") {
      const drag = this.penDrag;
      const raw = this.toLocalPos(worldRaw, this.getLayerOffset(drag.layerId));
      const dx = raw.x - drag.startPos.x;
      const dy = raw.y - drag.startPos.y;
      if (!drag.moved && Math.hypot(dx, dy) < 2.5 / Math.max(0.25, this.zoom)) {
        return true;
      }
      drag.moved = true;

      const layer = this.getActiveEditableShapeLayer();
      if (!layer || layer.id !== drag.layerId) return true;
      const next = cloneShapeLayerData(layer.shape)!;
      const itemIdx = next.items.findIndex((it) => it.id === drag.itemId);
      if (itemIdx === -1) return true;
      const item =
        next.items[itemIdx].kind === "path"
          ? (next.items[itemIdx] as ShapePathItem)
          : primitiveToPathItem(next.items[itemIdx]);
      next.items[itemIdx] = item;
      const aIdx = drag.segmentIndex;
      const bIdx = (aIdx + 1) % item.anchors.length;
      const a = item.anchors[aIdx];
      const b = item.anchors[bIdx];
      if (!a || !b) return true;

      // Translate both endpoints and their Bezier handles together to keep the segment shape intact.
      const mx = Math.round(drag.origA.x + dx) - drag.origA.x;
      const my = Math.round(drag.origA.y + dy) - drag.origA.y;

      const translateAnchor = (target: ShapeAnchor, orig: ShapeAnchor): void => {
        target.x = orig.x + mx;
        target.y = orig.y + my;
        target.inHandle = orig.inHandle
          ? { x: orig.inHandle.x + mx, y: orig.inHandle.y + my }
          : null;
        target.outHandle = orig.outHandle
          ? { x: orig.outHandle.x + mx, y: orig.outHandle.y + my }
          : null;
      };
      translateAnchor(a, drag.origA);
      translateAnchor(b, drag.origB);

      this.isSyncingUi = true;
      this.hub.doc.setLayerShape(layer.id, next, false);
      this.isSyncingUi = false;
      this.emitPreview();
      return true;
    }

    // Hover tracking for rubber-band line and anchor highlight.
    if (this.draftPath) {
      const raw = this.toLocalPos(
        worldRaw,
        this.getLayerOffset(this.draftOffsetNodeId)
      );
      const snapped = this.snapCoord(raw.x, raw.y);
      this.draftCursor = snapped;
      const first = this.draftPath.anchors[0];
      const hitFirst =
        canCloseShapePath(this.draftPath) &&
        Math.hypot(raw.x - first.x, raw.y - first.y) <= this.getHitRadiusDoc();
      this.hoveredAnchorIndex = hitFirst ? 0 : null;
      this.hoveredSegment = null;
      this.emitPreview();
      return false;
    }

    const activeLayer = this.getActiveEditableShapeLayer();
    if (activeLayer && this.isNodeEffectivelyVisible(activeLayer)) {
      const raw = this.toLocalPos(worldRaw, this.getLayerOffset(activeLayer.id));
      const hitR = this.getHitRadiusDoc();
      const handleHit = this.hitTestHandles(activeLayer.shape.items, raw, hitR);
      const anchorHit = handleHit
        ? null
        : this.hitTestAnchors(activeLayer.shape.items, raw, hitR);
      const segHit =
        handleHit || anchorHit
          ? null
          : hitTestShapeSegment(activeLayer.shape.items, raw, hitR);

      const nextItemId = anchorHit ? anchorHit.itemId : null;
      const nextHover = anchorHit ? anchorHit.anchorIndex : null;
      const nextSeg = segHit
        ? { itemId: segHit.itemId, segmentIndex: segHit.segmentIndex }
        : null;
      const segChanged =
        (nextSeg?.itemId ?? null) !== (this.hoveredSegment?.itemId ?? null) ||
        (nextSeg?.segmentIndex ?? null) !== (this.hoveredSegment?.segmentIndex ?? null);
      if (
        nextItemId !== this.hoveredItemId ||
        nextHover !== this.hoveredAnchorIndex ||
        segChanged
      ) {
        this.hoveredItemId = nextItemId;
        this.hoveredAnchorIndex = nextHover;
        this.hoveredSegment = nextSeg;
        this.emitPreview();
      }
    }
    return false;
  }

  private onPenPointerUp(_e: ViewportPointerPayload): boolean {
    if (!this.penDrag) return false;
    const drag = this.penDrag;
    this.penDrag = null;

    if (drag.kind === "draft-handle") {
      this.emitPreview();
      return true;
    }

    if (drag.kind === "box-select") {
      this.selectBox = null;
      this.syncUi();
      this.emitPreview();
      return true;
    }

    if (drag.kind === "edit-anchor") {
      const layer = this.getActiveEditableShapeLayer();
      if (!layer || layer.id !== drag.layerId) return true;
      if (drag.altMode && !drag.moved) {
        // Alt+Click without drag deletes the clicked anchor point.
        this.selectedAnchors = [{ itemId: drag.itemId, index: drag.anchorIndex }];
        this.activeItemId = drag.itemId;
        this.selectedAnchorIndex = drag.anchorIndex;
        this.deleteSelectedAnchor();
        return true;
      } else if (drag.moved) {
        const after = cloneShapeLayerData(layer.shape)!;
        if (!shapeLayerDataEqual(drag.beforeShape, after)) {
          this.commitShapeLayerEdit(layer.id, drag.beforeShape, after, "Move Anchor Point");
        }
      } else if (drag.group && drag.group.length > 1) {
        // Clicking an anchor inside a multi-selection without dragging isolates that anchor.
        this.selectedAnchors = [{ itemId: drag.itemId, index: drag.anchorIndex }];
        this.activeItemId = drag.itemId;
        this.selectedAnchorIndex = drag.anchorIndex;
        this.syncUi();
      }
      this.emitPreview();
      return true;
    }

    if (drag.kind === "edit-handle") {
      const layer = this.getActiveEditableShapeLayer();
      if (layer && layer.id === drag.layerId) {
        if (drag.breakSymmetry && !drag.moved) {
          // Alt+Click without drag removes the clicked Bezier handle, matching right-click.
          this.removeBezierHandleAt(
            layer,
            drag.itemId,
            drag.anchorIndex,
            drag.side,
            drag.beforeShape
          );
        } else if (drag.moved) {
          const after = cloneShapeLayerData(layer.shape)!;
          if (!shapeLayerDataEqual(drag.beforeShape, after)) {
            this.commitShapeLayerEdit(layer.id, drag.beforeShape, after, "Edit Bezier Handle");
          }
        }
      }
      this.emitPreview();
      return true;
    }

    if (drag.kind === "edit-segment") {
      const layer = this.getActiveEditableShapeLayer();
      if (layer && layer.id === drag.layerId) {
        if (!drag.moved) {
          this.insertAnchorOnSegment(layer, drag.itemId, drag.segmentIndex, drag.t);
        } else {
          const after = cloneShapeLayerData(layer.shape)!;
          if (!shapeLayerDataEqual(drag.beforeShape, after)) {
            this.commitShapeLayerEdit(layer.id, drag.beforeShape, after, "Move Segment");
          }
        }
      }
      this.emitPreview();
      return true;
    }

    return true;
  }

  private insertAnchorOnSegment(
    layer: LayerNode & { shape: ShapeLayerData },
    itemId: string,
    segmentIndex: number,
    t: number
  ): void {
    const before = cloneShapeLayerData(layer.shape)!;
    const after = cloneShapeLayerData(layer.shape)!;
    const itemIdx = after.items.findIndex((it) => it.id === itemId);
    if (itemIdx === -1) return;
    let target = after.items[itemIdx];
    if (target.kind !== "path") {
      // Convert primitive to its matching Bezier path so the new point lands right where clicked.
      target = primitiveToPathItem(target);
      after.items[itemIdx] = target;
    }
    if (target.anchors.length < 2) return;
    const aIdx = segmentIndex;
    const bIdx = (aIdx + 1) % target.anchors.length;
    const split = splitCubicBezier(target.anchors[aIdx], target.anchors[bIdx], t);
    target.anchors[aIdx].outHandle = split.aOut;
    target.anchors[bIdx].inHandle = split.bIn;
    const insertIdx = aIdx + 1;
    target.anchors.splice(insertIdx, 0, split.mid);
    this.activeItemId = target.id;
    this.selectedAnchorIndex = insertIdx;
    this.selectedAnchors = [{ itemId: target.id, index: insertIdx }];
    this.hoveredSegment = null;
    this.commitShapeLayerEdit(layer.id, before, after, "Add Anchor Point");
    this.syncUi();
    this.emitPreview();
  }

  private commitDraftPath(closed: boolean): void {
    const draft = this.draftPath;
    const origin = this.draftEditOrigin;
    const draftOffsetNodeId = this.draftOffsetNodeId;
    this.draftPath = null;
    this.draftCursor = null;
    this.draftOffsetNodeId = null;
    this.draftEditOrigin = null;
    this.penDrag = null;
    this.hoveredItemId = null;
    this.hoveredAnchorIndex = null;

    if (!draft || draft.anchors.length < 2) {
      this.syncUi();
      this.emitPreview();
      return;
    }

    const finalPath: ShapePathItem = {
      ...(cloneShapeItem(draft) as ShapePathItem),
      closed: false,
    };
    if (closed && canCloseShapePath(finalPath)) {
      closeShapePath(finalPath);
    }

    if (origin) {
      const layer = this.hub.doc.findNode(origin.layerId);
      if (layer && isShapeLayer(layer)) {
        const after = cloneShapeLayerData(layer.shape)!;
        const idx = after.items.findIndex((it) => it.id === origin.itemId);
        if (idx !== -1) {
          after.items[idx] = finalPath;
          this.activeItemId = finalPath.id;
          this.selectedAnchorIndex = null;
          this.commitShapeLayerEdit(
            origin.layerId,
            origin.beforeShape,
            after,
            finalPath.closed ? "Continue & Close Path" : "Continue Path"
          );
          this.syncUi();
          this.emitPreview();
          return;
        }
      }
    }

    const targetOffsetNodeId = this.getDraftOffsetNodeId();
    if (draftOffsetNodeId !== targetOffsetNodeId) {
      const draftOff = this.getLayerOffset(draftOffsetNodeId);
      const targetOff = this.getLayerOffset(targetOffsetNodeId);
      const shiftX = draftOff.dx - targetOff.dx;
      const shiftY = draftOff.dy - targetOff.dy;
      if (shiftX !== 0 || shiftY !== 0) {
        translateShapeItem(finalPath, shiftX, shiftY);
      }
    }
    this.commitShapeItem(finalPath);
    this.activeItemId = finalPath.id;
    this.selectedAnchorIndex = null;
    this.syncUi();
    this.emitPreview();
  }

  private startContinuePath(
    layer: LayerNode & { shape: ShapeLayerData },
    itemId: string,
    anchorIndex: number
  ): void {
    const item = layer.shape.items.find((it) => it.id === itemId);
    if (!item || item.kind !== "path" || item.closed || item.anchors.length < 2) return;
    const isStart = anchorIndex === 0;
    const isEnd = anchorIndex === item.anchors.length - 1;
    if (!isStart && !isEnd) return;

    const draft = cloneShapeItem(item) as ShapePathItem;
    if (isStart) {
      reverseShapePath(draft);
    }
    const last = draft.anchors[draft.anchors.length - 1];
    this.clearAnchorSelection();
    this.hoveredItemId = null;
    this.hoveredAnchorIndex = null;
    this.hoveredSegment = null;
    this.draftEditOrigin = {
      layerId: layer.id,
      itemId: item.id,
      beforeShape: cloneShapeLayerData(layer.shape)!,
    };
    this.draftOffsetNodeId = layer.id;
    this.draftPath = draft;
    this.draftCursor = { x: last.x, y: last.y };
    this.syncUi();
    this.emitPreview();
  }

  private deleteSegmentAt(
    layer: LayerNode & { shape: ShapeLayerData },
    itemId: string,
    segmentIndex: number
  ): void {
    const before = cloneShapeLayerData(layer.shape)!;
    const after = cloneShapeLayerData(layer.shape)!;
    const itemIdx = after.items.findIndex((it) => it.id === itemId);
    if (itemIdx === -1) return;

    const rawItem = after.items[itemIdx];
    const pathItem =
      rawItem.kind === "path" ? rawItem : primitiveToPathItem(rawItem);
    const replacements = deleteShapePathSegment(pathItem, segmentIndex);
    after.items.splice(itemIdx, 1, ...replacements);

    this.clearAnchorSelection();
    this.hoveredItemId = null;
    this.hoveredAnchorIndex = null;
    this.hoveredSegment = null;
    this.commitShapeEditOrRemoveEmptyLayer(
      layer,
      before,
      after,
      pathItem.closed ? "Open Path" : "Delete Segment"
    );
  }

  private commitShapeEditOrRemoveEmptyLayer(
    layer: LayerNode & { shape: ShapeLayerData },
    before: ShapeLayerData,
    after: ShapeLayerData,
    label: string
  ): void {
    const state = this.hub.doc.getState();
    const isSoleRoot = layer.parentId === null && state.nodes.length === 1;
    if (after.items.length === 0 && !isSoleRoot) {
      const parentId = layer.parentId;
      const parentNode = parentId ? this.hub.doc.findNode(parentId) : null;
      const list =
        parentNode && parentNode.kind === "folder"
          ? parentNode.children
          : state.nodes;
      const removeIndex = list.findIndex((n) => n.id === layer.id);
      const removedLayer = layer;
      this.clearAnchorSelection();
      this.hub.history.execute({
        id: crypto.randomUUID(),
        label,
        execute: () => {
          this.hub.doc.removeNode(removedLayer.id);
        },
        undo: () => {
          this.hub.doc.insertNode(removedLayer, parentId, removeIndex);
          this.hub.doc.setActiveNode(removedLayer.id);
        },
      });
      this.syncUi();
      this.emitPreview();
      return;
    }

    this.clearAnchorSelection();
    this.commitShapeLayerEdit(layer.id, before, after, label);
    this.syncUi();
    this.emitPreview();
  }

  private closePathById(
    layer: LayerNode & { shape: ShapeLayerData },
    itemId: string
  ): void {
    const before = cloneShapeLayerData(layer.shape)!;
    const after = cloneShapeLayerData(layer.shape)!;
    const item = after.items.find((it) => it.id === itemId);
    if (!item || item.kind !== "path" || !canCloseShapePath(item)) return;
    closeShapePath(item);
    this.activeItemId = item.id;
    this.commitShapeLayerEdit(layer.id, before, after, "Close Path");
    this.syncUi();
    this.emitPreview();
  }

  private deleteSelectedAnchor(): void {
    const layer = this.getActiveEditableShapeLayer();
    if (!layer) return;
    const targets: SelectedAnchorRef[] =
      this.selectedAnchors.length > 0
        ? this.selectedAnchors
        : this.activeItemId && this.selectedAnchorIndex !== null
          ? [{ itemId: this.activeItemId, index: this.selectedAnchorIndex }]
          : [];
    if (targets.length === 0) return;

    const before = cloneShapeLayerData(layer.shape)!;
    const after = cloneShapeLayerData(layer.shape)!;

    const byItem = new Map<string, number[]>();
    for (const ref of targets) {
      let arr = byItem.get(ref.itemId);
      if (!arr) {
        arr = [];
        byItem.set(ref.itemId, arr);
      }
      if (!arr.includes(ref.index)) arr.push(ref.index);
    }

    let deletedCount = 0;
    for (let i = after.items.length - 1; i >= 0; i--) {
      const id = after.items[i].id;
      const indices = byItem.get(id);
      if (!indices || indices.length === 0) continue;
      const item =
        after.items[i].kind === "path"
          ? (after.items[i] as ShapePathItem)
          : primitiveToPathItem(after.items[i]);
      after.items[i] = item;
      indices.sort((a, b) => b - a);
      for (const idx of indices) {
        if (idx >= 0 && idx < item.anchors.length) {
          item.anchors.splice(idx, 1);
          deletedCount++;
        }
      }
      if (item.anchors.length < 2) {
        after.items.splice(i, 1);
      } else if (item.anchors.length === 2 && item.closed && !item.anchors.some(hasBezierHandles)) {
        // Keep 2-point linear paths open as lines; preserve closed 2-point Bezier loops.
        item.closed = false;
      }
    }

    if (deletedCount === 0) return;
    this.commitShapeEditOrRemoveEmptyLayer(
      layer,
      before,
      after,
      deletedCount > 1 ? `Delete ${deletedCount} Anchor Points` : "Delete Anchor Point"
    );
  }

  private isAnchorSelected(itemId: string, index: number): boolean {
    return this.selectedAnchors.some((s) => s.itemId === itemId && s.index === index);
  }

  private toggleAnchorSelection(itemId: string, index: number): void {
    const existing = this.selectedAnchors.findIndex(
      (s) => s.itemId === itemId && s.index === index
    );
    if (existing !== -1) {
      this.selectedAnchors.splice(existing, 1);
    } else {
      this.selectedAnchors.push({ itemId, index });
    }
    const last = this.selectedAnchors[this.selectedAnchors.length - 1] ?? null;
    this.activeItemId = last ? last.itemId : null;
    this.selectedAnchorIndex = last ? last.index : null;
  }

  private clearAnchorSelection(): void {
    this.selectedAnchors = [];
    this.selectedAnchorIndex = null;
    this.activeItemId = null;
  }

  private selectAnchorsOfItem(layer: LayerNode & { shape: ShapeLayerData }, itemId: string): void {
    const rawItem = layer.shape.items.find((it) => it.id === itemId);
    if (!rawItem || !rawItem.visible) return;
    const pathItem = rawItem.kind === "path" ? rawItem : primitiveToPathItem(rawItem);
    this.selectedAnchors = pathItem.anchors.map((_, index) => ({ itemId, index }));
    this.activeItemId = itemId;
    this.selectedAnchorIndex = pathItem.anchors.length > 0 ? 0 : null;
    this.syncUi();
    this.emitPreview();
  }

  private selectAllAnchors(layer: LayerNode & { shape: ShapeLayerData }): void {
    const next: SelectedAnchorRef[] = [];
    for (const rawItem of layer.shape.items) {
      if (!rawItem.visible) continue;
      const pathItem = rawItem.kind === "path" ? rawItem : primitiveToPathItem(rawItem);
      for (let index = 0; index < pathItem.anchors.length; index++) {
        next.push({ itemId: rawItem.id, index });
      }
    }
    this.selectedAnchors = next;
    const last = next[next.length - 1] ?? null;
    this.activeItemId = last ? last.itemId : null;
    this.selectedAnchorIndex = last ? last.index : null;
    this.syncUi();
    this.emitPreview();
  }

  private convertAnchorsMode(
    layer: LayerNode & { shape: ShapeLayerData },
    targets: SelectedAnchorRef[],
    mode: "linear" | "bezier"
  ): void {
    if (targets.length === 0) return;
    const before = cloneShapeLayerData(layer.shape)!;
    const after = cloneShapeLayerData(layer.shape)!;

    const byItem = new Map<string, number[]>();
    for (const ref of targets) {
      let arr = byItem.get(ref.itemId);
      if (!arr) {
        arr = [];
        byItem.set(ref.itemId, arr);
      }
      if (!arr.includes(ref.index)) arr.push(ref.index);
    }

    let changed = 0;
    for (let i = 0; i < after.items.length; i++) {
      const indices = byItem.get(after.items[i].id);
      if (!indices || indices.length === 0) continue;
      const item =
        after.items[i].kind === "path"
          ? (after.items[i] as ShapePathItem)
          : primitiveToPathItem(after.items[i]);
      after.items[i] = item;
      for (const idx of indices) {
        const a = item.anchors[idx];
        if (!a) continue;
        if (mode === "linear") {
          if (a.inHandle || a.outHandle) {
            a.inHandle = null;
            a.outHandle = null;
            changed++;
          }
        } else {
          if (!a.inHandle || !a.outHandle) {
            const { inHandle, outHandle } = this.computeSmoothHandles(item, idx);
            a.inHandle = inHandle;
            a.outHandle = outHandle;
            changed++;
          }
        }
      }
    }

    if (changed === 0) return;
    const label =
      mode === "linear"
        ? changed > 1
          ? `Convert ${changed} Nodes to Linear`
          : "Convert to Linear Node"
        : changed > 1
          ? `Convert ${changed} Nodes to Bezier`
          : "Convert to Bezier Node";
    this.commitShapeLayerEdit(layer.id, before, after, label);
    this.syncUi();
    this.emitPreview();
  }

  private closeAnchorContextMenu(): void {
    if (this.anchorMenuCleanup) {
      this.anchorMenuCleanup();
      this.anchorMenuCleanup = null;
    }
    if (this.anchorMenuEl) {
      this.anchorMenuEl.remove();
      this.anchorMenuEl = null;
    }
  }

  private openAnchorContextMenu(
    clientX: number,
    clientY: number,
    layer: LayerNode & { shape: ShapeLayerData },
    itemId: string,
    anchorIndex: number
  ): void {
    this.closeAnchorContextMenu();

    const visibleItems = layer.shape.items.filter((it) => it.visible);
    const hasMultiplePaths = visibleItems.length > 1;
    const targets: SelectedAnchorRef[] =
      this.selectedAnchors.length > 0
        ? [...this.selectedAnchors]
        : [{ itemId, index: anchorIndex }];

    let hasAnyHandle = false;
    let needsBezier = false;
    for (const ref of targets) {
      const rawItem = layer.shape.items.find((it) => it.id === ref.itemId);
      if (!rawItem) continue;
      const pathItem = rawItem.kind === "path" ? rawItem : primitiveToPathItem(rawItem);
      const a = pathItem.anchors[ref.index];
      if (!a) continue;
      if (a.inHandle || a.outHandle) hasAnyHandle = true;
      if (!a.inHandle || !a.outHandle) needsBezier = true;
    }

    const menu = document.createElement("div");
    menu.className = "pryma-context-menu";
    menu.addEventListener("contextmenu", (ev) => ev.preventDefault());

    const addItem = (label: string, onClick: () => void, disabled = false) => {
      const btn = document.createElement("button");
      btn.type = "button";
      btn.className = "pryma-context-item";
      btn.disabled = disabled;
      const labelEl = document.createElement("span");
      labelEl.textContent = label;
      btn.appendChild(labelEl);
      btn.addEventListener("click", () => {
        this.closeAnchorContextMenu();
        onClick();
      });
      menu.appendChild(btn);
    };

    const addDivider = () => {
      const div = document.createElement("div");
      div.className = "pryma-context-divider";
      menu.appendChild(div);
    };

    const clickedItem = layer.shape.items.find((it) => it.id === itemId);
    const canClosePath = Boolean(
      clickedItem &&
      clickedItem.kind === "path" &&
      canCloseShapePath(clickedItem)
    );
    const canContinuePath = Boolean(
      clickedItem &&
      clickedItem.kind === "path" &&
      !clickedItem.closed &&
      clickedItem.anchors.length >= 2 &&
      (anchorIndex === 0 || anchorIndex === clickedItem.anchors.length - 1)
    );

    if (hasMultiplePaths) {
      addItem("Select This Path", () => this.selectAnchorsOfItem(layer, itemId));
    }
    addItem("Select All", () => this.selectAllAnchors(layer));

    addDivider();

    if (canContinuePath) {
      addItem("Continue Path", () => this.startContinuePath(layer, itemId, anchorIndex));
    }
    if (canClosePath) {
      addItem("Close Path", () => this.closePathById(layer, itemId));
    }
    addItem(
      "Convert to Linear Node",
      () => this.convertAnchorsMode(layer, targets, "linear"),
      !hasAnyHandle
    );
    addItem(
      "Convert to Bezier Node",
      () => this.convertAnchorsMode(layer, targets, "bezier"),
      !needsBezier
    );

    addDivider();

    addItem("Delete", () => {
      if (this.selectedAnchors.length === 0) {
        this.selectedAnchors = [{ itemId, index: anchorIndex }];
        this.activeItemId = itemId;
        this.selectedAnchorIndex = anchorIndex;
      }
      this.deleteSelectedAnchor();
    });

    document.body.appendChild(menu);
    const rect = menu.getBoundingClientRect();
    menu.style.left = `${Math.max(8, Math.min(clientX, window.innerWidth - rect.width - 8))}px`;
    menu.style.top = `${Math.max(8, Math.min(clientY, window.innerHeight - rect.height - 8))}px`;

    const onOutside = (ev: PointerEvent) => {
      if (ev.target instanceof Node && !menu.contains(ev.target)) {
        this.closeAnchorContextMenu();
      }
    };
    const onKeyDown = (ev: KeyboardEvent) => {
      if (ev.key === "Escape") {
        ev.preventDefault();
        ev.stopPropagation();
        this.closeAnchorContextMenu();
      }
    };
    window.addEventListener("pointerdown", onOutside, true);
    window.addEventListener("keydown", onKeyDown, true);

    this.anchorMenuEl = menu;
    this.anchorMenuCleanup = () => {
      window.removeEventListener("pointerdown", onOutside, true);
      window.removeEventListener("keydown", onKeyDown, true);
    };
  }

  private convertSegmentMode(
    layer: LayerNode & { shape: ShapeLayerData },
    itemId: string,
    segmentIndex: number,
    mode: "arc" | "line"
  ): void {
    const before = cloneShapeLayerData(layer.shape)!;
    const after = cloneShapeLayerData(layer.shape)!;
    const itemIdx = after.items.findIndex((it) => it.id === itemId);
    if (itemIdx === -1) return;

    const item =
      after.items[itemIdx].kind === "path"
        ? (after.items[itemIdx] as ShapePathItem)
        : primitiveToPathItem(after.items[itemIdx]);
    after.items[itemIdx] = item;

    const n = item.anchors.length;
    const segCount = item.closed ? n : n - 1;
    if (segmentIndex < 0 || segmentIndex >= segCount) return;

    const a = item.anchors[segmentIndex];
    const b = item.anchors[(segmentIndex + 1) % n];

    if (mode === "line") {
      if (!a.outHandle && !b.inHandle) return;
      a.outHandle = null;
      b.inHandle = null;
      this.commitShapeLayerEdit(layer.id, before, after, "Convert Segment to Line");
      this.syncUi();
      this.emitPreview();
      return;
    }

    if (a.outHandle && b.inHandle) return;
    const dx = b.x - a.x;
    const dy = b.y - a.y;
    const chordLen = Math.hypot(dx, dy);
    if (chordLen < 1) return;

    const nx = -dy / chordLen;
    const ny = dx / chordLen;
    const defaultBow = Math.max(4, chordLen * 0.25);

    // Choose outward side relative to centroid on closed paths so edges bow outward.
    let defaultSign: 1 | -1 = 1;
    if (item.closed && n >= 3) {
      let cx = 0;
      let cy = 0;
      for (const pt of item.anchors) {
        cx += pt.x;
        cy += pt.y;
      }
      cx /= n;
      cy /= n;
      const mx = (a.x + b.x) * 0.5;
      const my = (a.y + b.y) * 0.5;
      defaultSign = (mx - cx) * nx + (my - cy) * ny >= 0 ? 1 : -1;
    }

    if (!a.outHandle && !b.inHandle) {
      a.outHandle = {
        x: a.x + dx * 0.25 + nx * defaultBow * defaultSign,
        y: a.y + dy * 0.25 + ny * defaultBow * defaultSign,
      };
      b.inHandle = {
        x: b.x - dx * 0.25 + nx * defaultBow * defaultSign,
        y: b.y - dy * 0.25 + ny * defaultBow * defaultSign,
      };
    } else if (a.outHandle) {
      const proj = (a.outHandle.x - a.x) * nx + (a.outHandle.y - a.y) * ny;
      const sign: 1 | -1 = Math.abs(proj) > 0.5 ? (proj > 0 ? 1 : -1) : defaultSign;
      const bow = Math.abs(proj) > 0.5 ? Math.abs(proj) : defaultBow;
      b.inHandle = {
        x: b.x - dx * 0.25 + nx * bow * sign,
        y: b.y - dy * 0.25 + ny * bow * sign,
      };
    } else if (b.inHandle) {
      const proj = (b.inHandle.x - b.x) * nx + (b.inHandle.y - b.y) * ny;
      const sign: 1 | -1 = Math.abs(proj) > 0.5 ? (proj > 0 ? 1 : -1) : defaultSign;
      const bow = Math.abs(proj) > 0.5 ? Math.abs(proj) : defaultBow;
      a.outHandle = {
        x: a.x + dx * 0.25 + nx * bow * sign,
        y: a.y + dy * 0.25 + ny * bow * sign,
      };
    }

    this.commitShapeLayerEdit(layer.id, before, after, "Convert Segment to Arc");
    this.syncUi();
    this.emitPreview();
  }

  private openSegmentContextMenu(
    clientX: number,
    clientY: number,
    layer: LayerNode & { shape: ShapeLayerData },
    itemId: string,
    segmentIndex: number
  ): void {
    this.closeAnchorContextMenu();

    const rawItem = layer.shape.items.find((it) => it.id === itemId);
    if (!rawItem) return;
    const pathItem = rawItem.kind === "path" ? rawItem : primitiveToPathItem(rawItem);
    const n = pathItem.anchors.length;
    const segCount = pathItem.closed ? n : n - 1;
    if (segmentIndex < 0 || segmentIndex >= segCount) return;
    const a = pathItem.anchors[segmentIndex];
    const b = pathItem.anchors[(segmentIndex + 1) % n];
    const hasOut = Boolean(a.outHandle);
    const hasIn = Boolean(b.inHandle);
    const canMakeArc = !hasOut || !hasIn;
    const canMakeLine = hasOut || hasIn;

    const menu = document.createElement("div");
    menu.className = "pryma-context-menu";
    menu.addEventListener("contextmenu", (ev) => ev.preventDefault());

    const addItem = (label: string, onClick: () => void) => {
      const btn = document.createElement("button");
      btn.type = "button";
      btn.className = "pryma-context-item";
      const labelEl = document.createElement("span");
      labelEl.textContent = label;
      btn.appendChild(labelEl);
      btn.addEventListener("click", () => {
        this.closeAnchorContextMenu();
        onClick();
      });
      menu.appendChild(btn);
    };

    if (canMakeArc) {
      addItem("Make Arc", () =>
        this.convertSegmentMode(layer, itemId, segmentIndex, "arc")
      );
    }
    if (canMakeLine) {
      addItem("Make Line", () =>
        this.convertSegmentMode(layer, itemId, segmentIndex, "line")
      );
    }

    const div = document.createElement("div");
    div.className = "pryma-context-divider";
    menu.appendChild(div);

    addItem("Delete Segment", () =>
      this.deleteSegmentAt(layer, itemId, segmentIndex)
    );

    document.body.appendChild(menu);
    const rect = menu.getBoundingClientRect();
    menu.style.left = `${Math.max(8, Math.min(clientX, window.innerWidth - rect.width - 8))}px`;
    menu.style.top = `${Math.max(8, Math.min(clientY, window.innerHeight - rect.height - 8))}px`;

    const onOutside = (ev: PointerEvent) => {
      if (ev.target instanceof Node && !menu.contains(ev.target)) {
        this.closeAnchorContextMenu();
      }
    };
    const onKeyDown = (ev: KeyboardEvent) => {
      if (ev.key === "Escape") {
        ev.preventDefault();
        ev.stopPropagation();
        this.closeAnchorContextMenu();
      }
    };
    window.addEventListener("pointerdown", onOutside, true);
    window.addEventListener("keydown", onKeyDown, true);
    this.anchorMenuEl = menu;
    this.anchorMenuCleanup = () => {
      window.removeEventListener("pointerdown", onOutside, true);
      window.removeEventListener("keydown", onKeyDown, true);
    };
  }

  // ── Hit-testing helpers ────────────────────────────────────────────────────

  private hitTestHandles(
    items: ShapeItem[],
    pt: ShapeVec2,
    radius: number
  ): { itemId: string; anchorIndex: number; side: "in" | "out" } | null {
    for (let i = items.length - 1; i >= 0; i--) {
      const item = items[i];
      if (!item.visible) continue;
      const pathItem = item.kind === "path" ? item : primitiveToPathItem(item);
      for (let aIdx = 0; aIdx < pathItem.anchors.length; aIdx++) {
        const a = pathItem.anchors[aIdx];
        if (a.outHandle && Math.hypot(pt.x - a.outHandle.x, pt.y - a.outHandle.y) <= radius) {
          return { itemId: item.id, anchorIndex: aIdx, side: "out" };
        }
        if (a.inHandle && Math.hypot(pt.x - a.inHandle.x, pt.y - a.inHandle.y) <= radius) {
          return { itemId: item.id, anchorIndex: aIdx, side: "in" };
        }
      }
    }
    return null;
  }

  private hitTestAnchors(
    items: ShapeItem[],
    pt: ShapeVec2,
    radius: number
  ): { itemId: string; anchorIndex: number } | null {
    for (let i = items.length - 1; i >= 0; i--) {
      const item = items[i];
      if (!item.visible) continue;
      const pathItem = item.kind === "path" ? item : primitiveToPathItem(item);
      for (let aIdx = 0; aIdx < pathItem.anchors.length; aIdx++) {
        const a = pathItem.anchors[aIdx];
        if (Math.hypot(pt.x - a.x, pt.y - a.y) <= radius) {
          return { itemId: item.id, anchorIndex: aIdx };
        }
      }
    }
    return null;
  }

  // ── Shared geometry & document command helpers ─────────────────────────────

  private snapCoord(x: number, y: number): ShapeVec2 {
    return { x: Math.floor(x) + 0.5, y: Math.floor(y) + 0.5 };
  }

  private buildPrimitiveItem(
    start: ShapeVec2,
    end: ShapeVec2,
    shiftKey: boolean,
    altKey: boolean
  ): ShapeItem {
    const id = this.dragItemId ?? nextShapeItemId(this.primitive);
    const boolOp: ShapeBoolOp =
      this.targetMode === "new" ? "union" : this.targetMode;
    const name = PRIMITIVE_LABELS[this.primitive];

    if (this.primitive === "line") {
      let endPt = shiftKey ? this.snapHandleAngle45(start, end) : { x: end.x, y: end.y };
      if (shiftKey) {
        endPt = {
          x: Math.round(endPt.x - 0.5) + 0.5,
          y: Math.round(endPt.y - 0.5) + 0.5,
        };
      }
      const startPt = altKey
        ? { x: start.x - (endPt.x - start.x), y: start.y - (endPt.y - start.y) }
        : { x: start.x, y: start.y };
      return {
        id,
        name,
        kind: "path",
        visible: true,
        boolOp,
        closed: false,
        anchors: [
          { x: startPt.x, y: startPt.y, inHandle: null, outHandle: null },
          { x: endPt.x, y: endPt.y, inHandle: null, outHandle: null },
        ],
      };
    }

    let x0: number;
    let y0: number;
    let x1: number;
    let y1: number;

    if (altKey) {
      let rx = Math.abs(end.x - start.x);
      let ry = Math.abs(end.y - start.y);
      if (shiftKey) {
        const s = Math.max(rx, ry);
        rx = s;
        ry = s;
      }
      x0 = start.x - rx;
      y0 = start.y - ry;
      x1 = start.x + rx;
      y1 = start.y + ry;
    } else {
      let dx = end.x - start.x;
      let dy = end.y - start.y;
      if (shiftKey) {
        const s = Math.max(Math.abs(dx), Math.abs(dy));
        dx = dx >= 0 ? s : -s;
        dy = dy >= 0 ? s : -s;
      }
      x0 = Math.min(start.x, start.x + dx);
      y0 = Math.min(start.y, start.y + dy);
      x1 = Math.max(start.x, start.x + dx);
      y1 = Math.max(start.y, start.y + dy);
    }

    const w = Math.max(0, x1 - x0);
    const h = Math.max(0, y1 - y0);
    const cx = x0 + w / 2;
    const cy = y0 + h / 2;

    if (this.primitive === "rect") {
      return { id, name, kind: "rect", visible: true, boolOp, x: x0, y: y0, w, h };
    }
    if (this.primitive === "ellipse") {
      return { id, name, kind: "ellipse", visible: true, boolOp, cx, cy, rx: w / 2, ry: h / 2 };
    }
    if (this.primitive === "triangle") {
      return { id, name, kind: "triangle", visible: true, boolOp, cx, cy, rx: w / 2, ry: h / 2 };
    }
    if (this.primitive === "star") {
      return {
        id,
        name: `${this.starPoints}-pt Star`,
        kind: "star",
        visible: true,
        boolOp,
        cx,
        cy,
        rx: w / 2,
        ry: h / 2,
        points: this.starPoints,
        innerRatio: this.starInnerRatio,
      };
    }
    return {
      id,
      name: `${this.sides}-gon`,
      kind: "polygon",
      visible: true,
      boolOp,
      cx,
      cy,
      rx: w / 2,
      ry: h / 2,
      sides: this.sides,
    };
  }

  private isItemNonDegenerate(item: ShapeItem): boolean {
    if (item.kind === "rect") return item.w >= 1 && item.h >= 1;
    if (item.kind === "path") {
      if (item.anchors.length < 2) return false;
      if (item.anchors.length === 2) {
        return (
          Math.hypot(
            item.anchors[1].x - item.anchors[0].x,
            item.anchors[1].y - item.anchors[0].y
          ) >= 1
        );
      }
      return true;
    }
    return item.rx >= 0.5 && item.ry >= 0.5;
  }

  private removeBezierHandleAt(
    layer: LayerNode & { shape: ShapeLayerData },
    itemId: string,
    anchorIndex: number,
    side: "in" | "out",
    beforeShape?: ShapeLayerData
  ): void {
    const before = beforeShape ?? cloneShapeLayerData(layer.shape)!;
    const after = cloneShapeLayerData(layer.shape)!;
    const itemIdx = after.items.findIndex((it) => it.id === itemId);
    if (itemIdx === -1) return;
    const item =
      after.items[itemIdx].kind === "path"
        ? (after.items[itemIdx] as ShapePathItem)
        : primitiveToPathItem(after.items[itemIdx]);
    after.items[itemIdx] = item;
    const a = item.anchors[anchorIndex];
    if (!a) return;
    if (side === "out") a.outHandle = null;
    else a.inHandle = null;
    this.activeItemId = item.id;
    this.selectedAnchorIndex = anchorIndex;
    this.commitShapeLayerEdit(layer.id, before, after, "Remove Bezier Handle");
  }

  private snapHandleAngle45(anchor: ShapeVec2, target: ShapeVec2): ShapeVec2 {
    const dx = target.x - anchor.x;
    const dy = target.y - anchor.y;
    const len = Math.hypot(dx, dy);
    if (len <= 1e-4) return target;
    const step = Math.PI / 4;
    const snappedAngle = Math.round(Math.atan2(dy, dx) / step) * step;
    return {
      x: anchor.x + Math.cos(snappedAngle) * len,
      y: anchor.y + Math.sin(snappedAngle) * len,
    };
  }

  private computeSmoothHandles(
    item: ShapePathItem,
    anchorIndex: number
  ): { inHandle: ShapeVec2 | null; outHandle: ShapeVec2 | null } {
    const anchors = item.anchors;
    const n = anchors.length;
    const a = anchors[anchorIndex];
    if (!a || n < 2) return { inHandle: null, outHandle: null };

    const prev = item.closed
      ? anchors[(anchorIndex - 1 + n) % n]
      : anchorIndex > 0
        ? anchors[anchorIndex - 1]
        : null;
    const next = item.closed
      ? anchors[(anchorIndex + 1) % n]
      : anchorIndex < n - 1
        ? anchors[anchorIndex + 1]
        : null;

    let tx = 0;
    let ty = 0;
    if (prev && next) {
      tx = next.x - prev.x;
      ty = next.y - prev.y;
    } else if (next) {
      tx = next.x - a.x;
      ty = next.y - a.y;
    } else if (prev) {
      tx = a.x - prev.x;
      ty = a.y - prev.y;
    }

    const tLen = Math.hypot(tx, ty);
    const ux = tLen > 1e-4 ? tx / tLen : 1;
    const uy = tLen > 1e-4 ? ty / tLen : 0;

    const inLen = prev
      ? Math.max(4, Math.hypot(a.x - prev.x, a.y - prev.y) * 0.3)
      : 0;
    const outLen = next
      ? Math.max(4, Math.hypot(next.x - a.x, next.y - a.y) * 0.3)
      : 0;

    return {
      inHandle: prev ? { x: a.x - ux * inLen, y: a.y - uy * inLen } : null,
      outHandle: next ? { x: a.x + ux * outLen, y: a.y + uy * outLen } : null,
    };
  }

  private countConvertedPrimitives(
    before: ShapeLayerData,
    after: ShapeLayerData
  ): number {
    let count = 0;
    const beforeById = new Map(before.items.map((it) => [it.id, it]));
    for (const item of after.items) {
      const prev = beforeById.get(item.id);
      if (prev && prev.kind !== "path" && item.kind === "path") {
        count += 1;
      }
    }
    return count;
  }

  private commitShapeLayerEdit(
    layerId: string,
    before: ShapeLayerData,
    after: ShapeLayerData,
    label: string
  ): void {
    const convertedCount = this.countConvertedPrimitives(before, after);
    const executeCommit = () => {
      this.hub.history.execute({
        id: crypto.randomUUID(),
        label,
        execute: () => {
          this.hub.doc.setLayerShape(layerId, after, false);
        },
        undo: () => {
          this.hub.doc.setLayerShape(layerId, before, false);
        },
      });
    };

    if (convertedCount === 0) {
      executeCommit();
      return;
    }

    if (this.convertPromptOpen) return;
    this.convertPromptOpen = true;
    void (async () => {
      try {
        const choice = await showConfirmDialog<"convert" | "cancel">({
          title:
            convertedCount === 1
              ? "Convert Primitive to Shape?"
              : "Convert Primitives to Shapes?",
          message:
            convertedCount === 1
              ? "Editing this primitive will permanently convert it into a shape and remove its primitive properties."
              : `Editing these items will permanently convert ${convertedCount} primitives into shapes and remove their primitive properties.`,
          buttons: [
            { id: "cancel", label: "Cancel", variant: "default" },
            { id: "convert", label: "Convert", variant: "primary" },
          ],
          cancelId: "cancel",
          focusId: "convert",
        });

        if (choice === "convert") {
          executeCommit();
        } else {
          // Restore the untouched primitive state if the user cancels.
          this.hub.doc.setLayerShape(layerId, before, false);
        }
        this.pruneStaleSelection();
        this.syncUi();
        this.emitPreview();
      } finally {
        this.convertPromptOpen = false;
      }
    })();
  }

  private commitShapeItem(item: ShapeItem): void {
    const doc = this.hub.doc;
    const state = doc.getState();
    const activeNode = doc.getActiveNode();
    const canCombine =
      this.targetMode !== "new" &&
      activeNode &&
      isShapeLayer(activeNode) &&
      !doc.isNodeLocked(activeNode);
    const parentId =
      activeNode && activeNode.kind === "folder"
        ? activeNode.id
        : activeNode?.parentId ?? null;
    const targetOffsetNodeId = canCombine ? activeNode.id : parentId;
    const targetOff = this.getLayerOffset(targetOffsetNodeId);
    const symSourceRaw = state.symmetry?.enabled
      ? state.symmetry.sources.find((s) => s.id === state.symmetry.activeSourceId) ?? null
      : null;
    const symSource = symSourceRaw
      ? {
          ...symSourceRaw,
          cx: symSourceRaw.cx - targetOff.dx,
          cy: symSourceRaw.cy - targetOff.dy,
        }
      : null;
    const itemsToAdd = mirrorShapeItemWithSymmetry(item, symSource);

    if (canCombine && activeNode.kind === "layer" && activeNode.shape) {
      const layerId = activeNode.id;
      const before = cloneShapeLayerData(activeNode.shape)!;
      const after = cloneShapeLayerData(activeNode.shape)!;
      if (item.kind === "path" && !item.closed && !after.stroke.enabled) {
        after.stroke.enabled = true;
      }
      for (const it of itemsToAdd) {
        after.items.push(cloneShapeItem(it));
      }
      this.commitShapeLayerEdit(
        layerId,
        before,
        after,
        `Add ${item.name} (${item.boolOp})`
      );
      this.revealCreatedShapeInPanel(layerId, itemsToAdd[0]?.id);
      return;
    }

    const shapeData = createDefaultShapeLayerData(this.fill.color, this.stroke.color);
    shapeData.fill = { ...this.fill };
    shapeData.stroke = { ...this.stroke };
    // Ensure open paths always show a visible stroke even if user had stroke turned off.
    if (item.kind === "path" && !item.closed && !shapeData.stroke.enabled) {
      shapeData.stroke.enabled = true;
    }
    for (const it of itemsToAdd) {
      shapeData.items.push(cloneShapeItem({ ...it, boolOp: "union" }));
    }

    const prevActiveId = activeNode?.id ?? null;
    const layer = doc.createShapeLayerNode(shapeData, item.name, parentId);
    const insertIndex = this.computeInsertIndex(parentId, prevActiveId);

    this.hub.history.execute({
      id: crypto.randomUUID(),
      label: `New Shape: ${item.name}`,
      execute: () => {
        doc.insertNode(layer, parentId, insertIndex);
        doc.setActiveNode(layer.id);
      },
      undo: () => {
        doc.removeNode(layer.id);
        if (prevActiveId) doc.setActiveNode(prevActiveId);
      },
    });
    this.revealCreatedShapeInPanel(layer.id, itemsToAdd[0]?.id);
  }

  private revealCreatedShapeInPanel(
    layerId: string,
    primaryItemId?: string
  ): void {
    this.hub.ui.openRightPanel("shapes");
    if (!primaryItemId) return;
    this.hub.selectedShapeItems = { layerId, itemIds: [primaryItemId] };
    this.hub.events.emit("shapes:select-items", {
      layerId,
      itemIds: [primaryItemId],
    });
  }

  private computeInsertIndex(
    parentId: string | null,
    activeId: string | null
  ): number | undefined {
    const state = this.hub.doc.getState();
    const list =
      parentId === null
        ? state.nodes
        : (() => {
            const parent = this.hub.doc.findNode(parentId);
            return parent && parent.kind === "folder" ? parent.children : state.nodes;
          })();
    if (!activeId) return list.length;
    const idx = list.findIndex((n) => n.id === activeId);
    return idx === -1 ? list.length : idx + 1;
  }

  private getActiveEditableShapeLayer(): (LayerNode & { shape: ShapeLayerData }) | null {
    const node = this.hub.doc.getActiveNode();
    if (!node || !isShapeLayer(node) || this.hub.doc.isNodeLocked(node)) return null;
    return node;
  }

  private previewStyleOnActiveShape(): void {
    const layer = this.getActiveEditableShapeLayer();
    if (!layer) return;
    const next = cloneShapeLayerData(layer.shape)!;
    next.fill = { ...this.fill };
    next.stroke = { ...this.stroke };
    this.isSyncingUi = true;
    this.hub.doc.setLayerShape(layer.id, next, false);
    this.isSyncingUi = false;
  }

  private applyStyleToActiveShape(label: string): void {
    const layer = this.getActiveEditableShapeLayer();
    if (!layer) return;
    const before = cloneShapeLayerData(layer.shape)!;
    const after = cloneShapeLayerData(layer.shape)!;
    after.fill = { ...this.fill };
    after.stroke = { ...this.stroke };
    if (
      before.fill.enabled === after.fill.enabled &&
      before.fill.color === after.fill.color &&
      before.fill.opacity === after.fill.opacity &&
      before.stroke.enabled === after.stroke.enabled &&
      before.stroke.color === after.stroke.color &&
      before.stroke.width === after.stroke.width &&
      before.stroke.opacity === after.stroke.opacity
    ) {
      return;
    }
    this.commitShapeLayerEdit(layer.id, before, after, label);
  }

  private pruneStaleSelection(): void {
    if (!this.hub.doc.hasActiveDocument()) {
      this.clearAnchorSelection();
      this.hoveredItemId = null;
      this.hoveredAnchorIndex = null;
      return;
    }
    const node = this.hub.doc.getActiveNode();
    if (!node || !isShapeLayer(node)) {
      this.clearAnchorSelection();
      this.hoveredItemId = null;
      this.hoveredAnchorIndex = null;
      return;
    }
    const getAnchorCount = (it: ShapeItem): number =>
      it.kind === "path"
        ? it.anchors.length
        : primitiveToPathItem(it).anchors.length;
    this.selectedAnchors = this.selectedAnchors.filter((ref) => {
      const it = node.shape.items.find((item) => item.id === ref.itemId);
      return Boolean(it && ref.index >= 0 && ref.index < getAnchorCount(it));
    });
    if (!this.activeItemId) return;
    const item = node.shape.items.find((it) => it.id === this.activeItemId);
    if (!item) {
      this.activeItemId = null;
      this.selectedAnchorIndex = null;
      this.hoveredItemId = null;
      this.hoveredAnchorIndex = null;
      return;
    }
    const anchorCount = getAnchorCount(item);
    if (
      this.selectedAnchorIndex !== null &&
      this.selectedAnchorIndex >= anchorCount
    ) {
      this.selectedAnchorIndex = null;
    }
    if (
      this.hoveredAnchorIndex !== null &&
      this.hoveredAnchorIndex >= anchorCount
    ) {
      this.hoveredAnchorIndex = null;
    }
  }

  private syncFromActiveLayer(): void {
    if (!this.hub.doc.hasActiveDocument()) return;
    const node = this.hub.doc.getActiveNode();
    if (!node || !isShapeLayer(node)) return;
    this.fill = { ...node.shape.fill };
    this.stroke = { ...node.shape.stroke };
    this.syncUi();
    this.emitSettings();
  }

  private syncUi(): void {
    for (const [kind, btn] of this.primitiveButtons) {
      btn.classList.toggle("is-active", kind === this.primitive);
    }
    const showCount =
      this.activeTool === "shapes" &&
      (this.primitive === "polygon" || this.primitive === "star");
    this.sidesGroup.style.display = showCount ? "flex" : "none";
    this.sidesLabel.textContent = this.primitive === "star" ? "Points:" : "Sides:";
    this.sidesInput.value = String(
      this.primitive === "star" ? this.starPoints : this.sides
    );

    for (const [mode, btn] of this.boolButtons) {
      btn.classList.toggle("is-active", mode === this.targetMode);
    }

    this.fillSwitch.setChecked(this.fill.enabled);
    this.fillColorBtn.style.backgroundColor = packedToHex(this.fill.color);
    this.fillOpacityInput.value = String(this.fill.opacity);

    this.strokeSwitch.setChecked(this.stroke.enabled);
    this.strokeColorBtn.style.backgroundColor = packedToHex(this.stroke.color);
    this.strokeWidthInput.value = String(this.stroke.width);
    this.strokeOpacityInput.value = String(this.stroke.opacity);
  }

  private emitSettings(): void {
    this.hub.events.emit("shapes:tool-settings", {
      primitive: this.primitive,
      sides: this.sides,
      boolOp: this.targetMode === "new" ? "union" : this.targetMode,
      fill: { ...this.fill },
      stroke: { ...this.stroke },
    });
  }

  private emitPreview(): void {
    if (!this.hub.doc.hasActiveDocument()) {
      this.hub.events.emit("shapes:preview", null);
      return;
    }
    const node = this.hub.doc.getActiveNode();
    const activeShape = node && isShapeLayer(node) ? node : null;
    const items = activeShape
      ? this.draftEditOrigin && this.draftEditOrigin.layerId === activeShape.id
        ? activeShape.shape.items.filter((it) => it.id !== this.draftEditOrigin!.itemId)
        : activeShape.shape.items
      : [];
    this.hub.events.emit("shapes:preview", {
      layerId: activeShape?.id ?? null,
      draftOffsetNodeId: this.isDraggingPrimitive
        ? this.dragOffsetNodeId
        : this.draftPath
          ? this.draftOffsetNodeId
          : this.getDraftOffsetNodeId(),
      items,
      activeItemId: this.activeItemId,
      selectedAnchorIndex: this.selectedAnchorIndex,
      selectedAnchors: this.selectedAnchors,
      hoveredItemId: this.hoveredItemId,
      hoveredAnchorIndex: this.hoveredAnchorIndex,
      hoveredSegment: this.hoveredSegment,
      selectBox: this.selectBox,
      draftPath: this.draftPath,
      draftCursor: this.draftCursor,
      draftPrimitive: this.dragItem,
    });
  }
}
