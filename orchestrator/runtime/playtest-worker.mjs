// Worker-thread half of the PLAYTEST harness (docs/playtest.md, build-loop leg 1). It runs ONE untrusted
// WASM app headless and drives it through a SCRIPTED sequence of events, capturing everything the app
// draws/commits so the main thread can build a trace. The mirror of sched-worker.mjs, with three
// differences: it CAPTURES view/ui/canvas output (the schedule worker drops it), it uses a VIRTUAL clock
// + SEEDED ids (so two runs of the same script produce byte-identical traces), and it is fed events one
// at a time by the driver instead of a single wake-up tick.
//
// SECURITY: identical isolation to the schedule worker — no db, no real network, no fs outside the bundle.
// net/ai/files go to the main thread, where the driver answers them from a deterministic MOCK table (never
// the real handlers), so a playtest is free, offline, reproducible, and side-effect-free. A hung app is
// stopped only by worker.terminate() from the main thread (Node WASM has no fuel/epoch interruption).
import { parentPort, workerData } from "node:worker_threads";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { buildImports } from "./app-imports.mjs";

const { webDir, caps, storage = {}, entities = [], valueMax = 65536, startEpoch = 1700000000000, context = "", decls = {} } = workerData;
const MAX_ROUNDS = 64; // bound a result→request→result loop within a single step

const post = (m) => parentPort.postMessage(m);

// Deterministic request/entity ids + a virtual clock the script advances via ticks.
let ridN = 0,
  entN = 0,
  epoch = startEpoch;
const rid = (p) => p + String(++ridN).padStart(6, "0");
const entId = () => "ent_" + String(++entN).padStart(26, "0");
const nowIso = () => new Date(epoch).toISOString();

// Captured UI — keep the LATEST of each surface; the driver snapshots it at each step boundary.
let lastView = null,
  lastUi = null,
  lastFrame = null;
const asStr = (x) => (typeof x === "string" ? x : JSON.stringify(x));
const ui = {
  present: (doc) => {
    lastView = asStr(doc);
  },
  render: (tree) => {
    lastUi = asStr(tree);
  },
  frame: (scene) => {
    lastFrame = asStr(scene);
  },
};

const pending = new Set();
// The speed the app last set (player::set-rate). Kept here, where the call runs, so that each mocked player
// event carries the speed of the moment it reaches the app, as in the shell; the driver has no use for the call.
let playerRate = 1;
const imports = buildImports({
  post: (m) => (m && m.type === "player-op" && m.op === "rate" ? void (playerRate = m.rate) : post(m)),
  caps,
  storage,
  entities,
  valueMax,
  pending,
  rid,
  entId,
  nowIso,
  ui,
  createdBy: "playtest",
  context,
  decls,
});

let appRef = null;
let awaiting = false; // a step (fired event) is in flight, waiting for its async round-trip to drain
let rounds = 0;
let threw = null; // the last onEvent throw within the current step (surfaced for expectNoPanic)

const finishStep = (extra = {}) => {
  if (!awaiting) return;
  awaiting = false;
  post({ type: "step-done", view: lastView, ui: lastUi, frame: lastFrame, threw, ...extra });
};
// Boot is only "ready" once the async work init() kicked off (a first net/ai fetch) has come back — otherwise
// the driver's first snapshot is the loading screen and the fetched data only shows up one step late.
let booting = false;
const postReady = () => {
  booting = false;
  post({ type: "ready", view: lastView, ui: lastUi, frame: lastFrame });
};
const settleCheck = () => {
  if (booting && pending.size === 0) return postReady();
  if (awaiting && pending.size === 0) finishStep();
};

// Build a 1-second timer tick carrying the virtual epoch + the ASCII time fields the SDK documents.
const timerEvent = () => {
  const d = new Date(epoch);
  const h24 = d.getUTCHours();
  return {
    source: "timer",
    event: "tick",
    epoch,
    h24,
    h12: ((h24 + 11) % 12) + 1,
    minute: d.getUTCMinutes(),
    second: d.getUTCSeconds(),
    ampm: h24 < 12 ? "AM" : "PM",
    weekday: d.getUTCDay(),
    day: d.getUTCDate(),
    month: d.getUTCMonth() + 1,
    year: d.getUTCFullYear(),
  };
};

const fireEvent = (event) => {
  if (!appRef) return;
  awaiting = true;
  rounds = 0;
  threw = null;
  try {
    appRef.onEvent(JSON.stringify(event));
  } catch (err) {
    threw = String((err && err.message) || err);
    post({ type: "log", level: "error", message: "onEvent: " + threw });
  }
  settleCheck();
};

const deliver = (event) => {
  if (!appRef) return;
  rounds++;
  try {
    appRef.onEvent(JSON.stringify(event));
  } catch (err) {
    threw = String((err && err.message) || err);
    post({ type: "log", level: "error", message: "onEvent: " + threw });
  }
  if (rounds >= MAX_ROUNDS) return booting ? postReady() : finishStep({ capped: true });
  settleCheck();
};

parentPort.on("message", (m) => {
  if (!m) return;
  if (m.type === "fire") fireEvent(m.event);
  else if (m.type === "tick") {
    epoch += Number(m.ms) || 1000;
    fireEvent(timerEvent());
  } else if (m.type === "net-result") {
    pending.delete(m.id);
    deliver({ source: "net", id: m.id, status: m.status ?? 0, body: m.body || "", headers: m.headers || {}, error: m.error || null });
  } else if (m.type === "ai-result") {
    pending.delete(m.id);
    deliver({ source: "ai", id: m.id, text: m.text || "", error: m.error || null });
  } else if (m.type === "file-result") {
    pending.delete(m.id);
    deliver({
      source: "files",
      id: m.id,
      op: m.op,
      ok: m.ok ?? false,
      content: m.content ?? null,
      keys: m.keys ?? null,
      items: m.items ?? null,
      error: m.error ?? null,
    });
  } else if (m.type === "bucket-result") {
    pending.delete(m.id);
    deliver({
      source: "bucket",
      id: m.id,
      op: m.op,
      ok: m.ok ?? false,
      body: m.body ?? null,
      keys: m.keys ?? null,
      items: m.items ?? null,
      key: m.key ?? null,
      prefix: m.prefix ?? null,
      error: m.error ?? null,
    });
  } else if (m.type === "connector-result") {
    pending.delete(m.id);
    deliver({ source: "connector", id: m.id, ok: m.ok ?? false, result: m.result ?? null, error: m.error ?? null });
  } else if (m.type === "location-result") {
    pending.delete(m.id);
    deliver({
      source: "location",
      id: m.id,
      ok: m.ok ?? false,
      lat: m.lat ?? null,
      lon: m.lon ?? null,
      accuracy: m.accuracy ?? null,
      error: m.error ?? null,
    });
  }
  // player: the driver mocks the media element and synthesizes playback events (loadedmetadata, timeupdate,
  // ended, …). `done` means the mocked sequence for this play() finished → drain its pending id so the step
  // can settle (seek/pause/resume emit single events with no pending id).
  else if (m.type === "player-event") {
    if (m.done && m.id) pending.delete(m.id);
    deliver({
      source: "player",
      event: m.event,
      position: m.position,
      duration: m.duration,
      paused: m.paused,
      rate: playerRate,
      key: m.key ?? null,
      error: m.error ?? null,
    });
  }
});

const boot = async () => {
  const mod = await import(pathToFileURL(join(webDir, "app.js")).href);
  const getCoreModule = (name) => WebAssembly.compile(readFileSync(join(webDir, name)));
  const app = await mod.instantiate(getCoreModule, imports);
  appRef = app;
  const r = app.init && app.init();
  if (r && typeof r.then === "function") await r;
  booting = true;
  settleCheck(); // initial render captured from init() (+ its first async round-trip)
};

boot().catch((err) => post({ type: "error", message: String((err && (err.payload || err.stack || err.message)) || err).slice(0, 500) }));
