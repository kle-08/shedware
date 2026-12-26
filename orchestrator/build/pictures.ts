// The pictures a build asks for (docs/graphics.md, step 3). The build agent cannot make a picture: it holds no
// key (it does have the network). It writes a short list, `pictures.json`, beside the app's source; after the build has
// passed its checks the OS makes the pictures with the picture maker and keeps them
// for the app (files/app-pictures.ts). The app shows one by its name.
//
//   { "style": "one sentence used for every picture",
//     "pictures": [ { "name": "knight", "shows": "a knight, full body, facing right", "frames": 1 },
//                   { "name": "knight-idle", "shows": "the knight breathing", "frames": 4, "like": "knight" },
//                   { "name": "knight-chibi", "shows": "chibi fighter, big head, flat colours, facing right", "of": "knight" } ] }
//
// "like": the same drawing in another pose (same style). "of": the same CHARACTER drawn in another style, which
// "shows" describes (a detailed portrait and its small fighter on the battlefield).
//
// "fill": true: the picture covers its whole frame (a tile of ground, a backdrop, a room). Without it a picture
// is a CUTOUT: a subject with nothing behind it. The image model is asked for one or the other, and what it
// returns is measured (files/picture-alpha.ts): a cutout with a background painted behind it, or a fill with
// holes, is drawn once more, and named to the owner when it is still wrong.
//
// The app's ICON as a picture (optional): "icon": { "shows": "a paper lantern" } beside "pictures". It is made
// like the others and kept under the OS's own name (files/app-pictures.ts APP_ICON_PICTURE); the shell lays it
// over the line icon of the manifest, which every app still has and which shows when there is no picture.
//
// A picture that exists is KEPT, whatever a later build does to its words. It is drawn again only when its entry
// says so: "take": 2 (then 3…). At first a picture was drawn again whenever its words changed. Build agents
// reword their list freely: in one afternoon the owner's game had its 32 pictures drawn three times ($1.75 of
// pictures nobody asked for, and the provider's credit used up).
import { existsSync } from "node:fs";
import { join } from "node:path";
import { paths } from "../config/paths.ts";
import { APP_ICON_PICTURE, isPictureName, isReservedPictureName } from "../files/app-pictures.ts";
import { isFrameRow, pngSize } from "../files/picture-shrink.ts";
import type { createAppPictures } from "../files/app-pictures.ts";
import type { createPictureMaker } from "../integrations/picture-maker.ts";
import { readJsonOr, writeJsonAtomic } from "../lib/json-file.ts";
import { readPlainFile } from "../lib/no-links.ts";
import { log } from "../lib/log.ts";
import { backgroundProblem, type PictureAlpha } from "../files/picture-alpha.ts";

/** A row of frames is this many wide: the picture's shape is `frames:1`. */
export const FRAME_COUNTS = [1, 2, 4, 8];
// 12 at first; the owner raised it on 2026-12-18 to 32 (a portrait for each of twenty heroes), then to 64 (a
// small fighter for the battlefield beside each portrait).
export const PICTURES_MAX = 64;
/** Requests to the picture maker under way at the same time for one app. */
const AT_ONCE = 3;
const STYLE_MAX = 300;
const SHOWS_MAX = 600;
const FILE_MAX = 16 * 1024;

export type PictureOrder = { name: string; shows: string; frames: number; like?: string; of?: string; take?: number; fill?: boolean };
export type PictureList = { style: string; pictures: PictureOrder[] };
export type PicturesOutcome = {
  /** Made now, in this build. */
  made: string[];
  /** There already, and not asked to be drawn again: kept. */
  kept: string[];
  /** Not made, with the reason the owner is told. */
  failed: Array<{ name: string; error: string }>;
  /** Made and kept, but its background is not what was asked for, after one more try. */
  flawed?: Array<{ name: string; flaw: string }>;
};

/** What is added to an icon's words: it is shown very small, on the OS's own tile, in a dark and a light look. */
const ICON_WORDS =
  "An app icon: ONE simple, bold subject, readable when shown very small; few details, a strong silhouette, colours that stand out on a dark and on a light background.";

/** The order for an app's picture icon. */
export const iconOrder = (shows: string, take = 1): PictureOrder => ({
  name: APP_ICON_PICTURE,
  shows: `${shows.trim().slice(0, SHOWS_MAX)}. ${ICON_WORDS}`,
  frames: 1,
  ...(take > 1 ? { take } : {}),
});

/**
 * Read and check a `pictures.json`. Returns the list, null when there is none, or what is wrong with it.
 * @param dir a worktree or a bundle folder
 */
export const readPictureList = (dir: string): PictureList | null | { error: string } => {
  const file = join(dir, "pictures.json");
  if (!existsSync(file)) return null;
  let raw: any;
  try {
    const text = readPlainFile(file, "utf8"); // a link is refused
    if (text.length > FILE_MAX) return { error: `pictures.json is larger than ${FILE_MAX} characters` };
    raw = JSON.parse(text);
  } catch (e: any) {
    return { error: `pictures.json cannot be read as JSON (${String(e?.message || e).slice(0, 80)})` };
  }
  // The icon alone is a complete file: an app may want a picture icon and no other picture.
  const icon = raw?.icon;
  if (icon !== undefined && !(icon && typeof icon === "object" && typeof icon.shows === "string" && icon.shows.trim()))
    return { error: 'pictures.json: "icon" must be { "shows": "<what the icon shows, in words>" }' };
  if (icon && icon.take !== undefined && !(Number.isInteger(icon.take) && icon.take >= 1 && icon.take <= 99))
    return {
      error: `pictures.json: the icon has take = ${JSON.stringify(icon.take)}; a whole number from 1 (raise it to have it drawn again)`,
    };
  const list = Array.isArray(raw?.pictures) ? raw.pictures : icon ? [] : null;
  if (!list) return { error: 'pictures.json needs a "pictures" list' };
  if (list.length > PICTURES_MAX) return { error: `pictures.json lists ${list.length} pictures; at most ${PICTURES_MAX}` };
  const style = typeof raw.style === "string" ? raw.style.trim().slice(0, STYLE_MAX) : "";
  const names = new Set<string>();
  const pictures: PictureOrder[] = [];
  for (const p of list) {
    if (!p || !isPictureName(p.name))
      return { error: `a picture's "name" must be lower-case letters, digits and dashes (got ${JSON.stringify(p?.name)})` };
    if (isReservedPictureName(p.name))
      return { error: `a picture's name may not start with "os-" (got "${p.name}"): those are the OS's own` };
    if (names.has(p.name)) return { error: `the picture "${p.name}" is listed twice` };
    if (typeof p.shows !== "string" || !p.shows.trim()) return { error: `the picture "${p.name}" needs "shows": what it shows, in words` };
    const frames = p.frames === undefined ? 1 : Number(p.frames);
    if (!FRAME_COUNTS.includes(frames))
      return { error: `the picture "${p.name}" has frames = ${JSON.stringify(p.frames)}; use one of ${FRAME_COUNTS.join(", ")}` };
    for (const key of ["like", "of"])
      if (p[key] !== undefined && (!isPictureName(p[key]) || p[key] === p.name))
        return { error: `the picture "${p.name}" has a bad "${key}" (the name of another picture)` };
    if (p.like !== undefined && p.of !== undefined)
      return {
        error: `the picture "${p.name}" has both "like" and "of": use one (like = another pose in the same style, of = the same character in another style)`,
      };
    if (p.take !== undefined && !(Number.isInteger(p.take) && p.take >= 1 && p.take <= 99))
      return {
        error: `the picture "${p.name}" has take = ${JSON.stringify(p.take)}; a whole number from 1 (raise it to have the picture drawn again)`,
      };
    if (p.fill !== undefined && typeof p.fill !== "boolean")
      return {
        error: `the picture "${p.name}" has fill = ${JSON.stringify(p.fill)}; true for a picture that covers its whole frame (ground, a backdrop), or leave it out for a subject with nothing behind it`,
      };
    names.add(p.name);
    pictures.push({
      name: p.name,
      shows: p.shows.trim().slice(0, SHOWS_MAX),
      frames,
      ...(p.like ? { like: p.like } : {}),
      ...(p.of ? { of: p.of } : {}),
      ...(p.take > 1 ? { take: p.take } : {}),
      ...(p.fill === true ? { fill: true } : {}),
    });
  }
  for (const p of pictures) {
    const ref = refOf(p);
    if (ref && !names.has(ref)) return { error: `the picture "${p.name}" refers to "${ref}", which is not in the list` };
  }
  if (!depths(pictures)) return { error: "pictures.json: pictures refer to each other in a circle" };
  if (icon) pictures.push(iconOrder(icon.shows, icon.take || 1));
  return { style, pictures };
};

/** The picture another one is drawn from, if any. */
export const refOf = (o: PictureOrder): string | undefined => o.like || o.of;

/**
 * How many pictures stand between each picture and one that needs no reference (0 = needs none). Null when the
 * references go round in a circle.
 */
export const depths = (pictures: PictureOrder[]): Map<string, number> | null => {
  const byName = new Map(pictures.map((p) => [p.name, p]));
  const depth = new Map<string, number>();
  const of = (name: string, seen: Set<string>): number | null => {
    if (depth.has(name)) return depth.get(name) as number;
    if (seen.has(name)) return null;
    seen.add(name);
    const ref = refOf(byName.get(name) as PictureOrder);
    const d = ref && byName.has(ref) ? of(ref, seen) : -1;
    if (d === null) return null;
    depth.set(name, d + 1);
    return d + 1;
  };
  for (const p of pictures) if (of(p.name, new Set()) === null) return null;
  return depth;
};

/** What the image model is asked for one picture. English, written for a model. */
export const picturePrompt = (
  style: string,
  order: PictureOrder,
  withReference: boolean,
  layout: { aspect: string; rows: number } = { aspect: `${order.frames}:1`, rows: 1 },
  again = false,
): { prompt: string; aspect: string } => {
  const perRow = Math.ceil(order.frames / layout.rows);
  const grid =
    layout.rows > 1
      ? `A sprite sheet: exactly ${order.frames} frames in a grid of ${layout.rows} rows of ${perRow}, read left to right, top row first, every cell the same size, `
      : `A horizontal sprite sheet: exactly ${order.frames} frames in one row, each frame the same size (one of ${order.frames} equal parts of the width), `;
  // With a reference, the style comes from it ("like") or from the picture's own words ("of"); the list's
  // style line is for a picture drawn from nothing.
  const relation = !withReference
    ? ""
    : order.of
      ? "The reference image shows a character. Draw that SAME character (same costume, colours, hair, weapon and identifying features), " +
        "redrawn in the different style described next. Do not copy the reference's art style, framing or pose."
      : "Same character, same proportions, same colours and same art style as the reference image.";
  const parts = order.fill
    ? [
        relation,
        style && !withReference ? `Art style: ${style}` : "",
        order.shows,
        order.frames === 1
          ? "A single picture that covers the whole frame, edge to edge: no margin, nothing left empty."
          : grid + "each frame covered edge to edge, nothing crossing from one frame into the next.",
        "Every part of the frame is painted and solid: nothing transparent. No text, no borders, no numbers.",
        // Said once more, and first, when the first try came back with holes.
        again ? "IMPORTANT: the last attempt left parts of the frame transparent. Paint every pixel, fully opaque, to all four edges." : "",
      ]
    : [
        relation,
        style && !withReference ? `Art style: ${style}` : "",
        order.shows,
        order.frames === 1
          ? "A single picture: the whole subject inside the frame with some margin, centred."
          : grid +
            "the subject at the same scale and standing on the same baseline in every frame, centred in its own frame, nothing crossing from one frame into the next.",
        "The subject alone on a fully transparent background. No ground, no shadow, no text, no borders, no numbers.",
        // Said once more when the first try came back with a background painted behind the subject.
        again
          ? "IMPORTANT: the last attempt painted a background behind the subject. Whatever the art style says of paper, canvas, grain or a backdrop applies to the subject's own surface only: every pixel that is not the subject must be fully transparent. No sheet of paper, no wash of colour, no vignette, no frame."
          : "",
      ];
  return { prompt: parts.filter(Boolean).join(" "), aspect: layout.aspect };
};

type Deps = {
  maker: Pick<ReturnType<typeof createPictureMaker>, "make"> & Partial<Pick<ReturnType<typeof createPictureMaker>, "layout">>;
  appPictures: Pick<ReturnType<typeof createAppPictures>, "store" | "read">;
  /** Scales a picture to the size it is shown at before it is kept (files/picture-shrink.ts). */
  shrink?: (png: Buffer, frames: number, rows: number) => Promise<Buffer>;
  /** What the owner is told when a sheet could not be put in one row of square frames. */
  shapeError?: () => string;
  /** How see-through a picture is (files/picture-alpha.ts); null when it cannot be measured, and then nothing is checked. */
  alpha?: (png: Buffer) => Promise<PictureAlpha | null>;
};

export const createPictureOrders = ({
  maker,
  appPictures,
  shrink = async (png) => png,
  shapeError = () => "the sheet of frames could not be put in one row (ffmpeg is needed for this image model)",
  alpha = async () => null,
}: Deps) => {
  // Which take of each picture is kept. (Until 2026-12-18 this file held a hash of the picture's words: such an
  // entry, like a picture with no entry at all, counts as take 1.)
  const ordersFile = (appId: string) => paths.registry(appId, "pictures", "orders.json");
  const takeKept = (v: unknown): number => (typeof v === "number" && v >= 1 ? v : 1);

  /** Ask for one picture, bring it to the size it is shown at, keep it for the app and note its take. */
  const makeAndKeep = async (
    appId: string,
    style: string,
    o: PictureOrder,
    known: Record<string, unknown>,
  ): Promise<{ ok: true; flaw?: string } | { ok: false; error: string; stops?: boolean }> => {
    const from = refOf(o);
    const ref = from ? appPictures.read(appId, from) : null;
    const layout = maker.layout ? maker.layout(o.frames) : { aspect: `${o.frames}:1`, rows: 1 };
    /** One request to the picture maker, brought to the size it is shown at, with what is wrong with its background. */
    const draw = async (again: boolean) => {
      const { prompt, aspect } = picturePrompt(style, o, !!ref, layout, again);
      const r = await maker.make({
        prompt,
        aspect,
        refs: ref ? [ref] : [],
        app: appId,
        purpose: o.name,
        background: o.fill ? "opaque" : "transparent",
      });
      if (!r.ok) return r;
      // Kept at the size it is shown at; a "like" picture is drawn from the kept one (smaller, same character).
      const shown = await shrink(r.png, o.frames, layout.rows).catch(() => r.png);
      const seen = await alpha(shown).catch(() => null);
      return { ok: true as const, png: shown, flaw: seen ? backgroundProblem(!!o.fill, seen) : "" };
    };
    let r = await draw(false);
    if (!r.ok) return { ok: false, error: r.error, stops: r.reason !== "failed" };
    // The background is not what was asked for: one more try, told what went wrong. One only: each try is paid
    // for. A second try that cannot be made, or is no better, leaves the first.
    if (r.flaw) {
      log.info("picture", `${appId}/${o.name}: ${r.flaw}; drawing it once more`);
      const second = await draw(true);
      if (second.ok && !second.flaw) r = second;
      else
        log.info(
          "picture",
          `${appId}/${o.name}: the second try ${second.ok ? "has the same fault" : "could not be made"}; the first is kept`,
        );
    }
    const png = r.png;
    // An app shows a sheet as one row of square frames. A provider that makes another shape needs the
    // scaler to rebuild it; left as it came it would be shown squeezed, so it is not kept (it was paid for:
    // the owner is told why).
    const size = pngSize(png);
    if (o.frames > 1 && size && (layout.rows > 1 || layout.aspect !== `${o.frames}:1`) && !isFrameRow(size, o.frames))
      return { ok: false, error: shapeError() };
    const kept = appPictures.store(appId, o.name, png);
    if (!kept.ok) return { ok: false, error: kept.error };
    known[o.name] = o.take || 1;
    writeJsonAtomic(ordersFile(appId), known);
    return r.flaw ? { ok: true, flaw: r.flaw } : { ok: true };
  };

  /**
   * Draw the picture icon of an app that is installed, without building it: one request to the picture maker,
   * An icon that is there is drawn again (the owner asked for it).
   * @param appId the app
   * @param shows what the icon shows, in words
   * @param style one sentence of art style, the same for every icon drawn together
   */
  const drawIcon = async (
    appId: string,
    shows: string,
    style = "",
  ): Promise<{ ok: true } | { ok: false; error: string; stops?: boolean }> => {
    if (typeof shows !== "string" || !shows.trim()) return { ok: false, error: "the icon needs words for what it shows" };
    const known: Record<string, unknown> = readJsonOr(ordersFile(appId), {});
    const take = appPictures.read(appId, APP_ICON_PICTURE) ? takeKept(known[APP_ICON_PICTURE]) + 1 : 1;
    return makeAndKeep(
      appId,
      String(style || "")
        .trim()
        .slice(0, STYLE_MAX),
      iconOrder(shows, take),
      known,
    );
  };

  /**
   * Make the pictures a built app asks for. Never throws: a picture that cannot be made is reported, and the
   * app is installed without it (its node stays empty).
   * @param appId the app
   * @param dir   the built bundle (holds the app's pictures.json, if it has one)
   * @param onProgress told which picture is being made
   * @param already names made earlier in the SAME build: not made again in a later round of it, whatever the
   *                agent did to its list meanwhile
   */
  const fulfil = async (
    appId: string,
    dir: string,
    onProgress: (p: { name: string; n: number; total: number }) => void = () => {},
    already: Set<string> = new Set(),
  ): Promise<PicturesOutcome | null> => {
    const list = readPictureList(dir);
    if (!list) return null;
    const out: PicturesOutcome = { made: [], kept: [], failed: [] };
    if ("error" in list) {
      out.failed.push({ name: "pictures.json", error: list.error });
      return out;
    }
    const known: Record<string, unknown> = readJsonOr(ordersFile(appId), {});
    // A picture is made after the one it is drawn from: by how far it stands from a picture that needs none.
    const depth = depths(list.pictures) as Map<string, number>;
    const order = [...list.pictures].sort((a, b) => (depth.get(a.name) as number) - (depth.get(b.name) as number));
    const have = (o: PictureOrder) =>
      !!appPictures.read(appId, o.name) && (takeKept(known[o.name]) >= (o.take || 1) || already.has(o.name));
    const todo = order.filter((o) => !have(o));
    for (const o of order) if (!todo.includes(o)) out.kept.push(o.name);
    let stopped = "";
    let n = 0;
    /** One picture: what became of it. */
    const makeOne = async (o: PictureOrder): Promise<{ ok: true; flaw?: string } | { ok: false; error: string }> => {
      if (stopped) return { ok: false, error: stopped };
      onProgress({ name: o.name, n: ++n, total: todo.length });
      const r = await makeAndKeep(appId, list.style, o, known);
      // No key, or the provider refusing every request: the next one would be
      // refused the same way.
      if (!r.ok && r.stops) stopped = r.error;
      return r;
    };
    // A few at a time: one request takes 15 to 25 seconds, and a list may hold PICTURES_MAX of them. Level by
    // level, so every reference exists before the pictures drawn from it are asked for.
    const results = new Map<string, Awaited<ReturnType<typeof makeOne>>>();
    const levels = [...new Set(todo.map((o) => depth.get(o.name) as number))].sort((a, b) => a - b);
    for (const phase of levels.map((d) => todo.filter((o) => depth.get(o.name) === d))) {
      const queue = [...phase];
      const worker = async () => {
        for (let o = queue.shift(); o; o = queue.shift()) results.set(o.name, await makeOne(o));
      };
      await Promise.all(Array.from({ length: Math.min(AT_ONCE, queue.length) }, worker));
    }
    for (const o of todo) {
      const r = results.get(o.name);
      if (r?.ok) {
        out.made.push(o.name);
        if (r.flaw) (out.flawed ||= []).push({ name: o.name, flaw: r.flaw });
      } else out.failed.push({ name: o.name, error: r?.error || stopped || "not made" });
    }
    return out;
  };

  return { fulfil, drawIcon };
};
