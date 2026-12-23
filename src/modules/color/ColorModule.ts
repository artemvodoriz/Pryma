import {
  attachLabelScrub,
  getIconSvg,
  hexToPacked,
  isInputFocused,
  packedToHex,
  packRgba,
  setIcon,
  unpackRgba,
  type PackedColor,
  type PrymaHub,
  type PrymaModule,
} from "../../core";
import {
  clamp,
  getMaxOklchChroma,
  hslToRgb,
  oklchToRgb,
  rgbToCss,
  rgbToHsl,
  rgbToOklch,
  type HslColor,
  type OklchColor,
  type RgbColor,
} from "./colorMath";
import {
  openColorPickerModal,
  openCustomColorPickerModal,
} from "./ColorPickerModal";

type ColorTab = "rgb" | "hsl" | "oklch";

interface SliderRow {
  labelEl: HTMLElement;
  rangeEl: HTMLInputElement;
  numberEl: HTMLInputElement;
}

const PICKER_RECT_HEIGHT = 108;
const MAX_COLOR_HISTORY = 24;

/**
 * Color module: unified mode-aware 2D color picker (RGB / HSL / OKLCH) with
 * vertical mode tabs on the right, live gradient sliders, Primary/Secondary indicators,
 * HEX input, and single-row MRU color history.
 */
export class ColorModule implements PrymaModule {
  readonly id = "mod-color";

  private hub!: PrymaHub;
  private panelEl!: HTMLElement;

  private primarySwatch!: HTMLButtonElement;
  private secondarySwatch!: HTMLButtonElement;
  private viewportHudEl!: HTMLElement;
  private viewportPrimarySwatch!: HTMLButtonElement;
  private viewportSecondarySwatch!: HTMLButtonElement;
  private viewportPrimaryHexEl!: HTMLButtonElement;
  private viewportSecondaryHexEl!: HTMLButtonElement;
  private hexInput!: HTMLInputElement;

  private pickerCanvas!: HTMLCanvasElement;
  private pickerCtx!: CanvasRenderingContext2D;
  private readonly rectOffscreen = document.createElement("canvas");
  private readonly rectOffscreenCtx = this.rectOffscreen.getContext("2d")!;
  private rectOffscreenImage: ImageData | null = null;
  private lastRectCacheKey = "";
  private pickerResizeObserver: ResizeObserver | null = null;
  private isDraggingPicker = false;
  private rgbSliceAxis: "r" | "g" | "b" = "b";

  private activeTab: ColorTab = "oklch";
  private readonly tabButtons = new Map<ColorTab, HTMLButtonElement>();
  private readonly sliders: [SliderRow, SliderRow, SliderRow] = [] as unknown as [
    SliderRow,
    SliderRow,
    SliderRow,
  ];
  private activeSliderDrag = false;

  private historyGrid!: HTMLElement;
  private readonly colorHistory: PackedColor[] = [];

  private editingTarget: "primary" | "secondary" = "primary";
  private lastSyncedPacked: PackedColor = 0;

  // Preserved coordinates prevent hue/chroma loss at black/white extremes.
  private hsl: HslColor = { h: 0, s: 100, l: 0 };
  private oklch: OklchColor = { l: 0, c: 0.2, h: 0 };
  private rgb: RgbColor = { r: 0, g: 0, b: 0 };

  private readonly unsubscribers: Array<() => void> = [];

  init(hub: PrymaHub): void {
    this.hub = hub;
    this.mountRightPanel();
    this.mountViewportSwatches();
    this.seedInitialHistory();
    this.syncFromStore();
    this.bindEvents();
  }

  dispose(): void {
    this.pickerResizeObserver?.disconnect();
    this.pickerResizeObserver = null;
    for (const unsub of this.unsubscribers) {
      unsub();
    }
    this.unsubscribers.length = 0;
    this.panelEl.remove();
    this.viewportHudEl?.remove();
  }

  private mountViewportSwatches(): void {
    this.viewportHudEl = document.createElement("div");
    this.viewportHudEl.className = "pryma-viewport-color-hud";
    this.viewportHudEl.addEventListener("pointerdown", (e) => e.stopPropagation());

    this.viewportSecondarySwatch = document.createElement("button");
    this.viewportSecondarySwatch.type = "button";
    this.viewportSecondarySwatch.className =
      "pryma-viewport-swatch pryma-viewport-swatch-secondary";
    this.viewportSecondarySwatch.title = "Secondary Color (click to edit)";
    this.viewportSecondarySwatch.addEventListener("click", () => {
      openColorPickerModal(this.hub, "secondary", this.activeTab);
    });

    this.viewportPrimarySwatch = document.createElement("button");
    this.viewportPrimarySwatch.type = "button";
    this.viewportPrimarySwatch.className =
      "pryma-viewport-swatch pryma-viewport-swatch-primary";
    this.viewportPrimarySwatch.title = "Primary Color (click to edit)";
    this.viewportPrimarySwatch.addEventListener("click", () => {
      openColorPickerModal(this.hub, "primary", this.activeTab);
    });

    const swapBtn = document.createElement("button");
    swapBtn.type = "button";
    swapBtn.className = "pryma-viewport-color-swap";
    swapBtn.title = "Swap Primary / Secondary (X)";
    setIcon(swapBtn, "swapColors", { size: 13, strokeWidth: 2 });
    swapBtn.addEventListener("click", () => this.hub.doc.swapColors());

    this.viewportPrimaryHexEl = this.createViewportHexPill(
      "pryma-viewport-hex-primary",
      "Primary Color HEX (click to copy)",
      () => packedToHex(this.hub.doc.getState().primaryColor)
    );
    this.viewportSecondaryHexEl = this.createViewportHexPill(
      "pryma-viewport-hex-secondary",
      "Secondary Color HEX (click to copy)",
      () => packedToHex(this.hub.doc.getState().secondaryColor)
    );

    this.viewportHudEl.append(
      this.viewportPrimarySwatch,
      this.viewportSecondarySwatch,
      swapBtn,
      this.viewportPrimaryHexEl,
      this.viewportSecondaryHexEl
    );
    this.hub.ui.viewport.appendChild(this.viewportHudEl);
  }

  private createViewportHexPill(
    className: string,
    title: string,
    getHex: () => string
  ): HTMLButtonElement {
    const pill = document.createElement("button");
    pill.type = "button";
    pill.className = `pryma-viewport-hex-pill ${className}`;
    pill.title = title;
    let resetTimer: number | null = null;
    pill.addEventListener("click", () => {
      const hex = getHex().toUpperCase();
      void navigator.clipboard?.writeText(hex).catch(() => {});
      pill.textContent = "COPIED";
      pill.classList.add("is-copied");
      if (resetTimer !== null) window.clearTimeout(resetTimer);
      resetTimer = window.setTimeout(() => {
        resetTimer = null;
        pill.classList.remove("is-copied");
        pill.textContent = getHex().toUpperCase();
      }, 650);
    });
    return pill;
  }

  private syncViewportHud(primaryHex: string, secondaryHex: string): void {
    if (this.viewportPrimarySwatch) {
      this.viewportPrimarySwatch.style.backgroundColor = primaryHex;
    }
    if (this.viewportSecondarySwatch) {
      this.viewportSecondarySwatch.style.backgroundColor = secondaryHex;
    }
    if (
      this.viewportPrimaryHexEl &&
      !this.viewportPrimaryHexEl.classList.contains("is-copied")
    ) {
      this.viewportPrimaryHexEl.textContent = primaryHex.toUpperCase();
    }
    if (
      this.viewportSecondaryHexEl &&
      !this.viewportSecondaryHexEl.classList.contains("is-copied")
    ) {
      this.viewportSecondaryHexEl.textContent = secondaryHex.toUpperCase();
    }
  }

  private seedInitialHistory(): void {
    const { primaryColor, secondaryColor } = this.hub.doc.getState();
    this.recordHistoryColor(secondaryColor);
    this.recordHistoryColor(primaryColor);
  }

  private mountRightPanel(): void {
    this.panelEl = document.createElement("section");
    this.panelEl.className = "pryma-panel pryma-panel-color";

    const header = document.createElement("div");
    header.className = "pryma-panel-header";
    header.textContent = "Color";

    const body = document.createElement("div");
    body.className = "pryma-panel-body";

    const topRow = this.buildTopRow();
    const pickerRow = this.buildPickerRow();
    const slidersWrap = this.buildSliders();
    const historyWrap = this.buildHistorySection();

    body.append(topRow, pickerRow, slidersWrap, historyWrap);
    this.panelEl.append(header, body);

    this.hub.ui.registerRightPanel({
      id: "color",
      title: "Color",
      iconId: "palette",
      iconSvg: getIconSvg("palette"),
      element: this.panelEl,
      dockable: true,
    });
  }

  private buildTopRow(): HTMLElement {
    const row = document.createElement("div");
    row.className = "pryma-color-picker-row";

    const widget = document.createElement("div");
    widget.className = "pryma-color-widget";

    const stack = document.createElement("div");
    stack.className = "pryma-swatch-stack";

    this.secondarySwatch = document.createElement("button");
    this.secondarySwatch.type = "button";
    this.secondarySwatch.className = "pryma-swatch pryma-swatch-secondary";
    this.secondarySwatch.title = "Secondary Color";
    this.secondarySwatch.addEventListener("click", () => {
      this.editingTarget = "secondary";
      this.syncFromStore();
    });

    this.primarySwatch = document.createElement("button");
    this.primarySwatch.type = "button";
    this.primarySwatch.className = "pryma-swatch pryma-swatch-primary";
    this.primarySwatch.title = "Primary Color";
    this.primarySwatch.addEventListener("click", () => {
      this.editingTarget = "primary";
      this.syncFromStore();
    });

    stack.append(this.secondarySwatch, this.primarySwatch);

    const actions = document.createElement("div");
    actions.className = "pryma-color-actions";

    const swapBtn = document.createElement("button");
    swapBtn.type = "button";
    swapBtn.className = "pryma-mini-btn";
    swapBtn.textContent = "⇄";
    swapBtn.title = "Swap Primary / Secondary (X)";
    swapBtn.addEventListener("click", () => this.hub.doc.swapColors());

    actions.append(swapBtn);
    widget.append(stack, actions);

    this.hexInput = document.createElement("input");
    this.hexInput.type = "text";
    this.hexInput.className = "pryma-hex-input";
    this.hexInput.maxLength = 7;
    this.hexInput.spellcheck = false;
    this.hexInput.title = "Hex color (#RRGGBB)";
    this.hexInput.addEventListener("focus", () => this.hexInput.select());
    this.hexInput.addEventListener("change", () => {
      const val = this.hexInput.value.trim();
      const normalized = val.startsWith("#") ? val : `#${val}`;
      if (/^#[0-9a-fA-F]{6}$/.test(normalized)) {
        const packed = hexToPacked(normalized);
        const [r, g, b] = unpackRgba(packed);
        this.applyRgbFromUI({ r, g, b }, "external");
        this.recordHistoryColor(packed);
      } else {
        this.syncFromStore();
      }
    });

    row.append(widget, this.hexInput);
    return row;
  }

  private buildPickerRow(): HTMLElement {
    const row = document.createElement("div");
    row.className = "pryma-color-picker-stage";

    this.pickerCanvas = document.createElement("canvas");
    this.pickerCanvas.className = "pryma-color-rect-canvas";
    this.pickerCanvas.style.height = `${PICKER_RECT_HEIGHT}px`;
    const ctx = this.pickerCanvas.getContext("2d");
    if (!ctx) throw new Error("2D context unavailable for color picker");
    this.pickerCtx = ctx;

    const updateFromPointer = (e: PointerEvent) => {
      const rect = this.pickerCanvas.getBoundingClientRect();
      const nx = clamp((e.clientX - rect.left) / Math.max(1, rect.width), 0, 1);
      const ny = clamp((e.clientY - rect.top) / Math.max(1, rect.height), 0, 1);

      if (this.activeTab === "rgb") {
        const xVal = Math.round(nx * 255);
        const yVal = Math.round((1 - ny) * 255);
        const next = { ...this.rgb };
        if (this.rgbSliceAxis === "b") {
          next.r = xVal;
          next.g = yVal;
        } else if (this.rgbSliceAxis === "g") {
          next.r = xVal;
          next.b = yVal;
        } else {
          next.g = xVal;
          next.b = yVal;
        }
        this.applyRgbFromUI(next, "rgb");
        return;
      }

      if (this.activeTab === "hsl") {
        const h = Math.round(nx * 360) % 360;
        const l = Math.round((1 - ny) * 100);
        this.hsl = { ...this.hsl, h, l };
        this.applyRgbFromUI(hslToRgb(h, this.hsl.s, l), "hsl");
        return;
      }

      const h = Math.round(nx * 360) % 360;
      const l = Math.round((1 - ny) * 100);
      this.oklch = { ...this.oklch, h, l };
      this.applyRgbFromUI(oklchToRgb(l, this.oklch.c, h), "oklch");
    };

    this.pickerCanvas.addEventListener("pointerdown", (e) => {
      if (e.button !== 0) return;
      this.isDraggingPicker = true;
      this.pickerCanvas.setPointerCapture(e.pointerId);
      updateFromPointer(e);
    });
    this.pickerCanvas.addEventListener("pointermove", (e) => {
      if (this.isDraggingPicker) updateFromPointer(e);
    });
    const endDrag = (e: PointerEvent) => {
      if (!this.isDraggingPicker) return;
      this.isDraggingPicker = false;
      if (this.pickerCanvas.hasPointerCapture(e.pointerId)) {
        this.pickerCanvas.releasePointerCapture(e.pointerId);
      }
      this.recordHistoryColor(this.getEditingColor());
    };
    this.pickerCanvas.addEventListener("pointerup", endDrag);
    this.pickerCanvas.addEventListener("pointercancel", endDrag);

    this.pickerResizeObserver = new ResizeObserver(() => {
      this.renderPickerRect();
    });
    this.pickerResizeObserver.observe(this.pickerCanvas);

    const tabsEl = this.buildTabs();
    row.append(this.pickerCanvas, tabsEl);
    return row;
  }

  private buildTabs(): HTMLElement {
    const tabsEl = document.createElement("div");
    tabsEl.className = "pryma-color-tabs-vertical";

    const defs: Array<{ id: ColorTab; label: string }> = [
      { id: "oklch", label: "OKLCH" },
      { id: "hsl", label: "HSL" },
      { id: "rgb", label: "RGB" },
    ];

    for (const def of defs) {
      const btn = document.createElement("button");
      btn.type = "button";
      btn.className = "pryma-color-tab";
      btn.textContent = def.label;
      btn.addEventListener("click", () => {
        if (this.activeTab === def.id) return;
        this.activeTab = def.id;
        this.syncTabButtons();
        this.renderPickerRect();
        this.syncSlidersUI();
      });
      this.tabButtons.set(def.id, btn);
      tabsEl.appendChild(btn);
    }

    this.syncTabButtons();
    return tabsEl;
  }

  private buildSliders(): HTMLElement {
    const container = document.createElement("div");
    container.className = "pryma-color-sliders";

    for (let i = 0; i < 3; i++) {
      const row = document.createElement("div");
      row.className = "pryma-color-slider-row";

      const labelEl = document.createElement("button");
      labelEl.type = "button";
      labelEl.className = "pryma-color-slider-label";
      labelEl.addEventListener("click", () => {
        if (this.activeTab !== "rgb") return;
        this.rgbSliceAxis = i === 0 ? "r" : i === 1 ? "g" : "b";
        this.renderPickerRect();
        this.syncSlidersUI();
      });

      const rangeEl = document.createElement("input");
      rangeEl.type = "range";
      rangeEl.className = "pryma-color-slider-range";

      const numberEl = document.createElement("input");
      numberEl.type = "number";
      numberEl.className = "pryma-color-slider-num";
      attachLabelScrub(labelEl, rangeEl);

      rangeEl.addEventListener("pointerdown", () => {
        this.activeSliderDrag = true;
      });
      rangeEl.addEventListener("input", () => {
        const val = Number.parseFloat(rangeEl.value);
        if (!Number.isNaN(val)) {
          this.onChannelChanged(i, val);
        }
      });
      const finishSliderDrag = () => {
        if (!this.activeSliderDrag) return;
        this.activeSliderDrag = false;
        this.recordHistoryColor(this.getEditingColor());
      };
      rangeEl.addEventListener("pointerup", finishSliderDrag);
      rangeEl.addEventListener("pointercancel", finishSliderDrag);
      rangeEl.addEventListener("change", () => {
        this.activeSliderDrag = false;
        this.recordHistoryColor(this.getEditingColor());
      });

      numberEl.addEventListener("focus", () => numberEl.select());
      numberEl.addEventListener("change", () => {
        const val = Number.parseFloat(numberEl.value);
        if (Number.isNaN(val)) {
          this.syncSlidersUI();
          return;
        }
        this.onChannelChanged(i, val);
        this.recordHistoryColor(this.getEditingColor());
      });

      row.append(labelEl, rangeEl, numberEl);
      container.appendChild(row);
      this.sliders[i] = { labelEl, rangeEl, numberEl };
    }

    return container;
  }

  private buildHistorySection(): HTMLElement {
    this.historyGrid = document.createElement("div");
    this.historyGrid.className = "pryma-color-history-grid";
    return this.historyGrid;
  }

  private bindEvents(): void {
    this.unsubscribers.push(
      this.hub.events.on("color:changed", () => this.syncFromStore()),
      this.hub.events.on("color:used", ({ color }) => {
        this.recordHistoryColor(color);
      }),
      this.hub.events.on("color:pick-custom", (opts) => {
        openCustomColorPickerModal(this.hub, opts, this.activeTab);
      })
    );

    const onKeyDown = (e: KeyboardEvent) => {
      if (isInputFocused(e.target)) return;

      if (this.hub.hotkeys.matches(e, "color.swap")) {
        e.preventDefault();
        this.hub.doc.swapColors();
      } else if (this.hub.hotkeys.matches(e, "color.reset")) {
        e.preventDefault();
        this.hub.doc.resetColors();
      }
    };

    window.addEventListener("keydown", onKeyDown);
    this.unsubscribers.push(() => {
      window.removeEventListener("keydown", onKeyDown);
    });
  }

  private getEditingColor(): PackedColor {
    const state = this.hub.doc.getState();
    return this.editingTarget === "primary"
      ? state.primaryColor
      : state.secondaryColor;
  }

  private commitEditingColor(packed: PackedColor): void {
    this.lastSyncedPacked = packed;
    if (this.editingTarget === "primary") {
      this.hub.doc.setPrimaryColor(packed);
    } else {
      this.hub.doc.setSecondaryColor(packed);
    }
  }

  private applyRgbFromUI(
    rgb: RgbColor,
    source: "rgb" | "hsl" | "oklch" | "external"
  ): void {
    this.rgb = {
      r: Math.round(clamp(rgb.r, 0, 255)),
      g: Math.round(clamp(rgb.g, 0, 255)),
      b: Math.round(clamp(rgb.b, 0, 255)),
    };

    if (source !== "hsl") {
      const nextHsl = rgbToHsl(this.rgb.r, this.rgb.g, this.rgb.b, this.hsl.h);
      if (nextHsl.l === 0 || nextHsl.l === 100) {
        nextHsl.s = this.hsl.s;
      }
      this.hsl = nextHsl;
    }
    if (source !== "oklch") {
      const nextOklch = rgbToOklch(this.rgb.r, this.rgb.g, this.rgb.b, this.oklch.h);
      if (nextOklch.l === 0 || nextOklch.l === 100) {
        nextOklch.c = this.oklch.c;
      }
      this.oklch = nextOklch;
    }

    const packed = packRgba(this.rgb.r, this.rgb.g, this.rgb.b, 255);
    this.commitEditingColor(packed);
    this.syncVisuals();
  }

  private onChannelChanged(index: number, rawVal: number): void {
    if (this.activeTab === "rgb") {
      const next = { ...this.rgb };
      const val = Math.round(clamp(rawVal, 0, 255));
      if (index === 0) next.r = val;
      else if (index === 1) next.g = val;
      else next.b = val;
      this.applyRgbFromUI(next, "rgb");
      return;
    }

    if (this.activeTab === "hsl") {
      const next = { ...this.hsl };
      if (index === 0) next.h = Math.round(clamp(rawVal, 0, 360)) % 360;
      else if (index === 1) next.s = Math.round(clamp(rawVal, 0, 100));
      else next.l = Math.round(clamp(rawVal, 0, 100));
      this.hsl = next;
      const rgb = hslToRgb(next.h, next.s, next.l);
      this.applyRgbFromUI(rgb, "hsl");
      return;
    }

    const prevMax = getMaxOklchChroma(this.oklch.l, this.oklch.h);
    const chromaRatio = prevMax > 0 ? clamp(this.oklch.c / prevMax, 0, 1) : 0;
    const next = { ...this.oklch };
    if (index === 0) {
      next.l = clamp(rawVal, 0, 100);
      next.c = chromaRatio * getMaxOklchChroma(next.l, next.h);
    } else if (index === 1) {
      next.c = (clamp(rawVal, 0, 100) / 100) * prevMax;
    } else {
      next.h = ((rawVal % 360) + 360) % 360;
      next.c = chromaRatio * getMaxOklchChroma(next.l, next.h);
    }
    this.oklch = next;
    const rgb = oklchToRgb(next.l, next.c, next.h);
    this.applyRgbFromUI(rgb, "oklch");
  }

  private syncFromStore(): void {
    const { primaryColor, secondaryColor } = this.hub.doc.getState();
    const primaryHex = packedToHex(primaryColor);
    const secondaryHex = packedToHex(secondaryColor);

    this.primarySwatch.style.backgroundColor = primaryHex;
    this.secondarySwatch.style.backgroundColor = secondaryHex;
    this.syncViewportHud(primaryHex, secondaryHex);
    this.primarySwatch.classList.toggle("is-editing", this.editingTarget === "primary");
    this.secondarySwatch.classList.toggle("is-editing", this.editingTarget === "secondary");

    const activePacked =
      this.editingTarget === "primary" ? primaryColor : secondaryColor;

    if (activePacked !== this.lastSyncedPacked) {
      const [r, g, b] = unpackRgba(activePacked);
      this.rgb = { r, g, b };
      const nextHsl = rgbToHsl(r, g, b, this.hsl.h);
      if (nextHsl.l === 0 || nextHsl.l === 100) {
        nextHsl.s = this.hsl.s;
      }
      this.hsl = nextHsl;
      const nextOklch = rgbToOklch(r, g, b, this.oklch.h);
      if (nextOklch.l === 0 || nextOklch.l === 100) {
        nextOklch.c = this.oklch.c;
      }
      this.oklch = nextOklch;
      this.lastSyncedPacked = activePacked;
    }

    this.syncVisuals();
  }

  private syncVisuals(): void {
    const { primaryColor, secondaryColor } = this.hub.doc.getState();
    const primaryHex = packedToHex(primaryColor);
    const secondaryHex = packedToHex(secondaryColor);

    this.primarySwatch.style.backgroundColor = primaryHex;
    this.secondarySwatch.style.backgroundColor = secondaryHex;
    this.syncViewportHud(primaryHex, secondaryHex);
    this.primarySwatch.classList.toggle("is-editing", this.editingTarget === "primary");
    this.secondarySwatch.classList.toggle("is-editing", this.editingTarget === "secondary");

    if (document.activeElement !== this.hexInput) {
      this.hexInput.value = (
        this.editingTarget === "primary" ? primaryHex : secondaryHex
      ).toUpperCase();
    }

    this.renderPickerRect();
    this.syncSlidersUI();
  }

  private syncTabButtons(): void {
    for (const [id, btn] of this.tabButtons) {
      btn.classList.toggle("is-active", id === this.activeTab);
    }
  }

  private syncSlidersUI(): void {
    if (this.activeTab === "rgb") {
      const { r, g, b } = this.rgb;
      this.configureSlider(
        0,
        "R",
        0,
        255,
        1,
        r,
        `linear-gradient(to right, rgb(0,${g},${b}), rgb(255,${g},${b}))`
      );
      this.configureSlider(
        1,
        "G",
        0,
        255,
        1,
        g,
        `linear-gradient(to right, rgb(${r},0,${b}), rgb(${r},255,${b}))`
      );
      this.configureSlider(
        2,
        "B",
        0,
        255,
        1,
        b,
        `linear-gradient(to right, rgb(${r},${g},0), rgb(${r},${g},255))`
      );
      return;
    }

    if (this.activeTab === "hsl") {
      const { h, s, l } = this.hsl;
      this.configureSlider(
        0,
        "H",
        0,
        360,
        1,
        h,
        "linear-gradient(to right, #ff0000 0%, #ffff00 17%, #00ff00 33%, #00ffff 50%, #0000ff 67%, #ff00ff 83%, #ff0000 100%)"
      );
      this.configureSlider(
        1,
        "S",
        0,
        100,
        1,
        s,
        `linear-gradient(to right, ${rgbToCss(hslToRgb(h, 0, l))}, ${rgbToCss(hslToRgb(h, 100, l))})`
      );
      this.configureSlider(
        2,
        "L",
        0,
        100,
        1,
        l,
        `linear-gradient(to right, #000000 0%, ${rgbToCss(hslToRgb(h, s, 50))} 50%, #ffffff 100%)`
      );
      return;
    }

    const { l, c, h } = this.oklch;
    const maxChroma = getMaxOklchChroma(l, h);
    const chromaPct = maxChroma > 0 ? clamp((c / maxChroma) * 100, 0, 100) : 0;
    const lStops = [0, 20, 40, 60, 80, 100]
      .map((lp) => rgbToCss(oklchToRgb(lp, c, h)))
      .join(", ");
    const cStops = [0, 0.25, 0.5, 0.75, 1]
      .map((t) => rgbToCss(oklchToRgb(l, t * maxChroma, h)))
      .join(", ");
    const hStops = [0, 60, 120, 180, 240, 300, 360]
      .map((hp) => rgbToCss(oklchToRgb(l, Math.max(c, 0.14), hp)))
      .join(", ");

    this.configureSlider(0, "L", 0, 100, 1, l, `linear-gradient(to right, ${lStops})`);
    this.configureSlider(
      1,
      "C%",
      0,
      100,
      1,
      chromaPct,
      `linear-gradient(to right, ${cStops})`
    );
    this.configureSlider(2, "H", 0, 360, 1, h, `linear-gradient(to right, ${hStops})`);
  }

  private configureSlider(
    index: number,
    label: string,
    min: number,
    max: number,
    step: number,
    value: number,
    gradient: string
  ): void {
    const row = this.sliders[index];
    row.labelEl.textContent = label;
    const isRgbSlice =
      this.activeTab === "rgb" &&
      ((index === 0 && this.rgbSliceAxis === "r") ||
        (index === 1 && this.rgbSliceAxis === "g") ||
        (index === 2 && this.rgbSliceAxis === "b"));
    row.labelEl.classList.toggle("is-slice-axis", isRgbSlice);
    row.labelEl.title =
      this.activeTab === "rgb" ? `Lock ${label} axis in 2D picker` : label;
    row.rangeEl.min = String(min);
    row.rangeEl.max = String(max);
    row.rangeEl.step = "any";
    row.rangeEl.value = String(value);
    row.rangeEl.style.background = gradient;

    row.numberEl.min = String(min);
    row.numberEl.max = String(max);
    row.numberEl.step = String(step);
    if (document.activeElement !== row.numberEl) {
      row.numberEl.value = String(Math.round(value));
    }
  }

  private renderPickerRect(): void {
    const dpr = window.devicePixelRatio || 1;
    const width = Math.max(100, this.pickerCanvas.clientWidth || 166);
    const height = PICKER_RECT_HEIGHT;

    const targetW = Math.round(width * dpr);
    const targetH = Math.round(height * dpr);
    if (this.pickerCanvas.width !== targetW || this.pickerCanvas.height !== targetH) {
      this.pickerCanvas.width = targetW;
      this.pickerCanvas.height = targetH;
    }

    const sliceKey =
      this.activeTab === "rgb"
        ? `rgb:${this.rgbSliceAxis}:${this.rgb[this.rgbSliceAxis]}`
        : this.activeTab === "hsl"
          ? `hsl:${this.hsl.s}`
          : `oklch:${this.oklch.c.toFixed(3)}`;

    if (sliceKey !== this.lastRectCacheKey) {
      this.lastRectCacheKey = sliceKey;
      const gridW = 64;
      const gridH = 36;
      if (this.rectOffscreen.width !== gridW || this.rectOffscreen.height !== gridH) {
        this.rectOffscreen.width = gridW;
        this.rectOffscreen.height = gridH;
        this.rectOffscreenImage = this.rectOffscreenCtx.createImageData(gridW, gridH);
      }
      const img = this.rectOffscreenImage!;
      const data = img.data;

      for (let py = 0; py < gridH; py++) {
        const ny = py / (gridH - 1);
        for (let px = 0; px < gridW; px++) {
          const nx = px / (gridW - 1);
          let col: RgbColor;

          if (this.activeTab === "rgb") {
            const xVal = Math.round(nx * 255);
            const yVal = Math.round((1 - ny) * 255);
            if (this.rgbSliceAxis === "b") {
              col = { r: xVal, g: yVal, b: this.rgb.b };
            } else if (this.rgbSliceAxis === "g") {
              col = { r: xVal, g: this.rgb.g, b: yVal };
            } else {
              col = { r: this.rgb.r, g: xVal, b: yVal };
            }
          } else if (this.activeTab === "hsl") {
            col = hslToRgb(nx * 360, this.hsl.s, (1 - ny) * 100);
          } else {
            col = oklchToRgb((1 - ny) * 100, this.oklch.c, nx * 360);
          }

          const idx = (py * gridW + px) * 4;
          data[idx] = col.r;
          data[idx + 1] = col.g;
          data[idx + 2] = col.b;
          data[idx + 3] = 255;
        }
      }

      this.rectOffscreenCtx.putImageData(img, 0, 0);
    }

    const ctx = this.pickerCtx;
    ctx.save();
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.imageSmoothingEnabled = true;
    ctx.drawImage(this.rectOffscreen, 0, 0, width, height);

    let mxNorm = 0;
    let myNorm = 0;
    if (this.activeTab === "rgb") {
      if (this.rgbSliceAxis === "b") {
        mxNorm = this.rgb.r / 255;
        myNorm = 1 - this.rgb.g / 255;
      } else if (this.rgbSliceAxis === "g") {
        mxNorm = this.rgb.r / 255;
        myNorm = 1 - this.rgb.b / 255;
      } else {
        mxNorm = this.rgb.g / 255;
        myNorm = 1 - this.rgb.b / 255;
      }
    } else if (this.activeTab === "hsl") {
      mxNorm = this.hsl.h / 360;
      myNorm = 1 - this.hsl.l / 100;
    } else {
      mxNorm = this.oklch.h / 360;
      myNorm = 1 - this.oklch.l / 100;
    }

    const mx = clamp(mxNorm * width, 5, width - 5);
    const my = clamp(myNorm * height, 5, height - 5);
    this.drawMarker(ctx, mx, my, 4.5, rgbToCss(this.rgb));
    ctx.restore();
  }

  private drawMarker(
    ctx: CanvasRenderingContext2D,
    x: number,
    y: number,
    radius: number,
    fill: string
  ): void {
    ctx.beginPath();
    ctx.arc(x, y, radius, 0, Math.PI * 2);
    ctx.fillStyle = fill;
    ctx.fill();
    ctx.lineWidth = 2;
    ctx.strokeStyle = "#ffffff";
    ctx.stroke();
    ctx.beginPath();
    ctx.arc(x, y, radius + 1, 0, Math.PI * 2);
    ctx.lineWidth = 1;
    ctx.strokeStyle = "rgba(0, 0, 0, 0.6)";
    ctx.stroke();
  }

  private recordHistoryColor(color: PackedColor): void {
    const opaque = (color | 0xff000000) >>> 0;
    const existingIdx = this.colorHistory.indexOf(opaque);
    if (existingIdx === 0) return;
    if (existingIdx > 0) {
      this.colorHistory.splice(existingIdx, 1);
    }
    this.colorHistory.unshift(opaque);
    if (this.colorHistory.length > MAX_COLOR_HISTORY) {
      this.colorHistory.length = MAX_COLOR_HISTORY;
    }
    this.renderHistory();
  }

  private renderHistory(): void {
    this.historyGrid.innerHTML = "";
    for (const packed of this.colorHistory) {
      const hex = packedToHex(packed);
      const cell = document.createElement("button");
      cell.type = "button";
      cell.className = "pryma-color-history-cell";
      cell.style.backgroundColor = hex;
      cell.title = `${hex.toUpperCase()} (Left: Primary, Right: Secondary)`;
      cell.addEventListener("click", () => {
        this.hub.doc.setPrimaryColor(packed);
      });
      cell.addEventListener("contextmenu", (e) => {
        e.preventDefault();
        this.hub.doc.setSecondaryColor(packed);
      });
      this.historyGrid.appendChild(cell);
    }
  }
}
