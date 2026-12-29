// SKIN — the Shedware default, in the manner of Windows 11: frosted glass (Mica / Acrylic) over a
// soft blue wallpaper, rounded corners, one blue accent, and a taskbar with centred app icons along
// the bottom of the screen. Sidebar-left layout. All colours live in the two palettes (dark and
// light) at the top of SKIN_CSS.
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
  // Default = the skin's own blue flower (CSS, per mode). Anything the owner picked in the shell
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

  // ---------- drawings (inline SVG, coloured per mode) ----------
  const svgUrl = (markup) => `url("data:image/svg+xml,${markup.replace(/</g, "%3C").replace(/>/g, "%3E").replace(/#/g, "%23")}")`;
  // Default wallpaper: one large flower of softly folded ribbons, over wide pale bands. Each petal
  // is a lit outer face plus a deeper fold curling back along its edge; all of them lean the same
  // way, so the flower seems to turn. Drawn here from scratch, no picture is loaded.
  const bloom = (c) => {
    const grad = (id, dir, stops) => `<linearGradient id='${id}' ${dir}>` +
      stops.map(([at, colour, alpha = 1]) => `<stop offset='${at}' stop-color='${colour}' stop-opacity='${alpha}'/>`).join("") + `</linearGradient>`;
    const petal = "<path d='M0 0C-150-40-300-190-262-352C-236-462-96-500 14-436C-70-300-60-130 0 0Z' fill='url(#a)'/>" +
      "<path d='M0 0C-60-130-70-300 14-436C116-376 128-170 0 0Z' fill='url(#b)'/>" +
      `<path d='M0 0C-60-130-70-300 14-436' fill='none' stroke='${c.rim}' stroke-opacity='.45' stroke-width='2'/>`;
    let flower = "";
    // [angle, size]: the long petals open sideways and up, the short ones close the heart.
    for (const [a, k] of [[180, 0.8], [222, 0.95], [138, 0.95], [262, 1.12], [98, 1.12], [302, 1.1], [60, 1.1], [338, 1.04], [22, 1.04], [200, 0.5], [128, 0.54], [272, 0.58], [58, 0.58], [344, 0.6]]) {
      flower += `<g transform='rotate(${a}) scale(${k})'>${petal}</g>`;
    }
    return svgUrl(`<svg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 1600 900' preserveAspectRatio='xMidYMid slice'><defs>` +
      grad("s", "x1='0' y1='0' x2='.6' y2='1'", [[0, c.sky], [1, c.ground]]) +
      grad("w", "x1='0' y1='0' x2='1' y2='.4'", [[0, c.rim, 0], [0.5, c.rim, c.band], [1, c.rim, 0]]) +
      grad("a", "x1='.1' y1='0' x2='.8' y2='1'", [[0, c.tip], [0.55, c.mid], [1, c.root]]) +
      grad("b", "x1='.2' y1='0' x2='.5' y2='1'", [[0, c.mid], [0.5, c.fold], [1, c.root]]) +
      `<radialGradient id='g'><stop offset='0' stop-color='${c.glow}' stop-opacity='.75'/><stop offset='1' stop-color='${c.glow}' stop-opacity='0'/></radialGradient></defs>` +
      `<rect width='1600' height='900' fill='url(#s)'/>` +
      `<path d='M-40 640C300 420 520 780 900 560S1420 240 1660 330V560C1400 470 1220 700 920 800S300 700-40 900Z' fill='url(#w)'/>` +
      `<path d='M-40 210C260 60 560 330 860 190S1380-40 1660 60V210C1400 130 1180 300 880 370S260 280-40 400Z' fill='url(#w)'/>` +
      `<ellipse cx='800' cy='500' rx='760' ry='520' fill='url(#g)'/>` +
      `<g transform='translate(800 520)'>${flower}</g></svg>`);
  };
  // Brand mark: a white S on a rounded blue tile, like any app icon.
  const mark = (from, to) => svgUrl(
    `<svg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 28 28' fill='none'>` +
    `<defs><linearGradient id='m' x1='0' y1='0' x2='1' y2='1'><stop offset='0' stop-color='${from}'/><stop offset='1' stop-color='${to}'/></linearGradient></defs>` +
    `<rect x='1' y='1' width='26' height='26' rx='7' fill='url(#m)'/>` +
    `<path d='M18.3 9.6C17.5 8.2 15.9 7.6 14.1 7.6c-2.5 0-4.3 1.2-4.3 3.1 0 4.3 8.9 2.2 8.9 6.5 0 2-1.9 3.3-4.6 3.3-2.1 0-3.9-.8-4.7-2.4' stroke='#ffffff' stroke-width='2.8' stroke-linecap='round'/></svg>`);
  // Start button: four panes sharing one gradient.
  const panes = (from, to) => svgUrl(
    `<svg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 24 24'>` +
    `<defs><linearGradient id='t' gradientUnits='userSpaceOnUse' x1='2' y1='2' x2='22' y2='22'><stop offset='0' stop-color='${from}'/><stop offset='1' stop-color='${to}'/></linearGradient></defs>` +
    `<g fill='url(#t)'><rect x='2' y='2' width='9.4' height='9.4' rx='1.4'/><rect x='12.6' y='2' width='9.4' height='9.4' rx='1.4'/><rect x='2' y='12.6' width='9.4' height='9.4' rx='1.4'/><rect x='12.6' y='12.6' width='9.4' height='9.4' rx='1.4'/></g></svg>`);

  // ---------- one-time styling (tier-2 restyle, DOM structure untouched) ----------
  const SKIN_CSS = `
    /* The palette, declared once per mode. Every chrome colour below comes from these. */
    #os:not(.light) {
      --sk-bg: #202022;
      --sk-surface: #2b2b2e;     /* inputs, tiles */
      --sk-raised: #3a3a3e;      /* selected */
      --sk-fg: #ffffff;
      --sk-muted: #c8c8cd;
      --sk-line: #424247;
      --sk-accent: #60cdff;      /* small marks, focus rings */
      --sk-accent-fill: #0067c0; /* solid accent, white text on it */
      --sk-on-accent: #ffffff;
      --sk-danger: #c42b1c;      /* white text on it */
      --sk-hover: rgba(255,255,255,0.12);
      --sk-press: rgba(255,255,255,0.07);
      --sk-edge: rgba(255,255,255,0.14); /* thin rim of a glass sheet */
      --sk-scrim: rgba(0,0,0,0.4);
      --sk-shadow: 0 10px 32px rgba(0,0,0,0.42);
      --sk-lift: 0 2px 6px rgba(0,0,0,0.22); /* resting shadow of a card */
      --sk-wall: ${bloom({ sky: "#0a1424", ground: "#0d2547", glow: "#1b55a8", band: 0.1, tip: "#2f78d2", mid: "#1a55ae", fold: "#113b88", root: "#0a2560", rim: "#8cc4ff" })};
      --sk-mark: ${mark("#3aa0f5", "#0a5cc0")};
      --sk-start: ${panes("#7fd4ff", "#2a8ff0")};
    }
    #os.light {
      --sk-bg: #f3f3f5;
      --sk-surface: #ffffff;
      --sk-raised: #e4e4e8;
      --sk-fg: #1b1b1d;
      --sk-muted: #505056;
      --sk-line: #d3d3d9;
      --sk-accent: #005fb8;
      --sk-accent-fill: #005fb8;
      --sk-on-accent: #ffffff;
      --sk-danger: #c42b1c;
      --sk-hover: rgba(255,255,255,0.85);
      --sk-press: rgba(255,255,255,0.5);
      --sk-edge: rgba(20,40,70,0.14);
      --sk-scrim: rgba(30,40,60,0.22);
      --sk-shadow: 0 10px 32px rgba(20,40,70,0.2);
      --sk-lift: 0 2px 6px rgba(20,60,120,0.1);
      --sk-wall: ${bloom({ sky: "#eaf4fd", ground: "#c3ddf6", glow: "#ffffff", band: 0.6, tip: "#dceeff", mid: "#a3d0fc", fold: "#70b3f6", root: "#4c96ec", rim: "#ffffff" })};
      --sk-mark: ${mark("#2f93ea", "#0a55b0")};
      --sk-start: ${panes("#2ea3f2", "#0062bd")};
    }
    /* The OS variables follow the skin, so app windows and settings share the same neutrals.
       When the owner set a custom palette it is the other way round: the skin follows it. */
    #os:not(.skin-pal) {
      --bg: var(--sk-bg); --ground: var(--sk-bg);
      --surface: var(--sk-surface); --surface-2: var(--sk-raised);
      --fg: var(--sk-fg); --muted: var(--sk-muted);
      --line: var(--sk-line); --line-2: var(--sk-line);
    }
    #os.skin-pal {
      --sk-bg: var(--bg); --sk-surface: var(--surface); --sk-raised: var(--surface-2);
      --sk-fg: var(--fg); --sk-muted: var(--muted); --sk-line: var(--line);
    }
    #os {
      --sk-font: "Segoe UI Variable Text", "Segoe UI", system-ui, -apple-system, Roboto, "Helvetica Neue", "Noto Sans", Arial, sans-serif;
      --sk-r: 8px;
      --sk-bar-h: 52px;          /* taskbar */
      /* Glass = the mode's own background, thinned; solid where the browser can't mix colours. */
      --sk-glass: var(--sk-bg);
      --sk-card: var(--sk-surface);
      --sk-blur: blur(28px) saturate(1.6);
      font-family: var(--sk-font);
      background: var(--sk-bg) var(--sk-wall) center bottom / cover no-repeat;
      display: flex;
      flex-direction: column;
      height: 100%;
      min-height: 100vh;
      min-height: 100dvh; /* phones: the taskbar stays above the browser's own bar */
    }
    @supports (color: color-mix(in srgb, red 50%, blue)) {
      #os {
        --sk-glass: color-mix(in srgb, var(--sk-bg) 76%, transparent);
        --sk-card: color-mix(in srgb, var(--sk-surface) 74%, transparent);
      }
    }
    @media (prefers-reduced-transparency: reduce) {
      #os { --sk-glass: var(--sk-bg); --sk-card: var(--sk-surface); }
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
      background: var(--sk-glass);
      -webkit-backdrop-filter: none;
      backdrop-filter: none;
      border: 1px solid var(--sk-edge);
      border-radius: var(--sk-r);
      box-shadow: none;
    }
    #rail, #stage .pane, #stage .hero, #stage .home-hint {
      -webkit-backdrop-filter: var(--sk-blur);
      backdrop-filter: var(--sk-blur);
    }
    #rail {
      flex: 0 0 196px;
      order: -1;
      margin: 10px;
      padding: 14px 10px;
      display: flex;
      flex-direction: column;
      gap: 6px;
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
      border-radius: 8px;
      cursor: pointer;
      color: var(--sk-muted);
      background: transparent;
      border: 1px solid transparent;
      transition: background 0.15s ease, color 0.15s ease;
    }
    #rail .rail-toggle:hover { background: var(--sk-hover); color: var(--sk-fg); }
    #rail .rail-toggle svg { width: 18px; height: 18px; display: block; }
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
      background: var(--sk-glass);
      border: 1px solid var(--sk-edge);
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
    #ws .rail-reveal svg { width: 14px; height: 14px; display: block; flex: 0 0 auto; }
    #rail .eyebrow {
      font-size: 12px;
      font-weight: 600;
      letter-spacing: 0;
      text-transform: none;
      color: var(--sk-muted);
      opacity: 1;
      padding: 0 4px;
    }
    /* Workspace rows: quiet by default, a light fill on hover, and the selected one adds
       a short accent bar on its left edge. */
    #rail .wsitem {
      position: relative;
      display: flex;
      align-items: center;
      gap: 10px;
      padding: 9px 10px;
      border-radius: 8px;
      cursor: pointer;
      color: var(--sk-muted);
      background: transparent;
      border: 1px solid transparent;
      box-shadow: none;
      opacity: 1;
      transition: background 0.15s ease, color 0.15s ease;
    }
    #rail .wsitem:hover { color: var(--sk-fg); background: var(--sk-press); }
    #rail .wsitem.active,
    #rail .wsitem.active:hover { color: var(--sk-fg); background: var(--sk-hover); border-color: transparent; box-shadow: none; }
    #rail .wsitem.active::after {
      content: "";
      position: absolute;
      left: 0;
      top: 50%;
      width: 3px;
      height: 16px;
      margin-top: -8px;
      border-radius: 2px;
      background: var(--sk-accent);
    }
    #rail .wsitem .ic, #rail .wsitem .wname { color: inherit; opacity: 1; }
    #rail .wsitem .wname { min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
    #rail .wsitem .ic { flex: 0 0 auto; display: flex; width: 18px; height: 18px; }
    #rail .wsitem .ic svg { display: block; width: 100%; height: 100%; }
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
      border-radius: 8px;
      font-size: 12px;
      opacity: 1;
    }
    #rail .rail-purge .ic { opacity: 1; width: 18px; text-align: center; color: inherit; }
    #rail .rail-purge:hover { color: #ffffff; background: var(--sk-danger); }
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
    #os #stage.work { padding-right: calc(10px + var(--may-inset, 0px)); }
    #stage.home .hero {
      box-sizing: border-box;
      max-width: calc(100% - 20px);
    }
    #stage.home .home-desk {
      display: flex;
      align-items: stretch;
      gap: 10px;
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
      --app-cell: 88px;
      grid-auto-columns: var(--app-cell);
      justify-items: stretch;
      justify-content: start;
      align-content: start;
      gap: 6px;
      margin: 10px 0 10px 10px;
      /* Don't let the icon block eat the whole row — leave room for the widgets. */
      max-width: 60%;
      overflow-x: auto;   /* extra columns on very short screens scroll, never get cut */
      overflow-y: hidden;
    }
    /* App = icon over its name, no frame until you point at it. */
    #stage.home .app-ico {
      position: relative;
      display: flex;
      flex-direction: column;
      align-items: center;
      justify-content: flex-start;
      gap: 7px;
      padding: 10px 6px 6px;
      min-height: 88px;
      margin: 0;
      border-radius: var(--sk-r);
      cursor: pointer;
      color: var(--sk-fg);
      background: transparent;
      border-color: transparent;
      text-align: center;
      transition: background 0.12s ease, border-color 0.12s ease;
      /* Fixed, identical cell: fill the fixed-width grid column exactly. */
      box-sizing: border-box;
      width: 100%;
      min-width: 0;
    }
    /* Over the owner's own wallpaper the names need a backing to stay readable. */
    #os.skin-bg-own #stage.home .app-ico { background: var(--sk-glass); }
    #os:not(.skin-bg-own) #stage.home .app-ico-name { text-shadow: 0 0 4px var(--sk-bg), 0 0 8px var(--sk-bg); }
    #os #stage.home .app-ico:hover { background: var(--sk-card); border-color: var(--sk-edge); }
    #os #stage.home .app-ico:active { background: var(--sk-glass); }
    #stage.home .app-ico:focus-visible { outline: 2px solid var(--sk-accent); outline-offset: -2px; }
    #stage.home .app-ico-glyph {
      font-size: 26px;
      line-height: 1;
      width: 36px;
      height: 36px;
      display: flex;
      align-items: center;
      justify-content: center;
      flex: 0 0 auto;   /* icon never squeezed */
      overflow: hidden;
    }
    #stage.home .app-ico-glyph > * { max-width: 100%; max-height: 100%; }
    /* Label: up to two lines (wraps instead of being cut off), always reserving
       two lines of height so every cell is the same size. */
    #stage.home .app-ico-name {
      font-family: var(--sk-font);
      font-weight: 500;
      font-size: 12px;
      line-height: 1.2;
      color: inherit;
      opacity: 1;
      width: 100%;
      min-height: 2.4em;
      white-space: normal;
      overflow-wrap: anywhere;
      display: -webkit-box;
      -webkit-box-orient: vertical;
      -webkit-line-clamp: 2;
      line-clamp: 2;
      overflow: hidden;
    }
    #stage.home .widget-col { flex: 1 1 auto; min-width: 0; display: block; }
    /* The widget board: ONE .soft-row with real width. CORE lays the tiles out on its
       grid (size, position, reflow, drag, grips) — the skin only styles how a tile looks. */
    #stage.home .widget-col .soft-row {
      width: auto;
      min-width: 0;
      margin: 10px;
    }
    /* Home widget tiles — frosted cards with a thin rim. Forced with !important
       (the mounted mini-app / core may set inline fills, radii or shadows). */
    #stage.home .widget-col .soft,
    #stage.home .widget-col .soft.soft-app {
      background: var(--sk-card) !important;
      -webkit-backdrop-filter: var(--sk-blur) !important;
      backdrop-filter: var(--sk-blur) !important;
      border: 1px solid var(--sk-edge) !important;
      border-radius: 8px !important;
      box-shadow: var(--sk-lift) !important;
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
    #stage.work { display: flex; flex-wrap: wrap; gap: 12px; align-content: flex-start; padding: 10px; }
    #stage .pane {
      padding: 0;
      overflow: hidden;
      flex: 1 1 320px;
    }
    #stage .pane.wide { flex: 1 1 100%; }
    #stage .pane-head {
      display: flex;
      align-items: center;
      gap: 8px;
      padding: 10px 14px;
      border-bottom: 1px solid var(--sk-edge);
      background: transparent;
      border-radius: 0;
      font-family: var(--sk-font);
      font-weight: 600;
      text-transform: none;
      letter-spacing: 0;
    }
    #stage .pane-head .ttl { min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
    #stage .pane-head .tag { color: var(--sk-muted); font: 500 12px/1.4 var(--sk-font); margin-left: auto; }
    #stage .pane-body { padding: 14px; }
    /* Home hint: a small card opening with a speech-bubble icon. */
    #stage .home-hint {
      display: flex;
      align-items: center;
      gap: 9px;
      box-sizing: border-box;
      width: fit-content;
      max-width: calc(100% - 20px);
      margin: 10px;
      padding: 8px 12px;
      color: var(--sk-muted);
      background: var(--sk-glass);
      border: 1px solid var(--sk-edge);
      border-radius: var(--sk-r);
      opacity: 1;
      font-size: 13px;
      line-height: 1.45;
      text-align: left;
    }
    #stage .home-hint::before {
      content: "";
      flex: 0 0 auto;
      width: 18px;
      height: 18px;
      background: var(--sk-accent);
      --ic: ${svgUrl("<svg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 24 24' fill='none' stroke='black' stroke-width='2' stroke-linecap='round' stroke-linejoin='round'><path d='M5 4h14a2 2 0 0 1 2 2v9a2 2 0 0 1-2 2h-7l-5 4v-4H5a2 2 0 0 1-2-2V6a2 2 0 0 1 2-2zM8 9h8M8 12.5h5'/></svg>")};
      -webkit-mask: var(--ic) center / contain no-repeat;
      mask: var(--ic) center / contain no-repeat;
    }
    #stage .w-mini { list-style: none; margin: 0; padding: 0; display: flex; flex-direction: column; gap: 4px; }
    #stage .grip { color: var(--sk-muted); opacity: 1; cursor: grab; }

    /* Top-bar action icons — unified simple line-icon set, tinted to match the
       existing topbar/sidebar text colour via currentColor (no layout/DOM change,
       the original glyph is kept in the DOM but visually collapsed). */
    #tile-btn, #apps-btn, #files-btn, #dock-cycle {
      font-size: 0;
      position: relative;
    }
    #tile-btn > svg, #apps-btn > svg, #files-btn > svg, #dock-cycle > svg { display: none; }
    #tile-btn::before, #apps-btn::before, #files-btn::before, #dock-cycle::before {
      content: "";
      position: absolute;
      top: 50%;
      left: 50%;
      width: 17px;
      height: 17px;
      transform: translate(-50%, -50%);
      background: currentColor;
      -webkit-mask: var(--ic) center / contain no-repeat;
      mask: var(--ic) center / contain no-repeat;
    }
    #tile-btn {
      --ic: url("data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 24 24' fill='none' stroke='black' stroke-width='2' stroke-linecap='round' stroke-linejoin='round'%3E%3Crect x='3' y='3' width='8' height='8' rx='1.5'/%3E%3Crect x='13' y='3' width='8' height='8' rx='1.5'/%3E%3Crect x='3' y='13' width='8' height='8' rx='1.5'/%3E%3Crect x='13' y='13' width='8' height='8' rx='1.5'/%3E%3C/svg%3E");
    }
    #apps-btn {
      --ic: url("data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 24 24' fill='black'%3E%3Ccircle cx='5' cy='5' r='1.8'/%3E%3Ccircle cx='12' cy='5' r='1.8'/%3E%3Ccircle cx='19' cy='5' r='1.8'/%3E%3Ccircle cx='5' cy='12' r='1.8'/%3E%3Ccircle cx='12' cy='12' r='1.8'/%3E%3Ccircle cx='19' cy='12' r='1.8'/%3E%3Ccircle cx='5' cy='19' r='1.8'/%3E%3Ccircle cx='12' cy='19' r='1.8'/%3E%3Ccircle cx='19' cy='19' r='1.8'/%3E%3C/svg%3E");
    }
    #files-btn {
      --ic: url("data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 24 24' fill='none' stroke='black' stroke-width='2' stroke-linecap='round' stroke-linejoin='round'%3E%3Cpath d='M3 7a2 2 0 0 1 2-2h4l2 2h8a2 2 0 0 1 2 2v8a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V7z'/%3E%3C/svg%3E");
    }
    #dock-cycle {
      --ic: url("data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 24 24' fill='none' stroke='black' stroke-width='2' stroke-linecap='round' stroke-linejoin='round'%3E%3Crect x='3' y='4' width='18' height='16' rx='2'/%3E%3Cline x1='15' y1='4' x2='15' y2='20'/%3E%3C/svg%3E");
    }

    /* Hide only the theme/appearance (skin) switcher on the top bar — everything else
       on the top bar and home is left exactly as is. */
    #topbar #skins-btn { display: none; }

    /* Chat compose (#may) attach button: the shell's own plus icon, given an explicit size and
       a full-strength stroke so it is always visible in both modes. */
    #os #may #attach-btn {
      display: inline-flex;
      align-items: center;
      justify-content: center;
      padding: 0;
      color: var(--sk-fg);
      opacity: 1;
    }
    #os #may #attach-btn::before, #os #may #attach-btn::after { content: none; }
    #os #may #attach-btn > svg {
      display: block !important;
      flex: 0 0 auto;
      width: 20px !important;
      height: 20px !important;
      fill: none !important;
      stroke: var(--sk-fg) !important;
      stroke-width: 2;
      opacity: 1 !important;
      visibility: visible !important;
    }

    /* ---------- Phone layout: collapse the 3-column home into ONE vertical column.
       App icons become a wrapping row (four across) on top, widgets go full-width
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
        gap: 4px;
        overflow-x: hidden;
        margin: 10px;
      }
      #stage.home .app-ico { flex: 0 0 auto; width: calc((100% - 12px) / 4); max-width: 96px; min-height: 84px; }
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

    /* ---------- Modal/overlay motion.
       Overlays (launcher / files / skins + any preview/confirm sheets rendered
       inside #os) fade their scrim in softly; the inner sheet rises in with a
       quick, decelerating curve. Nothing structural changes — only the
       first paint after the overlay is un-hidden is animated. ---------- */
    @keyframes skin-overlay-fade {
      from { opacity: 0; }
      to { opacity: 1; }
    }
    @keyframes skin-sheet-pop {
      from { opacity: 0; transform: translateY(14px) scale(0.98); }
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
      animation: skin-sheet-pop 0.24s cubic-bezier(0.1, 0.9, 0.2, 1) both;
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
        height: var(--sk-may-h, min(max(520px, 75vh), calc(100vh - 120px)));
        min-height: 0;
        max-height: var(--sk-may-max, calc(100vh - 120px));
        left: auto;
        z-index: 30;
        margin: 0;
        flex: none;
        width: min(400px, calc(100% - 60px));
        max-width: calc(100% - 60px);
        box-sizing: border-box;
        animation: skin-may-float-in 0.26s cubic-bezier(0.32, 0.72, 0, 1) both;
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
        inset: auto 12px var(--sk-may-b, 64px) auto !important; /* clear of the taskbar */
        top: auto !important;
        right: 12px !important;
        bottom: var(--sk-may-b, 64px) !important;
        left: auto !important;
        height: var(--sk-may-h, min(max(520px, 75vh), calc(100vh - 120px))) !important;
        max-height: var(--sk-may-max, calc(100vh - 120px)) !important;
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
    /* ---------- Chat panel surface: a frosted sheet, solid on phones where it fills the screen.
       !important: the shell's own pane styling (and inline styles it sets) would otherwise
       win. Layout/position is NOT forced here — only the surface. */
    #os #may, #os #ws > #may, #os.dock-right #ws > #may {
      -webkit-backdrop-filter: none !important;
      backdrop-filter: none !important;
      background-image: none !important;
      filter: none !important;
      mix-blend-mode: normal !important;
      background-color: var(--sk-bg) !important;
      border: 1px solid var(--sk-edge) !important;
      border-radius: 0 !important;
      box-shadow: none !important;
    }
    @media (min-width: 641px) {
      #os#os #ws > #may {
        background-color: var(--sk-glass) !important;
        -webkit-backdrop-filter: var(--sk-blur) !important;
        backdrop-filter: var(--sk-blur) !important;
      }
      /* Floating sheet: rounded all round, with a soft shadow to lift it off the home. */
      #os#os:not(.dock-bottom) #ws > #may {
        border-radius: 12px !important;
        box-shadow: var(--sk-shadow) !important;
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
    #os #may > .may-head, #os #may > .may-tabs { border-color: var(--sk-edge) !important; }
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
    /* Chat text in full-strength ink on the glass (no halo / text-shadow). */
    #os #may .may-head, #os #may .may-tabs, #os #may-thread { color: var(--sk-fg); }
    #os #may-thread { text-shadow: none; }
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
    #os.skin-home #ws > #stagewrap { padding-left: 12px; padding-bottom: 16px; box-sizing: border-box; }
    #os.skin-home #ws > #stagewrap > #stage { padding-top: 8px; }

    /* ---------- Small screens: auto-hiding top bar ----------
       Phones (narrow, or short = landscape phone): the bar floats over the content and
       slides up out of view, leaving only a thin edge (+ a small tab with a grab
       handle in the middle) at the top. Tap the edge → it slides back down with all its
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
        background: linear-gradient(var(--sk-muted), var(--sk-muted)) center / 24px 3px no-repeat, var(--sk-bg);
        border: 1px solid var(--sk-edge);
        border-top: 0;
        border-radius: 0 0 8px 8px;
      }
      #os.skin-tb-open #topbar::after { display: none; }
      /* reserve just the thin edge so content starts right under it */
      #os#os #ws { margin-top: 8px; }
    }
    @media (prefers-reduced-motion: reduce) {
      #os #topbar { transition: none; }
    }

    /* ---------- Shared chrome: top bar + Apps/Files sheets + chat ----------
       Sentence-case system type, soft corners, thin rims, the accent kept for small marks
       and the one floating button. Colours come only from --sk-*. */
    #os #topbar .brand, #os #rail, #os #may .may-head .ttl, #os #may .may-tab,
    #os .launcher-head, #os .ap-head, #os .activity-chip, #os #may .may-model {
      font-family: var(--sk-font);
      font-weight: 600;
      text-transform: none;
      letter-spacing: 0;
    }
    #os #rail .wsitem .wname { font-weight: 500; }
    #os #rail .wsitem.active .wname { font-weight: 600; }
    /* Top bar and taskbar: glass bands. The blur sits on a layer behind the content, so the
       panels that open out of them can have a blur of their own. */
    #os #topbar {
      color: var(--sk-fg);
      background: transparent;
      border-width: 0 0 1px;
      border-style: solid;
      border-color: var(--sk-edge);
      border-radius: 0;
      box-shadow: none;
    }
    #os #topbar::before, #os > .skin-taskbar::before {
      content: "";
      position: absolute;
      inset: 0;
      z-index: -1;
      pointer-events: none;
      background: var(--sk-glass);
      -webkit-backdrop-filter: var(--sk-blur);
      backdrop-filter: var(--sk-blur);
    }

    /* ---------- Taskbar ----------
       The last row of the screen's column, so windows, widgets and the chat end above it and
       nothing is hidden behind it. It ranks below #ws: whatever the shell puts full-screen on a
       phone covers it. Apps that don't fit move into the panel behind the ^ button. */
    #os > .skin-taskbar {
      position: relative;
      z-index: 0;
      flex: 0 0 auto;
      box-sizing: content-box;
      height: var(--sk-bar-h);
      padding: 0 max(8px, env(safe-area-inset-right, 0px)) env(safe-area-inset-bottom, 0px) max(8px, env(safe-area-inset-left, 0px));
      border-top: 1px solid var(--sk-edge);
      color: var(--sk-fg);
      font-family: var(--sk-font);
    }
    #os > .skin-taskbar.open { z-index: 35; }
    #os .skin-tb-row {
      display: flex;
      align-items: center;
      justify-content: center;
      gap: 4px;
      height: 100%;
      min-width: 0;
      overflow: hidden;
    }
    #os .skin-tb-app {
      flex: 0 0 44px;
      width: 44px;
      height: 44px;
      box-sizing: border-box;
      display: flex;
      align-items: center;
      justify-content: center;
      margin: 0;
      padding: 0;
      color: var(--sk-fg);
      font: 500 12px/1.2 var(--sk-font);
      background: transparent;
      border: 1px solid transparent;
      border-radius: 6px;
      box-shadow: none;
      cursor: pointer;
      transition: background 0.12s ease, border-color 0.12s ease;
    }
    #os .skin-tb-app[hidden] { display: none; }
    #os .skin-tb-app:hover, #os .skin-tb-more[aria-expanded="true"] { background: var(--sk-hover); border-color: var(--sk-edge); }
    #os .skin-tb-app:active { background: var(--sk-press); }
    #os .skin-tb-app:focus-visible { outline: 2px solid var(--sk-accent); outline-offset: -2px; }
    #os .skin-tb-glyph {
      flex: 0 0 auto;
      display: flex;
      align-items: center;
      justify-content: center;
      width: 28px;
      height: 28px;
      overflow: hidden;
      font-size: 20px;
      line-height: 1;
      transition: transform 0.12s ease;
    }
    #os .skin-tb-glyph > * { max-width: 100%; max-height: 100%; }
    #os .skin-tb-app:active .skin-tb-glyph { transform: scale(0.88); }
    #os .skin-tb-more svg { width: 18px; height: 18px; display: block; }
    /* Start: four blue panes, always the first icon of the centred group. */
    #os .skin-tb-start .skin-tb-glyph { background: var(--sk-start) center / 24px 24px no-repeat; }
    #os .skin-tb-flyout {
      position: absolute;
      left: 50%;
      bottom: calc(100% + 10px);
      transform: translateX(-50%);
      box-sizing: border-box;
      width: min(372px, calc(100vw - 24px));
      max-height: min(420px, calc(100vh - 160px));
      overflow-x: hidden;
      overflow-y: auto;
      display: grid;
      grid-template-columns: repeat(auto-fill, minmax(76px, 1fr));
      gap: 4px;
      padding: 12px;
      background: var(--sk-glass);
      -webkit-backdrop-filter: var(--sk-blur);
      backdrop-filter: var(--sk-blur);
      border: 1px solid var(--sk-edge);
      border-radius: 12px;
      box-shadow: var(--sk-shadow);
    }
    #os .skin-tb-flyout .skin-tb-app { width: 100%; min-width: 0; height: 76px; flex-direction: column; gap: 6px; padding: 8px 4px; }
    #os .skin-tb-flyout .skin-tb-name { width: 100%; text-align: center; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
    /* The chat button rests above the taskbar until the owner drags it somewhere (inline top/bottom). */
    #os #may-show:not([style*="top:"]):not([style*="bottom:"]) { bottom: calc(var(--sk-bar-h) + 14px + env(safe-area-inset-bottom, 0px)); }
    @media (prefers-reduced-motion: reduce) {
      #os .skin-tb-app, #os .skin-tb-glyph { transition: none; }
    }
    /* Brand mark. */
    #os #topbar .orb {
      display: inline-block;
      flex: 0 0 auto;
      width: 26px;
      height: 26px;
      border-radius: 0;
      vertical-align: middle;
      background: var(--sk-mark) center / contain no-repeat;
      box-shadow: none;
      animation: none;
    }
    #os #topbar .orb::before, #os #topbar .orb::after { content: none; }
    #os #topbar .sep { color: var(--sk-muted); }
    #os #topbar #ws-name { color: var(--sk-muted); font-weight: 500; }
    #os #topbar .clock { font-family: var(--sk-font); font-variant-numeric: tabular-nums; font-weight: 500; letter-spacing: 0; color: var(--sk-fg); }
    #os .icon-btn {
      border-radius: 8px;
      box-shadow: none;
      color: var(--sk-fg);
      background: transparent;
      border: 1px solid transparent;
    }
    #os .icon-btn:hover, #os .icon-btn:focus-visible { color: var(--sk-fg); background: var(--sk-hover); border-color: transparent; }
    #os #topbar button:focus-visible, #os #rail button:focus-visible, #os #may button:focus-visible,
    #os .launcher button:focus-visible, #os #ws .rail-reveal:focus-visible, #os #may-show:focus-visible {
      outline: 2px solid var(--sk-accent);
      outline-offset: 1px;
    }
    #os .activity-chip {
      border-radius: 8px;
      box-shadow: none;
      color: var(--sk-fg);
      background: var(--sk-card);
      border: 1px solid var(--sk-edge);
    }
    #os .activity-chip:hover { background: var(--sk-hover); }
    #os .activity-chip .act-dot, #os .notif-unread { border-radius: 50%; background: var(--sk-accent); box-shadow: none; }
    #os .activity-panel {
      color: var(--sk-fg);
      background: var(--sk-glass);
      border: 1px solid var(--sk-edge);
      border-radius: 12px;
      box-shadow: var(--sk-shadow);
      -webkit-backdrop-filter: var(--sk-blur);
      backdrop-filter: var(--sk-blur);
    }
    #os .ap-head { color: var(--sk-fg); border-bottom: 1px solid var(--sk-line); }
    #os .notif-readall { border-radius: 8px; color: var(--sk-fg); background: transparent; border: 1px solid var(--sk-line); }
    #os .notif-readall:hover { background: var(--sk-raised); }
    /* Apps / Files sheets. */
    #os .launcher {
      background: var(--sk-scrim);
      /* The screen behind is frosted here; the sheet itself then only needs to be thin. */
      -webkit-backdrop-filter: blur(24px);
      backdrop-filter: blur(24px);
    }
    #os .launcher-sheet {
      color: var(--sk-fg);
      background: var(--sk-glass);
      border: 1px solid var(--sk-edge);
      border-radius: 12px;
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
    #os #launcher-grid > *:hover, #os #launcher-grid > *:focus-visible { background: var(--sk-hover); border-color: var(--sk-edge); }
    #os #files-grid > * { border-radius: var(--sk-r); box-shadow: none; border: 1px solid var(--sk-line); background: var(--sk-surface); color: var(--sk-fg); }
    #os #files-grid img { border-radius: 6px; }
    /* Chat panel internals. */
    #os #may .may-tab {
      border-radius: 8px;
      box-shadow: none;
      color: var(--sk-muted);
      background: transparent;
      border: 1px solid transparent;
    }
    #os #may .may-tab:hover { color: var(--sk-fg); }
    #os #may .may-tab.active { color: var(--sk-fg); background: var(--sk-raised); }
    #os #may .tab-badge { border-radius: 999px; color: var(--sk-on-accent); background: var(--sk-accent-fill); }
    #os #may .may-status { color: var(--sk-muted); opacity: 1 !important; }
    #os #may .may-model, #os #may .attach-pill, #os #may .may-search-input {
      border-radius: 8px;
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
    #os #may-thread .bubble, #os #may-thread .msg { border-radius: 12px !important; box-shadow: none !important; background-image: none !important; }
    /* While the chat is open its header already has a Hide button, so the floating button (which
       the shell turns into an X over the messages) steps aside; it returns when the chat closes. */
    #os.skin-chat-open #may-show { display: none !important; }
    /* Floating "open chat" button: the one solid accent control. */
    #os #may-show {
      border-radius: 14px;
      box-shadow: var(--sk-shadow);
      color: var(--sk-on-accent);
      background: var(--sk-accent-fill);
      border: 1px solid transparent;
    }
    #os #stage .pane { box-shadow: none; background: var(--sk-glass); }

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
  // "aurora" is the OS default and has no entry here: this skin paints its own flower for it.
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
    const phone = !!window.matchMedia?.("(max-width: 640px)").matches;
    const blur = phone ? "none" : "var(--sk-blur)"; // phones: the chat fills the screen, keep it solid
    imp("background-image", "none");
    // The colour follows the mode via the skin's own variables.
    imp("background-color", phone ? "var(--sk-bg)" : "var(--sk-glass)");
    imp("-webkit-backdrop-filter", blur);
    imp("backdrop-filter", blur);
    imp("border-radius", "0");
    imp("box-shadow", "none");
    imp("border", "1px solid var(--sk-edge)");
    imp("opacity", "1");
    imp("filter", "none");
    const floatProps = ["position", "inset", "top", "right", "bottom", "left", "z-index", "width", "max-width", "height", "min-height", "max-height", "box-sizing", "overflow", "margin", "flex", "align-self", "grid-row", "grid-column"];
    if (!os.classList.contains("dock-bottom") && !phone) {
      // Bottom-right sheet pinned to the VIEWPORT (position: fixed), so neither the shell's
      // column/inset rules on #may nor the size of #ws can stretch it back to full height.
      // It floats with a gap in the space between the top bar and the taskbar: ~75% of that
      // space (min 520px), never taller. Published as CSS vars on #os so the stylesheet agrees.
      const tbEl = document.getElementById("topbar");
      const tbBottom = tbEl ? Math.max(0, Math.round(tbEl.getBoundingClientRect().bottom)) : 0;
      const gap = 12;
      const below = (document.querySelector("#os > .skin-taskbar")?.offsetHeight || 0) + gap;
      const avail = Math.max(0, window.innerHeight - tbBottom - below - gap);
      const h = Math.round(Math.min(avail, Math.max(520, avail * 0.75)));
      os.style.setProperty("--sk-may-h", h + "px");
      os.style.setProperty("--sk-may-max", avail + "px");
      os.style.setProperty("--sk-may-b", below + "px");
      imp("position", "fixed");
      imp("inset", `auto ${gap}px ${below}px auto`);
      imp("top", "auto");
      imp("right", gap + "px");
      imp("bottom", below + "px");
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
      imp("border-radius", "12px");
      imp("box-shadow", "var(--sk-shadow)");
      imp("box-sizing", "border-box");
      imp("overflow", "hidden");
      imp("margin", "0");
    } else {
      for (const k of floatProps) s.removeProperty(k); // other docks / phone: shell layout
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
    if (os && os.classList.contains("skin-chat-open") !== open) os.classList.toggle("skin-chat-open", open);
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
  const applyChrome = () => {
    injectSkinStyle();
    // Live re-skin: drop decoration nodes an earlier version of this skin left in the chrome.
    for (const n of document.querySelectorAll("#os > .skin-snow, #topbar > .skin-garland")) n.remove();
    try { ensureTopbarPeek(); } catch {} // phones: tuck-away top bar, tap the edge to reveal
    const shell = getShell();
    const os = $("#os");
    os.classList.toggle("light", shell.theme === "light");
    os.classList.remove("dock-right", "dock-left", "dock-bottom", "dock-float", "dock-hidden");
    os.classList.add("dock-" + (shell.dock || "right"));
    ensureTaskbar(); // before the chat panel is placed: it stops above the taskbar
    $("#may-show").hidden = false; // the shell's open/close button; CSS hides it while the chat is open
    const clk = $("#clock"); // top-bar clock — hideable (redundant once a clock widget exists)
    if (clk) clk.style.display = shell.topClock === false ? "none" : "";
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
    // Wallpaper precedence: the owner's image > colour > free gradient > named preset > their
    // palette's background > the skin's own flower (wp stays null).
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

  // ---------- taskbar ----------
  // An app object's exact shape is unknown, so pull the first usable *string* field for each role
  // and NEVER stringify the object itself (that is what produced "[object Object]").
  const pickStr = (a, keys) => {
    if (typeof a === "string") return a;
    if (a && typeof a === "object") for (const k of keys) if (typeof a[k] === "string" && a[k].trim()) return a[k];
    return "";
  };
  const appIdOf = (a) => pickStr(a, ["id", "appId", "app", "key", "slug", "name"]);
  const appNameOf = (a) => pickStr(a, ["name", "title", "label", "displayName"]) || appIdOf(a) || "App";
  const loadApps = async () => {
    let apps = [];
    if (typeof listApps === "function") {
      try { apps = (await listApps()) || []; } catch { apps = []; }
    }
    return Array.isArray(apps) ? apps : apps && typeof apps === "object" ? Object.values(apps) : [];
  };
  const TB_STEP = 48, TB_GAP = 4; // one icon with its gap, matching .skin-tb-app / .skin-tb-row
  let taskbarResize = null;
  let closeTaskFlyout = () => {};
  const ensureTaskbar = () => {
    let bar = $("#os > .skin-taskbar");
    if (!bar) {
      bar = el("nav", "skin-taskbar");
      bar.append(el("div", "skin-tb-row"));
      $("#ws").after(bar);
    }
    bar.setAttribute("aria-label", isEN() ? "Taskbar" : "Thanh tác vụ");
    if (!taskbarResize && typeof ResizeObserver !== "undefined") {
      taskbarResize = new ResizeObserver(() => fitTaskbar());
      taskbarResize.observe(bar);
    }
    return bar;
  };
  const taskButton = (a, withName) => {
    const name = appNameOf(a);
    const b = el("button", "skin-tb-app");
    b.type = "button";
    b.title = name;
    b.setAttribute("aria-label", name);
    const glyph = el("span", "skin-tb-glyph");
    try { const ic = appIconEl?.(a); if (ic) glyph.append(ic); } catch {}
    b.append(glyph);
    if (withName) b.append(el("span", "skin-tb-name", name));
    b.onclick = () => { closeTaskFlyout(); try { openApp?.(appIdOf(a) || a); } catch {} };
    return b;
  };
  const openTaskFlyout = (bar, more, rest) => {
    const fly = el("div", "skin-tb-flyout");
    for (const a of rest) fly.append(taskButton(a, true));
    bar.append(fly);
    bar.classList.add("open");
    more.setAttribute("aria-expanded", "true");
    const outside = (e) => { if (!fly.contains(e.target) && !more.contains(e.target)) closeTaskFlyout(); };
    const onKey = (e) => { if (e.key === "Escape") { closeTaskFlyout(); more.focus(); } };
    const onBlur = () => closeTaskFlyout(); // a click inside an app's iframe only shows up as this
    document.addEventListener("pointerdown", outside, true);
    document.addEventListener("keydown", onKey);
    window.addEventListener("blur", onBlur);
    closeTaskFlyout = () => {
      closeTaskFlyout = () => {};
      document.removeEventListener("pointerdown", outside, true);
      document.removeEventListener("keydown", onKey);
      window.removeEventListener("blur", onBlur);
      fly.remove();
      bar.classList.remove("open");
      more.setAttribute("aria-expanded", "false");
    };
  };
  // Show as many icons as the width holds; the rest go behind a ^ button, never past the edge.
  const fitTaskbar = () => {
    const row = $("#os > .skin-taskbar > .skin-tb-row");
    const more = row?.querySelector(".skin-tb-more");
    if (!more) return;
    const icons = [...row.children].filter((n) => n !== more && !n.classList.contains("skin-tb-start"));
    const slots = Math.max(1, Math.floor((row.clientWidth + TB_GAP) / TB_STEP) - 1); // one is Start's
    const shown = icons.length <= slots ? icons.length : slots - 1;
    if (more.dataset.shown !== String(shown)) closeTaskFlyout();
    icons.forEach((n, i) => { n.hidden = i >= shown; });
    more.hidden = shown === icons.length;
    more.dataset.shown = String(shown);
  };
  const renderTaskbar = (apps) => {
    closeTaskFlyout();
    const bar = ensureTaskbar();
    const more = el("button", "skin-tb-app skin-tb-more");
    more.type = "button";
    more.title = isEN() ? "More apps" : "Ứng dụng khác";
    more.setAttribute("aria-label", more.title);
    more.setAttribute("aria-expanded", "false");
    more.innerHTML = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><polyline points="6 15 12 9 18 15"/></svg>';
    more.onclick = () => {
      if (more.getAttribute("aria-expanded") === "true") closeTaskFlyout();
      else openTaskFlyout(bar, more, apps.slice(Number(more.dataset.shown)));
    };
    // Start opens the shell's own Apps sheet, through its top-bar button.
    const start = el("button", "skin-tb-app skin-tb-start");
    start.type = "button";
    start.title = isEN() ? "Start" : "Bắt đầu";
    start.setAttribute("aria-label", start.title);
    start.append(el("span", "skin-tb-glyph"));
    start.onclick = () => { closeTaskFlyout(); $("#apps-btn")?.click(); };
    bar.querySelector(".skin-tb-row").replaceChildren(start, ...apps.map((a) => taskButton(a, false)), more);
    fitTaskbar();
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
      // Chevron pointing right — "bring the rail back in".
      handle.innerHTML = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><polyline points="9 18 15 12 9 6"/></svg>';
      ws.appendChild(handle);
    }
    handle.onclick = () => setRailHidden(false); // rebound each time: the handle outlives a live re-skin
    handle.title = isEN() ? "Show workspaces" : "Hiện không gian";
    handle.setAttribute("aria-label", handle.title);
    handle.classList.toggle("show", railHidden);
  };

  // Workspace pictures: line drawings in the colour of the row's text.
  const WS_ICON = { home: "M4 11l8-7 8 7M6 10v10h12V10", work: "M4 5h16v14H4zM4 10h16M10 10v9" };
  const wsIcon = (kind) => {
    const ic = el("span", "ic");
    ic.innerHTML = `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="${WS_ICON[kind === "home" ? "home" : "work"]}"/></svg>`;
    return ic;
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
    // Chevron points left — "slide the whole rail away off the left edge".
    toggle.innerHTML = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><polyline points="15 18 9 12 15 6"/></svg>';
    toggle.onclick = () => setRailHidden(true);
    head.append(toggle, el("div", "eyebrow", isEN() ? "Workspaces" : "Không gian"));
    rail.append(head);
    for (const w of getWorkspaces()) {
      const it = el("div", "wsitem" + (w.name === shell.active ? " active" : ""));
      it.title = w.name; // name stays reachable as a tooltip
      it.append(wsIcon(w.kind), el("span", "wname", w.name));
      it.onclick = () => switchWs(w.name);
      rail.append(it);
    }
    // Dev reset: wipe everything + re-seed a fresh board.
    const purge = el("button", "rail-purge");
    purge.append(el("span", "ic", "⟲"), el("span", "purge-label", isEN() ? " Purge" : " Purge"));
    purge.title = isEN() ? "Wipe all apps + chat + data and rebuild from scratch (dev)" : "Xoá sạch app + chat + dữ liệu, dựng lại từ đầu (dev)";
    purge.onclick = doPurge;
    rail.append(purge);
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
    const itemH = first.getBoundingClientRect().height || 84;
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
    const apps = await loadApps(); // the taskbar shows them in every workspace; home also has them as icons
    if (!ws) {
      // nothing
    } else if (ws.kind === "home") {
      klass = "stage home";
      // No greeting bar on home (the current look has none): the widget row sits right
      // under the top bar, and nothing runs under the floating chat panel.
      // Desktop layout: app icons in a vertical column on the left, widgets on the right.
      const desk = el("div", "home-desk");
      const appCol = el("div", "app-col");
      for (const a of apps) {
        const appId = appIdOf(a);
        const name = appNameOf(a);
        const b = el("button", "app-ico");
        b.title = name;
        // Real app icon (its SVG icon or a tinted monogram) instead of a letter glyph.
        const glyph = el("span", "app-ico-glyph");
        try { const ic = appIconEl?.(a); if (ic) glyph.append(ic); } catch {}
        b.append(glyph, el("span", "app-ico-name", name));
        b.onclick = () => { try { openApp?.(appId || a); } catch {} };
        appCol.append(b);
      }
      desk.append(appCol);
      const widgetCol = el("div", "widget-col");
      const row = el("div", "soft-row");
      for (const p of ws.panels || []) row.append(await softWidget(p)); // awaited into the fragment
      widgetCol.append(row);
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
    renderTaskbar(apps);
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
