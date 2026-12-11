import type { PrymaHub } from "./Hub";

export interface ModuleConfig {
  modules: Record<string, boolean>;
}

export interface PrymaModule {
  readonly id: string;
  init(hub: PrymaHub): void | Promise<void>;
  dispose(): void;
}

/**
 * Manages registration and lifecycle (init/dispose) of editor modules
 * based on pryma.modules.json configuration.
 */
export class ModuleRegistry {
  private readonly registered = new Map<string, PrymaModule>();
  private readonly activeOrder: string[] = [];

  register(module: PrymaModule): void {
    if (this.registered.has(module.id)) {
      throw new Error(`Module "${module.id}" is already registered`);
    }
    this.registered.set(module.id, module);
  }

  async initAll(hub: PrymaHub, config: ModuleConfig): Promise<void> {
    for (const [id, module] of this.registered) {
      if (config.modules[id] !== true) continue;
      if (this.activeOrder.includes(id)) continue;

      await module.init(hub);
      this.activeOrder.push(id);
    }
  }

  disposeAll(): void {
    for (let i = this.activeOrder.length - 1; i >= 0; i--) {
      const id = this.activeOrder[i];
      const module = this.registered.get(id);
      if (module) {
        module.dispose();
      }
    }
    this.activeOrder.length = 0;
  }

  isLoaded(moduleId: string): boolean {
    return this.activeOrder.includes(moduleId);
  }

  getLoadedIds(): string[] {
    return [...this.activeOrder];
  }
}
