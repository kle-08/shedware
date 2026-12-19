# AGENTS.md

Rules for AI coding agents (and the people driving them) working on this repository. Short on purpose: only
what you cannot work out from the code. What the project claims about security, and what is still open, is
in [`docs/security-claims.md`](docs/security-claims.md); read it before a change that touches a boundary.

Comments and commit messages cite findings by an id such as `S29` or `B14`, often as "AUDIT.md S29". Those are
rows of the maintainer's audit log of the refactor that came before the first public release. The log itself
is not published; each finding is described at the place that cites it.

## What this is

A personal OS where an AI builds the apps. Four parts:

- `orchestrator/`: the server (Node ≥ 22.5, TypeScript run without a build step). It talks to the models,
  builds apps in a cage, stores data, and mediates everything an app may do.
- `host-web/`: the shell, a PWA in plain JavaScript with JSDoc types. Apps run in sandboxed iframes.
- `contracts/`: the app contract (WIT interfaces, JSON schemas). `host-test/` (Rust) fuzzes apps against it.
- `template/`: what a build agent starts from. Its rules are in `template/CLAUDE.md`, not here.

You are developing the platform. You are not the build agent the orchestrator runs to write an app.

## Checks

Run from `orchestrator/` unless noted. A change is not done until these pass.

| Command | What | When |
|---|---|---|
| `node test-all.mjs` | fast set, no network or model (seconds) | after every change |
| `npm run test:local` | adds the tests that need this machine's tools, such as the cage and cargo (~90 s) | before every commit |
| `node ../host-web/e2e/run-all.mjs` | the shell in a real browser (needs Chrome, minutes) | when `host-web/` or a route it calls changed |
| `make check` (repo root) | contracts and `host-test` | when `contracts/` or `host-test/` changed |
| `node ../tools/i18n-lint.mjs` | must print 0 | when a user-facing string changed |
| `npm run format` | Prettier, the only way to format | before every commit |

Paid tests (`agent-test`, `e2e-turn-test`, `service-e2e-test`) and `tools/playthrough/playthrough.mjs` call real models and
cost money. Run them only when the owner of the machine asks.

Passing tests are not proof that an app works. For a change to what apps can do, say what was run for real
(a build, a playthrough) and what was not.

## Rules

**Security: do not weaken it, do not work around it.**

- Never read, write or print the owner key or the vault (`~/.config/pai-os`), and never write code that lets a
  model do so. Secrets are named, never logged, printed or returned.
- Do not loosen code that checks permissions, signatures, sessions, the cage (`build/sandbox.mjs`) or the
  network guard (`integrations/net.mjs`) without the maintainer's explicit approval. A model call that uses
  tools goes through `llm/claude-once.ts`, in the cage. Nothing runs unconfined as a fallback: refuse instead.
- Everything an app sends to the host is untrusted: bound its size, validate it on the host side, answer an
  error instead of crashing.
- Never pass `--no-sandbox` to a browser.
- Never commit secrets, logs, databases or anything from `orchestrator/registry`, `workspace`, `trash`,
  `backups` or `host-web/apps`.

**Data.**

- Never open the data of a running install (those folders, `*.db`, `*.log`) to test or debug. Tests use
  throwaway folders: the first import of every test file is `./test-env.mjs`.
- A test box never borrows from the machine it runs on (apps, keys, language). It builds its own, in English
  (`PAI_FIRST_LANG=en`).

**Code.**

- Orchestrator: TypeScript that Node can strip (no enums, no namespaces). Shell: JavaScript with JSDoc.
  Arrow functions, ES modules; a dynamic `import()` only to load an app's bundle.
- Prompts sent to models are in English. Every string a user reads goes through the i18n tables
  (`docs/i18n.md`), in every language the OS speaks.
- State paths come from `config/paths.ts` and settings from `config/settings.ts`: never build one by hand or
  read `process.env.PAI_*` directly.
- Format only with `npm run format`. A Prettier run with your own glob reformats files that are excluded on
  purpose.
- An interface an app can call exists in three places that must agree: `contracts/`, the browser SDK
  (`host-web/js/sdk.js`) and the server-side runtime (`runtime/app-imports.mjs`). Tests compare them; when you
  add to one, add to all.

**Commits.**

- One problem per commit. A bug or security fix comes with a test that fails without it. A fix that changes
  what the project can claim updates `docs/security-claims.md` in the same commit.
- Messages say what changed and why, in plain words. No attribution trailers.
- Never push straight to `main`, and never rewrite history that was shared.

**Pull requests** (from the day the repository has a remote; until then, commits on `main`).

- Every change goes through a pull request, the maintainer's included.
- A pull request links the issue it resolves. A typo, a doc fix or a change of a few lines needs no issue.
- One problem per pull request.
- Its description says which checks were run, what was not run, and how AI was used (the template has the
  three lines). A pull request opened by an agent names the person who answers for it.
- Before a merge: the checks pass, and someone other than the author has reviewed it: a person, or a
  different model from the one that wrote it.
- New findings and new work are issues.

**Reporting.**

- No invented numbers: a time, a size or a cost is measured, or marked as an estimate.
- Say what failed and what was skipped, with the output. "Tests pass" is a statement about the tests named.

## Things that have bitten us

- **Two servers.** The shell's web server (`host-web/serve.mjs`) is a separate process from the orchestrator.
  After a change to `serve.mjs` or `host-web/js/frame-boot.js`, restart it too, or every app frame is blocked.
- **Stale test processes.** Never `pkill -f` on a pattern that matches your own command.
- **A gate that never ran.** Twice a check passed everything because it was not really running (a fuzz host
  missing interfaces, a skin gate loading a 404). When you add a check, prove it fails on a bad input.
- **Experiments.** `orchestrator/experiments/` and `*-verify.mjs` scripts act on real folders: do not import or
  run them; `node --check` only.

## Contributions made with AI

Welcome, on two conditions: say so in the pull request, and understand what you send. The template asks for
the tool, the extent (assisted, generated, autonomous) and what you checked yourself; "none" is an answer, an
empty section is not. Commits carry no attribution trailers. A change its author cannot explain is not
reviewed, and an agent's claim ("verified", "tests pass") is checked like anyone else's.
