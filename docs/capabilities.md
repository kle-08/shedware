# What an app can be granted

An app in Shedware runs in a sandboxed frame and can do nothing outside it by itself. A **capability** is one
named thing the OS agrees to do for the app: keep its data, fetch a URL, ask a model. The full list is
`CAPABILITIES` in `orchestrator/runtime/capabilities.mjs`. The calls behind each one are in
`contracts/wit/world.wit`.

**Where it is declared.** In the app's `manifest.toml`, under `[capabilities]` and its sub-tables.
`parseManifestCaps` reads them. A key it does not read has no effect. The parsed result is stored with each
published version of the app.

**Where it is checked.** Three places:

1. **At build.** The interfaces the app imports must be a subset of what its capabilities allow
   (`verifyImports` in `orchestrator/build/toolchain.ts`, using `allowedImports`).
2. **At run, in the browser.** The SDK in the app's frame (`start` in `host-web/js/sdk.js`) builds an import
   object only for a granted capability, so an app that imports an interface it was not granted does not
   start. The shell then checks every message from the frame against the manifest the shell loaded, with size
   limits (`bridgeRefusal` in `host-web/js/bridge-guard.js`). A refused message is dropped.
3. **On the server.** Each handler reads the capabilities stored with the app's latest version (`rowCaps`) and
   refuses when the grant is missing.

**Sensitive.** A sensitive capability needs the owner's signature, made by one of the owner's paired devices.
The signature is required when the app is new, when a version gains a sensitive capability or a connector it
did not hold, and when a version holds any capability wider than before (`gainedSensitive`, `requiredSigner`
in `orchestrator/build/bundle.ts`). Every other change is signed by the build agent alone. See
[Widening](#widening).

**Call forms.** JavaScript is the default app language, so calls are shown in JavaScript first. An app imports
from `pai:os/<interface>@0.1.0`. Names with a dash in `world.wit` are camelCase in JavaScript (`list-keys` is
`listKeys`). A Rust app calls the same functions as `interface::function`, for example
`notify::post(title, body, None)`; the exact names are in the generated `src/bindings.rs`. The app exports
`init()` and `onEvent(eventJson)` (`on_event` in Rust). Results of asynchronous calls arrive as events: JSON
strings with a `source` field.

## All capabilities

| Name | Lets the app | Manifest | Sensitive | Default limits |
|---|---|---|---|---|
| `ui` | draw a card tree | none (always on) | no | tree 262144 chars |
| `view` | draw its own view in its frame | none (always on) | no | document 262144 chars, 5000 nodes |
| `log` | write a diagnostic line | none (always on) | no | message 8192 chars |
| `storage` | keep private key/value bytes | `storage = "own"` | yes | value 65536 bytes, total 5242880 |
| `notify` | notify the owner | `notify = true` | yes | title 200, body 2000; 6 an hour, 24 a day |
| `canvas` | draw frames on a canvas | `canvas = true` | yes | scene 262144 chars |
| `scratch` | keep UI state in memory | `scratch = true` | no | value 65536 chars |
| `data` | read and write shared typed records | `[capabilities.data]` | no (see Widening) | record 65536 bytes |
| `ai` | ask a model | `[capabilities.ai]` | yes | 50 calls a day, prompt 32768 chars |
| `net` | make HTTPS requests to approved hosts | `[capabilities.net]` | yes | 1000 requests a day, 256 KiB bodies |
| `files` | keep blobs, take uploads and photos | `[capabilities.files]` | yes | 1000 operations a day, 1 MiB a value |
| `bucket` | reach one bucket the owner registered | `[capabilities.bucket]` | yes | 256 KiB bodies, 1000 keys a list |
| `player` | control one media element | `[capabilities.player]` | no | key 1024 chars |
| `connector` | call a service the owner registered | `[capabilities.connector]` | yes | op 65536 chars |
| `context` | read a text the owner approved for it | `[capabilities.context]` | no | 8000 chars |
| `location` | ask where the device is | `[capabilities.location]` | yes | about 1 km unless `precise` |
| `schedule` | be run in the background | `[capabilities.schedule]` | yes | every `"1h"` |
| `accepts` | receive a drop from another app | `accepts = [...]` | no | none |

The flags and `accepts` sit directly under `[capabilities]`:

```toml
[capabilities]
storage = "own"
notify = true
canvas = true
scratch = true
accepts = ["text", "image"]
```

## ui, view, log

- `render(tree)` from `pai:os/ui`: a card tree as a JSON string, at most 262144 characters. The shell draws
  it. A card action reaches the app as `{card_id, action_id, item_id, values, ts}`.
- `present(doc)` from `pai:os/view`: a view document `{style?, root}` as a JSON string, at most 262144
  characters. The SDK builds the page inside the app's frame from an allowlist of tags and attributes
  (`VIEW_TAGS`, `attrAllowed`, `buildViewNode`). One render holds at most 5000 nodes, 64 levels, and 400
  images with an explicit `src`. A view action reaches the app as `{"source":"view", action, key, values}`,
  where `values` holds every named input.
- `write(level, message)` from `pai:os/log`: the message is cut at 8192 characters.

After `init`, the app gets `{"source":"env","widget":bool}`; a home tile also gets `size`, `w` and `h`. Not
there: no HTML strings, no script, no `on*` attribute, no link tag. `src` is honoured on images only.

## storage

Manifest: `storage = "own"`, the only value that grants it. Calls, all synchronous: `get(key)` returns bytes
or nothing; `put(key, bytes)`; `delete(key)`; `listKeys(prefix, cursor, limit)` returns `{keys, cursor}` with
`limit` capped at 1000. The key space is the app's own: the shell sends the id of the manifest it loaded, and
no call names another app.

- In the frame: a value is at most 65536 bytes and the app's total at most 5242880 bytes; over either, `put`
  returns an error (`sdk.js`).
- The shell guard: key 1 to 1024 characters, value at most 64 KiB.
- The server keeps the values (`handleAppKvSet` in `orchestrator/data/app-data.ts`) so every device of the
  owner sees them: key at most 512 characters, value at most 2 MiB, 4000 keys and 8 MiB per app. The browser's
  own store is an offline copy.

## notify

Manifest: `notify = true`. Call: `post(title, body, cardId)`; in JavaScript `post(title, body)`. Nothing comes
back, and the server does not use `cardId`. The title is cut at 200 characters and the body at 2000.

- From an app on screen, the server (`handleAppNotify` in `orchestrator/notify/notifications.ts`) checks the
  grant, puts the notice in the owner's inbox and shows it on open pages. It is not sent to devices.
- From a scheduled run it is also sent to the owner's devices, subject to the owner's quiet hours and minimum
  gap.
- Both go through `notifyOwner`: at most 6 an hour and 24 a day per app (`PAI_PUSH_PER_HOUR`,
  `PAI_PUSH_PER_DAY`); the rest are dropped. The owner can switch an app's notices off.
- The inbox keeps 120 characters of the title, which the server prefixes with the app's name, and 600 of the
  body.

## canvas

Manifest: `canvas = true`. Call: `present(scene)` from `pai:os/canvas`: one frame as JSON `{w, h, ops}`, at
most 262144 characters. A larger scene is dropped without an error. The shell draws it (`drawFrame` in
`host-web/js/app-host.js`) and sends `{"source":"canvas","event":"pointer","phase":"down"|"move"|"up", x, y}`
and, every 33 ms, `{"source":"timer","event":"tick","ms":33}`. Not there: no pixel access, no DOM.

## scratch

Manifest: `scratch = true`. Calls: `get(key)`, `set(key, value)`, `delete(key)`, synchronous, string values of
at most 65536 characters. The values live in the frame's memory only. The shell starts every launch with an
empty scratch and does nothing with the `scratch-write` message (`host-web/js/sandbox.js`). Nothing survives
closing the app. The 1 MiB total named in `world.wit` is not checked anywhere.

## data

```toml
[capabilities.data]
read = ["invoice", "client"]
write = ["invoice"]
subscribe = ["invoice"]
```

Records are shared and typed: a grant is per type, not per app. The shapes are declared under
`[data.types.<type>]` in the manifest; see [data-contracts.md](data-contracts.md).

**Reserved types.** `note`, `file`, `shell`, `workspace`, `utterance`, `skin`, `presentation`, `request`,
`job` (`RESERVED_DATA_TYPES`). The parser drops them from all three lists, the build sends the agent back to
fix the manifest (`reservedDataTypesIn`), and the server drops them again (`appGrants`).

**Calls**, synchronous in the frame, all taking and returning JSON strings:

- `query(filter)`: `{type, where?, limit?}` gives `{items, cursor}`. `where` is equality on fields; `limit`
  defaults to 100, at most 1000. Answered from a snapshot loaded at launch: the active records of each type in
  `read`. `cursor` is always null.
- `get(id)`: one record from the snapshot, or nothing.
- `commit(ops)`: a list of `{"kind":"create","type",...,"data"}`, `{"kind":"patch","id","patch"}` or
  `{"kind":"archive","id"}`. Applied to the snapshot at once, then sent to the server.
- `subscribe(filter)`: returns `"{}"`. The shell does nothing with it. The app gets
  `{"source":"data","event":"change"}` whenever the shell has replaced the snapshot.

**On the server** (`handleData`, `orchestrator/storage/entities.mjs`): a query needs the type in `read`; a
create needs it in `write`; the record must fit its declared shape; a record is at most 65536 bytes of JSON
(`PAI_ENTITY_MAX`). The record is stamped `created_by: app:<id>`. Commits are limited per app to a burst of
100, refilled at 50 a second (`allowCommit`). The shell guard allows at most 500 ops and 2048 KiB a commit.

A refused commit does not come back to the app: the shell shows the owner a notice (`hDataCommit`), and the
app's snapshot keeps the record until the next launch. An app cannot purge a record, only archive it. The
on-screen snapshot is loaded with the default query limit, 100 records a type; a scheduled run loads up to
1000.

## ai

```toml
[capabilities.ai]
tier = "fast"      # or "smart"; "fast" when absent
daily_cap = 50     # 50 when absent or 0
```

`ask(prompt)` returns a request id. The answer arrives as `{"source":"ai", id, text, error}`. Not there: no choice
of model, no conversation, no streaming, no pictures.

- Prompt: at most 32768 characters (frame, guard and `ask` in `orchestrator/llm/ai.mjs`).
- `handleAiAsk` (`orchestrator/runtime/cap-handlers.ts`) checks the grant and the day's count. Only successful
  calls count.
- The owner's configuration maps the tier to a provider and a model. The call has no tools, at most 1024
  output tokens and 90 seconds.

## net

```toml
[capabilities.net]
hosts = ["api.example.com"]   # a host covers itself and every name under it
daily_cap = 1000              # 1000 when absent or 0
write = true                  # methods other than GET
background_write = true       # sending from a scheduled run; read only together with write
open = true                   # any public host, not only `hosts`
images = "any"                # <img> from any https host
```

- `get(url)` returns a request id. URL at most 2048 characters.
- `request(req)` returns a request id. `req` is a JSON string `{"method", "url", "headers"?, "body"?}`, at
  most 300000 characters. The method is GET (the default), POST, PUT, PATCH or DELETE. `body` is a string; a
  GET carries none. Without a `content-type` header a body is sent as `application/json`.

**Event.** `{"source":"net", id, status, body, headers, error}`. `headers` holds only names from a fixed list
(`APP_RESPONSE_HEADERS` in `orchestrator/integrations/net.mjs`): content type and language, `etag`,
`last-modified`, `cache-control`, `expires`, `date`, `link`, `retry-after`, the rate-limit headers and the
paging counts. Each value is cut at 2048 characters.

**What the server checks** (`handleNetGet`, `handleNetRequest`, then `request` in `net.mjs`):

- the grant; `write` for any method but GET; `background_write` as well when the call comes from a scheduled
  run;
- the day's count, before the request. A request that completes counts, whatever its HTTP status;
- `https` only, and the address guard: the host must be public (`isPublicHost`), and every address the name
  resolves to must be public (`safeLookup`). The connection goes to the address that was checked. This holds
  with `open = true` too;
- the host must be in `hosts`, unless `open = true`;
- the app's headers (`callerHeaders`): at most 32, values at most 4096 characters. Refused: `authorization`,
  `cookie`, `set-cookie`, `host`, `origin`, `referer`, `user-agent`, `content-length`, the connection headers,
  any `proxy-` or `sec-` header, and the header a known provider takes its key in.

**Redirects.** At most 5. Every hop is checked like the first URL. A 303, and a 301 or 302 after a write,
becomes a GET without a body. The whole request, redirects included, has 10 seconds.

**Keys.** The app never holds one. `injectAuth` adds the vault entry `net:<host>` as `Authorization: Bearer`.
A few hosts take it another way: a query parameter for `gnews.io` and `newsdata.io`, a named header for
`api.elevenlabs.io` and `api.anthropic.com`. The key is chosen per hop: a redirect to another host gets that
host's key, never the first one's.

**Limits.** Request body 262144 characters. Response body cut at 262144 characters; the flag the server sets
when it cuts does not reach the app. A response over 2 MiB on the wire is an error.

**Images.** `hosts` also decides where an `<img src>` may load from: the frame's policy allows inline data,
the OS's media address, and `https://<host>` and `https://*.<host>` for each host (`frameDoc` in
`sandbox.js`). `images = "any"` allows any `https` address. Not there: no `http`, no WebSocket, no binary body
in either direction, no cookies.

## files

```toml
[capabilities.files]
daily_cap = 1000          # 1000 when absent or 0

[capabilities.files.shared]
read = ["recipe"]
write = ["recipe"]
```

**Keys.** A plain key is private: the server stores it under `apps/<app id>/`, with the id taken from the
caller (`resolve` in `orchestrator/storage/file.mjs`). A key `shared/<type>/...` reaches a space tied to a
data type; reading needs the type in `shared.read`, writing or deleting in `shared.write`. A key is at most
1024 characters, with no leading `/`, no empty, `.` or `..` segment, no backslash, no control character.

**Calls**, each returning a request id: `put(key, content)`, `get(key)`, `delete(key)`, `listKeys(prefix)`,
`requestUpload(prompt)`, `requestPhoto(prompt)`. Content is a string of at most 1048576 characters.

**Event.** `{"source":"files", id, op, ok, content, keys, items, key, name, mime, size, error}`, `op` being
`put`, `get`, `delete`, `list` or `upload`. A missing key reads as `ok: true` with `content: null`. A list
gives `keys` (strings, private ones relative to the app's folder) and `items`
(`{key, lastModified, size, etag}`).

**Uploads and photos.** The SDK opens the device's file picker inside the frame, so the call must come from
the user's tap; without one the app gets an error. `requestUpload` lets the user pick several files.
`requestPhoto` asks for one image and for the camera. The shell signs each file with the owner's device key
and uploads it (`hFilePick` in `app-host.js`; `handleUploadToApp` and the multipart handlers in
`orchestrator/files/uploads.ts`). A file up to 8 MiB goes in one request; a larger one in parts, up to 300
MiB. The app gets one `upload` event per file, all with the id the call returned, each with a new private
`key` of the form `up/<id>`. A cancelled picker gives one event with `ok: false`.

**Media by key.** The app does not read media bytes. It shows a private file with
`{"t":"img","a":{"media-key":"<key>"}}` (or `"t":"video"`). The shell asks the server for an address
(`handleAppMediaUrl` in `orchestrator/files/app-media.ts`), which needs the `files` grant. The address carries
a token for that app and key, is good for one hour, and serves the file from the app's private folder with range
requests.

**Daily count.** Checked before each `put`, `get`, `delete` and `list` (`handleFileOp`); successful ones
count. An upload adds to the count but is not refused by it. Not there: a media key reaches the private space
only. The private folder belongs to one install of the app (`lib/app-storage.ts`). It is removed when a deleted
app's 30 days in the trash are over (`pruneTrash`); shared files stay.

## bucket

```toml
[capabilities.bucket]
name = "music"               # the id of a bucket the owner registered; required
read = ["audio/", "index/"]  # empty or absent: the WHOLE bucket
write = ["index/state.json"] # empty or absent: NO writing
```

The two defaults differ. `handleBucketOp` (`orchestrator/integrations/bucket.ts`) lets a read through when
`read` is empty, and refuses every `put` when `write` is empty. An entry covers a key that equals it or starts
with it (`prefixAllowed`). Without `name` the table is ignored. An app names one bucket.

**Calls**, each returning a request id: `get(key)`, `listKeys(prefix)`, `put(key, content, contentType)`.

**Event.** `{"source":"bucket", id, op, ok, body, keys, items, key, prefix, error}`. A list gives `keys` and
`items` (`{key, lastModified, size, etag}`). **Limits.** Key 1024 characters. `get` and `put` bodies 262144
characters; a larger object is an error. A list is one page of at most 1000 keys, with no cursor.

**Media.** A large object is shown, not read: `{"t":"img"|"video","a":{"bucket-key":"<key>"}}`.
`handleBucketMediaUrl` (`orchestrator/integrations/bucket-media.ts`) checks the grant and the read prefixes
and gives an address good for one hour, with range requests. The checks run again when it is used.

The owner registers a bucket with a device signature. Its credentials stay in the vault; the server signs each
request. Not there: no delete, no second bucket, no daily count.

## player

Manifest: an empty `[capabilities.player]` table. The app puts a slot in its view,
`{"t":"audio","a":{"player":"main"}}` (or `"t":"video"`), and then calls, synchronously: `play(key)`,
`pause()`, `resume()`, `seek(seconds)`, `stop()`. Each fails with `no player slot mounted` when no slot is on
screen. `set-rate(rate)` (`set_rate` in Rust, `setRate` in JavaScript) sets the playback speed, 0.5 to 3.0 with
the pitch kept, and fails outside that range. It needs no slot, and the speed stays for every later `play`
until it is set again.

`play` turns the key into an address the same way a media node does. In `sdk.js`, a key that contains `/` is
asked for as a bucket key, any other as a private files key. So the bytes need the `bucket` or the `files`
grant; `player` alone plays nothing.

**Event.** `{"source":"player", event, key, position, duration, paused, rate, error}`, `event` being
`loadedmetadata`, `timeupdate` (at most one every 240 ms), `playing`, `paused`, `ended` or `error`. A `play`
the browser refuses arrives as `paused` with an `error`. Enforced in the frame only: the import exists only
with the grant. Not there: no access to the bytes, no volume call.

## connector

```toml
[capabilities.connector]
name = "github"                  # the id of a connector the owner registered
tools = ["list_issues", "get_*"] # empty or absent: every tool the owner allowed

[capabilities.connector.notion]  # one more table for each further connector
tools = ["search"]
```

`request(connector, op)` returns a request id. `op` is a JSON string of at most 65536 characters. The answer
arrives as `{"source":"connector", id, ok, result, error}`.

`handleConnectorOp` (`orchestrator/integrations/connectors.ts`) refuses a connector the app does not hold,
then looks the id up in three backends, in this order:

1. **An MCP server** (a tool server, run locally or reached over HTTP). `op` is
   `{"action":"call","tool":"<name>","args":{...}}`. The tool must be allowed by the owner's registration and
   by the app's `tools` (an entry is a name, or a prefix ending in `*`). The arguments are checked against the
   tool's schema (`handleMcpConnectorOp`). `result` is the tool's result. `{"action":"list"}` is accepted, but
   the tool list it produces is not passed on to the app.
2. **An HTTP API with OAuth**. `op` is `{"method","path","query","body","content_type"}`, the method GET when
   absent. The owner's registration lists the methods (GET only when it lists none) and paths allowed; a path
   with `..`, an encoded slash, a query or a full URL is refused (`safeConnectorPath`). `result` is
   `{status, body}`. A status outside 200 to 299 gives `ok: false` with `result` still set. The app's `tools`
   list is not applied here.
3. **A service of the OS** that declared this connector name. Same `op` and `result`; methods GET, POST, PUT,
   PATCH, DELETE; a response of at most 1 MiB; 110 seconds.

Tokens and connections stay on the server. A build is given the tool names, descriptions and argument schemas
of the connectors it uses (`connectorBlock` in `orchestrator/prompts/build/blocks.ts`): in its first prompt for
a connector the request names by id or the app already holds, when the OS has a list of its tools. A connector
the manifest holds that was not among them is looked up after the agent's first pass, its tools are listed with
a real call when the OS has no list yet, and the agent is sent back once with what the connector is and what it
offers, before anything is built (`orchestrator/build/connector-check.ts`). Not there: no daily
count, and no extra check for a call from a scheduled run.

## context

Manifest: an empty `[capabilities.context]` table. `get()` returns, synchronously, the text the owner approved
for this install of the app, or `""`: an app made again after a delete starts with none. The shell fetches it at launch and hands it over with the app's code. A stored text is
at most 8000 characters. A scheduled run gets `""`. Not sensitive: the owner's approval of the text is the
gate. Not there: no write, no access to the owner's memory.

## location

```toml
[capabilities.location]
precise = true     # absent: about 1 km
```

`request()` returns a request id. The answer arrives as
`{"source":"location", id, ok, lat, lon, accuracy, error}`, `accuracy` in metres.

The shell asks the browser (`hLocate` in `app-host.js`); the server takes no part. Without `precise`, `lat`
and `lon` are rounded to two decimals and `accuracy` is at least 1000. With it, the position is passed on as
the device gives it and high accuracy is asked for. The browser asks the owner too. The wait is at most 15
seconds, and a position up to 5 minutes old may be reused. A page that is not served securely gets an error,
as does a scheduled run. Not there: no tracking, no place names.

## schedule

```toml
[capabilities.schedule]
every = "15m"      # digits then s, m, h or d; "1h" when absent or unreadable
```

A declaration, not an import: the app gains no call. A sweep that runs every 60 seconds starts each scheduled
app whose interval has passed (`sweepScheduled` in `orchestrator/runtime/schedule-sweep.ts`).

**A run** (`runScheduled` in `orchestrator/runtime/app-runtime.mjs`, `orchestrator/runtime/sched-worker.mjs`)
loads the app on the server, calls `init`, then delivers one event with the server's local time:
`{"source":"schedule", epoch, h24, h12, minute, second, ampm, weekday, day, month, year}`. It ends when no
request is waiting, after 64 delivered results, or at the time limit: 30 seconds, or 180 for an app with `ai`
or `connector` (`PAI_SCHED_TIMEOUT_MS` replaces both). One run per app at a time, 2 in all
(`PAI_SCHED_CONCURRENT`).

**It may**, through the same handlers and limits as on screen, with the app's id taken from the run:

- read and write the same `storage` as the app on screen;
- `net` GET; any other method only with `background_write`;
- `ai`, `files` (`put`, `get`, `delete`, `listKeys`), `bucket`, `connector`, `data` commits;
- `notify`, which then reaches the owner's devices; `log` lines go to the activity feed.

**It may not**: draw (`render` and `present` do nothing), ask for a location, an upload or a photo (each
returns an error), or read a context text (it gets `""`). `scratch` starts empty. What isolates a run is
narrower than in the browser: see [security-claims.md](security-claims.md) §6.

## accepts

Manifest: `accepts = ["text", "image"]` under `[capabilities]`. A declaration, not an import. It lists the
kinds of dropped item the app takes; the shell offers a window as a drop target only for a kind it lists. The
drop arrives as `{"source":"drop", kind, ref, name, mime, url, text}`. An item is made draggable with a `drag`
attribute on a view node, a JSON string of at most 64 KiB; that needs no capability. See [share.md](share.md).

## Widening

`widenedScopes(prev, next)` names the capabilities a new version holds wider than the installed one. Any name
in its result means the owner must sign. It compares only capabilities both versions hold; a capability the
old version lacked is a gain, judged by `gainedSensitive`. Daily counts are compared after defaults (50 for
`ai`, 1000 for `net` and `files`). `data` is judged only when the caller passes the types other apps declared;
the build pipeline does (`foreignTypesOf`).

| Capability | Counts as wider |
|---|---|
| `net` | `open`, `write` or `background_write` newly true; `images` newly `"any"`; a host not covered by the old list (unless the old version was `open`); a higher daily count |
| `ai` | `tier` newly `"smart"`; a higher daily count |
| `files` | a type added to `shared.read` or `shared.write`; a higher daily count |
| `bucket` | another `name`; a `read` list that was not empty becoming empty, or gaining a prefix the old list does not cover; a `write` prefix the old list does not cover |
| `schedule` | a shorter `every` |
| `location` | `precise` newly true |
| `connector` | for a connector held before with a non-empty `tools` list: the list becoming empty, or gaining a tool the old list does not cover |
| `data` | a type that another app declared, added to `read`, `write` or `subscribe` |
| `storage`, `notify`, `canvas` | nothing: they are on or off |
| `scratch`, `player`, `context`, `accepts` | nothing, and gaining them needs no signature |

## What no capability gives

No manifest entry makes any of these possible. For the tests and the known gaps, see
[security-claims.md](security-claims.md) §1.

- **Reach the network itself.** The frame's policy is `default-src 'none'; connect-src 'none'` (`frameDoc`).
  The server makes requests for it, and only under a capability.
- **Reach a private address.** The address guard applies to every `net` request and every redirect, with
  `open = true` too.
- **Touch the shell's page or another app's frame.** The frame is sandboxed with scripts only, so it has an
  origin of its own.
- **Run script from its view.** The view is built from an allowlist; `on*` attributes are refused, and the
  view's CSS loses `@import` and every `url()` that is not inline data (`scrubCss`).
- **Hold a key, a token or a credential.** They are read from the vault on the server and added there. An app
  cannot set `authorization` or `cookie` on a request.
- **Read another app's storage or private files.** No call takes an app id: the shell sends the id of the
  manifest it loaded, and the server derives the private file prefix from it. This rests on the frame not
  being able to make requests; the server's routes themselves take the id from the request body.
- **Read or write a reserved data type, or delete a record for good.** An app can only archive.
- **Read the clipboard.** An app can only mark a control as "copy this text"; the shell copies on the owner's
  tap (`hCopy`).
- **Open a file picker or the camera without the owner's tap**, or see a picked file before the shell has
  signed and uploaded it.
- **Open another app.** A home tile can ask the shell to open its own app's window, on a tap (`hOpenApp`).
