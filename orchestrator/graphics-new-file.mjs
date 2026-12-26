// What a build agent runs to ADD a source file to a graphics app it is changing (issue #113).
// A change to an app is made with Read and Edit only: it cannot write a whole file, so that a change never
// replaces working code with a rewrite. That also meant it could not create a file, and an app that began as
// one file stayed one file however large it grew. This creates a NEW, nearly empty .mjs file under ./src/ for
// the agent to fill with Edit. It never touches a file that exists.
//   node <this file> src/<name>.mjs   (in the worktree)
import { existsSync, lstatSync, mkdirSync, writeFileSync } from "node:fs";
import { dirname, join, relative, resolve, sep } from "node:path";

const fail = (why) => {
  console.log(why);
  process.exit(1);
};
const asked = process.argv[2] || "";
if (!asked) fail("usage: node <this file> src/<name>.mjs");
const root = process.cwd();
const src = resolve(root, "src");
const file = resolve(root, asked);
const rel = relative(root, file).split(sep).join("/");
if (!file.startsWith(src + sep)) fail(`${asked}: a source file lives under src/ (for example src/world.mjs)`);
if (!/^src\/(?:[\w-]+\/)*[\w-]+\.mjs$/.test(rel))
  fail(`${asked}: name it with letters, digits, - and _ only, ending in .mjs (for example src/ui/panel.mjs)`);
// Every folder on the way must be a real folder: a link would put the file somewhere else.
for (let d = dirname(file); d.startsWith(src); d = dirname(d)) {
  if (existsSync(d) && (lstatSync(d).isSymbolicLink() || !lstatSync(d).isDirectory())) fail(`${relative(root, d)} is not a folder`);
  if (d === src) break;
}
let there = false;
try {
  lstatSync(file);
  there = true;
} catch {
  /* nothing by that name: it can be made */
}
if (there) fail(`${rel} already exists: change it with Edit (this command only makes a NEW file)`);
mkdirSync(dirname(file), { recursive: true });
const first = `// ${rel}`;
writeFileSync(file, first + "\n", { flag: "wx" });
console.log(`created ${rel} with one line: ${first}`);
console.log(
  `Read it, then fill it with Edit (replace that line). Import it from src/app.mjs by relative path: import { … } from "./${rel.slice(4)}";`,
);
