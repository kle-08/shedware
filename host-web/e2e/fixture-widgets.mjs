// The apps a throwaway box installs for itself. The widget apps it puts on its home board: two small view apps that paint their own opaque card,
// like most real widgets (sources in fixtures/widgets/*/src). A test box never borrows the apps installed on
// the machine it runs on — they differ per machine and are in their owner's language — so it installs these,
// signed with ITS OWN orchestrator's key, into ITS OWN web folder. Start the web server with
// PAI_WEB_DIR = ISO_ENV.PAI_WEB_DIR so the shell is served the box's apps and keys.
import { ISO_ENV } from "./iso.mjs";
import { fileURLToPath } from "node:url";
import { join } from "node:path";
import { cpSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";

const HERE = fileURLToPath(new URL(".", import.meta.url));

export const FIXTURE_WIDGETS = [
  { id: "gate-stat", title: "Unpaid", size: "small" },
  { id: "gate-list", title: "Today", size: "wide" },
];
// An app a test can press: a counter, an input that is echoed back — and a set of nodes a hostile app would
// emit (a script, inline handlers, a javascript: URL, an iframe…), which the shell's renderer must drop.
export const FIXTURE_APP = { id: "gate-play", title: "Gate Play" };
// The same kind of app written in JavaScript: a counter kept in storage and an amount of money. Installed only
// when a test asks for it ({ js: true }), so the tests that count the apps on the launcher are not disturbed.
export const FIXTURE_JS_APP = { id: "gate-js", title: "Gate JS" };
// A graphics app (js/graphics/): three.js in a worker. Installed only when a test asks for it ({ graphics: true }).
// It is installed asking for more than a graphics app may hold, so a test can see the rest is not granted.
export const FIXTURE_GFX_APP = {
  id: "gate-gfx",
  title: "Gate GFX",
  capabilities: { storage: "own", net: { hosts: ["example.com"] }, ai: { tier: "fast" } },
};
// …and one that takes what is dragged onto it from another app (it declares accepts = ["text"]).
export const FIXTURE_DROP_APP = { id: "gate-drop", title: "Gate Drop", capabilities: { accepts: ["text"] } };
// …and one with a media player (the `player` capability). Installed only when a test asks for it ({ player: true }).
export const FIXTURE_PLAYER_APP = { id: "gate-player", title: "Gate Player", capabilities: { player: true } };
// A working app that is slow: its first screen comes 6 s after it starts, and a press shows its result a second
// later (flow-run-test). Installed only when a test asks for it ({ slow: true }).
export const FIXTURE_SLOW_APP = { id: "gate-slow", title: "Gate Slow" };
// …and one that fails as it starts (the shell shows its error view): installed with it.
export const FIXTURE_CRASH_APP = { id: "gate-crash", title: "Gate Crash" };
// A field the app listens to at each keystroke and draws again (ime-input-test). Installed only when a test asks
// for it ({ type: true }).
export const FIXTURE_TYPE_APP = { id: "gate-type", title: "Gate Type" };

/**
 * Install the fixture apps into the box, signed with the box's own key (made here if no orchestrator made it).
 * @param {{js?: boolean, graphics?: boolean, slow?: boolean, player?: boolean, type?: boolean}} [opts] js: also install
 *   the two JavaScript fixture apps; graphics: the graphics app; slow: the slow JavaScript app and the one that
 *   fails as it starts; player: the app with a media player; type: the app with a field it listens to
 * @returns {Promise<typeof FIXTURE_WIDGETS>}
 * @throws {Error} when the install would land outside the box
 */
export const installFixtureWidgets = async ({ js = false, graphics = false, slow = false, player = false, type = false } = {}) => {
  // The apps folder has a variable of its own (PAI_WEB_APPS_DIR): without it an install goes into the
  // machine's apps folder.
  for (const [k, v] of Object.entries(ISO_ENV)) process.env[k] = v;
  process.env.PAI_WEB_APPS_DIR = join(ISO_ENV.PAI_WEB_DIR, "apps");
  const { WEB_APPS } = await import("../../orchestrator/build/env.ts");
  if (!WEB_APPS.startsWith(ISO_ENV.PAI_WEB_DIR)) throw new Error(`refusing to install outside the box: ${WEB_APPS}`);
  const { installToWeb } = await import("../../orchestrator/build/publish.ts");
  const { signAs, sha256sums, ensureKeys } = await import("../../orchestrator/security/keys.mjs");
  ensureKeys(); // the box's own keys: already there when its orchestrator has started, made here when none runs
  const { bundleFiles } = await import("../../orchestrator/build/bundle.ts");
  for (const w of FIXTURE_WIDGETS) {
    const dir = join(HERE, "fixtures", "widgets", w.id);
    const sums = sha256sums(bundleFiles(dir));
    installToWeb({ id: w.id, version: "0.1.0", nameEn: w.title, nameVi: w.title, widget: true, widgetSize: w.size }, dir, sums, {
      agent: signAs("agent", sums),
    });
  }
  // …and the app (a window, not a widget).
  const dir = join(HERE, "fixtures", "apps", FIXTURE_APP.id);
  const sums = sha256sums(bundleFiles(dir));
  installToWeb({ id: FIXTURE_APP.id, version: "0.1.0", nameEn: FIXTURE_APP.title, nameVi: FIXTURE_APP.title, view: true }, dir, sums, {
    agent: signAs("agent", sums),
  });
  if (js || slow || player || type) {
    // Packaged here the way a build packages a JavaScript app (orchestrator/runtime/js-engine), so the fixture
    // is always what the current runtime produces and no generated file is kept in the repository.
    const { packageJsApp } = await import("../../orchestrator/runtime/js-engine/package-app.ts");
    const apps = [
      ...(js ? [{ ...FIXTURE_JS_APP, capabilities: { storage: "own" } }, FIXTURE_DROP_APP] : []),
      ...(slow ? [FIXTURE_SLOW_APP, FIXTURE_CRASH_APP] : []),
      ...(player ? [FIXTURE_PLAYER_APP] : []),
      ...(type ? [FIXTURE_TYPE_APP] : []),
    ];
    for (const app of apps) {
      const src = join(HERE, "fixtures", "apps", app.id);
      const built = mkdtempSync(join(tmpdir(), "pai-fixture-js-"));
      try {
        cpSync(join(src, "manifest.toml"), join(built, "manifest.toml"));
        packageJsApp(readFileSync(join(src, "src", "app.js"), "utf8"), join(built, "web"));
        const jsSums = sha256sums(bundleFiles(built));
        installToWeb(
          { id: app.id, version: "0.1.0", nameEn: app.title, nameVi: app.title, view: true, capabilities: app.capabilities },
          built,
          jsSums,
          { agent: signAs("agent", jsSums) },
        );
      } finally {
        rmSync(built, { recursive: true, force: true });
      }
    }
  }
  if (graphics) {
    const gdir = join(HERE, "fixtures", "apps", FIXTURE_GFX_APP.id);
    const gsums = sha256sums(bundleFiles(gdir));
    installToWeb(
      {
        id: FIXTURE_GFX_APP.id,
        version: "0.1.0",
        nameEn: FIXTURE_GFX_APP.title,
        nameVi: FIXTURE_GFX_APP.title,
        capabilities: FIXTURE_GFX_APP.capabilities,
      },
      gdir,
      gsums,
      { agent: signAs("agent", gsums) },
    );
  }
  return FIXTURE_WIDGETS;
};
