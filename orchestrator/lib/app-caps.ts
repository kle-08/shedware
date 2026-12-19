// An app's capabilities, as stored with each published version (the `caps` column: JSON text).

/** What an app is granted: `{ storage, notify, data, ai, net, files, bucket, connector, schedule, … }`. */
export type Caps = Record<string, any>;

/**
 * The capabilities of an app's registry row. No row (the app is not installed) or text that is not a JSON
 * object means NO capabilities — every caller then refuses, which is the safe answer.
 */
export const rowCaps = (row: { caps?: unknown } | null | undefined): Caps => {
  if (!row) return {};
  try {
    const c = JSON.parse(String(row.caps));
    return c && typeof c === "object" && !Array.isArray(c) ? c : {};
  } catch {
    return {};
  }
};
