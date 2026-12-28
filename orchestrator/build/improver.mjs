// Overnight improver — Phase 1: read-only candidate scan + the conservative
// "improve" instruction. No autonomy here (no scheduler, no auto-apply); a scan
// tells you which apps are worth improving, and improveText() is the instruction
// a manual `improve_app` (or a later scheduler) feeds the normal modify pipeline.
// See docs/design/overnight-improver.md.
import { rowCaps } from "../lib/app-caps.ts";
import { writeJsonAtomic } from "../lib/json-file.ts";
import { jsonObjectIn } from "../lib/json-file.ts";
import { probeToken } from "../security/sessions.ts";
import { log } from "../lib/log.ts";
import { readJsonOr } from "../lib/json-file.ts";
import { settings } from "../config/settings.ts";
import { paths } from "../config/paths.ts";
import { readFileSync, writeFileSync, existsSync, mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { LEGACY_NS } from "../runtime/capabilities.mjs";
import { spawn, spawnSync } from "node:child_process";
import { join } from "node:path";
import { REPO } from "./pipeline.mjs";
import { HOST_TEST } from "./env.ts";
import { wrapCommand } from "./sandbox.mjs";
import { agentEnv } from "../lib/child-env.ts";
import { runClaudeOnce } from "../llm/claude-once.ts";
import { makeT } from "../i18n/i18n.mjs";
import { MESSAGES } from "../i18n/messages/core.mjs";
import { reviewPrompt } from "../prompts/build/review.ts";

const t = makeT(MESSAGES);

const WEB_APPS = paths.webApps();
const REGISTRY = paths.registry();
const REPORTS = join(REGISTRY, "reports.log");
/** Was this bundle built under the protocol's old name? (its transpiled entry names the interfaces it imports) */
const legacyBundle = (bundle) => {
  try {
    return readFileSync(join(bundle, "web", "app.js"), "utf8").includes(LEGACY_NS + "/");
  } catch {
    return false;
  }
};
const FUZZ_CACHE = join(REGISTRY, "fuzz-cache.json");

const tierOf = (id) => {
  try {
    return JSON.parse(readFileSync(join(WEB_APPS, id, "manifest.json"), "utf8")).tier || null;
  } catch {
    return null;
  }
};

/** App ids that have reported a runtime error (the strongest "fix me" signal). */
const erroredApps = () => {
  const set = new Set();
  if (!existsSync(REPORTS)) return set;
  try {
    for (const line of readFileSync(REPORTS, "utf8").split("\n")) {
      if (!line.trim()) continue;
      try {
        const r = JSON.parse(line);
        if (r.app_id) set.add(r.app_id);
      } catch {
        /* not there or not valid JSON: keep the default */
      }
    }
  } catch {
    /* not there or not valid JSON: keep the default */
  }
  return set;
};

const readCache = () => {
  return readJsonOr(FUZZ_CACHE, {});
};

/**
 * Deep-fuzz every installed app and cache the verdict per app@version. This is
 * DELIBERATELY not periodic: an installed app already passed a 100-iter fuzz at
 * build time, so re-fuzzing only pays off (a) with a deeper run that finds what
 * the quick build-fuzz missed, or (b) after an OS contract change (schema/limit)
 * that could newly invalidate an app. Cache by version → skip unchanged apps.
 * An app that could not be checked (no cage can be made here) has `unchecked`, the reason: its empty `faults`
 * says nothing about it.
 * @returns {Array<{app_id, version, faults: string[], cached: boolean, unchecked?: string}>}
 */
export const runFuzzScan = (db, { n = 3000, force = false } = {}) => {
  const cache = readCache();
  const out = [];
  for (const a of db.allApps()) {
    const row = db.latestVersion(a.app_id);
    if (!row) continue;
    const key = `${a.app_id}@${row.version}`;
    if (!force && cache[key]) {
      out.push({ app_id: a.app_id, version: row.version, faults: cache[key].faults, cached: true });
      continue;
    }
    const bundle = join(REGISTRY, a.app_id, row.version);
    let faults = [];
    if (existsSync(join(bundle, "app.wasm"))) {
      // In the cage, as before the install (toolchain.ts `examine`): the test host executes the app.
      const cwd = mkdtempSync(join(tmpdir(), "pai-examine-"));
      const w = wrapCommand(HOST_TEST, ["fuzz", bundle, "--n", String(n)], { dir: cwd, net: false, extraRo: [bundle] });
      const r = w.sandboxed ? spawnSync(w.cmd, w.args, { cwd, env: agentEnv(), encoding: "utf8", timeout: 120000 }) : null;
      rmSync(cwd, { recursive: true, force: true });
      if (!r) {
        // No cage on this machine: the app is not run, nothing is remembered about it, and the result says so.
        // (The scan goes on: the apps after it may have an answer already.)
        log.warn("build/improver", `${a.app_id} was not checked again: ${w.reason}`);
        out.push({ app_id: a.app_id, version: row.version, faults: [], cached: false, unchecked: String(w.reason || "no cage") });
        continue;
      }
      try {
        faults = JSON.parse(r.stdout).faults || [];
      } catch {
        faults = ["fuzz-run-failed"];
      }
      // A bundle built under the protocol's old name imports interfaces the test host no longer knows by that
      // name. That is not a fault of the app (it runs: the shell offers both names); it is re-checked when it
      // is next rebuilt.
      if (faults.includes("missing_import") && legacyBundle(bundle)) faults = [];
    }
    cache[key] = { faults, at: new Date().toISOString() };
    out.push({ app_id: a.app_id, version: row.version, faults, cached: false });
  }
  try {
    writeJsonAtomic(FUZZ_CACHE, cache);
  } catch (e) {
    log.warn("build/improver", "writeFileSync failed", e);
  }
  return out;
};

/**
 * Read-only: which installed apps are worth improving, and why. Never mutates.
 * Signals (docs §3): runtime errors, an old `cards` tier (view exists now).
 * @returns {Array<{app_id:string, name:string, tier:string|null, reasons:string[]}>}
 */
export const scanCandidates = (db) => {
  const errored = erroredApps();
  const cache = readCache();
  const out = [];
  for (const a of db.allApps()) {
    let caps = {};
    try {
      caps = rowCaps(a);
    } catch {
      /* not there or not valid JSON: keep the default */
    }
    const tier = tierOf(a.app_id);
    const row = db.latestVersion(a.app_id);
    const fz = row ? cache[`${a.app_id}@${row.version}`] : null;
    const reasons = [];
    if (errored.has(a.app_id)) reasons.push(t("improve.errored"));
    if (fz && fz.faults?.length) reasons.push(t("improve.fuzz", { faults: fz.faults.join(", ") }));
    // Only non-game card apps are "upgrade to view" candidates — a canvas game
    // (tier "cards" + canvas cap) must NOT be turned into a view app.
    if (tier === "cards" && !caps.canvas) reasons.push(t("improve.oldTier"));
    if (reasons.length) out.push({ app_id: a.app_id, name: a.name || a.app_id, tier, reasons });
  }
  return out;
};

/**
 * Read-only: apps not opened in a long time — candidates to declutter as the app
 * count grows. Uses last_opened (app_usage); falls back to install date for apps
 * never opened. Purely a SUGGESTION — deletion stays user-confirmed (destructive).
 * @returns {Array<{app_id, name, opens, last_opened, days_idle}>}
 */
export const staleApps = (db, { days = 30, nowMs = Date.now() } = {}) => {
  const usage = {};
  for (const u of db.appUsage()) usage[u.app_id] = u;
  const out = [];
  for (const a of db.allApps()) {
    const u = usage[a.app_id];
    const ref = u?.last_opened ? Date.parse(u.last_opened) : a.created_at ? Date.parse(a.created_at) : null;
    if (!ref) continue;
    const idle = Math.floor((nowMs - ref) / 86400000);
    if (idle >= days)
      out.push({ app_id: a.app_id, name: a.name || a.app_id, opens: u?.opens || 0, last_opened: u?.last_opened || null, days_idle: idle });
  }
  return out.sort((x, y) => y.days_idle - x.days_idle);
};

const SHOTS = join(REGISTRY, "shots");
const runP = (cmd, args, opts = {}) =>
  new Promise((resolve) => {
    const p = spawn(cmd, args, opts);
    let out = "",
      err = "";
    p.stdout?.on("data", (d) => (out += d));
    p.stderr?.on("data", (d) => (err += d));
    const t = setTimeout(() => p.kill("SIGKILL"), opts.timeout || 120000);
    p.on("error", () => (clearTimeout(t), resolve({ code: 1, out, err })));
    p.on("close", (code) => (clearTimeout(t), resolve({ code, out, err })));
  });

/**
 * Self-review: screenshot the app (any tier) and have a vision agent judge it like
 * a user — does it look finished + usable? Async (spawn), so it never blocks the
 * orchestrator. Read-only: returns a verdict; fixing is a separate improve_app.
 * @returns {Promise<{ok, app_id, name, good?, issues?, error?}>}
 */
/**
 * A reviewer's answer as a verdict, or null when there is none: the call failed, there is no JSON in the
 * answer, or the JSON does not say `good` one way or the other.
 * @param {{ok: boolean, text?: string}} r
 * @returns {{good: boolean, issues: string[]}|null}
 */
export const parseVerdict = (r) => {
  if (!r || !r.ok) return null;
  const v = jsonObjectIn(r.text);
  if (!v || typeof v.good !== "boolean") return null;
  return { ...v, good: v.good, issues: Array.isArray(v.issues) ? v.issues.map(String) : [] };
};

/**
 * Screenshot an installed app (or an installed preview) and have its design reviewed.
 * @param {*} db
 * @param {string} id
 * @param {{skinPath?:string|null}} [o] the look the owner has applied (a skin.js), so the picture is theirs
 */
export const reviewApp = async (db, id, { skinPath = null } = {}) => {
  const name = db.appName(id) || id;
  mkdirSync(SHOTS, { recursive: true });
  const out = join(SHOTS, `${id}.png`);
  await runP("node", [join(REPO, "host-web", "e2e", "shot.mjs"), id, out], {
    cwd: REPO,
    timeout: 90000,
    env: { ...process.env, PAI_PROBE_TOKEN: probeToken(), ...(skinPath && existsSync(skinPath) ? { PAI_SHOT_SKIN: skinPath } : {}) },
  }); // ephemeral port (no stale-server clash); opens via __openAppById (works for widget-only apps)
  if (!existsSync(out)) return { ok: false, app_id: id, name, error: t("improve.noShot") };
  const theme = readJsonOr(out + ".theme.json", null);
  const prompt = reviewPrompt({ id, name, theme });
  const r = await runClaudeOnce({
    tag: "review",
    prompt,
    model: settings.str("PAI_AGENT_MODEL"),
    tools: ["Read"],
    cwd: SHOTS,
    timeoutMs: 120000,
  });
  // No verdict (the reviewer did not run, or answered something that is not a verdict) is NOT a verdict: it
  // used to become "no issues", which the chat then reported as "looks good" (AUDIT.md B17).
  const v = parseVerdict(r);
  if (!v) return { ok: false, app_id: id, name, error: t("review.noVerdict") };
  // Runtime capture (net responses / logs / errors the app actually saw) — the DATA the agent
  // needs to fix parse/data bugs, beyond the visual symptom.
  let capture = [];
  try {
    capture = JSON.parse(readFileSync(out + ".cap.json", "utf8"));
  } catch {
    /* not there or not valid JSON: keep the default */
  }
  return { ok: true, app_id: id, name, good: !!v.good, issues: Array.isArray(v.issues) ? v.issues.slice(0, 8) : [], capture, theme };
};

/**
 * Deterministic widget-fit check: headless-render an installed app AS A WIDGET, feed a
 * clock tick, and measure whether its content fits a small tile (no overflow/scroll).
 * @returns {Promise<{ok, renders, fits, w, h, error}>}
 */
export const checkWidgetFit = async (id) => {
  // No port arg → widget-fit.mjs uses an ephemeral port (immune to a stale server on a fixed one). The app's
  // recorded net/ai answers (saved by the interactive probe) are replayed so the tile is measured with data.
  const r = await runP("node", [join(REPO, "host-web", "e2e", "widget-fit.mjs"), id, "--fixtures", paths.registry(id, ".netfix.json")], {
    cwd: REPO,
    timeout: 120000,
    env: { ...process.env, PAI_PROBE_TOKEN: probeToken() },
  });
  try {
    return JSON.parse(String(r.out).trim().split("\n").pop());
  } catch {
    return { ok: false, renders: false, fits: false, error: "fit-check failed" };
  }
};

/** What the fit check saw, as one short phrase for a chat line / the activity log. */
export const fitSummary = (fit) => {
  const where =
    fit.fits === false && fit.narrow && !fit.narrow.fits && !(fit.overflowW || fit.overflowH || (fit.clipped || []).length)
      ? fit.narrow
      : fit;
  const over = [where.overflowW ? `${where.overflowW}px wide` : "", where.overflowH ? `${where.overflowH}px tall` : ""]
    .filter(Boolean)
    .join(", ");
  const cut = (where.clipped || []).length ? `cut off: "${where.clipped.slice(0, 2).join('", "')}"` : "";
  return [over ? `overflows by ${over}` : "", cut].filter(Boolean).join("; ") || "content outside the tile";
};

/** Instruction to make a widget's content fit its FIXED tile (the tile never grows; overflow is clipped). */
export const fitInstruction = (fit) => {
  const narrowOnly = fit.narrow && !fit.narrow.fits && !(fit.overflowW || fit.overflowH || (fit.clipped || []).length);
  const box = narrowOnly
    ? `${fit.narrow.w}x${fit.narrow.h}px (the same "${fit.size}" tile on a narrow phone)`
    : `${fit.w}x${fit.h}px (size "${fit.size}")`;
  return `This app's HOME WIDGET does not fit its tile. The tile is a FIXED box of ${box}; the widget view fills it and anything outside is CLIPPED (a widget never scrolls and the tile never grows). Measured: ${fitSummary(fit)}. FIX the widget view only: make its root {width:100%;height:100%;box-sizing:border-box;overflow:hidden}, lay out with flex/% (no fixed pixel widths wider than the box), clamp or ellipsize text lines, size images with max-height:100%, and DROP secondary content (extra rows, tabs, captions) until everything shown is fully inside the box. Do not shrink text below ~12px. If the content genuinely needs more room, change widget_size in manifest.toml to a larger size from the fixed list and design for that box instead. Keep the full-window view unchanged. Keep it a "view" app.`;
};

/** The conservative improve instruction (Phase 1: no preference profile yet, so
 * quality-only — fix + polish, keep every feature and the tier, no new caps). */
export const improveText = () =>
  "Fix the remaining bugs (logic/state/edge cases) and LIGHTLY tidy what is clearly messy. " +
  "KEEP the current design, layout, style and every feature/tier exactly as they are — do NOT rewrite, " +
  "do NOT change the layout, do NOT add a capability, do NOT change behaviour. Only fix what is broken; do not 'beautify' parts that are fine.";
