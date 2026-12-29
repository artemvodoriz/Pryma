import {
  attachBlockingModalGuards,
  attachLabelScrub,
  clamp,
  getMaxOklchChroma,
  hexToPacked,
  hslToRgb,
  hsvToRgb,
  isInputFocused,
  lockEwResizeCursor,
  normalizeColorHistory,
  oklchToRgb,
  packedToHex,
  packRgba,
  rgbToCss,
  rgbToHsl,
  rgbToHsv,
  rgbToOklch,
  setIcon,
  unpackRgba,
  type Command,
  type HslColor,
  type HsvColor,
  type OklchColor,
  type PackedColor,
  type PrymaHub,
  type RgbColor,
} from "../../core";

type ColorTab = "oklch" | "hsl" | "rgb";

interface ChannelControl {
  labelEl: HTMLElement;
  barWrapEl: HTMLElement;
  barEl: HTMLElement;
  handleEl: HTMLDivElement;
  numberEl: HTMLInputElement;
  min: number;
  max: number;
  step: number;
}

let activeColorModal: HTMLElement | null = null;

/**
 * Parses a pasted or typed color string in #RRGGBB, RRGGBB, #RRGGBBAA,
 * #RGB / RGB, or rgb(r, g, b) format into an RGB color.
 */
function parseColorText(raw: string): RgbColor | null {
  const trimmed = raw.trim();
  if (!trimmed) return null;

  const rgbMatch = trimmed.match(
    /rgba?\(\s*(\d{1,3})\s*,\s*(\d{1,3})\s*,\s*(\d{1,3})/i
  );
  if (rgbMatch) {
    return {
      r: clamp(Number(rgbMatch[1]), 0, 255),
      g: clamp(Number(rgbMatch[2]), 0, 255),
      b: clamp(Number(rgbMatch[3]), 0, 255),
    };
  }

  const hex6Match = trimmed.match(
    /(?:^|[^0-9a-fA-F])(?:#|0x)?([0-9a-fA-F]{6})(?:[0-9a-fA-F]{2})?(?=$|[^0-9a-fA-F])/
  );
  if (hex6Match) {
    const [r, g, b] = unpackRgba(hexToPacked(`#${hex6Match[1]}`));
    return { r, g, b };
  }

  const hex3Match = trimmed.match(/^#?([0-9a-fA-F])([0-9a-fA-F])([0-9a-fA-F])$/);
  if (hex3Match) {
    const expanded = `#${hex3Match[1]}${hex3Match[1]}${hex3Match[2]}${hex3Match[2]}${hex3Match[3]}${hex3Match[3]}`;
    const [r, g, b] = unpackRgba(hexToPacked(expanded));
    return { r, g, b };
  }

  return null;
}

export interface CustomColorPickerOptions {
  initialColor: PackedColor;
  title?: string;
  onPreview?: (color: PackedColor) => void;
  onCommit: (color: PackedColor) => void;
  onCancel?: () => void;
}

/**
 * Opens Pryma's floating color picker modal for any custom target (e.g. shape Fill/Stroke).
 */
export function openCustomColorPickerModal(
  hub: PrymaHub,
  options: CustomColorPickerOptions,
  initialTab: ColorTab = "oklch",
  recentColors: readonly PackedColor[] = []
): void {
  openColorPickerModal(hub, "primary", initialTab, options, recentColors);
}

/**
 * Opens the expanded anchored color picker flyout panel to the left of the
 * bottom-right viewport color HUD, with a top MRU swatch strip, a large 2D picker,
 * OKLCH/HSL/RGB sliders with generous hit areas, Current vs New comparison,
 * blocking click-outside-to-commit overlay (no OK/Cancel buttons), local Cmd/Ctrl+Z
 * history, and a single global history Command on close/commit.
 */
export function openColorPickerModal(
  hub: PrymaHub,
  target: "primary" | "secondary",
  initialTab: ColorTab = "oklch",
  custom?: CustomColorPickerOptions,
  recentColors: readonly PackedColor[] = []
): void {
  if (!hub.doc.hasActiveDocument()) return;
  if (activeColorModal) {
    activeColorModal.focus();
    return;
  }

  const openedTabId = hub.doc.getActiveTabId();
  const state = hub.doc.getState();
  const initialColor: PackedColor = custom
    ? custom.initialColor
    : target === "primary"
      ? state.primaryColor
      : state.secondaryColor;
  const [ir, ig, ib] = unpackRgba(initialColor);

  let workingColor: PackedColor = (initialColor | 0xff000000) >>> 0;
  let rgb: RgbColor = { r: ir, g: ig, b: ib };
  let hsv: HsvColor = rgbToHsv(ir, ig, ib);
  let hsl: HslColor = rgbToHsl(ir, ig, ib);
  let oklch: OklchColor = rgbToOklch(ir, ig, ib);
  let activeTab: ColorTab = initialTab;

  const localHistory: PackedColor[] = [workingColor];
  let localHistoryIndex = 0;

  const prevHistoryLock = hub.isGlobalHistoryLocked;
  hub.isGlobalHistoryLocked = true;

  const overlay = document.createElement("div");
  overlay.className = "pryma-modal-overlay";

  const modal = document.createElement("div");
  modal.className = "pryma-modal pryma-levels-modal pryma-color-modal";
  modal.tabIndex = -1;
  activeColorModal = modal;
  modal.addEventListener("pointerdown", (e) => e.stopPropagation());
  modal.addEventListener("pointerup", (e) => e.stopPropagation());

  const titleEl = document.createElement("div");
  titleEl.className = "pryma-modal-title";
  titleEl.textContent =
    custom?.title ??
    (target === "primary" ? "Primary Color" : "Secondary Color");

  // Top comparison (New vs Current) + HEX + Mode Tabs
  const topRow = document.createElement("div");
  topRow.className = "pryma-color-modal-top";

  const compareBox = document.createElement("div");
  compareBox.className = "pryma-color-compare";

  const newSwatch = document.createElement("div");
  newSwatch.className = "pryma-color-compare-half is-new";
  newSwatch.title = "New color";

  const newLbl = document.createElement("span");
  newLbl.className = "pryma-color-compare-tag";
  newLbl.textContent = "New";
  newSwatch.appendChild(newLbl);

  const curSwatch = document.createElement("button");
  curSwatch.type = "button";
  curSwatch.className = "pryma-color-compare-half is-current";
  curSwatch.style.backgroundColor = packedToHex(initialColor);
  curSwatch.title = "Current color (click to revert)";

  const curLbl = document.createElement("span");
  curLbl.className = "pryma-color-compare-tag";
  curLbl.textContent = "Current";
  curSwatch.appendChild(curLbl);

  compareBox.append(newSwatch, curSwatch);

  const topMeta = document.createElement("div");
  topMeta.className = "pryma-color-modal-meta";

  const hexRow = document.createElement("div");
  hexRow.className = "pryma-color-hex-row";

  const hexInput = document.createElement("input");
  hexInput.type = "text";
  hexInput.className = "pryma-hex-input pryma-color-modal-hex";
  hexInput.maxLength = 40;
  hexInput.spellcheck = false;
  hexInput.title = "Hex or RGB color (#RRGGBB, RRGGBB, rgb(...))";
  hexInput.addEventListener("focus", () => hexInput.select());

  const copyHexBtn = document.createElement("button");
  copyHexBtn.type = "button";
  copyHexBtn.className = "pryma-color-hex-btn";
  copyHexBtn.title = "Copy HEX color";
  setIcon(copyHexBtn, "copy", { size: 13, strokeWidth: 1.9 });

  const pasteHexBtn = document.createElement("button");
  pasteHexBtn.type = "button";
  pasteHexBtn.className = "pryma-color-hex-btn";
  pasteHexBtn.title = "Paste color from clipboard";
  setIcon(pasteHexBtn, "paste", { size: 13, strokeWidth: 1.9 });

  hexRow.append(hexInput, copyHexBtn, pasteHexBtn);

  const tabsEl = document.createElement("div");
  tabsEl.className = "pryma-color-modal-tabs";
  const tabBtns = new Map<ColorTab, HTMLButtonElement>();
  for (const [id, lbl] of [
    ["oklch", "OKLCH"],
    ["hsl", "HSL"],
    ["rgb", "RGB"],
  ] as const) {
    const btn = document.createElement("button");
    btn.type = "button";
    btn.className = "pryma-btn-compact";
    btn.textContent = lbl;
    btn.addEventListener("click", () => {
      activeTab = id;
      syncAllUI();
    });
    tabBtns.set(id, btn);
    tabsEl.appendChild(btn);
  }

  topMeta.append(hexRow, tabsEl);
  topRow.append(compareBox, topMeta);

  // Large square 2D picker canvas (1:1 Saturation × Brightness)
  const pickerCanvas = document.createElement("canvas");
  pickerCanvas.className = "pryma-color-modal-rect";
  pickerCanvas.width = 240;
  pickerCanvas.height = 240;
  const pickerCtx = pickerCanvas.getContext("2d")!;
  const rectOffscreen = document.createElement("canvas");
  rectOffscreen.width = 128;
  rectOffscreen.height = 128;
  const rectOffscreenCtx = rectOffscreen.getContext("2d")!;
  const rectOffscreenImage = rectOffscreenCtx.createImageData(128, 128);

  // Headerless 10-color MRU swatch row at the top of the panel (always populated)
  const historyRowEl = document.createElement("div");
  historyRowEl.className = "pryma-color-modal-history";
  const displayHistory = normalizeColorHistory(recentColors);

  modal.append(titleEl, historyRowEl, topRow, pickerCanvas);

  // Standard Levels/HSB-style channel bars + diamond handles
  const channelControls: ChannelControl[] = [];

  for (let i = 0; i < 3; i++) {
    const headerRow = document.createElement("div");
    headerRow.className = "pryma-levels-nums";

    const labelEl = document.createElement("div");
    labelEl.className = "pryma-levels-section-label";

    const grp = document.createElement("label");
    grp.className = "pryma-option-group";

    const numberEl = document.createElement("input");
    numberEl.type = "number";
    numberEl.className = "pryma-option-input pryma-levels-num-input";
    attachLabelScrub(labelEl, numberEl, { dispatchChangeLive: true });

    grp.appendChild(numberEl);
    headerRow.append(labelEl, grp);

    const barWrap = document.createElement("div");
    barWrap.className = "pryma-levels-bar-wrap";

    const barEl = document.createElement("div");
    barEl.className = "pryma-levels-bar";

    const handleEl = document.createElement("div");
    handleEl.className = "pryma-levels-handle is-gamma";

    barEl.appendChild(handleEl);
    barWrap.appendChild(barEl);
    modal.append(headerRow, barWrap);

    channelControls.push({
      labelEl,
      barWrapEl: barWrap,
      barEl,
      handleEl,
      numberEl,
      min: 0,
      max: 100,
      step: 1,
    });
  }

  overlay.appendChild(modal);
  document.body.appendChild(overlay);

  const pushLocalSnapshot = () => {
    const current = localHistory[localHistoryIndex];
    if (current === workingColor) return;
    if (localHistoryIndex < localHistory.length - 1) {
      localHistory.splice(localHistoryIndex + 1);
    }
    localHistory.push(workingColor);
    if (localHistory.length > 100) {
      localHistory.shift();
    } else {
      localHistoryIndex++;
    }
  };

  const setFromRgb = (
    next: RgbColor,
    source: ColorTab | "hsv" | "external",
    pushHistory = false
  ) => {
    rgb = {
      r: clamp(Math.round(next.r), 0, 255),
      g: clamp(Math.round(next.g), 0, 255),
      b: clamp(Math.round(next.b), 0, 255),
    };
    if (source !== "hsv") hsv = rgbToHsv(rgb.r, rgb.g, rgb.b, hsv.h);
    if (source !== "hsl") hsl = rgbToHsl(rgb.r, rgb.g, rgb.b, hsl.h);
    if (source !== "oklch") oklch = rgbToOklch(rgb.r, rgb.g, rgb.b, oklch.h);
    workingColor = packRgba(rgb.r, rgb.g, rgb.b, 255);
    syncAllUI();
    custom?.onPreview?.(workingColor);
    if (pushHistory) pushLocalSnapshot();
  };

  const renderPickerRect = () => {
    const w = rectOffscreen.width;
    const h = rectOffscreen.height;
    const data = rectOffscreenImage.data;
    const hue = hsv.h;

    for (let y = 0; y < h; y++) {
      const val = 1 - y / (h - 1);
      for (let x = 0; x < w; x++) {
        const sat = x / (w - 1);
        const c = hsvToRgb(hue, sat, val);
        const idx = (y * w + x) * 4;
        data[idx] = c.r;
        data[idx + 1] = c.g;
        data[idx + 2] = c.b;
        data[idx + 3] = 255;
      }
    }
    rectOffscreenCtx.putImageData(rectOffscreenImage, 0, 0);

    const cw = pickerCanvas.width;
    const ch = pickerCanvas.height;
    pickerCtx.clearRect(0, 0, cw, ch);
    pickerCtx.imageSmoothingEnabled = true;
    pickerCtx.drawImage(rectOffscreen, 0, 0, cw, ch);

    const mxNorm = hsv.s;
    const myNorm = 1 - hsv.v;

    const mx = clamp(mxNorm * cw, 6, cw - 6);
    const my = clamp(myNorm * ch, 6, ch - 6);
    pickerCtx.beginPath();
    pickerCtx.arc(mx, my, 5.5, 0, Math.PI * 2);
    pickerCtx.fillStyle = rgbToCss(rgb);
    pickerCtx.fill();
    pickerCtx.lineWidth = 2;
    pickerCtx.strokeStyle = "#ffffff";
    pickerCtx.stroke();
    pickerCtx.beginPath();
    pickerCtx.arc(mx, my, 6.5, 0, Math.PI * 2);
    pickerCtx.lineWidth = 1;
    pickerCtx.strokeStyle = "rgba(0, 0, 0, 0.65)";
    pickerCtx.stroke();
  };

  const syncSliders = () => {
    const maxChroma = getMaxOklchChroma(oklch.l, oklch.h);
    const chromaPct = maxChroma > 0 ? clamp((oklch.c / maxChroma) * 100, 0, 100) : 0;
    const specs: Array<{
      label: string;
      min: number;
      max: number;
      step: number;
      value: number;
      gradient: string;
    }> =
      activeTab === "oklch"
        ? [
            {
              label: "Lightness (%)",
              min: 0,
              max: 100,
              step: 1,
              value: oklch.l,
              gradient: `linear-gradient(to right, ${rgbToCss(oklchToRgb(0, oklch.c, oklch.h))}, ${rgbToCss(oklchToRgb(50, oklch.c, oklch.h))}, ${rgbToCss(oklchToRgb(100, oklch.c, oklch.h))})`,
            },
            {
              label: "Chroma (%)",
              min: 0,
              max: 100,
              step: 1,
              value: chromaPct,
              gradient: `linear-gradient(to right, ${rgbToCss(oklchToRgb(oklch.l, 0, oklch.h))}, ${rgbToCss(oklchToRgb(oklch.l, maxChroma * 0.5, oklch.h))}, ${rgbToCss(oklchToRgb(oklch.l, maxChroma, oklch.h))})`,
            },
            {
              label: "Hue (°)",
              min: 0,
              max: 360,
              step: 1,
              value: oklch.h,
              gradient:
                "linear-gradient(to right, #f00 0%, #ff0 17%, #0f0 33%, #0ff 50%, #00f 67%, #f0f 83%, #f00 100%)",
            },
          ]
        : activeTab === "hsl"
          ? [
              {
                label: "Hue",
                min: 0,
                max: 360,
                step: 1,
                value: Math.round(hsl.h),
                gradient:
                  "linear-gradient(to right, #f00 0%, #ff0 17%, #0f0 33%, #0ff 50%, #00f 67%, #f0f 83%, #f00 100%)",
              },
              {
                label: "Saturation",
                min: 0,
                max: 100,
                step: 1,
                value: Math.round(hsl.s),
                gradient: `linear-gradient(to right, ${rgbToCss(hslToRgb(hsl.h, 0, hsl.l))}, ${rgbToCss(hslToRgb(hsl.h, 100, hsl.l))})`,
              },
              {
                label: "Lightness",
                min: 0,
                max: 100,
                step: 1,
                value: Math.round(hsl.l),
                gradient: `linear-gradient(to right, #000, ${rgbToCss(hslToRgb(hsl.h, hsl.s, 50))}, #fff)`,
              },
            ]
          : [
              {
                label: "Red",
                min: 0,
                max: 255,
                step: 1,
                value: rgb.r,
                gradient: `linear-gradient(to right, rgb(0,${rgb.g},${rgb.b}), rgb(255,${rgb.g},${rgb.b}))`,
              },
              {
                label: "Green",
                min: 0,
                max: 255,
                step: 1,
                value: rgb.g,
                gradient: `linear-gradient(to right, rgb(${rgb.r},0,${rgb.b}), rgb(${rgb.r},255,${rgb.b}))`,
              },
              {
                label: "Blue",
                min: 0,
                max: 255,
                step: 1,
                value: rgb.b,
                gradient: `linear-gradient(to right, rgb(${rgb.r},${rgb.g},0), rgb(${rgb.r},${rgb.g},255))`,
              },
            ];

    specs.forEach((spec, idx) => {
      const ctrl = channelControls[idx];
      ctrl.min = spec.min;
      ctrl.max = spec.max;
      ctrl.step = spec.step;
      ctrl.labelEl.textContent = spec.label;
      ctrl.barEl.style.background = spec.gradient;

      const pct =
        spec.max > spec.min
          ? ((spec.value - spec.min) / (spec.max - spec.min)) * 100
          : 0;
      ctrl.handleEl.style.left = `${clamp(pct, 0, 100)}%`;

      ctrl.numberEl.min = String(spec.min);
      ctrl.numberEl.max = String(spec.max);
      ctrl.numberEl.step = String(spec.step);
      if (document.activeElement !== ctrl.numberEl) {
        ctrl.numberEl.value = String(Math.round(spec.value));
      }
    });
  };

  const syncAllUI = () => {
    newSwatch.style.backgroundColor = packedToHex(workingColor);
    if (document.activeElement !== hexInput) {
      hexInput.value = packedToHex(workingColor).toUpperCase();
    }
    for (const [id, btn] of tabBtns) {
      btn.classList.toggle("is-active", id === activeTab);
    }
    syncSliders();
    renderPickerRect();
  };

  // Interactions: 2D rect (Photoshop-style Saturation x Brightness for active Hue)
  let draggingRect = false;
  const updateRectFromPointer = (e: PointerEvent) => {
    const rect = pickerCanvas.getBoundingClientRect();
    const nx = clamp((e.clientX - rect.left) / Math.max(1, rect.width), 0, 1);
    const ny = clamp((e.clientY - rect.top) / Math.max(1, rect.height), 0, 1);
    hsv = { h: hsv.h, s: nx, v: 1 - ny };
    setFromRgb(hsvToRgb(hsv.h, hsv.s, hsv.v), "hsv");
  };
  pickerCanvas.addEventListener("pointerdown", (e) => {
    if (e.button !== 0) return;
    draggingRect = true;
    pickerCanvas.setPointerCapture(e.pointerId);
    updateRectFromPointer(e);
  });
  pickerCanvas.addEventListener("pointermove", (e) => {
    if (draggingRect) updateRectFromPointer(e);
  });
  const endRectDrag = (e: PointerEvent) => {
    if (!draggingRect) return;
    draggingRect = false;
    if (pickerCanvas.hasPointerCapture(e.pointerId)) {
      pickerCanvas.releasePointerCapture(e.pointerId);
    }
    pushLocalSnapshot();
  };
  pickerCanvas.addEventListener("pointerup", endRectDrag);
  pickerCanvas.addEventListener("pointercancel", endRectDrag);

  // Interactions: Sliders & Numeric Inputs
  const applyChannelValue = (idx: number, raw: number, commit: boolean) => {
    if (!Number.isFinite(raw)) return;
    if (activeTab === "oklch") {
      const prevMax = getMaxOklchChroma(oklch.l, oklch.h);
      const chromaRatio = prevMax > 0 ? clamp(oklch.c / prevMax, 0, 1) : 0;
      const next = { ...oklch };
      if (idx === 0) {
        next.l = clamp(raw, 0, 100);
        next.c = chromaRatio * getMaxOklchChroma(next.l, next.h);
      } else if (idx === 1) {
        next.c = (clamp(raw, 0, 100) / 100) * prevMax;
      } else {
        next.h = ((raw % 360) + 360) % 360;
        next.c = chromaRatio * getMaxOklchChroma(next.l, next.h);
      }
      oklch = next;
      if (idx === 2 && chromaRatio < 0.01) {
        const refRgb = oklchToRgb(65, 0.2, next.h);
        hsv = { ...hsv, h: rgbToHsv(refRgb.r, refRgb.g, refRgb.b, hsv.h).h };
      }
      setFromRgb(oklchToRgb(next.l, next.c, next.h), "oklch", commit);
    } else if (activeTab === "hsl") {
      const next = { ...hsl };
      if (idx === 0) next.h = clamp(raw, 0, 360) % 360;
      else if (idx === 1) next.s = clamp(raw, 0, 100);
      else next.l = clamp(raw, 0, 100);
      hsl = next;
      if (idx === 0) hsv = { ...hsv, h: next.h };
      setFromRgb(hslToRgb(next.h, next.s, next.l), "hsl", commit);
    } else {
      const next = { ...rgb };
      if (idx === 0) next.r = clamp(Math.round(raw), 0, 255);
      else if (idx === 1) next.g = clamp(Math.round(raw), 0, 255);
      else next.b = clamp(Math.round(raw), 0, 255);
      setFromRgb(next, "rgb", commit);
    }
  };

  channelControls.forEach((ctrl, idx) => {
    const valueFromPointer = (clientX: number): number => {
      const rect = ctrl.barEl.getBoundingClientRect();
      const ratio = rect.width > 0 ? clamp((clientX - rect.left) / rect.width, 0, 1) : 0;
      return ctrl.min + ratio * (ctrl.max - ctrl.min);
    };

    ctrl.barWrapEl.addEventListener("pointerdown", (e) => {
      if (e.button !== 0) return;
      e.preventDefault();
      e.stopPropagation();
      ctrl.barWrapEl.setPointerCapture(e.pointerId);
      const releaseCursor = lockEwResizeCursor();
      applyChannelValue(idx, valueFromPointer(e.clientX), false);

      const onMove = (ev: PointerEvent) => {
        applyChannelValue(idx, valueFromPointer(ev.clientX), false);
      };
      const onUp = (ev: PointerEvent) => {
        releaseCursor();
        if (ctrl.barWrapEl.hasPointerCapture(ev.pointerId)) {
          ctrl.barWrapEl.releasePointerCapture(ev.pointerId);
        }
        ctrl.barWrapEl.removeEventListener("pointermove", onMove);
        ctrl.barWrapEl.removeEventListener("pointerup", onUp);
        ctrl.barWrapEl.removeEventListener("pointercancel", onUp);
        pushLocalSnapshot();
      };
      ctrl.barWrapEl.addEventListener("pointermove", onMove);
      ctrl.barWrapEl.addEventListener("pointerup", onUp);
      ctrl.barWrapEl.addEventListener("pointercancel", onUp);
    });

    ctrl.numberEl.addEventListener("input", () => {
      applyChannelValue(idx, Number(ctrl.numberEl.value), false);
    });
    ctrl.numberEl.addEventListener("change", () => {
      applyChannelValue(idx, Number(ctrl.numberEl.value), true);
    });
  });

  hexInput.addEventListener("change", () => {
    const parsed = parseColorText(hexInput.value);
    if (parsed) {
      setFromRgb(parsed, "external", true);
    } else {
      syncAllUI();
    }
  });

  let copyResetTimer: number | null = null;
  copyHexBtn.addEventListener("click", () => {
    const hex = packedToHex(workingColor).toUpperCase();
    void navigator.clipboard?.writeText(hex).catch(() => {});
    copyHexBtn.classList.add("is-copied");
    if (copyResetTimer !== null) window.clearTimeout(copyResetTimer);
    copyResetTimer = window.setTimeout(() => {
      copyResetTimer = null;
      copyHexBtn.classList.remove("is-copied");
    }, 650);
  });

  pasteHexBtn.addEventListener("click", async () => {
    try {
      const text = await navigator.clipboard?.readText();
      if (!text) return;
      const parsed = parseColorText(text);
      if (parsed) {
        setFromRgb(parsed, "external", true);
      }
    } catch {
      // Clipboard read denied or unavailable.
    }
  });

  curSwatch.addEventListener("click", () => {
    setFromRgb({ r: ir, g: ig, b: ib }, "external", true);
  });

  // Populate top 10-color MRU swatch strip
  for (const packed of displayHistory) {
    const hex = packedToHex(packed);
    const cell = document.createElement("button");
    cell.type = "button";
    cell.className = "pryma-color-modal-history-cell";
    cell.style.backgroundColor = hex;
    cell.title = hex.toUpperCase();
    cell.addEventListener("click", () => {
      const [r, g, b] = unpackRgba(packed);
      setFromRgb({ r, g, b }, "external", true);
    });
    historyRowEl.appendChild(cell);
  }

  const undoLocal = () => {
    if (localHistoryIndex <= 0) return;
    localHistoryIndex--;
    const [r, g, b] = unpackRgba(localHistory[localHistoryIndex]);
    setFromRgb({ r, g, b }, "external", false);
  };

  const redoLocal = () => {
    if (localHistoryIndex >= localHistory.length - 1) return;
    localHistoryIndex++;
    const [r, g, b] = unpackRgba(localHistory[localHistoryIndex]);
    setFromRgb({ r, g, b }, "external", false);
  };

  const positionNextToHud = () => {
    const modalRect = modal.getBoundingClientRect();
    const vpRect = hub.ui.viewport.getBoundingClientRect();
    const hudEl = hub.ui.viewport.querySelector<HTMLElement>(
      ".pryma-viewport-color-hud"
    );
    const hudRect = hudEl ? hudEl.getBoundingClientRect() : null;
    const gap = 10;

    let left: number;
    let top: number;
    const isLeftHanded = hub.handedness === "left";
    if (hudRect && hudRect.width > 0 && hudRect.height > 0) {
      left = isLeftHanded
        ? hudRect.right + gap
        : hudRect.left - modalRect.width - gap;
      top = hudRect.bottom - modalRect.height;
    } else {
      left = isLeftHanded
        ? vpRect.left + 12
        : vpRect.right - modalRect.width - 12;
      top = vpRect.bottom - modalRect.height - 12;
    }

    left = Math.max(8, Math.min(window.innerWidth - modalRect.width - 8, left));
    top = Math.max(8, Math.min(window.innerHeight - modalRect.height - 8, top));
    modal.style.left = `${Math.round(left)}px`;
    modal.style.top = `${Math.round(top)}px`;
  };

  const cleanup = () => {
    unsubWillChange();
    unsubTabsChanged();
    window.removeEventListener("resize", positionNextToHud);
    overlay.removeEventListener("pointerdown", onOverlayPointerDown);
    overlay.removeEventListener("pointerup", onOverlayPointerUp);
    overlay.removeEventListener("pointercancel", onOverlayPointerCancel);
    detachGuards();
    overlay.remove();
    activeColorModal = null;
    hub.isGlobalHistoryLocked = prevHistoryLock;
  };

  const cancel = () => {
    cleanup();
    custom?.onCancel?.();
  };

  const commit = () => {
    if (document.activeElement === hexInput) {
      const parsed = parseColorText(hexInput.value);
      if (parsed) {
        setFromRgb(parsed, "external", false);
      }
    }
    const before = (initialColor | 0xff000000) >>> 0;
    const after = workingColor;
    cleanup();
    if (custom) {
      if (before !== after) {
        custom.onCommit(after);
      } else {
        custom.onCancel?.();
      }
      return;
    }
    if (before === after) return;

    const cmd: Command = {
      id: `color-pick-${Date.now().toString(36)}`,
      label: target === "primary" ? "Change Primary Color" : "Change Secondary Color",
      execute: () => {
        if (target === "primary") {
          hub.doc.setPrimaryColor(after);
        } else {
          hub.doc.setSecondaryColor(after);
        }
      },
      undo: () => {
        if (target === "primary") {
          hub.doc.setPrimaryColor(before);
        } else {
          hub.doc.setSecondaryColor(before);
        }
      },
    };
    hub.history.execute(cmd);
    hub.events.emit("color:used", { color: after });
  };

  // Clicking outside the panel on the transparent blocking overlay confirms and closes.
  // Absorb both pointerdown and pointerup so nothing draws or clicks underneath.
  let pressedOverlay = false;
  const onOverlayPointerDown = (e: PointerEvent) => {
    if (e.target === overlay && e.button === 0) {
      e.preventDefault();
      e.stopPropagation();
      pressedOverlay = true;
    }
  };
  const onOverlayPointerUp = (e: PointerEvent) => {
    if (!pressedOverlay) return;
    pressedOverlay = false;
    if (e.target === overlay && e.button === 0) {
      e.preventDefault();
      e.stopPropagation();
      commit();
    }
  };
  const onOverlayPointerCancel = () => {
    pressedOverlay = false;
  };
  overlay.addEventListener("pointerdown", onOverlayPointerDown);
  overlay.addEventListener("pointerup", onOverlayPointerUp);
  overlay.addEventListener("pointercancel", onOverlayPointerCancel);

  const onKeyDown = (e: KeyboardEvent): boolean => {
    if (e.key === "Enter" && !(document.activeElement instanceof HTMLButtonElement)) {
      e.preventDefault();
      e.stopPropagation();
      commit();
      return true;
    }
    if (!isInputFocused(e.target)) {
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === "z") {
        e.preventDefault();
        e.stopPropagation();
        if (e.shiftKey) {
          redoLocal();
        } else {
          undoLocal();
        }
        return true;
      }
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === "y") {
        e.preventDefault();
        e.stopPropagation();
        redoLocal();
        return true;
      }
    }
    return false;
  };

  const detachGuards = attachBlockingModalGuards(overlay, modal, {
    onEscape: cancel,
    allowInputKeys: true,
    onKeyDown,
  });
  const unsubWillChange = hub.events.on("tabs:will-change", () => {
    cancel();
  });
  const unsubTabsChanged = hub.events.on("tabs:changed", ({ activeTabId }) => {
    if (activeTabId !== openedTabId) {
      cancel();
    }
  });

  syncAllUI();
  positionNextToHud();
  window.addEventListener("resize", positionNextToHud);

  modal.focus();
}
