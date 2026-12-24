// The chat button (#may-show): the round button that opens the assistant when the chat is not on screen (the
// dock is hidden; always, on a phone). One button, three gestures, told apart by ONE pointer handler so they
// cannot fight over the same press (issue #62 and dictation from the button):
//
//   a press and release in place      opens the chat (the button's own click, as before)
//   a move of more than a few pixels  drags the button; it settles on the nearer side edge and stays there
//   a press held in place             hears the owner until the release, without opening the chat
//
// What was heard is shown in a bubble beside the button (#voice-bubble) for the owner to read: send it, open
// it in the chat to correct it, or drop it. Nothing is sent before that press. Ctrl+Space does the same from
// the keyboard: once to start, once to stop.
//
// A skin restyles all of it: the button, its `idle` class (it fades when left alone), `data-voice` on it while
// it hears, and the bubble with its `data-state` ("asking", "listening", "transcribing", "review"). Where the
// button is, and what each gesture does, are the core's.
import { onSay } from "./chat.js";
import { $ } from "./dom.js";
import { t } from "./i18n.js";
import { startVoice, stopVoice, voiceLive, voiceWay } from "./voice.js";

const PLACE_KEY = "chatButton.place"; // this device's place for the button: a phone and a desktop differ
const HOLD_MS = 350; // a press held this long, in place, starts hearing
const MOVE_PX = 8; // a press that travels farther is a drag
const FADE_MS = 4000; // left alone this long, the button fades
const EDGE = 16; // the gap kept to the window's edge
const SHORT_MS = 300; // a hold shorter than this after hearing began was a slip: nothing is kept

const button = () => /** @type {HTMLElement | null} */ ($("#may-show"));
const bubble = () => /** @type {HTMLElement | null} */ ($("#voice-bubble"));

// ── where the button is ──
/**
 * The side edge a button dropped here settles on, and how far down, as a share of the room it has.
 * @param {number} left the button's left edge when it was dropped
 * @param {number} top its top edge
 * @param {number} size its width (it is round)
 * @param {number} width the window's width
 * @param {number} height the window's height
 * @returns {{side: "left"|"right", y: number}}
 */
export const settle = (left, top, size, width, height) => {
  const room = Math.max(1, height - size - 2 * EDGE);
  return {
    side: left + size / 2 < width / 2 ? "left" : "right",
    y: Math.min(1, Math.max(0, (top - EDGE) / room)),
  };
};

const readPlace = () => {
  try {
    const p = JSON.parse(localStorage.getItem(PLACE_KEY) || "null");
    return p && (p.side === "left" || p.side === "right") && Number.isFinite(p.y)
      ? { side: p.side, y: Math.min(1, Math.max(0, p.y)) }
      : null;
  } catch {
    return null;
  }
};

/** Put the button where the owner left it (nothing stored: where the stylesheet puts it). */
const applyPlace = () => {
  const btn = button();
  const place = readPlace();
  if (!btn || !place) return;
  const size = btn.offsetHeight || 48;
  const top = EDGE + place.y * Math.max(0, window.innerHeight - size - 2 * EDGE);
  Object.assign(btn.style, {
    top: `${Math.round(top)}px`,
    bottom: "auto",
    left: place.side === "left" ? `${EDGE}px` : "auto",
    right: place.side === "right" ? `${EDGE}px` : "auto",
  });
  btn.dataset.side = place.side;
};

// ── it fades when left alone ──
let fadeTimer = 0;
const wake = () => {
  const btn = button();
  if (!btn) return;
  btn.classList.remove("idle");
  clearTimeout(fadeTimer);
  fadeTimer = window.setTimeout(() => {
    if (!press && !voiceLive("bubble") && bubble()?.hidden !== false) btn.classList.add("idle");
    else wake();
  }, FADE_MS);
};

// ── the bubble ──
let heard = ""; // what this session has heard so far
let dropped = false; // the owner cancelled: what comes back is not shown
let byKey = false; // started from the keyboard: the review gets the focus

const placeBubble = () => {
  const b = bubble();
  const btn = button();
  if (!b || !btn) return;
  const r = btn.getBoundingClientRect();
  const onLeft = r.left + r.width / 2 < window.innerWidth / 2;
  Object.assign(b.style, {
    left: onLeft ? `${Math.round(r.right + 10)}px` : "auto",
    right: onLeft ? "auto" : `${Math.round(window.innerWidth - r.left + 10)}px`,
    bottom: `${Math.round(Math.max(EDGE, window.innerHeight - r.bottom))}px`,
  });
  b.dataset.side = onLeft ? "left" : "right";
};

const WAIT_TEXT = { asking: "voice.asking", listening: "voice.listening", transcribing: "voice.busy" };

const show = (state, text = "") => {
  const b = bubble();
  if (!b) return;
  b.dataset.state = state;
  const words = $("#voice-bubble-text");
  if (words) words.textContent = text || (WAIT_TEXT[state] ? t(WAIT_TEXT[state]) : "");
  b.hidden = false;
  button()?.setAttribute("data-voice", state);
  placeBubble();
  wake();
  if (state === "review" && byKey) $("#voice-bubble-send")?.focus();
};

const hide = () => {
  const b = bubble();
  if (b) b.hidden = true;
  button()?.removeAttribute("data-voice");
  heard = "";
  wake();
};

/** @type {import("./voice.js").Sink} */
const SINK = {
  name: "bubble",
  write: (text) => {
    heard = text;
    if (!dropped) show("listening", text);
  },
};

const hear = (fromKey) => {
  if (!voiceWay()) return false;
  hide();
  dropped = false;
  byKey = fromKey;
  return startVoice(SINK);
};

const cancel = () => {
  dropped = true;
  stopVoice({ discard: true, where: "bubble" });
  hide();
};

const reviewed = () => (bubble()?.dataset.state === "review" && !bubble()?.hidden ? heard : "");

const send = () => {
  const text = reviewed();
  hide();
  if (text) onSay(text);
};

/** Open the chat with the words in the message box, to correct them there. */
const edit = () => {
  const text = reviewed();
  hide();
  button()?.click();
  const box = /** @type {HTMLTextAreaElement | null} */ ($("#say-input"));
  if (!box || !text) return;
  box.value = box.value && !/\s$/.test(box.value) ? `${box.value} ${text}` : box.value + text;
  box.dispatchEvent(new Event("input", { bubbles: true }));
  box.focus();
};

// ── one press, one meaning ──
/** @type {{id: number, x: number, y: number, dx: number, dy: number, mode: "wait"|"drag"|"talk", timer: number, since: number} | null} */
let press = null;
let skipClick = false; // the press was a drag or a hold: the click that follows it opens nothing

const endPress = () => {
  if (!press) return;
  clearTimeout(press.timer);
  button()?.classList.remove("dragging");
  press = null;
};

const onDown = (e) => {
  const btn = button();
  if (!btn || e.button !== 0 || press) return;
  const r = btn.getBoundingClientRect();
  press = { id: e.pointerId, x: e.clientX, y: e.clientY, dx: e.clientX - r.left, dy: e.clientY - r.top, mode: "wait", timer: 0, since: 0 };
  btn.setPointerCapture?.(e.pointerId);
  wake();
  press.timer = window.setTimeout(() => {
    if (!press || press.mode !== "wait" || !hear(false)) return;
    press.mode = "talk";
    press.since = performance.now();
  }, HOLD_MS);
};

const onMove = (e) => {
  const btn = button();
  if (!btn || !press || e.pointerId !== press.id) return;
  if (press.mode === "wait" && Math.hypot(e.clientX - press.x, e.clientY - press.y) > MOVE_PX) {
    press.mode = "drag";
    clearTimeout(press.timer);
    btn.classList.add("dragging");
    hide();
  }
  if (press.mode !== "drag") return; // while it hears, the finger may wander: it is not a drag
  const size = btn.offsetWidth;
  const left = Math.min(window.innerWidth - size - 4, Math.max(4, e.clientX - press.dx));
  const top = Math.min(window.innerHeight - size - 4, Math.max(4, e.clientY - press.dy));
  Object.assign(btn.style, { left: `${left}px`, top: `${top}px`, right: "auto", bottom: "auto" });
};

const onUp = (e) => {
  const btn = button();
  if (!btn || !press || e.pointerId !== press.id) return;
  const { mode, since } = press;
  endPress();
  if (mode === "wait") return; // a plain press: the click opens the chat
  skipClick = true;
  window.setTimeout(() => (skipClick = false), 400); // a touch does not always send the click
  if (mode === "drag") {
    const r = btn.getBoundingClientRect();
    try {
      localStorage.setItem(PLACE_KEY, JSON.stringify(settle(r.left, r.top, r.width, window.innerWidth, window.innerHeight)));
    } catch {
      /* no storage: the place holds until the page is left */
    }
    applyPlace();
    return;
  }
  if (performance.now() - since < SHORT_MS) cancel();
  else stopVoice({ where: "bubble" }); // the words arrive in the bubble
};

/** Is the chat on screen (so the message box, and its own microphone, are the place to dictate)? */
const chatOpen = () => {
  const os = $("#os");
  return !!os && (os.classList.contains("phone") ? os.classList.contains("chat-open") : !os.classList.contains("dock-hidden"));
};

const onKey = (e) => {
  if (e.key === "Escape" && bubble() && !bubble().hidden) {
    e.preventDefault();
    cancel();
    return;
  }
  if (!(e.ctrlKey && e.code === "Space") || e.altKey || e.metaKey || e.shiftKey) return;
  e.preventDefault();
  if (e.repeat) return;
  if (voiceLive("bubble")) return stopVoice({ where: "bubble" });
  // With the chat on screen the words belong in the message box: its own button does that.
  if (chatOpen()) return $("#voice-btn")?.click();
  hear(true);
};

/** Wire the chat button: its place, its three gestures, the bubble and the key. Call once, after setupVoice. */
export const setupChatButton = () => {
  const btn = button();
  if (!btn) return;
  applyPlace();
  wake();
  btn.addEventListener("pointerdown", onDown);
  btn.addEventListener("pointermove", onMove);
  btn.addEventListener("pointerup", onUp);
  btn.addEventListener("pointercancel", onUp);
  btn.addEventListener("pointerenter", wake);
  btn.addEventListener("focus", wake);
  btn.addEventListener("contextmenu", (e) => e.preventDefault()); // a long press on a phone must not open a menu
  // Before the button's own click listener, whatever the order they were added in.
  document.addEventListener(
    "click",
    (e) => {
      if (!skipClick || !(e.target instanceof Node) || !btn.contains(e.target)) return;
      skipClick = false;
      e.stopImmediatePropagation();
      e.preventDefault();
    },
    true,
  );
  window.addEventListener("resize", () => {
    applyPlace();
    placeBubble();
  });
  window.addEventListener("keydown", onKey);
  $("#voice-bubble-send")?.addEventListener("click", send);
  $("#voice-bubble-edit")?.addEventListener("click", edit);
  $("#voice-bubble-cancel")?.addEventListener("click", cancel);
  document.addEventListener("pai-voice", (e) => {
    const d = /** @type {CustomEvent} */ (e).detail || {};
    if (d.where !== "bubble" || dropped) return;
    if (d.state !== "idle") return show(d.state, d.text || heard);
    heard = String(d.text || heard).trim();
    if (heard) show("review", heard);
    else hide(); // nothing was heard, or it failed (the message about that is shown by voice.js)
  });
};
