// Packages a JavaScript app for the engine in this folder: the app's source goes into a copy of the loader,
// and the engine travels beside it. The result is what every runner loads (see bridge.mjs).
import { copyFileSync, existsSync, mkdirSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const HERE = dirname(fileURLToPath(import.meta.url));
const LOADER = join(HERE, "app-loader.js");
const ENGINE = join(HERE, "quickjs.wasm");
const MARK = '"%%PAI_APP_SOURCE%%"';

/** The files of a packaged JavaScript app, as named inside its web/ folder. */
export const JS_APP_FILES = ["app.js", "quickjs.wasm"] as const;

/** The pai:os interfaces a source imports, by name ("view", "storage", …), under either protocol name. */
export const importedInterfaces = (source: string): string[] => [
  ...new Set([...source.matchAll(/["'](?:pai|khoa):os\/([a-z-]+)@0\.1\.0["']/g)].map((m) => m[1])),
];

/**
 * Why this source cannot be packaged, or "" when it can. Nothing in it is run: the engine only parses it.
 * @param source the app's src/app.js
 */
export const checkJsSource = async (source: string): Promise<string> => {
  const { compileCheck } = await import(pathToFileURL(LOADER).href);
  const syntax = await compileCheck(() => WebAssembly.compile(readFileSync(ENGINE)), source);
  if (syntax) return syntax;
  if (!/\bexport\b[^;]*\bonEvent\b/.test(source)) return "src/app.js must export onEvent(eventJson)";
  // Anything imported that is not a pai:os interface could never load.
  const other = [...source.matchAll(/\bimport\b[^;'"]*?from\s*["']([^"']+)["']|\bimport\s*["']([^"']+)["']/g)]
    .map((m) => m[1] || m[2])
    .filter((s) => !/^(?:pai|khoa):os\/[a-z-]+@0\.1\.0$/.test(s));
  if (other.length) return `src/app.js imports "${other[0]}": an app can import only 'pai:os/<interface>@0.1.0'`;
  return "";
};

/**
 * Write the packaged app into `webDir` (app.js + quickjs.wasm).
 * @param source the app's src/app.js
 * @param webDir the bundle's web/ folder
 */
export const packageJsApp = (source: string, webDir: string): void => {
  const loader = readFileSync(LOADER, "utf8");
  const at = loader.indexOf(MARK);
  if (at < 0 || loader.indexOf(MARK, at + 1) >= 0) throw new Error("app-loader.js is damaged: regenerate it with build-loader.mjs");
  mkdirSync(webDir, { recursive: true });
  writeFileSync(join(webDir, "app.js"), loader.slice(0, at) + JSON.stringify(source) + loader.slice(at + MARK.length));
  copyFileSync(ENGINE, join(webDir, "quickjs.wasm"));
};

/**
 * A JavaScript bundle stored before the app runtime existed holds a compiled component (the app together with a
 * JS engine of its own), which nothing loads any more. Its source was kept beside it: package that source in
 * place, so the stored version can be installed again (going back to an earlier version, restoring from the
 * trash). Not a JavaScript bundle, or already packaged for the runtime: nothing happens.
 * @param bundleDir a version's folder in the registry (manifest.toml, src/, web/)
 * @returns whether the bundle was changed
 */
export const refreshOldJsBundle = (bundleDir: string): boolean => {
  const src = join(bundleDir, "src", "app.js");
  const web = join(bundleDir, "web");
  if (!existsSync(src) || !existsSync(join(web, "app.js")) || existsSync(join(web, "quickjs.wasm"))) return false;
  // What the old build put there: the component, its transpiled entry, its core modules and their typings.
  for (const name of readdirSync(web)) {
    if (name === "app.js" || name === "app.d.ts" || name === "interfaces" || /^app\.core\d*\.wasm$/.test(name))
      rmSync(join(web, name), { recursive: true, force: true });
  }
  rmSync(join(bundleDir, "app.wasm"), { force: true });
  packageJsApp(readFileSync(src, "utf8"), web);
  return true;
};
