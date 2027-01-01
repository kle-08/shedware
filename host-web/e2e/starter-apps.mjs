// A new install has the apps that come with the code (orchestrator/apps/starter.ts, issue #142): a box of its
// own is started with nothing in it, installs the six by itself, and the shell opened on it shows the three
// widgets as tiles on the home board, each drawn, and the other three in the launcher; one of them opens.
// Nothing is asked of the owner on the way. Needs Chrome.   node host-web/e2e/starter-apps.mjs
import { ISO_ENV } from "./iso.mjs";
import { launchBrowser } from "./browser.mjs";
import { spawn } from "node:child_process";
import { fileURLToPath } from "node:url";
import { existsSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const HOST_WEB = fileURLToPath(new URL("..", import.meta.url));
const ORCH = fileURLToPath(new URL("../../orchestrator", import.meta.url));
const NODE_PREFIX = process.execPath.replace(/\/bin\/node$/, "");
const WEB_PORT = 8867,
  ORCH_PORT = 8868;
const DIR = mkdtempSync(join(tmpdir(), "pai-starter-apps-"));
const APPS = join(ISO_ENV.PAI_WEB_DIR, "apps");
const IDS = ["calendar", "units", "clock", "notes", "dev-tools", "dino-dev"];

let pass = 0,
  fail = 0;
const ok = (c, m, extra = "") => {
  console.log(`${c ? "ok  " : "FAIL"}  ${m}${c || !extra ? "" : "  — " + extra}`);
  c ? pass++ : fail++;
};

let orch, web, browser;
try {
  orch = spawn(`${NODE_PREFIX}/bin/node`, ["run.mjs"], {
    cwd: ORCH,
    env: {
      ...process.env,
      ...ISO_ENV,
      PAI_STARTER_APPS: "", // this box is the one that gets them
      PAI_WEB_APPS_DIR: APPS, // …into its own apps folder, never the real shell's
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
  // The box installs them by itself after it started: nothing is sent to it.
  const installed = () => IDS.filter((id) => existsSync(join(APPS, id, "manifest.json")));
  const end = Date.now() + 240000;
  while (installed().length < IDS.length && Date.now() < end) await new Promise((r) => setTimeout(r, 500));
  ok(installed().length === IDS.length, "a new box installs the six apps by itself", installed().join(","));
  const manifest = (id) => JSON.parse(readFileSync(join(APPS, id, "manifest.json"), "utf8"));
  ok(
    ["calendar", "units", "clock"].every((id) => manifest(id).widget === true) &&
      ["notes", "dev-tools", "dino-dev"].every((id) => !manifest(id).widget),
    "three of them are widgets, three are apps",
  );

  web = spawn("node", ["serve.mjs", String(WEB_PORT)], { cwd: HOST_WEB, env: { ...process.env, PAI_WEB_DIR: ISO_ENV.PAI_WEB_DIR } });
  await new Promise((res, rej) => {
    const t = setTimeout(() => rej(new Error("web timeout")), 5000);
    web.stdout.on("data", (d) => d.toString().includes("serving at") && (clearTimeout(t), res()));
  });
  browser = await launchBrowser();
  const ctx = await browser.newContext({ viewport: { width: 1400, height: 900 } });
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

  // The home board: one tile for each widget, and each one drew something.
  await page
    .locator(".w-board .w-tile .app-frame")
    .nth(2)
    .waitFor({ timeout: 20000 })
    .catch(() => {});
  const tiles = await page.evaluate(async () => {
    const { S } = await import("/js/state.js");
    const home = (S.workspaces || []).find((w) => w.kind === "home") || {};
    return {
      panels: (home.panels || []).map((p) => p.source?.app).filter(Boolean),
      framed: document.querySelectorAll(".w-board .w-tile .app-frame").length,
      starter: S.shell?.starter,
    };
  });
  ok(
    ["calendar", "units", "clock"].every((id) => tiles.panels.includes(id)) && tiles.panels.length === 3 && tiles.framed === 3,
    "the three widgets are tiles on the home board",
    JSON.stringify(tiles),
  );
  ok(tiles.starter === "done", "the box wrote down that the apps were installed", String(tiles.starter));
  // Each tile's app drew a view: text or a picture inside its frame.
  const drawn = async () => {
    let n = 0;
    for (const fr of page.frames()) {
      if (fr === page.mainFrame()) continue;
      const has = await fr
        .evaluate(() => (document.body?.innerText || "").trim().length > 0 || !!document.querySelector("svg, canvas"))
        .catch(() => false);
      if (has) n++;
    }
    return n;
  };
  let n = 0;
  for (let i = 0; i < 60 && n < 3; i++) {
    n = await drawn();
    if (n < 3) await page.waitForTimeout(250);
  }
  ok(n >= 3, "each tile's app drew its view", String(n));

  // SHOT=<file>: a picture of the first screen, to look at.
  if (process.env.SHOT) {
    await page.waitForTimeout(1500);
    await page.screenshot({ path: process.env.SHOT });
  }
  // The assistant speaks first in the empty chat (js/welcome.js): what it can do, the looks that come with the
  // code, an offer to make another, and three ways to begin. None of them sends or starts anything.
  await page
    .locator("#may-thread .skin-strip .skin-card")
    .nth(3)
    .waitFor({ timeout: 15000 })
    .catch(() => {});
  const greet = await page.evaluate(() => {
    const turns = [...document.querySelectorAll("#may-thread > .turn")];
    const cls = turns.map((x) => (x.classList.contains("welcome") ? "w" : x.classList.contains("skin-choices") ? "s" : "?")).join("");
    return {
      order: cls,
      text: (turns[0]?.textContent || "").slice(0, 60),
      looks: document.querySelectorAll("#may-thread .skin-strip .skin-card").length,
      buttons: [...document.querySelectorAll("#may-thread .welcome-btns button")].map((b) => b.textContent),
      ready: /Ready\. Tell/.test(document.querySelector("#may-thread")?.textContent || ""),
    };
  });
  ok(
    greet.order === "wsw" &&
      /assistant of this machine/.test(greet.text) &&
      greet.looks === 4 &&
      greet.buttons.length === 3 &&
      !greet.ready,
    "the assistant speaks first: what it can do, the four looks, the offer to make one, three ways to begin",
    JSON.stringify(greet),
  );
  // It is read from its first word, also after the chat was away and came back (the Activity tab and back).
  await page.locator("#tab-act").click();
  await page.locator("#tab-chat").click();
  await page.waitForTimeout(200);
  const top = await page.evaluate(() => {
    const th = document.querySelector("#may-thread");
    return { top: th.scrollTop, tall: th.scrollHeight > th.clientHeight };
  });
  ok(top.top === 0 && top.tall, "the welcome stays at its first word when the chat comes back into view", JSON.stringify(top));
  await page.locator("#may-thread .welcome-btns button").first().click();
  const begun = await page.evaluate(() => ({
    box: document.querySelector("#say-input")?.value,
    said: document.querySelectorAll("#may-thread > .turn.user").length,
  }));
  ok(
    begun.box === "Make me an app that " && begun.said === 0,
    "a way to begin writes the start of a message and sends nothing",
    JSON.stringify(begun),
  );
  await page.evaluate(() => {
    const box = document.querySelector("#say-input");
    box.value = "";
    box.dispatchEvent(new Event("input", { bubbles: true }));
  });
  await page.locator("#may-thread .welcome-btns button").nth(2).click();
  ok(
    (await page.locator("#may-thread > .turn.welcome").count()) === 3 && (await page.locator("#may-thread > .turn.user").count()) === 0,
    "asked what else it can do, it says so in fixed words",
  );

  // The launcher lists every one of them by name.
  await page.locator("#apps-btn").click();
  await page.locator("#launcher").waitFor({ state: "visible", timeout: 4000 });
  await page
    .locator("#launcher")
    .getByText("Dino Dev", { exact: true })
    .first()
    .waitFor({ timeout: 15000 })
    .catch(() => {});
  const listed = await page.locator("#launcher").innerText();
  ok(
    ["Notes", "Dev Tools", "Dino Dev"].every((name) => listed.includes(name)),
    "the launcher lists the three apps by name",
    listed.replace(/\s+/g, " ").slice(0, 200),
  );
  // One of the apps opens in a window and draws.
  await page.locator("#launcher").getByText("Notes", { exact: true }).first().click();
  let opened = false;
  for (let i = 0; i < 80 && !opened; i++) {
    const frames = await page.evaluate(() => [...document.querySelectorAll("iframe")].filter((f) => !f.closest(".w-board")).length);
    if (frames > 0)
      for (const fr of page.frames()) {
        if (fr === page.mainFrame()) continue;
        const el = await fr.frameElement().catch(() => null);
        if (!el || (await el.evaluate((n) => !!n.closest(".w-board")).catch(() => true))) continue;
        opened = await fr.evaluate(() => (document.body?.innerText || "").trim().length > 0).catch(() => false);
        if (opened) break;
      }
    if (!opened) await page.waitForTimeout(250);
  }
  ok(opened, "Notes opens in a window and draws its view");
  ok((await page.locator(".approval-card, .approve-card").count()) === 0, "nothing asks the owner to approve anything");
  ok(errors.length === 0, "no page errors", errors.join(" | "));
} catch (e) {
  ok(false, "exception", String(e).split("\n")[0]);
} finally {
  if (browser) await browser.close().catch(() => {});
  if (web) web.kill();
  if (orch) orch.kill();
  rmSync(DIR, { recursive: true, force: true });
}
console.log(`\n${pass}/${pass + fail} checks passed`);
process.exit(fail ? 1 : 0);
