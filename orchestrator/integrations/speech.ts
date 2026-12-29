// Dictation (docs/shell.md, "The chat panel"): the owner records a few words in the shell, the recording is
// sent to a speech model, and the words come back to be put in the message box. One provider: Groq, which
// runs Whisper behind the same request shape as OpenAI's transcription route. The language is not named in
// the request: the model finds it, so a sentence may mix two.
//
// The key stays in the vault and is never logged or returned. The recording and the words are not kept: not
// on disk, not in a log, not in the activity list. What a recording costs is read at the provider.
import { settings } from "../config/settings.ts";
import { log } from "../lib/log.ts";
import { messageOf } from "../lib/request-failure.ts";
import { readVaultSecret } from "../security/vault.ts";

/** The names the key may have in the vault (vault-catalog.mjs lists the same ones). */
export const SPEECH_KEY_NAMES = ["GROQ", "GROQ_API_KEY", "groq"];
/** The one address a recording is sent to. */
export const SPEECH_ENDPOINT = "https://api.groq.com/openai/v1/audio/transcriptions";
/** The largest recording accepted (the shell stops recording long before; the provider takes 25 MB). */
export const SPEECH_MAX_BYTES = 10 * 1024 * 1024;
const TEXT_MAX = 8000;
// What a browser's recorder makes, and the file name the provider reads the format from.
const FILE_OF: Record<string, string> = {
  "audio/webm": "speech.webm",
  "audio/mp4": "speech.mp4",
  "audio/ogg": "speech.ogg",
  "audio/wav": "speech.wav",
  "audio/mpeg": "speech.mp3",
};

export type SpeechAnswer =
  { ok: true; text: string } | { ok: false; reason: "no-key" | "bad-request" | "blocked" | "failed"; error: string };

type Deps = {
  tx: (key: string, vars?: Record<string, unknown>) => string;
  fetchImpl?: typeof fetch;
  /** Reads one vault entry (a test gives its own, so it shares no vault file with another test). */
  readSecret?: (name: string) => unknown;
};

export const createSpeech = ({ tx, fetchImpl = fetch, readSecret = readVaultSecret }: Deps) => {
  const key = (): string => {
    for (const name of SPEECH_KEY_NAMES) {
      const v = readSecret(name);
      if (typeof v === "string" && v.trim()) return v.trim();
    }
    return "";
  };

  /** Whether dictation through the speech model can be used. Never the key. */
  const handleSpeechState = () => ({ ok: true, available: !!key() });

  /**
   * Turn one recording into words. Never throws; never puts the key in what it returns or logs.
   * @param audio the recording's bytes
   * @param contentType the request's content type (the recorder's format)
   */
  const handleTranscribe = async (audio: Buffer, contentType: string): Promise<SpeechAnswer> => {
    const type = String(contentType || "")
      .split(";")[0]
      .trim()
      .toLowerCase();
    const fileName = FILE_OF[type];
    if (!fileName) return { ok: false, reason: "bad-request", error: tx("speech.type") };
    if (!Buffer.isBuffer(audio) || !audio.length) return { ok: false, reason: "bad-request", error: tx("speech.empty") };
    if (audio.length > SPEECH_MAX_BYTES) return { ok: false, reason: "bad-request", error: tx("speech.tooLong") };
    const secret = key();
    if (!secret) return { ok: false, reason: "no-key", error: tx("speech.noKey") };
    const form = new FormData();
    form.set("model", settings.str("PAI_SPEECH_MODEL"));
    form.set("response_format", "json");
    form.set("temperature", "0");
    form.set("file", new Blob([new Uint8Array(audio)], { type }), fileName); // the file goes last
    try {
      const res = await fetchImpl(SPEECH_ENDPOINT, {
        method: "POST",
        headers: { authorization: `Bearer ${secret}` },
        body: form,
        signal: AbortSignal.timeout(60000),
      });
      const json: any = await res.json().catch(() => null);
      if (!res.ok) {
        // A key never belongs in a message, whatever the provider quotes back.
        const why = String(json?.error?.message || json?.error || `HTTP ${res.status}`)
          .split(secret)
          .join("[key]")
          .replace(/gsk_[\w*-]+/g, "[key]")
          .slice(0, 200);
        log.warn("speech", `the speech model answered ${res.status}: ${why}`);
        // The provider refuses the ACCOUNT, not this recording (a wrong key, no credit, a quota).
        const account = [401, 402, 403, 429].includes(res.status);
        return {
          ok: false,
          reason: account ? "blocked" : "failed",
          error: tx(account ? "speech.blocked" : "speech.failed", { error: why }),
        };
      }
      return {
        ok: true,
        text: String(json?.text ?? "")
          .trim()
          .slice(0, TEXT_MAX),
      };
    } catch (e: any) {
      const why = e?.name === "TimeoutError" || e?.name === "AbortError" ? "timed out" : messageOf(e).slice(0, 200); // (a refused header is quoted by fetch with the key in it)
      log.warn("speech", `the request to the speech model failed: ${why}`);
      return { ok: false, reason: "failed", error: tx("speech.failed", { error: why }) };
    }
  };

  return { handleSpeechState, handleTranscribe };
};
