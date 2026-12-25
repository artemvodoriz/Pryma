import { invoke } from "@tauri-apps/api/core";
import { check, type Update } from "@tauri-apps/plugin-updater";
import pkg from "../../../package.json";
import {
  showConfirmDialog,
  type PrymaHub,
  type PrymaModule,
  type UpdateCandidate,
  type UpdateInfo,
  type UpdateProgress,
  type UpdateProvider,
} from "../../core";
import { GalleryUpdateToast } from "./GalleryUpdateToast";
import { UpdateModal } from "./UpdateModal";

const STORAGE_UPDATER_PREFS_KEY = "pryma:updater-prefs";
const STARTUP_CHECK_DELAY_MS = 2500;

interface UpdaterPrefs {
  skippedVersions: Record<string, string>;
}

function loadUpdaterPrefs(): UpdaterPrefs {
  try {
    const raw = localStorage.getItem(STORAGE_UPDATER_PREFS_KEY);
    if (!raw) return { skippedVersions: {} };
    const parsed = JSON.parse(raw) as Partial<UpdaterPrefs>;
    const skipped: Record<string, string> = {};
    if (parsed.skippedVersions && typeof parsed.skippedVersions === "object") {
      for (const [k, v] of Object.entries(parsed.skippedVersions)) {
        if (typeof v === "string") skipped[k] = v;
      }
    }
    return { skippedVersions: skipped };
  } catch {
    return { skippedVersions: {} };
  }
}

function saveUpdaterPrefs(prefs: UpdaterPrefs): void {
  try {
    localStorage.setItem(STORAGE_UPDATER_PREFS_KEY, JSON.stringify(prefs));
  } catch {
    // Ignore storage errors
  }
}

function isTauriRuntime(): boolean {
  return typeof window !== "undefined" && "__TAURI_INTERNALS__" in window;
}

/**
 * Core non-removable module responsible for checking the Pryma app and any
 * future registered module update providers, displaying a non-blocking toast
 * inside Gallery, and presenting release notes in a `.pryma-modal` dialog.
 */
export class UpdaterModule implements PrymaModule {
  readonly id = "mod-updater";

  private hub!: PrymaHub;
  private toast!: GalleryUpdateToast;
  private modal!: UpdateModal;
  private prefs: UpdaterPrefs = { skippedVersions: {} };
  private available: UpdateCandidate[] = [];
  private checking = false;
  private lastCheckedAt: number | null = null;
  private lastError: string | null = null;
  private startupTimer: number | null = null;
  private readonly unsubscribers: Array<() => void> = [];

  init(hub: PrymaHub): void {
    this.hub = hub;
    this.prefs = loadUpdaterPrefs();

    this.toast = new GalleryUpdateToast(hub.ui.gallerySystemSlot, {
      onInstallClick: (candidates) => {
        this.modal.open(candidates);
      },
      onSkipClick: (candidates) => {
        this.skipCandidates(candidates);
      },
    });

    this.modal = new UpdateModal(hub, {
      onInstallCandidate: (candidate, onProgress) =>
        this.installCandidate(candidate, onProgress),
      onSkipCandidate: (candidate) => this.skipCandidates([candidate]),
    });

    const unregisterCore = hub.registerUpdateProvider(
      this.createCoreAppProvider()
    );
    this.unsubscribers.push(unregisterCore);

    this.unsubscribers.push(
      hub.events.on("updates:check-request", ({ silent, openModalIfFound }) => {
        void this.checkAll({
          silent: silent ?? false,
          openModalIfFound: openModalIfFound ?? !silent,
        });
      }),
      hub.events.on("updates:open-modal", ({ providerId }) => {
        const list = providerId
          ? this.available.filter((c) => c.provider.id === providerId)
          : this.getVisibleCandidates();
        if (list.length > 0) {
          this.modal.open(list);
        }
      })
    );

    // Defer the silent startup check so initial rendering stays instant.
    this.startupTimer = window.setTimeout(() => {
      this.startupTimer = null;
      void this.checkAll({ silent: true, openModalIfFound: false });
    }, STARTUP_CHECK_DELAY_MS);
  }

  dispose(): void {
    if (this.startupTimer !== null) {
      window.clearTimeout(this.startupTimer);
      this.startupTimer = null;
    }
    for (const unsub of this.unsubscribers) {
      unsub();
    }
    this.unsubscribers.length = 0;
    this.modal.close();
    this.toast.dispose();
  }

  private createCoreAppProvider(): UpdateProvider {
    return {
      id: "pryma-core",
      kind: "app",
      name: "Pryma",
      currentVersion: pkg.version,
      requiresRestart: true,
      check: async (): Promise<UpdateInfo | null> => {
        if (!isTauriRuntime()) return null;
        const update = await check();
        if (!update) return null;
        return {
          version: update.version,
          changelog: update.body ?? "",
          date: update.date,
          payload: update,
        };
      },
      install: async (
        info: UpdateInfo,
        onProgress: (progress: UpdateProgress) => void
      ): Promise<void> => {
        const update = info.payload as Update | undefined;
        if (!update) {
          throw new Error("Update handle is missing.");
        }
        let downloadedBytes = 0;
        let totalBytes: number | null = null;
        await update.downloadAndInstall((event) => {
          if (event.event === "Started") {
            totalBytes = event.data.contentLength ?? null;
            onProgress({ downloadedBytes: 0, totalBytes, phase: "downloading" });
          } else if (event.event === "Progress") {
            downloadedBytes += event.data.chunkLength;
            onProgress({ downloadedBytes, totalBytes, phase: "downloading" });
          } else if (event.event === "Finished") {
            onProgress({ downloadedBytes, totalBytes, phase: "installing" });
          }
        });
        onProgress({ downloadedBytes, totalBytes, phase: "done" });
      },
    };
  }

  private async checkAll(options: {
    silent: boolean;
    openModalIfFound: boolean;
  }): Promise<void> {
    if (this.checking) return;
    this.checking = true;
    this.lastError = null;
    this.emitState();

    const providers = this.hub.getUpdateProviders();
    const results: UpdateCandidate[] = [];
    const errors: string[] = [];

    await Promise.all(
      providers.map(async (provider) => {
        try {
          const info = await provider.check();
          if (info) {
            results.push({ provider, info });
          }
        } catch (err) {
          if (!options.silent) {
            const msg = err instanceof Error ? err.message : String(err);
            errors.push(`${provider.name}: ${msg}`);
          }
        }
      })
    );

    this.available = results;
    this.checking = false;
    this.lastCheckedAt = Date.now();
    this.lastError = errors.length > 0 ? errors.join(" | ") : null;

    this.syncToast();
    this.emitState();

    if (options.silent) return;

    if (results.length > 0 && options.openModalIfFound) {
      this.modal.open(results);
      return;
    }

    const settingsOpen =
      document.querySelector(".pryma-settings-modal") !== null;
    if (settingsOpen) return;

    if (results.length === 0 && errors.length === 0) {
      await showConfirmDialog({
        title: "You're Up to Date",
        message: `Pryma v${pkg.version} is the latest available version.`,
        buttons: [{ id: "ok", label: "OK", variant: "primary" }],
        cancelId: "ok",
        focusId: "ok",
      });
    } else if (results.length === 0 && errors.length > 0) {
      await showConfirmDialog({
        title: "Update Check Failed",
        message: `Could not check for updates: ${errors.join("\n")}`,
        buttons: [{ id: "ok", label: "OK", variant: "primary" }],
        cancelId: "ok",
        focusId: "ok",
      });
    }
  }

  private getVisibleCandidates(): UpdateCandidate[] {
    return this.available.filter(
      (c) => this.prefs.skippedVersions[c.provider.id] !== c.info.version
    );
  }

  private syncToast(): void {
    this.toast.update(this.getVisibleCandidates());
  }

  private emitState(): void {
    this.hub.events.emit("updates:changed", {
      checking: this.checking,
      available: [...this.available],
      lastCheckedAt: this.lastCheckedAt,
      lastError: this.lastError,
    });
  }

  private skipCandidates(candidates: UpdateCandidate[]): void {
    for (const c of candidates) {
      this.prefs.skippedVersions[c.provider.id] = c.info.version;
    }
    saveUpdaterPrefs(this.prefs);
    this.syncToast();
    if (this.modal.isOpen()) {
      this.modal.setCandidates(this.getVisibleCandidates());
    }
  }

  private async installCandidate(
    candidate: UpdateCandidate,
    onProgress: (progress: UpdateProgress) => void
  ): Promise<boolean> {
    if (candidate.provider.requiresRestart) {
      const canRestart = await this.hub.confirmSaveDirtyTabs();
      if (!canRestart) return false;
    }

    await candidate.provider.install(candidate.info, onProgress);

    // Clear any prior skip marker and remove this target from pending updates.
    delete this.prefs.skippedVersions[candidate.provider.id];
    saveUpdaterPrefs(this.prefs);
    this.available = this.available.filter(
      (c) => c.provider.id !== candidate.provider.id
    );
    this.syncToast();
    this.emitState();
    this.modal.setCandidates(this.getVisibleCandidates());

    if (candidate.provider.requiresRestart && isTauriRuntime()) {
      await invoke("restart_app");
    }
    return true;
  }
}
