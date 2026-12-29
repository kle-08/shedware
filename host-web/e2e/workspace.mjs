// Workspaces in a real browser: every workspace is a full space (drawn with the home layout, its own widget
// board); an app window belongs to the workspace it was opened in — hidden, not closed, elsewhere; opening an
// app that lives in another workspace goes there; dragging a title bar onto a workspace in the rail moves the
// window; and all of it survives a reload. Throwaway orchestrator + temp DB; the two apps it opens are the box's
// own fixture apps (a fresh clone has none installed, and a box never borrows the machine's).
import { ISO_ENV } from "./iso.mjs";
import { installFixtureWidgets, FIXTURE_APP, FIXTURE_WIDGETS } from "./fixture-widgets.mjs";
import { chromium } from "playwright";
import { spawn } from "node:child_process";
import { fileURLToPath } from "node:url";
import { mkdtempSync, rmSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const HOST_WEB = fileURLToPath(new URL("..", import.meta.url));
const ORCH = fileURLToPath(new URL("../../orchestrator", import.meta.url));
const JCO = process.execPath.replace(/\/bin\/node$/, "");
const WEB_PORT = 8815,
  ORCH_PORT = 8816;
const DIR = mkdtempSync(join(tmpdir(), "pai-ws-"));
const skinPath = process.argv[2] && !process.argv[2].startsWith("--") ? process.argv[2] : "";

const orch = spawn(`${JCO}/bin/node`, ["run.mjs"], {
  cwd: ORCH,
  env: {
    ...process.env,
    ...ISO_ENV,
    PORT: String(ORCH_PORT),
    PAI_DB: join(DIR, "t.db"),
    PAI_SKIN_STATE: DIR,
    PAI_ACTIVITY_LOG: join(DIR, "activity.log"),
    PAI_NO_SERVICES: "1",
    PAI_DEVICE_PUB: join(DIR, "device.pub"),
    PATH: `${JCO}/bin:${process.env.PATH}`,
  },
});
orch.stderr.on("data", () => {});
await new Promise((res, rej) => {
  const t = setTimeout(() => rej(new Error("orch timeout")), 8000);
  orch.stdout.on("data", (d) => d.toString().includes("orchestrator on") && (clearTimeout(t), res()));
});
await installFixtureWidgets();
const web = spawn("node", ["serve.mjs", String(WEB_PORT)], { cwd: HOST_WEB, env: { ...process.env, PAI_WEB_DIR: ISO_ENV.PAI_WEB_DIR } });
await new Promise((res, rej) => {
  const t = setTimeout(() => rej(new Error("web timeout")), 5000);
  web.stdout.on("data", (d) => d.toString().includes("serving at") && (clearTimeout(t), res()));
});

const results = [],
  errors = [];
const check = (n, c, e = "") => {
  results.push(!!c);
  console.log(`${c ? "ok  " : "FAIL"}  ${n}${e ? "  — " + e : ""}`);
};
const browser = await chromium.launch({ channel: "chrome", headless: true });
const ctx = await browser.newContext({ viewport: { width: 1300, height: 800 } });
await ctx.addInitScript((u) => {
  try {
    localStorage.setItem("orchUrl", u);
  } catch {}
}, `http://localhost:${ORCH_PORT}`);
if (skinPath) {
  // Run under a built skin: register + activate it the way an applied skin is (source cached locally).
  await ctx.addInitScript(
    (src) => {
      try {
        if (!localStorage.getItem("skin.active")) {
          localStorage.setItem(
            "skin.versions",
            JSON.stringify([{ id: "skin-under-test", label: "t", url: "x", status: "good", origin: "master" }]),
          );
          localStorage.setItem("skin.src.skin-under-test", src);
          localStorage.setItem("skin.active", JSON.stringify("skin-under-test"));
          localStorage.setItem("pai-skin-rail-collapsed", "0"); /* a skin that folds its rail: start open, the drag needs the names */
        }
      } catch {}
    },
    readFileSync(skinPath, "utf8"),
  );
}
// Every frame the page draws, note which app windows are on screen and where: a window that stands open for
// a moment while the shell loads is seen here, and by nothing that looks only once loading is over.
await ctx.addInitScript(() => {
  const shown = (window.__shown = {});
  const look = () => {
    for (const p of document.querySelectorAll("#windows .app-pane")) {
      if (!p.getClientRects().length || getComputedStyle(p).opacity === "0") continue; // hidden, or kept unseen
      const id = (p.querySelector(".tag")?.textContent || "").replace("app · ", "");
      const r = p.getBoundingClientRect();
      (shown[id] ||= []).push(`${Math.round(r.left)},${Math.round(r.top)},${Math.round(r.width)},${Math.round(r.height)}`);
    }
    requestAnimationFrame(look);
  };
  requestAnimationFrame(look);
});
const page = await ctx.newPage();
page.on("pageerror", (e) => errors.push("pageerror: " + e.message));
/** Where each app window was drawn since the page loaded: app id -> the different boxes it had, in order. */
const shownSinceLoad = () =>
  page.evaluate(() => Object.fromEntries(Object.entries(window.__shown).map(([id, boxes]) => [id, [...new Set(boxes)]])));

const pane = (id) => page.locator(`#windows .app-pane:has(.tag:text-is("app · ${id}"))`);
const goWs = async (name) => {
  await page.locator("#rail .wsitem", { hasText: name }).first().click();
  await page.waitForFunction((n) => document.querySelector("#ws-name")?.textContent === n, name, { timeout: 6000 });
  await page.waitForTimeout(400);
};
const wsName = () => page.locator("#ws-name").innerText();
const mark = (id, v) =>
  pane(id)
    .locator("iframe.app-frame")
    .first()
    .evaluate((f, x) => {
      f.__mark = x;
    }, v);
const marked = (id) =>
  pane(id)
    .locator("iframe.app-frame")
    .first()
    .evaluate((f) => f.__mark || null);

try {
  await page.goto(`http://localhost:${WEB_PORT}`, { waitUntil: "load" });
  await page.locator("#rail .wsitem").nth(1).waitFor({ state: "attached", timeout: 12000 });
  await page.waitForTimeout(1200);
  const apps = await page.evaluate(async () => (await (await fetch("apps/registry.json")).json()).map((a) => a.id || a));
  const A = FIXTURE_APP.id,
    B = FIXTURE_WIDGETS[1].id;
  if (!apps.includes(A) || !apps.includes(B)) throw new Error(`the box's fixture apps are not installed (found: ${apps.join(", ")})`);
  const HOME = "Home",
    WORK = "Work";

  // Put an app widget on the home board, to prove a workspace switch does not relaunch it.
  const state = await (await fetch(`http://localhost:${ORCH_PORT}/shell/state`)).json();
  const homeWs = state.workspaces.find((w) => w.name === HOME);
  await fetch(`http://localhost:${ORCH_PORT}/shell/commit`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({
      ops: [
        {
          kind: "patch",
          id: homeWs.id,
          patch: { panels: [...(homeWs.panels || []), { id: "w-ws-test", source: { app: A }, title: "t", span: 1 }] },
        },
      ],
    }),
  });
  await page.reload({ waitUntil: "load" });
  const tileFrame = page.locator('#stage .w-tile[data-pid="w-ws-test"] iframe.app-frame');
  await tileFrame.waitFor({ timeout: 15000 });
  await tileFrame.evaluate((f) => {
    f.__mark = "w1";
  });

  await goWs(WORK);
  check(
    "a 'work' workspace is drawn as a full space (home layout + widget board)",
    (await page.locator("#stage.home").count()) === 1 && (await page.locator("#stage .w-board").count()) === 1,
  );
  if (process.env.SHOT) await page.screenshot({ path: process.env.SHOT });
  check("the home widget is not on this workspace's board", (await page.locator('#stage .w-tile[data-pid="w-ws-test"]').count()) === 0);
  await goWs(HOME);
  check(
    "coming back does not relaunch the home widget",
    (await tileFrame.count()) === 1 && (await tileFrame.evaluate((f) => f.__mark || null)) === "w1" && (await tileFrame.isVisible()),
  );
  check("only one stage is live", (await page.locator("#stage").count()) === 1 && (await page.locator("#stagewrap > main").count()) === 2);
  // The assistant switching workspace (a shell-change from the server) takes the same path.
  const shellEnt = await (
    await fetch(`http://localhost:${ORCH_PORT}/shell/query`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ filter: { type: "shell", limit: 1 } }),
    })
  ).json();
  const sid = shellEnt.items?.[0]?.id;
  const flip = async (name) => {
    await fetch(`http://localhost:${ORCH_PORT}/shell/commit`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ ops: [{ kind: "patch", id: sid, patch: { active: name } }] }),
    });
    await page.waitForFunction((n) => document.querySelector("#ws-name")?.textContent === n, name, { timeout: 6000 }).catch(() => {});
    await page.waitForTimeout(300);
  };
  await flip(WORK);
  await flip(HOME);
  check(
    "a switch that comes from the server does not relaunch it either",
    (await wsName()) === HOME && (await tileFrame.evaluate((f) => f.__mark || null)) === "w1",
    `sid=${sid} ws=${await wsName()}`,
  );

  // A memory saved (from chat or from Settings) is not something the home shows: no widget is relaunched. It
  // used to be announced as "data changed" with no type, which redraws the home and restarts every widget.
  const mem = await (
    await fetch(`http://localhost:${ORCH_PORT}/memory`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ ops: [{ op: "add", text: "The owner prefers short answers", topic: "preferences" }] }),
    })
  ).json();
  await page.waitForTimeout(900);
  check(
    "saving a memory does not relaunch the home widget",
    mem.sum?.added === 1 && (await tileFrame.count()) === 1 && (await tileFrame.evaluate((f) => f.__mark || null)) === "w1",
    JSON.stringify(mem.sum),
  );

  await page.evaluate((id) => window.__openAppById(id), A);
  await pane(A).locator("iframe.app-frame").first().waitFor({ timeout: 15000 });
  await mark(A, "a1");
  check("an app opens in the workspace on screen", await pane(A).isVisible());
  await goWs(WORK);
  check(
    "its window is hidden in another workspace, not closed",
    (await pane(A).count()) === 1 && !(await pane(A).isVisible()) && (await marked(A)) === "a1",
  );
  await page.evaluate((id) => window.__openAppById(id), B);
  await pane(B).locator("iframe.app-frame").first().waitFor({ timeout: 15000 });
  await mark(B, "b1");
  check("a second app opened here belongs here", (await pane(B).isVisible()) && !(await pane(A).isVisible()));
  await goWs(HOME);
  check(
    "back home: its own window is shown again, never reloaded; the other space's is hidden",
    (await pane(A).isVisible()) && !(await pane(B).isVisible()) && (await marked(A)) === "a1",
  );

  // Opening an app that already lives in another workspace goes there.
  await page.evaluate((id) => window.__openAppById(id), B);
  await page.waitForFunction((n) => document.querySelector("#ws-name")?.textContent === n, WORK, { timeout: 6000 }).catch(() => {});
  await page.waitForTimeout(400);
  check(
    "opening an app that lives elsewhere switches to its workspace",
    (await wsName()) === WORK &&
      (await pane(B).isVisible()) &&
      (await marked(B)) === "b1" &&
      (await page.locator("#windows .app-pane").count()) === 2,
  );

  // Minimized apps sit in THIS workspace's dock only.
  await pane(B).locator(".pane-ctrl .icon-btn").first().click();
  check("a minimized app shows in its own workspace's dock", (await page.locator("#running-dock .run-chip").count()) === 1);
  await goWs(HOME);
  check("…and not in another workspace's dock", (await page.locator("#running-dock .run-chip").count()) === 0);

  // Drag A's title bar onto "Work" in the rail → it moves there.
  const head = await pane(A).locator(".pane-head .ttl").boundingBox();
  const target = await page.locator("#rail .wsitem", { hasText: WORK }).first().boundingBox();
  await page.mouse.move(head.x + 10, head.y + head.height / 2);
  await page.mouse.down();
  await page.mouse.move(head.x - 60, head.y + 40, { steps: 6 });
  await page.mouse.move(target.x + target.width / 2, target.y + target.height / 2, { steps: 10 });
  check("the workspace under a dragged window lights up", (await page.locator("#rail .wsitem.ws-drop").count()) === 1);
  await page.mouse.up();
  await page.waitForTimeout(400);
  check(
    "dropping a window on a workspace moves it out of this one",
    !(await pane(A).isVisible()) && (await page.locator("#rail .wsitem.ws-drop").count()) === 0 && (await wsName()) === HOME,
  );
  await goWs(WORK);
  check("…into that one, still running", (await pane(A).isVisible()) && (await marked(A)) === "a1");
  const geo = await pane(A).boundingBox();
  check("the moved window is back where it was dragged from, on screen", geo.x >= 0 && geo.x + 60 < 1300 && geo.y >= 0);

  // Survives a reload.
  await page.reload({ waitUntil: "load" });
  await page.locator("#rail .wsitem").nth(1).waitFor({ state: "attached", timeout: 12000 });
  await pane(A).locator("iframe.app-frame").first().waitFor({ timeout: 15000 });
  await page.waitForTimeout(1500);
  check(
    "after a reload the workspace on screen has its windows back",
    (await wsName()) === WORK && (await pane(A).isVisible()) && (await page.locator("#running-dock .run-chip").count()) === 1,
  );
  // …and while the shell loaded, each window was only ever where it had been left (issue #211): the minimized
  // one never stood open, and the open one was never at the default place first.
  {
    const seen = await shownSinceLoad();
    const box = await pane(A).boundingBox();
    const want = [box.x, box.y, box.width, box.height].map(Math.round).join(",");
    check("a window that was minimized is never drawn open while the shell loads", !seen[B], JSON.stringify(seen[B] || []));
    check(
      "…and once its app has started it is hidden like any minimized window",
      (await page.locator("#windows .app-pane.unseen").count()) === 0 &&
        (await pane(B).evaluate((p) => getComputedStyle(p).display)) === "none",
    );
    check(
      "a window that was open comes back at its place at once, not at the default place first",
      (seen[A] || []).join(" | ") === want,
      JSON.stringify({ seen: seen[A], want }),
    );
    // The app that loaded while its window was minimized runs: its chip brings it back, drawn.
    await page.locator("#running-dock .run-chip").first().click();
    await page.waitForTimeout(500);
    const drawn = await pane(B)
      .locator("iframe.app-frame")
      .first()
      .evaluate((f) => {
        const r = f.getBoundingClientRect();
        return r.width > 100 && r.height > 100;
      })
      .catch(() => false);
    const text = await page
      .frames()
      .filter((f) => f !== page.mainFrame())
      .reduce(
        async (acc, f) =>
          (await acc) +
          (await f
            .locator("body")
            .innerText({ timeout: 500 })
            .catch(() => "")),
        Promise.resolve(""),
      );
    check("…and its chip in the dock brings it back, with its app running", (await pane(B).isVisible()) && drawn && text.trim().length > 0);
    await pane(B).locator(".pane-ctrl .icon-btn").first().click();
    await page.waitForTimeout(400);
  }
  await goWs(HOME);
  check(
    "…and the other workspace has none of them",
    !(await pane(A).isVisible()) &&
      (await page.locator("#running-dock .run-chip").count()) === 0 &&
      (await page.locator("#windows .app-pane:visible").count()) === 0,
  );
  // A reload in a workspace that has no window: the windows of the other one are never drawn here.
  await page.reload({ waitUntil: "load" });
  await page.locator("#rail .wsitem").nth(1).waitFor({ state: "attached", timeout: 12000 });
  await page.waitForFunction(() => document.querySelectorAll("#windows .app-pane iframe.app-frame").length === 2, null, { timeout: 15000 });
  await page.waitForTimeout(800);
  {
    const seen = await shownSinceLoad();
    check(
      "a window that lives in another workspace is never drawn while the shell loads",
      (await wsName()) === HOME && !Object.keys(seen).length,
      JSON.stringify(seen),
    );
  }

  // ---- create / rename / delete from the rail ----
  const names = () => page.evaluate(() => [...document.querySelectorAll("#rail .wsitem .wname")].map((n) => n.textContent.trim()));
  const post = async (b) =>
    (
      await fetch(`http://localhost:${ORCH_PORT}/workspace`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify(b),
      })
    ).json();
  const menuOn = async (name) => {
    await page.locator("#rail .wsitem", { hasText: name }).first().click({ button: "right" });
    await page.locator(".ctx-menu").waitFor({ timeout: 4000 });
  };
  await page.locator("#rail .rail-add").click();
  await page.locator(".ask-input").fill("Dự án");
  await page.locator('.confirm-box [data-act="confirm"]').click();
  await page.waitForFunction(() => document.querySelector("#ws-name")?.textContent === "Dự án", null, { timeout: 6000 }).catch(() => {});
  await page.waitForTimeout(500);
  check(
    "'+' creates a workspace and goes to it, drawn as a full space",
    (await names()).includes("Dự án") &&
      (await wsName()) === "Dự án" &&
      (await page.locator("#stage .w-board").count()) === 1 &&
      (await page.locator("#windows .app-pane:visible").count()) === 0,
    JSON.stringify(await names()),
  );
  const dup = await post({ op: "new", name: "Dự án" });
  check("a second workspace with the same name is refused", !dup.ok, JSON.stringify(dup));
  await menuOn("Dự án");
  await page.locator(".ctx-item").first().click();
  await page.locator(".ask-input").fill("Dự án A");
  await page.locator('.confirm-box [data-act="confirm"]').click();
  await page.waitForFunction(() => document.querySelector("#ws-name")?.textContent === "Dự án A", null, { timeout: 6000 }).catch(() => {});
  check(
    "right-click → rename renames it and it stays the one on screen",
    (await names()).includes("Dự án A") && !(await names()).includes("Dự án") && (await wsName()) === "Dự án A",
    JSON.stringify(await names()),
  );
  // Delete the workspace that holds the two apps: they move to the one on screen instead of vanishing.
  await menuOn(WORK);
  await page.locator(".ctx-item.danger").click();
  await page.locator(".confirm-box").waitFor({ timeout: 4000 });
  check("delete asks first, naming the workspace", (await page.locator(".confirm-box").innerText()).includes(WORK));
  await page.locator('.confirm-box [data-act="confirm"]').click();
  await page
    .waitForFunction((n) => ![...document.querySelectorAll("#rail .wsitem .wname")].some((x) => x.textContent.trim() === n), WORK, {
      timeout: 6000,
    })
    .catch(() => {});
  await page.waitForTimeout(600);
  check(
    "the workspace is gone; the app that was open in it moved here, still running",
    !(await names()).includes(WORK) &&
      (await wsName()) === "Dự án A" &&
      (await pane(A).isVisible()) &&
      (await page.locator("#running-dock .run-chip").count()) === 1,
  );
  await post({ op: "delete", name: HOME });
  const last = await post({ op: "delete", name: "Dự án A" });
  check("the last workspace cannot be deleted", !last.ok && (await names()).length >= 1, JSON.stringify(last));
  // AUDIT.md B24 — a window closed while its app is still loading leaves no frame behind.
  {
    const framesNow = () => page.locator("iframe.app-frame").count();
    const settled = await framesNow();
    await page.evaluate((id) => {
      const old = [...document.querySelectorAll("#windows .app-pane")].find((p) => p.querySelector(".tag")?.textContent === "app · " + id);
      old?.querySelector(".pane-ctrl .icon-btn:last-child")?.click(); // close the open one first
    }, A);
    await page.waitForTimeout(300);
    const before = await framesNow();
    // Every app launch adds one "message" listener to the page and its destroy() removes it: count both, so
    // a launch that is never destroyed shows as one listener left over (a view app's frame sits inside the
    // closed window, so counting frames alone would not see it).
    await page.evaluate(() => {
      window.__msg = 0;
      const add = window.addEventListener.bind(window),
        rm = window.removeEventListener.bind(window);
      window.addEventListener = (t, ...r) => (t === "message" && window.__msg++, add(t, ...r));
      window.removeEventListener = (t, ...r) => (t === "message" && window.__msg--, rm(t, ...r));
    });
    await page.evaluate((id) => void window.__openAppById(id), A); // starts loading…
    // …and is closed the moment its window exists (the app itself is still being fetched and started).
    await page.waitForFunction(
      (id) => {
        const p = [...document.querySelectorAll("#windows .app-pane")].find((x) => x.querySelector(".tag")?.textContent === "app · " + id);
        if (!p) return false;
        p.querySelector(".pane-ctrl .icon-btn:last-child").click();
        return true;
      },
      A,
      { timeout: 5000, polling: "raf" },
    );
    await page.waitForTimeout(2500); // long enough for the launch to finish
    const left = await page.evaluate(() => window.__msg);
    check(
      "closing a window while its app loads leaves no app running behind (no frame, no listener)",
      (await framesNow()) === before && left === 0,
      `frames ${before} → ${await framesNow()}, listeners left ${left}`,
    );
    check("…and the window is gone", (await pane(A).count()) === 0);
  }
  check("no page errors", errors.length === 0, errors.join(" | "));
} catch (e) {
  check("exception", false, String(e).split("\n")[0]);
} finally {
  await browser.close();
  web.kill();
  orch.kill();
  rmSync(DIR, { recursive: true, force: true });
}
const pass = results.filter(Boolean).length;
console.log(`\n${pass}/${results.length} checks passed`);
process.exit(pass === results.length ? 0 : 1);
