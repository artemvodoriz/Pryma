import type { DocumentStore } from "./DocumentStore";
import type { EventBus } from "./EventBus";
import { initOverlayScrollbars } from "./OverlayScrollbars";
import { RightDockManager } from "./RightDockManager";
import {
  getUiColors,
  resolveUiColor,
  type DocumentTabInfo,
  type LayoutSlots,
  type MenuDropdownController,
  type ToolId,
} from "./types";

const TOOL_LABELS: Record<ToolId, string> = {
  pencil: "Pencil (B)",
  eraser: "Eraser (E)",
  airbrush: "Airbrush (A)",
  bucket: "Bucket (G)",
  eyedropper: "Eyedropper (I)",
  move: "Move (V)",
  marquee: "Marquee (M)",
  lasso: "Lasso (L)",
  wand: "Magic Wand (W)",
  shapes: "Shapes (U)",
  pen: "Pen (P)",
  text: "Text (T)",
  crop: "Crop (C)",
  zoom: "Zoom (Z)",
  hand: "Hand (Space)",
};

/**
 * Builds the minimal dark workspace shell with document tabs, Gallery host,
 * and decoupled mount slots for modules.
 */
export class AppShell {
  readonly slots: LayoutSlots;

  private readonly menuBar: HTMLElement;
  private readonly tabsBar: HTMLElement;
  private readonly toolOptions: HTMLElement;
  private readonly workspace: HTMLElement;
  private readonly centerCol: HTMLElement;
  private readonly rightPanels: HTMLElement;
  private readonly galleryHost: HTMLElement;
  private readonly gallerySystemSlot: HTMLElement;
  private readonly statusBar: HTMLElement;
  private readonly optionsObserver: MutationObserver;

  private readonly statusSize: HTMLElement;
  private readonly statusCoords: HTMLElement;
  private readonly statusZoom: HTMLElement;
  private readonly statusTool: HTMLElement;
  private readonly statusHint: HTMLElement;
  private readonly rightDock: RightDockManager;
  private activeMenuEntry: {
    btn: HTMLButtonElement;
    setOpen: (open: boolean) => void;
  } | null = null;
  private readonly disposeScrollbars: () => void;
  private tabContextMenu: HTMLElement | null = null;
  private readonly unsubscribers: Array<() => void> = [];

  constructor(
    root: HTMLElement,
    private readonly events: EventBus,
    private readonly doc: DocumentStore
  ) {
    root.innerHTML = "";
    root.classList.add("pryma-shell");

    this.menuBar = document.createElement("div");
    this.menuBar.className = "pryma-menubar";

    const topMenu = document.createElement("div");
    topMenu.className = "pryma-top-menu";

    this.toolOptions = document.createElement("div");
    this.toolOptions.className = "pryma-tool-options-pill";
    this.toolOptions.addEventListener("pointerdown", (e) => e.stopPropagation());
    this.toolOptions.addEventListener("contextmenu", (e) => {
      e.preventDefault();
      e.stopPropagation();
    });

    this.tabsBar = document.createElement("nav");
    this.tabsBar.className = "pryma-tabs-bar";

    this.workspace = document.createElement("div");
    this.workspace.className = "pryma-workspace";

    const toolsDock = document.createElement("div");
    toolsDock.className = "pryma-tools-dock";
    toolsDock.addEventListener("pointerdown", (e) => e.stopPropagation());
    toolsDock.addEventListener("contextmenu", (e) => {
      e.preventDefault();
      e.stopPropagation();
    });

    const topRightFloating = document.createElement("div");
    topRightFloating.className = "pryma-floating-top-right";
    topRightFloating.append(this.toolOptions, toolsDock);

    const viewport = document.createElement("main");
    viewport.className = "pryma-viewport-host";
    viewport.appendChild(topRightFloating);

    const timelineHost = document.createElement("section");
    timelineHost.className = "pryma-timeline-dock";

    this.centerCol = document.createElement("div");
    this.centerCol.className = "pryma-center-col";
    this.centerCol.append(viewport, timelineHost);

    this.galleryHost = document.createElement("section");
    this.galleryHost.className = "pryma-gallery-host";

    this.gallerySystemSlot = document.createElement("div");
    this.gallerySystemSlot.className = "pryma-gallery-system-slot";
    this.gallerySystemSlot.dataset.slot = "system-messages";
    this.gallerySystemSlot.setAttribute("aria-live", "polite");

    const leftCol = document.createElement("div");
    leftCol.className = "pryma-workspace-left";
    leftCol.append(this.tabsBar, this.galleryHost, this.centerCol);

    this.rightPanels = document.createElement("aside");
    this.rightPanels.className = "pryma-right-panels";
    this.rightDock = new RightDockManager(this.rightPanels, viewport);

    this.workspace.append(leftCol, this.rightPanels);

    this.statusBar = document.createElement("footer");
    this.statusBar.className = "pryma-statusbar";

    this.statusSize = this.createStatusItem("—");
    this.statusCoords = this.createStatusItem("X: —  Y: —");
    this.statusZoom = this.createStatusItem("100%");
    this.statusTool = this.createStatusItem(TOOL_LABELS.pencil);
    this.statusHint = this.createStatusItem(this.getToolHint("pencil"));
    this.statusHint.classList.add("pryma-status-hint");

    this.statusBar.append(
      this.statusSize,
      this.statusCoords,
      this.statusZoom,
      this.statusTool,
      this.statusHint
    );

    root.append(
      this.menuBar,
      this.workspace,
      this.statusBar
    );

    this.slots = {
      menuBar: this.menuBar,
      topMenu,
      toolOptions: this.toolOptions,
      toolsDock,
      viewport,
      timeline: timelineHost,
      rightPanels: this.rightPanels,
      registerRightPanel: (config) => this.rightDock.register(config),
      openRightPanel: (panelId) => this.rightDock.openPanel(panelId),
      closeRightPanel: (panelId) => this.rightDock.closePanel(panelId),
      registerMenuDropdown: (btn, dropdown) =>
        this.registerMenuDropdown(btn, dropdown),
      gallery: this.galleryHost,
      gallerySystemSlot: this.gallerySystemSlot,
    };

    this.optionsObserver = new MutationObserver(() =>
      this.syncToolOptionsVisibility()
    );
    this.optionsObserver.observe(this.toolOptions, {
      childList: true,
      subtree: true,
      attributes: true,
      attributeFilter: ["style"],
    });

    this.bindEvents();
    this.renderTabs(this.doc.getTabs(), this.doc.getActiveTabId());
    this.syncMode();
    this.syncToolOptionsVisibility();
    this.disposeScrollbars = initOverlayScrollbars();
  }

  dispose(): void {
    this.optionsObserver.disconnect();
    this.rightDock.destroy();
    this.disposeScrollbars();
    this.closeTabColorMenu();
    for (const unsub of this.unsubscribers) {
      unsub();
    }
    this.unsubscribers.length = 0;
  }

  private getToolHint(toolId: string): string {
    const isMac = /Mac|iPhone|iPad|iPod/i.test(navigator.platform);
    const opt = isMac ? "Option" : "Alt";
    const cmd = isMac ? "Cmd" : "Ctrl";
    switch (toolId) {
      case "pencil":
      case "airbrush":
        return `Hold ${opt}: Eyedropper  •  Hold Shift: Line  •  Hold ${cmd}: Alpha Lock`;
      case "eraser":
        return "Hold Shift: Line";
      case "marquee":
        return `Hold Shift: Add  •  Hold ${opt}: Subtract  •  RMB: Selection Menu`;
      case "lasso":
        return `Hold Shift: Add  •  Hold ${opt}: Subtract  •  Hold ${cmd}: Polygonal  •  RMB: Selection Menu`;
      case "wand":
        return `Hold Shift: Add  •  Hold ${opt}: Subtract  •  Hold ${cmd}: Toggle Contiguous  •  RMB: Selection Menu`;
      case "zoom":
        return `LMB: Zoom In  •  RMB: Zoom Out  •  Shift+Click: ±100%  •  ${opt}+LMB: Fit  •  ${opt}+RMB: 100%`;
      case "eyedropper":
        return "LMB: Primary Color  •  RMB: Secondary Color";
      case "bucket":
        return "LMB: Fill Primary  •  RMB: Fill Secondary";
      case "move":
        return `Hold Shift: Lock H/V  •  Hold ${cmd}+Shift: Lock 45°  •  Arrows: Nudge`;
      case "crop":
        return "Enter: Apply  •  Esc: Draw Crop Box";
      default:
        return "";
    }
  }

  private createStatusItem(initialText: string): HTMLElement {
    const el = document.createElement("span");
    el.className = "pryma-status-item";
    el.textContent = initialText;
    return el;
  }

  private registerMenuDropdown(
    btn: HTMLButtonElement,
    dropdown: HTMLElement
  ): MenuDropdownController {
    let open = false;
    dropdown.style.display = "none";

    const setOpen = (next: boolean) => {
      if (open === next) return;
      if (next && this.activeMenuEntry && this.activeMenuEntry.btn !== btn) {
        this.activeMenuEntry.setOpen(false);
      }
      open = next;
      dropdown.style.display = open ? "flex" : "none";
      btn.classList.toggle("is-active", open);
      if (open) {
        this.activeMenuEntry = { btn, setOpen };
      } else if (this.activeMenuEntry?.btn === btn) {
        this.activeMenuEntry = null;
      }
    };

    const onBtnPointerDown = (e: PointerEvent) => e.stopPropagation();
    const onBtnClick = (e: MouseEvent) => {
      e.stopPropagation();
      setOpen(!open);
    };
    const onBtnPointerEnter = () => {
      if (this.activeMenuEntry && this.activeMenuEntry.btn !== btn) {
        setOpen(true);
      }
    };
    const onDropdownPointerDown = (e: PointerEvent) => e.stopPropagation();

    btn.addEventListener("pointerdown", onBtnPointerDown);
    btn.addEventListener("click", onBtnClick);
    btn.addEventListener("pointerenter", onBtnPointerEnter);
    dropdown.addEventListener("pointerdown", onDropdownPointerDown);

    return {
      setOpen,
      isOpen: () => open,
      dispose: () => {
        setOpen(false);
        btn.removeEventListener("pointerdown", onBtnPointerDown);
        btn.removeEventListener("click", onBtnClick);
        btn.removeEventListener("pointerenter", onBtnPointerEnter);
        dropdown.removeEventListener("pointerdown", onDropdownPointerDown);
      },
    };
  }

  private bindEvents(): void {
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape" && this.activeMenuEntry) {
        e.preventDefault();
        this.activeMenuEntry.setOpen(false);
        return;
      }
      if ((e.metaKey || e.ctrlKey) && !e.altKey && e.code === "KeyW") {
        e.preventDefault();
        const activeId = this.doc.getActiveTabId();
        if (activeId !== null) {
          this.events.emit("tab:close-request", { tabId: activeId });
        }
      }
    };
    const onMenuOutsidePointer = (e: PointerEvent) => {
      if (!this.activeMenuEntry) return;
      if (e.target instanceof Node && !this.menuBar.contains(e.target)) {
        this.activeMenuEntry.setOpen(false);
      }
    };
    window.addEventListener("keydown", onKeyDown);
    window.addEventListener("pointerdown", onMenuOutsidePointer);

    this.unsubscribers.push(
      () => {
        window.removeEventListener("keydown", onKeyDown);
        window.removeEventListener("pointerdown", onMenuOutsidePointer);
      },
      this.events.on("settings:color-scheme-changed", () => {
        this.renderTabs(this.doc.getTabs(), this.doc.getActiveTabId());
      }),
      this.events.on("settings:handedness-changed", () => {
        this.rightDock.refreshHandedness();
      }),
      this.events.on("tabs:changed", ({ tabs, activeTabId }) => {
        this.renderTabs(tabs, activeTabId);
        this.syncMode();
      }),
      this.events.on("document:created", ({ width, height }) => {
        this.statusSize.textContent = `${width} × ${height}`;
      }),
      this.events.on("viewport:cursor", ({ x, y, inside }) => {
        this.statusCoords.textContent = inside ? `X: ${x}  Y: ${y}` : "X: —  Y: —";
      }),
      this.events.on("viewport:zoom", ({ zoom }) => {
        this.statusZoom.textContent = `${Math.round(zoom * 100)}%`;
      }),
      this.events.on("tool:changed", ({ toolId }) => {
        this.statusTool.textContent = TOOL_LABELS[toolId] ?? toolId;
        this.statusHint.textContent = this.getToolHint(toolId);
      })
    );
  }

  private syncMode(): void {
    const hasDoc = this.doc.hasActiveDocument();
    this.galleryHost.style.display = hasDoc ? "none" : "flex";
    this.centerCol.style.display = hasDoc ? "flex" : "none";
    this.rightPanels.style.display = hasDoc ? "" : "none";
    this.statusBar.style.display = hasDoc ? "flex" : "none";
    this.rightDock.setCanvasActive(hasDoc);
  }

  private syncToolOptionsVisibility(): void {
    let hasVisible = false;
    for (const child of Array.from(this.toolOptions.children)) {
      if (!(child instanceof HTMLElement)) continue;
      if (child.classList.contains("pryma-option-group")) {
        for (const sub of Array.from(child.children)) {
          if (sub instanceof HTMLElement && sub.style.display !== "none") {
            hasVisible = true;
            break;
          }
        }
      } else if (child.style.display !== "none") {
        hasVisible = true;
      }
      if (hasVisible) break;
    }
    this.toolOptions.style.display = hasVisible ? "flex" : "none";
  }

  private renderTabs(tabs: DocumentTabInfo[], activeTabId: string | null): void {
    this.tabsBar.innerHTML = "";

    const galleryTab = document.createElement("button");
    galleryTab.type = "button";
    galleryTab.className = "pryma-tab pryma-tab-pinned";
    if (activeTabId === null) galleryTab.classList.add("is-active");
    galleryTab.textContent = "Gallery";
    galleryTab.title = "Project Gallery";
    galleryTab.addEventListener("click", () => {
      this.doc.switchTab(null);
    });
    this.tabsBar.appendChild(galleryTab);

    for (const tab of tabs) {
      const tabEl = document.createElement("div");
      tabEl.className = "pryma-tab";
      if (tab.id === activeTabId) tabEl.classList.add("is-active");
      tabEl.title = tab.filePath ?? tab.name;

      if (tab.tabColor) {
        const resolvedColor = resolveUiColor(tab.tabColor);
        tabEl.style.boxShadow = `inset 0 2px 0 0 ${resolvedColor}`;
        tabEl.style.backgroundColor =
          tab.id === activeTabId
            ? this.hexToRgba(resolvedColor, 0.2)
            : this.hexToRgba(resolvedColor, 0.1);
      }

      tabEl.addEventListener("contextmenu", (e) => {
        e.preventDefault();
        this.openTabColorMenu(tab, e.clientX, e.clientY);
      });

      const labelBtn = document.createElement("button");
      labelBtn.type = "button";
      labelBtn.className = "pryma-tab-label";
      if (tab.dirty) {
        const dot = document.createElement("span");
        dot.className = "pryma-tab-dot";
        dot.title = "Unsaved changes";
        dot.style.backgroundColor = tab.tabColor
          ? resolveUiColor(tab.tabColor)
          : "var(--accent)";
        labelBtn.appendChild(dot);
      }
      labelBtn.appendChild(document.createTextNode(tab.name));
      labelBtn.addEventListener("click", () => {
        this.doc.switchTab(tab.id);
      });

      const closeBtn = document.createElement("button");
      closeBtn.type = "button";
      closeBtn.className = "pryma-tab-close";
      closeBtn.textContent = "×";
      closeBtn.title = "Close tab";
      closeBtn.addEventListener("click", (e) => {
        e.stopPropagation();
        this.events.emit("tab:close-request", { tabId: tab.id });
      });

      tabEl.append(labelBtn, closeBtn);
      this.tabsBar.appendChild(tabEl);
    }

    const addBtn = document.createElement("button");
    addBtn.type = "button";
    addBtn.className = "pryma-tab-add";
    addBtn.textContent = "+";
    addBtn.title = "New Canvas (Ctrl/Cmd+N)";
    addBtn.addEventListener("click", () => {
      this.events.emit("file:new-request", {});
    });
    this.tabsBar.appendChild(addBtn);
  }

  private openTabColorMenu(
    tab: DocumentTabInfo,
    clientX: number,
    clientY: number
  ): void {
    this.openColorMenu({
      title: "Tab Color",
      currentColor: tab.tabColor,
      clientX,
      clientY,
      onSelect: (color) => {
        this.doc.setTabColor(tab.id, color);
      },
    });
  }

  /**
   * Opens the shared tab/card color context menu (used by top tabs and Gallery cards).
   */
  openColorMenu(options: {
    title?: string;
    currentColor: string | null;
    clientX: number;
    clientY: number;
    onSelect: (color: string | null) => void;
  }): void {
    this.closeTabColorMenu();

    const menu = document.createElement("div");
    menu.className = "pryma-tab-color-menu";

    const title = document.createElement("div");
    title.className = "pryma-tab-color-title";
    title.textContent = options.title ?? "Tab Color";

    const grid = document.createElement("div");
    grid.className = "pryma-tab-color-grid";

    const currentResolved = options.currentColor
      ? resolveUiColor(options.currentColor).toLowerCase()
      : null;
    for (const color of getUiColors()) {
      const swatch = document.createElement("button");
      swatch.type = "button";
      swatch.className = "pryma-tab-color-swatch";
      if (currentResolved === color.toLowerCase()) swatch.classList.add("is-selected");
      swatch.style.backgroundColor = color;
      swatch.title = color;
      swatch.addEventListener("click", () => {
        options.onSelect(color);
        this.closeTabColorMenu();
      });
      grid.appendChild(swatch);
    }

    const resetBtn = document.createElement("button");
    resetBtn.type = "button";
    resetBtn.className = "pryma-btn-compact pryma-tab-color-reset";
    resetBtn.textContent = "Default";
    resetBtn.addEventListener("click", () => {
      options.onSelect(null);
      this.closeTabColorMenu();
    });

    menu.append(title, grid, resetBtn);
    document.body.appendChild(menu);

    const rect = menu.getBoundingClientRect();
    const left = Math.min(options.clientX, window.innerWidth - rect.width - 8);
    const top = Math.min(options.clientY, window.innerHeight - rect.height - 8);
    menu.style.left = `${Math.max(8, left)}px`;
    menu.style.top = `${Math.max(8, top)}px`;

    const onOutside = (e: PointerEvent) => {
      if (e.target instanceof Node && !menu.contains(e.target)) {
        this.closeTabColorMenu();
        window.removeEventListener("pointerdown", onOutside, true);
        window.removeEventListener("keydown", onEsc);
      }
    };
    const onEsc = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        this.closeTabColorMenu();
        window.removeEventListener("pointerdown", onOutside, true);
        window.removeEventListener("keydown", onEsc);
      }
    };

    window.addEventListener("pointerdown", onOutside, true);
    window.addEventListener("keydown", onEsc);
    this.tabContextMenu = menu;
  }

  private closeTabColorMenu(): void {
    if (this.tabContextMenu) {
      this.tabContextMenu.remove();
      this.tabContextMenu = null;
    }
  }

  private hexToRgba(hex: string, alpha: number): string {
    const clean = hex.replace("#", "");
    const r = parseInt(clean.slice(0, 2), 16);
    const g = parseInt(clean.slice(2, 4), 16);
    const b = parseInt(clean.slice(4, 6), 16);
    return `rgba(${r}, ${g}, ${b}, ${alpha})`;
  }
}
