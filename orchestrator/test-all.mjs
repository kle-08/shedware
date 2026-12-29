// One command for the orchestrator's tests (AUDIT.md step 0.1). Each test file is a plain script that exits
// non-zero on failure; this runs a named SET of them as child processes and reports one line per file.
//
//   node test-all.mjs            the fast set: pure tests, no network / model / cargo / bwrap / podman
//   node test-all.mjs --list     print the sets
//
// Every child gets a throwaway HOME and throwaway PAI_* directories, so a test can never read the owner's
// vault or write into the live registry, whatever the test itself forgets to redirect.
//
// The other test scripts are NOT run from here yet: the ones that start an in-process orchestrator still
// reach state files that have no override (AUDIT.md B28 — among them the backup job, which would write a
// backup of the test database next to the real ones). They stay hand-run until the single data-directory
// setting of step 1.2 exists.
import { spawn } from "node:child_process";
import { mkdtempSync, mkdirSync, rmSync } from "node:fs";
import { tmpdir, availableParallelism } from "node:os";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";

const HERE = dirname(fileURLToPath(import.meta.url));

/** Pure tests: temp directories and in-process fakes only. */
const FAST = [
  "activity-log-test",
  "shown-pictures-test",
  "js-engine-test",
  "js-source-test",
  "picture-background-test",
  "graphics-source-test",
  "app-icon-test",
  "contracts-test",
  "publish-contract-test",
  "data-edit-test",
  "wit-parity-test",
  "region-test",
  "shell-icons-test",
  "app-import-test",
  "app-imports-data-test",
  "app-repo-test",
  "architecture-test",
  "deps-test",
  "bucket-stream-test",
  "bucket-test",
  "build-agents-test",
  "opencode-agent-test",
  "build-control-test",
  "chat-place-test",
  "say-results-test",
  "catch-test",
  "cap-contract-test",
  "connector-test",
  "context-store-test",
  "design-seed-test",
  "diff-scope-test",
  "distill-test",
  "entity-test",
  "flow-check-test",
  "flow-test",
  "i18n-test",
  "import-file-test",
  "claude-once-test",
  "browser-test",
  "browser-agent-test",
  "config-paths-test",
  "config-settings-test",
  "access-test",
  "isolation-test",
  "lib-test",
  "log-test",
  "llm-test",
  "model-status-test",
  "models-test",
  "provider-setting-test",
  "ask-files-test",
  "ask-web-test",
  "tool-loop-test",
  "master-test",
  "picture-maker-test",
  "speech-test",
  "app-pictures-test",
  "made-pictures-test",
  "build-pictures-test",
  "picture-shrink-test",
  "master-tools-test",
  "mcp-http-test",
  "net-test",
  "owner-style-test",
  "turn-state-test",
  "code-reader-test",
  "graphics-tier-test",
  "skin-links-test",
  "preview-rule-test",
  "backup-test",
  "unattended-agent-test",
  "service-tier-test",
  "service-packages-test",
  "service-change-test",
  "pending-store-test",
  "player-test",
  "playtest-test",
  "prompt-snapshot-test",
  "push-test",
  "r2-local-test",
  "purge-blobs-test",
  "app-install-test",
  "review-store-test",
  "routes-doc-test",
  "sched-runtime-test",
  "tasks-test",
  "design-promote-test",
  "manifest-tier-test",
  "connector-check-test",
  "connector-trial-test",
  "connector-tools-test",
  "skin-apply-test",
  "skin-delete-test",
  "bundled-skins-test",
  "starter-apps-test",
  "notif-settle-test",
  "widget-size-test",
];
/** Need this machine's tools (cargo, bwrap, pasta, chrome) or start an in-process orchestrator. Run with
 *  `--local`: one at a time, each on its own temp data folder (safe since B28), with the real HOME so that
 *  cargo and the browser are found. */
const LOCAL = [
  "agent-limits-test",
  "opencode-caged-test",
  "test",
  "heal-test",
  "build-paths-test",
  "graphics-build-test",
  "schedule-sweep-test",
  "harness-auth-test",
  "concurrency-test",
  "explore-test",
  "sandbox-test",
  "export-test",
  "file-edit-test",
  "mcp-cage-test",
  "mcp-client-test",
  "connector-mcp-test",
  "push-source-test",
  "service-watch-test",
  "service-install-test",
  "service-image-test",
  "caged-build-test",
  "skin-build-test",
  "vault-test",
  "typecheck-test",
  "format-test",
  "server-smoke-test",
  "service-page-origin-test",
  "staging-test",
  "browser-live-test",
  "browser-agent-live-test",
];
/** Run by hand. (Empty: `service-tier-test` was listed here as needing podman; it needs none and is in the fast set.) */
const HAND_RUN = [];
/** Needs a model (costs money). */
const PAID = ["agent-test", "e2e-turn-test", "service-e2e-test"];

if (process.argv.includes("--list")) {
  console.log(
    `fast (${FAST.length}): ${FAST.join(" ")}\n\nlocal, with --local (${LOCAL.length}): ${LOCAL.join(" ")}\n\nhand-run (${HAND_RUN.length}): ${HAND_RUN.join(" ")}\n\npaid (${PAID.length}): ${PAID.join(" ")}`,
  );
  process.exit(0);
}
if (Number(process.versions.node.split(".")[0]) < 22) {
  console.error(`The orchestrator needs Node 22 or newer (node:sqlite, global WebSocket); this is ${process.version}.`);
  process.exit(1);
}

const base = mkdtempSync(join(tmpdir(), "pai-tests-"));
const dir = (name) => {
  const d = join(base, name);
  mkdirSync(d, { recursive: true });
  return d;
};
/**
 * The environment of one file of the fast set: a home, a key folder, a registry, a database and the rest, of
 * its OWN. They used to be one set for all the files, which run four at a time: a file that wrote the vault,
 * the keys or the local token while another read them failed the other, a different one in each run (issue
 * #60: connector-tools-test, connector-check-test, app-import-test, picture-maker-test…), and a pull request
 * that touched none of them was blocked by it.
 * @param {string} name test file name without .mjs
 */
const fastEnv = (name) => ({
  ...process.env,
  HOME: dir(`${name}/home`),
  PAI_KEY_DIR: dir(`${name}/keys`),
  PAI_REGISTRY_DIR: dir(`${name}/registry`),
  PAI_WORKSPACE_DIR: dir(`${name}/workspace`),
  PAI_WEB_APPS_DIR: dir(`${name}/web/apps`),
  PAI_TRASH_DIR: dir(`${name}/trash`),
  PAI_BLOB_DIR: dir(`${name}/blobs`),
  PAI_SCHED_DIR: dir(`${name}/sched`),
  PAI_DB: join(dir(name), "test.db"),
  PAI_AUTH: "off", // tests call the API directly; access-test turns the check back on for itself
});

/**
 * @param {string} name test file name without .mjs
 * @returns {Promise<{name:string, ok:boolean, ms:number, summary:string, output:string}>}
 */
const runOne = (name, childEnv = fastEnv(name)) =>
  new Promise((resolve) => {
    const t0 = Date.now();
    const p = spawn(process.execPath, [join(HERE, "tests", name + ".mjs")], {
      cwd: HERE,
      env: childEnv,
      stdio: ["ignore", "pipe", "pipe"],
    });
    let output = "";
    p.stdout.on("data", (d) => (output += d));
    p.stderr.on("data", (d) => (output += d));
    p.on("close", (code) => {
      const lines = output
        .trim()
        .split("\n")
        .filter((l) => l.trim() && !/ExperimentalWarning|--trace-warnings/.test(l));
      resolve({ name, ok: code === 0, ms: Date.now() - t0, summary: (lines[lines.length - 1] || "").trim().slice(0, 60), output });
    });
  });

const queue = [...FAST];
const results = [];
const worker = async () => {
  for (let n = queue.shift(); n; n = queue.shift()) results.push(await runOne(n));
};
const t0 = Date.now();
await Promise.all(Array.from({ length: Math.min(4, availableParallelism()) }, worker));

/** A local test's environment: the owner's HOME, but nothing else of theirs. */
const localEnv = (name) => {
  const own = Object.fromEntries(Object.entries(process.env).filter(([k]) => !k.startsWith("PAI_")));
  return {
    ...own,
    PAI_AUTH: "off",
    PAI_DATA_DIR: dir(`${name}/data`),
    PAI_KEY_DIR: dir(`${name}/keys`),
    PAI_WEB_APPS_DIR: dir(`${name}/web/apps`),
    PAI_BLOB_DIR: dir(`${name}/blobs`),
  };
};
if (process.argv.includes("--local")) for (const name of LOCAL) results.push(await runOne(name, localEnv(name)));
rmSync(base, { recursive: true, force: true });

const ORDER = [...FAST, ...LOCAL];
results.sort((a, b) => ORDER.indexOf(a.name) - ORDER.indexOf(b.name));
for (const r of results) console.log(`${r.ok ? "ok  " : "FAIL"}  ${r.name.padEnd(22)} ${String(r.ms).padStart(5)} ms  ${r.summary}`);
const failed = results.filter((r) => !r.ok);
for (const r of failed) console.log(`\n──── ${r.name} ────\n${r.output.trim().split("\n").slice(-40).join("\n")}`);
console.log(`\n${results.length - failed.length}/${results.length} test files passed in ${((Date.now() - t0) / 1000).toFixed(1)} s`);
process.exit(failed.length ? 1 : 0);
