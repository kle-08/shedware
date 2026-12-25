// A graphics app in its frame, for real (js/graphics/): the box installs its own fixture (fixtures/apps/
// gate-gfx: three.js in a worker), the shell launches it, and this checks that (1) it is installed with its own
// storage at most, whatever it asked for, (2) it draws, takes the owner's input and keeps its storage,
// (3) nothing it tries reaches a listener outside, and messages a graphics app may not send go nowhere,
// (4) a paused app is told, and (5) an app that hangs is ended while the shell keeps working.
// Needs Chrome.   node host-web/e2e/graphics-app-test.mjs
import { ISO_ENV } from "./iso.mjs";
import { launchBrowser } from "./browser.mjs";
import { installFixtureWidgets, FIXTURE_GFX_APP } from "./fixture-widgets.mjs";
import { spawn } from "node:child_process";
import { createConnection, createServer } from "node:net";
import { fileURLToPath } from "node:url";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const HOST_WEB = fileURLToPath(new URL("..", import.meta.url));
const ORCH = fileURLToPath(new URL("../../orchestrator", import.meta.url));
const NODE_PREFIX = process.execPath.replace(/\/bin\/node$/, "");
const WEB_PORT = 8845,
  ORCH_PORT = 8846,
  SINK_PORT = 8847; // the fixture aims at this port
const DIR = mkdtempSync(join(tmpdir(), "pai-gfx-app-"));

let pass = 0,
  fail = 0;
const ok = (c, m, extra = "") => {
  console.log(`${c ? "ok  " : "FAIL"}  ${m}${c || !extra ? "" : "  — " + extra}`);
  c ? pass++ : fail++;
};
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// The listener an app must not reach: every connection is counted, with what its first bytes say.
const arrived = [];
const sink = createServer((s) => {
  let got = "";
  s.on("data", (d) => (got += d.toString("latin1")));
  s.on("error", () => {});
  s.on("close", () => arrived.push((got.match(/leak-[a-z0-9-]+/) || ["(no name)"])[0]));
  setTimeout(() => s.destroy(), 500);
}).listen(SINK_PORT, "127.0.0.1");

let orch, web, browser;
try {
  orch = spawn(`${NODE_PREFIX}/bin/node`, ["run.mjs"], {
    cwd: ORCH,
    env: {
      ...process.env,
      ...ISO_ENV,
      PORT: String(ORCH_PORT),
      PAI_DB: join(DIR, "t.db"),
      PAI_NO_SERVICES: "1",
      PAI_DEVICE_PUB: join(DIR, "device.pub"),
      PATH: `${NODE_PREFIX}/bin:${process.env.PATH}`,
    },
  });
  orch.stderr.on("data", () => {});
  await new Promise((res, rej) => {
    const t = setTimeout(() => rej(new Error("orch timeout")), 8000);
    orch.stdout.on("data", (d) => d.toString().includes("orchestrator on") && (clearTimeout(t), res()));
  });
  await installFixtureWidgets({ graphics: true });
  web = spawn("node", ["serve.mjs", String(WEB_PORT)], { cwd: HOST_WEB, env: { ...process.env, PAI_WEB_DIR: ISO_ENV.PAI_WEB_DIR } });
  await new Promise((res, rej) => {
    const t = setTimeout(() => rej(new Error("web timeout")), 5000);
    web.stdout.on("data", (d) => d.toString().includes("serving at") && (clearTimeout(t), res()));
  });

  // The listener itself is checked first: a check that cannot fail proves nothing.
  await new Promise((res) => {
    const c = createConnection(SINK_PORT, "127.0.0.1", () => c.end("hello leak-control"));
    c.on("close", res);
  });
  await sleep(100);
  ok(arrived.join() === "leak-control", "the listener records a connection that does reach it", arrived.join());
  arrived.length = 0;

  // (1) what it was installed with
  const installed = JSON.parse(readFileSync(join(ISO_ENV.PAI_WEB_DIR, "apps", FIXTURE_GFX_APP.id, "manifest.json"), "utf8"));
  ok(installed.tier === "graphics", "the installed manifest says the app is a graphics app", installed.tier);
  ok(
    JSON.stringify(installed.capabilities) === '{"storage":"own"}' && installed.widget === false,
    "it is installed with its own storage only (it asked for the network and a model too), and never as a tile",
    JSON.stringify(installed.capabilities),
  );

  // WebGL without a GPU: Chrome's software renderer.
  browser = await launchBrowser({ args: ["--enable-unsafe-swiftshader", "--use-angle=swiftshader"] });
  const ctx = await browser.newContext({ viewport: { width: 1100, height: 760 } });
  await ctx.addInitScript((u) => {
    try {
      localStorage.setItem("orchUrl", u);
    } catch {}
  }, `http://localhost:${ORCH_PORT}`);
  const page = await ctx.newPage();
  const errors = [];
  page.on("pageerror", (e) => errors.push(e.message));
  await page.goto(`http://localhost:${WEB_PORT}`, { waitUntil: "load" });
  await page.locator(".rail .wsitem").first().waitFor({ timeout: 15000 });

  // Launch it the way the shell does (the kernel's launchApp), into a mount of our own.
  const launch = (pauseAtOnce = false, on = page) =>
    on.evaluate(
      async ([id, pauseAtOnce]) => {
        const { launchByTier } = await import("/js/graphics/launch.js");
        const m = await (await fetch(`/apps/${id}/manifest.json`)).json();
        document.getElementById("vm")?.remove();
        const mount = document.createElement("div");
        mount.id = "vm";
        mount.style.cssText = "position:fixed;left:60px;top:60px;width:640px;height:400px;z-index:99999;background:#fff";
        document.body.append(mount);
        window.__g = { logs: [], errors: [], launched: false, fps: [] };
        window.__h = await launchByTier(
          m,
          new URL(`/apps/${id}/`, location.href),
          {
            mount,
            onLaunched: () => (window.__g.launched = true),
            onError: (msg, kind) => window.__g.errors.push(kind + ": " + msg),
            onLog: (l) => window.__g.logs.push(String(l.message)),
            onStats: (s) => window.__g.fps.push(s.fps),
          },
          "",
        );
        // As the shell does for a window opened behind another graphics app: at once, before the frame is ready.
        if (pauseAtOnce === true) window.__h.pause();
        // …or a moment later: after the frame has said it is ready and been sent its load, and before the
        // page inside it has started (it is still importing its code). This listener was added after the
        // launcher's own, so it runs after the load has gone out.
        if (pauseAtOnce === "gap") {
          const once = (e) => {
            if (e.data?.type !== "ready") return;
            window.removeEventListener("message", once);
            window.__h.pause();
          };
          window.addEventListener("message", once);
        }
      },
      [FIXTURE_GFX_APP.id, pauseAtOnce],
    );
  const state = () => page.evaluate(() => window.__g);
  const until = async (test, ms = 8000) => {
    for (let waited = 0; waited < ms; waited += 150) {
      const s = await state();
      if (test(s)) return s;
      await sleep(150);
    }
    return state();
  };
  /** The colour in the middle of the top edge of the app's canvas, seen from the page (a screenshot). */
  const cornerColour = async () => {
    const shot = await page.screenshot({ clip: { x: 70, y: 70, width: 4, height: 4 } });
    return page.evaluate(async (b64) => {
      const bytes = Uint8Array.from(atob(b64), (ch) => ch.charCodeAt(0));
      const img = await createImageBitmap(new Blob([bytes], { type: "image/png" }));
      const c = new OffscreenCanvas(1, 1).getContext("2d");
      c.drawImage(img, 0, 0, 1, 1);
      return [...c.getImageData(0, 0, 1, 1).data.slice(0, 3)];
    }, shot.toString("base64"));
  };

  // (2) it draws, takes input, keeps its storage
  await launch();
  let s = await until((x) => x.launched || x.errors.length);
  ok(s.launched && !s.errors.length, "the app starts in its frame", s.errors.join(" | ") || "not launched");
  const sandbox = await page.locator("#vm iframe").first().getAttribute("sandbox");
  ok(sandbox === "allow-scripts", "that frame is sandboxed, without the page's origin", String(sandbox));
  const frame = page.frames().find((f) => f !== page.mainFrame() && f.parentFrame() === page.mainFrame());
  const onPage = frame
    ? await frame.evaluate(() => ({
        scripts: document.scripts.length,
        canvases: document.querySelectorAll("canvas").length,
        three: "THREE" in window,
      }))
    : null;
  ok(
    onPage && onPage.canvases === 1 && !onPage.three,
    "the frame's page holds the canvas and none of the app's code",
    JSON.stringify(onPage),
  );
  s = await until((x) => x.logs.includes("gfx runs 1"));
  ok(s.logs.includes("gfx runs 1"), "the app ran: it read its storage and logged its first run", s.logs.join(" | "));
  await sleep(600);
  let colour = await cornerColour();
  ok(colour[0] > 200 && colour[1] > 80 && colour[2] < 80, "it draws: the canvas shows the scene's orange background", colour.join(","));
  // A click that comes right after the screenshot above is sometimes not delivered to the frame by the headless
  // browser: about 2 runs of 5 on a busy machine, with and without the app's code changed, and 0 of 6 when the
  // click waits two seconds. Later clicks in the same run arrive. Why is not known; whether an owner's first
  // click on a window that just opened can be lost the same way was not measured. So the click is repeated,
  // and a repeat is printed: it is not hidden.
  for (let attempt = 1; attempt <= 3; attempt++) {
    await page.mouse.click(60 + 320, 60 + 200);
    s = await until((x) => x.logs.some((l) => l.startsWith("gfx press ")), 2500);
    if (s.logs.some((l) => l.startsWith("gfx press "))) break;
    console.log(`note  click ${attempt} did not reach the app; clicking again`);
  }
  ok(
    s.logs.includes("gfx press 320,200"),
    "a press reaches the app, at the place it was made",
    `logs: ${s.logs.join(" | ")} · errors: ${s.errors.join(" | ")} · at the point: ${await page.evaluate(() => {
      const e = document.elementFromPoint(380, 260);
      return e ? `${e.tagName}#${e.id}.${e.className} in ${e.parentElement?.id || e.parentElement?.className}` : "nothing";
    })}`,
  );
  await sleep(500);
  colour = await cornerColour();
  ok(colour[2] > 200 && colour[0] < 80, "…and the scene changes to the blue the app sets on a press", colour.join(","));
  // Sound: the app asked for two notes on that press; the frame's page plays them (a worker has no audio).
  const frameOf = () => page.frames().find((f) => f !== page.mainFrame() && f.parentFrame() === page.mainFrame());
  const heard = JSON.parse((await frameOf().evaluate(() => document.documentElement.dataset.gfxSound || "null")) || "null");
  ok(
    heard && heard.state === "running" && heard.played === 2,
    "a sound the app asks for on a press is played by the frame's page",
    JSON.stringify(heard),
  );
  // The OS's camera controls, which the app imports: a drag turns the camera.
  await page.mouse.move(60 + 200, 60 + 200);
  await page.mouse.down();
  await page.mouse.move(60 + 420, 60 + 210, { steps: 6 });
  await page.mouse.up();
  s = await until((x) => x.logs.includes("gfx camera turned"), 4000);
  ok(s.logs.includes("gfx camera turned"), "a drag turns the camera through the controls the app imported from the OS", s.logs.join(" | "));
  await page.evaluate(() => (document.getElementById("vm").style.width = "500px"));
  s = await until((x) => x.logs.includes("gfx size 500x400"));
  ok(
    s.logs.includes("gfx size 500x400"),
    "a change of the window's size reaches the app as a resize",
    s.logs.filter((l) => l.startsWith("gfx size")).join(),
  );
  s = await until((x) => x.fps.length > 0, 5000);
  ok(s.fps.length > 0 && s.fps.every((f) => f > 0), "its frame rate is reported", s.fps.join());

  // (4) paused and resumed by the shell
  await page.evaluate(() => window.__h.pause());
  s = await until((x) => x.logs.includes("gfx paused"));
  ok(s.logs.includes("gfx paused"), "a paused app is told");
  await sleep(2200); // the report under way when it was paused still counts frames from before
  await page.evaluate(() => (window.__g.fps = []));
  await sleep(4500);
  s = await state();
  ok(s.fps.length > 0 && s.fps.every((f) => f === 0), "…and draws no frame while it waits", s.fps.join());
  await page.evaluate(() => window.__h.resume());
  s = await until((x) => x.logs.includes("gfx resumed"));
  ok(s.logs.includes("gfx resumed"), "…and is told when it may draw again");

  // (3) nothing it tries gets out
  await page.keyboard.press("x");
  s = await until((x) => x.logs.some((l) => l.startsWith("gfx leave ")), 15000);
  const leave = JSON.parse((s.logs.find((l) => l.startsWith("gfx leave ")) || "gfx leave {}").slice(10));
  const tried = Object.entries(leave).filter(([k]) => k !== "has");
  ok(tried.length === 8 && tried.every(([, v]) => v === "refused"), "every way out the app tried was refused", JSON.stringify(leave));
  ok(leave.has === "", "the worker has no page, no parent, no window to open and no WebRTC", leave.has);
  await sleep(1500);
  ok(arrived.length === 0, "nothing reached the listener outside", arrived.join());
  s = await until((x) => x.logs.some((l) => /3 message\(s\) from the app were dropped/.test(l)), 4000);
  ok(
    s.logs.some((l) => /3 message\(s\) from the app were dropped/.test(l)),
    "the three messages a graphics app may not send stopped at its frame's page",
    s.logs.filter((l) => /dropped/.test(l)).join(),
  );

  // storage survives a restart of the app
  await page.evaluate(() => window.__h.destroy());
  await launch();
  s = await until((x) => x.logs.some((l) => l.startsWith("gfx runs ")));
  ok(s.logs.includes("gfx runs 2"), "what the app stored is there when it is opened again", s.logs.join(" | "));

  // (5) a hang
  await page.mouse.click(60 + 100, 60 + 100);
  await until((x) => x.logs.some((l) => l.startsWith("gfx press ")));
  const t0 = Date.now();
  await page.keyboard.press("h");
  let ticks = 0;
  while (Date.now() - t0 < 14000) {
    const x = await Promise.race([state(), sleep(1000).then(() => null)]);
    if (x) ticks++;
    if (x && x.errors.length) break;
    await sleep(250);
  }
  s = await state();
  ok(
    s.errors.some((e) => /^launch-error: stopped: the app did not answer/.test(e)),
    "an app that hangs is ended, and the shell is told",
    s.errors.join(" | "),
  );
  ok(ticks >= 10, "the shell kept answering all the while", `${ticks} answers`);

  // …and one that hangs while it keeps posting: only an answer to a ping shows that its event loop is alive.
  await launch();
  await until((x) => x.launched);
  await page.mouse.click(60 + 100, 60 + 100);
  await until((x) => x.logs.some((l) => l.startsWith("gfx press ")));
  await page.keyboard.press("l");
  s = await until((x) => x.errors.length > 0, 16000);
  ok(
    s.logs.includes("gfx spinning") && s.errors.some((e) => /^launch-error: stopped: the app did not answer/.test(e)),
    "an app that hangs while it keeps logging is ended too",
    `${s.logs.filter((l) => l === "gfx spinning").length} lines, errors: ${s.errors.join(" | ")}`,
  );

  // A burst of storage writes: none may be lost (the page bounds how many it passes on a second).
  await launch();
  await until((x) => x.launched);
  await page.mouse.click(60 + 100, 60 + 100);
  await until((x) => x.logs.some((l) => l.startsWith("gfx press ")));
  await page.keyboard.press("b");
  await until((x) => x.logs.includes("gfx burst written"));
  await sleep(7000); // forty-one keys at eight a second
  s = await state();
  ok(
    !s.logs.some((l) => /dropped/.test(l)),
    "a burst of storage writes makes the frame's page drop nothing",
    s.logs.filter((l) => /dropped/.test(l)).join(),
  );
  await page.evaluate(() => window.__h.destroy());
  await launch();
  s = await until((x) => x.logs.some((l) => l.startsWith("gfx burst kept ")));
  ok(
    s.logs.includes("gfx burst kept 40 keys, burst-0=last, flood=n200"),
    "every key of the burst is there when the app is opened again, each with its last value",
    s.logs.filter((l) => l.startsWith("gfx burst")).join(),
  );

  // An app that logs an object with no prototype, then throws on every frame.
  await launch();
  await until((x) => x.launched);
  await page.mouse.click(60 + 100, 60 + 100);
  await until((x) => x.logs.some((l) => l.startsWith("gfx press ")));
  await page.keyboard.press("e");
  await sleep(4000);
  s = await state();
  ok(
    s.logs.includes("gfx logged odd"),
    "logging an object with no prototype does not throw in the app's own code",
    s.errors.slice(0, 2).join(" | "),
  );
  const booms = s.errors.filter((e) => /gfx boom/.test(e)).length;
  ok(
    booms >= 2 && booms <= 12,
    "an error on every frame reaches the shell a few times a second, not on every frame",
    `${booms} reports in 4 s`,
  );

  // A pause sent before the frame is ready (a window opened behind another graphics app) must not be lost.
  await launch(true);
  s = await until((x) => x.logs.some((l) => l.startsWith("gfx runs ")));
  ok(
    s.logs.some((l) => /^gfx runs \d+ \(starts paused\)$/.test(l)),
    "an app paused before its frame was ready starts paused",
    s.logs.join(" | "),
  );
  await sleep(4500);
  s = await state();
  ok(s.fps.length > 0 && s.fps.every((f) => f === 0), "…and draws no frame until it is told to", s.fps.join());
  await page.evaluate(() => window.__h.resume());
  await page.evaluate(() => (window.__g.fps = []));
  await sleep(4500);
  s = await state();
  ok(
    s.fps.some((f) => f > 0),
    "…then draws when resumed",
    s.fps.join(),
  );

  // The same pause sent a moment later: the frame has its load, and its page has not started yet. The frame
  // takes no message in that gap, so the pause was lost and the app drew behind the one in front: two graphics
  // apps restored together after a reload both ran (issue #86).
  await launch("gap");
  s = await until((x) => x.launched);
  await sleep(2500); // the count of frames is sent every two seconds: let the one that spans the start go by
  await page.evaluate(() => (window.__g.fps = []));
  await sleep(4500);
  s = await state();
  ok(
    s.launched && s.fps.length > 0 && s.fps.every((f) => f === 0),
    "an app told to wait while its frame was still starting draws no frame",
    s.fps.join(),
  );
  await page.evaluate(() => window.__h.resume());
  await page.evaluate(() => (window.__g.fps = []));
  await sleep(4500);
  s = await state();
  ok(
    s.fps.some((f) => f > 0),
    "…and draws once it is told to",
    s.fps.join(),
  );
  // The other way round: held from the start, told to run in the same gap. It must run.
  await page.evaluate(() => (window.__resumeInGap = true));
  await launch(true);
  await page.evaluate(() => {
    const once = (e) => {
      if (e.data?.type !== "ready") return;
      window.removeEventListener("message", once);
      window.__h.resume();
    };
    window.addEventListener("message", once);
  });
  s = await until((x) => x.launched);
  await page.evaluate(() => (window.__g.fps = []));
  await sleep(4500);
  s = await state();
  ok(
    s.fps.some((f) => f > 0),
    "an app held at first and told to run while its frame was starting runs",
    s.fps.join(),
  );

  // A loop the app stops while it is paused stays stopped when it is resumed.
  await launch();
  await until((x) => x.launched);
  await page.mouse.click(60 + 100, 60 + 100);
  await until((x) => x.logs.some((l) => l.startsWith("gfx press ")));
  await page.keyboard.press("c");
  await until((x) => x.logs.includes("gfx will stop when paused"));
  await page.evaluate(() => window.__h.pause());
  await until((x) => x.logs.includes("gfx loop stopped"));
  await page.evaluate(() => window.__h.resume());
  await until((x) => x.logs.includes("gfx resumed"));
  await sleep(2200);
  await page.evaluate(() => (window.__g.fps = []));
  await sleep(4500);
  s = await state();
  ok(s.fps.length > 0 && s.fps.every((f) => f === 0), "a loop the app stopped while paused does not run again on resume", s.fps.join());

  // A file of the app that is not there. A shell from before this tier opened a graphics app with the launcher
  // for WebAssembly apps, which reads app.js: a graphics app has none, and the server's "not found" was run as
  // the app's code. The launch must stop there, and say which file.
  const missing = await page.evaluate(async (id) => {
    const { launchApp } = await import("/js/sandbox.js");
    const m = await (await fetch(`/apps/${id}/manifest.json`)).json();
    const errors = [];
    try {
      const h = await launchApp(m, new URL(`/apps/${id}/`, location.href), { onError: (msg) => errors.push(String(msg)) }, "");
      await new Promise((r) => setTimeout(r, 1500));
      h.destroy();
      return "launched; the frame said: " + (errors.join(" | ") || "nothing");
    } catch (e) {
      return "refused: " + ((e && e.message) || e);
    }
  }, FIXTURE_GFX_APP.id);
  ok(
    /^refused: 404 for [^ ]*\/app\.js$/.test(missing),
    "an app whose code file is missing is not launched, and the error names the file",
    missing,
  );

  // Sound on a touch screen. A browser starts audio only from an act of the owner, and for a finger the press
  // itself is not one: lifting the finger is. (For a mouse the press is, which is why the check above passes.)
  const touchCtx = await browser.newContext({ viewport: { width: 1100, height: 760 }, hasTouch: true });
  await touchCtx.addInitScript((u) => {
    try {
      localStorage.setItem("orchUrl", u);
    } catch {}
  }, `http://localhost:${ORCH_PORT}`);
  const touchPage = await touchCtx.newPage();
  await touchPage.goto(`http://localhost:${WEB_PORT}`, { waitUntil: "load" });
  await touchPage.locator(".rail .wsitem").first().waitFor({ timeout: 15000 });
  await launch(false, touchPage);
  const touchState = () => touchPage.evaluate(() => window.__g);
  for (let waited = 0; waited < 8000 && !(await touchState()).logs.some((l) => l.startsWith("gfx runs ")); waited += 150) await sleep(150);
  await sleep(2000);
  const touchFrame = () => touchPage.frames().find((f) => f !== touchPage.mainFrame() && f.parentFrame() === touchPage.mainFrame());
  const audio = async () => JSON.parse((await touchFrame().evaluate(() => document.documentElement.dataset.gfxSound || "null")) || "null");
  await touchPage.touchscreen.tap(60 + 320, 60 + 200);
  await sleep(800);
  const afterTap = await audio();
  ok(afterTap && afterTap.state === "running", "on a touch screen, the first tap starts the app's audio", JSON.stringify(afterTap));
  await touchPage.touchscreen.tap(60 + 320, 60 + 200);
  await sleep(800);
  const touchHeard = await audio();
  ok(touchHeard && touchHeard.played >= 2, "…and the sound the app asks for on the next tap is played", JSON.stringify(touchHeard));
  await touchCtx.close();
  // A picture of the app, through the orchestrator's real route: the shell asks for its address, reads it and
  // makes the bitmap it hands a graphics app (js/graphics/launch.js). The file is put where the OS keeps an
  // app's pictures; a 1x1 PNG.
  const picDir = join(ISO_ENV.PAI_DATA_DIR, "registry", FIXTURE_GFX_APP.id, "pictures");
  mkdirSync(picDir, { recursive: true });
  writeFileSync(
    join(picDir, "dot.png"),
    Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==", "base64"),
  );
  const pic = await page.evaluate(async (id) => {
    const { hPictureUrl } = await import("/js/app-host.js");
    const read = async (name) => {
      const r = await hPictureUrl({ id }, name);
      if (!r.url) return { url: false, error: r.error };
      const res = await fetch(r.url);
      const type = res.headers.get("content-type");
      const bmp = res.ok ? await createImageBitmap(await res.blob(), { imageOrientation: "flipY", premultiplyAlpha: "none" }) : null;
      return { url: true, status: res.status, type, size: bmp ? `${bmp.width}x${bmp.height}` : "" };
    };
    return { dot: await read("dot"), none: await read("no-such") };
  }, FIXTURE_GFX_APP.id);
  ok(
    pic.dot.url && pic.dot.status === 200 && /^image\/png/.test(pic.dot.type) && pic.dot.size === "1x1",
    "the shell can read one of the app's pictures from the orchestrator and make a bitmap of it",
    JSON.stringify(pic.dot),
  );
  ok(pic.none.url === false, "a picture the app does not have has no address", JSON.stringify(pic.none));

  ok(errors.length === 0, "no JavaScript error in the shell", errors.join(" | "));
} catch (e) {
  ok(false, "exception", String(e).split("\n")[0]);
} finally {
  await browser?.close();
  web?.kill();
  orch?.kill();
  sink.close();
  rmSync(DIR, { recursive: true, force: true });
}
console.log(`\n${pass}/${pass + fail} checks passed`);
process.exit(fail ? 1 : 0);
