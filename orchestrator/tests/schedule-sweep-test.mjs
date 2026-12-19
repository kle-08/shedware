// The schedule sweep's last-run bookkeeping (AUDIT.md B21):  node orchestrator/tests/schedule-sweep-test.mjs
import "./test-env.mjs"; // FIRST: throwaway folders + the write guard
import { mkdtempSync, rmSync, existsSync, readFileSync, chmodSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const base = mkdtempSync(join(tmpdir(), "pai-sweep-"));
process.env.PAI_REGISTRY_DIR = join(base, "registry-that-does-not-exist"); // every save fails
const { createScheduleSweep } = await import("../runtime/schedule-sweep.ts");

let pass = 0,
  fail = 0;
const ok = (c, m) => {
  console.log(`${c ? "ok  " : "FAIL"}  ${m}`);
  c ? pass++ : fail++;
};
const ran = [];
const deps = {
  db: {
    allApps: () => [
      { app_id: "hourly", caps: JSON.stringify({ schedule: { every: "1h" } }) },
      { app_id: "plain", caps: JSON.stringify({}) },
      { app_id: "broken", caps: "{not json" },
    ],
    latestVersion: (id) => (ran.push(id), null), // the runner looks the app up, finds nothing, and stops
    appKvAll: () => [],
  },
  entities: { query: () => ({ items: [] }) },
  scheduler: { register: () => {} },
  appGrants: () => ({ read: [], write: [] }),
  broadcast: () => {},
  notifyOwner: () => {},
  logActivity: () => {},
  tx: (k) => k,
};
try {
  const { sweepScheduled } = createScheduleSweep(deps);
  ok(
    sweepScheduled() === 1 && ran.join() === "hourly",
    "a due app is run once; apps without a schedule or with unreadable caps are skipped",
  );
  ok(
    sweepScheduled() === 0 && sweepScheduled() === 0,
    "with the save failing, the next ticks do NOT run it again (it used to fire on every tick)",
  );
  ok(!existsSync(process.env.PAI_REGISTRY_DIR), "the failing folder was not created behind our back");

  // With a folder that works, the times are saved and survive a restart.
  const good = mkdtempSync(join(base, "registry-"));
  process.env.PAI_REGISTRY_DIR = good;
  const second = createScheduleSweep(deps);
  ok(second.sweepScheduled() === 1, "a new orchestrator with nothing saved runs the due app");
  const saved = JSON.parse(readFileSync(join(good, "sched-state.json"), "utf8"));
  ok(
    typeof saved.hourly === "number" && !existsSync(join(good, "sched-state.json.tmp")),
    "the last-run time is saved, with no temporary file left",
  );
  ok(createScheduleSweep(deps).sweepScheduled() === 0, "after a restart the saved time is honoured: the app does not run again");
} finally {
  try {
    chmodSync(base, 0o700);
  } catch {}
  rmSync(base, { recursive: true, force: true });
}
console.log(`${pass}/${pass + fail} checks passed`);
process.exit(fail ? 1 : 0);
