// The apps that come with the code (docs/starter-apps.md): a new install has them from its first start, so the
// owner has something to open, and to ask the assistant to change, before anything was built.
//
// Their source is in `starter-apps/<id>/` of the repository. A new install packages each one itself, with the
// same checks as a build, and installs it WITHOUT the owner's signature, the one install that needs none
// (docs/security-claims.md). What makes that acceptable is checked here, in code:
//   - the folder is the one this file names, with the hash this file names: what is installed is what was
//     reviewed with the code, which the owner runs with more rights than any app has;
//   - it may hold only what stays on the machine (LOCAL_ONLY): no network, model, connector, bucket, file of the
//     owner's, notification, position or background run.
// It happens once. After that they are apps like any other: changed by the assistant, deleted, restored; a later
// start never installs one again, and a newer copy in the repository never replaces an installed one.
import { existsSync, lstatSync, mkdirSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { paths } from "../config/paths.ts";
import { readPlainFile } from "../lib/no-links.ts";
import { CAPABILITIES } from "../runtime/capabilities.mjs";
import { sha256hex, sha256sums } from "../security/keys.mjs";

export type StarterApp = { id: string; surface: "widget" | "view" | "graphics"; sha256: string };

/** The apps, in the order they are installed. `sha256` is `starterHash` of the folder. */
export const STARTER_APPS: StarterApp[] = [
  { id: "calendar", surface: "widget", sha256: "c7bbb1b724172e37dcb531a09f33fc5eab8a79e3416d5f909e6bf5208fc9a9a4" },
  { id: "units", surface: "widget", sha256: "55b44271a7ced624d7f9563681e72c6f10d2e309cd8a3805815e6943843475b1" },
  { id: "clock", surface: "widget", sha256: "cfbb674ffa0be71499e1ebce74ec051ef747ae01946c9a6363404671975717f5" },
  { id: "notes", surface: "view", sha256: "2f3540a4b1a3189e055c71dfd0179f0f06a2cb646a5badd371a7471716395af6" },
  { id: "dev-tools", surface: "view", sha256: "dcb18f3a8bf43d71bd359e34e9bb507a31a4f80d28548f5c514a8bc0b4d85835" },
  { id: "dino-dev", surface: "graphics", sha256: "5dbaf69731208a2b3a8ea0c72268388fa9cc9f2e381260de0ffe0d0e580adfd7" },
];

/** The capabilities whose reach ends on the machine. Every other one a starter app is refused for. */
const LOCAL_ONLY = new Set(["storage", "data", "scratch", "canvas", "player", "accepts"]);

/** The capabilities in `caps` that a starter app may not hold. */
export const offMachineCaps = (caps: any): string[] =>
  CAPABILITIES.filter((c: any) => !c.always && c.granted && c.granted(caps || {}) && !LOCAL_ONLY.has(c.name)).map((c: any) => c.name);

const TOP_FILES = new Set(["manifest.toml", "flows.json", "icon.svg"]);
const SRC_FILE = /^[a-z0-9][a-z0-9-]*\.(js|mjs)$/;
const MAX_FILE = 512 * 1024;

/** The files of a starter folder, sorted by name. Throws on a link, a folder or a file that has no place in one. */
export const starterFiles = (dir: string): Array<{ name: string; bytes: Buffer }> => {
  const out: Array<{ name: string; bytes: Buffer }> = [];
  const take = (rel: string) => {
    const bytes = readPlainFile(join(dir, rel));
    if (bytes.length > MAX_FILE) throw new Error(`${rel} is larger than ${MAX_FILE} bytes`);
    out.push({ name: rel, bytes });
  };
  for (const name of readdirSync(dir)) {
    if (name === "src") {
      if (!lstatSync(join(dir, name)).isDirectory()) throw new Error("src is not a folder");
      for (const f of readdirSync(join(dir, "src"))) {
        if (!SRC_FILE.test(f)) throw new Error(`src/${f} has no place in a starter app`);
        take(join("src", f));
      }
    } else if (TOP_FILES.has(name)) take(name);
    else throw new Error(`${name} has no place in a starter app`);
  }
  return out.sort((a, b) => a.name.localeCompare(b.name));
};

/** The hash a starter folder is named by in STARTER_APPS: of every file's name and content. */
export const starterHash = (dir: string): string => sha256hex(sha256sums(starterFiles(dir)));

export type StarterInfo = {
  dir: string;
  id: string;
  surface: StarterApp["surface"];
  version: string;
  names: Record<string, string>;
  size: string | null;
};
export type StarterRead = ({ ok: true } & StarterInfo) | { ok: false; error: string };

const field = (toml: string, key: string): string => {
  const m = toml.match(new RegExp(`^\\s*${key}\\s*=\\s*"([^"]*)"`, "m"));
  return m ? m[1] : "";
};

/**
 * Look at one starter app before it is packaged: is its folder the one this file names.
 * @param app an entry of STARTER_APPS
 * @param root where the folders are (a test passes its own)
 */
export const readStarter = (app: StarterApp, root: string = paths.starterApps()): StarterRead => {
  const dir = join(root, app.id);
  if (!existsSync(join(dir, "manifest.toml"))) return { ok: false, error: `no starter app in ${dir}` };
  try {
    const hash = starterHash(dir);
    if (hash !== app.sha256)
      return { ok: false, error: `the folder of "${app.id}" is not the one that was reviewed (its hash is ${hash})` };
    const toml = readPlainFile(join(dir, "manifest.toml"), "utf8");
    if (field(toml, "id") !== app.id) return { ok: false, error: `manifest.toml of "${app.id}" names another id` };
    const version = field(toml, "version");
    if (!/^\d+\.\d+\.\d+$/.test(version)) return { ok: false, error: `manifest.toml of "${app.id}": version is not x.y.z` };
    const tier = field(toml, "tier");
    const graphics = app.surface === "graphics";
    if (graphics ? tier !== "graphics" : tier !== "view" || field(toml, "lang") !== "js")
      return { ok: false, error: `manifest.toml of "${app.id}" is not ${graphics ? "a graphics app" : "a JavaScript view app"}` };
    if (!existsSync(join(dir, "src", graphics ? "app.mjs" : "app.js"))) return { ok: false, error: `"${app.id}" has no source` };
    const names: Record<string, string> = {};
    const table = toml.match(/^\s*name\s*=\s*\{([^}]*)\}/m);
    for (const m of (table ? table[1] : "").matchAll(/([a-z]{2})\s*=\s*"([^"]*)"/g)) names[m[1]] = m[2].trim().slice(0, 60);
    return { ok: true, dir, id: app.id, surface: app.surface, version, names, size: field(toml, "widget_size") || null };
  } catch (e: any) {
    return { ok: false, error: String(e?.message || e).slice(0, 200) };
  }
};

/** The spec of a starter app: the folder's own version and names, and marked so that no step sends it to a model. */
export const markStarter = (spec: any, info: StarterInfo): any => {
  const first = Object.values(info.names).find(Boolean) || info.id;
  return Object.assign(spec, {
    version: info.version,
    imported: true,
    starter: true,
    title: info.names[spec.lang] || first,
    nameEn: info.names.en || first,
    nameVi: info.names.vi || first,
    ...(info.surface === "graphics" ? {} : { runtime: "js", template: "js-template" }),
  });
};

export type StarterBuilder = ((spec: any, worktree: string) => void) & { imported: true };

/** The "builder" of a starter app: the folder's files, as they are, in place of the template's. */
export const starterBuilder = (dir: string): StarterBuilder => {
  const build = (_spec: any, worktree: string) => {
    for (const rel of ["src", "flows.json", "icon.svg", "pictures.json"]) rmSync(join(worktree, rel), { recursive: true, force: true });
    mkdirSync(join(worktree, "src"), { recursive: true });
    for (const f of starterFiles(dir)) writeFileSync(join(worktree, f.name), f.bytes);
  };
  return Object.assign(build, { imported: true as const });
};
