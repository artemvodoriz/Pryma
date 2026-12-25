import { setIcon } from "../../core";
import { createShuffledOrder, GALLERY_TIPS } from "./tips";

const AUTO_ADVANCE_MS = 12000;

/**
 * Muted rotating tips card mounted inside the right-hand Gallery footer slot.
 * Automatically hidden via CSS when the slot has `.has-update`.
 */
export class GalleryTipsWidget {
  private readonly root: HTMLElement;
  private readonly categoryEl: HTMLElement;
  private readonly titleEl: HTMLElement;
  private readonly bodyEl: HTMLElement;
  private readonly counterEl: HTMLElement;
  private order: number[];
  private cursor = 0;
  private timerId: number | null = null;
  private hovered = false;
  private active = true;

  constructor(private readonly host: HTMLElement) {
    this.order = createShuffledOrder(GALLERY_TIPS.length);

    this.root = document.createElement("div");
    this.root.className = "pryma-gallery-tips-card";

    const header = document.createElement("div");
    header.className = "pryma-gallery-tips-header";

    const label = document.createElement("span");
    label.className = "pryma-gallery-tips-label";
    label.textContent = "Tip";

    this.categoryEl = document.createElement("span");
    this.categoryEl.className = "pryma-gallery-tips-category";

    this.titleEl = document.createElement("span");
    this.titleEl.className = "pryma-gallery-tips-title";

    header.append(label, this.categoryEl, this.titleEl);

    this.bodyEl = document.createElement("div");
    this.bodyEl.className = "pryma-gallery-tips-body";

    const controls = document.createElement("div");
    controls.className = "pryma-gallery-tips-footer";

    this.counterEl = document.createElement("span");
    this.counterEl.className = "pryma-gallery-tips-counter";

    const nav = document.createElement("div");
    nav.className = "pryma-gallery-tips-nav";

    const prevBtn = document.createElement("button");
    prevBtn.type = "button";
    prevBtn.className = "pryma-gallery-tips-arrow";
    prevBtn.title = "Previous tip";
    prevBtn.setAttribute("aria-label", "Previous tip");
    setIcon(prevBtn, "chevronLeft", { size: 13, strokeWidth: 2 });
    prevBtn.addEventListener("click", () => this.step(-1));

    const nextBtn = document.createElement("button");
    nextBtn.type = "button";
    nextBtn.className = "pryma-gallery-tips-arrow";
    nextBtn.title = "Next tip";
    nextBtn.setAttribute("aria-label", "Next tip");
    setIcon(nextBtn, "chevronRight", { size: 13, strokeWidth: 2 });
    nextBtn.addEventListener("click", () => this.step(1));

    nav.append(prevBtn, nextBtn);
    controls.append(this.counterEl, nav);

    this.root.append(header, this.bodyEl, controls);
    this.root.addEventListener("pointerenter", () => {
      this.hovered = true;
      this.stopTimer();
    });
    this.root.addEventListener("pointerleave", () => {
      this.hovered = false;
      this.restartTimer();
    });

    this.host.appendChild(this.root);
    this.renderCurrent();
    this.restartTimer();
  }

  /**
   * Pauses auto-rotation while a document tab is active (Gallery hidden).
   */
  setActive(active: boolean): void {
    this.active = active;
    if (active) {
      this.restartTimer();
    } else {
      this.stopTimer();
    }
  }

  dispose(): void {
    this.stopTimer();
    this.root.remove();
  }

  private step(delta: number): void {
    const total = this.order.length;
    if (total === 0) return;

    const nextCursor = this.cursor + delta;
    if (nextCursor >= total) {
      const lastTipIndex = this.order[this.cursor];
      this.order = createShuffledOrder(total);
      // Avoid repeating the exact same tip immediately across reshuffles.
      if (total > 1 && this.order[0] === lastTipIndex) {
        const swap = this.order[1];
        this.order[1] = this.order[0];
        this.order[0] = swap;
      }
      this.cursor = 0;
    } else if (nextCursor < 0) {
      this.cursor = total - 1;
    } else {
      this.cursor = nextCursor;
    }

    this.renderCurrent();
    this.restartTimer();
  }

  private renderCurrent(): void {
    const tip = GALLERY_TIPS[this.order[this.cursor]];
    if (!tip) return;
    this.categoryEl.textContent = tip.category;
    this.titleEl.textContent = tip.title;
    this.bodyEl.textContent = tip.body;
    this.counterEl.textContent = `${this.cursor + 1} / ${this.order.length}`;
  }

  private restartTimer(): void {
    this.stopTimer();
    if (!this.active || this.hovered) return;
    this.timerId = window.setInterval(() => {
      if (!this.active || this.hovered) return;
      if (this.host.classList.contains("has-update")) return;
      this.step(1);
    }, AUTO_ADVANCE_MS);
  }

  private stopTimer(): void {
    if (this.timerId !== null) {
      window.clearInterval(this.timerId);
      this.timerId = null;
    }
  }
}
