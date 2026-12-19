// Tests for the master's recurring tasks (tasks.mjs): proposal → owner's decision → runs → what is told.
// The web lookup and the model are stand-ins, the clock is virtual. Run: node orchestrator/tests/tasks-test.mjs
import "./test-env.mjs"; // FIRST: throwaway folders + the write guard
import { createTasks, taskEveryMs, MAX_ACTIVE, MAX_FAILS } from "../master/tasks.mjs";
import { judgePrompt } from "../prompts/master/task-judge.ts";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

let pass = 0,
  fail = 0;
const ok = (c, m) => {
  console.log((c ? "ok    " : "FAIL  ") + m);
  c ? pass++ : fail++;
};
const dir = mkdtempSync(join(tmpdir(), "pai-tasks-"));
let clock = Date.parse("2026-12-11T08:00:00Z");
const H = 3600000;
let nextFind = { ok: true, summary: "Giá vé SGN-HAN ngày 20/12: 1.450.000đ" },
  nextVerdict = null,
  events = [],
  asked = [],
  n = 0;
const tasks = createTasks({
  file: join(dir, "tasks.json"),
  now: () => clock,
  newId: () => "t-" + ++n,
  research: async (q) => {
    asked.push(q);
    return nextFind;
  },
  judge: async (p) => (nextVerdict === "garbage" ? { ok: true, text: "tôi không chắc" } : { ok: true, text: JSON.stringify(nextVerdict) }),
  onEvent: (e) => events.push(e),
});
try {
  ok(taskEveryMs("4h") === 4 * H && taskEveryMs("30m") === 1800000 && taskEveryMs("1d") === 24 * H, "intervals parse");
  ok(
    taskEveryMs("5m") === null && taskEveryMs("30d") === null && taskEveryMs("soon") === null,
    "too often, too rare and nonsense are refused",
  );

  ok(
    tasks.propose({ title: "x", prompt: "y", every: "1m" }).ok === false &&
      tasks.propose({ title: "", prompt: "y", every: "4h" }).ok === false,
    "a proposal needs a title, a job and a sane interval",
  );
  let r = tasks.propose({ title: "Giá vé SGN-HAN", prompt: "Kiểm tra giá vé máy bay rẻ nhất SGN đi HAN ngày 20/12", every: "4h", days: 7 });
  const id = r.task.id;
  ok(r.ok && r.task.status === "proposed" && r.task.nextRun === null, "the master's proposal is stored, not running");
  ok((await tasks.sweep()) === 0 && asked.length === 0, "a proposal does NOTHING until the owner approves");
  ok((await tasks.run(id)).ok === false, "…not even when run by hand");

  r = tasks.decide(id, true);
  ok(
    r.ok && r.task.status === "active" && r.task.until === new Date(clock + 7 * 24 * H).toISOString(),
    "approval makes it active, with its end date",
  );
  nextVerdict = {
    notify: true,
    title: "Giá hiện tại 1.450.000đ",
    body: "Vé rẻ nhất ngày 20/12 là 1.450.000đ.",
    state: "1450000",
    done: false,
  };
  ok((await tasks.sweep()) === 1 && asked[0].includes("SGN đi HAN"), "the first run is due at once and looks up the owner's words");
  ok(
    events.length === 1 && events[0].kind === "result" && events[0].title === "Giá hiện tại 1.450.000đ",
    "the first run tells the owner the starting point",
  );
  ok(
    tasks.get(id).state === "1450000" && tasks.get(id).runs === 1 && tasks.get(id).nextRun === new Date(clock + 4 * H).toISOString(),
    "it remembers what it saw and when to look again",
  );
  ok((await tasks.sweep()) === 0, "not due again before the interval");

  clock += 4 * H;
  nextVerdict = { notify: false, title: "", body: "", state: "1450000", done: false };
  await tasks.sweep();
  ok(
    events.length === 1 && tasks.get(id).runs === 2 && tasks.get(id).last.told === false,
    "nothing changed → the run is recorded, the owner is NOT told",
  );
  ok(judgePrompt(tasks.get(id), "x", "Vietnamese").includes("1450000"), "the next run is shown what the last one noted");

  clock += 4 * H;
  nextVerdict = { notify: true, title: "Giảm còn 1.190.000đ", body: "Giá vừa giảm 260.000đ.", state: "1190000", done: false };
  await tasks.sweep();
  ok(events.length === 2 && events[1].body === "Giá vừa giảm 260.000đ.", "a change is told");

  r = tasks.set(id, "pause");
  clock += 4 * H;
  ok(r.ok && (await tasks.sweep()) === 0, "a paused task does not run");
  ok(tasks.set(id, "resume").ok && (await tasks.sweep()) === 1, "resumed, it runs again");

  // failures: recorded, and after a few in a row the task pauses itself and says so once
  nextFind = { ok: false, error: "search is down" };
  for (let i = 0; i < MAX_FAILS; i++) {
    clock += 4 * H;
    await tasks.sweep();
  }
  ok(
    tasks.get(id).status === "paused" &&
      events.filter((e) => e.kind === "paused").length === 1 &&
      tasks.get(id).last.error === "search is down",
    `after ${MAX_FAILS} failed runs in a row the task pauses and the owner is told why, once`,
  );
  nextFind = { ok: true, summary: "…" };
  nextVerdict = "garbage";
  tasks.set(id, "resume");
  await tasks.sweep();
  ok(
    tasks.get(id).last.ok === false && tasks.get(id).fails === 1,
    "an answer that is not the expected shape counts as a failed run, tells nothing",
  );

  // the end: by date, or because the run says there is nothing left to watch
  nextVerdict = { notify: false, title: "", body: "", state: "", done: false };
  clock += 8 * 24 * H;
  await tasks.sweep();
  ok(tasks.get(id).status === "done" && events.some((e) => e.kind === "ended"), "past its end date it runs one last time and ends");
  r = tasks.propose({ title: "Bản mới", prompt: "Báo khi bản 2.0 ra", every: "1d" });
  tasks.decide(r.task.id, true);
  nextVerdict = { notify: true, title: "Đã ra", body: "Bản 2.0 ra hôm nay.", state: "", done: true };
  await tasks.sweep();
  ok(tasks.get(r.task.id).status === "done" && tasks.get(r.task.id).nextRun === null, "a run that says it is finished ends the task");

  r = tasks.propose({ title: "Từ chối", prompt: "x", every: "1d" });
  ok(tasks.decide(r.task.id, false).removed && !tasks.get(r.task.id), "a refused proposal is gone");
  for (let i = 0; i < MAX_ACTIVE; i++) {
    const p = tasks.propose({ title: "t" + i, prompt: "p", every: "1d" });
    tasks.decide(p.task.id, true);
  }
  r = tasks.propose({ title: "thừa", prompt: "p", every: "1d" });
  ok(tasks.decide(r.task.id, true).ok === false, `no more than ${MAX_ACTIVE} active tasks`);
} finally {
  rmSync(dir, { recursive: true, force: true });
}
console.log(`\n${pass}/${pass + fail} checks passed`);
process.exit(fail ? 1 : 0);
