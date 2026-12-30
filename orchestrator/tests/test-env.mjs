// The first import of EVERY test file. It makes a test safe to run on its own (`node tests/x-test.mjs`), not
// only through test-all.mjs — which several did not survive: a direct run built into the live registry, wrote
// the live vault folder, or left files in the home folder (AUDIT.md B27).
//
// 1. Every folder the orchestrator writes to points at a throwaway temp folder, unless the runner (or the
//    caller) already pointed it somewhere. ESM evaluates imports in source order, so this runs before the
//    modules that read those variables.
// 2. Writes OUTSIDE the temp folder are blocked in this process: a hole in (1) fails the test loudly instead
//    of changing the owner's files. Child processes (cargo, git, the browser) are not covered by this guard;
//    they get the redirected folders through the environment.
import { createRequire, syncBuiltinESMExports } from "node:module";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";

const require = createRequire(import.meta.url);
const fs = require("node:fs");

const base = join(tmpdir(), `pai-test-${process.pid}`);
const DATA = process.env.PAI_DATA_DIR; // a test (or the runner) that isolates a whole instance keeps its layout
export const TEST_REGISTRY = process.env.PAI_REGISTRY_DIR || (DATA ? join(DATA, "registry") : join(base, "registry"));
export const TEST_WORKSPACE = process.env.PAI_WORKSPACE_DIR || (DATA ? join(DATA, "workspace") : join(base, "workspace"));
export const TEST_WEB_APPS = process.env.PAI_WEB_APPS_DIR || join(base, "web", "apps");
// What lives under the data folder is redirected only when no data folder was given…
if (!DATA) {
  Object.assign(process.env, {
    PAI_REGISTRY_DIR: TEST_REGISTRY,
    PAI_WORKSPACE_DIR: TEST_WORKSPACE,
    PAI_TRASH_DIR: process.env.PAI_TRASH_DIR || join(base, "trash"),
    PAI_BLOB_DIR: process.env.PAI_BLOB_DIR || join(base, "blobs"),
    PAI_SCHED_DIR: process.env.PAI_SCHED_DIR || join(base, "sched"),
    PAI_DB: process.env.PAI_DB || join(base, "test.db"),
  });
}
// …what lives elsewhere by default (secrets, the shell's apps folder — its parent then holds the keys the
// shell trusts — backups, screenshots) always is.
for (const [k, v] of Object.entries({
  PAI_WEB_APPS_DIR: TEST_WEB_APPS,
  PAI_KEY_DIR: join(base, "keys"),
  PAI_BACKUP_DIR: join(base, "backups"),
  PAI_SHOTS_DIR: join(base, "shots"),
}))
  process.env[k] ||= v;
// The fixture apps these tests build are Rust (they run without a model, from the Rust templates), so a test
// builds Rust unless it sets the language itself. An instance outside the tests builds JavaScript by default.
process.env.PAI_VIEW_RUNTIME ||= "rust";
process.env.PAI_WIDGET_RUNTIME ||= "rust";
// A test's fresh install does not get the apps that come with the code (apps/starter.ts); the test of those asks for them.
process.env.PAI_STARTER_APPS ||= "off";
// The folders exist from the start: the build cage mounts over the key folder and needs it to be there.
for (const d of [TEST_REGISTRY, TEST_WEB_APPS, TEST_WORKSPACE, process.env.PAI_KEY_DIR]) fs.mkdirSync(d, { recursive: true });

// ── the write guard ──
const TMP = resolve(tmpdir());
// The files a test may rewrite on purpose, and only when asked to (--update): its own stored snapshots.
const UPDATING = process.argv.includes("--update") || process.argv.includes("--save");
const HERE = resolve(new URL(".", import.meta.url).pathname);
const allowed = (p) => {
  const a = resolve(String(p));
  if (a === TMP || a.startsWith(TMP + "/") || a.startsWith("/dev/") || a.startsWith("/proc/")) return true;
  // The compiler's cache (build/env.ts TARGETS): cargo fills it in every test that builds, and on a machine
  // that never built, the OS makes the folder before it can show it to the caged compile.
  if (a.startsWith(resolve(HERE, "..", ".cargo-targets") + "/")) return true;
  return (
    UPDATING &&
    (a.startsWith(HERE + "/") ||
      a.startsWith(resolve(HERE, "..", "prompt-snapshots") + "/") ||
      a.startsWith(resolve(HERE, "..", "evals") + "/") ||
      a === resolve(HERE, "..", "server-smoke.snapshot.json"))
  );
};
const refuse = (name, p) => {
  throw Object.assign(new Error(`test write guard: ${name} outside the temp folder was blocked: ${p}`), { code: "EACCES" });
};
const guard = (name, pathArgs = [0], when = () => true) => {
  const real = fs[name];
  if (typeof real !== "function") return;
  fs[name] = (...args) => {
    if (when(args)) for (const i of pathArgs) if (typeof args[i] === "string" && !allowed(args[i])) refuse(name, args[i]);
    return real(...args);
  };
};
// "Make sure this folder exists" on a folder that already does changes nothing: let it through.
const guardMkdir = () => {
  const real = fs.mkdirSync;
  fs.mkdirSync = (...args) => {
    if (typeof args[0] === "string" && !allowed(args[0]) && !fs.existsSync(args[0])) refuse("mkdirSync", args[0]);
    return real(...args);
  };
};
if (process.env.PAI_TEST_WRITE_GUARD !== "off") {
  guardMkdir();
  for (const n of [
    "writeFileSync",
    "appendFileSync",
    "rmSync",
    "unlinkSync",
    "rmdirSync",
    "createWriteStream",
    "truncateSync",
    "chmodSync",
  ])
    guard(n);
  guard("renameSync", [0, 1]);
  for (const n of ["copyFileSync", "cpSync", "symlinkSync", "linkSync"]) guard(n, [1]);
  guard("openSync", [0], (a) => /[wa+]/.test(String(a[1] ?? "r")));
  for (const n of ["writeFile", "appendFile", "mkdir", "rm", "unlink"]) {
    const real = fs.promises[n];
    fs.promises[n] = async (...args) => {
      if (typeof args[0] === "string" && !allowed(args[0])) refuse("promises." + n, args[0]);
      return real(...args);
    };
  }
  syncBuiltinESMExports();
}

/** Remove the whole temp tree — call from a test's finally block. */
export const cleanupTestDirs = () => {
  try {
    fs.rmSync(base, { recursive: true, force: true });
  } catch {}
};
