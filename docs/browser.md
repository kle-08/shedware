# The built-in browser

A browser window in the shell (the globe button in the top bar). The page runs in a real browser on the
machine that runs Shedware; the window shows a stream of it and sends the owner's mouse, wheel, keys and touches
back. Sites cannot be shown in a frame of the shell itself: most refuse to be framed, and their cookies do not
work there. Issue #137 holds the direction; this page describes what is built.

Code: `orchestrator/browser/browser.ts` (server), `host-web/js/browser-pane.js` and `host-web/css/browser.css`
(the window). Checks: `orchestrator/tests/browser-test.mjs` (no browser needed; in CI),
`orchestrator/tests/browser-live-test.mjs` (a real browser; `node test-all.mjs --local`),
`host-web/e2e/browser-window.mjs` (the window in the shell).

## What runs

- **Which browser.** Any Chromium-based browser. The first found of Brave, Chrome and Chromium, or the one
  `PAI_BROWSER_PATH` names. Brave comes first because it blocks ads and trackers, so pages are lighter to
  stream. Firefox is not supported.
- **Headless.** The browser runs in Chrome's new headless mode: the same browser, drawn off screen. It tells
  sites it is plain Chrome (headless, it would say `HeadlessChrome`, which some sites refuse); a new tab or a
  popup waits until that is set, so its first request says it too. A real window on a virtual display (Xvfb)
  was tried and dropped: such a window is never narrower than about 500 px and can show a bar above the page,
  so a phone's view could not be matched and clicks landed off.
- **Density.** The browser always draws at 2x (`--force-device-scale-factor`: a size override alone does not
  change the density of the frames); each window gets frames scaled to its own density, so a phone gets the
  full 2x and a regular screen 1x. If a page loses the window's size (seen when a site first loads in a new
  renderer process), the next frame shows it and the size is applied again.
- **Driven over a pipe.** `--remote-debugging-pipe`, never a debugging port. A port on 127.0.0.1 can be reached by
  every program on the machine, the caged build agent included.
- **One profile, the owner's.** In the key folder (`~/.config/pai-os/browser/owner`, or under `PAI_KEY_DIR`),
  mode 700. Its cache and the browser's own configuration folder are there too (`XDG_CACHE_HOME` and
  `XDG_CONFIG_HOME` point into `browser/`), and crash reports are off. The build cage hides that folder and the
  nightly backup does not copy it, so sign-in cookies stay on this machine.
- **Its environment.** Only what it needs to run: `PATH`, `HOME`, the user and locale, the time zone, fonts and
  proxy settings. No key or token of the orchestrator's (`browserEnv`).
- **Its processes.** It runs in a process group of its own, so stopping it ends the browser and not only Brave's
  starter script. A browser left from the last run of the orchestrator that still holds the profile is waited
  for (5 s) and then ended, after checking it is a browser on this profile.
- **When.** Only opening a browser window starts it. It closes `PAI_BROWSER_IDLE_MS` (10 minutes) after the last
  window closed, minimised or moved to another workspace. Its tabs live while it runs (a phone that opens the
  window sees the tabs the desktop left) and come back when it starts again.
- **Only with a window open.** Input and the window's buttons, the history included, are refused while no window
  is watching. A model-written skin runs in the shell with the session and could still open a window of its own;
  this only stops it from driving the browser unseen through the two command routes.

## The window

- Tabs (a click shows one, ✕ closes it, + opens one), back, forward, reload, and an address bar: a web address
  opens as it is, a host name gets `https://`, anything else is a Google search. Only `http`, `https` and
  `about:blank` open; `file:`, `chrome:` and `javascript:` are refused.
- The page is drawn at the window's own size and pixel density, so text is sharp and nothing is scaled.
- **Mouse:** clicks (double and triple), drags, the wheel, right button.
- **Touch:** a tap clicks, a drag scrolls. A tap does not open the phone's keyboard; the ⌨ button does.
- **Keys:** every key press is sent as one, letters and Space included (Space scrolls, a site's one-key shortcuts
  work). On a Mac, Cmd is sent as Ctrl. What an input method composes (Telex, a phone keyboard, which composes
  every word) is sent as it changes, letters added and Backspace for letters taken back, so the page shows the
  word while it is typed; a word Firefox repeats after finishing it is sent once. Pasting sends the pasted text.
- **Mouse side buttons** go back and forward. A second finger is not followed. A click in the bands beside the
  page does nothing.
- **A page's dialogs** (alert, confirm, prompt) are shown in the window and answered there. The server keeps
  the dialog each tab shows, so a window that opens later, or that switches to that tab, is shown it too.
- A link that opens a new tab, or a sign-in popup, comes on screen as a tab; when it closes, the tab that opened
  it comes back.
- **Connection.** If the stream breaks (the orchestrator restarted, the session ended), the window says so and
  reconnects, waiting longer each time up to 30 s. A browser that cannot start is said once, with a button to
  try again, and is not started again on its own.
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
and `state`. A window whose connection has not taken in the last frame is skipped, and gets the newest frame
once it has: a slow phone gets fewer frames instead of a backlog, and does not slow the other windows down. `POST /browser/input` takes a batch of input events;
only mouse, wheel, key and text events pass, with every field bounded (`toCommand`). `POST /browser/do` is the
window's buttons and its size. All three need a session, like every route.

## Not built yet

- The master cannot see or drive the browser (issue #137, steps 2 and 3, each behind a confirm button).
- No sound, and video is choppy (the frames are pictures, not a video stream).
- Downloads, file uploads, the clipboard from the page to the device, and a `<select>` drop-down's own list.
- DRM video (Netflix and the like) does not play.
