// Recurring tasks the master runs on its own (docs/tasks.md): "check the price of this flight every 4 hours",
// "tell me when the new version is out". A task is a stored instruction, not an app — nothing is built.
//
// A task exists only after the OWNER approved it: the master may PROPOSE one (from a request, or as its own
// suggestion), and a proposal does nothing until approved. Each run looks the thing up on the web, then a
// small model call decides whether THIS finding is worth telling the owner, and what to remember for the
// next run. Runs are bounded: a minimum interval, a cap on active tasks, an end date, and a pause after
// repeated failures.
import { readFileSync, writeFileSync, renameSync } from "node:fs";
import { judgePrompt } from "../prompts/master/task-judge.ts";

export const MIN_EVERY_MS = 15 * 60 * 1000;
export const MAX_EVERY_MS = 7 * 24 * 3600 * 1000;
export const MAX_ACTIVE = 10,
  MAX_PROPOSED = 5,
  MAX_DAYS = 90,
  DEFAULT_DAYS = 14,
  MAX_FAILS = 3;

/** "4h" | "30m" | "1d" → ms, clamped to what a task may ask for; null when it is not an interval. */
export const taskEveryMs = (s) => {
  const m = String(s || "")
    .trim()
    .match(/^(\d+)\s*(m|h|d)$/);
  if (!m) return null;
  const ms = Number(m[1]) * { m: 60000, h: 3600000, d: 86400000 }[m[2]];
  return ms >= MIN_EVERY_MS && ms <= MAX_EVERY_MS ? ms : null;
};

const clip = (s, n) => {
  const t = String(s == null ? "" : s)
    .replace(/\s+/g, " ")
    .trim();
  return t.length > n ? t.slice(0, n - 1) + "…" : t;
};

const firstJson = (text) => {
  const s = String(text || ""),
    a = s.indexOf("{"),
    b = s.lastIndexOf("}");
  if (a < 0 || b <= a) return null;
  try {
    return JSON.parse(s.slice(a, b + 1));
  } catch {
    return null;
  }
};

/**
 * @param {Object} deps
 * @param {string} deps.file where the tasks are kept (JSON)
 * @param {(query:string)=>Promise<{ok:boolean, summary?:string, error?:string}>} deps.research
 * @param {(prompt:string)=>Promise<{ok:boolean, text?:string, error?:string}>} deps.judge
 * @param {(event:{kind:"result"|"ended"|"paused", task:Object, title:string, body:string})=>void} deps.onEvent
 * @param {()=>number} [deps.now]
 * @param {()=>string} [deps.langName]
 * @param {()=>string} [deps.newId]
 */
export const createTasks = ({
  file,
  research,
  judge,
  onEvent = () => {},
  now = () => Date.now(),
  langName = () => "Vietnamese",
  newId = () => "t-" + Math.random().toString(36).slice(2, 10),
}) => {
  const load = () => {
    try {
      const a = JSON.parse(readFileSync(file, "utf8"));
      return Array.isArray(a) ? a : [];
    } catch {
      return [];
    }
  };
  const save = (list) => {
    const tmp = file + ".tmp";
    writeFileSync(tmp, JSON.stringify(list, null, 1));
    renameSync(tmp, file);
  };
  const running = new Set();
  const iso = (ms) => new Date(ms).toISOString();

  const list = () => load();
  const get = (id) => load().find((t) => t.id === id) || null;
  const patch = (id, fn) => {
    const all = load();
    const t = all.find((x) => x.id === id);
    if (!t) return null;
    fn(t);
    save(all);
    return t;
  };

  /** The master's proposal. Nothing runs until `decide(id, true)`. */
  const propose = ({ title, prompt, every, days, notify } = {}) => {
    const p = clip(prompt, 600),
      ti = clip(title, 60);
    if (!p || !ti) return { ok: false, error: "a task needs a title and what to do" };
    if (!taskEveryMs(every)) return { ok: false, error: "the interval must be between 15 minutes and 7 days (e.g. 30m, 4h, 1d)" };
    const all = load();
    if (all.filter((t) => t.status === "proposed").length >= MAX_PROPOSED)
      return { ok: false, error: "too many proposals are already waiting for the owner" };
    const d = Math.min(Math.max(Math.round(Number(days) || DEFAULT_DAYS), 1), MAX_DAYS);
    const task = {
      id: newId(),
      title: ti,
      prompt: p,
      every: String(every).replace(/\s+/g, ""),
      days: d,
      notify: notify === "always" ? "always" : "change",
      status: "proposed",
      created: iso(now()),
      runs: 0,
      fails: 0,
      state: "",
      lastRun: null,
      nextRun: null,
      until: null,
      last: null,
    };
    all.push(task);
    save(all);
    return { ok: true, task };
  };

  /** The owner's answer to a proposal. Approve → it is active and its first run is due now. */
  const decide = (id, approve) => {
    const all = load(),
      t = all.find((x) => x.id === id);
    if (!t || t.status !== "proposed") return { ok: false, error: "no such proposal" };
    if (!approve) {
      save(all.filter((x) => x.id !== id));
      return { ok: true, removed: true, task: t };
    }
    if (all.filter((x) => x.status === "active").length >= MAX_ACTIVE)
      return { ok: false, error: `at most ${MAX_ACTIVE} tasks can be active` };
    t.status = "active";
    t.nextRun = iso(now());
    t.until = iso(now() + t.days * 86400000);
    save(all);
    return { ok: true, task: t };
  };

  /** pause | resume | delete an approved task (the owner in Settings, or the master on their word). */
  const set = (id, action) => {
    const all = load(),
      t = all.find((x) => x.id === id);
    if (!t) return { ok: false, error: "no such task" };
    if (action === "delete") {
      save(all.filter((x) => x.id !== id));
      return { ok: true, removed: true, task: t };
    }
    if (action === "pause" && t.status === "active") {
      t.status = "paused";
    } else if (action === "resume" && t.status === "paused") {
      if (all.filter((x) => x.status === "active").length >= MAX_ACTIVE)
        return { ok: false, error: `at most ${MAX_ACTIVE} tasks can be active` };
      t.status = "active";
      t.fails = 0;
      t.nextRun = iso(now());
      if (!t.until || Date.parse(t.until) <= now()) t.until = iso(now() + t.days * 86400000);
    } else return { ok: false, error: "that cannot be done to this task now" };
    save(all);
    return { ok: true, task: t };
  };

  /** One run. Never throws: a failure is recorded on the task. */
  const run = async (id) => {
    const t0 = get(id);
    if (!t0 || t0.status !== "active") return { ok: false, error: "not an active task" };
    if (running.has(id)) return { ok: false, error: "already running" };
    running.add(id);
    try {
      let verdict = null,
        error = "";
      const found = await research(t0.prompt).catch((e) => ({ ok: false, error: String((e && e.message) || e) }));
      if (!found || !found.ok) error = clip((found && found.error) || "the lookup failed", 200);
      else {
        const j = await judge(judgePrompt(t0, found.summary, langName())).catch((e) => ({
          ok: false,
          error: String((e && e.message) || e),
        }));
        verdict = j && j.ok ? firstJson(j.text) : null;
        if (!verdict || typeof verdict !== "object") error = clip((j && j.error) || "the run gave no usable answer", 200);
      }
      const at = now();
      if (error) {
        const t = patch(id, (x) => {
          x.fails = (x.fails || 0) + 1;
          x.lastRun = iso(at);
          x.nextRun = iso(at + taskEveryMs(x.every));
          x.last = { at: iso(at), ok: false, error };
          if (x.fails >= MAX_FAILS) x.status = "paused";
        });
        if (t && t.status === "paused") onEvent({ kind: "paused", task: t, title: t.title, body: error });
        return { ok: false, error };
      }
      const title = clip(verdict.title, 60),
        body = clip(verdict.body, 300);
      const tell = !!(title || body) && (t0.notify === "always" || verdict.notify === true);
      const ended = verdict.done === true || (t0.until && Date.parse(t0.until) <= at);
      const t = patch(id, (x) => {
        x.runs = (x.runs || 0) + 1;
        x.fails = 0;
        x.lastRun = iso(at);
        x.nextRun = ended ? null : iso(at + taskEveryMs(x.every));
        x.state = clip(verdict.state, 400);
        x.last = { at: iso(at), ok: true, told: tell, title, body };
        if (ended) x.status = "done";
      });
      if (tell) onEvent({ kind: "result", task: t, title, body });
      if (ended) onEvent({ kind: "ended", task: t, title: t.title, body: "" });
      return { ok: true, told: tell, ended: !!ended, title, body };
    } finally {
      running.delete(id);
    }
  };

  /** Run what is due, one at a time (called every minute). Returns how many ran. */
  const sweep = async () => {
    const at = now();
    let n = 0;
    for (const t of load()) {
      if (t.status !== "active" || !t.nextRun || Date.parse(t.nextRun) > at) continue;
      await run(t.id);
      n++;
    }
    return n;
  };

  return { list, get, propose, decide, set, run, sweep };
};
