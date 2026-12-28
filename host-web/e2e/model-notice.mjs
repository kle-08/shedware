// The notice that no model is set up (issue #141), in a real browser: shown when the shell starts, with what to do;
// closed by the owner, it is back when a message cannot be answered; gone by itself once a model is there; with an
// API provider it opens Settings on the keys. The `claude` program is a stand-in whose sign-in the test switches:
// no model is called. Throwaway orchestrator + temp DB.   node host-web/e2e/model-notice.mjs [screenshot folder]
import { ISO_ENV } from "./iso.mjs";
import { launchBrowser } from "./browser.mjs";
import { spawn } from "node:child_process";
import { fileURLToPath } from "node:url";
import { chmodSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const HOST_WEB = fileURLToPath(new URL("..", import.meta.url));
const ORCH = fileURLToPath(new URL("../../orchestrator", import.meta.url));
const NODE = process.execPath.replace(/\/bin\/node$/, "");
const WEB_PORT = 8923,
  ORCH_PORT = 8924;
const DIR = mkdtempSync(join(tmpdir(), "pai-model-notice-"));
const SHOTS = process.argv[2] || "";
const signIn = (on) => writeFileSync(join(DIR, "status"), JSON.stringify({ loggedIn: on }));
signIn(false);
writeFileSync(
  join(DIR, "claude"),
  `#!/bin/sh
if [ "$1" = auth ]; then cat "${DIR}/status"; exit 0; fi
echo '{"type":"result","is_error":true,"result":"Not logged in"}'; exit 1
`,
);
chmodSync(join(DIR, "claude"), 0o755);

let pass = 0,
  total = 0;
const ok = (c, m, extra = "") => {
  total++;
  if (c) pass++;
  console.log(`${c ? "ok  " : "FAIL"}  ${m}${c || !extra ? "" : "  — " + extra}`);
};
const ready = (p, words) =>
  new Promise((res, rej) => {
    const timer = setTimeout(() => rej(new Error("timeout: " + words)), 10000);
    p.stdout.on("data", (d) => d.toString().includes(words) && (clearTimeout(timer), res()));
  });

let orch, web, browser;
try {
  const env = { ...process.env, ...ISO_ENV, PORT: String(ORCH_PORT), PAI_DB: join(DIR, "t.db"), PAI_DEVICE_PUB: join(DIR, "device.pub") };
  delete env.PAI_LLM_PROVIDER;
  orch = spawn(`${NODE}/bin/node`, ["run.mjs"], { cwd: ORCH, env: { ...env, PATH: `${DIR}:${NODE}/bin:${process.env.PATH}` } });
  orch.stderr.on("data", () => {});
  await ready(orch, "orchestrator on");
  web = spawn("node", ["serve.mjs", String(WEB_PORT)], { cwd: HOST_WEB, env: { ...process.env, PAI_WEB_DIR: ISO_ENV.PAI_WEB_DIR } });
  await ready(web, "serving at");
  browser = await launchBrowser();
  const ctx = await browser.newContext({ viewport: { width: 1280, height: 800 } });
  await ctx.addInitScript((u) => localStorage.setItem("orchUrl", u), `http://localhost:${ORCH_PORT}`);
  const page = await ctx.newPage();
  const errors = [];
  page.on("pageerror", (e) => errors.push(e.message));
  await page.goto(`http://localhost:${WEB_PORT}`, { waitUntil: "load" });
  const notice = page.locator(".model-notice");
  const gone = () =>
    notice.waitFor({ state: "detached", timeout: 13000 }).then(
      () => true,
      () => false,
    );
  await notice.waitFor({ timeout: 15000 });
  const text = await notice.innerText();
  ok(/no AI model yet/.test(text) && /claude auth login/.test(text), "a start with no model says so, with the command to run", text);
  if (SHOTS) await page.screenshot({ path: join(SHOTS, "notice.png") });
  await page.setViewportSize({ width: 390, height: 780 });
  const box = await notice.boundingBox();
  ok(box.x >= 0 && box.x + box.width <= 390 && box.y >= 0, "it fits a phone's screen", JSON.stringify(box));
  if (SHOTS) await page.screenshot({ path: join(SHOTS, "notice-phone.png") });
  await page.setViewportSize({ width: 1280, height: 800 });

  await notice.locator(".model-notice-x").click();
  ok(await gone(), "the owner can close it");
  await page.evaluate(async () => (await import("/js/chat.js")).onSay("hello"));
  await notice.waitFor({ timeout: 5000 }).catch(() => {});
  const chat = await page.evaluate(() => document.body.innerText);
  ok((await notice.count()) === 1, "a message that cannot be answered brings it back");
  ok(/The OS has no model|the OS has no model/.test(chat), "and the assistant's answer says why");

  signIn(true);
  await notice.locator(".set-btn", { hasText: "Check again" }).click();
  ok(await gone(), "Check again, once signed in, takes it away");
  signIn(false);
  await page.reload({ waitUntil: "load" });
  await notice.waitFor({ timeout: 15000 });
  signIn(true);
  ok(await gone(), "it goes by itself too, with nothing pressed");
  await page.reload({ waitUntil: "load" });
  await page.locator(".rail .wsitem").first().waitFor({ timeout: 15000 });
  await page.waitForTimeout(1500);
  ok((await notice.count()) === 0, "a start with a model shows nothing");

  writeFileSync(join(ISO_ENV.PAI_KEY_DIR, "providers.json"), JSON.stringify({ os: { provider: "anthropic" } }));
  await page.reload({ waitUntil: "load" });
  await notice.waitFor({ timeout: 15000 });
  await notice.getByRole("button", { name: "Add the key" }).click();
  await page.locator('.settings-pane[data-pane="keys"]:not([hidden])').waitFor({ timeout: 4000 });
  ok((await page.locator('.vault-row[data-key="ANTHROPIC"]').count()) === 1, "an API provider with no key: Settings opens on its key");
  await page.keyboard.press("Escape");
  await notice.locator(".model-notice-x").click();
  await page.locator(".rail-settings").click();
  ok(await page.locator('.settings-pane[data-pane="mem"]:not([hidden])').isVisible(), "the Settings button still opens the first page");
  ok(!errors.length, "no page errors", errors.join(" | "));
} catch (e) {
  ok(false, "exception", String(e.stack || e).slice(0, 400));
} finally {
  await browser?.close();
  orch?.kill();
  web?.kill();
  rmSync(DIR, { recursive: true, force: true });
}
console.log(`\n${pass}/${total} checks passed`);
process.exit(pass === total ? 0 : 1);
