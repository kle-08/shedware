// A JavaScript app's source: one file, or several.
//
// The entry is always src/app.js. An app may keep the rest of its code in other .js files under src/ and import
// them by relative path. What is installed stays ONE file: the build joins the files here (esbuild), and every
// check that looks at "the app's code" looks at that joined text, so no file of the app can stay out of a
// check. Only two things can be imported: the app's own files under src/, and the OS's interfaces.
import { build } from "esbuild";
import { existsSync, lstatSync, readdirSync } from "node:fs";
import { dirname, join, relative, resolve, sep } from "node:path";
import { isPlainFile, readPlainFile } from "../lib/no-links.ts";

/** The entry of a JavaScript app, inside its folder. */
export const JS_ENTRY = join("src", "app.js");
/** An app's source may be this many files and this many bytes in all. */
export const JS_SOURCE_MAX_FILES = 80;
export const JS_SOURCE_MAX_BYTES = 2 * 1024 * 1024;

const OS_IMPORT = /^(?:pai|khoa):os\/[a-z-]+@0\.1\.0$/;
const RELATIVE_IMPORT = /(?:\bfrom\s*|\bimport\s*\(?\s*)["']\.{1,2}\//;

/**
 * The .js files of an app's source, as paths relative to its folder ("src/app.js", "src/views/shop.js"), the
 * entry first. Links and special files are left out: they are never read.
 * @param dir a worktree or a stored version's folder
 */
export const jsSourceFiles = (dir: string): string[] => {
  const root = join(dir, "src");
  const out: string[] = [];
  const walk = (d: string) => {
    let names: string[];
    try {
      names = readdirSync(d).sort();
    } catch {
      return;
    }
    for (const name of names) {
      const p = join(d, name);
      const st = lstatSync(p);
      if (st.isDirectory()) walk(p);
      else if (st.isFile() && name.endsWith(".js")) out.push(relative(dir, p));
    }
  };
  walk(root);
  return out.sort((a, b) => (a === JS_ENTRY ? -1 : b === JS_ENTRY ? 1 : a < b ? -1 : 1));
};

/** All of an app's JavaScript as one text, each file under a line that names it. For checks that search the code. */
export const jsSourceText = (dir: string): string => {
  const files = jsSourceFiles(dir);
  if (files.length <= 1) return files.length ? readPlainFile(join(dir, files[0]), "utf8") : "";
  return files.map((f) => `// ── ${f.split(sep).join("/")} ──\n${readPlainFile(join(dir, f), "utf8")}`).join("\n");
};

/**
 * The app's code as the one module that gets packaged. An app whose src/app.js imports none of its own files
 * is returned as it is, byte for byte (every app built before this existed). Otherwise its files are joined;
 * the OS's interfaces stay imports.
 * @param dir the app's folder (it holds src/app.js)
 * @returns the joined source and the files it was made from, or why it cannot be made
 */
export const bundleJsSource = async (dir: string): Promise<{ ok: true; source: string; files: string[] } | { ok: false; log: string }> => {
  const entry = join(dir, JS_ENTRY);
  if (!existsSync(entry)) return { ok: false, log: "src/app.js missing" };
  if (!isPlainFile(entry)) return { ok: false, log: "src/app.js must be a plain file" };
  const own = readPlainFile(entry, "utf8");
  if (!RELATIVE_IMPORT.test(own)) return { ok: true, source: own, files: [JS_ENTRY] };

  const files = jsSourceFiles(dir);
  if (files.length > JS_SOURCE_MAX_FILES)
    return { ok: false, log: `the app has ${files.length} source files; at most ${JS_SOURCE_MAX_FILES}` };
  const bytes = files.reduce((n, f) => n + lstatSync(join(dir, f)).size, 0);
  if (bytes > JS_SOURCE_MAX_BYTES) return { ok: false, log: `the app's source is ${bytes} bytes in all; at most ${JS_SOURCE_MAX_BYTES}` };

  const src = resolve(dir, "src");
  const shown = (abs: string) => relative(dir, abs).split(sep).join("/");
  const used = new Set<string>();
  try {
    const r = await build({
      entryPoints: [entry],
      absWorkingDir: resolve(dir),
      bundle: true,
      format: "esm",
      platform: "neutral",
      target: "es2022",
      charset: "utf8", // the app's own text (Vietnamese, emoji) stays as written
      legalComments: "none",
      write: false,
      logLevel: "silent",
      plugins: [
        {
          name: "app-files-only",
          setup(b) {
            b.onResolve({ filter: /.*/ }, (a) => {
              if (a.kind === "entry-point") return { path: resolve(a.path) };
              if (OS_IMPORT.test(a.path)) return { path: a.path, external: true };
              const from = shown(a.importer);
              if (a.kind !== "import-statement")
                return { errors: [{ text: `${from}: only "import … from" at the top of a file can be used, not import() or require()` }] };
              if (!/^\.{1,2}\//.test(a.path))
                return {
                  errors: [
                    {
                      text: `${from} imports "${a.path}": an app can import only 'pai:os/<interface>@0.1.0' and its own files under src/ by relative path ('./name.js')`,
                    },
                  ],
                };
              const abs = resolve(dirname(a.importer), a.path);
              if (!abs.startsWith(src + sep)) return { errors: [{ text: `${from} imports "${a.path}", which is outside src/` }] };
              if (!abs.endsWith(".js"))
                return { errors: [{ text: `${from} imports "${a.path}": write the file's full name, ending in .js` }] };
              if (!isPlainFile(abs)) return { errors: [{ text: `${from} imports "${a.path}": there is no such file (${shown(abs)})` }] };
              return { path: abs };
            });
            // Read here, not by esbuild: only a plain file is read, never what a link points to.
            b.onLoad({ filter: /\.js$/ }, (a) => {
              used.add(shown(a.path));
              return { contents: readPlainFile(a.path, "utf8"), loader: "js" };
            });
          },
        },
      ],
    });
    return { ok: true, source: r.outputFiles[0].text, files: [...used] };
  } catch (e: any) {
    const errors = (e && e.errors) || [];
    const lines = errors.map((x: any) => (x.location ? `${x.location.file}:${x.location.line}: ` : "") + x.text);
    return { ok: false, log: lines.length ? lines.slice(0, 8).join("\n") : String((e && e.message) || e).slice(0, 800) };
  }
};
