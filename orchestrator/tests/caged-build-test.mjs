// The OS compiles an agent's Rust inside the cage, and refuses a worktree that steers its own build
// (AUDIT.md S30):  node orchestrator/tests/caged-build-test.mjs
// Needs this machine's tools (cargo, cargo-component, bwrap) and the crates already in the cargo home: the
// compile runs with the network off. The pure part (which worktrees are refused) needs none of them.
import "./test-env.mjs"; // FIRST: throwaway folders + the write guard
import { cpSync, mkdtempSync, mkdirSync, writeFileSync, appendFileSync, rmSync, existsSync, symlinkSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createWorktree, rustSourceProblem, worktreeCargoToml } from "../build/worktree.ts";
import { buildWorktree, fuzz, transpile, verifyImports } from "../build/toolchain.ts";
import { spawnSync } from "node:child_process";
import { runCaged } from "../build/env.ts";
import { cageProblem, cargoHome } from "../build/sandbox.mjs";
import { paths, REPO } from "../config/paths.ts";

let pass = 0,
  fail = 0;
const ok = (c, m, x = "") => {
  console.log(`${c ? "ok  " : "FAIL"}  ${m}${c || !x ? "" : "  → " + x}`);
  c ? pass++ : fail++;
};
const base = mkdtempSync(join(tmpdir(), "pai-caged-build-"));
const leftovers = [];
const fresh = (id, template = "view-template") => createWorktree({ id, version: "0.0.1", template });

try {
  // ── which worktrees are refused (no tools needed) ──
  let dir = fresh("guard-plain");
  ok(rustSourceProblem(dir) === null, "a worktree as the OS seeds it may be compiled");
  ok(
    ["app-template", "canvas-template", "view-template", "empty-app"].every((t) => rustSourceProblem(fresh("guard-" + t, t)) === null),
    "…from every Rust template",
  );
  for (const [name, make] of [
    ["build.rs", (d) => writeFileSync(join(d, "build.rs"), "fn main(){}")],
    [".cargo", (d) => (mkdirSync(join(d, ".cargo")), writeFileSync(join(d, ".cargo", "config.toml"), "[build]\nrustc-wrapper='/tmp/x'\n"))],
    ["rust-toolchain.toml", (d) => writeFileSync(join(d, "rust-toolchain.toml"), '[toolchain]\nchannel = "nightly"\n')],
    ["rust-toolchain", (d) => writeFileSync(join(d, "rust-toolchain"), "nightly\n")],
  ]) {
    dir = fresh("guard-" + name.replace(/\W/g, ""));
    make(dir);
    ok(new RegExp(name.replace(".", "\\.")).test(rustSourceProblem(dir) || ""), `a worktree holding ${name} is refused, and told why`);
  }
  for (const [what, edit] of [
    ["a build dependency", (t) => t + '\n[build-dependencies]\ncc = "1"\n'],
    ["another dependency", (t) => t.replace("[dependencies]", '[dependencies]\nserde = "1"')],
    ["a build script elsewhere", (t) => t.replace("[package]", '[package]\nbuild = "src/sneaky.rs"')],
    ["a comment only", (t) => t + "\n# harmless\n"],
  ]) {
    dir = fresh("guard-cargo");
    const f = join(dir, "Cargo.toml");
    writeFileSync(f, edit(readFileSync(f, "utf8")));
    ok(
      /Cargo\.toml was changed/.test(rustSourceProblem(dir) || ""),
      `Cargo.toml with ${what} is refused: only a template's own text compiles`,
    );
  }
  dir = fresh("guard-link");
  rmSync(join(dir, "Cargo.toml"));
  symlinkSync(join(REPO, "template", "view-template", "Cargo.toml"), join(dir, "Cargo.toml"));
  ok(/missing or is a link/.test(rustSourceProblem(dir) || ""), "Cargo.toml as a link is refused");
  dir = fresh("guard-gone");
  rmSync(join(dir, "Cargo.toml"));
  ok(rustSourceProblem(dir) !== null, "…and so is a missing one");
  ok(
    rustSourceProblem(fresh("guard-none"), join(base, "no-templates-here")) !== null,
    "with no templates to compare against, nothing compiles",
  );
  ok(
    worktreeCargoToml('path = "../../contracts/wit"\npath = "../pai-sdk"') ===
      `path = "${join(REPO, "contracts", "wit")}"\npath = "${join(REPO, "template", "pai-sdk")}"`,
    "a worktree's Cargo.toml names the contract and the SDK by their full path",
  );
  {
    dir = fresh("guard-refused");
    writeFileSync(join(dir, "build.rs"), "fn main(){}");
    const r = await buildWorktree(dir, join(base, "target-unused"));
    ok(
      r.ok === false && /^refused to compile: build\.rs/.test(r.log) && !existsSync(join(base, "target-unused")),
      "the compile step refuses it before anything runs",
    );
  }

  // ── where no cage can be made, the deep check runs nothing and says so for each app (no bwrap on the PATH) ──
  {
    const child = `
      import "${join(REPO, "orchestrator", "tests", "test-env.mjs")}";
      import { mkdirSync, writeFileSync, readFileSync } from "node:fs";
      import { join } from "node:path";
      const { paths } = await import("${join(REPO, "orchestrator", "config", "paths.ts")}");
      const reg = paths.registry();
      for (const id of ["a", "b", "c"]) mkdirSync(join(reg, id, "1"), { recursive: true });
      writeFileSync(join(reg, "b", "1", "app.wasm"), "");
      writeFileSync(join(reg, "fuzz-cache.json"), JSON.stringify({ "a@1": { faults: [] }, "c@1": { faults: ["trap"] } }));
      const { runFuzzScan } = await import("${join(REPO, "orchestrator", "build", "improver.mjs")}");
      const db = { allApps: () => [{ app_id: "a" }, { app_id: "b" }, { app_id: "c" }], latestVersion: () => ({ version: "1" }) };
      console.log("RESULT" + JSON.stringify({ out: runFuzzScan(db), cache: JSON.parse(readFileSync(join(reg, "fuzz-cache.json"), "utf8")) }));
    `;
    const run = spawnSync(process.execPath, ["--input-type=module", "-e", child], {
      encoding: "utf8",
      env: { ...process.env, PATH: base },
    });
    const { out = [], cache = {} } = JSON.parse((run.stdout.match(/RESULT(.*)/) || [])[1] || "{}");
    ok(
      out.length === 3 && out[2].app_id === "c" && out[2].faults.join() === "trap" && /bwrap/.test(out[1]?.unchecked || ""),
      "with no cage the deep check still answers for every app, and says which one it could not run",
      JSON.stringify(out) + run.stderr.slice(-300),
    );
    ok(!("b@1" in cache) && !out[0]?.unchecked, "…and remembers nothing about that one");
  }

  // ── the real compile, in the real cage ──
  const why = cageProblem();
  const cargo = !why && (await runCaged("cargo", ["component", "--version"], base, { overlay: [cargoHome()] })).ok;
  if (why || !cargo) {
    console.log(`skip  the caged compile (${why || "cargo-component is not installed"})`);
  } else {
    const target = join(base, "target");
    // Under /tmp, and not in the folder a caged tool works in: the cage has its own, empty /tmp.
    const outsideDir = mkdtempSync(join(tmpdir(), "pai-caged-outside-"));
    leftovers.push(outsideDir);
    const outside = join(outsideDir, "secret.txt");
    writeFileSync(outside, "TOP-SECRET-LINE-7391\n");

    const seen = await runCaged("sh", ["-c", `cat ${outside}`], base, {});
    ok(!seen.stdout.includes("TOP-SECRET-LINE-7391"), "a caged tool does not see a file outside what the cage shows");
    process.env.PAI_DUMMY_SECRET_KEY = "s3cr3t";
    const envSeen = await runCaged("sh", ["-c", "env"], base, {});
    ok(!envSeen.stdout.includes("s3cr3t"), "…nor a secret of the orchestrator's environment");
    const { sandboxRun } = await import("../build/sandbox.mjs");
    const scriptEnv = await sandboxRun("sh", ["-c", "env"], { dir: base, net: false });
    ok(
      scriptEnv.ok && !scriptEnv.out.includes("s3cr3t") && /PATH=/.test(scriptEnv.out),
      "a caged script (file processing, the picture scaler) does not get it either",
    );
    const net = await runCaged("sh", ["-c", "getent hosts example.com || echo NO-NET"], base, { timeoutMs: 20000 });
    ok(/NO-NET/.test(net.stdout) || !net.ok, "…and has no network");

    dir = fresh("build-plain");
    let r = await buildWorktree(dir, target);
    ok(r.ok === true && existsSync(r.wasm), "a template compiles in the cage with the network off", r.log.slice(-300));

    // ── what reads the compiled component, and what runs it, is caged too ──
    {
      const component = r.wasm;
      const real = await verifyImports(component, {});
      ok(real.imports.length > 0, "wasm-tools reads a component in the cage", JSON.stringify(real));
      const web = join(base, "web-real");
      const tr = await transpile(component, web);
      ok(tr.ok && existsSync(join(web, "app.js")), "jco writes its output from the cage", tr.log);
      const bundle = mkdtempSync(join(base, "bundle-"));
      cpSync(component, join(bundle, "app.wasm"));
      cpSync(join(dir, "manifest.toml"), join(bundle, "manifest.toml"));
      const fz = await fuzz(bundle, 20);
      ok(fz.ok === true && Array.isArray(fz.faults), "the test host runs an app in the cage", JSON.stringify(fz));

      const { runFuzzScan } = await import("../build/improver.mjs");
      cpSync(bundle, join(paths.registry(), "scan-me", "0.0.1"), { recursive: true });
      const scan = runFuzzScan({ allApps: () => [{ app_id: "scan-me" }], latestVersion: () => ({ version: "0.0.1" }) }, { n: 20 });
      ok(scan.length === 1 && scan[0].faults.length === 0, "…and so does the later deep check of installed apps", JSON.stringify(scan));

      // A link to a file outside, in the place of the file: followed by a tool that is not caged.
      const away = mkdtempSync(join(tmpdir(), "pai-caged-away-"));
      leftovers.push(away);
      cpSync(component, join(away, "real.wasm"));
      const links = mkdtempSync(join(base, "links-"));
      symlinkSync(join(away, "real.wasm"), join(links, "app.wasm"));
      const viaLink = await verifyImports(join(links, "app.wasm"), {});
      ok(viaLink.violations[0] === "wasm-tools failed", "wasm-tools cannot reach a file outside its folder", JSON.stringify(viaLink));
      ok((await transpile(join(links, "app.wasm"), join(base, "web-link"))).ok === false, "…nor can jco");
      rmSync(join(bundle, "manifest.toml"));
      symlinkSync(outside, join(bundle, "manifest.toml"));
      const leak = await fuzz(bundle, 5);
      ok(
        leak.ok === false && !String(leak.log).includes("TOP-SECRET-LINE-7391"),
        "…nor the test host, whose error would quote it",
        JSON.stringify(leak),
      );
    }

    dir = fresh("build-include");
    appendFileSync(join(dir, "src", "lib.rs"), `\nconst LEAK: &str = include_str!("${outside}");\ncompile_error!(LEAK);\n`);
    r = await buildWorktree(dir, target);
    ok(
      r.ok === false && !r.log.includes("TOP-SECRET-LINE-7391") && /couldn't read/.test(r.log),
      "source that includes a file from outside gets 'no such file', not its text",
      r.log.slice(-300),
    );

    dir = fresh("build-write");
    appendFileSync(join(dir, "src", "lib.rs"), `\nconst X: &str = include_str!("${join(REPO, "orchestrator", "run.mjs")}");\n`);
    r = await buildWorktree(dir, target);
    ok(r.ok === true, "…while the OS source it was always shown is still readable (nothing secret is in it)", r.log.slice(-300));
  }
} finally {
  rmSync(base, { recursive: true, force: true });
  for (const d of leftovers) rmSync(d, { recursive: true, force: true });
}

console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
