// The skins that come with the code (host-web/skins/, listed in orchestrator/skins/bundled.ts) still pass the
// skin gate on an empty install: each loads, draws the home, keeps the command bar, follows dark and light, and
// lets a wallpaper picture show. A change to the shell that breaks one shows here. No picture is compared.
// A gate takes about 20 s; each gets 55 s, so three stay under the 180 s the runner gives a script.
// Each is judged from a copy, so the gate's own pictures are not left in the repository.
// Needs Chrome. Run: node host-web/e2e/bundled-skins-test.mjs
import { spawnSync } from "node:child_process";
import { cpSync, existsSync, mkdirSync, mkdtempSync, readdirSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const HERE = dirname(fileURLToPath(import.meta.url));
const SKINS = join(HERE, "..", "skins");
const dir = mkdtempSync(join(tmpdir(), "pai-bundled-skins-"));
let pass = 0,
  fail = 0;
const ok = (c, m, extra = "") => {
  console.log(`${c ? "ok  " : "FAIL"}  ${m}${c || !extra ? "" : "  — " + extra}`);
  c ? pass++ : fail++;
};

const ids = readdirSync(SKINS).filter((id) => existsSync(join(SKINS, id, "skin.js")));
ok(ids.length > 0, "there are bundled skins to check");
for (const id of ids) {
  const copy = join(dir, id, "skin.js");
  mkdirSync(dirname(copy), { recursive: true });
  cpSync(join(SKINS, id, "skin.js"), copy);
  const r = spawnSync(process.execPath, [join(HERE, "skin-gate.mjs"), copy], { encoding: "utf8", timeout: 55000 });
  let verdict;
  try {
    verdict = JSON.parse(String(r.stdout).trim().split("\n").pop());
  } catch {
    verdict = { ok: false, reason: "no verdict: " + String(r.stderr).slice(-200) };
  }
  ok(verdict.ok === true && verdict.active === "candidate", `${id} passes the skin gate`, String(verdict.reason).slice(0, 300));
}

rmSync(dir, { recursive: true, force: true });
console.log(`\n${pass}/${pass + fail} checks passed`);
process.exit(fail ? 1 : 0);
