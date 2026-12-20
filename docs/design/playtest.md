> **Replaced on 2026-12-20 by a page of the same name, [`../playtest.md`](../playtest.md), written from the code. Kept as it was written; it is not a description of the code today.**
> Several statements in it are no longer true.
> What is true now: the reference pages listed in [`docs/README.md`](../README.md).

# Playtest harness (build-loop leg 1)

## Problem

The build pipeline cannot *run* what it builds — it can only *look at one frame*:

- Canvas games: `feedback-loop.mjs` builds, takes ONE screenshot, a vision critic judges a
  still image. It never presses a key, never advances the game a single tick, so any bug that
  only appears through play (the countdown never decrements, the player never moves, a win state
  never fires) is invisible.
- View apps: `host-web/e2e/flow-run.mjs` opens the app in a real browser and drives the DOM
  (fill/click/expect). This is good for *render fidelity* (CSS, layout, the `[hidden]` traps) but
  it is slow (full chromium), text-only on asserts, and cannot step a virtual clock or inspect
  what the app wrote to `data`.

Because the pipeline has no ground truth from actually running the app, the master keeps
mis-diagnosing ("a view app has no JS so it can't…", "the timer can't tick", "the form can't
generate"). Every one of those was a case where *running it N steps and reading the result* would
have shown the truth.

The playtest harness gives the pipeline (and the master) that ground truth: **drive the real WASM
through a scripted sequence of events and return a structured trace of everything it did.**

## What it is NOT

- Not a replacement for `flow-run.mjs`. That runner stays — it is the *render-fidelity* check
  (does the shell actually paint the view-tree correctly, no CSS/overflow/`[hidden]` bug). The
  playtest harness is the *logic/state/time* check and is complementary.
- Not a new security surface. It reuses the schedule runtime's isolation model verbatim: one
  disposable `worker_thread` per run, no db / no network / no key in the worker, every privileged
  call mediated on the main thread, a hard `terminate()` as the only reliable interrupt
  (Node WebAssembly has no fuel/epoch interruption). See `docs/background-jobs.md`.
- Not online. net/ai are **mocked deterministically** (canned responses declared in the script),
  so a playtest is reproducible, free (burns no daily-cap), and cannot reach the real network.

## Why this is mostly assembly, not new infra

Almost every piece already exists:

| Need | Reuse from |
|---|---|
| Run untrusted WASM headless with mediated pai:os imports | `sched-worker.mjs` `buildImports()` + jco `instantiate` |
| Worker isolation, timeout → `terminate()`, resourceLimits, settle protocol | `app-runtime.mjs` `createAppRunner` / `runScheduled` |
| Declarative step vocabulary (fill/click/expect/expectGone/wait) | `flow-run.mjs` flow schema + `flows.json` on every app |
| Async request/result round-trip (net/ai/files → `onEvent`) | `sched-worker.mjs` pending-set loop |

The new work is: (1) a worker that **captures** `view`/`ui`/`canvas` output instead of no-op'ing it,
(2) a **scripted** event feed (not just the single `{source:"schedule"}` tick), (3) a **virtual
clock + seeded ids** for determinism, and (4) a **trace collector + assert vocabulary**.

## Components

### NEW `orchestrator/runtime/playtest-worker.mjs`

A fork of `sched-worker.mjs`. Same `buildImports()`, with three changes:

1. **Capture the UI instead of dropping it.** `sched-worker` no-ops `ui.render` / `view.present` /
   `canvas.present`. Here they post the payload to the main thread:
   - `view.present(doc)` → `post({type:"view", doc})` (doc is the `{"style","root"}` JSON string).
   - `ui.render(tree)` → `post({type:"ui", tree})`.
   - `canvas.present(scene)` → `post({type:"frame", scene})` (the draw-op list).
   The worker keeps the LATEST of each so a step's trace entry can diff "what changed".

2. **Virtual clock + seeded ids (determinism).** `workerData` carries a `clock` (start epoch) and
   a `seed`. The schedule worker's `new Date().toISOString()` and `Math.random()` entity ids are
   replaced by: a clock that only advances when the script emits ticks, and a counter-based id
   (`ent_000001`…). Two runs of the same script + same mocks produce byte-identical traces.

3. **Scripted event feed.** Instead of firing one wake-up, the worker waits for the main thread to
   send `{type:"inject", event}` messages, calls `appRef.onEvent(JSON.stringify(event))`, and
   reports back when the resulting async round-trip (net/ai/files) has drained (reusing the
   existing `pending` set + `maybeDone`). The main-thread driver sequences the script.

`init()` is still called once at boot (cold start from the storage/entities snapshot), exactly as
the real shell and the schedule worker do.

### NEW `orchestrator/runtime/playtest.mjs` (main-thread driver)

`runPlaytest({webDir, caps, script, storage, entities, mocks, timeoutMs}) → Result`.

Mirrors `createAppRunner`/`runScheduled`:

- Spawns `playtest-worker.mjs` with `resourceLimits:{maxOldGenerationSizeMb:128}` and a wall-clock
  timeout that, on expiry, unblocks pending requests then `terminate()`s (the schedule deadlock-trap
  fix).
- **Mediates net/ai/files from the `mocks` table, not the real handlers.** A mock is matched by
  url-substring (net) or prompt-substring (ai) → canned `{status,body}` / `{text}`. An unmatched
  net/ai call returns a deterministic `{error:"no mock"}` so the app's error path is exercised too.
  `data` commits apply to the local snapshot (as in the schedule worker) and are recorded in the
  trace; they are NOT written to the real db (playtest is side-effect-free).
- **Sequences the script.** For each step: translate it to an event (below), `postMessage` it to the
  worker, await the worker's "step settled" reply (async round-trip drained or MAX_ROUNDS), then
  snapshot the captured view/scene + any commits/logs/errors into a trace entry. Asserts are
  evaluated on the main thread against that snapshot.
- Returns `{ok, steps:[{step, pass, detail}], trace:[{event, view?, frame?, commits, logs, error}],
  panic?}`. `ok` is true iff no panic and every assert passed.

### EXTEND the flow/script schema (superset of `flows.json`)

Existing steps keep working (so an app's `flows.json` runs on both the browser runner and the
headless harness). New steps, all headless-friendly:

```jsonc
// drive
{ "act": "toggle:3", "values": { "title": "x" } }  // a view action event (source:"view")
{ "tap": { "x": 120, "y": 40 } }                    // a canvas pointer event
{ "ticks": 60 }                                     // advance the virtual clock 60s, fire 60 timer ticks
{ "net": { "match": "open-meteo", "status": 200, "body": "{...}" } }  // seed/override a mock mid-run
{ "ai":  { "match": "summar", "text": "..." } }
// observe (evaluated on the captured view-tree / scene / commits)
{ "expectText": "còn 14:59" }      // substring must appear in the latest view-tree text / canvas text ops
{ "expectGone": "Bắt đầu" }
{ "expectNode": { "class": "ds-tabbar" } }   // a node with this class/attr exists in the tree
{ "expectData": { "type": "note", "whereText": "mua sữa" } }  // an entity of this type was committed
{ "expectMoved": { "was": "player", "axis": "x" } }  // a canvas sprite/rect at a tracked key changed position
{ "expectNoPanic": true }          // implicit on every step; explicit form documents intent
```

The `ticks` + `expectText`/`expectMoved` pair is the crux: it is exactly what a single screenshot
cannot express ("after 5 seconds the countdown shows 14:55", "after 60 ticks the player advanced").

### Trace format (what the agent/critic reads)

A compact JSON array, one entry per step, each capped in size:

```jsonc
{
  "step": { "ticks": 5 },
  "event": { "source": "timer", "event": "tick", "epoch": 1700000005000 },
  "view": { "textDigest": "… còn 14:55 …", "nodeCount": 42 },   // or "frame": {"ops":128,"sprites":3,"playerXY":[130,40]}
  "commits": [ { "kind": "create", "type": "note" } ],
  "logs": [ "recipe step 2" ],
  "error": null
}
```

The critic prompt changes from "look at this PNG" to "here is the request, the script we ran, and
the trace of what the app actually did — list concrete defects". For a visual sanity pass we can
ALSO render the final captured view-tree to a PNG via the existing `serializeViewToHtml` → chrome
path (or rasterize the final canvas scene), but the **primary, deterministic signal is the trace**.

## How it plugs into the build loop (leg 3 will wire this; leg 1 only builds the harness)

Today `feedback-loop.mjs` does build → screenshot → critic → fix. After leg 1, the observe step
becomes build → `runPlaytest(app.flows ∪ generated script)` → critic reads trace → fix. Because the
harness is fast (no chromium) and deterministic, the loop can afford many more rounds than the
current `ROUNDS=3`. Leg 1 delivers `runPlaytest` + its tests as a standalone, callable module and
does NOT yet change `feedback-loop.mjs` / the modify path — that is leg 3, gated on this working.

## Leg 2 — cross-session memory via a per-app git repo (2a BUILT)

Each app gets a durable standalone git repo at `REGISTRY/<id>/repo` that accumulates every published
version's source + a `DEV_LOG.md` the build agent appends ("what I changed and why, any dead-end"). A
later modify reads `git log` + the DEV_LOG tail, so the agent recovers what past sessions tried instead
of starting cold from only the current `src/lib.rs`. Files: `orchestrator/build/app-repo.mjs`
(`ensureRepo`/`commitBuild`/`recentMemory`/`seedDevLog`, all best-effort — git missing or a failed commit
never breaks a build). Wiring in `pipeline.mjs`: `createWorktree` seeds `DEV_LOG.md` into the worktree;
`assembleBundle` copies it into the bundle (NOT shipped — `installToWeb` copies only `web/`);
`publishBundle` commits the published source after install; `process_`/`heal` set `spec.devMemory =
recentMemory(id)` on a modify. `builder.mjs` appends a DEV_LOG convention to every build prompt and injects
`spec.devMemory` as a PRIOR BUILD MEMORY block.

**HARD BOUNDARY (holds):** the git repo is a dev-memory *sidecar* only. The release artifact stays the
signed bundle (`keys.mjs` / `publishBundle`); git never participates in signing, verification, or what
ships. `REGISTRY/` is gitignored in the parent repo, so the nested repos don't pollute it.

**Not yet (leg 2b):** multi-file crates. The pipeline still persists/edits a single `src/lib.rs` and the
prompt still says edit only `src/lib.rs` + `manifest.toml` (+ now `DEV_LOG.md`). Growing an app into a
multi-file crate (worktree seed of a `src/` tree, `assembleBundle` copying it, prompt relaxation) is a
larger, riskier change left as a follow-on.

Verified: `app-repo-test.mjs` (commit round-trip, memory read-back, seed, best-effort no-throw) + the e2e
`test.mjs` (publish path now commits) stay green.

## Leg 3 — headless playtest in the build loop (BUILT, advisory-first)

The iterate loop already existed (`buildVerify` re-prompts the agent in the warm worktree; the net/ai
functional probe + `verifyAndReport` drive fix rounds). Leg 3 adds the DETERMINISTIC headless playtest as a
stronger observe signal for the class the old observers miss — time/interaction/canvas (a frozen countdown,
an action that doesn't update, a sprite that never moves) — things a screenshot or a passive net-probe
can't see.

- `playtest.mjs` gained `click` (find the view node whose visible text matches → fire its `x.click` action,
  with any `fill`ed values) + `fill` (by placeholder → stash the input's value for the next action), and
  `flowToScript` (maps an authored `flows.json`: `expect`→`expectText`; `wait`→`ticks` for a tick-enabled
  app since headless has no wall clock; click/fill/new-vocab pass through). So an app's existing flows run
  headless with no re-authoring.
- `pipeline.mjs` `probePlaytest(bundleDir, caps, {tickEnabled})` runs each asserting flow through
  `runPlaytest` on the built bundle (no install, no chromium). Wired into `buildVerify`'s success path:
  for interactive/time/canvas apps (NOT net/ai — headless has no live net, those keep `probeRuntime`), a
  flow failure within the round budget re-prompts the agent with the OBSERVED trace
  (`playtestFixInstruction`, e.g. "countdown stayed 15:00 across 5 ticks → match source==timer not tick").
- `builder.mjs` tells the agent to author a time-based flow (`{click:"Bắt đầu"},{ticks:5},{expect:"14:55"}`)
  for any timer/countdown — the single highest-value regression flow.

**ADVISORY-FIRST (the regression mitigation, enforced):** a playtest failure that can't be fixed within the
round budget does NOT block the build — it ships + logs, exactly like the existing `probeFlows` report.
Release still goes through the signed bundle + owner gate; playtest never auto-rejects or auto-publishes.
The browser `probeFlows` (render fidelity) stays unchanged — the two are complementary.

Verified: `playtest-test.mjs` 18/18 (adds click/fill, `flowToScript`, and an end-to-end case where an
authored flow catches the frozen-countdown bug); e2e `test.mjs` 15/15 (mock-builder path, playtest branch
skipped as designed since the mock can't fix).

## Reusability

The harness is generic *by construction*: it only speaks the universal pai:os ABI that every app
implements (`init()` + `onEvent()` in; `view`/`ui`/`canvas` present out; the mediated caps). It knows
nothing app-specific, so one engine drives every tier — view/cards (assert on the view-tree:
text/nodes/data), canvas (assert on scene ops: movement/sprites), widget (view + timer ticks). The
only per-app inputs are the **script** (which actions/taps/ticks to fire) and the **mocks** (canned
net/ai) — and the script mostly already exists as the app's own `flows.json`, which the harness reads
together with its caps.

Every app also gets **zero-authoring smoke coverage**: boot + `init` renders without panic; if
`tick = true`, a tick causes a re-render; introspect the view-tree for buttons, click each, no panic.
That baseline applies to any app for free; `flows.json` layers app-specific asserts on top.

Because `runPlaytest(webDir, caps, script)` is a standalone module, it is the reusable "run + observe"
primitive several other parts of the system want, not just the build loop:

- **self-check / overnight-improver** (`docs/design/self-check.md`) — the closed-loop functional probe needs
  exactly this run+observe step.
- **CI regression sweep** — after a shell/SDK/CORE change, replay *every installed app's* `flows.json`
  headless and fast to catch an app broken by the change (directly addresses the shared-CSS /
  CORE-blast-radius risk).
- **master as a verify tool** — "does app X actually do Y?" runs a short script and reads the trace,
  giving ground truth instead of the guesses that cause mis-diagnosis.
- **owner-triggered "test this app"** — a one-tap health check from the UI.

Limits on reuse (honest): it checks logic/state/time, **not render fidelity** (CSS/layout/`[hidden]`
traps) — that stays `flow-run.mjs`'s job, so the two are complementary, not interchangeable. Apps that
lean on real net/ai responses need per-app **mocks** to be meaningful; without them only the smoke +
error-path coverage applies. It does **not** cover **service-tier** apps (podman containers — a
different runtime, already served by `service-verify.mjs`).

## Determinism & safety summary

- One disposable worker per run; `terminate()` is the only hard interrupt; `resourceLimits` cap RAM;
  wall-clock timeout with the pending-unblock-then-kill sequence. Identical to the schedule runtime.
- Worker holds no db, no real network, no key, no fs outside the bundle. net/ai are canned; `data`
  commits hit a local snapshot only and are discarded after the run.
- Virtual clock + seeded ids ⇒ reproducible traces ⇒ a critic verdict a human can re-check.

## Regression risk & mitigations

Leg 1 as scoped is **additive**: two new files (`playtest-worker.mjs`, `playtest.mjs`) plus a test and
fixtures. It touches no existing code path — build/modify/schedule behave identically whether or not
`playtest.mjs` exists, until something *calls* it (that is leg 3). The guard is simply that every
existing suite (`entity-test`, `flow-test`, `sched-runtime-test`, …) stays green after the addition;
because nothing existing is edited, they will.

The real risks are two, and both are about fidelity and wiring-in, not about adding the harness:

1. **Fork drift.** `playtest-worker.mjs` forks `sched-worker.mjs`. If `buildImports()` (and the
   pending/round-trip loop) diverge over time, the harness stops mirroring the real client/schedule
   mediation — it could bless an app that then behaves differently in production (false confidence) or
   fail one that is fine (false alarm). **Mitigation: extract the shared `buildImports()` + round-trip
   into one module both workers import — no copy-paste.** Do this in leg 1.

2. **"Green playtest" ≠ "works live".** The harness runs headless with mocked net/ai, a virtual clock,
   and no real shell render, so it cannot catch CSS/layout/`[hidden]` bugs, real API response-shape
   mismatches, or apps relying on real time/randomness. The danger is only if leg 3 later treats a
   green playtest as an auto-publish gate. **Mitigations, to encode in leg 3:** playtest is *advisory
   first* (feeds the critic, cannot reject on its own yet); the `flow-run.mjs` render check stays; and
   nothing auto-publishes on playtest-green alone — release still goes through the signed bundle +
   owner capability gate.

When wired into the loop (leg 3), two further guards: keep existing `flows.json` step semantics
*identical* (the headless harness is a strict superset — new `ticks`/`expectData`/`expectMoved` steps,
unchanged `fill`/`click`/`expect`) so an app that passed before cannot "fail" under a new interpreter;
and avoid over-eager asserts, since a wrong assert that rejects a good build makes the loop churn — a
false rejection is worse than no assert.

## Verification — `orchestrator/tests/playtest-test.mjs` + fixtures

Pilot on the exact cases the one-frame pipeline got wrong, to prove the harness catches what the
old observe step missed:

- **A — countdown advances (Bếp Nhà class):** fixture with a "Bắt đầu" button starting a 15:00
  timer. Script: `{act:"start"}`, `{ticks:5}`, `{expectText:"14:55"}`. Must PASS on a correct build
  and FAIL (with a readable trace showing the text frozen at 15:00) on the known-buggy
  `source=="tick"` variant. This single test is the whole thesis.
- **B — view action mutates state:** `{fill}`, `{act:"add"}`, `{expectText:<the added item>}`,
  `{expectData:{type:"note"}}` — proves state + a real `data` commit, which the browser runner can
  see as text but not as a commit.
- **C — canvas movement:** a mover fixture; `{tap:{x:300}}`, `{ticks:30}`, `{expectMoved:{was:"player",axis:"x"}}` — proves per-tick simulation, invisible to a screenshot.
- **D — hang is killed:** a fixture that loops in `onEvent`; `timeoutMs=1500` → result `{panic?:false, timedOut:true}` in ~2s, worker terminated, driver still healthy on a following good run. Proves one bad app can't wedge the harness.
- **E — determinism:** run B twice; the two traces are byte-identical.
- **F — no real effects:** after a run that commits `data` and calls net, assert the real db is
  unchanged and `db.netUsageToday` did not increment (mocks, not handlers).

Run: `node orchestrator/tests/playtest-test.mjs`; keep the existing suites green. Build the Rust fixtures
with `cargo component` like any app.

## Sequencing

1. `playtest-worker.mjs` (fork sched-worker; capture UI; virtual clock; scripted feed) — smoke-run one fixture.
2. `playtest.mjs` (driver: script sequencing, mocks, trace, timeout) — wire A.
3. Script/assert vocabulary + trace shaping — wire B/C.
4. `playtest-test.mjs` + fixtures A–F.
5. (leg 3, separate) swap the observe step in `feedback-loop.mjs` / modify path to use it.

## Leg 4 — the agent runs its own app, and the probe uses the app (BUILT)

Two gaps were left after leg 3: JS apps (now the default runtime) are skipped by the Node playtest, and the
net/ai probe only OPENED the app and looked. So the build agent never executed what it wrote, and anything
that broke on the second step shipped.

- **`orchestrator/agent-try.mjs` — the agent executes its app, inside its cage.** Every build prompt and every
  fix-round prompt (Rust and JS — `SELF_TEST_INSTRUCTION` in `builder.mjs`) tells the agent to run
  `node …/agent-try.mjs` (smoke: boot, press every control once, tick) and then an inline script in the
  flows.json vocabulary. It goes through the same `runPlaytest` driver: a Rust app is built + transpiled and
  the real WASM runs; a JS app's `src/app.js` is packaged as the build packages it and runs in the app runtime
  itself (`orchestrator/runtime/js-engine`), so the trial has the same engine, limits and missing pieces as the
  owner's screen (`setInterval`/`setTimeout` never fire there, and the first call of each says so in the log).
  Until 2026-12-15 a JS app's source ran as plain Node code instead ("source mode"), where things the real
  runtime lacks were present. The tool list gained `Bash(node:*)` for this.
- **`host-web/e2e/explore.mjs` — the probe presses things.** `probeRuntime` now runs it instead of `shot.mjs`:
  open the app, press each distinct control once (capture mode tags clickables with `data-pai-act`), and
  record screen text / net+ai calls / errors after every press, plus DOM measurements (hard-cut text, broken
  images, sideways overflow). Every orchestrator WRITE is answered with a fake OK (the probe runs on the
  owner's installed app); net/ai responses are recorded to `registry/<id>/.netfix.json` and replayed for 24h,
  so repeat probes burn no quota — and `agent-try` replays the same recording, so the agent tests against
  real response shapes with no network.
- **Judging (`exploreFindings`).** HARD (a press that throws, blanks the screen, or fails its net call) fails
  the functional gate → fix round with the step-by-step transcript. SOFT (a screen that collapses after a
  press, hard-cut text, broken images, overflow) never fails a build: it earns ONE review round where the
  agent reads the transcript and decides; the pre-review bundle is stashed and shipped if the review makes
  things worse.
- **Where it is wired.** `buildVerify`: every modify of a net/ai app (as before, now interactive) and every
  modify of a local-only JS app (previously nothing ran it). `verifyAndReport`: creates of data apps (as
  before, now interactive) and creates of local-only apps (new). Rust local-only modifies keep the Node
  playtest. Canvas apps keep the screenshot + vision loop (no DOM to read).

Limits: the probe starts from the app's first screen and goes one press deep per control; it does not type
into inputs or explore multi-step paths (authored `flows.json` covers those). A wrong-but-plausible result
(a tab showing off-topic items) is only caught if the agent notices it in the transcript.

Verified: `explore-test.mjs` 16/16 (judge cases; agent-try smoke/scripted on a fixture with an empty-tab bug
and a dead `setInterval`; the same run inside bwrap).
