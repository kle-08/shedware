// A graphics app on the physics engine it may import (docs/graphics-apps.md), run the way the build runs one:
// through the shell's own launcher, in the sandboxed frame and its worker (graphics-render.mjs). The fixture
// drops twenty balls into a box and pushes them with a block; it logs what the engine did. Needs Chrome.
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";

const HERE = fileURLToPath(new URL(".", import.meta.url));
let pass = 0,
  fail = 0;
const ok = (c, m, extra = "") => {
  console.log(`${c ? "ok  " : "FAIL"}  ${m}${c || !extra ? "" : "  — " + extra}`);
  c ? pass++ : fail++;
};

const out = spawnSync(process.execPath, [HERE + "graphics-render.mjs", HERE + "fixtures/graphics/physics", "10"], {
  encoding: "utf8",
  timeout: 120000,
});
let r = {};
try {
  r = JSON.parse(String(out.stdout).trim().split("\n").pop());
} catch {
  /* reported below */
}
const logs = (r.logs || []).join("\n");
ok(r.ran === true && r.launched === true, "the app starts in the frame's worker", JSON.stringify(r).slice(0, 300));
ok((r.errors || []).length === 0, "with no error", (r.errors || []).join(" | "));
const ready = /physics ready in (\d+) ms, version ([\d.]+)/.exec(logs);
ok(!!ready, "the physics engine starts there: its WebAssembly is allowed and nothing had to be fetched", logs.slice(0, 200));
const after =
  /after (\d+) steps: lowest (-?[\d.]+), highest (-?[\d.]+), inside the box (\d+)\/20, leftmost ball x (-?[\d.]+), pusher x (-?[\d.]+)/.exec(
    logs,
  );
ok(!!after, "the world is stepped from the app's frame loop", logs.slice(0, 300));
if (after) {
  const [, , lowest, highest, inside, , pusher] = after.map(Number);
  ok(lowest > 0.15 && lowest < 0.35, "the balls came to rest on the floor, not through it", String(lowest));
  ok(highest > lowest + 0.05 && highest < 2, "…some on top of others", String(highest));
  ok(inside === 20, "…and all inside the walls", String(inside));
  ok(pusher > 0, "the block the app moves went where the app sent it", String(pusher));
}
ok(r.blank === false && r.colours > 5, "and the scene is drawn", String(r.colours));
if (ready) console.log(`     (engine ready in ${ready[1]} ms, version ${ready[2]}; frame rates ${JSON.stringify(r.fps)})`);

console.log(`\n${pass}/${pass + fail} checks passed`);
process.exit(fail ? 1 : 0);
