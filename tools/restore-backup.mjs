// Put a backup back: node tools/restore-backup.mjs <backup.json> <new-database-file>
//
// Restores into a NEW database file and never into an existing one, so a mistake cannot overwrite data. To
// use the result, stop the OS, move the file to where the database lives (docs/configuration.md) and start
// it again. A backup holds database rows only: see docs/background-jobs.md section 3 for what it leaves out.
import { existsSync, readFileSync } from "node:fs";
import { resolve } from "node:path";
import { openDb } from "../orchestrator/storage/db.mjs";
import { restoreInto, TABLES } from "../orchestrator/storage/backup.mjs";

const [src, dest] = process.argv.slice(2);
const fail = (msg) => {
  console.error(msg);
  process.exit(1);
};
if (!src || !dest) fail("usage: node tools/restore-backup.mjs <backup.json> <new-database-file>");
if (!existsSync(src)) fail(`no such backup file: ${src}`);
if (existsSync(dest)) fail(`${dest} already exists: restore goes into a NEW file, never over an existing database`);

let data;
try {
  data = JSON.parse(readFileSync(src, "utf8"));
} catch (e) {
  fail(`${src} is not a backup (not JSON): ${String((e && e.message) || e)}`);
}
if (!data || typeof data !== "object" || !Array.isArray(data.entities) || !Array.isArray(data.oplog))
  fail(`${src} is not a backup of this OS`);

const db = openDb(resolve(dest));
const written = restoreInto(db, data);
console.log(`restored the backup of ${data.at || "an unknown time"} into ${resolve(dest)}`);
for (const t of TABLES) console.log(`  ${t.padEnd(9)} ${written[t]} row(s)`);
if (!Array.isArray(data.app_kv)) console.log("  (this backup was made before apps' own storage was included: app_kv is empty)");
