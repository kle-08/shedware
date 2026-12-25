// A graphics app draws with a picture of its own (env.picture, js/graphics/): the worker asks by name, the
// shell reads the file and hands over a bitmap. Run through the tool the build uses (graphics-render.mjs), once
// with a folder of pictures and once without, as in the build's check where the pictures are not made yet:
// the app must start and draw both times. Also the rule for the message a frame sends to ask. Needs Chrome.
import { graphicsRefusal } from "../js/bridge-guard.js";
import { spawnSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { crc32, deflateSync } from "node:zlib";

const HERE = fileURLToPath(new URL(".", import.meta.url));
let pass = 0,
  fail = 0;
const ok = (c, m, extra = "") => {
  console.log(`${c ? "ok  " : "FAIL"}  ${m}${c || !extra ? "" : "  — " + extra}`);
  c ? pass++ : fail++;
};

/**
 * A PNG of w by h pixels: the left half one colour, the right half another (a sheet of two frames); the top
 * half as given, the bottom half at half the brightness, so a picture shown upside down can be told.
 */
const png = (w, h, left, right) => {
  const chunk = (type, data) => {
    const body = Buffer.concat([Buffer.from(type), data]);
    const len = Buffer.alloc(4);
    len.writeUInt32BE(data.length);
    const crc = Buffer.alloc(4);
    crc.writeUInt32BE(crc32(body) >>> 0);
    return Buffer.concat([len, body, crc]);
  };
  const head = Buffer.alloc(13);
  head.writeUInt32BE(w, 0);
  head.writeUInt32BE(h, 4);
  head.set([8, 6, 0, 0, 0], 8); // 8 bits, RGBA
  const rows = [];
  for (let y = 0; y < h; y++) {
    const row = Buffer.alloc(1 + w * 4);
    for (let x = 0; x < w; x++) row.set([...(x < w / 2 ? left : right).map((c) => (y < h / 2 ? c : c >> 1)), 255], 1 + x * 4);
    rows.push(row);
  }
  return Buffer.concat([
    Buffer.from("89504e470d0a1a0a", "hex"),
    chunk("IHDR", head),
    chunk("IDAT", deflateSync(Buffer.concat(rows))),
    chunk("IEND", Buffer.alloc(0)),
  ]);
};

const dir = mkdtempSync(join(tmpdir(), "pai-gfx-pictures-"));
writeFileSync(join(dir, "sheet.png"), png(64, 32, [220, 40, 40], [40, 90, 220]));
const run = (withPictures, seconds = "4") => {
  const out = spawnSync(
    process.execPath,
    [
      HERE + "graphics-render.mjs",
      HERE + "fixtures/graphics/pictures",
      seconds,
      "-",
      ...(withPictures === "hang" ? ["hang"] : withPictures ? [dir] : []),
    ],
    {
      encoding: "utf8",
      timeout: 120000,
    },
  );
  try {
    return JSON.parse(String(out.stdout).trim().split("\n").pop());
  } catch {
    return { ran: false, error: String(out.stderr || out.stdout).slice(-300) };
  }
};

try {
  const r = run(true);
  const logs = (r.logs || []).join(" | ");
  ok(r.ran && r.launched && (r.errors || []).length === 0, "an app that asks for its pictures starts", JSON.stringify(r).slice(0, 300));
  ok(/sheet: 64x32/.test(logs), "a picture of the app arrives as a bitmap of its own size", logs);
  ok(/sheet at width 32: 32x16/.test(logs), "asked for at a width, it arrives scaled to it", logs);
  ok(/sheet at width 4096: 64x32/.test(logs), "asked for wider than it is, it arrives at its own size: never scaled up", logs);
  ok(/80 asked at once: 80 arrived/.test(logs), "eighty requests posted at once all arrive: none is dropped on the way", logs);
  ok(/missing: null/.test(logs), "a picture the app does not have is null, not an error", logs);
  ok(/a name that is not a name: null/.test(logs), "what is not a picture name is answered null and never looked up", logs);
  ok(!r.blank && r.colours >= 3, "the picture is drawn: its two colours and the background are on screen", String(r.colours));
  const seen =
    /upper left (\d+),(\d+),(\d+) lower left (\d+),(\d+),(\d+) upper right (\d+),(\d+),(\d+)/.exec(logs)?.slice(1).map(Number) || [];
  const [ulr, , , llr, , , , , urb] = seen;
  ok(
    seen.length === 9 && ulr > 180 && llr > 60 && llr < 150 && urb > 180,
    "it is the right way up and the right way round: the top row on top, the left frame on the left",
    logs,
  );

  const comp = /composed upper left (\d+),\d+,\d+ lower left (\d+),\d+,\d+/.exec(logs)?.slice(1).map(Number) || [];
  ok(
    comp.length === 2 && comp[0] > 180 && comp[1] > 60 && comp[1] < 150,
    "drawn onto a canvas first, the way the guide says, it is the right way up too",
    logs.slice(-160),
  );

  const none = run(false);
  const nlogs = (none.logs || []).join(" | ");
  ok(
    none.ran && none.launched && (none.errors || []).length === 0,
    "where there are no pictures (the build's check) the app still starts",
    JSON.stringify(none).slice(0, 300),
  );
  ok(/sheet: null/.test(nlogs) && !none.blank, "…is told each one is missing, and draws its stand-in", nlogs);

  // The orchestrator cannot be reached and the connection fails slowly: a request for a picture is never
  // answered. Pictures are read one at a time, so every one in the line used to wait its turn for a failure;
  // the app asks for 84 here. It must learn within one picture's time that it has none.
  const t0 = Date.now();
  const down = run("hang", "30");
  const took = Math.round((Date.now() - t0) / 1000);
  const dlogs = (down.logs || []).join(" | ");
  ok(
    down.ran && down.launched && /sheet: null/.test(dlogs) && /80 asked at once: 0 arrived/.test(dlogs),
    "when no picture can be read, the app is told so for every one and still starts",
    JSON.stringify(down).slice(0, 300),
  );
  ok(
    down.waited <= 32 && took < 60,
    "…after the time one picture may take, not that time for each",
    `waited ${down.waited}s, ${took}s in all`,
  );

  // The message a graphics frame sends to ask for a picture.
  const m = { capabilities: { storage: "own" } };
  ok(graphicsRefusal(m, { type: "gfx-picture", id: 1, name: "hero-idle" }) === null, "a graphics frame may ask for a picture by name");
  ok(graphicsRefusal(m, { type: "gfx-picture", id: 1, name: "hero", width: 256 }) === null, "…and say how wide it draws it");
  for (const [bad, why] of [
    [{ type: "gfx-picture", id: 1, name: "../secret" }, "a path"],
    [{ type: "gfx-picture", id: 1, name: "https://example.com/x.png" }, "an address"],
    [{ type: "gfx-picture", id: 1, name: "Hero" }, "a capital"],
    [{ type: "gfx-picture", id: 1, name: "a".repeat(41) }, "a long name"],
    [{ type: "gfx-picture", id: 1 }, "no name"],
    [{ type: "gfx-picture", id: "x", name: "hero" }, "an id that is not a number"],
    [{ type: "gfx-picture", id: 1, name: "hero", width: 99999 }, "a width out of range"],
  ])
    ok(graphicsRefusal(m, bad) !== null, `a request with ${why} is refused`);
  ok(graphicsRefusal(m, { type: "picture-url", name: "hero" }) !== null, "a graphics frame still may not ask for a picture's address");
} finally {
  rmSync(dir, { recursive: true, force: true });
}
console.log(`\n${pass}/${pass + fail} checks passed`);
process.exit(fail ? 1 : 0);
