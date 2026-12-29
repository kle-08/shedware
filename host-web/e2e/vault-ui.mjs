// Settings → Keys in a real browser: the owner sees key names + status, enters / replaces / deletes a key
// with this device's signature, and no value is ever shown or fetched back. Runs against a throwaway
// orchestrator with its OWN temp vault (PAI_KEY_DIR) — never the owner's.
import { ISO_ENV } from "./iso.mjs";
import { chromium } from "playwright";
import { spawn } from "node:child_process";
import { fileURLToPath } from "node:url";
import { mkdtempSync, rmSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { openDb } from "../../orchestrator/storage/db.mjs";

const HOST_WEB = fileURLToPath(new URL("..", import.meta.url));
const ORCH = fileURLToPath(new URL("../../orchestrator", import.meta.url));
const JCO = process.execPath.replace(/\/bin\/node$/, "");
const WEB_PORT = 8813,
  ORCH_PORT = 8814;
const DIR = mkdtempSync(join(tmpdir(), "pai-vault-ui-"));
const DB = join(DIR, "t.db"),
  VAULT = join(DIR, "secrets.json");
const KEY = "net:vault-ui.example.com";
const SHOTS = process.env.SHOTS || ""; // optional: a folder to save a screenshot of each Settings section
writeFileSync(VAULT, JSON.stringify({ SYSTEM_THING: "sys-value-AAA" }));
// One installed app with a network host → it declares the key the page will set.
openDb(DB).addVersion({
  appId: "vault-ui-app",
  version: "1.0.0",
  caps: { net: { hosts: ["vault-ui.example.com"] } },
  signedBy: "agent",
  bundleDir: DIR,
  name: "Vault UI app",
});

const orch = spawn(`${JCO}/bin/node`, ["run.mjs"], {
  cwd: ORCH,
  env: {
    ...process.env,
    ...ISO_ENV,
    PORT: String(ORCH_PORT),
    PAI_DB: DB,
    PAI_KEY_DIR: DIR,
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
const web = spawn("node", ["serve.mjs", String(WEB_PORT)], { cwd: HOST_WEB });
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
const vault = () => JSON.parse(readFileSync(VAULT, "utf8"));
const browser = await chromium.launch({ channel: "chrome", headless: true });
const ctx = await browser.newContext({ viewport: { width: 1100, height: 760 } });
await ctx.addInitScript((u) => {
  try {
    localStorage.setItem("orchUrl", u);
  } catch {}
}, `http://localhost:${ORCH_PORT}`);
const page = await ctx.newPage();
page.on("pageerror", (e) => errors.push("pageerror: " + e.message));
const seen = []; // every response body from the orchestrator, to prove no value travels back
page.on("response", async (r) => {
  if (r.url().includes(`:${ORCH_PORT}/`)) {
    try {
      seen.push(await r.text());
    } catch {}
  }
});

try {
  await page.goto(`http://localhost:${WEB_PORT}`, { waitUntil: "load" });
  await page.locator(".rail .wsitem").first().waitFor({ timeout: 12000 });
  await page.waitForTimeout(1500); // device pairing
  await fetch(`http://localhost:${ORCH_PORT}/memory`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({
      ops: [
        { op: "add", text: "Thích câu trả lời ngắn, đi thẳng vào việc, không rào đón.", topic: "phong cách" },
        {
          op: "add",
          text: "Làm việc theo giờ Thái Bình Dương; buổi sáng dành cho việc cần tập trung, họp hành để buổi chiều, cuối tuần không nhận nhắc việc trừ khi tự đặt.",
          topic: "lịch",
        },
        { op: "add", text: "Dùng đơn vị mét và độ C.", topic: "chung" },
      ],
    }),
  });
  await page.locator(".rail-settings").click();
  if (SHOTS) {
    await page.locator(".mem-text").first().waitFor({ timeout: 8000 });
    await page.waitForTimeout(300);
    await page.screenshot({ path: join(SHOTS, "memory.png") });
    await page.locator(".settings-tab").nth(1).click();
    await page.locator(".skins-grid .set-row").first().waitFor({ timeout: 8000 });
    await page.locator('.seg[data-setting="theme"] .seg-opt[data-value="light"]').click();
    await page.screenshot({ path: join(SHOTS, "config.png") });
    await page.locator(".settings-tab").nth(2).click();
    await page.locator(".data-type-row").first().waitFor({ timeout: 8000 });
    await page.screenshot({ path: join(SHOTS, "data.png") });
  }
  await page.locator(".settings-tab").nth(3).click();
  const row = page.locator(`.vault-row[data-key="${KEY}"]`);
  await page.locator(".vault-more").waitFor({ timeout: 8000 });
  check(
    "an optional, unset host key starts folded away",
    (await page.locator(`.vault-more .vault-row[data-key="${KEY}"]`).count()) === 1 && !(await row.isVisible()),
  );
  await page.locator(".vault-more-h").click();
  await row.waitFor({ timeout: 8000 });
  check(
    "the app's key is listed as not set, with its user",
    /Vault UI app/.test(await row.innerText()) && (await row.locator(".data-badge.ok").count()) === 0,
    (await row.innerText()).replace(/\s+/g, " "),
  );
  const sys = page.locator('.vault-row[data-key="SYSTEM_THING"]');
  check(
    "a leftover nothing reads offers delete only",
    (await sys.count()) === 1 && (await sys.locator("button").count()) === 1 && (await sys.locator(".data-act.danger").count()) === 1,
  );

  const V1 = "ui-secret-one-CCC";
  await row.locator(".data-type-acts button").first().click();
  await row.locator(".secret-input").fill(V1);
  await row.locator(".vault-form button").first().click();
  await page
    .waitForFunction((k) => !!document.querySelector(`.vault-row[data-key="${k}"] .data-badge.ok`), KEY, { timeout: 8000 })
    .catch(() => {});
  check("entering a key stores it in the vault (signed by this device)", vault()[KEY] === V1);
  if (SHOTS) await page.screenshot({ path: join(SHOTS, "keys.png") });
  check("once set, the key sits in the main list", (await page.locator(`.vault-more .vault-row[data-key="${KEY}"]`).count()) === 0);
  check(
    "the row now reads as set and offers delete",
    (await row.locator(".data-badge.ok").count()) === 1 && (await row.locator(".data-act.danger").count()) === 1,
  );
  check(
    "the page holds no value",
    !(await page.content()).includes(V1) && (await page.locator(".secret-input").evaluateAll((a) => a.every((i) => !i.value))),
  );

  const V2 = "ui-secret-two-DDD";
  await row.locator(".data-type-acts button").first().click();
  await row.locator(".secret-input").fill(V2);
  await row.locator(".secret-input").press("Enter");
  await page.waitForTimeout(1500);
  check("replacing a key overwrites it", vault()[KEY] === V2);

  await row.locator(".data-act.danger").click();
  await page.locator(".confirm-box").waitFor({ timeout: 4000 });
  check("delete asks in the OS's own dialog, naming the key", (await page.locator(".confirm-box").innerText()).includes(KEY));
  await page.locator(".confirm-box .modal-btn.ghost").click();
  check("cancelling the dialog keeps the key", vault()[KEY] === V2 && (await page.locator(".confirm-box").count()) === 0);
  await row.locator(".data-act.danger").click();
  if (SHOTS) await page.screenshot({ path: join(SHOTS, "confirm.png") });
  await page.locator('.confirm-box [data-act="confirm"]').click();
  await page
    .waitForFunction((k) => !document.querySelector(`.vault-row[data-key="${k}"] .data-badge.ok`), KEY, { timeout: 8000 })
    .catch(() => {});
  check("deleting removes that key only", vault()[KEY] === undefined && vault().SYSTEM_THING === "sys-value-AAA");
  // A key under a new name (issue #59): asked in the kernel's dialog, listed as unused.
  const V3 = "ui-secret-new-EEE";
  await page.locator(".vault-new > button").click();
  await page.setViewportSize({ width: 360, height: 740 });
  const widths = await page
    .locator(".vault-new-form .secret-input")
    .evaluateAll((a) => a.map((i) => Math.round(i.getBoundingClientRect().width)));
  check("on a phone's width both fields have room", widths.length === 2 && widths.every((w) => w >= 180), widths.join());
  if (SHOTS) await page.screenshot({ path: join(SHOTS, "new-key-phone.png") });
  await page.setViewportSize({ width: 1100, height: 760 });
  await page.locator(".vault-new-form .secret-input").nth(0).fill("BROUGHT_KEY");
  await page.locator(".vault-new-form .secret-input").nth(1).fill(V3);
  if (SHOTS) await page.screenshot({ path: join(SHOTS, "new-key.png") });
  await page.locator(".vault-new-form .secret-input").nth(1).focus();
  await page.keyboard.down("Enter"); // held a little long: the key repeats once the dialog has the focus
  await page.waitForTimeout(400);
  for (let i = 0; i < 4; i++) await page.keyboard.down("Enter");
  await page.keyboard.up("Enter");
  const asked = page.getByText("Add the key “BROUGHT_KEY”?");
  await asked.waitFor({ timeout: 4000 }).catch(() => {});
  check("a held Enter opens the dialog and does not confirm it", (await asked.isVisible()) && vault().BROUGHT_KEY === undefined);
  if (SHOTS) await page.screenshot({ path: join(SHOTS, "new-key-asked.png") });
  await page.evaluate(() =>
    [...document.querySelectorAll("button")].filter((b) => /^(confirm|ok|yes)/i.test(b.textContent)).forEach((b) => b.click()),
  );
  await page.waitForTimeout(400);
  check("a click made by a script adds nothing", vault().BROUGHT_KEY === undefined && (await asked.isVisible()));
  await asked.locator("xpath=..").locator("button").last().click();
  await page.locator('.vault-row[data-key="BROUGHT_KEY"]').waitFor({ timeout: 6000 });
  check("a key is added under a new name, once the owner has confirmed", vault().BROUGHT_KEY === V3);
  check(
    "it is listed as unused: it can only be deleted",
    (await page.locator('.vault-row[data-key="BROUGHT_KEY"] button').count()) === 1 && !(await page.content()).includes(V3),
  );
  // Configuration → Pictures: no budget, no price, no spend (until 2026-12-22 there was a row for them).
  await page.locator(".settings-tab").nth(1).click();
  // Which image model: the provider, its model, the quality. Saved at once.
  const modelRow = page.locator('.set-row[data-row="picture-model"]');
  await modelRow.locator('select[data-pick="provider"]:not([disabled])').waitFor({ timeout: 6000 });
  check(
    "Settings has no budget row, and shows no price or spend for pictures",
    (await page.locator('.set-row[data-row="pictures"]').count()) === 0 && !/\$\d/.test(await modelRow.innerText()),
    await modelRow.innerText(),
  );
  check("the image model's row says that it has no key yet", /no key/.test(await modelRow.innerText()), await modelRow.innerText());
  const kept = await (await fetch(`http://localhost:${ORCH_PORT}/settings/pictures`)).json();
  check(
    "the orchestrator reports no budget, price or spend either",
    !["budgetUsd", "spentUsd", "priceUsd"].some((k) => k in kept),
    JSON.stringify(kept),
  );
  check("on Gemini the quality picker is not shown", await modelRow.locator('select[data-pick="quality"]').isHidden());
  await modelRow.locator('select[data-pick="provider"]').selectOption("openai");
  await page
    .waitForFunction(() => !document.querySelector('.set-row[data-row="picture-model"] select[data-pick="quality"]')?.hidden, null, {
      timeout: 6000,
    })
    .catch(() => {});
  const chosen = await (await fetch(`http://localhost:${ORCH_PORT}/settings/pictures`)).json();
  check(
    "choosing OpenAI is saved at once, its model is shown and the quality picker appears",
    chosen.provider === "openai" &&
      (await modelRow.locator('select[data-pick="model"]').inputValue()) === chosen.model &&
      (await modelRow.locator('select[data-pick="quality"]').isVisible()),
    JSON.stringify(chosen),
  );
  await modelRow.locator('select[data-pick="quality"]').selectOption("medium");
  await page.waitForTimeout(500);
  check("…and so is the quality", (await (await fetch(`http://localhost:${ORCH_PORT}/settings/pictures`)).json()).quality === "medium");

  check(
    "no response from the orchestrator ever carried a value",
    !seen.some((b) => b.includes(V1) || b.includes(V2) || b.includes("sys-value-AAA")),
    `${seen.length} responses`,
  );
  // Motion: a staged choice like the theme; Apply saves it and the page is marked with what holds.
  {
    const mark = () => page.evaluate(() => document.documentElement.dataset.motion);
    const before = await mark();
    await page.locator('.seg[data-setting="motion"] .seg-opt[data-value="reduced"]').click();
    await page.locator('[data-act="apply"]').click();
    await page.waitForFunction(() => document.documentElement.dataset.motion === "off", null, { timeout: 10000 }).catch(() => {});
    const saved = await page.evaluate(async () => (await import("/js/state.js")).S.shell.motion);
    check(
      'the owner sets motion to "reduced": it is saved and the page stops moving',
      before === "on" && (await mark()) === "off" && saved === "reduced",
      JSON.stringify({ before, now: await mark(), saved }),
    );
  }
  // The light/dark switch with a custom palette set: the palette would hold in both modes, so it goes with the
  // switch, as it does when the assistant switches (issue #209).
  {
    const DARK = "#151922";
    await page.evaluate(async (surface) => {
      const { S } = await import("/js/state.js");
      const { shellCommit } = await import("/js/shell-state.js");
      await shellCommit([{ kind: "patch", id: S._shellId, patch: { theme: "dark", palette: { bg: "#0b0d12", surface, fg: "#e8ecf2" } } }]);
    }, DARK);
    await page.reload({ waitUntil: "load" });
    await page.locator(".rail-settings").waitFor({ timeout: 10000 });
    const surface = () => page.evaluate(() => getComputedStyle(document.documentElement).getPropertyValue("--surface").trim());
    await page
      .waitForFunction((c) => getComputedStyle(document.documentElement).getPropertyValue("--surface").trim() === c, DARK, {
        timeout: 10000,
      })
      .catch(() => {});
    const before = await surface();
    await page.locator(".rail-settings").click();
    await page.locator(".settings-tab").nth(1).click();
    await page.locator('.seg[data-setting="theme"] .seg-opt[data-value="light"]').click();
    await page.locator('[data-act="apply"]').click();
    await page.waitForFunction(() => document.querySelector("#os")?.classList.contains("light"), null, { timeout: 10000 }).catch(() => {});
    const saved = await page.evaluate(async () => {
      const { S } = await import("/js/state.js");
      return { theme: S.shell.theme, palette: S.shell.palette ?? null };
    });
    check(
      "the light/dark switch clears a custom palette, so the panels change with the mode",
      before === DARK && saved.theme === "light" && saved.palette === null && (await surface()) !== DARK,
      JSON.stringify({ before, saved, now: await surface() }),
    );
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
