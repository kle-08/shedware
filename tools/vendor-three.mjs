// Copies the part of three.js that graphics apps may import into host-web/vendor/three.
//
//   node tools/vendor-three.mjs <folder of an unpacked three package>
//   (get one with: npm pack three@<version> && tar xzf three-<version>.tgz, which unpacks to ./package)
//
// What is copied: the module build, the add-ons listed in host-web/js/graphics/modules.js, everything those
// import, the licence, and a VERSION file. Nothing else of the package is shipped. Run it again to update;
// an update changes what every graphics app runs on.
import { ADDONS, ADDON_DIR, THREE_ENTRY, THREE_VERSION, importsOf, resolveImport } from "../host-web/js/graphics/modules.js";
import { cpSync, existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const from = process.argv[2] ? resolve(process.argv[2]) : "";
if (!from || !existsSync(join(from, "package.json"))) {
  console.error("usage: node tools/vendor-three.mjs <folder of an unpacked three package>");
  process.exit(2);
}
const pkg = JSON.parse(readFileSync(join(from, "package.json"), "utf8"));
if (pkg.name !== "three") {
  console.error(`not a three package: ${pkg.name}`);
  process.exit(2);
}
if (pkg.version !== THREE_VERSION) {
  console.error(
    `this package is three ${pkg.version}; host-web/js/graphics/modules.js says THREE_VERSION = "${THREE_VERSION}". Change it there first.`,
  );
  process.exit(2);
}
const to = fileURLToPath(new URL("../host-web/vendor/three/", import.meta.url));
rmSync(to, { recursive: true, force: true });

const copied = new Set();
const copy = (path) => {
  if (copied.has(path)) return;
  copied.add(path);
  mkdirSync(dirname(join(to, path)), { recursive: true });
  cpSync(join(from, path), join(to, path));
  for (const spec of importsOf(readFileSync(join(from, path), "utf8"))) copy(resolveImport(path, spec));
};
copy(THREE_ENTRY);
for (const addon of ADDONS) copy(ADDON_DIR + addon);
cpSync(join(from, "LICENSE"), join(to, "LICENSE"));
writeFileSync(join(to, "VERSION"), pkg.version + "\n");
console.log(`three ${pkg.version}: ${copied.size} files in host-web/vendor/three`);
for (const p of [...copied].sort()) console.log("  " + p);
