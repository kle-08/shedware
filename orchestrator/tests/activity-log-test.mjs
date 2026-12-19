// The activity feed shows a run of the same line once, with a count. An app that logs the same words on every
// scheduled run ("Weather: weather init", every 15 minutes) made up 60 of the last 100 entries on the first real
// install — and all 14 of the "recent" lines the master is shown. The file still keeps every line.
// Run: node orchestrator/tests/activity-log-test.mjs
import "./test-env.mjs"; // FIRST: throwaway folders + the write guard
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const dir = mkdtempSync(join(tmpdir(), "pai-activity-test-"));
process.env.PAI_ACTIVITY_LOG = join(dir, "activity.log");
const { createActivity } = await import("../activity/log.ts");

let pass = 0,
  fail = 0;
const ok = (c, m, extra = "") => {
  console.log(`${c ? "ok  " : "FAIL"}  ${m}${c || !extra ? "" : "  — " + extra}`);
  c ? pass++ : fail++;
};
const make = () => {
  const sent = [];
  const a = createActivity({ broadcast: (e) => sent.push(structuredClone(e)), entities: { commit: () => {} }, tx: (k) => k });
  return { ...a, sent };
};

try {
  const a = make();
  a.logActivity("build", "Building Notes…");
  for (let i = 0; i < 3; i++) a.logActivity("schedule", "Weather: weather init");
  a.logActivity("build", "Notes: done");
  a.logActivity("schedule", "Weather: weather init");
  const ring = a.activityRing.map((x) => `${x.text}${x.n ? " x" + x.n : ""}`);
  ok(
    ring.join(" | ") === "Building Notes… | Weather: weather init x3 | Notes: done | Weather: weather init",
    "a run of the same line is one entry with a count; the same line later is a new entry",
    ring.join(" | "),
  );
  ok(a.sent.length === 6 && a.sent[3].item.n === 3 && a.sent[1].item.n === undefined, "each repeat is still sent live, with its count");
  ok(a.sent[3].item.ts >= a.sent[1].item.ts, "the entry carries the time of its last repeat");
  ok(readFileSync(process.env.PAI_ACTIVITY_LOG, "utf8").trim().split("\n").length === 6, "the file keeps every line");
  a.logActivity("build", "Weather: weather init");
  ok(a.activityRing.length === 5, "the same words under another kind are another entry");

  // After a restart the feed is read back from the file, runs collapsed the same way.
  const b = make();
  const back = b.activityRing.map((x) => `${x.kind}:${x.text}${x.n ? " x" + x.n : ""}`);
  ok(
    back.length === 5 && back[1] === "schedule:Weather: weather init x3" && back[3] === "schedule:Weather: weather init",
    "a restart reads the same feed back",
    back.join(" | "),
  );
} finally {
  rmSync(dir, { recursive: true, force: true });
}
console.log(`\n${pass}/${pass + fail} checks passed`);
process.exit(fail ? 1 : 0);
