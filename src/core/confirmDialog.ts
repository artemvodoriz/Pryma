import { attachFloatingWindowDrag } from "./uiWidgets";

export interface ConfirmDialogButton<T extends string> {
  id: T;
  label: string;
  variant?: "default" | "primary" | "danger";
}

export interface ConfirmDialogOptions<T extends string> {
  title: string;
  message: string;
  buttons: ConfirmDialogButton<T>[];
  cancelId: T;
  focusId?: T;
}

let lastDialogPos: { left: number; top: number } | null = null;

/**
 * Displays a modal confirmation dialog matching Pryma's standard .pryma-confirm-modal styling.
 * Resolves with the clicked button's id (or cancelId when Escape is pressed).
 */
export function showConfirmDialog<T extends string>(
  options: ConfirmDialogOptions<T>
): Promise<T> {
  return new Promise<T>((resolve) => {
    const overlay = document.createElement("div");
    overlay.className = "pryma-modal-overlay";

    const modal = document.createElement("div");
    modal.className = "pryma-modal pryma-confirm-modal";
    modal.addEventListener("pointerdown", (e) => e.stopPropagation());

    const titleEl = document.createElement("div");
    titleEl.className = "pryma-modal-title";
    titleEl.textContent = options.title;

    const msgEl = document.createElement("p");
    msgEl.className = "pryma-confirm-text";
    msgEl.textContent = options.message;

    const footerEl = document.createElement("div");
    footerEl.className = "pryma-modal-footer";

    let closed = false;
    let detachDrag: (() => void) | null = null;

    const close = (result: T) => {
      if (closed) return;
      closed = true;
      window.removeEventListener("keydown", onKeyDown, true);
      detachDrag?.();
      overlay.remove();
      resolve(result);
    };

    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        e.preventDefault();
        e.stopPropagation();
        close(options.cancelId);
      }
    };

    let focusBtn: HTMLButtonElement | null = null;
    for (const btnDef of options.buttons) {
      const btn = document.createElement("button");
      btn.type = "button";
      btn.className = "pryma-btn-compact";
      if (btnDef.variant === "primary") {
        btn.classList.add("is-primary");
      } else if (btnDef.variant === "danger") {
        btn.classList.add("is-danger");
      }
      btn.textContent = btnDef.label;
      btn.addEventListener("click", () => {
        close(btnDef.id);
      });
      if (options.focusId === btnDef.id) {
        focusBtn = btn;
      }
      footerEl.appendChild(btn);
    }

    modal.append(titleEl, msgEl, footerEl);
    overlay.appendChild(modal);
    document.body.appendChild(overlay);

    detachDrag = attachFloatingWindowDrag(
      modal,
      titleEl,
      lastDialogPos,
      (pos) => {
        lastDialogPos = pos;
      }
    );

    window.addEventListener("keydown", onKeyDown, true);
    focusBtn?.focus();
  });
}
