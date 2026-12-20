// Data contracts (data/contracts.ts): parsing a manifest's [data.types], checking records, breaking changes.
// Pure. Run: node orchestrator/tests/contracts-test.mjs
import "./test-env.mjs"; // FIRST: throwaway folders + the write guard
import {
  parseKind,
  parseDataTypes,
  checkRecord,
  toStoredSchema,
  declFromSchema,
  breakingChanges,
  describeDecls,
  contractProblems,
  planEditOps,
} from "../data/contracts.ts";

let pass = 0,
  fail = 0;
const ok = (c, m, extra = "") => {
  console.log(`${c ? "ok  " : "FAIL"}  ${m}${c || !extra ? "" : "  — " + extra}`);
  c ? pass++ : fail++;
};

// ── kinds ──
ok(parseKind("integer").kind === "integer" && !parseKind("integer").optional, "a plain kind");
ok(parseKind("text?").optional === true, "a trailing ? makes it optional");
ok(parseKind("ref:project").ref === "project", "ref carries its type");
ok(parseKind("list:ref:tag").of === "ref:tag", "a list of refs");
ok(JSON.stringify(parseKind("enum:draft|sent|paid").values) === '["draft","sent","paid"]', "enum values");
for (const bad of ["", "money", "ref:", "ref:Bad Name", "enum:one", "list:money", 5])
  ok(typeof parseKind(bad) === "string", `refused: ${JSON.stringify(bad)}`);

// ── a manifest ──
const manifest = `
id = "client-work"
[capabilities.data]
write = ["project", "time_entry"]

[data.types.project]
description = "A piece of work for one client"
fields.client = "ref:client"
fields.name = "text"
fields.rate_cents = "integer"
fields.status = "enum:active|done"
example = { client = "ent_01", name = "Brand refresh", rate_cents = 8000, status = "active" }

[data.types.time_entry]
fields.project = "ref:project"
fields.date = "date"
fields.minutes = "integer"
fields.note = "text?"
fields.tags = "list:text?"
`;
const { types, errors } = parseDataTypes(manifest);
ok(errors.length === 0, "a good manifest parses with no errors", errors.join("; "));
ok(Object.keys(types).join(",") === "project,time_entry", "both types are read");
ok(types.project.description.startsWith("A piece"), "the description is kept");
ok(types.project.example?.name === "Brand refresh", "the example is kept");
ok(
  parseDataTypes('id = "x"').errors.length === 0 && !Object.keys(parseDataTypes('id = "x"').types).length,
  "no [data.types] is not an error",
);

const bad = parseDataTypes(`
[data.types.Invoice]
fields.x = "text"
[data.types.empty]
description = "no fields"
[data.types.wrongkind]
fields.amount = "money"
[data.types.badexample]
fields.n = "integer"
example = { n = "seven" }
`);
ok(
  bad.errors.some((e) => e.includes('"Invoice"')),
  "an uppercase type name is refused",
);
ok(
  bad.errors.some((e) => e.includes('"empty"')),
  "a type with no fields is refused",
);
ok(
  bad.errors.some((e) => e.includes("money")),
  "an unknown kind is refused, naming it",
);
ok(
  bad.errors.some((e) => e.includes("badexample") && e.includes("example")),
  "an example that does not match is refused",
);
ok(parseDataTypes("this is = not toml [").errors[0]?.includes("does not parse"), "a broken manifest says so");

// ── records ──
const te = types.time_entry;
ok(checkRecord(te, { project: "ent_1", date: "2027-01-04", minutes: 90 }) === null, "a good record passes");
ok(
  checkRecord(te, { project: "ent_1", date: "2027-01-04", minutes: 90, note: null, extra: 1 }) === null,
  "null optional and extra fields pass",
);
ok(/minutes.*required/.test(checkRecord(te, { project: "ent_1", date: "2027-01-04" })), "a missing required field is named");
ok(
  /minutes.*whole number/.test(checkRecord(te, { project: "ent_1", date: "2027-01-04", minutes: "90" })),
  "text where a number belongs is refused",
);
ok(/date/.test(checkRecord(te, { project: "ent_1", date: "4 Jan 2027", minutes: 90 })), "a date in another form is refused");
ok(
  /tags.*every item/.test(checkRecord(te, { project: "ent_1", date: "2027-01-04", minutes: 1, tags: ["a", 2] })),
  "a list item of the wrong kind",
);
ok(
  /status.*one of/.test(checkRecord(types.project, { client: "c", name: "n", rate_cents: 1, status: "maybe" })),
  "a value outside the enum",
);
ok(checkRecord(te, ["x"]) !== null && checkRecord(te, null) !== null, "a non-object is refused");

// ── stored form ──
const schema = toStoredSchema(te, "client-work");
ok(JSON.stringify(schema.required) === '["project","date","minutes"]', "required fields are listed");
const back = declFromSchema(JSON.parse(JSON.stringify(schema)), "Hours");
ok(
  back && back.owner === "client-work" && back.fields.note.optional && back.fields.project.ref === "project",
  "the declaration reads back",
);
ok(declFromSchema({ type: "object", required: ["text"] }) === null, "a type nobody declared reads back as none");

// ── changes ──
const next = (extra) => parseDataTypes(`[data.types.t]\n${extra}`).types.t;
const base = next('fields.a = "text"\nfields.b = "integer?"');
ok(
  breakingChanges(base, next('fields.a = "text"\nfields.b = "integer?"\nfields.c = "text?"')).length === 0,
  "adding an optional field breaks nothing",
);
ok(breakingChanges(base, next('fields.a = "text?"\nfields.b = "integer?"')).length === 0, "making a field optional breaks nothing");
ok(
  breakingChanges(base, next('fields.b = "integer?"')).some((x) => x.includes("removed")),
  "a removed field",
);
ok(
  breakingChanges(base, next('fields.a = "integer"\nfields.b = "integer?"')).some((x) => x.includes("changed")),
  "a changed kind",
);
ok(
  breakingChanges(base, next('fields.a = "text"\nfields.b = "integer"')).some((x) => x.includes("required")),
  "an optional field made required",
);
ok(
  breakingChanges(base, next('fields.a = "text"\nfields.b = "integer?"\nfields.c = "text"')).some((x) => x.includes("new field")),
  "a new required field",
);

// ── for a model ──
const text = describeDecls([{ name: "time_entry", owner: "client-work", ...te }]);
ok(
  text.includes('type "time_entry" (owned by the app "client-work")') &&
    text.includes("project: ref:project") &&
    text.includes("note: text?"),
  "the description a model reads",
);

// ── the build gate ──
const mine = `[data.types.te]\nfields.minutes = "integer"\nfields.note = "text?"\n`;
const decl = (name, owner, src) => ({ name, owner, ...parseDataTypes(`[data.types.${name}]\n${src}`).types[name] });
ok(contractProblems(mine, "app-a", ["te"], []).length === 0, "a written type declared in the manifest passes");
ok(
  contractProblems('id = "x"', "app-a", ["te"], [])[0]?.includes("does not declare its shape"),
  "a written type with no declaration is sent back",
);
ok(
  contractProblems('id = "x"', "app-a", ["te"], [decl("te", "app-b", 'fields.x = "text"')]).length === 0,
  "writing another app's declared type needs no declaration",
);
ok(
  contractProblems(mine, "app-a", ["te"], [decl("te", "app-b", 'fields.x = "text"')])[0]?.includes('belongs to the app "app-b"'),
  "declaring a type another app owns is sent back",
);
const prev = decl("te", "app-a", 'fields.minutes = "integer"\nfields.note = "text?"\nfields.gone = "text"');
ok(contractProblems(mine, "app-a", ["te"], [prev], { te: 0 }).length === 0, "an empty type may change freely");
ok(
  contractProblems(mine, "app-a", ["te"], [prev], { te: 3 })[0]?.includes("breaks them"),
  "a change that breaks stored records is sent back",
);
ok(
  contractProblems(`[data.types.te]\nfields.minutes = "money"`, "app-a", ["te"], []).some((x) => x.includes("money")),
  "a bad declaration is sent back",
);

// ── the data editor's ops ──
{
  const decls = parseDataTypes(`
[data.types.pe_client]
fields.name = "text"
[data.types.pe_project]
fields.client = "ref:pe_client"
fields.name = "text"
fields.rate = "integer"
`).types;
  let n = 0;
  const newId = () => `ent_${String(++n).padStart(26, "0")}`;
  const existing = new Map([["ent_old", { type: "pe_project", data: { client: "ent_c0", name: "Old", rate: 50 } }]]);
  const targets = ["pe_client", "pe_project"];
  const plan = planEditOps({
    targets,
    decls,
    existing,
    newId,
    ops: [
      { kind: "create", type: "pe_client", label: "c1", data: { name: "Acme" } },
      { kind: "create", type: "pe_project", data: { client: "@c1", name: "Brand refresh", rate: 80 } },
      { kind: "create", type: "pe_project", data: { client: "@c1", name: "Bad", rate: "80" } },
      { kind: "create", type: "pe_project", data: { client: "@nope", name: "Lost", rate: 1 } },
      { kind: "patch", id: "ent_old", data: { rate: 85 } },
      { kind: "patch", id: "ent_old", data: { rate: 8.5 } },
      { kind: "archive", id: "ent_old" },
      { kind: "archive", id: "ent_missing" },
      { kind: "create", type: "note", data: { text: "x" } },
    ],
  });
  const created = plan.ops.filter((o) => o.kind === "create");
  ok(
    created.length === 2 && created[0].id && created[1].data.client === created[0].id,
    "a project points at the client made in the same edit",
  );
  ok(
    plan.rejected.some((r) => r.includes("rate") && r.includes("whole number")),
    "a record that does not fit is reported, not dropped silently",
  );
  ok(
    plan.rejected.some((r) => r.includes("@nope")),
    "a pointer to a label that was never stored is reported",
  );
  ok(
    plan.ops.some((o) => o.kind === "patch" && o.patch.rate === 85),
    "a patch that keeps the record valid is taken",
  );
  ok(
    plan.rejected.some((r) => r.startsWith("a change to a pe_project")),
    "a patch that breaks the record is reported",
  );
  ok(
    plan.ops.some((o) => o.kind === "archive" && o.id === "ent_old"),
    "an archive of a known record is taken",
  );
  ok(
    plan.rejected.some((r) => r.includes("ent_missing")),
    "an archive of an unknown record is reported",
  );
  ok(
    plan.rejected.some((r) => r.includes('"note"')),
    "a type outside the edit is reported",
  );
  // "@…" is a label only where a reference is meant: a text that starts with "@" is text.
  const notes = parseDataTypes('[data.types.pe_note]\nfields.text = "text"\nfields.about = "ref:pe_client?"').types;
  const at = planEditOps({
    targets: ["pe_note"],
    decls: notes,
    existing: new Map(),
    newId,
    ops: [
      { kind: "create", type: "pe_note", data: { text: "@anna said the logo is fine" } },
      { kind: "create", type: "pe_note", data: { text: "x", about: "@nobody" } },
    ],
  });
  ok(at.ops.length === 1 && at.ops[0].data.text === "@anna said the logo is fine", "a text that starts with @ is stored as text");
  ok(at.rejected.length === 1 && at.rejected[0].includes("@nobody"), "…and an unknown label in a ref field is still reported");
  const legacy = planEditOps({
    targets: ["old_t"],
    decls: {},
    existing: new Map(),
    legacyKeys: { old_t: ["title", "body"] },
    newId,
    ops: [
      { kind: "create", data: { title: "a", body: "b" } },
      { kind: "create", data: { title: "a" } },
    ],
  });
  ok(
    legacy.ops.length === 1 && legacy.rejected[0]?.includes('"body"'),
    "an undeclared type still needs its records' fields, and says which are missing",
  );
}

// ── stored records must fit a (first) declaration ──
{
  const m = '[data.types.old_t]\nfields.title = "text"\nfields.minutes = "integer"\n';
  const rows = { old_t: [{ title: "a", minutes: 5 }, { title: "b", minutes: "7" }, { title: "c" }] };
  const p = contractProblems(m, "app-a", ["old_t"], [], { old_t: 3 }, (t) => rows[t] || []);
  ok(
    p.length === 1 && p[0].includes("2 of the 3 record(s)") && p[0].includes('"minutes"'),
    "a first declaration that stored records do not fit is sent back",
    p[0],
  );
  ok(!/"7"/.test(p[0]) && !p[0].includes("got"), "…naming fields, never the stored values");
  const fits = '[data.types.old_t]\nfields.title = "text"\nfields.minutes = "integer?"\n';
  const rows2 = { old_t: [{ title: "a", minutes: 5 }, { title: "c" }] };
  ok(
    contractProblems(fits, "app-a", ["old_t"], [], { old_t: 2 }, (t) => rows2[t] || []).length === 0,
    "a declaration the records fit passes",
  );
}

// ── an app cannot declare one of the OS's own types ──
// It used to pass the gate, and install made the app the owner of "note": the master's next note was then
// checked against the app's declaration and refused.
{
  const toml = `id = "taker"\n[data.types.note]\nfields.title = "text"\nfields.priority = "integer"\n`;
  const probs = contractProblems(toml, "taker", ["note"], [], {}, null);
  ok(
    probs.some((p) => /"note" belongs to the OS/.test(p)),
    "the build gate refuses an app that declares note",
    probs.join(" | "),
  );
  const { openDb } = await import("../storage/db.mjs");
  const { makeEntities, ALL_GRANTS } = await import("../storage/entities.mjs");
  const { rmSync } = await import("node:fs");
  const { join } = await import("node:path");
  const { tmpdir } = await import("node:os");
  const dbPath = join(tmpdir(), `pai-contracts-${process.pid}.db`);
  try {
    const E = makeEntities(openDb(dbPath)._db);
    E.seedCoreTypes();
    const r = E.declareTypes("taker", parseDataTypes(toml).types);
    ok(r.ok === false && /belongs to the OS/.test(r.error), "…and install refuses it too", JSON.stringify(r));
    ok(E.declaration("note") === null, "note keeps no app's declaration");
    const c = E.commit({
      actor: "master",
      grants: ALL_GRANTS,
      ops: [{ kind: "create", type: "note", data: { text: "the owner likes tea" } }],
    });
    ok(c.ok, "the master can still store a note", JSON.stringify(c).slice(0, 160));
  } finally {
    rmSync(dbPath, { force: true });
  }
}

console.log(`\n${pass}/${pass + fail} checks passed`);
process.exit(fail ? 1 : 0);
