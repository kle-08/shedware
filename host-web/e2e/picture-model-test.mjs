// The "Pictures" tab of the chat's model picker (js/picture-model.js): only providers that have a key in the
// vault are offered, the model's name is typed, and what is saved is what the orchestrator then reports.
// A throwaway box with a made-up key.   Needs Chrome.   node host-web/e2e/picture-model-test.mjs
import { ISO_ENV } from "./iso.mjs";
import { launchBrowser } from "./browser.mjs";
import { spawn } from "node:child_process";
import { fileURLToPath } from "node:url";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const HOST_WEB = fileURLToPath(new URL("..", import.meta.url));
const ORCH = fileURLToPath(new URL("../../orchestrator", import.meta.url));
const NODE_PREFIX = process.execPath.replace(/\/bin\/node$/, "");
const WEB_PORT = 8853,
  ORCH_PORT = 8854;
const DIR = mkdtempSync(join(tmpdir(), "pai-picture-model-"));
const VAULT = join(ISO_ENV.PAI_KEY_DIR, "secrets.json");

let pass = 0,
  fail = 0;
const ok = (c, m, extra = "") => {
  console.log(`${c ? "ok  " : "FAIL"}  ${m}${c || !extra ? "" : "  — " + extra}`);
  c ? pass++ : fail++;
};
const settings = async () => (await fetch(`http://localhost:${ORCH_PORT}/settings/pictures`)).json();

let orch, web, browser;
try {
  mkdirSync(ISO_ENV.PAI_KEY_DIR, { recursive: true });
  writeFileSync(VAULT, "{}");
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
  web = spawn("node", ["serve.mjs", String(WEB_PORT)], { cwd: HOST_WEB, env: { ...process.env, PAI_WEB_DIR: ISO_ENV.PAI_WEB_DIR } });
  await new Promise((res, rej) => {
    const t = setTimeout(() => rej(new Error("web timeout")), 5000);
    web.stdout.on("data", (d) => d.toString().includes("serving at") && (clearTimeout(t), res()));
  });
  browser = await launchBrowser();
  const ctx = await browser.newContext({ viewport: { width: 1100, height: 760 } });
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
  const open = async () => {
    await page.locator("#may-settings").click();
    await page.locator('.modal-tabs [data-tab="pictures"]').waitFor({ timeout: 6000 });
    await page.locator('.modal-tabs [data-tab="pictures"]').click();
  };
  const pane = page.locator('.modal-pane[data-pane="pictures"]');

  // No key at all: the tab says so and offers nothing to choose.
  await open();
  ok(
    (await page.locator('.modal-pane[data-pane="chat"]').isHidden()) && (await pane.isVisible()),
    "the model picker has a second tab, for pictures",
  );
  ok(
    /GEMINI/.test(await pane.innerText()) && (await pane.locator("select, input").count()) === 0,
    "without a key the tab says which keys to add, and offers no choice",
    await pane.innerText(),
  );
  await page.locator(".modal-ov .modal-btn.ghost").click();

  // A key for one provider: only that one is offered; a typed model is saved.
  writeFileSync(VAULT, JSON.stringify({ GEMINI: "not-a-real-key" }));
  await open();
  const provider = pane.locator('select[data-pick="picture-provider"]');
  const model = pane.locator('input[data-pick="picture-model"]');
  await model.waitFor({ timeout: 6000 });
  const offered = await provider.locator("option").allInnerTexts();
  ok(offered.join() === "Gemini", "only a provider that has a key in the vault is offered", offered.join());
  ok((await model.inputValue()) === (await settings()).model, "the model in use is shown, to be typed over", await model.inputValue());
  ok(!/\$|usd|budget/i.test(await pane.innerText()), "no price, spend or budget is shown", await pane.innerText());
  await model.fill("a-model-typed-by-hand");
  await page.locator(".modal-ov .modal-btn:not(.ghost)").click();
  await page.waitForFunction(() => !document.querySelector(".modal-ov"), null, { timeout: 6000 }).catch(() => {});
  const kept = await settings();
  ok(
    kept.provider === "gemini" && kept.model === "a-model-typed-by-hand",
    "a model name typed by hand is what the orchestrator now uses",
    JSON.stringify({ provider: kept.provider, model: kept.model }),
  );

  // Both providers: the other can be chosen, with a model of its own.
  writeFileSync(VAULT, JSON.stringify({ GEMINI: "not-a-real-key", OPENAI: "sk-not-a-real-key" }));
  await open();
  await model.waitFor({ timeout: 6000 });
  ok(
    (await provider.locator("option").allInnerTexts()).join() === "Gemini,OpenAI" && (await model.inputValue()) === "a-model-typed-by-hand",
    "with two keys both providers are offered, and the saved model is shown",
  );
  await provider.selectOption("openai");
  const openaiDefault = await model.inputValue();
  await model.fill("another-model");
  await page.locator(".modal-ov .modal-btn:not(.ghost)").click();
  await page.waitForFunction(() => !document.querySelector(".modal-ov"), null, { timeout: 6000 }).catch(() => {});
  const after = await settings();
  ok(
    openaiDefault !== "a-model-typed-by-hand" &&
      after.provider === "openai" &&
      after.model === "another-model" &&
      after.providers.find((p) => p.id === "gemini").model === "a-model-typed-by-hand",
    "choosing the other provider shows its own model, and saving keeps each provider's model",
    JSON.stringify({ openaiDefault, provider: after.provider, model: after.model }),
  );
  ok(!JSON.stringify(after).includes("not-a-real-key"), "what the page is given holds no key");
  ok(errors.length === 0, "no JavaScript error in the shell", errors.join(" | "));
} catch (e) {
  ok(false, "exception", String(e).split("\n")[0]);
} finally {
  await browser?.close();
  web?.kill();
  orch?.kill();
  rmSync(DIR, { recursive: true, force: true });
  rmSync(VAULT, { force: true });
}
console.log(`\n${pass}/${pass + fail} checks passed`);
process.exit(fail ? 1 : 0);
