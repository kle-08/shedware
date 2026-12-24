// Which modules a graphics app may import, and how the shell gathers them.
//
// A graphics app is one JavaScript module that imports three.js. Its frame has no network (connect-src
// 'none'), so the shell reads every module and hands the texts to the frame, which links them (graphics/
// worker.js). What may be imported is a fixed list: `three` and the add-ons named here, from the copy the
// shell ships under vendor/three (tools/vendor-three.mjs writes it from this same list).

/** The three.js add-ons an app may import, as `three/addons/<path>`. Their own imports come along. */
export const ADDONS = [
  "postprocessing/EffectComposer.js",
  "postprocessing/RenderPass.js",
  "postprocessing/ShaderPass.js",
  "postprocessing/UnrealBloomPass.js",
  "postprocessing/OutputPass.js",
  "postprocessing/GTAOPass.js", // contact shadows: the dark where two surfaces meet
  "postprocessing/FXAAPass.js", // smooth edges after other passes
  "environments/RoomEnvironment.js", // a lit room to reflect, for metal and glass
  "math/SimplexNoise.js",
  "math/ImprovedNoise.js",
  "utils/BufferGeometryUtils.js",
  "geometries/RoundedBoxGeometry.js",
  "objects/Sky.js",
];

/**
 * The version of three.js under vendor/three (its VERSION file says the same; tools/vendor-three.mjs checks).
 * It goes into the address each file is fetched by, so that the service worker can keep the files for good
 * and still fetch new ones after an update.
 */
export const THREE_VERSION = "0.180.0";
/**
 * Modules of the OS's own that an app may import, by name, and the file of js/graphics/ each one is. They run
 * in the worker as part of the app. A module here is gathered under the name OS_PREFIX + file.
 */
export const OS_MODULES = { "shedware/orbit": "orbit.js" };
export const OS_PREFIX = "@os/";
/** Where the modules sit inside vendor/three (the layout of the three.js package). */
export const THREE_ENTRY = "build/three.module.min.js";
export const ADDON_DIR = "examples/jsm/";
/** The file a graphics app's module is installed as, beside its manifest. */
export const GRAPHICS_ENTRY = "app.mjs";
/** The name the app's own module travels under. */
export const APP_MODULE = "app";

/**
 * The specifiers a module imports. Only statements that start a line or follow a `;` or `}`: an add-on's doc
 * comment carries usage examples (` * import … from 'three/addons/…'`), which are not imports.
 * @param {string} src
 * @returns {string[]}
 */
export const importsOf = (src) => {
  const out = new Set();
  // `import "x"`, `import … from "x"`, `export … from "x"`. An `export const a = "text"` has no `from`.
  const re = /(?:^|[;}\n])\s*(?:import\s*(?:[^'"`;()=]*?\bfrom\s*)?|export\b[^'"`;()=]*?\bfrom\s*)(["'])([^"'\n]+)\1/g;
  for (const m of String(src).matchAll(re)) out.add(m[2]);
  return [...out];
};

/**
 * The module a specifier names, or a refusal.
 * @param {string} from the importing module: APP_MODULE, or a path inside vendor/three
 * @param {string} spec
 * @returns {string} a path inside vendor/three, or OS_PREFIX + a file of js/graphics/
 * @throws {Error} when the import is not allowed
 */
export const resolveImport = (from, spec) => {
  if (spec === "three") return THREE_ENTRY;
  if (from === APP_MODULE && Object.hasOwn(OS_MODULES, spec)) return OS_PREFIX + OS_MODULES[spec];
  if (spec.startsWith("three/addons/")) {
    const path = spec.slice("three/addons/".length);
    if (from === APP_MODULE && !ADDONS.includes(path)) throw new Error(`a graphics app may not import "${spec}"`);
    return ADDON_DIR + path;
  }
  // A relative import is how three.js's own files find each other. An app is one file and has none.
  if (from !== APP_MODULE && spec.startsWith(".")) {
    const path = new URL(spec, "http://x/" + from).pathname.slice(1);
    if (path.startsWith("build/") || path.startsWith(ADDON_DIR)) return path;
  }
  throw new Error(`a graphics app may not import "${spec}"`);
};

/**
 * Every module an app needs, with what each one imports.
 * @param {string} appSource the app's module
 * @param {(path: string) => Promise<string>} readVendor reads one module by the path resolveImport gave: a file of vendor/three, or OS_PREFIX + a file of js/graphics/
 * @returns {Promise<{modules: Record<string, string>, deps: Record<string, [string, string][]>, entry: string}>}
 * @throws {Error} when the app, or a module it reaches, imports something that is not allowed
 */
export const collectModules = async (appSource, readVendor) => {
  /** @type {Record<string, string>} */
  const modules = { [APP_MODULE]: String(appSource) };
  /** @type {Record<string, [string, string][]>} */
  const deps = {};
  const visit = async (name) => {
    deps[name] = importsOf(modules[name]).map((spec) => [spec, resolveImport(name, spec)]);
    for (const [, path] of deps[name]) {
      if (path in modules) continue;
      modules[path] = ""; // claimed, so a cycle does not read it twice
      modules[path] = await readVendor(path);
      await visit(path);
    }
  };
  await visit(APP_MODULE);
  return { modules, deps, entry: APP_MODULE };
};
