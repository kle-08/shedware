// A custom service's image, built for real (issue #145): no install script runs, whatever the agent wrote; the
// same source installs the same versions; the service answers. Needs rootless podman and the network; no model.
//   node orchestrator/tests/service-image-test.mjs
import "./test-env.mjs";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { spawnSync } from "node:child_process";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { buildImage, podmanReady, removeProbe, startService } from "../runtime/services.mjs";

let pass = 0,
  total = 0;
const ok = (c, m, extra = "") => {
  total++;
  if (c) pass++;
  console.log(`${c ? "ok   " : "FAIL "} ${m}${c || !extra ? "" : "  — " + extra}`);
};
if (!(await podmanReady())) {
  console.log("skip  no rootless podman on this machine\n0/0 passed");
  process.exit(0);
}
const podman = (...args) => spawnSync("podman", args, { encoding: "utf8" });
const id = `imgtest${process.pid}`;
const src = mkdtempSync(join(tmpdir(), "pai-svc-image-test-"));
const put = (name, text) => writeFileSync(join(src, name), text);
const tags = [];
const build = async (version) => {
  const r = await buildImage({ contextDir: src, id, version });
  tags.push(r.tag);
  return r;
};
const inside = (tag, script) => podman("run", "--rm", "--network", "none", tag, "sh", "-c", script).stdout.trim();
try {
  put("service.toml", 'name = "T"\nport = 8099\n');
  put(
    "server.js",
    `const ms = require("ms");
require("http").createServer((q, s) => s.end(String(ms("1s")))).listen(process.env.PORT);`,
  );
  // esbuild's install script replaces its bin/esbuild (a script) by the native program: the trace looked for.
  put(
    "package.json",
    JSON.stringify({
      dependencies: { ms: "^2.1.0", esbuild: "0.25.0" },
      scripts: { postinstall: "touch /ROOT-RAN", prepare: "touch /ROOT-RAN" },
    }),
  );
  put("Dockerfile", "FROM docker.io/library/node:24-alpine\nWORKDIR /app\nCOPY . .\nRUN touch /AGENT-RAN && npm install\n");
  put(".npmrc", "ignore-scripts=false\n");
  const a = await build("1");
  ok(a.ok, "the image builds", a.log);
  ok(inside(a.tag, "ls / | grep RAN; echo done") === "done", "neither the agent's Dockerfile nor the service's own install script ran");
  ok(inside(a.tag, "head -c 2 node_modules/esbuild/bin/esbuild") === "#!", "nor a package's: esbuild's file is as published");
  ok(
    a.unrun.join() === "esbuild" && a.packages.noScript.join() === "esbuild",
    "…and the build names it, for the agent and for the owner",
    a.unrun.join(),
  );
  ok(a.packages.direct.length === 2 && a.packages.indirect.length === 1, "the list holds what is installed", JSON.stringify(a.packages));
  const lock = readFileSync(join(src, "package-lock.json"), "utf8");
  // An older version that still satisfies package.json, as if the registry had moved on since.
  put("package.json", JSON.stringify({ dependencies: { ms: "2.1.2" } }));
  const old = await build("2");
  put("package.json", JSON.stringify({ dependencies: { ms: "^2.1.0" } }));
  const again = await build("3");
  const version = `node -p "require('ms/package.json').version"`;
  ok(
    old.ok && again.ok && inside(again.tag, version) === "2.1.2",
    "built again, a service keeps the versions it had",
    inside(again.tag, version),
  );
  ok(/"integrity"/.test(lock), "the lock file has the hashes");
  // A lock file of the agent's that names one package and points at another: npm would install the other one.
  put("package.json", JSON.stringify({ name: "s", dependencies: { ms: "2.1.3" } }));
  const other = podman("run", "--rm", "docker.io/library/node:24-alpine", "npm", "view", "left-pad@1.3.0", "dist.integrity").stdout.trim();
  put(
    "package-lock.json",
    JSON.stringify({
      name: "s",
      lockfileVersion: 3,
      requires: true,
      packages: {
        "": { name: "s", dependencies: { ms: "2.1.3" } },
        "node_modules/ms": {
          version: "2.1.3",
          resolved: "https://registry.npmjs.org/ms/-/../../left-pad/-/left-pad-1.3.0.tgz",
          integrity: other,
        },
      },
    }),
  );
  const swap = await build("6");
  ok(
    /^sha512-/.test(other) && !swap.ok && /must come from/.test(swap.log),
    "a lock file that points a name at another package is refused",
    swap.log.slice(-200),
  );
  rmSync(join(src, "package-lock.json"), { force: true });
  put("package.json", JSON.stringify({ dependencies: { ms: "github:vercel/ms" } }));
  const git = await build("4");
  ok(!git.ok, "a package from git is not installed", git.log.slice(-200));
  put("package.json", JSON.stringify({ dependencies: { ms: "^2.1.0" } }));
  put("service.toml", 'name = "T"\nport = 8099\n[image]\npackages = ["jq"]\n');
  const sys = await build("5");
  ok(
    sys.ok && /^jq-/.test(inside(sys.tag, "jq --version")) && sys.packages.system.join() === "jq",
    "a named system program is installed",
    sys.log,
  );
  const s = await startService({ id, image: sys.tag, port: 8099, persist: false });
  let answer = "";
  for (let i = 0; s.ok && i < 20 && !answer; i++) {
    await new Promise((r) => setTimeout(r, 300));
    answer = await fetch(`http://127.0.0.1:${s.hostPort}/`).then(
      (r) => r.text(),
      () => "",
    );
  }
  ok(answer === "1000", "the service runs, on the port it named, with its package", s.error || answer);
} finally {
  await removeProbe(id);
  for (const tag of tags) podman("rmi", "-f", tag);
  rmSync(src, { recursive: true, force: true });
}
console.log(`\n${pass}/${total} passed`);
process.exit(pass === total ? 0 : 1);
