# What runs when nobody is looking

The orchestrator does eight things by the clock: a backup, emptying the trash of deleted apps, a nightly
improvement pass over the apps, a nightly distillation of the chat into remembered facts, the master's
recurring tasks, the owner's reminders, the release of held notifications, and the scheduled runs of apps. All
eight are jobs of one scheduler inside the orchestrator process. When the orchestrator is not running, none of
them happens; [keep-running.md](keep-running.md) says how to keep it running. This page also covers what the
orchestrator tidies up when it starts, because the owner sees that as background work too.

All paths are under `orchestrator/`. Terms used below:

- **job**: a function registered with the scheduler under a name and an interval.
- **tick**: one pass of the scheduler over its jobs, every 60 seconds.
- **registry**: the folder of the OS's state files and installed app versions (`paths.registry()` in
  `config/paths.ts`).
- **file store**: where uploaded files are kept (`loadR2` in `storage/r2.mjs`): an R2 bucket when the vault
  holds its credentials, otherwise a local folder.
- **activity feed**: the list of what the OS did (`logActivity` in `activity/log.ts`), shown in the shell and
  kept in `activity.log`.

## 1. The scheduler

`createScheduler` (`runtime/scheduler.mjs`) is created once, in `createOrchestrator` (`server.mjs`). A job is
registered with `register(name, everyMs, run, { hour })`. `hour` is optional and pins the job to one local
hour of the day. Jobs are registered in code only: no setting, no route and no model adds or removes one.

`start(60 * 1000)` runs a tick at once and then every 60 seconds. For each job, in the order of registration,
`tick` does this:

1. It takes the time since the job's last run. A job that has never run counts as overdue by any measure.
2. Less than `everyMs`: skip.
3. The job has an `hour`, the local hour is another one, and less than two intervals have passed: skip.
4. Otherwise it stores the current time as the job's last run, saves the state file, and waits for `run`.

The last-run times are in `scheduler.json` in the registry, one number per job name. The file is read once,
when the scheduler is created, and written before each run. A write that fails is logged and the times stay
in memory.

What follows from that:

- **A failed run is not tried again.** The time is stored before the job runs. A job that throws writes one
  line to the activity feed (`job <name> failed: …`) and waits for its next interval. A failed backup is
  next tried a day later.
- **After a restart** the first tick runs at once, and every job whose interval has passed runs then. A job
  with no `hour` (the backup, the trash) that was missed while the orchestrator was down runs at start-up.
- **A missed pinned job** waits for its hour, unless two intervals have passed (40 hours for the nightly
  pass, 48 for the distillation): then it runs at the next tick, whatever the hour. After such a run at
  another hour, the run at the pinned hour is skipped until a full interval has passed again.
- **A first start** has no state file, so the backup, the trash, the nightly pass and the distillation all run within
  the first minute, whatever the hour.
- **One run per job, however much was missed.** Nothing counts missed runs.
- **A tick does not wait for the one before it.** While a slow job runs (a nightly build takes minutes), the
  following ticks run the other jobs. The slow job itself is not started again, because its time is stored.
- The hours of the pinned jobs and `PAI_NIGHTLY_MAX` are read when the orchestrator starts. A change needs a
  restart.

The scheduler has a `runNow(name)` function; nothing calls it. Four routes run a job's function directly, and
none of them changes the stored last-run time: `POST /backup/run`, `POST /improve/run`, `POST /distill/run`
and `POST /schedule/run` (`http/routes.ts`; each needs a session, see [routes.md](routes.md)).

No test covers `scheduler.mjs` on its own. `tests/isolation-test.mjs` starts an orchestrator and lets the
first tick fire.

## 2. The jobs

Eight jobs are registered: seven in `createOrchestrator`, one in `createScheduleSweep`
(`runtime/schedule-sweep.ts`).

| Job | Function | How often | Changed by | Model calls | Writes |
|---|---|---|---|---|---|
| `backup` | `runBackup` in `server.mjs`, `snapshot` in `storage/backup.mjs` | Every 24 hours, any hour | Nothing | None | A backup file, a copy in the file store, one activity line. Section 3 |
| `trash` | `pruneTrash` in `apps/lifecycle.ts` | Every 24 hours, any hour | Nothing | None | Removes apps deleted over 30 days ago, with what they kept ([files.md](files.md) section 7), and one activity line; a second one when files had to be left in the store |
| `nightly` | `runNightly` in `server.mjs` | Every 20 hours, in the local hour `PAI_NIGHTLY_HOUR` (3) | `PAI_NIGHTLY_HOUR`, `PAI_NIGHTLY_MAX` (2 apps; 0 = none) | A whole build per app, then one review call | New app versions, activity lines. Section 5 |
| `distill` | `runDistill` in `server.mjs`, `master/distill.mjs` | Every 24 hours, in the local hour `PAI_DISTILL_HOUR` (4) | `PAI_DISTILL_HOUR`, `PAI_LIGHT_MODEL` | None when the chat has nothing new, else one | `note` entities, `distill-state.json`. Section 6 |
| `tasks-sweep` | `sweep` in `master/tasks.mjs` | Every 60 seconds | Each task's own interval | One web lookup and one model call per task that is due | `tasks.json`, a chat line, a notification. Section 7 |
| `reminders` | `remindDue` in `master/tasks.mjs` | Every 30 seconds | Each reminder's own time | None | `tasks.json`, a chat line, a notification. [tasks.md](tasks.md) |
| `notify-flush` | `flushHeld` in `notify/notifications.ts` | Every 60 seconds | Quiet hours and the gap, in Settings → Notifications | None | One push message. Section 7 |
| `sched-sweep` | `sweepScheduled` in `runtime/schedule-sweep.ts` | Every 60 seconds | Each app's `every`; `PAI_SCHED_CONCURRENT`, `PAI_SCHED_TIMEOUT_MS` | None by the sweep; an app with the `ai` capability may ask a model | `sched-state.json`, and what each app writes. Section 4 |

Settings and their defaults are in `config/settings.ts`; [configuration.md](configuration.md) is generated
from it.

Not jobs: the event stream's ping every 20 seconds (`setInterval` in `createOrchestrator`), the repair of an
app after it reports a runtime error (started by the report, [build.md](build.md) section 7), and the deep
fuzz scan `runFuzzScan` (`build/improver.mjs`), which runs only on `POST /improve/fuzz`.

## 3. The backup

`snapshot` writes one JSON file with every row of five database tables (`TABLES` in `storage/backup.mjs`):

| Table | What it holds |
|---|---|
| `entities` | Everything stored as an entity, active or archived: the chat, remembered notes, the records apps keep through the `data` capability, the records of uploaded files, the home screen layout |
| `oplog` | The log of every change to an entity |
| `types` | The declared data types |
| `registry` | One row per installed app version: id, version, capabilities, signer, the path of its bundle, name, the code of its install (`lib/app-storage.ts`) |
| `app_kv` | What each app saves with the `storage` capability. Bytes are written as base64. In a backup since 2026-12-20; before that a restored database had every app's records and none of its own state |

**Not in a backup:**

- **Bookkeeping tables**: `requests`, `fixes` and the four usage tables (`storage/db.mjs` has the schema).
- **The apps themselves.** The `registry` rows name bundle folders; the folders, the installed web files
  and each app's source history are not copied.
- **The bytes of files.** Uploaded files, apps' files and pictures live in the file store. The backup holds
  only the `file` entities that describe them.
- **State files in the registry**: recurring tasks, pending approvals, context packs, the notification
  inbox and switches, the activity log, the scheduler's own state.
- **The key folder**: the vault, the signing keys, the push keys, the paired devices.
- **Services** and their data.

**Where it goes.** The file is `pai-<time>.json` in the backup folder (`paths.backups()`): `backups` under the
data folder by default, or `PAI_BACKUP_DIR`, or a `backups` folder beside the database when `PAI_DB` is set.
It is plain text, not encrypted. `snapshot` then puts the same text in the file store under
`backups/<file name>`:

- with R2 credentials in the vault, in the R2 bucket;
- without them, in the local folder of the file store (`PAI_BLOB_DIR`, else `blobs` in the key folder). That
  is a second copy on the SAME machine: it survives a damaged database, not the loss of the machine. The
  activity line says "local + file-store folder" (it used to say "R2 uploaded");
- with `PAI_FORCE_R2` set and no credentials, nowhere: only the first file is written.

A failed upload is named in the activity line and is not retried before the next backup.

**Retention.** The backup folder keeps the newest 7 files (`KEEP`); a run started by hand counts as one.
Nothing removes the copies in the file store: one is added per run, in the bucket or in the local folder. The
owner-signed reset (`purgeAll` in `storage/purge.mjs`) leaves the `backups/` prefix alone.

**Restore.** `node tools/restore-backup.mjs <backup.json> <new-database-file>` writes the rows of a backup
into a NEW database file (`restoreInto` in `storage/backup.mjs`); it refuses a file that exists and a file
that is not a backup. To use the result: stop the OS, put the file where the database lives
([configuration.md](configuration.md)), start the OS. `tests/backup-test.mjs` backs up a database, restores
it both ways and compares, bytes of an app's storage included.

What that gives back is the owner's data, not a working install. The restored `registry` rows name bundle
folders that are not in the backup: on a new machine the apps are listed and cannot run until they are
built again, and uploaded files have their records and no bytes. There is no route and no screen for a
restore, and nothing fetches a backup from the bucket for the owner (`fetchFromR2` exists and has no
caller).

## 4. Scheduled runs of apps

An app with `[capabilities.schedule]` in its manifest is run on the server at its interval, with no browser
and no screen. The capability is sensitive: a new one, or a shorter interval, needs the owner's signature
(`gainedSensitive`, `widenedScopes` in `runtime/capabilities.mjs`). [capabilities.md](capabilities.md) has the
manifest syntax.

### The sweep

`sweepScheduled` reads the newest version of every app (`db.allApps()`) and takes those whose capabilities
hold `schedule`. An app is due when the time since its last run is at least `everyMs(every)`: a number and
`s`, `m`, `h` or `d`, such as `"15m"`; anything unreadable means one hour. For a due app the sweep stores the
current time as its last run, saves `sched-state.json` in the registry, and calls `runScheduled` without
waiting for it.

- The sweep runs once a minute, so an `every` under a minute gives one run a minute.
- The last-run times are kept in memory; the file carries them across a restart. A save that fails is logged
  once and costs only that (`tests/schedule-sweep-test.mjs`).
- After a restart, or after the orchestrator was down, an app that is due runs once at the first sweep, not
  once per missed interval. An app with no stored time runs at the first sweep after it is installed.
- The time is stored before the run. When `runScheduled` refuses the run (see below), the run is lost and
  the app waits a full interval.

### One run

`runScheduled` (`createAppRunner` in `runtime/app-runtime.mjs`) refuses with a status and starts nothing when:
the same app is still running (`busy`), `PAI_SCHED_CONCURRENT` runs (default 2) are under way (`saturated`),
the app is unknown, its newest version has no `schedule`, or the stored bundle has no `web/app.js`.

Otherwise it starts one worker thread (`runtime/sched-worker.mjs`) for this run only. The worker loads
`web/app.js` from the stored bundle (not the installed copy), builds the app's imports from its capabilities
(`buildImports` in `runtime/app-imports.mjs`), calls `init`, then sends one event:
`{source:"schedule", epoch, h24, h12, minute, second, ampm, weekday, day, month, year}`, in the server's local
time. Each request the app makes is a message to the main thread, which answers through the same handlers a
request from the shell goes through, with the app's id taken from the run. Each answer is delivered to the
app as an event.

The run ends when:

| How | Status |
|---|---|
| No request is waiting for an answer | `ok` |
| 64 answers have been delivered (`MAX_ROUNDS`) | `ok` |
| The app could not be loaded, or `init` or the schedule event threw | `error`, with an activity line |
| The time limit passed | `timeout`, with an activity line. Waiting requests are answered with an error first |
| The worker ended by itself | `exit` |

An app that throws while handling an answer gets a log line and the run goes on. In every case the worker is
terminated, the app's storage writes are saved, and a `schedule-run` event goes to open pages.

**Limits.** The time limit is 30 seconds, or 180 seconds for an app with the `ai` or `connector` capability;
`PAI_SCHED_TIMEOUT_MS` replaces both. The worker's heap limit is 128 MB (`resourceLimits` in `runScheduled`);
[security-claims.md](security-claims.md) section 6 says what that limit does not cover. A JavaScript app also
runs under the limits of its engine ([app-runtime.md](app-runtime.md) section 3).

### What an app can do in a run

| Interface | In a scheduled run |
|---|---|
| `view`, `ui`, `canvas` | Accepted and dropped: there is no screen |
| `log` | Each line goes to the activity feed, cut to 200 characters. The same line twice in a row is shown once with a count |
| `storage` | The app's real storage, the same keys it has on screen, loaded when the run starts. A value may be 65536 bytes. Writes are saved when the run ends, through `handleAppKvSet` (`data/app-data.ts`) and its quotas; a write the quota refuses is dropped without a word |
| `scratch` | Memory of this run only |
| `data` | Reads come from a copy taken before the run: up to 1000 active records of each type the app may read. A commit is checked against the app's declared types in the worker, then sent to `handleData`, under the app's grants and the commit rate limit (`allowCommit` in `runtime/limits.ts`). The app is told the commit succeeded before the main thread has judged it |
| `net` | `get`, and `request` with GET, under the host list and the daily count. Any other method needs `write` and `background_write` (`handleNetRequest` in `runtime/cap-handlers.ts`) |
| `ai` | `handleAiAsk`, under the daily count |
| `files` | `put`, `get`, `delete`, `listKeys` through `handleFileOp`. `requestUpload` and `requestPhoto` return an error |
| `bucket`, `connector` | Through `handleBucketOp` and `handleConnectorOp`, as on screen |
| `location` | An error: no device is there to ask |
| `context` | An empty string |
| `notify` | Next paragraph |
| `player` | Nothing answers. A `play` call that is accepted leaves a request waiting, so the run ends at the time limit |

**Notifications.** `notify.post` writes an activity line and calls `notifyOwner` with the source
`app:<id>` and the app's name in front of the title. From there it is an ordinary notification: kept in the
inbox, sent to the owner's devices unless the source is switched off, held during quiet hours, and limited to
`PAI_PUSH_PER_HOUR` (6) and `PAI_PUSH_PER_DAY` (24) per app, after which the rest are dropped and the
activity feed says so. [push.md](push.md) describes the path to a device.

Tested by `tests/sched-runtime-test.mjs`: a run that fetches, stores and commits; the daily count and the
host list; a hung app stopped at the time limit; the sweep's timing; a notification handed to the sender.

## 5. The nightly improvement pass

`runNightly` does three things, in order. It needs a real build agent: in an orchestrator started without
`AGENT=1` it writes one line to the activity feed and does nothing (`tests/unattended-agent-test.mjs`). The
stand-in builder of such an orchestrator does not edit an app, it writes the starter template over it; until
2026-12-20 the pass would have published that. The same rule holds for a self-repair after a runtime error
(`healApp` in `build/flow.ts`).

**It picks apps.** `scanCandidates` (`build/improver.mjs`) lists every installed app for which one of these
is true:

- its id appears in `reports.log`, the file where runtime error reports are appended (`POST /reports`);
- the cached result of a fuzz scan for its current version holds faults (the cache is filled only by
  `POST /improve/fuzz`);
- its tier is `cards` and it is not a canvas app.

Apps with a build under way are left out, and the first `PAI_NIGHTLY_MAX` of the rest are taken, in the order
the database returns them. Nothing removes an app from the list after a pass: `reports.log` is never trimmed,
and the instruction below tells the agent to keep the tier. The same apps can be picked every night.

**It builds each one**, one after another, by calling `process_` (`build/pipeline.mjs`) with a `modify_app`
request marked `unattended: true`. The request text is fixed (`improveText`): fix remaining bugs, tidy what
is clearly messy, keep the design, the features and the tier, add no capability. The build is the standard
one of [build.md](build.md), with the builder the orchestrator was started with. Its outcomes:

- `published`: the new version is installed, signed by the agent alone. Then `reviewApp` takes a screenshot
  and asks a model for a verdict, which is written to the activity feed and, when it names issues, sent to
  open pages. The verdict changes nothing.
- `needs_owner`: the result gained or widened a sensitive capability. It is not installed and nothing is left
  waiting for approval.
- `no_change`, `failed`: nothing is installed. The activity feed has the status.

**It suggests a clean-up.** `staleApps` lists apps not opened for 30 days and the activity feed names up to
three. Nothing is deleted.

**What it may change without the owner.** The code of an app, within the capabilities the app already has.
Nobody approves that code; the owner finds a new version and a line in the activity feed. Old versions are
kept and can be reverted to (`POST /app/revert`). There is no automatic rollback.
[security-claims.md](security-claims.md) section 6 has the two rows: a nightly improvement cannot give an app
more, and it can change what the app does.

**Caps and cost.** At most `PAI_NIGHTLY_MAX` builds a night (default 2). Each is a whole build, with the model
calls of [build.md](build.md) section 9, plus one review call (`PAI_AGENT_MODEL`, 120 seconds) after a
publish. The daily repair limit `PAI_HEAL_PER_DAY` does not count nightly builds.

**What it does not get.** No checks after the install, no place in the build ledger, no cancel
([build.md](build.md) section 10).

[`design/overnight-improver.md`](design/overnight-improver.md) is the plan this was built from; it is not
reference.

## 6. The nightly distillation

`runDistill` reads up to 400 chat utterances newer than its cursor (`distill-state.json` in the registry) and
the last 20 activity lines. With no new utterance it returns without a model call. Otherwise it makes one call
to `PAI_LIGHT_MODEL` (`distillMemory`), which answers with a list of operations, and `applyMemoryOps` applies
them:

- add a `note` entity marked `source: "distill"`, at most 2000 characters;
- change or archive a note, only one the distiller wrote itself.

Notes the owner asked to be remembered are shown to the model and cannot be changed by it. The owner's style
rules are not shown and cannot be written (`withoutStyle`, `withoutStyleOps`). The cursor moves forward after
the operations are applied, also when there were none; when the call fails it stays, and the activity feed
has a line.

What the owner sees: a line in the activity feed when a note was added, changed or removed, and the notes
themselves in Settings. The master reads these notes on every later turn. [chat-turn.md](chat-turn.md)
describes the feature.

## 7. Recurring tasks and held notifications

**Recurring tasks.** `tasks-sweep` calls `sweep` once a minute; a flag in `createOrchestrator` skips the call
while the previous one is still running. What a task is, its limits and its cost are in
[tasks.md](tasks.md). One fact that page does not state: the daily limit on web lookups
(`PAI_RESEARCH_DAILY`, `allowResearch` in `runtime/limits.ts`) is checked only for a chat turn. A task's
lookups are not counted against it; a task is bounded by its own interval, the limit of 10 active tasks, and
its end date.

**Held notifications.** A notification raised during quiet hours, or sooner after the last one than the gap
the owner set, is kept in the inbox and put in a queue (`notifyOwner`). `notify-flush` calls `flushHeld` once
a minute; as soon as sending is allowed, the queue goes out as one message. The queue holds at most 50
entries and lives in memory: after a restart the held ones are still in the inbox and are not sent to a
device.

## 8. What the orchestrator does when it starts

`createOrchestrator` runs these before it serves a request. The owner did not ask for any of them.

| Step | Function | What it does |
|---|---|---|
| Pending approvals | `createPendingStore` in `build/pending-store.mjs` | Loads the builds that wait for the owner's signature. An entry whose bundle folder is gone is dropped |
| Orphan previews | `rollbackOrphanPreviews` in `build/publish.ts` | A build that tests its result installs it as a preview and leaves a marker in `.snaps` in the registry. A marker still there at start belongs to a build that died with the last process. The version that was installed before is put back, or nothing for a new app, and the marker is removed. A marker that cannot be read is deleted with a warning |
| Interrupted builds | `closeInterruptedBuilds` in `build/interrupted.ts` | Every row of the `requests` table still marked `building` is set to `failed`. Each gets an activity line and a chat line, which is stored and, with no page open, also becomes a notification |
| Due jobs | `scheduler.start` | Section 1 |
| Services | `resumeAllServices` in `services/services.ts` | When `podman` works and `PAI_NO_SERVICES` is not `1`: each enabled service is started again with the envelope the owner approved. One activity line per service |

An interrupted build is not started again. A nightly build and a repair after a runtime error have no row in
`requests`, so when a restart cuts one off nothing announces it; their preview, if one was installed, is still
taken back.

Not cleaned at start: a worktree folder left in the workspace by a build that died (`createWorktree` in
`build/worktree.ts` removes only a folder of the same app and version when it builds again), and the bundle
folder of a failed round in the registry ([build.md](build.md) section 6). Lost at a restart, because they
are kept in memory: the queue of held notifications and the per-source notification counts
(`notify/notifications.ts`).

[keep-running.md](keep-running.md) covers what restarts the orchestrator itself, and says that a restart
does not wait for a build.

## 9. Not enforced, not built, weak

Security claims are in [security-claims.md](security-claims.md) section 6, "Work that runs with nobody
watching". The rows that apply here, by their claim:

- A background run "holds no database, no network, no filesystem": not enforced.
- Its privileged calls go through the same checks as on-screen calls: enforced, with the weaker points the
  row lists (connector calls, bucket writes and file writes have no check for a run nobody watches; the
  bundle's signature is not verified).
- A hung run is stopped: enforced.
- Its memory is capped: not enforced.
- A repair or a nightly improvement cannot give an app more: enforced. It cannot change what the app does:
  not enforced.
- A recurring task's judge has no tools and a fixed answer shape: enforced.
- Web text cannot reach the owner as the OS: not enforced.
- A backup stays on the machine: not enforced.

Beyond those rows, from the sections above:

- A restore gives back database rows only (section 3): there is no way to rebuild a whole install from a
  backup.
- A backup leaves out the apps themselves, the bytes of files, the state files and the keys.
- Copies of the backup in the file store are never removed.
- A job that fails is not retried before its next interval, and nothing but one activity line says so.
- A scheduled run that is refused as `busy` or `saturated` is lost, not queued.
- A scheduled app is told a data commit succeeded before the commit is judged, and is not told when a
  storage write is refused.
- The nightly pass can pick the same apps every night, runs outside the build ledger, and is not checked
  after the install.
- Task lookups are not counted against the daily lookup limit.
- A restart loses held notifications, and announces only the interrupted builds that have a request row.

## 10. Where to look

| File | What is in it |
|---|---|
| `runtime/scheduler.mjs` | `createScheduler`: `register`, `tick`, the state file |
| `server.mjs` | `createOrchestrator`: the job registrations, `runBackup`, `runNightly`, `runDistill`, the start-up order |
| `storage/backup.mjs` | `snapshot`, `restoreInto`, `loadLocal`, `fetchFromR2` |
| `storage/r2.mjs` | `loadR2`: which file store a backup copy goes to |
| `storage/db.mjs` | The database tables, to compare with what a backup holds |
| `runtime/schedule-sweep.ts` | `sweepScheduled`, the last-run times of apps, the storage a run reads and writes |
| `runtime/app-runtime.mjs` | `runScheduled`: the worker, the time limit, the answers to an app's requests |
| `runtime/sched-worker.mjs` | The worker: loading the app, the schedule event, when a run is done |
| `runtime/app-imports.mjs` | `buildImports`: what each interface does in a server-side run |
| `runtime/cap-handlers.ts` | The network, AI and file handlers, with the check for a run nobody watches |
| `build/improver.mjs` | `scanCandidates`, `staleApps`, `reviewApp`, `improveText`, `runFuzzScan` |
| `build/pipeline.mjs` | `process_`: what `unattended` changes; `heal` |
| `master/distill.mjs` | `distillMemory`, `applyMemoryOps` |
| `master/tasks.mjs` | `sweep`, `run` and the limits of a task |
| `notify/notifications.ts` | `notifyOwner`, `flushHeld`, quiet hours, the per-source limits |
| `build/interrupted.ts`, `build/publish.ts`, `build/pending-store.mjs` | The start-up clean-ups |
| `config/settings.ts` | `PAI_NIGHTLY_HOUR`, `PAI_NIGHTLY_MAX`, `PAI_DISTILL_HOUR`, `PAI_SCHED_CONCURRENT`, `PAI_SCHED_TIMEOUT_MS` |
| `tests/sched-runtime-test.mjs`, `tests/schedule-sweep-test.mjs`, `tests/tasks-test.mjs`, `tests/distill-test.mjs`, `tests/push-source-test.mjs` | What is tested |
