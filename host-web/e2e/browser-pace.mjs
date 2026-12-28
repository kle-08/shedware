// The browser window on a phone whose link is slower than the stream: a finger scrolls, and the picture must
// not fall behind. The server used to pace frames by what the connection took in; behind a proxy that takes
// everything at once (tailscale serve) frames piled up on the way: on a link of 1.3 MB/s the picture was up to
// 0.9 s late during a scroll and 1.4 s after it. Now the window reports each frame it has drawn and is sent no
// more than two it has not (POST /browser/seen), and finger moves collapse into fewer requests.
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
const LINK_BYTES_A_SECOND = 1300 * 1024;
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
// stream of frames out at LINK_BYTES_A_SECOND. Everything else passes as it is.
const link = createServer((req, res) => {
  const up = httpRequest(
    { host: "127.0.0.1", port: ORCH_PORT, path: req.url, method: req.method, headers: { ...req.headers, host: `localhost:${ORCH_PORT}` } },
    (r) => {
      res.writeHead(r.statusCode, r.headers);
      if (!String(req.url).startsWith("/browser/stream")) return r.pipe(res);
      const chunks = [];
      r.on("data", (d) => chunks.push(d));
      const timer = setInterval(() => {
        let room = LINK_BYTES_A_SECOND / 50;
        while (room > 0 && chunks.length) {
          const c = chunks[0];
          if (c.length <= room) chunks.shift();
          else chunks[0] = c.subarray(room);
          res.write(c.subarray(0, room));
          room -= Math.min(room, c.length);
        }
      }, 20);
      res.on("close", () => (clearInterval(timer), r.destroy()));
    },
  );
  up.on("error", () => res.destroy());
  req.pipe(up);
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
  const sent = { input: 0, wheel: 0, seen: 0 };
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
  sent.input = sent.wheel = 0;

  const MOVES = 120;
  const out = await page.evaluate(
    async ([CELLS, MOVES]) => {
      const img = document.querySelector(".br-frame");
      img.setPointerCapture = () => {}; // (a made-up pointer cannot be captured)
      const stage = document.querySelector(".br-stage").getBoundingClientRect();
      const canvas = document.createElement("canvas");
      const pen = canvas.getContext("2d", { willReadFrequently: true });
      const shown = []; // [when it was drawn, the time the page showed in it]
      img.addEventListener("load", () => {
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
        shown.push([Date.now(), ((Math.floor(Date.now() / 20) & 0xffffff) - v) * 20]);
      });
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
      await sleep(1500);
      const t0 = Date.now();
      // Four swipes up, as a thumb does them: about 60 moves a second, 12 px each.
      for (let swipe = 0; swipe < 4; swipe++) {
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
      await sleep(2000);
      // How late each frame was, against the freshest one seen (the cells are read with a fixed offset).
      const best = Math.min(...shown.map(([, age]) => age));
      const late = (from, to) =>
        shown
          .filter(([t]) => t >= from && t < to)
          .map(([, age]) => age - best)
          .sort((a, b) => a - b);
      const mid = (a) => a[Math.floor(a.length / 2)] ?? -1;
      return {
        before: mid(late(t0 - 1500, t0)),
        during: mid(late(t0, t1)),
        worst: late(t0, t1).at(-1) ?? -1,
        after: mid(late(t1, t1 + 2000)),
        frames: late(t0, t1).length,
      };
    },
    [CELLS, MOVES],
  );
  await page.waitForTimeout(500);
  const said = JSON.stringify({ ...out, ...sent, scrolled: Math.max(0, ...scrolls) });
  ok(
    out.frames > 20 && out.before >= 0 && out.before < 300,
    "(the time is read off the frames, and a still finger sees a fresh picture)",
    said,
  );
  ok(
    out.during < 300 && out.worst < 600,
    `while the finger scrolls the picture stays fresh (${out.during} ms late, ${out.worst} at worst)`,
    said,
  );
  ok(out.after < 300, `…and after it too (${out.after} ms late)`, said);
  ok(sent.seen > 20, "the window reports the frames it draws", said);
  ok(
    sent.wheel < MOVES * 0.8 && sent.input < MOVES * 0.8,
    `${MOVES} finger moves go out as fewer scroll steps (${sent.wheel} in ${sent.input} requests)`,
    said,
  );
  ok(Math.abs(Math.max(0, ...scrolls) - MOVES * 12) <= 24, "…and the page scrolls as far as the finger went", said);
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
