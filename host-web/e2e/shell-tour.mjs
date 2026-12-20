// A tour of the shell's chrome in a real browser, against a throwaway orchestrator: open every surface that
// needs no model and no installed app, and fail on any JavaScript error. It exists to exercise code paths the
// other scripts do not reach (the files viewer, the launcher, the bell, the activity chip, every Settings tab,
// the chat's tabs and search, the attach pill, the model picker, events arriving over the stream).
import { ISO_ENV } from "./iso.mjs";
import { chromium } from "playwright";
import { spawn } from "node:child_process";
import { fileURLToPath } from "node:url";

const HOST_WEB = fileURLToPath(new URL("..", import.meta.url));
const ORCH = fileURLToPath(new URL("../../orchestrator", import.meta.url));
const WEB_PORT = 8796,
  ORCH_PORT = 8896;

const orch = spawn(process.execPath, ["run.mjs"], { cwd: ORCH, env: { ...process.env, ...ISO_ENV, PORT: String(ORCH_PORT) } });
orch.stderr.on("data", () => {});
await new Promise((res, rej) => {
  const t = setTimeout(() => rej(new Error("orch timeout")), 10000);
  orch.stdout.on("data", (d) => d.toString().includes("orchestrator on") && (clearTimeout(t), res()));
});
const web = spawn(process.execPath, ["serve.mjs", String(WEB_PORT)], { cwd: HOST_WEB });
await new Promise((res, rej) => {
  const t = setTimeout(() => rej(new Error("web timeout")), 5000);
  web.stdout.on("data", (d) => d.toString().includes("serving at") && (clearTimeout(t), res()));
});

const errors = [],
  results = [];
const check = (n, c, e = "") => {
  results.push(!!c);
  console.log(`${c ? "ok  " : "FAIL"}  ${n}${e ? "  — " + e : ""}`);
};
const browser = await chromium.launch({ channel: "chrome", headless: true });
const ctx = await browser.newContext({ viewport: { width: 1300, height: 820 } });
await ctx.addInitScript((u) => {
  try {
    localStorage.setItem("orchUrl", u);
  } catch {}
}, `http://localhost:${ORCH_PORT}`);
const page = await ctx.newPage();
page.on("pageerror", (e) => errors.push("pageerror: " + e.message));
page.on("console", (m) => {
  if (m.type() === "error" && !/Failed to load resource|favicon|ServiceWorker|push/i.test(m.text())) errors.push("console: " + m.text());
});
const O = `http://localhost:${ORCH_PORT}`;
const post = (p, b) =>
  fetch(O + p, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(b) })
    .then((r) => r.json())
    .catch(() => null);
const step = async (name, fn) => {
  const before = errors.length;
  try {
    await fn();
    check(name, errors.length === before, errors.slice(before).join(" | "));
  } catch (e) {
    check(name, false, String(e).split("\n")[0] + " | " + errors.slice(before).join(" | "));
  }
};
const vis = (q) => page.locator(q).first().isVisible();

try {
  await page.goto(`http://localhost:${WEB_PORT}`, { waitUntil: "load" });
  await page.locator(".rail .wsitem").first().waitFor({ timeout: 10000 });
  await page.waitForTimeout(800);
  check("the shell boots without a JavaScript error", errors.length === 0, errors.join(" | "));

  await step("launcher opens and closes", async () => {
    await page.locator("#apps-btn").click();
    await page.locator("#launcher").waitFor({ state: "visible", timeout: 4000 });
    await page.locator("#launcher-close").click();
  });
  await step("files viewer opens and closes", async () => {
    await page.locator("#files-btn").click();
    await page.locator("#files").waitFor({ state: "visible", timeout: 4000 });
    await page.waitForTimeout(400);
    await page.locator("#files-close").click();
  });
  await step("the bell opens the inbox", async () => {
    await page.locator("#notif-btn").click();
    await page.waitForTimeout(300);
    if (!(await vis("#notif-panel"))) throw new Error("inbox not shown");
    await page.keyboard.press("Escape");
    await page.locator("body").click({ position: { x: 5, y: 400 } });
  });
  await step("the activity chip opens the feed", async () => {
    if (await vis("#activity-chip")) {
      await page.locator("#activity-chip").click();
      await page.waitForTimeout(300);
      await page.locator("body").click({ position: { x: 5, y: 400 } });
    }
  });
  await step("tile mode toggles twice", async () => {
    await page.locator("#tile-btn").click();
    await page.waitForTimeout(200);
    await page.locator("#tile-btn").click();
  });
  await step("chat: activity tab and back", async () => {
    await page.locator("#tab-act").click();
    await page.waitForTimeout(200);
    await page.locator("#tab-chat").click();
  });
  await step("chat: search opens, filters, closes", async () => {
    await page.locator("#may-search").click();
    await page.locator("#may-search-input").fill("xyz");
    await page.waitForTimeout(200);
    await page.locator("#may-search").click();
  });
  await step("chat: hide and show the panel", async () => {
    await page.locator("#may-hide").click();
    await page.waitForTimeout(300);
    await page.locator("#may-show").click();
    await page.waitForTimeout(300);
  });
  await step("chat: the model picker opens", async () => {
    if (await vis("#may-settings")) {
      await page.locator("#may-settings").click();
      await page.waitForTimeout(400);
      await page.keyboard.press("Escape");
      await page.locator("body").click({ position: { x: 5, y: 400 } });
    }
  });
  await step("chat: attaching a file shows the pill, clearing removes it", async () => {
    await page.locator("#attach-input").setInputFiles({ name: "note.txt", mimeType: "text/plain", buffer: Buffer.from("hello") });
    await page.waitForTimeout(300);
    if (!(await vis("#attach-pill"))) throw new Error("no attach pill");
    await page.locator("#attach-clear").click();
  });
  await step("every Settings tab renders", async () => {
    await page.locator(".rail-settings").click();
    await page.locator(".settings-tab").first().waitFor({ timeout: 5000 });
    const n = await page.locator(".settings-tab").count();
    if (n < 6) throw new Error(`only ${n} tabs`);
    for (let i = 0; i < n; i++) {
      await page.locator(".settings-tab").nth(i).click();
      await page.waitForTimeout(450);
    }
    await page.keyboard.press("Escape");
    if (await vis(".settings-box"))
      await page
        .locator('.settings-box [data-act="close"], .settings-close')
        .first()
        .click()
        .catch(() => {});
  });
  // Events from the orchestrator, as the page would get them during real use.
  await step("an activity line and a notification arrive over the stream", async () => {
    await post("/presence", { id: "tour", visible: true });
    await post("/push/test", {});
    await post("/settings/models", { master: "sonnet", builder: "sonnet" });
    await page.waitForTimeout(900);
    const dot = await page
      .locator("#notif-dot")
      .isVisible()
      .catch(() => false);
    const latest =
      (await page
        .locator("#notif-latest")
        .innerText()
        .catch(() => "")) || "";
    if (!dot && !latest) throw new Error("the test notification did not reach the bell");
  });
  // The same line twice more, right after itself: the feed keeps ONE entry with a count (an app that logs the
  // same words on every scheduled run filled the feed with them on the first real install).
  {
    await post("/settings/models", { master: "sonnet", builder: "sonnet" });
    await post("/settings/models", { master: "sonnet", builder: "sonnet" });
    await page.waitForTimeout(700);
    const feed = await page.evaluate(async () => {
      const { S } = await import("/js/state.js");
      const { actLine } = await import("/js/activity.js");
      const same = S.activity.filter((a) => a.kind === S.activity[0].kind && a.text === S.activity[0].text);
      return { entries: same.length, n: S.activity[0].n, line: actLine(S.activity[0]) };
    });
    check(
      "a line repeated three times in a row is one feed entry with a count",
      feed.entries === 1 && feed.n === 3 && / ×3$/.test(feed.line),
      JSON.stringify(feed),
    );
    const served = (await (await fetch(`${O}/activity`)).json()).items || [];
    check(
      "…and one entry in what the orchestrator serves",
      served[0]?.n === 3 && served[1]?.text !== served[0]?.text,
      JSON.stringify(served.slice(0, 2)),
    );
  }
  await step("chat docked at the bottom: a taller message box stays inside the window", async () => {
    const dockTo = async (side) => {
      await page.locator(".rail-settings").click();
      await page.locator(".settings-tab").nth(1).click();
      await page.locator(`.seg[data-setting="dock"] .seg-opt[data-value="${side}"]`).click();
      await page.locator('.settings-box [data-act="apply"]').click();
      await page.locator(`#os.dock-${side}`).waitFor({ timeout: 8000 });
      await page.waitForTimeout(800);
    };
    await dockTo("bottom");
    // The message box grows with the open app's chip or an attached file; the strip used to keep its fixed
    // height, so the box ran off the bottom of the window.
    const grown = await page.evaluate(async () => {
      const row = document.querySelector("#may-ctx");
      const chip = document.createElement("div");
      chip.style.cssText = "height:120px;width:120px";
      row.append(chip);
      row.hidden = false;
      await new Promise((r) => setTimeout(r, 500));
      const box = (q) => document.querySelector(q).getBoundingClientRect();
      const out = {
        composer: Math.round(box(".may-composer").bottom),
        may: Math.round(box("#may").bottom),
        window: innerHeight,
        thread: Math.round(box("#may-thread").height),
      };
      chip.remove();
      row.hidden = true;
      return out;
    });
    await dockTo("right");
    if (!(grown.composer <= grown.may && grown.may <= grown.window && grown.thread >= 60)) throw new Error(JSON.stringify(grown));
  });
  await step("a game waiting at its try-out checkpoint gets one card, not a second approval card", async () => {
    const waiting = {
      request_id: 777,
      kind: "checkpoint",
      bundleHash: "h",
      spec: { id: "tour-game", name: { en: "Tour Game" } },
      caps: {},
    };
    const n = await page.evaluate(async (w) => {
      const m = await import("/js/cards.js");
      m.checkpointCard({ ...w, status: "awaiting_feedback", preview: w.spec.id }); // the live result of the build
      m.approvalCard(w); // what a re-read of /pending used to add
      m.checkpointCard(w); // …and what it adds now
      const cards = [...document.querySelectorAll('[data-req="777"]')];
      const out = { cards: cards.length, refine: cards.filter((c) => c.querySelector(".a-note")).length };
      for (const c of cards) c.closest(".turn")?.remove();
      return out;
    }, waiting);
    if (n.cards !== 1 || n.refine !== 1) throw new Error(JSON.stringify(n));
  });
  await step("a workspace is added from the rail and removed again", async () => {
    await post("/workspace", { op: "new", name: "Tour" });
    await page.waitForTimeout(700);
    if ((await page.locator(".rail .wsitem", { hasText: "Tour" }).count()) !== 1) throw new Error("workspace not shown");
    await page.locator(".rail .wsitem", { hasText: "Tour" }).click();
    await page.waitForTimeout(400);
    await post("/workspace", { op: "delete", name: "Tour" });
    await page.waitForTimeout(600);
  });
  await step("reload restores the shell", async () => {
    await page.reload({ waitUntil: "load" });
    await page.locator(".rail .wsitem").first().waitFor({ timeout: 10000 });
    await page.waitForTimeout(600);
  });
  // A write the store refuses is said on screen (it used to be dropped without a word: what the app showed
  // was not saved, and nobody knew). Here: an app with no grant on the type it writes.
  {
    await page.evaluate(async () => {
      const m = await import("/js/app-host.js");
      await m.hDataCommit({ id: "tour-no-grant", name: { en: "Tour App" } }, [{ kind: "create", type: "tour_thing", data: { a: 1 } }]);
    });
    const said = await page
      .locator("#toasts .toast")
      .filter({ hasText: "Tour App" })
      .first()
      .innerText({ timeout: 3000 })
      .catch(() => "");
    check("a data write the store refuses is said on screen", /not saved/.test(said) && /grant|permission|tour_thing/i.test(said), said);
  }
  check("no JavaScript error during the whole tour", errors.length === 0, errors.join(" | "));
} catch (e) {
  check("exception", false, String(e).split("\n")[0] + " | errs: " + errors.join(" | "));
} finally {
  await browser.close();
  web.kill();
  orch.kill();
}
const failed = results.filter((r) => !r).length;
console.log(`\n${results.length - failed}/${results.length} checks passed`);
process.exit(failed ? 1 : 0);
