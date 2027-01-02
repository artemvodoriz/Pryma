import { listen } from "@tauri-apps/api/event";
import {
  areGoldenSettingsEqual,
  attachLabelScrub,
  createDefaultGoldenGuideSettings,
  createToggleSwitch,
  CURSOR_EW_RESIZE,
  CURSOR_MOVE,
  CURSOR_NS_RESIZE,
  CURSOR_POINTER,
  resolveCursorForHandedness,
  findGuideAtViewportPoint,
  getDiagonalGridStepUnit,
  GOLDEN_GUIDE_MAX_DEPTH,
  GOLDEN_GUIDE_MIN_DEPTH,
  GRID_GUIDELINE_MAX_STEP,
  getGuideColors,
  GUIDE_FLAG_FONT,
  isAngledGuide,
  isInputFocused,
  isStrictGoldenAspect,
  normalizeGoldenGuideSettings,
  normalizeGridGuidelineDiag,
  normalizeGridGuidelineMode,
  normalizeGridGuidelineSteps,
  resolveGoldenGuideRect,
  resolveGoldenOrientation,
  resolveUiColor,
  rotateGoldenGuide90,
  setIcon,
  type GoldenGuideMode,
  type GoldenGuideSettings,
  type GridGuidelineMode,
  type GridGuidelineSteps,
  type GuideLine,
  type GuideLineStyle,
  type PixelGridMode,
  type PrymaHub,
  type PrymaModule,
  type RulerUnit,
  type ToggleSwitchHandle,
  type ToolId,
  type ViewportTransform,
} from "../../core";

type ViewportPopoverTab = "rulers" | "golden";

const RULER_SIZE = 18;
const SNAP_PRESETS = [2, 5, 10, 16, 32];
const TICK_STEPS = [1, 2, 5, 10, 20, 50, 100, 200, 500, 1000];
const PERCENT_TICK_STEPS = [1, 2, 5, 10, 20, 25, 50, 100];

interface AngleVisualOption {
  id: string;
  label: string;
  axis: "x" | "y";
  angleDeg?: number;
  dx: number;
  dy: number;
}

const ANGLE_VISUAL_OPTIONS: AngleVisualOption[] = [
  { id: "horiz", label: "Horizontal (0°)", axis: "y", dx: 1, dy: 0 },
  { id: "vert", label: "Vertical (90°)", axis: "x", dx: 0, dy: 1 },
  { id: "1:1-up", label: "1:1 Up (-45°)", axis: "y", angleDeg: -45, dx: 1, dy: -1 },
  { id: "1:1-down", label: "1:1 Down (45°)", axis: "y", angleDeg: 45, dx: 1, dy: 1 },
  {
    id: "2:1-up",
    label: "2:1 Up (-26.6°)",
    axis: "y",
    angleDeg: -(Math.atan(1 / 2) * 180) / Math.PI,
    dx: 2,
    dy: -1,
  },
  {
    id: "2:1-down",
    label: "2:1 Down (26.6°)",
    axis: "y",
    angleDeg: (Math.atan(1 / 2) * 180) / Math.PI,
    dx: 2,
    dy: 1,
  },
  {
    id: "3:1-up",
    label: "3:1 Up (-18.4°)",
    axis: "y",
    angleDeg: -(Math.atan(1 / 3) * 180) / Math.PI,
    dx: 3,
    dy: -1,
  },
  {
    id: "3:1-down",
    label: "3:1 Down (18.4°)",
    axis: "y",
    angleDeg: (Math.atan(1 / 3) * 180) / Math.PI,
    dx: 3,
    dy: 1,
  },
  {
    id: "1:2-up",
    label: "1:2 Up (-63.4°)",
    axis: "x",
    angleDeg: -(Math.atan(2 / 1) * 180) / Math.PI,
    dx: 1,
    dy: -2,
  },
  {
    id: "1:2-down",
    label: "1:2 Down (63.4°)",
    axis: "x",
    angleDeg: (Math.atan(2 / 1) * 180) / Math.PI,
    dx: 1,
    dy: 2,
  },
  {
    id: "1:3-up",
    label: "1:3 Up (-71.6°)",
    axis: "x",
    angleDeg: -(Math.atan(3 / 1) * 180) / Math.PI,
    dx: 1,
    dy: -3,
  },
  {
    id: "1:3-down",
    label: "1:3 Down (71.6°)",
    axis: "x",
    angleDeg: (Math.atan(3 / 1) * 180) / Math.PI,
    dx: 1,
    dy: 3,
  },
];

interface DragGuideState {
  guide: GuideLine;
  isNew: boolean;
  overRuler: boolean;
  cursorX: number;
  cursorY: number;
  startClientX: number;
  startClientY: number;
  startDocX: number;
  startDocY: number;
  origPos: number;
  origAnchorY: number;
  moved: boolean;
}

/**
 * Rulers & Guides module: pixel-only horizontal and vertical Photoshop-style rulers,
 * cursor position indicators, pull-out guidelines, configurable Shift snap step,
 * floating corner settings button, and Ctrl/Cmd+R visibility toggle.
 */
export class RulersModule implements PrymaModule {
  readonly id = "mod-rulers";

  private hub!: PrymaHub;
  private topCanvas!: HTMLCanvasElement;
  private topCtx!: CanvasRenderingContext2D;
  private leftCanvas!: HTMLCanvasElement;
  private leftCtx!: CanvasRenderingContext2D;
  private cornerEl!: HTMLElement;

  private settingsBtn!: HTMLButtonElement;
  private popoverEl!: HTMLElement;
  private showRulersSwitch!: ToggleSwitchHandle;
  private showGuidesSwitch!: ToggleSwitchHandle;
  private snapInput!: HTMLInputElement;
  private readonly snapPresetBtns = new Map<number, HTMLButtonElement>();
  private readonly gridModeBtns = new Map<PixelGridMode, HTMLButtonElement>();
  private gridMode: PixelGridMode = "off";
  private guideColorSwatches: HTMLButtonElement[] = [];
  private readonly guideStyleBtns = new Map<GuideLineStyle, HTMLButtonElement>();
  private guideOpacityInput!: HTMLInputElement;
  private clearGuidesBtn!: HTMLButtonElement;
  private gridGuideSwitch!: ToggleSwitchHandle;
  private gridGuideVisible = true;
  private readonly gridGuideModeBtns = new Map<GridGuidelineMode, HTMLButtonElement>();
  private gridGuideMode: GridGuidelineMode = "ortho";
  private gridGuideOrthoEl!: HTMLElement;
  private gridGuideDiagEl!: HTMLElement;
  private gridGuideDiagInput!: HTMLInputElement;
  private gridGuideDiagReadout!: HTMLElement;
  private readonly gridGuideVInputs: HTMLInputElement[] = [];
  private readonly gridGuideHInputs: HTMLInputElement[] = [];
  private gridGuideV: GridGuidelineSteps = [null, null, null, null];
  private gridGuideH: GridGuidelineSteps = [null, null, null, null];
  private gridGuideDiag: number | null = null;
  private popoverTab: ViewportPopoverTab = "rulers";
  private readonly popoverTabBtns = new Map<ViewportPopoverTab, HTMLButtonElement>();
  private rulersPageEl!: HTMLElement;
  private goldenPageEl!: HTMLElement;
  private golden: GoldenGuideSettings = createDefaultGoldenGuideSettings();
  private goldenEditMode = false;
  private goldenOwnsHistoryLock = false;
  private goldenHistory: GoldenGuideSettings[] = [];
  private goldenHistoryIndex = -1;
  private lastGoldenUndoRedoAt = 0;
  private goldenEnabledSwitch!: ToggleSwitchHandle;
  private goldenEditSwitch!: ToggleSwitchHandle;
  private goldenBoxesSwitch!: ToggleSwitchHandle;
  private goldenFocusSwitch!: ToggleSwitchHandle;
  private goldenFlipHBtn!: HTMLButtonElement;
  private goldenFlipVBtn!: HTMLButtonElement;
  private goldenRotateBtn!: HTMLButtonElement;
  private goldenFitBtn!: HTMLButtonElement;
  private goldenDepthRow!: HTMLElement;
  private goldenDepthInput!: HTMLInputElement;
  private goldenOpacityInput!: HTMLInputElement;
  private goldenSpiralBlock!: HTMLElement;
  private goldenRatioBadge!: HTMLElement;
  private readonly goldenModeBtns = new Map<GoldenGuideMode, HTMLButtonElement>();
  private popoverOpen = false;
  private lastActiveTabId: string | null = null;

  private visible = true;
  private guidesVisible = true;
  private unit: RulerUnit = "px";
  private snapStep = 5;
  private guideColor = "#38bdf8";
  private guideStyle: GuideLineStyle = "solid";
  private guideOpacity = 85;
  private activeTool: ToolId = "pencil";
  private previousToolBeforePopover: ToolId | null = null;
  private isSwitchingToolForPopover = false;
  private transform: ViewportTransform = {
    panX: 0,
    panY: 0,
    zoom: 1,
    viewWidth: 0,
    viewHeight: 0,
  };
  private cursor: { x: number; y: number; inViewport: boolean } = {
    x: -1,
    y: -1,
    inViewport: false,
  };

  private guides: GuideLine[] = [];
  private dragGuide: DragGuideState | null = null;
  private isSpaceDown = false;
  private guideContextMenu: HTMLElement | null = null;
  private guideMenuOutsideHandler: ((e: PointerEvent) => void) | null = null;
  private rafId = 0;
  private readonly unsubscribers: Array<() => void> = [];

  init(hub: PrymaHub): void {
    this.hub = hub;
    this.lastActiveTabId = this.hub.doc.getActiveTabId();
    this.mountRulers();
    this.mountFloatingWidget();
    this.bindEvents();
    this.loadFromDocument();
  }

  dispose(): void {
    this.releaseGoldenHistoryLock();
    this.closeGuideContextMenu();
    if (this.rafId !== 0) {
      cancelAnimationFrame(this.rafId);
      this.rafId = 0;
    }
    for (const unsub of this.unsubscribers) {
      unsub();
    }
    this.unsubscribers.length = 0;
    this.topCanvas.remove();
    this.leftCanvas.remove();
    this.cornerEl.remove();
    this.settingsBtn.remove();
    this.popoverEl.remove();
  }

  private mountRulers(): void {
    this.cornerEl = document.createElement("div");
    this.cornerEl.className = "pryma-ruler-corner";
    this.cornerEl.textContent = "px";
    this.cornerEl.title = "Rulers unit: Pixels (px)";

    this.topCanvas = document.createElement("canvas");
    this.topCanvas.className = "pryma-ruler pryma-ruler-top";
    this.topCanvas.title =
      "Drag down to create horizontal guide (Hold Shift to snap)";
    const topCtx = this.topCanvas.getContext("2d");
    if (!topCtx) throw new Error("Failed to acquire 2D context for top ruler");
    this.topCtx = topCtx;

    this.leftCanvas = document.createElement("canvas");
    this.leftCanvas.className = "pryma-ruler pryma-ruler-left";
    this.leftCanvas.title =
      "Drag right to create vertical guide (Hold Shift to snap)";
    const leftCtx = this.leftCanvas.getContext("2d");
    if (!leftCtx) throw new Error("Failed to acquire 2D context for left ruler");
    this.leftCtx = leftCtx;

    this.hub.ui.viewport.append(this.cornerEl, this.topCanvas, this.leftCanvas);
  }

  private mountFloatingWidget(): void {
    this.settingsBtn = document.createElement("button");
    this.settingsBtn.type = "button";
    this.settingsBtn.className = "pryma-ruler-fab";
    setIcon(this.settingsBtn, "ruler", { size: 18, strokeWidth: 1.75 });
    this.settingsBtn.title = "Rulers & Guides";
    this.settingsBtn.setAttribute("aria-label", "Rulers & Guides");
    this.settingsBtn.addEventListener("pointerdown", (e) => e.stopPropagation());
    this.settingsBtn.addEventListener("click", (e) => {
      e.stopPropagation();
      this.setPopoverOpen(!this.popoverOpen);
    });

    this.popoverEl = document.createElement("div");
    this.popoverEl.className = "pryma-ruler-popover";
    this.popoverEl.style.display = "none";
    this.popoverEl.addEventListener("pointerdown", (e) => e.stopPropagation());

    const title = document.createElement("div");
    title.className = "pryma-ruler-popover-title";
    title.textContent = "Rulers & Guides";

    const tabsRow = document.createElement("div");
    tabsRow.className = "pryma-viewport-popover-tabs is-cols-2";
    tabsRow.setAttribute("role", "tablist");
    const popoverTabs: Array<{ id: ViewportPopoverTab; label: string }> = [
      { id: "rulers", label: "Rulers & Guides" },
      { id: "golden", label: "Golden" },
    ];
    for (const def of popoverTabs) {
      const btn = document.createElement("button");
      btn.type = "button";
      btn.className = "pryma-viewport-popover-tab";
      btn.textContent = def.label;
      btn.setAttribute("role", "tab");
      btn.addEventListener("click", () => this.setPopoverTab(def.id));
      this.popoverTabBtns.set(def.id, btn);
      tabsRow.appendChild(btn);
    }

    const createBlock = (heading: string, ...children: HTMLElement[]): HTMLElement => {
      const block = document.createElement("div");
      block.className = "pryma-modal-field is-stacked";
      const header = document.createElement("span");
      header.textContent = heading;
      block.append(header, ...children);
      return block;
    };

    // Rulers visibility block
    this.showRulersSwitch = createToggleSwitch({
      label: "Show Rulers (Ctrl/Cmd+R)",
      checked: this.visible,
      onChange: (checked) => this.setVisible(checked),
    });
    const rulersBlock = createBlock("Rulers", this.showRulersSwitch.row);

    // Pixel Grid block
    const gridRow = document.createElement("div");
    gridRow.className = "pryma-ruler-snap-row";
    const gridModes: Array<{ mode: PixelGridMode; label: string }> = [
      { mode: "auto", label: "Auto (≥800%)" },
      { mode: "on", label: "On" },
      { mode: "off", label: "Off" },
    ];
    for (const def of gridModes) {
      const btn = document.createElement("button");
      btn.type = "button";
      btn.className = "pryma-btn-compact";
      btn.textContent = def.label;
      btn.addEventListener("click", () => this.setGridMode(def.mode));
      this.gridModeBtns.set(def.mode, btn);
      gridRow.appendChild(btn);
    }
    this.syncGridButtons();
    const gridBlock = createBlock("Pixel Grid", gridRow);

    // Guides block (toggle + shift snap + color + style + opacity + clear)
    this.showGuidesSwitch = createToggleSwitch({
      label: "Show Guides (Ctrl/Cmd+H)",
      checked: this.guidesVisible,
      title: "Show / Hide Guides (Ctrl/Cmd+H)",
      onChange: (checked) => this.setGuidesVisible(checked),
    });

    const snapSubLabel = document.createElement("div");
    snapSubLabel.className = "pryma-ruler-popover-label";
    snapSubLabel.textContent = "Shift Snap Step (px)";

    const snapRow = document.createElement("div");
    snapRow.className = "pryma-ruler-snap-row";

    for (const step of SNAP_PRESETS) {
      const btn = document.createElement("button");
      btn.type = "button";
      btn.className = "pryma-btn-compact";
      btn.textContent = String(step);
      btn.title = `Snap every ${step}px when holding Shift`;
      btn.addEventListener("click", () => this.setSnapStep(step));
      this.snapPresetBtns.set(step, btn);
      snapRow.appendChild(btn);
    }

    this.snapInput = document.createElement("input");
    this.snapInput.type = "number";
    this.snapInput.min = "1";
    this.snapInput.max = "256";
    this.snapInput.value = String(this.snapStep);
    this.snapInput.className = "pryma-option-input";
    this.snapInput.title = "Custom Shift snap step (px)";
    this.snapInput.addEventListener("change", () => {
      const parsed = Number.parseInt(this.snapInput.value, 10);
      this.setSnapStep(Number.isNaN(parsed) ? 5 : parsed);
    });
    snapRow.appendChild(this.snapInput);
    attachLabelScrub(snapSubLabel, this.snapInput, { dispatchChangeLive: true });

    const colorSubLabel = document.createElement("div");
    colorSubLabel.className = "pryma-ruler-popover-label";
    colorSubLabel.textContent = "Color";

    const colorRow = document.createElement("div");
    colorRow.className = "pryma-ruler-color-grid";

    for (const hex of getGuideColors()) {
      const swatch = document.createElement("button");
      swatch.type = "button";
      swatch.className = "pryma-ruler-color-dot";
      swatch.dataset.color = hex;
      swatch.style.backgroundColor = hex;
      swatch.title = hex;
      swatch.addEventListener("click", () => this.setGuideColor(hex));
      this.guideColorSwatches.push(swatch);
      colorRow.appendChild(swatch);
    }

    const styleSubLabel = document.createElement("div");
    styleSubLabel.className = "pryma-ruler-popover-label";
    styleSubLabel.textContent = "Style";

    const styleRow = document.createElement("div");
    styleRow.className = "pryma-ruler-style-grid";
    const styles: Array<{ style: GuideLineStyle; label: string }> = [
      { style: "solid", label: "Line" },
      { style: "dotted", label: "Dotted" },
      { style: "dashed", label: "Dashed" },
    ];
    for (const def of styles) {
      const btn = document.createElement("button");
      btn.type = "button";
      btn.className = "pryma-btn-compact";
      btn.textContent = def.label;
      btn.addEventListener("click", () => this.setGuideStyle(def.style));
      this.guideStyleBtns.set(def.style, btn);
      styleRow.appendChild(btn);
    }

    const opacityRow = document.createElement("label");
    opacityRow.className = "pryma-option-group";

    const opLabel = document.createElement("span");
    opLabel.textContent = "Opacity (%):";

    this.guideOpacityInput = document.createElement("input");
    this.guideOpacityInput.type = "number";
    this.guideOpacityInput.min = "10";
    this.guideOpacityInput.max = "100";
    this.guideOpacityInput.value = String(this.guideOpacity);
    this.guideOpacityInput.className = "pryma-option-input";
    this.guideOpacityInput.title = "Guide opacity (10–100%)";
    attachLabelScrub(opLabel, this.guideOpacityInput, { dispatchChangeLive: true });

    this.guideOpacityInput.addEventListener("change", () => {
      const val = Number.parseInt(this.guideOpacityInput.value, 10);
      this.setGuideOpacity(Number.isNaN(val) ? 85 : val);
    });

    opacityRow.append(opLabel, this.guideOpacityInput);

    this.clearGuidesBtn = document.createElement("button");
    this.clearGuidesBtn.type = "button";
    this.clearGuidesBtn.className = "pryma-btn-compact pryma-ruler-clear-btn";
    this.clearGuidesBtn.textContent = "Clear All Guides";
    this.clearGuidesBtn.addEventListener("click", () => {
      this.guides = [];
      this.persistToDocument();
      this.syncClearButton();
      this.emitGuides();
      this.scheduleRender();
    });

    const guidesBlock = createBlock(
      "Guides",
      this.showGuidesSwitch.row,
      snapSubLabel,
      snapRow,
      colorSubLabel,
      colorRow,
      styleSubLabel,
      styleRow,
      opacityRow,
      this.clearGuidesBtn
    );

    this.gridGuideSwitch = createToggleSwitch({
      label: "Show Grid Guideline",
      checked: this.gridGuideVisible,
      title: "Show / Hide Grid Guideline without clearing settings",
      onChange: (checked) => this.setGridGuideVisible(checked),
    });

    const gridGuideModeRow = document.createElement("div");
    gridGuideModeRow.className = "pryma-ruler-grid-mode-row";
    const gridGuideModes: Array<{
      mode: GridGuidelineMode;
      label: string;
      title: string;
    }> = [
      { mode: "ortho", label: "0°/90°", title: "Orthogonal grid (0° / 90°)" },
      { mode: "1:1", label: "1:1", title: "Diagonal pixel grid (1:1 step)" },
      { mode: "2:1", label: "2:1", title: "Isometric pixel grid (2:1 step)" },
      {
        mode: "3:1",
        label: "3:1",
        title: "Low-angle isometric pixel grid (3:1 step)",
      },
    ];
    for (const def of gridGuideModes) {
      const btn = document.createElement("button");
      btn.type = "button";
      btn.className = "pryma-btn-compact";
      btn.textContent = def.label;
      btn.title = def.title;
      btn.addEventListener("click", () => this.setGridGuideMode(def.mode));
      this.gridGuideModeBtns.set(def.mode, btn);
      gridGuideModeRow.appendChild(btn);
    }

    const buildGridStepsRow = (
      labelText: string,
      axisLabel: string,
      inputs: HTMLInputElement[],
      getSteps: () => GridGuidelineSteps
    ): [HTMLElement, HTMLElement] => {
      const label = document.createElement("div");
      label.className = "pryma-ruler-popover-label";
      label.textContent = labelText;

      const row = document.createElement("div");
      row.className = "pryma-ruler-grid-steps-row";

      for (let i = 0; i < 4; i++) {
        const input = document.createElement("input");
        input.type = "number";
        input.min = "1";
        input.max = String(GRID_GUIDELINE_MAX_STEP);
        input.step = "1";
        input.placeholder = "—";
        input.className = "pryma-option-input pryma-ruler-grid-step-input";
        input.title = `${axisLabel} step ${i + 1} (px)`;
        input.setAttribute("aria-label", `${axisLabel} step ${i + 1} in pixels`);

        const parseValue = (): number | null => {
          const raw = input.value.trim();
          if (raw === "") return null;
          const parsed = Number(raw);
          if (!Number.isFinite(parsed)) return null;
          const rounded = Math.round(parsed);
          if (rounded < 1) return null;
          return Math.min(GRID_GUIDELINE_MAX_STEP, rounded);
        };

        input.addEventListener("input", () => {
          const steps = getSteps();
          steps[i] = parseValue();
          this.persistToDocument();
          this.emitGuides();
        });

        input.addEventListener("change", () => {
          const steps = getSteps();
          const next = parseValue();
          steps[i] = next;
          input.value = next === null ? "" : String(next);
          this.persistToDocument();
          this.emitGuides();
        });

        inputs.push(input);
        row.appendChild(input);
      }

      return [label, row];
    };

    const [row1Label, row1] = buildGridStepsRow(
      "Vertical (px)",
      "Vertical grid",
      this.gridGuideVInputs,
      () => this.gridGuideV
    );
    const [row2Label, row2] = buildGridStepsRow(
      "Horizontal (px)",
      "Horizontal grid",
      this.gridGuideHInputs,
      () => this.gridGuideH
    );

    this.gridGuideOrthoEl = document.createElement("div");
    this.gridGuideOrthoEl.className = "pryma-ruler-grid-section";
    this.gridGuideOrthoEl.append(row1Label, row1, row2Label, row2);

    this.gridGuideDiagEl = document.createElement("div");
    this.gridGuideDiagEl.className = "pryma-ruler-grid-section";

    const diagLabel = document.createElement("div");
    diagLabel.className = "pryma-ruler-popover-label";
    diagLabel.textContent = "Tile Width (px)";

    const diagRow = document.createElement("div");
    diagRow.className = "pryma-ruler-grid-diag-row";

    this.gridGuideDiagInput = document.createElement("input");
    this.gridGuideDiagInput.type = "number";
    this.gridGuideDiagInput.placeholder = "—";
    this.gridGuideDiagInput.className = "pryma-option-input pryma-ruler-grid-diag-input";
    this.gridGuideDiagInput.title = "Isometric diamond tile width (px)";
    this.gridGuideDiagInput.setAttribute(
      "aria-label",
      "Isometric diamond tile width in pixels"
    );

    const parseDiagInput = (): number | null => {
      const raw = this.gridGuideDiagInput.value.trim();
      if (raw === "") return null;
      const parsed = Number(raw);
      if (!Number.isFinite(parsed)) return null;
      return normalizeGridGuidelineDiag(parsed, this.gridGuideMode);
    };

    this.gridGuideDiagInput.addEventListener("input", () => {
      this.gridGuideDiag = parseDiagInput();
      this.syncGridGuideDiagReadout();
      this.persistToDocument();
      this.emitGuides();
    });

    this.gridGuideDiagInput.addEventListener("change", () => {
      const next = parseDiagInput();
      this.gridGuideDiag = next;
      this.gridGuideDiagInput.value = next === null ? "" : String(next);
      this.syncGridGuideDiagReadout();
      this.persistToDocument();
      this.emitGuides();
    });

    this.gridGuideDiagReadout = document.createElement("span");
    this.gridGuideDiagReadout.className = "pryma-ruler-grid-diag-readout";
    this.gridGuideDiagReadout.title =
      "Drag left/right to adjust tile size (Shift for faster)";
    attachLabelScrub(this.gridGuideDiagReadout, this.gridGuideDiagInput, {
      pixelsPerStep: 6,
      shiftMultiplier: 4,
      fallbackValue: 0,
      dispatchChangeLive: true,
    });

    diagRow.append(this.gridGuideDiagInput, this.gridGuideDiagReadout);
    this.gridGuideDiagEl.append(diagLabel, diagRow);

    this.syncGridGuideModeUI();

    const gridGuideBlock = createBlock(
      "Grid Guideline",
      this.gridGuideSwitch.row,
      gridGuideModeRow,
      this.gridGuideOrthoEl,
      this.gridGuideDiagEl
    );

    const form = document.createElement("div");
    form.className = "pryma-modal-form";
    form.append(rulersBlock, gridBlock, guidesBlock, gridGuideBlock);
    this.rulersPageEl = form;

    // Golden Ratio composition guides page
    this.goldenEnabledSwitch = createToggleSwitch({
      label: "Show Golden Guide",
      checked: this.golden.enabled,
      title: "Show / Hide composition overlay (also obeys Ctrl/Cmd+H)",
      onChange: (checked) => {
        this.golden.enabled = checked;
        if (!checked && this.goldenEditMode) {
          this.setGoldenEditMode(false);
        }
        this.syncGoldenUI();
        this.persistToDocument();
        this.emitGolden();
      },
    });

    this.goldenEditSwitch = createToggleSwitch({
      label: "Edit Frame on Canvas",
      checked: this.goldenEditMode,
      title:
        "Unlock handles to move or resize (Arrows: 1px, Shift+Arrows: 10px, Shift drag: axis lock, Cmd/Ctrl+Shift: 45°, Cmd/Ctrl+Z: local undo/redo)",
      onChange: (checked) => this.setGoldenEditMode(checked),
    });

    const goldenModeGrid = document.createElement("div");
    goldenModeGrid.className = "pryma-golden-mode-grid";
    const goldenModes: Array<{
      mode: GoldenGuideMode;
      label: string;
      title: string;
    }> = [
      {
        mode: "spiral",
        label: "Spiral",
        title: "Golden Spiral (locked 1:phi rectangle with true quarter-arcs)",
      },
      {
        mode: "subdivisions",
        label: "Subdiv",
        title: "Recursive Golden Rectangle subdivisions (locked 1:phi)",
      },
      {
        mode: "phi-grid",
        label: "Phi Grid",
        title: "Phi Grid (1 : 0.618 : 1)",
      },
      {
        mode: "triangles",
        label: "Triangles",
        title: "Golden Triangles (diagonal + true perpendiculars)",
      },
      {
        mode: "thirds",
        label: "Thirds",
        title: "Rule of Thirds (1 : 1 : 1)",
      },
    ];
    for (const def of goldenModes) {
      const btn = document.createElement("button");
      btn.type = "button";
      btn.className = "pryma-btn-compact";
      btn.textContent = def.label;
      btn.title = def.title;
      btn.addEventListener("click", () => {
        if (this.golden.mode === def.mode) return;
        this.golden.mode = def.mode;
        if (this.golden.fitMode === "manual" && this.golden.rect) {
          // Keep manual box when switching among free modes; refit when entering strict 1:phi
          if (isStrictGoldenAspect(def.mode)) {
            this.golden.orientation =
              this.golden.rect.w >= this.golden.rect.h
                ? "landscape"
                : "portrait";
          }
        }
        this.syncGoldenUI();
        this.persistToDocument();
        this.pushGoldenHistory();
        this.emitGolden();
      });
      this.goldenModeBtns.set(def.mode, btn);
      goldenModeGrid.appendChild(btn);
    }

    this.goldenRatioBadge = document.createElement("div");
    this.goldenRatioBadge.className = "pryma-golden-ratio-note";

    const goldenTransformRow = document.createElement("div");
    goldenTransformRow.className = "pryma-golden-actions-row";

    this.goldenRotateBtn = document.createElement("button");
    this.goldenRotateBtn.type = "button";
    this.goldenRotateBtn.className = "pryma-btn-compact";
    this.goldenRotateBtn.textContent = "↻ 90°";
    this.goldenRotateBtn.title = "Rotate orientation by 90 degrees";
    this.goldenRotateBtn.addEventListener("click", () => {
      const state = this.hub.doc.getState();
      const next = rotateGoldenGuide90(this.golden, state.width, state.height);
      this.golden.orientation = next.orientation;
      this.golden.flipH = next.flipH;
      this.golden.flipV = next.flipV;
      this.golden.rect = next.rect;
      this.syncGoldenUI();
      this.persistToDocument();
      this.pushGoldenHistory();
      this.emitGolden();
    });

    this.goldenFlipHBtn = document.createElement("button");
    this.goldenFlipHBtn.type = "button";
    this.goldenFlipHBtn.className = "pryma-btn-compact";
    this.goldenFlipHBtn.textContent = "Flip H";
    this.goldenFlipHBtn.title = "Flip guide horizontally";
    this.goldenFlipHBtn.addEventListener("click", () => {
      this.golden.flipH = !this.golden.flipH;
      this.syncGoldenUI();
      this.persistToDocument();
      this.pushGoldenHistory();
      this.emitGolden();
    });

    this.goldenFlipVBtn = document.createElement("button");
    this.goldenFlipVBtn.type = "button";
    this.goldenFlipVBtn.className = "pryma-btn-compact";
    this.goldenFlipVBtn.textContent = "Flip V";
    this.goldenFlipVBtn.title = "Flip guide vertically";
    this.goldenFlipVBtn.addEventListener("click", () => {
      this.golden.flipV = !this.golden.flipV;
      this.syncGoldenUI();
      this.persistToDocument();
      this.pushGoldenHistory();
      this.emitGolden();
    });

    goldenTransformRow.append(
      this.goldenRotateBtn,
      this.goldenFlipHBtn,
      this.goldenFlipVBtn
    );

    this.goldenFitBtn = document.createElement("button");
    this.goldenFitBtn.type = "button";
    this.goldenFitBtn.className = "pryma-btn-compact pryma-ruler-clear-btn";
    this.goldenFitBtn.textContent = "Fit to Canvas";
    this.goldenFitBtn.title =
      "Reset frame to the largest exact proportion centered inside the canvas";
    this.goldenFitBtn.addEventListener("click", () => {
      this.golden.fitMode = "auto";
      this.golden.rect = null;
      this.syncGoldenUI();
      this.persistToDocument();
      this.pushGoldenHistory();
      this.emitGolden();
    });

    this.goldenBoxesSwitch = createToggleSwitch({
      label: "Show Squares",
      checked: this.golden.showBoxes,
      title: "Show recursive golden subdivision squares around the spiral",
      onChange: (checked) => {
        this.golden.showBoxes = checked;
        this.persistToDocument();
        this.pushGoldenHistory();
        this.emitGolden();
      },
    });

    this.goldenDepthRow = document.createElement("div");
    this.goldenDepthRow.className = "pryma-option-group pryma-tiled-opacity-row";
    const depthLabel = document.createElement("span");
    depthLabel.textContent = "Depth";
    depthLabel.title = "Drag to adjust recursion depth (4-9)";
    this.goldenDepthInput = document.createElement("input");
    this.goldenDepthInput.type = "number";
    this.goldenDepthInput.min = String(GOLDEN_GUIDE_MIN_DEPTH);
    this.goldenDepthInput.max = String(GOLDEN_GUIDE_MAX_DEPTH);
    this.goldenDepthInput.step = "1";
    this.goldenDepthInput.className = "pryma-option-input";
    this.goldenDepthInput.value = String(this.golden.depth);
    attachLabelScrub(depthLabel, this.goldenDepthInput, {
      pixelsPerStep: 12,
      dispatchChangeLive: true,
    });
    const commitGoldenDepth = (pushHistory: boolean) => {
      const parsed = Number.parseInt(this.goldenDepthInput.value, 10);
      if (Number.isNaN(parsed)) return;
      const clamped = Math.max(
        GOLDEN_GUIDE_MIN_DEPTH,
        Math.min(GOLDEN_GUIDE_MAX_DEPTH, parsed)
      );
      this.golden.depth = clamped;
      this.goldenDepthInput.value = String(clamped);
      this.persistToDocument();
      if (pushHistory) this.pushGoldenHistory();
      this.emitGolden();
    };
    this.goldenDepthInput.addEventListener("input", () =>
      commitGoldenDepth(false)
    );
    this.goldenDepthInput.addEventListener("change", () =>
      commitGoldenDepth(true)
    );
    this.goldenDepthRow.append(depthLabel, this.goldenDepthInput);

    this.goldenSpiralBlock = createBlock(
      "Spiral",
      this.goldenBoxesSwitch.row,
      this.goldenDepthRow
    );

    this.goldenFocusSwitch = createToggleSwitch({
      label: "Focus Points",
      checked: this.golden.showFocus,
      title: "Show convergence eye / intersection markers",
      onChange: (checked) => {
        this.golden.showFocus = checked;
        this.persistToDocument();
        this.pushGoldenHistory();
        this.emitGolden();
      },
    });

    const goldenOpacityRow = document.createElement("div");
    goldenOpacityRow.className = "pryma-option-group pryma-tiled-opacity-row";
    const goldenOpLabel = document.createElement("span");
    goldenOpLabel.textContent = "Opacity (%)";
    goldenOpLabel.title = "Drag to adjust golden guide opacity";
    this.goldenOpacityInput = document.createElement("input");
    this.goldenOpacityInput.type = "number";
    this.goldenOpacityInput.min = "10";
    this.goldenOpacityInput.max = "100";
    this.goldenOpacityInput.step = "1";
    this.goldenOpacityInput.className = "pryma-option-input";
    this.goldenOpacityInput.value = String(this.golden.opacity);
    attachLabelScrub(goldenOpLabel, this.goldenOpacityInput, {
      pixelsPerStep: 2,
      dispatchChangeLive: true,
    });
    const commitGoldenOpacity = (pushHistory: boolean) => {
      const parsed = Number.parseInt(this.goldenOpacityInput.value, 10);
      if (Number.isNaN(parsed)) return;
      const clamped = Math.max(10, Math.min(100, parsed));
      this.golden.opacity = clamped;
      this.goldenOpacityInput.value = String(clamped);
      this.persistToDocument();
      if (pushHistory) this.pushGoldenHistory();
      this.emitGolden();
    };
    this.goldenOpacityInput.addEventListener("input", () =>
      commitGoldenOpacity(false)
    );
    this.goldenOpacityInput.addEventListener("change", () =>
      commitGoldenOpacity(true)
    );
    goldenOpacityRow.append(goldenOpLabel, this.goldenOpacityInput);

    const goldenMainBlock = createBlock(
      "Golden Ratio",
      this.goldenEnabledSwitch.row,
      this.goldenEditSwitch.row,
      goldenModeGrid,
      this.goldenRatioBadge
    );
    const goldenTransformBlock = createBlock(
      "Orientation & Frame",
      goldenTransformRow,
      this.goldenFitBtn
    );
    const goldenStyleBlock = createBlock(
      "Appearance",
      this.goldenFocusSwitch.row,
      goldenOpacityRow
    );

    const goldenForm = document.createElement("div");
    goldenForm.className = "pryma-modal-form";
    goldenForm.append(
      goldenMainBlock,
      goldenTransformBlock,
      this.goldenSpiralBlock,
      goldenStyleBlock
    );
    this.goldenPageEl = goldenForm;

    this.popoverEl.append(title, tabsRow, form, goldenForm);

    this.hub.ui.viewport.append(this.settingsBtn);
    document.body.appendChild(this.popoverEl);
    this.setPopoverTab(this.popoverTab);
    this.syncSnapButtons();
    this.syncStyleButtons();
    this.syncGoldenUI();
  }

  private setVisible(next: boolean): void {
    if (this.visible === next) return;
    this.visible = next;
    this.persistToDocument();
    this.syncVisibility();
    this.scheduleRender();
  }

  private setGuidesVisible(next: boolean): void {
    if (this.guidesVisible === next) return;
    this.guidesVisible = next;
    this.persistToDocument();
    this.syncGuidesButton();
    this.emitGuides();
    this.scheduleRender();
  }

  private setSnapStep(next: number): void {
    const clamped = Math.max(1, Math.min(256, Math.round(next)));
    this.snapStep = clamped;
    this.snapInput.value = String(clamped);
    this.persistToDocument();
    this.syncSnapButtons();
  }

  private syncGuideColorSwatches(): void {
    const current = this.guideColor.toLowerCase();
    for (const swatch of this.guideColorSwatches) {
      swatch.classList.toggle(
        "is-selected",
        swatch.dataset.color?.toLowerCase() === current
      );
    }
  }

  private setGuideColor(hex: string): void {
    this.guideColor = hex;
    this.syncGuideColorSwatches();
    this.persistToDocument();
    this.emitGuides();
    this.scheduleRender();
  }

  private setGuideStyle(style: GuideLineStyle): void {
    if (this.guideStyle === style) return;
    this.guideStyle = style;
    this.syncStyleButtons();
    this.persistToDocument();
    this.emitGuides();
  }

  private setGuideOpacity(next: number): void {
    const clamped = Math.max(10, Math.min(100, Math.round(next)));
    this.guideOpacity = clamped;
    this.guideOpacityInput.value = String(clamped);
    this.persistToDocument();
    this.emitGuides();
  }

  private syncStyleButtons(): void {
    for (const [style, btn] of this.guideStyleBtns) {
      btn.classList.toggle("is-active", style === this.guideStyle);
    }
  }

  private loadFromDocument(): void {
    const { rulers } = this.hub.doc.getState();
    this.visible = rulers.rulersVisible;
    this.guidesVisible = rulers.guidesVisible;
    this.unit = rulers.unit === "percent" ? "percent" : "px";
    this.syncUnitCorner();
    this.gridMode = rulers.pixelGridMode;
    this.snapStep = rulers.snapStep;
    this.snapInput.value = String(rulers.snapStep);
    this.guideColor = rulers.guideColor;
    this.syncGuideColorSwatches();
    this.guideStyle = rulers.guideStyle;
    this.guideOpacity = rulers.guideOpacity;
    this.guideOpacityInput.value = String(rulers.guideOpacity);
    this.guides = rulers.guides.map((g) => ({ ...g }));
    this.gridGuideVisible = rulers.gridGuideVisible ?? true;
    this.gridGuideSwitch.setChecked(this.gridGuideVisible);
    this.gridGuideMode = normalizeGridGuidelineMode(rulers.gridGuideMode);
    this.gridGuideV = normalizeGridGuidelineSteps(rulers.gridGuideV);
    this.gridGuideH = normalizeGridGuidelineSteps(rulers.gridGuideH);
    this.gridGuideDiag = normalizeGridGuidelineDiag(
      rulers.gridGuideDiag,
      this.gridGuideMode
    );
    this.golden = normalizeGoldenGuideSettings(rulers.goldenGuide);
    if (this.popoverOpen) {
      this.previousToolBeforePopover = null;
      this.setPopoverOpen(false, false);
    }
    if (this.goldenEditMode) {
      this.goldenEditMode = false;
      this.releaseGoldenHistoryLock();
      this.hub.events.emit("golden-guide:edit-mode", { active: false });
    }
    this.syncGridGuideModeUI();
    this.syncGridGuideInputs();
    this.syncGridButtons();
    this.syncGoldenUI();
    this.hub.events.emit("viewport:grid-mode", { mode: this.gridMode });
    this.emitGolden();
    this.syncSnapButtons();
    this.syncStyleButtons();
    this.syncVisibility();
    this.emitGuides();
    this.scheduleRender();
  }

  private persistToDocument(): void {
    this.hub.doc.updateRulerSettings({
      rulersVisible: this.visible,
      guidesVisible: this.guidesVisible,
      unit: this.unit,
      pixelGridMode: this.gridMode,
      snapStep: this.snapStep,
      guideColor: this.guideColor,
      guideStyle: this.guideStyle,
      guideOpacity: this.guideOpacity,
      guides: this.guides,
      gridGuideVisible: this.gridGuideVisible,
      gridGuideMode: this.gridGuideMode,
      gridGuideV: [...this.gridGuideV],
      gridGuideH: [...this.gridGuideH],
      gridGuideDiag: this.gridGuideDiag,
      goldenGuide: normalizeGoldenGuideSettings(this.golden),
    });
  }

  private setPopoverTab(tab: ViewportPopoverTab): void {
    this.popoverTab = tab;
    for (const [id, btn] of this.popoverTabBtns) {
      const active = id === tab;
      btn.classList.toggle("is-active", active);
      btn.setAttribute("aria-selected", String(active));
    }
    this.rulersPageEl.style.display = tab === "rulers" ? "flex" : "none";
    this.goldenPageEl.style.display = tab === "golden" ? "flex" : "none";
  }

  private cloneGoldenSettings(s: GoldenGuideSettings): GoldenGuideSettings {
    return {
      ...s,
      rect: s.rect ? { ...s.rect } : null,
    };
  }

  private acquireGoldenHistoryLock(): void {
    if (!this.hub.isGlobalHistoryLocked) {
      this.hub.isGlobalHistoryLocked = true;
      this.goldenOwnsHistoryLock = true;
    }
  }

  private releaseGoldenHistoryLock(): void {
    if (this.goldenOwnsHistoryLock) {
      this.hub.isGlobalHistoryLocked = false;
      this.goldenOwnsHistoryLock = false;
    }
    this.goldenHistory = [];
    this.goldenHistoryIndex = -1;
  }

  private pushGoldenHistory(): void {
    if (!this.goldenEditMode || this.goldenHistory.length === 0) return;
    const snap = this.cloneGoldenSettings(this.golden);
    const current = this.goldenHistory[this.goldenHistoryIndex];
    if (current && areGoldenSettingsEqual(current, snap)) return;
    this.goldenHistory = this.goldenHistory.slice(0, this.goldenHistoryIndex + 1);
    this.goldenHistory.push(snap);
    this.goldenHistoryIndex = this.goldenHistory.length - 1;
  }

  private undoGoldenHistory(): void {
    if (!this.goldenEditMode || this.goldenHistoryIndex <= 0) return;
    this.goldenHistoryIndex -= 1;
    this.golden = this.cloneGoldenSettings(
      this.goldenHistory[this.goldenHistoryIndex]
    );
    this.syncGoldenUI();
    this.persistToDocument();
    this.emitGolden();
  }

  private redoGoldenHistory(): void {
    if (
      !this.goldenEditMode ||
      this.goldenHistoryIndex < 0 ||
      this.goldenHistoryIndex >= this.goldenHistory.length - 1
    ) {
      return;
    }
    this.goldenHistoryIndex += 1;
    this.golden = this.cloneGoldenSettings(
      this.goldenHistory[this.goldenHistoryIndex]
    );
    this.syncGoldenUI();
    this.persistToDocument();
    this.emitGolden();
  }

  private setGoldenEditMode(active: boolean): void {
    const next = active && this.golden.enabled;
    if (this.goldenEditMode === next) {
      this.goldenEditSwitch.setChecked(next);
      return;
    }
    this.goldenEditMode = next;
    if (next) {
      this.acquireGoldenHistoryLock();
      this.goldenHistory = [this.cloneGoldenSettings(this.golden)];
      this.goldenHistoryIndex = 0;
    } else {
      this.releaseGoldenHistoryLock();
    }
    this.goldenEditSwitch.setChecked(next);
    this.hub.events.emit("golden-guide:edit-mode", { active: next });
  }

  private emitGolden(): void {
    this.hub.events.emit("golden-guide:changed", {
      settings: normalizeGoldenGuideSettings(this.golden),
    });
  }

  private syncGoldenUI(): void {
    this.goldenEnabledSwitch.setChecked(this.golden.enabled);
    this.goldenEditSwitch.setChecked(this.goldenEditMode);
    this.goldenEditSwitch.setDisabled(!this.golden.enabled);
    for (const [mode, btn] of this.goldenModeBtns) {
      btn.classList.toggle("is-active", mode === this.golden.mode);
    }
    const strict = isStrictGoldenAspect(this.golden.mode);
    const showSpiralBlock =
      this.golden.mode === "spiral" || this.golden.mode === "subdivisions";
    this.goldenSpiralBlock.style.display = showSpiralBlock ? "flex" : "none";
    this.goldenBoxesSwitch.row.style.display =
      this.golden.mode === "spiral" ? "flex" : "none";
    this.goldenBoxesSwitch.setChecked(this.golden.showBoxes);
    this.goldenFocusSwitch.setChecked(this.golden.showFocus);
    if (document.activeElement !== this.goldenDepthInput) {
      this.goldenDepthInput.value = String(this.golden.depth);
    }
    if (document.activeElement !== this.goldenOpacityInput) {
      this.goldenOpacityInput.value = String(this.golden.opacity);
    }
    this.goldenFlipHBtn.classList.toggle("is-active", this.golden.flipH);
    this.goldenFlipVBtn.classList.toggle("is-active", this.golden.flipV);
    this.goldenRotateBtn.disabled = !strict && this.golden.mode !== "triangles";
    this.goldenFitBtn.disabled = this.golden.fitMode === "auto";
    this.goldenRatioBadge.textContent = strict
      ? "Locked exact 1 : φ (1.618) proportion"
      : "Adapts cleanly to any rectangle";
    this.settingsBtn.classList.toggle("has-golden", this.golden.enabled);
  }

  private setGridGuideVisible(next: boolean): void {
    if (this.gridGuideVisible === next) return;
    this.gridGuideVisible = next;
    this.gridGuideSwitch.setChecked(next);
    this.persistToDocument();
    this.emitGuides();
  }

  private setGridGuideMode(mode: GridGuidelineMode): void {
    if (this.gridGuideMode === mode) return;
    this.gridGuideMode = mode;
    if (mode !== "ortho" && this.gridGuideDiag !== null) {
      this.gridGuideDiag = normalizeGridGuidelineDiag(this.gridGuideDiag, mode);
    }
    this.syncGridGuideModeUI();
    this.syncGridGuideInputs();
    this.persistToDocument();
    this.emitGuides();
  }

  private syncGridGuideDiagReadout(): void {
    if (this.gridGuideMode === "ortho") return;
    const unit = getDiagonalGridStepUnit(this.gridGuideMode);
    const k = unit / 2;
    if (this.gridGuideDiag === null) {
      this.gridGuideDiagReadout.textContent = `step ×${unit}`;
      return;
    }
    const tileW = this.gridGuideDiag;
    const tileH = tileW / k;
    this.gridGuideDiagReadout.textContent = `→ ${tileW}×${tileH} px`;
  }

  private syncGridGuideModeUI(): void {
    for (const [mode, btn] of this.gridGuideModeBtns) {
      btn.classList.toggle("is-active", mode === this.gridGuideMode);
    }
    const isOrtho = this.gridGuideMode === "ortho";
    this.gridGuideOrthoEl.style.display = isOrtho ? "flex" : "none";
    this.gridGuideDiagEl.style.display = isOrtho ? "none" : "flex";
    if (!isOrtho) {
      const unit = getDiagonalGridStepUnit(this.gridGuideMode);
      const maxVal = Math.floor(GRID_GUIDELINE_MAX_STEP / unit) * unit;
      this.gridGuideDiagInput.min = String(unit);
      this.gridGuideDiagInput.step = String(unit);
      this.gridGuideDiagInput.max = String(maxVal);
      this.gridGuideDiagInput.title = `Tile width in px (multiple of ${unit} so crossings align to pixels)`;
      this.syncGridGuideDiagReadout();
    }
  }

  private syncGridGuideInputs(): void {
    for (let i = 0; i < 4; i++) {
      if (this.gridGuideVInputs[i]) {
        this.gridGuideVInputs[i].value =
          this.gridGuideV[i] === null ? "" : String(this.gridGuideV[i]);
      }
      if (this.gridGuideHInputs[i]) {
        this.gridGuideHInputs[i].value =
          this.gridGuideH[i] === null ? "" : String(this.gridGuideH[i]);
      }
    }
    if (this.gridGuideDiagInput) {
      this.gridGuideDiagInput.value =
        this.gridGuideDiag === null ? "" : String(this.gridGuideDiag);
    }
    this.syncGridGuideDiagReadout();
  }

  private syncSnapButtons(): void {
    for (const [step, btn] of this.snapPresetBtns) {
      btn.classList.toggle("is-active", step === this.snapStep);
    }
  }

  private setGridMode(mode: PixelGridMode): void {
    if (this.gridMode === mode) return;
    this.gridMode = mode;
    this.syncGridButtons();
    this.persistToDocument();
    this.hub.events.emit("viewport:grid-mode", { mode });
  }

  private syncGridButtons(): void {
    for (const [mode, btn] of this.gridModeBtns) {
      btn.classList.toggle("is-active", mode === this.gridMode);
    }
  }

  private positionPopover(): void {
    if (!this.popoverEl) return;
    const vpRect = this.hub.ui.viewport.getBoundingClientRect();
    if (vpRect.width === 0 && vpRect.height === 0) return;
    const topOffset = this.visible ? RULER_SIZE + 8 : 8;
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

  private setPopoverOpen(open: boolean, restoreTool = true): void {
    if (this.popoverOpen === open) return;
    this.popoverOpen = open;
    this.popoverEl.style.display = open ? "flex" : "none";
    if (open) {
      this.positionPopover();
    }
    this.settingsBtn.classList.toggle("is-active", open);
    if (open) {
      if (this.activeTool !== "move") {
        this.previousToolBeforePopover = this.activeTool;
        this.isSwitchingToolForPopover = true;
        try {
          this.hub.events.emit("tool:select", { toolId: "move" });
        } finally {
          this.isSwitchingToolForPopover = false;
        }
      } else {
        this.previousToolBeforePopover = null;
      }
    } else {
      if (this.goldenEditMode) {
        this.setGoldenEditMode(false);
      }
      const prev = this.previousToolBeforePopover;
      this.previousToolBeforePopover = null;
      if (restoreTool && prev && this.activeTool === "move" && prev !== "move") {
        this.isSwitchingToolForPopover = true;
        try {
          this.hub.events.emit("tool:select", { toolId: prev });
        } finally {
          this.isSwitchingToolForPopover = false;
        }
      }
    }
  }

  private bindEvents(): void {
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.code === "Space" && !isInputFocused(e.target)) {
        this.isSpaceDown = true;
      }

      if (e.key === "Escape") {
        if (this.guideContextMenu) {
          this.closeGuideContextMenu();
          return;
        }
        if (this.popoverOpen) {
          this.setPopoverOpen(false);
          return;
        }
      }

      if (this.hub.hotkeys.matches(e, "view.rulers")) {
        if (isInputFocused(e.target)) return;
        e.preventDefault();
        this.setVisible(!this.visible);
        return;
      }

      if (this.hub.hotkeys.matches(e, "view.guides")) {
        if (isInputFocused(e.target)) return;
        e.preventDefault();
        this.setGuidesVisible(!this.guidesVisible);
      }
    };

    const onKeyUp = (e: KeyboardEvent) => {
      if (e.code === "Space") {
        this.isSpaceDown = false;
      }
    };

    const onWindowBlur = () => {
      this.isSpaceDown = false;
    };

    const isViewportCanvasTarget = (target: EventTarget | null): boolean =>
      target instanceof HTMLCanvasElement &&
      target.parentElement === this.hub.ui.viewport &&
      !target.classList.contains("pryma-ruler");

    const onWindowPointerDown = (e: PointerEvent) => {
      if (!this.popoverOpen) return;
      const target = e.target;
      if (!(target instanceof Node)) return;

      if (
        this.popoverEl.contains(target) ||
        this.settingsBtn.contains(target) ||
        this.guideContextMenu?.contains(target) ||
        target === this.topCanvas ||
        target === this.leftCanvas ||
        target === this.cornerEl
      ) {
        return;
      }

      const isCanvas = isViewportCanvasTarget(target);
      // Keep the Rulers & Guides popover open during middle-button or Space+drag panning
      if (isCanvas && (e.button === 1 || (this.isSpaceDown && e.button === 0))) {
        return;
      }
      // Keep the Rulers & Guides popover open while editing the Golden frame or grabbing a guide
      if (isCanvas && this.goldenEditMode) {
        return;
      }
      if (
        isCanvas &&
        this.guidesVisible &&
        this.findAnyGuideAtScreen(e.clientX, e.clientY)
      ) {
        return;
      }

      if (isCanvas) {
        // Prevent the dismiss click from painting a dot or dragging a layer
        e.preventDefault();
        e.stopPropagation();
      }
      this.setPopoverOpen(false);
    };

    const onTopPointerDown = (e: PointerEvent) => {
      if (e.button !== 0 || !this.visible) return;
      e.preventDefault();
      e.stopPropagation();

      const hitX = this.findGuideNearScreen("x", e.clientX);
      if (hitX) {
        this.startGuideDrag(hitX, false, e);
      } else {
        this.startGuideDrag(
          { id: crypto.randomUUID(), axis: "y", pos: 0 },
          true,
          e
        );
      }
    };

    const onLeftPointerDown = (e: PointerEvent) => {
      if (e.button !== 0 || !this.visible) return;
      e.preventDefault();
      e.stopPropagation();

      const hitY = this.findGuideNearScreen("y", e.clientY);
      if (hitY) {
        this.startGuideDrag(hitY, false, e);
      } else {
        this.startGuideDrag(
          { id: crypto.randomUUID(), axis: "x", pos: 0 },
          true,
          e
        );
      }
    };

    const onViewportCaptureDown = (e: PointerEvent) => {
      if (
        !this.guidesVisible ||
        this.goldenEditMode ||
        e.button !== 0 ||
        this.activeTool !== "move" ||
        this.isSpaceDown
      ) {
        return;
      }
      if (!isViewportCanvasTarget(e.target)) return;

      const hit = this.findAnyGuideAtScreen(e.clientX, e.clientY);
      if (!hit) return;

      e.preventDefault();
      e.stopPropagation();
      this.startGuideDrag(hit, false, e);
    };

    const onViewportCaptureContext = (e: MouseEvent) => {
      if (!this.guidesVisible) return;
      if (!isViewportCanvasTarget(e.target)) return;
      const hit = this.findAnyGuideAtScreen(e.clientX, e.clientY);
      if (!hit) return;

      e.preventDefault();
      e.stopPropagation();
      this.openGuideContextMenu(hit.id, e.clientX, e.clientY);
    };

    const onWindowPointerMove = (e: PointerEvent) => {
      if (!this.dragGuide) return;
      this.updateGuideDrag(e);
    };

    const onWindowPointerUp = () => {
      if (!this.dragGuide) return;
      this.finishGuideDrag();
    };

    const onTopPointerMove = (e: PointerEvent) => {
      if (!this.visible || this.dragGuide) return;
      const hitX = this.findGuideNearScreen("x", e.clientX);
      this.topCanvas.style.cursor = hitX ? CURSOR_EW_RESIZE : CURSOR_NS_RESIZE;
    };

    const onLeftPointerMove = (e: PointerEvent) => {
      if (!this.visible || this.dragGuide) return;
      const hitY = this.findGuideNearScreen("y", e.clientY);
      this.leftCanvas.style.cursor = hitY ? CURSOR_NS_RESIZE : CURSOR_EW_RESIZE;
    };

    const onTopContextMenu = (e: MouseEvent) => {
      if (!this.visible) return;
      e.preventDefault();
      e.stopPropagation();
      this.openRulerContextMenu("x", e.clientX, e.clientY);
    };

    const onLeftContextMenu = (e: MouseEvent) => {
      if (!this.visible) return;
      e.preventDefault();
      e.stopPropagation();
      this.openRulerContextMenu("y", e.clientX, e.clientY);
    };

    const onCornerContextMenu = (e: MouseEvent) => {
      if (!this.visible) return;
      e.preventDefault();
      e.stopPropagation();
      this.openRulerContextMenu(null, e.clientX, e.clientY);
    };

    window.addEventListener("keydown", onKeyDown);
    window.addEventListener("keyup", onKeyUp);
    window.addEventListener("blur", onWindowBlur);
    window.addEventListener("pointerdown", onWindowPointerDown, true);
    window.addEventListener("pointermove", onWindowPointerMove);
    window.addEventListener("pointerup", onWindowPointerUp);
    this.topCanvas.addEventListener("pointerdown", onTopPointerDown);
    this.topCanvas.addEventListener("pointermove", onTopPointerMove);
    this.topCanvas.addEventListener("contextmenu", onTopContextMenu);
    this.leftCanvas.addEventListener("pointerdown", onLeftPointerDown);
    this.leftCanvas.addEventListener("pointermove", onLeftPointerMove);
    this.leftCanvas.addEventListener("contextmenu", onLeftContextMenu);
    this.cornerEl.addEventListener("contextmenu", onCornerContextMenu);
    this.hub.ui.viewport.addEventListener(
      "pointerdown",
      onViewportCaptureDown,
      true
    );
    this.hub.ui.viewport.addEventListener(
      "contextmenu",
      onViewportCaptureContext,
      true
    );

    const onGoldenHistoryKeyDown = (e: KeyboardEvent) => {
      if (!this.goldenEditMode) return;
      if (isInputFocused(e.target)) return;
      const mod = e.metaKey || e.ctrlKey;
      if (mod && !e.altKey && e.key.toLowerCase() === "z") {
        e.preventDefault();
        e.stopPropagation();
        if (performance.now() - this.lastGoldenUndoRedoAt < 80) return;
        this.lastGoldenUndoRedoAt = performance.now();
        if (e.shiftKey) {
          this.redoGoldenHistory();
        } else {
          this.undoGoldenHistory();
        }
        return;
      }
      if (mod && !e.shiftKey && !e.altKey && e.key.toLowerCase() === "y") {
        e.preventDefault();
        e.stopPropagation();
        if (performance.now() - this.lastGoldenUndoRedoAt < 80) return;
        this.lastGoldenUndoRedoAt = performance.now();
        this.redoGoldenHistory();
        return;
      }
      if (!mod && !e.altKey && this.hub.doc.hasActiveDocument()) {
        let dx = 0;
        let dy = 0;
        if (e.key === "ArrowLeft") dx = -1;
        else if (e.key === "ArrowRight") dx = 1;
        else if (e.key === "ArrowUp") dy = -1;
        else if (e.key === "ArrowDown") dy = 1;
        if (dx !== 0 || dy !== 0) {
          e.preventDefault();
          e.stopPropagation();
          const step = e.shiftKey ? 10 : 1;
          const state = this.hub.doc.getState();
          const cur = resolveGoldenGuideRect(
            this.golden,
            state.width,
            state.height
          );
          const strict = isStrictGoldenAspect(this.golden.mode);
          this.golden = {
            ...this.golden,
            fitMode: "manual",
            orientation: strict
              ? resolveGoldenOrientation(this.golden, state.width, state.height)
              : this.golden.orientation,
            rect: {
              x: Math.round(cur.x + dx * step),
              y: Math.round(cur.y + dy * step),
              w: cur.w,
              h: cur.h,
            },
          };
          this.syncGoldenUI();
          this.persistToDocument();
          this.pushGoldenHistory();
          this.emitGolden();
        }
      }
    };

    window.addEventListener("keydown", onGoldenHistoryKeyDown, true);
    if (typeof window !== "undefined" && "__TAURI_INTERNALS__" in window) {
      let unlisten: (() => void) | null = null;
      void listen<string>("menu-action", (event) => {
        if (!this.goldenEditMode) return;
        if (isInputFocused(document.activeElement)) return;
        if (performance.now() - this.lastGoldenUndoRedoAt < 80) return;
        if (event.payload === "edit-undo") {
          this.lastGoldenUndoRedoAt = performance.now();
          this.undoGoldenHistory();
        } else if (event.payload === "edit-redo") {
          this.lastGoldenUndoRedoAt = performance.now();
          this.redoGoldenHistory();
        }
      }).then((fn) => {
        unlisten = fn;
      });
      this.unsubscribers.push(() => {
        if (unlisten) unlisten();
      });
    }

    const onPopoverReposition = () => {
      if (this.popoverOpen) {
        this.positionPopover();
      }
    };
    window.addEventListener("resize", onPopoverReposition);
    const vpResizeObserver = new ResizeObserver(onPopoverReposition);
    vpResizeObserver.observe(this.hub.ui.viewport);

    this.unsubscribers.push(
      () => {
        window.removeEventListener("resize", onPopoverReposition);
        vpResizeObserver.disconnect();
      },
      this.hub.events.on("settings:color-scheme-changed", () => {
        this.scheduleRender();
      }),
      this.hub.events.on("settings:handedness-changed", () => {
        this.syncVisibility();
        this.scheduleRender();
      }),
      () => {
        window.removeEventListener("keydown", onGoldenHistoryKeyDown, true);
        window.removeEventListener("keydown", onKeyDown);
        window.removeEventListener("keyup", onKeyUp);
        window.removeEventListener("blur", onWindowBlur);
        window.removeEventListener("pointerdown", onWindowPointerDown, true);
        window.removeEventListener("pointermove", onWindowPointerMove);
        window.removeEventListener("pointerup", onWindowPointerUp);
        this.topCanvas.removeEventListener("pointerdown", onTopPointerDown);
        this.topCanvas.removeEventListener("pointermove", onTopPointerMove);
        this.topCanvas.removeEventListener("contextmenu", onTopContextMenu);
        this.leftCanvas.removeEventListener("pointerdown", onLeftPointerDown);
        this.leftCanvas.removeEventListener("pointermove", onLeftPointerMove);
        this.leftCanvas.removeEventListener("contextmenu", onLeftContextMenu);
        this.cornerEl.removeEventListener("contextmenu", onCornerContextMenu);
        this.hub.ui.viewport.removeEventListener(
          "pointerdown",
          onViewportCaptureDown,
          true
        );
        this.hub.ui.viewport.removeEventListener(
          "contextmenu",
          onViewportCaptureContext,
          true
        );
      },
      this.hub.events.on("viewport:transform", (tx) => {
        this.transform = tx;
        this.scheduleRender();
      }),
      this.hub.events.on("viewport:cursor", (cursor) => {
        this.cursor = cursor;
        this.scheduleRender();
      }),
      this.hub.events.on("tool:changed", ({ toolId, temporary }) => {
        this.activeTool = toolId;
        if (
          this.popoverOpen &&
          !this.isSwitchingToolForPopover &&
          !temporary &&
          toolId !== "move"
        ) {
          this.previousToolBeforePopover = null;
        }
      }),
      this.hub.events.on("document:created", () => {
        this.lastActiveTabId = this.hub.doc.getActiveTabId();
        this.loadFromDocument();
      }),
      this.hub.events.on("tabs:changed", ({ activeTabId }) => {
        // Ignore metadata-only tab updates (e.g. dirty flag toggled on edit)
        if (activeTabId === this.lastActiveTabId) return;
        this.lastActiveTabId = activeTabId;
        if (this.popoverOpen) {
          this.setPopoverOpen(false, false);
        }
      }),
      this.hub.events.on("golden-guide:changed", ({ settings, committed }) => {
        // Keep popover controls in sync when ViewportModule updates manual frame rect
        this.golden = normalizeGoldenGuideSettings(settings);
        if (committed) {
          this.pushGoldenHistory();
        }
        this.syncGoldenUI();
      })
    );
  }

  private findGuideNearScreen(
    axis: "x" | "y",
    clientCoord: number
  ): GuideLine | null {
    const rect = this.hub.ui.viewport.getBoundingClientRect();
    const { panX, panY, zoom, flipX, flipY, docWidth, docHeight } = this.transform;
    const docW = docWidth ?? (this.hub.doc.hasActiveDocument() ? this.hub.doc.getState().width : 0);
    const docH = docHeight ?? (this.hub.doc.hasActiveDocument() ? this.hub.doc.getState().height : 0);
    const threshold = 5;

    for (const g of this.guides) {
      if (g.angleDeg !== undefined && g.angleDeg !== 0 && g.angleDeg !== 90) {
        continue;
      }
      if (g.axis !== axis) continue;
      const mappedPos =
        axis === "x"
          ? flipX
            ? docW - g.pos
            : g.pos
          : flipY
            ? docH - g.pos
            : g.pos;
      const screenCoord =
        axis === "x"
          ? rect.left + panX + mappedPos * zoom
          : rect.top + panY + mappedPos * zoom;
      if (Math.abs(clientCoord - screenCoord) <= threshold) {
        return g;
      }
    }
    return null;
  }

  private findAnyGuideAtScreen(
    clientX: number,
    clientY: number
  ): GuideLine | null {
    if (!this.hub.doc.hasActiveDocument()) return null;
    const rect = this.hub.ui.viewport.getBoundingClientRect();
    const { panX, panY, zoom, flipX, flipY } = this.transform;
    const drawX = Math.round(panX);
    const drawY = Math.round(panY);
    const doc = this.hub.doc.getState();
    const drawW = doc.width * zoom;
    const drawH = doc.height * zoom;
    let mx = clientX - rect.left;
    let my = clientY - rect.top;
    if (flipX) mx = 2 * (drawX + drawW / 2) - mx;
    if (flipY) my = 2 * (drawY + drawH / 2) - my;

    this.topCtx.save();
    this.topCtx.font = GUIDE_FLAG_FONT;
    const hit = findGuideAtViewportPoint(
      this.guides,
      mx,
      my,
      drawX,
      drawY,
      drawW,
      drawH,
      zoom,
      (text) => this.topCtx.measureText(text).width,
      undefined,
      { width: this.transform.viewWidth, height: this.transform.viewHeight }
    );
    this.topCtx.restore();
    return hit ? hit.guide : null;
  }

  private startGuideDrag(
    source: GuideLine,
    isNew: boolean,
    e: PointerEvent
  ): void {
    this.closeGuideContextMenu();
    const guide: GuideLine = { ...source };
    if (!isNew) {
      this.guides = this.guides.filter((g) => g.id !== source.id);
    }

    const rect = this.hub.ui.viewport.getBoundingClientRect();
    const { panX, panY, zoom, flipX, flipY, docWidth, docHeight } = this.transform;
    const docW = docWidth ?? (this.hub.doc.hasActiveDocument() ? this.hub.doc.getState().width : 0);
    const docH = docHeight ?? (this.hub.doc.hasActiveDocument() ? this.hub.doc.getState().height : 0);
    const rawDocX = (e.clientX - rect.left - panX) / zoom;
    const rawDocY = (e.clientY - rect.top - panY) / zoom;
    const startDocX = flipX ? docW - rawDocX : rawDocX;
    const startDocY = flipY ? docH - rawDocY : rawDocY;

    this.dragGuide = {
      guide,
      isNew,
      overRuler: isNew,
      cursorX: e.clientX - rect.left,
      cursorY: e.clientY - rect.top,
      startClientX: e.clientX,
      startClientY: e.clientY,
      startDocX,
      startDocY,
      origPos: guide.pos,
      origAnchorY: guide.anchorY ?? 0,
      moved: false,
    };

    const isAngled = isAngledGuide(guide);
    document.body.style.cursor = isAngled
      ? CURSOR_MOVE
      : guide.axis === "x"
        ? CURSOR_EW_RESIZE
        : CURSOR_NS_RESIZE;

    if (isNew) {
      this.updateGuideDrag(e);
    } else {
      this.emitGuides();
    }
  }

  private updateGuideDrag(e: PointerEvent): void {
    if (!this.dragGuide) return;
    const rect = this.hub.ui.viewport.getBoundingClientRect();
    const { panX, panY, zoom, flipX, flipY, docWidth, docHeight } = this.transform;
    const docW = docWidth ?? (this.hub.doc.hasActiveDocument() ? this.hub.doc.getState().width : 0);
    const docH = docHeight ?? (this.hub.doc.hasActiveDocument() ? this.hub.doc.getState().height : 0);
    const { guide, startClientX, startClientY, startDocX, startDocY } =
      this.dragGuide;

    if (Math.hypot(e.clientX - startClientX, e.clientY - startClientY) >= 3) {
      this.dragGuide.moved = true;
    }

    const isAngled = isAngledGuide(guide);

    if (isAngled) {
      const rawDocX = (e.clientX - rect.left - panX) / zoom;
      const rawDocY = (e.clientY - rect.top - panY) / zoom;
      const currDocX = flipX ? docW - rawDocX : rawDocX;
      const currDocY = flipY ? docH - rawDocY : rawDocY;
      let nextX = this.dragGuide.origPos + (currDocX - startDocX);
      let nextY = this.dragGuide.origAnchorY + (currDocY - startDocY);
      if (e.shiftKey) {
        nextX = Math.round(nextX / this.snapStep) * this.snapStep;
        nextY = Math.round(nextY / this.snapStep) * this.snapStep;
      } else {
        nextX = Math.round(nextX);
        nextY = Math.round(nextY);
      }
      guide.pos = nextX;
      guide.anchorY = nextY;
    } else {
      const currDoc =
        guide.axis === "x"
          ? flipX
            ? docW - (e.clientX - rect.left - panX) / zoom
            : (e.clientX - rect.left - panX) / zoom
          : flipY
            ? docH - (e.clientY - rect.top - panY) / zoom
            : (e.clientY - rect.top - panY) / zoom;
      // Use drag delta for existing guides so grabbing a label flag never jumps the line
      const rawFloat = this.dragGuide.isNew
        ? currDoc
        : this.dragGuide.origPos +
          (currDoc - (guide.axis === "x" ? startDocX : startDocY));

      const snapped = e.shiftKey
        ? Math.round(rawFloat / this.snapStep) * this.snapStep
        : Math.round(rawFloat);

      guide.pos = snapped;
    }

    this.dragGuide.cursorX = e.clientX - rect.left;
    this.dragGuide.cursorY = e.clientY - rect.top;

    // Any guide (vertical, horizontal, or angled) is deleted when dropped onto either ruler
    const rulerOffset = this.visible ? RULER_SIZE : 0;
    const isLeftHanded = this.hub.handedness === "left";
    this.dragGuide.overRuler =
      (isLeftHanded
        ? e.clientX > rect.right - rulerOffset
        : e.clientX < rect.left + rulerOffset) ||
      e.clientY < rect.top + rulerOffset;

    this.emitGuides();
    this.scheduleRender();
  }

  private finishGuideDrag(): void {
    if (!this.dragGuide) return;
    const { guide, overRuler } = this.dragGuide;
    this.dragGuide = null;
    document.body.style.cursor = "";

    if (!overRuler) {
      this.guides.push(guide);
      if (!this.guidesVisible) {
        this.guidesVisible = true;
        this.syncGuidesButton();
      }
    }

    this.persistToDocument();
    this.syncClearButton();
    this.emitGuides();
    this.scheduleRender();
  }

  private openGuideContextMenu(
    guideId: string,
    clientX: number,
    clientY: number
  ): void {
    this.closeGuideContextMenu();
    const guide = this.guides.find((g) => g.id === guideId);
    if (!guide) return;

    const menu = document.createElement("div");
    menu.className = "pryma-guide-menu";
    menu.addEventListener("pointerdown", (e) => e.stopPropagation());

    const title = document.createElement("div");
    title.className = "pryma-ruler-popover-title";
    title.textContent = "Guide Settings";

    const nameLabel = document.createElement("div");
    nameLabel.className = "pryma-ruler-popover-label";
    nameLabel.textContent = "Name";

    const nameInput = document.createElement("input");
    nameInput.type = "text";
    nameInput.className = "pryma-guide-label-input";
    nameInput.placeholder = "Guide label…";
    nameInput.maxLength = 40;
    nameInput.value = guide.label ?? "";
    nameInput.title = "Optional name shown as a flag outside the canvas";
    nameInput.addEventListener("input", () => {
      const trimmed = nameInput.value.trim();
      if (trimmed.length > 0) {
        guide.label = trimmed;
      } else {
        delete guide.label;
      }
      this.commitGuideUpdate();
    });
    nameInput.addEventListener("keydown", (e) => {
      e.stopPropagation();
      if (e.key === "Enter" || e.key === "Escape") {
        this.closeGuideContextMenu();
      }
    });

    // Pixel-art angle selector canvas
    const angleHeader = document.createElement("div");
    angleHeader.className = "pryma-guide-menu-row-between";
    const angleLabel = document.createElement("span");
    angleLabel.className = "pryma-ruler-popover-label";
    angleLabel.textContent = "Angle / Slope";

    const angleReadout = document.createElement("span");
    angleReadout.className = "pryma-guide-angle-readout";
    angleHeader.append(angleLabel, angleReadout);

    const pickerCanvas = document.createElement("canvas");
    pickerCanvas.className = "pryma-guide-angle-canvas";
    const pickerW = 224;
    const pickerH = 168;
    const dpr = window.devicePixelRatio || 1;
    pickerCanvas.width = Math.round(pickerW * dpr);
    pickerCanvas.height = Math.round(pickerH * dpr);
    const pickerCtx = pickerCanvas.getContext("2d");

    let hoveredOptionId: string | null = null;

    const getActiveOptionId = (): string => {
      if (
        guide.angleDeg === undefined ||
        guide.angleDeg === 0 ||
        guide.angleDeg === 90
      ) {
        if (guide.angleDeg === 90 || (guide.angleDeg === undefined && guide.axis === "x")) {
          return "vert";
        }
        return "horiz";
      }
      for (const opt of ANGLE_VISUAL_OPTIONS) {
        if (
          opt.angleDeg !== undefined &&
          Math.abs(guide.angleDeg - opt.angleDeg) < 0.05
        ) {
          return opt.id;
        }
      }
      return "";
    };

    const drawPixelRay = (
      ctx: CanvasRenderingContext2D,
      cx: number,
      cy: number,
      dx: number,
      dy: number,
      color: string
    ) => {
      const cell = 3;
      const len = Math.hypot(dx, dy);
      const radiusCells = 24;
      const stepsX = Math.round((dx / len) * radiusCells);
      const stepsY = Math.round((dy / len) * radiusCells);

      let x0 = cx - stepsX;
      let y0 = cy - stepsY;
      const x1 = cx + stepsX;
      const y1 = cy + stepsY;

      const adx = Math.abs(x1 - x0);
      const ady = Math.abs(y1 - y0);
      const sx = x0 < x1 ? 1 : -1;
      const sy = y0 < y1 ? 1 : -1;
      let err = adx - ady;

      ctx.fillStyle = color;
      while (true) {
        ctx.fillRect(x0 * cell, y0 * cell, cell, cell);
        if (x0 === x1 && y0 === y1) break;
        const e2 = 2 * err;
        if (e2 > -ady) {
          err -= ady;
          x0 += sx;
        }
        if (e2 < adx) {
          err += adx;
          y0 += sy;
        }
      }
    };

    const renderAnglePicker = () => {
      if (!pickerCtx) return;
      const activeId = getActiveOptionId();
      const activeOpt = ANGLE_VISUAL_OPTIONS.find((o) => o.id === activeId);
      const hoverOpt = hoveredOptionId
        ? ANGLE_VISUAL_OPTIONS.find((o) => o.id === hoveredOptionId)
        : null;
      angleReadout.textContent = (hoverOpt ?? activeOpt)?.label ?? "";

      const ctx = pickerCtx;
      ctx.save();
      ctx.scale(dpr, dpr);
      ctx.fillStyle = "#18181c";
      ctx.fillRect(0, 0, pickerW, pickerH);

      const cx = Math.floor(pickerW / 3 / 2);
      const cy = Math.floor(pickerH / 3 / 2);

      // Draw inactive lines first, then active, then hovered on top
      for (const opt of ANGLE_VISUAL_OPTIONS) {
        if (opt.id === activeId || opt.id === hoveredOptionId) continue;
        drawPixelRay(ctx, cx, cy, opt.dx, opt.dy, "#4b4b58");
      }
      if (activeOpt && activeOpt.id !== hoveredOptionId) {
        drawPixelRay(ctx, cx, cy, activeOpt.dx, activeOpt.dy, "#4f8ff7");
      }
      if (hoverOpt) {
        drawPixelRay(ctx, cx, cy, hoverOpt.dx, hoverOpt.dy, "#facc15");
      }

      // Center pivot dot
      ctx.fillStyle = "#e4e4e7";
      ctx.fillRect(cx * 3, cy * 3, 3, 3);
      ctx.restore();
    };

    const pickAngleAt = (clientXPos: number, clientYPos: number): AngleVisualOption | null => {
      const rect = pickerCanvas.getBoundingClientRect();
      const mx = clientXPos - rect.left;
      const my = clientYPos - rect.top;
      const centerX = Math.floor(pickerW / 3 / 2) * 3 + 1.5;
      const centerY = Math.floor(pickerH / 3 / 2) * 3 + 1.5;

      let best: AngleVisualOption | null = null;
      let bestDist = 11;
      for (const opt of ANGLE_VISUAL_OPTIONS) {
        const len = Math.hypot(opt.dx, opt.dy);
        const ux = opt.dx / len;
        const uy = opt.dy / len;
        const dist = Math.abs((mx - centerX) * uy - (my - centerY) * ux);
        if (dist < bestDist) {
          bestDist = dist;
          best = opt;
        }
      }
      return best;
    };

    pickerCanvas.addEventListener("pointermove", (e) => {
      const hit = pickAngleAt(e.clientX, e.clientY);
      const nextId = hit ? hit.id : null;
      if (nextId !== hoveredOptionId) {
        hoveredOptionId = nextId;
        pickerCanvas.style.cursor = hit
          ? resolveCursorForHandedness(
              CURSOR_POINTER,
              this.hub.handedness === "left"
            )
          : "default";
        renderAnglePicker();
      }
    });

    pickerCanvas.addEventListener("pointerleave", () => {
      if (hoveredOptionId !== null) {
        hoveredOptionId = null;
        renderAnglePicker();
      }
    });

    pickerCanvas.addEventListener("click", (e) => {
      const hit = pickAngleAt(e.clientX, e.clientY);
      if (!hit) return;

      if (hit.angleDeg === undefined) {
        if (hit.axis === "y") {
          guide.axis = "y";
          if (guide.anchorY !== undefined) guide.pos = guide.anchorY;
        } else {
          guide.axis = "x";
        }
        delete guide.angleDeg;
        delete guide.anchorY;
      } else {
        const doc = this.hub.doc.getState();
        if (guide.anchorY === undefined) {
          if (guide.axis === "y") {
            guide.anchorY = guide.pos;
            guide.pos = Math.round(doc.width / 2);
          } else {
            guide.anchorY = Math.round(doc.height / 2);
          }
        }
        guide.angleDeg = hit.angleDeg;
      }

      this.commitGuideUpdate();
      renderAnglePicker();
    });

    // Style
    const styleLabel = document.createElement("div");
    styleLabel.className = "pryma-ruler-popover-label";
    styleLabel.textContent = "Style";

    const styleRow = document.createElement("div");
    styleRow.className = "pryma-guide-style-grid";
    const styleOpts: Array<{ value: GuideLineStyle | undefined; label: string }> = [
      { value: undefined, label: "Default" },
      { value: "solid", label: "Line" },
      { value: "dotted", label: "Dotted" },
      { value: "dashed", label: "Dashed" },
    ];
    const styleBtns: Array<{
      value: GuideLineStyle | undefined;
      btn: HTMLButtonElement;
    }> = [];
    for (const opt of styleOpts) {
      const btn = document.createElement("button");
      btn.type = "button";
      btn.className = "pryma-btn-compact";
      btn.textContent = opt.label;
      btn.addEventListener("click", () => {
        if (opt.value === undefined) {
          delete guide.style;
        } else {
          guide.style = opt.value;
        }
        this.commitGuideUpdate();
        syncMenuState();
      });
      styleBtns.push({ value: opt.value, btn });
      styleRow.appendChild(btn);
    }

    // Color
    const colorLabel = document.createElement("div");
    colorLabel.className = "pryma-ruler-popover-label";
    colorLabel.textContent = "Color";

    const colorRow = document.createElement("div");
    colorRow.className = "pryma-ruler-color-grid";

    const colorDots: HTMLButtonElement[] = [];
    for (const hex of getGuideColors()) {
      const dot = document.createElement("button");
      dot.type = "button";
      dot.className = "pryma-ruler-color-dot";
      dot.dataset.color = hex;
      dot.style.backgroundColor = hex;
      dot.title = hex;
      dot.addEventListener("click", () => {
        guide.color = hex;
        this.commitGuideUpdate();
        syncMenuState();
      });
      colorDots.push(dot);
      colorRow.appendChild(dot);
    }

    const autoColorBtn = document.createElement("button");
    autoColorBtn.type = "button";
    autoColorBtn.className = "pryma-btn-compact";
    autoColorBtn.style.gridColumn = "1 / -1";
    autoColorBtn.style.width = "100%";
    autoColorBtn.textContent = "Default Color";
    autoColorBtn.title = "Inherit ruler default color";
    autoColorBtn.addEventListener("click", () => {
      delete guide.color;
      this.commitGuideUpdate();
      syncMenuState();
    });
    colorRow.appendChild(autoColorBtn);

    const syncMenuState = () => {
      renderAnglePicker();

      for (const item of styleBtns) {
        item.btn.classList.toggle("is-active", guide.style === item.value);
      }

      const effective = (guide.color ?? this.guideColor).toLowerCase();
      for (const dot of colorDots) {
        dot.classList.toggle(
          "is-selected",
          guide.color !== undefined && dot.dataset.color?.toLowerCase() === effective
        );
      }
      autoColorBtn.classList.toggle("is-active", guide.color === undefined);
    };

    syncMenuState();

    // Delete button
    const deleteBtn = document.createElement("button");
    deleteBtn.type = "button";
    deleteBtn.className = "pryma-btn-compact pryma-guide-delete-btn";
    deleteBtn.textContent = "Delete Guide";
    deleteBtn.addEventListener("click", () => {
      this.guides = this.guides.filter((g) => g.id !== guide.id);
      this.closeGuideContextMenu();
      this.commitGuideUpdate();
    });

    menu.append(
      title,
      nameLabel,
      nameInput,
      angleHeader,
      pickerCanvas,
      styleLabel,
      styleRow,
      colorLabel,
      colorRow,
      deleteBtn
    );

    document.body.appendChild(menu);
    const rect = menu.getBoundingClientRect();
    const left = Math.min(clientX, window.innerWidth - rect.width - 8);
    const top = Math.min(clientY, window.innerHeight - rect.height - 8);
    menu.style.left = `${Math.max(8, left)}px`;
    menu.style.top = `${Math.max(8, top)}px`;

    const onOutside = (e: PointerEvent) => {
      if (e.target instanceof Node && !menu.contains(e.target)) {
        this.closeGuideContextMenu();
      }
    };
    this.guideMenuOutsideHandler = onOutside;
    window.addEventListener("pointerdown", onOutside, true);
    this.guideContextMenu = menu;
  }

  private closeGuideContextMenu(): void {
    if (this.guideMenuOutsideHandler) {
      window.removeEventListener("pointerdown", this.guideMenuOutsideHandler, true);
      this.guideMenuOutsideHandler = null;
    }
    if (this.guideContextMenu) {
      this.guideContextMenu.remove();
      this.guideContextMenu = null;
    }
  }

  private syncUnitCorner(): void {
    if (!this.cornerEl) return;
    if (this.unit === "percent") {
      this.cornerEl.textContent = "%";
      this.cornerEl.title = "Rulers unit: Percent (%) — right-click to change";
    } else {
      this.cornerEl.textContent = "px";
      this.cornerEl.title = "Rulers unit: Pixels (px) — right-click to change";
    }
  }

  private setUnit(next: RulerUnit): void {
    if (this.unit === next) return;
    this.unit = next;
    this.syncUnitCorner();
    this.persistToDocument();
    this.scheduleRender();
  }

  private openRulerContextMenu(
    axis: "x" | "y" | null,
    clientX: number,
    clientY: number
  ): void {
    this.closeGuideContextMenu();

    const menu = document.createElement("div");
    menu.className = "pryma-guide-menu";
    menu.addEventListener("pointerdown", (e) => e.stopPropagation());

    const title = document.createElement("div");
    title.className = "pryma-ruler-popover-title";
    title.textContent = "Ruler & Guides";

    const unitLabel = document.createElement("div");
    unitLabel.className = "pryma-ruler-popover-label";
    unitLabel.textContent = "Units";

    const unitRow = document.createElement("div");
    unitRow.className = "pryma-guide-style-grid";

    const pxBtn = document.createElement("button");
    pxBtn.type = "button";
    pxBtn.className = "pryma-btn-compact";
    pxBtn.textContent = "Pixels (px)";

    const pctBtn = document.createElement("button");
    pctBtn.type = "button";
    pctBtn.className = "pryma-btn-compact";
    pctBtn.textContent = "Percent (%)";

    unitRow.append(pxBtn, pctBtn);
    menu.append(title, unitLabel, unitRow);

    const syncUnitBtns = () => {
      pxBtn.classList.toggle("is-active", this.unit === "px");
      pctBtn.classList.toggle("is-active", this.unit === "percent");
    };
    syncUnitBtns();

    if (axis !== null) {
      const docState = this.hub.doc.getState();
      const docSize = Math.max(1, axis === "x" ? docState.width : docState.height);
      const rect = this.hub.ui.viewport.getBoundingClientRect();
      const rawDocPx =
        axis === "x"
          ? (clientX - rect.left - this.transform.panX) / this.transform.zoom
          : (clientY - rect.top - this.transform.panY) / this.transform.zoom;
      let currentPx = Math.round(rawDocPx);

      const addLabel = document.createElement("div");
      addLabel.className = "pryma-ruler-popover-label";
      addLabel.textContent =
        axis === "x" ? "Add Vertical Guide" : "Add Horizontal Guide";

      const inputRow = document.createElement("div");
      inputRow.className = "pryma-guide-menu-row-between";
      inputRow.style.gap = "6px";

      const posInput = document.createElement("input");
      posInput.type = "number";
      posInput.className = "pryma-guide-label-input";
      posInput.style.flex = "1";

      const unitSuffix = document.createElement("span");
      unitSuffix.className = "pryma-guide-angle-readout";

      const addBtn = document.createElement("button");
      addBtn.type = "button";
      addBtn.className = "pryma-btn-compact is-active";
      addBtn.textContent = "Add";

      const syncInputFromPx = () => {
        if (this.unit === "percent") {
          posInput.step = "0.5";
          posInput.value = String(Math.round((currentPx / docSize) * 1000) / 10);
          unitSuffix.textContent = "%";
        } else {
          posInput.step = "1";
          posInput.value = String(Math.round(currentPx));
          unitSuffix.textContent = "px";
        }
      };

      const readPxFromInput = (): number | null => {
        const val = Number(posInput.value);
        if (!Number.isFinite(val)) return null;
        if (this.unit === "percent") {
          return Math.round(((val / 100) * docSize) * 100) / 100;
        }
        return Math.round(val);
      };

      const commitAddGuide = () => {
        const pxPos = readPxFromInput();
        if (pxPos === null) return;
        this.guides.push({
          id: crypto.randomUUID(),
          axis,
          pos: pxPos,
        });
        if (!this.guidesVisible) {
          this.guidesVisible = true;
          this.syncVisibility();
        }
        this.commitGuideUpdate();
        this.closeGuideContextMenu();
      };

      posInput.addEventListener("input", () => {
        const parsed = readPxFromInput();
        if (parsed !== null) currentPx = parsed;
      });
      posInput.addEventListener("keydown", (e) => {
        e.stopPropagation();
        if (e.key === "Enter") {
          commitAddGuide();
        } else if (e.key === "Escape") {
          this.closeGuideContextMenu();
        }
      });
      addBtn.addEventListener("click", commitAddGuide);

      pxBtn.addEventListener("click", () => {
        const parsed = readPxFromInput();
        if (parsed !== null) currentPx = parsed;
        this.setUnit("px");
        syncUnitBtns();
        syncInputFromPx();
      });
      pctBtn.addEventListener("click", () => {
        const parsed = readPxFromInput();
        if (parsed !== null) currentPx = parsed;
        this.setUnit("percent");
        syncUnitBtns();
        syncInputFromPx();
      });

      syncInputFromPx();
      inputRow.append(posInput, unitSuffix, addBtn);
      menu.append(addLabel, inputRow);
    } else {
      pxBtn.addEventListener("click", () => {
        this.setUnit("px");
        syncUnitBtns();
      });
      pctBtn.addEventListener("click", () => {
        this.setUnit("percent");
        syncUnitBtns();
      });
    }

    document.body.appendChild(menu);
    const menuRect = menu.getBoundingClientRect();
    const left = Math.min(clientX, window.innerWidth - menuRect.width - 8);
    const top = Math.min(clientY, window.innerHeight - menuRect.height - 8);
    menu.style.left = `${Math.max(8, left)}px`;
    menu.style.top = `${Math.max(8, top)}px`;

    const onOutside = (e: PointerEvent) => {
      if (e.target instanceof Node && !menu.contains(e.target)) {
        this.closeGuideContextMenu();
      }
    };
    this.guideMenuOutsideHandler = onOutside;
    window.addEventListener("pointerdown", onOutside, true);
    this.guideContextMenu = menu;
  }

  private commitGuideUpdate(): void {
    this.persistToDocument();
    this.syncClearButton();
    this.emitGuides();
    this.scheduleRender();
  }

  private emitGuides(): void {
    const preview: GuideLine | null =
      this.dragGuide && !this.dragGuide.overRuler
        ? { ...this.dragGuide.guide }
        : null;

    const previewCursor =
      this.dragGuide && !this.dragGuide.overRuler
        ? { x: this.dragGuide.cursorX, y: this.dragGuide.cursorY }
        : null;

    this.hub.events.emit("guides:changed", {
      guides: [...this.guides],
      preview,
      previewCursor,
      visible: this.guidesVisible,
      color: this.guideColor,
      style: this.guideStyle,
      opacity: this.guideOpacity,
    });
  }

  private syncVisibility(): void {
    const display = this.visible ? "block" : "none";
    this.cornerEl.style.display = this.visible ? "flex" : "none";
    this.topCanvas.style.display = display;
    this.leftCanvas.style.display = display;
    this.showRulersSwitch.setChecked(this.visible);
    this.hub.ui.viewport.classList.toggle("pryma-has-rulers", this.visible);

    const topOffset = this.visible ? RULER_SIZE + 8 : 8;
    const isLeftHanded = this.hub.handedness === "left";
    this.settingsBtn.style.top = `${topOffset}px`;
    if (isLeftHanded) {
      this.settingsBtn.style.left = "auto";
      this.settingsBtn.style.right = `${topOffset}px`;
    } else {
      this.settingsBtn.style.left = `${topOffset}px`;
      this.settingsBtn.style.right = "auto";
    }
    if (this.popoverOpen) {
      this.positionPopover();
    }

    this.syncGuidesButton();
    this.syncClearButton();
  }

  private syncGuidesButton(): void {
    this.showGuidesSwitch.setChecked(this.guidesVisible);
  }

  private syncClearButton(): void {
    const count = this.guides.length;
    this.clearGuidesBtn.disabled = count === 0;
    this.clearGuidesBtn.textContent =
      count > 0 ? `Clear All Guides (${count})` : "Clear All Guides";
  }

  private scheduleRender(): void {
    if (!this.visible || this.rafId !== 0) return;
    this.rafId = requestAnimationFrame(() => {
      this.rafId = 0;
      this.render();
    });
  }

  private render(): void {
    if (!this.visible) return;
    const { viewWidth, viewHeight, panX, panY, zoom } = this.transform;
    if (viewWidth <= RULER_SIZE || viewHeight <= RULER_SIZE) return;

    const dpr = window.devicePixelRatio || 1;
    const isLeftHanded = this.hub.handedness === "left";
    this.renderHorizontalRuler(
      viewWidth - RULER_SIZE,
      isLeftHanded ? panX : panX - RULER_SIZE,
      zoom,
      dpr
    );
    this.renderVerticalRuler(
      viewHeight - RULER_SIZE,
      panY - RULER_SIZE,
      zoom,
      dpr,
      isLeftHanded
    );
  }

  private renderHorizontalRuler(
    width: number,
    offsetPanX: number,
    zoom: number,
    dpr: number
  ): void {
    const targetW = Math.round(width * dpr);
    const targetH = Math.round(RULER_SIZE * dpr);
    if (this.topCanvas.width !== targetW || this.topCanvas.height !== targetH) {
      this.topCanvas.width = targetW;
      this.topCanvas.height = targetH;
    }

    const ctx = this.topCtx;
    ctx.save();
    ctx.scale(dpr, dpr);

    ctx.fillStyle = "#202026";
    ctx.fillRect(0, 0, width, RULER_SIZE);

    const docState = this.hub.doc.getState();
    const docWidth = Math.max(1, docState.width);
    const flipX = Boolean(this.transform.flipX);
    const docToRulerX = (px: number) =>
      offsetPanX + (flipX ? docWidth - px : px) * zoom;

    ctx.strokeStyle = "#4b4b57";
    ctx.fillStyle = "#9ca3af";
    ctx.font = "10px -apple-system, BlinkMacSystemFont, sans-serif";
    ctx.textBaseline = "top";
    ctx.lineWidth = 1;

    ctx.beginPath();
    if (this.unit === "percent") {
      const majorPct = this.pickMajorPercentStep(zoom, docWidth);
      const minorPct = majorPct >= 5 ? majorPct / 5 : majorPct === 2 ? 1 : 0.5;
      const boundA = (-offsetPanX / zoom / docWidth) * 100;
      const boundB = ((width - offsetPanX) / zoom / docWidth) * 100;
      const minPct = flipX ? 100 - boundB : boundA;
      const maxPct = flipX ? 100 - boundA : boundB;
      const startPct = Math.floor(minPct / minorPct) * minorPct;
      const endPct = Math.ceil(maxPct);
      for (let pct = startPct; pct <= endPct + 1e-6; pct += minorPct) {
        const roundedPct = Math.round(pct * 100) / 100;
        const px = (roundedPct / 100) * docWidth;
        const sx = Math.round(docToRulerX(px)) + 0.5;
        if (sx < 0 || sx > width) continue;
        const isMajor = Math.abs(roundedPct % majorPct) < 1e-4;
        ctx.moveTo(sx, isMajor ? 2 : RULER_SIZE - 5);
        ctx.lineTo(sx, RULER_SIZE);
        if (isMajor) {
          ctx.fillText(`${Math.round(roundedPct)}%`, sx + 3, 2);
        }
      }
    } else {
      const majorStep = this.pickMajorStep(zoom);
      const minorStep = majorStep >= 5 ? majorStep / 5 : 1;
      const boundA = -offsetPanX / zoom;
      const boundB = (width - offsetPanX) / zoom;
      const minDoc = flipX ? docWidth - boundB : boundA;
      const maxDoc = flipX ? docWidth - boundA : boundB;
      const startDoc = Math.floor(minDoc / minorStep) * minorStep;
      const endDoc = Math.ceil(maxDoc);

      for (let px = startDoc; px <= endDoc; px += minorStep) {
        const sx = Math.round(docToRulerX(px)) + 0.5;
        if (sx < 0 || sx > width) continue;
        const isMajor = px % majorStep === 0;
        ctx.moveTo(sx, isMajor ? 2 : RULER_SIZE - 5);
        ctx.lineTo(sx, RULER_SIZE);
        if (isMajor) {
          ctx.fillText(String(px), sx + 3, 2);
        }
      }
    }
    ctx.stroke();

    // Guide markers on top ruler
    for (const g of this.guides) {
      if (g.angleDeg !== undefined && g.angleDeg !== 0 && g.angleDeg !== 90) {
        continue;
      }
      if (g.axis !== "x") continue;
      ctx.fillStyle = resolveUiColor(g.color ?? this.guideColor);
      const gx = Math.round(docToRulerX(g.pos));
      ctx.fillRect(gx - 1, RULER_SIZE - 5, 3, 5);
    }

    // Cursor indicator
    if (this.cursor.inViewport) {
      const cx = Math.round(docToRulerX(this.cursor.x + 0.5)) + 0.5;
      ctx.strokeStyle = "#4f8ff7";
      ctx.beginPath();
      ctx.moveTo(cx, 0);
      ctx.lineTo(cx, RULER_SIZE);
      ctx.stroke();
    }

    ctx.strokeStyle = "#32323a";
    ctx.beginPath();
    ctx.moveTo(0, RULER_SIZE - 0.5);
    ctx.lineTo(width, RULER_SIZE - 0.5);
    ctx.stroke();

    ctx.restore();
  }

  private renderVerticalRuler(
    height: number,
    offsetPanY: number,
    zoom: number,
    dpr: number,
    isLeftHanded: boolean
  ): void {
    const targetW = Math.round(RULER_SIZE * dpr);
    const targetH = Math.round(height * dpr);
    if (this.leftCanvas.width !== targetW || this.leftCanvas.height !== targetH) {
      this.leftCanvas.width = targetW;
      this.leftCanvas.height = targetH;
    }

    const ctx = this.leftCtx;
    ctx.save();
    ctx.scale(dpr, dpr);

    ctx.fillStyle = "#202026";
    ctx.fillRect(0, 0, RULER_SIZE, height);

    const docState = this.hub.doc.getState();
    const docHeight = Math.max(1, docState.height);
    const flipY = Boolean(this.transform.flipY);
    const docToRulerY = (py: number) =>
      offsetPanY + (flipY ? docHeight - py : py) * zoom;

    ctx.strokeStyle = "#4b4b57";
    ctx.fillStyle = "#9ca3af";
    ctx.font = "10px -apple-system, BlinkMacSystemFont, sans-serif";
    ctx.textBaseline = "top";
    ctx.lineWidth = 1;

    const tickEdgeX = isLeftHanded ? 0 : RULER_SIZE;
    const majorTickEndX = isLeftHanded ? RULER_SIZE - 2 : 2;
    const minorTickEndX = isLeftHanded ? 5 : RULER_SIZE - 5;
    const labelX = isLeftHanded ? 6 : 2;

    ctx.beginPath();
    if (this.unit === "percent") {
      const majorPct = this.pickMajorPercentStep(zoom, docHeight);
      const minorPct = majorPct >= 5 ? majorPct / 5 : majorPct === 2 ? 1 : 0.5;
      const boundA = (-offsetPanY / zoom / docHeight) * 100;
      const boundB = ((height - offsetPanY) / zoom / docHeight) * 100;
      const minPct = flipY ? 100 - boundB : boundA;
      const maxPct = flipY ? 100 - boundA : boundB;
      const startPct = Math.floor(minPct / minorPct) * minorPct;
      const endPct = Math.ceil(maxPct);
      for (let pct = startPct; pct <= endPct + 1e-6; pct += minorPct) {
        const roundedPct = Math.round(pct * 100) / 100;
        const py = (roundedPct / 100) * docHeight;
        const sy = Math.round(docToRulerY(py)) + 0.5;
        if (sy < 0 || sy > height) continue;
        const isMajor = Math.abs(roundedPct % majorPct) < 1e-4;
        ctx.moveTo(isMajor ? majorTickEndX : minorTickEndX, sy);
        ctx.lineTo(tickEdgeX, sy);
        if (isMajor) {
          ctx.save();
          ctx.translate(labelX, sy + 3);
          ctx.rotate(-Math.PI / 2);
          ctx.textAlign = "right";
          ctx.fillText(`${Math.round(roundedPct)}%`, 0, 0);
          ctx.restore();
        }
      }
    } else {
      const majorStep = this.pickMajorStep(zoom);
      const minorStep = majorStep >= 5 ? majorStep / 5 : 1;
      const boundA = -offsetPanY / zoom;
      const boundB = (height - offsetPanY) / zoom;
      const minDoc = flipY ? docHeight - boundB : boundA;
      const maxDoc = flipY ? docHeight - boundA : boundB;
      const startDoc = Math.floor(minDoc / minorStep) * minorStep;
      const endDoc = Math.ceil(maxDoc);

      for (let py = startDoc; py <= endDoc; py += minorStep) {
        const sy = Math.round(docToRulerY(py)) + 0.5;
        if (sy < 0 || sy > height) continue;
        const isMajor = py % majorStep === 0;
        ctx.moveTo(isMajor ? majorTickEndX : minorTickEndX, sy);
        ctx.lineTo(tickEdgeX, sy);
        if (isMajor) {
          ctx.save();
          ctx.translate(labelX, sy + 3);
          ctx.rotate(-Math.PI / 2);
          ctx.textAlign = "right";
          ctx.fillText(String(py), 0, 0);
          ctx.restore();
        }
      }
    }
    ctx.stroke();

    // Guide markers on vertical ruler
    const markerX = isLeftHanded ? 0 : RULER_SIZE - 5;
    for (const g of this.guides) {
      if (g.angleDeg !== undefined && g.angleDeg !== 0 && g.angleDeg !== 90) {
        continue;
      }
      if (g.axis !== "y") continue;
      ctx.fillStyle = resolveUiColor(g.color ?? this.guideColor);
      const gy = Math.round(docToRulerY(g.pos));
      ctx.fillRect(markerX, gy - 1, 5, 3);
    }

    // Cursor indicator
    if (this.cursor.inViewport) {
      const cy = Math.round(docToRulerY(this.cursor.y + 0.5)) + 0.5;
      ctx.strokeStyle = "#4f8ff7";
      ctx.beginPath();
      ctx.moveTo(0, cy);
      ctx.lineTo(RULER_SIZE, cy);
      ctx.stroke();
    }

    const borderX = isLeftHanded ? 0.5 : RULER_SIZE - 0.5;
    ctx.strokeStyle = "#32323a";
    ctx.beginPath();
    ctx.moveTo(borderX, 0);
    ctx.lineTo(borderX, height);
    ctx.stroke();

    ctx.restore();
  }

  private pickMajorStep(zoom: number): number {
    for (const step of TICK_STEPS) {
      if (step * zoom >= 42) return step;
    }
    return TICK_STEPS[TICK_STEPS.length - 1];
  }

  private pickMajorPercentStep(zoom: number, docSize: number): number {
    for (const pct of PERCENT_TICK_STEPS) {
      if ((pct / 100) * docSize * zoom >= 48) return pct;
    }
    return PERCENT_TICK_STEPS[PERCENT_TICK_STEPS.length - 1];
  }
}
