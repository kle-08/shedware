// Running the build agent: always inside the bubblewrap jail, with a fixed tool list, idle and hard timeouts, live
// amendments, and resumable sessions for a follow-up change.
// Moved out of builder.mjs verbatim (AUDIT.md Phase 4).
import { GRAPHICS_SELF_TEST, graphicsAuthoringPrompt } from "../prompts/build/graphics.ts";
import { seedClaudeHome } from "../lib/claude-home.ts";
import { agentEnv } from "../lib/child-env.ts";
import { spawn } from "node:child_process";
import { readFileSync, writeFileSync, copyFileSync, existsSync, mkdtempSync, mkdirSync, readdirSync, statSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { isPlainFile, readPlainFile } from "../lib/no-links.ts";
import { selectBuildAgent, buildAgentModel, buildAgentEnv, buildChoice, hardBuildModel } from "./build-agents.mjs";
import { type ModelDoor, openModelDoor } from "../llm/model-door.ts";
import { currentBuild, cancelledError, isCancelled } from "./build-control.mjs";
import { tr } from "../build/builder-messages.ts";
import { settings } from "../config/settings.ts";
import { readVaultSecret } from "../security/vault.ts";
import { logUsage } from "../llm/llm.mjs";
import { log } from "../lib/log.ts";
import {
  SELF_TEST_INSTRUCTION,
  DEVLOG_INSTRUCTION,
  agentPrompt,
  continuePrompt,
  resumePrompt,
  takeoverNote,
  iconPart,
  jsAuthoringPrompt,
} from "../prompts/build/prompts.ts";
import { wrapCommand, overlaySupported, cargoHome, which } from "./sandbox.mjs";
import { paths } from "../config/paths.ts";

// Vault reader for build-agent provider keys (aider/codex). Same vault as ai.mjs/connectors; read at spawn
// time, injected into the confined env, never logged/returned. claude uses the seeded login, not this.
export const loadBuildSecret = (name: any) => readVaultSecret(name);

/**
 * The real builder command. Restricted tools; no key access. Asserted on in
 * tests so the security contract is checked.
 */
export const agentArgv = (spec: any, worktree: any) => {
  // Pluggable via PAI_BUILD_AGENT (default claude → byte-identical to the previous hardcoded argv; asserted
  // in build-agents-test). The command name is first, then the adapter's args. Confinement (bwrap) is applied
  // by the shared spawn in runAgentPrompt, not here.
  const agent = selectBuildAgent();
  return [agent.name, ...agent.args({ prompt: agentPrompt(spec), model: buildAgentModel(agent), tools: AGENT_TOOLS })];
};

// Build-agent tool lists. `Bash(node:*)` exists for ONE purpose: running agent-try.mjs (below) so the agent
// can execute the app it writes. The cage is bwrap (runAgentPrompt), not this list.
export const AGENT_TOOLS = "Read,Write,Edit,Bash(cargo:*),Bash(wasm-tools:*),Bash(node:*)";

/** Tools for a JS app's fix/review rounds (pipeline re-prompts). */
export const JS_FIX_TOOLS = "Read,Write,Edit,Bash(node:*)";

/** The tools a fix round gets: an app written in JavaScript (a JS app, a graphics app) needs no compiler. */
export const fixToolsFor = (spec: { runtime?: string }): string | undefined =>
  spec.runtime === "js" || spec.runtime === "graphics" ? JS_FIX_TOOLS : undefined;

/** What every prompt and fix round ends with: how the agent tries its own work. A graphics app is checked, not run. */
export const selfTestFor = (spec: { runtime?: string }): string =>
  spec.runtime === "graphics" ? GRAPHICS_SELF_TEST : SELF_TEST_INSTRUCTION;

/** The API reference the pipeline put in the worktree, for an agent that does not load it by itself. A plain file only:
 *  an earlier run of the agent could have left a link in its place. */
const referenceOf = (worktree: string): string => {
  const file = join(worktree, "CLAUDE.md");
  try {
    return isPlainFile(file) ? readPlainFile(file, "utf8").slice(0, 200_000) : "";
  } catch {
    return "";
  }
};

/** An error of a run that never began: trying again, or checking what it wrote, is of no use. */
const notStarted = (message: string) => Object.assign(new Error(message), { notStarted: true });

/** Run `claude -p` with an arbitrary prompt inside the worktree (restricted
 * tools, no key access). Used for the initial build and for feedback rounds.
 *
 * A real build legitimately runs for many minutes (cargo + the agent iterating). A build the owner asked
 * for (the build record's `watched`) has NO limit on its whole time: the owner sees its card and can stop
 * it, and time does not say whether work is getting anywhere (a large game written in one run was killed
 * at its thirtieth minute while it was still writing, 2026-12-24). A run nobody watches (a self-repair, a
 * nightly pass) keeps a limit, PAI_AGENT_HARD_MS: an agent that loops there would run all night. Every run
 * is ended when it goes SILENT (truly hung), to free its build slot. A run stopped by either limit is said
 * in the log, and its conversation is handed back so the caller can continue it (agentBuilder). `--output-format stream-json` gives us the event stream:
 * it resets the idle clock and lets us surface real progress beats. onProgress is
 * called with {phase} for each agent tool step (cargo build, editing a file…).
 *
 * `sandbox` (bool): when set, the whole `claude -p` runs inside a bwrap OS sandbox
 * confined to `worktree` — it can WRITE only there and CANNOT read the secrets
 * vault, even though network stays on so it can reach the model. Used for the
 * no-Bash authoring agents (file-edit, service-build) so a Write can never escape
 * the worktree. NOT used for the WASM builder (cargo needs ~/.cargo + net write). */
export const runAgentPrompt = async (
  worktree: any,
  prompt: any,
  onProgress: (p: any) => void = () => {},
  model: any,
  tools = AGENT_TOOLS,
  sandbox = false,
  cargoTarget: any,
  session: any = null,
): Promise<any> => {
  const agent: any = selectBuildAgent();
  if (!agent.door) return runAgent(worktree, prompt, onProgress, model, tools, sandbox, cargoTarget, session);
  if (!which(agent.name)) throw notStarted(tr("agent.notInstalled", { name: agent.name }));
  // The model reached through a door that is open for this run alone (llm/model-door.ts).
  const choice = buildChoice(!!model && model === hardBuildModel(agent));
  const heard = { at: () => {} };
  const door = await openModelDoor(choice, { tools: agent.toolNames(tools), onActivity: () => heard.at() });
  if (!door.ok) throw notStarted(tr("agent.incomplete", { reason: door.error }));
  try {
    return await runAgent(worktree, prompt, onProgress, model, tools, sandbox, cargoTarget, session, {
      ...door,
      provider: choice.provider,
      context: choice.context,
      heard,
    });
  } finally {
    door.close();
  }
};

const runAgent = (
  worktree: any,
  prompt: any,
  onProgress: (p: any) => void = () => {},
  model: any,
  tools = AGENT_TOOLS,
  sandbox = false,
  cargoTarget: any,
  session: any = null,
  door: (ModelDoor & { provider: string; context?: number; heard: { at: () => void } }) | null = null,
) =>
  new Promise<any>((resolve: any, reject) => {
    const env: any = agentEnv();
    // A program that reaches its model through the door has no use for the sign-in of another.
    if (door) for (const name of Object.keys(env)) if (/^(ANTHROPIC_|CLAUDE)/.test(name)) delete env[name];
    // Share the pipeline's WARM pool target so the agent's own `cargo build` reuses already-compiled
    // deps instead of recompiling everything cold in the worktree (the biggest, redundant time sink).
    // The warm folder is shown as a layer whose writes vanish: the agent's build is fast, and nothing it writes
    // there (a compiled proc-macro library, say) can reach the pipeline's own build of the next app, which runs
    // OUTSIDE the cage. Where the host cannot do that, the agent builds cold in its own /tmp.
    if (cargoTarget) env.CARGO_TARGET_DIR = overlaySupported() ? cargoTarget : "/tmp/pai-cargo-target";
    const agent: any = selectBuildAgent();
    const mdl = model || buildAgentModel(agent);
    // The build this run belongs to (null outside a tracked build). A cancelled build starts no new agent.
    const build = currentBuild();
    if (build && build.cancelled) return reject(cancelledError());
    // LIVE mode: prompt over stdin, stdin kept open for owner amendments (PAI_AGENT_LIVE=off → one-shot argv).
    const live = agent.live && settings.raw("PAI_AGENT_LIVE") !== "off" ? agent.live : null;
    // ALWAYS confine the build agent in the bwrap OS sandbox. An agent's own tool-list (claude `--allowedTools`,
    // aider's perms) is NOT a hard cage — a headless agent can run non-allowlisted commands + write ANY path
    // (proven: claude escaped its worktree + edited OS core). The only real cage is OS-level (build/sandbox.mjs):
    // it sees the system, its toolchains and the OS source without the data, and writes only its worktree. The
    // cargo home and the warm target are layers whose writes vanish — `~/.cargo` used to be writable, so an
    // agent could replace `~/.cargo/bin/cargo`, which the owner runs outside the cage (AUDIT.md S23). net stays
    // ON (model API + cargo fetch). HARD-FAIL if bwrap is missing — applies to EVERY adapter.
    const extraRw: string[] = [];
    const overlay = [cargoHome(), ...(cargoTarget ? [cargoTarget] : [])];
    // The answers this app's trial runs recorded (agent-try replays them); nothing else of the registry.
    const extraRo: string[] = [];
    try {
      const id = /^\s*id\s*=\s*"([^"]+)"/m.exec(readFileSync(join(worktree, "manifest.toml"), "utf8"))?.[1];
      if (id && /^[a-z0-9][a-z0-9-]*$/.test(id)) extraRo.push(paths.registry(id, ".netfix.json"));
    } catch {
      /* no manifest yet: nothing recorded to replay */
    }
    // Writable HOME for the confined CLI's session/cache (real fs is ro). claude: seed an isolated ~/.claude
    // (auth + settings only — deny-list preserved) bound over ~/.claude so its Bash tool can write session
    // state + RUN cargo to self-verify (ro ~/.claude blinded it before). aider/other: a FRESH empty HOME (its
    // config/history/caches live there) + keep the warm cargo via CARGO_HOME + inject the provider API key
    // from the vault into the env (never logged). The real home is never exposed either way.
    let claudeHome: any = null,
      freshHome: any = null;
    const cleanupHome = () => {
      for (const h of [claudeHome, freshHome])
        if (h) {
          try {
            rmSync(h, { recursive: true, force: true });
          } catch {
            /* best effort: nothing to do if it is already gone */
          }
        }
      claudeHome = freshHome = null;
    };
    if (agent.home === "claude") {
      try {
        claudeHome = seedClaudeHome(); // a private copy of the sign-in (lib/claude-home.ts)
      } catch {
        claudeHome = null;
      }
    } else if (agent.home === "fresh") {
      try {
        freshHome = mkdtempSync(join(tmpdir(), "pai-agenthome-"));
        extraRw.push(freshHome);
        env.HOME = freshHome;
        env.CARGO_HOME = cargoHome(); // keep the warm cargo despite the fresh HOME
        Object.assign(env, buildAgentEnv(agent, mdl, loadBuildSecret)); // provider key → env (never logged)
        if (agent.env) Object.assign(env, agent.env(freshHome));
        if (door) {
          // The door is on this machine: a proxy for the web is not the way to it.
          env.NO_PROXY = env.no_proxy = [env.NO_PROXY || env.no_proxy, "127.0.0.1"].filter(Boolean).join(",");
          for (const [name, text] of Object.entries(
            agent.files({ door, provider: door.provider, context: door.context, model: mdl, tools, reference: referenceOf(worktree) }),
          )) {
            mkdirSync(dirname(join(freshHome, name)), { recursive: true });
            writeFileSync(join(freshHome, name), String(text), { mode: 0o600 });
          }
        }
      } catch (e: any) {
        // Without its configuration this program would choose a model and its tools for itself.
        if (door) {
          cleanupHome();
          return reject(notStarted(tr("agent.incomplete", { reason: String(e?.message || e).slice(0, 200) })));
        }
        freshHome = null;
      }
    }
    // RESUME (session.resume = {id, file}): seed that transcript into the isolated home under THIS worktree's
    // project folder, so `--resume` continues the conversation that built the app even though the worktree
    // path is new. Asked for but impossible here (no live mode / no home) → fail fast; the caller falls back.
    let resumeId = null;
    if (session && session.resume) {
      try {
        if (!live || !claudeHome) throw new Error("no live session home");
        const proj = join(claudeHome, "projects", worktree.replace(/[^a-zA-Z0-9]/g, "-"));
        mkdirSync(proj, { recursive: true });
        copyFileSync(session.resume.file, join(proj, `${session.resume.id}.jsonl`));
        resumeId = session.resume.id;
      } catch (e: any) {
        cleanupHome();
        return reject(new Error("resume unavailable: " + String((e && e.message) || e).slice(0, 80)));
      }
    }
    const agentArgs = live ? live.args({ model: mdl, tools, resume: resumeId }) : agent.args({ prompt, model: mdl, tools });
    const wrapped = wrapCommand(agent.name, agentArgs, { dir: worktree, net: true, extraRw, extraRo, overlay, claudeHome } as any);
    if (!wrapped.sandboxed) {
      cleanupHome();
      return reject(new Error(tr("agent.noSandbox")));
    }
    const { cmd, args } = wrapped;
    const p: any = spawn(
      cmd,
      args,
      { cwd: worktree, env, stdio: [live || agent.stdin ? "pipe" : "ignore", "pipe", "pipe"] }, // one-shot: EOF stdin -> no "no stdin" flake
    );
    const IDLE_MS = settings.num("PAI_AGENT_IDLE_MS"); // kill after this much silence
    /** How long a command the agent left running is waited for after its turn (opencode moves one there after 2 min). */
    const LEFT_RUNNING_MS = Math.min(IDLE_MS / 2, 2 * 60 * 1000);
    // The limit on the whole run: none (0) for a build the owner asked for and can stop.
    const HARD_MS = build && build.watched ? settings.num("PAI_AGENT_HARD_WATCHED_MS") : settings.num("PAI_AGENT_HARD_MS");
    const startedAt = Date.now();
    const minutes = (ms: number) => Math.round(ms / 6000) / 10; // to a tenth: a test's limit is seconds
    let killedBy: any = null;
    let finished = false; // the agent's turn was over, and the program was ended here while it waited for a command
    let waitsFor: any = null;
    let out = "";
    let err = "";
    let buf = "";
    let resultReason = ""; // a CLEAN reason pulled from the final stream event — never the raw stream
    let sessionId: any = null; // the CLI's session id (live mode) — lets a later build resume this conversation
    // Hand the finished session's transcript to the caller BEFORE the isolated home is deleted.
    const saveSession = () => {
      if (!session || !session.onSession || !sessionId || !claudeHome) return;
      try {
        const root = join(claudeHome, "projects");
        for (const d of readdirSync(root)) {
          const f = join(root, d, `${sessionId}.jsonl`);
          if (existsSync(f)) {
            session.onSession({ id: sessionId, file: f });
            return;
          }
        }
      } catch {
        /* best-effort: no saved session just means the next build starts fresh */
      }
    };
    let idle: any;
    const bump = () => {
      clearTimeout(idle);
      idle = setTimeout(() => {
        killedBy = "idle";
        p.kill("SIGKILL");
      }, IDLE_MS);
    };
    const hard =
      HARD_MS > 0
        ? setTimeout(() => {
            killedBy = "hard";
            p.kill("SIGKILL");
          }, HARD_MS)
        : undefined;
    // A run stopped by a limit: its conversation so far, copied out of the isolated home (which is deleted),
    // so it can be continued. Null when there is none to keep, or when the caller keeps no session (a repair
    // round: nobody would continue it, and the copy would be left behind).
    const keepSession = () => {
      if (!session || !live || !sessionId || !claudeHome) return null;
      try {
        const root = join(claudeHome, "projects");
        for (const d of readdirSync(root)) {
          const f = join(root, d, `${sessionId}.jsonl`);
          if (!existsSync(f)) continue;
          const kept = join(mkdtempSync(join(tmpdir(), "pai-agent-stopped-")), "session.jsonl");
          copyFileSync(f, kept);
          return { id: sessionId, file: kept };
        }
      } catch {
        /* best effort: without it the run simply cannot be continued */
      }
      return null;
    };
    // --- live session bookkeeping -------------------------------------------------------------------
    // `waiting` = messages written to stdin that the agent has not echoed (taken) yet. A turn's `result`
    // ends the run only when nothing is waiting; a message still waiting then starts another turn. If its
    // echo never comes, it is handed back to the build as a queued follow-up instead of being lost.
    const ECHO_WAIT_MS = settings.num("PAI_AGENT_ECHO_MS");
    const EXIT_GRACE_MS = 15 * 1000;
    const waiting: any[] = []; // raw amendment texts (null for the initial prompt), oldest first
    let closed = false,
      turnOk: any = null,
      echoWait: any = null,
      exitGrace: any = null;
    const finishLive = () => {
      if (closed) return;
      closed = true;
      clearTimeout(echoWait);
      for (const raw of waiting.splice(0))
        if (raw && build) {
          const i = build.amendments.lastIndexOf(raw);
          if (i >= 0) build.amendments.splice(i, 1);
          build.queued.push(raw);
        }
      try {
        p.stdin.end();
      } catch {
        /* best effort: nothing to do if it is already gone */
      }
      // The turn is over and stdin is closed; a CLI that lingers anyway is put down (the result stands).
      exitGrace = setTimeout(() => {
        try {
          p.kill("SIGKILL");
        } catch {
          /* best effort: nothing to do if it is already gone */
        }
      }, EXIT_GRACE_MS);
    };
    const sendLive = (text: any, raw = null) => {
      if (!live || closed || !p.stdin || !p.stdin.writable) return false;
      try {
        p.stdin.write(live.user(text) + "\n");
      } catch {
        return false;
      }
      waiting.push(raw);
      return true;
    };
    const control = {
      send: sendLive,
      kill: () => {
        killedBy = "cancel";
        try {
          p.kill("SIGKILL");
        } catch {
          /* best effort: nothing to do if it is already gone */
        }
      },
    };
    const detach = () => {
      if (build && build.agent === control) {
        build.agent = null;
        if (build.phase === "agent") build.phase = "checking";
      }
    };
    if (build) {
      build.agent = control;
      build.phase = "agent";
    }
    if (live) {
      p.stdin.on("error", () => {});
      sendLive(prompt);
    } else if (agent.stdin) {
      p.stdin.on("error", () => {});
      p.stdin.end(String(prompt));
    }
    // Per-agent stdout parse (build-agents.mjs): returns {phase} for a progress line, {result} for the final
    // structured reason (kept sanitized — the raw stream never reaches the error/chat bubble), or null.
    const onLine = (line: any) => {
      // Cost/usage visibility: the stream-json terminal event carries total_cost_usd + token usage. Log one
      // line (→ docker logs) per build so a run's spend can be summed. Best-effort; never breaks the build.
      try {
        const ev = JSON.parse(line);
        if (ev && ev.type === "result") logUsage("build", ev);
      } catch {
        /* not a json line */
      }
      if (live) {
        if (!sessionId && live.sessionId) sessionId = live.sessionId(line);
        const l = live.read(line);
        if (l && l.echo) {
          waiting.shift();
          if (!waiting.length) clearTimeout(echoWait);
        }
        if (l && l.done) {
          turnOk = l.ok;
          if (!waiting.length) finishLive();
          else {
            clearTimeout(echoWait);
            echoWait = setTimeout(finishLive, ECHO_WAIT_MS);
          }
        }
      }
      clearTimeout(waitsFor);
      const r = agent.parseLine(line);
      if (!r) return;
      if (r.waits) {
        // The agent's turn is over and the program stays for a command the agent left running. When that command ends
        // the program goes on (the model is told what it printed): any line, or a request to the model, ends this
        // wait. A command that does not end (a server started to try) is not waited for longer than this: the run is
        // ended, and what the agent did stands.
        waitsFor = setTimeout(() => {
          finished = true;
          try {
            p.kill("SIGKILL");
          } catch {
            /* best effort: nothing to do if it is already gone */
          }
        }, LEFT_RUNNING_MS);
        return;
      }
      if (r.result) {
        resultReason = r.result;
        return;
      }
      if (r.phase) onProgress({ phase: r.phase });
    };
    p.stdout.on("data", (d: any) => {
      const s = d.toString();
      out = (out + s).slice(-8000);
      bump();
      buf += s;
      let nl;
      while ((nl = buf.indexOf("\n")) >= 0) {
        onLine(buf.slice(0, nl));
        buf = buf.slice(nl + 1);
      }
      if (buf.length > 1_000_000) buf = buf.slice(-100_000); // guard a giant newline-less line
    });
    p.stderr.on("data", (d: any) => {
      err = (err + d).slice(-8000);
      bump();
    });
    bump();
    if (door)
      door.heard.at = () => {
        bump();
        clearTimeout(waitsFor);
      };
    p.on("error", (e: any) => {
      if (door) door.heard.at = () => {};
      clearTimeout(idle);
      clearTimeout(hard);
      clearTimeout(echoWait);
      clearTimeout(exitGrace);
      clearTimeout(waitsFor);
      detach();
      cleanupHome();
      reject(e);
    });
    p.on("close", (code: any) => {
      if (door) door.heard.at = () => {};
      clearTimeout(idle);
      clearTimeout(hard);
      clearTimeout(echoWait);
      clearTimeout(exitGrace);
      clearTimeout(waitsFor);
      closed = true;
      detach();
      if (!killedBy && turnOk === true) saveSession();
      const stopped = killedBy === "hard" || killedBy === "idle" ? killedBy : null;
      const kept = stopped && !(build && build.cancelled) ? keepSession() : null;
      cleanupHome();
      // A run that was stopped leaves a line: it used to leave none, and a build that ended this way could
      // not be told from one that was cancelled. Its cost is not known: the CLI reports it when it ends itself.
      if (killedBy)
        log.warn(
          "build",
          `${build ? build.id : "agent"}: the build agent was stopped after ${Math.round((Date.now() - startedAt) / 1000)} s — ` +
            (killedBy === "cancel"
              ? "the build was cancelled"
              : killedBy === "hard"
                ? `the time one run may take was up (${minutes(HARD_MS)} min)`
                : `it printed nothing for ${minutes(IDLE_MS)} min`) +
            (kept ? "; its conversation was kept to be continued" : ""),
        );
      if (killedBy === "cancel" || (build && build.cancelled)) return reject(cancelledError());
      if (stopped)
        return reject(
          Object.assign(new Error(tr(`agent.stopped.${stopped}`, { minutes: minutes(stopped === "hard" ? HARD_MS : IDLE_MS) })), {
            stoppedBy: stopped,
            resume: kept,
          }),
        );
      // Live: the last turn's result is the outcome (the exit code only says how the CLI shut down after).
      if ((live && turnOk === true) || (finished && !resultReason)) return resolve();
      if (code === 0 && turnOk !== false) resolve();
      else {
        // Clean, bounded reason only: the structured result event, else the FINAL exception line of stderr
        // (a Python/Rust traceback's last "XxxError: …" line is the actionable part — not the mid-traceback
        // slice a blind slice(-N) grabs), else sanitized stderr tail, else a generic exit note.
        const excLine = (err.match(/^[\w.]*(?:Error|Exception|panic[^\n]*):.*$/gim) || []).pop();
        const stderr = (excLine || err).replace(/\s+/g, " ").trim().slice(-240);
        const reason = resultReason || stderr || tr("agent.abnormalExit", { code });
        // A run that ended by itself without finishing leaves a line too, with what the CLI gave as the reason.
        // Its callers often go on without it (a repair round, a continued session), and the log then held
        // nothing: a session that had worked for eighteen minutes was replaced with no word on why.
        log.warn(
          "build",
          `${build ? build.id : "agent"}: the build agent ended without finishing after ${Math.round((Date.now() - startedAt) / 1000)} s — ${reason}`,
        );
        reject(new Error(tr("agent.incomplete", { reason })));
      }
    });
  });

// --- session resume (docs/build-control.md) ---------------------------------------------------------
// After a build's main agent pass, its conversation is kept (one per app, newest wins). A MODIFY that
// starts soon after, on the very version that conversation produced, CONTINUES it: the agent already
// knows the app's code and why it is shaped that way, so it skips the cold re-read. Anything off (too
// old, another version published since, a different runtime, the transcript missing) → a normal fresh agent.
/** Under the registry this orchestrator was told to use: a staging copy or a test box keeps its own. */
export const sessionsDir = (...segs: string[]) => paths.registry(".sessions", ...segs);

export const RESUME_MAX_MS = settings.num("PAI_AGENT_RESUME_MS"); // inside the prompt-cache window

export const storeSession = (spec: any, { id, file }: any) => {
  try {
    const dir = sessionsDir(spec.id);
    rmSync(dir, { recursive: true, force: true });
    mkdirSync(dir, { recursive: true });
    copyFileSync(file, join(dir, "session.jsonl"));
    writeFileSync(join(dir, "meta.json"), JSON.stringify({ id, version: spec.version, runtime: spec.runtime || "rust", at: Date.now() }));
  } catch {
    /* best-effort */
  }
};

/**
 * The saved conversation a modify of `appId` may continue, or null.
 * @param {string} appId
 * @param {string} currentVersion the version being modified (must be the one that conversation built)
 * @param {string} runtime "js" | "rust"
 * @returns {{id:string, file:string, version:string}|null}
 */
export const resumableSession = (appId: any, currentVersion: any, runtime: any) => {
  if (settings.raw("PAI_AGENT_RESUME") === "off") return null;
  try {
    const dir = sessionsDir(appId);
    const meta = JSON.parse(readFileSync(join(dir, "meta.json"), "utf8"));
    const file = join(dir, "session.jsonl");
    if (!/^[0-9a-f-]{8,64}$/i.test(meta.id) || !existsSync(file) || statSync(file).size > 32 * 1024 * 1024) return null;
    if (meta.version !== currentVersion || (meta.runtime || "rust") !== (runtime || "rust")) return null;
    if (Date.now() - meta.at > RESUME_MAX_MS) return null;
    return { id: meta.id, file, version: meta.version };
  } catch {
    return null;
  }
};

export const agentBuilder = async (spec: any, worktree: any, repoRoot: any, onProgress: (p: any) => void = () => {}, targetDir: any) => {
  const session: any = { onSession: (s: any) => storeSession(spec, s) };
  const jsTools = spec.isModify ? "Read,Edit,Bash(node:*)" : "Read,Write,Edit,Bash(node:*)"; // node = agent-try only
  if (spec.runtime !== "js" && spec.runtime !== "graphics") {
    // Rust apps: the API reference travels with the worktree (resumed or fresh). A JS or graphics template brings its own.
    const claudeMd = join(repoRoot, "template", "CLAUDE.md");
    if (existsSync(claudeMd)) copyFileSync(claudeMd, join(worktree, "CLAUDE.md"));
  }
  // What a new agent is told when it takes over from a run that worked on this request and did not finish.
  let takeover = "";
  if (spec.isModify && spec.resume) {
    const began = Date.now();
    let steps = 0; // edits and commands the continued run got to
    try {
      onProgress({ phase: tr("phase.resume") });
      return await runAgentPrompt(
        worktree,
        resumePrompt(spec, worktree) + iconPart(spec) + selfTestFor(spec) + DEVLOG_INSTRUCTION,
        (p: any) => {
          steps++;
          onProgress(p);
        },
        undefined,
        spec.runtime === "js" || spec.runtime === "graphics" ? jsTools : undefined,
        false,
        targetDir,
        { ...session, resume: spec.resume },
      );
    } catch (e: any) {
      if (isCancelled(e)) throw e;
      if (e && e.resume) rmSync(join(e.resume.file, ".."), { recursive: true, force: true }); // a stopped run's copy: not used here
      // The resumed conversation did not finish. Either it could not run at all (transcript rejected, session
      // error), and a new agent builds the normal way; or it WORKED and then ended (a limit of the model, an
      // error mid-run, a stop), and its edits are in the worktree. A new agent that is not told so reads the
      // files, finds the change half there, and has no way to know what was still to come.
      const seconds = Math.round((Date.now() - began) / 1000);
      const reason = String((e && e.message) || e).slice(0, 240);
      const worked = steps > 1; // the first step is the "continuing" line above
      log.warn(
        "build",
        `${spec.id}: the continued session did not finish (${seconds} s, ${Math.max(0, steps - 1)} steps) — ${reason}; a new agent ${worked ? "takes over its work" : "starts"}`,
      );
      if (worked) takeover = takeoverNote(Math.max(1, Math.round(seconds / 60)), reason);
      onProgress({ phase: tr("phase.resumeFailed") });
    }
  }
  // A first pass that was stopped part-way (its time was up, it went silent) is continued ONCE, in the same
  // conversation, on the files it left: thirty minutes of work used to be thrown away with the worktree.
  const continued = async (tools: string | undefined, first: () => Promise<any>) => {
    try {
      return await first();
    } catch (e: any) {
      if (isCancelled(e) || !e || !e.stoppedBy || !e.resume) throw e;
      onProgress({ phase: tr("phase.continue") });
      try {
        return await runAgentPrompt(
          worktree,
          continuePrompt(spec, e.stoppedBy) + selfTestFor(spec) + DEVLOG_INSTRUCTION,
          onProgress,
          undefined,
          tools,
          false,
          targetDir,
          { ...session, resume: e.resume },
        );
      } catch (again: any) {
        if (again && again.resume) rmSync(join(again.resume.file, ".."), { recursive: true, force: true }); // not continued twice
        if (isCancelled(again)) throw again;
        throw again && again.stoppedBy ? again : e; // stopped a second time, or could not be continued: the build fails
      } finally {
        rmSync(join(e.resume.file, ".."), { recursive: true, force: true });
      }
    }
  };
  if (spec.runtime === "js") {
    // JS apps don't need cargo — the agent only writes files (packaging happens in buildWorktree).
    // A MODIFY gets Read,Edit (NO Write): the app's src/app.js is already seeded, so the agent must PATCH it
    // in place instead of overwriting the whole file. This structurally prevents the "fed the full app, wrote
    // a different UI" rewrite (a prompt alone didn't stop opus; removing Write does). A CREATE keeps Write to
    // author app.js from the stub.
    return continued(jsTools, () =>
      runAgentPrompt(worktree, jsAuthoringPrompt(spec) + takeover, onProgress, undefined, jsTools, false, targetDir, session),
    );
  }
  // A graphics app is one JavaScript module too: the same tools, and a modify patches it in place.
  if (spec.runtime === "graphics")
    return continued(jsTools, () =>
      runAgentPrompt(worktree, graphicsAuthoringPrompt(spec) + takeover, onProgress, undefined, jsTools, false, targetDir, session),
    );
  return continued(undefined, () =>
    runAgentPrompt(worktree, agentPrompt(spec) + takeover, onProgress, undefined, undefined, false, targetDir, session),
  );
};
