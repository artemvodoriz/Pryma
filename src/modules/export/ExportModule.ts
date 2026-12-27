import { invoke } from "@tauri-apps/api/core";
import { open as openDialog } from "@tauri-apps/plugin-dialog";
import {
  MAX_EXPORT_SCALE,
  attachLabelScrub,
  cloneExportCropZone,
  cloneExportZoneSettings,
  createDefaultExportSettings,
  createSegmentedToggle,
  createSelectDropdown,
  createToggleSwitch,
  getIconSvg,
  normalizeExportSubfolder,
  packedToHex,
  renderExportFrames,
  resolveExportFrameRange,
  resolveExportTargetRect,
  resolveUiColor,
  sanitizeExportPathSegment,
  setIcon,
  suggestExportSubfolder,
  type DocumentNode,
  type DocumentState,
  type ExportFormat,
  type ExportFrameSource,
  type ExportGifLoopMode,
  type ExportSpriteLayoutMode,
  type ExportZoneSettings,
  type PrymaHub,
  type PrymaModule,
  type SegmentedToggleHandle,
  type SelectDropdownHandle,
  type SelectDropdownOption,
  type ToggleSwitchHandle,
} from "../../core";
import { encodeGif } from "./gifEncoder";
import { encodeFrameJpg } from "./jpgEncoder";
import { encodeFramePng, formatSequenceFileName } from "./pngSequence";
import { encodeSpriteSheetPng, resolveSpriteSheetGrid } from "./spritesheetEncoder";
import { encodeWebp } from "./webpEncoder";

const FULL_CANVAS_ID = "__full_canvas__";
const DEFAULT_ZONE_COLOR = "#649AF2";

interface ExportTreeEntry {
  node: DocumentNode;
  depth: number;
  hasOwnZone: boolean;
  /** IDs of all crop-zone nodes contained in this subtree (including self if `hasOwnZone`). */
  descendantZoneIds: string[];
  children: ExportTreeEntry[];
}

function isTauriEnv(): boolean {
  return typeof window !== "undefined" && "__TAURI_INTERNALS__" in window;
}

function getParentDirectory(filePath: string): string {
  const normalized = filePath.replace(/\\/g, "/");
  const idx = normalized.lastIndexOf("/");
  if (idx <= 0) return filePath;
  return filePath.slice(0, idx);
}

function joinExportPath(baseDir: string, subfolder: string, fileName: string): string {
  const sep = baseDir.includes("\\") ? "\\" : "/";
  const trimmedBase = baseDir.replace(/[\\/]+$/, "");
  const cleanSub = normalizeExportSubfolder(subfolder);
  if (!cleanSub) {
    return `${trimmedBase}${sep}${fileName}`;
  }
  const subParts = cleanSub.split("/").join(sep);
  return `${trimmedBase}${sep}${subParts}${sep}${fileName}`;
}

function triggerBrowserDownload(bytes: Uint8Array, fileName: string, mime: string): void {
  const copy = new Uint8Array(bytes);
  const blob = new Blob([copy], { type: mime });
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = fileName;
  document.body.appendChild(a);
  a.click();
  a.remove();
  window.setTimeout(() => URL.revokeObjectURL(url), 1000);
}

/**
 * Builds a minimal display tree (top-to-bottom like Layers) containing only
 * nodes that have a cropZone or contain descendant nodes with cropZones.
 */
function buildExportTree(nodes: DocumentNode[], depth = 0): ExportTreeEntry[] {
  const out: ExportTreeEntry[] = [];
  for (let i = nodes.length - 1; i >= 0; i--) {
    const node = nodes[i];
    const hasOwnZone = Boolean(node.cropZone);
    const children =
      node.kind === "folder" ? buildExportTree(node.children, depth + 1) : [];
    const descendantZoneIds: string[] = [];
    if (hasOwnZone) descendantZoneIds.push(node.id);
    for (const ch of children) {
      descendantZoneIds.push(...ch.descendantZoneIds);
    }
    if (descendantZoneIds.length > 0) {
      out.push({ node, depth, hasOwnZone, descendantZoneIds, children });
    }
  }
  return out;
}

function collectOrderedZoneIds(entries: ExportTreeEntry[], out: string[] = []): string[] {
  for (const entry of entries) {
    if (entry.hasOwnZone) out.push(entry.node.id);
    if (entry.children.length > 0) {
      collectOrderedZoneIds(entry.children, out);
    }
  }
  return out;
}

/**
 * Export module (`mod-export`):
 * Flyout right-dock panel for exporting Crop Zones (with nested folder grouping
 * and multi-select batch export) or Full Canvas as GIF or PNG Sprite Sheet,
 * with an optional frame-by-frame PNG sequence.
 */
export class ExportModule implements PrymaModule {
  readonly id = "mod-export";

  private hub!: PrymaHub;
  private panelEl!: HTMLElement;
  private zonesWinEl!: HTMLElement;
  private listEl!: HTMLElement;
  private inspectorEl!: HTMLElement;
  private subfolderInput!: HTMLInputElement;
  private subfolderSuggestBtn!: HTMLButtonElement;
  private subfolderHintEl!: HTMLElement;
  private frameSourceToggle!: SegmentedToggleHandle<ExportFrameSource>;
  private playRangeSelect!: SelectDropdownHandle<string>;
  private playRangeHintEl!: HTMLElement;
  private formatToggleEl!: HTMLElement;
  private formatButtons = new Map<ExportFormat, HTMLButtonElement>();
  private scaleInput!: HTMLInputElement;
  private pngSeqToggle!: ToggleSwitchHandle;

  private sheetCardEl!: HTMLElement;
  private sheetModeToggle!: SegmentedToggleHandle<ExportSpriteLayoutMode>;
  private colsFieldEl!: HTMLElement;
  private rowsFieldEl!: HTMLElement;
  private colsInput!: HTMLInputElement;
  private rowsInput!: HTMLInputElement;
  private spacingInput!: HTMLInputElement;
  private suffixToggle!: ToggleSwitchHandle;
  private sheetPreviewEl!: HTMLElement;
  private sheetHintEl!: HTMLElement;

  private gifCardEl!: HTMLElement;
  private fpsInput!: HTMLInputElement;
  private loopToggle!: SegmentedToggleHandle<ExportGifLoopMode>;
  private transparentToggle!: ToggleSwitchHandle;
  private gifBgRowEl!: HTMLElement;
  private gifBgSwatchBtn!: HTMLButtonElement;
  private gifHintEl!: HTMLElement;

  private webpCardEl!: HTMLElement;
  private webpFpsInput!: HTMLInputElement;
  private webpLoopToggle!: SegmentedToggleHandle<ExportGifLoopMode>;
  private webpTransparentToggle!: ToggleSwitchHandle;
  private webpBgRowEl!: HTMLElement;
  private webpBgSwatchBtn!: HTMLButtonElement;
  private webpHintEl!: HTMLElement;

  private jpgCardEl!: HTMLElement;
  private jpgQualityRange!: HTMLInputElement;
  private jpgQualityInput!: HTMLInputElement;
  private jpgBgSwatchBtn!: HTMLButtonElement;
  private jpgHintEl!: HTMLElement;

  private exportBtn!: HTMLButtonElement;
  private statusEl!: HTMLElement;

  private selectedIds = new Set<string>();
  private inspectedId: string = FULL_CANVAS_ID;
  private selectionAnchorId: string | null = null;
  private visibleRows: Array<{
    key: string;
    targetIds: string[];
    primaryId: string;
  }> = [];
  private collapsedFolderIds = new Set<string>();
  private hasInitializedSelectionForDocId: string | null = null;
  private lastBaseDirByDocId = new Map<string, string>();
  private existingExportPaths = new Map<string, string>();
  private probeGeneration = 0;
  private isPanelVisible = false;
  private isSyncingInputs = false;
  private isExporting = false;
  private statusTimer: number | null = null;
  private readonly onWindowResize = () => this.positionZonesWindow();
  private readonly unsubscribers: Array<() => void> = [];

  init(hub: PrymaHub): void {
    this.hub = hub;
    this.mountPanel();
    this.bindEvents();
    this.render();
  }

  dispose(): void {
    if (this.statusTimer !== null) {
      window.clearTimeout(this.statusTimer);
      this.statusTimer = null;
    }
    window.removeEventListener("resize", this.onWindowResize);
    for (const unsub of this.unsubscribers) {
      unsub();
    }
    this.unsubscribers.length = 0;
    this.zonesWinEl.remove();
    this.panelEl.remove();
  }

  private mountPanel(): void {
    this.panelEl = document.createElement("div");
    this.panelEl.className = "pryma-export-panel";

    const header = document.createElement("div");
    header.className = "pryma-panel-header pryma-export-header";
    const title = document.createElement("span");
    title.textContent = "Export";

    const headerActions = document.createElement("div");
    headerActions.className = "pryma-panel-actions";
    const openCropZonesBtn = document.createElement("button");
    openCropZonesBtn.type = "button";
    openCropZonesBtn.className = "pryma-icon-btn pryma-export-icon-btn";
    openCropZonesBtn.title = "Open Crop Zones panel";
    setIcon(openCropZonesBtn, "crop");
    openCropZonesBtn.addEventListener("click", () => {
      this.hub.ui.openRightPanel("crop-zones");
    });
    headerActions.appendChild(openCropZonesBtn);
    header.append(title, headerActions);

    // Separate floating mini-window for crop zones list (matches Shapes primitive inspector)
    this.zonesWinEl = document.createElement("div");
    this.zonesWinEl.className = "pryma-export-zones-win";
    this.zonesWinEl.hidden = true;
    this.zonesWinEl.addEventListener("pointerdown", (e) => e.stopPropagation());
    this.zonesWinEl.addEventListener("contextmenu", (e) => e.preventDefault());

    const zonesHeader = document.createElement("div");
    zonesHeader.className = "pryma-panel-header pryma-export-header";
    const zonesTitle = document.createElement("span");
    zonesTitle.textContent = "Crop Zones";
    zonesHeader.appendChild(zonesTitle);

    const zonesOutputWrap = document.createElement("div");
    zonesOutputWrap.className = "pryma-export-zones-output";
    zonesOutputWrap.appendChild(this.buildOutputFolderCard());

    this.listEl = document.createElement("div");
    this.listEl.className = "pryma-export-list";
    this.zonesWinEl.append(zonesHeader, zonesOutputWrap, this.listEl);
    document.body.appendChild(this.zonesWinEl);
    window.addEventListener("resize", this.onWindowResize);

    this.inspectorEl = this.buildInspector();

    const footer = document.createElement("div");
    footer.className = "pryma-export-footer";

    this.statusEl = document.createElement("div");
    this.statusEl.className = "pryma-export-status";

    this.exportBtn = document.createElement("button");
    this.exportBtn.type = "button";
    this.exportBtn.className = "pryma-btn-compact is-active pryma-export-submit-btn";
    this.exportBtn.textContent = "Export";
    this.exportBtn.addEventListener("click", () => {
      void this.runExport();
    });

    footer.append(this.statusEl, this.exportBtn);

    this.panelEl.append(header, this.inspectorEl, footer);

    this.hub.ui.registerRightPanel({
      id: "export",
      title: "Export",
      iconId: "export",
      iconSvg: getIconSvg("export"),
      element: this.panelEl,
      onShow: () => {
        this.isPanelVisible = true;
        this.render();
        void this.refreshExportedPaths();
      },
      onHide: () => {
        this.isPanelVisible = false;
        this.zonesWinEl.hidden = true;
      },
    });
  }

  private buildOutputFolderCard(): HTMLElement {
    const block = document.createElement("div");
    block.className = "pryma-modal-field is-stacked";
    const heading = document.createElement("span");
    heading.textContent = "Output Folder";

    const subfolderRow = document.createElement("div");
    subfolderRow.className = "pryma-export-subfolder-row";
    this.subfolderInput = document.createElement("input");
    this.subfolderInput.type = "text";
    this.subfolderInput.className = "pryma-modal-input pryma-export-text-input";
    this.subfolderInput.placeholder = "Beside .pryma file";
    this.subfolderInput.addEventListener("change", () => {
      if (this.isSyncingInputs) return;
      this.patchInspectedSettings((s) => {
        s.subfolder = normalizeExportSubfolder(this.subfolderInput.value);
      });
    });
    this.subfolderInput.addEventListener("keydown", (e) => {
      if (e.key === "Enter") {
        e.preventDefault();
        e.stopPropagation();
        this.subfolderInput.blur();
      }
    });

    this.subfolderSuggestBtn = document.createElement("button");
    this.subfolderSuggestBtn.type = "button";
    this.subfolderSuggestBtn.className = "pryma-icon-btn pryma-export-icon-btn";
    this.subfolderSuggestBtn.title = "Use parent folder path";
    setIcon(this.subfolderSuggestBtn, "folder");
    this.subfolderSuggestBtn.addEventListener("click", () => {
      const doc = this.hub.doc.getState();
      const node =
        this.inspectedId !== FULL_CANVAS_ID
          ? this.hub.doc.findNode(this.inspectedId)
          : null;
      if (!node) return;
      const suggested = suggestExportSubfolder(doc, node);
      this.patchInspectedSettings((s) => {
        s.subfolder = suggested;
      });
    });
    subfolderRow.append(this.subfolderInput, this.subfolderSuggestBtn);

    this.subfolderHintEl = document.createElement("div");
    this.subfolderHintEl.className = "pryma-export-hint";

    block.append(heading, subfolderRow, this.subfolderHintEl);
    return block;
  }

  private buildInspector(): HTMLElement {
    const wrap = document.createElement("div");
    wrap.className = "pryma-export-inspector";

    const createBlock = (heading: string, ...children: HTMLElement[]): HTMLElement => {
      const block = document.createElement("div");
      block.className = "pryma-modal-field is-stacked";
      const header = document.createElement("span");
      header.textContent = heading;
      block.append(header, ...children);
      return block;
    };

    // Frames source card (Folder/Zone frames vs Timeline Play Range dropdown)
    const frameSourceRow = document.createElement("div");
    frameSourceRow.className = "pryma-export-row";
    const frameSourceLbl = document.createElement("span");
    frameSourceLbl.className = "pryma-export-label";
    frameSourceLbl.textContent = "Source";
    this.frameSourceToggle = createSegmentedToggle<ExportFrameSource>({
      options: [
        {
          value: "folder",
          label: "Folder",
          title: "Render frames from the folder or crop zone",
        },
        {
          value: "range",
          label: "Range",
          title: "Render frames from a timeline Play Range",
        },
      ],
      value: "folder",
      onChange: (source) => {
        this.patchInspectedSettings((s) => {
          s.frameSource = source;
          if (source === "range") {
            const tl = this.hub.doc.getState().timeline;
            const ranges = tl?.playRanges ?? [];
            const hasValid =
              s.playRangeId && ranges.some((r) => r.id === s.playRangeId);
            if (!hasValid && ranges.length > 0) {
              const active = tl?.activeRangeId
                ? ranges.find((r) => r.id === tl.activeRangeId)
                : undefined;
              s.playRangeId = (active ?? ranges[0]).id;
            }
          }
        });
      },
    });
    frameSourceRow.append(frameSourceLbl, this.frameSourceToggle.element);

    this.playRangeSelect = createSelectDropdown<string>({
      items: [],
      value: "",
      className: "pryma-layers-select pryma-export-select",
      title: "Select timeline Play Range to export",
      onChange: (val) => {
        if (this.isSyncingInputs) return;
        this.patchInspectedSettings((s) => {
          s.playRangeId = val || undefined;
        });
      },
    });

    this.playRangeHintEl = document.createElement("div");
    this.playRangeHintEl.className = "pryma-export-hint";

    wrap.appendChild(
      createBlock(
        "Frames",
        frameSourceRow,
        this.playRangeSelect.element,
        this.playRangeHintEl
      )
    );

    // Format card
    this.formatToggleEl = document.createElement("div");
    this.formatToggleEl.className =
      "pryma-segmented-toggle pryma-export-format-toggle";
    this.formatToggleEl.setAttribute("role", "group");
    const formatOptions: Array<{
      value: ExportFormat;
      label: string;
      title: string;
    }> = [
      { value: "gif", label: "GIF", title: "Export as animated GIF89a" },
      {
        value: "webp",
        label: "WebP",
        title: "Export as lossless animated or static WebP",
      },
      {
        value: "spritesheet",
        label: "Sheet",
        title: "Export as PNG sprite sheet",
      },
      { value: "jpg", label: "JPG", title: "Export current frame as JPEG" },
    ];
    for (const opt of formatOptions) {
      const btn = document.createElement("button");
      btn.type = "button";
      btn.className = "pryma-segmented-btn";
      btn.textContent = opt.label;
      btn.title = opt.title;
      btn.addEventListener("click", () => {
        this.patchInspectedSettings((s) => {
          s.format = opt.value;
        });
      });
      this.formatButtons.set(opt.value, btn);
      this.formatToggleEl.appendChild(btn);
    }

    const scaleField = this.makeNumberField("Scale (x)", 1, MAX_EXPORT_SCALE, (v) => {
      this.patchInspectedSettings((s) => {
        s.scale = v;
      });
    });
    this.scaleInput = scaleField.input;

    this.pngSeqToggle = createToggleSwitch({
      label: "PNG Frames",
      checked: false,
      title: "Also export individual frame-by-frame PNG files",
      onChange: (checked) => {
        this.patchInspectedSettings((s) => {
          s.includePngSequence = checked;
        });
      },
    });
    wrap.appendChild(
      createBlock("Format", this.formatToggleEl, scaleField.el, this.pngSeqToggle.row)
    );

    // Sprite sheet card
    const sheetModeRow = document.createElement("div");
    sheetModeRow.className = "pryma-export-row";
    const sheetModeLbl = document.createElement("span");
    sheetModeLbl.className = "pryma-export-label";
    sheetModeLbl.textContent = "Grid";
    this.sheetModeToggle = createSegmentedToggle<ExportSpriteLayoutMode>({
      options: [
        {
          value: "auto",
          label: "Auto",
          title: "Pick columns and rows closest to a pixel square",
        },
        {
          value: "custom",
          label: "Custom",
          title: "Set sprite sheet columns and rows manually",
        },
      ],
      value: "auto",
      onChange: (mode) => {
        this.patchInspectedSettings((s, frameCount, frameW, frameH) => {
          if (mode === "custom" && s.spriteLayout === "auto") {
            const auto = resolveSpriteSheetGrid(
              "auto",
              frameCount,
              frameW * s.scale,
              frameH * s.scale,
              s.spriteCols,
              s.spriteRows,
              s.spriteSpacing
            );
            s.spriteCols = auto.cols;
            s.spriteRows = auto.rows;
          }
          s.spriteLayout = mode;
        });
      },
    });
    sheetModeRow.append(sheetModeLbl, this.sheetModeToggle.element);

    const gridRow = document.createElement("div");
    gridRow.className = "pryma-export-grid-2";
    const colsField = this.makeNumberField("Cols", 1, 256, (v) => {
      this.patchInspectedSettings((s, frameCount) => {
        s.spriteCols = v;
        const minRows = Math.ceil(frameCount / v);
        if (s.spriteRows < minRows) s.spriteRows = minRows;
      });
    });
    this.colsFieldEl = colsField.el;
    this.colsInput = colsField.input;

    const rowsField = this.makeNumberField("Rows", 1, 256, (v) => {
      this.patchInspectedSettings((s, frameCount) => {
        s.spriteRows = v;
        const minCols = Math.ceil(frameCount / v);
        if (s.spriteCols < minCols) s.spriteCols = minCols;
      });
    });
    this.rowsFieldEl = rowsField.el;
    this.rowsInput = rowsField.input;
    gridRow.append(colsField.el, rowsField.el);

    const spacingField = this.makeNumberField("Spacing (px)", 0, 64, (v) => {
      this.patchInspectedSettings((s) => {
        s.spriteSpacing = v;
      });
    });
    this.spacingInput = spacingField.input;

    this.suffixToggle = createToggleSwitch({
      label: "Add _C-R",
      checked: false,
      title: "Append _<cols>-<rows> suffix to the sprite sheet filename",
      onChange: (checked) => {
        this.patchInspectedSettings((s) => {
          s.appendGridSuffix = checked;
        });
      },
    });

    this.sheetPreviewEl = document.createElement("div");
    this.sheetPreviewEl.className = "pryma-export-sheet-preview";

    this.sheetHintEl = document.createElement("div");
    this.sheetHintEl.className = "pryma-export-hint";

    this.sheetCardEl = createBlock(
      "Sprite Sheet",
      sheetModeRow,
      gridRow,
      spacingField.el,
      this.suffixToggle.row,
      this.sheetPreviewEl,
      this.sheetHintEl
    );
    wrap.appendChild(this.sheetCardEl);

    // GIF card
    const fpsField = this.makeNumberField("FPS", 1, 120, (v) => {
      this.patchInspectedSettings((s) => {
        s.gifFps = v;
      });
    });
    this.fpsInput = fpsField.input;

    const loopRow = document.createElement("div");
    loopRow.className = "pryma-export-row";
    const loopLbl = document.createElement("span");
    loopLbl.className = "pryma-export-label";
    loopLbl.textContent = "Loop";
    this.loopToggle = createSegmentedToggle<ExportGifLoopMode>({
      options: [
        { value: "forever", label: "Forever", title: "Loop animation infinitely" },
        { value: "once", label: "Once", title: "Play animation once" },
      ],
      value: "forever",
      onChange: (loop) => {
        this.patchInspectedSettings((s) => {
          s.gifLoop = loop;
        });
      },
    });
    loopRow.append(loopLbl, this.loopToggle.element);

    this.transparentToggle = createToggleSwitch({
      label: "Transparent",
      checked: true,
      title: "Preserve transparency in GIF output",
      onChange: (checked) => {
        this.patchInspectedSettings((s) => {
          s.gifTransparent = checked;
        });
      },
    });

    this.gifBgRowEl = document.createElement("div");
    this.gifBgRowEl.className = "pryma-export-row";
    const bgLbl = document.createElement("span");
    bgLbl.className = "pryma-export-label";
    bgLbl.textContent = "Background";
    this.gifBgSwatchBtn = document.createElement("button");
    this.gifBgSwatchBtn.type = "button";
    this.gifBgSwatchBtn.className = "pryma-shape-color-swatch";
    this.gifBgSwatchBtn.title = "GIF background color";
    this.gifBgSwatchBtn.addEventListener("click", () => {
      this.openBgColorPicker(
        "GIF Background Color",
        this.gifBgSwatchBtn,
        (s) => s.gifBgColor ?? 0xff000000,
        (s, color) => {
          s.gifBgColor = color;
        }
      );
    });
    this.gifBgRowEl.append(bgLbl, this.gifBgSwatchBtn);

    this.gifHintEl = document.createElement("div");
    this.gifHintEl.className = "pryma-export-hint";

    this.gifCardEl = createBlock(
      "GIF Options",
      fpsField.el,
      loopRow,
      this.transparentToggle.row,
      this.gifBgRowEl,
      this.gifHintEl
    );
    wrap.appendChild(this.gifCardEl);

    // WebP card (lossless VP8L static/animated)
    const webpFpsField = this.makeNumberField("FPS", 1, 120, (v) => {
      this.patchInspectedSettings((s) => {
        s.webpFps = v;
      });
    });
    this.webpFpsInput = webpFpsField.input;

    const webpLoopRow = document.createElement("div");
    webpLoopRow.className = "pryma-export-row";
    const webpLoopLbl = document.createElement("span");
    webpLoopLbl.className = "pryma-export-label";
    webpLoopLbl.textContent = "Loop";
    this.webpLoopToggle = createSegmentedToggle<ExportGifLoopMode>({
      options: [
        { value: "forever", label: "Forever", title: "Loop animation infinitely" },
        { value: "once", label: "Once", title: "Play animation once" },
      ],
      value: "forever",
      onChange: (loop) => {
        this.patchInspectedSettings((s) => {
          s.webpLoop = loop;
        });
      },
    });
    webpLoopRow.append(webpLoopLbl, this.webpLoopToggle.element);

    this.webpTransparentToggle = createToggleSwitch({
      label: "Transparent",
      checked: true,
      title: "Preserve full 8-bit alpha channel in lossless WebP output",
      onChange: (checked) => {
        this.patchInspectedSettings((s) => {
          s.webpTransparent = checked;
        });
      },
    });

    this.webpBgRowEl = document.createElement("div");
    this.webpBgRowEl.className = "pryma-export-row";
    const webpBgLbl = document.createElement("span");
    webpBgLbl.className = "pryma-export-label";
    webpBgLbl.textContent = "Background";
    this.webpBgSwatchBtn = document.createElement("button");
    this.webpBgSwatchBtn.type = "button";
    this.webpBgSwatchBtn.className = "pryma-shape-color-swatch";
    this.webpBgSwatchBtn.title = "WebP background color";
    this.webpBgSwatchBtn.addEventListener("click", () => {
      this.openBgColorPicker(
        "WebP Background Color",
        this.webpBgSwatchBtn,
        (s) => s.webpBgColor ?? 0xff000000,
        (s, color) => {
          s.webpBgColor = color;
        }
      );
    });
    this.webpBgRowEl.append(webpBgLbl, this.webpBgSwatchBtn);

    this.webpHintEl = document.createElement("div");
    this.webpHintEl.className = "pryma-export-hint";

    this.webpCardEl = createBlock(
      "WebP Options",
      webpFpsField.el,
      webpLoopRow,
      this.webpTransparentToggle.row,
      this.webpBgRowEl,
      this.webpHintEl
    );
    wrap.appendChild(this.webpCardEl);

    // JPG card (static frame with quality slider and matte background)
    const jpgQualityField = this.makeNumberField("Quality (%)", 1, 100, (v) => {
      this.patchInspectedSettings((s) => {
        s.jpgQuality = v;
      });
    });
    this.jpgQualityInput = jpgQualityField.input;

    this.jpgQualityRange = document.createElement("input");
    this.jpgQualityRange.type = "range";
    this.jpgQualityRange.className = "pryma-export-range";
    this.jpgQualityRange.min = "1";
    this.jpgQualityRange.max = "100";
    this.jpgQualityRange.step = "1";
    this.jpgQualityRange.value = "90";
    this.jpgQualityRange.title = "JPEG compression quality (1–100%)";
    this.jpgQualityRange.addEventListener("input", () => {
      if (this.isSyncingInputs) return;
      this.jpgQualityInput.value = this.jpgQualityRange.value;
    });
    this.jpgQualityRange.addEventListener("change", () => {
      if (this.isSyncingInputs) return;
      const v = Math.max(1, Math.min(100, Math.round(Number(this.jpgQualityRange.value))));
      this.patchInspectedSettings((s) => {
        s.jpgQuality = v;
      });
    });

    const jpgBgRow = document.createElement("div");
    jpgBgRow.className = "pryma-export-row";
    const jpgBgLbl = document.createElement("span");
    jpgBgLbl.className = "pryma-export-label";
    jpgBgLbl.textContent = "Background";
    this.jpgBgSwatchBtn = document.createElement("button");
    this.jpgBgSwatchBtn.type = "button";
    this.jpgBgSwatchBtn.className = "pryma-shape-color-swatch";
    this.jpgBgSwatchBtn.title = "JPEG background matte color (no transparency)";
    this.jpgBgSwatchBtn.addEventListener("click", () => {
      this.openBgColorPicker(
        "JPEG Background Color",
        this.jpgBgSwatchBtn,
        (s) => s.jpgBgColor ?? 0xffffffff,
        (s, color) => {
          s.jpgBgColor = color;
        }
      );
    });
    jpgBgRow.append(jpgBgLbl, this.jpgBgSwatchBtn);

    this.jpgHintEl = document.createElement("div");
    this.jpgHintEl.className = "pryma-export-hint";

    this.jpgCardEl = createBlock(
      "JPG Options",
      jpgQualityField.el,
      this.jpgQualityRange,
      jpgBgRow,
      this.jpgHintEl
    );
    wrap.appendChild(this.jpgCardEl);

    return wrap;
  }

  private openBgColorPicker(
    title: string,
    swatchBtn: HTMLButtonElement,
    getCurrent: (settings: ExportZoneSettings) => number,
    applyColor: (settings: ExportZoneSettings, color: number) => void
  ): void {
    if (!this.hub.doc.hasActiveDocument()) return;
    const doc = this.hub.doc.getState();
    const isFull = this.inspectedId === FULL_CANVAS_ID;
    const node = isFull ? null : this.hub.doc.findNode(this.inspectedId);
    if (!isFull && (!node || !node.cropZone)) return;
    const settings = this.getEffectiveSettings(doc, node);
    const initialColor = getCurrent(settings);
    const targetId = this.inspectedId;
    this.hub.events.emit("color:pick-custom", {
      initialColor,
      title,
      onPreview: (color) => {
        swatchBtn.style.backgroundColor = packedToHex(color);
      },
      onCancel: () => {
        swatchBtn.style.backgroundColor = packedToHex(initialColor);
      },
      onCommit: (color) => {
        const opaque = ((color & 0x00ffffff) | 0xff000000) >>> 0;
        const prevInspected = this.inspectedId;
        this.inspectedId = targetId;
        this.patchInspectedSettings((s) => {
          applyColor(s, opaque);
        });
        this.inspectedId = prevInspected;
        this.render();
      },
    });
  }

  private resolveJpgFrameIndex(
    doc: DocumentState,
    range: { startFrame: number; endFrame: number }
  ): { frame: number; clamped: boolean } {
    const playhead = doc.timeline?.currentFrame ?? 0;
    if (playhead >= range.startFrame && playhead <= range.endFrame) {
      return { frame: playhead, clamped: false };
    }
    return { frame: range.startFrame, clamped: true };
  }

  private makeNumberField(
    labelText: string,
    min: number,
    max: number,
    onCommit: (val: number) => void
  ): { el: HTMLElement; input: HTMLInputElement } {
    const el = document.createElement("label");
    el.className = "pryma-option-group pryma-export-field";
    const span = document.createElement("span");
    span.className = "pryma-export-field-label";
    span.textContent = labelText;

    const input = document.createElement("input");
    input.type = "number";
    input.className = "pryma-option-input pryma-export-num";
    input.min = String(min);
    input.max = String(max);
    input.step = "1";

    const commit = () => {
      if (this.isSyncingInputs) return;
      const parsed = Math.round(Number(input.value));
      if (!Number.isFinite(parsed)) return;
      onCommit(Math.max(min, Math.min(max, parsed)));
    };
    input.addEventListener("change", commit);
    input.addEventListener("keydown", (e) => {
      if (e.key === "Enter") {
        e.preventDefault();
        e.stopPropagation();
        input.blur();
      }
    });

    attachLabelScrub(span, input, {
      pixelsPerStep: 5,
      shiftMultiplier: 4,
    });

    el.append(span, input);
    return { el, input };
  }

  private bindEvents(): void {
    const rerender = () => this.render();
    this.unsubscribers.push(
      this.hub.events.on("document:created", () => {
        this.hasInitializedSelectionForDocId = null;
        this.existingExportPaths.clear();
        this.render();
        if (this.isPanelVisible) void this.refreshExportedPaths();
      }),
      this.hub.events.on("tabs:changed", () => {
        this.hasInitializedSelectionForDocId = null;
        this.existingExportPaths.clear();
        this.render();
        if (this.isPanelVisible) void this.refreshExportedPaths();
      }),
      this.hub.events.on("layer:added", rerender),
      this.hub.events.on("layer:removed", rerender),
      this.hub.events.on("layer:updated", rerender),
      this.hub.events.on("layer:reordered", rerender),
      this.hub.events.on("timeline:changed", rerender),
      this.hub.events.on("timeline:frame-changed", rerender),
      this.hub.events.on("export:changed", rerender),
      this.hub.events.on("file:saved", () => {
        this.render();
        if (this.isPanelVisible) void this.refreshExportedPaths();
      }),
      this.hub.events.on("history:changed", rerender),
      this.hub.events.on("settings:color-scheme-changed", rerender),
      this.hub.events.on("settings:handedness-changed", () => {
        requestAnimationFrame(() => this.positionZonesWindow());
      })
    );
  }

  private getEffectiveSettings(
    doc: DocumentState,
    node: DocumentNode | null
  ): ExportZoneSettings {
    const defaultFps = Math.max(1, Math.round(doc.timeline?.fps ?? 12));
    if (node === null) {
      return doc.fullCanvasExport
        ? cloneExportZoneSettings(doc.fullCanvasExport)
        : createDefaultExportSettings("", defaultFps);
    }
    if (node.cropZone?.exportSettings) {
      return cloneExportZoneSettings(node.cropZone.exportSettings);
    }
    return createDefaultExportSettings(suggestExportSubfolder(doc, node), defaultFps);
  }

  private patchInspectedSettings(
    mutator: (
      settings: ExportZoneSettings,
      frameCount: number,
      frameW: number,
      frameH: number
    ) => void
  ): void {
    if (!this.hub.doc.hasActiveDocument()) return;
    const doc = this.hub.doc.getState();
    const isFull = this.inspectedId === FULL_CANVAS_ID;
    const node = isFull ? null : this.hub.doc.findNode(this.inspectedId);
    if (!isFull && (!node || !node.cropZone)) return;

    const rect = resolveExportTargetRect(doc, node);
    const next = this.getEffectiveSettings(doc, node);
    const range = resolveExportFrameRange(doc, node, next);
    const frameCount = Math.max(1, range.endFrame - range.startFrame + 1);
    mutator(next, frameCount, rect.w, rect.h);

    if (isFull) {
      this.hub.doc.setFullCanvasExport(next);
    } else if (node && node.cropZone) {
      const nextZone = cloneExportCropZone(node.cropZone);
      nextZone.exportSettings = next;
      this.hub.doc.updateNodeProps(node.id, { cropZone: nextZone });
    }
    this.render();
    if (this.isPanelVisible) {
      void this.refreshExportedPaths();
    }
  }

  private syncSelection(doc: DocumentState, orderedZoneIds: string[]): void {
    const validIds = new Set<string>(orderedZoneIds);
    validIds.add(FULL_CANVAS_ID);

    // Prune stale IDs.
    for (const id of [...this.selectedIds]) {
      if (!validIds.has(id)) {
        this.selectedIds.delete(id);
      }
    }

    if (this.hasInitializedSelectionForDocId !== doc.id) {
      this.hasInitializedSelectionForDocId = doc.id;
      this.selectedIds.clear();
      if (orderedZoneIds.length > 0) {
        this.selectedIds.add(orderedZoneIds[0]);
        this.inspectedId = orderedZoneIds[0];
        this.selectionAnchorId = orderedZoneIds[0];
      } else {
        this.selectedIds.add(FULL_CANVAS_ID);
        this.inspectedId = FULL_CANVAS_ID;
        this.selectionAnchorId = FULL_CANVAS_ID;
      }
      return;
    }

    if (!validIds.has(this.inspectedId)) {
      this.inspectedId =
        orderedZoneIds.length > 0 ? orderedZoneIds[0] : FULL_CANVAS_ID;
    }
    if (this.selectionAnchorId && !validIds.has(this.selectionAnchorId)) {
      this.selectionAnchorId = this.inspectedId;
    }
  }

  private positionZonesWindow(): void {
    if (this.zonesWinEl.hidden) return;
    const host =
      this.panelEl.closest<HTMLElement>(".pryma-right-flyout") ?? this.panelEl;
    const rect = host.getBoundingClientRect();
    if (rect.width === 0 || rect.height === 0) {
      this.zonesWinEl.hidden = true;
      return;
    }
    const winW = this.zonesWinEl.offsetWidth || 224;
    const gap = 8;
    const left =
      this.hub.handedness === "left"
        ? Math.min(window.innerWidth - winW - 8, Math.round(rect.right + gap))
        : Math.max(8, Math.round(rect.left - winW - gap));
    const top = Math.max(8, Math.round(rect.top));
    const maxH = Math.max(120, Math.round(window.innerHeight - top - 12));
    this.zonesWinEl.style.left = `${left}px`;
    this.zonesWinEl.style.top = `${top}px`;
    this.zonesWinEl.style.maxHeight = `${maxH}px`;
  }

  private render(): void {
    if (!this.hub.doc.hasActiveDocument()) {
      this.listEl.innerHTML =
        '<div class="pryma-export-empty">Open a document to export.</div>';
      this.zonesWinEl.hidden = true;
      this.inspectorEl.style.display = "none";
      this.exportBtn.disabled = true;
      this.exportBtn.textContent = "Export";
      return;
    }

    const doc = this.hub.doc.getState();
    const tree = buildExportTree(doc.nodes);
    const orderedZoneIds = collectOrderedZoneIds(tree);
    this.syncSelection(doc, orderedZoneIds);

    this.listEl.innerHTML = "";
    this.visibleRows = [];
    if (tree.length > 0) {
      for (const entry of tree) {
        this.renderTreeEntry(doc, entry);
      }
    } else {
      const hint = document.createElement("div");
      hint.className = "pryma-export-empty";
      hint.textContent = "No crop zones yet. Using Full Canvas.";
      this.listEl.appendChild(hint);
    }

    // Full Canvas row at the bottom
    const sep = document.createElement("div");
    sep.className = "pryma-export-list-sep";
    this.listEl.appendChild(sep);
    this.listEl.appendChild(this.createFullCanvasRow(doc));

    this.inspectorEl.style.display = "flex";
    this.renderInspector(doc);

    if (this.isPanelVisible) {
      this.zonesWinEl.hidden = false;
      this.positionZonesWindow();
    } else {
      this.zonesWinEl.hidden = true;
    }

    const count = this.selectedIds.size;
    this.exportBtn.disabled = this.isExporting || count === 0;
    this.exportBtn.textContent = this.isExporting
      ? "Exporting..."
      : count > 1
        ? `Export (${count})`
        : "Export";
  }

  private handleRowClick(
    e: MouseEvent,
    rowKey: string,
    targetIds: string[],
    primaryId: string
  ): void {
    const isToggleMod = e.metaKey || e.ctrlKey;
    const isRangeMod = e.shiftKey;

    if (isRangeMod && this.selectionAnchorId) {
      const anchorIdx = this.visibleRows.findIndex(
        (r) => r.key === this.selectionAnchorId
      );
      const curIdx = this.visibleRows.findIndex((r) => r.key === rowKey);
      if (anchorIdx !== -1 && curIdx !== -1) {
        const start = Math.min(anchorIdx, curIdx);
        const end = Math.max(anchorIdx, curIdx);
        if (!isToggleMod) {
          this.selectedIds.clear();
        }
        for (let i = start; i <= end; i++) {
          for (const id of this.visibleRows[i].targetIds) {
            this.selectedIds.add(id);
          }
        }
        this.inspectedId = primaryId;
        this.render();
        return;
      }
    }

    if (isToggleMod) {
      const allSelected = targetIds.every((id) => this.selectedIds.has(id));
      if (allSelected) {
        for (const id of targetIds) {
          this.selectedIds.delete(id);
        }
        if (targetIds.includes(this.inspectedId)) {
          const fallback = this.selectedIds.values().next().value;
          if (fallback !== undefined) {
            this.inspectedId = fallback;
          }
        }
      } else {
        for (const id of targetIds) {
          this.selectedIds.add(id);
        }
        this.inspectedId = primaryId;
      }
      this.selectionAnchorId = rowKey;
    } else {
      this.selectedIds.clear();
      for (const id of targetIds) {
        this.selectedIds.add(id);
      }
      this.inspectedId = primaryId;
      this.selectionAnchorId = rowKey;
    }

    this.render();
  }

  private renderTreeEntry(doc: DocumentState, entry: ExportTreeEntry): void {
    const { node, depth, hasOwnZone, descendantZoneIds, children } = entry;
    const isGroup = children.length > 0;
    const isCollapsed = isGroup && this.collapsedFolderIds.has(node.id);
    const primaryId = hasOwnZone ? node.id : descendantZoneIds[0];

    this.visibleRows.push({
      key: node.id,
      targetIds: descendantZoneIds,
      primaryId,
    });

    const isSelected = hasOwnZone
      ? this.selectedIds.has(node.id)
      : descendantZoneIds.every((id) => this.selectedIds.has(id));

    const row = document.createElement("div");
    row.className = "pryma-export-row-item";
    if (!hasOwnZone) row.classList.add("is-group-only");
    if (isSelected) row.classList.add("is-selected");
    row.style.paddingLeft = `${5 + depth * 12}px`;

    // Chevron slot for collapsible folders
    const chev = document.createElement("button");
    chev.type = "button";
    chev.className = "pryma-export-chevron";
    if (isGroup) {
      setIcon(chev, isCollapsed ? "chevronRight" : "chevronDown");
      chev.title = isCollapsed ? "Expand folder" : "Collapse folder";
      chev.addEventListener("click", (e) => {
        e.stopPropagation();
        if (this.collapsedFolderIds.has(node.id)) {
          this.collapsedFolderIds.delete(node.id);
        } else {
          this.collapsedFolderIds.add(node.id);
        }
        this.render();
      });
    } else {
      chev.style.visibility = "hidden";
    }

    // Color dot / folder icon
    const marker = document.createElement("span");
    if (node.kind === "folder") {
      marker.className = "pryma-export-folder-icon";
      marker.style.color = node.color ? resolveUiColor(node.color) : DEFAULT_ZONE_COLOR;
      setIcon(marker, isCollapsed ? "folder" : "folderOpen");
    } else {
      marker.className = "pryma-export-dot";
      marker.style.backgroundColor = node.color
        ? resolveUiColor(node.color)
        : DEFAULT_ZONE_COLOR;
    }

    const name = document.createElement("span");
    name.className = "pryma-export-name";
    name.textContent = node.name;
    name.title = isGroup
      ? `${node.name} (Click selects nested zones, Shift/Cmd+Click to multi-select)`
      : node.name;

    const meta = document.createElement("span");
    meta.className = "pryma-export-meta";
    if (hasOwnZone) {
      const rect = resolveExportTargetRect(doc, node);
      const settings = this.getEffectiveSettings(doc, node);
      const range = resolveExportFrameRange(doc, node, settings);
      const frames = range.endFrame - range.startFrame + 1;
      meta.textContent = frames > 1 ? `${rect.w}×${rect.h}·${frames}f` : `${rect.w}×${rect.h}`;
    } else {
      meta.textContent = `${descendantZoneIds.length}`;
    }

    row.append(chev, marker, name, meta);
    if (hasOwnZone) {
      const revealPath = this.existingExportPaths.get(node.id);
      if (revealPath) {
        row.appendChild(this.createRevealButton(revealPath));
      }
    }
    row.addEventListener("click", (e) => {
      this.handleRowClick(e, node.id, descendantZoneIds, primaryId);
    });

    this.listEl.appendChild(row);

    if (isGroup && !isCollapsed) {
      for (const ch of children) {
        this.renderTreeEntry(doc, ch);
      }
    }
  }

  private createFullCanvasRow(doc: DocumentState): HTMLElement {
    this.visibleRows.push({
      key: FULL_CANVAS_ID,
      targetIds: [FULL_CANVAS_ID],
      primaryId: FULL_CANVAS_ID,
    });

    const row = document.createElement("div");
    row.className = "pryma-export-row-item is-full-canvas";
    if (this.selectedIds.has(FULL_CANVAS_ID)) row.classList.add("is-selected");

    const spacer = document.createElement("span");
    spacer.className = "pryma-export-chevron";
    spacer.style.visibility = "hidden";

    const icon = document.createElement("span");
    icon.className = "pryma-export-folder-icon";
    setIcon(icon, "layersPanel");

    const name = document.createElement("span");
    name.className = "pryma-export-name";
    name.textContent = "Full Canvas";

    const fullSettings = this.getEffectiveSettings(doc, null);
    const range = resolveExportFrameRange(doc, null, fullSettings);
    const frames = range.endFrame - range.startFrame + 1;
    const meta = document.createElement("span");
    meta.className = "pryma-export-meta";
    meta.textContent =
      frames > 1 ? `${doc.width}×${doc.height}·${frames}f` : `${doc.width}×${doc.height}`;

    row.append(spacer, icon, name, meta);
    const fullRevealPath = this.existingExportPaths.get(FULL_CANVAS_ID);
    if (fullRevealPath) {
      row.appendChild(this.createRevealButton(fullRevealPath));
    }
    row.addEventListener("click", (e) => {
      this.handleRowClick(e, FULL_CANVAS_ID, [FULL_CANVAS_ID], FULL_CANVAS_ID);
    });
    return row;
  }

  private renderInspector(doc: DocumentState): void {
    const isFull = this.inspectedId === FULL_CANVAS_ID;
    const node = isFull ? null : this.hub.doc.findNode(this.inspectedId);
    const rect = resolveExportTargetRect(doc, node);
    const settings = this.getEffectiveSettings(doc, node);
    const range = resolveExportFrameRange(doc, node, settings);
    const frameCount = Math.max(1, range.endFrame - range.startFrame + 1);
    const baseName = sanitizeExportPathSegment(node ? node.name : doc.name) || "export";

    this.isSyncingInputs = true;

    // Output subfolder
    const suggested = node ? suggestExportSubfolder(doc, node) : "";
    this.subfolderInput.value = settings.subfolder;
    this.subfolderInput.placeholder = suggested || "Beside .pryma file";
    this.subfolderSuggestBtn.style.display = suggested ? "inline-flex" : "none";

    const filePath = this.hub.doc.getActiveFilePath();
    if (filePath) {
      const cleanSub = normalizeExportSubfolder(settings.subfolder);
      this.subfolderHintEl.textContent = cleanSub
        ? `→ <file dir>/${cleanSub}`
        : "→ Beside .pryma file";
    } else {
      this.subfolderHintEl.textContent = "Unsaved file: folder asked on export";
    }

    // Frames source & Play Range dropdown
    const frameSource: ExportFrameSource =
      settings.frameSource === "range" ? "range" : "folder";
    this.frameSourceToggle.setValue(frameSource);
    const playRanges = doc.timeline?.playRanges ?? [];
    const showRangeSelect = frameSource === "range";
    this.playRangeSelect.element.style.display = showRangeSelect
      ? "inline-flex"
      : "none";
    if (showRangeSelect) {
      if (playRanges.length === 0) {
        this.playRangeSelect.setItems([
          { value: "", label: "No play ranges", disabled: true },
        ]);
        this.playRangeSelect.setValue("");
        this.playRangeSelect.setDisabled(true);
        this.playRangeHintEl.textContent = `Fallback: ${range.startFrame + 1}–${range.endFrame + 1} (${frameCount}f)`;
      } else {
        this.playRangeSelect.setDisabled(false);
        const items: SelectDropdownOption<string>[] = [];
        let matched = false;
        for (const r of playRanges) {
          const len = Math.max(1, r.endFrame - r.startFrame + 1);
          items.push({
            value: r.id,
            label: `${r.name} (${r.startFrame + 1}–${r.endFrame + 1} · ${len}f)`,
          });
          if (r.id === settings.playRangeId) {
            matched = true;
          }
        }
        if (!matched) {
          items.unshift({
            value: "",
            label: "Range missing — select one",
          });
          this.playRangeSelect.setItems(items);
          this.playRangeSelect.setValue("");
          this.playRangeHintEl.textContent = `Fallback: ${range.startFrame + 1}–${range.endFrame + 1} (${frameCount}f)`;
        } else {
          this.playRangeSelect.setItems(items);
          this.playRangeSelect.setValue(settings.playRangeId ?? "");
          this.playRangeHintEl.textContent = `Frames ${range.startFrame + 1}–${range.endFrame + 1} (${frameCount}f)`;
        }
      }
    } else {
      this.playRangeSelect.close();
      this.playRangeHintEl.textContent =
        frameCount > 1
          ? `Frames ${range.startFrame + 1}–${range.endFrame + 1} (${frameCount}f)`
          : `Single frame (${range.startFrame + 1})`;
    }

    // Format
    for (const [fmt, btn] of this.formatButtons.entries()) {
      const isActive = fmt === settings.format;
      btn.classList.toggle("is-active", isActive);
      btn.setAttribute("aria-pressed", String(isActive));
    }
    this.scaleInput.value = String(settings.scale);
    this.pngSeqToggle.setChecked(settings.includePngSequence);

    const outW = rect.w * settings.scale;
    const outH = rect.h * settings.scale;

    // Format-specific cards
    const isSheet = settings.format === "spritesheet";
    const isGif = settings.format === "gif";
    const isWebp = settings.format === "webp";
    const isJpg = settings.format === "jpg";
    this.sheetCardEl.style.display = isSheet ? "flex" : "none";
    this.gifCardEl.style.display = isGif ? "flex" : "none";
    this.webpCardEl.style.display = isWebp ? "flex" : "none";
    this.jpgCardEl.style.display = isJpg ? "flex" : "none";

    if (isJpg) {
      const jpgTarget = this.resolveJpgFrameIndex(doc, range);
      this.playRangeHintEl.textContent =
        frameCount > 1
          ? jpgTarget.clamped
            ? `Static JPG: F${jpgTarget.frame + 1} (first in range)`
            : `Static JPG: F${jpgTarget.frame + 1} (playhead)`
          : `Single frame (${jpgTarget.frame + 1})`;
    }

    if (isSheet) {
      this.sheetModeToggle.setValue(settings.spriteLayout);
      const grid = resolveSpriteSheetGrid(
        settings.spriteLayout,
        frameCount,
        outW,
        outH,
        settings.spriteCols,
        settings.spriteRows,
        settings.spriteSpacing
      );
      this.colsInput.value = String(grid.cols);
      this.rowsInput.value = String(grid.rows);
      const isAuto = settings.spriteLayout === "auto";
      this.colsInput.disabled = isAuto;
      this.rowsInput.disabled = isAuto;
      this.colsFieldEl.classList.toggle("is-disabled", isAuto);
      this.rowsFieldEl.classList.toggle("is-disabled", isAuto);

      this.spacingInput.value = String(settings.spriteSpacing);
      this.suffixToggle.setChecked(settings.appendGridSuffix);

      const atlasW = grid.cols * outW + Math.max(0, grid.cols - 1) * settings.spriteSpacing;
      const atlasH = grid.rows * outH + Math.max(0, grid.rows - 1) * settings.spriteSpacing;
      this.renderSheetPreview(
        grid.cols,
        grid.rows,
        frameCount,
        outW,
        outH,
        settings.spriteSpacing,
        atlasW,
        atlasH
      );
      const fileName = settings.appendGridSuffix
        ? `${baseName}_${grid.cols}-${grid.rows}.png`
        : `${baseName}.png`;
      this.sheetHintEl.textContent = `${atlasW}×${atlasH} px · ${fileName}`;
    } else if (isGif) {
      const fps = Math.max(1, Math.round(settings.gifFps ?? doc.timeline?.fps ?? 12));
      this.fpsInput.value = String(fps);
      this.loopToggle.setValue(settings.gifLoop);
      this.transparentToggle.setChecked(settings.gifTransparent);
      const showBg = !settings.gifTransparent;
      this.gifBgRowEl.style.display = showBg ? "flex" : "none";
      const bgColor = settings.gifBgColor ?? 0xff000000;
      this.gifBgSwatchBtn.style.backgroundColor = packedToHex(bgColor);
      const durationSec = (frameCount / fps).toFixed(2);
      this.gifHintEl.textContent = `${outW}×${outH} px · ${durationSec}s · ${baseName}.gif`;
    } else if (isWebp) {
      const fps = Math.max(
        1,
        Math.round(settings.webpFps ?? settings.gifFps ?? doc.timeline?.fps ?? 12)
      );
      this.webpFpsInput.value = String(fps);
      const webpLoop = settings.webpLoop ?? "forever";
      this.webpLoopToggle.setValue(webpLoop);
      const webpTransparent = settings.webpTransparent !== false;
      this.webpTransparentToggle.setChecked(webpTransparent);
      this.webpBgRowEl.style.display = webpTransparent ? "none" : "flex";
      const bgColor = settings.webpBgColor ?? 0xff000000;
      this.webpBgSwatchBtn.style.backgroundColor = packedToHex(bgColor);
      const durationSec = (frameCount / fps).toFixed(2);
      this.webpHintEl.textContent =
        frameCount > 1
          ? `${outW}×${outH} px · Lossless · ${durationSec}s · ${baseName}.webp`
          : `${outW}×${outH} px · Lossless · ${baseName}.webp`;
    } else if (isJpg) {
      const quality = Math.max(1, Math.min(100, Math.round(settings.jpgQuality ?? 90)));
      this.jpgQualityInput.value = String(quality);
      this.jpgQualityRange.value = String(quality);
      const bgColor = settings.jpgBgColor ?? 0xffffffff;
      this.jpgBgSwatchBtn.style.backgroundColor = packedToHex(bgColor);
      const jpgTarget = this.resolveJpgFrameIndex(doc, range);
      this.jpgHintEl.textContent = `${outW}×${outH} px · F${jpgTarget.frame + 1} · Q${quality}% · ${baseName}.jpg`;
    }

    this.isSyncingInputs = false;
  }

  private renderSheetPreview(
    cols: number,
    rows: number,
    frameCount: number,
    frameW: number,
    frameH: number,
    spacing: number,
    atlasW: number,
    atlasH: number
  ): void {
    const totalCells = cols * rows;
    if (totalCells > 400) {
      this.sheetPreviewEl.innerHTML = `<span class="pryma-export-hint">${cols}×${rows} (${totalCells} cells)</span>`;
      return;
    }

    const ns = "http://www.w3.org/2000/svg";
    const svg = document.createElementNS(ns, "svg");
    svg.setAttribute("viewBox", `0 0 ${atlasW} ${atlasH}`);
    svg.setAttribute("preserveAspectRatio", "xMidYMid meet");
    svg.classList.add("pryma-export-sheet-svg");

    const bg = document.createElementNS(ns, "rect");
    bg.setAttribute("x", "0");
    bg.setAttribute("y", "0");
    bg.setAttribute("width", String(atlasW));
    bg.setAttribute("height", String(atlasH));
    bg.setAttribute("class", "pryma-export-sheet-bg");
    svg.appendChild(bg);

    for (let idx = 0; idx < totalCells; idx++) {
      const col = idx % cols;
      const row = Math.floor(idx / cols);
      const x = col * (frameW + spacing);
      const y = row * (frameH + spacing);

      const cell = document.createElementNS(ns, "rect");
      cell.setAttribute("x", String(x));
      cell.setAttribute("y", String(y));
      cell.setAttribute("width", String(frameW));
      cell.setAttribute("height", String(frameH));
      cell.setAttribute(
        "class",
        idx < frameCount
          ? "pryma-export-sheet-cell is-filled"
          : "pryma-export-sheet-cell is-empty"
      );
      svg.appendChild(cell);
    }

    this.sheetPreviewEl.innerHTML = "";
    this.sheetPreviewEl.appendChild(svg);
  }

  private createRevealButton(path: string): HTMLButtonElement {
    const btn = document.createElement("button");
    btn.type = "button";
    btn.className = "pryma-icon-btn pryma-export-reveal-btn";
    btn.title = "Reveal exported file in folder";
    setIcon(btn, "folder");
    btn.addEventListener("click", (e) => {
      e.stopPropagation();
      void invoke("reveal_in_file_manager", { path }).catch((err) => {
        const msg = err instanceof Error ? err.message : String(err);
        this.setStatus(`Failed to open folder: ${msg}`, true);
      });
    });
    return btn;
  }

  private resolveTargetBaseDir(doc: DocumentState): string | null {
    const filePath = this.hub.doc.getActiveFilePath();
    if (filePath) return getParentDirectory(filePath);
    return this.lastBaseDirByDocId.get(doc.id) ?? null;
  }

  private getExpectedPrimaryPath(
    doc: DocumentState,
    node: DocumentNode | null,
    baseDir: string
  ): string {
    const settings = this.getEffectiveSettings(doc, node);
    const baseName =
      sanitizeExportPathSegment(node ? node.name : doc.name) || "export";
    if (settings.format === "gif") {
      return joinExportPath(baseDir, settings.subfolder, `${baseName}.gif`);
    }
    if (settings.format === "webp") {
      return joinExportPath(baseDir, settings.subfolder, `${baseName}.webp`);
    }
    if (settings.format === "jpg") {
      return joinExportPath(baseDir, settings.subfolder, `${baseName}.jpg`);
    }
    const rect = resolveExportTargetRect(doc, node);
    const range = resolveExportFrameRange(doc, node, settings);
    const frameCount = Math.max(1, range.endFrame - range.startFrame + 1);
    const grid = resolveSpriteSheetGrid(
      settings.spriteLayout,
      frameCount,
      rect.w * settings.scale,
      rect.h * settings.scale,
      settings.spriteCols,
      settings.spriteRows,
      settings.spriteSpacing
    );
    const fileName = settings.appendGridSuffix
      ? `${baseName}_${grid.cols}-${grid.rows}.png`
      : `${baseName}.png`;
    return joinExportPath(baseDir, settings.subfolder, fileName);
  }

  private async refreshExportedPaths(): Promise<void> {
    if (!isTauriEnv() || !this.hub.doc.hasActiveDocument()) {
      this.existingExportPaths.clear();
      return;
    }
    const doc = this.hub.doc.getState();
    const baseDir = this.resolveTargetBaseDir(doc);
    if (!baseDir) {
      if (this.existingExportPaths.size > 0) {
        this.existingExportPaths.clear();
        this.render();
      }
      return;
    }

    const gen = ++this.probeGeneration;
    const tree = buildExportTree(doc.nodes);
    const zoneIds = collectOrderedZoneIds(tree);
    const nextMap = new Map<string, string>();

    const targets: Array<{ id: string; node: DocumentNode | null }> = zoneIds
      .map((id) => ({ id, node: this.hub.doc.findNode(id) }))
      .filter((t): t is { id: string; node: DocumentNode } => t.node !== null);
    targets.push({ id: FULL_CANVAS_ID, node: null });

    await Promise.all(
      targets.map(async ({ id, node }) => {
        const expectedPath = this.getExpectedPrimaryPath(doc, node, baseDir);
        try {
          const exists = await invoke<boolean>("path_exists", {
            path: expectedPath,
          });
          if (exists) {
            nextMap.set(id, expectedPath);
          }
        } catch {
          // Ignore probe errors silently.
        }
      })
    );

    if (gen !== this.probeGeneration) return;

    let changed = nextMap.size !== this.existingExportPaths.size;
    if (!changed) {
      for (const [k, v] of nextMap.entries()) {
        if (this.existingExportPaths.get(k) !== v) {
          changed = true;
          break;
        }
      }
    }
    this.existingExportPaths = nextMap;
    if (changed) {
      this.render();
    }
  }

  private setStatus(text: string, isError = false): void {
    this.statusEl.textContent = text;
    this.statusEl.classList.toggle("is-error", isError);
    if (this.statusTimer !== null) {
      window.clearTimeout(this.statusTimer);
      this.statusTimer = null;
    }
    if (!isError && text) {
      this.statusTimer = window.setTimeout(() => {
        this.statusEl.textContent = "";
        this.statusTimer = null;
      }, 3500);
    }
  }

  private async writeOutputFile(
    baseDir: string | null,
    subfolder: string,
    fileName: string,
    bytes: Uint8Array,
    mime: string
  ): Promise<void> {
    if (isTauriEnv() && baseDir) {
      const fullPath = joinExportPath(baseDir, subfolder, fileName);
      await invoke("write_binary_file", bytes, {
        headers: { "x-pryma-path": encodeURIComponent(fullPath) },
      });
      return;
    }
    triggerBrowserDownload(bytes, fileName, mime);
  }

  private async runExport(): Promise<void> {
    if (this.isExporting || !this.hub.doc.hasActiveDocument()) return;
    if (this.selectedIds.size === 0) return;

    const doc = this.hub.doc.getState();
    const docFilePath = this.hub.doc.getActiveFilePath();

    let baseDir: string | null = null;
    if (isTauriEnv()) {
      if (docFilePath) {
        baseDir = getParentDirectory(docFilePath);
      } else {
        const picked = await openDialog({
          directory: true,
          multiple: false,
          title: "Select Export Folder",
        });
        if (!picked || Array.isArray(picked)) {
          return;
        }
        baseDir = picked;
      }
      this.lastBaseDirByDocId.set(doc.id, baseDir);
    }

    this.isExporting = true;
    this.setStatus("");
    this.render();

    try {
      let exportedFiles = 0;
      const targets = [...this.selectedIds];

      for (const targetId of targets) {
        const isFull = targetId === FULL_CANVAS_ID;
        const node = isFull ? null : this.hub.doc.findNode(targetId);
        if (!isFull && (!node || !node.cropZone)) continue;

        const settings = this.getEffectiveSettings(doc, node);
        const baseName =
          sanitizeExportPathSegment(node ? node.name : doc.name) || "export";
        const range = resolveExportFrameRange(doc, node, settings);

        if (settings.format === "jpg") {
          const jpgTarget = this.resolveJpgFrameIndex(doc, range);
          const jpgFrames = renderExportFrames(doc, node, settings.scale, {
            startFrame: jpgTarget.frame,
            endFrame: jpgTarget.frame,
          });
          if (jpgFrames.length === 0) continue;
          const bytes = await encodeFrameJpg(jpgFrames[0], {
            quality: settings.jpgQuality ?? 90,
            bgColor: settings.jpgBgColor ?? 0xffffffff,
          });
          await this.writeOutputFile(
            baseDir,
            settings.subfolder,
            `${baseName}.jpg`,
            bytes,
            "image/jpeg"
          );
          exportedFiles += 1;
          if (settings.includePngSequence) {
            const seqFrames = renderExportFrames(doc, node, settings.scale, range);
            const seqSubfolder = normalizeExportSubfolder(
              settings.subfolder ? `${settings.subfolder}/${baseName}` : baseName
            );
            for (let i = 0; i < seqFrames.length; i++) {
              const seqBytes = await encodeFramePng(seqFrames[i]);
              const seqName = formatSequenceFileName(baseName, i, seqFrames.length);
              await this.writeOutputFile(
                baseDir,
                seqSubfolder,
                seqName,
                seqBytes,
                "image/png"
              );
              exportedFiles += 1;
            }
          }
          continue;
        }

        const frames = renderExportFrames(doc, node, settings.scale, range);
        if (frames.length === 0) continue;

        if (settings.format === "gif") {
          const fps = Math.max(
            1,
            Math.round(settings.gifFps ?? doc.timeline?.fps ?? 12)
          );
          const bytes = encodeGif(frames, {
            fps,
            loop: settings.gifLoop,
            transparent: settings.gifTransparent,
            bgColor: settings.gifBgColor ?? 0xff000000,
          });
          await this.writeOutputFile(
            baseDir,
            settings.subfolder,
            `${baseName}.gif`,
            bytes,
            "image/gif"
          );
          exportedFiles += 1;
        } else if (settings.format === "webp") {
          const fps = Math.max(
            1,
            Math.round(settings.webpFps ?? settings.gifFps ?? doc.timeline?.fps ?? 12)
          );
          const bytes = await encodeWebp(frames, {
            fps,
            loop: settings.webpLoop ?? "forever",
            transparent: settings.webpTransparent !== false,
            bgColor: settings.webpBgColor ?? 0xff000000,
          });
          await this.writeOutputFile(
            baseDir,
            settings.subfolder,
            `${baseName}.webp`,
            bytes,
            "image/webp"
          );
          exportedFiles += 1;
        } else {
          const sheet = await encodeSpriteSheetPng(frames, {
            mode: settings.spriteLayout,
            cols: settings.spriteCols,
            rows: settings.spriteRows,
            spacing: settings.spriteSpacing,
          });
          const fileName = settings.appendGridSuffix
            ? `${baseName}_${sheet.cols}-${sheet.rows}.png`
            : `${baseName}.png`;
          await this.writeOutputFile(
            baseDir,
            settings.subfolder,
            fileName,
            sheet.bytes,
            "image/png"
          );
          exportedFiles += 1;
        }

        if (settings.includePngSequence) {
          const seqSubfolder = normalizeExportSubfolder(
            settings.subfolder ? `${settings.subfolder}/${baseName}` : baseName
          );
          for (let i = 0; i < frames.length; i++) {
            const seqBytes = await encodeFramePng(frames[i]);
            const seqName = formatSequenceFileName(baseName, i, frames.length);
            await this.writeOutputFile(
              baseDir,
              seqSubfolder,
              seqName,
              seqBytes,
              "image/png"
            );
            exportedFiles += 1;
          }
        }
      }

      this.setStatus(
        exportedFiles === 1 ? "Exported 1 file" : `Exported ${exportedFiles} files`
      );
      void this.refreshExportedPaths();
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      this.setStatus(`Export failed: ${msg}`, true);
    } finally {
      this.isExporting = false;
      this.render();
    }
  }
}
