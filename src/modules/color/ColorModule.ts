import {
  isInputFocused,
  packedToHex,
  setIcon,
  type PrymaHub,
  type PrymaModule,
} from "../../core";
import {
  openColorPickerModal,
  openCustomColorPickerModal,
} from "./ColorPickerModal";

/**
 * Color module: floating bottom-right viewport HUD (Primary/Secondary circles,
 * swap button, and click-to-copy HEX pills), per-document MRU color history
 * updates (.pryma), the ColorPickerModal panel, and X/D color hotkeys.
 */
export class ColorModule implements PrymaModule {
  readonly id = "mod-color";

  private hub!: PrymaHub;
  private viewportHudEl!: HTMLElement;
  private viewportPrimarySwatch!: HTMLButtonElement;
  private viewportSecondarySwatch!: HTMLButtonElement;
  private viewportPrimaryHexEl!: HTMLButtonElement;
  private viewportSecondaryHexEl!: HTMLButtonElement;

  private readonly unsubscribers: Array<() => void> = [];

  init(hub: PrymaHub): void {
    this.hub = hub;
    this.mountViewportSwatches();
    this.syncFromStore();
    this.bindEvents();
  }

  dispose(): void {
    for (const unsub of this.unsubscribers) {
      unsub();
    }
    this.unsubscribers.length = 0;
    this.viewportHudEl?.remove();
  }

  private getActiveColorHistory() {
    return this.hub.doc.hasActiveDocument()
      ? this.hub.doc.getState().colorHistory
      : [];
  }

  private mountViewportSwatches(): void {
    this.viewportHudEl = document.createElement("div");
    this.viewportHudEl.className = "pryma-viewport-color-hud";
    this.viewportHudEl.addEventListener("pointerdown", (e) => e.stopPropagation());

    this.viewportSecondarySwatch = document.createElement("button");
    this.viewportSecondarySwatch.type = "button";
    this.viewportSecondarySwatch.className =
      "pryma-viewport-swatch pryma-viewport-swatch-secondary";
    this.viewportSecondarySwatch.title = "Secondary Color (click to edit)";
    this.viewportSecondarySwatch.addEventListener("click", () => {
      openColorPickerModal(
        this.hub,
        "secondary",
        "oklch",
        undefined,
        this.getActiveColorHistory()
      );
    });

    this.viewportPrimarySwatch = document.createElement("button");
    this.viewportPrimarySwatch.type = "button";
    this.viewportPrimarySwatch.className =
      "pryma-viewport-swatch pryma-viewport-swatch-primary";
    this.viewportPrimarySwatch.title = "Primary Color (click to edit)";
    this.viewportPrimarySwatch.addEventListener("click", () => {
      openColorPickerModal(
        this.hub,
        "primary",
        "oklch",
        undefined,
        this.getActiveColorHistory()
      );
    });

    const swapBtn = document.createElement("button");
    swapBtn.type = "button";
    swapBtn.className = "pryma-viewport-color-swap";
    swapBtn.title = "Swap Primary / Secondary (X)";
    setIcon(swapBtn, "swapColors", { size: 13, strokeWidth: 2 });
    swapBtn.addEventListener("click", () => this.hub.doc.swapColors());

    this.viewportPrimaryHexEl = this.createViewportHexPill(
      "pryma-viewport-hex-primary",
      "Primary Color HEX (click to copy)",
      () => packedToHex(this.hub.doc.getState().primaryColor)
    );
    this.viewportSecondaryHexEl = this.createViewportHexPill(
      "pryma-viewport-hex-secondary",
      "Secondary Color HEX (click to copy)",
      () => packedToHex(this.hub.doc.getState().secondaryColor)
    );

    this.viewportHudEl.append(
      this.viewportPrimarySwatch,
      this.viewportSecondarySwatch,
      swapBtn,
      this.viewportPrimaryHexEl,
      this.viewportSecondaryHexEl
    );
    this.hub.ui.viewport.appendChild(this.viewportHudEl);
  }

  private createViewportHexPill(
    className: string,
    title: string,
    getHex: () => string
  ): HTMLButtonElement {
    const pill = document.createElement("button");
    pill.type = "button";
    pill.className = `pryma-viewport-hex-pill ${className}`;
    pill.title = title;
    let resetTimer: number | null = null;
    pill.addEventListener("click", () => {
      const hex = getHex().toUpperCase();
      void navigator.clipboard?.writeText(hex).catch(() => {});
      pill.textContent = "COPIED";
      pill.classList.add("is-copied");
      if (resetTimer !== null) window.clearTimeout(resetTimer);
      resetTimer = window.setTimeout(() => {
        resetTimer = null;
        pill.classList.remove("is-copied");
        pill.textContent = getHex().toUpperCase();
      }, 650);
    });
    return pill;
  }

  private bindEvents(): void {
    this.unsubscribers.push(
      this.hub.events.on("color:changed", () => this.syncFromStore()),
      this.hub.events.on("color:used", ({ color }) => {
        if (this.hub.doc.hasActiveDocument()) {
          this.hub.doc.recordColorHistory(color);
        }
      }),
      this.hub.events.on("color:pick-custom", (opts) => {
        openCustomColorPickerModal(
          this.hub,
          opts,
          "oklch",
          this.getActiveColorHistory()
        );
      })
    );

    const onKeyDown = (e: KeyboardEvent) => {
      if (isInputFocused(e.target)) return;

      if (this.hub.hotkeys.matches(e, "color.swap")) {
        e.preventDefault();
        this.hub.doc.swapColors();
      } else if (this.hub.hotkeys.matches(e, "color.reset")) {
        e.preventDefault();
        this.hub.doc.resetColors();
      }
    };

    window.addEventListener("keydown", onKeyDown);
    this.unsubscribers.push(() => {
      window.removeEventListener("keydown", onKeyDown);
    });
  }

  private syncFromStore(): void {
    const { primaryColor, secondaryColor } = this.hub.doc.getState();
    const primaryHex = packedToHex(primaryColor);
    const secondaryHex = packedToHex(secondaryColor);

    if (this.viewportPrimarySwatch) {
      this.viewportPrimarySwatch.style.backgroundColor = primaryHex;
    }
    if (this.viewportSecondarySwatch) {
      this.viewportSecondarySwatch.style.backgroundColor = secondaryHex;
    }
    if (
      this.viewportPrimaryHexEl &&
      !this.viewportPrimaryHexEl.classList.contains("is-copied")
    ) {
      this.viewportPrimaryHexEl.textContent = primaryHex.toUpperCase();
    }
    if (
      this.viewportSecondaryHexEl &&
      !this.viewportSecondaryHexEl.classList.contains("is-copied")
    ) {
      this.viewportSecondaryHexEl.textContent = secondaryHex.toUpperCase();
    }
  }
}
