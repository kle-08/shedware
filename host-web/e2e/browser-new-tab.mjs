// The browser window's new tab (issue: it was an empty black page): a search box and the sites opened lately, drawn
// by the shell over the empty page. Throwaway orchestrator + temp DB; a real browser is streamed.
//   node host-web/e2e/browser-new-tab.mjs [screenshot folder]
import { ISO_ENV } from "./iso.mjs";
import { launchBrowser } from "./browser.mjs";
import { spawn } from "node:child_process";
import { createServer } from "node:http";
import { fileURLToPath } from "node:url";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const HOST_WEB = fileURLToPath(new URL("..", import.meta.url));
const ORCH = fileURLToPath(new URL("../../orchestrator", import.meta.url));
const WEB_PORT = 8971,
  ORCH_PORT = 8972;
const DIR = mkdtempSync(join(tmpdir(), "pai-browser-newtab-"));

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
const SHOTS = process.argv[2] || "";
const got = [];
const site = createServer((req, res) => {
  got.push(req.headers.host.split(":")[0] + req.url);
  res.setHeader("content-type", "text/html");
  if (req.url === "/key") return res.end("ok");
  res.end(
    `<title>A page</title><body style="margin:0"><button style="width:300px;height:100px" onclick="const w = window.open(''); w.document.write('<title>Receipt</title><button style=width:300px;height:100px onclick=fetch(&quot;${"http://" + req.headers.host}/written&quot;,{mode:&quot;no-cors&quot;})>print</button>')">open</button><script>addEventListener("keydown", () => fetch("/key"))</script>`,
  );
});

let orch, web, browser;
try {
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
  browser = await launchBrowser();
  const ctx = await browser.newContext({
    viewport: { width: 390, height: 780 },
    hasTouch: true,
    isMobile: true,
    deviceScaleFactor: 2,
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
  const fresh = page.locator(".br-new");
  await fresh.waitFor({ timeout: 20000 });
  const names = () => page.locator(".br-new-name").allTextContents();
  ok((await page.locator(".br-new-box").isVisible()) && !(await names()).length, "the first opening shows a search box, and no sites yet");
  const port = site.address().port;
  await page.locator(".br-new-box").tap();
  await page.keyboard.type(`127.0.0.1:${port}/one`);
  await page.keyboard.press("Enter");
  ok(await until(() => got.includes("127.0.0.1/one")), "an address typed there opens", got.join(" "));
  ok(await until(async () => !(await fresh.isVisible())), "…and the page takes its place");
  await page.waitForTimeout(800);
  await page.fill(".br-addr", `localhost:${port}/two`);
  await page.press(".br-addr", "Enter");
  ok(await until(() => got.includes("localhost/two")), "(a second site)");
  await page.waitForTimeout(1200);
  await page.locator(".br-tab-new").first().tap();
  await fresh.waitFor({ timeout: 6000 });
  ok(
    await until(async () => (await names()).join() === "localhost,127.0.0.1"),
    "a new tab shows the sites opened lately, each once, the last first",
    (await names()).join(),
  );
  if (SHOTS) await page.screenshot({ path: join(SHOTS, "new-tab.png") });
  got.length = 0;
  await page.locator(".br-new-site").nth(1).tap();
  ok(await until(() => got.includes("127.0.0.1/")), "a site opens at a tap", got.join(" "));
  ok(await until(async () => !(await fresh.isVisible())), "…in that tab");
  await page.locator(".br-tab-private").tap();
  await fresh.waitFor({ timeout: 6000 });
  await page.waitForTimeout(800);
  ok(!(await names()).length, "a private tab does not show where the owner has been", (await names()).join());
  await page.locator(".br-tab.active .br-tab-x").tap();
  ok(await until(async () => !(await fresh.isVisible())), "closed, the page before it is on screen again");
  // ── what the review of #176 found ──
  await page.waitForTimeout(500);
  const frame = await page.locator(".br-frame").boundingBox();
  await page.touchscreen.tap(frame.x + 100, frame.y + 50);
  ok(
    await until(async () => (await page.locator(".br-tab.active").count()) === 1 && (await page.locator(".br-tab").count()) >= 3),
    "(a page opens a tab and writes into it)",
  );
  await page.waitForTimeout(1000);
  ok(!(await fresh.isVisible()), "a tab that a page opened and wrote into is not covered");
  await page.touchscreen.tap(frame.x + 100, frame.y + 50);
  ok(await until(() => got.some((g) => g.endsWith("/written"))), "…and can be used", got.join(" "));
  await page.locator(".br-tab-new").first().tap();
  await fresh.waitFor({ timeout: 6000 });
  ok(await until(async () => (await names()).length > 0), "(a new tab with sites)");
  const menu = await page.evaluate(() =>
    [".br-new-box", ".br-frame"].map((c) =>
      document.querySelector(c).dispatchEvent(new MouseEvent("contextmenu", { bubbles: true, cancelable: true })),
    ),
  );
  ok(menu.join() === "true,false", "its box keeps the browser's menu (paste), the page's picture does not", menu.join());
  await page.locator(".br-hist-btn").tap();
  await page.locator(".br-hist-clear").tap();
  await page.locator(".br-hist-clear").tap();
  ok(await until(async () => !(await names()).length), "a cleared history leaves no sites there");
  await page.locator(".br-hist-head .icon-btn").tap();
  await page.locator(".br-kb").tap();
  ok(
    await page.evaluate(() => document.activeElement?.classList.contains("br-new-box")),
    "the keyboard button types into its box, not into the page under it",
  );
  await page.evaluate(() => document.activeElement.blur());
  // The connection goes: the message covers the page, and nothing under it can be pressed.
  await page.route("**/browser/stream*", (route) => route.abort());
  await ctx.setOffline(true);
  await page.evaluate(() => {
    // (left and back: the stream is opened again, and cannot be)
    for (const hidden of [true, false]) {
      Object.defineProperty(document, "hidden", { value: hidden, configurable: true });
      document.dispatchEvent(new Event("visibilitychange"));
    }
  });
  ok(
    await until(() => page.evaluate(() => !document.querySelector(".br-note").hidden && document.querySelector(".br-new").inert), 8000),
    "under a message nothing of it can be pressed",
  );
  // On a computer the keys go to the page that opens, as after the address bar.
  const desk = await (await browser.newContext({ viewport: { width: 1200, height: 800 }, serviceWorkers: "block" })).newPage();
  await desk.addInitScript((u) => localStorage.setItem("orchUrl", u), `http://localhost:${ORCH_PORT}`);
  await desk.goto(`http://localhost:${WEB_PORT}`, { waitUntil: "load" });
  await desk.locator("#rail .wsitem").first().waitFor({ timeout: 15000 });
  await desk.click("#browser-btn");
  await desk.locator(".br-new-box").waitFor({ timeout: 8000 });
  await desk.waitForTimeout(500);
  ok(
    await until(() => desk.evaluate(() => document.activeElement?.classList.contains("br-new-box"))),
    "on a computer, what is typed at once goes into the box",
  );
  await desk.keyboard.type(`127.0.0.1:${port}/keys`);
  await desk.keyboard.press("Enter");
  await until(() => got.includes("127.0.0.1/keys"));
  await desk.waitForTimeout(800);
  await desk.keyboard.press("j");
  ok(
    await until(() => got.includes("127.0.0.1/key")),
    "on a computer, what is typed next goes to the page that opened",
    got.slice(-4).join(" "),
  );
  await desk.context().close();
  ok(!errors.filter((e) => !/access control/.test(e)).length, "no page errors", errors.join(" | "));
} catch (e) {
  ok(false, "exception", String(e.stack || e).slice(0, 500));
} finally {
  await browser?.close();
  orch?.kill();
  web?.kill();
  site.close();
  rmSync(DIR, { recursive: true, force: true });
}
console.log(`\n${pass}/${total} checks passed`);
process.exit(pass === total ? 0 : 1);
