// A change to a service, from the build's answer to what the owner is asked (services/services.ts
// runServiceBuild; review of #159). The build itself is a stand-in: no agent, no container.
//   node orchestrator/tests/service-change-test.mjs
import "./test-env.mjs";
import { readFileSync, writeFileSync } from "node:fs";
import { paths } from "../config/paths.ts";
import { makeT } from "../i18n/i18n.mjs";
import { MESSAGES } from "../i18n/messages/server.mjs";
import { serviceBuildPrompt } from "../prompts/build/service.ts";
import { nextVersion } from "../runtime/services.mjs";
import { imageSetupReplaced } from "../services/services.ts";

let pass = 0,
  total = 0;
const ok = (c, m, extra = "") => {
  total++;
  if (c) pass++;
  console.log(`${c ? "ok   " : "FAIL "} ${m}${c || !extra ? "" : "  — " + extra}`);
};

// ── what the agent is told, also when it changes an existing service ──
for (const modify of [false, true]) {
  const p = serviceBuildPrompt("x", "", modify);
  ok(
    /Node 24 on Alpine/.test(p) && /node server\.js/.test(p) && /A Dockerfile here is NOT read/.test(p),
    `${modify ? "a change" : "a new service"} is told what the container is and how it is started`,
  );
}

// ── the version of a build counts the builds that wait ──
const ID = "svc-change";
writeFileSync(
  paths.registry("services.json"),
  JSON.stringify({ [ID]: { image: `localhost/pai-${ID}:1`, envelope: { net: [], secrets: [] } } }),
);
ok(
  nextVersion(ID) === "2" && nextVersion(ID, [`localhost/pai-${ID}:2`]) === "3",
  "a second build made before the first is answered gets its own tag",
);

// ── a service from before the OS wrote the Dockerfile is signed again at its first change ──
const old = { net: [], secrets: [] };
ok(imageSetupReplaced(old, "own"), "one with a Dockerfile of its own: what it installed may be gone");
ok(imageSetupReplaced(old, "none"), "one whose Dockerfile is no longer in the source: not known, so asked");
ok(!imageSetupReplaced(old, "plain"), "one with the starter's Dockerfile loses nothing: not asked for that");
ok(
  !imageSetupReplaced({ ...old, built: "os" }, "none") && !imageSetupReplaced(undefined, "own"),
  "a service the OS built, or a new one: not asked for that",
);

// ── the build reports which Dockerfile the stored source held, and marks its envelope ──
{
  const src = readFileSync(new URL("../build/service-build.mjs", import.meta.url), "utf8");
  ok(
    /envelope\.built = "os"/.test(src) && /return \{ ok: true, id, image: tag, port, envelope, seedDockerfile \}/.test(src),
    "(read) the build marks what it built and reports the old Dockerfile",
  );
}
console.log(`\n${pass}/${total} passed`);
process.exit(pass === total ? 0 : 1);
