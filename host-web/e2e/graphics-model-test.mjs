// A graphics app shows a model that came with it (env.model, js/graphics/): the worker asks by name, the shell
// reads models/<name>.glb of the app's own bundle and hands over the bytes, and the app reads them with
// three.js's GLTFLoader. Run through the tool the build uses (graphics-render.mjs), once with models and once
// without: the app must start and draw both times. Also the rule for the message a frame sends to ask. Needs
// Chrome.
import { graphicsRefusal } from "../js/bridge-guard.js";
import { MODEL_FILE_MAX } from "../js/graphics/models.js";
import { spawnSync } from "node:child_process";
import { cpSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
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

/** A PNG of w by h pixels in one colour. */
const png = (w, h, rgb) => {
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
  const row = Buffer.concat([Buffer.from([0]), Buffer.concat(Array.from({ length: w }, () => Buffer.from([...rgb, 255])))]);
  return Buffer.concat([
    Buffer.from("89504e470d0a1a0a", "hex"),
    chunk("IHDR", head),
    chunk("IDAT", deflateSync(Buffer.concat(Array.from({ length: h }, () => row)))),
    chunk("IEND", Buffer.alloc(0)),
  ]);
};

/** A binary glTF file: its JSON part and its binary part, each padded to four bytes, under a header. */
const glb = (json, bin) => {
  const pad = (b, fill) => Buffer.concat([b, Buffer.alloc((4 - (b.length % 4)) % 4, fill)]);
  const j = pad(Buffer.from(JSON.stringify(json)), 0x20);
  const b = pad(bin, 0);
  const head = Buffer.alloc(12);
  head.writeUInt32LE(0x46546c67, 0);
  head.writeUInt32LE(2, 4);
  head.writeUInt32LE(12 + 8 + j.length + 8 + b.length, 8);
  const chunkHead = (len, type) => {
    const h = Buffer.alloc(8);
    h.writeUInt32LE(len, 0);
    h.writeUInt32LE(type, 4);
    return h;
  };
  return Buffer.concat([head, chunkHead(j.length, 0x4e4f534a), j, chunkHead(b.length, 0x004e4942), b]);
};

/**
 * A model as a game's would be: one flat board of two triangles with a picture on it (the picture is inside
 * the file), and an animation that moves the board one unit to the right in a second.
 */
const board = () => {
  const f32 = (a) => Buffer.from(new Float32Array(a).buffer);
  const parts = [
    f32([-0.5, -0.5, 0, 0.5, -0.5, 0, 0.5, 0.5, 0, -0.5, 0.5, 0]), // positions
    f32([0, 1, 1, 1, 1, 0, 0, 0]), // where the picture lies on it
    Buffer.from(new Uint16Array([0, 1, 2, 0, 2, 3]).buffer), // two triangles
    f32([0, 1]), // the animation's times
    f32([0, 0, 0, 1, 0, 0]), // …and where the board is at each
    png(8, 8, [220, 40, 40]),
  ];
  const views = [];
  let at = 0;
  for (const p of parts) {
    views.push({ buffer: 0, byteOffset: at, byteLength: p.length });
    at += p.length + ((4 - (p.length % 4)) % 4);
  }
  const bin = Buffer.concat(parts.map((p) => Buffer.concat([p, Buffer.alloc((4 - (p.length % 4)) % 4)])));
  return glb(
    {
      asset: { version: "2.0" },
      scene: 0,
      scenes: [{ nodes: [0] }],
      nodes: [{ mesh: 0, name: "board" }],
      meshes: [{ primitives: [{ attributes: { POSITION: 0, TEXCOORD_0: 1 }, indices: 2, material: 0 }] }],
      materials: [
        {
          pbrMetallicRoughness: { baseColorTexture: { index: 0 }, metallicFactor: 0, roughnessFactor: 1 },
          emissiveFactor: [1, 1, 1],
          emissiveTexture: { index: 0 },
        },
      ],
      textures: [{ source: 0 }],
      images: [{ bufferView: 5, mimeType: "image/png" }],
      animations: [
        {
          samplers: [{ input: 3, output: 4, interpolation: "LINEAR" }],
          channels: [{ sampler: 0, target: { node: 0, path: "translation" } }],
        },
      ],
      accessors: [
        { bufferView: 0, componentType: 5126, count: 4, type: "VEC3", min: [-0.5, -0.5, 0], max: [0.5, 0.5, 0] },
        { bufferView: 1, componentType: 5126, count: 4, type: "VEC2" },
        { bufferView: 2, componentType: 5123, count: 6, type: "SCALAR" },
        { bufferView: 3, componentType: 5126, count: 2, type: "SCALAR", min: [0], max: [1] },
        { bufferView: 4, componentType: 5126, count: 2, type: "VEC3" },
      ],
      bufferViews: views,
      buffers: [{ byteLength: bin.length }],
    },
    bin,
  );
};

const dir = mkdtempSync(join(tmpdir(), "pai-gfx-models-"));
const bare = mkdtempSync(join(tmpdir(), "pai-gfx-models-bare-"));
for (const d of [dir, bare]) cpSync(HERE + "fixtures/graphics/models/app.mjs", join(d, "app.mjs"));
const file = board();
mkdirSync(join(dir, "models"));
writeFileSync(join(dir, "models", "board.glb"), file);
writeFileSync(join(dir, "models", "fake.glb"), "export const secret = 1; // not a model: a text file with a model's name\n");
// Larger than one model may be, with a header that is otherwise right.
const huge = Buffer.alloc(MODEL_FILE_MAX + 4096);
file.copy(huge, 0, 0, 12);
huge.writeUInt32LE(huge.length, 8);
writeFileSync(join(dir, "models", "huge.glb"), huge);

const run = (from, userAgent = "") => {
  const out = spawnSync(process.execPath, [HERE + "graphics-render.mjs", from, "6"], {
    encoding: "utf8",
    timeout: 120000,
    env: { ...process.env, ...(userAgent ? { PAI_RENDER_UA: userAgent } : {}) },
  });
  try {
    return JSON.parse(String(out.stdout).trim().split("\n").pop());
  } catch {
    return { ran: false, error: String(out.stderr || out.stdout).slice(-300) };
  }
};

try {
  const r = run(dir);
  const logs = (r.logs || []).join(" | ");
  ok(r.ran && r.launched && (r.errors || []).length === 0, "an app that asks for its models starts", JSON.stringify(r).slice(0, 400));
  ok(logs.includes(`board: ${file.length} bytes`), "a model that came with the app arrives as its file's bytes", logs);
  ok(/20 asked at once: 20 arrived/.test(logs), "twenty requests posted at once all arrive: none is dropped on the way", logs);
  ok(/missing: null/.test(logs), "a model the app does not have is null, not an error", logs);
  ok(/a name that is not a name: null/.test(logs), "what is not a model name is answered null and never looked up", logs);
  ok(/not a model file: null/.test(logs), "a file that is not a binary glTF file is not handed over", logs);
  ok(/larger than a model may be: null/.test(logs), "nor is one larger than a model may be", logs);
  ok(
    /read: meshes 1, picture ImageBitmap 8x8, animations 1/.test(logs),
    "the OS's reader (three.js's loader) reads it in the worker: the mesh, the picture inside the file, the animation",
    logs,
  );
  ok(/stands at x = 0\.50/.test(logs), "its animation plays", logs);
  ok(/copies on stage: 2/.test(logs), "a second copy stands beside it", logs);
  const seen = /on the board: (\d+),(\d+),(\d+)/.exec(logs)?.slice(1).map(Number) || [];
  ok(seen.length === 3 && seen[0] > 150 && seen[1] < 110 && seen[2] < 110, "the model is drawn with its picture's colour", logs);
  ok(!r.blank && r.colours >= 2, "…and is on screen", String(r.colours));
  ok(/a blob the app made: made here/.test(logs), "fetch reads back a blob the app's own code made", logs);
  ok(/…once given up: refused/.test(logs), "…and no longer once the app gave it up", logs);
  ok(/an address: refused/.test(logs), "fetch of an address is refused as before", logs);
  ok(
    logs.includes(`after a dozen requests that are refused: ${file.length} bytes`),
    "requests the shell would refuse, posted around the OS's code, do not hold a later one back",
    logs,
  );
  ok(/50 more asked: 39 arrived/.test(logs), "a run is answered 64 times and then told there is none", logs);
  ok(/a file that is not a model, read: an error/.test(logs), "bytes that are not a model are an error the app can catch", logs);

  // A browser on an iPhone that is not Safari names itself like an old Safari, and three.js's loader then
  // reads pictures through an image element, which a worker has not: the model came out with no picture.
  const phone = run(
    dir,
    "Mozilla/5.0 (iPhone; CPU iPhone OS 17_5 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) CriOS/130.0.6723.90 Mobile/15E148 Safari/604.1",
  );
  const plogs = (phone.logs || []).join(" | ");
  ok(
    phone.ran && phone.launched && /read: meshes 1, picture ImageBitmap 8x8, animations 1/.test(plogs),
    "under the name Chrome has on an iPhone, the picture inside the file is still read",
    plogs || JSON.stringify(phone).slice(0, 300),
  );

  const none = run(bare);
  const nlogs = (none.logs || []).join(" | ");
  ok(
    none.ran && none.launched && (none.errors || []).length === 0,
    "an app with no models still starts",
    JSON.stringify(none).slice(0, 300),
  );
  ok(/board: null/.test(nlogs) && !none.blank, "…is told each one is missing, and draws its stand-in", nlogs);

  // The message a graphics frame sends to ask for a model.
  const m = { capabilities: { storage: "own" } };
  ok(graphicsRefusal(m, { type: "gfx-model", id: 1, name: "knight-1" }) === null, "a graphics frame may ask for a model by name");
  for (const [bad, why] of [
    [{ type: "gfx-model", id: 1, name: "../app" }, "a path"],
    [{ type: "gfx-model", id: 1, name: "models/knight" }, "a folder"],
    [{ type: "gfx-model", id: 1, name: "knight.glb" }, "a file name"],
    [{ type: "gfx-model", id: 1, name: "https://example.com/x.glb" }, "an address"],
    [{ type: "gfx-model", id: 1, name: "Knight" }, "a capital"],
    [{ type: "gfx-model", id: 1, name: "a".repeat(41) }, "a long name"],
    [{ type: "gfx-model", id: 1 }, "no name"],
    [{ type: "gfx-model", id: "x", name: "knight" }, "an id that is not a number"],
  ])
    ok(graphicsRefusal(m, bad) !== null, `a request with ${why} is refused`);
} finally {
  rmSync(dir, { recursive: true, force: true });
  rmSync(bare, { recursive: true, force: true });
}
console.log(`\n${pass}/${pass + fail} checks passed`);
process.exit(fail ? 1 : 0);
