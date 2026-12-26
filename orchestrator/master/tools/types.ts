// Types shared by the master's tool definitions.

/** An action as the model wrote it: nothing about it is trusted yet. */
export type RawAction = Record<string, any>;
/** An action after validation: only known fields, normalised. This is what the dispatcher receives. */
export type Action = { tool: string; [key: string]: any };

export type ToolGroup = "core" | "apps" | "design" | "builds" | "files" | "data" | "widgets" | "appearance" | "services" | "notify";

/** What a validator may consult about the OS: ids that exist, what is open, what was just attached. */
export type ValidateContext = {
  openApp: string | null;
  attachedId: string | null;
  designOpen: string | null;
  notifications: { id: string }[];
  tasks: { id: string }[];
  /** ids of installed apps */
  known: Set<string>;
  /** ids of design drafts the OS listed (waiting, or open on screen) */
  draftIds: Set<string>;
  /** ids of registered services */
  knownSvc: Set<string>;
  /** names of the workspaces */
  workspaces: Set<string>;
  /** ids of apps in the trash */
  trashed: Set<string>;
};

/** Check and normalise one action. Returns what to keep: usually one action, [] to drop it. */
export type Validate = (a: RawAction, ctx: ValidateContext) => Action[];

export type ToolDef = {
  name: string;
  group: ToolGroup;
  /** The line(s) documenting this tool in the prompt, one per form, exactly as the model reads them.
   *  Fixed text: it must not depend on the turn, or the prompt cache stops working. */
  doc: () => string[];
  validate: Validate;
};
