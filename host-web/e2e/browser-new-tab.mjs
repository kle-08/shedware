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
  res.end("<title>A page</title><p>words");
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
