import { diagLog, estimateDocumentPixelBytes } from "./diagnostics";
import type { DocumentState } from "./types";

const DB_NAME = "pryma-recovery";
const STORE_NAME = "recoveries";
const DB_VERSION = 1;

export interface RecoveryEntry {
  filePath: string;
  docId: string;
  name: string;
  state: DocumentState;
  savedAt: number;
}

export type RecoveryResult<T = void> =
  | { ok: true; value: T }
  | { ok: false; error: string };

function formatError(err: unknown, fallback: string): string {
  if (err instanceof DOMException) {
    if (err.name === "QuotaExceededError") {
      return "Storage quota exceeded. Free up space or save projects to .pryma files.";
    }
    return err.message || err.name || fallback;
  }
  if (err instanceof Error) {
    return err.message || fallback;
  }
  return fallback;
}

function openRecoveryDb(): Promise<IDBDatabase> {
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
        db.createObjectStore(STORE_NAME, { keyPath: "filePath" });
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
      reject(req.error ?? new Error("Failed to open recovery database."));
    };
    req.onblocked = () => {
      reject(new Error("Recovery database is blocked by another open window."));
    };
  });
}

async function withRecoveryStore<T>(
  mode: IDBTransactionMode,
  fallbackError: string,
  operation: (store: IDBObjectStore) => IDBRequest<T>
): Promise<RecoveryResult<T>> {
  let db: IDBDatabase | null = null;
  try {
    db = await openRecoveryDb();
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
    console.error(`[RecoveryStore] ${fallbackError}:`, err);
    return { ok: false, error: message };
  } finally {
    db?.close();
  }
}

let recoverySaveCount = 0;

export async function saveRecovery(
  filePath: string,
  state: DocumentState
): Promise<RecoveryResult> {
  recoverySaveCount += 1;
  const t0 = performance.now();
  const entry: RecoveryEntry = {
    filePath,
    docId: state.id,
    name: state.name,
    state,
    savedAt: Date.now(),
  };
  const res = await withRecoveryStore<IDBValidKey>(
    "readwrite",
    "Failed to save recovery snapshot.",
    (store) => store.put(entry)
  );
  const elapsedMs = Math.round(performance.now() - t0);
  if (!res.ok || elapsedMs >= 30 || recoverySaveCount % 5 === 1) {
    const mb = (estimateDocumentPixelBytes(state.nodes) / (1024 * 1024)).toFixed(2);
    diagLog(
      res.ok ? "info" : "error",
      "recovery",
      `save #${recoverySaveCount} ok=${res.ok} ms=${elapsedMs} doc=${state.width}x${state.height} raster_mb=${mb}${res.ok ? "" : ` err=${res.error}`}`
    );
  }
  if (!res.ok) return res;
  return { ok: true, value: undefined };
}

export async function loadRecovery(
  filePath: string
): Promise<RecoveryResult<RecoveryEntry | null>> {
  const res = await withRecoveryStore<RecoveryEntry | undefined>(
    "readonly",
    "Failed to load recovery snapshot.",
    (store) => store.get(filePath)
  );
  if (!res.ok) return res;
  return { ok: true, value: res.value ?? null };
}

export async function deleteRecovery(filePath: string): Promise<RecoveryResult> {
  const res = await withRecoveryStore<undefined>(
    "readwrite",
    "Failed to delete recovery snapshot.",
    (store) => store.delete(filePath)
  );
  if (!res.ok) return res;
  return { ok: true, value: undefined };
}

export async function listRecoveries(): Promise<RecoveryResult<RecoveryEntry[]>> {
  const res = await withRecoveryStore<RecoveryEntry[]>(
    "readonly",
    "Failed to list recovery snapshots.",
    (store) => store.getAll()
  );
  if (!res.ok) return res;
  return { ok: true, value: Array.isArray(res.value) ? res.value : [] };
}
