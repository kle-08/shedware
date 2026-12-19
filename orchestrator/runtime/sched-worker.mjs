// Worker-thread half of the `schedule` runtime. Runs ONE scheduled wake-up of ONE untrusted WASM app,
// then exits. The mirror of host-web/js/sdk.js, but server-side: it builds the pai:os imports for the
// app's granted caps (shared with the playtest harness via app-imports.mjs), instantiates the jco bundle,
// calls init() + onEvent{source:"schedule"}, and drives the async request/result round-trip
// (net/ai/files) until the app goes quiescent.
//
// SECURITY: this worker is handed no database handle and no capability of its own: every privileged effect
// is a message to the main thread (app-runtime.mjs), which enforces caps/allowlist/daily-caps — the SAME
// handlers the interactive client path uses. That is a convention, not a wall: a worker thread has the whole
// process's privileges (fs, network, child processes). What limits the APP is that it only gets the import
// objects for its granted capabilities (docs/security-claims.md §6, AUDIT.md S19). The only hard interrupt for a hung WASM app is
// worker.terminate() from the main thread (Node's WebAssembly has no epoch/fuel interruption), so this
// worker is deliberately disposable: one wake-up, one process, then gone.
import { parentPort, workerData } from "node:worker_threads";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { buildImports } from "./app-imports.mjs";

const { webDir, caps, storage = {}, entities = [], valueMax = 65536, decls = {} } = workerData;
const MAX_ROUNDS = 64; // bound a result→request→result loop (an app that re-fires on every answer)

const post = (m) => parentPort.postMessage(m);
const rid = (p) => p + Math.random().toString(36).slice(2, 10);
const entId = () => {
  const B = "0123456789ABCDEFGHJKMNPQRSTVWXYZ";
  let s = "";
  for (let i = 0; i < 26; i++) s += B[Math.floor(Math.random() * 32)];
  return "ent_" + s;
};
const nowIso = () => new Date().toISOString();

// Request ids the app is waiting on (net/ai/files). The wake-up is "done" when this drains.
const pending = new Set();
let rounds = 0;
let finished = false;
let appRef = null;
const finish = (extra = {}) => {
  if (finished) return;
  finished = true;
  post({ type: "done", stats: { rounds, ...extra } });
};
const fail = (message) => {
  if (finished) return;
  finished = true;
  post({ type: "error", message: String(message).slice(0, 500) });
};
const maybeDone = () => {
  if (!finished && pending.size === 0) finish();
};

// pai:os imports, built only for granted caps (shared with playtest). The schedule runtime drops UI
// (no display on the VM) and uses real time + random entity ids.
const imports = buildImports({ post, caps, storage, entities, valueMax, pending, rid, entId, nowIso, decls });

// Deliver an async result to the app, then re-check quiescence. Any throw from the app is reported but
// doesn't crash the worker (the wake-up just ends).
const deliver = (eventObj) => {
  if (finished || !appRef) return;
  rounds++;
  try {
    appRef.onEvent(JSON.stringify(eventObj));
  } catch (err) {
    post({ type: "log", level: "error", message: "onEvent: " + String((err && err.message) || err) });
  }
  if (rounds >= MAX_ROUNDS) return finish({ capped: true });
  maybeDone();
};

parentPort.on("message", (m) => {
  if (!m) return;
  if (m.type === "net-result") {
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
});

const boot = async () => {
  const mod = await import(pathToFileURL(join(webDir, "app.js")).href);
  const getCoreModule = (name) => WebAssembly.compile(readFileSync(join(webDir, name)));
  const app = await mod.instantiate(getCoreModule, imports);
  appRef = app;
  const r = app.init && app.init();
  if (r && typeof r.then === "function") await r;
  // The wake-up tick, with the time: an app has no clock of its own, and a reminder has to know when it is.
  // Same ASCII/numeric fields as the on-screen timer tick, in the server's local time.
  const d = new Date(),
    h24 = d.getHours();
  app.onEvent(
    JSON.stringify({
      source: "schedule",
      epoch: d.getTime(),
      h24,
      h12: ((h24 + 11) % 12) + 1,
      minute: d.getMinutes(),
      second: d.getSeconds(),
      ampm: h24 < 12 ? "AM" : "PM",
      weekday: d.getDay(),
      day: d.getDate(),
      month: d.getMonth() + 1,
      year: d.getFullYear(),
    }),
  );
  maybeDone(); // no async caps / no requests issued → done right away
};

boot().catch((err) => fail((err && (err.payload || err.stack || err.message)) || err));
