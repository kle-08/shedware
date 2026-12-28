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
// three.js for graphics apps is fetched at every launch. In the versioned shell cache it was gone after each
// shell release, so a graphics app could not be opened offline until it had been opened online again.
ok(
  /const VENDOR = "pai-vendor";/.test(sw) && /new Set\(\[SHELL, APPS, BLOBS, VENDOR\]\)/.test(sw) && !/^pai-(os|shell)-/.test("pai-vendor"),
  "the copy of three.js has a cache of its own, which a shell release does not delete",
);
ok(
  /const isVendor = sameOrigin && url\.pathname\.includes\("\/vendor\/"\);/.test(sw) &&
    /const isShell = sameOrigin && !url\.pathname\.includes\("\/apps\/"\) && !isVendor;/.test(sw) &&
    /isVendor \? VENDOR/.test(sw),
  "…and is served from it first (not network-first like the shell's own files)",
);
const launchJs = readFileSync(join(ROOT, "js", "graphics", "launch.js"), "utf8");
ok(
  /\?v=\$\{THREE_VERSION\}/.test(launchJs),
  "each of its files is asked for with the three.js version in the address, so a kept copy cannot be stale",
);
// Safari ends an event stream that a service worker answers: the browser window never connected there and no
// event arrived live. The worker is run here with stand-ins, and asked what it does with each request.
const handlers = {};
const self = { addEventListener: (type, fn) => (handlers[type] = fn), location: new URL("https://os.example/") };
new Function("self", "caches", "fetch", sw)(self, { match: async () => null }, () => new Promise(() => {}));
const answers = (url, accept) => {
  let taken = false;
  handlers.fetch({
    request: { method: "GET", url, headers: new Headers({ accept }) },
    respondWith: () => (taken = true),
  });
  return taken;
};
ok(
  !answers("https://os.example:8790/events", "text/event-stream") &&
    !answers("https://os.example:8790/browser/stream?scale=2", "text/event-stream"),
  "an event stream is left to the browser (Safari ends one that a service worker answers)",
);
ok(answers("https://os.example:8790/shell/history", "*/*"), "…and the orchestrator's other answers still go through the worker");
console.log(`${pass}/${pass + fail} checks passed`);
process.exit(fail ? 1 : 0);
