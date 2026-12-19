// Import an uploaded STRUCTURED file (JSON) into the shared entity layer: parse it, infer a type
// schema from its shape, register the type, and commit the data as entities. Turns a file that apps
// can't read (uploads are invisible to apps) into runtime-readable, queryable `data` — so an app can
// read/edit it, widgets can show it, and the master can reason about it. For a one-shot transform
// (→ PDF/convert) use process_files; this is the INPUT bridge (file → data). See file-edit.mjs.
import { makeT } from "../i18n/i18n.mjs";
import { RESERVED_DATA_TYPES } from "../runtime/capabilities.mjs";
import { MESSAGES } from "../i18n/messages/core.mjs";

const t = makeT(MESSAGES);

/** Shallow JSON-type of a value for schema inference. */
const jsType = (v) => (Array.isArray(v) ? "array" : v === null ? "null" : typeof v);

/** Infer a shallow json_schema (top-level field names + rough types) from one object. */
export const inferSchema = (obj) => {
  const properties = {};
  for (const [k, v] of Object.entries(obj || {})) properties[k] = { type: jsType(v) };
  return { type: "object", properties };
};

/** Derive a safe entity type name from an explicit name or the file's stem. */
const typeNameFrom = (type, fileName) => {
  const base = (type || String(fileName || "").replace(/\.[^.]+$/, ""))
    .toLowerCase()
    .replace(/[^a-z0-9_]+/g, "_")
    .replace(/^_+|_+$/g, "")
    .slice(0, 40);
  return base || "record";
};

/**
 * @param {{entities, grants, cfg, getBytes:function, fileId:string, type?:string}} a
 * @returns {Promise<{ok, type?, count?, ids?, schema?, error?}>}
 */
export const importFileToEntity = async ({ entities, grants, cfg, getBytes, fileId, type }) => {
  const ent = entities.get({ id: fileId, grants }).entity;
  if (!ent || ent.type !== "file") return { ok: false, error: t("file.notFound") };
  const name = ent.data.name || "file";
  const isJson = String(ent.data.mime || "").includes("json") || /\.json$/i.test(name);
  if (!isJson) return { ok: false, error: t("import.jsonOnly") };
  const got = await getBytes(cfg, ent.data.r2key);
  if (!got.ok) return { ok: false, error: t("file.downloadFailed", { status: got.status || "?" }) };
  let parsed;
  try {
    parsed = JSON.parse(got.bytes.toString("utf8"));
  } catch {
    return { ok: false, error: t("import.badJson") };
  }
  const rows = Array.isArray(parsed) ? parsed : [parsed];
  if (!rows.length) return { ok: false, error: t("import.empty") };
  if (rows.some((r) => r === null || typeof r !== "object" || Array.isArray(r))) return { ok: false, error: t("import.shape") };
  const typeName = typeNameFrom(type, name);
  // The OS's own types are not import targets: a file called note.json / shell.json used to re-register
  // (replace the schema of) a core type and pour its rows into it (AUDIT.md B20).
  if (RESERVED_DATA_TYPES.has(typeName)) return { ok: false, error: t("import.reservedType", { type: typeName }) };
  const schema = inferSchema(rows[0]);
  entities.registerType({ name: typeName, description: `Imported from ${name}`, json_schema: schema });
  const r = entities.commit({
    actor: "owner",
    grants,
    ops: rows.map((data) => ({ kind: "create", type: typeName, data, reason: `import ${name}` })),
  });
  if (!r.ok) return { ok: false, error: r.error }; // e.g. a row > 64KB → entity cap rejects it
  return { ok: true, type: typeName, count: r.results.length, ids: r.results.map((x) => x.id), schema };
};
