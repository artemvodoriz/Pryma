import { invoke } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";
import { AppShell } from "./AppShell";
import { ClipboardManager } from "./clipboard";
import { CommandManager } from "./CommandManager";
import { showConfirmDialog } from "./confirmDialog";
import { initCursorCssVars, updateCursorCssVarsForHandedness } from "./cursors";
import { DocumentStore } from "./DocumentStore";
import { EventBus } from "./EventBus";
import { fontRegistry, type FontRegistry } from "./fontRegistry";
import { HotkeysRegistry, formatHotkeyCombo } from "./HotkeysRegistry";
import { ModuleRegistry, type ModuleConfig } from "./ModuleRegistry";
import { deleteRecovery } from "./recoveryStore";
import { SettingsModal } from "./SettingsModal";
import { hasBlockingModalOpen, initBlockingModalKeyGuard } from "./uiWidgets";
import {
  setUiColorScheme,
  type DocumentNode,
  type DocumentState,
  type Handedness,
  type LayerBadgeContributor,
  type LayerContextMenuContributor,
  type LayerContextSubmenu,
  type LayoutSlots,
  type SerializedHistoryData,
  type SmartObjectFormat,
  type UiColorScheme,
  type UpdateProvider,
} from "./types";

/**
 * Central Hub connecting all decoupled modules in Pryma.
 */
export class PrymaHub {
  readonly events: EventBus;
  readonly hotkeys: HotkeysRegistry;
  readonly fonts: FontRegistry;
  readonly doc: DocumentStore;
  readonly history: CommandManager;
  readonly clipboard: ClipboardManager;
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

  /** Maximum in-memory history steps (default 50). */
  maxHistorySteps = 50;

  /** Whether to persist recent history states inside .pryma files. */
  saveHistoryInFile = true;

  /** Maximum number of history states saved per .pryma file (1..50, default 20). */
  savedHistoryStates = 20;

  /** Whether drawing tools are allowed to paint into off-canvas overscan. */
  drawOffCanvas = false;

  /** When true, the Symmetry Tool owns canvas pointer events for dragging axes. */
  symmetryEditActive = false;

  /** Timestamp until which the pasteboard context menu should be suppressed. */
  suppressPasteboardMenuUntil = 0;

  /** Currently selected sub-items inside a shape layer (synced by ShapesPanelController). */
  selectedShapeItems: { layerId: string; itemIds: string[] } | null = null;

  /** When true, a modal/floating editor (e.g. Levels) owns Cmd+Z / Cmd+Shift+Z locally. */
  isGlobalHistoryLocked = false;

  /** Document codec registered by FileModule for decoupled Smart Object serialization. */
  serializeDocumentFn?: (
    state: DocumentState,
    savedHistory?: SerializedHistoryData
  ) => Promise<Uint8Array>;
  deserializeDocumentFn?: (bytes: Uint8Array) => Promise<DocumentState>;

  /** Callback registered by SmartObjectModule to commit a nested embedded tab back to its parent. */
  saveSmartObjectTabFn?: (tabId: string) => Promise<boolean>;

  /** Callback registered by SmartObjectModule to refresh a linked/embedded source cache on demand. */
  refreshSmartObjectLayerFn?: (nodeId: string) => void;

  /** Callback registered by SmartObjectModule to open the inspector for a Smart Object layer. */
  openSmartObjectInspectorFn?: (nodeId: string) => void;

  /** Synchronous getter for a Smart Object layer's current un-transformed source frame pixels. */
  getSmartObjectFrameSyncFn?: (
    nodeId: string
  ) => { pixels: Uint32Array; width: number; height: number } | null;

  /** Callback registered by SmartObjectModule to open an embedded or linked Smart Object straight from Gallery. */
  openGallerySmartObjectFn?: (params: {
    parentId: string;
    parentFilePath: string | null;
    sourceId: string;
    kind: "embedded" | "linked";
    format: SmartObjectFormat;
    name: string;
    relativePath?: string;
    absolutePath?: string;
  }) => Promise<void>;

  /** Synchronous getter returning a compact pixelated PNG data URL preview for a Smart Object source. */
  getSmartSourcePreviewDataUrlFn?: (sourceId: string) => string | null;

  private readonly layerBadgeContributors = new Set<LayerBadgeContributor>();
  private readonly layerMenuContributors = new Set<LayerContextMenuContributor>();
  private readonly updateProviders = new Map<string, UpdateProvider>();
  private isClosingApp = false;
  private isConfirmingTabClose = false;
  private unlistenAppClose: (() => void) | null = null;

  constructor(private readonly root: HTMLElement) {
    this.loadHistoryPrefs();
    this.loadColorScheme();
    this.loadHandedness();
    initCursorCssVars();
    updateCursorCssVarsForHandedness(this.handedness === "left");
    initBlockingModalKeyGuard();
    this.events = new EventBus();
    this.hotkeys = new HotkeysRegistry(this.events);
    this.fonts = fontRegistry;
    this.fonts.attachEvents(this.events);
    this.history = new CommandManager(this.events, this.maxHistorySteps);
    this.history.setSerializedHistoryLimit(
      this.saveHistoryInFile ? this.savedHistoryStates : 0
    );
    this.clipboard = new ClipboardManager();
    this.doc = new DocumentStore(this.events, this.history);
    this.registry = new ModuleRegistry();
    this.shell = new AppShell(root, this.events, this.doc);
    this.root.classList.toggle("is-left-handed", this.handedness === "left");
    this.ui = this.shell.slots;
    this.settings = new SettingsModal(this);
    this.mountPrymaMenu();
    this.bindLifecycleEvents();
  }

  private bindLifecycleEvents(): void {
    this.events.on("tab:close-request", ({ tabId }) => {
      void this.requestCloseTab(tabId);
    });

    if (typeof window !== "undefined" && "__TAURI_INTERNALS__" in window) {
      void listen("app:close-requested", () => {
        void this.requestCloseApp();
      }).then((unlisten) => {
        this.unlistenAppClose = unlisten;
      });
    }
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

    const aboutBtn = document.createElement("button");
    aboutBtn.type = "button";
    aboutBtn.className = "pryma-menubar-option";
    const aboutLbl = document.createElement("span");
    aboutLbl.textContent = "About Pryma...";
    aboutBtn.append(aboutLbl);
    aboutBtn.addEventListener("click", () => {
      menuCtrl.setOpen(false);
      this.settings.open("about");
    });

    const checkUpdatesBtn = document.createElement("button");
    checkUpdatesBtn.type = "button";
    checkUpdatesBtn.className = "pryma-menubar-option";
    const checkUpdatesLbl = document.createElement("span");
    checkUpdatesLbl.textContent = "Check for Updates...";
    checkUpdatesBtn.append(checkUpdatesLbl);
    checkUpdatesBtn.addEventListener("click", () => {
      menuCtrl.setOpen(false);
      this.events.emit("updates:check-request", {
        silent: false,
        openModalIfFound: true,
      });
    });

    const topSep = document.createElement("div");
    topSep.className = "pryma-menubar-sep";

    dropdown.append(aboutBtn, checkUpdatesBtn, topSep, settingsBtn, sep, quitBtn);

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
    void this.requestCloseApp();
  }

  /**
   * Asks the active FileModule to save the specified tab and resolves whether saving succeeded.
   */
  requestSaveTab(tabId: string, forceSaveAs = false): Promise<boolean> {
    return new Promise<boolean>((resolve) => {
      let settled = false;
      const done = (saved: boolean) => {
        if (settled) return;
        settled = true;
        resolve(saved);
      };
      this.events.emit("file:save-request", {
        tabId,
        forceSaveAs,
        onDone: done,
      });
    });
  }

  /**
   * Closes a tab after prompting the user if it has unsaved changes.
   */
  async requestCloseTab(tabId: string): Promise<boolean> {
    const tab = this.doc.getTabById(tabId);
    if (!tab) return true;
    if (!tab.dirty) {
      this.doc.closeTab(tabId);
      return true;
    }
    if (this.isConfirmingTabClose || hasBlockingModalOpen()) return false;
    this.isConfirmingTabClose = true;
    try {
      const choice = await showConfirmDialog({
        title: "Unsaved Changes",
        message: `Do you want to save changes to "${tab.name}" before closing?`,
        buttons: [
          { id: "discard", label: "Don't Save", variant: "danger" },
          { id: "cancel", label: "Cancel" },
          { id: "save", label: "Save", variant: "primary" },
        ],
        cancelId: "cancel",
        focusId: "save",
      });
      if (choice === "cancel") return false;
      if (choice === "discard") {
        if (tab.filePath) {
          await deleteRecovery(tab.filePath);
          this.events.emit("recovery:changed", {});
        }
        this.doc.closeTab(tabId);
        return true;
      }
      const saved = await this.requestSaveTab(tabId);
      if (!saved) return false;
      this.doc.closeTab(tabId);
      return true;
    } finally {
      this.isConfirmingTabClose = false;
    }
  }

  /**
   * Prompts the user to save or discard every dirty tab.
   * Returns true if it is safe to exit or restart the app, false if cancelled.
   */
  async confirmSaveDirtyTabs(): Promise<boolean> {
    if (this.isConfirmingTabClose || hasBlockingModalOpen()) return false;
    const dirtyTabs = this.doc.getTabs().filter((t) => t.dirty);
    for (const tab of dirtyTabs) {
      this.doc.switchTab(tab.id);
      const choice = await showConfirmDialog({
        title: "Unsaved Changes",
        message: `Do you want to save changes to "${tab.name}" before closing?`,
        buttons: [
          { id: "discard", label: "Don't Save", variant: "danger" },
          { id: "cancel", label: "Cancel" },
          { id: "save", label: "Save", variant: "primary" },
        ],
        cancelId: "cancel",
        focusId: "save",
      });
      if (choice === "cancel") {
        return false;
      }
      if (choice === "discard") {
        if (tab.filePath) {
          await deleteRecovery(tab.filePath);
          this.events.emit("recovery:changed", {});
        }
        continue;
      }
      const saved = await this.requestSaveTab(tab.id);
      if (!saved) {
        return false;
      }
    }
    return true;
  }

  /**
   * Prompts for every dirty tab before exiting the application.
   */
  async requestCloseApp(): Promise<void> {
    if (this.isClosingApp || this.isConfirmingTabClose || hasBlockingModalOpen())
      return;
    this.isClosingApp = true;
    try {
      const canClose = await this.confirmSaveDirtyTabs();
      if (!canClose) return;

      if (typeof window !== "undefined" && "__TAURI_INTERNALS__" in window) {
        void invoke("quit_app");
        return;
      }
      window.close();
    } finally {
      this.isClosingApp = false;
    }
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
    this.root.classList.toggle("is-left-handed", this.handedness === "left");
    updateCursorCssVarsForHandedness(this.handedness === "left");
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

  /**
   * Registers an update provider for the app core or an external module.
   * Returns an unsubscribe function to unregister the provider on dispose().
   */
  registerUpdateProvider(provider: UpdateProvider): () => void {
    this.updateProviders.set(provider.id, provider);
    return () => {
      if (this.updateProviders.get(provider.id) === provider) {
        this.updateProviders.delete(provider.id);
      }
    };
  }

  getUpdateProviders(): UpdateProvider[] {
    return Array.from(this.updateProviders.values());
  }

  /**
   * Opens an http(s) URL in the user's default system browser.
   */
  openExternalUrl(url: string): void {
    if (!(url.startsWith("https://") || url.startsWith("http://"))) return;
    if (typeof window !== "undefined" && "__TAURI_INTERNALS__" in window) {
      void invoke("open_external_url", { url }).catch(() => {
        window.open(url, "_blank", "noopener,noreferrer");
      });
      return;
    }
    window.open(url, "_blank", "noopener,noreferrer");
  }

  async start(config: ModuleConfig): Promise<void> {
    void this.fonts.init();
    await this.registry.initAll(this, config);
  }

  dispose(): void {
    if (this.unlistenAppClose) {
      this.unlistenAppClose();
      this.unlistenAppClose = null;
    }
    this.registry.disposeAll();
    this.shell.dispose();
    this.events.clear();
  }
}
