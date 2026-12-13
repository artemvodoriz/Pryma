import { AppShell } from "./AppShell";
import { CommandManager } from "./CommandManager";
import { DocumentStore } from "./DocumentStore";
import { EventBus } from "./EventBus";
import { ModuleRegistry, type ModuleConfig } from "./ModuleRegistry";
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
  readonly doc: DocumentStore;
  readonly history: CommandManager;
  readonly registry: ModuleRegistry;
  readonly shell: AppShell;
  readonly ui: LayoutSlots;

  /** Whether drawing tools are allowed to paint into off-canvas overscan. */
  drawOffCanvas = false;

  /** Timestamp until which the pasteboard context menu should be suppressed. */
  suppressPasteboardMenuUntil = 0;

  private readonly layerBadgeContributors = new Set<LayerBadgeContributor>();
  private readonly layerMenuContributors = new Set<LayerContextMenuContributor>();

  constructor(root: HTMLElement) {
    this.events = new EventBus();
    this.history = new CommandManager(this.events);
    this.doc = new DocumentStore(this.events, this.history);
    this.registry = new ModuleRegistry();
    this.shell = new AppShell(root, this.events, this.doc);
    this.ui = this.shell.slots;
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
