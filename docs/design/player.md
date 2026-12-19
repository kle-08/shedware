> **Design note, first written 2026-11-27. Kept as it was written; it is not a description of the code today.**
> Built almost as written.
> What is true now: the reference pages listed in [`docs/README.md`](../README.md).

# Capability: `player` — app-controlled media playback (audio/video)

## Goal
Give an app REAL control over media playback + playback EVENTS, so it can build its own player UI (custom
play/pause/scrubber styled as view nodes), show true progress, and persist the true position. Today an app
can only drop a raw `<video controls>` media node: it CANNOT read or control that element (no position, no
play/pause/seek, no end event). That forced the audio-library app into a fake tick-counter + the browser's
native control bar (inconsistent white/dark chrome, no real sync). `player` is the primitive that fixes
that class — it serves ANY media app (music, audiobook, podcast, video), not one app.

## Key architectural insight (why this is small, not a foundation rework)
`sdk.js` runs INSIDE the app's sandboxed iframe, in the SAME process as the WASM app. So player control +
events are **in-iframe, no parent round-trip**:
- Control: `player::play()` → sdk.js calls `videoEl.play()` directly (synchronous — unlike net/bucket which
  must go to the parent and return async).
- Events: sdk.js adds `timeupdate`/`ended`/… listeners on the element → calls `app.onEvent({source:"player"…})`
  directly (same mechanism as the timer tick already pushes events to apps).
- Only the media BYTES involve the parent (the streaming URL), and that path already works (media-key /
  bucket-key → minted `/…/media` URL, media-src CSP fixed, safeKey relaxed — all done).

So `player` is almost entirely: a WIT interface + sdk.js wiring + a capabilities.mjs entry. No new parent
plumbing, no foundation change.

## Non-goals
- Not a new streaming/bytes path — reuse the existing media-key + bucket-key resolution (the element's `src`
  is still a minted OS media URL).
- Not a replacement for the render-only media node (`<img>`/`<video controls>` stay for the simple case).
- Not sensitive → NO owner device-sign (playback is benign; byte access is already gated by the bucket/files
  cap that provides the key).

## Model: one managed player element per app
- The app emits a **player slot** node where the managed media element should mount (so the app places it
  visually): `{"t":"video","a":{"player":"main"}}` (the `player` attr marks it as the cap-managed element;
  value = a slot id, usually "main"). For AUDIO, the app styles the slot hidden/tiny and draws its own UI;
  for VIDEO, the slot shows the picture. No `controls` attr → the app provides controls via the cap.
- sdk.js, when the app has the `player` cap and renders a node with `a.player`, treats that `<video>` as the
  cap-managed element: it does NOT auto-set a src from a media-key; instead the app drives it via the cap.
  (Reuse the media-element REUSE keying so the element persists across re-renders — keyed by the `player`
  slot id, so switching tracks keeps one element.)

## App-facing WIT interface `pai:os/player`
Add to `contracts/wit/world.wit` + the world import. SYNCHRONOUS (in-iframe), unlike net/bucket:
```
interface player {
  /// Load + start playing the media at `key` (a files media-key OR a bucket-key the app already has access
  /// to via its files/bucket cap). Resolves the key to the OS media URL and plays. Returns Err if no cap
  /// provides the key or no player slot is mounted.
  play: func(key: string) -> result<_, string>;
  pause: func() -> result<_, string>;
  resume: func() -> result<_, string>;
  seek: func(seconds: f64) -> result<_, string>;
  stop: func() -> result<_, string>;   // pause + clear src
}
```
`play(key)`: the key format is the SAME as a media node — a plain media-key (app's private file) or a
bucket-key (e.g. `audio/<id>.m4a`). sdk.js resolves it through the existing resolver (so bucket
streaming + CSP just work), sets the managed element's `src`, and calls `.play()`.

## Events → the app (via on_event, like the timer tick)
sdk.js attaches listeners on the managed element and forwards to `app.onEvent`:
```
{"source":"player","event":"timeupdate","position":<sec>,"duration":<sec>,"paused":<bool>,"key":"<current>"}
{"source":"player","event":"ended","key":"<current>"}
{"source":"player","event":"playing" | "paused" | "loadedmetadata" | "error","key":"<current>","error":"<msg?>"}
```
- `timeupdate` fires ~4×/sec (native). The app re-renders its scrubber/time from `position`/`duration`, and
  can persist the true `position_s` to state (fixes the audio-library sync — real position, no fake counter).
- `ended` → the app advances to the next track (audiobook chapter auto-advance, playlist).
- Throttle timeupdate in sdk.js if needed (e.g. coalesce to ~2–4/sec) so re-render isn't excessive.

## sdk.js wiring (the bulk of the work, all in-iframe)
1. When `caps.player`, add `imports["pai:os/player"]` with play/pause/resume/seek/stop. These operate on the
   current managed element (found by the `player` slot). `play(key)` resolves the key via the existing
   media-url resolver (media-key → onMediaUrl; bucket-key → onBucketUrl), sets `el.src`, `el.play()`.
2. In the view renderer, when a `<video>`/`<audio>` node has `a.player`, register it as the managed element
   (keyed by slot id via the existing media-element reuse so it survives re-render) and DON'T auto-src it.
3. Attach once: `timeupdate`/`ended`/`playing`/`pause`/`loadedmetadata`/`error` → `app.onEvent({source:"player",…})`.
   (Use the existing `_viewClear` hook so listeners are cleaned on element reuse.)
4. `<audio>` tag: ADD `audio` to the view-tag allowlist (VIEW_TAGS) + its media handling (currently only
   img/video). Audio apps can then use a hidden `<audio a.player>` + custom UI. (Or keep using `<video>`
   for audio — but `<audio>` is cleaner; decide + allowlist it.)

## capabilities.mjs
- Add `{ name: "player", import: "pai:os/player@0.1.0", sensitive: false, granted: (c) => !!c.player }`.
- `parseManifestCaps`: `[capabilities.player]` → `player = true` (a plain declaration; no sub-fields needed).
- NOT sensitive → no owner-sign; it only CONTROLS an element whose bytes are already cap-gated.

## builder.mjs / master.mjs awareness
- Tell the agent: a media app should declare `[capabilities.player]`, emit a player-slot node
  `{"t":"video","a":{"player":"main"}}` (hide it for audio-only), and build its OWN controls (play/pause/
  scrubber) that call `player::play(key)/pause()/seek()` and re-render from `on_event {source:"player"}`
  (position/duration/ended). Save real `position_s` from `timeupdate`. DO NOT use a `<video controls>` +
  fake counter.
- master: a "music/audiobook/video player" app is a `create_app` with `[capabilities.player]` (+ the
  bucket/files cap that holds the media).

## Testing
- `orchestrator/tests/player-test.mjs` (or extend playtest): a JS-fixture app that declares player, emits a slot,
  calls `player::play("k")`, and asserts it receives `on_event {source:"player", event:"timeupdate"…}`.
  Extend `playtest-worker.mjs` + `playtest.mjs` so the headless harness MOCKS the player: when the app calls
  `player::play`, synthesize `loadedmetadata` + a few `timeupdate` events (virtual-clock driven) + `ended` →
  so a player app's flow can be verified deterministically (mirrors how net/ai/files/bucket are mocked).
  This is the leg-1/3 extension noted in the backlog.
- A real-browser smoke (playwright, host-web/e2e): open a player app, call play, assert the managed `<video>`
  gets a src + `readyState`/`timeupdate` advance. NOTE from hard-won experience: **headless chromium media
  decode is unreliable (AAC)** — assert the element loads + events fire, NOT that audio is audible; real
  playback is confirmed in a real browser.
- Keep all existing suites green.

## Build order
1. WIT `pai:os/player` interface + world import.
2. `capabilities.mjs` (cap entry + parse) + builder/master awareness.
3. sdk.js: the player import (control) + managed-element registration + event forwarding + `<audio>` allowlist.
4. playtest mock for player (worker + driver) + player-test.mjs.
5. (optional) a tiny demo + the real-browser smoke.
6. Then a modify_app on audio-library to USE the player cap (custom UI, real progress, kill the fake counter).

## Constraints (same discipline as external-bucket)
- This is a CORE change (WIT + sdk.js + capabilities). Build in an ISOLATED worktree; do NOT edit the live
  tree. The build agent must NOT touch files outside its worktree.
- sdk.js + sandbox.js are PRECACHED by the service worker → after merging, BUMP `host-web/sw.js` CACHE
  version or clients serve stale (this session's lesson).
- Do NOT loosen any signing/capability gate. Node 22 (the version `nvm` installs);
  run suites with `~/.cargo/bin` and that Node's `bin` on PATH.
