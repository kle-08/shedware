// Signs an already-published host-web/apps/<id> directory with the agent key.
// Used for dev apps built outside the pipeline (host-web/build.sh) so the
// device's signature check applies uniformly.
// Usage: node sign-web-app.mjs <host-web-apps-dir> <id>
import { ensureKeys, signAs, sha256sums, publicKeyDir } from "./security/keys.mjs";
import { readdirSync, readFileSync, writeFileSync, lstatSync, mkdirSync, existsSync, cpSync } from "node:fs";
import { join, relative } from "node:path";
import { fileURLToPath } from "node:url";

const [appsDir, id] = process.argv.slice(2);
if (!appsDir || !id) {
  console.error("usage: node sign-web-app.mjs <apps-dir> <id>");
  process.exit(2);
}
ensureKeys();

const dir = join(appsDir, id);
const files = [];
const walk = (d) => {
  for (const name of readdirSync(d)) {
    const p = join(d, name);
    const st = lstatSync(p);
    if (st.isDirectory()) walk(p);
    else if (!st.isFile()) throw new Error(`${p} is a link or special file: not signed`);
    else {
      const rel = relative(dir, p);
      if (rel === "SHA256SUMS" || rel === "SIGNATURES") continue;
      files.push({ name: rel, bytes: readFileSync(p) });
    }
  }
};
walk(dir);
files.sort((a, b) => a.name.localeCompare(b.name));

const sums = sha256sums(files);
writeFileSync(join(dir, "SHA256SUMS"), sums);
writeFileSync(join(dir, "SIGNATURES"), JSON.stringify({ agent: signAs("agent", sums) }));

// Publish trust keys next to the apps.
const keysDir = join(fileURLToPath(new URL("..", import.meta.url)), "host-web", "keys");
mkdirSync(keysDir, { recursive: true });
for (const name of ["owner", "agent"]) {
  const src = join(publicKeyDir, `${name}.pub`);
  if (existsSync(src)) cpSync(src, join(keysDir, `${name}.pub`));
}
console.log(`signed ${id} (agent)`);
