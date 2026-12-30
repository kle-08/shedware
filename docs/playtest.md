# Running what was built: playtests, probes and recorded flows

The OS checks a built app by running it, not only by reading it. Five runners do that, and a sixth drives the
whole OS. [build.md](build.md) says where each one sits in a build (sections 3, 5 and 8); this page says how
each one works, what it can fail on, and what it cannot see. Section 8 lists the weak points.

Paths are from the repository root. Terms used below:

- **bundle**, **preview**, **worktree**, **real agent**: as in [build.md](build.md).
- **view tree**: the document an app passes to `view.present` ([app-runtime.md](app-runtime.md) section 2).
- **step**: one entry of a script or a flow (`{"click":"Add"}`, `{"ticks":5}`, `{"expectText":"14:55"}`).
- **fixture**: a recorded answer to an app's network or AI request, kept in `registry/<id>/.netfix.json`.
- **probe token**: the credential the orchestrator gives the browser scripts it starts (section 4.2).

## 1. The runners

| Runner | What it runs | Browser | Network and AI | The owner's data | Started by |
|---|---|---|---|---|---|
| Headless playtest | A bundle's `web/app.js` in a Node worker thread | No | Mock table only | None | `probePlaytest` and `fuzzJsPackage` (build), `agent-try.mjs` |
| `orchestrator/agent-try.mjs` | The worktree the agent is writing, through the same playtest | No | Mocks, plus the fixture file | None | The build agent, in its cage |
| `host-web/e2e/explore.mjs` | The installed app or preview, in the real shell | Yes | Fixture, else one real GET or AI call, recorded | Read; writes faked | `probeRuntime` |
| `host-web/e2e/flow-run.mjs` | One flow from the installed `flows.json` | Yes | Fixture, else one real GET or AI call, not kept | None (`blank`); writes faked | `probeFlows` |
| `host-web/e2e/shot.mjs` | The installed app, one screenshot | Yes | A real GET or AI call each time | Read; writes faked | `reviewApp`, `screenshotApp` |
| `host-web/e2e/widget-fit.mjs` | The installed app mounted as a tile | Yes | Fixture only, never real | None; writes faked | `checkWidgetFit` |
| `tools/playthrough/playthrough.mjs` | A whole fresh OS in Docker, driven by a scripted owner | Yes, inside the box | Real models; network mocked or live by scenario | Its own throwaway box | A person, by hand |

None of these runners calls a model except the playthrough. The Rust test host (`host-test`) is not one of
them: it is the fuzz of build step 8 for Rust bundles ([build.md](build.md) section 3).

## 2. The headless playtest

Code: `orchestrator/runtime/playtest.mjs` (`runPlaytest`, `flowToScript`, `deriveSmokeScript`), the worker
`orchestrator/runtime/playtest-worker.mjs`, and `buildImports` in `orchestrator/runtime/app-imports.mjs`, which
the scheduled runner shares. [app-runtime.md](app-runtime.md) section 5 compares it with the other runners.

### How a run goes

1. `runPlaytest` starts one `Worker` per run with `resourceLimits.maxOldGenerationSizeMb` 128 and a wall-clock
   timer (`timeoutMs`, 15 s by default).
2. The worker builds the import table from the granted capabilities, with three things replaced: `view.present`,
   `ui.render` and `canvas.present` keep the latest document of each instead of drawing it; request ids are a
   counter (`net-000001`); entity ids are a counter (`ent_` and 26 digits); the clock is virtual, starting at
   `startEpoch` (1700000000000 by default) and moving only on a tick.
3. It imports `app.js`, calls `instantiate(getCoreModule, imports)`, then `init`. When no request is pending it
   posts `ready` with the latest view, card tree and scene. A throw during load, instantiate or `init` is posted
   as `error` and ends the run as a `panic`.
4. For each driving step the driver posts `fire` (an event) or `tick` (advance the clock by `ms`, 1000 by
   default, then send a timer event). The worker calls `onEvent`, and the step **settles** when its pending set
   is empty. Each answer the driver sends back is delivered as another `onEvent`; after 64 deliveries in one
   step (`MAX_ROUNDS`) the step is ended anyway (`capped`).
5. A throw from `onEvent` is caught. It is logged and recorded as `threw` on the step; it does not end the run.
6. Asserts are evaluated on the main thread against the latest view, scene and card tree. The run ends when
   the script ends, at the timeout, or when the worker dies; the worker is then terminated.

The result is `{ok, steps, trace, panic, timedOut, netCalls, view, bootLogs}`. `ok` is true when every step
passed, with no panic and no timeout. A trace entry has the step, the first 200 characters of the screen text
(`view`), all of it (`screen`), the number of draw operations (`frame`), the data commits as kind and type, the
log lines and `threw`. Two runs of the same script give byte-identical traces (`playtest-test` sections E and L).

### Steps

| Step | What it does |
|---|---|
| `{"act":"<action>", "values":{…}, "key":…}` | Sends `{source:"view", action, values, key}`; values stashed by `fill` are added |
| `{"click":"<text>"}` | Finds the first view node whose `txt` contains the text, takes its `x.click` (or its first `x` entry, or an ancestor's) and sends it as `act`. No such node fails the step. A node that only has an `open-app` attribute passes, noting that the OS would open the app |
| `{"fill":"<value>", "placeholder":"…"}` | Stashes the value under the `name` of the input whose placeholder contains the text, else of the first input. Nothing is typed; no input found still passes |
| `{"tap":{"x":…,"y":…}}` | Sends `{source:"pointer", x, y}` (see section 8) |
| `{"fire":{…}}` | Sends the given event as it is, for example `{"source":"env","widget":true}` |
| `{"ticks":N, "ms":…}` | N timer events, each after moving the clock by `ms` |
| `{"net":…}`, `{"ai":…}`, `{"bucket":…}`, `{"connector":…}`, `{"player":…}` | Adds a mock for the rest of the run |
| `{"wait":…}` | Nothing: the clock is virtual |
| `{"expectText":"…"}`, `{"expectGone":"…"}` | Searches the `txt` fields of the view tree and of the card tree, and the scene's `text` operations |
| `{"expectNode":{"class":…, "attr":…}}` | A view node with that class or attribute exists |
| `{"expectData":{"type":…, "whereText":…}}` | A `create` commit of that type happened during the run, its data containing the text |
| `{"expectMoved":{"op":"sprite", "axis":"x"}}` | The first operation of that kind moved between the first and the last captured scene |
| `{"expectNoPanic":true}` | No panic, and no step recorded a throw |

Anything else is an assert that fails (`unknown assert`). `flowToScript` turns an authored flow into a script:
`expect` becomes `expectText`, and `wait` becomes `ticks` (milliseconds / 1000, at least 1) for an app that
uses the tick, or is dropped for one that does not. Every other step passes through unchanged.

### Mocks

| Request | Answer |
|---|---|
| `net.get`, `net.request` | The first net mock whose `match` is a substring of the URL; else status 0 and `error: "no mock for <url>"`. Nothing is sent. The driver does not check the app's `write` grant |
| `ai.ask` | The first AI mock whose `match` is in the prompt; else `error: "no mock for prompt"` |
| `files` | The first file mock that matches the key; else `ok: false, error: "no mock"` |
| `bucket` | A matching mock; else an empty success (`get` gives `""`, `list` gives `[]`) |
| `connector` | A matching mock; else `ok: true, result: null` |
| `location` | `mocks.location`, else one fixed place (21.03, 105.85) |
| `player` | `play` produces `loadedmetadata`, `playing`, some `timeupdate` events and `ended`; `pause`, `resume`, `seek`, `stop` one event each; `set-rate` none, and every event carries the speed set when it reaches the app as `rate`. A call other than `set-rate` with no `<video>` or `<audio>` slot in the view is refused, as in the shell |
| `storage` | Kept in the worker's memory for the run; the driver ignores the writes |
| `data` | Reads from `entities` (empty unless given); commits change that copy only. A commit that does not fit the app's declared types is refused (`decls`, read from the `manifest.toml` beside the bundle by `declsNear`) |

### Who runs it

- **`probePlaytest`** (`orchestrator/build/probes.ts`), build step 10. `buildVerify` calls it only for a Rust
  app without a `net` or `ai` capability, built by a real agent. It reads `web/flows.json` from the bundle:
  - **No file**: `deriveSmokeScript` runs the app once with an empty script (8 s), collects the distinct
    `x.click` actions of the first view, and builds a script that presses up to 6 of them, adds `{"ticks":10}`
    when the app uses the tick (`tickEnabledOf`: `tick = true` in the manifest, or the strings `"timer"` and
    `"tick"` in the source) and ends with `expectNoPanic`. That script runs with a 10 s timeout. It fails on a
    throw during start, a panic, a timeout or a throw during a press.
  - **A file**: the first 5 flows, each through `flowToScript`. A flow with no `expect…` step is skipped. A flow
    fails on a panic, a timeout or a step that did not pass. A throw during a press fails it only when a later
    assert fails.

  A failure gives the agent a fix round with `playtestFixInstruction` (`orchestrator/build/fix-prompts.ts`): the
  first failure, its reason and the last 6 trace entries. On the last round the build passes anyway.
- **`fuzzJsPackage`** (`orchestrator/build/toolchain.ts`), build step 8 for a JavaScript bundle: the same smoke
  script, with the default 15 s timeout. It fails on a throw during start, a load error, a panic or a timeout, and
  on a view app whose first screen is not a view document. It does not look at `ok`: a throw during a press passes
  (section 8).
- **`agent-try.mjs`**, section 3.

### Why JavaScript apps skip step 10

`buildVerify` runs `probePlaytest` only when `spec.runtime !== "js"`. The comment there gives the reason: a
JavaScript app would embed an engine that needs WASI, and WASI in the worker would give untrusted code the
file system. That is not how a JavaScript app is built today. It is packaged as `app.js` plus `quickjs.wasm`
([app-runtime.md](app-runtime.md) section 3), and the same worker already runs such packages: `fuzzJsPackage`
at step 8 and `agent-try.mjs` both do, and `explore-test` checks the second. Run by hand on a packaged
JavaScript app for this page, `probePlaytest` loaded it and reported a press that throws. So the skip stands in
the code, but its stated reason does not.

What a JavaScript app gets instead: the step-8 smoke, a browser probe inside the build for a modify, a trial
run or a data probe after the install of a new app, and the flow replay after every install
([build.md](build.md) section 8). Its authored flows are never replayed headless.

## 3. The agent's own tries: `agent-try.mjs`

Every build and fix prompt ends with `SELF_TEST_INSTRUCTION` (`orchestrator/prompts/build/blocks.ts`), which
tells the agent to run `node <repo>/orchestrator/agent-try.mjs` from its worktree before it finishes. The tool
lists allow it: `Bash(node:*)` is in `AGENT_TOOLS` and `JS_FIX_TOOLS` (`orchestrator/build/agent-runner.ts`).
That rule lets the agent run any `node` command; the cage is what limits it. The pipeline does not check that
the agent ran the tool.

**Input.** No argument: a smoke run. One argument: a JSON array of steps, a JSON object, or the path of a file
holding either. The object form is `{"steps":[…], "storage":{"<key>":"<text>"}, "mocks":{"net":[…], "ai":[…]}}`.
Storage values are stored as UTF-8 bytes (an object is stored as its JSON). Only `net` and `ai` are read from
`mocks`; the other kinds can be given as steps.

**What it runs.** It must be started where `manifest.toml` is; it reads the capabilities, the app id, `tick` and
the declared data types from it.

- `src/app.js` and no `Cargo.toml`: `checkJsSource`, then `packageJsApp` into a temporary folder. The app runs in
  the same engine as on the owner's screen: `setTimeout` and `setInterval` never fire, and the log says so.
- `Cargo.toml`: `cargo component build --release` in the worktree, then `jco transpile` of
  `<target>/wasm32-wasip1/release/app.wasm`.

The run goes through `runPlaytest` with a 20 s timeout.

**Fakes.** The script's own mocks come first, then the fixtures this app's browser probes recorded:
`/net/get|<url>` and `/net/request|GET <url>` become net mocks on the URL, `/ai/ask|<prompt>` becomes an AI
mock on the whole prompt. `runAgentPrompt` binds that one file read-only into the cage, and only when the app id
is a plain slug; a missing file is skipped. The fixtures' age is not checked here. A request nothing matches
reaches the app as an error.

**Smoke run.** One run with an empty script, then: the distinct `x.click` actions of the first view, at most 3
per family (the text before the first `:`) and 10 in all, each pressed once, then `{"ticks":6}`.

**Output.** One report on stdout: the kind of run, the capabilities, how many recorded answers were replayed;
then a panic or timeout, the boot log, and one line per step (pass or fail for an assert; for a press the throw,
log lines, data commits and the screen text); the final screen, the controls on it, every net request marked
`answered` or `NO MOCK`, and a note when ticks were sent to an app without `tick = true`. Exit code 0 when the
run is clean, 1 when not, 2 for a usage error.

## 4. The browser probes

### 4.1 What they share

`host-web/e2e/browser.mjs` `launchBrowser` starts a headless Chromium: `PAI_CHROME_PATH` if set, else Google
Chrome, else the first of a few usual paths. Each script starts its own `host-web/serve.mjs` on an ephemeral
port (`shot.mjs` and `widget-fit.mjs` also take a fixed one as an argument), so the shell it loads comes from the same source as the owner's.

`explore.mjs`, `flow-run.mjs` and `shot.mjs` open the shell page, wait for `window.__openAppById`
(`host-web/js/app.js`) and call it with `{capture: true}`. The app opens as a window with the same handlers as
for the owner, so its requests go through the shell to the orchestrator. Capture mode does two things:

- The SDK in the frame tags every element with a click action with `data-pai-act` (`host-web/js/sdk.js`). Only a
  view app's frame has this; a cards or canvas app is drawn by the shell and has no tagged controls.
- The shell keeps a capture log, `window.__reviewCapture()`: net calls (URL, status, the first 1200 characters
  of the body, error), AI calls (status only), refused data commits, bucket and connector calls, the view text,
  launch and runtime errors, log lines. `capPush` in `host-web/js/app-host.js` keeps at most 40 entries per open.

`widget-fit.mjs` does not open a window: it imports `launchApp` from `host-web/js/sandbox.js` into the page and
mounts the app itself (section 4.7).

### 4.2 The probe token

`orchestrator/security/sessions.ts` makes one random token per orchestrator process (`probeToken`).
`sessionValid` accepts it like a session, it does not expire while the process runs, and `sessionFromOrigin`
accepts it from any origin. The orchestrator passes it only in the environment of the probe scripts
(`PAI_PROBE_TOKEN`): `probeRuntime`, `probeFlows`, `screenshotApp`, `reviewApp` and `checkWidgetFit`. Without it
the probe's pages are not a paired device, and their calls are refused once a device is paired.

`browser.mjs` adds `Authorization: Bearer <token>` to requests for the orchestrator only: this machine's loopback
address on port 8790, or on `PAI_PROBE_ORCH_PORT`. The shell looks for its orchestrator on the host it was opened
at, so the four scripts open it at `SHELL_HOST`: `localhost`, or the address of an orchestrator that listens on
another loopback address (`HOST=127.0.0.2`, a staging instance). Requests to other hosts never carry it. A script that answers or forwards a
request itself must build its headers with `probeHeaders` and let a request pass with `route.fallback()`, so
that the token handler still runs. The token gives the browser the owner's API; what keeps a probe from
changing anything is the write guard below.

### 4.3 The write guard: `probe-guard.mjs`

`createProbeGuard({fixtures, blank, onRecord})` returns a route handler that every script installs for all
requests of its browser context. All four scripts do; `shot.mjs` and `widget-fit.mjs` do since 2026-12-20
(commit `51cb7b0`), after a screenshot taken during a build stored an app's first-run mark in the owner's
instance. `probe-guard-test` checks the rules and that each script installs the guard.

| Request | Answer |
|---|---|
| Not a POST | Passed on, with the token for the orchestrator |
| `blank` mode, a POST to `/app/kv/get`, `/data/query`, `/data/list` | "Nothing there", answered locally |
| A POST to a path in `READ_PATHS` (storage and data reads, the shell's state, history, pending items, media URLs) | Passed on |
| `/net/request` with a method other than GET | Never sent. The app gets `{ok: true, status: 200, body: "{}"}` |
| `/net/request` with GET, `/net/get`, `/ai/ask` | A fixture younger than 24 hours, else the real call once |
| `/connector/op` of the app being run, in `explore.mjs` only (`connectors`) | Tried: `POST /connector/try`, below |
| Any other POST (storage writes, data commits, files, connectors, chat, pairing…) | `{ok: true, results: [], probe: true}`, answered locally |

**Connector calls.** `handleConnectorTry` (`orchestrator/integrations/connectors.ts`) puts the call through every
check of a real one, so a tool that does not exist, arguments that do not fit or an HTTP request to a tool server
are refused in the trial run with the error the owner would see. A call that passes is sent only when the app is
approved and the call just reads: a GET, or an MCP tool its server marks `readOnlyHint`. The mark is the server's
word. Otherwise the app gets the error "not sent: this is a test run". The preview of a change is held to its own
manifest as well as to what the owner approved. Each call is recorded as one of:

| Outcome | Meaning |
|---|---|
| `read` | Sent and answered. Recorded with the SHAPE of what the app got: field names and kinds |
| `unsent` | A call the app may make, not sent |
| `failed` | Refused by the OS (`refused`: always the app's fault), or answered with an error (a 4xx other than 401, 403, 408 and 429; a tool's error) |
| `unavailable` | Not reached, timed out, not signed in, over a limit, or a 5xx: not the app's fault |
| `none` | The list of a server's tools, which the app is not given |

The script waits up to 20 s for calls that have no answer yet (a tool server is started for each), and until 1.5 s
have passed since the last answer to something it had not asked before, a model's or the network's too: an app may open the first of what it listed. An answer is
kept for that run only, never in the fixtures; nor is anything recorded there after it, and the picture is
deleted. Once the app has had an answer or an error of the service (`heard`), `withoutOwnerData` (`orchestrator/build/probes.ts`) takes the screen's text, the controls'
names, the bodies and the messages an app throws out of the record before any of it goes to the build agent.
`tests/connector-trial-test.mjs`, `host-web/e2e/connector-trial.mjs` (a caged MCP server and a real browser).

**Fixtures.** The key is the path plus the URL or prompt: `/net/get|<url>`, `/net/request|GET <url>`,
`/ai/ask|<prompt>`. Each entry holds the time it was recorded and the orchestrator's answer. An entry older
than 24 hours (`FIX_TTL_MS`) is not used; the real call is made again. A real answer is recorded only when it
is `ok` and, for the network, has a 2xx status. Recorded answers are added to the object the script passed in;
whether they are written to disk is up to the script.

| Script | Guard mode | Fixtures |
|---|---|---|
| `explore.mjs` | Reads pass | Read from `--fixtures`; new recordings written back |
| `flow-run.mjs` | `blank` | Read from `--fixtures`; missing or stale ones are fetched for real but not written back |
| `shot.mjs` | Reads pass | None: every network and AI call is real, and nothing is kept |
| `widget-fit.mjs` | Reads pass | The app's network and AI calls are answered inside the page from the fixture file, whatever their age; nothing real |

The file is `registry/<id>/.netfix.json`, the same one `agent-try.mjs` replays. The orchestrator passes that path
to `explore.mjs`, `flow-run.mjs` and `widget-fit.mjs`; only `explore.mjs` writes it.

### 4.4 `explore.mjs`: press each control once

`node explore.mjs <appId> <outPng> [--fixtures <file>] [--max <n>]`, run by `probeRuntime` with
`<outPng>` = `registry/<id>/.probe.png`.

1. A fresh browser context (1100 × 820) for each open, because the shell restores open windows from local state
   and a restored window is not in capture mode. The script waits 0.7 s after load, up to 8 s for the hook and 8
   s for the window, then 3.8 s for the app to render and finish its first requests.
2. The app's frame is the frame with the most tagged controls, else the most text. A snapshot of it records the
   visible text, the tagged controls, and the DOM measurements: text cut by an `overflow` that does not scroll
   and is not an intended clamp or ellipsis (up to 6), images that failed to load, sideways overflow of the page,
   and controls whose label says "copy" (or "sao chép") but carry no copy attribute (up to 4). An app with no
   frame text is read from the window pane instead.
3. A screenshot of the window pane goes to `<outPng>`.
4. **Plan**: the distinct actions of the first screen, external links skipped, at most 3 per family (the text
   before the first `:`) and `--max` (10) in all.
5. For each planned action: when it is not on the current screen, the app is opened again from scratch (at most 4
   times); if it is still missing, the step is recorded as skipped. Otherwise the element's `click()` is called
   inside the frame, and the script waits until the screen text and the capture log are the same on two reads in
   a row (0.6 s, then up to 14 reads 0.45 s apart). The step records whether the text changed, its length before
   and after, the first 260 characters, the net calls and AI calls of that press, errors, and the DOM measurements.
6. `<outPng>.explore.json` gets `{ok, cap, steps, dom, homeText, error}`. The exit code is 1 when the run itself
   failed.

It goes one press deep from the first screen and types nothing. Its data is the owner's: the app reads real
storage and records, and its writes are faked.

### 4.5 `flow-run.mjs`: drive one recorded flow

`node flow-run.mjs <appId> --flow '<json>' | --flow-file <path> [--fixtures <file>]`, or `--introspect` to list
the app's buttons, inputs and text. `probeFlows` runs it once per flow. The guard is in `blank` mode: the app
starts as a newly installed one would, with no storage and no records, and nothing it writes is kept.

The run opens the shell with the probe token, so the shell takes the owner's settings, the place of the chat
among them. A chat set to float covered half of the app's window, and a press under it never landed (issue #194).
So the run's shell state has the chat put away (`dock: "hidden"`, as when the owner hides it: the shell lays the
windows out for that, and a skin cannot bring it back), and the other layers of the shell's that are not the app
(the chat button, what it heard, toasts, the no-model notice) are hidden. The app's window then gets the same room
for every owner; its size is in the output (`window`). A failed step's detail keeps the browser's reasons ("… intercepts pointer events"),
not the call log's steps.

Every wait is for a condition, with a ceiling: a working app goes on as soon as it is ready, and only one that never
gets there is held for the whole ceiling. The run comes right after a build, on a server that may be busy, in a
browser that starts cold. The shell, the app's window and then the app's first screen (anything shown in its frame:
a view's elements, a graphics app's canvas) are each waited for up to 30 s (`PAI_FLOW_READY_MS`). A run whose web
server, browser or shell never comes up prints `unready: true` with its `error`: the flow could not be checked. A
whole run is limited to 4 min plus what the flow's own `wait` and `ticks` steps wait (`PAI_FLOW_RUN_MS`): past it, it
says so, closes its browser and ends, as `unready` before the app's first screen, else as a failure of the step that
was running. A canvas app (tier `cards`) draws into its window with no frame: its canvas counts as its first screen. A window that does not
open, an app that fails to start (the shell shows its error view in place of the frame) or one that shows nothing
is a failure, as a broken step is, marked `startup: true`. A frame that does not answer fails `expect` and
`expectGone` ("the app's frame did not answer"): it is never taken for a page with no text. Then it works inside
`.app-pane iframe.app-frame`:

| Step | Browser behaviour |
|---|---|
| `fill` | Types into the input with that placeholder, else the first input or textarea (waits up to 15 s, `PAI_FLOW_STEP_MS`) |
| `click` | Clicks the first element whose text contains the label (Playwright `getByText`, waits up to 15 s), then waits 0.25 s. A failure says whether no element shows the text, some do and none could be pressed (with the browser's reason), or the frame did not answer |
| `expect` | The frame's visible text, or the value of any input, textarea or select, contains the text; looked at again until it does, up to 10 s |
| `expectGone` | The frame's visible text does not contain it (input values are not looked at); looked at again until it does not, up to 10 s |
| `wait` | Waits that many milliseconds |
| `ticks` | Waits N seconds of real time plus 0.3 s (N at most 30): the shell sends a tick-enabled window one tick a second |
| Anything else | Fails as `unknown step` |

The run stops at the first failing step. It prints `{appId, mode, flow, steps:[{step, ok, detail}], ok, error, unready}`
as JSON; `ok` needs at least one step. `flow-run-test` checks the step rules on a fixture app, and on one that is
slow (its first screen 6 s after it starts, a press answered a second later), which must pass.

### 4.6 `shot.mjs`: one picture

`node shot.mjs <appId> <outPath> [port]`. It opens the app (1100 × 820), waits 3.8 s, and saves a screenshot of
the window pane. Beside it, `<outPath>.theme.json` holds the colour variables the app was given and whether the
look is light, and `<outPath>.cap.json` holds the capture log. `PAI_SHOT_SKIN` applies a skin file the way the
owner's browser does; `PAI_SHOT_ORCH` points the shell at another orchestrator. Used by `reviewApp`
(`orchestrator/build/improver.mjs`: the design round and a review) and by `screenshotApp` in the canvas rounds
(`orchestrator/build/pipeline.mjs`).

### 4.7 `widget-fit.mjs`: does the tile hold its content

`node widget-fit.mjs <appId> [port] [shotPng] [--size <name>] [--fixtures <file>]`, run by `checkWidgetFit`
with a 120 s limit. The tile size is `--size`, else the manifest's `widgetSize`, else the default
(`host-web/js/widget-sizes.mjs`).

For each box it loads the shell page, appends a fixed `div` of exactly the box's size, and calls `launchApp` with
`widget: true` and the size. Network and AI requests are answered from the fixtures (else an error); data reads
return nothing. It sends a timer tick with the current time, waits 1.8 s, sends another, waits 1.2 s. Then, in
the app's frame, it lists elements that show something (their own text, an image, an SVG, a canvas, a video, an
input, a button) and reach more than 2 px past the frame's edge, and measures the page's overflow.

It measures the nominal box, and the narrow box of the same size (`narrowBox`) when that is narrower. It prints
one JSON line: `{ok, renders, fits, size, w, h, overflowW, overflowH, clipped, narrow, withData, shot, error}`.
`fits` is true when the nominal box fits and the narrow one fits or could not be measured. `withData` says
whether any fixture was used. The exit code is always 0.

## 5. Recorded flows: `flows.json`

**Who writes it.** The build agent, in the worktree next to `src/`. The view guidance (`SHARED_GUIDANCE` in
`orchestrator/prompts/build/guidance.ts`), the Rust change prompt (`modifyPrompt` in
`orchestrator/prompts/build/rust-other.ts`) and `template/js-template/CLAUDE.md` ask for 2 to 4 short flows over
the app's key actions. The view guidance and the JavaScript reference also ask for one flow that adds an item
from the empty state and, for an app that uses the network, asserts on fixed labels rather than live results.
All three say the build is gated on the flows, and the first two that a failing flow blocks publishing. It does
not: the browser replay runs after the install and starts repairs (below). `template/js-template` starts with `{"flows":[]}`.

**Where it goes.** `checkDiffScope` allows the file. `assembleBundle` (`orchestrator/build/bundle.ts`) copies
it to the bundle's `web/flows.json` when it is a plain file of at most 16384 characters that parses as JSON;
otherwise the bundle ships without it, with no message. `installToWeb` copies `web/` to the shell, so the
installed copy is `host-web/apps/<id>/flows.json`.

**Format.**

```json
{"flows": [
  {"name": "add a note", "steps": [
    {"fill": "Buy milk", "placeholder": "New note"},
    {"click": "Add"},
    {"expect": "Buy milk"}
  ]}
]}
```

A bare array of flows is read too. The steps the prompts name are `fill`, `click`, `expect`, `expectGone`, `wait`
and `ticks`. The two replays read them differently:

| | Headless (`probePlaytest`) | Browser (`probeFlows`) |
|---|---|---|
| Runs for | Rust apps without `net` or `ai`, inside the build | Every installed app, after the install |
| Read from | The bundle's `web/flows.json` | `host-web/apps/<id>/flows.json` |
| Flows run | The first 5 that hold an assert | The first 5 |
| `expect` | Text of the view tree, scene and card tree | Visible text of the frame, or a field's value |
| `fill` | Stashes the value for the next press | Types into the field |
| `wait` | A tick per second for a tick-enabled app, else nothing | Real time |
| Other steps (`act`, `expectText`, `expectData`…) | Run | Fail as `unknown step` |
| Starting data | None | None (`blank`) |

`SELF_TEST_INSTRUCTION` calls the agent-try vocabulary "the same step vocabulary as flows.json" and lists
`expectText`. A flow written with `expectText` passes headless and fails in the browser.

**How a browser failure goes back.** `probeFlows` (`orchestrator/build/probes.ts`) runs `flow-run.mjs` for each
of the first 5 flows, with the probe token and the fixture file, and parses the JSON it prints. A flow whose
output is not `ok` is run again (at most three runs, each killed after 5 min), and is a failure only when the app
failed in two of them: a failure starts a repair, a model call that changes the app, and one run on a busy server
was not enough to believe it (a press on a tab that was there timed out, and the repair renamed the tab). A run that
is `unready`, whose runner printed nothing or that was killed from here counts for nothing, and a pass after such
runs is a pass. A failure is named by the failing step of one of
its runs, or by the runner's error; a failure of the app's start (`startup` in every failed run) ends the check, as
the other flows would say the same. A flow with no pass and fewer than two failures of the app's is not a failure: it is
logged as not checked (`flow.unchecked`) and starts no repair, unless a repair has already been made, which is
then reported as still failing. A flow that fails and then passes starts no repair and is logged (`flow.flaky`). `verifyNow`
(`orchestrator/build/flow.ts`) then starts a repair: a `modify_app` request through `handleRequest`, marked
internal, whose text quotes the first two failures and says to fix the action without removing a flow or
loosening an assert. It does this up to `PAI_REVIEW_FIX_ROUNDS` times (default 1), only with a real agent and
never for an imported app, checking the flows again after each repair. The chat is told the names of the failing
flows; the details go to the activity log. A flow check that throws is logged as not run.

A headless failure goes back inside the build, as a fix round (section 2).

## 6. How the orchestrator judges a probe run

`probeRuntime(id)` runs `explore.mjs` and reads its JSON. An output that is missing or not `ok` throws, and both
callers count a throw as "not broken": `buildVerify` keeps the bundle, `probeFunctional` returns
`{bad: false}`. Otherwise it returns a verdict:

| Field | From |
|---|---|
| `viewText` | The first screen's text |
| `calledNet`, `net2xx`, `netBody`, `netError` | The net entries of the capture log, over the whole run |
| `appError` | The first error entry of the capture log |
| `errorState` | `ERR_UI` matches the first screen: a notice that a permission is missing or a feature not supported, in English or Vietnamese |
| `blank` | The first screen has fewer than 3 characters that are not spaces |
| `steps`, `hard`, `soft` | The presses, and `exploreFindings` on them |

`exploreFindings` sorts what the presses showed:

| | Finding |
|---|---|
| Hard | A press after which the capture log has an error |
| Hard | A press that blanked the screen: 3 or more characters before, fewer than 3 after |
| Hard | A press whose net call was not ok with a 2xx status, unless the answer reads as a quota (`429`, "rate limit", "daily cap" and the server's own quota wording) |
| Soft | A press after which the screen changed and holds fewer than 200 characters and less than 35% of what it held |
| Soft | Cut text, broken images or a copy control with nothing behind it, after a press or on the first screen |
| Soft | Sideways overflow on the first screen |

A screen that does not change after a press is not a finding.

`functionalFailure(v, expect)` gives the verdict; `expect` is `{net, ai}` from the capabilities. The checks run
in this order and the first that matches decides:

1. A quota answer (`capExceeded`): not broken.
2. `expect.net`, the app called the network, and no call got a 2xx: broken.
3. A runtime error: broken.
4. `errorState`: broken.
5. `blank`: broken.
6. Any hard finding: broken, naming the first two.
7. `parseLooksBroken`: a 2xx body held non-zero numbers but the screen shows `--`, two or more middle dots (`··`)
   or `N/A`, or numbers that are all zero: broken.
8. Otherwise not broken.

What follows from the verdict:

- **Inside the build** (`buildVerify`): broken gives a fix round with `functionalFixInstruction`; when the app's
  own network call failed, the API's documentation is looked up first (`fetchApiDocs`). Not broken but with soft
  findings gives at most one review round (`exploreReviewInstruction`): the agent reads the transcript and
  decides. The passing bundle is kept aside and used if that round breaks the build.
- **After the install** (`verifyNow`, through `probeFunctional`): broken starts a repair build with the reason and
  the transcript of the first 8 presses (`exploreTranscript`). Soft findings are not used.

## 7. The playthrough harness

`tools/playthrough/playthrough.mjs` checks the whole OS, not one app. It starts a fresh container
(`pai-os-playtest`, image `pai-os:local`, host ports 8791 and 8788) with a real agent, English as the first
language, Sonnet for the master and the builds, and a copy of the model sign-in. It installs a throwaway device
key as the paired device, then plays a scripted owner in plain English: chat turns, builds, design drafts,
approvals signed with that key, changes, reverts, deletes and restores, widgets, shell redesigns.

It **calls real models and costs money**. [AGENTS.md](../AGENTS.md) says to run it only when the owner of the
machine asks. It has no verdict on whether an app is good: the box is left running for a person to open.

What it does judge:

- **The flow.** `tools/playthrough/flow-trace.mjs` records every `/say` call and the event stream into a trace,
  saved as JSON lines. `orchestrator/flow-check.mjs` checks it: every message answered, no agent plumbing in the
  chat, each build card opened and closed once, widgets point at installed apps, replies kept across a reload.
  `--check <trace.jsonl>` checks a saved trace with no box and no model.
- **Its own checks**, recorded as `check` events: an app was installed, its connectors answer, a forged
  signature is refused, a widget fits its tile (it runs `widget-fit.mjs` and `widget-board.mjs` inside the box),
  data survives a change, and more per scenario.
- **Usage**: it sums the `[usage]` lines of the container's log.

Scenarios, chosen with `PAI_SCENARIO`: `default` (seven keyless MCP connectors, three apps that chain them, design
drafts, lifecycle, redesigns, widgets; network mocked), `travel` (trip apps and widgets on the live network; a
Duffel test-mode token if one is given), `regress` (few small apps; concurrency, a restart mid-build, 500 records,
attacks from outside and from an app; most steps call no model) and `freelance` (client, expense and proposal apps
through their whole data life, a reminder sent by a scheduled run to a throwaway ntfy.sh topic; live network).
`PAI_ONLY=widgets` runs only the widget part.

## 8. What these runners cannot see

**Input and layout.**

- No runner sends touch. `explore.mjs` calls `click()` on the element; `flow-run.mjs` clicks with the mouse. A
  fault that shows only under touch is not seen. The browser probes use a 1100 × 820 page, so the phone layout
  of the shell (under 640 px) is not exercised; `widget-fit.mjs` measures a narrow tile, nothing more. Whether
  synthetic touch can reach a sandboxed frame at all was not tested for this page.
- `explore.mjs` presses only tagged controls, which exist only in a view app's frame: a cards or canvas app gets
  its first screen read and nothing pressed. `flow-run.mjs` reads only the app frame, where a cards or canvas app
  draws nothing; its flows cannot pass there (read in the code, not run).
- The headless playtest finds controls in the view tree only: for a cards app the smoke presses nothing and
  `click` finds nothing. Its `tap` sends `{source:"pointer"}`, while the shell sends a canvas app
  `{source:"canvas", event:"pointer", phase}` (`app-host.js`): a canvas app that reads the shell's shape ignores a
  tap. Its timer event has no `iso` field and uses UTC.

**Network and models.**

- The headless playtest and `agent-try.mjs` see no real network or model answer. An unmocked request is an error,
  so the success path runs only with a mock or a fixture.
- The browser probes make one real GET or AI call per URL or prompt per 24 hours (`shot.mjs` on every run), from
  the app's own quota. A write to an outside service is never sent; the app gets `200` with `{}`, so what follows
  a real write is never seen.
- A fixture is a past answer. `agent-try.mjs` and `widget-fit.mjs` use it whatever its age.

**Judging.**

- Nothing checks that an app does what was asked ([build.md](build.md) section 10). The playtest asserts what a
  flow says; a text assert alone can be met by an app that never stored anything (`playtest-test` section J).
- A probe that could not run counts as a pass (`probeRuntime`, `probeFunctional`, `checkWidgetFit`). The opposite
  holds for `probeFlows`: a `flow-run.mjs` that cannot start a browser or its server prints no JSON, and each flow
  is reported as failed, which starts a repair build.
- The capture log keeps 40 entries per open. On a busy app, later presses show no net calls or errors.
- `explore.mjs` judges the first screen on the owner's real data; `flow-run.mjs` on none. An app that works only
  with data, or only without, passes one and fails the other.
- `run` in `orchestrator/build/env.ts`, which starts `explore.mjs` and `flow-run.mjs` (and `shot.mjs` in the
  canvas rounds), sets no time limit, and neither do the scripts as a whole: a browser that hangs holds the build.
  `runP` in `improver.mjs` kills `shot.mjs` after 90 s in `reviewApp` and `widget-fit.mjs` after 120 s.

**Known gaps in the code.**

- `fuzzJsPackage` ignores the run's `ok`. A JavaScript app whose button throws passes step 8; checked for this
  page with a packaged app whose only button throws. [build.md](build.md) and [app-runtime.md](app-runtime.md)
  say this step fails on a throw.
- An authored flow fails on a throw only when a later assert fails. A `flows.json` that is empty, or whose flows
  hold no assert, turns off the smoke script of `probePlaytest` (`ran: 0`, checked for this page).
- `flows.json` has two readers that disagree (section 5).

**Isolation.** The playtest worker is a `worker_thread` of the orchestrator, like the scheduled runner:
[security-claims.md](security-claims.md) section 6, rows "A background run holds no database, no network, no
filesystem" (✘) and "Its memory is capped" (✘: the 128 MB limit covers the JavaScript heap, not WebAssembly
memory). The comment at the top of `playtest-worker.mjs` claims more isolation than that. What limits the app is
the import table, and that no import reaches anything real. "A hung run is stopped" (✔) holds here too
(`playtest-test` section D). `agent-try.mjs` runs in the build cage, which has the network on
([security-claims.md](security-claims.md) section 2, "It cannot send data out", ✘); the tool itself sends
nothing. The probe token (section 4.2) is a second credential next to device sessions, and
[security-claims.md](security-claims.md) section 7 does not list it.

## 9. Where to look

| Question | File | Function |
|---|---|---|
| Which check runs for which app | `docs/build.md` | sections 3, 5, 8 |
| Headless run, steps, mocks, asserts | `orchestrator/runtime/playtest.mjs` | `runPlaytest`, `flowToScript`, `deriveSmokeScript` |
| The worker, clock and ids | `orchestrator/runtime/playtest-worker.mjs` | `fireEvent`, `deliver`, `timerEvent` |
| The import table | `orchestrator/runtime/app-imports.mjs` | `buildImports`, `declsNear` |
| Playtest inside the build | `orchestrator/build/probes.ts` | `probePlaytest`, `tickEnabledOf` |
| JavaScript step-8 smoke | `orchestrator/build/toolchain.ts` | `fuzzJsPackage` |
| The agent's own run | `orchestrator/agent-try.mjs`; `orchestrator/prompts/build/blocks.ts` | `SELF_TEST_INSTRUCTION` |
| The fixture file in the cage | `orchestrator/build/agent-runner.ts` | `runAgentPrompt` (`extraRo`) |
| Browser start and token header | `host-web/e2e/browser.mjs` | `launchBrowser`, `probeHeaders` |
| The probe token | `orchestrator/security/sessions.ts` | `probeToken`, `sessionValid` |
| The write guard and fixtures | `host-web/e2e/probe-guard.mjs` | `createProbeGuard`, `READ_PATHS` |
| Pressing each control | `host-web/e2e/explore.mjs` | |
| Replaying a flow | `host-web/e2e/flow-run.mjs`; `orchestrator/build/probes.ts` | `probeFlows` |
| Screenshot, tile fit | `host-web/e2e/shot.mjs`, `widget-fit.mjs`; `orchestrator/build/improver.mjs` | `reviewApp`, `checkWidgetFit` |
| Capture mode in the shell | `host-web/js/app.js`, `app-host.js`, `sdk.js` | `__openAppById`, `capPush` |
| Judging a probe run | `orchestrator/build/probes.ts` | `probeRuntime`, `exploreFindings`, `functionalFailure`, `parseLooksBroken` |
| Prompts after a failure | `orchestrator/build/fix-prompts.ts` | `playtestFixInstruction`, `functionalFixInstruction`, `exploreReviewInstruction` |
| Repairs after the install | `orchestrator/build/flow.ts` | `verifyNow` |
| Whole-OS run | `tools/playthrough/playthrough.mjs`, `flow-trace.mjs`; `orchestrator/flow-check.mjs` | `checkFlow` |
| Tests | `orchestrator/tests/playtest-test.mjs`, `explore-test.mjs`; `host-web/e2e/probe-guard-test.mjs`, `flow-run-test.mjs` | |
