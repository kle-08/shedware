// A JavaScript app written in several files (build/js-source.ts): the build joins them into the one module that
// is packaged, only the app's own files under src/ and the OS's interfaces can be imported, a link is never
// read, and an app in one file comes out exactly as it went in.   node tests/js-source-test.mjs
import "./test-env.mjs";
import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";

const { bundleJsSource, jsSourceFiles, jsSourceText } = await import("../build/js-source.ts");
const { checkJsSource } = await import("../runtime/js-engine/package-app.ts");
const { buildJsWorktree } = await import("../build/toolchain.ts");
const { appSourceText } = await import("../build/bundle.ts");

let pass = 0,
  fail = 0;
const ok = (c, m, extra = "") => {
  console.log(`${c ? "ok  " : "FAIL"}  ${m}${c || !extra ? "" : "  — " + extra}`);
  c ? pass++ : fail++;
};
const box = mkdtempSync(join(tmpdir(), "pai-js-source-"));
const app = (name, files) => {
  const dir = join(box, name);
  for (const [rel, text] of Object.entries(files)) {
    mkdirSync(dirname(join(dir, rel)), { recursive: true });
    writeFileSync(join(dir, rel), text);
  }
  return dir;
};
const ONE = `import { render } from "pai:os/view@0.1.0";\nexport function init() { render("{}"); }\nexport function onEvent(e) { render(e); }\n`;

// One file: untouched.
{
  const dir = app("one", { "src/app.js": ONE });
  const r = await bundleJsSource(dir);
  ok(r.ok && r.source === ONE, "an app in one file is packaged exactly as written", r.ok ? "" : r.log);
}

// Several files, a subfolder, Vietnamese text.
const MANY = {
  "src/app.js": `import { render } from "pai:os/view@0.1.0";\nimport { title } from "./views/home.js";\nimport { add } from "./math.js";\nexport function init() { render(title() + add(1, 2)); }\nexport function onEvent(e) { render(e); }\n`,
  "src/views/home.js": `import { add } from "../math.js";\nexport const title = () => "Chào buổi sáng " + add(0, 0);\n`,
  "src/math.js": `export const add = (a, b) => a + b;\nexport const neverUsed = "SECRET_MARK_IN_UNUSED_CODE";\n`,
};
{
  const dir = app("many", MANY);
  const r = await bundleJsSource(dir);
  ok(r.ok, "an app in several files is joined", r.ok ? "" : r.log);
  if (r.ok) {
    ok(r.files.length === 3, "…from the three files it imports", r.files.join());
    ok(
      /from\s*["']pai:os\/view@0\.1\.0["']/.test(r.source) && !/\.\/math\.js|\.\/views/.test(r.source),
      "…with the OS's interface still imported and no file import left",
    );
    ok(r.source.includes("Chào buổi sáng"), "…and its text as written, not escaped");
    ok(
      (await checkJsSource(r.source)) === "",
      "the joined module passes the check every JavaScript app passes",
      await checkJsSource(r.source),
    );
  }
  const built = await buildJsWorktree(dir, "");
  ok(built.ok === true, "the build step packages it", built.log);
  // …and what was packaged runs in the app runtime: code from all three files takes part.
  if (built.ok) {
    const { readFileSync } = await import("node:fs");
    const { pathToFileURL } = await import("node:url");
    const web = dirname(built.wasm);
    const shown = [];
    const mod = await import(pathToFileURL(built.wasm).href);
    const running = await mod.instantiate((name) => WebAssembly.compile(readFileSync(join(web, name))), {
      "pai:os/view": { render: (d) => void shown.push(String(d)) },
    });
    running.init();
    running.onEvent("tapped");
    ok(
      shown.join("|") === "Chào buổi sáng 03|tapped",
      "the packaged app runs: init and an event, with code from every file",
      shown.join("|"),
    );
  }
  ok(
    jsSourceFiles(dir).join() === "src/app.js,src/math.js,src/views/home.js",
    "its files are listed, the entry first",
    jsSourceFiles(dir).join(),
  );
  // A check that searches the code must see every file, also code the joined module dropped as unused.
  ok(
    appSourceText(dir).includes("SECRET_MARK_IN_UNUSED_CODE") && jsSourceText(dir).includes("── src/views/home.js ──"),
    "a search of the app's code covers every file, used or not",
  );
}

// A change to the app starts from ALL of its files, and its history keeps all of them.
{
  const { createWorktree } = await import("../build/worktree.ts");
  const { commitBuild } = await import("../build/app-repo.mjs");
  const { existsSync, readFileSync, rmSync: rm } = await import("node:fs");
  const stored = app("stored", { ...MANY, "manifest.toml": 'id = "many-files"\nlang = "js"\n' });
  const wt = createWorktree({ id: "many-files", version: "0.1.1", template: "js-template", seedSrc: join(stored, "src", "app.js") });
  ok(
    existsSync(join(wt, "src", "views", "home.js")) && readFileSync(join(wt, "src", "math.js"), "utf8") === MANY["src/math.js"],
    "a change starts from every file of the app, each in its place",
  );
  const c1 = commitBuild({ id: "many-files", bundleDir: stored, version: "0.1.0", message: "v0.1.0" });
  const repo = join(process.env.PAI_REGISTRY_DIR, "many-files", "repo");
  ok(c1.ok !== false && existsSync(join(repo, "src", "views", "home.js")), "the app's history holds every file", JSON.stringify(c1));
  rm(join(stored, "src", "views"), { recursive: true });
  writeFileSync(join(stored, "src", "app.js"), ONE);
  commitBuild({ id: "many-files", bundleDir: stored, version: "0.1.1", message: "v0.1.1" });
  ok(
    !existsSync(join(repo, "src", "views", "home.js")) && existsSync(join(repo, "src", "math.js")),
    "…and drops a file the app no longer has",
  );
}

// What may not be imported.
const refused = async (name, files, want) => {
  const r = await bundleJsSource(app(name, files));
  ok(!r.ok && want.test(r.log), `refused: ${name}`, r.ok ? "it was joined" : r.log);
};
await refused(
  "a package",
  { "src/app.js": `import x from "./a.js";\n${ONE}`, "src/a.js": `import _ from "lodash";\nexport default _;\n` },
  /imports "lodash".*only/,
);
await refused(
  "a file outside src",
  { "src/app.js": `import x from "../outside.js";\n${ONE}`, "outside.js": "export default 1;\n" },
  /outside src/,
);
await refused("a missing file", { "src/app.js": `import x from "./nope.js";\n${ONE}` }, /no such file/);
await refused("a name without .js", { "src/app.js": `import x from "./a";\n${ONE}`, "src/a.js": "export default 1;\n" }, /ending in \.js/);
await refused(
  "import()",
  {
    "src/app.js": `import x from "./a.js";\n${ONE}`,
    "src/a.js": `export default () => import("./b.js");\n`,
    "src/b.js": "export default 1;\n",
  },
  /not import\(\) or require/,
);
await refused(
  "a syntax error in another file",
  { "src/app.js": `import x from "./a.js";\n${ONE}`, "src/a.js": "export const = ;\n" },
  /src\/a\.js:1/,
);

// A link is never read: not as the entry, not as an imported file.
{
  const secret = join(box, "secret.js");
  writeFileSync(secret, `export const key = "sk-test-not-a-real-key";\n`);
  const dir = app("link", { "src/app.js": `import { key } from "./k.js";\n${ONE}` });
  symlinkSync(secret, join(dir, "src", "k.js"));
  const r = await bundleJsSource(dir);
  ok(!r.ok && !String(r.log).includes("sk-test"), "an imported file that is a link is not read", r.ok ? r.source.slice(0, 200) : r.log);
  ok(!jsSourceFiles(dir).includes("src/k.js") && !appSourceText(dir).includes("sk-test"), "…and is not among the app's files");
  const dir2 = join(box, "link-entry");
  mkdirSync(join(dir2, "src"), { recursive: true });
  symlinkSync(secret, join(dir2, "src", "app.js"));
  const r2 = await bundleJsSource(dir2);
  ok(!r2.ok && /plain file/.test(r2.log), "an entry that is a link is refused", r2.ok ? "joined" : r2.log);
}

rmSync(box, { recursive: true, force: true });
console.log(`\n${pass}/${pass + fail} checks passed`);
process.exit(fail ? 1 : 0);
