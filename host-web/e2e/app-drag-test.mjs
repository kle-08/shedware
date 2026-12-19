// Dragging from one app's window into another's, for real (js/share-dnd.js): two JavaScript fixture apps are
// opened as windows; a row of the first (fixtures/apps/gate-js, a node with a `drag` attribute) is dragged with
// the mouse onto the second (fixtures/apps/gate-drop, which declares accepts = ["text"]). An app's frame cannot
// follow the pointer outside itself, so the shell carries the drag: this checks that the window that accepts
// the kind is marked while dragging, that the drop arrives in that app as an event, and that a window that
// does not accept the kind gets nothing. The chat panel takes a drop too: text lands in the message being
// written, an image becomes an attachment of it (the orchestrator's two media answers are stood in for here: the
// fixture app has no stored picture). Needs Chrome.   node host-web/e2e/app-drag-test.mjs
import { ISO_ENV } from "./iso.mjs";
import { launchBrowser } from "./browser.mjs";
import { installFixtureWidgets, FIXTURE_APP, FIXTURE_JS_APP, FIXTURE_DROP_APP } from "./fixture-widgets.mjs";
import { spawn } from "node:child_process";
import { fileURLToPath } from "node:url";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const HOST_WEB = fileURLToPath(new URL("..", import.meta.url));
const ORCH = fileURLToPath(new URL("../../orchestrator", import.meta.url));
const NODE_PREFIX = process.execPath.replace(/\/bin\/node$/, "");
const WEB_PORT = 8861,
  ORCH_PORT = 8862;
const DIR = mkdtempSync(join(tmpdir(), "pai-app-drag-"));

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
  await installFixtureWidgets({ js: true });
  web = spawn("node", ["serve.mjs", String(WEB_PORT)], { cwd: HOST_WEB, env: { ...process.env, PAI_WEB_DIR: ISO_ENV.PAI_WEB_DIR } });
  await new Promise((res, rej) => {
    const t = setTimeout(() => rej(new Error("web timeout")), 5000);
    web.stdout.on("data", (d) => d.toString().includes("serving at") && (clearTimeout(t), res()));
  });

  browser = await launchBrowser();
  // No service worker in this test: its requests would not pass through the stand-in routes below.
  const ctx = await browser.newContext({ viewport: { width: 1400, height: 820 }, serviceWorkers: "block" });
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

  // Three windows: the source, an app that accepts text, and an app that accepts nothing.
  for (const id of [FIXTURE_JS_APP.id, FIXTURE_DROP_APP.id, FIXTURE_APP.id])
    await page.evaluate(async (appId) => {
      const { openApp } = await import("/js/share-dnd.js");
      await openApp(await (await fetch(`/apps/${appId}/manifest.json`)).json());
    }, id);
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
  // New windows open on top of each other; put the three side by side so each can be reached with the mouse.
  // …and clear of the chat panel, which is a place to drop as well.
  await page.evaluate(() => {
    const room = document.querySelector("#may").getBoundingClientRect().left - 240;
    const w = Math.floor(room / 3) - 10;
    [...document.querySelectorAll("#windows .app-pane")].forEach((p, i) => {
      for (const [k, v] of Object.entries({ left: 230 + i * (w + 10) + "px", top: "90px", width: w + "px", height: "520px" }))
        p.style.setProperty(k, v, "important");
    });
  });
  const source = await frameWith(".drag", "Drag me");
  const target = await frameWith(".dropped", "Dropped: nothing");
  ok(!!source && !!target, "both apps are open as windows");
  const pane = (id) => page.locator("#windows .app-pane", { has: page.locator(".tag", { hasText: "app · " + id }) });
  const center = async (loc) => {
    const b = await loc.boundingBox();
    return { x: b.x + b.width / 2, y: b.y + b.height / 2 };
  };

  // A press anywhere inside an app brings its window to the front (it used to need the title bar: a press in
  // a frame does not reach the page around it).
  {
    const front = () =>
      page.evaluate(async () => {
        const { appWins } = await import("/js/windows.js");
        const { S } = await import("/js/state.js");
        const top = [...appWins.values()].sort((x, y) => Number(y.panel.style.zIndex) - Number(x.panel.style.zIndex))[0];
        return { focused: S.focusedId, top: top.id };
      });
    const before = await front();
    const first = await center(pane(FIXTURE_JS_APP.id).locator("iframe.app-frame"));
    await page.mouse.click(first.x, first.y + 150); // an empty place in the app, away from its controls
    await page.waitForTimeout(250);
    const after = await front();
    ok(
      before.focused !== FIXTURE_JS_APP.id && after.focused === FIXTURE_JS_APP.id && after.top === FIXTURE_JS_APP.id,
      "a press inside an app, away from its title bar, brings that window to the front",
      JSON.stringify({ before, after }),
    );
    const z = await page.evaluate(async () => (await import("/js/state.js")).S.zTop);
    await page.mouse.click(first.x, first.y + 150);
    await page.waitForTimeout(250);
    ok(
      (await page.evaluate(async () => (await import("/js/state.js")).S.zTop)) === z,
      "…and a press in the window already in front changes nothing",
    );
  }
  if (source && target) {
    const from = await center(source.locator(".drag"));
    const drag = async (to, during = async () => {}, start = from) => {
      await page.mouse.move(start.x, start.y);
      await page.mouse.down();
      await page.mouse.move(start.x + 12, start.y + 12, { steps: 3 }); // past the few pixels that tell a drag from a tap
      await page.mouse.move(to.x, to.y, { steps: 12 });
      await during();
      await page.mouse.up();
    };

    // Onto the app that accepts text.
    let marked = null;
    await drag(await center(pane(FIXTURE_DROP_APP.id)), async () => {
      marked = await page.evaluate(() => ({
        ghost: !!document.querySelector(".dnd-ghost"),
        targets: [...document.querySelectorAll("#windows .app-pane.dnd-target .tag")].map((e) => e.textContent),
        hover: [...document.querySelectorAll("#windows .app-pane.dnd-hover .tag")].map((e) => e.textContent),
      }));
    });
    ok(marked?.ghost, "while dragging, the shell draws what is being carried");
    ok(
      JSON.stringify(marked?.targets) === JSON.stringify(["app · " + FIXTURE_DROP_APP.id]),
      "only the window that accepts this kind is marked as a place to drop",
      JSON.stringify(marked?.targets),
    );
    ok(marked?.hover?.length === 1, "the window under the pointer is the one lit", JSON.stringify(marked?.hover));
    const got = await frameWith(".dropped", "Dropped: text | greeting | hello from gate-js");
    ok(!!got, "the drop reaches the other app as an event, with what the source put in it", await target.locator(".dropped").innerText());
    ok((await page.locator(".dnd-overlay").count()) === 0, "nothing of the drag is left on screen");

    // Onto an app that does not accept the kind: nothing arrives anywhere.
    const plain = await frameWith(".h", "Gate Play");
    const before = plain ? await plain.locator("body").innerText() : "";
    let second = false;
    await drag(await center(pane(FIXTURE_APP.id)), async () => {
      second = await page.evaluate(() => !!document.querySelector(".dnd-ghost"));
    });
    ok(second, "a second drag from the same app starts (the first one ended outside its frame)");
    await page.waitForTimeout(400);
    ok(!!plain && (await plain.locator("body").innerText()) === before, "a window that does not accept the kind gets nothing");
    ok((await page.locator(".dnd-overlay").count()) === 0, "…and the drag ends cleanly");

    // Onto the chat panel: text goes into the message being written, and nothing is sent.
    await page.locator("#say-input").fill("see this:");
    let chatMarked = false;
    await drag(await center(page.locator("#may-thread")), async () => {
      chatMarked = await page.evaluate(() => document.querySelector("#may").classList.contains("dnd-hover"));
    });
    ok(chatMarked, "the chat panel is offered as a place to drop text");
    const written = await page.locator("#say-input").inputValue();
    ok(written === "see this:\nhello from gate-js", "text dropped on the chat lands in the message being written", JSON.stringify(written));
    ok(
      (await page.locator("#may-thread .bubble, #may-thread .msg").count()) === 0 ||
        !(await page.locator("#may-thread").innerText()).includes("hello from gate-js"),
      "…and is not sent",
    );
    ok(!(await page.locator("#may").getAttribute("class")).includes("dnd-"), "the panel's marking is gone after the drop");

    // An image: the shell mints the address from the source's key and fetches the bytes itself.
    const PNG = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==", "base64");
    const asked = [];
    await page.route("**/app-media-url", async (route) => {
      asked.push(route.request().postDataJSON());
      await route.fulfill({
        contentType: "application/json",
        body: JSON.stringify({ ok: true, url: "/app-media/gate-js/pics/dot.png?exp=1&sig=x" }),
      });
    });
    await page.route("**/app-media/**", (route) =>
      route.fulfill({ contentType: "image/png", body: PNG, headers: { "access-control-allow-origin": "*" } }),
    );
    await drag(await center(page.locator("#may-thread")), async () => {}, await center(source.locator(".dragimg")));
    await page
      .locator("#attach-pill:not([hidden])")
      .waitFor({ timeout: 5000 })
      .catch(() => {});
    ok(
      asked.length > 0 && asked.every((b) => b.app_id === "gate-js" && b.key === "pics/dot.png"),
      "for an image the shell asks for the address itself, by the source app's own key",
      JSON.stringify(asked),
    );
    ok(
      (await page.locator("#attach-name").innerText()).includes("dot.png"),
      "the image is attached to the message being written",
      await page.locator("#attach-name").innerText(),
    );

    ok(
      (await page.locator(".dnd-overlay").count()) === 0,
      "a quick image drag leaves nothing on screen (it used to end before it had begun)",
    );

    // A press without movement is a tap, not a drag.
    await page.mouse.move(from.x, from.y);
    await page.mouse.down();
    const tapGhost = await page.locator(".dnd-ghost").count();
    await page.mouse.up();
    ok(tapGhost === 0, "a press that does not move starts no drag");
  }
  // Windows move between their states (js/motion.js): minimised into the chip and back, maximised from where
  // they were, closed by shrinking away. With motion reduced the same states are reached at once.
  {
    const p = pane(FIXTURE_APP.id);
    const state = () =>
      p.evaluate((n) => ({
        moving: n.getAnimations().length,
        minimized: n.classList.contains("minimized"),
        maximized: n.classList.contains("maximized"),
        shown: n.getClientRects().length > 0,
      }));
    // Pressed through the page: these windows were made narrow for the drags, and a title bar that narrow may
    // push its buttons out of reach of the mouse.
    const btn = (i) => ({ click: () => p.evaluate((n, k) => n.querySelectorAll(".pane-ctrl .icon-btn")[k].click(), i) });
    await btn(0).click(); // minimise
    const leaving = await state();
    await page.waitForTimeout(450);
    const left = await state();
    ok(
      leaving.moving === 1 &&
        !leaving.minimized &&
        left.minimized &&
        !left.shown &&
        (await page.locator("#running-dock .run-chip").count()) === 1,
      "a minimised window is seen going into its chip, then is hidden",
      JSON.stringify({ leaving, left }),
    );
    await page.evaluate(() => document.querySelector("#running-dock .run-chip").click());
    const coming = await state();
    await page.waitForTimeout(450);
    const back = await state();
    ok(
      coming.moving === 1 && coming.shown && back.moving === 0 && !back.minimized,
      "…and comes back out of it",
      JSON.stringify({ coming, back }),
    );
    await btn(1).click(); // maximise
    const growing = await state();
    await page.waitForTimeout(400);
    ok(
      growing.moving === 1 && growing.maximized && (await state()).moving === 0,
      "a maximised window grows from where it was",
      JSON.stringify(growing),
    );
    await btn(1).click();
    await page.waitForTimeout(400);
    await page.evaluate(async () => {
      (await import("/js/state.js")).S.shell.motion = "reduced";
      (await import("/js/motion.js")).applyMotion();
    });
    await btn(0).click();
    const still = await state();
    ok(still.moving === 0 && still.minimized, "with motion reduced a window is minimised at once, with no movement", JSON.stringify(still));
    await page.evaluate(() => document.querySelector("#running-dock .run-chip").click());
    await page.evaluate(async () => {
      (await import("/js/state.js")).S.shell.motion = "on";
      (await import("/js/motion.js")).applyMotion();
    });
    // One window is marked as the one in front; a change of workspace slides the new one in.
    const fronts = await page.evaluate(async () => {
      const { S } = await import("/js/state.js");
      return {
        marked: [...document.querySelectorAll("#windows .app-pane.front")].map((n) => n.querySelector(".tag").textContent),
        focused: S.focusedId,
      };
    });
    ok(
      fronts.marked.length === 1 && fronts.marked[0].endsWith(fronts.focused),
      "exactly one window is marked as the one in front: the focused one",
      JSON.stringify(fronts),
    );
    const slide = await page.evaluate(async () => {
      const { switchWs } = await import("/js/app.js");
      const { S } = await import("/js/state.js");
      const names = S.workspaces.map((w) => w.name);
      const other = names.find((n) => n !== S.shell.active);
      const home = S.shell.active;
      switchWs(other);
      const moving = document.querySelector("#stagewrap").getAnimations().length;
      await new Promise((r) => setTimeout(r, 400));
      const hidden = [...document.querySelectorAll("#windows .app-pane")].every((n) => !n.getClientRects().length);
      switchWs(home);
      await new Promise((r) => setTimeout(r, 400));
      return {
        moving,
        hidden,
        back: S.shell.active === home,
        shown: [...document.querySelectorAll("#windows .app-pane")].some((n) => n.getClientRects().length),
      };
    });
    ok(
      slide.moving === 1 && slide.hidden && slide.back && slide.shown,
      "a change of workspace slides the other one in; its windows stay behind and come back",
      JSON.stringify(slide),
    );
    await btn(2).click(); // close
    const closing = await p.count();
    await page.waitForTimeout(400);
    ok(closing === 1 && (await p.count()) === 0, "a closed window shrinks away, then is gone", String(closing));
  }
  // A window that is opening says so; one whose app cannot be opened says what happened and what can be done.
  {
    const seen = await page.evaluate(async () => {
      const { openApp } = await import("/js/share-dnd.js");
      const opening = openApp({ id: "no-such-app", name: { en: "Ghost", vi: "Ghost" }, version: "0.0.1" });
      const w = [...document.querySelectorAll("#windows .app-pane")].find((n) =>
        n.querySelector(".tag")?.textContent.endsWith("no-such-app"),
      );
      const loading = !!w?.querySelector(".state.state-loading");
      await opening;
      const err = w?.querySelector(".state.state-error");
      return {
        loading,
        error: !!err,
        said: err?.querySelector(".state-body")?.textContent || "",
        buttons: [...(err?.querySelectorAll(".state-acts button") || [])].map((b) => b.textContent),
      };
    });
    ok(seen.loading, "a window whose app is still loading shows that it is opening");
    ok(
      seen.error && /Ghost/.test(seen.said) && seen.buttons.join() === "Try again,Close",
      "an app that cannot be opened: the window says so, with Try again and Close",
      JSON.stringify(seen),
    );
    if (process.env.PAI_SHOT) {
      await page.waitForTimeout(500);
      await page.screenshot({ path: process.env.PAI_SHOT });
    }
    await page.evaluate(() => document.querySelector("#windows .state-error .state-acts button:last-child").click());
    await page.waitForTimeout(400);
    ok((await page.locator("#windows .state-error").count()) === 0, "…and Close closes it");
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
