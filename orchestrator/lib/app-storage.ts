// Where an app's own things are kept: its private files, its key/value storage, its approved context pack.
// They belong to ONE INSTALL of the app, not to its id. An id is a slug of the name ("notes"), so an app that is
// deleted and another that is made later under the same name have the same id; the second must not get what the
// first one kept. So each install gets a random code (storage/db.mjs addVersion), which its versions share and a
// restore from the trash brings back, and its things are kept under `<id>@<code>`. "@" cannot be in an app id.
// An app installed before there were codes has none and keeps its things under the plain id. So does an app the
// shell serves that has no row in the registry (the two can drift apart): until 2026-12-27 storage was kept by id
// for whoever asked, and such an app must not lose what it kept.
import { isNewPreview } from "../build/publish.ts";
import { paths } from "../config/paths.ts";
import { okAppId } from "./app-id.ts";
import { readJsonOr } from "./json-file.ts";

type Row = { app_id: string; install?: string | null };

/** The name an install's things are kept under. */
export const storageName = (row: Row): string => (row.install ? `${row.app_id}@${row.install}` : row.app_id);

/**
 * An app the shell serves with no row in the registry, as a row: its manifest is then the only note of which install
 * it is. Not the preview of an app that is still being built, and not a deleted app: its folder went to the trash.
 */
const servedWithoutRow = (id: string): Row | null => {
  if (!okAppId(id) || isNewPreview(id)) return null;
  const manifest = readJsonOr(paths.webApps(id, "manifest.json"), null);
  return manifest ? { app_id: id, install: typeof manifest.install === "string" ? manifest.install : "" } : null;
};

/**
 * The same, for a request about an app: null when no such app is installed, and when the request comes from
 * another install than the one there is now (a window still open on an app that was deleted and made again). A
 * caller that does not say which install it is gets the current one. The shell says what the app's manifest says,
 * which is made to say what the registry says at every publish, restore and start (build/publish.ts).
 */
export const storageFor = (
  db: { latestVersion: (id: string) => Row | undefined | null },
  { app_id, install }: { app_id?: string; install?: unknown },
): string | null => {
  const row = app_id ? db.latestVersion(app_id) || servedWithoutRow(app_id) : null;
  if (!row || (install !== undefined && install !== (row.install || ""))) return null;
  return storageName(row);
};
