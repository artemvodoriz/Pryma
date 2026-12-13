import {
  formatHotkeyCombo,
  keyboardEventToCombo,
  type HotkeyActionDef,
  type HotkeyCategory,
} from "./HotkeysRegistry";
import type { PrymaHub } from "./Hub";
import { attachLabelScrub, createToggleSwitch } from "./uiWidgets";

export type SettingsTabId = "general" | "hotkeys" | "modules";

const STORAGE_LANG_KEY = "pryma:language";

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
  private contentEl!: HTMLElement;
  private readonly tabBtns = new Map<SettingsTabId, HTMLButtonElement>();
  private recordingActionId: string | null = null;
  private hotkeyFilter = "";
  private keyCaptureHandler: ((e: KeyboardEvent) => void) | null = null;
  private readonly unsubscribers: Array<() => void> = [];

  constructor(private readonly hub: PrymaHub) {}

  open(initialTab?: SettingsTabId): void {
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
      { id: "hotkeys", label: "Hotkeys" },
      { id: "modules", label: "Modules" },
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
      })
    );

    dialog.append(title, body, footer);
    overlay.appendChild(dialog);
    document.body.appendChild(overlay);
    this.overlayEl = overlay;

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
    } else if (this.activeTab === "hotkeys") {
      this.renderHotkeysTab();
    } else {
      this.renderModulesTab();
    }
  }

  private renderGeneralTab(): void {
    const block = document.createElement("div");
    block.className = "pryma-modal-field is-stacked";
    const header = document.createElement("span");
    header.textContent = "Interface";

    const row = document.createElement("label");
    row.className = "pryma-modal-field";
    const lbl = document.createElement("span");
    lbl.textContent = "Language";

    const select = document.createElement("select");
    select.className = "pryma-modal-input";
    const opt = document.createElement("option");
    opt.value = "en";
    opt.textContent = "English";
    select.appendChild(opt);
    select.value = this.hub.language;
    select.addEventListener("change", () => {
      if (select.value === "en") {
        this.hub.language = "en";
        try {
          localStorage.setItem(STORAGE_LANG_KEY, "en");
        } catch {
          // Ignore storage errors
        }
      }
    });

    row.append(lbl, select);
    block.append(header, row);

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
        ? 100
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
        this.hub.saveHistoryPrefs();
      },
    });
    savedRow.style.opacity = this.hub.saveHistoryInFile ? "1" : "0.5";

    historyBlock.append(historyHeader, maxRow, saveHistSwitch.row, savedRow);
    this.contentEl.append(block, historyBlock);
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
    renderGroup("External Modules", externalMods);
    renderGroup("Optional Modules", optionalMods);

    this.contentEl.appendChild(listWrap);
  }
}
