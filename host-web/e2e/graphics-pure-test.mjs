// Pure tests for the graphics tier's shell modules (js/graphics/, bridge-guard.js graphicsRefusal): what an
// app may import, that the copy of three.js under vendor/ holds all of it, which messages its frame may send,
// and which graphics window draws.   node host-web/e2e/graphics-pure-test.mjs
import {
  ADDONS,
  ADDON_DIR,
  APP_MODULE,
  THREE_ENTRY,
  THREE_VERSION,
  collectModules,
  importsOf,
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

// --- messages ---
const gfx = { tier: "graphics", capabilities: { storage: "own" } };
for (const type of ["ready", "launched", "pointer-down"])
  ok(graphicsRefusal(gfx, { type }) === null, `a graphics frame may send "${type}"`);
ok(
  graphicsRefusal(gfx, { type: "gfx-stats", fps: 60 }) === null && graphicsRefusal(gfx, { type: "gfx-stats", fps: "60" }) !== null,
  "its frame rate is a number",
);
ok(graphicsRefusal(gfx, { type: "storage-write", key: "k", value: new Uint8Array(4) }) === null, "…and a write to its own storage");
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

console.log(`\n${pass}/${pass + fail} checks passed`);
process.exit(fail ? 1 : 0);
