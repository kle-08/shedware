// The orchestrator's log (AUDIT.md step 1.4). One line per event, tagged with the part that wrote it:
//
//   [say] "…" — asking master…          log.info("say", …)
//   [master] call failed: …             log.error("master", "call failed", err)
//
// By default the lines look exactly as they did when each module called console.log itself, so anything
// that reads the orchestrator's output keeps working. Two settings change that:
//   PAI_LOG_LEVEL   debug | info (default) | warn | error — lines below the level are dropped
//   PAI_LOG_FORMAT  json — one JSON object per line: {"ts","level","tag","msg", …fields}
// warn and error go to stderr, the rest to stdout ("usage" lines too go to stderr, as they always have: the
// eval runner and the playthrough harness read them there).
import { settings } from "../config/settings.ts";

type Level = "debug" | "info" | "warn" | "error";
const ORDER: Record<Level, number> = { debug: 10, info: 20, warn: 30, error: 40 };
const STDERR_TAGS = new Set(["usage"]);

/** The text of whatever was thrown. */
export const errorText = (e: unknown): string => String((e && (e as Error).message) || e);

const emit = (level: Level, tag: string, message: string, err?: unknown): void => {
  const min = ORDER[(settings.raw("PAI_LOG_LEVEL") || "info") as Level] ?? ORDER.info;
  if (ORDER[level] < min) return;
  const msg = err === undefined ? message : `${message}: ${errorText(err)}`;
  const line =
    settings.raw("PAI_LOG_FORMAT") === "json" ? JSON.stringify({ ts: new Date().toISOString(), level, tag, msg }) : `[${tag}] ${msg}`;
  if (level === "warn" || level === "error" || STDERR_TAGS.has(tag)) console.error(line);
  else console.log(line);
};

export const log = {
  debug: (tag: string, message: string, err?: unknown): void => emit("debug", tag, message, err),
  info: (tag: string, message: string, err?: unknown): void => emit("info", tag, message, err),
  /** Something failed and the orchestrator carried on. It must still be seen. */
  warn: (tag: string, message: string, err?: unknown): void => emit("warn", tag, message, err),
  error: (tag: string, message: string, err?: unknown): void => emit("error", tag, message, err),
};
