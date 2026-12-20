// Data contracts (docs/data-contracts.md): an app declares the shape of every data type it owns, in its
// manifest, and the OS keeps that declaration with the type. Whoever else touches the data (the data editor,
// another app's build, a widget) reads the declaration instead of guessing from existing records, and every
// write is checked against it.
//
//   [data.types.time_entry]
//   description = "Hours logged on one project on one day"
//   fields.project = "ref:project"
//   fields.minutes = "integer"
//   fields.note    = "text?"           # ? = optional
//   example = { project = "ent_…", minutes = 90 }
//
// The kinds are a small fixed set, like a database's column types: the OS knows nothing about invoices, it
// keeps what the app says.
import { parse as parseToml } from "smol-toml";
import { RESERVED_DATA_TYPES } from "../runtime/capabilities.mjs";

export type FieldSpec = { kind: string; optional: boolean; ref?: string; of?: string; values?: string[] };
export type TypeDecl = { description: string; fields: Record<string, FieldSpec>; example?: Record<string, unknown> };

/** The kinds a field may have. `ref:<type>`, `list:<kind>` and `enum:a|b` carry an argument. */
export const KINDS = ["text", "integer", "number", "boolean", "date", "datetime", "ref", "list", "enum", "object"];
const SCALARS = new Set(["text", "integer", "number", "boolean", "date", "datetime", "object"]);
const TYPE_NAME = /^[a-z][a-z0-9_]{0,47}$/;
const FIELD_NAME = /^[A-Za-z_][A-Za-z0-9_]{0,63}$/;

/**
 * One field's kind, as written in a manifest ("integer", "ref:project", "list:text", "enum:draft|sent", "text?").
 * @returns {FieldSpec|string} the spec, or an error message
 */
export const parseKind = (raw: unknown): FieldSpec | string => {
  if (typeof raw !== "string" || !raw.trim()) return 'a field\'s kind must be a text such as "text" or "ref:project"';
  let s = raw.trim();
  const optional = s.endsWith("?");
  if (optional) s = s.slice(0, -1).trim();
  const [head, ...rest] = s.split(":");
  const arg = rest.join(":").trim();
  if (SCALARS.has(head) && !arg) return { kind: head, optional };
  if (head === "ref")
    return TYPE_NAME.test(arg) ? { kind: "ref", ref: arg, optional } : `"${raw}": ref needs a type name, e.g. "ref:project"`;
  if (head === "list") {
    if (!SCALARS.has(arg) && !/^ref:[a-z][a-z0-9_]*$/.test(arg))
      return `"${raw}": list needs a plain kind or a ref, e.g. "list:text" or "list:ref:tag"`;
    return { kind: "list", of: arg, optional };
  }
  if (head === "enum") {
    const values = arg
      .split("|")
      .map((v) => v.trim())
      .filter(Boolean);
    return values.length >= 2 ? { kind: "enum", values, optional } : `"${raw}": enum needs at least two values, e.g. "enum:draft|sent"`;
  }
  return `"${raw}": unknown kind (use one of ${KINDS.join(", ")})`;
};

/** A field spec written back the way a manifest writes it. */
export const kindText = (f: FieldSpec) =>
  (f.kind === "ref"
    ? `ref:${f.ref}`
    : f.kind === "list"
      ? `list:${f.of}`
      : f.kind === "enum"
        ? `enum:${(f.values || []).join("|")}`
        : f.kind) + (f.optional ? "?" : "");

/**
 * The `[data.types.*]` declarations of a manifest.
 * @returns {{types: Record<string, TypeDecl>, errors: string[]}} errors name the type and field
 */
export const parseDataTypes = (tomlText: string): { types: Record<string, TypeDecl>; errors: string[] } => {
  const errors: string[] = [];
  const types: Record<string, TypeDecl> = {};
  let doc: any;
  try {
    doc = parseToml(String(tomlText || ""));
  } catch (e: any) {
    return { types, errors: [`manifest.toml does not parse: ${String(e?.message || e).split("\n")[0]}`] };
  }
  const decls = doc?.data?.types;
  if (decls == null) return { types, errors };
  if (typeof decls !== "object" || Array.isArray(decls)) return { types, errors: ["[data.types] must hold one table per type"] };
  for (const [name, d] of Object.entries<any>(decls)) {
    if (!TYPE_NAME.test(name)) {
      errors.push(`data type "${name}": use lowercase letters, digits and _ (start with a letter)`);
      continue;
    }
    if (!d || typeof d !== "object" || !d.fields || typeof d.fields !== "object" || !Object.keys(d.fields).length) {
      errors.push(`data type "${name}": declare its fields, e.g. fields.title = "text"`);
      continue;
    }
    const fields: Record<string, FieldSpec> = {};
    for (const [fname, kind] of Object.entries(d.fields)) {
      if (!FIELD_NAME.test(fname)) {
        errors.push(`data type "${name}", field "${fname}": not a valid field name`);
        continue;
      }
      const f = parseKind(kind);
      if (typeof f === "string") errors.push(`data type "${name}", field "${fname}": ${f}`);
      else fields[fname] = f;
    }
    const decl: TypeDecl = { description: typeof d.description === "string" ? d.description.slice(0, 300) : "", fields };
    if (d.example !== undefined) {
      if (!d.example || typeof d.example !== "object" || Array.isArray(d.example))
        errors.push(`data type "${name}": example must be a table`);
      else {
        decl.example = d.example;
        const bad = checkRecord(decl, d.example);
        if (bad) errors.push(`data type "${name}": its example does not match its fields — ${bad}`);
      }
    }
    types[name] = decl;
  }
  return { types, errors };
};

const DATE = /^\d{4}-\d{2}-\d{2}$/;
const ISO = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(:\d{2}(\.\d+)?)?(Z|[+-]\d{2}:?\d{2})?$/;
/** Ids an app may hold in a ref: the OS's own (`ent_…`), or the app's own text keys. */
const isId = (v: unknown) => typeof v === "string" && v.length > 0 && v.length <= 128;

const valueProblem = (f: FieldSpec, v: unknown, kind = f.kind): string | null => {
  switch (kind) {
    case "text":
      return typeof v === "string" ? null : "must be text";
    case "integer":
      return Number.isInteger(v) ? null : "must be a whole number";
    case "number":
      return typeof v === "number" && Number.isFinite(v) ? null : "must be a number";
    case "boolean":
      return typeof v === "boolean" ? null : "must be true or false";
    case "date":
      return typeof v === "string" && DATE.test(v) ? null : "must be a date as YYYY-MM-DD";
    case "datetime":
      return typeof v === "string" && ISO.test(v) ? null : "must be a date and time in ISO form (2027-01-04T09:30:00Z)";
    case "object":
      return v !== null && typeof v === "object" ? null : "must be an object";
    case "ref":
      return isId(v) ? null : `must be the id of a ${f.ref} record`;
    case "enum":
      return (f.values || []).includes(v as string) ? null : `must be one of ${(f.values || []).join(", ")}`;
    case "list": {
      if (!Array.isArray(v)) return "must be a list";
      const inner: FieldSpec = String(f.of).startsWith("ref:")
        ? { kind: "ref", ref: String(f.of).slice(4), optional: false }
        : { kind: String(f.of), optional: false };
      for (const x of v) {
        const p = valueProblem(inner, x);
        if (p) return `every item ${p}`;
      }
      return null;
    }
  }
  return null;
};

/**
 * Does a record match the declaration? Fields it does not declare are allowed (an app may keep extra UI
 * state); declared ones must have their kind, and required ones must be present. `null` and a missing value
 * are the same for an optional field. `values: false` leaves the offending value out of the message (for a
 * message that goes to a build agent: it needs the field, not the owner's data).
 * @returns {string|null} what is wrong, naming the field, or null
 */
export const checkRecord = (decl: TypeDecl, data: unknown, { values = true }: { values?: boolean } = {}): string | null => {
  if (data === null || typeof data !== "object" || Array.isArray(data)) return "a record must be an object";
  const rec = data as Record<string, unknown>;
  for (const [name, f] of Object.entries(decl.fields)) {
    const v = rec[name];
    if (v === undefined || v === null) {
      if (!f.optional) return `field "${name}" is required`;
      continue;
    }
    const p = valueProblem(f, v);
    if (p) return `field "${name}" ${p}${values ? ` (got ${JSON.stringify(v).slice(0, 40)})` : ""}`;
  }
  return null;
};

/** The JSON schema the OS stores for a declared type; the declaration itself rides along under x- keys. */
export const toStoredSchema = (decl: TypeDecl, owner: string) => ({
  type: "object",
  required: Object.entries(decl.fields)
    .filter(([, f]) => !f.optional)
    .map(([k]) => k),
  "x-owner": owner,
  "x-fields": Object.fromEntries(Object.entries(decl.fields).map(([k, f]) => [k, kindText(f)])),
  ...(decl.example ? { "x-example": decl.example } : {}),
});

/** The declaration kept in a stored schema, or null for a type nobody declared (OS types, imports, old apps). */
export const declFromSchema = (schema: any, description = ""): (TypeDecl & { owner: string }) | null => {
  if (!schema || typeof schema !== "object" || !schema["x-fields"] || !schema["x-owner"]) return null;
  const fields: Record<string, FieldSpec> = {};
  for (const [k, raw] of Object.entries(schema["x-fields"])) {
    const f = parseKind(raw);
    if (typeof f !== "string") fields[k] = f;
  }
  return { description, fields, owner: String(schema["x-owner"]), ...(schema["x-example"] ? { example: schema["x-example"] } : {}) };
};

/**
 * What a new declaration breaks for records written under the old one: a field removed, a kind changed, an
 * optional field made required, a required field added. Adding an optional field breaks nothing.
 * @returns {string[]}
 */
export const breakingChanges = (prev: TypeDecl, next: TypeDecl): string[] => {
  const out: string[] = [];
  for (const [k, f] of Object.entries(prev.fields)) {
    const n = next.fields[k];
    if (!n) out.push(`field "${k}" was removed`);
    else if (kindText({ ...n, optional: false }) !== kindText({ ...f, optional: false }))
      out.push(`field "${k}" changed from ${kindText(f)} to ${kindText(n)}`);
    else if (f.optional && !n.optional) out.push(`field "${k}" became required`);
  }
  for (const [k, n] of Object.entries(next.fields)) if (!prev.fields[k] && !n.optional) out.push(`new field "${k}" is required`);
  return out;
};

/**
 * Declarations as a model reads them: one block per type, its fields with their kinds, and its example.
 * @param {Array<{name:string, owner?:string} & TypeDecl>} list
 */
export const describeDecls = (list: Array<{ name: string; owner?: string } & TypeDecl>) =>
  list
    .map((t) =>
      [
        `- type "${t.name}"${t.owner ? ` (owned by the app "${t.owner}")` : ""}${t.description ? ` — ${t.description}` : ""}`,
        ...Object.entries(t.fields).map(([k, f]) => `    ${k}: ${kindText(f)}`),
        ...(t.example ? [`    example: ${JSON.stringify(t.example).slice(0, 300)}`] : []),
      ].join("\n"),
    )
    .join("\n");

/**
 * What a build's manifest gets wrong about data contracts, as lines a fix prompt can carry. Pure: the caller
 * passes what the OS already holds.
 * @param {string} tomlText the app's manifest.toml
 * @param {string} appId
 * @param {string[]} writes the types the app writes ([capabilities.data] write)
 * @param {Array<{name:string, owner:string} & TypeDecl>} declared every type some app has declared
 * @param {Record<string, number>} counts records stored per type
 * @param {((type: string) => Array<Record<string, unknown>>)|null} [records] the records stored under a type
 *   (their data). With it, a declaration that the stored records do not fit is sent back: the first time an
 *   older app declares a type, nothing else compares the two, and every later change to such a record would be
 *   refused by the store.
 * @returns {string[]}
 */
export const contractProblems = (
  tomlText: string,
  appId: string,
  writes: string[],
  declared: Array<{ name: string; owner: string } & TypeDecl>,
  counts: Record<string, number> = {},
  records: ((type: string) => Array<Record<string, unknown>>) | null = null,
): string[] => {
  const { types, errors } = parseDataTypes(tomlText);
  const out = [...errors];
  const byName = new Map(declared.map((d) => [d.name, d]));
  for (const [name, decl] of Object.entries(types)) {
    // The OS's own types (the owner's notes, the chat, files, the shell). An app that declared one became its
    // owner at install, and the master's next note was then refused against the app's declaration.
    if (RESERVED_DATA_TYPES.has(name)) {
      out.push(
        `data type "${name}" belongs to the OS (the owner's memory, files, the chat, the shell): an app cannot declare it. Pick a name of this app's own, such as "${appId.replace(/-/g, "_")}_${name}".`,
      );
      continue;
    }
    const prev = byName.get(name);
    if (prev && prev.owner !== appId) {
      out.push(
        `data type "${name}" belongs to the app "${prev.owner}": do not declare it. To use its records, read or write it as declared there; for records of this app's own, pick another name.`,
      );
      continue;
    }
    let broken: string[] = [];
    if (prev && (counts[name] || 0) > 0) {
      broken = breakingChanges(prev, decl);
      if (broken.length)
        out.push(
          `data type "${name}" already holds ${counts[name]} record(s), and the new declaration breaks them: ${broken.join("; ")}. Keep every existing field and its kind; add new fields as optional ("text?").`,
        );
    }
    // The records themselves (no values in the message: field names and kinds only).
    if (records && !broken.length) {
      const rows = records(name) || [];
      const why = new Map<string, number>();
      for (const row of rows) {
        const bad = checkRecord(decl, row, { values: false });
        if (bad) why.set(bad, (why.get(bad) || 0) + 1);
      }
      if (why.size)
        out.push(
          `data type "${name}": ${[...why.values()].reduce((a, b) => a + b, 0)} of the ${rows.length} record(s) already stored do not fit this declaration — ` +
            `${[...why.entries()]
              .slice(0, 4)
              .map(([w, n]) => `${w} (${n} record(s))`)
              .join(
                "; ",
              )}. Declare the fields as the stored records have them (a field some records lack is optional: "text?"), and keep the code reading and writing that shape.`,
        );
    }
  }
  for (const w of writes || []) {
    if (types[w]) continue;
    const other = byName.get(w);
    if (other && other.owner !== appId) continue; // writing another app's declared type, by its declaration
    out.push(
      `the app writes data type "${w}" but does not declare its shape: add [data.types.${w}] to manifest.toml with every field the code stores (fields.<name> = "<kind>") and one example record.`,
    );
  }
  return out;
};

/** The "@label" strings in a value (a string or a list of strings), without the "@". */
const labelsIn = (v: unknown): string[] =>
  typeof v === "string" && v.startsWith("@") && v.length > 1 ? [v.slice(1)] : Array.isArray(v) ? v.flatMap(labelsIn) : [];
/** Is this field declared to hold a reference (or a list of them)? */
const isRefField = (f?: FieldSpec) => !!f && (f.kind === "ref" || (f.kind === "list" && String(f.of).startsWith("ref:")));

/**
 * Turn the data editor's proposed ops into ops the data layer can commit, or a reason each one was not taken.
 * A create may carry a label; another op points at it with "@label" and gets the id minted here, so a client
 * and its projects can be made in one edit. "@…" means a label only where a reference is meant: in a field
 * declared `ref`, or (no declaration) when it names a label of this edit — a note that starts with "@anna"
 * is text. Every create and patch of a declared type is checked against its
 * declaration; for a type nobody declared, a create must carry the fields of its existing records. Nothing is
 * dropped without a reason.
 * @param {Object} o
 * @param {any[]} o.ops what the editor proposed
 * @param {string[]} o.targets the types this edit may write
 * @param {Record<string, TypeDecl>} o.decls declarations of (some of) the targets
 * @param {Map<string, {type:string, data:Record<string, unknown>}>} o.existing records the edit may patch or archive
 * @param {Record<string, string[]>} [o.legacyKeys] for an undeclared target: the fields its records carry
 * @param {() => string} o.newId mints a record id
 * @returns {{ops: any[], rejected: string[]}}
 */
export const planEditOps = ({
  ops,
  targets,
  decls,
  existing,
  legacyKeys = {},
  newId,
}: {
  ops: any[];
  targets: string[];
  decls: Record<string, TypeDecl>;
  existing: Map<string, { type: string; data: Record<string, unknown> }>;
  legacyKeys?: Record<string, string[]>;
  newId: () => string;
}) => {
  const out: any[] = [];
  const rejected: string[] = [];
  const ids = new Map<string, string>();
  for (const op of ops || []) if (op && op.kind === "create" && typeof op.label === "string" && op.label) ids.set(op.label, newId());
  const stored = new Set<string>();
  const resolve = (v: unknown): unknown =>
    typeof v === "string" && v.startsWith("@") && ids.has(v.slice(1)) ? ids.get(v.slice(1)) : Array.isArray(v) ? v.map(resolve) : v;
  // The labels a record points at, and its data with them swapped for ids — in reference fields only.
  const pointers = (type: string, data: Record<string, unknown>) => {
    const decl = decls[type];
    const refKeys = Object.keys(data).filter((k) => (decl ? isRefField(decl.fields[k]) : labelsIn(data[k]).some((l) => ids.has(l))));
    return {
      labels: refKeys.flatMap((k) => labelsIn(data[k])),
      resolved: Object.fromEntries(Object.entries(data).map(([k, v]) => [k, refKeys.includes(k) ? resolve(v) : v])),
    };
  };
  const fit = (type: string, data: Record<string, unknown>) => {
    const decl = decls[type];
    if (decl) return checkRecord(decl, data);
    const keys = legacyKeys[type];
    const missing = keys ? keys.filter((k) => !(k in data)) : [];
    return missing.length ? `missing ${missing.map((k) => `"${k}"`).join(", ")} (the fields its existing records carry)` : null;
  };
  const brief = (d: unknown) => JSON.stringify(d).slice(0, 80);
  for (const op of ops || []) {
    if (!op || typeof op !== "object") continue;
    if (op.kind === "create") {
      const type = String(op.type || (targets.length === 1 ? targets[0] : ""));
      if (!targets.includes(type)) {
        rejected.push(`a record of type "${type || "?"}" is not part of this edit: ${brief(op.data)}`);
        continue;
      }
      if (!op.data || typeof op.data !== "object" || Array.isArray(op.data)) {
        rejected.push(`a ${type} record with no fields`);
        continue;
      }
      const { labels, resolved: data } = pointers(type, op.data);
      const missingLabels = labels.filter((l) => !ids.has(l) || !stored.has(l));
      if (missingLabels.length) {
        rejected.push(
          `a ${type} record points at ${missingLabels.map((l) => "@" + l).join(", ")}, which was not stored: ${brief(op.data)}`,
        );
        continue;
      }
      const bad = fit(type, data);
      if (bad) {
        rejected.push(`a ${type} record: ${bad} — ${brief(op.data)}`);
        continue;
      }
      const id = typeof op.label === "string" && ids.has(op.label) ? ids.get(op.label) : undefined;
      if (id) stored.add(op.label);
      out.push({ kind: "create", type, data, ...(id ? { id } : {}) });
    } else if (op.kind === "patch" || op.kind === "archive") {
      const cur = existing.get(String(op.id || ""));
      if (!cur) {
        rejected.push(`${op.kind} of a record that is not there (${String(op.id || "no id")})`);
        continue;
      }
      if (!targets.includes(cur.type)) {
        rejected.push(`${op.kind} of a ${cur.type} record, which is not part of this edit`);
        continue;
      }
      if (op.kind === "archive") {
        out.push({ kind: "archive", id: op.id });
        continue;
      }
      const patch = pointers(cur.type, op.data || op.patch || {}).resolved;
      const bad = decls[cur.type] ? checkRecord(decls[cur.type], { ...cur.data, ...patch }) : null;
      if (bad) {
        rejected.push(`a change to a ${cur.type} record: ${bad}`);
        continue;
      }
      out.push({ kind: "patch", id: op.id, patch });
    } else rejected.push(`an operation of unknown kind "${String(op.kind)}"`);
  }
  return { ops: out, rejected };
};
