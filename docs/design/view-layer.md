> **Replaced on 2026-12-20 by a page of the same name, [`../view-layer.md`](../view-layer.md), written from the code. Kept as it was written; it is not a description of the code today.**
> Several statements in it are no longer true.
> What is true now: the reference pages listed in [`docs/README.md`](../README.md).

# View layer — freestyle app UI without giving up the WASM brain

Status: **spec / proposed** (not built). Supersedes the implicit assumption that
"freestyle UI ⇒ drop WASM for a web-app tier". It does not.

## 1. Why

Apps today all look the same because the only UI vocabulary is the **card tree**
(`ui.render`, 6 card kinds) and the shell draws every card with one stylesheet
(`host-web/js/renderer.js`). That is a low-code component system, not freestyle.

Two measurements reframe the problem (taken on `entity-shopping`, a
~1600-line medium sample app, since removed):

| step | time |
|---|---|
| cold `cargo component build --release` (deps + app from scratch) | **0.80 s** |
| warm incremental build | 0.44 s |
| `jco transpile` | 0.25 s |
| `host-test fuzz --n 100` | < 0.01 s |
| **whole deterministic pipeline** | **~1.3 s** |

So the "5-minute app" pain is **the LLM agent writing Rust**, not the toolchain.
That kills the only real argument for a JS web-app tier (speed) — both paths pay
the same LLM authoring cost. The inflexibility was never WASM; it was the thin
**view vocabulary**. The fix is to widen the view, keep the brain.

Design goal: **the app stays a WASM module (fuzzable, resource-limited, no
ambient capability); it emits a freestyle HTML/CSS view as validated data; a
trusted renderer sanitizes and draws it; interactions round-trip to the app via
the existing `on-event` loop. No app JavaScript ever runs.**

This keeps every property we care about — pre-install fuzzing, hard CPU/memory
limits, static capability checks, and closed network/exfil — while giving the UI
the freedom of a hand-written web page (see the "Nhịp" mock in the design note).

## 2. Where it sits

Rendering mode is chosen by the manifest `tier` field:

- `tier: "cards"` — today. App calls `ui.render(tree)`; **shell** draws cards
  via `renderer.js`. Unchanged.
- `tier: "view"` — new. App calls `view.present(doc)`; the **app's own iframe**
  becomes the visible tile and a trusted in-iframe renderer draws the view.
- `tier: "canvas"` — today. Games via `canvas.present(scene)`. Unchanged.

New apps default to `view`. Cards and canvas keep working untouched — this is
additive.

**The one architectural change:** for `view`, the app iframe stops being an
invisible compute host and becomes the **visible tile**; the view renders
*inside* it. This is deliberate and is the heart of the security story (§6).

## 3. Contract (WIT + manifest + registry)

Mirror `ui`/`canvas` exactly — the app *pushes* a view, the host *delivers*
input. Add to `contracts/wit/world.wit`:

```wit
/// Freestyle UI (tier "view"). The app pushes one view document at a time as a
/// validated node tree + scoped stylesheet; a trusted renderer sanitizes it and
/// draws it inside the app's own sandboxed iframe. The app still only emits data
/// — it never runs JS, touches the DOM, or reaches the network. Pointer/input
/// arrives via `on-event`, same as cards. Requires no capability (like `ui`);
/// selected by `tier = "view"` in the manifest.
interface view {
  /// Present one view. `doc` is JSON {style?, root} per view.schema.json.
  /// Limit: 262144 bytes (256 KiB). Over the limit -> Err, host stays up.
  present: func(doc: string) -> result<_, string>;
}
```

and `import view;` to `world app`. `on-event` is reused as-is.

Registry (`orchestrator/runtime/capabilities.mjs`) — the boilerplate refactor pays off
here; adding the interface to the import whitelist is **one line**:

```js
{ name: "view", import: "pai:os/view@0.1.0", always: true },
```

`always: true` because, like `ui`/`log`, it is ungated — it exposes no resource,
only a richer way to draw. Capabilities (data/ai/net/…) are unchanged and
orthogonal: a view-tier app still imports and is signed for exactly the
resources it uses.

Manifest schema (`contracts/schema/manifest.schema.json`): add `"view"` to the
`tier` enum.

## 4. The view document

A view is **JSON**, not an HTML string. We *construct* DOM from an allowlisted
node tree — we never parse or `innerHTML` an app-provided string. That removes a
whole class of parser-differential / mutation-XSS bugs: anything not in the
allowlist cannot be expressed, so there is nothing to "sanitize away" from a
string.

```jsonc
// view document
{
  "style": "<scoped CSS text>",   // optional; see §7 for the CSS allowlist
  "root": <node>
}

// node — compact keys to stay inside the 256 KiB budget
{
  "t":   "div",                   // tag (allowlist §7); required
  "c":   "hero big",              // class string (optional)
  "k":   "sess-3",                // stable key for reconcile (optional)
  "s":   "height:58%",            // inline style, per-declaration sanitized (optional)
  "a":   { "role": "list", "aria-label": "Buổi tập" },  // extra allowed attrs
  "x":   { "click": "toggle:3" }, // action bindings -> fire on-event (optional)
  "txt": "4",                     // text content for a leaf, OR
  "ch":  [ <node>, ... ]          // children (mutually exclusive with txt)
}
```

Example — one weekly bar from the "Nhịp" mock, as a node:

```jsonc
{ "t": "div", "c": "bar today", "ch": [
  { "t": "div", "c": "col", "s": "height:95%" },
  { "t": "div", "c": "d", "txt": "T6" }
]}
```

Text is always set via `txt` / text nodes (never via markup), so a value like
`"<script>"` becomes the literal five characters, never an element.

## 5. Rendering pipeline (in the app iframe, trusted SDK)

Rendering moves into the SDK (`host-web/js/sdk.js` + a new `view-render.js`),
which already runs inside the app's sandboxed iframe. For a `view.present(doc)`
call:

1. **Decode** the JSON. Enforce caps: total ≤ 256 KiB, node count ≤ 5000, tree
   depth ≤ 64 (§9). Violation → drop the frame, render an error strip, keep the
   app alive (never throw into the host).
2. **Validate** `root` against `view.schema.json` (tag enum, node shape).
3. **Build DOM** by walking the tree with `document.createElement` +
   `setAttribute`, pulling only allowlisted tags/attrs (§7). Unknown tag → the
   node is skipped (children kept, like an unwrap); unknown attr → dropped.
   `img.src` must be a `data:` URI. **Never `innerHTML`; never set an `on*`
   attribute** (they are not in the allowlist, so the constructor cannot emit
   them).
4. **Sanitize + inject CSS** (`doc.style`) as a single `<style>` in the iframe
   (§7). The iframe document is the app's own, so the stylesheet is naturally
   scoped — no prefixing, no shadow DOM needed.
5. **Swap** the iframe `<body>` content for the new tree, reconciling by `k`
   (§8) to preserve input focus/scroll.
6. **Wire actions** (§8): host code attaches listeners for `x` bindings and
   tracks named inputs. The app contributes no listeners.

The shell (`sandbox.js`) change is small: for `tier: "view"`, show the iframe as
the tile (drop `aria-hidden`, size it to the tile) instead of routing a
`render` message to `renderer.js`.

## 6. Isolation & trust model

This is the crux, and why view renders **in the iframe, not the shell**.

- Cards render in the **shell (parent origin)**. That is safe only because the
  card tree is a tiny validated schema drawn by trusted `renderer.js`. Free
  HTML/CSS in the parent origin would mean a sanitizer bug = full OS compromise.
  Unacceptable.
- The view renders in the **app's existing iframe**, which is already the hard
  boundary: `sandbox="allow-scripts"` + **opaque origin** (no `allow-same-origin`)
  + CSP `default-src 'none'; connect-src 'none'` + WebRTC stripped
  (`sandbox.js` `FRAME_DOC`). So:
  - **No network / no exfil from the view.** `default-src 'none'` already blocks
    fetch/XHR/WS *and* img/font/css fetches. We add exactly `img-src data:` so
    inline images work; still no `http(s)` destination anywhere. The only egress
    in the whole system remains the host-gated `net`/`ai` capabilities.
  - **No parent access, no other app.** Opaque origin + no `allow-same-origin`.
  - **Blast radius of a sanitizer bug = the app's own iframe** — i.e. the zone
    that was already untrusted. Even if a crafted view slipped a script past the
    allowlist, it runs network-less, parent-less, origin-isolated. It cannot
    reach data except through the same capability bridge the WASM brain uses, and
    an app not granted `net`/`data` has nowhere to send anything.

So two layers, each load-bearing:
1. **The iframe sandbox + CSP** is the *security* boundary (network, origin,
   escape). Unchanged from today.
2. **The allowlist constructor** keeps the app *declarative* (no JS, no DOM
   escape hatch), which preserves the WASM-brain guarantees (fuzzable,
   resource-limited) and keeps a sanitizer bug from mattering.

Note this makes a freestyle view **better-positioned than a card tree**: the
view lives in the opaque iframe; cards live in the parent. The trust-critical
new code is just `view-render.js` (the constructor) + the CSS sanitizer — small,
audited, fuzzed.

## 7. Allowlists (the trust-critical core)

Principle: **construct, don't parse**; allowlist, never denylist.

### Tags
- Structure/text: `div section header footer main nav aside article figure
  figcaption ul ol li p span h1 h2 h3 h4 h5 h6 small strong b em i u s code pre
  blockquote hr br label`
- Table: `table thead tbody tfoot tr th td caption`
- Form: `button input textarea select option` (interaction via §8 only)
- Media: `img` (`src` must be `data:`), plus a **tight SVG subset** for
  charts/icons: `svg g path circle ellipse rect line polyline polygon text` —
  geometry/`fill`/`stroke` attrs only.
- **Never:** `script iframe object embed link meta base style template slot
  canvas audio video form a applet frame frameset noscript` and any unknown tag.
  (`style` as a *tag* is rejected; CSS arrives only via `doc.style`. `a`/external
  nav and `audio`/`video` are deferred to §11.)
- **SVG hard-blocks:** `foreignObject script use` and any `href`/`xlink:href`.

### Attributes
- Global: `class id title role hidden dir lang tabindex` + `aria-*` + `data-*`
  (data-* used for keys/actions; never reflected into script).
- Inline style: `s` field only, each declaration run through the CSS sanitizer.
- `img`: `alt width height` (+ `src` = `data:` only).
- Form controls: `type` (one of `text number password email search tel url
  checkbox radio`), `name value placeholder checked disabled readonly min max
  step maxlength inputmode autocomplete rows cols`; `option`: `value selected`.
- SVG: `viewBox d cx cy r rx ry x y x1 y1 x2 y2 width height points fill stroke
  stroke-width stroke-linecap transform opacity` (no `href`).
- **Dropped always:** every `on*` handler, `style` as a raw attribute string
  outside the sanitizer, `srcset`, `formaction`, `xlink:*`, any unknown attr.

### CSS (both `doc.style` and inline `s`)
- **Properties — allow the visual set:** box/layout (`display flex* grid* gap
  place-* justify-* align-* order position inset top right bottom left float
  clear box-sizing overflow* z-index width height min-* max-* margin* padding*
  aspect-ratio`), typography (`font* line-height letter-spacing word-spacing
  text-* white-space color text-decoration* font-variant* vertical-align
  list-style*`), paint (`background* border* border-radius box-shadow outline*
  opacity filter backdrop-filter transform transition animation cursor
  visibility`), generated content (`content`).
- **Values — block everywhere:** `url(...)` except a `data:` argument;
  `expression(...)`, `javascript:`, `-moz-binding`, `behavior`, `-o-link`, and
  any `//` or `http(s):` token. `content` may not carry `url()`.
- **At-rules:** allow `@media @supports @keyframes @font-face`(only `data:` src);
  **block** `@import @namespace @document` and anything fetching.
- **Selectors:** type/class/id/attribute/combinators/pseudo-classes
  (`:hover :focus :nth-* :not …`)/pseudo-elements (`::before ::after`). `:host`
  is irrelevant (no shadow DOM); `position: fixed` is fine — the iframe clips it.

The CSS sanitizer parses declaration-by-declaration against the property
allowlist and the value rules; anything unrecognized is dropped, not passed
through. This is the second trust-critical component after the node constructor.

## 8. Interaction model (no app JS)

Identical in spirit to the card event loop; generalized to arbitrary nodes.

- A node binds an action with `"x": { "click": "<action>" }` (later: `change`,
  `submit`, `input`). The renderer (host code) attaches the listener.
- On fire, the renderer **gathers state**: it reads every named control
  (`input/textarea/select` with `name`) in the current view into a
  `{ name: value }` map, then delivers to the WASM app via the existing export:

  ```
  on-event(JSON { "source": "view", "action": "<action>",
                  "values": { … }, "key": "<node k, if any>" })
  ```
- The app updates internal state and calls `view.present(doc)` with the next
  view. The renderer reconciles by `k` so focused inputs and scroll survive the
  swap.
- **Live typing** (search-as-you-type) is opt-in per control via a `"live":true`
  attr → debounced `input` events; default is action-on-submit to keep
  round-trips cheap.

The app never registers a listener, never reads the DOM — it declares intent and
recomputes. The host owns all executable glue.

### Copy (the app has no clipboard)

A copy control is declared, like everything else:

- `"a": { "copy": "<text>" }` — tapping the node copies that text.
- `"a": { "copy-from": "<input name>" }` — tapping copies what that field holds
  at the moment of the tap (text the app has not been told about yet).

The SDK posts the text to the shell, which owns the clipboard (the opaque frame
has none), copies, and shows its own notice. The shell copies only while the
owner's tap is still fresh, so a frame cannot overwrite the clipboard on its
own. The tapped node carries `data-copied` for a moment (a CSS hook). One tap
copies at most 100,000 characters. There is no read: an app cannot see what is
on the clipboard. The interactive probe reports a control labelled as copy that
carries neither attribute (`explore.deadCopy`, a soft finding).

### Open the app from its home tile

A home tile cannot open a window, so it declares where a tap leads:

- `"a": { "open-app": "<item>" }` — tapping the node opens this app's own
  window. `<item>` is a string the app chooses (at most 2,000 characters);
  `""` just opens the app.

The SDK binds the attribute only in a tile and posts the item to the shell. The
shell opens the window, or brings it forward when it is already open, and with
a non-empty item sends the window `{"source":"open","item":"<item>"}` after its
`env` event. The app shows that item. The tile and the window are two separate
runs of the app: they share no memory, they may hold different lists, and a
storage write made at the tap is not seen by a window that is already open. So
the item carries what the window needs to show it at once (a small JSON record,
not a bare id). The shell acts only while the owner's tap
is still fresh, and opens only the tile's own app: a tile cannot open another
app or open windows on its own. A tile that declares `expand` is covered by the
expand layer, which takes the tap, so the two do not combine. In `agent-try` a
click on such a node reports that the OS opens the app; the window side is
tested by firing the `env` and `open` events.

## 9. Limits (contract; checked on both sides → Err, never crash)

- view document ≤ **262144 bytes** (256 KiB), same as `ui.render`.
- node count ≤ **5000**, tree depth ≤ **64**.
- each `data:` image ≤ **256 KiB**, ≤ **16** images per view (memory guard).
- `doc.style` ≤ **65536 bytes**.
- Over any limit → the frame is dropped, an error strip is shown, the app keeps
  running (audit lesson F2: boundary violations return `Err`, never fault the
  host).

## 10. Fuzzing — property #2 preserved and extended

The WASM brain is still fuzzable, so the pre-install safety net stays. Add a
host-test fuzz target for `tier: "view"`:

- drive the app with random `on-event` inputs;
- after each, assert `view.present`'s `doc` **decodes, is within limits, and
  validates against `view.schema.json`** (tags ∈ allowlist, node shape, no
  disallowed attrs);
- assert the renderer's sanitizer, run over the fuzzed output, **never yields a
  disallowed tag/attr and never throws**.

A view app that can emit a malformed or oversized view is caught before publish,
exactly as a trapping card app is today.

## 11. v1 scope & deferred

**In v1:** the node tree + scoped CSS, the allowlists above, the action loop,
reconcile-by-key, `data:` images, the SVG subset, fuzzing.

**Deferred (each is a later, explicit step):**
- External links / navigation — via a host-mediated "open url" with owner
  confirm, not raw `<a href>`.
- `audio`/`video` — behind a future media capability.
- A built-in `os-*` class library so a view app can *opt into* native-looking
  cards, and so the card tier can eventually be re-expressed as views.
- Patch/delta views (app sends diffs instead of full trees) — optimization.
- Raw HTML-string input — intentionally never; the node tree is the contract.

## 12. Build checklist (files)

1. `contracts/wit/world.wit` — add `interface view` + `import view`.
2. `contracts/schema/view.schema.json` — node tree + limits (new).
3. `contracts/schema/manifest.schema.json` — add `"view"` to `tier`.
4. `orchestrator/runtime/capabilities.mjs` — one registry line (`view`, `always`).
5. `host-web/js/sdk.js` + `host-web/js/view-render.js` — the trusted renderer +
   node constructor + CSS sanitizer (new; the trust-critical code).
6. `host-web/js/sandbox.js` — `FRAME_DOC` CSP gains `img-src data:`; for
   `tier:"view"` show the iframe as the tile.
7. `host-test/src/host.rs` — `view::present` impl + a fuzz target (§10).
8. `orchestrator/build/builder.mjs` — teach the agent the view vocabulary (emit a
   node tree + CSS, interactions via `x`/`name`, no JS) for `tier:"view"`.
9. `template/view-*` — one freestyle reference app (e.g. the "Nhịp" mock) to
   anchor the look and exercise the path end-to-end.

The security boundary (iframe sandbox + CSP), the capability model, the signing
flow, and the WASM resource limits are **unchanged**. The only new trust-critical
surface is the renderer/sanitizer in step 5, and it is small, allowlist-based,
and fuzzed.
