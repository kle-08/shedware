// B28: an orchestrator started on another data folder must not touch the first one's files. This starts one
// in-process with PAI_DATA_DIR / PAI_KEY_DIR / PAI_WEB_APPS_DIR pointing at a temp folder, with every write
// outside the temp folder BLOCKED (it throws, so a hole in the isolation cannot damage anything), lets the
// scheduler fire its first tick — backup included — and lists what tried to get out.
import { createRequire, syncBuiltinESMExports } from "node:module";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";

const require = createRequire(import.meta.url);
const fs = require("node:fs");
const DIR = fs.mkdtempSync(join(tmpdir(), "pai-iso-"));
for (const k of Object.keys(process.env)) if (k.startsWith("PAI_")) delete process.env[k];
Object.assign(process.env, {
  PAI_DATA_DIR: join(DIR, "data"),
  PAI_KEY_DIR: join(DIR, "keys"),
  PAI_WEB_APPS_DIR: join(DIR, "web-apps"),
  PAI_NO_SERVICES: "1",
});

const TMP = resolve(tmpdir());
const escaped = [];
const inside = (p) => {
  const a = resolve(String(p));
  return a === TMP || a.startsWith(TMP + "/") || a.startsWith("/dev/") || a.startsWith("/proc/");
};
const guard = (name, pathArgs = [0], when = () => true) => {
  const real = fs[name];
  fs[name] = (...args) => {
    if (when(args))
      for (const i of pathArgs)
        if (typeof args[i] === "string" && !inside(args[i])) {
          escaped.push(`${name} ${args[i]}`);
          throw Object.assign(new Error(`isolation-test: blocked ${name} outside the temp folder`), { code: "EACCES" });
        }
    return real(...args);
  };
};
for (const n of [
  "writeFileSync",
  "appendFileSync",
  "mkdirSync",
  "rmSync",
  "unlinkSync",
  "rmdirSync",
  "createWriteStream",
  "truncateSync",
  "chmodSync",
])
  guard(n);
for (const n of ["renameSync", "copyFileSync", "cpSync", "symlinkSync", "linkSync"]) guard(n, [0, 1].slice(n === "renameSync" ? 0 : 1));
guard("openSync", [0], (a) => /[wa+]/.test(String(a[1] ?? "r")));
for (const n of ["writeFile", "appendFile", "mkdir", "rm", "unlink"]) {
  const real = fs.promises[n];
  fs.promises[n] = async (...args) => {
    if (typeof args[0] === "string" && !inside(args[0])) {
      escaped.push(`promises.${n} ${args[0]}`);
      throw new Error("isolation-test: blocked");
    }
    return real(...args);
  };
}
syncBuiltinESMExports();

let pass = 0,
  total = 0;
const ok = (cond, name) => {
  total++;
  if (cond) pass++;
  console.log(`${cond ? "ok  " : "FAIL"}  ${name}`);
};

const { paths } = await import("../config/paths.ts");
ok(
  [paths.registry(), paths.workspace(), paths.trash(), paths.db(), paths.backups(), paths.keyDir(), paths.webApps()].every(inside),
  "every location resolves inside the temp folder",
);

fs.mkdirSync(paths.registry(), { recursive: true });
const { createOrchestrator } = await import("../server.mjs");
const o = createOrchestrator({ useAgent: false });
await new Promise((r) => o.server.listen(0, "127.0.0.1", r));
const port = o.server.address().port;
await new Promise((r) => setTimeout(r, 2500)); // the scheduler's first tick: backup, sweeps
const j = async (p, init) => (await fetch(`http://127.0.0.1:${port}${p}`, init)).json().catch(() => null);
await j("/apps");
await j("/activity");
await j("/push/state");
await j("/settings");
await j("/backup/run", { method: "POST" });
await o.sweepScheduled?.();
await new Promise((r) => setTimeout(r, 500));

ok(
  escaped.length === 0,
  `nothing tried to write outside the temp folder${escaped.length ? ":\n        " + [...new Set(escaped)].slice(0, 12).join("\n        ") : ""}`,
);
ok(fs.existsSync(paths.db()), "its database is in the temp folder");
ok(fs.existsSync(paths.backups()) && fs.readdirSync(paths.backups()).length >= 1, "its backup went to the temp folder");
ok(fs.existsSync(paths.registry("scheduler.json")), "its scheduler state is in the temp folder");

console.log(`\n${pass}/${total} checks passed`);
o.server.close();
try {
  fs.rmSync(DIR, { recursive: true, force: true });
} catch {}
process.exit(pass === total ? 0 : 1);
