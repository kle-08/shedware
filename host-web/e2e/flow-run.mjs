// Deterministic INTERACTION runner: open an app headless, drive its real DOM (inside the sandboxed app
// iframe) through a declarative flow, and assert. The flow is DATA (JSON the builder emits); this runner
// is fixed/trusted — so interaction coverage + regression checks stay kernel-side, not LLM-authored code.
//
// Usage:
//   node flow-run.mjs <appId> --introspect                 → list the app's buttons/inputs/text (to author a flow)
//   node flow-run.mjs <appId> --flow '<json>'              → run an inline flow
//   node flow-run.mjs <appId> --flow-file <path>           → run a flow from a file
//
// Flow JSON: { "name": "...", "steps": [ step, ... ] }  where step is one of:
//   { "fill": "text", "placeholder"?: "..." }   type into an input (by placeholder, else the first textbox)
//   { "click": "label" }                        click the element whose visible text contains "label"
//   { "expect": "substr" }                      the app's text, or what a field holds, must CONTAIN substr
//   { "expectGone": "substr" }                  the app's text must NOT contain substr
//   { "wait": 300 }                             pause ms
//   { "ticks": 3 }                              let N of the OS's one-second timer ticks go by (a timer, a countdown)
//
// The app runs BLANK and nothing it does is kept (probe-guard.mjs): it starts as a newly installed app would —
// no stored data, no storage — and its writes are answered locally. A flow is written against that state
// ("add the first item from the empty state"); run on the owner's own data it failed as soon as there was
// any, and what it added stayed in their data.
// --fixtures <file.json>: recorded network/AI answers to replay (read only).
//
// Waiting. The run is made on a server that may be busy (it comes right after a build), in a browser that starts
// cold. Each wait is for a condition, with a ceiling, never a fixed time: a working app goes on as soon as it is
// ready, and only one that never gets there is held for the whole ceiling. The app is ready when its frame shows
// anything (a view's first screen, a graphics app's canvas). A press waits for its element; `expect` and
// `expectGone` look again until the text is there (or gone). Only a shell that never came up is `unready` in the
// output: the flow could not be checked, which is not a fault of the app (probes.ts probeFlows). An app whose
// window does not open, that fails to start or that shows nothing is a failure, as a broken step is.
// PAI_FLOW_READY_MS and PAI_FLOW_STEP_MS lower the ceilings for the runner's own test.
//
// The app, not the owner's layout. The run opens the shell with the probe token, so the shell takes the owner's own
// settings, the place of the chat among them. A chat set to float covered half of the app's window, and a press on
// a control under it never landed (issue #194: Dev Tools, anh-hung-dai-viet, each "repaired"). So the run's shell
// state has the chat put away (dock "hidden"): the shell lays the windows out for that itself, as when the owner
// hides it, and a skin cannot bring it back. The other layers of the shell's that are not the app (the chat button,
// what it heard, toasts, the notice that no model is set up) are hidden. PAI_FLOW_TEST_SHELL (a file: the shell
// state to serve instead of the orchestrator's) is for the runner's own test only: a run the OS makes (it has the
// probe token) never reads it.
import { launchBrowser, probeHeaders, SHELL_ENV, SHELL_HOST } from "./browser.mjs";
import { createProbeGuard } from "./probe-guard.mjs";
import { spawn } from "node:child_process";
import { fileURLToPath } from "node:url";
import { readFileSync } from "node:fs";

const ms = (name, dflt) => Math.max(100, Number(process.env[name]) || dflt);
/** The longest wait for the shell and for the app's first screen. */
const READY_MS = ms("PAI_FLOW_READY_MS", 30000);
/** The longest wait for an element to press or fill, and for a text to appear or go. */
const STEP_MS = ms("PAI_FLOW_STEP_MS", 15000);
const EXPECT_MS = Math.min(STEP_MS, 10000);
/** An error's first lines: the call log under the first line says why an element could not be pressed. */
/**
 * An error's first line and the browser's reasons in it ("<div …> intercepts pointer events", "element is not
 * visible"), without the call log's steps, which come first and repeat: four lines of those were all the log kept,
 * and the reason was cut (issue #194).
 */
const STEP_LINE =
  /^(call log:|- (waiting for|locator resolved|attempting \w+ action|retrying \w+ action|element is visible|scrolling into view|done scrolling)|\d+ × )/i;
const why = (e) => {
  const lines = String(e)
    // eslint-disable-next-line no-control-regex
    .replace(/\u001b\[[0-9;]*m/g, "") // the terminal's colours Playwright adds
    .split("\n")
    .map((l) => l.trim())
    .filter(Boolean);
  const reasons = [...new Set(lines.slice(1).filter((l) => !STEP_LINE.test(l) && !/^- waiting \d+ms$/.test(l)))];
  return [lines[0], ...reasons].filter(Boolean).slice(0, 4).join(" / ").slice(0, 400);
};

/**
 * The shell's own layers that are not the app and stay on screen with the chat put away: hidden for the run. The ids
 * are repeated to outweigh a skin's own rules for them.
 */
const SHELL_COVERS =
  "#may-show#may-show#may-show, #voice-bubble#voice-bubble#voice-bubble, #toasts#toasts#toasts, " +
  "html body .model-notice.model-notice.model-notice { display: none !important; }";
/** The shell state the run's shell is given: the owner's (or the test's), with the chat put away. */
const withChatAway = (state) => {
  const settings = state && typeof state.settings === "object" && state.settings ? state.settings : {};
  const shown = settings.dock && settings.dock !== "hidden" ? settings.dock : settings.dockShown;
  return { ...state, settings: { ...settings, dock: "hidden", ...(shown ? { dockShown: shown } : {}) } };
};

/** A look into the page that may not answer (a frame busy in a loop): `fallback` once `ms` have passed. */
const bounded = (promise, ms, fallback) =>
  Promise.race([promise.catch(() => fallback), new Promise((r) => setTimeout(() => r(fallback), Math.max(0, ms)))]);

const argv = process.argv.slice(2);
const appId = argv[0];
const mode = argv.includes("--introspect") ? "introspect" : "run";
let flow = null;
const fi = argv.indexOf("--flow");
const ffi = argv.indexOf("--flow-file");
if (fi >= 0) flow = JSON.parse(argv[fi + 1]);
else if (ffi >= 0) flow = JSON.parse(readFileSync(argv[ffi + 1], "utf8"));

const HOST_WEB = fileURLToPath(new URL("..", import.meta.url));
/** What the flow itself waits (its `wait` and `ticks` steps), added to the run's limit. */
const flowWaits = (flow?.steps || []).reduce(
  (t, s) =>
    t +
    ("wait" in s ? Number(s.wait) || 200 : 0) +
    ("ticks" in s ? Math.max(1, Math.min(30, Math.round(Number(s.ticks) || 1))) * 1000 + 300 : 0),
  0,
);
/** The longest a whole run may take: past it, it says so and closes its browser itself (a frame stuck in a loop). */
const RUN_MS = ms("PAI_FLOW_RUN_MS", 4 * 60 * 1000) + flowWaits;
/** How far the run got: "start" until the app's first screen, then "steps" (the step running is `current`). */
let phase = "start";
let current = null;
let fixtures = {};
try {
  const fx = argv.indexOf("--fixtures");
  if (fx >= 0) fixtures = JSON.parse(readFileSync(argv[fx + 1], "utf8"));
} catch {}
const out = { appId, mode };
let ok = false;
let server = null;
let browser = null;
let ended = false;
/** Print the result once, close what was started, and exit. */
const finish = async () => {
  if (ended) return;
  ended = true;
  console.log(JSON.stringify(out, null, 2));
  await bounded(browser ? browser.close() : Promise.resolve(), 10000, null);
  server?.kill();
  process.exit(ok ? 0 : 1);
};
setTimeout(() => {
  out.ok = ok = false;
  const said = `the run did not finish in ${Math.round(RUN_MS / 1000)} s`;
  // Before the app's first screen nothing of the app was checked: the run could not be made (a slow browser).
  // During the steps, the step that was running is the one that did not finish.
  if (phase === "start") Object.assign(out, { unready: true, error: said });
  else {
    out.error = said;
    if (current && out.steps && !out.steps.some((x) => x.step === current)) out.steps.push({ step: current, ok: false, detail: said });
  }
  void finish();
}, RUN_MS).unref();
try {
  // The web server, the browser and the shell: a run that never gets past them could not check anything.
  const unready = (what) => Object.assign(new Error(what), { unready: true });
  // The app's own start: its window did not open, it did not start, or it showed nothing. Every flow would say so.
  const startupFail = (what) => Object.assign(new Error(what), { startup: true });
  server = spawn("node", ["serve.mjs", "0"], { cwd: HOST_WEB, env: { ...process.env, ...SHELL_ENV } });
  const port = await new Promise((res, rej) => {
    const t = setTimeout(() => rej(unready(`the web server did not start in ${READY_MS / 1000} s`)), READY_MS);
    server.stdout.on("data", (d) => {
      const m = d.toString().match(/serving at http:\/\/localhost:(\d+)/);
      if (m) {
        clearTimeout(t);
        res(m[1]);
      }
    });
  });
  // PAI_CHROME_PATH points at an installed Chrome/Chromium (e.g. /usr/bin/google-chrome in the Docker image,
  // where channel:"chrome" can't find it at the .deb path). Falls back to channel:"chrome" on a normal host.
  const launching = launchBrowser();
  browser = await bounded(
    launching.catch((e) => {
      throw unready("the browser did not start: " + why(e));
    }),
    READY_MS,
    null,
  );
  if (!browser) {
    launching.then((b) => b.close()).catch(() => {}); // one that comes up later is closed, not left running
    throw unready(`the browser did not start in ${READY_MS / 1000} s`);
  }
  // No service worker: its fetches would not pass through the routes below (the probe guard, the shell state).
  const ctx = await browser.newContext({ viewport: { width: 1100, height: 820 }, serviceWorkers: "block" });
  await ctx.route("**/*", createProbeGuard({ fixtures, blank: true }));
  const page = await ctx.newPage();
  const testShell = !process.env.PAI_PROBE_TOKEN && process.env.PAI_FLOW_TEST_SHELL;
  if (testShell) out.testShell = true; // said, so that the runner's test can see a real run did not read it
  await page.route(/\/shell\/state(\?|$)/, async (route) => {
    try {
      const req = route.request();
      // The runner's own test: a shell state an owner could have (a chat that floats over the app's window).
      const state = testShell
        ? JSON.parse(readFileSync(testShell, "utf8"))
        : await (await route.fetch({ headers: probeHeaders(req.url(), req.headers()) })).json();
      await route.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify(withChatAway(state)) });
    } catch {
      await route.fallback(); // the orchestrator did not answer: the shell sees that as it would
    }
  });
  await page.goto(`http://${SHELL_HOST}:${port}`, { waitUntil: "load", timeout: READY_MS }).catch((e) => {
    throw unready("the shell did not load: " + why(e));
  });
  await page
    .waitForFunction(() => typeof window.__openAppById === "function", { timeout: READY_MS })
    .catch(() => {
      throw unready(`the shell was not ready in ${READY_MS / 1000} s`);
    });
  await page.addStyleTag({ content: SHELL_COVERS });
  await page.evaluate((id) => window.__openAppById(id, { capture: true }), appId);
  await page
    .locator(".app-pane")
    .waitFor({ timeout: READY_MS })
    .catch(() => {
      // The shell was ready: a window that does not open is the app's (not installed, not readable).
      throw startupFail(`the app's window did not open in ${READY_MS / 1000} s`);
    });
  const frame = page.frameLocator(".app-pane iframe.app-frame");
  // The app's first screen: anything shown in its frame. A frame busy starting the app does not answer at all,
  // so each look is bounded by what is left of the ceiling.
  // An app that fails to start has its frame replaced by the shell's error view: a failure, with what it says.
  // A window still opening (its bundle fetched and checked) has no frame yet, and is waited for.
  const readyBy = Date.now() + READY_MS;
  for (;;) {
    const left = readyBy - Date.now();
    if (left <= 0) throw startupFail(`the app showed nothing in ${READY_MS / 1000} s`);
    if (await bounded(page.locator(".app-pane .state-error").count(), left, 0)) {
      const said = await bounded(page.locator(".app-pane .state-error").innerText(), 2000, "");
      throw startupFail("the app did not start: " + (String(said).replace(/\s+/g, " ").trim().slice(0, 200) || "error"));
    }
    const shown = await bounded(frame.locator("body *:visible").count(), left, 0);
    if (shown > 0) break;
    // A canvas app (tier cards) draws into its window itself, with no frame.
    if (await bounded(page.locator(".app-pane canvas:visible").count(), left, 0)) break;
    await page.waitForTimeout(200);
  }
  await page.waitForTimeout(300); // what it does right after its first screen (a fetch from the fixtures)
  phase = "steps";
  // The size the app's window was given: the same for every owner, whatever their layout.
  const box = await bounded(page.locator(".app-pane").boundingBox(), 2000, null);
  if (box) out.window = { w: Math.round(box.width), h: Math.round(box.height) };
  // Whether a service worker serves the page (it must not: its fetches pass by the routes above).
  out.serviceWorker = await bounded(
    page.evaluate(() => !!(navigator.serviceWorker && navigator.serviceWorker.controller)),
    2000,
    null,
  );
  /** The frame's text, or null when the frame did not answer (busy in a loop, gone): never taken as "no text". */
  const bodyText = async () => {
    try {
      return (await frame.locator("body").innerText({ timeout: 5000 })).replace(/\s+/g, " ").trim();
    } catch {
      return null;
    }
  };
  const NO_ANSWER = "the app's frame did not answer";
  // What the fields hold. Text typed into an input or a textarea is on the screen but not in the page's text:
  // an editor that kept "Hello notes" in its field failed `expect: "Hello notes"`, and the OS rebuilt a
  // working app twice over it (the Notes app on the first VM install, 2026-12-15).
  const fieldText = async () => {
    try {
      return (
        await bounded(
          frame
            .locator("input:not([type=password]):not([type=hidden]), textarea, select")
            .evaluateAll((els) => els.map((e) => (e.tagName === "SELECT" ? e.selectedOptions[0]?.textContent || "" : e.value || ""))),
          5000,
          [],
        )
      )
        .join(" ")
        .replace(/\s+/g, " ")
        .trim();
    } catch {
      return "";
    }
  };

  if (mode === "introspect") {
    out.buttons = await frame
      .locator("button, [role=button]")
      .allInnerTexts()
      .catch(() => []);
    out.inputs = await frame
      .locator("input, textarea")
      .evaluateAll((els) => els.map((e) => e.placeholder || e.type || "input"))
      .catch(() => []);
    out.text = (await bodyText()).slice(0, 300);
    ok = true;
  } else {
    out.flow = flow?.name || "(unnamed)";
    out.steps = [];
    for (const s of flow?.steps || []) {
      const r = { step: JSON.stringify(s) };
      current = r.step;
      try {
        if ("wait" in s) {
          await page.waitForTimeout(Number(s.wait) || 200);
          r.ok = true;
        } else if ("ticks" in s) {
          // The shell sends a tick-enabled app one tick a second: N ticks are N seconds of real time here.
          const n = Math.max(1, Math.min(30, Math.round(Number(s.ticks) || 1)));
          await page.waitForTimeout(n * 1000 + 300);
          r.ok = true;
        } else if ("fill" in s) {
          const loc = s.placeholder ? frame.getByPlaceholder(s.placeholder) : frame.locator("input, textarea").first();
          await loc.first().fill(String(s.fill), { timeout: STEP_MS });
          r.ok = true;
        } else if ("click" in s) {
          const target = frame.getByText(String(s.click), { exact: false });
          try {
            await target.first().click({ timeout: STEP_MS });
          } catch (e) {
            // Said apart for whoever reads it: no such text at all, or there but not pressable (covered, hidden).
            // -1: the frame did not answer, which says nothing about the element (a busy frame is not a missing one).
            const n = await bounded(target.count(), 5000, -1);
            throw new Error(
              n > 0
                ? `${n} element(s) show this text, none could be pressed: ${why(e)}`
                : n === 0
                  ? "no element shows this text"
                  : `the app's frame did not answer: ${why(e)}`,
            );
          }
          r.ok = true;
          await page.waitForTimeout(250);
        } else if ("expect" in s) {
          // Looked at again until it is there: an app may answer a press a moment later (a timer, a fetch).
          const want = String(s.expect);
          const by = Date.now() + EXPECT_MS;
          let txt = await bodyText();
          while (!(txt?.includes(want) || (await fieldText()).includes(want)) && Date.now() < by) {
            await page.waitForTimeout(200);
            txt = await bodyText();
          }
          r.ok = !!txt?.includes(want) || (await fieldText()).includes(want);
          if (!r.ok) r.detail = txt === null ? NO_ANSWER : "not found in: " + txt.slice(0, 160);
        } else if ("expectGone" in s) {
          // A frame that does not answer has not shown the text gone: it fails, as it would for `expect`.
          const gone = String(s.expectGone);
          const by = Date.now() + EXPECT_MS;
          let txt = await bodyText();
          while ((txt === null || txt.includes(gone)) && Date.now() < by) {
            await page.waitForTimeout(200);
            txt = await bodyText();
          }
          r.ok = txt !== null && !txt.includes(gone);
          if (!r.ok) r.detail = txt === null ? NO_ANSWER : "still present";
        } else {
          r.ok = false;
          r.detail = "unknown step";
        }
      } catch (e) {
        r.ok = false;
        r.detail = why(e);
      }
      out.steps.push(r);
      if (!r.ok) break; // stop at first failure (that's the regression point)
    }
    out.ok = out.steps.length > 0 && out.steps.every((s) => s.ok);
    ok = out.ok;
  }
} catch (e) {
  out.error = why(e);
  if (e?.unready) out.unready = true;
  if (e?.startup) out.startup = true;
}
await finish();
