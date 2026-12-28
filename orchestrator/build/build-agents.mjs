// Pluggable BUILD-AGENT adapters (docs/byom.md). The build agent is the coding engine that edits the app
// worktree (src/lib.rs + manifest + flows) and iterates `cargo component build` until it compiles. It was
// hardwired to `claude -p` (Claude Code) — the #1 lock-in for anyone who doesn't have Claude. An adapter
// here is PURE config: how to build the CLI args + how to parse its stdout for progress + what writable HOME
// it needs. The SPAWN + bwrap confinement stays SHARED in builder.mjs (runAgentPrompt), so NO adapter can
// run unconfined — the one security invariant. The output GATES (diff-scope, fuzz, flow) are agent-agnostic
// (they check the RESULT), so any agent's output is checked identically — that's what makes swapping safe.
// Select with PAI_BUILD_AGENT (default "claude"). Adding an agent = one entry here.
import { homedir } from "node:os";
import { join } from "node:path";
import { cliModelFor } from "../llm/models.ts";
import { makeT } from "../i18n/i18n.mjs";
import { MESSAGES } from "../i18n/messages/core.mjs";

const t = makeT(MESSAGES);

// Each adapter:
//   args({ prompt, model, tools }) -> string[]   CLI args AFTER the command name (cmd is `name` below)
//   parseLine(line) -> string|null               one stdout line -> a human progress phrase (or null)
//   home                                          "claude" = seed a writable ~/.claude copy (auth+settings);
//                                                 "fresh"  = a bare writable HOME dir (aider/codex session);
//                                                 null     = none.
// The agent's stream must not go quiet while it WRITES. Without this flag the CLI prints one line per finished
// message: an agent writing a large file in one step printed nothing for minutes, and the runner, which takes
// five minutes of silence for a hung process, killed a build that was working (a 20-hero game, 2026-12-18:
// "timeout" after exactly five quiet minutes, nothing built, the tokens paid for). With it the CLI prints a
// line for every chunk as it is written; parseLine ignores those lines, the quiet clock sees them.
const PARTIAL = "--include-partial-messages";

export const BUILD_AGENTS = {
  // Claude Code — byte-for-byte the previous inline invocation (behaviour preserved; see build-agents-test).
  claude: {
    name: "claude",
    args: ({ prompt, model, tools }) => [
      "-p",
      prompt,
      "--model",
      model,
      "--output-format",
      "stream-json",
      "--verbose",
      PARTIAL,
      "--allowedTools",
      tools,
      "--permission-mode",
      "acceptEdits",
    ],
    home: "claude",
    // LIVE mode (docs/build-control.md): the prompt goes in on stdin as stream-json and stdin STAYS OPEN,
    // so the owner can add to the request while the agent works — a message written mid-run is delivered
    // right after the tool call in flight and handled in the same turn. `--replay-user-messages` echoes
    // each message back when the agent actually takes it, which is how the spawn knows it was delivered.
    live: {
      // `resume` = a session id whose transcript the spawn seeded into the agent's home: the agent continues
      // that conversation (it already knows the app it built) instead of starting cold.
      args: ({ model, tools, resume }) => [
        "-p",
        "--input-format",
        "stream-json",
        "--output-format",
        "stream-json",
        "--verbose",
        PARTIAL,
        "--replay-user-messages",
        ...(resume ? ["--resume", resume] : []),
        "--model",
        model,
        "--allowedTools",
        tools,
        "--permission-mode",
        "acceptEdits",
      ],
      // The session id the CLI reports on its stream events (used to save the transcript for a later resume).
      sessionId: (line) => {
        try {
          const ev = JSON.parse(line);
          return typeof ev.session_id === "string" ? ev.session_id : null;
        } catch {
          return null;
        }
      },
      user: (text) => JSON.stringify({ type: "user", message: { role: "user", content: text } }),
      // One stdout line -> {echo:true} (a message we sent was taken) | {done:true, ok} (a turn ended) | null.
      read: (line) => {
        if (!line.trim()) return null;
        let ev;
        try {
          ev = JSON.parse(line);
        } catch {
          return null;
        }
        if (ev.type === "user" && ev.isReplay) return { echo: true };
        if (ev.type === "result") return { done: true, ok: ev.subtype === "success" && !ev.is_error };
        return null;
      },
    },
    parseLine: (line) => {
      if (!line.trim()) return null;
      let ev;
      try {
        ev = JSON.parse(line);
      } catch {
        return null;
      }
      if (ev.type === "result") {
        const r = typeof ev.result === "string" ? ev.result : typeof ev.error === "string" ? ev.error : "";
        const reason = ((ev.subtype && ev.subtype !== "success" ? ev.subtype + ": " : "") + r).replace(/\s+/g, " ").trim().slice(0, 200);
        return reason ? { result: reason } : null; // terminal event: a clean reason, not a phase
      }
      if (ev.type !== "assistant" || !Array.isArray(ev.message?.content)) return null;
      for (const c of ev.message.content) {
        if (c.type !== "tool_use") continue;
        // Only steps the owner can make sense of become a phase. The agent's other tools (Read, Grep, a todo
        // list…) are plumbing: showing their bare names in the build card reads as a stray log line.
        const file = String(c.input?.file_path || "")
          .split("/")
          .pop();
        const label =
          c.name === "Bash"
            ? t("agent.run", {
                cmd: String(c.input?.command || "")
                  .replace(/\s+/g, " ")
                  .slice(0, 50),
              })
            : c.name === "Write" || c.name === "Edit" || c.name === "MultiEdit"
              ? t("agent.edit", { file })
              : c.name === "Read" && file
                ? t("agent.read", { file })
                : c.name === "Grep" || c.name === "Glob"
                  ? t("agent.search")
                  : null;
        if (label) return { phase: label };
      }
      return null;
    },
  },
  // aider (model-agnostic, github Aider-AI/aider). One-shot headless edit + self-build loop with ANY model via
  // LiteLLM (model string e.g. "ollama/qwen2.5-coder", "openai/gpt-4o", "anthropic/claude-sonnet-4"). Runs
  // cargo itself (--test-cmd + --auto-test) so it iterates to a clean build like claude does. aider is
  // git-NATIVE — it discovers the repo's .git and locks .git/config even with --no-auto-commits; but the
  // build runs under bwrap which ro-binds the whole fs (incl. .git) → that lock fails with EROFS. So we run
  // aider fully git-free (--no-git): the pipeline owns versioning + diff-scope anyway, aider only edits files.
  aider: {
    name: "aider",
    args: ({ prompt, model }) => [
      "--model",
      model,
      "--yes-always", // non-interactive: auto-approve edits
      "--no-git", // NO git at all: bwrap ro-binds .git (EROFS on .git/config.lock) + the
      // pipeline owns commits/versioning/diff-scope — aider must only touch files
      "--no-check-update",
      "--no-analytics",
      "--test-cmd",
      "cargo component build --release",
      "--auto-test", // iterate until it builds
      "--message",
      prompt, // one-shot instruction
    ],
    home: "fresh", // aider needs a writable HOME for ~/.aider.* (not ~/.claude)
    parseLine: (line) => {
      // aider prints plain text; coarse progress from recognizable markers
      const s = line.trim();
      if (!s) return null;
      if (/^Applied edit to /.test(s))
        return {
          phase: t("agent.edit", {
            file: s
              .replace(/^Applied edit to /, "")
              .split("/")
              .pop(),
          }),
        };
      if (/cargo component build/.test(s)) return { phase: t("agent.run", { cmd: "cargo component build" }) };
      if (/^Running /.test(s)) return { phase: t("agent.run", { cmd: s.replace(/^Running /, "").slice(0, 50) }) };
      return null;
    },
  },
};

/** Pick the configured build agent (default claude). Unknown value → claude (never silently a bad agent). */
export const selectBuildAgent = (env = process.env) => BUILD_AGENTS[env.PAI_BUILD_AGENT] || BUILD_AGENTS.claude;

// Provider → the env var the agent SDK reads + the vault key names we accept for it. claude needs none (it
// uses the seeded Claude-Code login, not an API key); ollama/local needs none. The key is read from the vault
// (never the registry/env-in-a-command) and injected into the confined spawn's env at call time.
const PROVIDER_KEY = [
  { prefix: "openai/", env: "OPENAI_API_KEY", vault: ["OPENAI_API_KEY", "OPENAI", "openai"] },
  { prefix: "anthropic/", env: "ANTHROPIC_API_KEY", vault: ["ANTHROPIC_API_KEY", "ANTHROPIC", "anthropic"] },
  { prefix: "openrouter/", env: "OPENROUTER_API_KEY", vault: ["OPENROUTER_API_KEY", "OPENROUTER", "openrouter"] },
  { prefix: "gemini/", env: "GEMINI_API_KEY", vault: ["GEMINI_API_KEY", "GEMINI", "gemini"] },
  { prefix: "deepseek/", env: "DEEPSEEK_API_KEY", vault: ["DEEPSEEK_API_KEY", "DEEPSEEK", "deepseek"] },
  { prefix: "groq/", env: "GROQ_API_KEY", vault: ["GROQ_API_KEY", "GROQ", "groq"] },
];
/** Extra env for the confined agent spawn: the provider API key for a non-claude agent, read from the vault
 *  via `loadSecret(name)`. {} for claude, ollama/local, or a provider with no stored key. */
export const buildAgentEnv = (agent, model, loadSecret) => {
  if (!agent || agent.name === "claude") return {};
  const p = PROVIDER_KEY.find((x) => String(model || "").startsWith(x.prefix));
  if (!p) return {}; // ollama/* (local, no key) or unknown provider
  for (const vk of p.vault) {
    const v = loadSecret(vk);
    if (v) return { [p.env]: v };
  }
  return {};
};

/** Default model for the selected agent — claude uses PAI_AGENT_MODEL; others use PAI_BUILD_MODEL (a litellm
 *  model string) since "sonnet" etc. are Claude-CLI shorthands, not valid for aider/codex. */
export const buildAgentModel = (agent, env = process.env) =>
  agent.name === "claude"
    ? env === process.env
      ? cliModelFor("build")
      : env.PAI_AGENT_MODEL || "sonnet"
    : env.PAI_BUILD_MODEL || env.PAI_AGENT_MODEL || "sonnet";
/** The model of the last try of a build that keeps failing. Another agent than claude takes
 *  PAI_AGENT_MODEL_HARD only when it is set: the default is a name of the Claude CLI's, which that agent does not
 *  know, so the try was lost. */
export const hardBuildModel = (agent = selectBuildAgent(), env = process.env) =>
  agent.name === "claude" ? cliModelFor("build-hard") : env.PAI_AGENT_MODEL_HARD || buildAgentModel(agent, env);
