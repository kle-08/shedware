# template

What a build starts from, and what a build agent is told.

| Path | What |
|---|---|
| `CLAUDE.md` | the rules for the agent that builds an app (not for people working on the platform: see `AGENTS.md` at the root) |
| `view-template/` | the start of a Rust app that draws its own interface (the `view` tier) |
| `js-template/` | the same in JavaScript |
| `canvas-template/` | the start of a canvas app (games) |
| `app-template/` | the start of a cards-tier app |
| `service-template/` | the start of a backend service (a container) |
| `pai-sdk/` | the Rust helper crate the Rust templates use |
| `empty-app/` | the smallest component that implements the app world; `make check` builds it to prove the contract compiles |
| `ai-ask/`, `entity-shopping/`, `flappy/`, `ghi-chu-note/`, `view-nhip/` | older sample apps; several are in Vietnamese and none is used by a build |
| `audio-library/` | a sample client of the `bucket` and `player` capabilities; a test builds it to prove those two are really exercised |

Which template a build copies is decided in `orchestrator/build/spec.ts`. The interfaces an app may import are
defined in `contracts/wit/world.wit`.
