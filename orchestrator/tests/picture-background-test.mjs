// A picture's background is what was asked for (files/picture-alpha.ts, build/pictures.ts, issue #119): a
// cutout has nothing behind its subject, a fill covers its frame; what the image model returns is measured, a
// wrong one is drawn once more, and one that stays wrong is named.   node tests/picture-background-test.mjs
import "./test-env.mjs";
import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { deflateSync } from "node:zlib";

const { alphaOfCells, backgroundProblem, pictureAlpha } = await import("../files/picture-alpha.ts");
const { createPictureOrders, picturePrompt, readPictureList } = await import("../build/pictures.ts");
const { paths } = await import("../config/paths.ts");

let pass = 0,
  fail = 0;
const ok = (c, m, extra = "") => {
  console.log(`${c ? "ok  " : "FAIL"}  ${m}${c || !extra ? "" : "  — " + extra}`);
  c ? pass++ : fail++;
};

// --- what the numbers mean. The values are the ones measured on real pictures of the owner's trial game. ---
ok(backgroundProblem(false, { clear: 0.64, corner: 0 }) === "", "a cutout with clear corners and a see-through background is as asked");
ok(
  backgroundProblem(false, { clear: 0.03, corner: 0 }) === "",
  "…and so is an icon that nearly fills its square (3% clear, clear corners)",
);
ok(
  /background was painted \(0%/.test(backgroundProblem(false, { clear: 0, corner: 246 })),
  "a cutout on a sheet of paper (0% clear, corner 246) is named",
);
ok(
  /background was painted/.test(backgroundProblem(false, { clear: 0.3, corner: 149 })),
  "…and one whose corners are painted, whatever is clear elsewhere",
);
ok(
  backgroundProblem(true, { clear: 0, corner: 255 }) === "" && backgroundProblem(true, { clear: 0.01, corner: 250 }) === "",
  "a fill that covers its frame is as asked",
);
ok(/cover its whole frame and 44%/.test(backgroundProblem(true, { clear: 0.44, corner: 0 })), "a fill with holes (44% clear) is named");

// --- the grid of alpha values ---
{
  const cells = new Uint8Array(32 * 32).fill(255);
  for (let i = 0; i < 32 * 8; i++) cells[i] = 0; // the top quarter clear
  const a = alphaOfCells(cells);
  ok(a.clear === 0.25 && a.corner === 255, "the clear share and the most solid corner are read from the grid", JSON.stringify(a));
  ok(
    alphaOfCells(new Uint8Array(32 * 32)).corner === 0 && alphaOfCells(new Uint8Array(32 * 32)).clear === 1,
    "an empty picture is all clear",
  );
}

// --- measured from a real PNG, by ffmpeg, when the machine has one ---
const png = (w, h, alphaAt) => {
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
  const rows = Buffer.alloc(h * (1 + w * 4));
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) rows.set([200, 180, 150, alphaAt(x, y)], y * (1 + w * 4) + 1 + x * 4);
  return Buffer.concat([
    Buffer.from("89504e470d0a1a0a", "hex"),
    chunk("IHDR", head),
    chunk("IDAT", deflateSync(rows)),
    chunk("IEND", Buffer.alloc(0)),
  ]);
};
const hasFfmpeg = spawnSync("ffmpeg", ["-version"]).status === 0;
if (hasFfmpeg) {
  // The tool run directly here (the cage is tested elsewhere): the same arguments, in the folder given.
  const run = async (cmd, args, { dir }) => ({ ok: spawnSync(cmd, args, { cwd: dir }).status === 0 });
  const cutout = await pictureAlpha(
    png(64, 64, (x, y) => (x > 16 && x < 48 && y > 16 && y < 48 ? 255 : 0)),
    run,
  );
  ok(
    cutout && cutout.corner === 0 && cutout.clear > 0.6 && backgroundProblem(false, cutout) === "",
    "a real cutout measures as one",
    JSON.stringify(cutout),
  );
  const paper = await pictureAlpha(
    png(64, 64, () => 246),
    run,
  );
  ok(
    paper && paper.clear === 0 && paper.corner > 240 && backgroundProblem(false, paper) !== "",
    "a real picture painted to its edges measures as painted",
    JSON.stringify(paper),
  );
  ok(backgroundProblem(true, paper) === "", "…which is right for a fill");
  const broken = await pictureAlpha(Buffer.from("not a picture"), run);
  ok(broken === null, "what cannot be read is not measured");
} else console.log("skip  the measurement from a PNG (no ffmpeg on this machine)");
ok((await pictureAlpha(Buffer.from("x"), async () => ({ ok: false }))) === null, "with no tool to measure with, nothing is measured");

// --- the list: a picture says which kind it is ---
{
  const dir = mkdtempSync(join(tmpdir(), "pai-picture-bg-"));
  const write = (list) => writeFileSync(join(dir, "pictures.json"), JSON.stringify(list));
  write({
    style: "ink",
    pictures: [
      { name: "bong", shows: "a panda" },
      { name: "hills", shows: "far hills", fill: true },
    ],
  });
  const list = readPictureList(dir);
  ok(
    list.pictures[0].fill === undefined && list.pictures[1].fill === true,
    "a picture is a cutout unless it says fill",
    JSON.stringify(list.pictures),
  );
  write({ pictures: [{ name: "hills", shows: "far hills", fill: "yes" }] });
  ok(/fill = "yes"/.test(readPictureList(dir).error || ""), "a fill that is not true or false is refused, with what it means");
  rmSync(dir, { recursive: true, force: true });
}

// --- the words the image model gets ---
{
  const cut = picturePrompt("ink", { name: "bong", shows: "a panda", frames: 1 }, false).prompt;
  const fill = picturePrompt("ink", { name: "hills", shows: "far hills", frames: 1, fill: true }, false).prompt;
  ok(
    /fully transparent background/.test(cut) && /No ground, no shadow/.test(cut),
    "a cutout is asked for alone on a transparent background",
  );
  ok(
    /covers the whole frame/.test(fill) && /nothing transparent/.test(fill) && !/No ground/.test(fill) && !/margin, centred/.test(fill),
    "a fill is asked to cover its frame, and is not told to leave out the ground",
  );
  ok(!/IMPORTANT/.test(cut) && !/IMPORTANT/.test(fill), "the first request does not speak of an earlier attempt");
  ok(
    /IMPORTANT: the last attempt painted a background/.test(
      picturePrompt("ink", { name: "b", shows: "x", frames: 1 }, false, undefined, true).prompt,
    ),
    "a second request for a cutout says what went wrong",
  );
  ok(
    /IMPORTANT: the last attempt left parts of the frame transparent/.test(
      picturePrompt("ink", { name: "b", shows: "x", frames: 1, fill: true }, false, undefined, true).prompt,
    ),
    "…and so does one for a fill",
  );
}

// --- one more try, then named ---
{
  const dir = mkdtempSync(join(tmpdir(), "pai-picture-bg-"));
  const run = async (pictures, answers) => {
    writeFileSync(join(dir, "pictures.json"), JSON.stringify({ style: "ink on paper", pictures }));
    const asked = [];
    const store = new Map();
    const orders = createPictureOrders({
      maker: {
        make: async (ask) => {
          asked.push(ask);
          return { ok: true, png: Buffer.from(`${ask.purpose}#${asked.filter((a) => a.purpose === ask.purpose).length}`) };
        },
      },
      appPictures: {
        // The real store makes the app's picture folder; the take of each picture is noted beside them.
        store: (app, name, png) => {
          mkdirSync(paths.registry(app, "pictures"), { recursive: true });
          store.set(name, png.toString());
          return { ok: true };
        },
        read: () => null,
      },
      // The stand-in pictures are their own name and try number: the answer for each is looked up.
      alpha: async (png) => answers[png.toString()] ?? null,
    });
    const out = await orders.fulfil("bg-test-" + Math.random().toString(36).slice(2, 8), dir);
    return { out, asked, store };
  };
  const CLEAR = { clear: 0.6, corner: 0 },
    PAPER = { clear: 0, corner: 246 };

  let r = await run([{ name: "lamp", shows: "a stone lamp" }], { "lamp#1": CLEAR });
  ok(
    r.asked.length === 1 && r.asked[0].background === "transparent" && !r.out.flawed,
    "a cutout that comes back clear is asked for once, with a transparent background",
  );

  r = await run([{ name: "lamp", shows: "a stone lamp" }], { "lamp#1": PAPER, "lamp#2": CLEAR });
  ok(
    r.asked.length === 2 && /IMPORTANT/.test(r.asked[1].prompt) && !/IMPORTANT/.test(r.asked[0].prompt),
    "a cutout that comes back on paper is drawn once more, told what went wrong",
  );
  ok(
    r.store.get("lamp") === "lamp#2" && r.out.made.join() === "lamp" && !r.out.flawed,
    "the second try, which is right, is the one kept",
    JSON.stringify(r.out),
  );

  r = await run([{ name: "lamp", shows: "a stone lamp" }], { "lamp#1": PAPER, "lamp#2": PAPER });
  ok(r.asked.length === 2, "a picture is drawn again once, not more");
  ok(
    r.store.get("lamp") === "lamp#1" &&
      r.out.made.join() === "lamp" &&
      r.out.flawed?.[0]?.name === "lamp" &&
      /background was painted/.test(r.out.flawed[0].flaw),
    "one that stays wrong is kept (it was paid for) and named with what is wrong",
    JSON.stringify(r.out),
  );

  r = await run([{ name: "hills", shows: "far hills", fill: true }], { "hills#1": PAPER });
  ok(
    r.asked.length === 1 && r.asked[0].background === "opaque" && !r.out.flawed,
    "a fill is asked for with a solid background, and one that covers its frame is right",
  );

  r = await run([{ name: "hills", shows: "far hills", fill: true }], { "hills#1": { clear: 0.4, corner: 0 }, "hills#2": PAPER });
  ok(r.asked.length === 2 && r.store.get("hills") === "hills#2" && !r.out.flawed, "a fill with holes is drawn once more");

  r = await run([{ name: "lamp", shows: "a stone lamp" }], {});
  ok(
    r.asked.length === 1 && !r.out.flawed && r.out.made.join() === "lamp",
    "where nothing can be measured, the picture is kept as it came and nothing is said",
  );
  rmSync(dir, { recursive: true, force: true });
}

console.log(`\n${pass}/${pass + fail} checks passed`);
process.exit(fail ? 1 : 0);
