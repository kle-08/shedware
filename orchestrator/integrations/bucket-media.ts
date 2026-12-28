// Media from an external bucket: short-lived signed streaming URLs with Range support, and the owner-signed registration of a bucket.
// Moved out of server.mjs verbatim (AUDIT.md Phase 3).
import type { createAppMedia } from "../files/app-media.ts";
import type { createBucketAccess } from "./bucket.ts";
import type { CoreDeps } from "../types/os.ts";
import { isPaired, verifyDevice } from "../security/devices.ts";
import { createHmac } from "node:crypto";
import { sameToken } from "../lib/secret-compare.ts";
import { existsSync, readFileSync } from "node:fs";
import { getStream as bucketGetStream } from "./bucket-client.mjs";
import { normalizeReg, prefixAllowed, regHash, saveBucketReg } from "./bucket-registry.mjs";
import { paths } from "../config/paths.ts";
import { verifyWith } from "../security/keys.mjs";
import { badSignature } from "../lib/fail.ts";

// What this module is given. The core dependencies are typed (types/os.ts); the rest are still `any`.
type Deps = Pick<CoreDeps, "logActivity" | "tx"> & {
  ctx: any;
  mediaSecret: ReturnType<typeof createAppMedia>["mediaSecret"];
  safeKey: ReturnType<typeof createAppMedia>["safeKey"];
  BUCKETS_REGISTRY: ReturnType<typeof createBucketAccess>["BUCKETS_REGISTRY"];
  bucketContext: ReturnType<typeof createBucketAccess>["bucketContext"];
};

/** The paired device's public key: owner-only routes are signed by it. */
const DEVICE_PUB = paths.state("PAI_DEVICE_PUB", "device.pub");

export const createBucketMedia = ({ ctx, logActivity, mediaSecret, safeKey, BUCKETS_REGISTRY, bucketContext, tx }: Deps) => {
  // Mint a short-lived HMAC-signed streaming URL for a bucket media key (reuses mediaSecret; see below).
  // The app declared the bucket + (optionally) a read prefix; the token binds app+key so a <video> can
  // Range-stream WITHOUT re-signing per request and an app can't fabricate an arbitrary URL.
  const handleBucketMediaUrl = (body: any) => {
    const appId = String(body.app_id || "");
    const key = String(body.key || "");
    const ctx = bucketContext(appId);
    if (ctx.error) return { ok: false, error: ctx.error };
    if (!safeKey(key)) return { ok: false, error: tx("err.key.invalid") };
    if (!prefixAllowed(ctx.caps.read, key)) return { ok: false, error: tx("err.bucket.keyRead") };
    const exp = Math.floor(Date.now() / 1000) + 3600;
    const enc = key.split("/").map(encodeURIComponent).join("/");
    const bid = ctx.caps.name;
    return {
      ok: true,
      url: `/bucket/${encodeURIComponent(appId)}/${encodeURIComponent(bid)}/media?key=${enc}&exp=${exp}&sig=${bucketMediaSig(appId, bid, key, exp)}`,
    };
  };
  const bucketMediaSig = (appId: any, bid: any, key: any, exp: any) =>
    createHmac("sha256", mediaSecret).update(`bucket:${appId}:${bid}:${key}:${exp}`).digest("hex").slice(0, 32);

  // Range-aware streaming from the external bucket — forwards the client's Range to R2 and relays the
  // 206 WITHOUT buffering the whole track (pipes the upstream body). Token-gated + prefix-scoped.
  // Returns { status, headers, stream } (stream = a Web ReadableStream to pipe) or { status, bytes }.
  const handleBucketMedia = async (appId: any, bid: any, key: any, q: any, rangeHeader: any) => {
    const exp = q.get("exp"),
      sig = q.get("sig");
    if (!safeKey(key) || !exp || Number(exp) < Math.floor(Date.now() / 1000) || !sameToken(sig, bucketMediaSig(appId, bid, key, exp)))
      return { status: 403, bytes: Buffer.from("forbidden") };
    const ctx = bucketContext(appId);
    if (ctx.error || ctx.caps.name !== bid) return { status: 403, bytes: Buffer.from("forbidden") };
    if (!prefixAllowed(ctx.caps.read, key)) return { status: 403, bytes: Buffer.from("forbidden") };
    let res;
    try {
      res = await bucketGetStream({ cfg: ctx.cfg, key, range: rangeHeader ? String(rangeHeader) : null } as any);
    } catch (e) {
      return { status: 502, bytes: Buffer.from("upstream error") };
    }
    if (!res.ok && res.status !== 206) return { status: res.status || 502, bytes: Buffer.from("not found") };
    // Relay the Range/length headers verbatim so <video> can seek; pipe the body (no buffering).
    const headers: any = {
      "content-type": res.headers.get("content-type") || "application/octet-stream",
      "accept-ranges": "bytes",
      "cache-control": "private, max-age=3600",
    };
    const cr = res.headers.get("content-range");
    if (cr) headers["content-range"] = cr;
    const cl = res.headers.get("content-length");
    if (cl) headers["content-length"] = cl;
    return { status: res.status, headers, stream: res.body };
  };

  // Owner-signed bucket registration (SENSITIVE — reuses the device-sign gate, like delete/upload).
  // The owner device-signs `register-bucket:<regHash>` over the normalized record. Stores ONLY the
  // record (accountId/bucket/endpoint + secretRefs = vault key names); the creds themselves must be
  // placed in the vault separately and are NEVER sent here.
  const handleBucketRegister = async (body: any) => {
    if (!isPaired()) return { ok: false, error: "no paired device" };
    const norm: any = normalizeReg(body.record || body);
    if (!norm.ok) return { ok: false, error: norm.error };
    if (!verifyDevice(`register-bucket:${regHash(norm.rec)}`, body.signature)) return badSignature();
    saveBucketReg(BUCKETS_REGISTRY, norm.rec);
    logActivity("bucket", tx("bucket.registered", { id: norm.rec.id, bucket: norm.rec.bucket }));
    return { ok: true, id: norm.rec.id };
  };
  return { handleBucketMediaUrl, handleBucketMedia, handleBucketRegister };
};
