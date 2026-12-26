// Per-app DURABLE git repo = the build loop's cross-session memory (build-loop leg 2, docs/design/playtest.md).
// Each app gets a standalone git repo at REGISTRY/<id>/repo that accumulates every published version's
// source + a DEV_LOG.md the build agent appends ("what I changed and why, what dead-end I hit"). A later
// modify reads `git log` + the DEV_LOG tail, so the agent recovers what past sessions tried instead of
// starting cold from just the current code.
//
// HARD BOUNDARY (do not cross): this is a DEV-MEMORY SIDECAR only. The release artifact stays the signed
// bundle (keys.mjs / publishBundle); git never participates in signing, verification, or what ships to the
// device. REGISTRY/ is gitignored in the parent repo, so these nested repos don't pollute it. Everything
// here is BEST-EFFORT: git missing / a commit failing must never break a build or publish.
import { REPO } from "../config/paths.ts";
import { paths } from "../config/paths.ts";
import { spawnSync } from "node:child_process";
import { mkdirSync, existsSync, readFileSync, cpSync, rmSync } from "node:fs";
import { join } from "node:path";
import { jsSourceFiles } from "./js-source.ts";
import { graphicsSourceFiles } from "./graphics-source.ts";
import { fileURLToPath } from "node:url";

// (the repository root is defined once, in config/paths.ts)
// Mirror pipeline.mjs: tests set PAI_REGISTRY_DIR (via test-env.mjs, imported first) to a temp dir.
const REGISTRY = paths.registry();

// Git identity passed per-command so a commit never fails on an unconfigured global user, and signing is
// forced off (these repos are local dev memory, not published).
const GIT_ID = ["-c", "user.name=PAI builder", "-c", "user.email=builder@pai.local", "-c", "commit.gpgsign=false"];

const appRepoDir = (id) => join(REGISTRY, id, "repo");

/** Run git in `dir`. Never throws; returns {ok, out}. */
const git = (dir, args) => {
  try {
    const r = spawnSync("git", [...args], { cwd: dir, encoding: "utf8", timeout: 15000 });
    return { ok: r.status === 0, out: (r.stdout || "") + (r.stderr || "") };
  } catch (e) {
    return { ok: false, out: String((e && e.message) || e) };
  }
};

/** Create the app's git repo if missing. Returns the repo dir, or null if git is unavailable. */
export const ensureRepo = (id) => {
  const dir = appRepoDir(id);
  try {
    mkdirSync(dir, { recursive: true });
  } catch {
    return null;
  }
  if (!existsSync(join(dir, ".git"))) {
    const r = git(dir, ["init", "-q", "-b", "main"]);
    if (!r.ok) return null;
  }
  return dir;
};

/**
 * Commit a just-published bundle's source into the app's memory repo. Source is read from the BUNDLE dir
 * (the signed, published artifact), so the committed history always matches what actually shipped.
 * @param {{id:string, bundleDir:string, version?:string, message?:string}} o
 * @returns {{ok:boolean, reason?:string}} best-effort — a failure is logged by the caller, never thrown
 */
export const commitBuild = ({ id, bundleDir, version, message }) => {
  if (!id || !bundleDir || !existsSync(bundleDir)) return { ok: false, reason: "no bundle" };
  const dir = ensureRepo(id);
  if (!dir) return { ok: false, reason: "no git" };
  try {
    // Copy the memory-worthy, non-shipping files out of the bundle into the repo. (web/ is the shipped
    // output and is NOT committed — history tracks SOURCE + reasoning, not build artifacts.)
    const copy = (rel) => {
      const s = join(bundleDir, rel);
      if (existsSync(s)) {
        mkdirSync(join(dir, rel, ".."), { recursive: true });
        cpSync(s, join(dir, rel));
      }
    };
    // The source in the history is the source of this version: a file the app no longer has goes too.
    if (existsSync(join(bundleDir, "src"))) rmSync(join(dir, "src"), { recursive: true, force: true });
    copy("src/lib.rs"); // a Rust app's source
    // A JS app's source (it used to be left out of the history — AUDIT.md B22): one file or several.
    for (const rel of existsSync(join(bundleDir, "src", "app.js")) ? jsSourceFiles(bundleDir) : []) copy(rel);
    // A graphics app's module: one file or several.
    for (const rel of existsSync(join(bundleDir, "src", "app.mjs")) ? graphicsSourceFiles(bundleDir) : []) copy(rel);
    copy("manifest.toml");
    copy("DEV_LOG.md");
    copy(join("web", "flows.json")); // the authored interaction flows travel with the source history
    git(dir, ["add", "-A"]);
    const msg = (message || `v${version || "?"}`).slice(0, 200);
    const r = git(dir, [...GIT_ID, "commit", "-q", "-m", msg]);
    // "nothing to commit" (an unchanged re-publish / revert to identical source) is a benign non-error.
    if (!r.ok && !/nothing to commit/i.test(r.out)) return { ok: false, reason: r.out.slice(0, 160) };
    return { ok: true };
  } catch (e) {
    return { ok: false, reason: String((e && e.message) || e).slice(0, 160) };
  }
};

/**
 * Cross-session memory for a modify prompt: recent commit subjects + the tail of DEV_LOG.md. Empty string
 * when there's no repo/history yet (a fresh app), so the caller can conditionally include it.
 */
export const recentMemory = (id, { logN = 12, devlogChars = 1800 } = {}) => {
  const dir = appRepoDir(id);
  if (!existsSync(join(dir, ".git"))) return "";
  const parts = [];
  const log = git(dir, ["log", `-${logN}`, "--pretty=format:%h %s"]);
  if (log.ok && log.out.trim()) parts.push("Recent builds (git log):\n" + log.out.trim());
  try {
    const dl = readFileSync(join(dir, "DEV_LOG.md"), "utf8").trim();
    if (dl) parts.push("DEV_LOG.md (most recent at the bottom):\n" + (dl.length > devlogChars ? dl.slice(-devlogChars) : dl));
  } catch {
    /* missing or unreadable: keep the default */
  }
  return parts.join("\n\n");
};

/** Seed the worktree with the app's current DEV_LOG.md (if any) so the build agent can read + append it. */
export const seedDevLog = (id, worktree) => {
  try {
    const src = join(appRepoDir(id), "DEV_LOG.md");
    if (existsSync(src)) cpSync(src, join(worktree, "DEV_LOG.md"));
  } catch {
    /* best-effort */
  }
};
