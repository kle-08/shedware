// The built-in browser window (host-web/js/browser-pane.js + orchestrator/browser/browser.ts, issue #137), in
// the shell: the top-bar button opens it, the page's frames show at the window's size, an address opens a page,
// a click lands where it is made, typed text and keys reach the page, tabs open and close from the tab row, the
// window is not one of the assistant's app windows, and on a phone a tap clicks. Throwaway orchestrator; the
// page is served by this script on 127.0.0.1. Needs a Chromium-based browser for the server side (skips without).
//   node host-web/e2e/browser-window.mjs
import { ISO_ENV } from "./iso.mjs";
import { launchBrowser } from "./browser.mjs";
import { installFixtureWidgets } from "./fixture-widgets.mjs";
import { spawn } from "node:child_process";
import { createServer } from "node:http";
import { fileURLToPath } from "node:url";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { findBrowser } from "../../orchestrator/browser/browser.ts";

const HOST_WEB = fileURLToPath(new URL("..", import.meta.url));
const ORCH = fileURLToPath(new URL("../../orchestrator", import.meta.url));
const NODE_PREFIX = process.execPath.replace(/\/bin\/node$/, "");
const WEB_PORT = 8893,
  ORCH_PORT = 8894;
const ORCH_URL = `http://localhost:${ORCH_PORT}`;
const DIR = mkdtempSync(join(tmpdir(), "pai-browser-window-"));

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

// The page the server's browser opens: an input at a known place that reports what happens to it.
const got = [];
const PAGE = `<!doctype html><meta charset="utf-8"><title>Test page</title><body style="margin:0;height:3000px">
<input id="i" style="position:absolute;left:10px;top:10px;width:300px;height:40px;font-size:20px">
<script>i.addEventListener("keydown",e=>{if(e.key==="Enter")fetch("/enter?v="+encodeURIComponent(i.value))});
i.addEventListener("focus",()=>fetch("/focus"));
addEventListener("scroll",()=>{if(scrollY>100&&!window.s){window.s=1;fetch("/scrolled")}});</script>`;
const site = createServer((req, res) => {
  got.push(req.url);
  res.writeHead(200, { "content-type": "text/html; charset=utf-8" });
  res.end(req.url.split("?")[0] === "/" ? PAGE : "");
});
await new Promise((r) => site.listen(0, "127.0.0.1", r));
const SITE = `127.0.0.1:${site.address().port}`;
const until = async (cond, ms = 15000) => {
  const end = Date.now() + ms;
  while (Date.now() < end) {
    if (await cond()) return true;
    await new Promise((r) => setTimeout(r, 100));
  }
  return false;
};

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
      PATH: `${NODE_PREFIX}/bin:${process.env.PATH}`,
    },
  });
  orch.stderr.on("data", () => {});
  await new Promise((res, rej) => {
    const t = setTimeout(() => rej(new Error("orch timeout")), 8000);
    orch.stdout.on("data", (d) => d.toString().includes("orchestrator on") && (clearTimeout(t), res()));
  });
  await installFixtureWidgets();
  web = spawn("node", ["serve.mjs", String(WEB_PORT)], { cwd: HOST_WEB, env: { ...process.env, PAI_WEB_DIR: ISO_ENV.PAI_WEB_DIR } });
  await new Promise((res, rej) => {
    const t = setTimeout(() => rej(new Error("web timeout")), 5000);
    web.stdout.on("data", (d) => d.toString().includes("serving at") && (clearTimeout(t), res()));
  });

  browser = await launchBrowser();
  const open = async (opts) => {
    const ctx = await browser.newContext(opts);
    await ctx.addInitScript((u) => {
      try {
        localStorage.setItem("orchUrl", u);
      } catch {}
    }, ORCH_URL);
    const page = await ctx.newPage();
    const errors = [];
    page.on("pageerror", (e) => errors.push(e.message));
    await page.goto(`http://localhost:${WEB_PORT}`, { waitUntil: "load" });
    await page.locator("#rail .wsitem, #os.phone").first().waitFor({ timeout: 15000 });
    await page.waitForTimeout(1000);
    return { ctx, page, errors };
  };

  // ── desktop ──
  const { ctx, page, errors } = await open({ viewport: { width: 1400, height: 900 } });
  await page.click("#browser-btn");
  const pane = page.locator(".browser-pane");
  ok(await pane.isVisible(), "the top-bar button opens the browser window");
  const frameSrc = () => page.locator(".br-frame").evaluate((i) => i.src.slice(0, 22));
  ok(await until(async () => (await frameSrc()) === "data:image/jpeg;base64"), "the page's frames show in it");
  await page.fill(".br-addr", SITE);
  await page.press(".br-addr", "Enter");
  ok(await until(() => got.includes("/")), "an address typed in the bar opens the page");
  ok(
    await until(async () => (await page.locator(".br-tab.active .br-tab-name").textContent()) === "Test page"),
    "the tab shows the page's title",
    await page
      .locator(".br-tab-name")
      .allTextContents()
      .then((x) => x.join(" | ")),
  );
  const sizeNow = () =>
    page.evaluate(() => {
      const i = document.querySelector(".br-frame"),
        s = document.querySelector(".br-stage").getBoundingClientRect();
      return { nw: i.naturalWidth, nh: i.naturalHeight, sw: Math.round(s.width), sh: Math.round(s.height) };
    });
  let sizes;
  ok(
    await until(async () => {
      sizes = await sizeNow();
      return Math.abs(sizes.nw - sizes.sw) <= 2 && Math.abs(sizes.nh - sizes.sh) <= 2;
    }, 5000),
    "the page is drawn at the window's own size (no scaling)",
    JSON.stringify(sizes),
  );
  const stage = await page.locator(".br-stage").boundingBox();
  await page.mouse.click(stage.x + 60, stage.y + 30);
  ok(await until(() => got.includes("/focus")), "a click lands where it was made");
  await page.keyboard.type("Xin chao");
  await page.keyboard.insertText(" tiếng Việt"); // what an input method hands over once composed
  await page.keyboard.press("Backspace");
  await page.keyboard.press("Enter");
  ok(
    await until(() => got.includes("/enter?v=" + encodeURIComponent("Xin chao tiếng Việ"))),
    "typed letters, composed Vietnamese text, Backspace and Enter reach the page in order",
    got.filter((u) => u.startsWith("/enter")).join(" "),
  );
  await page.mouse.move(stage.x + 300, stage.y + 300);
  await page.mouse.wheel(0, 600);
  ok(await until(() => got.includes("/scrolled")), "the mouse wheel scrolls the page");
  await page.click(".br-tab-new");
  ok(await until(async () => (await page.locator(".br-tab").count()) === 2), "the + button opens a second tab");
  await page.locator(".br-tab.active .br-tab-x").click();
  ok(await until(async () => (await page.locator(".br-tab").count()) === 1), "its ✕ closes it");
  // History: the panel lists the page, searches it, and the address bar suggests it.
  await page.click(".br-hist-btn");
  ok(await until(async () => (await page.locator(".br-hist-row").count()) > 0), "the history button shows the pages opened");
  ok((await page.locator(".br-hist-name").first().textContent()) === "Test page", "with their titles");
  await page.fill(".br-hist-search", "no-such-page-xyz");
  ok(await until(async () => (await page.locator(".br-hist-empty").count()) === 1), "a search with no match says so");
  await page.locator(".br-hist-head .icon-btn").click();
  ok(await page.locator(".br-history").isHidden(), "the panel closes");
  await page.fill(".br-addr", "");
  await page.locator(".br-addr").pressSequentially("Test", { delay: 20 });
  ok(
    await until(async () => (await page.locator("#br-suggest option").count()) > 0),
    "typing in the address bar suggests pages from the history",
  );
  await page.press(".br-addr", "Escape");
  // Private tab: marked, and the bar tinted while it is on screen.
  await page.click(".br-tab-private");
  ok(
    await until(async () => (await page.locator(".br-tab.private.active").count()) === 1),
    "the private-tab button opens a private tab, marked on the tab",
  );
  ok((await page.locator(".browser-pane.br-private").count()) === 1, "the bar shows a private tab is on screen");
  await page.locator(".br-tab.private .br-tab-x").click();
  ok(await until(async () => (await page.locator(".br-tab.private").count()) === 0), "the private tab closes");
  const listed = await page.evaluate(async () => (await import("/js/windows.js")).openWindows().map((w) => w.id));
  ok(!listed.includes("__browser__"), "the browser window is not one of the app windows told to the assistant");
  await pane.locator(".pane-head .icon-btn").last().click();
  ok(await until(async () => (await page.locator(".browser-pane").count()) === 0), "the window closes");
  ok(!errors.length, "no page errors", errors.join(" | "));
  await ctx.close();

  // ── phone ──
  const ph = await open({ viewport: { width: 390, height: 780 }, hasTouch: true, isMobile: true, deviceScaleFactor: 2 });
  await ph.page.click("#browser-btn");
  const box = await ph.page.locator(".browser-pane").boundingBox();
  ok(box && box.width >= 380, "on a phone the window fills the screen", JSON.stringify(box));
  ok(
    await until(async () => (await ph.page.locator(".br-tab-name").first().textContent()) === "Test page"),
    "the same tab is still open there",
    await ph.page
      .locator(".br-tab-name")
      .allTextContents()
      .then((x) => x.join(" | ")),
  );
  got.length = 0;
  // A fresh load (not a reload, which keeps the scroll of the wheel test): the input is at the top and has no focus.
  await ph.page.fill(".br-addr", SITE + "/?phone");
  await ph.page.press(".br-addr", "Enter");
  await until(() => got.includes("/?phone"));
  await ph.page.waitForTimeout(1200);
  const st = await ph.page.locator(".br-stage").boundingBox();
  await ph.page.touchscreen.tap(st.x + 60, st.y + 30);
  ok(await until(() => got.includes("/focus")), "a tap clicks where it is made");
  const kbFocused = await ph.page.evaluate(() => document.activeElement?.classList.contains("br-keys"));
  ok(!kbFocused, "a tap does not open the phone's keyboard; the keyboard button does");
  ok(!ph.errors.length, "no page errors on the phone", ph.errors.join(" | "));
} catch (e) {
  ok(false, "the check ran to the end", String(e?.stack || e));
} finally {
  await browser?.close().catch(() => {});
  orch?.kill();
  web?.kill();
  site.close();
}
console.log(`\n${pass}/${pass + fail} passed`);
process.exit(fail ? 1 : 0);
