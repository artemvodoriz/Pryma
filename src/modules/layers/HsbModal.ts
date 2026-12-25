import {
  applyHsbToBuffer,
  attachFloatingWindowDrag,
  attachLabelScrub,
  cloneHsb,
  createDefaultEaseSide,
  DEFAULT_HSB,
  evaluateHsbAtFrame,
  getViewportBottomRightPos,
  isDefaultHsb,
  lockEwResizeCursor,
  type Command,
  type HsbEffect,
  type PrymaHub,
  type TimelineData,
  type TimelineHsbKey,
} from "../../core";
import { createBakeAdjustmentCommand } from "./bakeAdjustment";

const LAST_HSB_STORAGE_KEY = "pryma:last-hsb";

/** Internal HSB preset clipboard shared exclusively between HsbModal instances via Copy/Paste buttons. */
let hsbClipboard: HsbEffect | null = null;

/** Remembered floating window position across openings in the current session. */
let lastHsbWindowPos: { left: number; top: number } | null = null;
let activeHsbWindow: HTMLElement | null = null;

function clampInt(value: number, min: number, max: number): number {
  if (!Number.isFinite(value)) return min;
  return Math.max(min, Math.min(max, Math.round(value)));
}

function normalizeHsb(hsb: Partial<HsbEffect> | null | undefined): HsbEffect {
  return {
    hue: clampInt(hsb?.hue ?? DEFAULT_HSB.hue, -180, 180),
    saturation: clampInt(hsb?.saturation ?? DEFAULT_HSB.saturation, -100, 100),
    brightness: clampInt(hsb?.brightness ?? DEFAULT_HSB.brightness, -100, 100),
  };
}

function hsbEqual(a: HsbEffect, b: HsbEffect): boolean {
  return a.hue === b.hue && a.saturation === b.saturation && a.brightness === b.brightness;
}

function loadLastHsb(): HsbEffect | null {
  try {
    const raw = localStorage.getItem(LAST_HSB_STORAGE_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as Partial<HsbEffect>;
    return normalizeHsb(parsed);
  } catch {
    return null;
  }
}

function saveLastHsb(hsb: HsbEffect): void {
  try {
    localStorage.setItem(LAST_HSB_STORAGE_KEY, JSON.stringify(hsb));
  } catch {
    // Ignore storage quota errors
  }
}

function buildTimelineWithHsbKey(
  baseTimeline: TimelineData,
  nodeId: string,
  frame: number,
  hsb: HsbEffect
): TimelineData {
  const cloned = structuredClone(baseTimeline);
  let track = cloned.tracks.find((t) => t.nodeId === nodeId);
  if (!track) {
    track = {
      id: `trk-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 7)}`,
      nodeId,
      collapsed: false,
      cels: [],
      keyframes: [],
      opacityKeyframes: [],
      levelsKeyframes: [],
      hsbKeyframes: [],
    };
    cloned.tracks.push(track);
  }
  const list: TimelineHsbKey[] = track.hsbKeyframes ? [...track.hsbKeyframes] : [];
  const existingIdx = list.findIndex((k) => k.frame === frame);
  if (existingIdx >= 0) {
    list[existingIdx] = {
      ...list[existingIdx],
      hsb: cloneHsb(hsb),
    };
  } else {
    list.push({
      frame,
      hsb: cloneHsb(hsb),
      inEase: createDefaultEaseSide("linear"),
      outEase: createDefaultEaseSide("linear"),
    });
    list.sort((a, b) => a.frame - b.frame);
  }
  track.hsbKeyframes = list;
  return cloned;
}

/**
 * Opens the non-destructive Hue / Saturation / Brightness floating adjustment window
 * matching the standard Pryma Levels floating window design.
 */
export function openHsbModal(
  hub: PrymaHub,
  options: { nodeId: string; frame?: number; applyLast?: boolean }
): void {
  if (!hub.doc.hasActiveDocument()) return;
  if (activeHsbWindow) {
    activeHsbWindow.focus();
    return;
  }

  const openedTabId = hub.doc.getActiveTabId();
  const node = hub.doc.findNode(options.nodeId);
  if (!node) return;

  const timelineFrame =
    typeof options.frame === "number" && Number.isFinite(options.frame)
      ? Math.max(0, Math.round(options.frame))
      : undefined;
  const isTimelineMode = timelineFrame !== undefined;

  const initialNodeHsb = node.hsb ? cloneHsb(node.hsb) : undefined;
  const initialTimeline = structuredClone(hub.doc.getState().timeline);

  let initialHsb: HsbEffect;
  if (isTimelineMode) {
    const track = initialTimeline.tracks.find((t) => t.nodeId === node.id);
    const keys = track?.hsbKeyframes ?? [];
    const exact = keys.find((k) => k.frame === timelineFrame);
    initialHsb = exact
      ? cloneHsb(exact.hsb)
      : (keys.length > 0 ? evaluateHsbAtFrame(keys, timelineFrame) : null) ??
        cloneHsb(DEFAULT_HSB);
  } else {
    initialHsb = cloneHsb(initialNodeHsb);
  }

  const lastSaved = options.applyLast ? loadLastHsb() : null;
  let workingHsb: HsbEffect = lastSaved ? cloneHsb(lastSaved) : cloneHsb(initialHsb);

  // Lock global history while the floating adjustment window is open.
  hub.isGlobalHistoryLocked = true;

  const localHistory: HsbEffect[] = [cloneHsb(initialHsb)];
  let localHistoryIndex = 0;
  if (lastSaved) {
    localHistory.push(cloneHsb(workingHsb));
    localHistoryIndex = 1;
  }

  const modal = document.createElement("div");
  modal.className = "pryma-modal pryma-levels-modal pryma-hsb-modal";
  modal.tabIndex = -1;
  activeHsbWindow = modal;
  modal.addEventListener("pointerdown", (e) => e.stopPropagation());

  const titleEl = document.createElement("div");
  titleEl.className = "pryma-modal-title pryma-levels-title";
  titleEl.textContent = isTimelineMode
    ? `Hue / Saturation — ${node.name} (F${timelineFrame + 1})`
    : `Hue / Saturation — ${node.name}`;
  modal.appendChild(titleEl);

  interface ChannelControl {
    key: keyof HsbEffect;
    min: number;
    max: number;
    handle: HTMLDivElement;
    num: HTMLInputElement;
  }
  const controls: ChannelControl[] = [];

  const syncControls = (hsb: HsbEffect): void => {
    for (const ctrl of controls) {
      const val = hsb[ctrl.key];
      ctrl.num.value = String(val);
      const pct = ((val - ctrl.min) / (ctrl.max - ctrl.min)) * 100;
      ctrl.handle.style.left = `${Math.max(0, Math.min(100, pct))}%`;
    }
  };

  const applyLivePreview = (hsb: HsbEffect): void => {
    if (isTimelineMode) {
      const nextTimeline = buildTimelineWithHsbKey(
        initialTimeline,
        node.id,
        timelineFrame,
        hsb
      );
      hub.doc.setTimelineData(nextTimeline, true);
    } else {
      node.hsb = isDefaultHsb(hsb) ? undefined : cloneHsb(hsb);
      hub.events.emit("layer:updated", { nodeId: node.id });
      hub.events.emit("document:dirty", {});
    }
  };

  const restoreInitial = (): void => {
    if (isTimelineMode) {
      hub.doc.setTimelineData(structuredClone(initialTimeline), true);
    } else {
      node.hsb = initialNodeHsb ? cloneHsb(initialNodeHsb) : undefined;
      hub.events.emit("layer:updated", { nodeId: node.id });
      hub.events.emit("document:dirty", {});
    }
  };

  const pushLocalState = (hsb: HsbEffect): void => {
    const current = localHistory[localHistoryIndex];
    if (current && hsbEqual(current, hsb)) return;
    if (localHistoryIndex < localHistory.length - 1) {
      localHistory.splice(localHistoryIndex + 1);
    }
    localHistory.push(cloneHsb(hsb));
    if (localHistory.length > 100) {
      localHistory.shift();
    } else {
      localHistoryIndex++;
    }
  };

  const createChannelBlock = (
    key: keyof HsbEffect,
    labelText: string,
    min: number,
    max: number,
    barClass: string
  ): void => {
    const headerRow = document.createElement("div");
    headerRow.className = "pryma-levels-nums";

    const sectionLbl = document.createElement("div");
    sectionLbl.className = "pryma-levels-section-label";
    sectionLbl.textContent = labelText;

    const grp = document.createElement("label");
    grp.className = "pryma-option-group";

    const num = document.createElement("input");
    num.type = "number";
    num.min = String(min);
    num.max = String(max);
    num.step = "1";
    num.className = "pryma-option-input pryma-levels-num-input";
    attachLabelScrub(sectionLbl, num, { dispatchChangeLive: true });

    grp.appendChild(num);
    headerRow.append(sectionLbl, grp);

    const barWrap = document.createElement("div");
    barWrap.className = "pryma-levels-bar-wrap";

    const bar = document.createElement("div");
    bar.className = `pryma-levels-bar ${barClass}`;

    const handle = document.createElement("div");
    handle.className = "pryma-levels-handle is-gamma";
    handle.title = labelText;

    bar.appendChild(handle);
    barWrap.appendChild(bar);
    modal.append(headerRow, barWrap);

    const updateFromValue = (rawVal: number, commitHistory: boolean): void => {
      const clamped = clampInt(rawVal, min, max);
      workingHsb = { ...workingHsb, [key]: clamped };
      syncControls(workingHsb);
      applyLivePreview(workingHsb);
      if (commitHistory) {
        pushLocalState(workingHsb);
      }
    };

    const valueFromPointer = (clientX: number): number => {
      const rect = bar.getBoundingClientRect();
      const ratio = rect.width > 0 ? (clientX - rect.left) / rect.width : 0.5;
      const clampedRatio = Math.max(0, Math.min(1, ratio));
      return Math.round(min + clampedRatio * (max - min));
    };

    bar.addEventListener("pointerdown", (e) => {
      if (e.button !== 0) return;
      e.preventDefault();
      e.stopPropagation();
      bar.setPointerCapture(e.pointerId);
      const releaseCursor = lockEwResizeCursor();
      updateFromValue(valueFromPointer(e.clientX), false);

      const onMove = (ev: PointerEvent) => {
        updateFromValue(valueFromPointer(ev.clientX), false);
      };
      const onUp = (ev: PointerEvent) => {
        releaseCursor();
        bar.releasePointerCapture(ev.pointerId);
        bar.removeEventListener("pointermove", onMove);
        bar.removeEventListener("pointerup", onUp);
        bar.removeEventListener("pointercancel", onUp);
        pushLocalState(workingHsb);
      };
      bar.addEventListener("pointermove", onMove);
      bar.addEventListener("pointerup", onUp);
      bar.addEventListener("pointercancel", onUp);
    });

    num.addEventListener("input", () => {
      const parsed = Number(num.value);
      if (Number.isFinite(parsed)) {
        const clamped = clampInt(parsed, min, max);
        workingHsb = { ...workingHsb, [key]: clamped };
        const pct = ((clamped - min) / (max - min)) * 100;
        handle.style.left = `${Math.max(0, Math.min(100, pct))}%`;
        applyLivePreview(workingHsb);
      }
    });
    num.addEventListener("change", () => {
      updateFromValue(Number(num.value), true);
    });

    controls.push({ key, min, max, handle, num });
  };

  createChannelBlock("hue", "Hue (°)", -180, 180, "is-hue");
  createChannelBlock("saturation", "Saturation (%)", -100, 100, "is-sat");
  createChannelBlock("brightness", "Brightness (%)", -100, 100, "is-bri");

  // Adjustment actions row (Reset / Copy / Paste / Bake)
  const actionsRow = document.createElement("div");
  actionsRow.className = "pryma-levels-footer";

  const resetBtn = document.createElement("button");
  resetBtn.type = "button";
  resetBtn.className = "pryma-btn-compact";
  resetBtn.textContent = "Reset";
  resetBtn.title = "Reset Hue, Saturation, and Brightness to 0";

  const copyBtn = document.createElement("button");
  copyBtn.type = "button";
  copyBtn.className = "pryma-btn-compact";
  copyBtn.textContent = "Copy";
  copyBtn.title = "Copy current HSB settings";

  const pasteBtn = document.createElement("button");
  pasteBtn.type = "button";
  pasteBtn.className = "pryma-btn-compact";
  pasteBtn.textContent = "Paste";
  pasteBtn.title = "Paste copied HSB settings";
  pasteBtn.disabled = hsbClipboard === null;

  const bakeBtn = document.createElement("button");
  bakeBtn.type = "button";
  bakeBtn.className = "pryma-btn-compact";
  bakeBtn.textContent = "Bake";
  if (isTimelineMode) {
    bakeBtn.disabled = true;
    bakeBtn.title = "Bake is available only for node-level adjustments";
  } else {
    bakeBtn.title =
      node.kind === "folder"
        ? "Bake Hue / Saturation destructively into all nested layers and reset settings"
        : "Bake Hue / Saturation destructively into layer pixels and reset settings";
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
  modal.append(actionsRow, footer);
  document.body.appendChild(modal);

  syncControls(workingHsb);

  const defaultPos = getViewportBottomRightPos(
    hub.ui.viewport,
    modal,
    12,
    hub.handedness === "left"
  );
  const detachDrag = attachFloatingWindowDrag(
    modal,
    titleEl,
    lastHsbWindowPos ?? defaultPos,
    (pos) => {
      lastHsbWindowPos = pos;
    }
  );

  const undoLocal = (): void => {
    if (localHistoryIndex <= 0) return;
    localHistoryIndex--;
    workingHsb = cloneHsb(localHistory[localHistoryIndex]);
    syncControls(workingHsb);
    applyLivePreview(workingHsb);
  };

  const redoLocal = (): void => {
    if (localHistoryIndex >= localHistory.length - 1) return;
    localHistoryIndex++;
    workingHsb = cloneHsb(localHistory[localHistoryIndex]);
    syncControls(workingHsb);
    applyLivePreview(workingHsb);
  };

  const cleanup = (): void => {
    unsubWillChange();
    unsubTabsChanged();
    window.removeEventListener("keydown", onKeyDown, true);
    detachDrag();
    modal.remove();
    activeHsbWindow = null;
    hub.isGlobalHistoryLocked = false;
  };

  const cancel = (): void => {
    restoreInitial();
    cleanup();
  };

  const commit = (): void => {
    const finalHsb = cloneHsb(workingHsb);
    saveLastHsb(finalHsb);

    // Restore initial state cleanly so the history Command records exact before/after.
    restoreInitial();

    if (isTimelineMode) {
      const beforeTimeline = structuredClone(initialTimeline);
      const afterTimeline = buildTimelineWithHsbKey(
        initialTimeline,
        node.id,
        timelineFrame,
        finalHsb
      );
      const cmd: Command = {
        id: `hsb-key-${Date.now().toString(36)}`,
        label: `HSB Keyframe (${node.name})`,
        execute: () => {
          hub.doc.setTimelineData(structuredClone(afterTimeline), true);
          hub.doc.markDirty();
        },
        undo: () => {
          hub.doc.setTimelineData(structuredClone(beforeTimeline), true);
          hub.doc.markDirty();
        },
      };
      cleanup();
      hub.history.execute(cmd);
    } else {
      const beforeHsb = initialNodeHsb ? cloneHsb(initialNodeHsb) : undefined;
      const afterHsb = isDefaultHsb(finalHsb) ? undefined : cloneHsb(finalHsb);
      const changed = !hsbEqual(beforeHsb ?? DEFAULT_HSB, afterHsb ?? DEFAULT_HSB);
      if (!changed) {
        cleanup();
        return;
      }
      const cmd: Command = {
        id: `hsb-node-${Date.now().toString(36)}`,
        label: `Hue / Saturation (${node.name})`,
        execute: () => {
          hub.doc.updateNodeProps(node.id, {
            hsb: afterHsb ? cloneHsb(afterHsb) : undefined,
          });
        },
        undo: () => {
          hub.doc.updateNodeProps(node.id, {
            hsb: beforeHsb ? cloneHsb(beforeHsb) : undefined,
          });
        },
      };
      cleanup();
      hub.history.execute(cmd);
    }
  };

  resetBtn.addEventListener("click", () => {
    workingHsb = cloneHsb(DEFAULT_HSB);
    syncControls(workingHsb);
    applyLivePreview(workingHsb);
    pushLocalState(workingHsb);
  });

  copyBtn.addEventListener("click", () => {
    hsbClipboard = cloneHsb(workingHsb);
    pasteBtn.disabled = false;
  });

  pasteBtn.addEventListener("click", () => {
    if (!hsbClipboard) return;
    workingHsb = cloneHsb(hsbClipboard);
    syncControls(workingHsb);
    applyLivePreview(workingHsb);
    pushLocalState(workingHsb);
  });

  bakeBtn.addEventListener("click", () => {
    if (isTimelineMode) return;
    const hsbToBake = cloneHsb(workingHsb);
    saveLastHsb(hsbToBake);
    restoreInitial();
    const cmd = createBakeAdjustmentCommand({
      hub,
      node,
      propKey: "hsb",
      label:
        node.kind === "folder"
          ? `Bake Hue / Saturation (${node.name} Folder)`
          : `Bake Hue / Saturation (${node.name})`,
      beforeProp: initialNodeHsb,
      applyEffect: (buf) => applyHsbToBuffer(buf, hsbToBake),
    });
    cleanup();
    hub.history.execute(cmd);
  });

  cancelBtn.addEventListener("click", cancel);
  okBtn.addEventListener("click", commit);

  const onKeyDown = (e: KeyboardEvent): void => {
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
  const unsubWillChange = hub.events.on("tabs:will-change", () => {
    cancel();
  });
  const unsubTabsChanged = hub.events.on("tabs:changed", ({ activeTabId }) => {
    if (activeTabId !== openedTabId) {
      cleanup();
    }
  });

  if (lastSaved) {
    applyLivePreview(workingHsb);
  }

  modal.focus();
}
