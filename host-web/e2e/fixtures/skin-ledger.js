// SKIN: "Paper ledger". Cream ruled paper, a red margin rule, brown-black ink,
// thin ruled borders and monospaced tabular figures. Self-contained (no imports).
export const initSkin = (core) => {
  const { getShell, getWorkspaces, activeWs, switchWs, clearWidgetApps, mountWidgetApp, shellQuery, sysCard, t } = core;
  const $ = (s) => document.querySelector(s);
  const el = (tag, cls, text) => {
    const n = document.createElement(tag);
    if (cls) n.className = cls;
    if (text != null) n.textContent = text;
    return n;
  };
  const isEN = () => getShell().lang === "en";

  // ---------- figures ----------
  // Every run of digits gets its own monospaced, tabular span.
  const figures = (node, text) => {
    String(text).split(/(\d+(?:[.,:/]\d+)*)/).forEach((part, i) => {
      if (part) node.append(i % 2 ? el("span", "lg-num", part) : document.createTextNode(part));
    });
    return node;
  };
  const isFigure = (s) => /^\s*[-+−]?\s*[$€£¥₫]?\s*\d[\d\s.,:/]*\s*(%|₫|đ|k|tr|VND|USD|\$|€)?\s*$/i.test(String(s));

  // ---------- style ----------
  const SERIF = '"Noto Serif", Cambria, "Palatino Linotype", "Times New Roman", serif';
  const MONO = 'ui-monospace, "SF Mono", "Cascadia Mono", "JetBrains Mono", "DejaVu Sans Mono", Menlo, Consolas, "Courier New", monospace';
  const CSS = `
:root {
  --lg-paper: #f6efdc; --lg-sheet: #fbf7ea; --lg-ink: #2a1e12; --lg-red: #8f2f24; --lg-line: #c4b291;
  --lg-green: #2e5a39; --lg-band: #ede2c4; --lg-rule: rgba(72,103,122,0.20); --lg-margin: rgba(166,56,44,0.62);
  --lg-serif: ${SERIF}; --lg-mono: ${MONO};
}
:root, #os, #os.light {
  --bg: var(--lg-paper); --ground: var(--lg-paper);
  --surface: var(--lg-sheet); --surface-2: var(--lg-band);
  --fg: var(--lg-ink); --muted: #5d4d39;
  --accent: var(--lg-red); --line: var(--lg-line); --line-2: #a8936d;
  color-scheme: light;
}
#os, #os.light { background: var(--wallpaper); color: var(--fg); font-family: var(--lg-serif); font-variant-numeric: tabular-nums; }
#os .lg-num { font-family: var(--lg-mono); font-variant-numeric: tabular-nums; letter-spacing: -0.02em; }
#toasts { font-family: var(--lg-serif); font-variant-numeric: tabular-nums; }

/* top bar: the ledger's running head, closed by a double rule */
#os #topbar { background: var(--surface-2); color: var(--fg); border-bottom: 3px double var(--line-2); box-shadow: none; backdrop-filter: none; }
#os #topbar .brand { font-family: var(--lg-serif); font-weight: 700; letter-spacing: 0.02em; }
#os #topbar .brand .orb { border-radius: 1px; background: var(--lg-red); box-shadow: none; animation: none; transform: rotate(45deg); }
#os #topbar .brand .sep { color: var(--lg-red); }
#os #topbar .ws-name { font-style: italic; font-weight: 400; }
#os #topbar .icon-btn, #os #topbar .activity-chip {
  background: var(--surface); color: var(--fg); border: 1px solid var(--line); border-radius: 2px; box-shadow: none;
}
#os #topbar .icon-btn:hover, #os #topbar .activity-chip:hover { border-color: var(--lg-red); color: var(--lg-red); }
#os #files-btn { filter: sepia(0.8) saturate(0.7); }
#os #clock { font-family: var(--lg-mono); font-variant-numeric: tabular-nums; color: var(--fg); font-weight: 600; text-align: right; border-left: 1px solid var(--lg-margin); padding-left: 10px; }
#os .activity-panel, #os .launcher-sheet {
  background: var(--surface); color: var(--fg); border: 1px solid var(--line-2); border-radius: 2px;
  box-shadow: 0 2px 8px rgba(70,48,20,0.14); backdrop-filter: none;
}
#os .ap-head, #os .launcher-head { border-bottom: 3px double var(--line); font-weight: 700; }
#os .launcher-head .icon-btn, #os .notif-readall { color: var(--fg); border-radius: 2px; }

/* rail: a numbered index */
#os #rail { background: var(--surface-2); border-color: var(--line); box-shadow: none; backdrop-filter: none; }
#os #rail .eyebrow { color: var(--lg-red); font-family: var(--lg-serif); font-weight: 700; letter-spacing: 0.08em; text-transform: uppercase; border-bottom: 3px double var(--line-2); padding-bottom: 6px; }
#os #rail .wsitem { color: var(--fg); background: transparent; border: 0; border-bottom: 1px solid var(--line); border-radius: 0; box-shadow: none; cursor: pointer; }
#os #rail .wsitem:hover { background: var(--surface); }
#os #rail .wsitem.active { background: var(--surface); color: var(--fg); font-weight: 700; box-shadow: inset 3px 0 0 var(--lg-red); }
#os #rail .wsitem .ic { font-family: var(--lg-mono); color: var(--lg-green); background: none; }

/* buttons the OS adds to the rail, and quiet chat text */
#os #rail button { background: var(--surface); color: var(--fg); border: 1px solid var(--line-2); border-radius: 2px; box-shadow: none; }
#os #may .may-status, #os #may #may-thread { color: var(--muted); }

/* the page: ruled lines + red margin, scrolling with the content */
#os #stagewrap { background: var(--wallpaper); }
#os #stage {
  background-color: transparent;
  background-image:
    linear-gradient(90deg, transparent 36px, var(--lg-margin) 36px, var(--lg-margin) 37px, transparent 37px),
    repeating-linear-gradient(180deg, transparent 0, transparent 27px, var(--lg-rule) 27px, var(--lg-rule) 28px);
  background-attachment: local;
  color: var(--fg); padding-left: 54px;
}
#os #stage.home { align-items: stretch; justify-content: flex-start; }
#os #stage .hero { text-align: left; align-self: stretch; background: transparent; border: 0; border-bottom: 3px double var(--line-2); border-radius: 0; box-shadow: none; padding: 4px 0 10px; }
#os #stage .lg-eyebrow { font-size: 12px; font-weight: 700; letter-spacing: 0.14em; text-transform: uppercase; color: var(--lg-red); }
#os #stage .greet { font-family: var(--lg-serif); font-size: clamp(22px, 3.4vw, 34px); font-weight: 700; color: var(--fg); background: none; -webkit-text-fill-color: currentColor; overflow-wrap: anywhere; }
#os #stage .htime { font-family: var(--lg-mono); font-variant-numeric: tabular-nums; font-size: clamp(34px, 6vw, 56px); font-weight: 600; line-height: 1.15; color: var(--fg); opacity: 1; }
#os #stage .hdate { color: var(--muted); font-size: 14px; }
#os #stage .home-hint { color: var(--muted); font-style: italic; text-align: left; opacity: 1; }
#os #stage .soft-row { align-self: stretch; }

/* widget tiles: look only, the core owns size and placement */
#os #stage .soft { background: var(--surface); color: var(--fg); border: 1px solid var(--line); border-top: 3px double var(--lg-green); border-radius: 2px; box-shadow: 0 1px 2px rgba(70,48,20,0.10); backdrop-filter: none; }
#os #stage .soft .s-label { color: var(--muted); font-weight: 700; letter-spacing: 0.08em; }
#os #stage .soft .s-val { color: var(--fg); font-family: var(--lg-serif); overflow-wrap: anywhere; }
#os #stage .soft .s-val.lg-figure { display: block; align-self: stretch; text-align: right; font-family: var(--lg-mono); }
#os #stage .wgrip { color: var(--muted); }

/* work panes */
#os #stage .pane { background: var(--surface); color: var(--fg); border: 1px solid var(--line); border-radius: 2px; box-shadow: 0 1px 2px rgba(70,48,20,0.10); backdrop-filter: none; }
#os #stage .pane-head { background: var(--surface-2); color: var(--fg); border-bottom: 3px double var(--line-2); border-radius: 0; }
#os #stage .pane-head .ttl { font-weight: 700; }
#os #stage .pane-head .tag { background: transparent; color: var(--lg-green); border: 1px solid var(--lg-green); border-radius: 1px; }
#os #stage .w-clock { font-family: var(--lg-mono); font-variant-numeric: tabular-nums; color: var(--fg); text-align: right; }
#os #stage .w-sub { color: var(--muted); }
#os #stage .w-count { color: var(--fg); text-align: right; justify-content: flex-end; border-bottom: 3px double var(--line-2); overflow-wrap: anywhere; }
#os #stage .w-count.lg-text { text-align: left; }
#os #stage .w-count small { color: var(--muted); margin-left: 8px; }
#os #stage .w-mini { list-style: none; margin-left: 0; padding-left: 0; }
#os #stage .w-mini li { display: flex; justify-content: space-between; align-items: baseline; gap: 12px; padding: 4px 0; margin: 0; color: var(--fg); background: none; border: 0; border-bottom: 1px solid var(--line); border-radius: 0; }
#os #stage .lg-label { flex: 1 1 auto; min-width: 0; overflow-wrap: anywhere; }
#os #stage .lg-amt { flex: 0 0 auto; margin-left: auto; text-align: right; font-family: var(--lg-mono); }

/* chat: a facing page. Composer internals stay as the OS laid them out. */
#os #may { background: var(--surface); color: var(--fg); border-color: var(--line-2); border-radius: 2px; box-shadow: 0 1px 3px rgba(70,48,20,0.10); backdrop-filter: none; }
#os #may .may-head { background: var(--surface-2); border-bottom: 3px double var(--line-2); }
#os #may .may-head .ttl { font-family: var(--lg-serif); font-weight: 700; }
#os #may .may-head .icon-btn { color: var(--fg); border-radius: 2px; }
#os #may .may-tabs { border-bottom: 1px solid var(--line); }
#os #may .may-tab { color: var(--muted); border-radius: 0; font-family: var(--lg-serif); }
#os #may .may-tab.active { color: var(--fg); box-shadow: inset 0 -2px 0 var(--lg-red); }
#os #may .tab-badge { font-family: var(--lg-mono); border-radius: 2px; }
#os #may #may-thread { background: repeating-linear-gradient(180deg, transparent 0, transparent 27px, var(--lg-rule) 27px, var(--lg-rule) 28px); background-attachment: local; }
#os #may .may-composer { background: var(--surface-2); border: 1px solid var(--line-2); border-radius: 2px; box-shadow: none; }
#os #may .may-model { color: var(--fg); }
#os #may-show { background: var(--surface); color: var(--lg-red); border: 1px solid var(--line-2); border-radius: 2px; box-shadow: 0 1px 3px rgba(70,48,20,0.18); }

@media (max-width: 640px) {
  #os #stage {
    padding-left: 24px; padding-right: 10px;
    background-image:
      linear-gradient(90deg, transparent 14px, var(--lg-margin) 14px, var(--lg-margin) 15px, transparent 15px),
      repeating-linear-gradient(180deg, transparent 0, transparent 27px, var(--lg-rule) 27px, var(--lg-rule) 28px);
    overflow-x: hidden;
  }
  #os #stage .hero, #os #stage .soft-row, #os #stage .pane { min-width: 0; max-width: 100%; }
  #os #clock { padding-left: 6px; }
  #os #rail .eyebrow { border-bottom: 0; padding-bottom: 0; }
}
`;
  // The stylesheet lives inside #os (not <head>). Styling must never stop the shell booting.
  const installStyle = () => {
    try {
      const os = $("#os");
      let style = os.querySelector("style.lg-skin-style");
      if (!style) {
        style = el("style", "lg-skin-style");
        os.append(style);
      }
      if (style.textContent !== CSS) style.textContent = CSS;
      // A CSP that refuses inline <style> leaves it without a sheet: adopt a constructed one.
      if (style.isConnected && !style.sheet) {
        const sheet = new CSSStyleSheet();
        sheet.replaceSync(CSS);
        document.adoptedStyleSheets = [...document.adoptedStyleSheets, sheet];
      }
    } catch (err) {
      console.warn("ledger skin: stylesheet not installed", err);
    }
  };

  // ---------- chrome (theme / background / dock) ----------
  const PAPER = {
    aurora: "linear-gradient(162deg, #f8f2e1, #f3ead2)", // warm cream
    calm: "linear-gradient(162deg, #f1f1de, #e9ecd5)", // green-tinted account paper
    none: "#f6efdc",
  };
  const PALETTE_ROLES = { bg: ["--bg", "--ground", "--lg-paper"], surface: ["--surface", "--surface-2", "--lg-sheet", "--lg-band"], fg: ["--fg", "--lg-ink"], accent: ["--accent", "--lg-red"], line: ["--line", "--line-2", "--lg-line"], muted: ["--muted"] };
  const hex = (h) => {
    const m = /^#?([0-9a-f]{3,4}|[0-9a-f]{6}|[0-9a-f]{8})$/i.exec(String(h));
    return m ? "#" + m[1] : null;
  };
  const isDark = (h) => {
    const s = h.slice(1);
    const full = s.length < 6 ? [...s].map((c) => c + c).join("") : s;
    const [r, g, b] = [0, 2, 4].map((i) => parseInt(full.slice(i, i + 2), 16));
    return 0.299 * r + 0.587 * g + 0.114 * b < 140;
  };
  const applyChrome = () => {
    installStyle();
    const shell = getShell();
    const os = $("#os");
    // A ledger is a light page in either theme: keep the core's light styles so its own
    // dialogs and cards never put dark ink on a dark ground.
    os.classList.toggle("light", true);
    os.classList.remove("dock-right", "dock-bottom", "dock-hidden");
    os.classList.add("dock-" + (shell.dock || "right"));
    $("#may-show").hidden = shell.dock !== "hidden";
    const clk = $("#clock");
    if (clk) clk.style.display = shell.topClock === false ? "none" : "";
    const root = document.documentElement.style;
    for (const vars of Object.values(PALETTE_ROLES)) for (const v of vars) root.removeProperty(v);
    const pal = shell.palette && typeof shell.palette === "object" ? shell.palette : null;
    // A ledger stays dark ink on light paper: take only the palette colours that keep it so.
    const fits = (role, v) => role === "line" || (role === "bg" || role === "surface" ? !isDark(v) : isDark(v));
    const used = {};
    if (pal) {
      for (const [role, h] of Object.entries(pal)) {
        const v = hex(h);
        if (!v || !PALETTE_ROLES[role] || !fits(role, v)) continue;
        used[role] = v;
        for (const cssVar of PALETTE_ROLES[role]) root.setProperty(cssVar, v);
      }
    }
    // The page is paper. A light solid colour or a light palette tints it; gradients and dark
    // colours (such as one saved before the ledger) do not replace it.
    const palPaper = used.bg ? `linear-gradient(162deg, ${used.surface || used.bg}, ${used.bg})` : null;
    const bgColor = hex(shell.background);
    let wp;
    if (bgColor && !isDark(bgColor)) wp = bgColor;
    else if (shell.background === "calm" || shell.background === "none") wp = PAPER[shell.background];
    else wp = palPaper || PAPER.aurora;
    root.setProperty("--wallpaper", wp);
  };

  // ---------- widgets (declarative lenses) ----------
  const firstField = (e, field) => {
    const d = e.data || {};
    if (field && d[field] != null) return String(d[field]);
    for (const k of ["name", "title", "text", "label"]) if (d[k] != null) return String(d[k]);
    return e.id?.slice(0, 10) || "—";
  };
  // One ledger line: description on the left, figure in the right-hand column.
  const ledgerRow = (e, field) => {
    const li = el("li");
    const text = firstField(e, field);
    const amount = e.data?.amount;
    const hasAmount = amount != null && amount !== "" && String(amount) !== text;
    if (isFigure(text) && !hasAmount) li.append(el("span", "lg-amt", text));
    else li.append(figures(el("span", "lg-label"), text));
    if (hasAmount) li.append(el("span", "lg-amt", typeof amount === "number" ? amount.toLocaleString(t("locale")) : String(amount)));
    return li;
  };
  const timeText = (d) => d.toLocaleTimeString(t("locale"), { hour: "2-digit", minute: "2-digit" });
  const dateText = (d) => d.toLocaleDateString(t("locale"), { weekday: "long", day: "numeric", month: "numeric" });

  const renderWidget = async (panel, body) => {
    const src = panel.source || {};
    if (src.app) { mountWidgetApp(body, src.app); return; }
    if (src.widget === "clock") {
      const now = new Date();
      body.append(el("div", "w-clock", timeText(now)));
      body.append(figures(el("div", "w-sub"), dateText(now)));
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
      c.append(el("span", "lg-num", String(items.length)), el("small", null, t("lens.unit", { n: items.length })));
      const ul = el("ul", "w-mini");
      for (const e of items.slice(0, 3)) ul.append(ledgerRow(e));
      body.append(c, ul);
    } else if (src.widget === "list") {
      const ul = el("ul", "w-mini");
      for (const e of items.slice(0, 4)) ul.append(ledgerRow(e, src.field));
      body.append(ul.children.length ? ul : el("div", "w-sub", t("lens.empty")));
    } else if (src.widget === "value") {
      const v = items[0] ? firstField(items[0], src.field) : "—";
      body.append(el("div", "w-count " + (isFigure(v) ? "lg-num" : "lg-text"), v));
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
    let n = 0;
    for (const w of getWorkspaces()) {
      const it = el("div", "wsitem" + (w.name === shell.active ? " active" : ""));
      it.append(el("span", "ic", String(++n).padStart(2, "0")), el("span", "wname", w.name));
      it.onclick = () => switchWs(w.name);
      rail.append(it);
    }
  };

  const widgetGrip = () => el("div", "wgrip", "⠿");
  const softWidget = async (p) => {
    const src = p.source || {};
    const card = el("div", src.app ? "soft soft-app" : "soft");
    card.dataset.pid = p.id || ""; // before mounting: the tile's size is looked up by panel
    card.append(widgetGrip());
    if (src.app) {
      mountWidgetApp(card, src.app);
      return card;
    }
    const val = el("span", "s-val");
    card.append(el("span", "s-label", (p.title || "").toUpperCase()), val);
    // Figures (and counts) sit flush right; words read from the left.
    const set = (text, figure = isFigure(text)) => {
      val.classList.toggle("lg-figure", figure);
      figures(val, text);
    };
    if (src.widget === "clock") {
      set(timeText(new Date()), true);
      return card;
    }
    try {
      const r = await shellQuery({ type: src.type, limit: 50 });
      const items = r.ok ? r.items : [];
      if (src.widget === "list" || src.widget === "value") set(items[0] ? firstField(items[0], src.field) : t("lens.empty"));
      else set(t("lens.count", { n: items.length }), true);
    } catch {
      set("—", true);
    }
    return card;
  };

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
    if (!ws) {
      // nothing
    } else if (ws.kind === "home") {
      klass = "stage home";
      const hero = el("div", "hero");
      if (shell.homeGreeting !== false) {
        hero.append(el("div", "lg-eyebrow", isEN() ? "Daily ledger" : "Sổ cái hằng ngày"));
        hero.append(figures(el("div", "greet"), shell.greeting || (t("home.greet"))));
        if (shell.homeClock !== false) {
          const now = new Date();
          hero.append(el("div", "htime", timeText(now)), figures(el("div", "hdate"), dateText(now)));
        }
        frag.append(hero);
      }
      const row = el("div", "soft-row");
      for (const p of ws.panels || []) row.append(await softWidget(p));
      frag.append(row);
      if (shell.homeHint !== false) frag.append(el("div", "home-hint", t("home.hint")));
    } else {
      if (!(ws.panels || []).length) frag.append(sysCard(t("ws.empty.title"), t("ws.empty.body")));
      for (const p of ws.panels || []) {
        const pane = el("section", "pane" + (p.span === 2 ? " wide" : ""));
        const head = el("div", "pane-head");
        head.append(el("span", "grip", "⠿"), el("span", "ttl", p.title || "Panel"));
        if (p.source?.type) head.append(el("span", "tag", (isEN() ? "lens · " : "dữ liệu · ") + p.source.type));
        const body = el("div", "pane-body");
        pane.append(head, body);
        frag.append(pane);
        renderWidget(p, body); // fills its own body; harmless if superseded
      }
    }
    if (myseq !== renderSeq) return;
    stage.className = klass;
    stage.replaceChildren(frag);
  };

  installStyle();
  return { applyChrome, renderRail, renderStage };
};

globalThis.__PAI_SKIN = initSkin;
