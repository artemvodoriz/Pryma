import { AppShell } from "./AppShell";
import { CommandManager } from "./CommandManager";
import { DocumentStore } from "./DocumentStore";
import { EventBus } from "./EventBus";
import { HotkeysRegistry, formatHotkeyCombo } from "./HotkeysRegistry";
import { ModuleRegistry, type ModuleConfig } from "./ModuleRegistry";
import { SettingsModal } from "./SettingsModal";
import type {
  DocumentNode,
  LayerBadgeContributor,
  LayerContextMenuContributor,
  LayerContextSubmenu,
  LayoutSlots,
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

  /** Whether drawing tools are allowed to paint into off-canvas overscan. */
  drawOffCanvas = false;

  /** Timestamp until which the pasteboard context menu should be suppressed. */
  suppressPasteboardMenuUntil = 0;

  private readonly layerBadgeContributors = new Set<LayerBadgeContributor>();
  private readonly layerMenuContributors = new Set<LayerContextMenuContributor>();

  constructor(root: HTMLElement) {
    this.events = new EventBus();
    this.hotkeys = new HotkeysRegistry(this.events);
    this.history = new CommandManager(this.events);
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
    dropdown.style.display = "none";
    dropdown.addEventListener("pointerdown", (e) => e.stopPropagation());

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

    let open = false;
    const setOpen = (next: boolean) => {
      open = next;
      dropdown.style.display = open ? "flex" : "none";
      btn.classList.toggle("is-active", open);
    };

    settingsBtn.addEventListener("click", () => {
      setOpen(false);
      this.settings.open();
    });
    dropdown.appendChild(settingsBtn);

    btn.addEventListener("pointerdown", (e) => e.stopPropagation());
    btn.addEventListener("click", (e) => {
      e.stopPropagation();
      setOpen(!open);
    });

    window.addEventListener("pointerdown", (e) => {
      if (open && e.target instanceof Node && !wrap.contains(e.target)) {
        setOpen(false);
      }
    });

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
        setOpen(false);
        this.settings.open();
      }
    });

    this.events.on("settings:open", ({ tab }) => {
      this.settings.open(tab);
    });

    wrap.append(btn, dropdown);
    this.ui.menuBar.prepend(wrap);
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
