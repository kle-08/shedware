// The build steps of a graphics app (docs/graphics-apps.md). It is not compiled: its one module is checked
// (build/graphics-check.ts), copied as the web folder, and run once in a browser (host-web/e2e/
// graphics-render.mjs). build/toolchain.ts calls these where it would compile, check imports, transpile and
// fuzz another kind of app; like a packaged JavaScript app, the build's "artifact" is a file whose name says
// what it is.
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { REPO } from "../config/paths.ts";
import { settings } from "../config/settings.ts";
import { readPlainFile } from "../lib/no-links.ts";
import { parseManifestCaps } from "../runtime/capabilities.mjs";
import { run } from "./env.ts";
import { graphicsSourceProblems } from "./graphics-check.ts";
import { GRAPHICS_SOURCE, joinGraphicsSource } from "./graphics-source.ts";
import { GRAPHICS_ENTRY, GRAPHICS_TIER, refusedGraphicsCaps } from "./graphics-tier.ts";

/** Where a graphics app's source is, in a worktree and in a stored version. */
export { GRAPHICS_SOURCE };
const RENDER_TOOL = join(REPO, "host-web", "e2e", "graphics-render.mjs");

/** Does this manifest text say the app is a graphics app? */
export const isGraphicsManifest = (toml: string): boolean => new RegExp(`^\\s*tier\\s*=\\s*"${GRAPHICS_TIER}"`, "m").test(toml);

/** The tiers of an app that is a component (every app but a graphics app). */
const COMPONENT_TIERS = ["cards", "view"];

/** The top-level `tier` of a worktree's manifest.toml, or "" when it has none or cannot be read. */
const manifestTier = (dir: string): string => {
  try {
    const top = readFileSync(join(dir, "manifest.toml"), "utf8").split(/^\s*\[/m)[0];
    return (top.match(/^\s*tier\s*=\s*"([^"]*)"/m) || [])[1] || "";
  } catch {
    return "";
  }
};

/** A graphics app's worktree, or stored version: its manifest.toml declares the tier. */
export const isGraphicsDir = (dir: string): boolean => {
  try {
    return isGraphicsManifest(readFileSync(join(dir, "manifest.toml"), "utf8"));
  } catch {
    return false;
  }
};

/**
 * Why this worktree must not be built as it is, or null: its manifest says another KIND of app than the build
 * was started for. The build agent may edit manifest.toml, and two things are decided from two places: what
 * the app may hold and who must sign it from the spec (bundle.ts capsOf), how it is built and installed from
 * the manifest's tier. An agent that changed the tier on a modify (graphics to view, with a network grant; or
 * view to graphics) got a build one side took for a graphics app and the other for a component: sensitive
 * capabilities installed under the agent's signature alone, or an app turned into one that runs its own code
 * without the owner being told. The kind of an app is set when it is created and never changes.
 *
 * A tier the OS does not know is refused here too, with the line to write. An agent told to make a "canvas
 * game" wrote tier = "canvas"; nothing looked at the tier until the test host refused the bundle, and the agent
 * was then told to fix its code for a fault it did not have.
 * @param spec the build's spec (its `runtime`, and the `tier` it was started for)
 * @param dir the worktree
 */
export const kindChange = (spec: { runtime?: string; tier?: string; canvas?: boolean }, dir: string): string | null => {
  const wanted = spec?.runtime === "graphics";
  if (isGraphicsDir(dir) === wanted) {
    if (wanted) return null;
    const tier = manifestTier(dir);
    if (COMPONENT_TIERS.includes(tier)) return null;
    const right = COMPONENT_TIERS.includes(String(spec?.tier)) ? String(spec.tier) : "view";
    return (
      `manifest.toml ${tier ? `says tier = "${tier}", which is not a tier` : "has no tier"}. Write the line tier = "${right}" in manifest.toml and change nothing else there.` +
      (spec?.canvas ? ` A canvas game is a "cards" app whose [capabilities] has canvas = true: "canvas" is a capability, not a tier.` : "")
    );
  }
  return wanted
    ? `manifest.toml no longer says tier = "${GRAPHICS_TIER}". This app is a graphics app and stays one: restore that line, keep the code in ${GRAPHICS_SOURCE}, and do not turn it into another kind of app.`
    : `manifest.toml says tier = "${GRAPHICS_TIER}", but this app is not a graphics app and cannot become one. Restore the tier it had and keep its code where it was.`;
};

/** Is this build artifact a graphics app's module (rather than a component or a packaged JavaScript app)? */
export const isGraphicsPackage = (artifact: unknown): boolean => String(artifact).endsWith(".mjs");

/** "Compile": check the module and set it aside as the build's artifact. Nothing of the app runs here. */
export const buildGraphicsWorktree = async (dir: string): Promise<{ ok: boolean; wasm: string; log: string }> => {
  const out = join(dir, ".graphics-package");
  const entry = join(out, GRAPHICS_ENTRY);
  // One file, or several joined into one module (build/graphics-source.ts). A link is refused, like any source
  // the OS reads. What is checked below is the joined text, so no file of the app stays out of a check.
  const joined = await joinGraphicsSource(dir);
  if (!joined.ok)
    return {
      ok: false,
      wasm: entry,
      log: /missing|plain file/.test(joined.log) ? `${GRAPHICS_SOURCE} is missing or is a link` : joined.log,
    };
  const src = joined.source;
  const problems = graphicsSourceProblems(src, joined.files.length);
  if (problems.length) return { ok: false, wasm: entry, log: problems.map((p) => "- " + p).join("\n") };
  rmSync(out, { recursive: true, force: true });
  mkdirSync(out, { recursive: true });
  // Written from the text that was checked, so what is installed is what was looked at.
  writeFileSync(entry, src);
  return { ok: true, wasm: entry, log: "" };
};

/** "Imports ⊆ capabilities": a graphics app may hold its own storage and nothing else. */
export const verifyGraphicsCaps = (caps: unknown): { ok: boolean; violations: string[]; imports: string[] } => {
  const violations = refusedGraphicsCaps(caps);
  return { ok: violations.length === 0, violations, imports: [] };
};

/** "Transpile": the module is the web folder. */
export const graphicsWebFolder = (artifact: string, outDir: string): { ok: boolean; log: string } => {
  rmSync(outDir, { recursive: true, force: true });
  mkdirSync(outDir, { recursive: true });
  writeFileSync(join(outDir, GRAPHICS_ENTRY), readFileSync(artifact));
  return { ok: true, log: "" };
};

export type RenderReport = {
  ran: boolean;
  launched?: boolean;
  /** Seconds the check waited for the app to start. */
  waited?: number;
  /** The worker's event loop was free while the app had not started (its own regular report arrived). */
  alive?: boolean;
  errors?: string[];
  /** The page stopped the app because it answered nothing (code app_hung, host.js). */
  hung?: boolean;
  /** The app failed to start by itself (a launch error that was not a stop). */
  threw?: boolean;
  logs?: string[];
  fps?: number[];
  colours?: number;
  blank?: boolean;
  /** What drew: the name of the WebGL renderer, and whether it is a graphics card (not software). */
  renderer?: string;
  gpu?: boolean;
  error?: string;
};

/** What a run in the browser showed, in words for the build agent. Empty when the app started and drew. */
export const renderProblem = (r: RenderReport): string => {
  if (!r.ran) return "";
  const lines: string[] = [];
  const errors = r.errors || [];
  if (!r.launched) {
    const after = r.waited ? ` after ${r.waited} seconds` : "";
    if (r.hung)
      // The page ended the worker: it was in one long piece of work and answered nothing.
      lines.push(
        `The app did not start: start(canvas, env) was still running${after} and the app answered nothing in that time, so it was stopped. ` +
          "Something at the start runs too long in one go: a loop that does not end, a huge world built at once, thousands of physics steps to settle a pile. " +
          "Do that work in pieces across frames, inside the render loop.",
      );
    else if (!errors.length)
      lines.push(
        r.alive
          ? `The app did not start: start(canvas, env) had not returned${after}, and nothing was running in that time. It is waiting for something that does not come: ` +
              "an await on a frame, a timer, an event or a promise nothing resolves. start must set the scene up, begin the render loop and return. " +
              "The only thing to await in it is RAPIER.init()."
          : `The app did not start: start(canvas, env) had not returned${after}, and the app was busy the whole time. ` +
              "Something at the start runs too long in one go. Do that work in pieces across frames, inside the render loop.",
      );
    else lines.push("The app did not start.");
    if (!r.threw)
      lines.push(
        (r.gpu
          ? ""
          : "This check has no graphics card: one frame can take a second here, so anything that waits for frames takes that long. ") +
          'To see how far start got, put console.log("…") lines in it: what the app logs comes back here.',
      );
  }
  for (const e of errors) lines.push(e);
  if (r.launched && r.blank) lines.push("The app started, but the whole window is one flat colour: nothing is drawn.");
  if (lines.length) lines.push((r.logs || []).length ? "What it logged: " + (r.logs || []).slice(0, 8).join(" | ") : "It logged nothing.");
  return lines.join("\n");
};

/**
 * "Fuzz": run the app once in a browser and see that it starts and draws. Same report shape as the other
 * tiers' pre-install check. When the check itself cannot run (no browser on this machine), the app is NOT
 * failed for it: the reason is logged and reported as `unchecked`.
 * @param bundleDir the assembled version folder (its web/ holds the module)
 * @param render replaceable for a test
 */
export const fuzzGraphicsPackage = async (
  bundleDir: string,
  render: (webDir: string) => Promise<RenderReport> = renderInBrowser,
): Promise<{ ok: boolean; faults: string[]; bad: string[]; log?: string; unchecked?: string }> => {
  // The grants are checked here once more, on the manifest that will be signed.
  let caps: unknown = {};
  try {
    caps = parseManifestCaps(readFileSync(join(bundleDir, "manifest.toml"), "utf8"));
  } catch {
    /* no manifest beside the bundle: nothing is granted */
  }
  const refused = refusedGraphicsCaps(caps);
  if (refused.length)
    return { ok: false, faults: ["missing_import"], bad: ["missing_import"], log: `a graphics app may not hold: ${refused.join(", ")}` };
  const r = await render(join(bundleDir, "web"));
  if (!r.ran) return { ok: true, faults: [], bad: [], unchecked: String(r.error || "the browser check did not run").slice(0, 300) };
  const why = renderProblem(r);
  if (!why) return { ok: true, faults: [], bad: [] };
  const fault = r.launched ? "schema_error" : "instantiation_error";
  return { ok: false, faults: [fault], bad: [fault], log: why.slice(0, 2000) };
};

/** Run the app in headless Chrome through the shell's own launcher (host-web/e2e/graphics-render.mjs). */
export const renderInBrowser = async (webDir: string): Promise<RenderReport> => {
  if (!existsSync(RENDER_TOOL)) return { ran: false, error: "the render tool is not installed" };
  // The tool uses the machine's graphics card when it has one, unless the setting says not to.
  const noCard = settings.raw("PAI_GRAPHICS_CHECK_GPU") === "off" ? { PAI_GRAPHICS_CHECK_GPU: "off" } : {};
  const r: any = await run(process.execPath, [RENDER_TOOL, webDir, "5"], REPO, noCard);
  try {
    const line =
      String(r.stdout || "")
        .trim()
        .split("\n")
        .pop() || "";
    return JSON.parse(line) as RenderReport;
  } catch {
    return { ran: false, error: String(r.stderr || r.stdout || "no report").slice(-300) };
  }
};
