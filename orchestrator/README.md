# orchestrator

The service behind the shell. It takes what the owner says, lets a model plan it, builds apps with a caged
agent, verifies and signs them, serves the apps' capabilities (data, network, files, AI) and runs what was
scheduled. One process, Node 22, no build step: `.ts` files use only syntax Node can strip.

```
node run.mjs              # mock builder, http://127.0.0.1:8790
AGENT=1 node run.mjs      # real build agent (uses the local `claude` login, always inside bubblewrap)
```

Settings and locations: [`docs/configuration.md`](../docs/configuration.md). Routes and what each checks:
[`docs/routes.md`](../docs/routes.md). What is and is not enforced: [`docs/security-claims.md`](../docs/security-claims.md).

## Where things are

`server.mjs` only assembles the parts: it opens the database, creates each part from its module in dependency
order, registers the nightly jobs and returns the HTTP server. Every part is a factory that receives what it
needs.

| Folder | What lives there |
|---|---|
| `http/` | The HTTP server and every route (`routes.ts`). A route unpacks the request and calls a handler |
| `master/` | One chat turn (`turn.ts`), the plan from the model (`master.mjs`), carrying out each action (`dispatch.ts`), the tool list (`tools/`), recurring tasks, web research, memory distillation |
| `prompts/` | Prompt text: `master/` (sections, static part first), `build/` (the build agent), `design/` |
| `build/` | The build pipeline: spec, worktree, toolchain, bundle, publish, probes and repair instructions, the gate loop (`pipeline.mjs`), the agent runner and its jail (`agent-runner.ts`, `sandbox.mjs`), the flow around a build (`flow.ts`) |
| `apps/` | An installed app's life: rename, delete, restore, revert; the owner-signed delete and reset |
| `runtime/` | Running apps on the server: scheduled runs in a worker, capability handlers (ai / net / file), rate limits, the scheduler, services (containers) |
| `data/`, `storage/` | Entities and what apps may read and write; the database, blob storage, file edits, import, export, backup |
| `files/` | Uploads, an app's media, the master's operations on a stored file |
| `shell/`, `skins/`, `design/` | The shell's layout as entities; skins; design drafts |
| `integrations/` | Mediated access to the outside: network, the owner's buckets, connectors (HTTP and MCP) |
| `services/` | The service tier and the three mediation sockets a container gets |
| `notify/`, `activity/` | Notifications, quiet hours, the inbox, web push; the activity feed |
| `approvals/`, `security/` | Device-signed approvals; signing keys and the vault |
| `llm/` | The model transports: completion, the tool-limited jailed call, file reading |
| `config/`, `lib/`, `i18n/` | Locations and settings; small shared helpers; user-facing strings in two languages |
| `tests/`, `evals/` | Tests (see below); the master's eval cases, which call the real model |
| `scripts/` | Command-line helpers (connecting a Gmail account) |
| `experiments/` | Old one-off scripts. They start real builds against the real folders; do not run them casually |

## A request, end to end

owner's message → `master/turn.ts` gathers the OS state → the model returns a plan (`master/master.mjs`,
validated against `master/tools/`) → `master/dispatch.ts` runs each action → for a build: `build/flow.ts` →
`build/pipeline.mjs`: worktree from a template or the app's source → the agent writes code in the jail →
compile to a component → **gates** (imports ⊆ granted capabilities, fuzz, playtest; on a modify, a check that
the change stayed within what was asked) → sign
(a new app or a new sensitive capability needs the owner's device signature) → publish and install → probes
run the app headless and feed problems back for a bounded number of repairs → the outcome is said in chat.

## Tests

```
npm test               # fast set: pure tests, temp folders only (a few seconds)
npm run test:local     # + tests that need cargo, bubblewrap, a browser or an in-process orchestrator,
                       #   the type check, the unresolved-name check and the route smoke snapshot
npm run typecheck
node test-all.mjs --list
```

Every test runs on its own temp data folder (`PAI_DATA_DIR`, `PAI_KEY_DIR`, `PAI_WEB_APPS_DIR`); none touches
the owner's data. `tests/agent-test.mjs` and `tests/e2e-turn-test.mjs` call the real model and cost money;
`tests/service-tier-test.mjs` needs podman. Those three are run by hand.

## Keys

`security/keys.mjs` loads the `owner` and `agent` ed25519 keys from the key folder (default
`~/.config/pai-os`, outside the repository). The orchestrator process — never the build agent, whose jail
cannot read that folder — holds them and signs. The device holds its own key (WebCrypto) and signs approvals;
the orchestrator verifies that signature before it owner-signs.
