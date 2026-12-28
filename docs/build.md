# How an app is built

A request ("create this app", "change that app") becomes a spec, a fixed description of what to build. A
build agent (a coding model run as a command-line program) writes the code in a throwaway folder, inside an
OS-level cage. The OS then checks the result step by step and sends the agent back with the exact error when
a step fails. A build that passes is signed and installed at once, or waits for the owner's signature when it
is a new app or gains a permission. After the install the OS runs the app and repairs what is broken, a
bounded number of times.

All paths are under `orchestrator/`. Terms used below:

- **worktree**: the throwaway folder the agent writes in (`workspace/<id>-<version>`).
- **manifest**: the app's `manifest.toml`: id, version, and the capabilities (permissions) it asks for.
- **bundle**: the built app on disk (`registry/<id>/<version>`): manifest, web files, source.
- **preview**: a bundle installed in the shell with the agent's signature only, so that a probe can run it.
- **real agent**: the server runs with `AGENT=1` (`run.mjs`). Otherwise `mockBuilder` fills a template.

## 1. Entry

| Who starts it | Function | Notes |
|---|---|---|
| The master's plan (`create_app`, `modify_app`, `improve_app`) | `startBuild` in `build/flow.ts`, called from `master/dispatch.ts` | Runs in the background |
| An approved design draft | `startBuild`, called from `design/drafts.ts` | Same path. A new app from a design is asked for as a view app (`surface: "view"`) |
| `POST /requests` | `trackedRequest` | Waits for the result; no checks after install |
| `POST /import` | `importApp` | See [import-app.md](import-app.md) |
| An app's runtime error report | `healApp`, then `heal` in `build/pipeline.mjs` | Section 7 |
| The nightly job | `runNightly` in `server.mjs` calls `process_` directly | Section 7 |

`startBuild` answers `building` when the app id is already in its `inflight` set. Otherwise it opens a
record in the build ledger (`build/build-control.mjs`) and runs `runBuildFlow`. The ledger is what makes a
running build cancellable and amendable: see [build-control.md](build-control.md).

`handleRequest` accepts only `create_app` and `modify_app`. It stores the request (`db.enqueue`), marks it
`building`, and calls `process_` through `oneAtATime`, a queue per app: builds that come this way, and
repairs through `healApp`, run one at a time for one app. A build that throws is stored as `failed`.

### From request to spec

`process_` (`build/pipeline.mjs`) first settles the app id. A create takes `slugify` of the short name the
master gave. If an app with that id exists, the build stops with `exists`: nothing is built.

`specFromRequest` (`build/spec.ts`) then decides, with no model involved:

- **version**: `0.1.0`, or the last number plus one, counted from the highest version on disk
  (`highestExistingVersion`), so a build after a revert never reuses a number.
- **surface**: `canvas` (a game), `view` (an app that draws its own HTML) or a widget (a view app shown as a
  home tile). The master's choice wins; a keyword match on the request text is the fallback for a create.
- **language**: a canvas app is Rust. A new view app or widget is JavaScript unless `PAI_VIEW_RUNTIME` or
  `PAI_WIDGET_RUNTIME` is `rust`. A modify keeps the app's surface, language and name.
- **graphics**: a fourth surface, for a 3D scene or game. It is not a WebAssembly component and is built by
  other steps: [graphics-apps.md](graphics-apps.md). The rest of this page describes the other three.
- **template**: `canvas-template`, `js-template` or `view-template` under `template/`.

`process_` adds what the agent is told: the owner's style rules, connector tool lists, the shapes of
existing data types, and for a modify the app's current source (`latestSource`) and build history
(`recentMemory`). When the request text names an outside host (`apiHostsIn`), one model call looks up that
API's documentation (`lookupApiDocs` in `build/fix-prompts.ts`); `PAI_API_DOCS=off` skips it.

## 2. The agent pass

`buildVerify` runs the standard path. A canvas app takes another path (section 7).

1. **Worktree.** `createWorktree` (`build/worktree.ts`) copies the template. For a modify it writes the
   app's current source and manifest over it, with the new version. A JavaScript worktree has no `lib.rs`
   and no `Cargo.toml`. `snapshotSource` records the state before the agent runs.
2. **Agent.** `agentBuilder` (`build/agent-runner.ts`) picks the prompt and calls `runAgentPrompt`. The
   agent always runs through `wrapCommand` (`build/sandbox.mjs`); when no cage can be made the run is
   rejected, never started uncaged. [security-claims.md](security-claims.md) section 2 lists what the cage
   holds and what it does not. A JavaScript modify gets no `Write` tool: only `Read`, `Edit` and `node` (to try the
   app), so that it patches the source and cannot replace it.
3. **Limits.** Every run is stopped after `PAI_AGENT_IDLE_MS` of silence (5 minutes): a process that hangs
   would hold its build slot for ever. The limit on a run's whole time depends on who is there. A build the
   owner asked for (`watched` on its build record: a request in the chat, a service build) has none: the owner
   sees its card and can stop it, and time does not say whether work is getting anywhere (a large game
   written in one run was killed at its thirtieth minute while still writing). A run nobody watches (a
   self-repair, the nightly pass) is stopped after `PAI_AGENT_HARD_MS` (30 minutes): an agent that loops
   there would run all night. `PAI_AGENT_HARD_WATCHED_MS` sets a limit for watched builds where one is
   wanted. A stop is written to the log with its reason and how long the run had lasted; what it cost is
   not known, since the CLI reports that only when it ends itself.
   A first pass that is stopped is **continued once**: the conversation so far is copied out of the
   agent's home before it is deleted, and a second run resumes it with the files as they were left, told to
   finish what is half-written and to list in `DEV_LOG.md` what it leaves out (`continuePrompt`). Stopped a
   second time, or impossible to resume, the build ends as `failed`. A change made soon after a build
   continues the conversation that built the app; when THAT run does not finish, a new agent follows. If the
   continued run had worked (it made edits, ran commands) before it ended, the new agent is told it is taking
   over (`takeoverNote`): how long the other run worked, why it ended, that its edits are in the files, and
   to check them against the request and finish what is missing. If it could not start at all, the new agent
   builds the normal way. Why any run ended without finishing is written to the log. A first pass that fails for another
   reason throws, and the build ends as `failed`. The prompt tells the
   agent to run its app with `agent-try.mjs` before it finishes; the pipeline does not check that it did.

### The first-pass gate

`firstPassGate` runs once, on what the first pass changed. It ends the build; it does not send the agent
back. Every later check does.

| Check | Function | Effect |
|---|---|---|
| Change scope | `checkDiffScope` in `build/diff-scope.mjs` | A file outside `manifest.toml`, `DEV_LOG.md`, `flows.json`, the icon, `pictures.json` and the `.rs`, `.js` or `.ts` files under `src/`, a symlink, an added secret pattern, or a deleted source file ends the build as `failed`. Only with a real agent. Off with `PAI_DIFF_SCOPE=off` |
| No change | `snapshotSource` compared | Source, manifest, icon and `pictures.json` all byte-identical to the seed: the build ends as `no_change`, with the reason the agent wrote as `NO CHANGE: …` in `DEV_LOG.md` (`noChangeReason`). Off with `PAI_NOOP_GUARD=off` |
| Picture list | `readPictureList` in `build/pictures.ts` | A `pictures.json` that cannot be read ends the build as `failed` |

## 3. The check loop

The loop runs up to 3 rounds for a create and 4 for a modify or a repair. Each round runs the checks below
in order. The first one that fails re-prompts the agent in the same worktree with the error, and the next
round starts from the top. The mock builder and an import are never re-prompted: a failure ends the build.

| # | Check | Function | On failure |
|---|---|---|---|
| 1 | Capabilities are read from the worktree's manifest | `parseManifestCaps` in `runtime/capabilities.mjs` | A `[capabilities.schedule]` section the previous version had and the agent dropped is written back |
| 2 | Reserved data types: the manifest asks a data grant on a type the OS owns | `reservedDataTypesIn` | Agent told to use a type of its own |
| 3 | Data contract: every written type is declared, no other app's type is declared, stored records still fit | `contractProblems` in `data/contracts.ts`; see [data-contracts.md](data-contracts.md) | Agent told to fix the manifest |
| 4 | Compile or package | `buildWorktree` in `build/toolchain.ts` | Log tail sent back |
| 5 | Imports against declared capabilities | `verifyImports` | Agent told to declare the capability or drop the import |
| 6 | Transpile for the browser | `transpile` | Log sent back |
| 7 | Bundle assembled in the registry | `assembleBundle` in `build/bundle.ts` | Throws when the output holds a link |
| 8 | Fuzz or smoke run | `fuzz` | Faults sent back |
| 9 | Pictures: the agent lists them in `pictures.json`; the OS makes them with an image model, each at most once per build. See [graphics.md](graphics.md) | `fulfil` in `build/pictures.ts` | Never fails the build |
| 10 | Playtest or browser probe | `probePlaytest`, `probeRuntime` in `build/probes.ts` | Observed behaviour sent back |
| 11 | Design round (new app only) | `designPass` | Never fails the build |

**Step 4, Rust.** `rustSourceProblem` refuses a worktree that holds `build.rs`, `.cargo`, a toolchain
file, or a `Cargo.toml` that is not a template's byte for byte. The OS puts the template's `Cargo.lock` in
place and fetches the template's crates from its own copy of the template (`warmCrates`). Then `cargo
component build --release` runs in the cage with the network off (`runCaged` in `build/env.ts`).
**JavaScript:** nothing is compiled. The app's source is `src/app.js`, alone or with other `.js` files under
`src/` that it imports by relative path. `bundleJsSource` (`build/js-source.ts`) joins them into one module
with esbuild; an app in one file is taken as it is, byte for byte. Only the app's own plain files under
`src/` and `pai:os` interfaces can be imported (no package, no `import()`, nothing outside `src/`, no link).
`buildJsWorktree` then checks that the joined module parses and imports only `pai:os` interfaces
(`checkJsSource`), and packages it with the engine. What is installed is one file either way; the stored
version, the app's history and the start of a later change hold all the files (`tests/js-source-test`).
An imported app (`build/import.ts`) is still one file.

**Step 8.** A Rust bundle goes through the Rust test host (`host-test fuzz`, 100 inputs). A trap, invalid
output, a missing import, a failed instantiation or a limit fault fails it. A JavaScript bundle cannot be
loaded by the test host; `fuzzJsPackage` starts it headless, presses each control of the first screen once,
and fails on a throw, a freeze, or a first screen that is not a view.

**Step 10** depends on the app (table in section 8). With neither, the app is first run after the install.

- *Playtest* (`probePlaytest`): the bundle runs headless in Node with a virtual clock, against the flows
  the agent wrote in `flows.json`, or a derived smoke script when there are none. A failure drives a fix
  round. If it still fails on the last round the build passes anyway. See [playtest.md](playtest.md).
- *Browser probe* (`probeRuntime`): the bundle is installed as a preview (`probeInstall`, after
  `snapshotInstall` saved the current install) and `host-web/e2e/explore.mjs` presses each control once.
  `functionalFailure` fails it on a failed network call, on a connector call the OS
  refuses, or one the service refused when none was answered (`connectorFailure`; not after one that was not sent),
  on a "could not load" screen though the connector answered, a runtime error, a "permission needed" screen, a
  blank screen, a press that breaks, or real data shown as zeros. A probe that could not run counts as a
  pass. A pass with suspicious findings (cut text, broken images) gives the agent one review round
  (`exploreReviewInstruction`); the passing bundle is kept and used if that round breaks the build.

**Before step 11, a new app that holds a connector** is run once on its preview (`connectorPass`). Only its
connector calls are judged, and none is sent: the owner has not approved it yet. A wrong call sends the agent
back, at most twice and never on the last round. The bundle is kept first, here and when a change to an installed
app is run, so a connector alone never makes a build fail. After the approval the check of the install runs it again, now
with the calls that only read sent for real, repairs what fails, and tells the owner what could not be tried
(`untriedLines` in `build/decisions.ts`; [playtest.md](playtest.md) section 4.3).

**Step 11.** For a new app built by a real agent, `designPass` installs the preview and `reviewApp`
(`build/improver.mjs`) takes a screenshot and asks a model for layout notes. With notes, the agent gets one
round (`designFixInstruction`) and the loop runs again; if that breaks the build, the bundle from before
the notes is used. `PAI_REVIEW_FIX_ROUNDS=0` turns it off.

**What feeds a fix round.** The prompts are in `build/fix-prompts.ts` and inline in `buildVerify`. Each
carries the observed failure: the compiler log, the undeclared imports, the fuzz faults, the playtest trace
(`playtestFixInstruction`), or what the probe saw on screen and on the network
(`functionalFixInstruction`). When the app's network call itself failed, `fetchApiDocs` looks up the API's
documentation first and adds it. The last fix round of steps 4 to 10 runs on the stronger model
(`PAI_AGENT_MODEL_HARD`). An agent error in a fix round is ignored; the checks run again on what is in the
worktree. When the rounds run out the build ends as `failed` with the last error. In every case
`buildVerify` removes the worktree and takes any preview back off the shell (`settlePreview`).

## 4. Signing and publishing

`requiredSigner` (`build/bundle.ts`) compares the installed version's capabilities with the new ones:

- No previous version: **owner**. Every new app needs the owner's approval.
- `gainedSensitive` (`runtime/capabilities.mjs`) is true: **owner**. That is a capability marked
  `sensitive` in `CAPABILITIES` that the app did not have, a new connector, or a wider scope of one it had
  (`widenedScopes`: a new network host, a higher daily limit, another app's data type, and so on).
- Otherwise: **agent**.

**Agent-signed.** `commitPoint` is the last moment a cancel can stop the install. `publishBundle`
(`build/publish.ts`) writes `SHA256SUMS` and `SIGNATURES`, records the version in the database, copies the
web files to the shell (`installToWeb`), registers the app's data types and commits the source to the
app's history repository. The result is `published`.

**Owner-signed.** The bundle is stored in `ctx.pending` (kept on disk by `build/pending-store.mjs`) and the
result is `awaiting_approval`, with the gained capabilities for the approval card (`capsAdded`). Nothing is
installed. `handleApproval` (`approvals/approvals.ts`) calls `finalizeApproval`, which checks the device's
signature over request id, bundle hash and decision, checks that the bundle folder still has that hash (it
installs nothing and drops the request otherwise), signs as agent and owner, and publishes. A new app that waits
here is not built a second time (`process_` answers `failed`): a new app always has the same first version, and a
second build would write over the bundle the waiting request names.

## 5. After the install

`runBuildFlow` and `handleApproval` both call `verifyAndReport`, which queues `verifyNow`
(`build/flow.ts`) per app. A repair here is a new `modify_app` request through `handleRequest`: a full
build with all the checks above. If it does not end as `published`, the loop stops and the chat says why.

| Check | Runs for | Function | Repairs |
|---|---|---|---|
| Widget fit: the content fits its tile | A widget, or an app pinned as one | `checkWidgetFit` in `build/improver.mjs` | Up to 2 |
| Trial run in a browser | A new app with no network or AI capability, not canvas; real agent | `probeFunctional` | Up to `PAI_REVIEW_FIX_ROUNDS` (1) |
| Data probe | Any app with a network or AI capability; real agent | `probeFunctional` | Up to `PAI_REVIEW_FIX_ROUNDS` |
| Flow replay: the app's `flows.json` in a real browser | Every app that ships flows (at most 5 flows) | `probeFlows` | Up to `PAI_REVIEW_FIX_ROUNDS`; real agent |

A widget that still does not fit skips the trial run and the data probe. A check that still fails after
its repairs leaves the app installed and tells the owner. An imported app is checked and never repaired.

## 6. Outcomes

| Status | Meaning | Left on disk |
|---|---|---|
| `queued`, `building` | `startBuild` accepted the build, or one is already running for the app | Nothing yet |
| `exists` | A create named an app id that is installed | Nothing |
| `no_change` | The first pass changed no source, manifest, icon or picture list | Nothing; the worktree is removed |
| `failed` | A gate stopped the build, the rounds ran out, the agent could not run, the app was deleted meanwhile (`buildFor` in `build/pipeline.mjs`), or the server restarted during the build (`closeInterruptedBuilds` in `build/interrupted.ts`) | Worktree removed, preview taken back. A bundle folder of a failed round can remain in the registry, unsigned and not installed |
| `cancelled` | The owner stopped it before `commitPoint` | As `failed` |
| `published` | Signed and installed | The signed bundle, the install in the shell, a database row, a commit in the app's history |
| `awaiting_approval` | Built; waits for the owner's signature | The unsigned bundle and a pending entry. Not installed |
| `needs_owner` | An unattended build that would need approval | An unsigned bundle folder. Not installed, nothing pending |
| `healed`, `escalated`, `busy`, `unknown_app` | Answers of a repair (section 7) | `healed` is a published version |

## 7. Variants

**Modify.** Seeded from the installed source and manifest; keeps language, surface and name; 4 rounds; no
design round; may be signed by the agent alone. A modify soon after the build that produced the installed
version continues that agent session (`resumableSession`).

**Canvas app.** `process_` sends a NEW canvas app to `buildWithFeedback` unless the request says
`polish: false` or is unattended. After the agent pass and the first-pass gate, each round runs `roundBuild`
(compile, imports, transpile, fuzz; up to 2 fix prompts), installs an agent-signed preview, takes a
screenshot, and asks a model to judge it (`critique`); the agent gets the issues. Up to 2 such rounds
(`PAI_POLISH_ROUNDS`). The preview is taken back when the rounds end, and the bundle goes on like any other
app's: signed and installed, or left waiting for the owner's approval. A change to a canvas app is built like
a change to any app (`buildVerify`). There is no try-out step: a game used to stop at a preview with a
"refine" box until the owner signed (`awaiting_feedback`, `POST /refine`); what to change next is now said
in the chat, and a version that is not wanted is reverted.

**Import.** `importBuilder` (`build/import.ts`) copies a folder with a JavaScript view app into the
worktree in place of the agent pass. No model is called. See [import-app.md](import-app.md).

**Repair after a runtime error.** `heal` builds a modify whose request is the reported error. Two limits
apply, counted over 24 hours in the `fixes` table: 2 repairs per app and error text, and
`PAI_HEAL_PER_DAY` (4) repairs per app whatever the error. Past either, the answer is `escalated` and
nothing is built. The error text comes from the app, so `healRequestText` (`build/spec.ts`) puts it between
two marker lines, cut to 2000 characters, under an instruction that it is data and that nothing it asks for
is to be done. A repair that would need the owner's signature is not installed and ends as `failed`.

**Nightly improvement.** `runNightly` picks up to `PAI_NIGHTLY_MAX` apps (`scanCandidates`) and calls
`process_` with `unattended: true` and a fixed "fix bugs, change nothing else" request. An unattended build
never takes the canvas path and never leaves an approval waiting: it is published with the agent's
signature or ends as `needs_owner`. After a publish, `reviewApp` looks at the app and logs its verdict.

## 8. Which check runs for which app

Columns are for a real agent. "Net/AI" means the manifest declares a network or AI capability. The mock
builder and an import run rows 1 (without the scope check), 3, 4, 5 and 6; section 5 has the rest.

| Check | Rust create | Rust modify | JS create | JS modify | Canvas |
|---|---|---|---|---|---|
| Scope, no-change, picture list | yes | yes | yes | yes | yes |
| Reserved types, data contract | yes | yes | yes | yes | no |
| Caged compile with `rustSourceProblem` | yes | yes | packaged | packaged | yes |
| Imports, transpile | yes | yes | yes | yes | yes |
| Test-host fuzz | yes | yes | smoke run | smoke run | yes |
| Pictures made | yes | yes | yes | yes | no |
| Node playtest | no net/AI | no net/AI | no | no | no |
| Browser probe inside the build | no | net/AI now, and net or AI before | no | always | no |
| Design round | yes | no | yes | no | no |
| Screenshot critic | no | no | no | no | create only |
| Trial run after install | no net/AI | no | no net/AI | no | no |
| Data probe after install | net/AI | net/AI | net/AI | net/AI | net/AI |
| Flow replay after install | yes | yes | yes | yes | yes |
| Widget fit after install | widgets | widgets | widgets | widgets | no |

## 9. Model calls in one build

| Step | Calls | Setting |
|---|---|---|
| API documentation lookup before the build | 0 or 1, with web search | `PAI_DOCS_MODEL` |
| Agent first pass | 1 agent run | `PAI_AGENT_MODEL`; another provider's own model with `opencode` ([models.md](models.md)) |
| Fix rounds | Up to 2 runs (create) or 3 (modify, repair) | `PAI_AGENT_MODEL`; the last one `PAI_AGENT_MODEL_HARD` |
| API documentation after a failed network call | 0 or 1 per failing round | `PAI_DOCS_MODEL` |
| Design round | 1 review call with a screenshot, then 1 agent run if there are notes | `PAI_AGENT_MODEL` |
| Canvas rounds | Per round: 1 critic call, 1 agent run; up to 2 fix runs per failed rebuild | `PAI_AGENT_MODEL` |
| Pictures | One image request per new picture, at most 64 listed | `PAI_IMAGE_MODEL`; no budget |
| Each repair after install, each refine, each heal | A whole build again | as above |

Settings are in `config/settings.ts`; the master's planning call (`PAI_MASTER_MODEL`) comes before these.
Compile, imports, fuzz, playtest, the browser probes, flow replay and widget fit call no model. Fix, review
and design rounds share the round budget; nothing else caps the calls of one build.

## 10. Not built, not checked

- The change-scope check runs on the first pass only. Later rounds are covered by `rustSourceProblem` at
  each compile, and by nothing for a JavaScript app beyond the packaging check.
- Reserved types and data-contract problems send the agent back but do not fail a build. On the last
  round, and for an import, the build goes on with them.
- The playtest is advisory, and a probe that cannot run counts as a pass.
- A JavaScript app gets one smoke run before install, not the fuzz. A new JavaScript app, and a new app
  with a network or AI capability, is first run in a browser after the install.
- The canvas path has no reserved-type or data-contract check, no playtest, no pictures, no design round
  and no stronger model on the last try.
- Builds through `POST /requests`, repairs (`heal`) and the nightly job get no checks after install; a
  repair makes no pictures.
- The nightly job calls `process_` outside the per-app queue and outside the build ledger; it only checks
  the `inflight` set. It cannot be cancelled or amended.
- Nothing checks that an app does what the request asked. The checks find crashes, broken controls, failed
  network calls and layout faults.
- The trial runs (the playtest worker) load the transpiled `app.js` and compile the agent's WebAssembly in a
  worker thread of the orchestrator, outside the cage. `wasm-tools`, `jco` and the test host are caged.
- Nothing undoes a modify that rewrote the app: `maybeUndoRewrite` is disabled and returns at once.
