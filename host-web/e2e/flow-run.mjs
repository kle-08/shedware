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
import { launchBrowser } from "./browser.mjs";
import { createProbeGuard } from "./probe-guard.mjs";
import { spawn } from "node:child_process";
import { fileURLToPath } from "node:url";
import { readFileSync } from "node:fs";

const argv = process.argv.slice(2);
const appId = argv[0];
const mode = argv.includes("--introspect") ? "introspect" : "run";
let flow = null;
const fi = argv.indexOf("--flow");
const ffi = argv.indexOf("--flow-file");
if (fi >= 0) flow = JSON.parse(argv[fi + 1]);
else if (ffi >= 0) flow = JSON.parse(readFileSync(argv[ffi + 1], "utf8"));

const HOST_WEB = fileURLToPath(new URL("..", import.meta.url));
const server = spawn("node", ["serve.mjs", "0"], { cwd: HOST_WEB });
const port = await new Promise((res, rej) => {
  const t = setTimeout(() => rej(new Error("server timeout")), 5000);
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
const browser = await launchBrowser();
let fixtures = {};
try {
  const fx = argv.indexOf("--fixtures");
  if (fx >= 0) fixtures = JSON.parse(readFileSync(argv[fx + 1], "utf8"));
} catch {}
const ctx = await browser.newContext({ viewport: { width: 1100, height: 820 } });
await ctx.route("**/*", createProbeGuard({ fixtures, blank: true }));
const page = await ctx.newPage();
const out = { appId, mode };
let ok = false;
try {
  await page.goto(`http://localhost:${port}`, { waitUntil: "load" });
  await page.waitForFunction(() => typeof window.__openAppById === "function", { timeout: 8000 });
  await page.evaluate((id) => window.__openAppById(id, { capture: true }), appId);
  await page.locator(".app-pane").waitFor({ timeout: 8000 });
  await page.waitForTimeout(1500); // let the app render + any net/ai settle
  const frame = page.frameLocator(".app-pane iframe.app-frame");
  const bodyText = async () => {
    try {
      return (await frame.locator("body").innerText()).replace(/\s+/g, " ").trim();
    } catch {
      return "";
    }
  };
  // What the fields hold. Text typed into an input or a textarea is on the screen but not in the page's text:
  // an editor that kept "Hello notes" in its field failed `expect: "Hello notes"`, and the OS rebuilt a
  // working app twice over it (the Notes app on the first VM install, 2026-12-15).
  const fieldText = async () => {
    try {
      return (
        await frame
          .locator("input:not([type=password]):not([type=hidden]), textarea, select")
          .evaluateAll((els) => els.map((e) => (e.tagName === "SELECT" ? e.selectedOptions[0]?.textContent || "" : e.value || "")))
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
          await loc.first().fill(String(s.fill), { timeout: 4000 });
          r.ok = true;
        } else if ("click" in s) {
          await frame.getByText(String(s.click), { exact: false }).first().click({ timeout: 4000 });
          r.ok = true;
          await page.waitForTimeout(250);
        } else if ("expect" in s) {
          const txt = await bodyText();
          r.ok = txt.includes(String(s.expect)) || (await fieldText()).includes(String(s.expect));
          if (!r.ok) r.detail = "not found in: " + txt.slice(0, 160);
        } else if ("expectGone" in s) {
          const txt = await bodyText();
          r.ok = !txt.includes(String(s.expectGone));
          if (!r.ok) r.detail = "still present";
        } else {
          r.ok = false;
          r.detail = "unknown step";
        }
      } catch (e) {
        r.ok = false;
        r.detail = String(e).split("\n")[0];
      }
      out.steps.push(r);
      if (!r.ok) break; // stop at first failure (that's the regression point)
    }
    out.ok = out.steps.length > 0 && out.steps.every((s) => s.ok);
    ok = out.ok;
  }
} catch (e) {
  out.error = String(e).split("\n")[0];
} finally {
  console.log(JSON.stringify(out, null, 2));
  await browser.close();
  server.kill();
}
process.exit(ok ? 0 : 1);
