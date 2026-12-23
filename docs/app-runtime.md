# How an app runs

What an app is on disk, how it is started, and how it talks to the shell; section 8 lists what is not built or
not checked. Terms: the **orchestrator** is the server (`orchestrator/`), which builds, signs and stores apps.
The **shell** is the web page the owner uses (`host-web/`). A **frame** is the sandboxed `<iframe>` the shell
creates for one running app. A **capability** is a permission declared in the manifest, such as `net`. An
**interface** is a group of functions an app imports, such as `pai:os/view@0.1.0`; all are defined in
`contracts/wit/world.wit`.

## 1. What an app is

An app is a manifest, one source file, and a built `web/` folder. `assembleBundle`
(`orchestrator/build/bundle.ts`) writes one folder per version, `<registry>/<id>/<version>/`. A bundle that
contains a link or a special file is deleted, not assembled.

| File | What it is |
| --- | --- |
| `manifest.toml` | Written by the build: `id`, `name`, `version`, `tier`, `lang`, `[capabilities]`, and optional `tick`, `expand`, `widget_size`, `icon`. |
| `src/app.js` or `src/lib.rs` | The source. Kept so that a later change starts from it. Not sent to the shell. |
| `web/`, `app.wasm` | `web/` is what runs (sections 3 and 4); it may also hold `flows.json` (at most 16384 characters, valid JSON). `app.wasm` is the compiled component of a Rust app. |
| `icon.svg`, `pictures.json`, `DEV_LOG.md` | Optional: the icon, the list of pictures the app asks for, the build agent's notes. |
| `SHA256SUMS`, `SIGNATURES` | Written by `publishBundle` (`orchestrator/build/publish.ts`). |

`installToWeb` (`publish.ts`) installs a version: it copies `web/` to the shell's `apps/<id>/` folder, adds
`manifest.json`, `SHA256SUMS` and `SIGNATURES`, rewrites `apps/registry.json` (the list of installed
manifests), and copies the two public keys to the shell's `keys/` folder. `manifest.json` is what the shell
reads. `installToWeb` builds it from the build spec and `manifest.toml`: `id`, `name` (`{en, vi}`), `version`,
`tier` (only `view` and `cards` are accepted; anything else becomes `cards`), `capabilities` (`pickCaps` in
`orchestrator/runtime/capabilities.mjs`), `lang` (present, as `"js"`, only for a JavaScript app), `widget`
(true for an app made as a home tile), and the optional `icon`, `expand` (clamped to 200–900), `widgetSize`
and `tick`. The last five are kept across later changes of the app.

**Two languages.** JavaScript is the default: the source is `src/app.js` and `manifest.toml` says `lang =
"js"`. A Rust app's source is `src/lib.rs`. `specFromRequest` (`orchestrator/build/spec.ts`) decides the
language of a new app; no model takes part. A canvas app is always Rust. A new view app is JavaScript unless
the setting `PAI_VIEW_RUNTIME` is `rust`; a new home tile is JavaScript unless `PAI_WIDGET_RUNTIME` is `rust`.
Both default to `js` (`orchestrator/config/settings.ts`). A change to an existing app keeps its language:
`appRuntime` (`orchestrator/build/worktree.ts`) reads `lang = "js"` from the stored `manifest.toml` and
answers `rust` for anything else. A build starts from `template/js-template`, `view-template` or
`canvas-template`.

**Tiers, and what `canvas` is.** The tier says who draws the app. In the **`view`** tier the app sends a view
document (a tree of nodes and a stylesheet) with `view.present`; the frame is visible and the document is
drawn inside it. In the **`cards`** tier the app sends a card tree with `ui.render`; the frame is hidden and
the shell draws the cards in the app's window (`renderTree` in `host-web/js/renderer.js`). `canvas` is not a
tier in the code. It is a capability (`canvas = true`) of an app whose tier is `cards`: `specFromRequest` sets
`tier: canvas ? "cards" : "view"`. Such an app sends a scene (a list of draw operations: `clear`, `rect`,
`circle`, `line`, `text`, `sprite`) with `canvas.present`, and the shell draws it on a `<canvas>` element in
the window (`drawFrame` in `host-web/js/app-host.js`, `host-web/js/canvas.js`).

### Signing, and what is checked

`publishBundle` writes two files:

- `SHA256SUMS`: one line per file, `<sha256 hex>  <path>`, sorted by path, for every file in the bundle
  folder except these two (`bundleFiles` in `bundle.ts`, `sha256sums` in `orchestrator/security/keys.mjs`).
  Paths are relative to the bundle folder, for example `web/app.js`.
- `SIGNATURES`: a JSON object `{ "agent": "<base64>" }` or `{ "agent": …, "owner": … }`. Each value is an
  Ed25519 signature over the text of `SHA256SUMS` (`signAs` in `keys.mjs`).

There are two key pairs, `owner` and `agent`, created by `ensureKeys` in a key folder outside the repository.
`requiredSigner` (`bundle.ts`) asks for the owner's key when the app is new or gains or widens a sensitive
capability (`gainedSensitive` in `capabilities.mjs`). Otherwise the agent's key is enough. Before the shell
starts an app, in a window or a home tile, it calls `verifyBundle` (`host-web/js/verify.js`). The function
fetches `SHA256SUMS` and `SIGNATURES` from the installed folder and the public keys `keys/owner.pub` and
`keys/agent.pub`. It accepts the bundle when the `owner` or the `agent` signature is valid over the text of
`SHA256SUMS`. It does **not**:

- hash any file and compare it with `SHA256SUMS`: a changed `app.js` under an unchanged `SHA256SUMS` passes;
- cover `manifest.json`: that file is written at install, is not listed in `SHA256SUMS`, and is where the
  shell reads the app's capabilities;
- check which key was required: the agent's signature is accepted for any bundle. The rule "this bundle
  needs the owner" is applied by the orchestrator only.

## 2. The contract every runner uses

A built app is a JavaScript module `web/app.js` that exports one function:

```js
const app = await mod.instantiate(getCoreModule, imports); // → { init, onEvent }
app.init();          // once
app.onEvent(json);   // once per event; json is a string
```

`getCoreModule(name)` returns a compiled WebAssembly module for a file in `web/`. `imports` maps an interface
name (`"pai:os/view"`, `"pai:os/storage"`, …) to an object of functions. The runner builds it from the app's
capabilities; an interface the app was not granted is not in the map. After `init`, the app runs only when the
runner calls `onEvent`. An event is a JSON object whose `source` field says where it comes from:

| `source` | Sent when | Other fields |
| --- | --- | --- |
| `env` | Once, right after `init`, in the frame only | `widget`; in a tile also `size`, `w`, `h` |
| `view` | The owner uses a control of a view | `action`, `key`, `values` (every named input's current value) |
| (none) | The owner uses a card (`cards` tier) | `card_id`, `action_id`, `item_id`, `values`, `ts` |
| `canvas` | Pointer on the canvas | `event: "pointer"`, `phase` (`down`, `move`, `up`), `x`, `y` |
| `timer` | A tick (section 7) | `event: "tick"` and the time fields; on a canvas only `ms: 33` |
| `net`, `ai`, `files`, `bucket`, `connector`, `location` | The answer to an earlier request | `id` of the request, then the result or `error` |
| `data` | Shared data changed | `event: "change"` |
| `player` | The managed media element changed state | `event`, `key`, `position`, `duration`, `paused` |
| `open` | A home tile asked the window to open at an item | `item` |
| `drop` | Something was dragged onto the window | `kind`, `ref`, `name`, `mime`, `url`, `text` |
| `schedule` | A scheduled run on the server | `epoch` and the time fields |

The app answers by calling an import. Some imports act at once (`view.present`, `ui.render`, `storage.put`,
`data.commit`). Others return a request id, and the result arrives later as an event (`net.get`, `ai.ask`,
`files.put`, …). Two rules follow. **An app keeps no state between starts**: its variables live as long as the
frame or the worker, and what must survive is stored through `storage`, `data` or `files`. **Each redraw
replaces the whole view**: `view.present` takes a complete document, and no call changes one node. Presenting
the same string twice in a row is skipped in the frame.

## 3. A JavaScript app

The source is not run by the browser or by Node. It is handed as text to QuickJS, a JavaScript interpreter
compiled to WebAssembly, which runs inside the runner (`createApp` in
`orchestrator/runtime/js-engine/bridge.mjs`; the `README.md` in that folder is the reference). The source is
one ES module, `src/app.js`, which may import other `.js` files of the app under `src/` by relative path
(the build joins them into one module: [build.md](build.md), step 7). It must export `onEvent(eventJson)` and
may export `init()`. Beyond its own files it may import only from `pai:os/<interface>@0.1.0`. `template/js-template/` is the starting point: a `manifest.toml` (`tier =
"view"`, `lang = "js"`, `storage = "own"`), an empty `flows.json`, a build reference for the build agent, and
a nine-line `src/app.js`. A small app in the same shape:

```js
import { present } from 'pai:os/view@0.1.0';
import { get, put } from 'pai:os/storage@0.1.0';
let count = 0;
const render = () => present(JSON.stringify({ style: '', root: { t: 'div', ch: [
  { t: 'p', txt: String(count) },
  { t: 'button', txt: 'Add', x: { click: 'add' } },
] } }));
export function init() {
  const saved = get('count');                     // Uint8Array or undefined
  if (saved) count = Number(new TextDecoder().decode(saved)) || 0;
  render();
}
export function onEvent(eventJson) {
  let e; try { e = JSON.parse(eventJson); } catch { return; }
  if (e.source === 'view' && e.action === 'add') put('count', new TextEncoder().encode(String(++count)));
  render();
}
```

**What the engine has and lacks.** The engine is the language only: no DOM, no `fetch`, no `URL`, no `crypto`.
`prelude.guest.js` runs inside the engine before the app and adds:

- `TextEncoder` and `TextDecoder` (UTF-8 only), `structuredClone` (JSON values only), `queueMicrotask`, and a
  `console` whose output goes to `log.write`;
- `setTimeout`, `setInterval`, `clearTimeout`, `clearInterval`. They exist and return 0, but **never fire**.
  The first call writes a warning to the app's log. Periodic work uses the timer tick;
- part of `Intl`: `NumberFormat` (decimal, currency, percent, compact) and `DateTimeFormat` (date and time
  fields, `dateStyle`, `timeStyle`, local time or UTC), with `toLocaleString`, `toLocaleDateString` and
  `toLocaleTimeString` built on them. Month and weekday names exist in English and Vietnamese. The rest of
  `Intl` (`RelativeTimeFormat`, `PluralRules`, `Collator`) is absent, so using it throws.

Limits, set in `bridge.mjs`: 64 MB of memory per app (`MEMORY_LIMIT`), and 10 seconds for loading the module
and for each `init` or `onEvent` call (`CALL_MS`); the engine stops a call that runs longer.

**How an import is resolved.** `import … from 'pai:os/<name>@0.1.0'` goes to the engine's module loader
(`rt.setModuleLoader` in `createApp`). The loader refuses a specifier that is not an OS interface (`cannot
import "<x>": an app imports only pai:os interfaces`) and an interface that is not in `imports`
(`pai:os/<name> is not granted to this app`). A refused import makes loading fail, and the app does not start.
Otherwise the loader returns a generated module with one forwarding function per host function (`moduleFor`).
Only functions whose name is a plain identifier are exported, so an app calls `listKeys`, not `list-keys`.
Values cross between the app and the host as JSON. A `Uint8Array` travels as `{ "$bytes": "…" }` and arrives
as a `Uint8Array`. An argument the app leaves out arrives as `undefined`. When a host function returns `{ tag:
"err", val }`, the app sees a thrown `Error`.

**Packaging.** `buildJsWorktree` (`orchestrator/build/toolchain.ts`) packages the app. No app code runs at
this step. `checkJsSource` (`package-app.ts`) asks the engine to parse the source (`compileCheck`), checks
that `onEvent` is exported, and refuses any import that is not `pai:os/<interface>@0.1.0`. `packageJsApp`
copies `app-loader.js`, replaces its one marker `"%%PAI_APP_SOURCE%%"` with the source as a JSON string, and
writes the result as `app.js` with the engine beside it as `quickjs.wasm`. A packaged app is these two files
in `web/`. `importedInterfaces` reads the imported interface names from the source text into `imports.json`,
and `verifyImports` compares that list with what the manifest's capabilities allow.

## 4. A Rust app

`buildWorktree` (`toolchain.ts`) compiles `src/lib.rs` to a WebAssembly component with `cargo component build
--release`, in the build cage with the network off. The compile is refused when `Cargo.toml` differs from the
template's or when the folder holds `build.rs`, `.cargo`, `rust-toolchain` or `rust-toolchain.toml`
(`rustSourceProblem` in `worktree.ts`). `verifyImports` lists the component's imports with `wasm-tools
component wit`; every import must be an interface the capabilities allow. `transpile` then runs `jco transpile
<app.wasm> --instantiation async --name app`, which writes `web/app.js` and the core WebAssembly files. That
`app.js` exports the same `instantiate` function.

A Rust app is `no_std`. It uses bindings generated from `contracts/wit/world.wit` (`src/bindings.rs`),
implements `init` and `on_event`, and depends on the SDK crate `template/pai-sdk`. The crate makes no host
call and grants nothing. It provides the `no_std` runtime (a global allocator, a panic handler, `memcpy`,
`memmove`, `memset`, `memcmp`), a JSON parser (`parse`, `Json`) and string escaping (`esc`), event readers
(`ev_source`, `ev_action`, `ev_value`), a view builder (`el`, `Node`, and `doc` for the whole document), and
data helpers (`op_create`, `op_patch`, `op_archive`, `query_type`).

Until 2026-12-13 the interfaces were named `khoa:os/…` (`LEGACY_NS` in `capabilities.mjs`). Apps built before
then still run: every runner offers each interface under both names (`withLegacyNames`, and the same loop at
the end of the import table in `host-web/js/sdk.js`), and the build check reads an old name as the new one
(`canonImport`). When such an app is next changed, `migrateLegacySource` rewrites its source to the new name.

## 5. Where an app runs

Three runners load the same `web/app.js` through the same contract: a sandboxed `<iframe>` in the browser, and
two kinds of worker thread on the server. The frame builds its import table in `start` (`sdk.js`); the server
runners share `buildImports` (`orchestrator/runtime/app-imports.mjs`).

| | The shell's frame | Scheduled run | Headless playtest |
| --- | --- | --- | --- |
| Code | `host-web/js/sandbox.js`, `sdk.js`, `frame-boot.js` | `orchestrator/runtime/app-runtime.mjs`, `sched-worker.mjs` | `orchestrator/runtime/playtest.mjs`, `playtest-worker.mjs` |
| Screen | Yes | None. `view.present`, `ui.render`, `canvas.present` do nothing | None. The last view, card tree and scene are kept for the test to read |
| Events | From the owner and the shell | `init`, then one `{source:"schedule"}` event | Scripted steps and ticks on a virtual clock |
| Requests answered by | The shell, which asks the orchestrator | The orchestrator's own handlers | A mock table. Nothing real is called |
| Stopped by | Closing the window or tile | A timeout, then `worker.terminate()` | A timeout (15 s by default), then `worker.terminate()` |

**Scheduled run.** `runScheduled` runs only an app whose capabilities include `schedule`. It loads `web/` from
the stored bundle, not the installed copy. An app runs once at a time, and at most `PAI_SCHED_CONCURRENT` apps
(default 2) run together. The worker has a 128 MB heap limit. The run ends when no request is waiting, after
64 result rounds, or at the timeout: 30 seconds, or 180 seconds for an app with the `ai` or `connector`
capability, unless `PAI_SCHED_TIMEOUT_MS` is set. Storage is the app's real storage when the orchestrator
passes its app store (`appStorage`). `location.request`, `files.requestUpload` and `files.requestPhoto` get an
error, because nobody is at a screen. A `net.request` is marked unattended, so sending needs the
`background_write` grant. `notify.post` goes to the owner's devices and the activity feed. `context.get`
returns an empty string, and nothing answers a `player` call.

**Playtest.** `runPlaytest` drives the app through a script (`act`, `click`, `fill`, `tap`, `fire`, `ticks`,
and `expect…` checks). Request ids, entity ids and the clock are fixed, so two runs give the same trace. A
network or AI request with no matching mock gets an error result; bucket and connector requests with no mock
get an empty success; location returns one fixed place; media playback is simulated. Storage writes are not
saved. Neither server runner has a DOM, so the view allowlists of section 6 are not applied there, and neither
sends the `{source:"env"}` event.

## 6. The frame and its protocol

`launchApp` (`sandbox.js`) creates an `<iframe>` with `sandbox="allow-scripts"` and a `srcdoc` document built
by `frameDoc`. Without `allow-same-origin` the frame has an opaque origin: it cannot read the shell's page,
storage or cookies. The document carries this content policy in a `<meta>` tag:

```
default-src 'none'; script-src 'unsafe-inline' 'wasm-unsafe-eval' blob:; connect-src 'none';
style-src 'unsafe-inline'; img-src <img>; media-src <media>
```

`connect-src 'none'` means code in the frame cannot make a network request. `<img>` is `data:`, plus the
orchestrator's origin (`mediaOrigin`), plus the app's image hosts: each host `h` in `capabilities.net.hosts`
that matches `[a-z0-9.-]+` adds `https://h` and `https://*.h`. When `capabilities.net.images` is `"any"`, the
host list is replaced by `https:`. `<media>` is the orchestrator's origin, or `'none'` when there is none.

A `srcdoc` frame also inherits the policy of the shell page, which `cspFor` in `host-web/serve.mjs` sends as a
header. That policy allows one inline script, by hash: the frame's only inline script, the constant
`FRAME_BOOT` in `host-web/js/frame-boot.js`. `serve.mjs` computes `FRAME_BOOT_HASH` (SHA-256) once, at start.
If `frame-boot.js` or `serve.mjs` changes while the server runs, `staleSince` notices and the shell page is
answered with a 503 page that asks for a restart; otherwise the browser would block the script and no app
would start. `FRAME_BOOT` removes the WebRTC constructors from `window`, listens for messages from the parent
window, and posts `ready`.

### The start sequence

1. The shell verifies the bundle (section 1). `fetchBundle` reads `app.js`, every file `app.js` names in a
   `getCoreModule("…")` call, and `sdk.js`. The frame cannot fetch them itself. The shell also loads the app's
   storage (from the orchestrator, with IndexedDB as an offline copy), the data it may read, and its context.
2. The frame posts `ready`. The shell posts `load` with `lang`, `appSource`, `cores`, `sdkSource`, `manifest`,
   `storage`, `entities`, `context`, `scratch`, `widget`, `widgetSize`, `capture` and `theme`. The WebAssembly
   bytes are transferred, not copied, and the shell keeps nothing.
3. `FRAME_BOOT` imports `sdkSource` as a blob module and calls `start` (`sdk.js`). `start` builds the import
   table from `manifest.capabilities`, imports `appSource` as a blob module, calls `instantiate`, then `init`,
   then sends the `env` event.
4. The frame posts `launched`. If a step fails it posts `launch-error` with the message; a missing interface
   is reported as a denied capability.

### Messages from the frame to the shell

The shell accepts a message only when its `source` is this frame's window. Every message is an object with a
`type`. Before the shell handles one, `bridgeRefusal` (`host-web/js/bridge-guard.js`) checks it against the
manifest the shell loaded. A message is dropped, with one console warning per kind, when its type is unknown,
when the capability is missing, when it is over its limit, or when its `id` is not a number or a string of at
most 128 characters. Limits are string lengths; "K" is 1024. Handlers are in `host-web/js/app-host.js` unless
another file is named. The SDK in the frame applies the same limits first and returns an error to the app; the
shell checks again because the frame is the side being limited.

| Type | What it asks | Capability | Limit | Handled by | Answer |
| --- | --- | --- | --- | --- | --- |
| `ready` | The frame is ready for the code | none | none | `launchApp` | `load` |
| `launched` | The app started | none | none | `onLaunched` | none |
| `launch-error` | The app could not start | none | `message` 64K | `onError`: error view in a window, retry notice in a tile | none |
| `app-error` | `onEvent` threw | none | `message` 64K | `onError`: `reportAndHeal`, a report to `/reports` | none |
| `render` | Draw this card tree | none | `tree` 256K | `onRender` (windows only) | none |
| `frame` | Draw this canvas scene | `canvas` | `scene` 256K | `onFrame`, `drawFrame` (windows only) | none |
| `view-text` | The text now on screen, during a probe run | none | `text` 1024K | `onViewText` | none |
| `log` | Write a log line | none | `message` 8256 | `onLog` (kept during a probe run only) | none |
| `notify` | Show a notification | `notify` | `title` 200, `body` 2000, `cardId` 256 | `onNotify`, `hAppNotify` (`activity.js`) | none |
| `storage-write` | Save or delete one storage key | `storage = "own"` | `key` 1–1024, `value` bytes 64K | `launchApp` (`writeKv`), then `hWriteStorage` | none |
| `scratch-write` | Save one scratch key | `scratch` | `key` 1024, `value` 64K | nothing: ignored | none |
| `data-commit` | Apply data operations | `data` | 500 operations, 2048K as JSON | `hDataCommit` | none; a refusal is shown to the owner |
| `data-subscribe` | Subscribe to data changes | `data` | none | nothing: ignored | none |
| `export-doc` | Save the current view as a document | none | `etype` 128, `format` 16, `fname` 200, `html` 8192K | `onExportDoc` (windows only) | none; a notice to the owner |
| `ai-ask` | Ask the model | `ai` | `prompt` 32768 | `hAiAsk` | `ai-result`: `id`, `text`, `error` |
| `net-get` | GET a URL | `net` | `url` 2048 | `hNetGet` | `net-result`: `id`, `status`, `body`, `headers`, `error` |
| `net-request` | A request with method, headers, body | `net` | `req` 300000 | `hNetRequest` | `net-result` |
| `file-op` | `put`, `get`, `delete` or `list` in the app's files | `files` | `key`, `prefix` 1024, `content` 1024K | `hFileOp` | `file-result`: `id`, `op`, `ok`, `content`, `keys`, `items`, `error` |
| `file-pick` | Upload the files the owner picked | `files` | 50 files, `error` 500 | `hFilePick` | one `file-result` with `op: "upload"` per file |
| `media-url` | An address for one of the app's media keys | none in the shell; the orchestrator decides | `key` 1024 | `hMediaUrl` | `media-url-result`: `id`, `url`, `error` |
| `picture-url` | An address for one of the app's own pictures | none | `name` 40 | `hPictureUrl` | `picture-url-result` |
| `bucket-op` | `get`, `put` or `list` in the owner's bucket | `bucket` | `op` 16, `key`, `prefix` 1024, `content` 256K | `hBucketOp` | `bucket-result` |
| `bucket-url` | A streaming address for a bucket key | `bucket` | `key` 1024 | `hBucketUrl` | `bucket-url-result` |
| `connector-op` | Call an outside service | `connector` | whole message 80K as JSON | `hConnectorOp` | `connector-result`: `id`, `ok`, `result`, `error` |
| `locate` | Where the device is | `location` | none | `hLocate` | `location-result`: `id`, `ok`, `lat`, `lon`, `accuracy`, `error` |
| `copy` | Put text on the clipboard | none | `text` 100000 | `hCopy`, only while the owner's tap is active | none |
| `open-app` | Open this app's window at an item | none | `item` 2000 | `hOpenApp` (tiles only, wired in `stage.js`), only while the tap is active | none |
| `pointer-down` | A press happened in the frame | none | none | `onPointerDown`: brings the window forward | none |
| `drag-start` | A drag to another window began | none | `payload` 64K | `dndStart` (`share-dnd.js`, windows only) | none |
| `drag-move`, `drag-end` | The pointer position during a drag | none | `x`, `y` finite numbers | `dndMove`, `dndEnd` | none; the target window gets a `drop` event |

### Messages from the shell to the frame

| Type | Meaning |
| --- | --- |
| `load` | The code and the start data (above). Sent once per `ready`. |
| `event` | An event for the app: `event` is the JSON string passed to `onEvent`. Ticks, card actions, canvas pointer events, `open` and `drop` all arrive this way. |
| `theme` | New colours and the owner's motion choice. The SDK sets CSS variables (`--bg`, `--surface`, `--fg`, `--accent`, `--line`, `--muted`). The app is not called. |
| `data-refresh` | Fresh `entities`. The SDK replaces its copy and sends the app `{source:"data", event:"change"}`. |
| `ai-result`, `net-result`, `file-result`, `bucket-result`, `connector-result`, `location-result` | The answer to a request. The SDK turns each into an event with the matching `source`. |
| `media-url-result`, `bucket-url-result`, `picture-url-result` | An address for a media node. Used by the SDK; the app is not called. |

The language is part of `load` only (`lang`). `sandbox.js` has no message for a later language change.

### From view document to DOM

`view.present` in `sdk.js` refuses a document over 262144 characters, parses it, and calls `renderView`. The
node shape (`t`, `c`, `k`, `s`, `a`, `x`, `txt`, `ch`) is described in [docs/view-layer.md](view-layer.md),
with its allowlists and limits. `buildViewNode` builds each element with `document.createElement`. It never sets
HTML text and never sets an `on…` attribute.

- **Allowlists.** A tag must be in `VIEW_TAGS`, an attribute must pass `attrAllowed`, and an `input` type
  must be in `INPUT_TYPES`. CSS passes through `scrubCss`, which removes comments, `@import` and every
  `url()` that is not a `data:` URI. A render may hold 5000 nodes, 64 levels, and 400 images with a `src`.
- **Events, `x`.** `x` maps an event name (`click`, `change`, `submit`, `input`) to an action string. The SDK
  listens and sends the app the `view` event. Only the innermost element's action fires for a click or submit.
- **Keys, `k`.** A key names a node across redraws. It comes back as `key` in the event, and it is how an
  animation or a scroll position is matched to the same node after a redraw.

Each redraw replaces the whole body (`document.body.replaceChildren`). `renderView` keeps four things: **media
elements** (an `<img>` or `<video>` with a `media-key`, an image with `picture`, a player slot) are reused and
not fetched again; **focus** returns to the input with the same `name` attribute, with its caret; **scroll
positions** of the page and of each scrolled box that still holds the same kind of children (`takeScrolls`,
`keepScrolls`); **animation time**, so a CSS animation continues and a finished one does not replay
(`takeMovements`, `keepMovements`). A redraw that arrives while a pointer is held down is applied after the
release, so the pressed element still gets its click.

## 7. Home tiles and windows

A home tile is the same app, started by the same `launchApp`, in a smaller frame. `mountWidgetApp`
(`host-web/js/stage.js`) verifies the bundle, picks one of the fixed tile sizes (the size pinned on the tile,
else `widgetSize` from the manifest, else the default), and passes `widget: true` and `widgetSize: {name, w,
h}`. The app learns this from its first event, the `env` event of section 2, and can draw a compact view. In a
tile the SDK clips overflow instead of scrolling and makes the page background transparent.

A tile gets the same request handlers as a window. It differs in three ways. `open-app` works only in a tile:
a node with an `open-app` attribute opens the app's own window. A tile has no handler for `render`, `frame`,
`export-doc` or the drag messages, so a `cards` or canvas app draws nothing in a tile. A manifest with
`expand` makes the tile grow to that height when tapped.

**The one-second tick.** `host-web/js/widgets.js` sends every tile a tick each second (`widgetTick`), and
once right after launch. A tick is the event
`{source:"timer", event:"tick", h24, h12, minute, second, ampm, weekday, day, month, year, iso, epoch}`. All
values are numbers or ASCII text; `epoch` is milliseconds since 1970. A window gets the tick only when its
manifest has `tick: true` (`appTick`, `ensureAppTicker`). `installToWeb` sets it when `manifest.toml` says
`tick = true`. For an app that is not a tile it also sets it when the source contains both the strings
`"timer"` and `"tick"`. Once set, it stays set across later changes. A canvas app is different: while its
canvas is shown, `drawFrame` sends `{source:"timer", event:"tick", ms:33}` every 33 milliseconds.

## 8. What is not built or not checked

- **Bundle integrity.** No file is compared with `SHA256SUMS`, `manifest.json` is unsigned, and the agent's
  signature is accepted for any bundle (section 1). The server runners verify no signature at all.
- **Server runners.** A worker thread is not a sandbox: `sched-worker.mjs` states that what limits the app
  there is the import table it is given. A stuck Rust app is stopped only by ending the worker.
- **Limits on a Rust app.** The 64 MB and 10 second limits belong to the JavaScript engine. The frame code
  sets no time or memory limit on a Rust app.
- **Scratch.** Values live in the frame's memory. The shell ignores `scratch-write` and starts every app
  with an empty scratch.
- **Storage.** When a device and the server both hold a key, the server's value wins; there are no
  timestamps. Only the frame enforces the 5 MiB total per app; `buildImports` checks each value only.
- **Data and language.** `data-subscribe` is ignored, and a running app is not told of a language change.
- **Pre-install test of a JavaScript app.** It gets one headless smoke run (`fuzzJsPackage` in
  `toolchain.ts`). The fuzz in the Rust test host covers Rust apps only.
