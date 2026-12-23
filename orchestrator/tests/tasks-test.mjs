// Tests for the master's recurring tasks (tasks.mjs): proposal → owner's decision → runs → what is told.
// The web lookup and the model are stand-ins, the clock is virtual. Run: node orchestrator/tests/tasks-test.mjs
import "./test-env.mjs"; // FIRST: throwaway folders + the write guard
process.env.TZ = "America/Los_Angeles"; // a clock that changes twice a year, for the reminders below
import {
  createTasks,
  taskEveryMs,
  reminderAtMs,
  localStamp,
  nextReminderMs,
  MAX_ACTIVE,
  MAX_FAILS,
  MAX_REMINDERS,
  KEEP_DONE_REMINDERS,
} from "../master/tasks.mjs";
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
let tasks = createTasks({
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

  // ── reminders: a text told at its time. No proposal, no lookup, no model. A list of their own here, so
  // the tasks above (all due by now) do not run in between. ──
  const M = 60000;
  const all = tasks;
  tasks = createTasks({
    file: join(dir, "reminders.json"),
    now: () => clock,
    newId: () => "t-" + ++n,
    research: async (q) => (asked.push(q), nextFind),
    judge: async () => ({ ok: true, text: JSON.stringify(nextVerdict) }),
    onEvent: (e) => events.push(e),
  });
  ok(all.remindDue() === 0, "a list with only tasks has no reminder to say");
  clock = reminderAtMs("2027-03-01T09:00");
  ok(localStamp(clock) === "2027-03-01T09:00", "a time is read and written on the machine's own clock");
  ok(
    reminderAtMs("2027-02-30T09:00") === null && reminderAtMs("2027-03-01 09:00") === null && reminderAtMs("2027-03-01T25:00") === null,
    "a date that does not exist, or another shape, is not a time",
  );
  events = [];
  asked = [];
  ok(
    tasks.remind({ text: "", at: "2027-03-01T10:00" }).ok === false &&
      tasks.remind({ text: "x", at: "tomorrow" }).ok === false &&
      tasks.remind({ text: "x", at: "2027-03-01T10:00", every: "1m" }).ok === false &&
      tasks.remind({ text: "x", at: "2027-03-01T10:00", every: "often" }).ok === false,
    "a reminder needs words, a real time and a sane repeat",
  );
  r = tasks.remind({ text: "x", at: "2027-03-01T08:00" });
  ok(r.ok === false && /passed/.test(r.error), "a time that has passed is refused, and the error says so");
  r = tasks.remind({ text: "Gọi cho An về hợp đồng", at: "2027-03-01T09:10" });
  const rid = r.task.id;
  ok(
    r.ok && r.task.kind === "reminder" && r.task.status === "active" && r.task.nextRun === new Date(clock + 10 * M).toISOString(),
    "a reminder is set at once, with no approval",
  );
  ok(tasks.remindDue() === 0 && events.length === 0, "before its time nothing is said");
  ok((await tasks.sweep()) === 0 && (await tasks.run(rid)).ok === false && asked.length === 0, "a reminder never looks anything up");
  clock += 10 * M;
  ok(
    tasks.remindDue() === 1 && events.length === 1 && events[0].kind === "reminder" && events[0].title === "Gọi cho An về hợp đồng",
    "at its time the owner is told the text as it was given",
  );
  ok(
    tasks.get(rid).status === "done" && tasks.get(rid).nextRun === null && tasks.remindDue() === 0,
    "a reminder for one time is said once",
  );

  // repeating: every day at the same clock time, across the day the clocks change (2027-03-14 in this zone)
  clock = reminderAtMs("2027-03-12T07:00");
  r = tasks.remind({ text: "Uống thuốc", at: "2027-03-13T08:00", every: "1d" });
  const daily = r.task.id;
  const said = [];
  for (let i = 0; i < 3; i++) {
    clock = Date.parse(tasks.get(daily).nextRun);
    said.push(localStamp(clock));
    tasks.remindDue();
  }
  ok(
    said.join() === "2027-03-13T08:00,2027-03-14T08:00,2027-03-15T08:00" && tasks.get(daily).status === "active",
    "a daily reminder stays at the same time of day when the clocks change",
  );
  ok(
    nextReminderMs(reminderAtMs("2027-03-01T09:00"), "2h", reminderAtMs("2027-03-01T14:30")) === reminderAtMs("2027-03-01T15:00") &&
      nextReminderMs(reminderAtMs("2027-03-01T09:00"), "1w", reminderAtMs("2027-03-01T09:00")) === reminderAtMs("2027-03-08T09:00"),
    "the next time is the first one after now",
  );
  // the OS was off for four days: said once, late, and then back on its own times
  events = [];
  clock = reminderAtMs("2027-03-20T13:00");
  ok(
    tasks.remindDue() === 1 && events.length === 1 && localStamp(Date.parse(tasks.get(daily).nextRun)) === "2027-03-21T08:00",
    "reminders missed while the OS was off are said once, not once per day missed",
  );
  ok(tasks.set(daily, "pause").ok, "a reminder can be paused");
  clock = reminderAtMs("2027-03-25T12:00");
  ok(tasks.remindDue() === 0, "a paused reminder says nothing");
  events = [];
  ok(
    tasks.set(daily, "resume").ok && tasks.remindDue() === 0 && localStamp(Date.parse(tasks.get(daily).nextRun)) === "2027-03-26T08:00",
    "resumed, it waits for its next time (what passed while paused is not said late)",
  );
  ok(tasks.set(daily, "delete").removed && !tasks.get(daily), "a reminder can be deleted");

  // bounds: reminders do not use up the ten task places, have their own limit, and old ones are cleared away
  nextVerdict = { notify: false, title: "", body: "", state: "", done: false };
  for (let i = 0; i < 12; i++) tasks.remind({ text: "p" + i, at: localStamp(clock + 30 * 24 * 3600000) });
  let approved = 0;
  for (let i = 0; i < MAX_ACTIVE; i++)
    approved += tasks.decide(tasks.propose({ title: "t" + i, prompt: "p", every: "1d" }).task.id, true).ok;
  ok(approved === MAX_ACTIVE, "waiting reminders do not use up the places of the tasks");
  for (const t of tasks.list()) if (/^p\d+$/.test(t.prompt) && t.kind === "reminder") tasks.set(t.id, "delete");
  for (let i = 0; i < KEEP_DONE_REMINDERS + 5; i++) {
    tasks.remind({ text: "r" + i, at: localStamp(clock + M) });
    clock += 2 * M;
    tasks.remindDue();
  }
  tasks.remind({ text: "one more", at: localStamp(clock + M) });
  ok(
    tasks.list().filter((t) => t.kind === "reminder" && t.status === "done").length === KEEP_DONE_REMINDERS,
    `only the last ${KEEP_DONE_REMINDERS} reminders already said are kept`,
  );
  let set = 1;
  while (tasks.remind({ text: "w" + set, at: localStamp(clock + 3600000) }).ok && set < 200) set++;
  ok(set === MAX_REMINDERS, `no more than ${MAX_REMINDERS} reminders wait at a time`);
} finally {
  rmSync(dir, { recursive: true, force: true });
}
console.log(`\n${pass}/${pass + fail} checks passed`);
process.exit(fail ? 1 : 0);
