// Pictures the owner attached to a chat message, made ready to be SHOWN to the master inside that message.
//
// The master has no tool and reads no file (docs/chat-turn.md). Until 2026-12-18 an attached picture therefore
// reached it only as a file id: to answer about it, the master sent a separate reader to look and worked from
// that reader's words (two model calls, and the master never saw the picture beside the conversation). A
// picture can travel inside the message instead, as documents and web pages cannot: the master still has no
// tool and still reads no file.
//
// Only what the owner attached to THIS message is shown, at most a few, each brought down to a size worth
// sending. A picture that cannot be shown stays an attached file, and the reader is still there for it.
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { sandboxRun } from "../build/sandbox.mjs";
import { log } from "../lib/log.ts";

/** At most this many pictures of one message are shown. */
export const SHOWN_MAX = 4;
/** At most this many attachments of one message are looked at (each look loads the file). */
export const LOOKED_AT_MAX = 8;
/** The most pixels a picture may declare: more is not decoded (a small file can declare a huge picture). */
export const MAX_PIXELS = 50_000_000;
/** Where no scaler can run, a picture up to this size is still sent as it came; a larger one is not. */
export const SCALE_OVER_BYTES = 1_000_000;
/** The longest side a scaled picture has; providers scale anything larger down themselves. */
export const SHOWN_SIDE = 1568;
/** Nothing larger than this is sent (the providers' own limit for one picture is about 5 MB of base64). */
export const SHOWN_MAX_BYTES = 3_500_000;

export type ShownPicture = { id: string; mime: string; data: string };
type Attached = { id?: string; name?: string; mime?: string };
type Run = (cmd: string, args: string[], opts: { dir: string; net: boolean; timeoutMs: number }) => Promise<{ ok: boolean; err?: string }>;

/** What kind of picture these bytes are, by their first bytes (never by the name or the type the sender gave). */
export const pictureKind = (bytes: Buffer): { mime: string; ext: string } | null => {
  if (!Buffer.isBuffer(bytes) || bytes.length < 12) return null;
  if (bytes.subarray(0, 8).equals(Buffer.from("89504e470d0a1a0a", "hex"))) return { mime: "image/png", ext: "png" };
  if (bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff) return { mime: "image/jpeg", ext: "jpg" };
  if (bytes.subarray(0, 4).toString("latin1") === "GIF8") return { mime: "image/gif", ext: "gif" };
  if (bytes.subarray(0, 4).toString("latin1") === "RIFF" && bytes.subarray(8, 12).toString("latin1") === "WEBP")
    return { mime: "image/webp", ext: "webp" };
  return null;
};

/**
 * The scaler could not be started at all (no ffmpeg, no cage), as opposed to: it ran and refused this file. No cage
 * is said by the runner itself (code -1, build/sandbox.mjs sandboxRun). A missing ffmpeg inside it is an outside
 * error: the cage's own words when it could not run the command, read here only (issue #140).
 */
const couldNotRun = (r: { ok: boolean; code?: number; err?: string }): boolean =>
  !r.ok && (r.code === -1 || /execvp|No such file or directory.*ffmpeg/i.test(String(r.err || ""))); // error-text-ok: bwrap's words

/**
 * The picture, ready to send: decoded once and written again by ffmpeg, scaled so its longest side is at most
 * SHOWN_SIDE. A PNG stays a PNG (it may be transparent); anything else becomes a JPEG.
 *
 * Every picture goes through it, small ones too: the first bytes say "JPEG", they do not say the rest is one,
 * and a picture a provider cannot read fails the whole message (found 2026-12-18: 503 junk bytes after a JPEG
 * header were sent as they were). What ffmpeg cannot decode, or what declares more than MAX_PIXELS, is not
 * shown. Only where no scaler can run at all is a SMALL picture sent as it came.
 */
export const fitPicture = async (
  bytes: Buffer,
  run: Run = sandboxRun as unknown as Run,
): Promise<{ mime: string; bytes: Buffer } | null> => {
  const kind = pictureKind(bytes);
  if (!kind) return null;
  const png = kind.ext === "png";
  const out = png ? "out.png" : "out.jpg";
  const dir = mkdtempSync(join(tmpdir(), "pai-shown-"));
  try {
    writeFileSync(join(dir, `in.${kind.ext}`), bytes);
    // ffmpeg parses bytes that came from outside: in the cage, with the network off (as files/picture-shrink.ts).
    const r: any = await run(
      "ffmpeg",
      [
        "-v",
        "error",
        "-nostdin",
        "-max_pixels",
        String(MAX_PIXELS),
        "-i",
        `in.${kind.ext}`,
        "-vf",
        `scale='min(${SHOWN_SIDE},iw)':'min(${SHOWN_SIDE},ih)':force_original_aspect_ratio=decrease:flags=lanczos`,
        "-frames:v",
        "1",
        ...(png ? [] : ["-q:v", "4"]),
        "-y",
        out,
      ],
      { dir, net: false, timeoutMs: 30000 },
    );
    if (!r.ok) {
      log.info("shown", `a picture was not made ready (${String(r.err || "the scaler did not run").slice(0, 120)})`);
      // No scaler here at all: a small picture is sent unchecked rather than never shown. One that ffmpeg
      // looked at and refused is not a picture a model can read.
      return couldNotRun(r) && bytes.length <= SCALE_OVER_BYTES ? { mime: kind.mime, bytes } : null;
    }
    const made = readFileSync(join(dir, out));
    const got = pictureKind(made);
    return got && made.length <= SHOWN_MAX_BYTES ? { mime: got.mime, bytes: made } : null;
  } catch (e: any) {
    log.info("shown", `a picture was not made ready (${String(e?.message || e).slice(0, 120)})`);
    return null;
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
};

/**
 * The attached files of one message that are pictures, ready to be shown. A file that is not a picture, cannot
 * be loaded, or is too large is left out: it is still attached, and still readable with read_file.
 * @param attached  what the message carried
 * @param loadBytes the stored bytes of a file id, or null
 * @param fit       how a picture is brought to size; a test passes its own
 */
export const shownPictures = async (
  attached: Attached[],
  loadBytes: (id: string) => Promise<Buffer | null>,
  fit: (bytes: Buffer) => Promise<{ mime: string; bytes: Buffer } | null> = fitPicture,
): Promise<ShownPicture[]> => {
  const shown: ShownPicture[] = [];
  // Only what could be a picture is loaded (the type the sender gave is a first sieve; the bytes decide), and
  // only so many: a message naming hundreds of files loaded every one of them before.
  const candidates = (Array.isArray(attached) ? attached : [])
    .filter((f) => f && typeof f.id === "string" && f.id && (!f.mime || /^image\//i.test(String(f.mime))))
    .slice(0, LOOKED_AT_MAX);
  for (const file of candidates) {
    if (shown.length >= SHOWN_MAX) break;
    if (!file || typeof file.id !== "string" || !file.id) continue;
    try {
      const bytes = await loadBytes(file.id);
      const fitted = bytes ? await fit(bytes) : null;
      if (fitted) shown.push({ id: file.id, mime: fitted.mime, data: fitted.bytes.toString("base64") });
    } catch (e) {
      log.warn("shown", "an attached picture could not be made ready to show", e);
    }
  }
  return shown;
};
