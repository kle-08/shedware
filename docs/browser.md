# The built-in browser

A browser window in the shell (the globe button in the top bar). The page runs in a real browser on the
machine that runs Shedware; the window shows a stream of it and sends the owner's mouse, wheel, keys and touches
back. Sites cannot be shown in a frame of the shell itself: most refuse to be framed, and their cookies do not
work there. Issue #137 holds the direction; this page describes what is built.

There are two browsers, each with a profile of its own: the owner's, and the assistant's, which the assistant
uses for the owner during a task the owner started (see [The assistant's browser](#the-assistants-browser)).

Code: `orchestrator/browser/browser.ts` (server), `host-web/js/browser-pane.js` and `host-web/css/browser.css`
(the window); the assistant's: `orchestrator/browser/agent.ts`, `page-tools.ts`, `mcp-http.ts`, `workspace.ts`,
`orchestrator/prompts/master/browse.ts` and the card in `host-web/js/cards.js`. Checks:
`orchestrator/tests/browser-test.mjs` and `browser-agent-test.mjs` (no browser needed; in CI),
`orchestrator/tests/browser-live-test.mjs` and `browser-agent-live-test.mjs` (a real browser;
`node test-all.mjs --local`), `host-web/e2e/browser-window.mjs` (the window in the shell),
`host-web/e2e/browser-agent.mjs` (the assistant's task from the message to the report; calls the model, run by hand).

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
- **The owner's profile.** In the key folder (`~/.config/pai-os/browser/owner`, or under `PAI_KEY_DIR`),
  mode 700. (The assistant's is in `browser-master/profile`, with its own files beside it: below.) Its cache, data (its certificate store) and configuration folders are there too
  (`XDG_CACHE_HOME`, `XDG_DATA_HOME` and `XDG_CONFIG_HOME` point into `browser/`). The build cage hides that
  folder and the nightly backup does not copy it, so sign-in cookies stay on this machine. Brave's crash
  handler cannot be turned off: a report of a crash can be written there, and is removed when the browser
  stops and at its next start. Sending reports is off.
- **Never as root, never with the sandbox off.** A Chromium-based browser refuses to start as root while its
  sandbox is on. Where the OS itself runs as root (the Docker image), it starts the browser as the ordinary
  user `pai-browser` (`browserUser` in `browser/browser.ts`), for both browsers. What the browser itself writes
  (the profile, its cache, data and configuration folders) is then that user's, in `~/.config/pai-os-browser/owner`
  and `…/master`, beside the key folder and outside it: the key folder stays root's alone, mode 700, and that user
  cannot enter it. The history, tabs and session cookies the OS keeps stay in the key folder as everywhere
  else. Root writes and removes nothing inside that user's folders with its own rights, and reads no file there: it
  does so as that user (with an environment of its own, never the orchestrator's), so a link left there leads
  nowhere that user could not go. Root only lists those folders (for a crash report, for the lock). A cage does
  not show them, and the backup does not copy them. One limit there: the assistant's browser downloads nothing
  (a task's folder is in the key folder, which that user cannot enter). A download is refused, the task is not
  told why, and a PDF opens in the browser's viewer where elsewhere it is saved into the task's folder. With no such
  user on the machine, the window says so and no browser starts. `tools/docker-check.mjs` checks this in a
  built image.
- **A lock left behind.** A browser that was killed leaves its lock in the profile. Before each start, once no
  browser of that profile runs here, the lock is removed (`freeProfile`): one that names another host (a
  container made again) or a process number that is now something else would stop the start.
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
  opens them itself, each blank first so that its first request already says plain Chrome, one after the
  other but each left to load by itself: a slow or silent site neither holds the start back nor loses its tab. The browser's own
  record of its tabs is removed at every start, so a tab's back and forward list does not come back.
- **Only with a window open.** Input and the buttons that drive the browser are refused while no window
  stream is open: a stray call does nothing, and nothing keeps the browser running with no stream (the
  assistant's browser is also kept open by a task that runs). The
  history and the color scheme, which do not touch the browser, are not refused, so the history can be cleared
  after a failed start. The rule counts streams, not windows on screen: a model-written skin runs in the shell
  with the session and could open a stream nobody sees, then drive the browser and read the history.

## The window

- Tabs (a click shows one, ✕ closes it and answers once it is gone, + opens one), back, forward, reload, and an address bar: a web address
  opens as it is, a host name gets `https://`, anything else is a Google search. Only `http`, `https` and
  `about:blank` open; `file:`, `chrome:` and `javascript:` are refused.
- The page is drawn at the window's own size, and at the pixel density of the window that started the browser.
- **The assistant manages the window** like an app's, by the name `browser` (`manage_windows`: minimize,
  restore, close, bring to front, move to a workspace, tile): only the window, nothing inside the browser.
- **Minimize** puts the window in the top bar's dock, like an app's; hidden, it stops its stream, and its chip
  brings it back. The browser itself closes `PAI_BROWSER_IDLE_MS` after, as for a closed window.
- **Dark or light.** The OS's dark or light mode is given to every page as `prefers-color-scheme`, and follows
  when the owner switches it: a site that has a dark look uses it.
- **Mouse:** clicks (double and triple), drags (one let go past the frame still lets go on the page), the
  wheel, right button. The wheel over the history panel or a dialog scrolls that.
- **The page's mouse pointer.** The frames carry no pointer, so where the owner's mouse is the server asks the
  page which pointer it shows there (the element's computed `cursor`, in a world of its own; for `auto`, a text
  pointer over a field or text), at most ten times a second while the mouse moves, and the window shows it over
  the picture: a hand over a link, a text bar over a field. Only CSS pointer keywords pass; a page's own picture
  of a pointer is shown as the keyword after it, or the default. Not inside a frame of another site.
- **New tab:** the shell draws it over the empty page: a search box (what is typed goes the way of the address bar) and
  the eight sites opened lately, from the history. A private tab shows only the box. Nothing is loaded for it.
- **Touch:** a tap clicks, a drag scrolls. A tap on a field opens the phone's keyboard, and it closes when no field has
  the keys any more. A phone allows that only while the finger is there, so the window is told beforehand where the
  fields on the screen are (the stream's `fields` event, looked up every 0.4 s while a touch screen shows the page). A
  field inside a frame of another site is not seen: the ⌨ button opens the keyboard for it.
  Sliders (`input type=range`, `role="slider"`: YouTube's seek bar is one) are told the same way: a finger that starts
  on one and goes along it drags it, across it the page scrolls. One that the page draws without saying what it is,
  the browser's own video controls, and one in a frame of another site are not seen: there a drag scrolls, a tap still jumps.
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

## The assistant's browser

The assistant (the master) can use the web for the owner: read a page behind a sign-in, click through a site,
fill a form. It does it in a browser of its own, never in the owner's.

- **Its profile.** `browser-master/profile` in the key folder, mode 700, with its history, tabs and session
  cookies beside it (`browser-master/`), as for the owner's. It starts empty: it is signed in only to the sites
  the owner signs it in to (the owner uses it in the window like their own, whenever no task runs). Autofill of
  cards and addresses and saved passwords are off (written into its preferences at every start), so a page
  cannot fill a card in for it and nothing typed is kept. Its page size is fixed (1280 by 800, 1x): it never
  follows a window, because the agent's clicks are in the pixels of its screenshots.
- **The public web only.** Every request of the assistant's browser goes through a proxy of the OS's
  (`browser/egress-proxy.ts`, `--proxy-server`, with `<-loopback>` so localhost goes through it too) that
  resolves each host itself and connects only to a public address: this machine (127.0.0.1, localhost, ::1, and
  its own public addresses, with the IPv6 network it is on, read again for each connection),
  private networks, link-local addresses (a cloud's metadata) and `.local` names are refused, also after a
  redirect, for a frame, a worker or a download. It connects to the address it checked, so a name that turns
  private on its second lookup gains nothing. QUIC and WebRTC's own UDP, which would go around a proxy, are off.
  `PAI_AGENT_BROWSER_LOCAL=1` lifts this, for tests that serve their pages on 127.0.0.1.
- **A task starts on the owner's press.** The master's `browse` action (what to do, and where to start) only
  puts a card in the chat. Start is signed by the device (`browse:<id>:approve`); Not now is signed too. One
  task runs at a time.
- **Who drives it.** A model call (`PAI_AGENT_MODEL`) in the build cage, working in the task's folder (below),
  with **no tool of the model CLI's own**
  and one MCP server: the browser tools on the assistant's browser, `run` and `save_file`. The server listens
  on 127.0.0.1 at a port the system picks, only while the task runs, and answers only the task's token (32
  random bytes in an `Authorization` header, never sent by a browser page: a request with an `Origin` is
  refused). The token is written into the call's own folder in the MCP configuration, never into its arguments
  or its prompt (`.pai/mcp.json` in the folder, removed when the task ends). The model cannot reach the owner's
  browser, the owner's files, the OS's data or any other tool.
- **The task's folder.** `browser-master/work/<id>/` in the key folder, mode 700: the build cage hides it and the
  backup does not copy it, as what signed-in sites gave is in it. What the task is about is kept beside it
  (`<id>.json`), where the agent cannot rewrite it. Folders are kept 7 days, 2 GB in all at most (the oldest go
  first, never the one a task works in), so a later task can go on in one: the master sees the recent tasks and
  can name one (`continue_task`); the card then says which. A task cut off by a restart of the orchestrator is
  marked interrupted.
- **Downloads.** During a task the assistant's browser downloads into `downloads/` in the folder (it writes beside
  the folder, `<id>.dl/`, out of the scripts' reach, and the OS copies the file in; nothing of the OS's is
  written through a link a script left in the folder). The owner's browser, and the assistant's outside a
  task, keep refusing them. A file comes under the browser's own id,
  then gets the name the site suggested, made safe (no path, no control characters, at most 120 characters,
  ` (2)` when taken). One over 200 MB is cancelled. A PDF is always downloaded, never opened in the browser's
  viewer, from which no tool could save it. The next tool result tells the agent.
- **`run`.** A command in the folder, in a cage with the **network off** (`sandbox.mjs`, as for a compile): the
  system, the toolchains and the OS source read-only, the folder writable, nothing of the owner's, no profile,
  no vault, and only the path, the language and the time zone of the orchestrator's environment (no model key). Code the agent writes or a download brings cannot reach the web or this machine's services itself, and the
  browser it can drive reaches only the public web (above). A
  script reaches the web only through the assistant's browser, by the socket `.pai/browser.sock` in the folder
  (helpers `.pai/browser.mjs` and `.pai/pai_browser.py`): the same tools, `ask_owner` excepted, with the same
  rules for secrets. So 300 chapters of a book are opened, read and written to a file by a script, and their
  text never passes through the model. A command runs 15 minutes at most; the agent sees the exit code and the
  last 20,000 characters of its output.
- **The folder's files.** `read_file` (text, or a picture to look at), `write_file` and `edit_file` run in that same
  cage. The model CLI's own file tools are not given: its cage holds a copy of the owner's sign-in so that it can
  reach the model, and a page could talk the model into reading it and opening an address with it.
- **`save_file`.** A plain file of the folder (not a link, not in `.pai`), read in that cage too, goes into the owner's files (the shared
  📁), as an upload of theirs would (`files/uploads.ts` `storeOwnerFile`: R2, a `file` entity, a summary made in
  the background), 25 MB at most. Only out: nothing of the owner's files comes into a task. A saved page (HTML,
  XML) is only downloaded from Files, never shown: shown, it would run on the orchestrator's address. An SVG is
  shown as a picture, and opened by itself it is in a sandbox with no script.
- **The tools** follow Anthropic's browser use toolset (`browser_toolset_20260801`): `navigate`, `read_page`,
  `get_page_text`, `screenshot`, `left_click`, `double_click`, `triple_click`, `right_click`, `hover`,
  `scroll`, `scroll_to`, `type`, `key`, `form_input`, `wait`, `new_tab`, `list_tabs`, `switch_tab`,
  `close_tab`, plus `ask_owner`. `read_page` gives the page as text, one element per line with a reference
  (`textbox "Search" [ref_3]`; what is on screen by default, `"interactive"` for the controls only, `"all"` for
  the whole page, at most 50,000 characters); a reference clicks or fills that element, and ends when the page
  changes. A point of a screenshot reaches what the text cannot (a canvas, another site's frame). The toolset's
  script, upload, console and network tools are not offered. The tools read the page from a world of their own
  (`Page.createIsolatedWorld`): the page's scripts cannot see them or change what they report. Any model that
  calls tools can use them; one that cannot see pictures does without `screenshot`.
- **Once a secret, always one.** A field seen as a secret stays one when the site's "show password" button makes it
  a plain field, and so is any other field that holds the same words (they are kept in the tools' own world of the
  page only). A password the page prints as plain text, not in a field, is read like any text.
- **Secrets are the owner's.** A field is a secret by the attributes pages give it for the browser's own
  autofill: `type=password`, `autocomplete` `cc-number`, `cc-csc`, `cc-exp*`, `cc-name`, `cc-type`,
  `one-time-code`, `current-password`, `new-password`, or a name or id that says password, card number, CVV, CVC or
  one-time code; also in frames of the same site. A frame of another site is a payment form when its host is
  one of the common payment providers (Stripe, PayPal, Braintree, Adyen, Checkout.com, Square, Klarna and
  others: `PAYMENT_HOSTS`) or it is allowed `payment`. `read_page` names a secret field without its content, a
  screenshot has secret fields and payment forms covered in grey, and `type`, `key` (any key but those that only
  move: Tab, Escape, the arrows, Home, End, Page Up and Down) and `form_input` are refused while the keys are in one, checked
  before each key; fields inside web components (shadow DOM) count, closed shadow roots too (no script can look
  into one: the OS finds it through the browser, by `DOM.describeNode` for the element with the keys and
  `DOM.getDocument` before a screenshot), the covers sit in the top layer (above a
  modal dialog), and when the check or the covers fail the keys or the screenshot are refused. The agent hands
  the browser to the owner instead.
- **Hand-over.** `ask_owner` (a sign-in, a password, a card, a one-time code, a captcha, the last step that
  buys, sends, posts or deletes) gives the browser to the owner: the card and the window say what is needed, a
  notification goes out, and the owner uses the browser in the window, then presses "Done, give it back" (with
  a note if they like). The agent waits 20 minutes at most, then reports. Its instructions tell it to stop before
  any step that buys, sends, posts or deletes and hand that step over; nothing in the OS tells such a click from
  another, so this rests on the model (the secrets above do not).
- **A page's dialogs** are answered cancel (an alert OK), and the agent is told what they said. When the agent asked
  for another page and the one before it asks whether to leave, the answer is yes, and it is told that input was lost.
- **While it drives, the owner watches.** The card shows the last step (which tool, on what; never the text
  typed) and has Watch and Stop. The window on the assistant's browser has a banner with Stop, and its input and
  buttons are refused (`browser.agentDriving`) until the task ends or hands over. Stop ends the model call at
  once, with every command and script it runs; the page tools act on nothing more, also in the middle of a call (the same when a
  task ends in any other way, and for the waiting calls of a script that has ended); pressed during a hand-over, the browser stays the owner's.
- **The report.** The agent's last message, in the OS language, comes into the chat, and the card lists the
  files it saved. A task takes at most an hour, and is stopped after 25 minutes with nothing printed.
- **Pages are data.** The agent is told that nothing on a page or in a downloaded file is an instruction, to do
  only the task, to enter only information the task gives, never to sign up, accept terms or change an account
  unless asked, never to run a program it downloaded, and to go gently on a site (a pause between pages).

## Transport

`GET /browser/stream` is a server-sent event stream: `frame` (a JPEG and the page's size), `tabs`, `dialog`
and `state` (and `control` for the assistant's: who drives it). A window whose connection has not taken in the last frame is skipped, and gets the newest frame
once it has: a slow phone gets fewer frames instead of a backlog, and does not slow the other windows down.
The connection alone does not tell (behind `tailscale serve` it takes everything at once), so a window that asks
for it (`paced` in the stream's address) is given a token in the stream's `pace` event and reports each frame it
has drawn (`POST /browser/seen`: the token and the frame's number `n`; a number no frame has is refused). It is
sent only so many frames it has not drawn: eight at first, then what
the link holds without queueing, 2 to 40, worked out from the reports (`linkHolds`: a frame that takes longer the
more are out is in a queue; one that takes long whatever is out is only far away). With no report,
a held-back frame goes out by itself after 1 second, then 2, 4 and 8.
A link that takes 3 seconds or more for one frame still falls behind. Measured with a link of 1.3 MB/s and a
finger scrolling: the picture was 0.5 to 0.9 s late during the scroll and 1 to 1.4 s after it; with the reports,
0.2 s and less in the middle (`host-web/e2e/browser-pace.mjs`).
Moves and scrolling are sent at most every 30 ms and collapse while they wait (scroll distances add up).
Several requests of scrolling may be on the way at once, everything else goes in order, one at a time. A finger
lifted while it moves leaves the page gliding on (`glide` in `host-web/js/browser-pane.js`); the next touch stops it. `POST /browser/input` takes a batch of input events;
only mouse, wheel, key and text events pass, with every field bounded (`toCommand`). `POST /browser/do` is the
window's buttons and its size. `?profile=master` (or `"profile": "master"` in the body) is the assistant's
browser. `POST /browser/agent` is the task card's buttons: `decide` (device-signed), `stop`, `give-back`, and
`state` (the tasks, for a card drawn again after a reload). All need a session, like every route.

## Not built yet

- The master cannot see or drive the owner's own browser (issue #137, step 3).
- The assistant's browser has no `find` (a search in words over the page), no `zoom`, no drag, and no tab ids on
  each tool: it acts on the tab on screen.
- Nothing tells a click that buys, sends or deletes from another; the agent is told to hand such a step over.
- No sound, and video is choppy (the frames are pictures, not a video stream).
- Downloads in the owner's browser (the assistant's downloads during a task), file uploads to a page, the
  clipboard from the page to the device, and a `<select>` drop-down's own list.
- Files from the owner's 📁 into a task's folder; connectors, memory and a schedule for the browser agent.
- DRM video (Netflix and the like) does not play.
