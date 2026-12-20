// Work that rewrites an installed app with nobody watching (the nightly improvement pass, a self-repair) needs
// a real build agent. The stand-in builder of an orchestrator started without AGENT=1 does not edit an app: it
// writes the starter template over it. Run: node orchestrator/tests/unattended-agent-test.mjs
import "./test-env.mjs"; // FIRST: throwaway folders + the write guard
import { readFileSync } from "node:fs";
import { join } from "node:path";

let pass = 0,
  fail = 0;
const ok = (c, m) => {
  console.log((c ? "ok    " : "FAIL  ") + m);
  c ? pass++ : fail++;
};

const { createOrchestrator } = await import("../server.mjs");
const o = createOrchestrator({ useAgent: false });

const night = await o.runNightly();
ok(night && night.skipped === "no_agent", "without a build agent the nightly pass does not run");

const heal = await o.healApp({ app_id: "some-app", error: "boom" });
ok(heal.status === "no_agent" && heal.app === "some-app", "…and a runtime error report starts no self-repair");

const activity = readFileSync(join(process.env.PAI_REGISTRY_DIR, "activity.log"), "utf8");
ok(/without a build agent/.test(activity) && /some-app/.test(activity), "both are said in the activity feed");

// The stand-in builder really is not an editor: this is the reason for the rule above.
const mock = readFileSync(new URL("../build/mock-builder.ts", import.meta.url), "utf8");
ok(
  /template", "app-template", "src", "lib\.rs"/.test(mock) && /writeFileSync\(join\(worktree, "src", "lib\.rs"\), src\)/.test(mock),
  "the stand-in builder writes the template over src/lib.rs, whatever was there",
);

console.log(`\n${pass}/${pass + fail} checks passed`);
process.exit(fail ? 1 : 0);
