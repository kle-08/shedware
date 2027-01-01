// Runs a built graphics app once, in a browser, before it is installed (the build's check for this tier:
// orchestrator/build/graphics-build.ts). Prints one JSON line: did it start, what it logged, whether the
// canvas shows anything, its frame rate. An app that has not started when the time is up, and has reported no
// error, is watched for GRACE_SECONDS more: long enough for the page to end a worker that hangs (ten seconds)
// and say so, and for a slow start to finish. The report then says how long it waited and whether the worker
// was answering, so that "did not start" comes with a reason.
//
// The browser draws with the machine's graphics card when it has one, as the owner's window will, and with
// Chrome's software renderer when it has none (or PAI_GRAPHICS_CHECK_GPU=off). In software one frame of a
// scene with shadows and reflections takes a second or more (one such app: 0 to 3 frames a second, against
// 49 to 56 on an Intel card, 2026-12-24), so an app that is fine in the owner's window can fail to start in
// the time this check waits. The report says which one drew (`renderer`, `gpu`).
//
//   node host-web/e2e/graphics-render.mjs <folder holding the app's app.mjs> [seconds] [file to save a picture in]
//                                         [folder of the app's pictures: <name>.png | "hang"]
//
// With a folder of pictures the app is given them when it asks (env.picture); without one every picture it
// asks for is missing, as in the build's check, where they are not made yet. With "hang" a request for a
// picture is never answered, as when the orchestrator cannot be reached.
//
// It serves the shell's own files with the shell's own policy (serve.mjs) and launches the app with the
// shell's own launcher (js/graphics/launch.js), so what runs here is what the owner's window will run. It
// talks to no orchestrator: there is no storage handler, so what the app stores stays in this throwaway
// browser and nothing of an install is read or written (no probe guard is needed for that reason).
import { launchBrowser } from "./browser.mjs";
import { cspFor } from "../serve.mjs";
import { spawn } from "node:child_process";
import { cpSync, existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const HOST_WEB = fileURLToPath(new URL("..", import.meta.url));
const from = process.argv[2] ? resolve(process.argv[2]) : "";
const seconds = Math.min(30, Math.max(2, Number(process.argv[3]) || 5));
const picture = process.argv[4] && process.argv[4] !== "-" ? resolve(process.argv[4]) : "";
const hang = process.argv[5] === "hang";
const pictures = process.argv[5] && !hang ? resolve(process.argv[5]) : "";
const GRACE_SECONDS = 12;
// EGL straight on the card: the one way found that works from a process with no display (a service).
// "--use-angle=gl" drew in software there. Measured on Linux with an Intel card only.
const HARDWARE = ["--use-angle=gl-egl"];
const SOFTWARE = ["--enable-unsafe-swiftshader", "--use-angle=swiftshader"];
/** Is this WebGL renderer name a program rather than a graphics card? "" (no WebGL at all) counts as one. */
const isSoftware = (name) => !name || /swiftshader|llvmpipe|softpipe|software/i.test(name);
/** The name of what draws WebGL in this browser, or "" when it has no WebGL 2. */
const rendererOf = async (b) => {
  const page = await b.newPage();
  try {
    return await page.evaluate(() => {
      const gl = new OffscreenCanvas(8, 8).getContext("webgl2");
      const info = gl && gl.getExtension("WEBGL_debug_renderer_info");
      return gl ? String(info ? gl.getParameter(info.UNMASKED_RENDERER_WEBGL) : "unnamed") : "";
    });
  } finally {
    await page.close().catch(() => {});
  }
};
/** A browser that draws with the graphics card if this machine has one, else in software; and what draws. */
const openBrowser = async () => {
  if (process.env.PAI_GRAPHICS_CHECK_GPU !== "off") {
    let b = null;
    try {
      b = await launchBrowser({ args: HARDWARE });
      const renderer = await rendererOf(b);
      if (!isSoftware(renderer)) return { browser: b, renderer, gpu: true };
    } catch {
      /* no browser that way: the software one below says so if there is none at all */
    }
    await b?.close().catch(() => {});
  }
  const b = await launchBrowser({ args: SOFTWARE });
  return { browser: b, renderer: await rendererOf(b).catch(() => ""), gpu: false };
};
const done = (report) => {
  console.log(JSON.stringify(report));
  process.exit(0);
};
if (!from || !existsSync(join(from, "app.mjs"))) done({ ran: false, error: "no app.mjs in " + from });

const ID = "render-check";
const web = mkdtempSync(join(tmpdir(), "pai-gfx-render-"));
let server, browser, drawnBy;
const cleanUp = async () => {
  await browser?.close().catch(() => {});
  server?.kill();
  rmSync(web, { recursive: true, force: true });
};
try {
  mkdirSync(join(web, "apps", ID), { recursive: true });
  cpSync(join(from, "app.mjs"), join(web, "apps", ID, "app.mjs"));
  // The models that came with the app (its models/ folder), where the shell reads them from.
  if (existsSync(join(from, "models"))) cpSync(join(from, "models"), join(web, "apps", ID, "models"), { recursive: true });
  if (pictures && existsSync(pictures)) cpSync(pictures, join(web, "apps", ID, "pictures"), { recursive: true });
  writeFileSync(join(web, "apps", ID, "manifest.json"), JSON.stringify({ id: ID, tier: "graphics", capabilities: { storage: "own" } }));
  server = spawn(process.execPath, ["serve.mjs", "0"], { cwd: HOST_WEB, env: { ...process.env, PAI_WEB_DIR: web } });
  const port = await new Promise((res, rej) => {
    const t = setTimeout(() => rej(new Error("the web server did not start")), 8000);
    server.stdout.on("data", (d) => {
      const m = /serving at \S*:(\d+)/.exec(d.toString());
      if (m) (clearTimeout(t), res(Number(m[1])));
    });
    server.on("exit", () => rej(new Error("the web server stopped")));
  });
  const origin = `http://localhost:${port}`;
  drawnBy = await openBrowser();
  browser = drawnBy.browser;
  // PAI_RENDER_UA: the name the browser gives itself, for a test of code that reads it (graphics/model.js).
  const named = process.env.PAI_RENDER_UA ? { userAgent: process.env.PAI_RENDER_UA } : {};
  const page = await (await browser.newContext({ viewport: { width: 900, height: 600 }, ...named })).newPage();
  const pageErrors = [];
  page.on("pageerror", (e) => pageErrors.push(String(e.message).slice(0, 300)));
  // The page that holds the app: served under the shell's policy, so the frame inherits what a real one does.
  await page.route(`${origin}/render-check`, (route) =>
    route.fulfill({
      contentType: "text/html",
      headers: { "content-security-policy": cspFor(`localhost:${port}`) },
      body: '<!doctype html><meta charset="utf-8"><style>iframe{position:absolute;inset:0;width:100%;height:100%;border:0}</style><body style="margin:0;background:#000"><div id="mount" style="position:fixed;inset:0"></div></body>',
    }),
  );
  if (hang) await page.route(`${origin}/apps/${ID}/pictures/**`, () => {}); // never answered
  await page.goto(`${origin}/render-check`, { waitUntil: "load" });
  await page.evaluate(async (id) => {
    window.__r = { launched: false, errors: [], logs: [], fps: [], tool: "", hung: false, threw: false };
    let launchGraphicsApp;
    try {
      ({ launchGraphicsApp } = await import("/js/graphics/launch.js"));
    } catch (e) {
      // The shell's own launcher could not be loaded: this check is broken, not the app.
      window.__r.tool = "the shell's launcher could not be loaded: " + String((e && e.message) || e).slice(0, 300);
      return;
    }
    try {
      const manifest = await (await fetch(`/apps/${id}/manifest.json`)).json();
      await launchGraphicsApp(manifest, new URL(`/apps/${id}/`, location.href), {
        mount: document.getElementById("mount"),
        onLaunched: () => (window.__r.launched = true),
        onError: (message, kind, code) => {
          window.__r.errors.push(`${kind}: ${String(message).slice(0, 600)}`);
          // Told by code, not by the words: the page stopped it for not answering, or it failed to start itself.
          if (kind === "launch-error" && code === "app_hung") window.__r.hung = true;
          else if (kind === "launch-error") window.__r.threw = true;
        },
        onLog: (l) => window.__r.logs.length < 40 && window.__r.logs.push(`${l.level}: ${String(l.message).slice(0, 300)}`),
        onStats: (s) => window.__r.fps.push(s.fps),
        // The app's pictures, from the folder this check was given (none: every picture is missing).
        onPictureUrl: async (_m, name) => ({ url: `/apps/${id}/pictures/${name}.png` }),
      });
    } catch (e) {
      window.__r.errors.push("launch-error: " + String((e && e.message) || e).slice(0, 600));
      window.__r.threw = true;
    }
  }, ID);
  /** How many clearly different colours a coarse sample of the page shows: 1 = one flat colour. */
  const colours = async () => {
    const shot = await page.screenshot();
    return page.evaluate(async (b64) => {
      const bytes = Uint8Array.from(atob(b64), (ch) => ch.charCodeAt(0));
      const img = await createImageBitmap(new Blob([bytes], { type: "image/png" }));
      const c = new OffscreenCanvas(48, 32).getContext("2d");
      c.drawImage(img, 0, 0, 48, 32);
      const d = c.getImageData(0, 0, 48, 32).data;
      const seen = new Set();
      for (let i = 0; i < d.length; i += 4) seen.add(`${d[i] >> 4},${d[i + 1] >> 4},${d[i + 2] >> 4}`);
      return { count: seen.size, first: [d[0], d[1], d[2]] };
    }, shot.toString("base64"));
  };
  const broken = await page.evaluate(() => window.__r.tool);
  if (broken) {
    await cleanUp();
    done({ ran: false, error: broken });
  }
  const t0 = Date.now();
  let state = null;
  while (Date.now() - t0 < seconds * 1000) {
    state = await page.evaluate(() => window.__r);
    if (state.hung || state.threw) break;
    await new Promise((r) => setTimeout(r, 400));
  }
  // Not started, and no word why: wait on. `alive`: the worker's own two-second report arrived, so its event
  // loop was free while start() had not returned.
  if (!state.launched && !state.errors.length) {
    while (Date.now() - t0 < (seconds + GRACE_SECONDS) * 1000) {
      state = await page.evaluate(() => window.__r);
      if (state.launched || state.errors.length) break;
      await new Promise((r) => setTimeout(r, 400));
    }
    if (state.launched) await new Promise((r) => setTimeout(r, 2500)); // time to draw a first frame
  }
  const waited = Math.round((Date.now() - t0) / 1000);
  const seen = state.launched ? await colours() : { count: 0, first: [] };
  if (picture) await page.screenshot({ path: picture }).catch(() => {});
  state = await page.evaluate(() => window.__r);
  await cleanUp();
  done({
    ran: true,
    launched: state.launched,
    waited,
    alive: state.fps.length > 0,
    hung: !!state.hung,
    threw: !!state.threw,
    errors: [...state.errors, ...pageErrors.map((e) => "shell: " + e)].slice(0, 8),
    logs: state.logs.slice(0, 20),
    fps: state.fps,
    colours: seen.count,
    blank: state.launched && seen.count <= 1,
    renderer: drawnBy.renderer.slice(0, 120),
    gpu: drawnBy.gpu,
  });
} catch (e) {
  await cleanUp();
  done({ ran: false, error: String((e && e.message) || e).slice(0, 400) });
}
