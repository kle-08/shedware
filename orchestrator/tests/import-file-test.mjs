// Deterministic tests for import_file (JSON file → entity data). Mock R2 + temp entity DB.
// Run: node orchestrator/tests/import-file-test.mjs
import "./test-env.mjs"; // FIRST: throwaway folders + the write guard
import { openDb } from "../storage/db.mjs";
import { makeEntities, ALL_GRANTS } from "../storage/entities.mjs";
import { importFileToEntity, inferSchema } from "../storage/import-file.mjs";
import { rmSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";

const results = [];
const check = (name, cond, extra = "") => {
  results.push(!!cond);
  console.log(`${cond ? "ok  " : "FAIL"}  ${name}${extra ? "  — " + extra : ""}`);
};

const dbPath = join(tmpdir(), `pai-import-${process.pid}.db`);
const db = openDb(dbPath);
const E = makeEntities(db._db);

// Mock R2: a store keyed by r2key.
const store = new Map();
const getBytes = async (_cfg, key) => (store.has(key) ? { ok: true, bytes: store.get(key) } : { ok: false, status: 404 });
// Seed a `file` entity + its blob; returns fileId.
const seedFile = (name, mime, content) => {
  const key = "uploads/" + name;
  store.set(key, Buffer.from(typeof content === "string" ? content : JSON.stringify(content)));
  const c = E.commit({
    actor: "owner",
    grants: ALL_GRANTS,
    ops: [{ kind: "create", type: "file", data: { name, mime, size: 1, r2key: key } }],
  });
  return c.results[0].id;
};

try {
  E.seedCoreTypes();

  // inferSchema (pure)
  const s = inferSchema({ name: "An", age: 30, skills: ["a"], meta: { x: 1 }, ok: true });
  check(
    "inferSchema field types",
    s.properties.name.type === "string" &&
      s.properties.age.type === "number" &&
      s.properties.skills.type === "array" &&
      s.properties.meta.type === "object" &&
      s.properties.ok.type === "boolean",
    JSON.stringify(s.properties),
  );

  // A — object JSON → one entity of an inferred type, schema registered.
  const resumeId = seedFile("an-resume.json", "application/json", { name: "An", title: "Backend Engineer", skills: ["Node", "Rust"] });
  const a = await importFileToEntity({ entities: E, grants: ALL_GRANTS, cfg: null, getBytes, fileId: resumeId, type: "resume" });
  check("A import ok, 1 entity, type=resume", a.ok && a.count === 1 && a.type === "resume", a.error || "");
  check("A type registered with schema", !!E.getType("resume") && E.getType("resume").json_schema.properties.title.type === "string");
  const q = E.query({ filter: { type: "resume", limit: 10 }, grants: ALL_GRANTS });
  check("A entity readable (runtime-accessible data)", q.ok && q.items.length === 1 && q.items[0].data.title === "Backend Engineer");
  const types = E.allTypes();
  check(
    "A allTypes lists the imported type + schema",
    types.some((t) => t.name === "resume" && t.json_schema.properties.title.type === "string"),
  );

  // B — array JSON → many entities.
  const contactsId = seedFile("contacts.json", "application/json", [{ name: "A" }, { name: "B" }, { name: "C" }]);
  const b = await importFileToEntity({ entities: E, grants: ALL_GRANTS, cfg: null, getBytes, fileId: contactsId, type: "contact" });
  check("B array → many entities", b.ok && b.count === 3, b.error || "");
  check("B all queryable", E.query({ filter: { type: "contact", limit: 10 }, grants: ALL_GRANTS }).items.length === 3);

  // C — type name derived from filename when not given.
  const noteId = seedFile("my-notes.json", "application/json", { text: "hi" });
  const c = await importFileToEntity({ entities: E, grants: ALL_GRANTS, cfg: null, getBytes, fileId: noteId });
  check("C type derived from filename", c.ok && c.type === "my_notes", c.type);

  // D — non-JSON rejected.
  const pdfId = seedFile("doc.pdf", "application/pdf", "not json");
  const d = await importFileToEntity({ entities: E, grants: ALL_GRANTS, cfg: null, getBytes, fileId: pdfId });
  check("D non-JSON rejected", !d.ok && /JSON/.test(d.error), d.error);

  // E — invalid JSON rejected.
  const badId = seedFile("bad.json", "application/json", "{not valid");
  const e = await importFileToEntity({ entities: E, grants: ALL_GRANTS, cfg: null, getBytes, fileId: badId });
  check("E invalid JSON rejected", !e.ok && /not valid JSON/.test(e.error), e.error);

  // F — scalar/array-of-scalar rejected (entities are objects).
  const scalarId = seedFile("nums.json", "application/json", [1, 2, 3]);
  const f = await importFileToEntity({ entities: E, grants: ALL_GRANTS, cfg: null, getBytes, fileId: scalarId });
  check("F array of non-objects rejected", !f.ok && /object/.test(f.error), f.error);

  // G — oversized row rejected by the 64KB entity cap.
  const bigId = seedFile("big.json", "application/json", { blob: "x".repeat(70000) });
  const g = await importFileToEntity({ entities: E, grants: ALL_GRANTS, cfg: null, getBytes, fileId: bigId });
  check("G oversized row rejected (entity cap)", !g.ok && /too large/.test(g.error), g.error);

  // H — missing file rejected.
  const h = await importFileToEntity({ entities: E, grants: ALL_GRANTS, cfg: null, getBytes, fileId: "nope" });
  check("H missing file rejected", !h.ok && /file not found/.test(h.error));

  // AUDIT.md B20 — a file named after a core type does not replace that type.
  const noteSchema = JSON.stringify(E.getType("note"));
  const notes = E.query({ filter: { type: "note", limit: 1000 }, grants: ALL_GRANTS }).items.length;
  const byName = await importFileToEntity({
    entities: E,
    grants: ALL_GRANTS,
    cfg: null,
    getBytes,
    fileId: seedFile("note.json", "application/json", [{ hacked: true }]),
  });
  const byArg = await importFileToEntity({
    entities: E,
    grants: ALL_GRANTS,
    cfg: null,
    getBytes,
    fileId: seedFile("x.json", "application/json", [{ a: 1 }]),
    type: "Shell",
  });
  check("a file named after a core type is refused", !byName.ok && /note/.test(byName.error), byName.error);
  check("…so is an explicit core type name", !byArg.ok, byArg.error);
  check(
    "…and the core type and its rows are untouched",
    JSON.stringify(E.getType("note")) === noteSchema &&
      E.query({ filter: { type: "note", limit: 1000 }, grants: ALL_GRANTS }).items.length === notes,
  );
} catch (e) {
  check("exception", false, String(e).split("\n")[0]);
} finally {
  db._db.close();
  rmSync(dbPath, { force: true });
  rmSync(dbPath + "-wal", { force: true });
  rmSync(dbPath + "-shm", { force: true });
}

const failed = results.filter((r) => !r).length;
console.log(`\n${results.length - failed}/${results.length} checks passed`);
process.exit(failed ? 1 : 0);
