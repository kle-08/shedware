// The one-shot model call (claude-once.ts): its arguments restrict the model to the tools named, and no
// other file spawns the CLI by hand with the permissive flags. No model is called here.
import "./test-env.mjs"; // FIRST: throwaway folders + the write guard
import { readFileSync, readdirSync } from "node:fs";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { sourceFiles } from "../lib/source-files.mjs";
import { onceArgs, runClaudeOnce } from "../llm/claude-once.ts";

const HERE = join(dirname(fileURLToPath(import.meta.url)), ".."); // the orchestrator folder
let pass = 0,
  total = 0;
const ok = (cond, name) => {
  total++;
  if (cond) pass++;
  console.log(`${cond ? "ok  " : "FAIL"}  ${name}`);
};
const after = (args, flag) => args[args.indexOf(flag) + 1];

const a = onceArgs({ model: "haiku", tools: ["Read"] }, {});
ok(
  after(a, "--tools") === "Read" && after(a, "--allowedTools") === "Read",
  "the model is GIVEN only the tools named (--tools), not merely allowed them",
);
ok(
  a.includes("--strict-mcp-config") &&
    a.includes("--disable-slash-commands") &&
    after(a, "--setting-sources") === "" &&
    a.includes("--system-prompt"),
  "no MCP servers, no skills, no operator settings, its own system prompt",
);
ok(
  !a.some((x) => /Read the|prompt/i.test(x) && x.length > 300) && a[0] === "-p" && a[1] === "--model",
  "the prompt is not an argument (it goes to stdin)",
);
ok(after(onceArgs({ model: "sonnet", tools: [] }, {}), "--tools") === "", "no tools at all is expressible");
ok(
  after(onceArgs({ model: "sonnet", tools: ["WebSearch", "WebFetch"] }, {}), "--tools") === "WebSearch,WebFetch",
  "several tools are joined",
);
const env0 = onceArgs({ model: "haiku", tools: ["Read"] }, { PAI_CLI_LEAN: "0" });
ok(after(env0, "--tools") === "Read", "no setting takes the tool restriction away (PAI_CLI_LEAN=0 used to)");
const { claudeCliArgs } = await import("../llm/llm.mjs");
ok(
  after(claudeCliArgs("sonnet", "", { PAI_CLI_LEAN: "0" }), "--tools") === "",
  "…nor that of the master's own call, which gets no tools at all",
);

// with the cage asked for and no bwrap, the call is refused rather than run unconfined
{
  const noBwrap = (cmd, args) => ({ cmd, args, sandboxed: false });
  const r = await runClaudeOnce({ tag: "t", prompt: "x", model: "haiku", tools: [], cwd: HERE, timeoutMs: 2000, wrap: noBwrap });
  ok(r.ok === false && /sandbox/.test(r.error), "without the sandbox the call is refused, not run unconfined");
}

// every place that starts the CLI is one of the known transports
const KNOWN = new Set(["llm/claude-once.ts", "llm/llm.mjs", "master/research.mjs", "build/build-agents.mjs"]);
const strays = sourceFiles()
  .filter((f) => !KNOWN.has(f))
  .filter((f) => /"--allowedTools"|"--permission-mode"/.test(readFileSync(join(HERE, f), "utf8")));
ok(strays.length === 0, `no other file builds CLI arguments by hand${strays.length ? ": " + strays.join(", ") : ""}`);

console.log(`\n${pass}/${total} checks passed`);
process.exit(pass === total ? 0 : 1);
