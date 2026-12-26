// The assistant's manage_windows, done by the shell (host-web/js/windows.js windowAction, issue #135): close,
// minimise, restore, maximise and back, bring to the front, move to a workspace, tile and untile; "all" and
// "others"; and the list of open windows the shell sends with every message. Throwaway orchestrator, fixture
// apps; no model.   node host-web/e2e/window-actions.mjs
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
const WEB_PORT = 8891,
  ORCH_PORT = 8892;
const ORCH_URL = `http://localhost:${ORCH_PORT}`;
const DIR = mkdtempSync(join(tmpdir(), "pai-window-actions-"));

let pass = 0,
  fail = 0;
const ok = (c, m, extra = "") => {
  console.log(`${c ? "ok  " : "FAIL"}  ${m}${c || !extra ? "" : "  — " + extra}`);
  c ? pass++ : fail++;
};
const post = async (path, body) =>
  (await fetch(ORCH_URL + path, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) })).json();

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
  await installFixtureWidgets();
  web = spawn("node", ["serve.mjs", String(WEB_PORT)], { cwd: HOST_WEB, env: { ...process.env, PAI_WEB_DIR: ISO_ENV.PAI_WEB_DIR } });
  await new Promise((res, rej) => {
    const t = setTimeout(() => rej(new Error("web timeout")), 5000);
    web.stdout.on("data", (d) => d.toString().includes("serving at") && (clearTimeout(t), res()));
  });
  // A second workspace to move a window to.
  await post("/shell/commit", { ops: [{ kind: "create", type: "workspace", data: { name: "Desk", kind: "home", panels: [] } }] });

  browser = await launchBrowser();
  const ctx = await browser.newContext({ viewport: { width: 1400, height: 860 } });
  await ctx.addInitScript((u) => {
    try {
      localStorage.setItem("orchUrl", u);
    } catch {}
  }, ORCH_URL);
  const page = await ctx.newPage();
  const errors = [];
  page.on("pageerror", (e) => errors.push(e.message));
  await page.goto(`http://localhost:${WEB_PORT}`, { waitUntil: "load" });
  await page.locator("#rail .wsitem").first().waitFor({ timeout: 15000 });
  await page.waitForTimeout(1500);
  const A = FIXTURE_APP.id,
    B = "gate-list", // home tile apps of the fixtures, opened here as windows
    C = "gate-stat";
  const openOne = (id) =>
    page.evaluate(async (appId) => {
      const { openApp } = await import("/js/share-dnd.js");
      await openApp(await (await fetch(`/apps/${appId}/manifest.json`)).json());
    }, id);
  for (const id of [A, B, C]) await openOne(id);
  await page.locator(".pane.app-pane").nth(2).waitFor({ timeout: 10000 });
  await page.waitForTimeout(800);
  // A design preview is a pane too (its id begins "__design__"): it is not the assistant's to manage.
  await page.evaluate(async () => {
    const { appWins } = await import("/js/windows.js");
    const { S } = await import("/js/state.js");
    const panel = document.createElement("section");
    panel.className = "pane app-pane design-stand-in";
    document.querySelector("#windows").append(panel);
    const ws = S.workspaces.find((w) => w.name === S.shell.active)?.id;
    appWins.set("__design__dsg_test", {
      id: "__design__dsg_test",
      manifest: { id: "__design__dsg_test", name: {} },
      panel,
      ws,
      recent: [],
    });
  });
  // As the assistant's answer arrives: through the same handler.
  const act = (op, app_id, workspace) =>
    page.evaluate(
      async (r) => {
        const { handleResult } = await import("/js/chat.js");
        await handleResult(r);
      },
      { tool: "manage_windows", status: "windows", op, app_id, workspace },
    );
  const state = () =>
    page.evaluate(async () => {
      const { appWins, openWindows } = await import("/js/windows.js");
      const { S } = await import("/js/state.js");
      const one = (w) => ({
        open: !w.closed && w.panel.isConnected,
        minimized: !!w.minimized,
        maximized: w.panel.classList.contains("maximized"),
        shown: w.panel.isConnected && getComputedStyle(w.panel).display !== "none",
      });
      return {
        wins: Object.fromEntries([...appWins.entries()].map(([id, w]) => [id, one(w)])),
        front: S.focusedId,
        tile: !!S.tileMode,
        active: S.shell.active,
        told: openWindows(),
        lines: [...document.querySelectorAll("#may-thread .turn")].map((n) => n.textContent).slice(-1)[0] || "",
      };
    });
  const DESIGN = "__design__dsg_test";
  let s = await state();
  ok(s.wins[A]?.open && s.wins[B]?.open && s.wins[C]?.open, "three app windows are open", JSON.stringify(s.wins));
  ok(
    s.told.length === 3 &&
      s.told.every((w) => w.workspace) &&
      s.told.filter((w) => w.front).length === 1 &&
      !s.told.some((w) => w.id === DESIGN),
    "the shell tells the assistant its app windows (not the design preview), which is in front, and their workspace",
    JSON.stringify(s.told),
  );

  await act("minimize", A);
  await page.waitForTimeout(500);
  s = await state();
  ok(
    s.wins[A].minimized && !s.wins[A].shown && s.told.find((w) => w.id === A)?.minimized,
    "minimize puts a window in the dock",
    JSON.stringify(s.wins[A]),
  );
  await act("restore", A);
  await page.waitForTimeout(500);
  s = await state();
  ok(
    !s.wins[A].minimized && s.wins[A].shown && s.front === A,
    "restore brings it back, in front",
    JSON.stringify({ a: s.wins[A], front: s.front }),
  );

  await act("maximize", B);
  await page.waitForTimeout(400);
  s = await state();
  ok(s.wins[B].maximized && s.told.find((w) => w.id === B)?.maximized, "maximize fills the screen with a window");
  await act("maximize", B);
  await page.waitForTimeout(300);
  ok((await state()).wins[B].maximized, "…and asked again it stays so (not toggled back)");
  await act("unmaximize", B);
  await page.waitForTimeout(400);
  ok(!(await state()).wins[B].maximized, "unmaximize gives it back its size");
  await act("unmaximize", B);
  await page.waitForTimeout(300);
  ok(!(await state()).wins[B].maximized, "…and asked again it stays so");

  await act("focus", B);
  await page.waitForTimeout(300);
  ok((await state()).front === B, "focus brings a window to the front");

  await act("tile");
  await page.waitForTimeout(300);
  ok((await state()).tile, "tile lays the windows side by side");
  await act("tile");
  await page.waitForTimeout(300);
  ok((await state()).tile, "…and asked again they stay so");
  await act("untile");
  await page.waitForTimeout(300);
  ok(!(await state()).tile, "untile frees them again");
  await act("untile");
  await page.waitForTimeout(300);
  ok(!(await state()).tile, "…and asked again they stay free");

  // A window in another workspace.
  const home = s.active;
  await act("move", A, "desk");
  await page.waitForTimeout(500);
  s = await state();
  ok(
    s.wins[A].open && !s.wins[A].shown && s.told.find((w) => w.id === A)?.workspace === "Desk",
    "move sends a window to another workspace, by its name",
    JSON.stringify(s.told),
  );
  await act("move", A, "Nowhere");
  await page.waitForTimeout(400);
  s = await state();
  ok(
    s.told.find((w) => w.id === A)?.workspace === "Desk" && /no window to do that/.test(s.lines),
    "a workspace that does not exist moves nothing, and the chat says so",
    s.lines,
  );
  await act("minimize", A);
  await page.waitForTimeout(300);
  await act("restore", A);
  await page.waitForTimeout(700);
  s = await state();
  ok(
    s.active === "Desk" && s.wins[A].shown && s.front === A,
    "restoring a window in another workspace brings that workspace on screen, with the window in front",
    JSON.stringify({ active: s.active, a: s.wins[A], front: s.front }),
  );
  await page.evaluate(async (n) => (await import("/js/app.js")).switchWs(n), home);
  await page.waitForTimeout(600);
  await act("focus", B);
  await page.waitForTimeout(300);

  // "others" and "all" are the app windows of the workspace on screen: A (in Desk) and the design preview stay.
  s = await state();
  ok(s.active === home && s.front === B, "back home, with B in front", JSON.stringify({ active: s.active, front: s.front }));
  await act("close", "others");
  await page.waitForTimeout(700);
  s = await state();
  ok(
    s.wins[B]?.open && !s.wins[C] && s.wins[A]?.open && s.wins[DESIGN]?.open,
    "close others closes the other app windows here, and keeps the one in front, one in another workspace and the design preview",
    JSON.stringify(s.wins),
  );
  await act("minimize", "all");
  await page.waitForTimeout(500);
  s = await state();
  ok(
    s.wins[B].minimized && !s.wins[DESIGN].minimized && s.wins[DESIGN].shown,
    "minimize all leaves the design preview where it is",
    JSON.stringify(s.wins),
  );
  await act("close", "all");
  await page.waitForTimeout(800);
  s = await state();
  ok(
    !s.wins[B] && s.wins[A]?.open && s.wins[DESIGN]?.open,
    "close all closes the app windows of the workspace on screen, never the design preview",
    JSON.stringify(s.wins),
  );
  await act("close", A);
  await page.waitForTimeout(800);
  ok(!(await state()).wins[A], "close by app id closes a window wherever it is");
  await act("close", C);
  await page.waitForTimeout(300);
  ok(/no window to do that/.test((await state()).lines), "a window that is not open here: nothing is done, and the chat says so");

  // The whole way round: the message the shell sends carries its windows, and the answer is acted on.
  await openOne(B);
  await page.locator(".pane.app-pane:not(.design-stand-in)").first().waitFor({ timeout: 10000 });
  await page.waitForTimeout(600);
  let sent = null;
  await page.route("**/say", async (route) => {
    sent = JSON.parse(route.request().postData() || "{}");
    await route.fulfill({
      status: 200,
      contentType: "application/json",
      headers: { "access-control-allow-origin": `http://localhost:${WEB_PORT}`, "access-control-allow-credentials": "true" },
      body: JSON.stringify({
        reply: "Cleared.",
        actions: [],
        results: [{ tool: "manage_windows", status: "windows", op: "minimize", app_id: "all" }],
      }),
    });
  });
  await page.evaluate(async () => (await import("/js/chat.js")).onSay("clear my screen"));
  await page.waitForTimeout(800);
  s = await state();
  ok(
    Array.isArray(sent?.windows) && sent.windows.length === 1 && sent.windows[0].id === B && !sent.windows.some((w) => w.id === DESIGN),
    "a message carries the device's app windows",
    JSON.stringify(sent?.windows),
  );
  ok(s.wins[B]?.minimized, "…and the answer is done on this screen", JSON.stringify(s.wins[B]));
  await page.unroute("**/say");
  // On a phone an app fills the screen: no tiling or maximising there (no button would undo it), and a window
  // asked for is not left under the chat.
  {
    const pctx = await browser.newContext({ viewport: { width: 390, height: 780 }, hasTouch: true, isMobile: true });
    await pctx.addInitScript((u) => {
      try {
        localStorage.setItem("orchUrl", u);
      } catch {}
    }, ORCH_URL);
    const pp = await pctx.newPage();
    pp.on("pageerror", (e) => errors.push("phone: " + e.message));
    await pp.goto(`http://localhost:${WEB_PORT}`, { waitUntil: "load" });
    await pp.locator("#rail .wsitem").first().waitFor({ state: "attached", timeout: 15000 });
    await pp.waitForTimeout(1500);
    await pp.evaluate(async (appId) => {
      const { openApp } = await import("/js/share-dnd.js");
      await openApp(await (await fetch(`/apps/${appId}/manifest.json`)).json());
    }, A);
    await pp.locator(".pane.app-pane").first().waitFor({ timeout: 10000 });
    const pact = (op, app_id) =>
      pp.evaluate(async (r) => (await import("/js/chat.js")).handleResult(r), { tool: "manage_windows", status: "windows", op, app_id });
    const pstate = () =>
      pp.evaluate(async () => {
        const { S } = await import("/js/state.js");
        const { appWins } = await import("/js/windows.js");
        const w = [...appWins.values()][0];
        return {
          tile: !!S.tileMode,
          maximized: !!w?.panel.classList.contains("maximized"),
          chatOpen: document.querySelector("#os").classList.contains("chat-open"),
          line: [...document.querySelectorAll("#may-thread .turn")].map((n) => n.textContent).slice(-1)[0] || "",
        };
      });
    await pact("tile");
    await pact("maximize", A);
    await pp.waitForTimeout(300);
    let ps = await pstate();
    ok(
      !ps.tile && !ps.maximized && /no window to do that/.test(ps.line),
      "phone: tile and maximize are not done, and the chat says so",
      JSON.stringify(ps),
    );
    await pp.evaluate(() => document.querySelector("#os").classList.add("chat-open"));
    await pact("restore", A);
    await pp.waitForTimeout(300);
    ps = await pstate();
    ok(!ps.chatOpen, "phone: a window asked for is not left under the chat", JSON.stringify(ps));
    await pctx.close();
  }
  ok(errors.length === 0, "no page errors", errors.join(" | "));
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
