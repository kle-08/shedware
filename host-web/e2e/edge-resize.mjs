// Resizing by an edge or a corner (js/edge-resize.js, issues #62 and #63), in a real browser: an app window
// from every edge and corner, and a home tile from its right edge, its bottom edge and the corner between
// them. With a mouse the handles light up under the pointer and a press drags at once. With a finger (real
// touch events, sent through the browser's debugging interface) only a press held in place enters resize
// mode; a swipe that starts on an edge resizes nothing; the mode ends when the finger lifts. A tile takes the
// nearest fixed size that has room and keeps its place; what a window or a tile was given is there again
// after a reload. Throwaway orchestrator + temp DB, this box's own fixture apps.
//   node host-web/e2e/edge-resize.mjs
import { ISO_ENV } from "./iso.mjs";
import { launchBrowser } from "./browser.mjs";
import { installFixtureWidgets, FIXTURE_APP } from "./fixture-widgets.mjs";
import { spawn } from "node:child_process";
import { fileURLToPath } from "node:url";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const HOST_WEB = fileURLToPath(new URL("..", import.meta.url));
const ORCH = fileURLToPath(new URL("../../orchestrator", import.meta.url));
const NODE_PREFIX = process.execPath.replace(/\/bin\/node$/, "");
const WEB_PORT = 8883,
  ORCH_PORT = 8884;
const ORCH_URL = `http://localhost:${ORCH_PORT}`;
const DIR = mkdtempSync(join(tmpdir(), "pai-edge-resize-"));

let pass = 0,
  fail = 0;
const ok = (c, m, extra = "") => {
  console.log(`${c ? "ok  " : "FAIL"}  ${m}${c || !extra ? "" : "  — " + extra}`);
  c ? pass++ : fail++;
};
const post = async (path, body) =>
  (await fetch(ORCH_URL + path, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) })).json();
const homeWs = async () => ((await (await fetch(ORCH_URL + "/shell/state")).json()).workspaces || []).find((w) => w.kind === "home");
const near = (a, b, by = 3) => Math.abs(a - b) <= by;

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
  const widgets = (await installFixtureWidgets()).map((w) => w.id);
  web = spawn("node", ["serve.mjs", String(WEB_PORT)], { cwd: HOST_WEB, env: { ...process.env, PAI_WEB_DIR: ISO_ENV.PAI_WEB_DIR } });
  await new Promise((res, rej) => {
    const t = setTimeout(() => rej(new Error("web timeout")), 5000);
    web.stdout.on("data", (d) => d.toString().includes("serving at") && (clearTimeout(t), res()));
  });

  // The board: a lens tile, an app tile with room to its right and below, and a tile that stands in the way
  // of the app tile growing past four columns.
  const panels = [
    { id: "r-clock", source: { widget: "clock" }, title: "Clock", span: 1, size: "chip", at: { c: 0, r: 0 } },
    { id: "r-app", source: { app: widgets[0] }, title: "App", span: 1, size: "small", at: { c: 0, r: 2 } },
    { id: "r-wall", source: { widget: "count", type: "note" }, title: "Wall", span: 1, size: "small", at: { c: 4, r: 2 } },
  ];
  const home = await homeWs();
  if (!home) throw new Error("no home workspace");
  await post("/shell/commit", { ops: [{ kind: "patch", id: home.id, patch: { panels } }] });
  const sizeOf = async (id) => ((await homeWs()).panels || []).find((p) => p.id === id)?.size;
  const atOf = async (id) => JSON.stringify(((await homeWs()).panels || []).find((p) => p.id === id)?.at);

  browser = await launchBrowser();
  const open = async (viewport, touch = false) => {
    const ctx = await browser.newContext({ viewport, hasTouch: touch });
    await ctx.addInitScript((u) => {
      try {
        localStorage.setItem("orchUrl", u);
      } catch {}
    }, ORCH_URL);
    const page = await ctx.newPage();
    const errors = [];
    page.on("pageerror", (e) => errors.push(e.message));
    await page.goto(`http://localhost:${WEB_PORT}`, { waitUntil: "load" });
    await page.locator(".w-board .w-tile").first().waitFor({ timeout: 15000 });
    await page.waitForTimeout(2000); // app tiles mount, the board settles
    return { ctx, page, errors };
  };
  const box = async (page, sel) => {
    const r = await page.locator(sel).boundingBox();
    return { left: Math.round(r.x), top: Math.round(r.y), width: Math.round(r.width), height: Math.round(r.height) };
  };
  const centreOf = async (page, sel) => {
    const r = await page.locator(sel).boundingBox();
    return { x: r.x + r.width / 2, y: r.y + r.height / 2 };
  };
  /** Drag a handle with the mouse by (dx, dy); `during` runs before the release. */
  const dragBy = async (page, sel, dx, dy, during) => {
    const c = await centreOf(page, sel);
    await page.mouse.move(c.x, c.y);
    await page.mouse.down();
    await page.mouse.move(c.x + dx / 2, c.y + dy / 2, { steps: 3 });
    await page.mouse.move(c.x + dx, c.y + dy, { steps: 3 });
    const seen = during ? await during() : null;
    await page.mouse.up();
    await page.waitForTimeout(250);
    return seen;
  };

  // ── home tiles, with a mouse ──
  const desk = await open({ width: 1400, height: 820 });
  const page = desk.page;
  const tile = (id) => `.w-tile[data-pid="${id}"]`;
  const handle = (id, edge) => `${tile(id)} > .edge-h[data-edge="${edge}"]`;
  const tileState = (id) =>
    page.evaluate((sel) => {
      const t = document.querySelector(sel);
      const r = t.getBoundingClientRect();
      return {
        size: t.dataset.wsize,
        w: Math.round(r.width),
        h: Math.round(r.height),
        left: Math.round(r.left),
        top: Math.round(r.top),
        edges: [...t.querySelectorAll(":scope > .edge-h")].map((h) => h.dataset.edge).join(","),
        frames: t.querySelectorAll(".app-frame").length,
      };
    }, tile(id));
  let s = await tileState("r-app");
  const appAt = { left: s.left, top: s.top };
  ok(
    s.size === "small" && s.edges === "e,s,se",
    "a tile has a handle on its right edge, its bottom edge and the corner",
    JSON.stringify(s),
  );
  const onEdge = await centreOf(page, handle("r-app", "e"));
  await page.mouse.move(onEdge.x - 30, onEdge.y);
  await page.mouse.move(onEdge.x, onEdge.y, { steps: 3 });
  await page.waitForTimeout(250);
  // What lights up is a thin line on the edge (the handle's ::before), not the strip that takes the press.
  const line = (sel) =>
    page.evaluate((h) => {
      const el = document.querySelector(h);
      const before = getComputedStyle(el, "::before");
      return {
        fill: getComputedStyle(el).backgroundColor,
        line: before.backgroundColor,
        thick: Math.round(parseFloat(before.width)),
        strip: Math.round(el.getBoundingClientRect().width),
      };
    }, sel);
  const dark = (c) => /rgba\(0, 0, 0, 0\)|transparent/.test(c);
  const shown = await line(handle("r-app", "e"));
  ok(!dark(shown.line), "a tile's edge lights up under the pointer", JSON.stringify(shown));
  ok(
    shown.thick === 2 && dark(shown.fill) && shown.strip >= 7,
    "…as a line two pixels thin, not the whole strip that takes the press",
    JSON.stringify(shown),
  );

  // Right edge, two cells: small (2x2) becomes wide (4x2).
  let seen = await dragBy(page, handle("r-app", "e"), 184, 0, () =>
    page.evaluate(() => {
      const f = document.querySelector(".w-board > .w-cells > .w-foot");
      return f ? { w: Math.round(f.getBoundingClientRect().width), h: Math.round(f.getBoundingClientRect().height) } : null;
    }),
  );
  ok(
    seen && near(seen.w, 356) && near(seen.h, 172),
    "while the edge is dragged the board shows the size the tile would take",
    JSON.stringify(seen),
  );
  await page.waitForTimeout(1500);
  s = await tileState("r-app");
  ok(s.size === "wide" && near(s.w, 356) && near(s.h, 172), "the right edge dragged two cells makes a small tile wide", JSON.stringify(s));
  ok(s.left === appAt.left && s.top === appAt.top, "the tile keeps its place", JSON.stringify(s));
  ok(
    (await sizeOf("r-app")) === "wide" && (await atOf("r-app")) === '{"c":0,"r":2}',
    "the size is saved with the panel, the place untouched",
    `${await sizeOf("r-app")} ${await atOf("r-app")}`,
  );
  ok(
    s.frames === 1 && s.edges === "e,s,se",
    "the app in the tile runs again in its new box, and the handles are still there",
    JSON.stringify(s),
  );

  // Another tile stands two cells to the right: the tile cannot grow over it.
  await dragBy(page, handle("r-app", "e"), 200, 0);
  await page.waitForTimeout(600);
  s = await tileState("r-app");
  ok(s.size === "wide" && (await sizeOf("r-app")) === "wide", "a tile does not grow over another tile", JSON.stringify(s));
  const wall = await tileState("r-wall");

  // Bottom edge, two cells: wide (4x2) becomes large (4x4).
  await dragBy(page, handle("r-app", "s"), 0, 184);
  await page.waitForTimeout(1500);
  s = await tileState("r-app");
  ok(s.size === "large" && near(s.h, 356), "the bottom edge dragged two cells makes it large", JSON.stringify(s));
  // The corner, back in by two cells each way: large (4x4) becomes small (2x2).
  await dragBy(page, handle("r-app", "se"), -184, -184);
  await page.waitForTimeout(1500);
  s = await tileState("r-app");
  ok(
    s.size === "small" && near(s.w, 172) && near(s.h, 172) && s.left === appAt.left && s.top === appAt.top,
    "the corner dragged in makes it small again, in place",
    JSON.stringify(s),
  );
  // A drag too short to reach another size changes nothing.
  await dragBy(page, handle("r-app", "e"), 30, 0);
  await page.waitForTimeout(400);
  ok((await tileState("r-app")).size === "small", "a drag that reaches no other size leaves the tile as it is");
  // A tile the shell draws itself (no app in it).
  await dragBy(page, handle("r-clock", "e"), 184, 0);
  await page.waitForTimeout(1200);
  ok(
    (await tileState("r-clock")).size === "strip" && (await sizeOf("r-clock")) === "strip",
    "a tile the shell draws is resized the same way",
    JSON.stringify(await tileState("r-clock")),
  );
  const wall2 = await tileState("r-wall");
  ok(wall2.left === wall.left && wall2.top === wall.top && wall2.size === "small", "no other tile moved or changed", JSON.stringify(wall2));
  await page.reload({ waitUntil: "load" });
  await page.locator(".w-board .w-tile").first().waitFor({ timeout: 15000 });
  await page.waitForTimeout(1500);
  ok(
    (await tileState("r-clock")).size === "strip" && (await tileState("r-app")).size === "small",
    "after a reload the tiles have the sizes they were given",
  );

  // ── an app window, with a mouse ──
  await page.evaluate(async (appId) => {
    const { openApp } = await import("/js/share-dnd.js");
    await openApp(await (await fetch(`/apps/${appId}/manifest.json`)).json());
  }, FIXTURE_APP.id);
  await page.locator(".pane.app-pane").first().waitFor({ timeout: 10000 });
  await page.waitForTimeout(800);
  const WIN = ".pane.app-pane";
  const wh = (edge) => `${WIN} > .edge-h[data-edge="${edge}"]`;
  ok(
    (await page.evaluate((sel) => [...document.querySelectorAll(sel + " > .edge-h")].map((h) => h.dataset.edge).join(","), WIN)) ===
      "n,e,s,w,ne,nw,se,sw",
    "a window has a handle on every edge and corner",
  );
  await page.mouse.move(...Object.values(await centreOf(page, wh("e"))));
  await page.waitForTimeout(250);
  const lit = {
    ...(await line(wh("e"))),
    cursor: await page.evaluate((sel) => getComputedStyle(document.querySelector(sel)).cursor, wh("e")),
  };
  ok(
    lit.cursor === "ew-resize" && !dark(lit.line) && lit.thick === 2 && dark(lit.fill),
    "under the pointer a thin line lights up on the edge and the cursor says which way it goes",
    JSON.stringify(lit),
  );
  // Once the pointer has left and the drag is over, nothing of it stays lit (issue #97).
  await dragBy(page, wh("e"), 20, 0);
  await page.mouse.move(40, 400);
  await page.waitForTimeout(250);
  const after = await page.evaluate((sel) => {
    const win = document.querySelector(sel);
    return {
      classes: win.className,
      lit: [...win.querySelectorAll(":scope > .edge-h")].filter(
        (h) => !/rgba\(0, 0, 0, 0\)|transparent/.test(getComputedStyle(h, "::before").backgroundColor) && h.dataset.edge.length === 1,
      ).length,
      outline: getComputedStyle(win).outlineStyle,
    };
  }, WIN);
  ok(
    !/resizing|resize-mode/.test(after.classes) && after.lit === 0 && after.outline === "none",
    "after a drag with the mouse nothing stays lit and no outline is left",
    JSON.stringify(after),
  );
  let b0 = await box(page, WIN);
  await dragBy(page, wh("e"), -120, 0);
  let b = await box(page, WIN);
  ok(
    near(b.width, b0.width - 120) && b.left === b0.left && b.height === b0.height,
    "the right edge changes the width only, the left edge stays",
    JSON.stringify({ b0, b }),
  );
  b0 = b;
  await dragBy(page, wh("s"), 0, -100);
  b = await box(page, WIN);
  ok(
    near(b.height, b0.height - 100) && b.top === b0.top && b.width === b0.width,
    "the bottom edge changes the height only",
    JSON.stringify({ b0, b }),
  );
  b0 = b;
  await dragBy(page, wh("w"), 60, 0);
  b = await box(page, WIN);
  ok(
    near(b.left, b0.left + 60) && near(b.width, b0.width - 60) && near(b.left + b.width, b0.left + b0.width),
    "the left edge moves the left side; the right side stays",
    JSON.stringify({ b0, b }),
  );
  b0 = b;
  await dragBy(page, wh("n"), 0, 40);
  b = await box(page, WIN);
  ok(
    near(b.top, b0.top + 40) && near(b.height, b0.height - 40) && near(b.top + b.height, b0.top + b0.height),
    "the top edge moves the top; the bottom stays",
    JSON.stringify({ b0, b }),
  );
  b0 = b;
  await dragBy(page, wh("nw"), -50, -30);
  b = await box(page, WIN);
  ok(
    near(b.left, b0.left - 50) && near(b.top, b0.top - 30) && near(b.width, b0.width + 50) && near(b.height, b0.height + 30),
    "a corner changes both at once",
    JSON.stringify({ b0, b }),
  );
  b0 = b;
  await dragBy(page, wh("e"), -2000, 0);
  b = await box(page, WIN);
  ok(b.width === 300 && b.left === b0.left, "a window does not get narrower than its least width", JSON.stringify(b));
  await dragBy(page, wh("se"), 200, 120);
  b = await box(page, WIN);
  const kept = { ...b };
  await page.locator(`${WIN} .max-btn`).click();
  await page.waitForTimeout(400);
  ok(!(await page.locator(wh("e")).isVisible()), "a maximised window has no handles");
  await page.locator(`${WIN} .max-btn`).click();
  await page.waitForTimeout(400);
  await page.reload({ waitUntil: "load" });
  await page.locator(".pane.app-pane").first().waitFor({ timeout: 15000 });
  await page.waitForTimeout(1000);
  b = await box(page, WIN);
  ok(
    near(b.width, kept.width) && near(b.height, kept.height) && near(b.left, kept.left) && near(b.top, kept.top),
    "after a reload the window has the size and place it was given",
    JSON.stringify({ kept, b }),
  );
  // ── the chat panel, with a mouse ──
  const MAY = "#may";
  const mh = (edge) => `${MAY} > .edge-h[data-edge="${edge}"]`;
  ok(
    (await page.locator(mh("w")).isVisible()) && !(await page.locator(mh("n")).isVisible()),
    "docked on the right, the chat panel's free edge is its left one",
  );
  let m0 = await box(page, MAY);
  await dragBy(page, mh("w"), -110, 0);
  let m1 = await box(page, MAY);
  ok(
    near(m1.width, m0.width + 110) && near(m1.left + m1.width, m0.left + m0.width),
    "its left edge dragged out makes the panel wider; the right side stays",
    JSON.stringify({ m0, m1 }),
  );
  // The conversation stays where it was left while the panel is laid out again: a line typed in the message
  // box, a resize of the window, a drag of the panel's edge. (It came back at its first message.)
  await page.evaluate(() => {
    const th = document.querySelector("#may-thread");
    th.dispatchEvent(new WheelEvent("wheel")); // the owner has scrolled: the boot no longer holds it at the end
    for (let i = 0; i < 150; i++) {
      const turn = document.createElement("div");
      turn.className = "turn os";
      turn.innerHTML = `<div class="b os-text">line ${i}<br>of a long conversation</div>`;
      th.append(turn);
    }
  });
  const scrollOf = () => page.evaluate(() => Math.round(document.querySelector("#may-thread").scrollTop));
  const scrollTo = (top) => page.evaluate((v) => (document.querySelector("#may-thread").scrollTop = v), top);
  await scrollTo(2400);
  const read = await scrollOf();
  ok(read > 2000, "the test conversation is long enough to scroll", String(read));
  await page.locator("#say-input").fill("one\ntwo\nthree\nfour");
  await page.waitForTimeout(350);
  ok(
    near(await scrollOf(), read, 2),
    "a line typed in the message box leaves the conversation where it was",
    `${await scrollOf()} vs ${read}`,
  );
  await page.setViewportSize({ width: 1320, height: 760 });
  await page.waitForTimeout(350);
  ok(near(await scrollOf(), read, 2), "a resize of the window leaves the conversation where it was", `${await scrollOf()} vs ${read}`);
  await page.setViewportSize({ width: 1400, height: 820 });
  await page.waitForTimeout(350);
  await dragBy(page, mh("w"), -20, 0);
  await page.waitForTimeout(350);
  ok(near(await scrollOf(), read, 2), "a drag of the panel's edge leaves the conversation where it was", `${await scrollOf()} vs ${read}`);
  await dragBy(page, mh("w"), 20, 0);
  await page.locator("#say-input").fill("");
  await page.waitForTimeout(250);
  // A look that places the panel itself: rules with !important, and code of its own that writes a place and a
  // size on the panel again whenever its style changes (a real look did both, and nothing could be dragged).
  // Where the panel is and how large is the OS's to say: the look's writes are dropped, its rules are beaten.
  await page.evaluate(() => {
    const css = document.createElement("style");
    css.id = "pinning-look";
    css.textContent =
      "#os#os:not(.dock-bottom) #ws > #may { position: fixed !important; inset: auto 0 0 auto !important; width: 400px !important; height: 300px !important; max-height: 300px !important; }";
    document.head.append(css);
    const may = document.querySelector("#may");
    const pin = () => {
      const s = may.style;
      for (const [k, v] of Object.entries({
        position: "fixed",
        top: "auto",
        bottom: "0px",
        height: "300px",
        "max-height": "300px",
        width: "400px",
      }))
        s.setProperty(k, v, "important");
      s.setProperty("border-radius", "14px 0 0 0", "important"); // a look's own business: must still get through
      s.height = "300px";
    };
    window.__pin = new MutationObserver(() => requestAnimationFrame(pin));
    window.__pin.observe(may, { attributes: true, attributeFilter: ["style"] });
    pin();
    window.dispatchEvent(new Event("resize"));
  });
  await page.waitForTimeout(500);
  const pinned0 = await box(page, MAY);
  const work = await box(page, "#ws");
  ok(
    near(pinned0.height, work.height, 2) && near(pinned0.width, m1.width, 2),
    "a look that pins the panel does not move or size it: it stays the column the OS laid out",
    JSON.stringify({ pinned0, work, m1 }),
  );
  await dragBy(page, mh("w"), -40, 0);
  await page.waitForTimeout(400);
  const pinned1 = await box(page, MAY);
  ok(near(pinned1.width, pinned0.width + 40), "…and its edge still resizes it", JSON.stringify({ pinned0, pinned1 }));
  ok(
    (await page.evaluate(() => document.querySelector("#may").style.getPropertyValue("border-radius"))) === "14px 0px 0px",
    "what a look writes on the panel that is not a place or a size gets through",
    await page.evaluate(() => document.querySelector("#may").style.getPropertyValue("border-radius")),
  );
  await dragBy(page, mh("w"), 40, 0);
  await page.evaluate(() => {
    window.__pin.disconnect();
    document.querySelector("#pinning-look").remove();
  });
  await page.waitForTimeout(300);
  await dragBy(page, mh("w"), 3000, 0);
  ok((await box(page, MAY)).width === 220, "the panel does not get narrower than its least width", JSON.stringify(await box(page, MAY)));
  await dragBy(page, mh("w"), -150, 0);
  m1 = await box(page, MAY);
  await page.reload({ waitUntil: "load" });
  await page.locator(".w-board .w-tile").first().waitFor({ timeout: 15000 });
  await page.waitForTimeout(1000);
  ok(
    near((await box(page, MAY)).width, m1.width),
    "after a reload the panel has the width it was given",
    `${(await box(page, MAY)).width} vs ${m1.width}`,
  );
  // The place is a setting of the OS: set here the way the shell itself sets it, so the orchestrator holds it.
  const setDock = async (dock) => {
    await page.evaluate(async (d) => {
      const { S } = await import("/js/state.js");
      const { afterDockChange } = await import("/js/chat.js");
      const { shellCommit } = await import("/js/shell-state.js");
      S.shell = { ...S.shell, dock: d };
      S.skin.applyChrome();
      afterDockChange();
      await shellCommit([{ kind: "patch", id: S._shellId, patch: { dock: d } }]);
    }, dock);
    await page.waitForTimeout(500);
  };
  const settings = async () => (await (await fetch(ORCH_URL + "/shell/state")).json()).settings || {};
  const edgesAre = (edges) =>
    page
      .evaluate(
        (sel) =>
          [...document.querySelectorAll(sel)]
            .filter((h) => !h.hidden)
            .map((h) => h.dataset.edge)
            .join(","),
        `${MAY} > .edge-h`,
      )
      .then((v) => v === edges);
  ok(
    (await settings()).chat?.width === m1.width,
    "the width is kept by the OS, not by one browser",
    JSON.stringify((await settings()).chat),
  );

  // Docked at the bottom the free edge is the top one.
  await setDock("bottom");
  ok(await edgesAre("n"), "docked at the bottom, the free edge is the top one");
  m0 = await box(page, MAY);
  await dragBy(page, mh("n"), 0, -80);
  await page.waitForTimeout(400);
  m1 = await box(page, MAY);
  ok(
    near(m1.height, m0.height + 80) && near(m1.width, m0.width),
    "the top edge dragged up makes the panel taller",
    JSON.stringify({ m0, m1 }),
  );
  ok(
    (await settings()).chat?.height === m1.height && (await settings()).chat?.width > 0,
    "…kept by the OS beside the column's width",
    JSON.stringify((await settings()).chat),
  );

  // Docked on the left: the mirror of the right.
  await setDock("left");
  const rail = await box(page, "#rail");
  m0 = await box(page, MAY);
  ok(await edgesAre("e"), "docked on the left, the free edge is the right one");
  ok(
    near(m0.left, rail.left + rail.width, 2) && m0.height > 600,
    "the panel stands against the left side, beside the rail",
    JSON.stringify({ m0, rail }),
  );
  await dragBy(page, mh("e"), 90, 0);
  await page.waitForTimeout(400);
  m1 = await box(page, MAY);
  ok(
    near(m1.width, m0.width + 90) && m1.left === m0.left,
    "its right edge dragged out makes it wider; the left side stays",
    JSON.stringify({ m0, m1 }),
  );
  // App windows keep clear of it: the window layer starts where the panel ends.
  const winLeft = await page.evaluate(() => Math.round(document.querySelector("#windows").getBoundingClientRect().left));
  ok(near(winLeft, m1.left + m1.width, 2), "app windows start where the panel ends", `${winLeft} vs ${m1.left + m1.width}`);

  // …and so does the home board: tiles are laid out from the left, and the panel covered the first of them.
  const firstTile = await page.evaluate(() =>
    Math.round(Math.min(...[...document.querySelectorAll("#stage .w-board .w-tile")].map((el) => el.getBoundingClientRect().left))),
  );
  ok(
    firstTile >= m1.left + m1.width - 1,
    "docked on the left, no tile of the home board is under the panel",
    `${firstTile} vs ${m1.left + m1.width}`,
  );
  const colWidth = m1.width; // the width of the column, on either side
  // A rail that lies along the top (a narrow window): the panel stands under it, not over it.
  await page.setViewportSize({ width: 700, height: 820 });
  await page.waitForTimeout(500);
  const topRail = await box(page, "#rail");
  const under = await box(page, MAY);
  ok(
    topRail.width > topRail.height && under.top >= topRail.top + topRail.height - 1,
    "under a rail that lies along the top, the panel docked left starts below it",
    JSON.stringify({ topRail, under }),
  );
  await page.setViewportSize({ width: 1400, height: 820 });
  await page.waitForTimeout(500);

  // Taken by its head, the panel comes off its edge and floats where it is dropped.
  const head = async () => {
    const r = await page.locator(`${MAY} .may-head .ttl`).boundingBox();
    return { x: r.x + r.width / 2, y: r.y + r.height / 2 };
  };
  let h = await head();
  await page.mouse.move(h.x, h.y);
  await page.mouse.down();
  await page.mouse.move(h.x + 40, h.y + 30, { steps: 3 });
  await page.mouse.move(700, 300, { steps: 6 });
  await page.mouse.up();
  await page.waitForTimeout(600);
  m1 = await box(page, MAY);
  ok(
    (await settings()).dock === "float",
    "dragged by its head and dropped in the middle, the panel floats",
    JSON.stringify(await settings()),
  );
  ok(
    near(m1.width, 360) && near(m1.height, 520) && m1.left > 300 && m1.left < 800 && m1.top > 100,
    "…at its floating size, where it was dropped",
    JSON.stringify(m1),
  );
  ok(await edgesAre("n,e,s,w,ne,nw,se,sw"), "a floating panel can be resized from every edge and corner");
  ok(
    (await page.evaluate(() => document.querySelector("#windows").style.left + document.querySelector("#windows").style.right)) === "",
    "a floating panel takes no room from the app windows",
  );
  m0 = m1;
  await dragBy(page, mh("se"), 60, -40);
  await page.waitForTimeout(400);
  m1 = await box(page, MAY);
  ok(
    near(m1.width, m0.width + 60) && near(m1.height, m0.height - 40) && m1.left === m0.left && m1.top === m0.top,
    "its corner changes both sides at once",
    JSON.stringify({ m0, m1 }),
  );
  await dragBy(page, mh("nw"), -30, -20);
  await page.waitForTimeout(400);
  const floated = await box(page, MAY);
  ok(
    near(floated.left, m1.left - 30) && near(floated.top, m1.top - 20),
    "…and the opposite corner moves the other two",
    JSON.stringify(floated),
  );
  await page.reload({ waitUntil: "load" });
  await page.locator(".w-board .w-tile").first().waitFor({ timeout: 15000 });
  await page.waitForTimeout(1200);
  m1 = await box(page, MAY);
  ok(
    near(m1.left, floated.left, 4) && near(m1.top, floated.top, 4) && near(m1.width, floated.width) && near(m1.height, floated.height),
    "after a reload it floats at the same place and size",
    JSON.stringify({ floated, m1 }),
  );
  // A press on the head that does not travel moves nothing, and the head's buttons still work.
  h = await head();
  await page.mouse.move(h.x, h.y);
  await page.mouse.down();
  await page.mouse.move(h.x + 3, h.y + 3); // a hand that trembles: under the six pixels a move begins at
  // Another pointer moving meanwhile (a second finger, a pen) has no part in this press.
  await page.evaluate(() =>
    document.dispatchEvent(new PointerEvent("pointermove", { pointerId: 77, clientX: 900, clientY: 500, bubbles: true, cancelable: true })),
  );
  const during = await box(page, MAY);
  await page.mouse.up();
  await page.waitForTimeout(200);
  ok(
    near(during.left, m1.left, 1) && near((await box(page, MAY)).left, m1.left, 1) && (await settings()).dock === "float",
    "a press on the head that travels a few pixels moves nothing, and neither does another pointer",
    JSON.stringify({ during, m1 }),
  );
  // A floating panel moves exactly as far as the pointer does: it is held where it was taken.
  await page.mouse.move(h.x, h.y);
  await page.mouse.down();
  await page.mouse.move(h.x + 10, h.y + 6, { steps: 2 });
  await page.mouse.move(h.x + 50, h.y + 30, { steps: 4 });
  const held = await box(page, MAY);
  await page.mouse.up();
  await page.waitForTimeout(500);
  ok(
    near(held.left, m1.left + 50, 1) && near(held.top, m1.top + 30, 1),
    "a floating panel taken by its head moves exactly as far as the pointer",
    JSON.stringify({ held, m1 }),
  );
  m1 = await box(page, MAY);

  // Hidden and shown again, it comes back to where it was.
  await page.locator("#may-hide").click();
  await page.waitForTimeout(500);
  ok(
    (await settings()).dock === "hidden" && (await settings()).dockShown === "float" && !(await page.locator(MAY).isVisible()),
    "hidden, the OS keeps the place it was in",
    JSON.stringify(await settings()),
  );
  ok(!(await page.locator(`${MAY} > .edge-h`).first().isVisible()), "hidden, the panel has no handle");
  await page.locator("#may-show").click();
  await page.waitForTimeout(600);
  const back = await box(page, MAY);
  ok(
    (await settings()).dock === "float" && near(back.left, m1.left, 4) && near(back.width, m1.width),
    "shown again, it is back where it floated",
    JSON.stringify(back),
  );

  // Dropped near an edge, it docks there; the edge lights up while the pointer is over it.
  h = await head();
  await page.mouse.move(h.x, h.y);
  await page.mouse.down();
  await page.mouse.move(h.x + 60, h.y, { steps: 3 });
  await page.mouse.move(1392, 400, { steps: 8 });
  const dockLit = await page.evaluate(() => document.querySelector("#os").classList.contains("chat-dock-right"));
  await page.mouse.up();
  await page.waitForTimeout(600);
  m1 = await box(page, MAY);
  ok(dockLit, "over the right edge, the place it would dock at lights up");
  ok(
    (await settings()).dock === "right" && m1.left + m1.width === 1400 && m1.height > 600 && near(m1.width, colWidth),
    "let go there, the panel docks on the right, at the width it had as a column",
    JSON.stringify(m1),
  );
  ok(!(await page.evaluate(() => document.querySelector("#os").className.includes("chat-dock-"))), "…and the light goes out");
  h = await head();
  await page.mouse.move(h.x, h.y);
  await page.mouse.down();
  await page.mouse.move(h.x - 80, h.y + 40, { steps: 3 });
  await page.mouse.move(700, 812, { steps: 8 });
  await page.mouse.up();
  await page.waitForTimeout(600);
  ok(
    (await settings()).dock === "bottom",
    "dropped at the bottom edge, it becomes the strip along the bottom",
    JSON.stringify(await settings()),
  );

  // What the assistant sets arrives the same way: a change of the OS's settings, applied without a reload.
  await page.evaluate(async (orch) => {
    const st = await (await fetch(orch + "/shell/state")).json();
    window.__marker = "kept";
    await fetch(orch + "/shell/commit", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        ops: [
          {
            kind: "patch",
            id: (await import("/js/state.js")).S._shellId,
            patch: { dock: "float", chat: { ...st.settings.chat, float: { x: 0, y: 0, w: 300, h: 380 } } },
          },
        ],
      }),
    });
  }, ORCH_URL);
  await page.waitForTimeout(900);
  m1 = await box(page, MAY);
  ok(
    near(m1.width, 300) && near(m1.height, 380) && m1.left < 220 && m1.top < 80,
    "a place and size set in the OS's settings are applied on an open shell",
    JSON.stringify(m1),
  );
  ok((await page.evaluate(() => window.__marker)) === "kept", "…without a reload of the page");
  // The place changed together with another setting (Settings saves both at once on another device): the
  // panel is laid out again here too, not only given its class.
  await page.evaluate(async (orch) => {
    const st = await (await fetch(orch + "/shell/state")).json();
    await fetch(orch + "/shell/commit", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        ops: [
          { kind: "patch", id: (await import("/js/state.js")).S._shellId, patch: { dock: "left", theme: st.settings.theme || "dark" } },
        ],
      }),
    });
  }, ORCH_URL);
  await page.waitForTimeout(1500);
  m1 = await box(page, MAY);
  const railNow = await box(page, "#rail");
  ok(
    near(m1.left, railNow.left + railNow.width, 2) && m1.height > 600 && (await edgesAre("e")),
    "a place changed together with another setting moves the panel on an open shell",
    JSON.stringify({ m1, railNow }),
  );
  await setDock("right");
  ok(desk.errors.length === 0, "no page errors (mouse)", desk.errors.join(" | "));
  await desk.ctx.close();

  // ── a finger ──
  const tab = await open({ width: 1100, height: 800 }, true);
  const tp = tab.page;
  const cdp = await tab.ctx.newCDPSession(tp);
  const touch = (type, pts) => cdp.send("Input.dispatchTouchEvent", { type, touchPoints: pts.map(([x, y]) => ({ x, y, id: 1 })) });
  const cls = (sel, c) => tp.evaluate(([q, k]) => document.querySelector(q).classList.contains(k), [sel, c]);
  await tp.evaluate(async (appId) => {
    const { openApp } = await import("/js/share-dnd.js");
    await openApp(await (await fetch(`/apps/${appId}/manifest.json`)).json());
  }, FIXTURE_APP.id);
  await tp.locator(WIN).first().waitFor({ timeout: 10000 });
  await tp.waitForTimeout(800);
  // The window may have been restored with the last session's place: measure from where it is.
  let w0 = await box(tp, WIN);
  let c = await centreOf(tp, `${WIN} > .edge-h[data-edge="e"]`);
  // A swipe that starts on the edge: not a resize.
  await touch("touchStart", [[c.x, c.y]]);
  await touch("touchMove", [[c.x - 40, c.y]]);
  await touch("touchMove", [[c.x - 80, c.y]]);
  await touch("touchEnd", []);
  await tp.waitForTimeout(500);
  let w1 = await box(tp, WIN);
  ok(
    w1.width === w0.width && !(await cls(WIN, "resize-mode")),
    "a swipe that starts on an edge resizes nothing",
    JSON.stringify({ w0, w1 }),
  );
  // A press held in place: resize mode, then the same touch drags.
  await touch("touchStart", [[c.x, c.y]]);
  await tp.waitForTimeout(550);
  ok(await cls(WIN, "resize-mode"), "a finger held on an edge enters resize mode");
  const big = await tp.evaluate(
    (sel) => Math.round(document.querySelector(sel).getBoundingClientRect().width),
    `${WIN} > .edge-h[data-edge="e"]`,
  );
  ok(big >= 44, "in resize mode a handle is wide enough for a finger", String(big));
  await touch("touchMove", [[c.x - 50, c.y]]);
  await touch("touchMove", [[c.x - 100, c.y]]);
  await touch("touchEnd", []);
  await tp.waitForTimeout(300);
  w1 = await box(tp, WIN);
  ok(near(w1.width, w0.width - 100, 6), "the same touch then drags the edge", JSON.stringify({ w0, w1 }));
  // The drag is over when the finger lifts, and so is the mode: no outline stays until a tap elsewhere (issue #97).
  const left = await tp.evaluate(
    (sel) => ({ classes: document.querySelector(sel).className, outline: getComputedStyle(document.querySelector(sel)).outlineStyle }),
    WIN,
  );
  ok(
    !/resize-mode|resizing/.test(left.classes) && left.outline === "none",
    "when the finger lifts the mode ends and no outline is left",
    JSON.stringify(left),
  );
  // A hold that is let go without moving ends it too.
  c = await centreOf(tp, `${WIN} > .edge-h[data-edge="s"]`);
  await touch("touchStart", [[c.x, c.y]]);
  await tp.waitForTimeout(550);
  const thin = await tp.evaluate((sel) => getComputedStyle(document.querySelector(sel)).outlineWidth, WIN);
  ok((await cls(WIN, "resize-mode")) && thin === "1px", "while it is held, the outline is one pixel thin", thin);
  await touch("touchEnd", []);
  await tp.waitForTimeout(300);
  ok(!(await cls(WIN, "resize-mode")), "a hold let go without moving ends the mode too");
  // The chat panel, by a finger.
  let p0 = await box(tp, "#may");
  c = await centreOf(tp, '#may > .edge-h[data-edge="w"]');
  await touch("touchStart", [[c.x, c.y]]);
  await tp.waitForTimeout(550);
  ok(await cls("#may", "resize-mode"), "a finger held on the chat panel's edge enters resize mode");
  await touch("touchMove", [[c.x - 40, c.y]]);
  await touch("touchMove", [[c.x - 90, c.y]]);
  await touch("touchEnd", []);
  await tp.waitForTimeout(300);
  let p1 = await box(tp, "#may");
  ok(near(p1.width, p0.width + 90, 6), "…and the drag makes the panel wider", JSON.stringify({ p0, p1 }));
  ok(!(await cls("#may", "resize-mode")), "…and the panel's resize mode ends when the finger lifts");
  // A tile, by a finger: minimise the window first so the board is reachable.
  await tp.evaluate(() => document.querySelector(".pane.app-pane .icon-btn[title]")?.blur());
  await tp.evaluate(async () => {
    const { appWins, closeWin } = await import("/js/windows.js");
    for (const w of [...appWins.values()]) closeWin(w);
  });
  await tp.waitForTimeout(400);
  const tapp = '.w-tile[data-pid="r-app"]';
  c = await centreOf(tp, `${tapp} > .edge-h[data-edge="e"]`);
  await touch("touchStart", [[c.x, c.y]]);
  await tp.waitForTimeout(550);
  ok(await cls(tapp, "resize-mode"), "a finger held on a tile's edge enters resize mode for the tile");
  await touch("touchMove", [[c.x + 90, c.y]]);
  await touch("touchMove", [[c.x + 184, c.y]]);
  await touch("touchEnd", []);
  await tp.waitForTimeout(1800);
  ok((await sizeOf("r-app")) === "wide", "…and the drag gives the tile its new size", String(await sizeOf("r-app")));
  ok(tab.errors.length === 0, "no page errors (touch)", tab.errors.join(" | "));
  await tab.ctx.close();
} catch (e) {
  ok(
    false,
    "exception",
    String((e && e.stack) || e)
      .split("\n")
      .slice(0, 4)
      .join(" / "),
  );
} finally {
  await browser?.close().catch(() => {});
  web?.kill();
  orch?.kill();
  rmSync(DIR, { recursive: true, force: true });
}
console.log(`\n${pass}/${pass + fail} checks passed`);
process.exit(fail ? 1 : 0);
