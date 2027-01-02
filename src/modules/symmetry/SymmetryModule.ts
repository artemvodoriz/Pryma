import { listen } from "@tauri-apps/api/event";
import {
  attachLabelScrub,
  computeNodeAutoContentBounds,
  createSegmentedToggle,
  createToggleSwitch,
  getUiColors,
  isInputFocused,
  normalizeTiledGridSize,
  normalizeTiledMode,
  normalizeTiledOpacity,
  resolveUiColor,
  setIcon,
  SYMMETRY_PRESETS,
  TILED_GRID_SIZES,
  type PrymaHub,
  type PrymaModule,
  type SegmentedToggleHandle,
  type SymmetryClipMode,
  type SymmetryPreset,
  type SymmetrySource,
  type SymmetryState,
  type TiledGridSize,
  type TiledMode,
  type ToggleSwitchHandle,
  type ViewportPointerPayload,
  type ViewportTransform,
} from "../../core";

type DrawModeTab = "symmetry" | "tiled" | "view";

const DEFAULT_SYMMETRY_COLOR = "#38bdf8";

/**
 * Draw Assist module (`mod-symmetry`):
 * Provides a floating top-left canvas button and popover combining Symmetry
 * (integer-aligned mirror/rotational axes), Tiled Mode (seamless preview),
 * and non-destructive Flip View controls.
 */
export class SymmetryModule implements PrymaModule {
  readonly id = "mod-symmetry";

  private hub!: PrymaHub;
  private fabBtn!: HTMLButtonElement;
  private popoverEl!: HTMLElement;
  private popoverOpen = false;
  private popoverTab: DrawModeTab = "symmetry";
  private readonly popoverTabBtns = new Map<DrawModeTab, HTMLButtonElement>();
  private symmetryPageEl!: HTMLElement;
  private tiledPageEl!: HTMLElement;
  private viewPageEl!: HTMLElement;
  private flipViewXSwitch!: ToggleSwitchHandle;
  private flipViewYSwitch!: ToggleSwitchHandle;
  private flipReferencesSwitch!: ToggleSwitchHandle;
  private flipViewResetBtn!: HTMLButtonElement;
  private flipViewX = false;
  private flipViewY = false;
  private flipReferences = true;

  private showSymmetrySwitch!: ToggleSwitchHandle;
  private addBtn!: HTMLButtonElement;
  private listEl!: HTMLElement;
  private controlsEl!: HTMLElement;
  private xInput!: HTMLInputElement;
  private yInput!: HTMLInputElement;
  private snapCanvasBtn!: HTMLButtonElement;
  private snapSelectionBtn!: HTMLButtonElement;
  private presetButtons = new Map<SymmetryPreset, HTMLButtonElement>();
  private clipToggle!: SegmentedToggleHandle<SymmetryClipMode>;

  private readonly tiledModeBtns = new Map<TiledMode, HTMLButtonElement>();
  private readonly tiledGridSizeBtns = new Map<TiledGridSize, HTMLButtonElement>();
  private tiledMode: TiledMode = "off";
  private tiledGridSize: TiledGridSize = 3;
  private tiledOpacityInput!: HTMLInputElement;
  private tiledOpacity = 100;
  private tiledShowBorderSwitch!: ToggleSwitchHandle;
  private tiledShowBorder = true;

  private lastActiveTabId: string | null = null;

  private editMode = false;
  private activeTool = "pencil";
  private draggingSourceId: string | null = null;
  private dragStart: {
    clientX: number;
    clientY: number;
    cx: number;
    cy: number;
  } | null = null;
  private localHistory: SymmetryState[] = [];
  private localHistoryIndex = -1;
  private lastUndoRedoAt = 0;
  private viewportTransform: ViewportTransform = {
    panX: 0,
    panY: 0,
    zoom: 1,
    viewWidth: 0,
    viewHeight: 0,
  };
  private readonly unsubscribers: Array<() => void> = [];

  init(hub: PrymaHub): void {
    this.hub = hub;
    this.lastActiveTabId = this.hub.doc.getActiveTabId();
    this.mountFloatingWidget();
    this.bindEvents();
    this.loadTiledFromDocument();
    this.render();
  }

  dispose(): void {
    this.setEditMode(false);
    this.setPopoverOpen(false);
    for (const unsub of this.unsubscribers) {
      unsub();
    }
    this.unsubscribers.length = 0;
    this.fabBtn.remove();
    this.popoverEl.remove();
  }

  private mountFloatingWidget(): void {
    this.fabBtn = document.createElement("button");
    this.fabBtn.type = "button";
    this.fabBtn.className = "pryma-ruler-fab pryma-draw-mode-fab";
    setIcon(this.fabBtn, "symmetryPanel", { size: 18, strokeWidth: 1.75 });
    this.fabBtn.title = "Draw Assist (Symmetry, Tiled & View)";
    this.fabBtn.setAttribute("aria-label", "Draw Assist");
    this.fabBtn.addEventListener("pointerdown", (e) => e.stopPropagation());
    this.fabBtn.addEventListener("click", (e) => {
      e.stopPropagation();
      this.setPopoverOpen(!this.popoverOpen);
    });

    this.popoverEl = document.createElement("div");
    this.popoverEl.className = "pryma-ruler-popover pryma-draw-mode-popover";
    this.popoverEl.style.display = "none";
    this.popoverEl.addEventListener("pointerdown", (e) => e.stopPropagation());

    const title = document.createElement("div");
    title.className = "pryma-ruler-popover-title";
    title.textContent = "Draw Assist";

    const tabsRow = document.createElement("div");
    tabsRow.className = "pryma-viewport-popover-tabs is-cols-3";
    tabsRow.setAttribute("role", "tablist");
    const tabs: Array<{ id: DrawModeTab; label: string }> = [
      { id: "symmetry", label: "Symmetry" },
      { id: "tiled", label: "Tiled" },
      { id: "view", label: "View" },
    ];
    for (const def of tabs) {
      const btn = document.createElement("button");
      btn.type = "button";
      btn.className = "pryma-viewport-popover-tab";
      btn.textContent = def.label;
      btn.setAttribute("role", "tab");
      btn.addEventListener("click", () => this.setPopoverTab(def.id));
      this.popoverTabBtns.set(def.id, btn);
      tabsRow.appendChild(btn);
    }

    // Unified card helper matching UI_RULES.md (.pryma-modal-field.is-stacked)
    const createBlock = (heading: string, ...children: HTMLElement[]): HTMLElement => {
      const block = document.createElement("div");
      block.className = "pryma-modal-field is-stacked";
      const header = document.createElement("span");
      header.textContent = heading;
      block.append(header, ...children);
      return block;
    };

    // Symmetry tab
    this.showSymmetrySwitch = createToggleSwitch({
      label: "Show Symmetry",
      checked: false,
      title: "Show or hide symmetry axes on canvas",
      onChange: (checked) => {
        if (!this.hub.doc.hasActiveDocument()) return;
        if (!checked) this.setEditMode(false);
        this.setEnabled(checked);
      },
    });

    this.listEl = document.createElement("div");
    this.listEl.className = "pryma-symmetry-list";

    this.addBtn = document.createElement("button");
    this.addBtn.type = "button";
    this.addBtn.className = "pryma-btn-compact pryma-ruler-clear-btn";
    this.addBtn.textContent = "+ Add Axis";
    this.addBtn.title = "Add a new symmetry axis at canvas center";
    this.addBtn.addEventListener("click", () => this.addSource());

    const symmetryToggleBlock = document.createElement("div");
    symmetryToggleBlock.className = "pryma-modal-field is-stacked";
    symmetryToggleBlock.appendChild(this.showSymmetrySwitch.row);

    const axesBlock = createBlock(
      "Axes",
      this.listEl,
      this.addBtn
    );

    this.controlsEl = document.createElement("div");
    this.controlsEl.className = "pryma-modal-form";

    // Center X/Y block (strictly integer grid intersections)
    const coordsRow = document.createElement("div");
    coordsRow.className = "pryma-symmetry-coords";

    const makeCoordField = (
      labelText: string,
      titleText: string
    ): { el: HTMLElement; input: HTMLInputElement } => {
      const group = document.createElement("label");
      group.className = "pryma-option-group pryma-symmetry-field";
      const label = document.createElement("span");
      label.className = "pryma-symmetry-field-label";
      label.textContent = labelText;
      const input = document.createElement("input");
      input.type = "number";
      input.step = "1";
      input.className = "pryma-option-input pryma-symmetry-num";
      input.title = titleText;
      input.addEventListener("change", () => this.applyCoordsFromInputs());
      input.addEventListener("keydown", (e) => {
        if (e.key === "Enter") {
          e.preventDefault();
          e.stopPropagation();
          input.blur();
        }
      });
      attachLabelScrub(label, input, { dispatchChangeLive: true });
      group.append(label, input);
      return { el: group, input };
    };

    const xGroup = makeCoordField("X", "Integer grid intersection X coordinate");
    this.xInput = xGroup.input;
    const yGroup = makeCoordField("Y", "Integer grid intersection Y coordinate");
    this.yInput = yGroup.input;
    coordsRow.append(xGroup.el, yGroup.el);

    // Quick snap buttons
    const snapRow = document.createElement("div");
    snapRow.className = "pryma-symmetry-snap-row";
    this.snapCanvasBtn = document.createElement("button");
    this.snapCanvasBtn.type = "button";
    this.snapCanvasBtn.className = "pryma-btn-compact";
    this.snapCanvasBtn.textContent = "Center Canvas";
    this.snapCanvasBtn.title = "Snap active symmetry center to canvas center";
    this.snapCanvasBtn.addEventListener("click", () => this.snapToCanvasCenter());

    this.snapSelectionBtn = document.createElement("button");
    this.snapSelectionBtn.type = "button";
    this.snapSelectionBtn.className = "pryma-btn-compact";
    this.snapSelectionBtn.textContent = "Center Sel.";
    this.snapSelectionBtn.title =
      "Snap active symmetry center to pixel selection or selected layer content";
    this.snapSelectionBtn.addEventListener("click", () => this.snapToSelectionCenter());
    snapRow.append(this.snapCanvasBtn, this.snapSelectionBtn);

    // Grouped preset blocks: Mirror (4+3 layout) and Rotate (3-column row)
    const mirrorRow1 = document.createElement("div");
    mirrorRow1.className = "pryma-symmetry-preset-grid is-cols-4";
    const mirrorRow2 = document.createElement("div");
    mirrorRow2.className = "pryma-symmetry-preset-grid is-cols-3";

    const rotateRow = document.createElement("div");
    rotateRow.className = "pryma-symmetry-preset-grid is-cols-3";

    const mirrorPrimaryIds = new Set<SymmetryPreset>([
      "vertical",
      "horizontal",
      "diag-bs",
      "diag-fs",
    ]);

    for (const def of SYMMETRY_PRESETS) {
      const btn = document.createElement("button");
      btn.type = "button";
      btn.className = "pryma-btn-compact pryma-symmetry-preset-btn";
      btn.textContent = def.shortLabel;
      btn.title = `${def.label} (${def.multiplier}x)`;
      btn.addEventListener("click", () => this.updateActiveSource({ preset: def.id }));
      this.presetButtons.set(def.id, btn);
      if (def.group === "rotate") {
        rotateRow.appendChild(btn);
      } else if (mirrorPrimaryIds.has(def.id)) {
        mirrorRow1.appendChild(btn);
      } else {
        mirrorRow2.appendChild(btn);
      }
    }

    // Segment behavior block
    this.clipToggle = createSegmentedToggle<SymmetryClipMode>({
      options: [
        {
          value: "cross",
          label: "Cross-Segment",
          title: "Strokes and fills may cross symmetry axes freely",
        },
        {
          value: "clipped",
          label: "Segment-Clipped",
          title: "Actions are clipped strictly inside the starting segment",
        },
      ],
      value: "cross",
      onChange: (mode) => this.updateActiveSource({ clipMode: mode }),
    });

    this.controlsEl.append(
      createBlock("Center (px)", coordsRow, snapRow),
      createBlock("Mirror", mirrorRow1, mirrorRow2),
      createBlock("Rotate", rotateRow),
      createBlock("Segment Boundary", this.clipToggle.element)
    );

    this.symmetryPageEl = document.createElement("div");
    this.symmetryPageEl.className = "pryma-modal-form pryma-symmetry-page";
    this.symmetryPageEl.append(symmetryToggleBlock, axesBlock, this.controlsEl);

    // Tiled tab
    const tiledModeRow = document.createElement("div");
    tiledModeRow.className = "pryma-ruler-grid-mode-row";
    const tiledModes: Array<{ mode: TiledMode; label: string; title: string }> = [
      { mode: "off", label: "Off", title: "Disable seamless tiled mode" },
      { mode: "x", label: "X", title: "Repeat seamlessly along horizontal X axis" },
      { mode: "y", label: "Y", title: "Repeat seamlessly along vertical Y axis" },
      { mode: "xy", label: "X + Y", title: "Repeat seamlessly in grid (X and Y)" },
    ];
    for (const def of tiledModes) {
      const btn = document.createElement("button");
      btn.type = "button";
      btn.className = "pryma-btn-compact";
      btn.textContent = def.label;
      btn.title = def.title;
      btn.addEventListener("click", () => this.setTiledMode(def.mode));
      this.tiledModeBtns.set(def.mode, btn);
      tiledModeRow.appendChild(btn);
    }

    const tiledSizeLabel = document.createElement("div");
    tiledSizeLabel.className = "pryma-ruler-popover-label";
    tiledSizeLabel.textContent = "Grid Size";

    const tiledSizeRow = document.createElement("div");
    tiledSizeRow.className = "pryma-tiled-size-row";
    for (const size of TILED_GRID_SIZES) {
      const btn = document.createElement("button");
      btn.type = "button";
      btn.className = "pryma-btn-compact";
      btn.textContent = `${size}×${size}`;
      btn.title = `Tile repeat grid: ${size}×${size} (${size} copies along active axes)`;
      btn.addEventListener("click", () => this.setTiledGridSize(size));
      this.tiledGridSizeBtns.set(size, btn);
      tiledSizeRow.appendChild(btn);
    }

    const tiledModeBlock = createBlock(
      "Tiled Mode",
      tiledModeRow,
      tiledSizeLabel,
      tiledSizeRow
    );

    const tiledOpacityRow = document.createElement("label");
    tiledOpacityRow.className = "pryma-option-group pryma-tiled-opacity-row";
    const tiledOpLabel = document.createElement("span");
    tiledOpLabel.textContent = "Surrounding Opacity (%):";

    this.tiledOpacityInput = document.createElement("input");
    this.tiledOpacityInput.type = "number";
    this.tiledOpacityInput.min = "0";
    this.tiledOpacityInput.max = "100";
    this.tiledOpacityInput.step = "1";
    this.tiledOpacityInput.value = String(this.tiledOpacity);
    this.tiledOpacityInput.className = "pryma-option-input";
    this.tiledOpacityInput.title = "Opacity of surrounding tile copies (0–100%)";
    attachLabelScrub(tiledOpLabel, this.tiledOpacityInput, {
      dispatchChangeLive: true,
    });
    this.tiledOpacityInput.addEventListener("input", () => {
      const parsed = Number.parseInt(this.tiledOpacityInput.value, 10);
      if (!Number.isNaN(parsed)) {
        this.tiledOpacity = normalizeTiledOpacity(parsed);
        this.persistTiledToDocument();
        this.emitTiled();
      }
    });
    this.tiledOpacityInput.addEventListener("change", () => {
      const parsed = Number.parseInt(this.tiledOpacityInput.value, 10);
      this.setTiledOpacity(Number.isNaN(parsed) ? 100 : parsed);
    });
    tiledOpacityRow.append(tiledOpLabel, this.tiledOpacityInput);

    this.tiledShowBorderSwitch = createToggleSwitch({
      label: "Show Main Tile Border",
      checked: this.tiledShowBorder,
      title: "Show or hide the boundary outline of the center tile",
      onChange: (checked) => this.setTiledShowBorder(checked),
    });

    const tiledPreviewBlock = createBlock(
      "Tile Preview",
      tiledOpacityRow,
      this.tiledShowBorderSwitch.row
    );

    this.tiledPageEl = document.createElement("div");
    this.tiledPageEl.className = "pryma-modal-form";
    this.tiledPageEl.append(tiledModeBlock, tiledPreviewBlock);

    // View tab (non-destructive Flip View preview)
    this.flipViewXSwitch = createToggleSwitch({
      label: "Flip Horizontal (F)",
      checked: this.flipViewX,
      title: "Mirror the canvas view horizontally without changing pixels (tap F to toggle, hold F to peek)",
      onChange: (checked) => {
        this.hub.events.emit("viewport:set-flip-view", { flipX: checked });
      },
    });

    this.flipViewYSwitch = createToggleSwitch({
      label: "Flip Vertical (Shift+F)",
      checked: this.flipViewY,
      title: "Mirror the canvas view vertically without changing pixels (tap Shift+F to toggle, hold Shift+F to peek)",
      onChange: (checked) => {
        this.hub.events.emit("viewport:set-flip-view", { flipY: checked });
      },
    });

    this.flipReferencesSwitch = createToggleSwitch({
      label: "Flip References",
      checked: this.flipReferences,
      title: "Also mirror RefBoard images when Flip View is active",
      onChange: (checked) => {
        this.hub.events.emit("viewport:set-flip-view", {
          flipReferences: checked,
        });
      },
    });

    this.flipViewResetBtn = document.createElement("button");
    this.flipViewResetBtn.type = "button";
    this.flipViewResetBtn.className = "pryma-btn-compact pryma-ruler-clear-btn";
    this.flipViewResetBtn.textContent = "Reset Flip View";
    this.flipViewResetBtn.disabled = true;
    this.flipViewResetBtn.addEventListener("click", () => {
      this.hub.events.emit("viewport:set-flip-view", {
        flipX: false,
        flipY: false,
      });
    });

    const flipViewBlock = createBlock(
      "Flip View",
      this.flipViewXSwitch.row,
      this.flipViewYSwitch.row,
      this.flipReferencesSwitch.row,
      this.flipViewResetBtn
    );

    this.viewPageEl = document.createElement("div");
    this.viewPageEl.className = "pryma-modal-form";
    this.viewPageEl.append(flipViewBlock);

    this.popoverEl.append(
      title,
      tabsRow,
      this.symmetryPageEl,
      this.tiledPageEl,
      this.viewPageEl
    );
    this.hub.ui.viewport.append(this.fabBtn);
    document.body.appendChild(this.popoverEl);
    this.setPopoverTab(this.popoverTab);
    this.syncTiledUI();
    this.syncViewUI();
  }

  private positionPopover(): void {
    if (!this.popoverEl) return;
    const vpRect = this.hub.ui.viewport.getBoundingClientRect();
    if (vpRect.width === 0 && vpRect.height === 0) return;
    const hasRulers = this.hub.ui.viewport.classList.contains("pryma-has-rulers");
    const topOffset = hasRulers ? 26 : 8;
    const isLeftHanded = this.hub.handedness === "left";
    const topEdge = vpRect.top + topOffset + 38;
    this.popoverEl.style.top = `${Math.round(topEdge)}px`;
    if (isLeftHanded) {
      this.popoverEl.style.left = "auto";
      this.popoverEl.style.right = `${Math.round(window.innerWidth - vpRect.right + topOffset)}px`;
    } else {
      this.popoverEl.style.left = `${Math.round(vpRect.left + topOffset)}px`;
      this.popoverEl.style.right = "auto";
    }
    // Allow popover to extend over the timeline dock to avoid clipping
    const maxH = Math.max(160, window.innerHeight - topEdge - 12);
    this.popoverEl.style.maxHeight = `${Math.round(maxH)}px`;
  }

  private setPopoverOpen(open: boolean): void {
    this.popoverOpen = open;
    this.popoverEl.style.display = open ? "flex" : "none";
    if (open) {
      this.positionPopover();
    }
    this.fabBtn.classList.toggle("is-active", open);
    this.syncFabIndicators();
  }

  private setPopoverTab(tab: DrawModeTab): void {
    this.popoverTab = tab;
    for (const [id, btn] of this.popoverTabBtns) {
      const active = id === tab;
      btn.classList.toggle("is-active", active);
      btn.setAttribute("aria-selected", String(active));
    }
    this.symmetryPageEl.style.display = tab === "symmetry" ? "flex" : "none";
    this.tiledPageEl.style.display = tab === "tiled" ? "flex" : "none";
    this.viewPageEl.style.display = tab === "view" ? "flex" : "none";
  }

  private syncViewUI(): void {
    if (!this.flipViewXSwitch) return;
    this.flipViewXSwitch.setChecked(this.flipViewX);
    this.flipViewYSwitch.setChecked(this.flipViewY);
    this.flipReferencesSwitch.setChecked(this.flipReferences);
    this.flipViewResetBtn.disabled = !this.flipViewX && !this.flipViewY;
  }

  private syncFabIndicators(): void {
    if (!this.fabBtn) return;
    const hasDoc = this.hub.doc.hasActiveDocument();
    const sym = hasDoc ? this.hub.doc.getSymmetryState() : null;
    const symActive = Boolean(sym && sym.enabled && sym.sources.length > 0);
    const tiledActive = hasDoc && this.tiledMode !== "off";
    const flipActive = hasDoc && (this.flipViewX || this.flipViewY);
    this.fabBtn.classList.toggle(
      "has-draw-mode",
      symActive || tiledActive || flipActive
    );
  }

  private loadTiledFromDocument(): void {
    if (!this.hub.doc.hasActiveDocument()) {
      this.tiledMode = "off";
      this.tiledGridSize = 3;
      this.tiledOpacity = 100;
      this.tiledShowBorder = true;
      this.syncTiledUI();
      this.syncFabIndicators();
      return;
    }
    const { rulers } = this.hub.doc.getState();
    this.tiledMode = normalizeTiledMode(rulers.tiledMode);
    this.tiledGridSize = normalizeTiledGridSize(rulers.tiledGridSize);
    this.tiledOpacity = normalizeTiledOpacity(rulers.tiledOpacity);
    this.tiledShowBorder = rulers.tiledShowBorder ?? true;
    this.syncTiledUI();
    this.emitTiled();
    this.syncFabIndicators();
  }

  private persistTiledToDocument(): void {
    if (!this.hub.doc.hasActiveDocument()) return;
    this.hub.doc.updateRulerSettings({
      tiledMode: this.tiledMode,
      tiledGridSize: this.tiledGridSize,
      tiledOpacity: this.tiledOpacity,
      tiledShowBorder: this.tiledShowBorder,
    });
  }

  private setTiledMode(mode: TiledMode): void {
    if (this.tiledMode === mode) return;
    this.tiledMode = mode;
    this.syncTiledUI();
    this.persistTiledToDocument();
    this.emitTiled();
  }

  private setTiledGridSize(size: TiledGridSize): void {
    if (this.tiledGridSize === size) return;
    this.tiledGridSize = size;
    this.syncTiledUI();
    this.persistTiledToDocument();
    this.emitTiled();
  }

  private setTiledOpacity(next: number): void {
    const normalized = normalizeTiledOpacity(next);
    this.tiledOpacity = normalized;
    this.tiledOpacityInput.value = String(normalized);
    this.persistTiledToDocument();
    this.emitTiled();
  }

  private setTiledShowBorder(next: boolean): void {
    if (this.tiledShowBorder === next) return;
    this.tiledShowBorder = next;
    this.syncTiledUI();
    this.persistTiledToDocument();
    this.emitTiled();
  }

  private syncTiledUI(): void {
    for (const [mode, btn] of this.tiledModeBtns) {
      btn.classList.toggle("is-active", mode === this.tiledMode);
    }
    for (const [size, btn] of this.tiledGridSizeBtns) {
      btn.classList.toggle("is-active", size === this.tiledGridSize);
    }
    if (this.tiledOpacityInput && document.activeElement !== this.tiledOpacityInput) {
      this.tiledOpacityInput.value = String(this.tiledOpacity);
    }
    this.tiledShowBorderSwitch.setChecked(this.tiledShowBorder);
    this.syncFabIndicators();
  }

  private emitTiled(): void {
    this.hub.events.emit("viewport:tiled-changed", {
      mode: this.tiledMode,
      gridSize: this.tiledGridSize,
      opacity: this.tiledOpacity,
      showBorder: this.tiledShowBorder,
    });
  }

  private bindEvents(): void {
    const onKeyDown = (e: KeyboardEvent) => {
      if (!this.hub.doc.hasActiveDocument()) return;

      if (this.editMode) {
        if ((e.ctrlKey || e.metaKey) && !e.altKey && e.code === "KeyZ") {
          e.preventDefault();
          e.stopImmediatePropagation();
          this.lastUndoRedoAt = performance.now();
          if (e.shiftKey) {
            this.redoLocal();
          } else {
            this.undoLocal();
          }
          return;
        }
        if (e.key === "Escape") {
          e.preventDefault();
          e.stopPropagation();
          this.setEditMode(false);
          return;
        }
      } else if (e.key === "Escape" && this.popoverOpen) {
        this.setPopoverOpen(false);
        return;
      }

      if (isInputFocused(e.target)) return;

      if (this.hub.hotkeys.matches(e, "tool.symmetry")) {
        e.preventDefault();
        const state = this.hub.doc.getSymmetryState();
        if (state.sources.length === 0) {
          this.addSource();
          this.setEditMode(true);
        } else {
          this.toggleEditMode();
        }
      }
    };

    const isViewportCanvasTarget = (target: EventTarget | null): boolean =>
      target instanceof HTMLCanvasElement &&
      target.parentElement === this.hub.ui.viewport &&
      !target.classList.contains("pryma-ruler");

    const onWindowPointerDown = (e: PointerEvent) => {
      if (!this.popoverOpen) return;
      const target = e.target;
      // Keep the Draw Mode popover open while dragging symmetry axes on canvas
      if (this.editMode && isViewportCanvasTarget(target)) {
        return;
      }
      if (
        target instanceof Node &&
        !this.popoverEl.contains(target) &&
        !this.fabBtn.contains(target)
      ) {
        this.setPopoverOpen(false);
      }
    };

    window.addEventListener("keydown", onKeyDown, true);
    window.addEventListener("pointerdown", onWindowPointerDown, true);
    const onPopoverReposition = () => {
      if (this.popoverOpen) {
        this.positionPopover();
      }
    };
    window.addEventListener("resize", onPopoverReposition);
    const vpResizeObserver = new ResizeObserver(onPopoverReposition);
    vpResizeObserver.observe(this.hub.ui.viewport);
    const vpClassObserver = new MutationObserver(onPopoverReposition);
    vpClassObserver.observe(this.hub.ui.viewport, {
      attributes: true,
      attributeFilter: ["class"],
    });

    if (typeof window !== "undefined" && "__TAURI_INTERNALS__" in window) {
      let unlisten: (() => void) | null = null;
      void listen<string>("menu-action", (event) => {
        if (!this.editMode) return;
        if (performance.now() - this.lastUndoRedoAt < 80) return;
        if (event.payload === "edit-undo") {
          this.lastUndoRedoAt = performance.now();
          this.undoLocal();
        } else if (event.payload === "edit-redo") {
          this.lastUndoRedoAt = performance.now();
          this.redoLocal();
        }
      }).then((fn) => {
        unlisten = fn;
      });
      this.unsubscribers.push(() => {
        if (unlisten) unlisten();
      });
    }

    this.unsubscribers.push(
      () => window.removeEventListener("keydown", onKeyDown, true),
      () => window.removeEventListener("pointerdown", onWindowPointerDown, true),
      () => {
        window.removeEventListener("resize", onPopoverReposition);
        vpResizeObserver.disconnect();
        vpClassObserver.disconnect();
      },
      this.hub.events.on("settings:handedness-changed", onPopoverReposition),
      this.hub.events.on("tool:changed", ({ toolId }) => {
        this.activeTool = toolId;
      }),
      this.hub.events.on("symmetry:changed", ({ state }) => {
        if (!state.enabled && this.editMode) {
          this.setEditMode(false);
        }
        this.render();
      }),
      this.hub.events.on(
        "viewport:tiled-changed",
        ({ mode, gridSize, opacity, showBorder }) => {
          if (
            this.tiledMode === mode &&
            this.tiledGridSize === gridSize &&
            this.tiledOpacity === opacity &&
            this.tiledShowBorder === showBorder
          ) {
            return;
          }
          this.tiledMode = mode;
          this.tiledGridSize = normalizeTiledGridSize(gridSize);
          this.tiledOpacity = normalizeTiledOpacity(opacity);
          this.tiledShowBorder = showBorder;
          this.syncTiledUI();
          this.syncFabIndicators();
        }
      ),
      this.hub.events.on("document:created", () => {
        this.lastActiveTabId = this.hub.doc.getActiveTabId();
        this.draggingSourceId = null;
        this.dragStart = null;
        if (this.editMode) this.setEditMode(false);
        this.setPopoverOpen(false);
        this.loadTiledFromDocument();
        this.render();
      }),
      this.hub.events.on("tabs:changed", ({ activeTabId }) => {
        // Ignore metadata-only tab updates (e.g. dirty flag toggled on first edit)
        if (activeTabId === this.lastActiveTabId) return;
        this.lastActiveTabId = activeTabId;
        this.draggingSourceId = null;
        this.dragStart = null;
        if (this.editMode) this.setEditMode(false);
        this.setPopoverOpen(false);
        this.loadTiledFromDocument();
        this.render();
      }),
      this.hub.events.on("selection:changed", () => this.syncSnapButtons()),
      this.hub.events.on("layer:selected", () => this.syncSnapButtons()),
      this.hub.events.on("layers:selection-changed", () => this.syncSnapButtons()),
      this.hub.events.on("settings:color-scheme-changed", () => this.render()),
      this.hub.events.on("viewport:transform", (t) => {
        this.viewportTransform = t;
      }),
      this.hub.events.on(
        "viewport:flip-view-changed",
        ({ flipX, flipY, flipReferences }) => {
          this.flipViewX = flipX;
          this.flipViewY = flipY;
          this.flipReferences = flipReferences;
          this.syncViewUI();
          this.syncFabIndicators();
        }
      ),
      this.hub.events.on("viewport:pointerdown", (e) => this.onPointerDown(e)),
      this.hub.events.on("viewport:pointermove", (e) => this.onPointerMove(e)),
      this.hub.events.on("viewport:pointerup", () => this.onPointerUp())
    );
  }

  private toggleEditMode(): void {
    this.setEditMode(!this.editMode);
  }

  private setEditMode(active: boolean): void {
    if (this.editMode === active) return;
    this.editMode = active;
    this.hub.symmetryEditActive = active;
    if (active) {
      // Lock global Undo/Redo so moving symmetry nodes stays strictly in local history
      this.hub.isGlobalHistoryLocked = true;
      this.localHistory = this.hub.doc.hasActiveDocument()
        ? [this.cloneSymmetryState(this.hub.doc.getSymmetryState())]
        : [];
      this.localHistoryIndex = this.localHistory.length - 1;
    } else {
      this.draggingSourceId = null;
      this.dragStart = null;
      this.hub.isGlobalHistoryLocked = false;
      this.localHistory = [];
      this.localHistoryIndex = -1;
    }
    this.hub.events.emit("symmetry:edit-mode", { active });
    if (this.listEl) {
      this.render();
    }
  }

  private cloneSymmetryState(state: SymmetryState): SymmetryState {
    return {
      enabled: state.enabled,
      activeSourceId: state.activeSourceId,
      sources: state.sources.map((s) => ({ ...s })),
    };
  }

  private symmetryStatesEqual(a: SymmetryState, b: SymmetryState): boolean {
    if (
      a.enabled !== b.enabled ||
      a.activeSourceId !== b.activeSourceId ||
      a.sources.length !== b.sources.length
    ) {
      return false;
    }
    for (let i = 0; i < a.sources.length; i++) {
      const sa = a.sources[i];
      const sb = b.sources[i];
      if (
        sa.id !== sb.id ||
        sa.name !== sb.name ||
        sa.cx !== sb.cx ||
        sa.cy !== sb.cy ||
        sa.preset !== sb.preset ||
        sa.clipMode !== sb.clipMode ||
        sa.color !== sb.color ||
        sa.locked !== sb.locked
      ) {
        return false;
      }
    }
    return true;
  }

  private pushLocalSnapshot(): void {
    if (!this.editMode || !this.hub.doc.hasActiveDocument()) return;
    const snap = this.cloneSymmetryState(this.hub.doc.getSymmetryState());
    const current = this.localHistory[this.localHistoryIndex];
    if (current && this.symmetryStatesEqual(current, snap)) return;
    this.localHistory.length = this.localHistoryIndex + 1;
    this.localHistory.push(snap);
    this.localHistoryIndex = this.localHistory.length - 1;
  }

  private undoLocal(): void {
    if (!this.editMode || this.localHistoryIndex <= 0) return;
    this.localHistoryIndex -= 1;
    const snap = this.cloneSymmetryState(this.localHistory[this.localHistoryIndex]);
    this.hub.doc.setSymmetryState(snap);
  }

  private redoLocal(): void {
    if (!this.editMode || this.localHistoryIndex >= this.localHistory.length - 1) {
      return;
    }
    this.localHistoryIndex += 1;
    const snap = this.cloneSymmetryState(this.localHistory[this.localHistoryIndex]);
    this.hub.doc.setSymmetryState(snap);
  }

  private setEnabled(enabled: boolean): void {
    if (!this.hub.doc.hasActiveDocument()) return;
    const sym = this.hub.doc.getSymmetryState();
    if (enabled && sym.sources.length === 0) {
      this.addSource();
      return;
    }
    this.hub.doc.setSymmetryState({
      ...sym,
      enabled,
      activeSourceId: sym.activeSourceId ?? sym.sources[0]?.id ?? null,
    });
  }

  private addSource(): void {
    if (!this.hub.doc.hasActiveDocument()) return;
    const doc = this.hub.doc.getState();
    const sym = doc.symmetry;
    const cx = Math.round(doc.width / 2);
    const cy = Math.round(doc.height / 2);
    const palette = getUiColors();
    const color =
      palette[sym.sources.length % palette.length] ?? DEFAULT_SYMMETRY_COLOR;
    const newSource: SymmetrySource = {
      id: crypto.randomUUID(),
      name: `Symmetry ${sym.sources.length + 1}`,
      cx,
      cy,
      preset: "vertical",
      clipMode: "cross",
      color,
      locked: false,
    };
    const next: SymmetryState = {
      enabled: true,
      activeSourceId: newSource.id,
      sources: [...sym.sources, newSource],
    };
    this.hub.doc.setSymmetryState(next);
  }

  private selectSource(sourceId: string): void {
    const sym = this.hub.doc.getSymmetryState();
    if (sym.activeSourceId === sourceId && sym.enabled) return;
    this.hub.doc.setSymmetryState({
      ...sym,
      enabled: true,
      activeSourceId: sourceId,
    });
  }

  private removeSource(sourceId: string): void {
    const sym = this.hub.doc.getSymmetryState();
    const remaining = sym.sources.filter((s) => s.id !== sourceId);
    const activeSourceId =
      sym.activeSourceId === sourceId
        ? remaining[0]?.id ?? null
        : sym.activeSourceId;
    this.hub.doc.setSymmetryState({
      enabled: sym.enabled && activeSourceId !== null,
      activeSourceId,
      sources: remaining,
    });
    if (remaining.length === 0) {
      this.setEditMode(false);
    }
  }

  private cycleSourceColor(sourceId: string): void {
    const sym = this.hub.doc.getSymmetryState();
    const palette = getUiColors();
    if (palette.length === 0) return;
    const nextSources = sym.sources.map((s) => {
      if (s.id !== sourceId) return s;
      const curIdx = palette.findIndex(
        (c) => resolveUiColor(c) === resolveUiColor(s.color)
      );
      const nextColor = palette[(curIdx + 1) % palette.length];
      return { ...s, color: nextColor };
    });
    this.hub.doc.setSymmetryState({ ...sym, sources: nextSources });
  }

  private toggleSourceLock(sourceId: string): void {
    const sym = this.hub.doc.getSymmetryState();
    const nextSources = sym.sources.map((s) =>
      s.id === sourceId ? { ...s, locked: !s.locked } : s
    );
    this.hub.doc.setSymmetryState({ ...sym, sources: nextSources });
  }

  private renameSource(sourceId: string, nextName: string): void {
    const trimmed = nextName.trim();
    if (!trimmed) return;
    const sym = this.hub.doc.getSymmetryState();
    const nextSources = sym.sources.map((s) =>
      s.id === sourceId ? { ...s, name: trimmed } : s
    );
    this.hub.doc.setSymmetryState({ ...sym, sources: nextSources });
  }

  private updateActiveSource(patch: Partial<SymmetrySource>): void {
    const sym = this.hub.doc.getSymmetryState();
    if (!sym.activeSourceId) return;
    const nextSources = sym.sources.map((s) =>
      s.id === sym.activeSourceId
        ? {
            ...s,
            ...patch,
            cx: patch.cx !== undefined ? Math.round(patch.cx) : s.cx,
            cy: patch.cy !== undefined ? Math.round(patch.cy) : s.cy,
          }
        : s
    );
    this.hub.doc.setSymmetryState({ ...sym, sources: nextSources });
    this.pushLocalSnapshot();
  }

  private applyCoordsFromInputs(): void {
    const sym = this.hub.doc.getSymmetryState();
    const active = sym.sources.find((s) => s.id === sym.activeSourceId);
    if (!active || active.locked) return;
    const cx = Math.round(Number(this.xInput.value));
    const cy = Math.round(Number(this.yInput.value));
    if (!Number.isFinite(cx) || !Number.isFinite(cy)) return;
    this.updateActiveSource({ cx, cy });
  }

  private snapToCanvasCenter(): void {
    if (!this.hub.doc.hasActiveDocument()) return;
    const doc = this.hub.doc.getState();
    const active = doc.symmetry.sources.find(
      (s) => s.id === doc.symmetry.activeSourceId
    );
    if (!active || active.locked) return;
    this.updateActiveSource({
      cx: Math.round(doc.width / 2),
      cy: Math.round(doc.height / 2),
    });
  }

  private snapToSelectionCenter(): void {
    if (!this.hub.doc.hasActiveDocument()) return;
    const doc = this.hub.doc.getState();
    const active = doc.symmetry.sources.find(
      (s) => s.id === doc.symmetry.activeSourceId
    );
    if (!active || active.locked) return;

    let bounds: { x: number; y: number; w: number; h: number } | null = null;
    if (doc.hasSelection && doc.selectionBounds) {
      bounds = doc.selectionBounds;
    } else if (doc.activeNodeId) {
      const node = this.hub.doc.findNode(doc.activeNodeId);
      if (node) {
        bounds = computeNodeAutoContentBounds(doc, node);
      }
    }
    if (!bounds) return;

    this.updateActiveSource({
      cx: Math.round(bounds.x + bounds.w / 2),
      cy: Math.round(bounds.y + bounds.h / 2),
    });
  }

  private onPointerDown(e: ViewportPointerPayload): void {
    if (
      !this.editMode ||
      e.button !== 0 ||
      this.activeTool === "zoom" ||
      !this.hub.doc.hasActiveDocument()
    ) {
      return;
    }
    const sym = this.hub.doc.getSymmetryState();
    const hit = this.findSourceAtClient(e.clientX, e.clientY, sym.sources);
    const target =
      hit ?? sym.sources.find((s) => s.id === sym.activeSourceId) ?? null;
    if (!target) return;

    if (hit && hit.id !== sym.activeSourceId) {
      this.selectSource(hit.id);
    }
    if (!target.locked) {
      this.draggingSourceId = target.id;
      this.dragStart = {
        clientX: e.clientX,
        clientY: e.clientY,
        cx: target.cx,
        cy: target.cy,
      };
    }
  }

  private onPointerMove(e: ViewportPointerPayload): void {
    if (
      !this.editMode ||
      !this.draggingSourceId ||
      !this.dragStart ||
      !this.hub.doc.hasActiveDocument()
    ) {
      return;
    }
    const doc = this.hub.doc.getState();
    const sym = doc.symmetry;
    const source = sym.sources.find((s) => s.id === this.draggingSourceId);
    if (!source || source.locked) {
      this.draggingSourceId = null;
      this.dragStart = null;
      return;
    }

    const zoom = Math.max(1e-4, this.viewportTransform.zoom);
    let cx =
      this.dragStart.cx + Math.round((e.clientX - this.dragStart.clientX) / zoom);
    let cy =
      this.dragStart.cy + Math.round((e.clientY - this.dragStart.clientY) / zoom);

    if (e.shiftKey) {
      const snapTol = Math.max(2, Math.round(10 / Math.max(1, zoom)));
      const targets: Array<{ x: number; y: number }> = [
        { x: Math.round(doc.width / 2), y: Math.round(doc.height / 2) },
      ];
      if (doc.hasSelection && doc.selectionBounds) {
        targets.push({
          x: Math.round(doc.selectionBounds.x + doc.selectionBounds.w / 2),
          y: Math.round(doc.selectionBounds.y + doc.selectionBounds.h / 2),
        });
      }
      for (const t of targets) {
        if (Math.abs(cx - t.x) <= snapTol) cx = t.x;
        if (Math.abs(cy - t.y) <= snapTol) cy = t.y;
      }
    }

    if (cx === source.cx && cy === source.cy) return;
    const nextSources = sym.sources.map((s) =>
      s.id === source.id ? { ...s, cx, cy } : s
    );
    this.hub.doc.setSymmetryState({ ...sym, sources: nextSources });
  }

  private onPointerUp(): void {
    if (this.draggingSourceId) {
      this.draggingSourceId = null;
      this.dragStart = null;
      this.pushLocalSnapshot();
    }
  }

  private findSourceAtClient(
    clientX: number,
    clientY: number,
    sources: SymmetrySource[]
  ): SymmetrySource | null {
    const canvas = this.hub.ui.viewport.querySelector("canvas");
    if (!canvas) return null;
    const rect = canvas.getBoundingClientRect();
    const { panX, panY, zoom } = this.viewportTransform;
    const hitRadius = 14;
    let best: SymmetrySource | null = null;
    let bestDist = hitRadius;

    for (const s of sources) {
      const sx = rect.left + Math.round(panX) + s.cx * zoom;
      const sy = rect.top + Math.round(panY) + s.cy * zoom;
      const d = Math.hypot(clientX - sx, clientY - sy);
      if (d <= bestDist) {
        bestDist = d;
        best = s;
      }
    }
    return best;
  }

  private syncSnapButtons(): void {
    const hasDoc = this.hub.doc.hasActiveDocument();
    const state = hasDoc ? this.hub.doc.getState() : null;
    const hasTarget = Boolean(
      state && (state.hasSelection || state.activeNodeId !== null)
    );
    const active = state
      ? state.symmetry.sources.find(
          (s) => s.id === state.symmetry.activeSourceId
        )
      : null;
    const disabled = !active || active.locked;
    this.snapCanvasBtn.disabled = disabled;
    this.snapSelectionBtn.disabled = disabled || !hasTarget;
  }

  private render(): void {
    const hasDoc = this.hub.doc.hasActiveDocument();
    const sym: SymmetryState = hasDoc
      ? this.hub.doc.getSymmetryState()
      : { enabled: false, activeSourceId: null, sources: [] };

    this.showSymmetrySwitch.setDisabled(!hasDoc);
    this.showSymmetrySwitch.setChecked(sym.enabled && sym.sources.length > 0);
    this.addBtn.disabled = !hasDoc;

    this.listEl.innerHTML = "";
    if (sym.sources.length === 0) {
      const empty = document.createElement("div");
      empty.className = "pryma-symmetry-empty";
      empty.textContent =
        "No symmetry axes yet. Toggle Show Symmetry, click + Add Axis, or press S.";
      this.listEl.appendChild(empty);
    } else {
      for (const s of sym.sources) {
        const isEditing = this.editMode && s.id === sym.activeSourceId;
        const row = document.createElement("div");
        row.className = "pryma-symmetry-row";
        if (s.id === sym.activeSourceId) row.classList.add("is-active");
        if (isEditing) row.classList.add("is-editing");
        if (!sym.enabled) row.classList.add("is-hidden");
        row.addEventListener("click", () => this.selectSource(s.id));

        const dot = document.createElement("button");
        dot.type = "button";
        dot.className = "pryma-symmetry-color-dot";
        dot.style.backgroundColor = resolveUiColor(s.color);
        dot.title = "Cycle axis color";
        dot.addEventListener("click", (e) => {
          e.stopPropagation();
          this.cycleSourceColor(s.id);
        });

        const nameEl = document.createElement("span");
        nameEl.className = "pryma-symmetry-row-name";
        nameEl.textContent = s.name;
        nameEl.title = "Double-click to rename";
        nameEl.addEventListener("dblclick", (e) => {
          e.stopPropagation();
          const input = document.createElement("input");
          input.type = "text";
          input.className = "pryma-symmetry-rename-input";
          input.value = s.name;
          const finish = (commit: boolean) => {
            if (commit) this.renameSource(s.id, input.value);
            else this.render();
          };
          input.addEventListener("keydown", (ke) => {
            if (ke.key === "Enter") finish(true);
            else if (ke.key === "Escape") finish(false);
          });
          input.addEventListener("blur", () => finish(true));
          nameEl.replaceWith(input);
          input.focus();
          input.select();
        });

        const editBtn = document.createElement("button");
        editBtn.type = "button";
        editBtn.className = "pryma-icon-btn pryma-symmetry-row-btn";
        editBtn.classList.toggle("is-active", isEditing);
        editBtn.title = isEditing
          ? "Done editing symmetry axis (Esc / S)"
          : "Edit symmetry axis on canvas (S)";
        setIcon(editBtn, "edit");
        editBtn.addEventListener("click", (e) => {
          e.stopPropagation();
          if (this.editMode && sym.activeSourceId === s.id) {
            this.setEditMode(false);
          } else {
            this.selectSource(s.id);
            this.setEditMode(true);
          }
        });

        const lockBtn = document.createElement("button");
        lockBtn.type = "button";
        lockBtn.className = "pryma-icon-btn pryma-symmetry-row-btn";
        lockBtn.classList.toggle("is-active", s.locked);
        lockBtn.classList.toggle("is-unlocked", !s.locked);
        setIcon(lockBtn, "lock");
        lockBtn.title = s.locked ? "Unlock axis" : "Lock axis";
        lockBtn.addEventListener("click", (e) => {
          e.stopPropagation();
          this.toggleSourceLock(s.id);
        });

        const delBtn = document.createElement("button");
        delBtn.type = "button";
        delBtn.className = "pryma-icon-btn pryma-symmetry-row-btn is-danger";
        setIcon(delBtn, "trash");
        delBtn.title = "Delete symmetry axis";
        delBtn.addEventListener("click", (e) => {
          e.stopPropagation();
          this.removeSource(s.id);
        });

        row.append(dot, nameEl, editBtn, lockBtn, delBtn);
        this.listEl.appendChild(row);
      }
    }

    const active = sym.sources.find((s) => s.id === sym.activeSourceId) ?? null;
    this.controlsEl.style.display = active ? "flex" : "none";
    if (active) {
      this.xInput.value = String(active.cx);
      this.yInput.value = String(active.cy);
      this.xInput.disabled = active.locked;
      this.yInput.disabled = active.locked;

      for (const [preset, btn] of this.presetButtons) {
        btn.classList.toggle("is-active", preset === active.preset);
      }
      this.clipToggle.setValue(active.clipMode);
    }
    this.syncSnapButtons();
    this.syncFabIndicators();
  }
}
