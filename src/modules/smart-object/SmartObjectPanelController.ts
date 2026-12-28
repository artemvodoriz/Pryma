import {
  attachLabelScrub,
  cloneSmartObjectInstance,
  countSmartSourceInstances,
  createSegmentedToggle,
  createSelectDropdown,
  formatSmartByteSize,
  isSmartObjectLayer,
  resolveSmartObjectFrameBounds,
  SMART_SAMPLER_LABELS,
  VALID_SMART_SAMPLERS,
  type PrymaHub,
  type SmartObjectFpsMode,
  type SmartObjectInstance,
  type SmartObjectPlaybackMode,
  type SmartObjectSampler,
} from "../../core";

export interface SmartObjectPanelActions {
  editSource: (nodeId: string) => void;
  makeUnique: (nodeId: string) => void;
  selectAllSynced: (nodeId: string) => void;
  replaceSource: (nodeId: string) => void;
  relinkSource: (sourceId: string) => void;
  embedSource: (sourceId: string) => void;
  exportAndLink: (sourceId: string) => void;
  clearSourceHistory: (sourceId: string) => void;
  unpackToFolder: (nodeId: string) => void;
  rasterizeLayer: (nodeId: string) => void;
  updateInstance: (
    nodeId: string,
    patch: Partial<SmartObjectInstance>,
    label: string,
    fitClipToRange?: boolean
  ) => void;
  previewInstance: (nodeId: string, patch: Partial<SmartObjectInstance>) => void;
  resetTransform: (nodeId: string) => void;
}

/**
 * Right-dock flyout inspector for Smart Object instances (source info,
 * synergy status, playback/Play Range controls, and per-instance sampler/transform).
 */
export class SmartObjectPanelController {
  readonly element: HTMLElement;
  private activeNodeId: string | null = null;
  private pendingTransformSnapshot: SmartObjectInstance | null = null;

  constructor(
    private readonly hub: PrymaHub,
    private readonly actions: SmartObjectPanelActions
  ) {
    this.element = document.createElement("div");
    this.element.className = "pryma-smart-panel";
    this.render();
  }

  render(): void {
    this.element.innerHTML = "";

    const state = this.hub.doc.getState();
    const node = this.hub.doc.getActiveNode();

    if (!this.hub.doc.hasActiveDocument() || !isSmartObjectLayer(node)) {
      this.activeNodeId = null;
      const empty = document.createElement("div");
      empty.className = "pryma-smart-empty";
      empty.textContent =
        "Select a Smart Object layer or place a file via File → Place Embedded / Linked.";
      const btnRow = document.createElement("div");
      btnRow.className = "pryma-smart-actions";
      const embBtn = this.makeBtn("Place Embedded", () => {
        this.hub.events.emit("smart-object:place-request", { kind: "embedded" });
      });
      const lnkBtn = this.makeBtn("Place Linked", () => {
        this.hub.events.emit("smart-object:place-request", { kind: "linked" });
      });
      btnRow.append(embBtn, lnkBtn);
      this.element.append(empty, btnRow);
      return;
    }

    const layer = node;
    const inst = layer.smart;
    this.activeNodeId = layer.id;
    const source = this.hub.doc.getSmartSource(inst.sourceId);

    if (!source) {
      const missing = document.createElement("div");
      missing.className = "pryma-smart-empty";
      missing.textContent = "Smart Object source metadata is missing.";
      this.element.append(missing);
      return;
    }

    const sharedCount = countSmartSourceInstances(state.nodes, source.id);

    // --- Block 1: Source ---
    const sourceCard = this.makeCard("Source");
    sourceCard.append(
      this.makeInfoRow("Name", source.name),
      this.makeInfoRow(
        "Type",
        `${source.kind === "embedded" ? "Embedded" : "Linked"} · ${source.format.toUpperCase()}`
      ),
      this.makeInfoRow("Size", `${source.naturalWidth}×${source.naturalHeight} px`),
      this.makeInfoRow(
        "Frames",
        `${source.frameCount} (${source.fps} FPS)`
      )
    );

    if (source.kind === "embedded" && source.byteLength !== undefined) {
      sourceCard.append(
        this.makeInfoRow("Weight", formatSmartByteSize(source.byteLength))
      );
    } else if (source.kind === "linked") {
      const shownPath = source.relativePath || source.absolutePath || "Unknown";
      const pathRow = this.makeInfoRow("Path", shownPath);
      pathRow.title = source.absolutePath || shownPath;
      sourceCard.append(pathRow);
    }

    if (source.status !== "ok") {
      const warn = document.createElement("div");
      warn.className = "pryma-smart-warning";
      warn.textContent =
        source.status === "missing"
          ? "Source file missing. Relink or embed to edit."
          : source.status === "cycle"
            ? "Circular reference detected."
            : source.errorMessage || "Failed to load source.";
      sourceCard.append(warn);
    }

    if (sharedCount > 1) {
      const sharedRow = document.createElement("div");
      sharedRow.className = "pryma-modal-field";
      const lbl = document.createElement("span");
      lbl.textContent = "Synced";
      const valBtn = this.makeBtn(`${sharedCount} instances`, () => {
        this.actions.selectAllSynced(layer.id);
      });
      valBtn.title = "Select all Smart Objects sharing this source";
      sharedRow.append(lbl, valBtn);
      sourceCard.append(sharedRow);
    }

    const srcActions = document.createElement("div");
    srcActions.className = "pryma-smart-actions";
    const editBtn = this.makeBtn("Edit Source", () => {
      this.actions.editSource(layer.id);
    });
    editBtn.classList.add("is-active");
    srcActions.append(editBtn);

    if (sharedCount > 1) {
      srcActions.append(
        this.makeBtn("Make Unique", () => {
          this.actions.makeUnique(layer.id);
        })
      );
    }
    const importReplaceBtn = this.makeBtn("Replace Embedded...", () => {
      this.actions.replaceSource(layer.id);
    });
    importReplaceBtn.title =
      "Extract artwork from a file into this embedded Smart Object";
    srcActions.append(importReplaceBtn);
    if (source.kind === "linked") {
      srcActions.append(
        this.makeBtn("Relink...", () => {
          this.actions.relinkSource(source.id);
        }),
        this.makeBtn("Embed", () => {
          this.actions.embedSource(source.id);
        })
      );
    } else {
      srcActions.append(
        this.makeBtn("Link to File...", () => {
          this.actions.relinkSource(source.id);
        }),
        this.makeBtn("Export & Link...", () => {
          this.actions.exportAndLink(source.id);
        }),
        this.makeBtn("Clear History", () => {
          this.actions.clearSourceHistory(source.id);
        }),
        this.makeBtn("Unpack", () => {
          this.actions.unpackToFolder(layer.id);
        })
      );
    }
    srcActions.append(
      this.makeBtn("Rasterize", () => {
        this.actions.rasterizeLayer(layer.id);
      })
    );
    sourceCard.append(srcActions);
    this.element.append(sourceCard);

    // --- Block 2: Playback & Play Ranges ---
    const playCard = this.makeCard("Playback");
    const modeRow = document.createElement("div");
    modeRow.className = "pryma-modal-field";
    const modeLbl = document.createElement("span");
    modeLbl.textContent = "Mode";
    const modeToggle = createSegmentedToggle<SmartObjectPlaybackMode>({
      options: [
        { value: "animated", label: "Animated" },
        { value: "freeze", label: "Freeze" },
      ],
      value: inst.mode,
      onChange: (val) => {
        this.actions.updateInstance(
          layer.id,
          { mode: val },
          "Change Smart Object Playback Mode",
          val === "animated"
        );
      },
    });
    if (source.frameCount <= 1) {
      modeToggle.setDisabled(true);
    }
    modeRow.append(modeLbl, modeToggle.element);
    playCard.append(modeRow);

    if (source.format === "pryma" && source.playRanges.length > 0) {
      const rangeRow = document.createElement("div");
      rangeRow.className = "pryma-modal-field";
      const rLbl = document.createElement("span");
      rLbl.textContent = "Range";
      const rangeDropdown = createSelectDropdown<string>({
        items: [
          { value: "", label: `All Frames (1–${source.frameCount})` },
          ...source.playRanges.map((r) => ({
            value: r.id,
            label: `${r.name} (${r.startFrame + 1}–${r.endFrame + 1})`,
          })),
        ],
        value: inst.sourceRangeId ?? "",
        className: "pryma-modal-input pryma-smart-select",
        title: "Range",
        onChange: (nextVal) => {
          const nextRangeId = nextVal || null;
          this.actions.updateInstance(
            layer.id,
            { sourceRangeId: nextRangeId },
            "Change Smart Object Source Range",
            inst.mode === "animated"
          );
        },
      });
      rangeRow.append(rLbl, rangeDropdown.element);
      playCard.append(rangeRow);

      const bounds = resolveSmartObjectFrameBounds(
        source,
        inst,
        state.timeline.fps
      );
      if (bounds.missingRange) {
        const warn = document.createElement("div");
        warn.className = "pryma-smart-warning";
        warn.textContent = "Selected Play Range was removed; using All Frames.";
        playCard.append(warn);
      }
    }

    if (inst.mode === "freeze" || source.frameCount <= 1) {
      const frameInput = this.makeNumberInput(
        inst.freezeFrame + 1,
        1,
        Math.max(1, source.frameCount),
        1,
        (val, live) => {
          const idx = Math.max(0, Math.min(source.frameCount - 1, Math.round(val) - 1));
          if (live) {
            this.actions.previewInstance(layer.id, { freezeFrame: idx });
          } else {
            this.actions.updateInstance(
              layer.id,
              { freezeFrame: idx },
              "Set Smart Object Freeze Frame"
            );
          }
        }
      );
      playCard.append(this.makeScrubRow("Frame", frameInput));
    } else {
      const fpsRow = document.createElement("div");
      fpsRow.className = "pryma-modal-field";
      const fLbl = document.createElement("span");
      fLbl.textContent = "Timing";
      const fpsToggle = createSegmentedToggle<SmartObjectFpsMode>({
        options: [
          { value: "match-frames", label: "1:1" },
          { value: "sync-fps", label: "Sync FPS" },
        ],
        value: inst.fpsMode,
        onChange: (val) => {
          this.actions.updateInstance(
            layer.id,
            { fpsMode: val },
            "Change Smart Object FPS Mode",
            true
          );
        },
      });
      fpsRow.append(fLbl, fpsToggle.element);
      playCard.append(fpsRow);

      const track = state.timeline.tracks.find((t) => t.nodeId === layer.id);
      const cel = track?.cels[0];
      if (cel) {
        const bounds = resolveSmartObjectFrameBounds(
          source,
          inst,
          state.timeline.fps
        );
        const inF = Math.max(0, cel.sourceStartFrame ?? 0) + 1;
        const outF = Math.min(bounds.maxParentDuration, (cel.sourceStartFrame ?? 0) + cel.duration);
        playCard.append(
          this.makeInfoRow("Clip Trim", `${inF}–${outF} / ${bounds.maxParentDuration}f`)
        );
      }
    }

    this.element.append(playCard);

    // --- Block 3: Transform & Per-Instance Sampler ---
    const trCard = this.makeCard("Transform");

    const samplerRow = document.createElement("div");
    samplerRow.className = "pryma-modal-field";
    const sLbl = document.createElement("span");
    sLbl.textContent = "Sampler";
    const samplerDropdown = createSelectDropdown<SmartObjectSampler>({
      items: VALID_SMART_SAMPLERS.map((s) => ({
        value: s,
        label: SMART_SAMPLER_LABELS[s],
      })),
      value: inst.sampler,
      className: "pryma-modal-input pryma-smart-select",
      title: "Sampler",
      onChange: (next) => {
        this.actions.updateInstance(
          layer.id,
          { sampler: next },
          "Change Smart Object Sampler"
        );
      },
    });
    samplerRow.append(sLbl, samplerDropdown.element);
    trCard.append(samplerRow);

    const makeTransformRow = (
      label: string,
      value: number,
      min: number,
      max: number,
      step: number,
      key: keyof SmartObjectInstance
    ) => {
      const input = this.makeNumberInput(value, min, max, step, (v, live) => {
        if (live) {
          if (!this.pendingTransformSnapshot) {
            this.pendingTransformSnapshot = cloneSmartObjectInstance(inst);
          }
          this.actions.previewInstance(layer.id, { [key]: v });
        } else {
          this.pendingTransformSnapshot = null;
          this.actions.updateInstance(
            layer.id,
            { [key]: v },
            `Transform Smart Object (${label})`
          );
        }
      });
      return this.makeScrubRow(label, input);
    };

    const makeScaleRow = (label: string, key: "scaleX" | "scaleY") => {
      const input = this.makeNumberInput(
        Math.round(inst[key] * 100),
        1,
        1600,
        1,
        (pct, live) => {
          const factor = Math.max(0.01, Math.min(16, pct / 100));
          if (live) {
            if (!this.pendingTransformSnapshot) {
              this.pendingTransformSnapshot = cloneSmartObjectInstance(inst);
            }
            this.actions.previewInstance(layer.id, { [key]: factor });
          } else {
            this.pendingTransformSnapshot = null;
            this.actions.updateInstance(
              layer.id,
              { [key]: factor },
              `Scale Smart Object (${label})`
            );
          }
        }
      );
      return this.makeScrubRow(label, input);
    };

    trCard.append(
      makeTransformRow("X (px)", Math.round(inst.x), -9999, 9999, 1, "x"),
      makeTransformRow("Y (px)", Math.round(inst.y), -9999, 9999, 1, "y"),
      makeScaleRow("Scale X (%)", "scaleX"),
      makeScaleRow("Scale Y (%)", "scaleY"),
      makeTransformRow("Angle (°)", Number(inst.angleDeg.toFixed(1)), -360, 360, 1, "angleDeg"),
      makeTransformRow("Skew X (°)", Number(inst.skewXDeg.toFixed(1)), -75, 75, 1, "skewXDeg"),
      makeTransformRow("Skew Y (°)", Number(inst.skewYDeg.toFixed(1)), -75, 75, 1, "skewYDeg")
    );

    if (inst.warp) {
      trCard.append(
        this.makeInfoRow("Deform", `Warp (${inst.warp.cols}×${inst.warp.rows})`)
      );
    } else if (inst.quad) {
      trCard.append(this.makeInfoRow("Deform", "Distort"));
    }

    const flipRow = document.createElement("div");
    flipRow.className = "pryma-smart-actions";
    const flipH = this.makeBtn("Flip H", () => {
      this.actions.updateInstance(
        layer.id,
        { flipX: !inst.flipX },
        "Flip Smart Object Horizontally"
      );
    });
    if (inst.flipX) flipH.classList.add("is-active");
    const flipV = this.makeBtn("Flip V", () => {
      this.actions.updateInstance(
        layer.id,
        { flipY: !inst.flipY },
        "Flip Smart Object Vertically"
      );
    });
    if (inst.flipY) flipV.classList.add("is-active");
    const resetBtn = this.makeBtn("Reset", () => {
      this.actions.resetTransform(layer.id);
    });
    flipRow.append(flipH, flipV, resetBtn);
    trCard.append(flipRow);

    this.element.append(trCard);
  }

  getActiveNodeId(): string | null {
    return this.activeNodeId;
  }

  private makeCard(title: string): HTMLElement {
    const card = document.createElement("div");
    card.className = "pryma-modal-field is-stacked pryma-smart-card";
    const span = document.createElement("span");
    span.textContent = title;
    card.append(span);
    return card;
  }

  private makeInfoRow(label: string, value: string): HTMLElement {
    const row = document.createElement("div");
    row.className = "pryma-modal-field pryma-smart-info-row";
    const lbl = document.createElement("span");
    lbl.textContent = label;
    const val = document.createElement("span");
    val.className = "pryma-smart-info-val";
    val.textContent = value;
    row.append(lbl, val);
    return row;
  }

  private makeScrubRow(label: string, input: HTMLInputElement): HTMLElement {
    const row = document.createElement("div");
    row.className = "pryma-modal-field";
    const lbl = document.createElement("span");
    lbl.textContent = label;
    attachLabelScrub(lbl, input, { fallbackValue: Number(input.value) || 0 });
    row.append(lbl, input);
    return row;
  }

  private makeNumberInput(
    value: number,
    min: number,
    max: number,
    step: number,
    onChange: (value: number, live: boolean) => void
  ): HTMLInputElement {
    const input = document.createElement("input");
    input.type = "number";
    input.className = "pryma-modal-input pryma-smart-num-input";
    input.min = String(min);
    input.max = String(max);
    input.step = String(step);
    input.value = String(value);

    const clamp = (raw: number) =>
      Math.max(min, Math.min(max, Number.isFinite(raw) ? raw : value));

    input.addEventListener("input", () => {
      onChange(clamp(Number(input.value)), true);
    });
    input.addEventListener("change", () => {
      const v = clamp(Number(input.value));
      input.value = String(v);
      onChange(v, false);
    });
    return input;
  }

  private makeBtn(label: string, onClick: () => void): HTMLButtonElement {
    const btn = document.createElement("button");
    btn.type = "button";
    btn.className = "pryma-btn-compact";
    btn.textContent = label;
    btn.addEventListener("click", onClick);
    return btn;
  }
}
