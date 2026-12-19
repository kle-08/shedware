// Deterministic tests for the file-edit capability (Mode A). No model/R2 — a mock editor
// (uppercase) + an in-memory R2 + a temp entity DB exercise versioning + revert logic.
import "./test-env.mjs"; // FIRST: throwaway folders + the write guard
import { openDb } from "../storage/db.mjs";
import { makeEntities, ALL_GRANTS } from "../storage/entities.mjs";
import { applyFileEdit, revertFile, nextVersionKey, processWithScript } from "../storage/file-edit.mjs";
import { sandboxReady } from "../build/sandbox.mjs";
import { rmSync, writeFileSync, existsSync, mkdirSync } from "node:fs";
import { join } from "node:path";
import { tmpdir, homedir } from "node:os";
import { REPO } from "../config/paths.ts";

const results = [];
const check = (name, cond, extra = "") => {
  results.push(!!cond);
  console.log(`${cond ? "ok  " : "FAIL"}  ${name}${extra ? "  — " + extra : ""}`);
};

const dbPath = join(tmpdir(), `pai-fileedit-${process.pid}.db`);
const db = openDb(dbPath);
const E = makeEntities(db._db);

// In-memory R2.
const store = new Map();
const getBytes = async (_cfg, key) => (store.has(key) ? { ok: true, bytes: store.get(key) } : { ok: false, status: 404 });
const put = async (_cfg, key, body) => {
  store.set(key, Buffer.from(body));
  return { ok: true };
};
// Mock editor: uppercase the content (deterministic stand-in for claude).
const upper = async ({ bytes }) => ({ ok: true, bytes: Buffer.from(bytes.toString("utf8").toUpperCase()), changed: true });

try {
  E.seedCoreTypes();
  check("nextVersionKey", nextVersionKey("abc", 3) === "uploads/abc/v3");

  // Seed an uploaded file entity + its original blob.
  const origKey = "uploads/testfile";
  store.set(origKey, Buffer.from("hello,world"));
  const c = E.commit({
    actor: "owner",
    grants: ALL_GRANTS,
    ops: [{ kind: "create", type: "file", data: { name: "t.csv", mime: "text/csv", size: 11, r2key: origKey, version: 1 } }],
  });
  const fileId = c.ok ? c.results[0].id : null;
  check("seed file entity", !!fileId, c.error || "");

  // A1 — edit: new version written, original kept, entity patched.
  const r1 = await applyFileEdit({ entities: E, grants: ALL_GRANTS, cfg: null, getBytes, put, edit: upper, fileId, instruction: "upper" });
  check("A1 edit ok", r1.ok && r1.version === 2, r1.error || "");
  const afterEdit = E.get({ id: fileId, grants: ALL_GRANTS }).entity;
  check("A1 entity points at v2", afterEdit?.data.r2key === `uploads/${fileId}/v2`, afterEdit?.data.r2key);
  check("A1 prev_r2key kept", afterEdit?.data.prev_r2key === origKey);
  check("A1 new blob has edited content", store.get(`uploads/${fileId}/v2`)?.toString() === "HELLO,WORLD");
  check("A1 original blob untouched", store.get(origKey)?.toString() === "hello,world");

  // A2 — revert: entity points back at the original.
  const rv = await revertFile({ entities: E, grants: ALL_GRANTS, fileId });
  check("A2 revert ok", rv.ok, rv.error || "");
  const afterRevert = E.get({ id: fileId, grants: ALL_GRANTS }).entity;
  check("A2 entity back to original", afterRevert?.data.r2key === origKey);
  check("A2 prev cleared + version reset", afterRevert?.data.prev_r2key == null && afterRevert?.data.version === 1);

  // Edge: missing file / missing prev.
  const miss = await applyFileEdit({
    entities: E,
    grants: ALL_GRANTS,
    cfg: null,
    getBytes,
    put,
    edit: upper,
    fileId: "nope",
    instruction: "x",
  });
  check("missing file rejected", !miss.ok && /file not found/.test(miss.error));
  const noPrev = revertFile({ entities: E, grants: ALL_GRANTS, fileId });
  check("revert with no prev rejected", !noPrev.ok && /undo/.test(noPrev.error));

  // ── Mode B — author (mocked: writes a real run.sh) → exec (REAL bwrap sandbox).
  // Tests the actual confined execution + output→entity upload, no model call.
  const ulid = () => E.ulid();
  // Reject paths (no sandbox dependency).
  const noFiles = await processWithScript({
    entities: E,
    grants: ALL_GRANTS,
    cfg: null,
    getBytes,
    put,
    ulid,
    fileIds: [],
    instruction: "x",
  });
  check("B reject empty fileIds", !noFiles.ok);
  const badFile = await processWithScript({
    entities: E,
    grants: ALL_GRANTS,
    cfg: null,
    getBytes,
    put,
    ulid,
    fileIds: ["nope"],
    instruction: "x",
  });
  check("B reject missing file", !badFile.ok && /file not found/.test(badFile.error));

  if (!sandboxReady()) {
    check("B needs sandbox (skipped — bwrap missing)", true);
  } else {
    // Seed a CSV input entity + blob.
    const csvKey = "uploads/csvin";
    store.set(csvKey, Buffer.from("name,month\nA,jan\nB,feb\n"));
    const cc = E.commit({
      actor: "owner",
      grants: ALL_GRANTS,
      ops: [{ kind: "create", type: "file", data: { name: "data.csv", mime: "text/csv", size: 20, r2key: csvKey } }],
    });
    const csvId = cc.results[0].id;

    // B1 — split: run.sh writes two files into out/.
    const splitScript = "#!/bin/sh\nhead -1 data.csv > out/header.csv\ntail -n +2 data.csv > out/rows.csv\necho split-done\n";
    const authorSplit = async ({ dir }) => {
      writeFileSync(join(dir, "run.sh"), splitScript);
      return { ok: true };
    };
    const b1 = await processWithScript({
      entities: E,
      grants: ALL_GRANTS,
      cfg: null,
      getBytes,
      put,
      ulid,
      author: authorSplit,
      fileIds: [csvId],
      instruction: "tách header/rows",
    });
    check("B1 process ok", b1.ok, b1.error || "");
    check("B1 created 2 output files", b1.created?.length === 2, JSON.stringify(b1.created?.map((f) => f.name)));
    const byName = Object.fromEntries((b1.created || []).map((f) => [f.name, f]));
    check(
      "B1 header.csv content",
      byName["header.csv"] && store.get(`uploads/${byName["header.csv"].id}`)?.toString().trim() === "name,month",
    );
    check("B1 rows.csv content", byName["rows.csv"] && store.get(`uploads/${byName["rows.csv"].id}`)?.toString().includes("A,jan"));
    const outEnt = byName["header.csv"] && E.get({ id: byName["header.csv"].id, grants: ALL_GRANTS }).entity;
    check(
      "B1 output is a file entity derived_from input",
      outEnt?.type === "file" && Array.isArray(outEnt?.data.derived_from) && outEnt.data.derived_from.includes(csvId),
    );
    check("B1 original input untouched", store.get(csvKey)?.toString().includes("A,jan"));

    // B2 — confinement proof at EXEC time: run.sh tries to escape fs / read vault / use net.
    // The vault folder of THIS run (test-env.mjs points PAI_KEY_DIR at a temp folder): never the real vault.
    // The escape marker must be a place the cage shows read-only: the OS source tree (the home folder is an
    // empty throwaway tmpfs inside the cage now, so a write there "succeeds" and vanishes). The TEST never writes
    // it; only the caged script tries to, and the check is that it could not — and that nothing reached the disk.
    const vault = process.env.PAI_KEY_DIR;
    mkdirSync(vault, { recursive: true });
    const secret = join(vault, "_fe_b2_secret");
    const escape = join(REPO, `_fe_b2_escape-${process.pid}`);
    writeFileSync(secret, "TOPSECRET");
    try {
      const probe =
        "#!/bin/sh\n{\n" +
        `(echo x > "${escape}" 2>/dev/null && echo ESCAPED) || echo WRITE_BLOCKED\n` +
        `(cat "${secret}" 2>/dev/null && echo READSECRET) || echo SECRET_HIDDEN\n` +
        "(getent hosts api.anthropic.com >/dev/null 2>&1 && echo NET_UP) || echo NET_DOWN\n" +
        "} > out/report.txt\n";
      const authorProbe = async ({ dir }) => {
        writeFileSync(join(dir, "run.sh"), probe);
        return { ok: true };
      };
      const b2 = await processWithScript({
        entities: E,
        grants: ALL_GRANTS,
        cfg: null,
        getBytes,
        put,
        ulid,
        author: authorProbe,
        fileIds: [csvId],
        instruction: "probe",
      });
      const report = (b2.ok && store.get(`uploads/${b2.created[0].id}`)?.toString()) || "";
      check("B2 exec: write outside blocked", /WRITE_BLOCKED/.test(report) && !/ESCAPED/.test(report) && !existsSync(escape), report);
      check("B2 exec: vault hidden", /SECRET_HIDDEN/.test(report) && !/TOPSECRET/.test(report), report);
      check("B2 exec: network cut", /NET_DOWN/.test(report), report);
      check("B2 host never got escape file", !existsSync(escape));
    } finally {
      rmSync(secret, { force: true });
      if (existsSync(escape)) rmSync(escape, { force: true }); // only there if the cage failed
    }
  }
} finally {
  rmSync(dbPath, { force: true });
  rmSync(dbPath + "-wal", { force: true });
  rmSync(dbPath + "-shm", { force: true });
}

const passed = results.filter(Boolean).length;
console.log(`\n${passed}/${results.length} checks passed`);
process.exit(passed === results.length ? 0 : 1);
