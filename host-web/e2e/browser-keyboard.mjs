// The browser window on a phone: a tap on a field of the page opens the phone's keyboard (the shell's hidden text box
// takes the keys, while the finger is still there: a phone allows it at no other time), and what is typed arrives in
// the field. Answers of the server take half a second here, as over a poor Wi-Fi: the window must know beforehand.
// Throwaway orchestrator + temp DB; a real browser is streamed.
//   node host-web/e2e/browser-keyboard.mjs            in Chromium
//   PAI_WEBKIT=<path of a WebKit> node …              the same in WebKit, as an iPhone
import { ISO_ENV } from "./iso.mjs";
import { launchBrowser } from "./browser.mjs";
import { webkit, devices } from "playwright";
import { spawn } from "node:child_process";
import { createServer } from "node:http";
import { fileURLToPath } from "node:url";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const HOST_WEB = fileURLToPath(new URL("..", import.meta.url));
const ORCH = fileURLToPath(new URL("../../orchestrator", import.meta.url));
const WEB_PORT = 8941,
  ORCH_PORT = 8942;
const DIR = mkdtempSync(join(tmpdir(), "pai-browser-keys-"));

let pass = 0,
  total = 0;
const ok = (c, m, extra = "") => {
  total++;
  if (c) pass++;
  console.log(`${c ? "ok  " : "FAIL"}  ${m}${c || !extra ? "" : "  — " + extra}`);
};
const ready = (p, words) =>
  new Promise((res, rej) => {
    const timer = setTimeout(() => rej(new Error("timeout: " + words)), 10000);
    p.stdout.on("data", (d) => d.toString().includes(words) && (clearTimeout(timer), res()));
  });

const until = async (cond, ms = 6000) => {
  for (const end = Date.now() + ms; Date.now() < end; await new Promise((r) => setTimeout(r, 100))) if (await cond()) return true;
  return false;
};
const got = []; // what the page says it holds
const other = createServer((_req, res) => (res.setHeader("content-type", "text/html"), res.end("<input style='width:200px;height:40px'>")));
const site = createServer((req, res) => {
  if (req.url.startsWith("/got?")) {
    got.push(decodeURIComponent(req.url.slice(5)));
    return res.end("ok");
  }
  res.setHeader("content-type", "text/html");
  if (req.url === "/inner") return res.end("<body style='margin:0'><textarea style='width:200px;height:40px;margin:0'></textarea>");
  res.end(`<meta name=viewport content="width=device-width"><title>Fields</title>
<style>body{margin:0;height:3000px;font:16px sans-serif}body>*{position:absolute;left:20px;width:200px;height:40px;box-sizing:border-box;border:1px solid;padding:0;margin:0}</style>
<p style="top:0">words</p>
<input id=a style="top:60px">
<button id=go style="top:120px">find</button>
<div id=edit contenteditable style="top:180px"></div>
<div id=host style="top:240px"></div>
<iframe src="/inner" style="top:300px"></iframe>
<iframe src="http://localhost:${other.address().port}/" style="top:360px"></iframe>
<input type=checkbox style="top:420px">
<input id=late style="top:1200px">
<script>
host.attachShadow({ mode: "open" }).innerHTML = "<input style='width:200px;height:40px;box-sizing:border-box'>";
go.onclick = () => setTimeout(() => a.focus(), 200);
addEventListener("input", (e) => fetch("/got?" + encodeURIComponent(e.target.id + "=" + (e.target.value ?? e.target.textContent))));
</script>`);
});

let orch, web, browser;
try {
  await new Promise((r) => other.listen(0, r));
  await new Promise((r) => site.listen(0, "127.0.0.1", r));
  orch = spawn(process.execPath, ["run.mjs"], {
    cwd: ORCH,
    env: { ...process.env, ...ISO_ENV, PORT: String(ORCH_PORT), PAI_DB: join(DIR, "t.db"), PAI_DEVICE_PUB: join(DIR, "device.pub") },
  });
  orch.stderr.on("data", () => {});
  await ready(orch, "orchestrator on");
  web = spawn(process.execPath, ["serve.mjs", String(WEB_PORT)], {
    cwd: HOST_WEB,
    env: { ...process.env, PAI_WEB_DIR: ISO_ENV.PAI_WEB_DIR },
  });
  await ready(web, "serving at");
  const iphone = process.env.PAI_WEBKIT;
  browser = iphone ? await webkit.launch({ executablePath: iphone }) : await launchBrowser();
  const ctx = await browser.newContext({
    ...(iphone ? devices["iPhone 15"] : { viewport: { width: 390, height: 780 }, hasTouch: true, isMobile: true, deviceScaleFactor: 2 }),
    serviceWorkers: "block",
  });
  await ctx.addInitScript((u) => localStorage.setItem("orchUrl", u), `http://localhost:${ORCH_PORT}`);
  const page = await ctx.newPage();
  const errors = [];
  page.on("pageerror", (e) => errors.push(e.message));
  await page.goto(`http://localhost:${WEB_PORT}`, { waitUntil: "load" });
  await page.locator("#os.phone").waitFor({ timeout: 15000 });
  await page.waitForTimeout(1000);
  await page.locator("#browser-btn").tap();
  await page.waitForFunction(() => document.querySelector(".br-frame")?.naturalWidth > 0, null, { timeout: 20000 });
  await page.evaluate(
    async (u) => (await import("/js/api.js")).api("/browser/do", { op: "go", url: u }),
    `http://127.0.0.1:${site.address().port}/`,
  );
  await page.waitForTimeout(2500);
  // From here on every answer of the server is half a second late.
  await page.route("**/browser/input", async (route) => (await new Promise((r) => setTimeout(r, 500)), route.continue()));
  await page.evaluate(() => {
    // Noted at the very end of each touch: were the keys taken while the finger was there?
    window.__atOnce = null;
    addEventListener("touchend", () => (window.__atOnce = document.activeElement?.classList.contains("br-keys") ?? false));
  });
  const frame = await page.locator(".br-frame").boundingBox();
  const open = () => page.evaluate(() => document.activeElement?.classList.contains("br-keys") ?? false);
  const close = async () => (await page.evaluate(() => document.activeElement?.blur()), await page.waitForTimeout(100));
  const tap = async (y) => {
    await page.touchscreen.tap(frame.x + 100, frame.y + y);
    return page.evaluate(() => window.__atOnce);
  };
  ok((await tap(20)) === false && !(await open()), "a tap on words opens no keyboard");
  await page.waitForTimeout(1300);
  ok((await tap(80)) === true, "a tap on a field opens it, while the finger is there");
  await page.waitForTimeout(900);
  await page.keyboard.type("hi");
  ok(await until(() => got.includes("a=hi")), "…and what is typed arrives in the field", got.join(" "));
  await page.waitForTimeout(1000);
  ok(await open(), "it stays open while the field has the keys");
  await tap(20);
  ok(await until(async () => !(await open())), "a tap beside the field closes it");
  await page.waitForTimeout(1500);
  for (const [y, what] of [
    [200, "editable text"],
    [260, "a field in a shadow root"],
    [320, "a field in a frame of the same site"],
  ]) {
    ok((await tap(y)) === true, `it opens for ${what}`);
    await close();
    await page.waitForTimeout(700);
  }
  await tap(20);
  await page.waitForTimeout(1500);
  ok((await tap(440)) === false, "not for a checkbox");
  await page.waitForTimeout(3200);
  ok(
    (await tap(140)) === false && (await until(open, 4000)),
    "a button that leads to a field opens it a moment later (Android allows that)",
  );
  await close();
  // Scrolled: the places move with the page.
  await page.waitForTimeout(3200);
  await page.evaluate(() => {
    const img = document.querySelector(".br-frame");
    const box = img.getBoundingClientRect();
    img.dispatchEvent(
      new WheelEvent("wheel", { clientX: box.left + 50, clientY: box.top + 50, deltaY: 1000, bubbles: true, cancelable: true }),
    );
  });
  await page.waitForTimeout(2200);
  ok((await tap(80)) === false, "after scrolling, not where the field was");
  await page.waitForTimeout(600);
  ok((await tap(220)) === true, "…but where one is now");
  ok(!errors.filter((e) => !/access control/.test(e)).length, "no page errors", errors.join(" | "));
} catch (e) {
  ok(false, "exception", String(e.stack || e).slice(0, 500));
} finally {
  await browser?.close();
  orch?.kill();
  web?.kill();
  site.close();
  other.close();
  rmSync(DIR, { recursive: true, force: true });
}
console.log(`\n${pass}/${total} checks passed`);
process.exit(pass === total ? 0 : 1);
