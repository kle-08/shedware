// S5 Phase 3b-1 — the skin is a versioned artifact the CORE loads behind a pointer: a good
// master skin loads by URL (and is marked good), a broken one reverts to the dev baseline,
// and ?skin=<id> previews a version WITHOUT changing the active pointer. Same harness as
// s5-recovery.
import { ISO_ENV } from "./iso.mjs";
import { chromium } from "playwright";
import { spawn } from "node:child_process";
import { fileURLToPath } from "node:url";
import { rmSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";

const HOST_WEB = fileURLToPath(new URL("..", import.meta.url));
const ORCH = fileURLToPath(new URL("../../orchestrator", import.meta.url));
// The node that runs this script (its prefix also holds jco) — never a path from one machine.
const JCO = process.execPath.replace(/\/bin\/node$/, "");
const WEB_PORT = 8796,
  ORCH_PORT = 8893,
  DB = "/tmp/pai-s5-skin.db";
rmSync(DB, { force: true });

// The test skins are served the way every real skin is: by the orchestrator, from its presentations folder
// (here the throwaway one). They used to sit under host-web/e2e/fixtures, which the web server stopped serving
// on 2026-12-12 (S17): every skin answered 404, the shell kept the choice and showed the baseline, and this
// test went stale. "ok" = the baseline skin plus a marker on the stage; "bad" = a skin whose init throws.
const PRES = join(ISO_ENV.PAI_DATA_DIR, "registry", "presentations");
const skinUrl = (id) => `http://localhost:${ORCH_PORT}/presentations/${id}/skin.js`;
const putSkin = (id, code) => {
  mkdirSync(join(PRES, id), { recursive: true });
  writeFileSync(join(PRES, id, "skin.js"), code);
};
putSkin(
  "ok",
  readFileSync(join(HOST_WEB, "js", "skin.js"), "utf8") +
    `
const __base = initSkin;
globalThis.__PAI_SKIN = (core) => {
  const s = __base(core);
  const renderStage = async (...a) => {
    await s.renderStage(...a);
    const m = document.createElement("div");
    m.id = "skin-marker";
    m.textContent = "OK-SKIN";
    document.querySelector("#stage")?.append(m);
  };
  return { ...s, renderStage };
};
`,
);
putSkin("bad", readFileSync(join(HOST_WEB, "e2e", "fixtures", "skin-bad.js"), "utf8"));
putSkin("broke", readFileSync(join(HOST_WEB, "e2e", "fixtures", "skin-bad.js"), "utf8"));

const orch = spawn(`${JCO}/bin/node`, ["run.mjs"], {
  cwd: ORCH,
  env: {
    ...process.env,
    ...ISO_ENV,
    PORT: String(ORCH_PORT),
    PAI_DB: DB,
    PAI_NO_SERVICES: "1",
    PAI_DEVICE_PUB: "/tmp/pai-s5-skin.pub",
    PATH: `${JCO}/bin:${process.env.PATH}`,
  },
});
orch.stderr.on("data", () => {});
await new Promise((res, rej) => {
  const t = setTimeout(() => rej(new Error("orch timeout")), 8000);
  orch.stdout.on("data", (d) => d.toString().includes("orchestrator on") && (clearTimeout(t), res()));
});
const web = spawn("node", ["serve.mjs", String(WEB_PORT)], { cwd: HOST_WEB });
await new Promise((res, rej) => {
  const t = setTimeout(() => rej(new Error("web timeout")), 5000);
  web.stdout.on("data", (d) => d.toString().includes("serving at") && (clearTimeout(t), res()));
});

const results = [];
const check = (n, c, e = "") => {
  results.push(!!c);
  console.log(`${c ? "ok  " : "FAIL"}  ${n}${e ? "  — " + e : ""}`);
};
const browser = await chromium.launch({ channel: "chrome", headless: true });
const URL_BASE = `http://localhost:${WEB_PORT}`;

const freshPage = async (seed = {}) => {
  const ctx = await browser.newContext({ viewport: { width: 1000, height: 700 } });
  await ctx.addInitScript(
    (s) => {
      try {
        localStorage.setItem("orchUrl", s.orch);
        // seed-if-absent so the core's auto-revert isn't clobbered on the post-failure reload
        if (s.skinVersions && !localStorage.getItem("skin.versions")) localStorage.setItem("skin.versions", JSON.stringify(s.skinVersions));
        if (s.skinActive && !localStorage.getItem("skin.active")) localStorage.setItem("skin.active", JSON.stringify(s.skinActive));
      } catch {}
    },
    { orch: `http://localhost:${ORCH_PORT}`, ...seed },
  );
  return ctx;
};
const rail = (page) => page.locator(".rail .wsitem").first().waitFor({ timeout: 12000 });
const activeSkin = (page) => page.evaluate(() => JSON.parse(localStorage.getItem("skin.active") || '"baseline"'));

try {
  // 1) Normal boot uses the baseline skin (no marker, shell renders).
  {
    const ctx = await freshPage();
    const page = await ctx.newPage();
    await page.goto(URL_BASE, { waitUntil: "load" });
    await rail(page);
    const marker = await page.locator("#skin-marker").count();
    check("baseline skin boots the shell (no marker)", marker === 0 && (await activeSkin(page)) === "baseline");
    await ctx.close();
  }

  // 2) A good master skin set ACTIVE loads by URL, shows its marker, and is marked good.
  {
    const ctx = await freshPage({
      skinVersions: [{ id: "ok", label: "OK", url: skinUrl("ok"), status: "unknown", origin: "test" }],
      skinActive: "ok",
    });
    const page = await ctx.newPage();
    await page.goto(URL_BASE, { waitUntil: "load" });
    await rail(page);
    const hasMarker = (await page.locator("#skin-marker").count()) > 0;
    const stillActive = (await activeSkin(page)) === "ok";
    const good = await page.evaluate(
      () => (JSON.parse(localStorage.getItem("skin.versions") || "[]").find((v) => v.id === "ok") || {}).status,
    );
    check("active master skin loads by URL (marker shows)", hasMarker && stillActive, `marker=${hasMarker} active=${stillActive}`);
    check("a master skin that loads+builds is marked good", good === "good", `status=${good}`);
    await ctx.close();
  }

  // 3) A broken master skin set active → core reverts to baseline + renders.
  {
    const ctx = await freshPage({
      skinVersions: [{ id: "bad", label: "Bad", url: skinUrl("bad"), status: "unknown", origin: "test" }],
      skinActive: "bad",
    });
    const page = await ctx.newPage();
    await page.goto(URL_BASE, { waitUntil: "load" });
    await rail(page);
    const reverted = (await activeSkin(page)) === "baseline";
    const noMarker = (await page.locator("#skin-marker").count()) === 0;
    check("broken master skin reverts to the baseline", reverted && noMarker, `active=${await activeSkin(page)}`);
    await ctx.close();
  }

  // 4) ?skin=<id> PREVIEWS a version without changing the active pointer.
  {
    const ctx = await freshPage({
      skinVersions: [{ id: "ok", label: "OK", url: skinUrl("ok"), status: "unknown", origin: "test" }],
    });
    const page = await ctx.newPage();
    await page.goto(URL_BASE + "/?skin=ok", { waitUntil: "load" });
    await rail(page);
    const hasMarker = (await page.locator("#skin-marker").count()) > 0;
    const pointerUntouched = (await activeSkin(page)) === "baseline";
    check(
      "?skin= previews a version, active pointer unchanged",
      hasMarker && pointerUntouched,
      `marker=${hasMarker} active=${await activeSkin(page)}`,
    );
    await ctx.close();
  }

  // 5) A broken active skin → revert + a repair offer; repairing (mock) yields a fresh skin.
  {
    const ctx = await freshPage({
      skinVersions: [{ id: "broke", label: "Broke", url: skinUrl("broke"), status: "unknown", origin: "test" }],
      skinActive: "broke",
    });
    const page = await ctx.newPage();
    await page.goto(URL_BASE, { waitUntil: "load" });
    await rail(page);
    const fix = page.getByRole("button", { name: "Try a repair" });
    await fix.waitFor({ timeout: 10000 });
    check("broken skin reverted → offers a repair", (await activeSkin(page)) === "baseline");
    await fix.click();
    const offer = page.getByRole("button", { name: "Preview" });
    await offer.waitFor({ timeout: 15000 });
    check("repair produces a fresh skin to preview", true);
    await ctx.close();
  }
} catch (e) {
  check("exception", false, String(e).split("\n")[0]);
} finally {
  await browser.close();
  web.kill();
  orch.kill();
  rmSync(DB, { force: true });
  rmSync("/tmp/pai-s5-skin.pub", { force: true });
}
const failed = results.filter((r) => !r).length;
console.log(`\n${results.length - failed}/${results.length} checks passed`);
process.exit(failed ? 1 : 0);
