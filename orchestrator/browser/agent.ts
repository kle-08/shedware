// The browser agent (issue #137 step 2, docs/browser.md): the assistant uses the web for the owner, in its own
// browser profile, while the owner may watch.
//
//   1. The master emits `browse` with what to do. Nothing runs: the chat shows a card with the task.
//   2. The owner presses Start; the device signs "browse:<id>:approve". Only a signed start runs.
//   3. A model call runs in the cage with NO tools of its own (no files, no shell, no web search) and one MCP
//      server: the page tools on the assistant's browser (browser/page-tools.ts, browser/mcp-http.ts). It cannot
//      reach the owner's browser, the OS's data or anything else.
//   4. The owner's window on the assistant's browser watches while it runs. When the agent needs the owner (a
//      sign-in, a card, a code, a captcha, the last step of a purchase) it hands the browser over (ask_owner)
//      and waits until the owner gives it back. Stop ends the run at any time.
//   5. Its final message is the report, said in the chat.
//
// One run at a time. What it did (which tool, on what; never the text it typed) is kept with the run and shown
// on the card as it goes.
import { randomBytes } from "node:crypto";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { runClaudeOnce } from "../llm/claude-once.ts";
import { settings } from "../config/settings.ts";
import { isPaired, verifyDevice } from "../security/devices.ts";
import { log } from "../lib/log.ts";
import { cleanFindings } from "../master/code-reader.ts";
import { createPageTools, type Driver } from "./page-tools.ts";
import { startMcpServer } from "./mcp-http.ts";
import { browsePrompt } from "../prompts/master/browse.ts";

export type RunStatus = "proposed" | "running" | "waiting_owner" | "done" | "failed" | "stopped" | "dismissed";
export type Step = { at: number; tool: string; summary: string };
export type Run = {
  id: string;
  task: string;
  start_url?: string;
  status: RunStatus;
  created: number;
  ended?: number;
  reason?: string;
  steps: Step[];
  result?: string;
  error?: string;
};

/** The longest a run may take, and how long a hand-over waits for the owner before the agent is told to stop. */
export const RUN_MAX_MS = 60 * 60 * 1000;
export const HANDOVER_MAX_MS = 20 * 60 * 1000;
/** The model may print nothing while it waits for a tool (ask_owner): the silence allowed is longer than that. */
const SILENCE_MS = HANDOVER_MAX_MS + 5 * 60 * 1000;
const STEPS_KEPT = 200;
const RUNS_KEPT = 10;
export const TASK_MAX = 2000;
export const RESULT_MAX = 6000;

type Browser = {
  driver: Driver & { hold: () => void; release: () => void };
  setControl: (c: { by: "owner" | "agent"; run?: { id: string; task: string; reason?: string } | null }) => void;
};

/** The run as the shell sees it: the steps as a count and the last one. */
export const runView = (r: Run) => ({
  id: r.id,
  task: r.task,
  status: r.status,
  ...(r.reason ? { reason: r.reason } : {}),
  steps: r.steps.length,
  ...(r.steps.length ? { last: r.steps.at(-1) } : {}),
  ...(r.result ? { result: r.result } : {}),
  ...(r.error ? { error: r.error } : {}),
});

export const createBrowserAgent = ({
  browser,
  tx,
  lang,
  broadcast,
  sayDone,
  logActivity,
  notifyOwner = () => {},
  run = runClaudeOnce,
  verify = (msg: string, sig: string) => isPaired() && verifyDevice(msg, sig),
}: {
  browser: Browser;
  tx: (key: string, vars?: Record<string, any>) => string;
  /** The OS language's name ("English", "Vietnamese"): the report is written in it. */
  lang: () => string;
  broadcast: (ev: any) => void;
  sayDone: (text: string) => void;
  logActivity: (kind: string, text: string) => void;
  notifyOwner?: (n: any) => any;
  /** The model call; a test passes its own. */
  run?: typeof runClaudeOnce;
  /** Checks the device's signature of a start; a test passes its own. */
  verify?: (msg: string, sig: string) => boolean;
}) => {
  const runs = new Map<string, Run>();
  let current: { run: Run; abort: AbortController; handBack: ((said: string) => void) | null } | null = null;

  let emitTimer: NodeJS.Timeout | null = null;
  const emitNow = (r: Run) => broadcast({ type: "browse", run: runView(r) });
  // Steps come fast (a click, a read): the card is told at most twice a second.
  const emit = (r: Run, now = false) => {
    if (now) {
      if (emitTimer) clearTimeout(emitTimer);
      emitTimer = null;
      return emitNow(r);
    }
    if (emitTimer) return;
    emitTimer = setTimeout(() => {
      emitTimer = null;
      emitNow(r);
    }, 500);
  };
  const keep = (r: Run) => {
    runs.set(r.id, r);
    for (const id of [...runs.keys()].slice(0, Math.max(0, runs.size - RUNS_KEPT))) if (runs.get(id) !== current?.run) runs.delete(id);
  };

  /** The master asked to use the browser: a card, nothing more. */
  const propose = (action: { task?: string; start_url?: string }) => {
    const task = String(action.task || "")
      .trim()
      .slice(0, TASK_MAX);
    if (!task) return { tool: "browse", status: "answer", error: "no task" };
    const r: Run = {
      id: randomBytes(6).toString("hex"),
      task,
      ...(action.start_url ? { start_url: String(action.start_url).slice(0, 2000) } : {}),
      status: "proposed",
      created: Date.now(),
      steps: [],
    };
    keep(r);
    return { tool: "browse", status: "browse_proposal", run: runView(r) };
  };

  const finish = (r: Run, status: RunStatus, text: string) => {
    r.status = status;
    r.ended = Date.now();
    r.reason = undefined;
    emit(r, true);
    sayDone(text);
  };

  const askOwner = (r: Run) => (reason: string) =>
    new Promise<string>((resolve) => {
      if (!current || current.run !== r) return resolve("The run was stopped.");
      r.status = "waiting_owner";
      r.reason = reason;
      browser.setControl({ by: "owner", run: { id: r.id, task: r.task, reason } });
      emit(r, true);
      notifyOwner({ source: "os:browser", os: true, unbounded: true, tag: `browse-${r.id}`, title: tx("browse.ask.title"), body: reason });
      const timer = setTimeout(() => back(null), HANDOVER_MAX_MS);
      const back = (said: string | null) => {
        clearTimeout(timer);
        if (current?.run === r) current.handBack = null;
        if (r.status === "waiting_owner") {
          r.status = "running";
          r.reason = undefined;
          browser.setControl({ by: "agent", run: { id: r.id, task: r.task } });
          emit(r, true);
        }
        resolve(
          said === null
            ? `The owner did not give the browser back within ${HANDOVER_MAX_MS / 60000} minutes. Stop here and report what is done and what is left for them.`
            : said
              ? `The owner gave the browser back and said: ${JSON.stringify(said)}. Look at the page again before you go on: they may have changed it.`
              : "The owner gave the browser back. Look at the page again before you go on: they may have changed it.",
        );
      };
      current.handBack = back;
    });

  const start = async (r: Run) => {
    const abort = new AbortController();
    current = { run: r, abort, handBack: null };
    r.status = "running";
    emit(r, true);
    logActivity("browser", tx("browse.started", { task: r.task.slice(0, 80) }));
    const dir = mkdtempSync(join(tmpdir(), "pai-browse-"));
    let mcp: Awaited<ReturnType<typeof startMcpServer>> | null = null;
    browser.driver.hold();
    try {
      await browser.driver.start();
      browser.setControl({ by: "agent", run: { id: r.id, task: r.task } });
      const tools = createPageTools({
        driver: browser.driver,
        askOwner: askOwner(r),
        step: (tool, summary) => {
          r.steps.push({ at: Date.now(), tool, summary: summary.slice(0, 200) });
          if (r.steps.length > STEPS_KEPT) r.steps.splice(0, r.steps.length - STEPS_KEPT);
          emit(r);
        },
      });
      mcp = await startMcpServer(tools);
      const config = join(dir, "mcp.json");
      writeFileSync(
        config,
        JSON.stringify({ mcpServers: { browser: { type: "http", url: mcp.url, headers: { Authorization: `Bearer ${mcp.token}` } } } }),
        { mode: 0o600 },
      );
      const res = await run({
        tag: "browse",
        prompt: browsePrompt({ task: r.task, startUrl: r.start_url || "", language: lang() }),
        model: settings.str("PAI_AGENT_MODEL"),
        tools: [],
        mcpConfig: config,
        mcpAllow: ["mcp__browser"],
        cwd: dir,
        timeoutMs: RUN_MAX_MS,
        idleMs: SILENCE_MS,
        signal: abort.signal,
        // The CLI's own wait for one tool call: a hand-over may take as long as HANDOVER_MAX_MS.
        env: { MCP_TOOL_TIMEOUT: String(SILENCE_MS), MCP_TIMEOUT: "30000" },
      });
      if (abort.signal.aborted) finish(r, "stopped", tx("browse.stopped"));
      else if (res.ok) {
        r.result = cleanFindings(String(res.text || ""))
          .trim()
          .slice(0, RESULT_MAX);
        logActivity("browser", tx("browse.done.log", { n: r.steps.length }));
        finish(r, "done", r.result || tx("browse.done.empty"));
      } else {
        r.error = cleanFindings(String(res.error || "")).slice(0, 300);
        log.warn("browser/agent", `the run failed: ${r.error}`);
        finish(r, "failed", tx("browse.failed", { error: r.error }));
      }
    } catch (e: any) {
      r.error = String(e?.message || e).slice(0, 300);
      log.warn("browser/agent", "the run could not start", e);
      finish(r, "failed", tx("browse.failed", { error: r.error }));
    } finally {
      mcp?.close();
      current?.handBack?.("");
      current = null;
      browser.setControl({ by: "owner", run: null });
      browser.driver.release();
      rmSync(dir, { recursive: true, force: true });
    }
  };

  /**
   * POST /browser/agent: the card's buttons. "decide" is signed by the device (a start runs a model on a
   * signed-in browser); "stop" and "give-back" only end or resume what the owner already started; "state"
   * lists the runs, for a card drawn again after a reload.
   */
  const handle = (body: any) => {
    const op = String(body?.op || "");
    if (op === "state") return { ok: true, runs: [...runs.values()].map(runView), current: current?.run.id ?? null };
    const r = runs.get(String(body?.id || ""));
    if (!r) return { ok: false, error: tx("browse.unknown") };
    if (op === "decide") {
      if (r.status !== "proposed") return { ok: false, error: tx("browse.notWaiting") };
      const decision = body.decision === "approve" ? "approve" : "dismiss";
      if (!verify(`browse:${r.id}:${decision}`, String(body.signature || ""))) return { ok: false, error: "bad device signature" };
      if (decision === "dismiss") {
        r.status = "dismissed";
        emit(r, true);
        return { ok: true, run: runView(r) };
      }
      if (current) return { ok: false, error: tx("browse.busy") };
      start(r).catch((e) => log.error("browser/agent", "the run ended badly", e));
      return { ok: true, run: runView(r) };
    }
    if (op === "stop") {
      if (current?.run !== r) return { ok: false, error: tx("browse.notRunning") };
      current.abort.abort();
      current.handBack?.("The owner stopped the run.");
      return { ok: true };
    }
    if (op === "give-back") {
      if (current?.run !== r || !current.handBack) return { ok: false, error: tx("browse.notWaiting") };
      current.handBack(String(body.note || "").slice(0, 500));
      return { ok: true };
    }
    return { ok: false, error: tx("browser.failed") };
  };

  return { propose, handle, running: () => current?.run.id ?? null };
};
