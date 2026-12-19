// Does a look follow the owner's dark/light setting? Measured from what is on the screen, not from the look's
// code: how bright the whole screen is in each mode, and whether the shell's own text can be read against
// what is painted behind it. Used by the look gate (skin-gate.mjs).
//
// Why from the screen: a look may ignore the setting in many ways (one fixed palette on :root, hard-coded
// panel colours, a wallpaper of its own), and each still toggles the "light" class as the contract asks.

/** The shell's own text, present under every look (the DOM is the OS's; a look only styles it). */
const TEXTS = ["#ws-name", "#rail .wsitem", "#may .may-head", "#stage"];

/** An app's icon, wherever a look shows one (a dock, a list on the home): the OS draws it (launcher.js appIconEl). */
const ICONS = ".app-ic";

/** The light screen must be at least this much brighter than the dark one (0 = black, 1 = white). */
export const MIN_MODE_GAP = 0.2;
/** Text against what is behind it: the WCAG ratio for large text. */
export const MIN_TEXT_CONTRAST = 3;
/** An icon's line (or letter) against its own tile: the WCAG ratio for graphics. */
export const MIN_ICON_CONTRAST = 3;

/**
 * How bright the screen is, and how well each piece of shell text stands out, as the page is now.
 * @param {import("playwright").Page} page the shell
 * @param {import("playwright").Page} lab a blank page of the same browser, used to read the screenshot's pixels
 * @returns {Promise<{brightness:number, texts:Array<{sel:string, ratio:number}>, icons:Array<{sel:string, ratio:number}>, handed:{bg:string, fg:string}}>}
 */
export const measureLook = async (page, lab) => {
  const boxes = await page.evaluate((sels) => {
    const out = [];
    for (const sel of sels) {
      const n = [...document.querySelectorAll(sel)].find((e) => {
        const r = e.getBoundingClientRect();
        return r.width > 4 && r.height > 4 && (e.textContent || "").trim();
      });
      if (!n) continue;
      const r = n.getBoundingClientRect();
      out.push({ sel, x: r.x, y: r.y, w: r.width, h: r.height, color: getComputedStyle(n).color });
    }
    return out;
  }, TEXTS);
  // Every app icon on the screen: its line takes the icon's `color`, the tile is what the box is mostly made of.
  const iconBoxes = await page.evaluate((sel) => {
    const out = [];
    for (const n of document.querySelectorAll(sel)) {
      const r = n.getBoundingClientRect();
      if (r.width < 8 || r.height < 8 || r.bottom < 0 || r.right < 0 || r.top > innerHeight || r.left > innerWidth) continue;
      if (!n.checkVisibility?.({ checkOpacity: true, checkVisibilityCSS: true })) continue;
      out.push({
        sel: n.title || n.parentElement?.title || sel,
        x: r.x,
        y: r.y,
        w: r.width,
        h: r.height,
        color: getComputedStyle(n).color,
      });
    }
    return out.slice(0, 12);
  }, ICONS);
  // The palette an app is handed is read from the page root (js/shell-state.js themeVars).
  const handed = await page.evaluate(() => {
    const cs = getComputedStyle(document.documentElement);
    return { bg: cs.getPropertyValue("--bg").trim(), fg: cs.getPropertyValue("--fg").trim() };
  });
  const png = (await page.screenshot({ fullPage: false })).toString("base64");
  const seen = await lab.evaluate(
    async ({ png, boxes, iconBoxes }) => {
      const img = await createImageBitmap(await (await fetch("data:image/png;base64," + png)).blob());
      const c = new OffscreenCanvas(img.width, img.height);
      const g = c.getContext("2d", { willReadFrequently: true });
      g.drawImage(img, 0, 0);
      const lin = (v) => (v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4);
      const lum = (r, gg, b) => 0.2126 * lin(r / 255) + 0.7152 * lin(gg / 255) + 0.0722 * lin(b / 255);
      // The whole screen, as the eye takes it: the average of the (gamma) pixel values, sampled.
      const all = g.getImageData(0, 0, img.width, img.height).data;
      let sum = 0,
        n = 0;
      for (let i = 0; i < all.length; i += 4 * 97) {
        sum += (0.2126 * all[i] + 0.7152 * all[i + 1] + 0.0722 * all[i + 2]) / 255;
        n++;
      }
      const contrast = (b) => {
        const x = Math.max(0, Math.floor(b.x)),
          y = Math.max(0, Math.floor(b.y));
        const w = Math.max(1, Math.min(img.width - x, Math.ceil(b.w))),
          h = Math.max(1, Math.min(img.height - y, Math.ceil(b.h)));
        const d = g.getImageData(x, y, w, h).data;
        // What is behind the text: the middle value of the box (the letters are the smaller part of it).
        const ls = [];
        for (let i = 0; i < d.length; i += 4) ls.push(lum(d[i], d[i + 1], d[i + 2]));
        ls.sort((p, q) => p - q);
        const behind = ls[ls.length >> 1];
        // A computed colour is "rgb(r, g, b)" on 0–255, or — when it was mixed — "color(srgb r g b)" on 0–1.
        const m = String(b.color).match(/-?[\d.]+(?:e-?\d+)?/g) || [0, 0, 0];
        const scale = /^color\(/.test(String(b.color)) ? 255 : 1;
        const alpha = m[3] === undefined ? 1 : Number(m[3]);
        const ink = alpha * lum(Number(m[0]) * scale, Number(m[1]) * scale, Number(m[2]) * scale) + (1 - alpha) * behind;
        const ratio = (Math.max(ink, behind) + 0.05) / (Math.min(ink, behind) + 0.05);
        return { sel: b.sel, ratio: Number(ratio.toFixed(2)) };
      };
      return { brightness: Number((sum / Math.max(1, n)).toFixed(3)), texts: boxes.map(contrast), icons: iconBoxes.map(contrast) };
    },
    { png, boxes, iconBoxes },
  );
  return { ...seen, handed };
};

/**
 * What is wrong with a look, given how it measured in each mode. Empty = it follows the setting.
 * @param {{brightness:number, texts:Array<{sel:string, ratio:number}>, icons?:Array<{sel:string, ratio:number}>}} dark
 * @param {{brightness:number, texts:Array<{sel:string, ratio:number}>, icons?:Array<{sel:string, ratio:number}>}} light
 * @returns {string[]}
 */
export const modeProblems = (dark, light) => {
  const out = [];
  const pct = (v) => Math.round(v * 100) + "%";
  if (light.brightness - dark.brightness < MIN_MODE_GAP)
    out.push(
      `the owner's dark/light setting changes nothing visible: the screen is ${pct(dark.brightness)} bright in dark mode and ${pct(light.brightness)} in light mode. ` +
        `One look must have BOTH: take every colour from var(--bg)/--surface/--fg/--muted/--line (the OS swaps them), or give your own colours two sets — one under #os:not(.light), one under #os.light — wallpaper included`,
    );
  for (const [mode, m] of [
    ["dark", dark],
    ["light", light],
  ]) {
    const bad = m.texts.filter((t) => t.ratio < MIN_TEXT_CONTRAST);
    if (bad.length)
      out.push(
        `in ${mode} mode this text is hard to read against what is behind it: ${bad.map((t) => `${t.sel} (${t.ratio}:1)`).join(", ")}`,
      );
    const dim = (m.icons || []).filter((t) => t.ratio < MIN_ICON_CONTRAST);
    if (dim.length)
      out.push(
        `in ${mode} mode an app's icon cannot be made out against its own tile: ${dim.map((t) => `${t.sel} (${t.ratio}:1)`).join(", ")}. ` +
          `The OS already colours .app-ic for both modes: remove your colour and background rules on it, or give its line and its tile at least ${MIN_ICON_CONTRAST}:1 in each mode`,
      );
  }
  return out;
};
