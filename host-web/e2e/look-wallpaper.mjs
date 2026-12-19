// Does the owner's wallpaper picture show under a look? Measured from the screen, as look-modes.mjs does: the
// OS draws the picture on its own layer behind everything (#os-bg, css/base.css) and clears the shell's own
// surfaces while a picture is chosen; a look that paints something opaque above that layer hides the picture,
// and its translucent panels then sit on one flat colour (AUDIT.md B65). Used by the look gate (skin-gate.mjs).

/** At least this share of the screen must change when the picture layer changes colour. */
export const MIN_WALLPAPER_SHARE = 0.08;

/**
 * How much of the screen lets the picture layer through, with a picture chosen. The layer is painted one plain
 * colour, then another; the share of the screen that changed is what shows it (a translucent panel counts).
 * @param {import("playwright").Page} page the shell, loaded with shell.background = "image:<id>"
 * @param {import("playwright").Page} lab a blank page of the same browser, used to read the screenshots' pixels
 * @returns {Promise<{on:boolean, share:number}>} on = the shell did switch its picture layer on
 */
export const measureWallpaper = async (page, lab) => {
  const on = await page.evaluate(() => !!document.querySelector("#os.has-bg-image") && !!document.getElementById("os-bg"));
  if (!on) return { on, share: 0 };
  const shot = async (colour) => {
    await page.evaluate((c) => {
      const bg = document.getElementById("os-bg");
      bg.style.setProperty("background-image", "none", "important");
      bg.style.setProperty("background-color", c, "important");
    }, colour);
    await page.waitForTimeout(250);
    return (await page.screenshot({ fullPage: false })).toString("base64");
  };
  const first = await shot("rgb(255, 0, 255)");
  const second = await shot("rgb(0, 200, 0)");
  const share = await lab.evaluate(
    async ({ first, second }) => {
      const pixels = async (png) => {
        const img = await createImageBitmap(await (await fetch("data:image/png;base64," + png)).blob());
        const c = new OffscreenCanvas(img.width, img.height);
        const g = c.getContext("2d", { willReadFrequently: true });
        g.drawImage(img, 0, 0);
        return g.getImageData(0, 0, img.width, img.height).data;
      };
      const a = await pixels(first);
      const b = await pixels(second);
      let changed = 0,
        n = 0;
      for (let i = 0; i < a.length; i += 4 * 53) {
        if (Math.abs(a[i] - b[i]) + Math.abs(a[i + 1] - b[i + 1]) + Math.abs(a[i + 2] - b[i + 2]) > 40) changed++;
        n++;
      }
      return Number((changed / Math.max(1, n)).toFixed(3));
    },
    { first, second },
  );
  return { on, share };
};

/**
 * What is wrong with how a look treats the owner's wallpaper picture. Empty = the picture shows.
 * @param {{on:boolean, share:number}} w
 * @returns {string[]}
 */
export const wallpaperProblems = (w) => {
  if (!w.on) return ["the check could not switch a wallpaper picture on (the shell did not mark #os with has-bg-image)"];
  if (w.share >= MIN_WALLPAPER_SHARE) return [];
  return [
    `the owner's wallpaper picture is hidden: with a picture chosen, only ${Math.round(w.share * 100)}% of the screen lets it through. ` +
      `The OS draws the picture on its own layer behind everything (#os-bg) and, while #os has the class has-bg-image, clears html, body, #os, .stagewrap and .stage. ` +
      `Your look paints something opaque above that layer. Under #os.has-bg-image give .ws-body and every full-screen layer of your own a transparent background ` +
      `(panels may stay translucent), and never set a background on html, body or #os with !important`,
  ];
};
