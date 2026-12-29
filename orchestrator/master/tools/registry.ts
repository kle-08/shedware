// The master's tools, in one place (AUDIT.md step 2.2). A tool's prompt line and its validation used to live
// in two files and drift apart; here they are one definition, grouped by area in the files next to this one.
//
// PROMPT_ORDER is the order the tools are listed in the prompt. It is today's order, kept so the prompt is
// byte for byte what it was; it is not the grouping.
import { coreTools } from "./core.ts";
import { appsTools } from "./apps.ts";
import { designTools } from "./design.ts";
import { buildsTools } from "./builds.ts";
import { filesTools } from "./files.ts";
import { dataTools } from "./data.ts";
import { widgetsTools } from "./widgets.ts";
import { appearanceTools } from "./appearance.ts";
import { servicesTools } from "./services.ts";
import { notifyTools } from "./notify.ts";
import type { Action, RawAction, ToolDef, ValidateContext } from "./types.ts";

const ALL: ToolDef[] = [
  ...coreTools,
  ...appsTools,
  ...designTools,
  ...buildsTools,
  ...filesTools,
  ...dataTools,
  ...widgetsTools,
  ...appearanceTools,
  ...servicesTools,
  ...notifyTools,
];

const PROMPT_ORDER = [
  "create_app",
  "design_app",
  "build_design",
  "create_service",
  "add_backing_service",
  "stop_service",
  "modify_service",
  "amend_build",
  "cancel_build",
  "set_service_config",
  "ask_secrets",
  "start_service",
  "modify_app",
  "propose_connector",
  "propose_connector_tools",
  "propose_context",
  "edit_data",
  "delete_data",
  "organize_files",
  "research",
  "read_source",
  "browse",
  "improve_app",
  "review_app",
  "rename_app",
  "draw_icons",
  "delete_app",
  "restore_app",
  "revert_app",
  "open_app",
  "manage_windows",
  "remember",
  "forget",
  "set_theme",
  "set_background",
  "set_notifications",
  "propose_task",
  "remind",
  "set_task",
  "set_notify_timing",
  "set_language",
  "add_widget",
  "remove_widget",
  "move_widget",
  "resize_widget",
  "set_home",
  "set_chat_position",
  "new_workspace",
  "switch_workspace",
  "rename_workspace",
  "delete_workspace",
  "redesign_shell",
  "show_skins",
  "read_file",
  "open_files",
  "show_file",
  "make_picture",
  "edit_file",
  "process_files",
  "import_file",
  "export_pdf",
  "revert_file",
  "answer",
];

const BY_NAME = new Map(ALL.map((d) => [d.name, d]));
if (BY_NAME.size !== ALL.length) throw new Error("master tools: a tool is defined twice");
if (PROMPT_ORDER.length !== ALL.length || PROMPT_ORDER.some((n) => !BY_NAME.has(n)))
  throw new Error("master tools: PROMPT_ORDER and the definitions disagree");

/** Every tool, in the order the prompt lists them. */
export const TOOL_DEFS: ToolDef[] = PROMPT_ORDER.map((n) => BY_NAME.get(n) as ToolDef);
export const toolByName = (name: unknown): ToolDef | undefined => (typeof name === "string" ? BY_NAME.get(name) : undefined);

/** The tool block of the prompt. */
export const toolDocLines = (): string[] => TOOL_DEFS.flatMap((d) => d.doc());

type PlanContext = {
  apps: { id: string }[];
  openApp: string | null;
  attachedId?: string | null;
  trash?: { id: string }[];
  services?: { id: string }[];
  designOpen?: string | null;
  designs?: { id: string }[];
  notifications?: { id: string }[];
  tasks?: { id: string }[];
  layout?: { name: string }[];
};

/** The lookups validators need, built once per plan. */
export const validateContext = ({
  apps,
  openApp,
  attachedId = null,
  trash = [],
  services = [],
  designOpen = null,
  designs = [],
  notifications = [],
  tasks = [],
  layout = [],
}: PlanContext): ValidateContext => ({
  openApp,
  attachedId,
  designOpen,
  notifications,
  tasks,
  known: new Set(apps.map((a) => a.id)),
  draftIds: new Set([...designs.map((d) => d.id), ...(designOpen ? [designOpen] : [])]),
  knownSvc: new Set(services.map((x) => x.id)),
  trashed: new Set(trash.map((t) => t.id)),
  workspaces: new Set(layout.map((w) => w.name).filter((n) => typeof n === "string")),
});

/** Keep only actions of known tools that pass their tool's check, normalised, in the order given. */
export const validateActions = (raw: RawAction[], ctx: ValidateContext): Action[] => {
  const actions: Action[] = [];
  for (const a of raw) {
    const def = a ? toolByName(a.tool) : undefined;
    if (def) actions.push(...def.validate(a, ctx));
  }
  return actions;
};
