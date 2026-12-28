// Scheduled apps (docs/background-jobs.md): the runner that executes an app in a worker with its real storage and mediated capabilities, and the sweep on the scheduler's tick that wakes every app whose interval has passed.
// Moved out of server.mjs verbatim (AUDIT.md Phase 3).
import type { createAppData } from "../data/app-data.ts";
import type { createBucketAccess } from "../integrations/bucket.ts";
import type { createConnectors } from "../integrations/connectors.ts";
import type { createNotifications } from "../notify/notifications.ts";
import type { createCapHandlers } from "./cap-handlers.ts";
import { storageName } from "../lib/app-storage.ts";
import type { AppRow, CoreDeps } from "../types/os.ts";
import { log } from "../lib/log.ts";
import { renameSync, writeFileSync } from "node:fs";
import { createAppRunner, everyMs } from "./app-runtime.mjs";
import { paths } from "../config/paths.ts";
import { readJsonOr } from "../lib/json-file.ts";

// What this module is given. The core dependencies are typed (types/os.ts); the rest are still `any`.
type Deps = Pick<CoreDeps, "db" | "entities" | "broadcast" | "logActivity" | "tx"> & {
  notifyOwner: ReturnType<typeof createNotifications>["notifyOwner"];
  scheduler: any;
  appGrants: ReturnType<typeof createAppData>["appGrants"];
  handleAppKvSet: ReturnType<typeof createAppData>["handleAppKvSet"];
  handleData: ReturnType<typeof createAppData>["handleData"];
  handleAiAsk: ReturnType<typeof createCapHandlers>["handleAiAsk"];
  handleNetGet: ReturnType<typeof createCapHandlers>["handleNetGet"];
  handleNetPost: ReturnType<typeof createCapHandlers>["handleNetPost"];
  handleNetRequest: ReturnType<typeof createCapHandlers>["handleNetRequest"];
  handleFileOp: ReturnType<typeof createCapHandlers>["handleFileOp"];
  handleBucketOp: ReturnType<typeof createBucketAccess>["handleBucketOp"];
  handleConnectorOp: ReturnType<typeof createConnectors>["handleConnectorOp"];
};

export const createScheduleSweep = ({
  db,
  entities,
  broadcast,
  notifyOwner,
  logActivity,
  scheduler,
  appGrants,
  handleAppKvSet,
  handleData,
  handleAiAsk,
  handleNetGet,
  handleNetPost,
  handleNetRequest,
  handleFileOp,
  handleBucketOp,
  handleConnectorOp,
  tx,
}: Deps) => {
  // ── schedule: background runner (docs/background-jobs.md) ──────────────────────────────────────────────
  // The snapshot of entities a scheduled app may READ — the server mirror of the client's fetchEntities.
  const readSnapshot = (appId: any) => {
    const grants = appGrants(appId);
    const out = [];
    for (const type of grants.read || []) {
      const q = entities.query({ filter: { type, limit: 1000 }, grants });
      if (q.items) out.push(...q.items);
    }
    return out;
  };
  // Mediates a worker's privileged calls through the SAME handlers the client uses → one enforcement path.
  // handleBucketOp is defined later (in the external-bucket block); wrap it so the reference resolves
  // lazily at call time (avoids a TDZ on this const during module eval).
  // A background run reads and writes the app's own storage (the store behind /app/kv), under its limits.
  const appStorage = {
    load: (row: AppRow) => {
      const out: Record<string, Uint8Array> = {};
      for (const r of db.appKvAll(storageName(row))) out[r.key] = new Uint8Array(r.value);
      return out;
    },
    save: (row: AppRow, key: any, value: any) =>
      handleAppKvSet({
        app_id: row.app_id,
        install: row.install || "",
        key,
        value: value == null ? null : Buffer.from(value).toString("base64"),
      }),
  };
  const runner = (createAppRunner as any)({
    db,
    handleNetGet,
    handleNetPost,
    handleNetRequest,
    handleAiAsk,
    handleFileOp,
    handleBucketOp: (op: any, b: any) => handleBucketOp(op, b),
    handleConnectorOp: (b: any) => handleConnectorOp(b),
    handleData,
    readSnapshot,
    logActivity,
    notifyOwner,
    appStorage,
    broadcast,
  });

  // Sweep (runs on the 60s scheduler tick): wake any scheduled app whose interval has elapsed. Claim the
  // last-run BEFORE firing so a duplicate orchestrator / overlapping tick can't double-fire the same app.
  // The last-run times live in memory; the file only carries them across a restart. So a write that fails
  // (disk full, read-only folder) costs persistence, not correctness: it used to be re-read from the file on
  // every tick, so with a failing write every scheduled app fired every 60 seconds (AUDIT.md B21).
  const SCHED_STATE = paths.registry("sched-state.json");
  const state: Record<string, number> = readJsonOr(SCHED_STATE, {});
  let writeFailed = false;
  const saveSchedState = () => {
    try {
      writeFileSync(SCHED_STATE + ".tmp", JSON.stringify(state));
      renameSync(SCHED_STATE + ".tmp", SCHED_STATE);
      writeFailed = false;
    } catch (e) {
      if (!writeFailed)
        log.warn("runtime/schedule-sweep", "could not save the last-run times; they are kept in memory until the next restart", e);
      writeFailed = true; // one warning, not one per tick
    }
  };
  const sweepScheduled = () => {
    const now = Date.now();
    let fired = 0;
    for (const a of db.allApps()) {
      let caps;
      try {
        caps = JSON.parse(a.caps);
      } catch {
        continue;
      }
      if (!caps.schedule) continue;
      if (now - (state[a.app_id] || 0) < everyMs(caps.schedule.every)) continue;
      state[a.app_id] = now; // claim first
      saveSchedState();
      runner.runScheduled(a.app_id).catch(() => {});
      fired++;
    }
    return fired;
  };
  scheduler.register("sched-sweep", 60 * 1000, sweepScheduled);
  return { runner, sweepScheduled };
};
