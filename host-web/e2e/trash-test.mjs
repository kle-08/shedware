// Settings → Trash (issue #160): the apps in the trash are listed; Restore brings one back and Delete for good
// removes it, each signed by this device on the owner's press in the kernel's dialog, over a message of its own.
// A throwaway box with its own orchestrator and a fixture app. Needs Chrome.   node host-web/e2e/trash-test.mjs
import { ISO_ENV } from "./iso.mjs";
import { launchBrowser } from "./browser.mjs";
import { installFixtureWidgets, FIXTURE_APP } from "./fixture-widgets.mjs";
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
const DIR = mkdtempSync(join(tmpdir(), "pai-trash-"));
const O = `http://localhost:${ORCH_PORT}`;
const ID = FIXTURE_APP.id;

let pass = 0,
  fail = 0;
const ok = (c, m, extra = "") => {
  console.log(`${c ? "ok  " : "FAIL"}  ${m}${c || !extra ? "" : "  — " + extra}`);
  c ? pass++ : fail++;
};

let orch, web, browser;
try {
  await installFixtureWidgets();
  orch = spawn(`${NODE_PREFIX}/bin/node`, ["run.mjs"], {
    cwd: ORCH,
    env: {
      ...process.env,
      ...ISO_ENV,
      PAI_WEB_APPS_DIR: join(ISO_ENV.PAI_WEB_DIR, "apps"),
      PORT: String(ORCH_PORT),
      PAI_DB: join(DIR, "t.db"),
      PAI_BLOB_DIR: join(DIR, "blobs"),
      PAI_DEVICE_PUB: join(DIR, "device.pub"),
      PATH: `${NODE_PREFIX}/bin:${process.env.PATH}`,
    },
  });
  orch.stderr.on("data", () => {});
  await new Promise((res, rej) => {
    const t = setTimeout(() => rej(new Error("orch timeout")), 15000);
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
  }, O);
  const page = await ctx.newPage();
  const errors = [];
  page.on("pageerror", (e) => errors.push(e.message));
  await page.goto(`http://localhost:${WEB_PORT}`, { waitUntil: "load" });
  await page.locator(".rail .wsitem").first().waitFor({ timeout: 15000 });

  const call = (path, body) =>
    page.evaluate(
      async ({ path, body, O }) => (await fetch(O + path, { method: "POST", credentials: "include", body: JSON.stringify(body) })).json(),
      { path, body, O },
    );
  /** The signed requests: the ordinary delete names the app; the trash's name the entry (`<id>@<time>`). */
  const signed = (path, message, body) =>
    page.evaluate(
      async ({ path, message, body, O }) => {
        const { OS } = await import("/js/kernel.js");
        const r = await fetch(O + path, {
          method: "POST",
          credentials: "include",
          body: JSON.stringify({ ...body, signature: await OS.sign(message) }),
        });
        return r.json();
      },
      { path, message, body, O },
    );
  const entryOf = async () => ((await call("/trash", {})).apps || []).find((a) => a.id === ID)?.entry;
  const inTrash = async () => !!(await entryOf());
  const openTrash = async () => {
    if (!(await page.locator(".settings-tab").count())) await page.locator(".rail-settings").click();
    await page.locator('.settings-tab[data-tab="trash"]').click();
    return page.locator('.settings-pane[data-pane="trash"]');
  };
  /** Press the kernel dialog's Confirm (a real press: the kernel ignores a click made by script). */
  const confirmInKernel = async () => {
    const b = page.getByRole("button", { name: "Confirm", exact: true }).last();
    await b.waitFor({ timeout: 5000 });
    await b.click();
  };

  const deleted = await signed("/delete", `delete:${ID}`, { app_id: ID });
  ok(deleted.ok && (await inTrash()), "a deleted app is in the trash", JSON.stringify(deleted));

  // The assistant cannot restore by itself: a restore needs the device's signature over restore:<entry>.
  const unsigned = await call("/trash/restore", { entry: await entryOf(), signature: "" });
  const wrong = await signed("/trash/restore", `delete:${ID}`, { entry: await entryOf() });
  ok(!unsigned.ok && !wrong.ok && (await inTrash()), "a restore without its own signature is refused", JSON.stringify([unsigned, wrong]));

  let pane = await openTrash();
  const row = pane.locator(`.trash-row[data-app="${ID}"]`);
  await row.waitFor({ timeout: 5000 });
  ok(await row.isVisible(), "Settings → Trash lists it");
  await row.getByRole("button", { name: "Restore", exact: true }).click();
  await confirmInKernel();
  await pane.locator(`.trash-row[data-app="${ID}"]`).waitFor({ state: "detached", timeout: 8000 });
  ok(!(await inTrash()), "Restore, confirmed in the kernel's dialog, brings it back");

  const again = await signed("/delete", `delete:${ID}`, { app_id: ID });
  ok(again.ok && (await inTrash()), "deleted again", JSON.stringify(again));
  const notThisOne = await signed("/trash/purge", `delete:${ID}`, { entry: await entryOf() });
  ok(!notThisOne.ok && (await inTrash()), "delete for good refuses the ordinary delete's signature", JSON.stringify(notThisOne));
  pane = await openTrash();
  await pane.locator(`.trash-row[data-app="${ID}"]`).waitFor({ timeout: 5000 });
  await pane.locator(`.trash-row[data-app="${ID}"]`).getByRole("button", { name: "Delete for good", exact: true }).click();
  await confirmInKernel();
  await pane.locator(`.trash-row[data-app="${ID}"]`).waitFor({ state: "detached", timeout: 8000 });
  ok(!(await inTrash()), "Delete for good, confirmed, removes it from the trash");
  const purged = await entryOf();
  ok(!purged, "…and it can no longer be restored");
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
