// Headless GATE for a candidate skin (S5 Phase 3b). Given a skin.js path, load it as the
// active skin in a real shell (against a throwaway orchestrator) and verify it BOOTS: it
// loads + builds (the pointer stays on the candidate, i.e. no auto-revert), renders the rail
// + stage, keeps the kernel command bar, and triggers no CSP violation or page error. Prints
// It must also FOLLOW THE OWNER'S DARK/LIGHT SETTING: the home is measured in both modes (look-modes.mjs), and
// a look that is equally bright in both, or whose text cannot be read in one, fails. And it must LET THE OWNER'S
// WALLPAPER PICTURE SHOW: with a picture chosen, a look that covers the picture layer fails (look-wallpaper.mjs). Prints
// a single JSON line {ok, reason}. Used by skin-builder before a skin is ever offered.
//   usage: node skin-gate.mjs <path-to-skin.js>
// A skin that passes also gets a small picture of itself, `_gate_preview.jpg` beside it (look-preview.mjs).
//   PAI_GATE_MODE_SHOTS=<folder> also saves mode-dark.png and mode-light.png there (to look at a verdict).
import { ISO_ENV } from "./iso.mjs";
import { launchBrowser } from "./browser.mjs";
import { installFixtureWidgets } from "./fixture-widgets.mjs";
import { measureLook, modeProblems } from "./look-modes.mjs";
import { measureWallpaper, wallpaperProblems } from "./look-wallpaper.mjs";
import { CHAT_ASKS, chatProblems, measureChat } from "./look-chat.mjs";
import { savePreview } from "./look-preview.mjs";
import { spawn } from "node:child_process";
import { fileURLToPath } from "node:url";
import { cpSync, lstatSync, rmSync, mkdirSync } from "node:fs";
import { homedir } from "node:os";
import { join, dirname } from "node:path";

const out = (o) => {
  console.log(JSON.stringify(o));
};
const skinPath = process.argv[2];
if (!skinPath) {
  out({ ok: false, reason: "no skin path" });
  process.exit(1);
}

const HOST_WEB = fileURLToPath(new URL("..", import.meta.url));
const ORCH = fileURLToPath(new URL("../../orchestrator", import.meta.url));
// The node that runs this script (its prefix also holds jco) — never a path from one machine.
const JCO = process.execPath.replace(/\/bin\/node$/, "");
const WEB_PORT = 8802,
  ORCH_PORT = 8803,
  DB = "/tmp/pai-skin-gate.db";
// The candidate is served the way every real skin is: by the orchestrator, from its presentations folder (here
// the throwaway one). It used to be copied under the web root, which the web server stopped serving on
// 2026-12-12 (S17): the shell got a 404, quietly showed the baseline look, and every skin "passed" the gate
// while the vision review saw no change at all (the freelance playthrough).
const CANDIDATE_ID = "gate-candidate";
const SERVED = join(ISO_ENV.PAI_DATA_DIR, "registry", "presentations", CANDIDATE_ID, "skin.js");

rmSync(DB, { force: true });
mkdirSync(dirname(SERVED), { recursive: true });
// A skin is a file. A link in its place would be copied from wherever it points, with this process's access.
if (!lstatSync(skinPath).isFile()) {
  console.log(JSON.stringify({ ok: false, reason: "the skin is not a plain file" }));
  process.exit(1);
}
cpSync(skinPath, SERVED);

let orch, web, browser;
const cleanup = () => {
  try {
    browser?.close();
  } catch {}
  try {
    web?.kill();
  } catch {}
  try {
    orch?.kill();
  } catch {}
  rmSync(DB, { force: true });
  rmSync(SERVED, { force: true });
  rmSync("/tmp/pai-skin-gate.pub", { force: true });
};

try {
  orch = spawn(`${JCO}/bin/node`, ["run.mjs"], {
    cwd: ORCH,
    env: {
      ...process.env,
      ...ISO_ENV,
      PORT: String(ORCH_PORT),
      PAI_DB: DB,
      PAI_NO_SERVICES: "1",
      PAI_DEVICE_PUB: "/tmp/pai-skin-gate.pub",
      PATH: `${JCO}/bin:${process.env.PATH}`,
    },
  });
  orch.stderr.on("data", () => {});
  await new Promise((res, rej) => {
    const t = setTimeout(() => rej(new Error("orch timeout")), 8000);
    orch.stdout.on("data", (d) => d.toString().includes("orchestrator on") && (clearTimeout(t), res()));
  });
  // The web server shows this box's apps and keys (PAI_WEB_DIR), not the machine's.
  web = spawn("node", ["serve.mjs", String(WEB_PORT)], { cwd: HOST_WEB, env: { ...process.env, PAI_WEB_DIR: ISO_ENV.PAI_WEB_DIR } });
  await new Promise((res, rej) => {
    const t = setTimeout(() => rej(new Error("web timeout")), 5000);
    web.stdout.on("data", (d) => d.toString().includes("serving at") && (clearTimeout(t), res()));
  });

  // Two widget tiles on the throwaway home, so the screenshot shows how the skin sits with apps that paint
  // their own opaque card (an EMPTY home hides whether a tile restyle is visible under the apps at all). They
  // are fixtures, installed and signed by THIS box (host-web/e2e/fixtures/widgets): the gate never borrows the
  // apps installed on the machine it runs on — they differ per machine, and the owner's are in his language.
  try {
    const widgets = await installFixtureWidgets();
    const st = await (await fetch(`http://localhost:${ORCH_PORT}/shell/state`)).json();
    const home = (st.workspaces || []).find((w) => w.kind === "home");
    if (home) {
      const panels = widgets.map((w, i) => ({ id: `w-gate${i}`, source: { app: w.id }, title: w.title, size: w.size }));
      await fetch(`http://localhost:${ORCH_PORT}/shell/commit`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ ops: [{ kind: "patch", id: home.id, patch: { panels } }] }),
      });
    }
  } catch (e) {
    console.error("gate: the fixture widgets were not installed — " + String(e).split("\n")[0]);
  }

  browser = await launchBrowser();
  const ctx = await browser.newContext({ viewport: { width: 1440, height: 900 } }); // ~real screen so wide-layout overlaps show
  await ctx.addInitScript(
    (o) => {
      try {
        localStorage.setItem("orchUrl", o.orch);
        localStorage.setItem("pres.readyMs", "4000");
        localStorage.setItem(
          "skin.versions",
          JSON.stringify([
            { id: "candidate", label: "Candidate", url: `${o.orch}/presentations/${o.id}/skin.js`, status: "unknown", origin: "gate" },
          ]),
        );
        localStorage.setItem("skin.active", JSON.stringify("candidate"));
      } catch {}
    },
    { orch: `http://localhost:${ORCH_PORT}`, id: CANDIDATE_ID },
  );
  const page = await ctx.newPage();
  const errs = [];
  // Did the shell actually fetch the candidate? A gate that never loaded it passed every skin for two days.
  let fetched = 0;
  page.on("response", (r) => {
    if (r.url().includes(`/presentations/${CANDIDATE_ID}/skin.js`)) fetched = r.status();
  });
  page.on("pageerror", (e) => errs.push("pageerror: " + e.message));
  page.on("console", (m) => {
    const t = m.text();
    if (m.type() === "error" && /Content Security Policy|securitypolicy/i.test(t)) errs.push("csp: " + t);
    // The shell keeps the choice but shows the baseline when the skin cannot be loaded: that is a failure here.
    if (/\[skin\] candidate did not load/.test(t)) errs.push("the skin did not load: " + t.slice(0, 160));
  });

  await page.goto(`http://localhost:${WEB_PORT}`, { waitUntil: "load" });
  // The candidate must render the rail (workspaces exist via the orchestrator seed).
  await page.locator(".rail .wsitem").first().waitFor({ timeout: 12000 });
  // Let the pinned widget tiles mount their app iframes + paint (so the shot shows the real home,
  // apps-over-tile and all). Best-effort: don't fail the gate if no widgets rendered.
  try {
    await page.locator(".soft-app .app-frame").first().waitFor({ timeout: 6000 });
  } catch {}
  await page.waitForTimeout(3200);
  const active = await page.evaluate(() => JSON.parse(localStorage.getItem("skin.active") || '"baseline"'));
  const stageRendered = await page.evaluate(() => (document.querySelector("#stage")?.className || "stage") !== "stage");
  const cmdBar = (await page.locator("#say-input").count()) === 1;

  const reasons = [];
  if (fetched !== 200) reasons.push(`the skin file was not served (${fetched || "never requested"})`);
  if (active !== "candidate") reasons.push("reverted (did not load/build)");
  if (!stageRendered) reasons.push("stage not rendered");
  if (!cmdBar) reasons.push("command bar missing");
  if (errs.length) reasons.push(errs.slice(0, 2).join(" | "));
  // Screenshot (for the vision critique the builder runs next) — structural pass only.
  let shot = "";
  if (reasons.length === 0) {
    try {
      shot = join(dirname(skinPath), "_gate_shot.png");
      await page.screenshot({ path: shot, fullPage: false });
    } catch {
      shot = "";
    }
  }
  // Both modes, as the owner would switch them in Settings: a patch on the shell entity, then a reload.
  let modes = null;
  let wallpaper = null;
  let preview = "";
  const chat = {};
  if (reasons.length === 0) {
    const post = async (path, body) =>
      (
        await fetch(`http://localhost:${ORCH_PORT}${path}`, {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify(body),
        })
      ).json();
    const sid = (await post("/shell/query", { filter: { type: "shell", limit: 1 } })).items?.[0]?.id;
    const lab = await browser.newPage();
    const inMode = async (theme) => {
      await post("/shell/commit", { ops: [{ kind: "patch", id: sid, patch: { theme } }] });
      await page.reload({ waitUntil: "load" });
      await page.locator(".rail .wsitem").first().waitFor({ timeout: 12000 });
      await page.waitForTimeout(2200);
      if (process.env.PAI_GATE_MODE_SHOTS) await page.screenshot({ path: join(process.env.PAI_GATE_MODE_SHOTS, `mode-${theme}.png`) });
      return measureLook(page, lab);
    };
    const light = await inMode("light");
    const dark = await inMode("dark");
    // The picture the owner picks this look by: taken the same way for every skin (dark mode, the background of a
    // new install), so that they can be compared. Never a reason to refuse a skin.
    try {
      preview = await savePreview(page, lab, join(dirname(skinPath), "_gate_preview.jpg"));
    } catch {}
    modes = { dark, light };
    reasons.push(...modeProblems(dark, light));
    // A wallpaper picture, as the owner would choose one: the same kind of patch. The id names no stored picture;
    // the check paints the picture layer itself.
    await post("/shell/commit", { ops: [{ kind: "patch", id: sid, patch: { background: "image:gate-wallpaper" } }] });
    await page.reload({ waitUntil: "load" });
    await page.locator(".rail .wsitem").first().waitFor({ timeout: 12000 });
    await page.waitForTimeout(2200);
    wallpaper = await measureWallpaper(page, lab);
    if (process.env.PAI_GATE_MODE_SHOTS) await page.screenshot({ path: join(process.env.PAI_GATE_MODE_SHOTS, "wallpaper.png") });
    reasons.push(...wallpaperProblems(wallpaper));
    // The chat panel, put where the owner or the assistant may put it: the look must leave it there (look-chat.mjs).
    // The first place that fails is enough to say: the others would repeat it.
    await post("/shell/commit", { ops: [{ kind: "patch", id: sid, patch: { background: "none" } }] });
    for (const ask of CHAT_ASKS) {
      await post("/shell/commit", { ops: [{ kind: "patch", id: sid, patch: ask.patch }] });
      await page.waitForTimeout(1200);
      const seen = await measureChat(page);
      chat[ask.name] = seen;
      const wrong = chatProblems(ask, seen);
      if (wrong.length) {
        reasons.push(...wrong);
        break;
      }
    }
  }
  out({
    ok: reasons.length === 0,
    reason: reasons.join("; ") || "ok",
    active,
    stageRendered,
    cmdBar,
    shot,
    preview,
    modes,
    wallpaper,
    chat,
  });
  cleanup();
  process.exit(reasons.length === 0 ? 0 : 2);
} catch (e) {
  out({ ok: false, reason: "gate error: " + String(e).split("\n")[0] });
  cleanup();
  process.exit(1);
}
