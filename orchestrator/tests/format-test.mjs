// The code is formatted with Prettier (.prettierrc.json at the repository root). `npm run format` fixes it.
import "./test-env.mjs"; // FIRST: throwaway folders + the write guard
import { spawnSync } from "node:child_process";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const HERE = join(dirname(fileURLToPath(import.meta.url)), ".."); // the orchestrator folder
// Run from the repository root: that is where .prettierignore keeps the formatter away from data folders.
const ROOT = join(HERE, "..");
const GLOBS = ["orchestrator/**/*.{mjs,ts}", "host-web/js/*.{js,mjs}", "host-web/*.{js,mjs}", "host-web/e2e/*.mjs", "tools/**/*.mjs"];
const r = spawnSync(process.execPath, [join(HERE, "node_modules", "prettier", "bin", "prettier.cjs"), "--check", ...GLOBS], {
  cwd: ROOT,
  encoding: "utf8",
});
const bad = (r.stdout + r.stderr).split("\n").filter((l) => l.startsWith("[warn]") && !/Code style issues/.test(l));
for (const l of bad.slice(0, 20)) console.log(l);
console.log(`${r.status === 0 ? "ok  " : "FAIL"}  formatting: ${bad.length} file(s) differ from Prettier's output`);
process.exit(r.status === 0 ? 0 : 1);
