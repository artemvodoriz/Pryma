import { setIcon, type UpdateCandidate } from "../../core";

export interface GalleryUpdateToastCallbacks {
  onInstallClick(candidates: UpdateCandidate[]): void;
  onSkipClick(candidates: UpdateCandidate[]): void;
}

/**
 * Symmetrical update card mounted inside the Gallery footer's right-hand
 * system messages slot. Hidden automatically when all updates are skipped or installed.
 */
export class GalleryUpdateToast {
  private readonly host: HTMLElement;
  private readonly root: HTMLElement;
  private readonly badgeEl: HTMLElement;
  private readonly titleEl: HTMLElement;
  private readonly subtitleEl: HTMLElement;
  private readonly skipBtn: HTMLButtonElement;
  private readonly installBtn: HTMLButtonElement;
  private candidates: UpdateCandidate[] = [];

  constructor(
    systemSlot: HTMLElement,
    private readonly callbacks: GalleryUpdateToastCallbacks
  ) {
    this.host = systemSlot;

    this.root = document.createElement("div");
    this.root.className = "pryma-update-toast";
    this.root.hidden = true;
    this.root.setAttribute("role", "status");

    const iconBadge = document.createElement("div");
    iconBadge.className = "pryma-update-toast-icon";
    setIcon(iconBadge, "export", { size: 22, strokeWidth: 1.75 });

    const copy = document.createElement("div");
    copy.className = "pryma-update-toast-copy";

    const header = document.createElement("div");
    header.className = "pryma-update-toast-header";

    this.titleEl = document.createElement("div");
    this.titleEl.className = "pryma-update-toast-title";
    this.titleEl.textContent = "Update Available";

    this.badgeEl = document.createElement("span");
    this.badgeEl.className = "pryma-update-badge";

    header.append(this.titleEl, this.badgeEl);

    this.subtitleEl = document.createElement("div");
    this.subtitleEl.className = "pryma-update-toast-subtitle";

    copy.append(header, this.subtitleEl);

    const actions = document.createElement("div");
    actions.className = "pryma-update-toast-actions";

    this.skipBtn = document.createElement("button");
    this.skipBtn.type = "button";
    this.skipBtn.className = "pryma-btn-compact";
    this.skipBtn.textContent = "Skip";
    this.skipBtn.addEventListener("click", () => {
      if (this.candidates.length > 0) {
        this.callbacks.onSkipClick([...this.candidates]);
      }
    });

    this.installBtn = document.createElement("button");
    this.installBtn.type = "button";
    this.installBtn.className = "pryma-btn-compact is-active";
    this.installBtn.textContent = "Install";
    this.installBtn.addEventListener("click", () => {
      if (this.candidates.length > 0) {
        this.callbacks.onInstallClick([...this.candidates]);
      }
    });

    actions.append(this.installBtn, this.skipBtn);
    this.root.append(iconBadge, copy, actions);
    this.host.append(this.root);
  }

  update(candidates: UpdateCandidate[]): void {
    this.candidates = [...candidates];
    if (candidates.length === 0) {
      this.root.hidden = true;
      this.host.classList.remove("has-update");
      return;
    }

    if (candidates.length === 1) {
      const only = candidates[0];
      this.titleEl.textContent = "Update Available";
      this.badgeEl.textContent = only.provider.kind === "app" ? "App" : "Module";
      this.subtitleEl.textContent = `${only.provider.name} v${only.provider.currentVersion} → v${only.info.version}`;
      this.skipBtn.textContent = "Skip Version";
      this.skipBtn.title = `Skip v${only.info.version}`;
      this.installBtn.textContent = `Install v${only.info.version}`;
    } else {
      const hasApp = candidates.some((c) => c.provider.kind === "app");
      this.titleEl.textContent = "Updates Available";
      this.badgeEl.textContent = hasApp ? "App + Modules" : "Modules";
      this.subtitleEl.textContent = `${candidates.length} updates ready to review and install.`;
      this.skipBtn.textContent = "Skip All";
      this.skipBtn.title = "Skip all available updates";
      this.installBtn.textContent = "View & Install";
    }

    this.root.hidden = false;
    this.host.classList.add("has-update");
  }

  dispose(): void {
    this.host.classList.remove("has-update");
    this.root.remove();
  }
}
