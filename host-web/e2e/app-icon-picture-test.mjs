// An app's icon as a PICTURE (the image model drew it; orchestrator/files/app-pictures.ts): the shell lays it
// over the line icon of the manifest, and when the picture does not load the line icon (or the letter) shows
// as before. A throwaway box, its own fixture app, the picture put where the OS keeps one.
// Needs Chrome.   node host-web/e2e/app-icon-picture-test.mjs
import { ISO_ENV } from "./iso.mjs";
import { launchBrowser } from "./browser.mjs";
import { installFixtureWidgets, FIXTURE_APP } from "./fixture-widgets.mjs";
import { spawn } from "node:child_process";
import { fileURLToPath } from "node:url";
import { mkdirSync, mkdtempSync, rmSync, utimesSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const HOST_WEB = fileURLToPath(new URL("..", import.meta.url));
const ORCH = fileURLToPath(new URL("../../orchestrator", import.meta.url));
const NODE_PREFIX = process.execPath.replace(/\/bin\/node$/, "");
const WEB_PORT = 8851,
  ORCH_PORT = 8852;
const DIR = mkdtempSync(join(tmpdir(), "pai-app-icon-"));
// A real picture (one pixel), and a file that only starts like one.
const PNG = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==", "base64");
const NOT_A_PICTURE = Buffer.concat([Buffer.from("89504e470d0a1a0a", "hex"), Buffer.from("not a picture at all")]);
const ICON = join(ISO_ENV.PAI_DATA_DIR, "registry", FIXTURE_APP.id, "pictures", "os-app-icon.png");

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
  await installFixtureWidgets();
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

  /** What the launcher shows for the fixture app's icon, read from the page's own list of apps. */
  const iconOf = () =>
    page.evaluate(async (id) => {
      const { installedApps, appIconEl } = await import("/js/launcher.js");
      const app = (await installedApps()).find((a) => a.id === id);
      if (!app) return { found: false };
      const icon = appIconEl(app);
      document.body.append(icon);
      await new Promise((r) => setTimeout(r, 1500));
      const img = icon.querySelector("img");
      const under = icon.querySelector("svg") ? "svg" : icon.textContent.trim() ? "letter" : "nothing";
      const shown = {
        found: true,
        given: typeof app.iconPicture === "string" ? new URL(app.iconPicture).pathname : "",
        picture: !!img && img.naturalWidth > 0 && icon.classList.contains("has-pic"),
        img: !!img,
        under,
        underSeen:
          under === "svg"
            ? getComputedStyle(icon.querySelector("svg")).visibility === "visible"
            : getComputedStyle(icon).color !== "rgba(0, 0, 0, 0)",
      };
      icon.remove();
      return shown;
    }, FIXTURE_APP.id);

  let s = await iconOf();
  ok(s.found && !s.given && !s.img && s.underSeen, "an app without a picture icon shows its line icon or its letter", JSON.stringify(s));

  mkdirSync(join(ICON, ".."), { recursive: true });
  writeFileSync(ICON, PNG);
  s = await iconOf();
  ok(
    s.given === `/app-picture/${FIXTURE_APP.id}/os-app-icon.png`,
    "an app with one is listed with the picture's address",
    JSON.stringify(s),
  );
  ok(s.picture && !s.underSeen, "…and the shell shows the picture, over the line icon", JSON.stringify(s));

  writeFileSync(ICON, NOT_A_PICTURE);
  utimesSync(ICON, new Date(), new Date(Date.now() + 5000)); // another address: the browser must not answer from its cache
  s = await iconOf();
  ok(
    !s.picture && !s.img && s.underSeen && s.under !== "nothing",
    "a picture that does not load is taken away, and the line icon or the letter shows",
    JSON.stringify(s),
  );
  ok(errors.length === 0, "no JavaScript error in the shell", errors.join(" | "));
} catch (e) {
  ok(false, "exception", String(e).split("\n")[0]);
} finally {
  await browser?.close();
  web?.kill();
  orch?.kill();
  rmSync(DIR, { recursive: true, force: true });
  rmSync(ICON, { force: true });
}
console.log(`\n${pass}/${pass + fail} checks passed`);
process.exit(fail ? 1 : 0);
