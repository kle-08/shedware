// Dictation's server side (integrations/speech.ts): a key from the vault, one fixed address, the recording in
// and the words out, and nothing kept. The speech model is a stand-in here: nothing is sent or paid.
import "./test-env.mjs"; // FIRST: throwaway folders + the write guard
import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import { paths } from "../config/paths.ts";
import { createSpeech, SPEECH_ENDPOINT, SPEECH_KEY_NAMES, SPEECH_MAX_BYTES } from "../integrations/speech.ts";
import { vaultCatalog } from "../security/vault-catalog.mjs";
import { MESSAGES } from "../i18n/messages/server.mjs";
import { makeT } from "../i18n/i18n.mjs";

const results = [];
const check = (name, cond, extra = "") => {
  results.push(!!cond);
  console.log(`${cond ? "ok  " : "FAIL"}  ${name}${cond || !extra ? "" : "  — " + extra}`);
};
const t = makeT(MESSAGES);
const tx = (key, vars) => t(key, vars, "en");
const SECRET = "gsk_test-key-do-not-leak-123";
const SPOKEN = "xin chao, open the calendar app";
// The vault of this test is a plain object: the fast test set runs several files at once on one key folder,
// and a test that rewrote the vault file there would change it under another test.
let vault = {};
const setVault = (obj) => (vault = obj);
const answer = (body, status = 200) => ({ ok: status < 400, status, json: async () => body });
/** A speech module whose model is a stand-in; `calls` are the requests it was sent. */
const speech = (reply = () => answer({ text: `  ${SPOKEN} ` })) => {
  const calls = [];
  const s = createSpeech({
    tx,
    readSecret: (name) => vault[name],
    fetchImpl: async (url, init) => {
      calls.push({ url, init });
      return reply();
    },
  });
  return { s, calls };
};
const AUDIO = Buffer.from("not really audio, and that is fine for a stand-in");
// Every file under the test's own folders, with its content: to see that nothing of a recording is kept.
const everyFile = (dir) =>
  !existsSync(dir)
    ? []
    : readdirSync(dir).flatMap((n) => {
        const f = join(dir, n);
        return statSync(f).isDirectory() ? everyFile(f) : [f];
      });
const kept = () =>
  everyFile(paths.registry("."))
    .map((f) => readFileSync(f, "latin1"))
    .join("\n");

// ── no key ──
setVault({});
{
  const { s, calls } = speech();
  check("no key in the vault: dictation is reported as not available", s.handleSpeechState().available === false);
  const r = await s.handleTranscribe(AUDIO, "audio/webm");
  check(
    "no key: a recording is refused, and says where to add the key",
    !r.ok && r.reason === "no-key" && /GROQ/.test(r.error),
    JSON.stringify(r),
  );
  check("no key: nothing is sent", calls.length === 0);
}

// ── a key under each name the catalog shows ──
for (const name of SPEECH_KEY_NAMES) {
  setVault({ [name]: SECRET });
  check(`the key is found as "${name}"`, speech().s.handleSpeechState().available === true);
}
{
  const shown = vaultCatalog({ present: new Map() }).find((x) => x.users.some((u) => u.kind === "os" && u.id === "groq"));
  check(
    "Settings lists the key so the owner can enter it",
    shown && shown.name === "GROQ" && shown.locked === null && !shown.required,
    JSON.stringify(shown),
  );
}

// ── one recording ──
setVault({ GROQ: SECRET });
{
  const { s, calls } = speech();
  const r = await s.handleTranscribe(AUDIO, "audio/webm;codecs=opus");
  check("a recording comes back as words, trimmed", r.ok && r.text === SPOKEN, JSON.stringify(r));
  const c = calls[0];
  check(
    "it went to the one fixed address",
    calls.length === 1 && c.url === SPEECH_ENDPOINT && c.url.startsWith("https://api.groq.com/"),
    c?.url,
  );
  check(
    "the key went in the authorization header only",
    c.init.headers.authorization === `Bearer ${SECRET}` && Object.keys(c.init.headers).length === 1,
  );
  const form = c.init.body;
  check("the model asked is the configured one", form.get("model") === "whisper-large-v3-turbo", String(form.get("model")));
  check("no language is named, so the model finds it", !form.has("language"));
  const file = form.get("file");
  check(
    "the recording is sent as it was recorded",
    file && file.name === "speech.webm" && file.type === "audio/webm" && file.size === AUDIO.length,
    `${file?.name} ${file?.type} ${file?.size}`,
  );
  check("the file is the last field", [...form.keys()].at(-1) === "file", [...form.keys()].join(","));
  check("the state answer holds no key", !JSON.stringify(s.handleSpeechState()).includes(SECRET));
  const all = kept();
  check("nothing of the recording or the words is kept on disk", !all.includes(SPOKEN) && !all.includes(AUDIO.toString("latin1")));
}
for (const [type, name] of [
  ["audio/mp4", "speech.mp4"],
  ["audio/ogg; codecs=opus", "speech.ogg"],
  ["AUDIO/WAV", "speech.wav"],
]) {
  const { s, calls } = speech();
  await s.handleTranscribe(AUDIO, type);
  check(`a recording of type ${type} is sent as ${name}`, calls[0]?.init.body.get("file").name === name);
}

// ── what is refused before anything is sent ──
for (const [why, audio, type] of [
  ["a type that is not a recording", AUDIO, "text/html"],
  ["no type at all", AUDIO, ""],
  ["an empty recording", Buffer.alloc(0), "audio/webm"],
  ["a recording over the limit", Buffer.alloc(SPEECH_MAX_BYTES + 1), "audio/webm"],
]) {
  const { s, calls } = speech();
  const r = await s.handleTranscribe(audio, type);
  check(`${why} is refused and not sent`, !r.ok && r.reason === "bad-request" && calls.length === 0, JSON.stringify(r));
}

// ── the provider's refusals ──
{
  const { s } = speech(() => answer({ error: { message: `Invalid API Key ${SECRET} (also gsk_other-key-999)` } }, 401));
  const r = await s.handleTranscribe(AUDIO, "audio/webm");
  check("a refused account is said to be the account", !r.ok && r.reason === "blocked" && /provider/.test(r.error), JSON.stringify(r));
  check("no key is quoted back, the vault's or another", !r.error.includes(SECRET) && !/gsk_/.test(r.error), r.error);
}
{
  const { s } = speech(() => answer({ error: { message: "bad audio" } }, 400));
  const r = await s.handleTranscribe(AUDIO, "audio/webm");
  check("a refused recording is a failure with the reason", !r.ok && r.reason === "failed" && /bad audio/.test(r.error), JSON.stringify(r));
}
{
  const { s } = speech(() => {
    throw Object.assign(new Error("x"), { name: "TimeoutError" });
  });
  const r = await s.handleTranscribe(AUDIO, "audio/webm");
  check(
    "a provider that does not answer is a failure, not an exception",
    !r.ok && r.reason === "failed" && /timed out/.test(r.error),
    JSON.stringify(r),
  );
}
{
  const { s } = speech(() => answer({}));
  const r = await s.handleTranscribe(AUDIO, "audio/webm");
  check("an answer with no words is an empty text", r.ok && r.text === "", JSON.stringify(r));
}

// A key stored with a line break: fetch quotes the header it refuses, key and all (second review).
{
  const { s } = speech(() => {
    throw new TypeError('Headers.append: "Bearer KEY-WITH-A-BREAK\\n" is an invalid header value.');
  });
  const r = await s.handleTranscribe(AUDIO, "audio/webm");
  check("a refused header is not quoted with the key in it", r.ok === false && !JSON.stringify(r).includes("KEY-WITH"), JSON.stringify(r));
}

const failed = results.filter((r) => !r).length;
console.log(`\n${results.length - failed}/${results.length} checks passed`);
process.exit(failed ? 1 : 0);
