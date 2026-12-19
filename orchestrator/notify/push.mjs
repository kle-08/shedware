// Notifications that reach the owner's devices when no OS page is open (docs/push.md).
//
// The web's only path for that is Web Push: the page subscribes with the browser's push service (Google,
// Mozilla, Apple…), the orchestrator POSTs an encrypted message to the endpoint that service handed out, and
// the service wakes the page's service worker. The message is encrypted end to end for the device
// (RFC 8291, aes128gcm) and the request is signed with this OS's own key pair (VAPID, RFC 8292), so the push
// service relays bytes it cannot read. No dependency: node:crypto covers all of it.
//
// The VAPID private key and the device subscriptions live next to the other keys (~/.config/pai-os) —
// outside the repo and masked from the build agent's cage. Neither is ever logged or returned.
import { settings } from "../config/settings.ts";
import { paths } from "../config/paths.ts";
import { createECDH, createCipheriv, createPrivateKey, generateKeyPairSync, hkdfSync, randomBytes, sign as ecSign } from "node:crypto";
import { readFileSync, writeFileSync, mkdirSync, existsSync, renameSync } from "node:fs";
import { join } from "node:path";
import { homedir } from "node:os";

const b64u = (buf) => Buffer.from(buf).toString("base64url");
const unb64u = (s) => Buffer.from(String(s || ""), "base64url");

// A subscription's endpoint comes from a device, and the orchestrator POSTs to it: only the push services
// browsers actually use are accepted, so this can never be pointed at an arbitrary host.
const PUSH_HOSTS = [
  /(^|\.)googleapis\.com$/,
  /(^|\.)push\.services\.mozilla\.com$/,
  /(^|\.)push\.apple\.com$/,
  /(^|\.)notify\.windows\.com$/,
];
export const endpointAllowed = (endpoint) => {
  try {
    const u = new URL(endpoint);
    return u.protocol === "https:" && PUSH_HOSTS.some((re) => re.test(u.hostname));
  } catch {
    return false;
  }
};

/**
 * Encrypt one message for one device (RFC 8291, content encoding aes128gcm).
 * @param {{p256dh:string, auth:string}} keys the subscription's keys (base64url)
 * @param {Buffer} plaintext
 * @param {{salt?:Buffer, privateKey?:Buffer}} [fixed] test hook: a fixed salt and sender key
 * @returns {Buffer} the request body
 */
export const encryptPush = (keys, plaintext, fixed = {}) => {
  const uaPublic = unb64u(keys.p256dh),
    authSecret = unb64u(keys.auth);
  if (uaPublic.length !== 65 || authSecret.length !== 16) throw new Error("bad subscription keys");
  const ecdh = createECDH("prime256v1");
  if (fixed.privateKey) ecdh.setPrivateKey(fixed.privateKey);
  else ecdh.generateKeys();
  const asPublic = ecdh.getPublicKey();
  const secret = ecdh.computeSecret(uaPublic);
  const ikm = Buffer.from(hkdfSync("sha256", secret, authSecret, Buffer.concat([Buffer.from("WebPush: info\0"), uaPublic, asPublic]), 32));
  const salt = fixed.salt || randomBytes(16);
  const cek = Buffer.from(hkdfSync("sha256", ikm, salt, Buffer.from("Content-Encoding: aes128gcm\0"), 16));
  const nonce = Buffer.from(hkdfSync("sha256", ikm, salt, Buffer.from("Content-Encoding: nonce\0"), 12));
  const cipher = createCipheriv("aes-128-gcm", cek, nonce);
  const body = Buffer.concat([cipher.update(Buffer.concat([plaintext, Buffer.from([2])])), cipher.final(), cipher.getAuthTag()]); // 0x02 = last record
  const rs = Buffer.alloc(4);
  rs.writeUInt32BE(4096);
  return Buffer.concat([salt, rs, Buffer.from([asPublic.length]), asPublic, body]);
};

/**
 * The Authorization header value that proves the message comes from this OS (RFC 8292).
 * @param {{publicKey:string, privateKeyPem:string}} vapid
 * @param {string} endpoint
 * @param {string} contact a mailto: or https: contact for the push service's operators
 * @param {number} [nowSec]
 * @returns {string}
 */
export const vapidHeader = (vapid, endpoint, contact, nowSec = Math.floor(Date.now() / 1000)) => {
  const head = b64u(JSON.stringify({ typ: "JWT", alg: "ES256" }));
  const claims = b64u(JSON.stringify({ aud: new URL(endpoint).origin, exp: nowSec + 12 * 3600, sub: contact }));
  const sig = ecSign("sha256", Buffer.from(`${head}.${claims}`), { key: createPrivateKey(vapid.privateKeyPem), dsaEncoding: "ieee-p1363" });
  return `vapid t=${head}.${claims}.${b64u(sig)}, k=${vapid.publicKey}`;
};

/**
 * @param {Object} [opts]
 * @param {string} [opts.dir] where the key pair and the subscriptions are kept
 * @param {typeof fetch} [opts.fetchImpl]
 * @param {string} [opts.contact]
 * @returns {{publicKey:()=>string, subscribe:Function, unsubscribe:Function, devices:Function, send:Function}}
 */
export const createPush = ({ dir = paths.keyDir(), fetchImpl = fetch, contact = settings.str("PAI_PUSH_CONTACT") } = {}) => {
  const KEY_FILE = join(dir, "push-vapid.json"),
    SUBS_FILE = join(dir, "push-devices.json");
  const writeSecret = (file, obj) => {
    mkdirSync(dir, { recursive: true, mode: 0o700 });
    const tmp = file + ".tmp";
    writeFileSync(tmp, JSON.stringify(obj), { mode: 0o600 });
    renameSync(tmp, file);
  };

  let vapid = null;
  const keys = () => {
    if (vapid) return vapid;
    if (existsSync(KEY_FILE)) {
      try {
        vapid = JSON.parse(readFileSync(KEY_FILE, "utf8"));
      } catch {
        vapid = null;
      }
    }
    if (!vapid || !vapid.publicKey || !vapid.privateKeyPem) {
      const { publicKey, privateKey } = generateKeyPairSync("ec", { namedCurve: "prime256v1" });
      const jwk = publicKey.export({ format: "jwk" });
      vapid = {
        publicKey: b64u(Buffer.concat([Buffer.from([4]), unb64u(jwk.x), unb64u(jwk.y)])),
        privateKeyPem: privateKey.export({ type: "pkcs8", format: "pem" }),
      };
      writeSecret(KEY_FILE, vapid);
    }
    return vapid;
  };

  const load = () => {
    try {
      const a = JSON.parse(readFileSync(SUBS_FILE, "utf8"));
      return Array.isArray(a) ? a : [];
    } catch {
      return [];
    }
  };
  const save = (list) => writeSecret(SUBS_FILE, list);

  /** Register (or refresh) a device. `sub` is the browser's PushSubscription JSON. */
  const subscribe = (sub, label = "") => {
    const endpoint = sub && sub.endpoint,
      k = (sub && sub.keys) || {};
    if (!endpointAllowed(endpoint)) return { ok: false, error: "unknown push service" };
    if (unb64u(k.p256dh).length !== 65 || unb64u(k.auth).length !== 16) return { ok: false, error: "bad subscription keys" };
    const list = load().filter((d) => d.endpoint !== endpoint);
    list.push({
      endpoint,
      keys: { p256dh: k.p256dh, auth: k.auth },
      label: String(label || "").slice(0, 80),
      added: new Date().toISOString(),
    });
    save(list.slice(-20)); // a handful of devices; the oldest go first
    return { ok: true, devices: list.length };
  };
  const unsubscribe = (endpoint) => {
    const list = load();
    const keep = list.filter((d) => d.endpoint !== endpoint);
    if (keep.length !== list.length) save(keep);
    return { ok: true, devices: keep.length };
  };
  /** What the settings screen may show: never the endpoint or the keys. */
  const devices = () =>
    load().map((d) => ({
      label: d.label,
      added: d.added,
      service: (() => {
        try {
          return new URL(d.endpoint).hostname;
        } catch {
          return "?";
        }
      })(),
    }));

  /**
   * Send one notification to every registered device. A device its push service no longer knows (404/410)
   * is forgotten.
   * @param {{title:string, body?:string, app?:string, tag?:string, os?:boolean}} note
   * @returns {Promise<{ok:boolean, sent:number, failed:number, devices:number}>}
   */
  const send = async (note) => {
    const list = load();
    if (!list.length) return { ok: false, sent: 0, failed: 0, devices: 0 };
    const payload = Buffer.from(
      JSON.stringify({
        title: String(note.title || "").slice(0, 120),
        body: String(note.body || "").slice(0, 600),
        app: note.app || null,
        tag: note.tag || null,
        os: !!note.os,
      }),
    );
    const gone = new Set();
    let sent = 0,
      failed = 0;
    await Promise.all(
      list.map(async (d) => {
        try {
          const r = await fetchImpl(d.endpoint, {
            method: "POST",
            headers: {
              "content-encoding": "aes128gcm",
              "content-type": "application/octet-stream",
              ttl: "86400",
              urgency: "normal",
              authorization: vapidHeader(keys(), d.endpoint, contact),
            },
            body: encryptPush(d.keys, payload),
            signal: AbortSignal.timeout(15000),
          });
          if (r.status === 404 || r.status === 410) {
            gone.add(d.endpoint);
            failed++;
          } else if (r.status >= 200 && r.status < 300) sent++;
          else failed++;
        } catch {
          failed++;
        }
      }),
    );
    if (gone.size) save(load().filter((d) => !gone.has(d.endpoint)));
    return { ok: sent > 0, sent, failed, devices: list.length };
  };

  return { publicKey: () => keys().publicKey, subscribe, unsubscribe, devices, send };
};
