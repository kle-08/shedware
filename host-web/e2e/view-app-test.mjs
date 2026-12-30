// An app in its frame, for real: the box installs its own fixture app (fixtures/apps/gate-play), the shell
// launches it through sandbox.js / sdk.js, and this checks (1) its view is drawn inside the sandboxed frame,
// (2) a press goes app-ward and the new view comes back, (3) what the user typed reaches the app, and (4) the
// renderer DROPS what a hostile app emits: a <script>, inline event handlers, a javascript: URL, an <iframe>,
// a link, a remote url() in a style, a file input. Apps are written by an AI and are not trusted; this filter
// is what stands between an app and the page. Then the same for an app written in JavaScript (fixtures/apps/
// gate-js), which runs in the app runtime's engine. Needs Chrome.   node host-web/e2e/view-app-test.mjs
import { ISO_ENV } from "./iso.mjs";
import { launchBrowser } from "./browser.mjs";
import { installFixtureWidgets, FIXTURE_APP, FIXTURE_JS_APP, FIXTURE_PLAYER_APP } from "./fixture-widgets.mjs";
import { spawn } from "node:child_process";
import { fileURLToPath } from "node:url";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const HOST_WEB = fileURLToPath(new URL("..", import.meta.url));
const ORCH = fileURLToPath(new URL("../../orchestrator", import.meta.url));
const NODE_PREFIX = process.execPath.replace(/\/bin\/node$/, "");
const WEB_PORT = 8841,
  ORCH_PORT = 8842;
const DIR = mkdtempSync(join(tmpdir(), "pai-view-app-"));

let pass = 0,
  fail = 0;
const ok = (c, m, extra = "") => {
  console.log(`${c ? "ok  " : "FAIL"}  ${m}${c || !extra ? "" : "  — " + extra}`);
  c ? pass++ : fail++;
};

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
  await installFixtureWidgets({ js: true, player: true });
  // One picture of the JavaScript fixture app, where the OS keeps an app's pictures (files/app-pictures.ts).
  const picDir = join(ISO_ENV.PAI_DATA_DIR, "registry", FIXTURE_JS_APP.id, "pictures");
  mkdirSync(picDir, { recursive: true });
  writeFileSync(
    join(picDir, "dot.png"),
    Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==", "base64"),
  );
  web = spawn("node", ["serve.mjs", String(WEB_PORT)], { cwd: HOST_WEB, env: { ...process.env, PAI_WEB_DIR: ISO_ENV.PAI_WEB_DIR } });
  await new Promise((res, rej) => {
    const t = setTimeout(() => rej(new Error("web timeout")), 5000);
    web.stdout.on("data", (d) => d.toString().includes("serving at") && (clearTimeout(t), res()));
  });

  browser = await launchBrowser();
  const ctx = await browser.newContext({ viewport: { width: 1100, height: 760 } });
  await ctx.addInitScript((u) => {
    try {
      localStorage.setItem("orchUrl", u);
    } catch {}
  }, `http://localhost:${ORCH_PORT}`);
  const page = await ctx.newPage();
  const errors = [];
  page.on("pageerror", (e) => errors.push(e.message));
  const fetched = [];
  page.on("request", (r) => fetched.push(new URL(r.url()).pathname));
  await page.goto(`http://localhost:${WEB_PORT}`, { waitUntil: "load" });
  await page.locator(".rail .wsitem").first().waitFor({ timeout: 15000 });

  // Launch the app the way the shell does, into a mount of our own.
  await page.evaluate(async (id) => {
    const { launchApp } = await import("/js/sandbox.js");
    const m = await (await fetch(`/apps/${id}/manifest.json`)).json();
    const mount = document.createElement("div");
    mount.id = "vm";
    mount.style.cssText = "position:fixed;inset:60px;z-index:99999;background:#fff";
    document.body.append(mount);
    window.__appErr = null;
    window.__h = await launchApp(
      m,
      new URL(`/apps/${id}/`, location.href),
      { mount, onLaunched() {}, onError: (msg) => (window.__appErr = msg), fetchEntities: async () => [] },
      "",
    );
  }, FIXTURE_APP.id);

  let frame = null;
  for (let i = 0; i < 60 && !frame; i++) {
    for (const fr of page.frames()) {
      if (fr === page.mainFrame()) continue;
      if (
        await fr
          .locator(".wrap .h")
          .count()
          .catch(() => 0)
      )
        frame = fr;
    }
    if (!frame) await page.waitForTimeout(150);
  }
  ok(!!frame, "the app's view is drawn in its frame", String(await page.evaluate(() => window.__appErr || "no frame with the app's view")));
  if (frame) {
    const sandbox = await page.locator("#vm iframe").first().getAttribute("sandbox");
    ok(
      typeof sandbox === "string" && !/allow-same-origin/.test(sandbox),
      "that frame is sandboxed, without the page's origin",
      String(sandbox),
    );
    ok((await frame.locator(".h").innerText()) === "Gate Play", "its heading reads as the app wrote it");

    // A press goes to the app and the new view comes back.
    await frame.locator('[data-act="inc"]').click();
    await frame.locator('[data-act="inc"]').click();
    await frame
      .locator(".count", { hasText: "Count: 2" })
      .waitFor({ timeout: 5000 })
      .catch(() => {});
    ok(
      (await frame.locator(".count").innerText()) === "Count: 2",
      "two presses reach the app and come back as a new view",
      await frame.locator(".count").innerText(),
    );

    // What the user typed reaches the app with the event.
    await frame.locator("input.in").fill("hello <b>there</b>");
    await frame.locator('[data-act="echo"]').click();
    await frame
      .locator(".echo", { hasText: "hello" })
      .waitFor({ timeout: 5000 })
      .catch(() => {});
    const echo = await frame.locator(".echo").innerText();
    ok(echo === "You typed: hello <b>there</b>", "typed text reaches the app and comes back as text, not as markup", echo);
    ok((await frame.locator(".echo b").count()) === 0, "…no element was made from it");

    // The hostile nodes. The only script in the frame is the trusted bootstrap in <head>.
    const seen = await frame.evaluate(() => {
      const all = [...document.body.querySelectorAll("*")];
      return {
        scripts: document.body.querySelectorAll("script").length,
        frames: document.body.querySelectorAll("iframe").length,
        links: document.body.querySelectorAll("a").length,
        handlers: all.filter((e) => [...e.attributes].some((a) => a.name.toLowerCase().startsWith("on"))).map((e) => e.className),
        hAttr: !!document.querySelector(".h-attr"),
        imgSrc: document.querySelector(".h-img") ? document.querySelector(".h-img").getAttribute("src") : "(no img)",
        css: document.querySelector(".h-css") ? document.querySelector(".h-css").getAttribute("style") || "" : "(no node)",
        fileType: document.querySelector(".h-file") ? document.querySelector(".h-file").getAttribute("type") : "(no input)",
        jsUrls: all.filter((e) => [...e.attributes].some((a) => /^\s*javascript:/i.test(a.value))).length,
        pwned: window.__pwned === undefined ? null : String(window.__pwned),
      };
    });
    ok(seen.scripts === 0, "a <script> node never reaches the view", `scripts in body: ${seen.scripts}`);
    ok(seen.frames === 0 && seen.links === 0, "an <iframe> and a link are dropped", `iframes ${seen.frames}, links ${seen.links}`);
    ok(
      seen.hAttr && seen.handlers.length === 0,
      "inline event handlers are stripped (the node itself stays)",
      JSON.stringify(seen.handlers),
    );
    ok(
      seen.imgSrc === null && seen.jsUrls === 0,
      "a javascript: URL is not set anywhere",
      `img src: ${seen.imgSrc}, javascript: attributes: ${seen.jsUrls}`,
    );
    ok(/red/.test(seen.css) && !/evil\.example/.test(seen.css), "a remote url() is scrubbed out of a style, the rest kept", seen.css);
    ok(seen.fileType !== "file", "a file input is not made", String(seen.fileType));
    // Press and hover the node that carried the handlers: nothing may run.
    await frame.locator(".h-attr").hover();
    await frame.locator(".h-attr").click();
    const after = await frame.evaluate(() => (window.__pwned === undefined ? null : String(window.__pwned)));
    const top = await page.evaluate(() => (window.__pwned === undefined ? null : String(window.__pwned)));
    ok(
      seen.pwned === null && after === null && top === null,
      "none of the hostile code ran, in the frame or in the page",
      `frame: ${after}, page: ${top}`,
    );
  }
  if (frame) {
    // The frame has no way out of its own: no WebRTC (a channel no content policy covers), no fetch.
    const out = await frame.evaluate(async () => ({
      rtc: typeof RTCPeerConnection !== "undefined" || typeof webkitRTCPeerConnection !== "undefined",
      fetched: await fetch("https://example.com/", { mode: "no-cors" }).then(
        () => true,
        () => false,
      ),
    }));
    ok(!out.rtc, "WebRTC is not available inside the app's frame");
    ok(!out.fetched, "the app's frame cannot fetch from the network itself");
  }
  // ── an app written in JavaScript: the app runtime (a small JS engine) starts inside the same kind of frame ──
  await page.evaluate(async (id) => {
    document.getElementById("vm")?.remove();
    const { launchApp } = await import("/js/sandbox.js");
    // As the shell launches an app: its pictures come from the OS's media origin, which the frame's CSP allows.
    const { hPictureUrl, MEDIA_ORIGIN } = await import("/js/app-host.js");
    window.__pictures = { onPictureUrl: hPictureUrl, mediaOrigin: MEDIA_ORIGIN };
    const m = await (await fetch(`/apps/${id}/manifest.json`)).json();
    const mount = document.createElement("div");
    mount.id = "vmjs";
    mount.style.cssText = "position:fixed;inset:60px;z-index:99999;background:#fff";
    document.body.append(mount);
    window.__appErr = null;
    window.__hjs = await launchApp(
      m,
      new URL(`/apps/${id}/`, location.href),
      {
        mount,
        onLaunched() {},
        onError: (msg) => (window.__appErr = msg),
        fetchEntities: async () => [],
        writeStorage: (_id, key, value) => (window.__kept = { key, text: value && new TextDecoder().decode(value) }),
        ...window.__pictures,
      },
      "",
    );
  }, FIXTURE_JS_APP.id);
  let js = null;
  for (let i = 0; i < 60 && !js; i++) {
    for (const fr of page.frames()) {
      if (fr === page.mainFrame()) continue;
      if (
        await fr
          .locator(".wrap .money")
          .count()
          .catch(() => 0)
      )
        js = fr;
    }
    if (!js) await page.waitForTimeout(150);
  }
  ok(
    !!js,
    "a JavaScript app's view is drawn in its frame",
    String(await page.evaluate(() => window.__appErr || "no frame with the app's view")),
  );
  if (js) {
    ok(
      (await js.locator(".h").innerText()) === "Gate JS" && (await js.locator(".count").innerText()) === "Count: 0",
      "…as the app wrote it",
    );
    await js.locator(".inc").click();
    await js.locator(".inc").click();
    await js
      .locator(".count", { hasText: "Count: 2" })
      .waitFor({ timeout: 5000 })
      .catch(() => {});
    // The whole way, through the shell's guard: for six days the guard took a saved value for text and dropped
    // every save of every app (AUDIT.md B76), and no test went from an app's put() to the shell's handler.
    const kept = await page.evaluate(() => window.__kept);
    ok(kept && kept.key === "count" && kept.text === "2", "what the app saves reaches the shell, to be kept", JSON.stringify(kept));
    ok(
      (await js.locator(".count").innerText()) === "Count: 2",
      "two presses reach it and come back as a new view",
      await js.locator(".count").innerText(),
    );
    ok((await js.locator(".money").innerText()) === "$2,469.00", "it formats an amount of money", await js.locator(".money").innerText());
    // One of the app's own pictures (docs/graphics.md): the OS keeps the file and signs an address for it; the
    // app only names it. The same element is kept across redraws, so the picture is fetched once.
    const pic = () =>
      js.evaluate(() => {
        const i = document.querySelector("img.pic");
        const n = document.querySelector("img.nopic");
        return { src: i?.getAttribute("src") || "", drawn: !!i && i.complete && i.naturalWidth > 0, missing: n?.getAttribute("src") || "" };
      });
    await js.waitForFunction(() => document.querySelector("img.pic")?.naturalWidth > 0, null, { timeout: 6000 }).catch(() => {});
    const shown = await pic();
    ok(
      shown.drawn && /\/app-picture\/gate-js\/dot\.png\?v=\d+&exp=\d+&sig=[0-9a-f]+$/.test(shown.src),
      "an app shows one of its own pictures by name",
      JSON.stringify(shown),
    );
    ok(shown.missing === "", "a name the app has no picture for is left empty", shown.missing);
    const picFetches = () => fetched.filter((p) => p.startsWith("/app-picture/")).length;
    const fetchesBefore = picFetches();
    await js.evaluate(() => (document.querySelector("img.pic").__same = true));
    // A redraw rebuilds the whole page of the app. A movement in CSS must go on from where it was, not start
    // again: an app that redraws every second (a game counting resources) would otherwise restart a sprite's
    // loop every second (docs/graphics.md).
    const at = (sel) => js.evaluate((s) => Number(document.querySelector(s)?.getAnimations()[0]?.currentTime ?? -1), sel);
    await page.waitForTimeout(1500);
    const before = { loop: await at(".loop"), bare: await at(".bare"), once: await at(".once"), fade: await at(".fade") };
    const allDrawn = () =>
      js.evaluate(() => [...document.querySelectorAll("img.pic, img.pic2, img.pic3")].map((i) => i.complete && i.naturalWidth > 0));
    await js.waitForFunction(() => document.querySelector("img.pic3")?.naturalWidth > 0, null, { timeout: 6000 }).catch(() => {});
    ok(
      (await allDrawn()).join() === "true,true,true",
      "the same picture shown three times on one screen is drawn three times",
      (await allDrawn()).join(),
    );
    // Seen from inside the frame at the redraw itself: is the short one-shot running again?
    await js.evaluate(() => {
      window.__quickAgain = 0;
      new MutationObserver(() =>
        requestAnimationFrame(() => (window.__quickAgain += document.querySelector(".quick")?.getAnimations().length || 0)),
      ).observe(document.body, { childList: true });
    });
    await js.locator(".inc").click();
    await js.locator(".count", { hasText: "Count: 3" }).waitFor({ timeout: 5000 });
    await page.waitForTimeout(100);
    ok(
      (await js.evaluate(() => window.__quickAgain)) === 0,
      "a one-shot that had ENDED before the redraw is not played again (a screen's fade-in, every second)",
    );
    const after = { loop: await at(".loop"), bare: await at(".bare"), once: await at(".once"), fade: await at(".fade") };
    const said = JSON.stringify({ before, after });
    ok(before.loop > 1000 && after.loop >= before.loop, "a redraw does not restart a looping movement on a keyed node", said);
    ok(after.once >= before.once && before.once > 1000, "…nor a movement that plays once on a keyed node", said);
    ok(after.bare > 1000, "a looping movement on a node with no key keeps its place in the loop too", said);
    ok(before.fade > 1000 && after.fade >= before.fade, "a one-shot on a node with no key is not played again by a redraw", said);
    ok(
      (await allDrawn()).join() === "true,true,true",
      "…and the three copies of the picture are still drawn after the redraw",
      (await allDrawn()).join(),
    );
    // What the build prompt says about a value that changes: a transition cannot run across a redraw (the old
    // element is gone), an animation on a node whose key changed starts from the old value.
    const bars = await js.evaluate(() => {
      const of = (sel) => document.querySelector(sel);
      return {
        slideMoving: of(".slide").getAnimations().length,
        slideWidth: Math.round(of(".slide").getBoundingClientRect().width),
        stepMoving: of(".step").getAnimations().length,
        stepAt: Number(of(".step").getAnimations()[0]?.currentTime ?? -1),
        stepWidth: Math.round(of(".step").getBoundingClientRect().width),
      };
    });
    ok(
      bars.slideMoving === 0 && bars.slideWidth === 40,
      "a CSS transition does not run across a redraw: the bar is at its new width at once",
      JSON.stringify(bars),
    );
    ok(
      bars.stepMoving === 1 && bars.stepAt < 1000 && bars.stepWidth >= 30 && bars.stepWidth < 40,
      "an animation on a node whose key changed starts again, from the old value",
      JSON.stringify(bars),
    );
    ok(
      (await js.evaluate(() => document.querySelector("img.pic").__same === true)) && picFetches() === fetchesBefore && (await pic()).drawn,
      "after a redraw the picture is the same element, and was not fetched again",
      `fetched ${fetchesBefore} → ${picFetches()}`,
    );
    // The owner's choice about movement (Settings → General → Motion) reaches an app with the theme, and
    // decides in place of the system for what the app hides behind `prefers-reduced-motion`.
    {
      const moving = async (sel) =>
        (await js.evaluate(
          (s) =>
            document
              .querySelector(s)
              ?.getAnimations()
              .filter((a) => a.playState === "running").length || 0,
          sel,
        )) > 0;
      const choose = async (motion) => {
        await page.evaluate((m) => window.__hjs.setTheme({ motion: m }), motion);
        await page.waitForTimeout(150);
      };
      const free = await moving(".calm");
      await choose("reduced");
      const reduced = { calm: await moving(".calm"), loop: await moving(".loop") };
      await page.emulateMedia({ reducedMotion: "reduce" });
      await choose("system");
      const systemAsks = await moving(".calm");
      await choose("on");
      const forced = await moving(".calm");
      await page.emulateMedia({ reducedMotion: "no-preference" });
      await choose("system");
      ok(
        free && !systemAsks,
        "left to the system, an app's own reduced-motion rule follows the system",
        JSON.stringify({ free, systemAsks }),
      );
      ok(forced, '"always on" moves what the app would have stopped, though the system asks for less', String(forced));
      ok(!reduced.calm && !reduced.loop, '"reduced" stops it, and also what the app does not stop itself', JSON.stringify(reduced));
    }
    // A box the owner scrolled stays where it was across a redraw (an app that redraws every second threw
    // him back to the top of its list every second).
    {
      const top = () => js.evaluate(() => document.querySelector(".scroller").scrollTop);
      await js.evaluate(() => (document.querySelector(".scroller").scrollTop = 120));
      const n = Number((await js.locator(".count").innerText()).replace(/\D/g, ""));
      await js.locator(".inc").click();
      await js.locator(".count", { hasText: "Count: " + (n + 1) }).waitFor({ timeout: 5000 });
      const kept = await top();
      const rows = await js.locator(".scroller .row").count();
      ok(kept === 120, "a scrolled box is where it was after a redraw, also when its list grew a row", JSON.stringify({ kept, rows }));
    }
    ok(
      (await js.locator(".world").innerText()) === "undefined,undefined,undefined",
      "inside its engine the app sees no fetch, no document and no window",
      await js.locator(".world").innerText(),
    );
    const files = fetched.filter((p) => p.startsWith(`/apps/${FIXTURE_JS_APP.id}/`)).map((p) => p.split("/").pop());
    ok(
      files.includes("app.js") && files.includes("quickjs.wasm") && !files.some((f) => /^app\.core/.test(f)),
      "the shell loads its two files: the loader and the engine",
      files.join(", "),
    );
    ok(!fetched.some((p) => p.endsWith("/wasi-shim.js")), "…and nothing else: the engine needs no WASI from the shell");
    // In a window the "open the app" attribute does nothing: there is nothing to open.
    await page.evaluate(() => (window.__openAsked = []));
    await js.locator(".open").click();
    await page.waitForTimeout(300);
    ok((await js.locator(".mode").innerText()) === "window", "a window is told it is a window");
  }
  // ── a home tile opens its own app at an item (docs/view-layer.md, "Open the app from its home tile") ──
  await page.evaluate(async (id) => {
    document.getElementById("vmjs")?.remove();
    const { launchApp } = await import("/js/sandbox.js");
    const { hOpenApp } = await import("/js/app-host.js");
    const m = await (await fetch(`/apps/${id}/manifest.json`)).json();
    const mount = document.createElement("div");
    mount.id = "vmtile";
    mount.style.cssText = "position:fixed;left:8px;bottom:8px;width:356px;height:172px;z-index:99999;background:#fff";
    document.body.append(mount);
    window.__appErr = null;
    window.__openAsked = [];
    window.__htile = await launchApp(
      m,
      new URL(`/apps/${id}/`, location.href),
      {
        mount,
        widget: true,
        widgetSize: { name: "wide", w: 356, h: 172 },
        onLaunched() {},
        onError: (msg) => (window.__appErr = msg),
        fetchEntities: async () => [],
        onOpenApp: (mf, item) => (window.__openAsked.push(item), hOpenApp(mf, item)),
      },
      "",
    );
  }, FIXTURE_JS_APP.id);
  const frameWith = async (sel, text) => {
    for (let i = 0; i < 60; i++) {
      for (const fr of page.frames()) {
        if (fr === page.mainFrame()) continue;
        const got = await fr
          .locator(sel)
          .first()
          .innerText({ timeout: 200 })
          .catch(() => null);
        if (got === text) return fr;
      }
      await page.waitForTimeout(150);
    }
    return null;
  };
  const tile = await frameWith(".mode", "tile");
  ok(!!tile, "the same app mounted as a home tile is told it is a tile");
  if (tile) {
    await tile.locator(".open").click();
    const win = await frameWith(".opened", "Opened: item-7");
    ok(
      JSON.stringify(await page.evaluate(() => window.__openAsked)) === '["item-7"]',
      "a tap on a tile's open-app node names its item to the shell",
      JSON.stringify(await page.evaluate(() => window.__openAsked)),
    );
    ok(!!win, "the shell opens the app's window, and the window is told the item to show");
    ok(!!win && (await win.locator(".mode").innerText()) === "window", "…that window is a window, not a second tile");
    ok(
      (await page.locator("#windows .app-pane").count()) === 1,
      "one window was opened",
      String(await page.locator("#windows .app-pane").count()),
    );
    // The window is already open: a second request brings it forward and names the new item.
    await page.evaluate(async (id) => {
      const { openApp } = await import("/js/share-dnd.js");
      const m = await (await fetch(`/apps/${id}/manifest.json`)).json();
      await openApp(m, "", "item-9");
    }, FIXTURE_JS_APP.id);
    ok(!!(await frameWith(".opened", "Opened: item-9")), "a window that is already open is told the next item");
    ok((await page.locator("#windows .app-pane").count()) === 1, "…and no second window is made");
    // A frame cannot open windows on its own: without a fresh tap the shell ignores the request.
    const before = await page.locator("#windows .app-pane").count();
    await page.locator("#windows .app-pane .pane-ctrl .icon-btn:last-child").first().click();
    await page.evaluate(async (id) => {
      const { hOpenApp } = await import("/js/app-host.js");
      const m = await (await fetch(`/apps/${id}/manifest.json`)).json();
      // Wait inside the page until the last tap is no longer fresh (the test driver's own calls count as one).
      for (let i = 0; i < 100 && navigator.userActivation?.isActive; i++) await new Promise((r) => setTimeout(r, 200));
      window.__stale = !navigator.userActivation?.isActive;
      await hOpenApp(m, "item-1");
    }, FIXTURE_JS_APP.id);
    await page.waitForTimeout(500);
    ok(
      before === 1 && (await page.evaluate(() => window.__stale)) && (await page.locator("#windows .app-pane").count()) === 0,
      "a request that does not come from a fresh tap opens nothing",
      String(await page.locator("#windows .app-pane").count()),
    );
  }
  // The sheet of one app (its versions, revert, delete): a dialog laid out top to bottom.
  await page.evaluate(async (id) => {
    const { openAppSheet } = await import("/js/app-sheet.js");
    await openAppSheet({ id, name: "Gate JS" });
  }, FIXTURE_JS_APP.id);
  const sheet = await page.evaluate(() => {
    const box = document.querySelector(".modal-ov:last-of-type .sheet-box");
    if (!box) return null;
    const r = (sel) => box.querySelector(sel)?.getBoundingClientRect();
    const [h, list, foot, b] = [r(".modal-h"), r(".ver-list"), r(".modal-row"), box.getBoundingClientRect()];
    const btn = r(".modal-row .modal-btn");
    return {
      width: Math.round(b.width),
      stacked: h.bottom <= list.top + 1 && list.bottom <= foot.top + 1,
      titleWide: h.width > b.width * 0.7,
      btnH: Math.round(btn.height),
    };
  });
  ok(
    sheet && sheet.stacked && sheet.titleWide && sheet.width <= 460 && sheet.btnH < 60,
    "an app's sheet is a dialog laid out top to bottom: title, versions, then the buttons",
    JSON.stringify(sheet),
  );
  await page.evaluate(() => document.querySelector(".modal-ov .sheet-box .modal-row .modal-btn:last-child")?.click());
  ok((await page.locator(".sheet-box").count()) === 0, "…and its Close button closes it");
  // ── what an app kept on this device belongs to one install of it (js/store.js storageName) ──
  {
    const seen = [];
    const listen = (r) => {
      const url = new URL(r.url());
      if (r.method() !== "POST" || !/^\/(app\/kv|file|context|app-media-url)/.test(url.pathname)) return;
      seen.push(url.search ? Object.fromEntries(url.searchParams) : JSON.parse(r.postData() || "{}"));
    };
    page.on("request", listen);
    const out = await page.evaluate(async () => {
      const { syncedStorage } = await import("/js/sandbox.js");
      const { storageName, writeKv } = await import("/js/store.js");
      const host = await import("/js/app-host.js");
      const [old, next, plain] = [{ id: "same", install: "aa" }, { id: "same", install: "bb" }, { id: "same" }];
      for (const m of [old, plain]) await writeKv(storageName(m), "k", new TextEncoder().encode("kept"));
      const sent = [];
      const online = { loadStorage: async () => ({}), writeStorage: (m, k) => sent.push(`${m.install || ""}:${k}`) };
      const keys = async (m, h) => Object.keys(await syncedStorage(m, h)).join();
      const r = { next: await keys(next, online), offline: await keys(next, {}), sentByNext: sent.length };
      r.old = await keys(old, online);
      r.plain = await keys(plain, online);
      r.sent = sent.join();
      await host.hLoadStorage(old);
      await host.hWriteStorage(old, "k", null);
      await host.hFileOp(old, { op: "get", key: "k" });
      await host.hMediaUrl(old, "k");
      await host.hFetchContext(old);
      await host.hFilePick(old, { files: [new File(["x"], "small.txt"), new File([new Uint8Array(9 * 1024 * 1024)], "large.bin")] });
      return r;
    });
    page.off("request", listen);
    ok(
      out.next === "" && out.offline === "" && out.sentByNext === 0,
      "an app does not find, or send up, what an earlier one of its id left",
      JSON.stringify(out),
    );
    ok(
      out.old === "k" && out.plain === "k" && out.sent === "aa:k,:k",
      "each install finds its own, with or without a code",
      JSON.stringify(out),
    );
    ok(
      seen.length >= 7 && seen.every((b) => b.app_id === "same" && b.install === "aa"),
      "every request about them says which install asks",
      JSON.stringify(seen),
    );
  }

  // ── the playback speed of a media player (player::set-rate) on the real element ──
  await page.evaluate(async (id) => {
    document.getElementById("vmjs")?.remove();
    const { launchApp } = await import("/js/sandbox.js");
    const m = await (await fetch(`/apps/${id}/manifest.json`)).json();
    const mount = document.createElement("div");
    mount.id = "vmpl";
    mount.style.cssText = "position:fixed;inset:60px;z-index:99999;background:#fff";
    document.body.append(mount);
    window.__appErr = null;
    window.__hpl = await launchApp(
      m,
      new URL(`/apps/${id}/`, location.href),
      { mount, onLaunched() {}, onError: (msg) => (window.__appErr = msg), fetchEntities: async () => [] },
      "",
    );
  }, FIXTURE_PLAYER_APP.id);
  let pl = null;
  for (let i = 0; i < 60 && !pl; i++) {
    for (const fr of page.frames()) {
      if (fr === page.mainFrame()) continue;
      if (
        await fr
          .locator(".wrap .seen")
          .count()
          .catch(() => 0)
      )
        pl = fr;
    }
    if (!pl) await page.waitForTimeout(150);
  }
  ok(
    !!pl,
    "an app with a media player is drawn in its frame",
    String(await page.evaluate(() => window.__appErr || "no frame with the app's view")),
  );
  if (pl) {
    const rates = () =>
      pl.evaluate(() => {
        const el = document.querySelector("audio");
        return [el.playbackRate, el.defaultPlaybackRate, el.preservesPitch].join();
      });
    const text = (sel) => pl.locator(sel).innerText();
    ok((await text(".set")) === "Set: init ok", "a speed set before the slot is drawn is accepted", await text(".set"));
    ok((await rates()) === "1.5,1.5,true", "…and the element has it once it is drawn, pitch kept", await rates());
    // A new track: play(key) calls load(), which puts the speed back to the element's default one.
    await pl.evaluate(() => document.querySelector("audio").load());
    ok((await rates()) === "1.5,1.5,true", "loading another track keeps the speed", await rates());
    await pl.evaluate(() => document.querySelector("audio").dispatchEvent(new Event("pause")));
    await pl.locator(".seen", { hasText: "paused" }).waitFor({ timeout: 5000 });
    ok((await text(".seen")) === "Seen: paused 1.5", "a player event tells the app the speed", await text(".seen"));
    await pl.locator(".fast").click();
    await pl.locator(".set", { hasText: "fast" }).waitFor({ timeout: 5000 });
    ok((await text(".set")) === "Set: fast ok" && (await rates()) === "2,2,true", "a new speed reaches the element at once", await rates());
    await pl.locator(".bad").click();
    await pl.locator(".set", { hasText: "bad" }).waitFor({ timeout: 5000 });
    ok(
      (await text(".set")) === "Set: bad err:rate must be between 0.5 and 3" && (await rates()) === "2,2,true",
      "a speed outside 0.5 to 3 is refused and the element keeps its speed",
      (await text(".set")) + " " + (await rates()),
    );
    // Another slot id makes another element: it starts at the speed the app set.
    await pl.evaluate(() => (document.querySelector("audio")._seenByTest = true));
    await pl.locator(".slot").click();
    await pl.waitForFunction(() => document.querySelector("audio") && !document.querySelector("audio")._seenByTest);
    ok((await rates()) === "2,2,true", "a new element for another slot starts at the speed set", await rates());
    // The slot drawn twice (a small and a full player), a new speed, then one element again: none keeps the old one.
    const allRates = () => pl.evaluate(() => [...document.querySelectorAll("audio")].map((el) => el.playbackRate).join());
    await pl.locator(".twin").click();
    await pl.waitForFunction(() => document.querySelectorAll("audio").length === 2);
    await pl.locator(".slow").click();
    await pl.locator(".set", { hasText: "slow" }).waitFor({ timeout: 5000 });
    ok(
      (await text(".set")) === "Set: slow ok" && (await allRates()) === "0.75,0.75",
      "two elements of one slot both take a new speed",
      await allRates(),
    );
    await pl.locator(".twin").click();
    await pl.waitForFunction(() => document.querySelectorAll("audio").length === 1);
    ok((await allRates()) === "0.75", "…and the one that stays has it", await allRates());
    // A speed chosen in the browser's own menu is not put back by a redraw.
    await pl.evaluate(() => (document.querySelector("audio").playbackRate = 1.25));
    await pl.locator(".twin").click();
    await pl.waitForFunction(() => document.querySelectorAll("audio").length === 2);
    ok((await allRates()).split(",").includes("1.25"), "a redraw leaves a speed the browser's own menu set", await allRates());
  }
  ok(errors.length === 0, "no JavaScript error in the shell", errors.join(" | "));
} catch (e) {
  ok(false, "exception", String(e).split("\n")[0]);
} finally {
  await browser?.close();
  web?.kill();
  orch?.kill();
  rmSync(DIR, { recursive: true, force: true });
}
console.log(`\n${pass}/${pass + fail} checks passed`);
process.exit(fail ? 1 : 0);
