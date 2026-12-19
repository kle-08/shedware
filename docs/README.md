# Documentation

Every page here was checked against the code on 2026-12-19 by five reviewers. The result is uneven, and this
index says so page by page instead of hiding it:

- **current**: describes what the code does. Rely on it.
- **being revised**: worth reading, but known to be partly out of date; what is wrong is listed in the row.
- **generated**: written by a tool from the code; a test fails when it drifts.

The source of truth is the code. Where a page and the code differ, the code is right, and the page is a bug.

About half of the "being revised" pages are in Vietnamese; they are marked (vi). Design notes written before
a thing was built, and the project's early history, are in [`design/`](design/README.md): they are not
reference.

## Start here

| Page | | What it is |
|---|---|---|
| [install-ubuntu.md](install-ubuntu.md) | current | Install from source on Ubuntu 24.04, start it, reach it from a phone |
| [keep-running.md](keep-running.md) | current | Keep it running under systemd: start with the machine, restart what dies or stops answering |
| [`../docker/README.md`](../docker/README.md) | current | The Docker path, and what does not work in the image |
| [security-claims.md](security-claims.md) | current | Every security claim against the code that enforces it, or "not enforced"; who the project protects against |
| [configuration.md](configuration.md) | generated | Every setting and where things are kept. Omits the model-backend variables (see `.env.example`) |
| [routes.md](routes.md) | generated | Every HTTP route and the check it passes |

## What happens when the owner types a message

| Page | | What it is |
|---|---|---|
| [master-ai.md](master-ai.md) | being revised (vi) | The master: one model call per turn, no tools, returns a plan. Its tool table lists 7 of 55 tools; the turn itself is in `orchestrator/master/turn.ts` |
| [distill-memory.md](distill-memory.md) | being revised (vi) | What the master remembers between turns. Model, caps and the memory screen are described as they were planned |
| [tasks.md](tasks.md) | current | Recurring tasks the master runs on a schedule |
| [push.md](push.md) | current | How a notification reaches the owner's devices |

## Building an app

| Page | | What it is |
|---|---|---|
| [playtest.md](playtest.md) | being revised | How a built app is run and judged, during and after a build. Its first half is the plan; file names moved |
| [self-check.md](self-check.md) | being revised | Running and judging a change to an app that uses the network. Superseded in part by playtest.md |
| [build-control.md](build-control.md) | current | The build ledger; cancelling, amending and resuming a build |
| [import-app.md](import-app.md) | current | Installing an app from a folder, through the same checks |
| [graphics.md](graphics.md) | current | Pictures an image model makes for an app: how it works, and a log of the first builds |
| [sandbox.md](sandbox.md) | being revised (vi) | The cage build agents and scripts run in. Describes the cage before 2026-12-13: nearly every detail is out of date. Read `security-claims.md` §2 and the header of `orchestrator/build/sandbox.mjs` instead |

No page describes the build from start to finish yet. It is `process_` and `buildVerify` in
`orchestrator/build/pipeline.mjs`.

## What an app is and can do

| Page | | What it is |
|---|---|---|
| [view-layer.md](view-layer.md) | being revised | The view document an app draws with. Says "not built" and "no app JavaScript"; both are false (JavaScript is the default app language). Node shape and limits are right, except the image limit |
| [data-contracts.md](data-contracts.md) | being revised | The shapes of the data an app stores, and who owns a type. Built; still written as a proposal |
| [net-capability.md](net-capability.md) | being revised (mixed) | Reaching the network through the OS. Omits `open`, `images`, `background_write`, the address guard |
| [net-post.md](net-post.md) | being revised (vi) | Writes over the network. To be folded into net-capability.md |
| [files-capability.md](files-capability.md) | being revised | An app's own files. Omits uploads, photos and media by key |
| [file-upload.md](file-upload.md) | being revised (vi) | The owner picking a file for an app. Omits chunked upload |
| [connector.md](connector.md) | being revised | External services through a connector. Only its last section ("MCP backend: current state") is current |
| [device.md](device.md) | current | Copy, location and the camera |
| [share.md](share.md) | current | Dragging from one app to another, or onto the chat |
| [schedule.md](schedule.md) | being revised (vi) | An app woken on the server on a schedule. Says a background notification is only logged, and that storage is separate: both changed |

The list of capabilities and the manifest syntax are in `orchestrator/runtime/capabilities.mjs`; the
signatures, limits and event shapes in `contracts/wit/world.wit`, whose comments are current. Storage, notify,
canvas, scratch and context have no page.

## The shell

| Page | | What it is |
|---|---|---|
| [widget-system.md](widget-system.md) | being revised (vi) | Home tiles, their sizes, the board, workspaces. Behaviour is right; most file names moved when `app.js` was split |
| [skin-runtime.md](skin-runtime.md) | being revised (vi) | How a skin is loaded, cached and reverted |
| [phone-mode.md](phone-mode.md) | being revised | The narrow-screen layout. Ends "deferred"; full-screen apps and the chat overlay are built, the drawer and the app switcher are not |
| [i18n.md](i18n.md) | current (vi) | The rules for text a user reads |

## The owner's files, background work, services

| Page | | What it is |
|---|---|---|
| [file-ingest.md](file-ingest.md) | being revised (vi) | The owner's uploads: indexed, viewed, used by the master |
| [scheduler-backup.md](scheduler-backup.md) | being revised (vi) | The job scheduler and the nightly backup. Lists two of six jobs; a backup does not include apps' own storage |
| [service-security.md](service-security.md) | being revised (vi) | Services (containers an app talks to): the envelope the owner signs and how it is enforced. See `security-claims.md` §9 for what holds |
| [security-model.md](security-model.md) | being revised (vi) | The mechanisms in outline: capabilities, keys, who signs what. Where it differs from security-claims.md, that page is right |

## Not written yet

The build from start to finish; one page for everything an app can be granted; the JavaScript app runtime;
the shell as it is; the message protocol between an app's frame and the shell; one page each for files,
services and background jobs to replace the several above.
