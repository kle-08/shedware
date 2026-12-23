// A build is installed as a preview and run for real, against the running orchestrator, before anyone signs it.
// A change or a repair that asks for MORE than the installed version was approved for must not be: its wider
// permission (a new host, images from any host) was in force during that run, with the owner's data on screen.
// This checks the rule the build uses (build/pipeline.mjs livePreviewAllowed).   node tests/preview-rule-test.mjs
import "./test-env.mjs";

const { livePreviewAllowed } = await import("../build/pipeline.mjs");

let pass = 0,
  fail = 0;
const ok = (c, m, extra = "") => {
  console.log(`${c ? "ok  " : "FAIL"}  ${m}${c || !extra ? "" : "  — " + extra}`);
  c ? pass++ : fail++;
};

const approved = { storage: "own", net: { hosts: ["api.example.com"] }, quantity: 1 };
const spec = (capabilities, extra = {}) => ({ id: "preview-rule", quantity: 1, capabilities, ...extra });

ok(livePreviewAllowed(spec({ storage: "own", net: { hosts: ["api.example.com"] } }), approved) === true, "the same permissions: run live");
ok(
  livePreviewAllowed(spec({ storage: "own", net: { hosts: ["api.example.com"] } }, { quantity: 3 }), approved) === true,
  "only a quantity changed: run live",
);
ok(livePreviewAllowed(spec({ storage: "own" }), approved) === true, "fewer permissions: run live");
ok(
  livePreviewAllowed(spec({ storage: "own", net: { hosts: ["api.example.com", "elsewhere.example"] } }), approved) === false,
  "one more host than was approved: not run live",
);
ok(
  livePreviewAllowed(spec({ storage: "own", net: { hosts: ["api.example.com"], images: "any" } }), approved) === false,
  "images from any host, which was not approved: not run live",
);
ok(
  livePreviewAllowed(spec({ storage: "own", net: { hosts: ["api.example.com"] }, notify: true }), approved) === false,
  "a new sensitive permission: not run live",
);
ok(
  livePreviewAllowed(spec({ storage: "own", net: { hosts: ["elsewhere.example"] } }), { storage: "own", quantity: 1 }) === false,
  "the network, for an app approved without it: not run live",
);
ok(
  livePreviewAllowed(spec({ storage: "own", net: { hosts: ["api.example.com"] } }), null) === true,
  "a new app (nothing approved, nothing stored): previewed as before",
);

console.log(`\n${pass}/${pass + fail} checks passed`);
process.exit(fail ? 1 : 0);
