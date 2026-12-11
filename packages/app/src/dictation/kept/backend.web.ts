import type { KeptDictationBackend } from "./backend.types";

// IndexedDB, not localStorage: a 3-minute dictation is about 7.7 MB of base64, past localStorage's cap.
const DB_NAME = "paseo-kept-dictations";
const DB_VERSION = 1;
const STORE_NAME = "dictations";
const SAVED_AT_INDEX = "savedAt";

let dbPromise: Promise<IDBDatabase> | null = null;

function openDb(): Promise<IDBDatabase> {
  if (dbPromise) {
    return dbPromise;
  }
  const { promise, resolve, reject } = Promise.withResolvers<IDBDatabase>();
  const request = globalThis.indexedDB.open(DB_NAME, DB_VERSION);
  request.addEventListener("upgradeneeded", () => {
    const store = request.result.createObjectStore(STORE_NAME, { keyPath: "key" });
    store.createIndex(SAVED_AT_INDEX, SAVED_AT_INDEX);
  });
  request.addEventListener("success", () => resolve(request.result));
  request.addEventListener("error", () =>
    reject(request.error ?? new Error("Failed to open IndexedDB.")),
  );
  dbPromise = promise.catch((error: unknown) => {
    dbPromise = null;
    throw error;
  });
  return dbPromise;
}

/** Resolves once the transaction commits, so a write survives a page close right after. */
async function runTransaction<T>(
  mode: IDBTransactionMode,
  operation: (store: IDBObjectStore) => IDBRequest<T>,
): Promise<T> {
  const db = await openDb();
  const { promise, resolve, reject } = Promise.withResolvers<T>();
  const transaction = db.transaction(STORE_NAME, mode);
  const request = operation(transaction.objectStore(STORE_NAME));
  transaction.addEventListener("complete", () => resolve(request.result));
  // A failed request aborts its transaction, so this also reports request errors.
  transaction.addEventListener("abort", () =>
    reject(transaction.error ?? new Error("IndexedDB transaction aborted.")),
  );
  return promise;
}

export function createKeptDictationBackend(): KeptDictationBackend {
  return {
    async read(key) {
      const stored: unknown = await runTransaction("readonly", (store) => store.get(key));
      return stored ?? null;
    },
    async write(dictation) {
      await runTransaction("readwrite", (store) => store.put(dictation));
    },
    async remove(key) {
      await runTransaction("readwrite", (store) => store.delete(key));
    },
    async listKeysOldestFirst() {
      const keys = await runTransaction("readonly", (store) =>
        store.index(SAVED_AT_INDEX).getAllKeys(),
      );
      return keys.filter((key): key is string => typeof key === "string");
    },
  };
}
