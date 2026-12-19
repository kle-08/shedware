// config/paths.ts: defaults are where things have always been, overrides are honoured, and no other module
// builds a state path by hand.
import "./test-env.mjs"; // FIRST: throwaway folders + the write guard
import { readFileSync, readdirSync } from "node:fs";
import { homedir } from "node:os";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { sourceFiles } from "../lib/source-files.mjs";
import { paths, REPO, STATE_OVERRIDES } from "../config/paths.ts";

const HERE = join(dirname(fileURLToPath(import.meta.url)), ".."); // the orchestrator folder
let pass = 0,
  total = 0;
const ok = (cond, name) => {
  total++;
  if (cond) pass++;
  console.log(`${cond ? "ok  " : "FAIL"}  ${name}`);
};
const withEnv = (vars, fn) => {
  const saved = {};
  for (const k of Object.keys(process.env))
    if (k.startsWith("PAI_")) {
      saved[k] = process.env[k];
      delete process.env[k];
    }
  Object.assign(process.env, vars);
  try {
    return fn();
  } finally {
    for (const k of Object.keys(vars)) delete process.env[k];
    Object.assign(process.env, saved);
  }
};

withEnv({}, () => {
  ok(join(REPO, "orchestrator") === HERE, "the repository root is the folder above the orchestrator");
  ok(
    paths.registry() === join(HERE, "registry") && paths.workspace() === join(HERE, "workspace") && paths.trash() === join(HERE, "trash"),
    "defaults: registry, workspace and trash sit in the orchestrator folder",
  );
  ok(
    paths.db() === join(HERE, "orchestrator.db") && paths.webApps() === join(REPO, "host-web", "apps"),
    "defaults: database and the shell's app folder",
  );
  ok(paths.keyDir("secrets.json") === join(homedir(), ".config", "pai-os", "secrets.json"), "default: secrets live in ~/.config/pai-os");
  ok(
    paths.state("PAI_PENDING_FILE", "pending.json") === join(HERE, "registry", "pending.json"),
    "default: a state file sits in the registry",
  );
});
withEnv(
  {
    PAI_REGISTRY_DIR: "/t/reg",
    PAI_KEY_DIR: "/t/key",
    PAI_DB: "/t/x.db",
    PAI_PENDING_FILE: "/t/p.json",
    PAI_WORKSPACE_DIR: "/t/ws",
    PAI_TRASH_DIR: "/t/tr",
    PAI_WEB_APPS_DIR: "/t/wa",
  },
  () => {
    ok(
      paths.registry("a", "b") === "/t/reg/a/b" && paths.keyDir("k") === "/t/key/k" && paths.db() === "/t/x.db",
      "overrides: registry, key folder, database",
    );
    ok(
      paths.workspace() === "/t/ws" && paths.trash() === "/t/tr" && paths.webApps("r.json") === "/t/wa/r.json",
      "overrides: workspace, trash, the shell's app folder",
    );
    ok(paths.state("PAI_PENDING_FILE", "pending.json") === "/t/p.json", "a state file's own variable wins");
  },
);
withEnv({ PAI_DATA_DIR: "/t/data" }, () => {
  ok(
    paths.registry("x") === "/t/data/registry/x" &&
      paths.workspace() === "/t/data/workspace" &&
      paths.trash() === "/t/data/trash" &&
      paths.db() === "/t/data/orchestrator.db" &&
      paths.backups() === "/t/data/backups",
    "PAI_DATA_DIR moves registry, workspace, trash, database and backups together",
  );
  ok(paths.state("PAI_PENDING_FILE", "pending.json") === "/t/data/registry/pending.json", "state files follow the registry");
});
withEnv({}, () => ok(paths.backups() === join(HERE, "backups"), "default: backups sit in the orchestrator folder"));
withEnv({ PAI_DB: "/t/other/x.db" }, () => ok(paths.backups() === "/t/other/backups", "backups stay next to the database they belong to"));
withEnv({ PAI_DB: ":memory:", PAI_REGISTRY_DIR: "/t/reg" }, () =>
  ok(paths.backups() === "/t/reg/.backups", "an in-memory database keeps its backups with its registry"),
);
withEnv({ PAI_DB: "/t/other/x.db", PAI_BACKUP_DIR: "/t/b" }, () => ok(paths.backups() === "/t/b", "PAI_BACKUP_DIR wins"));
{
  let threw = false;
  try {
    paths.state("PAI_NOT_LISTED", "x.json");
  } catch {
    threw = true;
  }
  ok(threw, "an override variable that is not documented in STATE_OVERRIDES is refused");
}

// no module builds these locations itself any more
const sources = sourceFiles().filter((f) => f !== "config/paths.ts");
const byHand =
  /join\((REPO|HERE), "orchestrator"?,? ?"(registry|workspace|trash|backups)"|join\(HERE, "(registry|workspace|trash|backups)"|homedir\(\), "\.config", "pai-os"|orchestrator\.db/;
const strays = sources.filter((f) => byHand.test(readFileSync(join(HERE, f), "latin1")));
// …and nothing writes into the shell's folder by a fixed path: a test's throwaway keys once replaced the public
// keys the real shell trusts this way (2026-12-12).
const intoShell = sources.filter((f) => /join\(REPO, "host-web", "(keys|system|apps)"/.test(readFileSync(join(HERE, f), "latin1")));
ok(
  intoShell.length === 0,
  `no module addresses host-web/keys, /system or /apps by a fixed path${intoShell.length ? ": " + intoShell.join(", ") : ""}`,
);
withEnv({ PAI_WEB_APPS_DIR: "/t/x/web-apps" }, () =>
  ok(paths.webRoot("keys") === "/t/x/keys", "redirecting the apps folder also redirects the shell's keys and config"),
);
withEnv({}, () => ok(paths.webRoot("keys") === join(REPO, "host-web", "keys"), "default: the shell's keys are in host-web/keys"));
ok(strays.length === 0, `no module builds a state path by hand${strays.length ? ": " + strays.join(", ") : ""}`);
const used = new Set(
  sources.flatMap((f) => [...readFileSync(join(HERE, f), "latin1").matchAll(/paths\.state\("(PAI_[A-Z_]+)"/g)].map((m) => m[1])),
);
const unused = Object.keys(STATE_OVERRIDES).filter((k) => !used.has(k));
ok(unused.length === 0, `every documented override is used${unused.length ? " — unused: " + unused.join(", ") : ""}`);

console.log(`\n${pass}/${total} checks passed`);
process.exit(pass === total ? 0 : 1);
