// Persistent per-app key/value storage (IndexedDB). The sandboxed app iframe
// has an opaque origin and cannot use storage itself, so the shell owns
// persistence and hands each app a snapshot at launch.

const DB_NAME = "pai-os";
const DB_VERSION = 1;
const KV = "kv";
// The app's storage name and the key are joined by NUL, which app keys never contain, so prefix
// scans are unambiguous (a name is [a-z0-9@-]).
const SEP = String.fromCharCode(0);

/** @returns {Promise<IDBDatabase>} */
const open = () =>
  new Promise((resolve, reject) => {
    const req = indexedDB.open(DB_NAME, DB_VERSION);
    req.onupgradeneeded = () => {
      const db = req.result;
      if (!db.objectStoreNames.contains(KV)) {
        db.createObjectStore(KV); // key: `${name}${SEP}${key}` -> Uint8Array
      }
    };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });

const compositeKey = (name, key) => `${name}${SEP}${key}`;

/**
 * The name an app's keys are kept under: its install's, as on the orchestrator (lib/app-storage.ts there), so an app
 * made after another of the same id was deleted does not find, or send up, what that one left on this device.
 * @param {{id: string, install?: string}} manifest
 * @returns {string}
 */
export const storageName = ({ id, install }) => (install ? `${id}@${install}` : id);

/**
 * What a request about an app's own things says about it: the orchestrator refuses one from an install that is gone.
 * @param {{id: string, install?: string}} manifest
 */
export const appRef = ({ id, install }) => ({ app_id: id, install: install || "" });

/**
 * Snapshot of one app's stored keys.
 * @param {string} name storageName of the app
 * @returns {Promise<Record<string, Uint8Array>>}
 */
export const loadAppStorage = async (name) => {
  const db = await open();
  return new Promise((resolve, reject) => {
    const out = {};
    const prefix = `${name}${SEP}`;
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
 * Delete every key kept under one storage name: the app it was is gone for good (the orchestrator says so).
 * @param {string} name storageName of the app
 * @returns {Promise<void>}
 */
export const clearAppStorage = async (name) => {
  const db = await open();
  const prefix = `${name}${SEP}`;
  return new Promise((resolve, reject) => {
    const tx = db.transaction(KV, "readwrite");
    const req = tx.objectStore(KV).openCursor();
    req.onsuccess = () => {
      const cursor = req.result;
      if (!cursor) return;
      if (typeof cursor.key === "string" && cursor.key.startsWith(prefix)) cursor.delete();
      cursor.continue();
    };
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error);
  });
};

/**
 * Persist or delete one key.
 * @param {string} name storageName of the app
 * @param {string} key
 * @param {Uint8Array|null} value null deletes the key
 * @returns {Promise<void>}
 */
export const writeKv = async (name, key, value) => {
  const db = await open();
  return new Promise((resolve, reject) => {
    const tx = db.transaction(KV, "readwrite");
    const store = tx.objectStore(KV);
    if (value === null) {
      store.delete(compositeKey(name, key));
    } else {
      store.put(value, compositeKey(name, key));
    }
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error);
  });
};
