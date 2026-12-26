// The built-in browser window (issue #137, docs/browser.md). The page runs in a browser on the server; this
// window shows its frames and sends the owner's mouse, wheel, keys and touches back. One window in the OS, like
// an app's. Part of the shell (CORE chrome): no app and no model drives it.
import { t } from "./i18n.js";
import { glyph } from "./icons.js";
import { S } from "./state.js";
import { api, ORCH_URL } from "./api.js";
import { activeWs } from "./app.js";
import { el, $, toast } from "./dom.js";
import { relayout, setupAppWindow } from "./design-pane.js";
import { appWins, closeWin, focusWin, inWs, restoreWin, winsHere, wsDragHooks } from "./windows.js";

export const BROWSER_ID = "__browser__";

/** Mouse and key modifiers as the browser counts them: Alt 1, Ctrl 2, Meta 4, Shift 8. */
const mods = (e) => (e.altKey ? 1 : 0) | (e.ctrlKey ? 2 : 0) | (e.metaKey ? 4 : 0) | (e.shiftKey ? 8 : 0);
const BUTTON = ["left", "middle", "right"];
const touchScreen = () => window.matchMedia("(pointer: coarse)").matches;

/**
 * Where a point on the shown frame is on the page. The frame is drawn whole (object-fit: contain), so the
 * bands beside it are left out.
 * @param {DOMRect} r the picture's box
 * @param {{w:number,h:number}} f the page's size in CSS pixels, as the last frame said
 * @param {number} cx
 * @param {number} cy
 */
export const pagePoint = (r, f, cx, cy) => {
  const aspect = f.w / f.h;
  const cw = r.width / r.height > aspect ? r.height * aspect : r.width;
  const ch = cw / aspect;
  const ox = (r.width - cw) / 2,
    oy = (r.height - ch) / 2;
  return {
    x: Math.max(0, Math.min(f.w, ((cx - r.left - ox) * f.w) / cw)),
    y: Math.max(0, Math.min(f.h, ((cy - r.top - oy) * f.h) / ch)),
  };
};

/** Open the browser window, or bring it to the front. */
export const openBrowser = () => {
  const have = appWins.get(BROWSER_ID);
  if (have) {
    if (have.minimized) restoreWin(have);
    else focusWin(have);
    if (!inWs(have)) have.ws = activeWs()?.id;
    return;
  }
  const panel = el("section", "pane app-pane browser-pane");
  const head = el("div", "pane-head");
  head.append(el("span", "grip", "⠿"), el("span", "ttl", t("br.title")));
  const maxBtn = el("button", "icon-btn max-btn");
  maxBtn.append(glyph("maximize"), glyph("restore"));
  maxBtn.title = t("win.maxonly");
  const closeBtn = el("button", "icon-btn");
  closeBtn.append(glyph("close"));
  closeBtn.title = t("common.close");
  const ctrl = el("span", "pane-ctrl");
  ctrl.append(maxBtn, closeBtn);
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
  kb.onclick = () => keys.focus({ preventScroll: true });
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
  const note = el("div", "br-note", t("br.starting"));
  const dialog = el("div", "br-dialog");
  dialog.hidden = true;
  const histPanel = el("div", "br-history");
  histPanel.hidden = true;
  stage.append(img, keys, note, dialog, histPanel);
  body.append(tabsRow, bar, stage);
  panel.append(head, body);
  $("#windows").append(panel);

  /** @type {{w:number,h:number}|null} */
  let frame = null;
  let es = null;
  let ro = null;
  const win = {
    id: BROWSER_ID,
    manifest: { id: BROWSER_ID, name: { vi: t("br.title"), en: t("br.title") } },
    handle: { destroy: () => stop() },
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
  closeBtn.onclick = () => closeWin(win, true);
  panel.addEventListener("pointerdown", () => focusWin(win), true);
  focusWin(win);
  if (S.tileMode) relayout();

  /** One of the window's buttons, on the server; a refusal is shown. Resolves to the answer (null on failure). */
  const act = async (b) => {
    try {
      const r = await api("/browser/do", b);
      if (r && !r.ok && r.error) toast(t("br.title"), r.error);
      return r && r.ok ? r : null;
    } catch (e) {
      toast(t("br.title"), String((e && e.message) || e));
      return null;
    }
  };

  // ── history: suggestions in the address bar, and a panel to search, open, remove and clear ──
  let suggTimer = null;
  addr.addEventListener("input", () => {
    clearTimeout(suggTimer);
    const q = addr.value.trim();
    suggTimer = setTimeout(async () => {
      const r = q ? await act({ op: "history", q, limit: 8 }) : null;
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
      await act({ op: "history-clear" });
      toast(t("br.history"), t("br.history.cleared"));
      fill("");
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
          await act({ op: "history-remove", id: v.id });
          row.remove();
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
  const flush = async () => {
    if (sending || !queue.length) return;
    sending = true;
    const events = queue;
    queue = [];
    try {
      await api("/browser/input", { events });
    } catch {
      /* the server is unreachable: the next frame or a reconnect tells the owner */
    }
    sending = false;
    if (queue.length) flush();
  };
  const push = (ev) => {
    const last = queue[queue.length - 1];
    if (ev.t === "mouse" && ev.type === "mouseMoved" && last?.t === "mouse" && last.type === "mouseMoved") queue[queue.length - 1] = ev;
    else queue.push(ev);
    flush();
  };
  const at = (e) => (frame ? pagePoint(img.getBoundingClientRect(), frame, e.clientX, e.clientY) : null);

  let lastDown = { time: 0, x: 0, y: 0, count: 0 };
  let touch = null; // a finger on the page: a tap clicks, a drag scrolls
  stage.addEventListener("contextmenu", (e) => e.preventDefault());
  img.addEventListener("pointerdown", (e) => {
    const p = at(e);
    if (!p) return;
    e.preventDefault();
    img.setPointerCapture(e.pointerId);
    // A finger does not take the keys: a phone would open its keyboard at every tap. The keyboard button does.
    if (e.pointerType !== "touch") keys.focus({ preventScroll: true });
    if (e.pointerType === "touch") {
      touch = { id: e.pointerId, sx: e.clientX, sy: e.clientY, lx: e.clientX, ly: e.clientY, p, scrolling: false };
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
      if (!touch.scrolling && Math.hypot(e.clientX - touch.sx, e.clientY - touch.sy) > 8) touch.scrolling = true;
      if (touch.scrolling && (dx || dy)) {
        const scale = frame ? frame.w / img.getBoundingClientRect().width : 1;
        push({ t: "wheel", ...touch.p, dx: -dx * scale, dy: -dy * scale });
      }
      touch.lx = e.clientX;
      touch.ly = e.clientY;
      return;
    }
    if (e.pointerType === "touch") return;
    const p = at(e);
    if (p) push({ t: "mouse", type: "mouseMoved", ...p, button: e.buttons & 1 ? "left" : "none", buttons: e.buttons, modifiers: mods(e) });
  });
  img.addEventListener("pointerup", (e) => {
    if (touch && e.pointerId === touch.id) {
      const tap = !touch.scrolling;
      const p = touch.p;
      touch = null;
      if (tap) {
        push({ t: "mouse", type: "mousePressed", ...p, button: "left", buttons: 1, clickCount: 1 });
        push({ t: "mouse", type: "mouseReleased", ...p, button: "left", buttons: 0, clickCount: 1 });
      }
      return;
    }
    const p = at(e);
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
  img.addEventListener("pointercancel", () => (touch = null));
  stage.addEventListener(
    "wheel",
    (e) => {
      const p = at(e);
      if (!p) return;
      e.preventDefault();
      const unit = e.deltaMode === 1 ? 16 : e.deltaMode === 2 ? 400 : 1;
      push({ t: "wheel", ...p, dx: e.deltaX * unit, dy: e.deltaY * unit, modifiers: mods(e) });
    },
    { passive: false },
  );

  // ── keys ──
  // A key that does something by itself (Enter, Backspace, arrows, Tab, Escape…) or any key with Ctrl or Meta
  // held is sent as a key press. A letter is left to the box, whose text is sent once it is final — so a
  // Vietnamese input method can compose "ệ" from several keys before anything leaves.
  const down = new Set();
  keys.addEventListener("keydown", (e) => {
    if (e.isComposing || e.keyCode === 229) return;
    const special = e.key.length > 1 || e.ctrlKey || e.metaKey;
    if (!special) return;
    if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "v") return; // paste: the box's paste event sends the text
    e.preventDefault();
    down.add(e.code);
    push({
      t: "key",
      type: "down",
      key: e.key,
      code: e.code,
      keyCode: e.keyCode,
      text: e.key.length === 1 ? e.key : "",
      modifiers: mods(e),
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
  keys.addEventListener("input", (e) => {
    if (e.isComposing) return;
    const ie = /** @type {InputEvent} */ (e);
    if (ie.inputType === "deleteContentBackward") press("Backspace", "Backspace", 8);
    else if (ie.inputType === "insertLineBreak") press("Enter", "Enter", 13);
    else if (ie.data) push({ t: "text", text: ie.data });
    keys.value = "";
  });
  keys.addEventListener("compositionend", (e) => {
    if (e.data) push({ t: "text", text: e.data });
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

  const renderTabs = (list) => {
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
    plus.onclick = () => act({ op: "tab-new" });
    const priv = el("button", "icon-btn br-tab-new br-tab-private");
    priv.type = "button";
    priv.append(glyph("incognito"));
    priv.title = t("br.newprivate");
    priv.setAttribute("aria-label", t("br.newprivate"));
    priv.onclick = () => act({ op: "tab-new", private: true });
    tabsRow.append(plus, priv);
  };

  // ── the stream: open while the window is shown on a visible page ──
  const start = () => {
    if (es) return;
    es = new EventSource(`${ORCH_URL}/browser/stream`, { withCredentials: true }); // carries the session cookie
    es.addEventListener("frame", (e) => {
      const f = JSON.parse(e.data);
      frame = { w: f.w, h: f.h };
      img.src = "data:image/jpeg;base64," + f.d;
      note.hidden = true;
    });
    es.addEventListener("tabs", (e) => renderTabs(JSON.parse(e.data).tabs || []));
    es.addEventListener("dialog", (e) => showDialog(JSON.parse(e.data)));
    es.addEventListener("state", (e) => {
      const s = JSON.parse(e.data);
      if (s.status === "ready") sendView(true);
      else {
        note.hidden = false;
        note.textContent = s.status === "starting" ? t("br.starting") : s.error || t("br.closed");
      }
      if (s.status === "closed") {
        // The browser stopped (it crashed, or was idle too long while this window was hidden): start it again.
        es?.close();
        es = null;
        setTimeout(start, 1000);
      }
    });
  };
  const stopStream = () => {
    es?.close();
    es = null;
  };
  let viewTimer = null;
  let lastView = "";
  const sendView = (now = false) => {
    clearTimeout(viewTimer);
    viewTimer = setTimeout(
      () => {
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
  const onVisible = () => (document.hidden ? stopStream() : start());
  document.addEventListener("visibilitychange", onVisible);
  const stop = () => {
    stopStream();
    ro?.disconnect();
    clearTimeout(viewTimer);
    document.removeEventListener("visibilitychange", onVisible);
  };
  start();
  // Ready to type at once with a mouse; on a touch screen that would open the keyboard before it is wanted.
  if (!touchScreen()) keys.focus({ preventScroll: true });
};
