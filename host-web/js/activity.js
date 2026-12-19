// What the owner is told: the activity feed, the notification inbox behind the bell, and the tab title and icon that say something is waiting.
// Part of the shell presentation; split out of app.js verbatim (AUDIT.md Phase 6).
import { t } from "./i18n.js";
import { S } from "./state.js";
import { api } from "./api.js";
import { afterActivityChange } from "./chat.js";
import { $, el, toast } from "./dom.js";
import { openAppById } from "./tasks-ui.js";

// ---------- activity feed (what the OS has been doing) ----------
export const ACT_ICON = {
  task: "🔁",
  notify: "🔔",
  build: "🔧",
  heal: "🩹",
  rename: "✏️",
  delete: "🗑️",
  improve: "✨",
  review: "🔎",
  declutter: "🧹",
  backup: "💾",
  file: "📄",
  upload: "📎",
  sched: "⏰",
};

export const timeAgo = (iso) => {
  const s = Math.max(0, (Date.now() - Date.parse(iso)) / 1000);
  if (s < 60) return t("ago.now");
  if (s < 3600) return t("ago.min", { n: Math.floor(s / 60) });
  if (s < 86400) return t("ago.hour", { n: Math.floor(s / 3600) });
  return t("ago.day", { n: Math.floor(s / 86400) });
};

/** One feed line as text: its icon, its words, and a count when the same line came several times in a row. */
export const actLine = (it) => `${ACT_ICON[it.kind] || "•"} ${it.text}${it.n > 1 ? ` ×${it.n}` : ""}`;

export const renderActivity = () => {
  const latest = S.activity[0];
  $("#activity-latest").textContent = latest ? latest.text : "—";
  $("#activity-chip").classList.toggle("quiet", !latest);
  const list = $("#activity-list");
  if (!list || $("#activity-panel").hidden) return;
  list.replaceChildren();
  if (!S.activity.length) {
    list.append(el("div", "ap-empty", t("act.empty")));
    return;
  }
  for (const it of S.activity.slice(0, 100)) {
    const row = el("div", "act-row");
    row.append(el("span", "act-when", timeAgo(it.ts)), el("span", "act-text", actLine(it)));
    list.append(row);
  }
};

export const pushActivity = (item) => {
  // The orchestrator sends a repeated line again with a higher count: it replaces the entry it repeats.
  const top = S.activity[0];
  if (top && item.n > 1 && top.kind === item.kind && top.text === item.text) S.activity[0] = item;
  else S.activity.unshift(item);
  if (S.activity.length > 200) S.activity.pop();
  renderActivity();
  afterActivityChange();
};

export const toggleActivity = () => {
  const p = $("#activity-panel");
  p.hidden = !p.hidden;
  renderActivity();
};

export const closeActivity = () => {
  $("#activity-panel").hidden = true;
};

// ---- Notification inbox (top bar bell). The orchestrator keeps the list (one for all devices): what an app
// or the OS told the owner stays here, unread until they have opened the box, long after the toast is gone.
const notifUnread = () => S.notifs.filter((n) => !n.read).length;

// ── The browser tab says when something waits: "(2) <title>" and a dot on the tab's icon, counting unread
// notifications plus the messages that arrived in the chat while this page was not on screen. There is no
// native badge for a TAB; an installed OS (PWA) also gets the real badge on its dock/taskbar icon.
const BASE_TITLE = document.title;

const iconLink = () => document.querySelector('link[rel="icon"]');

const dottedIcon = () =>
  new Promise((resolve) => {
    const img = new Image();
    img.onload = () => {
      try {
        const c = document.createElement("canvas");
        c.width = c.height = 64;
        const g = c.getContext("2d");
        g.drawImage(img, 0, 0, 64, 64);
        g.beginPath();
        g.arc(48, 16, 14, 0, Math.PI * 2);
        g.fillStyle = "#ff4d4f";
        g.fill();
        g.lineWidth = 4;
        g.strokeStyle = "#ffffff";
        g.stroke();
        resolve(c.toDataURL("image/png"));
      } catch {
        resolve(null);
      }
    };
    img.onerror = () => resolve(null);
    img.src = new URL("../icons/icon-192.png", import.meta.url).href; // the PNG icon: an .ico does not always decode into a canvas
  });

export const renderAttention = async () => {
  const n = S.notifs.filter((x) => !x.read).length + S.chatUnseen;
  document.title = n ? `(${n > 99 ? "99+" : n}) ${BASE_TITLE}` : BASE_TITLE;
  const link = /** @type {any} */ (iconLink());
  if (link) {
    if (S.iconPlain == null) S.iconPlain = link.href;
    if (n && S.iconDotted == null) S.iconDotted = (await dottedIcon()) || "";
    const want = n && S.iconDotted ? S.iconDotted : S.iconPlain;
    if (link.href !== want) link.href = want;
  }
  try {
    if (n && navigator.setAppBadge) navigator.setAppBadge(n);
    else if (!n && navigator.clearAppBadge) navigator.clearAppBadge();
  } catch {
    /* best effort: the browser may refuse this, and nothing depends on it */
  }
};

// Tell the orchestrator whether the owner is looking at this page: while they are, a chat message is not
// also sent to their devices.
export const PAGE_ID = Math.random().toString(36).slice(2, 12);

export const sayPresence = () => {
  try {
    api("/presence", { id: PAGE_ID, visible: !document.hidden }).catch(() => {});
  } catch {
    /* the orchestrator is unreachable or refused: what is on screen stays as it is */
  }
};

// The bell: a dot when something is unread (no count), and the start of the newest notification beside it.
const renderNotifBadge = () => {
  renderAttention();
  const dot = $("#notif-dot");
  if (!dot) return;
  const unread = notifUnread() > 0,
    latest = S.notifs[0];
  dot.hidden = !unread;
  $("#notif-latest").textContent = latest ? latest.title : "";
  $("#notif-btn").classList.toggle("has-unread", unread);
  $("#notif-btn").classList.toggle("empty", !latest);
};

export const renderNotifs = () => {
  renderNotifBadge();
  const list = $("#notif-list");
  if (!list || $("#notif-panel").hidden) return;
  list.replaceChildren();
  $("#notif-readall").hidden = !S.notifs.length;
  if (!S.notifs.length) {
    list.append(el("div", "ap-empty", t("notif.empty")));
    return;
  }
  for (const n of S.notifs.slice(0, 100)) {
    const row = el("button", "notif-row" + (!n.read || S.notifFresh.has(n.id) ? " unread" : ""));
    row.type = "button";
    row.dataset.id = n.id;
    const main = el("div", "notif-main");
    main.append(el("div", "notif-title", n.title));
    if (n.body) main.append(el("div", "notif-body", n.body));
    row.append(el("i", "notif-dot"), main, el("span", "act-when", timeAgo(n.ts)));
    row.onclick = () => {
      closeNotifs();
      if (n.app) openAppById(n.app);
    };
    list.append(row);
  }
};

export const loadNotifs = async () => {
  try {
    const r = await api("/notifications");
    if (r && r.ok) {
      S.notifs = r.items || [];
      renderNotifs();
    }
  } catch {
    /* the orchestrator is unreachable or refused: what is on screen stays as it is */
  }
};

export const markNotifsRead = async () => {
  if (!notifUnread()) return;
  for (const n of S.notifs) n.read = true;
  renderNotifBadge();
  try {
    await api("/notifications/read", {});
  } catch (e) {
    console.warn("[shell] could not mark the notifications as read", e);
  }
};

export const closeNotifs = () => {
  const p = $("#notif-panel");
  if (p && !p.hidden) {
    p.hidden = true;
    S.notifFresh = new Set();
  }
};

// Opening the box IS reading it: the count clears, and what was new keeps its mark until the box closes.
export const toggleNotifs = () => {
  const p = $("#notif-panel");
  if (!p.hidden) return closeNotifs();
  closeActivity();
  S.notifFresh = new Set(S.notifs.filter((n) => !n.read).map((n) => n.id));
  p.hidden = false;
  renderNotifs();
  markNotifsRead();
};

/** An app on screen raised a notification: the orchestrator keeps it (and applies the owner's switch for
 *  that app); the toast comes back with the stream. Orchestrator unreachable → at least show it. */
export const hAppNotify = async (manifest, m) => {
  try {
    await api("/notify/app", { app_id: manifest.id, title: m.title, body: m.body });
  } catch {
    toast(m.title, m.body);
  }
};
