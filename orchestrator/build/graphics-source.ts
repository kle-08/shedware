// A graphics app's source: one file, or several (issue #113).
//
// The entry is always src/app.mjs, which exports start(canvas, env). An app may keep the rest of its code in
// other .mjs files under src/ and import them by relative path. What is installed stays ONE module: the build
// joins the files (build/js-source.ts, the same join a view app has), and the checks of a graphics app
// (build/graphics-check.ts) look at that joined text, so no file of the app can stay out of a check and the
// shell loads one app.mjs as it always did. three.js, its listed add-ons and the listed libraries stay imports:
// exactly what the shell would resolve for the app (host-web/js/graphics/modules.js).
import { join } from "node:path";
import { APP_MODULE, GRAPHICS_ENTRY, resolveImport } from "../../host-web/js/graphics/modules.js";
import { joinSource, sourceFilesOf, sourceTextOf, type SourceKind } from "./js-source.ts";

/** Where a graphics app's entry is, inside its folder. */
export const GRAPHICS_SOURCE = join("src", GRAPHICS_ENTRY);

const GRAPHICS_KIND: SourceKind = {
  entry: GRAPHICS_SOURCE,
  ext: ".mjs",
  external: (spec) => {
    if (spec.startsWith(".")) return false; // a file of the app's own
    try {
      resolveImport(APP_MODULE, spec);
      return true;
    } catch {
      return false;
    }
  },
  mayImport: `only three.js ("three"), the add-ons and libraries CLAUDE.md lists, and its own files under src/ by relative path ('./name.mjs')`,
};

/** The .mjs files of a graphics app's source, as paths relative to its folder, the entry first. */
export const graphicsSourceFiles = (dir: string): string[] => sourceFilesOf(dir, GRAPHICS_KIND);
/** All of a graphics app's source as one text, each file under a line that names it. */
export const graphicsSourceText = (dir: string): string => sourceTextOf(dir, GRAPHICS_KIND);
/**
 * The app's code as the one module that is checked and installed. An app whose src/app.mjs imports none of its
 * own files is returned as it is, byte for byte.
 * @param dir the app's folder (it holds src/app.mjs)
 */
export const joinGraphicsSource = (dir: string) => joinSource(dir, GRAPHICS_KIND);
