// The headless runtime (scheduled runs, the playtest, the agent's own try-out) refuses a data commit that does
// not fit the app's declared type, as the real store does. It used to accept any shape: an app that wrote
// against its own declaration passed every check, then lost its data on the owner's screen (the shell applies
// a commit on screen at once and the store refuses it afterwards). Run: node orchestrator/tests/app-imports-data-test.mjs
import "./test-env.mjs"; // FIRST: throwaway folders + the write guard
import { mkdtempSync, mkdirSync, writeFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { buildImports, declsNear } from "../runtime/app-imports.mjs";

let pass = 0,
  fail = 0;
const ok = (c, m, extra = "") => {
  console.log(`${c ? "ok  " : "FAIL"}  ${m}${c || !extra ? "" : "  — " + extra}`);
  c ? pass++ : fail++;
};

const root = mkdtempSync(join(tmpdir(), "pai-imports-data-"));
try {
  mkdirSync(join(root, "bundle", "web"), { recursive: true });
  writeFileSync(
    join(root, "bundle", "manifest.toml"),
    'id = "hours"\n[capabilities.data]\nwrite = ["hd_entry"]\n[data.types.hd_entry]\nfields.date = "date"\nfields.minutes = "integer"\nfields.note = "text?"\n',
  );
  const decls = declsNear(join(root, "bundle", "web"));
  ok(decls.hd_entry?.fields.minutes?.kind === "integer", "the declarations are read from the manifest next to the bundle");
  ok(Object.keys(declsNear(join(root, "nowhere", "web"))).length === 0, "no manifest: nothing declared, nothing checked");

  const posted = [];
  let n = 0;
  const imports = buildImports({
    post: (m) => posted.push(m),
    caps: { data: { read: ["hd_entry"], write: ["hd_entry"] } },
    pending: new Set(),
    rid: (p) => p + ++n,
    entId: () => "ent_" + String(++n).padStart(26, "0"),
    nowIso: () => "2027-01-04T00:00:00.000Z",
    decls,
  });
  const data = imports["pai:os/data"];
  const good = data.commit(JSON.stringify([{ kind: "create", type: "hd_entry", data: { date: "2027-01-04", minutes: 90 } }]));
  ok(
    typeof good === "string" && JSON.parse(good).results[0].ok && posted.some((m) => m.type === "data-commit"),
    "a record that fits is committed",
  );
  const before = posted.length;
  const bad = data.commit(JSON.stringify([{ kind: "create", type: "hd_entry", data: { date: "4 Jan", minutes: 90 } }]));
  ok(
    bad && bad.tag === "err" && /date/.test(bad.val) && posted.length === before,
    "a record that does not fit is refused and nothing is sent",
    JSON.stringify(bad),
  );
  const id = JSON.parse(good).results[0].id;
  const badPatch = data.commit(JSON.stringify([{ kind: "patch", id, patch: { minutes: "many" } }]));
  ok(badPatch && badPatch.tag === "err" && /minutes/.test(badPatch.val), "a patch that breaks the record is refused");
  const okPatch = data.commit(JSON.stringify([{ kind: "patch", id, patch: { note: "logo" } }]));
  ok(typeof okPatch === "string", "a patch that keeps it valid goes through");
  const other = data.commit(JSON.stringify([{ kind: "create", type: "undeclared_t", data: { anything: 1 } }]));
  ok(typeof other === "string", "a type with no declaration is not checked (as before)");
} finally {
  rmSync(root, { recursive: true, force: true });
}
console.log(`\n${pass}/${pass + fail} checks passed`);
process.exit(fail ? 1 : 0);
