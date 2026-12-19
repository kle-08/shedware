// AUDIT.md B25 — a slow orchestrator is not a crashed interface: the shell must not end in safe mode because
// its first requests take longer than the kernel's 10-second health check.  node host-web/e2e/slow-boot.mjs
import { chromium } from "playwright";
import { spawn } from "node:child_process";
import { fileURLToPath } from "node:url";

const HOST_WEB = fileURLToPath(new URL("..", import.meta.url));
const ORCH = "http://localhost:58790"; // same host as the page (the CSP allows only that); nothing listens here, the route below answers
const SLOW_MS = 13000;
let pass = 0,
  fail = 0;
const check = (n, c, e = "") => {
  console.log(`${c ? "ok  " : "FAIL"}  ${n}${c || !e ? "" : "  — " + e}`);
  c ? pass++ : fail++;
};

const server = spawn("node", ["serve.mjs", "0"], { cwd: HOST_WEB });
const port = await new Promise((res, rej) => {
  const t = setTimeout(() => rej(new Error("server timeout")), 5000);
  server.stdout.on("data", (d) => {
    const m = d.toString().match(/serving at http:\/\/localhost:(\d+)/);
    if (m) (clearTimeout(t), res(m[1]));
  });
});
const browser = await chromium.launch({ channel: "chrome", headless: true });
try {
  // No service worker: its fetches would not pass through the route below.
  const ctx = await browser.newContext({ viewport: { width: 1200, height: 800 }, serviceWorkers: "block" });
  await ctx.addInitScript((o) => {
    try {
      localStorage.setItem("orchUrl", o);
    } catch {}
  }, ORCH);
  const page = await ctx.newPage();
  const cors = {
    "access-control-allow-origin": `http://localhost:${port}`,
    "access-control-allow-credentials": "true",
    "access-control-allow-headers": "content-type, authorization",
  };
  let slow = 0;
  const seen = [];
  page.on("request", (r) => r.url().startsWith(ORCH) && seen.push(new URL(r.url()).pathname));
  await ctx.route(ORCH + "/**", async (route) => {
    const path = new URL(route.request().url()).pathname;
    if (route.request().method() === "OPTIONS") return route.fulfill({ status: 204, headers: cors });
    // Signing in answers at once (a paired instance with sign-in switched off): the kernel finishes its own
    // start-up and loads the interface. Everything the INTERFACE asks for is slow.
    const quick = (body) => route.fulfill({ status: 200, headers: cors, contentType: "application/json", body: JSON.stringify(body) });
    if (path === "/health") return quick({ ok: true, paired: true, auth: false });
    if (path.startsWith("/session/") || path === "/pair") return quick({ ok: false, error: "sign-in is off in this test" });
    if (path === "/events") return route.abort();
    slow++;
    await new Promise((r) => setTimeout(r, SLOW_MS));
    await route
      .fulfill({
        status: 200,
        headers: cors,
        contentType: "application/json",
        body: JSON.stringify({ ok: false, error: "slow test stand-in" }),
      })
      .catch(() => {});
  });
  await page.goto(`http://localhost:${port}`, { waitUntil: "load" });
  await page.waitForTimeout(11500); // past the kernel's 10-second deadline, while the requests are still pending
  check(
    "requests to the orchestrator are still pending (the scenario is the slow one)",
    slow > 0,
    `${slow} slow; seen: ${seen.slice(0, 8).join(" ")}`,
  );
  check(
    "the shell is still on screen after the deadline — no safe mode",
    (await page.locator("#os").count()) === 1 && (await page.locator("#stage").count()) === 1,
  );
  check(
    "it was not reverted to the baseline by a failed health check",
    (await page.evaluate(() => sessionStorage.getItem("pres.attempts"))) !== "1",
  );
  await page.waitForTimeout(SLOW_MS - 9000);
  check("…and it stays up once the slow answers arrive", (await page.locator("#os").count()) === 1);
} catch (e) {
  check("exception", false, String(e).split("\n")[0]);
} finally {
  await browser.close();
  server.kill();
}
console.log(`${pass}/${pass + fail} checks passed`);
process.exit(fail ? 1 : 0);
