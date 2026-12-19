// Load the new shell in a real browser against a test orchestrator; assert it
// renders without JS errors and screenshot it.
import { ISO_ENV } from "./iso.mjs";
import { chromium } from "playwright";
import { spawn } from "node:child_process";
import { fileURLToPath } from "node:url";
import { rmSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";

const HOST_WEB = fileURLToPath(new URL("..", import.meta.url));
const ORCH = fileURLToPath(new URL("../../orchestrator", import.meta.url));
// The node that runs this script (its prefix also holds jco) — never a path from one machine.
const JCO = process.execPath.replace(/\/bin\/node$/, "");
const WEB_PORT = 8786,
  ORCH_PORT = 8899,
  DB = "/tmp/pai-shell-smoke.db";
const out = join(homedir(), "Pictures", "Screenshots", "shell-smoke.png");
rmSync(DB, { force: true });

const orch = spawn(`${JCO}/bin/node`, ["run.mjs"], {
  cwd: ORCH,
  env: {
    ...process.env,
    ...ISO_ENV,
    PORT: String(ORCH_PORT),
    PAI_DB: DB,
    PAI_NO_SERVICES: "1",
    PAI_DEVICE_PUB: "/tmp/pai-shell-smoke.pub",
    PATH: `${JCO}/bin:${process.env.PATH}`,
  },
});
orch.stderr.on("data", (d) => process.stderr.write("[orch] " + d));
await new Promise((res, rej) => {
  const t = setTimeout(() => rej(new Error("orch timeout")), 8000);
  orch.stdout.on("data", (d) => d.toString().includes("orchestrator on") && (clearTimeout(t), res()));
});

const web = spawn("node", ["serve.mjs", String(WEB_PORT)], { cwd: HOST_WEB });
await new Promise((res, rej) => {
  const t = setTimeout(() => rej(new Error("web timeout")), 5000);
  web.stdout.on("data", (d) => d.toString().includes("serving at") && (clearTimeout(t), res()));
});

const errors = [];
const browser = await chromium.launch({ channel: "chrome", headless: true });
const ctx = await browser.newContext({ viewport: { width: 1100, height: 720 } });
await ctx.addInitScript((u) => {
  try {
    localStorage.setItem("orchUrl", u);
  } catch {}
}, `http://localhost:${ORCH_PORT}`);
const page = await ctx.newPage();
page.on("pageerror", (e) => errors.push("pageerror: " + e.message));
page.on("console", (m) => m.type() === "error" && errors.push("console: " + m.text()));

const results = [];
const check = (n, c, e = "") => {
  results.push(!!c);
  console.log(`${c ? "ok  " : "FAIL"}  ${n}${e ? "  — " + e : ""}`);
};
try {
  await page.goto(`http://localhost:${WEB_PORT}`, { waitUntil: "load" });
  await page.locator(".rail .wsitem").first().waitFor({ timeout: 8000 });
  const wsCount = await page.locator(".rail .wsitem").count();
  check("rail has workspaces", wsCount >= 2, `${wsCount}`);
  check("home shows hero", await page.locator("#stage.home .hero .greet").isVisible());
  // Home board seeds blank by design (panels: []) — the master pins widgets on demand;
  // assert the home stage itself rendered, not a widget count.
  check("home stage renders", await page.locator("#stage.home").isVisible());
  check("Máy chat panel present", await page.locator("#say-input").isVisible());
  // switch to the work workspace
  await page.locator(".rail .wsitem", { hasText: "Việc" }).click();
  await page.waitForTimeout(300);
  check(
    "a second workspace renders as a full space (home layout + board)",
    (await page.locator("#stage.home").isVisible()) && (await page.locator("#stage .w-board").count()) === 1,
  );
  await page.locator(".rail .wsitem").first().click();
  await page.waitForTimeout(200);

  // theme-by-chat: a custom palette must actually apply to the CSS vars
  await page.fill("#say-input", "đổi theme: nền chính #111313, card #191B1D, viền #292B30, nhấn #414247, chữ trắng");
  await page.locator(".may-compose .snd").click();
  let themed = false;
  try {
    await page.waitForFunction(
      () => getComputedStyle(document.documentElement).getPropertyValue("--bg").trim().toLowerCase() === "#111313",
      { timeout: 35000 },
    );
    themed = true;
  } catch {}
  check("theme-by-chat applies custom palette (--bg)", themed);

  // the master composes a free CSS gradient (not just a preset) and it applies
  await page.fill("#say-input", "đổi nền thành gradient tím than chuyển sang xanh đậm cho nghệ");
  await page.locator(".may-compose .snd").click();
  let grad = false;
  try {
    await page.waitForFunction(
      () => {
        const w = getComputedStyle(document.documentElement).getPropertyValue("--wallpaper");
        return /-gradient\(/.test(w) && !w.includes("76,154,255"); // a gradient, and not the aurora preset
      },
      { timeout: 35000 },
    );
    grad = true;
  } catch {}
  check("master composes a free custom gradient (not a preset)", grad);
  // open an installed app as a tile
  await page.fill("#say-input", "mở app đi chợ");
  await page.locator(".may-compose .snd").click();
  let opened = false;
  try {
    await page.locator(".app-pane").waitFor({ timeout: 30000 });
    await page.waitForTimeout(1500);
    opened = (await page.locator(".app-pane .pane-body *").count()) > 0;
  } catch {}
  check("open app in a tile (renders content)", opened);
  await page.screenshot({ path: out });
  console.log("screenshot:", out);

  // chat history persists across reload (utterance entities)
  await page.reload({ waitUntil: "load" });
  await page.locator(".may-thread .turn").first().waitFor({ timeout: 8000 });
  const userTurns = await page.locator(".may-thread .turn.user").count();
  check("chat history restored after reload", userTurns >= 1, `${userTurns} user turns`);
  // The chat panel docked to the bottom (Settings → Configurations) must leave the stage on screen, even with
  // a size remembered from the side panel (an older record kept the side panel's full height as "height").
  await page.evaluate(() => localStorage.setItem("pai-may-size", JSON.stringify({ w: 420, h: 700 })));
  await page.locator(".rail-settings").click();
  await page.locator(".settings-tab").nth(1).click();
  await page.locator('.seg[data-setting="dock"] .seg-opt[data-value="bottom"]').click();
  await page.locator('.settings-box [data-act="apply"]').click();
  await page.waitForTimeout(3000);
  await page.locator(".rail .wsitem").first().waitFor({ timeout: 12000 });
  await page.waitForTimeout(1500);
  const dock = await page.evaluate(() => ({
    cls: document.querySelector("#os").className,
    may: Math.round(document.querySelector("#may").getBoundingClientRect().height),
    stage: Math.round(document.querySelector("#stagewrap").getBoundingClientRect().height),
  }));
  check(
    "chat docked to the bottom leaves the stage visible",
    dock.cls.includes("dock-bottom") && dock.stage >= 200 && dock.may <= 400,
    JSON.stringify(dock),
  );
  // …and the other way round: a width remembered far too wide must not squeeze the stage out when docked right.
  await page.evaluate(() => {
    localStorage.setItem("pai-may-size", JSON.stringify({ w: 5000, h: 700 }));
    localStorage.setItem("pai-may-size2", JSON.stringify({ w: 5000, h: 0 }));
  });
  await page.locator(".rail-settings").click();
  await page.locator(".settings-tab").nth(1).click();
  await page.locator('.seg[data-setting="dock"] .seg-opt[data-value="right"]').click();
  await page.locator('.settings-box [data-act="apply"]').click();
  await page.waitForTimeout(3000);
  await page.locator(".rail .wsitem").first().waitFor({ timeout: 12000 });
  await page.waitForTimeout(1500);
  const side = await page.evaluate(() => ({
    cls: document.querySelector("#os").className,
    may: Math.round(document.querySelector("#may").getBoundingClientRect().width),
    stage: Math.round(document.querySelector("#stagewrap").getBoundingClientRect().width),
    win: innerWidth,
  }));
  check(
    "chat docked right never takes more than 70% of the window",
    side.cls.includes("dock-right") && side.may <= side.win * 0.7 + 1 && side.stage >= 100,
    JSON.stringify(side),
  );
  // The chat panel floats over the stage: showing, hiding or widening it never changes the stage's width (so
  // the widget board never re-flows because of the chat); only the app-window layer keeps clear of it.
  const geo = () =>
    page.evaluate(() => {
      const r = (q) => document.querySelector(q).getBoundingClientRect();
      const m = r("#may"),
        s = r("#stagewrap"),
        w = r("#windows");
      return {
        stage: Math.round(s.width),
        stageRight: Math.round(s.right),
        may: Math.round(m.width),
        mayLeft: Math.round(m.left),
        winRight: Math.round(w.right),
        win: innerWidth,
      };
    });
  const shown = await geo();
  check("stage runs under the chat panel", shown.stageRight > shown.mayLeft + 50 && shown.may > 100, JSON.stringify(shown));
  check("app windows stay clear of the chat panel", shown.winRight <= shown.mayLeft + 1, JSON.stringify(shown));
  await page.evaluate(() => {
    const m = document.querySelector("#may");
    m.style.width = "520px";
  });
  await page.waitForTimeout(400);
  const wide = await geo();
  check(
    "widening the chat does not change the stage",
    wide.stage === shown.stage && wide.may !== shown.may && wide.winRight <= wide.mayLeft + 1,
    JSON.stringify(wide),
  );
  await page.locator("#may-hide").click();
  await page.waitForTimeout(400);
  const hidden = await geo();
  check(
    "hiding the chat does not change the stage",
    hidden.stage === shown.stage && hidden.winRight === hidden.stageRight,
    JSON.stringify(hidden),
  );
  check("no JS errors", errors.length === 0, errors.join(" | "));
} catch (e) {
  check("exception", false, String(e).split("\n")[0] + " | errs: " + errors.join(" | "));
} finally {
  await browser.close();
  web.kill();
  orch.kill();
  rmSync(DB, { force: true });
  rmSync("/tmp/pai-shell-smoke.pub", { force: true });
}
const failed = results.filter((r) => !r).length;
console.log(`\n${results.length - failed}/${results.length} checks passed`);
process.exit(failed ? 1 : 0);
