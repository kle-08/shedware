// Settings on a phone, in a real browser. Under 640 px the rail is hidden, and the rail is where the Settings
// button lives; the top bar carries the same control there, and only there. Also: on a touch screen no text field
// has text under 16px, in the shell or in an app, because iOS Safari zooms the page on focus when one does.
// Throwaway orchestrator + temp DB.
import { ISO_ENV } from "./iso.mjs";
import { installFixtureWidgets, FIXTURE_APP } from "./fixture-widgets.mjs";
import { chromium } from "playwright";
import { spawn } from "node:child_process";
import { fileURLToPath } from "node:url";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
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
const open = async (width, height, touch = false) => {
  const ctx = await browser.newContext({ viewport: { width, height }, hasTouch: touch, isMobile: touch });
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
  // ── a full-screen app under a skin that lifts its top bar (issue #109) ──
  // The rules are the ones a real skin had: a top bar with a z-index of its own and a decoration hanging from
  // it, the work area held under it, the chat button and the messages given a low level. The app's bar, with
  // the only button that closes it, must still be on top.
  await installFixtureWidgets();
  const sk = await open(390, 780, true);
  await sk.page.addStyleTag({
    content: `#os { isolation: isolate; }
      .os-top { position: relative; z-index: 20; }
      .os-top::after { content: ""; position: absolute; left: 0; right: 0; top: 100%; height: 60px; background: #fff; z-index: 1; }
      #os #ws { z-index: 1 !important; position: relative; }
      #launcher, #files, #may-show, .toasts { z-index: 40; }`,
  });
  check(
    "with no app open the work area stays where the skin put it",
    (await sk.page.evaluate(() => getComputedStyle(document.querySelector("#ws")).zIndex)) === "1",
  );
  await sk.page.evaluate(async (appId) => {
    const { openApp } = await import("/js/share-dnd.js");
    await openApp(await (await fetch(`/apps/${appId}/manifest.json`)).json());
  }, FIXTURE_APP.id);
  await sk.page.locator(".pane.app-pane").first().waitFor({ timeout: 10000 });
  await sk.page.waitForTimeout(800);
  const onTop = (sel) =>
    sk.page.evaluate((q) => {
      const n = document.querySelector(q);
      if (!n) return "missing";
      const r = n.getBoundingClientRect();
      const hit = document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2);
      return hit && (hit === n || n.contains(hit)) ? "itself" : (hit && (hit.className || hit.id || hit.tagName)) || "nothing";
    }, sel);
  const closeBtn = ".pane.app-pane .pane-ctrl > .icon-btn:last-child";
  check(
    "under a skin with a lifted top bar, the app's close button is on top",
    (await onTop(closeBtn)) === "itself",
    await onTop(closeBtn),
  );
  check("…and so is the whole bar of the app, at the top of the screen", (await onTop(".pane.app-pane .pane-head .ttl")) === "itself");
  check("the chat button is above the app", (await onTop("#may-show")) === "itself", await onTop("#may-show"));
  await sk.page.locator("#may-show").click();
  await sk.page.waitForTimeout(400);
  check("the chat opens over the app", (await onTop("#say-input")) === "itself", await onTop("#say-input"));
  await sk.page.locator("#may-hide").click();
  await sk.page.waitForTimeout(300);
  await sk.page.evaluate(async () => (await import("/js/dom.js")).toast("Saved", "a message"));
  // A message takes no touch, so it cannot be found by asking what is under a point: for the question it is made to.
  await sk.page.addStyleTag({ content: ".toasts, .toasts > * { pointer-events: auto !important; }" });
  await sk.page.waitForTimeout(300);
  check("a message of the OS shows over the app", (await onTop(".toasts > *")) === "itself", await onTop(".toasts > *"));
  await sk.page.locator(closeBtn).click();
  await sk.page.waitForTimeout(500);
  check("the close button closes the app", (await sk.page.locator(".pane.app-pane").count()) === 0);
  await sk.ctx.close();

  // ── the on-screen keyboard (issue #102) ──
  // A real keyboard cannot be opened here: the shell is told what a phone's browser says when one is open
  // (a visible height smaller than the window), and a page scrolled the way iOS Safari scrolls it.
  const kb = await open(390, 780, true);
  const fit = (seen) => kb.page.evaluate(async (v) => (await import("/js/keyboard.js")).fitToKeyboard(v), seen);
  const tall = (sel) => kb.page.evaluate((q) => Math.round(document.querySelector(q).getBoundingClientRect().height), sel);
  check("with no keyboard the OS is as tall as the window", (await fit({ height: 780, scale: 1 })) === null && (await tall("#os")) === 780);
  await kb.page.locator("#may-show").click();
  await kb.page.waitForTimeout(300);
  check("the chat covers the screen on a phone", (await tall("#may")) === 780, String(await tall("#may")));
  await fit({ height: 440, scale: 1 });
  const top = await kb.page.evaluate(() => Math.round(document.querySelector(".os-top").getBoundingClientRect().top));
  const box = await kb.page.evaluate(() => Math.round(document.querySelector("#say-input").getBoundingClientRect().bottom));
  check(
    "with a keyboard open the OS and the chat are as tall as what can be seen",
    (await tall("#os")) === 440 && (await tall("#may")) === 440,
    `${await tall("#os")} / ${await tall("#may")}`,
  );
  check("…the top bar is still at the top and the message box is above the keyboard", top === 0 && box <= 440, `${top} / ${box}`);
  check(
    "a page zoomed with two fingers is not a keyboard: the OS keeps the window's height",
    (await fit({ height: 390, scale: 2 })) === null && (await tall("#os")) === 780,
  );
  await fit({ height: 440, scale: 1 });
  check(
    "when the keyboard closes the OS is as tall as the window again",
    (await fit({ height: 780, scale: 1 })) === null && (await tall("#os")) === 780,
  );
  // The page pushed up, as Safari leaves it after the keyboard closes: it comes back to the top by itself.
  const scrollY = () => kb.page.evaluate(() => Math.round(window.scrollY));
  await kb.page.evaluate(() => {
    const filler = document.createElement("div");
    filler.id = "filler";
    filler.style.cssText = "height:2000px;width:1px";
    document.body.append(filler);
    document.activeElement?.blur?.();
    window.scrollTo(0, 180);
  });
  const pushed = await kb.page.evaluate(() => Math.round(window.scrollY));
  await kb.page.waitForTimeout(400);
  check(
    "a page left pushed up comes back to the top with no field in use",
    (await scrollY()) === 0,
    `was ${pushed}, now ${await scrollY()}`,
  );
  // While a field is being typed in and the browser reports no smaller height, the page is left where the
  // browser put it (bringing it back would put the field under the keyboard).
  await kb.page.evaluate(() => {
    document.querySelector("#say-input").focus({ preventScroll: true });
    window.scrollTo(0, 180);
  });
  await kb.page.waitForTimeout(700);
  const whileTyping = await scrollY();
  await kb.page.evaluate(() => document.querySelector("#say-input").blur());
  await kb.page.waitForTimeout(700);
  check(
    "…and is left alone while a field is in use, until the field is left",
    whileTyping > 0 && (await scrollY()) === 0,
    `${whileTyping} then ${await scrollY()}`,
  );
  await kb.page.evaluate(() => document.querySelector("#filler").remove());
  // A full-screen app on a phone keeps to what can be seen as well, so its bar (the close button) stays on screen.
  const paneRule = await kb.page.evaluate(() => {
    const pane = document.createElement("div");
    pane.className = "pane app-pane";
    document.querySelector("#windows").append(pane);
    document.documentElement.style.setProperty("--app-h", "440px");
    const r = pane.getBoundingClientRect();
    pane.remove();
    document.documentElement.style.removeProperty("--app-h");
    return { top: Math.round(r.top), height: Math.round(r.height) };
  });
  check(
    "a full-screen app is as tall as what can be seen, from the top",
    paneRule.top === 0 && paneRule.height === 440,
    JSON.stringify(paneRule),
  );
  await kb.ctx.close();

  // ── a touch phone: no text field under 16px ──
  // Every text field in the document, shown or not: [smallest size in px, how many].
  const fieldSizes = (page) =>
    page.evaluate(() => {
      const skip = ["file", "hidden", "checkbox", "radio", "range", "color", "button", "submit"];
      const px = [...document.querySelectorAll("input, textarea, select")]
        .filter((n) => !skip.includes(n.getAttribute("type") || ""))
        .map((n) => parseFloat(getComputedStyle(n).fontSize));
      return [Math.min(...px), px.length];
    });
  const touch = await open(390, 780, true);
  check("a touch context reports a coarse pointer", await touch.page.evaluate(() => matchMedia("(pointer: coarse)").matches));
  await touch.page.locator("#may-show").click();
  const chatPx = await touch.page.evaluate(() => parseFloat(getComputedStyle(document.querySelector("#say-input")).fontSize));
  check("touch: the chat field is 16px", chatPx === 16, `${chatPx}px`);
  let [min, n] = await fieldSizes(touch.page);
  check("touch: no field of the shell is under 16px", n >= 2 && min >= 16, `${n} fields, smallest ${min}px`);
  await touch.page.evaluate(() => document.getElementById("os").classList.remove("chat-open"));
  await touch.page.locator("#settings-btn").click();
  await touch.page.locator(".settings-box").waitFor({ state: "visible", timeout: 5000 });
  for (const tab of await touch.page.locator(".settings-box .settings-tab").all()) {
    await tab.click();
    await touch.page.waitForTimeout(400);
    [min, n] = await fieldSizes(touch.page);
    const name = await tab.getAttribute("data-tab");
    check(`touch: Settings "${name}" has no field under 16px`, min >= 16, `${n} fields, smallest ${min}px`);
  }
  // An app gets its base styles from the SDK: the same rule must hold inside an app frame.
  const sdk = readFileSync(join(HOST_WEB, "js", "sdk.js"), "utf8");
  const from = sdk.indexOf("const DS_CSS = `") + "const DS_CSS = `".length;
  const dsCss = sdk.slice(from, sdk.indexOf("`;", from));
  const appHtml = `<style>${dsCss}</style><input id="a"><textarea id="b"></textarea><select id="c"></select><input id="d" style="font-size:28px">`;
  const appPage = await touch.ctx.newPage();
  await appPage.setContent(appHtml);
  const appPx = await appPage.evaluate(() =>
    ["a", "b", "c", "d"].map((i) => parseFloat(getComputedStyle(document.getElementById(i)).fontSize)),
  );
  check(
    "touch: an app's fields are 16px",
    appPx.slice(0, 3).every((v) => v === 16),
    appPx.join(","),
  );
  check("touch: an app's own larger size is kept", appPx[3] === 28, String(appPx[3]));
  await touch.ctx.close();

  // ── a desktop: one Settings button, the rail's ──
  const desk = await open(1300, 800);
  check("on a desktop the rail's Settings button is on screen", await shown(desk.page, "#rail .rail-settings"));
  check("…and the top bar shows no second one", !(await shown(desk.page, "#settings-btn")));
  const deskPx = await desk.page.evaluate(() => parseFloat(getComputedStyle(document.querySelector("#say-input")).fontSize));
  check("with a mouse the chat field keeps its own size", deskPx < 16, `${deskPx}px`);
  const deskApp = await desk.ctx.newPage();
  await deskApp.setContent(appHtml);
  const deskAppPx = await deskApp.evaluate(() => parseFloat(getComputedStyle(document.getElementById("a")).fontSize));
  check("with a mouse an app's field keeps its own size", deskAppPx < 16, `${deskAppPx}px`);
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
