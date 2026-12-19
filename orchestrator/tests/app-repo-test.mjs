// Tests for the per-app git memory (build-loop leg 2, app-repo.mjs): commit a bundle's source into a
// durable repo, read it back as cross-session memory, seed it into a worktree, and prove it's all
// best-effort (a bad input never throws). Run: node orchestrator/tests/app-repo-test.mjs
import "./test-env.mjs"; // FIRST: throwaway folders + the write guard
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, rmSync, existsSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { spawnSync } from "node:child_process";

const root = mkdtempSync(join(tmpdir(), "pai-apprepo-"));
process.env.PAI_REGISTRY_DIR = join(root, "registry"); // isolate from the live registry — set BEFORE import
mkdirSync(process.env.PAI_REGISTRY_DIR, { recursive: true });

const { commitBuild, recentMemory, seedDevLog, ensureRepo } = await import("../build/app-repo.mjs");

const results = [];
const check = (n, c, x = "") => {
  results.push(!!c);
  console.log(`${c ? "ok  " : "FAIL"}  ${n}${x ? "  — " + x : ""}`);
};

// Build a throwaway "bundle" (the shape publishBundle commits from: src/lib.rs + manifest.toml + DEV_LOG.md + web/flows.json).
const makeBundle = (id, { lib, devlog }) => {
  const b = join(root, "bundles", id);
  mkdirSync(join(b, "src"), { recursive: true });
  mkdirSync(join(b, "web"), { recursive: true });
  writeFileSync(join(b, "src", "lib.rs"), lib);
  writeFileSync(join(b, "manifest.toml"), `id = "${id}"\nversion = "0.0.0"\n`);
  if (devlog != null) writeFileSync(join(b, "DEV_LOG.md"), devlog);
  writeFileSync(join(b, "web", "flows.json"), '{"flows":[]}');
  return b;
};
const logCount = (id) => {
  const r = spawnSync("git", ["-C", join(process.env.PAI_REGISTRY_DIR, id, "repo"), "log", "--oneline"], { encoding: "utf8" });
  return r.status === 0 ? r.stdout.trim().split("\n").filter(Boolean).length : -1;
};

try {
  const ID = "memo-app";

  // ── commit #1 ──
  let b = makeBundle(ID, { lib: "fn main() { v1 }", devlog: "v0.1.0 — created the app — first cut" });
  let r = commitBuild({ id: ID, bundleDir: b, version: "0.1.0", message: "v0.1.0: created" });
  check("commit #1 ok", r.ok, r.reason || "");
  check("repo initialised", existsSync(join(process.env.PAI_REGISTRY_DIR, ID, "repo", ".git")));
  check(
    "source committed into repo",
    readFileSync(join(process.env.PAI_REGISTRY_DIR, ID, "repo", "src", "lib.rs"), "utf8") === "fn main() { v1 }",
  );
  check("git log has 1 commit", logCount(ID) === 1, String(logCount(ID)));

  // ── commit #2 (a modify: new source + appended DEV_LOG) ──
  b = makeBundle(ID, {
    lib: "fn main() { v2 }",
    devlog: "v0.1.0 — created the app — first cut\nv0.1.1 — fixed the counter — tick event is source=timer not tick",
  });
  r = commitBuild({ id: ID, bundleDir: b, version: "0.1.1", message: "v0.1.1: fix counter" });
  check("commit #2 ok", r.ok, r.reason || "");
  check("git log has 2 commits", logCount(ID) === 2, String(logCount(ID)));

  // ── recentMemory = git log subjects + DEV_LOG tail ──
  const mem = recentMemory(ID);
  check("memory includes recent commit subjects", mem.includes("v0.1.1: fix counter") && mem.includes("v0.1.0: created"));
  check("memory includes the DEV_LOG reasoning (dead-end note)", mem.includes("source=timer not tick"));

  // ── seedDevLog copies the current DEV_LOG into a worktree ──
  const wt = join(root, "wt");
  mkdirSync(wt, { recursive: true });
  seedDevLog(ID, wt);
  check(
    "seedDevLog wrote DEV_LOG.md into the worktree",
    existsSync(join(wt, "DEV_LOG.md")) && readFileSync(join(wt, "DEV_LOG.md"), "utf8").includes("v0.1.1"),
  );

  // ── best-effort: a non-existent bundle never throws, returns ok:false ──
  r = commitBuild({ id: ID, bundleDir: join(root, "does-not-exist"), version: "9" });
  check("missing bundle → ok:false, no throw", r.ok === false);

  // ── unknown app → empty memory (fresh app, nothing to inject) ──
  check("recentMemory('nope') is empty", recentMemory("nope-not-here") === "");

  // ── re-commit identical source → benign 'nothing to commit', still ok, no new commit ──
  r = commitBuild({ id: ID, bundleDir: b, version: "0.1.1", message: "v0.1.1: fix counter" });
  check("identical re-publish → ok (nothing to commit is benign)", r.ok, r.reason || "");
  check("no phantom commit added", logCount(ID) === 2, String(logCount(ID)));

  // ── ensureRepo is idempotent ──
  check("ensureRepo returns the repo dir", ensureRepo(ID) === join(process.env.PAI_REGISTRY_DIR, ID, "repo"));

  // AUDIT.md B22 — a JS app's source is part of its history too.
  {
    const jb = join(root, "bundles", "js-app");
    mkdirSync(join(jb, "src"), { recursive: true });
    writeFileSync(join(jb, "src", "app.js"), "export const init = () => {};\n");
    writeFileSync(join(jb, "manifest.toml"), 'id = "js-app"\nlang = "js"\n');
    const jr = commitBuild({ id: "js-app", bundleDir: jb, version: "0.1.0", message: "v0.1.0: created" });
    const tracked = spawnSync("git", ["-C", join(process.env.PAI_REGISTRY_DIR, "js-app", "repo"), "ls-files"], { encoding: "utf8" }).stdout;
    check("a JS app's src/app.js is committed to its history", jr.ok && /src\/app\.js/.test(tracked), tracked.trim().replace(/\n/g, " "));
  }
} catch (e) {
  check(
    "exception",
    false,
    String((e && e.stack) || e)
      .split("\n")
      .slice(0, 3)
      .join(" | "),
  );
} finally {
  rmSync(root, { recursive: true, force: true });
}

const passed = results.filter(Boolean).length;
console.log(`\n${passed}/${results.length} checks passed`);
process.exit(passed === results.length ? 0 : 1);
