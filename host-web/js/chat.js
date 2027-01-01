// The chat with the master: the thread, sending, the build-progress and app-ready cards, the panel chrome, and resizing the panel.
// Part of the shell presentation; split out of app.js verbatim (AUDIT.md Phase 6).
import { safeLink } from "./safe-url.js";
import { I18N, t } from "./i18n.js";
import { glyph } from "./icons.js";
import { missingDesigns, anySince } from "./reconcile.js";
import { S } from "./state.js";
import { actLine, timeAgo } from "./activity.js";
import { api } from "./api.js";
import { findInstalled } from "./app-sheet.js";
import { activeSkinId, showSkinChoices } from "./app.js";
import {
  approvalCard,
  connectorCard,
  connectorToolsCard,
  browseCard,
  secretsCard,
  serviceApprovalCard,
  showFileCard,
  surfacePending,
} from "./cards.js";
import { designWins, isPhone, relayout } from "./design-pane.js";
import { $, copyText, el, renderMarkdown, toast } from "./dom.js";
import { CHAT_MIN, chatBox, dockAt, dockOf, dockedSize, floatOf, floatRect, mergeChat } from "./chat-place.js";
import { edgeResize, resizedBox } from "./edge-resize.js";
import { clearPending, openFiles, uploadFile } from "./files-ui.js";
import { IC, lineIcon } from "./settings.js";
import { openApp } from "./share-dnd.js";
import { shellCommit } from "./shell-state.js";
import { contextCard, deleteCard, restoreCard, taskCard } from "./tasks-ui.js";
import { force } from "./widgets.js";
import { appWins, ctxAppId, openWindows, windowAction } from "./windows.js";

// ---------- Máy (chat) ----------
// Small bubble timestamp: HH:MM for today, else "DD/MM HH:MM". `ts` is an ISO/ms from history; omit
// for a live bubble (uses now).
export const fmtTs = (ts) => {
  const d = ts ? new Date(ts) : new Date();
  if (isNaN(d.getTime())) return "";
  const hm = d.toLocaleTimeString(t("locale"), { hour: "2-digit", minute: "2-digit" });
  const sameDay = d.toDateString() === new Date().toDateString();
  return sameDay ? hm : `${String(d.getDate()).padStart(2, "0")}/${String(d.getMonth() + 1).padStart(2, "0")} ${hm}`;
};

// Attachment row under a chat bubble: image files as small thumbnails, others as a 📎 chip.
// `files` = [{ name, mime, src }] — src is an object URL (live send) or a /file/blob/<id> URL (history).
const attachRow = (files) => {
  const row = el("div", "chat-attach");
  for (const f of files || []) {
    if (/^image\//.test(f.mime || "") && f.src) {
      const img = el("img", "chat-thumb");
      img.src = f.src;
      img.alt = f.name || "";
      img.title = f.name || "";
      img.loading = "lazy";
      row.append(img);
    } else {
      row.append(el("span", "chat-file", "📎 " + (f.name || "file")));
    }
  }
  return row;
};

/** An answer with substance gets the action row; a one-line "on it" does not (a row under every line is noise). */
const worthActions = (text) => !!text && (text.length > 90 || text.includes("\n"));

/** The row of quiet actions under an answer: copy it, or ask the same thing again. */
const turnActions = (turn, text) => {
  const row = el("div", "turn-acts");
  const mk = (icon, key, fn) => {
    const b = el("button", "turn-act");
    b.type = "button";
    b.title = t(key);
    b.setAttribute("aria-label", t(key));
    b.append(lineIcon(icon));
    b.onclick = () => fn(b);
    row.append(b);
    return b;
  };
  mk(IC.copy, "chat.copy", async (b) => {
    if (await copyText(text)) {
      b.replaceChildren(lineIcon(IC.check));
      setTimeout(() => b.replaceChildren(lineIcon(IC.copy)), 1400);
    } else toast(t("common.error"));
  });
  // Ask again = send the owner's message this answer replied to, once more.
  mk(IC.redo, "chat.redo", () => {
    let n = turn.previousElementSibling;
    while (n && !(n.classList.contains("user") && n.dataset.raw)) n = n.previousElementSibling;
    if (n) onSay(n.dataset.raw);
  });
  return row;
};

export const bubble = (role, text, ts, files) => {
  const b = el("div", "turn " + role);
  if (role === "os") b.append(el("div", "turn-who", t("may.title"))); // kept for skins and search; the frame itself does not show it
  if (role === "user" && text) b.dataset.raw = text;
  const body = el("div", "b" + (role === "os" ? " os-text" : "")); // os-text = no bubble chrome (flat)
  if (text) body.append(renderMarkdown(text)); // safe markdown (bold/italic/code/list/quote + copy)
  if (files && files.length) body.append(attachRow(files));
  b.append(body);
  if (role === "os" && worthActions(text)) b.append(turnActions(b, text));
  const when = fmtTs(ts);
  if (when) b.append(el("div", "ts", when));
  $("#may-thread").append(b);
  $("#may-thread").scrollTop = $("#may-thread").scrollHeight;
  return b;
};

export const sysLine = (text, kind = "") => {
  const b = el("div", "turn os");
  b.append(el("div", "b sys " + kind, text));
  $("#may-thread").append(b);
  $("#may-thread").scrollTop = $("#may-thread").scrollHeight;
  return b;
};

// A "scroll to latest" button that appears when the chat thread is scrolled up away from the bottom.
export const setupScrollEnd = () => {
  const thread = $("#may-thread");
  if (!thread || thread._scrollEndWired) return;
  thread._scrollEndWired = true;
  const btn = el("button", "scroll-end-btn");
  btn.append(glyph("down"));
  btn.type = "button";
  btn.dataset.i18nTitle = "chat.toend";
  btn.title = t("chat.toend");
  btn.hidden = true;
  btn.addEventListener("click", () => thread.scrollTo({ top: thread.scrollHeight, behavior: "smooth" }));
  ($("#may") || thread).append(btn);
  const update = () => {
    btn.hidden = thread.scrollHeight - thread.scrollTop - thread.clientHeight < 120;
  };
  thread.addEventListener("scroll", update, { passive: true });
  update();
};

// A persistent chat card for a ready design draft — the master "delivers" the design here, and because
// it's an utterance (design_id on it) it survives reload: loadHistory re-renders this card. Click to reopen.
// In-progress design card (shown while the master mocks a design; replaced by the real design card on
// design-ready). Client-only: uses the design_app action's name from the /say plan. Transient (not persisted).
// A design has no limit on its whole time (the orchestrator stops one that goes silent), and its card is
// removed when it is ready or has failed (the events design-update, design-ready, design-failed). This is only
// for a card whose end was never heard of (the event was sent while the device was away): an hour on, it is stale.
const DESIGN_PROGRESS_MAX_MS = 60 * 60 * 1000;

const startDesignProgressCard = (name) => {
  clearDesignProgressCard();
  S.designProgressSince = Date.now() - 5000; // small allowance for clock skew against the server's timestamps
  // Self-heal: the design-ready event is one SSE message with no replay. If it is lost while the socket
  // stays "up" (or the tab slept), nothing would ever replace this card — so poll the stored history.
  S.designProgressIv = setInterval(() => {
    if (!S.designProgressEl || !S.designProgressEl.isConnected) return clearDesignProgressCard();
    if (Date.now() - S.designProgressSince > DESIGN_PROGRESS_MAX_MS) return clearDesignProgressCard();
    syncDesignCards();
  }, 15000);
  const wrap = el("div", "turn os");
  const card = el("div", "b card-action build-card");
  const head = el("div", "build-head");
  head.append(el("span", "build-title", t("dz.busy", { name: name || "app" })));
  card.append(head, el("div", "build-sub", t("dz.busy.sub")));
  const bar = el("div", "build-bar");
  bar.append(el("div", "build-bar-fill"));
  card.append(bar);
  wrap.append(card);
  $("#may-thread").append(wrap);
  $("#may-thread").scrollTop = $("#may-thread").scrollHeight;
  S.designProgressEl = wrap;
};

export const clearDesignProgressCard = () => {
  clearInterval(S.designProgressIv);
  S.designProgressIv = null;
  if (S.designProgressEl) {
    if (S.designProgressEl.isConnected) S.designProgressEl.remove();
    S.designProgressEl = null;
  }
};

const designCardShown = (id) => [...$("#may-thread").querySelectorAll("[data-design-id]")].some((n) => n.dataset.designId === id);

// Add the card of any design the stored history has but the thread doesn't (its live event was missed).
export const syncDesignCards = async () => {
  let items;
  try {
    const r = await api("/shell/history");
    if (!r || !r.ok) return;
    items = r.items;
  } catch {
    return;
  }
  const missing = missingDesigns(items, designCardShown);
  for (const d of missing) designCard(d.id, d.name, d.ts);
  if (S.designProgressEl && anySince(missing, S.designProgressSince)) clearDesignProgressCard();
};

/**
 * A thing the assistant made, as one row in the chat: a small picture, what it is, and a button that opens it.
 * @param {{cls:string, thumb:"screens"|"app", title:string, sub:string, open:string, onOpen:Function}} a
 * @returns {HTMLElement}
 */
const artifactCard = ({ cls, thumb, title, sub, open, onOpen }) => {
  const card = el("div", "b art-card " + cls);
  const th = el("div", "art-thumb " + thumb);
  if (thumb === "screens") th.append(el("i"), el("i", "on"), el("i"));
  else th.append(lineIcon(IC.check));
  const txt = el("div", "art-txt");
  txt.append(el("div", "a-title", title), el("div", "a-body", sub));
  const btn = el("button", "art-open", open);
  btn.type = "button";
  btn.onclick = onOpen;
  card.append(th, txt, btn);
  return card;
};

export const designCard = (id, name, ts) => {
  // Reuse the shell's styled card + button (NOT the DS classes — those only exist inside app iframes,
  // which is why the button looked bare/phèn before).
  if (designCardShown(id)) return null; // the live event and a re-sync can both report the same design
  const wrap = el("div", "turn os");
  wrap.dataset.designId = id;
  wrap.append(
    artifactCard({
      cls: "design-card",
      thumb: "screens",
      title: t("dz.card", { name: name || "app" }),
      sub: t("dz.card.body"),
      open: t("dz.card.open"),
      onOpen: () => /** @type {any} */ (window).__openDesignById(id),
    }),
  );
  const when = fmtTs(ts);
  if (when) wrap.append(el("div", "ts", when));
  $("#may-thread").append(wrap);
  $("#may-thread").scrollTop = $("#may-thread").scrollHeight;
  return wrap;
};

// Research source cards — a row of cards under a research answer (web lookup). Persisted on the OS utterance
// (data.sources), so loadHistory re-renders them. External favicons can't load (iframe/CSP), so each card uses
// a letter badge of its domain (like the mockup). Click opens the source in a new tab.
const domainOf = (url) => {
  try {
    return new URL(url).hostname.replace(/^www\./, "");
  } catch {
    return String(url || "");
  }
};

// A web-research answer: "🔍 Đã tìm N nguồn · Xs" header → the answer → a ROW of source cards (3 across).
export const renderResearch = (text, sources, secs, ts) => {
  const turn = el("div", "turn os");
  turn.append(el("div", "turn-who", t("may.title")));
  const h = el("button", "research-head work-line");
  h.type = "button";
  h.setAttribute("aria-expanded", "true");
  h.append(
    lineIcon(IC.search),
    el("span", null, t("rs.found", { n: sources.length }) + (secs ? t("rs.secs", { s: secs }) : "")),
    lineIcon(IC.chevron, "work-chev"),
  );
  turn.append(h);
  const body = el("div", "b os-text");
  body.append(renderMarkdown(text));
  turn.append(body);
  if (worthActions(text)) turn.append(turnActions(turn, text));
  const when = fmtTs(ts);
  if (when) turn.append(el("div", "ts", when));
  $("#may-thread").append(turn);
  const wrap = el("div", "turn os sources-turn");
  h.onclick = () => {
    const open = wrap.style.display === "none";
    wrap.style.display = open ? "" : "none";
    h.setAttribute("aria-expanded", String(open));
  };
  const row = el("div", "sources-row");
  for (const s of sources.slice(0, 3)) {
    const dom = domainOf(s.url);
    const card = el("a", "source-card");
    // The address came from a web search through a model: only a real http(s) link becomes clickable.
    if (safeLink(s.url)) card.href = safeLink(s.url);
    card.target = "_blank";
    card.rel = "noopener noreferrer";
    card.title = s.title || dom;
    const domrow = el("div", "source-domrow");
    domrow.append(el("span", "source-badge", (dom[0] || "?").toUpperCase()), el("span", "source-dom", dom));
    card.append(domrow, el("div", "source-title", s.title || dom));
    row.append(card);
  }
  wrap.append(row);
  $("#may-thread").append(wrap);
  $("#may-thread").scrollTop = $("#may-thread").scrollHeight;
};

// ---------- build progress card + app-ready card (from the chat-frame mockup) ----------
// A rich card for an in-progress build: a live timer + a GROWING phase checklist driven by the real `progress`
// SSE events (prior phase → ✓, current → ◐). Honest to what the builder actually does (variable critic rounds),
// not a faked fixed checklist. One active build card at a time (like the old single progressLine).
/** The label of a build phase from the table (`group` = "phase" for the card, "prog" for the one-line fallback); an unknown phase shows as-is. */
export const phaseLabel = (group, phase) => (`${group}.${phase}` in I18N ? t(`${group}.${phase}`) : phase);

const fmtDur = (ms) => {
  const s = Math.max(0, Math.round(ms / 1000));
  return s < 60 ? `${s}s` : t("dur.min", { m: Math.floor(s / 60), s: String(s % 60).padStart(2, "0") });
};

/** A build that is not an app's: the OS names it with "@" (a skin is "@skin"), which no app id has. */
const isOsJob = (id) => typeof id === "string" && id.startsWith("@");

const startBuildCard = (name, appId) => {
  if (S.buildCard && S.buildCard.wrap.isConnected) {
    clearInterval(S.buildCard.timerIv);
    clearInterval(S.buildCard.reconcileIv);
    S.buildCard.wrap.remove();
  }
  const wrap = el("div", "turn os");
  const card = el("div", "b card-action build-card");
  const head = el("div", "build-head");
  head.append(el("span", "build-title", t("build.busy", { name: name || appId || "app" })));
  const timer = el("span", "build-timer", "0s");
  head.append(timer);
  // Stop this build: nothing is installed, the version in use stays (server: POST /build/cancel).
  // Not for a build that is not an app's (a skin, "@skin"): there is nothing to cancel it with.
  if (appId && !isOsJob(appId)) {
    const stop = el("button", "build-cancel", t("common.cancel"));
    stop.type = "button";
    stop.onclick = async () => {
      stop.disabled = true;
      try {
        const r = await api("/build/cancel", { id: appId });
        if (r && r.status === "cancelled") clearBuildCard();
        else stop.disabled = false;
      } catch {
        stop.disabled = false;
      }
    };
    head.append(stop);
  }
  card.append(head, el("div", "build-sub", t("build.sub")));
  const phases = el("div", "build-phases");
  card.append(phases);
  const bar = el("div", "build-bar");
  bar.append(el("div", "build-bar-fill"));
  card.append(bar);
  wrap.append(card);
  $("#may-thread").append(wrap);
  $("#may-thread").scrollTop = $("#may-thread").scrollHeight;
  const startTs = Date.now();
  const timerIv = setInterval(() => {
    if (!wrap.isConnected) return clearInterval(timerIv);
    timer.textContent = fmtDur(Date.now() - startTs);
  }, 1000);
  // Self-heal an orphaned card: reconnect-reconcile only fires on an SSE drop, so a done-event missed while
  // the socket stayed up (a direct DB status change, a single lost message) would count up forever. Poll
  // /building directly; reconcileBuildCard clears the card the moment our app is no longer building.
  const reconcileIv = setInterval(() => {
    if (!wrap.isConnected) return clearInterval(reconcileIv);
    reconcileBuildCard();
  }, 20000);
  S.buildCard = { wrap, phases, startTs, timerIv, reconcileIv, name: name || appId, appId, critic: false, lastRow: null };
  setMayStatus();
  return S.buildCard;
};

export const buildCardPhase = (phase, round, total) => {
  if (!S.buildCard || !S.buildCard.wrap.isConnected) return false;
  if (phase === "critiquing" || phase === "approved-by-critic") S.buildCard.critic = true;
  const label = phaseLabel("phase", phase) + (round != null ? t("build.round", { round, total }) : "");
  if (S.buildCard.lastRow) {
    S.buildCard.lastRow.querySelector(".build-ic").textContent = "✓";
    S.buildCard.lastRow.classList.remove("active");
    S.buildCard.lastRow.classList.add("done");
  }
  const row = el("div", "build-phase active");
  row.append(el("span", "build-ic", "◐"), el("span", "build-ph-txt", label));
  S.buildCard.phases.append(row);
  S.buildCard.lastRow = row;
  // Keep the card compact: cap the rendered rows (a long/floundering build emits 100+) and keep the
  // fixed-height list scrolled to the newest instead of growing the card down the whole thread.
  while (S.buildCard.phases.children.length > 40) S.buildCard.phases.firstChild.remove();
  S.buildCard.phases.scrollTop = S.buildCard.phases.scrollHeight;
  return true;
};

/** Drop the card of a build that is not an app's, when the OS says that build is over. */
export const clearOsJobCard = (id) => {
  if (S.buildCard && S.buildCard.appId === id) clearBuildCard();
};

export const clearBuildCard = () => {
  if (S.buildCard) {
    clearInterval(S.buildCard.timerIv);
    clearInterval(S.buildCard.reconcileIv);
    if (S.buildCard.wrap.isConnected) S.buildCard.wrap.remove();
    S.buildCard = null;
    setMayStatus();
  }
};

// Reconnect reconcile: a build that FINISHED while the SSE was down (e.g. an orchestrator restart) left its
// "đang dựng" card orphaned — the job-done/job-result events were lost (SSE has no replay). On reconnect, ask
// the server who is still building; if OUR card's app isn't in that list, the build is over → clear the card,
// toast, and reload the app if it's open (its version may have bumped). Can't reach the server → leave the card.
export const reconcileBuildCard = async () => {
  if (!S.buildCard || !S.buildCard.wrap.isConnected) return;
  let building;
  try {
    const r = await api("/building");
    building = (r && r.building) || [];
  } catch {
    return;
  }
  if (building.includes(S.buildCard.appId)) return; // genuinely still building → keep the card
  const name = S.buildCard.name,
    appId = S.buildCard.appId;
  clearBuildCard();
  // A skin build that ended: its own card (to preview and approve) or the assistant's line says how. "Done"
  // here was said of a skin twenty seconds after its build began, because no list named it (issue #101).
  if (isOsJob(appId)) return;
  // The build may have ended WAITING FOR APPROVAL, not installed: show that card (its live event was the
  // thing that got lost), and only call it done when nothing is waiting for this app.
  let waiting = false;
  try {
    const r = await api("/pending");
    waiting = ((r && r.pending) || []).some((p) => (p.spec?.id || p.name) === appId);
  } catch {
    /* the orchestrator is unreachable or refused: what is on screen stays as it is */
  }
  await surfacePending();
  if (waiting) return;
  toast(t("build.done"), name);
  try {
    const m = await findInstalled(appId);
    if (m && appWins.has(appId)) openApp(m, `${m.version}-${Date.now()}`);
  } catch {
    /* the orchestrator is unreachable or refused: what is on screen stays as it is */
  }
};

// On build-done: replace the in-progress card with a "ready" card (name · duration · verified) + Mở tile.
// (Diff chips +/− and "Hoàn tác về v1" need a build changelog + version-revert on the server — a later piece.)
export const appReadyCard = (appId, name) => {
  const secs = S.buildCard ? fmtDur(Date.now() - S.buildCard.startTs) : "";
  const critic = !!(S.buildCard && S.buildCard.critic);
  clearBuildCard();
  const wrap = el("div", "turn os");
  wrap.append(
    artifactCard({
      cls: "ready-card",
      thumb: "app",
      title: t("ready.title", { name: name || appId }),
      sub: (secs ? t("ready.built", { secs }) : t("ready.updated")) + (critic ? t("ready.checked") : ""),
      open: t("ready.open"),
      onOpen: async () => {
        const m = await findInstalled(appId);
        if (m) openApp(m, `ready-${Date.now()}`);
      },
    }),
  );
  $("#may-thread").append(wrap);
  $("#may-thread").scrollTop = $("#may-thread").scrollHeight;
};

// How long, after a turn's request was cut, the shell goes on asking for its answer.
const ANSWER_WAIT_MS = 10 * 60 * 1000;
// …and how long it does so, with the page on screen, without ONE of its questions being answered. Then the
// orchestrator is not there (it is off, or the phone has left the network) and the owner is told at once:
// before this limit the shell said "asking for the answer again" for ten minutes to an orchestrator that was
// down, where it used to say so in a second.
const ANSWER_SILENCE_MS = 25 * 1000;

/** An id for one turn: what its answer is kept under on the orchestrator (http/say-results.ts). */
const turnId = () => {
  try {
    return crypto.randomUUID();
  } catch {
    return Array.from({ length: 4 }, () => Math.random().toString(36).slice(2, 10)).join(""); // a page that is not https
  }
};

/**
 * The request of a turn was cut while it waited (a phone that left the browser cuts it at once; so does a
 * dropped connection). The message may well have arrived and the assistant may be at work: ask for the answer
 * by the turn's id, instead of telling the owner the assistant could not be reached (which used to be said
 * while their build was starting).
 *
 * It goes on only while the orchestrator says the turn is running. Anything else ends it: the answer; an
 * orchestrator that does not know the turn, or does not know the question (an older one, not restarted yet,
 * answers "not found"); and no answer at all for ANSWER_SILENCE_MS with the page on screen.
 * @param {string} rid
 * @param {HTMLElement} line the "thinking" line, which says what is going on meanwhile
 * @param {{silenceMs?: number, waitMs?: number}} [limits] for a test
 * @returns {Promise<any|null>} the answer, or null: the message never arrived, or nothing came in time
 */
export const answerAfterCut = async (rid, line, { silenceMs = ANSWER_SILENCE_MS, waitMs = ANSWER_WAIT_MS } = {}) => {
  const until = Date.now() + waitMs;
  let reached = false;
  let silent = 0; // time on screen since the last question that was answered
  while (Date.now() < until) {
    // Nothing is asked while the page is not on screen: the browser would cut that request too.
    if (document.hidden) await new Promise((res) => document.addEventListener("visibilitychange", res, { once: true }));
    const asked = Date.now();
    let r = null;
    try {
      // A question that is not answered in a few seconds counts as not answered: a connection that fails
      // slowly must not hold the owner for the minutes a call is otherwise given.
      r = await Promise.race([
        api("/say/result", { rid }),
        new Promise((_res, rej) => setTimeout(() => rej(new Error("no answer")), 8000)),
      ]);
    } catch {
      /* no connection: counted as silence below */
    }
    if (r && r.status === "done") return r.result;
    if (r && r.status !== "pending") return null; // the turn is not known, or the question is not: nothing to wait for
    if (r) {
      silent = 0;
      if (!reached) {
        reached = true;
        line.textContent = t("chat.waiting"); // it did arrive: the assistant is at work
      }
    }
    const pause = reached ? 1500 : 2500;
    await new Promise((res) => setTimeout(res, pause));
    if (!r && !document.hidden) {
      silent += Date.now() - asked;
      if (silent >= silenceMs) return null; // nobody is answering
    }
  }
  return null;
};

/**
 * Send a message to the assistant.
 * @param {string} text
 * @param {{files?: boolean}} [opts] `files: false`: the files waiting in the composer are NOT sent with it and
 *   stay there. For a message sent from somewhere the composer is not on screen (the chat button's bubble):
 *   a file attached earlier went out with words that had nothing to do with it, unseen.
 */
export const onSay = async (text, { files: withFiles = true } = {}) => {
  const waitingFiles = withFiles ? S.pendingFiles.length : 0;
  if (!text.trim() && !waitingFiles) return;
  S.progressLine = null; // new turn → next build progress gets its own collapsed line
  let fileRefs = [];
  if (waitingFiles) {
    const files = S.pendingFiles;
    // show the attachment inline: images as thumbnails (local object URL), others as a 📎 chip
    const atts = files.map((f) => ({
      name: f.name,
      mime: f.type || "",
      src: (f.type || "").startsWith("image/") ? URL.createObjectURL(f) : null,
    }));
    bubble("user", text.trim(), undefined, atts);
    clearPending();
    for (const f of files) {
      const up = await uploadFile(f);
      if (up.ok) fileRefs.push({ id: up.file_id, name: up.name, mime: up.mime });
      else sysLine(t("up.cant", { name: f.name, err: up.error || "" }), "error");
    }
    if (!fileRefs.length) return;
    // Just sent file(s) with no request → store only (as agreed), skip the master.
    if (!text.trim()) {
      sysLine(t("up.stored", { n: fileRefs.length }), "good");
      return;
    }
  } else {
    bubble("user", text);
  }
  const thinking = sysLine(t("chat.thinking"), "muted");
  const rid = turnId();
  let res;
  try {
    // If a design preview pane is focused/open, tell the master its draft id so feedback refines THAT
    // draft (not a new one). A design pane's id isn't a real app → don't send it as open_app.
    const DP = "__design__";
    const designFocused = typeof S.focusedId === "string" && S.focusedId.startsWith(DP);
    const designOpen = designFocused ? S.focusedId.slice(DP.length) : designWins.size ? [...designWins.keys()][designWins.size - 1] : null;
    res = await api("/say", {
      rid,
      text,
      open_app: designFocused ? null : ctxAppId(),
      windows: openWindows(), // what the assistant's manage_windows acts on (issue #135)
      design_open: designOpen,
      files: fileRefs,
      file: fileRefs[0] || null,
      skin: activeSkinId(),
    });
  } catch (e) {
    const line = /** @type {HTMLElement} */ (thinking.querySelector(".b") || thinking);
    line.textContent = t("chat.reconnecting");
    res = await answerAfterCut(rid, line);
    if (!res) {
      thinking.remove();
      sysLine(t("chat.unreachable", { err: e }), "error");
      return;
    }
  }
  thinking.remove();
  // The master's reply as an OS bubble (matches reload). Set lastReply so a late SSE "reply"
  // for the same text doesn't double-render it.
  if (res.reply && res.reply !== S.lastReply) {
    S.lastReply = res.reply;
    bubble("os", res.reply);
  }
  for (const r of res.results || []) await handleResult(r);
  // Show an in-progress card while a design mock is being generated (replaced by the design card on ready).
  const dz = (res.actions || []).find((a) => a.tool === "design_app");
  if (dz) startDesignProgressCard(dz.name);
};

export const handleResult = async (r) => {
  if (r.status === "shell") {
    /* shell-change SSE will refresh */
  } else if (r.status === "open_app") {
    const m = S.workspaces && (await findInstalled(r.app_id));
    if (m) openApp(m);
  } else if (r.status === "windows") {
    // The assistant asked for the app windows on this screen. Nothing to do (the app is not open here, no such
    // workspace, an action a phone has not) is said, so a "done" in the reply is not the last word.
    if (!windowAction(r.op, r.app_id, r.workspace)) sysLine(t("win.nothing"), "muted");
  } else if (r.status === "show_skins") {
    showSkinChoices();
  } else if (r.status === "open_files") {
    openFiles();
  } else if (r.status === "show_file") {
    showFileCard(r.file);
  } else if (r.status === "exists") {
    sysLine(t("res.exists", { name: r.name || r.app_id }), "muted");
    const m = await findInstalled(r.app_id);
    if (m) openApp(m);
  } else if (r.status === "queued" || r.status === "building") {
    startBuildCard(r.name, r.app_id || r.spec?.id); // rich card w/ live timer + phase checklist (replaces the bare line)
  } else if (r.status === "reviewing") {
    sysLine(t("res.reviewing", { app: r.app_id || "" }), "muted");
  } else if (r.status === "reading") {
    sysLine(t("res.reading", { name: r.name || t("common.file") }), "muted");
  } else if (r.status === "published") {
    toast(t("res.published"), r.spec?.id || "");
  } else if (r.status === "awaiting_approval") {
    (r.kind === "service" ? serviceApprovalCard : approvalCard)(r);
  } else if (r.status === "confirm_delete") {
    deleteCard(r);
  } else if (r.status === "confirm_restore") {
    restoreCard(r);
  } else if (r.status === "task_proposal") {
    if (r.task) taskCard(r.task, r.runCost);
  } else if (r.status === "context_proposal") {
    contextCard(r);
  } else if (r.status === "connector_proposal") {
    connectorCard(r);
  } else if (r.status === "connector_tools_proposal") {
    connectorToolsCard(r);
  } else if (r.status === "browse_proposal") {
    browseCard(r.run);
  } else if (r.status === "need_secrets") {
    secretsCard(r);
  } else if (r.status === "remembered") {
    sysLine(t("res.remembered", { text: r.text }), "good");
  } else if (r.status === "forgot") {
    sysLine(r.count ? t("res.forgot", { n: r.count }) : t("res.forgot.none"), r.count ? "good" : "muted");
  } else if (r.status === "renamed") {
    toast(t("res.renamed"), r.name);
  } else if (r.status === "cancelled") {
    // A build was stopped (cancel_build or the card's own button): drop its card. The chat line comes from the OS.
    const id = r.id || r.app_id;
    if (S.buildCard && (!id || S.buildCard.appId === id)) clearBuildCard();
  } else if (r.status === "failed") {
    clearBuildCard();
    sysLine(t("build.fail", { err: r.error || "" }), "error");
  }
};

// ---- Máy panel chrome (chat-frame mockup): status line + Hội thoại/Hoạt động tabs + conversation search ----
export const setMayStatus = () => {
  const s = $("#may-status");
  if (!s) return;
  s.dataset.i18n = S.buildCard ? "may.status.building" : "may.status.idle";
  s.textContent = t(s.dataset.i18n);
  s.classList.toggle("busy", !!S.buildCard);
}; // data-i18n: applyI18n re-translates it when the language arrives

const renderMayActivity = () => {
  const list = $("#may-activity");
  if (!list) return;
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

export const updateActBadge = () => {
  const b = $("#tab-act-n");
  if (!b) return;
  const n = S.activity.length;
  b.textContent = n > 99 ? "99+" : String(n);
  b.hidden = !n;
};

export const afterActivityChange = () => {
  updateActBadge();
  if (!$("#may-activity")?.hidden) renderMayActivity();
};

export const showMayTab = (which) => {
  const chat = which !== "act";
  // Use style.display, not the `hidden` attr: .may-thread has `display:flex` which overrides [hidden]'s display:none.
  const th = $("#may-thread"),
    ac = $("#may-activity");
  if (th) th.style.display = chat ? "" : "none";
  if (ac) {
    ac.hidden = false;
    ac.style.display = chat ? "none" : "block";
  } // explicit (its [hidden] attr would else win over "")
  $("#tab-chat")?.classList.toggle("active", chat);
  $("#tab-act")?.classList.toggle("active", !chat);
  if (!chat) renderMayActivity();
  else chatToEnd();
};

export const filterThread = (q) => {
  const needle = q.trim().toLowerCase();
  for (const turn of $("#may-thread").children)
    turn.style.display = !needle || (turn.textContent || "").toLowerCase().includes(needle) ? "" : "none";
};

export const toggleMaySearch = () => {
  const bar = $("#may-searchbar");
  if (!bar) return;
  const show = bar.hidden;
  bar.hidden = !show;
  const inp = $("#may-search-input");
  if (show) {
    showMayTab("chat");
    inp.value = "";
    inp.focus();
  } else filterThread("");
};

// ---------- boot ----------
// ---------- chat panel: where it is and how large (CORE feature; a skin draws its look, not its place) ----------
// The panel is docked on the right, on the left or along the bottom, or it floats (js/chat-place.js). The owner
// drags an edge to resize it and its head to move it; let go near an edge of the work area, it docks there.
// Place and size are settings of the OS (`dock`, `chat` on the shell entity), so they follow the owner to
// another device and the assistant can set them (set_chat_position). They used to be three fixed places and a
// size kept in one browser.
// "pai-may-size2" is that older, per-browser record: read once, as a start, when the OS holds no size yet.
const MAY_SIZE_KEY = "pai-may-size2";

const legacySize = () => {
  try {
    const v = JSON.parse(localStorage.getItem(MAY_SIZE_KEY) || "null");
    return v && typeof v === "object" ? { w: Number(v.w) || 0, h: Number(v.h) || 0 } : { w: 0, h: 0 };
  } catch {
    return { w: 0, h: 0 }; // storage is unavailable (private mode, quota): go on without it
  }
};

// A docked panel never takes more than this share of the window, whatever was stored or dragged.
const mayMaxW = () => dockedSize(Infinity, CHAT_MIN.width, window.innerWidth);
const mayMaxH = () => dockedSize(Infinity, CHAT_MIN.height, window.innerHeight);

/** The stored sizes of the panel (js/chat-place.js chatBox), with the older per-browser record as a start. */
const chatSizes = () => {
  const box = chatBox(S.shell.chat);
  const old = legacySize();
  return { ...box, width: box.width || old.w, height: box.height || old.h };
};

/** The place the panel is shown in (never "hidden": that is the panel put away). */
export const shownDock = () => dockOf(S.shell.dock === "hidden" ? S.shell.dockShown : S.shell.dock);

// Where the panel is and how large is written on #may by the OS alone. A look's code gets the panel's style
// through a guard that drops what would place or size it (a real look pinned the panel to a corner at one
// size from its own code, with !important, and wrote it again every time the OS laid the panel out: the
// handles were on screen and nothing could be dragged). Colours, borders and the rest pass through.
let coreWrites = false;
/** Run what the OS itself writes on the panel. */
const asCore = (fn) => {
  const was = coreWrites;
  coreWrites = true;
  try {
    return fn();
  } finally {
    coreWrites = was;
  }
};
const kebab = (k) => String(k).replace(/[A-Z]/g, (c) => "-" + c.toLowerCase());
/**
 * Hand out the panel's style through the guard from now on.
 * @param {HTMLElement} may
 */
const guardChatPlace = (may) => {
  const real = may.style;
  const placing = (name) => CHAT_FLOAT.includes(kebab(name).toLowerCase());
  const guarded = new Proxy(real, {
    get: (t, k) => {
      if (k === "setProperty") return (name, value, pri) => (coreWrites || !placing(name) ? t.setProperty(name, value, pri) : undefined);
      if (k === "removeProperty") return (name) => (coreWrites || !placing(name) ? t.removeProperty(name) : "");
      const v = Reflect.get(t, k, t);
      return typeof v === "function" ? v.bind(t) : v;
    },
    set: (t, k, v) => {
      if (coreWrites || (typeof k === "string" && k !== "cssText" && !placing(k))) Reflect.set(t, k, v, t);
      return true;
    },
  });
  Object.defineProperty(may, "style", { configurable: true, get: () => guarded });
};

export const applyMaySize = () => asCore(applyMaySizeNow);
const applyMaySizeNow = () => {
  const may = $("#may");
  if (!may) return;
  may.style.width = "";
  may.style.height = "";
  const s = chatSizes();
  // Clamped to the window as it is NOW, so a size chosen on a bigger window never pushes the stage out.
  const dock = dockOf(S.shell.dock);
  if (dock === "bottom") {
    if (s.height) force(may, { height: dockedSize(s.height, CHAT_MIN.height, window.innerHeight) + "px" });
  } else if (dock === "right" || dock === "left") {
    if (s.width) force(may, { width: dockedSize(s.width, CHAT_MIN.width, window.innerWidth) + "px" });
  }
};

/**
 * Keep a new place or size of the panel: on screen at once, and in the OS (every device, and the assistant,
 * see it there).
 * @param {{dock?: string, chat?: Object}} change
 */
const keepChatPlace = (change) => {
  // Only the sides that changed are sent: the orchestrator lays them over what it holds (shell/layout.ts), so
  // this device's copy of the other sides, which may be old, is never written back.
  const patch = { ...(change.dock ? { dock: change.dock } : {}), ...(change.chat ? { chat: change.chat } : {}) };
  S.shell = { ...S.shell, ...patch, chat: mergeChat(S.shell.chat, change.chat) };
  S.skin?.applyChrome?.();
  afterDockChange();
  if (S._shellId) shellCommit([{ kind: "patch", id: S._shellId, patch }]).catch(() => {});
};

/** The work area the panel lives in (the body under the top bar), as a box on screen. */
const workArea = () => /** @type {HTMLElement} */ ($("#ws")).getBoundingClientRect();
const onPhone = () => !!$("#os")?.classList.contains("phone");

export const setupMayResize = () => {
  const may = $("#may");
  if (!may || may.querySelector(".may-resize")) return;
  may.style.position = "relative";
  guardChatPlace(may);
  // Which edges can be dragged depends on the place: the one free edge of a docked panel (the left one docked
  // right, the right one docked left, the top one along the bottom), every edge and corner of a floating one.
  // The handles and the gesture are the ones a window and a tile have (js/edge-resize.js).
  /** @type {Record<string, import("./edge-resize.js").Edge[]>} */
  const FREE = { right: ["w"], left: ["e"], bottom: ["n"], float: ["n", "e", "s", "w", "ne", "nw", "se", "sw"] };
  let from = null,
    area = null;
  const { handles } = edgeResize(may, {
    edges: FREE.float,
    // A phone shows the chat over the whole screen: nothing to resize there.
    enabled: () => S.shell.dock !== "hidden" && !onPhone(),
    onStart: (edge) => {
      if (!FREE[dockOf(S.shell.dock)].includes(edge)) return false;
      const r = may.getBoundingClientRect();
      area = workArea();
      from = { left: r.left - area.left, top: r.top - area.top, width: r.width, height: r.height };
    },
    onMove: (edge, dx, dy) =>
      asCore(() => {
        const dock = dockOf(S.shell.dock);
        // Forced, like everything about the panel's place: a look's own "width: … !important" must not win.
        if (dock === "bottom") force(may, { height: dockedSize(from.height - dy, CHAT_MIN.height, window.innerHeight) + "px" });
        else if (dock === "right") force(may, { width: dockedSize(from.width - dx, CHAT_MIN.width, window.innerWidth) + "px" });
        else if (dock === "left") force(may, { width: dockedSize(from.width + dx, CHAT_MIN.width, window.innerWidth) + "px" });
        else {
          const box = resizedBox(from, edge, dx, dy, {
            width: area.width,
            height: area.height,
            minWidth: CHAT_MIN.floatWidth,
            minHeight: Math.max(CHAT_MIN.floatHeight, chatFixedHeight(may) + MIN_THREAD),
          });
          force(may, { left: box.left + "px", top: box.top + "px", width: box.width + "px", height: box.height + "px" });
        }
      }),
    onEnd: () => {
      const dock = dockOf(S.shell.dock);
      const r = may.getBoundingClientRect();
      if (dock === "bottom") keepChatPlace({ chat: { height: Math.round(r.height) } });
      else if (dock === "float")
        keepChatPlace({
          chat: {
            float: floatOf({ left: r.left - area.left, top: r.top - area.top, width: r.width, height: r.height }, area),
          },
        });
      else keepChatPlace({ chat: { width: Math.round(r.width) } });
    },
  });
  for (const h of handles) h.classList.add("may-resize");
  S._placeMayHandle = () => {
    const free = S.shell.dock === "hidden" ? [] : FREE[dockOf(S.shell.dock)];
    for (const h of handles) h.hidden = !free.includes(/** @type {import("./edge-resize.js").Edge} */ (h.dataset.edge));
  };
  S._placeMayHandle();
  setupMayMove(may);
};

// Move the panel by its head. A docked panel taken by the head comes off its edge and floats under the pointer;
// let go within a few pixels of the left, right or bottom edge of the work area, it docks there (the edge
// lights up while the pointer is over it); let go anywhere else, it floats where it was dropped. A press that
// does not travel is not a move, so the head's buttons and a tap on it work as before.
const MOVE_SLOP_PX = 6;
const setupMayMove = (may) => {
  const head = may.querySelector(".may-head");
  if (!head) return;
  head.addEventListener("pointerdown", (e) => {
    if (e.button > 0 || onPhone() || S.shell.dock === "hidden") return;
    if (e.target instanceof Element && e.target.closest("button, input, a, .edge-h")) return;
    const x0 = e.clientX,
      y0 = e.clientY,
      pointer = e.pointerId; // a second finger or another pointer has no part in this drag
    let moving = false,
      area = null,
      box = null, // the floating box being dragged, in the work area
      grab = null, // where in the box the pointer holds it
      shield = null;
    const hint = (dock) => {
      const os = $("#os");
      for (const d of ["left", "right", "bottom"]) os?.classList.toggle("chat-dock-" + d, dock === d);
    };
    const begin = (ev) => {
      area = workArea();
      const r = may.getBoundingClientRect();
      const sizes = chatSizes();
      // A docked panel does not float at the size of its column or strip: at the size it last floated at.
      const floating = dockOf(S.shell.dock) === "float";
      const size = floating ? { width: r.width, height: r.height } : floatRect(sizes.float, area, chatFixedHeight(may) + MIN_THREAD);
      const fx = Math.max(0.1, Math.min(0.9, (ev.clientX - r.left) / Math.max(1, r.width)));
      // A floating panel is held exactly where it was taken (from the press, not from where the pointer is
      // six pixels later: it jumped by that much). One that comes off an edge changes size, so it is held at
      // the same share of its width, near its top.
      grab = floating
        ? { x: Math.round(x0 - r.left), y: Math.round(y0 - r.top) }
        : { x: Math.round(size.width * fx), y: Math.min(24, Math.max(8, ev.clientY - r.top)) };
      box = { left: 0, top: 0, width: Math.round(size.width), height: Math.round(size.height) };
      try {
        head.setPointerCapture(pointer); // the drag keeps its pointer when it leaves the window
      } catch {
        /* a pointer that is already gone: the listeners on the document still follow it */
      }
      shield = el("div", "drag-shield"); // over everything, so an app's frame does not swallow the movement
      shield.style.cursor = "grabbing";
      document.body.append(shield);
      moving = true;
      if (dockOf(S.shell.dock) !== "float") {
        S.shell = { ...S.shell, dock: "float" };
        S.skin?.applyChrome?.();
        afterDockChange();
      }
      may.classList.add("moving");
    };
    const move = (ev) => {
      if (ev.pointerId !== pointer) return;
      if (!moving) {
        if (Math.hypot(ev.clientX - x0, ev.clientY - y0) < MOVE_SLOP_PX) return;
        begin(ev);
      }
      ev.preventDefault();
      box.left = Math.max(0, Math.min(area.width - box.width, ev.clientX - area.left - grab.x));
      box.top = Math.max(0, Math.min(area.height - box.height, ev.clientY - area.top - grab.y));
      asCore(() => force(may, { left: box.left + "px", top: box.top + "px", width: box.width + "px", height: box.height + "px" }));
      const to = dockAt(ev.clientX - area.left, ev.clientY - area.top, area);
      hint(to === "float" ? "" : to);
    };
    const end = (ev) => {
      if (ev.pointerId !== pointer) return;
      document.removeEventListener("pointermove", move, true);
      document.removeEventListener("pointerup", end, true);
      document.removeEventListener("pointercancel", end, true);
      if (!moving) return;
      shield?.remove();
      may.classList.remove("moving");
      hint("");
      const to = ev.type === "pointercancel" ? "float" : dockAt(ev.clientX - area.left, ev.clientY - area.top, area);
      if (to === "float") keepChatPlace({ dock: "float", chat: { float: floatOf(box, area) } });
      else keepChatPlace({ dock: to });
    };
    document.addEventListener("pointermove", move, true);
    document.addEventListener("pointerup", end, true);
    document.addEventListener("pointercancel", end, true);
  });
};

// The chat panel FLOATS over the stage instead of taking a column/row of the layout. The stage (and its widget
// board) therefore keeps one width whether the panel is shown, hidden or dragged wider — tiles never re-flow
// because of the chat; whatever sits under the panel is reached by hiding or narrowing it. Only the app-window
// layer is inset, so windows never open under the chat. Written inline with !important (a skin styles the
// panel's look, not where it sits). Phone mode has its own full-screen chat, so nothing is forced there.
const CHAT_FLOAT = [
  "position",
  "top",
  "right",
  "bottom",
  "left",
  "z-index",
  "height",
  "width",
  "max-height",
  "max-width",
  "min-height",
  "min-width",
  "box-sizing",
  // What a look may have forced on the panel to place it its own way: taken off with the rest.
  "inset",
  "margin",
  "flex",
  "align-self",
  "transform",
  "grid-row",
  "grid-column",
];

// The least of the conversation that stays on screen in the bottom strip, whatever else the panel holds.
const MIN_THREAD = 64;

/**
 * The height the bottom strip needs for everything in it but the conversation: its header, its tabs, and the
 * message box (which grows with an attached file or the open app's chip). The strip has a fixed height, so
 * without this a taller message box ran off the bottom of the window.
 * @param {HTMLElement} may
 * @returns {number}
 */
const chatFixedHeight = (may) => {
  let sum = 0;
  for (const c of may.children) {
    if (c.id === "may-thread" || c.id === "may-activity") continue;
    const cs = getComputedStyle(c);
    if (cs.display === "none" || cs.position === "absolute" || cs.position === "fixed") continue;
    sum += c.getBoundingClientRect().height + (parseFloat(cs.marginTop) || 0) + (parseFloat(cs.marginBottom) || 0);
  }
  const ms = getComputedStyle(may);
  for (const k of ["paddingTop", "paddingBottom", "borderTopWidth", "borderBottomWidth"]) sum += parseFloat(ms[k]) || 0;
  return Math.ceil(sum);
};

export const layoutChat = () => asCore(layoutChatNow);
const layoutChatNow = () => {
  const may = $("#may"),
    wins = $("#windows"),
    body = $("#ws"),
    wrap = $("#stagewrap"),
    stage = $("#stage");
  if (!may || !wins || !body || !wrap) return;
  // While the owner drags the floating panel (by an edge or by its head) the drag places it: laying it out
  // from the stored place here, on every change of its size, took it out from under the pointer.
  if (S.shell.dock === "float" && (may.classList.contains("resizing") || may.classList.contains("moving"))) return;
  // Force these on the panel and take away whatever else was forced on it, by this function before or by a
  // look: where the panel is and how large is the OS's to say (the owner drags it, the assistant sets it). A
  // look that placed the panel itself, with !important in its stylesheet and in its own code, left the handles
  // on screen and nothing to drag.
  const place = (props) => {
    for (const k of CHAT_FLOAT) if (!(k in props) && may.style.getPropertyPriority(k) === "important") may.style.removeProperty(k);
    force(may, props);
  };
  // The size the owner gave the column or the strip (applyMaySize, or the drag under way): kept, and forced.
  const own = (side) => (may.style.getPropertyValue(side) ? { [side]: may.style.getPropertyValue(side) } : {});
  for (const side of ["right", "bottom", "left"]) wins.style.removeProperty(side);
  stage?.style.removeProperty("left");
  if (isPhone() || S.shell.dock === "hidden") {
    place({});
    body.style.removeProperty("position");
    relayout();
    return;
  }
  const dock = dockOf(S.shell.dock);
  // The conversation stays where the owner left it. (Before, the panel was first taken out of every forced
  // rule and measured: for that moment it was as tall as the whole conversation, nothing in it could scroll,
  // and the thread came back at its first message: on every line typed, every resize of the window.)
  const thread = $("#may-thread");
  const scrolled = thread ? thread.scrollTop : 0;
  const atEnd = !!thread && thread.scrollHeight - thread.scrollTop - thread.clientHeight < 4;
  force(body, { position: "relative" });
  // Out of the flow before anything is measured (still in it, the panel pushed the stage aside and the
  // stage's left edge was read a panel's width too far), and with a height of its own from the first moment.
  if (may.style.getPropertyPriority("position") !== "important") force(may, { position: "absolute", top: "0", bottom: "0" });
  const b = body.getBoundingClientRect();
  const w = wrap.getBoundingClientRect();
  const stageLeft = Math.round(w.left - b.left); // past the rail
  const stageTop = Math.max(0, Math.round(w.top - b.top)); // under a rail that lies along the top
  if (dock === "bottom") {
    place({
      position: "absolute",
      left: stageLeft + "px",
      right: "0",
      bottom: "0",
      top: "auto",
      width: "auto",
      ...own("height"),
      "max-width": "none",
      "min-width": "0",
      margin: "0",
      transform: "none",
      "max-height": mayMaxH() + "px",
      "min-height": Math.min(mayMaxH(), chatFixedHeight(may) + MIN_THREAD) + "px",
      "box-sizing": "border-box",
      "z-index": "30",
    });
    wins.style.setProperty("bottom", Math.max(0, Math.round(b.bottom - may.getBoundingClientRect().top)) + "px", "important");
  } else if (dock === "float") {
    // Over the stage and its windows, taking no room from either: nothing is inset.
    const r = floatRect(chatSizes().float, { width: b.width, height: b.height }, chatFixedHeight(may) + MIN_THREAD);
    place({
      position: "absolute",
      left: r.left + "px",
      top: r.top + "px",
      right: "auto",
      bottom: "auto",
      width: r.width + "px",
      height: r.height + "px",
      "max-width": "none",
      "max-height": "none",
      "min-height": "0",
      "min-width": "0",
      margin: "0",
      transform: "none",
      "box-sizing": "border-box",
      "z-index": "45",
    });
  } else {
    const onLeft = dock === "left";
    place({
      position: "absolute",
      // Docked left it stands where the stage begins: beside a rail on the left, under one along the top.
      top: onLeft ? stageTop + "px" : "0",
      bottom: "0",
      left: onLeft ? stageLeft + "px" : "auto",
      right: onLeft ? "auto" : "0",
      height: "auto",
      ...own("width"),
      "max-height": "none",
      "min-height": "0",
      "min-width": CHAT_MIN.width + "px",
      margin: "0",
      transform: "none",
      "max-width": mayMaxW() + "px",
      "z-index": "30",
    });
    const m = may.getBoundingClientRect();
    if (onLeft) {
      // The window layer and the home board both start at the stage's left edge: docked left, they are moved
      // in by the panel's width: tiles are laid out from the left, so a panel there covered the first of them.
      // (On the right the board keeps its width, as before: there the panel covers the far end of a row.)
      const inset = Math.max(0, Math.round(m.right - w.left)) + "px";
      wins.style.setProperty("left", inset, "important");
      stage?.style.setProperty("left", inset, "important");
    } else wins.style.setProperty("right", Math.max(0, Math.round(b.right - m.left)) + "px", "important");
  }
  if (thread) {
    if (atEnd) thread.scrollTop = thread.scrollHeight;
    else if (thread.scrollTop !== scrolled) thread.scrollTop = scrolled;
  }
  relayout();
};

export const chatObserver =
  typeof ResizeObserver === "function"
    ? new ResizeObserver(() => {
        layoutChat();
        liftChatButton(); // the message box may have grown
      })
    : null;

// Re-place the resize handle + re-apply the saved size whenever the dock mode changes.
/** Put the chat at its newest message. A thread that is not on screen (panel hidden, or the Activity tab
 *  showing) cannot be scrolled, so this is called again whenever it comes back into view. */
/**
 * The thread holds the welcome and nothing after it (js/welcome.js): it is read from its first word, so what
 * brings the chat into view goes to its top and not to its end.
 * @param {Element} th
 */
export const onlyWelcome = (th) => {
  const turns = [...th.querySelectorAll(":scope > .turn")];
  return turns.length > 0 && turns.every((x) => x.matches(".welcome:not(.welcome-more), .skin-choices"));
};
export const chatToEnd = () => {
  const th = $("#may-thread");
  if (!th) return;
  if (onlyWelcome(th)) {
    th.scrollTop = 0;
    return;
  }
  th.scrollTop = th.scrollHeight;
  requestAnimationFrame(() => {
    th.scrollTop = th.scrollHeight;
  });
};

// After a load the history keeps growing for a moment (pictures arrive, cards are added): stay at the end
// until the owner scrolls for themselves, or a few seconds have passed.
export const pinChatEndAtBoot = () => {
  const th = $("#may-thread");
  if (!th) return;
  let pinned = true;
  const stop = () => {
    pinned = false;
    th.removeEventListener("load", onGrow, true);
    mo.disconnect();
    ro.disconnect();
  };
  const onGrow = () => {
    if (pinned) chatToEnd();
  };
  const mo = new MutationObserver(onGrow); // a card or a line added after the history
  mo.observe(th, { childList: true, subtree: true });
  const ro = new ResizeObserver(onGrow); // the panel itself got its size (it was hidden, or the skin laid it out)
  ro.observe(th);
  th.addEventListener("load", onGrow, true); // a picture in a bubble finished loading
  for (const ev of ["wheel", "touchmove", "pointerdown", "keydown"]) th.addEventListener(ev, stop, { once: true, passive: true });
  setTimeout(stop, 8000);
  chatToEnd();
};

/**
 * The round chat button: always on screen, and it says whether the chat is open (pressed = open, drawn as a
 * cross: a press then closes the chat). It used to be hidden on a desktop while the chat was open.
 */
export const syncChatButton = () => {
  const btn = $("#may-show");
  const os = $("#os");
  if (!btn || !os) return;
  btn.hidden = false;
  const open = os.classList.contains("phone") ? os.classList.contains("chat-open") : S.shell.dock !== "hidden";
  btn.setAttribute("aria-pressed", String(open));
  liftChatButton();
};

/**
 * Where the stylesheet puts the button (the owner has not dragged it), it stands just above the message box
 * while the chat is open: the box is in the same corner, and it grows with a file or the open app's chip.
 */
const liftChatButton = () => {
  const btn = $("#may-show");
  const box = $(".may-composer") || $("#say-row");
  if (!btn) return;
  const r = box ? box.getBoundingClientRect() : null;
  if (btn.getAttribute("aria-pressed") === "true" && r && r.height > 0)
    btn.style.setProperty("--chat-btn-lift", Math.max(16, Math.round(window.innerHeight - r.top + 12)) + "px");
  else btn.style.removeProperty("--chat-btn-lift");
};

export const afterDockChange = () => {
  // CORE-ENFORCE the dock chrome: "Ẩn/Hide" is a CORE behavior, so set the dock class on #os + the re-show
  // button ourselves (not only via the skin's applyChrome). A buggy/custom skin whose applyChrome mishandles
  // dock-hidden otherwise leaves the chat visible (it was blowing up to full-width). Runs AFTER applyChrome, so
  // it wins.
  const os = $("#os");
  if (os) {
    os.classList.remove("dock-right", "dock-left", "dock-bottom", "dock-float", "dock-hidden");
    os.classList.add("dock-" + (S.shell.dock === "hidden" ? "hidden" : dockOf(S.shell.dock)));
  }
  syncChatButton();
  S._placeMayHandle?.();
  applyMaySize();
  layoutChat();
};
