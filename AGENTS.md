# AGENTS.md

Rules for AI coding agents (and the people driving them) working on this repository. Short on purpose: only
what you cannot work out from the code. What the project claims about security, and what is still open, is
in [`docs/security-claims.md`](docs/security-claims.md); read it before a change that touches a boundary.

Comments and commit messages cite findings by an id such as `S29` or `B14`, often as "AUDIT.md S29". Those are
rows of the maintainer's audit log of the refactor that came before the first public release. The log itself
is not published; each finding is described at the place that cites it.

## What this is

Shedware: a self-hosted runtime where an AI agent builds small apps for one owner. It was called PAI-OS
until 2026-12-19, and identifiers a running install depends on keep that spelling on purpose: the `PAI_*`
settings, the `pai:os` interface namespace, the `pai-os` service units, `~/.config/pai-os`. Do not rename
them. Four parts:

- `orchestrator/`: the server (Node ≥ 22.5, TypeScript run without a build step). It talks to the models,
  builds apps in a cage, stores data, and mediates everything an app may do.
- `host-web/`: the shell, a PWA in plain JavaScript with JSDoc types. Apps run in sandboxed iframes.
- `contracts/`: the app contract (WIT interfaces, JSON schemas). `host-test/` (Rust) fuzzes apps against it.
- `template/`: what a build agent starts from. Its rules are in `template/CLAUDE.md`, not here.

You are developing the platform. You are not the build agent the orchestrator runs to write an app.

## Checks

Paths are from the repository root. A change is not done until the checks that apply pass.

| Command | What | When |
|---|---|---|
| `node orchestrator/test-all.mjs` | the fast set, no network or model (seconds) | after every change |
| `npm run test:local` (in `orchestrator/`) | adds the tests that need this machine's tools: the cage, cargo, Chrome, the type check and the format check (~90 s) | before every commit |
| `node host-web/e2e/run-all.mjs` | the shell in a real browser (needs Chrome, minutes) | when `host-web/` or a route it calls changed |
| `make check` | contracts and `host-test`; needs the Rust toolchain (`cargo-component`, `wasm-tools`) and takes minutes | when `contracts/` or `host-test/` changed |
| `node tools/i18n-lint.mjs` | must print 0 | when a user-facing string changed |
| `node tools/staging.mjs start --from <an install's checkout>` | this checkout's code on a COPY of that install's data, beside it (`CONTRIBUTING.md`, "Trying a branch on a real install before it is merged") | when what a change does can only be judged with real apps or a real model: before the merge, not after |

Format with `npm run format` (in `orchestrator/`), the only way to format; `npm run format:check` and the
`format-test` in the local set check it. Without the full toolchain, run what you can and say in the pull
request what you did not run.

GitHub runs the fast set, the type check, the format check, the i18n lint and `graphics-pure-test` on every
pull request (`.github/workflows/tests.yml`); `main` takes no merge while that is not green. It runs nothing
else: a green run says nothing about the local set, the browser tests or `make check`.

Paid tests (`agent-test`, `e2e-turn-test`, `service-e2e-test`), `orchestrator/evals/` and
`tools/playthrough/playthrough.mjs` call real models and cost money. Run them only when whoever pays for the
model usage has agreed to it.

The staging instance is where a change is tried for real before it is merged: it has the install's apps, a
real model and a real image model behind it (so it costs money), and nothing it does reaches the install
except pictures you choose to keep. Never try a branch by merging it and pulling it into a running install.
Starting it copies an owner's data and keys into a temporary folder: do it only on the owner's word, never
open the copy to read it, and stop it (which deletes the copy) when the trial is over.

Passing tests are not proof that an app works. For a change to what apps can do, say what was run for real
(a build, a playthrough) and what was not.

## Files to update with a change

Tests catch most of these, after the fact. Do them in the same commit.

- **A shell file changed:** bump `SHELL_VERSION` in `host-web/sw.js`, or browsers keep the old copy. A new file
  under `host-web/js/` or `host-web/css/` also goes in `PRECACHE` in that file.
- **A route changed:** `node tools/routes-doc.mjs` rewrites `docs/routes.md` (`routes-doc-test`). A route
  whose answer changes shape: `node orchestrator/tests/server-smoke-test.mjs --update` (`server-smoke-test`).
- **A setting or a state path changed:** `node tools/config-doc.mjs` rewrites `docs/configuration.md`
  (`config-settings-test`).
- **A prompt changed on purpose:** `node orchestrator/tests/prompt-snapshot-test.mjs --update`; the snapshot's
  diff is the review of the wording.
- **What the project can claim changed:** `docs/security-claims.md`. A page in `docs/` that the change makes
  wrong: fix it, or mark it in `docs/README.md`.

## Rules

**Security: do not weaken it, do not work around it.**

- Never read, write or print the owner key or the vault (`~/.config/pai-os`), and never write code that lets a
  model do so. Secrets are named, never logged, printed or returned.
- Do not loosen code that checks permissions, signatures, sessions, the cage (`build/sandbox.mjs`) or the
  network guard (`integrations/net.mjs`) without the maintainer's explicit approval. A model call that uses
  tools goes through `llm/claude-once.ts`, in the cage. Nothing runs unconfined as a fallback: refuse instead.
- Everything an app or a service sends to the host is untrusted: bound its size, validate it on the host side,
  answer an error instead of crashing.
- Never pass `--no-sandbox` to a browser in new code. (One existing place does, inside the cage:
  `storage/export.mjs`. It is a known finding, not a precedent.)
- Never commit secrets, logs, databases or anything from `orchestrator/registry`, `workspace`, `trash`,
  `backups` or `host-web/apps`.

**Data.**

- Never open the data of a running install (those folders, `*.db`, `*.log`) to test or debug. Tests use
  throwaway folders: the first import of every test file is `./test-env.mjs`.
- A test box (a throwaway instance started by a test, a playthrough or by hand to try something) never
  borrows from the machine it runs on: no apps, keys or language from a real install. It builds its own, in
  English (`PAI_FIRST_LANG=en`).

**Code.**

- Orchestrator: TypeScript that Node can strip (no enums, no namespaces). Shell: JavaScript with JSDoc.
  Arrow functions, ES modules. A dynamic `import()` is for loading an app's bundle, and in tests for loading a
  module after `test-env.mjs` has set the environment.
- Prompts sent to models are in English. Every string a user reads goes through the i18n tables, in every
  language the OS speaks (today Vietnamese and English, `LANGS` in `i18n/i18n.mjs`). The rules are in
  `docs/i18n.md` (in Vietnamese); `tools/i18n-lint.mjs` catches a hard-coded Vietnamese string.
- State paths come from `config/paths.ts` and settings from `config/settings.ts`: never build one by hand or
  read `process.env.PAI_*` directly.
- An interface an app can call exists in three places that must agree: `contracts/`, the browser SDK
  (`host-web/js/sdk.js`) and the server-side runtime (`runtime/app-imports.mjs`). Tests compare them; when you
  add to one, add to all.

**Commits.**

- One problem per commit. A bug or security fix comes with a test that fails without it. A fix that changes
  what the project can claim updates `docs/security-claims.md` in the same commit.
- Messages say what changed and why, in plain words. No attribution trailers.
- Never push straight to `main`, and never rewrite history that was shared.

**Pull requests.**

- Every change goes through a pull request, the maintainer's included.
- A pull request links the issue it resolves. A typo, a doc fix or a change of a few lines needs no issue.
- One problem per pull request.
- Its description says which checks were run, what was not run, and how AI was used (the template has the
  three lines). A pull request opened by an agent names the person who answers for it.
- Before a merge: the checks pass, and someone other than the author has reviewed it: a person, or a
  different model from the one that wrote it. For a pull request from outside, the maintainer arranges that.
- New findings and new work are issues.

**Reporting.**

- No invented numbers: a time, a size or a cost is measured, or marked as an estimate.
- Say what failed and what was skipped, with the output. "Tests pass" is a statement about the tests named.

## Things that have bitten us

- **Two servers.** On a machine that runs an install, the shell's web server (`host-web/serve.mjs`) is a
  separate process from the orchestrator. After a change to `serve.mjs` or `host-web/js/frame-boot.js`,
  restart it too, or every app frame is blocked.
- **Stale test processes.** Never `pkill -f` on a pattern that matches your own command.
- **A gate that never ran.** Twice a check passed everything because it was not really running (a fuzz host
  missing interfaces, a skin gate loading a 404). When you add a check, prove it fails on a bad input.
- **A check that wrote for real.** The screenshot taken during a build opened the app with its writes going to
  the real store, so an app's "first run" happened before the owner saw it. Every script that opens an
  installed app goes through `host-web/e2e/probe-guard.mjs`.
- **Experiments.** `orchestrator/experiments/` and the `orchestrator/*-verify.mjs` scripts are kept as records
  of how a piece was first proven; they act on real folders. Do not import or run them; `node --check` only.

## Contributions made with AI

Welcome, on two conditions: say so in the pull request, and understand what you send. The template asks for
the tool, the extent (assisted, generated, autonomous) and what you checked yourself; "none" is an answer, an
empty section is not. Commits carry no attribution trailers. A change its author cannot explain is not
reviewed, and an agent's claim ("verified", "tests pass") is checked like anyone else's.
