// Master tools — Widgets on the home board, the home screen, workspaces.
// Each tool: the line(s) the model reads in the prompt, and the check its emitted action must pass.
// Moved here unchanged from master.mjs (AUDIT.md step 2.2).
import { isWidgetSize } from "../../../host-web/js/widget-sizes.mjs";
import type { Action, ToolDef, Validate } from "./types.ts";

const addWidget: Validate = (a, _ctx) => {
  const actions: Action[] = [];
  const app = typeof a.app === "string" ? a.app.trim() : "";
  const title = typeof a.title === "string" ? a.title.trim() : undefined;
  const size = isWidgetSize(a.size) ? a.size : undefined;
  if (app) actions.push({ tool: "add_widget", app, title, ...(size ? { size } : {}) });
  else if (typeof a.kind === "string" && a.kind.trim())
    actions.push({
      tool: "add_widget",
      kind: a.kind.trim(),
      type: typeof a.type === "string" ? a.type.trim() : undefined,
      title,
      ...(size ? { size } : {}),
    });
  return actions;
};

const removeWidget: Validate = (a, _ctx) => {
  const actions: Action[] = [];
  const title = typeof a.title === "string" ? a.title.trim() : "";
  const type = typeof a.type === "string" ? a.type.trim() : "";
  const wid = typeof a.id === "string" && /^w-[0-9A-Za-z]{1,40}$/.test(a.id.trim()) ? a.id.trim() : "";
  if (wid) actions.push({ tool: "remove_widget", id: wid });
  else if (title || type) actions.push({ tool: "remove_widget", title: title || undefined, type: type || undefined });
  return actions;
};

const moveWidget: Validate = (a, _ctx) => {
  const actions: Action[] = [];
  const to = ["first", "last"].includes(a.to) ? a.to : null;
  const rel = ["above", "below", "left_of", "right_of"].includes(a.to) && typeof a.of === "string" && a.of.trim() ? a.to : null;
  if (typeof a.title === "string" && a.title.trim() && to) actions.push({ tool: "move_widget", title: a.title.trim(), to });
  else if (typeof a.title === "string" && a.title.trim() && rel)
    actions.push({ tool: "move_widget", title: a.title.trim(), to: rel, of: a.of.trim() });
  return actions;
};

const resizeWidget: Validate = (a, _ctx) => {
  const actions: Action[] = [];
  if (typeof a.title === "string" && a.title.trim() && isWidgetSize(a.size))
    actions.push({ tool: "resize_widget", title: a.title.trim(), size: a.size });
  return actions;
};

const setHome: Validate = (a, _ctx) => {
  const actions: Action[] = [];
  const o: Action = { tool: "set_home" };
  if (typeof a.greeting === "string" && a.greeting.trim()) o.greeting = a.greeting.trim();
  else if (a.greeting === false || a.show_greeting === false)
    o.greeting = false; // hide the greeting line
  else if (a.show_greeting === true) o.greeting = ""; // re-show (text falls back to default)
  for (const k of ["hint", "clock", "top_clock"]) if (typeof a[k] === "boolean") o[k] = a[k];
  if (Object.keys(o).length > 1) actions.push(o);
  return actions;
};

const newWorkspace: Validate = (a, _ctx) => {
  const actions: Action[] = [];
  if (typeof a.name === "string" && a.name.trim())
    actions.push({ tool: "new_workspace", name: a.name.trim(), kind: a.kind === "home" ? "home" : "work" });
  return actions;
};

const switchWorkspace: Validate = (a, _ctx) => {
  const actions: Action[] = [];
  if (typeof a.name === "string" && a.name.trim()) actions.push({ tool: "switch_workspace", name: a.name.trim() });
  return actions;
};

const renameWorkspace: Validate = (a, _ctx) => {
  const actions: Action[] = [];
  if (typeof a.name === "string" && a.name.trim() && typeof a.to === "string" && a.to.trim())
    actions.push({ tool: "rename_workspace", name: a.name.trim(), to: a.to.trim() });
  return actions;
};

const deleteWorkspace: Validate = (a, _ctx) => {
  const actions: Action[] = [];
  if (typeof a.name === "string" && a.name.trim()) actions.push({ tool: "delete_workspace", name: a.name.trim() });
  return actions;
};

// i18n-ok-begin: English text for the model. The Vietnamese in it is example owner phrases and sample
// names, never text shown to the user.
export const widgetsTools: ToolDef[] = [
  {
    name: "add_widget",
    group: "widgets",
    doc: () => [
      `  {"tool":"add_widget","kind":"count|list|value|clock","type":"<entity type, e.g. shopping_item>","title":"<short>","size":"<optional tile size name>"}  // a fixed data lens`,
      `  {"tool":"add_widget","app":"<an installed app id>","title":"<short>","size":"<optional tile size name>"}  // a mini-app widget: a view app drawing itself, fed a per-second time tick`,
    ],
    validate: addWidget,
  },
  {
    name: "remove_widget",
    group: "widgets",
    doc: () => [
      `  {"tool":"remove_widget","id":"<the tile's id from the Shell layout, e.g. w-01ABCDEF>"}  // take ONE widget off — ALWAYS use the id when the layout shows it`,
      `  {"tool":"remove_widget","title":"<widget title, e.g. Đi chợ>","type":"<entity type, optional>"}  // only when no id is known; removes EVERY widget matching`,
    ],
    validate: removeWidget,
  },
  {
    name: "move_widget",
    group: "widgets",
    doc: () => [
      `  {"tool":"move_widget","title":"<widget title>","to":"above|below|left_of|right_of","of":"<another widget's title>"}  // put a home widget next to another one`,
      `  {"tool":"move_widget","title":"<widget title>","to":"first|last"}  // first = top-left corner of the home grid, last = on a row under everything`,
    ],
    validate: moveWidget,
  },
  {
    name: "resize_widget",
    group: "widgets",
    doc: () => [
      `  {"tool":"resize_widget","title":"<widget title>","size":"<tile size name>"}  // give a home widget another of the fixed tile sizes`,
    ],
    validate: resizeWidget,
  },
  {
    name: "set_home",
    group: "widgets",
    doc: () => [
      `  {"tool":"set_home","greeting":"<text>" | false,"hint":true|false,"clock":true|false,"top_clock":true|false}  // home chrome (all optional). greeting: a string sets+shows the greeting text; false HIDES the greeting line entirely ("bỏ/ẩn lời chào" → greeting:false). hint/clock/top_clock show/hide the hint line, the big time, the top-bar clock.`,
    ],
    validate: setHome,
  },
  {
    name: "new_workspace",
    group: "widgets",
    doc: () => [
      `  {"tool":"new_workspace","name":"<name>"}  // a new, empty space of its own (its own widgets + its own open apps); it becomes the one on screen`,
    ],
    validate: newWorkspace,
  },
  {
    name: "switch_workspace",
    group: "widgets",
    doc: () => [`  {"tool":"switch_workspace","name":"<an existing workspace name>"}`],
    validate: switchWorkspace,
  },
  {
    name: "rename_workspace",
    group: "widgets",
    doc: () => [`  {"tool":"rename_workspace","name":"<an existing workspace name>","to":"<new name>"}`],
    validate: renameWorkspace,
  },
  {
    name: "delete_workspace",
    group: "widgets",
    doc: () => [
      `  {"tool":"delete_workspace","name":"<an existing workspace name>"}  // removes the space and the widgets on it (not the apps, not their data); never the last one — only when the user asks to delete it`,
    ],
    validate: deleteWorkspace,
  },
];
// i18n-ok-end
