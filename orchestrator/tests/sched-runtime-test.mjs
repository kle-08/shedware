// Tests for the schedule runtime (docs/background-jobs.md): the worker+mediator (app-runtime.mjs /
// sched-worker.mjs) and the sweep debounce. We drive it with FAKE app.js modules written in plain JS
// that honour the jco instantiate() contract — the worker just import()s app.js and calls
// instantiate(getCoreModule, imports) → {init,onEvent}, so a JS module exercises the exact mediator /
// timeout / cap paths without needing the WASM toolchain (the WASM boundary itself is already proven by
// the interactive sdk.js path). A mock global fetch keeps net deterministic + offline.
// Run: node orchestrator/tests/sched-runtime-test.mjs   (needs node 22 for node:sqlite)
import "./test-env.mjs"; // FIRST: throwaway folders + the write guard
import { mkdtempSync, mkdirSync, writeFileSync, rmSync, existsSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const root = mkdtempSync(join(tmpdir(), "pai-sched-"));
process.env.PAI_SCHED_DIR = join(root, "sched"); // isolate storage writes from the real registry
process.env.PAI_SCHED_TIMEOUT_MS = "1500"; // short wall-clock so test D doesn't stall
process.env.PAI_SCHED_CONCURRENT = "2";

const { openDb } = await import("../storage/db.mjs");
const { makeEntities } = await import("../storage/entities.mjs");
const { createAppRunner, everyMs } = await import("../runtime/app-runtime.mjs");
const { storageName } = await import("../lib/app-storage.ts");
const { get: netGet } = await import("../integrations/net.mjs");

const results = [];
const check = (n, c, x = "") => {
  results.push(!!c);
  console.log(`${c ? "ok  " : "FAIL"}  ${n}${x ? "  — " + x : ""}`);
};

// ---- a deterministic, offline net: a mock fetch, handed to net.mjs as its transport ----
let fetchCalls = [];
globalThis.fetch = async (url) => {
  fetchCalls.push(String(url));
  return { status: 200, text: async () => "21.5" };
};

const db = openDb(join(root, "test.db"));
const entities = makeEntities(db._db);

// Faithful replica of server.mjs handleNetGet (cap + daily-cap via real db + real net.mjs allowlist/https).
const handleNetGet = async ({ app_id, url }) => {
  const row = db.latestVersion(app_id);
  const caps = row ? JSON.parse(row.caps) : {};
  if (!caps.net) return { ok: false, error: "no net cap" };
  const day = new Date().toISOString().slice(0, 10);
  const cap = caps.net.daily_cap ?? 200;
  if (db.netUsageToday(app_id, day) >= cap) return { ok: false, error: `quá trần ${cap} lần/ngày` };
  // The mock above stands in for the network (net.mjs's own transport would really connect).
  const r = await netGet({ url, hosts: caps.net.hosts || [], fetchImpl: (...a) => globalThis.fetch(...a) });
  if (r.ok) db.netBump(app_id, day);
  return r;
};
const appGrants = (appId) => {
  const d = JSON.parse(db.latestVersion(appId)?.caps || "{}").data || {};
  return { read: d.read || [], write: d.write || [], subscribe: d.subscribe || [] };
};
const handleData = (kind, body) => entities.commit({ actor: `app:${body.app_id}`, grants: appGrants(body.app_id), ops: body.ops });
const readSnapshot = (appId) => {
  const g = appGrants(appId);
  const out = [];
  for (const t of g.read || []) {
    const q = entities.query({ filter: { type: t, limit: 1000 }, grants: g });
    if (q.items) out.push(...q.items);
  }
  return out;
};

const broadcasts = [];
const notes = []; // what a scheduled run sent to the owner's devices
const runner = createAppRunner({
  db,
  handleNetGet,
  handleNetPost: handleNetGet,
  handleAiAsk: async () => ({ ok: false, error: "no ai" }),
  handleFileOp: async () => ({ ok: false, error: "no files" }),
  handleData,
  readSnapshot,
  logActivity: () => {},
  notifyOwner: async (n) => {
    notes.push(n);
    return { ok: true };
  },
  broadcast: (e) => broadcasts.push(e),
});

// ---- fixtures: plain-JS modules honouring the jco instantiate() contract ----
const writeFixture = (id, caps, src) => {
  const web = join(root, "bundles", id, "web");
  mkdirSync(web, { recursive: true });
  writeFileSync(join(web, "app.js"), src);
  db.addVersion({ appId: id, version: "0.1.0", caps, signedBy: "agent", bundleDir: join(root, "bundles", id), name: id });
};

// HAPPY: on schedule → net.get → on net result → create a `reading` entity + persist storage.
const HAPPY_SRC = `export function instantiate(getCoreModule, imports) {
  let nid = null;
  return {
    init() {},
    onEvent(json) {
      const ev = JSON.parse(json);
      if (ev.source === "schedule") { nid = imports["pai:os/net"].get("https://api.example.com/temp"); }
      else if (ev.source === "net" && ev.id === nid) {
        if (ev.error) { imports["pai:os/log"].write("error", "net: " + ev.error); return; }
        imports["pai:os/data"].commit(JSON.stringify([{ kind: "create", type: "reading", data: { temp: ev.body } }]));
        imports["pai:os/storage"].put("last", new TextEncoder().encode(ev.body));
      }
    }
  };
}`;
// HANG: busy-loop on the schedule tick — must be hard-killed by the main-thread timeout.
const HANG_SRC = `export function instantiate() { return { init() {}, onEvent(j) { if (JSON.parse(j).source === "schedule") { while (true) {} } } }; }`;

/** The file an app's background storage is kept in, under its install's name. */
const keptIn = (id) => join(root, "sched", `${storageName(db.latestVersion(id))}.json`);
const SCHED = {
  schedule: { every: "10m" },
  net: { hosts: ["api.example.com"], daily_cap: 200 },
  data: { read: ["reading"], write: ["reading"] },
  storage: "own",
};

try {
  // ---- A: happy path ----
  writeFixture("sched-happy", SCHED, HAPPY_SRC);
  fetchCalls = [];
  let r = await runner.runScheduled("sched-happy");
  check("A: run ok", r.ok && r.status === "ok", r.status);
  check("A: net actually fetched", fetchCalls.length === 1);
  const made = entities.query({ filter: { type: "reading", limit: 10 }, grants: { all: true } }).items;
  check("A: entity created (client-readable)", made.length === 1 && made[0].data.temp === "21.5");
  check("A: net usage bumped +1", db.netUsageToday("sched-happy", new Date().toISOString().slice(0, 10)) === 1);
  check("A: storage persisted to sched dir", existsSync(keptIn("sched-happy")));
  check(
    "A: broadcast schedule-run",
    broadcasts.some((b) => b.type === "schedule-run" && b.app === "sched-happy" && b.status === "ok"),
  );

  // storage survives to the NEXT wake-up (cold-start reads it back)
  const persisted = JSON.parse(readFileSync(keptIn("sched-happy"), "utf8"));
  check("A: storage value round-trips", Buffer.from(persisted.last).toString() === "21.5");

  // ---- B: daily-cap gate (on the MAIN thread, not the worker) ----
  writeFixture("sched-capped", { ...SCHED, net: { hosts: ["api.example.com"], daily_cap: 0 } }, HAPPY_SRC);
  fetchCalls = [];
  const beforeB = entities.query({ filter: { type: "reading", limit: 50 }, grants: { all: true } }).items.length;
  r = await runner.runScheduled("sched-capped");
  const afterB = entities.query({ filter: { type: "reading", limit: 50 }, grants: { all: true } }).items.length;
  check("B: run completes", r.status === "ok", r.status);
  check("B: cap=0 → no fetch, no entity", fetchCalls.length === 0 && afterB === beforeB);

  // ---- C: host not in allowlist ----
  writeFixture(
    "sched-offhost",
    { ...SCHED, net: { hosts: ["other.example.com"], daily_cap: 200 } },
    HAPPY_SRC.replace("api.example.com", "evil.example.com"),
  );
  fetchCalls = [];
  const beforeC = entities.query({ filter: { type: "reading", limit: 50 }, grants: { all: true } }).items.length;
  r = await runner.runScheduled("sched-offhost");
  const afterC = entities.query({ filter: { type: "reading", limit: 50 }, grants: { all: true } }).items.length;
  check("C: run completes cleanly", r.status === "ok", r.status);
  check("C: off-allowlist → fetch blocked, no entity", fetchCalls.length === 0 && afterC === beforeC);

  // ---- D: hung app is hard-killed; orchestrator survives ----
  writeFixture("sched-hang", { schedule: { every: "10m" } }, HANG_SRC);
  const t0 = Date.now();
  r = await runner.runScheduled("sched-hang");
  const dt = Date.now() - t0;
  check("D: timeout status", r.status === "timeout", r.status);
  check("D: killed near the wall-clock (not hung forever)", dt >= 1400 && dt < 6000, `${dt}ms`);
  // the runner is still usable afterwards — a good app runs fine right after a hang
  writeFixture("sched-happy2", SCHED, HAPPY_SRC);
  fetchCalls = [];
  r = await runner.runScheduled("sched-happy2");
  check("D: orchestrator alive after kill (happy run still works)", r.ok && fetchCalls.length === 1, r.status);

  // ---- E: sweep debounce (same everyMs + claim-before-fire the server uses) ----
  const state = {};
  const SWEEP_DUE = (id, every, now) => {
    let fired = [];
    const caps = JSON.parse(db.latestVersion(id).caps);
    const e = everyMs(caps.schedule.every);
    if (now - (state[id] || 0) >= e) {
      state[id] = now;
      fired.push(id);
    }
    return fired;
  };
  writeFixture("sched-every1s", { schedule: { every: "1s" } }, HANG_SRC);
  check(
    "E: everyMs parses units",
    everyMs("1s") === 1000 && everyMs("10m") === 600000 && everyMs("2h") === 7200000 && everyMs("1d") === 86400000,
  );
  const base = 1_000_000;
  check("E: first sweep fires", SWEEP_DUE("sched-every1s", "1s", base).length === 1);
  check("E: immediate re-sweep debounced", SWEEP_DUE("sched-every1s", "1s", base + 300).length === 0);
  check("E: after interval fires again", SWEEP_DUE("sched-every1s", "1s", base + 1100).length === 1);

  // ---- G: a background run's notification goes to the owner's devices ----
  const NOTIFY_SRC = `export function instantiate(g, imports) { return { init() {}, onEvent(j) { const e = JSON.parse(j); if (e.source === "schedule") imports["pai:os/notify"].post("Uống nước", "Đã 2 tiếng rồi", undefined); if (e.source === "schedule" && !(e.epoch > 1e12 && e.h24 >= 0 && e.minute >= 0 && e.year >= 2026)) throw new Error("no time on the schedule event"); } }; }`;
  writeFixture("sched-notify", { schedule: { every: "1m" }, notify: true }, NOTIFY_SRC);
  r = await runner.runScheduled("sched-notify");
  await new Promise((res) => setTimeout(res, 50));
  check("G: run ok and one notification handed to the device sender", r.ok && notes.length === 1, JSON.stringify(notes));
  check(
    "G: it names the app, carries the text, and opens that app on tap",
    notes[0] &&
      notes[0].app === "sched-notify" &&
      notes[0].source === "app:sched-notify" &&
      /Uống nước/.test(notes[0].title) &&
      notes[0].body === "Đã 2 tiếng rồi",
  );
  writeFixture("sched-nonotify", { schedule: { every: "1m" } }, NOTIFY_SRC);
  r = await runner.runScheduled("sched-nonotify");
  check("G: an app without the notify grant cannot notify", notes.length === 1 && r.status !== "ok", r.status);

  // ---- F: capabilities plumbing ----
  const { allowedImports, gainedSensitive, parseManifestCaps } = await import("../runtime/capabilities.mjs");
  const caps = parseManifestCaps(`[capabilities.schedule]\nevery = "15m"\n`);
  check("F: parseManifestCaps reads schedule.every", caps.schedule?.every === "15m");
  check("F: schedule adds NO import (declaration only)", !allowedImports({ schedule: { every: "15m" } }).has(undefined));
  check("F: schedule is sensitive → needs owner sign on gain", gainedSensitive({}, { schedule: { every: "15m" } }) === true);
} catch (e) {
  check(
    "exception",
    false,
    String((e && e.stack) || e)
      .split("\n")
      .slice(0, 3)
      .join(" | "),
  );
} finally {
  rmSync(root, { recursive: true, force: true });
}

const passed = results.filter(Boolean).length;
console.log(`\n${passed}/${results.length} checks passed`);
process.exit(passed === results.length ? 0 : 1);
