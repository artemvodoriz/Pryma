import { invoke } from "@tauri-apps/api/core";
import { AppShell } from "./AppShell";
import { CommandManager } from "./CommandManager";
import { applyCursorPreset } from "./cursors";
import { DocumentStore } from "./DocumentStore";
import { EventBus } from "./EventBus";
import { HotkeysRegistry, formatHotkeyCombo } from "./HotkeysRegistry";
import { refreshMountedIcons, setActiveIconSet } from "./icons";
import { ModuleRegistry, type ModuleConfig } from "./ModuleRegistry";
import { SettingsModal } from "./SettingsModal";
import {
  setUiColorScheme,
  type DocumentNode,
  type Handedness,
  type IconSet,
  type LayerBadgeContributor,
  type LayerContextMenuContributor,
  type LayerContextSubmenu,
  type LayoutSlots,
  type UiColorScheme,
} from "./types";

/**
 * Central Hub connecting all decoupled modules in Pryma.
 */
export class PrymaHub {
  readonly events: EventBus;
  readonly hotkeys: HotkeysRegistry;
  readonly doc: DocumentStore;
  readonly history: CommandManager;
  readonly registry: ModuleRegistry;
  readonly shell: AppShell;
  readonly settings: SettingsModal;
  readonly ui: LayoutSlots;

  /** Active UI language code. */
  language: "en" = "en";

  /** Active UI color scheme ("pastel" by default, or "vivid"). */
  colorScheme: UiColorScheme = "pastel";

  /** Active user handedness ("right" by default, or "left"). */
  handedness: Handedness = "right";

  /** Active icon & cursor preset ("tabler" by default, or "phosphor"). */
  iconSet: IconSet = "tabler";

  /** Maximum in-memory history steps (default 100). */
  maxHistorySteps = 100;

  /** Whether to persist recent history states inside .pryma files. */
  saveHistoryInFile = true;

  /** Maximum number of history states saved per .pryma file (1..50, default 20). */
  savedHistoryStates = 20;

  /** Whether drawing tools are allowed to paint into off-canvas overscan. */
  drawOffCanvas = false;

  /** Timestamp until which the pasteboard context menu should be suppressed. */
  suppressPasteboardMenuUntil = 0;

  /** When true, a modal/floating editor (e.g. Levels) owns Cmd+Z / Cmd+Shift+Z locally. */
  isGlobalHistoryLocked = false;

  private readonly layerBadgeContributors = new Set<LayerBadgeContributor>();
  private readonly layerMenuContributors = new Set<LayerContextMenuContributor>();

  constructor(root: HTMLElement) {
    this.loadHistoryPrefs();
    this.loadColorScheme();
    this.loadHandedness();
    this.loadIconSet();
    this.events = new EventBus();
    this.hotkeys = new HotkeysRegistry(this.events);
    this.history = new CommandManager(this.events, this.maxHistorySteps);
    this.doc = new DocumentStore(this.events, this.history);
    this.registry = new ModuleRegistry();
    this.shell = new AppShell(root, this.events, this.doc);
    this.ui = this.shell.slots;
    this.settings = new SettingsModal(this);
    this.mountPrymaMenu();
  }

  private mountPrymaMenu(): void {
    const wrap = document.createElement("div");
    wrap.className = "pryma-menubar-item";

    const btn = document.createElement("button");
    btn.type = "button";
    btn.className = "pryma-menubar-btn pryma-menubar-brand";
    btn.textContent = "Pryma";

    const dropdown = document.createElement("div");
    dropdown.className = "pryma-menubar-dropdown";

    const menuCtrl = this.ui.registerMenuDropdown(btn, dropdown);

    const settingsBtn = document.createElement("button");
    settingsBtn.type = "button";
    settingsBtn.className = "pryma-menubar-option";
    const lbl = document.createElement("span");
    lbl.textContent = "Settings...";
    const sc = document.createElement("span");
    sc.className = "pryma-menubar-shortcut";
    const syncShortcut = () => {
      sc.textContent = formatHotkeyCombo(this.hotkeys.getCombo("app.settings"));
    };
    syncShortcut();
    this.events.on("hotkeys:changed", syncShortcut);
    settingsBtn.append(lbl, sc);

    settingsBtn.addEventListener("click", () => {
      menuCtrl.setOpen(false);
      this.settings.open();
    });

    const sep = document.createElement("div");
    sep.className = "pryma-menubar-sep";

    const quitBtn = document.createElement("button");
    quitBtn.type = "button";
    quitBtn.className = "pryma-menubar-option";
    const quitLbl = document.createElement("span");
    quitLbl.textContent = "Quit Pryma";
    const quitSc = document.createElement("span");
    quitSc.className = "pryma-menubar-shortcut";
    quitSc.textContent = formatHotkeyCombo("Mod+KeyQ");
    quitBtn.append(quitLbl, quitSc);
    quitBtn.addEventListener("click", () => {
      menuCtrl.setOpen(false);
      this.quitApp();
    });

    dropdown.append(settingsBtn, sep, quitBtn);

    window.addEventListener("keydown", (e) => {
      const target = e.target;
      if (
        target instanceof HTMLElement &&
        (target.tagName === "INPUT" ||
          target.tagName === "TEXTAREA" ||
          target.isContentEditable)
      ) {
        return;
      }
      if (this.hotkeys.matches(e, "app.settings")) {
        e.preventDefault();
        menuCtrl.setOpen(false);
        this.settings.open();
      }
    });

    this.events.on("settings:open", ({ tab }) => {
      this.settings.open(tab);
    });

    wrap.append(btn, dropdown);
    this.ui.menuBar.prepend(wrap);
  }

  private quitApp(): void {
    if (typeof window !== "undefined" && "__TAURI_INTERNALS__" in window) {
      void invoke("quit_app");
      return;
    }
    window.close();
  }

  setColorScheme(scheme: UiColorScheme): void {
    this.colorScheme =
      scheme === "vivid" || scheme === "acid" ? scheme : "pastel";
    setUiColorScheme(this.colorScheme);
    try {
      localStorage.setItem("pryma:color-scheme", this.colorScheme);
    } catch {
      // Ignore storage errors
    }
    this.events.emit("settings:color-scheme-changed", { scheme: this.colorScheme });
  }

  private loadColorScheme(): void {
    try {
      const raw = localStorage.getItem("pryma:color-scheme");
      this.colorScheme =
        raw === "vivid" || raw === "acid" ? raw : "pastel";
    } catch {
      this.colorScheme = "pastel";
    }
    setUiColorScheme(this.colorScheme);
  }

  setHandedness(handedness: Handedness): void {
    this.handedness = handedness === "left" ? "left" : "right";
    try {
      localStorage.setItem("pryma:handedness", this.handedness);
    } catch {
      // Ignore storage errors
    }
    this.events.emit("settings:handedness-changed", {
      handedness: this.handedness,
    });
  }

  private loadHandedness(): void {
    try {
      const raw = localStorage.getItem("pryma:handedness");
      this.handedness = raw === "left" ? "left" : "right";
    } catch {
      this.handedness = "right";
    }
  }

  setIconSet(iconSet: IconSet): void {
    this.iconSet = iconSet === "phosphor" ? "phosphor" : "tabler";
    try {
      localStorage.setItem("pryma:icon-set", this.iconSet);
    } catch {
      // Ignore storage errors
    }
    setActiveIconSet(this.iconSet);
    applyCursorPreset(this.iconSet);
    refreshMountedIcons();
    this.events.emit("settings:icon-set-changed", {
      iconSet: this.iconSet,
    });
  }

  private loadIconSet(): void {
    try {
      const raw = localStorage.getItem("pryma:icon-set");
      this.iconSet = raw === "phosphor" ? "phosphor" : "tabler";
    } catch {
      this.iconSet = "tabler";
    }
    setActiveIconSet(this.iconSet);
    applyCursorPreset(this.iconSet);
  }

  saveHistoryPrefs(): void {
    try {
      localStorage.setItem(
        "pryma:history-prefs",
        JSON.stringify({
          maxHistorySteps: this.maxHistorySteps,
          saveHistoryInFile: this.saveHistoryInFile,
          savedHistoryStates: this.savedHistoryStates,
        })
      );
    } catch {
      // Ignore storage errors
    }
  }

  private loadHistoryPrefs(): void {
    try {
      const raw = localStorage.getItem("pryma:history-prefs");
      if (!raw) return;
      const parsed = JSON.parse(raw) as {
        maxHistorySteps?: number;
        saveHistoryInFile?: boolean;
        savedHistoryStates?: number;
      };
      if (typeof parsed.maxHistorySteps === "number" && Number.isFinite(parsed.maxHistorySteps)) {
        this.maxHistorySteps = Math.max(10, Math.min(500, Math.round(parsed.maxHistorySteps)));
      }
      if (typeof parsed.saveHistoryInFile === "boolean") {
        this.saveHistoryInFile = parsed.saveHistoryInFile;
      }
      if (typeof parsed.savedHistoryStates === "number" && Number.isFinite(parsed.savedHistoryStates)) {
        this.savedHistoryStates = Math.max(1, Math.min(50, Math.round(parsed.savedHistoryStates)));
      }
    } catch {
      // Ignore storage errors
    }
  }

  registerLayerBadgeContributor(fn: LayerBadgeContributor): () => void {
    this.layerBadgeContributors.add(fn);
    return () => {
      this.layerBadgeContributors.delete(fn);
    };
  }

  getLayerBadges(node: DocumentNode): HTMLElement[] {
    const out: HTMLElement[] = [];
    for (const fn of this.layerBadgeContributors) {
      const el = fn(node);
      if (el) out.push(el);
    }
    return out;
  }

  registerLayerContextMenuContributor(
    fn: LayerContextMenuContributor
  ): () => void {
    this.layerMenuContributors.add(fn);
    return () => {
      this.layerMenuContributors.delete(fn);
    };
  }

  getLayerContextSubmenus(node: DocumentNode): LayerContextSubmenu[] {
    const out: LayerContextSubmenu[] = [];
    for (const fn of this.layerMenuContributors) {
      const sub = fn(node);
      if (sub && sub.items.length > 0) out.push(sub);
    }
    return out;
  }

  async start(config: ModuleConfig): Promise<void> {
    await this.registry.initAll(this, config);
  }

  dispose(): void {
    this.registry.disposeAll();
    this.shell.dispose();
    this.events.clear();
  }
}
