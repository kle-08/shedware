// Uploads from the owner's device: one-shot files, files into an app's private namespace, and chunked multipart uploads for large media. Every route here is device-signed.
// Moved out of server.mjs verbatim (AUDIT.md Phase 3).
// The body is the original JavaScript with annotations only; request bodies are still `any` (types pending).
import { rowCaps } from "../lib/app-caps.ts";
import { storageFor } from "../lib/app-storage.ts";
import type { CoreDeps } from "../types/os.ts";
import { isPaired, verifyDevice } from "../security/devices.ts";
import { log } from "../lib/log.ts";
import { createHash } from "node:crypto";
import { existsSync, readFileSync } from "node:fs";
import { paths } from "../config/paths.ts";
import { describeFile } from "../llm/docread.mjs";
import { ALL_GRANTS } from "../storage/entities.mjs";
import { verifyWith } from "../security/keys.mjs";
import {
  abortMultipart as r2abortMultipart,
  completeMultipart as r2completeMultipart,
  createMultipart as r2createMultipart,
  loadR2,
  put as r2put,
  uploadPart as r2uploadPart,
} from "../storage/r2.mjs";

// What this module is given. The core dependencies are typed (types/os.ts); the rest are still `any`.
type Deps = Pick<CoreDeps, "db" | "entities" | "broadcast" | "logActivity" | "tx">;

/** The paired device's public key: every upload is signed by it. */
const DEVICE_PUB = paths.state("PAI_DEVICE_PUB", "device.pub");

export const createUploads = ({ db, entities, broadcast, logActivity, tx }: Deps) => {
  // Owner file upload: the TRUSTED shell (not a sandboxed app) ships raw bytes.
  // Device-signed over the content hash; stored to R2 under uploads/<entityId> and
  // recorded as a `file` entity. Larger cap than the app `files` path (owner trust).
  const UPLOAD_MAX = 25 * 1024 * 1024;
  const handleUpload = async (bytes: any, q: any) => {
    if (!isPaired()) return { ok: false, error: "no paired device" };
    const hash = createHash("sha256").update(bytes).digest("hex");
    if (!verifyDevice(`upload:${hash}`, q.get("sig"))) return { ok: false, error: "bad device signature" };
    return storeOwnerFile(bytes, q.get("name") || "file", q.get("mime") || "application/octet-stream");
  };

  /**
   * Keep bytes as one of the owner's files (the shared 📁): stored in R2 under uploads/<entityId>, recorded as a
   * `file` entity, then summarised in the background so it is found by meaning. The owner's own uploads come
   * here after their signature; so do the files the assistant's browser agent saves (browser/workspace.ts).
   */
  const storeOwnerFile = async (bytes: Buffer, rawName: string, rawMime: string, logKey = "upload.received") => {
    if (bytes.length > UPLOAD_MAX) return { ok: false, error: tx("err.file.tooBig", { max: UPLOAD_MAX }) };
    const cfg = loadR2();
    if (!cfg) return { ok: false, error: tx("err.r2") };
    const name = String(rawName || "file").slice(0, 200);
    const mime = String(rawMime || "application/octet-stream").slice(0, 100);
    const id = "ent_" + entities.ulid();
    const r2key = `uploads/${id}`;
    const res = await r2put(cfg, r2key, bytes);
    if (!res.ok) return { ok: false, error: `r2 ${res.status}` };
    const cr = entities.commit({
      actor: "owner",
      grants: ALL_GRANTS,
      ops: [{ kind: "create", type: "file", id, data: { name, mime, size: bytes.length, r2key } }],
    });
    if (!cr.ok) return { ok: false, error: cr.error };
    logActivity("upload", tx(logKey, { name, kb: Math.round(bytes.length / 1024) }));
    broadcast({ type: "data-change", kinds: ["file"] }); // file-only → client refreshes the files view, NOT a full home re-render
    // Background: look at the file and store a content summary + tags on the entity, so
    // it's findable by MEANING even with a meaningless name. Doesn't block the upload.
    describeFile({ r2key, name, mime })
      .then((d) => {
        if (!d.summary) return;
        entities.commit({ actor: "owner", grants: ALL_GRANTS, ops: [{ kind: "patch", id, patch: { summary: d.summary, tags: d.tags } }] });
        logActivity("file", tx("upload.described", { name, summary: d.summary.slice(0, 60) }));
        broadcast({ type: "data-change", kinds: ["file"] });
      })
      .catch(() => {});
    return { ok: true, file_id: id, name, mime, size: bytes.length };
  };

  // Device file → an app's PRIVATE namespace (apps/<folder>/, lib/app-storage.ts). NOT a shared `file` entity → master/other
  // apps don't see it. The trusted shell picked the file + device-signed it; we verify + store base64
  // (so files::get returns it as a string the app can use, e.g. a small image as a data: URI).
  const UPLOAD_APP_MAX = 8 * 1024 * 1024;
  const handleUploadToApp = async (bytes: any, q: any) => {
    if (!isPaired()) return { ok: false, error: "no paired device" };
    const appId = q.get("app_id") || "";
    const row = appId ? db.latestVersion(appId) : null;
    const caps = rowCaps(row);
    const folder = storageFor(db, { app_id: appId, install: q.get("install") ?? undefined });
    if (!caps.files || !folder) return { ok: false, error: tx("err.cap.files") };
    const hash = createHash("sha256").update(bytes).digest("hex");
    if (!verifyDevice(`upload-app:${appId}:${hash}`, q.get("sig"))) return { ok: false, error: "bad device signature" };
    if (bytes.length > UPLOAD_APP_MAX) return { ok: false, error: tx("err.file.tooBig", { max: UPLOAD_APP_MAX }) };
    const cfg = loadR2();
    if (!cfg) return { ok: false, error: tx("err.r2") };
    const name = (q.get("name") || "file").slice(0, 200);
    const mime = (q.get("mime") || "application/octet-stream").slice(0, 100);
    const key = `up/${entities.ulid()}`; // relative key; render it with a media node (media-key)
    const res = await r2put(cfg, `apps/${folder}/${key}`, bytes, mime); // RAW bytes + mime so the media endpoint Range-serves the right content-type
    if (!res.ok) return { ok: false, error: `r2 ${res.status}` };
    db.fileBump(appId, new Date().toISOString().slice(0, 10));
    logActivity("upload", tx("upload.app.received", { app: db.appName(appId) || appId, name, kb: Math.round(bytes.length / 1024) }));
    return { ok: true, key, name, mime, size: bytes.length };
  };

  // Large media → CHUNKED multipart upload into apps/<id>/. Same device-sign trust as single-shot,
  // but PER PART: a flaky mobile link retries one ~8MB part instead of restarting the whole video,
  // and neither the browser nor the VM ever buffers the whole file. R2 state (uploadId→key/mime) lives
  // in `pendingUploads` so the browser can't tamper with the target key. (docs/design/media.md)
  const UPLOAD_APP_TOTAL_MAX = 300 * 1024 * 1024; // 300MB ceiling for a single app media object
  const PART_MAX = 12 * 1024 * 1024; // server-side per-part guard (client sends ~8MB)
  const pendingUploads = new Map(); // uploadId -> { appId, folder, key, mime, name, size, etags:Map, ts }
  const prunePendingUploads = () => {
    const cutoff = Date.now() - 60 * 60 * 1000;
    for (const [id, s] of pendingUploads) {
      if (s.ts < cutoff) {
        pendingUploads.delete(id);
        const cfg = loadR2();
        if (cfg) r2abortMultipart(cfg, `apps/${s.folder}/${s.key}`, id).catch(() => {});
      }
    }
  };
  const appCapsFiles = (appId: any) => {
    try {
      const r = appId ? db.latestVersion(appId) : null;
      return r ? !!JSON.parse(r.caps).files : false;
    } catch {
      return false;
    }
  };
  const handleUploadInit = async (b: any) => {
    prunePendingUploads();
    if (!isPaired()) return { ok: false, error: "no paired device" };
    const appId = String(b.app_id || "");
    const folder = storageFor(db, { app_id: appId, install: b.install });
    if (!appCapsFiles(appId) || !folder) return { ok: false, error: tx("err.cap.files") };
    const name = String(b.name || "file").slice(0, 200);
    const mime = String(b.mime || "application/octet-stream").slice(0, 100);
    const size = Number(b.size) || 0;
    if (size <= 0 || size > UPLOAD_APP_TOTAL_MAX)
      return { ok: false, error: tx("err.file.tooBigMb", { mb: Math.round(UPLOAD_APP_TOTAL_MAX / 1048576) }) };
    if (!verifyDevice(`upload-init:${appId}:${name}:${mime}:${size}`, b.sig)) return { ok: false, error: "bad device signature" };
    const cfg = loadR2();
    if (!cfg) return { ok: false, error: tx("err.r2") };
    const key = `up/${entities.ulid()}`;
    const mp = await r2createMultipart(cfg, `apps/${folder}/${key}`, mime as any);
    if (!mp.ok || !mp.uploadId) return { ok: false, error: `r2 init ${mp.status || ""}` };
    pendingUploads.set(mp.uploadId, { appId, folder, key, mime, name, size, etags: new Map(), ts: Date.now() });
    return { ok: true, upload_id: mp.uploadId, part_size: PART_MAX };
  };
  /** The upload's session, while the install it was started for is the one there is (an app can be deleted under it). */
  const sessionOf = (uploadId: string) => {
    const sess = pendingUploads.get(uploadId);
    return sess && storageFor(db, { app_id: sess.appId }) === sess.folder ? sess : null;
  };
  const handleUploadPart = async (bytes: any, q: any) => {
    if (!isPaired()) return { ok: false, error: "no paired device" };
    const uploadId = q.get("upload_id") || "";
    const n = Number(q.get("part")) || 0;
    const sess = sessionOf(uploadId);
    if (!sess) return { ok: false, error: tx("err.upload.noSession") };
    if (n < 1) return { ok: false, error: tx("err.upload.badPart") };
    if (bytes.length > PART_MAX + 1024) return { ok: false, error: tx("err.upload.partTooBig") };
    const hash = createHash("sha256").update(bytes).digest("hex");
    if (!verifyDevice(`upload-part:${sess.appId}:${uploadId}:${n}:${hash}`, q.get("sig")))
      return { ok: false, error: "bad device signature" };
    const cfg = loadR2();
    if (!cfg) return { ok: false, error: tx("err.r2") };
    const r = await r2uploadPart(cfg, `apps/${sess.folder}/${sess.key}`, uploadId, n, bytes);
    if (!r.ok || !r.etag) return { ok: false, error: `r2 part ${r.status || ""}` };
    sess.etags.set(n, r.etag);
    sess.ts = Date.now();
    return { ok: true };
  };
  const handleUploadComplete = async (b: any) => {
    if (!isPaired()) return { ok: false, error: "no paired device" };
    const uploadId = String(b.upload_id || "");
    const sess = sessionOf(uploadId);
    if (!sess) return { ok: false, error: tx("err.upload.noSession") };
    if (!verifyDevice(`upload-done:${sess.appId}:${uploadId}:${sess.size}`, b.sig)) return { ok: false, error: "bad device signature" };
    const total = Number(b.total_parts) || 0;
    if (total < 1 || sess.etags.size !== total) return { ok: false, error: tx("err.upload.partsMissing") };
    const parts = [];
    for (let i = 1; i <= total; i++) {
      const e = sess.etags.get(i);
      if (!e) return { ok: false, error: tx("err.upload.partMissing", { n: i }) };
      parts.push({ PartNumber: i, ETag: e });
    }
    const cfg = loadR2();
    if (!cfg) return { ok: false, error: tx("err.r2") };
    const r = await r2completeMultipart(cfg, `apps/${sess.folder}/${sess.key}`, uploadId, parts);
    if (!r.ok) return { ok: false, error: `r2 complete ${r.status || ""}` };
    pendingUploads.delete(uploadId);
    db.fileBump(sess.appId, new Date().toISOString().slice(0, 10));
    logActivity(
      "upload",
      tx("upload.app.media", { app: db.appName(sess.appId) || sess.appId, name: sess.name, mb: Math.round(sess.size / 1048576) }),
    );
    return { ok: true, key: sess.key, name: sess.name, mime: sess.mime, size: sess.size };
  };
  const handleUploadAbort = async (b: any) => {
    const uploadId = String(b.upload_id || "");
    const sess = pendingUploads.get(uploadId);
    if (!sess) return { ok: true };
    pendingUploads.delete(uploadId);
    const cfg = loadR2();
    if (cfg) {
      try {
        await r2abortMultipart(cfg, `apps/${sess.folder}/${sess.key}`, uploadId);
      } catch (e) {
        log.warn("files/uploads", "r2abortMultipart failed", e);
      }
    }
    return { ok: true };
  };
  return { handleUpload, storeOwnerFile, handleUploadToApp, handleUploadInit, handleUploadPart, handleUploadComplete, handleUploadAbort };
};
