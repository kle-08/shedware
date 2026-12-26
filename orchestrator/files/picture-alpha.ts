// Is a picture's background what was asked for? (issue #119)
//
// A picture an app shows is one of two kinds. A CUTOUT is a subject with nothing behind it (a character, an
// item, a tree): everything that is not the subject must be see-through, or the app shows it inside a
// rectangle. A FILL covers its whole frame (a tile of ground, a backdrop, a room): a see-through part is a
// hole in the scene. The image model is asked for one or the other, and does not always do it: an art style
// that speaks of paper made it paint a sheet of paper behind every cutout, and nothing looked.
//
// The server has no image library. `ffmpeg` reads the alpha channel when the machine has one, run in the cage
// with the network off (it parses bytes that came from outside), as files/picture-shrink.ts does. Without
// ffmpeg, without the cage, or when anything goes wrong, nothing is measured and the picture is kept as it is.
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { sandboxRun } from "../build/sandbox.mjs";

/** The alpha channel is looked at as a grid of this many cells a side, each the mean of its pixels. */
const GRID = 32;
/** A cell this see-through or more is clear (0 = fully see-through, 255 = solid). */
const CLEAR_MAX = 8;
/** A cutout's four corner cells must be at least this see-through: nearly nothing is painted there. */
export const CUTOUT_CORNER_MAX = 40;
/** …and at least this share of a cutout must be clear (an icon on its tile is the least: a few percent). */
export const CUTOUT_CLEAR_MIN = 0.02;
/** At most this share of a fill may be clear. */
export const FILL_CLEAR_MAX = 0.02;

export type PictureAlpha = {
  /** The share of the picture that is fully see-through, 0 to 1. */
  clear: number;
  /** The most solid of the four corners, 0 (see-through) to 255 (solid). */
  corner: number;
};

type Run = (cmd: string, args: string[], opts: { dir: string; net: boolean; timeoutMs: number }) => Promise<{ ok: boolean; err?: string }>;

/**
 * What a grid of alpha values says about a picture.
 * @param cells GRID × GRID values, row by row, 0 to 255
 */
export const alphaOfCells = (cells: Uint8Array | number[], side = GRID): PictureAlpha => {
  let clear = 0;
  for (const v of cells) if (v <= CLEAR_MAX) clear++;
  const at = (x: number, y: number) => Number(cells[y * side + x] ?? 255);
  return { clear: clear / (side * side), corner: Math.max(at(0, 0), at(side - 1, 0), at(0, side - 1), at(side - 1, side - 1)) };
};

/**
 * How see-through a picture is, or null when it could not be measured.
 * @param png the picture
 * @param run how a tool is run (the cage); a test passes its own
 */
export const pictureAlpha = async (png: Buffer, run: Run = sandboxRun as unknown as Run): Promise<PictureAlpha | null> => {
  const dir = mkdtempSync(join(tmpdir(), "pai-alpha-"));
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
        "-vf",
        `format=rgba,alphaextract,scale=${GRID}:${GRID}:flags=area`,
        "-f",
        "rawvideo",
        "-pix_fmt",
        "gray",
        "-frames:v",
        "1",
        "-y",
        "alpha.gray",
      ],
      { dir, net: false, timeoutMs: 30000 },
    );
    if (!r.ok) return null;
    const cells = readFileSync(join(dir, "alpha.gray"));
    return cells.length === GRID * GRID ? alphaOfCells(cells) : null;
  } catch {
    return null;
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
};

/**
 * What is wrong with a picture's background, in words, or "" when it is as asked.
 * @param fill  true: the picture was to cover its frame; false: a subject with nothing behind it
 * @param alpha what was measured
 */
export const backgroundProblem = (fill: boolean, alpha: PictureAlpha): string => {
  const pct = Math.round(alpha.clear * 100);
  if (fill) return alpha.clear > FILL_CLEAR_MAX ? `it was to cover its whole frame and ${pct}% of it is see-through` : "";
  if (alpha.corner > CUTOUT_CORNER_MAX || alpha.clear < CUTOUT_CLEAR_MIN)
    return `it was to be a subject with nothing behind it and a background was painted (${pct}% of it is see-through)`;
  return "";
};
