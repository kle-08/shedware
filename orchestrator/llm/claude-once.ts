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
import { WENT_SILENT, logUsage } from "./llm.mjs";
import { type Work, cliModelFor } from "./models.ts";
import { wrapCommand } from "../build/sandbox.mjs";
import { COMPONENT_SYSTEM } from "../prompts/system.ts";

const SYSTEM = COMPONENT_SYSTEM;

export type OnceOptions = {
  /** For the usage log: which call this is. */
  tag: string;
  prompt: string;
  /** The kind of work (models.ts): it decides the model. */
  work: Work;
  /** A model of the caller's own instead. */
  model?: string;
  /** The ONLY tools the model gets, e.g. ["Read"] or ["WebSearch", "WebFetch"]. */
  tools: string[];
  /** Working directory; with the cage, the only place the call can write. */
  cwd: string;
  /** The most the whole call may take. 0 = no such limit: give `idleMs` then, or nothing ends a call that hangs. */
  timeoutMs?: number;
  /**
   * End the call when it has printed nothing for this long. Given, the CLI is asked to print as it writes (a
   * line for every chunk of its answer) instead of once at the end, so a call that is still writing is told
   * from one that hangs: a long piece of work the owner is waiting for (a design) needs no limit on the whole
   * of it. The clock runs from the start: a call that never prints is ended too.
   */
  idleMs?: number;
  /** Run inside the bubblewrap jail (default true). A missing `bwrap` is then an error, not a silent fallback. */
  cage?: boolean;
  /** The jail wrapper; replaceable so a test can stand in for a machine without bwrap. */
  wrap?: typeof wrapCommand;
  /**
   * An MCP configuration file (inside `cwd`) whose servers the call may use, and the names those tools are
   * allowed under (e.g. ["mcp__browser"]). Only these servers exist for it (--strict-mcp-config holds either way).
   */
  mcpConfig?: string;
  mcpAllow?: string[];
  /** Ends the call when aborted (the owner stopped it). */
  signal?: AbortSignal;
  /** More variables for the call's environment (agentEnv still decides what else it sees). */
  env?: Record<string, string>;
};

/** `code` tells a caller what happened without reading the words: timed_out, went_silent (lib/fail.ts). */
export type OnceResult = { ok: true; text: string } | { ok: false; error: string; code?: "timed_out" | "went_silent" };

/** The CLI arguments for one tool-restricted, context-free call. */
export const onceArgs = (
  {
    model,
    tools,
    stream = false,
    mcpConfig,
    mcpAllow = [],
  }: Pick<OnceOptions, "tools" | "mcpConfig" | "mcpAllow"> & { model: string; stream?: boolean },
  env: NodeJS.ProcessEnv = process.env,
): string[] => {
  const list = tools.join(",");
  const allowed = [...tools, ...(mcpConfig ? mcpAllow : [])].join(",");
  // --no-session-persistence: a one-shot call is never resumed, and in the cage the CLI's own folder is
  // read-only. From CLI 2.1.34x a session that cannot be saved is an ERROR, not a silent skip — every caged
  // call (designer, file reader, critics) failed with "check that this system user can write to that folder".
  // Printing as it WRITES: "stream-json" (which the CLI gives only with --verbose) prints one line per finished
  // message, and an answer written in one piece, as a design is, is one message: nothing for minutes. With
  // --include-partial-messages a line is printed for every chunk as it is written (measured on one 120-word
  // answer: 9 lines without it, 66 with it). The build agent learned this the same way (build/build-agents.mjs).
  // The last line is the same result object that "json" prints alone.
  const format = stream ? ["--output-format", "stream-json", "--verbose", "--include-partial-messages"] : ["--output-format", "json"];
  const base = ["-p", "--model", model, ...format, "--permission-mode", "acceptEdits", "--no-session-persistence"];
  return [
    ...base,
    "--tools",
    list,
    "--allowedTools",
    allowed,
    ...(mcpConfig ? ["--mcp-config", mcpConfig] : []),
    "--strict-mcp-config",
    "--disable-slash-commands",
    "--setting-sources",
    "",
    "--system-prompt",
    SYSTEM,
  ];
};

/** The most of a call's output kept: the result line is the last one, and a few megabytes hold it. */
export const OUT_KEEP = 8 * 1024 * 1024;

export { WENT_SILENT };

/** The result object among the lines the CLI printed as it worked, or null. */
export const resultLine = (out: string): any => {
  const lines = out.split("\n");
  for (let i = lines.length - 1; i >= 0; i--) {
    const line = lines[i].trim();
    if (!line.startsWith("{")) continue;
    try {
      const j = JSON.parse(line);
      if (j && j.type === "result") return j;
    } catch {
      /* a line cut in two, or not JSON: not the result */
    }
  }
  return null;
};

/**
 * The two clocks of a call, from its options: null = that clock is not set.
 * @param o.timeoutMs the whole call (120 s when not given; 0 = no limit)
 * @param o.idleMs    silence (not given or 0 = not watched)
 */
export const onceLimits = ({
  timeoutMs = 120000,
  idleMs = 0,
}: Pick<OnceOptions, "timeoutMs" | "idleMs">): { total: number | null; idle: number | null } => ({
  total: timeoutMs > 0 ? timeoutMs : null,
  idle: idleMs > 0 ? idleMs : null,
});

export const runClaudeOnce = ({
  tag,
  prompt,
  work,
  model = cliModelFor(work),
  tools,
  cwd,
  timeoutMs,
  idleMs,
  cage = true,
  wrap = wrapCommand,
  mcpConfig,
  mcpAllow,
  signal,
  env: extraEnv = {},
}: OnceOptions): Promise<OnceResult> =>
  new Promise<any>((resolve) => {
    const limits = onceLimits({ timeoutMs, idleMs });
    const stream = limits.idle !== null;
    const args = onceArgs({ model, tools, stream, mcpConfig, mcpAllow });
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
    const env = agentEnv(extraEnv);
    if (signal?.aborted) {
      dropClaudeHome(home);
      return resolve({ ok: false, error: "stopped" });
    }
    const p = spawn(wrapped.cmd, wrapped.args, { cwd, env, stdio: ["pipe", "pipe", "pipe"] });
    let out = "",
      err = "",
      timedOut = false,
      silent = false,
      aborted = false;
    const onAbort = () => {
      aborted = true;
      p.kill("SIGKILL");
    };
    signal?.addEventListener("abort", onAbort, { once: true });
    // Silence: every line the CLI prints starts the wait again.
    let idle: ReturnType<typeof setTimeout> | null = null;
    const heard = () => {
      if (!stream) return;
      if (idle) clearTimeout(idle);
      idle = setTimeout(() => {
        silent = true;
        p.kill("SIGKILL");
      }, limits.idle as number);
    };
    heard();
    p.stdout.setEncoding("utf8");
    p.stderr.setEncoding("utf8");
    p.stdout.on("data", (d) => {
      // Printed as it works, a long call's lines (each chunk of its answer, the pages it read) add up to hundreds
      // of megabytes in an hour: only the end is kept, where the result line is.
      out = (out + d).length > OUT_KEEP ? (out + d).slice(-OUT_KEEP) : out + d;
      heard();
    });
    p.stderr.on("data", (d) => (err = (err + d).slice(-4000)));
    const timer =
      limits.total !== null
        ? setTimeout(() => {
            timedOut = true;
            p.kill("SIGKILL");
          }, limits.total)
        : null;
    const stopClocks = () => {
      if (timer) clearTimeout(timer);
      if (idle) clearTimeout(idle);
      signal?.removeEventListener("abort", onAbort);
    };
    p.on("error", (e) => {
      stopClocks();
      dropClaudeHome(home);
      resolve({ ok: false, error: String(e) });
    });
    p.on("close", (code) => {
      stopClocks();
      dropClaudeHome(home);
      if (aborted) return resolve({ ok: false, error: "stopped" });
      if (timedOut)
        return resolve({ ok: false, code: "timed_out", error: `timed out after ${Math.round((limits.total as number) / 1000)}s` });
      if (silent)
        return resolve({ ok: false, code: "went_silent", error: `${WENT_SILENT} for ${Math.round((limits.idle as number) / 1000)}s` });
      if (code !== 0) {
        const said = (err || out).slice(-300) || `exited ${code}`;
        // The CLI's own words when the provider timed out ("Request timed out"): read here only, as its code.
        const late = /timed out|timeout/i.test(said); // error-text-ok: the model CLI's words
        return resolve({ ok: false, error: said, ...(late ? { code: "timed_out" as const } : {}) });
      }
      try {
        // Printed as it worked: the result is the last line that says it is one.
        const j = stream ? resultLine(out) : JSON.parse(out);
        if (!j) return resolve({ ok: false, error: "bad provider output" });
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
