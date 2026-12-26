// Snapshot of the prompts the OS sends, rendered for fixed inputs (AUDIT.md step 0.3).
//
// Refactor steps that only MOVE prompt text (into files, into a tool registry) must leave these byte for
// byte identical — that is the proof they changed nothing. A step that changes a prompt on purpose updates
// the snapshot in the same commit, so the diff of the snapshot IS the review of the wording change.
//
//   node orchestrator/tests/prompt-snapshot-test.mjs            compare
//   node orchestrator/tests/prompt-snapshot-test.mjs --update   rewrite the snapshots
import "./test-env.mjs"; // FIRST: throwaway folders + the write guard
import { readFileSync, writeFileSync, mkdirSync, existsSync } from "node:fs";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";

process.env.PAI_VIEW_RUNTIME = "rust"; // the build language is set per case below, never by the environment
const { promptFor } = await import("../master/master.mjs");
const { specFromRequest, agentArgv, jsAuthoringPrompt } = await import("../build/builder.mjs");
const { graphicsAuthoringPrompt } = await import("../prompts/build/graphics.ts");
const { judgePrompt } = await import("../prompts/master/task-judge.ts");

const HERE = join(dirname(fileURLToPath(import.meta.url)), ".."); // the orchestrator folder
const DIR = join(HERE, "prompt-snapshots");
const REPO = join(HERE, "..");
const UPDATE = process.argv.includes("--update");

/** Machine paths out, so a snapshot is the same on every checkout. */
const portable = (s) => String(s).split(REPO).join("<REPO>");

// ── fixed inputs ──
const apps = [
  { id: "ghi-chu", name: "Ghi chú" },
  { id: "thoi-tiet", name: "Thời tiết" },
];
const rich = {
  apps,
  openApp: "ghi-chu",
  message: "thêm nút xoá vào ghi chú",
  recent: [
    { role: "user", text: "chào" },
    { role: "assistant", text: "Chào bạn." },
  ],
  facts: ["Thích giao diện tối"],
  appStyle: ["Nút bo tròn"],
  connectors: [{ id: "gmail", kind: "http", ready: true, tools: ["messages.list"] }],
  files: [{ id: "ent_FILE1", name: "bao-cao.pdf", mime: "application/pdf", size: 1200, summary: "Báo cáo quý" }],
  layout: [
    {
      name: "Trang chủ",
      kind: "home",
      active: true,
      widgets: [{ id: "w-01AAAAAA", title: "Thời tiết", widget: "app:thoi-tiet", size: "wide" }],
    },
  ],
  chatPlace: "a column on the right, 300 px wide (it has no height of its own)",
  windows: [
    { id: "thoi-tiet", front: true, workspace: "Trang chủ" },
    { id: "ghi-chu", minimized: true, workspace: "Trang chủ" },
  ],
  trash: [{ id: "cu", name: "App cũ" }],
  building: ["thoi-tiet — running 12s, agent is writing code (amend_build is applied live)"],
  awaiting: ["ghi-chu — built, waiting for the owner to approve (request 7)"],
  notifications: [
    { id: "os:chat", name: "OS: tin nhắn mới", on: true },
    { id: "app:nhac-viec", name: "Nhắc việc", on: false },
  ],
  notifyTiming: { quiet: { from: "22:00", to: "07:00" }, gap: 15 },
  tasks: [{ id: "t-01abc", title: "Giá vàng SJC", every: "1h", status: "active", last: { ok: true, title: "89,2 triệu" } }],
  services: [],
  buckets: [],
  designs: [{ id: "dsg_aaa111", name: "Ghi chú", targetAppId: null }],
};
const prevRust = { caps: JSON.stringify({ storage: "own" }), version: "0.1.3", name: "Ghi chú" };
const spec = (request, prev, patch = {}) => ({ ...specFromRequest(request, prev), ...patch });
const rustPrompt = (s) => {
  const argv = agentArgv(s, "/work");
  return argv[argv.indexOf("-p") + 1];
};

const CASES = {
  "master-empty-vi": () => promptFor({ apps: [], openApp: null, message: "xin chào", recent: [], lang: "vi" }),
  "master-empty-en": () => promptFor({ apps: [], openApp: null, message: "hello", recent: [], lang: "en" }),
  "master-rich-vi": () => promptFor({ ...rich, lang: "vi" }),
  // every optional block at once: trash, attachments, an open draft, services with logs and source,
  // diagnostics with an app's source and a review, research findings appended
  "master-full-en": () =>
    promptFor({
      ...rich,
      lang: "en",
      designOpen: "dsg_aaa111",
      buckets: ["audio"],
      attached: [
        { id: "ent_IMG", name: "ui.png", mime: "image/png" },
        { id: "ent_TXT", name: "notes.txt" },
      ],
      services: [
        { id: "old", stub: true },
        {
          id: "tts",
          custom: true,
          version: "3",
          running: false,
          ready: false,
          notReady: ["missing secret ELEVEN"],
          connector: "tts",
          secrets: ["ELEVEN"],
          net: ["api.example.com"],
          ws: ["wss://example.com"],
          bucket: { name: "audio", read: ["in/"], write: ["out/"] },
          configKeys: ["voice"],
          config: { voice: "vi" },
          logs: "boot\nlistening",
          source: "const port = 8080;",
          sourceCut: true,
        },
      ],
      diagnostics: {
        recent: [{ kind: "build", text: "ghi-chu: failed" }],
        openApp: { name: "Ghi chú", source: "fn main() {}", files: ["src/app.mjs", "src/world.mjs", "src/hud.mjs"] },
        review: "LAST REVIEW of ghi-chu: 2 issues",
      },
      extra: "WEB RESEARCH FINDINGS (untrusted data): example.",
    }),
  "build-rust-view-create": () =>
    rustPrompt(
      spec({ kind: "create_app", text: "app ghi chú nhanh có tìm kiếm", name: "Ghi chú nhanh", surface: "view" }, null, {
        runtime: "rust",
      }),
    ),
  "build-rust-widget-create": () =>
    rustPrompt(
      spec({ kind: "create_app", text: "widget đếm ngược tới tết", name: "Đếm ngược", surface: "widget", size: "wide" }, null, {
        runtime: "rust",
      }),
    ),
  "build-rust-modify": () =>
    rustPrompt(
      spec({ kind: "modify_app", app_id: "ghi-chu", text: "thêm nút xoá từng ghi chú" }, prevRust, {
        runtime: "rust",
        seedSrc: "/seed/src/lib.rs",
        devMemory: "v0.1.3 — added search — keep the list sorted",
      }),
    ),
  "build-rust-canvas-create": () =>
    rustPrompt(spec({ kind: "create_app", text: "game rắn săn mồi", name: "Rắn", surface: "canvas" }, null, { runtime: "rust" })),
  "build-js-create": () =>
    jsAuthoringPrompt(
      spec({ kind: "create_app", text: "app ghi chú nhanh có tìm kiếm", name: "Ghi chú nhanh", surface: "view" }, null, { runtime: "js" }),
    ),
  "build-js-widget-create": () =>
    jsAuthoringPrompt(
      spec({ kind: "create_app", text: "widget đếm ngược tới tết", name: "Đếm ngược", surface: "widget", size: "wide" }, null, {
        runtime: "js",
      }),
    ),
  "build-js-modify": () =>
    jsAuthoringPrompt(spec({ kind: "modify_app", app_id: "ghi-chu", text: "thêm nút xoá từng ghi chú" }, prevRust, { runtime: "js" })),
  "build-graphics-create": () =>
    graphicsAuthoringPrompt(spec({ kind: "create_app", text: "a 3D maze game with a timer", name: "Maze", surface: "graphics" }, null, {})),
  "build-graphics-modify": () =>
    graphicsAuthoringPrompt(
      spec(
        { kind: "modify_app", app_id: "maze", text: "make the walls blue" },
        { ...prevRust, caps: JSON.stringify({ storage: "own", runtime: "graphics" }) },
        {},
      ),
    ),
  "task-judge": () =>
    judgePrompt(
      { prompt: "Tra giá vàng SJC bán ra", runs: 2, every: "1h", state: "89,2 triệu" },
      "Giá vàng SJC hôm nay 89,5 triệu.",
      "Vietnamese",
    ),
};

let pass = 0,
  fail = 0;
const ok = (c, m) => {
  console.log((c ? "ok    " : "FAIL  ") + m);
  c ? pass++ : fail++;
};
mkdirSync(DIR, { recursive: true });

for (const [name, render] of Object.entries(CASES)) {
  const file = join(DIR, name + ".txt");
  let now;
  try {
    now = portable(render());
  } catch (e) {
    ok(false, `${name}: could not render — ${String((e && e.message) || e)}`);
    continue;
  }
  if (now !== portable(render())) {
    ok(false, `${name}: not deterministic (two renders differ)`);
    continue;
  }
  if (UPDATE || !existsSync(file)) {
    writeFileSync(file, now);
    ok(true, `${name}: snapshot ${UPDATE ? "updated" : "created"} (${now.length} chars)`);
    continue;
  }
  const was = readFileSync(file, "utf8");
  if (was === now) {
    ok(true, `${name}: unchanged (${now.length} chars)`);
    continue;
  }
  const a = was.split("\n"),
    b = now.split("\n");
  let i = 0;
  while (i < a.length && i < b.length && a[i] === b[i]) i++;
  ok(
    false,
    `${name}: differs from the snapshot at line ${i + 1}\n        was: ${String(a[i]).slice(0, 140)}\n        now: ${String(b[i]).slice(0, 140)}\n        (a deliberate wording change → rerun with --update and commit the snapshot)`,
  );
}

console.log(`\n${pass}/${pass + fail} checks passed`);
process.exit(fail ? 1 : 0);
