// DEV reset: wipe every installed app + all user data (chat, notes, files, custom
// workspaces) + uploaded blobs, then re-seed a fresh board. Destructive, owner-only.
// Keeps R2 backups/ (the safety net). Used by POST /purge and runnable directly.
import { paths } from "../config/paths.ts";
import { rmSync, existsSync, readdirSync, statSync } from "node:fs";
import { join } from "node:path";
import { REPO, regenWebRegistry } from "../build/pipeline.mjs";
import { nukeApp } from "./file.mjs";
import { loadR2, list, del } from "./r2.mjs";

const WEB_APPS = paths.webApps();
const REGISTRY = paths.registry();

const nukeR2Prefix = async (prefix) => {
  const cfg = loadR2();
  if (!cfg) return 0;
  try {
    const r = await list(cfg, prefix);
    if (!r.ok) return 0;
    const keys = [...String(r.body).matchAll(/<Key>([^<]+)<\/Key>/g)].map((m) => m[1]);
    for (const k of keys) await del(cfg, k);
    return keys.length;
  } catch {
    return 0;
  }
};

// What a wipe removes from the file store: the owner's uploads, each app's and the shared files, and the
// previews made of uploaded images (files/thumbs.ts). backups/ is kept.
export const WIPED_PREFIXES = ["uploads/", "apps/", "shared/", "thumbs/"];

/** Remove every stored file a wipe covers. Returns how many were removed. */
export const wipeBlobs = async () => {
  let n = 0;
  for (const p of WIPED_PREFIXES) n += await nukeR2Prefix(p);
  return n;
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
    await nukeApp(id).catch(() => {}); // R2 apps/<id>/
  }
  // All entities + oplog (chat/notes/files/workspaces/shell/…) + per-app bookkeeping.
  db._db.exec(
    "DELETE FROM entities; DELETE FROM oplog; DELETE FROM app_usage; DELETE FROM ai_usage; DELETE FROM net_usage; DELETE FROM file_usage; DELETE FROM fixes; DELETE FROM requests;",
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
  return { ok: true, apps: ids.size, blobs };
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
