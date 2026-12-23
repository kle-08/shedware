// What the orchestrator imports when it RUNS must be installed by a production install (`npm install
// --omit=dev`, which the Docker image uses). esbuild was a development dependency while build/graphics-check.ts
// imported it: in that image the orchestrator could not start.   node tests/deps-test.mjs
import "./test-env.mjs";
import { readFileSync, readdirSync } from "node:fs";
import { builtinModules } from "node:module";
import { join, relative } from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = fileURLToPath(new URL("..", import.meta.url));
const pkg = JSON.parse(readFileSync(join(ROOT, "package.json"), "utf8"));
const installed = new Set(Object.keys(pkg.dependencies || {}));
// Not part of the running orchestrator: tests, one-off scripts, and the tool that regenerates the app loader.
const SKIP_DIRS = new Set(["node_modules", "tests", "experiments", "evals", ".cargo-targets", "registry", "workspace", "trash", "backups"]);
// bridge.mjs is the SOURCE of app-loader.js (build-loader.mjs bundles it, engine included): nothing imports it as it is.
const SKIP_FILES = new Set([
  "runtime/js-engine/build-loader.mjs",
  "runtime/js-engine/bridge.mjs",
  "runtime/js-engine/app-loader.js",
  "test-all.mjs",
]);

const files = [];
const walk = (dir) => {
  for (const e of readdirSync(dir, { withFileTypes: true })) {
    const p = join(dir, e.name);
    if (e.isDirectory()) {
      if (!SKIP_DIRS.has(e.name) && !e.name.startsWith(".")) walk(p);
    } else if (/\.(mjs|ts)$/.test(e.name) && !/-verify\.mjs$/.test(e.name) && !SKIP_FILES.has(relative(ROOT, p))) files.push(p);
  }
};
walk(ROOT);

const missing = [];
for (const f of files) {
  const src = readFileSync(f, "utf8");
  for (const m of src.matchAll(
    /(?:^|[;\n])\s*(?:import|export)\b[^'"`;]*?\bfrom\s*["']([^"'\n]+)["']|\bimport\(\s*["']([^"'\n]+)["']\s*\)/g,
  )) {
    const spec = m[1] || m[2];
    if (spec.startsWith(".") || spec.startsWith("/") || spec.startsWith("node:") || builtinModules.includes(spec)) continue;
    const name = spec.startsWith("@") ? spec.split("/").slice(0, 2).join("/") : spec.split("/")[0];
    if (!installed.has(name)) missing.push(`${relative(ROOT, f)} imports "${name}"`);
  }
}
const ok = files.length > 100 && missing.length === 0;
console.log(
  `${ok ? "ok  " : "FAIL"}  every package the running orchestrator imports is a dependency, not a development one (${files.length} files)`,
);
for (const m of [...new Set(missing)].slice(0, 12)) console.log("      " + m);
console.log(`\n${ok ? 1 : 0}/1 checks passed`);
process.exit(ok ? 0 : 1);
