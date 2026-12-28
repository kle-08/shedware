// Types shared across the orchestrator's modules: the handful of dependencies almost every module is given.
// A module lists what it receives as `type Deps = Pick<CoreDeps, …> & { … }`, so the list is explicit and a
// wrong call to one of these is a type error.
import type { openDb } from "../storage/db.mjs";
import type { makeEntities } from "../storage/entities.mjs";

/** One published version of an app, as stored in the registry table. `caps` is the capabilities as JSON text. */
export type AppRow = {
  app_id: string;
  version: string;
  name: string | null;
  caps: string;
  signed_by: string;
  created_at: string;
  /** Present on a full row (latestVersion / getVersion), not in the allApps listing. */
  bundle_dir: string;
  /** The install's code, also on a full row only: what the app keeps is kept under it (lib/app-storage.ts). */
  install?: string;
  /** Not a column: build code adds it after reading the app's manifest ("rust" | "js"). */
  runtime?: string;
};
/** One build request of the queue. */
export type RequestRow = {
  id: number;
  kind: string;
  text: string;
  app_id: string | null;
  status: string;
  result: string | null;
  created_at: string;
};

type RawDb = ReturnType<typeof openDb>;
/**
 * The SQLite store: requests, app versions, usage counters, app key-value storage. The methods that return
 * rows are given their row types here (the driver only knows "a row of SQL values").
 */
export type Db = Omit<
  RawDb,
  "latestVersion" | "getVersion" | "versionsOf" | "allApps" | "appName" | "appKvAll" | "getRequest" | "nextQueued"
> & {
  latestVersion(appId: string): AppRow | undefined;
  getVersion(appId: string, version: string): AppRow | undefined;
  versionsOf(appId: string): Array<Pick<AppRow, "version" | "signed_by" | "name" | "created_at">>;
  allApps(): AppRow[];
  appName(appId: string): string | null;
  appKvAll(appId: string): Array<{ key: string; value: Uint8Array }>;
  getRequest(id: number): RequestRow | undefined;
  nextQueued(): RequestRow | undefined;
};
/** The entity layer: typed data with grants, provenance and an operation log. */
export type Entities = ReturnType<typeof makeEntities>;
/** Send an event to every connected shell (the `/events` stream). */
export type Broadcast = (event: { type: string; [key: string]: unknown }) => void;
/** Add a line to the activity feed. */
export type LogActivity = (kind: string, text: string) => void;
/** A user-facing string in the OS language (or `lang`), with `{name}` placeholders filled from `vars`. */
export type Tx = (key: string, vars?: Record<string, unknown>, lang?: string) => string;
/** Post a line in the chat as the OS, and keep it in the history. */
export type SayDone = (text: string) => void;

export type CoreDeps = {
  db: Db;
  entities: Entities;
  broadcast: Broadcast;
  logActivity: LogActivity;
  tx: Tx;
  sayDone: SayDone;
};
