// A deterministic, general-purpose job scheduler — the KERNEL for all periodic /
// time-based work. It is NOT master-controlled: critical jobs (backup, health
// checks) are code-registered and fire reliably regardless of the LLM. The master
// can later ride ON TOP for discretionary CONTENT (a nightly tick asks it "what,
// if anything, to improve"), but it can never skip the mechanism or a safety job.
//
// Jobs beyond backup this is built for: overnight self-improve pass, fuzz re-scan
// on contract change, habit/preference distill, reminders-due, declutter nudge,
// daily digest. Register a function + an interval; that's it.
import { writeJsonAtomic } from "../lib/json-file.ts";
import { log } from "../lib/log.ts";
import { paths } from "../config/paths.ts";
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { REPO } from "../build/pipeline.mjs";
import { makeT } from "../i18n/i18n.mjs";
import { MESSAGES } from "../i18n/messages/core.mjs";

const t = makeT(MESSAGES);

const STATE = paths.registry("scheduler.json");

export const createScheduler = ({ logActivity = () => {} } = {}) => {
  let state = {};
  try {
    state = JSON.parse(readFileSync(STATE, "utf8"));
  } catch {
    /* not there or not valid JSON: keep the default */
  }
  const save = () => {
    try {
      writeJsonAtomic(STATE, state);
    } catch (e) {
      log.warn("runtime/scheduler", "writeFileSync failed", e);
    }
  };
  const jobs = [];
  let timer = null;

  /** Register a recurring job. `run` may be async; errors are caught + logged.
   * opts.hour (0–23) pins it to a time of day (e.g. a nightly pass at 3am): it only
   * fires during that local hour — unless it's badly overdue (missed ~2 cycles, e.g.
   * the VM was off at that hour), in which case it catches up regardless. */
  const register = (name, everyMs, run, opts = {}) => {
    jobs.push({ name, everyMs, run, hour: opts.hour });
  };

  const tick = async () => {
    const now = Date.now();
    for (const j of jobs) {
      const elapsed = now - (state[j.name] || 0);
      if (elapsed < j.everyMs) continue;
      const overdue = elapsed >= j.everyMs * 2;
      if (j.hour != null && !overdue && new Date().getHours() !== j.hour) continue;
      state[j.name] = now;
      save();
      try {
        await j.run();
      } catch (e) {
        logActivity("sched", t("job.failed", { name: j.name, error: String((e && e.message) || e).slice(0, 140) }));
      }
    }
  };

  return {
    register,
    runNow: (name) => {
      const j = jobs.find((x) => x.name === name);
      return j ? j.run() : null;
    },
    start: (tickMs = 15 * 60 * 1000) => {
      if (timer) return;
      timer = setInterval(tick, tickMs);
      if (timer.unref) timer.unref();
      tick(); // fire anything already due on boot (e.g. first backup)
    },
    stop: () => {
      if (timer) clearInterval(timer);
      timer = null;
    },
  };
};
