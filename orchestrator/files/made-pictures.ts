// Pictures the assistant makes for the owner (docs/graphics.md): the owner asks in the chat, the picture maker
// draws, and the picture is kept as an ordinary file of the owner's, like one they uploaded. So it can be
// shown, used as a wallpaper, handed to an app or drawn from again by its id, with nothing new to learn. They
// all go in one folder of the file grid, and each remembers the words and the model it was made with.
import { ALL_GRANTS } from "../storage/entities.mjs";
import type { createPictureMaker } from "../integrations/picture-maker.ts";

/** The shapes the owner can ask for, and what the image model is asked. */
export const PICTURE_SHAPES: Record<string, string> = { square: "1:1", wide: "16:9", tall: "9:16" };
const SHOWS_MAX = 1500;
const REF_BYTES_MAX = 4 * 1024 * 1024;

type Deps = {
  entities: any;
  maker: Pick<ReturnType<typeof createPictureMaker>, "make">;
  /** The file store, or null when there is none. */
  store: () => any;
  put: (cfg: any, key: string, bytes: Buffer, type?: string) => Promise<{ ok: boolean; status?: number }>;
  getBytes: (cfg: any, key: string) => Promise<{ ok: boolean; bytes?: Buffer; status?: number }>;
  broadcast: (m: Record<string, unknown>) => void;
  logActivity: (kind: string, text: string) => void;
  tx: (key: string, vars?: Record<string, unknown>) => string;
};
export type MadePicture = { ok: true; file: { id: string; name: string; mime: string } } | { ok: false; error: string };

/** A file name from what the picture shows: its first words, plain letters and digits. */
export const pictureFileName = (shows: string): string => {
  const words = shows
    .normalize("NFKD")
    .replace(/[̀-ͯ]/g, "")
    .replace(/[đĐ]/g, "d") // i18n-ok: a letter with no plain form of its own
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, " ")
    .trim()
    .split(" ")
    .filter(Boolean)
    .slice(0, 6)
    .join("-")
    .slice(0, 48);
  return `${words || "picture"}.png`;
};

export const createMadePictures = ({ entities, maker, store, put, getBytes, broadcast, logActivity, tx }: Deps) => {
  /**
   * Make one picture and keep it as a file of the owner's.
   * @param ask.shows what the picture shows and how, in words
   * @param ask.shape "square" | "wide" | "tall"
   * @param ask.transparent a subject with nothing behind it (default: a whole picture with its own background)
   * @param ask.like the id of a PNG file of the owner's to draw from (the same subject again, changed)
   */
  const makePicture = async (ask: { shows?: unknown; shape?: unknown; transparent?: unknown; like?: unknown }): Promise<MadePicture> => {
    const words = typeof ask.shows === "string" ? ask.shows.trim().slice(0, SHOWS_MAX) : "";
    if (!words) return { ok: false, error: tx("made.noWords") };
    const cfg = store();
    if (!cfg) return { ok: false, error: tx("err.r2") };
    const shape = Object.hasOwn(PICTURE_SHAPES, String(ask.shape)) ? String(ask.shape) : "square";
    const refs: Buffer[] = [];
    if (typeof ask.like === "string" && ask.like) {
      const ref = entities.get({ id: ask.like, grants: ALL_GRANTS }).entity;
      if (!ref || ref.type !== "file" || ref.data?.mime !== "image/png") return { ok: false, error: tx("made.badRef") };
      const got = await getBytes(cfg, ref.data.r2key);
      if (!got.ok || !got.bytes || got.bytes.length > REF_BYTES_MAX) return { ok: false, error: tx("made.badRef") };
      refs.push(got.bytes);
    }
    const r = await maker.make({
      prompt: words,
      aspect: PICTURE_SHAPES[shape],
      refs,
      purpose: "picture",
      background: ask.transparent === true ? "transparent" : "opaque",
    });
    if (!r.ok) return { ok: false, error: r.error };
    const id = "ent_" + entities.ulid();
    const r2key = `uploads/${id}`;
    const stored = await put(cfg, r2key, r.png, "image/png");
    if (!stored.ok) return { ok: false, error: tx("made.notStored", { status: stored.status ?? "?" }) };
    const name = pictureFileName(words);
    const made = entities.commit({
      actor: "master",
      grants: ALL_GRANTS,
      ops: [
        {
          kind: "create",
          type: "file",
          id,
          data: {
            name,
            mime: "image/png",
            size: r.png.length,
            r2key,
            folder: tx("made.folder"),
            // What it shows, so that it is found by meaning; and how it was made, so that it can be made again.
            summary: words.slice(0, 300),
            made: { shows: words, provider: r.provider, model: r.model, shape, ...(refs.length ? { like: ask.like } : {}) },
          },
        },
      ],
    });
    if (!made.ok) return { ok: false, error: made.error };
    logActivity("picture", tx("made.log", { name, model: r.model }));
    broadcast({ type: "data-change", kinds: ["file"] });
    return { ok: true, file: { id, name, mime: "image/png" } };
  };
  return { makePicture };
};
