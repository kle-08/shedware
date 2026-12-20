// Backup = a logical snapshot of the database rows that are the owner's data: entities, the append-only
// oplog, the types, the app registry rows and every app's own storage (app_kv). One JSON file, written
// locally and copied to the file store. `tools/restore-backup.mjs` puts one back into a NEW database.
//
// What it is NOT: a copy of the machine. The apps' bundles and sources, the bytes of uploaded files, the
// state files beside the database and the keys are not in it (docs/background-jobs.md section 3).
import { paths } from "../config/paths.ts";
import { mkdirSync, writeFileSync, readFileSync, readdirSync, rmSync } from "node:fs";
import { join } from "node:path";
import { loadR2, put, get } from "./r2.mjs";
import { makeT } from "../i18n/i18n.mjs";
import { MESSAGES } from "../i18n/messages/core.mjs";

const t = makeT(MESSAGES);

const DIR = paths.backups();
const KEEP = 7;
// app_kv is what an app keeps in its `storage`: until 2026-12-20 it was left out, so a restored database had
// every app's records and none of its own state.
export const TABLES = ["types", "entities", "oplog", "registry", "app_kv"];

// A BLOB column (app_kv.value) is bytes. JSON has no bytes: written as {"$b64": "..."} and read back the same
// way. (Stringified as it came, a Uint8Array became an object of numbered keys that could not be inserted.)
const encodeCell = (v) => (v instanceof Uint8Array ? { $b64: Buffer.from(v).toString("base64") } : v);
const decodeCell = (v) => (v && typeof v === "object" && typeof v.$b64 === "string" ? Buffer.from(v.$b64, "base64") : v);

const dumpAll = (db) => {
  const raw = db._db;
  const out = { at: new Date().toISOString() };
  for (const t of TABLES) {
    try {
      out[t] = raw
        .prepare(`SELECT * FROM ${t}`)
        .all()
        .map((row) => Object.fromEntries(Object.entries(row).map(([k, v]) => [k, encodeCell(v)])));
    } catch {
      out[t] = [];
    }
  }
  return out;
};

/**
 * Snapshot the owner's data to the backup folder and copy it to the file store. Prunes the folder to KEEP.
 * `r2` is set only when the copy went to a real bucket: with no bucket configured the file store is a folder
 * on the SAME machine (`copy: "folder"`), which protects against a damaged database and not against losing
 * the machine. (That copy used to be reported as "R2 uploaded".)
 */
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

  let r2 = null,
    copy = null;
  const cfg = loadR2();
  if (cfg) {
    try {
      const res = await put(cfg, `backups/${file}`, json);
      if (cfg.local) copy = res.ok ? "folder" : null;
      else r2 = res.ok ? "uploaded" : `r2 ${res.status}`;
    } catch {
      if (!cfg.local) r2 = t("backup.r2Error");
    }
  }
  return { file, entities: data.entities.length, oplog: data.oplog.length, kv: data.app_kv.length, r2, copy };
};

/**
 * Insert a dump's rows into a (fresh) database: the restore primitive behind tools/restore-backup.mjs. A
 * backup made before app_kv was included simply has no rows for it.
 * @returns {Record<string, number>} rows written, per table
 */
export const restoreInto = (db, data) => {
  const raw = db._db;
  const written = {};
  for (const t of TABLES) {
    const rows = Array.isArray(data[t]) ? data[t] : [];
    written[t] = rows.length;
    if (!rows.length) continue;
    const cols = Object.keys(rows[0]);
    if (!cols.every((c) => /^[a-z_]+$/.test(c))) throw new Error(`backup: unexpected column name in ${t}`);
    const stmt = raw.prepare(`INSERT OR REPLACE INTO ${t} (${cols.join(",")}) VALUES (${cols.map(() => "?").join(",")})`);
    for (const row of rows) stmt.run(...cols.map((c) => decodeCell(row[c])));
  }
  return written;
};

/** Fetch a backup JSON from R2 (defaults to the local snapshot's name). */
export const fetchFromR2 = async (file) => {
  const cfg = loadR2();
  if (!cfg) return null;
  const res = await get(cfg, `backups/${file}`);
  return res.ok ? JSON.parse(res.body) : null;
};

export const loadLocal = (file) => JSON.parse(readFileSync(join(DIR, file), "utf8"));
