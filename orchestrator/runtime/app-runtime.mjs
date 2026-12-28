// Main-thread driver + mediator for the `schedule` runtime (docs/background-jobs.md). It wakes a scheduled app
// in a disposable worker_thread (sched-worker.mjs), mediates its privileged calls through the SAME
// handlers the interactive client uses (so caps/allowlist/daily-caps are enforced in one place), caps the
// wall-clock with a hard terminate(), and persists the app's server-side storage KV.
//
// This is the server mirror of host-web/js/sandbox.js: there the trusted shell bridges the sandboxed
// iframe; here the trusted orchestrator bridges the sandboxed worker.
import { log } from "../lib/log.ts";
import { storageName } from "../lib/app-storage.ts";
import { settings } from "../config/settings.ts";
import { paths } from "../config/paths.ts";
import { Worker } from "node:worker_threads";
import { readFileSync, writeFileSync, existsSync, mkdirSync, renameSync } from "node:fs";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { REPO } from "../build/pipeline.mjs";
import { declsNear } from "./app-imports.mjs";
import { makeT } from "../i18n/i18n.mjs";
import { MESSAGES } from "../i18n/messages/core.mjs";

const t = makeT(MESSAGES);

const HERE = dirname(fileURLToPath(import.meta.url));
const WORKER = join(HERE, "sched-worker.mjs");
const SCHED_DIR = paths.state("PAI_SCHED_DIR", "sched");
const VALUE_MAX = 65536;

const storagePath = (name) => join(SCHED_DIR, `${name}.json`); // name: lib/app-storage.ts

/** Load an app's server-side storage KV as { key: Uint8Array }. Separate from the device's IndexedDB. */
const loadStorage = (appId) => {
  try {
    const raw = JSON.parse(readFileSync(storagePath(appId), "utf8"));
    const out = {};
    for (const k of Object.keys(raw)) out[k] = Uint8Array.from(raw[k]); // stored as number[] (JSON)
    return out;
  } catch {
    return {};
  }
};

/** Persist the storage KV atomically (write temp + rename), values as number[] for JSON. */
const saveStorage = (appId, buf) => {
  try {
    mkdirSync(SCHED_DIR, { recursive: true });
    const obj = {};
    for (const k of Object.keys(buf)) {
      const v = buf[k];
      if (v != null) obj[k] = Array.from(v instanceof Uint8Array ? v : new Uint8Array(v));
    }
    const tmp = storagePath(appId) + ".tmp";
    writeFileSync(tmp, JSON.stringify(obj));
    renameSync(tmp, storagePath(appId));
  } catch {
    /* best-effort; a lost write just re-cold-starts next wake-up */
  }
};

/**
 * @param {Object} d
 * @param {Object} d.db
 * @param {Function} d.handleNetGet  async ({app_id,url}) -> {ok,status,body,error}
 * @param {Function} d.handleNetPost async ({app_id,url,body,content_type,method}) -> {ok,...}
 * @param {Function} [d.handleNetRequest] async ({app_id,req}) -> {ok,status,body,error} — net::request (method, headers, body)
 * @param {Function} d.handleAiAsk   async ({app_id,prompt}) -> {ok,text,error}
 * @param {Function} d.handleFileOp  async (op,{app_id,...}) -> {ok,content,keys,error}
 * @param {Function} [d.handleConnectorOp] async ({app_id,connector,op}) -> {ok,result,error}
 * @param {Function} d.handleData    (kind,{app_id,ops}) -> {ok,...}
 * @param {Function} [d.readSnapshot] (appId) -> entity[] the app may read
 * @param {Function} [d.logActivity]
 * @param {Function} [d.broadcast]
 * @returns {{runScheduled: (appId:string)=>Promise<Object>, inflightCount: ()=>number}}
 */
export const createAppRunner = ({
  db,
  handleNetGet,
  handleNetPost,
  handleNetRequest,
  handleAiAsk,
  handleFileOp,
  handleBucketOp,
  handleConnectorOp,
  handleData,
  readSnapshot,
  logActivity = () => {},
  notifyOwner = null,
  appStorage = null,
  broadcast = () => {},
}) => {
  const inflight = new Set();
  const MAX_CONCURRENT = settings.num("PAI_SCHED_CONCURRENT");
  // A run that asks the AI or an external service waits on them, so it gets a longer leash than a pure
  // fetch-and-store run. PAI_SCHED_TIMEOUT_MS overrides both.
  const timeoutFor = (caps) => Number(settings.raw("PAI_SCHED_TIMEOUT_MS")) || (caps.ai || caps.connector ? 180000 : 30000);

  const runScheduled = async (appId) => {
    if (inflight.has(appId)) return { ok: false, status: "busy" };
    if (inflight.size >= MAX_CONCURRENT) return { ok: false, status: "saturated" };
    const row = db.latestVersion(appId);
    if (!row) return { ok: false, status: "unknown", error: "no such app" };
    let caps = {};
    try {
      caps = JSON.parse(row.caps);
    } catch {
      /* not there or not valid JSON: keep the default */
    }
    if (!caps.schedule) return { ok: false, status: "no-schedule" };
    const webDir = join(row.bundle_dir, "web");
    if (!existsSync(join(webDir, "app.js"))) return { ok: false, status: "no-bundle", error: "missing bundle" };

    inflight.add(appId);
    const RUN_TIMEOUT_MS = timeoutFor(caps);
    // The app's REAL storage — the same keys the on-screen app reads and writes (`appStorage`, the
    // orchestrator's per-app store). A background run that had its own private copy could not see what the
    // owner entered on screen (a reminder list), nor could the screen see what the run recorded. Keys left
    // in the old per-run file are still read, once, for apps that ran before this.
    const name = storageName(row);
    const storage = appStorage ? { ...loadStorage(name), ...appStorage.load(row) } : loadStorage(name);
    const dirty = new Map(); // key -> bytes | null, what THIS run wrote
    const entities = readSnapshot ? readSnapshot(appId) : [];

    return await new Promise((resolve) => {
      const worker = new Worker(WORKER, {
        workerData: { webDir, appId, caps, storage, entities, valueMax: VALUE_MAX, decls: declsNear(webDir) },
        resourceLimits: { maxOldGenerationSizeMb: 128 },
      });
      const storageBuf = { ...storage };
      const pending = new Map(); // id -> result message type, for a synthetic error on timeout
      let settled = false;

      const done = (result) => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        if (appStorage) {
          for (const [k, v] of dirty) {
            try {
              appStorage.save(row, k, v); // refused when the app was deleted meanwhile, also if it was made again
            } catch (e) {
              log.warn("runtime/app-runtime", "appStorage.save failed", e);
            }
          }
        } else saveStorage(name, storageBuf);
        worker.terminate();
        inflight.delete(appId);
        broadcast({ type: "schedule-run", app: appId, status: result.status });
        resolve({ ok: result.status === "ok", ...result });
      };

      const timer = setTimeout(() => {
        // Unblock any request the app is still awaiting (avoid jco's deadlock trap) THEN hard-kill.
        for (const [id, kind] of pending) worker.postMessage({ type: kind, id, error: "timeout", ok: false });
        logActivity("schedule", t("sched.timeout", { name: db.appName(appId) || appId, ms: RUN_TIMEOUT_MS }));
        done({ status: "timeout" });
      }, RUN_TIMEOUT_MS);

      worker.on("message", async (m) => {
        if (!m || settled) return;
        try {
          if (m.type === "net-get") {
            pending.set(m.id, "net-result");
            const r = await handleNetGet({ app_id: appId, url: m.url });
            if (!settled)
              worker.postMessage({
                type: "net-result",
                id: m.id,
                status: r.status,
                body: r.body,
                headers: r.headers,
                error: r.ok ? null : r.error,
              });
            pending.delete(m.id);
          } else if (m.type === "net-post") {
            pending.set(m.id, "net-result");
            const r = await handleNetPost({
              app_id: appId,
              url: m.url,
              body: m.body,
              content_type: m.content_type,
              method: m.method,
              unattended: true, // nobody is watching a scheduled run: a send needs its own grant
            });
            if (!settled)
              worker.postMessage({
                type: "net-result",
                id: m.id,
                status: r.status,
                body: r.body,
                headers: r.headers,
                error: r.ok ? null : r.error,
              });
            pending.delete(m.id);
          } else if (m.type === "net-request") {
            pending.set(m.id, "net-result");
            const r = handleNetRequest
              ? await handleNetRequest({ app_id: appId, req: m.req, unattended: true })
              : { ok: false, error: "net::request is not available in this run" };
            if (!settled)
              worker.postMessage({
                type: "net-result",
                id: m.id,
                status: r.status,
                body: r.body,
                headers: r.headers,
                error: r.ok ? null : r.error,
              });
            pending.delete(m.id);
          } else if (m.type === "ai-ask") {
            pending.set(m.id, "ai-result");
            const r = await handleAiAsk({ app_id: appId, prompt: m.prompt });
            if (!settled) worker.postMessage({ type: "ai-result", id: m.id, text: r.text, error: r.ok ? null : r.error });
            pending.delete(m.id);
          } else if (m.type === "file-op") {
            pending.set(m.id, "file-result");
            const r = await handleFileOp(m.op, {
              app_id: appId,
              install: row.install || "",
              key: m.key,
              content: m.content,
              prefix: m.prefix,
            });
            if (!settled)
              worker.postMessage({
                type: "file-result",
                id: m.id,
                op: m.op,
                ok: r.ok,
                content: r.content,
                keys: r.keys,
                items: r.items,
                error: r.ok ? null : r.error,
              });
            pending.delete(m.id);
          } else if (m.type === "bucket-op") {
            pending.set(m.id, "bucket-result");
            const r = handleBucketOp
              ? await handleBucketOp(m.op, { app_id: appId, key: m.key, content: m.content, content_type: m.contentType, prefix: m.prefix })
              : { ok: false, error: t("sched.noBucket") };
            if (!settled)
              worker.postMessage({
                type: "bucket-result",
                id: m.id,
                op: m.op,
                ok: r.ok,
                body: r.body,
                keys: r.keys,
                items: r.items,
                key: r.key,
                prefix: r.prefix,
                error: r.ok ? null : r.error,
              });
            pending.delete(m.id);
          } else if (m.type === "connector-op") {
            // Same gate as the interactive path: the app's own connector grants + the registry's allow-list.
            pending.set(m.id, "connector-result");
            const r = handleConnectorOp
              ? await handleConnectorOp({ app_id: appId, connector: m.connector, op: m.op })
              : { ok: false, error: t("sched.noConnector") };
            if (!settled)
              worker.postMessage({
                type: "connector-result",
                id: m.id,
                ok: !!r.ok,
                result: r.result ?? null,
                error: r.ok ? null : r.error,
              });
            pending.delete(m.id);
          } else if (m.type === "locate") {
            // A scheduled run happens on the server, with no device to ask.
            worker.postMessage({ type: "location-result", id: m.id, ok: false, error: t("sched.noDevice") });
          } else if (m.type === "data-commit") {
            handleData("commit", { app_id: appId, ops: m.ops });
          } else if (m.type === "storage-write") {
            if (m.value == null) delete storageBuf[m.key];
            else storageBuf[m.key] = m.value;
            dirty.set(m.key, m.value == null ? null : m.value);
          } else if (m.type === "log") {
            logActivity("schedule", `${db.appName(appId) || appId}: ${String(m.message).slice(0, 200)}`);
          } else if (m.type === "notify") {
            // A background run has no screen: its notification goes to the owner's devices (bounded per app
            // by the orchestrator) and is kept in the activity feed either way.
            const appName = db.appName(appId) || appId;
            logActivity("schedule", `${appName} 🔔 ${m.title}`);
            if (notifyOwner)
              Promise.resolve(
                notifyOwner({
                  source: "app:" + appId,
                  app: appId,
                  title: `${appName}: ${String(m.title || "").slice(0, 100)}`,
                  body: String(m.body || ""),
                }),
              )
                .then((r) => {
                  if (r && r.limited) logActivity("schedule", t("sched.notifyLimited", { name: appName }));
                })
                .catch(() => {});
          } else if (m.type === "done") {
            done({ status: "ok", stats: m.stats });
          } else if (m.type === "error") {
            logActivity("schedule", t("sched.error", { name: db.appName(appId) || appId, message: String(m.message).slice(0, 160) }));
            done({ status: "error", error: m.message });
          }
        } catch (e) {
          done({ status: "error", error: String((e && e.message) || e) });
        }
      });
      worker.on("error", (e) => done({ status: "error", error: String((e && e.message) || e) }));
      worker.on("exit", () => {
        if (!settled) done({ status: "exit" });
      });
    });
  };

  return { runScheduled, inflightCount: () => inflight.size };
};

/** Parse a schedule interval like "30s" / "10m" / "1h" / "1d" → ms. Defaults to 1h on anything odd. */
// How often a schedule runs: defined beside the capability it belongs to.
export { everyMs } from "./capabilities.mjs";
