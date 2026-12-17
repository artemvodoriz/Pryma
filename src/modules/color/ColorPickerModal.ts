import {
  attachFloatingWindowDrag,
  attachLabelScrub,
  getViewportBottomRightPos,
  hexToPacked,
  packedToHex,
  packRgba,
  unpackRgba,
  type Command,
  type PackedColor,
  type PrymaHub,
} from "../../core";
import {
  clamp,
  hslToRgb,
  oklchToRgb,
  rgbToCss,
  rgbToHsl,
  rgbToOklch,
  type HslColor,
  type OklchColor,
  type RgbColor,
} from "./colorMath";

type ColorTab = "oklch" | "hsl" | "rgb";

interface ChannelControl {
  labelEl: HTMLElement;
  barEl: HTMLElement;
  handleEl: HTMLDivElement;
  numberEl: HTMLInputElement;
  min: number;
  max: number;
  step: number;
}

let activeColorModal: HTMLElement | null = null;
let lastColorModalPos: { left: number; top: number } | null = null;

/**
 * Opens the expanded floating color picker modal for Primary or Secondary color,
 * with a large 2D picker, OKLCH/HSL/RGB sliders, Current vs New comparison,
 * local Cmd/Ctrl+Z history while open, and a single global history Command on OK.
 */
export function openColorPickerModal(
  hub: PrymaHub,
  target: "primary" | "secondary",
  initialTab: ColorTab = "oklch"
): void {
  if (activeColorModal) {
    activeColorModal.focus();
    return;
  }

  const state = hub.doc.getState();
  const initialColor: PackedColor =
    target === "primary" ? state.primaryColor : state.secondaryColor;
  const [ir, ig, ib] = unpackRgba(initialColor);

  let workingColor: PackedColor = (initialColor | 0xff000000) >>> 0;
  let rgb: RgbColor = { r: ir, g: ig, b: ib };
  let hsl: HslColor = rgbToHsl(ir, ig, ib);
  let oklch: OklchColor = rgbToOklch(ir, ig, ib);
  let activeTab: ColorTab = initialTab;

  const localHistory: PackedColor[] = [workingColor];
  let localHistoryIndex = 0;

  hub.isGlobalHistoryLocked = true;

  const modal = document.createElement("div");
  modal.className = "pryma-modal pryma-levels-modal pryma-color-modal";
  modal.tabIndex = -1;
  activeColorModal = modal;
  modal.addEventListener("pointerdown", (e) => e.stopPropagation());

  const titleEl = document.createElement("div");
  titleEl.className = "pryma-modal-title";
  titleEl.textContent =
    target === "primary" ? "Primary Color" : "Secondary Color";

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

  const hexInput = document.createElement("input");
  hexInput.type = "text";
  hexInput.className = "pryma-hex-input pryma-color-modal-hex";
  hexInput.maxLength = 7;
  hexInput.spellcheck = false;
  hexInput.title = "Hex color (#RRGGBB)";
  hexInput.addEventListener("focus", () => hexInput.select());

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

  topMeta.append(hexInput, tabsEl);
  topRow.append(compareBox, topMeta);

  // Large 2D picker canvas
  const pickerCanvas = document.createElement("canvas");
  pickerCanvas.className = "pryma-color-modal-rect";
  pickerCanvas.width = 308;
  pickerCanvas.height = 200;
  const pickerCtx = pickerCanvas.getContext("2d")!;
  const rectOffscreen = document.createElement("canvas");
  rectOffscreen.width = 160;
  rectOffscreen.height = 110;
  const rectOffscreenCtx = rectOffscreen.getContext("2d")!;
  const rectOffscreenImage = rectOffscreenCtx.createImageData(160, 110);

  modal.append(titleEl, topRow, pickerCanvas);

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
      barEl,
      handleEl,
      numberEl,
      min: 0,
      max: 100,
      step: 1,
    });
  }

  // Standard modal footer (Cancel / OK)
  const footer = document.createElement("div");
  footer.className = "pryma-modal-footer";

  const cancelBtn = document.createElement("button");
  cancelBtn.type = "button";
  cancelBtn.className = "pryma-btn-compact";
  cancelBtn.textContent = "Cancel";

  const okBtn = document.createElement("button");
  okBtn.type = "button";
  okBtn.className = "pryma-btn-compact is-active";
  okBtn.textContent = "OK";

  footer.append(cancelBtn, okBtn);
  modal.appendChild(footer);
  document.body.appendChild(modal);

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
    source: ColorTab | "external",
    pushHistory = false
  ) => {
    rgb = {
      r: clamp(Math.round(next.r), 0, 255),
      g: clamp(Math.round(next.g), 0, 255),
      b: clamp(Math.round(next.b), 0, 255),
    };
    if (source !== "hsl") hsl = rgbToHsl(rgb.r, rgb.g, rgb.b, hsl.h);
    if (source !== "oklch") oklch = rgbToOklch(rgb.r, rgb.g, rgb.b, oklch.h);
    workingColor = packRgba(rgb.r, rgb.g, rgb.b, 255);
    syncAllUI();
    if (pushHistory) pushLocalSnapshot();
  };

  const renderPickerRect = () => {
    const w = rectOffscreen.width;
    const h = rectOffscreen.height;
    const data = rectOffscreenImage.data;

    for (let y = 0; y < h; y++) {
      const ny = y / (h - 1);
      for (let x = 0; x < w; x++) {
        const nx = x / (w - 1);
        let c: RgbColor;
        if (activeTab === "rgb") {
          c = {
            r: Math.round(nx * 255),
            g: Math.round((1 - ny) * 255),
            b: rgb.b,
          };
        } else if (activeTab === "hsl") {
          c = hslToRgb(nx * 360, hsl.s, (1 - ny) * 100);
        } else {
          c = oklchToRgb((1 - ny) * 100, oklch.c, nx * 360);
        }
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

    let mxNorm = 0;
    let myNorm = 0;
    if (activeTab === "rgb") {
      mxNorm = rgb.r / 255;
      myNorm = 1 - rgb.g / 255;
    } else if (activeTab === "hsl") {
      mxNorm = hsl.h / 360;
      myNorm = 1 - hsl.l / 100;
    } else {
      mxNorm = oklch.h / 360;
      myNorm = 1 - oklch.l / 100;
    }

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
              label: "Lightness",
              min: 0,
              max: 100,
              step: 1,
              value: Math.round(oklch.l),
              gradient: `linear-gradient(to right, ${rgbToCss(oklchToRgb(0, oklch.c, oklch.h))}, ${rgbToCss(oklchToRgb(50, oklch.c, oklch.h))}, ${rgbToCss(oklchToRgb(100, oklch.c, oklch.h))})`,
            },
            {
              label: "Chroma",
              min: 0,
              max: 0.37,
              step: 0.01,
              value: Number(oklch.c.toFixed(2)),
              gradient: `linear-gradient(to right, ${rgbToCss(oklchToRgb(oklch.l, 0, oklch.h))}, ${rgbToCss(oklchToRgb(oklch.l, 0.18, oklch.h))}, ${rgbToCss(oklchToRgb(oklch.l, 0.37, oklch.h))})`,
            },
            {
              label: "Hue",
              min: 0,
              max: 360,
              step: 1,
              value: Math.round(oklch.h),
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
      ctrl.numberEl.value = String(spec.value);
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

  // Interactions: 2D rect
  let draggingRect = false;
  const updateRectFromPointer = (e: PointerEvent) => {
    const rect = pickerCanvas.getBoundingClientRect();
    const nx = clamp((e.clientX - rect.left) / Math.max(1, rect.width), 0, 1);
    const ny = clamp((e.clientY - rect.top) / Math.max(1, rect.height), 0, 1);
    if (activeTab === "rgb") {
      setFromRgb({ r: nx * 255, g: (1 - ny) * 255, b: rgb.b }, "rgb");
    } else if (activeTab === "hsl") {
      const h = Math.round(nx * 360) % 360;
      const l = Math.round((1 - ny) * 100);
      hsl = { ...hsl, h, l };
      setFromRgb(hslToRgb(h, hsl.s, l), "hsl");
    } else {
      const h = Math.round(nx * 360) % 360;
      const l = Math.round((1 - ny) * 100);
      oklch = { ...oklch, h, l };
      setFromRgb(oklchToRgb(l, oklch.c, h), "oklch");
    }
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
      const next = { ...oklch };
      if (idx === 0) next.l = clamp(raw, 0, 100);
      else if (idx === 1) next.c = clamp(raw, 0, 0.37);
      else next.h = clamp(raw, 0, 360) % 360;
      oklch = next;
      setFromRgb(oklchToRgb(next.l, next.c, next.h), "oklch", commit);
    } else if (activeTab === "hsl") {
      const next = { ...hsl };
      if (idx === 0) next.h = clamp(raw, 0, 360) % 360;
      else if (idx === 1) next.s = clamp(raw, 0, 100);
      else next.l = clamp(raw, 0, 100);
      hsl = next;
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
      const raw = ctrl.min + ratio * (ctrl.max - ctrl.min);
      return ctrl.step < 1 ? Math.round(raw * 100) / 100 : Math.round(raw);
    };

    ctrl.barEl.addEventListener("pointerdown", (e) => {
      if (e.button !== 0) return;
      e.preventDefault();
      e.stopPropagation();
      ctrl.barEl.setPointerCapture(e.pointerId);
      applyChannelValue(idx, valueFromPointer(e.clientX), false);

      const onMove = (ev: PointerEvent) => {
        applyChannelValue(idx, valueFromPointer(ev.clientX), false);
      };
      const onUp = (ev: PointerEvent) => {
        ctrl.barEl.releasePointerCapture(ev.pointerId);
        ctrl.barEl.removeEventListener("pointermove", onMove);
        ctrl.barEl.removeEventListener("pointerup", onUp);
        ctrl.barEl.removeEventListener("pointercancel", onUp);
        pushLocalSnapshot();
      };
      ctrl.barEl.addEventListener("pointermove", onMove);
      ctrl.barEl.addEventListener("pointerup", onUp);
      ctrl.barEl.addEventListener("pointercancel", onUp);
    });

    ctrl.numberEl.addEventListener("input", () => {
      applyChannelValue(idx, Number(ctrl.numberEl.value), false);
    });
    ctrl.numberEl.addEventListener("change", () => {
      applyChannelValue(idx, Number(ctrl.numberEl.value), true);
    });
  });

  hexInput.addEventListener("change", () => {
    const val = hexInput.value.trim();
    const normalized = val.startsWith("#") ? val : `#${val}`;
    if (/^#[0-9a-fA-F]{6}$/.test(normalized)) {
      const [r, g, b] = unpackRgba(hexToPacked(normalized));
      setFromRgb({ r, g, b }, "external", true);
    } else {
      syncAllUI();
    }
  });

  curSwatch.addEventListener("click", () => {
    setFromRgb({ r: ir, g: ig, b: ib }, "external", true);
  });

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

  const cleanup = () => {
    window.removeEventListener("keydown", onKeyDown, true);
    detachDrag();
    modal.remove();
    activeColorModal = null;
    hub.isGlobalHistoryLocked = false;
  };

  const cancel = () => {
    cleanup();
  };

  const commit = () => {
    const before = (initialColor | 0xff000000) >>> 0;
    const after = workingColor;
    cleanup();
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
  };

  cancelBtn.addEventListener("click", cancel);
  okBtn.addEventListener("click", commit);

  const onKeyDown = (e: KeyboardEvent) => {
    if (e.key === "Escape") {
      e.preventDefault();
      e.stopPropagation();
      cancel();
      return;
    }
    if (e.key === "Enter" && !(document.activeElement instanceof HTMLButtonElement)) {
      e.preventDefault();
      e.stopPropagation();
      commit();
      return;
    }
    if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === "z") {
      e.preventDefault();
      e.stopPropagation();
      if (e.shiftKey) {
        redoLocal();
      } else {
        undoLocal();
      }
      return;
    }
    if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === "y") {
      e.preventDefault();
      e.stopPropagation();
      redoLocal();
    }
  };

  window.addEventListener("keydown", onKeyDown, true);

  syncAllUI();

  const defaultPos = getViewportBottomRightPos(hub.ui.viewport, modal);
  const detachDrag = attachFloatingWindowDrag(
    modal,
    titleEl,
    lastColorModalPos ?? defaultPos,
    (pos) => {
      lastColorModalPos = pos;
    }
  );

  modal.focus();
}
