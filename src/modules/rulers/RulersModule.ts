import {
  attachLabelScrub,
  createToggleSwitch,
  CURSOR_EW_RESIZE,
  CURSOR_MOVE,
  CURSOR_NS_RESIZE,
  CURSOR_POINTER,
  getGuideColors,
  resolveUiColor,
  type GuideLine,
  type GuideLineStyle,
  type PixelGridMode,
  type PrymaHub,
  type PrymaModule,
  type ToggleSwitchHandle,
  type ToolId,
  type ViewportTransform,
} from "../../core";

const RULER_SIZE = 18;
const SNAP_PRESETS = [2, 5, 10, 16, 32];
const TICK_STEPS = [1, 2, 5, 10, 20, 50, 100, 200, 500, 1000];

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

const RULER_ICON_SVG = `<svg xmlns="http://www.w3.org/2000/svg" width="24" height="24" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.75" stroke-linecap="round" stroke-linejoin="round"><path d="M17 3l4 4l-14 14l-4 -4l14 -14" /><path d="M16 7l-1.5 -1.5" /><path d="M13 10l-1.5 -1.5" /><path d="M10 13l-1.5 -1.5" /><path d="M7 16l-1.5 -1.5" /></svg>`;

interface DragGuideState {
  guide: GuideLine;
  isNew: boolean;
  overRuler: boolean;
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
  private popoverOpen = false;

  private visible = true;
  private guidesVisible = true;
  private snapStep = 5;
  private guideColor = "#38bdf8";
  private guideStyle: GuideLineStyle = "solid";
  private guideOpacity = 85;
  private activeTool: ToolId = "pencil";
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
  private guideContextMenu: HTMLElement | null = null;
  private guideMenuOutsideHandler: ((e: PointerEvent) => void) | null = null;
  private rafId = 0;
  private readonly unsubscribers: Array<() => void> = [];

  init(hub: PrymaHub): void {
    this.hub = hub;
    this.mountRulers();
    this.mountFloatingWidget();
    this.bindEvents();
    this.loadFromDocument();
  }

  dispose(): void {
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
    this.settingsBtn.innerHTML = RULER_ICON_SVG;
    this.settingsBtn.title = "Ruler & Guide Settings";
    this.settingsBtn.setAttribute("aria-label", "Ruler & Guide Settings");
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

    const form = document.createElement("div");
    form.className = "pryma-modal-form";
    form.append(rulersBlock, gridBlock, guidesBlock);

    this.popoverEl.append(title, form);

    this.hub.ui.viewport.append(this.settingsBtn, this.popoverEl);
    this.syncSnapButtons();
    this.syncStyleButtons();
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
    this.gridMode = rulers.pixelGridMode;
    this.snapStep = rulers.snapStep;
    this.snapInput.value = String(rulers.snapStep);
    this.guideColor = rulers.guideColor;
    this.syncGuideColorSwatches();
    this.guideStyle = rulers.guideStyle;
    this.guideOpacity = rulers.guideOpacity;
    this.guideOpacityInput.value = String(rulers.guideOpacity);
    this.guides = rulers.guides.map((g) => ({ ...g }));
    this.syncGridButtons();
    this.hub.events.emit("viewport:grid-mode", { mode: this.gridMode });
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
      pixelGridMode: this.gridMode,
      snapStep: this.snapStep,
      guideColor: this.guideColor,
      guideStyle: this.guideStyle,
      guideOpacity: this.guideOpacity,
      guides: this.guides,
    });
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

  private setPopoverOpen(open: boolean): void {
    this.popoverOpen = open;
    this.popoverEl.style.display = open ? "flex" : "none";
    this.settingsBtn.classList.toggle("is-active", open);
  }

  private bindEvents(): void {
    const onKeyDown = (e: KeyboardEvent) => {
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
        if (this.isInputFocused(e.target)) return;
        e.preventDefault();
        this.setVisible(!this.visible);
        return;
      }

      if (this.hub.hotkeys.matches(e, "view.guides")) {
        if (this.isInputFocused(e.target)) return;
        e.preventDefault();
        this.setGuidesVisible(!this.guidesVisible);
      }
    };

    const onWindowPointerDown = (e: PointerEvent) => {
      if (!this.popoverOpen) return;
      const target = e.target;
      if (
        target instanceof Node &&
        !this.popoverEl.contains(target) &&
        !this.settingsBtn.contains(target)
      ) {
        this.setPopoverOpen(false);
      }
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

    const isViewportCanvasTarget = (target: EventTarget | null): boolean =>
      target instanceof HTMLCanvasElement &&
      target.parentElement === this.hub.ui.viewport &&
      !target.classList.contains("pryma-ruler");

    const onViewportCaptureDown = (e: PointerEvent) => {
      if (!this.guidesVisible || e.button !== 0 || this.activeTool !== "move") return;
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

    window.addEventListener("keydown", onKeyDown);
    window.addEventListener("pointerdown", onWindowPointerDown);
    window.addEventListener("pointermove", onWindowPointerMove);
    window.addEventListener("pointerup", onWindowPointerUp);
    this.topCanvas.addEventListener("pointerdown", onTopPointerDown);
    this.topCanvas.addEventListener("pointermove", onTopPointerMove);
    this.leftCanvas.addEventListener("pointerdown", onLeftPointerDown);
    this.leftCanvas.addEventListener("pointermove", onLeftPointerMove);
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

    this.unsubscribers.push(
      this.hub.events.on("settings:color-scheme-changed", () => {
        this.scheduleRender();
      }),
      () => {
        window.removeEventListener("keydown", onKeyDown);
        window.removeEventListener("pointerdown", onWindowPointerDown);
        window.removeEventListener("pointermove", onWindowPointerMove);
        window.removeEventListener("pointerup", onWindowPointerUp);
        this.topCanvas.removeEventListener("pointerdown", onTopPointerDown);
        this.topCanvas.removeEventListener("pointermove", onTopPointerMove);
        this.leftCanvas.removeEventListener("pointerdown", onLeftPointerDown);
        this.leftCanvas.removeEventListener("pointermove", onLeftPointerMove);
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
      this.hub.events.on("tool:changed", ({ toolId }) => {
        this.activeTool = toolId;
      }),
      this.hub.events.on("document:created", () => {
        this.loadFromDocument();
      })
    );
  }

  private findGuideNearScreen(
    axis: "x" | "y",
    clientCoord: number
  ): GuideLine | null {
    const rect = this.hub.ui.viewport.getBoundingClientRect();
    const { panX, panY, zoom } = this.transform;
    const threshold = 5;

    for (const g of this.guides) {
      if (g.angleDeg !== undefined && g.angleDeg !== 0 && g.angleDeg !== 90) {
        continue;
      }
      if (g.axis !== axis) continue;
      const screenCoord =
        axis === "x"
          ? rect.left + panX + g.pos * zoom
          : rect.top + panY + g.pos * zoom;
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
    const rect = this.hub.ui.viewport.getBoundingClientRect();
    const { panX, panY, zoom } = this.transform;
    const threshold = 5;

    for (const g of this.guides) {
      if (g.angleDeg !== undefined && g.angleDeg !== 0 && g.angleDeg !== 90) {
        const rad = (g.angleDeg * Math.PI) / 180;
        const ux = Math.cos(rad);
        const uy = Math.sin(rad);
        const sx = rect.left + panX + g.pos * zoom;
        const sy = rect.top + panY + (g.anchorY ?? 0) * zoom;
        const dist = Math.abs((clientX - sx) * uy - (clientY - sy) * ux);
        if (dist <= threshold) return g;
      } else if (g.axis === "x") {
        const sx = rect.left + panX + g.pos * zoom;
        if (Math.abs(clientX - sx) <= threshold) return g;
      } else {
        const sy = rect.top + panY + g.pos * zoom;
        if (Math.abs(clientY - sy) <= threshold) return g;
      }
    }
    return null;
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
    const { panX, panY, zoom } = this.transform;
    const startDocX = (e.clientX - rect.left - panX) / zoom;
    const startDocY = (e.clientY - rect.top - panY) / zoom;

    this.dragGuide = {
      guide,
      isNew,
      overRuler: isNew,
      startClientX: e.clientX,
      startClientY: e.clientY,
      startDocX,
      startDocY,
      origPos: guide.pos,
      origAnchorY: guide.anchorY ?? 0,
      moved: false,
    };

    const isAngled =
      guide.angleDeg !== undefined &&
      guide.angleDeg !== 0 &&
      guide.angleDeg !== 90;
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
    const { panX, panY, zoom } = this.transform;
    const { guide, startClientX, startClientY, startDocX, startDocY } =
      this.dragGuide;

    if (Math.hypot(e.clientX - startClientX, e.clientY - startClientY) >= 3) {
      this.dragGuide.moved = true;
    }

    const isAngled =
      guide.angleDeg !== undefined &&
      guide.angleDeg !== 0 &&
      guide.angleDeg !== 90;

    if (isAngled) {
      const currDocX = (e.clientX - rect.left - panX) / zoom;
      const currDocY = (e.clientY - rect.top - panY) / zoom;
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
      this.dragGuide.overRuler = false;
    } else {
      const rawFloat =
        guide.axis === "x"
          ? (e.clientX - rect.left - panX) / zoom
          : (e.clientY - rect.top - panY) / zoom;

      const snapped = e.shiftKey
        ? Math.round(rawFloat / this.snapStep) * this.snapStep
        : Math.round(rawFloat);

      const overRuler =
        guide.axis === "x"
          ? e.clientX < rect.left + RULER_SIZE
          : e.clientY < rect.top + RULER_SIZE;

      guide.pos = snapped;
      this.dragGuide.overRuler = overRuler;
    }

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
        pickerCanvas.style.cursor = hit ? CURSOR_POINTER : "default";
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

    this.hub.events.emit("guides:changed", {
      guides: [...this.guides],
      preview,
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

    const offset = this.visible ? RULER_SIZE + 8 : 8;
    this.settingsBtn.style.top = `${offset}px`;
    this.settingsBtn.style.left = `${offset}px`;
    this.popoverEl.style.top = `${offset + 38}px`;
    this.popoverEl.style.left = `${offset}px`;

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
    this.renderHorizontalRuler(
      viewWidth - RULER_SIZE,
      panX - RULER_SIZE,
      zoom,
      dpr
    );
    this.renderVerticalRuler(
      viewHeight - RULER_SIZE,
      panY - RULER_SIZE,
      zoom,
      dpr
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

    const majorStep = this.pickMajorStep(zoom);
    const minorStep = majorStep >= 5 ? majorStep / 5 : 1;

    const startDoc = Math.floor(-offsetPanX / zoom / minorStep) * minorStep;
    const endDoc = Math.ceil((width - offsetPanX) / zoom);

    ctx.strokeStyle = "#4b4b57";
    ctx.fillStyle = "#9ca3af";
    ctx.font = "10px -apple-system, BlinkMacSystemFont, sans-serif";
    ctx.textBaseline = "top";
    ctx.lineWidth = 1;

    ctx.beginPath();
    for (let px = startDoc; px <= endDoc; px += minorStep) {
      const sx = Math.round(offsetPanX + px * zoom) + 0.5;
      if (sx < 0 || sx > width) continue;
      const isMajor = px % majorStep === 0;
      ctx.moveTo(sx, isMajor ? 2 : RULER_SIZE - 5);
      ctx.lineTo(sx, RULER_SIZE);
      if (isMajor) {
        ctx.fillText(String(px), sx + 3, 2);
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
      const gx = Math.round(offsetPanX + g.pos * zoom);
      ctx.fillRect(gx - 1, RULER_SIZE - 5, 3, 5);
    }

    // Cursor indicator
    if (this.cursor.inViewport) {
      const cx = Math.round(offsetPanX + (this.cursor.x + 0.5) * zoom) + 0.5;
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
    dpr: number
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

    const majorStep = this.pickMajorStep(zoom);
    const minorStep = majorStep >= 5 ? majorStep / 5 : 1;

    const startDoc = Math.floor(-offsetPanY / zoom / minorStep) * minorStep;
    const endDoc = Math.ceil((height - offsetPanY) / zoom);

    ctx.strokeStyle = "#4b4b57";
    ctx.fillStyle = "#9ca3af";
    ctx.font = "10px -apple-system, BlinkMacSystemFont, sans-serif";
    ctx.textBaseline = "top";
    ctx.lineWidth = 1;

    ctx.beginPath();
    for (let py = startDoc; py <= endDoc; py += minorStep) {
      const sy = Math.round(offsetPanY + py * zoom) + 0.5;
      if (sy < 0 || sy > height) continue;
      const isMajor = py % majorStep === 0;
      ctx.moveTo(isMajor ? 2 : RULER_SIZE - 5, sy);
      ctx.lineTo(RULER_SIZE, sy);
      if (isMajor) {
        ctx.save();
        ctx.translate(2, sy + 3);
        ctx.rotate(-Math.PI / 2);
        ctx.textAlign = "right";
        ctx.fillText(String(py), 0, 0);
        ctx.restore();
      }
    }
    ctx.stroke();

    // Guide markers on left ruler
    for (const g of this.guides) {
      if (g.angleDeg !== undefined && g.angleDeg !== 0 && g.angleDeg !== 90) {
        continue;
      }
      if (g.axis !== "y") continue;
      ctx.fillStyle = resolveUiColor(g.color ?? this.guideColor);
      const gy = Math.round(offsetPanY + g.pos * zoom);
      ctx.fillRect(RULER_SIZE - 5, gy - 1, 5, 3);
    }

    // Cursor indicator
    if (this.cursor.inViewport) {
      const cy = Math.round(offsetPanY + (this.cursor.y + 0.5) * zoom) + 0.5;
      ctx.strokeStyle = "#4f8ff7";
      ctx.beginPath();
      ctx.moveTo(0, cy);
      ctx.lineTo(RULER_SIZE, cy);
      ctx.stroke();
    }

    ctx.strokeStyle = "#32323a";
    ctx.beginPath();
    ctx.moveTo(RULER_SIZE - 0.5, 0);
    ctx.lineTo(RULER_SIZE - 0.5, height);
    ctx.stroke();

    ctx.restore();
  }

  private pickMajorStep(zoom: number): number {
    for (const step of TICK_STEPS) {
      if (step * zoom >= 42) return step;
    }
    return TICK_STEPS[TICK_STEPS.length - 1];
  }

  private isInputFocused(target: EventTarget | null): boolean {
    if (!(target instanceof HTMLElement)) return false;
    const tag = target.tagName;
    return (
      tag === "INPUT" ||
      tag === "TEXTAREA" ||
      tag === "SELECT" ||
      target.isContentEditable
    );
  }
}
