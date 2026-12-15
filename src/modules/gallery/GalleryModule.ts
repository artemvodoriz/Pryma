import { resolveUiColor, type PrymaHub, type PrymaModule } from "../../core";
import { deleteDraft, loadDraft, saveDraft } from "./draftStore";
import { countLayers, renderDocumentPreview } from "./preview";

const STORAGE_KEY = "pryma:gallery:v1";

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
  private items: GalleryItem[] = [];
  private previewTimerId: number | null = null;
  private readonly unsubscribers: Array<() => void> = [];

  init(hub: PrymaHub): void {
    this.hub = hub;
    this.items = this.loadFromStorage();
    this.mountUI();
    this.bindEvents();
    this.render();
  }

  dispose(): void {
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

    this.gridEl = document.createElement("div");
    this.gridEl.className = "pryma-gallery-grid";

    this.container.append(header, this.gridEl);
    this.hub.ui.gallery.appendChild(this.container);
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
          this.upsertActiveDocument();
        }, 400);
      }),
      this.hub.events.on("file:saved", () => {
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
          this.render();
        } else {
          this.upsertActiveDocument();
        }
      })
    );
  }

  private upsertActiveDocument(): void {
    if (!this.hub.doc.hasActiveDocument()) return;
    const state = this.hub.doc.getState();
    const filePath = this.hub.doc.getActiveFilePath();
    const layersCount = countLayers(state.nodes);
    const previewDataUrl = renderDocumentPreview(
      state.nodes,
      state.width,
      state.height,
      state.timeline
    );

    const existing =
      (filePath ? this.items.find((i) => i.filePath === filePath) : null) ??
      this.items.find((i) => i.id === state.id);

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
      });
    }

    this.items.sort((a, b) => b.updatedAt - a.updatedAt);
    this.saveToStorage();
    if (filePath) {
      void deleteDraft(state.id);
    } else {
      void saveDraft(state.id, state);
    }
    if (!this.hub.doc.hasActiveDocument()) {
      this.render();
    }
  }

  private render(): void {
    this.gridEl.innerHTML = "";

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

      const removeBtn = document.createElement("button");
      removeBtn.type = "button";
      removeBtn.className = "pryma-gallery-remove";
      removeBtn.textContent = "×";
      removeBtn.title = "Remove from Gallery";
      removeBtn.addEventListener("click", (e) => {
        e.stopPropagation();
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

      const pathEl = document.createElement("div");
      pathEl.className = "pryma-gallery-path";
      pathEl.textContent = item.filePath ?? "Unsaved (in-memory tab)";
      pathEl.title = item.filePath ?? "Save file to disk to reopen after closing";

      meta.append(nameEl, descEl, pathEl);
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
        void loadDraft(item.id).then((draft) => {
          if (draft) {
            this.hub.doc.loadDocument(draft, null);
          }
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
