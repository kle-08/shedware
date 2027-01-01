// Pure tests for the graphics tier's shell modules (js/graphics/, bridge-guard.js graphicsRefusal): what an
// app may import, that the copy of three.js under vendor/ holds all of it, which messages its frame may send,
// and which graphics window draws.   node host-web/e2e/graphics-pure-test.mjs
import {
  ADDONS,
  ADDON_DIR,
  APP_MODULE,
  LIBRARIES,
  LIB_PREFIX,
  OS_PREFIX,
  THREE_ENTRY,
  THREE_VERSION,
  collectModules,
  importsOf,
  libraryOf,
  resolveImport,
} from "../js/graphics/modules.js";
import { settleGraphics } from "../js/graphics/running.js";
import { bridgeRefusal, graphicsRefusal } from "../js/bridge-guard.js";
import { existsSync, readFileSync, readdirSync, statSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { join, relative } from "node:path";

let pass = 0,
  fail = 0;
const ok = (c, m, extra = "") => {
  console.log(`${c ? "ok  " : "FAIL"}  ${m}${c || !extra ? "" : "  — " + extra}`);
  c ? pass++ : fail++;
};
const throws = (fn) => {
  try {
    fn();
    return false;
  } catch {
    return true;
  }
};
const VENDOR = fileURLToPath(new URL("../vendor/three/", import.meta.url));

// --- imports ---
const src = `/**
 * import { Fake } from 'three/addons/in/a/comment.js';
 */
import * as THREE from "three";
import { EffectComposer } from 'three/addons/postprocessing/EffectComposer.js';
import "three/addons/math/SimplexNoise.js";
export { Sky } from "three/addons/objects/Sky.js";
const label = "from 'three/addons/not/an/import.js'";
`;
ok(
  importsOf(src).join() ===
    "three,three/addons/postprocessing/EffectComposer.js,three/addons/math/SimplexNoise.js,three/addons/objects/Sky.js",
  "the imports of a module are its import and export-from statements, not a comment or a string",
  importsOf(src).join(),
);
ok(
  importsOf('import{A}from"./a.js";export{B}from"./b.js";import"./c.js"').join() === "./a.js,./b.js,./c.js",
  "…also in a minified file, on one line",
);
ok(
  importsOf('export const NAME = "hello";\nexport default "x";\nconst s = import.meta.url;\nexport function f() { return "y"; }').length ===
    0,
  "an exported text is not an import",
  importsOf('export const NAME = "hello";\nexport default "x";').join(),
);
ok(resolveImport(APP_MODULE, "three") === THREE_ENTRY, "an app may import three");
ok(resolveImport(APP_MODULE, "three/addons/" + ADDONS[0]) === ADDON_DIR + ADDONS[0], "…and an add-on that is on the list");
for (const bad of [
  "three/addons/controls/OrbitControls.js",
  "https://cdn.example/three.js",
  "./other.js",
  "../../js/kernel.js",
  "/js/kernel.js",
  "node:fs",
  "blob:x",
])
  ok(
    throws(() => resolveImport(APP_MODULE, bad)),
    `an app may not import "${bad}"`,
  );
ok(
  resolveImport(ADDON_DIR + "postprocessing/EffectComposer.js", "./Pass.js") === ADDON_DIR + "postprocessing/Pass.js",
  "a three.js file may import its neighbour",
);
ok(
  throws(() => resolveImport(ADDON_DIR + "postprocessing/EffectComposer.js", "../../../../js/kernel.js")),
  "…but nothing outside three.js",
);

// --- the vendored copy holds everything the list allows, and nothing else ---
const read = async (path) => readFileSync(join(VENDOR, path), "utf8");
const allOf = await collectModules(ADDONS.map((a) => `import "three/addons/${a}";`).join("\n") + '\nimport "three";', read).catch((e) =>
  String(e),
);
ok(typeof allOf === "object", "every add-on on the list, and what it imports, is in vendor/three", String(allOf));
if (typeof allOf === "object") {
  const needed = new Set(Object.keys(allOf.modules).filter((k) => k !== APP_MODULE));
  const onDisk = [];
  const walk = (d) => {
    for (const n of readdirSync(d)) {
      const p = join(d, n);
      if (statSync(p).isDirectory()) walk(p);
      else onDisk.push(relative(VENDOR, p));
    }
  };
  walk(VENDOR);
  const extra = onDisk.filter((p) => !needed.has(p) && p !== "LICENSE" && p !== "VERSION");
  ok(extra.length === 0, "vendor/three ships no file an app cannot reach", extra.join());
  ok(
    existsSync(join(VENDOR, "LICENSE")) && /^\d+\.\d+\.\d+\s*$/.test(readFileSync(join(VENDOR, "VERSION"), "utf8")),
    "…with its licence and its version",
  );
  ok(
    readFileSync(join(VENDOR, "VERSION"), "utf8").trim() === THREE_VERSION,
    "the version the shell puts in each file's address is the version that is vendored",
    THREE_VERSION,
  );
  ok(
    Object.values(allOf.deps).every((list) => list.every(([, p]) => p in allOf.modules)),
    "every import of every module has its module",
  );
}
const refusedApp = await collectModules('import { OrbitControls } from "three/addons/controls/OrbitControls.js";', read).then(
  () => "collected",
  (e) => String(e.message),
);
ok(/may not import/.test(refusedApp), "an app that imports what is not on the list is not collected", refusedApp);

// --- what the OS itself offers an app to import ---
ok(resolveImport(APP_MODULE, "shedware/orbit") === OS_PREFIX + "orbit.js", "an app may import the OS's camera controls");
ok(
  throws(() => resolveImport(APP_MODULE, "shedware/kernel")) && throws(() => resolveImport(APP_MODULE, "shedware/../kernel.js")),
  "…and no other file of the shell under that name",
);
ok(
  throws(() => resolveImport(ADDON_DIR + "postprocessing/Pass.js", "shedware/orbit")),
  "a three.js file has no business importing it",
);
const withOrbit = await collectModules('import * as THREE from "three";\nimport { orbitControls } from "shedware/orbit";', async (path) =>
  path.startsWith(OS_PREFIX)
    ? readFileSync(fileURLToPath(new URL("../js/graphics/" + path.slice(OS_PREFIX.length), import.meta.url)), "utf8")
    : read(path),
);
ok(
  OS_PREFIX + "orbit.js" in withOrbit.modules && importsOf(withOrbit.modules[OS_PREFIX + "orbit.js"]).length === 0,
  "it is gathered with the app, and imports nothing itself",
);
{
  // The controls on a stand-in camera and canvas: a drag turns, the wheel and a pinch move closer or farther.
  const { orbitControls } = await import("../js/graphics/orbit.js");
  const cam = { p: [0, 0, 0], at: null, position: { set: (x, y, z) => (cam.p = [x, y, z]) }, lookAt: (x, y, z) => (cam.at = [x, y, z]) };
  const target = new EventTarget();
  const fire = (name, init) => target.dispatchEvent(Object.assign(new Event(name), init));
  const c = orbitControls(cam, target, {
    target: [1, 0, 0],
    distance: 5,
    azimuth: 0,
    polar: Math.PI / 2 - 0.02,
    minDistance: 2,
    maxDistance: 8,
    damping: 0,
  });
  const dist = () => Math.hypot(cam.p[0] - 1, cam.p[1], cam.p[2]);
  ok(Math.abs(dist() - 5) < 1e-6 && cam.at.join() === "1,0,0", "the camera starts at its distance, looking at the target");
  const x0 = cam.p[0];
  fire("pointerdown", { pointerId: 1, clientX: 100, clientY: 100 });
  fire("pointermove", { pointerId: 1, clientX: 300, clientY: 100 });
  fire("pointerup", { pointerId: 1 });
  c.update();
  ok(Math.abs(cam.p[0] - x0) > 1 && Math.abs(dist() - 5) < 1e-6, "a drag turns it around the target at the same distance");
  fire("wheel", { deltaY: 100000 });
  c.update();
  ok(Math.abs(dist() - 8) < 1e-6, "the wheel moves it away, no farther than the limit");
  fire("pointerdown", { pointerId: 1, clientX: 100, clientY: 100 });
  fire("pointerdown", { pointerId: 2, clientX: 110, clientY: 100 });
  fire("pointermove", { pointerId: 2, clientX: 900, clientY: 100 });
  c.update();
  ok(Math.abs(dist() - 2) < 1e-6, "spreading two fingers moves it closer, no closer than the limit");
  c.dispose();
  fire("wheel", { deltaY: 100000 });
  c.update();
  ok(Math.abs(dist() - 2) < 1e-6, "after dispose it no longer listens");
}

// --- libraries that are not part of three.js (the physics engine) ---
for (const [name, lib] of Object.entries(LIBRARIES)) {
  const path = LIB_PREFIX + lib.dir + "/" + lib.file;
  const dir = fileURLToPath(new URL(`../vendor/${lib.dir}/`, import.meta.url));
  ok(resolveImport(APP_MODULE, name) === path && libraryOf(path) === lib, `an app may import "${name}"`);
  ok(
    throws(() => resolveImport(ADDON_DIR + "postprocessing/Pass.js", name)),
    "…a three.js file may not",
  );
  ok(
    throws(() => resolveImport(APP_MODULE, name + "/dist/other.js")) && throws(() => resolveImport(APP_MODULE, name.split("/")[0])),
    "…and no other file under its name",
  );
  const text = existsSync(join(dir, lib.file)) ? readFileSync(join(dir, lib.file), "utf8") : "";
  ok(
    text.length > 1000 && importsOf(text).length === 0,
    `vendor/${lib.dir} holds its one file, which imports nothing`,
    importsOf(text).join(),
  );
  ok(
    existsSync(join(dir, "LICENSE")) && readFileSync(join(dir, "VERSION"), "utf8").trim() === lib.version,
    "…with its licence, in the version the shell puts in its address",
    lib.version,
  );
  ok(readdirSync(dir).sort().join() === ["LICENSE", "VERSION", lib.file].sort().join(), "…and nothing else", readdirSync(dir).join());
  const gathered = await collectModules(`import * as THREE from "three";\nimport X from "${name}";`, async (p) =>
    p.startsWith(LIB_PREFIX) ? readFileSync(join(dir, lib.file), "utf8") : read(p),
  );
  ok(path in gathered.modules && gathered.deps[path].length === 0, "it is gathered with the app that imports it");
}

// --- sound: what an app asks to hear is brought into range ---
{
  const { cleanNotes, MAX_NOTES, MAX_SECONDS } = await import("../js/graphics/sound.js");
  const n = cleanNotes({ wave: "laser", freq: 99999, duration: 600, volume: 50, at: -3, attack: 9, release: 99, extra: "x" })[0];
  ok(
    n.wave === "sine" &&
      n.from === 12000 &&
      n.to === 12000 &&
      n.duration === MAX_SECONDS &&
      n.volume === 1 &&
      n.at === 0 &&
      n.attack === MAX_SECONDS &&
      n.release === 2 &&
      !("extra" in n),
    "a note out of range is brought into range, and unknown fields are dropped",
    JSON.stringify(n),
  );
  const glide = cleanNotes({ wave: "square", freq: [220, 880], duration: 0.1 })[0];
  ok(glide.wave === "square" && glide.from === 220 && glide.to === 880, "a pitch may glide from one frequency to another");
  ok(cleanNotes(Array.from({ length: 500 }, () => ({}))).length === MAX_NOTES, "a request holds a bounded number of notes");
  ok(cleanNotes([null, 7, "x", { freq: "high" }]).length === 1 && cleanNotes("beep").length === 0, "what is not a note is skipped");
}

// --- messages ---
const gfx = { tier: "graphics", capabilities: { storage: "own" } };
for (const type of ["ready", "launched", "pointer-down"])
  ok(graphicsRefusal(gfx, { type }) === null, `a graphics frame may send "${type}"`);
ok(
  graphicsRefusal(gfx, { type: "gfx-stats", fps: 60 }) === null && graphicsRefusal(gfx, { type: "gfx-stats", fps: "60" }) !== null,
  "its frame rate is a number",
);
ok(graphicsRefusal(gfx, { type: "storage-write", key: "k", value: new Uint8Array(4) }) === null, "…and a write to its own storage");
// Why the frame's page stopped an app (code app_hung) is the page's to say, never the app's (issue #140).
ok(
  graphicsRefusal(gfx, { type: "launch-error", message: "x", code: "app_hung" }) === null &&
    graphicsRefusal(gfx, { type: "launch-error", message: "x", code: "something_else" }) !== null &&
    graphicsRefusal(gfx, { type: "app-error", message: "x", code: "app_hung" }) !== null,
  "a code on a frame's error is only the page's app_hung, on a launch error",
);
ok(graphicsRefusal({ capabilities: {} }, { type: "storage-write", key: "k", value: null }) !== null, "…only when storage was granted");
ok(graphicsRefusal(gfx, { type: "storage-write", key: "k", value: new Uint8Array(70000) }) !== null, "…and within the size limit");
// Messages another app may send without any capability: a graphics frame may not send them at all.
for (const m of [
  { type: "render", tree: "{}" },
  { type: "view-text", text: "x" },
  { type: "export-doc", format: "pdf", html: "<p>x</p>" },
  { type: "media-url", key: "k" },
  { type: "picture-url", name: "n" },
  { type: "copy", text: "x" },
  { type: "open-app", item: "x" },
  { type: "drag-start", payload: "{}" },
  { type: "net-get", url: "https://example.com" },
  { type: "data-commit", ops: [] },
]) {
  ok(bridgeRefusal({ capabilities: { net: {}, data: {} } }, m) === null, `(a plain app with the grant may send "${m.type}")`);
  ok(
    graphicsRefusal({ capabilities: { storage: "own", net: {}, data: {} } }, m) !== null,
    `a graphics frame may not send "${m.type}", whatever its manifest says`,
  );
}
ok(graphicsRefusal(gfx, null) !== null && graphicsRefusal(gfx, { type: 7 }) !== null, "what is not a message is refused");

// --- one graphics app draws at a time ---
const win = (id, tier = "graphics") => {
  const w = {
    id,
    manifest: { tier },
    minimized: false,
    closed: false,
    state: "?",
    handle: { pause: () => (w.state = "waits"), resume: () => (w.state = "runs") },
  };
  return w;
};
const a = win("a"),
  b = win("b"),
  plain = win("p", "view");
const states = () => [a, b, plain].map((w) => w.state).join();
settleGraphics([a, b, plain], "a");
ok(states() === "runs,waits,?", "the graphics window in front draws, the other waits, a plain app is left alone", states());
settleGraphics([a, b, plain], "b");
ok(states() === "waits,runs,?", "bringing the other to the front swaps them", states());
settleGraphics([a, b, plain], "p");
ok(states() === "waits,runs,?", "moving to a plain app leaves the one that was drawing", states());
b.minimized = true;
settleGraphics([a, b, plain], "p");
ok(states() === "runs,waits,?", "a minimised graphics window waits, and the one behind it draws", states());
a.closed = true;
b.minimized = false;
settleGraphics([b, plain], null);
ok(b.state === "runs", "when the drawing one is closed, the one left draws");
const loading = { id: "n", manifest: { tier: "graphics" }, handle: null };
ok(!throws(() => settleGraphics([loading, b], "n")) && b.state === "runs", "a window still loading (no handle yet) is skipped");

// ── the pictures a graphics app is handed (js/graphics/pictures.js) ──
{
  const { PICTURE_ASKS_MAX, PICTURE_BYTES_BUDGET, PICTURE_PIXELS_MAX, pictureFit, pngSize } = await import("../js/graphics/pictures.js");
  const head = (w, h) => {
    const b = new DataView(new ArrayBuffer(24));
    b.setUint32(0, 0x89504e47);
    b.setUint32(4, 0x0d0a1a0a);
    b.setUint32(8, 13);
    b.setUint32(12, 0x49484452);
    b.setUint32(16, w);
    b.setUint32(20, h);
    return b.buffer;
  };
  const size = pngSize(head(512, 256));
  ok(size && size.width === 512 && size.height === 256, "a PNG's size is read from its header");
  ok(pngSize(new ArrayBuffer(24)) === null && pngSize(new ArrayBuffer(4)) === null, "bytes that are not a PNG have no size");
  const own = { width: 512, height: 256 };
  const full = pictureFit(own, 0, PICTURE_BYTES_BUDGET);
  ok(
    full.width === 512 && full.height === 256 && full.bytes === 512 * 256 * 4,
    "with no width asked, a picture is handed over at its own size",
  );
  ok(
    pictureFit(own, 128, PICTURE_BYTES_BUDGET).width === 128 && pictureFit(own, 128, PICTURE_BYTES_BUDGET).height === 64,
    "a narrower width scales it down, keeping its shape",
  );
  const up = pictureFit(own, 4096, PICTURE_BYTES_BUDGET);
  ok(
    up.width === 512 && up.bytes === 512 * 256 * 4,
    "a wider one does NOT scale it up (512 asked at 4096 was eight times the pixels each way)",
  );
  ok(pictureFit(own, 0, 512 * 256 * 4 - 1) === null, "a picture that does not fit what is left of the run's budget is not handed over");
  ok(
    pictureFit({ width: 8192, height: 8192 }, 16, PICTURE_BYTES_BUDGET) === null,
    "a picture stored larger than the largest allowed is not decoded at all",
  );
  ok(
    pictureFit(null, 0, PICTURE_BYTES_BUDGET) === null && pictureFit({ width: 0, height: 5 }, 0, PICTURE_BYTES_BUDGET) === null,
    "no size, no picture",
  );
  // What one run can make the shell decode at the very most: the budget, whatever is asked and however often.
  let left = PICTURE_BYTES_BUDGET,
    handed = 0;
  for (let i = 0; i < PICTURE_ASKS_MAX; i++) {
    const f = pictureFit({ width: 4096, height: 4096 }, 4096, left);
    if (!f) break;
    left -= f.bytes;
    handed++;
  }
  ok(
    handed === Math.floor(PICTURE_BYTES_BUDGET / (4096 * 4096 * 4)) && handed <= 8,
    "at the largest size, a run is handed a handful of pictures and then no more",
    String(handed),
  );
  ok(
    PICTURE_PIXELS_MAX === 4096 * 4096 && PICTURE_BYTES_BUDGET === 512 * 1024 * 1024 && PICTURE_ASKS_MAX === 256,
    "the three limits are the ones the claims page names",
  );
}

// --- the models a graphics app is handed (graphics/models.js) ---
{
  const { MODEL_ASKS_MAX, MODEL_BYTES_BUDGET, MODEL_FILE_MAX, modelProblem, readCapped } = await import("../js/graphics/models.js");
  /** A file with a binary glTF header that says `said` bytes, `size` bytes long. */
  const file = (size, said = size, magic = 0x46546c67, version = 2) => {
    const b = new ArrayBuffer(size);
    const v = new DataView(b);
    v.setUint32(0, magic, true);
    v.setUint32(4, version, true);
    v.setUint32(8, said, true);
    return b;
  };
  const MB = 1024 * 1024;
  ok(modelProblem(file(4096), MODEL_BYTES_BUDGET) === "", "a binary glTF 2 file of the size its header says is handed over");
  ok(modelProblem(file(4096, 4096, 0x46546c67, 1), MODEL_BYTES_BUDGET) !== "", "a glTF 1 file is not");
  ok(modelProblem(file(4096, 4096, 0x474e5089), MODEL_BYTES_BUDGET) !== "", "a file that starts as something else is not");
  ok(modelProblem(file(4096, 8192), MODEL_BYTES_BUDGET) !== "", "a file whose header says another size is not");
  ok(
    modelProblem(new ArrayBuffer(8), MODEL_BYTES_BUDGET) !== "" && modelProblem(null, MODEL_BYTES_BUDGET) !== "",
    "nor a few bytes, nor nothing",
  );
  ok(modelProblem(file(MODEL_FILE_MAX), MODEL_BYTES_BUDGET) === "", "a file may be as large as one model may be");
  ok(modelProblem(file(MODEL_FILE_MAX + 4), MODEL_BYTES_BUDGET) !== "", "…and not larger");
  ok(
    modelProblem(file(4096), 4095) !== "" && modelProblem(file(4096), 4096) === "",
    "a file over what is left of the run's budget is not handed over",
  );
  ok(
    MODEL_FILE_MAX === 16 * MB && MODEL_BYTES_BUDGET === 128 * MB && MODEL_ASKS_MAX === 64,
    "the three limits for models are the ones the claims page names",
  );
  ok(
    graphicsRefusal({ capabilities: {} }, { type: "gfx-model", id: 1, name: "tree" }) === null,
    "a graphics frame may ask for a model of its own",
  );
  ok(graphicsRefusal({ capabilities: {} }, { type: "gfx-model", id: 1, name: "../manifest" }) !== null, "…by a name, never a path");
  ok(ADDONS.includes("loaders/GLTFLoader.js"), "an app may import the loader that reads a model it was handed");
  ok(
    resolveImport(APP_MODULE, "shedware/model") === OS_PREFIX + "model.js",
    "…and the OS's reader, which sets that loader up for a worker",
  );
  const withReader = await collectModules('import * as THREE from "three";\nimport { readModel } from "shedware/model";', (path) =>
    path.startsWith(OS_PREFIX)
      ? readFileSync(new URL("../js/graphics/" + path.slice(OS_PREFIX.length), import.meta.url), "utf8")
      : read(path),
  ).catch((e) => ({
    error: String(e.message),
  }));
  ok(
    !withReader.error && ADDON_DIR + "loaders/GLTFLoader.js" in withReader.modules && OS_PREFIX + "model.js" in withReader.modules,
    "an app that imports the reader gets the loader with it",
    withReader.error,
  );

  /** A body's reader over these pieces, which notes whether it was stopped and how many pieces were taken. */
  const bodyOf = (pieces) => {
    const state = { taken: 0, cancelled: false };
    return {
      state,
      read: async () => (state.taken < pieces.length ? { done: false, value: pieces[state.taken++] } : { done: true }),
      cancel: async () => void (state.cancelled = true),
    };
  };
  const piece = (n, fill) => new Uint8Array(n).fill(fill);
  const whole = await readCapped(bodyOf([piece(3, 1), piece(2, 2)]), 5);
  ok(
    whole.read === 5 && [...new Uint8Array(whole.bytes)].join("") === "11122",
    "a body within the limit is read whole, its pieces in order",
  );
  const long = bodyOf([piece(4, 1), piece(4, 1), piece(4, 1), piece(4, 1)]);
  const cut = await readCapped(long, 6);
  ok(
    cut.bytes === null && cut.read === 8 && long.state.cancelled && long.state.taken === 2,
    "a body longer than the limit is given up at the piece that passes it, not read to its end",
    JSON.stringify({ read: cut.read, ...long.state }),
  );
  const none = await readCapped(bodyOf([]), 6);
  ok(none.read === 0 && none.bytes.byteLength === 0, "an empty body is no bytes");
}

console.log(`\n${pass}/${pass + fail} checks passed`);
process.exit(fail ? 1 : 0);
