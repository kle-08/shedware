// THE SKIN (S5 Phase 3) — the regenerable *look* of the shell: chrome application
// (theme/wallpaper/dock), the rail, and the stage (home hero + widget layout + lens
// rendering). This is the only part the master may rewrite (tiers 0-2: style + home +
// navigation chrome). It renders against a stable `core` — the presentation-CORE in app.js
// that owns the window-manager/tiling, app mounting, chat, SSE, boot and data. The skin
// never touches those; a regenerated skin can change how the OS looks, not how it works.
// See docs/design/shell-self-update.md.
//
// `initSkin(core)` returns { applyChrome, renderRail, renderStage }. core provides:
//   getShell() getWorkspaces() activeWs() switchWs(name) doPurge()
//   clearWidgetApps() mountWidgetApp(el, appId) shellQuery(filter) shellCommit(ops)
//   sysCard(title, body, kind)   t(key, vars) — CORE's string table, so the skin's words follow the OS language
export const initSkin = (core) => {
  const { getShell, getWorkspaces, activeWs, switchWs, doPurge, clearWidgetApps, mountWidgetApp, shellQuery, shellCommit, sysCard, listApps, openApp, t } = core;
  const $ = (s) => document.querySelector(s);
  const el = (tag, cls, text) => {
    const n = document.createElement(tag);
    if (cls) n.className = cls;
    if (text != null) n.textContent = text;
    return n;
  };

  // A workspace's picture in the rail: a line drawing in the colour of its text (a skin has no imports, so it
  // carries its own two drawings rather than CORE's icon set).
  const WS_ICON = { home: "M4 11l8-7 8 7M6 10v10h12V10", work: "M4 5h16v14H4zM4 10h16M10 10v9" };
  const wsIcon = (kind) => {
    const NS = "http://www.w3.org/2000/svg";
    const svg = document.createElementNS(NS, "svg");
    for (const [k, v] of Object.entries({ viewBox: "0 0 24 24", fill: "none", stroke: "currentColor", "stroke-width": "2", "stroke-linecap": "round", "stroke-linejoin": "round", "aria-hidden": "true" })) svg.setAttribute(k, v);
    const path = document.createElementNS(NS, "path");
    path.setAttribute("d", WS_ICON[kind === "home" ? "home" : "work"]);
    svg.append(path);
    return svg;
  };

  // ---------- chrome (theme / background / dock) ----------
  const BG = {
    aurora: "radial-gradient(900px 500px at 22% 12%, rgba(76,154,255,0.18), transparent 60%), radial-gradient(760px 560px at 88% 92%, rgba(132,104,255,0.16), transparent 55%), linear-gradient(162deg,#0c1322,#080b12 70%)",
    calm: "radial-gradient(900px 600px at 50% 0%, rgba(63,185,80,0.12), transparent 60%), linear-gradient(180deg,#0b140f,#080b0a)",
    none: "",
  };
  // The same presets for the light mode (a preset is a mood, not a fixed dark picture).
  const BG_LIGHT = {
    aurora: "radial-gradient(900px 500px at 22% 12%, rgba(76,154,255,0.22), transparent 60%), radial-gradient(760px 560px at 88% 92%, rgba(132,104,255,0.18), transparent 55%), linear-gradient(162deg,#eef3fb,#e4eaf3 70%)",
    calm: "radial-gradient(900px 600px at 50% 0%, rgba(63,185,80,0.16), transparent 60%), linear-gradient(180deg,#eef5ef,#e6ede8)",
    none: "",
  };
  // The picture that comes with the code: what a new install shows (`background: "shedware"`). It is a dark
  // picture in both modes. Another skin has no entry for this name and paints its own ground. The address is
  // made whole here: a relative one inside a custom property is read against the style sheet that uses the
  // property (css/), where there is no such file.
  const WALLPAPER = `#07080b url("${new URL("icons/wallpaper.jpg", document.baseURI).href}") center / cover no-repeat`;
  const PALETTE_ROLES = { bg: ["--bg", "--ground"], surface: ["--surface", "--surface-2"], fg: ["--fg"], accent: ["--accent"], line: ["--line", "--line-2"], muted: ["--muted"] };
  const applyChrome = () => {
    const shell = getShell();
    const os = $("#os");
    os.classList.toggle("light", shell.theme === "light");
    os.classList.remove("dock-right", "dock-left", "dock-bottom", "dock-float", "dock-hidden");
    os.classList.add("dock-" + (["left", "bottom", "float", "hidden"].includes(shell.dock) ? shell.dock : "right"));
    $("#may-show").hidden = false; // always on screen: it opens and closes the chat (js/chat.js syncChatButton)
    const clk = $("#clock"); // top-bar clock — hideable (redundant once a clock widget exists)
    if (clk) clk.style.display = shell.topClock === false ? "none" : "";
    const root = document.documentElement.style;
    // Custom palette overrides the mode defaults (inline wins over :root; clearing restores).
    for (const vars of Object.values(PALETTE_ROLES)) for (const v of vars) root.removeProperty(v);
    const pal = shell.palette && typeof shell.palette === "object" ? shell.palette : null;
    const hex = (h) => (/^#?[0-9a-f]{3,8}$/i.test(String(h)) ? (String(h).startsWith("#") ? h : "#" + h) : null);
    if (pal) {
      for (const [role, h] of Object.entries(pal)) {
        const v = hex(h);
        if (v && PALETTE_ROLES[role]) for (const cssVar of PALETTE_ROLES[role]) root.setProperty(cssVar, v);
      }
    }
    // Wallpaper precedence: an explicit colour the user picked > a named preset the user
    // picked (aurora/calm/none) > "theme" (derive a gradient from the palette) > default.
    const bgColor = hex(shell.background);
    const presets = shell.theme === "light" ? BG_LIGHT : BG;
    let wp;
    if (bgColor) wp = bgColor;
    else if (typeof shell.background === "string" && /-gradient\(/.test(shell.background)) wp = shell.background; // free CSS gradient
    else if (shell.background === "shedware") wp = WALLPAPER; // the picture a new install starts with
    else if (shell.background && shell.background !== "theme" && shell.background in presets) wp = presets[shell.background];
    else if (shell.background === "theme" && pal && hex(pal.bg)) wp = `linear-gradient(162deg, ${hex(pal.surface) || hex(pal.bg)}, ${hex(pal.bg)})`;
    else wp = pal && hex(pal.bg) ? `linear-gradient(162deg, ${hex(pal.surface) || hex(pal.bg)}, ${hex(pal.bg)})` : presets.aurora;
    root.setProperty("--wallpaper", wp);
    // The picture is dark in the light mode too: what is written straight on it (the greeting, the hint) turns light.
    os.classList.toggle("wp-dark", wp === WALLPAPER);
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
      body.append(el("div", "w-clock", now.toLocaleTimeString(t("locale"), { hour: "2-digit", minute: "2-digit" })));
      body.append(el("div", "w-sub", now.toLocaleDateString(t("locale"), { weekday: "long", day: "numeric", month: "numeric" })));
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
      c.append(el("span", null, String(items.length)), el("small", null, t("lens.unit", { n: items.length })));
      body.append(c);
      const ul = el("ul", "w-mini");
      for (const e of items.slice(0, 3)) ul.append(el("li", null, firstField(e)));
      body.append(ul);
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

  // ---------- stage / rail ----------
  const renderRail = () => {
    const shell = getShell();
    const rail = $("#rail");
    rail.replaceChildren();
    rail.append(el("div", "eyebrow", t("rail.aria")));
    for (const w of getWorkspaces()) {
      const it = el("div", "wsitem" + (w.name === shell.active ? " active" : ""));
      const ic = el("span", "ic");
      ic.append(wsIcon(w.kind));
      it.append(ic, el("span", "wname", w.name));
      it.onclick = () => switchWs(w.name);
      rail.append(it);
    }
    // Dev reset: wipe everything + re-seed a fresh board.
    // (Dev "Purge" button removed — the OS is in daily use now; doPurge stays in core if ever needed.)
  };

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
      const hero = el("div", "hero");
      // The parentheses are load-bearing: the orchestrator's mock skin builder (skin-builder.mjs) patches this
      // file by inserting its marker greeting right after `shell.greeting || `, in front of the "(".
      if (shell.homeGreeting !== false) hero.append(el("div", "greet", shell.greeting || (t("home.greet"))));
      if (shell.homeClock !== false) hero.append(el("div", "htime", new Date().toLocaleString(t("locale"), { hour: "2-digit", minute: "2-digit", weekday: "long", day: "numeric", month: "numeric" })));
      // homeGreeting:false hides the WHOLE greeting bar (greeting + clock + card), not just the text.
      if (shell.homeGreeting !== false && hero.children.length) frag.append(hero);
      const row = el("div", "soft-row");
      // One row element with class "soft-row", one tile per panel carrying data-pid: CORE turns it into the
      // widget board (fixed-size tiles on a grid, drag-to-reorder, reflow on a narrow screen). The skin only
      // decides how a tile LOOKS — never its size or position.
      for (const p of ws.panels || []) row.append(await softWidget(p)); // awaited into the fragment
      frag.append(row);
      if (shell.homeHint !== false) frag.append(el("div", "home-hint", t("home.hint")));
    } else {
      if (!(ws.panels || []).length) frag.append(sysCard(t("ws.empty.title"), t("ws.empty.body")));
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
    stage.replaceChildren(frag);
  };
  // Small drag-handle so a widget can be grabbed to reorder even when it is an app iframe
  // (the handle sits above the iframe; CORE's board listens for the drag).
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
      card.append(widgetGrip(), el("span", "s-label", (p.title || "").toUpperCase()));
      const val = el("span", "s-val");
      card.append(val);
      if (p.source?.widget === "clock") {
        val.textContent = new Date().toLocaleTimeString(t("locale"), { hour: "2-digit", minute: "2-digit" });
      } else {
        try {
          const r = await shellQuery({ type: p.source?.type, limit: 50 });
          const items = r.ok ? r.items : [];
          val.textContent = p.source?.widget === "list" ? (items[0] ? firstField(items[0], p.source.field) : t("lens.empty")) : t("lens.count", { n: items.length });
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
