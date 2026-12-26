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
const ok = (cond, name, extra = "") => {
  total++;
  if (cond) pass++;
  console.log(`${cond ? "ok  " : "FAIL"}  ${name}${cond || !extra ? "" : "  — " + extra}`);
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

// A call ended by silence, not by the time it takes (a design the owner waits for: the designer's use).
{
  const { resultLine, onceLimits, WENT_SILENT } = await import("../llm/claude-once.ts");
  const streamed = onceArgs({ model: "haiku", tools: [], stream: true });
  ok(
    after(streamed, "--output-format") === "stream-json" &&
      streamed.includes("--verbose") &&
      streamed.includes("--include-partial-messages"),
    "asked to print as it writes, the CLI is given stream-json with a line for every chunk",
    streamed.join(" "),
  );
  const plain = onceArgs({ model: "haiku", tools: [] });
  ok(
    after(plain, "--output-format") === "json" && !plain.includes("--include-partial-messages"),
    "…and prints once at the end otherwise, as before",
  );
  ok(
    resultLine('{"type":"system"}\n{"type":"stream_event"}\n{"type":"result","result":"x"}\n')?.result === "x" &&
      resultLine('{"type":"assistant"}\n') === null,
    "the result is the last line that says it is one",
  );
  // The two clocks, from the options.
  const eq = (a, b) => JSON.stringify(a) === JSON.stringify(b);
  ok(eq(onceLimits({}), { total: 120000, idle: null }), "with nothing said a call has two minutes and no silence limit, as before");
  ok(
    eq(onceLimits({ timeoutMs: 0, idleMs: 300000 }), { total: null, idle: 300000 }),
    "0 for the whole means no limit on the whole, not the default",
  );
  ok(
    eq(onceLimits({ timeoutMs: 5000 }), { total: 5000, idle: null }) && eq(onceLimits({ timeoutMs: 0 }), { total: null, idle: null }),
    "each clock is set only when given",
  );

  // The stand-in is handed the arguments the CLI would get, and behaves as the CLI does for them: it prints
  // while it writes only when asked for every chunk.
  const FAKE = join(HERE, "tests", "fixtures", "fake-once.mjs");
  const standIn = (mode) => (_cmd, args) => ({ cmd: process.execPath, args: [FAKE, mode, ...args], sandboxed: true });
  const call = (mode, opts) => runClaudeOnce({ tag: "t", prompt: "x", model: "haiku", tools: [], cwd: HERE, wrap: standIn(mode), ...opts });
  let t0 = Date.now();
  const works = await call("works", { timeoutMs: 0, idleMs: 600 });
  ok(
    works.ok === true && works.text === "done",
    "a call that writes for longer than the silence allowed, a chunk at a time, finishes",
    JSON.stringify(works),
  );
  ok(Date.now() - t0 >= 800, "…and it did run longer than the silence allowed", String(Date.now() - t0));
  t0 = Date.now();
  const hangs = await call("hangs", { timeoutMs: 0, idleMs: 400 });
  ok(hangs.ok === false && hangs.error.startsWith(WENT_SILENT), "a call that goes silent is stopped, and says so", JSON.stringify(hangs));
  ok(Date.now() - t0 < 5000, "…soon after the silence, not at the end of its work", String(Date.now() - t0));
  t0 = Date.now();
  const mute = await call("mute", { timeoutMs: 0, idleMs: 400 });
  ok(
    mute.ok === false && mute.error.startsWith(WENT_SILENT) && Date.now() - t0 < 5000,
    "a call that never prints a line is stopped too: the wait runs from the start",
    JSON.stringify(mute),
  );
  const once = await call("once", { timeoutMs: 5000 });
  ok(
    once.ok === true && once.text === "done",
    "a call with no silence limit reads the one object printed at the end, as before",
    JSON.stringify(once),
  );
  const plainWorks = await call("works", { timeoutMs: 5000 });
  ok(plainWorks.ok === true && plainWorks.text === "done", "…also when the CLI takes a while to print it", JSON.stringify(plainWorks));
  const capped = await call("hangs", { timeoutMs: 400 });
  ok(capped.ok === false && /timed out after/.test(capped.error), "…and is still ended by its time limit", JSON.stringify(capped));
  // What the designer asks for.
  const { designCallLimits } = await import("../design/designer.ts");
  const d = designCallLimits();
  ok(
    d.timeoutMs === 0 && d.idleMs > 0 && eq(onceLimits(d), { total: null, idle: d.idleMs }),
    "a design has no limit on its whole time: silence ends it",
    JSON.stringify(d),
  );
}

// every place that starts the CLI is one of the known transports
const KNOWN = new Set(["llm/claude-once.ts", "llm/llm.mjs", "master/research.mjs", "build/build-agents.mjs"]);
const strays = sourceFiles()
  .filter((f) => !KNOWN.has(f))
  .filter((f) => /"--allowedTools"|"--permission-mode"/.test(readFileSync(join(HERE, f), "utf8")));
ok(strays.length === 0, `no other file builds CLI arguments by hand${strays.length ? ": " + strays.join(", ") : ""}`);

console.log(`\n${pass}/${total} checks passed`);
process.exit(pass === total ? 0 : 1);
