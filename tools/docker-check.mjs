// Checks a built Docker image of the OS by running it: no test of the repository runs inside the image, and two
// faults reached it that way (a file the image did not have, #223; a browser that could not start, #229).
//
//   docker build --network=host -t pai-os:local .
//   node tools/docker-check.mjs pai-os:local
//
// It starts a container of its own from the image, with the options of docker-compose.yml and no volume, asks
// what is below, and removes the container. It needs no model and no network beyond Docker's own.
import { execFileSync } from "node:child_process";

const IMAGE = process.argv[2];
if (!IMAGE) {
  console.error("usage: node tools/docker-check.mjs <image>");
  process.exit(2);
}
const NAME = `pai-docker-check-${process.pid}`;
/** The options of docker-compose.yml: keep the two in step. */
const OPTIONS = [
  ["--security-opt", "seccomp=unconfined"],
  ["--security-opt", "apparmor=unconfined"],
  ["--cap-add", "SYS_ADMIN"],
  ["--cap-add", "NET_ADMIN"],
  ["--shm-size", "1gb"],
].flat();
/** The starter apps of the repository (starter-apps/): each must be installed at the first start. */
const STARTERS = 6;

let passed = 0,
  failed = 0;
const ok = (cond, name, extra = "") => {
  cond ? passed++ : failed++;
  console.log(`${cond ? "ok  " : "FAIL"}  ${name}${cond || !extra ? "" : `\n      ${String(extra).trim().slice(-600)}`}`);
};
const docker = (args, opts = {}) => execFileSync("docker", args, { encoding: "utf8", stdio: ["ignore", "pipe", "pipe"], ...opts });
/** A command in the container, as the user the image runs as. @returns {{ok:boolean, out:string}} */
const inside = (cmd, timeout = 60000) => {
  try {
    return { ok: true, out: docker(["exec", NAME, "sh", "-c", cmd], { timeout }) };
  } catch (e) {
    return { ok: false, out: `${e.stdout || ""}${e.stderr || ""}` || String(e.message || e) };
  }
};
/** A module run by the image's node, from the orchestrator's folder. */
const script = (code, timeout = 120000) =>
  inside(`cd /app/orchestrator && node --input-type=module -e '${code.replace(/'/g, `'\\''`)}'`, timeout);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const until = async (probe, ms) => {
  const end = Date.now() + ms;
  for (;;) {
    const r = probe();
    if (r || Date.now() > end) return r;
    await sleep(2000);
  }
};

docker(["run", "-d", "--name", NAME, ...OPTIONS, IMAGE]);
try {
  const up = await until(
    () => script(`const r = await fetch("http://127.0.0.1:8790/health"); console.log((await r.json()).ok)`, 20000).out.trim() === "true",
    90000,
  );
  ok(up, "the OS answers /health", docker(["logs", "--tail", "30", NAME]));

  const logs = () => {
    try {
      return execFileSync("sh", ["-c", `docker logs ${NAME} 2>&1`], { encoding: "utf8" });
    } catch (e) {
      return String(e.message || e);
    }
  };
  ok(!/^\[cage\]/m.test(logs()), "it reports no problem making a cage", logs().match(/^\[cage\].*$/m)?.[0]);

  // A real cage: it writes in its folder, does not see the key folder, has no network.
  const cage = script(`
    import { sandboxRun } from "./build/sandbox.mjs";
    import { paths } from "./config/paths.ts";
    import { mkdtempSync, mkdirSync, writeFileSync } from "node:fs";
    import { tmpdir } from "node:os";
    import { join } from "node:path";
    const dir = mkdtempSync(join(tmpdir(), "check-"));
    mkdirSync(paths.keyDir(), { recursive: true });
    const secret = paths.keyDir("_docker_check");
    writeFileSync(secret, "TOPSECRET");
    const sh = "echo hi > in.txt && echo WROTE; (cat " + secret + " 2>/dev/null && echo READ) || echo HIDDEN; (getent hosts example.com >/dev/null 2>&1 && echo NET_UP) || echo NET_DOWN";
    const r = await sandboxRun("sh", ["-c", sh], { dir, net: false, timeoutMs: 20000 });
    console.log(r.out + r.err);
  `);
  ok(
    /WROTE/.test(cage.out) && /HIDDEN/.test(cage.out) && /NET_DOWN/.test(cage.out) && !/TOPSECRET/.test(cage.out),
    "a cage starts: it writes in its folder, the key folder is hidden, the network is cut",
    cage.out,
  );

  // The OS's own compile of a Rust app, on the template as a build's worktree holds it: it fetches what is
  // missing into the cargo home (the image's user must own it), then compiles in a cage with no network.
  const rust = script(
    `
    import { buildWorktree } from "./build/toolchain.ts";
    import { worktreeCargoToml } from "./build/worktree.ts";
    import { TARGETS } from "./build/env.ts";
    import { paths } from "./config/paths.ts";
    import { cpSync, readFileSync, writeFileSync } from "node:fs";
    import { join } from "node:path";
    const dir = paths.workspace("_docker_check");
    cpSync("/app/template/empty-app", dir, { recursive: true });
    writeFileSync(join(dir, "Cargo.toml"), worktreeCargoToml(readFileSync(join(dir, "Cargo.toml"), "utf8")));
    const r = await buildWorktree(dir, TARGETS[0]); // a warm build folder, as a build uses
    // The template's package is not named "app" as an app's is, so the file buildWorktree looks for is not there:
    // what counts is that the component was made.
    console.log(/Creating component .*empty_app\\.wasm/.test(String(r.log)) ? "BUILT" : "NOT BUILT\\n" + String(r.log).slice(-500));
  `,
    400000,
  );
  ok(/^BUILT/m.test(rust.out), "the OS compiles the Rust template, in a cage with no network", rust.out);

  const apps = await until(() => {
    // Folders that hold a manifest: the list of apps the shell reads is a file in the same folder.
    const n = Number(inside("ls /app/host-web/apps/*/manifest.json 2>/dev/null | wc -l").out.trim());
    return n >= STARTERS ? n : 0;
  }, 180000);
  ok(
    apps >= STARTERS,
    "the starter apps were installed at the first start",
    `${inside("ls /app/host-web/apps").out} ${
      logs()
        .match(/starter app.*$/gm)
        ?.slice(0, 3)
        .join("\n") || ""
    }`,
  );

  // Both browsers, started the way the OS starts them. The OS is root here and Chrome refuses root with its
  // sandbox on: it must run as its own ordinary user, and never with the sandbox off.
  for (const profile of ["owner", "master"]) {
    const browser = script(
      `
      import { createBrowser } from "./browser/browser.ts";
      import { readFileSync } from "node:fs";
      const b = createBrowser({ tx: (k) => k, profile: "${profile}" });
      try {
        await b.driver.start();
        const pid = b.pid();
        const uid = readFileSync("/proc/" + pid + "/status", "utf8").split("\\n").find((l) => l.startsWith("Uid:")).split("\\t")[1];
        const args = readFileSync("/proc/" + pid + "/cmdline", "utf8");
        console.log("BROWSER_STARTED uid=" + uid + (args.includes("--no-sandbox") ? " NO_SANDBOX" : ""));
      } catch (e) {
        console.log("BROWSER_FAILED " + String(e?.message || e));
      }
      b.stop();
      setTimeout(() => process.exit(0), 2000);
    `,
      90000,
    );
    const ranAs = /BROWSER_STARTED uid=(\d+)/.exec(browser.out)?.[1];
    ok(
      !!ranAs && ranAs !== "0" && !/NO_SANDBOX/.test(browser.out),
      `the ${profile === "owner" ? "owner's" : "assistant's"} browser starts, as an ordinary user, with its sandbox on`,
      browser.out,
    );
  }

  // That user has its own folders and is never let into the key folder.
  const K = "/data/.config/pai-os";
  const peek = inside(
    `su -s /bin/sh pai-browser -c '(ls ${K} >/dev/null 2>&1 && echo LISTS_KEYS); (ls ${K}/browser >/dev/null 2>&1 && echo ENTERS_KEYS); (ls ${K}/blobs >/dev/null 2>&1 && echo LISTS_BLOBS); (ls /data/.config/pai-os-browser >/dev/null 2>&1 && echo LISTS_BASE); (touch /data/.config/pai-os-browser/owner/profile/_w 2>/dev/null && echo WRITES_PROFILE); echo DONE'; stat -c %a ${K}`,
  );
  ok(
    /DONE/.test(peek.out) &&
      /WRITES_PROFILE/.test(peek.out) &&
      !/LISTS_KEYS|ENTERS_KEYS|LISTS_BLOBS|LISTS_BASE/.test(peek.out) &&
      /^700$/m.test(peek.out),
    "the browser's user writes its own profile and cannot enter the key folder, which is still mode 700",
    peek.out,
  );
} finally {
  try {
    docker(["rm", "-f", NAME]);
  } catch {
    /* already gone */
  }
}

console.log(`\n${passed}/${passed + failed} checks passed`);
process.exit(failed ? 1 : 0);
