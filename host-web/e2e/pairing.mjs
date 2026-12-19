// Pairing in a real browser: the first browser is paired silently; a second browser is NOT (it can no longer
// replace the first one's key), is asked for the one-time code when it needs to sign something, and is paired
// once the code from the orchestrator's terminal is typed in.
import { ISO_ENV } from "./iso.mjs";
import { chromium } from "playwright";
import { spawn } from "node:child_process";
import { fileURLToPath } from "node:url";

const HOST_WEB = fileURLToPath(new URL("..", import.meta.url));
const ORCH = fileURLToPath(new URL("../../orchestrator", import.meta.url));
const WEB_PORT = 8797,
  ORCH_PORT = 8897,
  O = `http://localhost:${ORCH_PORT}`;

let log = "";
const orch = spawn(process.execPath, ["run.mjs"], {
  cwd: ORCH,
  env: { ...process.env, ...ISO_ENV, PAI_AUTH: "on", PORT: String(ORCH_PORT) },
});
orch.stdout.on("data", (d) => (log += d));
orch.stderr.on("data", (d) => (log += d));
await new Promise((res, rej) => {
  const t = setTimeout(() => rej(new Error("orch timeout")), 10000);
  const iv = setInterval(() => {
    if (log.includes("orchestrator on")) {
      clearTimeout(t);
      clearInterval(iv);
      res();
    }
  }, 50);
});
const web = spawn(process.execPath, ["serve.mjs", String(WEB_PORT)], { cwd: HOST_WEB });
await new Promise((res, rej) => {
  const t = setTimeout(() => rej(new Error("web timeout")), 5000);
  web.stdout.on("data", (d) => d.toString().includes("serving at") && (clearTimeout(t), res()));
});

const results = [];
const check = (n, c, e = "") => {
  results.push(!!c);
  console.log(`${c ? "ok  " : "FAIL"}  ${n}${c || !e ? "" : "  — " + e}`);
};
const browser = await chromium.launch({ channel: "chrome", headless: true });
const open = async ({ waitForShell = true } = {}) => {
  const ctx = await browser.newContext({ viewport: { width: 1100, height: 720 } });
  await ctx.addInitScript((u) => {
    try {
      localStorage.setItem("orchUrl", u);
    } catch {}
  }, O);
  const page = await ctx.newPage();
  await page.goto(`http://localhost:${WEB_PORT}`, { waitUntil: "load" });
  if (waitForShell) {
    await page.locator(".rail .wsitem").first().waitFor({ timeout: 10000 });
    await page.waitForTimeout(600);
  }
  return page;
};
const pubOf = (page) => page.evaluate(async () => (await import("/js/device.js")).devicePublicKeyPem());
const pairState = async (pub) =>
  (
    await fetch(O + "/pair", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ device_pub: pub }) })
  ).json();
const lastCode = () => {
  const m = [...log.matchAll(/enter this code on it: ([A-Z2-9]{4}-[A-Z2-9]{4})/g)].pop();
  return m ? m[1] : null;
};

try {
  const first = await open();
  check(
    "the first browser is paired without being asked anything",
    (await pairState(await pubOf(first))).already === true && (await first.locator("#pair-code-dialog").count()) === 0,
  );
  // With a device paired, the API needs a session: the shell opened one by itself (it signed a challenge).
  check("without a session the API now refuses", (await fetch(O + "/builds")).status === 401);
  await first.reload({ waitUntil: "load" });
  await first.locator(".rail .wsitem").first().waitFor({ timeout: 10000 });
  check(
    "…yet the first browser's shell keeps working after a reload, with nothing typed",
    (await first.locator("#pair-code-dialog").count()) === 0,
  );
  const events = await first.evaluate(
    (u) =>
      new Promise((res) => {
        const es = new EventSource(u + "/events", { withCredentials: true });
        es.onopen = () => {
          es.close();
          res("open");
        };
        es.onerror = () => {
          es.close();
          res("refused");
        };
      }),
    O,
  );
  check("its event stream is accepted (the session cookie)", events === "open", events);

  // A second browser is not one of the owner's devices: it gets the "not paired" screen (not safe mode) and
  // is asked for the code.
  const second = await open({ waitForShell: false });
  await second.locator("#pair-code-dialog").waitFor({ timeout: 8000 });
  const pub2 = await pubOf(second);
  check(
    "a second browser gets the 'not paired' screen and is asked for the code",
    (await second.locator("#pair-locked").count()) === 1 && (await pairState(pub2)).needs_code === true,
  );

  // The owner does not have to look at a terminal: the paired browser asks whether to show the code, and
  // shows it once the owner confirmed there (a signature of that device). A session alone never gets the code:
  // not from the device list, not from the inbox, not from the event that announced the request.
  await first.getByRole("button", { name: /Confirm|Xác nhận/ }).waitFor({ timeout: 6000 });
  check("the paired browser does not show the code before the owner confirms", (await first.locator("#pair-show-code").count()) === 0);
  const before = await first.evaluate(async (u) => {
    const get = async (p) => JSON.stringify(await (await fetch(u + p)).json());
    return (await get("/devices")) + (await get("/notifications"));
  }, O);
  check("…and neither the device list nor the inbox carries it (AUDIT.md S29)", !before.includes(lastCode()), before.slice(0, 200));
  const refused = await first.evaluate(
    async (u) =>
      (
        await fetch(u + "/devices/code", {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ signature: "1700000000000." + "A".repeat(86) }),
        })
      ).json(),
    O,
  );
  check("…and asking for it without this device's signature is refused", refused.ok === false && !refused.code, JSON.stringify(refused));
  await first.getByRole("button", { name: /Confirm|Xác nhận/ }).click();
  await first.locator("#pair-show-code").waitFor({ timeout: 6000 });
  const shown = (await first.locator("#pair-show-code").innerText()).trim();
  check(
    "after the owner confirms, the paired browser shows the code the new device needs",
    /^[A-Z2-9]{4}-[A-Z2-9]{4}$/.test(shown) && shown === lastCode(),
    `${shown} vs ${lastCode()}`,
  );

  await second.locator("#pair-code-input").fill("AAAA-AAAA");
  await second.locator("#pair-code-ok").click();
  await second.locator("#pair-code-dialog").waitFor({ timeout: 5000 });
  await second.waitForTimeout(300);
  check("a wrong code is refused and the dialog asks again", (await pairState(pub2)).needs_code === true);
  await second.locator("#pair-code-input").fill(shown);
  await second.locator("#pair-code-ok").click();
  await second.locator(".rail .wsitem").first().waitFor({ timeout: 12000 });
  check(
    "the right code pairs the second browser and its shell loads by itself",
    (await pairState(pub2)).already === true && (await second.locator("#pair-locked").count()) === 0,
  );
  await first.waitForTimeout(600);
  check("the code dialog on the first browser closes once the device is paired", (await first.locator("#pair-show").count()) === 0);

  // Settings → Devices on the first browser: both devices, the next code, and removing the second one.
  await first.locator(".rail-settings").click();
  await first.locator('.settings-tab[data-tab="devices"]').click();
  await first.locator("#dev-code-show").waitFor({ timeout: 6000 });
  const rows = await first.locator("[data-device]").count();
  await first.locator("#dev-code-show").click();
  await first.getByRole("button", { name: /Confirm|Xác nhận/ }).click();
  await first.locator("#dev-code:not([hidden])").waitFor({ timeout: 6000 });
  const next = (await first.locator("#dev-code").innerText()).trim();
  check(
    "Settings → Devices lists both devices and, on the owner's confirmation, shows a new code (the old one is spent)",
    rows === 2 && /^[A-Z2-9]{4}-[A-Z2-9]{4}$/.test(next) && next !== shown,
    `${rows} rows, ${next}`,
  );
  const other = first
    .locator("[data-device]")
    .filter({ hasNotText: /this device|máy này/ })
    .first();
  await other.locator("button").click();
  await first.getByRole("button", { name: /Confirm|Xác nhận/ }).click();
  await first.waitForTimeout(900);
  check(
    "the removed device is no longer paired",
    (await pairState(pub2)).needs_code === true && (await first.locator("[data-device]").count()) === 1,
  );
  // Its next request is refused, so its shell asks for a code again (fired without waiting: the request
  // itself stays pending behind that dialog).
  await second.evaluate((u) => {
    fetch(u + "/builds").catch(() => {});
  }, O);
  const asked = await second
    .locator("#pair-code-dialog")
    .waitFor({ timeout: 8000 })
    .then(
      () => true,
      () => false,
    );
  check("…and its session ended at once: it is asked for a code again", asked);
  // A browser that never gets paired (an incognito window, say) must stay on the "not paired" screen. It used
  // to end up in safe mode once the presentation's boot deadline (10 s) passed.
  const third = await open({ waitForShell: false });
  await third.locator("#pair-code-dialog").waitFor({ timeout: 8000 });
  await third.keyboard.press("Escape");
  await third.waitForTimeout(11500);
  const text3 = await third.locator("body").innerText();
  check(
    "an unpaired browser stays on the 'not paired' screen, not safe mode",
    (await third.locator("#pair-locked").count()) === 1 && !/Safe mode|Chế độ an toàn/.test(text3),
    text3.slice(0, 120),
  );
  check("the first browser is still paired", (await pairState(await pubOf(first))).already === true);

  // A headless check the orchestrator starts (widget fit, flow run, screenshot) is a browser with NO paired
  // key: all it has is a token on its requests (e2e/browser.mjs). It must get the shell, not the pairing
  // screen — when it got the pairing screen, every check of an installed app failed and the OS "repaired"
  // apps that were fine. The token here is the first browser's session token (the probe token never leaves
  // the orchestrator process); to the orchestrator both are just a valid token.
  const tokenSeen = first.waitForRequest((r) => r.url().startsWith(O + "/builds") && !!r.headers().authorization, { timeout: 8000 });
  await first.evaluate((u) => fetch(u + "/builds"), O);
  const token = (await tokenSeen).headers().authorization.slice(7);
  const health = (t) => fetch(O + "/health", t ? { headers: { authorization: `Bearer ${t}` } } : {}).then((r) => r.json());
  check(
    "/health tells a caller whether the token it sent is good",
    (await health(token)).session === true && (await health("")).session === false && (await health("not-a-token")).session === false,
  );
  process.env.PAI_PROBE_TOKEN = token;
  process.env.PAI_PROBE_ORCH_PORT = String(ORCH_PORT);
  const { launchBrowser } = await import("./browser.mjs");
  const probeBrowser = await launchBrowser();
  try {
    const pctx = await probeBrowser.newContext({ viewport: { width: 1100, height: 720 } });
    await pctx.addInitScript((u) => {
      try {
        localStorage.setItem("orchUrl", u);
      } catch {}
    }, O);
    // A probe script that looks at every request (explore.mjs) lets them pass with fallback(): the token is
    // still added. (With continue() it was dropped, and the app's network calls came back "a session is required".)
    await pctx.route("**/*", (route) => route.fallback());
    const probe = await pctx.newPage();
    await probe.goto(`http://localhost:${WEB_PORT}`, { waitUntil: "load" });
    const shellUp = await probe
      .waitForFunction(() => typeof window.__openAppById === "function", { timeout: 10000 })
      .then(
        () => true,
        () => false,
      );
    check(
      "a probe browser (a token on its requests, no paired key) gets the shell, not the pairing screen",
      shellUp && (await probe.locator("#pair-locked").count()) === 0 && (await probe.locator("#pair-code-dialog").count()) === 0,
    );
    const builds = await probe.evaluate(async (u) => (await fetch(u + "/builds")).status, O);
    check("…and its calls to the orchestrator are accepted", builds === 200, String(builds));
  } finally {
    await probeBrowser.close();
  }
} catch (e) {
  check("exception", false, String(e).split("\n")[0]);
} finally {
  await browser.close();
  web.kill();
  orch.kill();
}
const failed = results.filter((r) => !r).length;
console.log(`\n${results.length - failed}/${results.length} checks passed`);
process.exit(failed ? 1 : 0);
