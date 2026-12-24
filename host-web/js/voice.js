// Dictation into the message box (issue #54). The microphone button in the composer turns speech into text.
// The words go into the box and nowhere else: the owner reads them, corrects them, and sends the message as
// any other.
//
// Two ways to hear, chosen once at start:
//   the OS's speech model — when the orchestrator has a key for it (GET /speech). The shell records, sends the
//     recording to the orchestrator when the owner stops, and gets the words back. The model finds the
//     language itself, so a sentence may mix two. The words appear after the stop, not while speaking.
//   the browser's own speech recognition (the Web Speech API) — when there is no key. The words appear while
//     speaking, in the OS language only. The sound then goes to the browser vendor's speech service.
// A browser that can do neither shows no button.
//
// Where the words go is the session's *sink*: the message box (the button in the composer), or whatever
// another part of the shell hands to startVoice (the chat button's bubble, js/chat-button.js). The box's rules
// (typing drops the session, hiding the chat ends it) are the box's; another sink sets its own.
import { ORCH_URL, api } from "./api.js";
import { $, toast } from "./dom.js";
import { t } from "./i18n.js";

/**
 * The field's text with the dictated words put where the caret was, one space apart from what is around them.
 * @param {string} before the text in front of the caret when dictation started
 * @param {string} spoken what was recognised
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

// The longest recording sent to the speech model: it stops by itself then, and the words so far come back.
const RECORD_MAX_MS = 120000;
// The formats a recorder is asked for, best first (Chrome and Firefox make webm or ogg, Safari mp4).
const RECORD_TYPES = ["audio/webm;codecs=opus", "audio/webm", "audio/mp4", "audio/ogg;codecs=opus"];
// Errors of the browser's recognition that need no message: the owner said nothing, or it was stopped on purpose.
const QUIET = new Set(["no-speech", "aborted"]);
const ERROR_KEY = {
  "not-allowed": "voice.err.denied",
  "service-not-allowed": "voice.err.denied",
  "audio-capture": "voice.err.nomic",
  network: "voice.err.network",
  "language-not-supported": "voice.err.lang",
};
// Why the microphone was not given (the name of the error getUserMedia rejects with).
const MIC_ERROR_KEY = {
  NotAllowedError: "voice.err.denied",
  SecurityError: "voice.err.denied",
  NotFoundError: "voice.err.nomic",
  OverconstrainedError: "voice.err.nomic",
};

/**
 * @typedef {Object} Sink
 * @property {string} name "box" for the message box; a sink of another part of the shell names itself
 * @property {(text: string) => void} [write] gets what was heard so far (the box needs none: it is written here)
 */
/** @type {Sink} */
const BOX = { name: "box" };

/**
 * @typedef {Object} Session one press of the button, until its words are in the box or it is dropped
 * @property {"model"|"browser"} way
 * @property {Sink} sink where the words go
 * @property {string} before
 * @property {string} after
 * @property {any} [rec] the browser's recognition, or the recorder
 * @property {MediaStream} [stream]
 * @property {Blob[]} [chunks]
 * @property {ReturnType<typeof setTimeout>} [timer]
 * @property {boolean} [busy] the recording is with the speech model
 * @property {string} [error]
 */
/** @type {Session | null} */
let live = null;
/** @type {"model"|"browser"|null} */
let way = null;

const recognitionClass = () =>
  /** @type {any} */ (globalThis).SpeechRecognition || /** @type {any} */ (globalThis).webkitSpeechRecognition || null;
const input = () => /** @type {HTMLTextAreaElement | null} */ ($("#say-input"));

// What every part of the screen may show about dictation: the button (`aria-pressed` while it listens,
// `aria-busy` while the words are being worked out), the classes `voice-on` and `voice-busy` on #os, and a
// `pai-voice` event on the document ({state: "asking" | "listening" | "transcribing" | "idle", text, where}). A
// skin draws on the classes and the event; it needs nothing else from this module. "asking": the browser is
// asking the owner for the microphone; the button waits as it does for the words. `where` is the name of the
// session's sink ("box", "bubble"). An "idle" with `dropped: true` ends a session whose words were thrown
// away (a message was sent, the owner typed or cancelled, the page is leaving).
const announce = (state, text = "", where = "box", dropped = false) => {
  const on = state === "listening";
  const busy = state === "transcribing" || state === "asking";
  const btn = $("#voice-btn");
  if (btn) {
    const key = on ? "voice.stop" : state === "asking" ? "voice.asking" : busy ? "voice.busy" : "voice.start";
    btn.setAttribute("aria-pressed", String(on));
    btn.setAttribute("aria-busy", String(busy));
    btn.dataset.i18nAria = key;
    btn.dataset.i18nTitle = key;
    btn.setAttribute("aria-label", t(key));
    btn.title = t(key);
  }
  $("#os")?.classList.toggle("voice-on", on);
  $("#os")?.classList.toggle("voice-busy", busy);
  document.dispatchEvent(new CustomEvent("pai-voice", { detail: { state, text, where, dropped } }));
};

const tell = (session, state, text = "", dropped = false) => announce(state, text, session.sink.name, dropped);

/** Put what was heard into the box, where the caret was when the button was pressed; or hand it to the sink. */
const write = (session, spoken) => {
  if (session.sink.write) return session.sink.write(spoken.trim());
  const box = input();
  if (!box) return;
  box.value = withDictation(session.before, spoken, session.after);
  box.dispatchEvent(new Event("input", { bubbles: true })); // the box grows with its text
  box.scrollTop = box.scrollHeight;
};

const newSession = (kind, sink) => {
  if (sink.write) return /** @type {Session} */ ({ way: kind, sink, before: "", after: "", error: "" });
  const box = input();
  const at = box.selectionStart ?? box.value.length;
  const end = box.selectionEnd ?? at;
  return /** @type {Session} */ ({ way: kind, sink, before: box.value.slice(0, at), after: box.value.slice(end), error: "" });
};

const releaseMic = (session) => {
  clearTimeout(session.timer);
  for (const track of session.stream?.getTracks() || []) track.stop();
};

// ── the OS's speech model ──
const sendRecording = async (session, type) => {
  releaseMic(session);
  if (live !== session) return; // dropped while it recorded
  const blob = new Blob(session.chunks, { type });
  if (!blob.size) {
    live = null;
    tell(session, "idle");
    return;
  }
  session.busy = true;
  tell(session, "transcribing");
  let r;
  try {
    const res = await fetch(`${ORCH_URL}/speech/transcribe`, {
      method: "POST",
      headers: { "content-type": type.split(";")[0] },
      body: blob,
    });
    r = await res.json();
  } catch (e) {
    r = { ok: false, error: String((e && e.message) || e) };
  }
  if (live !== session) return; // the message was sent, or the owner typed, while the words were on their way
  live = null;
  if (r && r.ok) {
    const text = String(r.text || "");
    write(session, text);
    tell(session, "idle", text.trim());
  } else {
    tell(session, "idle");
    toast(t("voice.err.title"), String((r && r.error) || t("voice.err.other")).slice(0, 200));
  }
};

const startRecording = async (sink) => {
  if (!window.isSecureContext || !navigator.mediaDevices?.getUserMedia) {
    toast(t("voice.err.title"), t("voice.err.insecure")); // the microphone is given to https or localhost only
    return;
  }
  const session = newSession("model", sink);
  live = session; // from here a sent message, a typed key or a hidden chat can drop it
  tell(session, "asking");
  let stream;
  try {
    stream = await navigator.mediaDevices.getUserMedia({ audio: true });
  } catch (e) {
    if (live === session) {
      live = null;
      tell(session, "idle");
    }
    toast(t("voice.err.title"), t(MIC_ERROR_KEY[e && e.name] || "voice.err.other"));
    return;
  }
  session.stream = stream;
  if (live !== session) return releaseMic(session); // dropped while the browser was asking for the microphone
  const type = RECORD_TYPES.find((m) => MediaRecorder.isTypeSupported(m)) || "";
  let rec;
  try {
    rec = new MediaRecorder(stream, { ...(type ? { mimeType: type } : {}), audioBitsPerSecond: 32000 }); // speech needs no more
  } catch {
    live = null;
    tell(session, "idle");
    releaseMic(session);
    toast(t("voice.err.title"), t("voice.err.other"));
    return;
  }
  session.rec = rec;
  session.chunks = [];
  rec.ondataavailable = (e) => e.data && e.data.size && session.chunks.push(e.data);
  rec.onstop = () => sendRecording(session, rec.mimeType || type || "audio/webm");
  rec.start();
  session.timer = setTimeout(() => stopVoice(), RECORD_MAX_MS);
  tell(session, "listening");
};

// ── the browser's own recognition ──
const startRecognition = (sink) => {
  // The microphone is given to a page on https or localhost only. Say that, instead of "permission refused".
  if (!window.isSecureContext) {
    toast(t("voice.err.title"), t("voice.err.insecure"));
    return;
  }
  const rec = new (recognitionClass())();
  rec.lang = t("voice.locale"); // the OS language, as the speech service names it
  rec.interimResults = true;
  // Chrome on Android repeats earlier words in every result when it listens on, so there it takes one
  // sentence at a time.
  rec.continuous = !/Android/i.test(navigator.userAgent);
  rec.maxAlternatives = 1;
  const session = newSession("browser", sink);
  session.rec = rec;
  rec.onresult = (e) => {
    if (live !== session) return;
    let spoken = "";
    for (let i = 0; i < e.results.length; i++) spoken += e.results[i][0].transcript;
    write(session, spoken);
    tell(session, "listening", spoken.trim());
  };
  rec.onerror = (e) => {
    if (live === session) session.error = String(e.error || "error");
  };
  rec.onend = () => {
    if (live !== session) return;
    live = null;
    tell(session, "idle");
    if (session.error && !QUIET.has(session.error)) toast(t("voice.err.title"), t(ERROR_KEY[session.error] || "voice.err.other"));
  };
  try {
    rec.start();
  } catch {
    toast(t("voice.err.title"), t("voice.err.other"));
    return;
  }
  live = session;
  tell(session, "listening");
};

/**
 * Is the session waiting, with nothing a press could stop: the browser is asking for the microphone, or the
 * recording has ended and its words are on their way? A press then is ignored. It used to drop the session,
 * and words that came back a moment later were thrown away without a word.
 */
const waiting = (s) => s.way === "model" && !(s.rec && s.rec.state === "recording");

/**
 * Stop dictation. Called with `discard` when the message was sent, the owner typed or the chat was hidden: what
 * is heard, or comes back from the speech model, after that moment must not be written into the box.
 * @param {{discard?: boolean, where?: string}} [opts] `where`: only a session of that sink ("box": the message box)
 */
export const stopVoice = ({ discard = false, where = "" } = {}) => {
  const s = live;
  if (!s || (where && s.sink.name !== where)) return;
  const recording = s.way === "model" && s.rec && s.rec.state === "recording";
  // Nothing more can be heard (the browser is still asking for the microphone, or the words are already on
  // their way): a stop then drops the session.
  if (discard || (s.way === "model" && !recording)) {
    live = null;
    tell(s, "idle", "", true); // dropped: whoever shows this session's words must not show any
  }
  try {
    if (s.way === "browser") {
      if (discard) s.rec.abort();
      else s.rec.stop(); // the last words still arrive, then `end`
    } else if (recording)
      s.rec.stop(); // → sendRecording, which sees whether the session was dropped
    else releaseMic(s);
  } catch {
    /* it already ended: nothing to stop */
  }
};

/** Which way this device hears ("model", "browser"), or null: it cannot, or setupVoice has not finished. */
export const voiceWay = () => way;

/** Is any session running? */
export const voiceBusy = () => !!live;

/** Is the session of this sink waiting, with nothing a press or a key could stop (see `waiting`)? */
export const voiceWaiting = (where) => !!live && live.sink.name === where && waiting(live);

/** Is a session running whose words go to this sink (by name)? */
export const voiceLive = (where) => !!live && live.sink.name === where;

/**
 * Start hearing, the words going to `sink`. Nothing starts while another session runs.
 * @param {Sink} sink
 * @returns {boolean} whether a session was started
 */
export const startVoice = (sink) => {
  if (!way || live) return false;
  if (way === "model") startRecording(sink);
  else startRecognition(sink);
  return true;
};

/**
 * Show the microphone button when this device can dictate, and wire it. Asks the orchestrator once whether it
 * has a key for the speech model.
 * @returns {Promise<void>}
 */
export const setupVoice = async () => {
  const btn = $("#voice-btn");
  const box = input();
  if (!btn || !box) return;
  let model = false;
  try {
    const r = await api("/speech");
    model = !!(r && r.ok && r.available);
  } catch {
    /* the orchestrator is unreachable or refused: the browser's recognition, if there is one */
  }
  // On a page that is not https the browser hides the recorder: the button still shows, and says why.
  const canRecord = !!(navigator.mediaDevices?.getUserMedia && globalThis.MediaRecorder) || !window.isSecureContext;
  way = model && canRecord ? "model" : recognitionClass() ? "browser" : null;
  if (!way) return;
  btn.hidden = false;
  btn.addEventListener("click", () => {
    if (live && waiting(live)) return;
    if (live) stopVoice();
    else startVoice(BOX);
  });
  // The page goes to the background (another tab, a locked phone): end it there and keep what was said. The
  // page is closed or replaced: drop it.
  document.addEventListener("visibilitychange", () => {
    if (document.hidden) stopVoice();
  });
  window.addEventListener("pagehide", () => stopVoice({ discard: true }));
  // The owner types while dictation runs: the text under it changed, so stop writing into it.
  box.addEventListener("input", (e) => {
    if (e.isTrusted) stopVoice({ discard: true, where: "box" });
  });
};
