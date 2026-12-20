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
  else if (/^(aurora|calm|none|theme)$/.test(value) || HEX.test(value)) actions.push({ tool: "set_background", value });
  else if (safeGradient(value)) actions.push({ tool: "set_background", value: safeGradient(value) as string });
  return actions;
};

const setLanguage: Validate = (a, _ctx) => {
  const actions: Action[] = [];
  if (LANGS.includes(a.lang)) actions.push({ tool: "set_language", lang: a.lang });
  return actions;
};

const CHAT_POSITIONS = ["right", "bottom", "hidden"];
const setChatPosition: Validate = (a, _ctx) => {
  const position = typeof a.position === "string" ? a.position.trim().toLowerCase() : "";
  return CHAT_POSITIONS.includes(position) ? [{ tool: "set_chat_position", position }] : [];
};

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
      `  {"tool":"set_background","value":"aurora|calm|none|<#hex>"}   // OR compose any look:`,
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
      `  {"tool":"set_chat_position","position":"right|bottom|hidden"}  // where the CHAT panel sits: a column on the right, a strip along the bottom, or hidden (a button on the top bar shows it again). Instant, the same setting as Settings → Configuration.`,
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
];
// i18n-ok-end
