// The browser window on a phone: a finger that starts on a slider of the page and goes along it drags it (a video's
// seek bar); across it, or beside it, a drag scrolls as before. Answers of the server take half a second here.
// Throwaway orchestrator + temp DB; a real browser is streamed.
//   node host-web/e2e/browser-slider.mjs            in Chromium
//   PAI_WEBKIT=<path of a WebKit> node …            the same in WebKit, as an iPhone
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
const WEB_PORT = 8951,
  ORCH_PORT = 8952;
const DIR = mkdtempSync(join(tmpdir(), "pai-browser-slider-"));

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
const got = []; // what the page says
const site = createServer((req, res) => {
  if (req.url.startsWith("/got?")) {
    got.push(decodeURIComponent(req.url.slice(5)));
    return res.end("ok");
  }
  res.setHeader("content-type", "text/html");
  res.end(`<meta name=viewport content="width=device-width"><title>Sliders</title>
<style>body{margin:0;height:3000px}body>*{position:absolute;left:40px;width:300px;margin:0;touch-action:none}</style>
<div id=bar role=slider style="top:60px;height:6px;background:red"></div>
<input id=range type=range min=0 max=100 value=0 style="top:120px;height:20px">
<div id=faded style="top:200px;height:6px;opacity:0"><div role=slider style="height:6px"></div></div>
<div id=tall role=slider aria-orientation=vertical style="top:260px;left:180px;width:8px;height:180px;background:blue"></div>
<script>
const say = (t) => fetch("/got?" + encodeURIComponent(t));
for (const el of [bar, tall]) {
  let held = false;
  const at = (e) => { const r = el.getBoundingClientRect(); return Math.round(100 * (el === bar ? (e.clientX - r.left) / r.width : (e.clientY - r.top) / r.height)); };
  el.onpointerdown = (e) => { held = true; el.setPointerCapture(e.pointerId); say(el.id + " down " + at(e)); };
  el.onpointermove = (e) => held && say(el.id + " move " + at(e));
  el.onpointerup = (e) => { held = false; say(el.id + " up " + at(e)); };
}
range.onchange = () => say("range " + range.value);
let y = 0; setInterval(() => scrollY !== y && say("scrolled " + Math.round(y = scrollY)), 100);
</script>`);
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
  const frame = await page.locator(".br-frame").boundingBox();
  /** One finger from here to there, in steps, as a hand does it; `end` false: the phone takes the touch away. */
  const finger = async ([x0, y0], [x1, y1], end = "pointerup") => {
    got.length = 0;
    await page.evaluate(
      async ([x0, y0, x1, y1, end]) => {
        const img = document.querySelector(".br-frame");
        img.setPointerCapture = () => {}; // (a made-up pointer cannot be captured)
        const send = (type, x, y) =>
          img.dispatchEvent(
            new PointerEvent(type, {
              pointerType: "touch",
              pointerId: 5,
              isPrimary: true,
              clientX: x,
              clientY: y,
              bubbles: true,
              cancelable: true,
            }),
          );
        send("pointerdown", x0, y0);
        for (let i = 1; i <= 20; i++) {
          await new Promise((r) => setTimeout(r, 25));
          send("pointermove", x0 + ((x1 - x0) * i) / 20, y0 + ((y1 - y0) * i) / 20);
        }
        await new Promise((r) => setTimeout(r, 150)); // it rests: no gliding
        send(end, x1, y1);
      },
      [frame.x + x0, frame.y + y0, frame.x + x1, frame.y + y1, end],
    );
    await page.waitForTimeout(2300);
    return got.join(", ");
  };
  const last = (what) =>
    Number(
      got
        .filter((g) => g.startsWith(what))
        .at(-1)
        ?.split(" ")
        .at(-1),
    );
  let said = await finger([70, 70], [250, 95]); // a little under the bar, and not quite level
  ok(
    /bar down 10/.test(said) && /bar move/.test(said) && last("bar up") === 70,
    "a finger along a seek bar drags it, from where it touched to where it was lifted",
    said,
  );
  ok(!/scrolled/.test(said), "…and the page does not scroll", said);
  said = await finger([70, 63], [380, 63]);
  ok(last("bar up") >= 100, "past its end it is still held, and let go there", said);
  said = await finger([50, 130], [190, 130]);
  ok(last("range") > 40 && last("range") < 60, "so is the browser's own slider", said);
  said = await finger([100, 63], [250, 63], "pointercancel");
  ok(/bar up/.test(said), "a touch the phone takes away lets go of it too", said);
  said = await finger([184, 290], [184, 380]);
  ok(/tall down/.test(said) && last("tall up") > 60 && !/scrolled/.test(said), "one that goes up and down is dragged up and down", said);
  said = await finger([100, 66], [100, 20]);
  ok(/scrolled/.test(said) && !/bar/.test(said), "a finger across a seek bar scrolls the page", said);
  // (Last: after a sideways drag where nothing goes sideways the page may take no scrolling, a fault of its own.)
  const gone = Math.max(0, last("scrolled"));
  said = await finger([100, 203 - gone], [250, 203 - gone]);
  ok(!/down|up/.test(said), "one that is faded out is not there", said);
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
