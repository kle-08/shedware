# The shell

The shell is the page the owner opens in a browser. It draws the screen (workspaces, tiles, app windows, the
chat panel, Settings), runs each app in a sandboxed frame, and talks to the orchestrator, the server that holds
the data and runs the model. It is JavaScript modules with JSDoc types and no build step: `host-web/index.html`
loads `host-web/js/boot.js`, and the browser loads the rest by `import`. This page describes the code as it is.

## 1. Where it is served from, and how it reaches the orchestrator

### The web server: `host-web/serve.mjs`

`node host-web/serve.mjs [port]` serves the shell on port 8787 by default, on `127.0.0.1` unless `HOST` says
otherwise. `isServed` decides what is served; everything else is answered 404:

- top-level files: `index.html`, `favicon.ico`, `manifest.webmanifest`, `sw.js`, `sandbox-probe.html`,
  `sandbox-probe-worker.html`;
- folders: `apps`, `css`, `js`, `icons`, `keys`, `system`; under `keys` only a file directly inside it whose
  name ends in `.pub`. A path with a part that starts with a dot or contains a backslash is refused.

Tests, tools and notes in `host-web/` are not in the list, so they are not served. `apps`, `keys` and `system`
are written by the orchestrator; when `PAI_WEB_DIR` is set they are read from that folder, so a test server
shows its own apps and keys.

HTML answers carry a Content-Security-Policy built by `cspFor` from the request's `Host` header (`hostOf`
accepts only a plain host name or address; anything else gets a `'self'`-only policy). `connect-src` and
`script-src` allow the page's origin and the same host on any port: the orchestrator is on the same host, so
it is reachable; another host is not. `script-src` allows one inline script, by its SHA-256 hash: the frame
bootstrap `FRAME_BOOT` from `js/frame-boot.js`. `img-src` allows `data:`, `blob:`, the same host and any
`https:` address. An app frame is a `srcdoc` frame and inherits this policy; `frameDoc` in `js/sandbox.js`
writes its own stricter one.

The hash is computed once, when the server starts. If `js/frame-boot.js` or `serve.mjs` changes after that
(`staleSince`), a request for `index.html` gets a 503 page titled "Restart the web server" instead of the
shell. Without it the browser would block the bootstrap of every app frame with no visible error.

### The orchestrator's address and the session: `js/device.js`, `js/session.js`

The address is `localStorage.orchUrl` if set, otherwise the page's protocol and host name with port 8790. The
same expression is written in `js/kernel.js` (`ORCH_URL`), `js/api.js`, `js/session.js` and `js/safe-url.js`.
`OS.api(path, body)` in `kernel.js` is the call helper: a GET, or a JSON POST when a body is given, that gives
up after 180 seconds.

There is no password. Each browser holds a device key: an Ed25519 key pair in IndexedDB (database
`pai-os-device`) whose private key cannot be exported. `deviceSign(message)` signs `"<message>\n<time>"` and
returns `"<time in ms>.<base64 signature>"`.

`session.js` replaces `window.fetch` for requests to the orchestrator. To open a session it posts to
`/session/challenge`, signs `session:<nonce>`, and posts the signature to `/session/open`. The answer holds a
token, sent from then on as `authorization: Bearer <token>`. Opening a session also sets the `pai_session`
cookie, which carries what cannot set a header: images, the event stream and beacons. A 401 answer opens a
session again and repeats the request once.

Before the screen is drawn, `sessionGate` reads `/health` and returns `ok` (signed in), `open` (nothing is
paired yet, or the orchestrator reports `auth: false`), `offline` (no answer) or `locked` (a session is needed
and this device is not paired). Only `locked` stops the shell: the pairing screen is shown instead.

### Pairing a device

Pairing registers a device's public key with the orchestrator (`pairDevice` posts it to `/pair`). The first
device is accepted as it is. A later device needs a one-time code.

- On the new device, `lockedScreen` in `kernel.js` shows "This device is not paired" and opens the code
  dialog (`askPairingCode`), with up to three tries.
- On a paired device, a `pair-request` event arrives. The owner confirms (`revealPairingCode` in
  `js/devices-ui.js` signs `pair-code` in the kernel's confirm dialog and posts the signature to
  `/devices/code`), and the code is shown (`OS.showPairingCode`).
- Settings → Devices (`renderDevices`) reveals the code the same way, lists the paired devices, and removes
  one. Removal is signed (`device-remove:<id>`) and is disabled while only one device is paired.

### The event stream: `/events`

`OS.subscribe` opens an `EventSource` on `<orchestrator>/events`. The stream has no replay: an event sent
while the page was disconnected is lost. The kernel reopens the stream when nothing, not even the
orchestrator's ping, has arrived for 50 seconds, and after a refused stream it opens a session first. On every
open it hands the core an `sse-open` event. On any open after the first, `subscribe` in `js/app.js` reloads
the activity list, pending approvals, notifications, the build card and design cards, redraws the stage, and
reloads open app windows whose installed version changed. The events the core handles: `reply`, `progress`,
`shell-change`, `data-change`, `design-update`, `design-ready`, `activity`, `file-answer`, `file-changed`,
`notification`, `notifications`, `pair-request`, `devices`, `tasks`, `job-result`, `version`, `escalated`,
`skin`, `skin-applied`, `skin-deleted`.

## 2. The three layers

### The kernel: `js/boot.js`, `js/kernel.js`

`boot.js` only calls `OS.boot()`. `kernel.js` exports one object, `OS`. Besides the API helper, the event
stream and the pairing screens, the kernel owns:

- **The command bar.** `OS.mountCommandBar(container, { onSubmit })` creates the message box (a `textarea`
  with id `say-input`) and the send button. Enter sends, Shift+Enter adds a line. The bar has an inline
  `display: flex`, so a stylesheet cannot hide it. The core places it and receives the text.
- **Signing.** `OS.sign` is `deviceSign`. `OS.confirm(title, detail, message, danger)` draws its own dialog
  with inline styles and returns a signature of `message`, or `null` on cancel. Its confirm button ignores a
  click whose `isTrusted` is false, so `button.click()` or a dispatched event does not sign.
- **Presentation versions, recovery and safe mode.** The presentation is `js/app.js` and what it imports. The
  kernel keeps in `localStorage` a list of presentation versions (`pres.versions`), the active one
  (`pres.active`) and the last one that started well (`pres.lastGood`). The built-in version, `baseline`, is
  always in the list. `boot` loads the active version and starts a timer (10 seconds, or `pres.readyMs`).
  The presentation must call `OS.ready()` in time, and `#os`, `#stage` and the command bar must then exist
  (`anchorsPresent`). If not, `healthFail` points back to the last good version, or the baseline, and
  reloads. When the baseline itself fails, or after more than two attempts in one tab, `safeMode` replaces
  the page with the list of versions and a button to use each one marked good. `?safe` in the address goes
  there directly. `app.js` calls `OS.ready()` once the screen is drawn and its controls are wired, before
  any call that waits on the orchestrator, so a slow network is not taken for a broken presentation.

### The core: everything else in `js/`

The core is the presentation minus the skin: windows, the tile board, chat, cards, Settings, files, and the
handlers behind each call an app makes. The header comments of `kernel.js` and `app.js` state that the core
reaches signing, the sandbox and bundle verification through `OS.*`. This is a convention between modules of
one page; nothing enforces it. The core keeps some things in its own hands whatever the skin does: the
Settings and "new workspace" buttons in the rail (`observeRail` in `js/rail.js` puts them back whenever the
rail is redrawn), the dock class on `#os` (`afterDockChange` in `js/chat.js`), the wallpaper picture layer
(`applyBgImage` in `js/app.js`), the tile board's layout, written inline with `!important` (`layoutBoard` in
`js/widgets.js`), and the chat panel's position over the stage (`layoutChat` in `js/chat.js`).

### The skin: `js/skin.js` and skins a model writes

A skin decides how the chrome, the rail and the stage look. The built-in one is `js/skin.js`; the orchestrator
can produce others, written by a model. **Contract.** A skin is a function `initSkin(core)` that returns an
object with three functions. `buildSkin` in `app.js` checks this, throws "bad skin shape" otherwise, and calls
`applyChrome` once as a first test.

| Function | What it does in the built-in skin |
|---|---|
| `applyChrome()` | sets the `light` class, the dock class, the palette variables and `--wallpaper` |
| `renderRail()` | fills `#rail` with one `.wsitem` per workspace, its name in `.wname` |
| `renderStage()` | fills `#stage`: the greeting, then one `.soft-row` with one tile per panel, each carrying `data-pid` |

`core` is built by `coreServices` in `app.js`: `getShell`, `getWorkspaces`, `activeWs`, `switchWs`, `doPurge`,
`clearWidgetApps`, `mountWidgetApp`, `shellQuery`, `shellCommit`, `sysCard`, `listApps`, `openApp`,
`appIconEl`, `t`. The core depends on the names in the table: it finds workspaces in the rail by `.wsitem` and
`.wname` (`wsItemAt` in `js/windows.js`) and turns each `.soft-row` into the tile board (`adoptWidgetBoards`).

**Loading.** `loadSkin` in `app.js` runs at boot. The active skin is `localStorage` `skin.active`, this
device's copy of the applied skin (below); the known skins are in `skin.versions`. A model-written skin is fetched from `<orchestrator>/presentations/<id>/skin.js`
and run as a module script from a `blob:` address; the loader takes the init function from
`globalThis.__PAI_SKIN`. The source is kept in `localStorage` (`skin.src.<id>`), so later boots need no network.

**Preview.** `?skin=<id>` in the address loads that skin for this page only, without moving the pointer.
`previewSkin` opens the whole shell again in a frame with that parameter, under a bar with Cancel and Apply.
Apply calls `OS.confirm` with the message `apply-skin:<id>` and sends the signature to the orchestrator
(`POST /skin/apply`). Only when the orchestrator accepts it does the shell set `skin.active`, store the source
and reload. Going back to the built-in skin, from the skin list in Settings, shows no confirm: this device goes
back at once, and signs `apply-skin:baseline` for the others.

**Picking a skin.** Settings → Configuration has one row that opens the skin picker (`openSkinPicker` in
`settings.js`): a dialog of its own with a row of cards that slides sideways, four in view, each a small picture
with the skin's name (`renderSkinList` in `app.js`). The picture is taken by the skin gate when a skin is built
(`host-web/e2e/look-preview.mjs`: the home in dark mode on the gate's own box, 480 px wide), stored beside the
skin as `preview.jpg` (`build/skin-builder.mjs`) and served at `/presentations/<id>/preview.jpg`; `GET /skins`
lists the skins that have one as `previews`. A skin built before that, or by the mock builder, has an empty frame.
The built-in skin's picture is a file of the shell, `icons/look-baseline.jpg`, made the same way: run
`node host-web/e2e/skin-gate.mjs <a copy of js/skin.js with the registration line>` and copy the
`_gate_preview.jpg` it leaves beside that copy. It is not checked against the skin, so it has to be made again
when the built-in look changes. The same row of cards is shown in the chat when the assistant
asks for it (`show_skins`; `showSkinChoices` in `app.js`): the tool changes nothing, and picking one opens the review (the built-in look is applied at once, as in the dialog).

**One applied skin for every device.** The orchestrator holds the applied skin (`active-skin.json` in the skin
state folder: `{id, ts, signed: true}`), written only by `applySkin` in `skins/skins.ts` after `verifyDevice`.
`GET /skins` returns it as `applied`, and a change is sent to every open shell as the event `skin-applied`.
A shell that sees an applied skin it has not taken yet (`adoptAppliedSkin` in `app.js`) stores the source,
moves its pointer and reloads, with no question: the owner already signed. It remembers what it took in
`skin.synced` (id and time), so a device follows each change once; a skin that breaks on one device and is
reverted there is not taken again at every boot. A choice stored before this existed carries no `signed` mark
and no device follows it. A device that boots with such a skin running, while the orchestrator holds no signed
choice, signs for it with no dialog and it becomes the applied skin (the owner approved it on that device
before). In the skin list, a skin in use on this device only shows "Use on every device", which goes through
the preview and signature. A redesign builds on the applied skin (`redesignBase`), whichever
device asked for it.

**Skins that come with the code.** A few skins are files of the repository: `host-web/skins/<id>/skin.js` with
its picture `preview.jpg`, listed by hand with their names in `orchestrator/skins/bundled.ts`. They show what a
skin can change before the owner has had one built. The orchestrator treats one like a stored skin: it is in
`stored` and `previews` of `GET /skins` (and, with its names, in `bundled`), `/presentations/<id>/…` serves its
files from the repository, a redesign builds on it when it is the applied one, and applying it takes the same
signature. It has no delete button and the orchestrator refuses to delete it. The id is the hash of the source,
as for a built skin, so a file that is changed has to be listed under its new id (`tests/bundled-skins-test`).
When the owner applies one, the orchestrator copies it to the registry (`keepBundledCopy`): a later version of
the code that changes or drops it has no skin under that id, and the copy is what the applied skin is then
served from; from then on it is a stored skin like any other.
`e2e/bundled-skins-test` runs the skin gate on each one; to add one, build it, check it with the gate on an
empty install, and copy its `skin.js` and the gate's `_gate_preview.jpg` there.

**Deleting a skin.** Every redesign leaves a skin behind. In the skin list, each skin that is not in use has a
delete button: not the built-in skin, the skin this device runs, or the one the orchestrator holds as in use.
It calls `OS.confirm` with the message `delete-skin:<id>` and sends the signature to the orchestrator
(`POST /skin/delete`, `handleSkinDelete` in `skins/skins.ts`), which refuses the skin in use, deletes the
skin's folder, takes it out of the offers and sends the event `skin-deleted` to every open shell. A shell then
forgets the skin (`skinDeleted` in `app.js`): its entry in `skin.versions`, its stored source, its offer card
and an open review of it. A device that was away learns it from `GET /skins`, which returns `stored`, the
skins whose source the orchestrator still has: a shell leaves every other skin out of its list and its offers
(`skinIsGone`), except the one it runs, which boots from its own stored copy. It hides them and erases
nothing, so an orchestrator started once on an empty folder costs a device nothing. `latest` in the same answer
is the last skin built, deleted or not: only that one is offered as new at boot, so deleting the newest build
does not bring back the offer of the one before it. The delete button is not shown while the orchestrator
cannot be asked. The orchestrator keeps no copy of a deleted skin (there is no trash): it cannot be restored,
only built again. A device that was away keeps what it had stored of it, hidden.

**The chat button and its bubble, as a skin sees them.** The button is `#may-show`: class `idle` when it has
been left alone for four seconds (the core fades it), `dragging` while it is moved, `data-side` (`left` or
`right`) once the owner has placed it, and `data-voice` (`asking`, `listening`, `transcribing`, `review`)
while it hears. What it heard is in `#voice-bubble` (`data-state` with the same four values, `data-side`, and `data-grows`: `up` or `down`, away from the nearer edge), its
words in `#voice-bubble-text`, a line about files that are not sent in `#voice-bubble-note`, its buttons `#voice-bubble-send`, `#voice-bubble-edit` and
`#voice-bubble-cancel`. A skin may draw these as it likes, the bubble as a layer over the whole screen
included. The core sets the button's and the bubble's place inline (`left`, `right`, `top`, `bottom`): a skin
that puts them elsewhere needs `!important`. What a press, a drag and a hold do is the core's.

**Dictation, as a skin sees it.** While the shell listens, `#os` carries the class `voice-on` and the button
`#voice-btn` has `aria-pressed="true"`; while the browser asks for the microphone or a recording is with the speech
model, `#os` carries `voice-busy` and the button `aria-busy="true"`. Each change is sent as a `pai-voice` event on `document`
whose `detail` is `{state: "asking" | "listening" | "transcribing" | "idle", text, where}`, `text` being the
words heard and `where` saying where they go (`"box"`: the message box; `"bubble"`: the chat button's bubble). An
`idle` with `dropped: true` ends a session whose words were thrown away. A
skin can draw anything on these (a full-screen layer, the words in large type); the button's place in the
composer and what dictation does are the core's.

**Failure.** If the source cannot be fetched and is not stored, the built-in skin is shown for this boot and
the choice is kept. If the skin loads but its init function is missing, has the wrong shape or throws, the
skin is marked `failed`, the pointer goes back to `baseline`, and the page reloads (at most twice in one tab).
The next boot shows a chat card: try again, ask the orchestrator to repair it (`/skin/repair`), or dismiss.

**A skin runs in the shell's own page.** It is not sandboxed. It can import any module of the shell,
including `js/device.js`, and sign without a dialog; the `isTrusted` check in `OS.confirm` does not limit it.
Previewing a skin runs it too. See [security-claims.md](security-claims.md), section 10.

## 3. File map: `host-web/js`

| File | What it owns |
|---|---|
| **Boot and kernel** | |
| `boot.js` | Entry point: calls `OS.boot()`. |
| `kernel.js` | The `OS` object: API helper, event stream, confirm dialog, pairing screens, command bar, presentation versions, safe mode. |
| `device.js` | The device key in IndexedDB, `deviceSign`, `pairDevice`, `rePairDevice`. |
| `session.js` | Opening a session, the `fetch` wrapper that adds the token, `sessionGate`. |
| `verify.js` | Checks a bundle's `SHA256SUMS` against `SIGNATURES` with the `owner` and `agent` public keys from `keys/`. |
| `lang.js` | The current language, `setLang`, `onLang`, `browserLang`, and `makeT`, which builds a translator from a table. |
| **State and data** | |
| `app.js` | The core's boot, event handling, workspace switching, wallpaper picture, skin loading, preview and apply, chat history. |
| `state.js` | `S`, the one object of shared mutable state. |
| `api.js` | Aliases of `OS` functions for the core, and the model picker under the message box. |
| `shell-state.js` | Reading and committing the shell's settings, `themeVars`, `pushThemeToApps`. |
| `store.js` | Per-app key/value storage in IndexedDB (database `pai-os`), the local copy. |
| `reconcile.js` | Pure helpers that find design cards the stored history has and the thread lacks. |
| `data-refresh.js` | `appsForChange`: which running apps are handed fresh data after a change. |
| `region.js` | `browserRegion`: locale, time zone, country and currency from the browser's settings. |
| `dom.js` | `$`, `el`, `stateView`, `toast`, `copyText`, and the markdown renderer for chat (builds nodes, no `innerHTML`). |
| **Windows and stage** | |
| `windows.js` | The set of open windows, focus, the context chip, a window's workspace, minimise, the saved session. |
| `design-pane.js` | The design preview pane; also `setupAppWindow` (drag, resize, maximise), tile mode (`relayout`, `toggleTile`), `isPhone`. |
| `share-dnd.js` | `openApp` (creates an app window), and dragging from one app window to another or onto the chat. |
| `stage.js` | One stage element per workspace, `mountWidgetApp` (an app in a tile), expanding a tile. |
| `widgets.js` | The tile board: layout, drag, saving places; the one-second tick for tile apps and for windows that ask for it. |
| `widget-sizes.mjs` | The fixed tile sizes and the placement functions (`layoutPanels`, `isFree`, `resolveWant`). |
| `rail.js` | The Settings and "new workspace" buttons in the rail, and a workspace's right-click menu (rename, delete). |
| `icons.js` | The line icons every control draws (`lineIcon`, `IC`, `glyph`). No control uses a character or an emoji as its picture. |
| **Chat** | |
| `chat.js` | The thread, sending (`onSay`), result handling, build, ready, design and research cards, tabs, search, panel size and position. |
| `cards.js` | Cards that ask the owner for something: approval, service, connector, secrets, a file to open. |
| `tasks-ui.js` | The task, context and delete cards, the task list in Settings, `openAppById`. |
| `activity.js` | The activity list, the notification box, the tab title and icon badge, presence reports. |
| `voice.js` | Dictation into the message box, through the OS's speech model or the browser's speech recognition; the microphone button. |
| `chat-button.js` | The round button that opens the chat when it is not on screen: pressed, dragged to another place, held to speak; the bubble that shows what it heard; Ctrl+Space. |
| `keyboard.js` | A phone's on-screen keyboard: the OS is made as tall as what can be seen while it is open (`--app-h`), and a page the browser left scrolled is put back at the top. |
| `chat-place.js` | Where the chat panel is and how large: the four places, the stored sizes, the floating box, where a dropped panel docks. No DOM. |
| `edge-resize.js` | Handles on the edges and corners of a thing that can be resized (an app window, a home tile, the chat panel): thin and lit under a mouse, a held press and a resize mode for a finger. |
| **Apps and frames** | |
| `sandbox.js` | `launchApp` and `launchPreview`: the sandboxed frame, its content policy, and the message bridge. |
| `frame-boot.js` | `FRAME_BOOT`, the one inline script of an app frame. |
| `sdk.js` | Runs inside the app frame: gives the app its host calls, draws its view, applies the theme. |
| `bridge-guard.js` | `bridgeRefusal`: checks each message from a frame against the app's manifest and size limits. |
| `app-host.js` | The handlers behind an app's calls (network, AI, storage, files, media, bucket, connector, copy, location, export). |
| `renderer.js` | Draws a card tree sent by an app. |
| `canvas.js` | Draws a list of drawing operations sent by an app onto a canvas. |
| `safe-url.js` | `safeLink` and `safeMediaSrc`: which addresses from an app or a model the shell may load or link. |
| `launcher.js` | The app grid, `installedApps`, app names and icons (`appIconEl` rebuilds an SVG from an allowlist). |
| `app-sheet.js` | `findInstalled`, and the sheet of one app: versions, revert, delete. |
| **Settings** | |
| `settings.js` | The Settings dialog, its building blocks, the memory, configuration, data and keys sections; `askConfirm`, `askText`. |
| `devices-ui.js` | The devices section and `revealPairingCode`. |
| `push-ui.js` | The notifications section, and turning push on for this device. |
| **Files** | |
| `files-ui.js` | Attaching and uploading files, the files view, previews, signed delete. |
| **Look** | |
| `skin.js` | The built-in skin. |
| `motion.js` | The motion setting, `applyMotion`, `move`, `towards`, `pressed`. |
| `i18n.js` | The core's string table `I18N`, `t`, `applyI18n`. |
| `theme.js` | Loads and applies a signed `system/config.json` (tokens, presets, rules). No other module imports it. |

## 4. The screen

`index.html` holds the fixed elements. The skin fills the rail and the stage; the core fills the rest.
**Top bar** (`#topbar`): the brand and the active workspace's name, the activity chip (the latest line of what
the OS did; a click opens the list), the notification bell and its box, the chips of minimised windows, the
tile button, the apps button, the files button and a clock. **Rail** (`#rail`): the workspaces, drawn by the
skin, then "new workspace" and Settings, added by the core. A right-click on a workspace opens a menu to
rename or delete it, through the orchestrator's `/workspace` route; the `shell-change` event that follows
redraws every open device.

**Workspaces and the stage.** A workspace is a named space with its own panels (its tiles) and its own app
windows. `js/stage.js` keeps one stage element per workspace: leaving a workspace hides its element and keeps
its tile frames running; coming back shows it again (`showActiveStage`). When what a stage shows may have
changed, all kept stages are dropped and the active one is drawn again (`renderStageFresh`).

**The tile board.** Each `.soft-row` the skin draws becomes a grid of cells 80 px square, 12 px apart (`CELL`,
`GAP` in `js/widget-sizes.mjs`). A tile has one of nine fixed sizes:

| Name | Cells (columns × rows) | Pixels |
|---|---|---|
| `chip` | 2 × 1 | 172 × 80 |
| `small` | 2 × 2 | 172 × 172 |
| `strip` | 4 × 1 | 356 × 80 |
| `wide` | 4 × 2 | 356 × 172 |
| `tall` | 2 × 4 | 172 × 356 |
| `large` | 4 × 4 | 356 × 356 |
| `banner` | 6 × 2 | 540 × 172 |
| `panel` | 6 × 4 | 540 × 356 |
| `poster` | 4 × 6 | 356 × 540 |

- **Size.** The size pinned on the panel, else the app's `widgetSize` in its manifest, else `wide`. A tile
  drawn by the shell (a clock, a count, a list) defaults to `chip`. An app is told its box and fills it.
- **Place.** A panel's `at` is its cell (`{c, r}`). `layoutPanels` keeps each tile where it was put when the
  place fits and is free, and puts the others in the first free spot. A board at least four cells wide uses
  exact 80 px columns; a narrower one uses four equal columns, or two under 300 px (`boardCols`).
- **Drag.** A tile is grabbed by its grip, or anywhere on it for a shell-drawn tile or the tap layer of an
  expandable tile once the pointer has moved 6 px. While held, the board shows its cells and the tile's
  footprint, marked free or taken. A drop on a free place saves every tile's place to the workspace
  (`pinBoard`); no other tile moves. A drop on a taken place changes nothing.
- **Moves asked for in chat** arrive as `want` on a panel (`above`, `below`, `left_of`, `right_of`, `first`,
  `last`). `resolveWants` turns each into a cell on the real board and saves it.
- **Resizing a tile.** A tile has a handle on its right edge, its bottom edge and the corner between them
  (`js/edge-resize.js`). While one is dragged the board shows the footprint of the nearest fixed size that has
  room where the tile is (`nearestSize`); letting go gives the tile that size (`panel.size`). Its place does
  not change, no other tile moves, and a tile cannot grow over another. The stage is drawn again so the app
  in the tile is told its new box; the app is not built again, so one made for a small box may look sparse in
  a large one.
- **Tap to expand.** Only for an app whose manifest declares `expand` (a height). A tap turns the tile into a
  panel 340 px wide at that height; a tap outside closes it (`placeExpandedWidget` in `js/stage.js`).
- **Tick.** Every second the shell sends each tile app a `timer` `tick` event with the time (`widgetTick`).

**Resizing by an edge** (`js/edge-resize.js`), the same for a window, a tile and the chat panel. With a mouse
the handles are thin strips on the edges and squares on the corners; under the pointer a line two pixels thin
lights up on the edge itself, the cursor says which way it goes, and a press drags at once. With a finger a
press held in place on a handle for 0.35 seconds enters *resize mode*: the thing gets an outline one pixel
thin and its handles grow to 44 px to hold; the same touch then drags, and the mode ends when the finger
lifts. Nothing stays lit once a drag is over. A touch that moves before the hold is up is not a resize, so a
swipe that starts on an edge resizes nothing. A skin finds the handles as `.edge-h[data-edge]` (the line is
their `::before`, coloured by `--edge-line`), and the classes `resize-mode` and `resizing` on the thing
itself.

**App windows.** An app has one window in the whole OS. `openApp` in `js/share-dnd.js` verifies the bundle's
signature, then launches the app in a frame. A window belongs to the workspace it was opened in; windows of
other workspaces are hidden, not closed. Dropping a window's title bar on a workspace in the rail moves it.

- *Free windows*: drag by the title bar, resize by any edge or corner (`setupAppWindow`, with the handles of
  `js/edge-resize.js`): the opposite side stays where it is, the size is free, never under 300 by 220. *Tile mode* (the
  tile button): the workspace's windows fill the window area as a grid (`relayout`), with no drag or resize.
- *Focus*: a press on a window, or inside its app, brings it to the front (`focusWin`). The focused app is the
  one the next chat message is about; a chip above the message box shows it and lets the owner change it.
- *Minimise* hides the window and keeps its frame running; a chip in the top bar brings it back. *Maximise*
  fills the window area. *Close* removes the frame.
- *The saved session*: `saveSession` in `js/windows.js` writes the open windows with their workspace, place,
  size and state to `localStorage` (`pai-session`), per browser. `restoreSession` reopens them at boot.

**The chat panel** (`#may`) is docked on the right, on the left or along the bottom, or it floats over the stage and its windows
(`js/chat-place.js` holds the rules, `js/chat.js` lays it out). The owner resizes it by an edge with the same
handle and gesture as a window (the one free edge of a docked panel, every edge and corner of a floating
one) and moves it by its head: taken by the head it comes off its edge and floats under the pointer; let go
within 28 px of the left, right or bottom edge of the work area it docks there (the edge lights up), anywhere
else it floats where it was dropped. Place and size are settings of the OS, `dock` and `chat` on the shell
entity (`chat.width` for a column, `chat.height` for the strip, `chat.float` = `{x, y, w, h}` with `x` and
`y` as shares of the room the panel has), so they follow the owner to another device, and the assistant
sets them with `set_chat_position` (a place, a size, a corner, or any of them; its state names the place and
size the panel has, and a field that means nothing there, a height for a column, is said to the owner instead
of dropped). A device sends only the side of `chat` it changed and the orchestrator lays it over what is
stored, so a device with an older copy cannot write the other sides back. Docked on the left the panel
stands where the stage begins (beside a rail on the left, under one along the top) and the home board starts
after it; on the right and along the bottom the board keeps its size and the panel lies over its far end.
Laying the panel out again never moves the conversation. A look styles the panel and never places it:
the OS forces the place and the size on `#may`, a look's own code reaches the panel's style through a guard
that drops what would place or size it, and the look gate refuses a look under which the panel is not where
the settings put it (`e2e/look-chat.mjs`). Put away with its own button
the panel is `dock: "hidden"`, and `dockShown` keeps the place it returns to. A phone shows the chat over the
whole screen and none of this applies there. A size dragged before this was kept per browser
(`pai-may-size2`); it is read once as a start when the OS holds none. It has two tabs (the conversation and the activity list), a search box that filters the
turns on screen, and a button that picks the models. Files are attached with the button, by pasting an image,
or by a drop on the panel. The microphone button dictates into the message box (`js/voice.js`): the words
are written where the caret was and nothing is sent; a second press stops it, and sending the message or
typing drops what would come after. While the browser asks for the microphone, or the words are on their way
from the speech model, a press does nothing. Hiding the chat ends dictation and drops it, since the stop
control goes with the chat; a page that goes to the background stops and keeps what was said. There are two
ways to hear, chosen when the shell starts:

- *The OS's speech model*, when the vault holds a `GROQ` key (`GET /speech`). The shell records with the
  browser's recorder, for at most two minutes, and on the stop posts the recording to
  `POST /speech/transcribe`; `orchestrator/integrations/speech.ts` sends it to Groq's transcription route
  (model `PAI_SPEECH_MODEL`) and returns the words. No language is named, so the model finds it and a
  sentence may mix two. The words appear after the stop. Nothing of the recording or the words is kept.
- *The browser's own speech recognition* (the Web Speech API), when there is no key. The words appear while
  speaking, in the OS language only. The sound then goes to the browser's speech service (in Chrome and
  Safari a server of the browser's vendor), not to the orchestrator.

A browser that can do neither shows no button.

**The chat button is always on screen and both opens and closes the chat**, on a desktop and on a phone
(`syncChatButton` in `js/chat.js`). With the chat open it is pressed (`aria-pressed="true"`): drawn as a
cross, above the chat panel wherever the panel is, and, where the owner has not dragged it, lifted just above
the message box (`--chat-btn-lift`, measured from the box). A press then does what the chat's own close
button does. Holding it to speak and dragging it are unchanged: with the chat open a hold starts the message
box's own microphone.

**The chat button** (`js/chat-button.js`) is the round button that opens the chat when the chat is not on
screen: the dock is hidden, or the device is a phone. One pointer handler tells three gestures apart, so they
cannot fight over a press. A press and release in place opens the chat. A move of more than 8 pixels drags
the button: let go, it settles on the nearer side edge at that height, and the place is kept in this
browser's storage (`chatButton.place`), so a phone and a desktop each have their own. A press held in place
for 0.35 seconds hears the owner until the release, through either way above, without opening the chat; a
finger that wanders while it hears does not drag. What was heard appears in a bubble beside the button, to
be read first: *Send* sends it as a message, *Edit* opens the chat with the words in the message box,
*Cancel* drops it. Nothing is sent before one of those presses, and *Send* sends the words alone: a file
waiting in the composer is not taken along (`onSay` with `files: false`), and the bubble says so. With the
chat on screen there is no bubble: words that are ready, or that arrive then, go into the message box. A
drag keeps what the bubble shows and takes it along. While the words are on their way from the speech model,
a hold or the key starts nothing and stops nothing. A hold let go within 0.3 seconds of hearing
is taken for a slip and keeps nothing. Ctrl+Space does the same from the keyboard (once to start, once to
stop, Escape to drop); with the chat on screen it presses the composer's microphone instead. The shell gets
the key only while the focus is in the shell: an app's window is a frame of its own and keeps its keys. The
button fades when left alone for four seconds and returns under the pointer, a press or the focus. The first
hold on a device only brings up the browser's question about the microphone; the next one hears.

`onSay` in `js/chat.js` uploads the files, posts the message to `/say`, and passes
each result to `handleResult`. A turn is one request held open until the assistant has answered, and a
phone cuts a held request the moment the browser leaves the screen. So each turn carries an id (`rid`); the
orchestrator keeps what the turn answered under it for ten minutes, in memory (`http/say-results.ts`); and a
shell whose request was cut asks `POST /say/result` for it, every second or two while the page is on screen,
for up to ten minutes, instead of reporting that the assistant could not be reached. The message is never
sent a second time. The asking goes on only while the orchestrator says the turn is running. Anything else ends it and the
failure is shown: an orchestrator that does not know the turn (the message never arrived, or it was
restarted since) or does not know the question (an older one), and no answer at all for 25 seconds with the
page on screen (the orchestrator is off, or the phone has left the network). Cards in the thread:

- *Build* (`startBuildCard`): a live timer, the phases as `progress` events arrive, and a cancel button. When
  the build ends, a "ready" card that opens the app replaces it.
- *Approval* (`approvalCard` in `js/cards.js`): lists what each newly granted capability allows, with the
  exact network hosts. A decision signs `<request id>:<bundle hash>:<decision>` and goes to `/approvals`.
  There are cards too for a service, a connector, missing secrets, a recurring task and a context pack.
- *Research sources* (`renderResearch`): the number of sources, the answer, and up to three source cards. A
  source becomes a link only if `safeLink` accepts it.
- *Design* (an in-progress card, then a card that opens the design preview pane) and *skin offer* (view or
  dismiss a newly built skin). Pairing has no card: the code is asked for and shown in the kernel's dialogs.

**The launcher** (the apps button): the installed apps from `apps/registry.json`, without apps marked
`widget`. A click opens the app; the "⋯" on an app opens its sheet. **The app sheet** (`openAppSheet`) lists
the app's versions, with a revert button on each one that is not current (`/app/revert`), and a delete button
that goes through `OS.confirm` (`delete:<id>`). **The files view** (the files button): the owner's files, up
to 200, newest first, grouped by folder when any file has one. Images get a small preview, loaded when the
cell scrolls into view. A click opens a larger view. Upload and delete are signed by the device.

**Settings** (`openSettings`) has seven sections: memory (facts the OS keeps about the owner), configuration
(language, dark or light, chat position, motion, region, the image model, the skin list), data
(every data type, with archive and restore), keys (names of stored secrets; values are entered or deleted with
a signature and never shown), notifications, tasks and devices. Language, theme, chat position, motion and
region are staged: nothing changes until Apply, which commits them and reloads the page.

## 5. Motion and look

**Motion** (`js/motion.js`). The setting `motion` has three values: `system` (follow the browser's "reduce
motion"), `on` (always move) and `reduced` (never). `applyMotion` writes `data-motion="on"` or `"off"` on the
`html` element, and the shell's stylesheets key their animations off it. Apps get the choice as `motion` in
the theme they are handed (`themeVars` in `js/shell-state.js`). In the app frame, `sdk.js` leaves the app's
CSS alone for `system`; for `on` and `reduced` it rewrites the `prefers-reduced-motion` conditions so they
always or never hold, and for `reduced` it also cuts animation and transition times.

**Theme.** `theme` is `dark` or `light`; a new install starts in `dark`. An optional `palette` sets the roles `bg`, `surface`, `fg`, `accent`,
`line` and `muted` as CSS variables. `themeVars` hands those six values to every running app and tile, and
`pushThemeToApps` sends them again after a change. A palette holds in both modes, so a switch of mode clears it,
in Settings as in the assistant's `set_theme` without colours. **Wallpaper.** The setting `background` can be a hex
colour, a CSS gradient, a preset (`aurora`, `calm`, `none`) or `theme` (a gradient from the palette); the skin
writes it to `--wallpaper`. A new install starts with `shedware`: the built-in look paints the picture that comes
with the code (`icons/wallpaper.jpg`, dark in both modes, so the greeting on it is light), and any other skin,
which has no entry for that name, paints its own ground. The core handles two more forms under any skin (`applyBgImage`):
`image:<file id>` shows one stored picture, and `random:<id>,<id>,…` picks one of them on each load.

**The welcome.** On an install made with the starter apps (`welcome` in the shell settings, set once by the seed),
an empty chat opens with the assistant's first words instead of the one-line "ready" (`js/welcome.js`): what it
can do, the row of looks that come with the code, an offer to make another, and three buttons. The words are
fixed (`welcome.*` in `js/i18n.js`) and no model is asked. A button writes the beginning of a message into the
box or shows more fixed words; none sends or starts anything. Once the owner has said anything the chat has a
history, and the welcome is not drawn again.

**Languages.** The shell speaks Vietnamese (`vi`) and English (`en`). The setting lives on the server; the
last value is kept in `localStorage` (`pai.lang`) so the next boot starts in it, and the default is `en`.
Every string the core draws comes from the table in `js/i18n.js` through `t(key, vars)`; elements in
`index.html` carry `data-i18n` attributes, which `applyI18n` fills. See [i18n.md](i18n.md).

## 6. Phone layout

`isPhone` in `js/design-pane.js` is true when the window is at most 640 px wide. `applyPhoneClass` then sets
the class `phone` on `#os`, and `css/phone.css` does the rest. The rail is hidden. Every app window fills the
screen, with no grip, maximise button, id tag or resize handle, and cannot be dragged. The chat panel is
hidden until the chat button is pressed, then fills the screen (class `chat-open`); opening an app closes it.
The top bar drops the tile button, the clock and the activity chip. The tile board is the same board with
four or two columns, by its width. Not built: `phone.css` marks a drawer for the rail as "later". Until then
the workspace list and the "new workspace" button, which live in the rail, are not on screen on a phone.
Settings is: the top bar shows its own Settings button (`#settings-btn`) in phone mode only.

## 7. The service worker: `host-web/sw.js`

The kernel registers `sw.js` at boot. It keeps three caches:

| Cache | Holds | Kept |
|---|---|---|
| `pai-shell-<SHELL_VERSION>` | the shell's files and app metadata (`registry.json`, each `manifest.json`) | deleted when the version changes |
| `pai-apps` | app bundle files; each request carries the app's version as `?b=` | across releases, at most 600 entries |
| `pai-blobs` | files from the orchestrator's `/file/blob/` route (wallpapers, pictures) | at most 80 entries |

Shell files and app metadata are fetched from the network first; the cached copy is used when that fails. App
bundle files and blobs are served from the cache once they are in it. Other requests to the orchestrator
always go to the network and are not stored. `PRECACHE` lists every file of the shell; a file added under
`js/` or `css/` must be added to it. `SHELL_VERSION` names the shell cache. The file's comment says to bump it
when the shell changes: the new worker then fills a new cache and deletes the old one.

**Notifications with no page open.** A `push` event shows a notification. An OS notice that arrives while a
shell window is visible is closed again after four seconds, because the page already shows it. A tap focuses
an open shell window, or opens the shell; for an app's notification it then opens that app. See
[push.md](push.md).

## 8. How the shell is tested

`host-web/e2e` holds browser scripts that use Playwright with the system's Chrome (`browser.mjs`).
`node host-web/e2e/run-all.mjs` (or `make shell-test`) runs the 41 scripts that assert, one at a time, each
with a three-minute limit. The other files in the folder are screenshot tools and probes. Each script starts
its own orchestrator and web server. `iso.mjs` gives that orchestrator a temporary folder for its data, keys
and web files, turns services off, sets the language to English and turns the session check off
(`pairing.mjs` turns it back on).

- `skin-gate.mjs <skin.js>` loads a candidate skin as the active skin in a real shell. It fails if the skin
  file was not fetched, the pointer went back to the baseline, the stage was not drawn, the command bar is
  missing, or the page reported an error or a content-policy violation. It then measures the home in dark, in
  light and with a wallpaper picture, and fails a skin that does not follow the mode or covers the picture.
- `widget-board.mjs` pins tiles of several sizes and checks, on a desktop and a phone viewport: each tile has
  its size and box, no two overlap, none leaves the board, the page does not scroll sideways, a drag lands
  only on a free place, no other tile moves, a move asked as a wish is saved, and places survive a reload.

## 9. Not built, or not checked

- **Presentation versions.** The kernel can boot and roll back versions of the presentation, but no code in
  the shell adds one to `pres.versions`. The safe-mode screen says automatic repair comes later.
- **Skins are trusted code.** A skin is not sandboxed, nothing checks what it does once it runs, and the
  apply signature is not verified by anyone. The rule that the core signs only through `OS.*` is not enforced.
- **Event replay.** None: the shell reloads its lists on reconnect and polls while a build or design runs.
- **Unused and missing.** Nothing loads `js/theme.js`. The phone has no drawer for the rail (section 6).
- **App storage.** When a key differs between this browser and the orchestrator, the orchestrator's value
  wins (`launchApp`). Scratch writes from a frame are accepted and not stored (`sandbox.js`).
- **Tests.** `shell-smoke` is listed as stale in `run-all.mjs` and is not run, so what only it checked is not
  checked: an app opened in a tile, and windows staying clear of the chat panel.
