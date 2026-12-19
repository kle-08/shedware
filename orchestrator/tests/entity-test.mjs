// Deterministic tests for the entity layer (E1): capability-by-type, provenance,
// oplog, and the four properties — one code path across domains. No model calls.
import "./test-env.mjs"; // FIRST: throwaway folders + the write guard
import { openDb } from "../storage/db.mjs";
import { makeEntities, ALL_GRANTS } from "../storage/entities.mjs";
import { parseDataTypes } from "../data/contracts.ts";
import { rmSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";

const results = [];
const check = (name, cond, extra = "") => {
  results.push(!!cond);
  console.log(`${cond ? "ok  " : "FAIL"}  ${name}${extra ? "  — " + extra : ""}`);
};

const dbPath = join(tmpdir(), `pai-entity-${process.pid}.db`);
const db = openDb(dbPath);
const E = makeEntities(db._db);

try {
  E.seedCoreTypes();
  E.registerType({ name: "invoice", json_schema: { type: "object", required: ["vendor", "total"] }, sensitivity: "sensitive" });
  E.registerType({ name: "track", json_schema: { type: "object", required: ["title"] } });
  check("core types seeded", !!E.getType("note") && !!E.getType("utterance") && !!E.getType("file"));

  // Grants for two different apps + master.
  const shopApp = { read: ["note"], write: ["note"] };
  const financeApp = { read: ["invoice"], write: ["invoice"] };

  // create by an app → provenance stamped app:<id>, app cannot forge created_by.
  const c = E.commit({ actor: "app:di-cho", grants: shopApp, ops: [{ kind: "create", type: "note", data: { text: "mua sữa" } }] });
  check("app create note ok", c.ok && c.results[0].id, c.error || "");
  const noteId = c.ok ? c.results[0].id : null;
  const got = E.get({ id: noteId, grants: ALL_GRANTS });
  check("provenance stamped by host (app:di-cho)", got.entity?.provenance.created_by === "app:di-cho");

  // Property 3: capability by type — shop app (note only) cannot write invoice.
  const denied = E.commit({
    actor: "app:di-cho",
    grants: shopApp,
    ops: [{ kind: "create", type: "invoice", data: { vendor: "A", total: 10 } }],
  });
  check("write denied for ungranted type", !denied.ok && /no write grant/.test(denied.error), denied.error);

  // Multi-domain: finance + media through the SAME commit code path.
  const inv = E.commit({
    actor: "app:ke-toan",
    grants: financeApp,
    ops: [{ kind: "create", type: "invoice", data: { vendor: "Cty A", total: 1250000 } }],
  });
  const trk = E.commit({ actor: "adapter:music", grants: ALL_GRANTS, ops: [{ kind: "create", type: "track", data: { title: "Bài X" } }] });
  check("finance + media created via one code path", inv.ok && trk.ok, (inv.error || "") + (trk.error || ""));
  const invId = inv.results[0].id;

  // required-field check uses the registered type schema.
  const badInv = E.commit({ actor: "app:ke-toan", grants: financeApp, ops: [{ kind: "create", type: "invoice", data: { vendor: "A" } }] });
  check("missing required field rejected", !badInv.ok && /required field/.test(badInv.error), badInv.error);

  // Property 2: a SECOND app (reads invoice) sees the finance app's entity — sharing.
  const reader = { read: ["invoice"] };
  const q = E.query({ filter: { type: "invoice" }, grants: reader });
  check("second app reads shared entity by type", q.ok && q.items.some((e) => e.id === invId), q.error || "");
  const qDenied = E.query({ filter: { type: "invoice" }, grants: { read: ["note"] } });
  check("query denied without read grant", !qDenied.ok && /no read grant/.test(qDenied.error));

  // patch + oplog inverse (ground truth of what happened).
  E.commit({ actor: "app:ke-toan", grants: financeApp, ops: [{ kind: "patch", id: invId, patch: { total: 1300000 } }] });
  const after = E.get({ id: invId, grants: ALL_GRANTS });
  check("patch updates data", after.entity.data.total === 1300000);
  const hist = E.history(invId);
  const patchOp = hist.find((o) => o.kind === "patch");
  check("oplog records create + patch (actor + ground truth)", hist[0].kind === "create" && !!patchOp && hist[0].actor === "app:ke-toan");

  // Property 1: "deleting an app" doesn't touch entities — the entity persists with
  // created_by still app:di-cho even though the app is gone (host would only drop
  // bundle+scratch). Simulate by just re-reading; no delete API on entities.
  const persists = E.get({ id: noteId, grants: ALL_GRANTS });
  check(
    "entity outlives its app (created_by kept)",
    persists.entity?.provenance.created_by === "app:di-cho" && persists.entity.status === "active",
  );

  // where-filter + archive excluded from active query.
  E.commit({ actor: "app:ke-toan", grants: financeApp, ops: [{ kind: "archive", id: invId }] });
  const q2 = E.query({ filter: { type: "invoice" }, grants: reader });
  check("archived entity excluded from active query", q2.ok && !q2.items.some((e) => e.id === invId));

  // id format matches the contract pattern.
  check("entity id matches contract pattern", /^ent_[0-9A-Za-z]{26}$/.test(noteId), noteId);

  // E3: the master's working context is `utterance` entities (D6, no hidden store).
  E.commit({
    actor: "owner",
    grants: ALL_GRANTS,
    ops: [{ kind: "create", type: "utterance", data: { role: "user", text: "làm app ghi chú" } }],
  });
  E.commit({
    actor: "master",
    grants: ALL_GRANTS,
    ops: [{ kind: "create", type: "utterance", data: { role: "os", text: "Đang tạo app ghi chú", app_id: "ghi-chu" } }],
  });
  const ut = E.recentUtterances(10);
  check("utterance recency oldest-first", ut.length === 2 && ut[0].data.role === "user" && ut[1].data.role === "os", `${ut.length}`);
  check("utterance carries provenance + app (visible memory)", ut[0].provenance.created_by === "owner" && ut[1].data.app_id === "ghi-chu");

  // Deletion distinction: apps may only ARCHIVE (soft, reversible); only the owner
  // may PURGE (hard, real erase). "Delete app" vs "delete my data".
  const dnote = E.commit({
    actor: "app:di-cho",
    grants: { read: ["note"], write: ["note"] },
    ops: [{ kind: "create", type: "note", data: { text: "xoá thử" } }],
  });
  const delId = dnote.results[0].id;
  const appPurge = E.commit({ actor: "app:di-cho", grants: { write: ["note"] }, ops: [{ kind: "purge", id: delId }] });
  check("app CANNOT purge (only owner)", !appPurge.ok && /purge requires owner/.test(appPurge.error), appPurge.error);
  E.commit({ actor: "app:di-cho", grants: { write: ["note"] }, ops: [{ kind: "archive", id: delId }] });
  check("app archive = soft (entity kept, status archived)", E.get({ id: delId, grants: ALL_GRANTS }).entity?.status === "archived");
  const ownerPurge = E.commit({ actor: "owner", grants: ALL_GRANTS, ops: [{ kind: "purge", id: delId }] });
  check("owner purge = hard (entity really gone)", ownerPurge.ok && E.get({ id: delId, grants: ALL_GRANTS }).entity === null);
  check("purge erases the oplog too (real delete, no trace)", E.history(delId).length === 0);

  // Size cap: a blob (e.g. base64 image) crammed into entity data is rejected → forces `files`.
  const huge = "x".repeat(300000); // ~300KB > 256KiB cap
  const bigCreate = E.commit({ actor: "app:di-cho", grants: ALL_GRANTS, ops: [{ kind: "create", type: "note", data: { text: huge } }] });
  check("oversized create rejected (cap)", !bigCreate.ok && /too large/.test(bigCreate.error), bigCreate.error);
  const okNote = E.commit({ actor: "app:di-cho", grants: ALL_GRANTS, ops: [{ kind: "create", type: "note", data: { text: "nhỏ gọn" } }] });
  check("normal-size create still ok", okNote.ok, okNote.error || "");
  const bigPatch = E.commit({
    actor: "app:di-cho",
    grants: ALL_GRANTS,
    ops: [{ kind: "patch", id: okNote.results[0].id, patch: { blob: huge } }],
  });
  check("oversized patch rejected (cap)", !bigPatch.ok && /too large/.test(bigPatch.error), bigPatch.error);

  // AUDIT.md B19 — a commit is all or nothing.
  const count = () => E.query({ filter: { type: "track", limit: 1000 }, grants: ALL_GRANTS }).items.length;
  const before = count();
  const half = E.commit({
    actor: "master",
    grants: ALL_GRANTS,
    ops: [
      { kind: "create", type: "track", data: { title: "first" } },
      { kind: "create", type: "track", data: { title: "second" } },
      { kind: "patch", id: "ent_does_not_exist", patch: { x: 1 } },
    ],
  });
  check("a batch with a refused op fails…", !half.ok && /no such entity/.test(half.error), half.error);
  check("…and leaves nothing of the batch behind", count() === before, `${count()} vs ${before}`);
  const { commit: detached } = E;
  check(
    "commit works when called detached from the store",
    detached({ actor: "master", grants: ALL_GRANTS, ops: [{ kind: "create", type: "track", data: { title: "third" } }] }).ok,
  );

  // AUDIT.md B19 — a filtered query reads on until the page is full.
  E.registerType({ name: "pin", json_schema: { type: "object" } });
  const ops = [];
  for (let i = 0; i < 1300; i++)
    ops.push({ kind: "create", type: "pin", data: { n: i, color: i >= 1200 && i % 2 === 0 ? "red" : "grey" } });
  check("1300 pins created in one commit", E.commit({ actor: "master", grants: ALL_GRANTS, ops }).ok);
  const p1 = E.query({ filter: { type: "pin", where: { color: "red" }, limit: 20 }, grants: ALL_GRANTS });
  check(
    "a filter whose matches lie beyond the first rows still fills the page",
    p1.items.length === 20 && p1.items.every((e) => e.data.color === "red") && !!p1.cursor,
    `${p1.items.length} items, cursor ${p1.cursor}`,
  );
  let seen = p1.items.length,
    cur = p1.cursor,
    guard = 0;
  while (cur && guard++ < 10) {
    const p = E.query({ filter: { type: "pin", where: { color: "red" }, limit: 20, cursor: cur }, grants: ALL_GRANTS });
    seen += p.items.length;
    cur = p.cursor;
  }
  check("paging a filtered query reaches every match exactly once", seen === 50 && cur === null, `${seen} seen`);
  const plain = E.query({ filter: { type: "pin", limit: 100 }, grants: ALL_GRANTS });
  check("an unfiltered query pages as before", plain.items.length === 100 && !!plain.cursor);
  const none = E.query({ filter: { type: "pin", where: { color: "blue" }, limit: 20 }, grants: ALL_GRANTS });
  check("a filter with no match ends with no cursor", none.items.length === 0 && none.cursor === null);
  // ── declared types (docs/data-contracts.md): every write is checked against the owner app's declaration ──
  {
    const { types } = parseDataTypes(`
[data.types.te_entry]
fields.project = "ref:te_project"
fields.minutes = "integer"
fields.note = "text?"
`);
    const app = { read: ["te_entry"], write: ["te_entry"] };
    check(
      "an app declares the types it owns",
      E.declareTypes("client-work", types).ok && E.declaration("te_entry")?.owner === "client-work",
    );
    check(
      "another app cannot take a declared type",
      !E.declareTypes("other-app", types).ok && E.declaration("te_entry")?.owner === "client-work",
    );
    check("the owner may declare it again (a modify)", E.declareTypes("client-work", types).ok);
    const good = E.commit({
      actor: "app:client-work",
      grants: app,
      ops: [{ kind: "create", type: "te_entry", data: { project: "ent_x", minutes: 90 } }],
    });
    check("a record that fits is stored", good.ok, good.error);
    const wrongKind = E.commit({
      actor: "app:client-work",
      grants: app,
      ops: [{ kind: "create", type: "te_entry", data: { project: "ent_x", minutes: "90" } }],
    });
    check("a field of the wrong kind is refused, naming it", !wrongKind.ok && /minutes/.test(wrongKind.error), wrongKind.error);
    const missing = E.commit({ actor: "app:client-work", grants: app, ops: [{ kind: "create", type: "te_entry", data: { minutes: 5 } }] });
    check("a missing required field is refused", !missing.ok && /project/.test(missing.error), missing.error);
    const id = good.results?.[0]?.id;
    const badPatch = E.commit({ actor: "app:client-work", grants: app, ops: [{ kind: "patch", id, patch: { minutes: 1.5 } }] });
    check("a patch that breaks the record is refused", !badPatch.ok && /minutes/.test(badPatch.error), badPatch.error);
    const okPatch = E.commit({ actor: "app:client-work", grants: app, ops: [{ kind: "patch", id, patch: { note: "logo" } }] });
    check("a patch that keeps it valid is stored", okPatch.ok, okPatch.error);
    check("an undeclared type keeps the old, required-keys-only check", E.declaration("invoice") === null);
  }
} catch (e) {
  check("exception", false, String(e).split("\n")[0]);
} finally {
  db._db.close();
  rmSync(dbPath, { force: true });
}

const failed = results.filter((r) => !r).length;
console.log(`\n${results.length - failed}/${results.length} checks passed`);
process.exit(failed ? 1 : 0);
