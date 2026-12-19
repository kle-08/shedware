// What a widget is, how one app serves a home tile and a window, and how a tile finds its picture.
import { WIDGET_SIZES, sizeBox, sizeCatalogText, DEFAULT_APP_SIZE } from "../../../host-web/js/widget-sizes.mjs";

// A tile built from the bare request came out as text in a box: nothing told the agent to think of a picture.
// These steps make it find one whose shape shows the data, and say when a tile should stay plain text.
export const WIDGET_PICTURE = [
  `PICTURE THE SUBJECT (do this BEFORE you write code): a good tile is recognised at a glance by a drawing of`,
  `its subject, not only by its text.`,
  `1. Name three or four real objects or shapes from the world of this subject (a trip: a ticket, a flight path,`,
  `   a departures board; drinking water: a glass; two cities: a band of day and night).`,
  `2. Choose the ONE whose shape can HOLD this tile's data: a flight path with the plane at the share of the`,
  `   wait that has passed, a glass filled to today's amount. The drawing must change when the data changes. A`,
  `   picture that looks the same whatever the data is, is decoration: do not draw it.`,
  `3. Draw it FLAT, as inline SVG made of a few simple shapes, in two or three tones of the OS colours. Set the`,
  `   colours in your CSS (a class with fill: or stroke: var(--accent), var(--fg), var(--muted), var(--line); a`,
  `   lighter tone is the same colour with opacity) because var() does not work inside an SVG attribute. No`,
  `   gradients, no shadows, no emoji, no hardcoded hex. Give the svg a viewBox and size it in % so it scales`,
  `   with the tile. ONLY these SVG elements exist: svg g path circle ellipse rect line polyline polygon text.`,
  `   The OS REMOVES clipPath, mask, defs, use and gradients, so a shape that is partly filled (a glass, a`,
  `   battery, a tank) gets its fill drawn as its own path that follows the same outline up to the level.`,
  `4. The key number or word stays the LARGEST thing on the tile, at full contrast. The drawing sits beside or`,
  `   behind it and never pushes it below a size that reads at a glance. In a small tile, drop the drawing`,
  `   before you shrink the text.`,
  `5. NO drawing when the subject is serious or the data has no shape: money owed, medicine, a health reading, a`,
  `   plain list of text. A clean tile of well-set type is the right answer there.`,
  `In your DEV_LOG.md entry add one line: the objects you considered and the one you drew (or why none).`,
];

// What a widget is and how one app serves both a home tile and a window. Shared by the Rust and the JavaScript
// prompt; S = how the language names the two calls ({ present, onEvent }).
export const widgetGuidance = (spec: any, S: { present: string; onEvent: string }) => [
  ...(spec.widget
    ? (() => {
        const box = sizeBox(spec.widgetSize);
        return [
          `!!! THIS IS A WIDGET — a home-screen tile of a FIXED size, NOT a full app. The shell gives this tile`,
          `the size "${box.name}" = ${box.w}x${box.h}px and your view FILLS that box. Build ONLY the single`,
          `essential thing (e.g. just the clock face). NO app title/header (do not print "${spec.title}"), NO nav,`,
          `NO nested cards or chrome, background transparent or a single subtle fill.`,
          `Declare the size at the TOP of manifest.toml: widget_size = "${box.name}". Only if this content truly`,
          `cannot work in that box, pick another size from the list and declare THAT one instead:`,
          ...sizeCatalogText()
            .split("\n")
            .map((l) => `    ${l}`),
          `For live time use the timer tick (below).`,
          ``,
          ...WIDGET_PICTURE,
          ``,
        ];
      })()
    : []),
  `DUAL-MODE (widget vs window): the FIRST ${S.onEvent} your app receives is {source:"env","widget":<bool>}; when`,
  `widget is true it also carries the tile it was given: "size":"<name>","w":<px>,"h":<px> (one of: ${Object.keys(WIDGET_SIZES).join(", ")}).`,
  `widget=true means THIS mount is a HOME TILE; widget=false is a full window. If your app is worth pinning as`,
  `a home widget, STORE this flag and BRANCH ${S.present} on it: when widget=true render ONE compact card (a`,
  `single headline + optional small image — NO app header/nav/feed/onboarding/settings) that fits the given`,
  `box with NOTHING cropped${spec.widget ? "" : ` (declare the tile you design for with widget_size = "<name>" at the top of manifest.toml; without it the tile is ${DEFAULT_APP_SIZE} ${sizeBox(DEFAULT_APP_SIZE).w}x${sizeBox(DEFAULT_APP_SIZE).h}px)`}; when widget=false render the full UI. Re-render if the event`,
  `arrives after your first render. Do NOT gut the full app to make the tile fit — the SAME code serves both`,
  `modes via this flag. Ignoring it = the full UI gets crammed into the tile and cropped.`,
  `WIDGET LAYOUT: the tile is a FIXED box and <html>/<body> are 100% of it, exactly like a window — so`,
  `width:100%;height:100% and flex centering work normally. The tile NEVER grows to your content and NEVER`,
  `scrolls: whatever does not fit is CLIPPED. Make the root {width:100%;height:100%;box-sizing:border-box;`,
  `overflow:hidden} and make the content fit: clamp text lines (-webkit-line-clamp) or ellipsize, size images`,
  `with max-height:100%, and drop secondary content rather than shrink the text below ~12px. On a narrow`,
  `phone the same tile can be up to ~15% NARROWER (same height), so lay out with flex/% — no fixed pixel`,
  `widths wider than the content needs.`,
  `OPEN THE APP FROM THE TILE: a tile cannot open a window itself. Put "a":{"open-app":"<item>"} on a node of`,
  `the TILE and the OS opens THIS app's window when the user taps that node; "" just opens the app. With an`,
  `item, the WINDOW then receives ${S.onEvent} {source:"open","item":"<item>"} — after its env event, and also`,
  `when the window was already open — and must SHOW that item (open that article, that task, that day), not`,
  `its home screen. THE ITEM MUST CARRY EVERYTHING THE WINDOW NEEDS TO SHOW IT AT ONCE: the tile and the window`,
  `are two separate runs of the app. They share NO memory; the window may have loaded a different list than`,
  `the tile (or none yet); and what the tile writes to storage at the tap is NOT seen by a window that is`,
  `already open, and may not be there yet for a new one. So never pass a bare id and look it up, and never`,
  `hand the item over through storage: make <item> a JSON string, at most 2,000 characters, with the fields`,
  `the detail screen starts from (for an article: its url, title, source, image), and have the window parse`,
  `it, show that screen immediately and load the rest from there. Do this whenever the tile shows something`,
  `the user would want to read or act on in full: every headline, every row gets its own open-app with its`,
  `own item; a tile with one subject puts open-app on its root. A tile that shows a title the user cannot tap`,
  `through to is unfinished. The attribute does nothing in a window, and a tile with tap-to-expand cannot use`,
  `it (the expand layer takes the tap): choose one.`,
];
