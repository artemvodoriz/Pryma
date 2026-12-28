import { invoke } from "@tauri-apps/api/core";
import { open as openDialog, save as saveDialog } from "@tauri-apps/plugin-dialog";
import pkg from "../../package.json";
import {
  formatHotkeyCombo,
  keyboardEventToCombo,
  STORAGE_HOTKEYS_KEY,
  type HotkeyActionDef,
  type HotkeyCategory,
} from "./HotkeysRegistry";
import type { PrymaHub } from "./Hub";
import {
  STORAGE_DELETED_MODULES_KEY,
  STORAGE_DISABLED_MODULES_KEY,
  STORAGE_ENABLED_MODULES_KEY,
} from "./ModuleRegistry";
import { STORAGE_RIGHT_DOCK_KEY } from "./RightDockManager";
import { STORAGE_SHOW_SYSTEM_FONTS_KEY } from "./fontRegistry";
import {
  getOnionSkinPrefs,
  getUiColors,
  ONION_SKIN_COLOR_PAIRS,
  setOnionSkinPrefs,
  STORAGE_ONION_SKIN_KEY,
  STORAGE_PRESSURE_PREFS_KEY,
  STORAGE_PREVIEW_PREFS_KEY,
  STORAGE_TIMELINE_HEIGHT_KEY,
  STORAGE_TIMELINE_TRACKS_WIDTH_KEY,
  type Handedness,
  type OnionSkinColorPreset,
  type OnionSkinRange,
  type UiColorScheme,
} from "./types";
import {
  attachFloatingWindowDrag,
  attachLabelScrub,
  createSelectDropdown,
  createToggleSwitch,
  hasBlockingModalOpen,
} from "./uiWidgets";

export type SettingsTabId = "general" | "animation" | "fonts" | "hotkeys" | "modules" | "about";

const STORAGE_LANG_KEY = "pryma:language";

const EXPORTABLE_SETTINGS_KEYS = [
  "pryma:language",
  "pryma:handedness",
  "pryma:color-scheme",
  "pryma:history-prefs",
  STORAGE_HOTKEYS_KEY,
  STORAGE_RIGHT_DOCK_KEY,
  STORAGE_DISABLED_MODULES_KEY,
  STORAGE_ENABLED_MODULES_KEY,
  STORAGE_DELETED_MODULES_KEY,
  "pryma:pasteboard-prefs",
  "pryma:updater-prefs",
  STORAGE_TIMELINE_HEIGHT_KEY,
  STORAGE_TIMELINE_TRACKS_WIDTH_KEY,
  STORAGE_ONION_SKIN_KEY,
  STORAGE_PRESSURE_PREFS_KEY,
  STORAGE_PREVIEW_PREFS_KEY,
  STORAGE_SHOW_SYSTEM_FONTS_KEY,
] as const;

const CATEGORY_ORDER: HotkeyCategory[] = [
  "Tools",
  "File",
  "Edit",
  "Layers",
  "Selection",
  "View",
  "Timeline",
];

/**
 * Application Settings modal with side tabs: General, Hotkeys, and Modules.
 */
export class SettingsModal {
  private overlayEl: HTMLElement | null = null;
  private activeTab: SettingsTabId = "general";
  private lastWindowPos: { left: number; top: number } | null = null;
  private contentEl!: HTMLElement;
  private readonly tabBtns = new Map<SettingsTabId, HTMLButtonElement>();
  private recordingActionId: string | null = null;
  private hotkeyFilter = "";
  private keyCaptureHandler: ((e: KeyboardEvent) => void) | null = null;
  private readonly unsubscribers: Array<() => void> = [];

  constructor(private readonly hub: PrymaHub) {}

  open(initialTab?: SettingsTabId): void {
    if (hasBlockingModalOpen()) return;
    if (initialTab) {
      this.activeTab = initialTab;
    }
    if (this.overlayEl) {
      this.switchTab(this.activeTab);
      return;
    }

    const overlay = document.createElement("div");
    overlay.className = "pryma-modal-overlay";

    const dialog = document.createElement("div");
    dialog.className = "pryma-modal pryma-settings-modal";

    const title = document.createElement("div");
    title.className = "pryma-modal-title";
    title.textContent = "Settings";

    const body = document.createElement("div");
    body.className = "pryma-settings-body";

    const sidebar = document.createElement("nav");
    sidebar.className = "pryma-settings-sidebar";

    const tabs: Array<{ id: SettingsTabId; label: string }> = [
      { id: "general", label: "General" },
      { id: "animation", label: "Animation" },
      { id: "fonts", label: "Fonts" },
      { id: "hotkeys", label: "Hotkeys" },
      { id: "modules", label: "Modules" },
      { id: "about", label: "About" },
    ];
    this.tabBtns.clear();
    for (const t of tabs) {
      const btn = document.createElement("button");
      btn.type = "button";
      btn.className = "pryma-settings-tab";
      btn.textContent = t.label;
      btn.addEventListener("click", () => this.switchTab(t.id));
      this.tabBtns.set(t.id, btn);
      sidebar.appendChild(btn);
    }

    this.contentEl = document.createElement("div");
    this.contentEl.className = "pryma-settings-content";

    body.append(sidebar, this.contentEl);

    const footer = document.createElement("div");
    footer.className = "pryma-modal-footer";
    const closeBtn = document.createElement("button");
    closeBtn.type = "button";
    closeBtn.className = "pryma-btn-compact is-active";
    closeBtn.textContent = "Close";
    closeBtn.addEventListener("click", () => this.close());
    footer.appendChild(closeBtn);

    overlay.addEventListener("click", (e) => {
      if (e.target === overlay) this.close();
    });

    const onEsc = (e: KeyboardEvent) => {
      if (e.key === "Escape" && !this.recordingActionId) {
        e.preventDefault();
        this.close();
      }
    };
    window.addEventListener("keydown", onEsc);
    this.unsubscribers.push(() => window.removeEventListener("keydown", onEsc));
    this.unsubscribers.push(
      this.hub.events.on("hotkeys:changed", () => {
        if (this.activeTab === "hotkeys") this.renderActiveTab();
      }),
      this.hub.events.on("modules:changed", () => {
        if (this.activeTab === "modules") this.renderActiveTab();
      }),
      this.hub.events.on("fonts:changed", () => {
        if (this.activeTab === "fonts") this.renderActiveTab();
      })
    );

    dialog.append(title, body, footer);
    overlay.appendChild(dialog);
    document.body.appendChild(overlay);
    this.overlayEl = overlay;
    attachFloatingWindowDrag(dialog, title, this.lastWindowPos, (pos) => {
      this.lastWindowPos = pos;
    });

    this.switchTab(this.activeTab);
  }

  close(): void {
    this.stopRecording();
    for (const unsub of this.unsubscribers) {
      unsub();
    }
    this.unsubscribers.length = 0;
    if (this.overlayEl) {
      this.overlayEl.remove();
      this.overlayEl = null;
    }
  }

  private switchTab(tab: SettingsTabId): void {
    this.stopRecording();
    this.activeTab = tab;
    for (const [id, btn] of this.tabBtns) {
      btn.classList.toggle("is-active", id === tab);
    }
    this.renderActiveTab();
  }

  private renderActiveTab(): void {
    if (!this.contentEl) return;
    this.contentEl.innerHTML = "";
    if (this.activeTab === "general") {
      this.renderGeneralTab();
    } else if (this.activeTab === "animation") {
      this.renderAnimationTab();
    } else if (this.activeTab === "fonts") {
      this.renderFontsTab();
    } else if (this.activeTab === "hotkeys") {
      this.renderHotkeysTab();
    } else if (this.activeTab === "modules") {
      this.renderModulesTab();
    } else {
      this.renderAboutTab();
    }
  }

  private renderFontsTab(): void {
    const customBlock = document.createElement("div");
    customBlock.className = "pryma-modal-field is-stacked";
    const customHeader = document.createElement("span");
    customHeader.textContent = "Custom Fonts";

    const customDesc = document.createElement("div");
    customDesc.className = "pryma-settings-desc";
    customDesc.textContent =
      "Import your own .ttf, .otf, .woff, or .woff2 fonts. Imported fonts appear separately from built-in pixel fonts and system fonts.";

    const actionRow = document.createElement("div");
    actionRow.className = "pryma-fonts-action-row";

    const importBtn = document.createElement("button");
    importBtn.type = "button";
    importBtn.className = "pryma-btn-compact is-active";
    importBtn.textContent = "Import Font…";

    const statusEl = document.createElement("span");
    statusEl.className = "pryma-settings-desc";

    const handleImport = async () => {
      statusEl.textContent = "";
      try {
        const isTauri =
          typeof window !== "undefined" && "__TAURI_INTERNALS__" in window;
        if (isTauri) {
          const picked = await openDialog({
            multiple: true,
            filters: [
              { name: "Fonts", extensions: ["ttf", "otf", "woff", "woff2"] },
            ],
          });
          if (!picked) return;
          const paths = Array.isArray(picked) ? picked : [picked];
          let count = 0;
          for (const filePath of paths) {
            const bytes = await invoke<ArrayBuffer>("read_pryma_file", {
              path: filePath,
            });
            const fileName =
              filePath.split(/[/\\]/).pop() ?? "custom-font.ttf";
            await this.hub.fonts.importUserFont(
              fileName,
              new Uint8Array(bytes)
            );
            count++;
          }
          if (count > 0) {
            statusEl.textContent = `Imported ${count} font${count > 1 ? "s" : ""}.`;
          }
          return;
        }

        const input = document.createElement("input");
        input.type = "file";
        input.accept = ".ttf,.otf,.woff,.woff2";
        input.multiple = true;
        input.addEventListener("change", async () => {
          const files = Array.from(input.files ?? []);
          if (files.length === 0) return;
          try {
            for (const file of files) {
              const buf = await file.arrayBuffer();
              await this.hub.fonts.importUserFont(
                file.name,
                new Uint8Array(buf)
              );
            }
            statusEl.textContent = `Imported ${files.length} font${files.length > 1 ? "s" : ""}.`;
          } catch (err) {
            statusEl.textContent =
              err instanceof Error ? err.message : "Failed to import font.";
          }
        });
        input.click();
      } catch (err) {
        statusEl.textContent =
          err instanceof Error ? err.message : "Failed to import font.";
      }
    };

    importBtn.addEventListener("click", () => {
      void handleImport();
    });

    actionRow.append(importBtn, statusEl);

    const userList = document.createElement("div");
    userList.className = "pryma-fonts-list";
    const userFonts = this.hub.fonts.getUserFonts();
    if (userFonts.length === 0) {
      const empty = document.createElement("div");
      empty.className = "pryma-settings-desc";
      empty.textContent = "No custom fonts imported yet.";
      userList.appendChild(empty);
    } else {
      for (const f of userFonts) {
        const row = document.createElement("div");
        row.className = "pryma-font-row";
        const info = document.createElement("div");
        info.className = "pryma-font-info";
        const nameEl = document.createElement("span");
        nameEl.className = "pryma-font-name";
        nameEl.textContent = f.name;
        const metaEl = document.createElement("span");
        metaEl.className = "pryma-font-meta";
        const kb = f.sizeBytes ? `${Math.max(1, Math.round(f.sizeBytes / 1024))} KB` : "";
        metaEl.textContent = [f.fileName ?? "", kb].filter(Boolean).join(" • ");
        info.append(nameEl, metaEl);

        const removeBtn = document.createElement("button");
        removeBtn.type = "button";
        removeBtn.className = "pryma-btn-compact";
        removeBtn.textContent = "Remove";
        removeBtn.addEventListener("click", () => {
          void this.hub.fonts.removeUserFont(f.id);
        });
        row.append(info, removeBtn);
        userList.appendChild(row);
      }
    }

    customBlock.append(customHeader, customDesc, actionRow, userList);

    const builtinBlock = document.createElement("div");
    builtinBlock.className = "pryma-modal-field is-stacked";
    const builtinHeader = document.createElement("span");
    builtinHeader.textContent = "Built-in Pixel Fonts (Open License)";

    const builtinList = document.createElement("div");
    builtinList.className = "pryma-fonts-list";
    for (const f of this.hub.fonts.getBuiltinFonts()) {
      const row = document.createElement("div");
      row.className = "pryma-font-row";
      const info = document.createElement("div");
      info.className = "pryma-font-info";
      const nameEl = document.createElement("span");
      nameEl.className = "pryma-font-name";
      nameEl.textContent = `${f.name} (${f.nativeSize}px)`;
      const metaEl = document.createElement("span");
      metaEl.className = "pryma-font-meta";
      metaEl.textContent = f.scripts;
      info.append(nameEl, metaEl);

      const badge = document.createElement("span");
      badge.className = "pryma-module-lock";
      badge.textContent = f.license;

      row.append(info, badge);
      builtinList.appendChild(row);
    }

    builtinBlock.append(builtinHeader, builtinList);

    const systemBlock = document.createElement("div");
    systemBlock.className = "pryma-modal-field is-stacked";
    const systemHeader = document.createElement("span");
    systemHeader.textContent = "System Fonts";

    const showSysRow = document.createElement("div");
    showSysRow.className = "pryma-modal-field";
    const showSysLbl = document.createElement("span");
    showSysLbl.textContent = "Show System Fonts";
    const showSysToggle = createToggleSwitch({
      label: "",
      checked: this.hub.fonts.getShowSystemFonts(),
      title: "Include OS-installed fonts in a separate System Fonts group",
      onChange: (checked) => {
        void this.hub.fonts.setShowSystemFonts(checked);
      },
    });
    showSysRow.append(showSysLbl, showSysToggle.row);

    const systemDesc = document.createElement("div");
    systemDesc.className = "pryma-settings-desc";
    const sysCount = this.hub.fonts.getSystemFonts().length;
    systemDesc.textContent = this.hub.fonts.getShowSystemFonts()
      ? `Shown separately in the Text font picker (${sysCount} OS font${sysCount === 1 ? "" : "s"} found). Non-pixel fonts may look rough at small sizes and may not match on other devices.`
      : "Disabled by default. Most OS fonts are not pixel-optimized and reduce .pryma portability across computers.";

    systemBlock.append(systemHeader, showSysRow, systemDesc);
    this.contentEl.append(customBlock, builtinBlock, systemBlock);
  }

  private renderGeneralTab(): void {
    const block = document.createElement("div");
    block.className = "pryma-modal-field is-stacked";
    const header = document.createElement("span");
    header.textContent = "Interface";

    const row = document.createElement("div");
    row.className = "pryma-modal-field";
    const lbl = document.createElement("span");
    lbl.textContent = "Language";

    const langDropdown = createSelectDropdown<"en">({
      items: [{ value: "en", label: "English" }],
      value: this.hub.language === "en" ? "en" : "en",
      className: "pryma-modal-input",
      title: "Language",
      onChange: (val) => {
        if (val === "en") {
          this.hub.language = "en";
          try {
            localStorage.setItem(STORAGE_LANG_KEY, "en");
          } catch {
            // Ignore storage errors
          }
        }
      },
    });

    row.append(lbl, langDropdown.element);

    const schemeRow = document.createElement("div");
    schemeRow.className = "pryma-modal-field";
    const schemeLbl = document.createElement("span");
    schemeLbl.textContent = "Color Scheme";

    const palettePreview = document.createElement("div");
    palettePreview.style.display = "grid";
    palettePreview.style.gridTemplateColumns = "repeat(7, 12px)";
    palettePreview.style.gap = "4px";
    palettePreview.style.alignSelf = "flex-end";
    palettePreview.style.marginTop = "4px";
    const renderPalettePreview = (scheme: UiColorScheme) => {
      palettePreview.innerHTML = "";
      for (const hex of getUiColors(scheme)) {
        const dot = document.createElement("span");
        dot.style.width = "12px";
        dot.style.height = "12px";
        dot.style.borderRadius = "3px";
        dot.style.backgroundColor = hex;
        dot.title = hex;
        palettePreview.appendChild(dot);
      }
    };
    renderPalettePreview(this.hub.colorScheme);

    const schemeDropdown = createSelectDropdown<UiColorScheme>({
      items: [
        { value: "pastel", label: "Pastel (Default)" },
        { value: "vivid", label: "Vivid" },
        { value: "acid", label: "Acid" },
      ],
      value: this.hub.colorScheme,
      className: "pryma-modal-input",
      title: "Color Scheme",
      onChange: (next) => {
        this.hub.setColorScheme(next);
        renderPalettePreview(next);
      },
    });

    schemeRow.append(schemeLbl, schemeDropdown.element);

    const handRow = document.createElement("div");
    handRow.className = "pryma-modal-field";
    const handLbl = document.createElement("span");
    handLbl.textContent = "Working Hand";

    const handDropdown = createSelectDropdown<Handedness>({
      items: [
        { value: "right", label: "Right-handed (Default)" },
        { value: "left", label: "Left-handed" },
      ],
      value: this.hub.handedness,
      className: "pryma-modal-input",
      title: "Working Hand",
      onChange: (next) => {
        this.hub.setHandedness(next);
      },
    });
    handRow.append(handLbl, handDropdown.element);

    block.append(header, row, handRow, schemeRow, palettePreview);

    const historyBlock = document.createElement("div");
    historyBlock.className = "pryma-modal-field is-stacked";
    const historyHeader = document.createElement("span");
    historyHeader.textContent = "History";

    const maxRow = document.createElement("label");
    maxRow.className = "pryma-modal-field";
    const maxLbl = document.createElement("span");
    maxLbl.textContent = "Max History Steps";
    const maxInput = document.createElement("input");
    maxInput.type = "number";
    maxInput.min = "10";
    maxInput.max = "500";
    maxInput.value = String(this.hub.maxHistorySteps);
    maxInput.className = "pryma-option-input";
    attachLabelScrub(maxLbl, maxInput, { dispatchChangeLive: true });
    maxInput.addEventListener("change", () => {
      const val = Number.parseInt(maxInput.value, 10);
      const clamped = Number.isNaN(val)
        ? 50
        : Math.max(10, Math.min(500, val));
      this.hub.maxHistorySteps = clamped;
      maxInput.value = String(clamped);
      this.hub.history.setMaxHistory(clamped);
      this.hub.saveHistoryPrefs();
    });
    maxRow.append(maxLbl, maxInput);

    const savedRow = document.createElement("label");
    savedRow.className = "pryma-modal-field";
    const savedLbl = document.createElement("span");
    savedLbl.textContent = "Saved States Limit";
    const savedInput = document.createElement("input");
    savedInput.type = "number";
    savedInput.min = "1";
    savedInput.max = "50";
    savedInput.value = String(this.hub.savedHistoryStates);
    savedInput.className = "pryma-option-input";
    savedInput.disabled = !this.hub.saveHistoryInFile;
    attachLabelScrub(savedLbl, savedInput, { dispatchChangeLive: true });
    savedInput.addEventListener("change", () => {
      const val = Number.parseInt(savedInput.value, 10);
      const clamped = Number.isNaN(val) ? 20 : Math.max(1, Math.min(50, val));
      this.hub.savedHistoryStates = clamped;
      savedInput.value = String(clamped);
      this.hub.history.setSerializedHistoryLimit(
        this.hub.saveHistoryInFile ? clamped : 0
      );
      this.hub.saveHistoryPrefs();
    });
    savedRow.append(savedLbl, savedInput);

    const saveHistSwitch = createToggleSwitch({
      label: "Save History After Closing File",
      checked: this.hub.saveHistoryInFile,
      title: "Persist recent history states inside .pryma project files after closing",
      onChange: (checked) => {
        this.hub.saveHistoryInFile = checked;
        savedInput.disabled = !checked;
        savedRow.style.opacity = checked ? "1" : "0.5";
        this.hub.history.setSerializedHistoryLimit(
          checked ? this.hub.savedHistoryStates : 0
        );
        this.hub.saveHistoryPrefs();
      },
    });
    savedRow.style.opacity = this.hub.saveHistoryInFile ? "1" : "0.5";

    historyBlock.append(historyHeader, maxRow, saveHistSwitch.row, savedRow);

    const backupBlock = document.createElement("div");
    backupBlock.className = "pryma-modal-field is-stacked";
    const backupHeader = document.createElement("span");
    backupHeader.textContent = "Settings Backup & Migration";

    const backupRow = document.createElement("div");
    backupRow.style.display = "flex";
    backupRow.style.gap = "8px";
    backupRow.style.alignItems = "center";

    const exportBtn = document.createElement("button");
    exportBtn.type = "button";
    exportBtn.className = "pryma-btn-compact";
    exportBtn.textContent = "Export Settings...";
    exportBtn.title = "Save all app preferences, hotkeys, and layout to a JSON file";

    const importBtn = document.createElement("button");
    importBtn.type = "button";
    importBtn.className = "pryma-btn-compact";
    importBtn.textContent = "Import Settings...";
    importBtn.title = "Load app preferences, hotkeys, and layout from a JSON file";

    const statusEl = document.createElement("span");
    statusEl.className = "pryma-settings-desc";

    exportBtn.addEventListener("click", () => {
      void this.exportSettingsFile(statusEl);
    });
    importBtn.addEventListener("click", () => {
      void this.importSettingsFile(statusEl);
    });

    backupRow.append(exportBtn, importBtn);
    backupBlock.append(backupHeader, backupRow, statusEl);

    this.contentEl.append(block, historyBlock, backupBlock);
  }

  private async exportSettingsFile(statusEl: HTMLElement): Promise<void> {
    const settings: Record<string, string> = {};
    for (const key of EXPORTABLE_SETTINGS_KEYS) {
      try {
        const val = localStorage.getItem(key);
        if (val !== null) settings[key] = val;
      } catch {
        // Ignore storage errors
      }
    }
    const payload = JSON.stringify(
      {
        app: "Pryma",
        version: 1,
        exportedAt: new Date().toISOString(),
        settings,
      },
      null,
      2
    );

    if (typeof window !== "undefined" && "__TAURI_INTERNALS__" in window) {
      try {
        const path = await saveDialog({
          defaultPath: "pryma-settings.json",
          filters: [{ name: "Pryma Settings", extensions: ["json"] }],
        });
        if (!path) return;
        const bytes = new TextEncoder().encode(payload);
        await invoke("write_pryma_file", bytes, {
          headers: { "x-pryma-path": encodeURIComponent(path) },
        });
        statusEl.textContent = "Settings exported.";
      } catch {
        statusEl.textContent = "Failed to export settings.";
      }
      return;
    }

    const blob = new Blob([payload], { type: "application/json" });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = "pryma-settings.json";
    a.click();
    URL.revokeObjectURL(url);
    statusEl.textContent = "Settings exported.";
  }

  private async importSettingsFile(statusEl: HTMLElement): Promise<void> {
    let rawText: string | null = null;

    if (typeof window !== "undefined" && "__TAURI_INTERNALS__" in window) {
      try {
        const selected = await openDialog({
          multiple: false,
          filters: [{ name: "Pryma Settings", extensions: ["json"] }],
        });
        const path = typeof selected === "string" ? selected : null;
        if (!path) return;
        const bytes = await invoke<ArrayBuffer>("read_pryma_file", { path });
        rawText = new TextDecoder().decode(new Uint8Array(bytes));
      } catch {
        statusEl.textContent = "Failed to read settings file.";
        return;
      }
    } else {
      rawText = await new Promise<string | null>((resolve) => {
        const input = document.createElement("input");
        input.type = "file";
        input.accept = ".json,application/json";
        input.onchange = () => {
          const file = input.files?.[0];
          if (!file) {
            resolve(null);
            return;
          }
          void file.text().then(resolve, () => resolve(null));
        };
        input.click();
      });
      if (!rawText) return;
    }

    try {
      const parsed = JSON.parse(rawText) as {
        app?: string;
        settings?: Record<string, unknown>;
      };
      if (parsed?.app !== "Pryma" || !parsed.settings || typeof parsed.settings !== "object") {
        statusEl.textContent = "Invalid Pryma settings file.";
        return;
      }
      const allowed = new Set<string>(EXPORTABLE_SETTINGS_KEYS);
      for (const [key, val] of Object.entries(parsed.settings)) {
        if (allowed.has(key) && typeof val === "string") {
          localStorage.setItem(key, val);
        }
      }

      const nextScheme = localStorage.getItem("pryma:color-scheme");
      this.hub.setColorScheme(
        nextScheme === "vivid" || nextScheme === "acid" ? nextScheme : "pastel"
      );
      const nextHand = localStorage.getItem("pryma:handedness");
      this.hub.setHandedness(nextHand === "left" ? "left" : "right");
      this.hub.events.emit("settings:onion-skin-changed", getOnionSkinPrefs());

      const hasDirty = this.hub.doc.getTabs().some((t) => t.dirty);
      if (!hasDirty) {
        window.location.reload();
        return;
      }
      statusEl.textContent =
        "Settings imported. Restart Pryma to apply dock & module layout.";
    } catch {
      statusEl.textContent = "Invalid JSON settings file.";
    }
  }

  private renderAnimationTab(): void {
    const current = getOnionSkinPrefs();

    const updatePrefs = (
      patch: Partial<{ range: OnionSkinRange; colors: OnionSkinColorPreset }>
    ) => {
      const next = { ...getOnionSkinPrefs(), ...patch };
      setOnionSkinPrefs(next);
      this.hub.events.emit("settings:onion-skin-changed", next);
    };

    const block = document.createElement("div");
    block.className = "pryma-modal-field is-stacked";
    const header = document.createElement("span");
    header.textContent = "Onion Skin";

    const rangeRow = document.createElement("div");
    rangeRow.className = "pryma-modal-field";
    const rangeLbl = document.createElement("span");
    rangeLbl.textContent = "Frames Before & After";
    const rangeDropdown = createSelectDropdown<`${OnionSkinRange}`>({
      items: ([1, 2, 3] as const).map((frames) => ({
        value: String(frames) as `${OnionSkinRange}`,
        label: `${frames} ${frames === 1 ? "Frame" : "Frames"}`,
      })),
      value: String(current.range) as `${OnionSkinRange}`,
      className: "pryma-modal-input",
      title: "Frames Before & After",
      onChange: (val) => {
        const v = Number.parseInt(val, 10);
        const nextRange: OnionSkinRange = v === 3 ? 3 : v === 2 ? 2 : 1;
        updatePrefs({ range: nextRange });
      },
    });
    rangeRow.append(rangeLbl, rangeDropdown.element);

    const colorRow = document.createElement("div");
    colorRow.className = "pryma-modal-field";
    const colorLbl = document.createElement("span");
    colorLbl.textContent = "Onion Skin Colors";

    const colorPreview = document.createElement("div");
    colorPreview.style.display = "grid";
    colorPreview.style.gridTemplateColumns = "repeat(2, 12px)";
    colorPreview.style.gap = "4px";
    colorPreview.style.alignSelf = "flex-end";
    colorPreview.style.marginTop = "4px";

    const renderColorPreview = (preset: OnionSkinColorPreset) => {
      colorPreview.innerHTML = "";
      const pair = ONION_SKIN_COLOR_PAIRS[preset];
      for (const [label, [r, g, b]] of [
        ["Previous frames", pair.prev],
        ["Next frames", pair.next],
      ] as const) {
        const dot = document.createElement("span");
        dot.style.width = "12px";
        dot.style.height = "12px";
        dot.style.borderRadius = "3px";
        dot.style.backgroundColor = `rgb(${r}, ${g}, ${b})`;
        dot.title = label;
        colorPreview.appendChild(dot);
      }
    };
    renderColorPreview(current.colors);

    const colorDropdown = createSelectDropdown<OnionSkinColorPreset>({
      items: (["red-blue", "green-orange", "yellow-purple"] as const).map(
        (preset) => ({
          value: preset,
          label: ONION_SKIN_COLOR_PAIRS[preset].label,
        })
      ),
      value: current.colors,
      className: "pryma-modal-input",
      title: "Onion Skin Colors",
      onChange: (nextPreset) => {
        updatePrefs({ colors: nextPreset });
        renderColorPreview(nextPreset);
      },
    });

    colorRow.append(colorLbl, colorDropdown.element);
    block.append(header, rangeRow, colorRow, colorPreview);
    this.contentEl!.append(block);
  }

  private renderHotkeysTab(): void {
    const topBar = document.createElement("div");
    topBar.className = "pryma-settings-toolbar";

    const search = document.createElement("input");
    search.type = "search";
    search.placeholder = "Filter actions or shortcuts...";
    search.value = this.hotkeyFilter;
    search.className = "pryma-modal-input pryma-settings-search";
    search.addEventListener("input", () => {
      this.hotkeyFilter = search.value.trim().toLowerCase();
      this.renderHotkeysList(listWrap);
    });

    const resetAllBtn = document.createElement("button");
    resetAllBtn.type = "button";
    resetAllBtn.className = "pryma-btn-compact";
    resetAllBtn.textContent = "Reset All";
    resetAllBtn.addEventListener("click", () => {
      this.stopRecording();
      this.hub.hotkeys.resetAll();
    });

    topBar.append(search, resetAllBtn);

    const listWrap = document.createElement("div");
    listWrap.className = "pryma-settings-scroll";

    this.contentEl.append(topBar, listWrap);
    this.renderHotkeysList(listWrap);
  }

  private renderHotkeysList(container: HTMLElement): void {
    container.innerHTML = "";
    const actions = this.hub.hotkeys.getActions();
    const rowById = new Map<string, HTMLElement>();

    for (const cat of CATEGORY_ORDER) {
      const items = actions.filter((a) => {
        if (a.category !== cat) return false;
        if (!this.hotkeyFilter) return true;
        const comboLabel = formatHotkeyCombo(this.hub.hotkeys.getCombo(a.id)).toLowerCase();
        return (
          a.label.toLowerCase().includes(this.hotkeyFilter) ||
          cat.toLowerCase().includes(this.hotkeyFilter) ||
          comboLabel.includes(this.hotkeyFilter)
        );
      });
      if (items.length === 0) continue;

      const group = document.createElement("div");
      group.className = "pryma-modal-field is-stacked";
      const header = document.createElement("span");
      header.textContent = cat;
      group.appendChild(header);

      for (const def of items) {
        const row = this.createHotkeyRow(def, rowById);
        rowById.set(def.id, row);
        group.appendChild(row);
      }

      container.appendChild(group);
    }
  }

  private createHotkeyRow(
    def: HotkeyActionDef,
    rowById: Map<string, HTMLElement>
  ): HTMLElement {
    const wrapper = document.createElement("div");
    wrapper.className = "pryma-hotkey-item";

    const row = document.createElement("div");
    row.className = "pryma-hotkey-row";

    const label = document.createElement("span");
    label.className = "pryma-hotkey-label";
    label.textContent = def.label;

    const controls = document.createElement("div");
    controls.className = "pryma-hotkey-controls";

    const conflicts = this.hub.hotkeys.getConflictsFor(def.id);
    if (conflicts.length > 0) {
      const warn = document.createElement("span");
      warn.className = "pryma-hotkey-warn-icon";
      warn.textContent = "⚠";
      warn.title = "Shortcut conflict detected";
      controls.appendChild(warn);
    }

    const comboBtn = document.createElement("button");
    comboBtn.type = "button";
    comboBtn.className = "pryma-btn-compact pryma-hotkey-btn";
    const isRecording = this.recordingActionId === def.id;
    const combo = this.hub.hotkeys.getCombo(def.id);
    comboBtn.textContent = isRecording
      ? "Press key..."
      : formatHotkeyCombo(combo);
    comboBtn.classList.toggle("is-active", isRecording);
    comboBtn.classList.toggle("is-empty", !combo && !isRecording);
    comboBtn.addEventListener("click", () => {
      if (this.recordingActionId === def.id) {
        this.stopRecording();
        this.renderActiveTab();
      } else {
        this.startRecording(def.id);
      }
    });
    controls.appendChild(comboBtn);

    if (this.hub.hotkeys.isModified(def.id)) {
      const resetBtn = document.createElement("button");
      resetBtn.type = "button";
      resetBtn.className = "pryma-btn-compact";
      resetBtn.textContent = "↺";
      resetBtn.title = `Reset to default (${formatHotkeyCombo(def.defaultCombo)})`;
      resetBtn.addEventListener("click", () => {
        this.stopRecording();
        this.hub.hotkeys.resetAction(def.id);
      });
      controls.appendChild(resetBtn);
    }

    row.append(label, controls);
    wrapper.appendChild(row);

    if (conflicts.length > 0) {
      const conflictBar = document.createElement("div");
      conflictBar.className = "pryma-hotkey-conflict";

      const firstConflictId = conflicts[0];
      const firstConflictDef = this.hub.hotkeys
        .getActions()
        .find((a) => a.id === firstConflictId);

      const msg = document.createElement("span");
      msg.textContent = `Conflicts with "${firstConflictDef?.label ?? firstConflictId}"`;

      const actionsWrap = document.createElement("div");
      actionsWrap.className = "pryma-hotkey-conflict-actions";

      const keepBtn = document.createElement("button");
      keepBtn.type = "button";
      keepBtn.className = "pryma-btn-compact";
      keepBtn.textContent = "Keep here";
      keepBtn.title =
        "Keep shortcut on this action and restore or unassign the conflicting one";
      keepBtn.addEventListener("click", () => {
        this.hub.hotkeys.keepComboHere(def.id);
      });

      const cancelBtn = document.createElement("button");
      cancelBtn.type = "button";
      cancelBtn.className = "pryma-btn-compact";
      cancelBtn.textContent = "Cancel";
      cancelBtn.title = "Revert shortcut on this action";
      cancelBtn.addEventListener("click", () => {
        if (this.hub.hotkeys.isModified(def.id)) {
          this.hub.hotkeys.resetAction(def.id);
        } else {
          this.hub.hotkeys.setCombo(def.id, "");
        }
      });

      const gotoBtn = document.createElement("button");
      gotoBtn.type = "button";
      gotoBtn.className = "pryma-btn-compact";
      gotoBtn.textContent = "Go to conflict";
      gotoBtn.title = "Jump to conflicting action";
      gotoBtn.addEventListener("click", () => {
        const targetEl = rowById.get(firstConflictId);
        if (targetEl) {
          targetEl.scrollIntoView({ behavior: "smooth", block: "center" });
          targetEl.classList.remove("is-flash");
          void targetEl.offsetWidth;
          targetEl.classList.add("is-flash");
        }
      });

      actionsWrap.append(keepBtn, cancelBtn, gotoBtn);
      conflictBar.append(msg, actionsWrap);
      wrapper.appendChild(conflictBar);
    }

    return wrapper;
  }

  private startRecording(actionId: string): void {
    this.stopRecording();
    this.recordingActionId = actionId;
    this.renderActiveTab();

    const handler = (e: KeyboardEvent) => {
      e.preventDefault();
      e.stopPropagation();

      if (e.key === "Escape") {
        this.stopRecording();
        this.renderActiveTab();
        return;
      }

      if (
        (e.key === "Backspace" || e.key === "Delete") &&
        !e.metaKey &&
        !e.ctrlKey &&
        !e.altKey &&
        !e.shiftKey
      ) {
        this.stopRecording();
        this.hub.hotkeys.setCombo(actionId, "");
        return;
      }

      const combo = keyboardEventToCombo(e);
      if (!combo) return;

      this.stopRecording();
      this.hub.hotkeys.setCombo(actionId, combo);
    };

    this.keyCaptureHandler = handler;
    window.addEventListener("keydown", handler, true);
  }

  private stopRecording(): void {
    if (this.keyCaptureHandler) {
      window.removeEventListener("keydown", this.keyCaptureHandler, true);
      this.keyCaptureHandler = null;
    }
    this.recordingActionId = null;
  }

  private renderModulesTab(): void {
    const listWrap = document.createElement("div");
    listWrap.className = "pryma-settings-scroll";

    const modules = this.hub.registry.getModulesInfo();

    const optionalMods = modules.filter((m) => !m.locked && m.builtin);
    const externalMods = modules.filter((m) => !m.builtin);
    const coreMods = modules.filter((m) => m.locked);

    const renderGroup = (heading: string, items: typeof modules) => {
      if (items.length === 0) return;
      const group = document.createElement("div");
      group.className = "pryma-modal-field is-stacked";
      const header = document.createElement("span");
      header.textContent = heading;
      group.appendChild(header);

      for (const mod of items) {
        const card = document.createElement("div");
        card.className = "pryma-module-row";

        const info = document.createElement("div");
        info.className = "pryma-module-info";

        const nameLine = document.createElement("div");
        nameLine.className = "pryma-module-name";
        nameLine.textContent = mod.name;

        const idBadge = document.createElement("span");
        idBadge.className = "pryma-module-id";
        idBadge.textContent = mod.id;
        nameLine.appendChild(idBadge);

        const desc = document.createElement("div");
        desc.className = "pryma-module-desc";
        desc.textContent = mod.description;

        info.append(nameLine, desc);

        const actions = document.createElement("div");
        actions.className = "pryma-module-actions";

        if (mod.locked) {
          const lockBadge = document.createElement("span");
          lockBadge.className = "pryma-module-lock";
          lockBadge.textContent = "Core";
          lockBadge.title = "Core module cannot be disabled or removed";
          actions.appendChild(lockBadge);
        } else {
          const sw = createToggleSwitch({
            label: "",
            checked: mod.enabled,
            title: mod.enabled ? "Disable module" : "Enable module",
            onChange: (checked) => {
              void this.hub.registry.setModuleEnabled(this.hub, mod.id, checked);
            },
          });
          actions.appendChild(sw.row);

          if (!mod.builtin) {
            const delBtn = document.createElement("button");
            delBtn.type = "button";
            delBtn.className = "pryma-btn-compact pryma-module-delete-btn";
            delBtn.textContent = "Delete";
            delBtn.title = "Remove external module";
            delBtn.addEventListener("click", () => {
              this.hub.registry.removeExternalModule(this.hub, mod.id);
            });
            actions.appendChild(delBtn);
          }
        }

        card.append(info, actions);
        group.appendChild(card);
      }

      listWrap.appendChild(group);
    };

    renderGroup("Core Modules", coreMods);
    renderGroup("Optional Modules", optionalMods);
    renderGroup("External Modules", externalMods);

    this.contentEl.appendChild(listWrap);
  }

  private renderAboutTab(): void {
    const wrap = document.createElement("div");
    wrap.className = "pryma-settings-scroll pryma-about-wrap";

    const hero = document.createElement("div");
    hero.className = "pryma-modal-field is-stacked";

    const heroTitle = document.createElement("span");
    heroTitle.textContent = "Pryma";

    const versionLine = document.createElement("div");
    versionLine.className = "pryma-about-version";
    versionLine.textContent = `Version ${pkg.version}  •  GPL-3.0-only + Plugin Exception`;

    const descLine = document.createElement("div");
    descLine.className = "pryma-settings-desc";
    descLine.textContent =
      "Lightweight, modular pixel-art and frame-by-frame animation editor built with TypeScript and Tauri.";

    const copyLine = document.createElement("div");
    copyLine.className = "pryma-settings-desc";
    copyLine.textContent = "Copyright © 2026 Artem Vodoriz";

    const linksRow = document.createElement("div");
    linksRow.className = "pryma-about-actions";

    const repoBtn = document.createElement("button");
    repoBtn.type = "button";
    repoBtn.className = "pryma-btn-compact";
    repoBtn.textContent = "GitHub Repository";
    repoBtn.addEventListener("click", () => {
      this.hub.openExternalUrl("https://github.com/artemvodoriz/Pryma");
    });

    const licenseBtn = document.createElement("button");
    licenseBtn.type = "button";
    licenseBtn.className = "pryma-btn-compact";
    licenseBtn.textContent = "GPL-3.0 License";
    licenseBtn.addEventListener("click", () => {
      this.hub.openExternalUrl(
        "https://github.com/artemvodoriz/Pryma/blob/main/LICENSE"
      );
    });

    const exceptionBtn = document.createElement("button");
    exceptionBtn.type = "button";
    exceptionBtn.className = "pryma-btn-compact";
    exceptionBtn.textContent = "Plugin Exception";
    exceptionBtn.addEventListener("click", () => {
      this.hub.openExternalUrl(
        "https://github.com/artemvodoriz/Pryma/blob/main/LICENSE-EXCEPTION"
      );
    });

    const checkBtn = document.createElement("button");
    checkBtn.type = "button";
    checkBtn.className = "pryma-btn-compact is-active";
    checkBtn.textContent = "Check for Updates";
    checkBtn.addEventListener("click", () => {
      this.hub.events.emit("updates:check-request", {
        silent: false,
        openModalIfFound: true,
      });
    });

    linksRow.append(checkBtn, repoBtn, licenseBtn, exceptionBtn);

    const statusLine = document.createElement("div");
    statusLine.className = "pryma-settings-desc";
    statusLine.textContent = "Checks GitHub Releases and registered module sources.";

    const unsubUpdates = this.hub.events.on("updates:changed", (state) => {
      if (!wrap.isConnected) return;
      checkBtn.disabled = state.checking;
      if (state.checking) {
        statusLine.textContent = "Checking for updates...";
      } else if (state.lastError) {
        statusLine.textContent = `Update check error: ${state.lastError}`;
      } else if (state.available.length > 0) {
        const names = state.available
          .map((u) => `${u.provider.name} v${u.info.version}`)
          .join(", ");
        statusLine.textContent = `Update available: ${names}`;
      } else if (state.lastCheckedAt !== null) {
        statusLine.textContent = "You are up to date.";
      }
    });
    this.unsubscribers.push(unsubUpdates);

    hero.append(heroTitle, versionLine, descLine, copyLine, linksRow, statusLine);

    const noticesBlock = document.createElement("div");
    noticesBlock.className = "pryma-modal-field is-stacked";
    const noticesTitle = document.createElement("span");
    noticesTitle.textContent = "Open Source & Third-Party Notices";

    const noticesIntro = document.createElement("div");
    noticesIntro.className = "pryma-settings-desc";
    noticesIntro.textContent =
      "Artwork you create with Pryma belongs entirely to you. Pryma core and forks remain GPL-3.0-only; independent external plugins may use any license (including closed-source or commercial) under LICENSE-EXCEPTION.";

    const items: Array<{ name: string; license: string; url: string }> = [
      {
        name: "Tabler Icons (Paweł Kuna)",
        license: "MIT",
        url: "https://github.com/tabler/tabler-icons",
      },
      {
        name: "Bundled Pixel Fonts (Fusion Pixel, Press Start 2P, Tiny5)",
        license: "SIL OFL 1.1",
        url: "https://github.com/artemvodoriz/Pryma/blob/main/THIRD_PARTY_NOTICES.md",
      },
      {
        name: "Tauri v2 & Plugins",
        license: "Apache-2.0 OR MIT",
        url: "https://github.com/tauri-apps/tauri",
      },
      {
        name: "TypeScript",
        license: "Apache-2.0",
        url: "https://github.com/microsoft/TypeScript",
      },
      {
        name: "Vite",
        license: "MIT",
        url: "https://github.com/vitejs/vite",
      },
      {
        name: "Rust Crates (serde, log, etc.)",
        license: "GPL-3.0-compatible",
        url: "https://github.com/artemvodoriz/Pryma/blob/main/THIRD_PARTY_NOTICES.md",
      },
    ];

    const list = document.createElement("div");
    list.className = "pryma-about-licenses";
    for (const item of items) {
      const row = document.createElement("div");
      row.className = "pryma-about-license-row";

      const nameBtn = document.createElement("button");
      nameBtn.type = "button";
      nameBtn.className = "pryma-about-link";
      nameBtn.textContent = item.name;
      nameBtn.addEventListener("click", () => {
        this.hub.openExternalUrl(item.url);
      });

      const badge = document.createElement("span");
      badge.className = "pryma-module-lock";
      badge.textContent = item.license;

      row.append(nameBtn, badge);
      list.appendChild(row);
    }

    const fullNoticesBtn = document.createElement("button");
    fullNoticesBtn.type = "button";
    fullNoticesBtn.className = "pryma-btn-compact";
    fullNoticesBtn.style.alignSelf = "flex-start";
    fullNoticesBtn.textContent = "View Full THIRD_PARTY_NOTICES.md";
    fullNoticesBtn.addEventListener("click", () => {
      this.hub.openExternalUrl(
        "https://github.com/artemvodoriz/Pryma/blob/main/THIRD_PARTY_NOTICES.md"
      );
    });

    noticesBlock.append(noticesTitle, noticesIntro, list, fullNoticesBtn);

    wrap.append(hero, noticesBlock);
    this.contentEl.appendChild(wrap);
  }
}
