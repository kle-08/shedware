// A small picture of a look, for the list a skin is picked from (js/app.js renderSkinList). The skin gate takes it
// when a skin is built, on its own box: two fixture tiles, nothing of the owner's.
import { writeFileSync } from "node:fs";

/** The picture's width and JPEG quality. Small on purpose: it shows a layout and a theme, not single elements. */
export const PREVIEW = { width: 480, quality: 0.8 };

/**
 * Save what `page` shows now as a small JPEG.
 * @param {import("playwright").Page} page the shell under the skin
 * @param {import("playwright").Page} lab a blank page to scale the picture in
 * @param {string} path where the picture goes
 * @returns {Promise<string>} `path`
 */
export const savePreview = async (page, lab, path) => {
  const png = await page.screenshot({ fullPage: false });
  const url = await lab.evaluate(
    async ({ b64, width, quality }) => {
      const img = new Image();
      img.src = "data:image/png;base64," + b64;
      await img.decode();
      const c = document.createElement("canvas");
      c.width = width;
      c.height = Math.round((img.naturalHeight * width) / img.naturalWidth);
      const g = c.getContext("2d");
      g.imageSmoothingQuality = "high";
      g.drawImage(img, 0, 0, c.width, c.height);
      return c.toDataURL("image/jpeg", quality);
    },
    { b64: png.toString("base64"), ...PREVIEW },
  );
  writeFileSync(path, Buffer.from(url.slice(url.indexOf(",") + 1), "base64"));
  return path;
};
