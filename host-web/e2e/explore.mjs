// Interactive probe: open an app like shot.mjs does, then USE it — press each clickable once, and after
// every press record what the screen shows, which net/ai calls it made, and any runtime error. Also measures
// the DOM (hard-clipped text, broken images, sideways overflow). The passive probe only saw the first frame,
// so anything that breaks on the second step (a tab that comes back empty, a button that throws) shipped.
//
// SAFE BY CONSTRUCTION: the probe runs against the owner's installed app, so every WRITE to the orchestrator
// (storage, data commits, files, connectors, chat…) is answered locally with a fake OK and never sent. Reads
// pass through. net/ai responses are recorded to a fixture file and replayed on later runs (no quota burn).
// Usage: node explore.mjs <appId> <outPng> [--fixtures <file.json>] [--max <n>]
import { launchBrowser } from "./browser.mjs";
import { createProbeGuard } from "./probe-guard.mjs";
import { spawn } from "node:child_process";
import { fileURLToPath } from "node:url";
import { readFileSync, writeFileSync } from "node:fs";

const argv = process.argv.slice(2);
const [appId, outPath] = argv;
const flag = (n) => {
  const i = argv.indexOf(n);
  return i >= 0 ? argv[i + 1] : null;
};
const FIX_PATH = flag("--fixtures");
const MAX_ACTS = Number(flag("--max")) || 10;
const HOST_WEB = fileURLToPath(new URL("..", import.meta.url));

let fixtures = {};
try {
  if (FIX_PATH) fixtures = JSON.parse(readFileSync(FIX_PATH, "utf8"));
} catch {}
let fixturesDirty = false;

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

const browser = await launchBrowser();
const guard = createProbeGuard({
  fixtures,
  onRecord: () => {
    fixturesDirty = true;
  },
});

// A FRESH browser context per open: the shell restores previously open windows from local state, and a
// restored window is not in capture mode (no tagged clickables, no capture log).
let page = null;
const sleep = (ms) => page.waitForTimeout(ms);
const allCap = [];
const readCap = async () => {
  try {
    return (await page.evaluate(() => (window.__reviewCapture && window.__reviewCapture()) || [])) || [];
  } catch {
    return [];
  }
};

const openApp = async () => {
  if (page)
    await page
      .context()
      .close()
      .catch(() => {});
  const ctx = await browser.newContext({ viewport: { width: 1100, height: 820 }, deviceScaleFactor: 1 });
  await ctx.route("**/*", guard);
  page = await ctx.newPage();
  await page.goto(`http://localhost:${port}`, { waitUntil: "load" });
  await sleep(700);
  await page.waitForFunction(() => typeof window.__openAppById === "function", { timeout: 8000 });
  await page.evaluate((id) => window.__openAppById(id, { capture: true }), appId);
  await page.locator(".app-pane").waitFor({ timeout: 8000 });
  await sleep(3800);
};

// The app's own frame: the non-main frame with the most tagged clickables (else the most text).
const appFrame = async () => {
  let best = null,
    score = -1;
  for (const f of page.frames()) {
    if (f === page.mainFrame()) continue;
    const s = await f
      .evaluate(() => document.querySelectorAll("[data-pai-act]").length * 1000 + (document.body ? document.body.innerText.length : 0))
      .catch(() => -1);
    if (s > score) {
      score = s;
      best = f;
    }
  }
  return best;
};

const SNAP = () => {
  const vis = (e) => {
    const r = e.getBoundingClientRect(),
      s = getComputedStyle(e);
    return r.width > 0 && r.height > 0 && s.visibility !== "hidden" && s.display !== "none";
  };
  const one = (s) =>
    String(s || "")
      .replace(/\s+/g, " ")
      .trim();
  const acts = [...document.querySelectorAll("[data-pai-act]")].filter(vis).map((e) => ({
    act: e.getAttribute("data-pai-act"),
    label: one(e.innerText || e.getAttribute("aria-label")).slice(0, 40),
    ext: e.tagName === "A" && e.target === "_blank",
  }));
  const clipped = [];
  for (const e of document.querySelectorAll("body *")) {
    if (clipped.length >= 6) break;
    if (!vis(e) || ![...e.childNodes].some((n) => n.nodeType === 3 && n.textContent.trim())) continue;
    const s = getComputedStyle(e);
    const cuts = s.overflowX !== "visible" || s.overflowY !== "visible";
    const scrolls = /auto|scroll/.test(s.overflowX + s.overflowY);
    const intended = (s.webkitLineClamp && s.webkitLineClamp !== "none") || s.textOverflow === "ellipsis";
    if (cuts && !scrolls && !intended && (e.scrollHeight > e.clientHeight + 3 || e.scrollWidth > e.clientWidth + 3))
      clipped.push(one(e.innerText).slice(0, 50));
  }
  // A control that SAYS it copies but carries no copy attribute (sdk.js tags the backed ones) does nothing.
  const deadCopy = [...document.querySelectorAll("button,[role=button],[data-pai-act]")]
    .filter(vis)
    .map((e) => ({ e, label: one(e.innerText || e.getAttribute("aria-label") || e.getAttribute("title")) }))
    .filter(
      (c) =>
        c.label.length <= 40 && /sao chép|copy/i.test(c.label) && !c.e.closest("[data-pai-copy]") && !c.e.querySelector("[data-pai-copy]"),
    )
    .map((c) => c.label)
    .slice(0, 4);
  const brokenImgs = [...document.querySelectorAll("img")].filter((i) => vis(i) && i.complete && i.naturalWidth === 0).length;
  return {
    text: one(document.body ? document.body.innerText : ""),
    acts,
    clipped,
    deadCopy,
    brokenImgs,
    overflowX: document.documentElement.scrollWidth > window.innerWidth + 4,
  };
};
// Apps that render in the shell itself (cards tier, canvas) have no app frame → read the app pane's own text.
const paneText = async () => {
  try {
    return (await page.locator(".app-pane").first().innerText()).replace(/\s+/g, " ").trim();
  } catch {
    return "";
  }
};
const snapshot = async (f) => {
  const s = (f ? await f.evaluate(SNAP).catch(() => null) : null) || {
    text: "",
    acts: [],
    clipped: [],
    deadCopy: [],
    brokenImgs: 0,
    overflowX: false,
  };
  if (!s.text) s.text = await paneText();
  return s;
};

// Wait until the screen and the capture log stop changing (a click may kick off a net/ai round-trip).
const settle = async (f) => {
  await sleep(600);
  let last = "",
    stable = 0;
  for (let i = 0; i < 14 && stable < 2; i++) {
    const sig = (await snapshot(f)).text + "|" + (await readCap()).length;
    stable = sig === last ? stable + 1 : 0;
    last = sig;
    await sleep(450);
  }
};

const out = { ok: false, cap: [], steps: [], dom: null, error: null };
try {
  await openApp();
  let frame = await appFrame();
  const home = await snapshot(frame);
  out.dom = { clipped: home.clipped, deadCopy: home.deadCopy, brokenImgs: home.brokenImgs, overflowX: home.overflowX };
  out.homeText = home.text.slice(0, 2000);
  try {
    await page.locator(".app-pane").screenshot({ path: outPath });
  } catch {}

  // Plan: each distinct action once, at most 3 per action family (text before the first ":"), MAX_ACTS total.
  const plan = [],
    perFam = {},
    seen = new Set();
  for (const a of home.acts) {
    if (a.ext || seen.has(a.act)) continue;
    seen.add(a.act);
    const fam = a.act.split(":")[0];
    perFam[fam] = (perFam[fam] || 0) + 1;
    if (perFam[fam] > 3) continue;
    plan.push(a);
    if (plan.length >= MAX_ACTS) break;
  }

  let capSeen = (await readCap()).length,
    reopens = 0;
  const drainCap = async () => {
    const c = await readCap();
    const fresh = c.slice(capSeen);
    capSeen = c.length;
    allCap.push(...fresh);
    return fresh;
  };
  await drainCap();

  for (const a of plan) {
    let cur = await snapshot(frame);
    if (!cur.acts.some((x) => x.act === a.act) && reopens < 4) {
      // an earlier press navigated away → start again from the app's first screen
      reopens++;
      await drainCap();
      await openApp();
      capSeen = 0;
      await drainCap();
      frame = await appFrame();
      cur = await snapshot(frame);
    }
    if (!cur.acts.some((x) => x.act === a.act)) {
      out.steps.push({ click: a.label || a.act, skipped: "control no longer on screen" });
      continue;
    }
    const before = cur.text;
    await frame
      .evaluate((act) => {
        const e = [...document.querySelectorAll("[data-pai-act]")].find((x) => x.getAttribute("data-pai-act") === act);
        if (e) e.click();
      }, a.act)
      .catch(() => {});
    await settle(frame);
    frame = await appFrame();
    const after = await snapshot(frame);
    const fresh = await drainCap();
    out.steps.push({
      click: a.label || a.act,
      act: a.act,
      changed: after.text !== before,
      beforeLen: before.length,
      afterLen: after.text.length,
      text: after.text.slice(0, 260),
      net: fresh
        .filter((c) => c.kind === "net")
        .map((c) => ({ url: c.url, ok: !!c.ok, status: c.status, error: c.error || null, body: String(c.body || "").slice(0, 160) })),
      ai: fresh.filter((c) => c.kind === "ai").length,
      errors: fresh.filter((c) => c.kind === "error").map((c) => String(c.message || "").slice(0, 200)),
      clipped: after.clipped,
      deadCopy: after.deadCopy,
      brokenImgs: after.brokenImgs,
    });
  }
  await drainCap();
  out.ok = true;
} catch (e) {
  out.error = String(e).split("\n")[0];
} finally {
  out.cap = allCap;
  try {
    writeFileSync(outPath + ".explore.json", JSON.stringify(out));
  } catch {}
  try {
    if (FIX_PATH && fixturesDirty) writeFileSync(FIX_PATH, JSON.stringify(fixtures));
  } catch {}
  await browser.close();
  server.kill();
}
console.log(out.ok ? `explore: ${out.steps.length} steps` : `explore FAIL ${out.error}`);
process.exit(out.ok ? 0 : 1);
