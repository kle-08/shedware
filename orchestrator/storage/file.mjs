// Host side of the `files` capability: the orchestrator performs blob ops on R2
// on the app's behalf. The app NEVER touches R2 or a key. Isolation model:
//  - PRIVATE: an app's keys are rewritten to apps/<id>/<key>. The <id> comes from
//    the CALLER (db.latestVersion), never from the app — an app cannot name another
//    app's folder. Deleting the app nukes apps/<id>/ (nukeApp).
//  - SHARED: a key starting "shared/<type>/" reaches a namespace tied to an entity
//    TYPE; read/write is gated by the app's owner-granted files.shared.{read,write}.
//    Shared data belongs to the type and outlives any app.
// Content crosses as a string (text or base64 the app chose). Size-capped; errors
// are returned, never thrown into the host. Mirrors net.mjs (host-mediated).
import { loadR2, put, get, del, list } from "./r2.mjs";
import { parseListXml } from "../integrations/bucket-client.mjs";
import { makeT } from "../i18n/i18n.mjs";
import { MESSAGES } from "../i18n/messages/core.mjs";

const t = makeT(MESSAGES);

const CONTENT_MAX = 1_048_576; // 1 MiB per object
const KEY_MAX = 1024;

// A key may not contain control chars (< 0x20) or a backslash (0x5c = 92).
const hasBadChar = (s) => {
  for (let i = 0; i < s.length; i++) {
    const c = s.charCodeAt(i);
    if (c < 0x20 || c === 92) return true;
  }
  return false;
};

const badKey = (key) => {
  if (!key || typeof key !== "string") return "empty key";
  if (key.length > KEY_MAX) return `key too large: ${key.length} > ${KEY_MAX}`;
  if (key.startsWith("/")) return "key must not start with /";
  if (key.split("/").some((s) => s === "" || s === "." || s === "..")) return "bad key segment";
  if (hasBadChar(key)) return "bad key char";
  return null;
};

// Pull the <Key>…</Key> entries out of a ListObjectsV2 XML body (no regex, to keep
// this file free of escapes).
// Like badKey, but tolerates a single trailing "/" (prefixes name folders).
const badPrefix = (prefix) => badKey(prefix.endsWith("/") ? prefix.slice(0, -1) || "x" : prefix);

const keysFromXml = (xml) => {
  const s = String(xml);
  const out = [];
  let i = 0;
  for (;;) {
    const a = s.indexOf("<Key>", i);
    if (a === -1) break;
    const b = s.indexOf("</Key>", a);
    if (b === -1) break;
    out.push(s.slice(a + 5, b));
    i = b + 6;
  }
  return out;
};

// Map an app key to a bucket key + enforce the grant. Returns {r2key} or {error}.
const resolve = (appId, key, shared, write) => {
  const bad = badKey(key);
  if (bad) return { error: bad };
  if (key.startsWith("shared/")) {
    const parts = key.split("/");
    const type = parts[1];
    if (!type || parts.length < 3) return { error: t("file.sharedKeyShape") };
    const grant = (write ? shared.write : shared.read) || [];
    if (!grant.includes(type)) return { error: t(write ? "file.noSharedWrite" : "file.noSharedRead", { type }) };
    return { r2key: key };
  }
  return { r2key: `apps/${appId}/${key}` };
};

/** Perform one file op for an app. `shared` is the app's granted {read,write}. */
export const fileOp = async (op, { appId, key, content, prefix, shared = { read: [], write: [] } }) => {
  const cfg = loadR2();
  if (!cfg) return { ok: false, error: t("file.storeNotConfigured") };
  try {
    if (op === "put") {
      const c = typeof content === "string" ? content : String(content ?? "");
      if (c.length > CONTENT_MAX) return { ok: false, error: `content too large: ${c.length} > ${CONTENT_MAX}` };
      const r = resolve(appId, key, shared, true);
      if (r.error) return { ok: false, error: r.error };
      const res = await put(cfg, r.r2key, c);
      return res.ok ? { ok: true } : { ok: false, error: `r2 ${res.status}` };
    }
    if (op === "get") {
      const r = resolve(appId, key, shared, false);
      if (r.error) return { ok: false, error: r.error };
      const res = await get(cfg, r.r2key);
      if (res.status === 404) return { ok: true, content: null, found: false };
      return res.ok ? { ok: true, content: res.body, found: true } : { ok: false, error: `r2 ${res.status}` };
    }
    if (op === "delete") {
      const r = resolve(appId, key, shared, true);
      if (r.error) return { ok: false, error: r.error };
      const res = await del(cfg, r.r2key);
      return res.ok ? { ok: true } : { ok: false, error: `r2 ${res.status}` };
    }
    if (op === "list") {
      let base;
      if (prefix && prefix.startsWith("shared/")) {
        const type = prefix.split("/")[1];
        if (!type) return { ok: false, error: t("file.sharedPrefixShape") };
        if (!(shared.read || []).includes(type)) return { ok: false, error: t("file.noSharedRead", { type }) };
        base = prefix;
      } else {
        // A prefix may legitimately end in "/" (a trailing empty segment), so
        // validate it without the full key's segment rule.
        const bad = prefix && badPrefix(prefix);
        if (bad) return { ok: false, error: bad };
        base = `apps/${appId}/${prefix || ""}`;
      }
      const res = await list(cfg, base);
      if (!res.ok) return { ok: false, error: `r2 ${res.status}` };
      // Return private keys relative to the app's own folder; shared keys as-is.
      const strip = base.startsWith("apps/") ? `apps/${appId}/` : "";
      // `items` carries what R2 says about each file (last-modified, size, ETag); it was dropped until 2026-12-14.
      const rel = (k) => (strip && k.startsWith(strip) ? k.slice(strip.length) : k);
      const objs = parseListXml(res.body);
      return {
        ok: true,
        keys: objs.map((o) => rel(o.key)),
        items: objs.map((o) => ({ key: rel(o.key), lastModified: o.lastModified, size: o.size, etag: o.etag })),
      };
    }
    return { ok: false, error: "unknown file op" };
  } catch (e) {
    return { ok: false, error: String((e && e.message) || e) };
  }
};

// Remove an app's ENTIRE private folder — called when the app is deleted. Shared
// namespaces are untouched (they belong to the type, not the app).
export const nukeApp = async (appId) => {
  const cfg = loadR2();
  if (!cfg) return { ok: true, deleted: 0 };
  try {
    const res = await list(cfg, `apps/${appId}/`);
    if (!res.ok) return { ok: false, error: `r2 ${res.status}` };
    const keys = keysFromXml(res.body);
    for (const k of keys) await del(cfg, k);
    return { ok: true, deleted: keys.length };
  } catch (e) {
    return { ok: false, error: String((e && e.message) || e) };
  }
};
