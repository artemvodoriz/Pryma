import { setIcon } from "./icons";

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

let ewResizeLockCount = 0;

/**
 * Locks the horizontal resize cursor (`--cursor-ew-resize`) across the entire
 * document during pointer-drag scrubbing or slider dragging, returning a
 * release callback that restores normal cursor behavior.
 */
export function lockEwResizeCursor(): () => void {
  ewResizeLockCount++;
  document.body.classList.add("pryma-cursor-ew-resize");
  let released = false;
  return () => {
    if (released) return;
    released = true;
    ewResizeLockCount = Math.max(0, ewResizeLockCount - 1);
    if (ewResizeLockCount === 0) {
      document.body.classList.remove("pryma-cursor-ew-resize");
    }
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
    const releaseCursor = lockEwResizeCursor();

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
      releaseCursor();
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
  setDisabled(disabled: boolean): void;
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
  let isDisabled = false;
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
    btn.disabled = isDisabled;
    row.classList.toggle("is-disabled", isDisabled);
  };
  sync();

  btn.addEventListener("click", (e) => {
    e.preventDefault();
    if (isDisabled) return;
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
    setDisabled(disabled: boolean) {
      isDisabled = disabled;
      sync();
    },
  };
}

export interface SegmentedToggleOption<T extends string> {
  value: T;
  label: string;
  title?: string;
}

export interface SegmentedToggleHandle<T extends string> {
  element: HTMLElement;
  setValue(value: T): void;
  setDisabled(disabled: boolean): void;
}

/**
 * Shared compact dual-state segmented toggle (two halves joined into one pill).
 * Clicking anywhere on the control toggles between the two states and highlights
 * the active half.
 */
export function createSegmentedToggle<T extends string>(options: {
  options: readonly [SegmentedToggleOption<T>, SegmentedToggleOption<T>];
  value: T;
  title?: string;
  onChange: (value: T) => void;
}): SegmentedToggleHandle<T> {
  const [optA, optB] = options.options;
  let currentValue: T = options.value;
  let isDisabled = false;

  const wrap = document.createElement("div");
  wrap.className = "pryma-segmented-toggle";
  wrap.setAttribute("role", "group");
  if (options.title) wrap.title = options.title;

  const makeHalf = (opt: SegmentedToggleOption<T>): HTMLButtonElement => {
    const btn = document.createElement("button");
    btn.type = "button";
    btn.className = "pryma-segmented-btn";
    btn.textContent = opt.label;
    if (opt.title) btn.title = opt.title;
    btn.addEventListener("click", () => {
      if (isDisabled) return;
      currentValue = currentValue === optA.value ? optB.value : optA.value;
      sync();
      options.onChange(currentValue);
    });
    return btn;
  };

  const btnA = makeHalf(optA);
  const btnB = makeHalf(optB);
  wrap.append(btnA, btnB);

  const sync = () => {
    const aActive = currentValue === optA.value;
    btnA.classList.toggle("is-active", aActive);
    btnB.classList.toggle("is-active", !aActive);
    btnA.setAttribute("aria-pressed", String(aActive));
    btnB.setAttribute("aria-pressed", String(!aActive));
  };
  sync();

  return {
    element: wrap,
    setValue(value: T) {
      currentValue = value;
      sync();
    },
    setDisabled(disabled: boolean) {
      isDisabled = disabled;
      wrap.classList.toggle("is-disabled", disabled);
      btnA.disabled = disabled;
      btnB.disabled = disabled;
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

interface BlockingModalEntry {
  overlay: HTMLElement;
  modal: HTMLElement;
  onEscape?: () => void;
  onKeyDown?: (e: KeyboardEvent) => boolean;
  allowInputKeys: boolean;
}

const blockingModalStack: BlockingModalEntry[] = [];
let blockingKeyGuardInstalled = false;

/**
 * Installs a single top-priority window capture keydown guard for blocking
 * modal dialogs. Call once during Hub initialization before modules register
 * their own capture-phase shortcuts.
 */
export function initBlockingModalKeyGuard(): void {
  if (blockingKeyGuardInstalled) return;
  blockingKeyGuardInstalled = true;

  window.addEventListener(
    "keydown",
    (e: KeyboardEvent) => {
      const top = blockingModalStack[blockingModalStack.length - 1];
      if (!top) return;

      if (e.key === "Escape") {
        e.preventDefault();
        e.stopPropagation();
        top.onEscape?.();
        return;
      }

      if (e.key === "Tab") {
        const focusable = Array.from(
          top.modal.querySelectorAll<HTMLElement>(
            'button:not([disabled]), input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])'
          )
        );
        if (focusable.length === 0) {
          e.preventDefault();
          e.stopPropagation();
          return;
        }
        const active = document.activeElement;
        const idx =
          active instanceof HTMLElement ? focusable.indexOf(active) : -1;
        if (e.shiftKey) {
          if (idx <= 0) {
            e.preventDefault();
            e.stopPropagation();
            focusable[focusable.length - 1].focus();
          }
        } else if (idx === -1 || idx >= focusable.length - 1) {
          e.preventDefault();
          e.stopPropagation();
          focusable[0].focus();
        }
        return;
      }

      const insideModal =
        e.target instanceof Node && top.modal.contains(e.target);

      if (top.onKeyDown?.(e)) {
        return;
      }

      if (top.allowInputKeys && insideModal && isInputFocused(e.target)) {
        return;
      }

      if (
        insideModal &&
        (e.key === "Enter" || e.key === " ") &&
        e.target instanceof HTMLElement &&
        e.target.tagName === "BUTTON" &&
        !e.metaKey &&
        !e.ctrlKey &&
        !e.altKey
      ) {
        return;
      }

      e.preventDefault();
      e.stopPropagation();
    },
    true
  );
}

/**
 * Returns true if any transparent blocking modal dialog overlay is currently open.
 */
export function hasBlockingModalOpen(): boolean {
  return (
    blockingModalStack.length > 0 ||
    document.querySelector(".pryma-modal-overlay.is-blocking") !== null
  );
}

/**
 * Marks a `.pryma-modal-overlay` as blocking (transparent, no dimming), stops
 * background pointer/wheel/contextmenu interactions, traps Tab focus inside
 * `modal`, and registers the modal with the global key guard so background
 * shortcuts cannot fire while it is open.
 */
export function attachBlockingModalGuards(
  overlay: HTMLElement,
  modal: HTMLElement,
  options: {
    onEscape?: () => void;
    onKeyDown?: (e: KeyboardEvent) => boolean;
    allowInputKeys?: boolean;
  } = {}
): () => void {
  initBlockingModalKeyGuard();
  overlay.classList.add("is-blocking");
  overlay.setAttribute("role", "dialog");
  overlay.setAttribute("aria-modal", "true");

  const entry: BlockingModalEntry = {
    overlay,
    modal,
    onEscape: options.onEscape,
    onKeyDown: options.onKeyDown,
    allowInputKeys: Boolean(options.allowInputKeys),
  };
  blockingModalStack.push(entry);

  const stopEvent = (e: Event) => {
    e.stopPropagation();
  };
  const onContextMenu = (e: Event) => {
    e.stopPropagation();
    if (
      !(
        e.target instanceof HTMLInputElement ||
        e.target instanceof HTMLTextAreaElement
      )
    ) {
      e.preventDefault();
    }
  };
  const onWheel = (e: Event) => {
    e.stopPropagation();
    if (e.target === overlay) {
      e.preventDefault();
    }
  };
  const stopModalKeyBubble = (e: KeyboardEvent) => {
    e.stopPropagation();
  };

  overlay.addEventListener("pointerdown", stopEvent);
  overlay.addEventListener("contextmenu", onContextMenu);
  overlay.addEventListener("wheel", onWheel, { passive: false });
  modal.addEventListener("keydown", stopModalKeyBubble);

  let cleaned = false;
  return () => {
    if (cleaned) return;
    cleaned = true;
    const idx = blockingModalStack.indexOf(entry);
    if (idx !== -1) {
      blockingModalStack.splice(idx, 1);
    }
    overlay.removeEventListener("pointerdown", stopEvent);
    overlay.removeEventListener("contextmenu", onContextMenu);
    overlay.removeEventListener("wheel", onWheel);
    modal.removeEventListener("keydown", stopModalKeyBubble);
  };
}

/**
 * Makes a floating window draggable by `handleEl`, positions it initially
 * (centered by default, or at `initialPos`), and clamps it inside the viewport.
 */
export function attachFloatingWindowDrag(
  win: HTMLElement,
  handleEl: HTMLElement,
  initialPos?: { left: number; top: number } | null,
  onMovePos?: (pos: { left: number; top: number }) => void
): () => void {
  const clampPos = (left: number, top: number) => {
    const r = win.getBoundingClientRect();
    return {
      left: Math.max(8, Math.min(window.innerWidth - r.width - 8, left)),
      top: Math.max(8, Math.min(window.innerHeight - r.height - 8, top)),
    };
  };

  const applyInitial = () => {
    const r = win.getBoundingClientRect();
    const rawLeft = initialPos
      ? initialPos.left
      : Math.round((window.innerWidth - r.width) / 2);
    const rawTop = initialPos
      ? initialPos.top
      : Math.max(40, Math.round((window.innerHeight - r.height) / 2));
    const pos = clampPos(rawLeft, rawTop);
    win.style.left = `${pos.left}px`;
    win.style.top = `${pos.top}px`;
  };
  applyInitial();

  const onPointerDown = (e: PointerEvent) => {
    if (e.button !== 0) return;
    if (
      e.target instanceof HTMLElement &&
      e.target.closest("button, input, select, textarea")
    ) {
      return;
    }
    e.preventDefault();
    const startX = e.clientX;
    const startY = e.clientY;
    const r = win.getBoundingClientRect();
    const origLeft = r.left;
    const origTop = r.top;

    const onMove = (ev: PointerEvent) => {
      const pos = clampPos(
        origLeft + (ev.clientX - startX),
        origTop + (ev.clientY - startY)
      );
      win.style.left = `${pos.left}px`;
      win.style.top = `${pos.top}px`;
      onMovePos?.(pos);
    };
    const onUp = () => {
      window.removeEventListener("pointermove", onMove);
      window.removeEventListener("pointerup", onUp);
    };
    window.addEventListener("pointermove", onMove);
    window.addEventListener("pointerup", onUp);
  };

  handleEl.addEventListener("pointerdown", onPointerDown);
  return () => {
    handleEl.removeEventListener("pointerdown", onPointerDown);
  };
}

/**
 * Computes the default bottom corner position inside the viewport canvas area
 * for floating adjustment and color picker windows (bottom-right for right-handed,
 * bottom-left for left-handed).
 */
export function getViewportBottomRightPos(
  viewportEl: HTMLElement,
  win: HTMLElement,
  margin = 12,
  isLeftHanded = false
): { left: number; top: number } {
  const vp = viewportEl.getBoundingClientRect();
  const mr = win.getBoundingClientRect();
  const left = isLeftHanded
    ? Math.max(12, Math.round(vp.left + margin))
    : Math.max(12, Math.round(vp.right - mr.width - margin));
  return {
    left,
    top: Math.max(48, Math.round(vp.bottom - mr.height - margin)),
  };
}

export interface SelectDropdownOption<T extends string = string> {
  value: T;
  label: string;
  title?: string;
  disabled?: boolean;
  /** Optional section header rendered above the first consecutive item sharing this group name. */
  group?: string;
}

export interface SelectDropdownHandle<T extends string = string> {
  element: HTMLButtonElement;
  getValue(): T;
  setValue(value: T): void;
  setItems(items: ReadonlyArray<SelectDropdownOption<T>>): void;
  setDisabled(disabled: boolean): void;
  close(): void;
}

let activeSelectMenuClose: (() => void) | null = null;

/**
 * Shared in-DOM select trigger + popup menu matching Pryma's native select
 * styling (`.pryma-layers-select` / `.pryma-smart-select` / `.pryma-modal-input`)
 * with a Tabler chevron icon. Keeps appearance identical across macOS, Windows,
 * and Linux and avoids native OS popup menus swallowing the first canvas
 * pointer event on macOS WKWebView.
 */
export function createSelectDropdown<T extends string>(options: {
  items: ReadonlyArray<SelectDropdownOption<T>>;
  value: T;
  className?: string;
  title?: string;
  preferAbove?: boolean;
  disabled?: boolean;
  onChange: (value: T) => void;
}): SelectDropdownHandle<T> {
  let currentValue = options.value;
  let currentItems = options.items;
  const trigger = document.createElement("button");
  trigger.type = "button";
  trigger.className = options.className
    ? `${options.className} pryma-select-trigger`
    : "pryma-layers-select pryma-select-trigger";
  if (options.title) trigger.title = options.title;
  trigger.disabled = Boolean(options.disabled);

  const labelEl = document.createElement("span");
  labelEl.className = "pryma-select-label";

  const caretEl = document.createElement("span");
  caretEl.className = "pryma-select-caret";
  setIcon(caretEl, "chevronDown", { size: 12, strokeWidth: 2 });

  trigger.append(labelEl, caretEl);

  const syncLabel = () => {
    const active = currentItems.find((item) => item.value === currentValue);
    labelEl.textContent = active ? active.label : currentValue;
    if (active?.title) {
      trigger.title = active.title;
    } else if (options.title) {
      trigger.title = options.title;
    }
  };
  syncLabel();

  let menuEl: HTMLElement | null = null;
  let cleanupListeners: (() => void) | null = null;

  const close = () => {
    if (cleanupListeners) {
      cleanupListeners();
      cleanupListeners = null;
    }
    if (menuEl) {
      menuEl.remove();
      menuEl = null;
    }
    trigger.classList.remove("is-open");
    if (activeSelectMenuClose === close) {
      activeSelectMenuClose = null;
    }
  };

  const open = () => {
    if (trigger.disabled || currentItems.length === 0) return;
    const wasOpen = menuEl !== null;
    if (activeSelectMenuClose) activeSelectMenuClose();
    if (wasOpen) return;

    const menu = document.createElement("div");
    menu.className = "pryma-context-menu pryma-select-menu";
    menu.addEventListener("pointerdown", (ev) => ev.stopPropagation());
    menu.addEventListener("wheel", (ev) => ev.stopPropagation());
    menu.addEventListener("contextmenu", (ev) => ev.preventDefault());

    let lastGroup: string | undefined;
    for (const item of currentItems) {
      if (item.group && item.group !== lastGroup) {
        if (lastGroup !== undefined) {
          const divider = document.createElement("div");
          divider.className = "pryma-context-divider";
          menu.appendChild(divider);
        }
        const sectionTitle = document.createElement("div");
        sectionTitle.className = "pryma-context-section-title";
        sectionTitle.textContent = item.group;
        menu.appendChild(sectionTitle);
        lastGroup = item.group;
      }
      const btn = document.createElement("button");
      btn.type = "button";
      btn.className = "pryma-context-item pryma-select-option";
      if (item.title) btn.title = item.title;
      btn.disabled = Boolean(item.disabled);
      const lbl = document.createElement("span");
      lbl.textContent = item.label;
      btn.appendChild(lbl);
      if (item.value === currentValue) {
        const chk = document.createElement("span");
        chk.className = "pryma-context-check";
        chk.textContent = "✓";
        btn.appendChild(chk);
      }
      btn.addEventListener("click", (ev) => {
        ev.stopPropagation();
        if (item.disabled) return;
        close();
        trigger.blur();
        if (item.value === currentValue) return;
        currentValue = item.value;
        syncLabel();
        options.onChange(item.value);
      });
      menu.appendChild(btn);
    }

    document.body.appendChild(menu);
    const tRect = trigger.getBoundingClientRect();
    menu.style.minWidth = `${Math.max(108, Math.ceil(tRect.width))}px`;
    const mRect = menu.getBoundingClientRect();
    const left = Math.max(
      8,
      Math.min(window.innerWidth - mRect.width - 8, tRect.left)
    );
    const topAbove = tRect.top - mRect.height - 4;
    const topBelow = tRect.bottom + 4;
    const preferAbove = options.preferAbove ?? false;
    const rawTop = preferAbove
      ? topAbove >= 8
        ? topAbove
        : topBelow
      : topBelow + mRect.height <= window.innerHeight - 8
        ? topBelow
        : topAbove;
    const top = Math.max(
      8,
      Math.min(window.innerHeight - mRect.height - 8, rawTop)
    );

    menu.style.left = `${left}px`;
    menu.style.top = `${top}px`;
    trigger.classList.add("is-open");

    const onOutsideDown = (ev: PointerEvent) => {
      const target = ev.target as Node | null;
      if (target && !menu.contains(target) && !trigger.contains(target)) {
        close();
      }
    };
    const onKeyDown = (ev: KeyboardEvent) => {
      if (ev.key === "Escape") {
        ev.preventDefault();
        ev.stopPropagation();
        ev.stopImmediatePropagation();
        close();
      }
    };
    const onResize = () => close();
    window.addEventListener("pointerdown", onOutsideDown, true);
    window.addEventListener("keydown", onKeyDown, true);
    window.addEventListener("resize", onResize);

    menuEl = menu;
    activeSelectMenuClose = close;
    cleanupListeners = () => {
      window.removeEventListener("pointerdown", onOutsideDown, true);
      window.removeEventListener("keydown", onKeyDown, true);
      window.removeEventListener("resize", onResize);
    };
  };

  trigger.addEventListener("click", (ev) => {
    ev.stopPropagation();
    open();
  });

  return {
    element: trigger,
    getValue: () => currentValue,
    setValue: (value: T) => {
      currentValue = value;
      syncLabel();
    },
    setItems: (items: ReadonlyArray<SelectDropdownOption<T>>) => {
      currentItems = items;
      syncLabel();
    },
    setDisabled: (disabled: boolean) => {
      trigger.disabled = disabled;
      if (disabled) close();
    },
    close,
  };
}
