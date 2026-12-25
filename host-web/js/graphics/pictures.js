// The pictures a graphics app is handed (graphics/launch.js): how many, how large, how much in all. No DOM
// here, so the rules can be tested outside a browser (e2e/graphics-pure-test.mjs).

/** The most pictures one run of an app is read for (the worker counts the same; this is the shell's own count). */
export const PICTURE_ASKS_MAX = 256;
/** The most pixels a picture may have, as it is stored (a 1K sheet is 1024 by 1024). */
export const PICTURE_PIXELS_MAX = 4096 * 4096;
/**
 * The most memory, in bytes of decoded pixels, one run of an app is handed as bitmaps. An app has at most 64
 * pictures of about 4 MB each when decoded; the room above that is for asking again (another size after a
 * resize). Without it an app could have the SHELL decode without end: a count of requests bounds nothing when
 * each may be 64 MB.
 */
export const PICTURE_BYTES_BUDGET = 512 * 1024 * 1024;

/**
 * The width and height a PNG says it has (its header), or null when the bytes are not a PNG.
 * @param {ArrayBuffer} head at least the file's first 24 bytes
 * @returns {{width: number, height: number} | null}
 */
export const pngSize = (head) => {
  const b = new DataView(head);
  if (b.byteLength < 24 || b.getUint32(0) !== 0x89504e47 || b.getUint32(4) !== 0x0d0a1a0a || b.getUint32(12) !== 0x49484452) return null;
  return { width: b.getUint32(16), height: b.getUint32(20) };
};

/**
 * The size a picture is handed over at: its own, or narrower when the app asked for a width; never wider than
 * it is (a request for 4096 on a picture of 512 used to be scaled UP eight times), and null when that would
 * take more than is left of the run's budget.
 * @param {{width: number, height: number}} own the picture's size as stored
 * @param {number} asked the width the app asked for (0: its own)
 * @param {number} left bytes of the budget still free
 * @returns {{width: number, height: number, bytes: number} | null}
 */
export const pictureFit = (own, asked, left) => {
  if (!own || own.width < 1 || own.height < 1 || own.width * own.height > PICTURE_PIXELS_MAX) return null;
  const width = Math.max(1, Math.min(own.width, Math.round(asked) || own.width));
  const height = Math.max(1, Math.round((own.height * width) / own.width));
  const bytes = width * height * 4;
  return bytes <= left ? { width, height, bytes } : null;
};

/** A picture that has not been read after this long is given up: the app is told there is none. */
export const PICTURE_READ_MS = 15000;
/**
 * After a picture could not be read at all (no answer in time, no connection), the next ones are not tried for
 * this long: they are answered "none" at once. Pictures are read one at a time, so without this a game of
 * forty pictures waited forty times for a connection that was down before it learned it had no pictures.
 */
export const PICTURE_DOWN_MS = 30000;
