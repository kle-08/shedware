// An installed app's life after the build: rename, delete to the trash (kept about 30 days), restore, and revert
// to an earlier version.
// Moved out of pipeline.mjs verbatim (AUDIT.md Phase 4).
import { readJsonOr, writeJsonAtomic } from "../lib/json-file.ts";
import { storageFor, storageName } from "../lib/app-storage.ts";
import { log } from "../lib/log.ts";
import { mkdirSync, readFileSync, writeFileSync, readdirSync, renameSync, rmSync, existsSync, statSync } from "node:fs";
import { join } from "node:path";
import { bundleFiles } from "../build/bundle.ts";
import { t, REGISTRY, WEB_APPS, TRASH, TRASH_KEEP_MS } from "../build/env.ts";
import { isNewPreview, publishBundle, regenWebRegistry, takePreviewBack } from "../build/publish.ts";
import { isBuilding } from "../build/running.ts";
import { gainedSensitive } from "../runtime/capabilities.mjs";
import { signAs, sha256sums } from "../security/keys.mjs";
import { refreshOldJsBundle } from "../runtime/js-engine/package-app.ts";
import { nukeApp } from "../storage/file.mjs";
import { loadR2, storeId } from "../storage/r2.mjs";

/** Rename an app's display name — metadata only (no rebuild, no re-sign): update
 * the DB, the installed manifest.json, and the web registry. */
export const renameApp = (db: any, id: any, name: any) => {
  db.renameApp(id, name);
  const mf = join(WEB_APPS, id, "manifest.json");
  if (existsSync(mf)) {
    const m = JSON.parse(readFileSync(mf, "utf8"));
    m.name = { en: name, vi: name };
    writeJsonAtomic(mf, m);
  }
  regenWebRegistry();
  return { ok: true, id, name };
};

/** Is there an app of this id? A folder in the registry alone is not one: it holds what a build that was not
 *  published made, or the picture of a check that was still running when the app was deleted (build/probes.ts). */
const isInstalled = (db: any, id: string): boolean => !!db.latestVersion(id) || existsSync(join(WEB_APPS, id));

/** A trash entry's note: what restoreApp puts back. {} when it cannot be read. */
const noteOf = (entry: string): Record<string, any> => readJsonOr(join(TRASH, entry, "meta.json"), {}) || {};

/**
 * Whose things a trash entry holds: the row it noted, or, for an app the shell served with no row (the registry
 * and the web folder drifted apart), its id with the install its moved manifest names (lib/app-storage.ts).
 */
const entryRow = (entry: string): { app_id: string; install?: string | null } | null => {
  const note = noteOf(entry);
  if (note.row) return note.row;
  if (!note.id) return null;
  const manifest = readJsonOr(join(TRASH, entry, "web", "manifest.json"), null);
  return { app_id: String(note.id), install: manifest && typeof manifest.install === "string" ? manifest.install : "" };
};

/** Is `name` a trash entry that is there (`<id>@<time>`)? A name from a request is never a path. */
export const isTrashEntry = (name: unknown): name is string =>
  typeof name === "string" && /^[a-z0-9-]{1,64}@\d{1,16}$/.test(name) && existsSync(TRASH) && readdirSync(TRASH).includes(name);

/** How long a trash entry (`<id>@<time>`) has been there. */
const ageOf = (entry: string, now = Date.now()): number => now - statSync(join(TRASH, entry)).mtimeMs;

/** Is the time of a trash entry up? From then on it is not restored, only removed. */
const isExpired = (entry: string, now = Date.now()): boolean => ageOf(entry, now) > TRASH_KEEP_MS;

type EmptyOptions = { removeFiles?: (folder: string) => Promise<any>; store?: string; forget?: (name: string) => void };

/**
 * Remove one trash entry with what its app kept: its private files, its key/value storage and its context pack
 * (`forget`). They stay when an app that is installed or in the trash has them too: apps from before installs had
 * codes share those of their id. Every file removal is checked by the store (storage/file.mjs nukeApp: each delete,
 * listed again until nothing is left), and the entry goes LAST, once the files are gone, so that a store that
 * refuses is asked again later. The same when the files are in another store than the one in use (without its
 * settings the bucket is replaced by a local folder, storage/r2.mjs, which lists none of them).
 * @param giveUp when the files are still refused: remove the entry all the same (the daily job's last try)
 * @returns removed: the entry is gone; error: why the files were not removed
 */
/** Trash entries whose things are being removed now: a restore of one of them is refused meanwhile. */
const emptying = new Set<string>();

const emptyEntry = async (
  db: any,
  entry: string,
  opts: EmptyOptions,
  giveUp = false,
): Promise<{ removed: boolean; files: number; name?: string; left?: boolean; error?: string }> => {
  if (emptying.has(entry)) return { removed: false, files: 0, error: "it is already being removed" };
  emptying.add(entry);
  try {
    return await emptyNow(db, entry, opts, giveUp);
  } finally {
    emptying.delete(entry);
  }
};

const emptyNow = async (
  db: any,
  entry: string,
  { removeFiles = nukeApp, store = storeId(loadR2()), forget = () => {} }: EmptyOptions,
  giveUp: boolean,
): Promise<{ removed: boolean; files: number; name?: string; left?: boolean; error?: string }> => {
  const { store: kept = "" } = noteOf(entry);
  const row = entryRow(entry);
  const name = row ? storageName(row) : "";
  // In use by the app there is now under the id, with or without a registry row (lib/app-storage.ts storageFor).
  const inUse = () => !!row && storageFor(db, { app_id: row.app_id }) === name;
  const shared =
    inUse() ||
    readdirSync(TRASH).some((other) => {
      const r = other !== entry && entryRow(other);
      return r && storageName(r) === name;
    });
  let files = 0;
  let left = false;
  if (name && !shared) {
    // Nothing to remove when there was no store at the delete and there is none now.
    const r =
      kept && kept !== store
        ? { ok: false, error: "they are not in the file store in use" }
        : kept || store
          ? await removeFiles(name)
          : { ok: true, deleted: 0 };
    if (r.ok) files = r.deleted;
    else {
      log.warn("apps/lifecycle", `the files of the deleted app ${name} were not removed${giveUp ? ", and are left there" : ""}`, r.error);
      if (!giveUp) return { removed: false, files: 0, error: String(r.error || "the file store refused") };
      left = true;
    }
    // Looked at again after the wait: what an installed app uses is never cleared.
    if (inUse()) return { removed: false, files, error: "an installed app uses its storage" };
    db.appKvClear(name);
    forget(name);
  }
  rmSync(join(TRASH, entry), { recursive: true, force: true });
  return { removed: true, files, ...(name && !shared ? { name } : {}), ...(left ? { left } : {}) };
};

/**
 * Empty the trash of the entries whose time is up (a daily job, server.mjs), each with what its app kept
 * (emptyEntry). An entry whose files are refused is tried for as long again as the app could be restored. Then it
 * goes all the same, with the app's storage, and `left` counts it: the files stay where they are, under a name no
 * app reads, and nothing would ever have removed the rest (the store was changed for good, or its key withdrawn).
 * @param forget told the storage name of each app removed, for what is kept elsewhere under it
 */
export const pruneTrash = async (db: any, { now = Date.now(), ...opts }: { now?: number } & EmptyOptions = {}) => {
  const done = { apps: 0, files: 0, left: 0 };
  if (!existsSync(TRASH)) return done;
  for (const entry of readdirSync(TRASH)) {
    try {
      if (!isExpired(entry, now)) continue;
      const r = await emptyEntry(db, entry, opts, ageOf(entry, now) > 2 * TRASH_KEEP_MS);
      if (!r.removed) continue;
      done.apps++;
      done.files += r.files;
      if (r.left) done.left++;
    } catch (e) {
      log.warn("apps/lifecycle", `the trash entry ${entry} was not removed`, e);
    }
  }
  return done;
};

/**
 * Delete one trash entry (`<id>@<time>`, one deleted app) for good, now (the owner's signed request:
 * apps/admin.ts), with what it kept, as the daily job removes it (emptyEntry), but never giving up: when the store
 * refuses the files, the entry stays for another try and the error says so. Another entry of the same id (an app
 * deleted, made again and deleted again) is not touched; what the two share (apps from before install codes) stays
 * with the other.
 * @returns ok when the entry is gone, with the files removed; missing when there is no such entry
 */
export const purgeTrashed = async (db: any, entry: string, opts: EmptyOptions = {}) => {
  if (!isTrashEntry(entry)) return { ok: false, missing: true, files: 0, error: t("trash.notFound", { id: String(entry) }) };
  try {
    const r = await emptyEntry(db, entry, opts);
    return r.removed
      ? { ok: true, files: r.files, name: r.name || "" }
      : { ok: false, files: 0, error: r.error || "the file store refused" };
  } catch (e) {
    return { ok: false, files: 0, error: String((e as Error)?.message || e) };
  }
};

/** What a build wrote for an app that was deleted while it ran. */
export const removeLeftovers = (id: string) => {
  rmSync(join(REGISTRY, id), { recursive: true, force: true });
  rmSync(join(WEB_APPS, id), { recursive: true, force: true });
  regenWebRegistry();
};

// SOFT delete: MOVE the bundle + install into trash/<id>@<ts>/ (not rm) + snapshot the DB row, so a
// mistaken delete is fully recoverable (restoreApp) for ~30 days, then auto-purged. What the app kept stays where
// it is until then (pruneTrash).
// Reports whether anything actually existed — so a wrong/hallucinated id fails loudly ("không thấy app") instead of
// silently "succeeding" on a no-op.
export const deleteApp = (db: any, id: any) => {
  // A new app's preview is not an app yet. It is left to its build, which takes it back (handleDelete stops that).
  if (!isInstalled(db, id) || (!db.latestVersion(id) && isNewPreview(id))) return { ok: false, id, error: t("app.notFound", { id }) };
  takePreviewBack(id);
  const row = db.latestVersion(id) || null; // capture metadata BEFORE db.deleteApp wipes it
  const dest = join(TRASH, `${id}@${Date.now()}`);
  mkdirSync(dest, { recursive: true });
  if (existsSync(join(REGISTRY, id))) renameSync(join(REGISTRY, id), join(dest, "registry"));
  if (existsSync(join(WEB_APPS, id))) renameSync(join(WEB_APPS, id), join(dest, "web"));
  writeFileSync(
    join(dest, "meta.json"),
    JSON.stringify({ id, name: row?.name || id, deletedAt: new Date().toISOString(), store: storeId(loadR2()), row }),
  );
  db.deleteApp(id);
  regenWebRegistry();
  return { ok: true, id, removed: true, recoverable: true };
};

/** Apps that can be restored, newest first → [{dir, id, name, deletedAt}]; `dir` is the entry (`<id>@<time>`). */
export const listTrash = () => {
  if (!existsSync(TRASH)) return [];
  const out = [];
  for (const name of readdirSync(TRASH)) {
    try {
      if (isExpired(name)) continue;
      const m = JSON.parse(readFileSync(join(TRASH, name, "meta.json"), "utf8"));
      out.push({ dir: name, id: m.id, name: m.name, deletedAt: m.deletedAt });
    } catch {
      /* not there or not valid JSON: keep the default */
    }
  }
  return out.sort((a, b) => (a.deletedAt < b.deletedAt ? 1 : -1));
};

/**
 * A stored registry row keeps its capabilities as JSON text; db.addVersion encodes whatever it is given.
 * Handing it the stored text encoded it a second time, so a restored app came back with a STRING where its
 * capabilities should be — every permission (net, data, connector…) silently gone. Always decode first;
 * also undoes a row that was already double-encoded.
 * @param {string|Object} caps
 * @returns {Object}
 */
export const capsObject = (caps: any) => {
  let c = caps;
  for (let i = 0; i < 4 && typeof c === "string"; i++) {
    try {
      c = JSON.parse(c);
    } catch {
      return {};
    }
  }
  return c && typeof c === "object" && !Array.isArray(c) ? c : {};
};

/**
 * What a kept version is granted when it is published again: exactly what its registry row recorded, which the owner
 * approved or which gained nothing. Not what the manifest.toml in its folder asks for: that is a file, and it was
 * once another build's (issue #164).
 */
const recordedGrants = (caps: any) => {
  const { quantity, runtime, ...capabilities } = capsObject(caps) as Record<string, any>;
  return { capabilities, quantity: !!quantity, ...(runtime ? { runtime } : {}) };
};

/**
 * Restore the app of this id that was deleted last (bundle + install + DB row): the same install, so it finds what it
 * kept. Refused while another app of the id is installed, being built or waiting for approval: its bundle is in the
 * folder this one goes back to.
 * @param pending the approval cards (ctx.pending)
 */
export const restoreApp = (db: any, id: any, pending: Map<any, any> = new Map(), entry = "") => {
  if (!existsSync(TRASH)) return { ok: false, error: t("trash.empty") };
  const entries = readdirSync(TRASH)
    .filter((n) => n.startsWith(id + "@") && !isExpired(n))
    .sort()
    .reverse();
  if (!entries.length || (entry && !entries.includes(entry))) return { ok: false, error: t("trash.notFound", { id }) };
  if (db.latestVersion(id)) return { ok: false, error: t("trash.exists", { id }) };
  if (isBuilding(id) || [...pending.values()].some((p) => p.spec?.id === id)) return { ok: false, error: t("trash.busy", { id }) };
  if (isInstalled(db, id)) return { ok: false, error: t("trash.exists", { id }) };
  rmSync(join(REGISTRY, id), { recursive: true, force: true }); // not an app (isInstalled)
  // The entry the owner chose (one row of Settings → Trash, one card), else the one deleted last. Not one whose
  // things are being removed now (delete for good, the daily job).
  if (emptying.has(entry || entries[0])) return { ok: false, error: t("trash.busy", { id }) };
  const src = join(TRASH, entry || entries[0]);
  let meta: Record<string, any> = {};
  try {
    meta = JSON.parse(readFileSync(join(src, "meta.json"), "utf8"));
  } catch {
    /* not there or not valid JSON: keep the default */
  }
  if (existsSync(join(src, "registry"))) renameSync(join(src, "registry"), join(REGISTRY, id));
  if (existsSync(join(src, "web"))) renameSync(join(src, "web"), join(WEB_APPS, id));
  const r = meta.row;
  if (r)
    db.addVersion({
      appId: r.app_id,
      version: r.version,
      caps: capsObject(r.caps),
      signedBy: r.signed_by,
      bundleDir: r.bundle_dir,
      name: r.name,
      install: r.install || "", // an app deleted before installs had codes keeps its things under the plain id
    });
  rmSync(src, { recursive: true, force: true });
  // An app trashed before the app runtime existed comes back in a form nothing loads: package its kept source
  // and install that instead of the files that were moved back.
  const dir = r?.bundle_dir;
  if (dir && existsSync(join(dir, "manifest.toml")) && refreshOldJsBundle(dir)) {
    let was: Record<string, any> = {};
    try {
      was = JSON.parse(readFileSync(join(WEB_APPS, id, "manifest.json"), "utf8"));
    } catch {
      /* not there or not valid JSON: keep the default */
    }
    const spec = {
      id,
      version: r.version,
      nameVi: r.name,
      nameEn: was.name?.en || r.name,
      ...recordedGrants(r.caps),
      widget: !!was.widget,
    };
    const sums = sha256sums(bundleFiles(dir));
    const signatures =
      r.signed_by === "owner" ? { agent: signAs("agent", sums), owner: signAs("owner", sums) } : { agent: signAs("agent", sums) };
    publishBundle(db, spec, dir, signatures);
  }
  regenWebRegistry();
  return { ok: true, id, name: meta.name || id };
};

/**
 * Revert an app to an older version by RE-PUBLISHING that version's (still-kept) bundle as the current one.
 * All versions' bundles are retained, so no rebuild — we re-stamp the old bundle (fresh created_at → it becomes
 * "latest") and re-install + re-sign it. SECURITY: never silently re-grant caps — if the old version held a
 * SENSITIVE cap the current one doesn't, refuse (that path would need the owner's device approval). Owner-trust,
 * so BOTH the owner UI and the master can call it (like a modify that gains no sensitive cap = agent-signed).
 * @returns {{ok:boolean, version?:string, error?:string}}
 */
export const revertApp = ({ db, appId, toVersion }: any) => {
  // No version given → revert to the one right before current ("undo the last change / hoàn tác bản trước").
  if (!toVersion) {
    const vs = db.versionsOf(appId);
    toVersion = vs[1]?.version;
    if (!toVersion) return { ok: false, error: t("revert.noPrevious") };
  }
  const target = db.getVersion(appId, toVersion);
  if (!target) return { ok: false, error: t("revert.noVersion", { version: toVersion }) };
  const current = db.latestVersion(appId);
  if (!current) return { ok: false, error: t("revert.noApp", { id: appId }) };
  if (target.version === current.version) return { ok: false, error: t("revert.same") };
  const targetCaps = capsObject(target.caps);
  const currentCaps = capsObject(current.caps);
  if (gainedSensitive(currentCaps, targetCaps)) return { ok: false, error: t("revert.sensitive") };
  const dir = target.bundle_dir;
  if (!dir || !existsSync(dir) || !existsSync(join(dir, "web")) || !existsSync(join(dir, "manifest.toml")))
    return { ok: false, error: t("revert.noBundle") };
  // Reconstruct a minimal spec: what it is granted and nameVi from the registry row; nameEn + widget from the current
  // installed manifest (stable across versions).
  let nameEn = target.name,
    widget = false;
  try {
    const cm = JSON.parse(readFileSync(join(WEB_APPS, appId, "manifest.json"), "utf8"));
    nameEn = cm.name?.en || target.name;
    widget = !!cm.widget;
  } catch {
    /* not there or not valid JSON: keep the default */
  }
  const spec = { id: appId, version: toVersion, nameVi: target.name, nameEn, widget, ...recordedGrants(target.caps) };
  // A JavaScript version stored before the app runtime existed is packaged for it first (same source): the
  // form it was stored in can no longer be loaded.
  refreshOldJsBundle(dir);
  const sums = sha256sums(bundleFiles(dir));
  publishBundle(db, spec, dir, { agent: signAs("agent", sums) }); // re-stamp (new created_at) + re-sign + install
  return { ok: true, version: toVersion };
};
