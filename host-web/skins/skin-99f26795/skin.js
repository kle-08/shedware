// SKIN: neo-brutalism. Flat cream ground (near-black in the dark mode), four loud flat colours, a solid 3px
// border and a hard 5px/5px shadow on every block, square corners. No gradients, no glass, no soft shadows.
//
// Layout note: #rail stays inside #ws in the DOM but is fixed: a bar along the bottom edge of the screen, in a
// margin reserved under #ws. Its toggle folds it down to a thin strip (.nb-bar-closed on #os) and back.
export const initSkin = (core) => {
  const { getShell, getWorkspaces, activeWs, switchWs, clearWidgetApps, mountWidgetApp, shellQuery, sysCard, t } = core;
  const $ = (s) => document.querySelector(s);
  const el = (tag, cls, text) => {
    const n = document.createElement(tag);
    if (cls) n.className = cls;
    if (text != null) n.textContent = text;
    return n;
  };

  // ---------- stylesheet ----------
  const CSS = `
/* One flat set per mode. The --nb-u-* values are the owner's own palette, when there is one.
   --nb-ink draws every border and shadow: black on cream, cream on near-black. */
#os.light {
  --bg: var(--nb-u-bg, #fff3d6); --ground: var(--nb-u-bg, #fff3d6);
  --surface: var(--nb-u-surface, #fffdf6); --surface-2: var(--nb-u-surface, #ffe9b8);
  --fg: var(--nb-u-fg, #000000); --muted: var(--nb-u-muted, #4a4336);
  --line: var(--nb-u-line, #000000); --line-2: var(--nb-u-line, #000000);
  --accent: var(--nb-u-accent, #1557d6);
  --nb-ink: var(--nb-u-line, #000000); --nb-on: #000000;
  --nb-yellow: #ffd91a; --nb-pink: #ff6bb5; --nb-green: #3ddc68; --nb-blue: #4d9bff;
}
#os:not(.light) {
  --bg: var(--nb-u-bg, #17151c); --ground: var(--nb-u-bg, #17151c);
  --surface: var(--nb-u-surface, #26232e); --surface-2: var(--nb-u-surface, #34303f);
  --fg: var(--nb-u-fg, #fff3d6); --muted: var(--nb-u-muted, #c9bfa8);
  --line: var(--nb-u-line, #fff3d6); --line-2: var(--nb-u-line, #fff3d6);
  --accent: var(--nb-u-accent, #6eb0ff);
  --nb-ink: var(--nb-u-line, #fff3d6); --nb-on: #000000;
  --nb-yellow: #ffd91a; --nb-pink: #ff6bb5; --nb-green: #3ddc68; --nb-blue: #4d9bff;
}
#os {
  --nb-font: "Be Vietnam Pro", "Space Grotesk", Inter, "Helvetica Neue", Arial, "Liberation Sans", system-ui, sans-serif;
  --nb-border: 3px solid var(--nb-ink);
  --nb-shadow: 5px 5px 0 0 var(--nb-ink);
  --nb-safe: env(safe-area-inset-top, 0px);
  --nb-foot: env(safe-area-inset-bottom, 0px);
  --nb-top: 68px;
  --nb-nav: 66px;
  --nb-side: 24px;
  display: flex; flex-direction: column; align-items: stretch; gap: 0;
  background: var(--wallpaper, var(--bg)); color: var(--fg);
}
#os::before, #os::after { background: none; }
#topbar, #rail, #stage, #may { font-family: var(--nb-font); }

/* square corners everywhere, except inside the kernel's own command bar */
#topbar, #topbar *, #rail, #rail *, #stage, #stage *, #windows > *, #may, #may-show,
#may *:not(#cmd-mount):not(#cmd-mount *),
#os .launcher-sheet, #os .launcher-sheet *, #os .voice-bubble, #os .voice-bubble * { border-radius: 0 !important; }

/* ---- top bar ---- */
#topbar {
  position: relative; flex: none; box-sizing: border-box;
  display: flex; flex-flow: row nowrap; align-items: center; gap: 12px;
  width: auto; min-height: 0; max-height: none; height: calc(var(--nb-safe) + var(--nb-top));
  margin: 0; padding: var(--nb-safe) var(--nb-side) 0;
  background: var(--bg); color: var(--fg);
  border: 0; border-bottom: var(--nb-border); box-shadow: none;
  -webkit-backdrop-filter: none; backdrop-filter: none;
}
#topbar .brand {
  flex: none; box-sizing: border-box; height: 40px; margin: 0 6px 0 0; padding: 0 14px; max-width: none;
  display: flex; align-items: center; gap: 0;
  background: var(--nb-yellow); color: var(--nb-on);
  border: var(--nb-border); box-shadow: var(--nb-shadow);
}
#topbar .brand > span[data-i18n="brand"] {
  font: 800 20px/1 var(--nb-font); letter-spacing: -.02em; white-space: nowrap;
  color: inherit; -webkit-text-fill-color: currentColor; background: none; text-shadow: none;
}
#topbar .brand .orb, #topbar .brand .sep { display: none; }
/* The rail already names the open workspace; keep the text for assistive tech only. */
#topbar .brand #ws-name {
  position: absolute; width: 1px; height: 1px; margin: 0; padding: 0;
  overflow: hidden; clip-path: inset(50%); white-space: nowrap;
}
#topbar .spacer { flex: 1 1 0; min-width: 0; }
#topbar .activity-wrap, #topbar .notif-wrap { position: relative; min-width: 0; margin: 0; }
#topbar .activity-wrap { flex: 0 1 auto; max-width: 30%; }
#topbar .notif-wrap { flex: 0 1 auto; max-width: 24%; }
#topbar .activity-chip {
  box-sizing: border-box; max-width: 100%; min-width: 0; height: 38px; margin: 0; padding: 0 10px;
  display: flex; align-items: center; gap: 8px;
  background: var(--surface); color: var(--fg);
  border: var(--nb-border); box-shadow: var(--nb-shadow);
  font: 600 13px/1.4 var(--nb-font); cursor: pointer;
}
#topbar .notif-btn { background: var(--nb-pink); color: var(--nb-on); }
#topbar .act-latest, #topbar .notif-latest { min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; color: inherit; }
#topbar .act-dot, #topbar .notif-ic { flex: none; color: inherit; }
#topbar .act-dot { box-shadow: none; }
#topbar .running-dock { min-width: 0; flex: 0 4 auto; gap: 10px; padding: 3px 6px 6px 0; overflow-x: auto; overflow-y: hidden; scrollbar-width: none; }
#topbar .running-dock > * { flex: none; background: var(--surface); color: var(--fg); border: var(--nb-border); box-shadow: var(--nb-shadow); }
#topbar > .icon-btn {
  flex: none; box-sizing: border-box; width: 38px; height: 38px; min-width: 0; min-height: 0; margin: 0; padding: 0;
  align-items: center; justify-content: center;
  background: var(--nb-yellow); color: var(--nb-on);
  border: var(--nb-border); box-shadow: var(--nb-shadow); cursor: pointer;
}
#topbar > #apps-btn { background: var(--nb-pink); }
#topbar > #files-btn { background: var(--nb-green); }
#topbar > #browser-btn { background: var(--nb-blue); }
/* The tools never give way: the activity line and the running apps shrink first, the buttons stay whole. */
#topbar > .icon-btn:not([hidden]) {
  display: inline-flex !important; position: static !important; visibility: visible !important; opacity: 1 !important;
  pointer-events: auto !important; transform: none !important; clip-path: none !important;
}
#topbar > .icon-btn svg { flex: none; display: block; width: 20px; height: 20px; stroke: currentColor; stroke-width: 2.4; stroke-linecap: square; stroke-linejoin: miter; }
#topbar > #apps-btn svg path { stroke-width: 4; }
#topbar .clock {
  flex: none; box-sizing: border-box; height: 38px; margin: 0; padding: 0 10px;
  display: flex; align-items: center;
  background: var(--surface); color: var(--fg); border: var(--nb-border); box-shadow: var(--nb-shadow);
  font: 800 15px/1 var(--nb-font); font-variant-numeric: tabular-nums; white-space: nowrap;
}
#topbar .activity-panel {
  position: absolute; top: calc(100% + 12px); left: 0; right: auto; bottom: auto;
  max-width: min(420px, calc(100vw - 32px)); max-height: 60vh; overflow: auto;
  background: var(--surface); color: var(--fg);
  border: var(--nb-border); box-shadow: var(--nb-shadow);
  -webkit-backdrop-filter: none; backdrop-filter: none;
}
#topbar .notif-readall {
  margin: 0 5px 5px 0; padding: 4px 8px; background: var(--nb-green); color: var(--nb-on);
  border: var(--nb-border); box-shadow: var(--nb-shadow); font: 700 12px/1.4 var(--nb-font);
}

/* ---- rail: a bar of blocks along the bottom edge ---- */
/* --nb-pad-l / --nb-pad-r are set by fit() where the chat or its floating button lies over an end of the bar */
#os.nb-bar-closed { --nb-nav: 34px; }
#os #ws { margin-bottom: calc(var(--nb-nav) + var(--nb-foot)); }
#rail {
  position: fixed !important; z-index: 0;
  top: auto !important; left: 0 !important; right: 0 !important; bottom: 0 !important;
  width: auto !important; min-width: 0; max-width: none;
  height: calc(var(--nb-nav) + var(--nb-foot)) !important; min-height: 0; max-height: none;
  box-sizing: border-box; margin: 0 !important;
  padding: 0 var(--nb-pad-r, calc(var(--nb-side) + 5px)) var(--nb-foot) var(--nb-pad-l, var(--nb-side)) !important;
  display: flex !important; flex-flow: row nowrap; align-items: center; justify-content: flex-start; gap: 10px;
  transform: none !important; visibility: visible; opacity: 1; overflow: hidden;
  background: var(--bg); color: var(--fg);
  border: 0; border-top: var(--nb-border); box-shadow: none;
  -webkit-backdrop-filter: none; backdrop-filter: none;
}
/* The OS hangs its own "New workspace" and settings buttons on the end of the rail. Both are already on screen in
   this look (the green add button here, the yellow gear in the top bar), so only this skin's blocks are shown. */
#rail > :not(.nb-eyebrow):not(.nb-list):not(.nb-add):not(.nb-date):not(.nb-toggle) { display: none !important; }
#rail .nb-eyebrow, #rail .nb-date { display: none; }
/* the names scroll when there are many; the add button is outside the scroller, always in view */
#rail .nb-list {
  flex: 0 1 auto; min-width: 0; box-sizing: border-box; margin: 6px 0 0; padding: 0 6px 6px 0;
  display: flex; flex-flow: row nowrap; align-items: stretch; gap: 12px;
  overflow-x: auto; overflow-y: hidden; scrollbar-width: none; overscroll-behavior: contain;
}
#rail .nb-list::-webkit-scrollbar { display: none; }
#rail .wsitem, #rail .nb-add {
  flex: none; box-sizing: border-box; width: auto; min-width: 0; max-width: 260px; height: 40px; min-height: 0; margin: 0; padding: 0 12px;
  display: flex; align-items: center; justify-content: flex-start; gap: 10px;
  background: var(--surface); color: var(--fg);
  border: var(--nb-border); box-shadow: var(--nb-shadow); transform: none;
  font: 700 14px/1.3 var(--nb-font); letter-spacing: 0; text-transform: none; text-align: left; white-space: nowrap; cursor: pointer;
}
#rail .wsitem::before, #rail .wsitem::after { content: none; }
#rail .nb-swatch { flex: none; box-sizing: border-box; width: 16px; height: 16px; background: var(--nb-c); border: var(--nb-border); }
#rail .wsitem .wname { flex: 0 1 auto; min-width: 0; display: block; color: inherit; font: inherit; max-width: none; overflow: hidden; text-overflow: ellipsis; }
#rail .wsitem:hover { background: var(--surface-2); }
#rail .wsitem.active { background: var(--nb-c); color: var(--nb-on); font-weight: 800; }
#rail .wsitem.active .nb-swatch { background: var(--nb-on); border-color: var(--nb-on); }
#rail .nb-add { background: var(--nb-green); color: var(--nb-on); }
#rail .nb-add svg, #rail .nb-toggle svg { flex: none; width: 16px; height: 16px; }
#rail .nb-toggle {
  flex: none; box-sizing: border-box; width: 40px; min-width: 0; height: 40px; min-height: 0; margin: 0 0 0 auto; padding: 0;
  display: flex; align-items: center; justify-content: center; gap: 10px;
  background: var(--surface); color: var(--fg); border: var(--nb-border); box-shadow: var(--nb-shadow);
  font: 800 13px/1.3 var(--nb-font); white-space: nowrap; cursor: pointer;
}
#rail .nb-toggle-name { display: none; min-width: 0; overflow: hidden; text-overflow: ellipsis; }
#rail .nb-1, #stage .nb-1 { --nb-c: var(--nb-yellow); }
#rail .nb-2, #stage .nb-2 { --nb-c: var(--nb-pink); }
#rail .nb-3, #stage .nb-3 { --nb-c: var(--nb-green); }
#rail .nb-4, #stage .nb-4 { --nb-c: var(--nb-blue); }
/* folded: the whole strip is the button that opens it again, in the open workspace's colour */
#os.nb-bar-closed #rail { padding: 0 !important; }
#os.nb-bar-closed #rail > :not(.nb-toggle) { display: none; }
#os.nb-bar-closed #rail .nb-toggle {
  flex: 1 1 auto; width: 100%; height: 100%; margin: 0; border: 0; box-shadow: none; transform: none;
  padding: 0 var(--nb-pad-r, var(--nb-side)) var(--nb-foot) var(--nb-pad-l, var(--nb-side));
  background: var(--nb-c, var(--nb-yellow)); color: var(--nb-on);
}
#os.nb-bar-closed #rail .nb-toggle svg { transform: rotate(180deg); }
#os.nb-bar-closed #rail .nb-toggle-name { display: block; }

/* a pressed button lands on its own shadow */
#topbar > .icon-btn:not([hidden]):active { transform: translate(5px, 5px) !important; box-shadow: none; }
#topbar .activity-chip:active, #rail .wsitem:active, #rail .nb-add:active, #rail .nb-toggle:active,
#may .may-head .icon-btn:active, #may .may-tab:active { transform: translate(5px, 5px); box-shadow: none; }
#topbar button:focus-visible, #may .may-head button:focus-visible, #may .may-tab:focus-visible, #may-show:focus-visible { outline: 3px solid var(--accent); outline-offset: 0; }
#rail .wsitem:focus-visible, #rail .nb-add:focus-visible, #rail .nb-toggle:focus-visible { outline: 3px solid currentColor; outline-offset: -8px; }

/* ---- page body ---- */
#ws { display: flex; flex: 1 1 0; width: auto; min-height: 0; min-width: 0; }
#stagewrap { flex: 1 1 0; width: auto; min-width: 0; min-height: 0; background: none; }
@media (min-width: 641px) {
  #ws { flex-direction: row; }
  #os.dock-bottom #ws { flex-direction: column; }
  #os.dock-left #may { order: -1; }
}
@media (min-width: 1000px) {
  #rail .nb-eyebrow { display: block; flex: none; margin-right: 6px; font: 800 13px/1.4 var(--nb-font); letter-spacing: .06em; color: var(--fg); }
}
@media (min-width: 1200px) {
  #rail .nb-date {
    display: flex; align-items: center; flex: none; box-sizing: border-box; height: 40px; margin: 0 6px 0 auto; padding: 0 12px;
    background: var(--nb-blue); color: var(--nb-on); border: var(--nb-border); box-shadow: var(--nb-shadow);
    font: 700 14px/1.4 var(--nb-font); white-space: nowrap;
  }
  #rail .nb-toggle { margin-left: 0; }
}
/* a passing instruction lies over the bar until it is tapped or times out */
#rail .nb-date.notice {
  display: flex; align-items: center; position: absolute; inset: 0; z-index: 1; box-sizing: border-box; height: auto; margin: 0;
  padding: 0 var(--nb-pad-r, var(--nb-side)) var(--nb-foot) var(--nb-pad-l, var(--nb-side));
  background: var(--nb-yellow); color: var(--nb-on); border: 0; box-shadow: none;
  font: 700 13px/1.35 var(--nb-font); white-space: normal; cursor: pointer;
}
#stage {
  box-sizing: border-box; background: none; color: var(--fg);
  overflow-x: hidden; overflow-y: auto; padding: 24px calc(var(--nb-side) + 5px) 84px var(--nb-side);
}

/* home: greeting and time as big blocks across the top, the widget board below */
#stage.home { display: block; }
#stage .nb-front { display: flex; flex-direction: column; align-items: stretch; gap: 28px; min-width: 0; }
#stage .nb-lead { display: flex; flex-direction: column; gap: 22px; min-width: 0; }
#stage .nb-board { min-width: 0; }
#stage .soft-row { width: 100%; max-width: none; margin: 0; }
#stage .hero {
  display: flex; flex-flow: row wrap; align-items: stretch; gap: 22px;
  width: auto; max-width: none; margin: 0; padding: 0; text-align: left; background: none; border: 0; box-shadow: none;
}
#stage .greet, #stage .nb-time { box-sizing: border-box; min-width: 0; margin: 0; border: var(--nb-border); box-shadow: var(--nb-shadow); color: var(--nb-on); }
#stage .greet {
  flex: 1 1 320px; display: flex; align-items: center; padding: 22px 24px; background: var(--nb-yellow);
  font: 800 38px/1.15 var(--nb-font); letter-spacing: -.02em;
  -webkit-text-fill-color: currentColor; text-shadow: none; overflow-wrap: anywhere; text-wrap: balance;
}
#stage .nb-time { flex: 0 1 auto; padding: 16px 22px; background: var(--nb-pink); }
#stage .htime {
  margin: 0; font: 800 44px/1.1 var(--nb-font); letter-spacing: -.02em;
  font-variant-numeric: tabular-nums; color: inherit; text-shadow: none;
}
#stage .nb-hdate { margin-top: 6px; font: 700 14px/1.4 var(--nb-font); }
#stage .home-hint {
  box-sizing: border-box; position: static; transform: none; width: auto; max-width: none; margin: 0; padding: 12px 16px;
  text-align: left; font: 500 15px/1.5 var(--nb-font); color: var(--fg); opacity: 1;
  background: var(--surface); border: var(--nb-border); box-shadow: var(--nb-shadow);
}

/* widgets: an app keeps the plain surface it was drawn for, the OS's own tiles take a colour */
/* The top edge is painted by a shadow, not a border: a border there would push the core's grip down off the
   tile's edge. The three hard shadows together look exactly like the 3px border and 5px/5px block elsewhere. */
#stage .soft {
  background: var(--surface); color: var(--fg); border: var(--nb-border); border-top: 0;
  box-shadow: 0 -3px 0 0 var(--nb-ink), 5px 2px 0 0 var(--nb-ink), 5px 5px 0 0 var(--nb-ink);
  -webkit-backdrop-filter: none; backdrop-filter: none;
}
#stage .soft:not(.soft-app) { background: var(--nb-c); color: var(--nb-on); }
#stage .soft .s-label { font: 700 12px/1.5 var(--nb-font); letter-spacing: .04em; color: inherit; }
#stage .soft .s-val { font-family: var(--nb-font); font-weight: 800; color: inherit; }
#stage .wgrip { color: inherit; } /* its place, size and bar are the core's */

/* workspace pages: cards with a coloured title bar */
#stage.work { display: grid; grid-template-columns: minmax(0, 1fr); grid-auto-rows: auto; align-content: start; gap: 28px; }
.nb-wide #stage.work { grid-template-columns: repeat(2, minmax(0, 1fr)); }
#stage.work > * { grid-column: 1 / -1; min-width: 0; }
.nb-wide #stage.work > .pane:not(.wide) { grid-column: auto; }
#stage .pane, #stage.work > :not(.pane) {
  box-sizing: border-box; margin: 0; background: var(--surface); color: var(--fg);
  border: var(--nb-border); box-shadow: var(--nb-shadow);
  -webkit-backdrop-filter: none; backdrop-filter: none;
}
#stage .pane { padding: 0; }
#stage .pane-head {
  display: flex; align-items: center; gap: 10px; height: auto; padding: 10px 14px;
  background: var(--nb-c); color: var(--nb-on); border: 0; border-bottom: var(--nb-border);
}
#stage .pane-head .ttl { flex: 1 1 auto; min-width: 0; overflow-wrap: anywhere; font: 800 19px/1.25 var(--nb-font); letter-spacing: -.01em; color: inherit; }
#stage .pane-head .tag { flex: none; max-width: 50%; overflow: hidden; text-overflow: ellipsis; padding: 0; background: none; border: 0; font: 700 12px/1.4 var(--nb-font); color: inherit; }
#stage .pane-body { padding: 16px; background: none; font-size: 15px; line-height: 1.55; overflow-wrap: anywhere; }
#stage .w-clock, #stage .w-count { font-family: var(--nb-font); font-weight: 800; color: var(--fg); }
#stage .w-sub { color: var(--muted); }
#stage .w-mini { list-style: none; margin: 10px 0 0; padding: 0; }
#stage .w-mini li { margin: 0; padding: 9px 0; background: none; border: 0; border-top: var(--nb-border); color: var(--fg); }

/* app windows */
#stagewrap #windows > * { border: var(--nb-border); box-shadow: var(--nb-shadow); -webkit-backdrop-filter: none; backdrop-filter: none; }

/* ---- chat (place and size belong to the OS) ---- */
#may {
  background: var(--bg); color: var(--fg); border: 0 solid var(--nb-ink); box-shadow: none;
  -webkit-backdrop-filter: none; backdrop-filter: none;
}
#os.dock-right #may { border-left-width: 3px; }
#os.dock-left #may { border-right-width: 3px; }
#os.dock-bottom #may { border-top-width: 3px; }
#os.dock-float #may { border-width: 3px; box-shadow: var(--nb-shadow); }
#may .may-head { background: var(--nb-blue); color: var(--nb-on); border: 0; border-bottom: var(--nb-border); }
#may .may-head .ttl { font: 800 18px/1.25 var(--nb-font); color: inherit; }
#may .may-head .may-status, #may .may-head .grip { color: inherit; }
#may .may-head .pane-ctrl { gap: 12px; margin-right: 5px; }
#may .may-head .icon-btn, #attach-clear, #may .attach-btn, #may .voice-btn, #may .may-model {
  background: var(--surface); color: var(--fg); border: var(--nb-border); box-shadow: var(--nb-shadow);
}
#may .attach-btn { background: var(--nb-green); color: var(--nb-on); }
#may .voice-btn { background: var(--nb-pink); color: var(--nb-on); }
#may .may-model { font-family: var(--nb-font); font-weight: 700; }
#may .may-tabs { box-sizing: border-box; gap: 14px; padding: 12px 17px 12px 12px; background: transparent; border: 0; box-shadow: none; }
#may .may-tab { background: var(--surface); color: var(--fg); border: var(--nb-border); box-shadow: var(--nb-shadow); font-family: var(--nb-font); font-weight: 700; }
#may .may-tab.active { background: var(--nb-yellow); color: var(--nb-on); }
#may .may-thread, #may .may-activity { background: transparent; }
#may .may-search-input { background: var(--surface); color: var(--fg); border: var(--nb-border); box-shadow: var(--nb-shadow); }
#may .may-composer {
  box-sizing: border-box; width: auto; margin: 10px 17px max(16px, env(safe-area-inset-bottom, 0px)) 12px;
  background: var(--surface); border: var(--nb-border); box-shadow: var(--nb-shadow);
}
#may .may-compose { gap: 10px; }
/* the empty chat's own line, and any other faint text set straight on the ground (marked by inkThread) */
#may-thread:empty::before, #may-thread:empty::after { color: var(--muted); opacity: 1; }
#os #may-thread .nb-inked { color: var(--muted) !important; -webkit-text-fill-color: currentColor; }
#os #may-thread .nb-solid { opacity: 1 !important; }
#may-show { background: var(--nb-pink); color: var(--nb-on); border: var(--nb-border); box-shadow: var(--nb-shadow); -webkit-backdrop-filter: none; backdrop-filter: none; }
/* where the OS hangs it from the bottom edge, it hangs above the bar instead */
#may-show { margin-bottom: calc(var(--nb-nav) + var(--nb-foot)); }
/* While the open chat shows its own minimise control, the floating button would only cover its messages. */
#os.nb-chat-open #may-show { visibility: hidden !important; pointer-events: none !important; }

/* ---- app and file sheets, the dictation bubble ---- */
#os .launcher-sheet, #os .voice-bubble {
  background: var(--bg); color: var(--fg); border: var(--nb-border); box-shadow: var(--nb-shadow);
  font-family: var(--nb-font); -webkit-backdrop-filter: none; backdrop-filter: none;
}
#os .launcher-head { font-family: var(--nb-font); font-weight: 800; color: var(--fg); gap: 12px; }
#os .launcher-head .icon-btn { background: var(--nb-pink); color: var(--nb-on); border: var(--nb-border); box-shadow: var(--nb-shadow); }
#os .launcher-head #files-upload { background: var(--nb-green); }
#os .launcher-grid { gap: 16px; padding-right: 8px; padding-bottom: 8px; }
#os .launcher-grid > button { background: var(--surface); color: var(--fg); border: var(--nb-border); box-shadow: var(--nb-shadow); }
#os .voice-bubble-acts { gap: 12px; }
#os .voice-bubble-btn { background: var(--surface); color: var(--fg); border: var(--nb-border); box-shadow: var(--nb-shadow); font-family: var(--nb-font); font-weight: 700; }
#os .voice-bubble-btn.primary { background: var(--nb-green); color: var(--nb-on); }

@media (max-width: 1240px) {
  #topbar .notif-latest { display: none; }
  #topbar .notif-wrap { flex: none; max-width: none; }
}
/* phone: the name and the clock on one line, the tools on the next, everything below in one column */
@media (max-width: 640px) {
  #os { --nb-top: 112px; --nb-nav: 62px; --nb-side: 14px; }
  #topbar { gap: 9px; padding-top: calc(var(--nb-safe) + 54px); }
  #topbar .brand { position: absolute; left: var(--nb-side); top: calc(var(--nb-safe) + 10px); height: 38px; margin: 0; }
  #topbar .clock { position: absolute; right: calc(var(--nb-side) + 5px); top: calc(var(--nb-safe) + 10px); }
  #topbar > .icon-btn { width: 36px; height: 38px; }
  #topbar > #settings-btn { margin-right: 5px; }
  #topbar .activity-wrap { max-width: none; min-width: 28px; }
  #topbar .activity-chip { padding: 0 7px; }
  #topbar .running-dock { max-width: 22%; }
  #topbar .activity-panel {
    position: fixed; left: 14px; right: 19px; top: calc(var(--nb-safe) + var(--nb-top) + 6px);
    width: auto; min-width: 0; max-width: none;
  }
  #rail .nb-add { width: 40px; padding: 0; justify-content: center; }
  #rail .nb-add-label { display: none; }
  #stage { padding-top: 18px; }
  #stage .hero { flex-flow: column nowrap; gap: 18px; }
  #stage .greet { flex: none; padding: 16px 18px; font-size: 28px; }
  #stage .nb-lead { gap: 18px; }
  #stage.work { grid-template-columns: minmax(0, 1fr); gap: 22px; }
}
`;
  const injectStyle = () => {
    // the previous skin's leftovers, when this one is swapped in without a reload
    document.getElementById("np-skin-style")?.remove();
    document.documentElement.style.removeProperty("--np-grain");
    let s = document.getElementById("nb-skin-style");
    if (!s) {
      s = el("style");
      s.id = "nb-skin-style";
      document.head.append(s);
    }
    s.textContent = CSS;
  };
  injectStyle();

  // ---------- fitting the page beside the chat ----------
  // The OS pins #may itself. Where that takes it out of the row and the page would run beneath it, give the
  // page a margin of exactly the overlap. Also marks the page as wide enough for side-by-side columns.
  // Open means the header's minimise control can really be seen, so there is always one way to toggle the chat.
  const chatIsOpen = () => {
    const may = $("#may"), hide = $("#may-hide");
    if (!may || !hide) return false;
    const seen = (n) => {
      const r = n.getBoundingClientRect(), cs = getComputedStyle(n);
      return r.width > 8 && r.height > 8 && r.right > 8 && r.bottom > 8 && r.left < window.innerWidth - 8 && r.top < window.innerHeight - 8
        && cs.visibility !== "hidden" && Number(cs.opacity) > 0.1 && cs.pointerEvents !== "none";
    };
    return seen(may) && seen(hide);
  };
  // The bar and the chat never cover each other's controls. A chat pinned along the bottom carries the bar on its
  // top edge (returns the height that takes); one lying over an end of the bar, or the floating chat button
  // there, moves the bar's contents clear of it.
  const fitBar = (dock) => {
    const rail = $("#rail"), may = $("#may"), show = $("#may-show");
    if (!rail) return 0;
    rail.style.removeProperty("bottom");
    const r = rail.getBoundingClientRect();
    const over = (b) => b.width > 0 && b.height > 0 && b.bottom > r.top + 1 && b.top < r.bottom - 1 && b.right > r.left && b.left < r.right;
    let lifted = 0, left = 0, right = 0;
    const clear = (b, most) => {
      if (!over(b)) return;
      const fromRight = b.left + b.right > r.left + r.right;
      const need = Math.ceil(fromRight ? r.right - b.left : b.right - r.left) + 14;
      if (need > r.width * most) return; // a full-screen sheet, or a button parked mid-bar by its owner
      if (fromRight) right = Math.max(right, need);
      else left = Math.max(left, need);
    };
    if (chatIsOpen()) {
      const m = may.getBoundingClientRect();
      if (dock !== "bottom") clear(m, 0.7);
      else if (window.innerWidth > 640 && over(m) && m.top > 240) {
        lifted = r.height;
        rail.style.setProperty("bottom", Math.ceil(window.innerHeight - m.top) + "px", "important");
      }
    } else if (show && !show.hidden) clear(show.getBoundingClientRect(), 0.35);
    let moved = false;
    for (const [name, px] of [["--nb-pad-l", left], ["--nb-pad-r", right]]) {
      const v = px ? px + "px" : "";
      if (rail.style.getPropertyValue(name) === v) continue;
      moved = true;
      if (v) rail.style.setProperty(name, v);
      else rail.style.removeProperty(name);
    }
    if (moved) revealCurrent();
    return lifted;
  };
  const fit = () => {
    $("#os")?.classList.toggle("nb-chat-open", chatIsOpen());
    const os = $("#os"), wrap = $("#stagewrap"), may = $("#may");
    if (!os || !wrap || !may) return;
    for (const side of ["margin-left", "margin-right", "margin-bottom"]) wrap.style.removeProperty(side);
    const dock = ["right", "left", "bottom"].find((d) => os.classList.contains("dock-" + d));
    const cs = getComputedStyle(may);
    const lifted = fitBar(dock);
    if (dock && window.innerWidth > 640 && cs.display !== "none" && cs.visibility !== "hidden" && /absolute|fixed/.test(cs.position)) {
      const w = wrap.getBoundingClientRect();
      const m = may.getBoundingClientRect();
      const mTop = m.top - lifted; // the bar standing on the chat takes its height from the page as well
      if (m.width && m.height && m.right > w.left && m.left < w.right && m.bottom > w.top && mTop < w.bottom) {
        const over = dock === "right" ? w.right - m.left : dock === "left" ? m.right - w.left : w.bottom - mTop;
        const room = dock === "bottom" ? w.height : w.width;
        // A chat that covers nearly everything is a full-screen sheet, not a neighbour.
        if (over > 1 && over < room * 0.8) {
          const prop = "margin-" + dock;
          const base = parseFloat(getComputedStyle(wrap).getPropertyValue(prop)) || 0;
          wrap.style.setProperty(prop, Math.ceil(base + over) + "px");
        }
      }
    }
    wrap.classList.toggle("nb-wide", wrap.clientWidth >= 760);
  };
  let fitQueued = false;
  const queueFit = () => {
    if (fitQueued) return;
    fitQueued = true;
    requestAnimationFrame(() => { fitQueued = false; fit(); });
  };
  const watchLayout = () => {
    const os = $("#os"), may = $("#may");
    if (typeof ResizeObserver === "function") {
      const ro = new ResizeObserver(queueFit);
      for (const s of ["#ws", "#may", "#stagewrap"]) { const n = $(s); if (n) ro.observe(n); }
    }
    const mo = new MutationObserver(queueFit);
    if (os) mo.observe(os, { attributes: true, attributeFilter: ["class"] });
    const show = $("#may-show");
    if (show) mo.observe(show, { attributes: true, attributeFilter: ["class", "style", "hidden"] }); // it can be dragged
    if (may) {
      mo.observe(may, { attributes: true, attributeFilter: ["class", "style", "hidden"] });
      for (const type of ["transitionend", "transitioncancel", "animationend"]) {
        may.addEventListener(type, (e) => { if (e.target === may) queueFit(); });
      }
    }
    // However the OS shows and hides the chat, look again once its buttons have been used.
    for (const s of ["#may-hide", "#may-show"]) $(s)?.addEventListener("click", () => { queueFit(); setTimeout(queueFit, 450); });
    window.addEventListener("resize", queueFit);
  };
  watchLayout();

  // ---------- readable small print in the chat ----------
  // The OS writes the thread, including the line an empty chat shows. Text near its top that sits straight on
  // the ground and is too faint to read (under 4.5:1) is set in the muted colour.
  const probe = document.createElement("canvas").getContext("2d", { willReadFrequently: true });
  const rgba = (color) => {
    probe.clearRect(0, 0, 1, 1);
    probe.fillStyle = "#000";
    probe.fillStyle = color;
    probe.fillRect(0, 0, 1, 1);
    const d = probe.getImageData(0, 0, 1, 1).data;
    return [d[0], d[1], d[2], d[3] / 255];
  };
  const luma = (c) => {
    const [r, g, b] = c.map((v) => (v / 255 <= 0.04045 ? v / 255 / 12.92 : ((v / 255 + 0.055) / 1.055) ** 2.4));
    return 0.2126 * r + 0.7152 * g + 0.0722 * b;
  };
  const inkThread = () => {
    const may = $("#may"), thread = $("#may-thread");
    if (!probe || !may || !thread) return;
    const paper = rgba(getComputedStyle(may).backgroundColor);
    if (paper[3] < 0.9) return;
    const paperLuma = luma(paper.slice(0, 3));
    for (const top of [...thread.children].slice(0, 3)) {
      for (const n of [top, ...top.querySelectorAll("*")].slice(0, 40)) {
        if (n.classList.contains("nb-inked") || n.closest("button, a, svg, input, textarea")) continue;
        if (![...n.childNodes].some((c) => c.nodeType === 3 && c.data.trim())) continue;
        let alpha = 1, plain = true;
        const dimmed = [];
        for (let a = n; a && a !== thread; a = a.parentElement) {
          const cs = getComputedStyle(a);
          // On a bubble of its own, or still fading in: not ours to judge (now).
          if (cs.backgroundImage !== "none" || rgba(cs.backgroundColor)[3] > 0.05 || a.getAnimations?.().length) { plain = false; break; }
          if (Number(cs.opacity) < 1) { alpha *= Number(cs.opacity); dimmed.push(a); }
        }
        if (!plain) continue;
        const ink = rgba(getComputedStyle(n).color);
        const k = ink[3] * alpha;
        const inkLuma = luma(ink.slice(0, 3).map((v, i) => v * k + paper[i] * (1 - k)));
        if ((Math.max(inkLuma, paperLuma) + 0.05) / (Math.min(inkLuma, paperLuma) + 0.05) >= 4.5) continue;
        n.classList.add("nb-inked");
        for (const d of dimmed) d.classList.add("nb-solid");
      }
    }
  };
  let inkQueued = false;
  const queueInk = () => {
    if (inkQueued) return;
    inkQueued = true;
    requestAnimationFrame(() => { inkQueued = false; inkThread(); });
  };
  const watchThread = () => {
    const thread = $("#may-thread");
    if (!thread) return;
    new MutationObserver(queueInk).observe(thread, { childList: true, subtree: true });
    for (const type of ["transitionend", "animationend"]) thread.addEventListener(type, queueInk); // a line that faded in
  };
  watchThread();

  // ---------- date and time ----------
  const dateText = () => new Date().toLocaleDateString(t("locale"), { weekday: "long", day: "numeric", month: "long", year: "numeric" });
  const timeText = () => new Date().toLocaleTimeString(t("locale"), { hour: "2-digit", minute: "2-digit" });
  let notice = ""; // a short instruction that borrows the rail's date block for a moment
  const tick = () => {
    $("#rail .nb-date")?.classList.toggle("notice", !!notice);
    for (const [sel, text] of [["#rail .nb-date", notice || dateText()], ["#stage .htime", timeText()], ["#stage .nb-hdate", dateText()]]) {
      const n = $(sel);
      if (n && n.textContent !== text) n.textContent = text;
    }
  };
  setInterval(tick, 15000);

  // ---------- adding a workspace ----------
  // The button opens the chat with the request to the assistant already begun; the owner finishes it with a
  // name and sends it. Text already being written there is never replaced.
  const isVi = () => String(getShell().lang || "").toLowerCase().startsWith("vi");
  const addLabel = () => (isVi() ? "Thêm không gian" : "Add workspace");
  const chatInput = () => {
    const mount = $("#cmd-mount");
    if (!mount) return null;
    const sel = "textarea, input:not([type=file]):not([type=hidden]), [contenteditable]:not([contenteditable=false])";
    for (const root of [mount, mount.shadowRoot, ...[...mount.querySelectorAll("*")].map((n) => n.shadowRoot)]) {
      const n = root?.querySelector(sel);
      if (n) return n;
    }
    return null;
  };
  let noticeTimer = 0;
  const addWorkspace = () => {
    if (!chatIsOpen()) $("#may-show")?.click();
    const chatTab = $("#tab-chat");
    if (chatTab && !chatTab.classList.contains("active")) chatTab.click();
    const begin = isVi() ? "Tạo không gian mới tên là " : "Add a new workspace called ";
    const input = chatInput();
    if (input) {
      const field = "value" in input ? "value" : "textContent";
      if (!input[field].trim()) {
        input[field] = begin;
        input.dispatchEvent(new Event("input", { bubbles: true, composed: true }));
      }
      const focus = () => {
        input.focus();
        if (field === "value") input.setSelectionRange?.(input.value.length, input.value.length);
        else {
          const at = getSelection();
          at?.selectAllChildren(input);
          at?.collapseToEnd();
        }
      };
      focus(); // now, while the tap still counts (phone keyboards)
      if (!input.matches(":focus")) setTimeout(focus, 400); // the chat was still opening
    }
    notice = isVi() ? `Trong khung chat: “${begin}…”, rồi gửi` : `In the chat: “${begin}…”, then send`;
    clearTimeout(noticeTimer);
    noticeTimer = setTimeout(() => { notice = ""; tick(); }, 12000);
    tick();
  };
  // ---------- folding the bar ----------
  // Remembered on this device; open until the owner folds it.
  const BAR_KEY = "nb-bar-closed";
  let barClosed = false;
  try { barClosed = localStorage.getItem(BAR_KEY) === "1"; } catch { /* storage is off: open each time */ }
  const toggleBar = () => {
    barClosed = !barClosed;
    try { localStorage.setItem(BAR_KEY, barClosed ? "1" : "0"); } catch { /* lasts until a reload */ }
    notice = "";
    tick();
    labelRail();
    fit();
    revealCurrent();
  };
  const toggleButton = (name, tint) => {
    const b = el("button", "nb-toggle" + tint);
    b.type = "button";
    b.innerHTML = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="4" aria-hidden="true"><path d="M4 8l8 8 8-8"/></svg>';
    b.append(el("span", "nb-toggle-name", name));
    b.onclick = toggleBar;
    return b;
  };
  const labelRail = () => {
    $("#os").classList.toggle("nb-bar-closed", barClosed);
    const fold = $("#rail .nb-toggle");
    if (fold) {
      const name = fold.querySelector(".nb-toggle-name").textContent;
      const label = barClosed ? (isVi() ? "Mở thanh không gian" : "Show workspace bar") : (isVi() ? "Thu gọn thanh không gian" : "Hide workspace bar");
      fold.title = label;
      fold.setAttribute("aria-label", barClosed && name ? `${label}: ${name}` : label);
      fold.setAttribute("aria-expanded", String(!barClosed));
    }
    const eyebrow = $("#rail .nb-eyebrow");
    if (eyebrow) eyebrow.textContent = isVi() ? "KHÔNG GIAN" : "WORKSPACES";
    const b = $("#rail .nb-add");
    if (!b) return;
    b.title = addLabel();
    b.setAttribute("aria-label", addLabel());
    b.querySelector(".nb-add-label").textContent = addLabel();
  };
  const addButton = () => {
    const b = el("button", "nb-add");
    b.type = "button";
    b.innerHTML = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="4" aria-hidden="true"><path d="M12 4v16M4 12h16"/></svg>';
    b.append(el("span", "nb-add-label"));
    b.onclick = addWorkspace;
    return b;
  };

  // An owner's palette may set only some of its colours. Where the rest would then sink into it, take the
  // black or the cream, whichever shows.
  const fillPalette = (own) => {
    const root = document.documentElement.style;
    if (own.bg && !own.surface) root.setProperty("--nb-u-surface", own.bg);
    if (!probe) return;
    const cs = getComputedStyle($("#os"));
    const lum = (v) => luma(rgba(cs.getPropertyValue(v).trim()).slice(0, 3));
    const check = (role, cssVar, on, least) => {
      if (own[role] && own.bg && own.surface) return; // a whole set, chosen together
      const ground = lum(on), l = lum(cssVar);
      if ((Math.max(l, ground) + 0.05) / (Math.min(l, ground) + 0.05) < least) root.setProperty("--nb-u-" + role, ground > 0.18 ? "#000000" : "#fff3d6");
    };
    check("fg", "--fg", "--surface", 4.5);
    check("muted", "--muted", "--surface", 4.5);
    check("line", "--line", "--bg", 3);
  };

  // ---------- chrome (theme / background / dock) ----------
  // Every preset is one flat colour, in a light and a dark version.
  const BG = { aurora: "#17151c", calm: "#13201c", none: "#17151c" };
  const BG_LIGHT = { aurora: "#fff3d6", calm: "#e6f7dd", none: "#fff3d6" };
  const PALETTE_ROLES = { bg: ["--bg", "--ground"], surface: ["--surface", "--surface-2"], fg: ["--fg"], accent: ["--accent"], line: ["--line", "--line-2"], muted: ["--muted"] };
  const applyChrome = () => {
    const shell = getShell();
    const os = $("#os");
    os.classList.toggle("light", shell.theme === "light");
    os.classList.remove("dock-right", "dock-left", "dock-bottom", "dock-float", "dock-hidden");
    os.classList.add("dock-" + (["left", "bottom", "float", "hidden"].includes(shell.dock) ? shell.dock : "right"));
    $("#may-show").hidden = false; // always on screen: it opens and closes the chat
    const clk = $("#clock");
    if (clk) clk.style.display = shell.topClock === false ? "none" : "";

    const root = document.documentElement.style;
    for (const [role, vars] of Object.entries(PALETTE_ROLES)) {
      for (const v of vars) root.removeProperty(v);
      root.removeProperty("--nb-u-" + role);
    }
    const pal = shell.palette && typeof shell.palette === "object" ? shell.palette : null;
    const hex = (h) => (/^#?[0-9a-f]{3,8}$/i.test(String(h)) ? (String(h).startsWith("#") ? String(h) : "#" + h) : null);
    const own = {};
    if (pal) {
      for (const [role, h] of Object.entries(pal)) {
        const v = hex(h);
        if (!v || !Object.hasOwn(PALETTE_ROLES, role)) continue;
        own[role] = v;
        for (const cssVar of PALETTE_ROLES[role]) root.setProperty(cssVar, v);
        root.setProperty("--nb-u-" + role, v); // read by this skin's own light and dark sets
      }
      fillPalette(own);
    }
    // An explicit colour > a free gradient > a named preset > the palette's own ground > plain cream.
    // "aurora" is the OS's stock default, which here is simply the ground, so a palette ground wins over it.
    const bg = shell.background;
    const presets = shell.theme === "light" ? BG_LIGHT : BG;
    let wp;
    if (hex(bg)) wp = hex(bg);
    else if (typeof bg === "string" && /-gradient\(/.test(bg)) wp = bg; // only ever the owner's own choice
    else if (typeof bg === "string" && bg !== "aurora" && Object.hasOwn(presets, bg)) wp = bg === "none" && own.bg ? own.bg : presets[bg];
    else wp = own.bg || presets.aurora;
    root.setProperty("--wallpaper", wp);
    tick(); // the language may have changed
    labelRail();
    queueFit();
    queueInk();
  };

  // ---------- rail ----------
  const colour = (i) => " nb-" + ((i % 4) + 1); // yellow, pink, green, blue, and round again
  // Many workspaces: the list scrolls sideways; keep the open one in view.
  const revealCurrent = () => {
    const list = $("#rail .nb-list"), current = list?.querySelector(".wsitem.active");
    if (!current) return;
    const r = list.getBoundingClientRect();
    const c = current.getBoundingClientRect();
    if (c.left < r.left || c.right > r.right) list.scrollLeft += c.left - r.left - (r.width - c.width) / 2;
  };
  const renderRail = () => {
    const shell = getShell();
    const rail = $("#rail");
    const kept = rail.querySelector(".nb-list")?.scrollLeft || 0;
    const list = el("div", "nb-list");
    // A plain mouse wheel turns the row too, as it shows no scrollbar to drag.
    list.addEventListener("wheel", (e) => {
      if (e.ctrlKey || Math.abs(e.deltaY) <= Math.abs(e.deltaX) || list.scrollWidth <= list.clientWidth) return;
      e.preventDefault();
      list.scrollLeft += e.deltaY * (e.deltaMode === 1 ? 32 : 1);
    }, { passive: false });
    let name = "", tint = "";
    getWorkspaces().forEach((w, i) => {
      const it = el("button", "wsitem" + colour(i) + (w.name === shell.active ? " active" : ""));
      it.type = "button";
      it.title = w.name;
      it.append(el("span", "nb-swatch"), el("span", "wname", w.name));
      if (w.name === shell.active) {
        it.setAttribute("aria-current", "page");
        name = w.name;
        tint = colour(i);
      }
      it.onclick = () => switchWs(w.name);
      list.append(it);
    });
    const date = el("div", "nb-date");
    date.onclick = () => { notice = ""; tick(); };
    rail.replaceChildren(el("div", "nb-eyebrow"), list, addButton(), date, toggleButton(name, tint));
    labelRail();
    tick();
    list.scrollLeft = kept;
    revealCurrent();
    queueFit();
  };

  // ---------- widgets (declarative lenses) ----------
  const firstField = (e, field) => {
    const d = e.data || {};
    if (field && d[field] != null) return String(d[field]);
    for (const k of ["name", "title", "text", "label"]) if (d[k] != null) return String(d[k]);
    return e.id?.slice(0, 10) || "—";
  };
  const renderWidget = async (panel, body) => {
    const src = panel.source || {};
    if (src.app) { mountWidgetApp(body, src.app); return; }
    if (src.widget === "clock") {
      body.append(el("div", "w-clock", timeText()), el("div", "w-sub", dateText()));
      return;
    }
    let items = [];
    try {
      const r = await shellQuery({ type: src.type, limit: 50 });
      if (r.ok) items = r.items;
    } catch {
      /* offline */
    }
    if (src.widget === "count") {
      const c = el("div", "w-count");
      c.append(el("span", null, String(items.length)), " ", el("small", null, t("lens.unit", { n: items.length })));
      const ul = el("ul", "w-mini");
      for (const e of items.slice(0, 3)) ul.append(el("li", null, firstField(e)));
      body.append(c, ul);
    } else if (src.widget === "list") {
      const ul = el("ul", "w-mini");
      for (const e of items.slice(0, 4)) ul.append(el("li", null, firstField(e, src.field)));
      body.append(ul.children.length ? ul : el("div", "w-sub", t("lens.empty")));
    } else if (src.widget === "value") {
      body.append(el("div", "w-count", items[0] ? firstField(items[0], src.field) : "—"));
    } else {
      body.append(el("div", "w-sub", `widget: ${src.widget || "?"}`));
    }
  };

  const softWidget = async (p, i) => {
    const card = el("div", (p.source?.app ? "soft soft-app" : "soft") + colour(i));
    card.dataset.pid = p.id || ""; // before mounting: the tile's size is looked up by panel
    card.append(el("div", "wgrip", "⠿"));
    if (p.source?.app) {
      mountWidgetApp(card, p.source.app);
      return card;
    }
    const val = el("span", "s-val");
    card.append(el("span", "s-label", (p.title || "").toUpperCase()), val);
    if (p.source?.widget === "clock") {
      val.textContent = timeText();
      return card;
    }
    try {
      const r = await shellQuery({ type: p.source?.type, limit: 50 });
      const items = r.ok ? r.items : [];
      val.textContent = p.source?.widget === "list" ? (items[0] ? firstField(items[0], p.source.field) : t("lens.empty")) : t("lens.count", { n: items.length });
    } catch {
      val.textContent = "—";
    }
    return card;
  };

  // ---------- stage ----------
  let renderSeq = 0;
  const renderStage = async () => {
    const myseq = ++renderSeq; // a newer render supersedes any in-flight one
    clearWidgetApps();
    const shell = getShell();
    const stage = $("#stage");
    const ws = activeWs();
    $("#ws-name").textContent = ws?.name || "";
    const frag = document.createDocumentFragment();
    let klass = "stage work";
    if (ws?.kind === "home") {
      klass = "stage home";
      const front = el("div", "nb-front");
      const lead = el("div", "nb-lead");
      // As in the stock look, switching the greeting off takes the time beside it away too.
      if (shell.homeGreeting !== false) {
        const hero = el("div", "hero");
        hero.append(el("div", "greet", shell.greeting || (t("home.greet"))));
        if (shell.homeClock !== false) {
          const time = el("div", "nb-time");
          time.append(el("div", "htime", timeText()), el("div", "nb-hdate", dateText()));
          hero.append(time);
        }
        lead.append(hero);
      }
      if (shell.homeHint !== false) lead.append(el("div", "home-hint", t("home.hint")));
      if (lead.children.length) front.append(lead);
      const board = el("div", "nb-board");
      const row = el("div", "soft-row"); // CORE lays this row out as the widget board
      for (const [i, p] of (ws.panels || []).entries()) {
        const tile = await softWidget(p, i);
        if (myseq !== renderSeq) return;
        row.append(tile);
      }
      board.append(row);
      front.append(board);
      frag.append(front);
    } else if (ws) {
      const panels = ws.panels || [];
      if (!panels.length) frag.append(sysCard(t("ws.empty.title"), t("ws.empty.body")));
      for (const [i, p] of panels.entries()) {
        const pane = el("section", "pane" + colour(i) + (p.span === 2 ? " wide" : ""));
        const head = el("div", "pane-head");
        head.append(el("span", "ttl", p.title || "—"));
        if (p.source?.type) head.append(el("span", "tag", "lens · " + p.source.type));
        const body = el("div", "pane-body");
        pane.append(head, body);
        frag.append(pane);
        renderWidget(p, body); // fills its own body; harmless if superseded
      }
    }
    if (myseq !== renderSeq) return;
    fit(); // settle the column count before the page is shown
    stage.className = klass;
    stage.replaceChildren(frag);
  };

  return { applyChrome, renderRail, renderStage };
};

globalThis.__PAI_SKIN = initSkin;
