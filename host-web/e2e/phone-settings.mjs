// Settings on a phone, in a real browser. Under 640 px the rail is hidden, and the rail is where the Settings
// button lives; the top bar carries the same control there, and only there. Throwaway orchestrator + temp DB.
import { ISO_ENV } from "./iso.mjs";
import { chromium } from "playwright";
import { spawn } from "node:child_process";
import { fileURLToPath } from "node:url";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const HOST_WEB = fileURLToPath(new URL("..", import.meta.url));
const ORCH = fileURLToPath(new URL("../../orchestrator", import.meta.url));
const JCO = process.execPath.replace(/\/bin\/node$/, "");
const WEB_PORT = 8871,
  ORCH_PORT = 8872;
const DIR = mkdtempSync(join(tmpdir(), "pai-phone-"));

const orch = spawn(`${JCO}/bin/node`, ["run.mjs"], {
  cwd: ORCH,
  env: {
    ...process.env,
    ...ISO_ENV,
    PORT: String(ORCH_PORT),
    PAI_DB: join(DIR, "t.db"),
    PAI_SKIN_STATE: DIR,
    PAI_ACTIVITY_LOG: join(DIR, "activity.log"),
    PAI_DEVICE_PUB: join(DIR, "device.pub"),
    PATH: `${JCO}/bin:${process.env.PATH}`,
  },
});
orch.stderr.on("data", () => {});
await new Promise((res, rej) => {
  const t = setTimeout(() => rej(new Error("orch timeout")), 8000);
  orch.stdout.on("data", (d) => d.toString().includes("orchestrator on") && (clearTimeout(t), res()));
});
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
const open = async (width, height) => {
  const ctx = await browser.newContext({ viewport: { width, height } });
  await ctx.addInitScript((u) => {
    try {
      localStorage.setItem("orchUrl", u);
    } catch {}
  }, `http://localhost:${ORCH_PORT}`);
  const page = await ctx.newPage();
  page.on("pageerror", (e) => errors.push("pageerror: " + e.message));
  await page.goto(`http://localhost:${WEB_PORT}`, { waitUntil: "load" });
  await page.locator("#rail .rail-settings").waitFor({ state: "attached", timeout: 12000 });
  await page.waitForTimeout(800);
  return { ctx, page };
};
const shown = (page, sel) =>
  page.evaluate((s) => {
    const n = document.querySelector(s);
    if (!n) return false;
    const r = n.getBoundingClientRect();
    return getComputedStyle(n).display !== "none" && r.width > 0 && r.height > 0 && r.right <= window.innerWidth + 0.5 && r.left >= 0;
  }, sel);

try {
  // ── a phone ──
  const phone = await open(390, 780);
  check("390 px wide is phone mode", await phone.page.evaluate(() => document.querySelector("#os").classList.contains("phone")));
  check("the rail, and the Settings button in it, is not on screen", !(await shown(phone.page, "#rail .rail-settings")));
  check("the top bar shows a Settings button, inside the screen", await shown(phone.page, "#settings-btn"));
  check(
    "it is named for a screen reader in the OS language",
    (await phone.page.locator("#settings-btn").getAttribute("aria-label")) === "Settings",
    String(await phone.page.locator("#settings-btn").getAttribute("aria-label")),
  );
  for (const id of ["#notif-btn", "#apps-btn", "#files-btn"]) check(`${id} still fits beside it`, await shown(phone.page, id));
  await phone.page.locator("#settings-btn").click();
  await phone.page.locator(".settings-box").waitFor({ state: "visible", timeout: 5000 });
  check("a tap opens Settings", (await phone.page.locator(".settings-box .settings-tab").count()) >= 5);
  await phone.page.locator('.settings-box .settings-tab[data-tab="cfg"]').click();
  await phone.page.waitForTimeout(500);
  check("the language choice can be reached", (await phone.page.locator(".settings-box [data-region]").count()) > 0);
  await phone.page.locator(".settings-box .settings-close").click();
  check("and it closes", (await phone.page.locator(".settings-box").count()) === 0);
  await phone.ctx.close();

  // ── a desktop: one Settings button, the rail's ──
  const desk = await open(1300, 800);
  check("on a desktop the rail's Settings button is on screen", await shown(desk.page, "#rail .rail-settings"));
  check("…and the top bar shows no second one", !(await shown(desk.page, "#settings-btn")));
  await desk.ctx.close();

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
