// No silent catch (AUDIT.md step 1.6). A catch block either does something (logs through lib/log.ts, returns a
// fallback, rethrows) or says in a comment why swallowing the error is right. An empty one hides failures.
import "./test-env.mjs"; // FIRST: throwaway folders + the write guard
import { readFileSync, readdirSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { sourceFiles } from "../lib/source-files.mjs";

const HERE = join(dirname(fileURLToPath(import.meta.url)), ".."); // the orchestrator folder
const EMPTY = /catch\s*(\([^)]*\))?\s*\{\s*\}/g;
const found = [];
for (const f of sourceFiles()) {
  const text = readFileSync(join(HERE, f), "utf8");
  for (const m of text.matchAll(EMPTY)) found.push(`${f}:${text.slice(0, m.index).split("\n").length}`);
}
// The shell (host-web/js) is held to the same rule.
const SHELL = join(HERE, "..", "host-web", "js");
for (const f of readdirSync(SHELL).filter((n) => /\.(js|mjs)$/.test(n))) {
  const text = readFileSync(join(SHELL, f), "utf8");
  for (const m of text.matchAll(EMPTY)) found.push(`host-web/js/${f}:${text.slice(0, m.index).split("\n").length}`);
}
for (const l of found.slice(0, 30)) console.log("  " + l);
console.log(`${found.length ? "FAIL" : "ok  "}  empty catch blocks without a reason: ${found.length}`);
process.exit(found.length ? 1 : 0);
