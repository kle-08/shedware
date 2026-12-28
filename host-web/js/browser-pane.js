// The built-in browser window (issue #137, docs/browser.md). The page runs in a browser on the server; this
// window shows its frames and sends the owner's mouse, wheel, keys and touches back. One window in the OS, like
// an app's. Part of the shell (CORE chrome): no app drives it.
//
// It shows one of two browsers, switched at its top: the owner's, and the assistant's own, which the assistant
// drives during a task the owner started (its card in the chat). While the assistant drives, this window only
// watches, with a Stop button; when it hands the browser over, the owner uses it here and gives it back.
import { t } from "./i18n.js";
import { glyph } from "./icons.js";
import { S } from "./state.js";
import { api, ORCH_URL } from "./api.js";
import { activeWs } from "./app.js";
import { el, $, toast } from "./dom.js";
import { relayout, setupAppWindow } from "./design-pane.js";
import { appWins, closeWin, focusWin, inWs, minimizeWin, restoreWin, syncWsWindows, winsHere, wsDragHooks } from "./windows.js";

export const BROWSER_ID = "__browser__";

const BUTTON = ["left", "middle", "right"];
const touchScreen = () => window.matchMedia("(pointer: coarse)").matches;
// The server's browser runs on Linux (the server is Linux), where Cmd means nothing: on a Mac, Cmd is sent as Ctrl
// (Cmd+C copies there too).
const MAC = /Mac|iPhone|iPad/.test(navigator.platform || "");
/** Modifiers as the browser counts them: Alt 1, Ctrl 2, Meta 4, Shift 8. */
const mods = (e) => (e.altKey ? 1 : 0) | (e.ctrlKey || (MAC && e.metaKey) ? 2 : 0) | (!MAC && e.metaKey ? 4 : 0) | (e.shiftKey ? 8 : 0);

/**
 * Where a point on the shown frame is on the page, or null in the bands beside it (the frame is drawn whole,
 * object-fit: contain). With `clamp`, a point outside is brought to the page's edge instead: a drag that ends
 * past the edge still lets the button go on the page.
 * @param {DOMRect} r the picture's box
 * @param {{w:number,h:number}} f the page's size in CSS pixels, as the last frame said
 * @param {number} cx
 * @param {number} cy
 * @param {boolean} [clamp]
 */
export const pagePoint = (r, f, cx, cy, clamp = false) => {
  const aspect = f.w / f.h;
  const cw = r.width / r.height > aspect ? r.height * aspect : r.width;
  const ch = cw / aspect;
  const ox = (r.width - cw) / 2,
    oy = (r.height - ch) / 2;
  const x = ((cx - r.left - ox) * f.w) / cw,
    y = ((cy - r.top - oy) * f.h) / ch;
  if (!clamp && (x < -1 || y < -1 || x > f.w + 1 || y > f.h + 1)) return null;
  return { x: Math.max(0, Math.min(f.w, x)), y: Math.max(0, Math.min(f.h, y)) };
};

/**
 * Open the browser window, or bring it to the front. `which` "master" shows the assistant's browser, "owner"
 * the owner's; anything else (the dock button passes its click) keeps the one the window shows.
 */
export const openBrowser = (which) => {
  const asked = which === "master" || which === "owner" ? which : null;
  const have = appWins.get(BROWSER_ID);
  if (have) {
    if (asked) have.setProfile?.(asked);
    if (!inWs(have)) {
      have.ws = activeWs()?.id; // brought to this workspace…
      syncWsWindows(); // …and shown here
    }
    if (have.minimized) restoreWin(have);
    else focusWin(have);
    return;
  }
  const panel = el("section", "pane app-pane browser-pane");
  const head = el("div", "pane-head");
  head.append(el("span", "grip", "⠿"), el("span", "ttl", t("br.title")));
  // Whose browser the window shows.
  let profile = asked || "owner";
  const profiles = el("div", "br-profiles");
  profiles.setAttribute("role", "group");
  profiles.setAttribute("aria-label", t("br.profile.label"));
  const profBtn = (p, label) => {
    const b = el("button", "br-profile", label);
    b.type = "button";
    b.onclick = () => setProfile(p);
    profiles.append(b);
    return b;
  };
  const mineBtn = profBtn("owner", t("br.profile.mine"));
  const masterBtn = profBtn("master", t("br.profile.master"));
  head.append(profiles);
  // Put away to the top bar's dock, like an app's window: hidden, its stream stops (the page area is not seen).
  const minBtn = el("button", "icon-btn");
  minBtn.append(glyph("minus"));
  minBtn.title = t("win.min");
  minBtn.setAttribute("aria-label", t("win.min"));
  const maxBtn = el("button", "icon-btn max-btn");
  maxBtn.append(glyph("maximize"), glyph("restore"));
  maxBtn.title = t("win.maxonly");
  const closeBtn = el("button", "icon-btn");
  closeBtn.append(glyph("close"));
  closeBtn.title = t("common.close");
  const ctrl = el("span", "pane-ctrl");
  ctrl.append(minBtn, maxBtn, closeBtn);
  head.append(ctrl);

  const body = el("div", "pane-body browser-body");
  const tabsRow = el("div", "br-tabs");
  const bar = el("form", "br-bar");
  const navBtn = (icon, label, op) => {
    const b = el("button", "icon-btn br-nav");
    b.type = "button";
    b.append(glyph(icon));
    b.title = label;
    b.setAttribute("aria-label", label);
    b.onclick = () => act({ op });
    return b;
  };
  const back = navBtn("back", t("br.back"), "back");
  const fwd = navBtn("chevron", t("br.forward"), "forward");
  const reload = navBtn("redo", t("br.reload"), "reload");
  const addr = el("input", "br-addr");
  addr.type = "text";
  addr.placeholder = t("br.address");
  addr.setAttribute("aria-label", t("br.address"));
  addr.autocomplete = "off";
  addr.spellcheck = false;
  addr.setAttribute("autocapitalize", "off");
  // Pages from the history, offered as the owner types.
  const sugg = el("datalist");
  sugg.id = "br-suggest";
  addr.setAttribute("list", sugg.id);
  const histBtn = el("button", "icon-btn br-nav br-hist-btn");
  histBtn.type = "button";
  histBtn.append(glyph("history"));
  histBtn.title = t("br.history");
  histBtn.setAttribute("aria-label", t("br.history"));
  histBtn.onclick = () => (histPanel.hidden ? openHistory() : (histPanel.hidden = true));
  const kb = el("button", "icon-btn br-nav br-kb");
  kb.type = "button";
  kb.append(glyph("keyboard"));
  kb.title = t("br.keyboard");
  kb.setAttribute("aria-label", t("br.keyboard"));
  kb.onclick = () => {
    opened = false; // asked for by hand: it stays until the owner closes it
    (fresh.hidden ? keys : fresh.querySelector(".br-new-box") || keys).focus({ preventScroll: true });
  };
  bar.append(back, fwd, reload, addr, sugg, histBtn, kb);
  bar.onsubmit = (e) => {
    e.preventDefault();
    if (addr.value.trim()) act({ op: "go", url: addr.value });
    // With a mouse, typing goes on into the page; on a touch screen the keyboard closes.
    if (touchScreen()) addr.blur();
    else keys.focus({ preventScroll: true });
  };
  const stage = el("div", "br-stage");
  const img = el("img", "br-frame");
  img.alt = "";
  img.draggable = false;
  // Keys go to this box, kept under the picture: an input method composes in it (Telex), a phone opens its
  // keyboard for it, and what it finally holds is sent as text.
  const keys = el("textarea", "br-keys");
  keys.setAttribute("aria-label", t("br.page"));
  keys.setAttribute("autocapitalize", "off");
  keys.autocomplete = "off";
  keys.spellcheck = false;
  const note = el("div", "br-note");
  const noteText = el("span", "br-note-text", t("br.starting"));
  const retry = el("button", "modal-btn br-retry", t("br.retry"));
  retry.type = "button";
  retry.hidden = true;
  retry.onclick = () => {
    retry.hidden = true;
    crashes = 0;
    restart(0);
  };
  note.append(noteText, retry);
  const say = (text, canRetry = false) => {
    note.hidden = false;
    fresh.inert = true; // it is under the message: a tap there must not press what cannot be seen
    noteText.textContent = text;
    retry.hidden = !canRetry;
  };
  const dialog = el("div", "br-dialog");
  dialog.hidden = true;
  const histPanel = el("div", "br-history");
  histPanel.hidden = true;
  // ── a new tab: a search box and the sites opened lately, over the empty page (drawn here, nothing is loaded) ──
  const fresh = el("div", "br-new");
  fresh.hidden = true;
  let freshFor = ""; // the tab it was last drawn for: it is not drawn again under the owner's hands
  const LATELY = 8;
  /** Open what was typed or pressed there. With a mouse the keys go to the page, as after the address bar. */
  const goFresh = (url) => {
    act({ op: "go", url });
    if (touchScreen()) /** @type {HTMLElement|null} */ (document.activeElement)?.blur();
    else keys.focus({ preventScroll: true });
  };
  const sites = el("div", "br-new-sites");
  /** What would be typed into the page goes into the box that covers it (once no message covers that in turn). */
  const boxTakesKeys = () => {
    if (!fresh.hidden && !fresh.inert && document.activeElement === keys)
      fresh.querySelector(".br-new-box")?.focus({ preventScroll: true });
  };
  const drawSites = async () => {
    const wanted = freshFor;
    sites.replaceChildren();
    if (!wanted || wanted.endsWith(" private")) return; // a private tab does not show where the owner has been
    const r = await act({ op: "history", q: "", limit: 500 }, true);
    if (freshFor !== wanted) return;
    sites.replaceChildren();
    const seen = new Set();
    for (const v of r?.visits || []) {
      if (!URL.canParse(v.url)) continue;
      const { origin, hostname } = new URL(v.url);
      if (seen.has(origin) || seen.size >= LATELY) continue;
      seen.add(origin);
      const name = hostname.replace(/^www\./, "");
      const b = el("button", "br-new-site");
      b.type = "button";
      b.title = origin;
      b.append(el("span", "br-new-letter", name.charAt(0).toUpperCase()), el("span", "br-new-name", name));
      b.onclick = () => goFresh(origin);
      sites.append(b);
    }
  };
  const drawFresh = (tab) => {
    // Not over a tab a page opened: its address can be blank while it holds what that page wrote (a receipt to print).
    const wanted = profile === "owner" && tab?.url === "about:blank" && !tab.opened ? `${tab.id}${tab.private ? " private" : ""}` : "";
    fresh.hidden = !wanted;
    if (wanted === freshFor) return;
    freshFor = wanted;
    if (!wanted) return;
    const form = el("form", "br-new-form");
    const box = el("input", "br-new-box");
    box.type = "search";
    box.enterKeyHint = "search";
    box.autocapitalize = "off";
    box.placeholder = t("br.address");
    box.setAttribute("aria-label", t("br.address"));
    form.append(box);
    form.onsubmit = (e) => {
      e.preventDefault();
      if (box.value.trim()) goFresh(box.value);
    };
    fresh.replaceChildren(form, sites);
    boxTakesKeys();
    drawSites();
  };
  stage.append(img, keys, fresh, note, dialog, histPanel);
  // The assistant's browser: what it is doing, or what it asks the owner to do.
  const banner = el("div", "br-banner");
  banner.hidden = true;
  body.append(tabsRow, bar, banner, stage);
  panel.append(head, body);
  $("#windows").append(panel);

  /** @type {{w:number,h:number}|null} */
  let frame = null;
  let es = null;
  let ro = null;
  const win = {
    id: BROWSER_ID,
    manifest: { id: BROWSER_ID, name: { vi: t("br.title"), en: t("br.title") } },
    // The OS's dark or light mode follows into the pages (shell-state.js pushThemeToApps calls setTheme).
    handle: { destroy: () => stop(), setTheme: () => sendScheme() },
    /** @param {"owner"|"master"} p */
    setProfile: (p) => setProfile(p),
    body,
    panel,
    recent: [],
    ws: activeWs()?.id,
  };
  appWins.set(BROWSER_ID, win);
  const w = setupAppWindow(panel, head, winsHere().length - 1, wsDragHooks(win));
  win.setGeom = w.setGeom;
  win.state = w.getState;
  win.toggleMax = w.toggleMax;
  maxBtn.onclick = w.toggleMax;
  minBtn.onclick = () => minimizeWin(win);
  closeBtn.onclick = () => closeWin(win, true);
  panel.addEventListener("pointerdown", () => focusWin(win), true);
  focusWin(win);
  if (S.tileMode) relayout();

  /** One of the window's buttons, on the server; a refusal is shown unless `quiet`. Resolves to the answer (null on failure). */
  const act = async (b, quiet = false) => {
    try {
      const r = await api("/browser/do", { ...b, profile });
      if (r && !r.ok && r.error && !quiet) toast(t("br.title"), r.error);
      return r && r.ok ? r : null;
    } catch (e) {
      if (!quiet) toast(t("br.title"), String((e && e.message) || e));
      return null;
    }
  };
  // Also while the window is hidden (the server takes it without a window): the pages follow at once when it is back.
  // Both browsers: the one not shown follows too.
  const sendScheme = () =>
    Promise.all(
      ["owner", "master"].map((p) => api("/browser/do", { op: "scheme", dark: S.shell?.theme !== "light", profile: p }).catch(() => null)),
    );

  // ── history: suggestions in the address bar, and a panel to search, open, remove and clear ──
  let suggTimer = null;
  addr.addEventListener("input", () => {
    clearTimeout(suggTimer);
    const q = addr.value.trim();
    suggTimer = setTimeout(async () => {
      const r = q ? await act({ op: "history", q, limit: 8 }, true) : null;
      sugg.replaceChildren(
        ...(r?.visits || []).map((v) => {
          const o = document.createElement("option");
          o.value = v.url;
          o.label = v.title || v.url;
          return o;
        }),
      );
    }, 150);
  });
  const openHistory = async (q = "") => {
    histPanel.hidden = false;
    histPanel.replaceChildren();
    const head = el("div", "br-hist-head");
    const search = el("input", "br-hist-search");
    search.type = "search";
    search.placeholder = t("br.history.search");
    search.setAttribute("aria-label", t("br.history.search"));
    search.value = q;
    let searchTimer = null;
    search.oninput = () => {
      clearTimeout(searchTimer);
      searchTimer = setTimeout(() => fill(search.value), 150);
    };
    const clear = el("button", "modal-btn ghost br-hist-clear", t("br.history.clear"));
    clear.type = "button";
    let armed = false;
    clear.onclick = async () => {
      // Two presses: the first asks, the second clears.
      if (!armed) {
        armed = true;
        clear.textContent = t("br.history.confirm");
        return;
      }
      armed = false;
      clear.textContent = t("br.history.clear");
      if (!(await act({ op: "history-clear" }))) return;
      toast(t("br.history"), t("br.history.cleared"));
      fill(search.value);
      drawSites();
    };
    const x = el("button", "icon-btn");
    x.type = "button";
    x.append(glyph("close"));
    x.title = t("common.close");
    x.setAttribute("aria-label", t("common.close"));
    x.onclick = () => (histPanel.hidden = true);
    head.append(el("span", "br-hist-title", t("br.history")), search, clear, x);
    const list = el("div", "br-hist-list");
    histPanel.append(head, list);
    const fill = async (text) => {
      const r = await act({ op: "history", q: text, limit: 200 });
      const visits = r?.visits || [];
      list.replaceChildren();
      if (!visits.length) list.append(el("div", "br-hist-empty", t("br.history.empty")));
      for (const v of visits) {
        const row = el("div", "br-hist-row");
        const open = el("button", "br-hist-open");
        open.type = "button";
        open.title = v.url;
        open.append(
          el("span", "br-hist-name", v.title || v.url),
          el("span", "br-hist-url", v.url),
          el("span", "br-hist-at", new Date(v.at).toLocaleString()),
        );
        open.onclick = () => {
          histPanel.hidden = true;
          act({ op: "go", url: v.url });
        };
        const rm = el("button", "br-tab-x br-hist-rm");
        rm.type = "button";
        rm.append(glyph("close"));
        rm.title = t("br.history.remove");
        rm.setAttribute("aria-label", t("br.history.remove"));
        rm.onclick = async () => {
          if (!(await act({ op: "history-remove", id: v.id }))) return;
          row.remove();
          drawSites();
        };
        row.append(open, rm);
        list.append(row);
      }
    };
    await fill(q);
    if (!touchScreen()) search.focus({ preventScroll: true });
  };

  // ── input: queued, sent in order; mouse moves between two sends collapse into the last one ──
  let queue = [];
  let sending = false;
  // Moves and scrolling go out at most every INPUT_GAP_MS, and collapse while they wait: a finger gives 60 or more
  // moves a second, and each one was a request of its own. A press, a release or a key goes at once, with what waits.
  const INPUT_GAP_MS = 30;
  const WHEEL_MAX = 5000;
  // One request at a time keeps presses and keys in order. Scrolling needs no order, only its sum: several of its
  // requests may be on the way, or a phone that is answered after half a second moves the page twice a second.
  // (Over plain HTTP the browser has six connections to the server, and two are the streams.)
  const FAR = ORCH_URL.startsWith("https:");
  const SCROLLS_AT_ONCE = FAR ? 6 : 2;
  let inputSentAt = 0;
  let inputTimer = 0;
  let scrolls = 0; // requests of scrolling only, on their way
  const light = (e) => e.t === "wheel" || (e.t === "mouse" && e.type === "mouseMoved");
  const flush = async () => {
    if (sending || !queue.length) return;
    const scroll = queue.every((e) => e.t === "wheel");
    if (scrolls >= (scroll ? SCROLLS_AT_ONCE : 1)) return; // (anything else waits for the scrolling before it)
    const wait = inputSentAt + INPUT_GAP_MS - performance.now();
    if (wait > 0 && queue.every(light)) {
      if (!inputTimer)
        inputTimer = window.setTimeout(() => {
          inputTimer = 0;
          flush();
        }, wait);
      return;
    }
    inputSentAt = performance.now();
    if (scroll) scrolls++;
    else sending = true;
    const events = queue;
    queue = [];
    try {
      await api("/browser/input", { events, profile });
    } catch {
      /* the server is unreachable: the next frame or a reconnect tells the owner */
    }
    if (scroll) scrolls--;
    else sending = false;
    if (queue.length) flush();
  };
  const push = (ev) => {
    const last = queue[queue.length - 1];
    if (ev.t === "mouse" && ev.type === "mouseMoved" && last?.t === "mouse" && last.type === "mouseMoved") queue[queue.length - 1] = ev;
    // Scrolling adds up: the page moves as far, in one step. Not past what the server takes in one (toCommand).
    else if (
      ev.t === "wheel" &&
      last?.t === "wheel" &&
      last.modifiers === ev.modifiers &&
      Math.max(Math.abs(last.dx + ev.dx), Math.abs(last.dy + ev.dy)) <= WHEEL_MAX
    )
      queue[queue.length - 1] = { ...ev, dx: last.dx + ev.dx, dy: last.dy + ev.dy };
    else queue.push(ev);
    flush();
  };
  const at = (e, clamp = false) => (frame ? pagePoint(img.getBoundingClientRect(), frame, e.clientX, e.clientY, clamp) : null);

  let lastDown = { time: 0, x: 0, y: 0, count: 0 };
  let touch = null; // a finger on the page: a tap clicks, a drag scrolls
  // Where the page can be typed into, told beforehand (the server's `fields` event): a phone opens its keyboard only
  // while the finger is there, and by the time the server had answered it would be gone.
  let fields = [];
  let opened = false; // the keyboard was opened by a tap in the page (and closes when no field has the keys any more)
  let tappedAt = 0;
  let wantKeys = false; // the tap just lifted was on a field
  const FIELD_EDGE = 12; // a finger is less exact than a mouse, and a field often has a border drawn around it
  const onField = (p) =>
    fields.some(([x, y, w, h]) => p.x >= x - FIELD_EDGE && p.x <= x + w + FIELD_EDGE && p.y >= y - FIELD_EDGE && p.y <= y + h + FIELD_EDGE);
  const takeKeys = () => {
    if (document.activeElement === keys) return;
    opened = true;
    keys.focus({ preventScroll: true });
  };
  // Sliders (a video's seek bar) are told the same way: a finger that starts on one and goes along it drags it, as a
  // mouse with its button held would. Across it, or anywhere else, a drag scrolls.
  let sliders = [];
  const SLIDER_EDGE = 16; // a seek bar is a few pixels high
  const sliderAt = (p) =>
    sliders.find(
      ([x, y, w, h]) => p.x >= x - SLIDER_EDGE && p.x <= x + w + SLIDER_EDGE && p.y >= y - SLIDER_EDGE && p.y <= y + h + SLIDER_EDGE,
    );
  /** The point on the slider that the finger at `p` means: along it as the finger, across it on its middle. */
  const onSlider = ([x, y, w, h, upright], p) => (upright ? { x: x + w / 2, y: p.y } : { x: p.x, y: y + h / 2 });
  const slide = (type, slider, p) =>
    push({ t: "mouse", type, ...onSlider(slider, p), button: "left", buttons: type === "mouseReleased" ? 0 : 1, clickCount: 1 });
  const hearFields = ({ f, s, on }) => {
    fields = Array.isArray(f) ? f : [];
    sliders = Array.isArray(s) ? s : [];
    // The tap was on something else that led to a field (a search icon). Android opens the keyboard for a while
    // after a tap; an iPhone does not, and the second tap, on the field itself, does it.
    if (on === true && performance.now() - tappedAt < 3000) takeKeys();
    typing = on;
    closeKeys();
  };
  const SETTLE_MS = 2000; // the tap's way to the page, the page's answer, and the way back
  let typing = false; // a field of the page has the keys, as last heard
  const closeKeys = () => {
    if (typing !== false || !opened || performance.now() - tappedAt < SETTLE_MS) return;
    opened = false;
    if (document.activeElement === keys) keys.blur();
  };
  // Lifted while it moves, the finger leaves the page gliding on and slowing down, as a phone's own pages do. The
  // next touch stops it.
  const GLIDE_MS = 325; // the speed falls to a third in this time
  let gliding = 0;
  const stopGlide = () => {
    cancelAnimationFrame(gliding);
    gliding = 0;
  };
  const glide = (p, path) => {
    const now = performance.now();
    const lately = path.filter((m) => now - m.at < 100);
    if (lately.length < 2) return; // it had stopped before it was lifted
    const time = Math.max(16, now - lately[0].at);
    const speed = (k) => Math.max(-4, Math.min(4, lately.slice(1).reduce((sum, m) => sum + m[k], 0) / time)); // px a ms
    let vx = speed("dx");
    let vy = speed("dy");
    let last = now;
    const step = (t) => {
      const ms = Math.min(50, Math.max(0, t - last));
      last = t;
      push({ t: "wheel", ...p, dx: vx * ms, dy: vy * ms });
      const slower = Math.exp(-ms / GLIDE_MS);
      vx *= slower;
      vy *= slower;
      gliding = Math.hypot(vx, vy) > 0.04 && !document.hidden && img.isConnected ? requestAnimationFrame(step) : 0;
    };
    if (Math.hypot(vx, vy) > 0.25) gliding = requestAnimationFrame(step);
  };
  stage.addEventListener("contextmenu", (e) => {
    if (!fresh.contains(e.target)) e.preventDefault(); // (the search box of a new tab keeps its own: paste)
  });
  // The side buttons are the page's: the device's own browser must not take the shell back or forward on release.
  const side = (e) => {
    if (e.button === 3 || e.button === 4) e.preventDefault();
  };
  img.addEventListener("mouseup", side);
  img.addEventListener("auxclick", side);
  img.addEventListener("pointerdown", (e) => {
    // A mouse's side buttons go back and forward, as in a browser.
    if (e.button === 3 || e.button === 4) {
      e.preventDefault();
      act({ op: e.button === 3 ? "back" : "forward" });
      return;
    }
    // A second finger (a pinch) is not followed, and the first one no longer taps.
    if (e.pointerType === "touch" && touch && e.pointerId !== touch.id) {
      if (!touch.slider) touch.scrolling = true;
      return;
    }
    const wasGliding = !!gliding;
    stopGlide();
    const p = at(e);
    if (!p) return;
    e.preventDefault();
    img.setPointerCapture(e.pointerId);
    // A word still being composed ends here: what the input method takes back later must not reach the field
    // clicked now.
    if (composed) {
      keys.blur();
      composed = "";
    }
    // A finger does not take the keys here: a phone would open its keyboard at every touch. A tap on a field does.
    if (e.pointerType !== "touch") keys.focus({ preventScroll: true });
    if (e.pointerType === "touch") {
      touch = {
        id: e.pointerId,
        sx: e.clientX,
        sy: e.clientY,
        lx: e.clientX,
        ly: e.clientY,
        p,
        scrolling: wasGliding,
        path: [],
        slider: null,
        to: p,
      }; // (a touch that stops the page is no tap)
      return;
    }
    const now = performance.now();
    const again = now - lastDown.time < 450 && Math.abs(p.x - lastDown.x) < 5 && Math.abs(p.y - lastDown.y) < 5;
    lastDown = { time: now, x: p.x, y: p.y, count: again ? Math.min(3, lastDown.count + 1) : 1 };
    push({
      t: "mouse",
      type: "mousePressed",
      ...p,
      button: BUTTON[e.button] || "left",
      buttons: e.buttons,
      clickCount: lastDown.count,
      modifiers: mods(e),
    });
  });
  img.addEventListener("pointermove", (e) => {
    if (touch && e.pointerId === touch.id) {
      const dx = e.clientX - touch.lx,
        dy = e.clientY - touch.ly;
      if (!touch.scrolling && !touch.slider && Math.hypot(e.clientX - touch.sx, e.clientY - touch.sy) > 8) {
        const slider = sliderAt(touch.p);
        const along = Math.abs(e.clientX - touch.sx) > Math.abs(e.clientY - touch.sy) ? 0 : 1;
        if (slider && slider[4] === along) {
          touch.slider = slider;
          const from = onSlider(slider, touch.p);
          push({ t: "mouse", type: "mouseMoved", ...from, button: "none", buttons: 0 }); // (a player shows its bar to a mouse over it)
          slide("mousePressed", slider, touch.p);
        } else touch.scrolling = true;
      }
      if (touch.slider) {
        const p = at(e, true);
        if (p) slide("mouseMoved", touch.slider, (touch.to = p));
        return;
      }
      if (touch.scrolling && (dx || dy)) {
        const scale = frame ? frame.w / img.getBoundingClientRect().width : 1;
        push({ t: "wheel", ...touch.p, dx: -dx * scale, dy: -dy * scale });
        touch.path.push({ at: performance.now(), dx: -dx * scale, dy: -dy * scale });
      }
      touch.lx = e.clientX;
      touch.ly = e.clientY;
      return;
    }
    if (e.pointerType === "touch") return;
    const p = at(e, e.buttons !== 0); // a drag goes on past the edge, held at it
    if (p) push({ t: "mouse", type: "mouseMoved", ...p, button: e.buttons & 1 ? "left" : "none", buttons: e.buttons, modifiers: mods(e) });
  });
  img.addEventListener("pointerup", (e) => {
    if (e.button === 3 || e.button === 4) return e.preventDefault();
    if (e.pointerType === "touch" && (!touch || e.pointerId !== touch.id)) return;
    if (touch && e.pointerId === touch.id) {
      if (touch.slider) {
        slide("mouseReleased", touch.slider, at(e, true) || touch.to);
        touch = null;
        return;
      }
      const tap = !touch.scrolling;
      const p = touch.p;
      if (!tap) glide(p, touch.path);
      touch = null;
      if (tap) {
        tappedAt = performance.now();
        wantKeys = onField(p);
        setTimeout(closeKeys, SETTLE_MS + 50); // (what was heard is not said again)
        push({ t: "mouse", type: "mousePressed", ...p, button: "left", buttons: 1, clickCount: 1 });
        push({ t: "mouse", type: "mouseReleased", ...p, button: "left", buttons: 0, clickCount: 1 });
      }
      return;
    }
    const p = at(e, true); // let go past the edge: the page still gets it, or its button stays held
    if (p)
      push({
        t: "mouse",
        type: "mouseReleased",
        ...p,
        button: BUTTON[e.button] || "left",
        buttons: e.buttons,
        clickCount: lastDown.count,
        modifiers: mods(e),
      });
  });
  // The end of a touch is the moment every phone allows the keyboard. (Prevented, or the phone goes on to act as if a
  // mouse had clicked the picture, which takes the keys away again.)
  img.addEventListener(
    "touchend",
    (e) => {
      if (e.cancelable) e.preventDefault();
      if (wantKeys) takeKeys();
      wantKeys = false;
    },
    { passive: false },
  );
  img.addEventListener("pointercancel", (e) => {
    if (!touch || e.pointerId !== touch.id) return;
    if (touch.slider) slide("mouseReleased", touch.slider, touch.to); // or the page would go on holding it
    touch = null;
  });
  stage.addEventListener(
    "wheel",
    (e) => {
      if (e.target !== img) return; // the history panel and a dialog scroll as themselves
      const p = at(e);
      if (!p) return;
      e.preventDefault();
      const unit = e.deltaMode === 1 ? 16 : e.deltaMode === 2 ? 400 : 1;
      push({ t: "wheel", ...p, dx: e.deltaX * unit, dy: e.deltaY * unit, modifiers: mods(e) });
    },
    { passive: false },
  );

  // ── keys ──
  // A key press is sent as one: letters and Space too, so that Space scrolls and a site's one-key shortcuts work.
  // What an input method composes (Telex, a phone keyboard, which composes every word) is sent as it changes:
  // the letters it adds, and Backspace for those it takes back, so the page shows the word while it is typed.
  const down = new Set();
  keys.addEventListener("keydown", (e) => {
    if (e.isComposing || e.keyCode === 229) return; // the input method has it
    if (e.key === "Dead") return; // an accent key: the device composes the letter, sent as text when it is made
    if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "v") return; // paste: the box's paste event sends the text
    e.preventDefault();
    down.add(e.code);
    // AltGr (Windows reports it as Ctrl+Alt) types a character ("@", "€" on many layouts): text, not a shortcut.
    const altGr = e.key.length === 1 && (e.getModifierState?.("AltGraph") || (!MAC && e.ctrlKey && e.altKey));
    const m = altGr ? mods(e) & ~3 : mods(e);
    push({
      t: "key",
      type: "down",
      key: e.key,
      code: e.code,
      keyCode: e.keyCode,
      text: e.key.length === 1 && !(m & 6) ? e.key : "",
      modifiers: m,
    });
  });
  keys.addEventListener("keyup", (e) => {
    if (!down.delete(e.code)) return;
    e.preventDefault();
    push({ t: "key", type: "up", key: e.key, code: e.code, keyCode: e.keyCode, modifiers: mods(e) });
  });
  const press = (key, code, keyCode) => {
    push({ t: "key", type: "down", key, code, keyCode });
    push({ t: "key", type: "up", key, code, keyCode });
  };
  let composed = ""; // what the input method has put in the page so far for the word it is composing
  /** Bring what the page shows of the word being composed from `composed` to `next`. */
  const compose = (next) => {
    let same = 0;
    while (same < composed.length && same < next.length && composed[same] === next[same]) same++;
    for (let k = composed.length; k > same; k--) press("Backspace", "Backspace", 8);
    if (next.length > same) push({ t: "text", text: next.slice(same) });
    composed = next;
  };
  let committed = null; // the word an input method just finished: Firefox repeats it in an input event after
  keys.addEventListener("compositionstart", () => (composed = ""));
  keys.addEventListener("compositionupdate", (e) => compose(e.data || ""));
  keys.addEventListener("compositionend", (e) => {
    compose(e.data || "");
    committed = e.data || "";
    composed = "";
    keys.value = "";
    setTimeout(() => (committed = null), 0);
  });
  keys.addEventListener("input", (e) => {
    const ie = /** @type {InputEvent} */ (e);
    if (ie.isComposing) return;
    if (committed !== null && ie.data === committed) {
      keys.value = "";
      return;
    }
    if (ie.inputType === "deleteContentBackward") press("Backspace", "Backspace", 8);
    else if (ie.inputType === "insertLineBreak") press("Enter", "Enter", 13);
    else if (ie.data) push({ t: "text", text: ie.data });
    keys.value = "";
  });
  keys.addEventListener("paste", (e) => {
    const text = e.clipboardData?.getData("text/plain");
    e.preventDefault();
    if (text) push({ t: "text", text });
  });

  // ── the page's dialogs (alert, confirm, prompt) are answered here: the server's window has nobody at it ──
  const showDialog = (d) => {
    dialog.replaceChildren();
    dialog.hidden = !d;
    if (!d) return;
    const field = d.type === "prompt" ? el("input", "br-dialog-in") : null;
    if (field) field.value = d.value || "";
    const okBtn = el("button", "modal-btn", t("br.ok"));
    okBtn.type = "button";
    okBtn.onclick = () => {
      act({ op: "dialog", accept: true, ...(field ? { text: field.value } : {}) });
      showDialog(null);
    };
    const row = el("div", "modal-row");
    if (d.type !== "alert") {
      const no = el("button", "modal-btn ghost", t("common.cancel"));
      no.type = "button";
      no.onclick = () => {
        act({ op: "dialog", accept: false });
        showDialog(null);
      };
      row.append(no);
    }
    row.append(okBtn);
    dialog.append(el("p", "br-dialog-msg", d.message), ...(field ? [field] : []), row);
  };

  // A new tab is for typing an address, as in a browser: the bar is emptied and takes the keys.
  const newTabAndType = async (b) => {
    if (!(await act(b))) return;
    addr.value = "";
    addr.focus({ preventScroll: true });
  };
  const renderTabs = (list) => {
    drawFresh(list.find((tab) => tab.active));
    tabsRow.replaceChildren();
    for (const tab of list) {
      const b = el("div", "br-tab" + (tab.active ? " active" : "") + (tab.private ? " private" : ""));
      const name = el(
        "button",
        "br-tab-name",
        (tab.url !== "about:blank" && (tab.title || tab.url)) || t(tab.private ? "br.newprivate" : "br.newtab"),
      );
      name.type = "button";
      name.title = tab.private ? `${t("br.private")} · ${tab.url}` : tab.url;
      if (tab.private) name.prepend(glyph("incognito"));
      name.onclick = () => act({ op: "tab-switch", id: tab.id });
      const x = el("button", "br-tab-x");
      x.type = "button";
      x.append(glyph("close"));
      x.title = t("br.closetab");
      x.setAttribute("aria-label", t("br.closetab"));
      x.onclick = () => act({ op: "tab-close", id: tab.id });
      b.append(name, x);
      tabsRow.append(b);
      if (tab.active && document.activeElement !== addr) addr.value = tab.url === "about:blank" ? "" : tab.url;
      if (tab.active) panel.classList.toggle("br-private", !!tab.private);
    }
    const plus = el("button", "icon-btn br-tab-new");
    plus.type = "button";
    plus.append(glyph("plus"));
    plus.title = t("br.newtab");
    plus.setAttribute("aria-label", t("br.newtab"));
    plus.onclick = () => newTabAndType({ op: "tab-new" });
    const priv = el("button", "icon-btn br-tab-new br-tab-private");
    priv.type = "button";
    priv.append(glyph("incognito"));
    priv.title = t("br.newprivate");
    priv.setAttribute("aria-label", t("br.newprivate"));
    priv.onclick = () => newTabAndType({ op: "tab-new", private: true });
    tabsRow.append(plus, priv);
  };

  // ── the stream: open while the window is on screen (not minimised, not in another workspace) and the page
  // is visible. With none open, the server lets the browser close after a while. ──
  let shown = true; // the window's page area is on screen
  let restartTimer = null;
  const restart = (ms) => {
    clearTimeout(restartTimer);
    restartTimer = setTimeout(() => {
      restartTimer = null;
      if (!closed && shown && !document.hidden) start();
    }, ms);
  };
  // ── which frame is on screen, told to the server: it sends the next ones by that, not by what the connection takes ──
  // Each stream has its own token (the server's `pace` event) and its own frame numbers: all of it starts again
  // with a new stream (a reconnect, the other browser).
  // A report that takes longer is ended, not only left: over HTTP/1.1 a few that hang would hold every connection to
  // the server, and the owner's taps would wait behind them.
  const REPORT_MS = 2000;
  let paceToken = "";
  let frameNo = 0; // the frame given to the picture
  let seenNo = 0; // …the last one it has drawn
  let toldNo = 0; // …the last one reported
  let reports = 0; // on their way: several, or the server hears of a frame a whole round trip late
  const REPORTS_AT_ONCE = FAR ? 4 : 2;
  const REPORT_GAP_MS = 30;
  let reportedAt = 0;
  let reportTimer = 0;
  const newPace = (token) => {
    paceToken = token;
    frameNo = seenNo = toldNo = 0;
  };
  const reportSeen = async () => {
    if (!paceToken || !seenNo || seenNo === toldNo || reports >= REPORTS_AT_ONCE) return;
    const wait = reportedAt + REPORT_GAP_MS - performance.now();
    if (wait > 0) {
      reportTimer ||= window.setTimeout(() => {
        reportTimer = 0;
        reportSeen();
      }, wait);
      return;
    }
    reportedAt = performance.now();
    reports++;
    toldNo = seenNo;
    try {
      await api("/browser/seen", { profile, token: paceToken, n: seenNo }, REPORT_MS);
    } catch {
      /* lost: a later frame's report covers this one, and with none the server sends a frame by itself after a wait */
    }
    reports--;
    reportSeen();
  };
  const drawn = () => {
    seenNo = frameNo;
    reportSeen();
  };
  img.addEventListener("load", drawn);
  img.addEventListener("error", drawn); // a frame that cannot be drawn is done with too
  let closed = false;
  let failures = 0;
  let readyAt = 0;
  let crashes = 0; // the browser stopped soon after it came up, this many times in a row
  const start = () => {
    if (es || closed) return;
    // Its density in the address: if this window starts the browser, it draws at it (1x or 2x).
    const scale = Math.min(2, Math.round(window.devicePixelRatio || 1));
    // `paced`: this window reports each frame it has shown (reportSeen), and is sent no more than it can show.
    newPace("");
    es = new EventSource(`${ORCH_URL}/browser/stream?scale=${scale}&profile=${profile}&paced=1${touchScreen() ? "&touch=1" : ""}`, {
      withCredentials: true,
    }); // carries the session cookie
    es.addEventListener("pace", (e) => newPace(String(JSON.parse(e.data).token || "")));
    es.addEventListener("control", (e) => showControl(JSON.parse(e.data)));
    // The page's mouse pointer where the mouse is (the server looks it up; the picture itself carries none).
    es.addEventListener("fields", (e) => hearFields(JSON.parse(e.data)));
    es.addEventListener("cursor", (e) => {
      const c = String(JSON.parse(e.data)?.c || "default");
      img.style.cursor = /^[a-z-]{1,20}$/.test(c) ? c : "default";
    });
    es.addEventListener("frame", (e) => {
      const f = JSON.parse(e.data);
      frame = { w: f.w, h: f.h };
      frameNo = Number(f.n) || 0;
      img.src = "data:image/jpeg;base64," + f.d;
      note.hidden = true;
      if (fresh.inert) {
        fresh.inert = false;
        boxTakesKeys();
      }
      failures = 0;
    });
    es.addEventListener("tabs", (e) => renderTabs(JSON.parse(e.data).tabs || []));
    es.addEventListener("dialog", (e) => showDialog(JSON.parse(e.data)));
    es.addEventListener("state", (e) => {
      const s = JSON.parse(e.data);
      if (s.status === "ready") {
        readyAt = Date.now();
        ready = true;
        lastView = "";
        sendView(true);
        sendScheme();
      } else if (s.status === "starting") say(t("br.starting"));
      else if (s.status === "error") {
        // The browser could not start: said, and started again only when the owner asks.
        stopStream();
        say(s.error || t("br.closed"), true);
      } else if (s.status === "closed") {
        // It stopped (it crashed, or closed while nobody watched): start it again, waiting longer each time it
        // stops soon after it came up, and after three such times only when the owner asks.
        stopStream();
        crashes = Date.now() - readyAt < 15000 ? crashes + 1 : 1;
        if (crashes >= 3) return say(t("br.closed"), true);
        say(t("br.closed"));
        restart(1000 * 2 ** (crashes - 1));
      }
    });
    // A refused or broken connection (the orchestrator restarted, the session ended): the shell opens a new
    // session on its own; try again after a pause that grows, and say so.
    es.onerror = () => {
      if (!es) return;
      say(t("br.reconnecting"));
      // Unreachable: the stream tries again by itself. Refused: it gave up, and is opened again here.
      if (es.readyState !== EventSource.CLOSED) return;
      stopStream();
      failures++;
      say(t("br.reconnecting"));
      restart(Math.min(30000, 1000 * 2 ** Math.min(failures, 5)));
    };
  };
  const stopStream = () => {
    ready = false;
    es?.close();
    es = null;
  };
  let viewTimer = null;
  let lastView = "";
  // The browser runs. Until then it has no size to change: it was asked to all the same, answered that it "has closed",
  // and that popped up at each opening.
  let ready = false;
  const sendView = (now = false) => {
    clearTimeout(viewTimer);
    viewTimer = setTimeout(
      () => {
        if (!ready) return; // sent when it is
        const r = stage.getBoundingClientRect();
        if (r.width < 50 || r.height < 50) return;
        const v = { width: Math.round(r.width), height: Math.round(r.height), scale: Math.min(2, window.devicePixelRatio || 1) };
        const key = JSON.stringify(v);
        if (key === lastView && !now) return;
        lastView = key;
        act({ op: "view", ...v });
      },
      now ? 0 : 200,
    );
  };
  ro = new ResizeObserver(() => sendView());
  ro.observe(stage);
  const sync = () => {
    if (shown && !document.hidden) {
      if (!es && !restartTimer && retry.hidden) start();
    } else {
      stopStream();
      clearTimeout(restartTimer);
      restartTimer = null;
    }
  };
  const io = new IntersectionObserver((entries) => {
    shown = entries.at(-1)?.isIntersecting ?? true;
    sync();
  });
  io.observe(stage);
  document.addEventListener("visibilitychange", sync);
  // ── the assistant's browser: who drives it ──
  /** @param {{by:string, run?:{id:string, task:string, reason?:string}|null}|null} c */
  const showControl = (c) => {
    const driving = profile === "master" && c?.by === "agent";
    const handed = profile === "master" && c?.by === "owner" && !!c?.run;
    panel.classList.toggle("br-watching", driving);
    banner.replaceChildren();
    banner.hidden = !driving && !handed;
    if (!c?.run || banner.hidden) return;
    const id = c.run.id;
    const button = (label, cls, op) => {
      const b = el("button", `btn ${cls} br-banner-btn`, label);
      b.type = "button";
      b.onclick = async () => {
        b.disabled = true;
        try {
          const r = await api("/browser/agent", { op, id });
          if (r && !r.ok && r.error) toast(t("br.title"), r.error);
        } catch (e) {
          toast(t("br.title"), String((e && e.message) || e));
        }
        b.disabled = false;
      };
      return b;
    };
    if (driving)
      banner.append(
        el("span", "br-banner-text", t("br.agent.driving", { task: c.run.task })),
        button(t("browse.stop"), "destructive", "stop"),
      );
    else
      banner.append(
        el("span", "br-banner-text", t("br.agent.yourTurn", { reason: c.run.reason || "" })),
        button(t("browse.giveBack"), "primary", "give-back"),
      );
  };
  /** Show the other browser: the stream starts over on it. */
  const setProfile = (p) => {
    mineBtn.classList.toggle("active", p === "owner");
    masterBtn.classList.toggle("active", p === "master");
    mineBtn.setAttribute("aria-pressed", String(p === "owner"));
    masterBtn.setAttribute("aria-pressed", String(p === "master"));
    panel.classList.toggle("br-master", p === "master");
    if (p === profile) return;
    stopGlide();
    fresh.hidden = true;
    freshFor = "";
    fields = [];
    sliders = [];
    queue = []; // what waits to be sent was meant for the other browser
    down.clear();
    profile = p;
    stopStream();
    clearTimeout(restartTimer);
    restartTimer = null;
    frame = null;
    img.removeAttribute("src");
    img.style.cursor = "";
    renderTabs([]);
    showControl(null);
    showDialog(null);
    histPanel.hidden = true;
    addr.value = "";
    crashes = 0;
    failures = 0;
    retry.hidden = true;
    lastView = "";
    say(t("br.starting"));
    sync();
  };
  const stop = () => {
    closed = true;
    stopStream();
    ro?.disconnect();
    io.disconnect();
    clearTimeout(viewTimer);
    clearTimeout(restartTimer);
    document.removeEventListener("visibilitychange", sync);
  };
  setProfile(profile); // marks the buttons; the stream starts below
  start();
  // Ready to type at once with a mouse; on a touch screen that would open the keyboard before it is wanted.
  if (!touchScreen()) keys.focus({ preventScroll: true });
};
