// Publishing an app keeps the shapes of the data types it declares (docs/data-contracts.md): after the install,
// every write of those types is checked, and another app cannot take them. Run:
//   node orchestrator/tests/publish-contract-test.mjs
import "./test-env.mjs"; // FIRST: throwaway folders + the write guard
import { mkdtempSync, mkdirSync, writeFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const { openDb } = await import("../storage/db.mjs");
const { makeEntities } = await import("../storage/entities.mjs");
const { publishBundle } = await import("../build/publish.ts");

let pass = 0,
  fail = 0;
const ok = (c, m, extra = "") => {
  console.log(`${c ? "ok  " : "FAIL"}  ${m}${c || !extra ? "" : "  — " + extra}`);
  c ? pass++ : fail++;
};

const root = mkdtempSync(join(tmpdir(), "pai-publish-contract-"));
const db = openDb(join(root, "o.db"));
const E = makeEntities(db._db);
const bundle = (id, manifest) => {
  const b = join(root, "bundles", id);
  mkdirSync(join(b, "web"), { recursive: true });
  mkdirSync(join(b, "src"), { recursive: true });
  writeFileSync(join(b, "manifest.toml"), manifest);
  writeFileSync(join(b, "src", "app.js"), "export const init = () => {};");
  writeFileSync(join(b, "web", "app.js"), "export const init = () => {};");
  writeFileSync(join(b, "web", "flows.json"), '{"flows":[]}');
  return b;
};
const spec = (id) => ({
  id,
  version: "0.1.0",
  nameVi: id,
  runtime: "js",
  capabilities: { data: { read: ["pc_hours"], write: ["pc_hours"] } },
});
const MANIFEST = `id = "hours-app"
version = "0.1.0"
[capabilities.data]
read = ["pc_hours"]
write = ["pc_hours"]

[data.types.pc_hours]
description = "Hours on one day"
fields.date = "date"
fields.minutes = "integer"
example = { date = "2027-01-04", minutes = 90 }
`;

try {
  const b = bundle("hours-app", MANIFEST);
  publishBundle(db, spec("hours-app"), b, { agent: "test-signature" });
  const d = E.declaration("pc_hours");
  ok(
    d && d.owner === "hours-app" && d.fields.minutes?.kind === "integer",
    "publishing keeps the declaration with its owner",
    JSON.stringify(d),
  );
  const grants = { read: ["pc_hours"], write: ["pc_hours"] };
  const bad = E.commit({
    actor: "app:hours-app",
    grants,
    ops: [{ kind: "create", type: "pc_hours", data: { date: "4 Jan", minutes: 90 } }],
  });
  ok(!bad.ok && /date/.test(bad.error), "after the install, a write of the wrong shape is refused", bad.error);
  const good = E.commit({
    actor: "app:hours-app",
    grants,
    ops: [{ kind: "create", type: "pc_hours", data: { date: "2027-01-04", minutes: 90 } }],
  });
  ok(good.ok, "a write that fits is stored", good.error);
  // Another app publishing the same type does not take it over.
  publishBundle(db, spec("other-app"), bundle("other-app", MANIFEST.replace('id = "hours-app"', 'id = "other-app"')), {
    agent: "test-signature",
  });
  ok(E.declaration("pc_hours")?.owner === "hours-app", "another app's publish does not take the type");
  // The gate reads the store through the spec, without the store riding on the spec's data.
  const { attachDataStore } = await import("../build/pipeline.mjs");
  const sp = attachDataStore({ db }, { id: "hours-app" });
  ok(
    sp.dataStore.declared().some((d) => d.name === "pc_hours" && d.owner === "hours-app") &&
      sp.dataStore.counts().pc_hours === 1 &&
      sp.dataStore.records("pc_hours")[0]?.minutes === 90,
    "the gate can read declared types, counts and records",
  );
  ok(
    !JSON.stringify(sp).includes("dataStore") && !("dataStore" in { ...sp }),
    "…and none of it is in the spec's data (stored, sent to the shell)",
  );
} catch (e) {
  ok(false, "exception", String((e && e.stack) || e).slice(0, 300));
} finally {
  db._db.close();
  rmSync(root, { recursive: true, force: true });
}
console.log(`\n${pass}/${pass + fail} checks passed`);
process.exit(fail ? 1 : 0);
