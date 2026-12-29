// SKIN — the whole shell as one tmux session: a solid green status line along the bottom listing the
// workspaces as tmux windows (0:Home* 1:Work-), flat panes that share thin borders and carry their
// title on the top border, monospace everywhere, and words instead of icons. Neutral near-black
// (dark, designed first) or soft off-white (light), white/black ink, one green. Home panes are
// see-through so the wallpaper stays visible. All colours live in the two palettes at the top of
// SKIN_CSS; the tmux layer itself is the last section of SKIN_CSS.
export const initSkin = (core) => {
  const { getShell, getWorkspaces, activeWs, switchWs, doPurge, clearWidgetApps, mountWidgetApp, shellQuery, shellCommit, sysCard, listApps, openApp, appIconEl } = core;
  const $ = (s) => document.querySelector(s);
  const el = (tag, cls, text) => {
    const n = document.createElement(tag);
    if (cls) n.className = cls;
    if (text != null) n.textContent = text;
    return n;
  };
  const isEN = () => getShell().lang !== "vi"; // chrome strings follow the OS language (default English)
  const locale = () => (isEN() ? "en-US" : "vi-VN");

  // Remembered hidden/shown state of the workspace rail (persists across reloads).
  // When hidden, the rail slides fully off the left edge and a small handle calls it back.
  // First load (no stored preference) → shown; afterwards the owner's choice is honoured.
  const RAIL_KEY = "pai-skin-rail-collapsed";
  let railHidden = (() => {
    try {
      return localStorage.getItem(RAIL_KEY) === "1";
    } catch { return false; }
  })();

  // ---------- wallpaper ----------
  // Default = the skin's own ripples (CSS, per mode). Anything the owner picked in the shell
  // settings (image, colour, gradient, preset) is painted instead, through --wallpaper.
  const toUrl = (u) => `url("${String(u).replace(/["\\]/g, encodeURIComponent)}")`;
  const firstUrl = (s) => {
    const m = typeof s === "string" ? s.match(/url\((?:[^()]|\([^)]*\))*\)/) : null;
    return m ? m[0] : null;
  };
  const imageLike = (v) => {
    if (typeof v !== "string" || !v.trim()) return null;
    const s = v.trim();
    if (/url\(/.test(s)) return firstUrl(s);
    if (/^(data:image\/|blob:|https?:\/\/|\/|\.\/|files\/)/i.test(s) || /\.(png|jpe?g|webp|gif|avif|svg)(\?|#|$)/i.test(s)) return toUrl(s);
    if (/^ent_[0-9A-Z]{10,}$/i.test(s)) return toUrl(`files/${s}`);
    return null;
  };
  const ownerWallpaperImage = (shell) => {
    for (const k of ["wallpaper", "wallpaperUrl", "backgroundImage", "bgImage", "background"]) {
      const v = shell?.[k];
      const img = imageLike(typeof v === "object" && v ? v.url || v.src || v.id : v);
      if (img) return img;
    }
    return null;
  };

  // ---------- drawings taken from the logo (inline SVG, coloured per mode) ----------
  const svgUrl = (markup) => `url("data:image/svg+xml,${markup.replace(/</g, "%3C").replace(/>/g, "%3E").replace(/#/g, "%23")}")`;
  // Thin ripples filling the lower half of the screen, a little stronger towards the bottom.
  const waves = (stroke) => {
    let lines = "";
    for (let i = 0; i < 9; i++) {
      lines += `<path d='M${-70 * i} ${470 + 52 * i}q200 ${-(34 + 5 * i)} 400 0t400 0 400 0 400 0 400 0 400 0' opacity='${(0.3 + 0.085 * i).toFixed(2)}'/>`;
    }
    return svgUrl(`<svg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 1600 900' preserveAspectRatio='xMidYMax slice' fill='none' stroke='${stroke}' stroke-width='1.5'>${lines}</svg>`);
  };

  // ---------- one-time styling (tier-2 restyle, DOM structure untouched) ----------
  const SKIN_CSS = `
    /* Shedware palette, declared once per mode. Every chrome colour below comes from these.
       Ratios are text contrast on --sk-bg. */
    #os:not(.light) {
      --sk-bg: #0c0c0d;          /* neutral near-black */
      --sk-surface: #161618;     /* tiles, inputs */
      --sk-raised: #242427;      /* hover / selected */
      --sk-fg: #f4f4f5;          /* ≈17:1 */
      --sk-muted: #a6a6ad;       /* ≈8:1 */
      --sk-line: #2e2e33;
      --sk-accent: #33d17a;         /* phosphor green, ≈10:1 */
      --sk-accent-fill: #33d17a;    /* solid green, near-black text ≈10:1 */
      --sk-on-accent: #0c0c0d;
      --sk-scrim: rgba(0,0,0,0.62);
      --sk-pane-mix: 70%;        /* how much of the pane colour lies over the wallpaper */
      --sk-wave: ${waves("#29292d")};
    }
    #os.light {
      --sk-bg: #f6f6f7;          /* soft neutral off-white */
      --sk-surface: #ffffff;
      --sk-raised: #e8e8eb;
      --sk-fg: #131315;          /* ≈17:1 */
      --sk-muted: #5a5a61;       /* ≈6:1 */
      --sk-line: #d8d8dd;
      --sk-accent: #0f7a3d;         /* deeper green, ≈5:1 */
      --sk-accent-fill: #0f7a3d;    /* solid green, white text ≈5.4:1 */
      --sk-on-accent: #ffffff;
      --sk-scrim: rgba(20,20,22,0.34);
      --sk-pane-mix: 84%;        /* dark ink needs more backing over a dark wallpaper */
      --sk-wave: ${waves("#d6d6db")};
    }
    /* The OS variables follow the skin, so app windows and settings share the same neutrals.
       When the owner set a custom palette it is the other way round: the skin follows it. */
    #os:not(.skin-pal) {
      --bg: var(--sk-bg); --ground: var(--sk-bg);
      --surface: var(--sk-surface); --surface-2: var(--sk-raised);
      --fg: var(--sk-fg); --muted: var(--sk-muted);
      --line: var(--sk-line); --line-2: var(--sk-line);
    }
    /* The shell's own accent (links, buttons in app windows) too, unless the owner picked one. */
    #os:not(.skin-own-accent) { --accent: var(--sk-accent); }
    #os.skin-pal {
      --sk-bg: var(--bg); --sk-surface: var(--surface); --sk-raised: var(--surface-2);
      --sk-fg: var(--fg); --sk-muted: var(--muted); --sk-line: var(--line);
    }
    #os {
      --sk-mono: ui-monospace, "SF Mono", "Cascadia Mono", Menlo, Consolas, "DejaVu Sans Mono", "Noto Sans Mono", monospace;
      --sk-font: var(--sk-mono);
      --sk-r: 0px;
      --sk-shadow: none;
      --sk-pane: var(--sk-bg);   /* solid only where color-mix() is missing, see below */
      /* the logo's three green dots, 10px apart: paint on a 30 x 10 box */
      --sk-dots: radial-gradient(circle at center, var(--sk-accent) 0 2.5px, transparent 3px) 0 50% / 10px 10px repeat-x;
      font-family: var(--sk-font);
      background: var(--sk-bg) var(--sk-wave) center bottom / cover no-repeat;
      display: flex;
      flex-direction: column;
      height: 100%;
      min-height: 100vh;
      min-height: 100dvh;        /* keeps the status line above a phone browser's own bar */
    }
    @supports (color: color-mix(in srgb, green 50%, transparent)) {
      #os { --sk-pane: color-mix(in srgb, var(--sk-bg) var(--sk-pane-mix), transparent); }
    }
    #os.skin-bg-none { background: var(--sk-bg); }
    #os.skin-bg-own { background: var(--wallpaper) center / cover no-repeat; }
    /* Top bar always stays on its own row, above everything else — the sidebar below
       starts right after it and never overlaps it. */
    #topbar {
      flex: 0 0 auto;
      position: relative;
      z-index: 20;
    }
    #ws {
      flex: 1 1 auto;
      display: flex;
      min-height: 0;
      overflow: hidden;
      position: relative; /* anchor for the absolutely-positioned rail reveal handle */
    }
    #stagewrap {
      flex: 1 1 auto;
      min-width: 0;
      overflow: auto;
    }
    #os { color: var(--sk-fg); }
    #os #ws-name, #os #rail, #os #stage { color: var(--sk-fg); }
    #rail, #stage .pane, #stage .soft, #stage .hero, #stage .app-ico, #may, #rail .wsitem, #rail .rail-purge, #os #top-bar, #topbar {
      background: var(--sk-bg);
      -webkit-backdrop-filter: none;
      backdrop-filter: none;
      border: 1px solid var(--sk-line);
      border-radius: var(--sk-r);
      box-shadow: none;
    }
    #rail {
      flex: 0 0 196px;
      order: -1;
      margin: 0;
      padding: 0 0 8px;
      background: var(--sk-pane);
      border-width: 0 1px 0 0;
      border-color: var(--sk-muted);
      display: flex;
      flex-direction: column;
      gap: 0;
      overflow-y: auto;
      overflow-x: hidden;
      align-self: stretch;
      /* iPhone-style full hide: the rail slides completely off the left edge while
         fading, and its layout width collapses to 0 so the home stage (flex: 1 1 auto)
         reflows to take the ENTIRE horizontal space. A smooth spring-ish easing gives
         the slide-out the familiar iOS feel. */
      transition:
        transform 0.34s cubic-bezier(0.32, 0.72, 0, 1),
        opacity 0.26s ease,
        flex-basis 0.34s cubic-bezier(0.32, 0.72, 0, 1),
        width 0.34s cubic-bezier(0.32, 0.72, 0, 1),
        margin 0.34s cubic-bezier(0.32, 0.72, 0, 1),
        padding 0.34s cubic-bezier(0.32, 0.72, 0, 1),
        visibility 0s linear 0s;
    }
    /* Hidden: the whole rail is pushed off the left edge of the screen and fades out,
       giving the full width to the content. It also collapses its layout box to 0 so
       nothing is reserved for it. A small reveal handle (below) calls it back. */
    #rail.hidden {
      transform: translateX(calc(-100% - 24px));
      opacity: 0;
      flex-basis: 0;
      width: 0;
      min-width: 0;
      margin-left: 0;
      margin-right: 0;
      padding-left: 0;
      padding-right: 0;
      border-color: transparent;
      box-shadow: none;
      pointer-events: none;
      overflow: hidden;
      /* Out of the render tree once slid away: no faded/transparent text is left behind. */
      visibility: hidden;
      transition-delay: 0s, 0s, 0s, 0s, 0s, 0s, 0.34s;
    }
    #rail.hidden > * { visibility: hidden; }
    /* Toggle (arrow/hamburger) pinned at the head of the rail. */
    #rail .rail-head {
      display: flex;
      align-items: center;
      gap: 6px;
      min-height: 32px;
    }
    #rail .rail-toggle {
      flex: 0 0 auto;
      display: flex;
      align-items: center;
      justify-content: center;
      width: 32px;
      height: 32px;
      border-radius: 0;
      cursor: pointer;
      color: var(--sk-muted);
      background: transparent;
      border: 1px solid transparent;
      transition: background 0.15s ease, color 0.15s ease;
    }
    #rail .rail-toggle:hover { background: var(--sk-raised); color: var(--sk-fg); }
    /* Reveal handle — a compact tab pinned FLUSH to the very left edge of the screen that
       calls the hidden rail back. It stays off-screen (faded + slid left) until the rail is
       hidden, then settles against the edge as a slim sliver that doesn't steal space from
       the home app-icon column. On hover it pops: slides slightly right, widens and
       lightens so it's easy to see and tap. */
    #ws .rail-reveal {
      position: absolute;
      left: 0;               /* flush to the very left edge — never over the app icons */
      top: 50%;
      z-index: 15;
      display: flex;
      align-items: center;
      justify-content: center;
      width: 22px;            /* resting: compact, but wide enough the chevron never clips */
      height: 64px;
      border-radius: 0 var(--sk-r) var(--sk-r) 0;
      cursor: pointer;
      color: var(--sk-fg);
      background: var(--sk-bg);
      border: 1px solid var(--sk-line);
      border-left: none;
      box-shadow: none;
      overflow: hidden;
      /* Hidden resting state (rail shown): tucked off the left edge + faded. */
      opacity: 0;
      transform: translate(calc(-100% - 16px), -50%);
      pointer-events: none;
      transition: transform 0.34s cubic-bezier(0.32, 0.72, 0, 1), opacity 0.26s ease, width 0.3s cubic-bezier(0.32, 0.72, 0, 1), background 0.2s ease, border-color 0.2s ease;
    }
    /* Rail hidden: the handle rests at the very left edge — slim, but fully opaque so its
       chevron keeps full contrast. */
    #ws .rail-reveal.show {
      opacity: 1;
      transform: translate(0, -50%);
      pointer-events: auto;
    }
    #ws .rail-reveal.show:hover,
    #ws .rail-reveal.show:focus-visible {
      opacity: 1;
      width: 34px;
      transform: translate(4px, -50%);
      background: var(--sk-raised);
      color: var(--sk-fg);
      border-color: var(--sk-line);
    }
    #rail .eyebrow {
      font-size: 12px;
      font-weight: 600;
      letter-spacing: 0;
      text-transform: none;
      color: var(--sk-muted);
      opacity: 1;
      padding: 0 4px;
    }
    /* Workspace rows, like tmux's choose-tree: index + name, the current one a solid green bar. */
    #rail .wsitem {
      display: flex;
      align-items: center;
      gap: 1ch;
      padding: 8px 10px;
      border-radius: 0;
      cursor: pointer;
      color: var(--sk-fg);
      background: transparent;
      border: 1px solid transparent;
      box-shadow: none;
      opacity: 1;
      transition: background 0.15s ease, color 0.15s ease;
    }
    #rail .wsitem:hover { color: var(--sk-fg); background: var(--sk-surface); }
    #rail .wsitem.active,
    #rail .wsitem.active:hover { color: var(--sk-on-accent); background: var(--sk-accent-fill); border-color: transparent; box-shadow: none; }
    #rail .wsitem.active::after { content: "*"; margin-left: -1ch; }
    #rail .wsitem .wname { color: inherit; opacity: 1; }
    #rail .wsitem .wname { min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
    #rail .wsitem .idx { flex: 0 0 auto; color: var(--sk-muted); }
    #rail .wsitem.active .idx { color: inherit; }
    #rail .rail-purge {
      margin-top: auto;
      display: flex;
      align-items: center;
      gap: 8px;
      padding: 9px 10px;
      cursor: pointer;
      color: var(--sk-muted);
      background: transparent;
      border-color: transparent;
      border-radius: 0;
      font-size: 12px;
      opacity: 1;
    }
    #rail .rail-purge:hover { color: var(--sk-on-accent); background: var(--sk-accent-fill); }
    #stage.home .hero {
      margin: 10px;
      padding: 22px 26px;
      /* All three greeting lines (big greeting, sub-line, time/date) left-aligned,
         flush to the left edge. */
      display: flex;
      flex-direction: column;
      align-items: flex-start;
      text-align: left;
    }
    #stage.home .hero .greet,
    #stage.home .hero .greet-sub,
    #stage.home .hero .htime {
      align-self: flex-start;
      text-align: left;
      width: 100%;
    }
    #stage.home .hero .greet {
      font-family: var(--sk-font);
      font-size: 22px;
      line-height: 1.25;
      font-weight: 600;
      color: var(--sk-fg);
    }
    #stage.home .hero .greet-sub {
      font-size: 13px;
      line-height: 1.3;
      color: var(--sk-muted);
    }
    /* Desktop-style home: hero on top, a vertical app-icon column pinned to the left
       edge, and all widgets pushed into a region on the right. Force the home stage to
       stretch its children so the column really sits at the left edge (the base stage
       style may otherwise centre its content). */
    #stage.home {
      display: flex;
      flex-direction: column;
      align-items: stretch;
      /* Vertical anchoring: content flows from the top down instead of being
         bunched into the vertical centre. */
      justify-content: flex-start;
      min-height: 100%;
    }
    /* Reserve room on the right for the docked Assistant panel (measured in JS), so the
       hero card and widgets end before the panel with a gap instead of sliding under it. */
    #os #stage {
      box-sizing: border-box;
      padding-right: var(--may-inset, 0px);
    }
    #os #stage.work { padding-right: calc(1px + var(--may-inset, 0px)); }
    #stage.home .hero {
      box-sizing: border-box;
      max-width: calc(100% - 20px);
    }
    #stage.home .home-desk {
      display: flex;
      align-items: stretch;
      gap: 0;
      width: 100%;
      /* Let the desk grab the remaining vertical space so the two columns can
         run almost the full height of the screen. */
      flex: 1 1 auto;
      min-height: 0;
    }
    #stage.home .app-col {
      flex: 0 0 auto;
      /* Multi-column wrap via CSS grid with column auto-flow: icons fill N rows
         top-to-bottom, then spill into the next column. N (--app-rows) is computed in JS
         from the viewport's available height (below the column's top, minus a bottom
         margin), so the column runs most of the screen height on tall screens and gets
         shorter — wrapping into more columns — on short ones, never clipped. */
      display: grid;
      grid-auto-flow: column;
      grid-template-rows: repeat(var(--app-rows, 6), max-content);
      /* Every column has the SAME fixed width (was max-content, so each column
         sized to its own widest label and later columns came out narrower). */
      --app-cell: 168px;
      grid-auto-columns: var(--app-cell);
      justify-items: stretch;
      justify-content: start;
      align-content: start;
      gap: 0;
      margin: 4px 0;
      overflow-x: auto;   /* extra columns on very short screens scroll, never get cut */
      overflow-y: hidden;
    }
    /* App = one line of text, index then name, like a listing in a terminal pane. */
    #stage.home .app-ico {
      display: flex;
      align-items: center;
      justify-content: flex-start;
      gap: 1ch;
      padding: 0 10px;
      min-height: 30px;
      margin: 0;
      cursor: pointer;
      color: var(--sk-fg);
      background: transparent;
      border: 0;
      text-align: left;
      font: 500 13px/1.3 var(--sk-mono);
      box-sizing: border-box;
      width: 100%;
      min-width: 0;
    }
    #os #stage.home .app-ico:hover, #os #stage.home .app-ico:focus-visible { color: var(--sk-on-accent); background: var(--sk-accent-fill); }
    #stage.home .app-ico:focus-visible { outline: 2px solid var(--sk-fg); outline-offset: -2px; }
    #stage.home .app-ico-idx { flex: 0 0 auto; min-width: 2ch; text-align: right; color: var(--sk-muted); }
    #stage.home .app-ico:hover .app-ico-idx, #stage.home .app-ico:focus-visible .app-ico-idx { color: inherit; }
    #stage.home .app-ico-name { min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
    /* The app pane: see-through, split from the widgets by one shared border. */
    #stage.home .app-pane {
      flex: 0 0 auto;
      box-sizing: border-box;
      max-width: 60%;   /* leave room for the widgets */
      background: var(--sk-pane);
      border-right: 1px solid var(--sk-muted);
    }
    #stage.home .widget-col { flex: 1 1 auto; min-width: 0; display: block; }
    /* The widget board: ONE .soft-row with real width. CORE lays the tiles out on its
       grid (size, position, reflow, drag, grips) — the skin only styles how a tile looks. */
    #stage.home .widget-col .soft-row {
      width: auto;
      min-width: 0;
      margin: 10px;
    }
    /* Home widget tiles — flat cards with a thin rule. Forced with !important
       (the mounted mini-app / core may set inline fills, radii or shadows). */
    #stage.home .widget-col .soft,
    #stage.home .widget-col .soft.soft-app {
      background: var(--sk-pane) !important;
      -webkit-backdrop-filter: none !important;
      backdrop-filter: none !important;
      border: 1px solid var(--sk-line) !important;
      border-radius: 0 !important;
      box-shadow: none !important;
      overflow: hidden;
      isolation: isolate;
    }
    #stage .soft .s-label { font-family: var(--sk-font); font-weight: 600; letter-spacing: 0; text-transform: none; color: var(--sk-muted); }
    #stage .soft .s-val { color: var(--sk-fg); }
    /* Keep the chain from the tile up to #os see-through so the background shows between tiles. */
    #stagewrap, #stage, #stage.home, #stage.home .home-desk,
    #stage.home .widget-col, #stage.home .widget-col .soft-row {
      background: transparent !important;
    }
    /* The mounted mini-app must not re-cover the tile with its own opaque background —
       keep its content (clock face, weather icon, text) but drop the fill, on every
       descendant (not just direct children), so the tile's surface is visible behind
       whatever markup the mini-app renders internally. */
    #stage.home .widget-col .soft-app *:not(.wgrip):not(.wgrip *) {
      background-color: transparent !important;
    }
    #stage.work { display: flex; flex-wrap: wrap; gap: 0; align-content: flex-start; padding: 0 1px 1px 0; }
    #stage .pane {
      padding: 0;
      overflow: hidden;
      flex: 1 1 320px;
      margin: 0 -1px -1px 0;   /* neighbours share one border */
      border-color: var(--sk-muted);
    }
    /* The pane in use gets the active (green) border. */
    #stage .pane:hover, #stage .pane:focus-within { position: relative; z-index: 1; border-color: var(--sk-accent); }
    #stage .pane.wide { flex: 1 1 100%; }
    #stage .pane-head {
      display: flex;
      align-items: center;
      gap: 8px;
      padding: 5px 10px;
      border-bottom: 1px solid var(--sk-line);
      background: transparent;
      border-radius: 0;
      font-family: var(--sk-font);
      font-weight: 600;
      text-transform: none;
      letter-spacing: 0;
    }
    #stage .pane-head .ttl { min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
    #stage .pane-head .tag { color: var(--sk-muted); font: 500 11.5px/1.4 var(--sk-mono); }
    #stage .pane-body { padding: 14px; }
    /* Home hint: a full-width prompt line ending in a block cursor. */
    #stage .home-hint {
      display: flex;
      align-items: baseline;
      gap: 9px;
      box-sizing: border-box;
      width: 100%;
      max-width: 100%;
      margin: 0;
      padding: 8px 10px;
      color: var(--sk-fg);
      background: var(--sk-pane);
      border: 0;
      border-top: 1px solid var(--sk-line);
      opacity: 1;
      font-size: 13px;
      line-height: 1.45;
      text-align: left;
    }
    #stage .home-hint::before {
      content: ">_";
      content: ">_" / ""; /* silent for screen readers where supported */
      flex: 0 0 auto;
      font-family: var(--sk-mono);
      font-weight: 700;
      color: var(--sk-accent);
    }
    #stage .home-hint::after {
      content: "";
      flex: 0 0 1ch;
      height: 1.2em;
      align-self: flex-end;
      background: var(--sk-accent);
      animation: skin-cursor 1.1s steps(1) infinite;
    }
    @keyframes skin-cursor { 50% { opacity: 0; } }
    @media (prefers-reduced-motion: reduce) { #stage .home-hint::after { animation: none; } }
    #stage .w-mini { list-style: none; margin: 0; padding: 0; display: flex; flex-direction: column; gap: 4px; }
    #stage .grip { color: var(--sk-muted); opacity: 1; cursor: grab; }

    /* Words instead of icons: labelButtons() puts a short label (in the OS language) in data-sk on
       the shell's icon buttons; the drawing is hidden and the label shown. Titles stay as tooltips. */
    #os [data-sk] > svg { display: none !important; }
    #os [data-sk]::before {
      content: attr(data-sk) !important;
      position: static;
      width: auto;
      height: auto;
      color: inherit;
      background: none !important;
      border: 0 !important;      /* the shell may draw a ring with this pseudo-element */
      box-shadow: none !important;
      animation: none !important;
      transform: none !important;
      font: 500 13px/1 var(--sk-mono);
      white-space: nowrap;
    }
    #os .icon-btn[data-sk], #os #voice-btn[data-sk] { width: auto; min-width: 30px; padding: 0 7px; }
    #os #notif-ic, #os #may-settings > svg { display: none; }
    /* App entries CORE draws (launcher, minimized apps): name only, see dropAppIcons(). */
    #os .sk-ico-off { display: none !important; }
    #os #running-dock > .sk-named { width: auto; max-width: 18ch; padding: 0 7px; overflow: hidden; }
    #os #running-dock > .sk-named::after { content: attr(data-sk-name); position: static; font: 500 12px/1.4 var(--sk-mono); white-space: nowrap; }

    /* Hide only the theme/appearance (skin) switcher on the top bar — everything else
       on the top bar and home is left exactly as is. */
    #topbar #skins-btn { display: none; }

    /* Chat compose (#may) attach button: a full-strength "+", always visible in both modes. */
    #os #may #attach-btn {
      display: inline-flex;
      align-items: center;
      justify-content: center;
      padding: 0;
      color: var(--sk-fg);
      opacity: 1;
    }

    /* ---------- Phone layout: collapse the 3-column home into ONE vertical column.
       The app list becomes two text columns on top, widgets go full-width
       below, hero full-width, with no horizontal overflow. The desktop 3-column layout
       above is kept intact for wider screens. ---------- */
    @media (max-width: 640px) {
      #stage.home .home-desk {
        flex-direction: column;
        align-items: stretch;
        min-height: 0;
      }
      #stage.home .app-col {
        display: flex;
        flex: 0 0 auto;
        flex-direction: row;
        flex-wrap: wrap;
        height: auto;
        width: auto;
        max-width: 100%;
        gap: 0;
        overflow-x: hidden;
        margin: 4px 0;
      }
      #stage.home .app-pane { max-width: none; border-right: 0; }
      #stage.home .app-ico { flex: 0 0 50%; width: 50%; min-height: 40px; }
      #stage.home .widget-col {
        width: auto;
        height: auto;
        justify-content: flex-start;
      }
      #stage.home .widget-col .soft-row { margin: 10px; }
      #stage.home .hero { margin: 10px; }

      /* Reveal handle: anchor to the real viewport edge (not to #ws's own box) so it
         can't be nudged/half-clipped by ancestor overflow/transforms on phone browsers
         — that's what made the '‹' tab look like it was poking out oddly. Flush against
         the true screen edge, safe-area aware. */
      #ws .rail-reveal {
        position: fixed;
        left: env(safe-area-inset-left, 0px);
        top: 50%;
      }

      /* App icons OUTSIDE the main home area (launcher grid, files grid, minimized-app
         dock) weren't given any consistent sizing/wrapping rules, so on narrow screens
         they end up different sizes and stack on top of each other. Force every icon
         tile in those containers to wrap into a regular grid of equal-size tiles. */
      #launcher-grid,
      #files-grid,
      #running-dock {
        display: flex;
        flex-wrap: wrap;
        align-content: flex-start;
        gap: 10px;
        max-width: 100%;
        overflow-x: hidden;
      }
      #launcher-grid > *,
      #files-grid > *,
      #running-dock > * {
        flex: 0 0 auto;
        box-sizing: border-box;
        width: 72px;
        max-width: 72px;
      }
    }

    /* ---------- iPhone-style modal/overlay motion.
       Overlays (launcher / files / skins + any preview/confirm sheets rendered
       inside #os) fade their scrim in softly; the inner sheet pops in with a
       spring (overshoot) cubic-bezier. Nothing structural changes — only the
       first paint after the overlay is un-hidden is animated. ---------- */
    @keyframes skin-overlay-fade {
      from { opacity: 0; }
      to { opacity: 1; }
    }
    @keyframes skin-sheet-pop {
      from { opacity: 0; transform: translateY(14px) scale(0.94); }
      to { opacity: 1; transform: translateY(0) scale(1); }
    }
    #os .launcher:not([hidden]),
    #os .overlay:not([hidden]),
    #os .modal:not([hidden]),
    #os .preview:not([hidden]),
    #os .confirm:not([hidden]) {
      animation: skin-overlay-fade 0.18s ease both;
    }
    #os .launcher:not([hidden]) .launcher-sheet,
    #os .overlay:not([hidden]) .launcher-sheet,
    #os .modal:not([hidden]) .modal-sheet,
    #os .modal:not([hidden]) .sheet,
    #os .preview:not([hidden]) .preview-sheet,
    #os .preview:not([hidden]) .sheet,
    #os .confirm:not([hidden]) .confirm-sheet,
    #os .confirm:not([hidden]) .sheet,
    #os .confirm:not([hidden]) .dialog {
      animation: skin-sheet-pop 0.3s cubic-bezier(0.34, 1.56, 0.64, 1) both;
    }

    /* ---------- Chat panel (#may) header layout — fix overlap.
       Make sure the header region flows cleanly top-to-bottom so the status subtitle
       sitting under the title can NEVER collide with the tab row below it.
       Everything is forced into plain, non-absolute, block/flex flow with real spacing. */
    /* Only while the chat is open: a closed panel's display is the shell's decision. */
    #may:where(:not([hidden])):where(#os:not(.dock-hidden) *) { display: flex; }
    #may {
      flex-direction: column;
      min-height: 0;
      overflow: hidden;
    }
    #may .may-head {
      position: relative;      /* not absolute/sticky — stays in normal flow */
      flex: 0 0 auto;
      display: flex;
      align-items: center;
      gap: 8px;
      padding: 10px 14px;
    }
    /* Title + status stack vertically inside their own slot and do not spill
       downward onto the tabs. */
    #may .may-head .may-id {
      display: flex;
      flex-direction: column;
      justify-content: center;
      min-width: 0;
      line-height: 1.2;
    }
    #may .may-head #may-status {
      display: block;
      font-size: 11px;
      line-height: 1.2;
      opacity: 0.55;
      white-space: nowrap;
      overflow: hidden;
      text-overflow: ellipsis;
    }
    /* Tab row is its own block directly below the header, with clear separation —
       guaranteeing no overlap with the status line above it. */
    #may .may-tabs {
      position: relative;
      flex: 0 0 auto;
      z-index: 1;
      display: flex;
      gap: 6px;
      padding: 4px 10px 6px;
    }
    /* ---------- Floating chat overlay (desktop / tablet, right dock).
       The chat panel no longer takes its own column in #ws: it is lifted out of the
       flex flow and floats OVER the home screen on the right, with a soft shadow.
       #stagewrap therefore keeps the full width at all times, so the app-icon column and
       the widget region never shrink, reflow or jump when the chat opens or closes.
       (Phones keep the shell's own phone layout.) */
    @media (min-width: 641px) {
      #os.dock-right #ws > #may {
        position: absolute;
        top: auto;
        right: 0;
        bottom: 0;
        height: var(--sk-may-h, min(max(520px, 75vh), calc(100vh - 48px)));
        min-height: 0;
        max-height: var(--sk-may-max, calc(100vh - 48px));
        left: auto;
        z-index: 30;
        margin: 0;
        flex: none;
        width: min(400px, calc(100% - 60px));
        max-width: calc(100% - 60px);
        box-sizing: border-box;
        border-radius: 0;
        -webkit-backdrop-filter: none;
        backdrop-filter: none;
        animation: skin-may-float-in 0.26s cubic-bezier(0.32, 0.72, 0, 1) both;
      }
      #os.dock-right #ws > #may {
        background: var(--sk-bg);
        border: 1px solid var(--sk-line);
        box-shadow: none;
      }
      #os.dock-right #ws > #stagewrap {
        flex: 1 1 auto !important;
        width: auto !important;
        max-width: none !important;
        margin-right: 0 !important;
        padding-right: 0 !important;
        grid-column: auto !important;
      }
      /* The panel must really float — the shell's own pane/column rules were keeping it in
         a layout column. */
      #os#os:not(.dock-bottom) #ws > #may,
      #os#os.dock-right #ws > #may {
        position: fixed !important;
        inset: auto 0 var(--sk-status-h, 0px) auto !important;
        top: auto !important;
        right: 0 !important;
        bottom: var(--sk-status-h, 0px) !important;   /* rests on the status line */
        left: auto !important;
        height: var(--sk-may-h, min(max(520px, 75vh), calc(100vh - 48px))) !important;
        max-height: var(--sk-may-max, calc(100vh - 48px)) !important;
        min-height: 0 !important;
        width: min(400px, calc(100vw - 60px)) !important;
        max-width: calc(100vw - 60px) !important;
        margin: 0 !important;
        transform: none;
        z-index: 30 !important;
        grid-column: auto !important;
        grid-row: auto !important;
        align-self: auto !important;
        flex: none !important;
      }
    }
    /* Any shell pseudo-layer painted under/over the panel must not re-solidify it. */
    #os #may::before, #os #may::after { background: transparent !important; }
    /* ---------- Chat panel in EVERY layout (incl. phone): one flat opaque surface.
       !important: the shell's own pane styling (and inline styles it sets) would otherwise
       win. Layout/position is NOT forced here — only the surface. */
    #os #may, #os #ws > #may, #os.dock-right #ws > #may {
      -webkit-backdrop-filter: none !important;
      backdrop-filter: none !important;
      background-image: none !important;
      filter: none !important;
      mix-blend-mode: normal !important;
      background-color: var(--sk-bg) !important;
      border: 1px solid var(--sk-line) !important;
      border-radius: 0 !important;
      box-shadow: none !important;
    }
    /* Right dock (desktop/tablet): short sheet in the bottom-right corner, drawn as tmux's active
       pane — a green border on its two open sides. */
    @media (min-width: 641px) {
      #os#os:not(.dock-bottom) #ws > #may {
        border-color: var(--sk-accent) !important;
        border-right: 0 !important;
        border-bottom: 0 !important;
      }
    }
    /* Inner layers stay see-through so the panel reads as one surface (header, tabs, search
       bar, transcript, activity, composer wrapper). The compose field keeps its own. */
    #os #may > .may-head,
    #os #may > .pane-head,
    #os #may > .may-tabs,
    #os #may > .may-searchbar,
    #os #may > .may-thread,
    #os #may > .may-activity,
    #os #may > .may-composer,
    #os #may > #may-thread,
    #os #may > #may-activity {
      background: transparent !important;
      -webkit-backdrop-filter: none !important;
      backdrop-filter: none !important;
      box-shadow: none !important;
    }
    #os #may > .may-head, #os #may > .may-tabs { border-color: var(--sk-line) !important; }
    #os #ws {
      display: flex !important;
      grid-template-columns: none !important;
      filter: none !important;
      -webkit-backdrop-filter: none !important;
      backdrop-filter: none !important;
      -webkit-mask-image: none !important;
      mask-image: none !important;
      opacity: 1 !important;
    }
    /* Chat text in full-strength ink on the flat surface (no halo / text-shadow). */
    #os #may .may-head, #os #may .may-tabs, #os #may-thread { color: var(--sk-fg); }
    #os #may-thread { text-shadow: none; }
    #os #may-thread a:not([class]), #os #stage .pane-body a:not([class]) { color: var(--sk-accent); }
    @keyframes skin-may-float-in {
      from { transform: translateX(16px); }
      to { transform: translateX(0); }
    }

    /* The scrollable transcript takes the remaining height. */
    #may .may-thread {
      flex: 1 1 auto;
      min-height: 0;
      overflow-y: auto;
    }

    /* ---------- Bigger chat internals ONLY (inside #may).
       Scale up what's inside the chat frame so it's clearly easier to read / tap:
         · message text (both the user's and the OS/assistant's messages)
         · the compose input (font size + padding)
         · the in-chat buttons (a touch larger)
       Nothing outside #may is changed, and the kernel's command mount is left alone. ---------- */
    #may-thread {
      font-size: 16.5px;
      line-height: 1.6;
    }
    /* Message bodies on BOTH sides inherit the larger size; force the common text
       wrappers too (with !important) in case a bubble sets its own small size, so the
       enlargement is actually visible on every message. */
    #may-thread,
    #may-thread > *,
    #may-thread p,
    #may-thread li,
    #may-thread span,
    #may-thread div,
    #may-thread .bubble,
    #may-thread .msg,
    #may-thread .msg-text,
    #may-thread .text,
    #may-thread .markdown {
      font-size: 16.5px !important;
      line-height: 1.6 !important;
    }
    /* Keep tiny meta labels (timestamps / role chips) from being blown up too much. */
    #may-thread time,
    #may-thread .meta,
    #may-thread .ts,
    #may-thread .role {
      font-size: 12px !important;
    }
    /* Empty-thread placeholder ("Ready. Tell the assistant what you need.") and other
       hint/idle text in the transcript: readable contrast in both modes. */
    #may-thread [class*="empty"],
    #may-thread [class*="placeholder"],
    #may-thread [class*="hint"],
    #may-thread [class*="idle"],
    #may-thread [class*="ready"],
    #may-thread [class*="intro"] {
      color: var(--sk-muted) !important;
      opacity: 1 !important;
      -webkit-mask-image: none !important;
      mask-image: none !important;
    }
    /* Same, for an unclassed lone placeholder node (kept in its own rule: an engine
       without :has() then drops only this rule, not the one above). */
    #may-thread > :only-child:not(.msg):not(.bubble):not([class*="user"]):not(:has(*)),
    #may-thread > :only-child:not(.msg):not(.bubble):not([class*="user"]):not(:has(.msg, .bubble, button, img, [class*="user"])) > :not(:has(*)) {
      color: var(--sk-muted) !important;
      opacity: 1 !important;
      -webkit-mask-image: none !important;
      mask-image: none !important;
    }
    /* Compose input: clearly larger font + roomier padding (targets the mounted field
       by element, never by the kernel's mount selector). */
    #say-row {
      gap: 10px;
      padding: 12px 14px;
    }
    #say-row input[type="text"],
    #say-row input:not([type]),
    #say-row textarea,
    #say-row [contenteditable="true"] {
      font-size: 16.5px !important;
      padding: 13px 16px !important;
      border-radius: var(--sk-r) !important;
    }
    /* In-chat buttons: bigger for easier tapping (attach keeps its icon rule). */
    #may .icon-btn {
      min-width: 40px;
      min-height: 40px;
    }
    #say-row button {
      font-size: 16px !important;
      min-height: 40px;
    }

    #os { isolation: isolate; }
    /* #ws gets its own stacking layer; content starts right under the top bar. */
    #os #ws { z-index: 1 !important; position: relative; margin-top: 0; }
    /* Overlays that are siblings of #ws must stay above its new stacking layer. */
    #launcher, #files, #may-show, #toasts { z-index: 40; }
    /* Panes run edge to edge. */
    #os.skin-home #ws > #stagewrap { padding-left: 0; padding-bottom: 0; box-sizing: border-box; }
    #os.skin-home #ws > #stagewrap > #stage { padding-top: 0; padding-left: 0; padding-bottom: 0; }

    /* ---------- Small screens: auto-hiding top bar ----------
       Phones (narrow, or short = landscape phone): the bar floats over the content and
       slides up out of view, leaving only a thin edge (+ a small tab with the three green
       dots in the middle) at the top. Tap the edge → it slides back down with all its
       buttons live; tap anywhere outside → it slides away again. While tucked away its
       contents are hidden, so nothing covers an app window's title/close bar.
       Big screens keep the normal bar. Colours only from the per-mode --sk-* palette. */
    @media (max-width: 640px), (max-height: 500px) {
      #os #topbar {
        position: fixed;
        top: 0; left: 0; right: 0;
        z-index: 45;
        transform: translateY(calc(-100% + 8px));
        transition: transform 0.24s ease;
        cursor: pointer;
        touch-action: manipulation;
      }
      #os.skin-tb-open #topbar { transform: translateY(0); cursor: auto; }
      #os:not(.skin-tb-open) #topbar > * { visibility: hidden; pointer-events: none !important; }
      /* centred grab tab hanging just under the edge: a bigger touch target */
      #os #topbar::after {
        content: "";
        position: absolute;
        left: 50%;
        top: 100%;
        width: 52px;
        height: 12px;
        transform: translateX(-50%);
        box-sizing: border-box;
        padding: 0 10px 1px;
        background: var(--sk-dots), var(--sk-bg);
        background-origin: content-box, border-box;
        background-clip: content-box, border-box;
        border: 1px solid var(--sk-line);
        border-top: 0;
        border-radius: 0;
      }
      #os.skin-tb-open #topbar::after { display: none; }
      /* reserve just the thin edge so content starts right under it */
      #os#os #ws { margin-top: 8px; }
    }
    @media (prefers-reduced-motion: reduce) {
      #os #topbar { transition: none; }
    }

    /* ---------- Shared chrome: top bar + Apps/Files sheets + chat ----------
       Sentence-case monospace, square corners, thin rules. Colours come only from --sk-*. */
    #os #topbar .brand, #os #rail, #os #may .may-head .ttl, #os #may .may-tab,
    #os .launcher-head, #os .ap-head, #os .activity-chip, #os #may .may-model {
      font-family: var(--sk-font);
      font-weight: 600;
      text-transform: none;
      letter-spacing: 0;
    }
    #os #rail .wsitem .wname { font-weight: 500; }
    #os #rail .wsitem.active .wname { font-weight: 600; }
    /* Top bar: a single band ruled off underneath. */
    #os #topbar {
      color: var(--sk-fg);
      background: var(--sk-bg);
      border-width: 0 0 1px;
      border-style: solid;
      border-color: var(--sk-line);
      border-radius: 0;
      box-shadow: none;
    }
    #os #topbar .orb { display: none; }   /* brand in words only */
    #os #topbar .sep { color: var(--sk-muted); }
    #os #topbar #ws-name { color: var(--sk-muted); font-weight: 500; }
    #os #topbar .clock { font-family: var(--sk-mono); font-weight: 500; letter-spacing: 0; color: var(--sk-fg); }
    #os .icon-btn {
      border-radius: 0;
      box-shadow: none;
      color: var(--sk-fg);
      background: transparent;
      border: 1px solid transparent;
    }
    #os .icon-btn:hover, #os .icon-btn:focus-visible { color: var(--sk-fg); background: var(--sk-raised); border-color: transparent; }
    #os #topbar button:focus-visible, #os #rail button:focus-visible, #os #may button:focus-visible,
    #os .launcher button:focus-visible, #os #ws .rail-reveal:focus-visible, #os #may-show:focus-visible {
      outline: 2px solid var(--sk-accent);
      outline-offset: 1px;
    }
    #os .activity-chip {
      border-radius: 0;
      box-shadow: none;
      color: var(--sk-fg);
      background: var(--sk-surface);
      border: 1px solid var(--sk-line);
    }
    #os .activity-chip:hover { background: var(--sk-raised); }
    #os .activity-chip .act-dot, #os .notif-unread { border-radius: 0; background: var(--sk-accent); box-shadow: none; }
    #os .activity-panel {
      color: var(--sk-fg);
      background: var(--sk-bg);
      border: 1px solid var(--sk-line);
      border-radius: 0;
      box-shadow: var(--sk-shadow);
      -webkit-backdrop-filter: none;
      backdrop-filter: none;
    }
    #os .ap-head { color: var(--sk-fg); border-bottom: 1px solid var(--sk-line); }
    #os .notif-readall { border-radius: 0; color: var(--sk-fg); background: transparent; border: 1px solid var(--sk-line); }
    #os .notif-readall:hover { background: var(--sk-raised); }
    /* Apps / Files sheets. */
    #os .launcher {
      background: var(--sk-scrim);
      -webkit-backdrop-filter: none;
      backdrop-filter: none;
    }
    #os .launcher-sheet {
      color: var(--sk-fg);
      background: var(--sk-bg);
      border: 1px solid var(--sk-line);
      border-radius: 0;
      box-shadow: var(--sk-shadow);
      -webkit-backdrop-filter: none;
      backdrop-filter: none;
    }
    #os .launcher-head { color: var(--sk-fg); border-bottom: 1px solid var(--sk-line); }
    #os #launcher-grid > * {
      border-radius: var(--sk-r);
      box-shadow: none;
      color: var(--sk-fg);
      background: transparent;
      border: 1px solid transparent;
      font-family: var(--sk-font);
      font-weight: 500;
    }
    #os #launcher-grid > *:hover, #os #launcher-grid > *:focus-visible { background: var(--sk-surface); border-color: var(--sk-line); }
    #os #files-grid > * { border-radius: var(--sk-r); box-shadow: none; border: 1px solid var(--sk-line); background: var(--sk-surface); color: var(--sk-fg); }
    #os #files-grid img { border-radius: 0; }
    /* Chat panel internals. */
    #os #may .may-tab {
      border-radius: 0;
      box-shadow: none;
      color: var(--sk-muted);
      background: transparent;
      border: 1px solid transparent;
    }
    #os #may .may-tab:hover { color: var(--sk-fg); }
    #os #may .may-tab.active { color: var(--sk-on-accent); background: var(--sk-accent-fill); }
    /* Chat tabs read as tmux windows: 0:Chat* 1:Activity */
    #os #may #tab-chat::before { content: "0:"; }
    #os #may #tab-act::before { content: "1:"; }
    #os #may .may-tab.active::after { content: "*"; }
    #os #may .tab-badge { border-radius: 0; color: var(--sk-on-accent); background: var(--sk-accent-fill); }
    #os #may .may-status { color: var(--sk-muted); opacity: 1 !important; }
    #os #may .may-model, #os #may .attach-pill, #os #may .may-search-input {
      border-radius: 0;
      box-shadow: none;
      color: var(--sk-fg);
      background: var(--sk-surface);
      border: 1px solid var(--sk-line);
    }
    #os #may .may-composer { border-top: 1px solid var(--sk-line); }
    #say-row input[type="text"],
    #say-row input:not([type]),
    #say-row textarea {
      color: var(--sk-fg) !important;
      background: var(--sk-surface) !important;
      border: 1px solid var(--sk-line) !important;
      box-shadow: none !important;
    }
    #os #may-thread .bubble, #os #may-thread .msg { border-radius: 0 !important; box-shadow: none !important; background-image: none !important; }
    /* While the chat is open its header already has a Hide button, so the floating button (which
       the shell turns into an X over the messages) steps aside; it returns when the chat closes. */
    #os.skin-chat-open #may-show { display: none !important; }
    /* Floating "open chat" button: the one solid green control. */
    #os #may-show {
      border-radius: 0;
      box-shadow: var(--sk-shadow);
      color: var(--sk-on-accent);
      background: var(--sk-accent-fill);
      border: 1px solid transparent;
    }
    #os #stage .pane { box-shadow: none; background: var(--sk-pane); }

    /* ========== tmux layer ========== */
    /* Form controls do not inherit the font on their own. */
    #os button, #os input, #os textarea, #os select { font-family: var(--sk-mono); }
    #windows > * { border-radius: 0 !important; }
    #os #topbar { background: var(--sk-pane); }
    #os #topbar #clock { display: none; }   /* the clock lives in the status line */

    /* Pane title sitting on the pane's top border (pane-border-status top): ── 0 "apps" ───── */
    #os .sk-ptitle {
      display: flex;
      align-items: center;
      gap: 1ch;
      height: 26px;
      padding: 0;
      font: 500 12px/1.4 var(--sk-mono);
      color: var(--sk-fg);
      white-space: nowrap;
      overflow: hidden;
    }
    #os .sk-ptitle::before, #os .sk-ptitle::after { content: ""; flex: 0 0 2ch; height: 1px; background: var(--sk-muted); }
    #os .sk-ptitle::after { flex: 1 1 auto; }
    #os .sk-ptitle.on::before, #os .sk-ptitle.on::after { background: var(--sk-accent); }
    #os .rail-head .sk-ptitle { flex: 1 1 auto; min-width: 0; }
    #stage.home .widget-col > .sk-ptitle { background: var(--sk-pane); }

    /* Status line: [session] windows … "title" time. In normal flow under #ws, so it never covers
       content; the docked chat rests on it. */
    #os #sk-status {
      flex: 0 0 auto;
      display: flex;
      align-items: stretch;
      box-sizing: border-box;
      width: 100%;
      min-width: 0;
      min-height: 26px;
      padding: 0 8px env(safe-area-inset-bottom, 0px);
      overflow: hidden;
      font: 500 13px/26px var(--sk-mono);
      white-space: pre;
      color: var(--sk-on-accent);
      background: var(--sk-accent-fill);
    }
    #os #sk-status .st-session { flex: 0 0 auto; font-weight: 700; padding-right: 1ch; }
    #os #sk-status .st-wins { flex: 1 1 auto; min-width: 0; display: flex; overflow-x: auto; overflow-y: hidden; scrollbar-width: none; }
    #os #sk-status .st-wins::-webkit-scrollbar { display: none; }
    #os #sk-status .st-win {
      flex: 0 0 auto;
      margin: 0;
      padding: 0 1ch;
      font: inherit;
      color: inherit;
      background: transparent;
      border: 0;
      border-radius: 0;
      cursor: pointer;
    }
    #os #sk-status .st-win:hover { text-decoration: underline; }
    #os #sk-status .st-win:focus-visible { outline: 2px solid currentColor; outline-offset: -2px; }
    /* current window in reverse video */
    #os #sk-status .st-win.on { font-weight: 700; color: var(--sk-accent-fill); background: var(--sk-on-accent); }
    #os #sk-status .st-right { flex: 0 0 auto; max-width: 50%; overflow: hidden; padding-left: 1ch; }
    /* The floating chat button keeps clear of the status line. */
    #os #may-show { margin-bottom: var(--sk-status-h, 0px); }

    /* Controls CORE adds to the rail by itself (new workspace, settings): no drawings, one flat
       text row each. wordsForIcons() writes their label. */
    #os #rail svg, #os #may .may-composer svg, #os [data-sk-auto] svg { display: none !important; }
    #os #rail [data-sk-auto], #os #ws > [data-sk-auto] {
      width: auto !important;
      min-width: 0;
      height: auto !important;
      min-height: 32px;
      padding: 0 10px !important;
      font: 500 13px/1.4 var(--sk-mono) !important;
      text-align: left;
      white-space: nowrap;
      color: var(--sk-fg) !important;
      background: transparent !important;
      border: 0 !important;
      border-radius: 0 !important;
      box-shadow: none !important;
    }
    #os #rail [data-sk-auto]:hover, #os #ws > [data-sk-auto]:hover { color: var(--sk-on-accent) !important; background: var(--sk-accent-fill) !important; }
    #os [data-sk-auto="prefix"]::before { margin-right: 1ch; }

    /* Composer: no box of its own. The rule above it is the only border (green while typing); the field
       and [send] share the first line, the other controls line up under it. The kernel's field and send
       button are only styled, never touched from script. #say-row is repeated in the selectors to
       outweigh the shell's own sizing (round send button, unwrapped mount, boxed field). */
    #os #may .may-composer, #os #may .may-composer * { border-radius: 0 !important; box-shadow: none !important; }
    #os #may#may > .may-composer {
      box-sizing: border-box;
      margin: 0 !important;
      padding: 0 !important;
      border: 0 !important;
      border-top: 1px solid var(--sk-line) !important;
    }
    #os #may#may > .may-composer:focus-within { border-top-color: var(--sk-accent) !important; }
    #os #may .attach-pill, #os #may .may-ctx { margin: 8px 12px 0; }
    #os #may #say-row#say-row#say-row {
      box-sizing: border-box;
      display: flex !important;
      flex-flow: row wrap !important;
      align-items: center !important;
      justify-content: flex-start !important;
      gap: 6px 12px !important;
      width: auto !important;
      height: auto !important;
      margin: 0 !important;
      padding: 8px 12px !important;
      background: transparent !important;
      border: 0 !important;
      outline: 0 !important;
    }
    /* The mount, and any wrapper the kernel puts around the field: one plain row. */
    #os #may #say-row#say-row#say-row > span,
    #os #may #say-row#say-row#say-row > span :is(form, div, span, label):not([hidden]):has(textarea, input, [contenteditable="true"]) {
      box-sizing: border-box;
      position: relative;
      display: flex !important;
      flex-flow: row nowrap !important;
      align-items: flex-end !important;
      gap: 12px !important;
      flex: 1 1 0 !important;
      width: auto !important;
      min-width: 0 !important;
      max-width: none !important;
      height: auto !important;
      min-height: 0 !important;
      margin: 0 !important;
      padding: 0 !important;
      background: transparent !important;
      border: 0 !important;
    }
    /* On its own, so an engine without :has() still lays the mount out. */
    #os #may #say-row#say-row#say-row > span {
      display: flex !important;
      align-items: flex-end !important;
      gap: 12px !important;
      order: -1 !important;
      flex: 1 0 100% !important;
      min-width: 0 !important;
      background: transparent !important;
      border: 0 !important;
    }
    #os #may #say-row#say-row#say-row input[type="text"], #os #may #say-row#say-row#say-row input:not([type]),
    #os #may #say-row#say-row#say-row textarea, #os #may #say-row#say-row#say-row [contenteditable="true"] {
      box-sizing: border-box;
      flex: 1 1 0 !important;
      width: auto !important;
      min-width: 0 !important;
      max-width: none !important;
      min-height: 32px !important;
      max-height: 136px;
      margin: 0 !important;
      padding: 5px 0 !important;   /* the row's 12px is the side padding, shared with the controls below */
      line-height: 22px !important;
      text-indent: 0 !important;
      background: transparent !important;
      border: 0 !important;
      outline: none !important;    /* the rule above turns green on focus */
      caret-color: var(--sk-accent);
    }
    /* Every control: a flat box exactly as wide as its word. */
    #os #may #say-row#say-row#say-row button {
      box-sizing: border-box;
      position: static !important;
      display: inline-flex !important;
      align-items: center !important;
      justify-content: center !important;
      flex: 0 0 auto !important;
      align-self: auto !important;
      width: max-content !important;
      min-width: max-content !important;
      max-width: none !important;
      height: 28px !important;
      min-height: 0 !important;
      aspect-ratio: auto !important;
      margin: 0 !important;
      padding: 0 !important;
      transform: none !important;
      clip-path: none !important;
      line-height: 1 !important;
      color: var(--sk-fg);
      background: transparent !important;
      border: 0 !important;
    }
    #os #may #say-row#say-row#say-row button[hidden] { display: none !important; }
    #os #may #say-row#say-row#say-row > button::before { margin: 0; line-height: 1; }
    #os #may #say-row#say-row#say-row > button:not(#may-settings)::after { content: none !important; }
    #os #may #say-row#say-row#say-row > button:hover { color: var(--sk-accent); }
    #os #may #say-row#say-row#say-row > #voice-btn[aria-pressed="true"] { color: var(--sk-on-accent); background: var(--sk-accent-fill) !important; }
    /* The model name sits at the right end and is cut short when it must be. */
    #os #may #say-row#say-row#say-row > #may-settings {
      flex: 0 1 auto !important;
      min-width: 0 !important;
      margin-left: auto !important;
      overflow: hidden;
      font-size: 12px !important;
      color: var(--sk-muted);
    }
    #os #may #say-row#say-row#say-row > #may-settings > span { min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; line-height: 1.4; }
    #os #may #say-row#say-row#say-row > #may-settings:hover { color: var(--sk-fg); }
    /* Send: a green text block instead of the round arrow. */
    #os #may #say-row#say-row#say-row > span button {
      height: 32px !important;
      font-size: 0 !important;   /* hides an arrow drawn as text too */
      color: var(--sk-on-accent) !important;
      background: var(--sk-accent-fill) !important;
    }
    #os #may #say-row#say-row#say-row > span button::before {
      content: "[send]" !important;
      position: static !important;
      width: auto !important;
      height: auto !important;
      margin: 0 8px !important;
      color: inherit;
      background: none;
      border: 0;
      font: 700 13px/1 var(--sk-mono);
      white-space: nowrap;
    }
    #os.sk-vi #may #say-row#say-row#say-row > span button::before { content: "[gửi]" !important; }
    #os #may #say-row#say-row#say-row > span button:is([class*="stop" i], [title*="stop" i], [aria-label*="stop" i])::before { content: "[stop]" !important; }
    #os #may #say-row#say-row#say-row > span button:is([title*="dừng" i], [aria-label*="dừng" i])::before { content: "[dừng]" !important; }
    #os #may #say-row#say-row#say-row > span button::after { content: none !important; }
    #os #may #say-row#say-row#say-row > span button:disabled { color: var(--sk-muted) !important; background: var(--sk-raised) !important; opacity: 1 !important; }
    @media (max-width: 640px) {   /* finger-sized */
      #os #may #say-row#say-row#say-row button, #os #may #say-row#say-row#say-row > span button { height: 40px !important; }
      #os #may #say-row#say-row#say-row > button:not(#may-settings) { min-width: 40px !important; }
    }

    /* Words are wider than icons: let the top bar take a second row when it has to. */
    @media (max-width: 900px) {
      #os #topbar { flex-wrap: wrap; height: auto; min-height: 44px; row-gap: 4px; }
      #os #topbar > * { max-width: 100%; }
    }
    /* The tucked-away bar floats over content, so there it is solid. */
    @media (max-width: 640px), (max-height: 500px) {
      #os #topbar { background: var(--sk-bg); }
    }
    @media (max-width: 640px) {
      #os #topbar .icon-btn[data-sk] { min-height: 40px; }
      #os #running-dock > .sk-named { max-width: 18ch; }
      #os #sk-status { min-height: 32px; font-size: 12px; line-height: 32px; }
      #os #sk-status .st-title { display: none; }
    }

    /* ========== Chat as a strip along the bottom (dock-bottom) ==========
       .skin-chat-strip is set by enforceMaySheet(). One 24px bar (tabs + title + status + buttons),
       a one-line prompt at the bottom, and everything between them is the transcript. */
    @media (min-width: 641px) {
      #os.skin-chat-strip #ws { box-sizing: border-box; flex-direction: row !important; }
      /* The strip sits under the rail and the stage; both end where it begins. */
      #os.skin-chat-strip.skin-chat-open #ws { padding-bottom: var(--sk-strip-h, 0px) !important; }
      #os.skin-chat-strip #ws > #may {
        position: absolute !important;
        inset: auto 0 0 0 !important;
        width: auto !important;
        max-width: none !important;
        height: clamp(200px, 30vh, 280px);   /* a height the shell sets inline still wins */
        min-height: min(160px, 50vh) !important;
        max-height: 60vh !important;
        margin: 0 !important;
        box-sizing: border-box;
        z-index: 30;
      }
    }
    /* Same weight as the display rule near the top, so a closed panel stays the shell's decision. */
    #may:where(:not([hidden])):where(#os.skin-chat-strip:not(.dock-hidden) *) { display: grid; }
    #os.skin-chat-strip #may {
      grid-template-columns: auto minmax(0, 1fr);
      grid-template-rows: 24px auto minmax(0, 1fr) auto;
      gap: 0;
      padding: 0;
    }
    #os.skin-chat-strip #may > * { grid-column: 1 / -1; min-width: 0; }
    #os.skin-chat-strip #may > .may-tabs { grid-area: 1 / 1; }
    #os.skin-chat-strip #may > .may-head { grid-area: 1 / 2; }
    #os.skin-chat-strip #may > .may-searchbar { grid-row: 2; margin: 0; padding: 2px 8px; }
    #os.skin-chat-strip #may > .may-thread, #os.skin-chat-strip #may > .may-activity {
      grid-row: 3;
      height: auto;
      min-height: 0;
      max-height: none;
      margin: 0;
      padding: 4px 10px;
      overflow-y: auto;
    }
    #os.skin-chat-strip #may > .may-composer { grid-row: 4; }
    /* The bar. */
    #os.skin-chat-strip #may > .may-tabs, #os.skin-chat-strip #may > .may-head {
      box-sizing: border-box;
      height: 24px;
      min-height: 0;
      margin: 0;
      padding: 0;
      align-items: stretch;
      gap: 0;
      border: 0;
      border-bottom: 1px solid var(--sk-line);
      font: 500 12px/23px var(--sk-mono);
      white-space: nowrap;
      overflow: hidden;
    }
    #os.skin-chat-strip #may .may-tab {
      display: inline-flex;
      align-items: center;
      flex: 0 0 auto;
      width: auto;
      height: 23px;
      min-height: 0;
      margin: 0;
      padding: 0 1ch;
      border: 0;
      font-size: 12px;
      line-height: 23px;
    }
    #os.skin-chat-strip #may .tab-badge { height: auto; min-height: 0; margin: 0 0 0 1ch; padding: 0 4px; font-size: 11px; line-height: 15px; }
    #os.skin-chat-strip #may > .may-head { padding-left: 1ch; }
    #os.skin-chat-strip #may .may-head .grip { display: none; }   /* nothing to spare for it in 24px */
    #os.skin-chat-strip #may .may-head .may-id { flex: 1 1 auto; flex-direction: row; justify-content: flex-start; align-items: center; gap: 1ch; line-height: 23px; overflow: hidden; }
    #os.skin-chat-strip #may .may-head .ttl { flex: 0 0 auto; font-size: 12px; line-height: 23px; }
    #os.skin-chat-strip #may .may-head #may-status { flex: 0 1 auto; min-width: 0; margin: 0; font-size: 12px; line-height: 23px; }
    #os.skin-chat-strip #may .may-head .pane-ctrl { flex: 0 0 auto; display: flex; align-items: stretch; gap: 0; margin: 0 0 0 auto; }
    #os.skin-chat-strip #may .may-head .icon-btn { height: 23px; min-width: 0; min-height: 0; margin: 0; padding: 0 1ch; border: 0; }
    #os.skin-chat-strip #may .may-head [data-sk]::before { font-size: 12px; }
    #os.skin-chat-strip #may button:focus-visible { outline-offset: -2px; }
    /* Transcript: same text size, tighter spacing. */
    #os.skin-chat-strip #may-thread { gap: 4px; }
    #os.skin-chat-strip #may-thread, #os.skin-chat-strip #may-thread :is(p, li, span, div) { line-height: 1.45 !important; }
    #os.skin-chat-strip #may-thread :is(.bubble, .msg) { padding-top: 2px !important; padding-bottom: 2px !important; }
    /* Prompt line: everything on one row; the rule above it turns green while typing. */
    #os.skin-chat-strip #may > .may-composer { gap: 0; }
    #os.skin-chat-strip #may .attach-pill, #os.skin-chat-strip #may .may-ctx { margin: 2px 10px 0; padding-top: 0; padding-bottom: 0; }
    #os.skin-chat-strip #may .attach-pill .icon-btn { min-width: 0; min-height: 20px; height: 20px; }
    #os.skin-chat-strip #may #say-row#say-row#say-row {
      flex-wrap: nowrap !important;
      align-items: flex-end !important;
      gap: 1ch !important;
      min-height: 28px;
      padding: 0 10px !important;   /* same side padding as the transcript */
    }
    /* The prompt mark belongs to the field's own box, not to the row: however the shell wraps the row,
       ">" stays on the first typed line. Same size, line height and top padding as the field below. */
    #os.skin-chat-strip #may #say-row#say-row#say-row > span { flex: 1 1 0 !important; gap: 1ch !important; }
    #os.skin-chat-strip #may #say-row#say-row#say-row > span::before {
      content: ">";
      content: ">" / ""; /* silent for screen readers where supported */
      position: absolute;
      left: 0;
      top: 0;
      z-index: 1;
      padding: 3px 0;
      font: 700 16.5px/22px var(--sk-mono);
      color: var(--sk-accent);
      pointer-events: none;
    }
    #os.skin-chat-strip #may #say-row#say-row#say-row input[type="text"], #os.skin-chat-strip #may #say-row#say-row#say-row input:not([type]),
    #os.skin-chat-strip #may #say-row#say-row#say-row textarea, #os.skin-chat-strip #may #say-row#say-row#say-row [contenteditable="true"] {
      min-height: 28px !important;
      max-height: 72px;           /* a long message scrolls instead of eating the transcript */
      padding: 3px 0 3px 2ch !important;   /* room for ">" + a space; further lines align with the first */
    }
    #os.skin-chat-strip #may #say-row#say-row#say-row button { height: 28px !important; }
    #os.skin-chat-strip #may #say-row#say-row#say-row > span button { height: 22px !important; margin: 3px 0 !important; }
    #os.skin-chat-strip #may #say-row#say-row#say-row > #may-settings { max-width: 24ch !important; margin-left: 0 !important; }
`;
  const injectSkinStyle = () => {
    const prev = $("#skin-glass-style"); // id kept from earlier versions so a live re-skin replaces the old rules
    if (prev) { if (prev.textContent !== SKIN_CSS) prev.textContent = SKIN_CSS; return; }
    const style = document.createElement("style");
    style.id = "skin-glass-style";
    style.textContent = SKIN_CSS;
    document.head.appendChild(style);
  };

  // ---------- chrome (theme / background / dock) ----------
  // "aurora" is the OS default and has no entry here: this skin paints its own ripples for it.
  const BG = { calm: "radial-gradient(900px 600px at 50% 0%, rgba(63,185,80,0.12), transparent 60%), linear-gradient(180deg,#0b140f,#080b0a)" };
  const BG_LIGHT = { calm: "radial-gradient(900px 600px at 50% 0%, rgba(63,185,80,0.14), transparent 60%), linear-gradient(180deg,#f3f8f4,#e6efe8)" };
  const PALETTE_ROLES = { bg: ["--bg", "--ground"], surface: ["--surface", "--surface-2"], fg: ["--fg"], accent: ["--accent"], line: ["--line", "--line-2"], muted: ["--muted"] };
  // Chat panel surface, enforced inline with !important: the shell sets its own inline /
  // !important pane styles on #may (solid fill, column placement), which beat stylesheet
  // rules. Inline-important wins over both, so the panel truly floats over the home screen.
  const enforceMaySheet = () => {
    const may = document.getElementById("may");
    const os = document.getElementById("os");
    if (!may || !os) return;
    const s = may.style;
    const imp = (k, v) => s.setProperty(k, v, "important");
    const sbH = statusHeight(); // the docked sheet rests on the status line
    os.style.setProperty("--sk-status-h", sbH + "px");
    imp("background-image", "none");
    // The colour follows the mode via the skin's own variables.
    imp("background-color", "var(--sk-bg)");
    imp("-webkit-backdrop-filter", "none");
    imp("backdrop-filter", "none");
    imp("border-radius", "0");
    imp("box-shadow", "none");
    imp("border", "1px solid var(--sk-line)");
    imp("opacity", "1");
    imp("filter", "none");
    const phone = !!window.matchMedia?.("(max-width: 640px)").matches;
    // Bottom dock = the compact strip. On a phone the shell decides the height, so only when it is low.
    const low = may.offsetHeight > 0 && may.offsetHeight <= 320;
    const strip = os.classList.contains("dock-bottom") && (!phone || low);
    if (os.classList.contains("skin-chat-strip") !== strip) os.classList.toggle("skin-chat-strip", strip);
    const floatProps = ["position", "inset", "top", "right", "bottom", "left", "z-index", "width", "max-width", "height", "min-height", "max-height", "box-sizing", "overflow", "margin", "flex", "align-self", "grid-row", "grid-column"];
    if (!os.classList.contains("dock-bottom") && !phone) {
      // Short bottom-right sheet pinned to the VIEWPORT (position: fixed), so neither the
      // shell's column/inset rules on #may nor the size of #ws can stretch it back to full
      // height: flush bottom + right, ~75% of the area under the top bar (min 520px).
      // Tall right column: ~75% of the area BELOW the top bar (min 520px), never taller
      // than that area itself. Published as CSS vars on #os so the stylesheet agrees.
      const tbEl = document.getElementById("topbar");
      const tbBottom = tbEl ? Math.max(0, Math.round(tbEl.getBoundingClientRect().bottom)) : 0;
      const avail = Math.max(0, window.innerHeight - tbBottom - sbH);
      const h = Math.round(Math.min(avail, Math.max(520, avail * 0.75)));
      os.style.setProperty("--sk-may-h", h + "px");
      os.style.setProperty("--sk-may-max", avail + "px");
      imp("position", "fixed");
      imp("inset", `auto 0px ${sbH}px auto`);
      imp("top", "auto");
      imp("right", "0px");
      imp("bottom", sbH + "px");
      imp("left", "auto");
      imp("z-index", "30");
      imp("width", "min(400px, calc(100vw - 60px))");
      imp("max-width", "calc(100vw - 60px)");
      imp("height", h + "px");
      imp("min-height", "0px");
      imp("max-height", h + "px");
      imp("flex", "none");
      imp("align-self", "auto");
      imp("grid-row", "auto");
      imp("grid-column", "auto");
      // tmux's active pane: a green rule on its two open sides.
      imp("border-color", "var(--sk-accent)");
      imp("border-right", "0");
      imp("border-bottom", "0");
      imp("box-sizing", "border-box");
      imp("overflow", "hidden");
      imp("margin", "0");
    } else {
      for (const k of floatProps) { // other docks / phone: shell layout
        if (strip && k === "height" && !s.getPropertyPriority(k)) continue; // a strip height set by the shell
        s.removeProperty(k);
      }
      if (strip) { // one green rule on its open side, like the right dock
        imp("border-width", "1px 0 0");
        imp("border-color", "var(--sk-accent)");
        if (may.offsetHeight) os.style.setProperty("--sk-strip-h", may.offsetHeight + "px"); // room kept for it in #ws
      }
    }
    // Inner wrappers stay see-through so the panel reads as one surface.
    for (const n of may.querySelectorAll(":scope > .may-head, :scope > .may-tabs, :scope > .may-searchbar, :scope > .may-thread, :scope > .may-activity, :scope > .may-composer")) {
      n.style.setProperty("background", "transparent", "important");
    }
  };
  // The kernel may rewrite #may's inline geometry (open/close, dock changes, resize), which
  // would undo the short sheet. Watch #may + #os and re-apply (batched, loop-safe).
  let mayGuard = null, mayGuardQueued = false, mayGuardWriting = false;
  // Is the chat really on screen, with its own Hide button reachable? Measured rather than read
  // from the shell's state, so the floating button can never be missing while the chat is closed.
  const onScreen = (n) => {
    if (!n || !n.isConnected) return false;
    const cs = getComputedStyle(n);
    if (cs.display === "none" || cs.visibility === "hidden" || Number(cs.opacity) === 0) return false;
    const r = n.getBoundingClientRect();
    return r.width > 1 && r.height > 1 && r.right > 1 && r.bottom > 1 && r.left < window.innerWidth - 1 && r.top < window.innerHeight - 1;
  };
  const syncChatOpen = () => {
    const os = document.getElementById("os");
    const open = onScreen(document.getElementById("may")) && onScreen(document.getElementById("may-hide"));
    if (os && os.classList.contains("skin-chat-open") !== open) {
      os.classList.toggle("skin-chat-open", open);
      if (os.classList.contains("skin-chat-strip")) scheduleFit(); // the stage just changed height
    }
  };
  const runMayGuard = () => {
    mayGuardQueued = false;
    mayGuardWriting = true;
    try { enforceMaySheet(); } catch {}
    try { syncChatOpen(); } catch {}
    try { mayGuard?.takeRecords(); } catch {}
    mayGuardWriting = false;
  };
  const queueMayGuard = () => {
    if (mayGuardWriting || mayGuardQueued) return;
    mayGuardQueued = true;
    (window.requestAnimationFrame || setTimeout)(runMayGuard);
  };
  const ensureMayGuard = () => {
    const may = document.getElementById("may");
    const os = document.getElementById("os");
    if (!may || !os || typeof MutationObserver === "undefined") return;
    if (mayGuard && mayGuard.__may === may) return;
    try { mayGuard?.disconnect(); } catch {}
    mayGuard = new MutationObserver(queueMayGuard);
    mayGuard.__may = may;
    mayGuard.observe(may, { attributes: true, attributeFilter: ["style", "class", "hidden"] });
    mayGuard.observe(os, { attributes: true, attributeFilter: ["class"] });
    mayGuard.observe(document.body, { attributes: true, attributeFilter: ["class"] });
    const show = document.getElementById("may-show"); // the shell relabels it as the chat opens / closes
    if (show) mayGuard.observe(show, { attributes: true, attributeFilter: ["class", "hidden", "title", "aria-label", "aria-expanded"], childList: true });
    // Measure again once an open / close animation has settled.
    for (const ev of ["transitionend", "animationend"]) may.addEventListener(ev, (e) => { if (e.target === may) queueMayGuard(); });
    if (!ensureMayGuard.__resize) {
      ensureMayGuard.__resize = true;
      document.addEventListener("click", () => setTimeout(queueMayGuard, 400), true);
      window.addEventListener("resize", queueMayGuard, { passive: true });
    }
  };
  // Small screens: the top bar tucks away (CSS) and opens on a tap on its thin edge,
  // closing again on a tap outside it. Listeners are installed once, on document, so a
  // rebuilt #topbar keeps working. The tap that opens the bar swallows its own click so
  // it can't land on a button that slid under the finger.
  const TB_SMALL = "(max-width: 640px), (max-height: 500px)";
  let tbSwallowUntil = 0;
  const tbSmall = () => !!window.matchMedia?.(TB_SMALL).matches;
  const setTbOpen = (open) => {
    const os = document.getElementById("os");
    if (os) os.classList.toggle("skin-tb-open", !!open);
  };
  const ensureTopbarPeek = () => {
    if (ensureTopbarPeek.__done) return;
    ensureTopbarPeek.__done = true;
    const inBar = (t) => !!(t && t.closest && t.closest("#topbar"));
    const isOpen = () => !!document.getElementById("os")?.classList.contains("skin-tb-open");
    document.addEventListener("pointerdown", (e) => {
      if (!tbSmall()) return;
      if (inBar(e.target)) {
        if (!isOpen()) { setTbOpen(true); tbSwallowUntil = Date.now() + 450; }
      } else if (isOpen()) {
        setTbOpen(false); // tap outside → tuck away (the tap still reaches its target)
      }
    }, true);
    document.addEventListener("click", (e) => {
      if (Date.now() < tbSwallowUntil && inBar(e.target)) { e.preventDefault(); e.stopPropagation(); }
    }, true);
    // Keyboard: tabbing into a bar button opens it; leaving the bar closes it.
    document.addEventListener("focusin", (e) => {
      if (!tbSmall()) return;
      if (inBar(e.target)) setTbOpen(true);
      else if (isOpen()) setTbOpen(false);
    }, true);
    document.addEventListener("keydown", (e) => {
      if (e.key === "Escape" && tbSmall() && isOpen()) setTbOpen(false);
    });
    try { window.matchMedia(TB_SMALL).addEventListener("change", () => setTbOpen(false)); } catch {}
  };
  // ---------- tmux status line + words instead of icons ----------
  const statusHeight = () => Math.round(document.getElementById("sk-status")?.getBoundingClientRect().height || 0);
  let curWin = null, lastWin = null; // tmux flags: * = current window, - = the one before it
  const statusClock = () => {
    const n = document.querySelector("#sk-status .st-clock");
    if (!n) return;
    const now = new Date();
    const text = getShell().topClock === false ? "" : ` ${now.toLocaleTimeString(locale(), { hour: "2-digit", minute: "2-digit", hourCycle: "h23" })} ${now.toLocaleDateString(locale(), { day: "2-digit", month: "short" })}`;
    if (n.textContent !== text) n.textContent = text;
  };
  const renderStatus = () => {
    const ws = $("#ws");
    if (!ws) return;
    let bar = document.getElementById("sk-status");
    if (!bar) {
      bar = el("nav");
      bar.id = "sk-status";
      ws.after(bar);
    }
    bar.setAttribute("aria-label", isEN() ? "Status line" : "Thanh trạng thái");
    const active = getShell().active;
    if (active !== curWin) { lastWin = curWin; curWin = active; }
    const wins = el("div", "st-wins");
    let on = null;
    for (const [i, w] of [...getWorkspaces()].entries()) {
      const isOn = w.name === active;
      const b = el("button", "st-win" + (isOn ? " on" : ""), `${i}:${w.name}${isOn ? "*" : w.name === lastWin ? "-" : ""}`);
      b.type = "button";
      if (isOn) { b.setAttribute("aria-current", "page"); on = b; }
      b.onclick = () => switchWs(w.name);
      wins.append(b);
    }
    const right = el("div", "st-right");
    right.append(el("span", "st-title", `"${active || ""}"`), el("span", "st-clock"));
    bar.replaceChildren(el("span", "st-session", "[shedware]"), wins, right);
    statusClock();
    if (on) wins.scrollLeft = Math.max(0, on.offsetLeft - wins.offsetLeft - 24); // keep the current one in view
  };
  // One timer per page; the latest skin instance owns it.
  clearInterval(globalThis.__paiStatusTimer);
  globalThis.__paiStatusTimer = setInterval(() => { try { statusClock(); } catch {} }, 5000);

  const labelButtons = () => {
    const en = isEN();
    const words = {
      "tile-btn": en ? "tile" : "xếp", "apps-btn": en ? "apps" : "ứng dụng", "files-btn": en ? "files" : "tệp",
      "browser-btn": "web", "settings-btn": en ? "settings" : "cài đặt", "dock-cycle": "dock", "notif-btn": en ? "inbox" : "thông báo",
      "launcher-close": "[x]", "files-close": "[x]", "files-upload": en ? "upload" : "tải lên",
      "may-search": en ? "find" : "tìm", "may-hide": "[-]", "attach-btn": "[+]", "attach-clear": "[x]", "voice-btn": "[mic]", "may-show": ">_",
    };
    for (const [id, word] of Object.entries(words)) document.getElementById(id)?.setAttribute("data-sk", word);
    $("#may .may-head .grip")?.setAttribute("data-sk", "::");
    document.getElementById("os")?.classList.toggle("sk-vi", !en);
  };
  // CORE also adds controls of its own (new workspace, settings…) to the rail, after renderRail().
  // Give every control there that is drawn with an SVG a text label; CSS hides the drawing.
  const hasShownText = (n) => [...n.childNodes].some((c) =>
    c.nodeType === 3 ? !!c.textContent.trim()
      : c.nodeType === 1 && c.tagName.toLowerCase() !== "svg" && getComputedStyle(c).display !== "none" && hasShownText(c));
  const wordsForIcons = () => {
    const en = isEN();
    const rail = $("#rail");
    const composer = $("#may .may-composer");
    for (const root of [rail, composer, ...document.querySelectorAll("#ws > *:not(#rail):not(#stagewrap):not(#may)")]) {
      if (!root) continue;
      for (const svg of root.querySelectorAll("svg")) {
        if (svg.closest("#say-row > span")) continue; // the kernel's own controls: CSS only
        const up = svg.parentElement;
        const ok = (n) => n && root.contains(n) && n !== rail && n !== composer;
        const ctl = [up.closest('button, a, [role="button"]'), up.closest("[title], [aria-label]"), up].find(ok);
        if (!ctl || ctl.id === "may-settings" || ctl.classList.contains("wsitem")) continue;
        if (ctl.hasAttribute("data-sk") && !ctl.hasAttribute("data-sk-auto")) continue; // labelled by id
        // An icon holder left empty would still show its box.
        for (let p = up; p && p !== ctl; p = p.parentElement) if (!p.textContent.trim()) p.classList.add("sk-ico-off");
        const name = (ctl.title || ctl.getAttribute("aria-label") || ctl.textContent || "").trim();
        const hint = [name, ctl.id, ctl.getAttribute("class") || ""].join(" ");
        const isSet = /setting|gear|cài đặt/i.test(hint);
        const isNew = !isSet && /\b(new|add|create)\b|mới|thêm|tạo/i.test(hint);
        const texty = hasShownText(ctl);
        let word = "";
        if (texty) word = isNew ? "[+]" : "";
        else if (isSet) word = en ? "[settings]" : "[cài đặt]";
        else if (isNew) word = en ? "[+] new" : "[+] mới";
        else word = "[" + (name.toLowerCase().slice(0, 16).trim() || "…") + "]";
        ctl.setAttribute("data-sk-auto", texty ? "prefix" : "label");
        if (word) ctl.setAttribute("data-sk", word); else ctl.removeAttribute("data-sk");
      }
    }
  };
  const watchIcons = () => {
    try { wordsForIcons(); } catch {}
    globalThis.__paiWordWatch?.disconnect(); // the latest skin instance wins
    if (typeof MutationObserver === "undefined") return;
    const watch = (globalThis.__paiWordWatch = new MutationObserver(() => { try { wordsForIcons(); } catch {} }));
    const rail = $("#rail"), ws = $("#ws"), composer = $("#may .may-composer");
    if (rail) watch.observe(rail, { childList: true, subtree: true });
    if (ws) watch.observe(ws, { childList: true });
    if (composer) watch.observe(composer, { childList: true, subtree: true });
  };
  // CORE draws the launcher and the minimized-app dock with appIconEl(). Recognise that element by
  // its class and hide it, but only where a name remains (visible text, or the entry's tooltip).
  let iconClass = "";
  const dropAppIcons = () => {
    if (!iconClass) return;
    for (const it of document.querySelectorAll("#launcher-grid > *, #running-dock > *")) {
      for (const ic of it.querySelectorAll("." + CSS.escape(iconClass))) {
        const rest = it.textContent.replace(ic.textContent, "").trim();
        const name = it.title || it.getAttribute("aria-label") || "";
        if (!rest && !(name && it.closest("#running-dock"))) continue;
        ic.classList.add("sk-ico-off");
        if (!rest) { it.classList.add("sk-named"); it.setAttribute("data-sk-name", name); }
      }
    }
  };
  const watchAppIcons = (apps) => {
    if (!iconClass && apps[0]) {
      try { iconClass = appIconEl?.(apps[0])?.classList?.[0] || ""; } catch {}
    }
    dropAppIcons();
    globalThis.__paiIconWatch?.disconnect(); // the latest skin instance wins
    if (typeof MutationObserver === "undefined") return;
    const watch = (globalThis.__paiIconWatch = new MutationObserver(dropAppIcons));
    for (const id of ["launcher-grid", "running-dock"]) {
      const n = document.getElementById(id);
      if (n) watch.observe(n, { childList: true, subtree: true });
    }
  };

  const applyChrome = () => {
    injectSkinStyle();
    try { labelButtons(); } catch {}
    try { watchIcons(); } catch {}
    // Live re-skin: drop decoration nodes an earlier version of this skin left in the chrome.
    for (const n of document.querySelectorAll("#os > .skin-snow, #topbar > .skin-garland")) n.remove();
    try { ensureTopbarPeek(); } catch {} // phones: tuck-away top bar, tap the edge to reveal
    const shell = getShell();
    const os = $("#os");
    os.classList.toggle("light", shell.theme === "light");
    os.classList.remove("dock-right", "dock-left", "dock-bottom", "dock-float", "dock-hidden");
    os.classList.add("dock-" + (shell.dock || "right"));
    $("#may-show").hidden = false; // the shell's open/close button; CSS hides it while the chat is open
    try { renderStatus(); } catch {} // carries the clock too (left out when shell.topClock is false)
    const root = document.documentElement.style;
    // Custom palette overrides the mode defaults (inline wins over :root; clearing restores).
    for (const vars of Object.values(PALETTE_ROLES)) for (const v of vars) root.removeProperty(v);
    const pal = shell.palette && typeof shell.palette === "object" ? shell.palette : null;
    const hex = (h) => (/^#?[0-9a-f]{3,8}$/i.test(String(h)) ? (String(h).startsWith("#") ? h : "#" + h) : null);
    let ownNeutrals = false; // the owner recoloured more than the accent → the skin follows their palette
    if (pal) {
      for (const [role, h] of Object.entries(pal)) {
        const v = hex(h);
        if (!v || !PALETTE_ROLES[role]) continue;
        for (const cssVar of PALETTE_ROLES[role]) root.setProperty(cssVar, v);
        if (role !== "accent") ownNeutrals = true;
      }
    }
    os.classList.toggle("skin-pal", ownNeutrals);
    os.classList.toggle("skin-own-accent", !!(pal && hex(pal.accent)));
    // Wallpaper precedence: the owner's image > colour > free gradient > named preset > their
    // palette's background > the skin's own ripples (wp stays null).
    const bg = shell.background;
    const presets = shell.theme === "light" ? BG_LIGHT : BG;
    let wp = ownerWallpaperImage(shell);
    if (!wp) {
      if (hex(bg)) wp = `linear-gradient(${hex(bg)}, ${hex(bg)})`; // as an image layer, so the sizing in CSS applies
      else if (typeof bg === "string" && /-gradient\(/.test(bg)) wp = bg;
      else if (bg === "calm") wp = presets.calm;
      else if (bg !== "none" && pal && hex(pal.bg)) wp = `linear-gradient(162deg, ${hex(pal.surface) || hex(pal.bg)}, ${hex(pal.bg)})`;
    }
    if (wp) root.setProperty("--wallpaper", wp);
    else root.removeProperty("--wallpaper");
    os.classList.toggle("skin-bg-own", !!wp);
    os.classList.toggle("skin-bg-none", !wp && bg === "none");
    try { enforceMaySheet(); } catch {} // inline !important surface + float, beats shell inline styles
    try { ensureMayGuard(); } catch {} // re-apply if the kernel rewrites #may's geometry
    try { syncChatOpen(); } catch {}
    try { scheduleFit(); } catch {} // dock may have changed → re-reserve room for the chat panel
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
    if (src.app) { mountWidgetApp(body, src.app); return; } // mini-app widget
    if (src.widget === "clock") {
      const now = new Date();
      body.append(el("div", "w-clock", now.toLocaleTimeString(locale(), { hour: "2-digit", minute: "2-digit" })));
      body.append(el("div", "w-sub", now.toLocaleDateString(locale(), { weekday: "long", day: "numeric", month: "numeric" })));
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
      c.append(el("span", null, String(items.length)), el("small", null, isEN() ? " items" : " mục"));
      body.append(c);
      const ul = el("ul", "w-mini");
      for (const e of items.slice(0, 3)) ul.append(el("li", null, firstField(e)));
      body.append(ul);
    } else if (src.widget === "list") {
      const ul = el("ul", "w-mini");
      for (const e of items.slice(0, 4)) ul.append(el("li", null, firstField(e, src.field)));
      body.append(ul.children.length ? ul : el("div", "w-sub", isEN() ? "empty" : "trống"));
    } else if (src.widget === "value") {
      body.append(el("div", "w-count", items[0] ? firstField(items[0], src.field) : "—"));
    } else {
      body.append(el("div", "w-sub", `widget: ${src.widget || "?"}`));
    }
  };

  // ---------- stage / rail ----------
  // Flip the rail between fully-shown and fully-hidden (slid off the left edge). The
  // reveal handle's visibility mirrors the state so there's always a way back.
  const setRailHidden = (hidden) => {
    railHidden = hidden;
    try { localStorage.setItem(RAIL_KEY, hidden ? "1" : "0"); } catch {}
    const rail = $("#rail");
    if (rail) rail.classList.toggle("hidden", hidden);
    const handle = $("#ws .rail-reveal");
    if (handle) handle.classList.toggle("show", hidden);
  };
  // Ensure the single left-edge reveal handle exists (lives in #ws, outside the rail so
  // it survives when the rail slides away). Shown only while the rail is hidden.
  const ensureRevealHandle = () => {
    const ws = $("#ws");
    if (!ws) return;
    let handle = ws.querySelector(".rail-reveal");
    if (!handle) {
      handle = el("button", "rail-reveal");
      handle.type = "button";
      ws.appendChild(handle);
    }
    handle.textContent = ">"; // "bring the rail back in"
    handle.onclick = () => setRailHidden(false); // rebound each time: the handle outlives a live re-skin
    handle.title = isEN() ? "Show workspaces" : "Hiện không gian";
    handle.setAttribute("aria-label", handle.title);
    handle.classList.toggle("show", railHidden);
  };

  const renderRail = () => {
    const shell = getShell();
    const rail = $("#rail");
    rail.replaceChildren();
    rail.classList.toggle("hidden", railHidden);
    ensureRevealHandle();
    // Head row: a toggle that fully hides the rail (slides it off-screen), next to the eyebrow.
    const head = el("div", "rail-head");
    const toggle = el("button", "rail-toggle");
    toggle.type = "button";
    toggle.setAttribute("aria-expanded", String(!railHidden));
    toggle.title = isEN() ? "Hide workspaces" : "Ẩn không gian";
    toggle.textContent = "<"; // "slide the whole rail away off the left edge"
    toggle.setAttribute("aria-label", toggle.title);
    toggle.onclick = () => setRailHidden(true);
    head.append(el("div", "eyebrow sk-ptitle", isEN() ? "Workspaces" : "Không gian"), toggle);
    rail.append(head);
    for (const [i, w] of [...getWorkspaces()].entries()) {
      const it = el("div", "wsitem" + (w.name === shell.active ? " active" : ""));
      it.title = w.name; // name stays reachable as a tooltip
      it.append(el("span", "idx", `${i}:`), el("span", "wname", w.name));
      it.onclick = () => switchWs(w.name);
      rail.append(it);
    }
    // Dev reset: wipe everything + re-seed a fresh board.
    const purge = el("button", "rail-purge");
    purge.append(el("span", "purge-label", ":purge")); // like a tmux command
    purge.title = isEN() ? "Wipe all apps + chat + data and rebuild from scratch (dev)" : "Xoá sạch app + chat + dữ liệu, dựng lại từ đầu (dev)";
    purge.onclick = doPurge;
    rail.append(purge);
    try { renderStatus(); } catch {} // the same workspaces, as tmux windows
  };

  // Size the home app-icon column to the viewport: as many rows as fit between the
  // column's top and the bottom of the visible area (minus a bottom margin), so it uses
  // nearly the full screen height and spills into a new column only when it runs out.
  // Keep stage content (hero card, widget row) clear of the docked Assistant panel:
  // measure how far #may intrudes over the stage from the right and reserve that width
  // (+ a gap) as right padding, so cards stop before the panel instead of running under it.
  const fitStageInset = () => {
    const stage = document.getElementById("stage");
    if (!stage) return;
    const may = document.getElementById("may");
    let inset = 0;
    // Right-docked chat FLOATS over the home screen as an overlay: reserve nothing, so
    // the stage / widget grid keep their full width whether the chat is open or closed.
    const os = document.getElementById("os");
    const floating = os && !os.classList.contains("dock-bottom") && !window.matchMedia?.("(max-width: 640px)").matches;
    try { enforceMaySheet(); } catch {}
    const sw = document.getElementById("stagewrap");
    if (sw && floating) {
      for (const [k, v] of [["flex", "1 1 auto"], ["width", "auto"], ["max-width", "none"], ["margin-right", "0"], ["padding-right", "0"]]) sw.style.setProperty(k, v, "important");
    }
    if (!floating && may && !may.hidden && getComputedStyle(may).display !== "none" && !window.matchMedia?.("(max-width: 640px)").matches) {
      const m = may.getBoundingClientRect();
      const s = stage.getBoundingClientRect();
      const overlapsV = m.bottom > s.top && m.top < s.bottom;
      if (m.width > 0 && overlapsV && m.left < s.right && m.left > s.left) inset = Math.ceil(s.right - m.left) + 12;
    }
    stage.style.setProperty("--may-inset", inset + "px");
  };
  const fitAppCol = () => {
    try { fitStageInset(); } catch {}
    const col = document.querySelector("#stage.home .app-col");
    if (!col || !col.isConnected) return;
    if (window.matchMedia?.("(max-width: 640px)").matches) { col.style.removeProperty("--app-rows"); return; }
    const first = col.firstElementChild;
    if (!first) return;
    const vh = window.visualViewport?.height || window.innerHeight || document.documentElement.clientHeight;
    const stageEl = col.closest("#stage");
    const sb = stageEl ? stageEl.getBoundingClientRect().bottom : vh;
    const bottom = Math.min(vh, sb > 0 ? sb : vh);
    const top = col.getBoundingClientRect().top;
    const reserve = Math.max(28, Math.round(vh * 0.05)); // reasonable bottom margin
    const itemH = first.getBoundingClientRect().height || 30;
    const gap = parseFloat(getComputedStyle(col).rowGap) || 0;
    const rows = Math.max(2, Math.floor((bottom - top - reserve + gap) / (itemH + gap)));
    col.style.setProperty("--app-rows", String(rows));
  };
  let fitRaf = 0;
  const scheduleFit = () => { cancelAnimationFrame(fitRaf); fitRaf = requestAnimationFrame(fitAppCol); };
  if (!globalThis.__paiAppColFit) {
    globalThis.__paiAppColFit = true;
    window.addEventListener("resize", () => globalThis.__paiAppColFitFn?.());
    window.visualViewport?.addEventListener("resize", () => globalThis.__paiAppColFitFn?.());
  }
  globalThis.__paiAppColFitFn = scheduleFit; // latest skin instance wins; no duplicate listeners
  let renderSeq = 0;
  const renderStage = async () => {
    const myseq = ++renderSeq; // newer render supersedes any in-flight one
    clearWidgetApps(); // tear down mounted widget apps before rebuilding the stage
    const shell = getShell();
    const stage = $("#stage");
    const ws = activeWs();
    $("#ws-name").textContent = ws?.name || "";
    // App windows float above in #windows, independent of the workspace content.
    const frag = document.createDocumentFragment();
    let klass = "stage work";
    if (!ws) {
      // nothing
    } else if (ws.kind === "home") {
      klass = "stage home";
      // No greeting bar on home (the current look has none): the widget row sits right
      // under the top bar, and nothing runs under the floating chat panel.
      // Desktop layout: a pane listing the apps by name on the left, widgets on the right.
      const desk = el("div", "home-desk");
      const appPane = el("section", "app-pane");
      const appCol = el("div", "app-col");
      let apps = [];
      if (typeof listApps === "function") {
        try { apps = (await listApps()) || []; } catch { apps = []; }
      }
      if (!Array.isArray(apps)) apps = apps && typeof apps === "object" ? Object.values(apps) : [];
      // The app objects' exact shape is unknown, so pull the first usable *string* field for
      // each role and NEVER stringify the object itself (that is what produced "[object Object]").
      const pickStr = (a, keys) => {
        if (typeof a === "string") return a;
        if (a && typeof a === "object") for (const k of keys) if (typeof a[k] === "string" && a[k].trim()) return a[k];
        return "";
      };
      try { watchAppIcons(apps); } catch {}
      for (const [i, a] of apps.entries()) {
        const appId = pickStr(a, ["id", "appId", "app", "key", "slug", "name"]);
        const name = pickStr(a, ["name", "title", "label", "displayName"]) || appId || "App";
        const b = el("button", "app-ico");
        b.title = name;
        b.append(el("span", "app-ico-idx", String(i)), el("span", "app-ico-name", name)); // text only, no icon
        b.onclick = () => { try { openApp?.(appId || a); } catch {} };
        appCol.append(b);
      }
      appPane.append(el("div", "sk-ptitle on", isEN() ? '0 "apps"' : '0 "ứng dụng"'), appCol);
      desk.append(appPane);
      const widgetCol = el("div", "widget-col");
      const row = el("div", "soft-row");
      for (const p of ws.panels || []) row.append(await softWidget(p)); // awaited into the fragment
      widgetCol.append(el("div", "sk-ptitle", isEN() ? '1 "widgets"' : '1 "tiện ích"'), row);
      desk.append(widgetCol);
      frag.append(desk);
      if (shell.homeHint !== false) frag.append(el("div", "home-hint", isEN() ? "Tell the assistant to change the wallpaper, theme, add a widget, or make a new space." : "Nói với máy để đổi nền, theme, thêm widget, hay tạo không gian mới."));
    } else {
      if (!(ws.panels || []).length) frag.append(sysCard(isEN() ? "Empty space" : "Không gian trống", isEN() ? "Open an app or ask the assistant to add a widget/lens." : "Mở một app hoặc bảo máy thêm widget/lăng kính."));
      for (const p of ws.panels || []) {
        const pane = el("section", "pane" + (p.span === 2 ? " wide" : ""));
        const head = el("div", "pane-head");
        head.append(el("span", "grip", "⠿"), el("span", "ttl", p.title || "Panel"));
        if (p.source?.type) head.append(el("span", "tag", "lens · " + p.source.type));
        const body = el("div", "pane-body");
        pane.append(head, body);
        frag.append(pane);
        renderWidget(p, body); // fills its own body; harmless if superseded
      }
    }
    if (myseq !== renderSeq) return; // a newer render started — drop this one
    stage.className = klass;
    $("#os")?.classList.toggle("skin-home", klass === "stage home"); // home-stage layout hook
    stage.replaceChildren(frag);
    scheduleFit(); // also reserves room for the docked Assistant panel on every stage
  };
  // Small drag-handle so a widget can be grabbed to reorder even when it is an app iframe
  // (the handle sits above the iframe; the card is the HTML5 drag source).
  const widgetGrip = () => el("div", "wgrip", "⠿");
  const softWidget = async (p) => {
    let card;
    if (p.source?.app) { // mini-app widget on home
      card = el("div", "soft soft-app");
      card.dataset.pid = p.id || ""; // before mounting: the tile's size is looked up by panel
      card.append(widgetGrip());
      mountWidgetApp(card, p.source.app);
    } else {
      card = el("div", "soft");
      card.append(widgetGrip(), el("span", "s-label", p.title || ""));
      const val = el("span", "s-val");
      card.append(val);
      if (p.source?.widget === "clock") {
        val.textContent = new Date().toLocaleTimeString(locale(), { hour: "2-digit", minute: "2-digit" });
      } else {
        try {
          const r = await shellQuery({ type: p.source?.type, limit: 50 });
          const items = r.ok ? r.items : [];
          val.textContent = p.source?.widget === "list" ? (items[0] ? firstField(items[0], p.source.field) : (isEN() ? "empty" : "trống")) : `${items.length} ${isEN() ? "items" : "mục"}`;
        } catch {
          val.textContent = "—";
        }
      }
    }
    card.dataset.pid = p.id || "";
    return card;
  };

  return { applyChrome, renderRail, renderStage };
};

globalThis.__PAI_SKIN = initSkin;
