import { invoke } from "@tauri-apps/api/core";
import { open as openDialog } from "@tauri-apps/plugin-dialog";
import { attachFloatingWindowDrag, setIcon } from "../../core";

export interface SaveFileModalOptions {
  title: string;
  defaultName: string;
  initialDir?: string | null;
}

const RECENT_DIRS_STORAGE_KEY = "pryma:recent-save-dirs";
const MAX_RECENT_DIRS = 5;
let lastSaveWindowPos: { left: number; top: number } | null = null;

function getRecentSaveDirs(): string[] {
  try {
    const raw = localStorage.getItem(RECENT_DIRS_STORAGE_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    return parsed.filter(
      (item): item is string => typeof item === "string" && item.length > 0
    );
  } catch {
    return [];
  }
}

export function recordRecentSaveDir(filePath: string): void {
  const dir = getParentDir(filePath);
  if (!dir) return;
  const existing = getRecentSaveDirs().filter((d) => d !== dir);
  const next = [dir, ...existing].slice(0, MAX_RECENT_DIRS);
  try {
    localStorage.setItem(RECENT_DIRS_STORAGE_KEY, JSON.stringify(next));
  } catch {
    // Ignore storage errors
  }
}

export function getParentDir(path: string): string | null {
  const trimmed = path.replace(/[\\/]+$/, "");
  if (!trimmed) return null;
  const idx = Math.max(trimmed.lastIndexOf("/"), trimmed.lastIndexOf("\\"));
  if (idx < 0) return null;
  if (idx === 0) return "/";
  return trimmed.slice(0, idx);
}

function getBaseName(path: string): string {
  const trimmed = path.replace(/[\\/]+$/, "");
  if (!trimmed || trimmed === "/") return "/";
  const idx = Math.max(trimmed.lastIndexOf("/"), trimmed.lastIndexOf("\\"));
  return idx >= 0 ? trimmed.slice(idx + 1) : trimmed;
}

function joinPath(dir: string, fileName: string): string {
  const sep = dir.includes("\\") && !dir.includes("/") ? "\\" : "/";
  if (dir === "/" || dir.endsWith("/") || dir.endsWith("\\")) {
    return `${dir}${fileName}`;
  }
  return `${dir}${sep}${fileName}`;
}

function normalizePrymaFileName(raw: string): string {
  const trimmed = raw.trim().replace(/[\\/]/g, "");
  if (!trimmed) return "";
  return trimmed.toLowerCase().endsWith(".pryma") ? trimmed : `${trimmed}.pryma`;
}

function stripPrymaExt(name: string): string {
  return name.toLowerCase().endsWith(".pryma") ? name.slice(0, -6) : name;
}

/**
 * Opens a compact Save / Save As modal with a keyboard-layout-safe filename input,
 * recent folders, and a native OS folder picker (avoiding macOS TCC prompts).
 */
export async function openSaveFileModal(
  options: SaveFileModalOptions
): Promise<string | null> {
  const recentDirs = getRecentSaveDirs();
  let currentDir: string | null = options.initialDir || recentDirs[0] || null;

  return new Promise<string | null>((resolve) => {
    let settled = false;
    let pendingOverwritePath: string | null = null;

    const finish = (result: string | null) => {
      if (settled) return;
      settled = true;
      window.removeEventListener("keydown", onKeyDown, true);
      overlay.remove();
      resolve(result);
    };

    const overlay = document.createElement("div");
    overlay.className = "pryma-modal-overlay";
    overlay.addEventListener("pointerdown", (e) => {
      if (e.target === overlay) {
        finish(null);
      }
    });

    const modal = document.createElement("div");
    modal.className = "pryma-modal pryma-save-modal";
    modal.addEventListener("pointerdown", (e) => e.stopPropagation());

    const titleEl = document.createElement("div");
    titleEl.className = "pryma-modal-title";
    titleEl.textContent = options.title;

    // 1. File Name Input Row
    const nameRow = document.createElement("div");
    nameRow.className = "pryma-save-field-row";

    const nameLbl = document.createElement("label");
    nameLbl.className = "pryma-save-field-label";
    nameLbl.textContent = "Name";

    const nameWrap = document.createElement("div");
    nameWrap.className = "pryma-save-name-input-wrap";

    const nameInput = document.createElement("input");
    nameInput.type = "text";
    nameInput.className = "pryma-modal-input pryma-save-name-input";
    nameInput.value = stripPrymaExt(options.defaultName || "Untitled");
    nameInput.placeholder = "Project name";
    nameInput.spellcheck = false;

    const extBadge = document.createElement("span");
    extBadge.className = "pryma-save-ext-badge";
    extBadge.textContent = ".pryma";

    nameWrap.append(nameInput, extBadge);
    nameRow.append(nameLbl, nameWrap);

    // 2. Folder Picker Row
    const folderRow = document.createElement("div");
    folderRow.className = "pryma-save-field-row";

    const folderLbl = document.createElement("span");
    folderLbl.className = "pryma-save-field-label";
    folderLbl.textContent = "Folder";

    const folderControls = document.createElement("div");
    folderControls.className = "pryma-save-folder-controls";

    const folderPathEl = document.createElement("div");
    folderPathEl.className = "pryma-save-folder-path";

    const chooseFolderBtn = document.createElement("button");
    chooseFolderBtn.type = "button";
    chooseFolderBtn.className = "pryma-btn-compact";
    chooseFolderBtn.textContent = "Choose…";
    chooseFolderBtn.title = "Choose destination folder";

    folderControls.append(folderPathEl, chooseFolderBtn);
    folderRow.append(folderLbl, folderControls);

    // 3. Recent Folders (when available)
    const recentWrap = document.createElement("div");
    recentWrap.className = "pryma-save-recent-wrap";

    // 4. Overwrite Warning Banner (hidden by default)
    const overwriteBar = document.createElement("div");
    overwriteBar.className = "pryma-save-overwrite-bar";
    overwriteBar.style.display = "none";

    const overwriteText = document.createElement("span");
    overwriteText.className = "pryma-save-overwrite-text";

    const overwriteConfirmBtn = document.createElement("button");
    overwriteConfirmBtn.type = "button";
    overwriteConfirmBtn.className = "pryma-btn-compact is-danger";
    overwriteConfirmBtn.textContent = "Replace";

    const overwriteCancelBtn = document.createElement("button");
    overwriteCancelBtn.type = "button";
    overwriteCancelBtn.className = "pryma-btn-compact";
    overwriteCancelBtn.textContent = "Keep Editing";

    overwriteBar.append(overwriteText, overwriteCancelBtn, overwriteConfirmBtn);

    // 5. Footer
    const footerEl = document.createElement("div");
    footerEl.className = "pryma-save-footer";

    const cancelBtn = document.createElement("button");
    cancelBtn.type = "button";
    cancelBtn.className = "pryma-btn-compact";
    cancelBtn.textContent = "Cancel";
    cancelBtn.addEventListener("click", () => finish(null));

    const saveBtn = document.createElement("button");
    saveBtn.type = "button";
    saveBtn.className = "pryma-btn-compact is-primary";
    saveBtn.textContent = "Save";

    footerEl.append(cancelBtn, saveBtn);

    modal.append(titleEl, nameRow, folderRow, recentWrap, overwriteBar, footerEl);
    overlay.appendChild(modal);
    document.body.appendChild(overlay);
    attachFloatingWindowDrag(modal, titleEl, lastSaveWindowPos, (pos) => {
      lastSaveWindowPos = pos;
    });

    const hideOverwriteWarning = () => {
      pendingOverwritePath = null;
      overwriteBar.style.display = "none";
    };

    const syncFolderUI = () => {
      if (currentDir) {
        folderPathEl.textContent = currentDir;
        folderPathEl.title = currentDir;
        folderPathEl.classList.remove("is-empty");
      } else {
        folderPathEl.textContent = "No folder selected";
        folderPathEl.title = "";
        folderPathEl.classList.add("is-empty");
      }

      recentWrap.innerHTML = "";
      if (recentDirs.length > 0) {
        const hdr = document.createElement("div");
        hdr.className = "pryma-save-recent-title";
        hdr.textContent = "Recent Folders";
        recentWrap.appendChild(hdr);

        const list = document.createElement("div");
        list.className = "pryma-save-recent-list";
        for (const dir of recentDirs) {
          const btn = document.createElement("button");
          btn.type = "button";
          btn.className = "pryma-save-recent-chip";
          if (currentDir === dir) btn.classList.add("is-active");
          btn.title = dir;

          const icon = document.createElement("span");
          icon.className = "pryma-save-recent-icon";
          setIcon(icon, "folder");

          const lbl = document.createElement("span");
          lbl.className = "pryma-save-recent-label";
          lbl.textContent = getBaseName(dir);

          btn.append(icon, lbl);
          btn.addEventListener("click", () => {
            currentDir = dir;
            hideOverwriteWarning();
            syncFolderUI();
            nameInput.focus();
          });
          list.appendChild(btn);
        }
        recentWrap.appendChild(list);
      }

      saveBtn.disabled = normalizePrymaFileName(nameInput.value).length === 0;
    };

    const pickFolder = async (): Promise<string | null> => {
      const picked = await openDialog({
        directory: true,
        multiple: false,
        defaultPath: currentDir ?? undefined,
        title: "Choose Save Folder",
      });
      if (typeof picked === "string" && picked.length > 0) {
        currentDir = picked;
        hideOverwriteWarning();
        syncFolderUI();
        nameInput.focus();
        return picked;
      }
      return null;
    };

    const attemptConfirmSave = async () => {
      const fileName = normalizePrymaFileName(nameInput.value);
      if (!fileName) {
        nameInput.focus();
        return;
      }
      if (!currentDir) {
        const picked = await pickFolder();
        if (!picked) return;
      }

      const targetPath = joinPath(currentDir!, fileName);

      if (pendingOverwritePath === targetPath) {
        finish(targetPath);
        return;
      }

      const exists = await invoke<boolean>("path_exists", { path: targetPath }).catch(
        () => false
      );
      if (exists) {
        pendingOverwritePath = targetPath;
        overwriteText.textContent = `"${fileName}" already exists. Replace it?`;
        overwriteBar.style.display = "flex";
        return;
      }

      finish(targetPath);
    };

    chooseFolderBtn.addEventListener("click", () => {
      void pickFolder();
    });

    nameInput.addEventListener("input", () => {
      hideOverwriteWarning();
      saveBtn.disabled = normalizePrymaFileName(nameInput.value).length === 0;
    });
    nameInput.addEventListener("keydown", (e) => {
      if (e.key === "Enter") {
        e.preventDefault();
        e.stopPropagation();
        void attemptConfirmSave();
      }
    });

    saveBtn.addEventListener("click", () => {
      void attemptConfirmSave();
    });
    overwriteConfirmBtn.addEventListener("click", () => {
      if (pendingOverwritePath) {
        finish(pendingOverwritePath);
      }
    });
    overwriteCancelBtn.addEventListener("click", () => {
      hideOverwriteWarning();
      nameInput.focus();
      nameInput.select();
    });

    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        e.preventDefault();
        e.stopPropagation();
        finish(null);
      }
    };
    window.addEventListener("keydown", onKeyDown, true);

    syncFolderUI();
    nameInput.focus();
    nameInput.select();
  });
}
