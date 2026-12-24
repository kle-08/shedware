// Dictation into the message box (issue #54), in a real browser. Two ways to hear are checked:
//   the browser's own speech recognition, with a stand-in: the test says what was "heard";
//   the OS's speech model: Chrome records from its built-in fake microphone with the real recorder, and the
//     orchestrator's two speech routes are answered by the test (the server side has its own test,
//     orchestrator/tests/speech-test.mjs). Nothing is sent to a speech service.
// Checked: the button is there only when the device can dictate; it sits inside the composer and covers
// nothing; the words go into the box where the caret was and are NOT sent; a second press stops; sending or
// typing while it listens or waits drops what comes after; a refused microphone and a refusing provider are
// said in words; the microphone is let go. Throwaway orchestrator + temp DB.
import { ISO_ENV } from "./iso.mjs";
import { chromium } from "playwright";
import { spawn } from "node:child_process";
import { fileURLToPath } from "node:url";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const HOST_WEB = fileURLToPath(new URL("..", import.meta.url));
const ORCH = fileURLToPath(new URL("../../orchestrator", import.meta.url));
const NODE = process.execPath.replace(/\/bin\/node$/, "");
const WEB_PORT = 8877,
  ORCH_PORT = 8878;
const DIR = mkdtempSync(join(tmpdir(), "pai-voice-"));
const SHOT = process.argv[2] || "";

const orch = spawn(`${NODE}/bin/node`, ["run.mjs"], {
  cwd: ORCH,
  env: {
    ...process.env,
    ...ISO_ENV,
    PORT: String(ORCH_PORT),
    PAI_DB: join(DIR, "t.db"),
    PAI_SKIN_STATE: DIR,
    PAI_ACTIVITY_LOG: join(DIR, "activity.log"),
    PAI_DEVICE_PUB: join(DIR, "device.pub"),
    PATH: `${NODE}/bin:${process.env.PATH}`,
  },
});
orch.stderr.on("data", () => {});
await new Promise((res, rej) => {
  const t = setTimeout(() => rej(new Error("orch timeout")), 8000);
  orch.stdout.on("data", (d) => d.toString().includes("orchestrator on") && (clearTimeout(t), res()));
});
const web = spawn("node", ["serve.mjs", String(WEB_PORT)], { cwd: HOST_WEB, env: { ...process.env, PAI_WEB_DIR: ISO_ENV.PAI_WEB_DIR } });
await new Promise((res, rej) => {
  const t = setTimeout(() => rej(new Error("web timeout")), 5000);
  web.stdout.on("data", (d) => d.toString().includes("serving at") && (clearTimeout(t), res()));
});

const results = [],
  errors = [];
const check = (n, c, e = "") => {
  results.push(!!c);
  console.log(`${c ? "ok  " : "FAIL"}  ${n}${e ? "  — " + e : ""}`);
};

// The stand-in: records what the shell asks of it, and lets the test deliver results and errors.
const fakeSpeech = () => {
  const w = /** @type {any} */ (window);
  w.__voice = { last: null, events: [] };
  class FakeRecognition {
    constructor() {
      this.calls = [];
      w.__voice.last = this;
    }
    start() {
      this.calls.push("start");
    }
    stop() {
      this.calls.push("stop");
      setTimeout(() => this.onend && this.onend({}), 0);
    }
    abort() {
      this.calls.push("abort");
      setTimeout(() => {
        if (this.onerror) this.onerror({ error: "aborted" });
        if (this.onend) this.onend({});
      }, 0);
    }
  }
  Object.defineProperty(window, "SpeechRecognition", { value: FakeRecognition, configurable: true });
  w.__say = (parts) =>
    w.__voice.last.onresult({ results: parts.map(([transcript, isFinal]) => Object.assign([{ transcript }], { isFinal })) });
  w.__fail = (error) => {
    w.__voice.last.onerror({ error });
    w.__voice.last.onend({});
  };
  document.addEventListener("pai-voice", (e) => w.__voice.events.push(/** @type {CustomEvent} */ (e).detail));
};
const noSpeech = () => {
  for (const k of ["SpeechRecognition", "webkitSpeechRecognition"])
    Object.defineProperty(window, k, { value: undefined, configurable: true });
};

// What the page did that the test cannot see from the DOM: the pai-voice events, and the microphone streams.
const watch = () => {
  const w = /** @type {any} */ (window);
  w.__seen = { events: [], streams: [] };
  document.addEventListener("pai-voice", (e) => w.__seen.events.push(/** @type {CustomEvent} */ (e).detail));
  const md = navigator.mediaDevices;
  if (!md) return;
  const real = md.getUserMedia.bind(md);
  md.getUserMedia = async (c) => {
    const stream = await real(c);
    w.__seen.streams.push(stream);
    return stream;
  };
};

// Chrome's own fake microphone, given without a permission prompt: the recorder under test is the real one.
const browser = await chromium.launch({
  channel: "chrome",
  headless: true,
  args: ["--use-fake-device-for-media-stream", "--use-fake-ui-for-media-stream"],
});
const CORS = {
  "access-control-allow-origin": `http://localhost:${WEB_PORT}`,
  "access-control-allow-credentials": "true",
  "access-control-allow-headers": "content-type, authorization",
};
const open = async (width, height, speech, touch = false, model = null) => {
  const ctx = await browser.newContext({ viewport: { width, height }, hasTouch: touch, isMobile: touch });
  await ctx.addInitScript((u) => {
    try {
      localStorage.setItem("orchUrl", u);
    } catch {}
  }, `http://localhost:${ORCH_PORT}`);
  await ctx.addInitScript(speech ? fakeSpeech : noSpeech);
  await ctx.addInitScript(watch);
  if (model) {
    // The orchestrator of this box has no key for the speech model: the test answers for one that has.
    const json = (r, body) => r.fulfill({ status: 200, headers: CORS, contentType: "application/json", body: JSON.stringify(body) });
    await ctx.route(`http://localhost:${ORCH_PORT}/speech`, (r) => json(r, { ok: true, available: true }));
    await ctx.route(`http://localhost:${ORCH_PORT}/speech/transcribe`, async (r) => {
      const req = r.request();
      if (req.method() === "OPTIONS") return r.fulfill({ status: 204, headers: CORS });
      model.sent.push({ type: req.headers()["content-type"], bytes: (req.postDataBuffer() || Buffer.alloc(0)).length });
      await new Promise((res) => setTimeout(res, 600)); // long enough to see the button wait
      return json(r, model.reply);
    });
  }
  const page = await ctx.newPage();
  page.on("pageerror", (e) => errors.push("pageerror: " + e.message));
  await page.goto(`http://localhost:${WEB_PORT}`, { waitUntil: "load" });
  await page.locator("#rail .rail-settings").waitFor({ state: "attached", timeout: 12000 });
  await page.waitForTimeout(800);
  return { ctx, page };
};
const state = (page) =>
  page.evaluate(() => ({
    value: /** @type {HTMLTextAreaElement} */ (document.querySelector("#say-input")).value,
    pressed: document.querySelector("#voice-btn").getAttribute("aria-pressed"),
    busy: document.querySelector("#voice-btn").getAttribute("aria-busy"),
    osBusy: document.querySelector("#os").classList.contains("voice-busy"),
    label: document.querySelector("#voice-btn").getAttribute("aria-label"),
    osClass: document.querySelector("#os").classList.contains("voice-on"),
    calls: /** @type {any} */ (window).__voice?.last?.calls.join(",") || "",
    lang: /** @type {any} */ (window).__voice?.last?.lang || "",
    userTurns: document.querySelectorAll("#may-thread .turn.user").length,
    toasts: [...document.querySelectorAll("#toasts .toast")].map((n) => n.textContent).join(" | "),
  }));
// The button's box against the composer's and against every other control in it.
const layout = (page) =>
  page.evaluate(() => {
    const box = (s) => document.querySelector(s).getBoundingClientRect();
    const v = box("#voice-btn"),
      c = box(".may-composer");
    const apart = (a, b) => a.right <= b.left + 0.5 || b.right <= a.left + 0.5 || a.bottom <= b.top + 0.5 || b.bottom <= a.top + 0.5;
    return {
      size: `${Math.round(v.width)}x${Math.round(v.height)}`,
      inside: v.left >= c.left && v.right <= c.right && v.top >= c.top && v.bottom <= c.bottom,
      clear: ["#attach-btn", "#may-settings", "#say-row .snd", "#say-input", "#may-thread"].filter((s) => !apart(v, box(s))),
    };
  });
const say = (page, parts) => page.evaluate((p) => /** @type {any} */ (window).__say(p), parts);

try {
  // ── a browser that cannot recognise speech ──
  const plain = await open(1300, 800, false);
  check("no speech recognition in the browser: no microphone button", !(await plain.page.locator("#voice-btn").isVisible()));
  await plain.ctx.close();

  // ── a desktop ──
  const { ctx, page } = await open(1300, 800, true);
  check("with speech recognition the button is on screen", await page.locator("#voice-btn").isVisible());
  let l = await layout(page);
  check("it is inside the composer", l.inside && l.size === "34x34", l.size);
  check("it covers no other control, the field or the thread", l.clear.length === 0, l.clear.join(" "));
  let s = await state(page);
  check("it is named in the OS language and not pressed", s.label === "Dictate" && s.pressed === "false", `${s.label} ${s.pressed}`);

  await page.locator("#say-input").fill("Hello");
  await page.locator("#voice-btn").click();
  s = await state(page);
  check("a press starts recognition in the OS language", s.calls === "start" && s.lang === "en-US", `${s.calls} ${s.lang}`);
  check("the button, and #os, show that it listens", s.pressed === "true" && s.osClass && s.label === "Stop dictating", JSON.stringify(s));
  await say(page, [["how are", false]]);
  s = await state(page);
  check("words appear in the box as they are heard", s.value === "Hello how are", s.value);
  await say(page, [["how are you", true]]);
  s = await state(page);
  check("the final words replace the provisional ones", s.value === "Hello how are you", s.value);
  check("nothing was sent", s.userTurns === 0, String(s.userTurns));
  const ev = await page.evaluate(() => /** @type {any} */ (window).__seen.events);
  check(
    "a pai-voice event carries the state and the words (for a skin)",
    ev.some((e) => e.state === "listening" && e.text === "how are you"),
    JSON.stringify(ev.slice(-2)),
  );
  if (SHOT) await page.screenshot({ path: SHOT });
  await page.locator("#voice-btn").click();
  await page.waitForTimeout(100);
  s = await state(page);
  check("a second press stops it", s.calls === "start,stop" && s.pressed === "false" && !s.osClass, JSON.stringify(s));
  check("the words stay in the box to be edited", s.value === "Hello how are you", s.value);

  // The caret was in the middle of the text.
  await page.locator("#say-input").fill("AB");
  await page.evaluate(() => /** @type {HTMLTextAreaElement} */ (document.querySelector("#say-input")).setSelectionRange(1, 1));
  await page.locator("#voice-btn").click();
  await say(page, [[" x ", true]]);
  s = await state(page);
  check("words go where the caret was, one space apart", s.value === "A x B", JSON.stringify(s.value));
  await page.locator("#voice-btn").click();
  await page.waitForTimeout(100);

  // The chat is hidden while it listens: the stop control is gone with it, so listening ends there (it went
  // on, the room's sound going to the browser vendor's service with nothing on screen to end it).
  await page.locator("#voice-btn").click();
  await page.waitForTimeout(100);
  await page.locator("#may-hide").click();
  await page.waitForTimeout(200);
  s = await state(page);
  check("hiding the chat ends dictation", s.calls === "start,abort" && s.pressed === "false" && !s.osClass, JSON.stringify(s));
  await page.locator("#may-show").click();
  await page.waitForTimeout(300);

  // Sending while it listens.
  await page.locator("#say-input").fill("");
  await page.locator("#voice-btn").click();
  await say(page, [["send this", false]]);
  await page.locator("#say-input").press("Enter");
  await page.waitForTimeout(150);
  s = await state(page);
  check("sending stops dictation", s.calls === "start,abort" && s.pressed === "false", JSON.stringify(s));
  await say(page, [["send this again", true]]);
  s = await state(page);
  check("words heard after the message was sent do not refill the box", s.value === "", JSON.stringify(s.value));
  check("the message itself was sent once", s.userTurns === 1, String(s.userTurns));

  // Typing while it listens.
  await page.locator("#voice-btn").click();
  await say(page, [["spoken", true]]);
  await page.locator("#say-input").pressSequentially("!");
  await page.waitForTimeout(100);
  s = await state(page);
  check(
    "typing stops dictation and keeps what was typed",
    s.calls === "start,abort" && s.pressed === "false" && s.value === "spoken!",
    JSON.stringify(s),
  );
  await page.locator("#say-input").fill("");

  // Errors.
  await page.locator("#voice-btn").click();
  await page.evaluate(() => /** @type {any} */ (window).__fail("no-speech"));
  s = await state(page);
  check("silence ends dictation with no message", s.pressed === "false" && s.toasts === "", s.toasts);
  await page.locator("#voice-btn").click();
  await page.evaluate(() => /** @type {any} */ (window).__fail("not-allowed"));
  s = await state(page);
  check("a refused microphone is said in words", s.pressed === "false" && /microphone/.test(s.toasts), s.toasts);

  const pure = await page.evaluate(async () => {
    const m = await import("/js/voice.js");
    return [m.withDictation("", " hi ", ""), m.withDictation("a ", "b", " c"), m.withDictation("a", "", "c")];
  });
  check("joining adds no space that is already there", pure[0] === "hi" && pure[1] === "a b c" && pure[2] === "ac", JSON.stringify(pure));
  // The OS in Vietnamese.
  await page.evaluate(async () => (await import("/js/lang.js")).setLang("vi"));
  await page.locator("#voice-btn").click();
  s = await state(page);
  check(
    "in Vietnamese it listens for Vietnamese, and the button says so",
    s.lang === "vi-VN" && s.label === "Dừng nghe",
    `${s.lang} ${s.label}`,
  ); // i18n-ok: the Vietnamese label the test expects
  await page.locator("#voice-btn").click();
  await page.waitForTimeout(100);
  await ctx.close();

  // ── the OS's speech model: a browser with no speech recognition of its own, an orchestrator with a key ──
  const model = { sent: [], reply: { ok: true, text: " xin chao, open the calendar " } };
  const m = await open(1300, 800, false, false, model);
  const mp = m.page;
  const micsLive = () =>
    mp.evaluate(
      () => /** @type {any} */ (window).__seen.streams.flatMap((st) => st.getTracks()).filter((tr) => tr.readyState === "live").length,
    );
  check("speech model: the button is there without the browser's recognition", await mp.locator("#voice-btn").isVisible());
  const turns0 = (await state(mp)).userTurns; // the thread already holds what the test sent above
  await mp.locator("#say-input").fill("Hello");
  await mp.locator("#voice-btn").click();
  await mp.waitForFunction(() => document.querySelector("#voice-btn").getAttribute("aria-pressed") === "true", null, { timeout: 5000 });
  s = await state(mp);
  check(
    "speech model: a press records, and the button and #os show it",
    s.pressed === "true" && s.osClass && s.label === "Stop dictating",
    JSON.stringify(s),
  );
  check("speech model: the microphone is in use", (await micsLive()) === 1, String(await micsLive()));
  await mp.waitForTimeout(700);
  await mp.locator("#voice-btn").click();
  await mp.waitForFunction(() => document.querySelector("#voice-btn").getAttribute("aria-busy") === "true", null, { timeout: 5000 });
  s = await state(mp);
  check(
    "speech model: after the stop the button waits for the words",
    s.pressed === "false" && s.osBusy && s.label === "Turning speech into text…",
    JSON.stringify(s),
  );
  check("speech model: the microphone is let go at the stop", (await micsLive()) === 0, String(await micsLive()));
  await mp.waitForFunction(() => document.querySelector("#voice-btn").getAttribute("aria-busy") === "false", null, { timeout: 5000 });
  s = await state(mp);
  check("speech model: the words are put where the caret was", s.value === "Hello xin chao, open the calendar", JSON.stringify(s.value));
  check("speech model: nothing was sent to the assistant", s.userTurns === turns0 && !s.osBusy && s.pressed === "false", JSON.stringify(s));
  check(
    "speech model: one recording went to the orchestrator, as the recorder made it",
    model.sent.length === 1 && /^audio\/(webm|mp4|ogg)$/.test(model.sent[0].type) && model.sent[0].bytes > 200,
    JSON.stringify(model.sent),
  );
  const mev = (await mp.evaluate(() => /** @type {any} */ (window).__seen.events)).map((e) => e.state + (e.text ? ":" + e.text : ""));
  check(
    "speech model: pai-voice says asking, listening, transcribing, then idle with the words",
    mev.join(" > ") === "asking > listening > transcribing > idle:xin chao, open the calendar",
    mev.join(" > "),
  );
  if (SHOT) {
    await mp.locator("#voice-btn").click();
    await mp.waitForTimeout(400);
    await mp.locator("#voice-btn").click();
    await mp.waitForFunction(() => document.querySelector("#voice-btn").getAttribute("aria-busy") === "true");
    await mp.screenshot({ path: SHOT.replace(/\.png$/, "-busy.png") });
    await mp.waitForFunction(() => document.querySelector("#voice-btn").getAttribute("aria-busy") === "false");
    model.sent.length = 1;
  }

  // The message is sent while the words are on their way.
  await mp.locator("#say-input").fill("note");
  await mp.locator("#voice-btn").click();
  await mp.waitForFunction(() => document.querySelector("#voice-btn").getAttribute("aria-pressed") === "true");
  await mp.waitForTimeout(400);
  await mp.locator("#voice-btn").click();
  await mp.waitForFunction(() => document.querySelector("#voice-btn").getAttribute("aria-busy") === "true");
  await mp.locator("#say-input").press("Enter");
  s = await state(mp);
  check("speech model: sending while it waits ends the wait", s.busy === "false" && !s.osBusy && s.value === "", JSON.stringify(s));
  await mp.waitForTimeout(1000);
  s = await state(mp);
  check(
    "speech model: words that come back after the message was sent are dropped",
    s.value === "" && s.userTurns === turns0 + 1,
    JSON.stringify(s),
  );

  // Typing while it records.
  const before = model.sent.length;
  await mp.locator("#voice-btn").click();
  await mp.waitForFunction(() => document.querySelector("#voice-btn").getAttribute("aria-pressed") === "true");
  await mp.waitForTimeout(300);
  await mp.locator("#say-input").pressSequentially("typed");
  await mp.waitForTimeout(900);
  s = await state(mp);
  check(
    "speech model: typing drops the recording; it is not sent",
    s.pressed === "false" && s.value === "typed" && model.sent.length === before,
    `${JSON.stringify(s.value)} ${model.sent.length - before}`,
  );
  check("speech model: and the microphone is let go", (await micsLive()) === 0, String(await micsLive()));
  await mp.locator("#say-input").fill("");

  // A press while the words are on their way must not throw them away (it did: the press dropped the
  // session, the answer was discarded without a word, the box stayed empty).
  let sentBefore = model.sent.length;
  await mp.locator("#voice-btn").click();
  await mp.waitForFunction(() => document.querySelector("#voice-btn").getAttribute("aria-pressed") === "true");
  await mp.waitForTimeout(400);
  await mp.locator("#voice-btn").click();
  await mp.waitForFunction(() => document.querySelector("#voice-btn").getAttribute("aria-busy") === "true");
  await mp.locator("#voice-btn").click();
  s = await state(mp);
  check(
    "speech model: a press while the words are on their way changes nothing",
    s.busy === "true" && s.pressed === "false",
    JSON.stringify(s),
  );
  await mp.waitForFunction(() => document.querySelector("#voice-btn").getAttribute("aria-busy") === "false", null, { timeout: 5000 });
  s = await state(mp);
  check(
    "speech model: …and the words still arrive, from one recording",
    s.value === "xin chao, open the calendar" && model.sent.length === sentBefore + 1 && (await micsLive()) === 0,
    `${JSON.stringify(s.value)} sent ${model.sent.length - sentBefore}`,
  );
  await mp.locator("#say-input").fill("");

  // While the browser asks for the microphone the button waits, and a press does not cancel the request.
  await mp.evaluate(() => {
    const real = navigator.mediaDevices.getUserMedia.bind(navigator.mediaDevices);
    /** @type {any} */ (window).__realGum = real;
    navigator.mediaDevices.getUserMedia = (c) => new Promise((res) => setTimeout(() => res(real(c)), 900));
  });
  await mp.locator("#voice-btn").click();
  await mp.waitForTimeout(200);
  s = await state(mp);
  check(
    "speech model: while the browser asks for the microphone the button waits, and says so",
    s.busy === "true" && s.pressed === "false" && s.label === "Waiting for the microphone…",
    JSON.stringify(s),
  );
  await mp.locator("#voice-btn").click();
  await mp
    .waitForFunction(() => document.querySelector("#voice-btn").getAttribute("aria-pressed") === "true", null, { timeout: 5000 })
    .catch(() => {});
  s = await state(mp);
  check(
    "speech model: a press during the request does not cancel it: it then listens",
    s.pressed === "true" && (await micsLive()) === 1,
    JSON.stringify(s),
  );
  await mp.evaluate(() => (navigator.mediaDevices.getUserMedia = /** @type {any} */ (window).__realGum));
  await mp.locator("#voice-btn").click(); // end that recording; its words are not what the next checks are about
  await mp.waitForFunction(() => {
    const b = document.querySelector("#voice-btn");
    return b.getAttribute("aria-busy") === "false" && b.getAttribute("aria-pressed") === "false";
  });
  await mp.locator("#say-input").fill("");

  // The chat is hidden while it records: the only stop control goes with it, so the recording ends there.
  sentBefore = model.sent.length;
  if ((await state(mp)).pressed !== "true") {
    await mp.locator("#voice-btn").click();
    await mp.waitForFunction(() => document.querySelector("#voice-btn").getAttribute("aria-pressed") === "true");
  }
  await mp.waitForTimeout(300);
  await mp.locator("#may-hide").click();
  await mp.waitForTimeout(1200);
  s = await state(mp);
  check(
    "speech model: hiding the chat ends the recording and lets the microphone go",
    s.pressed === "false" && !s.osClass && (await micsLive()) === 0,
    `${JSON.stringify(s.pressed)} mics ${await micsLive()}`,
  );
  check(
    "speech model: …and nothing is sent or written",
    model.sent.length === sentBefore && s.value === "",
    `${model.sent.length - sentBefore} ${JSON.stringify(s.value)}`,
  );
  await mp.locator("#may-show").click();
  await mp.waitForTimeout(400);

  // The provider refuses.
  model.reply = { ok: false, reason: "blocked", error: "The speech model's provider is refusing this account (Invalid API Key)." };
  await mp.locator("#voice-btn").click();
  await mp.waitForFunction(() => document.querySelector("#voice-btn").getAttribute("aria-pressed") === "true");
  await mp.waitForTimeout(300);
  await mp.locator("#voice-btn").click();
  await mp.waitForFunction(() => /refusing this account/.test(document.querySelector("#toasts").textContent), null, { timeout: 5000 });
  s = await state(mp);
  check(
    "speech model: a refusal of the provider is said in its words, and the box is left alone",
    s.value === "" && s.busy === "false",
    JSON.stringify(s),
  );

  // The microphone is refused.
  await mp.waitForTimeout(4200); // the last message goes away
  await mp.evaluate(() => {
    navigator.mediaDevices.getUserMedia = () => Promise.reject(new DOMException("no", "NotAllowedError"));
  });
  await mp.locator("#voice-btn").click();
  await mp.waitForTimeout(300);
  s = await state(mp);
  check("speech model: a refused microphone is said in words", s.pressed === "false" && /microphone/.test(s.toasts), s.toasts);
  await m.ctx.close();

  // ── a touch phone ──
  const phone = await open(390, 780, true, true);
  await phone.page.locator("#may-show").click();
  await phone.page.waitForTimeout(300);
  check("phone: the button is on screen in the chat", await phone.page.locator("#voice-btn").isVisible());
  l = await layout(phone.page);
  check("phone: inside the composer, covering nothing", l.inside && l.clear.length === 0, `${l.size} ${l.clear.join(" ")}`);
  await phone.page.locator("#voice-btn").tap();
  await say(phone.page, [["xin chao", true]]);
  s = await state(phone.page);
  check("phone: a tap dictates into the box", s.value === "xin chao" && s.pressed === "true", JSON.stringify(s));
  if (SHOT) await phone.page.screenshot({ path: SHOT.replace(/\.png$/, "-phone.png") });
  await phone.ctx.close();

  check("no page errors", errors.length === 0, errors.join(" | "));
} catch (e) {
  check("exception", false, String(e).split("\n")[0]);
} finally {
  await browser.close();
  web.kill();
  orch.kill();
  rmSync(DIR, { recursive: true, force: true });
}
const pass = results.filter(Boolean).length;
console.log(`\n${pass}/${results.length} checks passed`);
process.exit(pass === results.length ? 0 : 1);
