// Scale a picture down to the size it is shown at, before it is kept (docs/graphics.md). The image model
// returns 1K pictures with an alpha channel: 1.7 to 2.7 MB each, 23 MB for one game's twelve. A sprite is
// shown at a few hundred pixels at most.
//
// A provider that cannot make a picture wider than 3:1 returns a row of four frames that are taller than wide,
// or eight frames as two rows of four. Apps show a sheet as ONE row of frames, each as wide as it is high, so
// such a sheet is rebuilt here: each frame cut out, fitted into a square, and the squares put in one row.
//
// The server has no image library. `ffmpeg` does it when the machine has one, run in the cage with the network
// off (it parses bytes that came from outside). When there is no ffmpeg, no cage, or anything goes wrong, the
// picture is kept as it came: larger, never lost.
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { sandboxRun } from "../build/sandbox.mjs";
import { log } from "../lib/log.ts";

/** Height in pixels a kept picture is scaled to: a single picture, and a row of frames. */
export const SINGLE_HEIGHT = 512;
export const SHEET_HEIGHT = 384;
const PNG_MAGIC = Buffer.from("89504e470d0a1a0a", "hex");
// The model leaves noise in the colour of pixels that are fully transparent. It is never seen, and it does not
// compress: clearing it halved a sheet again (909 KB to 475 KB, measured on the trial's knight).
const CLEAR_HIDDEN =
  "format=rgba,geq=" + ["r", "g", "b"].map((c) => `${c}='if(eq(alpha(X,Y),0),0,${c}(X,Y))'`).join(":") + ":a='alpha(X,Y)'";

/** Width and height of a PNG, read from its header; null when it is not one. */
export const pngSize = (png: Buffer): { w: number; h: number } | null =>
  Buffer.isBuffer(png) && png.length >= 24 && png.subarray(0, 8).equals(PNG_MAGIC)
    ? { w: png.readUInt32BE(16), h: png.readUInt32BE(20) }
    : null;

/** Whether a sheet is one row of `frames` frames, each (nearly) as wide as it is high: what an app shows. */
export const isFrameRow = (size: { w: number; h: number } | null, frames: number): boolean =>
  !!size && Math.abs(size.w / frames / size.h - 1) < 0.08;

type Run = (cmd: string, args: string[], opts: { dir: string; net: boolean; timeoutMs: number }) => Promise<{ ok: boolean; err?: string }>;

/**
 * The picture scaled so that its height is the target for its kind, keeping its shape and its alpha channel.
 * Returns the original when it is already that small, or when it could not be scaled.
 * @param png    the picture as the model returned it
 * @param frames 1 for a single picture, else the number of frames in its row
 * @param run    how a tool is run (the cage); a test passes its own
 * @param rows   how many rows the frames were made in (1, or 2 for a grid): see FrameLayout in picture-maker.ts
 */
export const shrinkPicture = async (png: Buffer, frames: number, run: Run = sandboxRun as unknown as Run, rows = 1): Promise<Buffer> => {
  const size = pngSize(png);
  if (!size) return png;
  const height = frames > 1 ? SHEET_HEIGHT : SINGLE_HEIGHT;
  const rebuild = frames > 1 && (rows > 1 || !isFrameRow(size, frames));
  if (size.h <= height && !rebuild) return png;
  // The width stays a whole multiple of the frame count, so every frame is the same number of pixels wide.
  const frameW = rebuild ? height : Math.max(1, Math.round(((size.w / frames) * height) / size.h));
  const width = frameW * frames;
  // Rebuilding: frame i is the cell (i mod cols, floor(i / cols)) of the grid; fitted into a square, centred
  // across and standing on the bottom edge (the baseline every frame shares).
  const cols = Math.ceil(frames / rows);
  const cw = Math.floor(size.w / cols);
  const ch = Math.floor(size.h / rows);
  const cells = Array.from({ length: frames }, (_, i) => i);
  const filter = rebuild
    ? `[0:v]format=rgba,split=${frames}${cells.map((i) => `[s${i}]`).join("")};` +
      cells
        .map(
          (i) =>
            `[s${i}]crop=${cw}:${ch}:${(i % cols) * cw}:${Math.floor(i / cols) * ch},scale=${height}:${height}:force_original_aspect_ratio=decrease:flags=lanczos,` +
            `pad=${height}:${height}:(ow-iw)/2:oh-ih:color=black@0[c${i}]`,
        )
        .join(";") +
      `;${cells.map((i) => `[c${i}]`).join("")}hstack=inputs=${frames},${CLEAR_HIDDEN}[out]`
    : "";
  const dir = mkdtempSync(join(tmpdir(), "pai-picture-"));
  try {
    writeFileSync(join(dir, "in.png"), png);
    const r = await run(
      "ffmpeg",
      [
        "-v",
        "error",
        "-nostdin",
        "-i",
        "in.png",
        ...(rebuild ? ["-filter_complex", filter, "-map", "[out]"] : ["-vf", `scale=${width}:${height}:flags=lanczos,${CLEAR_HIDDEN}`]),
        "-pix_fmt",
        "rgba",
        "-frames:v",
        "1",
        "-y",
        "out.png",
      ],
      { dir, net: false, timeoutMs: 30000 },
    );
    if (!r.ok) {
      log.info("picture", `a picture was kept at full size (${String(r.err || "the scaler did not run").slice(0, 120)})`);
      return png;
    }
    const out = readFileSync(join(dir, "out.png"));
    const got = pngSize(out);
    // Keep the result only when it is what was asked for and really smaller.
    return got && got.w === width && got.h === height && (rebuild || out.length < png.length) ? out : png;
  } catch (e: any) {
    log.info("picture", `a picture was kept at full size (${String(e?.message || e).slice(0, 120)})`);
    return png;
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
};
