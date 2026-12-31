// Entity layer (E1): the trusted, type-agnostic data store. The core NEVER hardcodes
// a type name — types are data in the registry. Apps are lenses granted access by
// TYPE; the host stamps provenance and appends every change to the oplog.
// Operates on the raw node:sqlite handle (db._db). See docs/design/entity-layer.md.
import { settings } from "../config/settings.ts";
import { randomBytes } from "node:crypto";
import { checkRecord, declFromSchema, toStoredSchema } from "../data/contracts.ts";
import { RESERVED_DATA_TYPES } from "../runtime/capabilities.mjs";
import { makeT, osLang, normLang, LANGS } from "../i18n/i18n.mjs";
import { MESSAGES } from "../i18n/messages/core.mjs";

const t = makeT(MESSAGES);

/** Names of the two workspaces a fresh install is seeded with, per OS language. The server uses the pair to
 * rename them when the owner changes the language (only a workspace still carrying its seed name). */
export const SEED_WORKSPACE_NAMES = Object.fromEntries(
  LANGS.map((l) => [l, { home: t("ws.home", undefined, l), work: t("ws.work", undefined, l) }]),
);

const B32 = "0123456789ABCDEFGHJKMNPQRSTVWXYZ";

// Entities hold TYPED records, not blobs. Hard-cap the serialized data so an app (or a service
// writing via the data socket) can't cram a base64 image/audio/PDF into the shared store — that
// bloats the DB + backups + the master's context. Blobs belong in the `files` capability. The cap
// is the per-entity limit the spec always intended (64 KiB, docs/design/entity-layer.md §2.1) — until now
// it was "checked on both sides" on paper but NOT enforced on the host. This closes that gap.
const ENTITY_DATA_MAX = settings.num("PAI_ENTITY_MAX");
/** @returns {string|null} an error if `data` serializes over the cap, else null. */
const tooBig = (data) => {
  const n = Buffer.byteLength(JSON.stringify(data ?? {}), "utf8");
  return n > ENTITY_DATA_MAX
    ? `entity data too large: ${n} > ${ENTITY_DATA_MAX} bytes — use the files capability for blobs (images/audio/PDF), not data`
    : null;
};

/** A ULID-ish 26-char id: 10 time chars + 16 random, matches ^[0-9A-Za-z]{26}$. */
const ulid = () => {
  let t = Date.now();
  let time = "";
  for (let i = 0; i < 10; i++) {
    time = B32[t % 32] + time;
    t = Math.floor(t / 32);
  }
  const rand = Array.from(randomBytes(16), (b) => B32[b % 32]).join("");
  return (time + rand).slice(0, 26);
};

const now = () => new Date().toISOString();

const canRead = (type, grants) => !!grants && (grants.all === true || (grants.read || []).includes(type));
const canWrite = (type, grants) => !!grants && (grants.all === true || (grants.write || []).includes(type));

/** Grants for the master/owner: everything. Apps get narrow per-type grants. */
export const ALL_GRANTS = { all: true };

/**
 * Does a record fit its type? A type an app declared (docs/data-contracts.md) is checked field by field: kinds
 * and required fields. Any other registered type only needs its required keys.
 */
const checkData = (type, data, typeRow) => {
  if (typeof data !== "object" || data === null || Array.isArray(data)) return "data must be an object";
  if (typeRow) {
    let schema;
    try {
      schema = JSON.parse(typeRow.json_schema);
    } catch {
      schema = null;
    }
    const decl = declFromSchema(schema);
    if (decl) {
      const bad = checkRecord(decl, data);
      return bad ? `${type}: ${bad}` : null;
    }
    const req = schema && Array.isArray(schema.required) ? schema.required : [];
    for (const k of req) if (!(k in data)) return `missing required field "${k}" for type ${type}`;
  }
  return null;
};

export const makeEntities = (sdb) => {
  const insertEnt = sdb.prepare(
    "INSERT INTO entities (id,type,type_version,data,links,provenance,status,created_at,updated_at) VALUES (?,?,?,?,?,?,?,?,?)",
  );
  const getEnt = sdb.prepare("SELECT * FROM entities WHERE id = ?");
  const updateEnt = sdb.prepare("UPDATE entities SET data=?, links=?, status=?, updated_at=? WHERE id=?");
  const insertOp = sdb.prepare("INSERT INTO oplog (op_id,ts,actor,kind,target,payload,inverse,reason) VALUES (?,?,?,?,?,?,?,?)");
  const upsertType = sdb.prepare("INSERT OR REPLACE INTO types (name,version,description,json_schema,sensitivity) VALUES (?,?,?,?,?)");
  const getTypeRow = sdb.prepare("SELECT * FROM types WHERE name = ?");

  const rowToEntity = (r) => ({
    id: r.id,
    type: r.type,
    type_version: r.type_version,
    data: JSON.parse(r.data),
    links: r.links ? JSON.parse(r.links) : [],
    provenance: JSON.parse(r.provenance),
    status: r.status,
    created_at: r.created_at,
    updated_at: r.updated_at,
  });

  const api = {
    ulid,

    registerType({ name, version = 1, description = "", json_schema, sensitivity = "normal" }) {
      upsertType.run(name, version, description, JSON.stringify(json_schema || { type: "object" }), sensitivity);
      return { ok: true, name };
    },
    /**
     * Keep an app's declarations of the types it owns (docs/data-contracts.md). A type another app owns is not
     * taken over: the gate refuses that build first; this is the last line.
     * @returns {{ok:boolean, error?:string}}
     */
    declareTypes(owner, decls) {
      for (const name of Object.keys(decls || {})) {
        // Never an OS type, whatever the build gate let through: its contract would bind the owner's own writes.
        if (RESERVED_DATA_TYPES.has(name)) return { ok: false, error: `type ${name} belongs to the OS` };
        const prev = api.declaration(name);
        if (prev && prev.owner !== owner) return { ok: false, error: `type ${name} is owned by the app ${prev.owner}` };
      }
      for (const [name, decl] of Object.entries(decls || {}))
        api.registerType({ name, description: decl.description || "", json_schema: toStoredSchema(decl, owner) });
      return { ok: true };
    },
    /** A type's declaration with its owner, or null when no app declared it. */
    declaration(name) {
      const r = getTypeRow.get(name);
      if (!r) return null;
      try {
        return declFromSchema(JSON.parse(r.json_schema), r.description || "");
      } catch {
        return null;
      }
    },
    getType(name) {
      const r = getTypeRow.get(name);
      return r ? { ...r, json_schema: JSON.parse(r.json_schema) } : null;
    },
    /** All registered types (name + description + schema), for building a data catalog. */
    allTypes() {
      return sdb
        .prepare("SELECT name, description, json_schema FROM types ORDER BY name")
        .all()
        .map((r) => ({ name: r.name, description: r.description, json_schema: JSON.parse(r.json_schema || "{}") }));
    },
    // Types that actually HAVE active entities right now (from the entities table, not the type registry —
    // app types like memo/richnote may never be registered). Used to find orphaned data.
    activeTypeCounts() {
      return sdb
        .prepare("SELECT type, COUNT(*) c FROM entities WHERE status='active' GROUP BY type")
        .all()
        .map((r) => ({ type: r.type, count: r.c }));
    },
    // Active + archived counts per type — the owner's data-browser overview (M3). Unlike
    // activeTypeCounts this also surfaces archived rows so the owner can see/restore soft-deleted data.
    allTypeCounts() {
      return sdb.prepare("SELECT type, status, COUNT(*) c FROM entities WHERE status IN ('active','archived') GROUP BY type, status").all();
    },
    /** Owner/master data-browser: rows of a type by status (active|archived|all), newest-first. */
    listByType({ type, status = "active", grants, limit = 500 }) {
      if (!canRead(type, grants)) return { ok: false, error: `no read grant for type ${type}` };
      const lim = Math.min(Math.max(Number(limit) || 500, 1), 2000);
      const rows =
        status === "all"
          ? sdb
              .prepare(
                "SELECT * FROM entities WHERE type=? AND status IN ('active','archived') ORDER BY updated_at DESC, rowid DESC LIMIT ?",
              )
              .all(type, lim)
          : sdb
              .prepare("SELECT * FROM entities WHERE type=? AND status=? ORDER BY updated_at DESC, rowid DESC LIMIT ?")
              .all(type, status, lim);
      return { ok: true, items: rows.map(rowToEntity) };
    },
    /** Core types that ship with the OS (idempotent). */
    seedCoreTypes() {
      api.registerType({
        name: "file",
        description: "Metadata of a stored file",
        json_schema: { type: "object", required: ["name", "mime", "size"] },
      });
      api.registerType({ name: "note", description: "Free text", json_schema: { type: "object", required: ["text"] } });
      api.registerType({
        name: "utterance",
        description: "One conversation turn owner<->master",
        json_schema: { type: "object", required: ["role", "text"] },
      });
      // Shell layout as data (docs/design/shell.md): a workspace holds panels; the shell
      // singleton holds global settings (theme, background, Máy dock, active space).
      api.registerType({
        name: "workspace",
        description: "A shell space: name, kind, panels",
        json_schema: { type: "object", required: ["name", "kind"] },
      });
      api.registerType({ name: "shell", description: "Global shell settings", json_schema: { type: "object", required: [] } });
    },

    /** First-run seed: an ambient Home workspace + an empty Work space + settings.
     * Idempotent (skips if any workspace already exists). Names + the language setting follow `lang`
     * (default: the OS language at seed time). */
    seedDefaultShell(lang = osLang(), langFrom = "default", starter = false) {
      const existing = sdb.prepare("SELECT COUNT(*) c FROM entities WHERE type='workspace' AND status='active'").get().c;
      if (existing > 0) return;
      const g = { all: true };
      const seedLang = normLang(lang);
      const names = SEED_WORKSPACE_NAMES[seedLang];
      api.commit({
        actor: "owner",
        grants: g,
        ops: [
          {
            kind: "create",
            type: "workspace",
            data: {
              name: names.home,
              kind: "home",
              // A blank first-run board. Widgets (lenses or mini-apps) appear as the user
              // creates data/apps or asks the master to add them.
              panels: [],
            },
          },
        ],
      });
      api.commit({
        actor: "owner",
        grants: g,
        ops: [{ kind: "create", type: "workspace", data: { name: names.work, kind: "work", panels: [] } }],
      });
      const has = sdb.prepare("SELECT COUNT(*) c FROM entities WHERE type='shell' AND status='active'").get().c;
      if (!has)
        api.commit({
          actor: "owner",
          grants: g,
          ops: [
            {
              kind: "create",
              type: "shell",
              // langFrom "default": nobody chose this language yet — the shell replaces it with the browser's the first
              // time it opens (host-web/js/region.js), once. "setting": PAI_FIRST_LANG chose it (a test box).
              // starter "pending": the apps that come with the code are still to be installed (apps/starter.ts). Only
              // a shell made here ever carries it, so an install that is already in use is never given them.
              // welcome: with those apps, the assistant speaks first in the empty chat (host-web/js/welcome.js).
              data: {
                active: names.home,
                dock: "right",
                theme: "dark",
                background: "shedware",
                lang: seedLang,
                langFrom,
                ...(starter ? { starter: "pending", welcome: true } : {}),
              },
            },
          ],
        });
    },

    /** The shell singleton (settings), or null. */
    shellSettings() {
      const r = sdb.prepare("SELECT * FROM entities WHERE type='shell' AND status='active' ORDER BY rowid LIMIT 1").get();
      return r ? rowToEntity(r) : null;
    },
    workspaces() {
      return sdb.prepare("SELECT * FROM entities WHERE type='workspace' AND status='active' ORDER BY rowid").all().map(rowToEntity);
    },

    /** Apply a batch of ops as `actor` with `grants`. All-or-nothing is NOT enforced
     * in E1 (ops applied in order); a failing op stops the batch and returns the error. */
    commit({ actor, grants, ops }) {
      if (!Array.isArray(ops)) return { ok: false, error: "ops must be an array" };
      // All or nothing: a batch whose third op is refused used to leave the first two applied, while the
      // caller was told the commit failed (AUDIT.md B19). A savepoint, so it also works inside a transaction.
      sdb.exec("SAVEPOINT entity_commit");
      let r;
      try {
        r = api.applyOps({ actor, grants, ops });
      } catch (e) {
        sdb.exec("ROLLBACK TO entity_commit; RELEASE entity_commit");
        throw e;
      }
      sdb.exec(r.ok ? "RELEASE entity_commit" : "ROLLBACK TO entity_commit; RELEASE entity_commit");
      return r;
    },

    /** The ops of one commit, applied in order; stops at the first one refused. Call `commit`, not this. */
    applyOps({ actor, grants, ops }) {
      const results = [];
      for (const op of ops) {
        if (op.kind === "create") {
          if (!canWrite(op.type, grants)) return { ok: false, error: `no write grant for type ${op.type}` };
          const bad = checkData(op.type, op.data, getTypeRow.get(op.type));
          if (bad) return { ok: false, error: bad };
          const big = tooBig(op.data);
          if (big) return { ok: false, error: big };
          // Accept a client-provided id (device snapshot <-> orchestrator agree) if
          // well-formed and unused; otherwise mint one.
          const id = /^ent_[0-9A-Za-z]{26}$/.test(op.id || "") && !getEnt.get(op.id) ? op.id : "ent_" + ulid();
          const ts = now();
          const prov = { created_by: actor };
          insertEnt.run(
            id,
            op.type,
            op.type_version || 1,
            JSON.stringify(op.data),
            JSON.stringify(op.links || []),
            JSON.stringify(prov),
            "active",
            ts,
            ts,
          );
          insertOp.run(
            "op_" + ulid(),
            ts,
            actor,
            "create",
            id,
            JSON.stringify({ type: op.type, data: op.data }),
            JSON.stringify({ kind: "archive" }),
            op.reason || null,
          );
          results.push({ id, ok: true });
        } else if (op.kind === "patch") {
          const r = getEnt.get(op.id);
          if (!r) return { ok: false, error: `no such entity ${op.id}` };
          if (!canWrite(r.type, grants)) return { ok: false, error: `no write grant for type ${r.type}` };
          const data = JSON.parse(r.data);
          const inverse = {};
          for (const k of Object.keys(op.patch || {})) inverse[k] = data[k];
          Object.assign(data, op.patch || {});
          const wrong = checkData(r.type, data, getTypeRow.get(r.type)); // the record as it would be after the patch
          if (wrong) return { ok: false, error: wrong };
          const big = tooBig(data); // a patch can balloon the entity too (e.g. adding a base64 field)
          if (big) return { ok: false, error: big };
          const ts = now();
          updateEnt.run(JSON.stringify(data), r.links, r.status, ts, op.id);
          insertOp.run(
            "op_" + ulid(),
            ts,
            actor,
            "patch",
            op.id,
            JSON.stringify(op.patch || {}),
            JSON.stringify(inverse),
            op.reason || null,
          );
          results.push({ id: op.id, ok: true });
        } else if (op.kind === "archive") {
          const r = getEnt.get(op.id);
          if (!r) return { ok: false, error: `no such entity ${op.id}` };
          if (!canWrite(r.type, grants)) return { ok: false, error: `no write grant for type ${r.type}` };
          const ts = now();
          updateEnt.run(r.data, r.links, "archived", ts, op.id);
          insertOp.run("op_" + ulid(), ts, actor, "archive", op.id, null, JSON.stringify({ status: r.status }), op.reason || null);
          results.push({ id: op.id, ok: true });
        } else if (op.kind === "restore") {
          // Un-archive: bring a soft-deleted entity back to active (inverse of `archive`).
          const r = getEnt.get(op.id);
          if (!r) return { ok: false, error: `no such entity ${op.id}` };
          if (!canWrite(r.type, grants)) return { ok: false, error: `no write grant for type ${r.type}` };
          const ts = now();
          updateEnt.run(r.data, r.links, "active", ts, op.id);
          insertOp.run("op_" + ulid(), ts, actor, "restore", op.id, null, JSON.stringify({ status: r.status }), op.reason || null);
          results.push({ id: op.id, ok: true });
        } else if (op.kind === "purge") {
          // HARD delete — real erase of the entity AND its oplog (no undo). Only the
          // owner/master may purge; apps can only `archive` (soft, reversible). This
          // is the distinction between removing an app's view of data and the user
          // actually deleting their data.
          if (!grants || grants.all !== true) return { ok: false, error: "purge requires owner (apps can only archive)" };
          const r = getEnt.get(op.id);
          if (!r) return { ok: false, error: `no such entity ${op.id}` };
          sdb.prepare("DELETE FROM entities WHERE id = ?").run(op.id);
          sdb.prepare("DELETE FROM oplog WHERE target = ?").run(op.id);
          results.push({ id: op.id, ok: true, purged: true });
        } else if (op.kind === "link" || op.kind === "unlink") {
          const r = getEnt.get(op.id);
          if (!r) return { ok: false, error: `no such entity ${op.id}` };
          if (!canWrite(r.type, grants)) return { ok: false, error: `no write grant for type ${r.type}` };
          let links = r.links ? JSON.parse(r.links) : [];
          if (op.kind === "link") links.push({ rel: op.rel, to: op.to });
          else links = links.filter((l) => !(l.rel === op.rel && l.to === op.to));
          const ts = now();
          updateEnt.run(r.data, JSON.stringify(links), r.status, ts, op.id);
          insertOp.run("op_" + ulid(), ts, actor, op.kind, op.id, JSON.stringify({ rel: op.rel, to: op.to }), null, op.reason || null);
          results.push({ id: op.id, ok: true });
        } else {
          return { ok: false, error: `unknown op kind ${op.kind}` };
        }
      }
      return { ok: true, results };
    },

    /** filter = {type, where?, limit?, cursor?}. `where` is equality on data fields. */
    query({ filter, grants }) {
      const f = filter || {};
      if (!f.type) return { ok: false, error: "filter.type required" };
      if (!canRead(f.type, grants)) return { ok: false, error: `no read grant for type ${f.type}` };
      const limit = Math.min(Math.max(Number(f.limit) || 100, 1), 1000);
      const where = Object.entries(f.where || {});
      const matches = (e) => where.every(([k, v]) => e.data[k] === v);
      // `where` is checked here, not in SQL — so keep reading until the page is full or the type is exhausted.
      // (It used to filter ONE page of rows: a filtered query could return few or no items and a null cursor
      // while matching entities sat further on — AUDIT.md B19.)
      const page = [];
      let after = f.cursor || null,
        more = false;
      const stmt = sdb.prepare("SELECT * FROM entities WHERE type = ? AND status = 'active' AND (? IS NULL OR id > ?) ORDER BY id LIMIT ?");
      const BATCH = where.length ? 500 : limit + 1;
      scan: for (;;) {
        const rows = stmt.all(f.type, after, after, BATCH);
        for (const row of rows) {
          const e = rowToEntity(row);
          if (!matches(e)) continue;
          if (page.length === limit) {
            more = true;
            break scan;
          }
          page.push(e);
        }
        if (rows.length < BATCH) break;
        after = rows[rows.length - 1].id;
      }
      const cursor = more ? page[page.length - 1].id : null;
      return { ok: true, items: page, cursor };
    },

    get({ id, grants }) {
      const r = getEnt.get(id);
      if (!r) return { ok: true, entity: null };
      if (!canRead(r.type, grants)) return { ok: false, error: `no read grant for type ${r.type}` };
      return { ok: true, entity: rowToEntity(r) };
    },

    /** Recent conversation turns (type `utterance`), oldest-first — the master's
     * working context, as entities (D6: visible, editable, no hidden store). */
    recentUtterances(limit = 12) {
      // rowid (insertion order) is the tiebreaker so turns in the same millisecond
      // stay correctly ordered (ULID randomness is not monotonic within a ms).
      return sdb
        .prepare("SELECT * FROM entities WHERE type='utterance' AND status='active' ORDER BY created_at DESC, rowid DESC LIMIT ?")
        .all(limit)
        .reverse()
        .map(rowToEntity);
    },

    /** Oplog for an entity, oldest-first — "what actually happened" (D6 fallback). */
    history(target, limit = 50) {
      return sdb
        .prepare("SELECT op_id,ts,actor,kind,target,payload,reason FROM oplog WHERE target = ? ORDER BY ts LIMIT ?")
        .all(target, limit)
        .map((o) => ({ ...o, payload: o.payload ? JSON.parse(o.payload) : null }));
    },
  };
  return api;
};
