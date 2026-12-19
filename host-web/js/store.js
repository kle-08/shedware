// Persistent per-app key/value storage (IndexedDB). The sandboxed app iframe
// has an opaque origin and cannot use storage itself, so the shell owns
// persistence and hands each app a snapshot at launch.

const DB_NAME = "pai-os";
const DB_VERSION = 1;
const KV = "kv";
// appId and key are joined by NUL, which app keys never contain, so prefix
// scans are unambiguous (app ids are [a-z0-9-]).
const SEP = String.fromCharCode(0);

/** @returns {Promise<IDBDatabase>} */
const open = () =>
  new Promise((resolve, reject) => {
    const req = indexedDB.open(DB_NAME, DB_VERSION);
    req.onupgradeneeded = () => {
      const db = req.result;
      if (!db.objectStoreNames.contains(KV)) {
        db.createObjectStore(KV); // key: `${appId}${SEP}${key}` -> Uint8Array
      }
    };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });

const compositeKey = (appId, key) => `${appId}${SEP}${key}`;

/**
 * Snapshot of one app's stored keys.
 * @param {string} appId
 * @returns {Promise<Record<string, Uint8Array>>}
 */
export const loadAppStorage = async (appId) => {
  const db = await open();
  return new Promise((resolve, reject) => {
    const out = {};
    const prefix = `${appId}${SEP}`;
    const tx = db.transaction(KV, "readonly");
    const store = tx.objectStore(KV);
    const req = store.openCursor();
    req.onsuccess = () => {
      const cursor = req.result;
      if (!cursor) {
        resolve(out);
        return;
      }
      if (typeof cursor.key === "string" && cursor.key.startsWith(prefix)) {
        out[cursor.key.slice(prefix.length)] = cursor.value;
      }
      cursor.continue();
    };
    req.onerror = () => reject(req.error);
  });
};

/**
 * Persist or delete one key.
 * @param {string} appId
 * @param {string} key
 * @param {Uint8Array|null} value null deletes the key
 * @returns {Promise<void>}
 */
export const writeKv = async (appId, key, value) => {
  const db = await open();
  return new Promise((resolve, reject) => {
    const tx = db.transaction(KV, "readwrite");
    const store = tx.objectStore(KV);
    if (value === null) {
      store.delete(compositeKey(appId, key));
    } else {
      store.put(value, compositeKey(appId, key));
    }
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error);
  });
};
