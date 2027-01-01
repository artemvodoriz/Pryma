import { invoke } from "@tauri-apps/api/core";
import { getCurrentWindow } from "@tauri-apps/api/window";
import type { DocumentStore } from "./DocumentStore";
import type { EventBus } from "./EventBus";
import { setIcon } from "./icons";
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

const GALLERY_TAB_COLOR = "#FFD000";
const DEFAULT_TAB_COLOR = "#A1A1AA";
// Blend colored tab fills onto a solid dark base so underlying glow does not bleed through.
const TAB_BASE_RGB: [number, number, number] = [0x14, 0x14, 0x18];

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

  private readonly titleBar: HTMLElement;
  private readonly menuBar: HTMLElement;
  private readonly workspaceTop: HTMLElement;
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
  private glowInner = "rgba(255, 255, 255, 0.085)";
  private glowOuter = "rgba(255, 255, 255, 0.025)";
  private glowRaf = 0;
  private unlistenWindowResize: (() => void) | null = null;
  private readonly unsubscribers: Array<() => void> = [];

  constructor(
    root: HTMLElement,
    private readonly events: EventBus,
    private readonly doc: DocumentStore
  ) {
    root.innerHTML = "";
    root.classList.add("pryma-shell");

    const osKind = this.detectOs();
    root.classList.add(`is-os-${osKind}`);

    this.titleBar = document.createElement("header");
    this.titleBar.className = "pryma-titlebar";
    this.titleBar.setAttribute("data-tauri-drag-region", "");

    const titleBarDrag = document.createElement("div");
    titleBarDrag.className = "pryma-titlebar-drag";
    titleBarDrag.setAttribute("data-tauri-drag-region", "");

    this.menuBar = document.createElement("div");
    this.menuBar.className = "pryma-menubar";

    this.titleBar.append(this.menuBar, titleBarDrag);
    this.setupWindowControls(osKind);

    const topMenu = document.createElement("div");
    topMenu.className = "pryma-top-menu";

    this.toolOptions = document.createElement("div");
    this.toolOptions.className = "pryma-tool-options-pill";
    this.toolOptions.addEventListener("pointerdown", (e) => e.stopPropagation());
    this.toolOptions.addEventListener("contextmenu", (e) => {
      e.preventDefault();
      e.stopPropagation();
    });

    this.workspaceTop = document.createElement("div");
    this.workspaceTop.className = "pryma-workspace-top";

    this.tabsBar = document.createElement("nav");
    this.tabsBar.className = "pryma-tabs-bar";
    this.tabsBar.dataset.overlayScrollbarHPosition = "top";
    this.workspaceTop.appendChild(this.tabsBar);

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
    leftCol.append(this.galleryHost, this.centerCol);

    this.rightPanels = document.createElement("aside");
    this.rightPanels.className = "pryma-right-panels";
    this.rightDock = new RightDockManager(
      this.rightPanels,
      viewport,
      this.workspaceTop
    );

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
      this.titleBar,
      this.workspaceTop,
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
    if (this.glowRaf) {
      cancelAnimationFrame(this.glowRaf);
      this.glowRaf = 0;
    }
    this.unlistenWindowResize?.();
    this.unlistenWindowResize = null;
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
      if (e.ctrlKey && !e.metaKey && !e.altKey && e.code === "Tab") {
        const tabs = this.doc.getTabs();
        if (tabs.length === 0) return;
        e.preventDefault();
        e.stopPropagation();
        const order: Array<string | null> = [null, ...tabs.map((t) => t.id)];
        const currentIdx = order.indexOf(this.doc.getActiveTabId());
        const dir = e.shiftKey ? -1 : 1;
        const nextIdx = (currentIdx + dir + order.length) % order.length;
        this.doc.switchTab(order[nextIdx]);
        return;
      }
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
    const onTabsScroll = () => this.scheduleActiveTabGlow();
    const onWinResize = () => this.scheduleActiveTabGlow();
    const onDockIconsChanged = () => this.scheduleActiveTabGlow();
    this.tabsBar.addEventListener("scroll", onTabsScroll, { passive: true });
    this.workspaceTop.addEventListener("pryma:dock-icons-changed", onDockIconsChanged);
    window.addEventListener("resize", onWinResize);
    window.addEventListener("keydown", onKeyDown, true);
    window.addEventListener("pointerdown", onMenuOutsidePointer);

    this.unsubscribers.push(
      () => {
        this.tabsBar.removeEventListener("scroll", onTabsScroll);
        this.workspaceTop.removeEventListener("pryma:dock-icons-changed", onDockIconsChanged);
        window.removeEventListener("resize", onWinResize);
        window.removeEventListener("keydown", onKeyDown, true);
        window.removeEventListener("pointerdown", onMenuOutsidePointer);
      },
      this.events.on("settings:color-scheme-changed", () => {
        this.renderTabs(this.doc.getTabs(), this.doc.getActiveTabId());
      }),
      this.events.on("settings:handedness-changed", () => {
        this.rightDock.refreshHandedness();
        this.scheduleActiveTabGlow();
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
    const isGalleryActive = activeTabId === null;
    if (isGalleryActive) galleryTab.classList.add("is-active");
    const galleryIcon = document.createElement("span");
    galleryIcon.className = "pryma-tab-gallery-icon";
    setIcon(galleryIcon, "gallery", { size: 13 });
    galleryTab.append(galleryIcon, document.createTextNode("Gallery"));
    galleryTab.title = "Project Gallery";
    this.applyTabColorStripe(galleryTab, GALLERY_TAB_COLOR, isGalleryActive);
    galleryTab.addEventListener("click", () => {
      this.doc.switchTab(null);
    });
    galleryTab.addEventListener("contextmenu", (e) => {
      e.preventDefault();
      e.stopPropagation();
    });
    this.tabsBar.appendChild(galleryTab);

    for (const tab of tabs) {
      const tabEl = document.createElement("div");
      tabEl.className = "pryma-tab";
      if (tab.id === activeTabId) tabEl.classList.add("is-active");
      tabEl.title = tab.filePath ?? tab.name;

      const isActive = tab.id === activeTabId;
      const stripeColor = tab.tabColor
        ? resolveUiColor(tab.tabColor)
        : DEFAULT_TAB_COLOR;
      this.applyTabColorStripe(tabEl, stripeColor, isActive);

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

    const activeTabEl = this.tabsBar.querySelector<HTMLElement>(".pryma-tab.is-active");
    activeTabEl?.scrollIntoView({ block: "nearest", inline: "nearest" });

    if (activeTabId === null) {
      this.applyActiveTabGlowColors(GALLERY_TAB_COLOR, false);
    } else {
      const activeTab = tabs.find((t) => t.id === activeTabId) ?? null;
      this.applyActiveTabGlowColors(activeTab?.tabColor ?? null, true);
    }
    this.scheduleActiveTabGlow();
  }

  private applyTabColorStripe(
    el: HTMLElement,
    color: string,
    isActive: boolean
  ): void {
    const stripeColor = isActive ? color : this.hexToRgba(color, 0.5);
    el.style.borderTopColor = stripeColor;
    el.style.boxShadow = `inset 0 1px 0 0 ${stripeColor}`;
    el.style.backgroundImage = "none";
    el.style.backgroundColor = this.tabFillColor(color, isActive ? 0.3 : 0.1);
  }

  private tabFillColor(hex: string, alpha: number): string {
    const clean = hex.replace("#", "");
    const r = parseInt(clean.slice(0, 2), 16);
    const g = parseInt(clean.slice(2, 4), 16);
    const b = parseInt(clean.slice(4, 6), 16);
    const [br, bg, bb] = TAB_BASE_RGB;
    const outR = Math.round(br * (1 - alpha) + r * alpha);
    const outG = Math.round(bg * (1 - alpha) + g * alpha);
    const outB = Math.round(bb * (1 - alpha) + b * alpha);
    return `rgb(${outR}, ${outG}, ${outB})`;
  }

  private applyActiveTabGlowColors(
    tabColor: string | null,
    resolveScheme = true
  ): void {
    if (tabColor) {
      const resolved = resolveScheme ? resolveUiColor(tabColor) : tabColor;
      this.glowInner = this.hexToRgba(resolved, 0.24);
      this.glowOuter = this.hexToRgba(resolved, 0.08);
    } else {
      this.glowInner = "rgba(212, 212, 216, 0.22)";
      this.glowOuter = "rgba(212, 212, 216, 0.07)";
    }
  }

  private scheduleActiveTabGlow(): void {
    if (this.glowRaf) return;
    this.glowRaf = requestAnimationFrame(() => {
      this.glowRaf = 0;
      this.updateActiveTabGlowPosition();
    });
  }

  private updateActiveTabGlowPosition(): void {
    const titleRect = this.titleBar.getBoundingClientRect();
    const topRowRect = this.workspaceTop.getBoundingClientRect();

    const titleGradients: string[] = [];
    const topRowGradients: string[] = [];

    const activeEl = this.tabsBar.querySelector<HTMLElement>(".pryma-tab.is-active");
    if (activeEl) {
      const tabRect = activeEl.getBoundingClientRect();
      const cx = tabRect.left + tabRect.width / 2;
      const cy = tabRect.bottom;
      const rx = Math.max(96, Math.round(tabRect.width * 0.9 + 46));
      titleGradients.push(
        `radial-gradient(ellipse ${rx}px 88px at ${(cx - titleRect.left).toFixed(2)}px ${(cy - titleRect.top).toFixed(2)}px, ${this.glowInner} 0%, ${this.glowOuter} 52%, transparent 100%)`
      );
      topRowGradients.push(
        `radial-gradient(ellipse ${rx}px 88px at ${(cx - topRowRect.left).toFixed(2)}px ${(cy - topRowRect.top).toFixed(2)}px, ${this.glowInner} 0%, ${this.glowOuter} 52%, transparent 100%)`
      );
    }

    const iconWrap = this.workspaceTop.querySelector<HTMLElement>(
      ".pryma-right-icon-wrap"
    );
    if (iconWrap && !iconWrap.hidden) {
      const activeBtns = iconWrap.querySelectorAll<HTMLElement>(
        ".pryma-right-icon-btn.is-active"
      );
      for (const btn of activeBtns) {
        const btnRect = btn.getBoundingClientRect();
        const cx = btnRect.left + btnRect.width / 2;
        const cy = btnRect.top + btnRect.height / 2;
        titleGradients.push(
          `radial-gradient(ellipse 140px 64px at ${(cx - titleRect.left).toFixed(2)}px ${(cy - titleRect.top).toFixed(2)}px, rgba(79, 143, 247, 0.24) 0%, rgba(79, 143, 247, 0.08) 52%, transparent 100%)`
        );
        topRowGradients.push(
          `radial-gradient(ellipse 140px 64px at ${(cx - topRowRect.left).toFixed(2)}px ${(cy - topRowRect.top).toFixed(2)}px, rgba(79, 143, 247, 0.24) 0%, rgba(79, 143, 247, 0.08) 52%, transparent 100%)`
        );
      }
    }

    this.titleBar.style.backgroundImage = titleGradients.join(", ") || "none";
    this.workspaceTop.style.backgroundImage = topRowGradients.join(", ") || "none";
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

  private detectOs(): "macos" | "windows" | "linux" {
    const ua = navigator.userAgent.toLowerCase();
    if (ua.includes("mac")) return "macos";
    if (ua.includes("win")) return "windows";
    return "linux";
  }

  private setupWindowControls(osKind: "macos" | "windows" | "linux"): void {
    const isTauri =
      typeof window !== "undefined" && "__TAURI_INTERNALS__" in window;
    if (!isTauri) return;

    const appWindow = getCurrentWindow();

    if (osKind === "macos") {
      const syncFullscreen = async () => {
        try {
          const isFs = await appWindow.isFullscreen();
          this.titleBar.classList.toggle("is-fullscreen", isFs);
        } catch {
          // Ignore transient window state errors
        }
      };
      void syncFullscreen();
      void appWindow.onResized(() => {
        void syncFullscreen();
      }).then((unlisten) => {
        this.unlistenWindowResize = unlisten;
      });
      return;
    }

    const controls = document.createElement("div");
    controls.className = "pryma-titlebar-win-controls";

    const minBtn = document.createElement("button");
    minBtn.type = "button";
    minBtn.className = "pryma-titlebar-win-btn is-minimize";
    minBtn.title = "Minimize";
    minBtn.setAttribute("aria-label", "Minimize window");
    setIcon(minBtn, "winMinimize");
    minBtn.addEventListener("click", () => {
      void appWindow.minimize();
    });

    const maxBtn = document.createElement("button");
    maxBtn.type = "button";
    maxBtn.className = "pryma-titlebar-win-btn is-maximize";
    maxBtn.title = "Maximize";
    maxBtn.setAttribute("aria-label", "Maximize window");
    setIcon(maxBtn, "winMaximize");
    maxBtn.addEventListener("click", () => {
      void appWindow.toggleMaximize();
    });

    const closeBtn = document.createElement("button");
    closeBtn.type = "button";
    closeBtn.className = "pryma-titlebar-win-btn is-close";
    closeBtn.title = "Close";
    closeBtn.setAttribute("aria-label", "Close window");
    setIcon(closeBtn, "close");
    closeBtn.addEventListener("click", () => {
      void appWindow.close();
    });

    controls.append(minBtn, maxBtn, closeBtn);
    this.titleBar.append(controls);

    if (osKind === "linux") {
      void invoke<string>("get_window_controls_side")
        .then((side) => {
          this.titleBar.classList.toggle("is-controls-left", side === "left");
        })
        .catch(() => {
          // Default to right-side controls when desktop layout cannot be queried
        });
    }

    const syncMaximized = async () => {
      try {
        const maximized = await appWindow.isMaximized();
        setIcon(maxBtn, maximized ? "winRestore" : "winMaximize");
        maxBtn.title = maximized ? "Restore" : "Maximize";
        maxBtn.setAttribute(
          "aria-label",
          maximized ? "Restore window" : "Maximize window"
        );
      } catch {
        // Ignore transient window state errors
      }
    };
    void syncMaximized();
    void appWindow.onResized(() => {
      void syncMaximized();
    }).then((unlisten) => {
      this.unlistenWindowResize = unlisten;
    });
  }
}
