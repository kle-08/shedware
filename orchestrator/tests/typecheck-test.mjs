// Type-checks the orchestrator's TypeScript files (tsconfig.json). Needs the dev dependency `typescript`
// (npm install); without it this test says so and fails.
import "./test-env.mjs"; // FIRST: throwaway folders + the write guard
import { spawnSync } from "node:child_process";
import { existsSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const HERE = join(dirname(fileURLToPath(import.meta.url)), ".."); // the orchestrator folder
const tsc = join(HERE, "node_modules", "typescript", "bin", "tsc");
if (!existsSync(tsc)) {
  console.log("FAIL  typescript is not installed — run `npm install` in orchestrator/");
  process.exit(1);
}
const r = spawnSync(process.execPath, [tsc, "-p", HERE], { encoding: "utf8" });
const errors = (r.stdout || "").split("\n").filter((l) => /error TS\d+/.test(l));
for (const e of errors.slice(0, 30)) console.log(e);
// Second pass, over the JavaScript files too: a name that resolves to nothing (a function moved to another
// module and not passed back, a missing import). Only that class of error counts here.
// Files marked `@ts-nocheck` (types pending) would be skipped entirely, so this pass runs on a copy of the
// sources with that mark removed.
const fsx = await import("node:fs");
const osx = await import("node:os");
const { sourceFiles: allSources } = await import("../lib/source-files.mjs");
const mirror = fsx.mkdtempSync(join(osx.tmpdir(), "pai-names-"));
const mo = join(mirror, "orchestrator");
for (const f of [...allSources(), "tsconfig.json", "tsconfig.names.json", "package.json"]) {
  fsx.mkdirSync(dirname(join(mo, f)), { recursive: true });
  fsx.writeFileSync(
    join(mo, f),
    fsx.readFileSync(join(HERE, f), "utf8").replace(/^\/\/ @ts-nocheck[^\n]*\n/, "// (nocheck removed for the name pass)\n"),
  );
}
fsx.symlinkSync(join(HERE, "node_modules"), join(mo, "node_modules"));
fsx.symlinkSync(join(HERE, "..", "host-web"), join(mirror, "host-web"));
const n = spawnSync(process.execPath, [tsc, "-p", join(mo, "tsconfig.names.json")], { encoding: "utf8", maxBuffer: 64 * 1024 * 1024 });
fsx.rmSync(mirror, { recursive: true, force: true });
const missing = (n.stdout || "").split("\n").filter((l) => /error TS(2304|2552|2448|2454):/.test(l));
for (const e of missing.slice(0, 30)) console.log(e);
console.log(`${missing.length ? "FAIL" : "ok  "}  unresolved names in .mjs and .ts files: ${missing.length}`);
if (missing.length) process.exitCode = 1;
// Third pass: the shell (host-web/js, JavaScript with JSDoc). Every type error counts — it had 79 when this
// pass was added (AUDIT.md Phase 6), now none, and it stays that way.
const sh = spawnSync(process.execPath, [tsc, "-p", join(HERE, "..", "host-web", "tsconfig.names.json")], {
  encoding: "utf8",
  maxBuffer: 64 * 1024 * 1024,
});
const shellErrors = (sh.stdout || "").split("\n").filter((l) => /error TS\d+:/.test(l));
for (const e of shellErrors.slice(0, 30)) console.log(e);
console.log(`${shellErrors.length ? "FAIL" : "ok  "}  type check of the shell (host-web/js): ${shellErrors.length} error(s)`);
if (shellErrors.length) process.exitCode = 1;
const { sourceFiles } = await import("../lib/source-files.mjs");
const { readFileSync } = await import("node:fs");
const unchecked = sourceFiles().filter((f) => f.endsWith(".ts") && readFileSync(join(HERE, f), "utf8").startsWith("// @ts-nocheck"));
console.log(
  `${r.status === 0 ? "ok  " : "FAIL"}  type check: ${errors.length} error(s); ${unchecked.length} file(s) not yet checked${unchecked.length ? " (" + unchecked.join(", ") + ")" : ""}`,
);
process.exit(r.status === 0 && !missing.length && !shellErrors.length ? 0 : 1);
