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
  sites it is plain Chrome (headless, it would say `HeadlessChrome`, which some sites refuse): it is started
  with a desktop Chrome's user agent of its own version (`--user-agent`), which every request carries, those of
  workers and service workers included. That flag turns the client hints off (`Sec-CH-UA`,
  `navigator.userAgentData`), which no real browser does, so every tab, and every frame from another site and
  every worker in it, is given them before it runs: each waits, paused, until they are set. The brands are
  made as Chromium makes them for that version. A real window on a virtual display (Xvfb)
  was tried and dropped: such a window is never narrower than about 500 px and can show a bar above the page,
  so a phone's view could not be matched and clicks landed off.
- **Density.** The browser draws at the density of the window that starts it (`--force-device-scale-factor`: a
  size override alone does not change the density of the frames). A window of another density that opens
  later gets frames at that density, which its device enlarges or shrinks. If a page loses the window's size
  (seen when a site first loads in a new renderer process), the next frame shows it and the size is applied
  again. Only the tab on screen is sized: sizing the tabs in the background made the browser crash at every
  start with some sessions.
- **Driven over a pipe.** `--remote-debugging-pipe`, never a debugging port. A port on 127.0.0.1 can be reached by
  every program on the machine, the caged build agent included.
- **One profile, the owner's.** In the key folder (`~/.config/pai-os/browser/owner`, or under `PAI_KEY_DIR`),
  mode 700. Its cache, data (its certificate store) and configuration folders are there too
  (`XDG_CACHE_HOME`, `XDG_DATA_HOME` and `XDG_CONFIG_HOME` point into `browser/`). The build cage hides that
  folder and the nightly backup does not copy it, so sign-in cookies stay on this machine. Brave's crash
  handler cannot be turned off: a report of a crash can be written there, and is removed when the browser
  stops and at its next start. Sending reports is off.
- **Its environment.** Only what it needs to run: `PATH`, `HOME`, the user and locale, the time zone, fonts and
  proxy settings. No key or token of the orchestrator's (`browserEnv`).
- **Its processes.** It runs in a process group of its own, so stopping it ends the browser and not only Brave's
  starter script. A browser left from the last run of the orchestrator that still holds the profile is waited
  for (5 s) and then ended, after checking it is a browser on this profile.
- **Sign-ins across a close.** Headless, the browser keeps cookies that have an expiry, but drops those meant to
  last only while it runs, whatever its settings. So the OS saves those of the normal tabs (not of private
  tabs) into `browser/session-cookies.json` in the key folder, mode 600, every minute while it runs and when it
  closes, and gives them back to it when it starts again. A crash or an orchestrator restart loses at most the
  last minute's.
- **Its load on the machine.** It runs at nice 10, draws at the density of the window that started it (1x for a
  regular screen, 2x for a phone or a high-density one), and its temporary files go into a folder of its own
  under the system's temporary folder (mode 700, short: the browser makes a socket there, and a socket's path
  may not be longer than 107 bytes), removed when it stops and at the next start. Frames a second, at most: 30 while the owner is using the page (input in the
  last 2 s), 15 when it moves by itself; a window whose connection is slow gets fewer.
- **When.** Only opening a browser window starts it. It closes `PAI_BROWSER_IDLE_MS` (10 minutes) after the last
  window closed, minimised or moved to another workspace. Its tabs live while it runs (a phone that opens the
  window sees the tabs the desktop left).
- **Its tabs come back.** The open tabs that are not private come back when it starts again, in their order,
  with the one that was on screen: the OS keeps the list (`browser/tabs.json` in the key folder, mode 600) and
  opens them itself, each blank first so that its first request already says plain Chrome. The browser's own
  record of its tabs is removed at every start, so a tab's back and forward list does not come back.
- **Only with a window open.** Input and the buttons that drive the browser are refused while no window
  stream is open: a stray call does nothing, and nothing keeps the browser running with no stream. The
  history and the color scheme, which do not touch the browser, are not refused, so the history can be cleared
  after a failed start. The rule counts streams, not windows on screen: a model-written skin runs in the shell
  with the session and could open a stream nobody sees, then drive the browser and read the history.

## The window

- Tabs (a click shows one, ✕ closes it and answers once it is gone, + opens one), back, forward, reload, and an address bar: a web address
  opens as it is, a host name gets `https://`, anything else is a Google search. Only `http`, `https` and
  `about:blank` open; `file:`, `chrome:` and `javascript:` are refused.
- The page is drawn at the window's own size, and at the pixel density of the window that started the browser.
- **Dark or light.** The OS's dark or light mode is given to every page as `prefers-color-scheme`, and follows
  when the owner switches it: a site that has a dark look uses it.
- **Mouse:** clicks (double and triple), drags (one let go past the frame still lets go on the page), the
  wheel, right button. The wheel over the history panel or a dialog scrolls that.
- **Touch:** a tap clicks, a drag scrolls. A tap does not open the phone's keyboard; the ⌨ button does.
- **Keys:** every key press is sent as one, letters and Space included (Space scrolls, a site's one-key shortcuts
  work). On a Mac, Cmd is sent as Ctrl. AltGr (which Windows reports as Ctrl+Alt) types its character. An accent
  key is left to the device, and the letter it makes is sent. What an input method composes (Telex, a phone keyboard, which composes
  every word) is sent as it changes, letters added and Backspace for letters taken back, so the page shows the
  word while it is typed; a word Firefox repeats after finishing it is sent once; a click on the page ends the
  word being composed. Pasting sends the pasted text.
- **Mouse side buttons** go back and forward. A second finger is not followed. A click in the bands beside the
  page does nothing.
- **A page's dialogs** (alert, confirm, prompt) are shown in the window and answered there. The server keeps
  the dialog each tab shows, so a window that opens later, or that switches to that tab, is shown it too.
- A link that opens a new tab, or a sign-in popup, comes on screen as a tab; when it closes, the tab that opened
  it comes back.
- **Connection.** If the stream breaks (the orchestrator restarted or cannot be reached, the session ended), the
  window says so and reconnects, waiting longer each time up to 30 s. A browser that cannot start is said once,
  with a button to try again, and is not started again on its own. A browser that stops soon after it started
  is started again after 1, then 2 s; the third time in a row, only when the owner asks.
- **History.** Every page that loads in a tab that is not private goes into a list the OS keeps beside the
  profile (`browser/history.json` in the key folder, mode 600; the newest 3,000 pages; an address longer than
  4,096 characters is left out, a title is cut to 300). The clock button opens
  it: search (every word must match the address or the title), open a page, remove one, or clear it all (two
  presses). The address bar suggests pages from it as the owner types. Clearing also deletes the browser's own
  copies of the visited addresses in the profile (its history, visited links, icons, top sites, shortcuts,
  predictor, tab record and cache), at once when the browser is not running, else when it next stops or, if
  the orchestrator stopped first, at its next start: the request is kept on disk (`browser/wipe-history`).
  While it runs, its cache is cleared at once.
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
