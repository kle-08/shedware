// The flow runner (flow-run.mjs) is the gate that replays an app's own flows after every build; a flow it
// fails makes the OS rebuild the app. So it must not fail a working app. Run on the box's own fixture app
// (gate-play: an input, an Echo button, a counter).   node host-web/e2e/flow-run-test.mjs
import { ISO_ENV } from "./iso.mjs";
import { installFixtureWidgets, FIXTURE_APP } from "./fixture-widgets.mjs";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";

let pass = 0,
  fail = 0;
const ok = (c, m, extra = "") => {
  console.log(`${c ? "ok  " : "FAIL"}  ${m}${c || !extra ? "" : "  — " + extra}`);
  c ? pass++ : fail++;
};
const RUNNER = fileURLToPath(new URL("./flow-run.mjs", import.meta.url));
const run = (steps) => {
  const r = spawnSync(process.execPath, [RUNNER, FIXTURE_APP.id, "--flow", JSON.stringify({ name: "t", steps })], {
    env: { ...process.env, ...ISO_ENV },
    encoding: "utf8",
    timeout: 90000,
  });
  let out = {};
  try {
    out = JSON.parse(r.stdout);
  } catch {
    out = { error: (r.stdout || r.stderr || "").slice(0, 200) };
  }
  return { code: r.status, out, last: (out.steps || []).at(-1) || {} };
};

await installFixtureWidgets();

const typed = run([{ fill: "Hello notes", placeholder: "Type here" }, { expect: "Hello notes" }]);
ok(typed.code === 0 && typed.out.ok === true, "text the flow typed into a field counts as on the screen", JSON.stringify(typed.last));
const echoed = run([{ fill: "Trip plan", placeholder: "Type here" }, { click: "Echo" }, { expect: "You typed: Trip plan" }]);
ok(echoed.code === 0, "text the app wrote back is found as before", JSON.stringify(echoed.last));
const absent = run([{ expect: "this text is nowhere" }]);
ok(
  absent.code === 1 && /not found/.test(absent.last.detail || ""),
  "a text that is nowhere still fails the flow",
  JSON.stringify(absent.last),
);
const counted = run([{ click: "Add one" }, { expect: "Count: 1" }, { expectGone: "Count: 0" }]);
ok(counted.code === 0, "a press, then what must show and what must be gone", JSON.stringify(counted.last));
const gone = run([{ fill: "left in the field", placeholder: "Type here" }, { expectGone: "left in the field" }]);
ok(gone.code === 0, "expectGone looks at the page's text only (a field the app did not clear is not a failure)", JSON.stringify(gone.last));

console.log(`\n${pass}/${pass + fail} checks passed`);
process.exit(fail ? 1 : 0);
