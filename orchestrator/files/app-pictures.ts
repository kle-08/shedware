// Pictures that belong to an app (docs/graphics.md): PNG files the OS keeps beside the app's versions and
// serves to that app only, by name. An app shows one with a view node {"t":"img","a":{"picture":"<name>"}}; it
// never holds a URL it can change and its CSS still loads nothing from outside. The bytes come from the
// picture maker, at build time, with the owner's approval — not from the app.
import { createHmac } from "node:crypto";
import { existsSync, mkdirSync, readdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { paths } from "../config/paths.ts";
import { sameToken } from "../lib/secret-compare.ts";

/**
 * The name under which an app's ICON is kept when it is a picture (the image model drew it) and not the line
 * drawing of its manifest. It is one of the app's pictures like any other, so the same store, the same signed
 * address and the same limits apply. A build's own list may not use a name that starts with "os-".
 */
export const APP_ICON_PICTURE = "os-app-icon";
/** Names the OS keeps for itself among an app's pictures. */
export const isReservedPictureName = (name: string): boolean => name.startsWith("os-");

/** A picture's name: lower-case letters, digits and dashes, as an app id. */
export const isPictureName = (name: unknown): name is string => typeof name === "string" && /^[a-z0-9][a-z0-9-]{0,39}$/.test(name);
const isAppId = (id: unknown): id is string => typeof id === "string" && /^[a-z0-9][a-z0-9-]{0,39}$/.test(id);

const PNG_MAGIC = Buffer.from("89504e470d0a1a0a", "hex");
/** The largest picture kept (a 1K sprite sheet is about 1.5 MB). */
export const PICTURE_BYTES_MAX = 8 * 1024 * 1024;
const URL_SECONDS = 24 * 3600;

type Deps = { mediaSecret: string; tx: (key: string, vars?: Record<string, unknown>) => string; now?: () => number };

export const createAppPictures = ({ mediaSecret, tx, now = () => Date.now() }: Deps) => {
  const dir = (appId: string) => paths.registry(appId, "pictures");
  const file = (appId: string, name: string) => paths.registry(appId, "pictures", `${name}.png`);
  const sig = (appId: string, name: string, exp: number | string) =>
    createHmac("sha256", mediaSecret).update(`picture:${appId}:${name}:${exp}`).digest("hex").slice(0, 32);

  /** Keep a picture for an app. Only a PNG, only under a plain name. */
  const store = (appId: string, name: string, png: Buffer): { ok: true } | { ok: false; error: string } => {
    if (!isAppId(appId) || !isPictureName(name)) return { ok: false, error: "bad app id or picture name" };
    if (!Buffer.isBuffer(png) || png.length < 8 || !png.subarray(0, 8).equals(PNG_MAGIC)) return { ok: false, error: "not a PNG" };
    if (png.length > PICTURE_BYTES_MAX) return { ok: false, error: `larger than ${PICTURE_BYTES_MAX} bytes` };
    mkdirSync(dir(appId), { recursive: true });
    writeFileSync(file(appId, name), png);
    return { ok: true };
  };

  /** The names of an app's pictures, sorted. */
  const list = (appId: string): string[] => {
    if (!isAppId(appId) || !existsSync(dir(appId))) return [];
    return readdirSync(dir(appId))
      .filter((f) => f.endsWith(".png") && isPictureName(f.slice(0, -4)))
      .map((f) => f.slice(0, -4))
      .sort();
  };

  const read = (appId: string, name: string): Buffer | null =>
    isAppId(appId) && isPictureName(name) && existsSync(file(appId, name)) ? readFileSync(file(appId, name)) : null;

  /** The shell asks for the address of one of an app's pictures; the address carries a token for that picture. */
  const handlePictureUrl = (body: { app_id?: unknown; name?: unknown }) => {
    const appId = String(body?.app_id || "");
    const name = String(body?.name || "");
    if (!isAppId(appId) || !isPictureName(name)) return { ok: false, error: tx("err.key.invalid") };
    if (!existsSync(file(appId, name))) return { ok: false, error: tx("picture.missing", { name }) };
    const exp = Math.floor(now() / 1000) + URL_SECONDS;
    // The file's time is part of the address, so a picture that was made again is fetched again.
    const v = Math.floor(statSync(file(appId, name)).mtimeMs);
    return { ok: true, url: `/app-picture/${appId}/${name}.png?v=${v}&exp=${exp}&sig=${sig(appId, name, exp)}` };
  };

  /** Serve the picture behind a signed address. */
  const handlePicture = (
    appId: string,
    fileName: string,
    q: URLSearchParams,
  ): { status: number; headers?: Record<string, string>; bytes: Buffer } => {
    const name = fileName.endsWith(".png") ? fileName.slice(0, -4) : "";
    const exp = q.get("exp") || "";
    const given = q.get("sig") || "";
    if (
      !isAppId(appId) ||
      !isPictureName(name) ||
      !/^\d+$/.test(exp) ||
      Number(exp) < Math.floor(now() / 1000) ||
      !sameToken(given, sig(appId, name, exp))
    )
      return { status: 403, bytes: Buffer.from("forbidden") };
    const bytes = read(appId, name);
    if (!bytes) return { status: 404, bytes: Buffer.from("not found") };
    return {
      status: 200,
      headers: {
        "content-type": "image/png",
        "content-length": String(bytes.length),
        "cache-control": "private, max-age=86400",
        "x-content-type-options": "nosniff",
      },
      bytes,
    };
  };

  /**
   * For the shell's app list: the address of every app's picture icon, by app id. An app without one is left
   * out, and the shell draws the line icon of its manifest as before.
   */
  const handleIconUrls = (): { ok: true; icons: Record<string, string> } => {
    const icons: Record<string, string> = {};
    let ids: string[] = [];
    try {
      ids = readdirSync(paths.registry());
    } catch {
      /* no registry yet: no icons */
    }
    for (const id of ids) {
      if (!isAppId(id) || !existsSync(file(id, APP_ICON_PICTURE))) continue;
      const r = handlePictureUrl({ app_id: id, name: APP_ICON_PICTURE });
      if (r.ok && r.url) icons[id] = r.url;
    }
    return { ok: true, icons };
  };

  return { store, list, read, handlePictureUrl, handlePicture, handleIconUrls };
};
