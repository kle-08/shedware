// The bundle: what a built app consists of on disk (component, web files, manifest, icon), its file hashes, the
// capabilities it declares and who must therefore sign it.
// Moved out of pipeline.mjs verbatim (AUDIT.md Phase 4).
import { pickCaps } from "../runtime/capabilities.mjs";
import { cpSync, lstatSync, mkdirSync, readFileSync, readdirSync, rmSync, existsSync } from "node:fs";
import { findNotPlain, readPlainFile } from "../lib/no-links.ts";
import { dirname, join, relative } from "node:path";
import { t, REGISTRY } from "../build/env.ts";
import { gainedSensitive } from "../runtime/capabilities.mjs";
import { graphicsCaps } from "./graphics-tier.ts";
import { GRAPHICS_SOURCE, isGraphicsPackage, kindChange } from "./graphics-build.ts";
import { graphicsSourceFiles, graphicsSourceText } from "./graphics-source.ts";
import { JS_ENTRY, jsSourceFiles, jsSourceText } from "./js-source.ts";

// Stored caps carry the quantity flag too so later modifies preserve it; the
// capability fields themselves come from the registry (capabilities.mjs).
export const capsOf = (spec: any) =>
  spec && spec.runtime === "graphics"
    ? { ...graphicsCaps(spec.capabilities), runtime: "graphics" } // a graphics app: its own storage at most, and remembered as one
    : { ...pickCaps(spec.capabilities), quantity: spec.quantity };

/**
 * 'owner' if new app, or a sensitive capability was gained or widened; else 'agent' (spec §7, §8.2).
 * `foreignTypes`: the data types other apps declared, so that reaching one of them counts as widening.
 */
export const requiredSigner = (prevCaps: any, newCaps: any, opts: { foreignTypes?: Iterable<string> } = {}) => {
  if (!prevCaps) return "owner";
  return gainedSensitive(prevCaps, newCaps, opts) ? "owner" : "agent";
};

/** The files an app's own source may be, in a worktree or a stored version: JavaScript, Rust, or a graphics module. */
export const SOURCE_FILES = [join("src", "app.js"), join("src", "lib.rs"), GRAPHICS_SOURCE];

/** The text of an app's own source in a worktree or bundle folder, or "". */
export const appSourceText = (dir: string): string => {
  // A JavaScript app may be several files: all of them, so that a check that searches the code misses none.
  try {
    if (existsSync(join(dir, JS_ENTRY))) return jsSourceText(dir);
    if (existsSync(join(dir, GRAPHICS_SOURCE))) return graphicsSourceText(dir); // a graphics app may be several files too
  } catch {
    /* unreadable or a link: fall through to the single files */
  }
  for (const rel of SOURCE_FILES) {
    try {
      if (existsSync(join(dir, rel))) return readPlainFile(join(dir, rel), "utf8");
    } catch {
      /* unreadable or a link: try the other */
    }
  }
  return "";
};

/** The file a fix prompt should name for this app. */
export const sourceFileOf = (spec: { runtime?: string }): string =>
  spec && spec.runtime === "js" ? "src/app.js" : spec && spec.runtime === "graphics" ? "src/app.mjs" : "src/lib.rs";

export const bundleFiles = (bundleDir: any) => {
  const out: any[] = [];
  const walk = (d: any) => {
    for (const name of readdirSync(d)) {
      const p = join(d, name);
      if (lstatSync(p).isDirectory()) walk(p);
      else {
        const rel = relative(bundleDir, p);
        if (rel === "SHA256SUMS" || rel === "SIGNATURES") continue;
        out.push({ name: rel, bytes: readPlainFile(p) }); // a link in a bundle is refused, never signed
      }
    }
  };
  walk(bundleDir);
  out.sort((a, b) => a.name.localeCompare(b.name));
  return out;
};

export const assembleBundle = (spec: any, wasm: any, worktree: any, webDir: any) => {
  // Checked again where the bundle is made: what is signed must be the kind of app the spec says (kindChange).
  const kind = kindChange(spec, worktree);
  if (kind) throw new Error(`the app's kind changed during the build; it was not assembled (${kind})`);
  const dir = join(REGISTRY, spec.id, spec.version);
  rmSync(dir, { recursive: true, force: true });
  mkdirSync(dir, { recursive: true });
  cpSync(join(worktree, "manifest.toml"), join(dir, "manifest.toml"));
  // A packaged JavaScript app has no component file: its web/ folder is the whole build (runtime/js-engine).
  // Nor has a graphics app: its module is its web folder.
  if (!String(wasm).endsWith(".js") && !isGraphicsPackage(wasm)) cpSync(wasm, join(dir, "app.wasm"));
  cpSync(webDir, join(dir, "web"), { recursive: true });
  // Persist the source so a later modify/heal can seed from it (NOT shipped to the
  // device — installToWeb copies only web/).
  const srcLib = join(worktree, "src", "lib.rs");
  if (existsSync(srcLib)) {
    mkdirSync(join(dir, "src"), { recursive: true });
    cpSync(srcLib, join(dir, "src", "lib.rs"));
  }
  // JS app source: persist src/app.js so a later modify/heal can seed from it
  // (the Rust path above seeds lib.rs; a JS app has app.js instead).
  // …and its other files under src/, when it is written in several (build/js-source.ts).
  if (existsSync(join(worktree, JS_ENTRY))) {
    for (const rel of jsSourceFiles(worktree)) {
      mkdirSync(dirname(join(dir, rel)), { recursive: true });
      cpSync(join(worktree, rel), join(dir, rel));
    }
  }
  // …and a graphics app has src/app.mjs, and the other .mjs files under src/ when it is written in several
  // (build/graphics-source.ts): all of them, or the next change would start from a part of the app.
  if (existsSync(join(worktree, GRAPHICS_SOURCE))) {
    for (const rel of graphicsSourceFiles(worktree)) {
      mkdirSync(dirname(join(dir, rel)), { recursive: true });
      cpSync(join(worktree, rel), join(dir, rel));
    }
  }
  // Line-art app icon the build agent authored → travels with the bundle so installToWeb can read it.
  const iconSvg = join(worktree, "icon.svg");
  if (existsSync(iconSvg)) cpSync(iconSvg, join(dir, "icon.svg"));
  // The pictures the app asks for (build/pictures.ts): the list travels with the bundle; the OS makes them from it.
  const pictures = join(worktree, "pictures.json");
  if (existsSync(pictures)) cpSync(pictures, join(dir, "pictures.json"));
  // DEV_LOG.md (leg 2 memory): kept with the bundle (NOT shipped — installToWeb copies only web/) so
  // publishBundle can commit it into the app's git repo after a successful publish.
  const devLog = join(worktree, "DEV_LOG.md");
  if (existsSync(devLog)) cpSync(devLog, join(dir, "DEV_LOG.md"));
  // Interaction-test flows the build agent authored → put in web/ so they ship to host-web/apps/<id>/
  // and the flow runner (regression check) can replay them on every later modify. Validated JSON only.
  try {
    const fp = join(worktree, "flows.json");
    if (existsSync(fp)) {
      const raw = readPlainFile(fp, "utf8"); // a link here (to a JSON file of ours, say the vault) is refused
      if (raw.length <= 16384) {
        JSON.parse(raw);
        cpSync(fp, join(dir, "web", "flows.json"));
      }
    }
  } catch {
    /* not there, a link, or not valid JSON: ship without flows */
  }
  // Everything above was copied out of the agent's worktree. A link among it would be followed later — by the
  // signer, the installer, the web server — with access the agent never had. Such a bundle is not a bundle.
  const link = findNotPlain(dir);
  if (link) {
    rmSync(dir, { recursive: true, force: true });
    throw new Error(`the build output contains a link or special file (${link}); it was not assembled`);
  }
  return dir;
};

// The app icon a build agent authored, as inline SVG markup, or null. Basic validation only — the CLIENT
// re-sanitizes every icon at render time (appIconEl), so this is a sanity gate, not the security boundary.
export const okIconSvg = (s: any) =>
  typeof s === "string" && /^\s*<svg[\s>]/i.test(s) && s.length <= 8192 && !/<script|\son\w+\s*=|javascript:/i.test(s);

// Agents also hand the SVG over as a data: URI (percent-encoded or base64) — unwrap it to the markup.
export const unwrapSvg = (v: any) => {
  const t = String(v || "").trim();
  const m = t.match(/^data:image\/svg\+xml((?:;[^,;]*)*),([\s\S]*)$/i);
  if (!m) return t;
  try {
    return (/;base64/i.test(m[1]) ? Buffer.from(m[2], "base64").toString("utf8") : decodeURIComponent(m[2])).trim();
  } catch {
    return t;
  }
};

export const tidyIcon = (v: any) => {
  const svg = unwrapSvg(v);
  return okIconSvg(svg) ? svg.replace(/\s+/g, " ").trim() : null;
};

/**
 * The icon declared in a manifest.toml (`icon = …`), in any TOML string form.
 * @param {string} toml
 * @returns {string|null} inline SVG markup
 */
export const manifestIcon = (toml: any) => {
  const mt = String(toml || "");
  const im =
    mt.match(/^\s*icon\s*=\s*"""([\s\S]*?)"""/m) ||
    mt.match(/^\s*icon\s*=\s*'''([\s\S]*?)'''/m) ||
    mt.match(/^\s*icon\s*=\s*"((?:[^"\\]|\\.)*)"/m) ||
    mt.match(/^\s*icon\s*=\s*'([^']*)'/m);
  return im ? tidyIcon(im[1]) : null;
};

/**
 * The icon a built bundle carries: an icon.svg file wins, else the manifest field.
 * @param {string} bundleDir
 * @returns {string|null}
 */
export const bundleIcon = (bundleDir: any) => {
  try {
    const p = join(bundleDir, "icon.svg");
    if (existsSync(p)) {
      const s = tidyIcon(readFileSync(p, "utf8"));
      if (s) return s;
    }
    return manifestIcon(readFileSync(join(bundleDir, "manifest.toml"), "utf8"));
  } catch {
    return null;
  }
};
