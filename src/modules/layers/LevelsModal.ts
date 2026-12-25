import {
  applyLevelsToBuffer,
  attachFloatingWindowDrag,
  attachLabelScrub,
  cloneLevels,
  createDefaultEaseSide,
  DEFAULT_LEVELS,
  evaluateLevelsAtFrame,
  getViewportBottomRightPos,
  isDefaultLevels,
  lockEwResizeCursor,
  type Command,
  type DocumentNode,
  type LevelsEffect,
  type PrymaHub,
} from "../../core";
import { createBakeAdjustmentCommand } from "./bakeAdjustment";

export interface OpenLevelsModalOptions {
  hub: PrymaHub;
  node: DocumentNode;
  /** When provided, edits/creates a timeline Levels (L) keyframe at this 0-based frame */
  timelineFrame?: number;
  /** When true (Opt+Cmd+L), initializes with the last saved Levels settings */
  applyLast?: boolean;
}

const LAST_LEVELS_STORAGE_KEY = "pryma:last-levels";
let activeLevelsWindow: HTMLElement | null = null;
let lastLevelsWindowPos: { left: number; top: number } | null = null;
let copiedLevelsPreset: LevelsEffect | null = null;
let lastLevelsSettings: LevelsEffect | null = null;

function loadLastLevelsSettings(): LevelsEffect | null {
  if (lastLevelsSettings) return lastLevelsSettings;
  try {
    const raw = localStorage.getItem(LAST_LEVELS_STORAGE_KEY);
    if (!raw) return null;
    const p = JSON.parse(raw) as Partial<LevelsEffect>;
    if (
      typeof p.inBlack === "number" &&
      typeof p.gamma === "number" &&
      typeof p.inWhite === "number" &&
      typeof p.outBlack === "number" &&
      typeof p.outWhite === "number"
    ) {
      lastLevelsSettings = {
        inBlack: p.inBlack,
        gamma: p.gamma,
        inWhite: p.inWhite,
        outBlack: p.outBlack,
        outWhite: p.outWhite,
      };
      return lastLevelsSettings;
    }
  } catch {
    // Ignore storage errors
  }
  return null;
}

function saveLastLevelsSettings(levels: LevelsEffect): void {
  lastLevelsSettings = cloneLevels(levels);
  try {
    localStorage.setItem(
      LAST_LEVELS_STORAGE_KEY,
      JSON.stringify(lastLevelsSettings)
    );
  } catch {
    // Ignore storage errors
  }
}

function computeHistogram(hub: PrymaHub, node: DocumentNode): Uint32Array {
  const bins = new Uint32Array(256);
  const layers =
    node.kind === "layer" ? [node] : hub.doc.collectLayersFromNodes([node]);
  for (const layer of layers) {
    if (!layer.visible) continue;
    const px = layer.pixels;
    for (let i = 0; i < px.length; i++) {
      const c = px[i];
      if (((c >>> 24) & 0xff) === 0) continue;
      const r = c & 0xff;
      const g = (c >>> 8) & 0xff;
      const b = (c >>> 16) & 0xff;
      const lum = Math.min(255, Math.round(0.299 * r + 0.587 * g + 0.114 * b));
      bins[lum]++;
    }
  }
  return bins;
}

/**
 * Opens a non-destructive Levels adjustment modal for a layer or folder
 * (or a Timeline Levels keyframe when `timelineFrame` is specified).
 */
export function openLevelsModal(options: OpenLevelsModalOptions): void {
  if (activeLevelsWindow) {
    activeLevelsWindow.remove();
    activeLevelsWindow = null;
  }

  const { hub, node, timelineFrame, applyLast } = options;
  if (!hub.doc.hasActiveDocument()) return;
  const openedTabId = hub.doc.getActiveTabId();
  const state = hub.doc.getState();
  const track = state.timeline.tracks.find((t) => t.nodeId === node.id);
  const useTimelineKey =
    timelineFrame !== undefined ||
    Boolean(track && track.levelsKeyframes && track.levelsKeyframes.length > 0);
  const targetFrame = timelineFrame ?? state.timeline.currentFrame;

  const initialLevels: LevelsEffect = useTimelineKey && track
    ? cloneLevels(
        evaluateLevelsAtFrame(track.levelsKeyframes, targetFrame) ?? node.levels
      )
    : cloneLevels(node.levels);

  const beforeNodeLevels = node.levels ? { ...node.levels } : undefined;
  const beforeTrackKeys = track?.levelsKeyframes
    ? track.levelsKeyframes.map((k) => ({
        ...k,
        levels: { ...k.levels },
        inEase: { ...k.inEase },
        outEase: { ...k.outEase },
      }))
    : undefined;

  const lastSaved = applyLast ? loadLastLevelsSettings() : null;
  let working: LevelsEffect = lastSaved
    ? cloneLevels(lastSaved)
    : cloneLevels(initialLevels);
  const localHistory: LevelsEffect[] = [cloneLevels(initialLevels)];
  let localHistoryIndex = 0;
  if (lastSaved) {
    localHistory.push(cloneLevels(working));
    localHistoryIndex = 1;
  }
  const bins = computeHistogram(hub, node);
  hub.isGlobalHistoryLocked = true;

  const applyLive = (next: LevelsEffect) => {
    const normalized = isDefaultLevels(next) ? undefined : { ...next };
    if (useTimelineKey && track) {
      if (!track.levelsKeyframes) track.levelsKeyframes = [];
      const existing = track.levelsKeyframes.find(
        (k) => k.frame === targetFrame
      );
      if (existing) {
        existing.levels = cloneLevels(next);
      } else {
        track.levelsKeyframes.push({
          frame: targetFrame,
          levels: cloneLevels(next),
          inEase: createDefaultEaseSide("linear"),
          outEase: createDefaultEaseSide("linear"),
        });
        track.levelsKeyframes.sort((a, b) => a.frame - b.frame);
      }
      hub.events.emit("timeline:changed", {});
      hub.doc.markDirty();
    } else {
      hub.doc.updateNodeProps(node.id, { levels: normalized });
    }
  };

  const restoreBefore = () => {
    if (useTimelineKey && track) {
      track.levelsKeyframes = beforeTrackKeys
        ? beforeTrackKeys.map((k) => ({
            ...k,
            levels: { ...k.levels },
            inEase: { ...k.inEase },
            outEase: { ...k.outEase },
          }))
        : [];
      hub.events.emit("timeline:changed", {});
      hub.doc.markDirty();
    } else {
      hub.doc.updateNodeProps(node.id, { levels: beforeNodeLevels });
    }
  };

  const modal = document.createElement("div");
  modal.className = "pryma-modal pryma-levels-modal";
  activeLevelsWindow = modal;
  modal.addEventListener("pointerdown", (e) => e.stopPropagation());

  const titleEl = document.createElement("div");
  titleEl.className = "pryma-modal-title pryma-levels-title";
  titleEl.textContent =
    useTimelineKey && track
      ? `Levels — ${node.name} (F${targetFrame + 1})`
      : `Levels — ${node.name}`;

  // Histogram canvas
  const histWrap = document.createElement("div");
  histWrap.className = "pryma-levels-hist-wrap";
  const histCanvas = document.createElement("canvas");
  histCanvas.width = 280;
  histCanvas.height = 84;
  histCanvas.className = "pryma-levels-hist";
  histWrap.appendChild(histCanvas);

  const renderHistogram = () => {
    const ctx = histCanvas.getContext("2d");
    if (!ctx) return;
    const w = histCanvas.width;
    const h = histCanvas.height;
    ctx.clearRect(0, 0, w, h);

    let maxBin = 1;
    for (let i = 0; i < 256; i++) {
      if (bins[i] > maxBin) maxBin = bins[i];
    }

    ctx.fillStyle = "rgba(192, 132, 252, 0.55)";
    for (let x = 0; x < w; x++) {
      const binIdx = Math.min(255, Math.floor((x / w) * 256));
      const norm = Math.sqrt(bins[binIdx] / maxBin);
      const barH = Math.round(norm * (h - 6));
      if (barH > 0) {
        ctx.fillRect(x, h - barH, 1, barH);
      }
    }
  };
  renderHistogram();

  // Input Levels Slider Bar
  const inBarWrap = document.createElement("div");
  inBarWrap.className = "pryma-levels-bar-wrap";
  const inBar = document.createElement("div");
  inBar.className = "pryma-levels-bar is-input";

  const inBlackHandle = document.createElement("div");
  inBlackHandle.className = "pryma-levels-handle is-black";
  inBlackHandle.title = "Input Black";

  const gammaHandle = document.createElement("div");
  gammaHandle.className = "pryma-levels-handle is-gamma";
  gammaHandle.title = "Midtones (Gamma)";

  const inWhiteHandle = document.createElement("div");
  inWhiteHandle.className = "pryma-levels-handle is-white";
  inWhiteHandle.title = "Input White";

  inBar.append(inBlackHandle, gammaHandle, inWhiteHandle);
  inBarWrap.appendChild(inBar);

  // Input numeric fields
  const inNumsRow = document.createElement("div");
  inNumsRow.className = "pryma-levels-nums";

  const createNumField = (
    labelText: string,
    min: number,
    max: number,
    step: number,
    onChange: (val: number) => void
  ): HTMLInputElement => {
    const grp = document.createElement("label");
    grp.className = "pryma-option-group";
    const lbl = document.createElement("span");
    lbl.textContent = labelText;
    const inp = document.createElement("input");
    inp.type = "number";
    inp.min = String(min);
    inp.max = String(max);
    inp.step = String(step);
    inp.className = "pryma-option-input pryma-levels-num-input";
    attachLabelScrub(lbl, inp, { dispatchChangeLive: true });
    const handleInput = () => {
      const parsed = Number(inp.value);
      if (!Number.isNaN(parsed)) onChange(parsed);
    };
    inp.addEventListener("input", handleInput);
    inp.addEventListener("change", () => {
      handleInput();
      pushLocalSnapshot();
    });
    grp.append(lbl, inp);
    inNumsRow.appendChild(grp);
    return inp;
  };

  const inBlackInput = createNumField("In", 0, 253, 1, (v) => {
    working.inBlack = Math.max(0, Math.min(working.inWhite - 2, Math.round(v)));
    syncUI();
    applyLive(working);
  });
  const gammaInput = createNumField("γ", 0.1, 9.99, 0.05, (v) => {
    working.gamma = Math.max(0.1, Math.min(9.99, Math.round(v * 100) / 100));
    syncUI();
    applyLive(working);
  });
  const inWhiteInput = createNumField("Out", 2, 255, 1, (v) => {
    working.inWhite = Math.max(working.inBlack + 2, Math.min(255, Math.round(v)));
    syncUI();
    applyLive(working);
  });

  // Output Levels Bar
  const outLabel = document.createElement("div");
  outLabel.className = "pryma-levels-section-label";
  outLabel.textContent = "Output Levels";

  const outBarWrap = document.createElement("div");
  outBarWrap.className = "pryma-levels-bar-wrap";
  const outBar = document.createElement("div");
  outBar.className = "pryma-levels-bar is-output";

  const outBlackHandle = document.createElement("div");
  outBlackHandle.className = "pryma-levels-handle is-black";
  outBlackHandle.title = "Output Black";

  const outWhiteHandle = document.createElement("div");
  outWhiteHandle.className = "pryma-levels-handle is-white";
  outWhiteHandle.title = "Output White";

  outBar.append(outBlackHandle, outWhiteHandle);
  outBarWrap.appendChild(outBar);

  const outNumsRow = document.createElement("div");
  outNumsRow.className = "pryma-levels-nums is-output";

  const makeOutField = (
    labelText: string,
    onChange: (val: number) => void
  ): HTMLInputElement => {
    const grp = document.createElement("label");
    grp.className = "pryma-option-group";
    const lbl = document.createElement("span");
    lbl.textContent = labelText;
    const inp = document.createElement("input");
    inp.type = "number";
    inp.min = "0";
    inp.max = "255";
    inp.step = "1";
    inp.className = "pryma-option-input pryma-levels-num-input";
    attachLabelScrub(lbl, inp, { dispatchChangeLive: true });
    const handleInput = () => {
      const parsed = Number(inp.value);
      if (!Number.isNaN(parsed)) onChange(parsed);
    };
    inp.addEventListener("input", handleInput);
    inp.addEventListener("change", () => {
      handleInput();
      pushLocalSnapshot();
    });
    grp.append(lbl, inp);
    outNumsRow.appendChild(grp);
    return inp;
  };

  const outBlackInput = makeOutField("Min", (v) => {
    working.outBlack = Math.max(0, Math.min(255, Math.round(v)));
    syncUI();
    applyLive(working);
  });
  const outWhiteInput = makeOutField("Max", (v) => {
    working.outWhite = Math.max(0, Math.min(255, Math.round(v)));
    syncUI();
    applyLive(working);
  });

  // Adjustment actions row (Reset / Copy / Paste / Bake)
  const actionsRow = document.createElement("div");
  actionsRow.className = "pryma-levels-footer";

  const resetBtn = document.createElement("button");
  resetBtn.type = "button";
  resetBtn.className = "pryma-btn-compact";
  resetBtn.textContent = "Reset";
  resetBtn.addEventListener("click", () => {
    working = { ...DEFAULT_LEVELS };
    syncUI();
    applyLive(working);
    pushLocalSnapshot();
  });

  const copyBtn = document.createElement("button");
  copyBtn.type = "button";
  copyBtn.className = "pryma-btn-compact";
  copyBtn.textContent = "Copy";
  copyBtn.title = "Copy current Levels settings";

  const pasteBtn = document.createElement("button");
  pasteBtn.type = "button";
  pasteBtn.className = "pryma-btn-compact";
  pasteBtn.textContent = "Paste";
  pasteBtn.title = "Paste copied Levels settings";
  pasteBtn.disabled = copiedLevelsPreset === null;

  copyBtn.addEventListener("click", () => {
    copiedLevelsPreset = cloneLevels(working);
    pasteBtn.disabled = false;
  });

  pasteBtn.addEventListener("click", () => {
    if (!copiedLevelsPreset) return;
    working = cloneLevels(copiedLevelsPreset);
    syncUI();
    applyLive(working);
    pushLocalSnapshot();
  });

  const bakeBtn = document.createElement("button");
  bakeBtn.type = "button";
  bakeBtn.className = "pryma-btn-compact";
  bakeBtn.textContent = "Bake";
  if (useTimelineKey) {
    bakeBtn.disabled = true;
    bakeBtn.title = "Bake is available only for node-level adjustments";
  } else {
    bakeBtn.title =
      node.kind === "folder"
        ? "Bake Levels destructively into all nested layers and reset settings"
        : "Bake Levels destructively into layer pixels and reset settings";
  }

  actionsRow.append(resetBtn, copyBtn, pasteBtn, bakeBtn);

  // Standard modal footer (Cancel / OK) matching New Canvas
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

  modal.append(
    titleEl,
    histWrap,
    inBarWrap,
    inNumsRow,
    outLabel,
    outBarWrap,
    outNumsRow,
    actionsRow,
    footer
  );
  document.body.appendChild(modal);

  const defaultPos = getViewportBottomRightPos(
    hub.ui.viewport,
    modal,
    12,
    hub.handedness === "left"
  );
  attachFloatingWindowDrag(
    modal,
    titleEl,
    lastLevelsWindowPos ?? defaultPos,
    (pos) => {
      lastLevelsWindowPos = pos;
    }
  );

  const syncUI = () => {
    inBlackInput.value = String(Math.round(working.inBlack));
    gammaInput.value = working.gamma.toFixed(2);
    inWhiteInput.value = String(Math.round(working.inWhite));
    outBlackInput.value = String(Math.round(working.outBlack));
    outWhiteInput.value = String(Math.round(working.outWhite));

    inBlackHandle.style.left = `${(working.inBlack / 255) * 100}%`;
    inWhiteHandle.style.left = `${(working.inWhite / 255) * 100}%`;

    const gammaRatio = Math.pow(0.5, working.gamma);
    const gammaPos =
      working.inBlack + gammaRatio * (working.inWhite - working.inBlack);
    gammaHandle.style.left = `${(gammaPos / 255) * 100}%`;

    outBlackHandle.style.left = `${(working.outBlack / 255) * 100}%`;
    outWhiteHandle.style.left = `${(working.outWhite / 255) * 100}%`;
  };

  const attachHandleDrag = (
    handle: HTMLElement,
    bar: HTMLElement,
    onMoveVal: (norm01: number) => void
  ) => {
    handle.addEventListener("pointerdown", (e) => {
      if (e.button !== 0) return;
      e.preventDefault();
      e.stopPropagation();
      const releaseCursor = lockEwResizeCursor();
      const updateFromClientX = (clientX: number) => {
        const rect = bar.getBoundingClientRect();
        const norm = Math.max(0, Math.min(1, (clientX - rect.left) / Math.max(1, rect.width)));
        onMoveVal(norm);
        syncUI();
        applyLive(working);
      };
      const onMove = (ev: PointerEvent) => updateFromClientX(ev.clientX);
      const onUp = () => {
        releaseCursor();
        window.removeEventListener("pointermove", onMove);
        window.removeEventListener("pointerup", onUp);
        window.removeEventListener("pointercancel", onUp);
        pushLocalSnapshot();
      };
      window.addEventListener("pointermove", onMove);
      window.addEventListener("pointerup", onUp);
      window.addEventListener("pointercancel", onUp);
    });
  };

  attachHandleDrag(inBlackHandle, inBar, (norm) => {
    working.inBlack = Math.max(0, Math.min(working.inWhite - 2, Math.round(norm * 255)));
  });
  attachHandleDrag(inWhiteHandle, inBar, (norm) => {
    working.inWhite = Math.max(working.inBlack + 2, Math.min(255, Math.round(norm * 255)));
  });
  attachHandleDrag(gammaHandle, inBar, (norm) => {
    const pos = norm * 255;
    const span = Math.max(2, working.inWhite - working.inBlack);
    const ratio = Math.max(0.02, Math.min(0.98, (pos - working.inBlack) / span));
    const g = Math.log(ratio) / Math.log(0.5);
    working.gamma = Math.max(0.1, Math.min(9.99, Math.round(g * 100) / 100));
  });
  attachHandleDrag(outBlackHandle, outBar, (norm) => {
    working.outBlack = Math.round(norm * 255);
  });
  attachHandleDrag(outWhiteHandle, outBar, (norm) => {
    working.outWhite = Math.round(norm * 255);
  });

  const levelsEqual = (a: LevelsEffect, b: LevelsEffect): boolean =>
    Math.round(a.inBlack) === Math.round(b.inBlack) &&
    Math.abs(a.gamma - b.gamma) < 0.005 &&
    Math.round(a.inWhite) === Math.round(b.inWhite) &&
    Math.round(a.outBlack) === Math.round(b.outBlack) &&
    Math.round(a.outWhite) === Math.round(b.outWhite);

  const pushLocalSnapshot = () => {
    const cur = localHistory[localHistoryIndex];
    if (cur && levelsEqual(cur, working)) return;
    localHistory.length = localHistoryIndex + 1;
    localHistory.push(cloneLevels(working));
    localHistoryIndex = localHistory.length - 1;
  };

  const undoLocal = () => {
    const cur = localHistory[localHistoryIndex];
    if (cur && !levelsEqual(cur, working)) {
      working = cloneLevels(cur);
      syncUI();
      applyLive(working);
      return;
    }
    if (localHistoryIndex <= 0) return;
    localHistoryIndex -= 1;
    working = cloneLevels(localHistory[localHistoryIndex]);
    syncUI();
    applyLive(working);
  };

  const redoLocal = () => {
    if (localHistoryIndex >= localHistory.length - 1) return;
    localHistoryIndex += 1;
    working = cloneLevels(localHistory[localHistoryIndex]);
    syncUI();
    applyLive(working);
  };

  const closeAndCleanup = () => {
    unsubWillChange();
    unsubTabsChanged();
    hub.isGlobalHistoryLocked = false;
    localHistory.length = 0;
    window.removeEventListener("keydown", onKeyDown, true);
    modal.remove();
    if (activeLevelsWindow === modal) activeLevelsWindow = null;
  };

  const handleCancel = () => {
    restoreBefore();
    closeAndCleanup();
  };

  const handleBake = () => {
    if (useTimelineKey) return;
    const levelsToBake = cloneLevels(working);
    saveLastLevelsSettings(levelsToBake);
    restoreBefore();
    const cmd = createBakeAdjustmentCommand({
      hub,
      node,
      propKey: "levels",
      label:
        node.kind === "folder"
          ? `Bake Levels (${node.name} Folder)`
          : `Bake Levels (${node.name})`,
      beforeProp: beforeNodeLevels,
      applyEffect: (buf) => applyLevelsToBuffer(buf, levelsToBake),
    });
    closeAndCleanup();
    hub.history.execute(cmd);
  };

  bakeBtn.addEventListener("click", handleBake);

  const handleConfirm = () => {
    saveLastLevelsSettings(working);
    const finalLevels = isDefaultLevels(working) ? undefined : { ...working };
    if (useTimelineKey && track) {
      const afterKeys = (track.levelsKeyframes ?? []).map((k) => ({
        ...k,
        levels: { ...k.levels },
        inEase: { ...k.inEase },
        outEase: { ...k.outEase },
      }));
      const cmd: Command = {
        id: crypto.randomUUID(),
        label: "Edit Levels Keyframe",
        execute: () => {
          track.levelsKeyframes = afterKeys.map((k) => ({
            ...k,
            levels: { ...k.levels },
            inEase: { ...k.inEase },
            outEase: { ...k.outEase },
          }));
          hub.events.emit("timeline:changed", {});
          hub.doc.markDirty();
        },
        undo: () => {
          track.levelsKeyframes = beforeTrackKeys
            ? beforeTrackKeys.map((k) => ({
                ...k,
                levels: { ...k.levels },
                inEase: { ...k.inEase },
                outEase: { ...k.outEase },
              }))
            : [];
          hub.events.emit("timeline:changed", {});
          hub.doc.markDirty();
        },
      };
      hub.history.pushExecuted(cmd);
    } else {
      const cmd: Command = {
        id: crypto.randomUUID(),
        label: finalLevels ? "Levels Adjustment" : "Reset Levels",
        execute: () => {
          hub.doc.updateNodeProps(node.id, { levels: finalLevels });
        },
        undo: () => {
          hub.doc.updateNodeProps(node.id, { levels: beforeNodeLevels });
        },
      };
      hub.history.pushExecuted(cmd);
    }
    closeAndCleanup();
  };

  cancelBtn.addEventListener("click", handleCancel);
  okBtn.addEventListener("click", handleConfirm);

  const onKeyDown = (e: KeyboardEvent) => {
    if ((e.metaKey || e.ctrlKey) && !e.altKey && e.code === "KeyZ") {
      e.preventDefault();
      e.stopImmediatePropagation();
      if (e.shiftKey) {
        redoLocal();
      } else {
        undoLocal();
      }
      return;
    }
    if (e.key === "Escape") {
      e.preventDefault();
      e.stopPropagation();
      handleCancel();
    } else if (e.key === "Enter" && !(e.target instanceof HTMLInputElement)) {
      e.preventDefault();
      e.stopPropagation();
      handleConfirm();
    }
  };
  window.addEventListener("keydown", onKeyDown, true);
  const unsubWillChange = hub.events.on("tabs:will-change", () => {
    handleCancel();
  });
  const unsubTabsChanged = hub.events.on("tabs:changed", ({ activeTabId }) => {
    if (activeTabId !== openedTabId) {
      closeAndCleanup();
    }
  });

  syncUI();
  if (lastSaved) {
    applyLive(working);
  }
}
