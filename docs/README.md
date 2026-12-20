# Documentation

Every page here was checked against the code on 2026-12-19. The result is uneven, and this index says so page
by page instead of hiding it:

- **current**: describes what the code does. Rely on it.
- **being revised**: worth reading, but known to be partly out of date; what is wrong is listed in the row.
- **generated**: written by a tool from the code; a test fails when it drifts.

The source of truth is the code. Where a page and the code differ, the code is right, and the page is a bug.

The project is called **Shedware**. Until 2026-12-19 it was called PAI-OS, and the names a running install
depends on still say so: the `PAI_*` settings, the `pai:os` interface namespace that apps are compiled
against, the `pai-os` service units and the `~/.config/pai-os` folder. They are identifiers, not the name.

Several "being revised" pages are in Vietnamese; they are marked (vi). Design notes written before a thing was
built, pages that a newer one replaced, and the project's early history are in
[`design/`](design/README.md): they are not reference.

## Start here

| Page | | What it is |
|---|---|---|
| [install-ubuntu.md](install-ubuntu.md) | current | Install from source on Ubuntu 24.04, start it, reach it from a phone |
| [keep-running.md](keep-running.md) | current | Keep it running under systemd: start with the machine, restart what dies or stops answering |
| [`../docker/README.md`](../docker/README.md) | current | The Docker path, and what does not work in the image |
| [security-claims.md](security-claims.md) | current | Every security claim against the code that enforces it, or "not enforced"; who the project protects against |
| [configuration.md](configuration.md) | generated | Every setting and where things are kept. Omits the model-backend variables (see `.env.example`) |
| [routes.md](routes.md) | generated | Every HTTP route and the check it passes |

## How it works

Read in this order.

| Page | | What it is |
|---|---|---|
| [build.md](build.md) | current | How an app is built: from a request to the checks after install, stage by stage, with what stops a build and what sends the agent back |
| [app-runtime.md](app-runtime.md) | current | How an app runs: what it is on disk, the JavaScript engine and the Rust path, the three places it runs, and every message between an app's frame and the shell |
| [capabilities.md](capabilities.md) | current | What an app can be granted: every capability with its manifest syntax, calls, limits, what needs the owner's signature and what counts as wider |
| [shell.md](shell.md) | current | The shell: how it reaches the server, its three layers, a map of its files, the screen, the phone layout, the service worker |

## What happens when the owner types a message

| Page | | What it is |
|---|---|---|
| [master-ai.md](master-ai.md) | being revised (vi) | The master: one model call per turn, no tools, returns a plan. Its tool table lists 7 of 56 tools; the turn itself is in `orchestrator/master/turn.ts` |
| [distill-memory.md](distill-memory.md) | being revised (vi) | What the master remembers between turns. Model, caps and the memory screen are described as they were planned |
| [tasks.md](tasks.md) | current | Recurring tasks the master runs on a schedule |
| [push.md](push.md) | current | How a notification reaches the owner's devices |

## More on building and running an app

| Page | | What it is |
|---|---|---|
| [build-control.md](build-control.md) | current | The build ledger; cancelling, amending and resuming a build |
| [import-app.md](import-app.md) | current | Installing an app from a folder, through the same checks |
| [graphics.md](graphics.md) | current | Pictures an image model makes for an app: how it works, and a log of the first builds |
| [device.md](device.md) | current | Copy, location and the camera |
| [share.md](share.md) | current | Dragging from one app to another, or onto the chat |
| [i18n.md](i18n.md) | current (vi) | The rules for text a user reads |
| [playtest.md](playtest.md) | being revised | The headless playtest harness and the probes. Its first half is the plan it was built from; file names moved. [build.md](build.md) says where each check sits |
| [view-layer.md](view-layer.md) | being revised | The view document an app draws with: the node shape and the allowlists. Says "not built" and "no app JavaScript"; both are false. [app-runtime.md](app-runtime.md) has the limits and how a document becomes a page |
| [data-contracts.md](data-contracts.md) | being revised | The shapes of the data an app stores, and who owns a type. Built; still written as a proposal |
| [schedule.md](schedule.md) | being revised (vi) | An app woken on the server on a schedule. Says a background notification is only logged, and that storage is separate: both changed. [capabilities.md](capabilities.md) says what a run may do |
| [sandbox.md](sandbox.md) | being revised (vi) | The cage build agents and scripts run in. Describes the cage before 2026-12-13: nearly every detail is out of date. Read `security-claims.md` §2 and the header of `orchestrator/build/sandbox.mjs` instead |

## The owner's files, background work, services

| Page | | What it is |
|---|---|---|
| [file-ingest.md](file-ingest.md) | being revised (vi) | The owner's uploads: indexed, viewed, used by the master |
| [scheduler-backup.md](scheduler-backup.md) | being revised (vi) | The job scheduler and the nightly backup. Lists two of six jobs; a backup does not include apps' own storage |
| [service-security.md](service-security.md) | being revised (vi) | Services (containers an app talks to): the envelope the owner signs and how it is enforced. See `security-claims.md` §9 for what holds |
| [security-model.md](security-model.md) | being revised (vi) | The mechanisms in outline: capabilities, keys, who signs what. Where it differs from security-claims.md, that page is right |

## Not written yet

One page each for the owner's files, for services and for background jobs, to replace the several above; a
page for one chat turn (the master). `SECURITY.md` (how to report a vulnerability) and `CONTRIBUTING.md`.
