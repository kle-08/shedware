// Import an app from a folder: an app that was built somewhere else (another instance, a test box) is brought
// in WITHOUT building it again. It is a build like any other — same request queue, same gates, same approval
// card — except that the step that writes the code copies the folder instead of running an agent, and nothing
// is ever sent back to a model to be fixed: a folder that does not pass is refused with the reason.
//
// Scope, on purpose: JavaScript apps only (a Rust app would be compiled, and compiling Rust runs code), a
// folder on this machine named by whoever holds the local token (http/routes.ts), and only an app id that is
// not installed. The folder is `manifest.toml` + `src/app.js`, optionally `flows.json`, `icon.svg`,
// `pictures.json` and `DEV_LOG.md`; nothing else in it is read, and a link is refused.
import { existsSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import { isAbsolute, join } from "node:path";
import { readPlainFile } from "../lib/no-links.ts";

/** What is copied from the folder, with the largest size accepted for each. */
const FILES: Array<{ rel: string; max: number; required?: boolean }> = [
  { rel: "manifest.toml", max: 64 * 1024, required: true },
  { rel: join("src", "app.js"), max: 2 * 1024 * 1024, required: true },
  { rel: "flows.json", max: 16 * 1024 },
  { rel: "icon.svg", max: 8 * 1024 },
  { rel: "pictures.json", max: 16 * 1024 }, // the pictures the app asks the OS to make (build/pictures.ts)
  { rel: "DEV_LOG.md", max: 256 * 1024 },
];

export type ImportInfo = { dir: string; id: string; version: string; names: Record<string, string> };
export type ImportRead = ({ ok: true } & ImportInfo) | { ok: false; error: string };

const field = (toml: string, key: string): string => {
  const m = toml.match(new RegExp(`^\\s*${key}\\s*=\\s*"([^"]*)"`, "m"));
  return m ? m[1] : "";
};

/** One file of the folder as text; "" when it is absent. Throws when it is a link or over its size. */
const readOne = (dir: string, f: { rel: string; max: number }): string => {
  const p = join(dir, f.rel);
  if (!existsSync(p)) return "";
  const bytes = readPlainFile(p);
  if (bytes.length > f.max) throw new Error(`${f.rel} is larger than ${f.max} bytes`);
  return bytes.toString("utf8");
};

/**
 * Look at a folder before anything is queued: is it an app this import can take, and which one.
 * @param dir absolute path on the orchestrator's machine
 */
export const readImport = (dir: unknown): ImportRead => {
  if (typeof dir !== "string" || !isAbsolute(dir)) return { ok: false, error: "the folder must be an absolute path" };
  if (!existsSync(join(dir, "manifest.toml"))) return { ok: false, error: `no manifest.toml in ${dir}` };
  try {
    for (const f of FILES) {
      const text = readOne(dir, f);
      if (f.required && !text) return { ok: false, error: `${f.rel} is missing or empty` };
    }
    const toml = readOne(dir, FILES[0]);
    if (field(toml, "lang") !== "js") return { ok: false, error: 'only a JavaScript app can be imported (manifest.toml: lang = "js")' };
    if (field(toml, "tier") !== "view") return { ok: false, error: 'only a view app can be imported (manifest.toml: tier = "view")' };
    const id = field(toml, "id");
    if (!/^[a-z0-9][a-z0-9-]{0,39}$/.test(id)) return { ok: false, error: `manifest.toml: id ${JSON.stringify(id)} is not an app id` };
    const version = field(toml, "version");
    if (!/^\d+\.\d+\.\d+$/.test(version)) return { ok: false, error: `manifest.toml: version ${JSON.stringify(version)} is not x.y.z` };
    // name = { en = "…", <other language> = "…" }: every language the folder carries.
    const names: Record<string, string> = {};
    const table = toml.match(/^\s*name\s*=\s*\{([^}]*)\}/m);
    for (const m of (table ? table[1] : "").matchAll(/([a-z]{2})\s*=\s*"([^"]*)"/g)) names[m[1]] = m[2].trim().slice(0, 60);
    return { ok: true, dir, id, version, names };
  } catch (e: any) {
    return { ok: false, error: String(e?.message || e).slice(0, 200) };
  }
};

/** The spec of an import: the folder's own version and names, JavaScript, and marked so that no step sends it to a model. */
export const markImported = (spec: any, info: ImportInfo): any => {
  const first = Object.values(info.names).find(Boolean) || info.id;
  return Object.assign(spec, {
    version: info.version,
    runtime: "js",
    template: "js-template",
    imported: true,
    title: info.names[spec.lang] || first,
    nameEn: info.names.en || first,
    nameVi: info.names.vi || first,
  });
};

export type ImportBuilder = ((spec: any, worktree: string) => void) & { imported: true };

/** The "builder" of an import: writes the folder's files into the worktree as they are. A file the folder
 *  does not carry is removed from the worktree, so nothing of the starter template (its flows) ships with the app. */
export const importBuilder = (dir: string): ImportBuilder => {
  const build = (_spec: any, worktree: string) => {
    mkdirSync(join(worktree, "src"), { recursive: true });
    for (const f of FILES) {
      const text = readOne(dir, f);
      if (text) writeFileSync(join(worktree, f.rel), text);
      else rmSync(join(worktree, f.rel), { force: true });
    }
  };
  return Object.assign(build, { imported: true as const });
};

/** Is this builder an import (no agent behind it: a failed gate is the end, not a fix round)? */
export const isImport = (builder: unknown): boolean => (builder as any)?.imported === true;
