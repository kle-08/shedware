# Build control: cancel, amend, resume

A build used to be fire-and-forget: one prompt in, no way to add to it or stop it. Three controls now
exist, all hung off one thing — the **build ledger** (`orchestrator/build/build-control.mjs`), a record per
running build (app or service) that travels with the build through `AsyncLocalStorage`.

| The build is… | amend ("sẵn tiện…") | cancel |
|---|---|---|
| agent writing code (first pass) | **injected**: the agent gets it after its current tool call and does it in the same pass | agent killed, worktree dropped, nothing installed |
| gates / playtest / repair rounds | **queued**: runs as one follow-up modify the moment this build ends | pipeline stops at the next checkpoint, nothing installed |
| past the commit point (installed, post-install checks) | queued | stops the remaining auto-fix; the reply names the installed version and offers a revert |
| finished | a new modify, which **resumes** the agent's conversation if recent | n/a (`revert_app`) |

## Pieces

- **Ledger** — `createBuildControl()`: `begin / run / end / list / cancel / amend`. `GET /builds` lists it;
  `/building` (ids only) is unchanged for the shell's card reconcile.
- **Live agent** — the claude adapter has a `live` mode (`build-agents.mjs`): the prompt goes in on stdin as
  `stream-json` and stdin stays open. `--replay-user-messages` echoes a message when the agent takes it;
  a turn's `result` ends the run only when no sent message is still un-echoed. An amendment that is never
  taken is handed back to the ledger as queued, never lost. `PAI_AGENT_LIVE=off` restores one-shot argv.
- **Cancel** — marks the record, kills the agent (bwrap `--die-with-parent --unshare-pid` takes the whole
  tree), and `throwIfCancelled()` checkpoints stop the pipeline. `commitPoint()` sits synchronously right
  before `publishBundle`: a cancel lands before it (previous version untouched) or after it (installed).
  A probe/canvas preview already copied to the device is rolled back to the previous install.
- **Amend window** — `openAmendWindow()` is open only around the main agent pass (`buildVerify`, service
  first pass). The spec's request text is extended too, so checks and repair rounds judge the amended ask.
- **Resume** — after the main pass the conversation transcript is kept in `registry/.sessions/<app>/`.
  A modify within `PAI_AGENT_RESUME_MS` (45 min) of the *same version that conversation built* seeds the
  transcript into the agent's isolated home and runs `--resume`; any mismatch or failure → a fresh agent.
  `PAI_AGENT_RESUME=off` disables it. Apps only (services always start fresh).
- **Master** — tools `amend_build {id, text}` and `cancel_build {id}`; the BUILDING list in its context
  says for each build whether an amendment would be applied live or queued.
- **Shell** — the in-progress build card has a Cancel button (`POST /build/cancel`).

## Endpoints

`GET /builds` · `POST /build/cancel {id}` · `POST /build/amend {id, text}`

## Tests

`node orchestrator/tests/build-control-test.mjs` (ledger, cancel, amend, commit point, stream reader, resume
rules, master plan validation). The agent-level behaviour (inject mid-run, cancel, resume across
worktrees) needs a real model run and is not in the deterministic suite.
