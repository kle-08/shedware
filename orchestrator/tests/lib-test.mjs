// The shared helpers in lib/: the vault read and the JSON state-file read.
import "./test-env.mjs"; // FIRST: throwaway folders + the write guard
import { mkdtempSync, writeFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { readVault, readVaultSecret, vaultFile } from "../security/vault.ts";
import { readJsonOr } from "../lib/json-file.ts";
import { loadSecret } from "../llm/llm.mjs";

let pass = 0,
  total = 0;
const ok = (cond, name) => {
  total++;
  if (cond) pass++;
  console.log(`${cond ? "ok  " : "FAIL"}  ${name}`);
};
const DIR = mkdtempSync(join(tmpdir(), "pai-lib-"));
const savedKeyDir = process.env.PAI_KEY_DIR;
process.env.PAI_KEY_DIR = DIR;
try {
  ok(vaultFile() === join(DIR, "secrets.json"), "the vault is secrets.json in the key folder");
  ok(readVault() === null && readVaultSecret("a") === null, "no vault: null, not a throw");
  process.env.PAI_ANTHROPIC_KEY = "from-env";
  ok(loadSecret("anthropic") === "from-env", "provider key: with no vault at all, the environment is used");
  writeFileSync(vaultFile(), "{ not json");
  ok(readVault() === null && readVaultSecret("a") === null, "an unreadable vault: null");
  writeFileSync(vaultFile(), JSON.stringify({ a: "s3cret", empty: "", obj: { k: 1 } }));
  ok(
    readVaultSecret("a") === "s3cret" &&
      readVaultSecret("missing") === null &&
      readVaultSecret("empty") === "" &&
      readVaultSecret("obj").k === 1,
    "a secret by name; a missing name is null; values are returned as stored",
  );
  ok(
    loadSecret("anthropic") === null && loadSecret("a") === "s3cret",
    "provider key: once a vault exists the environment is NOT consulted (B3, kept as found)",
  );
  delete process.env.PAI_ANTHROPIC_KEY;
  writeFileSync(vaultFile(), "[1,2]");
  ok(readVaultSecret("0") === 1 || readVaultSecret("0") === null, "a vault that is not an object does not throw");

  // ── changing the vault (B10) ──
  const { updateVault, VaultUnreadable } = await import("../security/vault.ts");
  const fsx = await import("node:fs");
  fsx.rmSync(vaultFile(), { force: true });
  updateVault((v) => {
    v.first = "1";
  });
  ok(
    readVaultSecret("first") === "1" && (fsx.statSync(vaultFile()).mode & 0o777) === 0o600,
    "a vault that does not exist yet is created, readable by the owner only",
  );
  updateVault((v) => {
    v.second = "2";
    delete v.first;
  });
  ok(
    readVaultSecret("second") === "2" && readVaultSecret("first") === null,
    "a change keeps what it does not touch and applies what it does",
  );
  ok(fsx.readdirSync(DIR).filter((n) => n.includes(".tmp")).length === 0, "no temporary file is left behind");
  fsx.writeFileSync(vaultFile(), '{"keep":"me", BROKEN');
  let refused = false;
  try {
    updateVault((v) => {
      v.x = "y";
    });
  } catch (e) {
    refused = e instanceof VaultUnreadable;
  }
  ok(
    refused && fsx.readFileSync(vaultFile(), "utf8") === '{"keep":"me", BROKEN',
    "a damaged vault is NOT overwritten: the change is refused and the file is left as it was",
  );
  fsx.writeFileSync(vaultFile(), "[1,2]");
  refused = false;
  try {
    updateVault(() => {});
  } catch (e) {
    refused = e instanceof VaultUnreadable;
  }
  ok(refused, "…and so is a vault that is not an object");
  fsx.rmSync(vaultFile(), { force: true });

  const f = join(DIR, "state.json");
  ok(readJsonOr(f, "fb") === "fb", "json: a missing file gives the fallback");
  writeFileSync(f, "{oops");
  ok(Array.isArray(readJsonOr(f, [])), "json: invalid JSON gives the fallback");
  writeFileSync(f, JSON.stringify({ n: 1 }));
  ok(readJsonOr(f, {}).n === 1, "json: a valid file is parsed");
  writeFileSync(f, "null");
  ok(readJsonOr(f, {}) === null, "json: a stored null is returned as null (callers that need an object add `|| {}`)");
} finally {
  if (savedKeyDir === undefined) delete process.env.PAI_KEY_DIR;
  else process.env.PAI_KEY_DIR = savedKeyDir;
  rmSync(DIR, { recursive: true, force: true });
}
// ── lib/app-caps.ts (plan step 1.3) ──
{
  const { rowCaps } = await import("../lib/app-caps.ts");
  ok(rowCaps({ caps: '{"ai":{"tier":"light"},"storage":"own"}' }).ai.tier === "light", "rowCaps: the capabilities of a registry row");
  ok(Object.keys(rowCaps(null)).length === 0 && Object.keys(rowCaps(undefined)).length === 0, "rowCaps: no row means no capabilities");
  ok(
    [{ caps: "{broken" }, { caps: "null" }, { caps: "[1]" }, { caps: '"x"' }, {}].every((r) => Object.keys(rowCaps(r)).length === 0),
    "rowCaps: text that is not a JSON object means no capabilities (it used to throw)",
  );
}

// ── lib/json-file.ts: the two helpers of plan step 1.3 ──
{
  const { writeJsonAtomic, jsonObjectIn, readJsonOr: readBack } = await import("../lib/json-file.ts");
  const fs = await import("node:fs");
  const d = fs.mkdtempSync(join(tmpdir(), "pai-json-"));
  try {
    const f = join(d, "state.json");
    writeJsonAtomic(f, { a: 1 });
    writeJsonAtomic(f, { a: 2, list: [1, 2] }, { indent: 2 });
    ok(
      readBack(f, null).a === 2 && fs.readFileSync(f, "utf8").includes('\n  "a": 2'),
      "writeJsonAtomic: the file holds the last value, with the asked indent",
    );
    ok(fs.readdirSync(d).join() === "state.json", "writeJsonAtomic: no temp file is left behind");
    writeJsonAtomic(join(d, "secret.json"), { k: "v" }, { mode: 0o600 });
    ok((fs.statSync(join(d, "secret.json")).mode & 0o777) === 0o600, "writeJsonAtomic: the asked mode is applied");
    let threw = false;
    try {
      writeJsonAtomic(join(d, "no-such-folder", "x.json"), {});
    } catch {
      threw = true;
    }
    ok(threw && readBack(f, null).a === 2, "writeJsonAtomic: a failed write throws and leaves other files alone");
  } finally {
    fs.rmSync(d, { recursive: true, force: true });
  }
  ok(
    jsonObjectIn('Sure! ```json\n{"good": true, "issues": []}\n``` done').good === true,
    "jsonObjectIn: finds the object inside prose and fences",
  );
  ok(
    jsonObjectIn("no json here") === null && jsonObjectIn("{broken") === null && jsonObjectIn('{"a": }') === null,
    "jsonObjectIn: nothing, or something that does not parse, is null",
  );
  ok(
    jsonObjectIn(null) === null && jsonObjectIn(undefined) === null && jsonObjectIn(42) === null,
    "jsonObjectIn: a missing or non-text answer is null",
  );
  ok(jsonObjectIn('{"a":{"b":[1,{"c":2}]}} trailing').a.b[1].c === 2, "jsonObjectIn: nested objects survive");
}

// ── lib/child-env.ts + container environment (AUDIT.md S16) ──
{
  const { agentEnv, agentMaySee } = await import("../lib/child-env.ts");
  const base = {
    PATH: "/usr/bin",
    HOME: "/home/x",
    LANG: "en_US.UTF-8",
    LC_ALL: "C",
    XDG_RUNTIME_DIR: "/run/user/1",
    ANTHROPIC_API_KEY: "sk-ant",
    CLAUDE_CONFIG_DIR: "/c",
    CARGO_HOME: "/cargo",
    PAI_DATA_DIR: "/data",
    PAI_AGENT_MODEL: "sonnet",
    PAI_ANTHROPIC_KEY: "sk-pai",
    PAI_PROBE_TOKEN: "tok",
    OPENAI_API_KEY: "sk-openai",
    GMAIL_CLIENT_SECRET: "gsec",
    AWS_SECRET_ACCESS_KEY: "aws",
    GITHUB_TOKEN: "gh",
    DATABASE_URL: "postgres://u:p@h/db",
  };
  const env = agentEnv({}, base);
  ok(
    env.HOME === "/home/x" &&
      env.LC_ALL === "C" &&
      env.ANTHROPIC_API_KEY === "sk-ant" &&
      env.CARGO_HOME === "/cargo" &&
      env.PAI_DATA_DIR === "/data" &&
      env.PAI_AGENT_MODEL === "sonnet",
    "agent env: what the agent needs to run is passed on",
  );
  ok(env.PATH.endsWith(":/usr/bin") && env.PATH.includes(".cargo/bin"), "agent env: cargo is on the path");
  ok(
    ![
      "OPENAI_API_KEY",
      "GMAIL_CLIENT_SECRET",
      "AWS_SECRET_ACCESS_KEY",
      "GITHUB_TOKEN",
      "DATABASE_URL",
      "PAI_ANTHROPIC_KEY",
      "PAI_PROBE_TOKEN",
    ].some((k) => k in env),
    "agent env: keys for other things, and the orchestrator's own secrets, are not",
  );
  ok(agentEnv({ OPENAI_API_KEY: "given" }, base).OPENAI_API_KEY === "given", "agent env: a key the caller gives on purpose is passed");
  ok(
    !agentMaySee("PAI_R2_SECRET") && !agentMaySee("npm_config_authToken") && agentMaySee("PAI_VIEW_RUNTIME"),
    "agent env: the rule by name",
  );

  const { containerEnv } = await import("../runtime/services.mjs");
  const ce = containerEnv({ API_KEY: "s3cret value", PORT: 8080, "BAD=NAME": "x", "also bad": "y" });
  ok(
    ce.args.join(" ") === "-e API_KEY -e PORT" && !ce.args.join(" ").includes("s3cret"),
    "container env: names on the command line, never values",
  );
  ok(
    ce.env.API_KEY === "s3cret value" && ce.env.PORT === "8080" && Object.keys(ce.env).length === 2,
    "container env: values travel in the environment; malformed names are dropped",
  );
  // A service's variables are put in podman's OWN environment. A name podman's process runs by must never get
  // there: PATH decided which file was run as "podman", on the host, outside any container.
  const taken = containerEnv({
    PATH: "/x",
    CONTAINERS_CONF_OVERRIDE: "/x",
    LD_PRELOAD: "/x",
    https_proxy: "x",
    API_KEY: "k",
    LANG: "C",
    GOOGLE_API_KEY: "g",
  });
  ok(
    taken.refused.join() === "PATH,CONTAINERS_CONF_OVERRIDE,LD_PRELOAD,https_proxy" &&
      Object.keys(taken.env).join() === "API_KEY,LANG,GOOGLE_API_KEY",
    "container env: a name podman's own process reads is refused, an ordinary one passes",
    JSON.stringify(taken),
  );
  {
    const { startService } = await import("../runtime/services.mjs");
    const { mkdtempSync, writeFileSync, existsSync, chmodSync, rmSync } = await import("node:fs");
    const { tmpdir } = await import("node:os");
    const { join } = await import("node:path");
    const bin = mkdtempSync(join(tmpdir(), "pai-fake-podman-"));
    const marker = join(bin, "ran");
    writeFileSync(join(bin, "podman"), `#!/bin/sh\necho ran > "${marker}"\n`);
    chmodSync(join(bin, "podman"), 0o755);
    const r = await startService({ id: "env-names-test", image: "none", env: { PATH: bin }, network: null, persist: false });
    ok(
      r.ok === false && /PATH/.test(String(r.error)) && !existsSync(marker),
      "a service whose variable is PATH is not started, and no program of its choosing is run as podman",
      JSON.stringify(r) + (existsSync(marker) ? " — the planted file RAN" : ""),
    );
    rmSync(bin, { recursive: true, force: true });
  }
}

// ── lib/no-links.ts (AUDIT.md S14) ──
{
  const { readPlainFile, isPlainFile, isPlainDir, findNotPlain } = await import("../lib/no-links.ts");
  const fs = await import("node:fs");
  const base = fs.mkdtempSync(join(tmpdir(), "pai-links-"));
  try {
    const secret = join(base, "secret.json");
    fs.writeFileSync(secret, '{"k":"v"}');
    fs.mkdirSync(join(base, "out", "sub"), { recursive: true });
    fs.writeFileSync(join(base, "out", "a.txt"), "plain");
    ok(
      readPlainFile(join(base, "out", "a.txt"), "utf8") === "plain" && findNotPlain(join(base, "out")) === null,
      "no-links: plain files are read, a plain tree has nothing to report",
    );
    fs.symlinkSync(secret, join(base, "out", "sub", "leak.json"));
    fs.symlinkSync(join(base, "out"), join(base, "outlink"));
    let refused = "";
    try {
      readPlainFile(join(base, "out", "sub", "leak.json"));
    } catch (e) {
      refused = e.name;
    }
    ok(refused === "NotPlain", "no-links: a link to another file is not read");
    ok(
      !isPlainFile(join(base, "out", "sub", "leak.json")) &&
        isPlainFile(join(base, "out", "a.txt")) &&
        !isPlainDir(join(base, "outlink")) &&
        isPlainDir(join(base, "out")),
      "no-links: links are not plain files or folders",
    );
    ok(findNotPlain(join(base, "out")) === join("sub", "leak.json"), "no-links: a link deep in a tree is found");

    // A bundle assembled from a worktree where the agent left a link is refused — also flows.json -> a JSON file of ours.
    process.env.PAI_REGISTRY_DIR = join(base, "registry");
    const { assembleBundle } = await import("../build/bundle.ts");
    const wt = join(base, "wt");
    fs.mkdirSync(join(wt, "src"), { recursive: true });
    fs.mkdirSync(join(wt, "web"));
    fs.writeFileSync(join(wt, "manifest.toml"), 'id = "x"\ntier = "view"\n');
    fs.writeFileSync(join(wt, "src", "lib.rs"), "// app\n");
    fs.writeFileSync(join(wt, "web", "app.js"), "export {};\n");
    fs.writeFileSync(join(wt, "app.wasm"), "\0asm");
    const spec = { id: "links-app", version: "0.1.0", runtime: "rust" };
    const good = assembleBundle(spec, join(wt, "app.wasm"), wt, join(wt, "web"));
    ok(good.startsWith(base) && fs.existsSync(join(good, "manifest.toml")), "bundle: a plain worktree is assembled (in the test folder)");
    fs.symlinkSync(secret, join(wt, "flows.json"));
    const withFlows = assembleBundle(spec, join(wt, "app.wasm"), wt, join(wt, "web"));
    ok(!fs.existsSync(join(withFlows, "web", "flows.json")), "bundle: flows.json that is a link to a JSON file is not shipped");
    fs.rmSync(join(wt, "flows.json"));
    fs.symlinkSync(secret, join(wt, "icon.svg"));
    let threw = "";
    try {
      assembleBundle(spec, join(wt, "app.wasm"), wt, join(wt, "web"));
    } catch (e) {
      threw = String(e.message);
    }
    ok(
      /contains a link/.test(threw) && !fs.existsSync(join(base, "registry", "links-app", "0.1.0")),
      "bundle: a link among the build output fails the build and leaves no bundle",
    );
  } finally {
    fs.rmSync(base, { recursive: true, force: true });
  }
}
// ── lib/secret-compare.ts (AUDIT.md S18) ──
{
  const { sameToken, privateDir } = await import("../lib/secret-compare.ts");
  const { mkdtempSync: mk, mkdirSync, statSync, symlinkSync, rmSync: rm } = await import("node:fs");
  ok(sameToken("abc123", "abc123") && !sameToken("abc124", "abc123"), "sameToken: equal strings match, a different one does not");
  ok(
    !sameToken("abc", "abc123") && !sameToken(null, "abc123") && !sameToken(undefined, "") === true,
    "sameToken: a shorter guess or a missing one never matches",
  );
  const base = mk(join(tmpdir(), "pai-priv-"));
  try {
    const fresh = privateDir(join(base, "a"));
    ok((statSync(fresh).mode & 0o777) === 0o700, "privateDir: a new folder is closed to other users");
    mkdirSync(join(base, "open"), { mode: 0o777 });
    privateDir(join(base, "open"));
    ok((statSync(join(base, "open")).mode & 0o077) === 0, "privateDir: an existing open folder is closed");
    symlinkSync(join(base, "a"), join(base, "link"));
    let refused = false;
    try {
      privateDir(join(base, "link"));
    } catch {
      refused = true;
    }
    ok(refused, "privateDir: a link in place of the folder is refused");
  } finally {
    rm(base, { recursive: true, force: true });
  }
}
console.log(`\n${pass}/${total} checks passed`);
process.exit(pass === total ? 0 : 1);
