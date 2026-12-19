// One short `claude -p` call that may use a FIXED, small set of tools (AUDIT.md step 2.8, findings S7 and C3).
//
// Seven places spawned the CLI by hand with `--allowedTools Read --permission-mode acceptEdits`. That flag
// is a permission list, not a restriction: measured on 2026-12-11, such a call could also Write files and
// run Bash, with whatever the operator's own settings allow, on text taken from an uploaded file or a web
// page. It also carried a whole coding session's context (the CLI's system prompt, every tool definition,
// the operator's MCP servers, skills, CLAUDE.md and memory) — about 16x the cost of the lean call.
//
// This helper is the one way to make such a call:
//   --tools            the model is GIVEN only these tools (nothing else exists for it)
//   lean arguments     no MCP servers, no skills, no settings, a one-line system prompt
//   cage (default)     the process runs in the bubblewrap jail: it can write only in `cwd`, cannot read
//                      the vault or the credential folders; the network stays on to reach the model
//   stdin              the prompt is not an argument, so its size is not limited by the OS
//
// There is no switch back to the old arguments: PAI_CLI_LEAN=0 was one, kept "to compare", and it took the
// tool restriction away (removed 2026-12-13).
import { seedClaudeHome, dropClaudeHome } from "../lib/claude-home.ts";
import { agentEnv } from "../lib/child-env.ts";
import { spawn } from "node:child_process";
import { homedir } from "node:os";
import { join } from "node:path";
import { logUsage } from "./llm.mjs";
import { wrapCommand } from "../build/sandbox.mjs";
import { COMPONENT_SYSTEM } from "../prompts/system.ts";

const SYSTEM = COMPONENT_SYSTEM;

export type OnceOptions = {
  /** For the usage log: which call this is. */
  tag: string;
  prompt: string;
  model: string;
  /** The ONLY tools the model gets, e.g. ["Read"] or ["WebSearch", "WebFetch"]. */
  tools: string[];
  /** Working directory; with the cage, the only place the call can write. */
  cwd: string;
  timeoutMs?: number;
  /** Run inside the bubblewrap jail (default true). A missing `bwrap` is then an error, not a silent fallback. */
  cage?: boolean;
  /** The jail wrapper; replaceable so a test can stand in for a machine without bwrap. */
  wrap?: typeof wrapCommand;
};

export type OnceResult = { ok: true; text: string } | { ok: false; error: string };

/** The CLI arguments for one tool-restricted, context-free call. */
export const onceArgs = ({ model, tools }: Pick<OnceOptions, "model" | "tools">, env: NodeJS.ProcessEnv = process.env): string[] => {
  const list = tools.join(",");
  // --no-session-persistence: a one-shot call is never resumed, and in the cage the CLI's own folder is
  // read-only. From CLI 2.1.34x a session that cannot be saved is an ERROR, not a silent skip — every caged
  // call (designer, file reader, critics) failed with "check that this system user can write to that folder".
  const base = ["-p", "--model", model, "--output-format", "json", "--permission-mode", "acceptEdits", "--no-session-persistence"];
  return [
    ...base,
    "--tools",
    list,
    "--allowedTools",
    list,
    "--strict-mcp-config",
    "--disable-slash-commands",
    "--setting-sources",
    "",
    "--system-prompt",
    SYSTEM,
  ];
};

export const runClaudeOnce = ({
  tag,
  prompt,
  model,
  tools,
  cwd,
  timeoutMs = 120000,
  cage = true,
  wrap = wrapCommand,
}: OnceOptions): Promise<OnceResult> =>
  new Promise<any>((resolve) => {
    const args = onceArgs({ model, tools });
    // In the cage the CLI gets a private copy of its sign-in (lib/claude-home.ts): without it a caged call
    // fails wherever the login belongs to another user id (Docker), as "Not logged in".
    const home = cage ? seedClaudeHome() : null;
    const wrapped = cage
      ? wrap("claude", args, { dir: cwd, net: true, claudeHome: home } as any)
      : { cmd: "claude", args, sandboxed: false };
    if (cage && !wrapped.sandboxed) {
      dropClaudeHome(home);
      return resolve({ ok: false, error: "the sandbox (bwrap) is not available, so this call was not made" });
    }
    const env = agentEnv();
    const p = spawn(wrapped.cmd, wrapped.args, { cwd, env, stdio: ["pipe", "pipe", "pipe"] });
    let out = "",
      err = "",
      timedOut = false;
    p.stdout.on("data", (d) => (out += d));
    p.stderr.on("data", (d) => (err = (err + d).slice(-4000)));
    const timer = setTimeout(() => {
      timedOut = true;
      p.kill("SIGKILL");
    }, timeoutMs);
    p.on("error", (e) => {
      clearTimeout(timer);
      dropClaudeHome(home);
      resolve({ ok: false, error: String(e) });
    });
    p.on("close", (code) => {
      clearTimeout(timer);
      dropClaudeHome(home);
      if (timedOut) return resolve({ ok: false, error: `timed out after ${Math.round(timeoutMs / 1000)}s` });
      if (code !== 0) return resolve({ ok: false, error: (err || out).slice(-300) || `exited ${code}` });
      try {
        const j = JSON.parse(out);
        logUsage(tag, j);
        if (j.is_error) return resolve({ ok: false, error: String(j.result || "the model call reported an error").slice(0, 300) });
        resolve({ ok: true, text: String(j.result || "") });
      } catch {
        resolve({ ok: false, error: "bad provider output" });
      }
    });
    p.stdin.on("error", () => {});
    p.stdin.end(prompt);
  });
