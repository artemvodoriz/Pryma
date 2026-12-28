import { DEFAULT_FONT_ID } from "./textMath";
import type { EventBus } from "./EventBus";

export type FontSource = "builtin" | "user" | "system";

export interface FontMeta {
  id: string;
  name: string;
  /** CSS font-family name registered via FontFace API (or OS family name for system fonts). */
  family: string;
  /** Suggested native pixel grid size for razor-sharp 1:1 rendering. */
  nativeSize: number;
  /** Human-readable script / language coverage summary. */
  scripts: string;
  /** License label for attribution (built-in fonts are open-license only). */
  license: string;
  /** Origin category used to separate font lists cleanly in UI. */
  source: FontSource;
  /** Whether this font is bundled inside Pryma or imported by the user. */
  builtin: boolean;
  /** Public URL relative to app root (built-in fonts only). */
  url?: string;
  /** Original file name on disk (user fonts only). */
  fileName?: string;
  /** File size in bytes (when known). */
  sizeBytes?: number;
}

interface StoredUserFontRecord {
  id: string;
  name: string;
  family: string;
  fileName: string;
  sizeBytes: number;
}

interface TauriUserFontEntry {
  file_name: string;
  size_bytes: number;
}

/**
 * Curated open-license (SIL OFL 1.1) multilingual pixel font database.
 * System fonts are intentionally excluded so projects stay crisp and portable.
 */
export const BUILTIN_PIXEL_FONTS: readonly FontMeta[] = [
  {
    id: "fusion-pixel-12",
    name: "Fusion Pixel 12",
    family: "PrymaFusionPixel12",
    nativeSize: 12,
    scripts: "Latin, Cyrillic, Greek, JP, KR, ZH",
    license: "SIL OFL 1.1",
    source: "builtin",
    builtin: true,
    url: "/fonts/fusion-pixel-12px-proportional-latin.otf.woff2",
  },
  {
    id: "fusion-pixel-10",
    name: "Fusion Pixel 10",
    family: "PrymaFusionPixel10",
    nativeSize: 10,
    scripts: "Latin, Cyrillic, Greek, JP, KR, ZH",
    license: "SIL OFL 1.1",
    source: "builtin",
    builtin: true,
    url: "/fonts/fusion-pixel-10px-proportional-latin.otf.woff2",
  },
  {
    id: "press-start-2p",
    name: "Press Start 2P",
    family: "PrymaPressStart2P",
    nativeSize: 8,
    scripts: "Latin, Cyrillic, Ukrainian, Greek",
    license: "SIL OFL 1.1",
    source: "builtin",
    builtin: true,
    url: "/fonts/PressStart2P-Regular.ttf",
  },
  {
    id: "tiny5",
    name: "Tiny5",
    family: "PrymaTiny5",
    nativeSize: 8,
    scripts: "Latin, Cyrillic, Ukrainian, Greek",
    license: "SIL OFL 1.1",
    source: "builtin",
    builtin: true,
    url: "/fonts/Tiny5.ttf",
  },
] as const;

const IDB_NAME = "pryma-user-fonts";
const IDB_STORE = "fonts";
const STORAGE_USER_FONT_META_KEY = "pryma:user-fonts-meta";
export const STORAGE_SHOW_SYSTEM_FONTS_KEY = "pryma:show-system-fonts";
const SYSTEM_FONT_PREFIX = "system:";

function readShowSystemFontsPref(): boolean {
  try {
    return localStorage.getItem(STORAGE_SHOW_SYSTEM_FONTS_KEY) === "true";
  } catch {
    return false;
  }
}

function isTauriRuntime(): boolean {
  return typeof window !== "undefined" && "__TAURI_INTERNALS__" in window;
}

function sanitizeFontDisplayName(fileName: string): string {
  return fileName
    .replace(/\.(ttf|otf|woff2?)$/i, "")
    .replace(/[_-]+/g, " ")
    .replace(/\s+/g, " ")
    .trim() || "Custom Font";
}

function makeUserFontId(fileName: string): string {
  const base = fileName
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "");
  return `user:${base || "font"}`;
}

function makeUserFontFamily(id: string): string {
  return `PrymaUser_${id.replace(/[^a-zA-Z0-9_]/g, "_")}`;
}

function openIdb(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    const req = indexedDB.open(IDB_NAME, 1);
    req.onupgradeneeded = () => {
      if (!req.result.objectStoreNames.contains(IDB_STORE)) {
        req.result.createObjectStore(IDB_STORE, { keyPath: "id" });
      }
    };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
}

async function idbPutFont(record: StoredUserFontRecord, bytes: ArrayBuffer): Promise<void> {
  const db = await openIdb();
  return new Promise((resolve, reject) => {
    const tx = db.transaction(IDB_STORE, "readwrite");
    tx.objectStore(IDB_STORE).put({ ...record, bytes });
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error);
  });
}

async function idbDeleteFont(id: string): Promise<void> {
  const db = await openIdb();
  return new Promise((resolve, reject) => {
    const tx = db.transaction(IDB_STORE, "readwrite");
    tx.objectStore(IDB_STORE).delete(id);
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error);
  });
}

async function idbListFonts(): Promise<Array<StoredUserFontRecord & { bytes: ArrayBuffer }>> {
  const db = await openIdb();
  return new Promise((resolve, reject) => {
    const tx = db.transaction(IDB_STORE, "readonly");
    const req = tx.objectStore(IDB_STORE).getAll();
    req.onsuccess = () => resolve((req.result as Array<StoredUserFontRecord & { bytes: ArrayBuffer }>) ?? []);
    req.onerror = () => reject(req.error);
  });
}

/**
 * Manages built-in open-license pixel fonts and user-imported fonts.
 * Intentionally never enumerates OS system fonts.
 */
export class FontRegistry {
  private readonly userFonts = new Map<string, FontMeta>();
  private systemFonts: FontMeta[] = [];
  private systemFontsLoaded = false;
  private showSystemFonts = readShowSystemFontsPref();
  private readonly loadedIds = new Set<string>();
  private readonly loadingPromises = new Map<string, Promise<boolean>>();
  private readonly registeredFaces = new Map<string, FontFace>();
  private initialized = false;
  private events: EventBus | null = null;

  /**
   * Binds the hub event bus so font changes notify UI panels and canvas.
   */
  attachEvents(events: EventBus): void {
    this.events = events;
  }

  /**
   * Initializes user-imported fonts from Tauri app data storage (or IndexedDB on web)
   * and starts preloading the default built-in pixel font.
   * System fonts are only enumerated when `showSystemFonts` is explicitly enabled.
   */
  async init(): Promise<void> {
    if (this.initialized) return;
    this.initialized = true;
    await this.loadUserFontIndex();
    await this.ensureFontLoaded(DEFAULT_FONT_ID);
    if (this.showSystemFonts) {
      await this.loadSystemFonts();
    }
  }

  /**
   * Returns whether OS system fonts are currently shown in font pickers (default: `false`).
   */
  getShowSystemFonts(): boolean {
    return this.showSystemFonts;
  }

  /**
   * Enables or disables displaying OS system fonts in font pickers.
   */
  async setShowSystemFonts(enabled: boolean): Promise<void> {
    this.showSystemFonts = enabled;
    try {
      localStorage.setItem(STORAGE_SHOW_SYSTEM_FONTS_KEY, enabled ? "true" : "false");
    } catch {
      // Ignore storage errors.
    }
    if (enabled && !this.systemFontsLoaded) {
      await this.loadSystemFonts();
    }
    this.events?.emit("fonts:changed", {});
  }

  /**
   * Returns all available fonts (built-in pixel fonts, user-imported fonts, and optionally system fonts).
   */
  getAllFonts(): FontMeta[] {
    if (this.showSystemFonts && this.systemFonts.length > 0) {
      return [...BUILTIN_PIXEL_FONTS, ...this.userFonts.values(), ...this.systemFonts];
    }
    return [...BUILTIN_PIXEL_FONTS, ...this.userFonts.values()];
  }

  /**
   * Returns only the curated built-in pixel fonts.
   */
  getBuiltinFonts(): readonly FontMeta[] {
    return BUILTIN_PIXEL_FONTS;
  }

  /**
   * Returns only user-imported fonts.
   */
  getUserFonts(): FontMeta[] {
    return [...this.userFonts.values()];
  }

  /**
   * Returns loaded OS system fonts (empty until `showSystemFonts` is enabled).
   */
  getSystemFonts(): readonly FontMeta[] {
    return this.showSystemFonts ? this.systemFonts : [];
  }

  /**
   * Looks up font metadata by ID.
   */
  getFontMeta(fontId: string): FontMeta | undefined {
    const builtin = BUILTIN_PIXEL_FONTS.find((f) => f.id === fontId);
    if (builtin) return builtin;
    const user = this.userFonts.get(fontId);
    if (user) return user;
    if (fontId.startsWith(SYSTEM_FONT_PREFIX)) {
      const existing = this.systemFonts.find((f) => f.id === fontId);
      if (existing) return existing;
      const family = fontId.slice(SYSTEM_FONT_PREFIX.length);
      if (family) {
        return {
          id: fontId,
          name: family,
          family,
          nativeSize: 16,
          scripts: "OS System",
          license: "System",
          source: "system",
          builtin: false,
        };
      }
    }
    return undefined;
  }

  /**
   * Returns the CSS font-family string for rendering `fontId`, falling back to the default pixel font.
   */
  getFontFamily(fontId: string): string {
    const meta = this.getFontMeta(fontId);
    if (meta) return meta.family;
    return BUILTIN_PIXEL_FONTS[0].family;
  }

  /**
   * Returns true if `fontId` exists in built-in, user-imported, or enabled system fonts.
   */
  hasFont(fontId: string): boolean {
    if (BUILTIN_PIXEL_FONTS.some((f) => f.id === fontId)) return true;
    if (this.userFonts.has(fontId)) return true;
    if (this.showSystemFonts && fontId.startsWith(SYSTEM_FONT_PREFIX)) {
      return this.systemFonts.some((f) => f.id === fontId);
    }
    return false;
  }

  /**
   * Returns true if `fontId` has already been loaded into `document.fonts`.
   */
  isFontLoaded(fontId: string): boolean {
    if (fontId.startsWith(SYSTEM_FONT_PREFIX)) return true;
    return this.loadedIds.has(fontId);
  }

  /**
   * Ensures a font's `FontFace` is loaded into `document.fonts`.
   * Resolves to `true` when loaded successfully, `false` otherwise.
   */
  ensureFontLoaded(fontId: string): Promise<boolean> {
    if (fontId.startsWith(SYSTEM_FONT_PREFIX)) {
      return Promise.resolve(true);
    }
    if (this.loadedIds.has(fontId)) {
      return Promise.resolve(true);
    }
    const existing = this.loadingPromises.get(fontId);
    if (existing) return existing;

    const promise = this.loadFontInternal(fontId).finally(() => {
      this.loadingPromises.delete(fontId);
    });
    this.loadingPromises.set(fontId, promise);
    return promise;
  }

  /**
   * Imports a custom font file (`.ttf`, `.otf`, `.woff`, `.woff2`), persists it locally,
   * registers it via `FontFace`, and emits `"fonts:changed"`.
   */
  async importUserFont(fileName: string, data: Uint8Array): Promise<FontMeta> {
    const cleanName = fileName.trim();
    if (!/\.(ttf|otf|woff2?)$/i.test(cleanName)) {
      throw new Error("Supported formats: .ttf, .otf, .woff, .woff2");
    }
    if (data.byteLength === 0) {
      throw new Error("Font file is empty");
    }

    const id = makeUserFontId(cleanName);
    const family = makeUserFontFamily(id);
    const displayName = sanitizeFontDisplayName(cleanName);
    const bufferCopy = data.slice().buffer;

    // Validate the binary font by loading it into a FontFace first.
    const face = new FontFace(family, bufferCopy);
    await face.load();

    // Persist on disk (Tauri) or IndexedDB (browser).
    let storedFileName = cleanName;
    if (isTauriRuntime()) {
      const { invoke } = await import("@tauri-apps/api/core");
      storedFileName = await invoke<string>("save_user_font", bufferCopy, {
        headers: {
          "x-pryma-font-name": encodeURIComponent(cleanName),
        },
      });
    } else {
      await idbPutFont(
        {
          id,
          name: displayName,
          family,
          fileName: cleanName,
          sizeBytes: data.byteLength,
        },
        bufferCopy
      );
    }

    const prevFace = this.registeredFaces.get(id);
    if (prevFace) {
      document.fonts.delete(prevFace);
    }
    document.fonts.add(face);
    this.registeredFaces.set(id, face);
    this.loadedIds.add(id);

    const meta: FontMeta = {
      id,
      name: displayName,
      family,
      nativeSize: 12,
      scripts: "Custom",
      license: "User Imported",
      source: "user",
      builtin: false,
      fileName: storedFileName,
      sizeBytes: data.byteLength,
    };
    this.userFonts.set(id, meta);
    this.persistMetaCache();
    this.events?.emit("fonts:changed", {});
    return meta;
  }

  /**
   * Deletes a user-imported font from storage and unregisters it from `document.fonts`.
   */
  async removeUserFont(fontId: string): Promise<void> {
    const meta = this.userFonts.get(fontId);
    if (!meta || meta.builtin) return;

    if (isTauriRuntime() && meta.fileName) {
      const { invoke } = await import("@tauri-apps/api/core");
      await invoke("delete_user_font", { fileName: meta.fileName });
    } else {
      await idbDeleteFont(fontId);
    }

    const face = this.registeredFaces.get(fontId);
    if (face) {
      document.fonts.delete(face);
      this.registeredFaces.delete(fontId);
    }
    this.loadedIds.delete(fontId);
    this.userFonts.delete(fontId);
    this.persistMetaCache();
    this.events?.emit("fonts:changed", {});
  }

  private async loadFontInternal(fontId: string): Promise<boolean> {
    const meta = this.getFontMeta(fontId);
    if (!meta) return false;
    if (typeof document === "undefined" || typeof FontFace === "undefined") {
      return false;
    }

    try {
      let face: FontFace;
      if (meta.builtin && meta.url) {
        face = new FontFace(meta.family, `url("${meta.url}")`);
      } else if (!meta.builtin && meta.fileName && isTauriRuntime()) {
        const { invoke } = await import("@tauri-apps/api/core");
        const bytes = await invoke<ArrayBuffer>("read_user_font", {
          fileName: meta.fileName,
        });
        face = new FontFace(meta.family, bytes);
      } else {
        return false;
      }

      await face.load();
      document.fonts.add(face);
      this.registeredFaces.set(fontId, face);
      this.loadedIds.add(fontId);
      this.events?.emit("fonts:changed", {});
      return true;
    } catch {
      return false;
    }
  }

  private async loadUserFontIndex(): Promise<void> {
    if (isTauriRuntime()) {
      try {
        const { invoke } = await import("@tauri-apps/api/core");
        const entries = await invoke<TauriUserFontEntry[]>("list_user_fonts");
        for (const entry of entries) {
          const id = makeUserFontId(entry.file_name);
          const meta: FontMeta = {
            id,
            name: sanitizeFontDisplayName(entry.file_name),
            family: makeUserFontFamily(id),
            nativeSize: 12,
            scripts: "Custom",
            license: "User Imported",
            source: "user",
            builtin: false,
            fileName: entry.file_name,
            sizeBytes: entry.size_bytes,
          };
          this.userFonts.set(id, meta);
        }
        this.persistMetaCache();
      } catch {
        // Ignore backend error if font folder is unavailable.
      }
      return;
    }

    try {
      const records = await idbListFonts();
      for (const rec of records) {
        const face = new FontFace(rec.family, rec.bytes);
        try {
          await face.load();
          document.fonts.add(face);
          this.registeredFaces.set(rec.id, face);
          this.loadedIds.add(rec.id);
        } catch {
          continue;
        }
        this.userFonts.set(rec.id, {
          id: rec.id,
          name: rec.name,
          family: rec.family,
          nativeSize: 12,
          scripts: "Custom",
          license: "User Imported",
          source: "user",
          builtin: false,
          fileName: rec.fileName,
          sizeBytes: rec.sizeBytes,
        });
      }
    } catch {
      // IndexedDB unavailable.
    }
  }

  private async loadSystemFonts(): Promise<void> {
    this.systemFontsLoaded = true;
    const families = new Set<string>();

    if (isTauriRuntime()) {
      try {
        const { invoke } = await import("@tauri-apps/api/core");
        const list = await invoke<string[]>("list_system_fonts");
        for (const fam of list) {
          const clean = fam.trim();
          if (clean) families.add(clean);
        }
      } catch {
        // Ignore system font enumeration failures.
      }
    } else if (typeof window !== "undefined" && "queryLocalFonts" in window) {
      try {
        const query = (window as unknown as { queryLocalFonts: () => Promise<Array<{ family: string }>> }).queryLocalFonts;
        const list = await query();
        for (const item of list) {
          const clean = item.family?.trim();
          if (clean) families.add(clean);
        }
      } catch {
        // Permission denied or unsupported.
      }
    }

    const sorted = Array.from(families).sort((a, b) =>
      a.toLowerCase().localeCompare(b.toLowerCase())
    );
    this.systemFonts = sorted.map((family) => ({
      id: `${SYSTEM_FONT_PREFIX}${family}`,
      name: family,
      family,
      nativeSize: 16,
      scripts: "OS System",
      license: "System",
      source: "system",
      builtin: false,
    }));
  }

  private persistMetaCache(): void {
    try {
      const list = this.getUserFonts().map((f) => ({
        id: f.id,
        name: f.name,
        fileName: f.fileName,
        sizeBytes: f.sizeBytes,
      }));
      localStorage.setItem(STORAGE_USER_FONT_META_KEY, JSON.stringify(list));
    } catch {
      // Ignore storage errors.
    }
  }
}

export const fontRegistry = new FontRegistry();
