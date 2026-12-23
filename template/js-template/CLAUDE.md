# pai:os JavaScript app — build reference (authoritative)

Everything you need to build or modify this app is in THIS directory + this file.
Do NOT read the OS source, run `git`, `ls`/`find` outside the worktree, or explore the
repo — this doc IS the contract. Build the feature on `src/app.js` and stop.

Edit ONLY: `src/app.js` (and other `.js` files under `src/`, see "More than one file"), `manifest.toml`,
`flows.json` (and `pictures.json`, below). On a MODIFY, `src/` already holds the working app — make the
SMALLEST diff (use Edit, don't rewrite it).

## The app module (`src/app.js`)
An ES module exporting TWO functions:
- `export function init() { ... }`   — once at startup: load state, render first view.
- `export function onEvent(eventJson) { ... }` — every event: parse, mutate state, re-render.

Imports (the `@0.1.0` suffix is REQUIRED), declare only what you use in `[capabilities]`:
```
import { present } from 'pai:os/view@0.1.0';        // present(docJsonString) -> draws UI (SYNC)
import { get, put } from 'pai:os/storage@0.1.0';    // get(key)->Uint8Array|undefined; put(key,bytes) (SYNC)
import { write } from 'pai:os/log@0.1.0';           // write('info'|'error', msg) (SYNC)
import { get as netGet } from 'pai:os/net@0.1.0';   // netGet(url)->request-id STRING now; result LATER via onEvent
import { request } from 'pai:os/connector@0.1.0';   // request(connId, opJson)->request-id; result via onEvent
import { ask } from 'pai:os/ai@0.1.0';              // ask(prompt)->request-id; result via onEvent
import { get as ctxGet } from 'pai:os/context@0.1.0'; // ctxGet()->string (SYNC)
import { request as locate } from 'pai:os/location@0.1.0'; // locate()->request-id; result via onEvent
import { requestUpload, requestPhoto } from 'pai:os/files@0.1.0'; // ->request-id; result via onEvent
import { query, get as dataGet, commit } from 'pai:os/data@0.1.0'; // SYNC; entities
```
view/storage/log/context/data are SYNCHRONOUS. net/connector/ai/files are ASYNC: they
return a request-id string NOW; the result arrives LATER in `onEvent`.

## More than one file (optional)
A small app is ONE file, `src/app.js`. When it grows large (many hundreds of lines), you may keep parts of it
in other files under `src/`, in subfolders if you like, and import them by relative path:
```js
import { simulate } from "./battle/simulate.js"; // the full name, ending in .js
import { CSS } from "./style.js";
```
- `src/app.js` stays the entry and must itself export `init` and `onEvent`.
- Only two things can be imported: your own `.js` files under `src/`, and `pai:os/<interface>@0.1.0`. No
  packages, no `import()`, no `require`, nothing outside `src/`.
- The OS joins the files into one when it builds: an error at run time names a line of that joined file, with
  a `// src/<file>.js` comment above each file's code.
- On a MODIFY, keep the files as they are and edit the one the change belongs in. Do not split or merge files
  unless the request is about that.

## View document + nodes
`present(JSON.stringify({ style: "<css>", root: <node> }))`.
Node: `{ t:"tag", c:"class", k:"key", s:"inline-style", a:{attr:val}, x:{event:"actionId"}, txt:"text", ch:[children] }`.
Only `t` is required. Use `txt` for a leaf, `ch` for children. Keep stable `k` keys on
list rows so input focus/caret survive re-render.
Allowed tags: div section header footer main nav ul ol li p span h1-h6 small strong b em
label table thead tbody tr th td button input textarea select option img svg (+ svg
children). `<input type>` is limited to: text number password email search tel url checkbox radio.
`<img>` src may be a `data:` URI OR an `https://` URL whose host you declared in
`[capabilities.net]` (e.g. an image CDN) — use the REAL image URL, don't fabricate a placeholder.

## Events (CRITICAL)
`onEvent` gets a JSON STRING. `const e = JSON.parse(eventJson);`
- VIEW events: `{ source:"view", action, key, values }`. Read `e.action` (NOT `e.action_id`).
  `values` = EVERY named input's current value, keyed by its `name` attr — collected on
  EVERY view event, so a Submit/click carries the live text of all inputs. Bind events with
  `x`: `{t:"button", txt:"Add", x:{click:"add"}}`. For per-item buttons encode the id in the
  action: `x:{click:"del:"+id}` then split in onEvent.
- ASYNC results (match by the request-id you saved): `{source:"net", id, status, body, error}`,
  `{source:"connector", id, ok, result, error}`, `{source:"ai", id, text, error}`,
  `{source:"data", event:"change"}` (re-query + re-render).

## Capability ops
- net: `netGet("https://host/...")` → onEvent `{source:"net", id, status, body}`. JSON.parse(body). Declare `[capabilities.net] hosts=[...]`.
- net, sending or own headers: `import { request as netRequest } from 'pai:os/net@0.1.0'` then
  `netRequest(JSON.stringify({method:"POST", url:"https://host/...", headers:{"X-Api-Version":"2"}, body: JSON.stringify(payload)}))`
  → the same onEvent. Any method but GET needs `write = true` under `[capabilities.net]`. Never put a key or an
  Authorization header in the code (the OS adds the host's key). Send only on the user's explicit action.
- connector (Gmail/GitHub/…): `request("<id>", JSON.stringify({method:"GET"|"POST", path:"...", query:"...", body:"..."}))` for HTTP; for MCP `{action:"call", tool, args}`. Result `{source:"connector", id, ok, result}`. The OS holds the token. Declare `[capabilities.connector] name="<id>"`. e.g. mark a Gmail message read: `request("gmail", JSON.stringify({method:"POST", path:"gmail/v1/users/me/messages/<id>/modify", body: JSON.stringify({removeLabelIds:["UNREAD"]})}))` — this PERSISTS server-side (reopening shows it read).
- location: `locate()` → `{source:"location", id, ok, lat, lon, accuracy, error}`; ~1 km unless `precise = true`. Handle `ok:false` (refused / no fix) with a manual way in. Declare `[capabilities.location]`.
- photo: `requestPhoto("...")` from a tapped button → `{source:"files", op:"upload", id, ok, key, name, mime}`; a phone opens the camera, a computer an image picker. Show it with `{t:"img", a:{"media-key":key}}`. Declare `[capabilities.files]`.
- ai: `ask(prompt)` → `{source:"ai", id, text}`. context: `ctxGet()` sync string.
- data (shared entities): `query(filterJson)`/`dataGet(id)`/`commit(opsJson)` all SYNC; ops = `[{"kind":"create","type":"note","data":{...}}]`. Declare `[capabilities.data] read/write/subscribe=["type"]`.
- storage (private UI state only, bytes): `put('k', new TextEncoder().encode(JSON.stringify(x)))`; `const b=get('k'); const x=b?JSON.parse(new TextDecoder().decode(b)):null`. Use `storage="own"`.

ROBUSTNESS: tag each async request with the state it was fired for and DISCARD a stale
response (user changed mode/filter before it arrived). Read per-item fields off the item
(`it.title ?? it.name`), never a global mode var. Render loading + error + empty states.

## Pictures the OS makes (`pictures.json`)
For anything that should be DRAWN (a character, an item, a scene), do not type SVG: list the pictures in
`pictures.json` next to `manifest.toml` and the OS makes them after the build passes (transparent PNG).
```
{"style":"<one sentence of art style, reused for every picture>",
 "pictures":[{"name":"knight","shows":"a knight, full body, facing right","frames":1},
             {"name":"knight-idle","shows":"the knight breathing in place","frames":4,"like":"knight"}]}
```
- `name`: lower-case letters, digits, dashes. `frames`: 1 (a square picture) or 2/4/8 (a sprite sheet, that
  many equal frames in one row).
- `like`: another picture in the list whose drawing it must match: another pose in the SAME style.
  `of`: another picture whose CHARACTER it shows in ANOTHER style, described in `shows` (a chibi fighter of
  a detailed portrait). One of the two, not both.
- A sheet costs the same as a single picture: a figure that stands on screen is a sheet (an idle loop).
- At most 64; each costs the owner money. A picture that exists is KEPT whatever you change in its entry;
  to have one drawn again add `"take": 2` to it (then 3…), only when the request asks for a new drawing.
  On a modify, leave existing entries as they are and only add.
- Show one: `{"t":"img","a":{"picture":"knight","alt":"knight"}}` (never an `src`). It does not exist while
  you work — the test run shows an empty box, so size the box in CSS. No capability, nothing in the manifest.
- Play a sheet of 4 frames: `.spr{width:96px;height:96px;overflow:hidden} .spr img{display:block;height:100%;
  width:400%;animation:spr .8s steps(4) infinite} @keyframes spr{to{transform:translateX(-100%)}}`.
- Give the animated node a key (`k`): a movement goes on across redraws. To replay a one-shot, change the key.


**The app's icon as a picture (only when asked for).** Every app has the line icon you put in `manifest.toml`
(`icon = "<svg …>"`); always write it. When the OWNER'S STANDING PREFERENCES (or this request) say that app
icons are pictures, ALSO ask for one: add `"icon": {"shows": "<what the icon shows, in a few words>"}` to
`pictures.json`, beside `"pictures"` (a file with only `"icon"` and `"style"` is fine). Take `"style"` from
the owner's words about icons when the file has no pictures of its own. `shows` is the app's subject (a paper
lantern, a steaming bowl), never its name as text. The OS draws it within the owner's picture budget and lays
it over the line icon; without budget the line icon stays. Do not ask for a picture icon otherwise.

## Interaction test (`flows.json`) — the build is GATED on it
Replayed in a REAL browser (Playwright). Shape: `{"flows":[{"name":"..","steps":[...]}]}`.
Step matching (EXACT semantics — write flows that pass):
- `{"fill":"text","placeholder":"<the input's placeholder>"}` — types into the input matched by
  that placeholder; without `placeholder`, the FIRST input/textarea. (So give inputs a placeholder.)
- `{"click":"<label>"}` — clicks the first element whose VISIBLE text CONTAINS `<label>` (substring, case-sensitive). Keep labels unambiguous.
- `{"expect":"<substr>"}` — the app's whole visible text must CONTAIN `<substr>`.
- `{"expectGone":"<substr>"}` — must NOT contain it.
- `{"wait":300}` / `{"ticks":N}` — pause ms / advance N one-second timer ticks (for timers).
Cover 2-4 key flows; one MUST add an item from the EMPTY state and `expect` it appears. If the
app uses net/connector, assert on static chrome (title/labels/controls) + a storage-backed
flow, NOT on specific live results (they may be slow/empty in the replay).

## manifest.toml
Keep `id`, `tier = "view"`, `lang = "js"`. Bump `version`. Declare ONLY the capabilities you
use. Do NOT add a `lib.rs` or any Rust — this is a JavaScript app.
