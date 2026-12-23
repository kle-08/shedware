// Reminders in Settings → Recurring tasks (js/tasks-ui.js): a group of their own, with when and how often,
// and the pause / resume / delete the tasks have. A throwaway box whose list is written here.
// Needs Chrome.   node host-web/e2e/reminders-list-test.mjs
import { ISO_ENV } from "./iso.mjs";
import { launchBrowser } from "./browser.mjs";
import { spawn } from "node:child_process";
import { fileURLToPath } from "node:url";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const HOST_WEB = fileURLToPath(new URL("..", import.meta.url));
const ORCH = fileURLToPath(new URL("../../orchestrator", import.meta.url));
const NODE_PREFIX = process.execPath.replace(/\/bin\/node$/, "");
const WEB_PORT = 8855,
  ORCH_PORT = 8856;
const DIR = mkdtempSync(join(tmpdir(), "pai-reminders-"));
const TASKS = join(DIR, "tasks.json");

let pass = 0,
  fail = 0;
const ok = (c, m, extra = "") => {
  console.log(`${c ? "ok  " : "FAIL"}  ${m}${c || !extra ? "" : "  — " + extra}`);
  c ? pass++ : fail++;
};
const listed = async () => (await (await fetch(`http://localhost:${ORCH_PORT}/tasks`)).json()).tasks;
const DAY = 86400000;
const iso = (ms) => new Date(ms).toISOString();

let orch, web, browser;
try {
  // Far enough ahead that none comes due while the test runs (the box has its scheduler on).
  writeFileSync(
    TASKS,
    JSON.stringify([
      {
        id: "t-daily",
        kind: "reminder",
        title: "Take the medicine",
        prompt: "Take the medicine",
        every: "1d",
        status: "active",
        runs: 3,
        nextRun: iso(Date.now() + DAY),
        lastRun: iso(Date.now() - 3600000),
        last: null,
      },
      {
        id: "t-once",
        kind: "reminder",
        title: "Call An",
        prompt: "Call An about the contract",
        every: "",
        status: "active",
        runs: 0,
        nextRun: iso(Date.now() + 2 * DAY),
        lastRun: null,
        last: null,
      },
      {
        id: "t-said",
        kind: "reminder",
        title: "Old one",
        prompt: "Old one",
        every: "",
        status: "done",
        runs: 1,
        nextRun: null,
        lastRun: iso(Date.now() - DAY),
        last: null,
      },
      {
        id: "t-watch",
        title: "Gold price",
        prompt: "Watch the gold price",
        every: "4h",
        days: 14,
        status: "paused",
        runs: 2,
        fails: 0,
        state: "",
        nextRun: null,
        lastRun: null,
        until: iso(Date.now() + 9 * DAY),
        last: null,
      },
    ]),
  );
  orch = spawn(`${NODE_PREFIX}/bin/node`, ["run.mjs"], {
    cwd: ORCH,
    env: {
      ...process.env,
      ...ISO_ENV,
      PORT: String(ORCH_PORT),
      PAI_DB: join(DIR, "t.db"),
      PAI_TASKS_FILE: TASKS,
      PAI_FIRST_LANG: "en",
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
  await page.locator(".rail-settings").click();
  await page.locator('.settings-tab[data-tab="tasks"]').click();
  const pane = page.locator('.settings-pane[data-pane="tasks"]');
  const row = (id) => pane.locator(`[data-task="${id}"]`);
  await row("t-daily").waitFor({ timeout: 6000 });

  const groups = await pane.locator(".set-group").count();
  const reminderRows = await pane.locator('.set-group >> nth=0 >> [data-kind="reminder"]').count();
  ok(groups === 2 && reminderRows === 3, "reminders are a group of their own, above the tasks", `${groups} groups, ${reminderRows} rows`);
  const daily = await row("t-daily").innerText(),
    once = await row("t-once").innerText(),
    said = await row("t-said").innerText();
  ok(
    /Take the medicine/.test(daily) && /every 1 d/.test(daily) && /\bat\b/.test(daily),
    "a repeating one shows its words, its next time and its repeat",
    daily,
  );
  ok(/Call An about the contract/.test(once) && /once/.test(once), "one for a single time shows the whole text and says once", once);
  ok(
    /Said/.test(said) && /said at/.test(said) && (await row("t-said").locator("button").count()) === 1,
    "one already said only offers delete",
    said,
  );
  ok(!/\$/.test(await pane.locator(".set-group").first().innerText()), "no cost is shown for reminders");
  ok(/Gold price/.test(await row("t-watch").innerText()), "the tasks are still listed below");

  await row("t-daily").locator("button", { hasText: "Pause" }).click();
  await row("t-daily").locator("button", { hasText: "Resume" }).waitFor({ timeout: 6000 });
  ok((await listed()).find((k) => k.id === "t-daily").status === "paused", "pause pauses the reminder in the orchestrator");
  await row("t-daily").locator("button", { hasText: "Resume" }).click();
  await row("t-daily").locator("button", { hasText: "Pause" }).waitFor({ timeout: 6000 });
  ok((await listed()).find((k) => k.id === "t-daily").status === "active", "resume puts it back");
  await row("t-once").locator("button").last().click();
  await row("t-once").waitFor({ state: "detached", timeout: 6000 });
  ok(!(await listed()).some((k) => k.id === "t-once"), "delete removes it");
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
