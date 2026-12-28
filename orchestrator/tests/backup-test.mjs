// A backup holds the owner's data and comes back: entities, the oplog, the app registry rows and every app's
// own storage (which it used to leave out), through the restore tool, into a new database.
// Run: node orchestrator/tests/backup-test.mjs
import "./test-env.mjs"; // FIRST: throwaway folders + the write guard
import { openDb } from "../storage/db.mjs";
import { makeEntities, ALL_GRANTS } from "../storage/entities.mjs";
import { snapshot, restoreInto, loadLocal, TABLES } from "../storage/backup.mjs";
import { spawnSync } from "node:child_process";
import { existsSync, rmSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { fileURLToPath } from "node:url";

let pass = 0,
  fail = 0;
const ok = (c, m) => {
  console.log((c ? "ok    " : "FAIL  ") + m);
  c ? pass++ : fail++;
};
const tmp = (name) => join(tmpdir(), `pai-backup-${process.pid}-${name}.db`);
const src = tmp("src"),
  viaFn = tmp("fn"),
  viaTool = tmp("tool");
const TOOL = fileURLToPath(new URL("../../tools/restore-backup.mjs", import.meta.url));

try {
  const db = openDb(src);
  const E = makeEntities(db._db);
  E.seedCoreTypes();
  for (let i = 1; i <= 5; i++)
    E.commit({ actor: "owner", grants: ALL_GRANTS, ops: [{ kind: "create", type: "note", data: { text: `fact ${i}` } }] });
  // An app's own storage: bytes, including ones that are not text.
  const bytes = Uint8Array.from({ length: 256 }, (_, i) => i);
  db.appKvSet("reading-list", "samples-added", new TextEncoder().encode("1"));
  db.appKvSet("reading-list", "blob", bytes);
  db.appKvSet("habits", "seeded", new TextEncoder().encode("yes"));

  db.addVersion({ appId: "habits", version: "1", caps: {}, signedBy: "owner", bundleDir: "/x", name: "Habits" });

  const r = await snapshot(db);
  ok(TABLES.includes("app_kv") && r.kv === 3, `the backup counts apps' own storage (${r.kv} rows)`);
  ok(r.entities >= 5 && r.oplog >= 5, `…and the entities and the oplog (${r.entities}, ${r.oplog})`);
  ok(
    r.r2 === null && r.copy === "folder",
    `with no bucket the second copy is reported as a folder, not as "R2 uploaded" (${r.r2}, ${r.copy})`,
  );

  const data = loadLocal(r.file);
  ok(
    data.app_kv.every((row) => row.value && typeof row.value.$b64 === "string"),
    "bytes are written as base64 (a Uint8Array used to become an object of numbered keys)",
  );

  // Restore through the function.
  const fresh = openDb(viaFn);
  const written = restoreInto(fresh, data);
  const kv = Object.fromEntries(fresh.appKvAll("reading-list").map((x) => [x.key, x.value]));
  ok(written.app_kv === 3 && written.entities === r.entities, "restore writes every row back");
  ok(
    Buffer.from(kv["blob"]).equals(Buffer.from(bytes)) && new TextDecoder().decode(kv["samples-added"]) === "1",
    "an app's stored bytes come back exactly",
  );
  ok(
    fresh.latestVersion("habits").install === db.latestVersion("habits").install,
    "an app comes back as the same install: it finds what it kept",
  );
  const notes = makeEntities(fresh._db).query({ filter: { type: "note", limit: 50 }, grants: ALL_GRANTS }).items;
  ok(notes.length === 5 && notes.some((n) => n.data.text === "fact 3"), "the owner's notes come back");

  // Restore through the tool: into a new file, never over an existing one.
  const run = (...args) => spawnSync(process.execPath, [TOOL, ...args], { encoding: "utf8" });
  const file = join(process.env.PAI_BACKUP_DIR, r.file);
  const first = run(file, viaTool);
  ok(first.status === 0 && existsSync(viaTool) && /app_kv\s+3 row/.test(first.stdout), "the restore tool writes a new database");
  const again = run(file, viaTool);
  ok(again.status === 1 && /already exists/.test(again.stderr), "…and refuses to write over an existing file");
  const bad = run(src, tmp("never"));
  ok(bad.status === 1 && !existsSync(tmp("never")), "a file that is not a backup is refused and nothing is created");
  const restored = openDb(viaTool);
  ok(restored.appKvAll("habits").length === 1, "the database the tool wrote holds the apps' storage");

  // A backup made before app_kv was included still restores.
  const old = { ...data };
  delete old.app_kv;
  const oldDb = openDb(tmp("old"));
  ok(
    restoreInto(oldDb, old).app_kv === 0 && oldDb.appKvAll("habits").length === 0,
    "an older backup with no app storage restores without it",
  );
} finally {
  for (const n of ["src", "fn", "tool", "never", "old"]) rmSync(tmp(n), { force: true });
}
console.log(`\n${pass}/${pass + fail} checks passed`);
process.exit(fail ? 1 : 0);
