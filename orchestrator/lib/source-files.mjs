// The orchestrator's own source files, for tests that check a rule across the code ("nobody builds a path by
// hand"). Walks the folders that hold code; skips data, dependencies, snapshots and the tests themselves.
import { readdirSync } from "node:fs";
import { dirname, join, relative } from "node:path";
import { fileURLToPath } from "node:url";

export const ORCHESTRATOR = join(dirname(fileURLToPath(import.meta.url)), "..");
const SKIP_DIRS = new Set(["tests", "node_modules", "registry", "workspace", "trash", "backups", "prompt-snapshots", "evals", "schemas"]);
const isTest = (name) => /(^|-)test(-all|-env)?\.mjs$/.test(name);

/** @returns {string[]} paths relative to the orchestrator folder, e.g. "server.mjs", "notify/notifications.ts" */
export const sourceFiles = (dir = ORCHESTRATOR) =>
  readdirSync(dir, { withFileTypes: true }).flatMap((e) => {
    if (e.isDirectory()) return e.name.startsWith(".") || SKIP_DIRS.has(e.name) ? [] : sourceFiles(join(dir, e.name));
    return /\.(mjs|ts)$/.test(e.name) && !isTest(e.name) ? [relative(ORCHESTRATOR, join(dir, e.name))] : [];
  });
