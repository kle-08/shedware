// Architecture guard — cheap meta-tests that enforce design BOUNDARIES by inspecting the source, so a
// future edit can't silently cross them. Inspired by Octopus-SI-OS's architecture_dependency_guard.
// These would have mechanically caught this project's real incidents (the build agent editing OS core;
// a worker that runs untrusted WASM reaching into trusted state). Run: node orchestrator/tests/architecture-test.mjs
import "./test-env.mjs"; // FIRST: throwaway folders + the write guard
import { readFileSync, readdirSync, existsSync } from "node:fs";
import { join, dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const ORCH = join(dirname(fileURLToPath(import.meta.url)), ".."); // the orchestrator folder
// Source checks must not depend on how the formatter breaks lines.
const flat = (text) => text.replace(/\s+/g, " ");
const read = (f) => {
  try {
    return readFileSync(join(ORCH, f), "utf8");
  } catch {
    return "";
  }
};
const importLines = (src) => (src.match(/^\s*import[^\n]*$/gm) || []).join("\n");

// Transitive closure of LOCAL (./ ../) module imports from a file — follows `import/export … from "…"` and
// `import("…")` recursively. Returns a Set of absolute file paths (the start file included). Lets a boundary
// check see INDIRECT reach (worker → app-imports → db) that a direct-import grep would miss.
const closureOf = (startFile) => {
  const seen = new Set();
  const visit = (f) => {
    if (seen.has(f)) return;
    seen.add(f);
    let src = "";
    try {
      src = readFileSync(f, "utf8");
    } catch {
      return;
    }
    const specs = [];
    for (const m of src.matchAll(/(?:import|export)\b[^;]*?\bfrom\s*["']([^"']+)["']/g)) specs.push(m[1]);
    for (const m of src.matchAll(/\bimport\s*\(\s*["']([^"']+)["']\s*\)/g)) specs.push(m[1]);
    for (const spec of specs) if (spec.startsWith(".")) visit(resolve(dirname(f), spec));
  };
  visit(startFile);
  return seen;
};

let pass = 0,
  fail = 0;
const ok = (name, cond, extra = "") => {
  cond ? pass++ : fail++;
  console.log(`${cond ? "✓" : "✗ FAIL"}  ${name}${cond ? "" : "  " + String(extra).slice(0, 160)}`);
};

// 1) The worker threads that RUN UNTRUSTED WASM must stay blind to trusted state + must not spawn. They get
//    everything via workerData/messages; importing the db, entity store, signing keys, server, pipeline, or
//    the cloud clients would put privileged power in the same thread as the untrusted app.
const WORKERS = ["runtime/sched-worker.mjs", "runtime/playtest-worker.mjs"];
const FORBIDDEN = [
  "db.mjs",
  "entities.mjs",
  "keys.mjs",
  "server.mjs",
  "pipeline.mjs",
  "bucket-client.mjs",
  "bucket-registry.mjs",
  "r2.mjs",
  "sandbox.mjs",
];
for (const w of WORKERS) {
  const imp = importLines(read(w));
  ok(`${w} exists`, read(w).length > 0);
  for (const m of FORBIDDEN) ok(`${w} does not import ${m}`, !imp.includes(m), imp);
  ok(`${w} does not spawn child processes`, !imp.includes("child_process"), imp);
  // TRANSITIVE: the forbidden modules must be absent from the ENTIRE local import closure, not just the
  // direct imports — a worker importing app-imports.mjs which imports db.mjs would otherwise slip through.
  const closure = [...closureOf(join(ORCH, w))].map((f) => f.split("/").pop());
  for (const m of FORBIDDEN) ok(`${w} transitive closure excludes ${m}`, !closure.includes(m), "closure: " + closure.join(","));
}

// 2) The capability mediation surface must stay APP-AGNOSTIC — it mediates every app the same way and must
//    never special-case a concrete app by id (that's "hardcode a specific app into the platform"). Check it
//    against the real installed app ids (hyphenated slugs = unambiguously app-specific, no English-word
//    collisions).
const appImp = read("runtime/app-imports.mjs");
ok("app-imports.mjs exists", appImp.length > 0);
const regDir = join(ORCH, "registry");
const appIds = existsSync(regDir)
  ? readdirSync(regDir, { withFileTypes: true })
      .filter((e) => e.isDirectory() && e.name.includes("-"))
      .map((e) => e.name)
  : [];
if (!appIds.length) console.log("  (no hyphenated app ids in registry — app-agnostic check is vacuous)");
for (const id of appIds) ok(`app-imports.mjs does not hardcode app id "${id}"`, !appImp.includes(`"${id}"`) && !appImp.includes(`'${id}'`));

// 3) The build agent must ALWAYS be OS-sandboxed: runAgentPrompt confines via wrapCommand AND hard-fails
//    (rejects) when bwrap is unavailable — never runs the agent with the orchestrator's full fs access.
const builder = read("build/agent-runner.ts");
ok("builder confines EVERY agent via wrapCommand (pluggable build agent, bwrap is the cage)", builder.includes("wrapCommand(agent.name"));
ok("builder hard-fails (reject) when unsandboxed", /!wrapped\.sandboxed[\s\S]{0,120}reject\(/.test(builder));

// 4) The sandbox itself keeps its guarantees (guard against someone loosening it). Since 2026-12-13 it is an
//    ALLOW-LIST (AUDIT.md S21–S23): never the whole disk, an empty throwaway home, the orchestrator's data and
//    the vault masked out of what is shown, no /run (local sockets). What it does is checked by
//    tests/sandbox-test.mjs, inside a real cage; this only guards the shape of the source.
const sandbox = read("build/sandbox.mjs");
ok("sandbox never shows the whole filesystem", !flat(sandbox).includes('"--ro-bind", "/", "/"'));
ok(
  "sandbox masks the vault and the orchestrator's data",
  sandbox.includes("paths.keyDir()") && sandbox.includes("paths.registry()") && sandbox.includes("dataLocations()"),
);
ok("sandbox gives an empty home", flat(sandbox).includes('a.push("--tmpfs", home)'));
ok("sandbox shows nothing of /run but the resolver", !/"\/run"/.test(sandbox) && sandbox.includes('"/run/systemd/resolve"'));
// A stdio MCP server (third-party code a connector launches) only ever runs in the MCP cage.
{
  const mcpClient = readFileSync(new URL("../integrations/mcp-client.mjs", import.meta.url), "utf8");
  const mcpCageSrc = readFileSync(new URL("../integrations/mcp-cage.mjs", import.meta.url), "utf8");
  ok(
    "MCP client spawns only the caged command line",
    mcpClient.includes("mcpCage(") && mcpClient.includes("spawn(caged.cmd, caged.args") && !mcpClient.includes("process.env"),
  );
  ok("MCP cage does not mount the whole filesystem", !mcpCageSrc.includes('"--ro-bind", "/", "/"'));
  ok("MCP cage cuts host loopback", flat(mcpCageSrc).includes('"--no-map-gw"') && flat(mcpCageSrc).includes('"-T", "none"'));
  ok("MCP cage refuses to run without its tools", mcpCageSrc.includes("refusing to run an MCP server unconfined"));
}
ok(
  "sandbox hides secret files inside what it shows (a crates.io token)",
  sandbox.includes("SECRET_NAMES") && sandbox.includes("credentials.toml"),
);

// AUDIT.md B27 — every test starts with test-env.mjs (throwaway folders + the write guard), so running one
// file on its own cannot touch the live registry, vault or home folder. isolation-test has its own guard.
{
  const fs = await import("node:fs");
  const path = await import("node:path");
  const here = path.dirname(new URL(import.meta.url).pathname);
  const EXEMPT = new Set(["test-env.mjs", "mcp-mock-server.mjs", "isolation-test.mjs"]);
  const late = fs
    .readdirSync(here)
    .filter((f) => f.endsWith(".mjs") && !EXEMPT.has(f))
    .filter((f) => {
      const first = fs.readFileSync(path.join(here, f), "utf8").match(/^import [^\n]*$/m);
      return !first || !first[0].includes("./test-env.mjs");
    });
  ok("every test file's first import is test-env.mjs", late.length === 0, late.join(", "));
}

// AUDIT.md B29 — no raw control bytes in source (a regex written with the bytes themselves instead of \\x escapes
// made grep and editors treat the whole file as binary).
{
  const fs = await import("node:fs");
  const path = await import("node:path");
  const SKIP = new Set(["node_modules", "registry", "workspace", "trash", "backups", "apps", "target", ".git", "prompt-snapshots"]);
  const bad = [];
  const walk = (dir) => {
    for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
      if (e.isDirectory()) {
        if (!SKIP.has(e.name)) walk(path.join(dir, e.name));
      } else if (/\.(ts|mjs|js)$/.test(e.name)) {
        const bytes = fs.readFileSync(path.join(dir, e.name));
        if (bytes.some((b) => b < 9 || b === 11 || b === 12 || (b > 13 && b < 32) || b === 127)) bad.push(path.join(dir, e.name));
      }
    }
  };
  const here = path.dirname(new URL(import.meta.url).pathname);
  walk(path.join(here, ".."));
  walk(path.join(here, "..", "..", "host-web", "js"));
  ok("no source file contains raw control bytes", bad.length === 0, bad.join(", "));
}

// No module names a language as its fallback. The OS language is asked for (osLang / langOf on the server,
// getLang in the shell); the default is written once on each side. A literal fallback is how every app came out
// Vietnamese on an English OS when one caller forgot to pass the language (AUDIT.md B43, B44). A line that must
// name a language code for another reason says why with "lang-ok".
{
  const fs = await import("node:fs");
  const path = await import("node:path");
  const SKIP = new Set([
    "node_modules",
    "registry",
    "workspace",
    "trash",
    "backups",
    "apps",
    "target",
    ".git",
    "prompt-snapshots",
    "tests",
    "evals",
    "experiments",
    "i18n",
  ]);
  const ALLOWED = new Set(["lang.js", "i18n.js"]); // the shell's one place, and its string table
  const hits = [];
  const walk = (dir) => {
    for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
      const full = path.join(dir, e.name);
      if (e.isDirectory()) {
        if (!SKIP.has(e.name)) walk(full);
      } else if (/\.(ts|mjs|js)$/.test(e.name) && !ALLOWED.has(e.name) && !/-test\.mjs$|-verify\.mjs$/.test(e.name)) {
        fs.readFileSync(full, "utf8")
          .split("\n")
          .forEach((line, i) => {
            if (/(["'`])vi\1/.test(line) && !/lang-ok|i18n-ok/.test(line))
              hits.push(`${path.relative(path.join(here, "..", ".."), full)}:${i + 1}`);
          });
      }
    }
  };
  const here = path.dirname(new URL(import.meta.url).pathname);
  walk(path.join(here, ".."));
  walk(path.join(here, "..", "..", "host-web", "js"));
  ok("no module names a fallback language (the default is written once per side)", hits.length === 0, hits.join(", "));
}

// A model call that may use tools goes through llm/claude-once.ts (given only those tools, in the cage). The
// one place still allowed to start the CLI itself is the tool-less completion layer (llm.mjs, `--tools ""`).
// The master's web research did it on its own, outside the cage, until 2026-12-13.
{
  const fs = await import("node:fs");
  const path = await import("node:path");
  const here = path.dirname(new URL(import.meta.url).pathname);
  const SKIP = new Set(["node_modules", "registry", "workspace", "trash", "backups", "tests", "experiments", "evals"]);
  const hits = [];
  const walk = (dir) => {
    for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
      const full = path.join(dir, e.name);
      if (e.isDirectory()) {
        if (!SKIP.has(e.name)) walk(full);
      } else if (/\.(ts|mjs)$/.test(e.name) && !/-verify\.mjs$/.test(e.name)) {
        const rel = path.relative(path.join(here, ".."), full);
        if (rel === "llm/llm.mjs" || rel === "llm/claude-once.ts") continue;
        if (/spawn\(\s*["']claude["']/.test(fs.readFileSync(full, "utf8"))) hits.push(rel);
      }
    }
  };
  walk(path.join(here, ".."));
  ok("no module starts the model CLI itself, outside llm.mjs and claude-once.ts", hits.length === 0, hits.join(", "));
}

// Which model does what is decided in ONE place, llm/models.ts (issue #185): code that needs a model names the kind of
// work. A module that names a provider, a model or a model's setting itself is one that would not follow when the
// owner chooses another. (Comments may name them; so may the settings table and the list of build agents.)
{
  const fs = await import("node:fs");
  const path = await import("node:path");
  const here = path.dirname(new URL(import.meta.url).pathname);
  const SKIP = new Set([
    "node_modules",
    "registry",
    "workspace",
    "trash",
    "backups",
    "prompt-snapshots",
    "tests",
    "evals",
    "experiments",
    "scripts",
    ".cargo-targets",
  ]);
  const MAY = new Set([
    "llm/models.ts",
    "llm/llm.mjs",
    "llm/ai.mjs",
    "llm/model-status.ts",
    "llm/provider-setting.ts",
    "llm/try-model.ts",
    "llm/claude-once.ts",
    "config/settings.ts",
    "config/model-settings.ts",
    "build/build-agents.mjs",
    "security/vault-catalog.mjs",
    "test-all.mjs",
  ]);
  const NAMES = [
    /PAI_(MASTER|AGENT|LIGHT|DOCS|RESEARCH|BUILD)_MODEL\w*/,
    /PAI_LLM_(MODEL|BASE_URL|KEY_NAME)/,
    /["'`](claude-cli|(sonnet|opus|haiku|fable)(\[\w+\])?|claude-(sonnet|opus|haiku|fable|\d)[\w.-]*|gpt-\d[\w.-]*)["'`]/,
  ];
  const hits = [];
  const walk = (dir) => {
    for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
      const full = path.join(dir, e.name);
      if (e.isDirectory()) {
        if (!SKIP.has(e.name)) walk(full);
      } else if (/\.(ts|mjs)$/.test(e.name) && !/-verify\.mjs$/.test(e.name)) {
        const rel = path.relative(path.join(here, ".."), full);
        if (MAY.has(rel)) continue;
        fs.readFileSync(full, "utf8")
          .split("\n")
          .forEach((line, i) => {
            const code = line.replace(/^\s*(\/\/|\*|\/\*).*$/, "").replace(/\s\/\/.*$/, "");
            if (NAMES.some((re) => re.test(code))) hits.push(`${rel}:${i + 1}`);
          });
      }
    }
  };
  walk(path.join(here, ".."));
  ok("no module but llm/models.ts and its neighbours names a provider, a model or a model's setting", hits.length === 0, hits.join(", "));
}

// A data-change says what changed. One with no type and no kind makes every open shell redraw its home and
// relaunch every widget (saving a memory flashed the whole screen on the first install). Only a full reset,
// where everything did change, sends a bare one.
{
  const fs = await import("node:fs");
  const path = await import("node:path");
  const here = path.dirname(new URL(import.meta.url).pathname);
  const hits = [];
  const walk = (dir) => {
    for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
      const full = path.join(dir, e.name);
      if (e.isDirectory()) {
        if (!["node_modules", "tests", "experiments", "evals", "registry", "workspace", "trash", "backups"].includes(e.name)) walk(full);
      } else if (/\.(mjs|ts)$/.test(e.name)) {
        const rel = path.relative(path.join(here, ".."), full);
        if (rel === "apps/admin.ts") continue; // the full reset
        if (/type:\s*"data-change"\s*\}/.test(fs.readFileSync(full, "utf8"))) hits.push(rel);
      }
    }
  };
  walk(path.join(here, ".."));
  ok("every data-change says which types or kinds changed (only a full reset is bare)", hits.length === 0, hits.join(", "));
}

// Code decides on an error's `code`, never on its words (issue #140): words are for people, and are reworded and
// translated. A regex test, includes, startsWith or endsWith on an error's text is refused in the shell's and the
// orchestrator's code (and the browser runners the OS uses), except where a line says why (`error-text-ok`, on the
// line or the comment line above it, or a block between error-text-ok-begin and -end): the words of something
// outside (a CLI, a browser, a remote service), read in one marked place.
{
  const { execFileSync } = await import("node:child_process");
  const RUNNERS = [
    "flow-run.mjs",
    "explore.mjs",
    "graphics-render.mjs",
    "widget-board.mjs",
    "probe-guard.mjs",
    "skin-gate.mjs",
    "shot.mjs",
  ];
  const files = execFileSync("git", ["ls-files", "host-web/js", "orchestrator", "host-web/e2e"], {
    cwd: join(ORCH, ".."),
    encoding: "utf8",
  })
    .split("\n")
    .filter((f) => /\.(js|mjs|ts)$/.test(f) && !/\/(tests|experiments|evals)\//.test(f))
    .filter((f) => !f.startsWith("host-web/e2e/") || RUNNERS.includes(f.slice("host-web/e2e/".length)));
  // An error's text: .error, .message, .err, a name that ends in "error" or "Error", String(e) of a caught one.
  const TEXT = String.raw`(?:\.(?:error|message|err)\b|\b\w*[eE]rror\b|\berr\b|String\(e\))`;
  const text = new RegExp(TEXT);
  /** What `.test(` is given on this line, read up to its closing parenthesis. */
  const testArgs = (line) => {
    const out = [];
    for (let at = line.indexOf(".test("); at >= 0; at = line.indexOf(".test(", at + 1)) {
      let depth = 0;
      let k = at + ".test(".length;
      for (; k < line.length; k++) {
        if (line[k] === "(") depth++;
        else if (line[k] === ")" && depth-- === 0) break;
      }
      out.push(line.slice(at + ".test(".length, k));
    }
    return out;
  };
  const READS = [
    new RegExp(TEXT + String.raw`[\w?.)\s|"'\]]*\.(?:includes|startsWith|endsWith)\(`),
    /\berrors?\b\.(?:some|find|filter|every)\(\s*\(?\w+\)?\s*=>\s*\//,
    /\.startsWith\(\s*["'][\w-]*error/,
  ];
  const reads = (line) => testArgs(line).some((a) => text.test(a)) || READS.some((re) => re.test(line));
  // The check catches what it is for: the lines this change removed.
  for (const line of [
    'if (!r.ok && /device signature/i.test(r.error || "")) {',
    "const tooBig = /timed out|timeout/i.test(String(r && r.error));",
    "const silent = String(r && r.error).startsWith(WENT_SILENT);",
    "if (errors.some((e) => /did not answer/.test(e)))",
    'if (state.errors.some((e) => e.startsWith("launch-error"))) break;',
    "/quá trần|over the limit/i.test(`${v.netError} ${v.netBody}`);",
    '!/no widget board/.test(r.error || "")',
    "/subtle|digest|importKey/i.test(String(e))",
  ])
    ok(`the error-text check flags: ${line.slice(0, 60)}`, reads(line));
  const hits = [];
  for (const f of files) {
    let inside = false;
    const lines = readFileSync(join(ORCH, "..", f), "utf8").split("\n");
    for (const [i, line] of lines.entries()) {
      if (line.includes("error-text-ok-begin")) inside = true;
      if (line.includes("error-text-ok-end")) inside = false;
      // The mark is on the line, or on the comment line just above it.
      if (inside || line.includes("error-text-ok") || /^\s*\/\/.*error-text-ok/.test(lines[i - 1] || "")) continue;
      if (/^\s*(\/\/|\*)/.test(line)) continue; // a comment
      if (reads(line)) hits.push(`${f}:${i + 1}`);
    }
  }
  ok("code decides on an error's code, not its words (or says why it reads them: error-text-ok)", hits.length === 0, hits.join(", "));
}

console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
