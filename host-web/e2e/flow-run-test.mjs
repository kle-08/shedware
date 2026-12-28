// The flow runner (flow-run.mjs) is the gate that replays an app's own flows after every build; a flow it
// fails makes the OS rebuild the app. So it must not fail a working app. Run on the box's own fixture app
// (gate-play: an input, an Echo button, a counter).   node host-web/e2e/flow-run-test.mjs
import { ISO_ENV } from "./iso.mjs";
import { installFixtureWidgets, FIXTURE_APP, FIXTURE_SLOW_APP, FIXTURE_CRASH_APP } from "./fixture-widgets.mjs";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";

let pass = 0,
  fail = 0;
const ok = (c, m, extra = "") => {
  console.log(`${c ? "ok  " : "FAIL"}  ${m}${c || !extra ? "" : "  — " + extra}`);
  c ? pass++ : fail++;
};
const RUNNER = fileURLToPath(new URL("./flow-run.mjs", import.meta.url));
const run = (steps, { app = FIXTURE_APP.id, env = {} } = {}) => {
  const r = spawnSync(process.execPath, [RUNNER, app, "--flow", JSON.stringify({ name: "t", steps })], {
    env: { ...process.env, ...ISO_ENV, ...env },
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

await installFixtureWidgets({ slow: true });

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

// A working app that is slow (its first screen 6 s after it starts, a press answered a second later) passes. Run
// right after a build on a busy server, an app like that failed: the runner waited a fixed 1.5 s, gave a press 4 s
// and read the text once, 0.25 s after the press, and a failure made the OS rebuild a working app.
const slow = run([{ click: "Later +1" }, { expect: "Later: 1" }], { app: FIXTURE_SLOW_APP.id });
ok(
  slow.code === 0 && slow.out.ok === true,
  "a slow working app passes: its first screen and its answer are waited for",
  JSON.stringify(slow.out),
);
// Only a shell that never comes up leaves a flow unchecked. An app that shows nothing in time, one that fails as it
// starts and one whose window does not open are failures, as a broken step is: they must reach a repair.
const blank = run([{ click: "Later +1" }], { app: FIXTURE_SLOW_APP.id, env: { PAI_FLOW_READY_MS: "2000" } });
ok(
  blank.code === 1 && !blank.out.unready && /showed nothing/.test(blank.out.error || ""),
  "an app that shows nothing in time fails (it is not taken for a flow that could not run)",
  JSON.stringify(blank.out),
);
const crash = run([{ click: "anything" }], { app: FIXTURE_CRASH_APP.id });
ok(
  crash.code === 1 && !crash.out.unready && crash.out.startup === true && /did not start/.test(crash.out.error || ""),
  "an app that fails as it starts fails the flow",
  JSON.stringify(crash.out),
);
const absentApp = run([{ click: "anything" }], { app: "no-such-app", env: { PAI_FLOW_READY_MS: "2000" } });
ok(
  absentApp.code === 1 && !absentApp.out.unready && /window did not open/.test(absentApp.out.error || ""),
  "an app the shell cannot open fails the flow",
  JSON.stringify(absentApp.out),
);
// A run is bounded as a whole: past its limit it says so, closes its browser and ends. Before the app's first
// screen, nothing of the app was checked: the run could not be made (unready), not a fault of the app.
const capped = run([{ click: "Later +1" }], { app: FIXTURE_SLOW_APP.id, env: { PAI_FLOW_RUN_MS: "3000" } });
ok(
  capped.code === 1 && capped.out.unready === true && /did not finish/.test(capped.out.error || ""),
  "a run past its limit before the app's first screen ends, as one that could not be made",
  JSON.stringify(capped.out),
);
// …while a press on a text the app does not have still fails, as a step, and says there is no such element.
const missing = run([{ click: "No such button" }], { env: { PAI_FLOW_STEP_MS: "2000" } });
ok(
  missing.code === 1 && !missing.out.unready && /no element shows this text/.test(missing.last.detail || ""),
  "a press on a text that is nowhere still fails the flow, and says so",
  JSON.stringify(missing.last),
);

// The owner's chat set to float over the app's window (issue #194): the run is about the app, so a press on a
// control under the chat still lands. The chat here covers the whole window.
{
  const { writeFileSync } = await import("node:fs");
  const { join } = await import("node:path");
  const state = join(ISO_ENV.PAI_DATA_DIR, "floating-chat-shell.json");
  writeFileSync(
    state,
    JSON.stringify({
      settings: { dock: "float", dockShown: "float", chat: { float: { x: 0, y: 0, w: 1100, h: 820 } } },
      workspaces: [{ id: "ws-home", name: "Home", kind: "home", panels: [] }],
    }),
  );
  const covered = run([{ click: "Add one" }, { expect: "Count: 1" }], { env: { PAI_FLOW_TEST_SHELL: state } });
  ok(
    covered.code === 0 && covered.out.ok === true,
    "a press lands though the owner's chat floats over the app",
    JSON.stringify(covered.last),
  );
  // The chat docked at the side (the default): put away for the run, the app's window gets the room, not a sliver.
  const docked = join(ISO_ENV.PAI_DATA_DIR, "docked-chat-shell.json");
  writeFileSync(
    docked,
    JSON.stringify({ settings: { dock: "right" }, workspaces: [{ id: "ws-home", name: "Home", kind: "home", panels: [] }] }),
  );
  const roomy = run([{ click: "Add one" }], { env: { PAI_FLOW_TEST_SHELL: docked } });
  const floatW = covered.out.window?.w || 0;
  ok(
    roomy.code === 0 && (roomy.out.window?.w || 0) >= 500 && Math.abs((roomy.out.window?.w || 0) - floatW) < 40,
    "with the chat docked, the app's window is as wide as with it floating (the chat is put away, not squeezed out)",
    JSON.stringify({ docked: roomy.out.window, floating: covered.out.window }),
  );
  // A run the OS makes (it has the probe token) never reads the test's shell state.
  const real = run([{ click: "Add one" }], {
    env: { PAI_FLOW_TEST_SHELL: join(ISO_ENV.PAI_DATA_DIR, "nowhere.json"), PAI_PROBE_TOKEN: "x" },
  });
  ok(
    covered.out.serviceWorker === false,
    "no service worker serves the run's page (it would pass by its routes)",
    String(covered.out.serviceWorker),
  );
  ok(
    !real.out.testShell && covered.out.testShell === true,
    "the test-only shell state is not read in a run with the probe token",
    JSON.stringify(real.out).slice(0, 300),
  );
}

console.log(`\n${pass}/${pass + fail} checks passed`);
process.exit(fail ? 1 : 0);
