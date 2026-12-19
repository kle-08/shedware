// The OS's own look in the light mode. Three things were wrong, all from the light colours being set on #os
// while the rest of the page reads the root: the brand and the chat title were light text on a light bar
// (they inherit their colour from <body>), apps were handed the dark palette, and the default wallpaper
// stayed the dark one. Measured on the screen by the look gate (skin-gate.mjs, look-modes.mjs).
// Needs Chrome. Run: node host-web/e2e/light-mode-test.mjs
import { spawnSync } from "node:child_process";
import { mkdtempSync, writeFileSync, rmSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { modeProblems, MIN_MODE_GAP } from "./look-modes.mjs";

const HERE = dirname(fileURLToPath(import.meta.url));
const dir = mkdtempSync(join(tmpdir(), "pai-light-mode-test-"));
let pass = 0,
  fail = 0;
const ok = (c, m, extra = "") => {
  console.log(`${c ? "ok  " : "FAIL"}  ${m}${c || !extra ? "" : "  — " + extra}`);
  c ? pass++ : fail++;
};
/** Is this CSS colour a light one? (#rgb / #rrggbb, as the OS writes its palette) */
const isLight = (hex) => {
  let h = String(hex).replace("#", "");
  if (h.length === 3) h = [...h].map((c) => c + c).join("");
  const [r, g, b] = [0, 2, 4].map((i) => parseInt(h.slice(i, i + 2), 16) / 255);
  return 0.2126 * r + 0.7152 * g + 0.0722 * b > 0.5;
};

try {
  // The baseline look, loaded the way a built look is (self-contained, registered on the global).
  const f = join(dir, "skin.js");
  writeFileSync(f, readFileSync(join(HERE, "..", "js", "skin.js"), "utf8") + "\nglobalThis.__PAI_SKIN = initSkin;\n");
  const r = spawnSync(process.execPath, [join(HERE, "skin-gate.mjs"), f], { encoding: "utf8", timeout: 170000 });
  let v = {};
  try {
    v = JSON.parse(String(r.stdout).trim().split("\n").pop());
  } catch {
    v = { reason: "no verdict: " + String(r.stderr).slice(-200) };
  }
  const { dark, light } = v.modes || {};
  ok(!!dark && !!light, "the gate measured the baseline look in both modes", v.reason);
  if (dark && light) {
    ok(
      light.brightness - dark.brightness >= MIN_MODE_GAP,
      "the light screen is clearly brighter than the dark one",
      `dark ${dark.brightness}, light ${light.brightness}`,
    );
    const hard = modeProblems(dark, light).filter((p) => /hard to read/.test(p));
    ok(hard.length === 0, "the shell's own text can be read in both modes", hard.join("; "));
    ok(
      isLight(light.handed.bg) && !isLight(light.handed.fg),
      "in the light mode an app is handed a light palette",
      JSON.stringify(light.handed),
    );
    ok(
      !isLight(dark.handed.bg) && isLight(dark.handed.fg),
      "in the dark mode an app is handed a dark palette",
      JSON.stringify(dark.handed),
    );
  }
} finally {
  rmSync(dir, { recursive: true, force: true });
}
console.log(`\n${pass}/${pass + fail} checks passed`);
process.exit(fail ? 1 : 0);
