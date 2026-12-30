# The view: how an app draws its UI

What a view app sends to the screen, how the frame turns it into a page, what comes back to the app, and what
is not enforced (section 11). Terms are those of [app-runtime.md](app-runtime.md): the **frame** is the
sandboxed `<iframe>` of one running app, the **SDK** is `host-web/js/sdk.js`, which runs inside that frame,
and the **shell** is the page around it. Section 6 of app-runtime.md describes the frame itself (its content
policy, the start sequence, every message); this page does not repeat it.

An app draws in one of two ways. A **view app** (manifest `tier = "view"`, the default for a new app) sends a
**view document**, a JSON tree of HTML-like nodes plus a stylesheet, and the SDK builds the page from it
inside the app's own frame. A **canvas app** sends a list of draw operations that the shell paints on a
`<canvas>` (section 8). A `cards` app sends a card tree that the shell draws itself (`renderTree` in
`host-web/js/renderer.js`); cards are not covered here.

## 1. The interface and the document

`contracts/wit/world.wit` defines:

```wit
interface view {
  present: func(doc: string) -> result<_, string>;
}
```

Every app gets `pai:os/view`, whatever its capabilities: the SDK's import table always holds it, next to
`ui` and `log`. Only in a `view` app is the frame visible (`launchApp` in `host-web/js/sandbox.js` gives the
iframe the class `view` and mounts it in the window); a `cards` app that calls `present` draws into a hidden
frame.

`doc` is a JSON object with two fields:

| Field | Type | Meaning |
| --- | --- | --- |
| `style` | string, optional | A stylesheet for the whole frame |
| `root` | node | The page |

A node:

| Key | Type | Meaning |
| --- | --- | --- |
| `t` | string, required | The tag. Must be in the allowlist (section 3); otherwise the node and its children are dropped |
| `c` | string | The `class` attribute |
| `k` | string | A key that names the node across redraws: it comes back with the node's actions and is how an animation or a scroll position finds the same node again (section 2) |
| `s` | string | Inline style, scrubbed like `style` (section 3) |
| `a` | object of strings | Attributes, filtered by the allowlist, plus the special attributes of section 3. A value that is not a string is skipped |
| `x` | object of strings | Actions: `click`, `change`, `submit` or `input`, mapped to an action string the app receives (section 4) |
| `txt` | string | Text of a leaf, always set as a text node, never parsed as markup |
| `ch` | array of nodes | Children. When `ch` is an array, `txt` is ignored |

A small document:

```json
{ "style": ".n{font-size:48px}",
  "root": { "t": "div", "ch": [
    { "t": "p", "c": "n", "txt": "4" },
    { "t": "input", "a": { "name": "note", "placeholder": "Note" } },
    { "t": "button", "x": { "click": "add" }, "txt": "Add" } ] } }
```

**The schema.** `contracts/schema/view.schema.json` describes the same shape. It allows no other field on a
document or a node, lists the same 60 tags as the SDK, and adds length bounds the SDK does not have: `style`
65536 characters, `c` 2048, `k` 256, `s` 4096, `txt` 65536. `orchestrator/tests/wit-parity-test.mjs` checks
that its tag list and the SDK's `VIEW_TAGS` are the same (run for this page: 7/7). Who checks a document
against the schema:

| Where | What is checked |
| --- | --- |
| `host-test` fuzz, Rust apps (`host-test/src/host.rs`, `view::Host::present`) | Every document the app presents during 100 fuzzed events: at most 262144 bytes, valid JSON, valid against the schema. A failure is a `schema_error` or `limit_error` fault and fails the build |
| Smoke run, JavaScript apps (`fuzzJsPackage` in `orchestrator/build/toolchain.ts`) | Only that the last view presented parses and its `root` (or the document itself) has a string `t`. The schema is not applied |
| The browser (`sdk.js`) | Not the schema: the size, the JSON, then the allowlists and limits of section 3. What does not pass is dropped, not refused |
| `make schema` (`tools/validate-examples.mjs`) | The examples under `contracts/examples/view/` |

## 2. When the view is drawn

The app draws only when it calls `present`, and it runs only inside `init` and `onEvent` (app-runtime.md
section 2). So a view changes when an event reaches the app and the app presents again. The events that can
cause a redraw:

| Event `source` | When |
| --- | --- |
| `env` | Once after `init`: `{source:"env", widget}`, and in a tile also `size`, `w`, `h` (section 7) |
| `view` | The owner used a control that has an action (section 4) |
| `timer` | A tile, every second and once after launch (`widgetTick` in `host-web/js/widgets.js`). A window only when its manifest has `tick: true` (`appTick`). The fields are in app-runtime.md section 7 |
| `player` | The managed media element changed: `loadedmetadata`, `timeupdate` (at most one per 240 ms), `playing`, `paused`, `ended`, `error` |
| `data` | The shell sent fresh shared data (`data-refresh`) |
| `net`, `ai`, `files`, `bucket`, `connector`, `location` | The answer to a request the app made |
| `open`, `drop` | A tile asked the window to open at an item; something was dropped on the window |

`present` in `sdk.js` (the `pai:os/view` entry of the import table built by `start`) does, in order:

1. Converts `doc` to a string and refuses it when longer than 262144 characters (`TREE_MAX`):
   `{tag:"err", val:"view too large: …"}`, which a JavaScript app sees as a thrown error.
2. Skips the call when the string is the same as the last one presented (`lastDoc`): an idle clock or a
   paused game that presents the same document every tick costs nothing.
3. Parses it. Bad JSON returns `bad view json`.
4. Hands it to `renderParsedDoc`, which first asks the shell for the address of every media node (section 5)
   and waits for the answers, then calls `renderView`. While a pointer is held down in the frame, the draw is
   kept and applied after the release, on the next animation frame, so the pressed element still gets its
   click; a draw that arrives with no pointer down replaces any kept one.
5. If building the page throws (too many nodes, too deep), the body is replaced by a red line
   `View error: <message>`. The app is not told; `present` has already returned.

`renderView` replaces the whole body (`document.body.replaceChildren`): there is no diffing, and an app always
sends the complete page. Four things are carried across:

- **Media elements.** An `<img>` or `<video>` with a `media-key`, an `<img>` with a `picture`, and a player
  slot are kept in `mediaElCache` and moved into the new page instead of being made again, so they are not
  fetched or decoded again. The second and later uses of one key in the same page each get an element of
  their own (`MEDIA_NTH`). An element whose key is no longer in the page is dropped from the cache.
- **The field that has the keys.** A text field or text area with a `name` that has the focus is not rebuilt: the
  same element stays on the page, with its ancestors, while everything around them is replaced by the new tree, and
  each of them takes the new node's attributes and listeners (`keepField`). A rebuilt field cut an input method's
  composition off at every letter ("tiếng" came out as "ttitietiê…", issue #204). What the field holds stays the
  app's to say, as when it was rebuilt: a tree that names another text than the field shows is written into it (an
  app that empties the field after a submit, one that formats what is typed), the caret left where it was; in the
  middle of a composition it is written at the composition's end. This needs the new tree to have the field at the
  same place: the same tags and keys (`k`) from the root down, none of them a copy control or something to drag.
  When it has not, the page is rebuilt and the field with the same `name` gets the focus and the caret back; in
  the middle of a composition that redraw waits for the composition's end, then goes the way every redraw does.
  Any other element that had the focus is found again by its `name`. `change` comes as in any page: once, when the owner is done with the field (Enter, or the field loses the
  keys), not while they type. (Rebuilt at each letter, an edited field taken off the page made the browser send
  `change` at most letters, and none on leaving.) A redraw that comes while the owner leaves a field (its `change`: a Tab, a press or a tap on a button) waits
  until the keys have arrived or the press is done, 350 ms at most, so the control they go to is not rebuilt under
  them; a control with no name that has the focus is found again by its place after a rebuild. A `change` also ends
  the waiting for a composition's end (a phone keyboard's Enter key may leave its word open). A movement a kept
  element has played, and still has, stays remembered, so the next rebuild does not play it again. `e2e/ime-input-test`.
- **Scroll.** Every scrolled box is recorded before the rebuild (`takeScrolls`) and restored after it
  (`keepScrolls`) on the box at the same place (by key, or by position, tag and class), but only when it
  still holds the same kinds of children. A list that grew a row keeps its place; another screen drawn in the
  same container starts at its top.
- **CSS animations.** `takeMovements` and `keepMovements` restore each animation's time. A keyed node keeps
  the time of an animation of the same name; a node without a key is matched by its place, tag, class,
  inline style and own text; an endless loop keeps its place in the loop; a one-shot that already ended
  before the redraw is put at its end instead of playing again. A CSS transition cannot run across a redraw
  (the element is new), and an animation on a node whose key changed starts again.

`host-web/e2e/view-app-test.mjs` checks these four in a real browser, with a Rust fixture app and a
JavaScript one (run for this page: 51/51).

## 3. From document to DOM

`buildViewNode` builds each node with `document.createElement` (or `createElementNS` inside an `<svg>`),
sets attributes one by one with `setAttribute`, and text with `createTextNode`. It never assigns HTML text and
never sets an attribute whose name starts with `on`.

**Tags** (`VIEW_TAGS`, compared in lower case):

| Group | Tags |
| --- | --- |
| Structure and text | `div section header footer main nav aside article figure figcaption ul ol li p span h1`–`h6 small strong b em i u s code pre blockquote hr br label` |
| Table | `table thead tbody tfoot tr th td caption` |
| Controls | `button input textarea select option` |
| Media | `img video audio` |
| SVG | `svg g path circle ellipse rect line polyline polygon text` |

There is no `a`, `form`, `script`, `style`, `iframe`, `object`, `embed`, `canvas` or `foreignObject`. A node
with any other tag is dropped with its children.

**Attributes** (`attrAllowed`). A name is lower-cased and refused when it starts with `on`. Then:

| On | Allowed |
| --- | --- |
| Every tag | `class id title role hidden dir lang tabindex`, and any `aria-*` or `data-*` |
| `input`, `textarea`, `select` | `type name value placeholder checked disabled readonly min max step maxlength inputmode autocomplete rows cols` |
| `option` | `value selected` |
| `img` | `alt width height` (and `src`, below) |
| `video` | `controls autoplay loop muted playsinline poster preload width height` |
| `audio` | `controls autoplay loop muted preload` |
| SVG tags | `viewbox d cx cy r rx ry x y x1 y1 x2 y2 width height points fill stroke stroke-width stroke-linecap stroke-linejoin transform opacity text-anchor font-size` |

An `input` `type` must be one of `text number password email search tel url checkbox radio`; any other value
(`file`, `submit`, `hidden`, …) is not set, and the input stays a text field. There is no `style`, `href`,
`srcset` or `xlink:*` attribute; inline style comes only from `s`.

**Special attributes.** The SDK reads these from `a` and acts on them; except where noted they are not set on
the element:

| Attribute | On | Effect |
| --- | --- | --- |
| `src` | `img` only | Set when it starts with `data:` or `http(s)://`, with `loading="lazy"`, at most 400 per page (`IMG_MAX`). On any other tag it is ignored |
| `media-key` (or `mediaKey`), `bucket-key` (or `bucketKey`), `picture` | `img`, `video` | A media node (section 5) |
| `player` | `video`, `audio` | A player slot (section 5) |
| `copy`, `copy-from` | any | A copy control (section 4) |
| `open-app` | any | In a tile, opens the app's window (section 4) |
| `drag` | any | A drag source: the string is the payload ([share.md](share.md)) |
| `data-export` | any | Set like any `data-*`; marks what an export takes (section 9) |

**CSS.** Both `style` and every `s` go through `scrubCss`, which is a set of replacements, not a parser:

- comments `/* … */` are removed;
- `@import`, `@charset`, `@namespace` and `@document` are removed up to the next `;` or `{`;
- every `url(…)` whose argument does not start with `data:` becomes `none`;
- `expression(` becomes `none(`, `-moz-binding` becomes `none`, `behavior:` becomes `none:`.

Everything else passes: any property, any selector, `@media`, `@keyframes`, `@font-face` with a `data:`
source, `position: fixed`. The real network boundary is the frame's policy (`default-src 'none'`, images only
from the hosts in app-runtime.md section 6); the scrub is a second layer.

The stylesheet the page gets is one `<style id="view-css">`, rebuilt at every draw and written only when it
changed: a base rule (`html,body{height:100%;margin:0}`, with `overflow:hidden` in a tile), then the design
system `DS_CSS` (section 6), then `html,body{background:transparent}` in a tile, then the app's scrubbed
`style`. The app's rules come last and win. The whole text then goes through `motionCss` (section 6).

**Limits of one page**, all in `sdk.js`:

| Limit | Value | When exceeded |
| --- | --- | --- |
| Document | 262144 characters (`TREE_MAX`) | `present` returns an error; nothing is drawn |
| Nodes | 5000 (`NODE_MAX`) | `view too complex`: the error line replaces the page |
| Depth | 64 (`DEPTH_MAX`) | The same |
| Images with an explicit `src` | 400 (`IMG_MAX`) | Later ones get no `src`. Media nodes do not count |

The view document never leaves the frame, so the shell's message guard (`bridge-guard.js`) has no rule for
it; the limits above are kept by the SDK alone.

## 4. What comes back to the app

**Actions.** For each entry of `x` whose event is `click`, `change`, `submit` or `input` and whose value is a
string, the SDK adds a listener. When it fires:

- for `click` and `submit` the SDK calls `preventDefault` and `stopPropagation`, so only the innermost
  element's action fires (a button inside a clickable card fires only the button's action);
- `fireViewAction` collects the current value of every element with a `name` attribute (a checkbox or radio
  gives `checked`, anything else `value`) and calls the app with
  `{"source":"view","action":"<action>","key":"<the node's k, or null>","values":{…}}`;
- an exception from `onEvent` is posted to the shell as `app-error`, which reports it for repair.

`change` and `input` bubble normally. An `input` action fires on every keystroke, also at each step of an input
method's composition; when the app redraws, the field being typed in stays as it is (section 2).

An action that starts with `export:` also asks for an export (section 9) before the app gets the event.

**Copy.** The frame has no clipboard. A node with `"copy": "<text>"` copies that text when tapped; one with
`"copy-from": "<input name>"` copies what that field holds at the moment of the tap. The SDK posts the text
(at most 100000 characters) to the shell, which copies it only while the owner's tap is still active
(`hCopy` in `host-web/js/app-host.js`), and sets `data-copied` on the node for 1.4 seconds as a CSS hook.
Nothing reads the clipboard back.

**Open the app from its home tile.** In a tile only, a node with `"open-app": "<item>"` (at most 2000
characters; `""` just opens the app) posts the item to the shell when tapped. `hOpenApp` opens this app's own
window, or brings it forward, only while the tap is active, and the window receives `{source:"open", item}`
after its `env` event. In a window the attribute does nothing. The tile and the window are two separate runs
of the app, so the item should carry what the window needs, not a bare id.

**Probe runs.** When the shell starts the app with `capture` (a review or repair run), the SDK also marks
each clickable with `data-pai-act`, copy controls with `data-pai-copy` and open-app nodes with
`data-pai-open`, and after each draw posts `view-text` with the first 2000 characters of the page's text.
This is how `host-web/e2e/explore.mjs` finds the controls to press.

## 5. Media nodes

The app never holds a media address it can change. It names a key; the SDK asks the shell, the shell asks the
orchestrator, and the orchestrator answers with an address on its own origin that carries a signed,
expiring token. `collectMediaKeys` gathers every key of a document before the draw, and `resolveMediaUrl`
asks for each one once per frame.

| Node | Message | Orchestrator route | Needs | Token valid |
| --- | --- | --- | --- | --- |
| `{"t":"img"/"video","a":{"media-key":"<key>"}}`: a file in the app's private namespace | `media-url` | `POST /app-media-url`, `handleAppMediaUrl` in `orchestrator/files/app-media.ts` | `files` | 1 hour |
| `{"t":"img"/"video","a":{"bucket-key":"<key>"}}`: a key in the owner's bucket | `bucket-url` | `POST /bucket-media-url`, `handleBucketMediaUrl` in `orchestrator/integrations/bucket-media.ts` | `bucket`, key within its read prefix | 1 hour |
| `{"t":"img","a":{"picture":"<name>"}}`: one of the app's own pictures ([graphics.md](graphics.md)) | `picture-url` | `POST /app-picture-url`, `handlePictureUrl` in `orchestrator/files/app-pictures.ts` | nothing | 24 hours |

The token is an HMAC over the app id, the key (or picture name) and the expiry. A key may not contain `..`,
start with `/`, or hold control characters (`safeKey`). The media and bucket routes stream with Range support,
so a video can seek. A key that cannot be resolved leaves the element without a `src` (an empty box). A
`picture` image also gets `draggable="false"`.

**An explicit `src`.** An `<img>` may carry a `data:` URI or an `http(s)` address directly. Which ones load is
decided by the frame's `img-src` policy: `data:`, the orchestrator's origin, and the hosts in the app's
`[capabilities.net]` with their subdomains, or any https host when `net.images = "any"` (`frameDoc` in
`sandbox.js`). This is how an app shows a media address it was handed by a drop. `<video>` takes no
explicit `src`, and `<audio>` plays only as a player slot.

**Player slots.** With the `player` capability, a `<video>` or `<audio>` with `"player": "<slot>"` is the
element the `pai:os/player` interface drives (`play`, `pause`, `resume`, `seek`, `stop`, `set-rate`, all synchronous in
the frame; see [design/player.md](design/player.md)). The slot keeps one element across redraws, the SDK
does not set its `src` from a key, and its playback listeners live as long as the element. `play(key)`
resolves the key through `bucket-url` when it contains a `/` and through `media-url` otherwise, then sets
`src` and plays; a play the browser refuses is reported to the app as a `paused` event with an `error`.
Without the capability the attribute does nothing.

A `<video>` that was kept from the previous draw and has neither `controls` nor `autoplay` in the new one is
paused, so a video moved back to a thumbnail stops playing.

## 6. What every view gets: the design system and the theme

**The design system.** `DS_CSS` in `sdk.js` is put in front of the app's stylesheet at every draw (section 3).
It is a base, not a component library the app must use; the app's own CSS overrides any of it.

- Tokens on `:root`: spacing `--ds-s1`…`--ds-s7` (4 to 48 px), radii `--ds-r1`…`--ds-r3` and `--ds-r-pill`,
  type sizes `--ds-fs-xs`…`--ds-fs-hero`, `--ds-dur` and `--ds-ease`, `--ds-surface2`, `--ds-elev`,
  `--ds-ring`.
- Element styles: `box-sizing`, the body's font, colour and background from the theme, thin scrollbars, `h1`–`h3`,
  `p`, `button`, `input`, `select`, `textarea`, focus rings, placeholder.
- Classes: `ds-btn` (`-primary`, `-ghost`, `-danger`), `ds-card`, `ds-row`, `ds-chip`, `ds-empty` and
  `ds-empty-ic`, `ds-skel` (a shimmer), `ds-overlay` (`.center`), `ds-sheet`, `ds-modal`, `ds-eyebrow`,
  `ds-section`, `ds-tabs` and `ds-tab`, `ds-seg` and `ds-seg-item`, `ds-tabbar` and `ds-tabbar-item`,
  `ds-fab` (`.float`), `ds-cal`, `ds-cal-dow`, `ds-cal-day` (`.today`, `.muted`), `ds-photo`, `ds-grid`.
  Their animations are inside `@media (prefers-reduced-motion: no-preference)`.

**The theme.** `applyTheme` writes a `<style id="os-theme">` with six variables: `--bg`, `--surface`, `--fg`,
`--accent`, `--line`, `--muted`. It runs at start, before any draw, so the variables exist in every frame,
and again on each `theme` message. The shell sends the values it computes from its own page
(`themeVars` in `host-web/js/shell-state.js`); `pushThemeToApps` sends them to every open window and tile
when the theme changes, and the app is not called: the variables change and the page recolours. Each value
must be a hex colour or `rgb()`/`rgba()` (`safeColor`); anything else falls back to a dark default
(`THEME_DEFAULTS`).

**Motion.** The theme also carries the owner's motion setting (`motionChoice` in `host-web/js/motion.js`).
With `system` the app's CSS is left alone, and its `prefers-reduced-motion` rules follow the browser. With
`on` or `reduced`, `motionCss` rewrites every `(prefers-reduced-motion: …)` condition into one that always or
never holds, so the app follows the owner's choice; `reduced` also appends a rule that cuts every animation
and transition to 0.01 ms, including those the app does not guard.

## 7. Windows and home tiles

A home tile is the same app in a smaller frame (app-runtime.md section 7). `mountWidgetApp`
(`host-web/js/stage.js`) picks the tile's size: the size pinned on the panel, else `widgetSize` from the
manifest, else `wide`. It passes `widget: true` and the size's nominal box, and the app learns it from its
`env` event: `{source:"env", widget:true, size, w, h}`. A window gets `{source:"env", widget:false}`. An app
that ignores the event still runs; it just draws its full view in a small box.

A widget never sizes its own tile. `host-web/js/widget-sizes.mjs` is the one list, used by the shell's board,
the `env` event, the build prompts, the master's tools and the widget-fit check. Sizes are in cells of 80 px
with 12 px gaps (`cellsPx`):

| Size | Cells | Nominal px | Meant for (`use`) |
| --- | --- | --- | --- |
| `chip` | 2×1 | 172×80 | one value or the time, a single line |
| `small` | 2×2 | 172×172 | one figure with a label, an icon and a number |
| `strip` | 4×1 | 356×80 | one line of text or a row of 3-4 small values |
| `wide` | 4×2 | 356×172 | a headline with a detail line, a figure plus 2-3 secondary values |
| `tall` | 2×4 | 172×356 | a short vertical list (4-5 rows) |
| `large` | 4×4 | 356×356 | a chart, a list of 5-6 rows, a small dashboard |
| `banner` | 6×2 | 540×172 | several figures side by side, a horizontal timeline |
| `panel` | 6×4 | 540×356 | a wide chart or a table |
| `poster` | 4×6 | 356×540 | a long list or a feed (8-10 rows) |

`DEFAULT_APP_SIZE` is `wide`; a shell-drawn tile defaults to `chip`. On a board narrower than four cells the
columns become fluid (`boardCols`), so the tile can be narrower than the `w` the `env` event announced.

In a tile the SDK clips overflow and makes the page transparent (section 3), `open-app` works, and the tile
gets the one-second tick. A tile has no handler for `render`, `frame`, `export-doc` or drags. A manifest with
`expand` (a height) adds a tap layer that grows the tile to that height in place; the app reveals more with
its own `@media` rules. After install, `checkWidgetFit` checks that a widget's content fits its tile
([build.md](build.md) section 5).

## 8. Canvas apps

A canvas app has `canvas = true` in its capabilities (its tier is `cards`) and calls:

```wit
interface canvas {
  present: func(scene: string);
}
```

`scene` is `{"w":…, "h":…, "ops":[…]}`. The operations, per `contracts/schema/canvas.schema.json`:

| `op` | Fields |
| --- | --- |
| `clear` | `color` |
| `rect` | `x y w h color` |
| `circle` | `x y r color` |
| `line` | `x1 y1 x2 y2 color`, optional `width` (default 2) |
| `text` | `x y text color`, optional `size` (default 16, bold system font) |
| `sprite` | `x y scale palette rows`: each character of a row is a palette colour; a character not in the palette is transparent |

The SDK drops a scene longer than 262144 characters or equal to the last one, without telling the app (the
interface returns nothing), and posts the rest to the shell as `frame`; the shell's guard checks the
capability and the same size again. `drawFrame` (`app-host.js`, windows only) makes a `<canvas>` of `w`×`h`
the first time, and `drawScene` (`host-web/js/canvas.js`) paints each scene. Pointer presses, moves and
releases come back as `{source:"canvas", event:"pointer", phase, x, y}` in scene coordinates, and while the
canvas is shown the app gets `{source:"timer", event:"tick", ms:33}` every 33 ms. Nothing at run time checks a
scene against the schema: unknown operations are skipped by `drawScene`, and `w` and `h` are not bounded.
`host-test` only bounds the size; the schema is applied to the contract examples only.

## 9. JavaScript and Rust apps

Both kinds reach the same `pai:os/view` import through the same contract; app-runtime.md sections 3 and 4
say how each is built and loaded.

- A JavaScript app writes `import { present } from 'pai:os/view@0.1.0'` and calls
  `present(JSON.stringify({ style, root }))`. The build reference the agent reads is
  `template/js-template/CLAUDE.md`.
- A Rust app calls the generated binding `view::present` and usually builds the string with the SDK crate
  `template/pai-sdk`: `el(tag)` with `.class`, `.key`, `.style`, `.attr`, `.on`, `.text`, `.child`, and
  `doc(style, &root)` for the whole document. `template/view-template` is the starting point.

On the server, neither runner draws anything: a scheduled run drops `present`, and the headless playtest
keeps the last document for its checks (`ui.present` in `orchestrator/runtime/playtest-worker.mjs`). Neither
has a DOM, so the allowlists, the CSS scrub and the limits of section 3 are not applied there.

## 10. Export to PDF

An action named `export:<type>[:<format>[:<file name>]]` makes `fireViewAction` call `serializeViewToHtml`
and post `export-doc` with the result, then deliver the action to the app as usual. The snapshot is taken
before the app handles the action.

`serializeViewToHtml` takes the first element marked `data-export`, or the whole body when there is none,
clones it, copies the live values of inputs, text areas, selects, checkboxes and radios onto the clone, and
wraps it in a document with the current `view-css` text followed by print rules (white page, no shadows, no
animations). In the shell, `onExportDoc` (`app-host.js`, windows only) handles format `pdf` with HTML:
`inlineHtmlMedia` (`host-web/js/files-ui.js`) replaces each media address the app may show
(`safeMediaSrc`) by a `data:` URI fetched without credentials and removes any other, then `POST /export`
(`startExport` in `orchestrator/files/ai-ops.ts`) hands it to `exportHtmlAsFile`, which renders the PDF and
stores it among the owner's files (that function was not read for this page; security-claims.md says the
document is opened by headless Chrome in a cage with the network off). `startExport` fails when no cloud
storage is configured. Any other format, or a failed serialisation, takes the older path
`POST /export/entity`, where a model writes the document from the app's data of that type.

## 11. Not enforced, weak, or inconsistent

The rows of [security-claims.md](security-claims.md) section 1 that concern the view: "An app's own code
cannot make network requests" and "An app's UI cannot run script" (enforced); "Images load only from the OS
and hosts the owner approved" (partly: subdomains, and the whole orchestrator origin); "The design-preview
frame is guarded like an app's" (not enforced); "An export contains only the app's view" (partly: CSS that
closes the `<style>` tag is not stripped). What follows is what this page found in the code beyond those rows.

- **The schema is a build check, and only for Rust apps.** A JavaScript app's documents are never validated
  against `view.schema.json`; its length bounds (`style`, `c`, `k`, `s`, `txt`) are checked nowhere at run
  time.
- **Characters, not bytes.** The SDK measures the 262144 limit in JavaScript string length; the contract and
  `host-test` measure bytes. A document with non-ASCII text can pass in the browser and fail the fuzz.
- **The CSS scrub is a list of replacements.** It does not parse CSS and allows every property. CSS escapes
  (`u\72 l(`) are not decoded before the match. The `fill` and `stroke` attributes of SVG nodes, and a
  video's `poster`, are not scrubbed at all. In each case the frame's policy decides what loads; that was not
  tested for these cases.
- **`submit` cannot fire.** It is an accepted action and in the schema, but there is no `form` tag and no
  submit input type, so no element receives a `submit` event.
- **Radio groups.** `fireViewAction` sends a radio's `checked`, keyed by `name`. In a group of radios that
  share one name, `values[name]` is the checked state of the last radio in the page, not the chosen value.
- **A failed draw is silent.** A page over the node or depth limit shows the error line, and `present` has
  already returned success. `present("null")` throws inside `renderParsedDoc` after `present` returned: no
  error line, no `app-error`.
- **A repeated bad document passes.** `lastDoc` is set before the JSON is parsed, so the second identical
  call with bad JSON returns success instead of `bad view json`.
- **Draw order.** A document that waits for media addresses is drawn when the answers arrive; a later
  document that needs none is drawn at once and can then be replaced by the older one. Found by reading;
  not reproduced.
- **Addresses expire, the cache does not.** `resolveMediaUrl` keeps each address for the life of the frame.
  Media and bucket tokens last one hour (pictures 24 hours): after that, a new element for the same key, a
  video's next Range request, or `player.play` of a key played before gets a `403`. Found by reading; not
  reproduced.
- **Bucket media is not kept across redraws.** Only `media-key`, `picture` and player slots are reused; an
  element with only a `bucket-key` is made again at every draw.
- **`player.play` guesses the namespace.** A key with a `/` goes to the bucket resolver, so a file key in a
  folder of the app's private namespace cannot be played, though the contract says `play` takes either.
- **Preview frames and media.** The design-preview path (`launchPreview` in `sandbox.js`, `previewMode` in
  `sdk.js`) answers `media-url` only. A preview screen with a `picture` or `bucket-key` waits for an answer
  that never comes and is not drawn.
- **Canvas.** No run-time check of a scene's shape; `w` and `h` are not bounded (section 8).
- **Stale text.** The WIT comment on `view` and the schema's description call the CSS sanitiser an allowlist
  of properties and values; it is not. A comment in `buildViewNode` says the frame's `img-src` is only
  `data:` and the orchestrator's origin; it also includes the app's network hosts, or every https host.
  `DS_CSS` uses `--error`, which the theme does not provide (it falls back to a fixed red).

## 12. Where to look

| What | Where |
| --- | --- |
| The `view` and `canvas` interfaces | `contracts/wit/world.wit` |
| Document and scene schemas, examples | `contracts/schema/view.schema.json`, `canvas.schema.json`, `contracts/examples/view/`, `contracts/examples/canvas/` |
| Allowlists, CSS scrub, building the page | `host-web/js/sdk.js`: `VIEW_TAGS`, `attrAllowed`, `INPUT_TYPES`, `scrubCss`, `buildViewNode`, `renderView` |
| What survives a redraw | `sdk.js`: `takeMovements`, `keepMovements`, `takeScrolls`, `keepScrolls`, `mediaElCache` |
| Actions, copy, open-app, drag, player | `sdk.js`: `fireViewAction`, `copyOut`, `openOut`, `beginDrag`, `registerPlayerSlot`, `pai:os/player` |
| Design system, theme, motion | `sdk.js`: `DS_CSS`, `applyTheme`, `motionCss`; `host-web/js/shell-state.js` `themeVars`, `pushThemeToApps` |
| The frame, its policy, the messages | `host-web/js/sandbox.js` `frameDoc`, `launchApp`; `host-web/js/bridge-guard.js`; [app-runtime.md](app-runtime.md) section 6 |
| Media addresses | `host-web/js/app-host.js` `hMediaUrl`, `hBucketUrl`, `hPictureUrl`; `orchestrator/files/app-media.ts`, `app-pictures.ts`, `orchestrator/integrations/bucket-media.ts` |
| Tiles and sizes | `host-web/js/widget-sizes.mjs`, `host-web/js/stage.js` `mountWidgetApp`, `host-web/js/widgets.js` `widgetTick`, `appTick` |
| Canvas | `host-web/js/canvas.js` `drawScene`, `app-host.js` `drawFrame` |
| Export | `sdk.js` `serializeViewToHtml`; `app-host.js` `onExportDoc`; `host-web/js/files-ui.js` `inlineHtmlMedia`; `orchestrator/files/ai-ops.ts` `startExport` |
| Pre-install checks of a view | `host-test/src/host.rs` (Rust); `fuzzJsPackage` in `orchestrator/build/toolchain.ts` (JavaScript) |
| Tests | `host-web/e2e/view-app-test.mjs` (the renderer in a browser, hostile nodes, redraws, tiles); `orchestrator/tests/wit-parity-test.mjs` (tag lists, contract functions) |
| The proposal this was built from | [design/view-layer.md](design/view-layer.md) |
