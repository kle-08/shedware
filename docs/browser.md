# The built-in browser

A browser window in the shell (the globe button in the top bar). The page runs in a real browser on the
machine that runs Shedware; the window shows a stream of it and sends the owner's mouse, wheel, keys and touches
back. Sites cannot be shown in a frame of the shell itself: most refuse to be framed, and their cookies do not
work there. Issue #137 holds the direction; this page describes what is built.

Code: `orchestrator/browser/browser.ts` (server), `host-web/js/browser-pane.js` and `host-web/css/browser.css`
(the window). Checks: `orchestrator/tests/browser-test.mjs`, `host-web/e2e/browser-window.mjs`.

## What runs

- **Which browser.** Any Chromium-based browser. The first found of Brave, Chrome and Chromium, or the one
  `PAI_BROWSER_PATH` names. Brave comes first because it blocks ads and trackers, so pages are lighter to
  stream. Firefox is not supported.
- **Headless.** The browser runs in Chrome's new headless mode: the same browser, drawn off screen. It tells
  sites it is plain Chrome (headless, it would say `HeadlessChrome`, which some sites refuse). A real window on a
  virtual display (Xvfb) was tried and dropped: such a window is never narrower than about 500 px and can show
  a bar above the page, so a phone's view could not be matched and clicks landed off.
- **Driven over a pipe.** `--remote-debugging-pipe`, never a debugging port. A port on 127.0.0.1 can be reached by
  every program on the machine, the caged build agent included.
- **One profile, the owner's.** In the key folder (`~/.config/pai-os/browser/owner`, or under `PAI_KEY_DIR`),
  mode 700. The build cage hides that folder and the nightly backup does not copy it, so sign-in cookies stay on
  this machine.
- **When.** It starts when a browser window opens and closes `PAI_BROWSER_IDLE_MS` (10 minutes) after the last
  one closed. Its tabs live while it runs: a phone that opens the window sees the tabs the desktop left.

## The window

- Tabs (a click shows one, ✕ closes it, + opens one), back, forward, reload, and an address bar: a web address
  opens as it is, a host name gets `https://`, anything else is a Google search. Only `http`, `https` and
  `about:blank` open; `file:`, `chrome:` and `javascript:` are refused.
- The page is drawn at the window's own size and pixel density, so text is sharp and nothing is scaled.
- **Mouse:** clicks (double and triple), drags, the wheel, right button.
- **Touch:** a tap clicks, a drag scrolls. A tap does not open the phone's keyboard; the ⌨ button does.
- **Keys:** keys that act by themselves (Enter, Backspace, arrows, Tab, Escape) and anything with Ctrl or Meta
  are sent as key presses. Letters go through a hidden text box and are sent as finished text, so an input
  method can compose Vietnamese (Telex) before anything is sent. Pasting sends the pasted text.
- **A page's dialogs** (alert, confirm, prompt) are shown in the window and answered there.
- A link that opens a new tab, or a sign-in popup, comes on screen as a tab.
- **History.** Every page that loads in a tab that is not private goes into a list the OS keeps beside the
  profile (`browser/history.json` in the key folder, mode 600; the newest 3,000 pages). The clock button opens
  it: search (every word must match the address or the title), open a page, remove one, or clear it all (two
  presses). The address bar suggests pages from it as the owner types. Clearing also deletes the browser's own
  history file in the profile, at once when the browser is not running, else when it next stops.
- **Private tabs.** The mask button opens one. Private tabs share one separate browser context, like an
  incognito window: they see none of the normal tabs' cookies and sign-ins, and the normal tabs see none of
  theirs. What they hold lives in memory only and is thrown away when the last private tab closes; their pages
  do not go into the history. A private tab is marked on its tab, and the bar is tinted while one is on screen.

## Transport

`GET /browser/stream` is a server-sent event stream: `frame` (a JPEG and the page's size), `tabs`, `dialog`
and `state`. Frames are acknowledged to the browser only once every viewer's connection has taken the last one,
so a slow phone gets fewer frames instead of a backlog. `POST /browser/input` takes a batch of input events;
only mouse, wheel, key and text events pass, with every field bounded (`toCommand`). `POST /browser/do` is the
window's buttons and its size. All three need a session, like every route.

## Not built yet

- The master cannot see or drive the browser (issue #137, steps 2 and 3, each behind a confirm button).
- No sound, and video is choppy (the frames are pictures, not a video stream).
- Downloads, file uploads, the clipboard from the page to the device, and a `<select>` drop-down's own list.
- DRM video (Netflix and the like) does not play.
