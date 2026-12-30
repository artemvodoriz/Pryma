import type { PrymaHub } from "./Hub";

export interface ModuleConfig {
  modules: Record<string, boolean>;
}

export interface PrymaModule {
  readonly id: string;
  init(hub: PrymaHub): void | Promise<void>;
  dispose(): void;
}

export interface ModuleMeta {
  name: string;
  description: string;
  builtin: boolean;
  locked: boolean;
  /** When false, the module stays disabled until the user explicitly enables it. */
  defaultEnabled?: boolean;
}

export interface ModuleInfo extends ModuleMeta {
  id: string;
  enabled: boolean;
}

export const STORAGE_DISABLED_MODULES_KEY = "pryma:disabled-modules";
export const STORAGE_ENABLED_MODULES_KEY = "pryma:enabled-modules";
export const STORAGE_DELETED_MODULES_KEY = "pryma:deleted-modules";

const BUILTIN_META: Record<string, ModuleMeta> = {
  "mod-file": {
    name: "File",
    description: "Create, open, and save .pryma projects.",
    builtin: true,
    locked: true,
  },
  "mod-gallery": {
    name: "Gallery",
    description: "Project gallery and draft management.",
    builtin: true,
    locked: true,
  },
  "mod-viewport": {
    name: "Viewport",
    description: "Canvas rendering, zoom, pan, and pasteboard.",
    builtin: true,
    locked: true,
  },
  "mod-rulers": {
    name: "Rulers & Guides",
    description: "Pixel rulers, guidelines, and pixel grid.",
    builtin: true,
    locked: true,
  },
  "mod-tools": {
    name: "Tools",
    description: "Drawing, erasing, airbrush, fill, move, shapes, and selection tools.",
    builtin: true,
    locked: true,
  },
  "mod-crop": {
    name: "Crop",
    description: "Non-destructive canvas crop and resize.",
    builtin: true,
    locked: true,
  },
  "mod-transform": {
    name: "Transform",
    description: "Free transform, rotation, skew, and resampling.",
    builtin: true,
    locked: true,
  },
  "mod-color": {
    name: "Color",
    description: "Floating color HUD, adaptive picker, and MRU swatches.",
    builtin: true,
    locked: true,
  },
  "mod-dynamic-palette": {
    name: "Dynamic Palette",
    description: "Live viewport fractal palette with automatic OKLCH ramp discovery.",
    builtin: true,
    locked: false,
    defaultEnabled: true,
  },
  "mod-layers": {
    name: "Layers",
    description: "Layer stack, folders, clipping, effects, and blend modes.",
    builtin: true,
    locked: true,
  },
  "mod-history": {
    name: "History",
    description: "Undo / Redo history panel and shortcuts.",
    builtin: true,
    locked: true,
  },
  "mod-updater": {
    name: "Updater",
    description: "Checks GitHub Releases and registered module update sources.",
    builtin: true,
    locked: true,
  },
  "mod-timeline": {
    name: "Timeline",
    description: "Frame-by-frame animation timeline, cels, clones, onion skin, and easing.",
    builtin: true,
    locked: false,
  },
  "mod-refboard": {
    name: "Reference Board",
    description: "Floating reference images above canvas and pasteboard.",
    builtin: true,
    locked: false,
  },
  "mod-smart-object": {
    name: "Smart Objects",
    description:
      "Embedded and linked Smart Objects with shared synergy groups, Play Ranges, and per-instance samplers.",
    builtin: true,
    locked: false,
  },
  "mod-symmetry": {
    name: "Draw Assist (Symmetry, Tiled & View)",
    description:
      "Mirror/rotational symmetry sources and seamless tiled mode for drawing and transforms.",
    builtin: true,
    locked: false,
  },
  "mod-crop-zones": {
    name: "Crop Zones",
    description: "Named export crop regions tied to layers and folders.",
    builtin: true,
    locked: false,
  },
  "mod-export": {
    name: "Export",
    description: "Export animated GIF, PNG sprite sheets, and frame sequences.",
    builtin: true,
    locked: false,
  },
  "mod-preview": {
    name: "Preview Window",
    description: "Floating integer-scaled static and animated artwork preview window.",
    builtin: true,
    locked: false,
    defaultEnabled: true,
  },
  "mod-debug": {
    name: "Debug Log",
    description: "EventBus and input diagnostic panel for troubleshooting.",
    builtin: true,
    locked: false,
    defaultEnabled: true,
  },
};

/**
 * Manages registration and lifecycle (init/dispose) of editor modules
 * based on pryma.modules.json configuration and user preferences.
 */
export class ModuleRegistry {
  private readonly registered = new Map<string, PrymaModule>();
  private readonly metaMap = new Map<string, ModuleMeta>();
  private readonly activeOrder: string[] = [];
  private readonly disabledIds = new Set<string>();
  private readonly enabledIds = new Set<string>();
  private readonly deletedIds = new Set<string>();

  constructor() {
    this.loadPrefs();
  }

  register(module: PrymaModule, meta?: Partial<ModuleMeta>): void {
    if (this.registered.has(module.id)) {
      throw new Error(`Module "${module.id}" is already registered`);
    }
    const base = BUILTIN_META[module.id];
    const resolved: ModuleMeta = {
      name: meta?.name ?? base?.name ?? module.id,
      description: meta?.description ?? base?.description ?? "External module.",
      builtin: meta?.builtin ?? base?.builtin ?? false,
      locked: meta?.locked ?? base?.locked ?? false,
      defaultEnabled: meta?.defaultEnabled ?? base?.defaultEnabled ?? true,
    };
    // Skip previously deleted external modules
    if (!resolved.builtin && this.deletedIds.has(module.id)) {
      return;
    }
    this.registered.set(module.id, module);
    this.metaMap.set(module.id, resolved);
  }

  async initAll(hub: PrymaHub, config: ModuleConfig): Promise<void> {
    for (const [id, module] of this.registered) {
      const meta = this.metaMap.get(id);
      if (config.modules[id] !== true && meta?.builtin !== false) continue;
      if (!meta?.locked) {
        const isDisabledByUser = this.disabledIds.has(id);
        const isEnabledByUser = this.enabledIds.has(id);
        const shouldEnable =
          isEnabledByUser ||
          (!isDisabledByUser && meta?.defaultEnabled !== false);
        if (!shouldEnable) continue;
      }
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

  getModulesInfo(): ModuleInfo[] {
    const list: ModuleInfo[] = [];
    for (const [id, meta] of this.metaMap) {
      list.push({
        id,
        ...meta,
        enabled: this.activeOrder.includes(id),
      });
    }
    return list;
  }

  async setModuleEnabled(
    hub: PrymaHub,
    moduleId: string,
    enabled: boolean
  ): Promise<void> {
    const meta = this.metaMap.get(moduleId);
    const mod = this.registered.get(moduleId);
    if (!meta || !mod || meta.locked) return;

    if (enabled) {
      this.disabledIds.delete(moduleId);
      if (meta.defaultEnabled === false) {
        this.enabledIds.add(moduleId);
      }
      if (!this.activeOrder.includes(moduleId)) {
        await mod.init(hub);
        this.activeOrder.push(moduleId);
      }
    } else {
      this.enabledIds.delete(moduleId);
      if (meta.defaultEnabled !== false) {
        this.disabledIds.add(moduleId);
      }
      const idx = this.activeOrder.indexOf(moduleId);
      if (idx !== -1) {
        mod.dispose();
        this.activeOrder.splice(idx, 1);
      }
    }
    this.savePrefs();
    hub.events.emit("modules:changed", {});
    hub.doc.markDirty();
  }

  removeExternalModule(hub: PrymaHub, moduleId: string): boolean {
    const meta = this.metaMap.get(moduleId);
    const mod = this.registered.get(moduleId);
    if (!meta || !mod || meta.builtin || meta.locked) return false;

    const idx = this.activeOrder.indexOf(moduleId);
    if (idx !== -1) {
      mod.dispose();
      this.activeOrder.splice(idx, 1);
    }
    this.registered.delete(moduleId);
    this.metaMap.delete(moduleId);
    this.disabledIds.delete(moduleId);
    this.enabledIds.delete(moduleId);
    this.deletedIds.add(moduleId);
    this.savePrefs();
    hub.events.emit("modules:changed", {});
    hub.doc.markDirty();
    return true;
  }

  private loadPrefs(): void {
    try {
      const rawDisabled = localStorage.getItem(STORAGE_DISABLED_MODULES_KEY);
      if (rawDisabled) {
        const arr = JSON.parse(rawDisabled) as unknown;
        if (Array.isArray(arr)) {
          for (const id of arr) {
            if (typeof id === "string") this.disabledIds.add(id);
          }
        }
      }
      const rawEnabled = localStorage.getItem(STORAGE_ENABLED_MODULES_KEY);
      if (rawEnabled) {
        const arr = JSON.parse(rawEnabled) as unknown;
        if (Array.isArray(arr)) {
          for (const id of arr) {
            if (typeof id === "string") this.enabledIds.add(id);
          }
        }
      }
      const rawDeleted = localStorage.getItem(STORAGE_DELETED_MODULES_KEY);
      if (rawDeleted) {
        const arr = JSON.parse(rawDeleted) as unknown;
        if (Array.isArray(arr)) {
          for (const id of arr) {
            if (typeof id === "string") this.deletedIds.add(id);
          }
        }
      }
    } catch {
      // Ignore storage errors
    }
  }

  private savePrefs(): void {
    try {
      localStorage.setItem(
        STORAGE_DISABLED_MODULES_KEY,
        JSON.stringify(Array.from(this.disabledIds))
      );
      localStorage.setItem(
        STORAGE_ENABLED_MODULES_KEY,
        JSON.stringify(Array.from(this.enabledIds))
      );
      localStorage.setItem(
        STORAGE_DELETED_MODULES_KEY,
        JSON.stringify(Array.from(this.deletedIds))
      );
    } catch {
      // Ignore storage errors
    }
  }
}
