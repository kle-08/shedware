// What the master is told on one turn. Every field is optional for the caller; `withDefaults` fills the
// rest. Shapes are the ones `server.mjs` builds in `handleSay` — kept loose where the prompt only prints them.
import { langName as languageName, osLang } from "../../i18n/i18n.mjs";

export type AppRef = { id: string; name?: string };
export type Turn = { role: string; text: string; appId?: string };
export type Widget = { id?: string; title?: string; widget?: string | null; type?: string | null; size?: string | null };
export type Workspace = { name: string; kind: string; active?: boolean; widgets: Widget[] };
/** An app window open on the device that sent the message (host-web/js/windows.js openWindows). */
export type OpenWindow = { id: string; minimized?: boolean; maximized?: boolean; front?: boolean; workspace?: string };
/** `shown`: an attached picture that travels inside this message, so the master sees it. */
export type FileRef = { id: string; name: string; mime?: string; summary?: string; shown?: boolean };
export type DesignRef = { id: string; name?: string; targetAppId?: string | null };
export type NotifySource = { id: string; name: string; on: boolean };
export type NotifyTiming = { quiet: { from: string; to: string } | null; gap: number } | null;
export type TaskRef = {
  id: string;
  title: string;
  every: string;
  status: string;
  last?: { ok?: boolean; title?: string } | null;
  /** "reminder" for a text told at a set time; absent for a task that looks something up. */
  kind?: string;
  prompt?: string;
  nextRun?: string | null;
};
/** A browser task whose folder is still kept (browser/agent.ts recent). */
export type BrowserTaskRef = { id: string; task: string; status: string; ended: number; saved: string[] };
export type ConnectorRef = {
  id: string;
  kind: string;
  host?: string;
  service?: string;
  missing?: string[];
  tools?: { name: string }[];
  /** offered by the server, not allowed by the registration */
  locked?: string[];
  [key: string]: unknown;
};
export type ServiceRef = { id: string; stub?: boolean; [key: string]: any };
export type Diagnostics = {
  recent?: { kind: string; text: string }[];
  openApp?: { name: string; source?: string; total?: number; language?: "rust" | "javascript"; files?: string[] } | null;
  review?: string;
} | null;

export type MasterContext = {
  apps: AppRef[];
  openApp: string | null;
  message: string;
  recent: Turn[];
  facts: string[];
  appStyle: string[];
  connectors: ConnectorRef[];
  files: FileRef[];
  layout: Workspace[];
  /** The app windows on the screen of the device that sent the message. */
  windows: OpenWindow[];
  /** Where the chat panel is and how large, in words (master/tools/appearance.ts chatPlaceLine). */
  chatPlace: string;
  trash: AppRef[];
  building: string[];
  awaiting: string[];
  notifications: NotifySource[];
  notifyTiming: NotifyTiming;
  tasks: TaskRef[];
  attached: FileRef | FileRef[] | null;
  services: ServiceRef[];
  buckets: string[];
  diagnostics: Diagnostics;
  lang: string;
  /** The owner's region as a model reads it ("country US, currency USD, …"), or "". */
  region: string;
  designOpen: string | null;
  designs: DesignRef[];
  /** Recent browser tasks whose folders are kept (a new one may go on with one). */
  browserTasks: BrowserTaskRef[];
  /** The time on the OS's clock, "2026-12-22T15:04, Tuesday", or "" when the caller did not give it. */
  now: string;
  /** Appended near the end: web research findings, or the retry nudge. */
  extra: string;
};

/** A context with `langName` resolved — what every section receives. */
export type SectionContext = MasterContext & { langName: string };

export const withDefaults = (input: Partial<MasterContext>): SectionContext => {
  const c: MasterContext = {
    apps: [],
    openApp: null,
    message: "",
    recent: [],
    facts: [],
    appStyle: [],
    connectors: [],
    files: [],
    layout: [],
    windows: [],
    chatPlace: "",
    trash: [],
    building: [],
    awaiting: [],
    notifications: [],
    notifyTiming: null,
    tasks: [],
    attached: null,
    services: [],
    buckets: [],
    diagnostics: null,
    lang: osLang(),
    region: "",
    designOpen: null,
    designs: [],
    browserTasks: [],
    now: "",
    extra: "",
    ...Object.fromEntries(Object.entries(input).filter(([, v]) => v !== undefined)),
  };
  return { ...c, langName: languageName(c.lang) }; // config-driven reply language (shell.lang)
};
