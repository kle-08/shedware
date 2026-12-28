// Tier-aware screenshot: open an app by id and shoot its window — works for view (iframe),
// canvas (game), card apps, AND widget-only apps (hidden from the launcher). Opens via the
// core's __openAppById hook (full handlers → net/ai mediated through the running orchestrator),
// not the launcher, so a net widget like a weather tile renders its real state.
// The app is LOOKED AT, nothing more: every write it makes (its storage, its data, a file, a network call
// that changes something) is answered locally and never reaches the orchestrator (probe-guard.mjs). Without
// that, the picture taken during a build ran the app for real before the owner ever opened it — an app that
// adds sample records on its first run stored its "samples added" mark there, and then opened empty.
// Usage: node shot.mjs <appId> <outPath> [port]  (port "0"/omitted = ephemeral)
// PAI_SHOT_SKIN=<path to a skin.js>: draw the shell with that look, as the owner's browser does. The look in use
// is a pointer in the OWNER'S browser; a fresh headless one has none and showed every app on the default dark
// palette, whatever the owner had applied. Beside the picture goes <outPath>.theme.json: the palette the app
// was actually handed (the OS colour variables) and whether it is a light one.
import { launchBrowser, SHELL_ENV, SHELL_HOST } from "./browser.mjs";
import { createProbeGuard } from "./probe-guard.mjs";
import { spawn } from "node:child_process";
import { fileURLToPath } from "node:url";
import { readFileSync, writeFileSync } from "node:fs";

const [appId, outPath, portArg] = process.argv.slice(2);
const HOST_WEB = fileURLToPath(new URL("..", import.meta.url));
const PORT = portArg !== undefined ? String(portArg) : "0"; // ephemeral → no stale-server clash

const server = spawn("node", ["serve.mjs", PORT], { cwd: HOST_WEB, env: { ...process.env, ...SHELL_ENV } });
const actualPort = await new Promise((res, rej) => {
  const t = setTimeout(() => rej(new Error("server timeout")), 5000);
  server.stdout.on("data", (d) => {
    const m = d.toString().match(/serving at http:\/\/localhost:(\d+)/);
    if (m) {
      clearTimeout(t);
      res(m[1]);
    }
  });
});

// PAI_CHROME_PATH points at an installed Chrome/Chromium (e.g. /usr/bin/google-chrome in the Docker image);
// falls back to channel:"chrome" on a normal host.
const browser = await launchBrowser();
const context = await browser.newContext({ viewport: { width: 1100, height: 820 }, deviceScaleFactor: 1 });
let skinSrc = "";
try {
  if (process.env.PAI_SHOT_SKIN) skinSrc = readFileSync(process.env.PAI_SHOT_SKIN, "utf8");
} catch {
  /* no such look: the default one */
}
if (skinSrc)
  await context.addInitScript((src) => {
    try {
      localStorage.setItem(
        "skin.versions",
        JSON.stringify([{ id: "owner-look", label: "owner", url: "x", status: "good", origin: "master" }]),
      );
      localStorage.setItem("skin.src.owner-look", src);
      localStorage.setItem("skin.active", JSON.stringify("owner-look"));
    } catch {}
  }, skinSrc);
// A test box points the shell at its own orchestrator (unset in normal use: the shell finds the one beside it).
if (process.env.PAI_SHOT_ORCH)
  await context.addInitScript((u) => {
    try {
      localStorage.setItem("orchUrl", u);
    } catch {}
  }, process.env.PAI_SHOT_ORCH);
await context.route("**/*", createProbeGuard({}));
const page = await context.newPage();
let ok = false;
try {
  await page.goto(`http://${SHELL_HOST}:${actualPort}`, { waitUntil: "load" });
  await page.waitForTimeout(700);
  await page.waitForFunction(() => typeof window.__openAppById === "function", { timeout: 8000 });
  await page.evaluate((id) => window.__openAppById(id, { capture: true }), appId);
  const pane = page.locator(".app-pane");
  await pane.waitFor({ timeout: 8000 });
  // Give the app time to render AND finish any net/ai round-trip (weather, etc.).
  await page.waitForTimeout(3800);
  await pane.screenshot({ path: outPath });
  try {
    const theme = await page.evaluate(() => {
      const cs = getComputedStyle(document.documentElement);
      const g = (n) => cs.getPropertyValue(n).trim();
      const t = { bg: g("--bg"), surface: g("--surface"), fg: g("--fg"), accent: g("--accent"), line: g("--line"), muted: g("--muted") };
      return { ...t, light: document.getElementById("os")?.classList.contains("light") || false };
    });
    writeFileSync(outPath + ".theme.json", JSON.stringify({ ...theme, look: skinSrc ? "the owner's" : "default" }));
  } catch {}
  // Sidecar: the app's actual runtime data (net responses, logs, errors) → lets the agent fix
  // data/parse bugs, not just visual symptoms.
  try {
    const cap = await page.evaluate(() => (window.__reviewCapture && window.__reviewCapture()) || []);
    writeFileSync(outPath + ".cap.json", JSON.stringify(cap));
  } catch {}
  ok = true;
  console.log("shot:", outPath);
} catch (e) {
  console.log("shot FAIL", String(e).split("\n")[0]);
} finally {
  await browser.close();
  server.kill();
}
process.exit(ok ? 0 : 1);
