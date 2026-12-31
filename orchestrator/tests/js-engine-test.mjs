// The JavaScript app runtime (runtime/js-engine): an app's source runs inside a small engine and reaches only
// the interfaces it was granted. Checked both directly and through the real headless runner (playtest worker),
// which loads a packaged app exactly as the shell and the schedule worker do.
// Run: node orchestrator/tests/js-engine-test.mjs
import "./test-env.mjs"; // FIRST: throwaway folders + the write guard
import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync, mkdirSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { packageJsApp, checkJsSource, importedInterfaces, refreshOldJsBundle, JS_APP_FILES } from "../runtime/js-engine/package-app.ts";
import { runPlaytest } from "../runtime/playtest.mjs";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";

let pass = 0,
  fail = 0;
const ok = (c, m, extra = "") => {
  console.log(`${c ? "ok  " : "FAIL"}  ${m}${c || !extra ? "" : "  — " + extra}`);
  c ? pass++ : fail++;
};
const dir = mkdtempSync(join(tmpdir(), "pai-js-engine-test-"));
let n = 0;
/** Package a source and start it with the given interfaces. */
const start = async (source, imports) => {
  const web = join(dir, `app${n++}`, "web");
  packageJsApp(source, web);
  const mod = await import(pathToFileURL(join(web, "app.js")).href);
  return mod.instantiate((name) => WebAssembly.compile(readFileSync(join(web, name))), imports);
};
const failure = async (f) => {
  try {
    await f();
    return "";
  } catch (e) {
    return String((e && e.message) || e);
  }
};

const COUNTER = `
import { present } from 'pai:os/view@0.1.0';
import { get, put } from 'pai:os/storage@0.1.0';
const enc = new TextEncoder(), dec = new TextDecoder();
let st = { n: 0, note: "" };
const render = () => present(JSON.stringify({ root: { t: "div", ch: [{ t: "h1", txt: "Count: " + st.n }, { t: "p", txt: st.note }, { t: "button", txt: "+1", x: { click: "inc" } }] } }));
export function init() { const b = get("s"); if (b) st = JSON.parse(dec.decode(b)); render(); }
export function onEvent(ev) { const e = JSON.parse(ev); if (e.action === "inc") st.n++; if (e.action === "note") st.note = e.values.note; put("s", enc.encode(JSON.stringify(st))); render(); }
`;

try {
  // ── the checked-in loader is the one bridge.mjs produces ──
  const gen = spawnSync(process.execPath, [fileURLToPath(new URL("../runtime/js-engine/build-loader.mjs", import.meta.url)), "--check"], {
    encoding: "utf8",
  });
  ok(
    gen.status === 0,
    "app-loader.js and quickjs.wasm are what build-loader.mjs produces from bridge.mjs",
    (gen.stdout + gen.stderr).trim().slice(0, 200),
  );
  // The engine file is in the repository: a clone that never ran build-loader.mjs (the Docker image installs no
  // development modules, so it cannot) has it. Where this is not a git checkout there is nothing to ask.
  const here = fileURLToPath(new URL("../runtime/js-engine/", import.meta.url));
  const inGit = spawnSync("git", ["rev-parse", "--is-inside-work-tree"], { cwd: here, encoding: "utf8" }).status === 0;
  const tracked = spawnSync("git", ["ls-files", "--error-unmatch", "quickjs.wasm"], { cwd: here, encoding: "utf8" });
  ok(
    !inGit || tracked.status === 0,
    "quickjs.wasm is a file of the repository, not one a clone has to make",
    tracked.stderr.trim().slice(0, 160),
  );

  // ── packaging ──
  const web = join(dir, "pkg", "web");
  packageJsApp(COUNTER, web);
  const appJs = readFileSync(join(web, "app.js"), "utf8");
  ok(
    JS_APP_FILES.every((f) => statSync(join(web, f)).size > 0) &&
      appJs.includes(JSON.stringify(COUNTER)) &&
      !appJs.includes("%%PAI_APP_SOURCE%%"),
    "a packaged app is the loader holding the app's source, plus the engine",
  );
  ok(/getCoreModule\(["']quickjs\.wasm["']\)/.test(appJs), "the loader names the engine file where the shell looks for it");
  const size = JS_APP_FILES.reduce((s, f) => s + statSync(join(web, f)).size, 0);
  ok(size < 1024 * 1024, "the whole package is under 1 MB", `${size} bytes`);
  ok(!/["']wasi:[a-z]+\//.test(appJs), "it needs no WASI from the host");

  // ── the app runs and reaches what it was granted ──
  const mem = new Map();
  const docs = [];
  const granted = {
    "pai:os/view": { present: (d) => void docs.push(JSON.parse(d)) },
    "pai:os/storage": { get: (k) => mem.get(k), put: (k, v) => void mem.set(k, v) },
  };
  let app = await start(COUNTER, granted);
  app.init();
  app.onEvent(JSON.stringify({ source: "view", action: "inc" }));
  app.onEvent(JSON.stringify({ source: "view", action: "note", values: { note: "Xin chào — 你好 🚀" } }));
  ok(
    docs.length === 3 && docs.at(-1).root.ch[0].txt === "Count: 1",
    "init and events run, and each one presents a view",
    JSON.stringify(docs.at(-1)),
  );
  const stored = mem.get("s");
  ok(
    stored instanceof Uint8Array && JSON.parse(Buffer.from(stored).toString("utf8")).note === "Xin chào — 你好 🚀",
    "storage gets real bytes: the text is UTF-8, as the host expects",
  );
  docs.length = 0;
  app = await start(COUNTER, granted);
  app.init();
  ok(
    docs[0]?.root.ch[0].txt === "Count: 1" && docs[0].root.ch[1].txt === "Xin chào — 你好 🚀",
    "a second start reads the stored bytes back",
  );

  // ── what it was NOT granted ──
  const NET = `import { present } from 'pai:os/view@0.1.0';\nimport { get } from 'pai:os/net@0.1.0';\nexport function init() { get("https://example.com"); }\nexport function onEvent() {}`;
  let why = await failure(() => start(NET, granted));
  ok(/pai:os\/net is not granted/.test(why), "importing an interface that was not granted stops the app at load, naming it", why);
  why = await failure(() => start(`import x from 'node:fs';\nexport function onEvent() {}`, granted));
  ok(/imports only pai:os interfaces/.test(why), "nothing but pai:os can be imported", why);
  const SNEAK = `export function init() { globalThis.__pai_call("net", "get", JSON.stringify(["https://example.com"])); }\nexport function onEvent() {}`;
  app = await start(SNEAK, granted);
  why = await failure(() => app.init());
  ok(/pai:os\/net\.get is not available/.test(why), "calling the host by hand reaches no interface that was not granted", why);
  const AMBIENT = `import { present } from 'pai:os/view@0.1.0';\nexport function init() { present(JSON.stringify([typeof fetch, typeof XMLHttpRequest, typeof WebSocket, typeof document, typeof window, typeof process, typeof require, typeof importScripts])); }\nexport function onEvent() {}`;
  docs.length = 0;
  app = await start(AMBIENT, { "pai:os/view": { present: (d) => void docs.push(JSON.parse(d)) } });
  app.init();
  ok(
    docs[0].every((t) => t === "undefined"),
    "inside the engine there is no network, no page and no Node",
    JSON.stringify(docs[0]),
  );

  // ── the shapes that cross the boundary ──
  const SHAPES = `
import { present } from 'pai:os/view@0.1.0';
import { listKeys, delete as del, get } from 'pai:os/storage@0.1.0';
export function init() {
  const page = listKeys("a", undefined, 10);
  del("a1");
  let refused = "";
  try { get("too-long"); } catch (e) { refused = e.message; }
  present(JSON.stringify({ page, missing: get("nope") === undefined, refused }));
}
export function onEvent() {}`;
  docs.length = 0;
  const seen = [];
  app = await start(SHAPES, {
    "pai:os/view": { present: (d) => void docs.push(JSON.parse(d)) },
    "pai:os/storage": {
      get: (k) => (k === "too-long" ? { tag: "err", val: "key too long" } : undefined),
      delete: (k) => void seen.push(["delete", k]),
      "list-keys": () => ({ keys: [] }),
      listKeys: (prefix, cursor, limit) => (seen.push(["listKeys", prefix, cursor, limit]), { keys: ["a1", "a2"], cursor: undefined }),
    },
  });
  app.init();
  ok(
    JSON.stringify(seen) ===
      JSON.stringify([
        ["listKeys", "a", null, 10],
        ["delete", "a1"],
      ]) && seen[0][2] === undefined,
    "arguments arrive as given: an omitted one as undefined, a number as a number, and `delete` by its own name",
    JSON.stringify(seen),
  );
  ok(
    JSON.stringify(docs[0]) === JSON.stringify({ page: { keys: ["a1", "a2"] }, missing: true, refused: "key too long" }),
    "a record comes back as an object, nothing as undefined, and a refusal as an exception",
    JSON.stringify(docs[0]),
  );

  // ── a bad app does not take the host with it ──
  const present = { "pai:os/view": { present: () => {} } };
  app = await start(`export function init() {}\nexport function onEvent() { for (;;) {} }`, present);
  let t0 = Date.now();
  why = await failure(() => app.onEvent("{}"));
  ok(/interrupted/i.test(why) && Date.now() - t0 < 15000, "a loop that never ends is stopped", `${why} after ${Date.now() - t0} ms`);
  app = await start(
    `const keep = [];\nexport function init() {}\nexport function onEvent() { for (;;) keep.push(new Uint8Array(1 << 20)); }`,
    present,
  );
  t0 = Date.now();
  why = await failure(() => app.onEvent("{}"));
  ok(/memory|interrupted/i.test(why), "an app that keeps taking memory is stopped at the engine's limit", why.slice(0, 80));
  app = await start(
    `export function init() {}\nexport function onEvent(e) { if (e === "boom") throw new TypeError("bad input"); }`,
    present,
  );
  why = await failure(() => app.onEvent("boom"));
  ok(
    /TypeError: bad input/.test(why) && /app\.js/.test(why),
    "a throw reaches the host with its message and where it happened",
    why.slice(0, 120),
  );
  ok((await failure(() => app.onEvent("fine"))) === "", "…and the app still answers the next event");
  const ASYNC = `import { present } from 'pai:os/view@0.1.0';\nexport async function init() { await null; present("\\"later\\""); setTimeout(() => present("\\"never\\""), 0); }\nexport function onEvent() {}`;
  docs.length = 0;
  app = await start(ASYNC, { "pai:os/view": { present: (d) => void docs.push(JSON.parse(d)) } });
  app.init();
  ok(JSON.stringify(docs) === '["later"]', "an async function finishes before the call returns; a timer never fires", JSON.stringify(docs));

  // ── numbers, money, dates and times, as an app shows them ──
  // The engine has no Intl of its own: without the runtime's, toLocaleString() prints 1234567.891 in every
  // locale and no error says so. Each expected value is what Node's own Intl gives for the same call.
  const FORMATS = [
    [`(1234567.891).toLocaleString()`, "1,234,567.891"],
    [`(1234567.891).toLocaleString("en-US")`, "1,234,567.891"],
    [`(1234567.891).toLocaleString("vi-VN")`, "1.234.567,891"],
    [`(0.5).toLocaleString("en-US")`, "0.5"],
    [`(1200).toLocaleString("en-US", { minimumFractionDigits: 2 })`, "1,200.00"],
    [`new Intl.NumberFormat("en-US", { style: "currency", currency: "USD" }).format(4280)`, "$4,280.00"],
    [`new Intl.NumberFormat("vi-VN", { style: "currency", currency: "VND" }).format(1250000)`, "1.250.000\u00a0₫"],
    [`new Intl.NumberFormat("en-US", { style: "currency", currency: "USD" }).format(-3.5)`, "-$3.50"],
    [`new Intl.NumberFormat("en-US", { style: "currency", currency: "EUR" }).format(12.5)`, "€12.50"],
    [`new Intl.NumberFormat("en-US", { style: "currency", currency: "USD", maximumFractionDigits: 0 }).format(4280.6)`, "$4,281"],
    [`new Intl.NumberFormat("en", { style: "percent" }).format(0.256)`, "26%"],
    [`new Intl.NumberFormat("en", { notation: "compact" }).format(15300)`, "15K"],
    [`new Intl.NumberFormat("en", { notation: "compact" }).format(1234567)`, "1.2M"],
    [`new Intl.NumberFormat("en", { maximumFractionDigits: 1 }).format(3.14159)`, "3.1"],
    [`(-0.001).toLocaleString("en", { maximumFractionDigits: 1 })`, "-0"],
    [`(1e6).toLocaleString("de-DE")`, "1.000.000"],
    [`d.toLocaleDateString("en-US", { weekday: "short", month: "short", day: "numeric", year: "numeric" })`, "Sun, Jan 17, 2027"],
    [`d.toLocaleDateString("en-US")`, "1/17/2027"],
    [`d.toLocaleDateString("vi-VN")`, "17/1/2027"],
    [`d.toLocaleDateString("vi-VN", { weekday: "long", day: "numeric", month: "long" })`, "Chủ Nhật, 17 tháng 1"],
    [`d.toLocaleDateString("en-US", { weekday: "long", month: "long", day: "numeric" })`, "Sunday, January 17"],
    [`d.toLocaleTimeString("en-US", { hour: "numeric", minute: "2-digit" })`, "9:05 AM"],
    [`d.toLocaleTimeString("en-US")`, "9:05:07 AM"],
    [`d.toLocaleTimeString("vi-VN")`, "09:05:07"],
    [`d.toLocaleString("en-US")`, "1/17/2027, 9:05:07 AM"],
    [`new Intl.DateTimeFormat("en-US", { month: "long", year: "numeric" }).format(d)`, "January 2027"],
    [`new Intl.DateTimeFormat("en-GB", { dateStyle: "medium", timeStyle: "short" }).format(d)`, "17 Jan 2027, 09:05"],
    [`d.toLocaleDateString("en-US", { month: "short", day: "numeric" })`, "Jan 17"],
    [`d.toLocaleDateString("en-GB")`, "17/01/2027"],
    [`d.toLocaleTimeString("en-US", { hour: "2-digit", minute: "2-digit", hour12: false })`, "09:05"],
    [`new Intl.DateTimeFormat("en-US", { weekday: "long" }).format(d)`, "Sunday"],
    [`new Intl.DateTimeFormat("en-US", { dateStyle: "full" }).format(d)`, "Sunday, January 17, 2027"],
    [`d.toLocaleDateString(undefined, { month: "short", day: "numeric", year: "numeric" })`, "Jan 17, 2027"],
    [`e.toLocaleTimeString("en-US", { hour: "numeric", minute: "2-digit" })`, "3:30 PM"],
    [`new Intl.DateTimeFormat("vi-VN", { dateStyle: "medium" }).format(d)`, "17 thg 1, 2027"],
  ];
  const FMT = `import { present } from 'pai:os/view@0.1.0';
export function init() { const d = new Date(2027, 0, 17, 9, 5, 7), e = new Date(2027, 0, 17, 15, 30, 0); const r = [];
${FORMATS.map(([c]) => `try { r.push(String(${c})); } catch (x) { r.push("THROWS " + x.message); }`).join("\n")}
present(JSON.stringify(r)); }
export function onEvent() {}`;
  docs.length = 0;
  app = await start(FMT, { "pai:os/view": { present: (d) => void docs.push(JSON.parse(d)) } });
  app.init();
  const wrong = FORMATS.map(([c, want], i) =>
    docs[0][i] === want ? null : `${c} gave ${JSON.stringify(docs[0][i])}, not ${JSON.stringify(want)}`,
  ).filter(Boolean);
  ok(
    wrong.length === 0,
    `${FORMATS.length} common ways to show a number, an amount, a date or a time give what Node gives (English and Vietnamese)`,
    wrong.slice(0, 3).join(" · "),
  );
  const MISSING = `import { present } from 'pai:os/view@0.1.0';\nexport function init() { let why = ""; try { new Intl.RelativeTimeFormat("en"); } catch (e) { why = e.message; } present(JSON.stringify(why)); }\nexport function onEvent() {}`;
  docs.length = 0;
  app = await start(MISSING, { "pai:os/view": { present: (d) => void docs.push(JSON.parse(d)) } });
  app.init();
  ok(
    /not a constructor|not a function/.test(docs[0]),
    "a part of Intl the runtime does not have fails loudly, not with a wrong answer",
    docs[0],
  );

  // ── the check before packaging ──
  ok((await checkJsSource(COUNTER)) === "", "a good source passes the check");
  why = await checkJsSource(`export function onEvent() { let x = ; }`);
  ok(
    /SyntaxError/.test(why) && /app\.js:1/.test(why),
    "a syntax error is reported with its line, without running anything",
    why.slice(0, 100),
  );
  ok(/must export onEvent/.test(await checkJsSource(`export function init() {}`)), "a source without onEvent is refused");
  ok(
    /imports "lodash"/.test(await checkJsSource(`import _ from "lodash";\nexport function onEvent() {}`)),
    "an import that is not a pai:os interface is refused",
  );
  ok(
    JSON.stringify(importedInterfaces(COUNTER + `\nimport { ask } from "khoa:os/ai@0.1.0";`)) === '["view","storage","ai"]',
    "the interfaces a source imports are listed, under either protocol name",
  );

  // ── through the real headless runner, as the schedule worker and the playtest load it ──
  const bundle = join(dir, "bundle");
  mkdirSync(join(bundle, "web"), { recursive: true });
  writeFileSync(join(bundle, "manifest.toml"), `id = "counter"\ntier = "view"\nlang = "js"\n[capabilities]\nstorage = "own"\n`);
  packageJsApp(COUNTER, join(bundle, "web"));
  const run = await runPlaytest({
    webDir: join(bundle, "web"),
    caps: { storage: "own" },
    script: [{ expectText: "Count: 0" }, { click: "+1" }, { click: "+1" }, { expectText: "Count: 2" }],
  });
  ok(
    run.ok && !run.panic && run.steps.every((s) => s.pass),
    "the playtest worker loads the package and drives the app",
    JSON.stringify(run.steps).slice(0, 300) + (run.panic || run.error || ""),
  );

  // ── a home tile that opens its app at an item (docs/view-layer.md): what the headless runner reports ──
  const tileApp = join(dir, "tile");
  mkdirSync(join(tileApp, "web"), { recursive: true });
  packageJsApp(readFileSync(new URL("../../host-web/e2e/fixtures/apps/gate-js/src/app.js", import.meta.url), "utf8"), join(tileApp, "web"));
  const tile = await runPlaytest({
    webDir: join(tileApp, "web"),
    caps: { storage: "own" },
    script: [
      { fire: { source: "env", widget: true, size: "wide", w: 356, h: 172 } },
      { click: "Open item 7" },
      { fire: { source: "env", widget: false } },
      { fire: { source: "open", item: "item-7" } },
      { expectText: "Opened: item-7" },
      { click: "no such text" },
    ],
  });
  const tap = tile.steps[1] || {};
  ok(
    tap.pass && /opens the app at item "item-7"/.test(tap.detail || "") && tile.trace[1]?.opens === "item-7",
    "a click on a tile's open-app node is reported as the OS opening the app at that item",
    JSON.stringify(tap),
  );
  ok(tile.steps[4]?.pass, "the window shows the item it was opened at", JSON.stringify(tile.steps[4]));
  ok(tile.steps[5]?.pass === false, "a click on text that opens nothing still fails", JSON.stringify(tile.steps[5]));

  // ── a version stored before the runtime existed can still be installed again ──
  // Until 2026-12-16 a JavaScript app was stored as a compiled component with an engine of its own; nothing
  // loads that form any more. Going back to such a version packages the source that was kept beside it.
  const oldBundle = join(dir, "stored");
  mkdirSync(join(oldBundle, "src"), { recursive: true });
  mkdirSync(join(oldBundle, "web", "interfaces"), { recursive: true });
  writeFileSync(join(oldBundle, "manifest.toml"), `id = "stored"\ntier = "view"\nlang = "js"\n[capabilities]\nstorage = "own"\n`);
  writeFileSync(join(oldBundle, "src", "app.js"), COUNTER);
  writeFileSync(join(oldBundle, "app.wasm"), "\0asm old component");
  for (const f of ["app.js", "app.d.ts", "app.core.wasm", "app.core2.wasm", "interfaces/x.d.ts"])
    writeFileSync(join(oldBundle, "web", f), "old");
  writeFileSync(join(oldBundle, "web", "flows.json"), `{"flows":[]}`);
  ok(refreshOldJsBundle(oldBundle) === true, "a stored bundle in the old form is packaged again from its kept source");
  const left = readdirSync(join(oldBundle, "web")).sort().join(",");
  ok(
    left === "app.js,flows.json,quickjs.wasm" && !existsSync(join(oldBundle, "app.wasm")),
    "…the old component and its files are gone, the app's flows stay",
    left,
  );
  const again = await runPlaytest({
    webDir: join(oldBundle, "web"),
    caps: { storage: "own" },
    script: [{ click: "+1" }, { expectText: "Count: 1" }],
  });
  ok(
    again.ok && again.steps.every((x) => x.pass),
    "…and it runs",
    JSON.stringify(again.steps).slice(0, 200) + (again.panic || again.error || ""),
  );
  ok(refreshOldJsBundle(oldBundle) === false, "a bundle already packaged for the runtime is left alone");
  const rustBundle = join(dir, "rust-oldBundle");
  mkdirSync(join(rustBundle, "web"), { recursive: true });
  mkdirSync(join(rustBundle, "src"), { recursive: true });
  writeFileSync(join(rustBundle, "src", "lib.rs"), "// rust");
  writeFileSync(join(rustBundle, "web", "app.js"), "transpiled");
  writeFileSync(join(rustBundle, "web", "app.core.wasm"), "core");
  ok(
    refreshOldJsBundle(rustBundle) === false && readFileSync(join(rustBundle, "web", "app.js"), "utf8") === "transpiled",
    "a Rust bundle is left alone",
  );

  // ── the build agent's own trial run (agent-try) uses this runtime, not Node ──
  // It used to run a JS app's source as plain Node code, where Intl, URL and working timers exist: the agent
  // saw its app work and the owner saw it fail.
  const trial = join(dir, "trial");
  mkdirSync(join(trial, "src"), { recursive: true });
  writeFileSync(join(trial, "manifest.toml"), `id = "trial"\ntier = "view"\nlang = "js"\n`);
  writeFileSync(
    join(trial, "src", "app.js"),
    `import { present } from 'pai:os/view@0.1.0';
let n = 0;
const render = () => present(JSON.stringify({ root: { t: "div", ch: [{ t: "p", txt: "has URL: " + (typeof URL !== "undefined") }, { t: "p", txt: "Total " + (n * 1234.5).toLocaleString("en-US", { style: "currency", currency: "USD" }) }, { t: "button", txt: "Add", x: { click: "add" } }] } }));
export function init() { setInterval(() => n++, 1000); render(); }
export function onEvent(j) { if (JSON.parse(j).action === "add") n++; render(); }
`,
  );
  const tried = spawnSync(
    process.execPath,
    [
      fileURLToPath(new URL("../agent-try.mjs", import.meta.url)),
      '[{"click":"Add"},{"click":"Add"},{"expectText":"$2,469.00"},{"expectText":"has URL: false"}]',
    ],
    { cwd: trial, encoding: "utf8" },
  );
  const report = tried.stdout + tried.stderr;
  ok(
    /in the app runtime/.test(report) && /RESULT: ran clean/.test(report),
    "agent-try runs a JS app in the app runtime, and its asserts pass there",
    report.slice(-300),
  );
  ok(/setInterval\(\) does NOT fire/.test(report), "…and tells the agent that a timer it set will never fire");
} finally {
  rmSync(dir, { recursive: true, force: true });
}
console.log(`\n${pass}/${pass + fail} checks passed`);
process.exit(fail ? 1 : 0);
