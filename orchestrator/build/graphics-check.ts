// What can be said about a graphics app's module without running it (docs/graphics-apps.md): it parses, it
// exports start, it imports only three.js and the listed add-ons, it is not huge, and it does not lean on
// things a worker does not have. The last list is help for the build agent, not a wall: the frame's policy
// and the worker are what keep an app in (host-web/js/graphics/).
import { buildSync } from "esbuild";
import { APP_MODULE, importsOf, resolveImport } from "../../host-web/js/graphics/modules.js";

/** The most a graphics app's module may weigh. Scenes are code, not assets; this is far above a large game. */
export const GRAPHICS_SOURCE_MAX = 400 * 1024;

/** Things page code reaches for that do not exist in the app's worker, and what to do instead. */
const NOT_IN_A_WORKER: [RegExp, string][] = [
  [
    /\bdocument\s*\.\s*(getElementById|querySelector(All)?|write)\b/,
    "there is no page to look elements up in: draw on the canvas given to start(canvas, env)",
  ],
  [/\b(innerHTML|insertAdjacentHTML)\b/, "there is no HTML over the scene: draw text and controls on the canvas"],
  [
    /\bnew\s+Image\s*\(/,
    "an Image element does not exist in a worker: for a drawing, list it in pictures.json and use await env.picture(name); else paint a texture on document.createElement('canvas')",
  ],
  [
    /\b(new\s+Audio\s*\(|AudioContext\b)/,
    "a worker has no audio of its own: describe the sound and the OS plays it, env.sound.play({ wave, freq, duration })",
  ],
  [/\blocalStorage\b|\bsessionStorage\b|\bindexedDB\b/, "keep state with env.storage.get(key) / env.storage.set(key, text)"],
  [/\b(alert|confirm|prompt)\s*\(/, "there are no dialogs: draw the message on the canvas"],
  [/\bfetch\s*\(|\bXMLHttpRequest\b|\bWebSocket\b|\bEventSource\b/, "a graphics app has no network: everything it shows is made in code"],
  [/\bOrbitControls\b/, "three.js's OrbitControls needs a page element: use the OS's, import { orbitControls } from \"shedware/orbit\""],
  [
    /\bTextureLoader\b|\bGLTFLoader\b|\bFontLoader\b/,
    'this needs a file to load, and a graphics app loads none: for a drawing, list it in pictures.json and use await env.picture(name) (CLAUDE.md, "Pictures the OS draws"); everything else is made in code',
  ],
];

/**
 * The problems of a graphics app's module, in words the build agent can act on. Empty when there are none.
 * @param src the text of src/app.mjs, or of the app's files joined into one module (build/graphics-source.ts)
 * @param files how many files that text was made from: more than one, and a problem may be in any of them
 */
export const graphicsSourceProblems = (src: string, files = 1): string[] => {
  const problems: string[] = [];
  const NAME = files > 1 ? "the app's code (src/app.mjs and the files it imports, joined)" : "src/app.mjs";
  if (typeof src !== "string" || !src.trim()) return ["src/app.mjs is empty"];
  if (Buffer.byteLength(src) > GRAPHICS_SOURCE_MAX) problems.push(`${NAME} is larger than ${GRAPHICS_SOURCE_MAX / 1024} KB`);

  // Parse it, and let the parser say what it imports and exports (every import left external).
  let imports: { path: string; kind: string }[] = [];
  let exported: string[] = [];
  try {
    const r = buildSync({
      stdin: { contents: src, loader: "js", sourcefile: "app.mjs" },
      bundle: true,
      write: false,
      format: "esm",
      platform: "neutral",
      metafile: true,
      logLevel: "silent",
      plugins: [],
      external: ["*"],
    });
    const out = Object.values(r.metafile.outputs)[0];
    imports = out?.imports || [];
    exported = out?.exports || [];
  } catch (e: any) {
    const first = e?.errors?.[0];
    const where = first?.location ? ` (line ${first.location.line})` : "";
    return [...problems, `${NAME} does not parse${where}: ${String(first?.text || e?.message || e).slice(0, 200)}`];
  }

  if (!exported.includes("start")) problems.push("src/app.mjs must export a function start(canvas, env)");
  if (imports.some((i) => i.kind === "dynamic-import"))
    problems.push("import() is not available: use import statements at the top of a file");
  const stated = imports.filter((i) => i.kind === "import-statement").map((i) => i.path);
  for (const spec of new Set(stated)) {
    try {
      resolveImport(APP_MODULE, spec);
    } catch (e: any) {
      problems.push(String(e?.message || e));
    }
  }
  // The shell finds imports with a pattern (it has no parser). It must see exactly what the parser sees, or a
  // module would be left out when the app is launched.
  const seen = new Set(importsOf(src));
  const missed = [...new Set(stated)].filter((s) => !seen.has(s));
  const extra = [...seen].filter((s) => !stated.includes(s));
  if (missed.length) problems.push(`write each import as its own statement at the start of a line: ${missed.join(", ")}`);
  if (extra.length) problems.push(`a line that looks like an import but is not one (in a string or a template?): ${extra.join(", ")}`);
  if (!stated.includes("three")) problems.push('a graphics app draws with three.js: import * as THREE from "three"');

  for (const [re, advice] of NOT_IN_A_WORKER) {
    const m = re.exec(src);
    if (m) problems.push(`"${m[0].replace(/\s+/g, " ").slice(0, 40)}": ${advice}`);
  }
  return problems;
};
