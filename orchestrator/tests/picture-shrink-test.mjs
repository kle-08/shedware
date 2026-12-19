// A picture is scaled to the size it is shown at before it is kept (files/picture-shrink.ts). The scaler is a
// stand-in here; one check runs the real one in the cage when this machine has ffmpeg and a cage.
import "./test-env.mjs"; // FIRST: throwaway folders + the write guard
import { spawnSync } from "node:child_process";
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { deflateSync } from "node:zlib";
import { isFrameRow, pngSize, shrinkPicture, SHEET_HEIGHT, SINGLE_HEIGHT } from "../files/picture-shrink.ts";

const results = [];
const check = (name, cond, extra = "") => {
  results.push(!!cond);
  console.log(`${cond ? "ok  " : "FAIL"}  ${name}${cond || !extra ? "" : "  — " + extra}`);
};

/** A real PNG of one colour with an alpha channel, w x h. */
const png = (w, h) => {
  const crcTable = Array.from({ length: 256 }, (_, n) => {
    let c = n;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    return c >>> 0;
  });
  const crc = (buf) => {
    let c = 0xffffffff;
    for (const b of buf) c = crcTable[(c ^ b) & 0xff] ^ (c >>> 8);
    return (c ^ 0xffffffff) >>> 0;
  };
  const chunk = (type, data) => {
    const len = Buffer.alloc(4);
    len.writeUInt32BE(data.length);
    const body = Buffer.concat([Buffer.from(type), data]);
    const sum = Buffer.alloc(4);
    sum.writeUInt32BE(crc(body));
    return Buffer.concat([len, body, sum]);
  };
  const head = Buffer.alloc(13);
  head.writeUInt32BE(w, 0);
  head.writeUInt32BE(h, 4);
  head.set([8, 6, 0, 0, 0], 8); // 8 bits, RGBA
  const row = Buffer.concat([Buffer.from([0]), Buffer.alloc(w * 4, 0x80)]);
  const raw = Buffer.concat(Array.from({ length: h }, () => row));
  return Buffer.concat([
    Buffer.from("89504e470d0a1a0a", "hex"),
    chunk("IHDR", head),
    chunk("IDAT", deflateSync(raw)),
    chunk("IEND", Buffer.alloc(0)),
  ]);
};

check(
  "the size of a PNG is read from its header",
  JSON.stringify(pngSize(png(40, 10))) === '{"w":40,"h":10}' && pngSize(Buffer.from("not a png at all, just some text")) === null,
);

check(
  "a sheet is a row of frames when each frame is about as wide as it is high",
  isFrameRow({ w: 1536, h: 384 }, 4) && !isFrameRow({ w: 1536, h: 512 }, 4) && !isFrameRow({ w: 1536, h: 1024 }, 8) && !isFrameRow(null, 4),
);

// A stand-in scaler: writes a PNG of the size the command asked for.
const asked = [];
const fake =
  (answer = "scaled") =>
  async (cmd, args, opts) => {
    asked.push({ cmd, args, opts });
    if (answer === "fails") return { ok: false, err: "ffmpeg: not found" };
    const text = args.join(" ");
    // A rebuilt sheet: N squares side by side. Otherwise one scale to the size asked.
    const cells = /hstack=inputs=(\d+)/.exec(text);
    const [sw, sh] = /scale=(\d+):(\d+)/.exec(text).slice(1).map(Number);
    const [w, h] = cells ? [sw * Number(cells[1]), sh] : [sw, sh];
    writeFileSync(join(opts.dir, "out.png"), answer === "wrong-size" ? png(w + 1, h) : png(w, h));
    return { ok: true };
  };

const big = png(2048, 512); // a row of four frames, as the model returns it
const sheet = await shrinkPicture(big, 4, fake());
check(
  "a row of frames is scaled to the sheet height",
  JSON.stringify(pngSize(sheet)) === `{"w":${SHEET_HEIGHT * 4},"h":${SHEET_HEIGHT}}`,
  JSON.stringify(pngSize(sheet)),
);
check("…in the cage, with the network off", asked[0].cmd === "ffmpeg" && asked[0].opts.net === false && asked[0].args.includes("in.png"));
const odd = await shrinkPicture(png(2000, 500), 8, fake());
check(
  "every frame keeps the same whole number of pixels",
  pngSize(odd).w % 8 === 0 && pngSize(odd).h === SHEET_HEIGHT,
  JSON.stringify(pngSize(odd)),
);
const single = await shrinkPicture(png(1024, 1024), 1, fake());
check("a single picture is scaled to its own height", JSON.stringify(pngSize(single)) === `{"w":${SINGLE_HEIGHT},"h":${SINGLE_HEIGHT}}`);
const before = asked.length;
const small = png(256, 256);
check(
  "a picture that is already small is left as it is, and nothing is run",
  (await shrinkPicture(small, 1, fake())).equals(small) && asked.length === before,
);
// A provider that cannot make a wide picture: four frames at 3:1 (each taller than wide), eight in two rows.
{
  const from = asked.length;
  const tall = await shrinkPicture(png(1536, 512), 4, fake());
  const cmd = asked[from].args.join(" ");
  check(
    "a row of frames that are taller than wide is rebuilt into one row of squares",
    JSON.stringify(pngSize(tall)) === JSON.stringify({ w: SHEET_HEIGHT * 4, h: SHEET_HEIGHT }) &&
      /crop=384:512:0:0/.test(cmd) &&
      /crop=384:512:1152:0/.test(cmd) &&
      /hstack=inputs=4/.test(cmd),
    cmd.slice(0, 200),
  );
  const grid = await shrinkPicture(png(1536, 1024), 8, fake(), 2);
  const cmd2 = asked.at(-1).args.join(" ");
  check(
    "eight frames made as two rows of four become one row of eight, top row first",
    JSON.stringify(pngSize(grid)) === JSON.stringify({ w: SHEET_HEIGHT * 8, h: SHEET_HEIGHT }) &&
      /\[s3\]crop=384:512:1152:0/.test(cmd2) &&
      /\[s4\]crop=384:512:0:512/.test(cmd2),
  );
  const small = png(768, 256);
  check(
    "…also when the sheet is already small (its shape is still wrong)",
    pngSize(await shrinkPicture(small, 4, fake())).w === SHEET_HEIGHT * 4,
  );
  check(
    "when it cannot be rebuilt it comes back as it was, for the caller to refuse",
    (await shrinkPicture(png(1536, 512), 4, fake("fails"))).length === png(1536, 512).length,
  );
}
check("when the scaler is not there the picture is kept as it came", (await shrinkPicture(big, 4, fake("fails"))).equals(big));
check("a result of the wrong size is not kept", (await shrinkPicture(big, 4, fake("wrong-size"))).equals(big));
const text = Buffer.from("this is not a picture, it is a longer piece of text");
check("something that is not a PNG is handed back untouched", (await shrinkPicture(text, 1, fake())).equals(text));

// The real scaler, when this machine has one: a real sheet comes out smaller, same shape, alpha kept.
if (spawnSync("ffmpeg", ["-version"]).status === 0) {
  const real = await shrinkPicture(big, 4);
  if (real.equals(big)) console.log("skip  the real scaler did not run here (no cage?): the picture was kept as it came");
  else {
    const kept = join(process.env.PAI_REGISTRY_DIR, "shrunk.png");
    writeFileSync(kept, real);
    const probe = spawnSync(
      "ffprobe",
      ["-v", "error", "-select_streams", "v:0", "-show_entries", "stream=width,height,pix_fmt", "-of", "csv=p=0", kept],
      { encoding: "utf8" },
    );
    check(
      "the real scaler gives a smaller picture of the asked size, with its alpha channel",
      probe.stdout.trim() === `${SHEET_HEIGHT * 4},${SHEET_HEIGHT},rgba` && real.length < big.length,
      probe.stdout.trim(),
    );
    void readFileSync;
  }
} else console.log("skip  no ffmpeg on this machine: the real scaler was not run");

const failed = results.filter((r) => !r).length;
console.log(`\n${results.length - failed}/${results.length} checks passed`);
process.exit(failed ? 1 : 0);
