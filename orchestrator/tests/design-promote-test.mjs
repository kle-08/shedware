// A design the owner approved is built as the kind of app that was drawn: a view app. The build's request
// carries the whole mock as text, and with no surface given the build chose one by looking for words in that
// text ("vẽ", "nét" …): an app designed as a form was built as a canvas game.
// Run: node orchestrator/tests/design-promote-test.mjs
import "./test-env.mjs"; // FIRST: throwaway folders + the write guard
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const dir = mkdtempSync(join(tmpdir(), "pai-design-promote-"));
process.env.PAI_DESIGNS_DIR = dir;
const { createDesignDrafts } = await import("../design/drafts.ts");
const { specFromRequest } = await import("../build/spec.ts");

let pass = 0,
  fail = 0;
const ok = (c, m) => {
  console.log((c ? "ok    " : "FAIL  ") + m);
  c ? pass++ : fail++;
};
const started = [];
const drafts = createDesignDrafts({
  db: {},
  entities: { query: () => ({ items: [] }), get: () => ({ entity: null }) },
  broadcast: () => {},
  builds: {},
  startBuild: (req) => (started.push(req), { tool: req.kind, status: "building" }),
  tx: (k) => k,
});
try {
  // Words a form's mock can easily hold, each of which the build's word list takes for a game.
  const screens = [{ id: "new", title: "Tạo issue", html: "<p>Nét mảnh, nén gọn. Bấm để vẽ nhãn.</p><button>Tạo</button>" }];
  const made = drafts.handleDesignSave({ name: "Tạo Issue", spec: "một form tạo issue", screens });
  const r = drafts.handleDesignPromote({ id: made.id });
  const req = started[0];
  ok(r.ok && req.kind === "create_app" && /Nét mảnh/.test(req.text), "an approved design starts a build that carries the mock");
  const withoutSurface = specFromRequest({ ...req, surface: undefined }, undefined);
  ok(withoutSurface.canvas === true, "(the mock's own words would make the build choose a canvas game)");
  ok(req.surface === "view", "the build is asked for a view app, which is what was drawn");
  const spec = specFromRequest(req, undefined);
  ok(
    spec.canvas === false && spec.tier === "view" && spec.template !== "canvas-template",
    "so it is built as a view app, not from the game template",
  );

  // A design for an installed app is a change to that app: its kind is the app's own, and a tile stays a tile.
  const change = drafts.handleDesignSave({ name: "Ghi chú", targetAppId: "ghi-chu", spec: "thêm nhãn", screens });
  drafts.handleDesignPromote({ id: change.id });
  ok(
    started[1].kind === "modify_app" && started[1].app_id === "ghi-chu" && started[1].surface === undefined,
    "a design for an installed app names no surface: a change keeps what the app is",
  );
} finally {
  rmSync(dir, { recursive: true, force: true });
}
console.log(`\n${pass}/${pass + fail} checks passed`);
process.exit(fail ? 1 : 0);
