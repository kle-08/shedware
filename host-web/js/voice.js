// Dictation into the message box (issue #54). The microphone button in the composer turns speech into text
// with the browser's own speech recognition (the Web Speech API). The words go into the box and nowhere else:
// the owner reads them, corrects them, and sends the message as any other.
// The sound is handled by the browser's speech service, which in Chrome and Safari is a server of the
// browser's vendor. It does not pass through the orchestrator. A browser with no speech recognition shows no
// button.
import { $, toast } from "./dom.js";
import { t } from "./i18n.js";

/**
 * The field's text with the dictated words put where the caret was, one space apart from what is around them.
 * @param {string} before the text in front of the caret when dictation started
 * @param {string} spoken what was recognised so far
 * @param {string} after the text behind the caret when dictation started
 * @returns {string}
 */
export const withDictation = (before, spoken, after) => {
  const s = spoken.trim();
  if (!s) return before + after;
  const lead = before && !/\s$/.test(before) ? " " : "";
  const trail = after && !/^\s/.test(after) ? " " : "";
  return before + lead + s + trail + after;
};

// Errors of the recognition that need no message: the owner said nothing, or dictation was stopped on purpose.
const QUIET = new Set(["no-speech", "aborted"]);
const ERROR_KEY = {
  "not-allowed": "voice.err.denied",
  "service-not-allowed": "voice.err.denied",
  "audio-capture": "voice.err.nomic",
  network: "voice.err.network",
  "language-not-supported": "voice.err.lang",
};

/** @typedef {{rec: any, before: string, after: string, error: string}} Session */
/** @type {Session | null} */
let live = null;

const recognitionClass = () =>
  /** @type {any} */ (globalThis).SpeechRecognition || /** @type {any} */ (globalThis).webkitSpeechRecognition || null;

// What every part of the screen may show about dictation: the button's pressed state, the class `voice-on` on
// #os, and a `pai-voice` event on the document ({state: "listening" | "idle", text}). A skin draws on the
// class and the event; it needs nothing else from this module.
const announce = (state, text = "") => {
  const on = state === "listening";
  const btn = $("#voice-btn");
  if (btn) {
    const key = on ? "voice.stop" : "voice.start";
    btn.setAttribute("aria-pressed", String(on));
    btn.dataset.i18nAria = key;
    btn.dataset.i18nTitle = key;
    btn.setAttribute("aria-label", t(key));
    btn.title = t(key);
  }
  $("#os")?.classList.toggle("voice-on", on);
  document.dispatchEvent(new CustomEvent("pai-voice", { detail: { state, text } }));
};

/** @returns {boolean} whether dictation is running */
export const voiceOn = () => !!live;

/**
 * Stop dictation. Called with `discard` when the message was sent or the owner typed: what is recognised
 * after that moment must not be written into the box again.
 * @param {{discard?: boolean}} [opts]
 */
export const stopVoice = ({ discard = false } = {}) => {
  const s = live;
  if (!s) return;
  if (discard) {
    live = null;
    announce("idle");
  }
  try {
    if (discard) s.rec.abort();
    else s.rec.stop(); // the last words still arrive, then `end`
  } catch {
    /* the recognition already ended: nothing to stop */
  }
};

const startVoice = () => {
  const Rec = recognitionClass();
  const input = /** @type {HTMLTextAreaElement | null} */ ($("#say-input"));
  if (!Rec || !input) return;
  // The microphone is given to a page on https or localhost only. Say that, instead of "permission refused".
  if (!window.isSecureContext) {
    toast(t("voice.err.title"), t("voice.err.insecure"));
    return;
  }
  const rec = new Rec();
  rec.lang = t("voice.locale"); // the OS language, as the speech service names it
  rec.interimResults = true;
  // Chrome on Android repeats earlier words in every result when it listens on, so there it takes one
  // sentence at a time.
  rec.continuous = !/Android/i.test(navigator.userAgent);
  rec.maxAlternatives = 1;
  const at = input.selectionStart ?? input.value.length;
  const end = input.selectionEnd ?? at;
  /** @type {Session} */
  const session = { rec, before: input.value.slice(0, at), after: input.value.slice(end), error: "" };
  rec.onresult = (e) => {
    if (live !== session) return;
    let spoken = "";
    for (let i = 0; i < e.results.length; i++) spoken += e.results[i][0].transcript;
    input.value = withDictation(session.before, spoken, session.after);
    input.dispatchEvent(new Event("input", { bubbles: true })); // the box grows with its text
    input.scrollTop = input.scrollHeight;
    announce("listening", spoken.trim());
  };
  rec.onerror = (e) => {
    if (live === session) session.error = String(e.error || "error");
  };
  rec.onend = () => {
    if (live !== session) return;
    live = null;
    announce("idle");
    if (session.error && !QUIET.has(session.error)) toast(t("voice.err.title"), t(ERROR_KEY[session.error] || "voice.err.other"));
  };
  try {
    rec.start();
  } catch {
    toast(t("voice.err.title"), t("voice.err.other"));
    return;
  }
  live = session;
  announce("listening");
};

/** Show the microphone button when this browser can recognise speech, and wire it. */
export const setupVoice = () => {
  const btn = $("#voice-btn");
  const input = $("#say-input");
  if (!btn || !input || !recognitionClass()) return;
  btn.hidden = false;
  btn.addEventListener("click", () => (live ? stopVoice() : startVoice()));
  // The owner types while dictation runs: the text under it changed, so stop writing into it.
  input.addEventListener("input", (e) => {
    if (e.isTrusted) stopVoice({ discard: true });
  });
};
