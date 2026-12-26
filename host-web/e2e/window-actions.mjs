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
    B = "gate-list"; // a home tile app of the fixtures, opened here as a window
  for (const id of [A, B]) {
    await page.evaluate(async (appId) => {
      const { openApp } = await import("/js/share-dnd.js");
      await openApp(await (await fetch(`/apps/${appId}/manifest.json`)).json());
    }, id);
    await page
      .locator(`.pane.app-pane`)
      .nth(id === A ? 0 : 1)
      .waitFor({ timeout: 10000 });
  }
  await page.waitForTimeout(800);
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
        told: openWindows(),
      };
    });
  let s = await state();
  ok(s.wins[A]?.open && s.wins[B]?.open, "two app windows are open", JSON.stringify(s.wins));
  ok(
    s.told.length === 2 && s.told.every((w) => w.workspace) && s.told.filter((w) => w.front).length === 1,
    "the shell tells the assistant its open windows, which is in front, and their workspace",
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

  await act("focus", B);
  await page.waitForTimeout(300);
  ok((await state()).front === B, "focus brings a window to the front");

  await act("tile");
  await page.waitForTimeout(300);
  ok((await state()).tile, "tile lays the windows side by side");
  await act("untile");
  await page.waitForTimeout(300);
  ok(!(await state()).tile, "untile frees them again");

  await act("move", A, "desk");
  await page.waitForTimeout(500);
  s = await state();
  ok(
    s.wins[A].open && !s.wins[A].shown && s.told.find((w) => w.id === A)?.workspace === "Desk",
    "move sends a window to another workspace, by its name",
    JSON.stringify(s.told),
  );
  await act("move", A, "Nowhere");
  await page.waitForTimeout(300);
  ok((await state()).told.find((w) => w.id === A)?.workspace === "Desk", "a workspace that does not exist moves nothing");

  // "others" and "all" are the windows of the workspace on screen: A, in Desk, is left alone.
  await act("close", "others");
  await page.waitForTimeout(600);
  s = await state();
  ok(
    s.wins[B]?.open && s.wins[A]?.open,
    "close others keeps the window in front, and a window in another workspace",
    JSON.stringify(s.wins),
  );
  await act("close", "all");
  await page.waitForTimeout(800);
  s = await state();
  ok(!s.wins[B] && s.wins[A]?.open, "close all closes the windows of the workspace on screen", JSON.stringify(s.wins));
  await act("close", A);
  await page.waitForTimeout(800);
  ok(!(await state()).wins[A], "close by app id closes a window wherever it is");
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
