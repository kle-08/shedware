// S5 Phase 3b end-to-end: a built skin is announced over SSE → the shell offers a preview →
// the owner previews it in an isolated iframe (real data) → signs to apply → the new skin
// becomes active after reload. Triggered via POST /redesign (bypasses the master LLM).
import { ISO_ENV } from "./iso.mjs";
import { chromium } from "playwright";
import { spawn } from "node:child_process";
import { fileURLToPath } from "node:url";
import { rmSync, mkdirSync } from "node:fs";
import { homedir } from "node:os";

const HOST_WEB = fileURLToPath(new URL("..", import.meta.url));
const ORCH = fileURLToPath(new URL("../../orchestrator", import.meta.url));
// The node that runs this script (its prefix also holds jco) — never a path from one machine.
const JCO = process.execPath.replace(/\/bin\/node$/, "");
const WEB_PORT = 8797,
  ORCH_PORT = 8892,
  DB = "/tmp/pai-s5-redesign.db";
rmSync(DB, { force: true });
const SKIN_STATE = "/tmp/pai-s5-redesign-skins";
rmSync(SKIN_STATE, { recursive: true, force: true });
mkdirSync(SKIN_STATE, { recursive: true });

const orch = spawn(`${JCO}/bin/node`, ["run.mjs"], {
  cwd: ORCH,
  env: {
    ...process.env,
    ...ISO_ENV,
    PORT: String(ORCH_PORT),
    PAI_DB: DB,
    PAI_NO_SERVICES: "1",
    PAI_SKIN_STATE: SKIN_STATE,
    PAI_ACTIVITY_LOG: "/tmp/pai-s5-redesign-activity.log",
    PAI_DEVICE_PUB: "/tmp/pai-s5-redesign.pub",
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

const results = [];
const check = (n, c, e = "") => {
  results.push(!!c);
  console.log(`${c ? "ok  " : "FAIL"}  ${n}${e ? "  — " + e : ""}`);
};
const browser = await chromium.launch({ channel: "chrome", headless: true });
const ctx = await browser.newContext({ viewport: { width: 1100, height: 760 } });
await ctx.addInitScript((u) => {
  try {
    localStorage.setItem("orchUrl", u);
  } catch {}
}, `http://localhost:${ORCH_PORT}`);
const page = await ctx.newPage();
const logs = [];
page.on("console", (m) => m.type() === "error" && logs.push("console: " + m.text()));
page.on("pageerror", (e) => logs.push("pageerror: " + e.message));

try {
  await page.goto(`http://localhost:${WEB_PORT}`, { waitUntil: "load" });
  await page.locator(".rail .wsitem").first().waitFor({ timeout: 12000 });

  // Trigger a skin build on the orchestrator (bypasses the master).
  await fetch(`http://localhost:${ORCH_PORT}/redesign`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ text: "minimal" }),
  });

  // The shell receives the `skin` SSE event and offers a preview.
  const offer = page.getByRole("button", { name: "Preview" }).first();
  await offer.waitFor({ timeout: 15000 });
  check("shell offers a preview of the new skin", true);

  await offer.click();
  const frame = page.locator(".skin-preview iframe");
  await frame.waitFor({ timeout: 8000 });
  check("preview opens an isolated iframe shell", await page.locator(".skin-preview").isVisible());

  // The preview iframe boots the candidate skin against real data; its greeting carries the
  // mock skin's marker (✨ …), proving the preview shows the NEW look, not the current one.
  let previewMarked = false;
  try {
    const f = page.frameLocator(".skin-preview iframe");
    await f.locator(".hero .greet").waitFor({ timeout: 12000 });
    previewMarked = (await f.locator(".hero .greet").innerText()).includes("✨");
  } catch {}
  check("preview renders the candidate skin (marker greeting)", previewMarked);

  // Apply → the kernel confirm dialog (owner gesture → signature).
  await page.getByRole("button", { name: "Apply" }).click();
  const confirmBtn = page.getByRole("button", { name: "Confirm" });
  await confirmBtn.waitFor({ timeout: 6000 });
  check("Apply raises the kernel confirm (sign) dialog", true);
  await confirmBtn.click();
  await page.waitForTimeout(3500); // let sign + reload + reboot settle

  // After the signed apply + reload, the new skin is the active pointer and its marker shows.
  await page.locator("#stage.home .hero .greet").waitFor({ timeout: 15000 });
  const active = await page.evaluate(() => JSON.parse(localStorage.getItem("skin.active") || '"baseline"'));
  const vers = await page.evaluate(() => localStorage.getItem("skin.versions"));
  const applied = (await page.locator("#stage.home .hero .greet").innerText()).includes("✨");
  check(
    "signed apply makes the new skin active",
    active.startsWith("skin-") && applied,
    `active=${active} marked=${applied} vers=${vers} logs=${logs.slice(-4).join(" | ")}`,
  );

  // ---- one review at a time: the review frame is a whole shell, with its own offer card ----
  const redesign = (text) =>
    fetch(`http://localhost:${ORCH_PORT}/redesign`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ text }),
    });
  const offerSkin = () => page.locator("#may-thread .turn.skin-offer").first().getAttribute("data-skin");
  const reviews = () => page.evaluate(() => document.querySelectorAll(".skin-preview").length);
  const reviewSrc = () => page.locator(".skin-preview iframe").getAttribute("src");
  const inner = page.frameLocator(".skin-preview iframe");
  await redesign("warm");
  await page.locator("#may-thread .turn.skin-offer").first().waitFor({ timeout: 15000 });
  const skinA = await offerSkin();
  await page.getByRole("button", { name: "Preview" }).first().click();
  await inner.locator("#may-thread .turn.skin-offer").first().waitFor({ timeout: 15000 });
  // Pressing "view" again from the chat INSIDE the review must not open a review in the review.
  await inner.getByRole("button", { name: "Preview" }).first().click();
  await page.waitForTimeout(600);
  const nested = await inner.locator(".skin-preview").count();
  check(
    "viewing the same skin from inside the review opens nothing",
    (await reviews()) === 1 && nested === 0,
    `top=${await reviews()} nested=${nested}`,
  );
  // A second skin arrives while the first is under review; viewing it from inside swaps the one review.
  await redesign("cool");
  await page.waitForFunction(
    (a) => {
      const t = document.querySelector("#may-thread .turn.skin-offer");
      return t && t.dataset.skin !== a;
    },
    skinA,
    { timeout: 15000 },
  );
  const skinB = await offerSkin();
  await inner.locator(`#may-thread .turn.skin-offer[data-skin="${skinB}"]`).waitFor({ timeout: 15000 });
  await inner.getByRole("button", { name: "Preview" }).first().click();
  await page
    .waitForFunction((b) => (document.querySelector(".skin-preview iframe")?.getAttribute("src") || "").includes(b), skinB, {
      timeout: 8000,
    })
    .catch(() => {});
  const src = await reviewSrc();
  check(
    "viewing another skin from inside the review swaps it (still one review)",
    (await reviews()) === 1 && String(src).includes(skinB) && (await inner.locator(".skin-preview").count()) === 0,
    `top=${await reviews()} src=${src}`,
  );
  // Dropping the skin under review, from the chat inside the review, closes the review.
  await inner.locator(`#may-thread .turn.skin-offer[data-skin="${skinB}"]`).waitFor({ timeout: 15000 });
  await inner.getByRole("button", { name: "Dismiss" }).first().click();
  await page.waitForFunction(() => !document.querySelector(".skin-preview"), null, { timeout: 8000 }).catch(() => {});
  const decided = await page.evaluate(
    (b) => JSON.parse(localStorage.getItem("skin.decisions") || "[]").some((d) => d.id === b && d.decision === "dismissed"),
    skinB,
  );
  check(
    "dropping the skin inside the review closes the review",
    (await reviews()) === 0 && decided,
    `top=${await reviews()} decided=${decided}`,
  );
  check(
    "the dropped offer is gone from the chat behind it",
    (await page.locator(`#may-thread .turn.skin-offer[data-skin="${skinB}"]`).count()) === 0,
  );
  // From the top shell: viewing a second skin while one is open replaces it.
  // The skin list lives in Settings → Configurations (no top-bar button).
  check("no skin or dock button on the top bar", (await page.locator("#skins-btn, #dock-cycle").count()) === 0);
  await page.locator(".rail-settings").click();
  await page.locator(".settings-tab").nth(1).click();
  await page.locator(".settings-box .skins-grid button").nth(1).waitFor({ timeout: 8000 });
  const dockOpts = await page.locator('.seg[data-setting="dock"] .seg-opt').count();
  check("Settings offers the chat panel position", dockOpts === 2, `options=${dockOpts}`);
  await page.locator(".settings-box .skins-grid button:not([disabled])").last().click();
  await page.locator(".skin-preview iframe").waitFor({ timeout: 8000 });
  check(
    "picking a skin in Settings opens one review and closes Settings",
    (await reviews()) === 1 && (await page.locator(".settings-box").count()) === 0,
  );
  // "Use original" pressed inside the review hands the reload to the shell that owns the review.
  await inner.locator(".rail-settings").click();
  await inner.locator(".settings-tab").nth(1).click();
  await inner.locator(".settings-box .skins-grid button").first().waitFor({ timeout: 8000 });
  await inner.locator(".settings-box .skins-grid button").first().click();
  await page
    .waitForFunction(
      () => !document.querySelector(".skin-preview") && JSON.parse(localStorage.getItem("skin.active") || '""') === "baseline",
      null,
      { timeout: 12000 },
    )
    .catch(() => {});
  await page.locator("#stage.home .hero .greet").waitFor({ timeout: 15000 });
  const backToBase = !(await page.locator("#stage.home .hero .greet").innerText()).includes("✨");
  check("'use original' inside the review returns the whole shell to the original", (await reviews()) === 0 && backToBase);
  check("no page errors", logs.filter((l) => l.startsWith("pageerror")).length === 0, logs.slice(-3).join(" | "));
} catch (e) {
  check("exception", false, String(e).split("\n")[0]);
} finally {
  await browser.close();
  web.kill();
  orch.kill();
  rmSync(DB, { force: true });
  rmSync("/tmp/pai-s5-redesign.pub", { force: true });
}
const failed = results.filter((r) => !r).length;
console.log(`\n${results.length - failed}/${results.length} checks passed`);
process.exit(failed ? 1 : 0);
