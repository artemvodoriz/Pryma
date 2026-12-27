import {
  attachBlockingModalGuards,
  attachFloatingWindowDrag,
  collectUsedSmartSourceIds,
  deleteRecovery,
  hasBlockingModalOpen,
  listRecoveries,
  resolveUiColor,
  saveRecovery,
  setIcon,
  type DocumentState,
  type PrymaHub,
  type PrymaModule,
  type RecoveryEntry,
  type SmartObjectFormat,
  type SmartObjectStatus,
} from "../../core";
import { deleteDraft, loadDraft, saveDraft } from "./draftStore";
import { GalleryTipsWidget } from "./GalleryTipsWidget";
import { countLayers, renderDocumentPreview } from "./preview";

const STORAGE_KEY = "pryma:gallery:v1";
const KOFI_URL = "https://ko-fi.com/artemvodoriz";

export interface GallerySmartObjectEntry {
  id: string;
  name: string;
  kind: "embedded" | "linked";
  format: SmartObjectFormat;
  naturalWidth: number;
  naturalHeight: number;
  frameCount: number;
  relativePath?: string;
  absolutePath?: string;
  status?: SmartObjectStatus;
  previewDataUrl?: string;
}

export interface GalleryItem {
  id: string;
  name: string;
  description: string;
  filePath: string | null;
  tabColor?: string | null;
  previewDataUrl: string;
  width: number;
  height: number;
  updatedAt: number;
  smartObjects?: GallerySmartObjectEntry[];
}

/**
 * Gallery module: displays a persistent catalog of created/opened projects
 * with pixel previews, editable descriptions, and file paths.
 */
export class GalleryModule implements PrymaModule {
  readonly id = "mod-gallery";

  private hub!: PrymaHub;
  private container!: HTMLElement;
  private gridEl!: HTMLElement;
  private promoEl!: HTMLElement;
  private tipsWidget: GalleryTipsWidget | null = null;
  private recoveryBarEl!: HTMLElement;
  private errorBarEl!: HTMLElement;
  private errorTextEl!: HTMLElement;
  private errorSource: "save" | "load" | "delete" | "recovery" | null = null;
  private confirmCleanup: (() => void) | null = null;
  private lastConfirmPos: { left: number; top: number } | null = null;
  private items: GalleryItem[] = [];
  private recoveries = new Map<string, RecoveryEntry>();
  private expandedSmartItemId: string | null = null;
  private lastGridCols = 0;
  private gridResizeObserver: ResizeObserver | null = null;
  private previewTimerId: number | null = null;
  private readonly unsubscribers: Array<() => void> = [];

  init(hub: PrymaHub): void {
    this.hub = hub;
    this.items = this.loadFromStorage();
    this.mountUI();
    this.bindEvents();
    this.gridResizeObserver = new ResizeObserver(() => {
      if (!this.expandedSmartItemId) return;
      const cols = this.computeGridCols();
      if (cols !== this.lastGridCols) {
        this.render();
      }
    });
    this.gridResizeObserver.observe(this.gridEl);
    void this.refreshRecoveries();
    this.render();
  }

  dispose(): void {
    this.gridResizeObserver?.disconnect();
    this.gridResizeObserver = null;
    this.closeConfirmModal();
    this.tipsWidget?.dispose();
    this.tipsWidget = null;
    if (this.previewTimerId !== null) {
      clearTimeout(this.previewTimerId);
      this.previewTimerId = null;
    }
    for (const unsub of this.unsubscribers) {
      unsub();
    }
    this.unsubscribers.length = 0;
    this.container.remove();
  }

  private mountUI(): void {
    this.container = document.createElement("div");
    this.container.className = "pryma-gallery";
    this.container.addEventListener("contextmenu", (e) => {
      e.preventDefault();
    });

    const header = document.createElement("div");
    header.className = "pryma-gallery-header";

    const titleWrap = document.createElement("div");
    const title = document.createElement("h1");
    title.className = "pryma-gallery-title";
    title.textContent = "Gallery";

    const subtitle = document.createElement("p");
    subtitle.className = "pryma-gallery-subtitle";
    subtitle.textContent = "Your created and opened pixel art projects";
    titleWrap.append(title, subtitle);

    const actions = document.createElement("div");
    actions.className = "pryma-gallery-actions";

    const newBtn = document.createElement("button");
    newBtn.type = "button";
    newBtn.className = "pryma-btn-compact is-active";
    newBtn.textContent = "+ New Canvas";
    newBtn.addEventListener("click", () => {
      this.hub.events.emit("file:new-request", {});
    });

    const openBtn = document.createElement("button");
    openBtn.type = "button";
    openBtn.className = "pryma-btn-compact";
    openBtn.textContent = "Open .pryma";
    openBtn.addEventListener("click", () => {
      this.hub.events.emit("file:open-request", {});
    });

    actions.append(newBtn, openBtn);
    header.append(titleWrap, actions);

    this.errorBarEl = document.createElement("div");
    this.errorBarEl.className = "pryma-gallery-error";
    this.errorBarEl.style.display = "none";

    this.errorTextEl = document.createElement("span");
    this.errorTextEl.className = "pryma-gallery-error-text";

    const dismissErrBtn = document.createElement("button");
    dismissErrBtn.type = "button";
    dismissErrBtn.className = "pryma-btn-compact";
    dismissErrBtn.textContent = "Dismiss";
    dismissErrBtn.addEventListener("click", () => {
      this.clearError();
    });

    this.errorBarEl.append(this.errorTextEl, dismissErrBtn);

    this.recoveryBarEl = document.createElement("div");
    this.recoveryBarEl.className = "pryma-gallery-recovery";
    this.recoveryBarEl.style.display = "none";

    this.gridEl = document.createElement("div");
    this.gridEl.className = "pryma-gallery-grid";

    const stage = document.createElement("div");
    stage.className = "pryma-gallery-stage";

    const bgLayer = document.createElement("div");
    bgLayer.className = "pryma-gallery-bg";
    bgLayer.setAttribute("aria-hidden", "true");

    const scrollArea = document.createElement("div");
    scrollArea.className = "pryma-gallery-scroll";

    const content = document.createElement("div");
    content.className = "pryma-gallery-content";
    content.append(header, this.recoveryBarEl, this.errorBarEl, this.gridEl);
    scrollArea.appendChild(content);
    stage.append(bgLayer, scrollArea);

    const footer = this.createFooterBar();

    this.container.append(stage, footer);
    this.hub.ui.gallery.appendChild(this.container);
  }

  /**
   * Builds the pinned bottom Gallery bar with the larger Ko-fi support card
   * on the left and a reserved system messages area on the right.
   */
  private createFooterBar(): HTMLElement {
    const footer = document.createElement("footer");
    footer.className = "pryma-gallery-footer";

    const inner = document.createElement("div");
    inner.className = "pryma-gallery-footer-inner";

    // Promo card area on the left (local Ko-fi card, works offline and avoids
    // Cloudflare/X-Frame-Options blocks from live ko-fi.com iframes).
    this.promoEl = document.createElement("div");
    this.promoEl.className = "pryma-gallery-promo-slot";
    this.promoEl.dataset.slot = "promo";

    const card = document.createElement("div");
    card.className = "pryma-gallery-kofi-card";
    card.setAttribute("role", "link");
    card.tabIndex = 0;
    card.title = KOFI_URL;

    const openKofi = () => {
      this.hub.openExternalUrl(KOFI_URL);
    };
    card.addEventListener("click", openKofi);
    card.addEventListener("keydown", (e) => {
      if (e.key === "Enter" || e.key === " ") {
        e.preventDefault();
        openKofi();
      }
    });

    const badge = document.createElement("div");
    badge.className = "pryma-gallery-kofi-badge";
    badge.innerHTML =
      '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 28 24" width="28" height="24" aria-hidden="true">' +
      '<path d="M21 6h1.5a4 4 0 0 1 0 8H21" fill="none" stroke="#ffffff" stroke-width="2.4" stroke-linecap="round"/>' +
      '<path d="M3 5h18v7a7 7 0 0 1-7 7h-4a7 7 0 0 1-7-7V5z" fill="#ffffff"/>' +
      '<path d="M12 15.4c-.18 0-.36-.07-.49-.19l-2.55-2.37a2.1 2.1 0 0 1 2.97-2.97l.07.07.07-.07a2.1 2.1 0 0 1 2.97 2.97l-2.55 2.37c-.13.12-.31.19-.49.19z" fill="#ff5e5b"/>' +
      "</svg>";

    const copy = document.createElement("div");
    copy.className = "pryma-gallery-kofi-copy";

    const heading = document.createElement("div");
    heading.className = "pryma-gallery-kofi-title";
    heading.textContent = "Enjoying Pryma?";

    const desc = document.createElement("div");
    desc.className = "pryma-gallery-kofi-desc";
    desc.textContent = "Support the development of the app.";

    const urlEl = document.createElement("div");
    urlEl.className = "pryma-gallery-kofi-url";
    urlEl.textContent = "ko-fi.com/artemvodoriz";

    copy.append(heading, desc, urlEl);

    const kofiBtn = document.createElement("button");
    kofiBtn.type = "button";
    kofiBtn.className = "pryma-gallery-kofi-btn";
    kofiBtn.title = KOFI_URL;
    kofiBtn.addEventListener("click", (e) => {
      e.stopPropagation();
      openKofi();
    });

    const btnIcon = document.createElement("span");
    btnIcon.className = "pryma-gallery-kofi-btn-icon";
    setIcon(btnIcon, "coffee", { size: 15, strokeWidth: 2 });

    const btnLabel = document.createElement("span");
    btnLabel.textContent = "Support on Ko-fi";

    kofiBtn.append(btnIcon, btnLabel);
    card.append(badge, copy, kofiBtn);
    this.promoEl.appendChild(card);

    // Right-hand slot is owned by LayoutSlots so core modules (e.g. mod-updater)
    // can mount system/update cards without importing GalleryModule directly.
    this.tipsWidget = new GalleryTipsWidget(this.hub.ui.gallerySystemSlot);
    inner.append(this.promoEl, this.hub.ui.gallerySystemSlot);
    footer.appendChild(inner);
    return footer;
  }

  private bindEvents(): void {
    this.unsubscribers.push(
      this.hub.events.on("settings:color-scheme-changed", () => {
        this.render();
      }),
      this.hub.events.on("document:created", () => {
        this.upsertActiveDocument();
      }),
      this.hub.events.on("document:dirty", () => {
        if (!this.hub.doc.hasActiveDocument()) return;
        if (this.previewTimerId !== null) clearTimeout(this.previewTimerId);
        this.previewTimerId = window.setTimeout(() => {
          this.previewTimerId = null;
          this.handleActiveDocumentDirty();
        }, 400);
      }),
      this.hub.events.on("recovery:changed", () => {
        void this.refreshRecoveries();
      }),
      this.hub.events.on("file:saved", ({ filePath }) => {
        if (this.previewTimerId !== null) {
          clearTimeout(this.previewTimerId);
          this.previewTimerId = null;
        }
        if (filePath) {
          void deleteRecovery(filePath).then(() => {
            this.recoveries.delete(filePath);
            this.renderRecoveryBanner();
          });
        }
        this.upsertActiveDocument();
      }),
      this.hub.events.on("tabs:changed", ({ tabs, activeTabId }) => {
        let colorSynced = false;
        for (const tab of tabs) {
          const item =
            (tab.filePath
              ? this.items.find((i) => i.filePath === tab.filePath)
              : null) ?? this.items.find((i) => i.id === tab.id);
          if (item && item.tabColor !== tab.tabColor) {
            item.tabColor = tab.tabColor;
            colorSynced = true;
          }
        }
        if (colorSynced) {
          this.saveToStorage();
        }
        if (activeTabId === null) {
          this.tipsWidget?.setActive(true);
          this.render();
        } else {
          this.tipsWidget?.setActive(false);
          this.closeConfirmModal();
          const activeTab = tabs.find((t) => t.id === activeTabId);
          if (activeTab?.smartParentTabId || activeTab?.smartParentFilePath) {
            return;
          }
          // For saved .pryma files, only update the gallery card/preview when
          // the tab is clean (or does not have a card yet) so unsaved edits
          // never leak into the Gallery thumbnail.
          if (activeTab && activeTab.filePath && activeTab.dirty) {
            const exists = this.items.some(
              (i) => i.filePath === activeTab.filePath
            );
            if (exists) {
              return;
            }
          }
          this.upsertActiveDocument();
        }
      })
    );
  }

  private isNestedSmartObjectTab(tabId?: string | null): boolean {
    const id = tabId ?? this.hub.doc.getActiveTabId();
    if (!id) return false;
    const tab = this.hub.doc.getTabById(id);
    return Boolean(tab?.smartParentTabId || tab?.smartParentFilePath);
  }

  private handleActiveDocumentDirty(): void {
    if (!this.hub.doc.hasActiveDocument()) return;
    if (this.isNestedSmartObjectTab()) return;
    const activeTabId = this.hub.doc.getActiveTabId();
    const activeTab = activeTabId ? this.hub.doc.getTabById(activeTabId) : null;
    if (activeTab && activeTab.filePath && !activeTab.dirty) {
      return;
    }
    const filePath = this.hub.doc.getActiveFilePath();
    if (filePath) {
      // Keep gallery preview strictly in sync with saved .pryma files,
      // while persisting an out-of-band crash recovery snapshot in IndexedDB.
      const state = this.hub.doc.getState();
      void saveRecovery(filePath, state).then((res) => {
        if (!res.ok) {
          this.showError(
            `Could not save recovery snapshot for "${state.name}": ${res.error}`,
            "recovery"
          );
          return;
        }
        this.clearError("recovery");
        this.recoveries.set(filePath, {
          filePath,
          docId: state.id,
          name: state.name,
          state,
          savedAt: Date.now(),
        });
        this.renderRecoveryBanner();
      });
      return;
    }
    this.upsertActiveDocument();
  }

  private async refreshRecoveries(): Promise<void> {
    const res = await listRecoveries();
    if (!res.ok) return;
    this.recoveries.clear();
    for (const entry of res.value) {
      this.recoveries.set(entry.filePath, entry);
    }
    this.render();
  }

  private renderRecoveryBanner(): void {
    const openPaths = new Set(
      this.hub.doc
        .getTabs()
        .map((t) => t.filePath)
        .filter((p): p is string => Boolean(p))
    );
    const pending = Array.from(this.recoveries.values()).filter(
      (r) => !openPaths.has(r.filePath)
    );
    this.recoveryBarEl.innerHTML = "";
    if (pending.length === 0) {
      this.recoveryBarEl.style.display = "none";
      return;
    }
    pending.sort((a, b) => b.savedAt - a.savedAt);
    const text = document.createElement("span");
    text.className = "pryma-gallery-recovery-text";
    if (pending.length === 1) {
      const timeStr = new Date(pending[0].savedAt).toLocaleString();
      text.textContent = `Recovery available for "${pending[0].name}" (${timeStr}).`;
    } else {
      text.textContent = `Recovery available for ${pending.length} files with unsaved changes.`;
    }

    const actions = document.createElement("div");
    actions.className = "pryma-gallery-recovery-actions";

    const restoreBtn = document.createElement("button");
    restoreBtn.type = "button";
    restoreBtn.className = "pryma-btn-compact is-primary";
    restoreBtn.textContent = pending.length === 1 ? "Open" : "Open First";
    restoreBtn.addEventListener("click", () => {
      this.hub.events.emit("file:open-path-request", {
        path: pending[0].filePath,
      });
    });

    const discardBtn = document.createElement("button");
    discardBtn.type = "button";
    discardBtn.className = "pryma-btn-compact";
    discardBtn.textContent = pending.length === 1 ? "Discard" : "Discard All";
    discardBtn.addEventListener("click", () => {
      void Promise.all(pending.map((r) => deleteRecovery(r.filePath))).then(
        () => {
          for (const r of pending) {
            this.recoveries.delete(r.filePath);
          }
          this.render();
        }
      );
    });

    actions.append(restoreBtn, discardBtn);
    this.recoveryBarEl.append(text, actions);
    this.recoveryBarEl.style.display = "flex";
  }

  private collectSmartObjectEntries(
    state: DocumentState,
    prevEntries?: GallerySmartObjectEntry[]
  ): GallerySmartObjectEntry[] | undefined {
    if (!state.smartSources) return undefined;
    const usedIds = collectUsedSmartSourceIds(state.nodes);
    const prevById = new Map((prevEntries ?? []).map((e) => [e.id, e]));
    const out: GallerySmartObjectEntry[] = [];
    for (const [id, src] of Object.entries(state.smartSources)) {
      if (!usedIds.has(id)) continue;
      const previewDataUrl =
        this.hub.getSmartSourcePreviewDataUrlFn?.(src.id) ??
        prevById.get(src.id)?.previewDataUrl;
      out.push({
        id: src.id,
        name: src.name,
        kind: src.kind,
        format: src.format,
        naturalWidth: src.naturalWidth,
        naturalHeight: src.naturalHeight,
        frameCount: src.frameCount,
        ...(src.relativePath ? { relativePath: src.relativePath } : {}),
        ...(src.absolutePath ? { absolutePath: src.absolutePath } : {}),
        ...(previewDataUrl ? { previewDataUrl } : {}),
        status: src.status,
      });
    }
    return out.length > 0 ? out : undefined;
  }

  private computeGridCols(): number {
    const raw = getComputedStyle(this.gridEl).gridTemplateColumns;
    if (!raw || raw === "none") return 1;
    const count = raw.trim().split(/\s+/).length;
    return Math.max(1, count);
  }

  private upsertActiveDocument(): void {
    if (!this.hub.doc.hasActiveDocument()) return;
    if (this.isNestedSmartObjectTab()) return;
    const state = this.hub.doc.getState();
    const filePath = this.hub.doc.getActiveFilePath();
    const layersCount = countLayers(state.nodes);
    const existing =
      (filePath ? this.items.find((i) => i.filePath === filePath) : null) ??
      this.items.find((i) => i.id === state.id);
    const smartObjects = this.collectSmartObjectEntries(
      state,
      existing?.smartObjects
    );
    const previewDataUrl = renderDocumentPreview(
      state.nodes,
      state.width,
      state.height,
      state.timeline
    );

    const defaultDesc = `${state.width}×${state.height} px · ${layersCount} ${
      layersCount === 1 ? "layer" : "layers"
    }`;

    if (existing) {
      existing.id = state.id;
      existing.name = state.name;
      existing.filePath = filePath ?? existing.filePath;
      existing.tabColor = state.tabColor ?? null;
      existing.previewDataUrl = previewDataUrl;
      existing.width = state.width;
      existing.height = state.height;
      existing.updatedAt = Date.now();
      existing.smartObjects = smartObjects;
      if (!existing.description || existing.description.includes("×")) {
        existing.description = defaultDesc;
      }
    } else {
      this.items.unshift({
        id: state.id,
        name: state.name,
        description: defaultDesc,
        filePath,
        tabColor: state.tabColor ?? null,
        previewDataUrl,
        width: state.width,
        height: state.height,
        updatedAt: Date.now(),
        ...(smartObjects ? { smartObjects } : {}),
      });
    }

    this.items.sort((a, b) => b.updatedAt - a.updatedAt);
    this.saveToStorage();
    if (filePath) {
      void deleteDraft(state.id);
    } else {
      void saveDraft(state.id, state).then((res) => {
        if (!res.ok) {
          this.showError(
            `Could not save draft for "${state.name}": ${res.error}`,
            "save"
          );
        } else {
          this.clearError("save");
        }
      });
    }
    if (!this.hub.doc.hasActiveDocument()) {
      this.render();
    }
  }

  private render(): void {
    this.renderRecoveryBanner();
    this.gridEl.innerHTML = "";

    const newCard = document.createElement("button");
    newCard.type = "button";
    newCard.className = "pryma-gallery-card pryma-gallery-new-card";
    newCard.title = "Create New Canvas";
    const plusIcon = document.createElement("span");
    plusIcon.className = "pryma-gallery-new-plus";
    plusIcon.textContent = "+";
    const newLabel = document.createElement("span");
    newLabel.className = "pryma-gallery-new-label";
    newLabel.textContent = "New Canvas";
    newCard.append(plusIcon, newLabel);
    newCard.addEventListener("click", () => {
      this.hub.events.emit("file:new-request", {});
    });
    this.gridEl.appendChild(newCard);

    const openTabs = this.hub.doc.getTabs();

    for (const item of this.items) {
      const card = document.createElement("div");
      card.className = "pryma-gallery-card";

      const isOpen = openTabs.some(
        (t) =>
          t.id === item.id ||
          (item.filePath !== null && t.filePath === item.filePath)
      );
      if (isOpen) card.classList.add("is-open");

      const thumb = document.createElement("div");
      thumb.className = "pryma-gallery-thumb";
      if (item.previewDataUrl) {
        const img = document.createElement("img");
        img.src = item.previewDataUrl;
        img.alt = item.name;
        thumb.appendChild(img);
      }

      if (item.filePath && this.recoveries.has(item.filePath)) {
        const badge = document.createElement("span");
        badge.className = "pryma-gallery-recovery-badge";
        badge.textContent = "Recovery";
        badge.title = "Unsaved recovery snapshot available";
        thumb.appendChild(badge);
      }

      const removeBtn = document.createElement("button");
      removeBtn.type = "button";
      removeBtn.className = "pryma-gallery-remove";
      removeBtn.textContent = "×";
      removeBtn.title = "Remove from Gallery";
      removeBtn.addEventListener("click", (e) => {
        e.stopPropagation();
        if (!item.filePath) {
          this.openRemoveConfirmModal(item, isOpen);
          return;
        }
        this.items = this.items.filter((i) => i.id !== item.id);
        this.saveToStorage();
        void deleteDraft(item.id);
        this.render();
      });
      thumb.appendChild(removeBtn);

      const meta = document.createElement("div");
      meta.className = "pryma-gallery-meta";
      if (item.tabColor) {
        const resolvedColor = resolveUiColor(item.tabColor);
        meta.style.backgroundColor = this.hexToRgba(resolvedColor, 0.11);
        meta.style.boxShadow = `inset 3px 0 0 0 ${resolvedColor}`;
      }

      const nameEl = document.createElement("div");
      nameEl.className = "pryma-gallery-name";
      nameEl.textContent = item.name;

      const descEl = document.createElement("div");
      descEl.className = "pryma-gallery-desc";
      descEl.textContent = item.description;
      descEl.title = "Double-click to edit description";
      descEl.addEventListener("dblclick", (e) => {
        e.stopPropagation();
        this.editDescription(descEl, item);
      });

      const pathRow = document.createElement("div");
      pathRow.className = "pryma-gallery-path-row";

      const pathEl = document.createElement("div");
      pathEl.className = "pryma-gallery-path";
      pathEl.textContent = item.filePath ?? "Unsaved (in-memory tab)";
      pathEl.title = item.filePath ?? "Save file to disk to reopen after closing";
      pathRow.appendChild(pathEl);

      const smartEntries = item.smartObjects ?? [];
      if (smartEntries.length > 0) {
        const isExpanded = this.expandedSmartItemId === item.id;
        const smartBtn = document.createElement("button");
        smartBtn.type = "button";
        smartBtn.className = "pryma-gallery-smart-toggle";
        if (isExpanded) smartBtn.classList.add("is-expanded");
        smartBtn.title = isExpanded
          ? "Hide Smart Objects"
          : `Show ${smartEntries.length} Smart ${smartEntries.length === 1 ? "Object" : "Objects"}`;

        const smartIcon = document.createElement("span");
        smartIcon.className = "pryma-gallery-smart-toggle-icon";
        setIcon(smartIcon, "smartObject", { size: 13, strokeWidth: 1.9 });

        const arrowIcon = document.createElement("span");
        arrowIcon.className = "pryma-gallery-smart-toggle-arrow";
        setIcon(arrowIcon, isExpanded ? "chevronUp" : "chevronDown", {
          size: 12,
          strokeWidth: 2,
        });

        smartBtn.append(smartIcon, arrowIcon);
        smartBtn.addEventListener("click", (e) => {
          e.stopPropagation();
          this.expandedSmartItemId = isExpanded ? null : item.id;
          this.render();
        });
        pathRow.appendChild(smartBtn);
      }

      meta.append(nameEl, descEl, pathRow);
      card.append(thumb, meta);

      card.addEventListener("click", () => {
        const matchTab = this.hub.doc
          .getTabs()
          .find(
            (t) =>
              t.id === item.id ||
              (item.filePath !== null && t.filePath === item.filePath)
          );
        if (matchTab) {
          this.hub.doc.switchTab(matchTab.id);
          return;
        }
        if (item.filePath) {
          this.hub.events.emit("file:open-path-request", {
            path: item.filePath,
          });
          return;
        }
        void loadDraft(item.id).then((res) => {
          if (!res.ok) {
            this.showError(
              `Failed to open draft "${item.name}": ${res.error}`,
              "load"
            );
            return;
          }
          if (!res.value) {
            this.showError(
              `Draft data for "${item.name}" was not found in local storage.`,
              "load"
            );
            return;
          }
          this.clearError("load");
          this.hub.doc.loadDocument(res.value, null);
        });
      });

      card.addEventListener("contextmenu", (e) => {
        e.preventDefault();
        e.stopPropagation();
        this.hub.shell.openColorMenu({
          title: "Tab Color",
          currentColor: item.tabColor ?? null,
          clientX: e.clientX,
          clientY: e.clientY,
          onSelect: (color) => {
            item.tabColor = color;
            this.saveToStorage();
            const matchTab = this.hub.doc
              .getTabs()
              .find(
                (t) =>
                  t.id === item.id ||
                  (item.filePath !== null && t.filePath === item.filePath)
              );
            if (matchTab) {
              this.hub.doc.setTabColor(matchTab.id, color);
            }
            this.render();
          },
        });
      });

      this.gridEl.appendChild(card);
    }

    // Insert the expanded Smart Objects drawer cleanly after the end of its grid row
    if (this.expandedSmartItemId) {
      const expandedIdx = this.items.findIndex(
        (i) => i.id === this.expandedSmartItemId
      );
      const expandedItem = expandedIdx >= 0 ? this.items[expandedIdx] : null;
      if (!expandedItem || !expandedItem.smartObjects?.length) {
        this.expandedSmartItemId = null;
      } else {
        const cols = this.computeGridCols();
        this.lastGridCols = cols;
        // Grid child 0 is the pinned "+ New Canvas" card
        const cardGridPos = expandedIdx + 1;
        const rowEndGridPos = (Math.floor(cardGridPos / cols) + 1) * cols - 1;
        const children = this.gridEl.children;
        const insertAfter =
          children[Math.min(rowEndGridPos, children.length - 1)] ?? null;
        const drawer = this.buildSmartObjectsDrawer(expandedItem);
        if (insertAfter && insertAfter.nextSibling) {
          this.gridEl.insertBefore(drawer, insertAfter.nextSibling);
        } else {
          this.gridEl.appendChild(drawer);
        }
      }
    }
  }

  private buildSmartObjectsDrawer(item: GalleryItem): HTMLElement {
    const drawer = document.createElement("div");
    drawer.className = "pryma-gallery-smart-drawer";

    const entries = item.smartObjects ?? [];
    for (const entry of entries) {
      const chip = document.createElement("button");
      chip.type = "button";
      chip.className = `pryma-gallery-smart-item ${
        entry.kind === "linked" ? "is-linked" : "is-embedded"
      }`;
      chip.title =
        entry.kind === "linked"
          ? `Linked ${entry.format.toUpperCase()}: ${entry.relativePath || entry.absolutePath || entry.name} — click to open`
          : `Embedded Smart Object: ${entry.name} — click to edit`;

      const thumb = document.createElement("div");
      thumb.className = "pryma-gallery-smart-item-thumb";
      if (entry.previewDataUrl) {
        const img = document.createElement("img");
        img.src = entry.previewDataUrl;
        img.alt = entry.name;
        thumb.appendChild(img);
      } else {
        const placeholder = document.createElement("span");
        placeholder.className = "pryma-gallery-smart-item-placeholder";
        setIcon(placeholder, "smartObject", {
          size: 20,
          strokeWidth: 1.7,
        });
        thumb.appendChild(placeholder);
      }

      const kindBadge = document.createElement("span");
      kindBadge.className = "pryma-gallery-smart-item-badge";
      setIcon(kindBadge, "smartObject", {
        size: 12,
        strokeWidth: 2,
      });
      thumb.appendChild(kindBadge);

      if (entry.status && entry.status !== "ok") {
        const warn = document.createElement("span");
        warn.className = "pryma-gallery-smart-item-warn";
        setIcon(warn, "warning", { size: 13, strokeWidth: 2 });
        warn.title =
          entry.status === "missing"
            ? "Linked file missing"
            : entry.status === "cycle"
              ? "Circular link"
              : "Source error";
        thumb.appendChild(warn);
      }

      const info = document.createElement("div");
      info.className = "pryma-gallery-smart-item-info";

      const nameEl = document.createElement("div");
      nameEl.className = "pryma-gallery-smart-item-name";
      nameEl.textContent = entry.name;

      const metaEl = document.createElement("div");
      metaEl.className = "pryma-gallery-smart-item-meta";
      const kindLabel = entry.kind === "linked" ? "Linked" : "Embedded";
      const frameSuffix = entry.frameCount > 1 ? ` · ${entry.frameCount}f` : "";
      metaEl.textContent = `${kindLabel} · ${entry.naturalWidth}×${entry.naturalHeight}${frameSuffix}`;

      info.append(nameEl, metaEl);
      chip.append(thumb, info);

      chip.addEventListener("click", (e) => {
        e.stopPropagation();
        void this.openSmartObjectFromGallery(item, entry);
      });

      drawer.appendChild(chip);
    }

    return drawer;
  }

  private async openSmartObjectFromGallery(
    item: GalleryItem,
    entry: GallerySmartObjectEntry
  ): Promise<void> {
    if (!this.hub.openGallerySmartObjectFn) return;

    // For unsaved in-memory parent drafts, load the draft into a tab first
    if (entry.kind === "embedded" && !item.filePath) {
      const alreadyOpen = this.hub.doc
        .getTabs()
        .some((t) => t.id === item.id);
      if (!alreadyOpen) {
        const res = await loadDraft(item.id);
        if (!res.ok || !res.value) {
          this.showError(
            `Could not load draft "${item.name}" to open Smart Object.`,
            "load"
          );
          return;
        }
        this.hub.doc.loadDocument(res.value, null);
      }
    }

    await this.hub.openGallerySmartObjectFn({
      parentId: item.id,
      parentFilePath: item.filePath,
      sourceId: entry.id,
      kind: entry.kind,
      format: entry.format,
      name: entry.name,
      relativePath: entry.relativePath,
      absolutePath: entry.absolutePath,
    });
  }

  private openRemoveConfirmModal(item: GalleryItem, isOpen: boolean): void {
    if (hasBlockingModalOpen()) return;
    this.closeConfirmModal();

    const overlay = document.createElement("div");
    overlay.className = "pryma-modal-overlay";

    const modal = document.createElement("div");
    modal.className = "pryma-modal pryma-confirm-modal";
    modal.addEventListener("pointerdown", (e) => e.stopPropagation());

    const titleEl = document.createElement("div");
    titleEl.className = "pryma-modal-title";
    titleEl.textContent = "Remove Unsaved Canvas";

    const msgEl = document.createElement("p");
    msgEl.className = "pryma-confirm-text";
    msgEl.textContent = isOpen
      ? `"${item.name}" has not been saved to disk. Removing it deletes its stored draft from the Gallery. The open tab will remain in memory until closed or edited again.`
      : `"${item.name}" has not been saved to disk. Removing it from the Gallery will permanently delete this canvas. This action cannot be undone.`;

    const footerEl = document.createElement("div");
    footerEl.className = "pryma-modal-footer";

    const cancelBtn = document.createElement("button");
    cancelBtn.type = "button";
    cancelBtn.className = "pryma-btn-compact";
    cancelBtn.textContent = "Cancel";

    const deleteBtn = document.createElement("button");
    deleteBtn.type = "button";
    deleteBtn.className = "pryma-btn-compact is-danger";
    deleteBtn.textContent = "Delete Permanently";

    let busy = false;
    cancelBtn.addEventListener("click", () => {
      if (busy) return;
      this.closeConfirmModal();
    });

    deleteBtn.addEventListener("click", () => {
      if (busy) return;
      busy = true;
      deleteBtn.disabled = true;
      cancelBtn.disabled = true;

      void deleteDraft(item.id).then((res) => {
        if (!res.ok) {
          this.showError(
            `Failed to delete draft "${item.name}": ${res.error}`,
            "delete"
          );
          this.closeConfirmModal();
          return;
        }
        this.items = this.items.filter((i) => i.id !== item.id);
        this.saveToStorage();
        this.clearError("delete");
        this.closeConfirmModal();
        this.render();
      });
    });

    footerEl.append(cancelBtn, deleteBtn);
    modal.append(titleEl, msgEl, footerEl);
    overlay.appendChild(modal);
    document.body.appendChild(overlay);

    const detachGuards = attachBlockingModalGuards(overlay, modal, {
      onEscape: () => {
        if (!busy) {
          this.closeConfirmModal();
        }
      },
    });

    const detachDrag = attachFloatingWindowDrag(
      modal,
      titleEl,
      this.lastConfirmPos,
      (pos) => {
        this.lastConfirmPos = pos;
      }
    );

    this.confirmCleanup = () => {
      detachGuards();
      detachDrag();
      overlay.remove();
    };

    cancelBtn.focus();
  }

  private closeConfirmModal(): void {
    if (!this.confirmCleanup) return;
    const cleanup = this.confirmCleanup;
    this.confirmCleanup = null;
    cleanup();
  }

  private showError(
    message: string,
    source: "save" | "load" | "delete" | "recovery"
  ): void {
    this.errorSource = source;
    this.errorTextEl.textContent = message;
    this.errorBarEl.style.display = "flex";
  }

  private clearError(
    source?: "save" | "load" | "delete" | "recovery"
  ): void {
    if (source && this.errorSource !== source) return;
    this.errorSource = null;
    this.errorTextEl.textContent = "";
    this.errorBarEl.style.display = "none";
  }

  private editDescription(descEl: HTMLElement, item: GalleryItem): void {
    const input = document.createElement("input");
    input.type = "text";
    input.className = "pryma-layer-rename";
    input.value = item.description;

    let done = false;
    const commit = () => {
      if (done) return;
      done = true;
      item.description = input.value.trim() || item.description;
      this.saveToStorage();
      this.render();
    };

    input.addEventListener("click", (e) => e.stopPropagation());
    input.addEventListener("blur", commit);
    input.addEventListener("keydown", (e) => {
      if (e.key === "Enter") {
        e.preventDefault();
        input.blur();
      } else if (e.key === "Escape") {
        done = true;
        this.render();
      }
    });

    descEl.replaceWith(input);
    input.focus();
    input.select();
  }

  private hexToRgba(hex: string, alpha: number): string {
    const clean = hex.replace("#", "");
    const r = parseInt(clean.slice(0, 2), 16);
    const g = parseInt(clean.slice(2, 4), 16);
    const b = parseInt(clean.slice(4, 6), 16);
    return `rgba(${r}, ${g}, ${b}, ${alpha})`;
  }

  private loadFromStorage(): GalleryItem[] {
    try {
      const raw = localStorage.getItem(STORAGE_KEY);
      if (!raw) return [];
      const parsed = JSON.parse(raw);
      return Array.isArray(parsed) ? (parsed as GalleryItem[]) : [];
    } catch {
      return [];
    }
  }

  private saveToStorage(): void {
    try {
      localStorage.setItem(STORAGE_KEY, JSON.stringify(this.items.slice(0, 50)));
    } catch {
      // Ignore storage quota errors
    }
  }
}
