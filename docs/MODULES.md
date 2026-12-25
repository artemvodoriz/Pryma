# Creating Modules for Pryma

Pryma is built on a decoupled **Hub-and-Spoke** architecture. Every editor capability—from brushes and layers to the animation timeline—is implemented as an independent module under `src/modules/` that communicates exclusively through the central `PrymaHub` (`src/core/`).

Under Pryma's **GNU GPL v3.0** license with the **[Pryma Plugin Exception](../LICENSE-EXCEPTION)**:
- **External / independent plugins & modules** that communicate with Pryma only through its public API (and do not copy Pryma core source code) may be distributed under **any license of your choice** — open source (MIT, Apache-2.0, MPL-2.0, GPL-3.0, etc.) or **closed-source / commercial**.
- **Built-in modules contributed directly to this repository** (and any forks or modifications of Pryma's core) are licensed under **`GPL-3.0-only` together with the Pryma Plugin Exception**.

Contributors are encouraged to accept voluntary tips and sponsorships for their work, just like the core project.

---

## 1. Architecture & Core Invariants

1. **No cross-module imports:** A module under `src/modules/<your-module>/` must **never** import directly from `src/modules/<other-module>/`. All shared state, types, helpers, and communication go through `src/core/`.
2. **Lifecycle hygiene:** Modules are instantiated in `src/main.ts` and managed by `ModuleRegistry` (`init()` / `dispose()`). Always remove DOM elements, global event listeners, and `EventBus` subscriptions inside `dispose()`.
3. **Undo/Redo consistency:** Any mutation to document pixels, layers, or timeline data must go through `hub.history.execute(command)` or `hub.history.pushExecuted(command)`.
4. **English code conventions:** Write code comments, JSDoc/TSDoc, tooltips, and labels in English. Keep functions focused and TypeScript `strict` clean (`npm run typecheck`).
5. **Custom cursors & UI tokens:** Use CSS theme variables (`--bg-panel`, `--accent`, `--border-subtle`, `--cursor-pointer`, `--cursor-grab`, etc.) from `src/styles/main.css` rather than hardcoded colors or system black cursors.

---

## 2. The `PrymaModule` Contract

Every module implements `PrymaModule` from `../../core`:

```ts
import type { PrymaHub, PrymaModule } from "../../core";

export interface PrymaModule {
  readonly id: string;
  init(hub: PrymaHub): void | Promise<void>;
  dispose(): void;
}
```

### Registration Metadata (`ModuleMeta`)

When registering an external or optional module in `src/main.ts`, pass `ModuleMeta` so users can inspect, enable, or disable it in **Settings → Modules**:

```ts
hub.registry.register(new MyCustomModule(), {
  name: "My Custom Module",
  description: "Short summary shown in Settings -> Modules.",
  builtin: false,
  locked: false,
});
```

And add its default toggle flag to `pryma.modules.json`:

```json
{
  "modules": {
    "mod-my-custom": true
  }
}
```

> Modules with `locked: false` can be toggled at runtime by users inside **Settings → Modules**.

---

## 3. `PrymaHub` API Overview

Inside `init(hub)`, you receive access to every core subsystem:

| Property / Method | Type | Purpose |
| --- | --- | --- |
| `hub.events` | `EventBus` | Typed pub/sub (`on`, `once`, `off`, `emit`) using `CoreEventMap`. |
| `hub.doc` | `DocumentStore` | Read/mutate active document, layers, pixels, active selection, and tabs. |
| `hub.history` | `CommandManager` | Execute or record undoable `Command` entries (`execute`, `pushExecuted`). |
| `hub.hotkeys` | `HotkeysRegistry` | Match configurable shortcuts (`hub.hotkeys.matches(e, actionId)`). |
| `hub.ui` | `LayoutSlots` | Mount UI into shell regions (`topMenu`, `toolOptions`, `toolsDock`, `viewport`, `timeline`, `registerRightPanel`, `gallery`). |
| `hub.registry` | `ModuleRegistry` | Inspect active/installed modules and module toggles. |
| `hub.registerLayerBadgeContributor(fn)` | `() => void` | Append custom status badges to rows in the `Layers` panel. |
| `hub.registerLayerContextMenuContributor(fn)` | `() => void` | Add custom submenu actions to the `Layers` context menu. |
| `hub.registerUpdateProvider(provider)` | `() => void` | Register an update check/install source for your module with `mod-updater`. |
| `hub.openExternalUrl(url)` | `void` | Open an `http://` or `https://` link in the OS default browser. |

### UI Mounting Slots (`LayoutSlots`)

```ts
export interface LayoutSlots {
  menuBar: HTMLElement;
  topMenu: HTMLElement;
  toolOptions: HTMLElement;
  toolsDock: HTMLElement;
  viewport: HTMLElement;
  timeline: HTMLElement;
  rightPanels: HTMLElement;
  registerRightPanel(config: RightPanelConfig): void;
  openRightPanel(panelId: string): void;
  closeRightPanel(panelId: string): void;
  registerMenuDropdown(
    btn: HTMLButtonElement,
    dropdown: HTMLElement
  ): MenuDropdownController;
  gallery: HTMLElement;
  gallerySystemSlot: HTMLElement;
}
```

Use `hub.ui.registerRightPanel({ id, title, iconSvg, element })` to add a tabbed dock panel on the right side (with a `18×18` Tabler-style SVG icon).

### Key `EventBus` Channels (`CoreEventMap`)

See `src/core/types.ts` for the full typed definition. Common events include:

- **Documents & Tabs:** `"document:created"`, `"document:dirty"`, `"tabs:changed"`
- **Layers & Selection:** `"layer:added"`, `"layer:removed"`, `"layer:updated"`, `"layer:reordered"`, `"layer:selected"`, `"layers:selection-changed"`, `"selection:changed"`
- **Viewport & Input:** `"viewport:pointerdown"`, `"viewport:pointermove"`, `"viewport:pointerup"`, `"viewport:zoom"`, `"viewport:transform"`, `"viewport:cursor"`
- **Timeline:** `"timeline:changed"`, `"timeline:frame-changed"`, `"timeline:playback-changed"`, `"timeline:cels-selected"`
- **Settings & Theme:** `"settings:color-scheme-changed"`, `"hotkeys:changed"`, `"modules:changed"`

If your module needs a new event type, declare it in `CoreEventMap` (`src/core/types.ts`) so both emitters and subscribers stay type-safe.

### Dynamic Color Schemes

Pryma supports global `Pastel`, `Vivid`, and `Acid` UI color schemes. Avoid storing fixed raw hex strings for UI accents:

- Call `getUiColors()` (`src/core`) to list the active 14 palette colors.
- Call `resolveUiColor(storedColor)` to map a persisted color token to the active theme.
- Subscribe to `"settings:color-scheme-changed"` to re-render swatches or badges live.

---

## 4. Minimal Module Example

Create `src/modules/inspector/InspectorModule.ts`:

```ts
import type { Command, PrymaHub, PrymaModule } from "../../core";

export class InspectorModule implements PrymaModule {
  readonly id = "mod-inspector";

  private hub!: PrymaHub;
  private panelEl!: HTMLElement;
  private readoutEl!: HTMLElement;
  private readonly unsubscribers: Array<() => void> = [];

  init(hub: PrymaHub): void {
    this.hub = hub;
    this.mountPanel();
    this.bindEvents();
    this.refresh();
  }

  dispose(): void {
    for (const unsub of this.unsubscribers) {
      unsub();
    }
    this.unsubscribers.length = 0;
    this.panelEl.remove();
  }

  private mountPanel(): void {
    this.panelEl = document.createElement("section");
    this.panelEl.className = "pryma-panel";

    const header = document.createElement("div");
    header.className = "pryma-panel-header";
    header.textContent = "Inspector";

    this.readoutEl = document.createElement("div");
    this.readoutEl.style.padding = "8px 10px";

    const invertBtn = document.createElement("button");
    invertBtn.type = "button";
    invertBtn.className = "pryma-btn-compact";
    invertBtn.textContent = "Invert Layer Visibility";
    invertBtn.addEventListener("click", () => this.toggleActiveVisibility());

    this.panelEl.append(header, this.readoutEl, invertBtn);

    this.hub.ui.registerRightPanel({
      id: "inspector",
      title: "Inspector",
      iconSvg:
        '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><circle cx="12" cy="12" r="9"/><path d="M12 8v4l2 2"/></svg>',
      element: this.panelEl,
    });
  }

  private bindEvents(): void {
    const update = () => this.refresh();
    this.unsubscribers.push(
      this.hub.events.on("document:created", update),
      this.hub.events.on("layer:selected", update),
      this.hub.events.on("layer:updated", update)
    );
  }

  private refresh(): void {
    if (!this.hub.doc.hasActiveDocument()) {
      this.readoutEl.textContent = "No active document.";
      return;
    }
    const node = this.hub.doc.getActiveNode();
    this.readoutEl.textContent = node
      ? `Active: ${node.name} (${node.kind})`
      : "No active layer.";
  }

  private toggleActiveVisibility(): void {
    const node = this.hub.doc.getActiveNode();
    if (!node) return;
    const prev = node.visible;
    const cmd: Command = {
      id: crypto.randomUUID(),
      label: prev ? "Hide Node" : "Show Node",
      execute: () => this.hub.doc.updateNodeProps(node.id, { visible: !prev }),
      undo: () => this.hub.doc.updateNodeProps(node.id, { visible: prev }),
    };
    this.hub.history.execute(cmd);
  }
}
```

Then:
1. Export it from `src/modules/inspector/index.ts`.
2. Register it in `src/main.ts`:
   ```ts
   hub.registry.register(new InspectorModule(), {
     name: "Inspector",
     description: "Quick layer metadata inspector.",
     builtin: false,
     locked: false,
   });
   ```
3. Enable it in `pryma.modules.json`:
   ```json
   "mod-inspector": true
   ```

---

## 5. Verification Before Opening a PR

Run typechecking and the production Vite build before committing:

```bash
npm run typecheck
npm run build
```

For changes touching `src-tauri/`:

```bash
cargo check --manifest-path src-tauri/Cargo.toml
```
