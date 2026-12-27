// tools/staging.mjs: a second instance on a COPY of an install's data. This makes a small stand-in install,
// starts staging from it on its own loopback address, and checks what the copy leaves out, that the install is
// not touched, that no background job runs, and that "keep" brings back pictures and nothing else.
// Starts two servers.   node tests/staging-test.mjs
import "./test-env.mjs";
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { DatabaseSync } from "node:sqlite";

let pass = 0,
  fail = 0;
const ok = (c, m, extra = "") => {
  console.log(`${c ? "ok  " : "FAIL"}  ${m}${c || !extra ? "" : "  — " + extra}`);
  c ? pass++ : fail++;
};
const TOOL = fileURLToPath(new URL("../../tools/staging.mjs", import.meta.url));
const PATHS = new URL("../config/paths.ts", import.meta.url).href;
const box = mkdtempSync(join(tmpdir(), "pai-staging-test-"));
const install = join(box, "install"),
  keys = join(box, "keys"),
  stage = join(box, "stage");
const ADDR = "127.0.0.3",
  WEB = "8871",
  API = "8872";
const put = (file, content) => {
  mkdirSync(join(file, ".."), { recursive: true });
  writeFileSync(file, content);
};
// The stand-in install: a registry with paired devices and one app, a database, installed apps, a vault.
put(join(install, "orchestrator", "registry", "device.pub"), "-----BEGIN PUBLIC KEY-----\nnot a key\n-----END PUBLIC KEY-----\n");
put(join(install, "orchestrator", "registry", "devices.json"), "[]");
put(join(install, "orchestrator", "registry", "an-app", "0.1.0", "manifest.toml"), 'id = "an-app"\n');
put(join(install, "host-web", "apps", "registry.json"), "[]");
const db = new DatabaseSync(join(install, "orchestrator", "orchestrator.db"));
db.exec("CREATE TABLE marker (v TEXT); INSERT INTO marker VALUES ('from the install')");
db.close();
const VAULT = JSON.stringify({
  r2: { endpoint: "https://x", access_key_id: "a", secret_access_key: "b", bucket: "c" },
  GEMINI: "not-a-real-key",
});
put(join(keys, "secrets.json"), VAULT);
put(join(keys, "browser", "Default", "Cookies"), "signed in");
put(join(keys, "browser-master", "Default", "Cookies"), "signed in");
const print = (dir) => {
  const h = createHash("sha256");
  const walk = (d) => {
    for (const e of readdirSync(d, { withFileTypes: true }).sort((a, b) => (a.name < b.name ? -1 : 1))) {
      const p = join(d, e.name);
      if (e.isDirectory()) walk(p);
      else h.update(p.slice(dir.length) + "\0").update(readFileSync(p));
    }
  };
  walk(dir);
  return h.digest("hex");
};
const before = print(install) + print(keys);
const tool = (...args) =>
  spawnSync(process.execPath, [TOOL, ...args, "--stage", stage, "--addr", ADDR, "--web-port", WEB, "--orch-port", API], {
    encoding: "utf8",
    timeout: 60000,
  });

try {
  const started = tool("start", "--from", install, "--keys", keys, "--no-env-file", "--mock");
  ok(
    started.status === 0 && started.stdout.includes(`http://${ADDR}:${WEB}`),
    "staging starts and says where it is",
    (started.stdout + started.stderr).slice(-300),
  );
  const health = await fetch(`http://${ADDR}:${API}/health`)
    .then((r) => r.json())
    .catch((e) => ({ error: String(e) }));
  ok(
    health.ok === true && health.paired === false,
    "its orchestrator answers, with no device paired (the first browser pairs itself)",
    JSON.stringify(health),
  );
  const page = await fetch(`http://${ADDR}:${WEB}/`)
    .then((r) => r.status)
    .catch(() => 0);
  ok(page === 200, "its shell is served on the same address", String(page));
  // Where this orchestrator installs an approved app, asked of the code it runs with the environment it was
  // given, and where its shell serves apps from: the same folder of the copy. (They were two: apps went to the
  // checkout the code runs from, and the staging shell kept showing the version copied at start.)
  const running = JSON.parse(readFileSync(join(stage, "staging.json"), "utf8"));
  const envOf = (pid) =>
    Object.fromEntries(
      readFileSync(`/proc/${pid}/environ`, "utf8")
        .split("\0")
        .filter(Boolean)
        .map((l) => [l.slice(0, l.indexOf("=")), l.slice(l.indexOf("=") + 1)]),
    );
  const installsTo = spawnSync(
    process.execPath,
    ["--input-type=module", "-e", `import { paths } from ${JSON.stringify(PATHS)}; console.log(paths.webApps());`],
    { env: envOf(running.orch), encoding: "utf8" },
  ).stdout.trim();
  ok(
    installsTo === join(stage, "web", "apps") && envOf(running.web).PAI_WEB_DIR === join(stage, "web"),
    "an app approved in staging is installed where the staging shell serves apps from",
    `installs to ${installsTo}, serves ${envOf(running.web).PAI_WEB_DIR}`,
  );
  ok(
    !existsSync(join(stage, "data", "registry", "device.pub")) && !existsSync(join(stage, "data", "registry", "devices.json")),
    "the copy holds no paired device",
  );
  const vault = JSON.parse(readFileSync(join(stage, "keys", "secrets.json"), "utf8"));
  ok(!("r2" in vault) && vault.GEMINI === "not-a-real-key", "the copy's vault has no cloud file store, and keeps the other keys");
  const copy = new DatabaseSync(join(stage, "data", "orchestrator.db"), { readOnly: true });
  ok(copy.prepare("SELECT v FROM marker").get().v === "from the install", "the database is copied");
  copy.close();
  ok(existsSync(join(stage, "data", "registry", "an-app", "0.1.0", "manifest.toml")), "the registry is copied");
  await new Promise((r) => setTimeout(r, 2500));
  ok(!existsSync(join(stage, "data", "registry", "scheduler.json")), "no background job ran (the scheduler wrote no state)");
  ok(
    !["browser", "browser-master"].some((d) => existsSync(join(stage, "keys", d, "Default", "Cookies"))),
    "the built-in browsers' sign-ins are not copied",
  );
  ok(print(install) + print(keys) === before, "the install and its keys are byte for byte as they were");
  ok(
    /already running/.test(tool("start", "--from", install, "--keys", keys, "--no-env-file", "--mock").stderr),
    "a second start is refused while one runs",
  );

  // keep: pictures of apps the install has, nothing else.
  const PNG = Buffer.concat([Buffer.from("89504e470d0a1a0a", "hex"), Buffer.from("icon")]);
  put(join(stage, "data", "registry", "an-app", "pictures", "os-app-icon.png"), PNG);
  put(join(stage, "data", "registry", "an-app", "pictures", "orders.json"), '{"os-app-icon":1}');
  put(join(stage, "data", "registry", "an-app", "pictures", "notes.txt"), "not a picture");
  put(join(stage, "data", "registry", "made-in-staging", "pictures", "x.png"), PNG);
  put(join(stage, "data", "registry", "an-app", "0.1.1", "manifest.toml"), 'id = "an-app"\nversion = "0.1.1"\n');
  const kept = tool("keep", "--from", install);
  const reg = join(install, "orchestrator", "registry");
  ok(
    kept.status === 0 &&
      readFileSync(join(reg, "an-app", "pictures", "os-app-icon.png")).equals(PNG) &&
      existsSync(join(reg, "an-app", "pictures", "orders.json")),
    "keep copies a picture made in staging to the install",
    kept.stdout + kept.stderr,
  );
  ok(
    !existsSync(join(reg, "an-app", "pictures", "notes.txt")) &&
      !existsSync(join(reg, "made-in-staging")) &&
      !existsSync(join(reg, "an-app", "0.1.1")),
    "…and nothing else: no other file, no app the install does not have, no version built in staging",
  );
  ok(/no new picture/.test(tool("keep", "--from", install).stdout), "keeping twice copies nothing the second time");

  const stopped = tool("stop");
  await new Promise((r) => setTimeout(r, 800));
  const gone = await fetch(`http://${ADDR}:${API}/health`)
    .then(() => false)
    .catch(() => true);
  ok(stopped.status === 0 && gone && !existsSync(stage), "stop ends both servers and deletes the copy");
} catch (e) {
  ok(false, "exception", String(e).split("\n")[0]);
} finally {
  tool("stop");
  rmSync(box, { recursive: true, force: true });
}
console.log(`\n${pass}/${pass + fail} checks passed`);
process.exit(fail ? 1 : 0);
