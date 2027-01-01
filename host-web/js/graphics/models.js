// The models a graphics app is handed (graphics/launch.js): files that came with the app, in its models/
// folder, as bytes for three.js's GLTFLoader. How many, how large, how much in all. No DOM here, so the rules
// can be tested outside a browser (e2e/graphics-pure-test.mjs).

/** The folder of an app's bundle its models are in, and what each file is called there: <name>.glb. */
export const MODEL_DIR = "models/";
export const MODEL_EXT = ".glb";
/** The most models one run of an app is read for (the worker counts the same; this is the shell's own count). */
export const MODEL_ASKS_MAX = 64;
/** The most one model file may weigh. A character with its animations is 3 to 4 MB; a prop is a few KB. */
export const MODEL_FILE_MAX = 16 * 1024 * 1024;
/** The most bytes of models the shell reads for one run of an app, handed over or not. The room above one set of files is for asking again. */
export const MODEL_BYTES_BUDGET = 128 * 1024 * 1024;
/** A request for a model that has had no answer at all after this long is given up. */
export const MODEL_ANSWER_MS = 15000;
/** …and one that was answered has this long for the whole file to arrive. */
export const MODEL_READ_MS = 60000;
/**
 * After a request that had no answer in that time, the next ones are not tried for this long (as for
 * pictures): models are read one at a time, and a server that does not answer would be waited for once a
 * model. Only for that: a file that is not there, or one that stopped half way, says nothing about the next.
 */
export const MODEL_DOWN_MS = 30000;

/**
 * The bytes of a body, read piece by piece and given up as soon as there are more than `max`: a server need
 * not say how long a file is, and one that is too large must not be read to its end first.
 * @param {{read: () => Promise<{done: boolean, value?: Uint8Array}>, cancel: () => Promise<void>}} reader a body's reader
 * @param {number} max
 * @returns {Promise<{bytes: ArrayBuffer | null, read: number}>} the whole body, or null when it is longer than `max`; and how many bytes were taken
 */
export const readCapped = async (reader, max) => {
  const parts = [];
  let read = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    read += value.byteLength;
    if (read > max) {
      await reader.cancel().catch(() => {}); // (already closed: nothing to stop)
      return { bytes: null, read };
    }
    parts.push(value);
  }
  const all = new Uint8Array(read);
  let at = 0;
  for (const p of parts) {
    all.set(p, at);
    at += p.byteLength;
  }
  return { bytes: all.buffer, read };
};

/**
 * Why these bytes are not handed over as a model, or "": a binary glTF file (version 2) of the size its own
 * header says, within what one file may weigh and what is left of the run's budget. Nothing in it is read
 * here: the app's own code parses it, in its worker.
 * @param {ArrayBuffer} bytes the whole file
 * @param {number} left bytes of the budget still free
 * @returns {string}
 */
export const modelProblem = (bytes, left) => {
  const size = bytes ? bytes.byteLength : 0;
  if (size < 20) return "not a model file";
  if (size > MODEL_FILE_MAX) return "larger than one model may be";
  if (size > left) return "over what one run is given";
  const head = new DataView(bytes, 0, 12);
  if (head.getUint32(0, true) !== 0x46546c67 || head.getUint32(4, true) !== 2) return "not a binary glTF 2 file";
  if (head.getUint32(8, true) !== size) return "not the size its header says";
  return "";
};
