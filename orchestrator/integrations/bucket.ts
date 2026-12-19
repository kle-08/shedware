// The external-bucket capability (docs/design/external-bucket.md): an app names one of the owner's registered buckets; the OS checks the capability and the key prefix and signs the request. Credentials stay in the vault.
// Moved out of server.mjs verbatim (AUDIT.md Phase 3).
import { rowCaps } from "../lib/app-caps.ts";
import type { CoreDeps } from "../types/os.ts";
import { get as bucketGet, list as bucketList, put as bucketPut } from "./bucket-client.mjs";
import { getBucketReg, prefixAllowed, resolveBucketCfg } from "./bucket-registry.mjs";
import { paths } from "../config/paths.ts";

// What this module is given. The core dependencies are typed (types/os.ts); the rest are still `any`.
type Deps = Pick<CoreDeps, "db" | "tx"> & {
  ctx: any;
};

/**
 * What an app gets back from a bucket list: `keys` as plain strings (the convention every app parses), and
 * `items` — the same keys with what the bucket says about each: last-modified time (an ISO 8601 string),
 * size in bytes, and ETag (changes when the content changes).
 */
export const listResult = (prefix: string, raw: any[]) => {
  const objs = (raw || [])
    .map((o: any) => (typeof o === "string" ? { key: o, lastModified: null } : o))
    .filter((o: any) => o && typeof o.key === "string" && o.key);
  return {
    ok: true,
    prefix,
    keys: objs.map((o: any) => o.key),
    items: objs.map((o: any) => ({ key: o.key, lastModified: o.lastModified || null, size: o.size ?? null, etag: o.etag || null })),
  };
};

export const createBucketAccess = ({ db, ctx, tx }: Deps) => {
  // ── external-bucket capability (docs/design/external-bucket.md): OS-mediated access to the owner's OWN
  //    registered cloud bucket. The app names keys; the OS SigV4-signs server-side with creds from the
  //    vault (never exposed). get/put cap at 256KB (large media → the bucket media node below). ────────
  const BUCKETS_REGISTRY = paths.registry("buckets.json");
  const BUCKET_BODY_MAX = 262144; // 256 KiB cap through WASM (mirrors the SDK cap)

  // Resolve the app's declared bucket → {reg, caps, cfg} or an {error}. Enforces: app has the cap,
  // the declared bucket is registered, and the vault has its creds.
  const bucketContext = (appId: any) => {
    const row = appId ? db.latestVersion(appId) : null;
    let caps: Record<string, any> = {};
    try {
      caps = rowCaps(row);
    } catch {
      /* not there or not valid JSON: keep the default */
    }
    if (!caps.bucket || !caps.bucket.name) return { error: tx("err.cap.bucket") };
    const reg = getBucketReg(BUCKETS_REGISTRY, caps.bucket.name);
    if (!reg) return { error: tx("err.bucket.unregistered", { name: caps.bucket.name }) };
    const resolved = resolveBucketCfg(reg);
    if (!resolved.ok) return { error: resolved.error };
    return { reg, caps: caps.bucket, cfg: resolved.cfg };
  };

  const handleBucketOp = async (op: any, body: any) => {
    const ctx = bucketContext(body.app_id);
    if (ctx.error) return { ok: false, error: ctx.error };
    const key = String(body.key || "");
    if (op === "list") {
      const prefix = String(body.prefix || "");
      if (!prefixAllowed(ctx.caps.read, prefix)) return { ok: false, error: tx("err.bucket.prefixRead") };
      const r = await bucketList({ cfg: ctx.cfg, prefix });
      if (!r.ok) return { ok: false, error: `bucket list ${r.status}` };
      // `keys` stays PLAIN STRINGS — the app-facing convention (storage/files list-keys all return strings, and
      // apps parse the "keys" array with `k.as_str()`; handing objects there was the empty-list bug). `items`
      // carries each key WITH its last-modified time (ISO 8601, as the bucket says it), for an app that sorts or
      // shows dates. It was dropped here until 2026-12-14, so a "newest first" sort had no date to sort by.
      return listResult(prefix, r.keys);
    }
    if (key.length > 1024) return { ok: false, error: tx("err.bucket.keyTooLong") };
    if (op === "get") {
      if (!prefixAllowed(ctx.caps.read, key)) return { ok: false, error: tx("err.bucket.keyRead") };
      const r = await bucketGet({ cfg: ctx.cfg, key });
      if (!r.ok) return { ok: false, error: `bucket get ${r.status}` };
      if (r.body && r.body.length > BUCKET_BODY_MAX) return { ok: false, error: tx("err.bucket.objectTooBig", { max: BUCKET_BODY_MAX }) };
      return { ok: true, key, body: r.body };
    }
    if (op === "put") {
      // Write is DENY-BY-DEFAULT: an app that declared no write list may not write at all (an omitted
      // list used to mean "whole bucket", which silently gave a read-only player full write access).
      if (!Array.isArray(ctx.caps.write) || !ctx.caps.write.length || !prefixAllowed(ctx.caps.write, key))
        return { ok: false, error: tx("err.bucket.keyWrite") };
      const content = String(body.content ?? "");
      if (content.length > BUCKET_BODY_MAX) return { ok: false, error: tx("err.bucket.contentTooBig", { max: BUCKET_BODY_MAX }) };
      const r = await bucketPut({ cfg: ctx.cfg, key, body: content, contentType: body.content_type || "application/octet-stream" });
      if (!r.ok) return { ok: false, error: `bucket put ${r.status}` };
      return { ok: true, key };
    }
    return { ok: false, error: tx("err.op.invalid") };
  };
  return { BUCKETS_REGISTRY, bucketContext, handleBucketOp };
};
