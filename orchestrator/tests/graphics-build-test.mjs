// Building a graphics app (docs/graphics-apps.md), with a stand-in for the build agent: the spec, the worktree,
// the checks that replace compile / import check / fuzz, the bundle, and what a later change starts from.
// The run-in-a-browser check is real, so this needs Chrome.   node orchestrator/tests/graphics-build-test.mjs
import { cleanupTestDirs } from "./test-env.mjs"; // FIRST: redirect build outputs to temp
import { ensureKeys } from "../security/keys.mjs";
import { specFromRequest, specFromReport } from "../build/builder.mjs";
import { buildVerify, latestSource } from "../build/pipeline.mjs";
import { appRuntime, createWorktree } from "../build/worktree.ts";
import { capsOf, sourceFileOf, appSourceText } from "../build/bundle.ts";
import { fuzzGraphicsPackage, kindChange, renderProblem } from "../build/graphics-build.ts";
import { iconPart } from "../prompts/build/blocks.ts";
import { graphicsSourceProblems } from "../build/graphics-check.ts";
import { fixToolsFor, selfTestFor } from "../build/agent-runner.ts";
import { graphicsAuthoringPrompt } from "../prompts/build/graphics.ts";
import { existsSync, mkdirSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { commitBuild } from "../build/app-repo.mjs";
import { join } from "node:path";

let pass = 0,
  fail = 0;
const check = (m, c, extra = "") => {
  console.log(`${c ? "ok  " : "FAIL"}  ${m}${c || !extra ? "" : "  — " + extra}`);
  c ? pass++ : fail++;
};
ensureKeys();
process.env.PAI_NOOP_GUARD = "off"; // the first build below leaves the template as it is

try {
  // --- the spec ---
  const spec = specFromRequest({ kind: "create_app", surface: "graphics", text: "a 3D maze game", name: "Maze" }, undefined);
  check(
    "a request for a graphics app becomes a graphics spec",
    spec.tier === "graphics" &&
      spec.runtime === "graphics" &&
      spec.template === "graphics-template" &&
      !spec.view &&
      !spec.canvas &&
      !spec.widget,
    JSON.stringify({ tier: spec.tier, runtime: spec.runtime, template: spec.template }),
  );
  check(
    "…asking for its own storage and nothing else",
    JSON.stringify(spec.capabilities) === '{"storage":"own"}',
    JSON.stringify(spec.capabilities),
  );
  check(
    "…and stored as a graphics app with that grant",
    JSON.stringify(capsOf(spec)) === '{"storage":"own","runtime":"graphics"}',
    JSON.stringify(capsOf(spec)),
  );
  check("a fix prompt names its file", sourceFileOf(spec) === "src/app.mjs");
  check("a fix round gets the tools of a JavaScript app, not a compiler", fixToolsFor(spec) === "Read,Write,Edit,Bash(node:*)");
  check(
    "its prompts end with the check command, not the self-test of a component",
    /graphics-try\.mjs/.test(selfTestFor(spec)) && !/agent-try/.test(selfTestFor(spec)),
  );
  const prompt = graphicsAuthoringPrompt(spec);
  check(
    "the build prompt carries the request and names the file",
    prompt.includes("a 3D maze game") && prompt.includes("src/app.mjs") && prompt.includes('tier = "graphics"'),
  );
  const view = specFromRequest({ kind: "create_app", surface: "view", text: "a list", name: "List" }, undefined);
  check("another surface is not touched", view.tier === "view" && view.runtime !== "graphics" && "notify" in view.capabilities);

  // --- a build that passes ---
  const asIs = () => {};
  const built = await buildVerify(spec, asIs, { maxRounds: 1 });
  check("the template builds: checked, run in a browser, assembled", built.ok === true, String(built.error || "").slice(0, 300));
  if (built.ok) {
    const web = readdirSync(join(built.bundleDir, "web")).sort();
    check("its web folder is the one module", web.join() === "app.mjs", web.join());
    check("there is no component", !existsSync(join(built.bundleDir, "app.wasm")));
    check(
      "its source is kept beside it for the next change",
      existsSync(join(built.bundleDir, "src", "app.mjs")) && appSourceText(built.bundleDir).includes("export const start"),
    );
    check(
      "what is installed is the text that was checked",
      readFileSync(join(built.bundleDir, "web", "app.mjs"), "utf8") === readFileSync(join(built.bundleDir, "src", "app.mjs"), "utf8"),
    );
    // What a later change starts from.
    const prev = { caps: JSON.stringify(capsOf(spec)), version: spec.version, bundle_dir: built.bundleDir, name: "Maze" };
    check("the app is recognised as a graphics app from its stored version", appRuntime(spec.id, prev) === "graphics");
    const seed = latestSource(spec.id, prev);
    check("its source is found for a change", seed.endsWith(join("src", "app.mjs")), seed);
    const mod = specFromRequest({ kind: "modify_app", app_id: spec.id, text: "make the walls blue" }, prev);
    check(
      "a change to it is built as a graphics app again",
      mod.runtime === "graphics" && mod.template === "graphics-template" && mod.tier === "graphics",
    );
    const sneaky = specFromRequest(
      { kind: "modify_app", app_id: spec.id, text: "make it a widget", surface: "widget", prevWidget: true },
      prev,
    );
    check("…whatever surface the change names", sneaky.runtime === "graphics" && sneaky.widget === false);
    const heal = specFromReport({ app_id: spec.id, error: "TypeError: x is undefined" }, prev);
    check(
      "a repair after an error is a graphics build too, not a rewrite in another language",
      heal.runtime === "graphics" && heal.template === "graphics-template",
    );
    const wt = createWorktree({ ...mod, seedSrc: seed });
    check(
      "the worktree of a change holds the app's own module, and no Rust or JS-app source",
      readFileSync(join(wt, "src", "app.mjs"), "utf8") === readFileSync(seed, "utf8") &&
        !existsSync(join(wt, "src", "lib.rs")) &&
        !existsSync(join(wt, "src", "app.js")) &&
        !existsSync(join(wt, "Cargo.toml")),
    );
    check("…with the tier's own instructions for the agent", /graphics app/.test(readFileSync(join(wt, "CLAUDE.md"), "utf8")));
    check("an app with no list of pictures gets none in the worktree of a change", !existsSync(join(wt, "pictures.json")));
    rmSync(wt, { recursive: true, force: true });
    // The list of pictures the OS made for the app comes along with a change: the agent is told to leave its
    // entries and only add, and without the list it wrote a new one that no longer named the app's pictures.
    const list = '{"style":"flat","pictures":[{"name":"hero","shows":"a hero","frames":1}]}';
    writeFileSync(join(built.bundleDir, "pictures.json"), list);
    const wt2 = createWorktree({ ...mod, seedSrc: seed });
    check(
      "the worktree of a change holds the app's list of pictures as it was",
      existsSync(join(wt2, "pictures.json")) && readFileSync(join(wt2, "pictures.json"), "utf8") === list,
    );
    rmSync(wt2, { recursive: true, force: true });
    rmSync(join(built.bundleDir, "pictures.json"), { force: true });
  }

  // --- builds that must be refused. Each stand-in agent writes what a real one might. ---
  const tryBuild = async (name, write) => {
    const s = specFromRequest({ kind: "create_app", surface: "graphics", text: name, name }, undefined);
    return buildVerify(s, (_spec, worktree) => write(worktree), { maxRounds: 1 });
  };

  // --- an app written in several files (issue #113): joined into the one module, which is what runs ---
  {
    const manySpec = specFromRequest({ kind: "create_app", surface: "graphics", text: "several files", name: "several-files" }, undefined);
    const many = await buildVerify(
      manySpec,
      (_spec, worktree) => {
        // The starter, with a part of it kept in two other files: a constant, and a function that uses three.js.
        const starter = readFileSync(join(worktree, "src", "app.mjs"), "utf8");
        mkdirSync(join(worktree, "src", "parts"), { recursive: true });
        writeFileSync(join(worktree, "src", "parts", "tint.mjs"), `export const TINT = "#3a7bd5"; // màu nền\n`);
        writeFileSync(
          join(worktree, "src", "marker.mjs"),
          `import * as THREE from "three";\nimport { TINT } from "./parts/tint.mjs";\nexport const marker = () => new THREE.Color(TINT);\n`,
        );
        writeFileSync(
          join(worktree, "src", "app.mjs"),
          `import { marker } from "./marker.mjs";\n${starter}\nexport const severalFilesMarker = marker();\n`,
        );
      },
      { maxRounds: 1 },
    );
    check(
      "an app in several files builds: joined, checked, run in a browser, assembled",
      many.ok === true,
      String(many.error || "").slice(0, 400),
    );
    if (many.ok) {
      const web = readdirSync(join(many.bundleDir, "web")).sort();
      const installed = readFileSync(join(many.bundleDir, "web", "app.mjs"), "utf8");
      check("its web folder is still the one module", web.join() === "app.mjs", web.join());
      check(
        "…which holds the code of every file and imports none of them",
        installed.includes("#3a7bd5") && installed.includes("severalFilesMarker") && !/from\s*["']\.\//.test(installed),
      );
      check(
        "every source file is kept beside it for the next change",
        ["app.mjs", "marker.mjs", join("parts", "tint.mjs")].every((f) => existsSync(join(many.bundleDir, "src", f))),
      );
      const prev = { caps: JSON.stringify(capsOf(manySpec)), version: manySpec.version, bundle_dir: many.bundleDir, name: "several-files" };
      const seed = latestSource(manySpec.id, prev);
      const mod = specFromRequest({ kind: "modify_app", app_id: manySpec.id, text: "make it green" }, prev);
      const wt = createWorktree({ ...mod, seedSrc: seed });
      check(
        "the worktree of a change holds every file of the app",
        readFileSync(join(wt, "src", "marker.mjs"), "utf8").includes("TINT") &&
          readFileSync(join(wt, "src", "parts", "tint.mjs"), "utf8").includes("#3a7bd5") &&
          readFileSync(join(wt, "src", "app.mjs"), "utf8").includes("./marker.mjs"),
      );
      rmSync(wt, { recursive: true, force: true });
      const kept = commitBuild({ id: manySpec.id, bundleDir: many.bundleDir, version: manySpec.version, message: "several files" });
      const repo = join(many.bundleDir, "..", "repo");
      check(
        "the app's history keeps every file",
        kept.ok === true && existsSync(join(repo, "src", "marker.mjs")) && existsSync(join(repo, "src", "parts", "tint.mjs")),
        JSON.stringify(kept),
      );
      const modPrompt = graphicsAuthoringPrompt({ ...mod, brief: "make it green" });
      check(
        "a change is told how to add a file, and not to move working code",
        /graphics-new-file\.mjs src\/<name>\.mjs/.test(modPrompt) && /Do NOT move existing code/.test(modPrompt),
      );
    }
  }
  const src = (body, imports = 'import * as THREE from "three";') => `${imports}\nexport const start = (canvas, env) => {\n${body}\n};\n`;
  const scene = `const r = new THREE.WebGLRenderer({ canvas }); r.setSize(env.width, env.height, false); const s = new THREE.Scene(); s.background = new THREE.Color(0x224466);
  const c = new THREE.PerspectiveCamera(50, env.width / env.height, 0.1, 10); c.position.z = 3; s.add(new THREE.Mesh(new THREE.BoxGeometry(1, 1, 1), new THREE.MeshBasicMaterial({ color: 0xffaa00 }))); r.setAnimationLoop(() => r.render(s, c));`;

  const good = await tryBuild("good", (w) => writeFileSync(join(w, "src", "app.mjs"), src(scene)));
  check("a small scene written by the agent builds", good.ok === true, String(good.error || "").slice(0, 300));

  const net = await tryBuild("wants-net", (w) => {
    writeFileSync(join(w, "src", "app.mjs"), src(scene));
    writeFileSync(
      join(w, "manifest.toml"),
      readFileSync(join(w, "manifest.toml"), "utf8") + '\n[capabilities.net]\nhosts = ["example.com"]\n',
    );
  });
  check(
    "an app whose manifest asks for the network is refused",
    net.ok === false && /net/.test(String(net.error)),
    String(net.error).slice(0, 200),
  );

  const imp = await tryBuild("bad-import", (w) =>
    writeFileSync(
      join(w, "src", "app.mjs"),
      src(scene, 'import * as THREE from "three";\nimport { OrbitControls } from "three/addons/controls/OrbitControls.js";'),
    ),
  );
  check(
    "an app that imports what is not on the list is refused before anything runs",
    imp.ok === false && /build failed/.test(String(imp.error)),
    String(imp.error).slice(0, 200),
  );
  check(
    "…and the agent would be told which import",
    graphicsSourceProblems(src(scene, 'import * as THREE from "three";\nimport x from "https://cdn.example/x.js";')).some((p) =>
      /may not import "https:\/\/cdn\.example\/x\.js"/.test(p),
    ),
  );

  const blank = await tryBuild("blank", (w) =>
    writeFileSync(
      join(w, "src", "app.mjs"),
      src(
        "const r = new THREE.WebGLRenderer({ canvas }); r.setClearColor(0x000000); r.render(new THREE.Scene(), new THREE.PerspectiveCamera());",
      ),
    ),
  );
  check(
    "an app that draws nothing is refused by the run in a browser",
    blank.ok === false && /fuzz/.test(String(blank.error)),
    String(blank.error).slice(0, 200),
  );

  const throws = await tryBuild("throws", (w) => writeFileSync(join(w, "src", "app.mjs"), src('throw new Error("boom at start");')));
  check(
    "an app that throws when it starts is refused, with what it threw",
    throws.ok === false && /fuzz/.test(String(throws.error)),
    String(throws.error).slice(0, 200),
  );

  check(
    "…and the failure names what the browser saw, not only a fault",
    /instantiation_error/.test(String(throws.error)) && /The app did not start/.test(String(throws.error)),
    String(throws.error).slice(0, 200),
  );
  // A round that does not pass is written to the log with what the check said. Nothing was: a build that took
  // four rounds could not be explained afterwards.
  const logged = [];
  const realLog = console.log;
  console.log = (...a) => logged.push(a.join(" "));
  try {
    await tryBuild("throws-logged", (w) => writeFileSync(join(w, "src", "app.mjs"), src('throw new Error("boom at start");')));
  } finally {
    console.log = realLog;
  }
  const line = logged.find((l) => /round 1 of \d+ did not pass: fuzz: /.test(l)) || "";
  check(
    "a round that did not pass is logged, with what the browser saw under it",
    /^\[build\] .*throws-logged/.test(line) && /\n {4}.*boom at start/.test(line),
    logged.join(" | ").slice(0, 300),
  );

  // --- the kind of an app cannot change in a build. The agent may edit manifest.toml. ---
  // A graphics app whose agent turns it into a view app that asks for the network: the spec says graphics (so
  // what is stored, and who must sign, are a graphics app's), the manifest says view (so it would be installed
  // with the network grant). It must not build.
  const toView = await tryBuild("turns-view", (w) => {
    writeFileSync(
      join(w, "manifest.toml"),
      'id = "turns-view"\nname = { en = "x", vi = "x" }\nversion = "0.1.0"\ntier = "view"\nlang = "js"\n\n[capabilities]\nstorage = "own"\n\n[capabilities.net]\nhosts = ["example.com"]\n',
    );
    writeFileSync(
      join(w, "src", "app.js"),
      readFileSync(join(import.meta.dirname, "..", "..", "template", "js-template", "src", "app.js"), "utf8"),
    );
  });
  check(
    "a graphics build whose manifest was changed to another tier is refused",
    toView.ok === false && /build failed/.test(String(toView.error)) && /stays one|graphics app/.test(String(toView.error)),
    String(toView.error).slice(0, 220),
  );
  // …and the other way: a view app whose agent declares it a graphics app, to run its own code.
  const viewSpec = {
    ...specFromRequest({ kind: "create_app", surface: "view", text: "becomes graphics", name: "becomes-graphics" }, undefined),
    template: "js-template",
    runtime: "js",
  };
  const toGraphics = await buildVerify(
    viewSpec,
    (_spec, w) => {
      writeFileSync(
        join(w, "manifest.toml"),
        readFileSync(join(w, "manifest.toml"), "utf8").replace(/tier\s*=\s*"view"/, 'tier = "graphics"'),
      );
      writeFileSync(join(w, "src", "app.mjs"), src(scene));
    },
    { maxRounds: 1 },
  );
  check(
    "a view build whose manifest was changed to the graphics tier is refused",
    toGraphics.ok === false && /cannot become one/.test(String(toGraphics.error)),
    String(toGraphics.error).slice(0, 220),
  );
  check(
    "the same view build, left alone, still builds",
    (await buildVerify({ ...viewSpec, id: "stays-view" }, asIs, { maxRounds: 1 })).ok === true,
  );
  check(
    "the kind check has nothing to say about a build whose manifest agrees with its spec",
    kindChange(spec, join(import.meta.dirname, "..", "..", "template", "graphics-template")) === null &&
      kindChange(viewSpec, join(import.meta.dirname, "..", "..", "template", "js-template")) === null,
  );
  check(
    "…and names the change otherwise",
    /stays one/.test(String(kindChange(spec, join(import.meta.dirname, "..", "..", "template", "js-template")))),
  );

  // --- changing the icon of a graphics app: the agent has no tool that creates a file ---
  const iconAsk = iconPart({ ...spec, isModify: true, changeText: "change the icon to a blue ball" });
  check(
    "a change of a graphics app's icon is asked for in manifest.toml, not as a new file",
    /manifest\.toml/.test(iconAsk) && !/EXTRA FILE/.test(iconAsk),
    iconAsk.slice(0, 160),
  );

  // --- the run check's report, with stand-in runs ---
  if (built.ok) {
    const withRun = (r) => fuzzGraphicsPackage(built.bundleDir, async () => r);
    const fine = await withRun({ ran: true, launched: true, errors: [], blank: false });
    check("a run that started and drew passes", fine.ok && !fine.unchecked);
    const dead = await withRun({ ran: true, launched: false, threw: true, errors: ["launch-error: boom"], logs: ["info: hi"] });
    check(
      "a run that did not start fails, with the error and the log",
      !dead.ok && dead.bad.join() === "instantiation_error" && /boom/.test(dead.log) && /hi/.test(dead.log),
      JSON.stringify(dead),
    );
    const flat = await withRun({ ran: true, launched: true, errors: [], blank: true });
    check("a flat window fails", !flat.ok && /one flat colour/.test(flat.log));
    const noBrowser = await withRun({ ran: false, error: "no Chrome here" });
    check(
      "a machine that cannot run the check does not fail the app, and says the check did not run",
      noBrowser.ok && /no Chrome/.test(noBrowser.unchecked),
    );
    check("a run with nothing wrong has nothing to say", renderProblem({ ran: true, launched: true, errors: [], blank: false }) === "");
    // Told by the run's code (hung), not by the words of its error (issue #140).
    const hung = renderProblem({ ran: true, launched: false, hung: true, errors: ["launch-error: anything at all"] });
    check("an app the page stopped for not answering is told so", /answered nothing in that time/.test(hung), hung);
    const reworded = renderProblem({ ran: true, launched: false, errors: ["launch-error: stopped: the app did not answer 10 checks"] });
    check("…by its code: the same words without it are not taken for it", !/answered nothing in that time/.test(reworded), reworded);
  }
} finally {
  cleanupTestDirs();
}
console.log(`\n${pass}/${pass + fail} checks passed`);
process.exit(fail ? 1 : 0);
