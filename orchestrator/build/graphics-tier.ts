// The graphics tier, on the orchestrator's side: an app that draws with WebGL from its own JavaScript.
//
// Every other app is a WebAssembly component, and what it can reach is what its imports allow. A graphics app
// is plain JavaScript run in a worker inside its sandboxed frame (host-web/js/graphics/): only the browser's
// sandbox stands around it. So it is given nothing worth taking: its own key-value storage, and no capability
// that reads the owner's data, the network, files or a model. This module is where that rule is written; the
// build, the install and the shell each apply it (docs/graphics-apps.md).

export const GRAPHICS_TIER = "graphics";

// The file a graphics app's module is installed as, and the add-ons it may import: one list, kept with the shell.
export { GRAPHICS_ENTRY, ADDONS as GRAPHICS_ADDONS } from "../../host-web/js/graphics/modules.js";

/** The capabilities a graphics app may hold. */
export const GRAPHICS_CAPS = ["storage"] as const;

/**
 * What a graphics app is installed with, whatever its manifest asked for.
 * @param caps the capabilities of the app's spec or manifest
 */
export const graphicsCaps = (caps: unknown): { storage?: "own" } =>
  caps && typeof caps === "object" && (caps as { storage?: unknown }).storage === "own" ? { storage: "own" } : {};

/**
 * The capabilities a graphics app asked for and may not have.
 * @param caps the capabilities of the app's spec or manifest
 * @returns their names, sorted
 */
export const refusedGraphicsCaps = (caps: unknown): string[] =>
  Object.entries(caps && typeof caps === "object" ? (caps as Record<string, unknown>) : {})
    .filter(([name, value]) => value !== undefined && value !== null && value !== false && !(name === "storage" && value === "own"))
    .map(([name]) => name)
    .sort();
