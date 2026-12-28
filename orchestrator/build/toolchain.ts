// The toolchain steps: compile a worktree (Rust or JavaScript) to a component, check that it imports only what its
// capabilities allow, transpile it for the browser, and fuzz it in the test host.
// Moved out of pipeline.mjs verbatim (AUDIT.md Phase 4).
import { cpSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync, rmSync, existsSync } from "node:fs";
import { dirname, join, sep } from "node:path";
import { tmpdir } from "node:os";
import { log } from "../lib/log.ts";
import { t, HOST_TEST, run, runCaged } from "../build/env.ts";
import { isJsWorktree, rustSourceProblem, templateOfWorktree, worktreeCargoToml } from "../build/worktree.ts";
import { cargoHome } from "../build/sandbox.mjs";
import { allowedImports, canonImport } from "../runtime/capabilities.mjs";
import { REPO } from "../config/paths.ts";
import { JS_APP_FILES, checkJsSource, importedInterfaces, packageJsApp } from "../runtime/js-engine/package-app.ts";
import { parseManifestCaps } from "../runtime/capabilities.mjs";
import { deriveSmokeScript, runPlaytest } from "../runtime/playtest.mjs";
import {
  buildGraphicsWorktree,
  fuzzGraphicsPackage,
  graphicsWebFolder,
  isGraphicsDir,
  isGraphicsPackage,
  verifyGraphicsCaps,
} from "./graphics-build.ts";
import { GRAPHICS_ENTRY } from "./graphics-tier.ts";
import { bundleJsSource } from "./js-source.ts";

/** Package a JavaScript app for the JS runtime (runtime/js-engine): check that the source parses and imports
 *  only pai:os interfaces, then write the loader holding that source, plus the engine. `wasm` names the
 *  packaged entry (an app.js, not a wasm file): the steps below tell the two kinds apart by it. Nothing of the
 *  app runs here. */
export const buildJsWorktree = async (dir: any, targetDir: any) => {
  // Inside the worktree, like the build's other outputs (web/): the target folder is the Rust compiler's cache.
  const out = join(dir, ".js-package");
  const entry = join(out, "app.js");
  // One file, or the app's files under src/ joined into one (build/js-source.ts): what is checked below, and
  // packaged, is that one text.
  const joined = await bundleJsSource(dir);
  if (!joined.ok) return { ok: false, wasm: entry, log: joined.log };
  const src = joined.source;
  const why = await checkJsSource(src);
  if (why) return { ok: false, wasm: entry, log: why };
  rmSync(out, { recursive: true, force: true });
  packageJsApp(src, out);
  writeFileSync(join(out, "imports.json"), JSON.stringify(importedInterfaces(src)));
  return { ok: true, wasm: entry, log: "" };
};

/** Is this build artifact a packaged JavaScript app (runtime/js-engine) rather than a WebAssembly component? */
const isJsPackage = (artifact: any) => String(artifact).endsWith(".js");

const warmed = new Map<string, Promise<void>>();
/**
 * Have the crates a template needs in the cargo home, so that the caged compile, which has no network, finds
 * them. The download runs as the OS itself with the network on, and is safe to: it works on a throwaway COPY
 * of the OS's own template (its Cargo.toml and its lock file, never anything an agent wrote), and fetching
 * runs no code. Once per template and process. A failure is not an error here: the compile then says what is
 * missing.
 *
 * Without this, a machine whose cargo home was never filled could build no Rust app at all once the compile
 * went offline: found in the Docker image on 2026-12-19, where only the smallest template had been built.
 */
export const warmCrates = (template: string, templatesDir: string = join(REPO, "template")): Promise<void> => {
  const key = `${templatesDir}\0${template}`;
  let p = warmed.get(key);
  if (!p) {
    p = (async () => {
      const copy = mkdtempSync(join(tmpdir(), "pai-crates-"));
      try {
        cpSync(join(templatesDir, template), copy, {
          recursive: true,
          filter: (src) => !src.includes(`${sep}target${sep}`) && !src.endsWith(`${sep}target`),
        });
        const cargo = join(copy, "Cargo.toml");
        writeFileSync(cargo, worktreeCargoToml(readFileSync(cargo, "utf8")));
        const r = await run("cargo", ["fetch"], copy);
        if (!r.ok) log.warn("build", `could not fetch the crates of template "${template}": ${String(r.stderr).slice(-200)}`);
      } catch (e) {
        log.warn("build", `could not fetch the crates of template "${template}"`, e);
      } finally {
        rmSync(copy, { recursive: true, force: true });
      }
    })();
    warmed.set(key, p);
  }
  return p;
};

/**
 * Compile a worktree. A Rust one is compiled IN THE CAGE with the network off (build/env.ts `runCaged`): what
 * it compiles was written by a build agent, and a compiler does what its input says: it reads the files the
 * source includes and runs the build script it finds. It is refused first when the worktree holds anything
 * that steers the build (rustSourceProblem); the reason goes back to the agent as the build's error.
 *
 * The crates come from the cargo home, shown as a layer whose writes vanish; nothing is fetched in the cage.
 * So before it, the OS fetches what the worktree's template needs (warmCrates), and puts the template's own
 * lock file in the worktree: the agent's cargo may have written one that names versions the cargo home does
 * not hold.
 */
export const buildWorktree = async (dir: any, targetDir: any) => {
  if (isGraphicsDir(dir)) return buildGraphicsWorktree(dir); // a graphics app is checked, not compiled
  if (isJsWorktree(dir)) return buildJsWorktree(dir, targetDir);
  const wasm = join(targetDir, "wasm32-wasip1", "release", "app.wasm");
  const why = rustSourceProblem(dir);
  if (why) return { ok: false, wasm, log: why };
  const template = templateOfWorktree(dir);
  if (template) {
    const lock = join(REPO, "template", template, "Cargo.lock");
    if (existsSync(lock)) {
      rmSync(join(dir, "Cargo.lock"), { force: true }); // whatever it is (a link too): replaced by the OS's own
      cpSync(lock, join(dir, "Cargo.lock"));
    }
    await warmCrates(template);
  }
  mkdirSync(targetDir, { recursive: true });
  const r = await runCaged("cargo", ["component", "build", "--release"], dir, {
    env: { CARGO_TARGET_DIR: targetDir, CARGO_NET_OFFLINE: "true" },
    rw: [targetDir],
    overlay: [cargoHome()],
  });
  return { ok: r.ok && existsSync(wasm), wasm, log: (r.stderr + r.stdout).slice(-2000) };
};

/** A human-useful error line from a cargo/rustc log — the actual `error[Exxxx]: <msg>` / `error: <msg>`
 *  diagnostics (the actionable part), NOT the trailing "Some errors have detailed explanations" /
 *  "could not compile" footer that a blind log.slice(-N) grabs (and cuts mid-word). Falls back to the
 *  trimmed tail when no structured error line exists. Pure + exported (tested). */
export const cargoErrorSummary = (log: any, max = 240) => {
  const lines = String(log || "")
    .split("\n")
    .map((l) => l.trim());
  const clip = (s: any) => (s.length > max ? s.slice(0, max).replace(/\s+\S*$/, "") + "…" : s);
  const errs = [];
  for (const l of lines) {
    if (/^error(\[E\d+\])?:/.test(l) && !/^error: aborting/.test(l) && !/^error: could not compile/.test(l)) {
      errs.push(l);
      if (errs.length >= 3) break;
    }
  }
  if (errs.length) return clip(errs.join(" · "));
  // no structured diagnostics (linker/panic/etc.) → last few non-empty lines, not the mid-word tail
  return clip(lines.filter(Boolean).slice(-3).join(" "));
};

/**
 * Run a tool that reads a component an agent wrote (wasm-tools, jco, the test host), in the cage like its compile.
 * The test host EXECUTES the component: a hole in its WebAssembly engine is then a hole into an empty cage, not
 * into the owner's files. It is shown the folder `from` read-only, not the one file, so that a link in it leads
 * nowhere; it may write in `to` only.
 */
const examine = async (cmd: string, args: string[], from: string, to: string[] = []) => {
  const cwd = mkdtempSync(join(tmpdir(), "pai-examine-"));
  try {
    return await runCaged(cmd, args, cwd, { ro: [from], rw: to, overlay: [cargoHome()], timeoutMs: 5 * 60 * 1000 });
  } finally {
    rmSync(cwd, { recursive: true, force: true });
  }
};

/** imports must be a subset of what the granted capabilities allow. */
export const verifyImports = async (wasm: any, caps: any) => {
  if (isGraphicsPackage(wasm)) return verifyGraphicsCaps(caps); // its imports were checked with its source; its grants here
  if (isJsPackage(wasm)) {
    // A packaged JavaScript app: what it imports was read from its source when it was packaged. (At run time
    // the engine's module loader refuses anything the host did not grant, whatever the source says.)
    const imports = (JSON.parse(readFileSync(join(dirname(wasm), "imports.json"), "utf8")) as string[]).map((n) => `pai:os/${n}@0.1.0`);
    const allowed = allowedImports(caps);
    const violations = imports.filter((i) => !allowed.has(i));
    return { ok: violations.length === 0, violations, imports };
  }
  const r = await examine("wasm-tools", ["component", "wit", wasm], dirname(wasm));
  if (!r.ok) return { ok: false, violations: ["wasm-tools failed"], imports: [] };
  // Every import must be a pai:os interface the app was granted: a Rust app links against nothing else (no
  // WASI), so anything else in the list is a violation too.
  const imports = [...r.stdout.matchAll(/import\s+([^;]+);/g)].map((m) => canonImport(m[1].trim())); // a component built under the protocol's old name is judged by the same list
  const allowed = allowedImports(caps);
  const violations = imports.filter((i) => !allowed.has(i));
  return { ok: violations.length === 0, violations, imports };
};

export const transpile = async (wasm: any, outDir: any) => {
  rmSync(outDir, { recursive: true, force: true });
  mkdirSync(outDir, { recursive: true });
  if (isGraphicsPackage(wasm)) return graphicsWebFolder(wasm, outDir);
  if (isJsPackage(wasm)) {
    // Already in the form the runners load: the package's files ARE the web folder.
    for (const f of JS_APP_FILES) cpSync(join(dirname(wasm), f), join(outDir, f));
    return { ok: true, log: "" };
  }
  const r = await examine("jco", ["transpile", wasm, "--instantiation", "async", "--name", "app", "-o", outDir], dirname(wasm), [outDir]);
  return { ok: r.ok, log: (r.stderr + r.stdout).slice(-1000) };
};

/** Fuzz the bundle with host-test; the app must not trap or emit bad schema. */
/** The fault kinds of a host-test report that fail the pre-install fuzz gate. */
export const FUZZ_FAILS = new Set(["trap", "schema_error", "missing_import", "instantiation_error", "limit_error"]);

/**
 * The pre-install check of a packaged JavaScript app, which the Rust test host cannot load: start it in the
 * headless runner, press each control of its first screen once, and fail on a throw, a freeze or a first
 * screen that is not a view. Same report shape as the test host's.
 */
const fuzzJsPackage = async (bundleDir: any) => {
  const webDir = join(bundleDir, "web");
  let caps = {};
  let tick = false;
  try {
    const manifest = readFileSync(join(bundleDir, "manifest.toml"), "utf8");
    caps = parseManifestCaps(manifest);
    tick = /^\s*tick\s*=\s*true/m.test(manifest);
  } catch {
    /* no manifest beside the bundle: run it with no capabilities */
  }
  const smoke = await deriveSmokeScript({ webDir, caps, tickEnabled: tick });
  if (smoke.crashed) return { ok: false, faults: ["trap"], bad: ["trap"], log: String(smoke.crashed).slice(0, 500) };
  const run1: any = await runPlaytest({ webDir, caps, script: smoke.script || [] });
  if (run1.error)
    return { ok: false, faults: ["instantiation_error"], bad: ["instantiation_error"], log: String(run1.error).slice(0, 500) };
  if (run1.panic || run1.timedOut)
    return { ok: false, faults: ["trap"], bad: ["trap"], log: String(run1.panic || "the app did not finish in time").slice(0, 500) };
  let shown = false;
  try {
    const doc = JSON.parse(run1.view || "null");
    shown = !!doc && typeof (doc.root || doc).t === "string";
  } catch {
    /* not JSON: not a view */
  }
  // A cards or canvas app presents no view tree; only a view app must have shown one.
  const mustShow = /^\s*tier\s*=\s*"view"/m.test(readFileSyncOr(join(bundleDir, "manifest.toml")));
  if (mustShow && !shown)
    return { ok: false, faults: ["schema_error"], bad: ["schema_error"], log: "the app's first screen is not a view document" };
  return { ok: true, faults: [], bad: [] };
};

const readFileSyncOr = (file: string): string => {
  try {
    return readFileSync(file, "utf8");
  } catch {
    return "";
  }
};

export const fuzz = async (bundleDir: any, n = 100) => {
  // A graphics app has no component for the test host to load: it is run once in a browser instead.
  if (!existsSync(join(bundleDir, "app.wasm")) && existsSync(join(bundleDir, "web", GRAPHICS_ENTRY))) return fuzzGraphicsPackage(bundleDir);
  if (!existsSync(join(bundleDir, "app.wasm")) && existsSync(join(bundleDir, "web", "quickjs.wasm"))) return fuzzJsPackage(bundleDir);
  const r = await examine(HOST_TEST, ["fuzz", bundleDir, "--n", String(n)], bundleDir);
  let report = null;
  try {
    report = JSON.parse(r.stdout);
  } catch {
    return { ok: false, reason: "no report", log: r.stderr.slice(-500) };
  }
  // A trap or malformed output is the app's fault. An app that could not be INSTANTIATED was not fuzzed at
  // all — that used to count as a pass (AUDIT.md B14: five interfaces were missing from the test host, so
  // every app using one of them skipped this gate without anyone knowing). Now it fails the gate.
  const bad = (report.faults || []).filter((f: any) => FUZZ_FAILS.has(f));
  return { ok: bad.length === 0, faults: report.faults, bad };
};
