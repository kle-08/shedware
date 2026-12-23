# Contributing

Shedware has one maintainer and is early. Most of the code was written with Claude Code, and not every line
has been reviewed the way a second engineer would review it. I do not promise response times.

Most useful right now:

- **A bug report with a reproduction**: the commit, what you did, what happened, the output.
- **A "not enforced" row made enforced.** [`docs/security-claims.md`](docs/security-claims.md) lists what
  the project does not hold, in the order worth fixing. A change that closes one, with a test that fails
  without it and the row updated, is the best kind of pull request.
- **A doc that is wrong against the code.** The code is the source of truth; a page that differs is a bug.
  [`docs/README.md`](docs/README.md) says which pages are known to be out of date.

Unlikely to be merged:

- large rewrites, and changes that touch many things at once;
- a new dependency that was not discussed in an issue first;
- a change that loosens a permission check, a signature check, the session check, the cage or the network
  guard.

A security hole is not reported in an issue: see [`SECURITY.md`](SECURITY.md).

## Setting up

From source, the only tested platform is Ubuntu 24.04, x86-64, with 4 GB of memory or more. The orchestrator
needs Node 22.5 or newer (`orchestrator/package.json`; `.nvmrc` says 22).

For the whole toolchain, follow [`docs/install-ubuntu.md`](docs/install-ubuntu.md):

```bash
sudo tools/install-ubuntu.sh system    # packages, Node 22, Chrome, AppArmor profiles for bwrap and pasta
tools/install-ubuntu.sh user           # Rust, the test host, node modules, a self-check
tools/install-ubuntu.sh check          # the self-check alone
```

Read the script before you run it with `sudo`; the install page explains why it touches AppArmor. On another
distribution, that page lists what you need by hand.

The `user` half runs `npm install` in three folders: `orchestrator/`, `tools/` and `host-web/e2e/` (the last
with `PLAYWRIGHT_SKIP_BROWSER_DOWNLOAD=1`, because the browser tests use the installed Chrome).

Running the tests needs no model sign-in. Running the OS itself does, and builds cost model usage: see the
README and the install page.

## Running the tests

```bash
node orchestrator/test-all.mjs           # the fast set: no network, model, cargo, bwrap or podman
node orchestrator/test-all.mjs --list    # which test files are in which set
```

The fast set is some 60 test files and took 12 seconds on my machine. Run it after every change. Every test file
gets throwaway folders, so it cannot read or write a real install.

One test file is a plain script that exits non-zero on failure:

```bash
node orchestrator/tests/access-test.mjs
```

The other sets:

| Command | What it needs |
|---|---|
| `npm run test:local` (from `orchestrator/`) | The fast set plus the tests that need this machine's tools: cargo, `bwrap`, `pasta`, Chrome. It includes the type check and the format check. Run it before a pull request |
| `node host-web/e2e/run-all.mjs` (or `make shell-test`) | The shell in a real browser. Needs Chrome. Each script starts its own throwaway orchestrator and web server, so they run one at a time; it takes minutes. Run it when `host-web/` or a route it calls changed. `--list` prints the scripts |
| `make check` (repository root) | The contracts and `host-test`. Needs the Rust toolchain: cargo, `cargo-component`, `wasm-tools`. Run it when `contracts/` or `host-test/` changed |
| `node tools/i18n-lint.mjs` | Nothing. Must report 0 |

Every pull request runs the fast set, the type check, the format check, `tools/i18n-lint.mjs` and
`host-web/e2e/graphics-pure-test.mjs` on GitHub (`.github/workflows/tests.yml`), and `main` takes no merge
while that run is not green. Nothing else is run there: the local set, the browser tests and `make check`
stay yours to run and to name in the pull request.

### Trying a branch on a real install before it is merged

The tests run on throwaway data. To see a branch with the apps of an install, without touching the install:

```bash
node tools/staging.mjs start --from <the install's checkout>   # from the checkout of the branch
node tools/staging.mjs keep  --from <the install's checkout>   # pictures made there, copied to the install
node tools/staging.mjs stop                                    # ends it and deletes the copy
```

`start` copies the install's registry, database, installed apps and key folder, and starts this checkout's
orchestrator and shell on `127.0.0.2` (same ports), where the browser treats it as another site. The copy
has no paired device (the first browser to open it pairs itself) and no credentials for the cloud file
store; background jobs, container services and notifications to devices are off (`PAI_NO_JOBS`,
`PAI_NO_SERVICES`). What it does not isolate: requests to models and to the image model are real and cost
money, and an app holding credentials for an outside service reaches the real one. What is made there stays
there, except pictures, which `keep` copies back. `tests/staging-test.mjs` runs all of this on a stand-in
install.

Tests that need Rust: `make check`, and in the local set those that compile an app or use the compiled test
host (`host-test/target/release/host-test`), such as `caged-build-test` and `heal-test`.

Not run by any of these:

- `agent-test`, `e2e-turn-test`, `service-e2e-test`, everything in `orchestrator/evals/` and
  `tools/playthrough/playthrough.mjs` call a real model and cost money. Nobody expects you to run them; say
  in the pull request that you did not.
- `orchestrator/experiments/` and the `*-verify.mjs` scripts in `orchestrator/` are not tests. They act on
  real folders. Do not run them.

Passing tests are not proof that an app works. For a change to what apps can do, say what you ran for real
(a build, a playthrough) and what you did not.

## Rules a change must follow

These are the rules of [`AGENTS.md`](AGENTS.md), restated. Where the two differ, that file is right.

**Commits and pull requests**

- One problem per commit and per pull request. The message says what changed and why, in plain words. No
  attribution trailers.
- A bug fix or a security fix comes with a test that fails without it. When you add a check, show that it
  fails on a bad input: twice here a check passed everything because it was not really running.
- A change to what the project can claim updates `docs/security-claims.md` in the same commit.
- A pull request links the issue it resolves; a typo, a doc fix or a change of a few lines needs no issue.
  Fill in the three sections of the template: what and why, which checks you ran and did not run, how AI
  was used.

**Code**

- The orchestrator is TypeScript that Node runs without a build step, so nothing Node cannot strip: no
  enums, no namespaces. The shell (`host-web/`) is plain JavaScript with JSDoc types. Arrow functions and
  ES modules in both.
- Format only with `npm run format`, from `orchestrator/`. A Prettier run with your own glob reformats files
  that are excluded on purpose. `format-test`, in the local set, fails on unformatted code.
- Every string a user reads goes through the i18n tables, in every language the OS speaks:
  [`docs/i18n.md`](docs/i18n.md). `node tools/i18n-lint.mjs` must report 0; `i18n-test` in the fast set runs
  the same scan.
- Prompts sent to models are in English.
- Paths to state come from `orchestrator/config/paths.ts` and settings from `orchestrator/config/settings.ts`.
  Do not build a path by hand or read `process.env.PAI_*` directly.
- An interface an app can call exists in three places that must agree: `contracts/`, the browser SDK
  (`host-web/js/sdk.js`) and the server-side runtime (`orchestrator/runtime/app-imports.mjs`). Tests compare
  them; add to all three.
- Everything an app sends to the host is untrusted: bound its size, validate it on the host side, answer an
  error instead of crashing.
- The first import of every test file is `./test-env.mjs`. Tests never open the data of a real install.
- Never pass `--no-sandbox` to a browser. Never commit secrets, logs, databases, or anything from
  `orchestrator/registry`, `workspace`, `trash`, `backups` or `host-web/apps`.

**Files to update with a change**

- A shell file changed: bump `SHELL_VERSION` in `host-web/sw.js`, so that browsers fill a new cache. A file
  added under `host-web/js/` or `host-web/css/` also goes in that file's `PRECACHE` list.
- A route changed: `node tools/routes-doc.mjs` rewrites `docs/routes.md`. `routes-doc-test` fails when the
  page has drifted.
- A setting or a state path changed: `node tools/config-doc.mjs` rewrites `docs/configuration.md`.
  `config-settings-test` fails when it has drifted.
- A prompt changed on purpose: `node orchestrator/tests/prompt-snapshot-test.mjs --update` rewrites the
  snapshots in `orchestrator/prompt-snapshots/`. Commit them with the change; their diff is the review of
  the wording.

## Using an AI coding agent

Allowed, and expected: it is how most of this was written. Point the agent at [`AGENTS.md`](AGENTS.md);
`CLAUDE.md` already does.

Two conditions. Say so in the pull request: the tool, the extent, and what you checked yourself. And
understand what you send: a change its author cannot explain is not reviewed. An agent's "verified" or
"tests pass" is checked like anyone else's claim, and you are the one who answers for having run the tests.

## Licence

Shedware is under Apache 2.0 ([`LICENSE`](LICENSE)). A contribution is accepted under the same licence, as
section 5 of the licence already says. There is no contributor agreement to sign.
