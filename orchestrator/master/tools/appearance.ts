// Master tools — Theme, wallpaper, language, where the chat sits, a regenerated shell look.
// Each tool: the line(s) the model reads in the prompt, and the check its emitted action must pass.
// Moved here unchanged from master.mjs (AUDIT.md step 2.2).
import type { Action, ToolDef, Validate } from "./types.ts";
import { LANGS } from "../../i18n/i18n.mjs";

const HEX = /^#?(?:[0-9a-f]{3,4}|[0-9a-f]{6}|[0-9a-f]{8})$/i;
const PALETTE_ROLES = ["bg", "surface", "fg", "accent", "line"];

/** Is this colour dark? (relative luminance of a hex colour; null when it is not one) */
const isDark = (hex: unknown): boolean | null => {
  if (typeof hex !== "string" || !HEX.test(hex.trim())) return null;
  let h = hex.trim().replace(/^#/, "");
  if (h.length <= 4) h = [...h].map((c) => c + c).join("");
  const [r, g, b] = [0, 2, 4].map((i) => parseInt(h.slice(i, i + 2), 16) / 255);
  return 0.2126 * r + 0.7152 * g + 0.0722 * b < 0.5;
};

/**
 * A CSS value that is one or more gradients and nothing else: only gradient and colour functions, no url(),
 * no ";" or braces. (The shell paints any background value containing "-gradient(" — so a value that also
 * carried url(https://…) made every device fetch that address.)
 */
export const safeGradient = (css: unknown): string | null => {
  if (typeof css !== "string") return null;
  const v = css.trim();
  if (!v || v.length > 600 || !/^(linear|radial|conic)-gradient\(/.test(v)) return null;
  if (!/^[\w\s#%.,()/+-]+$/.test(v)) return null;
  const fns = [...v.matchAll(/([a-z-]+)\(/gi)].map((m) => m[1].toLowerCase());
  const allowed = new Set(["linear-gradient", "radial-gradient", "conic-gradient", "rgb", "rgba", "hsl", "hsla"]);
  if (!fns.every((f) => allowed.has(f))) return null;
  let depth = 0;
  for (const ch of v) {
    if (ch === "(") depth++;
    else if (ch === ")" && --depth < 0) return null;
  }
  return depth === 0 ? v : null;
};

const setTheme: Validate = (a, _ctx) => {
  const actions: Action[] = [];
  // Only known roles with a hex colour: anything else in `colors` is dropped.
  const raw = a.colors && typeof a.colors === "object" && !Array.isArray(a.colors) ? a.colors : null;
  const picked = raw
    ? Object.fromEntries(PALETTE_ROLES.filter((k) => typeof raw[k] === "string" && HEX.test(raw[k].trim())).map((k) => [k, raw[k].trim()]))
    : {};
  const colors = Object.keys(picked).length ? picked : undefined;
  const asked = typeof a.value === "string" ? a.value.trim().toLowerCase() : "";
  // The mode: what was asked ("dark"/"light"); with colours only, the one that fits the background colour
  // (it used to be forced to dark, so a light palette got dark-mode defaults — AUDIT.md B18); else left alone.
  const fromBg = colors ? isDark(colors.bg) : null;
  const value = asked === "dark" || asked === "light" ? asked : fromBg === null ? undefined : fromBg ? "dark" : "light";
  if (value || colors) actions.push({ tool: "set_theme", ...(value ? { value } : {}), colors });
  return actions;
};

const setBackground: Validate = (a, _ctx) => {
  const actions: Action[] = [];
  // An uploaded image as wallpaper (file the user attached/sent), a full CSS gradient, or a preset/hex.
  const ids = (list: unknown[]) => list.map((s) => String(s).trim()).filter((s) => /^[A-Za-z0-9_-]{1,80}$/.test(s));
  const value = typeof a.value === "string" ? a.value.trim() : "";
  if (Array.isArray(a.images) && ids(a.images).length) actions.push({ tool: "set_background", value: "random:" + ids(a.images).join(",") });
  else if (typeof a.image === "string" && ids([a.image]).length)
    actions.push({ tool: "set_background", value: "image:" + ids([a.image])[0] });
  else if (safeGradient(a.css)) actions.push({ tool: "set_background", value: safeGradient(a.css) as string });
  // `value` is a preset, a colour, or a gradient — checked like `css` (it used to be passed through as is).
  else if (/^(aurora|calm|none|shedware|theme)$/.test(value) || HEX.test(value)) actions.push({ tool: "set_background", value });
  else if (safeGradient(value)) actions.push({ tool: "set_background", value: safeGradient(value) as string });
  return actions;
};

const setLanguage: Validate = (a, _ctx) => {
  const actions: Action[] = [];
  if (LANGS.includes(a.lang)) actions.push({ tool: "set_language", lang: a.lang });
  return actions;
};

// Where the chat panel is and how large: the shell settings `dock` and `chat` (host-web/js/chat-place.js reads
// them). The assistant names a place, a size, or both; a size alone keeps the place.
// "shown" is not a place: it brings a hidden panel back to the place it was put away from.
const CHAT_POSITIONS = ["right", "left", "bottom", "float", "hidden", "shown"];
const CHAT_PLACES = ["right", "left", "bottom", "float"];
/** What the panel measures when no size was chosen (host-web/css/chat.css). */
const CHAT_DEFAULTS = { width: 300, height: 220, floatWidth: 360, floatHeight: 520 };
const CHAT_X: Record<string, number> = { left: 0, center: 0.5, centre: 0.5, middle: 0.5, right: 1 };
const CHAT_Y: Record<string, number> = { top: 0, center: 0.5, centre: 0.5, middle: 0.5, bottom: 1 };
const px = (v: unknown, least: number, most: number): number | null => {
  const n = Math.round(Number(v));
  return Number.isFinite(n) && n > 0 ? Math.max(least, Math.min(most, n)) : null;
};
const setChatPosition: Validate = (a, _ctx) => {
  const word = (v: unknown) => (typeof v === "string" ? v.trim().toLowerCase() : "");
  const position = word(a.position);
  const out: Action = { tool: "set_chat_position" };
  if (CHAT_POSITIONS.includes(position)) out.position = position;
  const width = px(a.width, 220, 1600);
  const height = px(a.height, 140, 1400);
  if (width) out.width = width;
  if (height) out.height = height;
  // Own keys only: "constructor" and "__proto__" are "in" every object.
  if (Object.hasOwn(CHAT_X, word(a.x))) out.x = CHAT_X[word(a.x)];
  if (Object.hasOwn(CHAT_Y, word(a.y))) out.y = CHAT_Y[word(a.y)];
  // A place, a size or a corner: one of them at least. A request with none says nothing.
  return Object.keys(out).length > 1 ? [out] : [];
};

const shownPlace = (d: unknown): string => (CHAT_PLACES.includes(String(d)) ? String(d) : "right");

/**
 * The place a set_chat_position action leaves the panel in (for a hidden panel: the place it comes back to).
 * @param current the shell settings now
 * @param action a validated set_chat_position action
 */
const placeAfter = (current: any, action: any): string => {
  const now = String(current?.dock || "right");
  if (CHAT_PLACES.includes(action.position)) return action.position;
  return shownPlace(now === "hidden" ? current?.dockShown : now);
};

/**
 * The settings a set_chat_position action changes, given the settings as they are. The stored sizes that the
 * action does not name are kept: asking for a wider column must not forget the strip's height. A field that
 * means nothing in the place the panel is in changes nothing (chatPlaceUnused names it).
 * @param current the shell settings now
 * @param action a validated set_chat_position action
 */
export const chatPlacePatch = (current: any, action: any): Record<string, unknown> => {
  const now = String(current?.dock || "right");
  const patch: Record<string, unknown> = {};
  if (action.position === "hidden") {
    if (now !== "hidden") {
      patch.dock = "hidden";
      patch.dockShown = shownPlace(now); // the place it comes back to
    }
  } else if (action.position === "shown") {
    if (now === "hidden") patch.dock = shownPlace(current?.dockShown);
  } else if (action.position && action.position !== now) patch.dock = action.position;
  const place = placeAfter(current, action);
  const old = current?.chat && typeof current.chat === "object" ? current.chat : {};
  const chat: any = { ...old, float: { ...(old.float && typeof old.float === "object" ? old.float : {}) } };
  let sized = false;
  const set = (box: any, key: string, value: unknown) => {
    if (value === undefined || value === null || value === 0) return;
    box[key] = value;
    sized = true;
  };
  if (place === "float") {
    set(chat.float, "w", action.width);
    set(chat.float, "h", action.height);
    if (action.x !== undefined) ((chat.float.x = action.x), (sized = true));
    if (action.y !== undefined) ((chat.float.y = action.y), (sized = true));
  } else if (place === "bottom") set(chat, "height", action.height);
  else set(chat, "width", action.width);
  if (sized) patch.chat = chat;
  return patch;
};

/**
 * The fields of a set_chat_position action that mean nothing in the place the panel ends up in: a width for
 * the strip along the bottom, a height for a column, a corner for a panel that does not float. They used to be
 * dropped without a word, and the assistant then told the owner it had been done.
 * @returns the names of those fields
 */
export const chatPlaceUnused = (current: any, action: any): string[] => {
  const place = placeAfter(current, action);
  if (place === "float") return [];
  const unused: string[] = [];
  if (action.width && place === "bottom") unused.push("width");
  if (action.height && place !== "bottom") unused.push("height");
  if (action.x !== undefined) unused.push("x");
  if (action.y !== undefined) unused.push("y");
  return unused;
};

/**
 * Where the chat panel is and how large, in words, for the assistant's state: "make it narrower" is a guess
 * without the width it has.
 * @param settings the shell settings
 */
export const chatPlaceLine = (settings: any): string => {
  const now = String(settings?.dock || "right");
  const place = shownPlace(now === "hidden" ? settings?.dockShown : now);
  const c = settings?.chat && typeof settings.chat === "object" ? settings.chat : {};
  const f = c.float && typeof c.float === "object" ? c.float : {};
  const n = (v: unknown, fallback: number) => (Number(v) > 0 ? Math.round(Number(v)) : fallback);
  const side = (v: unknown, low: string, high: string) =>
    Number(v) === 0 ? low : Number(v) === 0.5 ? "centre" : Number(v) === 1 ? high : "";
  const what =
    place === "bottom"
      ? `a strip along the bottom, ${n(c.height, CHAT_DEFAULTS.height)} px high (it has no width of its own)`
      : place === "float"
        ? `floating, ${n(f.w, CHAT_DEFAULTS.floatWidth)} px wide and ${n(f.h, CHAT_DEFAULTS.floatHeight)} px high` +
          (side(f.x ?? 1, "left", "right") && side(f.y ?? 1, "top", "bottom")
            ? `, at the ${side(f.y ?? 1, "top", "bottom")} ${side(f.x ?? 1, "left", "right")}`
            : ", where the owner dragged it")
        : `a column on the ${place}, ${n(c.width, CHAT_DEFAULTS.width)} px wide (it has no height of its own)`;
  return now === "hidden" ? `hidden; shown again it is ${what}` : what;
};

const showSkins: Validate = () => [{ tool: "show_skins" }];

const redesignShell: Validate = (a, _ctx) => {
  const actions: Action[] = [];
  if (typeof a.text === "string" && a.text.trim())
    actions.push({
      tool: "redesign_shell",
      text: a.text.trim(),
      ...(typeof a.name === "string" && a.name.trim() ? { name: a.name.trim().slice(0, 60) } : {}),
    });
  return actions;
};

// i18n-ok-begin: English text for the model. The Vietnamese in it is example owner phrases and sample
// names, never text shown to the user.
export const appearanceTools: ToolDef[] = [
  {
    name: "set_theme",
    group: "appearance",
    doc: () => [`  {"tool":"set_theme","value":"dark|light","colors":{"bg":"#..","surface":"#..","fg":"#..","accent":"#..","line":"#.."}}`],
    validate: setTheme,
  },
  {
    name: "set_background",
    group: "appearance",
    doc: () => [
      `  {"tool":"set_background","value":"aurora|calm|none|shedware|<#hex>"}   // OR compose any look:`,
      `  {"tool":"set_background","css":"linear-gradient(135deg,#1a0e2e,#0d1b2a)"}  // free CSS gradient`,
      `  {"tool":"set_background","image":"<file_id>"}  // an UPLOADED image as wallpaper — use the id of a file the user attached/sent (see FILES); covers the screen`,
      `  {"tool":"set_background","images":["<file_id>","<file_id>",…]}  // rotate a RANDOM wallpaper from these uploaded images EACH TIME the shell loads (use real file_ids from FILES)`,
    ],
    validate: setBackground,
  },
  {
    name: "set_language",
    group: "appearance",
    doc: () => [
      `  {"tool":"set_language","lang":"vi|en"}  // change the OS language (your replies + NEW app labels follow it; EXISTING apps keep their baked-in language until rebuilt). IMPORTANT — confirm SCOPE first: if the user's request doesn't make clear whether they mean just the chat or the whole interface, do NOT set it blindly; reply with ONE short clarifying question (in their current language) and emit NO action. Only use set_language after they confirm. When you DO emit set_language, write this turn's "reply" in the NEW language (the one in "lang"), not the current one — the switch applies from this very reply.`,
    ],
    validate: setLanguage,
  },
  {
    name: "set_chat_position",
    group: "appearance",
    doc: () => [
      `  {"tool":"set_chat_position","position":"right|left|bottom|float|hidden|shown","width":<px>,"height":<px>,"x":"left|center|right","y":"top|center|bottom"}  // where the CHAT panel is and how large. position: a column on the right or the left, a strip along the bottom, "float" (a panel over the content that the owner can drag anywhere), hidden (a button shows it again), or shown (a hidden panel comes back where it was). width: of the column, or of the floating panel. height: of the bottom strip, or of the floating panel. x, y: the corner or side a FLOATING panel sits at. Every field is optional: a size alone keeps the place. The OS STATE says where the panel is and how large ("The CHAT panel now"): start from those numbers ("narrower" = clearly less than the width it has now), and send only fields that mean something there: a column has no height, the strip no width, only a floating panel has x and y; name the position too when the wish needs another place ("a small chat in the bottom right corner" → {"position":"float","width":340,"height":420,"x":"right","y":"bottom"}). Instant, on every device.`,
    ],
    validate: setChatPosition,
  },
  {
    name: "redesign_shell",
    group: "appearance",
    doc: () => [
      `  {"tool":"redesign_shell","name":"<a 2-4 word NAME for this look, in the owner's language — what the owner sees it called in the chat and in the list of looks, e.g. \"Widget sát mép phải\">","text":"<describe the new LOOK: home layout, chrome arrangement, overall style>"}  // rewrites the OS's look (skin); PREVIEW + owner-sign to apply, NOT instant`, // i18n-ok: example of a look's name
    ],
    validate: redesignShell,
  },
  {
    name: "show_skins",
    group: "appearance",
    doc: () => [
      `  {"tool":"show_skins"}   // show, in the chat, the looks that already exist (each with a small picture) for the owner to pick one: when they ask to see, choose or switch looks, or do not know what looks there are. It changes nothing. A NEW look is redesign_shell.`,
    ],
    validate: showSkins,
  },
];
// i18n-ok-end
