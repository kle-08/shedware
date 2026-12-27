// The assistant using its own browser (issue #137 step 2: orchestrator/browser/agent.ts, js/cards.js, js/browser-pane.js),
// from the owner's message to the report: the assistant offers a card and nothing runs; Start (signed by this
// device) runs it; Watch shows the assistant's browser with a banner, and the window only watches; the report
// comes into the chat; the card ends as done and the window is the owner's again; the switch shows the owner's
// own browser. Throwaway orchestrator; the page is served by this script on 127.0.0.1.
// CALLS THE MODEL TWICE (the assistant's turn and the browser agent, a few cents with the CLI's own sign-in):
// run by hand.   node host-web/e2e/browser-agent.mjs
import { ISO_ENV } from "./iso.mjs";
import { launchBrowser } from "./browser.mjs";
import { spawn } from "node:child_process";
import { createServer } from "node:http";
import { fileURLToPath } from "node:url";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { findBrowser } from "../../orchestrator/browser/browser.ts";

const HOST_WEB = fileURLToPath(new URL("..", import.meta.url));
const ORCH = fileURLToPath(new URL("../../orchestrator", import.meta.url));
const NODE_PREFIX = process.execPath.replace(/\/bin\/node$/, "");
const WEB_PORT = 8895,
  ORCH_PORT = 8896;
const ORCH_URL = `http://localhost:${ORCH_PORT}`;
const DIR = mkdtempSync(join(tmpdir(), "pai-browser-agent-"));

if (!findBrowser()) {
  console.log("skip  no Chromium-based browser on this machine");
  process.exit(0);
}

let pass = 0,
  fail = 0;
const ok = (c, m, extra = "") => {
  console.log(`${c ? "ok  " : "FAIL"}  ${m}${c || !extra ? "" : "  — " + extra}`);
  c ? pass++ : fail++;
};
const until = async (cond, ms = 15000) => {
  const end = Date.now() + ms;
  while (Date.now() < end) {
    if (await cond()) return true;
    await new Promise((r) => setTimeout(r, 200));
  }
  return false;
};

// A page whose heading the assistant must read; it loads slowly enough for the window to see the agent drive.
const got = [];
const site = createServer((req, res) => {
  got.push(req.url);
  setTimeout(() => {
    res.writeHead(200, { "content-type": "text/html; charset=utf-8" });
    res.end(`<!doctype html><title>Kettle shop</title><h1>Blue Kettle 42</h1><p>Price: 37 euros.</p>`);
  }, 1500);
});
await new Promise((r) => site.listen(0, "127.0.0.1", r));
const SITE = `http://127.0.0.1:${site.address().port}/`;

let orch, web, browser;
try {
  orch = spawn(`${NODE_PREFIX}/bin/node`, ["run.mjs"], {
    cwd: ORCH,
    env: {
      ...process.env,
      ...ISO_ENV,
      PORT: String(ORCH_PORT),
      PAI_DB: join(DIR, "t.db"),
      PAI_DEVICE_PUB: join(DIR, "device.pub"),
      PAI_NO_JOBS: "1",
      PAI_AGENT_BROWSER_LOCAL: "1", // the page is served on 127.0.0.1, which the assistant's browser refuses otherwise
      PATH: `${NODE_PREFIX}/bin:${process.env.PATH}`,
    },
  });
  orch.stderr.on("data", () => {});
  await new Promise((res, rej) => {
    const t = setTimeout(() => rej(new Error("orch timeout")), 8000);
    orch.stdout.on("data", (d) => d.toString().includes("orchestrator on") && (clearTimeout(t), res()));
  });
  web = spawn("node", ["serve.mjs", String(WEB_PORT)], { cwd: HOST_WEB, env: { ...process.env, PAI_WEB_DIR: ISO_ENV.PAI_WEB_DIR } });
  await new Promise((res, rej) => {
    const t = setTimeout(() => rej(new Error("web timeout")), 5000);
    web.stdout.on("data", (d) => d.toString().includes("serving at") && (clearTimeout(t), res()));
  });
  browser = await launchBrowser();
  const ctx = await browser.newContext({ viewport: { width: 1400, height: 900 } });
  await ctx.addInitScript((u) => {
    try {
      localStorage.setItem("orchUrl", u);
    } catch {}
  }, ORCH_URL);
  const page = await ctx.newPage();
  const errors = [];
  page.on("pageerror", (e) => errors.push(e.message));
  await page.goto(`http://localhost:${WEB_PORT}`, { waitUntil: "load" });
  await page.locator("#rail .wsitem").first().waitFor({ timeout: 15000 });
  await page.waitForTimeout(1500); // device pairing

  await page.evaluate(
    async (text) => (await import("/js/chat.js")).onSay(text),
    `Use your browser to open ${SITE} and tell me the product's name and price from that page.`,
  );
  const card = page.locator(".browse-card").last();
  ok(await until(() => card.isVisible(), 120000), "the assistant offers a browser card");
  ok(
    (await card.innerText()).includes(SITE.replace(/\/$/, "")),
    "the card says what it will do",
    (await page.locator(".browse-card").count()) + " cards: " + (await card.innerHTML()).slice(0, 400),
  );
  await page.waitForTimeout(1500);
  ok(!got.length, "nothing is opened before the owner starts it", got.join(" "));

  await card.locator("button.primary").click();
  ok(
    await until(async () => /Running/.test(await card.innerText()), 20000),
    "Start runs it: the card says Running",
    await card.innerText(),
  );
  await card.locator("button", { hasText: "Watch" }).click();
  const pane = page.locator(".browser-pane");
  ok(await until(() => pane.isVisible()), "Watch opens the browser window");
  ok(
    (await page.locator(".br-profile.active").textContent()) === "The assistant's",
    "on the assistant's browser",
    await page.locator(".br-profile.active").textContent(),
  );
  ok(
    await until(
      async () => (await page.locator(".browser-pane.br-watching").count()) === 1 && (await page.locator(".br-banner").isVisible()),
    ),
    "the window shows the assistant is driving, and only watches",
  );
  ok(/The assistant is using the browser/.test(await page.locator(".br-banner").innerText()), "the banner says so, with a Stop button");

  const report = page.locator("#may-thread .turn.os", { hasText: "Blue Kettle 42" });
  ok(await until(() => report.count().then((n) => n > 0), 240000), "the report comes into the chat");
  ok(/37/.test(await report.last().innerText()), "with what was asked", await report.last().innerText());
  ok(await until(async () => /Done/.test(await card.innerText()), 10000), "the card ends as done", await card.innerText());
  ok(
    await until(
      async () => (await page.locator(".browser-pane.br-watching").count()) === 0 && (await page.locator(".br-banner").isHidden()),
    ),
    "the window is the owner's to use again",
  );
  ok(
    await until(async () => (await page.locator(".br-tab-name").allTextContents()).some((x) => x === "Kettle shop")),
    "the assistant's tab shows the page it read",
  );
  await page.locator(".br-profile", { hasText: "Mine" }).click();
  ok(
    await until(async () => !(await page.locator(".br-tab-name").allTextContents()).some((x) => x === "Kettle shop")),
    "the switch shows the owner's own browser, without the assistant's tab",
  );
  ok(!errors.length, "no page errors", errors.join(" | "));
} catch (e) {
  ok(false, "the check ran to the end", String(e?.stack || e));
} finally {
  await browser?.close().catch(() => {});
  if (orch && orch.exitCode === null) {
    const gone = new Promise((r) => orch.once("exit", r));
    orch.kill();
    await Promise.race([gone, new Promise((r) => setTimeout(r, 5000))]);
  }
  await new Promise((r) => setTimeout(r, 2000));
  web?.kill();
  site.close();
  rmSync(DIR, { recursive: true, force: true });
}
console.log(`\n${pass}/${pass + fail} passed`);
process.exit(fail ? 1 : 0);
