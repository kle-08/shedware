// Headless check of the WIDGET BOARD (the CORE grid every skin's home widgets sit on). Boots a real shell
// against a throwaway orchestrator, pins tiles of several fixed sizes (js/widget-sizes.mjs) and verifies, on a
// desktop and on a phone viewport: every tile has exactly its catalog box, no two tiles overlap, nothing
// leaves the board or scrolls the page sideways, a tile dragged by its grip takes the new place and the order
// is saved, and a tile given another size changes box. Prints one JSON line {ok, failures, checks}.
//   usage: node widget-board.mjs [path-to-skin.js] [--shots <dir>] [--quick]
// --quick (the skin gate): layout on desktop + phone and one drag — enough to tell whether a skin left the
// board working; the full run adds the other move cases, the master's wish, reload and resize.
import { ISO_ENV } from "./iso.mjs";
import { launchBrowser } from "./browser.mjs";
import { installFixtureWidgets } from "./fixture-widgets.mjs";
import { WIDGET_SIZES, sizeBox, boardCols, CELL, GAP } from "../js/widget-sizes.mjs";
import { spawn } from "node:child_process";
import { fileURLToPath } from "node:url";
import { cpSync, lstatSync, readFileSync, rmSync, mkdirSync } from "node:fs";
import { join, dirname } from "node:path";

const argv = process.argv.slice(2);
const flag = (n) => {
  const i = argv.indexOf(n);
  return i >= 0 ? argv[i + 1] : null;
};
const skinPath = argv[0] && !argv[0].startsWith("--") ? argv[0] : "";
const SHOTS = flag("--shots") || "";
const QUICK = argv.includes("--quick");

const HOST_WEB = fileURLToPath(new URL("..", import.meta.url));
const ORCH = fileURLToPath(new URL("../../orchestrator", import.meta.url));
const NODE_PREFIX = process.execPath.replace(/\/bin\/node$/, "");
const WEB_PORT = 8804,
  ORCH_PORT = 8805,
  DB = "/tmp/pai-widget-board.db",
  PUB = "/tmp/pai-widget-board.pub";
// A candidate skin is served the way real skins are: by this run's own orchestrator, from its presentations
// folder. It used to be copied under host-web/e2e/fixtures, which the web server stopped serving on 2026-12-12
// (S17): the shell got a 404 and showed the baseline, so the board was checked under the WRONG skin (AUDIT B56).
const CANDIDATE = "board-candidate";
const SERVED = join(ISO_ENV.PAI_DATA_DIR, "registry", "presentations", CANDIDATE, "skin.js");
const ORCH_URL = `http://localhost:${ORCH_PORT}`;

const checks = [];
const check = (name, ok, detail = "") => {
  checks.push({ name, ok: !!ok, detail });
};

let orch, web, browser;
const cleanup = () => {
  try {
    browser?.close();
  } catch {}
  try {
    web?.kill();
  } catch {}
  try {
    orch?.kill();
  } catch {}
  for (const f of [DB, PUB, SERVED]) rmSync(f, { force: true });
};

const post = async (path, body) =>
  (await fetch(ORCH_URL + path, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) })).json();
const homeWs = async () => ((await (await fetch(ORCH_URL + "/shell/state")).json()).workspaces || []).find((w) => w.kind === "home");

try {
  rmSync(DB, { force: true });
  if (skinPath) {
    if (!lstatSync(skinPath).isFile()) throw new Error("the skin is not a plain file"); // never copied through a link
    mkdirSync(dirname(SERVED), { recursive: true });
    cpSync(skinPath, SERVED);
  }
  orch = spawn(`${NODE_PREFIX}/bin/node`, ["run.mjs"], {
    cwd: ORCH,
    env: {
      ...process.env,
      ...ISO_ENV,
      PORT: String(ORCH_PORT),
      PAI_DB: DB,
      PAI_NO_SERVICES: "1",
      PAI_DEVICE_PUB: PUB,
      PATH: `${NODE_PREFIX}/bin:${process.env.PATH}`,
    },
  });
  orch.stderr.on("data", () => {});
  await new Promise((res, rej) => {
    const t = setTimeout(() => rej(new Error("orch timeout")), 8000);
    orch.stdout.on("data", (d) => d.toString().includes("orchestrator on") && (clearTimeout(t), res()));
  });
  web = spawn("node", ["serve.mjs", String(WEB_PORT)], { cwd: HOST_WEB, env: { ...process.env, PAI_WEB_DIR: ISO_ENV.PAI_WEB_DIR } });
  await new Promise((res, rej) => {
    const t = setTimeout(() => rej(new Error("web timeout")), 5000);
    web.stdout.on("data", (d) => d.toString().includes("serving at") && (clearTimeout(t), res()));
  });

  // Tiles: two shell lenses plus, when widget apps are installed, the same apps pinned at several sizes
  // (one app on two tiles of different sizes proves the size belongs to the tile, not the app).
  // The board's app tiles are this box's own fixture widgets (fixture-widgets.mjs), never the apps installed
  // on the machine the check runs on.
  const widgetApps = (await installFixtureWidgets()).map((w) => w.id);
  const appSizes = ["wide", "small", "tall", "large", "banner", "strip", "poster", "panel"];
  const panels = [
    { id: "w-b-clock", source: { widget: "clock" }, title: "Clock", span: 1, size: "chip" },
    { id: "w-b-count", source: { widget: "count", type: "note" }, title: "Notes", span: 1, size: "small" },
    ...(widgetApps.length
      ? appSizes.map((size, i) => ({
          id: `w-b-app${i}`,
          source: { app: widgetApps[i % widgetApps.length] },
          title: `${widgetApps[i % widgetApps.length]} ${size}`,
          span: 1,
          size,
        }))
      : []),
    { id: "w-b-default", source: { widget: "value", type: "note" }, title: "Default", span: 1 }, // no size → the lens default
  ];
  const home = await homeWs();
  if (!home) throw new Error("no home workspace");
  await post("/shell/commit", { ops: [{ kind: "patch", id: home.id, patch: { panels } }] });

  browser = await launchBrowser();
  const open = async (viewport) => {
    const ctx = await browser.newContext({ viewport, hasTouch: viewport.width < 640 });
    await ctx.addInitScript(
      (o) => {
        try {
          localStorage.setItem("orchUrl", o.orch);
          localStorage.setItem("pres.readyMs", "4000");
          if (o.skin) {
            localStorage.setItem(
              "skin.versions",
              JSON.stringify([
                { id: "candidate", label: "Candidate", url: `${o.orch}/presentations/${o.id}/skin.js`, status: "unknown", origin: "gate" },
              ]),
            );
            localStorage.setItem("skin.active", JSON.stringify("candidate"));
          }
        } catch {}
      },
      { orch: ORCH_URL, skin: !!skinPath, id: CANDIDATE },
    );
    const page = await ctx.newPage();
    const errs = [];
    page.on("pageerror", (e) => errs.push(e.message));
    // With a candidate skin, the board must be measured under THAT skin: it has to be fetched and stay active.
    let fetched = 0;
    page.on("response", (r) => {
      if (r.url().includes(`/presentations/${CANDIDATE}/skin.js`)) fetched = r.status();
    });
    await page.goto(`http://localhost:${WEB_PORT}`, { waitUntil: "load" });
    try {
      await page.locator(".w-board .w-tile").first().waitFor({ timeout: 15000 });
    } catch {
      throw Object.assign(
        new Error('no widget board: the home tiles are not direct children of one ".soft-row" element carrying data-pid'),
        {
          code: "no_board",
        },
      );
    }
    await page.waitForTimeout(2500); // app tiles mount + the board settles
    if (skinPath) {
      const active = await page.evaluate(() => JSON.parse(localStorage.getItem("skin.active") || '"baseline"'));
      if (fetched !== 200 || active !== "candidate")
        throw new Error(`the candidate skin was not the one on screen (file: ${fetched || "never requested"}, active: ${active})`);
    }
    return { ctx, page, errs };
  };
  /** Every tile on the board: its panel id, size name and box, plus the board's own box. */
  const readBoard = (page) =>
    page.evaluate(() => {
      const row = document.querySelector(".w-board");
      const cs = getComputedStyle(row);
      const r = row.getBoundingClientRect();
      return {
        board: {
          left: r.left + parseFloat(cs.paddingLeft),
          right: r.right - parseFloat(cs.paddingRight),
          width: row.clientWidth - parseFloat(cs.paddingLeft) - parseFloat(cs.paddingRight),
        },
        pageScrollsSideways: document.documentElement.scrollWidth > window.innerWidth + 1,
        // The page itself never scrolls (body: overflow hidden): what scrolls is the stage, or a box a skin
        // made scrollable around it. So every box the board sits in is measured, and named with what sticks out.
        sideways: (() => {
          const name = (n) => n.tagName.toLowerCase() + (n.id ? "#" + n.id : "") + (n.classList[0] ? "." + n.classList[0] : "");
          const out = [];
          for (let n = row.parentElement; n && n !== document.documentElement; n = n.parentElement) {
            const o = getComputedStyle(n).overflowX;
            if ((o !== "auto" && o !== "scroll") || n.scrollWidth <= n.clientWidth + 1) continue;
            const edge = n.getBoundingClientRect().right;
            const far = [...n.querySelectorAll("*")].filter((c) => c.getBoundingClientRect().right > edge + 1);
            out.push(
              `${name(n)} holds ${n.scrollWidth}px in a box of ${n.clientWidth}px` +
                (far.length ? `; past its right edge: ${far.slice(0, 3).map(name).join(", ")}` : ""),
            );
          }
          return out;
        })(),
        tiles: [...row.querySelectorAll(":scope > .w-tile")].map((t) => {
          const b = t.getBoundingClientRect();
          return {
            pid: t.dataset.pid,
            size: t.dataset.wsize,
            x: b.left,
            y: b.top,
            w: b.width,
            h: b.height,
            framed: !!t.querySelector(".app-frame"),
            grip: !!t.querySelector(".wgrip"),
          };
        }),
      };
    });
  const judge = (label, st, expectSizes) => {
    const { cols, fluid } = boardCols(st.board.width);
    check(`${label}: all tiles on the board`, st.tiles.length === panels.length, `${st.tiles.length}/${panels.length}`);
    const wrongSize = [],
      wrongBox = [],
      outside = [];
    for (const t of st.tiles) {
      if (expectSizes[t.pid] && t.size !== expectSizes[t.pid]) wrongSize.push(`${t.pid}=${t.size} (want ${expectSizes[t.pid]})`);
      const b = sizeBox(t.size);
      const span = Math.min(b.cols, cols);
      const cell = fluid ? (st.board.width - (cols - 1) * GAP) / cols : CELL;
      const wantW = span * cell + (span - 1) * GAP;
      if (Math.abs(t.w - wantW) > 1.5 || Math.abs(t.h - b.h) > 1.5)
        wrongBox.push(`${t.pid} ${t.size}: ${Math.round(t.w)}x${Math.round(t.h)} (want ${Math.round(wantW)}x${b.h})`);
      if (t.x < st.board.left - 1 || t.x + t.w > st.board.right + 1) outside.push(t.pid);
    }
    check(`${label}: each tile has the size pinned on it`, wrongSize.length === 0, wrongSize.join("; "));
    check(`${label}: each tile measures its catalog box`, wrongBox.length === 0, wrongBox.slice(0, 4).join("; "));
    check(`${label}: no tile leaves the board`, outside.length === 0, outside.join(", "));
    const overlaps = [];
    for (let i = 0; i < st.tiles.length; i++)
      for (let j = i + 1; j < st.tiles.length; j++) {
        const a = st.tiles[i],
          b = st.tiles[j];
        if (a.x < b.x + b.w - 1 && b.x < a.x + a.w - 1 && a.y < b.y + b.h - 1 && b.y < a.y + a.h - 1) overlaps.push(`${a.pid}×${b.pid}`);
      }
    check(`${label}: no two tiles overlap`, overlaps.length === 0, overlaps.slice(0, 4).join(", "));
    check(`${label}: page does not scroll sideways`, !st.pageScrollsSideways);
    check(`${label}: nothing the board sits in scrolls sideways`, st.sideways.length === 0, st.sideways.join(" | "));
    check(
      `${label}: every tile has a grip`,
      st.tiles.every((t) => t.grip),
    );
    return { cols, fluid };
  };
  const expectSizes = Object.fromEntries(panels.map((p) => [p.id, p.size || "chip"]));

  // ── desktop ──
  const desk = await open({ width: 1440, height: 900 });
  let st = await readBoard(desk.page);
  const dl = judge("desktop", st, expectSizes);
  check("desktop: board uses fixed 80px cells", !dl.fluid && dl.cols >= 4, `${dl.cols} cols, fluid=${dl.fluid}`);
  if (widgetApps.length)
    check(
      "desktop: app tiles mounted their app",
      st.tiles.filter((t) => t.pid.startsWith("w-b-app")).every((t) => t.framed),
    );
  // The grip of a lens tile is in its corner (the tile keeps room for it). On an app's tile the corner is the
  // app's (it often writes its title there): the grip is a short bar on the middle of the top edge.
  {
    const gripBox = (sel) =>
      desk.page.evaluate((q) => {
        const t = document.querySelector(q),
          g = t && t.querySelector(":scope > .wgrip");
        if (!g) return null;
        const a = t.getBoundingClientRect(),
          b = g.getBoundingClientRect(),
          bar = getComputedStyle(g, "::before");
        return {
          left: Math.round(b.left - a.left),
          top: Math.round(b.top - a.top),
          h: Math.round(b.height),
          offCentre: Math.round(Math.abs(b.left + b.width / 2 - (a.left + a.width / 2))),
          bar: parseFloat(bar.height) || 0,
          text: Math.round(parseFloat(getComputedStyle(g).fontSize)),
          opacity: Number(getComputedStyle(g).opacity),
        };
      }, sel);
    const lens = await gripBox('.w-tile[data-pid="w-b-clock"]');
    check("grip: in the corner of a lens tile", !!lens && lens.left <= 8 && lens.top <= 8 && lens.text > 0, JSON.stringify(lens));
    if (await desk.page.locator(".w-board > .w-tile.soft-app").count()) {
      const app = await gripBox(".w-board > .w-tile.soft-app");
      check(
        "grip: on an app tile, a thin bar on the middle of the top edge (the corner is the app's)",
        !!app && app.offCentre <= 2 && app.top <= 1 && app.h <= 16 && app.bar > 0 && app.bar <= 6 && app.text === 0 && app.opacity > 0.3,
        JSON.stringify(app),
      );
    }
  }
  if (SHOTS) await desk.page.screenshot({ path: join(SHOTS, "board-desktop.png") });

  // ── moving tiles: each sits at a cell; a move changes that one tile and nothing else ──
  const STEP = CELL + GAP;
  const geom = () =>
    desk.page.evaluate(() => {
      const row = document.querySelector(".w-board"),
        cs = getComputedStyle(row),
        r = row.getBoundingClientRect();
      return {
        left: r.left + row.clientLeft + parseFloat(cs.paddingLeft),
        top: r.top + row.clientTop + parseFloat(cs.paddingTop) - row.scrollTop,
      };
    });
  const cellsOf = async () => {
    const g = await geom();
    return Object.fromEntries(
      (await readBoard(desk.page)).tiles.map((t) => [t.pid, `${Math.round((t.x - g.left) / STEP)},${Math.round((t.y - g.top) / STEP)}`]),
    );
  };
  const savedPanels = async () => {
    const h = await homeWs();
    return h.panels || h.data?.panels || [];
  };
  const others = (a, b, pid) => Object.keys(a).filter((k) => k !== pid && a[k] !== b[k]);
  let felt = null,
    settled = null,
    midDrag = null,
    shotDone = false;
  /** Press on `from`, move so the tile `pid` lands with its top-left on cell (c, r), look, release. */
  const dragToCell = async (from, pid, c, r) => {
    await from.scrollIntoViewIfNeeded();
    const fb = await from.boundingBox();
    const tb = await desk.page.locator(`.w-tile[data-pid="${pid}"]`).boundingBox();
    const g = await geom();
    const px = fb.x + fb.width / 2,
      py = fb.y + fb.height / 2;
    await desk.page.mouse.move(px, py);
    await desk.page.mouse.down();
    felt = await desk.page.evaluate((id) => document.querySelector(`.w-tile[data-pid="${id}"]`)?.classList.contains("pressed"), pid);
    await desk.page.mouse.move(px + (g.left + c * STEP - tb.x), py + (g.top + r * STEP - tb.y), { steps: 14 });
    midDrag = await desk.page.evaluate(() => {
      const d = document.querySelector(".w-tile.dragging"),
        foot = document.querySelector(".w-cells > .w-foot");
      const cells = document.querySelectorAll(".w-cells > .w-cell");
      const shown = [...cells].filter((n) => {
        const b = n.getBoundingClientRect();
        return b.width > 10 && b.height > 10 && getComputedStyle(n).borderTopStyle === "dashed";
      }).length;
      return {
        follows: !!d && getComputedStyle(d).transform !== "none",
        cells: cells.length,
        freeShown: shown,
        foot: foot ? (foot.classList.contains("ok") ? "ok" : foot.classList.contains("no") ? "no" : "") : "",
        footVisible: !!foot && getComputedStyle(foot).display !== "none" && foot.getBoundingClientRect().width > 10,
      };
    });
    if (SHOTS && !shotDone) {
      shotDone = true;
      await desk.page.screenshot({ path: join(SHOTS, "board-dragging.png") });
    }
    await desk.page.mouse.up();
    // Let go: the tile is seen settling into its place (it used to jump there).
    settled = await desk.page.evaluate(async (id) => {
      for (let i = 0; i < 40; i++) {
        const n = document.querySelector(`.w-tile[data-pid="${id}"]`);
        if (n && n.getAnimations().some((a) => !a.animationName)) return true;
        await new Promise((r) => setTimeout(r, 20));
      }
      return false;
    }, pid);
    await desk.page.waitForTimeout(900);
  };
  const gripOf = (pid) => desk.page.locator(`.w-tile[data-pid="${pid}"] > .wgrip`);
  st = await readBoard(desk.page);
  check("desktop: the first tile is reachable (not cut off above the stage)", st.tiles[0].y >= 0, `y=${Math.round(st.tiles[0].y)}`);
  const cols = dl.cols;
  let was = await cellsOf();

  // Tag every mounted widget app: a move must not tear any of them down (a relaunch refetches its data).
  await desk.page.evaluate(() => {
    for (const f of document.querySelectorAll(".w-tile .app-frame")) f.dataset.keep = "1";
  });
  const framesKept = () =>
    desk.page.evaluate(() => {
      const all = [...document.querySelectorAll(".w-tile .app-frame")];
      return { all: all.length, kept: all.filter((f) => f.dataset.keep === "1").length };
    });
  const framesAtStart = (await framesKept()).all;
  // 1. A lens tile by its grip to a free cell on a row under everything.
  const g0 = await geom();
  const freeRow = Math.max(...st.tiles.map((t) => Math.round((t.y + t.h + GAP - g0.top) / STEP))); // first row under every tile
  await dragToCell(gripOf("w-b-clock"), "w-b-clock", 1, freeRow);
  let now = await cellsOf();
  check(
    "drag: while held, the grid of cells shows",
    midDrag.cells >= cols && midDrag.freeShown > 0,
    `${midDrag.cells} cells, ${midDrag.freeShown} drawn as free`,
  );
  check("drag: while held, the tile follows the pointer", midDrag.follows);
  check(
    "a pressed tile answers the press at once, and a released one settles into its place",
    felt === true && settled === true,
    JSON.stringify({ felt, settled }),
  );
  check("drag: a free place shows green", midDrag.footVisible && midDrag.foot === "ok", midDrag.foot);
  check(
    "drag: the tile lands on the cell it was dropped on",
    now["w-b-clock"] === `1,${freeRow}`,
    `${was["w-b-clock"]} → ${now["w-b-clock"]} (wanted 1,${freeRow})`,
  );
  check("drag: no other tile moved", others(was, now, "w-b-clock").length === 0, others(was, now, "w-b-clock").join(","));
  let sp = await savedPanels();
  check(
    "drag: the place is saved (and every tile is pinned)",
    sp.every((p) => p.at && Number.isInteger(p.at.c)) && sp.find((p) => p.id === "w-b-clock")?.at.r === freeRow,
  );

  let phoneSizes = expectSizes;
  if (!QUICK) {
    // 2. Onto a place another tile occupies: shown red, and nothing changes.
    was = now;
    const [oc, or] = was["w-b-count"].split(",").map(Number);
    await dragToCell(gripOf("w-b-clock"), "w-b-clock", oc, or);
    now = await cellsOf();
    check("drag: an occupied place shows red", midDrag.foot === "no", midDrag.foot);
    check("drag: dropping on an occupied place changes nothing", JSON.stringify(now) === JSON.stringify(was));

    // 3. An APP tile by its grip to a free cell.
    const appPid = Object.keys(was).find((p) => p.startsWith("w-b-app"));
    if (appPid) {
      await dragToCell(gripOf(appPid), appPid, 0, freeRow + 3); // column 0: fits whatever the board's width
      now = await cellsOf();
      check("drag: an app tile can be moved by its grip", now[appPid] === `0,${freeRow + 3}`, `${was[appPid]} → ${now[appPid]}`);
      check("drag: moving an app tile moved nothing else", others(was, now, appPid).length === 0, others(was, now, appPid).join(","));
      check(
        "drag: the moved app tile still shows its app",
        (await desk.page.locator(`.w-tile[data-pid="${appPid}"] .app-frame`).count()) === 1,
      );
      was = now;
    }

    await desk.page.waitForTimeout(1500); // let the saved places echo back from the server
    const fk = await framesKept();
    check(
      "drag: no widget app was reloaded by the moves",
      fk.all === framesAtStart && fk.kept === framesAtStart,
      `${fk.kept}/${framesAtStart} app frames survived`,
    );

    // 4. A lens tile grabbed by its BODY (no grip).
    await dragToCell(desk.page.locator('.w-tile[data-pid="w-b-clock"] .s-val'), "w-b-clock", 0, freeRow + 1);
    now = await cellsOf();
    check("drag: a lens tile can be moved by its body", now["w-b-clock"] === `0,${freeRow + 1}`, now["w-b-clock"]);
    was = now;

    // 5. A plain click on a grip moves nothing.
    await gripOf("w-b-clock").click();
    await desk.page.waitForTimeout(500);
    check("drag: a click without a drag changes nothing", JSON.stringify(await cellsOf()) === JSON.stringify(was));

    // 6. A move the master asks for ("put the default lens below the clock") arrives as a wish on the panel;
    //    the shell resolves it on the real grid: directly under the target, nothing else moves, wish cleared.
    //    (The clock sits on the lowest row, so the cells under it are free.)
    sp = await savedPanels();
    await post("/shell/commit", {
      ops: [
        {
          kind: "patch",
          id: home.id,
          patch: { panels: sp.map((p) => (p.id === "w-b-default" ? { ...p, want: { to: "below", of: "w-b-clock" } } : p)) },
        },
      ],
    });
    await desk.page.reload({ waitUntil: "load" });
    await desk.page.locator(".w-board .w-tile").first().waitFor({ timeout: 15000 });
    await desk.page.waitForTimeout(3000);
    now = await cellsOf();
    const [kc, kr] = now["w-b-clock"].split(",").map(Number);
    check(
      "wish: 'below X' lands directly under X",
      now["w-b-default"] === `${kc},${kr + 1}`,
      `clock at ${now["w-b-clock"]}, default at ${now["w-b-default"]}`,
    );
    check("wish: nothing else moved", others(was, now, "w-b-default").length === 0, others(was, now, "w-b-default").join(","));
    sp = await savedPanels();
    check("wish: saved as a place and cleared", !sp.some((p) => p.want) && sp.find((p) => p.id === "w-b-default")?.at.r === kr + 1);

    // 7. Reload: every tile is where it was left.
    was = now;
    await desk.page.reload({ waitUntil: "load" });
    await desk.page.locator(".w-board .w-tile").first().waitFor({ timeout: 15000 });
    await desk.page.waitForTimeout(2500);
    check("places survive a reload", JSON.stringify(await cellsOf()) === JSON.stringify(was));
    st = await readBoard(desk.page);
    judge("desktop after moves", st, expectSizes);
    const saved = (await savedPanels()).map((p) => p.id);

    // Give one tile another size → after the shell re-renders it has the new box and still nothing overlaps.
    const kept = (await homeWs()).panels || [];
    const resized = saved.map((id) => kept.find((p) => p.id === id)).map((p) => (p.id === "w-b-count" ? { ...p, size: "wide" } : p));
    await post("/shell/commit", { ops: [{ kind: "patch", id: home.id, patch: { panels: resized } }] });
    await desk.page.reload({ waitUntil: "load" });
    await desk.page.locator(".w-board .w-tile").first().waitFor({ timeout: 15000 });
    await desk.page.waitForTimeout(2500);
    st = await readBoard(desk.page);
    phoneSizes = { ...expectSizes, "w-b-count": "wide" };
    judge("desktop after resize", st, phoneSizes);
  }
  // An app that was installed, or got a new version, starts its OWN tiles again and no other tile (issue #212):
  // the whole stage used to be drawn again, which started every tile's app again.
  if (widgetApps.length > 1) {
    const [changed, other] = widgetApps;
    const tag = () =>
      desk.page.evaluate(() => {
        for (const f of document.querySelectorAll(".w-tile .app-frame")) f.dataset.before = "1";
        for (const t of document.querySelectorAll(".w-board .w-tile")) t.dataset.before = "1";
      });
    const look = (id) =>
      desk.page.evaluate((appId) => {
        const frames = (sel) => [...document.querySelectorAll(sel)].map((t) => t.querySelector(".app-frame"));
        const mine = frames(`.w-tile[data-wapp="${appId}"]`);
        const rest = frames(`.w-tile[data-wapp]:not([data-wapp="${appId}"])`);
        return {
          mine: mine.length,
          mineNew: mine.filter((f) => f && f.dataset.before !== "1").length,
          rest: rest.length,
          restKept: rest.filter((f) => f && f.dataset.before === "1").length,
          tiles: document.querySelectorAll(".w-board .w-tile").length,
          tilesKept: document.querySelectorAll('.w-board .w-tile[data-before="1"]').length,
        };
      }, id);
    await tag();
    const started = await desk.page.evaluate(async (id) => (await import("/js/stage.js")).remountTilesOf(id), changed);
    await desk.page
      .waitForFunction(
        (appId) =>
          [...document.querySelectorAll(`.w-tile[data-wapp="${appId}"]`)].every((t) =>
            t.querySelector('.app-frame:not([data-before="1"])'),
          ),
        changed,
        { timeout: 15000 },
      )
      .catch(() => {});
    await desk.page.waitForTimeout(600);
    let seen = await look(changed);
    check(
      "a new version of an app starts that app's tiles again",
      started === seen.mine && seen.mine > 0 && seen.mineNew === seen.mine,
      JSON.stringify({ started, ...seen }),
    );
    check("…and no tile of another app", seen.rest > 0 && seen.restKept === seen.rest, JSON.stringify(seen));
    check("…and no tile is drawn again: each is the element it was", seen.tiles === seen.tilesKept, JSON.stringify(seen));
    await tag();
    const none = await desk.page.evaluate(async () => (await import("/js/stage.js")).remountTilesOf("an-app-no-tile-shows"));
    await desk.page.waitForTimeout(600);
    seen = await look(other);
    check(
      "an app that no tile shows (any app just installed) starts no tile again",
      none === 0 && seen.mineNew === 0 && seen.restKept === seen.rest && seen.tiles === seen.tilesKept,
      JSON.stringify({ none, ...seen }),
    );
    const appJs = readFileSync(join(HOST_WEB, "js", "app.js"), "utf8");
    const onVersion = appJs.slice(appJs.indexOf('d.type === "version"'), appJs.indexOf('d.type === "escalated"'));
    check(
      "the shell does that when it is told of a new version, and does not draw the stage again",
      /remountTilesOf\(d\.app\)/.test(onVersion) && !/renderStageFresh/.test(onVersion),
    );
  }
  check("desktop: no page errors", desk.errs.length === 0, desk.errs.slice(0, 2).join(" | "));
  await desk.ctx.close();

  // ── phone ──
  const phone = await open({ width: 390, height: 844 });
  st = await readBoard(phone.page);
  const pl = judge("phone", st, phoneSizes);
  check("phone: board fits the screen", st.board.width <= 390 && pl.cols <= 4, `${Math.round(st.board.width)}px, ${pl.cols} cols`);
  if (SHOTS) await phone.page.screenshot({ path: join(SHOTS, "board-phone.png"), fullPage: true });
  check("phone: no page errors", phone.errs.length === 0, phone.errs.slice(0, 2).join(" | "));
  await phone.ctx.close();

  const failures = checks.filter((c) => !c.ok);
  console.log(
    JSON.stringify({ ok: failures.length === 0, sizes: Object.keys(WIDGET_SIZES).length, widgetApps, failures, checks: checks.length }),
  );
  cleanup();
  process.exit(failures.length === 0 ? 0 : 2);
} catch (e) {
  console.log(
    JSON.stringify({
      ok: false,
      error: String(e).split("\n")[0],
      ...(e && e.code ? { code: e.code } : {}), // no_board: the skin's page has no board (skin-builder.mjs decides on it)
      failures: checks.filter((c) => !c.ok),
      checks: checks.length,
    }),
  );
  cleanup();
  process.exit(1);
}
