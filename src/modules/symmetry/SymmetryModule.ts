import { listen } from "@tauri-apps/api/event";
import {
  attachLabelScrub,
  createSegmentedToggle,
  createToggleSwitch,
  getIconSvg,
  getUiColors,
  isInputFocused,
  resolveUiColor,
  setIcon,
  SYMMETRY_PRESETS,
  type PrymaHub,
  type PrymaModule,
  type SegmentedToggleHandle,
  type SymmetryClipMode,
  type SymmetryPreset,
  type SymmetrySource,
  type SymmetryState,
  type ToggleSwitchHandle,
  type ViewportPointerPayload,
  type ViewportTransform,
} from "../../core";

const DEFAULT_SYMMETRY_COLOR = "#38bdf8";

/**
 * Symmetry Tool module (`mod-symmetry`):
 * Manages multiple integer-aligned symmetry sources in the right dock panel
 * with independent visibility/lock from rulers & guides.
 */
export class SymmetryModule implements PrymaModule {
  readonly id = "mod-symmetry";

  private hub!: PrymaHub;
  private panelEl!: HTMLElement;
  private masterToggle!: ToggleSwitchHandle;
  private editBtn!: HTMLButtonElement;
  private addBtn!: HTMLButtonElement;
  private listEl!: HTMLElement;
  private controlsEl!: HTMLElement;
  private xInput!: HTMLInputElement;
  private yInput!: HTMLInputElement;
  private snapCanvasBtn!: HTMLButtonElement;
  private snapSelectionBtn!: HTMLButtonElement;
  private presetButtons = new Map<SymmetryPreset, HTMLButtonElement>();
  private clipToggle!: SegmentedToggleHandle<SymmetryClipMode>;

  private editMode = false;
  private draggingSourceId: string | null = null;
  private localHistory: SymmetryState[] = [];
  private localHistoryIndex = -1;
  private lastUndoRedoAt = 0;
  private viewportTransform: ViewportTransform = {
    panX: 0,
    panY: 0,
    zoom: 1,
    viewWidth: 0,
    viewHeight: 0,
  };
  private readonly unsubscribers: Array<() => void> = [];

  init(hub: PrymaHub): void {
    this.hub = hub;
    this.mountPanel();
    this.bindEvents();
    this.render();
  }

  dispose(): void {
    this.setEditMode(false);
    for (const unsub of this.unsubscribers) {
      unsub();
    }
    this.unsubscribers.length = 0;
    this.panelEl.remove();
  }

  private mountPanel(): void {
    this.panelEl = document.createElement("div");
    this.panelEl.className = "pryma-symmetry-panel";

    const header = document.createElement("div");
    header.className = "pryma-panel-header pryma-symmetry-header";
    const title = document.createElement("span");
    title.textContent = "Symmetry";
    this.masterToggle = createToggleSwitch({
      label: "",
      checked: false,
      title: "Enable or disable active symmetry source",
      onChange: (checked) => this.setEnabled(checked),
    });
    header.append(title, this.masterToggle.row);

    const toolbar = document.createElement("div");
    toolbar.className = "pryma-symmetry-toolbar";

    this.addBtn = document.createElement("button");
    this.addBtn.type = "button";
    this.addBtn.className = "pryma-btn-compact";
    this.addBtn.textContent = "+ Add Source";
    this.addBtn.title = "Add a new symmetry source at canvas center";
    this.addBtn.addEventListener("click", () => this.addSource());

    this.editBtn = document.createElement("button");
    this.editBtn.type = "button";
    this.editBtn.className = "pryma-btn-compact";
    this.editBtn.textContent = "Move Axis (S)";
    this.editBtn.title = "Show and drag symmetry handles on canvas (S)";
    this.editBtn.addEventListener("click", () => this.toggleEditMode());

    toolbar.append(this.addBtn, this.editBtn);

    this.listEl = document.createElement("div");
    this.listEl.className = "pryma-symmetry-list";

    this.controlsEl = document.createElement("div");
    this.controlsEl.className = "pryma-symmetry-controls";

    // Center X/Y row (strictly integer grid intersections)
    const coordsRow = document.createElement("div");
    coordsRow.className = "pryma-symmetry-coords";

    const xGroup = document.createElement("label");
    xGroup.className = "pryma-option-group";
    const xLabel = document.createElement("span");
    xLabel.textContent = "X:";
    this.xInput = document.createElement("input");
    this.xInput.type = "number";
    this.xInput.step = "1";
    this.xInput.className = "pryma-option-input pryma-symmetry-num";
    this.xInput.title = "Integer grid intersection X coordinate";
    this.xInput.addEventListener("change", () => this.applyCoordsFromInputs());
    attachLabelScrub(xLabel, this.xInput, { dispatchChangeLive: true });
    xGroup.append(xLabel, this.xInput);

    const yGroup = document.createElement("label");
    yGroup.className = "pryma-option-group";
    const yLabel = document.createElement("span");
    yLabel.textContent = "Y:";
    this.yInput = document.createElement("input");
    this.yInput.type = "number";
    this.yInput.step = "1";
    this.yInput.className = "pryma-option-input pryma-symmetry-num";
    this.yInput.title = "Integer grid intersection Y coordinate";
    this.yInput.addEventListener("change", () => this.applyCoordsFromInputs());
    attachLabelScrub(yLabel, this.yInput, { dispatchChangeLive: true });
    yGroup.append(yLabel, this.yInput);

    coordsRow.append(xGroup, yGroup);

    // Quick snap buttons
    const snapRow = document.createElement("div");
    snapRow.className = "pryma-symmetry-snap-row";
    this.snapCanvasBtn = document.createElement("button");
    this.snapCanvasBtn.type = "button";
    this.snapCanvasBtn.className = "pryma-btn-compact";
    this.snapCanvasBtn.textContent = "Center Canvas";
    this.snapCanvasBtn.title = "Snap active symmetry center to canvas center";
    this.snapCanvasBtn.addEventListener("click", () => this.snapToCanvasCenter());

    this.snapSelectionBtn = document.createElement("button");
    this.snapSelectionBtn.type = "button";
    this.snapSelectionBtn.className = "pryma-btn-compact";
    this.snapSelectionBtn.textContent = "Center Sel.";
    this.snapSelectionBtn.title = "Snap active symmetry center to selection center";
    this.snapSelectionBtn.addEventListener("click", () => this.snapToSelectionCenter());
    snapRow.append(this.snapCanvasBtn, this.snapSelectionBtn);

    // Grouped preset buttons: Mirror (4+3 layout) and Rotate (3-column row)
    const mirrorLabel = document.createElement("div");
    mirrorLabel.className = "pryma-symmetry-section-label";
    mirrorLabel.textContent = "Mirror";

    const mirrorRow1 = document.createElement("div");
    mirrorRow1.className = "pryma-symmetry-preset-grid is-cols-4";
    const mirrorRow2 = document.createElement("div");
    mirrorRow2.className = "pryma-symmetry-preset-grid is-cols-3";

    const rotateLabel = document.createElement("div");
    rotateLabel.className = "pryma-symmetry-section-label";
    rotateLabel.textContent = "Rotate";

    const rotateRow = document.createElement("div");
    rotateRow.className = "pryma-symmetry-preset-grid is-cols-3";

    const mirrorPrimaryIds = new Set<SymmetryPreset>([
      "vertical",
      "horizontal",
      "diag-bs",
      "diag-fs",
    ]);

    for (const def of SYMMETRY_PRESETS) {
      const btn = document.createElement("button");
      btn.type = "button";
      btn.className = "pryma-btn-compact pryma-symmetry-preset-btn";
      btn.textContent = def.shortLabel;
      btn.title = `${def.label} (${def.multiplier}x)`;
      btn.addEventListener("click", () => this.updateActiveSource({ preset: def.id }));
      this.presetButtons.set(def.id, btn);
      if (def.group === "rotate") {
        rotateRow.appendChild(btn);
      } else if (mirrorPrimaryIds.has(def.id)) {
        mirrorRow1.appendChild(btn);
      } else {
        mirrorRow2.appendChild(btn);
      }
    }

    // Segment behavior toggle
    const modeLabel = document.createElement("div");
    modeLabel.className = "pryma-symmetry-section-label";
    modeLabel.textContent = "Segment Boundary";

    this.clipToggle = createSegmentedToggle<SymmetryClipMode>({
      options: [
        {
          value: "cross",
          label: "Cross-Segment",
          title: "Strokes and fills may cross symmetry axes freely",
        },
        {
          value: "clipped",
          label: "Segment-Clipped",
          title: "Actions are clipped strictly inside the starting segment",
        },
      ],
      value: "cross",
      onChange: (mode) => this.updateActiveSource({ clipMode: mode }),
    });

    this.controlsEl.append(
      coordsRow,
      snapRow,
      mirrorLabel,
      mirrorRow1,
      mirrorRow2,
      rotateLabel,
      rotateRow,
      modeLabel,
      this.clipToggle.element
    );

    this.panelEl.append(header, toolbar, this.listEl, this.controlsEl);

    this.hub.ui.registerRightPanel({
      id: "symmetry",
      title: "Symmetry",
      iconId: "symmetryPanel",
      iconSvg: getIconSvg("symmetryPanel"),
      element: this.panelEl,
    });
  }

  private bindEvents(): void {
    const onKeyDown = (e: KeyboardEvent) => {
      if (!this.hub.doc.hasActiveDocument()) return;

      if (this.editMode) {
        if ((e.ctrlKey || e.metaKey) && !e.altKey && e.code === "KeyZ") {
          e.preventDefault();
          e.stopImmediatePropagation();
          this.lastUndoRedoAt = performance.now();
          if (e.shiftKey) {
            this.redoLocal();
          } else {
            this.undoLocal();
          }
          return;
        }
        if (e.key === "Escape") {
          e.preventDefault();
          e.stopPropagation();
          this.setEditMode(false);
          return;
        }
      }

      if (isInputFocused(e.target)) return;

      if (this.hub.hotkeys.matches(e, "tool.symmetry")) {
        e.preventDefault();
        const state = this.hub.doc.getSymmetryState();
        if (state.sources.length === 0) {
          this.addSource();
          this.setEditMode(true);
        } else {
          this.toggleEditMode();
        }
      }
    };

    window.addEventListener("keydown", onKeyDown, true);

    if (typeof window !== "undefined" && "__TAURI_INTERNALS__" in window) {
      let unlisten: (() => void) | null = null;
      void listen<string>("menu-action", (event) => {
        if (!this.editMode) return;
        if (performance.now() - this.lastUndoRedoAt < 80) return;
        if (event.payload === "edit-undo") {
          this.lastUndoRedoAt = performance.now();
          this.undoLocal();
        } else if (event.payload === "edit-redo") {
          this.lastUndoRedoAt = performance.now();
          this.redoLocal();
        }
      }).then((fn) => {
        unlisten = fn;
      });
      this.unsubscribers.push(() => {
        if (unlisten) unlisten();
      });
    }

    this.unsubscribers.push(
      () => window.removeEventListener("keydown", onKeyDown, true),
      this.hub.events.on("symmetry:changed", () => this.render()),
      this.hub.events.on("document:created", () => {
        this.draggingSourceId = null;
        if (this.editMode) this.setEditMode(false);
        this.render();
      }),
      this.hub.events.on("tabs:changed", () => {
        this.draggingSourceId = null;
        if (this.editMode) this.setEditMode(false);
        this.render();
      }),
      this.hub.events.on("selection:changed", () => this.syncSnapButtons()),
      this.hub.events.on("settings:color-scheme-changed", () => this.render()),
      this.hub.events.on("viewport:transform", (t) => {
        this.viewportTransform = t;
      }),
      this.hub.events.on("viewport:pointerdown", (e) => this.onPointerDown(e)),
      this.hub.events.on("viewport:pointermove", (e) => this.onPointerMove(e)),
      this.hub.events.on("viewport:pointerup", () => this.onPointerUp())
    );
  }

  private toggleEditMode(): void {
    this.setEditMode(!this.editMode);
  }

  private setEditMode(active: boolean): void {
    if (this.editMode === active) return;
    this.editMode = active;
    this.hub.symmetryEditActive = active;
    if (active) {
      // Lock global Undo/Redo so moving symmetry nodes stays strictly in local history
      this.hub.isGlobalHistoryLocked = true;
      this.localHistory = this.hub.doc.hasActiveDocument()
        ? [this.cloneSymmetryState(this.hub.doc.getSymmetryState())]
        : [];
      this.localHistoryIndex = this.localHistory.length - 1;
    } else {
      this.draggingSourceId = null;
      this.hub.isGlobalHistoryLocked = false;
      this.localHistory = [];
      this.localHistoryIndex = -1;
    }
    this.editBtn?.classList.toggle("is-active", active);
    this.hub.events.emit("symmetry:edit-mode", { active });
  }

  private cloneSymmetryState(state: SymmetryState): SymmetryState {
    return {
      enabled: state.enabled,
      activeSourceId: state.activeSourceId,
      sources: state.sources.map((s) => ({ ...s })),
    };
  }

  private symmetryStatesEqual(a: SymmetryState, b: SymmetryState): boolean {
    if (
      a.enabled !== b.enabled ||
      a.activeSourceId !== b.activeSourceId ||
      a.sources.length !== b.sources.length
    ) {
      return false;
    }
    for (let i = 0; i < a.sources.length; i++) {
      const sa = a.sources[i];
      const sb = b.sources[i];
      if (
        sa.id !== sb.id ||
        sa.name !== sb.name ||
        sa.cx !== sb.cx ||
        sa.cy !== sb.cy ||
        sa.preset !== sb.preset ||
        sa.clipMode !== sb.clipMode ||
        sa.color !== sb.color ||
        sa.locked !== sb.locked
      ) {
        return false;
      }
    }
    return true;
  }

  private pushLocalSnapshot(): void {
    if (!this.editMode || !this.hub.doc.hasActiveDocument()) return;
    const snap = this.cloneSymmetryState(this.hub.doc.getSymmetryState());
    const current = this.localHistory[this.localHistoryIndex];
    if (current && this.symmetryStatesEqual(current, snap)) return;
    this.localHistory.length = this.localHistoryIndex + 1;
    this.localHistory.push(snap);
    this.localHistoryIndex = this.localHistory.length - 1;
  }

  private undoLocal(): void {
    if (!this.editMode || this.localHistoryIndex <= 0) return;
    this.localHistoryIndex -= 1;
    const snap = this.cloneSymmetryState(this.localHistory[this.localHistoryIndex]);
    this.hub.doc.setSymmetryState(snap);
  }

  private redoLocal(): void {
    if (!this.editMode || this.localHistoryIndex >= this.localHistory.length - 1) {
      return;
    }
    this.localHistoryIndex += 1;
    const snap = this.cloneSymmetryState(this.localHistory[this.localHistoryIndex]);
    this.hub.doc.setSymmetryState(snap);
  }

  private setEnabled(enabled: boolean): void {
    if (!this.hub.doc.hasActiveDocument()) return;
    const sym = this.hub.doc.getSymmetryState();
    if (enabled && sym.sources.length === 0) {
      this.addSource();
      return;
    }
    this.hub.doc.setSymmetryState({
      ...sym,
      enabled,
      activeSourceId: sym.activeSourceId ?? sym.sources[0]?.id ?? null,
    });
  }

  private addSource(): void {
    if (!this.hub.doc.hasActiveDocument()) return;
    const doc = this.hub.doc.getState();
    const sym = doc.symmetry;
    const cx = Math.round(doc.width / 2);
    const cy = Math.round(doc.height / 2);
    const palette = getUiColors();
    const color =
      palette[sym.sources.length % palette.length] ?? DEFAULT_SYMMETRY_COLOR;
    const newSource: SymmetrySource = {
      id: crypto.randomUUID(),
      name: `Symmetry ${sym.sources.length + 1}`,
      cx,
      cy,
      preset: "vertical",
      clipMode: "cross",
      color,
      locked: false,
    };
    const next: SymmetryState = {
      enabled: true,
      activeSourceId: newSource.id,
      sources: [...sym.sources, newSource],
    };
    this.hub.doc.setSymmetryState(next);
  }

  private selectSource(sourceId: string): void {
    const sym = this.hub.doc.getSymmetryState();
    if (sym.activeSourceId === sourceId && sym.enabled) return;
    this.hub.doc.setSymmetryState({
      ...sym,
      enabled: true,
      activeSourceId: sourceId,
    });
  }

  private removeSource(sourceId: string): void {
    const sym = this.hub.doc.getSymmetryState();
    const remaining = sym.sources.filter((s) => s.id !== sourceId);
    const activeSourceId =
      sym.activeSourceId === sourceId
        ? remaining[0]?.id ?? null
        : sym.activeSourceId;
    this.hub.doc.setSymmetryState({
      enabled: sym.enabled && activeSourceId !== null,
      activeSourceId,
      sources: remaining,
    });
    if (remaining.length === 0) {
      this.setEditMode(false);
    }
  }

  private cycleSourceColor(sourceId: string): void {
    const sym = this.hub.doc.getSymmetryState();
    const palette = getUiColors();
    if (palette.length === 0) return;
    const nextSources = sym.sources.map((s) => {
      if (s.id !== sourceId) return s;
      const curIdx = palette.findIndex(
        (c) => resolveUiColor(c) === resolveUiColor(s.color)
      );
      const nextColor = palette[(curIdx + 1) % palette.length];
      return { ...s, color: nextColor };
    });
    this.hub.doc.setSymmetryState({ ...sym, sources: nextSources });
  }

  private toggleSourceLock(sourceId: string): void {
    const sym = this.hub.doc.getSymmetryState();
    const nextSources = sym.sources.map((s) =>
      s.id === sourceId ? { ...s, locked: !s.locked } : s
    );
    this.hub.doc.setSymmetryState({ ...sym, sources: nextSources });
  }

  private renameSource(sourceId: string, nextName: string): void {
    const trimmed = nextName.trim();
    if (!trimmed) return;
    const sym = this.hub.doc.getSymmetryState();
    const nextSources = sym.sources.map((s) =>
      s.id === sourceId ? { ...s, name: trimmed } : s
    );
    this.hub.doc.setSymmetryState({ ...sym, sources: nextSources });
  }

  private updateActiveSource(patch: Partial<SymmetrySource>): void {
    const sym = this.hub.doc.getSymmetryState();
    if (!sym.activeSourceId) return;
    const nextSources = sym.sources.map((s) =>
      s.id === sym.activeSourceId
        ? {
            ...s,
            ...patch,
            cx: patch.cx !== undefined ? Math.round(patch.cx) : s.cx,
            cy: patch.cy !== undefined ? Math.round(patch.cy) : s.cy,
          }
        : s
    );
    this.hub.doc.setSymmetryState({ ...sym, sources: nextSources });
    this.pushLocalSnapshot();
  }

  private applyCoordsFromInputs(): void {
    const sym = this.hub.doc.getSymmetryState();
    const active = sym.sources.find((s) => s.id === sym.activeSourceId);
    if (!active || active.locked) return;
    const cx = Math.round(Number(this.xInput.value));
    const cy = Math.round(Number(this.yInput.value));
    if (!Number.isFinite(cx) || !Number.isFinite(cy)) return;
    this.updateActiveSource({ cx, cy });
  }

  private snapToCanvasCenter(): void {
    if (!this.hub.doc.hasActiveDocument()) return;
    const doc = this.hub.doc.getState();
    const active = doc.symmetry.sources.find(
      (s) => s.id === doc.symmetry.activeSourceId
    );
    if (!active || active.locked) return;
    this.updateActiveSource({
      cx: Math.round(doc.width / 2),
      cy: Math.round(doc.height / 2),
    });
  }

  private snapToSelectionCenter(): void {
    if (!this.hub.doc.hasActiveDocument()) return;
    const doc = this.hub.doc.getState();
    if (!doc.hasSelection || !doc.selectionBounds) return;
    const active = doc.symmetry.sources.find(
      (s) => s.id === doc.symmetry.activeSourceId
    );
    if (!active || active.locked) return;
    const b = doc.selectionBounds;
    this.updateActiveSource({
      cx: Math.round(b.x + b.w / 2),
      cy: Math.round(b.y + b.h / 2),
    });
  }

  private onPointerDown(e: ViewportPointerPayload): void {
    if (!this.editMode || e.button !== 0 || !this.hub.doc.hasActiveDocument()) {
      return;
    }
    const sym = this.hub.doc.getSymmetryState();
    const hit = this.findSourceAtClient(e.clientX, e.clientY, sym.sources);
    if (!hit) return;

    this.selectSource(hit.id);
    if (!hit.locked) {
      this.draggingSourceId = hit.id;
    }
  }

  private onPointerMove(e: ViewportPointerPayload): void {
    if (!this.editMode || !this.draggingSourceId || !this.hub.doc.hasActiveDocument()) {
      return;
    }
    const doc = this.hub.doc.getState();
    const sym = doc.symmetry;
    const source = sym.sources.find((s) => s.id === this.draggingSourceId);
    if (!source || source.locked) {
      this.draggingSourceId = null;
      return;
    }

    const { panX, panY, zoom } = this.viewportTransform;
    const rect = this.hub.ui.viewport.querySelector("canvas")?.getBoundingClientRect();
    const localX = rect ? e.clientX - rect.left : e.clientX;
    const localY = rect ? e.clientY - rect.top : e.clientY;
    let cx = Math.round((localX - panX) / Math.max(1e-4, zoom));
    let cy = Math.round((localY - panY) / Math.max(1e-4, zoom));

    if (e.shiftKey) {
      const snapTol = Math.max(2, Math.round(10 / Math.max(1, zoom)));
      const targets: Array<{ x: number; y: number }> = [
        { x: Math.round(doc.width / 2), y: Math.round(doc.height / 2) },
      ];
      if (doc.hasSelection && doc.selectionBounds) {
        targets.push({
          x: Math.round(doc.selectionBounds.x + doc.selectionBounds.w / 2),
          y: Math.round(doc.selectionBounds.y + doc.selectionBounds.h / 2),
        });
      }
      for (const t of targets) {
        if (Math.abs(cx - t.x) <= snapTol) cx = t.x;
        if (Math.abs(cy - t.y) <= snapTol) cy = t.y;
      }
    }

    if (cx === source.cx && cy === source.cy) return;
    const nextSources = sym.sources.map((s) =>
      s.id === source.id ? { ...s, cx, cy } : s
    );
    this.hub.doc.setSymmetryState({ ...sym, sources: nextSources });
  }

  private onPointerUp(): void {
    if (this.draggingSourceId) {
      this.draggingSourceId = null;
      this.pushLocalSnapshot();
    }
  }

  private findSourceAtClient(
    clientX: number,
    clientY: number,
    sources: SymmetrySource[]
  ): SymmetrySource | null {
    const canvas = this.hub.ui.viewport.querySelector("canvas");
    if (!canvas) return null;
    const rect = canvas.getBoundingClientRect();
    const { panX, panY, zoom } = this.viewportTransform;
    const hitRadius = 14;
    let best: SymmetrySource | null = null;
    let bestDist = hitRadius;

    for (const s of sources) {
      const sx = rect.left + Math.round(panX) + s.cx * zoom;
      const sy = rect.top + Math.round(panY) + s.cy * zoom;
      const d = Math.hypot(clientX - sx, clientY - sy);
      if (d <= bestDist) {
        bestDist = d;
        best = s;
      }
    }
    return best;
  }

  private syncSnapButtons(): void {
    const hasDoc = this.hub.doc.hasActiveDocument();
    const hasSel = hasDoc && this.hub.doc.getState().hasSelection;
    const active = hasDoc
      ? this.hub.doc.getSymmetryState().sources.find(
          (s) => s.id === this.hub.doc.getSymmetryState().activeSourceId
        )
      : null;
    const disabled = !active || active.locked;
    this.snapCanvasBtn.disabled = disabled;
    this.snapSelectionBtn.disabled = disabled || !hasSel;
  }

  private render(): void {
    const hasDoc = this.hub.doc.hasActiveDocument();
    const sym: SymmetryState = hasDoc
      ? this.hub.doc.getSymmetryState()
      : { enabled: false, activeSourceId: null, sources: [] };

    this.masterToggle.setChecked(sym.enabled);
    this.addBtn.disabled = !hasDoc;
    this.editBtn.disabled = !hasDoc || sym.sources.length === 0;
    this.editBtn.classList.toggle("is-active", this.editMode);

    this.listEl.innerHTML = "";
    if (sym.sources.length === 0) {
      const empty = document.createElement("div");
      empty.className = "pryma-symmetry-empty";
      empty.textContent = "No symmetry sources yet. Press + Add Source or S.";
      this.listEl.appendChild(empty);
    } else {
      for (const s of sym.sources) {
        const row = document.createElement("div");
        row.className = "pryma-symmetry-row";
        if (s.id === sym.activeSourceId) row.classList.add("is-active");
        row.addEventListener("click", () => this.selectSource(s.id));

        const dot = document.createElement("button");
        dot.type = "button";
        dot.className = "pryma-symmetry-color-dot";
        dot.style.backgroundColor = resolveUiColor(s.color);
        dot.title = "Cycle axis color";
        dot.addEventListener("click", (e) => {
          e.stopPropagation();
          this.cycleSourceColor(s.id);
        });

        const nameEl = document.createElement("span");
        nameEl.className = "pryma-symmetry-row-name";
        nameEl.textContent = s.name;
        nameEl.title = "Double-click to rename";
        nameEl.addEventListener("dblclick", (e) => {
          e.stopPropagation();
          const input = document.createElement("input");
          input.type = "text";
          input.className = "pryma-symmetry-rename-input";
          input.value = s.name;
          const finish = (commit: boolean) => {
            if (commit) this.renameSource(s.id, input.value);
            else this.render();
          };
          input.addEventListener("keydown", (ke) => {
            if (ke.key === "Enter") finish(true);
            else if (ke.key === "Escape") finish(false);
          });
          input.addEventListener("blur", () => finish(true));
          nameEl.replaceWith(input);
          input.focus();
          input.select();
        });

        const presetDef = SYMMETRY_PRESETS.find((p) => p.id === s.preset);
        const badge = document.createElement("span");
        badge.className = "pryma-symmetry-preset-badge";
        badge.textContent = presetDef?.shortLabel ?? s.preset;

        const lockBtn = document.createElement("button");
        lockBtn.type = "button";
        lockBtn.className = "pryma-symmetry-icon-btn";
        lockBtn.classList.toggle("is-active", s.locked);
        if (s.locked) {
          setIcon(lockBtn, "lock", { size: 12 });
        } else {
          lockBtn.textContent = "○";
        }
        lockBtn.title = s.locked ? "Unlock source" : "Lock source";
        lockBtn.addEventListener("click", (e) => {
          e.stopPropagation();
          this.toggleSourceLock(s.id);
        });

        const delBtn = document.createElement("button");
        delBtn.type = "button";
        delBtn.className = "pryma-symmetry-icon-btn";
        delBtn.textContent = "×";
        delBtn.title = "Delete symmetry source";
        delBtn.addEventListener("click", (e) => {
          e.stopPropagation();
          this.removeSource(s.id);
        });

        row.append(dot, nameEl, badge, lockBtn, delBtn);
        this.listEl.appendChild(row);
      }
    }

    const active = sym.sources.find((s) => s.id === sym.activeSourceId) ?? null;
    this.controlsEl.style.display = active ? "flex" : "none";
    if (active) {
      this.xInput.value = String(active.cx);
      this.yInput.value = String(active.cy);
      this.xInput.disabled = active.locked;
      this.yInput.disabled = active.locked;

      for (const [preset, btn] of this.presetButtons) {
        btn.classList.toggle("is-active", preset === active.preset);
      }
      this.clipToggle.setValue(active.clipMode);
    }
    this.syncSnapButtons();
  }
}
