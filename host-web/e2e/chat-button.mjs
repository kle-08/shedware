// The chat button (js/chat-button.js, issue #62 and dictation from the button), in a real browser. One button,
// three gestures: a press opens the chat, a drag moves the button (it settles on the nearer side edge and is
// there again after a reload), a press held in place hears the owner until the release. What was heard is
// shown in a bubble to be sent, corrected in the chat, or dropped; nothing is sent before that. Ctrl+Space
// does the same from the keyboard. Checked with the browser's recognition (a stand-in: the test says what was
// "heard") and with the OS's speech model (Chrome's fake microphone, the real recorder, the orchestrator's
// routes answered by the test). Throwaway orchestrator + temp DB.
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
const WEB_PORT = 8887,
  ORCH_PORT = 8888;
const DIR = mkdtempSync(join(tmpdir(), "pai-chatbtn-"));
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
const st = (page) =>
  page.evaluate(() => {
    const btn = document.querySelector("#may-show").getBoundingClientRect();
    const b = /** @type {HTMLElement} */ (document.querySelector("#voice-bubble"));
    const br = b.getBoundingClientRect();
    const os = document.querySelector("#os").classList;
    return {
      chat: os.contains("phone") ? os.contains("chat-open") : !os.contains("dock-hidden"),
      btn: {
        left: Math.round(btn.left),
        top: Math.round(btn.top),
        right: Math.round(window.innerWidth - btn.right),
        w: Math.round(btn.width),
      },
      idle: document.querySelector("#may-show").classList.contains("idle"),
      voice: document.querySelector("#may-show").getAttribute("data-voice") || "",
      title: document.querySelector("#may-show").getAttribute("title"),
      bubble: b.hidden ? "" : b.dataset.state,
      text: b.hidden ? "" : document.querySelector("#voice-bubble-text").textContent,
      acts: !b.hidden && getComputedStyle(document.querySelector(".voice-bubble-acts")).display !== "none",
      inView: b.hidden || (br.left >= 0 && br.top >= 0 && br.right <= window.innerWidth && br.bottom <= window.innerHeight),
      apart: b.hidden || br.right <= btn.left || br.left >= btn.right || br.bottom <= btn.top || br.top >= btn.bottom,
      calls: /** @type {any} */ (window).__voice?.last?.calls.join(",") || "",
      box: /** @type {HTMLTextAreaElement} */ (document.querySelector("#say-input")).value,
      pressed: document.querySelector("#voice-btn").getAttribute("aria-pressed"),
      userTurns: [...document.querySelectorAll("#may-thread .turn.user")].map((n) => n.textContent.trim()),
      place: localStorage.getItem("chatButton.place"),
    };
  });
const say = (page, parts) => page.evaluate((p) => /** @type {any} */ (window).__say(p), parts);
const centre = async (page) => {
  const r = await page.locator("#may-show").boundingBox();
  return { x: r.x + r.width / 2, y: r.y + r.height / 2 };
};
/** Press the button, keep still for `ms`, and (unless told not to) let go. */
const hold = async (page, ms, release = true) => {
  const c = await centre(page);
  await page.mouse.move(c.x, c.y);
  await page.mouse.down();
  await page.waitForTimeout(ms);
  if (release) await page.mouse.up();
};
// The dock's state is the orchestrator's: a later page of this test may open with the chat already hidden.
const hideChat = async (page) => {
  if (!(await st(page)).chat) return;
  await page.locator("#may-hide").click();
  await page.waitForTimeout(300);
};

try {
  // ── a desktop, the browser's recognition ──
  const { ctx, page } = await open(1300, 800, true);
  await hideChat(page);
  let s = await st(page);
  check(
    "with the chat hidden the button is on screen, at the right edge",
    !s.chat && (await page.locator("#may-show").isVisible()) && s.btn.right === 16,
    JSON.stringify(s.btn),
  );
  check(
    "its title says what it does on a device that can hear",
    s.title === "Assistant: press to open, hold to speak, drag to move",
    String(s.title),
  );

  await page.locator("#may-show").click();
  await page.waitForTimeout(300);
  check("a press opens the chat", (await st(page)).chat);
  await hideChat(page);

  // A press that trembles a few pixels is still a press.
  let c = await centre(page);
  await page.mouse.move(c.x, c.y);
  await page.mouse.down();
  await page.mouse.move(c.x + 3, c.y - 3);
  await page.mouse.up();
  await page.waitForTimeout(300);
  check("a press that moves a few pixels still opens the chat", (await st(page)).chat);
  await hideChat(page);

  // Drag it to the upper left.
  c = await centre(page);
  await page.mouse.move(c.x, c.y);
  await page.mouse.down();
  await page.mouse.move(c.x - 200, c.y - 100, { steps: 4 });
  await page.mouse.move(180, 220, { steps: 6 });
  await page.mouse.up();
  await page.waitForTimeout(500);
  s = await st(page);
  check(
    "a drag moves the button; it settles on the nearer side edge, at the height it was dropped",
    s.btn.left === 16 && Math.abs(s.btn.top - 196) <= 3,
    JSON.stringify(s.btn),
  );
  check(
    "a drag does not open the chat, and hears nothing",
    !s.chat && s.calls === "" && s.bubble === "",
    JSON.stringify({ chat: s.chat, calls: s.calls, bubble: s.bubble }),
  );
  check("the place is stored on this device", /"side":"left"/.test(String(s.place)), String(s.place));
  await page.reload({ waitUntil: "load" });
  await page.locator("#rail .rail-settings").waitFor({ state: "attached", timeout: 12000 });
  await page.waitForTimeout(800);
  s = await st(page);
  check(
    "after a reload the button is where it was left",
    s.btn.left === 16 && Math.abs(s.btn.top - 196) <= 3 && !s.chat,
    JSON.stringify(s.btn),
  );

  // Hold to speak.
  const turns0 = s.userTurns.length;
  await hold(page, 900, false);
  s = await st(page);
  check(
    "a press held in place starts hearing, without opening the chat",
    s.calls === "start" && !s.chat && s.bubble === "listening" && s.voice === "listening",
    JSON.stringify(s),
  );
  check(
    "the bubble says it is listening, beside the button and inside the window",
    s.text === "Listening…" && s.inView && s.apart && !s.acts,
    JSON.stringify(s),
  );
  await say(page, [["open the ", false]]);
  s = await st(page);
  check("the words appear in the bubble while speaking", s.text === "open the" && s.bubble === "listening", JSON.stringify(s.text));
  // The finger wanders while it hears: that is not a drag.
  c = await centre(page);
  await page.mouse.move(c.x + 60, c.y + 40, { steps: 3 });
  await say(page, [["open the calendar", true]]);
  await page.mouse.up();
  await page.waitForTimeout(300);
  s = await st(page);
  check("letting go stops hearing", s.calls === "start,stop" && s.voice === "review", JSON.stringify(s));
  check("moving while it hears does not move the button", s.btn.left === 16 && Math.abs(s.btn.top - 196) <= 3, JSON.stringify(s.btn));
  check(
    "the words are shown to be read, with what to do next",
    s.bubble === "review" && s.text === "open the calendar" && s.acts && s.inView,
    JSON.stringify(s),
  );
  check(
    "nothing is sent, the chat stays closed, the box stays empty",
    s.userTurns.length === turns0 && !s.chat && s.box === "",
    JSON.stringify(s),
  );

  await page.locator("#voice-bubble-send").click();
  await page.waitForTimeout(500);
  s = await st(page);
  check(
    "Send sends exactly those words, once",
    s.userTurns.length === turns0 + 1 && String(s.userTurns.at(-1)).startsWith("open the calendar") && s.bubble === "",
    JSON.stringify(s.userTurns),
  );
  check("…and still does not open the chat", !s.chat);

  // Edit: the words go to the message box.
  await hold(page, 900, false);
  await say(page, [["remind me tomorow", true]]);
  await page.mouse.up();
  await page.waitForTimeout(300);
  await page.locator("#voice-bubble-edit").click();
  await page.waitForTimeout(400);
  s = await st(page);
  check(
    "Edit opens the chat with the words in the box, unsent",
    s.chat && s.box === "remind me tomorow" && s.bubble === "" && s.userTurns.length === turns0 + 1,
    JSON.stringify(s),
  );
  await page.locator("#say-input").fill("");
  await hideChat(page);

  // Cancel.
  await hold(page, 900, false);
  await say(page, [["never mind", true]]);
  await page.mouse.up();
  await page.waitForTimeout(300);
  await page.locator("#voice-bubble-cancel").click();
  await page.waitForTimeout(300);
  s = await st(page);
  check("Cancel drops the words", s.bubble === "" && s.userTurns.length === turns0 + 1 && s.box === "" && !s.chat, JSON.stringify(s));

  // A hold that ends just after hearing began was a slip.
  await hold(page, 420);
  await page.waitForTimeout(300);
  s = await st(page);
  check(
    "a hold let go at once keeps nothing and opens nothing",
    s.calls === "start,abort" && s.bubble === "" && !s.chat,
    JSON.stringify(s),
  );

  // The keyboard.
  await page.mouse.move(600, 400);
  await page.keyboard.press("Control+Space");
  await page.waitForTimeout(200);
  s = await st(page);
  check("Ctrl+Space starts hearing with the chat closed", s.calls === "start" && s.bubble === "listening" && !s.chat, JSON.stringify(s));
  await say(page, [["by keyboard", true]]);
  await page.keyboard.press("Control+Space");
  await page.waitForTimeout(300);
  s = await st(page);
  check("Ctrl+Space again stops, and the words wait to be read", s.bubble === "review" && s.text === "by keyboard", JSON.stringify(s));
  check("the focus is on Send", await page.evaluate(() => document.activeElement?.id === "voice-bubble-send"));
  await page.keyboard.press("Escape");
  await page.waitForTimeout(200);
  s = await st(page);
  check("Escape drops them", s.bubble === "" && s.userTurns.length === turns0 + 1, JSON.stringify(s));
  await page.locator("#may-show").click();
  await page.waitForTimeout(300);
  await page.keyboard.press("Control+Space");
  await page.waitForTimeout(200);
  s = await st(page);
  check("with the chat open Ctrl+Space dictates into the message box instead", s.pressed === "true" && s.bubble === "", JSON.stringify(s));
  await page.keyboard.press("Control+Space");
  await page.waitForTimeout(200);
  check("…and stops it", (await st(page)).pressed === "false");
  await hideChat(page);

  // ── what a review found (2026-12-24) ──
  // A drag while words wait to be read throws nothing away, and the bubble goes with the button.
  await hold(page, 900, false);
  await say(page, [["keep these words", true]]);
  await page.mouse.up();
  await page.waitForTimeout(300);
  c = await centre(page);
  await page.mouse.move(c.x, c.y);
  await page.mouse.down();
  await page.mouse.move(700, 300, { steps: 5 });
  await page.mouse.move(1200, 30, { steps: 5 });
  await page.mouse.up();
  await page.waitForTimeout(400);
  s = await st(page);
  check("a drag keeps the words that wait to be read", s.bubble === "review" && s.text === "keep these words", JSON.stringify(s));
  check("…and the bubble follows the button", s.btn.right === 16 && s.inView && s.apart, JSON.stringify(s.btn));
  await page.locator("#voice-bubble-cancel").click();

  // The button is near the top: a long text must grow downwards, inside the window.
  await hold(page, 900, false);
  await say(page, [["a long sentence ".repeat(30), true]]);
  await page.mouse.up();
  await page.waitForTimeout(300);
  s = await st(page);
  check(
    "with the button near the top the bubble grows downwards and stays inside the window",
    s.bubble === "review" && s.inView && s.btn.top < 60,
    JSON.stringify(s.btn),
  );
  await page.locator("#voice-bubble-cancel").click();

  // The button loses the press without a release (it was hidden under the pointer).
  await hold(page, 900, false);
  await say(page, [["lost the press", true]]);
  await page.evaluate(() =>
    document.querySelector("#may-show").dispatchEvent(new PointerEvent("lostpointercapture", { pointerId: 1, bubbles: true })),
  );
  await page.waitForTimeout(300);
  s = await st(page);
  check(
    "a press that is lost without a release stops hearing and keeps the words",
    s.calls === "start,stop" && s.bubble === "review" && s.text === "lost the press",
    JSON.stringify(s),
  );
  await page.mouse.up();
  await page.locator("#voice-bubble-cancel").click();
  await page.locator("#may-show").click();
  await page.waitForTimeout(300);
  check("…and the button still answers a press afterwards", (await st(page)).chat);
  await hideChat(page);

  // A session thrown away from elsewhere (the page is leaving, a message was sent) leaves no bubble behind.
  await page.mouse.move(600, 400);
  await page.keyboard.press("Control+Space");
  await page.waitForTimeout(200);
  await say(page, [["old words", false]]);
  await page.evaluate(() => window.dispatchEvent(new Event("pagehide")));
  await page.waitForTimeout(300);
  s = await st(page);
  check(
    "words thrown away elsewhere are not offered to be sent",
    s.bubble === "" && s.voice === "" && s.calls === "start,abort",
    JSON.stringify(s),
  );

  // The chat is opened while words wait: they go to the message box, and no bubble lies over the chat.
  await hold(page, 900, false);
  await say(page, [["into the box", true]]);
  await page.mouse.up();
  await page.waitForTimeout(300);
  await page.locator("#may-show").click();
  await page.waitForTimeout(400);
  s = await st(page);
  check(
    "opening the chat moves the waiting words into the message box",
    s.chat && s.bubble === "" && s.box === "into the box",
    JSON.stringify(s),
  );
  await page.locator("#say-input").fill("");

  // A file waits in the composer: Send from the bubble does not take it along, and says so.
  await page
    .locator("#attach-input")
    .setInputFiles({ name: "private-notes.txt", mimeType: "text/plain", buffer: Buffer.from("not for this message") });
  await page.waitForTimeout(300);
  const pendingFiles = () => page.evaluate(async () => (await import("/js/state.js")).S.pendingFiles.map((f) => f.name));
  check("(a file is waiting in the composer)", (await pendingFiles()).join() === "private-notes.txt", (await pendingFiles()).join());
  await hideChat(page);
  const turnsF = (await st(page)).userTurns.length;
  await hold(page, 900, false);
  await say(page, [["what time is it", true]]);
  await page.mouse.up();
  await page.waitForTimeout(300);
  const note = await page.evaluate(() => {
    const n = /** @type {HTMLElement} */ (document.querySelector("#voice-bubble-note"));
    return n.hidden ? "" : n.textContent;
  });
  check("the bubble says a waiting file is not sent from here", /1 file\(s\) waiting in the chat will not be sent/.test(note), note);
  await page.locator("#voice-bubble-send").click();
  await page.waitForTimeout(700);
  s = await st(page);
  const lastTurn = await page.evaluate(() => {
    const n = [...document.querySelectorAll("#may-thread .turn.user")].at(-1);
    return { text: n?.textContent || "", html: n?.innerHTML || "" };
  });
  check(
    "Send sends the words only: the file is not in the message and still waits in the composer",
    s.userTurns.length === turnsF + 1 &&
      lastTurn.text.startsWith("what time is it") &&
      !/private-notes/.test(lastTurn.html) &&
      (await pendingFiles()).join() === "private-notes.txt",
    JSON.stringify({ last: lastTurn.text, pending: await pendingFiles() }),
  );
  await page.locator("#may-show").click();
  await page.waitForTimeout(300);
  await page.locator("#attach-clear").click();
  await hideChat(page);

  // Left alone, it fades.
  await page.mouse.move(600, 400);
  await page.waitForTimeout(4600);
  check("left alone for a few seconds the button fades", (await st(page)).idle);
  c = await centre(page);
  await page.mouse.move(c.x, c.y);
  await page.waitForTimeout(150);
  check("the pointer over it brings it back", !(await st(page)).idle);
  await ctx.close();

  // ── a desktop, the OS's speech model ──
  const model = { sent: [], reply: { ok: true, text: "xin chao, open the calendar" } };
  const m = await open(1300, 800, false, false, model);
  const mp = m.page;
  await hideChat(mp);
  const micsLive = () =>
    mp.evaluate(
      () => /** @type {any} */ (window).__seen.streams.flatMap((x) => x.getTracks()).filter((tr) => tr.readyState === "live").length,
    );
  await hold(mp, 400, false);
  await mp.waitForFunction(() => document.querySelector("#may-show").getAttribute("data-voice") === "listening", null, { timeout: 5000 });
  check("speech model: a hold records", (await micsLive()) === 1 && (await st(mp)).bubble === "listening");
  await mp.waitForTimeout(700);
  await mp.mouse.up();
  await mp.waitForFunction(
    () => /** @type {HTMLElement} */ (document.querySelector("#voice-bubble")).dataset.state === "transcribing",
    null,
    { timeout: 5000 },
  );
  s = await st(mp);
  check(
    "speech model: after the release the bubble says the words are being worked out",
    s.text === "Turning speech into text…" && !s.acts,
    JSON.stringify(s),
  );
  await mp.waitForFunction(() => /** @type {HTMLElement} */ (document.querySelector("#voice-bubble")).dataset.state === "review", null, {
    timeout: 5000,
  });
  s = await st(mp);
  check(
    "speech model: the words come back into the bubble, and the microphone is let go",
    s.text === "xin chao, open the calendar" && s.acts && (await micsLive()) === 0 && !s.chat,
    JSON.stringify(s),
  );
  check("speech model: one recording was sent", model.sent.length === 1 && model.sent[0].bytes > 200, JSON.stringify(model.sent));
  await mp.locator("#voice-bubble-cancel").click();
  // Ctrl+Space, or a second hold, while the words are on their way: nothing is thrown away, nothing opens.
  await mp.mouse.move(600, 400);
  await mp.keyboard.press("Control+Space");
  await mp.waitForFunction(() => document.querySelector("#may-show").getAttribute("data-voice") === "listening", null, { timeout: 5000 });
  await mp.waitForTimeout(600);
  await mp.keyboard.press("Control+Space");
  await mp.waitForFunction(
    () => /** @type {HTMLElement} */ (document.querySelector("#voice-bubble")).dataset.state === "transcribing",
    null,
    { timeout: 5000 },
  );
  await mp.keyboard.press("Control+Space");
  await hold(mp, 450);
  s = await st(mp);
  check(
    "speech model: a key or a hold while the words are on their way opens nothing",
    !s.chat && s.bubble === "transcribing",
    JSON.stringify(s),
  );
  await mp
    .waitForFunction(() => /** @type {HTMLElement} */ (document.querySelector("#voice-bubble")).dataset.state === "review", null, {
      timeout: 5000,
    })
    .catch(() => {});
  s = await st(mp);
  check(
    "speech model: …and the words still arrive",
    s.bubble === "review" && s.text === "xin chao, open the calendar" && model.sent.length === 2,
    `${JSON.stringify(s.text)} sent ${model.sent.length}`,
  );
  await mp.locator("#voice-bubble-cancel").click();
  // The chat is opened while the words are on their way: they arrive in the message box, not in a bubble.
  await hold(mp, 400, false);
  await mp.waitForFunction(() => document.querySelector("#may-show").getAttribute("data-voice") === "listening", null, { timeout: 5000 });
  await mp.waitForTimeout(600);
  await mp.mouse.up();
  await mp.waitForFunction(
    () => /** @type {HTMLElement} */ (document.querySelector("#voice-bubble")).dataset.state === "transcribing",
    null,
    { timeout: 5000 },
  );
  await mp.locator("#may-show").click();
  await mp.waitForTimeout(1500);
  s = await st(mp);
  check(
    "speech model: words that arrive with the chat open go to the message box, with no bubble over it",
    s.chat && s.bubble === "" && s.box === "xin chao, open the calendar",
    JSON.stringify(s),
  );
  await mp.locator("#say-input").fill("");
  await hideChat(mp);
  // The provider refuses: said in words, and no bubble is left behind.
  model.reply = { ok: false, reason: "blocked", error: "The speech model's provider is refusing this account (Invalid API Key)." };
  await hold(mp, 400, false);
  await mp.waitForFunction(() => document.querySelector("#may-show").getAttribute("data-voice") === "listening", null, { timeout: 5000 });
  await mp.waitForTimeout(600);
  await mp.mouse.up();
  await mp.waitForFunction(() => /refusing this account/.test(document.querySelector("#toasts").textContent), null, { timeout: 6000 });
  s = await st(mp);
  check("speech model: a refusal is said in words and the bubble goes", s.bubble === "" && s.voice === "", JSON.stringify(s));
  await m.ctx.close();

  // ── a device that cannot hear ──
  const deaf = await open(1300, 800, false);
  await hideChat(deaf.page);
  s = await st(deaf.page);
  check("no way to hear: the title does not offer it", s.title === "Assistant: press to open, drag to move", String(s.title));
  await hold(deaf.page, 700);
  await deaf.page.waitForTimeout(300);
  s = await st(deaf.page);
  check("no way to hear: a hold shows no bubble; it opens the chat like a press", s.bubble === "" && s.chat, JSON.stringify(s));
  await deaf.ctx.close();

  // ── a phone ──
  const phone = await open(390, 780, true, true);
  const pp = phone.page;
  s = await st(pp);
  check(
    "phone: the button is on screen with the chat closed",
    !s.chat && (await pp.locator("#may-show").isVisible()),
    JSON.stringify(s.btn),
  );
  await hold(pp, 900, false);
  await say(pp, [["a fairly long sentence that has to wrap inside the bubble on a narrow screen", true]]);
  await pp.mouse.up();
  await pp.waitForTimeout(300);
  s = await st(pp);
  check("phone: the bubble fits the screen beside the button", s.bubble === "review" && s.inView && s.apart && s.acts, JSON.stringify(s));
  if (SHOT) await pp.screenshot({ path: SHOT.replace(/\.png$/, "-phone.png") });
  await pp.locator("#voice-bubble-cancel").click();
  c = await centre(pp);
  await pp.mouse.move(c.x, c.y);
  await pp.mouse.down();
  await pp.mouse.move(60, 300, { steps: 6 });
  await pp.mouse.up();
  await pp.waitForTimeout(400);
  s = await st(pp);
  check("phone: a drag moves it to the other edge and opens nothing", s.btn.left === 16 && !s.chat, JSON.stringify(s.btn));
  await hold(pp, 900, false);
  await say(pp, [["on the left now", true]]);
  await pp.mouse.up();
  await pp.waitForTimeout(300);
  s = await st(pp);
  check(
    "phone: on the left edge the bubble opens to the right, inside the screen",
    s.bubble === "review" && s.inView && s.apart,
    JSON.stringify(s),
  );
  await pp.locator("#voice-bubble-cancel").click();
  await pp.locator("#may-show").click();
  await pp.waitForTimeout(300);
  check("phone: a press opens the chat", (await st(pp)).chat);
  await phone.ctx.close();
  // ── the button opens AND closes the chat, on a desktop and on a phone alike (issue #103) ──
  // It used to be hidden on a desktop while the chat was open; on a phone it stayed on screen and a second
  // press did nothing.
  for (const [label, w, h, touch] of [
    ["desktop", 1280, 800, false],
    ["phone", 390, 780, true],
  ]) {
    const t = await open(w, h, true, touch);
    const tp = t.page;
    const look = () =>
      tp.evaluate(() => {
        const btn = document.querySelector("#may-show");
        const r = btn.getBoundingClientRect();
        const hit = document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2);
        const row = document.querySelector("#say-row")?.getBoundingClientRect();
        const os = document.querySelector("#os").classList;
        return {
          chat: os.contains("phone") ? os.contains("chat-open") : !os.contains("dock-hidden"),
          shown: !btn.hidden && r.width > 0 && getComputedStyle(btn).display !== "none",
          onTop: !!hit && (hit === btn || btn.contains(hit)),
          pressed: btn.getAttribute("aria-pressed"),
          cross: getComputedStyle(btn, "::after").content,
          overBox: !!row && row.width > 0 && r.left < row.right && r.right > row.left && r.top < row.bottom && r.bottom > row.top,
        };
      });
    if ((await look()).chat) {
      await tp.locator("#may-hide").click();
      await tp.waitForTimeout(500);
    }
    let v = await look();
    check(
      `${label}: with the chat closed the button is on screen and not pressed`,
      !v.chat && v.shown && v.onTop && v.pressed === "false",
      JSON.stringify(v),
    );
    await tp.locator("#may-show").click();
    await tp.waitForTimeout(600);
    v = await look();
    check(`${label}: a press opens the chat`, v.chat, JSON.stringify(v));
    check(
      `${label}: with the chat open the button is still on screen, on top, drawn as a cross`,
      v.shown && v.onTop && v.pressed === "true" && /✕/.test(v.cross),
      JSON.stringify(v),
    );
    check(`${label}: …and clear of the message box and its send button`, !v.overBox, JSON.stringify(v));
    await tp.locator("#may-show").click();
    await tp.waitForTimeout(600);
    v = await look();
    check(
      `${label}: a second press closes the chat, and the button stays`,
      !v.chat && v.shown && v.onTop && v.pressed === "false",
      JSON.stringify(v),
    );
    await tp.locator("#may-show").click();
    await tp.waitForTimeout(500);
    await tp.locator("#may-hide").click();
    await tp.waitForTimeout(500);
    v = await look();
    check(`${label}: closed by the chat's own button, the round one says closed too`, !v.chat && v.pressed === "false", JSON.stringify(v));
    await t.ctx.close();
  }

  check("no page errors", errors.length === 0, errors.join(" | "));
} catch (e) {
  check("exception", false, String(e).split("\n").slice(0, 6).join(" / "));
} finally {
  await browser.close();
  web.kill();
  orch.kill();
  rmSync(DIR, { recursive: true, force: true });
}
const pass = results.filter(Boolean).length;
console.log(`\n${pass}/${results.length} checks passed`);
process.exit(pass === results.length ? 0 : 1);
