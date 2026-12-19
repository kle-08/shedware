// An installed app's life after the build: rename, delete to the trash (kept about 30 days), restore, and revert
// to an earlier version.
// Moved out of pipeline.mjs verbatim (AUDIT.md Phase 4).
import { writeJsonAtomic } from "../lib/json-file.ts";
import { mkdirSync, readFileSync, writeFileSync, readdirSync, renameSync, rmSync, existsSync, statSync } from "node:fs";
import { join } from "node:path";
import { bundleFiles } from "../build/bundle.ts";
import { t, REGISTRY, WEB_APPS, TRASH, TRASH_KEEP_MS } from "../build/env.ts";
import { publishBundle, regenWebRegistry } from "../build/publish.ts";
import { gainedSensitive, parseManifestCaps } from "../runtime/capabilities.mjs";
import { signAs, sha256sums } from "../security/keys.mjs";
import { refreshOldJsBundle } from "../runtime/js-engine/package-app.ts";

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

/** Remove an app entirely: installed web dir, registry bundle, DB rows. Reports
 * whether anything actually existed — so a wrong/hallucinated id fails loudly
 * ("không thấy app") instead of silently "succeeding" on a no-op. */
// Drop trash entries older than TRASH_KEEP_MS (a mistaken delete stays recoverable for ~30 days).
export const pruneTrash = () => {
  if (!existsSync(TRASH)) return;
  const now = Date.now();
  for (const name of readdirSync(TRASH)) {
    const p = join(TRASH, name);
    try {
      if (now - statSync(p).mtimeMs > TRASH_KEEP_MS) rmSync(p, { recursive: true, force: true });
    } catch {
      /* best effort: nothing to do if it is already gone */
    }
  }
};

// SOFT delete: MOVE the bundle + install into trash/<id>@<ts>/ (not rm) + snapshot the DB row, so a
// mistaken delete is fully recoverable (restoreApp) for ~30 days, then auto-purged.
export const deleteApp = (db: any, id: any) => {
  const existed = !!db.latestVersion(id) || existsSync(join(WEB_APPS, id)) || existsSync(join(REGISTRY, id));
  if (!existed) return { ok: false, id, error: t("app.notFound", { id }) };
  pruneTrash();
  const row = db.latestVersion(id) || null; // capture metadata BEFORE db.deleteApp wipes it
  const dest = join(TRASH, `${id}@${Date.now()}`);
  mkdirSync(dest, { recursive: true });
  if (existsSync(join(REGISTRY, id))) renameSync(join(REGISTRY, id), join(dest, "registry"));
  if (existsSync(join(WEB_APPS, id))) renameSync(join(WEB_APPS, id), join(dest, "web"));
  writeFileSync(join(dest, "meta.json"), JSON.stringify({ id, name: row?.name || id, deletedAt: new Date().toISOString(), row }));
  db.deleteApp(id);
  regenWebRegistry();
  return { ok: true, id, removed: true, recoverable: true };
};

/** Apps in the trash, newest first → [{dir, id, name, deletedAt}]. */
export const listTrash = () => {
  if (!existsSync(TRASH)) return [];
  const out = [];
  for (const name of readdirSync(TRASH)) {
    try {
      const m = JSON.parse(readFileSync(join(TRASH, name, "meta.json"), "utf8"));
      out.push({ dir: name, id: m.id, name: m.name, deletedAt: m.deletedAt });
    } catch {
      /* not there or not valid JSON: keep the default */
    }
  }
  return out.sort((a, b) => (a.deletedAt < b.deletedAt ? 1 : -1));
};

/** Restore the most recently trashed version of `id` (bundle + install + DB row). */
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

export const restoreApp = (db: any, id: any) => {
  if (!existsSync(TRASH)) return { ok: false, error: t("trash.empty") };
  const entries = readdirSync(TRASH)
    .filter((n) => n.startsWith(id + "@"))
    .sort()
    .reverse();
  if (!entries.length) return { ok: false, error: t("trash.notFound", { id }) };
  if (existsSync(join(REGISTRY, id)) || db.latestVersion(id)) return { ok: false, error: t("trash.exists", { id }) };
  const src = join(TRASH, entries[0]);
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
    const caps = capsObject(r.caps);
    const spec = {
      id,
      version: r.version,
      nameVi: r.name,
      nameEn: was.name?.en || r.name,
      capabilities: parseManifestCaps(readFileSync(join(dir, "manifest.toml"), "utf8")),
      widget: !!was.widget,
      quantity: !!caps.quantity,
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
  let targetCaps: Record<string, any> = {},
    currentCaps = {};
  try {
    targetCaps = JSON.parse(target.caps || "{}");
  } catch {
    /* not there or not valid JSON: keep the default */
  }
  try {
    currentCaps = JSON.parse(current.caps || "{}");
  } catch {
    /* not there or not valid JSON: keep the default */
  }
  if (gainedSensitive(currentCaps, targetCaps)) return { ok: false, error: t("revert.sensitive") };
  const dir = target.bundle_dir;
  if (!dir || !existsSync(dir) || !existsSync(join(dir, "web")) || !existsSync(join(dir, "manifest.toml")))
    return { ok: false, error: t("revert.noBundle") };
  // Reconstruct a minimal spec: capabilities from the bundle's manifest.toml (source of truth); nameEn + widget
  // from the current installed manifest (stable across versions); nameVi from the registry row.
  const capabilities = parseManifestCaps(readFileSync(join(dir, "manifest.toml"), "utf8"));
  let nameEn = target.name,
    widget = false;
  try {
    const cm = JSON.parse(readFileSync(join(WEB_APPS, appId, "manifest.json"), "utf8"));
    nameEn = cm.name?.en || target.name;
    widget = !!cm.widget;
  } catch {
    /* not there or not valid JSON: keep the default */
  }
  const spec = { id: appId, version: toVersion, nameVi: target.name, nameEn, capabilities, widget, quantity: !!targetCaps.quantity };
  // A JavaScript version stored before the app runtime existed is packaged for it first (same source): the
  // form it was stored in can no longer be loaded.
  refreshOldJsBundle(dir);
  const sums = sha256sums(bundleFiles(dir));
  publishBundle(db, spec, dir, { agent: signAs("agent", sums) }); // re-stamp (new created_at) + re-sign + install
  return { ok: true, version: toVersion };
};
