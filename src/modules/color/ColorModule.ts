import {
  hexToPacked,
  packedToHex,
  type PrymaHub,
  type PrymaModule,
} from "../../core";

const QUICK_PALETTE = [
  "#000000",
  "#ffffff",
  "#7f7f7f",
  "#c4c4c4",
  "#e53935",
  "#fb8c00",
  "#fdd835",
  "#43a047",
  "#00acc1",
  "#1e88e5",
  "#5e35b1",
  "#d81b60",
  "#5d4037",
  "#8d6e63",
  "#263238",
  "#90a4ae",
];

/**
 * Color module: manages Primary/Secondary color indicators, compact Color panel,
 * quick swatches, and X / D hotkeys.
 */
export class ColorModule implements PrymaModule {
  readonly id = "mod-color";

  private hub!: PrymaHub;
  private toolbarSwatchBox!: HTMLElement;
  private primarySwatch!: HTMLButtonElement;
  private secondarySwatch!: HTMLButtonElement;

  private panelEl!: HTMLElement;
  private colorPicker!: HTMLInputElement;
  private hexInput!: HTMLInputElement;
  private editingTarget: "primary" | "secondary" = "primary";

  private readonly unsubscribers: Array<() => void> = [];

  init(hub: PrymaHub): void {
    this.hub = hub;
    this.mountToolbarWidget();
    this.mountRightPanel();
    this.syncFromStore();
    this.bindEvents();
  }

  dispose(): void {
    for (const unsub of this.unsubscribers) {
      unsub();
    }
    this.unsubscribers.length = 0;
    this.toolbarSwatchBox.remove();
    this.panelEl.remove();
  }

  private mountToolbarWidget(): void {
    this.toolbarSwatchBox = document.createElement("div");
    this.toolbarSwatchBox.className = "pryma-color-widget";

    const stack = document.createElement("div");
    stack.className = "pryma-swatch-stack";

    this.secondarySwatch = document.createElement("button");
    this.secondarySwatch.type = "button";
    this.secondarySwatch.className = "pryma-swatch pryma-swatch-secondary";
    this.secondarySwatch.title = "Secondary Color";
    this.secondarySwatch.addEventListener("click", () => {
      this.editingTarget = "secondary";
      this.syncFromStore();
      this.colorPicker.click();
    });

    this.primarySwatch = document.createElement("button");
    this.primarySwatch.type = "button";
    this.primarySwatch.className = "pryma-swatch pryma-swatch-primary";
    this.primarySwatch.title = "Primary Color";
    this.primarySwatch.addEventListener("click", () => {
      this.editingTarget = "primary";
      this.syncFromStore();
      this.colorPicker.click();
    });

    stack.append(this.secondarySwatch, this.primarySwatch);

    const actions = document.createElement("div");
    actions.className = "pryma-color-actions";

    const swapBtn = document.createElement("button");
    swapBtn.type = "button";
    swapBtn.className = "pryma-mini-btn";
    swapBtn.textContent = "⇄";
    swapBtn.title = "Swap Primary / Secondary (X)";
    swapBtn.addEventListener("click", () => this.hub.doc.swapColors());

    const resetBtn = document.createElement("button");
    resetBtn.type = "button";
    resetBtn.className = "pryma-mini-btn";
    resetBtn.textContent = "D";
    resetBtn.title = "Reset to Black / White (D)";
    resetBtn.addEventListener("click", () => this.hub.doc.resetColors());

    actions.append(swapBtn, resetBtn);
    this.toolbarSwatchBox.append(stack, actions);
    this.hub.ui.leftToolbar.appendChild(this.toolbarSwatchBox);
  }

  private mountRightPanel(): void {
    this.panelEl = document.createElement("section");
    this.panelEl.className = "pryma-panel";

    const header = document.createElement("div");
    header.className = "pryma-panel-header";
    header.textContent = "Color";

    const body = document.createElement("div");
    body.className = "pryma-panel-body";

    const pickerRow = document.createElement("div");
    pickerRow.className = "pryma-color-picker-row";

    this.colorPicker = document.createElement("input");
    this.colorPicker.type = "color";
    this.colorPicker.className = "pryma-color-native";
    this.colorPicker.title = "Pick active color";
    this.colorPicker.addEventListener("input", () => {
      const packed = hexToPacked(this.colorPicker.value);
      if (this.editingTarget === "primary") {
        this.hub.doc.setPrimaryColor(packed);
      } else {
        this.hub.doc.setSecondaryColor(packed);
      }
    });

    this.hexInput = document.createElement("input");
    this.hexInput.type = "text";
    this.hexInput.className = "pryma-hex-input";
    this.hexInput.maxLength = 7;
    this.hexInput.spellcheck = false;
    this.hexInput.title = "Hex color (#RRGGBB)";
    this.hexInput.addEventListener("change", () => {
      const val = this.hexInput.value.trim();
      const normalized = val.startsWith("#") ? val : `#${val}`;
      if (/^#[0-9a-fA-F]{6}$/.test(normalized)) {
        const packed = hexToPacked(normalized);
        if (this.editingTarget === "primary") {
          this.hub.doc.setPrimaryColor(packed);
        } else {
          this.hub.doc.setSecondaryColor(packed);
        }
      } else {
        this.syncFromStore();
      }
    });

    pickerRow.append(this.colorPicker, this.hexInput);

    const paletteGrid = document.createElement("div");
    paletteGrid.className = "pryma-palette-grid";
    for (const hex of QUICK_PALETTE) {
      const swatch = document.createElement("button");
      swatch.type = "button";
      swatch.className = "pryma-palette-cell";
      swatch.style.backgroundColor = hex;
      swatch.title = `${hex} (Left: Primary, Right: Secondary)`;
      swatch.addEventListener("click", () => {
        this.hub.doc.setPrimaryColor(hexToPacked(hex));
      });
      swatch.addEventListener("contextmenu", (e) => {
        e.preventDefault();
        this.hub.doc.setSecondaryColor(hexToPacked(hex));
      });
      paletteGrid.appendChild(swatch);
    }

    body.append(pickerRow, paletteGrid);
    this.panelEl.append(header, body);
    this.hub.ui.rightPanels.appendChild(this.panelEl);
  }

  private bindEvents(): void {
    this.unsubscribers.push(
      this.hub.events.on("color:changed", () => this.syncFromStore())
    );

    const onKeyDown = (e: KeyboardEvent) => {
      if (this.isInputFocused(e.target)) return;
      if (e.ctrlKey || e.metaKey || e.altKey) return;

      if (e.code === "KeyX") {
        e.preventDefault();
        this.hub.doc.swapColors();
      } else if (e.code === "KeyD") {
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

    this.primarySwatch.style.backgroundColor = primaryHex;
    this.secondarySwatch.style.backgroundColor = secondaryHex;

    const activeHex =
      this.editingTarget === "primary" ? primaryHex : secondaryHex;
    this.colorPicker.value = activeHex;
    this.hexInput.value = activeHex.toUpperCase();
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
