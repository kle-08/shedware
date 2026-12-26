// Dragging something from one app window to another (docs/share).
// Part of the shell presentation; split out of app.js verbatim (AUDIT.md Phase 6).
import { imageGrantOf, safeMediaSrc } from "./safe-url.js";
import { t } from "./i18n.js";
import { glyph } from "./icons.js";
import { S } from "./state.js";
import { api, launchApp, verifyBundle } from "./api.js";
import { appHandlers, hMediaUrl } from "./app-host.js";
import { activeWs, switchWs } from "./app.js";
import { isPhone, relayout, setupAppWindow } from "./design-pane.js";
import { $, el, stateView, toast } from "./dom.js";
import { move } from "./motion.js";
import { ensureAppTicker } from "./widgets.js";
import { stopVoice } from "./voice.js";
import { settleGraphics } from "./graphics/running.js";
import { setPending } from "./files-ui.js";
import { appWins, closeWin, focusWin, inWs, minimizeWin, restoreWin, saveSession, winsHere, wsDragHooks, wsOf } from "./windows.js";

// ---------- cross-app drag-and-drop (docs/share) ----------
// An app iframe can't track a drag once the pointer leaves its own frame, so the SHELL runs the drag: the
// source SDK forwards iframe-local pointer coords (drag-start/move/end), and here we convert to global,
// draw a ghost at the OS layer, hit-test which window is under it, highlight valid targets (those whose
// manifest `accepts` the payload kind), and on drop deliver on_event{source:"drop"} to the target app.
const acceptsKind = (m, kind) => Array.isArray(m?.capabilities?.accepts) && m.capabilities.accepts.includes(kind);

// The chat panel takes a drop too: text goes into the message being written, an image becomes an attachment
// of it. Nothing is sent: the owner reads what landed and presses send, as with a paste. It is a place of the
// shell, not an app, so it stands in the list of targets as an entry with a panel and no app behind it.
const CHAT_TEXT_MAX = 20000,
  CHAT_IMAGE_MAX = 20 * 1024 * 1024;
const chatTarget = (kind, payload) => {
  const may = $("#may");
  if (!may || may.hidden || !may.getClientRects().length) return null;
  if (kind === "text" ? typeof payload.text !== "string" || !payload.text : kind !== "image" || typeof payload.ref !== "string")
    return null;
  return { id: "#may", chat: true, panel: may };
};

/** What was dropped on the chat panel, into the message being written. */
const dropOnChat = async (sourceManifest, payload) => {
  if (payload.kind === "text") {
    const input = /** @type {HTMLTextAreaElement | null} */ ($("#say-input"));
    if (!input) return;
    const text = payload.text.slice(0, CHAT_TEXT_MAX);
    input.value = input.value ? input.value.replace(/\n*$/, "\n") + text : text;
    input.dispatchEvent(new Event("input", { bubbles: true })); // the box grows to fit
    input.focus();
    return;
  }
  // An image: its bytes, fetched by the shell at an address the SHELL mints from the source's own media key.
  // The address the app may have put in the payload is not used: the shell fetches nothing an app names.
  try {
    const r = await hMediaUrl(sourceManifest, payload.ref);
    const res = r && r.url ? await fetch(r.url) : null;
    const blob = res && res.ok ? await res.blob() : null;
    if (!blob || !blob.type.startsWith("image/") || blob.size > CHAT_IMAGE_MAX) throw new Error("not an image the chat can take");
    const ext = (blob.type.split("/")[1] || "png").replace(/[^a-z0-9]/gi, "").slice(0, 5) || "png";
    const base = String(payload.name || "")
      .replace(/[\\/\x00-\x1f]/g, "")
      .slice(0, 80);
    const name = base ? (/\.[a-z0-9]{2,5}$/i.test(base) ? base : `${base}.${ext}`) : `drop-${Date.now()}.${ext}`;
    setPending([...S.pendingFiles, new File([blob], name, { type: blob.type })]);
  } catch {
    toast(t("dnd.chatCant"), String(payload.name || ""));
  }
};

export const dndStart = (sourceManifest, payloadStr) => {
  let payload;
  try {
    payload = JSON.parse(payloadStr);
  } catch {
    return;
  }
  const sourceWin = appWins.get(sourceManifest.id);
  if (!sourceWin || S.dnd) return;
  const kind = payload.kind || "item";
  const overlay = el("div", "dnd-overlay");
  const ghost = el("div", "dnd-ghost");
  const picture = () => {
    const src = kind === "image" ? safeMediaSrc(payload.url, imageGrantOf(sourceManifest)) : null;
    if (!src) return false;
    const img = el("img");
    img.src = src; // an app supplied this address: only what that app may load
    ghost.replaceChildren(img);
    return true;
  };
  if (!picture()) ghost.append(el("span", "dnd-ghost-lbl", payload.name || kind));
  // An image named by its key: the address a target can show it at (signed by the OS, display only, not a
  // standing grant) is asked for while the drag is already under way. The drag used to wait for the answer
  // before it existed at all: a quick drag was over by then, its end was ignored, and the ghost that was
  // drawn afterwards stayed on screen for good. A drop that comes before the answer waits for it (`ready`).
  const ready =
    kind === "image" && payload.ref && !payload.url
      ? hMediaUrl(sourceManifest, payload.ref)
          .then((r) => {
            if (r && r.url) payload.url = r.url;
            picture();
          })
          .catch(() => {
            /* no address: the target is told the kind and the name, without one */
          })
      : Promise.resolve();
  overlay.append(ghost);
  document.body.append(overlay);
  // The source's frame keeps sending the pointer for as long as the grabbed element holds it. When it stops
  // holding it (the app drew a new view and the element is gone; a browser that does not keep a pointer for a
  // frame once it has left that frame), the pointer lands on this overlay, and the shell carries on by itself.
  // Without this the drag never ended: the ghost stayed on screen and no other drag could start.
  overlay.addEventListener("pointermove", (e) => moveTo(e.clientX, e.clientY));
  overlay.addEventListener("pointerup", (e) => {
    moveTo(e.clientX, e.clientY);
    drop();
  });
  overlay.addEventListener("pointercancel", () => {
    if (S.dnd) S.dnd.hover = null;
    drop();
  });
  const targets = winsHere().filter((w) => w.id !== sourceManifest.id && !w.minimized && acceptsKind(w.manifest, kind));
  const chat = chatTarget(kind, payload);
  if (chat) targets.push(chat);
  for (const w of targets) w.panel.classList.add("dnd-target");
  S.dnd = { sourceWin, payload, kind, overlay, ghost, targets, hover: null, ready };
};

/** The pointer is at this place of the page: move the ghost there and note the window under it. */
const moveTo = (gx, gy) => {
  if (!S.dnd) return;
  S.dnd.ghost.style.transform = `translate(${gx}px, ${gy}px)`;
  S.dnd.hover = null;
  for (const w of S.dnd.targets) {
    const wr = w.panel.getBoundingClientRect();
    const over = gx >= wr.left && gx <= wr.right && gy >= wr.top && gy <= wr.bottom;
    w.panel.classList.toggle("dnd-hover", over);
    if (over) S.dnd.hover = w;
  }
};

/** A place in the source app's frame, as a place of the page. */
const fromFrame = (x, y) => {
  const fr = S.dnd.sourceWin.body.querySelector("iframe.app-frame") || S.dnd.sourceWin.panel;
  const r = fr.getBoundingClientRect();
  return [r.left + x, r.top + y];
};

export const dndMove = (_m, x, y) => {
  if (S.dnd) moveTo(...fromFrame(x, y));
};

export const dndEnd = (_m, x, y) => {
  if (!S.dnd) return;
  moveTo(...fromFrame(x, y));
  drop();
};

/** End the drag: hand what is carried to the window under the pointer, if one accepts it. */
const drop = () => {
  if (!S.dnd) return;
  const target = S.dnd.hover,
    payload = S.dnd.payload,
    ready = S.dnd.ready,
    sourceManifest = S.dnd.sourceWin.manifest;
  S.dnd.overlay.remove();
  for (const w of S.dnd.targets) w.panel.classList.remove("dnd-target", "dnd-hover");
  S.dnd = null;
  if (!target) return;
  if (target.chat) {
    dropOnChat(sourceManifest, payload);
    toast(t("dnd.dropped"), (payload.name || payload.kind || "") + " → " + t("dnd.chat"));
    return;
  }
  if (target.minimized) restoreWin(target);
  ready.then(() =>
    target.handle?.sendEvent({
      source: "drop",
      kind: payload.kind || null,
      ref: payload.ref || null,
      name: payload.name || null,
      mime: payload.mime || null,
      url: payload.url || null,
      text: payload.text || null,
    }),
  );
  const tn = target.manifest.name?.[S.shell.lang] || target.manifest.name?.vi || target.id;
  toast(t("dnd.dropped"), (payload.name || payload.kind || "") + " → " + tn);
};

/**
 * Open an app's window (or bring it forward). `item` is what a home tile asked it to open at: the window gets
 * {source:"open", item} once it runs (app-host.js, onLaunched), also when it was already open.
 */
export const openApp = async (manifest, bust = "", item = "") => {
  if (isPhone()) {
    document.getElementById("os")?.classList.remove("chat-open"); // phone: opening an app dismisses the chat overlay so the full-screen app is visible
    stopVoice({ discard: true, where: "box" }); // …and the dictation's stop control with it
  }
  const existing = appWins.get(manifest.id);
  let ws = activeWs()?.id; // a new window opens in the workspace on screen
  if (existing) {
    // already open — go to the workspace it lives in, then restore it if it was minimized, else bring to front
    if (!bust) {
      if (!inWs(existing)) {
        const home = S.workspaces.find((w) => w.id === wsOf(existing));
        if (home) switchWs(home.name);
      }
      existing.minimized ? restoreWin(existing) : focusWin(existing);
      if (item && existing.launched && existing.handle) existing.handle.sendEvent({ source: "open", item });
      else if (item) existing.openAt = item; // still loading: delivered when it runs (app-host.js, onLaunched)
      return;
    }
    ws = wsOf(existing); // reload (new version): rebuild below, in the workspace it was in
    closeWin(existing);
  }
  const panel = el("section", "pane app-pane");
  const head = el("div", "pane-head");
  head.append(
    el("span", "grip", "⠿"),
    el("span", "ttl", manifest.name?.[S.shell.lang] || manifest.name?.vi || manifest.id),
    el("span", "tag", "app · " + manifest.id),
  );
  const minBtn = el("button", "icon-btn");
  minBtn.append(glyph("minus"));
  minBtn.title = t("win.min");
  const maxBtn = el("button", "icon-btn max-btn"); // both drawings are there; CSS shows the one for the state, so it tracks .maximized on every path
  maxBtn.append(glyph("maximize"), glyph("restore"));
  maxBtn.title = t("win.max");
  const close = el("button", "icon-btn");
  close.append(glyph("close"));
  close.title = t("common.close");
  const ctrl = el("span", "pane-ctrl");
  ctrl.append(minBtn, maxBtn, close);
  head.append(ctrl);
  const body = el("div", "pane-body");
  panel.append(head, body);
  $("#windows").append(panel);
  const win = { id: manifest.id, manifest, handle: null, body, panel, canvasSession: null, recent: [], ws, openAt: item };
  appWins.set(manifest.id, win);
  panel.classList.toggle("other-ws", !inWs(win)); // a reload of an app that lives in another workspace stays there
  // Count genuine opens (not session restore / version reload) for usage ranking.
  if (!S.restoring && !bust) api("/usage/open", { app_id: manifest.id }).catch(() => {});
  const w = setupAppWindow(panel, head, winsHere().length - 1, wsDragHooks(win));
  win.setGeom = w.setGeom;
  win.state = w.getState;
  win.toggleMax = w.toggleMax; // the assistant's manage_windows uses it as the button does
  maxBtn.onclick = w.toggleMax;
  minBtn.onclick = () => minimizeWin(win);
  close.onclick = () => closeWin(win, true);
  panel.addEventListener("pointerdown", () => focusWin(win), true);
  if (inWs(win)) focusWin(win);
  // A new window arrives: it grows a little into place. Not when a session is being restored (every window
  // of it would do so at once) nor for a reload of a window that was already there.
  if (!S.restoring && !bust)
    move(
      panel,
      [
        { opacity: 0, transform: "scale(.96) translateY(10px)" },
        { opacity: 1, transform: "none" },
      ],
      180,
    );
  ensureAppTicker(); // opt-in 1s tick for a tick-enabled app (e.g. a cooking timer)
  if (S.tileMode) relayout();
  saveSession();
  const appName = manifest.name?.[S.shell.lang] || manifest.name?.vi || manifest.id;
  body.append(stateView({ kind: "loading", title: appName, body: t("win.opening") }));
  // An app that cannot be opened: what went wrong, and what can be done (try again, or close the window).
  const failed = (title, why) =>
    body.replaceChildren(
      stateView({
        kind: "error",
        title,
        body: t("win.fail.body", { name: appName }),
        detail: why,
        actions: [
          { label: t("common.retry"), primary: true, onClick: () => openApp(manifest, String(Date.now())) },
          { label: t("common.close"), onClick: () => closeWin(win, true) },
        ],
      }),
    );
  const baseUrl = new URL(`../apps/${manifest.id}/`, import.meta.url);
  // Cache-bust by version so a reload/restore loads the CURRENT build past the SW cache-first
  // (the live-update path passes an explicit bust; `bust` still drives focus-vs-reload above).
  const cacheKey = bust || manifest.version || "";
  const verdict = await verifyBundle(baseUrl, cacheKey);
  if (win.closed) return; // closed while the bundle was being checked
  if (!verdict.ok) {
    failed(t("win.badsig"), verdict.reason);
    return;
  }
  try {
    const handle = await launchApp(manifest, baseUrl, appHandlers(win), cacheKey);
    if (win.closed) return handle.destroy(); // closed while the app was loading: do not leave its frame running
    win.handle = handle;
    settleGraphics(appWins.values(), S.focusedId); // a graphics app that has just opened takes the turn to draw
  } catch (e) {
    if (win.closed) return;
    failed(t("win.openfail"), String(e));
  }
};
