// Small previews of the owner's images, for the shared folder's grid. The grid used to download every
// original (a phone photo is several MB) only to shrink it in the browser. A preview is made by the owner's
// device — at upload, or the first time an older image is shown — and kept next to the original under
// thumbs/<the original's key>, so an edited file (new key) simply has none until it is shown again.
import { createHash } from "node:crypto";
import { isPaired, verifyDevice } from "../security/devices.ts";
import { ALL_GRANTS } from "../storage/entities.mjs";
import { del as r2del, getBytes as r2getBytes, loadR2, put as r2put } from "../storage/r2.mjs";
import { badSignature } from "../lib/fail.ts";

/** A preview is about 320 px wide: anything near this size is not a preview. */
export const THUMB_MAX = 200 * 1024;

export const thumbKey = (r2key: string) => `thumbs/${r2key}`;

/** The media type of preview bytes (JPEG, PNG or WebP by their first bytes), or "" when they are none of these. */
export const thumbType = (b: Buffer): string => {
  if (b.length > 3 && b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff) return "image/jpeg";
  if (b.length > 8 && b.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]))) return "image/png";
  if (b.length > 12 && b.subarray(0, 4).toString("latin1") === "RIFF" && b.subarray(8, 12).toString("latin1") === "WEBP")
    return "image/webp";
  return "";
};

/** The stored image file with this id, or null (not there, not a file, not an image, or without bytes). */
const imageFile = (entities: any, id: string) => {
  const ent = entities.get({ id, grants: ALL_GRANTS }).entity;
  return ent && ent.type === "file" && ent.data?.r2key && String(ent.data.mime || "").startsWith("image/") ? ent : null;
};

/**
 * Keep the preview a device made of one of the owner's images. Signed by the paired device over the file's id
 * and the preview's hash, like an upload.
 */
export const handleThumbPut = async (entities: any, bytes: Buffer, q: URLSearchParams) => {
  if (!isPaired()) return { ok: false, error: "no paired device" };
  const id = String(q.get("id") || "");
  const hash = createHash("sha256").update(bytes).digest("hex");
  if (!verifyDevice(`thumb:${id}:${hash}`, q.get("sig") || "")) return badSignature();
  if (!bytes.length || bytes.length > THUMB_MAX) return { ok: false, error: "a preview is at most 200 KB" };
  const type = thumbType(bytes);
  if (!type) return { ok: false, error: "a preview is a JPEG, PNG or WebP image" };
  const ent = imageFile(entities, id);
  if (!ent) return { ok: false, error: "not an image file" };
  const cfg = loadR2();
  if (!cfg) return { ok: false, error: "no file store" };
  const res = await r2put(cfg, thumbKey(ent.data.r2key), bytes, type as any); // r2.mjs is untyped: its default makes the parameter look null-only
  return res.ok ? { ok: true } : { ok: false, error: `store ${res.status}` };
};

/** The preview of an image file: its bytes and type, or null when none was made yet. */
export const getThumb = async (entities: any, id: string): Promise<{ bytes: Buffer; type: string } | null> => {
  const ent = imageFile(entities, id);
  const cfg = ent && loadR2();
  if (!ent || !cfg) return null;
  const r = await r2getBytes(cfg, thumbKey(ent.data.r2key));
  if (!r.ok || !r.bytes?.length) return null;
  const bytes = Buffer.from(r.bytes);
  const type = thumbType(bytes);
  return type ? { bytes, type } : null;
};

/** Remove the previews of a file that is being deleted (of its current bytes and of the version kept for undo). */
export const dropThumbs = async (ent: any) => {
  const cfg = loadR2();
  if (!cfg) return;
  for (const key of [ent?.data?.r2key, ent?.data?.prev_r2key]) if (key) await r2del(cfg, thumbKey(key));
};
