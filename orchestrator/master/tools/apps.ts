// Master tools — Building, changing, reviewing and managing apps.
// Each tool: the line(s) the model reads in the prompt, and the check its emitted action must pass.
// Moved here unchanged from master.mjs (AUDIT.md step 2.2).
import { isWidgetSize } from "../../../host-web/js/widget-sizes.mjs";
import type { Action, ToolDef, Validate } from "./types.ts";

/** What a new app can be: see "surface" in prompts/master/rules-b.ts. */
const SURFACES = ["view", "canvas", "widget", "graphics"];

const createApp: Validate = (a, _ctx) => {
  const actions: Action[] = [];
  const surface = SURFACES.includes(a.surface) ? a.surface : undefined;
  const name = typeof a.name === "string" && a.name.trim() ? a.name.trim().slice(0, 40) : undefined;
  const size = surface === "widget" && isWidgetSize(a.size) ? a.size : undefined;
  if (typeof a.text === "string" && a.text.trim())
    actions.push({ tool: "create_app", text: a.text.trim(), surface, name, ...(size ? { size } : {}) });
  return actions;
};

/**
 * The app an action is aimed at. The open app is a valid target even if the DB does not list it (the device
 * asserts it is installed and open). An action that names NO app means the open one. An action that names an
 * app that does not exist is dropped: it used to fall back to the open app, so "rename <typo> to X" renamed —
 * and "revert <typo>" reverted — whatever happened to be open (AUDIT.md B16).
 */
export const targetApp = (a: any, openApp: string | null, known: Set<string>): string | null => {
  const named = typeof a.app_id === "string" ? a.app_id.trim() : "";
  if (!named) return openApp || null;
  return named === openApp || known.has(named) ? named : null;
};

const modifyApp: Validate = (a, { openApp, known }) => {
  const actions: Action[] = [];
  const id = targetApp(a, openApp, known);
  if (id && typeof a.text === "string" && a.text.trim()) actions.push({ tool: "modify_app", app_id: id, text: a.text.trim() });
  return actions;
};

const improveAppOrReviewApp: Validate = (a, { openApp, known }) => {
  const actions: Action[] = [];
  const id = targetApp(a, openApp, known);
  // Preserve the user's specific ask for improve_app (e.g. "match the theme, fix the clipping")
  // so the builder gets the real goal, not just the generic "improve quality" instruction.
  if (id)
    actions.push({
      tool: a.tool,
      app_id: id,
      ...(a.tool === "improve_app" && typeof a.text === "string" && a.text.trim() ? { text: a.text.trim() } : {}),
    });
  return actions;
};

/** At most this many icons in one action: each is a paid request to the image model. */
export const DRAW_ICONS_MAX = 24;
// Picture icons for apps that are installed (build/pictures.ts drawIcon). One entry per app: the app and what
// its icon shows. An entry whose app is not installed, or that has no words, is dropped.
const drawIcons: Validate = (a, { known }) => {
  const list = Array.isArray(a.icons) ? a.icons : a.app_id ? [{ app_id: a.app_id, shows: a.shows }] : [];
  const seen = new Set<string>();
  const icons: Array<{ app_id: string; shows: string }> = [];
  for (const it of list) {
    const id = it && typeof it.app_id === "string" ? it.app_id : "";
    const shows = it && typeof it.shows === "string" ? it.shows.trim().slice(0, 300) : "";
    if (!id || !known.has(id) || !shows || seen.has(id)) continue;
    seen.add(id);
    icons.push({ app_id: id, shows });
    if (icons.length >= DRAW_ICONS_MAX) break;
  }
  if (!icons.length) return [];
  const style = typeof a.style === "string" ? a.style.trim().slice(0, 300) : "";
  return [{ tool: "draw_icons", icons, ...(style ? { style } : {}) }];
};

const renameApp: Validate = (a, { openApp, known }) => {
  const actions: Action[] = [];
  const id = targetApp(a, openApp, known);
  if (id && typeof a.name === "string" && a.name.trim()) actions.push({ tool: "rename_app", app_id: id, name: a.name.trim() });
  return actions;
};

const deleteApp: Validate = (a, { openApp, known }) => {
  const actions: Action[] = [];
  const id = a.app_id && a.app_id === openApp ? openApp : known.has(a.app_id) ? a.app_id : null;
  if (id) actions.push({ tool: "delete_app", app_id: id });
  return actions;
};

const restoreApp: Validate = (a, { trashed }) => {
  const actions: Action[] = [];
  if (trashed.has(a.app_id)) actions.push({ tool: "restore_app", app_id: a.app_id });
  return actions;
};

const revertApp: Validate = (a, { openApp, known }) => {
  const actions: Action[] = [];
  const id = targetApp(a, openApp, known);
  if (id)
    actions.push({
      tool: "revert_app",
      app_id: id,
      to_version: typeof a.to_version === "string" && a.to_version.trim() ? a.to_version.trim() : null,
    });
  return actions;
};

// i18n-ok-begin: English text for the model. The Vietnamese in it is example owner phrases and sample
// names, never text shown to the user.
export const appsTools: ToolDef[] = [
  {
    name: "create_app",
    group: "apps",
    doc: () => [
      `  {"tool":"create_app","name":"<short app name, e.g. Ghi chú>","surface":"view|canvas|widget|graphics","size":"<ONLY with surface widget: a tile size name, see WIDGET SIZES>","text":"<full description of what to build>"}`,
    ],
    validate: createApp,
  },
  {
    name: "modify_app",
    group: "apps",
    doc: () => [`  {"tool":"modify_app","app_id":"<an installed app id>","text":"<the change to make>"}`],
    validate: modifyApp,
  },
  {
    name: "improve_app",
    group: "apps",
    doc: () => [`  {"tool":"improve_app","app_id":"<an installed app id>"}   // polish/fix, keep features`],
    validate: improveAppOrReviewApp,
  },
  {
    name: "review_app",
    group: "apps",
    doc: () => [`  {"tool":"review_app","app_id":"<an installed app id>"}   // screenshot + critique, no change`],
    validate: improveAppOrReviewApp,
  },
  {
    name: "draw_icons",
    group: "apps",
    doc: () => [
      `  {"tool":"draw_icons","style":"<ONE sentence of art style, the same for every icon>","icons":[{"app_id":"<an installed app id>","shows":"<what that app's icon shows, in a few words>"}, …]}   // PICTURE icons for installed apps, drawn by the image model, which the owner pays for. No build.`,
    ],
    validate: drawIcons,
  },
  {
    name: "rename_app",
    group: "apps",
    doc: () => [`  {"tool":"rename_app","app_id":"<an installed app id>","name":"<the new display name>"}`],
    validate: renameApp,
  },
  {
    name: "delete_app",
    group: "apps",
    doc: () => [`  {"tool":"delete_app","app_id":"<an installed app id>"}   // soft-delete → trash (recoverable ~30 days)`],
    validate: deleteApp,
  },
  {
    name: "restore_app",
    group: "apps",
    doc: () => [
      `  {"tool":"restore_app","app_id":"<an id from the TRASH list>"}   // offer to bring a deleted app back from the trash: the owner confirms it on a card`,
    ],
    validate: restoreApp,
  },
  {
    name: "revert_app",
    group: "apps",
    doc: () => [
      `  {"tool":"revert_app","app_id":"<an installed app id>","to_version":"<optional exact version; omit = the version right before current>"}   // roll an app BACK to a previous version (undo a build). "hoàn tác/quay lại bản trước/bản cũ" → this. Omit to_version for the immediately-previous one.`,
    ],
    validate: revertApp,
  },
];
// i18n-ok-end
