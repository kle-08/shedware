// The picture a design reviewer is shown (shot.mjs) must be taken under the look the OWNER has applied, and say
// which palette the app was handed. A fresh headless browser has no look of its own: every app was pictured on
// the default dark palette, and a reviewer sent one back to be recoloured against the owner's light look.
//   node host-web/e2e/shot-look-test.mjs
import { ISO_ENV } from "./iso.mjs";
import { installFixtureWidgets, FIXTURE_APP } from "./fixture-widgets.mjs";
import { spawn, spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { existsSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const ORCH = fileURLToPath(new URL("../../orchestrator", import.meta.url));
const SHOT = fileURLToPath(new URL("./shot.mjs", import.meta.url));
const SKIN = fileURLToPath(new URL("./fixtures/skin-ledger.js", import.meta.url));
const ORCH_PORT = 8846;
const DIR = mkdtempSync(join(tmpdir(), "pai-shot-look-"));
let pass = 0,
  fail = 0;
const ok = (c, m, extra = "") => {
  console.log(`${c ? "ok  " : "FAIL"}  ${m}${c || !extra ? "" : "  — " + extra}`);
  c ? pass++ : fail++;
};

const orch = spawn(process.execPath, ["run.mjs"], {
  cwd: ORCH,
  env: {
    ...process.env,
    ...ISO_ENV,
    PORT: String(ORCH_PORT),
    PAI_DB: join(DIR, "t.db"),
    PAI_NO_SERVICES: "1",
    PAI_DEVICE_PUB: join(DIR, "device.pub"),
  },
});
orch.stderr.on("data", () => {});
try {
  await new Promise((res, rej) => {
    const t = setTimeout(() => rej(new Error("orch timeout")), 8000);
    orch.stdout.on("data", (d) => d.toString().includes("orchestrator on") && (clearTimeout(t), res()));
  });
  await installFixtureWidgets();
  const shoot = (name, extra) => {
    const out = join(DIR, name + ".png");
    const r = spawnSync(process.execPath, [SHOT, FIXTURE_APP.id, out], {
      env: { ...process.env, ...ISO_ENV, PAI_SHOT_ORCH: `http://localhost:${ORCH_PORT}`, ...extra },
      encoding: "utf8",
      timeout: 90000,
    });
    let theme = null;
    try {
      theme = JSON.parse(readFileSync(out + ".theme.json", "utf8"));
    } catch {}
    return { made: existsSync(out), theme, log: (r.stdout || "") + (r.stderr || "") };
  };
  const plain = shoot("plain", {});
  ok(plain.made && !!plain.theme, "a picture is taken, with the palette the app was handed beside it", plain.log.slice(0, 200));
  ok(
    plain.theme?.look === "default" && /^#|^rgb/.test(plain.theme?.bg || ""),
    "with no look given it is the default one, and says so",
    JSON.stringify(plain.theme),
  );
  const owners = shoot("owners", { PAI_SHOT_SKIN: SKIN });
  ok(owners.made && owners.theme?.look === "the owner's", "with the owner's look it says so", JSON.stringify(owners.theme));
  ok(
    !!owners.theme && !!plain.theme && (owners.theme.bg !== plain.theme.bg || owners.theme.accent !== plain.theme.accent),
    "…and the palette is that look's, not the default one",
    `default ${plain.theme?.bg}/${plain.theme?.accent} · owner's ${owners.theme?.bg}/${owners.theme?.accent}`,
  );
  const missing = shoot("missing", { PAI_SHOT_SKIN: join(DIR, "no-such-skin.js") });
  ok(
    missing.made && missing.theme?.look === "default",
    "a look that is not on disk falls back to the default one, the picture is still taken",
  );
} catch (e) {
  ok(false, "exception", String(e).split("\n")[0]);
} finally {
  orch.kill();
  rmSync(DIR, { recursive: true, force: true });
}
console.log(`\n${pass}/${pass + fail} checks passed`);
process.exit(fail ? 1 : 0);
