// A graphics app written in several files (build/graphics-source.ts, issue #113): the build joins them into the
// one module that is checked and installed, only the app's own .mjs files under src/ and what a graphics app may
// import can be imported, a link is never read, an app in one file comes out exactly as it went in, and a
// change can add a file without a tool that writes one.   node tests/graphics-source-test.mjs
import "./test-env.mjs";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { spawnSync } from "node:child_process";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const { joinGraphicsSource, graphicsSourceFiles, graphicsSourceText } = await import("../build/graphics-source.ts");
const { graphicsSourceProblems } = await import("../build/graphics-check.ts");
const { buildGraphicsWorktree } = await import("../build/graphics-build.ts");
const { appSourceText } = await import("../build/bundle.ts");
const { importsOf } = await import("../../host-web/js/graphics/modules.js");

let pass = 0,
  fail = 0;
const ok = (c, m, extra = "") => {
  console.log(`${c ? "ok  " : "FAIL"}  ${m}${c || !extra ? "" : "  — " + extra}`);
  c ? pass++ : fail++;
};
const HERE = dirname(fileURLToPath(import.meta.url));
const REPO = join(HERE, "..", "..");
const box = mkdtempSync(join(tmpdir(), "pai-graphics-source-"));
const MANIFEST = `id = "t"\nname = { en = "T", vi = "T" }\nversion = "0.1.0"\ntier = "graphics"\n\n[capabilities]\nstorage = "own"\n`;
const app = (name, files) => {
  const dir = join(box, name);
  for (const [rel, text] of Object.entries({ "manifest.toml": MANIFEST, ...files })) {
    mkdirSync(dirname(join(dir, rel)), { recursive: true });
    writeFileSync(join(dir, rel), text);
  }
  return dir;
};
const ONE = `import * as THREE from "three";\nexport const start = (canvas, env) => {\n  const renderer = new THREE.WebGLRenderer({ canvas });\n  renderer.render(new THREE.Scene(), new THREE.PerspectiveCamera());\n  return { dispose() {} };\n};\n`;

// One file: untouched. The template's own starter too.
{
  const r = await joinGraphicsSource(app("one", { "src/app.mjs": ONE }));
  ok(
    r.ok && r.source === ONE && r.files.join() === "src/app.mjs",
    "an app in one file is the module exactly as written",
    r.ok ? "" : r.log,
  );
  const starter = readFileSync(join(REPO, "template", "graphics-template", "src", "app.mjs"), "utf8");
  const t = await joinGraphicsSource(join(REPO, "template", "graphics-template"));
  ok(t.ok && t.source === starter, "the template's starter is untouched");
}

// Several files: data, rules with no three.js, drawing with three.js of its own, a subfolder, Vietnamese text.
const MANY = {
  "src/app.mjs": [
    `import * as THREE from "three";`,
    `import { OutputPass } from "three/addons/postprocessing/OutputPass.js";`,
    `import { VILLAGERS } from "./data/people.mjs";`,
    `import { nextDay } from "./rules.mjs";`,
    `import { makeWorld } from "./world.mjs";`,
    `export const start = (canvas, env) => {`,
    `  const renderer = new THREE.WebGLRenderer({ canvas });`,
    `  const state = { day: 1, people: VILLAGERS };`,
    `  const world = makeWorld({ state });`,
    `  nextDay(state);`,
    `  renderer.render(world.scene, new THREE.PerspectiveCamera());`,
    `  return { dispose() {}, pass: OutputPass };`,
    `};`,
    ``,
  ].join("\n"),
  "src/data/people.mjs": `export const VILLAGERS = [{ name: "Bà Tư", line: "Ăn cơm chưa con?" }];\n`,
  "src/rules.mjs": `export const nextDay = (state) => {\n  state.day += 1;\n  return state;\n};\n`,
  "src/world.mjs": `import * as THREE from "three";\nexport const makeWorld = ({ state }) => {\n  const scene = new THREE.Scene();\n  scene.userData.day = state.day;\n  return { scene };\n};\n`,
};
{
  const dir = app("many", MANY);
  const r = await joinGraphicsSource(dir);
  ok(r.ok, "several files are joined", r.ok ? "" : r.log);
  if (r.ok) {
    ok(
      ["VILLAGERS", "nextDay", "makeWorld", "Ăn cơm chưa con?"].every((w) => r.source.includes(w)),
      "the joined module holds the code of every file, its text as written",
    );
    ok(!/from\s*["']\.\//.test(r.source), "no import of an app file is left in it");
    ok(
      r.files.slice().sort().join() === "src/app.mjs,src/data/people.mjs,src/rules.mjs,src/world.mjs",
      "the files it was made from are named",
      r.files.join(),
    );
    // What the build checks next, and what the shell does at launch, both work on the joined text.
    const problems = graphicsSourceProblems(r.source, r.files.length);
    ok(problems.length === 0, "the joined module passes the checks of a graphics app", problems.join(" | "));
    ok(
      importsOf(r.source).slice().sort().join() === "three,three/addons/postprocessing/OutputPass.js",
      "the shell's own import finder sees exactly three.js and the add-on in it",
      importsOf(r.source).join(),
    );
  }
  ok(graphicsSourceFiles(dir)[0] === "src/app.mjs" && graphicsSourceFiles(dir).length === 4, "the app's files are listed, the entry first");
  ok(
    graphicsSourceText(dir).includes("── src/rules.mjs ──") && appSourceText(dir).includes("nextDay"),
    "a check that searches the app's code is given every file",
  );
  // The build: what is written for installing is the joined text that was checked.
  const built = await buildGraphicsWorktree(dir);
  ok(built.ok && r.ok && readFileSync(built.wasm, "utf8") === r.source, "the build writes the joined module for installing", built.log);
}

// Something a worker does not have, in a file that is not the entry, is still found.
{
  const dir = app("worker-scan", {
    "src/app.mjs": `import * as THREE from "three";\nimport { load } from "./net.mjs";\nexport const start = (canvas) => (load(), new THREE.Scene());\n`,
    "src/net.mjs": `export const load = () => fetch("https://example.test/data");\n`,
  });
  const built = await buildGraphicsWorktree(dir);
  ok(!built.ok && /no network/.test(built.log), "code in another file is checked like the entry's (a fetch is refused)", built.log);
}

// What cannot be joined, in words for the agent.
const refused = async (name, files, want) => {
  const r = await joinGraphicsSource(app(name, files));
  ok(!r.ok && want.test(r.log), `refused: ${name}`, r.ok ? "it was joined" : r.log);
};
const ENTRY = (line) => `${line}\n${ONE}`;
await refused(
  "a package in another file",
  { "src/app.mjs": ENTRY(`import x from "./a.mjs";`), "src/a.mjs": `import _ from "lodash";\nexport default _;\n` },
  /imports "lodash".*only three\.js/,
);
await refused(
  "a file outside src",
  { "src/app.mjs": ENTRY(`import x from "../outside.mjs";`), "outside.mjs": "export default 1;\n" },
  /outside src/,
);
await refused("a missing file", { "src/app.mjs": ENTRY(`import x from "./nope.mjs";`) }, /no such file/);
await refused(
  "a file that is not .mjs",
  { "src/app.mjs": ENTRY(`import x from "./a.js";`), "src/a.js": "export default 1;\n" },
  /ending in \.mjs/,
);
await refused(
  "import()",
  {
    "src/app.mjs": ENTRY(`import x from "./a.mjs";`),
    "src/a.mjs": `export default () => import("./b.mjs");\n`,
    "src/b.mjs": "export default 1;\n",
  },
  /not import\(\) or require/,
);
await refused(
  "a syntax error in another file",
  { "src/app.mjs": ENTRY(`import x from "./a.mjs";`), "src/a.mjs": "export const = ;\n" },
  /src\/a\.mjs:1/,
);
// The shell's own files stay out of reach: the path is under src/ or it is refused.
await refused("a file of the OS", { "src/app.mjs": ENTRY(`import x from "../../../host-web/js/kernel.js";`) }, /outside src/);

// A link is never read: not as the entry, not as an imported file.
{
  const secret = join(box, "secret.mjs");
  writeFileSync(secret, `export const key = "sk-test-not-a-real-key";\n`);
  const dir = app("link", { "src/app.mjs": ENTRY(`import { key } from "./k.mjs";`) });
  symlinkSync(secret, join(dir, "src", "k.mjs"));
  const r = await joinGraphicsSource(dir);
  ok(!r.ok && !String(r.log).includes("sk-test"), "an imported file that is a link is not read", r.ok ? r.source.slice(0, 200) : r.log);
  ok(!graphicsSourceFiles(dir).includes("src/k.mjs") && !appSourceText(dir).includes("sk-test"), "…and is not among the app's files");
  const dir2 = join(box, "link-entry");
  mkdirSync(join(dir2, "src"), { recursive: true });
  writeFileSync(join(dir2, "manifest.toml"), MANIFEST);
  symlinkSync(secret, join(dir2, "src", "app.mjs"));
  const built = await buildGraphicsWorktree(dir2);
  ok(!built.ok && /missing or is a link/.test(built.log), "an entry that is a link is refused", built.log);
}

// The agent's own check joins the files the way the build does.
{
  const TRY = join(HERE, "..", "graphics-try.mjs");
  const run = (dir) => spawnSync(process.execPath, [TRY], { cwd: dir, encoding: "utf8" });
  const good = run(join(box, "many"));
  ok(
    good.status === 0 && /OK: 4 files/.test(good.stdout),
    "the agent's check passes an app in several files and says how many",
    good.stdout + good.stderr,
  );
  const bad = run(join(box, "worker-scan"));
  ok(bad.status === 1 && /no network/.test(bad.stdout), "…and reports a problem that is in another file", bad.stdout);
  const cannot = run(join(box, "a missing file"));
  ok(
    cannot.status === 1 && /cannot be joined/.test(cannot.stdout) && /no such file/.test(cannot.stdout),
    "…and says why files cannot be joined",
    cannot.stdout,
  );
}

// A change adds a file with a command (it has no tool that writes one): new files only, under src/, .mjs.
{
  const NEW = join(HERE, "..", "graphics-new-file.mjs");
  const dir = app("grow", { "src/app.mjs": ONE });
  const run = (...args) => spawnSync(process.execPath, [NEW, ...args], { cwd: dir, encoding: "utf8" });
  const made = run("src/fishing.mjs");
  ok(
    made.status === 0 && readFileSync(join(dir, "src", "fishing.mjs"), "utf8") === "// src/fishing.mjs\n",
    "a new file is made, with one line to replace",
    made.stdout + made.stderr,
  );
  ok(run("src/ui/panel.mjs").status === 0 && existsSync(join(dir, "src", "ui", "panel.mjs")), "…in a subfolder too");
  const again = run("src/fishing.mjs");
  ok(again.status === 1 && /already exists/.test(again.stdout), "a file that exists is not made again");
  const entry = run("src/app.mjs");
  ok(entry.status === 1 && readFileSync(join(dir, "src", "app.mjs"), "utf8") === ONE, "the entry is never written over");
  ok(run("../outside.mjs").status === 1 && !existsSync(join(box, "outside.mjs")), "a file outside src/ is refused");
  ok(run("manifest.toml").status === 1 && readFileSync(join(dir, "manifest.toml"), "utf8") === MANIFEST, "…and so is the manifest");
  ok(
    run("src/data.json").status === 1 && run("src/a b.mjs").status === 1 && run("src/x.js").status === 1,
    "only a .mjs file with a plain name is made",
  );
  // A folder that is a link would put the file somewhere else.
  const elsewhere = join(box, "elsewhere");
  mkdirSync(elsewhere);
  symlinkSync(elsewhere, join(dir, "src", "out"));
  ok(run("src/out/x.mjs").status === 1 && !existsSync(join(elsewhere, "x.mjs")), "a folder that is a link is not written through");
}

rmSync(box, { recursive: true, force: true });
console.log(`\n${pass}/${pass + fail} checks passed`);
process.exit(fail ? 1 : 0);
