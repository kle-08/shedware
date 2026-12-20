> **Replaced on 2026-12-19 by [`docs/shell.md`](../shell.md) ("The shell"), written from the code.** This page was
> first written 2026-12-04 and is kept as it was: parts of it are out of date (file names, limits, what is built).

# Phone mode (narrow / touch responsive)

Shedware runs a desktop window-manager: draggable / resizable / tiled app windows on a stage, a left
workspace rail, a right chat pane (Máy), a top bar. On a narrow screen (a phone, the Mecha Comet 3.4")
that breaks — windows overlap and get cut off. **Phone mode** is a CORE responsive layout that replaces
the window-manager with a single-surface, **home-first, chat-overlay** model: iPhone-like in paradigm,
but chat-centric.

All of this is **CORE** (`host-web/js/app.js` + `host-web/css/phone.css`). A skin only restyles the
surface — it does NOT change this layout. Driven by a CSS breakpoint + a JS mode flag; above the
breakpoint the desktop window-manager is unchanged.

## Activation
- `@media (max-width: 640px)` (tune) → phone mode; plus a JS `isPhone()` so `app.js` disables
  window-manager behaviours.
- Above the breakpoint → current desktop behaviour, untouched. Re-flows live on resize.

## Model
**One full-screen surface at a time. No overlapping windows. Drag / resize / tile / maximize are OFF.**

### Surfaces
1. **Home (DEFAULT)** — landed on at launch. Wallpaper + widgets grid + app launcher (icons).
   Top bar: `☰` drawer · workspace name · `⚙`.
2. **Chat (Máy) — an OVERLAY you open** (not a persistent tab). A chat FAB (💬, reuse the existing
   `may-show` button) on Home slides the chat up over Home; `⌄` / swipe-down dismisses to Home.
   Mirrors today's hide/show of the `#may` pane.
3. **App — FULL-SCREEN** when opened (from the launcher, or when Máy builds one). App top bar:
   `‹ back` · `−` minimize · `×` close. **No maximize** (always full).
4. **App-switcher** — swipe-up from Home (or after a minimize). Cards of open/backgrounded apps; tap to
   reopen, swipe/`×` to close. **This is where minimized apps live — there is no taskbar/dock.**
5. **Drawer (`☰`)** — workspaces (switch/add) + the entries that live in the rail/top today:
   Files (📁), Settings (⚙ — skins live under Configurations).

### Navigation & semantics
- Open device → **Home**.
- `💬` → Chat overlay; `⌄` / swipe-down → Home.
- Launch app → full-screen. `‹` back → where you came from (Home or Chat). `−` minimize → Home, app
  **backgrounded into the switcher** (still running). `×` → terminate.
- Swipe-up from Home → app-switcher; tap a card → full-screen.
- `☰` → drawer.

## Implementation notes (CORE)
- **phone.css** — a `@media (max-width:640px)` block: collapse the rail + the side-by-side `#may`
  dock; make `.pane.app-pane` full-viewport; show the FAB + bottom/drawer chrome; drawer styling.
- **app.js** — `isPhone()` guard in `setupAppWindow` (skip drag/resize/maximize/cascade wiring in phone
  mode) + a small surface controller (Home / Chat-overlay / App / switcher) + minimize→switcher +
  FAB / drawer / switcher wiring. **Reuse existing pieces**: `#may` show/hide (chat overlay), widgets +
  launcher (Home), workspaces (drawer).
- Keep the touch-action fixes already shipped (`.pane-head`, `.game-canvas`, app-iframe
  `touch-action: manipulation`).
- Memory: mount one surface at a time; keep minimized app iframes warm in the switcher but **cap** the
  count (the device is RAM-limited — e.g. an i.MX8M Plus).

## Decisions locked
- **Home-first** (not chat-first). Chat is an openable overlay.
- **Minimize = background to the app-switcher**; no taskbar/dock.
- **No maximize** in phone mode (always full-screen).
- **CORE-owned**; skins restyle only, never the layout/geometry.

## Out of scope (later)
- Rich gestures (edge-back, etc.) beyond basic swipe-up.
- Landscape / foldable-open layouts.
- Per-app phone layouts — apps should already be responsive via the design system; this spec covers the
  OS chrome only.
- Multi-window on narrow — explicitly dropped (device-limited).

## Status
Deferred — build when there's a real narrow/touch target to feel it on (the Mecha Comet client, or a
phone). Touch support (drag/app/canvas via `touch-action`) already landed; this is the layout pass.
