// App windows: several apps open at once, focus and the context chip, which workspace a window belongs to, and restoring the session after a reload.
// Part of the shell presentation; split out of app.js verbatim (AUDIT.md Phase 6).
import { t } from "./i18n.js";
import { glyph } from "./icons.js";
import { S } from "./state.js";
import { stopCanvas } from "./app-host.js";
import { findInstalled } from "./app-sheet.js";
import { activeWs, switchWs } from "./app.js";
import { relayout, toggleTile } from "./design-pane.js";
import { $, el, toast } from "./dom.js";
import { installedApps, nameOf } from "./launcher.js";
import { move, towards } from "./motion.js";
import { openApp } from "./share-dnd.js";
import { ensureAppTicker } from "./widgets.js";
import { isGraphicsApp } from "./graphics/launch.js";
import { settleGraphics } from "./graphics/running.js";

// CORE chrome strings live in i18n.js: t(key, vars) + applyI18n(root). New text goes there, never inline.
export const appWins = new Map(); // manifest.id -> { id, manifest, handle, body, panel, canvasSession, recent }

/** A window of the shell's own, not an app's: a design preview (`__design__<draft>`) or the browser (`__browser__`). */
export const isPaneId = (id) => String(id).startsWith("__");

// ---------- app windows (multiple apps open at once) ----------
/** Mark the window in front, so the look can tell it from the ones behind (css/windows.css). */
const markFront = () => {
  for (const w of appWins.values()) w.panel.classList.toggle("front", w.id === S.focusedId);
  settleGraphics(appWins.values(), S.focusedId); // of the graphics apps that are open, only one draws
};

export const focusWin = (win) => {
  const changed = S.focusedId !== win.id;
  S.focusedId = win.id;
  win.panel.style.zIndex = ++S.zTop;
  markFront();
  // Route the keyboard to this window's app (its sandboxed iframe) so you can
  // type right after opening/clicking, without first clicking inside the app.
  try {
    win.body.querySelector("iframe.app-frame")?.contentWindow?.focus();
  } catch {
    /* best effort: the browser may refuse this, and nothing depends on it */
  }
  if (changed) {
    if (!isPaneId(win.id)) {
      S.ctxOverride = null;
      noteRecentApp(win.id);
    }
    renderCtxChip();
  }
};

// ---- Context chip: the app the next message is "about". Surfaces focusedId (the thing "sửa cái này" already
// uses); ✕ to detach; tap to pick another app. The master does NOT depend on it — with no context it still
// resolves by app-name-in-message / recent / asks. ctxOverride: null = follow focus; "none" = detached; <id> = picked.
export const ctxAppId = () => {
  if (S.ctxOverride === "none") return null;
  if (S.ctxOverride) return S.ctxOverride;
  return typeof S.focusedId === "string" && !isPaneId(S.focusedId) ? S.focusedId : null;
};

const noteRecentApp = (id) => {
  if (!id || isPaneId(id)) return;
  S.recentApps = [id, ...S.recentApps.filter((x) => x !== id)].slice(0, 20);
};

export const renderCtxChip = async () => {
  const row = $("#may-ctx");
  if (!row) return;
  const id = ctxAppId();
  if (!id) {
    row.hidden = true;
    row.replaceChildren();
    return;
  }
  let name = id;
  try {
    const m = await findInstalled(id);
    if (m) name = nameOf(m);
  } catch {
    /* the orchestrator is unreachable or refused: what is on screen stays as it is */
  }
  if (ctxAppId() !== id) return; // context changed while awaiting → a later call will render
  row.replaceChildren();
  const chip = el("div", "ctx-chip");
  const label = el("button", "ctx-label", name);
  label.type = "button";
  label.title = t("ctx.change");
  label.onclick = openCtxPicker;
  const x = el("button", "ctx-x", "×");
  x.type = "button";
  x.title = t("ctx.clear");
  x.onclick = () => {
    S.ctxOverride = "none";
    renderCtxChip();
  };
  chip.append(label, x);
  row.append(chip);
  row.hidden = false;
};

const openCtxPicker = async () => {
  const ov = el("div", "modal-ov");
  const close = () => ov.remove();
  const box = el("div", "modal-box");
  box.append(el("div", "modal-h", t("ctx.title")), el("div", "modal-sub", t("ctx.sub")));
  const list = el("div", "ctx-list");
  const pick = (val) => {
    S.ctxOverride = val;
    renderCtxChip();
    close();
  };
  const none = el("button", "ctx-opt", t("ctx.none"));
  none.type = "button";
  none.onclick = () => pick("none");
  list.append(none);
  let apps = [];
  try {
    apps = await installedApps();
  } catch {
    /* the orchestrator is unreachable or refused: what is on screen stays as it is */
  }
  apps.sort((a, b) => (S.recentApps.indexOf(a.id) + 1 || 1e9) - (S.recentApps.indexOf(b.id) + 1 || 1e9));
  for (const a of apps) {
    const b = el("button", "ctx-opt", "⊞ " + nameOf(a));
    b.type = "button";
    b.onclick = () => pick(a.id);
    list.append(b);
  }
  box.append(list);
  const foot = el("div", "modal-row");
  const c = el("button", "modal-btn ghost", t("common.close"));
  c.type = "button";
  c.onclick = close;
  foot.append(c);
  box.append(foot);
  ov.append(box);
  ov.addEventListener("click", (e) => {
    if (e.target === ov) close();
  });
  document.body.append(ov);
};

// ---------- a window belongs to ONE workspace ----------
// Every workspace is a full space of its own: its widgets (its panels) and its OPEN APP WINDOWS (win.ws = the
// workspace id). Switching workspace hides the other spaces' windows — hidden, not closed, so an app keeps
// running where it was left. An app has one window in the whole OS: opening it again from another workspace
// goes to the workspace it lives in. A window moves when its title bar is dropped on a workspace in the rail.
export const wsOf = (win) => (S.workspaces.some((w) => w.id === win.ws) ? win.ws : activeWs()?.id); // its space is gone → it lives here

export const inWs = (win) => wsOf(win) === activeWs()?.id;

export const winsHere = () => [...appWins.values()].filter(inWs);

/** Show this workspace's windows, hide the rest, and keep focus + the running dock + tiling on this workspace. */
export const syncWsWindows = () => {
  for (const w of appWins.values()) w.panel.classList.toggle("other-ws", !inWs(w));
  const cur = S.focusedId && appWins.get(S.focusedId);
  if (cur && !inWs(cur)) {
    S.focusedId = null;
    S.ctxOverride = null;
  }
  if (!S.focusedId) {
    const top = winsHere()
      .filter((w) => !w.minimized)
      .sort((a, b) => (Number(b.panel.style.zIndex) || 0) - (Number(a.panel.style.zIndex) || 0))[0];
    if (top) focusWin(top);
  }
  markFront();
  renderCtxChip();
  renderRunningDock();
  relayout();
};

/** The workspace a rail item at (x, y) stands for, if any. Skins draw the rail; items follow getWorkspaces(). */
export const wsItemAt = (x, y) => {
  const items = [...document.querySelectorAll("#rail .wsitem")];
  for (let i = 0; i < items.length; i++) {
    const r = items[i].getBoundingClientRect();
    if (x < r.left || x > r.right || y < r.top || y > r.bottom) continue;
    const name = (items[i].querySelector(".wname")?.textContent || "").trim();
    const ws = S.workspaces.find((w) => w.name === name) || S.workspaces[i];
    return ws ? { item: items[i], ws } : null;
  }
  return null;
};

const clearWsDrop = () => {
  for (const n of document.querySelectorAll("#rail .wsitem.ws-drop")) n.classList.remove("ws-drop");
};

const moveWinToWs = (win, ws) => {
  if (!ws || wsOf(win) === ws.id) return;
  win.ws = ws.id;
  const name = win.manifest.name?.[S.shell.lang] || win.manifest.name?.vi || win.id;
  toast(t("win.moved"), `${name} → ${ws.name}`);
  syncWsWindows();
  saveSession();
};

/** Title-bar drag hooks for a window: light up the workspace under the pointer, move the window there on drop. */
export const wsDragHooks = (win) => ({
  onDrag: (x, y) => {
    clearWsDrop();
    const hit = wsItemAt(x, y);
    if (hit && hit.ws.id !== wsOf(win)) hit.item.classList.add("ws-drop");
  },
  onDrop: (x, y) => {
    clearWsDrop();
    const hit = wsItemAt(x, y);
    if (!hit || hit.ws.id === wsOf(win)) return false;
    moveWinToWs(win, hit.ws);
    return true;
  },
});

/**
 * Close a window. `shown`: the owner closed it and sees it go (it shrinks away, then is removed); otherwise
 * it is removed at once (a reload, a design pane replaced by a new draft).
 */
export const closeWin = (win, shown = false) => {
  // A window closed while its app is still loading has no handle yet: the launch checks this flag when it
  // finishes and destroys what it made (the frame and its listener used to stay behind — AUDIT.md B24).
  win.closed = true;
  const handle = win.handle;
  win.handle = null;
  stopCanvas(win);
  const panel = win.panel;
  const gone = () => {
    handle?.destroy();
    panel.remove();
  };
  const leaving =
    shown && !win.minimized
      ? move(
          panel,
          [
            { opacity: 1, transform: "none" },
            { opacity: 0, transform: "scale(.96)" },
          ],
          140,
        )
      : null;
  if (leaving) {
    panel.style.pointerEvents = "none";
    leaving.onfinish = leaving.oncancel = gone;
  } else gone();
  appWins.delete(win.id);
  if (S.focusedId === win.id) {
    S.focusedId = null;
    renderCtxChip();
  }
  ensureAppTicker(); // stop the ticker if no tick-enabled app remains open
  settleGraphics(appWins.values(), S.focusedId); // the graphics app that was waiting behind this one may draw again
  renderRunningDock(); // drop its chip if it was minimized
  if (S.tileMode) relayout();
  saveSession();
};

// Minimize = hide the window but KEEP the iframe alive, so the app keeps running in the background while the
// OS is open (music keeps playing, a timer keeps counting, an in-flight ai/net task finishes). It stays in
// appWins (so it still gets the 1s tick + events); only its panel is hidden. A chip in the top-bar dock brings
// it back. NOTE: "background" here means while the browser/PWA is open — true wake-when-device-off is the
// deferred `schedule` capability, not this.
/** The chip of a minimized window in the top bar's dock, if it is drawn. */
const chipOf = (win) =>
  [...document.querySelectorAll("#running-dock .run-chip")].find((c) => /** @type {HTMLElement} */ (c).dataset.win === String(win.id)) ||
  null;

export const minimizeWin = (win) => {
  if (win.minimized) return;
  win.minimized = true;
  const at = win.panel.getBoundingClientRect();
  if (S.focusedId === win.id) {
    S.focusedId = null;
    renderCtxChip();
  }
  markFront();
  renderRunningDock();
  // The window goes INTO its chip: seen leaving, it can be found again. The panel is hidden when it has
  // arrived (at once when nothing moves, or when the window has no chip on screen).
  const chip = S.restoring ? null : chipOf(win);
  win.going?.cancel();
  win.going = chip
    ? move(
        win.panel,
        [
          { transform: "none", opacity: 1 },
          { transform: towards(chip.getBoundingClientRect(), at), opacity: 0.2 },
        ],
        220,
      )
    : null;
  const hide = () => {
    win.going = null;
    if (win.minimized) win.panel.classList.add("minimized");
  };
  if (win.going) {
    win.panel.style.transformOrigin = "0 0";
    win.going.onfinish = win.going.oncancel = hide;
  } else hide();
  if (S.tileMode) relayout();
  saveSession();
};

export const restoreWin = (win) => {
  const chip = chipOf(win)?.getBoundingClientRect(); // where it comes back from, read before the dock is redrawn
  win.minimized = false;
  win.going?.cancel();
  win.panel.classList.remove("minimized");
  renderRunningDock();
  if (S.tileMode) relayout();
  focusWin(win);
  if (chip) {
    win.panel.style.transformOrigin = "0 0";
    move(
      win.panel,
      [
        { transform: towards(chip, win.panel.getBoundingClientRect()), opacity: 0.2 },
        { transform: "none", opacity: 1 },
      ],
      220,
    );
  }
  saveSession();
};

// The top-bar dock of apps running in the background (minimized). Tap a chip to restore; ✕ to close outright.
const renderRunningDock = () => {
  const dock = $("#running-dock");
  if (!dock) return;
  const mins = winsHere().filter((w) => w.minimized); // this workspace's background apps
  dock.replaceChildren();
  for (const w of mins) {
    const name = w.manifest.name?.[S.shell.lang] || w.manifest.name?.vi || w.id;
    const chip = el("button", "run-chip");
    chip.type = "button";
    chip.title = t("run.open", { name });
    chip.dataset.win = String(w.id);
    chip.append(el("span", "run-dot"), el("span", "run-nm", name));
    chip.onclick = () => restoreWin(w);
    const x = el("span", "run-x");
    x.append(glyph("close"));
    x.title = t("common.close");
    x.onclick = (e) => {
      e.stopPropagation();
      closeWin(w);
    };
    chip.append(x);
    dock.append(chip);
  }
  dock.hidden = mins.length === 0;
};

/** The built-in browser's window, as the assistant names it ("browser"); its id in the shell is "__browser__". */
const BROWSER_WIN = "__browser__";
export const BROWSER_NAME = "browser";
/**
 * A window the assistant may manage: an app's, or the built-in browser's (only the window: nothing inside the
 * browser is reached this way). Never a design preview.
 */
const isAppWindow = (w) => !isPaneId(w.id) || w.id === BROWSER_WIN;
/** The id the assistant uses for a window, and back. */
const assistantId = (w) => (w.id === BROWSER_WIN ? BROWSER_NAME : w.id);

/**
 * What the assistant asked for one or more windows (issue #135): what the owner could do with a window's buttons,
 * the tile button and a drag to a workspace. Nothing inside an app, and never a design preview. The built-in
 * browser's window is one of them, named "browser".
 * @param {string} op close | minimize | restore | maximize | unmaximize | focus | move | tile | untile
 * @param {string} [target] an app id, "all" (the app windows of the workspace on screen) or "others" (those but the one in front)
 * @param {string} [workspace] with "move": the workspace's name
 * @returns {number} how many windows it was done to (0: nothing to do, which the chat says)
 */
export const windowAction = (op, target, workspace) => {
  const phone = $("#os")?.classList.contains("phone");
  // On a phone an app fills the screen and there is no tile or maximise button to undo either: not done there.
  if (phone && ["tile", "untile", "maximize", "unmaximize"].includes(op)) return 0;
  if (op === "tile" || op === "untile") {
    if (S.tileMode !== (op === "tile")) toggleTile();
    return 1;
  }
  const front = S.focusedId;
  const here = winsHere().filter(isAppWindow);
  // An app whose id is "browser" comes first; else the name is the built-in browser's window.
  const one = appWins.get(target) || (target === BROWSER_NAME ? appWins.get(BROWSER_WIN) : undefined);
  const wins = target === "all" ? here : target === "others" ? here.filter((w) => w.id !== front) : one && isAppWindow(one) ? [one] : [];
  /** A window in another workspace is shown where it lives: that workspace comes on screen first, as opening the app does. */
  const goTo = (win) => {
    if (inWs(win)) return;
    const home = S.workspaces.find((w) => w.id === wsOf(win));
    if (home) switchWs(home.name);
  };
  let done = 0;
  for (const win of wins) {
    if (op === "close") closeWin(win, true);
    else if (op === "minimize") minimizeWin(win);
    else if (op === "restore" || op === "focus" || op === "maximize" || op === "unmaximize") {
      goTo(win);
      if (win.minimized) restoreWin(win);
      else focusWin(win);
      if ((op === "maximize" || op === "unmaximize") && win.panel.classList.contains("maximized") !== (op === "maximize"))
        win.toggleMax?.();
      if (phone) $("#os")?.classList.remove("chat-open"); // the window was asked for: the chat that covers it steps aside
    } else if (op === "move") {
      const ws = S.workspaces.find(
        (w) =>
          w.name.toLowerCase() ===
          String(workspace || "")
            .trim()
            .toLowerCase(),
      );
      if (!ws || wsOf(win) === ws.id) continue;
      moveWinToWs(win, ws);
    } else continue;
    done++;
  }
  return done;
};

/** The app windows of this device, as the assistant is told them with every message (manage_windows). */
export const openWindows = () =>
  [...appWins.values()].filter(isAppWindow).map((w) => ({
    id: assistantId(w),
    ...(w.minimized ? { minimized: true } : {}),
    ...(w.panel.classList.contains("maximized") ? { maximized: true } : {}),
    ...(S.focusedId === w.id ? { front: true } : {}),
    workspace: S.workspaces.find((x) => x.id === wsOf(w))?.name || "",
  }));

// ---------- session persistence (open apps + layout survive a refresh) ----------
// Device-local (localStorage): which apps are open, each window's geometry +
// maximized state, tile mode, and which is focused.
export const saveSession = () => {
  if (S.restoring) return;
  try {
    const wins = [...appWins.values()].map((w) => ({ id: w.id, ws: wsOf(w), minimized: !!w.minimized, ...(w.state ? w.state() : {}) }));
    localStorage.setItem("pai-session", JSON.stringify({ tile: S.tileMode, focused: S.focusedId, wins }));
  } catch {
    /* storage is unavailable (private mode, quota): go on without it */
  }
};

export const restoreSession = async () => {
  let s;
  try {
    s = JSON.parse(localStorage.getItem("pai-session") || "null");
  } catch {
    /* storage is unavailable (private mode, quota): go on without it */
  }
  if (!s || !Array.isArray(s.wins) || !s.wins.length) return;
  S.restoring = true;
  S.tileMode = !!s.tile;
  $("#tile-btn")?.classList.toggle("on", S.tileMode);
  for (const w of s.wins) {
    const m = await findInstalled(w.id);
    if (!m) continue;
    // The window is there as soon as openApp starts; its app loads after that. So where it was and how it was
    // (its workspace, its place, minimized) is put back BEFORE the app loads, not after: a window that was
    // minimized, or lives in another workspace, used to stand open on screen for as long as its app took to
    // load (issue #211).
    const put = (win) => {
      if (w.ws && S.workspaces.some((x) => x.id === w.ws)) win.ws = w.ws; // back in the workspace it was in
      win.panel.classList.toggle("other-ws", !inWs(win));
      if (w.maximized) win.panel.classList.add("maximized");
      else if (typeof w.left === "number") win.setGeom?.({ left: w.left, top: w.top, width: w.width, height: w.height });
      if (w.minimized) minimizeWin(win); // was running in background → it loads there (re-inits from storage)
      // openApp took it for a window of the workspace on screen: it gave it the focus.
      if (!inWs(win) && S.focusedId === win.id) S.focusedId = null;
      // Tiled: the place saved is the one among ALL the tiles; the tiles there are so far are laid out again.
      if (S.tileMode) relayout();
    };
    // A graphics app reads the size of its frame once, when it starts, and chooses how finely it draws from it.
    // One that lives in another workspace is left exactly as it was handled before: it is given its workspace
    // and its place after the load, and is hidden with the others when the whole session is back
    // (syncWsWindows below). Hidden earlier, it would start in a frame without a size. So it is still seen
    // while the session loads. (A minimized one has always started hidden.)
    const late = isGraphicsApp(m) && !w.minimized && !!w.ws && w.ws !== activeWs()?.id;
    const opening = openApp(m);
    const first = appWins.get(w.id);
    if (first && !late) put(first);
    await opening;
    const now = appWins.get(w.id);
    if (now && late) {
      if (S.workspaces.some((x) => x.id === w.ws)) now.ws = w.ws;
      if (w.maximized) now.panel.classList.add("maximized");
      else if (typeof w.left === "number") now.setGeom?.({ left: w.left, top: w.top, width: w.width, height: w.height });
    } else if (now && now !== first) put(now); // a new version came while it loaded and replaced the window
  }
  S.restoring = false;
  const f = s.focused && appWins.get(s.focused);
  if (f && !f.minimized && inWs(f)) focusWin(f);
  else S.focusedId = null;
  syncWsWindows(); // hides the other workspaces' windows; dock + tiling for this one
  saveSession();
};

export const sysCard = (title, bodyText, kind = "info") => {
  const c = el("article", `card system ${kind}`);
  c.append(el("h2", null, title), el("p", null, bodyText));
  return c;
};
