// The browser agent (issue #137 step 2, docs/browser.md): the assistant uses the web for the owner, in its own
// browser profile, while the owner may watch.
//
//   1. The master emits `browse` with what to do. Nothing runs: the chat shows a card with the task.
//   2. The owner presses Start; the device signs "browse:<id>:approve". Only a signed start runs.
//   3. A model call runs in the cage with NO tool of the CLI's own (its cage holds a copy of the owner's sign-in,
//      and the pages it reads may try to steer it) and one MCP server: the page tools on the assistant's browser
//      (browser/page-tools.ts, browser/mcp-http.ts) and the task folder's (browser/workspace.ts): its files and
//      `run`, in a cage with the network off and no sign-in, which can drive the browser only through a socket,
//      and `save_file` (a file into the owner's files).
//      It cannot reach the owner's browser, the owner's files, the OS's data or anything else.
//   4. The owner's window on the assistant's browser watches while it runs. When the agent needs the owner (a
//      sign-in, a card, a code, a captcha, the last step of a purchase) it hands the browser over (ask_owner)
//      and waits until the owner gives it back. Stop ends the run at any time.
//   5. Its final message is the report, said in the chat.
//
// One run at a time. What it did (which tool, on what; never the text it typed) is kept with the run and shown
// on the card as it goes. A later task may go on in an earlier task's folder (its downloads, its scripts).
import { randomBytes } from "node:crypto";
import { join } from "node:path";
import { runClaudeOnce } from "../llm/claude-once.ts";
import { opensFiles } from "../llm/models.ts";
import { type Toolset, fitFilePictures, workWithTools } from "../llm/tool-loop.ts";
import { isPaired, verifyDevice } from "../security/devices.ts";
import { log } from "../lib/log.ts";
import { cleanFindings } from "../master/code-reader.ts";
import { createPageTools, type Driver, type StepDetail } from "./page-tools.ts";
import { startMcpServer } from "./mcp-http.ts";
import { isTaskId, listTasks, openWorkspace, pruneTasks, readTask, writeTask } from "./workspace.ts";
import { browsePrompt } from "../prompts/master/browse.ts";
import { badSignature } from "../lib/fail.ts";

export type RunStatus = "proposed" | "running" | "waiting_owner" | "done" | "failed" | "stopped" | "dismissed";
/** A step as the card shows it: the tool and what it acted on, as data the shell puts into words. */
export type Step = { at: number; tool: string; detail: StepDetail };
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
  /** The folder it works in: its own id, or that of the earlier task it goes on with. */
  folder: string;
  /** The earlier task it goes on with. */
  from?: string;
  /** The files it saved into the owner's files. */
  saved: string[];
};

/** The longest a run may take, and how long a hand-over waits for the owner before the agent is told to stop. */
export const RUN_MAX_MS = 60 * 60 * 1000;
export const HANDOVER_MAX_MS = 20 * 60 * 1000;
/** The model may print nothing while it waits for a tool (ask_owner): the silence allowed is longer than that. */
const SILENCE_MS = HANDOVER_MAX_MS + 5 * 60 * 1000;
/** The longest a model that is handed the tools directly may say nothing: the waits for the owner are not in it. */
const MODEL_SILENCE_MS = 5 * 60 * 1000;
const STEPS_KEPT = 200;
const RUNS_KEPT = 10;
export const TASK_MAX = 2000;
export const RESULT_MAX = 6000;

type Browser = {
  driver: Driver & {
    hold: () => void;
    release: () => void;
    downloads: (dir: string | null) => Promise<void>;
    onDownload: (fn: (method: string, params: any) => void) => () => void;
    cancelDownload: (guid: string) => void;
  };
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
  ...(r.from ? { from: r.from } : {}),
  ...(r.saved.length ? { saved: r.saved } : {}),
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
  saveFile,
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
  /** Keeps bytes as one of the owner's files (files/uploads.ts storeOwnerFile). */
  saveFile?: (bytes: Buffer, name: string, mime: string) => Promise<{ ok: boolean; error?: string }>;
}) => {
  const runs = new Map<string, Run>();
  // A task that was running when the orchestrator stopped did not finish: it is said so, not "running" for the 7
  // days its folder is kept (the master is shown the recent tasks).
  try {
    for (const m of listTasks()) if (m.status === "running") writeTask({ ...m, status: "interrupted", ended: m.ended || Date.now() });
  } catch (e) {
    log.warn("browser/agent", "could not mark the tasks a restart cut off", e);
  }
  let current: {
    run: Run;
    abort: AbortController;
    handBack: ((said: string) => void) | null;
    /** Ends what the agent still has under way: its server, its commands, its scripts' socket. */
    halt: () => void;
  } | null = null;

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
  const propose = (action: { task?: string; start_url?: string; continue_task?: string }) => {
    const task = String(action.task || "")
      .trim()
      .slice(0, TASK_MAX);
    if (!task) return { tool: "browse", status: "answer", error: "no task" };
    const id = randomBytes(6).toString("hex");
    // Going on with an earlier task: only one whose folder is still here.
    const earlier = isTaskId(action.continue_task) ? readTask(action.continue_task) : null;
    const r: Run = {
      id,
      task,
      ...(action.start_url ? { start_url: String(action.start_url).slice(0, 2000) } : {}),
      status: "proposed",
      created: Date.now(),
      steps: [],
      folder: earlier ? earlier.id : id,
      ...(earlier ? { from: earlier.task } : {}),
      saved: [],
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
        // Stopped during the hand-over: it does not go back to the agent on its way out.
        if (r.status === "waiting_owner" && !current?.abort.signal.aborted) {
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
    const halt = () => {
      mcp?.close();
      ws?.halt();
    };
    current = { run: r, abort, handBack: null, halt };
    /** Stop may come while the start is still waiting for something: it goes no further. */
    let over = false; // however the task ends: from then on its page tools act on nothing
    const goOn = () => {
      if (abort.signal.aborted) throw new Error("stopped");
    };
    r.status = "running";
    emit(r, true);
    logActivity("browser", tx("browse.started", { task: r.task.slice(0, 80) }));
    let mcp: Awaited<ReturnType<typeof startMcpServer>> | null = null;
    let ws: Awaited<ReturnType<typeof openWorkspace>> | null = null;
    const earlier = readTask(r.folder);
    browser.driver.hold();
    try {
      // Old folders go first (never the one this task works in); what the task is about is kept beside its folder.
      pruneTasks([r.folder]);
      writeTask({ id: r.folder, task: r.task, created: earlier?.created ?? r.created, status: "running", saved: earlier?.saved ?? [] });
      await browser.driver.start();
      goOn();
      browser.setControl({ by: "agent", run: { id: r.id, task: r.task } });
      const step = (tool: string, detail: StepDetail) => {
        r.steps.push({ at: Date.now(), tool, detail });
        if (r.steps.length > STEPS_KEPT) r.steps.splice(0, r.steps.length - STEPS_KEPT);
        emit(r);
      };
      let notes: () => string[] = () => [];
      const page = createPageTools({
        driver: browser.driver,
        askOwner: askOwner(r),
        step,
        notes: () => notes(),
        stopped: () => over || abort.signal.aborted,
        downloading: (since) => !!ws?.downloading(since),
      });
      ws = await openWorkspace({
        id: r.folder,
        driver: browser.driver,
        pageCall: page.call,
        save: saveFile || (async () => ({ ok: false, error: tx("err.r2") })),
        onSaved: (name) => r.saved.push(name),
      });
      goOn();
      notes = ws.takeNotes;
      const own = new Set(ws.tools.map((t) => t.name));
      const folder = ws;
      const toolset: Toolset = {
        tools: [...page.tools, ...ws.tools],
        call: async (name, args) => {
          if (!own.has(name)) return page.call(name, args);
          step(
            name,
            name === "run"
              ? { command: String(args?.command || "").slice(0, 120) }
              : { file: String(args?.name || args?.path || "").slice(0, 120) },
          );
          return folder.call(name, args);
        },
      };
      goOn();
      const prompt = browsePrompt({ task: r.task, startUrl: r.start_url || "", language: lang(), from: r.from || "" });
      const dir = ws.dir;
      // The model at work: the Claude CLI in its cage, with these tools over MCP; or another provider's model, which is
      // handed them directly (llm/tool-loop.ts). The tools are the same, and neither has any other.
      const byCli = async () => {
        mcp = await startMcpServer(toolset);
        goOn();
        const config = folder.writeOwn(
          "mcp.json",
          JSON.stringify({ mcpServers: { browser: { type: "http", url: mcp.url, headers: { Authorization: `Bearer ${mcp.token}` } } } }),
        );
        return run({
          tag: "browse",
          prompt,
          work: "browse",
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
      };
      const res =
        run === runClaudeOnce && !opensFiles("browse")
          ? await workWithTools({
              work: "browse",
              prompt,
              toolset: {
                ...toolset,
                call: async (name, args) => {
                  const said = await toolset.call(name, args);
                  return name === "read_file" ? fitFilePictures(said) : said;
                },
              },
              signal: abort.signal,
              timeoutMs: RUN_MAX_MS,
              idleMs: MODEL_SILENCE_MS,
            })
          : await byCli();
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
      if (abort.signal.aborted) finish(r, "stopped", tx("browse.stopped"));
      else {
        r.error = String(e?.message || e).slice(0, 300);
        log.warn("browser/agent", "the run could not start", e);
        finish(r, "failed", tx("browse.failed", { error: r.error }));
      }
    } finally {
      over = true;
      halt();
      current?.handBack?.("");
      current = null;
      browser.setControl({ by: "owner", run: null });
      if (ws) {
        await ws.close().catch((e) => log.warn("browser/agent", "could not close the task's folder", e));
        ws.removeOwn("mcp.json");
      }
      browser.driver.release();
      writeTask({
        id: r.folder,
        task: r.task,
        created: earlier?.created ?? r.created,
        ended: Date.now(),
        status: r.status,
        saved: [...(earlier?.saved ?? []), ...r.saved].slice(-50),
        ...(r.from ? { from: r.from } : {}),
      });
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
      if (!verify(`browse:${r.id}:${decision}`, String(body.signature || ""))) return badSignature();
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
      current.abort.abort(); // from here the page tools act on nothing more
      current.halt();
      current.handBack?.("The owner stopped the run.");
      // The card and the window show it stopped at once; the model call ends a moment later (finish).
      r.status = "stopped";
      r.reason = undefined;
      browser.setControl({ by: "owner", run: null });
      emit(r, true);
      return { ok: true };
    }
    if (op === "give-back") {
      if (current?.run !== r || !current.handBack) return { ok: false, error: tx("browse.notWaiting") };
      current.handBack(String(body.note || "").slice(0, 500));
      return { ok: true };
    }
    return { ok: false, error: tx("browser.failed") };
  };

  /** The tasks whose folders are still here, for the master (it may go on with one: continue_task). */
  const recent = () =>
    listTasks()
      .slice(0, 5)
      .map((m) => ({
        id: m.id,
        task: m.task.slice(0, 200),
        status: m.status || "",
        ended: m.ended || 0,
        saved: (m.saved || []).slice(-5),
      }));

  return { propose, handle, recent, running: () => current?.run.id ?? null };
};
