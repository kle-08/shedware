// DEV reset: wipe every installed app + all user data (chat, notes, files, custom
// workspaces) + uploaded blobs, then re-seed a fresh board. Destructive, owner-only.
// Keeps R2 backups/ (the safety net). Used by POST /purge and runnable directly.
import { paths } from "../config/paths.ts";
import { rmSync, existsSync, readdirSync, statSync } from "node:fs";
import { join } from "node:path";
import { REPO, regenWebRegistry } from "../build/pipeline.mjs";
import { nukePrefix } from "./file.mjs";
import { loadR2 } from "./r2.mjs";

const WEB_APPS = paths.webApps();
const REGISTRY = paths.registry();

// What a wipe removes from the file store: the owner's uploads, each app's and the shared files, and the
// previews made of uploaded images (files/thumbs.ts). backups/ is kept.
export const WIPED_PREFIXES = ["uploads/", "apps/", "shared/", "thumbs/"];

/** Remove every stored file a wipe covers. `error` when the store did not let all of them go. */
export const wipeBlobs = async (store) => {
  const out = { files: 0, error: "" };
  if (!loadR2()) return out;
  for (const p of WIPED_PREFIXES) {
    const r = await nukePrefix(p, store);
    out.files += r.deleted;
    if (!r.ok) out.error = `${p}: ${r.error}`;
  }
  return out;
};

/** Wipe everything the OS created and re-seed a fresh board. Returns a summary. */
export const purgeAll = async ({ db, entities }) => {
  // Every installed app id: DB-registered + any installed web dir (fixtures, orphans).
  const ids = new Set(db.allApps().map((a) => a.app_id));
  if (existsSync(WEB_APPS)) {
    for (const n of readdirSync(WEB_APPS)) {
      if (n !== "registry.json" && statSync(join(WEB_APPS, n)).isDirectory()) ids.add(n);
    }
  }
  for (const id of ids) {
    rmSync(join(WEB_APPS, id), { recursive: true, force: true });
    rmSync(join(REGISTRY, id), { recursive: true, force: true });
  }
  rmSync(paths.trash(), { recursive: true, force: true }); // nothing wiped can be restored
  // All entities + oplog (chat/notes/files/workspaces/shell/…) + per-app bookkeeping.
  db._db.exec(
    "DELETE FROM entities; DELETE FROM oplog; DELETE FROM app_usage; DELETE FROM ai_usage; DELETE FROM net_usage; DELETE FROM file_usage; DELETE FROM fixes; DELETE FROM requests; DELETE FROM registry; DELETE FROM app_kv;",
  );
  // Uploaded + app/shared blobs and image previews on R2 (keep backups/).
  const blobs = await wipeBlobs();
  // Fresh activity feed + no stale error/fuzz/schedule signals.
  for (const f of ["activity.log", "reports.log", "fuzz-cache.json", "scheduler.json"]) {
    rmSync(join(REGISTRY, f), { force: true });
  }
  // Re-seed a first-run board (default home + workspaces + shell settings).
  entities.seedCoreTypes();
  entities.seedDefaultShell();
  regenWebRegistry();
  return { ok: true, apps: ids.size, blobs: blobs.files, ...(blobs.error ? { error: blobs.error } : {}) };
};

// Run directly (server stopped) to wipe on disk: `node orchestrator/purge.mjs`
if (import.meta.url === `file://${process.argv[1]}`) {
  const { openDb } = await import("./db.mjs");
  const { makeEntities } = await import("./entities.mjs");
  const db = openDb(paths.db());
  const entities = makeEntities(db._db);
  const r = await purgeAll({ db, entities });
  console.log("PURGED:", JSON.stringify(r));
  db._db.close();
}
