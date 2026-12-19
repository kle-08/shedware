// Import an app from a folder into the running OS, without building it again.
//
//   node tools/import-app.mjs <folder> [--widget]
//
// The folder holds `manifest.toml` and `src/app.js` (optionally `flows.json`, `icon.svg`, `DEV_LOG.md`): what
// the OS keeps beside an installed version. JavaScript apps only, and only an id that is not installed. The app
// goes through the same checks as a build and then waits in the chat for the owner's approval, with the
// permissions it asks for; nothing is installed before that. `--widget`: the app is a home tile only.
//
// Run it on the machine the orchestrator runs on (inside the container, for Docker): the folder is read by the
// orchestrator, and the script proves it is local with the token the orchestrator writes to its key folder at
// every start. PORT and PAI_KEY_DIR are read as the orchestrator reads them.
import { readFileSync } from "node:fs";
import { homedir } from "node:os";
import { join, resolve } from "node:path";

const args = process.argv.slice(2);
const folder = args.find((a) => !a.startsWith("--"));
if (!folder) {
  console.error("usage: node tools/import-app.mjs <folder> [--widget]");
  process.exit(2);
}
const keyDir = process.env.PAI_KEY_DIR || join(homedir(), ".config", "pai-os");
const port = process.env.PORT || "8790";
let token = "";
try {
  token = readFileSync(join(keyDir, "local-token"), "utf8").trim();
} catch {
  console.error(`no local token in ${keyDir}: is the orchestrator running, with this key folder?`);
  process.exit(1);
}
let answer;
try {
  const res = await fetch(`http://127.0.0.1:${port}/import`, {
    method: "POST",
    headers: { "content-type": "application/json", authorization: `Bearer ${token}` },
    body: JSON.stringify({ dir: resolve(folder), widget: args.includes("--widget") }),
  });
  answer = await res.json();
} catch (e) {
  console.error(`could not reach the orchestrator on port ${port}: ${e.message}`);
  process.exit(1);
}
if (!answer.ok) {
  console.error(`not imported: ${answer.error}`);
  process.exit(1);
}
console.log(
  `${answer.name} (${answer.app_id} ${answer.version}) is being checked. It will ask for approval in the chat; a failed check is reported there.`,
);
