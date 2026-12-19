// Backup = a consistent logical snapshot of the user data (entities + the
// append-only oplog + types + registry metadata) written to a local file. Local
// first (survives DB corruption / bad migration); the SAME artifact is what an R2
// upload would ship for offsite durability (next step). The oplog makes this a
// replayable history, not just a point-in-time dump.
import { paths } from "../config/paths.ts";
import { mkdirSync, writeFileSync, readFileSync, readdirSync, rmSync } from "node:fs";
import { join } from "node:path";
import { REPO } from "../build/pipeline.mjs";
import { loadR2, put, get } from "./r2.mjs";
import { makeT } from "../i18n/i18n.mjs";
import { MESSAGES } from "../i18n/messages/core.mjs";

const t = makeT(MESSAGES);

const DIR = paths.backups();
const KEEP = 7;
const TABLES = ["types", "entities", "oplog", "registry"];

const dumpAll = (db) => {
  const raw = db._db;
  const out = { at: new Date().toISOString() };
  for (const t of TABLES) {
    try {
      out[t] = raw.prepare(`SELECT * FROM ${t}`).all();
    } catch {
      out[t] = [];
    }
  }
  return out;
};

/** Snapshot the user data locally AND (if R2 is configured) upload it offsite.
 * Local survives DB corruption; R2 survives VM death. Prunes local to KEEP. */
export const snapshot = async (db) => {
  mkdirSync(DIR, { recursive: true });
  const data = dumpAll(db);
  const json = JSON.stringify(data);
  const file = `pai-${data.at.replace(/[:.]/g, "-")}.json`;
  writeFileSync(join(DIR, file), json);
  const files = readdirSync(DIR)
    .filter((f) => f.startsWith("pai-") && f.endsWith(".json"))
    .sort();
  for (const f of files.slice(0, Math.max(0, files.length - KEEP))) rmSync(join(DIR, f), { force: true });

  let r2 = null;
  const cfg = loadR2();
  if (cfg) {
    try {
      const res = await put(cfg, `backups/${file}`, json);
      r2 = res.ok ? "uploaded" : `r2 ${res.status}`;
    } catch {
      r2 = t("backup.r2Error");
    }
  }
  return { file, entities: data.entities.length, oplog: data.oplog.length, r2 };
};

/** Insert a dump's rows back into a (fresh) db — the restore primitive. */
export const restoreInto = (db, data) => {
  const raw = db._db;
  for (const t of TABLES) {
    const rows = data[t] || [];
    if (!rows.length) continue;
    const cols = Object.keys(rows[0]);
    const stmt = raw.prepare(`INSERT OR REPLACE INTO ${t} (${cols.join(",")}) VALUES (${cols.map(() => "?").join(",")})`);
    for (const row of rows) stmt.run(...cols.map((c) => row[c]));
  }
};

/** Fetch a backup JSON from R2 (defaults to the local snapshot's name). */
export const fetchFromR2 = async (file) => {
  const cfg = loadR2();
  if (!cfg) return null;
  const res = await get(cfg, `backups/${file}`);
  return res.ok ? JSON.parse(res.body) : null;
};

export const loadLocal = (file) => JSON.parse(readFileSync(join(DIR, file), "utf8"));
