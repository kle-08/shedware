// A chat turn whose request is cut while it waits (js/chat.js, orchestrator/http/say-results.ts). A turn is one
// request held open until the assistant answers; a phone cuts it the moment the browser leaves the screen.
// The shell then asks for the answer by the turn's id instead of saying the assistant could not be reached.
// The orchestrator's two routes are answered by the test, so no model is called: the request to /say is cut,
// and /say/result says "pending" twice and then gives the answer. Checked: the owner is told what is going
// on, the answer (a reply, a build that started) appears as if nothing had happened, the message is not sent
// a second time, and a message that never arrived is still reported. Throwaway orchestrator + temp DB.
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
const WEB_PORT = 8885,
  ORCH_PORT = 8886;
const DIR = mkdtempSync(join(tmpdir(), "pai-say-cut-"));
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

const browser = await chromium.launch({ channel: "chrome", headless: true });
const CORS = {
  "access-control-allow-origin": `http://localhost:${WEB_PORT}`,
  "access-control-allow-credentials": "true",
  "access-control-allow-headers": "content-type, authorization",
};
/** A page whose /say is cut after `cutAfter` ms and whose /say/result answers from `script`, one entry a call. */
const open = async (script, cutAfter = 300) => {
  const seen = { say: [], asked: [] };
  const ctx = await browser.newContext({ viewport: { width: 1300, height: 800 } });
  await ctx.addInitScript((u) => {
    try {
      localStorage.setItem("orchUrl", u);
    } catch {}
  }, `http://localhost:${ORCH_PORT}`);
  await ctx.route(`http://localhost:${ORCH_PORT}/say`, async (r) => {
    const req = r.request();
    if (req.method() === "OPTIONS") return r.fulfill({ status: 204, headers: CORS });
    seen.say.push(req.postDataJSON());
    await new Promise((res) => setTimeout(res, cutAfter));
    return r.abort("connectionreset");
  });
  await ctx.route(`http://localhost:${ORCH_PORT}/say/result`, async (r) => {
    const req = r.request();
    if (req.method() === "OPTIONS") return r.fulfill({ status: 204, headers: CORS });
    seen.asked.push(req.postDataJSON());
    const next = script.length > 1 ? script.shift() : script[0];
    if (next === "down") return r.abort("connectionreset");
    if (next === "not found")
      return r.fulfill({ status: 404, headers: CORS, contentType: "application/json", body: JSON.stringify({ error: "not found" }) });
    return r.fulfill({ status: 200, headers: CORS, contentType: "application/json", body: JSON.stringify({ ok: true, ...next }) });
  });
  const page = await ctx.newPage();
  page.on("pageerror", (e) => errors.push("pageerror: " + e.message));
  await page.goto(`http://localhost:${WEB_PORT}`, { waitUntil: "load" });
  await page.locator("#rail .rail-settings").waitFor({ state: "attached", timeout: 12000 });
  await page.waitForTimeout(800);
  return { ctx, page, seen };
};
const thread = (page) =>
  page.evaluate(() => ({
    lines: [...document.querySelectorAll("#may-thread .turn.os .b")].map((n) => n.textContent.trim()),
    users: document.querySelectorAll("#may-thread .turn.user").length,
    cards: document.querySelectorAll("#may-thread .build-card, #may-thread .bcard, #may-thread [class*=build]").length,
  }));
const send = async (page, text) => {
  await page.locator("#say-input").fill(text);
  await page.locator("#say-input").press("Enter");
};

try {
  // ── the request is cut; the message had arrived; the answer comes a little later ──
  const a = await open([
    "down",
    { status: "pending" },
    { status: "pending" },
    { status: "done", result: { reply: "Here you are.", actions: [], results: [] } },
  ]);
  await send(a.page, "what is on today");
  await a.page.waitForFunction(() => /asking for the answer again/.test(document.querySelector("#may-thread").textContent), null, {
    timeout: 8000,
  });
  let t = await thread(a.page);
  check(
    "when the request is cut, the owner is told the answer is being asked for again",
    !t.lines.some((l) => /Could not reach/.test(l)),
    t.lines.join(" | "),
  );
  await a.page.waitForFunction(() => /the message arrived/.test(document.querySelector("#may-thread").textContent), null, {
    timeout: 15000,
  });
  check("once the orchestrator says the turn is running, the line says the message arrived", true);
  await a.page.waitForFunction(() => /Here you are\./.test(document.querySelector("#may-thread").textContent), null, { timeout: 15000 });
  t = await thread(a.page);
  check("the answer appears as the assistant's reply", t.lines.includes("Here you are."), t.lines.join(" | "));
  check(
    "no error is shown, and the waiting line is gone",
    !t.lines.some((l) => /Could not reach|asking for the answer|the message arrived|thinking/.test(l)),
    t.lines.join(" | "),
  );
  check("the message was sent once, not again", a.seen.say.length === 1 && t.users === 1, `${a.seen.say.length} sent, ${t.users} shown`);
  const rid = a.seen.say[0]?.rid;
  check(
    "the answer was asked for by the id the turn was sent with",
    typeof rid === "string" && rid.length >= 8 && a.seen.asked.length >= 4 && a.seen.asked.every((q) => q.rid === rid),
    JSON.stringify({ rid, asked: a.seen.asked.length }),
  );
  await a.ctx.close();

  // ── the answer is a build that started: its card appears ──
  const b = await open([
    {
      status: "done",
      result: {
        reply: "",
        actions: [],
        results: [{ tool: "create_app", status: "queued", app_id: "river-village", name: "River Village" }],
      },
    },
  ]);
  await send(b.page, "make the game again");
  await b.page.waitForFunction(() => /River Village/.test(document.querySelector("#may-thread").textContent), null, { timeout: 15000 });
  t = await thread(b.page);
  check(
    "a build that started while the request was cut shows its card",
    !t.lines.some((l) => /Could not reach/.test(l)),
    t.lines.join(" | "),
  );
  await b.ctx.close();

  // ── the message never arrived ──
  const c = await open([{ status: "unknown" }]);
  await send(c.page, "are you there");
  await c.page.waitForFunction(() => /Could not reach the assistant/.test(document.querySelector("#may-thread").textContent), null, {
    timeout: 15000,
  });
  t = await thread(c.page);
  check(
    "a message the orchestrator never got is still reported as not sent",
    t.lines.some((l) => /Could not reach the assistant/.test(l)) && c.seen.say.length === 1,
    t.lines.join(" | "),
  );
  await c.ctx.close();

  // ── the orchestrator is not there at all (it is off, the phone left the network) ──
  const d = await open(["down"]);
  const t0 = Date.now();
  await send(d.page, "anybody home");
  await d.page
    .waitForFunction(() => /Could not reach the assistant/.test(document.querySelector("#may-thread").textContent), null, {
      timeout: 50000,
    })
    .catch(() => {});
  const took = Math.round((Date.now() - t0) / 1000);
  t = await thread(d.page);
  check(
    "with nobody answering, the owner is told within half a minute, not after ten",
    t.lines.some((l) => /Could not reach the assistant/.test(l)) && took <= 40,
    `${took}s — ${t.lines.join(" | ")}`,
  );
  check("…after a handful of questions, not hundreds", d.seen.asked.length >= 2 && d.seen.asked.length <= 15, String(d.seen.asked.length));
  await d.ctx.close();

  // ── an orchestrator that does not know the question (an older one, not restarted yet) ──
  const e = await open(["not found"]);
  const t1 = Date.now();
  await send(e.page, "old orchestrator");
  await e.page
    .waitForFunction(() => /Could not reach the assistant/.test(document.querySelector("#may-thread").textContent), null, {
      timeout: 20000,
    })
    .catch(() => {});
  t = await thread(e.page);
  check(
    'an answer that is neither "pending" nor "done" ends the asking at once',
    t.lines.some((l) => /Could not reach the assistant/.test(l)) && Date.now() - t1 < 8000 && e.seen.asked.length === 1,
    `${Date.now() - t1}ms, asked ${e.seen.asked.length} — ${t.lines.join(" | ")}`,
  );
  await e.ctx.close();

  check("no page errors", errors.length === 0, errors.join(" | "));
} catch (e) {
  check("exception", false, String(e).split("\n").slice(0, 3).join(" / "));
} finally {
  await browser.close();
  web.kill();
  orch.kill();
  rmSync(DIR, { recursive: true, force: true });
}
const pass = results.filter(Boolean).length;
console.log(`\n${pass}/${results.length} checks passed`);
process.exit(pass === results.length ? 0 : 1);
