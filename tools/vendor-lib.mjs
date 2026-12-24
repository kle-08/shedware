// Copies a library graphics apps may import (host-web/js/graphics/modules.js LIBRARIES) into host-web/vendor/.
//
//   node tools/vendor-lib.mjs <name an app imports> <folder of the unpacked npm package>
//   (get one with: npm pack <package>@<version> && tar xzf <file>.tgz, which unpacks to ./package)
//
// What is copied: the library's one file, its licence, and a VERSION file. The file must import nothing: the
// shell hands an app's modules to a frame with no network, and a library is one of them.
import { LIBRARIES, importsOf } from "../host-web/js/graphics/modules.js";
import { cpSync, existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const [name, folder] = process.argv.slice(2);
const lib = Object.hasOwn(LIBRARIES, name || "") ? LIBRARIES[name] : null;
const from = folder ? resolve(folder) : "";
if (!lib || !from || !existsSync(join(from, "package.json"))) {
  console.error(`usage: node tools/vendor-lib.mjs <${Object.keys(LIBRARIES).join(" | ")}> <folder of the unpacked package>`);
  process.exit(2);
}
const pkg = JSON.parse(readFileSync(join(from, "package.json"), "utf8"));
if (pkg.name !== name) {
  console.error(`not the ${name} package: ${pkg.name}`);
  process.exit(2);
}
if (pkg.version !== lib.version) {
  console.error(
    `this package is ${name} ${pkg.version}; host-web/js/graphics/modules.js says version "${lib.version}". Change it there first.`,
  );
  process.exit(2);
}
const source = readFileSync(join(from, lib.from), "utf8");
const imports = importsOf(source);
if (imports.length) {
  console.error(`${lib.from} imports ${imports.join(", ")}: a library must be one file that imports nothing`);
  process.exit(2);
}
const to = fileURLToPath(new URL(`../host-web/vendor/${lib.dir}/`, import.meta.url));
rmSync(to, { recursive: true, force: true });
mkdirSync(to, { recursive: true });
writeFileSync(join(to, lib.file), source);
cpSync(join(from, "LICENSE"), join(to, "LICENSE"));
writeFileSync(join(to, "VERSION"), pkg.version + "\n");
console.log(`${name} ${pkg.version}: ${lib.file} (${Math.round(source.length / 1024)} KB) in host-web/vendor/${lib.dir}`);
