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
notification once sending is allowed again (`flushHeld`, every minute). The owner's own test button is never held.

Tests: `tasks-test.mjs` (the life cycle, virtual clock), `push-source-test.mjs` (quiet hours, the gap).
