// The browser window on a phone whose link is slower than the stream: a finger scrolls, and the picture must
// not fall behind. The server used to pace frames by what the connection took in; behind a proxy that takes
// everything at once (tailscale serve) frames piled up on the way: on a link of 1.3 MB/s the picture was up to
// 0.9 s late during a scroll and 1.4 s after it. Now the window reports each frame it has drawn and is sent no
// more than a few it has not (POST /browser/seen), and finger moves collapse into fewer requests. Two links are
// tried: a narrow one (1.3 MB/s), where frames must not queue, and a far, wide one (100 ms each way, as through a
// relay), where several frames must be on the way or the frame rate drops.
// The page shows the time as a row of black and white cells; the test reads it off each frame that is drawn.
// Throwaway orchestrator + temp DB; a real browser is streamed.   node host-web/e2e/browser-pace.mjs
import { ISO_ENV } from "./iso.mjs";
import { launchBrowser } from "./browser.mjs";
import { spawn } from "node:child_process";
import { createServer, request as httpRequest } from "node:http";
import { fileURLToPath } from "node:url";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const HOST_WEB = fileURLToPath(new URL("..", import.meta.url));
const ORCH = fileURLToPath(new URL("../../orchestrator", import.meta.url));
const WEB_PORT = 8931,
  ORCH_PORT = 8932,
  LINK_PORT = 8933;
/** The link between the page and the orchestrator, changed between the parts of the test. */
const LINK = { bytesASecond: Infinity, delayMs: 0 };
const DIR = mkdtempSync(join(tmpdir(), "pai-browser-pace-"));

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

// A long page: the time in 24 cells along the top, and where it has scrolled to, told to this test.
const scrolls = [];
const CELLS = 24;
const site = createServer((req, res) => {
  if (req.url === "/log") {
    let body = "";
    req.on("data", (d) => (body += d));
    req.on("end", () => {
      scrolls.push(...JSON.parse(body));
      res.end("ok");
    });
    return;
  }
  res.setHeader("content-type", "text/html");
  res.end(`<meta name=viewport content="width=device-width"><title>Long</title>
<style>body{margin:0;font:16px sans-serif}#bar{position:fixed;top:0;left:0;right:0;height:40px;display:flex}#bar i{flex:1}
section{height:220px;padding:60px 16px 0;border-bottom:3px solid #000}</style>
<div id=bar>${"<i></i>".repeat(CELLS)}</div>
${Array.from({ length: 60 }, (_, i) => `<section style="background:hsl(${(i * 47) % 360} 70% ${55 + (i % 3) * 12}%)"><h2>Section ${i}</h2><p>${"Lorem ipsum dolor sit amet. ".repeat(6)}</p></section>`).join("")}
<script>
const cells = [...document.querySelectorAll("#bar i")];
const tick = () => { const v = Math.floor(Date.now() / 20); cells.forEach((c, i) => (c.style.background = (v >> i) & 1 ? "#fff" : "#000")); requestAnimationFrame(tick); };
tick();
let log = [];
addEventListener("scroll", () => log.push(Math.round(scrollY)));
setInterval(() => { if (log.length) { fetch("/log", { method: "POST", body: JSON.stringify(log) }); log = []; } }, 150);
</script>`);
});

// The link: it takes what the orchestrator sends at once, as a proxy on the same machine does, and lets the
// stream of frames out LINK.delayMs later, at LINK.bytesASecond. Requests take LINK.delayMs to arrive.
const link = createServer((req, res) => {
  const forward = () => {
    const up = httpRequest(
      {
        host: "127.0.0.1",
        port: ORCH_PORT,
        path: req.url,
        method: req.method,
        headers: { ...req.headers, host: `localhost:${ORCH_PORT}` },
      },
      (r) => {
        res.writeHead(r.statusCode, r.headers);
        if (!String(req.url).startsWith("/browser/stream")) return r.pipe(res);
        const chunks = []; // [when it may leave, the bytes]
        r.on("data", (d) => chunks.push([Date.now() + LINK.delayMs, d]));
        const timer = setInterval(() => {
          let room = LINK.bytesASecond / 100;
          while (room > 0 && chunks.length && chunks[0][0] <= Date.now()) {
            const c = chunks[0][1];
            if (c.length <= room) chunks.shift();
            else chunks[0][1] = c.subarray(room);
            res.write(c.subarray(0, room));
            room -= Math.min(room, c.length);
          }
        }, 10);
        res.on("close", () => (clearInterval(timer), r.destroy()));
      },
    );
    up.on("error", () => res.destroy());
    req.pipe(up);
  };
  if (LINK.delayMs && req.method === "POST") setTimeout(forward, LINK.delayMs);
  else forward();
});

let orch, web, browser;
try {
  await new Promise((r) => site.listen(0, "127.0.0.1", r));
  await new Promise((r) => link.listen(LINK_PORT, "127.0.0.1", r));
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
  const ctx = await browser.newContext({ viewport: { width: 390, height: 780 }, hasTouch: true, isMobile: true, deviceScaleFactor: 2 });
  await ctx.addInitScript((u) => localStorage.setItem("orchUrl", u), `http://localhost:${LINK_PORT}`);
  const page = await ctx.newPage();
  const sent = { input: 0, wheel: 0, seen: 0, taken: 0 };
  page.on("response", async (r) => {
    if (r.url().endsWith("/browser/seen") && (await r.json().catch(() => null))?.ok) sent.taken++;
  });
  page.on("request", (r) => {
    if (r.url().endsWith("/browser/seen")) sent.seen++;
    if (!r.url().endsWith("/browser/input")) return;
    sent.input++;
    sent.wheel += JSON.parse(r.postData()).events.filter((e) => e.t === "wheel").length;
  });
  await page.goto(`http://localhost:${WEB_PORT}`, { waitUntil: "load" });
  await page.locator("#os.phone").waitFor({ timeout: 15000 });
  await page.waitForTimeout(1000);
  await page.click("#browser-btn");
  await page.locator(".br-frame").waitFor({ timeout: 8000 });
  await page.waitForFunction(() => document.querySelector(".br-frame").naturalWidth > 0, null, { timeout: 20000 });
  const went = await page.evaluate(
    async (u) => (await import("/js/api.js")).api("/browser/do", { op: "go", url: u }),
    `http://127.0.0.1:${site.address().port}/`,
  );
  ok(went.ok, "the long page opens", JSON.stringify(went));
  await page.waitForTimeout(2500);

  const MOVES = 120;
  /** Four swipes up with a finger; how late the frames drawn were, and how many were drawn a second. */
  const swipe = () =>
    page.evaluate(
      async ([CELLS, MOVES]) => {
        const img = document.querySelector(".br-frame");
        img.setPointerCapture = () => {}; // (a made-up pointer cannot be captured)
        const stage = document.querySelector(".br-stage").getBoundingClientRect();
        const canvas = document.createElement("canvas");
        const pen = canvas.getContext("2d", { willReadFrequently: true });
        const shown = []; // [when it was drawn, the time the page showed in it]
        const read = () => {
          const k = img.naturalWidth / stage.width;
          canvas.width = img.naturalWidth;
          canvas.height = Math.ceil(40 * k);
          pen.drawImage(img, 0, 0);
          const row = pen.getImageData(0, Math.round(20 * k), img.naturalWidth, 1).data;
          let v = 0;
          for (let i = 0; i < CELLS; i++) {
            const x = Math.floor(((i + 0.5) / CELLS) * img.naturalWidth) * 4;
            if (row[x] + row[x + 1] + row[x + 2] > 384) v |= 1 << i;
          }
          // (Nine cells tell ten seconds, which is enough: a cell misread further up counted as minutes.)
          shown.push([Date.now(), (((Math.floor(Date.now() / 20) & 511) - (v & 511) + 512) % 512) * 20]);
        };
        img.addEventListener("load", read);
        const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
        const box = img.getBoundingClientRect();
        const finger = (type, y) =>
          img.dispatchEvent(
            new PointerEvent(type, {
              pointerType: "touch",
              pointerId: 7,
              isPrimary: true,
              clientX: box.left + box.width / 2,
              clientY: y,
              bubbles: true,
              cancelable: true,
            }),
          );
        await sleep(700);
        const t0 = Date.now();
        // As a thumb does them: about 60 moves a second, 12 px each.
        for (let n = 0; n < 4; n++) {
          let y = box.top + box.height * 0.8;
          finger("pointerdown", y);
          for (let i = 0; i < MOVES / 4; i++) {
            await sleep(16);
            finger("pointermove", (y -= 12));
          }
          finger("pointerup", y);
          await sleep(120);
        }
        const t1 = Date.now();
        await sleep(1200);
        img.removeEventListener("load", read);
        // How late each frame was, against the freshest one seen (the cells are read with a fixed offset).
        const best = Math.min(...shown.map(([, age]) => age));
        const late = (from, to) =>
          shown
            .filter(([t]) => t >= from && t < to)
            .map(([, age]) => age - best)
            .sort((a, b) => a - b);
        const mid = (a) => a[Math.floor(a.length / 2)] ?? -1;
        return {
          before: mid(late(t0 - 700, t0)),
          during: mid(late(t0, t1)),
          worst: late(t0, t1).at(-1) ?? -1,
          after: mid(late(t1, t1 + 1200)),
          fps: Math.round(late(t0, t1).length / ((t1 - t0) / 1000)),
        };
      },
      [CELLS, MOVES],
    );
  const far = () => Math.max(0, ...scrolls);

  // ── a narrow link ──
  LINK.bytesASecond = 1300 * 1024;
  await page.waitForTimeout(500);
  Object.assign(sent, { input: 0, wheel: 0, seen: 0, taken: 0 });
  let from = far();
  let out = await swipe();
  await page.waitForTimeout(500);
  let said = JSON.stringify({ ...out, ...sent, scrolled: far() - from });
  ok(
    out.fps > 5 && out.before >= 0 && out.before < 300,
    "(the time is read off the frames, and a still finger sees a fresh picture)",
    said,
  );
  ok(
    out.during < 300 && out.worst < 600,
    `a narrow link: while the finger scrolls the picture stays fresh (${out.during} ms late, ${out.worst} at worst)`,
    said,
  );
  ok(out.after < 300, `…and after it too (${out.after} ms late)`, said);
  ok(sent.taken > 20, "the window reports the frames it draws, with the token the stream gave it", said);
  ok(
    sent.input > 20 && sent.input < 150,
    `${MOVES} finger moves and the gliding after them are at most a request every 30 ms (${sent.input})`,
    said,
  );
  ok(far() - from >= MOVES * 12 - 24, "…and the page scrolls at least as far as the finger went (it glides on)", said);

  // ── a far, wide link: 250 ms each way, as a phone on a poor Wi-Fi was measured (430 to 675 ms there and back) ──
  // Against what this machine draws over a link with no delay, in the same run: it may be busy with other things.
  LINK.bytesASecond = Infinity;
  await page.waitForTimeout(1000);
  const near = await swipe();
  LINK.delayMs = 250;
  await page.waitForTimeout(1000);
  Object.assign(sent, { input: 0 });
  out = await swipe(); // the first one: a swipe is over before anything slow has been learned
  said = JSON.stringify({ near, far: out, ...sent });
  ok(
    out.fps >= near.fps * 0.6,
    `a far, wide link keeps its frame rate, from the first swipe (${out.fps} a second, ${near.fps} with no delay)`,
    said,
  );
  ok(out.during < 300 && out.after < 300, `…and its picture fresh (${out.during} ms late over the link's own delay)`, said);

  // ── the stream ends and starts again: a new one, with its own token and its own frame numbers ──
  LINK.delayMs = 0;
  // (The page is hidden and shown again, as when the owner leaves the tab and comes back: the stream ends and starts.)
  const hidden = (yes) =>
    page.evaluate((yes) => {
      Object.defineProperty(document, "hidden", { value: yes, configurable: true });
      document.dispatchEvent(new Event("visibilitychange"));
    }, yes);
  await hidden(true);
  await page.waitForTimeout(500);
  await hidden(false);
  await page.waitForTimeout(800);
  Object.assign(sent, { seen: 0, taken: 0 });
  await page.waitForTimeout(2500);
  ok(sent.taken > 10 && sent.taken >= sent.seen - 2, `started again, its reports are taken (${sent.taken} of ${sent.seen})`);

  // ── a finger lifted while it moves leaves the page gliding; the next touch stops it; a finger that rests first does not ──
  const glided = await page.evaluate(async () => {
    const img = document.querySelector(".br-frame");
    img.setPointerCapture = () => {};
    const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
    const box = img.getBoundingClientRect();
    const finger = (type, y) =>
      img.dispatchEvent(
        new PointerEvent(type, {
          pointerType: "touch",
          pointerId: 8,
          isPrimary: true,
          clientX: box.left + box.width / 2,
          clientY: y,
          bubbles: true,
          cancelable: true,
        }),
      );
    const drag = async (rest) => {
      let y = box.top + box.height * 0.3;
      finger("pointerdown", y);
      for (let i = 0; i < 12; i++) (await sleep(16), finger("pointermove", (y += 10)));
      await sleep(rest);
      window.__wheel = 0;
      finger("pointerup", y);
    };
    const send = window.fetch;
    window.__wheel = 0;
    window.fetch = (u, o) => {
      if (String(u).endsWith("/browser/input"))
        for (const e of JSON.parse(o.body).events) window.__wheel += e.t === "wheel" ? Math.abs(e.dy) : e.t === "mouse" ? 1e6 : 0;
      return send(u, o);
    };
    await drag(0);
    await sleep(1500);
    const free = Math.round(window.__wheel);
    await drag(0);
    await sleep(120);
    finger("pointerdown", box.top + 200); // a touch that stops the page: no tap
    finger("pointerup", box.top + 200);
    await sleep(60);
    const stopped = Math.round(window.__wheel);
    await sleep(500);
    const later = Math.round(window.__wheel);
    await drag(200);
    await sleep(400);
    const rested = Math.round(window.__wheel);
    window.fetch = send;
    return { free, stopped, later, rested };
  });
  ok(
    glided.free > 80 && glided.free < 600,
    `the page glides on when a moving finger is lifted (${glided.free} px)`,
    JSON.stringify(glided),
  );
  ok(
    glided.later === glided.stopped && glided.stopped < glided.free,
    "…the next touch stops it, and does not click",
    JSON.stringify(glided),
  );
  ok(glided.rested < 15, "…and a finger that rested first leaves it where it is", JSON.stringify(glided));

  // ── one report hangs (the phone changed networks): the next ones do not wait behind it, and it is ended ──
  let hung = 0,
    ended = 0;
  page.on("requestfailed", (r) => r.url().endsWith("/browser/seen") && ended++);
  await page.route("**/browser/seen", (route) => (hung++ ? route.continue() : undefined)); // the first is never answered
  await page.waitForTimeout(500);
  Object.assign(sent, { taken: 0 });
  await page.waitForTimeout(3500);
  ok(hung > 1 && sent.taken > 5, `a report that hangs is given up after 2 s (${sent.taken} taken after it)`);
  ok(ended === 1, "…and ended, so that it does not hold a connection the owner's taps need", String(ended));

  // ── a hard flick while a request is on its way: the steps that wait add up, but not past what the server takes ──
  const steps = [];
  await page.route("**/browser/input", async (route) => {
    steps.push(...JSON.parse(route.request().postData()).events.filter((e) => e.t === "wheel"));
    await new Promise((r) => setTimeout(r, 600));
    await route.continue();
  });
  await page.evaluate(() => {
    const img = document.querySelector(".br-frame");
    const box = img.getBoundingClientRect();
    const at = { clientX: box.left + box.width / 2, clientY: box.top + box.height / 2, bubbles: true, cancelable: true };
    for (let i = 0; i < 9; i++) img.dispatchEvent(new WheelEvent("wheel", { ...at, deltaY: 1500 }));
  });
  await page.waitForTimeout(1800);
  const flicked = steps.reduce((sum, e) => sum + e.dy, 0);
  ok(flicked === 13500 && steps.every((e) => Math.abs(e.dy) <= 5000), `a hard flick loses nothing (${steps.map((e) => e.dy).join(" + ")})`);
} catch (e) {
  ok(false, "exception", String(e.stack || e).slice(0, 500));
} finally {
  await browser?.close();
  orch?.kill();
  web?.kill();
  site.close();
  link.close();
  rmSync(DIR, { recursive: true, force: true });
}
console.log(`\n${pass}/${total} checks passed`);
process.exit(pass === total ? 0 : 1);
