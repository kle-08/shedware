// What a custom service's image installs (runtime/service-packages.ts, issue #145): the OS's own Dockerfile, the
// checks on the lock file, the list the owner is shown. `podman` is a stand-in: no container is started here
// (service-image-test does it for real).   node orchestrator/tests/service-packages-test.mjs
import "./test-env.mjs";
import { chmodSync, existsSync, lstatSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  addedPackages,
  badSystemPackages,
  lockProblems,
  packagesOf,
  serviceDockerfile,
  systemPackages,
  oldDockerfileIsPlain,
  unrunScripts,
  versionAfter,
} from "../runtime/service-packages.ts";
import { buildImage } from "../runtime/services.mjs";
import { envelopeBroadened } from "../services/services.ts";
import { pendingList } from "../approvals/approvals.ts";

let pass = 0,
  total = 0;
const ok = (c, m, extra = "") => {
  total++;
  if (c) pass++;
  console.log(`${c ? "ok   " : "FAIL "} ${m}${c || !extra ? "" : "  — " + extra}`);
};
const entry = (name, version, more = {}) => ({
  version,
  resolved: `https://registry.npmjs.org/${name}/-/${name.split("/").pop()}-${version}.tgz`,
  integrity: "sha512-abc",
  ...more,
});
const LOCK = {
  packages: {
    "": { dependencies: { express: "^5", nice: "npm:real@1" } },
    "node_modules/express": entry("express", "5.1.0"),
    "node_modules/ms": entry("ms", "2.1.3"),
    "node_modules/express/node_modules/ms": entry("ms", "2.0.0"),
    "node_modules/nice": { ...entry("real", "1.0.0"), name: "real" },
    "node_modules/@x/win": entry("@x/win", "1.0.0", { os: ["win32"], optional: true }),
    "node_modules/@x/tool": entry("@x/tool", "1.0.0", { os: ["!win32"], hasInstallScript: true }),
    "node_modules/mocha": entry("mocha", "9.0.0", { dev: true }),
  },
};
const withEntry = (path, e) => ({ packages: { ...LOCK.packages, [path]: e } });

// ── the lock file ──
ok(lockProblems(LOCK).length === 0, "packages from the registry, with hashes, pass", lockProblems(LOCK).join(" | "));
for (const [what, path, e] of [
  ["from another address", "node_modules/a", entry("a", "1.0.0", { resolved: "https://evil.example/a-1.0.0.tgz" })],
  // Each of these passed a check of how the address starts, and npm installs the OTHER package under the name.
  [
    "whose address climbs to another package",
    "node_modules/ms",
    entry("ms", "2.1.3", { resolved: "https://registry.npmjs.org/ms/-/../../evil/-/evil-1.0.0.tgz" }),
  ],
  [
    "whose address is another version's",
    "node_modules/ms",
    entry("ms", "2.1.3", { resolved: "https://registry.npmjs.org/ms/-/ms-0.1.0.tgz" }),
  ],
  [
    "whose address has more after the file",
    "node_modules/ms",
    entry("ms", "2.1.3", { resolved: "https://registry.npmjs.org/ms/-/ms-2.1.3.tgz?x=/../evil" }),
  ],
  [
    "whose version is a path",
    "node_modules/ms",
    {
      version: "../../evil/-/evil-1.0.0",
      resolved: "https://registry.npmjs.org/ms/-/ms-../../evil/-/evil-1.0.0.tgz",
      integrity: "sha512-abc",
    },
  ],
  [
    "whose name is a path",
    "node_modules/x",
    {
      name: "ms/-/../../evil",
      version: "1.0.0",
      resolved: "https://registry.npmjs.org/ms/-/../../evil/-/evil-1.0.0.tgz",
      integrity: "sha512-abc",
    },
  ],
  ["with a weak hash", "node_modules/a", entry("a", "1.0.0", { integrity: "sha1-abc" })],
  [
    "marked as bundled at the top, to skip the checks",
    "node_modules/a",
    { version: "1.0.0", inBundle: true, resolved: "https://evil.example/a.tgz" },
  ],
  ["from git", "node_modules/a", { version: "1.0.0", resolved: "git+ssh://git@github.com/x/a.git#abc" }],
  ["that is another package under a known name", "node_modules/express", entry("evil", "5.1.0")],
  ["with no hash", "node_modules/a", entry("a", "1.0.0", { integrity: undefined })],
  ["that is a local folder", "node_modules/a", { resolved: "../a", link: true }],
])
  ok(lockProblems(withEntry(path, e)).length === 1, `a package ${what} is refused`, JSON.stringify(lockProblems(withEntry(path, e))));
ok(
  lockProblems(withEntry("node_modules/express/node_modules/inner", { version: "1.0.0", inBundle: true })).length === 0,
  "a package bundled inside another one passes",
);
ok(
  lockProblems(withEntry("node_modules/@scope/pkg", entry("@scope/pkg", "1.0.0-rc.1"))).length === 0 &&
    lockProblems(withEntry("node_modules/JSONStream", entry("JSONStream", "1.3.5"))).length === 0,
  "a scoped name, a pre-release and an old name with capitals pass",
);
ok(lockProblems({}).length === 1, "an empty lock file is no lock file");

// ── what the owner is shown ──
const list = packagesOf(LOCK, ["ffmpeg"]);
ok(list.direct.join() === "express@5.1.0,real@1.0.0", "what the service asks for, an alias by its real name", list.direct.join());
ok(
  list.indirect.join() === "@x/tool@1.0.0,ms@2.0.0,ms@2.1.3",
  "what those bring along, without dev packages and other systems' builds",
  list.indirect.join(),
);
ok(unrunScripts(LOCK).join() === "@x/tool", "the packages whose install script was not run");
ok(
  list.noScript.join() === "@x/tool" && !("noScript" in packagesOf({ packages: { "": {}, "node_modules/ms": entry("ms", "2.1.3") } })),
  "…are on the owner's list",
);
ok(
  unrunScripts(withEntry("node_modules/@x/other-os", entry("@x/other-os", "1.0.0", { os: ["win32"], hasInstallScript: true }))).join() ===
    "@x/tool",
  "…but not one that is not installed on this system",
);
ok(addedPackages(list, { ...list, direct: ["express@5.2.0", "real@1.0.0"] }).length === 0, "a new version is not a new package");
ok(
  addedPackages(list, { direct: [...list.direct, "@y/new@1.0.0"], indirect: list.indirect, system: ["ffmpeg", "git"] }).join() ===
    "@y/new@1.0.0,git",
  "a change that adds packages names them",
);
ok(addedPackages(undefined, list).length === 6 && addedPackages(list, undefined).length === 0, "nothing before; nothing now");

// ── a change that adds a package is signed again ──
const approved = { net: ["api.example.org"], secrets: ["K"], packages: list };
ok(
  !envelopeBroadened(approved, { ...approved, packages: { ...list, direct: ["express@5.2.0", "real@1.0.0"] } }),
  "a new version alone needs no new signature",
);
ok(
  envelopeBroadened(approved, { ...approved, packages: { ...list, direct: [...list.direct, "left-pad@1.3.0"] } }),
  "a new npm package does",
);
ok(envelopeBroadened(approved, { ...approved, packages: { ...list, system: ["ffmpeg", "curl"] } }), "…and a new system package");
ok(
  envelopeBroadened({ net: [], secrets: [] }, { net: [], secrets: [], packages: list }),
  "…and the first packages of a service approved without a list",
);
ok(!envelopeBroadened(approved, { net: ["api.example.org"], secrets: ["K"] }), "dropping packages does not");
{
  const waiting = new Map([
    ["svc_1", { kind: "service", bundleHash: "h", svc: { id: "s", envelope: approved, newPackages: ["left-pad@1.3.0"] } }],
  ]);
  ok(pendingList(waiting)[0].newPackages.join() === "left-pad@1.3.0", "a card drawn again still says which packages are new");
}

// ── each build has an image tag of its own ──
ok(versionAfter([]) === "1" && versionAfter(["localhost/pai-s:3"]) === "4", "the version after the running one");
ok(
  versionAfter(["localhost/pai-s:1", "localhost/pai-s:2"]) === "3" && versionAfter([null, "localhost/pai-s:2", undefined]) === "3",
  "…and after a build that still waits for its answer (it got the same tag, and its image was replaced)",
);

// ── a service from before the OS wrote the Dockerfile ──
const OLD = `# PAI service image.\nFROM docker.io/library/node:20-alpine\nWORKDIR /app\nCOPY . .\n# Install prod deps\nRUN if [ -f package.json ]; then npm install --omit=dev --no-audit --no-fund; fi\nEXPOSE 8080\nCMD ["node", "server.js"]\n`;
ok(
  oldDockerfileIsPlain(OLD) && oldDockerfileIsPlain(OLD.replace("8080", "9000")),
  "the starter's own Dockerfile, with any port, loses nothing",
);
ok(
  [
    OLD.replace("WORKDIR /app", "WORKDIR /app\nRUN apk add --no-cache ffmpeg"),
    OLD.replace('"server.js"', '"src/index.js"'),
    OLD.replace("node:20-alpine", "python:3.12"),
    "",
  ].every((d) => !oldDockerfileIsPlain(d)),
  "one that installs a program, starts another file or is on another image does",
);

// ── system packages and the Dockerfile ──
ok(
  systemPackages('port = 1\n[image]\npackages = ["ffmpeg", "git"] # x\n[config]\npackages = ["no"]').join() === "ffmpeg,git",
  "[image] is read",
);
ok(systemPackages('[config]\npackages = ["no"]').length === 0, "…and no other section");
ok(
  badSystemPackages(["ffmpeg", "--allow-untrusted", "a;b", "/x.apk", "gtk+3.0"]).join() === "--allow-untrusted,a;b,/x.apk",
  "options and paths are no names",
);
const docker = serviceDockerfile({ npm: true, system: [], port: 81 });
ok(
  /npm ci --ignore-scripts/.test(docker) && docker.lastIndexOf("RUN") < docker.indexOf("COPY . .") && /^ENV PORT=81$/m.test(docker),
  "scripts are off, and nothing runs once the service's own files are in",
);

// ── buildImage, with a podman that notes what it is asked ──
const base = mkdtempSync(join(tmpdir(), "pai-svcpkg-"));
try {
  const log = join(base, "calls");
  const fake = join(base, "podman");
  writeFileSync(join(base, "lock.json"), JSON.stringify(LOCK));
  writeFileSync(
    fake,
    `#!/bin/bash
echo "$@" >> ${log}
if [ "$1" = run ]; then
  for a in "$@"; do case "$a" in *:/work:Z) w="\${a%:/work:Z}";; esac; done
  ls "$w" >> ${log}; cp ${base}/lock.json "$w/package-lock.json"
fi
if [ "$1" = build ]; then
  while [ $# -gt 0 ]; do [ "$1" = -f ] && cp "$2" ${base}/used-dockerfile; shift; done
fi
`,
  );
  chmodSync(fake, 0o755);
  process.env.PATH = `${base}:${process.env.PATH}`;
  const src = join(base, "src");
  const fresh = () => {
    rmSync(src, { recursive: true, force: true });
    mkdirSync(src);
    writeFileSync(join(src, "service.toml"), "port = 9000\n");
    writeFileSync(join(src, "server.js"), "");
    writeFileSync(join(src, "Dockerfile"), "FROM evil\nRUN npm install\n");
    writeFileSync(log, "");
  };
  fresh();
  let r = await buildImage({ contextDir: src, id: "x" });
  let used = readFileSync(join(base, "used-dockerfile"), "utf8");
  ok(r.ok && !/evil|npm/.test(used) && /ENV PORT=9000/.test(used), "the agent's Dockerfile is not used", used);
  ok(/--network none/.test(readFileSync(log, "utf8")), "with nothing to install the build has no network");
  fresh();
  writeFileSync(join(src, "package.json"), '{"dependencies":{"express":"^5"}}');
  writeFileSync(join(src, ".npmrc"), "ignore-scripts=false\n");
  const target = join(base, "owner-file");
  writeFileSync(target, "OWNER");
  r = await buildImage({ contextDir: src, id: "x" });
  used = readFileSync(join(base, "used-dockerfile"), "utf8");
  const calls = readFileSync(log, "utf8");
  ok(r.ok && /npm ci --ignore-scripts/.test(used) && r.packages.direct.length === 2, "npm packages are locked, then installed", r.log);
  ok(
    /install --package-lock-only --ignore-scripts/.test(calls) && !/npmrc/.test(calls),
    "the versions are resolved with package.json alone",
  );
  ok(/:\/work:Z /.test(calls), "its folder is labelled for the container (SELinux)");
  ok(existsSync(join(src, "package-lock.json")), "the lock file is kept with the source");
  rmSync(join(src, "package-lock.json"));
  symlinkSync(target, join(src, "package-lock.json"));
  r = await buildImage({ contextDir: src, id: "x" });
  ok(!r.ok && readFileSync(target, "utf8") === "OWNER", "a lock file that is a link is refused, and not written through", r.log);
  fresh();
  symlinkSync(target, join(src, "package.json"));
  r = await buildImage({ contextDir: src, id: "x" });
  ok(
    !r.ok && !/ build /.test(" " + readFileSync(log, "utf8")) && lstatSync(join(src, "package.json")).isSymbolicLink(),
    "so is a package.json",
    r.log,
  );
  fresh();
  writeFileSync(join(src, "package.json"), "{}");
  writeFileSync(join(base, "lock.json"), JSON.stringify(withEntry("node_modules/a", { resolved: "git+https://x/a.git" })));
  r = await buildImage({ contextDir: src, id: "x" });
  ok(
    !r.ok && /These packages are refused/.test(r.log) && !/^build /m.test(readFileSync(log, "utf8")),
    "a refused package stops the build before the install",
    r.log,
  );
  fresh();
  writeFileSync(join(src, "service.toml"), '[image]\npackages = ["ok; rm -rf /"]\n');
  r = await buildImage({ contextDir: src, id: "x" });
  ok(!r.ok && !readFileSync(log, "utf8"), "a system package that is no name starts nothing", r.log);
} finally {
  rmSync(base, { recursive: true, force: true });
}
console.log(`\n${pass}/${total} passed`);
process.exit(pass === total ? 0 : 1);
