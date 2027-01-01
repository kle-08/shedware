// The first time a fresh OS is opened it takes the browser's language (the first one it speaks, else English)
// and region (time zone, country, currency) — once. A Vietnamese browser in Ho Chi Minh City gets the OS in
// Vietnamese with VN / VND / Asia/Ho_Chi_Minh; opening it again changes nothing; a language picked by a setting
// (a test box's PAI_FIRST_LANG) is never replaced by the browser's. Needs Chrome.
//   node host-web/e2e/first-open.mjs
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
const WEB_PORT = 8831,
  ORCH_PORT = 8832;
const DIR = mkdtempSync(join(tmpdir(), "pai-first-open-"));
const orchUrl = `http://localhost:${ORCH_PORT}`;

let pass = 0,
  fail = 0;
const ok = (c, m, extra = "") => {
  console.log(`${c ? "ok  " : "FAIL"}  ${m}${c || !extra ? "" : "  — " + extra}`);
  c ? pass++ : fail++;
};

// A fresh install with no language setting: exactly what someone who downloads the OS gets.
const startOrch = (firstLang) => {
  const p = spawn(`${JCO}/bin/node`, ["run.mjs"], {
    cwd: ORCH,
    env: {
      ...process.env,
      ...ISO_ENV,
      PAI_FIRST_LANG: firstLang,
      PORT: String(ORCH_PORT),
      PAI_DB: join(DIR, `t-${firstLang || "none"}.db`),
      PAI_SKIN_STATE: DIR,
      PAI_ACTIVITY_LOG: join(DIR, "activity.log"),
      PAI_NO_SERVICES: "1",
      PAI_DEVICE_PUB: join(DIR, "device.pub"),
      PATH: `${JCO}/bin:${process.env.PATH}`,
    },
  });
  p.stderr.on("data", () => {});
  return new Promise((res, rej) => {
    const t = setTimeout(() => rej(new Error("orch timeout")), 8000);
    p.stdout.on("data", (d) => d.toString().includes("orchestrator on") && (clearTimeout(t), res(p)));
  });
};
const settings = async () => (await (await fetch(orchUrl + "/shell/state")).json()).settings || {};

const web = spawn("node", ["serve.mjs", String(WEB_PORT)], { cwd: HOST_WEB });
await new Promise((res, rej) => {
  const t = setTimeout(() => rej(new Error("web timeout")), 5000);
  web.stdout.on("data", (d) => d.toString().includes("serving at") && (clearTimeout(t), res()));
});
const browser = await chromium.launch({ channel: "chrome", headless: true });
const open = async (locale, timezoneId) => {
  const ctx = await browser.newContext({ viewport: { width: 1300, height: 820 }, locale, timezoneId });
  await ctx.addInitScript((u) => {
    try {
      localStorage.setItem("orchUrl", u);
    } catch {}
  }, orchUrl);
  const page = await ctx.newPage();
  await page.goto(`http://localhost:${WEB_PORT}`, { waitUntil: "load" });
  await page.locator(".rail .wsitem").first().waitFor({ timeout: 15000 });
  await page.waitForTimeout(2500); // the first-open patch, and the reload when the language changed
  await page.locator(".rail .wsitem").first().waitFor({ timeout: 15000 });
  return { ctx, page };
};

let orch;
try {
  orch = await startOrch("");
  ok((await settings()).langFrom === "default", "a fresh install has a language nobody chose yet");
  const a = await open("vi-VN", "Asia/Ho_Chi_Minh");
  const s1 = await settings();
  // A new install starts in the dark mode, where the built-in look and its picture are at their best (issue #142).
  ok(
    s1.theme === "dark" && !(await a.page.evaluate(() => document.querySelector("#os").classList.contains("light"))),
    "a fresh install starts in the dark mode, and the page shows it",
    String(s1.theme),
  );
  // …and shows the picture that comes with the code, with the greeting readable on it (the picture is dark).
  const wall = await a.page.evaluate(async () => {
    const wp = getComputedStyle(document.documentElement).getPropertyValue("--wallpaper");
    const url = (wp.match(/url\("([^"]+)"\)/) || [])[1] || "";
    const img = new Image();
    const loaded = url
      ? await new Promise((res) => ((img.onload = () => res(img.naturalWidth > 0)), (img.onerror = () => res(false)), (img.src = url)))
      : false;
    const greet = document.querySelector(".stage.home .hero .greet");
    const rgb = greet ? (getComputedStyle(greet).color.match(/\d+/g) || []).slice(0, 3).map(Number) : [];
    return { url, loaded, painted: getComputedStyle(document.querySelector(".stage.home")).backgroundImage.includes("wallpaper.jpg"), rgb };
  });
  ok(
    s1.background === "shedware" && wall.loaded && wall.painted && wall.rgb.length === 3 && wall.rgb.every((c) => c > 200),
    "a fresh install shows the picture that comes with the code, and the greeting on it is light",
    JSON.stringify({ bg: s1.background, ...wall }),
  );
  ok(
    s1.lang === "vi" && s1.langFrom === "browser",
    "a Vietnamese browser turns it to Vietnamese",
    JSON.stringify({ lang: s1.lang, from: s1.langFrom }),
  );
  ok(
    s1.region?.country === "VN" && s1.region?.currency === "VND" && /^Asia\/(Ho_Chi_Minh|Saigon)$/.test(s1.region?.timeZone || ""), // Chrome may give the older name
    "the region comes from the browser",
    JSON.stringify(s1.region),
  );
  ok((await a.page.locator("#say-input").getAttribute("placeholder"))?.includes("máy"), "the shell is drawn in Vietnamese after it");
  await a.ctx.close();
  // A second visit, from an English browser elsewhere: nothing is replaced (the first open was the only one).
  const b = await open("en-US", "America/New_York");
  const s2 = await settings();
  ok(
    s2.lang === "vi" && s2.region?.country === "VN",
    "a later visit from another browser changes nothing",
    JSON.stringify({ lang: s2.lang, c: s2.region?.country }),
  );
  await b.ctx.close();
  orch.kill();

  // A language picked by a setting (a test box) is the owner's choice, not the browser's.
  orch = await startOrch("en");
  const c = await open("vi-VN", "Asia/Ho_Chi_Minh");
  const s3 = await settings();
  ok(
    s3.lang === "en" && s3.langFrom === "setting",
    "PAI_FIRST_LANG wins over the browser's language",
    JSON.stringify({ lang: s3.lang, from: s3.langFrom }),
  );
  ok(s3.region?.country === "VN", "…and the region still comes from the browser");
  await c.ctx.close();
} catch (e) {
  ok(false, "exception", String(e).split("\n")[0]);
} finally {
  await browser.close();
  orch?.kill();
  web.kill();
  rmSync(DIR, { recursive: true, force: true });
}
console.log(`\n${pass}/${pass + fail} checks passed`);
process.exit(fail ? 1 : 0);
