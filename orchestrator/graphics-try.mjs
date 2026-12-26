// What a build agent runs on a graphics app it is writing: joins ./src/app.mjs with the files it imports, as
// the build does (build/graphics-source.ts), and prints what is wrong with the result (build/graphics-check.ts),
// or OK. Nothing of the app runs here.   node <this file>   (in the worktree)
import { graphicsSourceProblems } from "./build/graphics-check.ts";
import { joinGraphicsSource } from "./build/graphics-source.ts";
import { existsSync } from "node:fs";
import { join } from "node:path";

if (!existsSync(join(process.cwd(), "src", "app.mjs"))) {
  console.log("no src/app.mjs here: a graphics app starts in that file (its other files, if any, are imported from it)");
  process.exit(1);
}
const joined = await joinGraphicsSource(process.cwd());
if (!joined.ok) {
  console.log("the app's files cannot be joined:");
  for (const line of joined.log.split("\n")) console.log("- " + line);
  process.exit(1);
}
const many = joined.files.length > 1;
const problems = graphicsSourceProblems(joined.source, joined.files.length);
if (!problems.length) {
  console.log(
    many
      ? `OK: ${joined.files.length} files (${joined.files.join(", ")}) join into one module that parses, exports start, and imports only what a graphics app may.`
      : "OK: src/app.mjs parses, exports start, and imports only what a graphics app may.",
  );
  console.log("(Not run: the OS runs it in a browser after you finish.)");
  process.exit(0);
}
console.log(`${problems.length} problem(s) in ${many ? "the app's code (" + joined.files.join(", ") + ")" : "src/app.mjs"}:`);
for (const p of problems) console.log("- " + p);
process.exit(1);
