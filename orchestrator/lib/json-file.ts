// Small state files kept as JSON.
import { readFileSync, renameSync, writeFileSync } from "node:fs";

/** The parsed file, or `fallback` when it is missing or not valid JSON — for state that may not exist yet. */
export const readJsonOr = <T>(path: string, fallback: T): any => {
  try {
    return JSON.parse(readFileSync(path, "utf8"));
  } catch {
    return fallback;
  }
};

/**
 * Write a state file so that a reader never sees half of it: the JSON goes to a temp file beside it, which
 * then takes the file's place in one step. A crash in the middle leaves the previous content, not a truncated
 * file that the next start would read as "nothing saved".
 */
export const writeJsonAtomic = (path: string, value: unknown, { indent, mode }: { indent?: number; mode?: number } = {}): void => {
  const tmp = `${path}.${process.pid}.tmp`;
  writeFileSync(tmp, JSON.stringify(value, null, indent), mode === undefined ? undefined : { mode });
  renameSync(tmp, path);
};

/**
 * The JSON object in a model's answer, or null. Models wrap their JSON in prose or code fences; this takes the
 * text from the first "{" to the last "}" and parses it. Null when there is none, when it does not parse, or
 * when it is not an object.
 */
export const jsonObjectIn = (text: unknown): any | null => {
  const m = String(text ?? "").match(/\{[\s\S]*\}/);
  if (!m) return null;
  try {
    const v = JSON.parse(m[0]);
    return v && typeof v === "object" ? v : null;
  } catch {
    return null;
  }
};
