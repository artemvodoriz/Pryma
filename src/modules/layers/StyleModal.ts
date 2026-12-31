import { listen } from "@tauri-apps/api/event";
import {
  applyStyleItem,
  attachBlockingModalGuards,
  attachFloatingWindowDrag,
  attachLabelScrub,
  BLEND_MODE_LABELS,
  blendRgb,
  buildUnifiedLayerBuffer,
  cloneFxItem,
  cloneFxList,
  cloneLayerOverscan,
  computeFxPadding,
  createSelectDropdown,
  extractWindowFromUnified,
  FX_KIND_LABELS,
  generateFxId,
  getNodeFxList,
  getViewportBottomRightPos,
  packRgba,
  sampleGradientMapColor,
  type BlendMode,
  type Command,
  type DocumentNode,
  type LayerFxItem,
  type LayerOverscan,
  type OutlineAdaptPalette,
  type OutlineCornerMode,
  type OutlinePixelMode,
  type OutlinePosition,
  type PrymaHub,
} from "../../core";
import { collectNestedLayers } from "./bakeAdjustment";

export type StyleFxKind = "outline" | "overlay" | "shadow-glow";
export type StyleFxItem = Extract<LayerFxItem, { category: "style" }>;

const STYLE_BLEND_MODES: readonly BlendMode[] = [
  "normal",
  "multiply",
  "darken",
  "deep-shadow",
  "screen",
  "linear-dodge",
  "surface-light",
  "neon",
  "overlay",
  "soft-light",
  "color",
  "difference",
  "saturation",
];

const styleClipboard = new Map<StyleFxKind, StyleFxItem>();
const lastWindowPos = new Map<StyleFxKind, { left: number; top: number }>();
let activeStyleCleanup: (() => void) | null = null;

function packedToHex(packed: number): string {
  const r = (packed & 0xff).toString(16).padStart(2, "0");
  const g = ((packed >>> 8) & 0xff).toString(16).padStart(2, "0");
  const b = ((packed >>> 16) & 0xff).toString(16).padStart(2, "0");
  return `#${r}${g}${b}`;
}

function createDefaultStyleItem(kind: StyleFxKind, id: string): StyleFxItem {
  switch (kind) {
    case "outline":
      return {
        id,
        category: "style",
        kind,
        enabled: true,
        params: {
          color: packRgba(0, 0, 0, 255),
          size: 1,
          position: "outside",
          opacity: 100,
          pixelMode: "crisp",
          corners: "round",
        },
      };
    case "overlay":
      return {
        id,
        category: "style",
        kind,
        enabled: true,
        params: {
          mode: "solid",
          color: packRgba(255, 255, 255, 255),
          stops: [
            { position: 0, color: packRgba(255, 196, 84, 255) },
            { position: 1, color: packRgba(240, 78, 128, 255) },
          ],
          angleDeg: 90,
          blendMode: "normal",
          opacity: 100,
        },
      };
    case "shadow-glow":
      return {
        id,
        category: "style",
        kind,
        enabled: true,
        params: {
          mode: "outer",
          color: packRgba(0, 0, 0, 255),
          offsetX: 2,
          offsetY: 2,
          blur: 0,
          spread: 0,
          opacity: 55,
          blendMode: "normal",
        },
      };
  }
}

/**
 * Bakes a single style FX item into layer pixels while expanding `layer.overscan`
 * so outside outlines, drop shadows, and outer glows are never clipped.
 */
export function bakeStyleIntoLayerBuffers(
  pixels: Uint32Array,
  overscan: LayerOverscan | undefined,
  docW: number,
  docH: number,
  item: StyleFxItem
): { pixels: Uint32Array; overscan: LayerOverscan | undefined } {
  const pad = computeFxPadding([item]);
  const unified = buildUnifiedLayerBuffer(pixels, overscan, docW, docH);
  const extW = unified.width + pad.left + pad.right;
  const extH = unified.height + pad.top + pad.bottom;
  const extBuf = new Uint32Array(extW * extH);
  for (let y = 0; y < unified.height; y++) {
    const srcRow = y * unified.width;
    const dstRow = (y + pad.top) * extW + pad.left;
    extBuf.set(unified.pixels.subarray(srcRow, srcRow + unified.width), dstRow);
  }
  applyStyleItem(extBuf, extW, extH, item, blendRgb, sampleGradientMapColor);
  return extractWindowFromUnified(
    {
      minX: unified.minX - pad.left,
      minY: unified.minY - pad.top,
      width: extW,
      height: extH,
      pixels: extBuf,
    },
    { x: 0, y: 0, w: docW, h: docH }
  );
}

function cloneStyle(item: StyleFxItem): StyleFxItem {
  return cloneFxItem(item) as StyleFxItem;
}

/**
 * Opens a compact floating editor window for any Style FX item
 * (`outline`, `overlay`, `shadow-glow`), following `.pryma-levels-modal`.
 */
export function openStyleModal(options: {
  hub: PrymaHub;
  node: DocumentNode;
  kind: StyleFxKind;
  fxId?: string;
}): void {
  const { hub, node, kind } = options;

  if (activeStyleCleanup) {
    activeStyleCleanup();
  }

  const beforeFx = cloneFxList(getNodeFxList(node));
  const baseList = beforeFx ? cloneFxList(beforeFx)! : [];
  const existingIdx = options.fxId
    ? baseList.findIndex((i) => i.id === options.fxId && i.kind === kind)
    : -1;
  const isNew = existingIdx === -1;
  const targetId = isNew ? generateFxId(kind) : baseList[existingIdx].id;
  const initialItem: StyleFxItem =
    !isNew && baseList[existingIdx].category === "style"
      ? cloneStyle(baseList[existingIdx] as StyleFxItem)
      : createDefaultStyleItem(kind, targetId);

  let working: StyleFxItem = cloneStyle(initialItem);
  const localHistory: StyleFxItem[] = [cloneStyle(working)];
  let localHistoryIndex = 0;
  let lastUndoRedoAt = 0;
  let closed = false;

  const prevHistoryLock = hub.isGlobalHistoryLocked;
  hub.isGlobalHistoryLocked = true;

  const buildNextFx = (item: StyleFxItem): LayerFxItem[] => {
    const next = cloneFxList(baseList) ?? [];
    const cloned = cloneStyle(item);
    const idx = next.findIndex((i) => i.id === targetId);
    if (idx !== -1) next[idx] = cloned;
    else next.push(cloned);
    return next;
  };

  const applyLivePreview = (item: StyleFxItem): void => {
    hub.doc.updateNodeProps(node.id, { fx: buildNextFx(item) });
  };

  const restoreBefore = (): void => {
    hub.doc.updateNodeProps(node.id, { fx: cloneFxList(beforeFx) });
  };

  const pushLocalState = (item: StyleFxItem): void => {
    const cur = localHistory[localHistoryIndex];
    if (cur && JSON.stringify(cur.params) === JSON.stringify(item.params)) return;
    if (localHistoryIndex < localHistory.length - 1) {
      localHistory.splice(localHistoryIndex + 1);
    }
    localHistory.push(cloneStyle(item));
    if (localHistory.length > 100) localHistory.shift();
    else localHistoryIndex += 1;
  };

  const overlay = document.createElement("div");
  overlay.className = "pryma-modal-overlay";

  const modal = document.createElement("div");
  modal.className = "pryma-modal pryma-levels-modal pryma-style-modal";
  modal.tabIndex = -1;
  modal.addEventListener("pointerdown", (e) => e.stopPropagation());
  modal.addEventListener("pointerup", (e) => e.stopPropagation());
  overlay.appendChild(modal);

  const titleEl = document.createElement("div");
  titleEl.className = "pryma-modal-title pryma-levels-title";
  titleEl.textContent = `${FX_KIND_LABELS[kind]} — ${node.name}`;
  modal.appendChild(titleEl);

  const controls = document.createElement("div");
  controls.className = "pryma-filter-controls";
  modal.appendChild(controls);

  const syncers: Array<() => void> = [];

  const pickColor = (
    title: string,
    getColor: () => number,
    setColor: (c: number) => void
  ) => {
    const before = getColor();
    hub.events.emit("color:pick-custom", {
      initialColor: before,
      title,
      onPreview: (c) => {
        if (closed) return;
        setColor(c >>> 0);
        syncAll();
        applyLivePreview(working);
      },
      onCommit: (c) => {
        if (closed) return;
        setColor(c >>> 0);
        syncAll();
        applyLivePreview(working);
        pushLocalState(working);
      },
      onCancel: () => {
        if (closed) return;
        setColor(before);
        syncAll();
        applyLivePreview(working);
      },
    });
  };

  const makeColorRow = (
    label: string,
    getColor: () => number,
    setColor: (c: number) => void
  ): HTMLElement => {
    const row = document.createElement("div");
    row.className = "pryma-filter-opt-row";
    const lbl = document.createElement("span");
    lbl.className = "pryma-levels-section-label";
    lbl.textContent = label;
    const swatch = document.createElement("button");
    swatch.type = "button";
    swatch.className = "pryma-gradmap-swatch";
    swatch.addEventListener("click", () => pickColor(label, getColor, setColor));
    syncers.push(() => {
      swatch.style.backgroundColor = packedToHex(getColor());
    });
    row.append(lbl, swatch);
    return row;
  };

  const makeNumField = (opts: {
    label: string;
    min: number;
    max: number;
    get: () => number;
    set: (v: number) => void;
  }): HTMLElement => {
    const group = document.createElement("div");
    group.className = "pryma-option-group";
    const lbl = document.createElement("span");
    lbl.className = "pryma-option-label";
    lbl.textContent = opts.label;
    const input = document.createElement("input");
    input.type = "number";
    input.min = String(opts.min);
    input.max = String(opts.max);
    input.className = "pryma-option-input pryma-levels-num-input";
    attachLabelScrub(lbl, input, { dispatchChangeLive: false });
    const clamp = (v: number) =>
      Math.max(opts.min, Math.min(opts.max, Math.round(v)));
    input.addEventListener("input", () => {
      const parsed = Number(input.value);
      if (Number.isNaN(parsed)) return;
      opts.set(clamp(parsed));
      applyLivePreview(working);
    });
    input.addEventListener("change", () => {
      const parsed = Number(input.value);
      if (!Number.isNaN(parsed)) opts.set(clamp(parsed));
      syncAll();
      pushLocalState(working);
    });
    syncers.push(() => {
      input.value = String(Math.round(opts.get()));
    });
    group.append(lbl, input);
    return group;
  };

  if (working.kind === "outline") {
    const strokeLabel = document.createElement("div");
    strokeLabel.className = "pryma-levels-section-label";
    strokeLabel.textContent = "Stroke";
    controls.appendChild(strokeLabel);

    const row1 = document.createElement("div");
    row1.className = "pryma-filter-opt-row";
    const posSelect = createSelectDropdown<OutlinePosition>({
      className: "pryma-layers-select pryma-gradmap-blend-select",
      items: [
        { value: "outside", label: "Outside" },
        { value: "inside", label: "Inside" },
      ],
      value: working.params.position,
      onChange: (pos) => {
        if (working.kind === "outline") {
          working.params.position = pos;
          applyLivePreview(working);
          pushLocalState(working);
        }
      },
    });
    const modeSelect = createSelectDropdown<OutlinePixelMode>({
      className: "pryma-layers-select pryma-gradmap-dither-select",
      items: [
        { value: "crisp", label: "Crisp" },
        { value: "smooth", label: "Smooth" },
      ],
      value: working.params.pixelMode,
      onChange: (pm) => {
        if (working.kind === "outline") {
          working.params.pixelMode = pm;
          applyLivePreview(working);
          pushLocalState(working);
        }
      },
    });
    syncers.push(() => {
      if (working.kind === "outline") {
        posSelect.setValue(working.params.position);
        modeSelect.setValue(working.params.pixelMode);
      }
    });
    row1.append(posSelect.element, modeSelect.element);
    controls.appendChild(row1);

    const cornerRow = document.createElement("div");
    cornerRow.className = "pryma-fx-hub-card-color-row";
    const cornerLbl = document.createElement("span");
    cornerLbl.className = "pryma-option-label";
    cornerLbl.textContent = "Corners";
    const cornerSelect = createSelectDropdown<OutlineCornerMode>({
      className: "pryma-layers-select pryma-gradmap-blend-select",
      items: [
        { value: "round", label: "Round" },
        { value: "sharp", label: "Sharp" },
        { value: "smart", label: "Smart 90°" },
      ],
      value: working.params.corners ?? "round",
      onChange: (corners) => {
        if (working.kind === "outline") {
          working.params.corners = corners;
          applyLivePreview(working);
          pushLocalState(working);
        }
      },
    });
    syncers.push(() => {
      if (working.kind === "outline") {
        cornerSelect.setValue(working.params.corners ?? "round");
      }
    });
    cornerRow.append(cornerLbl, cornerSelect.element);
    controls.appendChild(cornerRow);

    const row2 = document.createElement("div");
    row2.className = "pryma-filter-opt-row";
    row2.append(
      makeNumField({
        label: "Size",
        min: 1,
        max: 32,
        get: () => (working.kind === "outline" ? working.params.size : 1),
        set: (v) => {
          if (working.kind === "outline") working.params.size = v;
        },
      }),
      makeNumField({
        label: "Opacity",
        min: 0,
        max: 100,
        get: () => (working.kind === "outline" ? working.params.opacity : 100),
        set: (v) => {
          if (working.kind === "outline") working.params.opacity = v;
        },
      })
    );
    controls.appendChild(row2);

    const colorLabel = document.createElement("div");
    colorLabel.className = "pryma-levels-section-label";
    colorLabel.textContent = "Color";
    controls.appendChild(colorLabel);

    const colorModeRow = document.createElement("div");
    colorModeRow.className = "pryma-style-seg";
    const solidOutlineBtn = document.createElement("button");
    solidOutlineBtn.type = "button";
    solidOutlineBtn.className = "pryma-btn-compact";
    solidOutlineBtn.textContent = "Solid";
    const adaptOutlineBtn = document.createElement("button");
    adaptOutlineBtn.type = "button";
    adaptOutlineBtn.className = "pryma-btn-compact";
    adaptOutlineBtn.textContent = "Adaptive";
    solidOutlineBtn.addEventListener("click", () => {
      if (working.kind === "outline") {
        working.params.colorMode = "solid";
        syncAll();
        applyLivePreview(working);
        pushLocalState(working);
      }
    });
    adaptOutlineBtn.addEventListener("click", () => {
      if (working.kind === "outline") {
        working.params.colorMode = "adaptive";
        syncAll();
        applyLivePreview(working);
        pushLocalState(working);
      }
    });
    colorModeRow.append(solidOutlineBtn, adaptOutlineBtn);
    controls.appendChild(colorModeRow);

    const solidColorWrap = makeColorRow(
      "Outline Color",
      () => (working.kind === "outline" ? working.params.color : 0),
      (c) => {
        if (working.kind === "outline") working.params.color = c;
      }
    );
    controls.appendChild(solidColorWrap);

    const adaptWrap = document.createElement("div");
    adaptWrap.style.display = "flex";
    adaptWrap.style.flexDirection = "column";
    adaptWrap.style.gap = "6px";
    const paletteRow = document.createElement("div");
    paletteRow.className = "pryma-fx-hub-card-color-row";
    const paletteLbl = document.createElement("span");
    paletteLbl.className = "pryma-option-label";
    paletteLbl.textContent = "Palette";
    const paletteSelect = createSelectDropdown<OutlineAdaptPalette>({
      className: "pryma-layers-select pryma-gradmap-blend-select",
      items: [
        { value: "auto", label: "Auto (Cluster)" },
        { value: "p2", label: "2 Colors" },
        { value: "p4", label: "4 Colors" },
        { value: "p12", label: "12 Colors" },
        { value: "p24", label: "24 Colors" },
        { value: "p32", label: "32 Colors" },
      ],
      value: working.params.adaptPalette ?? "auto",
      onChange: (pal) => {
        if (working.kind === "outline") {
          working.params.adaptPalette = pal;
          syncAll();
          applyLivePreview(working);
          pushLocalState(working);
        }
      },
    });
    paletteRow.append(paletteLbl, paletteSelect.element);
    adaptWrap.appendChild(paletteRow);

    const adaptRow0 = document.createElement("div");
    adaptRow0.className = "pryma-filter-opt-row";
    adaptRow0.append(
      makeNumField({
        label: "Colors",
        min: 1,
        max: 16,
        get: () => (working.kind === "outline" ? (working.params.adaptColors ?? 4) : 4),
        set: (v) => {
          if (working.kind === "outline") working.params.adaptColors = v;
        },
      }),
      makeNumField({
        label: "Group %",
        min: 0,
        max: 100,
        get: () => (working.kind === "outline" ? (working.params.adaptGroup ?? 60) : 60),
        set: (v) => {
          if (working.kind === "outline") working.params.adaptGroup = v;
        },
      })
    );
    const adaptRow1 = document.createElement("div");
    adaptRow1.className = "pryma-filter-opt-row";
    adaptRow1.append(
      makeNumField({
        label: "Lightness %",
        min: -100,
        max: 50,
        get: () => (working.kind === "outline" ? (working.params.adaptLightness ?? -55) : -55),
        set: (v) => {
          if (working.kind === "outline") working.params.adaptLightness = v;
        },
      }),
      makeNumField({
        label: "Hue Shift °",
        min: -60,
        max: 60,
        get: () => (working.kind === "outline" ? (working.params.adaptHueShift ?? 0) : 0),
        set: (v) => {
          if (working.kind === "outline") working.params.adaptHueShift = v;
        },
      })
    );
    const adaptRow2 = document.createElement("div");
    adaptRow2.className = "pryma-filter-opt-row";
    adaptRow2.append(
      makeNumField({
        label: "Contrast %",
        min: -100,
        max: 100,
        get: () => (working.kind === "outline" ? (working.params.adaptContrast ?? 0) : 0),
        set: (v) => {
          if (working.kind === "outline") working.params.adaptContrast = v;
        },
      }),
      makeNumField({
        label: "Chroma %",
        min: -100,
        max: 100,
        get: () => (working.kind === "outline" ? (working.params.adaptChroma ?? 15) : 15),
        set: (v) => {
          if (working.kind === "outline") working.params.adaptChroma = v;
        },
      })
    );
    adaptWrap.append(adaptRow0, adaptRow1, adaptRow2);
    controls.appendChild(adaptWrap);

    syncers.push(() => {
      if (working.kind === "outline") {
        const isAdapt = working.params.colorMode === "adaptive";
        solidOutlineBtn.classList.toggle("is-active", !isAdapt);
        adaptOutlineBtn.classList.toggle("is-active", isAdapt);
        solidColorWrap.style.display = isAdapt ? "none" : "";
        adaptWrap.style.display = isAdapt ? "flex" : "none";
        const pal = working.params.adaptPalette ?? "auto";
        paletteSelect.setValue(pal);
        adaptRow0.style.display = pal === "auto" ? "flex" : "none";
      }
    });

    const lightLabel = document.createElement("div");
    lightLabel.className = "pryma-levels-section-label";
    lightLabel.textContent = "Light & Breaks";
    controls.appendChild(lightLabel);

    const lightModeRow = document.createElement("div");
    lightModeRow.className = "pryma-style-seg";
    const lightOffBtn = document.createElement("button");
    lightOffBtn.type = "button";
    lightOffBtn.className = "pryma-btn-compact";
    lightOffBtn.textContent = "Off";
    const lightOnBtn = document.createElement("button");
    lightOnBtn.type = "button";
    lightOnBtn.className = "pryma-btn-compact";
    lightOnBtn.textContent = "On";
    lightOffBtn.addEventListener("click", () => {
      if (working.kind === "outline") {
        working.params.lightEnabled = false;
        syncAll();
        applyLivePreview(working);
        pushLocalState(working);
      }
    });
    lightOnBtn.addEventListener("click", () => {
      if (working.kind === "outline") {
        working.params.lightEnabled = true;
        if (working.params.lightColor === undefined) {
          working.params.lightColor = packRgba(255, 230, 168, 255);
        }
        syncAll();
        applyLivePreview(working);
        pushLocalState(working);
      }
    });
    lightModeRow.append(lightOffBtn, lightOnBtn);
    controls.appendChild(lightModeRow);

    const lightWrap = document.createElement("div");
    lightWrap.style.display = "flex";
    lightWrap.style.flexDirection = "column";
    lightWrap.style.gap = "6px";
    lightWrap.appendChild(
      makeColorRow(
        "Light Color",
        () =>
          working.kind === "outline"
            ? (working.params.lightColor ?? packRgba(255, 230, 168, 255))
            : packRgba(255, 230, 168, 255),
        (c) => {
          if (working.kind === "outline") working.params.lightColor = c;
        }
      )
    );
    const lightRow1 = document.createElement("div");
    lightRow1.className = "pryma-filter-opt-row";
    lightRow1.append(
      makeNumField({
        label: "Angle °",
        min: 0,
        max: 360,
        get: () => (working.kind === "outline" ? (working.params.lightAngle ?? 225) : 225),
        set: (v) => {
          if (working.kind === "outline") working.params.lightAngle = v;
        },
      }),
      makeNumField({
        label: "Strength %",
        min: 0,
        max: 100,
        get: () => (working.kind === "outline" ? (working.params.lightStrength ?? 60) : 60),
        set: (v) => {
          if (working.kind === "outline") working.params.lightStrength = v;
        },
      })
    );
    const lightRow2 = document.createElement("div");
    lightRow2.className = "pryma-filter-opt-row";
    lightRow2.append(
      makeNumField({
        label: "Lit Break %",
        min: 0,
        max: 100,
        get: () => (working.kind === "outline" ? (working.params.litBreak ?? 0) : 0),
        set: (v) => {
          if (working.kind === "outline") working.params.litBreak = v;
        },
      }),
      makeNumField({
        label: "Skip Hi %",
        min: 0,
        max: 100,
        get: () => (working.kind === "outline" ? (working.params.skipHighlights ?? 0) : 0),
        set: (v) => {
          if (working.kind === "outline") working.params.skipHighlights = v;
        },
      })
    );
    lightWrap.append(lightRow1, lightRow2);
    controls.appendChild(lightWrap);

    syncers.push(() => {
      if (working.kind === "outline") {
        const lightOn = Boolean(working.params.lightEnabled);
        lightOffBtn.classList.toggle("is-active", !lightOn);
        lightOnBtn.classList.toggle("is-active", lightOn);
        lightWrap.style.display = lightOn ? "flex" : "none";
      }
    });
  } else if (working.kind === "overlay") {
    const modeRow = document.createElement("div");
    modeRow.className = "pryma-style-seg";
    const solidBtn = document.createElement("button");
    solidBtn.type = "button";
    solidBtn.className = "pryma-btn-compact";
    solidBtn.textContent = "Solid";
    const gradBtn = document.createElement("button");
    gradBtn.type = "button";
    gradBtn.className = "pryma-btn-compact";
    gradBtn.textContent = "Gradient";
    solidBtn.addEventListener("click", () => {
      if (working.kind === "overlay") {
        working.params.mode = "solid";
        syncAll();
        applyLivePreview(working);
        pushLocalState(working);
      }
    });
    gradBtn.addEventListener("click", () => {
      if (working.kind === "overlay") {
        working.params.mode = "gradient";
        if (!working.params.stops || working.params.stops.length < 2) {
          working.params.stops = [
            { position: 0, color: working.params.color },
            { position: 1, color: packRgba(255, 255, 255, 255) },
          ];
        }
        syncAll();
        applyLivePreview(working);
        pushLocalState(working);
      }
    });
    modeRow.append(solidBtn, gradBtn);
    controls.appendChild(modeRow);

    const solidRow = makeColorRow(
      "Overlay Color",
      () => (working.kind === "overlay" ? working.params.color : 0),
      (c) => {
        if (working.kind === "overlay") working.params.color = c;
      }
    );
    controls.appendChild(solidRow);

    const gradWrap = document.createElement("div");
    gradWrap.className = "pryma-style-grad-wrap";
    const swatchA = document.createElement("button");
    swatchA.type = "button";
    swatchA.className = "pryma-gradmap-swatch";
    swatchA.title = "Start color";
    const swatchB = document.createElement("button");
    swatchB.type = "button";
    swatchB.className = "pryma-gradmap-swatch";
    swatchB.title = "End color";
    const angleField = makeNumField({
      label: "Angle",
      min: 0,
      max: 360,
      get: () => (working.kind === "overlay" ? working.params.angleDeg ?? 90 : 90),
      set: (v) => {
        if (working.kind === "overlay") working.params.angleDeg = v;
      },
    });
    swatchA.addEventListener("click", () =>
      pickColor(
        "Start Color",
        () =>
          working.kind === "overlay" && working.params.stops?.[0]
            ? working.params.stops[0].color
            : 0,
        (c) => {
          if (working.kind === "overlay" && working.params.stops?.[0]) {
            working.params.stops[0].color = c;
          }
        }
      )
    );
    swatchB.addEventListener("click", () =>
      pickColor(
        "End Color",
        () =>
          working.kind === "overlay" && working.params.stops?.[1]
            ? working.params.stops[1].color
            : 0,
        (c) => {
          if (working.kind === "overlay" && working.params.stops?.[1]) {
            working.params.stops[1].color = c;
          }
        }
      )
    );
    gradWrap.append(swatchA, swatchB, angleField);
    controls.appendChild(gradWrap);

    const mixRow = document.createElement("div");
    mixRow.className = "pryma-gradmap-mix-row";
    const blendSelect = createSelectDropdown<BlendMode>({
      className: "pryma-layers-select pryma-gradmap-blend-select",
      items: STYLE_BLEND_MODES.map((m) => ({
        value: m,
        label: BLEND_MODE_LABELS[m],
      })),
      value: working.params.blendMode,
      onChange: (m) => {
        if (working.kind === "overlay") {
          working.params.blendMode = m;
          applyLivePreview(working);
          pushLocalState(working);
        }
      },
    });
    mixRow.append(
      blendSelect.element,
      makeNumField({
        label: "Opacity",
        min: 0,
        max: 100,
        get: () => (working.kind === "overlay" ? working.params.opacity : 100),
        set: (v) => {
          if (working.kind === "overlay") working.params.opacity = v;
        },
      })
    );
    controls.appendChild(mixRow);

    syncers.push(() => {
      if (working.kind !== "overlay") return;
      const isSolid = working.params.mode === "solid";
      solidBtn.classList.toggle("is-active", isSolid);
      gradBtn.classList.toggle("is-active", !isSolid);
      solidRow.style.display = isSolid ? "" : "none";
      gradWrap.style.display = isSolid ? "none" : "flex";
      if (working.params.stops?.[0]) {
        swatchA.style.backgroundColor = packedToHex(working.params.stops[0].color);
      }
      if (working.params.stops?.[1]) {
        swatchB.style.backgroundColor = packedToHex(working.params.stops[1].color);
      }
      blendSelect.setValue(working.params.blendMode);
    });
  } else if (working.kind === "shadow-glow") {
    const presetRow = document.createElement("div");
    presetRow.className = "pryma-style-seg";
    const shadowPreset = document.createElement("button");
    shadowPreset.type = "button";
    shadowPreset.className = "pryma-btn-compact";
    shadowPreset.textContent = "Shadow Preset";
    shadowPreset.addEventListener("click", () => {
      if (working.kind !== "shadow-glow") return;
      working.params = {
        mode: "outer",
        color: packRgba(0, 0, 0, 255),
        offsetX: 2,
        offsetY: 2,
        blur: 0,
        spread: 0,
        opacity: 55,
        blendMode: "normal",
      };
      syncAll();
      applyLivePreview(working);
      pushLocalState(working);
    });
    const glowPreset = document.createElement("button");
    glowPreset.type = "button";
    glowPreset.className = "pryma-btn-compact";
    glowPreset.textContent = "Glow Preset";
    glowPreset.addEventListener("click", () => {
      if (working.kind !== "shadow-glow") return;
      working.params = {
        mode: "outer",
        color: packRgba(96, 196, 255, 255),
        offsetX: 0,
        offsetY: 0,
        blur: 4,
        spread: 0,
        opacity: 85,
        blendMode: "screen",
      };
      syncAll();
      applyLivePreview(working);
      pushLocalState(working);
    });
    presetRow.append(shadowPreset, glowPreset);
    controls.appendChild(presetRow);

    const topRow = document.createElement("div");
    topRow.className = "pryma-filter-opt-row";
    const modeSelect = createSelectDropdown<"outer" | "inner">({
      className: "pryma-layers-select pryma-gradmap-blend-select",
      items: [
        { value: "outer", label: "Outer" },
        { value: "inner", label: "Inner" },
      ],
      value: working.params.mode,
      onChange: (m) => {
        if (working.kind === "shadow-glow") {
          working.params.mode = m;
          applyLivePreview(working);
          pushLocalState(working);
        }
      },
    });
    const swatch = document.createElement("button");
    swatch.type = "button";
    swatch.className = "pryma-gradmap-swatch";
    swatch.addEventListener("click", () =>
      pickColor(
        "Shadow / Glow Color",
        () => (working.kind === "shadow-glow" ? working.params.color : 0),
        (c) => {
          if (working.kind === "shadow-glow") working.params.color = c;
        }
      )
    );
    topRow.append(modeSelect.element, swatch);
    controls.appendChild(topRow);

    const offsetRow = document.createElement("div");
    offsetRow.className = "pryma-filter-opt-row";
    offsetRow.append(
      makeNumField({
        label: "X",
        min: -64,
        max: 64,
        get: () => (working.kind === "shadow-glow" ? working.params.offsetX : 0),
        set: (v) => {
          if (working.kind === "shadow-glow") working.params.offsetX = v;
        },
      }),
      makeNumField({
        label: "Y",
        min: -64,
        max: 64,
        get: () => (working.kind === "shadow-glow" ? working.params.offsetY : 0),
        set: (v) => {
          if (working.kind === "shadow-glow") working.params.offsetY = v;
        },
      })
    );
    controls.appendChild(offsetRow);

    const shapeRow = document.createElement("div");
    shapeRow.className = "pryma-filter-opt-row";
    shapeRow.append(
      makeNumField({
        label: "Blur",
        min: 0,
        max: 32,
        get: () => (working.kind === "shadow-glow" ? working.params.blur : 0),
        set: (v) => {
          if (working.kind === "shadow-glow") working.params.blur = v;
        },
      }),
      makeNumField({
        label: "Spread",
        min: 0,
        max: 24,
        get: () => (working.kind === "shadow-glow" ? working.params.spread : 0),
        set: (v) => {
          if (working.kind === "shadow-glow") working.params.spread = v;
        },
      })
    );
    controls.appendChild(shapeRow);

    const mixRow = document.createElement("div");
    mixRow.className = "pryma-gradmap-mix-row";
    const blendSelect = createSelectDropdown<BlendMode>({
      className: "pryma-layers-select pryma-gradmap-blend-select",
      items: STYLE_BLEND_MODES.map((m) => ({
        value: m,
        label: BLEND_MODE_LABELS[m],
      })),
      value: working.params.blendMode,
      onChange: (m) => {
        if (working.kind === "shadow-glow") {
          working.params.blendMode = m;
          applyLivePreview(working);
          pushLocalState(working);
        }
      },
    });
    mixRow.append(
      blendSelect.element,
      makeNumField({
        label: "Opacity",
        min: 0,
        max: 100,
        get: () => (working.kind === "shadow-glow" ? working.params.opacity : 100),
        set: (v) => {
          if (working.kind === "shadow-glow") working.params.opacity = v;
        },
      })
    );
    controls.appendChild(mixRow);

    syncers.push(() => {
      if (working.kind !== "shadow-glow") return;
      modeSelect.setValue(working.params.mode);
      swatch.style.backgroundColor = packedToHex(working.params.color);
      blendSelect.setValue(working.params.blendMode);
    });
  }

  const syncAll = () => {
    for (const fn of syncers) fn();
  };

  // Actions row (Reset / Copy / Paste / Bake)
  const actionsRow = document.createElement("div");
  actionsRow.className = "pryma-levels-footer";
  const resetBtn = document.createElement("button");
  resetBtn.type = "button";
  resetBtn.className = "pryma-btn-compact";
  resetBtn.textContent = "Reset";
  const copyBtn = document.createElement("button");
  copyBtn.type = "button";
  copyBtn.className = "pryma-btn-compact";
  copyBtn.textContent = "Copy";
  const pasteBtn = document.createElement("button");
  pasteBtn.type = "button";
  pasteBtn.className = "pryma-btn-compact";
  pasteBtn.textContent = "Paste";
  pasteBtn.disabled = !styleClipboard.has(kind);
  const bakeBtn = document.createElement("button");
  bakeBtn.type = "button";
  bakeBtn.className = "pryma-btn-compact";
  bakeBtn.textContent = "Bake";
  bakeBtn.title = "Destructively apply style into layer pixels & overscan";
  actionsRow.append(resetBtn, copyBtn, pasteBtn, bakeBtn);
  modal.appendChild(actionsRow);

  // Footer (Cancel / OK)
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

  resetBtn.addEventListener("click", () => {
    working = createDefaultStyleItem(kind, targetId);
    syncAll();
    applyLivePreview(working);
    pushLocalState(working);
  });

  copyBtn.addEventListener("click", () => {
    styleClipboard.set(kind, cloneStyle(working));
    pasteBtn.disabled = false;
  });

  pasteBtn.addEventListener("click", () => {
    const saved = styleClipboard.get(kind);
    if (!saved) return;
    working = { ...cloneStyle(saved), id: targetId, enabled: true };
    syncAll();
    applyLivePreview(working);
    pushLocalState(working);
  });

  let detachDrag: (() => void) | null = null;
  let detachGuards: (() => void) | null = null;
  let unlistenMenu: (() => void) | null = null;
  const closeWindow = () => {
    if (closed) return;
    closed = true;
    detachDrag?.();
    detachDrag = null;
    detachGuards?.();
    detachGuards = null;
    unlistenMenu?.();
    unlistenMenu = null;
    hub.isGlobalHistoryLocked = prevHistoryLock;
    unsubTab();
    if (activeStyleCleanup === cancelAndClose) activeStyleCleanup = null;
    overlay.remove();
  };

  const cancelAndClose = () => {
    restoreBefore();
    closeWindow();
  };

  const commitAndClose = () => {
    const changed =
      isNew ||
      JSON.stringify(initialItem.params) !== JSON.stringify(working.params);
    if (!changed) {
      restoreBefore();
      closeWindow();
      return;
    }
    const afterFx = buildNextFx(working);
    const cmd: Command = {
      id: `style-${Date.now().toString(36)}`,
      label: isNew
        ? `Add ${FX_KIND_LABELS[kind]}`
        : `Edit ${FX_KIND_LABELS[kind]}`,
      execute: () => hub.doc.updateNodeProps(node.id, { fx: cloneFxList(afterFx) }),
      undo: () => hub.doc.updateNodeProps(node.id, { fx: cloneFxList(beforeFx) }),
    };
    closeWindow();
    hub.history.execute(cmd);
  };

  bakeBtn.addEventListener("click", () => {
    const itemToBake = cloneStyle(working);
    const remainingFx = (beforeFx ?? []).filter((i) => i.id !== targetId);
    const { width: docW, height: docH } = hub.doc.getState();
    const layers = collectNestedLayers(node);

    const snapshots = layers.map((layer) => {
      const beforePixels = new Uint32Array(layer.pixels);
      const beforeOverscan = layer.overscan
        ? cloneLayerOverscan(layer.overscan)
        : undefined;
      const result = bakeStyleIntoLayerBuffers(
        layer.pixels,
        layer.overscan,
        docW,
        docH,
        itemToBake
      );
      return {
        layer,
        beforePixels,
        afterPixels: result.pixels,
        beforeOverscan,
        afterOverscan: result.overscan,
      };
    });

    const emitUpdates = () => {
      for (const snap of snapshots) {
        if (snap.layer.id !== node.id) {
          hub.events.emit("layer:updated", { nodeId: snap.layer.id });
        }
      }
      hub.events.emit("document:dirty", {});
    };

    const cmd: Command = {
      id: `bake-style-${Date.now().toString(36)}`,
      label: `Bake ${FX_KIND_LABELS[kind]}`,
      execute: () => {
        for (const snap of snapshots) {
          snap.layer.pixels.set(snap.afterPixels);
          snap.layer.overscan = snap.afterOverscan
            ? cloneLayerOverscan(snap.afterOverscan)
            : undefined;
        }
        hub.doc.updateNodeProps(node.id, {
          fx: remainingFx.length > 0 ? cloneFxList(remainingFx) : undefined,
        });
        emitUpdates();
      },
      undo: () => {
        for (const snap of snapshots) {
          snap.layer.pixels.set(snap.beforePixels);
          snap.layer.overscan = snap.beforeOverscan
            ? cloneLayerOverscan(snap.beforeOverscan)
            : undefined;
        }
        hub.doc.updateNodeProps(node.id, { fx: cloneFxList(beforeFx) });
        emitUpdates();
      },
    };
    restoreBefore();
    closeWindow();
    hub.history.execute(cmd);
  });

  cancelBtn.addEventListener("click", cancelAndClose);
  okBtn.addEventListener("click", commitAndClose);

  const undoLocal = () => {
    if (localHistoryIndex <= 0) return;
    localHistoryIndex -= 1;
    working = cloneStyle(localHistory[localHistoryIndex]);
    syncAll();
    applyLivePreview(working);
  };

  const redoLocal = () => {
    if (localHistoryIndex >= localHistory.length - 1) return;
    localHistoryIndex += 1;
    working = cloneStyle(localHistory[localHistoryIndex]);
    syncAll();
    applyLivePreview(working);
  };

  const onKeyDown = (e: KeyboardEvent): boolean => {
    if (e.key === "Enter" && !(e.target instanceof HTMLButtonElement)) {
      e.preventDefault();
      e.stopPropagation();
      commitAndClose();
      return true;
    }
    const isMod = e.metaKey || e.ctrlKey;
    if (isMod && !e.altKey && (e.code === "KeyZ" || (!e.shiftKey && e.code === "KeyY"))) {
      e.preventDefault();
      e.stopPropagation();
      lastUndoRedoAt = performance.now();
      if (e.shiftKey || e.code === "KeyY") {
        redoLocal();
      } else {
        undoLocal();
      }
      return true;
    }
    return false;
  };

  detachGuards = attachBlockingModalGuards(overlay, modal, {
    onEscape: cancelAndClose,
    allowInputKeys: true,
    onKeyDown,
  });

  if (typeof window !== "undefined" && "__TAURI_INTERNALS__" in window) {
    void listen<string>("menu-action", (event) => {
      if (closed || document.querySelector(".pryma-color-modal")) return;
      if (performance.now() - lastUndoRedoAt < 80) return;
      if (event.payload === "edit-undo") {
        lastUndoRedoAt = performance.now();
        undoLocal();
      } else if (event.payload === "edit-redo") {
        lastUndoRedoAt = performance.now();
        redoLocal();
      }
    }).then((fn) => {
      if (closed) {
        fn();
      } else {
        unlistenMenu = fn;
      }
    });
  }

  const unsubTab = hub.events.on("tabs:will-change", cancelAndClose);
  activeStyleCleanup = cancelAndClose;

  document.body.appendChild(overlay);
  syncAll();
  applyLivePreview(working);
  modal.focus();

  const defaultPos = getViewportBottomRightPos(
    hub.ui.viewport,
    modal,
    12,
    hub.handedness === "left"
  );
  detachDrag = attachFloatingWindowDrag(
    modal,
    titleEl,
    lastWindowPos.get(kind) ?? defaultPos,
    (pos) => {
      lastWindowPos.set(kind, pos);
    }
  );
}
