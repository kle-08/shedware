// The worktree: the throwaway folder a build agent works in, seeded from a template or from the app's current
// source, plus which language an app is written in and where its latest source lives.
// Moved out of pipeline.mjs verbatim (AUDIT.md Phase 4).
import { spawnSync } from "node:child_process";
import { cpSync, mkdirSync, readFileSync, writeFileSync, readdirSync, rmSync, existsSync, statSync } from "node:fs";
import { dirname, join } from "node:path";
import { seedDevLog } from "./app-repo.mjs";
import { JS_ENTRY, jsSourceFiles } from "./js-source.ts";
import { t, WORKSPACE, REGISTRY, ENV } from "../build/env.ts";
import { REPO } from "../config/paths.ts";
import { migrateLegacySource } from "../runtime/capabilities.mjs";
import { readPlainFile } from "../lib/no-links.ts";
import { GRAPHICS_SOURCE, isGraphicsDir, isGraphicsManifest } from "./graphics-build.ts";
import { graphicsSourceFiles } from "./graphics-source.ts";

/** A template's Cargo.toml as a worktree holds it: the contract and SDK paths made absolute (it is built elsewhere). */
export const worktreeCargoToml = (templateText: string): string =>
  templateText
    .replace('path = "../../contracts/wit"', `path = "${join(REPO, "contracts", "wit")}"`)
    .replace('path = "../pai-sdk"', `path = "${join(REPO, "template", "pai-sdk")}"`);

/** Files that change HOW a Rust worktree is compiled. The OS writes none of them; an agent may not. */
const BUILD_STEERING = ["build.rs", ".cargo", "rust-toolchain", "rust-toolchain.toml"];

/**
 * Why this Rust worktree must not be compiled, or null. The build's own first-pass check (diff-scope) keeps an
 * agent to its source and manifest, but it runs once: a later round — a fix after a failed build, a refine at
 * a checkpoint — was compiled whatever it had written (AUDIT.md S30). This asks the question that matters at
 * EVERY compile, without needing to know what the worktree looked like before: is Cargo.toml still one the OS
 * writes (a template's, byte for byte), and is there nothing that steers the build?
 * @param dir the worktree
 * @param templatesDir where the templates are (a test passes its own)
 */
/**
 * The template whose Cargo.toml this worktree holds, byte for byte, or null: a link, a missing file, or text
 * that is no template's.
 */
export const templateOfWorktree = (dir: string, templatesDir: string = join(REPO, "template")): string | null => {
  let cargo: string;
  try {
    cargo = readPlainFile(join(dir, "Cargo.toml"), "utf8");
  } catch {
    return null;
  }
  try {
    for (const t of readdirSync(templatesDir)) {
      const f = join(templatesDir, t, "Cargo.toml");
      if (existsSync(f) && worktreeCargoToml(readFileSync(f, "utf8")) === cargo) return t;
    }
  } catch {
    /* no templates folder: nothing is known, so nothing compiles */
  }
  return null;
};

export const rustSourceProblem = (dir: string, templatesDir: string = join(REPO, "template")): string | null => {
  for (const name of BUILD_STEERING)
    if (existsSync(join(dir, name)))
      return `refused to compile: ${name} is not part of an app. Delete it. An app is src/lib.rs and manifest.toml; the OS decides how it is built.`;
  if (!existsSync(join(dir, "Cargo.toml")))
    return "refused to compile: Cargo.toml is missing or is a link. Restore it as it was; an app does not change it.";
  try {
    readPlainFile(join(dir, "Cargo.toml"), "utf8");
  } catch {
    return "refused to compile: Cargo.toml is missing or is a link. Restore it as it was; an app does not change it.";
  }
  return templateOfWorktree(dir, templatesDir)
    ? null
    : "refused to compile: Cargo.toml was changed. Restore it exactly as it was (no added dependency, build script or setting); an app does not change it.";
};

export const createWorktree = (spec: any) => {
  const dir = join(WORKSPACE, `${spec.id}-${spec.version}`);
  rmSync(dir, { recursive: true, force: true });
  mkdirSync(dir, { recursive: true });
  cpSync(join(REPO, "template", spec.template || "app-template"), dir, {
    recursive: true,
    filter: (src) => !src.includes(`${"/"}target${"/"}`) && !src.endsWith("/target"),
  });
  // The template's WIT + SDK paths are relative; make them absolute for the worktree (built elsewhere).
  // A JS template (js-template) has no Cargo.toml — skip (a JS app is packaged from its source, not compiled).
  const cargoPath = join(dir, "Cargo.toml");
  if (existsSync(cargoPath)) {
    writeFileSync(cargoPath, worktreeCargoToml(readFileSync(cargoPath, "utf8")));
    // src/bindings.rs is GENERATED from the contract and not in git, so the template's copy is whatever was
    // generated last on this machine. The agent reads it to learn what the OS offers: a copy older than the
    // contract hides every interface added since (it then reports the feature as impossible and changes
    // nothing). Regenerate it; if that fails, remove it — the build writes a fresh one, and the prompt
    // describes the interfaces.
    const bindings = join(dir, "src", "bindings.rs");
    const wit = join(REPO, "contracts", "wit", "world.wit");
    const from = join(REPO, "template", spec.template || "app-template", "src", "bindings.rs"); // the copy's own mtime is "now"
    if (existsSync(bindings) && existsSync(from) && statSync(from).mtimeMs < statSync(wit).mtimeMs) {
      const r = spawnSync("cargo", ["component", "bindings"], { cwd: dir, env: ENV, timeout: 60000 });
      if (r.status !== 0) rmSync(bindings, { force: true });
      rmSync(join(dir, "target"), { recursive: true, force: true });
    }
  }
  // Modify/heal: seed the worktree with the app's CURRENT source so the agent
  // edits real code instead of rebuilding from the blank template.
  if (spec.seedSrc && existsSync(spec.seedSrc)) {
    // Seed to the RIGHT file: a JS app's source is src/app.js, a Rust app's is src/lib.rs. Copying a JS
    // app's code into lib.rs (the old hardcode) left the template's blank app.js in place → the agent
    // rewrote from scratch every modify (and could drop caps). Match the seed's own extension.
    const seeded = spec.seedSrc.endsWith(".mjs")
      ? join(dir, GRAPHICS_SOURCE)
      : join(dir, "src", spec.seedSrc.endsWith(".js") ? "app.js" : "lib.rs");
    // The app may have been written when the protocol had its old name: its source is brought to the new one
    // here, so the change the owner asked for is built against today's contract (runtime/capabilities.mjs).
    writeFileSync(seeded, migrateLegacySource(readFileSync(spec.seedSrc, "utf8")));
    // A JavaScript app written in several files: the others come along, each to its own place under src/.
    if (spec.seedSrc.endsWith(join("src", "app.js"))) {
      const from = dirname(dirname(spec.seedSrc));
      for (const rel of jsSourceFiles(from)) {
        if (rel === JS_ENTRY) continue;
        mkdirSync(dirname(join(dir, rel)), { recursive: true });
        writeFileSync(join(dir, rel), migrateLegacySource(readPlainFile(join(from, rel), "utf8")));
      }
    }
    // A graphics app written in several files: the same.
    if (spec.seedSrc.endsWith(GRAPHICS_SOURCE)) {
      const from = dirname(dirname(spec.seedSrc));
      for (const rel of graphicsSourceFiles(from)) {
        if (rel === GRAPHICS_SOURCE) continue;
        mkdirSync(dirname(join(dir, rel)), { recursive: true });
        writeFileSync(join(dir, rel), migrateLegacySource(readPlainFile(join(from, rel), "utf8")));
      }
    }
    // Also seed the app's REAL manifest (version bumped), NOT the template's blank one. Otherwise a
    // modify starts from empty caps and only RECONSTRUCTS them via the import check — which can recover
    // import-backed caps (data/ai/…) but NEVER a declaration-only capability like `schedule` (it has no
    // import), silently dropping it on every modify. Seeding the true manifest preserves all caps.
    const prevManifest = join(spec.seedSrc, "..", "..", "manifest.toml");
    if (existsSync(prevManifest)) {
      const m = readFileSync(prevManifest, "utf8").replace(/version\s*=\s*"[^"]*"/, `version = "${spec.version}"`);
      writeFileSync(join(dir, "manifest.toml"), m);
    }
    // …and the list of pictures the OS made for it. The agent is told to leave the entries that are there and
    // only add; without the list in front of it, a change that needed one more picture either failed the
    // build or wrote a new list that no longer named the pictures the app shows.
    const prevPictures = join(spec.seedSrc, "..", "..", "pictures.json");
    if (existsSync(prevPictures)) {
      try {
        writeFileSync(join(dir, "pictures.json"), readPlainFile(prevPictures, "utf8")); // a link is refused, like any source
      } catch {
        /* unreadable: the change starts without it, as before */
      }
    }
  }
  // A JS app worktree must NEVER contain a lib.rs or Cargo.toml: their presence makes the agent think it is a
  // Rust app (it cat's lib.rs, runs cargo, hunts git for Rust source → floundering). Remove them so src/app.js
  // is unambiguously the only source. (Rust apps keep theirs.)
  if (spec.runtime === "js" || spec.runtime === "graphics" || spec.seedSrc?.endsWith(".js") || isJsWorktree(dir) || isGraphicsDir(dir)) {
    rmSync(join(dir, "src", "lib.rs"), { force: true });
    rmSync(join(dir, "Cargo.toml"), { force: true });
  }
  // Cross-session memory (leg 2): seed the app's DEV_LOG.md so the agent can read prior reasoning + append.
  seedDevLog(spec.id, dir);
  return dir;
};

/** A JS app worktree = manifest.toml declares lang="js" (the agent wrote src/app.js, not Rust). */
export const isJsWorktree = (dir: any) => {
  try {
    return /^\s*lang\s*=\s*"js"/m.test(readFileSync(join(dir, "manifest.toml"), "utf8"));
  } catch {
    return false;
  }
};

/** The language an EXISTING app is authored in, read from its manifest (bundle_dir, else registry version
 * dir). Used so a MODIFY preserves the app's runtime instead of converting it (which drops capabilities the
 * js-template prompt can't teach). Defaults to "rust" — the safe, never-auto-convert answer. */
export const appRuntime = (id: any, prev: any) => {
  const tryDir = (dir: any) => {
    try {
      const toml = readFileSync(join(dir, "manifest.toml"), "utf8");
      return isGraphicsManifest(toml) ? "graphics" : /^\s*lang\s*=\s*"js"/m.test(toml) ? "js" : "rust";
    } catch {
      return null;
    }
  };
  if (prev?.bundle_dir) {
    const r = tryDir(prev.bundle_dir);
    if (r) return r;
  }
  if (prev?.version) {
    const r = tryDir(join(REGISTRY, id, prev.version));
    if (r) return r;
  }
  return "rust";
};

/** The highest x.y.z version that EXISTS on disk for this app (registry dirs), floored at `fallback`. The new
 *  build's version is computed as prev.version+1 — but after a REVERT prev.version is an OLDER number, so +1
 *  would collide with / go BELOW an existing version (0.1.18 stays highest → latestSource keeps seeding it →
 *  the revert never sticks). Bump prev.version to the true max first so the new build always goes strictly higher. */
export const highestExistingVersion = (id: any, fallback: any) => {
  let hi = fallback && /^\d+\.\d+\.\d+$/.test(fallback) ? fallback : "0.0.0";
  const base = join(REGISTRY, id);
  if (existsSync(base)) {
    for (const v of readdirSync(base)) {
      try {
        if (/^\d+\.\d+\.\d+$/.test(v) && statSync(join(base, v)).isDirectory() && cmpVersion(v, hi) > 0) hi = v;
      } catch {
        /* missing or unreadable: keep the default */
      }
    }
  }
  return hi;
};

export const cmpVersion = (a: any, b: any) => {
  const pa = String(a).split("."),
    pb = String(b).split(".");
  for (let i = 0; i < 3; i++) {
    const d = (Number(pa[i]) || 0) - (Number(pb[i]) || 0);
    if (d) return d;
  }
  return 0;
};

/**
 * Newest persisted source for an app, so a modify/heal can edit the real code
 * instead of rebuilding. Prefers the DB row's bundle, then the highest version
 * dir under REGISTRY/{id} that actually has src/lib.rs. Returns a path or "".
 */
export const latestSource = (id: any, prev: any) => {
  const fromDir = (dir: any) => {
    if (!dir) return "";
    const rs = join(dir, "src", "lib.rs");
    if (existsSync(rs)) return rs;
    const js = join(dir, "src", "app.js"); // JS apps have no lib.rs — seed app.js so a modify EDITS it
    if (existsSync(js)) return js;
    const gfx = join(dir, GRAPHICS_SOURCE); // …and a graphics app has app.mjs
    return existsSync(gfx) ? gfx : "";
  };
  // Seed from the CURRENT version (db latest, by created_at) FIRST. A revert makes an OLDER version current,
  // so seeding by highest-version-NUMBER would hand the agent a superseded/bad build and silently defeat the
  // revert (the agent edits 0.1.18 even though we reverted to 0.1.16). prev.bundle_dir IS the current version.
  const cur = fromDir(prev?.bundle_dir);
  if (cur) return cur;
  // Fallback only when the db row has no usable bundle: highest version dir on disk.
  const cands = [];
  const base = join(REGISTRY, id);
  if (existsSync(base)) {
    for (const v of readdirSync(base)) {
      if (statSync(join(base, v)).isDirectory()) cands.push({ version: v, dir: join(base, v) });
    }
  }
  cands.sort((a, b) => cmpVersion(b.version, a.version));
  for (const c of cands) {
    const s = fromDir(c.dir);
    if (s) return s;
  }
  return "";
};
