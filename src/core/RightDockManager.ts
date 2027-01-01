import type { RightPanelConfig } from "./types";
import { CURSOR_EW_RESIZE } from "./cursors";
import { setIcon } from "./icons";

type DockZone = "icon" | "pinned";

interface SavedDockLayout {
  iconOrder: string[];
  pinnedOrder: string[];
  dockWidth?: number;
}

interface RegisteredPanel {
  config: RightPanelConfig;
  iconBtn: HTMLButtonElement;
  pinBtn: HTMLButtonElement | null;
  headerEl: HTMLElement | null;
}

export const STORAGE_RIGHT_DOCK_KEY = "pryma.rightDockLayout.v1";
const MIN_DOCK_WIDTH = 240;
const MAX_DOCK_WIDTH = 520;
/**
 * Layer-contextual panel icons kept stationary next to Layers in fixed order
 * and excluded from drag-and-drop reordering.
 */
const FIXED_LAYER_PANEL_ORDER: readonly string[] = [
  "fx",
  "shapes",
  "mod-smart-object",
];

/**
 * Manages Photoshop-style right-side dockable panels:
 * - Collapsed vertical icon strip with focus-dismissed flyout popovers
 * - Pinned far-right column for stacking always-open panels
 * - Drag-and-drop & 1-click pinning/collapsing with localStorage persistence
 */
export class RightDockManager {
  private readonly panels = new Map<string, RegisteredPanel>();
  private readonly visiblePanelIds = new Set<string>();
  private iconOrder: string[] = [];
  private pinnedOrder: string[] = [];
  private openFlyoutId: string | null = null;
  private canvasActive = true;
  private savedLayout: SavedDockLayout;
  private dockWidth = MIN_DOCK_WIDTH;

  private readonly iconDockWrap: HTMLElement;
  private readonly iconDockEl: HTMLElement;
  private readonly iconInsertLineEl: HTMLElement;
  private readonly flyoutEl: HTMLElement;
  private readonly flyoutResizeEl: HTMLElement;
  private readonly pinnedDockEl: HTMLElement;
  private readonly pinnedResizeEl: HTMLElement;
  private readonly pinnedInsertLineEl: HTMLElement;
  private readonly rightEdgeDropEl: HTMLElement;

  private suppressNextClick = false;
  private resizeState: {
    startX: number;
    startWidth: number;
  } | null = null;
  private dragState: {
    panelId: string;
    sourceZone: DockZone;
    startX: number;
    startY: number;
    active: boolean;
    ghostEl: HTMLElement | null;
    targetZone: DockZone | null;
    targetIndex: number;
  } | null = null;

  constructor(
    private readonly hostEl: HTMLElement,
    private readonly viewportEl?: HTMLElement,
    private readonly topIconHostEl?: HTMLElement
  ) {
    this.savedLayout = this.loadLayout();
    this.dockWidth = this.clampDockWidth(this.savedLayout.dockWidth ?? MIN_DOCK_WIDTH);

    this.iconDockWrap = document.createElement("div");
    this.iconDockWrap.className = "pryma-right-icon-wrap";

    this.iconDockEl = document.createElement("div");
    this.iconDockEl.className = "pryma-right-icon-dock";

    this.iconInsertLineEl = document.createElement("div");
    this.iconInsertLineEl.className = "pryma-dock-insert-line";
    this.iconInsertLineEl.hidden = true;

    this.flyoutEl = document.createElement("div");
    this.flyoutEl.className = "pryma-right-flyout";
    this.flyoutEl.hidden = true;

    this.flyoutResizeEl = this.createResizeHandle();

    this.iconDockWrap.append(this.iconDockEl);

    this.pinnedDockEl = document.createElement("div");
    this.pinnedDockEl.className = "pryma-right-pinned-dock";

    this.pinnedResizeEl = this.createResizeHandle();

    this.pinnedInsertLineEl = document.createElement("div");
    this.pinnedInsertLineEl.className = "pryma-dock-insert-line";
    this.pinnedInsertLineEl.hidden = true;

    this.rightEdgeDropEl = document.createElement("div");
    this.rightEdgeDropEl.className = "pryma-right-drop-edge";
    this.rightEdgeDropEl.hidden = true;

    if (this.topIconHostEl) {
      this.topIconHostEl.appendChild(this.iconDockWrap);
      this.hostEl.append(this.pinnedDockEl, this.rightEdgeDropEl);
    } else {
      this.hostEl.append(this.iconDockWrap, this.pinnedDockEl, this.rightEdgeDropEl);
    }
    this.hostEl.addEventListener("contextmenu", (e) => e.preventDefault());
    document.body.appendChild(this.flyoutEl);

    this.applyDockWidth();
    this.bindGlobalEvents();
    this.render();
  }

  register(config: RightPanelConfig): void {
    if (this.panels.has(config.id)) return;
    const dockable = Boolean(config.dockable);

    const iconBtn = document.createElement("button");
    iconBtn.type = "button";
    iconBtn.className = "pryma-right-icon-btn";
    iconBtn.dataset.panelId = config.id;
    iconBtn.title = config.title;
    iconBtn.setAttribute("aria-label", config.title);
    if (config.iconId) {
      setIcon(iconBtn, config.iconId);
    } else {
      iconBtn.innerHTML = config.iconSvg;
    }
    iconBtn.addEventListener("click", () => {
      if (this.suppressNextClick) {
        this.suppressNextClick = false;
        return;
      }
      this.togglePanel(config.id);
    });

    const headerEl = config.element.querySelector<HTMLElement>(".pryma-panel-header");
    const pinBtn = dockable ? this.injectPinButton(headerEl, config.id) : null;
    if (headerEl) {
      if (!dockable) {
        headerEl.classList.add("is-not-dockable");
      } else {
        headerEl.classList.add("is-fixed-dock");
      }
    }

    const entry: RegisteredPanel = { config, iconBtn, pinBtn, headerEl };
    this.panels.set(config.id, entry);

    if (!dockable && !this.isFixedIcon(config.id)) {
      this.bindDragSource(iconBtn, config.id, () => "icon");
    }

    this.iconOrder.push(config.id);
    this.sortOrderBySaved(this.iconOrder, this.savedLayout.iconOrder);
    this.partitionIconOrder();

    if (dockable && this.savedLayout.pinnedOrder.includes(config.id)) {
      this.pinnedOrder.push(config.id);
      this.sortOrderBySaved(this.pinnedOrder, this.savedLayout.pinnedOrder);
    }

    this.render();
  }

  destroy(): void {
    window.removeEventListener("pointermove", this.onGlobalPointerMove);
    window.removeEventListener("pointerup", this.onGlobalPointerUp);
    window.removeEventListener("resize", this.onWindowResize);
    this.flyoutEl.remove();
  }

  /** Re-renders icon ordering and flyout placement after a handedness toggle. */
  refreshHandedness(): void {
    this.render();
  }

  private isLeftHanded(): boolean {
    return Boolean(this.hostEl.closest(".pryma-shell.is-left-handed"));
  }

  /**
   * Controls whether the canvas workspace is active.
   * When switching away (e.g., to the Gallery), any open flyout popover is closed
   * so canvas panels never overlap non-canvas views.
   */
  setCanvasActive(active: boolean): void {
    if (this.canvasActive === active) return;
    this.canvasActive = active;
    if (!active) {
      this.openFlyoutId = null;
    }
    this.render();
  }

  private isDockable(panelId: string): boolean {
    return Boolean(this.panels.get(panelId)?.config.dockable);
  }

  private isFixedIcon(panelId: string): boolean {
    return FIXED_LAYER_PANEL_ORDER.includes(panelId);
  }

  private getFixedIcons(): string[] {
    return FIXED_LAYER_PANEL_ORDER.filter((id) => this.panels.has(id));
  }

  private getIconGroup(panelId: string): string[] {
    if (this.isFixedIcon(panelId)) return [];
    const dockable = this.isDockable(panelId);
    return this.iconOrder.filter(
      (id) => !this.isFixedIcon(id) && this.isDockable(id) === dockable
    );
  }

  private partitionIconOrder(): void {
    const dockable = this.iconOrder.filter((id) => this.isDockable(id));
    const fixed = this.getFixedIcons();
    const flyout = this.iconOrder.filter(
      (id) => !this.isDockable(id) && !this.isFixedIcon(id)
    );
    this.iconOrder = [...dockable, ...fixed, ...flyout];
  }

  private getZone(panelId: string): DockZone {
    return this.pinnedOrder.includes(panelId) ? "pinned" : "icon";
  }

  private togglePanel(panelId: string): void {
    if (!this.canvasActive || !this.panels.has(panelId)) return;
    if (this.isDockable(panelId)) {
      this.togglePin(panelId);
      return;
    }
    this.openFlyoutId = this.openFlyoutId === panelId ? null : panelId;
    this.render();
  }

  /**
   * Opens the requested panel. Dockable panels (e.g. Layers) always open pinned
   * on the right; non-dockable panels open as a flyout popover.
   */
  openPanel(panelId: string): void {
    if (!this.canvasActive || !this.panels.has(panelId)) return;
    if (this.isDockable(panelId)) {
      if (this.getZone(panelId) !== "pinned") {
        this.movePanel(panelId, "pinned", this.pinnedOrder.length);
      }
      return;
    }
    if (this.getZone(panelId) === "icon") {
      this.openFlyoutId = panelId;
      this.render();
    }
  }

  /**
   * Closes the requested panel (unpins dockable panels or closes flyouts).
   */
  closePanel(panelId: string): void {
    if (this.isDockable(panelId)) {
      if (this.getZone(panelId) === "pinned") {
        this.movePanel(panelId, "icon", this.getIconGroup(panelId).length);
      }
      return;
    }
    if (this.openFlyoutId === panelId) {
      this.openFlyoutId = null;
      this.render();
    }
  }

  private togglePin(panelId: string): void {
    if (!this.isDockable(panelId)) return;
    const currentZone = this.getZone(panelId);
    if (currentZone === "icon") {
      this.movePanel(panelId, "pinned", this.pinnedOrder.length);
    } else {
      this.movePanel(panelId, "icon", this.getIconGroup(panelId).length);
    }
  }

  private movePanel(panelId: string, targetZone: DockZone, targetIndex: number): void {
    if (this.isFixedIcon(panelId)) return;
    if (targetZone === "pinned" && !this.isDockable(panelId)) return;

    const dockable = this.isDockable(panelId);
    this.pinnedOrder = this.pinnedOrder.filter((id) => id !== panelId);
    if (!dockable) {
      this.iconOrder = this.iconOrder.filter((id) => id !== panelId);
    }

    if (targetZone === "pinned") {
      const clampedIndex = Math.max(0, Math.min(this.pinnedOrder.length, targetIndex));
      this.pinnedOrder.splice(clampedIndex, 0, panelId);
      if (this.openFlyoutId === panelId) {
        this.openFlyoutId = null;
      }
    } else if (!dockable) {
      const dockableIcons = this.iconOrder.filter((id) => this.isDockable(id));
      const fixedIcons = this.getFixedIcons();
      const flyoutIcons = this.iconOrder.filter(
        (id) => !this.isDockable(id) && !this.isFixedIcon(id)
      );
      const clampedIndex = Math.max(0, Math.min(flyoutIcons.length, targetIndex));
      flyoutIcons.splice(clampedIndex, 0, panelId);
      this.iconOrder = [...dockableIcons, ...fixedIcons, ...flyoutIcons];
    }

    this.saveLayout();
    this.render();
  }

  private injectPinButton(headerEl: HTMLElement | null, panelId: string): HTMLButtonElement {
    const pinBtn = document.createElement("button");
    pinBtn.type = "button";
    pinBtn.className = "pryma-icon-btn pryma-panel-pin-btn";
    pinBtn.addEventListener("click", (e) => {
      e.stopPropagation();
      this.togglePin(panelId);
    });

    if (!headerEl) return pinBtn;

    let actionsEl = headerEl.querySelector<HTMLElement>(".pryma-panel-actions");
    if (!actionsEl) {
      // Ensure plain-text headers keep their label in a span before appending actions
      if (headerEl.childNodes.length === 1 && headerEl.firstChild?.nodeType === Node.TEXT_NODE) {
        const label = document.createElement("span");
        label.textContent = headerEl.textContent ?? "";
        headerEl.textContent = "";
        headerEl.appendChild(label);
      }
      actionsEl = document.createElement("div");
      actionsEl.className = "pryma-panel-actions";
      headerEl.appendChild(actionsEl);
    }

    actionsEl.appendChild(pinBtn);
    return pinBtn;
  }

  private bindDragSource(
    el: HTMLElement,
    panelId: string,
    getSourceZone: () => DockZone
  ): void {
    el.addEventListener("pointerdown", (e: PointerEvent) => {
      if (e.button !== 0) return;
      const target = e.target as HTMLElement;
      // Ignore clicks on nested buttons or inputs inside a panel header
      if (el !== target && target.closest("button, input, select, a")) return;

      this.dragState = {
        panelId,
        sourceZone: getSourceZone(),
        startX: e.clientX,
        startY: e.clientY,
        active: false,
        ghostEl: null,
        targetZone: null,
        targetIndex: 0,
      };
    });
  }

  private bindGlobalEvents(): void {
    window.addEventListener("pointermove", this.onGlobalPointerMove);
    window.addEventListener("pointerup", this.onGlobalPointerUp);
    window.addEventListener("resize", this.onWindowResize);
  }

  private readonly onWindowResize = (): void => {
    if (!this.flyoutEl.hidden) {
      this.positionFlyout();
    }
  };

  private readonly onGlobalPointerMove = (e: PointerEvent): void => {
    if (this.resizeState) {
      const dx = this.isLeftHanded()
        ? e.clientX - this.resizeState.startX
        : this.resizeState.startX - e.clientX;
      this.dockWidth = this.clampDockWidth(this.resizeState.startWidth + dx);
      this.applyDockWidth();
      return;
    }

    if (!this.dragState) return;

    const dx = e.clientX - this.dragState.startX;
    const dy = e.clientY - this.dragState.startY;
    if (!this.dragState.active) {
      if (Math.hypot(dx, dy) < 6) return;
      this.dragState.active = true;
      this.startDragVisuals(this.dragState.panelId);
    }

    if (this.dragState.ghostEl) {
      const ghostRect = this.dragState.ghostEl.getBoundingClientRect();
      const left = this.isLeftHanded()
        ? Math.min(window.innerWidth - ghostRect.width - 8, e.clientX + 12)
        : Math.max(8, e.clientX - ghostRect.width - 12);
      this.dragState.ghostEl.style.left = `${left}px`;
      this.dragState.ghostEl.style.top = `${e.clientY + 12}px`;
    }

    this.updateDropTarget(e.clientX, e.clientY);
  };

  private readonly onGlobalPointerUp = (): void => {
    if (this.resizeState) {
      this.resizeState = null;
      document.body.style.cursor = "";
      this.saveLayout();
      return;
    }

    if (!this.dragState) return;
    const state = this.dragState;
    this.dragState = null;

    if (!state.active) return;

    this.suppressNextClick = true;
    queueMicrotask(() => {
      this.suppressNextClick = false;
    });

    state.ghostEl?.remove();
    this.clearDropHighlights();

    if (state.targetZone) {
      this.movePanel(state.panelId, state.targetZone, state.targetIndex);
    }
  };

  private startDragVisuals(panelId: string): void {
    const panel = this.panels.get(panelId);
    if (!panel || !this.dragState) return;

    const ghost = document.createElement("div");
    ghost.className = "pryma-right-drag-ghost";
    ghost.innerHTML = `${panel.config.iconSvg}<span>${panel.config.title}</span>`;
    document.body.appendChild(ghost);
    this.dragState.ghostEl = ghost;

    this.rightEdgeDropEl.hidden = !this.isDockable(panelId);
    if (this.iconOrder.length === 0) {
      this.iconDockWrap.hidden = false;
    }
  }

  private updateDropTarget(clientX: number, clientY: number): void {
    if (!this.dragState) return;

    const pinnedRect = this.pinnedDockEl.getBoundingClientRect();
    const iconRect = this.iconDockEl.getBoundingClientRect();
    const hasPinned = this.pinnedOrder.length > 0;
    const canPin = this.isDockable(this.dragState.panelId);
    const iconGroup = this.getIconGroup(this.dragState.panelId);

    let targetZone: DockZone | null = null;
    let targetIndex = 0;

    const leftHanded = this.isLeftHanded();
    const overIcon =
      clientY >= iconRect.top - 12 &&
      clientY <= iconRect.bottom + 8 &&
      (leftHanded ? clientX <= iconRect.right + 16 : clientX >= iconRect.left - 16);
    const overPinned =
      hasPinned &&
      canPin &&
      (leftHanded ? clientX <= pinnedRect.right + 16 : clientX >= pinnedRect.left - 16) &&
      clientY > iconRect.bottom + 8;

    if (overIcon) {
      targetZone = "icon";
      targetIndex = this.computeInsertIndex(iconGroup, clientX, clientY, "icon");
    } else if (
      overPinned ||
      (canPin && (leftHanded ? clientX <= 48 : clientX >= window.innerWidth - 48))
    ) {
      targetZone = "pinned";
      targetIndex = this.computeInsertIndex(this.pinnedOrder, clientX, clientY, "pinned");
    }

    this.dragState.targetZone = targetZone;
    this.dragState.targetIndex = targetIndex;

    this.iconDockEl.classList.toggle("is-drop-target", targetZone === "icon");
    this.pinnedDockEl.classList.toggle("is-drop-target", targetZone === "pinned");
    this.rightEdgeDropEl.classList.toggle(
      "is-active",
      targetZone === "pinned" && this.pinnedOrder.length === 0
    );

    this.updateInsertLine(
      this.pinnedInsertLineEl,
      this.pinnedOrder,
      targetZone === "pinned" ? targetIndex : null,
      "pinned"
    );
    this.updateInsertLine(
      this.iconInsertLineEl,
      iconGroup,
      targetZone === "icon" ? targetIndex : null,
      "icon"
    );
  }

  private updateInsertLine(
    lineEl: HTMLElement,
    order: string[],
    insertIndex: number | null,
    zone: DockZone
  ): void {
    if (insertIndex === null) {
      lineEl.hidden = true;
      return;
    }

    const isHorizontalIcon = zone === "icon";
    lineEl.classList.toggle("is-vertical", isHorizontalIcon);

    const filtered = order.filter((id) => id !== this.dragState?.panelId);
    if (filtered.length === 0) {
      if (zone === "icon") {
        lineEl.style.top = "3px";
        lineEl.style.left = "3px";
        lineEl.hidden = false;
      } else {
        lineEl.hidden = true;
      }
      return;
    }

    const getEl = (id: string): HTMLElement | null => {
      const entry = this.panels.get(id);
      if (!entry) return null;
      return zone === "icon" ? entry.iconBtn : entry.config.element;
    };

    if (isHorizontalIcon) {
      let x = 0;
      if (insertIndex <= 0) {
        const firstEl = getEl(filtered[0]);
        x = firstEl ? Math.max(1, firstEl.offsetLeft) : 1;
      } else if (insertIndex >= filtered.length) {
        const lastEl = getEl(filtered[filtered.length - 1]);
        x = lastEl ? lastEl.offsetLeft + lastEl.offsetWidth - 2 : 1;
      } else {
        const nextEl = getEl(filtered[insertIndex]);
        x = nextEl ? nextEl.offsetLeft - 1 : 1;
      }
      lineEl.style.left = `${x}px`;
      lineEl.style.top = "3px";
      lineEl.hidden = false;
      return;
    }

    let y = 0;
    if (insertIndex <= 0) {
      const firstEl = getEl(filtered[0]);
      y = firstEl ? Math.max(1, firstEl.offsetTop) : 1;
    } else if (insertIndex >= filtered.length) {
      const lastEl = getEl(filtered[filtered.length - 1]);
      y = lastEl ? lastEl.offsetTop + lastEl.offsetHeight - 2 : 1;
    } else {
      const nextEl = getEl(filtered[insertIndex]);
      y = nextEl ? nextEl.offsetTop - 1 : 1;
    }

    lineEl.style.left = "3px";
    lineEl.style.top = `${y}px`;
    lineEl.hidden = false;
  }

  private computeInsertIndex(
    order: string[],
    clientX: number,
    clientY: number,
    zone: DockZone
  ): number {
    const isHorizontalIcon = zone === "icon";
    let idx = 0;
    for (const id of order) {
      if (id === this.dragState?.panelId) continue;
      const entry = this.panels.get(id);
      if (!entry) continue;
      const el = zone === "icon" ? entry.iconBtn : entry.config.element;
      const rect = el.getBoundingClientRect();
      if (isHorizontalIcon) {
        if (clientX > rect.left + rect.width / 2) idx++;
      } else {
        if (clientY > rect.top + rect.height / 2) idx++;
      }
    }
    return idx;
  }

  private clearDropHighlights(): void {
    this.iconDockEl.classList.remove("is-drop-target");
    this.pinnedDockEl.classList.remove("is-drop-target");
    this.rightEdgeDropEl.classList.remove("is-active");
    this.rightEdgeDropEl.hidden = true;
    this.iconInsertLineEl.hidden = true;
    this.pinnedInsertLineEl.hidden = true;
    this.iconDockWrap.hidden = !this.canvasActive || this.iconOrder.length === 0;
  }

  private positionFlyout(): void {
    const vp = this.viewportEl;
    if (!vp) return;
    const vpRect = vp.getBoundingClientRect();
    const toolsDock = vp.querySelector(".pryma-tools-dock");
    const toolOptions = vp.querySelector(".pryma-tool-options-pill");

    const toolsRect =
      toolsDock instanceof HTMLElement ? toolsDock.getBoundingClientRect() : null;
    const optionsRect =
      toolOptions instanceof HTMLElement
        ? toolOptions.getBoundingClientRect()
        : null;

    const leftHanded = this.isLeftHanded();
    const topEdge =
      optionsRect && optionsRect.height > 0
        ? optionsRect.bottom + 8
        : toolsRect
          ? toolsRect.top
          : vpRect.top + 8;
    // Allow flyout panels to extend over the timeline dock to maximize height and avoid unnecessary scrolling.
    const maxH = Math.max(160, window.innerHeight - topEdge - 12);

    const activeFlyout =
      this.openFlyoutId ? this.panels.get(this.openFlyoutId) : undefined;
    const desiredWidth = activeFlyout?.config.flyoutWidth ?? this.dockWidth;

    this.flyoutEl.classList.toggle("is-left-handed", leftHanded);
    if (leftHanded) {
      const leftEdge = toolsRect ? toolsRect.right + 8 : vpRect.left + 8;
      const maxAvailWidth = Math.max(MIN_DOCK_WIDTH, vpRect.right - leftEdge - 8);
      const effectiveWidth = Math.min(desiredWidth, maxAvailWidth);
      this.flyoutEl.style.width = `${Math.round(effectiveWidth)}px`;
      this.flyoutEl.style.top = `${Math.round(topEdge)}px`;
      this.flyoutEl.style.left = `${Math.round(leftEdge)}px`;
      this.flyoutEl.style.right = "auto";
    } else {
      const rightEdge = toolsRect ? toolsRect.left - 8 : vpRect.right - 8;
      const maxAvailWidth = Math.max(MIN_DOCK_WIDTH, rightEdge - vpRect.left - 8);
      const effectiveWidth = Math.min(desiredWidth, maxAvailWidth);
      this.flyoutEl.style.width = `${Math.round(effectiveWidth)}px`;
      this.flyoutEl.style.top = `${Math.round(topEdge)}px`;
      this.flyoutEl.style.left = "auto";
      this.flyoutEl.style.right = `${Math.round(window.innerWidth - rightEdge)}px`;
    }
    this.flyoutEl.style.maxHeight = `${Math.round(maxH)}px`;
    this.flyoutResizeEl.hidden = Boolean(activeFlyout?.config.flyoutWidth);
  }

  private render(): void {
    const hasPinned = this.pinnedOrder.length > 0;
    this.hostEl.classList.toggle("has-pinned", hasPinned);

    // 1. Render icon strip (always horizontal in the top row beside tabs):
    // Right-handed: flyout icons | [fx, shapes, mod-smart-object] [Layers]
    // Left-handed: [Layers] [fx, shapes, mod-smart-object] | flyout icons
    this.iconDockEl.innerHTML = "";
    const dockableIcons = this.iconOrder.filter((id) => this.isDockable(id));
    const fixedLayerIcons = this.getFixedIcons();
    const flyoutIcons = this.iconOrder.filter(
      (id) => !this.isDockable(id) && !this.isFixedIcon(id)
    );
    const appendIcon = (id: string, isFirstDockable = false) => {
      const entry = this.panels.get(id);
      if (!entry) return;
      const dockable = this.isDockable(id);
      const isActive = dockable
        ? this.pinnedOrder.includes(id)
        : this.openFlyoutId === id;
      entry.iconBtn.classList.toggle("is-active", isActive);
      entry.iconBtn.classList.toggle("is-dockable-first", isFirstDockable);
      if (entry.pinBtn) {
        setIcon(entry.pinBtn, "dockCollapse");
        entry.pinBtn.title = "Collapse to icon strip";
      }
      this.iconDockEl.appendChild(entry.iconBtn);
    };
    const appendSep = () => {
      const sep = document.createElement("div");
      sep.className = "pryma-right-icon-sep";
      this.iconDockEl.appendChild(sep);
    };

    const hasLayerCluster = dockableIcons.length > 0 || fixedLayerIcons.length > 0;
    if (this.isLeftHanded()) {
      dockableIcons.forEach((id, i) => appendIcon(id, i === 0));
      for (const id of fixedLayerIcons) appendIcon(id);
      if (hasLayerCluster && flyoutIcons.length > 0) appendSep();
      for (const id of flyoutIcons) appendIcon(id);
    } else {
      for (const id of flyoutIcons) appendIcon(id);
      if (flyoutIcons.length > 0 && hasLayerCluster) appendSep();
      for (const id of fixedLayerIcons) appendIcon(id);
      dockableIcons.forEach((id, i) => appendIcon(id, i === 0));
    }
    this.iconDockEl.appendChild(this.iconInsertLineEl);
    this.iconDockWrap.hidden = !this.canvasActive || this.iconOrder.length === 0;
    this.topIconHostEl?.dispatchEvent(new CustomEvent("pryma:dock-icons-changed"));

    const nextVisibleIds = new Set<string>();
    const activeFlyout =
      this.canvasActive &&
      this.openFlyoutId &&
      !this.isDockable(this.openFlyoutId) &&
      this.iconOrder.includes(this.openFlyoutId)
        ? this.panels.get(this.openFlyoutId)
        : undefined;
    if (activeFlyout) nextVisibleIds.add(activeFlyout.config.id);
    for (const id of this.pinnedOrder) {
      if (this.panels.has(id)) nextVisibleIds.add(id);
    }

    // Notify panels that are no longer visible
    for (const id of this.visiblePanelIds) {
      if (!nextVisibleIds.has(id)) {
        this.panels.get(id)?.config.onHide?.();
      }
    }

    // 2. Render pinned far-right dock first so flyout positioning sees the updated viewport rect
    this.pinnedDockEl.innerHTML = "";
    this.pinnedDockEl.appendChild(this.pinnedResizeEl);
    for (const id of this.pinnedOrder) {
      const entry = this.panels.get(id);
      if (!entry) continue;
      if (entry.pinBtn) {
        setIcon(entry.pinBtn, "dockCollapse");
        entry.pinBtn.title = "Collapse to icon strip";
      }
      this.pinnedDockEl.appendChild(entry.config.element);
      entry.config.onShow?.();
    }
    this.pinnedDockEl.appendChild(this.pinnedInsertLineEl);
    this.pinnedDockEl.hidden = !hasPinned;

    // 3. Render flyout if a non-dockable icon panel is open and canvas is active
    this.flyoutEl.innerHTML = "";
    if (activeFlyout) {
      this.flyoutEl.append(this.flyoutResizeEl, activeFlyout.config.element);
      this.flyoutEl.hidden = false;
      this.positionFlyout();
      activeFlyout.config.onShow?.();
      requestAnimationFrame(() => {
        this.positionFlyout();
        activeFlyout.config.onShow?.();
      });
    } else {
      this.flyoutEl.hidden = true;
    }

    this.visiblePanelIds.clear();
    for (const id of nextVisibleIds) this.visiblePanelIds.add(id);
  }

  private createResizeHandle(): HTMLElement {
    const handle = document.createElement("div");
    handle.className = "pryma-right-resize-handle";
    handle.title = "Drag to resize panel width";
    handle.addEventListener("pointerdown", (e: PointerEvent) => {
      if (e.button !== 0) return;
      e.preventDefault();
      e.stopPropagation();
      this.resizeState = {
        startX: e.clientX,
        startWidth: this.dockWidth,
      };
      document.body.style.cursor = CURSOR_EW_RESIZE;
    });
    return handle;
  }

  private clampDockWidth(width: number): number {
    return Math.max(MIN_DOCK_WIDTH, Math.min(MAX_DOCK_WIDTH, Math.round(width)));
  }

  private applyDockWidth(): void {
    const px = `${this.dockWidth}px`;
    this.pinnedDockEl.style.width = px;
    const activeFlyout =
      this.openFlyoutId ? this.panels.get(this.openFlyoutId) : undefined;
    if (!activeFlyout?.config.flyoutWidth) {
      this.flyoutEl.style.width = px;
    }
  }

  private sortOrderBySaved(list: string[], saved: string[]): void {
    list.sort((a, b) => saved.indexOf(a) - saved.indexOf(b));
  }

  private loadLayout(): SavedDockLayout {
    try {
      const raw = localStorage.getItem(STORAGE_RIGHT_DOCK_KEY);
      if (!raw) return { iconOrder: [], pinnedOrder: [] };
      const parsed = JSON.parse(raw) as Partial<SavedDockLayout>;
      return {
        iconOrder: Array.isArray(parsed.iconOrder) ? parsed.iconOrder : [],
        pinnedOrder: Array.isArray(parsed.pinnedOrder) ? parsed.pinnedOrder : [],
        dockWidth: typeof parsed.dockWidth === "number" ? parsed.dockWidth : MIN_DOCK_WIDTH,
      };
    } catch {
      return { iconOrder: [], pinnedOrder: [], dockWidth: MIN_DOCK_WIDTH };
    }
  }

  private saveLayout(): void {
    try {
      const data: SavedDockLayout = {
        iconOrder: [...this.iconOrder],
        pinnedOrder: [...this.pinnedOrder],
        dockWidth: this.dockWidth,
      };
      localStorage.setItem(STORAGE_RIGHT_DOCK_KEY, JSON.stringify(data));
    } catch {
      // Ignore storage quota errors
    }
  }
}
