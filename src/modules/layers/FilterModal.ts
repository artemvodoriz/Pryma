import {
  applyFilterItem,
  attachFloatingWindowDrag,
  attachLabelScrub,
  buildUnifiedLayerBuffer,
  cloneFxItem,
  cloneFxList,
  cloneLayerOverscan,
  computeFxPadding,
  createToggleSwitch,
  extractWindowFromUnified,
  FX_KIND_LABELS,
  generateFxId,
  getNodeFxList,
  getViewportBottomRightPos,
  type Command,
  type DocumentNode,
  type LayerFxItem,
  type LayerOverscan,
  type PrymaHub,
} from "../../core";
import { collectNestedLayers } from "./bakeAdjustment";

export type FilterFxKind =
  | "gaussian-blur"
  | "motion-blur"
  | "add-noise"
  | "posterize"
  | "mosaic";

export type FilterFxItem = Extract<LayerFxItem, { category: "filter" }>;

const filterClipboard = new Map<FilterFxKind, FilterFxItem>();
const lastWindowPos = new Map<FilterFxKind, { left: number; top: number }>();
let activeFilterCleanup: (() => void) | null = null;

function createDefaultFilterItem(kind: FilterFxKind, id: string): FilterFxItem {
  switch (kind) {
    case "gaussian-blur":
      return { id, category: "filter", kind, enabled: true, params: { radius: 2 } };
    case "motion-blur":
      return { id, category: "filter", kind, enabled: true, params: { angleDeg: 0, distance: 8 } };
    case "add-noise":
      return {
        id,
        category: "filter",
        kind,
        enabled: true,
        params: { amount: 20, monochrome: true, seed: Math.floor(Math.random() * 10000) },
      };
    case "posterize":
      return { id, category: "filter", kind, enabled: true, params: { levels: 4 } };
    case "mosaic":
      return { id, category: "filter", kind, enabled: true, params: { blockSize: 4 } };
  }
}

/**
 * Helper used both by FilterModal Bake and LayersModule Bake All FX to bake
 * any filter item into a layer buffer while expanding `layer.overscan` so blur
 * tails are never clipped.
 */
export function bakeFilterIntoLayerBuffers(
  pixels: Uint32Array,
  overscan: LayerOverscan | undefined,
  docW: number,
  docH: number,
  item: FilterFxItem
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
  applyFilterItem(extBuf, extW, extH, item);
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

function cloneFilter(item: FilterFxItem): FilterFxItem {
  return cloneFxItem(item) as FilterFxItem;
}

/**
 * Opens a compact floating editor window for any FX filter item
 * (`gaussian-blur`, `motion-blur`, `add-noise`, `posterize`, `mosaic`),
 * following the `.pryma-levels-modal` design system.
 */
export function openFilterModal(options: {
  hub: PrymaHub;
  node: DocumentNode;
  kind: FilterFxKind;
  fxId?: string;
}): void {
  const { hub, node, kind } = options;

  if (activeFilterCleanup) {
    activeFilterCleanup();
  }

  const beforeFx = cloneFxList(getNodeFxList(node));
  const baseList = beforeFx ? cloneFxList(beforeFx)! : [];
  const existingIdx = options.fxId
    ? baseList.findIndex((i) => i.id === options.fxId && i.kind === kind)
    : -1;
  const isNew = existingIdx === -1;
  const targetId = isNew ? generateFxId(kind) : baseList[existingIdx].id;
  const initialItem: FilterFxItem =
    !isNew && baseList[existingIdx].category === "filter"
      ? cloneFilter(baseList[existingIdx] as FilterFxItem)
      : createDefaultFilterItem(kind, targetId);

  let working: FilterFxItem = cloneFilter(initialItem);
  const localHistory: FilterFxItem[] = [cloneFilter(working)];
  let localHistoryIndex = 0;
  let closed = false;

  const prevHistoryLock = hub.isGlobalHistoryLocked;
  hub.isGlobalHistoryLocked = true;

  const buildNextFx = (item: FilterFxItem): LayerFxItem[] => {
    const next = cloneFxList(baseList) ?? [];
    const cloned = cloneFilter(item);
    const idx = next.findIndex((i) => i.id === targetId);
    if (idx !== -1) next[idx] = cloned;
    else next.push(cloned);
    return next;
  };

  const applyLivePreview = (item: FilterFxItem): void => {
    hub.doc.updateNodeProps(node.id, { fx: buildNextFx(item) });
  };

  const restoreBefore = (): void => {
    hub.doc.updateNodeProps(node.id, { fx: cloneFxList(beforeFx) });
  };

  const pushLocalState = (item: FilterFxItem): void => {
    const cur = localHistory[localHistoryIndex];
    if (cur && JSON.stringify(cur.params) === JSON.stringify(item.params)) return;
    if (localHistoryIndex < localHistory.length - 1) {
      localHistory.splice(localHistoryIndex + 1);
    }
    localHistory.push(cloneFilter(item));
    if (localHistory.length > 100) localHistory.shift();
    else localHistoryIndex += 1;
  };

  const modal = document.createElement("div");
  modal.className = "pryma-modal pryma-levels-modal pryma-filter-modal";
  modal.addEventListener("pointerdown", (e) => e.stopPropagation());

  const titleEl = document.createElement("div");
  titleEl.className = "pryma-modal-title pryma-levels-title";
  titleEl.textContent = `${FX_KIND_LABELS[kind]} — ${node.name}`;
  modal.appendChild(titleEl);

  const controlsContainer = document.createElement("div");
  controlsContainer.className = "pryma-filter-controls";
  modal.appendChild(controlsContainer);

  const addSlider = (opts: {
    label: string;
    min: number;
    max: number;
    step: number;
    get: () => number;
    set: (v: number) => void;
    barClass?: string;
  }): { sync: () => void } => {
    const header = document.createElement("div");
    header.className = "pryma-levels-nums";
    const lbl = document.createElement("span");
    lbl.className = "pryma-levels-section-label";
    lbl.textContent = opts.label;
    const input = document.createElement("input");
    input.type = "number";
    input.min = String(opts.min);
    input.max = String(opts.max);
    input.step = String(opts.step);
    input.className = "pryma-option-input pryma-levels-num-input";
    attachLabelScrub(lbl, input, { dispatchChangeLive: false });
    header.append(lbl, input);
    controlsContainer.appendChild(header);

    const barWrap = document.createElement("div");
    barWrap.className = "pryma-levels-bar-wrap";
    const bar = document.createElement("div");
    bar.className = `pryma-levels-bar ${opts.barClass ?? "is-filter-slider"}`;
    const handle = document.createElement("div");
    handle.className = "pryma-levels-handle is-gamma";
    bar.appendChild(handle);
    barWrap.appendChild(bar);
    controlsContainer.appendChild(barWrap);

    const clamp = (val: number) => {
      const clamped = Math.max(opts.min, Math.min(opts.max, val));
      return opts.step >= 1
        ? Math.round(clamped)
        : Math.round(clamped / opts.step) * opts.step;
    };

    const sync = () => {
      const v = clamp(opts.get());
      input.value = opts.step >= 1 ? String(v) : v.toFixed(1);
      const pct = ((v - opts.min) / Math.max(1e-6, opts.max - opts.min)) * 100;
      handle.style.left = `${Math.max(0, Math.min(100, pct))}%`;
    };

    const setFromX = (clientX: number) => {
      const rect = bar.getBoundingClientRect();
      const t = Math.max(0, Math.min(1, (clientX - rect.left) / Math.max(1, rect.width)));
      const nextVal = clamp(opts.min + t * (opts.max - opts.min));
      opts.set(nextVal);
      sync();
      applyLivePreview(working);
    };

    barWrap.addEventListener("pointerdown", (e) => {
      e.preventDefault();
      e.stopPropagation();
      setFromX(e.clientX);
      const onMove = (ev: PointerEvent) => setFromX(ev.clientX);
      const onUp = () => {
        window.removeEventListener("pointermove", onMove);
        window.removeEventListener("pointerup", onUp);
        pushLocalState(working);
      };
      window.addEventListener("pointermove", onMove);
      window.addEventListener("pointerup", onUp);
    });

    input.addEventListener("input", () => {
      const parsed = Number(input.value);
      if (Number.isNaN(parsed)) return;
      opts.set(clamp(parsed));
      const pct = ((clamp(parsed) - opts.min) / Math.max(1e-6, opts.max - opts.min)) * 100;
      handle.style.left = `${Math.max(0, Math.min(100, pct))}%`;
      applyLivePreview(working);
    });
    input.addEventListener("change", () => {
      sync();
      pushLocalState(working);
    });

    return { sync };
  };

  const syncers: Array<() => void> = [];

  if (working.kind === "gaussian-blur") {
    const s = addSlider({
      label: "Radius (px)",
      min: 0.5,
      max: 32,
      step: 0.5,
      get: () => (working.kind === "gaussian-blur" ? working.params.radius : 0),
      set: (v) => {
        if (working.kind === "gaussian-blur") working.params.radius = v;
      },
    });
    syncers.push(s.sync);
  } else if (working.kind === "motion-blur") {
    const sAngle = addSlider({
      label: "Angle (°)",
      min: 0,
      max: 180,
      step: 1,
      get: () => (working.kind === "motion-blur" ? working.params.angleDeg : 0),
      set: (v) => {
        if (working.kind === "motion-blur") working.params.angleDeg = v;
      },
    });
    const sDist = addSlider({
      label: "Distance (px)",
      min: 1,
      max: 48,
      step: 1,
      get: () => (working.kind === "motion-blur" ? working.params.distance : 1),
      set: (v) => {
        if (working.kind === "motion-blur") working.params.distance = v;
      },
    });
    syncers.push(sAngle.sync, sDist.sync);
  } else if (working.kind === "add-noise") {
    const sAmt = addSlider({
      label: "Amount (%)",
      min: 1,
      max: 100,
      step: 1,
      get: () => (working.kind === "add-noise" ? working.params.amount : 0),
      set: (v) => {
        if (working.kind === "add-noise") working.params.amount = v;
      },
    });
    const optRow = document.createElement("div");
    optRow.className = "pryma-filter-opt-row";
    const monoToggle = createToggleSwitch({
      label: "Monochrome",
      checked: working.params.monochrome,
      onChange: (checked) => {
        if (working.kind === "add-noise") {
          working.params.monochrome = checked;
          applyLivePreview(working);
          pushLocalState(working);
        }
      },
    });
    const reseedBtn = document.createElement("button");
    reseedBtn.type = "button";
    reseedBtn.className = "pryma-btn-compact";
    reseedBtn.textContent = "Reseed";
    reseedBtn.addEventListener("click", () => {
      if (working.kind === "add-noise") {
        working.params.seed = Math.floor(Math.random() * 100000);
        applyLivePreview(working);
        pushLocalState(working);
      }
    });
    optRow.append(monoToggle.row, reseedBtn);
    controlsContainer.appendChild(optRow);
    syncers.push(sAmt.sync, () => {
      if (working.kind === "add-noise") {
        monoToggle.setChecked(working.params.monochrome);
      }
    });
  } else if (working.kind === "posterize") {
    const s = addSlider({
      label: "Levels",
      min: 2,
      max: 16,
      step: 1,
      get: () => (working.kind === "posterize" ? working.params.levels : 4),
      set: (v) => {
        if (working.kind === "posterize") working.params.levels = v;
      },
    });
    syncers.push(s.sync);
  } else if (working.kind === "mosaic") {
    const s = addSlider({
      label: "Block Size (px)",
      min: 2,
      max: 32,
      step: 1,
      get: () => (working.kind === "mosaic" ? working.params.blockSize : 4),
      set: (v) => {
        if (working.kind === "mosaic") working.params.blockSize = v;
      },
    });
    syncers.push(s.sync);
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
  pasteBtn.disabled = !filterClipboard.has(kind);

  const bakeBtn = document.createElement("button");
  bakeBtn.type = "button";
  bakeBtn.className = "pryma-btn-compact";
  bakeBtn.textContent = "Bake";
  bakeBtn.title = "Destructively apply filter into layer pixels & overscan";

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
    working = createDefaultFilterItem(kind, targetId);
    syncAll();
    applyLivePreview(working);
    pushLocalState(working);
  });

  copyBtn.addEventListener("click", () => {
    filterClipboard.set(kind, cloneFilter(working));
    pasteBtn.disabled = false;
  });

  pasteBtn.addEventListener("click", () => {
    const saved = filterClipboard.get(kind);
    if (!saved) return;
    working = { ...cloneFilter(saved), id: targetId, enabled: true };
    syncAll();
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
    if (activeFilterCleanup === cancelAndClose) activeFilterCleanup = null;
    modal.remove();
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
      id: `filter-${Date.now().toString(36)}`,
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
    const itemToBake = cloneFilter(working);
    const remainingFx = (beforeFx ?? []).filter((i) => i.id !== targetId);
    const { width: docW, height: docH } = hub.doc.getState();
    const layers = collectNestedLayers(node);

    const snapshots = layers.map((layer) => {
      const beforePixels = new Uint32Array(layer.pixels);
      const beforeOverscan = layer.overscan
        ? cloneLayerOverscan(layer.overscan)
        : undefined;
      const result = bakeFilterIntoLayerBuffers(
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
      id: `bake-filter-${Date.now().toString(36)}`,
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
          working = cloneFilter(localHistory[localHistoryIndex]);
          syncAll();
          applyLivePreview(working);
        }
      } else if (localHistoryIndex > 0) {
        localHistoryIndex -= 1;
        working = cloneFilter(localHistory[localHistoryIndex]);
        syncAll();
        applyLivePreview(working);
      }
    }
  };

  window.addEventListener("keydown", onKeyDown, true);
  const unsubTab = hub.events.on("tabs:will-change", cancelAndClose);
  activeFilterCleanup = cancelAndClose;

  document.body.appendChild(modal);
  syncAll();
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
    lastWindowPos.get(kind) ?? defaultPos,
    (pos) => {
      lastWindowPos.set(kind, pos);
    }
  );
}
