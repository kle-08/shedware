# Documentation

Every page here was checked against the code on 2026-12-19 or 2026-12-20. Each is marked:

- **current**: describes what the code does. Rely on it.
- **being revised**: worth reading, but known to be partly out of date; what is wrong is listed in the row.
  (None today.)
- **generated**: written by a tool from the code; a test fails when it drifts.

The source of truth is the code. Where a page and the code differ, the code is right, and the page is a bug.

The project is called **Shedware**. Until 2026-12-19 it was called PAI-OS, and the names a running install
depends on still say so: the `PAI_*` settings, the `pai:os` interface namespace that apps are compiled
against, the `pai-os` service units and the `~/.config/pai-os` folder. They are identifiers, not the name.

A page in Vietnamese is marked (vi). Design notes written before a thing was built, pages that a newer one replaced, and the project's early history are in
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
| [error-codes.md](error-codes.md) | current | The `code` an error carries for code to decide on, who gives it and who reads it |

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
| [chat-turn.md](chat-turn.md) | current | One message from start to end: what the master is shown, the plan it returns, the 56 tools and how each is checked and carried out, second passes, what is remembered between turns |
| [models.md](models.md) | current | Which provider and model does each kind of work, where that is decided, and what does not follow the choice yet |
| [tasks.md](tasks.md) | current | Recurring tasks the master runs on a schedule, and reminders |
| [push.md](push.md) | current | How a notification reaches the owner's devices |

## More on building and running an app

| Page | | What it is |
|---|---|---|
| [build-control.md](build-control.md) | current | The build ledger; cancelling, amending and resuming a build |
| [import-app.md](import-app.md) | current | Installing an app from a folder, through the same checks |
| [starter-apps.md](starter-apps.md) | current | The six apps a new install has from its first start: where they are, why they need no approval, and that it happens once |
| [graphics.md](graphics.md) | current | Pictures an image model makes for an app: how it works, and a log of the first builds |
| [graphics-apps.md](graphics-apps.md) | current | Apps that draw with three.js in a worker: what the tier is, what was measured, what is not built |
| [device.md](device.md) | current | Copy, location and the camera |
| [browser.md](browser.md) | current | The built-in browser window: a browser on the server, streamed to the shell |
| [share.md](share.md) | current | Dragging from one app to another, or onto the chat |
| [i18n.md](i18n.md) | current (vi) | The rules for text a user reads |
| [playtest.md](playtest.md) | current | How a built app is run before and after install: the headless playtest, the agent's own tries, the browser probes and their write guard, recorded flows, how a run is judged, what the runners cannot see |
| [view-layer.md](view-layer.md) | current | How an app draws: the view document, the tag, attribute and CSS rules the frame applies, events back to the app, media, the design system, tile sizes, canvas apps |
| [data-contracts.md](data-contracts.md) | current | The data an app keeps: the entity store and its operation log, the `data` capability, declared types and the build gate on them, the owner's data browser, app key-value storage |

## The owner's files, background work, services

| Page | | What it is |
|---|---|---|
| [files.md](files.md) | current | The owner's files: how one gets in, where the bytes are kept, what the master can do with it, how an app reaches it, limits |
| [background-jobs.md](background-jobs.md) | current | What runs with nobody looking: the scheduler and its jobs, what the backup holds and does not, scheduled runs of apps, the nightly pass, start-up clean-ups |
| [services.md](services.md) | current | Services (containers an app talks to): how one is built, the envelope the owner signs, how a running one is confined, its three sockets, secrets |
