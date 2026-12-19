// The `bucket` capability for SERVICES: OS-mediated access to one owner-registered cloud bucket
// (docs/design/external-bucket.md), the service-side twin of the app bucket cap. The service names keys;
// the orchestrator checks the approved prefixes and SigV4-signs with creds from the vault. The
// service never holds a storage key, so "may only write under audio/audiobook/" is enforced here,
// not by AI-written code.
//
// Stricter than the app cap on purpose (a service runs unattended):
//  - read AND write need explicit prefixes; an empty list grants nothing;
//  - put does NOT overwrite an existing object unless the caller passes overwrite:true.
import { createServer } from "node:http";
import { get as bucketGet, put as bucketPut, list as bucketList, head as bucketHead } from "../integrations/bucket-client.mjs";

export const SVC_BUCKET_PUT_MAX = 64 << 20; // 64 MiB per object (one chapter of audio)
export const SVC_BUCKET_GET_MAX = 1 << 20; // 1 MiB text read (control JSON, indexes)

const safeKey = (k) =>
  typeof k === "string" && k.length > 0 && k.length <= 1024 && !k.includes("..") && !k.startsWith("/") && !/[\u0000-\u001f]/.test(k);
/** A key/prefix is covered when it equals or sits under one of the granted prefixes. Empty list = nothing. */
export const covered = (list, key) => Array.isArray(list) && list.some((p) => p && (key === p || String(key).startsWith(p)));

/**
 * Normalize a declared grant. Prefixes must be plain relative paths; anything else is dropped.
 * @param {{name?: string, read?: string[], write?: string[]}} g
 * @returns {{name: string, read: string[], write: string[]} | null}
 */
export const normalizeBucketGrant = (g) => {
  if (!g || typeof g.name !== "string" || !/^[A-Za-z0-9_-]{1,64}$/.test(g.name)) return null;
  const clean = (l) => (Array.isArray(l) ? l.map(String).filter((p) => safeKey(p)) : []);
  return { name: g.name, read: clean(g.read), write: clean(g.write) };
};

/**
 * Run one bucket op for a service.
 * @param {{cfg: object, grant: {read: string[], write: string[]}, op: string, body: object, fetchImpl?: function}} a
 * @returns {Promise<object>} {ok, ...} — never throws, never includes credentials
 */
export const serviceBucketOp = async ({ cfg, grant, op, body = {}, fetchImpl = fetch }) => {
  try {
    if (op === "list") {
      const prefix = String(body.prefix || "");
      if (!safeKey(prefix) || !covered(grant.read, prefix)) return { ok: false, error: "prefix outside the approved read prefixes" };
      const r = await bucketList({ cfg, prefix, fetchImpl });
      if (!r.ok) return { ok: false, error: `bucket list failed (${r.status})` };
      return { ok: true, prefix, keys: (r.keys || []).map((o) => o && o.key).filter(Boolean), truncated: (r.keys || []).length >= 1000 };
    }
    const key = String(body.key || "");
    if (!safeKey(key)) return { ok: false, error: "invalid key" };
    if (op === "head") {
      if (!covered(grant.read, key) && !covered(grant.write, key)) return { ok: false, error: "key outside the approved prefixes" };
      const r = await bucketHead({ cfg, key, fetchImpl });
      if (r.status === 404) return { ok: true, key, exists: false };
      if (!r.ok) return { ok: false, error: `bucket head failed (${r.status})` };
      return { ok: true, key, exists: true, size: r.size, content_type: r.contentType };
    }
    if (op === "get") {
      if (!covered(grant.read, key)) return { ok: false, error: "key outside the approved read prefixes" };
      const r = await bucketGet({ cfg, key, fetchImpl });
      if (r.status === 404) return { ok: true, key, exists: false };
      if (!r.ok) return { ok: false, error: `bucket get failed (${r.status})` };
      if ((r.body || "").length > SVC_BUCKET_GET_MAX)
        return { ok: false, error: `object too large to read as text (> ${SVC_BUCKET_GET_MAX} bytes)` };
      return { ok: true, key, exists: true, body: r.body };
    }
    if (op === "put") {
      if (!covered(grant.write, key)) return { ok: false, error: "key outside the approved write prefixes" };
      let bytes;
      if (typeof body.body_base64 === "string") {
        if (!/^[A-Za-z0-9+/]*={0,2}$/.test(body.body_base64)) return { ok: false, error: "body_base64 is not valid base64" };
        bytes = Buffer.from(body.body_base64, "base64");
      } else if (typeof body.body === "string") bytes = Buffer.from(body.body, "utf8");
      else return { ok: false, error: "put needs body (text) or body_base64 (bytes)" };
      if (!bytes.length) return { ok: false, error: "refusing to write an empty object" };
      if (bytes.length > SVC_BUCKET_PUT_MAX) return { ok: false, error: `object too large (> ${SVC_BUCKET_PUT_MAX} bytes)` };
      if (body.overwrite !== true) {
        const h = await bucketHead({ cfg, key, fetchImpl });
        if (h.ok) return { ok: false, exists: true, size: h.size, error: "object already exists (pass overwrite:true to replace it)" };
        if (h.status !== 404) return { ok: false, error: `bucket head failed (${h.status})` };
      }
      const r = await bucketPut({ cfg, key, body: bytes, contentType: String(body.content_type || "application/octet-stream"), fetchImpl });
      if (!r.ok) return { ok: false, error: `bucket put failed (${r.status})` };
      // Confirm what landed: a silent short write must not be reported as success.
      const v = await bucketHead({ cfg, key, fetchImpl });
      if (!v.ok || v.size !== bytes.length) return { ok: false, error: "upload could not be verified (size mismatch)" };
      return { ok: true, key, bytes: bytes.length };
    }
    return { ok: false, error: "unknown bucket op" };
  } catch (e) {
    return { ok: false, error: "bucket request failed: " + String((e && e.name) || "error") };
  }
};

/**
 * The HTTP handler behind a service's bucket unix socket (POST /bucket/list|head|get|put, JSON).
 * `getGrant` / `resolveCfg` are read per request, so a re-approved grant or a rotated key applies
 * without recreating the socket. The caller listens on the socket path.
 * @param {{getGrant: () => object, resolveCfg: (name: string) => {ok: boolean, cfg?: object, error?: string},
 *   onOp?: (op: string, body: object, result: object) => void, maxBody?: number, fetchImpl?: function}} o
 * @returns {import("node:http").Server}
 */
export const createBucketSocketServer = ({ getGrant, resolveCfg, onOp = () => {}, maxBody = 96 << 20, fetchImpl = fetch }) =>
  createServer((req, res) => {
    const reply = (code, obj) => {
      res.writeHead(code, { "content-type": "application/json" });
      res.end(JSON.stringify(obj));
    };
    const m = req.method === "POST" && req.url.match(/^\/bucket\/(list|head|get|put)(\?|$)/);
    if (!m) return reply(404, { ok: false, error: "not found" });
    const chunks = [];
    let size = 0,
      over = false;
    req.on("data", (c) => {
      size += c.length;
      if (size > maxBody) {
        over = true;
        chunks.length = 0;
      } else chunks.push(c);
    });
    req.on("end", async () => {
      if (over) return reply(413, { ok: false, error: "request too large" });
      let b = {};
      try {
        b = chunks.length ? JSON.parse(Buffer.concat(chunks).toString()) : {};
      } catch {
        return reply(400, { ok: false, error: "bad json" });
      }
      const grant = getGrant();
      const resolved = grant ? resolveCfg(grant.name) : { ok: false, error: "no bucket grant" };
      const r = resolved.ok
        ? await serviceBucketOp({ cfg: resolved.cfg, grant, op: m[1], body: b, fetchImpl })
        : { ok: false, error: resolved.error };
      onOp(m[1], b, r);
      reply(200, r);
    });
  });
