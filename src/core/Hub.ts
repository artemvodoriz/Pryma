import { AppShell } from "./AppShell";
import { CommandManager } from "./CommandManager";
import { DocumentStore } from "./DocumentStore";
import { EventBus } from "./EventBus";
import { ModuleRegistry, type ModuleConfig } from "./ModuleRegistry";
import type { LayoutSlots } from "./types";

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

  constructor(root: HTMLElement) {
    this.events = new EventBus();
    this.history = new CommandManager(this.events);
    this.doc = new DocumentStore(this.events, this.history);
    this.registry = new ModuleRegistry();
    this.shell = new AppShell(root, this.events, this.doc);
    this.ui = this.shell.slots;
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
