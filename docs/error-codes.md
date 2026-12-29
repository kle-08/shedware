# Error codes

An error that code must tell apart carries a stable `code` beside its message (issue #140):
`{ ok: false, code: "bad_signature", error: "…" }`. The message is for people: it may be reworded, and it is
translated. Code decides on `code` only. Deciding by matching the message broke as soon as a message was reworded
or translated, and kept some messages from being translated at all.

The codes and the helper that makes such an answer (`fail(code, message)`) are in `orchestrator/lib/fail.ts`.

| Code | Who gives it | Who decides on it |
|---|---|---|
| `bad_signature` | every route that verifies a paired device's signature (`badSignature()`) | the shell pairs the device again and retries (`isBadSignature` in `host-web/js/api.js`) |
| `over_quota` | a capability whose daily limit for the app is reached (`runtime/cap-handlers.ts`) | the build's checks do not take it for a fault of the app (`isQuotaRefusal` in `build/probes.ts`) |
| `timed_out` | a model call that ran past its limit (`llm/claude-once.ts`, `llm/llm.mjs`) | the master's reply when it could not be called (`failureReply`); a design that ran out of time (`master/dispatch.ts`) |
| `cut_off` | a model's answer that reached the longest it may write, with another provider than the Claude CLI (`llm/llm.mjs`) | a design too large for one answer (`master/dispatch.ts`) |
| `went_silent` | a model call stopped for printing nothing (same places) | the same |
| `app_hung` | the page of a graphics app's frame, when it stopped the app for not answering (`host-web/js/graphics/host.js`) | the build's run check (`renderProblem` in `build/graphics-build.ts`) |
| `no_board` | the home board check, when the skin's page has no board (`host-web/e2e/widget-board.mjs`) | the skin build (`build/skin-builder.mjs`) |

**The signature's words.** A refused signature still answers the English words `bad device signature` beside its
code: a shell from before codes re-pairs on them. `isBadSignature` reads them only when an answer has no code
(an orchestrator from before codes). Once no such shell is left, the words can be translated like any other. One
route refuses with the words only: `POST /devices/code`, where `code` is the pairing code itself, so a refusal can
never be taken for a code to show.

**Errors from outside** (the model CLI, a provider, bwrap, podman, the browser, a remote service) come with no code
of the OS's. Where code must tell them apart, it reads them in one marked place each, with structured fields
first: `failureReply` in `master/master.mjs`, `couldNotRun` in `files/shown-pictures.ts`, `worldGone` in
`browser/page-tools.ts`, `isQuotaRefusal` (a service's 429 before its words).

**The check.** `tests/architecture-test.mjs` refuses a regex test, `includes`, `startsWith` or `endsWith` on an
error's text in `host-web/js`, the orchestrator and the browser runners the OS uses (`host-web/e2e/flow-run.mjs`
and the like), except on a line marked `error-text-ok` (or the comment line just above it, or a block between
`error-text-ok-begin` and `-end`), which says whose words are read. It shows first that it flags the lines this
change removed.
