// Flow invariants (flow-check.mjs): each rule fires on the trace shape of the bug it exists for, and a
// healthy run stays silent. Synthetic traces — no model, no server.
import "./test-env.mjs"; // FIRST: throwaway folders + the write guard
import { checkFlow, formatFindings, designProblems, designDiff, keptRatio } from "../flow-check.mjs";

let pass = 0,
  fail = 0;
const ok = (name, cond, extra = "") => {
  if (cond) pass++;
  else {
    fail++;
    console.log(`FAIL ${name} ${extra}`);
  }
};
// Events are stamped in array order here (an argument is built before the array around it), one second
// apart; `gap` on an event adds extra milliseconds before it.
const stamp = (trace) => {
  let t = 0;
  return trace.map((e) => ({ ...e, t: (t += 1000 + (e.gap || 0)) }));
};
const run = (trace) => checkFlow(stamp(trace));
const rules = (trace) => run(trace).map((f) => f.rule);
const has = (name, trace, rule) => {
  const r = rules(trace);
  ok(name, r.includes(rule), `→ [${r.join(",")}]`);
};
const clean = (name, trace) => {
  const f = run(trace);
  ok(name, f.length === 0, `→ ${formatFindings(f)}`);
};

let T = 1000;
const say = (text, extra = {}) => ({ k: "say", t: (T += 1000), text, ...extra });
const said = (reply, actions = [], results = []) => ({ k: "said", t: (T += 1000), reply, actions, results });
const sse = (ev) => ({ k: "sse", t: (T += 1000), ev });
const reply = (text, extra = {}) => sse({ type: "reply", text, ...extra });

// ── a healthy chat + build + research run ───────────────────────────────────────────────────────
const healthy = [
  say("chào"),
  reply("Chào! Cần gì cứ nói nha."),
  said("Chào! Cần gì cứ nói nha.", ["answer"], [{ tool: "answer", status: "answer" }]),
  say("làm app ghi chú"),
  reply("Ok, mình dựng app Ghi chú."),
  sse({ type: "job", app: "ghi-chu", status: "building" }),
  said("Ok, mình dựng app Ghi chú.", ["create_app"], [{ tool: "create_app", status: "queued", app_id: "ghi-chu" }]),
  sse({ type: "progress", phase: "writing", round: 0, total: 1 }),
  sse({ type: "progress", phase: "sửa lib.rs" }),
  sse({ type: "progress", phase: "chạy: cargo component build" }),
  sse({ type: "job-result", result: { status: "awaiting_approval", request_id: "r1" } }),
  sse({ type: "job", app: "ghi-chu", status: "done" }),
  sse({ type: "version", app: "ghi-chu", version: "0.1.0" }),
  say("AI dạo này có gì mới?"),
  reply("Để mình tra thử."),
  said("Để mình tra thử.", ["research"], [{ tool: "research", status: "researching" }]),
  sse({ type: "activity", item: { kind: "research", text: "Tra cứu: AI mới" } }),
  reply("Tuần này có ba tin đáng chú ý: …", { sources: [{ url: "https://example.com", title: "x" }], research_secs: 31 }),
  {
    k: "state",
    t: (T += 1000),
    building: [],
    apps: ["ghi-chu", "dong-ho"],
    workspaces: [
      {
        name: "Home",
        panels: [
          { title: "Đồng hồ", source: { app: "dong-ho" } },
          { title: "Ghi chú", source: { widget: "count", type: "note" } },
        ],
      },
    ],
    history: [
      { role: "user", text: "chào" },
      { role: "os", text: "Chào! Cần gì cứ nói nha." },
      { role: "os", text: "Ok, mình dựng app Ghi chú." },
      { role: "os", text: "Để mình tra thử." },
      { role: "os", text: "Tuần này có ba tin đáng chú ý: …" },
    ],
  },
];
clean("healthy run is silent", healthy);
ok("formatFindings on none", formatFindings([]).startsWith("✓"));

// ── agent plumbing leaking into what the owner reads ────────────────────────────────────────────
const inBuild = (...evs) => [
  sse({ type: "job", app: "a", status: "building" }),
  ...evs,
  sse({ type: "job-result", result: { status: "published" } }),
  sse({ type: "job", app: "a", status: "done" }),
];
has("bare tool name as a phase", inBuild(sse({ type: "progress", phase: "Read" })), "agent-tool-leak");
has("Grep as a phase", inBuild(sse({ type: "progress", phase: "Grep" })), "agent-tool-leak");
has("tool call in chat", [reply("Read(src/lib.rs)")], "agent-tool-leak");
has("tool with ellipsis in chat", [reply("⚙️ Read…")], "agent-tool-leak");
has("tool with a path", [reply("Read src/lib.rs")], "agent-tool-leak");
has("mcp tool name in the activity feed", [sse({ type: "activity", item: { text: "mcp__github__list_issues: xong" } })], "agent-tool-leak");
clean("prose starting with a tool-like word", [
  reply("Read the note again and tell me."),
  reply("Write me a line when you are back."),
  reply("Edit mode is on."),
]);
clean("the OS's own line for a file it finished reading", [
  sse({ type: "activity", item: { kind: "file", text: "Reading shape.png…" } }),
  sse({ type: "activity", item: { kind: "file", text: "Finished reading shape.png" } }),
]);
clean("translated phases", inBuild(sse({ type: "progress", phase: "sửa lib.rs" }), sse({ type: "progress", phase: "chạy: cargo build" })));

// ── raw model output as a reply ─────────────────────────────────────────────────────────────────
has("plan JSON in chat", [reply('{"reply":"ok","actions":[]}')], "raw-model-output");
has("fenced plan JSON in chat", [reply('```json\n{"reply":"ok"}')], "raw-model-output");
has("thinking tag in chat", [reply("<thinking>the user wants…</thinking>")], "raw-model-output");
has("plan JSON returned by /say", [say("hi"), said('{"actions":[{"tool":"answer"}]}')], "raw-model-output");
has("empty reply event", [sse({ type: "reply", text: "  " })], "empty-reply");

// ── every message gets an answer ────────────────────────────────────────────────────────────────
has("say that never returned", [say("alo")], "no-answer");
has("say with an empty reply", [say("alo"), said("")], "no-answer");
has("fallback reply", [say("alo"), said("Mình chưa hiểu ý bạn, nói lại giúp nha.")], "fallback-reply");
has(
  "fallback reply when the model could not be reached",
  [say("alo"), said("I could not reach the model: its sign-in has expired or is not valid.")],
  "fallback-reply",
);
has(
  "image attached, model says it cannot see it",
  [say("chỗ này sao rộng vậy", { files: 1 }), said("T không soi được ảnh m vừa gửi, nhưng theo hình m chỉ thì…")],
  "image-not-seen",
);
has("image attached, English", [say("why is this wide", { files: 1 }), said("I can't see the image you sent.")], "image-not-seen");
clean("image attached and described", [
  say("chỗ này sao rộng vậy", { files: 1 }),
  said("Trong ảnh thanh lọc chiếm gần nửa màn hình, mình nén nó lại."),
]);
clean("no image: the same sentence is just talk", [say("m xem ảnh được ko"), said("Hiện mình không xem được ảnh nếu bạn chưa gửi kèm.")]);

has(
  "file read that never reports back",
  [say("ảnh này là gì", { files: 1 }), said("Để mình xem ảnh.", ["read_file"], [{ tool: "read_file", status: "reading" }])],
  "file-no-answer",
);
has(
  "file read that comes back empty",
  [
    say("ảnh này là gì", { files: 1 }),
    said("Để mình xem ảnh.", ["read_file"]),
    sse({ type: "file-answer", result: { ok: true, name: "a.png", text: " " } }),
  ],
  "file-no-answer",
);
has(
  "file read that fails",
  [
    say("ảnh này là gì", { files: 1 }),
    said("Để mình xem ảnh.", ["read_file"]),
    sse({ type: "file-answer", result: { ok: false, name: "a.png", error: "timeout" } }),
  ],
  "file-no-answer",
);
clean("file read that answers as a chat reply", [
  say("ảnh này là gì", { files: 1 }),
  said("Để mình xem ảnh.", ["read_file"]),
  reply("Một hình chữ nhật đỏ."),
]);
has(
  "file read that says it could not read",
  [say("ảnh này là gì", { files: 1 }), said("Để mình xem ảnh.", ["read_file"]), reply('Mình không đọc được "a.png": timeout')],
  "image-not-seen",
);
has(
  "test-runner output pasted into chat",
  [reply('App: test tương tác KHÔNG qua — bước "{"expect":"Phán quyết"}" not found in: ‹ Tra cứu ✕ Lỗi TypeError: Failed to fetch')],
  "debug-dump-in-chat",
);
clean("a plain failure line is not a dump", [reply("Dựng Repo Assistant lỗi: builder không hoàn tất.")]);
clean("file read that answers", [
  say("ảnh này là gì", { files: 1 }),
  said("Để mình xem ảnh.", ["read_file"]),
  sse({ type: "file-answer", result: { ok: true, name: "a.png", text: "Một hình chữ nhật đỏ." } }),
]);

// ── research ────────────────────────────────────────────────────────────────────────────────────
const research = (...after) => [
  say("giá vàng hôm nay"),
  reply("Để mình tra."),
  said("Để mình tra.", ["research"], [{ tool: "research", status: "researching" }]),
  ...after,
];
has("research with no answer", research(), "research-no-answer");
has(
  "research answered with narration",
  research(reply("Let me search for the current gold price and then summarise.")),
  "thought-as-answer",
);
has(
  "research answered with narration (2)",
  research(reply("I now have enough information to answer.", { sources: [{ url: "https://e.com" }], research_secs: 12 })),
  "thought-as-answer",
);
has("research answered with the fallback", research(reply("Mình chưa hiểu, nói lại giúp nha.")), "fallback-reply");
clean("research answered", research(reply("Vàng SJC hôm nay khoảng …", { sources: [{ url: "https://e.com" }], research_secs: 20 })));
clean("research answer arriving after the next message", [
  ...research(),
  say("còn bạc?"),
  said("Bạc mình chưa tra."),
  reply("Vàng SJC hôm nay khoảng …", { sources: [{ url: "https://e.com" }], research_secs: 40 }),
]);
ok(
  "narration is a warning, not an error",
  run(research(reply("Let me search for it."))).every((f) => f.level === "warn"),
);

// ── builds: the card opens once, closes once, and the owner hears how it ended ──────────────────
has(
  "build that never finishes",
  [sse({ type: "job", app: "a", status: "building" }), sse({ type: "progress", phase: "writing" })],
  "build-never-closed",
);
has(
  "build opened twice",
  [
    sse({ type: "job", app: "a", status: "building" }),
    sse({ type: "job", app: "a", status: "building" }),
    sse({ type: "job", app: "a", status: "done" }),
  ],
  "build-opened-twice",
);
has("done without a start", [sse({ type: "job", app: "a", status: "done" })], "build-closed-unopened");
has("progress with nothing building", [sse({ type: "progress", phase: "writing" })], "progress-outside-build");
has("progress after the build closed", [...inBuild(), sse({ type: "progress", phase: "improving" })], "progress-outside-build");
has("request left building", [sse({ type: "request", id: 7, status: "building" })], "build-never-closed");
clean("request that fails and says so", [
  sse({ type: "request", id: 7, status: "building" }),
  sse({ type: "request", id: 7, status: "failed" }),
]);
clean("request that publishes", [
  sse({ type: "request", id: 7, status: "building" }),
  sse({ type: "progress", id: 7, phase: "building" }),
  sse({ type: "request", id: 7, status: "published" }),
]);
clean("two apps building at once", [
  sse({ type: "job", app: "a", status: "building" }),
  sse({ type: "job", app: "b", status: "building" }),
  sse({ type: "progress", phase: "writing" }),
  sse({ type: "job", app: "a", status: "done" }),
  sse({ type: "progress", phase: "writing" }),
  sse({ type: "job", app: "b", status: "done" }),
]);
has(
  "build ends and nobody says how",
  [
    say("sửa đồng hồ"),
    sse({ type: "job", app: "dong-ho", status: "building" }),
    said("Mình sửa ngay.", ["modify_app"], [{ tool: "modify_app", status: "queued" }]),
    sse({ type: "job", app: "dong-ho", status: "done" }),
  ],
  "build-outcome-silent",
);
clean("build outcome arriving after the next message", [
  say("sửa đồng hồ"),
  sse({ type: "job", app: "dong-ho", status: "building" }),
  said("Mình sửa ngay.", ["modify_app"], [{ tool: "modify_app", status: "queued" }]),
  say("chào"),
  said("Chào."),
  sse({ type: "version", app: "dong-ho", version: "0.1.1" }),
  sse({ type: "job", app: "dong-ho", status: "done" }),
]);
has("still building when the run went idle", [{ k: "state", t: 9e9, building: ["tin-tuc"] }], "build-never-closed");

// ── chat bubbles ────────────────────────────────────────────────────────────────────────────────
has("same reply twice in a row", [reply("Xong rồi nha."), reply("Xong rồi nha.")], "duplicate-reply");
clean("same reply minutes apart", [reply("Ok."), { k: "sse", gap: 60000, ev: { type: "reply", text: "Ok." } }]);

// ── widgets + reload ────────────────────────────────────────────────────────────────────────────
const st = (extra) => [{ k: "state", t: (T += 1000), building: [], apps: ["dong-ho"], workspaces: [], ...extra }];
has(
  "widget pointing at an app that is gone",
  st({ workspaces: [{ name: "Home", panels: [{ title: "Thời tiết", source: { app: "thoi-tiet" } }] }] }),
  "widget-missing-app",
);
has(
  "same widget twice",
  st({
    workspaces: [
      {
        name: "Home",
        panels: [
          { title: "Đồng hồ", source: { app: "dong-ho" } },
          { title: "Đồng hồ", source: { app: "dong-ho" } },
        ],
      },
    ],
  }),
  "widget-duplicate",
);
clean(
  "same widget in two spaces",
  st({
    workspaces: [
      { name: "Home", panels: [{ title: "Đồng hồ", source: { app: "dong-ho" } }] },
      { name: "Work", panels: [{ title: "Đồng hồ", source: { app: "dong-ho" } }] },
    ],
  }),
);
has(
  "reply missing from the stored thread",
  [say("chào"), said("Chào bạn."), { k: "state", t: (T += 1000), building: [], history: [{ role: "user", text: "chào" }] }],
  "reply-not-stored",
);

clean("a turn older than the stored window is not reported as lost", [
  say("an early question"),
  said("An early answer."),
  say("chào"),
  said("Chào bạn."),
  {
    k: "state",
    t: (T += 1000),
    building: [],
    history: [
      { role: "user", text: "chào" },
      { role: "os", text: "Chào bạn." },
    ],
  },
]);

clean("a build that a restart ended is not 'never closed'", [
  sse({ type: "job", app: "tip", status: "building" }),
  { k: "restart", t: (T += 1000) },
  sse({ type: "reply", text: "The build of tip was cut off when the OS restarted." }),
]);

// ── what the harness verified itself, and background reports ───────────────────────────────────
has(
  "a failed harness check is a finding",
  [{ k: "check", rule: "connector-answers", ok: false, detail: "repo → exa: timeout" }],
  "connector-answers",
);
clean("a passed harness check is silent", [{ k: "check", rule: "connector-answers", ok: true, detail: "ok" }]);
has(
  "a background report that is not stored",
  [
    say("đổi giao diện"),
    said("Ok mình dựng."),
    reply("Giao diện mới đã dựng xong."),
    { k: "state", building: [], history: [{ role: "os", text: "Ok mình dựng." }] },
  ],
  "report-not-stored",
);

// ── design drafts ───────────────────────────────────────────────────────────────────────────────
const scr = (id, text = id) => ({ id, label: id, doc: { style: "", root: { t: "div", c: [text] } } });
const draft = (extra = {}) => ({
  screens: [scr("home"), scr("detail"), scr("settings")],
  transitions: { open: "detail", gear: "settings", back: "home" },
  start: "home",
  flow: [],
  ...extra,
});
ok("a sound draft has no problems", designProblems(draft()).length === 0, designProblems(draft()).join("; "));
ok("no screens", designProblems({ screens: [] })[0] === "no screens" && designProblems(null)[0] === "no screens");
ok(
  "start that is not a screen",
  designProblems(draft({ start: "nope" })).some((x) => x.includes("start")),
);
ok(
  "transition to a screen that is gone",
  designProblems(draft({ transitions: { open: "missing" } })).some((x) => x.includes("missing")),
);
ok(
  "duplicate screen id",
  designProblems(draft({ screens: [scr("home"), scr("home")] })).some((x) => x.includes("share")),
);
ok(
  "screen with nothing to draw",
  designProblems(draft({ screens: [scr("home"), { id: "detail", doc: {} }], transitions: {} })).some((x) => x.includes("nothing to draw")),
);
ok(
  "changed naming a screen that is gone",
  designProblems(draft({ changed: ["ghost"] })).some((x) => x.includes("ghost")),
);
{
  const before = [scr("home"), scr("detail"), scr("settings")];
  const d = designDiff(before, [scr("home"), scr("detail", "new banner"), scr("settings"), scr("compare")]);
  ok(
    "a focused edit: one changed, one added, the rest untouched",
    d.changed.join() === "detail" && d.added.join() === "compare" && d.same.join() === "home,settings" && d.removed.length === 0,
  );
  const all = designDiff(before, [scr("home", "x"), scr("detail", "y"), scr("settings", "z")]);
  ok("a full redo: nothing the same", all.same.length === 0 && all.changed.length === 3);
  ok("a dropped screen is reported", designDiff(before, [scr("home")]).removed.join() === "detail,settings");
}
{
  const old = Array.from({ length: 100 }, (_, i) => `const line${i} = compute(${i});`).join("\n");
  const patched = old.replace("const line7 = compute(7);", "const line7 = compute(70);") + "\nconst extra = 1;";
  const rewritten = Array.from({ length: 100 }, (_, i) => `let other${i} = somethingElse(${i});`).join("\n");
  ok("a small patch keeps almost everything", keptRatio(old, patched) === 0.99);
  ok("a rewrite keeps nothing", keptRatio(old, rewritten) === 0);
  ok("empty old source", keptRatio("", patched) === 0);
  ok("a line duplicated in the old source is not counted twice", keptRatio("alpha beta\nalpha beta", "alpha beta") === 0.5);
}

console.log(`\nflow-check: ${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
