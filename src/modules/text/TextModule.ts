import {
  DEFAULT_FONT_ID,
  DEFAULT_FONT_SIZE,
  DEFAULT_LETTER_SPACING,
  DEFAULT_LINE_GAP,
  LETTER_SPACING_STEPS,
  LINE_GAP_STEPS,
  buildTextCanvasFont,
  cloneTextLayerData,
  createDefaultTextLayerData,
  createSelectDropdown,
  deriveTextLayerName,
  getFontSizeSteps,
  getIntegerPixelScale,
  isTextLayer,
  measureTextLayerLayout,
  packRgba,
  rasterizeTextLayerData,
  setIcon,
  snapFontSizeToSteps,
  unpackRgba,
  type Command,
  type DocumentNode,
  type FontMeta,
  type FolderNode,
  type LayerNode,
  type PackedColor,
  type PrymaHub,
  type PrymaModule,
  type SelectDropdownHandle,
  type TextAlign,
  type TextLayerData,
  type ToolId,
  type ViewportPointerPayload,
  type ViewportTransform,
} from "../../core";

interface ActiveTextSession {
  layerId: string;
  isNew: boolean;
  beforeText: TextLayerData | undefined;
  beforePixels: Uint32Array;
  beforeName: string;
  draft: TextLayerData;
}

interface BoxDragState {
  startX: number;
  startY: number;
  curX: number;
  curY: number;
}

interface BoxResizeState {
  startClientX: number;
  startClientY: number;
  origW: number;
  origH: number;
}

function packedToHex(color: PackedColor): string {
  const [r, g, b] = unpackRgba(color);
  const toHex = (v: number) => v.toString(16).padStart(2, "0");
  return `#${toHex(r)}${toHex(g)}${toHex(b)}`;
}

/**
 * Decoupled Text module (`T`):
 * - Uses Pryma's bundled open-license pixel fonts + user-imported fonts (and optional OS system fonts).
 * - Shows discrete proportional font sizes starting from each font's native base size (`1×, 2×, 3×...`)
 *   with integer nearest-neighbor upscaling so pixel glyphs never warp or misalign.
 * - Immediately reveals the Text options bar whenever a text layer is selected (no double-click required).
 * - Click creates Point text (single-line, wraps only on Enter).
 * - Drag creates Box text (auto word-wrap inside resizable box bounds).
 * - Supports paragraph alignments: left, center, right, justify.
 */
export class TextModule implements PrymaModule {
  readonly id = "mod-text";

  private hub!: PrymaHub;
  private activeTool: ToolId = "pencil";
  private transform: ViewportTransform = {
    panX: 0,
    panY: 0,
    zoom: 1,
    viewWidth: 0,
    viewHeight: 0,
  };

  // Persistent defaults for new text layers
  private defaultFontId = DEFAULT_FONT_ID;
  private defaultFontSize = DEFAULT_FONT_SIZE;
  private defaultLetterSpacing = DEFAULT_LETTER_SPACING;
  private defaultLineGap = DEFAULT_LINE_GAP;
  private defaultAlign: TextAlign = "left";
  private defaultColor: PackedColor = packRgba(255, 255, 255, 255);

  // Active drag / edit state
  private boxDrag: BoxDragState | null = null;
  private boxResize: BoxResizeState | null = null;
  private session: ActiveTextSession | null = null;

  // UI elements
  private optionsEl!: HTMLElement;
  private fontDropdown!: SelectDropdownHandle<string>;
  private sizeDropdown!: SelectDropdownHandle<string>;
  private trackingDropdown!: SelectDropdownHandle<string>;
  private leadingDropdown!: SelectDropdownHandle<string>;
  private alignButtons = new Map<TextAlign, HTMLButtonElement>();
  private colorSwatchBtn!: HTMLButtonElement;
  private editTextBtn!: HTMLButtonElement;
  private commitBtn!: HTMLButtonElement;
  private cancelBtn!: HTMLButtonElement;

  private overlayEl!: HTMLElement;
  private draftBoxEl!: HTMLElement;
  private editFrameEl!: HTMLElement;
  private textareaEl!: HTMLTextAreaElement;
  private resizeHandleEl!: HTMLElement;

  private readonly unsubscribers: Array<() => void> = [];
  private readonly cleanupFns: Array<() => void> = [];

  init(hub: PrymaHub): void {
    this.hub = hub;
    if (hub.doc.hasActiveDocument()) {
      this.defaultColor = hub.doc.getState().primaryColor >>> 0;
    }

    this.mountOptionsUI();
    this.mountViewportOverlay();
    this.registerLayerIntegrations();
    this.bindEvents();
  }

  dispose(): void {
    this.cancelSession();
    for (const unsub of this.unsubscribers) unsub();
    this.unsubscribers.length = 0;
    for (const fn of this.cleanupFns) fn();
    this.cleanupFns.length = 0;
    this.optionsEl.remove();
    this.overlayEl.remove();
  }

  private getSelectedTextLayer(): (LayerNode & { text: TextLayerData }) | null {
    if (!this.hub.doc.hasActiveDocument()) return null;
    const active = this.hub.doc.getActiveLayer();
    return active && isTextLayer(active) ? active : null;
  }

  private shouldShowOptions(): boolean {
    if (!this.hub.doc.hasActiveDocument()) return false;
    if (this.session) return true;
    if (this.activeTool === "text") return true;
    return this.getSelectedTextLayer() !== null;
  }

  private syncOptionsVisibility(): void {
    const show = this.shouldShowOptions();
    this.optionsEl.style.display = show ? "flex" : "none";
    this.optionsEl.classList.toggle("is-inline-layer", this.activeTool !== "text" && !this.session);

    const selectedText = this.getSelectedTextLayer();
    const showEditTrigger =
      !this.session &&
      selectedText !== null &&
      !this.hub.doc.isNodeLocked(selectedText);
    this.editTextBtn.style.display = showEditTrigger ? "inline-flex" : "none";
    this.commitBtn.style.display = this.session ? "inline-flex" : "none";
    this.cancelBtn.style.display = this.session ? "inline-flex" : "none";

    if (show) {
      this.refreshFontDropdown();
      this.syncControlsFromActiveOrDefaults();
    }
  }

  private mountOptionsUI(): void {
    this.optionsEl = document.createElement("div");
    this.optionsEl.className = "pryma-text-options";
    this.optionsEl.style.display = "none";
    this.optionsEl.addEventListener("pointerdown", (e) => e.stopPropagation());
    this.optionsEl.addEventListener("contextmenu", (e) => {
      e.preventDefault();
      e.stopPropagation();
    });

    // Font selector (built-in pixel fonts, user-imported fonts, optional system fonts)
    const fontGroup = document.createElement("div");
    fontGroup.className = "pryma-option-group";
    this.fontDropdown = createSelectDropdown<string>({
      items: this.buildFontDropdownItems(),
      value: this.defaultFontId,
      className: "pryma-option-select pryma-text-font-select",
      title: "Font (built-in pixel fonts, custom fonts, optional system fonts)",
      onChange: (fontId) => this.handleFontChange(fontId),
    });
    fontGroup.appendChild(this.fontDropdown.element);

    // Discrete proportional font size selector (integer multiples for pixel fonts)
    const sizeGroup = document.createElement("div");
    sizeGroup.className = "pryma-option-group";
    this.sizeDropdown = createSelectDropdown<string>({
      items: this.buildSizeDropdownItems(this.defaultFontId),
      value: String(this.defaultFontSize),
      className: "pryma-option-select pryma-text-size-select",
      title: "Proportional font size (integer multiples of native pixel size)",
      onChange: (raw) => {
        const nextSize = Number(raw);
        if (!Number.isFinite(nextSize)) return;
        this.applyStyleChange({ fontSize: nextSize });
      },
    });
    sizeGroup.appendChild(this.sizeDropdown.element);

    // Letter spacing (tracking) in native 1× logical pixels
    const trackingGroup = document.createElement("div");
    trackingGroup.className = "pryma-option-group";
    const trackingLabel = document.createElement("span");
    trackingLabel.className = "pryma-option-label";
    trackingLabel.textContent = "↔";
    trackingLabel.title = "Letter spacing (native px)";
    this.trackingDropdown = createSelectDropdown<string>({
      items: LETTER_SPACING_STEPS.map((v) => ({
        value: String(v),
        label: `${v > 0 ? "+" : ""}${v}px`,
        title: `Letter spacing: ${v} native px`,
      })),
      value: String(this.defaultLetterSpacing),
      className: "pryma-option-select pryma-text-spacing-select",
      title: "Letter spacing (native px)",
      onChange: (raw) => {
        const next = Number(raw);
        if (!Number.isFinite(next)) return;
        this.applyStyleChange({ letterSpacing: next });
      },
    });
    trackingGroup.append(trackingLabel, this.trackingDropdown.element);

    // Extra line gap (leading) in native 1× logical pixels
    const leadingGroup = document.createElement("div");
    leadingGroup.className = "pryma-option-group";
    const leadingLabel = document.createElement("span");
    leadingLabel.className = "pryma-option-label";
    leadingLabel.textContent = "↕";
    leadingLabel.title = "Line gap (native px)";
    this.leadingDropdown = createSelectDropdown<string>({
      items: LINE_GAP_STEPS.map((v) => ({
        value: String(v),
        label: `+${v}px`,
        title: `Extra line gap: +${v} native px`,
      })),
      value: String(this.defaultLineGap),
      className: "pryma-option-select pryma-text-spacing-select",
      title: "Line gap (native px)",
      onChange: (raw) => {
        const next = Number(raw);
        if (!Number.isFinite(next)) return;
        this.applyStyleChange({ lineGap: next });
      },
    });
    leadingGroup.append(leadingLabel, this.leadingDropdown.element);

    // Paragraph alignment buttons
    const alignGroup = document.createElement("div");
    alignGroup.className = "pryma-option-group pryma-text-align-group";
    const aligns: Array<{
      id: TextAlign;
      icon: "alignLeft" | "alignCenter" | "alignRight" | "alignJustify";
      title: string;
    }> = [
      { id: "left", icon: "alignLeft", title: "Align Left" },
      { id: "center", icon: "alignCenter", title: "Align Center" },
      { id: "right", icon: "alignRight", title: "Align Right" },
      { id: "justify", icon: "alignJustify", title: "Justify (box text)" },
    ];
    for (const def of aligns) {
      const btn = document.createElement("button");
      btn.type = "button";
      btn.className = "pryma-btn-compact pryma-text-align-btn";
      btn.title = def.title;
      setIcon(btn, def.icon, { size: 14, strokeWidth: 1.8 });
      btn.addEventListener("click", () => this.applyStyleChange({ align: def.id }));
      this.alignButtons.set(def.id, btn);
      alignGroup.appendChild(btn);
    }

    // Color swatch button
    this.colorSwatchBtn = document.createElement("button");
    this.colorSwatchBtn.type = "button";
    this.colorSwatchBtn.className = "pryma-text-color-swatch";
    this.colorSwatchBtn.title = "Text Color";
    this.colorSwatchBtn.addEventListener("click", () => this.openTextColorPicker());

    // Quick Edit button when a text layer is selected outside active typing session
    this.editTextBtn = document.createElement("button");
    this.editTextBtn.type = "button";
    this.editTextBtn.className = "pryma-btn-compact pryma-text-action-btn";
    this.editTextBtn.title = "Edit Text Content";
    setIcon(this.editTextBtn, "edit", { size: 13, strokeWidth: 1.8 });
    this.editTextBtn.style.display = "none";
    this.editTextBtn.addEventListener("click", () => {
      const layer = this.getSelectedTextLayer();
      if (!layer || this.hub.doc.isNodeLocked(layer)) return;
      this.startEditingLayer(layer);
    });

    // Apply / Cancel buttons (shown during active edit session)
    this.commitBtn = document.createElement("button");
    this.commitBtn.type = "button";
    this.commitBtn.className = "pryma-btn-compact is-active pryma-text-action-btn";
    this.commitBtn.title = "Apply Text (Cmd/Ctrl+Enter)";
    this.commitBtn.textContent = "✓";
    this.commitBtn.style.display = "none";
    this.commitBtn.addEventListener("click", () => this.commitSession());

    this.cancelBtn = document.createElement("button");
    this.cancelBtn.type = "button";
    this.cancelBtn.className = "pryma-btn-compact pryma-text-action-btn";
    this.cancelBtn.title = "Cancel (Esc)";
    this.cancelBtn.textContent = "✕";
    this.cancelBtn.style.display = "none";
    this.cancelBtn.addEventListener("click", () => this.cancelSession());

    this.optionsEl.append(
      fontGroup,
      sizeGroup,
      trackingGroup,
      leadingGroup,
      alignGroup,
      this.colorSwatchBtn,
      this.editTextBtn,
      this.commitBtn,
      this.cancelBtn
    );
    this.hub.ui.toolOptions.appendChild(this.optionsEl);

    this.syncAlignButtons();
    this.syncColorSwatch();
  }

  private mountViewportOverlay(): void {
    this.overlayEl = document.createElement("div");
    this.overlayEl.className = "pryma-text-overlay";
    this.overlayEl.style.display = "none";

    this.draftBoxEl = document.createElement("div");
    this.draftBoxEl.className = "pryma-text-draft-box";
    this.draftBoxEl.style.display = "none";

    this.editFrameEl = document.createElement("div");
    this.editFrameEl.className = "pryma-text-edit-frame";
    this.editFrameEl.style.display = "none";

    this.textareaEl = document.createElement("textarea");
    this.textareaEl.className = "pryma-text-textarea";
    this.textareaEl.spellcheck = false;
    this.textareaEl.autocomplete = "off";
    this.textareaEl.setAttribute("autocapitalize", "off");
    this.textareaEl.setAttribute("autocorrect", "off");
    this.textareaEl.addEventListener("pointerdown", (e) => e.stopPropagation());
    this.textareaEl.addEventListener("wheel", (e) => e.stopPropagation());
    this.textareaEl.addEventListener("input", () => {
      if (!this.session) return;
      this.session.draft.content = this.textareaEl.value;
      this.applyDraftToLayer();
      this.syncOverlayGeometry();
    });
    this.textareaEl.addEventListener("keydown", (e) => {
      if (!this.session) return;
      e.stopPropagation();
      if (e.key === "Escape") {
        e.preventDefault();
        this.cancelSession();
        return;
      }
      if ((e.metaKey || e.ctrlKey) && e.key === "Enter") {
        e.preventDefault();
        this.commitSession();
      }
    });

    this.resizeHandleEl = document.createElement("div");
    this.resizeHandleEl.className = "pryma-text-resize-handle";
    this.resizeHandleEl.title = "Drag to resize text box";
    this.resizeHandleEl.addEventListener("pointerdown", (e) => {
      if (!this.session || this.session.draft.mode !== "box") return;
      e.preventDefault();
      e.stopPropagation();
      this.boxResize = {
        startClientX: e.clientX,
        startClientY: e.clientY,
        origW: this.session.draft.boxWidth,
        origH: this.session.draft.boxHeight,
      };
      this.resizeHandleEl.setPointerCapture(e.pointerId);
    });
    this.resizeHandleEl.addEventListener("pointermove", (e) => {
      if (!this.boxResize || !this.session) return;
      const zoom = Math.max(0.01, this.transform.zoom);
      const dx = (e.clientX - this.boxResize.startClientX) / zoom;
      const dy = (e.clientY - this.boxResize.startClientY) / zoom;
      this.session.draft.boxWidth = Math.max(12, Math.round(this.boxResize.origW + dx));
      this.session.draft.boxHeight = Math.max(
        this.session.draft.fontSize,
        Math.round(this.boxResize.origH + dy)
      );
      this.applyDraftToLayer();
      this.syncOverlayGeometry();
    });
    const endResize = () => {
      this.boxResize = null;
    };
    this.resizeHandleEl.addEventListener("pointerup", endResize);
    this.resizeHandleEl.addEventListener("pointercancel", endResize);

    this.editFrameEl.append(this.textareaEl, this.resizeHandleEl);
    this.overlayEl.append(this.draftBoxEl, this.editFrameEl);
    this.hub.ui.viewport.appendChild(this.overlayEl);
  }

  private registerLayerIntegrations(): void {
    this.cleanupFns.push(
      this.hub.registerLayerBadgeContributor((node) => {
        if (!isTextLayer(node)) return null;
        const badge = document.createElement("span");
        badge.className = "pryma-layer-role-badge is-text";
        badge.textContent = "T";
        badge.title = "Text Layer";
        return badge;
      }),
      this.hub.registerLayerContextMenuContributor((node) => {
        if (!isTextLayer(node)) return null;
        return {
          id: "text-actions",
          label: "Text",
          items: [
            {
              label: "Edit Text",
              disabled: this.hub.doc.isNodeLocked(node),
              onClick: () => this.startEditingLayer(node),
            },
            {
              label: "Rasterize Text Layer",
              disabled: this.hub.doc.isNodeLocked(node),
              onClick: () => this.rasterizeTextLayer(node),
            },
          ],
        };
      })
    );
  }

  private bindEvents(): void {
    this.unsubscribers.push(
      this.hub.events.on("tool:changed", ({ toolId }) => {
        if (this.session && toolId !== "text") {
          this.commitSession();
        }
        this.activeTool = toolId;
        this.syncOptionsVisibility();
        this.syncOverlayVisibility();
      }),
      this.hub.events.on("viewport:transform", (t) => {
        this.transform = t;
        this.syncOverlayGeometry();
      }),
      this.hub.events.on("viewport:pointerdown", (e) => {
        if (this.activeTool !== "text") return;
        if (e.button !== 0 || !this.hub.doc.hasActiveDocument()) return;
        this.handleCanvasPointerDown(e);
      }),
      this.hub.events.on("viewport:pointermove", (e) => {
        if (!this.boxDrag) return;
        this.boxDrag.curX = Math.round(e.x);
        this.boxDrag.curY = Math.round(e.y);
        this.syncOverlayGeometry();
      }),
      this.hub.events.on("viewport:pointerup", (e) => {
        if (!this.boxDrag) return;
        this.boxDrag.curX = Math.round(e.x);
        this.boxDrag.curY = Math.round(e.y);
        const drag = this.boxDrag;
        this.boxDrag = null;
        this.draftBoxEl.style.display = "none";
        this.finishBoxDrag(drag);
      }),
      this.hub.events.on("fonts:changed", () => {
        this.refreshFontDropdown();
        this.refreshSizeDropdown();
        if (this.session) {
          this.applyDraftToLayer();
          this.syncOverlayGeometry();
        }
        if (this.hub.doc.hasActiveDocument()) {
          this.rerasterizeDocumentTextLayers();
        }
      }),
      this.hub.events.on("color:changed", ({ primary }) => {
        if (!this.session && !this.getSelectedTextLayer()) {
          this.defaultColor = primary >>> 0;
          this.syncColorSwatch();
        }
      }),
      this.hub.events.on("layer:selected", () => {
        if (this.session) {
          const active = this.hub.doc.getActiveLayer();
          if (!active || active.id !== this.session.layerId) {
            this.commitSession();
          }
        }
        this.syncOptionsVisibility();
      }),
      this.hub.events.on("layers:selection-changed", () => {
        this.syncOptionsVisibility();
      }),
      this.hub.events.on("layer:updated", () => {
        if (!this.session) {
          this.syncOptionsVisibility();
        }
      }),
      this.hub.events.on("tabs:will-change", () => {
        if (this.session) {
          this.commitSession();
        }
      }),
      this.hub.events.on("document:created", () => {
        this.boxDrag = null;
        this.session = null;
        this.syncOverlayVisibility();
        if (this.hub.doc.hasActiveDocument()) {
          this.defaultColor = this.hub.doc.getState().primaryColor >>> 0;
          this.ensureDocumentFontsLoaded();
        }
        this.syncOptionsVisibility();
      })
    );
  }

  private getMetaForFont(fontId: string): FontMeta | undefined {
    return this.hub.fonts.getFontMeta(fontId);
  }

  private buildFontDropdownItems() {
    const items: Array<{ value: string; label: string; group: string; title?: string }> = [];
    for (const f of this.hub.fonts.getBuiltinFonts()) {
      items.push({
        value: f.id,
        label: `${f.name} (${f.nativeSize}px)`,
        group: "Pixel Fonts (Built-in)",
        title: `${f.scripts} • ${f.license}`,
      });
    }
    for (const f of this.hub.fonts.getUserFonts()) {
      items.push({
        value: f.id,
        label: f.name,
        group: "Custom Fonts",
        title: f.fileName ? `Imported: ${f.fileName}` : "User-imported font",
      });
    }
    for (const f of this.hub.fonts.getSystemFonts()) {
      items.push({
        value: f.id,
        label: f.name,
        group: "System Fonts",
        title: "OS system font (not pixel-optimized)",
      });
    }
    return items;
  }

  private buildSizeDropdownItems(fontId: string) {
    const meta = this.getMetaForFont(fontId);
    const isSystem = meta?.source === "system";
    const nativeSize = meta?.nativeSize ?? 12;
    return getFontSizeSteps(nativeSize, isSystem).map((step) => ({
      value: String(step.size),
      label: step.label,
      title: isSystem
        ? `${step.size}px`
        : `${step.size}px = ${step.scale}× native ${nativeSize}px grid`,
    }));
  }

  private refreshFontDropdown(): void {
    const selected = this.session ? this.session.draft : this.getSelectedTextLayer()?.text;
    const current = selected ? selected.fontId : this.defaultFontId;
    this.fontDropdown.setItems(this.buildFontDropdownItems());
    if (this.hub.fonts.hasFont(current)) {
      this.fontDropdown.setValue(current);
    } else if (current.startsWith("system:")) {
      // Keep displaying the active layer's OS font even if system list is collapsed.
      this.fontDropdown.setValue(current);
    } else {
      this.defaultFontId = DEFAULT_FONT_ID;
      this.fontDropdown.setValue(DEFAULT_FONT_ID);
    }
  }

  private refreshSizeDropdown(): void {
    const selected = this.session ? this.session.draft : this.getSelectedTextLayer()?.text;
    const fontId = selected ? selected.fontId : this.defaultFontId;
    const rawSize = selected ? selected.fontSize : this.defaultFontSize;
    const meta = this.getMetaForFont(fontId);
    const isSystem = meta?.source === "system";
    const nativeSize = meta?.nativeSize ?? 12;
    const snapped = snapFontSizeToSteps(rawSize, nativeSize, isSystem);
    this.sizeDropdown.setItems(this.buildSizeDropdownItems(fontId));
    this.sizeDropdown.setValue(String(snapped));
  }

  private computeNextFontSize(
    prevFontId: string,
    prevSize: number,
    nextFontId: string
  ): number {
    const prevMeta = this.getMetaForFont(prevFontId);
    const nextMeta = this.getMetaForFont(nextFontId);
    const prevIsSys = prevMeta?.source === "system";
    const nextIsSys = nextMeta?.source === "system";
    const nextNative = nextMeta?.nativeSize ?? 12;

    if (!prevIsSys && !nextIsSys) {
      // Preserve integer pixel scale multiplier (e.g. 2× stays 2×) across pixel fonts.
      const scale = getIntegerPixelScale(prevSize, prevMeta?.nativeSize ?? 12);
      return snapFontSizeToSteps(nextNative * scale, nextNative, false);
    }
    return snapFontSizeToSteps(prevSize, nextNative, nextIsSys);
  }

  private handleFontChange(fontId: string): void {
    const activeData = this.session
      ? this.session.draft
      : this.getSelectedTextLayer()?.text;
    const prevFontId = activeData ? activeData.fontId : this.defaultFontId;
    const prevSize = activeData ? activeData.fontSize : this.defaultFontSize;
    const nextSize = this.computeNextFontSize(prevFontId, prevSize, fontId);

    this.defaultFontId = fontId;
    this.defaultFontSize = nextSize;
    this.applyStyleChange({ fontId, fontSize: nextSize });

    void this.hub.fonts.ensureFontLoaded(fontId).then((loaded) => {
      if (!loaded) return;
      if (this.session && this.session.draft.fontId === fontId) {
        this.applyDraftToLayer();
        this.syncOverlayGeometry();
      } else {
        const layer = this.getSelectedTextLayer();
        if (layer && layer.text.fontId === fontId) {
          this.hub.doc.rerasterizeTextLayer(layer.id);
        }
      }
    });
  }

  private applyStyleChange(
    patch: Partial<
      Pick<
        TextLayerData,
        "fontId" | "fontSize" | "align" | "color" | "letterSpacing" | "lineGap"
      >
    >
  ): void {
    if (patch.fontId !== undefined) this.defaultFontId = patch.fontId;
    if (patch.fontSize !== undefined) this.defaultFontSize = patch.fontSize;
    if (patch.letterSpacing !== undefined) {
      this.defaultLetterSpacing = patch.letterSpacing;
    }
    if (patch.lineGap !== undefined) this.defaultLineGap = patch.lineGap;
    if (patch.align !== undefined) this.defaultAlign = patch.align;
    if (patch.color !== undefined) this.defaultColor = patch.color >>> 0;

    if (this.session) {
      Object.assign(this.session.draft, patch);
      this.refreshSizeDropdown();
      this.syncSpacingDropdowns();
      this.syncAlignButtons();
      this.syncColorSwatch();
      this.applyDraftToLayer();
      this.syncOverlayGeometry();
      return;
    }

    const layer = this.getSelectedTextLayer();
    if (!layer || this.hub.doc.isNodeLocked(layer)) {
      this.refreshSizeDropdown();
      this.syncSpacingDropdowns();
      this.syncAlignButtons();
      this.syncColorSwatch();
      return;
    }

    const beforeText = cloneTextLayerData(layer.text)!;
    const beforePixels = new Uint32Array(layer.pixels);
    const afterText: TextLayerData = {
      ...beforeText,
      ...patch,
    };
    const changed =
      beforeText.fontId !== afterText.fontId ||
      beforeText.fontSize !== afterText.fontSize ||
      (beforeText.letterSpacing ?? DEFAULT_LETTER_SPACING) !==
        (afterText.letterSpacing ?? DEFAULT_LETTER_SPACING) ||
      (beforeText.lineGap ?? DEFAULT_LINE_GAP) !==
        (afterText.lineGap ?? DEFAULT_LINE_GAP) ||
      beforeText.align !== afterText.align ||
      beforeText.color !== afterText.color;
    if (!changed) return;

    const state = this.hub.doc.getState();
    const afterPixels = rasterizeTextLayerData(afterText, state.width, state.height);
    const cmd: Command = {
      id: crypto.randomUUID(),
      label: "Style Text Layer",
      execute: () => {
        layer.text = cloneTextLayerData(afterText)!;
        layer.pixels = new Uint32Array(afterPixels);
        this.hub.events.emit("text:changed", { layerId: layer.id });
        this.hub.events.emit("layer:updated", { nodeId: layer.id });
        this.hub.doc.markDirty();
      },
      undo: () => {
        layer.text = cloneTextLayerData(beforeText)!;
        layer.pixels = new Uint32Array(beforePixels);
        this.hub.events.emit("text:changed", { layerId: layer.id });
        this.hub.events.emit("layer:updated", { nodeId: layer.id });
        this.hub.doc.markDirty();
      },
    };
    this.hub.history.execute(cmd);
    this.refreshSizeDropdown();
    this.syncSpacingDropdowns();
    this.syncAlignButtons();
    this.syncColorSwatch();
  }

  private openTextColorPicker(): void {
    const selectedLayer = !this.session ? this.getSelectedTextLayer() : null;
    const locked = selectedLayer ? this.hub.doc.isNodeLocked(selectedLayer) : false;
    const beforeText = selectedLayer ? cloneTextLayerData(selectedLayer.text) : undefined;
    const beforePixels = selectedLayer ? new Uint32Array(selectedLayer.pixels) : undefined;
    const initialColor = this.session
      ? this.session.draft.color
      : selectedLayer
        ? selectedLayer.text.color
        : this.defaultColor;

    const previewColor = (c: PackedColor) => {
      const next = c >>> 0;
      this.defaultColor = next;
      if (this.session) {
        this.session.draft.color = next;
        this.applyDraftToLayer();
      } else if (selectedLayer && !locked && beforeText) {
        const state = this.hub.doc.getState();
        selectedLayer.text = { ...beforeText, color: next };
        selectedLayer.pixels = rasterizeTextLayerData(
          selectedLayer.text,
          state.width,
          state.height
        );
        this.hub.events.emit("text:changed", { layerId: selectedLayer.id });
      }
      this.syncColorSwatch();
    };

    this.hub.events.emit("color:pick-custom", {
      title: "Text Color",
      initialColor,
      onPreview: previewColor,
      onCommit: (c) => {
        const next = c >>> 0;
        this.defaultColor = next;
        this.hub.events.emit("color:used", { color: next });
        if (this.session) {
          this.session.draft.color = next;
          this.applyDraftToLayer();
          this.syncColorSwatch();
          return;
        }
        if (selectedLayer && !locked && beforeText && beforePixels) {
          if (beforeText.color === next) return;
          const state = this.hub.doc.getState();
          const afterText: TextLayerData = { ...beforeText, color: next };
          const afterPixels = rasterizeTextLayerData(afterText, state.width, state.height);
          const cmd: Command = {
            id: crypto.randomUUID(),
            label: "Change Text Color",
            execute: () => {
              selectedLayer.text = cloneTextLayerData(afterText)!;
              selectedLayer.pixels = new Uint32Array(afterPixels);
              this.hub.events.emit("text:changed", { layerId: selectedLayer.id });
              this.hub.events.emit("layer:updated", { nodeId: selectedLayer.id });
              this.hub.doc.markDirty();
            },
            undo: () => {
              selectedLayer.text = cloneTextLayerData(beforeText)!;
              selectedLayer.pixels = new Uint32Array(beforePixels);
              this.hub.events.emit("text:changed", { layerId: selectedLayer.id });
              this.hub.events.emit("layer:updated", { nodeId: selectedLayer.id });
              this.hub.doc.markDirty();
            },
          };
          this.hub.history.execute(cmd);
        }
        this.syncColorSwatch();
      },
      onCancel: () => {
        this.defaultColor = initialColor >>> 0;
        if (this.session) {
          this.session.draft.color = initialColor >>> 0;
          this.applyDraftToLayer();
        } else if (selectedLayer && !locked && beforeText && beforePixels) {
          selectedLayer.text = cloneTextLayerData(beforeText)!;
          selectedLayer.pixels = new Uint32Array(beforePixels);
          this.hub.events.emit("text:changed", { layerId: selectedLayer.id });
        }
        this.syncColorSwatch();
      },
    });
  }

  private syncAlignButtons(): void {
    const activeData = this.session
      ? this.session.draft
      : this.getSelectedTextLayer()?.text;
    const activeAlign = activeData ? activeData.align : this.defaultAlign;
    for (const [id, btn] of this.alignButtons) {
      btn.classList.toggle("is-active", id === activeAlign);
    }
  }

  private syncColorSwatch(): void {
    const activeData = this.session
      ? this.session.draft
      : this.getSelectedTextLayer()?.text;
    const c = activeData ? activeData.color : this.defaultColor;
    this.colorSwatchBtn.style.backgroundColor = packedToHex(c);
  }

  private syncSpacingDropdowns(): void {
    const activeData = this.session
      ? this.session.draft
      : this.getSelectedTextLayer()?.text;
    const tracking = activeData
      ? activeData.letterSpacing ?? DEFAULT_LETTER_SPACING
      : this.defaultLetterSpacing;
    const leading = activeData
      ? activeData.lineGap ?? DEFAULT_LINE_GAP
      : this.defaultLineGap;
    this.trackingDropdown.setValue(String(tracking));
    this.leadingDropdown.setValue(String(leading));
  }

  private syncControlsFromActiveOrDefaults(): void {
    const selected = this.session ? this.session.draft : this.getSelectedTextLayer()?.text;
    if (selected) {
      this.fontDropdown.setValue(selected.fontId);
      this.defaultFontId = selected.fontId;
      this.defaultFontSize = selected.fontSize;
      this.defaultLetterSpacing = selected.letterSpacing ?? DEFAULT_LETTER_SPACING;
      this.defaultLineGap = selected.lineGap ?? DEFAULT_LINE_GAP;
      this.defaultAlign = selected.align;
      this.defaultColor = selected.color >>> 0;
    } else {
      this.fontDropdown.setValue(this.defaultFontId);
    }
    this.refreshSizeDropdown();
    this.syncSpacingDropdowns();
    this.syncAlignButtons();
    this.syncColorSwatch();
  }

  private handleCanvasPointerDown(e: ViewportPointerPayload): void {
    if (this.session) {
      this.commitSession();
    }

    const px = Math.round(e.x);
    const py = Math.round(e.y);
    this.boxDrag = { startX: px, startY: py, curX: px, curY: py };
    this.overlayEl.style.display = "block";
    this.draftBoxEl.style.display = "none";
  }

  private finishBoxDrag(drag: BoxDragState): void {
    const x0 = Math.min(drag.startX, drag.curX);
    const y0 = Math.min(drag.startY, drag.curY);
    const w = Math.abs(drag.curX - drag.startX);
    const h = Math.abs(drag.curY - drag.startY);

    if (w >= 10 && h >= 10) {
      this.startNewTextLayer({
        mode: "box",
        x: x0,
        y: y0,
        boxWidth: w,
        boxHeight: h,
      });
      return;
    }

    // Simple click: edit existing text layer under cursor if present.
    const hit = this.findTopTextLayerAt(drag.startX, drag.startY);
    if (hit && !this.hub.doc.isNodeLocked(hit)) {
      this.startEditingLayer(hit);
      return;
    }

    this.startNewTextLayer({
      mode: "point",
      x: drag.startX,
      y: drag.startY,
    });
  }

  private findTopTextLayerAt(
    x: number,
    y: number
  ): (LayerNode & { text: TextLayerData }) | null {
    const doc = this.hub.doc.getState();
    const hitTestNodes = (
      nodes: DocumentNode[]
    ): (LayerNode & { text: TextLayerData }) | null => {
      for (let i = nodes.length - 1; i >= 0; i--) {
        const node = nodes[i];
        if (!node.visible) continue;
        if (node.kind === "folder") {
          const inner = hitTestNodes(node.children);
          if (inner) return inner;
          continue;
        }
        if (!isTextLayer(node)) continue;
        const layout = measureTextLayerLayout(node.text);
        const b = layout.bounds;
        const pad = 4;
        if (
          x >= b.x - pad &&
          x <= b.x + b.w + pad &&
          y >= b.y - pad &&
          y <= b.y + b.h + pad
        ) {
          return node;
        }
      }
      return null;
    };
    return hitTestNodes(doc.nodes);
  }

  private startNewTextLayer(params: {
    mode: "point" | "box";
    x: number;
    y: number;
    boxWidth?: number;
    boxHeight?: number;
  }): void {
    const meta = this.getMetaForFont(this.defaultFontId);
    const snappedSize = snapFontSizeToSteps(
      this.defaultFontSize,
      meta?.nativeSize ?? 12,
      meta?.source === "system"
    );
    this.defaultFontSize = snappedSize;

    const draft = createDefaultTextLayerData({
      content: "",
      fontId: this.defaultFontId,
      fontSize: snappedSize,
      letterSpacing: this.defaultLetterSpacing,
      lineGap: this.defaultLineGap,
      color: this.defaultColor,
      align: this.defaultAlign,
      x: params.x,
      y: params.y,
      mode: params.mode,
      boxWidth: params.boxWidth ?? 80,
      boxHeight: params.boxHeight ?? Math.max(16, Math.round(snappedSize * 2)),
    });

    const node = this.hub.doc.createTextLayerNode(draft, "Text");
    const activeNode = this.hub.doc.getActiveNode();
    const parentId =
      activeNode?.kind === "folder" ? activeNode.id : activeNode?.parentId ?? null;
    node.parentId = parentId;
    this.hub.doc.insertNode(node, parentId);
    this.hub.doc.setSelectedNodeIds([node.id]);
    this.hub.doc.setActiveNode(node.id);

    this.session = {
      layerId: node.id,
      isNew: true,
      beforeText: undefined,
      beforePixels: new Uint32Array(node.pixels),
      beforeName: node.name,
      draft,
    };

    void this.hub.fonts.ensureFontLoaded(draft.fontId).then((loaded) => {
      if (loaded && this.session?.layerId === node.id) {
        this.applyDraftToLayer();
        this.syncOverlayGeometry();
      }
    });

    this.enterEditUI();
  }

  private startEditingLayer(node: LayerNode & { text: TextLayerData }): void {
    this.hub.doc.setSelectedNodeIds([node.id]);
    this.hub.doc.setActiveNode(node.id);

    const draft = cloneTextLayerData(node.text)!;
    this.defaultFontId = draft.fontId;
    this.defaultFontSize = draft.fontSize;
    this.defaultLetterSpacing = draft.letterSpacing ?? DEFAULT_LETTER_SPACING;
    this.defaultLineGap = draft.lineGap ?? DEFAULT_LINE_GAP;
    this.defaultAlign = draft.align;
    this.defaultColor = draft.color >>> 0;

    this.session = {
      layerId: node.id,
      isNew: false,
      beforeText: cloneTextLayerData(node.text),
      beforePixels: new Uint32Array(node.pixels),
      beforeName: node.name,
      draft,
    };

    this.syncOptionsVisibility();

    void this.hub.fonts.ensureFontLoaded(draft.fontId).then((loaded) => {
      if (loaded && this.session?.layerId === node.id) {
        this.applyDraftToLayer();
        this.syncOverlayGeometry();
      }
    });

    this.enterEditUI();
  }

  private enterEditUI(): void {
    if (!this.session) return;
    this.textareaEl.value = this.session.draft.content;
    this.syncOptionsVisibility();
    this.syncOverlayVisibility();
    this.syncOverlayGeometry();
    requestAnimationFrame(() => {
      this.textareaEl.focus();
      const len = this.textareaEl.value.length;
      this.textareaEl.setSelectionRange(len, len);
    });
  }

  private exitEditUI(): void {
    this.editFrameEl.style.display = "none";
    this.draftBoxEl.style.display = "none";
    this.syncOverlayVisibility();
    this.syncOptionsVisibility();
  }

  private applyDraftToLayer(): void {
    if (!this.session) return;
    const node = this.hub.doc.findNode(this.session.layerId);
    if (!node || node.kind !== "layer") return;
    const state = this.hub.doc.getState();
    node.text = cloneTextLayerData(this.session.draft);
    node.pixels = rasterizeTextLayerData(node.text!, state.width, state.height);
    node.name = deriveTextLayerName(this.session.draft.content);
    this.hub.events.emit("text:changed", { layerId: node.id });
    this.hub.events.emit("layer:updated", { nodeId: node.id });
  }

  private commitSession(): void {
    const sess = this.session;
    if (!sess) return;
    this.session = null;
    this.exitEditUI();

    const node = this.hub.doc.findNode(sess.layerId);
    if (!node || node.kind !== "layer") return;

    const trimmed = sess.draft.content.trim();
    if (sess.isNew && trimmed.length === 0) {
      this.hub.doc.removeNode(sess.layerId);
      this.syncOptionsVisibility();
      return;
    }

    const state = this.hub.doc.getState();
    const afterText = cloneTextLayerData(sess.draft)!;
    const afterPixels = rasterizeTextLayerData(afterText, state.width, state.height);
    const afterName = deriveTextLayerName(afterText.content);
    const parentId = node.parentId;
    const parentChildren = parentId
      ? this.hub.doc.findNode(parentId)?.kind === "folder"
        ? (this.hub.doc.findNode(parentId) as FolderNode).children
        : state.nodes
      : state.nodes;
    const insertIndex = parentChildren.findIndex((c) => c.id === node.id);

    if (sess.isNew) {
      node.text = afterText;
      node.pixels = afterPixels;
      node.name = afterName;
      const layerRef = node;
      const cmd: Command = {
        id: crypto.randomUUID(),
        label: "Create Text Layer",
        execute: () => {
          layerRef.text = cloneTextLayerData(afterText);
          layerRef.pixels = new Uint32Array(afterPixels);
          layerRef.name = afterName;
          if (!this.hub.doc.findNode(layerRef.id)) {
            this.hub.doc.insertNode(
              layerRef,
              parentId,
              insertIndex >= 0 ? insertIndex : undefined
            );
          }
          this.hub.doc.setSelectedNodeIds([layerRef.id]);
          this.hub.doc.setActiveNode(layerRef.id);
          this.hub.events.emit("text:changed", { layerId: layerRef.id });
          this.hub.doc.markDirty();
        },
        undo: () => {
          this.hub.doc.removeNode(layerRef.id);
          this.hub.doc.markDirty();
        },
      };
      this.hub.history.pushExecuted(cmd);
      this.hub.events.emit("layer:updated", { nodeId: node.id });
      this.hub.events.emit("text:changed", { layerId: node.id });
      this.hub.doc.markDirty();
      this.syncOptionsVisibility();
      return;
    }

    const beforeText = sess.beforeText ? cloneTextLayerData(sess.beforeText) : undefined;
    const beforePixels = sess.beforePixels;
    const beforeName = sess.beforeName;

    const changed =
      !beforeText ||
      beforeText.content !== afterText.content ||
      beforeText.fontId !== afterText.fontId ||
      beforeText.fontSize !== afterText.fontSize ||
      (beforeText.letterSpacing ?? DEFAULT_LETTER_SPACING) !==
        (afterText.letterSpacing ?? DEFAULT_LETTER_SPACING) ||
      (beforeText.lineGap ?? DEFAULT_LINE_GAP) !==
        (afterText.lineGap ?? DEFAULT_LINE_GAP) ||
      beforeText.color !== afterText.color ||
      beforeText.align !== afterText.align ||
      beforeText.mode !== afterText.mode ||
      beforeText.boxWidth !== afterText.boxWidth ||
      beforeText.boxHeight !== afterText.boxHeight;

    if (!changed) return;

    const layerRef = node;
    const cmd: Command = {
      id: crypto.randomUUID(),
      label: "Edit Text Layer",
      execute: () => {
        layerRef.text = cloneTextLayerData(afterText);
        layerRef.pixels = new Uint32Array(afterPixels);
        layerRef.name = afterName;
        this.hub.events.emit("text:changed", { layerId: layerRef.id });
        this.hub.events.emit("layer:updated", { nodeId: layerRef.id });
        this.hub.doc.markDirty();
      },
      undo: () => {
        layerRef.text = cloneTextLayerData(beforeText);
        layerRef.pixels = new Uint32Array(beforePixels);
        layerRef.name = beforeName;
        this.hub.events.emit("text:changed", { layerId: layerRef.id });
        this.hub.events.emit("layer:updated", { nodeId: layerRef.id });
        this.hub.doc.markDirty();
      },
    };
    this.hub.history.execute(cmd);
    this.syncOptionsVisibility();
  }

  private cancelSession(): void {
    const sess = this.session;
    if (!sess) return;
    this.session = null;
    this.exitEditUI();

    if (sess.isNew) {
      this.hub.doc.removeNode(sess.layerId);
      this.syncOptionsVisibility();
      return;
    }

    const node = this.hub.doc.findNode(sess.layerId);
    if (!node || node.kind !== "layer") return;
    node.text = cloneTextLayerData(sess.beforeText);
    node.pixels = new Uint32Array(sess.beforePixels);
    node.name = sess.beforeName;
    this.hub.events.emit("text:changed", { layerId: node.id });
    this.hub.events.emit("layer:updated", { nodeId: node.id });
    this.syncOptionsVisibility();
  }

  private rasterizeTextLayer(node: LayerNode): void {
    if (!node.text) return;
    const beforeText = cloneTextLayerData(node.text);
    const beforePixels = new Uint32Array(node.pixels);
    const cmd: Command = {
      id: crypto.randomUUID(),
      label: "Rasterize Text Layer",
      execute: () => {
        node.text = undefined;
        node.pixels = new Uint32Array(beforePixels);
        this.hub.events.emit("text:changed", { layerId: node.id });
        this.hub.events.emit("layer:updated", { nodeId: node.id });
        this.hub.doc.markDirty();
      },
      undo: () => {
        node.text = cloneTextLayerData(beforeText);
        node.pixels = new Uint32Array(beforePixels);
        this.hub.events.emit("text:changed", { layerId: node.id });
        this.hub.events.emit("layer:updated", { nodeId: node.id });
        this.hub.doc.markDirty();
      },
    };
    this.hub.history.execute(cmd);
    this.syncOptionsVisibility();
  }

  private syncOverlayVisibility(): void {
    const active = Boolean(this.session || this.boxDrag);
    this.overlayEl.style.display = active ? "block" : "none";
  }

  private canvasToScreen(cx: number, cy: number): { x: number; y: number } {
    return {
      x: this.transform.panX + cx * this.transform.zoom,
      y: this.transform.panY + cy * this.transform.zoom,
    };
  }

  private syncOverlayGeometry(): void {
    if (this.boxDrag) {
      const x0 = Math.min(this.boxDrag.startX, this.boxDrag.curX);
      const y0 = Math.min(this.boxDrag.startY, this.boxDrag.curY);
      const w = Math.abs(this.boxDrag.curX - this.boxDrag.startX);
      const h = Math.abs(this.boxDrag.curY - this.boxDrag.startY);
      if (w >= 2 || h >= 2) {
        const tl = this.canvasToScreen(x0, y0);
        this.draftBoxEl.style.display = "block";
        this.draftBoxEl.style.left = `${tl.x}px`;
        this.draftBoxEl.style.top = `${tl.y}px`;
        this.draftBoxEl.style.width = `${Math.max(1, w * this.transform.zoom)}px`;
        this.draftBoxEl.style.height = `${Math.max(1, h * this.transform.zoom)}px`;
      } else {
        this.draftBoxEl.style.display = "none";
      }
      return;
    }

    if (!this.session) {
      this.editFrameEl.style.display = "none";
      return;
    }

    const d = this.session.draft;
    const layout = measureTextLayerLayout(d);
    const zoom = Math.max(0.01, this.transform.zoom);
    const meta = this.getMetaForFont(d.fontId);
    const isSystem = meta?.source === "system";
    const nativeSize = meta?.nativeSize ?? 12;
    const scale = isSystem ? 1 : getIntegerPixelScale(d.fontSize, nativeSize);
    const effectiveFontSize = isSystem ? d.fontSize : nativeSize * scale;

    const b = layout.bounds;
    const boxX = d.mode === "box" ? d.x : b.x;
    const boxY = d.mode === "box" ? d.y : b.y;
    const boxW =
      d.mode === "box" ? Math.max(12, d.boxWidth) : Math.max(24, b.w + 8);
    const boxH =
      d.mode === "box"
        ? Math.max(d.boxHeight, layout.totalHeight)
        : Math.max(layout.lineStepPx, layout.totalHeight);

    const tl = this.canvasToScreen(boxX, boxY);
    this.editFrameEl.style.display = "block";
    this.editFrameEl.classList.toggle("is-box", d.mode === "box");
    this.editFrameEl.style.left = `${tl.x}px`;
    this.editFrameEl.style.top = `${tl.y}px`;
    this.editFrameEl.style.width = `${Math.max(20, boxW * zoom)}px`;
    this.editFrameEl.style.height = `${Math.max(16, boxH * zoom)}px`;

    this.textareaEl.style.font = buildTextCanvasFont({
      ...d,
      fontSize: effectiveFontSize * zoom,
    });
    this.textareaEl.style.letterSpacing = `${(d.letterSpacing ?? DEFAULT_LETTER_SPACING) * scale * zoom}px`;
    this.textareaEl.style.lineHeight = `${layout.lineStepPx * zoom}px`;
    this.textareaEl.style.textAlign =
      d.align === "justify" && d.mode === "box" ? "justify" : d.align;
    this.textareaEl.style.whiteSpace = d.mode === "box" ? "pre-wrap" : "pre";

    this.resizeHandleEl.style.display = d.mode === "box" ? "block" : "none";
  }

  private ensureDocumentFontsLoaded(): void {
    const ids = new Set<string>();
    const walk = (nodes: DocumentNode[]) => {
      for (const n of nodes) {
        if (n.kind === "folder") {
          walk(n.children);
        } else if (isTextLayer(n)) {
          ids.add(n.text.fontId);
        }
      }
    };
    walk(this.hub.doc.getState().nodes);
    for (const id of ids) {
      void this.hub.fonts.ensureFontLoaded(id);
    }
  }

  private rerasterizeDocumentTextLayers(): void {
    const state = this.hub.doc.getState();
    let changed = false;
    const walk = (nodes: DocumentNode[]) => {
      for (const n of nodes) {
        if (n.kind === "folder") {
          walk(n.children);
        } else if (isTextLayer(n)) {
          if (this.session && n.id === this.session.layerId) continue;
          n.pixels = rasterizeTextLayerData(n.text, state.width, state.height);
          changed = true;
        }
      }
    };
    walk(state.nodes);
    if (changed) {
      this.hub.events.emit("text:changed", { layerId: null });
    }
  }
}
