export interface AnchorPickerHandle {
  element: HTMLButtonElement;
  setAnchor(ax: number, ay: number): void;
  close(): void;
}

/**
 * Shared 3x3 anchor preset trigger + floating popover (used by Transform and Crop).
 */
export function createAnchorPicker(options: {
  initialX?: number;
  initialY?: number;
  title?: string;
  onChange: (ax: number, ay: number) => void;
}): AnchorPickerHandle {
  let curX = options.initialX ?? 0.5;
  let curY = options.initialY ?? 0.5;
  let popoverEl: HTMLElement | null = null;
  let outsideHandler: ((e: PointerEvent) => void) | null = null;

  const triggerBtn = document.createElement("button");
  triggerBtn.type = "button";
  triggerBtn.className = "pryma-anchor-trigger";
  triggerBtn.title = options.title ?? "Anchor preset";

  const dots: Array<{ el: HTMLElement; rx: number; ry: number }> = [];
  const ratios = [0, 0.5, 1];
  for (const ry of ratios) {
    for (const rx of ratios) {
      const dot = document.createElement("span");
      dot.className = "pryma-anchor-trigger-dot";
      dots.push({ el: dot, rx, ry });
      triggerBtn.appendChild(dot);
    }
  }

  const syncDots = () => {
    for (const d of dots) {
      const active = Math.abs(d.rx - curX) < 0.01 && Math.abs(d.ry - curY) < 0.01;
      d.el.classList.toggle("is-active", active);
    }
  };
  syncDots();

  const close = () => {
    if (outsideHandler) {
      window.removeEventListener("pointerdown", outsideHandler, true);
      outsideHandler = null;
    }
    if (popoverEl) {
      popoverEl.remove();
      popoverEl = null;
    }
  };

  triggerBtn.addEventListener("click", (e) => {
    e.stopPropagation();
    if (popoverEl) {
      close();
      return;
    }
    const rect = triggerBtn.getBoundingClientRect();
    const pop = document.createElement("div");
    pop.className = "pryma-anchor-popover";
    pop.addEventListener("pointerdown", (ev) => ev.stopPropagation());
    pop.addEventListener("contextmenu", (ev) => {
      ev.preventDefault();
      ev.stopPropagation();
    });

    const grid = document.createElement("div");
    grid.className = "pryma-anchor-grid";
    for (const ry of ratios) {
      for (const rx of ratios) {
        const btn = document.createElement("button");
        btn.type = "button";
        btn.className = "pryma-anchor-dot";
        if (Math.abs(rx - curX) < 0.01 && Math.abs(ry - curY) < 0.01) {
          btn.classList.add("is-active");
        }
        btn.addEventListener("click", () => {
          curX = rx;
          curY = ry;
          syncDots();
          close();
          options.onChange(rx, ry);
        });
        grid.appendChild(btn);
      }
    }

    pop.appendChild(grid);
    document.body.appendChild(pop);

    const popRect = pop.getBoundingClientRect();
    const left = Math.min(rect.left, window.innerWidth - popRect.width - 8);
    const top = Math.max(8, rect.top - popRect.height - 8);
    pop.style.left = `${Math.max(8, left)}px`;
    pop.style.top = `${top}px`;

    outsideHandler = (ev: PointerEvent) => {
      if (
        ev.target instanceof Node &&
        !pop.contains(ev.target) &&
        !triggerBtn.contains(ev.target)
      ) {
        close();
      }
    };
    window.addEventListener("pointerdown", outsideHandler, true);
    popoverEl = pop;
  });

  return {
    element: triggerBtn,
    setAnchor(ax: number, ay: number) {
      curX = ax;
      curY = ay;
      syncDots();
    },
    close,
  };
}

/**
 * Attaches horizontal drag-scrubbing (`ew-resize`) to any label element paired
 * with a numeric/range `<input>`. Works across all modules uniformly.
 */
export function attachLabelScrub(
  labelEl: HTMLElement,
  inputEl: HTMLInputElement,
  options?: {
    pixelsPerStep?: number;
    shiftMultiplier?: number;
    fallbackValue?: number;
    dispatchChangeLive?: boolean;
  }
): void {
  labelEl.classList.add("pryma-scrub-label");

  const pixelsPerStep = options?.pixelsPerStep ?? 2;
  const shiftMult = options?.shiftMultiplier ?? 4;

  labelEl.addEventListener("pointerdown", (e) => {
    if (e.button !== 0 || inputEl.disabled) return;
    e.preventDefault();
    e.stopPropagation();

    const stepAttr = Number.parseFloat(inputEl.step);
    const step = Number.isFinite(stepAttr) && stepAttr > 0 ? stepAttr : 1;
    const minAttr = Number.parseFloat(inputEl.min);
    const maxAttr = Number.parseFloat(inputEl.max);
    const min = Number.isFinite(minAttr) ? minAttr : -Infinity;
    const max = Number.isFinite(maxAttr) ? maxAttr : Infinity;

    const parsed = Number.parseFloat(inputEl.value);
    const startVal = Number.isFinite(parsed)
      ? parsed
      : (options?.fallbackValue ?? 0);
    const startX = e.clientX;
    let changed = false;

    const precision = step < 1 ? Math.max(1, String(step).split(".")[1]?.length ?? 1) : 0;

    const onMove = (ev: PointerEvent) => {
      const mult = ev.shiftKey ? shiftMult : 1;
      const steps = Math.round(((ev.clientX - startX) / pixelsPerStep) * mult);
      let next = startVal + steps * step;
      next = Math.max(min, Math.min(max, next));
      const formatted =
        precision > 0 ? next.toFixed(precision) : String(Math.round(next));

      if (formatted !== inputEl.value) {
        inputEl.value = formatted;
        changed = true;
        inputEl.dispatchEvent(new Event("input", { bubbles: true }));
        if (options?.dispatchChangeLive) {
          inputEl.dispatchEvent(new Event("change", { bubbles: true }));
        }
      }
    };

    const onUp = () => {
      window.removeEventListener("pointermove", onMove);
      window.removeEventListener("pointerup", onUp);
      window.removeEventListener("pointercancel", onUp);
      if (changed && !options?.dispatchChangeLive) {
        inputEl.dispatchEvent(new Event("change", { bubbles: true }));
      }
    };

    window.addEventListener("pointermove", onMove);
    window.addEventListener("pointerup", onUp);
    window.addEventListener("pointercancel", onUp);
  });
}

export interface ToggleSwitchHandle {
  row: HTMLElement;
  setChecked(checked: boolean): void;
}

/**
 * Shared labeled toggle switch row using a standard pill switch control.
 */
export function createToggleSwitch(options: {
  label: string;
  checked: boolean;
  title?: string;
  onChange: (checked: boolean) => void;
}): ToggleSwitchHandle {
  let isChecked = options.checked;
  const row = document.createElement("label");
  row.className = "pryma-switch-row";
  if (options.title) row.title = options.title;

  const text = document.createElement("span");
  text.className = "pryma-switch-label";
  text.textContent = options.label;

  const btn = document.createElement("button");
  btn.type = "button";
  btn.setAttribute("role", "switch");
  btn.className = "pryma-switch";
  const thumb = document.createElement("span");
  thumb.className = "pryma-switch-thumb";
  btn.appendChild(thumb);

  const sync = () => {
    btn.setAttribute("aria-checked", String(isChecked));
    btn.classList.toggle("is-on", isChecked);
  };
  sync();

  btn.addEventListener("click", (e) => {
    e.preventDefault();
    isChecked = !isChecked;
    sync();
    options.onChange(isChecked);
  });

  row.append(text, btn);
  return {
    row,
    setChecked(checked: boolean) {
      isChecked = checked;
      sync();
    },
  };
}

/**
 * Returns true when keyboard focus is inside a text input, textarea,
 * select element, or contentEditable host.
 */
export function isInputFocused(target: EventTarget | null): boolean {
  if (!(target instanceof HTMLElement)) return false;
  const tag = target.tagName;
  return (
    tag === "INPUT" ||
    tag === "TEXTAREA" ||
    tag === "SELECT" ||
    target.isContentEditable
  );
}
