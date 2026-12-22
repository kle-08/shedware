// What a build agent runs on a graphics app it is writing: reads ./src/app.mjs and prints what is wrong with
// it (build/graphics-check.ts), or OK. Nothing of the app runs here.   node <this file>   (in the worktree)
import { graphicsSourceProblems } from "./build/graphics-check.ts";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";

const file = join(process.cwd(), "src", "app.mjs");
if (!existsSync(file)) {
  console.log("no src/app.mjs here: a graphics app's code is that one file");
  process.exit(1);
}
const problems = graphicsSourceProblems(readFileSync(file, "utf8"));
if (!problems.length) {
  console.log("OK: src/app.mjs parses, exports start, and imports only what a graphics app may.");
  console.log("(Not run: the OS runs it in a browser after you finish.)");
  process.exit(0);
}
console.log(`${problems.length} problem(s) in src/app.mjs:`);
for (const p of problems) console.log("- " + p);
process.exit(1);
