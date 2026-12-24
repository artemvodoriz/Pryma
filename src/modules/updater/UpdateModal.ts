import {
  attachFloatingWindowDrag,
  hasBlockingModalOpen,
  type PrymaHub,
  type UpdateCandidate,
  type UpdateProgress,
} from "../../core";
import { renderChangelogMarkdown } from "./changelogRenderer";

export interface UpdateModalCallbacks {
  onInstallCandidate(
    candidate: UpdateCandidate,
    onProgress: (progress: UpdateProgress) => void
  ): Promise<boolean>;
  onSkipCandidate(candidate: UpdateCandidate): void;
}

function formatBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

function formatDate(raw?: string): string | null {
  if (!raw) return null;
  const d = new Date(raw);
  if (Number.isNaN(d.getTime())) return null;
  return d.toLocaleDateString(undefined, {
    year: "numeric",
    month: "short",
    day: "numeric",
  });
}

/**
 * Standard `.pryma-modal` dialog presenting release notes (changelog) and
 * per-target download/install controls for the app core and registered modules.
 */
export class UpdateModal {
  private overlayEl: HTMLElement | null = null;
  private listEl: HTMLElement | null = null;
  private closeBtn: HTMLButtonElement | null = null;
  private primaryInstallBtn: HTMLButtonElement | null = null;
  private candidates: UpdateCandidate[] = [];
  private isInstalling = false;
  private lastWindowPos: { left: number; top: number } | null = null;
  private unbindEsc: (() => void) | null = null;

  constructor(
    private readonly hub: PrymaHub,
    private readonly callbacks: UpdateModalCallbacks
  ) {}

  isOpen(): boolean {
    return this.overlayEl !== null;
  }

  open(candidates: UpdateCandidate[]): void {
    this.candidates = [...candidates];
    if (this.candidates.length === 0) return;

    if (this.overlayEl) {
      this.renderCandidates();
      return;
    }

    if (hasBlockingModalOpen()) return;

    const overlay = document.createElement("div");
    overlay.className = "pryma-modal-overlay";

    const dialog = document.createElement("div");
    dialog.className = "pryma-modal pryma-update-modal";

    const title = document.createElement("div");
    title.className = "pryma-modal-title";
    title.textContent =
      candidates.length === 1
        ? `Update Available — ${candidates[0].provider.name} v${candidates[0].info.version}`
        : "Available Updates";

    const listEl = document.createElement("div");
    listEl.className = "pryma-update-list";
    this.listEl = listEl;

    const footer = document.createElement("div");
    footer.className = "pryma-modal-footer";

    const closeBtn = document.createElement("button");
    closeBtn.type = "button";
    closeBtn.className = "pryma-btn-compact";
    closeBtn.textContent = "Close";
    closeBtn.addEventListener("click", () => {
      if (!this.isInstalling) this.close();
    });
    this.closeBtn = closeBtn;

    const primaryBtn = document.createElement("button");
    primaryBtn.type = "button";
    primaryBtn.className = "pryma-btn-compact is-active";
    primaryBtn.textContent =
      candidates.length === 1 ? "Install Update" : "Install All";
    primaryBtn.addEventListener("click", () => {
      void this.installSequence([...this.candidates]);
    });
    this.primaryInstallBtn = primaryBtn;

    footer.append(closeBtn, primaryBtn);

    overlay.addEventListener("click", (e) => {
      if (e.target === overlay && !this.isInstalling) {
        this.close();
      }
    });

    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape" && !this.isInstalling) {
        e.preventDefault();
        this.close();
      }
    };
    window.addEventListener("keydown", onKey);
    this.unbindEsc = () => window.removeEventListener("keydown", onKey);

    dialog.append(title, listEl, footer);
    overlay.appendChild(dialog);
    document.body.appendChild(overlay);
    this.overlayEl = overlay;
    attachFloatingWindowDrag(dialog, title, this.lastWindowPos, (pos) => {
      this.lastWindowPos = pos;
    });

    this.renderCandidates();
  }

  setCandidates(candidates: UpdateCandidate[]): void {
    this.candidates = [...candidates];
    if (!this.overlayEl) return;
    if (this.candidates.length === 0 && !this.isInstalling) {
      this.close();
      return;
    }
    this.renderCandidates();
  }

  close(): void {
    if (this.unbindEsc) {
      this.unbindEsc();
      this.unbindEsc = null;
    }
    if (this.overlayEl) {
      this.overlayEl.remove();
      this.overlayEl = null;
    }
    this.listEl = null;
    this.closeBtn = null;
    this.primaryInstallBtn = null;
    this.isInstalling = false;
  }

  private renderCandidates(): void {
    if (!this.listEl) return;
    this.listEl.textContent = "";

    const multiple = this.candidates.length > 1;
    if (this.primaryInstallBtn) {
      this.primaryInstallBtn.textContent = multiple
        ? "Install All"
        : "Install Update";
      this.primaryInstallBtn.disabled =
        this.isInstalling || this.candidates.length === 0;
    }
    if (this.closeBtn) {
      this.closeBtn.disabled = this.isInstalling;
    }

    for (const candidate of this.candidates) {
      const card = document.createElement("div");
      card.className = "pryma-modal-field is-stacked pryma-update-card";
      card.dataset.providerId = candidate.provider.id;

      const head = document.createElement("div");
      head.className = "pryma-update-card-head";

      const titleGroup = document.createElement("div");
      titleGroup.className = "pryma-update-card-title";

      const nameEl = document.createElement("span");
      nameEl.className = "pryma-update-card-name";
      nameEl.textContent = candidate.provider.name;

      const badge = document.createElement("span");
      badge.className = "pryma-update-badge";
      badge.textContent =
        candidate.provider.kind === "app" ? "App" : "Module";

      titleGroup.append(nameEl, badge);

      const verEl = document.createElement("span");
      verEl.className = "pryma-update-card-version";
      const metaParts = [
        `v${candidate.provider.currentVersion} → v${candidate.info.version}`,
      ];
      const dateStr = formatDate(candidate.info.date);
      if (dateStr) metaParts.push(dateStr);
      if (
        typeof candidate.info.sizeBytes === "number" &&
        candidate.info.sizeBytes > 0
      ) {
        metaParts.push(formatBytes(candidate.info.sizeBytes));
      }
      verEl.textContent = metaParts.join("  •  ");

      head.append(titleGroup, verEl);

      const notesLabel = document.createElement("div");
      notesLabel.className = "pryma-levels-section-label";
      notesLabel.textContent = "Changelog";

      const changelog = document.createElement("div");
      changelog.className = "pryma-update-changelog";
      renderChangelogMarkdown(changelog, candidate.info.changelog, (url) => {
        this.hub.openExternalUrl(url);
      });

      const progressWrap = document.createElement("div");
      progressWrap.className = "pryma-update-progress";
      progressWrap.hidden = true;

      const progressTrack = document.createElement("div");
      progressTrack.className = "pryma-update-progress-track";
      const progressFill = document.createElement("div");
      progressFill.className = "pryma-update-progress-fill";
      progressTrack.appendChild(progressFill);

      const progressText = document.createElement("div");
      progressText.className = "pryma-update-progress-text";
      progressWrap.append(progressTrack, progressText);

      const errorEl = document.createElement("div");
      errorEl.className = "pryma-update-error";
      errorEl.hidden = true;

      card.append(head, notesLabel, changelog, progressWrap, errorEl);

      if (multiple) {
        const cardActions = document.createElement("div");
        cardActions.className = "pryma-update-card-actions";

        const skipBtn = document.createElement("button");
        skipBtn.type = "button";
        skipBtn.className = "pryma-btn-compact";
        skipBtn.textContent = "Skip";
        skipBtn.disabled = this.isInstalling;
        skipBtn.addEventListener("click", () => {
          this.callbacks.onSkipCandidate(candidate);
        });

        const itemInstallBtn = document.createElement("button");
        itemInstallBtn.type = "button";
        itemInstallBtn.className = "pryma-btn-compact is-active";
        itemInstallBtn.textContent = "Install";
        itemInstallBtn.disabled = this.isInstalling;
        itemInstallBtn.addEventListener("click", () => {
          void this.installSequence([candidate]);
        });

        cardActions.append(skipBtn, itemInstallBtn);
        card.appendChild(cardActions);
      }

      this.listEl.appendChild(card);
    }
  }

  private async installSequence(targets: UpdateCandidate[]): Promise<void> {
    if (this.isInstalling || targets.length === 0) return;
    this.isInstalling = true;
    this.setControlsDisabled(true);

    try {
      // Install module updates before an app restart update when running "Install All".
      const ordered = [...targets].sort((a, b) => {
        if (a.provider.requiresRestart === b.provider.requiresRestart) return 0;
        return a.provider.requiresRestart ? 1 : -1;
      });

      for (const candidate of ordered) {
        const card = this.listEl?.querySelector(
          `[data-provider-id="${CSS.escape(candidate.provider.id)}"]`
        );
        const progressWrap = card?.querySelector(
          ".pryma-update-progress"
        ) as HTMLElement | null;
        const progressFill = card?.querySelector(
          ".pryma-update-progress-fill"
        ) as HTMLElement | null;
        const progressText = card?.querySelector(
          ".pryma-update-progress-text"
        ) as HTMLElement | null;
        const errorEl = card?.querySelector(
          ".pryma-update-error"
        ) as HTMLElement | null;

        if (errorEl) {
          errorEl.hidden = true;
          errorEl.textContent = "";
        }
        if (progressWrap && progressFill && progressText) {
          progressWrap.hidden = false;
          progressFill.style.width = "0%";
          progressText.textContent = "Preparing download...";
        }

        try {
          const completed = await this.callbacks.onInstallCandidate(
            candidate,
            (progress) => {
              if (!progressFill || !progressText) return;
              if (progress.phase === "downloading") {
                if (progress.totalBytes && progress.totalBytes > 0) {
                  const pct = Math.min(
                    100,
                    Math.round(
                      (progress.downloadedBytes / progress.totalBytes) * 100
                    )
                  );
                  progressFill.style.width = `${pct}%`;
                  progressText.textContent = `Downloading... ${pct}% (${formatBytes(progress.downloadedBytes)} / ${formatBytes(progress.totalBytes)})`;
                } else {
                  progressFill.style.width = "45%";
                  progressText.textContent = `Downloading... ${formatBytes(progress.downloadedBytes)}`;
                }
              } else if (progress.phase === "installing") {
                progressFill.style.width = "100%";
                progressText.textContent = "Installing update...";
              } else {
                progressFill.style.width = "100%";
                progressText.textContent = "Update installed.";
              }
            }
          );

          if (!completed) {
            if (progressWrap) progressWrap.hidden = true;
            break;
          }
        } catch (err) {
          if (progressWrap) progressWrap.hidden = true;
          if (errorEl) {
            errorEl.hidden = false;
            errorEl.textContent =
              err instanceof Error ? err.message : String(err);
          }
          break;
        }
      }
    } finally {
      this.isInstalling = false;
      this.setControlsDisabled(false);
      if (this.candidates.length === 0 && this.overlayEl) {
        this.close();
      }
    }
  }

  private setControlsDisabled(disabled: boolean): void {
    if (this.closeBtn) this.closeBtn.disabled = disabled;
    if (this.primaryInstallBtn) this.primaryInstallBtn.disabled = disabled;
    if (!this.listEl) return;
    const buttons = this.listEl.querySelectorAll("button");
    for (const btn of buttons) {
      if (btn.classList.contains("pryma-changelog-link")) continue;
      btn.disabled = disabled;
    }
  }
}
