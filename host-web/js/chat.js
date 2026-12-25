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
import { activeSkinId } from "./app.js";
import {
  approvalCard,
  connectorCard,
  connectorToolsCard,
  secretsCard,
  serviceApprovalCard,
  showFileCard,
  surfacePending,
} from "./cards.js";
import { designWins, isPhone, relayout } from "./design-pane.js";
import { $, copyText, el, renderMarkdown, toast } from "./dom.js";
import { edgeResize } from "./edge-resize.js";
import { clearPending, openFiles, uploadFile } from "./files-ui.js";
import { IC, lineIcon } from "./settings.js";
import { openApp } from "./share-dnd.js";
import { contextCard, deleteCard, taskCard } from "./tasks-ui.js";
import { force } from "./widgets.js";
import { appWins, ctxAppId } from "./windows.js";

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
const DESIGN_PROGRESS_MAX_MS = 10 * 60 * 1000; // a design is capped at 6 min server-side; past this the card is stale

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
  if (appId) {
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
  } else if (r.status === "task_proposal") {
    if (r.task) taskCard(r.task, r.runCost);
  } else if (r.status === "context_proposal") {
    contextCard(r);
  } else if (r.status === "connector_proposal") {
    connectorCard(r);
  } else if (r.status === "connector_tools_proposal") {
    connectorToolsCard(r);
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
// ---------- chat panel: drag to resize (CORE feature; the skin can only set a fixed width) ----------
// #may is a fixed-width docked panel in CSS; this lets the owner drag its edge to resize it and
// remembers the size (device-local). Right-dock → drag the LEFT edge (width); bottom-dock → the
// TOP edge (height). Inline-styled handle so it works whatever the skin does.
// "pai-may-size" (the older record) is ignored: one drag stored BOTH sides, so it held the side panel's full
// height as "height" and the bottom panel's full width as "width" — switching dock then covered the screen.
const MAY_SIZE_KEY = "pai-may-size2";

// The panel never takes more than this share of the window, whatever was remembered or dragged.
const mayMaxW = () => Math.max(220, Math.round(window.innerWidth * 0.7));

const mayMaxH = () => Math.max(140, Math.round(window.innerHeight * 0.7));

export const applyMaySize = () => {
  const may = $("#may");
  if (!may) return;
  may.style.width = "";
  may.style.height = "";
  const s = maySize();
  // Clamped to the window as it is NOW, so a size remembered on a bigger window never pushes the stage out.
  if (S.shell.dock === "bottom") {
    if (s.h) may.style.height = Math.max(140, Math.min(mayMaxH(), s.h)) + "px";
  } else if (S.shell.dock === "right") {
    if (s.w) may.style.width = Math.max(220, Math.min(mayMaxW(), s.w)) + "px";
  }
};

// Width (docked right) and height (docked bottom) are remembered SEPARATELY: a drag only records its own side.
const maySize = () => {
  let s = null;
  try {
    s = JSON.parse(localStorage.getItem(MAY_SIZE_KEY) || "null");
  } catch {
    /* storage is unavailable (private mode, quota): go on without it */
  }
  return s && typeof s === "object" ? { w: Number(s.w) || 0, h: Number(s.h) || 0 } : { w: 0, h: 0 };
};

export const setupMayResize = () => {
  const may = $("#may");
  if (!may || may.querySelector(".may-resize")) return;
  may.style.position = "relative";
  // The panel's one free edge: the left one when it is docked on the right, the top one when it is docked at
  // the bottom. The handles and the gesture are the ones a window and a tile have (js/edge-resize.js): lit
  // under a mouse, a held press and a resize mode for a finger.
  const bottom = () => S.shell.dock === "bottom";
  let from = null;
  const { handles } = edgeResize(may, {
    edges: ["w", "n"],
    // A phone shows the chat over the whole screen: nothing to resize there.
    enabled: () => S.shell.dock !== "hidden" && !$("#os")?.classList.contains("phone"),
    onStart: (edge) => {
      if ((edge === "n") !== bottom()) return false;
      const r = may.getBoundingClientRect();
      from = { w: r.width, h: r.height };
    },
    onMove: (_edge, dx, dy) => {
      if (bottom()) may.style.height = Math.max(140, Math.min(mayMaxH(), from.h - dy)) + "px";
      else may.style.width = Math.max(220, Math.min(mayMaxW(), from.w - dx)) + "px";
    },
    onEnd: () => {
      const rr = may.getBoundingClientRect();
      const prev = maySize();
      const next = bottom() ? { w: prev.w, h: Math.round(rr.height) } : { w: Math.round(rr.width), h: prev.h };
      try {
        localStorage.setItem(MAY_SIZE_KEY, JSON.stringify(next));
      } catch {
        /* storage is unavailable (private mode, quota): go on without it */
      }
    },
  });
  for (const h of handles) h.classList.add("may-resize");
  S._placeMayHandle = () => {
    for (const h of handles) h.hidden = (h.dataset.edge === "n") !== bottom();
  };
  S._placeMayHandle();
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
  "box-sizing",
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

export const layoutChat = () => {
  const may = $("#may"),
    wins = $("#windows"),
    body = $("#ws"),
    wrap = $("#stagewrap");
  if (!may || !wins || !body || !wrap) return;
  // Clear only what was forced here: the width/height the owner dragged are ordinary inline values and stay.
  for (const k of CHAT_FLOAT) if (may.style.getPropertyPriority(k) === "important") may.style.removeProperty(k);
  wins.style.removeProperty("right");
  wins.style.removeProperty("bottom");
  body.style.removeProperty("position");
  const dock = S.shell.dock || "right";
  if (isPhone() || dock === "hidden") {
    relayout();
    return;
  }
  force(body, { position: "relative" });
  const b = body.getBoundingClientRect();
  if (dock === "bottom") {
    force(may, {
      position: "absolute",
      left: Math.round(wrap.getBoundingClientRect().left - b.left) + "px",
      right: "0",
      bottom: "0",
      top: "auto",
      width: "auto",
      "max-height": mayMaxH() + "px",
      "min-height": Math.min(mayMaxH(), chatFixedHeight(may) + MIN_THREAD) + "px",
      "box-sizing": "border-box",
      "z-index": "30",
    });
    wins.style.setProperty("bottom", Math.max(0, Math.round(b.bottom - may.getBoundingClientRect().top)) + "px", "important");
  } else {
    force(may, {
      position: "absolute",
      top: "0",
      right: "0",
      bottom: "0",
      left: "auto",
      height: "auto",
      "max-width": mayMaxW() + "px",
      "z-index": "30",
    });
    wins.style.setProperty("right", Math.max(0, Math.round(b.right - may.getBoundingClientRect().left)) + "px", "important");
  }
  relayout();
};

export const chatObserver = typeof ResizeObserver === "function" ? new ResizeObserver(() => layoutChat()) : null;

// Re-place the resize handle + re-apply the saved size whenever the dock mode changes.
/** Put the chat at its newest message. A thread that is not on screen (panel hidden, or the Activity tab
 *  showing) cannot be scrolled, so this is called again whenever it comes back into view. */
export const chatToEnd = () => {
  const th = $("#may-thread");
  if (!th) return;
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

export const afterDockChange = () => {
  // CORE-ENFORCE the dock chrome: "Ẩn/Hide" is a CORE behavior, so set the dock class on #os + the re-show
  // button ourselves (not only via the skin's applyChrome). A buggy/custom skin whose applyChrome mishandles
  // dock-hidden otherwise leaves the chat visible (it was blowing up to full-width). Runs AFTER applyChrome, so
  // it wins.
  const os = $("#os");
  if (os) {
    os.classList.remove("dock-right", "dock-bottom", "dock-hidden");
    os.classList.add("dock-" + (S.shell.dock || "right"));
  }
  const showBtn = $("#may-show");
  if (showBtn) showBtn.hidden = S.shell.dock !== "hidden";
  S._placeMayHandle?.();
  applyMaySize();
  layoutChat();
};
