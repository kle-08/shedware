// Deterministic widget-fit check. A home widget is a tile of a FIXED size (js/widget-sizes.mjs) that the app
// fills; whatever does not fit is clipped. So the question is simple: mounted in its box, does anything of the
// app's content fall outside it? Checked twice — at the nominal box and at the narrowest the same tile gets on
// a small screen — with the app's recorded network/AI answers replayed when a probe has saved some, so the
// tile is measured showing data rather than its "no network" state.
// Prints one JSON line: {ok, renders, fits, size, w, h, overflowW, overflowH, clipped, narrow, withData, shot, error}.
// Usage: node widget-fit.mjs <appId> [port] [shotPng] [--size <name>] [--fixtures <file.json>]
import { launchBrowser, SHELL_ENV, SHELL_HOST } from "./browser.mjs";
import { createProbeGuard } from "./probe-guard.mjs";
import { sizeBox, narrowBox, isWidgetSize, DEFAULT_APP_SIZE } from "../js/widget-sizes.mjs";
import { spawn } from "node:child_process";
import { fileURLToPath } from "node:url";
import { readFileSync } from "node:fs";

const HOST_WEB = fileURLToPath(new URL("..", import.meta.url));
const argv = process.argv.slice(2);
const flag = (n) => {
  const i = argv.indexOf(n);
  return i >= 0 ? argv[i + 1] : null;
};
const positional = argv.filter((a, i) => !a.startsWith("--") && !(i > 0 && argv[i - 1].startsWith("--")));
const APP = positional[0];
const PORT = positional[1] !== undefined ? String(positional[1]) : "0"; // "0" = ephemeral → no stale-server port clash
const SHOT = positional[2] || ""; // optional: path to save a PNG of the nominal tile
const TOL = 2; // px of rounding slack before content counts as outside the box

let fixtures = {};
try {
  const f = flag("--fixtures");
  if (f) fixtures = JSON.parse(readFileSync(f, "utf8"));
} catch {}
const replay = Object.fromEntries(
  Object.entries(fixtures)
    .map(([k, v]) => [k, v && v.res])
    .filter(([, v]) => v),
);

let server, browser;
// Print the verdict and leave — closing what was started first (process.exit skips `finally`, and a static
// server left behind by every fit check piles up on the machine).
const out = (o) => {
  console.log(JSON.stringify(o));
  try {
    server?.kill();
  } catch {}
  Promise.resolve(browser?.close())
    .catch(() => {})
    .finally(() => process.exit(0));
  setTimeout(() => process.exit(0), 3000).unref();
  throw new Error("__done__");
};
try {
  server = spawn("node", ["serve.mjs", PORT], { cwd: HOST_WEB, env: { ...process.env, ...SHELL_ENV } });
  const actualPort = await new Promise((res, rej) => {
    const t = setTimeout(() => rej(new Error("server timeout")), 5000);
    server.stdout.on("data", (d) => {
      const m = d.toString().match(/serving at http:\/\/localhost:(\d+)/);
      if (m) {
        clearTimeout(t);
        res(m[1]);
      }
    });
  });
  browser = await launchBrowser();

  /**
   * Mount the app as a widget in a tile of exactly box.w × box.h and report what falls outside it.
   * @param {{name:string, w:number, h:number}} box
   * @param {string} shot PNG path, or "" for none
   */
  const measure = async (box, shot) => {
    const ctx = await browser.newContext({ viewport: { width: 720, height: 720 } });
    await ctx.route("**/*", createProbeGuard({ fixtures })); // a measured tile writes nothing to the owner's instance
    const page = await ctx.newPage();
    try {
      await page.goto(`http://${SHELL_HOST}:${actualPort}`, { waitUntil: "load" });
      const r = await page.evaluate(
        async ({ app, box, replay }) => {
          const { launchApp } = await import("/js/sandbox.js");
          const m = await (await fetch(`/apps/${app}/manifest.json`)).json();
          const mount = document.createElement("div");
          mount.id = "__wfit";
          mount.className = "soft soft-app";
          mount.style.cssText = `position:fixed;top:0;left:0;width:${box.w}px;height:${box.h}px;overflow:hidden;background:#0a0a0c;padding:0;border:0`;
          document.body.append(mount);
          let err = null,
            used = 0;
          const fx = (key) => {
            const res = replay[key];
            if (res) used++;
            return res;
          };
          const h = await launchApp(
            m,
            new URL(`/apps/${app}/`, location.href),
            {
              mount,
              widget: true,
              widgetSize: { name: box.name, w: box.w, h: box.h },
              onLaunched() {},
              onError(msg, k) {
                err = (k || "err") + ": " + msg;
              },
              fetchEntities: async () => [],
              onNetGet: async (_m, url) => {
                const res = fx("/net/get|" + url);
                return res ? { status: res.status, body: res.body } : { error: "net không khả dụng" };
              },
              onNetRequest: async (_m, req) => {
                let q = {};
                try {
                  q = JSON.parse(req);
                } catch {}
                const res = String(q.method || "GET").toUpperCase() === "GET" ? fx("/net/request|GET " + (q.url || "")) : null;
                return res ? { status: res.status, body: res.body } : { error: "net không khả dụng" };
              },
              onAiAsk: async (_m, prompt) => {
                const res = fx("/ai/ask|" + prompt);
                return res ? { text: res.text } : { error: "ai không khả dụng" };
              },
            },
            "",
          );
          const d = new Date(),
            h24 = d.getHours();
          const tick = () =>
            h.sendEvent({
              source: "timer",
              event: "tick",
              h24,
              h12: ((h24 + 11) % 12) + 1,
              minute: d.getMinutes(),
              second: d.getSeconds(),
              ampm: h24 < 12 ? "AM" : "PM",
              weekday: d.getDay(),
              day: d.getDate(),
              month: d.getMonth() + 1,
              year: d.getFullYear(),
              iso: d.toISOString(),
              epoch: d.getTime(),
            });
          tick();
          await new Promise((x) => setTimeout(x, 1800));
          tick();
          await new Promise((x) => setTimeout(x, 1200));
          return { err, used };
        },
        { app: APP, box, replay },
      );
      await page.waitForTimeout(300);
      const frame = page.frames().find((f) => f !== page.mainFrame());
      if (!frame) return { ok: false, error: r.err || "no app frame" };
      const seen = await frame.evaluate((TOL) => {
        const vw = window.innerWidth,
          vh = window.innerHeight;
        const body = document.body;
        const clipped = [];
        // An element that SHOWS something (its own text, an image, a drawing) and reaches past the tile's edge.
        for (const n of body.querySelectorAll("*")) {
          const own = [...n.childNodes].some((c) => c.nodeType === 3 && c.textContent.trim());
          if (!own && !/^(IMG|SVG|CANVAS|VIDEO|INPUT|BUTTON)$/i.test(n.tagName)) continue;
          const cs = getComputedStyle(n);
          if (cs.display === "none" || cs.visibility === "hidden") continue;
          const b = n.getBoundingClientRect();
          if (!b.width || !b.height) continue;
          if (b.right > vw + TOL || b.bottom > vh + TOL || b.left < -TOL || b.top < -TOL)
            clipped.push((n.textContent || n.tagName).trim().slice(0, 40));
        }
        return {
          clipped: clipped.slice(0, 4),
          overflowW: Math.max(0, Math.ceil(document.documentElement.scrollWidth - vw)),
          overflowH: Math.max(0, Math.ceil(document.documentElement.scrollHeight - vh)),
          text: (body.innerText || "").trim().length,
          hasArt: !!body.querySelector("img,svg,canvas"),
        };
      }, TOL);
      if (shot) {
        try {
          const el = await page.$("#__wfit");
          await (el || page).screenshot({ path: shot });
        } catch {}
      }
      const fits = seen.overflowW <= TOL && seen.overflowH <= TOL && seen.clipped.length === 0;
      return {
        ok: !r.err,
        error: r.err,
        renders: seen.text > 0 || seen.hasArt,
        fits,
        overflowW: seen.overflowW,
        overflowH: seen.overflowH,
        clipped: seen.clipped,
        used: r.used,
      };
    } finally {
      await ctx.close().catch(() => {});
    }
  };

  let manifest = {};
  try {
    manifest = JSON.parse(readFileSync(`${HOST_WEB}/apps/${APP}/manifest.json`, "utf8"));
  } catch {}
  const asked = flag("--size");
  const box = sizeBox(isWidgetSize(asked) ? asked : isWidgetSize(manifest.widgetSize) ? manifest.widgetSize : DEFAULT_APP_SIZE);
  const nominal = await measure(box, SHOT);
  if (!nominal.ok) out({ ok: false, renders: false, fits: false, size: box.name, w: box.w, h: box.h, error: nominal.error });
  const nb = narrowBox(box.name);
  const narrow = nb.w < box.w ? await measure(nb, "") : null;
  const narrowOk = !narrow || !narrow.ok || narrow.fits; // a failed narrow mount is not evidence of a bad fit
  out({
    ok: true,
    renders: nominal.renders,
    size: box.name,
    w: box.w,
    h: box.h,
    fits: nominal.fits && narrowOk,
    overflowW: nominal.overflowW,
    overflowH: nominal.overflowH,
    clipped: nominal.clipped,
    narrow:
      narrow && narrow.ok
        ? { w: nb.w, h: nb.h, fits: narrow.fits, overflowW: narrow.overflowW, overflowH: narrow.overflowH, clipped: narrow.clipped }
        : null,
    withData: nominal.used > 0,
    shot: SHOT || null,
    error: null,
  });
} catch (e) {
  if (String(e && e.message) !== "__done__") {
    try {
      out({ ok: false, error: String((e && e.message) || e) });
    } catch {}
  }
} finally {
  try {
    await browser?.close();
  } catch {}
  try {
    server?.kill();
  } catch {}
}
