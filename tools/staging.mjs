#!/usr/bin/env node
// A second instance of the OS, on a COPY of an install's data, running THIS checkout's code: to try a branch
// with real apps before it is merged, without touching the install.
//
//   node tools/staging.mjs start --from <the install's checkout> [--keys <its key folder>] [--mock]
//   node tools/staging.mjs status
//   node tools/staging.mjs keep  --from <the install's checkout>     pictures made in staging, copied to the install
//   node tools/staging.mjs publish <app id> --from <the install's checkout>   an app built in staging, installed
//                                                                    in the install: its newest version and its
//                                                                    pictures, no data, no earlier versions
//   node tools/staging.mjs stop                                      ends it and deletes the copy
//
// What "start" does: copies the install's registry, database, installed apps and key folder into a folder of
// its own, then starts the orchestrator and the shell of the checkout this file is in, on another loopback
// address (127.0.0.2 by default, same two ports), so the shell there finds its own orchestrator and the
// browser treats it as another site. Open the address it prints.
//
// What the copy leaves out or turns off, so the second instance does nothing a second time and cannot reach
// what is not on this machine:
//   - paired devices: the first browser that opens staging pairs itself, no code needed;
//   - the built-in browsers' profiles: both start empty, signed in nowhere;
//   - the cloud file store's credentials: files are looked for in a local folder (and not found);
//   - background jobs (PAI_NO_JOBS), container services (PAI_NO_SERVICES), notifications to devices.
// What it does NOT isolate: model and image requests are real and cost real money (the copy has its own
// ledger); an app that holds credentials for an outside service or bucket reaches the real one.
import { spawn, spawnSync } from "node:child_process";
import { cpSync, existsSync, mkdirSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync, lstatSync, openSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const CODE = resolve(fileURLToPath(new URL("..", import.meta.url)));
const argv = process.argv.slice(2);
const cmd = argv[0] || "";
const opt = (name, fallback = "") => {
  const i = argv.indexOf("--" + name);
  return i >= 0 && argv[i + 1] && !argv[i + 1].startsWith("--") ? argv[i + 1] : fallback;
};
const has = (name) => argv.includes("--" + name);
const STAGE = resolve(opt("stage", join(tmpdir(), "shedware-staging")));
const ADDR = opt("addr", "127.0.0.2");
const WEB_PORT = Number(opt("web-port", "8787"));
const ORCH_PORT = Number(opt("orch-port", "8790"));
const STATE = join(STAGE, "staging.json");
const die = (m) => {
  console.error("staging: " + m);
  process.exit(1);
};
const alive = (pid) => {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
};
const readState = () => {
  try {
    return JSON.parse(readFileSync(STATE, "utf8"));
  } catch {
    return null;
  }
};
const fromOf = () => {
  const from = resolve(opt("from") || die("--from <the install's checkout> is needed"));
  if (!existsSync(join(from, "orchestrator")) || !existsSync(join(from, "host-web"))) die(`${from} is not a checkout of the OS`);
  return from;
};

/** A consistent copy of a database another process has open. */
const copyDatabase = async (src, dest) => {
  try {
    const { DatabaseSync } = await import("node:sqlite");
    const db = new DatabaseSync(src, { readOnly: true });
    db.exec(`VACUUM INTO '${dest.replaceAll("'", "''")}'`);
    db.close();
  } catch {
    for (const tail of ["", "-wal", "-shm"]) if (existsSync(src + tail)) cpSync(src + tail, dest + tail);
  }
};

/** The variables of an env file, without the ones that say where things are or who may connect. */
const envFrom = (file) => {
  const out = {};
  if (!file || !existsSync(file)) return out;
  for (const line of readFileSync(file, "utf8").split("\n")) {
    const m = /^\s*(?:export\s+)?([A-Za-z_][A-Za-z0-9_]*)=(.*)$/.exec(line);
    if (!m) continue;
    const name = m[1];
    if (/^(PORT|HOST|PAI_DB|PAI_AUTH|PAI_.*_(DIR|FILE|LOG|PREFS|PUB|STATE|HOMES))$/.test(name)) continue;
    out[name] = m[2].trim().replace(/^(["'])(.*)\1$/, "$2");
  }
  return out;
};

const start = async () => {
  const from = fromOf();
  if (from === CODE) die("--from is this checkout: staging runs THIS checkout's code on a copy of ANOTHER checkout's data");
  const st = readState();
  if (st && (alive(st.orch) || alive(st.web))) die(`already running (${st.url}); stop it first`);
  const keys = resolve(opt("keys", join(homedir(), ".config", "pai-os")));
  rmSync(STAGE, { recursive: true, force: true });
  mkdirSync(join(STAGE, "data"), { recursive: true });
  mkdirSync(join(STAGE, "web"), { recursive: true });

  // ── the copy ──
  const live = join(from, "orchestrator");
  if (existsSync(join(live, "registry"))) cpSync(join(live, "registry"), join(STAGE, "data", "registry"), { recursive: true });
  else mkdirSync(join(STAGE, "data", "registry"), { recursive: true });
  if (existsSync(join(live, "orchestrator.db"))) await copyDatabase(join(live, "orchestrator.db"), join(STAGE, "data", "orchestrator.db"));
  for (const part of ["apps", "keys", "system"])
    if (existsSync(join(from, "host-web", part))) cpSync(join(from, "host-web", part), join(STAGE, "web", part), { recursive: true });
  // Not the built-in browsers' folders: the first browser that opens staging pairs with no code, and would find the
  // owner signed in to their real accounts.
  const signedIn = [join(keys, "browser"), join(keys, "browser-master")];
  if (existsSync(keys)) cpSync(keys, join(STAGE, "keys"), { recursive: true, filter: (src) => !signedIn.includes(src) });
  else mkdirSync(join(STAGE, "keys"), { recursive: true });
  // No device is paired in the copy: the first browser to open it becomes its device.
  for (const f of ["device.pub", "devices.json"]) rmSync(join(STAGE, "data", "registry", f), { force: true });
  // The cloud file store is not reached from the copy: its credentials are taken out of the copy's vault.
  const vault = join(STAGE, "keys", "secrets.json");
  if (existsSync(vault)) {
    try {
      const v = JSON.parse(readFileSync(vault, "utf8"));
      if (v && typeof v === "object" && "r2" in v) {
        delete v.r2;
        writeFileSync(vault, JSON.stringify(v, null, 2), { mode: 0o600 });
      }
    } catch {
      /* not JSON: left as it is */
    }
  }

  // ── the two servers, from THIS checkout ──
  const env = {
    ...process.env,
    ...envFrom(has("no-env-file") ? "" : opt("env-file", join(homedir(), ".config", "systemd", "user", "pai-os.env"))),
    PAI_DATA_DIR: join(STAGE, "data"),
    PAI_KEY_DIR: join(STAGE, "keys"),
    PAI_WEB_DIR: join(STAGE, "web"),
    PAI_BLOB_DIR: join(STAGE, "blobs"),
    PAI_SHOTS_DIR: join(STAGE, "shots"),
    PAI_NO_SERVICES: "1",
    PAI_NO_JOBS: "1",
    PAI_PUSH_PER_DAY: "0",
    PORT: String(ORCH_PORT),
    HOST: ADDR,
  };
  for (const k of Object.keys(env))
    if (/^PAI_(DB|.*_FILE|REGISTRY_DIR|WORKSPACE_DIR|TRASH_DIR|WEB_APPS_DIR|BACKUP_DIR|SCHED_DIR|DESIGNS_DIR)$/.test(k)) delete env[k];
  delete env.PAI_AUTH;
  // Installed apps have a variable of their own (config/paths.ts): PAI_WEB_DIR alone leaves them in the folder
  // of the checkout the code runs from, while the shell started below serves the copy. An app approved in
  // staging was then installed where its shell never looked, and the old version stayed on screen.
  env.PAI_WEB_APPS_DIR = join(STAGE, "web", "apps");
  mkdirSync(env.PAI_WEB_APPS_DIR, { recursive: true });
  if (has("mock")) delete env.AGENT;
  else env.AGENT = "1";
  const run = (name, cwd, args, extra = {}) => {
    const log = openSync(join(STAGE, name + ".log"), "a");
    const p = spawn(process.execPath, args, { cwd, env: { ...env, ...extra }, detached: true, stdio: ["ignore", log, log] });
    p.unref();
    return p.pid;
  };
  const orch = run("orchestrator", join(CODE, "orchestrator"), ["run.mjs"]);
  const web = run("web", join(CODE, "host-web"), ["serve.mjs", String(WEB_PORT)], { HOST: ADDR });
  const url = `http://${ADDR}:${WEB_PORT}`;
  writeFileSync(
    STATE,
    JSON.stringify({ orch, web, url, api: `http://${ADDR}:${ORCH_PORT}`, from, code: CODE, started: new Date().toISOString() }, null, 2),
  );

  let health = null;
  for (let i = 0; i < 40 && !health; i++) {
    await new Promise((r) => setTimeout(r, 500));
    health = await fetch(`http://${ADDR}:${ORCH_PORT}/health`)
      .then((r) => r.json())
      .catch(() => null);
    if (!alive(orch)) break;
  }
  if (!health || !health.ok) {
    console.error(`staging: the orchestrator did not come up; its log is ${join(STAGE, "orchestrator.log")}`);
    process.exit(1);
  }
  console.log(`staging is up: ${url}`);
  console.log(`  code:  ${CODE}`);
  console.log(`  data:  a copy of ${from}, in ${STAGE}`);
  console.log(`  builder: ${env.AGENT === "1" ? "the real agent (model requests cost money)" : "mock"}`);
  console.log(`  open the address in a browser on this machine; the first browser pairs itself.`);
};

const stop = () => {
  const st = readState();
  if (!st) {
    rmSync(STAGE, { recursive: true, force: true });
    return console.log("staging: not running");
  }
  for (const pid of [st.web, st.orch]) {
    if (!alive(pid)) continue;
    try {
      process.kill(pid, "SIGTERM");
    } catch {
      /* gone meanwhile */
    }
  }
  rmSync(STAGE, { recursive: true, force: true });
  console.log("staging: stopped, and its copy of the data is deleted");
};

const status = () => {
  const st = readState();
  if (!st) return console.log("staging: not running");
  console.log(`staging: ${alive(st.orch) && alive(st.web) ? "running" : "NOT running (stale folder: stop it)"}  ${st.url}`);
  console.log(`  code ${st.code}\n  data copied from ${st.from} at ${st.started}`);
};

/** Pictures made in staging (an app's own, its icon among them) go to the install: files only, apps it has. */
const keep = () => {
  const from = fromOf();
  const src = join(STAGE, "data", "registry");
  const dest = join(from, "orchestrator", "registry");
  if (!existsSync(src)) die("no staging data (start it first)");
  const same = (a, b) => existsSync(b) && statSync(a).size === statSync(b).size && readFileSync(a).equals(readFileSync(b));
  const kept = [];
  for (const app of readdirSync(src)) {
    const pics = join(src, app, "pictures");
    if (!/^[a-z0-9][a-z0-9-]{0,39}$/.test(app) || !existsSync(pics) || !lstatSync(pics).isDirectory()) continue;
    if (!existsSync(join(dest, app))) continue; // an app the install does not have: nothing to give it pictures for
    for (const name of readdirSync(pics)) {
      const file = join(pics, name);
      if (!lstatSync(file).isFile() || !(/^[a-z0-9][a-z0-9-]{0,39}\.png$/.test(name) || name === "orders.json")) continue;
      if (same(file, join(dest, app, "pictures", name))) continue;
      mkdirSync(join(dest, app, "pictures"), { recursive: true });
      cpSync(file, join(dest, app, "pictures", name));
      if (name !== "orders.json") kept.push(`${app}/${name}`);
    }
  }
  console.log(
    kept.length ? `staging: ${kept.length} picture(s) copied to the install:\n  ${kept.join("\n  ")}` : "staging: no new picture to copy",
  );
};

/**
 * An app built (or changed) in staging goes to the install: the newest version staging has, published there
 * the way a build publishes it (signed by the install's agent key, recorded, installed, put in the app's source
 * history), with the pictures the OS drew for it. Nothing else comes along: no data the app stored, no earlier
 * versions, no build conversation. The install gets it fresh.
 *
 * It runs with the INSTALL's own code and default folders, in a process that is given nothing of this one's
 * environment, so it cannot write into the staging copy by mistake. Graphics apps only for now: their record
 * (one capability, one kind) can be written from the manifest alone.
 */
const publish = () => {
  const app = argv[1] || "";
  if (!/^[a-z0-9][a-z0-9-]{0,39}$/.test(app)) die("usage: node tools/staging.mjs publish <app id> --from <the install's checkout>");
  const from = fromOf();
  const src = join(STAGE, "data", "registry", app);
  if (!existsSync(src)) die(`staging has no app "${app}" (start staging and build it there first)`);
  const versions = readdirSync(src)
    .filter((n) => /^\d+\.\d+\.\d+$/.test(n))
    .sort((a, b) => a.localeCompare(b, undefined, { numeric: true }));
  const version = versions.at(-1);
  if (!version) die(`staging has no published version of "${app}"`);
  const bundle = join(src, version);
  const manifest = existsSync(join(bundle, "manifest.toml")) ? readFileSync(join(bundle, "manifest.toml"), "utf8") : "";
  if (!/^tier\s*=\s*"graphics"/m.test(manifest) || !existsSync(join(bundle, "web", "app.mjs")))
    die(`"${app}" is not a graphics app: only graphics apps can be brought over for now`);
  const script = `
    import { cpSync, existsSync, lstatSync, mkdirSync, readFileSync, readdirSync, rmSync } from "node:fs";
    import { join } from "node:path";
    const { APP: ID, VERSION, BUNDLE, PICTURES } = process.env;
    const { paths } = await import("./config/paths.ts");
    const { WEB_APPS } = await import("./build/env.ts");
    const where = { database: paths.db(), registry: paths.registry(ID), web: WEB_APPS };
    for (const [k, p] of Object.entries(where)) if (String(p).includes("shedware-staging")) throw new Error(k + " is the staging copy: " + p);
    const have = existsSync(where.registry) ? readdirSync(where.registry).filter((n) => /^\\d+\\.\\d+\\.\\d+$/.test(n)) : [];
    if (have.includes(VERSION)) throw new Error("the install already has " + ID + " " + VERSION);
    const { openDb } = await import("./storage/db.mjs");
    const { publishBundle } = await import("./build/publish.ts");
    const { signAs, sha256sums } = await import("./security/keys.mjs");
    const { bundleFiles } = await import("./build/bundle.ts");
    const db = openDb(where.database);
    const before = db.latestVersion(ID)?.version || null;
    const newer = (a, b) => a.localeCompare(b, undefined, { numeric: true }) > 0;
    if (before && !newer(VERSION, before)) throw new Error("the install has " + ID + " " + before + ", which is not older than " + VERSION);
    const toml = readFileSync(join(BUNDLE, "manifest.toml"), "utf8");
    const nameOf = (lang) => (toml.match(new RegExp("^name\\\\s*=.*\\\\b" + lang + "\\\\s*=\\\\s*\\"([^\\"]*)\\"", "m")) || [])[1] || "";
    // The pictures first: the install draws the app's icon and its scenes from them.
    if (existsSync(PICTURES)) {
      mkdirSync(join(where.registry, "pictures"), { recursive: true });
      for (const name of readdirSync(PICTURES)) {
        if (!lstatSync(join(PICTURES, name)).isFile() || !(/^[a-z0-9][a-z0-9-]{0,39}\\.png$/.test(name) || name === "orders.json")) continue;
        cpSync(join(PICTURES, name), join(where.registry, "pictures", name));
      }
    }
    const bundleDir = join(where.registry, VERSION);
    cpSync(BUNDLE, bundleDir, { recursive: true });
    for (const f of ["SHA256SUMS", "SIGNATURES"]) rmSync(join(bundleDir, f), { force: true });
    const spec = {
      id: ID,
      version: VERSION,
      nameVi: (before && db.appName(ID)) || nameOf("vi") || nameOf("en") || ID,
      nameEn: nameOf("en") || ID,
      runtime: "graphics",
      tier: "graphics",
      capabilities: /^storage\\s*=\\s*"own"/m.test(toml) ? { storage: "own" } : {},
      isModify: !!before,
      changeText: "a version built and tried in a staging instance, brought to the install",
    };
    const r = publishBundle(db, spec, bundleDir, { agent: signAs("agent", sha256sums(bundleFiles(bundleDir))) });
    console.log("staging: " + ID + " " + (before ? before + " -> " : "(new) ") + db.latestVersion(ID)?.version + " is installed in the install, signed by its " + r.signedBy + " key");
    console.log("  not brought over: what the app stored, earlier versions, the build conversation");
    console.log("  an install that is running shows it after a restart");
  `;
  const r = spawnSync(process.execPath, ["--input-type=module", "-e", script], {
    cwd: join(from, "orchestrator"),
    // Nothing of this process's environment: the install's code then uses the install's own folders.
    env: { PATH: process.env.PATH, HOME: process.env.HOME, APP: app, VERSION: version, BUNDLE: bundle, PICTURES: join(src, "pictures") },
    stdio: ["ignore", "inherit", "pipe"],
    encoding: "utf8",
  });
  if (r.status !== 0) {
    const why = String(r.stderr || "")
      .split("\n")
      .find((l) => /Error: /.test(l));
    die(`"${app}" was not brought over: ${why ? why.replace(/^.*Error: /, "") : String(r.stderr || "").slice(-400)}`);
  }
};

if (cmd === "start") await start();
else if (cmd === "stop") stop();
else if (cmd === "status") status();
else if (cmd === "keep") keep();
else if (cmd === "publish") publish();
else
  die("usage: node tools/staging.mjs start|status|keep|publish <app id>|stop [--from <the install's checkout>] (see the top of this file)");
