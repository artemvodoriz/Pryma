import {
  isShapeLayer,
  STORAGE_PRESSURE_PREFS_KEY,
  type CoreEventMap,
  type PrymaHub,
  type PrymaModule,
  type ShapeItem,
} from "../../core";

const MAX_LOG_ENTRIES = 300;
const DEBUG_ICON_SVG =
  '<svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><polyline points="4 17 10 11 4 5"/><line x1="12" y1="19" x2="20" y2="19"/></svg>';

const NOISY_MOVE_EVENTS = new Set<string>([
  "viewport:cursor",
  "viewport:pointermove",
  "viewport:transform",
  "viewport:zoom",
]);

const FOCUS_EVENTS = new Set<string>([
  "viewport:pointerdown",
  "viewport:pointerup",
  "tool:changed",
  "tool:brush-size",
  "tool:pressure-size",
  "layer:selected",
  "layer:updated",
  "layer:added",
  "layer:removed",
  "shapes:changed",
  "shapes:preview",
  "history:changed",
  "tabs:changed",
  "document:created",
  "document:dirty",
  "key",
]);

interface DebugEntry {
  ts: number;
  timeStr: string;
  event: string;
  detail: string;
  kind: "focus" | "move" | "other";
}

function r2(n: number | undefined): string {
  if (typeof n !== "number" || !Number.isFinite(n)) return "?";
  return Number.isInteger(n) ? String(n) : n.toFixed(2);
}

function summarizeShapeItem(item: ShapeItem): string {
  if (item.kind === "rect") {
    return `${item.id}(rect ${r2(item.x)},${r2(item.y)} ${r2(item.w)}x${r2(item.h)} op=${item.boolOp})`;
  }
  if (item.kind === "path") {
    const pts = item.anchors
      .slice(0, 4)
      .map((a) => `(${r2(a.x)},${r2(a.y)}${a.inHandle || a.outHandle ? "*" : ""})`)
      .join(" ");
    const more = item.anchors.length > 4 ? ` +${item.anchors.length - 4}` : "";
    return `${item.id}(path ${item.closed ? "closed" : "open"} n=${item.anchors.length} [${pts}${more}] op=${item.boolOp})`;
  }
  return `${item.id}(${item.kind} c=${r2(item.cx)},${r2(item.cy)} r=${r2(item.rx)},${r2(item.ry)} op=${item.boolOp})`;
}

/**
 * Lightweight diagnostic module that records EventBus and key actions
 * to help investigate interaction bugs and export traces to clipboard.
 */
export class DebugModule implements PrymaModule {
  readonly id = "mod-debug";

  private hub!: PrymaHub;
  private panelEl!: HTMLElement;
  private pressureBoxEl!: HTMLElement;
  private pressureBarFillEl!: HTMLElement;
  private pressureTextEl!: HTMLElement;
  private pressureNativeEl!: HTMLElement;
  private pressureToolEl!: HTMLElement;
  private listEl!: HTMLElement;
  private countEl!: HTMLElement;
  private pauseBtn!: HTMLButtonElement;
  private copyBtn!: HTMLButtonElement;
  private moveToggle!: HTMLInputElement;
  private allToggle!: HTMLInputElement;

  private lastRawEvent = "-";
  private lastRawType = "-";
  private lastRawPressure = 0;
  private strokeMinPressure = 0;
  private strokeMaxPressure = 0;
  private lastRawButtons = 0;
  private lastRawTilt = "0,0";
  private lastRawCoalesced = 0;
  private seenTypes = new Set<string>();
  private lastBrushSize: number | null = null;
  private lastPressureSize: number | null = null;
  private lastToolId = "-";
  private pressureRaf = 0;

  private entries: DebugEntry[] = [];
  private isPaused = false;
  private showMove = false;
  private showAll = false;
  private startTs = performance.now();
  private renderRaf = 0;

  private readonly unsubscribers: Array<() => void> = [];

  init(hub: PrymaHub): void {
    this.hub = hub;
    this.startTs = performance.now();

    this.panelEl = document.createElement("div");
    this.panelEl.className = "pryma-debug-panel";

    // Toolbar
    const toolbar = document.createElement("div");
    toolbar.className = "pryma-debug-toolbar";

    this.pauseBtn = document.createElement("button");
    this.pauseBtn.type = "button";
    this.pauseBtn.className = "pryma-btn-compact";
    this.pauseBtn.textContent = "Pause";
    this.pauseBtn.title = "Pause or resume event recording";
    this.pauseBtn.addEventListener("click", () => {
      this.isPaused = !this.isPaused;
      this.pauseBtn.textContent = this.isPaused ? "Resume" : "Pause";
      this.pauseBtn.classList.toggle("is-active", this.isPaused);
    });

    const clearBtn = document.createElement("button");
    clearBtn.type = "button";
    clearBtn.className = "pryma-btn-compact";
    clearBtn.textContent = "Clear";
    clearBtn.title = "Clear recorded log entries";
    clearBtn.addEventListener("click", () => {
      this.entries = [];
      this.scheduleRender();
    });

    this.copyBtn = document.createElement("button");
    this.copyBtn.type = "button";
    this.copyBtn.className = "pryma-btn-compact is-active";
    this.copyBtn.textContent = "Copy";
    this.copyBtn.title = "Copy visible debug log to clipboard";
    this.copyBtn.addEventListener("click", () => {
      void this.copyLog();
    });

    toolbar.append(this.pauseBtn, clearBtn, this.copyBtn);

    // Live raw PointerEvent pressure telemetry box
    this.pressureBoxEl = document.createElement("div");
    this.pressureBoxEl.className = "pryma-debug-pressure";
    const barTrack = document.createElement("div");
    barTrack.className = "pryma-debug-pressure-bar";
    this.pressureBarFillEl = document.createElement("div");
    this.pressureBarFillEl.className = "pryma-debug-pressure-fill";
    barTrack.appendChild(this.pressureBarFillEl);

    this.pressureTextEl = document.createElement("div");
    this.pressureTextEl.className = "pryma-debug-pressure-text";
    this.pressureNativeEl = document.createElement("div");
    this.pressureNativeEl.className = "pryma-debug-pressure-text";
    this.pressureToolEl = document.createElement("div");
    this.pressureToolEl.className = "pryma-debug-pressure-text";
    this.pressureBoxEl.append(
      barTrack,
      this.pressureTextEl,
      this.pressureNativeEl,
      this.pressureToolEl
    );
    this.updatePressureBox();

    // Filter row
    const filters = document.createElement("div");
    filters.className = "pryma-debug-filters";

    const moveLabel = document.createElement("label");
    moveLabel.className = "pryma-debug-check";
    this.moveToggle = document.createElement("input");
    this.moveToggle.type = "checkbox";
    this.moveToggle.checked = this.showMove;
    this.moveToggle.addEventListener("change", () => {
      this.showMove = this.moveToggle.checked;
      this.scheduleRender();
    });
    moveLabel.append(this.moveToggle, document.createTextNode("Move/Zoom"));

    const allLabel = document.createElement("label");
    allLabel.className = "pryma-debug-check";
    this.allToggle = document.createElement("input");
    this.allToggle.type = "checkbox";
    this.allToggle.checked = this.showAll;
    this.allToggle.addEventListener("change", () => {
      this.showAll = this.allToggle.checked;
      this.scheduleRender();
    });
    allLabel.append(this.allToggle, document.createTextNode("All events"));

    this.countEl = document.createElement("span");
    this.countEl.className = "pryma-debug-count";
    this.countEl.textContent = "0";

    filters.append(moveLabel, allLabel, this.countEl);

    // Log list
    this.listEl = document.createElement("div");
    this.listEl.className = "pryma-debug-list";

    this.panelEl.append(toolbar, this.pressureBoxEl, filters, this.listEl);

    this.hub.ui.registerRightPanel({
      id: "debug",
      title: "Debug",
      iconSvg: DEBUG_ICON_SVG,
      element: this.panelEl,
    });

    this.bindListeners();
    this.exposeGlobalHelper();
  }

  private bindListeners(): void {
    const unsubAny = this.hub.events.onAny((event, payload) => {
      if (event === "tool:brush-size") {
        const p = payload as { size?: number };
        this.lastBrushSize = typeof p.size === "number" ? p.size : null;
        this.schedulePressureRender();
      } else if (event === "tool:pressure-size") {
        const p = payload as { size?: number | null };
        this.lastPressureSize = typeof p.size === "number" ? p.size : null;
        this.schedulePressureRender();
      } else if (event === "tool:changed") {
        const p = payload as { toolId?: string };
        this.lastToolId = String(p.toolId ?? "-");
        this.schedulePressureRender();
      }

      if (this.isPaused) return;
      if (event === "viewport:cursor" && !this.showMove) return;
      const detail = this.formatEvent(event, payload);
      const kind: DebugEntry["kind"] = NOISY_MOVE_EVENTS.has(event)
        ? "move"
        : FOCUS_EVENTS.has(event)
          ? "focus"
          : "other";
      this.push(event, detail, kind);
    });

    const onRawPointer = (kind: "down" | "move" | "up") => (e: PointerEvent) => {
      this.lastRawEvent = kind;
      this.lastRawType = e.pointerType || "(empty)";
      this.seenTypes.add(this.lastRawType);
      this.lastRawPressure = Number.isFinite(e.pressure) ? e.pressure : -1;
      this.lastRawButtons = e.buttons;
      this.lastRawTilt = `${Math.round(e.tiltX ?? 0)},${Math.round(e.tiltY ?? 0)}`;
      this.lastRawCoalesced =
        typeof e.getCoalescedEvents === "function"
          ? e.getCoalescedEvents().length
          : 0;
      if (kind === "down") {
        this.strokeMinPressure = this.lastRawPressure;
        this.strokeMaxPressure = this.lastRawPressure;
      } else if (kind === "move" && e.buttons !== 0) {
        if (this.lastRawPressure < this.strokeMinPressure) {
          this.strokeMinPressure = this.lastRawPressure;
        }
        if (this.lastRawPressure > this.strokeMaxPressure) {
          this.strokeMaxPressure = this.lastRawPressure;
        }
      }
      this.schedulePressureRender();
    };

    const onRawDown = onRawPointer("down");
    const onRawMove = onRawPointer("move");
    const onRawUp = onRawPointer("up");
    window.addEventListener("pointerdown", onRawDown, true);
    window.addEventListener("pointermove", onRawMove, true);
    window.addEventListener("pointerup", onRawUp, true);

    const onKeyDown = (e: KeyboardEvent) => {
      if (this.isPaused) return;
      if (
        e.code === "KeyZ" ||
        e.code === "KeyP" ||
        e.code === "KeyU" ||
        e.code === "KeyV" ||
        e.code === "Escape" ||
        e.code === "Enter" ||
        e.code === "Backspace" ||
        e.code === "Delete"
      ) {
        const mods = [
          e.metaKey ? "Cmd" : "",
          e.ctrlKey ? "Ctrl" : "",
          e.altKey ? "Alt" : "",
          e.shiftKey ? "Shift" : "",
        ]
          .filter(Boolean)
          .join("+");
        this.push("key", `${mods ? `${mods}+` : ""}${e.code}${e.repeat ? " (repeat)" : ""}`, "focus");
      }
    };

    window.addEventListener("keydown", onKeyDown, true);
    this.unsubscribers.push(
      unsubAny,
      () => window.removeEventListener("pointerdown", onRawDown, true),
      () => window.removeEventListener("pointermove", onRawMove, true),
      () => window.removeEventListener("pointerup", onRawUp, true),
      () => window.removeEventListener("keydown", onKeyDown, true)
    );
  }

  private formatEvent(event: keyof CoreEventMap, raw: unknown): string {
    const p = (raw ?? {}) as Record<string, unknown>;

    if (event === "viewport:pointerdown" || event === "viewport:pointerup" || event === "viewport:pointermove") {
      const mods = [
        p.metaKey ? "Cmd" : "",
        p.ctrlKey ? "Ctrl" : "",
        p.altKey ? "Alt" : "",
        p.shiftKey ? "Shift" : "",
      ]
        .filter(Boolean)
        .join("+");
      const coal = Array.isArray(p.coalesced) ? p.coalesced.length : 0;
      const pType = typeof p.pointerType === "string" && p.pointerType ? p.pointerType : "(none)";
      const press =
        typeof p.pressure === "number" && Number.isFinite(p.pressure)
          ? p.pressure.toFixed(3)
          : "?";
      return `type=${pType} p=${press} btn=${String(p.button)} btns=${String(p.buttons)} coal=${coal} px=(${r2(p.x as number)},${r2(p.y as number)})${mods ? ` [${mods}]` : ""}`;
    }

    if (event === "tool:brush-size") {
      return `maxSize=${String(p.size)}`;
    }

    if (event === "tool:pressure-size") {
      return `effectiveSize=${String(p.size)}`;
    }

    if (event === "tool:changed") {
      return `${String(p.toolId)}${p.temporary ? " (temp)" : ""}`;
    }

    if (event === "layer:selected") {
      const id = (p.nodeId as string | null) ?? null;
      if (!id || !this.hub.doc.hasActiveDocument()) return `nodeId=null`;
      const node = this.hub.doc.findNode(id);
      if (!node) return `nodeId=${id.slice(0, 6)} (missing)`;
      const kind = isShapeLayer(node) ? `shape(${node.shape.items.length})` : node.kind;
      return `${node.name} [${kind}]`;
    }

    if (event === "shapes:changed") {
      const layerId = (p.layerId as string | null) ?? null;
      if (!layerId || !this.hub.doc.hasActiveDocument()) return `layerId=${String(layerId)}`;
      const node = this.hub.doc.findNode(layerId);
      if (!node || !isShapeLayer(node)) return `layer=${layerId.slice(0, 6)} (non-shape)`;
      const items = node.shape.items.map(summarizeShapeItem).join(" | ");
      return `${node.name} fill=${node.shape.fill.enabled ? 1 : 0} str=${node.shape.stroke.enabled ? node.shape.stroke.width : 0} items=[${items}]`;
    }

    if (event === "shapes:preview") {
      if (raw === null) return "null";
      const items = Array.isArray(p.items) ? (p.items as ShapeItem[]) : [];
      const draftPath = p.draftPath as ShapeItem | null;
      const draftPrim = p.draftPrimitive as ShapeItem | null;
      const parts = [
        `act=${p.activeItemId ? String(p.activeItemId) : "null"}`,
        `sel=${p.selectedAnchorIndex === null ? "null" : String(p.selectedAnchorIndex)}`,
        `hov=${p.hoveredAnchorIndex === null ? "null" : String(p.hoveredAnchorIndex)}`,
      ];
      if (draftPath) parts.push(`draft=${summarizeShapeItem(draftPath)}`);
      if (draftPrim) parts.push(`prim=${summarizeShapeItem(draftPrim)}`);
      if (items.length > 0) parts.push(`items=[${items.map(summarizeShapeItem).join(" | ")}]`);
      return parts.join(" ");
    }

    if (event === "history:changed") {
      const idx = p.index as number;
      const len = p.length as number;
      const entries = this.hub.history.getEntries();
      const label = idx >= 0 && entries[idx] ? entries[idx].label : "(none)";
      return `${idx}/${len} last="${label}"`;
    }

    if (event === "document:dirty") {
      const r = p.rect as { x: number; y: number; w: number; h: number } | undefined;
      return r ? `rect(${r.x},${r.y},${r.w}x${r.h})` : "full";
    }

    if (event === "viewport:zoom") {
      return `zoom=${r2(p.zoom as number)}`;
    }

    if (event === "viewport:transform") {
      return `pan=(${r2(p.panX as number)},${r2(p.panY as number)}) zoom=${r2(p.zoom as number)}`;
    }

    return "";
  }

  private push(event: string, detail: string, kind: DebugEntry["kind"]): void {
    const ts = performance.now() - this.startTs;
    const sec = (ts / 1000).toFixed(3).padStart(7, " ");
    this.entries.push({ ts, timeStr: `${sec}s`, event, detail, kind });
    if (this.entries.length > MAX_LOG_ENTRIES) {
      this.entries.splice(0, this.entries.length - MAX_LOG_ENTRIES);
    }
    this.scheduleRender();
  }

  private getVisibleEntries(): DebugEntry[] {
    return this.entries.filter((entry) => {
      if (entry.kind === "focus") return true;
      if (entry.kind === "move") return this.showMove;
      return this.showAll;
    });
  }

  private scheduleRender(): void {
    if (this.renderRaf !== 0) return;
    this.renderRaf = requestAnimationFrame(() => {
      this.renderRaf = 0;
      this.render();
    });
  }

  private render(): void {
    const visible = this.getVisibleEntries();
    this.countEl.textContent = String(visible.length);

    const frag = document.createDocumentFragment();
    for (let i = visible.length - 1; i >= 0; i--) {
      const e = visible[i];
      const row = document.createElement("div");
      row.className = `pryma-debug-row is-${e.kind}`;
      if (e.event.startsWith("shapes:")) row.classList.add("is-shape");
      else if (e.event === "history:changed") row.classList.add("is-history");
      else if (e.event === "key") row.classList.add("is-key");
      else if (e.event.startsWith("viewport:pointer")) row.classList.add("is-pointer");

      const head = document.createElement("div");
      head.className = "pryma-debug-row-head";
      const timeSpan = document.createElement("span");
      timeSpan.className = "pryma-debug-time";
      timeSpan.textContent = e.timeStr;
      const evSpan = document.createElement("span");
      evSpan.className = "pryma-debug-event";
      evSpan.textContent = e.event;
      head.append(timeSpan, evSpan);
      row.appendChild(head);

      if (e.detail) {
        const det = document.createElement("div");
        det.className = "pryma-debug-detail";
        det.textContent = e.detail;
        row.appendChild(det);
      }
      frag.appendChild(row);
    }

    this.listEl.innerHTML = "";
    this.listEl.appendChild(frag);
  }

  private schedulePressureRender(): void {
    if (this.pressureRaf !== 0) return;
    this.pressureRaf = requestAnimationFrame(() => {
      this.pressureRaf = 0;
      this.updatePressureBox();
    });
  }

  private readPressurePrefsSummary(): string {
    try {
      const raw = localStorage.getItem(STORAGE_PRESSURE_PREFS_KEY);
      if (!raw) return "P:0 E:0 A:0";
      const parsed = JSON.parse(raw) as {
        pencil?: boolean;
        eraser?: boolean;
        airbrush?: boolean;
      };
      return `P:${parsed.pencil ? 1 : 0} E:${parsed.eraser ? 1 : 0} A:${parsed.airbrush ? 1 : 0}`;
    } catch {
      return "err";
    }
  }

  private readNativeTabletInfo(): {
    pen: boolean;
    p: number;
    summary: string;
  } {
    const nt = (
      window as unknown as {
        __prymaTablet?: {
          pen?: boolean;
          p?: number;
          src?: string;
          sub?: number;
          ev?: number;
          seq?: number;
        };
      }
    ).__prymaTablet;
    if (!nt) {
      return { pen: false, p: 0, summary: "none" };
    }
    const pen = Boolean(nt.pen);
    const p = typeof nt.p === "number" && Number.isFinite(nt.p) ? nt.p : 0;
    return {
      pen,
      p,
      summary: `pen=${pen ? 1 : 0} p=${p.toFixed(3)} src=${nt.src ?? "?"} sub=${nt.sub ?? "?"} seq=${nt.seq ?? 0}`,
    };
  }

  private formatPressureSummary(): string {
    const pct = Math.max(0, Math.min(100, Math.round(this.lastRawPressure * 100)));
    const seen = this.seenTypes.size > 0 ? [...this.seenTypes].join(",") : "-";
    const native = this.readNativeTabletInfo();
    return [
      `RAW ev=${this.lastRawEvent} type=${this.lastRawType} seen=[${seen}] p=${this.lastRawPressure.toFixed(3)} (${pct}%) range=[${this.strokeMinPressure.toFixed(3)}..${this.strokeMaxPressure.toFixed(3)}] btns=${this.lastRawButtons} tilt=${this.lastRawTilt} coal=${this.lastRawCoalesced}`,
      `NATIVE ${native.summary}`,
      `TOOL id=${this.lastToolId} maxSize=${this.lastBrushSize ?? "?"} effSize=${this.lastPressureSize ?? "null"} prefs=[${this.readPressurePrefsSummary()}]`,
    ].join("\n");
  }

  private updatePressureBox(): void {
    const native = this.readNativeTabletInfo();
    const isPen = native.pen || this.lastRawType === "pen";
    const displayP = native.pen ? native.p : this.lastRawPressure;
    const clamped = Math.max(0, Math.min(1, displayP));
    this.pressureBarFillEl.style.width = `${(clamped * 100).toFixed(1)}%`;
    this.pressureBarFillEl.classList.toggle("is-pen", isPen);
    this.pressureTextEl.textContent =
      `raw=${this.lastRawEvent} ${this.lastRawType} p=${this.lastRawPressure.toFixed(3)} [${this.strokeMinPressure.toFixed(2)}..${this.strokeMaxPressure.toFixed(2)}]`;
    this.pressureNativeEl.textContent = `nat: ${native.summary}`;
    this.pressureToolEl.textContent =
      `tool=${this.lastToolId} max=${this.lastBrushSize ?? "?"} eff=${this.lastPressureSize ?? "null"} prefs=[${this.readPressurePrefsSummary()}]`;
  }

  private formatTextDump(): string {
    const header = `[Pressure Telemetry]\n${this.formatPressureSummary()}\n[Events]`;
    const body = this.getVisibleEntries()
      .map((e) => `${e.timeStr} | ${e.event}${e.detail ? ` | ${e.detail}` : ""}`)
      .join("\n");
    return `${header}\n${body}`;
  }

  private async copyLog(): Promise<void> {
    const text = this.formatTextDump();
    try {
      await navigator.clipboard.writeText(text);
      const prev = this.copyBtn.textContent;
      this.copyBtn.textContent = "Copied";
      window.setTimeout(() => {
        this.copyBtn.textContent = prev;
      }, 900);
    } catch {
      console.log("[Pryma Debug Log]\n" + text);
    }
  }

  private exposeGlobalHelper(): void {
    (window as unknown as Record<string, unknown>).__prymaDebug = {
      getLog: () => this.getVisibleEntries(),
      dump: () => this.formatTextDump(),
      clear: () => {
        this.entries = [];
        this.scheduleRender();
      },
    };
  }

  dispose(): void {
    if (this.renderRaf !== 0) {
      cancelAnimationFrame(this.renderRaf);
      this.renderRaf = 0;
    }
    if (this.pressureRaf !== 0) {
      cancelAnimationFrame(this.pressureRaf);
      this.pressureRaf = 0;
    }
    for (const unsub of this.unsubscribers) unsub();
    this.unsubscribers.length = 0;
    this.panelEl.remove();
  }
}
