// The mock builder: fills a template deterministically instead of running an agent. Used by tests and by an
// orchestrator started without AGENT=1.
// Moved out of builder.mjs verbatim (AUDIT.md Phase 4).
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { tr } from "../build/builder-messages.ts";

export const rustString = (s: any) => s.replace(/\\/g, "\\\\").replace(/"/g, '\\"');

/**
 * Write app source + manifest into the worktree from the no_std template.
 * @param {Object} spec
 * @param {string} worktree
 * @param {string} repoRoot
 */
export const mockBuilder = (spec: any, worktree: any, repoRoot: any) => {
  if (spec.tier === "view") return mockViewBuilder(spec, worktree, repoRoot);
  const templateLib = join(repoRoot, "template", "app-template", "src", "lib.rs");
  let src = readFileSync(templateLib, "utf8");

  src = src.replace(/const TITLE: &str = "[^"]*";/, `const TITLE: &str = "${rustString(spec.title)}";`);
  src = src.replace(/const QUANTITY: bool = (true|false);/, `const QUANTITY: bool = ${spec.quantity};`);
  src = src.replace(/const BUGGY: bool = (true|false);/, `const BUGGY: bool = ${spec.buggy === true};`);

  if (spec.notify) {
    src = src.replace("use bindings::pai::os::{log, storage, ui};", "use bindings::pai::os::{log, notify, storage, ui};");
    src = src.replace(
      "// NOTIFY_HOOK",
      `let _ = notify::post("${rustString(tr("mock.itemAdded", undefined, spec.lang))}", "${rustString(tr("mock.listUpdated", undefined, spec.lang))}", None);`,
    );
  }

  writeFileSync(join(worktree, "src", "lib.rs"), src);

  const manifest = [
    `id = "${spec.id}"`,
    `name = { en = "${spec.nameEn}", vi = "${spec.nameVi}" }`,
    `version = "${spec.version}"`,
    `tier = "cards"`,
    ``,
    `[capabilities]`,
    `storage = "own"`,
    `notify = ${spec.notify}`,
    ``,
  ].join("\n");
  writeFileSync(join(worktree, "manifest.toml"), manifest);
};

// Deterministic view-tier builder: seed the neutral view starter, set the title,
// wire notify when requested, and write a tier="view" manifest.
export const mockViewBuilder = (spec: any, worktree: any, repoRoot: any) => {
  const templateLib = join(repoRoot, "template", "view-template", "src", "lib.rs");
  let src = readFileSync(templateLib, "utf8");
  src = src.replace(/const TITLE: &str = "[^"]*";/, `const TITLE: &str = "${rustString(spec.title)}";`);
  if (spec.notify) {
    src = src.replace("use bindings::pai::os::{log, storage, view};", "use bindings::pai::os::{log, notify, storage, view};");
    src = src.replace(
      "// NOTIFY_HOOK",
      `let _ = notify::post("${rustString(tr("mock.entryAdded", undefined, spec.lang))}", "${rustString(tr("mock.listUpdated", undefined, spec.lang))}", None);`,
    );
  }
  writeFileSync(join(worktree, "src", "lib.rs"), src);
  const manifest = [
    `id = "${spec.id}"`,
    `name = { en = "${spec.nameEn}", vi = "${spec.nameVi}" }`,
    `version = "${spec.version}"`,
    `tier = "view"`,
    ``,
    `[capabilities]`,
    `storage = "own"`,
    `notify = ${spec.notify}`,
    ``,
  ].join("\n");
  writeFileSync(join(worktree, "manifest.toml"), manifest);
};
