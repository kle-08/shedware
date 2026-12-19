// An app's icon must be visible on every look. The shell colours it (an app supplies the shape only): its line
// and its tile are derived from the look's own colours, so the line stands out on a light look as on a dark
// one. Reads the shell's real stylesheets; no server needed.   node host-web/e2e/app-icon-test.mjs
import { launchBrowser } from "./browser.mjs";
import { readFileSync } from "node:fs";

const css = ["base.css", "windows.css"].map((f) => readFileSync(new URL(`../css/${f}`, import.meta.url), "utf8")).join("\n");
let pass = 0,
  fail = 0;
const ok = (c, m, extra = "") => {
  console.log(`${c ? "ok  " : "FAIL"}  ${m}${extra ? "  — " + extra : ""}`);
  c ? pass++ : fail++;
};
const browser = await launchBrowser();
try {
  const page = await browser.newPage();
  const HUES = [0, 30, 60, 73, 120, 180, 220, 270, 320];
  const icons = HUES.map(
    (h) =>
      `<span class="app-ic has-svg" data-hue="${h}" style="--ic-hue:${h}"><svg viewBox="0 0 24 24"><path d="M4 4h16v16H4z"/></svg></span>`,
  ).join("");
  await page.setContent(`<style>${css}</style><div id="os" class="os"><div id="page" style="background:var(--bg)">${icons}</div></div>`);
  // The worst line-to-tile contrast over the hues, under one look.
  const worst = (setup) =>
    page.evaluate((setup) => {
      const os = document.getElementById("os");
      os.className = "os" + (setup.light ? " light" : "");
      for (const [k, v] of Object.entries(setup.vars || {})) os.style.setProperty(k, v);
      // A colour as it is SEEN: painted over the page's own background (a tile may be translucent).
      const pageBg = getComputedStyle(document.getElementById("page")).backgroundColor;
      const rgb = (s) => {
        const c = document.createElement("canvas").getContext("2d");
        c.fillStyle = pageBg;
        c.fillRect(0, 0, 1, 1);
        c.fillStyle = s;
        c.fillRect(0, 0, 1, 1);
        return [...c.getImageData(0, 0, 1, 1).data].slice(0, 3).map((v) => v / 255);
      };
      const lum = (c) => {
        const [r, g, b] = c.map((v) => (v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4));
        return 0.2126 * r + 0.7152 * g + 0.0722 * b;
      };
      const ratio = (a, b) => {
        const [hi, lo] = [lum(a), lum(b)].sort((x, y) => y - x);
        return (hi + 0.05) / (lo + 0.05);
      };
      let low = { ratio: 99, hue: -1 };
      for (const el of document.querySelectorAll(".app-ic")) {
        const cs = getComputedStyle(el);
        const r = ratio(rgb(cs.color), rgb(cs.backgroundColor));
        if (r < low.ratio) low = { ratio: Math.round(r * 100) / 100, hue: Number(el.dataset.hue) };
      }
      for (const k of Object.keys(setup.vars || {})) os.style.removeProperty(k);
      return low;
    }, setup);
  const dark = await worst({ light: false });
  ok(dark.ratio >= 3, "on the dark look every icon's line stands out from its tile", `worst ${dark.ratio}:1 at hue ${dark.hue}`);
  const light = await worst({ light: true });
  ok(light.ratio >= 3, "on the light look too (it was 1.05:1: a blank block)", `worst ${light.ratio}:1 at hue ${light.hue}`);
  const custom = await worst({ light: true, vars: { "--bg": "#eef3fb", "--fg": "#1b1b1f", "--accent": "#0067C0" } });
  ok(custom.ratio >= 3, "and on a look with a palette of its own (a light blue one)", `worst ${custom.ratio}:1 at hue ${custom.hue}`);
  const ink = await worst({ light: false, vars: { "--bg": "#101418", "--fg": "#f2efe6" } });
  ok(ink.ratio >= 3, "and on a dark one with its own colours", `worst ${ink.ratio}:1 at hue ${ink.hue}`);
} catch (e) {
  ok(false, "exception", String(e).split("\n")[0]);
} finally {
  await browser.close();
}
console.log(`\n${pass}/${pass + fail} checks passed`);
process.exit(fail ? 1 : 0);
