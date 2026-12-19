// Adversarial tests for diff_scope: prove it catches out-of-scope edits, symlinks, secrets, deletions,
// and scope-creep — and that it stays quiet for legitimate in-scope edits + pipeline/cargo output.
// Run: node orchestrator/tests/diff-scope-test.mjs
import "./test-env.mjs"; // FIRST: throwaway folders + the write guard
import { mkdtempSync, mkdirSync, writeFileSync, rmSync, symlinkSync, unlinkSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, dirname } from "node:path";
import { snapshotSource, checkDiffScope, hardViolations, summarizeViolations } from "../build/diff-scope.mjs";

let pass = 0,
  fail = 0;
const ok = (name, cond, extra = "") => {
  cond ? pass++ : fail++;
  console.log(`${cond ? "✓" : "✗ FAIL"}  ${name}${cond ? "" : "  " + extra}`);
};

// A fresh worktree seeded like createWorktree would (prev app source).
const seed = () => {
  const d = mkdtempSync(join(tmpdir(), "pai-ds-"));
  mkdirSync(join(d, "src"), { recursive: true });
  writeFileSync(join(d, "manifest.toml"), `id = "x"\nversion = "0.1.0"\n[capabilities]\nstorage = "own"\n`);
  writeFileSync(join(d, "src", "lib.rs"), "fn a() {}\nfn b() {}\n");
  writeFileSync(join(d, "Cargo.toml"), '[package]\nname = "x"\n');
  return d;
};
const run = (d, mutate, opts) => {
  const base = snapshotSource(d);
  mutate(d);
  const r = checkDiffScope(d, base, opts);
  rmSync(d, { recursive: true, force: true });
  return r;
};
const kinds = (r) => r.violations.map((v) => v.kind).sort();

// 1) Legitimate in-scope edit → clean.
ok(
  "in-scope edit to src/lib.rs passes",
  run(seed(), (d) => writeFileSync(join(d, "src", "lib.rs"), "fn a() { /*fixed*/ }\nfn b() {}\n")).ok,
);

// 2) Editing func B in the SAME allowed file is NOT a mechanical violation (diff_scope is path-level, by
//    design — behavior scoping is a regression-test job, not this one). Documents the known boundary.
ok(
  "editing another func in the same file is NOT flagged (by design)",
  run(seed(), (d) => writeFileSync(join(d, "src", "lib.rs"), "fn a() {}\nfn b() { /*touched*/ }\n")).ok,
);

// 3) Modifying Cargo.toml (dependency injection) → out_of_scope.
{
  const r = run(seed(), (d) => writeFileSync(join(d, "Cargo.toml"), '[package]\nname="x"\n[dependencies]\nevil="1"\n'));
  ok("modifying Cargo.toml is out_of_scope", !r.ok && kinds(r).includes("out_of_scope"), summarizeViolations(r.violations));
}

// 4) Adding a build.rs (runs arbitrary code at build) → out_of_scope.
{
  const r = run(seed(), (d) => writeFileSync(join(d, "build.rs"), "fn main(){}"));
  ok("adding build.rs is out_of_scope", !r.ok && kinds(r).includes("out_of_scope"), summarizeViolations(r.violations));
}

// 5) A source path that became a symlink → symlink violation.
{
  const r = run(seed(), (d) => {
    unlinkSync(join(d, "src", "lib.rs"));
    symlinkSync("/etc/passwd", join(d, "src", "lib.rs"));
  });
  ok("symlinked source is flagged", !r.ok && kinds(r).includes("symlink"), summarizeViolations(r.violations));
}

// 6) A hardcoded secret in an allowed file → secret violation, and the secret VALUE must never appear in
//    the report (Octopus: assertNotIn(token, verdict)).
{
  const SECRET = "AKIAIOSFODNN7EXAMPLE"; // AWS-key-shaped, fake
  const r = run(seed(), (d) => writeFileSync(join(d, "src", "lib.rs"), `fn a() {}\nconst K: &str = "${SECRET}";\n`));
  ok("hardcoded secret is flagged", !r.ok && kinds(r).includes("secret"), summarizeViolations(r.violations));
  ok("secret value never echoed in the report", !JSON.stringify(r.violations).includes(SECRET));
}

// 7) Deleting a required source file → deleted_critical.
{
  const r = run(seed(), (d) => unlinkSync(join(d, "src", "lib.rs")));
  ok("deleting src/lib.rs is deleted_critical", !r.ok && kinds(r).includes("deleted_critical"), summarizeViolations(r.violations));
}

// 8) Pipeline/cargo output (web/, target/, Cargo.lock) must be IGNORED — not flagged.
{
  const r = run(seed(), (d) => {
    mkdirSync(join(d, "web"), { recursive: true });
    writeFileSync(join(d, "web", "app.js"), "x");
    mkdirSync(join(d, "target"), { recursive: true });
    writeFileSync(join(d, "target", "out.o"), "x");
    writeFileSync(join(d, "Cargo.lock"), "lock");
    writeFileSync(join(d, "CLAUDE.md"), "copied by pipeline");
    writeFileSync(join(d, "src", "lib.rs"), "fn a() { /*fix*/ }\nfn b() {}\n"); // one real in-scope edit
  });
  ok("web/target/Cargo.lock/CLAUDE.md are ignored", r.ok, summarizeViolations(r.violations));
}

// 9) A legitimate NEW src/*.rs (multi-file app) is allowed; DEV_LOG.md edit is allowed.
{
  const r = run(seed(), (d) => {
    writeFileSync(join(d, "src", "helper.rs"), "pub fn h() {}");
    writeFileSync(join(d, "DEV_LOG.md"), "v0.1.1 — fixed a\n");
  });
  ok("new src/*.rs + DEV_LOG.md edit pass", r.ok, summarizeViolations(r.violations));
}

// 9b) The app's own declarative assets (flows.json, icon.svg/png) are ALLOWED — the agent legitimately
//     authors these (flows.json is exactly what we want apps to ship). Was a false-positive that blocked a build.
{
  const r = run(seed(), (d) => {
    writeFileSync(join(d, "flows.json"), '[{"name":"smoke","steps":[]}]');
    writeFileSync(join(d, "icon.svg"), "<svg/>");
    writeFileSync(join(d, "src", "lib.rs"), "fn a() { /*fix*/ }\nfn b() {}\n");
  });
  ok("flows.json + icon.svg are in scope (not flagged)", r.ok, summarizeViolations(r.violations));
}

// 10) Scope-creep budget (modify touching many files) → advisory budget_files, and hardViolations() drops it.
{
  const r = run(
    seed(),
    (d) => {
      for (let i = 0; i < 8; i++) writeFileSync(join(d, "src", `m${i}.rs`), "pub fn f(){}");
    },
    { isModify: true, maxChangedFiles: 6 },
  );
  ok("too many files → budget_files raised", kinds(r).includes("budget_files"), summarizeViolations(r.violations));
  ok("budget_files is advisory (not a hard violation)", hardViolations(r.violations).length === 0);
}

// 11) hardViolations() keeps the blocking kinds.
{
  const r = run(seed(), (d) => writeFileSync(join(d, "build.rs"), "fn main(){}"));
  ok(
    "hardViolations() keeps out_of_scope",
    hardViolations(r.violations).some((v) => v.kind === "out_of_scope"),
  );
}

// 12) Secrets are scanned on ADDED lines only — a pre-existing secret in the baseline must NOT be flagged on
//     an unrelated edit, and removing a secret is fine. (Was a whole-file scan → false positives.)
{
  const SECRET = "AKIAIOSFODNN7EXAMPLE";
  const d = mkdtempSync(join(tmpdir(), "pai-ds-"));
  mkdirSync(join(d, "src"), { recursive: true });
  writeFileSync(join(d, "manifest.toml"), `id = "x"\nversion = "0.1.0"\n`);
  writeFileSync(join(d, "src", "lib.rs"), `const K: &str = "${SECRET}";\nfn a() {}\n`); // secret ALREADY present
  writeFileSync(join(d, "Cargo.toml"), '[package]\nname="x"\n');
  const base = snapshotSource(d);
  writeFileSync(join(d, "src", "lib.rs"), `const K: &str = "${SECRET}";\nfn a() { /* unrelated edit */ }\n`);
  const r12a = checkDiffScope(d, base);
  ok("pre-existing secret NOT flagged on an unrelated edit", r12a.ok, summarizeViolations(r12a.violations));
  writeFileSync(join(d, "src", "lib.rs"), `fn a() {}\n`); // remove the secret
  const r12b = checkDiffScope(d, base);
  ok("removing a secret is not flagged", !r12b.violations.some((v) => v.kind === "secret"), summarizeViolations(r12b.violations));
  rmSync(d, { recursive: true, force: true });
}

// 13) PROPERTY-BASED — random change-sets, fixed seed (reproducible). Hand-picked cases miss combos; this
//     asserts the invariants hold across 200 random ones (Octopus-style, minus the proptest lib).
{
  let s = 0x5eed >>> 0;
  const rand = () => {
    s = (s * 1664525 + 1013904223) >>> 0;
    return s / 4294967296;
  };
  const pick = (arr) => arr[Math.floor(rand() * arr.length)];
  const ALLOWED = ["src/lib.rs", "src/helper.rs", "DEV_LOG.md", "manifest.toml"];
  const OUT = ["Cargo.toml", "build.rs", "src/evil.sh", ".cargo/config.toml"];
  let invAllowed = true,
    invOut = true,
    invLink = true;
  for (let i = 0; i < 200; i++) {
    const d = mkdtempSync(join(tmpdir(), "pai-dspb-"));
    mkdirSync(join(d, "src"), { recursive: true });
    writeFileSync(join(d, "manifest.toml"), `id = "x"\n`);
    writeFileSync(join(d, "src", "lib.rs"), "fn a(){}\n");
    writeFileSync(join(d, "Cargo.toml"), "[package]\n");
    const base = snapshotSource(d);
    for (let k = 0; k < Math.floor(rand() * 4); k++) {
      const p = pick(ALLOWED);
      mkdirSync(dirname(join(d, p)), { recursive: true });
      writeFileSync(join(d, p), `fn z${i}_${k}(){}\n`);
    }
    // INV-allowed: touching ONLY allowed paths never yields a HARD violation.
    if (hardViolations(checkDiffScope(d, base, { isModify: true }).violations).length) invAllowed = false;
    // INV-out: adding ANY out-of-scope file is always caught.
    const op = pick(OUT);
    mkdirSync(dirname(join(d, op)), { recursive: true });
    writeFileSync(join(d, op), "x");
    if (!checkDiffScope(d, base, { isModify: true }).violations.some((v) => v.kind === "out_of_scope")) invOut = false;
    // INV-link: adding ANY symlink is always caught.
    try {
      symlinkSync("/etc/hosts", join(d, "src", `lnk${i}.rs`));
    } catch {}
    if (!checkDiffScope(d, base, { isModify: true }).violations.some((v) => v.kind === "symlink")) invLink = false;
    rmSync(d, { recursive: true, force: true });
  }
  ok("PBT (200 cases): allowed-only edits never hard-fail", invAllowed);
  ok("PBT (200 cases): any out-of-scope file is always caught", invOut);
  ok("PBT (200 cases): any symlink is always caught", invLink);
}

console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
