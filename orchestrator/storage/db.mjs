// Request queue + app registry (node:sqlite).
import { randomBytes } from "node:crypto";
import { DatabaseSync } from "node:sqlite";

export const openDb = (path) => {
  const db = new DatabaseSync(path);
  db.exec(`
    CREATE TABLE IF NOT EXISTS requests (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      kind TEXT NOT NULL,
      text TEXT NOT NULL,
      app_id TEXT,
      status TEXT NOT NULL DEFAULT 'queued',
      result TEXT,
      created_at TEXT NOT NULL
    );
    CREATE TABLE IF NOT EXISTS registry (
      app_id TEXT NOT NULL,
      version TEXT NOT NULL,
      caps TEXT NOT NULL,
      signed_by TEXT NOT NULL,
      bundle_dir TEXT NOT NULL,
      name TEXT,
      created_at TEXT NOT NULL,
      install TEXT NOT NULL DEFAULT '',
      PRIMARY KEY (app_id, version)
    );
    CREATE TABLE IF NOT EXISTS fixes (
      app_id TEXT NOT NULL,
      error_hash TEXT NOT NULL,
      at TEXT NOT NULL
    );
    CREATE TABLE IF NOT EXISTS entities (
      id TEXT PRIMARY KEY,
      type TEXT NOT NULL,
      type_version INTEGER NOT NULL,
      data TEXT NOT NULL,
      links TEXT,
      provenance TEXT NOT NULL,
      status TEXT NOT NULL,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL
    );
    CREATE INDEX IF NOT EXISTS idx_entities_type ON entities(type, status, updated_at);
    CREATE TABLE IF NOT EXISTS oplog (
      op_id TEXT PRIMARY KEY,
      ts TEXT NOT NULL,
      actor TEXT NOT NULL,
      kind TEXT NOT NULL,
      target TEXT NOT NULL,
      payload TEXT,
      inverse TEXT,
      reason TEXT
    );
    CREATE INDEX IF NOT EXISTS idx_oplog_target ON oplog(target, ts);
    CREATE TABLE IF NOT EXISTS types (
      name TEXT PRIMARY KEY,
      version INTEGER NOT NULL,
      description TEXT,
      json_schema TEXT NOT NULL,
      sensitivity TEXT NOT NULL
    );
    CREATE TABLE IF NOT EXISTS ai_usage (
      app_id TEXT NOT NULL,
      day TEXT NOT NULL,
      count INTEGER NOT NULL,
      PRIMARY KEY (app_id, day)
    );
    CREATE TABLE IF NOT EXISTS net_usage (
      app_id TEXT NOT NULL,
      day TEXT NOT NULL,
      count INTEGER NOT NULL,
      PRIMARY KEY (app_id, day)
    );
    CREATE TABLE IF NOT EXISTS file_usage (
      app_id TEXT NOT NULL,
      day TEXT NOT NULL,
      count INTEGER NOT NULL,
      PRIMARY KEY (app_id, day)
    );
    CREATE TABLE IF NOT EXISTS app_usage (
      app_id TEXT PRIMARY KEY,
      opens INTEGER NOT NULL DEFAULT 0,
      last_opened TEXT
    );
    CREATE TABLE IF NOT EXISTS app_kv (
      app_id TEXT NOT NULL,
      key TEXT NOT NULL,
      value BLOB NOT NULL,
      updated_at TEXT NOT NULL,
      PRIMARY KEY (app_id, key)
    );
  `);
  // Migration: add the name column to older registry tables.
  try {
    db.exec("ALTER TABLE registry ADD COLUMN name TEXT");
  } catch {
    /* column already exists */
  }
  // …and the install's code (lib/app-storage.ts). An app that was there before has none.
  try {
    db.exec("ALTER TABLE registry ADD COLUMN install TEXT NOT NULL DEFAULT ''");
  } catch {
    /* column already exists */
  }
  return {
    enqueue(kind, text, appId) {
      const r = db
        .prepare("INSERT INTO requests (kind, text, app_id, created_at) VALUES (?, ?, ?, ?)")
        .run(kind, text, appId ?? null, new Date().toISOString());
      return Number(r.lastInsertRowid);
    },
    getRequest(id) {
      return db.prepare("SELECT * FROM requests WHERE id = ?").get(id);
    },
    setStatus(id, status, result) {
      db.prepare("UPDATE requests SET status = ?, result = ? WHERE id = ?").run(status, result ? JSON.stringify(result) : null, id);
    },
    /** Requests still marked as building (after a restart: builds the last process did not finish). */
    buildingRequests() {
      return db.prepare("SELECT * FROM requests WHERE status = 'building' ORDER BY id").all();
    },
    nextQueued() {
      return db.prepare("SELECT * FROM requests WHERE status = 'queued' ORDER BY id LIMIT 1").get();
    },
    latestVersion(appId) {
      return db.prepare("SELECT * FROM registry WHERE app_id = ? ORDER BY created_at DESC LIMIT 1").get(appId);
    },
    /** All versions of an app, newest-first — for the app sheet (version history + revert). */
    versionsOf(appId) {
      return db.prepare("SELECT version, signed_by, name, created_at FROM registry WHERE app_id = ? ORDER BY created_at DESC").all(appId);
    },
    getVersion(appId, version) {
      return db.prepare("SELECT * FROM registry WHERE app_id = ? AND version = ?").get(appId, version);
    },
    /**
     * Record a version. `install` says which install of the app it belongs to (lib/app-storage.ts): the one there is
     * when the app is installed, a new code when it is not. Only a restore from the trash passes it.
     */
    addVersion({ appId, version, caps, signedBy, bundleDir, name, install }) {
      const code = install ?? this.latestVersion(appId)?.install ?? randomBytes(8).toString("hex");
      db.prepare(
        "INSERT OR REPLACE INTO registry (app_id, version, caps, signed_by, bundle_dir, name, created_at, install) VALUES (?, ?, ?, ?, ?, ?, ?, ?)",
      ).run(appId, version, JSON.stringify(caps), signedBy, bundleDir, name ?? null, new Date().toISOString(), code);
    },
    recordFix(appId, errorHash) {
      db.prepare("INSERT INTO fixes (app_id, error_hash, at) VALUES (?, ?, ?)").run(appId, errorHash, new Date().toISOString());
    },
    /** Count of fixes for this app+error in the last 24h. */
    fixCount(appId, errorHash, sinceMs = 24 * 3600 * 1000) {
      const since = new Date(Date.now() - sinceMs).toISOString();
      return db.prepare("SELECT COUNT(*) c FROM fixes WHERE app_id = ? AND error_hash = ? AND at >= ?").get(appId, errorHash, since).c;
    },
    /** Repairs of this app in the last 24h, whatever the error was. */
    fixesOfApp(appId, sinceMs = 24 * 3600 * 1000) {
      const since = new Date(Date.now() - sinceMs).toISOString();
      return db.prepare("SELECT COUNT(*) c FROM fixes WHERE app_id = ? AND at >= ?").get(appId, since).c;
    },
    renameApp(appId, name) {
      db.prepare("UPDATE registry SET name = ? WHERE app_id = ?").run(name, appId);
    },
    deleteApp(appId) {
      db.prepare("DELETE FROM registry WHERE app_id = ?").run(appId);
    },
    appName(appId) {
      const r = db.prepare("SELECT name FROM registry WHERE app_id = ? ORDER BY created_at DESC LIMIT 1").get(appId);
      return r?.name || null;
    },
    aiUsageToday(appId, day) {
      return db.prepare("SELECT count c FROM ai_usage WHERE app_id = ? AND day = ?").get(appId, day)?.c || 0;
    },
    aiBump(appId, day) {
      db.prepare("INSERT INTO ai_usage (app_id, day, count) VALUES (?, ?, 1) ON CONFLICT(app_id, day) DO UPDATE SET count = count + 1").run(
        appId,
        day,
      );
    },
    netUsageToday(appId, day) {
      return db.prepare("SELECT count c FROM net_usage WHERE app_id = ? AND day = ?").get(appId, day)?.c || 0;
    },
    netBump(appId, day) {
      db.prepare(
        "INSERT INTO net_usage (app_id, day, count) VALUES (?, ?, 1) ON CONFLICT(app_id, day) DO UPDATE SET count = count + 1",
      ).run(appId, day);
    },
    fileUsageToday(appId, day) {
      return db.prepare("SELECT count c FROM file_usage WHERE app_id = ? AND day = ?").get(appId, day)?.c || 0;
    },
    fileBump(appId, day) {
      db.prepare(
        "INSERT INTO file_usage (app_id, day, count) VALUES (?, ?, 1) ON CONFLICT(app_id, day) DO UPDATE SET count = count + 1",
      ).run(appId, day);
    },
    bumpAppUsage(appId, nowIso) {
      db.prepare(
        "INSERT INTO app_usage (app_id, opens, last_opened) VALUES (?, 1, ?) ON CONFLICT(app_id) DO UPDATE SET opens = opens + 1, last_opened = excluded.last_opened",
      ).run(appId, nowIso);
    },
    appUsage() {
      return db.prepare("SELECT app_id, opens, last_opened FROM app_usage").all();
    },
    // Per-app key/value store (server-backed app storage → shared across the owner's devices, unlike
    // the client's per-origin IndexedDB cache). Values are raw bytes (BLOB). The column app_id holds the
    // install's storage name (lib/app-storage.ts).
    appKvAll(appId) {
      return db.prepare("SELECT key, value FROM app_kv WHERE app_id = ?").all(appId);
    },
    appKvBytes(appId) {
      return Number(db.prepare("SELECT COALESCE(SUM(LENGTH(value)), 0) n FROM app_kv WHERE app_id = ?").get(appId).n);
    },
    appKvCount(appId) {
      return Number(db.prepare("SELECT COUNT(*) c FROM app_kv WHERE app_id = ?").get(appId).c);
    },
    appKvSet(appId, key, value) {
      if (value === null) {
        db.prepare("DELETE FROM app_kv WHERE app_id = ? AND key = ?").run(appId, key);
        return;
      }
      db.prepare(
        "INSERT INTO app_kv (app_id, key, value, updated_at) VALUES (?, ?, ?, ?) ON CONFLICT(app_id, key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at",
      ).run(appId, key, value, new Date().toISOString());
    },
    appKvClear(appId) {
      db.prepare("DELETE FROM app_kv WHERE app_id = ?").run(appId);
    },
    allApps() {
      return db
        .prepare(
          "SELECT app_id, version, caps, signed_by, name, created_at FROM registry r WHERE created_at = (SELECT MAX(created_at) FROM registry WHERE app_id = r.app_id)",
        )
        .all();
    },
    _db: db,
  };
};
