import { listen } from "@tauri-apps/api/event";
import {
  getIconSvg,
  isInputFocused,
  setIcon,
  type PrymaHub,
  type PrymaModule,
} from "../../core";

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
  private clearBtn!: HTMLButtonElement;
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
    setIcon(this.undoBtn, "undo", { size: 13, strokeWidth: 2 });
    this.undoBtn.title = "Undo (Ctrl/Cmd+Z)";
    this.undoBtn.addEventListener("click", () => this.hub.history.undo());

    this.redoBtn = document.createElement("button");
    this.redoBtn.type = "button";
    this.redoBtn.className = "pryma-icon-btn";
    setIcon(this.redoBtn, "redo", { size: 13, strokeWidth: 2 });
    this.redoBtn.title = "Redo (Ctrl/Cmd+Shift+Z)";
    this.redoBtn.addEventListener("click", () => this.hub.history.redo());

    this.clearBtn = document.createElement("button");
    this.clearBtn.type = "button";
    this.clearBtn.className = "pryma-icon-btn";
    setIcon(this.clearBtn, "trash", { size: 13, strokeWidth: 2 });
    this.clearBtn.title = "Clear Document History";
    this.clearBtn.addEventListener("click", () => {
      if (this.hub.isGlobalHistoryLocked || this.isTransforming) return;
      this.hub.doc.clearHistory();
    });

    actions.append(this.undoBtn, this.redoBtn, this.clearBtn);
    header.append(title, actions);

    this.listEl = document.createElement("div");
    this.listEl.className = "pryma-history-list";

    this.panelEl.append(header, this.listEl);
    this.hub.ui.registerRightPanel({
      id: "history",
      title: "History",
      iconId: "historyPanel",
      iconSvg: getIconSvg("historyPanel"),
      element: this.panelEl,
    });
  }

  private bindEvents(): void {
    const onKeyDown = (e: KeyboardEvent) => {
      if (this.isTransforming || this.hub.isGlobalHistoryLocked) return;
      if (!this.hub.doc.hasActiveDocument()) return;
      if (isInputFocused(e.target)) return;
      if (this.hub.hotkeys.matches(e, "edit.undo")) {
        e.preventDefault();
        this.lastUndoRedoAt = performance.now();
        this.hub.history.undo();
      } else if (
        this.hub.hotkeys.matches(e, "edit.redo") ||
        ((e.ctrlKey || e.metaKey) && !e.altKey && !e.shiftKey && e.code === "KeyY")
      ) {
        e.preventDefault();
        this.lastUndoRedoAt = performance.now();
        this.hub.history.redo();
      }
    };

    window.addEventListener("keydown", onKeyDown, true);

    if (typeof window !== "undefined" && "__TAURI_INTERNALS__" in window) {
      let unlisten: (() => void) | null = null;
      void listen<string>("menu-action", (event) => {
        if (this.isTransforming || this.hub.isGlobalHistoryLocked) return;
        if (!this.hub.doc.hasActiveDocument()) return;
        if (isInputFocused(document.activeElement)) return;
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
    this.clearBtn.disabled =
      !this.hub.doc.hasActiveDocument() || entries.length === 0;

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
}
