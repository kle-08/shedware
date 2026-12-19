// The service worker's precache list and caches (AUDIT.md B26):  node host-web/e2e/sw-test.mjs
import { readFileSync, readdirSync, existsSync } from "node:fs";
import { execFileSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { join } from "node:path";
let pass = 0,
  fail = 0;
const ok = (c, m, extra = "") => {
  console.log(`${c ? "ok  " : "FAIL"}  ${m}${c || !extra ? "" : "  — " + extra}`);
  c ? pass++ : fail++;
};
const ROOT = fileURLToPath(new URL("..", import.meta.url));
const sw = readFileSync(join(ROOT, "sw.js"), "utf8");
const list = [...sw.slice(sw.indexOf("const PRECACHE = ["), sw.indexOf("];", sw.indexOf("const PRECACHE = ["))).matchAll(/"([^"]+)"/g)].map(
  (m) => m[1],
);

const shellFiles = [
  ...readdirSync(join(ROOT, "js")).map((f) => "js/" + f),
  ...readdirSync(join(ROOT, "css")).map((f) => "css/" + f),
].filter((f) => /\.(js|mjs|css)$/.test(f));
const missing = shellFiles.filter((f) => !list.includes(f));
ok(missing.length === 0, "every script and stylesheet of the shell is precached", missing.join(", "));

const tracked = new Set(execFileSync("git", ["ls-files", "."], { cwd: ROOT, encoding: "utf8" }).split("\n").filter(Boolean));
const notInClone = list.filter((p) => p !== "." && !tracked.has(p));
ok(notInClone.length === 0, "every precached file exists in a fresh clone (nothing generated or untracked)", notInClone.join(", "));
ok(
  list.every((p) => p === "." || existsSync(join(ROOT, p))) && new Set(list).size === list.length,
  "every entry exists on disk, none twice",
);
ok(!list.some((p) => p.startsWith("apps/")), "installed apps are not in the precache list");

ok(
  /const SHELL = "pai-shell-" \+ SHELL_VERSION/.test(sw) && /const APPS = "pai-apps"/.test(sw) && /const BLOBS = "pai-blobs"/.test(sw),
  "three caches: the shell (versioned), app bundles, blobs",
);
ok(
  /\.filter\(\(k\) => !keep\.has\(k\) && \/\^pai-\(os\|shell\)-\/\.test\(k\)\)/.test(sw),
  "a new shell version deletes only older shell caches — app bundles and blobs stay",
);
ok(!sw.includes("addAll("), "the install does not depend on every file being fetchable (no addAll)");
ok(/trim\(BLOBS, BLOBS_MAX\)/.test(sw) && /trim\(APPS, APPS_MAX\)/.test(sw), "the blob and app caches are capped");
ok(!/8790/.test(sw), "the orchestrator is not recognised by a hardcoded port");
console.log(`${pass}/${pass + fail} checks passed`);
process.exit(fail ? 1 : 0);
