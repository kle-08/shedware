// What a turn shows the master of the owner's notes and files is the NEWEST of each. It used to be the oldest:
// past the limit a new fact never reached the master.   Run: node orchestrator/tests/turn-state-test.mjs
import "./test-env.mjs"; // FIRST: throwaway folders + the write guard
import { openDb } from "../storage/db.mjs";
import { makeEntities, ALL_GRANTS } from "../storage/entities.mjs";
import { factsForMaster, filesForMaster, FACTS_SHOWN, FILES_SHOWN } from "../master/turn-state.ts";
import { STYLE_TOPIC } from "../master/owner-style.mjs";
import { rmSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";

let pass = 0,
  fail = 0;
const ok = (c, m) => {
  console.log((c ? "ok    " : "FAIL  ") + m);
  c ? pass++ : fail++;
};
const dbPath = join(tmpdir(), `pai-turn-state-${process.pid}.db`);
const E = makeEntities(openDb(dbPath)._db);
const add = (type, data) => E.commit({ actor: "owner", grants: ALL_GRANTS, ops: [{ kind: "create", type, data }] }).results[0].id;

try {
  E.seedCoreTypes();
  const N = FACTS_SHOWN + 20;
  const ids = [];
  for (let i = 1; i <= N; i++) ids.push(add("note", { text: `fact ${i}`, topic: "t", source: "remember" }));
  add("note", { text: "style rule", topic: STYLE_TOPIC, source: "remember" });

  let facts = factsForMaster(E);
  ok(facts.length === FACTS_SHOWN, `${FACTS_SHOWN} facts are shown out of ${N}`);
  ok(facts[0] === `fact ${N}` && facts.includes(`fact ${N - FACTS_SHOWN + 1}`), "the newest facts are the ones shown, newest first");
  ok(
    !facts.includes("fact 1") && !facts.includes(`fact ${N - FACTS_SHOWN}`),
    "the oldest are the ones left out (it used to be the other way round)",
  );
  ok(!facts.includes("style rule"), "a style rule is not among the facts (it has its own block)");

  // A fact the owner or the distiller just changed counts as new again.
  E.commit({ actor: "owner", grants: ALL_GRANTS, ops: [{ kind: "patch", id: ids[0], patch: { text: "fact 1, corrected" } }] });
  facts = factsForMaster(E);
  ok(facts[0] === "fact 1, corrected", "a fact that was just changed is shown first");

  // An archived (forgotten) fact is not shown.
  E.commit({ actor: "owner", grants: ALL_GRANTS, ops: [{ kind: "archive", id: ids[N - 1] }] });
  ok(!factsForMaster(E).includes(`fact ${N}`), "a forgotten fact is not shown");

  const M = FILES_SHOWN + 40;
  for (let i = 1; i <= M; i++) add("file", { name: `f${i}.pdf`, mime: "application/pdf", size: 10, summary: `summary ${i}` });
  const files = filesForMaster(E);
  ok(files.length === FILES_SHOWN, `${FILES_SHOWN} files are listed out of ${M}`);
  ok(
    files[0].name === `f${M}.pdf` && files[FILES_SHOWN - 1].name === `f${M - FILES_SHOWN + 1}.pdf`,
    "they are the newest uploads, newest first (past 50 files the newest used to be missing)",
  );
  ok(files[0].summary === `summary ${M}` && typeof files[0].id === "string", "each carries its id and summary");
} finally {
  rmSync(dbPath, { force: true });
}
console.log(`\n${pass}/${pass + fail} checks passed`);
process.exit(fail ? 1 : 0);
