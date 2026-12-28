// Structured data: what an app may read and write (grants from its signed capabilities), the master's edit / migrate / delete of entity data, the owner's data browser, and each app's key-value store.
// Moved out of server.mjs verbatim (AUDIT.md Phase 3).
import { rowCaps } from "../lib/app-caps.ts";
import { storageFor } from "../lib/app-storage.ts";
import type { createLimits } from "../runtime/limits.ts";
import type { CoreDeps } from "../types/os.ts";
import { RESERVED_DATA_TYPES } from "../runtime/capabilities.mjs";
import { editEntityData } from "../master/data-edit.mjs";
import { describeDecls, planEditOps } from "../data/contracts.ts";
import { readFileWith } from "../llm/docread.mjs";
import { ALL_GRANTS } from "../storage/entities.mjs";
import { exportEntityPdf } from "../storage/export.mjs";
import { organizeFiles } from "../master/file-organize.mjs";
import { okAppId } from "../lib/app-id.ts";
import { loadR2, put as r2put } from "../storage/r2.mjs";
import { langOf } from "../i18n/i18n.mjs";

// What this module is given. The core dependencies are typed (types/os.ts); the rest are still `any`.
type Deps = Pick<CoreDeps, "db" | "entities" | "broadcast" | "logActivity" | "tx"> & {
  allowCommit: ReturnType<typeof createLimits>["allowCommit"];
  broadcastDataChange: ReturnType<typeof createLimits>["broadcastDataChange"];
  readFile?: any;
  /** The model call that proposes data ops (master/data-edit.mjs); a test passes its own. */
  editData?: any;
};

export const createAppData = ({
  db,
  entities,
  broadcast,
  allowCommit,
  broadcastDataChange,
  logActivity,
  tx,
  readFile = readFileWith,
  editData = editEntityData,
}: Deps) => {
  // Entity-layer data API for apps (device → shell → here). Grants come from the
  // app's manifest (capabilities.data); the host stamps provenance app:<id>. The
  // master uses ctx.entities directly with ALL_GRANTS, never these endpoints.
  const appGrants = (appId: any) => {
    const row = appId ? db.latestVersion(appId) : null;
    const d = rowCaps(row)?.data || {};
    // Defense-in-depth for red-team finding #1: strip RESERVED (OS/owner) types even if an older stored
    // caps blob still lists them — data grants have no per-owner filter, so a `note` grant would leak the
    // owner's memory. An app gets grants on any type that is not reserved: its own, or another app's
    // (reaching another app's type needs the owner's signature — capabilities.mjs widenedScopes).
    const clean = (a: any) => (a || []).filter((t: any) => !RESERVED_DATA_TYPES.has(String(t)));
    return { read: clean(d.read), write: clean(d.write), subscribe: clean(d.subscribe) };
  };

  // App→export bridge: an app asks the platform to render one of its entity types to a document → user
  // file (📁). Apps can't make documents themselves (no chrome, no fs); this is the only path. SECURITY:
  // an app may export ONLY an entity type it is granted to READ. Guarded against spawning concurrent
  // chrome renders per app (treat app events as untrusted). PDF now; md is a later per-type addition.
  const exportInflight = new Set();
  const handleExportEntity = async (body: any) => {
    const appId = body.app_id,
      type = String(body.type || "").trim(),
      fmt = String(body.format || "pdf").toLowerCase();
    const cfg = loadR2();
    if (!cfg) return { ok: false, error: tx("err.r2") };
    if (!type) return { ok: false, error: tx("err.type.missing") };
    if (!(appGrants(appId).read || []).includes(type)) return { ok: false, error: tx("err.export.noRead", { type }) };
    if (fmt !== "pdf") return { ok: false, error: tx("err.export.format", { fmt }) };
    if (exportInflight.has(appId)) return { ok: false, error: tx("err.export.busy") };
    exportInflight.add(appId);
    try {
      logActivity("file", tx("export.entity.start", { type, app: appId }));
      const r = await (exportEntityPdf as any)({ entities, grants: ALL_GRANTS, cfg, put: r2put, ulid: entities.ulid, type });
      logActivity(
        "file",
        r.ok
          ? tx("export.entity.done", { type, name: r.name, pages: r.pages })
          : tx("export.entity.failed", { type, error: String(r.error).slice(0, 80) }),
      );
      if (r.ok) broadcast({ type: "data-change", kinds: ["file"] }); // new PDF lands in 📁 → refresh files view only
      return r.ok ? { ok: true, name: r.name, pages: r.pages } : { ok: false, error: r.error };
    } catch (e: any) {
      return { ok: false, error: String((e && e.message) || e) };
    } finally {
      exportInflight.delete(appId);
    }
  };

  // Data-lifecycle M1: author / edit / migrate structured ENTITY data on the owner's behalf. Reads sample
  // entities to infer the shape, runs the LLM primitive, VALIDATES produced data against that shape (so the
  // app can read it back), then commits. RESERVED types are off-limits (they have dedicated paths).
  const handleDataEdit = async ({ type, types, instruction, from = null, fileId = null }: any) => {
    // The types this edit may write: one, or several related ones (a client and its projects) — one type per
    // edit used to drop the rest of a request without a word (AUDIT.md B53).
    const targets = [...new Set([...(Array.isArray(types) ? types : []), type].map((x: any) => String(x || "").trim()).filter(Boolean))];
    const t = targets[0];
    const src = from ? String(from).trim() : null;
    if (!t) return { ok: false, error: tx("err.type.missing.arg") };
    if (targets.some((x) => RESERVED_DATA_TYPES.has(x)) || (src && RESERVED_DATA_TYPES.has(src)))
      return { ok: false, error: tx("err.type.system.edit", { type: targets.find((x) => RESERVED_DATA_TYPES.has(x)) || src }) };
    const lang = langOf(entities);
    // The owner pointed at an uploaded file ("fill my resume from this PDF"): read it first and hand its
    // content to the editor. A file that cannot be read fails the edit — better than editing from nothing.
    let fileText = "";
    if (fileId) {
      const f = entities.get({ id: fileId, grants: ALL_GRANTS }).entity;
      if (!f || f.type !== "file") return { ok: false, error: tx("err.file.notFound") };
      const read: any = await readFile({
        r2key: f.data.r2key,
        name: f.data.name,
        mime: f.data.mime,
        instruction:
          "Transcribe the COMPLETE content of the file as plain text, faithfully and in its original language: every section, name, date, number and bullet. Do not summarise, do not comment, do not leave anything out.",
        lang,
      });
      if (!read.ok || !String(read.text || "").trim())
        return { ok: false, error: tx("data.edit.fileUnreadable", { name: f.data.name || fileId }) };
      fileText = String(read.text).slice(0, 40000);
    }
    // The declared shapes (docs/data-contracts.md) of the targets and of the types they point at, and the
    // records the edit may patch, archive or point at.
    const decls: Record<string, any> = {};
    for (const x of targets) {
      const d = entities.declaration(x);
      if (d) decls[x] = d;
    }
    const pointedAt = new Set<string>();
    for (const d of Object.values<any>(decls))
      for (const f of Object.values<any>(d.fields)) {
        if (f.kind === "ref") pointedAt.add(f.ref);
        if (f.kind === "list" && String(f.of).startsWith("ref:")) pointedAt.add(String(f.of).slice(4));
      }
    const related = [...new Set([...targets, ...pointedAt])].filter((x) => !RESERVED_DATA_TYPES.has(x));
    const existingList = related.flatMap((x) =>
      (entities.query({ filter: { type: x, limit: 100 }, grants: ALL_GRANTS }).items || []).map((e: any) => ({
        id: e.id,
        _type: x,
        ...e.data,
      })),
    );
    const existing = new Map(existingList.map(({ id, _type, ...data }: any) => [id, { type: _type, data }]));
    const shown = related
      .map((x) => (decls[x] ? { name: x, ...decls[x] } : entities.declaration(x) ? { name: x, ...entities.declaration(x) } : null))
      .filter(Boolean);
    // A type nobody declared (an app built before contracts): a new record must carry its records' fields.
    const legacyKeys: Record<string, string[]> = {};
    for (const x of targets)
      if (!decls[x]) {
        const first = existingList.find((e: any) => e._type === x);
        if (first) legacyKeys[x] = Object.keys(first).filter((k) => k !== "id" && k !== "_type");
      }
    const sourceItems = src
      ? (entities.query({ filter: { type: src, limit: 100 }, grants: ALL_GRANTS }).items || []).map((e: any) => ({ id: e.id, ...e.data }))
      : [];
    const r: any = await editData({
      targets,
      contract: describeDecls(shown as any),
      existing: existingList,
      instruction: instruction || "",
      from: src,
      sourceItems,
      lang,
      fileText,
    });
    if (!r.ok) return r;
    const plan = planEditOps({ ops: r.ops, targets, decls, existing, legacyKeys, newId: () => "ent_" + entities.ulid() });
    if (!plan.ops.length)
      return {
        ok: false,
        error: plan.rejected.length ? plan.rejected.slice(0, 3).join("; ") : tx("err.data.noOps"),
        rejected: plan.rejected,
      };
    const cr = entities.commit({ actor: "master", grants: ALL_GRANTS, ops: plan.ops });
    if (cr.ok) broadcastDataChange(plan.ops.map((o: any) => ({ type: o.type || existing.get(o.id)?.type || t })));
    return cr.ok ? { ok: true, count: plan.ops.length, rejected: plan.rejected } : { ok: false, error: cr.error };
  };

  // Data-lifecycle M2: orphaned data = a type that still HAS active entities but NO installed app reads it
  // (and isn't a reserved system type). When an app is deleted its data lingers; this surfaces it so the
  // owner can clean/migrate — "app gone, data remains, but don't let it rot into soup".
  const typesReadByApps = () => {
    const s = new Set();
    for (const a of db.allApps()) {
      let c: Record<string, any> = {};
      try {
        c = rowCaps(a);
      } catch {
        /* not there or not valid JSON: keep the default */
      }
      const d = c.data || {};
      for (const t of [...(d.read || []), ...(d.write || [])]) s.add(String(t));
    }
    return s;
  };
  const orphanedTypes = () => {
    const readers = typesReadByApps();
    return entities.activeTypeCounts().filter(({ type }: any) => !RESERVED_DATA_TYPES.has(type) && !readers.has(type));
  };
  // Archive (soft-delete, reversible) ALL entities of a type — cleanup for orphaned data. RESERVED-guarded.
  const handleDataDelete = ({ type }: any) => {
    const t = String(type || "").trim();
    if (!t) return { ok: false, error: tx("err.type.missing.arg") };
    if (RESERVED_DATA_TYPES.has(t)) return { ok: false, error: tx("err.type.system.delete", { type: t }) };
    const items = entities.query({ filter: { type: t, limit: 1000 }, grants: ALL_GRANTS }).items || [];
    if (!items.length) return { ok: true, count: 0 };
    const r = entities.commit({ actor: "master", grants: ALL_GRANTS, ops: items.map((e: any) => ({ kind: "archive", id: e.id })) });
    if (r.ok) broadcastDataChange([{ type: t }]);
    return r.ok ? { ok: true, count: items.length } : { ok: false, error: r.error };
  };

  // Data-lifecycle M3: the owner's data browser. The shell is the one surface that sees data ACROSS all
  // types (apps are per-type lenses; the owner is not). All reads/writes here are owner-trust (the network
  // boundary), like /memory and /registry — and only ever archive/restore (reversible). Hard purge stays
  // device-signed (/purge), it is not exposed through this browser.
  const appsReadingType = () => {
    const m: Record<string, any> = {}; // type -> [{id,name}]
    for (const a of db.allApps()) {
      let c: Record<string, any> = {};
      try {
        c = rowCaps(a);
      } catch {
        /* not there or not valid JSON: keep the default */
      }
      const d = c.data || {};
      for (const type of new Set([...(d.read || []), ...(d.write || [])]))
        (m[type] = m[type] || []).push({ id: a.app_id, name: a.name || a.app_id });
    }
    return m;
  };
  const handleDataCatalog = () => {
    const counts: Record<string, any> = {}; // type -> {active, archived}
    for (const r of entities.allTypeCounts()) {
      counts[r.type] = counts[r.type] || { active: 0, archived: 0 };
      counts[r.type][r.status] = r.c;
    }
    const readers = appsReadingType();
    const schemas: Record<string, any> = {};
    for (const ty of entities.allTypes()) schemas[ty.name] = ty.description || "";
    const types = Object.keys(counts)
      .sort()
      .map((type) => {
        const reserved = RESERVED_DATA_TYPES.has(type);
        const rs = readers[type] || [];
        const active = counts[type].active || 0;
        return {
          type,
          active,
          archived: counts[type].archived || 0,
          reserved,
          orphan: !reserved && rs.length === 0 && active > 0,
          readers: rs,
          desc: schemas[type] || "",
        };
      });
    return { ok: true, types };
  };
  const handleDataList = (body: any) => {
    const type = String(body.type || "").trim();
    if (!type) return { ok: false, error: tx("err.type.missing.short") };
    const status = ["active", "archived", "all"].includes(body.status) ? body.status : "active";
    const r = entities.listByType({ type, status, grants: ALL_GRANTS, limit: 500 });
    if (!r.ok) return r;
    return {
      ok: true,
      items: r.items.map((e: any) => ({ id: e.id, status: e.status, data: e.data, provenance: e.provenance, updated_at: e.updated_at })),
    };
  };
  const handleDataRestore = ({ type }: any) => {
    const t = String(type || "").trim();
    if (!t) return { ok: false, error: tx("err.type.missing.arg") };
    if (RESERVED_DATA_TYPES.has(t)) return { ok: false, error: tx("err.type.system", { type: t }) };
    const items = entities.listByType({ type: t, status: "archived", grants: ALL_GRANTS, limit: 1000 }).items || [];
    if (!items.length) return { ok: true, count: 0 };
    const r = entities.commit({ actor: "owner", grants: ALL_GRANTS, ops: items.map((e: any) => ({ kind: "restore", id: e.id })) });
    if (r.ok) broadcastDataChange([{ type: t }]);
    return r.ok ? { ok: true, count: items.length } : { ok: false, error: r.error };
  };
  const handleDataItem = ({ action, id }: any) => {
    const ent = entities.get({ id, grants: ALL_GRANTS }).entity;
    if (!ent) return { ok: false, error: tx("err.item.notFound") };
    if (RESERVED_DATA_TYPES.has(ent.type)) return { ok: false, error: tx("err.type.system", { type: ent.type }) };
    const kind = action === "restore" ? "restore" : "archive";
    const r = entities.commit({ actor: "owner", grants: ALL_GRANTS, ops: [{ kind, id }] });
    if (r.ok) broadcastDataChange([{ type: ent.type }]);
    return r.ok ? { ok: true } : { ok: false, error: r.error };
  };
  // Server-backed per-app key/value storage → shared across the owner's devices (the client's IndexedDB is
  // only a per-origin offline cache; THIS is the source of truth). Kept per install (lib/app-storage.ts): the sandbox mediator
  // always passes the real manifest.id, and a sandboxed app (connect-src 'none') can't reach the orchestrator
  // directly, so an app can only touch its own KV. Quota-capped so one app can't balloon the DB.
  const APP_KV_MAX_BYTES = 8 * 1024 * 1024; // total per app
  const APP_KV_MAX_KEYS = 4000; // per app
  const APP_KV_MAX_VALUE = 2 * 1024 * 1024; // per key
  const handleAppKvGet = ({ app_id, install }: any = {}) => {
    if (!okAppId(app_id)) return { ok: false, error: "bad app_id" };
    const name = storageFor(db, { app_id, install });
    if (!name) return { ok: false, error: "no such app" };
    const kv: Record<string, any> = {};
    for (const r of db.appKvAll(name)) kv[r.key] = Buffer.from(r.value).toString("base64");
    return { ok: true, kv };
  };
  const handleAppKvSet = ({ app_id, install, key, value }: any = {}) => {
    if (!okAppId(app_id)) return { ok: false, error: "bad app_id" };
    const name = storageFor(db, { app_id, install });
    if (!name) return { ok: false, error: "no such app" };
    if (typeof key !== "string" || key.length === 0 || key.length > 512) return { ok: false, error: "bad key" };
    if (value === null || value === undefined) {
      db.appKvSet(name, key, null);
      return { ok: true };
    }
    let bytes;
    try {
      bytes = Buffer.from(String(value), "base64");
    } catch {
      return { ok: false, error: "bad value" };
    }
    if (bytes.length > APP_KV_MAX_VALUE) return { ok: false, error: "value too large" };
    // Quota check is approximate (an overwrite still counts the full new size) — conservative on purpose.
    if (db.appKvCount(name) >= APP_KV_MAX_KEYS) return { ok: false, error: "too many keys" };
    if (db.appKvBytes(name) + bytes.length > APP_KV_MAX_BYTES) return { ok: false, error: "quota exceeded" };
    db.appKvSet(name, key, bytes);
    return { ok: true };
  };
  // Data-lifecycle M4: master organizes the shared 📁 (file entities) into folders + flags duplicates.
  // LLM-backed (file-organize.mjs); applies a `folder` field per file. Non-destructive — dupes are reported,
  // never auto-deleted (file deletion is device-signed). The 📁 browser groups by the `folder` field.
  const handleOrganizeFiles = async ({ instruction = "" } = {}) => {
    const items = entities.query({ filter: { type: "file", limit: 500 }, grants: ALL_GRANTS }).items || [];
    if (!items.length) return { ok: true, grouped: 0, folders: [], duplicates: [] };
    const catalog = items.map((e: any) => ({
      id: e.id,
      name: e.data.name,
      mime: e.data.mime,
      size: e.data.size,
      summary: e.data.summary || "",
      tags: e.data.tags || [],
    }));
    const lang = langOf(entities);
    const r: any = await (organizeFiles as any)({ files: catalog, instruction, lang });
    if (!r.ok) return r;
    const valid = new Set(items.map((e: any) => e.id));
    const ops = r.assignments
      .filter((a: any) => valid.has(a.id))
      .map((a: any) => ({ kind: "patch", id: a.id, patch: { folder: String(a.folder).slice(0, 80) } }));
    if (ops.length) {
      const cr = entities.commit({ actor: "master", grants: ALL_GRANTS, ops });
      if (!cr.ok) return { ok: false, error: cr.error };
      broadcast({ type: "data-change", kinds: ["file"] });
    }
    const folders = [...new Set(ops.map((o: any) => o.patch.folder))];
    const dupes = (r.duplicates || []).map((g: any) => g.filter((id: any) => valid.has(id))).filter((g: any) => g.length > 1);
    return { ok: true, grouped: ops.length, folders, duplicates: dupes };
  };
  // `override` ({actor, grants}) is set when the caller's identity is established by the TRANSPORT
  // (a service's per-service data-socket), not self-declared body.app_id — so a service can't claim
  // another id's grants. WASM apps use the body.app_id path (same owner-trust network boundary).
  const handleData = (kind: any, body: any, override?: any) => {
    const actor = override?.actor || `app:${body.app_id}`;
    const grants = override?.grants || appGrants(body.app_id);
    if (kind === "query") return entities.query({ filter: body.filter, grants });
    if (kind === "get") return entities.get({ id: body.id, grants });
    if (kind === "commit") {
      // Rate-limit ONLY untrusted app commits (owner/master pass override.actor and are exempt).
      if (!override && body.app_id && !allowCommit(body.app_id)) return { ok: false, error: tx("err.commit.rate") };
      const r = entities.commit({ actor, grants, ops: body.ops });
      if (r.ok) broadcastDataChange(body.ops || []);
      return r;
    }
    return { ok: false, error: "unknown data op" };
  };
  return {
    appGrants,
    handleExportEntity,
    handleDataEdit,
    orphanedTypes,
    handleDataDelete,
    handleDataCatalog,
    handleDataList,
    handleDataRestore,
    handleDataItem,
    handleAppKvGet,
    handleAppKvSet,
    handleOrganizeFiles,
    handleData,
  };
};
