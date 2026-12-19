// Device identity: an Ed25519 key kept in IndexedDB (private key
// non-extractable). The device signs owner-approval decisions; the orchestrator
// verifies against the paired public key, then owner-signs the bundle (spec §7).

const DB = "pai-os-device";
const STORE = "keys";

const open = () =>
  new Promise((resolve, reject) => {
    const req = indexedDB.open(DB, 1);
    req.onupgradeneeded = () => req.result.createObjectStore(STORE);
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });

const idbGet = (db, key) =>
  new Promise((resolve, reject) => {
    const r = db.transaction(STORE, "readonly").objectStore(STORE).get(key);
    r.onsuccess = () => resolve(r.result);
    r.onerror = () => reject(r.error);
  });

const idbPut = (db, key, val) =>
  new Promise((resolve, reject) => {
    const tx = db.transaction(STORE, "readwrite");
    tx.objectStore(STORE).put(val, key);
    tx.oncomplete = () => resolve(undefined);
    tx.onerror = () => reject(tx.error);
  });

let pairPromise = null;

const keyPair = async () => {
  const db = await open();
  let kp = await idbGet(db, "kp");
  if (!kp) {
    kp = await crypto.subtle.generateKey({ name: "Ed25519" }, false, ["sign", "verify"]);
    await idbPut(db, "kp", kp);
  }
  return kp;
};

const toPem = (der) => {
  const b64 = btoa(String.fromCharCode(...new Uint8Array(der)));
  const lines = b64.match(/.{1,64}/g).join("\n");
  return `-----BEGIN PUBLIC KEY-----\n${lines}\n-----END PUBLIC KEY-----\n`;
};

export const devicePublicKeyPem = async () => {
  const { publicKey } = await keyPair();
  return toPem(await crypto.subtle.exportKey("spki", publicKey));
};

/**
 * Sign a message with this device's key. The result is "<time in ms>.<base64 signature>", made over
 * "<message>\n<time>": the orchestrator accepts it for a few minutes and only once, so a signature that leaks
 * cannot be used again.
 * @param {string} message
 * @returns {Promise<string>}
 */
export const deviceSign = async (message) => {
  const { privateKey } = await keyPair();
  const ts = Date.now();
  const sig = await crypto.subtle.sign({ name: "Ed25519" }, privateKey, new TextEncoder().encode(`${message}\n${ts}`));
  return `${ts}.${btoa(String.fromCharCode(...new Uint8Array(sig)))}`;
};

// How a pairing code is asked for: the kernel installs its own dialog here (setPairingPrompt). Kept as a hook so
// this module stays free of UI.
/** @type {(o?: {wrong?: boolean}) => Promise<string|null>} */
let askCode = async () => null;
export const setPairingPrompt = (fn) => {
  askCode = fn;
};

const postPair = async (orchUrl, body) => {
  try {
    const res = await fetch(`${orchUrl}/pair`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(body),
    });
    return await res.json();
  } catch {
    return { ok: false, offline: true };
  }
};

/**
 * Register this device's public key with the orchestrator (idempotent). The first device is accepted as it is;
 * a later one needs the one-time code shown in the orchestrator's terminal. At page load this is tried
 * silently (`prompt` false): a device that is not paired can still look around, and is asked for the code only
 * when it first does something that must be signed (rePairDevice).
 * @param {string} orchUrl
 * @param {{prompt?: boolean, fresh?: boolean}} [opts] fresh: do not reuse an earlier attempt's outcome
 * @returns {Promise<boolean>} whether this device is paired
 */
export const pairDevice = async (orchUrl, { prompt = false, fresh = false } = {}) => {
  if (fresh) pairPromise = null;
  if (!pairPromise) {
    pairPromise = (async () => {
      const device_pub = await devicePublicKeyPem();
      const nav = /** @type {any} */ (navigator); // userAgentData is not in every browser, nor in the type library
      const label = (nav.userAgentData?.platform || nav.platform || "device").slice(0, 40);
      let r = await postPair(orchUrl, { device_pub, label });
      // Up to three tries at the code; a cancel (null) leaves the device unpaired until the next attempt.
      for (let i = 0; prompt && i < 3 && r && r.needs_code && !r.locked; i++) {
        const code = await askCode({ wrong: i > 0 });
        if (!code) break;
        r = await postPair(orchUrl, { device_pub, label, code });
      }
      return !!(r && r.ok);
    })();
  }
  return pairPromise;
};

/** Force re-pairing: used to self-heal when the server's stored device key has
 * gone stale (e.g. it paired before this key existed), which shows up as a bad
 * device signature on approval. */
export const rePairDevice = (orchUrl) => {
  pairPromise = null;
  return pairDevice(orchUrl, { prompt: true });
};
