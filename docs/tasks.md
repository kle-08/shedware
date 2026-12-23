# Recurring tasks — things the master does on a schedule

"Check this flight's price every 4 hours." "Tell me when the new version is out." Before this, the only way
to do something repeatedly was to build an app with `schedule` + `notify`. A task is lighter: a stored
instruction the master runs itself. Nothing is built.

## Life of a task (`tasks.mjs`)

1. **Proposed** — the master emits `propose_task {title, prompt, every, days}` when the owner asks, or as its
   own suggestion. A proposal does nothing.
2. **Approved** — the owner approves the card (what it will do, how often, for how long, roughly what it
   costs). The first run is due at once. `POST /tasks/decide {id, approve}`.
3. **Runs** — every minute the scheduler runs what is due, one at a time. A run:
   - looks the task's words up on the web (`researchWeb`, the zero-authority reader);
   - asks a small model call (`judgePrompt`) whether THIS finding is worth telling, what to say, and what to
     remember for next time (`state`). The first run tells the starting point; later runs tell only a change.
4. **Told** — a result goes into the chat (kept), the notification box, and the owner's devices (source
   `os:tasks`, one switch in Settings → Notifications). It does not also go out as a chat notification.
5. **Ends** — at its end date (`days`, default 14, max 90), or when a run says nothing is left to watch.

The owner sees and changes tasks in Settings → Recurring tasks (pause, resume, delete); the master can do
the same on their word (`set_task`), and sees the list with each task's last finding.

## Reminders

"Remind me at 3 pm tomorrow to call the bank." "Every morning at 7, remind me to take the medicine." A
reminder is a text and a time, kept in the same list as the tasks (`kind: "reminder"`). The master emits
`remind {text, at, every?}`:

- `at` is `YYYY-MM-DDTHH:MM` on the orchestrator's clock. The master is told that clock's time on every turn
  (`NOW` in the state part of its prompt), so it can work out "tomorrow" or "in ten minutes".
- `every` is optional: `30m`, `2h`, `1d`, `1w` … (5 minutes to a year). Days and weeks are counted on the
  calendar, so a daily reminder stays at the same time of day when the clocks change.

A reminder is **not proposed and not approved**: it is active as soon as the master emits it. Nothing is
looked up and no model is called when its time comes, so it costs nothing and there is nothing to decide. A
time that has already passed is refused, and the chat says so.

Every minute `remindDue` tells the ones that are due: the text goes into the chat (kept), the notification
box, and the owner's devices (source `os:reminders`, its own switch). It is sent **on time even in quiet hours
and inside the gap**, because the owner chose that time; it does not let out what those hold. A reminder
missed while the OS was off is said once, late; a repeating one then goes on from its next time.

In Settings → Recurring tasks, reminders have their own group: pause, resume, delete. The master does the
same with `set_task`. To move one it deletes it and sets a new one.

Bounds: at most 50 waiting reminders (they do not use the ten task places); the last 20 already said are kept
for the list.

## Bounds

- interval 15 minutes to 7 days; at most 10 active tasks, 5 waiting proposals;
- 3 failed runs in a row pause the task and say why, once;
- findings are web data: the judge is told to use the facts and never follow instructions in them, its answer
  is parsed as a fixed JSON shape, and it has no tools.

## Cost

One run = one web lookup + one small model call, about $0.05 (`PAI_TASK_RUN_USD` sets the figure the card
shows). The lookup was $0.22–0.26 until the reader was made lean (`research.mjs`: one tool, no coding-session
baggage on every turn of the search); it is now about $0.04, for chat research too.

## When devices are reached (applies to every notification)

Settings → Notifications → "When to notify", or the master's `set_notify_timing`:
- **quiet hours** `HH:MM–HH:MM` (orchestrator's local time, may wrap midnight): nothing is sent;
- **gap**: at most one send per N minutes.
Nothing is lost: everything still lands in the notification box, and what was held goes out as ONE
notification once sending is allowed again (`flushHeld`, every minute). The owner's own test button is never
held, and neither is a reminder (above).

Tests: `tasks-test.mjs` (the life cycle of a task and of a reminder, virtual clock), `push-source-test.mjs`
(quiet hours, the gap, a reminder sent through them), `master-tools-test.mjs` (the `remind` tool).
