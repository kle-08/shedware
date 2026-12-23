// The tier a build agent writes in manifest.toml is checked before anything is built (build/graphics-build.ts
// kindChange). An agent told to make a "canvas game" wrote tier = "canvas"; no step looked at the tier until
// the test host refused the bundle, and the agent was then sent to fix its code for a fault it did not have.
// Run: node orchestrator/tests/manifest-tier-test.mjs
import "./test-env.mjs"; // FIRST: throwaway folders + the write guard
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { kindChange } from "../build/graphics-build.ts";
import { specFromRequest } from "../build/spec.ts";
import { canvasPrompt } from "../prompts/build/rust-other.ts";
import { roundFixPrompt } from "../prompts/build/rounds.ts";

let pass = 0,
  fail = 0;
const ok = (c, m) => {
  console.log((c ? "ok    " : "FAIL  ") + m);
  c ? pass++ : fail++;
};
const dir = mkdtempSync(join(tmpdir(), "pai-tier-"));
const withTier = (line) => {
  writeFileSync(join(dir, "manifest.toml"), `id = "x"\nversion = "0.1.0"\n${line}\n\n[capabilities]\nstorage = "own"\ncanvas = true\n`);
  return dir;
};
try {
  const game = specFromRequest({ kind: "create_app", text: "a ball game", surface: "canvas", name: "Ball" }, undefined);
  const view = specFromRequest({ kind: "create_app", text: "a list", surface: "view", name: "List" }, undefined);
  ok(game.tier === "cards" && game.canvas === true && view.tier === "view", "a canvas app's tier is cards; a view app's is view");
  ok(
    kindChange(game, withTier('tier = "cards"')) === null && kindChange(view, withTier('tier = "view"')) === null,
    "the tiers the OS knows are built",
  );
  const wrong = String(kindChange(game, withTier('tier = "canvas"')));
  ok(
    /tier = "canvas"/.test(wrong) && /tier = "cards"/.test(wrong) && /canvas = true/.test(wrong),
    'tier = "canvas" is refused before the build, and the agent is told the line to write',
  );
  ok(/tier = "view"/.test(String(kindChange(view, withTier('tier = "layout"')))), "another unknown tier on a view app names the view tier");
  ok(/no tier/.test(String(kindChange(view, withTier("")))), "a manifest with no tier is refused too");
  // An older app whose tier is cards with no canvas is still built when it is changed (its spec says view).
  ok(kindChange(view, withTier('tier = "cards"')) === null, "either known tier passes: this check does not pick between them");
  ok(/tier = "cards"/.test(canvasPrompt(game)), 'the agent making a game is told to leave tier = "cards"');
  ok(/manifest\.toml/.test(roundFixPrompt("x")), "a failed game round may be fixed in manifest.toml, not only in the code");
} finally {
  rmSync(dir, { recursive: true, force: true });
}
console.log(`\n${pass}/${pass + fail} checks passed`);
process.exit(fail ? 1 : 0);
