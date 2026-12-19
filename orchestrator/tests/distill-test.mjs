// Deterministic tests for distill memory. No model: a mock `run` returns canned ops; an in-memory
// entity DB exercises apply + merge + guards. Run: node orchestrator/tests/distill-test.mjs
import "./test-env.mjs"; // FIRST: throwaway folders + the write guard
import { openDb } from "../storage/db.mjs";
import { makeEntities, ALL_GRANTS } from "../storage/entities.mjs";
import { distillMemory, applyMemoryOps, currentMemory } from "../master/distill.mjs";
import { rmSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";

const results = [];
const check = (name, cond, extra = "") => {
  results.push(!!cond);
  console.log(`${cond ? "ok  " : "FAIL"}  ${name}${extra ? "  — " + extra : ""}`);
};
const mockRun = (ops) => async () => JSON.stringify({ ops });

const dbPath = join(tmpdir(), `pai-distill-${process.pid}.db`);
const db = openDb(dbPath);
const E = makeEntities(db._db);

try {
  E.seedCoreTypes();

  // A — distill creates durable facts (source:"distill").
  const a = await distillMemory({
    current: [],
    raw: ["An: tôi làm backend", "An: thích theme tối"],
    run: mockRun([
      { op: "add", topic: "nghề", text: "An làm backend" },
      { op: "add", topic: "UI", text: "An thích theme tối" },
    ]),
  });
  check("A distillMemory returns ops", a.ops.length === 2);
  const sa = applyMemoryOps(E, ALL_GRANTS, a.ops);
  check("A apply added 2 facts", sa.added === 2 && sa.skipped === 0, JSON.stringify(sa));
  const mem1 = currentMemory(E, ALL_GRANTS);
  check(
    "A currentMemory has 2 distill facts",
    mem1.length === 2 && mem1.some((f) => /backend/.test(f.text)),
    JSON.stringify(mem1.map((f) => f.text)),
  );

  // B — merge: update a stale fact, remove another (no duplicate).
  const jobFact = { id: null };
  const addJob = applyMemoryOps(E, ALL_GRANTS, [{ op: "add", topic: "việc", text: "An đang tìm việc" }]);
  jobFact.id = currentMemory(E, ALL_GRANTS).find((f) => /tìm việc/.test(f.text))?.id;
  check("B seeded a 'job-hunting' fact", !!jobFact.id && addJob.added === 1);
  const sb = applyMemoryOps(E, ALL_GRANTS, [{ op: "update", id: jobFact.id, topic: "việc", text: "An đã nhận việc mới" }]);
  check("B update replaced in place (no dupe)", sb.updated === 1);
  const memB = currentMemory(E, ALL_GRANTS);
  check(
    "B fact updated, not duplicated",
    memB.filter((f) => f.topic === "việc").length === 1 &&
      memB.some((f) => /đã nhận việc/.test(f.text)) &&
      !memB.some((f) => /đang tìm việc/.test(f.text)),
  );
  const srem = applyMemoryOps(E, ALL_GRANTS, [{ op: "remove", id: jobFact.id }]);
  check("B remove archives the fact", srem.removed === 1 && !currentMemory(E, ALL_GRANTS).some((f) => f.id === jobFact.id));

  // C — no new raw → no ops (the 'nothing new' guard).
  const c = await distillMemory({ current: mem1, raw: [], run: mockRun([{ op: "add", text: "should not happen" }]) });
  check("C empty raw → no ops (run not called)", c.ops.length === 0);

  // D — validation: oversized text + unknown op kind are skipped.
  const sd = applyMemoryOps(E, ALL_GRANTS, [
    { op: "add", text: "x".repeat(5000) }, // > MAX_FACT
    { op: "frobnicate", text: "hi" }, // unknown
    { op: "add", text: "" }, // empty
  ]);
  check("D bad ops all skipped, none added", sd.added === 0 && sd.skipped === 3, JSON.stringify(sd));

  // E — distiller must NOT touch a manually-remembered note (no source:"distill").
  const manual = E.commit({
    actor: "owner",
    grants: ALL_GRANTS,
    ops: [{ kind: "create", type: "note", data: { text: "ghi tay, đừng đụng" } }],
  });
  const manualId = manual.results[0].id;
  const se = applyMemoryOps(E, ALL_GRANTS, [
    { op: "update", id: manualId, text: "HACKED" },
    { op: "remove", id: manualId },
  ]);
  const manualNote = E.get({ id: manualId, grants: ALL_GRANTS }).entity;
  check(
    "E manual note untouched (ops skipped)",
    se.updated === 0 && se.removed === 0 && manualNote?.data.text === "ghi tay, đừng đụng" && manualNote?.status === "active",
    JSON.stringify(se),
  );

  // AUDIT.md B32 — the distiller reads the owner's own notes but cannot change them; the owner can.
  {
    const mine = E.commit({
      actor: "master",
      grants: ALL_GRANTS,
      ops: [{ kind: "create", type: "note", data: { text: "Tôi dị ứng tôm", topic: "chung", source: "remember" } }],
    }).results[0].id;
    const seen = currentMemory(E, ALL_GRANTS).find((f) => f.id === mine);
    check("B32 the owner's note is shown to the distiller, marked as not its own", seen && seen.own === false);
    const tried = applyMemoryOps(E, ALL_GRANTS, [
      { op: "update", id: mine, text: "An không dị ứng gì" },
      { op: "remove", id: mine },
    ]);
    check(
      "B32 the distiller cannot update or remove it",
      tried.updated === 0 &&
        tried.removed === 0 &&
        tried.skipped === 2 &&
        E.get({ id: mine, grants: ALL_GRANTS }).entity.data.text === "Tôi dị ứng tôm" &&
        E.get({ id: mine, grants: ALL_GRANTS }).entity.status === "active",
    );
    const owner = applyMemoryOps(
      E,
      ALL_GRANTS,
      [
        { op: "update", id: mine, text: "Tôi dị ứng tôm và cua" },
        { op: "add", text: "Tôi thích cà phê đen" },
      ],
      { by: "owner" },
    );
    check("B32 the owner can edit it from Settings", owner.updated === 1 && owner.added === 1);
    const added = currentMemory(E, ALL_GRANTS).find((f) => /cà phê/.test(f.text));
    check(
      "B32 what the owner adds is theirs (the distiller will not rewrite it) and has the default topic key",
      added.own === false && added.topic === "chung",
    );
    let prompt = "";
    await distillMemory({ current: currentMemory(E, ALL_GRANTS), raw: ["x"], lang: "en", run: async (p) => ((prompt = p), '{"ops":[]}') });
    check(
      "B32 the prompt follows the OS language and marks the owner's notes",
      /speaks English/.test(prompt) &&
        /sentence in English/.test(prompt) &&
        prompt.includes(`id=${mine} (owner)`) &&
        !/Vietnamese/.test(prompt),
    );
    const d = applyMemoryOps(E, ALL_GRANTS, [{ op: "add", text: "A distilled fact" }]);
    check(
      "B32 a distilled note with no topic gets the same default key as a remembered one",
      d.added === 1 && currentMemory(E, ALL_GRANTS).find((f) => f.text === "A distilled fact").topic === "chung",
    );
  }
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
