// The chat data editor end to end, with the model call replaced (no model): several related types in one
// edit, records pointing at records made in the same edit, declared shapes enforced, and what was not stored
// reported (docs/data-contracts.md, AUDIT.md B53). Run: node orchestrator/tests/data-edit-test.mjs
import "./test-env.mjs"; // FIRST: throwaway folders + the write guard
import { rmSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { openDb } from "../storage/db.mjs";
import { makeEntities, ALL_GRANTS } from "../storage/entities.mjs";
import { parseDataTypes } from "../data/contracts.ts";
import { createAppData } from "../data/app-data.ts";

let pass = 0,
  fail = 0;
const ok = (c, m, extra = "") => {
  console.log(`${c ? "ok  " : "FAIL"}  ${m}${c || !extra ? "" : "  — " + extra}`);
  c ? pass++ : fail++;
};

const dbPath = join(tmpdir(), `pai-data-edit-${process.pid}.db`);
const db = openDb(dbPath);
const E = makeEntities(db._db);
E.seedCoreTypes();
E.declareTypes(
  "client-work",
  parseDataTypes(`
[data.types.de_client]
fields.name = "text"
fields.currency = "enum:EUR|USD"
[data.types.de_project]
fields.client = "ref:de_client"
fields.name = "text"
fields.rate_cents = "integer"
`).types,
);
let seen = null;
let reply = [];
const data = createAppData({
  db,
  entities: E,
  broadcast: () => {},
  allowCommit: () => true,
  broadcastDataChange: () => {},
  logActivity: () => {},
  tx: (k) => k,
  editData: async (args) => {
    seen = args;
    return { ok: true, ops: reply };
  },
});
const all = (type) => E.query({ filter: { type, limit: 100 }, grants: ALL_GRANTS }).items || [];

try {
  reply = [
    { kind: "create", type: "de_client", label: "c1", data: { name: "Acme GmbH", currency: "EUR" } },
    { kind: "create", type: "de_client", label: "c2", data: { name: "Lumen Studio", currency: "USD" } },
    { kind: "create", type: "de_project", data: { client: "@c1", name: "Brand refresh", rate_cents: 8000 } },
    { kind: "create", type: "de_project", data: { client: "@c2", name: "Website", rate_cents: "95" } },
  ];
  const r = await data.handleDataEdit({
    type: "de_client",
    types: ["de_client", "de_project"],
    instruction: "two clients and their projects",
  });
  ok(
    seen && JSON.stringify(seen.targets) === '["de_client","de_project"]',
    "the editor is asked for both types",
    JSON.stringify(seen?.targets),
  );
  ok(
    seen && seen.contract.includes("client: ref:de_client") && seen.contract.includes("rate_cents: integer"),
    "the editor sees the declared shapes",
  );
  ok(r.ok && r.count === 3, "the records that fit are stored", JSON.stringify(r));
  const clients = all("de_client"),
    projects = all("de_project");
  const acme = clients.find((c) => c.data.name === "Acme GmbH");
  ok(
    clients.length === 2 && projects.length === 1 && projects[0].data.client === acme?.id,
    "the project points at the client made in the same edit",
  );
  ok(
    (r.rejected || []).length === 1 && /rate_cents/.test(r.rejected[0]),
    "the one that does not fit is reported with the field",
    JSON.stringify(r.rejected),
  );

  // Next edit: change a rate and delete a project; the editor sees the existing records with their ids.
  const proj = projects[0];
  reply = [
    { kind: "patch", id: proj.id, data: { rate_cents: 8500 } },
    { kind: "patch", id: proj.id, data: { rate_cents: "lots" } },
  ];
  const r2 = await data.handleDataEdit({ type: "de_project", instruction: "raise the rate to 85" });
  ok(
    seen.existing.some((e) => e.id === proj.id) && seen.existing.some((e) => e._type === "de_client"),
    "the editor sees existing records, and the clients they point at",
  );
  ok(
    r2.ok && all("de_project")[0].data.rate_cents === 8500 && r2.rejected.length === 1,
    "a fitting change is stored, a breaking one reported",
  );
  reply = [{ kind: "archive", id: proj.id }];
  const r3 = await data.handleDataEdit({ type: "de_project", instruction: "delete it" });
  ok(r3.ok && all("de_project").length === 0, "a single record can be deleted (archived)");
  reply = [{ kind: "create", type: "de_client", data: { name: "Nope" } }];
  const r4 = await data.handleDataEdit({ type: "de_client", instruction: "x" });
  ok(!r4.ok && /currency/.test(r4.error), "when nothing fits, the edit fails and says why", r4.error);
} catch (e) {
  ok(false, "exception", String((e && e.stack) || e).slice(0, 300));
} finally {
  db._db.close();
  rmSync(dbPath, { force: true });
}
console.log(`\n${pass}/${pass + fail} checks passed`);
process.exit(fail ? 1 : 0);
