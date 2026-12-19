// The design review of a built app from its screenshot. Used by build/improver.mjs.
import { langName } from "../../i18n/i18n.mjs";

/**
 * What the design reviewer is asked. It is told the palette the app was drawn with and that the app is EXPECTED
 * to use it: it used to grade "the generic default look" as a failure and ask for "a palette of its own", on a
 * picture taken under the default dark palette — so an app that correctly followed the owner's light look was
 * sent back to be recoloured against it (the Notes app on the first VM install, 2026-12-15).
 * @param {{id:string, name:string, theme?:Record<string,unknown>|null}} o
 * @returns {string}
 */
export const reviewPrompt = ({ id, name, theme = null }: { id: string; name: string; theme?: Record<string, any> | null }) => {
  const colours = theme
    ? ["bg", "surface", "fg", "muted", "accent", "line"]
        .filter((k) => theme[k])
        .map((k) => `--${k}: ${theme[k]}`)
        .join("; ")
    : "";
  const palette = colours
    ? `The OS drew this app with the owner's current palette (${theme!.light ? "a LIGHT" : "a DARK"} look): ${colours}. `
    : `The OS drew this app with its current palette. `;
  return (
    `Read the image "${id}.png" in this directory: a screenshot of the first screen of the app "${name}" of a personal OS. ` +
    palette +
    `An app on this OS is EXPECTED to take its colours from that palette (the CSS variables --bg, --surface, --fg, --muted, ` +
    `--accent, --line), so that it matches the owner's look and follows it when they change it. Using the palette is CORRECT: ` +
    `NEVER ask for different colours, a palette of the app's own, or a different theme, and never call the palette itself generic. ` +
    `Review the DESIGN against the standard of a well-made app. Check 3 things: ` +
    `(1) STATES: is there a deliberate empty state (an icon or small illustration + a guiding line + a clear button) / loading / ` +
    `error state? A bare empty screen or one faint box does NOT pass. ` +
    `(2) LAYOUT AND TYPE: a clear hierarchy, a consistent type scale and spacing, content that is not lost in an empty panel, ` +
    `aligned and tidy buttons/cards/labels. Character comes from layout, typography, iconography and illustration — not from colour. ` +
    `(3) FIT WITH THE OS: flag only colours that IGNORE the palette above (a hard-coded background or accent that clashes with it) ` +
    `or text that is hard to read on it. ` +
    `Return ONLY JSON {"good": true|false, "issues": ["a SPECIFIC problem + a suggested fix"]}. good=true when the screen is clearly ` +
    `usable and finished; minor taste differences are NOT issues. At most 4 issues, the most useful first. ` +
    `Write every "issues" string in ${langName()}.`
  );
};
