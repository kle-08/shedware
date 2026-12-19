// Deterministic tests for the pluggable build-agent adapters (docs/byom.md). Tests ONLY what fails SILENTLY
// or must stay byte-stable: adapter SELECTION, claude args PRESERVATION (so swapping the mechanism didn't
// change the working claude path), aider args shape, model resolution, and the home/confinement contract.
// NOT tested here (fails loudly when run, like claude's args always were): whether aider actually builds a
// good app — that's runtime (needs aider + a provider key) + the agent-agnostic flow/fuzz/diff gates.
import "./test-env.mjs"; // FIRST: throwaway folders + the write guard
import { BUILD_AGENTS, selectBuildAgent, buildAgentModel } from "../build/build-agents.mjs";

let pass = 0,
  fail = 0;
const ok = (n, c, x = "") => {
  c ? pass++ : fail++;
  console.log(`${c ? "✓" : "✗ FAIL"}  ${n}${c ? "" : "  → " + x}`);
};

// ── Selection: default claude; unknown → claude (never silently a broken agent); explicit picks work ──
ok("S1 default (no env) → claude", selectBuildAgent({}).name === "claude");
ok("S2 unknown value → claude (safe fallback)", selectBuildAgent({ PAI_BUILD_AGENT: "nonesuch" }).name === "claude");
ok("S3 PAI_BUILD_AGENT=aider → aider", selectBuildAgent({ PAI_BUILD_AGENT: "aider" }).name === "aider");
ok("S4 PAI_BUILD_AGENT=claude → claude", selectBuildAgent({ PAI_BUILD_AGENT: "claude" }).name === "claude");

// ── Claude args PRESERVATION: byte-identical to the previous hardcoded invocation ───────────────────
{
  const got = BUILD_AGENTS.claude.args({ prompt: "P", model: "sonnet", tools: "Read,Write,Edit,Bash(cargo:*),Bash(wasm-tools:*)" });
  const expect = [
    "-p",
    "P",
    "--model",
    "sonnet",
    "--output-format",
    "stream-json",
    "--verbose",
    "--include-partial-messages", // the stream speaks while the agent writes (AUDIT.md B72)
    "--allowedTools",
    "Read,Write,Edit,Bash(cargo:*),Bash(wasm-tools:*)",
    "--permission-mode",
    "acceptEdits",
  ];
  ok("C1 claude args === the expected argv", JSON.stringify(got) === JSON.stringify(expect), JSON.stringify(got));
  // A chunk of a message still being written is a line of the stream: it is not a phase, and must not break the parser.
  const chunk = JSON.stringify({
    type: "stream_event",
    event: {
      type: "content_block_delta",
      delta: { type: "input_json_delta", partial_json: '{"file_path":"src/app.js","content":"const a' },
    },
  });
  ok("C2 a partial-message line is read and ignored", BUILD_AGENTS.claude.parseLine(chunk) === null);
  ok(
    "C3 the live invocation asks for partial messages too",
    BUILD_AGENTS.claude.live.args({ model: "sonnet", tools: "Read" }).includes("--include-partial-messages"),
  );
}

// ── Aider args: model-agnostic one-shot edit + self-build loop; no claude-only flags ────────────────
{
  const a = BUILD_AGENTS.aider.args({ prompt: "do X", model: "ollama/qwen2.5-coder" });
  const s = a.join(" ");
  ok("A1 passes the configured model", a.includes("--model") && a.includes("ollama/qwen2.5-coder"));
  ok("A2 non-interactive (auto-approve)", a.includes("--yes-always"));
  ok(
    "A3 self-builds via cargo (iterates to clean build)",
    a.includes("--test-cmd") && /cargo component build/.test(s) && a.includes("--auto-test"),
  );
  ok("A4 one-shot message carries the instruction", a.includes("--message") && a.includes("do X"));
  ok(
    "A5 no claude-only flags leak in (no --allowedTools / stream-json / permission-mode)",
    !s.includes("--allowedTools") && !s.includes("stream-json") && !s.includes("--permission-mode"),
  );
  ok("A6 git-free (bwrap ro-binds .git → aider must not touch git; pipeline owns versioning)", a.includes("--no-git"));
}

// ── Model resolution: claude uses PAI_AGENT_MODEL shorthand; others need a litellm model string ─────
ok("M1 claude model = PAI_AGENT_MODEL (sonnet shorthand)", buildAgentModel(BUILD_AGENTS.claude, { PAI_AGENT_MODEL: "opus" }) === "opus");
ok("M2 claude model default sonnet", buildAgentModel(BUILD_AGENTS.claude, {}) === "sonnet");
ok(
  "M3 aider model = PAI_BUILD_MODEL (litellm string), NOT the claude shorthand",
  buildAgentModel(BUILD_AGENTS.aider, { PAI_BUILD_MODEL: "openai/gpt-4o", PAI_AGENT_MODEL: "sonnet" }) === "openai/gpt-4o",
);

// ── Confinement/home CONTRACT: every adapter declares a writable-home policy; none opts out of the cage ─
// (The actual bwrap wrapping is shared in runAgentPrompt — this just asserts the adapter DATA is sane so the
//  shared spawn can confine it: a home policy claude|fresh|null, and no adapter carrying a "skip sandbox" flag.)
{
  const names = Object.keys(BUILD_AGENTS);
  ok(
    "H1 every adapter has a name + args fn + parseLine fn",
    names.every((n) => {
      const a = BUILD_AGENTS[n];
      return a.name === n && typeof a.args === "function" && typeof a.parseLine === "function";
    }),
  );
  ok(
    "H2 every adapter's home policy ∈ {claude, fresh, null}",
    names.every((n) => [undefined, null, "claude", "fresh"].includes(BUILD_AGENTS[n].home)),
  );
  ok(
    "H3 claude seeds ~/.claude; aider uses a fresh HOME (not ~/.claude)",
    BUILD_AGENTS.claude.home === "claude" && BUILD_AGENTS.aider.home === "fresh",
  );
  ok(
    "H4 no adapter carries a sandbox-bypass flag",
    names.every((n) => !("sandbox" in BUILD_AGENTS[n]) && !("unconfined" in BUILD_AGENTS[n]) && !("noSandbox" in BUILD_AGENTS[n])),
  );
}

// ── parseLine is pure + null-safe on junk (so a weird line from any agent can't crash the build loop) ──
{
  ok(
    "P1 claude parseLine: tool_use → phase",
    BUILD_AGENTS.claude
      .parseLine(
        JSON.stringify({
          type: "assistant",
          message: { content: [{ type: "tool_use", name: "Bash", input: { command: "cargo build" } }] },
        }),
      )
      ?.phase?.startsWith("run:"),
  );
  const tool = (name, input = {}) =>
    BUILD_AGENTS.claude.parseLine(JSON.stringify({ type: "assistant", message: { content: [{ type: "tool_use", name, input }] } }));
  ok(
    "P1b claude parseLine: Read → a worded phase, never the bare tool name",
    tool("Read", { file_path: "/w/src/lib.rs" })?.phase === "reading lib.rs" &&
      tool("Grep", { pattern: "x" })?.phase === "searching the code",
  );
  ok(
    "P1c claude parseLine: plumbing tools are not phases",
    tool("TodoWrite") === null && tool("ToolSearch") === null && tool("Read") === null,
  );
  ok(
    "P2 claude parseLine: junk → null (no throw)",
    BUILD_AGENTS.claude.parseLine("not json") === null && BUILD_AGENTS.claude.parseLine("") === null,
  );
  ok(
    "P3 aider parseLine: 'Applied edit' → phase",
    BUILD_AGENTS.aider.parseLine("Applied edit to src/lib.rs")?.phase?.startsWith("editing"),
  );
  ok("P4 aider parseLine: junk → null", BUILD_AGENTS.aider.parseLine("random noise") === null);
}

console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
