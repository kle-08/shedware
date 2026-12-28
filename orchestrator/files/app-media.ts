// The media capability (docs/design/media.md): the host streams large images and video from an app's private namespace through short-lived signed URLs.
// Moved out of server.mjs verbatim (AUDIT.md Phase 3).
// The body is the original JavaScript with annotations only; request bodies are still `any` (types pending).
import { rowCaps } from "../lib/app-caps.ts";
import { storageFor } from "../lib/app-storage.ts";
import type { CoreDeps } from "../types/os.ts";
import { log } from "../lib/log.ts";
import { createHmac, randomBytes } from "node:crypto";
import { chmodSync, readFileSync, writeFileSync } from "node:fs";
import { sameToken } from "../lib/secret-compare.ts";
import { paths } from "../config/paths.ts";
import { getStream as r2getStream, loadR2 } from "../storage/r2.mjs";

// What this module is given. The core dependencies are typed (types/os.ts); the rest are still `any`.
type Deps = Pick<CoreDeps, "db" | "tx">;

export const createAppMedia = ({ db, tx }: Deps) => {
  // ── media capability (docs/design/media.md): host-render large img/video from the app's private namespace ──
  // Mint a short-lived HMAC token scoped to app+key so an <img>/<video> can read a private media object
  // WITHOUT a device-signature per request, and so an app can't fabricate an arbitrary media URL.
  const MEDIA_SECRET_FILE = paths.registry("media.secret");
  const mediaSecret = (() => {
    try {
      const kept = readFileSync(MEDIA_SECRET_FILE, "utf8").trim();
      chmodSync(MEDIA_SECRET_FILE, 0o600); // a file written before this had the default mode
      if (kept) return kept;
    } catch {
      /* missing or unreadable: make a new one */
    }
    const s = randomBytes(32).toString("hex");
    try {
      writeFileSync(MEDIA_SECRET_FILE, s, { mode: 0o600 });
    } catch (e) {
      log.warn("files/app-media", "writeFileSync failed", e);
    }
    return s;
  })();
  // Object keys legitimately contain spaces, Unicode (Vietnamese), apostrophes, parens, fullwidth chars
  // (e.g. "audio/music/01 Chiều Hôm Ấy.mp3") — an ASCII-only allowlist wrongly rejected them → 403 → the
  // track hung at 0:00. Allow any printable char; still block path traversal (`..`), absolute paths, and
  // control chars (header-injection / newline). Access is further scoped by the app's declared prefixes.
  const safeKey = (k: any) =>
    typeof k === "string" && k.length > 0 && k.length <= 1024 && !k.includes("..") && !k.startsWith("/") && !/[\x00-\x1f\x7f]/.test(k);
  // Signed for the install (lib/app-storage.ts): an address made for a deleted app opens nothing of the next one
  // of its id.
  const mediaSig = (folder: string, key: any, exp: any) =>
    createHmac("sha256", mediaSecret).update(`${folder}:${key}:${exp}`).digest("hex").slice(0, 32);
  // Shell mints a media URL for a key the app declared (owner-trust network boundary, like /file/get).
  const handleAppMediaUrl = (body: any) => {
    const appId = String(body.app_id || "");
    const key = String(body.key || "");
    let caps: Record<string, any> = {};
    try {
      const r = appId ? db.latestVersion(appId) : null;
      caps = rowCaps(r);
    } catch {
      /* not there or not valid JSON: keep the default */
    }
    const folder = storageFor(db, body);
    if (!caps.files || !folder) return { ok: false, error: tx("err.cap.files") };
    if (!safeKey(key)) return { ok: false, error: tx("err.key.invalid") };
    const exp = Math.floor(Date.now() / 1000) + 3600;
    const enc = key.split("/").map(encodeURIComponent).join("/");
    return { ok: true, url: `/app-media/${encodeURIComponent(appId)}/${enc}?exp=${exp}&sig=${mediaSig(folder, key, exp)}` };
  };
  // Range-aware media serving from the install's folder, token-gated + scoped. Never serves another app's files.
  // STREAMS R2's response straight through (browser Range → R2 → client) so a large video plays
  // immediately and scrubs, without the VM ever buffering the whole file. Returns a `stream` (web
  // ReadableStream) the route pipes, or `bytes` for the small error replies.
  const handleAppMedia = async (appId: any, key: any, q: any, rangeHeader: any) => {
    const exp = q.get("exp"),
      sig = q.get("sig");
    const folder = storageFor(db, { app_id: appId }); // null once the app is deleted
    if (!folder || !safeKey(key) || !exp || Number(exp) < Math.floor(Date.now() / 1000) || !sameToken(sig, mediaSig(folder, key, exp)))
      return { status: 403, bytes: Buffer.from("forbidden") };
    const cfg = loadR2();
    if (!cfg) return { status: 503, bytes: Buffer.from("no r2") };
    const r2key = `apps/${folder}/${key}`;
    const s = await r2getStream(cfg, r2key, rangeHeader || null);
    if (s.status !== 200 && s.status !== 206) return { status: s.status === 404 ? 404 : 502, bytes: Buffer.from("not found") };
    const headers: Record<string, string> = {
      "content-type": s.contentType || "application/octet-stream",
      "accept-ranges": "bytes",
      "cache-control": "private, max-age=3600",
    };
    if (s.size) headers["content-length"] = String(s.size);
    if (s.contentRange) headers["content-range"] = s.contentRange; // R2 echoes the satisfied range
    return { status: s.status, headers, stream: s.body };
  };
  return { mediaSecret, safeKey, handleAppMediaUrl, handleAppMedia };
};
