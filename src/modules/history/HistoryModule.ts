import { listen } from "@tauri-apps/api/event";
import type { PrymaHub, PrymaModule } from "../../core";

/**
 * History module: renders the History panel in the right dock
 * and binds global Ctrl/Cmd+Z and Ctrl/Cmd+Shift+Z Undo/Redo shortcuts.
 */
export class HistoryModule implements PrymaModule {
  readonly id = "mod-history";

  private hub!: PrymaHub;
  private panelEl!: HTMLElement;
  private undoBtn!: HTMLButtonElement;
  private redoBtn!: HTMLButtonElement;
  private listEl!: HTMLElement;
  private isTransforming = false;
  private lastUndoRedoAt = 0;

  private readonly unsubscribers: Array<() => void> = [];

  init(hub: PrymaHub): void {
    this.hub = hub;
    this.mountPanel();
    this.bindEvents();
    this.renderList();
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

    const title = document.createElement("span");
    title.textContent = "History";

    const actions = document.createElement("div");
    actions.className = "pryma-panel-actions";

    this.undoBtn = document.createElement("button");
    this.undoBtn.type = "button";
    this.undoBtn.className = "pryma-icon-btn";
    this.undoBtn.textContent = "↶";
    this.undoBtn.title = "Undo (Ctrl/Cmd+Z)";
    this.undoBtn.addEventListener("click", () => this.hub.history.undo());

    this.redoBtn = document.createElement("button");
    this.redoBtn.type = "button";
    this.redoBtn.className = "pryma-icon-btn";
    this.redoBtn.textContent = "↷";
    this.redoBtn.title = "Redo (Ctrl/Cmd+Shift+Z)";
    this.redoBtn.addEventListener("click", () => this.hub.history.redo());

    actions.append(this.undoBtn, this.redoBtn);
    header.append(title, actions);

    this.listEl = document.createElement("div");
    this.listEl.className = "pryma-history-list";

    this.panelEl.append(header, this.listEl);
    this.hub.ui.registerRightPanel({
      id: "history",
      title: "History",
      iconSvg:
        '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-linecap="round" stroke-linejoin="round"><path d="M12 8l0 4l2 2"/><path d="M3.05 11a9 9 0 1 1 .5 4m-.5 5v-5h5"/></svg>',
      element: this.panelEl,
    });
  }

  private bindEvents(): void {
    const onKeyDown = (e: KeyboardEvent) => {
      if (this.isTransforming) return;
      if (!this.hub.doc.hasActiveDocument()) return;
      if (this.isInputFocused(e.target)) return;
      if (!(e.ctrlKey || e.metaKey) || e.altKey) return;

      if (e.code === "KeyZ") {
        e.preventDefault();
        this.lastUndoRedoAt = performance.now();
        if (e.shiftKey) {
          this.hub.history.redo();
        } else {
          this.hub.history.undo();
        }
      } else if (e.code === "KeyY" && !e.shiftKey) {
        e.preventDefault();
        this.lastUndoRedoAt = performance.now();
        this.hub.history.redo();
      }
    };

    window.addEventListener("keydown", onKeyDown, true);

    if (typeof window !== "undefined" && "__TAURI_INTERNALS__" in window) {
      let unlisten: (() => void) | null = null;
      void listen<string>("menu-action", (event) => {
        if (this.isTransforming) return;
        if (!this.hub.doc.hasActiveDocument()) return;
        if (this.isInputFocused(document.activeElement)) return;
        if (performance.now() - this.lastUndoRedoAt < 80) return;

        if (event.payload === "edit-undo") {
          this.lastUndoRedoAt = performance.now();
          this.hub.history.undo();
        } else if (event.payload === "edit-redo") {
          this.lastUndoRedoAt = performance.now();
          this.hub.history.redo();
        }
      }).then((fn) => {
        unlisten = fn;
      });
      this.unsubscribers.push(() => {
        if (unlisten) unlisten();
      });
    }

    this.unsubscribers.push(
      () => window.removeEventListener("keydown", onKeyDown, true),
      this.hub.events.on("transform:state", ({ active }) => {
        this.isTransforming = active;
      }),
      this.hub.events.on("history:changed", () => this.renderList()),
      this.hub.events.on("tabs:changed", () => this.renderList())
    );
  }

  private renderList(): void {
    const entries = this.hub.history.getEntries();
    const currentIndex = this.hub.history.getIndex();

    this.undoBtn.disabled = !this.hub.history.canUndo();
    this.redoBtn.disabled = !this.hub.history.canRedo();

    this.listEl.innerHTML = "";

    const initItem = this.createEntryRow(-1, "Initial State", currentIndex === -1, false);
    this.listEl.appendChild(initItem);

    for (let i = 0; i < entries.length; i++) {
      const entry = entries[i];
      const row = this.createEntryRow(
        i,
        entry.label,
        i === currentIndex,
        i > currentIndex
      );
      this.listEl.appendChild(row);
    }

    const activeEl = this.listEl.querySelector(".is-current");
    if (activeEl instanceof HTMLElement) {
      activeEl.scrollIntoView({ block: "nearest" });
    }
  }

  private createEntryRow(
    index: number,
    label: string,
    isCurrent: boolean,
    isFuture: boolean
  ): HTMLButtonElement {
    const btn = document.createElement("button");
    btn.type = "button";
    btn.className = "pryma-history-item";
    if (isCurrent) btn.classList.add("is-current");
    if (isFuture) btn.classList.add("is-future");
    btn.textContent = label;
    btn.addEventListener("click", () => {
      this.hub.history.jumpTo(index);
    });
    return btn;
  }

  private isInputFocused(target: EventTarget | null): boolean {
    if (!(target instanceof HTMLElement)) return false;
    const tag = target.tagName;
    return (
      tag === "INPUT" ||
      tag === "TEXTAREA" ||
      tag === "SELECT" ||
      target.isContentEditable
    );
  }
}
