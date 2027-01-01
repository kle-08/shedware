// Every place the orchestrator keeps something on disk (AUDIT.md step 1.2).
//
// Before this file, about sixty lines across twenty modules each built their own path from the repository
// root or the home directory. Some honoured an override from the environment and some did not, so an
// orchestrator started "somewhere else" for a test still read and wrote the owner's real files (B28).
//
// One variable moves everything the orchestrator owns: PAI_DATA_DIR (registry, workspace, trash, database,
// backups). Secrets have their own (PAI_KEY_DIR), and so has the folder the shell serves apps from
// (PAI_WEB_APPS_DIR). A second orchestrator that sets these three shares nothing with the first.
//
// All functions read the environment when CALLED, not when this module loads, so a test may set an override
// first. With no override set, every path is exactly where it has always been.
import { homedir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

/** The repository root (ends with a separator, as it always has). */
export const REPO: string = fileURLToPath(new URL("../..", import.meta.url));

const env = process.env;
const ORCH = join(REPO, "orchestrator");

/** Overrides of a single file or folder inside the registry: variable → what it holds. */
export const STATE_OVERRIDES: Record<string, string> = {
  PAI_DEVICE_PUB: "the paired device's public key",
  PAI_PENDING_FILE: "builds waiting for the owner's approval",
  PAI_CONTEXT_FILE: "per-app context packs",
  PAI_REVIEWS_FILE: "the last review of each app",
  PAI_NOTIFY_PREFS: "notification switches and quiet hours",
  PAI_NOTIF_FILE: "the notification inbox",
  PAI_ACTIVITY_LOG: "the activity log",
  PAI_SKIN_STATE: "the folder holding the active skin's state",
  PAI_DESIGNS_DIR: "design drafts",
  PAI_TRASH_WIDGETS_FILE: "widgets removed from the home screen",
  PAI_TASKS_FILE: "the master's recurring tasks",
  PAI_SCHED_DIR: "scheduled app runs",
  PAI_MCP_HOMES: "home directories of the caged MCP servers",
};

/** Everything the orchestrator owns. `PAI_DATA_DIR`; default: the orchestrator folder of the source tree. */
const dataDir = (...segs: string[]): string => join(env.PAI_DATA_DIR || ORCH, ...segs);

/** The registry: installed app versions and the OS's own state files. `PAI_REGISTRY_DIR`. */
const registry = (...segs: string[]): string => join(env.PAI_REGISTRY_DIR || dataDir("registry"), ...segs);

/** A registry file or folder with its own override variable (listed in STATE_OVERRIDES). */
const state = (variable: string, ...segs: string[]): string => {
  if (!(variable in STATE_OVERRIDES)) throw new Error(`config/paths: ${variable} is not listed in STATE_OVERRIDES`);
  return env[variable] || registry(...segs);
};

/** Secrets: provider keys, signing keys, push keys. `PAI_KEY_DIR`; default `~/.config/pai-os`. */
const keyDir = (...segs: string[]): string => join(env.PAI_KEY_DIR || join(homedir(), ".config", "pai-os"), ...segs);

/** The database. `PAI_DB` (a file, or ":memory:"). */
const db = (): string => env.PAI_DB || dataDir("orchestrator.db");

/** Nightly database backups. `PAI_BACKUP_DIR`. They stay NEXT TO the database they are backups of, so an
 *  orchestrator on another database can never write into, or prune, this one's backups. */
const backups = (...segs: string[]): string => {
  if (env.PAI_BACKUP_DIR) return join(env.PAI_BACKUP_DIR, ...segs);
  if (!env.PAI_DB) return dataDir("backups", ...segs);
  return env.PAI_DB === ":memory:" ? registry(".backups", ...segs) : join(dirname(env.PAI_DB), "backups", ...segs);
};

export const paths = {
  dataDir,
  registry,
  state,
  keyDir,
  db,
  backups,
  /** Build worktrees. `PAI_WORKSPACE_DIR`. */
  workspace: (...segs: string[]): string => join(env.PAI_WORKSPACE_DIR || dataDir("workspace"), ...segs),
  /** Soft-deleted apps, kept about 30 days. `PAI_TRASH_DIR`. */
  trash: (...segs: string[]): string => join(env.PAI_TRASH_DIR || dataDir("trash"), ...segs),
  /** Screenshots of games under review, which the vision critic reads. `PAI_SHOTS_DIR`; default: the owner's
   *  Pictures/Screenshots folder. */
  shots: (...segs: string[]): string => join(env.PAI_SHOTS_DIR || join(homedir(), "Pictures", "Screenshots"), ...segs),
  /** Where the orchestrator's data is when NOTHING is overridden: inside the source tree. The build cage masks
   *  these whatever the overrides say — an orchestrator pointed at another data folder (a test, a second
   *  instance) still has the owner's real data sitting here (build/sandbox.mjs). */
  defaultDataPlaces: (): string[] => [
    join(ORCH, "registry"),
    join(ORCH, "workspace"),
    join(ORCH, "trash"),
    join(ORCH, "backups"),
    join(ORCH, "orchestrator.db"),
    join(REPO, "host-web", "apps"),
  ],
  /**
   * Where the built-in browser writes when it runs as a user of its own, which is only where the OS is root (the
   * Docker image; browser/browser.ts browserUser): beside the key folder (`~/.config/pai-os-browser`), never in
   * it, so that user is never let into it. It follows the key folder, so an instance with a key folder of its own
   * (a test, a staging copy) has browsers of its own too. A cage does not show it (build/sandbox.mjs).
   */
  browserOwn: (...segs: string[]): string => join(`${keyDir()}-browser`, ...segs),
  /** The skins that come with the code (skins/bundled.ts): always the repository's own, whatever is overridden. */
  bundledSkins: (...segs: string[]): string => join(REPO, "host-web", "skins", ...segs),
  /** The apps that come with the code (apps/starter.ts): always the repository's own, whatever is overridden. */
  starterApps: (...segs: string[]): string => join(REPO, "starter-apps", ...segs),
  /** What the shell serves as installed apps. `PAI_WEB_APPS_DIR`. */
  webApps: (...segs: string[]): string => join(env.PAI_WEB_APPS_DIR || join(REPO, "host-web", "apps"), ...segs),
  /** The folder the shell is served from: the public keys it trusts (`keys/`) and its signed config
   *  (`system/`) are written there. `PAI_WEB_DIR`; when only the apps folder is redirected, its parent — so
   *  an orchestrator on a temp apps folder can never replace the keys the real shell trusts. */
  webRoot: (...segs: string[]): string =>
    join(env.PAI_WEB_DIR || (env.PAI_WEB_APPS_DIR ? dirname(env.PAI_WEB_APPS_DIR) : join(REPO, "host-web")), ...segs),
};
