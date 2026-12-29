import { diagLog, estimateDocumentPixelBytes, type DocumentState } from "../../core";

const DB_NAME = "pryma-gallery-drafts";
const STORE_NAME = "drafts";
const DB_VERSION = 1;

export type DraftResult<T = void> =
  | { ok: true; value: T }
  | { ok: false; error: string };

function formatError(err: unknown, fallback: string): string {
  if (err instanceof DOMException) {
    if (err.name === "QuotaExceededError") {
      return "Storage quota exceeded. Free up space or save canvases to .pryma files.";
    }
    return err.message || err.name || fallback;
  }
  if (err instanceof Error) {
    return err.message || fallback;
  }
  return fallback;
}

function openDraftDb(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    if (typeof indexedDB === "undefined") {
      reject(new Error("IndexedDB is unavailable in this environment."));
      return;
    }

    let req: IDBOpenDBRequest;
    try {
      req = indexedDB.open(DB_NAME, DB_VERSION);
    } catch (err) {
      reject(err);
      return;
    }

    req.onupgradeneeded = () => {
      const db = req.result;
      if (!db.objectStoreNames.contains(STORE_NAME)) {
        db.createObjectStore(STORE_NAME);
      }
    };
    req.onsuccess = () => {
      const db = req.result;
      db.onversionchange = () => {
        db.close();
      };
      resolve(db);
    };
    req.onerror = () => {
      reject(req.error ?? new Error("Failed to open drafts database."));
    };
    req.onblocked = () => {
      reject(new Error("Drafts database is blocked by another open window."));
    };
  });
}

async function withDraftStore<T>(
  mode: IDBTransactionMode,
  fallbackError: string,
  operation: (store: IDBObjectStore) => IDBRequest<T>
): Promise<DraftResult<T>> {
  let db: IDBDatabase | null = null;
  try {
    db = await openDraftDb();
    const database = db;
    const value = await new Promise<T>((resolve, reject) => {
      const tx = database.transaction(STORE_NAME, mode);
      const req = operation(tx.objectStore(STORE_NAME));
      let requestResult: T;
      let hasResult = false;
      let settled = false;

      const fail = (err: unknown) => {
        if (settled) return;
        settled = true;
        reject(err);
      };

      req.onsuccess = () => {
        requestResult = req.result;
        hasResult = true;
      };
      req.onerror = () => {
        fail(req.error ?? new Error(fallbackError));
      };
      tx.oncomplete = () => {
        if (settled) return;
        settled = true;
        resolve(hasResult ? requestResult : (undefined as T));
      };
      tx.onerror = () => {
        fail(tx.error ?? req.error ?? new Error(fallbackError));
      };
      tx.onabort = () => {
        fail(tx.error ?? req.error ?? new Error(fallbackError));
      };
    });
    return { ok: true, value };
  } catch (err) {
    const message = formatError(err, fallbackError);
    console.error(`[Gallery DraftStore] ${fallbackError}:`, err);
    return { ok: false, error: message };
  } finally {
    db?.close();
  }
}

let draftSaveCount = 0;

export async function saveDraft(
  id: string,
  state: DocumentState
): Promise<DraftResult> {
  draftSaveCount += 1;
  const t0 = performance.now();
  const res = await withDraftStore<IDBValidKey>(
    "readwrite",
    "Failed to save unsaved canvas draft.",
    (store) => store.put(state, id)
  );
  const elapsedMs = Math.round(performance.now() - t0);
  if (!res.ok || elapsedMs >= 30 || draftSaveCount % 5 === 1) {
    const mb = (estimateDocumentPixelBytes(state.nodes) / (1024 * 1024)).toFixed(2);
    diagLog(
      res.ok ? "info" : "error",
      "draft",
      `save #${draftSaveCount} ok=${res.ok} ms=${elapsedMs} doc=${state.width}x${state.height} raster_mb=${mb}${res.ok ? "" : ` err=${res.error}`}`
    );
  }
  if (!res.ok) return res;
  return { ok: true, value: undefined };
}

export async function loadDraft(
  id: string
): Promise<DraftResult<DocumentState | null>> {
  const res = await withDraftStore<DocumentState | undefined>(
    "readonly",
    "Failed to load unsaved canvas draft.",
    (store) => store.get(id)
  );
  if (!res.ok) return res;
  return { ok: true, value: res.value ?? null };
}

export async function deleteDraft(id: string): Promise<DraftResult> {
  const res = await withDraftStore<undefined>(
    "readwrite",
    "Failed to delete unsaved canvas draft.",
    (store) => store.delete(id)
  );
  if (!res.ok) return res;
  return { ok: true, value: undefined };
}
