// What the build is told when a graphics app does not start and throws nothing (graphics-render.mjs, and the
// words build/graphics-build.ts makes of its report). Before this a build agent was told only "The app did
// not start." and spent four rounds guessing. Three fixtures, run as the build runs an app: one whose start()
// waits for ever, one that never leaves a loop, one that is only slow. Needs Chrome; about a minute.
import { renderProblem } from "../../orchestrator/build/graphics-build.ts";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";

const HERE = fileURLToPath(new URL(".", import.meta.url));
let pass = 0,
  fail = 0;
const ok = (c, m, extra = "") => {
  console.log(`${c ? "ok  " : "FAIL"}  ${m}${c || !extra ? "" : "  — " + extra}`);
  c ? pass++ : fail++;
};
const run = (fixture, env = {}) => {
  const out = spawnSync(process.execPath, [HERE + "graphics-render.mjs", HERE + "fixtures/graphics/" + fixture, "5"], {
    encoding: "utf8",
    timeout: 120000,
    env: { ...process.env, ...env },
  });
  try {
    return JSON.parse(String(out.stdout).trim().split("\n").pop());
  } catch {
    return { ran: false, error: String(out.stderr || out.stdout).slice(-300) };
  }
};

const waits = run("never-returns");
ok(
  waits.ran && !waits.launched && waits.errors.length === 0,
  "an app whose start() waits for ever does not start, and throws nothing",
  JSON.stringify(waits).slice(0, 300),
);
ok(
  waits.waited >= 15 && waits.alive === true,
  "the check waited on, and saw that the app was idle",
  `${waits.waited}s alive=${waits.alive}`,
);
let why = renderProblem(waits);
ok(
  /had not returned after \d+ seconds/.test(why) && /waiting for something/.test(why),
  "the build is told start() is waiting for something",
  why.slice(0, 200),
);
ok(/before the wait/.test(why) && /console\.log/.test(why), "…with what the app logged, and how to see more", why.slice(-200));

const loops = run("long-loop");
ok(
  loops.ran && !loops.launched && loops.hung === true && !loops.threw && loops.errors.some((e) => /did not answer/.test(e)),
  "an app that never leaves a loop is ended by the page, and the run says so by its code (hung)",
  JSON.stringify(loops).slice(0, 300),
);
why = renderProblem(loops);
ok(
  /runs too long in one go/.test(why) && !/waiting for something/.test(why),
  "the build is told the start runs too long, not that it waits",
  why.slice(0, 200),
);

const slow = run("slow-start");
ok(
  slow.ran && slow.launched && !slow.blank && slow.waited >= 7,
  "an app that is only slow to start is waited for, and passes",
  JSON.stringify(slow).slice(0, 300),
);
ok(renderProblem(slow) === "", "…with nothing to report");

// What drew. On a machine with a graphics card the check uses it; told not to, or without one, it draws in
// software, and only then is the build agent told that frames are slow here.
ok(
  typeof slow.gpu === "boolean" && typeof slow.renderer === "string" && slow.renderer.length > 0,
  "the report names what drew",
  `${slow.gpu} ${slow.renderer}`,
);
const soft = run("slow-start", { PAI_GRAPHICS_CHECK_GPU: "off" });
ok(
  soft.ran && soft.launched && soft.gpu === false && /swiftshader/i.test(soft.renderer),
  "told not to use a graphics card, the check draws in software and says so",
  JSON.stringify(soft).slice(0, 300),
);
ok(
  /no graphics card/.test(renderProblem({ ...waits, gpu: false })) && !/no graphics card/.test(renderProblem({ ...waits, gpu: true })),
  "the build is told frames are slow only when the check drew in software",
);

// The OS that runs the check listens on another address (a staging instance): the check's own server must not.
const elsewhere = run("slow-start", { HOST: "127.0.0.2" });
ok(
  elsewhere.ran && elsewhere.launched && (elsewhere.errors || []).length === 0,
  "the check works when the OS itself listens on another address (HOST is set)",
  JSON.stringify(elsewhere).slice(0, 300),
);

ok(
  /^The app did not start\.\nlaunch-error: boom\nWhat it logged: info: hi$/.test(
    renderProblem({ ran: true, launched: false, threw: true, errors: ["launch-error: boom"], logs: ["info: hi"], waited: 5, alive: true }),
  ),
  "an app that threw is reported with its error, as before",
  renderProblem({ ran: true, launched: false, threw: true, errors: ["launch-error: boom"], logs: ["info: hi"], waited: 5, alive: true }),
);

console.log(`\n${pass}/${pass + fail} checks passed`);
process.exit(fail ? 1 : 0);
