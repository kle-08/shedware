// Publishing: record a signed version in the registry, install it where the shell serves apps from, keep the
// shell's app list current, and snapshot / restore an install around a risky repair.
// Moved out of pipeline.mjs verbatim (AUDIT.md Phase 4).
import { cpSync, mkdirSync, readFileSync, writeFileSync, readdirSync, rmSync, existsSync } from "node:fs";
import { join } from "node:path";
import { readJsonOr } from "../lib/json-file.ts";
import { log } from "../lib/log.ts";
import { isWidgetSize } from "../../host-web/js/widget-sizes.mjs";
import { commitBuild } from "./app-repo.mjs";
import { capsOf, bundleFiles, bundleIcon, appSourceText } from "../build/bundle.ts";
import { REGISTRY, WEB_APPS } from "../build/env.ts";
import { pickCaps } from "../runtime/capabilities.mjs";
import { GRAPHICS_TIER, graphicsCaps } from "./graphics-tier.ts";
import { paths, REPO } from "../config/paths.ts";
import { signAs, sha256sums, publicKeyDir } from "../security/keys.mjs";
import { parseDataTypes } from "../data/contracts.ts";
import { makeEntities } from "../storage/entities.mjs";

/** Writes SHA256SUMS + SIGNATURES and records + installs the app. */
export const publishBundle = (db: any, spec: any, bundleDir: any, signatures: any) => {
  const sums = sha256sums(bundleFiles(bundleDir));
  writeFileSync(join(bundleDir, "SHA256SUMS"), sums);
  writeFileSync(join(bundleDir, "SIGNATURES"), JSON.stringify(signatures, null, 2));
  const signedBy = signatures.owner ? "owner" : "agent";
  db.addVersion({
    appId: spec.id,
    version: spec.version,
    caps: capsOf(spec),
    signedBy,
    bundleDir,
    name: spec.nameVi,
  });
  installToWeb(spec, bundleDir, sums, signatures, db.latestVersion(spec.id)?.install);
  // The shapes of the data types this app owns (docs/data-contracts.md): kept with the types, so every write
  // is checked and everyone else who touches the data reads them instead of guessing.
  try {
    const manifest = join(bundleDir, "manifest.toml");
    const { types } = existsSync(manifest) ? parseDataTypes(readFileSync(manifest, "utf8")) : { types: {} };
    if (Object.keys(types).length && db._db) {
      const r = makeEntities(db._db).declareTypes(spec.id, types);
      if (!r.ok) log.warn("publish", `${spec.id}: data types not declared — ${r.error}`);
    }
  } catch (e: any) {
    log.warn("publish", `${spec.id}: data types not declared — ${String(e?.message || e).slice(0, 160)}`);
  }
  // Record this published version in the app's git memory (leg 2). Best-effort: a git failure never
  // affects the publish — the signed bundle is already written + installed above.
  try {
    const msg =
      `v${spec.version}` +
      (spec.isModify && spec.changeText ? ": " + spec.changeText.replace(/\s+/g, " ").slice(0, 120) : spec.isModify ? "" : ": created");
    commitBuild({ id: spec.id, bundleDir, version: spec.version, message: msg });
  } catch {
    /* dev-memory is a sidecar; never block publish */
  }
  return { sums, signedBy };
};

/**
 * Copy the web output + manifest + signature material into host-web/apps. `install`: the install's code
 * (lib/app-storage.ts), which the shell keeps the app's offline copy under; a preview keeps the one that is there.
 */
export const installToWeb = (spec: any, bundleDir: any, sums: any, signatures: any, install?: string) => {
  const dest = join(WEB_APPS, spec.id);
  // Preserve the widget-only flag across modifies (spec.widget is only set on the create with
  // surface:widget; a later modify_app doesn't carry it). Read BEFORE rmSync wipes the dir.
  let prevWidget = false,
    prevIcon = null,
    prevExpand = null,
    prevTick = false,
    prevSize = null,
    code = install;
  try {
    const pm = JSON.parse(readFileSync(join(dest, "manifest.json"), "utf8"));
    prevWidget = !!pm.widget;
    prevIcon = typeof pm.icon === "string" ? pm.icon : null;
    prevExpand = typeof pm.expand === "number" ? pm.expand : null;
    prevTick = !!pm.tick;
    prevSize = isWidgetSize(pm.widgetSize) ? pm.widgetSize : null;
    code ??= pm.install;
  } catch {
    /* not there or not valid JSON: keep the default */
  }
  rmSync(dest, { recursive: true, force: true });
  cpSync(join(bundleDir, "web"), dest, { recursive: true });
  // Tier is read from the BUILT manifest.toml (what the builder actually wrote),
  // so the device's manifest.json always matches the real app, and a modify that
  // keeps the app's tier keeps it here too.
  let tier = "cards";
  try {
    const m = readFileSync(join(bundleDir, "manifest.toml"), "utf8").match(/tier\s*=\s*"([a-z]+)"/);
    if (m && (m[1] === "view" || m[1] === "cards" || m[1] === GRAPHICS_TIER)) tier = m[1];
  } catch {
    /* missing or unreadable: keep the default */
  }
  // The build agent's line-art icon (an icon.svg file, or the manifest's `icon` field).
  const builtIcon = bundleIcon(bundleDir);
  const iconVal = (typeof spec.icon === "string" && spec.icon.trim()) || builtIcon || prevIcon; // explicit > agent-authored > preserved
  // `expand = <px>` in manifest.toml = the app opts into tap-to-expand (grow its tile to that height, where
  // its @media detail view shows). Omitted → not expandable (e.g. a clock has nothing more to show).
  let expand = null;
  try {
    const em = readFileSync(join(bundleDir, "manifest.toml"), "utf8").match(/^\s*expand\s*=\s*(\d+)/m);
    if (em) expand = Math.min(900, Math.max(200, Number(em[1])));
  } catch {
    /* missing or unreadable: keep the default */
  }
  const expandVal = expand || prevExpand;
  // `tick = true` in manifest.toml = the app opts into a 1s on_event timer tick while open (a live countdown/
  // counter re-renders each second with no JS of its own). Preserved across modifies like widget/expand.
  let tickOn = false;
  try {
    tickOn = /^\s*tick\s*=\s*true/m.test(readFileSync(join(bundleDir, "manifest.toml"), "utf8"));
  } catch {
    /* missing or unreadable: keep the default */
  }
  // Robustness: a WINDOWED app whose code CONSUMES the timer tick (source:"timer"/event:"tick") clearly wants it,
  // even if the agent forgot the manifest line — auto-enable so the countdown/counter actually ticks. (Widgets
  // already get ticks unconditionally, so this is windowed-only.)
  if (!tickOn && !(spec.widget || prevWidget)) {
    const src = appSourceText(bundleDir); // Rust or JS (a JS app's source was never looked at — AUDIT.md B22)
    if (/["']timer["']/.test(src) && /["']tick["']/.test(src)) tickOn = true;
  }
  const tickVal = tickOn || prevTick;
  // `widget_size = "<name>"` in manifest.toml = the fixed home tile this app is designed for (widget-sizes.mjs).
  // What the build declared > what the request asked for > what the app had. The shell reads it as the default
  // size of the app's tile; the owner can still pin it at another size.
  let builtSize = null;
  try {
    const sm = readFileSync(join(bundleDir, "manifest.toml"), "utf8").match(/^\s*widget_size\s*=\s*"([a-z]+)"/m);
    if (sm && isWidgetSize(sm[1])) builtSize = sm[1];
  } catch {
    /* missing or unreadable: keep the default */
  }
  const sizeVal = builtSize || (isWidgetSize(spec.widgetSize) ? spec.widgetSize : null) || prevSize;
  // Authoring language: "js" = written in JavaScript (packaged for the app runtime, runtime/js-engine).
  // Absent/"rust" = Rust → WASM. Read from manifest.toml; an edit of the app is built in the same language.
  let lang = null;
  try {
    const m = readFileSync(join(bundleDir, "manifest.toml"), "utf8").match(/^\s*lang\s*=\s*"([a-z]+)"/m);
    if (m && m[1] === "js") lang = "js";
  } catch {
    /* missing or unreadable: keep the default */
  }
  const manifest = {
    id: spec.id,
    name: { en: spec.nameEn, vi: spec.nameVi },
    version: spec.version,
    ...(code ? { install: code } : {}),
    tier,
    // A graphics app runs its own JavaScript: whatever was asked for, it is installed with its own storage at most.
    capabilities: tier === GRAPHICS_TIER ? graphicsCaps(spec.capabilities) : pickCaps(spec.capabilities),
    ...(lang ? { lang } : {}),
    widget: tier === GRAPHICS_TIER ? false : !!spec.widget || prevWidget, // widget-only app → hidden from the launcher (it lives as a tile); a graphics app is never a tile
    ...(iconVal ? { icon: iconVal } : {}), // line-art SVG icon; agent-authored or preserved across modifies
    ...(expandVal ? { expand: expandVal } : {}), // tap-to-expand height (opt-in by the app); preserved across modifies
    ...(sizeVal ? { widgetSize: sizeVal } : {}), // the fixed tile size this app's widget view is designed for
    ...(tickVal ? { tick: true } : {}), // opt-in 1s on_event timer tick while open (live countdown/counter)
  };
  writeFileSync(join(dest, "manifest.json"), JSON.stringify(manifest));
  writeFileSync(join(dest, "SHA256SUMS"), sums);
  writeFileSync(join(dest, "SIGNATURES"), JSON.stringify(signatures));
  copyTrustKeys();
  regenWebRegistry();
};

// Publish the owner + agent public keys so the device (host-web) can verify
// bundle signatures. Private keys never leave ~/.config/pai-os.
export const copyTrustKeys = () => {
  const dir = paths.webRoot("keys");
  mkdirSync(dir, { recursive: true });
  for (const name of ["owner", "agent"]) {
    const src = join(publicKeyDir, `${name}.pub`);
    if (existsSync(src) && src !== join(dir, `${name}.pub`)) cpSync(src, join(dir, `${name}.pub`));
  }
};

export const regenWebRegistry = () => {
  const out = [];
  if (existsSync(WEB_APPS)) {
    for (const id of readdirSync(WEB_APPS)) {
      const mf = join(WEB_APPS, id, "manifest.json");
      if (existsSync(mf)) out.push(JSON.parse(readFileSync(mf, "utf8")));
    }
  }
  writeFileSync(join(WEB_APPS, "registry.json"), JSON.stringify(out, null, 2));
};

// --- functional runtime probe: close the debug loop for data apps ---
// A built app can pass fuzz yet be broken for the USER — it fetched data but parsed it wrong,
// or "fixed" a bug by deleting the feature and showing a "not supported" message. Compile/import/
// fuzz checks can't see that; only RUNNING it can. The probe runs the app headless, captures what
// it actually did (net response body + rendered UI text), and feeds that reality back to the agent
// so it debugs from observation, not a blind guess. See docs/design/self-check.md.

export const probeInstall = (spec: any, bundleDir: any, sums: any) => installToWeb(spec, bundleDir, sums, { agent: signAs("agent", sums) });

// Snapshot/restore the live install so a probe that ends up FAILING never leaves a broken preview
// on the device — the previously published app is put back. Stored under REGISTRY/.snaps (NOT
// WEB_APPS, which regenWebRegistry scans) so the snapshot never leaks into the app registry.
/** What was installed for an app before a preview was put over it. `dir` null = nothing was installed. */
export type InstallSnapshot = { id: string; dir: string | null; marker: string };

const SNAPS = join(REGISTRY, ".snaps");

/**
 * Remember what is installed for `id` before a preview is installed over it. A marker file is written too, so
 * a preview that outlives the orchestrator (a crash) can still be taken back at the next start — see
 * `rollbackOrphanPreviews`.
 */
export const snapshotInstall = (id: string): InstallSnapshot => {
  const src = join(WEB_APPS, id);
  const dir = join(SNAPS, id);
  const marker = dir + ".json";
  rmSync(dir, { recursive: true, force: true });
  mkdirSync(SNAPS, { recursive: true });
  const had = existsSync(src);
  if (had) cpSync(src, dir, { recursive: true });
  writeFileSync(marker, JSON.stringify({ id, had }));
  return { id, dir: had ? dir : null, marker };
};

/**
 * Take a preview back off the shell: the version that was installed returns, or — when nothing was installed
 * (a new app) — nothing stays. (It used to do nothing for a new app, which left an unapproved app installed:
 * AUDIT.md B5.)
 */
export const restoreInstall = (snap: InstallSnapshot | null) => {
  if (!snap) return;
  if (snap.dir && !existsSync(snap.dir)) return; // the copy is gone (or the app was deleted: takePreviewBack): leave the install alone
  const dest = join(WEB_APPS, snap.id);
  rmSync(dest, { recursive: true, force: true });
  if (snap.dir) cpSync(snap.dir, dest, { recursive: true });
  regenWebRegistry();
};

/** The snapshot is no longer needed (restored, or the build was published). */
export const dropSnapshot = (snap: InstallSnapshot | null) => {
  if (!snap) return;
  rmSync(snap.marker, { force: true });
  if (snap.dir) rmSync(snap.dir, { recursive: true, force: true });
};

/**
 * Make every installed app's manifest name the install its registry row names. They differ after the database was
 * replaced by a backup: the shell would then ask for the app's things as an install the registry does not know, and
 * be refused every time (lib/app-storage.ts). Called at start: a database is only replaced while the OS is stopped.
 * @returns the ids of the apps whose manifest was changed
 */
export const syncInstallCodes = (db: { allApps: () => any[]; latestVersion: (id: string) => any }): string[] => {
  const changed: string[] = [];
  for (const { app_id } of db.allApps()) {
    const file = join(WEB_APPS, app_id, "manifest.json");
    const manifest = readJsonOr(file, null);
    const install = db.latestVersion(app_id)?.install || "";
    if (!manifest || (manifest.install || "") === install || isNewPreview(app_id)) continue;
    const { install: _was, ...rest } = manifest;
    writeFileSync(file, JSON.stringify(install ? { ...rest, install } : rest));
    changed.push(app_id);
  }
  if (changed.length) regenWebRegistry();
  return changed;
};

/** Is what the shell shows under `id` the preview of an app that was never installed? */
export const isNewPreview = (id: string): boolean => readJsonOr(join(SNAPS, id) + ".json", { had: true }).had === false;

/**
 * Take back the preview a running build has over `id`, if there is one: before the app is deleted, so that what goes
 * to the trash is the app and not the preview. The build finds no copy to put back later.
 */
export const takePreviewBack = (id: string) => {
  const dir = join(SNAPS, id);
  const marker = dir + ".json";
  if (!existsSync(marker)) return;
  // An unreadable marker counts as "there was an app": with no copy of it, the install is then left alone.
  const snap: InstallSnapshot = { id, dir: readJsonOr(marker, { had: true }).had ? dir : null, marker };
  restoreInstall(snap);
  dropSnapshot(snap);
};

/**
 * At start no build is running, so a snapshot still on disk belongs to a preview nobody will settle — the
 * build died with the process. Take it back. (A build that waits for the owner's approval holds no preview.)
 * @returns the app ids that were rolled back
 */
export const rollbackOrphanPreviews = (): string[] => {
  const out: string[] = [];
  if (!existsSync(SNAPS)) return out;
  for (const f of readdirSync(SNAPS)) {
    if (!f.endsWith(".json")) continue;
    const marker = join(SNAPS, f);
    try {
      const m = JSON.parse(readFileSync(marker, "utf8"));
      const snap: InstallSnapshot = { id: String(m.id), dir: m.had ? marker.slice(0, -5) : null, marker };
      if (!/^[a-z0-9][a-z0-9-]*$/.test(snap.id)) throw new Error("not an app id");
      restoreInstall(snap);
      dropSnapshot(snap);
      out.push(snap.id);
    } catch (e) {
      log.warn("build/publish", `could not roll back the preview recorded in ${f}`, e);
      rmSync(marker, { force: true });
    }
  }
  return out;
};
