# Shedware

Shedware is a self-hosted runtime for apps written by an AI agent. The agent runs caged on a server you own
and compiles each app to a WebAssembly component, or, for a game or a moving scene in 2D or 3D, writes it
against three.js; a thin PWA client runs it in a sandbox under a capability manifest, and nothing is installed
until a paired device signs the approval.

![The home screen with three widgets and the chat along the bottom](docs/img/home.png)

I wanted to use things an AI built for me without installing them from a store, without maintaining them,
and without trusting the AI that built them. Three decisions follow from that:

- **Production and consumption are separate machines.** The server holds the model calls, the coding agent,
  the toolchains and the data. The client holds a signing key and a cache, and can be thrown away.
- **The agent is treated as an attacker.** It can be wrong, and it can be steered by text it reads. Its
  limits are mechanical, not a matter of prompting.
- **The owner is the only authority.** No store, no third party. Anything new needs a signature from a
  device the owner paired.

One person's project, early, built with Claude Code. Read [Status](#status) before running it.

## Architecture

```
 server (VM / home box)                                    client (any browser)
┌──────────────────────────────────────────────┐          ┌──────────────────────────────────┐
│ orchestrator :8790                           │          │ shell (PWA, served from :8787)   │
│   master      one model call → a plan        │  HTTPS   │   chat, home board, windows      │
│   dispatcher  validates + executes the plan  │◄────────►│   device key (Ed25519, IndexedDB,│
│   build       agent in bwrap → gates → sign  │   SSE    │     non-extractable)             │
│   store       SQLite, entities, op log       │          │   verifies bundle signatures     │
│   vault       secrets, agent + owner keys    │          │   per app: sandboxed iframe      │
│   scheduler   background runs, backups       │          │     └ WASM component + SDK       │
└──────────────────────────────────────────────┘          └──────────────────────────────────┘
```

- **The master has no tools.** A chat message is one model call that returns a plan: a reply plus actions
  from a fixed set (`create_app`, `modify_app`, `add_widget`, …). Invalid actions are dropped; the rest run
  through the same code paths as the API. `orchestrator/master/`
- **The coding agent runs under bubblewrap.** It sees the toolchains and one writable work directory, not
  the owner's files, the database or the vault. No `bwrap`, no build. `orchestrator/build/sandbox.mjs`
- **A build is gated, not trusted.** Diff scope, data contracts, compile, imports ⊆ declared capabilities,
  fuzz, and for a new app a rendered design review. After install the app is driven in headless Chrome with
  every write faked. Failures go back to the agent for a bounded number of rounds.
  `orchestrator/build/pipeline.mjs`
- **Installs are signed.** The agent key signs the bundle. A new app, or a capability that is new or wider,
  also needs the device's Ed25519 signature over the bundle hash before it is published.
  `orchestrator/approvals/`
- **Apps get capabilities, not ambient access.** An opaque-origin iframe with `connect-src 'none'`, a
  component that imports only the interfaces its manifest grants (`contracts/wit/world.wit`), and no DOM:
  a view is a tree the SDK builds from an allowlist. `net` and `ai` are requests the orchestrator checks
  and makes on the app's behalf. `host-web/js/sandbox.js`
- **Games and scenes, 2D and 3D, draw with three.js.** A graphics app is a JavaScript module, not a
  component: it runs in a worker inside the same sandboxed frame and draws on an `OffscreenCanvas`, with
  three.js and its post-processing add-ons, and the Rapier physics engine for whatever touches, falls or is
  grabbed. A 2D game is drawn under a camera with no perspective. Because only the browser's sandbox stands
  around that code, such an app is given its own storage and nothing else: no data, files, network or model.
  Every build is run once in headless Chrome, on the GPU when there is one, and must draw a frame. Pictures
  (characters, tiles, buildings) are made for it by an image model after the build. `host-web/js/graphics/`,
  [`docs/graphics-apps.md`](docs/graphics-apps.md)

![The approval card of a new app](docs/img/approval.png)

## Status

- **Early.** I run it daily. As far as I know nobody else has.
- **Built with Claude Code.** I made the design decisions and argued with the output, but it wrote most of
  the code and I have not reviewed every line the way a second engineer would. There are tests; that is
  evidence, not review.
- **Known holes.** [`docs/security-claims.md`](docs/security-claims.md) has one row per claim, with the
  enforcing code or "not enforced". The largest:
  - the master can be steered by what it reads into any action that needs no signature
  - the build agent has the network and a copy of the model sign-in
  - a scheduled run of an app has the orchestrator's process privileges
  - a regenerated shell look is as trusted as the shell
  - until the first device is paired, the API is open to whoever reaches the port
- **Gates catch crashes, not awkwardness.** Expect to iterate on what it builds.
- **Not built:** the dedicated device from the first design. The client is a browser. A graphics app (a 2D
  or 3D game or scene) holds only its own storage: it cannot read the owner's data, call a model or use the
  network.

## Running it

Needs a machine that stays on (tested on 4 vCPU / 8 GB) and a model backend: a Claude subscription token,
or an Anthropic or OpenAI-compatible key with opencode as the build agent ([docs/models.md](docs/models.md)). Builds cost model usage: at API
prices a small app has cost me 1–3 USD with the largest Claude model.

```bash
git clone https://github.com/kle-08/shedware.git && cd shedware
cp .env.example .env      # set ONE model backend
docker compose up
```

Open <http://127.0.0.1:8787> before exposing the port: the first browser to load the shell becomes the
owner's device. [`docker/README.md`](docker/README.md) covers backends and reaching it from a phone;
[`docs/install-ubuntu.md`](docs/install-ubuntu.md) is the path from source.

Settings are still named `PAI_*` and the interface namespace is still `pai:os`, from the project's earlier
name, so that existing installs keep working.

## Screenshots

Taken before the project was renamed, so the top bar still says PAI-OS. Open one for the full size.

| | |
|---|---|
| ![A game with OS-made hero portraits, next to Flappy Bird](docs/img/game-and-flappy-bird.png) | ![Asking for a calendar, from the question back to the ready card](docs/img/calendar-built.png) |
| Two games side by side. The hero portraits were made by the OS's picture step; the OS speaks Vietnamese here. | Asking for a calendar: a question back, the build, the approval, the app on the home screen. |
| ![A slides app with themes and an AI edit box](docs/img/slides-editor.png) | ![A slide being presented: a system diagram](docs/img/slides-present.png) |
| A slides app the assistant built, with its own themes and a box to ask for a change to one slide. | The same app presenting. |
| ![The home screen under another regenerated look](docs/img/home-other-look.png) | ![A regex tester, built on request](docs/img/dev-toolbox.png) |
| The shell under another look than the one at the top of this page. | A small developer toolbox, built on request. |

## Documentation

[`docs/README.md`](docs/README.md) indexes the rest and says, page by page, which pages match the code.

## Licence

Apache 2.0. See [`LICENSE`](LICENSE), [`NOTICE`](NOTICE) and
[`THIRD-PARTY-NOTICES.md`](THIRD-PARTY-NOTICES.md).
