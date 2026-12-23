#!/usr/bin/env node
// agent-try — lets the BUILD AGENT run the app it is writing, from inside its cage, and read what happened.
// Before this the agent wrote code and handed it over without ever executing it; logic bugs (a filter that
// drops everything, a handler that never re-renders, a timer that never fires) were found by the owner.
//
//   node <repo>/orchestrator/agent-try.mjs                     smoke: boot, press every control once, tick
//   node <repo>/orchestrator/agent-try.mjs '<json>' | file     scripted (same step vocabulary as flows.json)
//
// json = [steps…]  or  { "steps":[…], "storage":{"key":"utf8 text"}, "mocks":{"net":[{match,status,body}],"ai":[{match,text}]} }
// steps: {click:"visible text"} {fill:"value",placeholder:"…"} {act:"action:id"} {ticks:5}
//        {fire:{source:"env",widget:true}} {net:{match,status,body}} {ai:{match,text}}
//        {expectText:"…"} {expectGone:"…"}
//
// Runs through the SAME playtest driver the pipeline uses (runPlaytest): mocked net/ai, virtual clock, no real
// effects. Rust app → builds + transpiles the real WASM. JS app → packaged for the app runtime and run in it. Real API
// responses recorded by the pipeline's probe (registry/<id>/.netfix.json) are replayed automatically, so a
// net app is tried against REAL response shapes without any network access.
import { paths } from "./config/paths.ts";
import { existsSync, readFileSync, writeFileSync, mkdtempSync, mkdirSync } from "node:fs";
import { join, dirname } from "node:path";
import { tmpdir } from "node:os";
import { fileURLToPath } from "node:url";
import { spawnSync } from "node:child_process";
import { runPlaytest } from "./runtime/playtest.mjs";
import { parseManifestCaps } from "./runtime/capabilities.mjs";
import { parseDataTypes } from "./data/contracts.ts";
import { checkJsSource, packageJsApp } from "./runtime/js-engine/package-app.ts";
import { bundleJsSource } from "./build/js-source.ts";

const HERE = dirname(fileURLToPath(import.meta.url));
const dir = process.cwd();
const die = (m) => {
  console.log("agent-try: " + m);
  process.exit(2);
};

// ---- inputs ----
let spec = {};
const arg = process.argv[2];
if (arg) {
  let raw = arg;
  if (!/^\s*[[{]/.test(arg)) {
    if (!existsSync(arg)) die(`no such script file: ${arg}`);
    raw = readFileSync(arg, "utf8");
  }
  try {
    spec = JSON.parse(raw);
  } catch (e) {
    die("script is not valid JSON: " + e.message);
  }
  if (Array.isArray(spec)) spec = { steps: spec };
}
if (!existsSync(join(dir, "manifest.toml"))) die("run this from the app directory (manifest.toml not found)");
const manifest = readFileSync(join(dir, "manifest.toml"), "utf8");
const caps = parseManifestCaps(manifest);
const appId = (manifest.match(/^\s*id\s*=\s*"([^"]+)"/m) || [])[1] || "";
const tick = /^\s*tick\s*=\s*true/m.test(manifest);

const storage = {};
for (const [k, v] of Object.entries(spec.storage || {}))
  storage[k] = [...Buffer.from(typeof v === "string" ? v : JSON.stringify(v), "utf8")];
const mocks = { net: [...((spec.mocks && spec.mocks.net) || [])], ai: [...((spec.mocks && spec.mocks.ai) || [])] };
// Replay REAL responses the pipeline's probe recorded for this app (after the script's own mocks → those win).
let replayed = 0;
try {
  const fx = JSON.parse(readFileSync(paths.registry(appId, ".netfix.json"), "utf8"));
  for (const [key, e] of Object.entries(fx)) {
    const i = key.indexOf("|");
    const kind = key.slice(0, i),
      what = key.slice(i + 1);
    if (kind === "/net/request" && e.res) {
      // recorded as "GET <url>": the playtest driver matches net::request on the URL
      mocks.net.push({ match: what.replace(/^GET /, ""), status: e.res.status ?? 200, body: e.res.body ?? "" });
      replayed++;
    } else if (kind === "/net/get" && e.res) {
      mocks.net.push({ match: what, status: e.res.status ?? 200, body: e.res.body ?? "" });
      replayed++;
    } else if (kind === "/ai/ask" && e.res) {
      mocks.ai.push({ match: what, text: e.res.text ?? "" });
      replayed++;
    }
  }
} catch {
  /* no recording yet */
}

// ---- prepare the runnable ----
const tmp = mkdtempSync(join(tmpdir(), "agent-try-"));
// The app's declared data types: a commit that does not fit is refused here as on the owner's machine.
const run = { caps, storage, mocks, timeoutMs: 20000, decls: parseDataTypes(manifest).types };
const jsSrc = join(dir, "src", "app.js");
let kind = "Rust → WASM";
if (existsSync(jsSrc) && !existsSync(join(dir, "Cargo.toml"))) {
  // JS: packaged exactly as the build packages it, so the trial runs in the app runtime itself
  // (runtime/js-engine) — the same engine, limits and missing pieces the owner's screen will have.
  // One file, or the app's files under src/ joined into one, as the build joins them (build/js-source.ts).
  const joined = await bundleJsSource(dir);
  if (!joined.ok) die("the app's source cannot be put together:\n" + joined.log);
  const source = joined.source;
  const why = await checkJsSource(source);
  if (why) die("src/app.js cannot be packaged:\n" + why);
  run.webDir = join(tmp, "web");
  packageJsApp(source, run.webDir);
  kind = "JS, in the app runtime";
} else if (existsSync(join(dir, "Cargo.toml"))) {
  const b = spawnSync("cargo", ["component", "build", "--release"], { cwd: dir, encoding: "utf8" });
  if (b.status !== 0) die("cargo component build failed:\n" + String(b.stderr).slice(-1500));
  const target = process.env.CARGO_TARGET_DIR || join(dir, "target");
  const wasm = join(target, "wasm32-wasip1", "release", "app.wasm");
  if (!existsSync(wasm)) die("built wasm not found at " + wasm);
  run.webDir = join(tmp, "web");
  mkdirSync(run.webDir, { recursive: true });
  const t = spawnSync("jco", ["transpile", wasm, "--instantiation", "async", "--name", "app", "-o", run.webDir], { encoding: "utf8" });
  if (t.status !== 0) die("jco transpile failed:\n" + String(t.stderr).slice(-800));
} else die("no src/app.js or Cargo.toml here");

// ---- view readers ----
const parse = (s) => {
  try {
    return JSON.parse(s);
  } catch {
    return null;
  }
};
const textOf = (docStr) => {
  const d = parse(docStr);
  if (!d) return "";
  const out = [];
  const w = (n) => {
    if (!n || typeof n !== "object") return;
    if (n.txt != null) out.push(String(n.txt));
    for (const c of n.ch || []) w(c);
  };
  w(d.root || d);
  return out.join(" ").replace(/\s+/g, " ").trim();
};
const controls = (docStr) => {
  const d = parse(docStr);
  if (!d) return [];
  const out = [],
    seen = new Set();
  const label = (n) => {
    const o = [];
    const w = (x) => {
      if (!x || typeof x !== "object") return;
      if (x.txt != null) o.push(String(x.txt));
      for (const c of x.ch || []) w(c);
    };
    w(n);
    return o.join(" ").replace(/\s+/g, " ").trim().slice(0, 40) || (n.a && n.a["aria-label"]) || "";
  };
  const w = (n) => {
    if (!n || typeof n !== "object") return;
    const a = n.x && n.x.click;
    if (typeof a === "string" && !seen.has(a)) {
      seen.add(a);
      out.push({ act: a, label: label(n) });
    }
    for (const c of n.ch || []) w(c);
  };
  w(d.root || d);
  return out;
};

// ---- script (or a derived smoke) ----
let steps = spec.steps;
let smoke = false;
if (!steps) {
  smoke = true;
  const r0 = await runPlaytest({ ...run, script: [] });
  if (r0.panic) {
    console.log("BOOT FAILED (init threw / did not load):\n" + r0.panic);
    process.exit(1);
  }
  const perFam = {};
  const picked = controls(r0.view)
    .filter((c) => {
      const fam = c.act.split(":")[0];
      perFam[fam] = (perFam[fam] || 0) + 1;
      return perFam[fam] <= 3;
    })
    .slice(0, 10);
  steps = [];
  for (const c of picked) steps.push({ act: c.act, _label: c.label });
  steps.push({ ticks: 6 });
}

const res = await runPlaytest({ ...run, script: steps.map(({ _label, ...s }) => s) });

// ---- report ----
const L = [];
L.push(
  `agent-try (${kind}; caps: ${
    Object.keys(caps)
      .filter((k) => caps[k])
      .join(", ") || "none"
  }; ${replayed ? replayed + " recorded real net/ai responses replayed" : "no recorded responses — unmocked net/ai calls return an error"}${smoke ? "; SMOKE: every control pressed once from the first screen" : ""})`,
);
if (res.panic) L.push(`PANIC: ${res.panic}`);
if (res.timedOut) L.push(`TIMED OUT (an event handler hung, or a step never settled)`);
for (const lg of (res.bootLogs || []).slice(0, 6)) L.push(`init log: ${String(lg).slice(0, 200)}`);
let ti = 0;
res.steps.forEach((s, i) => {
  const st = steps[i] || s.step;
  const isDrive = ["act", "click", "tap", "fire", "ticks"].some((k) => k in s.step);
  const isAssert = Object.keys(s.step).some((k) => k.startsWith("expect"));
  const t = isDrive || isAssert ? res.trace[ti++] : null;
  const name = st._label ? `press "${st._label}" (${st.act})` : JSON.stringify(s.step);
  let line = `${String(i + 1).padStart(2)}. ${name}`;
  if (isAssert) line += s.pass ? "  → PASS" : `  → FAIL (${s.detail || ""})`;
  else if (!s.pass) line += `  → FAILED: ${s.detail || ""}`;
  L.push(line);
  if (t && isDrive) {
    if (t.threw) L.push(`      THREW: ${t.threw}`);
    if (t.opens != null)
      L.push(
        `      the OS opens this app's window${t.opens ? `, which then receives ${JSON.stringify({ source: "open", item: t.opens }).slice(0, 400)}` : ""} (test the window with {"fire":{"source":"env","widget":false}} then {"fire":{"source":"open","item":"…"}})`,
      );
    for (const lg of (t.logs || []).slice(0, 4)) L.push(`      log: ${String(lg).slice(0, 200)}`);
    if ((t.commits || []).length) L.push(`      data commits: ${t.commits.map((c) => c.kind + ":" + c.type).join(", ")}`);
    L.push(`      screen: "${String(t.view || "").slice(0, 200)}"`);
  }
});
L.push(`final screen: "${textOf(res.view).slice(0, 600)}"`);
const ctl = controls(res.view);
if (ctl.length)
  L.push(
    `controls on screen: ${ctl
      .slice(0, 14)
      .map((c) => `"${c.label}"`)
      .join(", ")}`,
  );
const calls = res.netCalls || [];
if (calls.length) {
  L.push(`net requests (${calls.length}):`);
  for (const u of [...new Set(calls)].slice(0, 12))
    L.push(`  ${mocks.net.some((m) => String(u).includes(m.match)) ? "answered " : "NO MOCK  "} ${String(u).slice(0, 180)}`);
  if (calls.some((u) => !mocks.net.some((m) => String(u).includes(m.match))))
    L.push(`  (add {"net":{"match":"<part of url>","status":200,"body":"<json text>"}} steps to answer the NO MOCK ones)`);
}
if (tick === false && steps.some((s) => "ticks" in s))
  L.push(`note: manifest has no tick = true — a windowed app only receives timer ticks with it (widgets always do)`);
L.push(res.ok ? "RESULT: ran clean (no panic, no throw, all asserts passed)" : "RESULT: PROBLEMS — see above");
console.log(L.join("\n"));
process.exit(res.ok ? 0 : 1);
