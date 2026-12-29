import {
  applyGradientMapToBuffer,
  attachFloatingWindowDrag,
  attachLabelScrub,
  BLEND_MODE_LABELS,
  cloneFxList,
  cloneGradientMap,
  createSelectDropdown,
  createToggleSwitch,
  DEFAULT_GRADIENT_MAP,
  generateFxId,
  getNodeFxList,
  getViewportBottomRightPos,
  packRgba,
  sampleGradientMapColor,
  type BlendMode,
  type Command,
  type DocumentNode,
  type GradientMapDither,
  type GradientMapEffect,
  type GradientMapStop,
  type LayerFxItem,
  type PrymaHub,
} from "../../core";
import { collectNestedLayers } from "./bakeAdjustment";

const GRAD_MAP_PRESETS: ReadonlyArray<{
  label: string;
  stops: GradientMapStop[];
}> = [
  {
    label: "B&W",
    stops: [
      { position: 0, color: packRgba(0, 0, 0, 255) },
      { position: 1, color: packRgba(255, 255, 255, 255) },
    ],
  },
  {
    label: "Sepia",
    stops: [
      { position: 0, color: packRgba(34, 21, 14, 255) },
      { position: 0.55, color: packRgba(166, 118, 72, 255) },
      { position: 1, color: packRgba(246, 229, 194, 255) },
    ],
  },
  {
    label: "Sunset",
    stops: [
      { position: 0, color: packRgba(28, 16, 48, 255) },
      { position: 0.5, color: packRgba(214, 68, 92, 255) },
      { position: 1, color: packRgba(255, 214, 108, 255) },
    ],
  },
  {
    label: "Cyber",
    stops: [
      { position: 0, color: packRgba(15, 18, 46, 255) },
      { position: 0.5, color: packRgba(156, 56, 210, 255) },
      { position: 1, color: packRgba(72, 240, 232, 255) },
    ],
  },
  {
    label: "Ice",
    stops: [
      { position: 0, color: packRgba(16, 30, 56, 255) },
      { position: 0.55, color: packRgba(82, 168, 224, 255) },
      { position: 1, color: packRgba(230, 248, 255, 255) },
    ],
  },
];

const GRAD_MAP_BLEND_MODES: readonly BlendMode[] = [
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

let gradMapClipboard: GradientMapEffect | null = null;
let lastGradMapPos: { left: number; top: number } | null = null;
let activeGradMapWindow: HTMLElement | null = null;
let activeGradMapCleanup: (() => void) | null = null;

function packedToHex(packed: number): string {
  const r = (packed & 0xff).toString(16).padStart(2, "0");
  const g = ((packed >>> 8) & 0xff).toString(16).padStart(2, "0");
  const b = ((packed >>> 16) & 0xff).toString(16).padStart(2, "0");
  return `#${r}${g}${b}`;
}

function stopsToCssGradient(stops: GradientMapStop[]): string {
  const sorted = [...stops].sort((a, b) => a.position - b.position);
  const parts = sorted.map(
    (s) => `${packedToHex(s.color)} ${(s.position * 100).toFixed(1)}%`
  );
  return `linear-gradient(90deg, ${parts.join(", ")})`;
}

function effectsEqual(a: GradientMapEffect, b: GradientMapEffect): boolean {
  if (
    a.opacity !== b.opacity ||
    a.blendMode !== b.blendMode ||
    (a.steps ?? 0) !== (b.steps ?? 0) ||
    Boolean(a.artistic) !== Boolean(b.artistic) ||
    (a.hueShift ?? 0) !== (b.hueShift ?? 0) ||
    (a.dither ?? "none") !== (b.dither ?? "none")
  ) {
    return false;
  }
  if (a.stops.length !== b.stops.length) return false;
  const sa = [...a.stops].sort((x, y) => x.position - y.position);
  const sb = [...b.stops].sort((x, y) => x.position - y.position);
  for (let i = 0; i < sa.length; i++) {
    if (
      Math.abs(sa[i].position - sb[i].position) > 0.001 ||
      (sa[i].color >>> 0) !== (sb[i].color >>> 0)
    ) {
      return false;
    }
  }
  return true;
}

/**
 * Opens the floating non-blocking Gradient Map editor window following the
 * `.pryma-levels-modal` standard layout, with live preview and local Undo/Redo.
 */
export function openGradientMapModal(options: {
  hub: PrymaHub;
  node: DocumentNode;
  fxId?: string;
}): void {
  const { hub, node } = options;

  if (activeGradMapCleanup) {
    activeGradMapCleanup();
  }

  const beforeFx = cloneFxList(getNodeFxList(node));
  const baseList = beforeFx ? cloneFxList(beforeFx)! : [];
  const existingIdx = options.fxId
    ? baseList.findIndex((i) => i.id === options.fxId && i.kind === "gradient-map")
    : -1;
  const isNew = existingIdx === -1;
  const targetId = isNew ? generateFxId("gradient-map") : baseList[existingIdx].id;
  const initialEffect: GradientMapEffect =
    !isNew && baseList[existingIdx].kind === "gradient-map"
      ? cloneGradientMap(baseList[existingIdx].params)
      : cloneGradientMap(DEFAULT_GRADIENT_MAP);

  let working = cloneGradientMap(initialEffect);
  let selectedStopIndex = 0;
  const localHistory: GradientMapEffect[] = [cloneGradientMap(working)];
  let localHistoryIndex = 0;
  let closed = false;

  const prevHistoryLock = hub.isGlobalHistoryLocked;
  hub.isGlobalHistoryLocked = true;

  const buildNextFx = (effect: GradientMapEffect): LayerFxItem[] => {
    const next = cloneFxList(baseList) ?? [];
    const entry: LayerFxItem = {
      id: targetId,
      category: "adjustment",
      kind: "gradient-map",
      enabled: true,
      params: cloneGradientMap(effect),
    };
    const idx = next.findIndex((i) => i.id === targetId);
    if (idx !== -1) next[idx] = entry;
    else next.push(entry);
    return next;
  };

  const applyLivePreview = (effect: GradientMapEffect): void => {
    hub.doc.updateNodeProps(node.id, { fx: buildNextFx(effect) });
  };

  const restoreBefore = (): void => {
    hub.doc.updateNodeProps(node.id, { fx: cloneFxList(beforeFx) });
  };

  const pushLocalState = (effect: GradientMapEffect): void => {
    const cur = localHistory[localHistoryIndex];
    if (cur && effectsEqual(cur, effect)) return;
    if (localHistoryIndex < localHistory.length - 1) {
      localHistory.splice(localHistoryIndex + 1);
    }
    localHistory.push(cloneGradientMap(effect));
    if (localHistory.length > 100) localHistory.shift();
    else localHistoryIndex += 1;
  };

  // Build modal DOM
  const modal = document.createElement("div");
  modal.className = "pryma-modal pryma-levels-modal pryma-gradmap-modal";
  activeGradMapWindow = modal;
  modal.addEventListener("pointerdown", (e) => e.stopPropagation());

  const titleEl = document.createElement("div");
  titleEl.className = "pryma-modal-title pryma-levels-title";
  titleEl.textContent = `Gradient Map — ${node.name}`;
  modal.appendChild(titleEl);

  // Gradient bar & stops
  const barLabel = document.createElement("div");
  barLabel.className = "pryma-levels-section-label";
  barLabel.textContent = "Gradient Stops (click bar to add)";
  modal.appendChild(barLabel);

  const barWrap = document.createElement("div");
  barWrap.className = "pryma-gradmap-bar-wrap";
  const barEl = document.createElement("canvas");
  barEl.width = 256;
  barEl.height = 1;
  barEl.className = "pryma-gradmap-bar";
  const stopsLayer = document.createElement("div");
  stopsLayer.className = "pryma-gradmap-stops";
  barWrap.append(barEl, stopsLayer);
  modal.appendChild(barWrap);

  const renderBarPreview = (): void => {
    const ctx = barEl.getContext("2d");
    if (!ctx) return;
    const img = ctx.createImageData(256, 1);
    const out32 = new Uint32Array(img.data.buffer);
    const steps = working.steps && working.steps >= 2
      ? Math.max(2, Math.min(32, Math.round(working.steps)))
      : 0;
    const artistic = Boolean(working.artistic);
    const hueShift = working.hueShift ?? 0;
    for (let x = 0; x < 256; x++) {
      let t = x / 255;
      if (steps >= 2) {
        t = Math.round(t * (steps - 1)) / (steps - 1);
      }
      out32[x] = sampleGradientMapColor(working.stops, t, artistic, hueShift);
    }
    ctx.putImageData(img, 0, 0);
  };

  // Active stop controls
  const stopRow = document.createElement("div");
  stopRow.className = "pryma-gradmap-stop-row";

  const colorSwatch = document.createElement("button");
  colorSwatch.type = "button";
  colorSwatch.className = "pryma-gradmap-swatch";
  colorSwatch.title = "Pick selected stop color";

  const posInput = document.createElement("input");
  posInput.type = "number";
  posInput.min = "0";
  posInput.max = "100";
  posInput.className = "pryma-option-input pryma-levels-num-input";

  const posGroup = document.createElement("div");
  posGroup.className = "pryma-option-group";
  const posLbl = document.createElement("span");
  posLbl.className = "pryma-option-label";
  posLbl.textContent = "Pos %";
  posGroup.append(posLbl, posInput);

  const removeStopBtn = document.createElement("button");
  removeStopBtn.type = "button";
  removeStopBtn.className = "pryma-btn-compact";
  removeStopBtn.textContent = "Remove";
  removeStopBtn.title = "Remove selected stop";

  const reverseBtn = document.createElement("button");
  reverseBtn.type = "button";
  reverseBtn.className = "pryma-btn-compact";
  reverseBtn.textContent = "Reverse";
  reverseBtn.title = "Reverse gradient direction";

  stopRow.append(colorSwatch, posGroup, removeStopBtn, reverseBtn);
  modal.appendChild(stopRow);

  // Blend Mode + Opacity row
  const mixRow = document.createElement("div");
  mixRow.className = "pryma-gradmap-mix-row";

  const blendSelect = createSelectDropdown<BlendMode>({
    className: "pryma-layers-select pryma-gradmap-blend-select",
    items: GRAD_MAP_BLEND_MODES.map((m) => ({
      value: m,
      label: BLEND_MODE_LABELS[m],
    })),
    value: working.blendMode,
    onChange: (mode) => {
      working.blendMode = mode;
      applyLivePreview(working);
      pushLocalState(working);
    },
  });

  const opGroup = document.createElement("div");
  opGroup.className = "pryma-option-group";
  const opLbl = document.createElement("span");
  opLbl.className = "pryma-option-label";
  opLbl.textContent = "Opacity";
  const opInput = document.createElement("input");
  opInput.type = "number";
  opInput.min = "0";
  opInput.max = "100";
  opInput.className = "pryma-option-input pryma-levels-num-input";
  attachLabelScrub(opLbl, opInput, { dispatchChangeLive: false });
  opGroup.append(opLbl, opInput);
  mixRow.append(blendSelect.element, opGroup);
  modal.appendChild(mixRow);

  // Pixel-art posterize row: Steps + Artistic (OKLCH) + Dither
  const pixelLabel = document.createElement("div");
  pixelLabel.className = "pryma-levels-section-label";
  pixelLabel.textContent = "Pixel Ramp";
  modal.appendChild(pixelLabel);

  const pixelRow = document.createElement("div");
  pixelRow.className = "pryma-gradmap-pixel-row";

  const stepToggleWrap = createToggleSwitch({
    label: "Steps",
    checked: Boolean(working.steps && working.steps >= 2),
    onChange: (checked) => {
      working.steps = checked
        ? Math.max(2, Math.min(32, Number(stepsInput.value) || 6))
        : 0;
      syncUi();
      applyLivePreview(working);
      pushLocalState(working);
    },
  });

  const stepsInput = document.createElement("input");
  stepsInput.type = "number";
  stepsInput.min = "2";
  stepsInput.max = "32";
  stepsInput.className = "pryma-option-input pryma-levels-num-input";
  stepsInput.value = String(working.steps && working.steps >= 2 ? working.steps : 6);

  const artisticToggleWrap = createToggleSwitch({
    label: "OKLCH",
    checked: Boolean(working.artistic),
    title:
      "Interpolate colors in OKLCH space for richer, non-linear artistic ramps",
    onChange: (checked) => {
      working.artistic = checked;
      syncUi();
      applyLivePreview(working);
      pushLocalState(working);
    },
  });

  const ditherSelect = createSelectDropdown<GradientMapDither>({
    className: "pryma-layers-select pryma-gradmap-dither-select",
    items: [
      { value: "none", label: "No Dither" },
      { value: "bayer2", label: "Bayer 2×2" },
      { value: "bayer4", label: "Bayer 4×4" },
    ],
    value: working.dither ?? "none",
    onChange: (dither) => {
      working.dither = dither;
      applyLivePreview(working);
      pushLocalState(working);
    },
  });

  pixelRow.append(
    stepToggleWrap.row,
    stepsInput,
    artisticToggleWrap.row,
    ditherSelect.element
  );
  modal.appendChild(pixelRow);

  // Hue Shift bar (shadows -> highlights)
  const hueHeader = document.createElement("div");
  hueHeader.className = "pryma-levels-nums";
  const hueLbl = document.createElement("span");
  hueLbl.className = "pryma-levels-section-label";
  hueLbl.textContent = "Hue Shift (Shadow → Light)";
  const hueInput = document.createElement("input");
  hueInput.type = "number";
  hueInput.min = "-90";
  hueInput.max = "90";
  hueInput.className = "pryma-option-input pryma-levels-num-input";
  attachLabelScrub(hueLbl, hueInput, { dispatchChangeLive: false });
  hueHeader.append(hueLbl, hueInput);
  modal.appendChild(hueHeader);

  const hueBarWrap = document.createElement("div");
  hueBarWrap.className = "pryma-levels-bar-wrap";
  const hueBar = document.createElement("div");
  hueBar.className = "pryma-levels-bar is-gradmap-hue";
  const hueHandle = document.createElement("div");
  hueHandle.className = "pryma-levels-handle is-gamma";
  hueBar.appendChild(hueHandle);
  hueBarWrap.appendChild(hueBar);
  modal.appendChild(hueBarWrap);

  // Quick presets
  const presetsRow = document.createElement("div");
  presetsRow.className = "pryma-gradmap-presets";
  for (const preset of GRAD_MAP_PRESETS) {
    const pBtn = document.createElement("button");
    pBtn.type = "button";
    pBtn.className = "pryma-gradmap-preset";
    pBtn.title = preset.label;
    pBtn.style.background = stopsToCssGradient(preset.stops);
    pBtn.addEventListener("click", () => {
      working.stops = preset.stops.map((s) => ({ ...s }));
      selectedStopIndex = 0;
      syncUi();
      applyLivePreview(working);
      pushLocalState(working);
    });
    presetsRow.appendChild(pBtn);
  }
  modal.appendChild(presetsRow);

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
  pasteBtn.disabled = gradMapClipboard === null;

  const bakeBtn = document.createElement("button");
  bakeBtn.type = "button";
  bakeBtn.className = "pryma-btn-compact";
  bakeBtn.textContent = "Bake";
  bakeBtn.title = "Destructively apply Gradient Map to layer pixels";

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

  const syncUi = (): void => {
    if (selectedStopIndex >= working.stops.length) {
      selectedStopIndex = working.stops.length - 1;
    }
    if (selectedStopIndex < 0) selectedStopIndex = 0;

    renderBarPreview();
    stopsLayer.innerHTML = "";
    working.stops.forEach((stop, idx) => {
      const handle = document.createElement("button");
      handle.type = "button";
      handle.className =
        idx === selectedStopIndex
          ? "pryma-gradmap-stop is-selected"
          : "pryma-gradmap-stop";
      handle.style.left = `${(stop.position * 100).toFixed(2)}%`;
      handle.style.backgroundColor = packedToHex(stop.color);
      handle.title = `Stop ${Math.round(stop.position * 100)}% (drag down to remove)`;

      handle.addEventListener("pointerdown", (e) => {
        e.preventDefault();
        e.stopPropagation();
        selectedStopIndex = idx;
        const startY = e.clientY;
        const barRect = barEl.getBoundingClientRect();

        const onMove = (ev: PointerEvent) => {
          const t = Math.max(0, Math.min(1, (ev.clientX - barRect.left) / Math.max(1, barRect.width)));
          working.stops[idx].position = t;
          renderBarPreview();
          handle.style.left = `${(t * 100).toFixed(2)}%`;
          posInput.value = String(Math.round(t * 100));
          applyLivePreview(working);
        };

        const onUp = (ev: PointerEvent) => {
          window.removeEventListener("pointermove", onMove);
          window.removeEventListener("pointerup", onUp);
          if (working.stops.length > 2 && ev.clientY - startY > 36) {
            working.stops.splice(idx, 1);
            selectedStopIndex = Math.max(0, idx - 1);
          }
          syncUi();
          applyLivePreview(working);
          pushLocalState(working);
        };

        window.addEventListener("pointermove", onMove);
        window.addEventListener("pointerup", onUp);
        syncUi();
      });

      stopsLayer.appendChild(handle);
    });

    const activeStop = working.stops[selectedStopIndex];
    colorSwatch.style.backgroundColor = packedToHex(activeStop.color);
    posInput.value = String(Math.round(activeStop.position * 100));
    removeStopBtn.disabled = working.stops.length <= 2;
    blendSelect.setValue(working.blendMode);
    opInput.value = String(Math.round(working.opacity));

    const steppedOn = Boolean(working.steps && working.steps >= 2);
    stepToggleWrap.setChecked(steppedOn);
    stepsInput.disabled = !steppedOn;
    if (steppedOn) stepsInput.value = String(working.steps);
    artisticToggleWrap.setChecked(Boolean(working.artistic));
    ditherSelect.setDisabled(!steppedOn);
    ditherSelect.setValue(working.dither ?? "none");

    const hs = working.hueShift ?? 0;
    hueInput.value = String(hs);
    hueHandle.style.left = `${((hs + 90) / 180) * 100}%`;
  };

  barEl.addEventListener("pointerdown", (e) => {
    e.stopPropagation();
    const rect = barEl.getBoundingClientRect();
    const t = Math.max(0, Math.min(1, (e.clientX - rect.left) / Math.max(1, rect.width)));
    const color = sampleGradientMapColor(working.stops, t, Boolean(working.artistic), 0);
    working.stops.push({ position: t, color });
    selectedStopIndex = working.stops.length - 1;
    syncUi();
    applyLivePreview(working);
    pushLocalState(working);
  });

  colorSwatch.addEventListener("click", () => {
    const idx = selectedStopIndex;
    const beforeColor = working.stops[idx].color;
    hub.events.emit("color:pick-custom", {
      initialColor: beforeColor,
      title: `Stop Color (${Math.round(working.stops[idx].position * 100)}%)`,
      onPreview: (color) => {
        if (closed) return;
        working.stops[idx].color = color >>> 0;
        syncUi();
        applyLivePreview(working);
      },
      onCommit: (color) => {
        if (closed) return;
        working.stops[idx].color = color >>> 0;
        syncUi();
        applyLivePreview(working);
        pushLocalState(working);
      },
      onCancel: () => {
        if (closed) return;
        working.stops[idx].color = beforeColor;
        syncUi();
        applyLivePreview(working);
      },
    });
  });

  posInput.addEventListener("input", () => {
    const pct = Math.max(0, Math.min(100, Number(posInput.value) || 0));
    working.stops[selectedStopIndex].position = pct / 100;
    renderBarPreview();
    applyLivePreview(working);
  });
  posInput.addEventListener("change", () => {
    syncUi();
    pushLocalState(working);
  });

  stepsInput.addEventListener("input", () => {
    const n = Math.max(2, Math.min(32, Math.round(Number(stepsInput.value) || 2)));
    working.steps = n;
    renderBarPreview();
    applyLivePreview(working);
  });
  stepsInput.addEventListener("change", () => {
    syncUi();
    pushLocalState(working);
  });

  const setHueFromClientX = (clientX: number) => {
    const rect = hueBar.getBoundingClientRect();
    const t = Math.max(0, Math.min(1, (clientX - rect.left) / Math.max(1, rect.width)));
    const deg = Math.round(t * 180 - 90);
    working.hueShift = deg;
    hueInput.value = String(deg);
    hueHandle.style.left = `${((deg + 90) / 180) * 100}%`;
    renderBarPreview();
    applyLivePreview(working);
  };

  hueBarWrap.addEventListener("pointerdown", (e) => {
    e.preventDefault();
    e.stopPropagation();
    setHueFromClientX(e.clientX);
    const onMove = (ev: PointerEvent) => setHueFromClientX(ev.clientX);
    const onUp = () => {
      window.removeEventListener("pointermove", onMove);
      window.removeEventListener("pointerup", onUp);
      pushLocalState(working);
    };
    window.addEventListener("pointermove", onMove);
    window.addEventListener("pointerup", onUp);
  });

  hueInput.addEventListener("input", () => {
    const deg = Math.max(-90, Math.min(90, Math.round(Number(hueInput.value) || 0)));
    working.hueShift = deg;
    hueHandle.style.left = `${((deg + 90) / 180) * 100}%`;
    renderBarPreview();
    applyLivePreview(working);
  });
  hueInput.addEventListener("change", () => pushLocalState(working));

  removeStopBtn.addEventListener("click", () => {
    if (working.stops.length <= 2) return;
    working.stops.splice(selectedStopIndex, 1);
    selectedStopIndex = Math.max(0, selectedStopIndex - 1);
    syncUi();
    applyLivePreview(working);
    pushLocalState(working);
  });

  reverseBtn.addEventListener("click", () => {
    working.stops = working.stops.map((s) => ({
      position: Math.max(0, Math.min(1, 1 - s.position)),
      color: s.color,
    }));
    syncUi();
    applyLivePreview(working);
    pushLocalState(working);
  });

  opInput.addEventListener("input", () => {
    working.opacity = Math.max(0, Math.min(100, Math.round(Number(opInput.value) || 0)));
    applyLivePreview(working);
  });
  opInput.addEventListener("change", () => pushLocalState(working));

  resetBtn.addEventListener("click", () => {
    working = cloneGradientMap(DEFAULT_GRADIENT_MAP);
    selectedStopIndex = 0;
    syncUi();
    applyLivePreview(working);
    pushLocalState(working);
  });

  copyBtn.addEventListener("click", () => {
    gradMapClipboard = cloneGradientMap(working);
    pasteBtn.disabled = false;
  });

  pasteBtn.addEventListener("click", () => {
    if (!gradMapClipboard) return;
    working = cloneGradientMap(gradMapClipboard);
    selectedStopIndex = 0;
    syncUi();
    applyLivePreview(working);
    pushLocalState(working);
  });

  let detachDrag: (() => void) | null = null;
  const closeWindow = () => {
    if (closed) return;
    closed = true;
    detachDrag?.();
    detachDrag = null;
    window.removeEventListener("keydown", onKeyDown, true);
    hub.isGlobalHistoryLocked = prevHistoryLock;
    unsubTab();
    if (activeGradMapWindow === modal) activeGradMapWindow = null;
    if (activeGradMapCleanup === cancelAndClose) activeGradMapCleanup = null;
    modal.remove();
  };

  const cancelAndClose = () => {
    restoreBefore();
    closeWindow();
  };

  const commitAndClose = () => {
    const afterFx = buildNextFx(working);
    const changed = isNew || !effectsEqual(initialEffect, working);
    if (!changed) {
      restoreBefore();
      closeWindow();
      return;
    }
    const cmd: Command = {
      id: `gradmap-${Date.now().toString(36)}`,
      label: isNew ? "Add Gradient Map" : "Edit Gradient Map",
      execute: () => hub.doc.updateNodeProps(node.id, { fx: cloneFxList(afterFx) }),
      undo: () => hub.doc.updateNodeProps(node.id, { fx: cloneFxList(beforeFx) }),
    };
    closeWindow();
    hub.history.execute(cmd);
  };

  bakeBtn.addEventListener("click", () => {
    const effectToBake = cloneGradientMap(working);
    const remainingFx = (beforeFx ?? []).filter((i) => i.id !== targetId);
    const layers = collectNestedLayers(node);
    const docWidth = hub.doc.getState().width;
    const snapshots = layers.map((layer) => {
      const beforePixels = new Uint32Array(layer.pixels);
      const afterPixels = new Uint32Array(layer.pixels);
      applyGradientMapToBuffer(afterPixels, effectToBake, docWidth);
      let beforeOverscan: Uint32Array | undefined;
      let afterOverscan: Uint32Array | undefined;
      if (layer.overscan) {
        beforeOverscan = new Uint32Array(layer.overscan.pixels);
        afterOverscan = new Uint32Array(layer.overscan.pixels);
        applyGradientMapToBuffer(afterOverscan, effectToBake, layer.overscan.width);
      }
      return { layer, beforePixels, afterPixels, beforeOverscan, afterOverscan };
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
      id: `bake-gradmap-${Date.now().toString(36)}`,
      label: "Bake Gradient Map",
      execute: () => {
        for (const snap of snapshots) {
          snap.layer.pixels.set(snap.afterPixels);
          if (snap.layer.overscan && snap.afterOverscan) {
            snap.layer.overscan.pixels.set(snap.afterOverscan);
          }
        }
        hub.doc.updateNodeProps(node.id, {
          fx: remainingFx.length > 0 ? cloneFxList(remainingFx) : undefined,
        });
        emitUpdates();
      },
      undo: () => {
        for (const snap of snapshots) {
          snap.layer.pixels.set(snap.beforePixels);
          if (snap.layer.overscan && snap.beforeOverscan) {
            snap.layer.overscan.pixels.set(snap.beforeOverscan);
          }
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

  const onKeyDown = (e: KeyboardEvent) => {
    if (e.key === "Escape") {
      e.preventDefault();
      cancelAndClose();
      return;
    }
    if (e.key === "Enter" && !(e.target instanceof HTMLButtonElement)) {
      e.preventDefault();
      commitAndClose();
      return;
    }
    const isMod = e.metaKey || e.ctrlKey;
    if (isMod && e.code === "KeyZ") {
      e.preventDefault();
      e.stopPropagation();
      if (e.shiftKey) {
        if (localHistoryIndex < localHistory.length - 1) {
          localHistoryIndex += 1;
          working = cloneGradientMap(localHistory[localHistoryIndex]);
          syncUi();
          applyLivePreview(working);
        }
      } else if (localHistoryIndex > 0) {
        localHistoryIndex -= 1;
        working = cloneGradientMap(localHistory[localHistoryIndex]);
        syncUi();
        applyLivePreview(working);
      }
    }
  };

  window.addEventListener("keydown", onKeyDown, true);
  const unsubTab = hub.events.on("tabs:will-change", cancelAndClose);
  activeGradMapCleanup = cancelAndClose;

  document.body.appendChild(modal);
  syncUi();
  applyLivePreview(working);

  const defaultPos = getViewportBottomRightPos(
    hub.ui.viewport,
    modal,
    12,
    hub.handedness === "left"
  );
  detachDrag = attachFloatingWindowDrag(
    modal,
    titleEl,
    lastGradMapPos ?? defaultPos,
    (pos) => {
      lastGradMapPos = pos;
    }
  );
}
