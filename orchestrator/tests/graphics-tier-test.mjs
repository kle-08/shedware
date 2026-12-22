// The graphics tier on the orchestrator's side (build/graphics-tier.ts): what such an app may hold, and that
// an install gives it nothing more.   node orchestrator/tests/graphics-tier-test.mjs
import "./test-env.mjs"; // FIRST: throwaway folders + the write guard
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const { GRAPHICS_TIER, GRAPHICS_ENTRY, GRAPHICS_ADDONS, graphicsCaps, refusedGraphicsCaps } = await import("../build/graphics-tier.ts");
const { installToWeb } = await import("../build/publish.ts");
const { WEB_APPS } = await import("../build/env.ts");
const { bundleFiles } = await import("../build/bundle.ts");
const { sha256sums, signAs, ensureKeys } = await import("../security/keys.mjs");

let pass = 0,
  fail = 0;
const ok = (c, m, extra = "") => {
  console.log(`${c ? "ok  " : "FAIL"}  ${m}${c || !extra ? "" : "  — " + extra}`);
  c ? pass++ : fail++;
};

ok(
  GRAPHICS_TIER === "graphics" && GRAPHICS_ENTRY === "app.mjs" && GRAPHICS_ADDONS.length > 0,
  "the tier's name, entry file and add-on list are the shell's",
);
ok(JSON.stringify(graphicsCaps({ storage: "own" })) === '{"storage":"own"}', "a graphics app may hold its own storage");
ok(
  JSON.stringify(
    graphicsCaps({ storage: "own", net: { hosts: ["a.com"] }, data: { read: ["note"] }, ai: { tier: "fast" }, files: true, notify: true }),
  ) === '{"storage":"own"}',
  "…and nothing else of what it asks for",
);
ok(
  JSON.stringify(graphicsCaps({ storage: "all" })) === "{}" && JSON.stringify(graphicsCaps(null)) === "{}",
  'a storage value that is not "own", or no capabilities, gives none',
);
ok(
  refusedGraphicsCaps({ storage: "own", net: {}, data: {}, notify: true, files: false }).join() === "data,net,notify",
  "the capabilities it may not have are named",
  refusedGraphicsCaps({ storage: "own", net: {}, data: {}, notify: true, files: false }).join(),
);
ok(
  refusedGraphicsCaps({ storage: "own" }).length === 0 && refusedGraphicsCaps(undefined).length === 0,
  "none to name when it asks for storage only, or for nothing",
);

// An install: the manifest the shell is served.
ensureKeys();
const dir = mkdtempSync(join(tmpdir(), "pai-gfx-tier-"));
const install = (id, tier, spec) => {
  const b = join(dir, id);
  mkdirSync(join(b, "web"), { recursive: true });
  writeFileSync(join(b, "manifest.toml"), `id = "${id}"\ntier = "${tier}"\n`);
  writeFileSync(join(b, "web", GRAPHICS_ENTRY), "export const start = () => {};\n");
  const sums = sha256sums(bundleFiles(b));
  installToWeb({ id, version: "0.1.0", nameEn: id, nameVi: id, ...spec }, b, sums, { agent: signAs("agent", sums) });
  return JSON.parse(readFileSync(join(WEB_APPS, id, "manifest.json"), "utf8"));
};
try {
  const g = install("gfx-one", "graphics", {
    widget: true,
    capabilities: { storage: "own", net: { hosts: ["a.com"] }, data: { read: ["note"] } },
  });
  ok(g.tier === "graphics", "an installed graphics app is marked as one", g.tier);
  ok(JSON.stringify(g.capabilities) === '{"storage":"own"}', "it is installed with its own storage only", JSON.stringify(g.capabilities));
  ok(g.widget === false, "it is not installed as a home tile, even when the request said so");
  const bare = install("gfx-two", "graphics", { capabilities: { net: { hosts: ["a.com"] } } });
  ok(JSON.stringify(bare.capabilities) === "{}", "one that did not ask for storage holds nothing", JSON.stringify(bare.capabilities));
  // The same request for a plain app keeps what it asked for: the cut is the tier's, not a change for every app.
  const v = install("view-one", "view", { capabilities: { storage: "own", net: { hosts: ["a.com"] } } });
  ok(
    v.tier === "view" && !!v.capabilities.net,
    "a view app installed with the same request keeps its network grant",
    JSON.stringify(v.capabilities),
  );
} finally {
  rmSync(dir, { recursive: true, force: true });
}
console.log(`\n${pass}/${pass + fail} checks passed`);
process.exit(fail ? 1 : 0);

// Throwaway: shows that the tests check goes red and blocks a merge. Never merge.
process.exit(1);
