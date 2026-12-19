// Flow invariants: rules every chat turn / build / widget change must obey, checked over a recorded TRACE
// of what the shell saw (the owner's /say calls + the SSE events). Pure and model-free, so a recorded trace
// (a playthrough run, or a bug someone captured) replays here for free on every commit.
//
// Trace = array of events, oldest first:
//   { k: "say",   t, text, files?: number, open?: string }        the owner sent a message
//   { k: "said",  t, reply, actions: [tool…], results: [{tool,status}…] }   /say returned
//   { k: "sse",   t, ev: {type, …} }                               one event from GET /events
//   { k: "check", t, rule, ok, detail }                              something the harness verified itself
//   { k: "state", t, building: [appId…], workspaces: […], apps: [appId…], history: [{role,text}…] }
//                                                                   a snapshot taken once the run is idle
// checkFlow(trace) -> [{ rule, level: "error"|"warn", t, detail }]

// Names of the coding agent's own tools. Seen in a phase label or a chat line, they are plumbing leaking out.
const AGENT_TOOLS =
  /^[^\p{L}]*(?:Read|Grep|Glob|Bash|Edit|MultiEdit|Write|Task|Agent|TodoWrite|WebSearch|WebFetch|ToolSearch|NotebookEdit|mcp__[\w-]+)(?=\s*$|\s*[(:…]|\s*\.\.\.|\s+\S*[\/.]\S)/u;
// A reply that is the model's raw output instead of what it meant to say.
const RAW_PLAN = /^\s*(?:```(?:json)?\s*)?\{\s*"(?:reply|actions|tool)"\s*:|<\/?(?:thinking|antml|function_calls|invoke)\b/i;
// A reply that narrates what the model is about to do, and nothing else.
const THOUGHT_OPENERS =
  /^\s*(?:let me\b|i(?:'ll| will| need to| should| am going to)\b|first,? i\b|the user\b|looking at\b|now i\b|okay,? (?:so|let)\b|i now have\b|based on (?:my|the) search\b)/i;
// Test-runner or stack output pasted into a chat line: a JSON fragment, an exception name, a stack frame.
const DEBUG_DUMP = /\{\s*"[\w-]+"\s*:|\b(?:TypeError|ReferenceError|SyntaxError|RangeError)\b|\n\s+at \S+ \(|not found in:/;
// The generic "I did not understand" fallback the master code returns when the model call failed.
const FALLBACK =
  /chưa hiểu|didn't quite get that|không gọi được mô hình|could not reach the model|provider (?:failed|timeout|exited)|master failed/i; // i18n-ok: matches the master's fallback lines in both languages (messages/core.mjs master.notUnderstood, master.model*)
// "I cannot look at the image" after the owner attached one.
// i18n-ok-begin: matches what a model replied, in either language
const BLIND =
  /(?:không|ko|chưa|chẳng)\s+(?:soi|xem|nhìn|thấy|đọc)\s+(?:được|ra)\s+(?:ảnh|hình)|(?:can(?:'|no)t|cannot|unable to|couldn't)\s+(?:see|view|open|read|look at)\s+(?:the|your|that|this)?\s*(?:image|picture|photo|screenshot)/i;
// i18n-ok-end

const BUILD_TOOLS = /^(?:create_app|modify_app|improve_app|create_service|modify_service|redesign_shell)$/;
const clip = (s, n = 110) =>
  String(s ?? "")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, n);

/** Every text the owner can read in one SSE event, with where it shows. */
const visibleTexts = (ev) => {
  if (ev.type === "reply") return [["reply", ev.text]];
  if (ev.type === "progress") return [["progress", ev.phase]];
  if (ev.type === "activity") return [["activity", ev.item?.text]];
  return [];
};

/**
 * @param {Array<Object>} trace
 * @param {Object} [opts]
 * @param {number} [opts.dupWindowMs] two identical replies closer than this count as a duplicate bubble
 * @returns {Array<{rule:string, level:string, t:number, detail:string}>}
 */
export const checkFlow = (trace, { dupWindowMs = 3000 } = {}) => {
  const out = [];
  const bad = (rule, t, detail, level = "error") => out.push({ rule, level, t: t || 0, detail: clip(detail, 200) });
  const sse = trace.filter((e) => e.k === "sse" && e.ev);
  const state = [...trace].reverse().find((e) => e.k === "state") || null;

  for (const e of trace) if (e.k === "check" && !e.ok) bad(e.rule || "check", e.t, e.detail);

  // ── what the owner reads ─────────────────────────────────────────────────────────────────────
  let lastReply = null;
  for (const e of sse) {
    for (const [where, text] of visibleTexts(e.ev)) {
      if (typeof text !== "string" || !text.trim()) {
        if (where === "reply") bad("empty-reply", e.t, "a reply event with no text");
        continue;
      }
      if (AGENT_TOOLS.test(text)) bad("agent-tool-leak", e.t, `${where}: ${clip(text)}`);
      if (where === "reply" && RAW_PLAN.test(text)) bad("raw-model-output", e.t, clip(text));
      if (where === "reply" && DEBUG_DUMP.test(text)) bad("debug-dump-in-chat", e.t, clip(text, 160), "warn");
    }
    if (e.ev.type === "reply" && typeof e.ev.text === "string") {
      if (lastReply && lastReply.text === e.ev.text && e.t - lastReply.t <= dupWindowMs) bad("duplicate-reply", e.t, clip(e.ev.text));
      lastReply = { text: e.ev.text, t: e.t };
    }
  }

  // ── every message gets an answer ─────────────────────────────────────────────────────────────
  const turns = [];
  for (let i = 0; i < trace.length; i++) {
    if (trace[i].k !== "say") continue;
    const next = trace.findIndex((e, j) => j > i && e.k === "say");
    const end = next < 0 ? trace.length : next;
    turns.push({ say: trace[i], said: trace.slice(i + 1, end).find((e) => e.k === "said") || null, rest: trace.slice(i + 1, end) });
  }
  for (const { say, said, rest } of turns) {
    const replies = rest.filter((e) => e.k === "sse" && e.ev?.type === "reply" && typeof e.ev.text === "string" && e.ev.text.trim());
    if (!said) {
      bad("no-answer", say.t, `"${clip(say.text, 80)}" never returned`);
      continue;
    }
    const reply = String(said.reply || "");
    if (!reply.trim()) bad("no-answer", say.t, `"${clip(say.text, 80)}" got an empty reply`);
    else if (RAW_PLAN.test(reply)) bad("raw-model-output", said.t, clip(reply));
    else if (FALLBACK.test(reply)) bad("fallback-reply", said.t, `"${clip(say.text, 60)}" → ${clip(reply, 90)}`);
    if (say.files && BLIND.test(reply)) bad("image-not-seen", said.t, `${say.files} file(s) attached → ${clip(reply, 120)}`);
    // Research answers in two steps: "looking it up" now, the real answer later, in the background.
    if ((said.results || []).some((r) => r.tool === "research" && r.status === "researching")) {
      const later = trace.filter(
        (e) => e.k === "sse" && e.t >= said.t && e.ev?.type === "reply" && typeof e.ev.text === "string" && e.ev.text.trim(),
      );
      const answer =
        later.find((e) => Array.isArray(e.ev.sources) || e.ev.research_secs != null) ||
        replies.filter((e) => e.t >= said.t && e.ev.text !== reply).pop();
      if (!answer) bad("research-no-answer", said.t, `"${clip(say.text, 80)}" was looked up but no answer followed`);
      else {
        if (FALLBACK.test(answer.ev.text)) bad("fallback-reply", answer.t, clip(answer.ev.text));
        if (THOUGHT_OPENERS.test(answer.ev.text)) bad("thought-as-answer", answer.t, clip(answer.ev.text), "warn");
      }
    } else if (reply.trim() && THOUGHT_OPENERS.test(reply) && !(said.actions || []).length) {
      bad("thought-as-answer", said.t, clip(reply), "warn");
    }
    // Reading a file happens in the background: what it found must come back, with something in it.
    if ((said.actions || []).includes("read_file")) {
      const after = trace.filter((e) => e.k === "sse" && e.t >= said.t);
      const back = after.find((e) => e.ev?.type === "file-answer") || after.find((e) => e.ev?.type === "reply" && e.ev.text !== reply);
      const text = back ? (back.ev.type === "reply" ? back.ev.text : back.ev.result?.ok ? back.ev.result.text : "") : "";
      if (!back) bad("file-no-answer", said.t, `"${clip(say.text, 80)}" read a file and never reported back`);
      else if (!String(text || "").trim())
        bad("file-no-answer", back.t, `reading the file gave nothing: ${clip(back.ev.result?.error || "(empty)", 100)}`);
      // i18n-ok-begin: matches the server's "could not read the file" lines in both languages (messages/server.mjs file.read.empty / file.read.failed)
      else if (BLIND.test(text) || /không đọc được|không rút ra được|couldn't extract any content|I couldn't read "/i.test(text))
        // i18n-ok-end
        bad("image-not-seen", back.t, clip(text, 140));
    }
    // A turn that started a build must end with the owner told what happened.
    if (
      (said.actions || []).some((a) => BUILD_TOOLS.test(a)) &&
      (said.results || []).some((r) => r.status === "queued" || r.status === "building")
    ) {
      const told = trace.some(
        (e) =>
          e.k === "sse" &&
          e.t >= said.t &&
          (e.ev.type === "job-result" ||
            e.ev.type === "version" ||
            e.ev.type === "escalated" ||
            e.ev.type === "skin" ||
            (e.ev.type === "reply" && e.ev.text !== reply)),
      );
      if (!told) bad("build-outcome-silent", said.t, `"${clip(say.text, 80)}" started a build and nothing reported how it ended`);
    }
  }

  // ── build cards open once and close once ─────────────────────────────────────────────────────
  const open = new Map(); // "job:<app>" | "req:<id>" -> t opened
  // A restart of the orchestrator ends every build it was running; none of them can report its end on the
  // stream. Whether the owner was told is the harness's own check (the restart is recorded in the trace).
  const restarts = trace.filter((e) => e.k === "restart").map((e) => e.t);
  for (const e of sse) {
    while (restarts.length && e.t >= restarts[0]) {
      open.clear();
      restarts.shift();
    }
    const ev = e.ev;
    if (ev.type === "job") {
      const key = "job:" + ev.app;
      if (ev.status === "building") {
        if (open.has(key)) bad("build-opened-twice", e.t, `${ev.app} started building while already building`);
        open.set(key, e.t);
      } else if (ev.status === "done") {
        if (!open.has(key)) bad("build-closed-unopened", e.t, `${ev.app} reported done without a start`);
        open.delete(key);
      }
    } else if (ev.type === "request") {
      const key = "req:" + ev.id;
      if (ev.status === "building") open.set(key, e.t);
      else open.delete(key);
    } else if (ev.type === "progress") {
      if (open.size === 0) bad("progress-outside-build", e.t, `phase "${clip(ev.phase, 60)}" with no build running`);
    }
  }
  if (restarts.length) open.clear(); // a restart after the last event
  for (const [key, t] of open) bad("build-never-closed", t, `${key.replace(/^\w+:/, "")} started and never finished`);

  // ── the state the run was left in ────────────────────────────────────────────────────────────
  if (state) {
    for (const id of state.building || []) bad("build-never-closed", state.t, `${id} is still building after the run went idle`);
    if (Array.isArray(state.apps) && Array.isArray(state.workspaces)) {
      const installed = new Set(state.apps);
      for (const w of state.workspaces) {
        const seen = new Set();
        for (const p of w.panels || []) {
          const app = p.source?.app;
          if (app && !installed.has(app))
            bad("widget-missing-app", state.t, `"${clip(p.title, 40)}" in ${w.name} points at ${app}, which is not installed`);
          const key = app ? "app:" + app : `lens:${p.source?.widget}:${p.source?.type}`;
          if (seen.has(key)) bad("widget-duplicate", state.t, `${w.name} has "${clip(p.title, 40)}" twice (${key})`);
          seen.add(key);
        }
      }
    }
    // What the owner was told must survive a reload: the chat thread is rebuilt from stored utterances.
    if (Array.isArray(state.history)) {
      const stored = new Set(state.history.filter((u) => u.role === "os").map((u) => String(u.text || "").trim()));
      // Only turns the stored window still reaches: the snapshot holds the latest utterances, and a long run
      // pushes its early turns out of it (they were then reported as lost). A turn is inside the window when
      // the owner's own message of that turn is.
      const asked = new Set(state.history.filter((u) => u.role === "user").map((u) => String(u.text || "").trim()));
      const tail = turns.filter((t) => asked.has(String(t.say?.text || "").trim()));
      for (const { said } of tail) {
        const reply = String(said?.reply || "").trim();
        if (reply && !stored.has(reply)) bad("reply-not-stored", said.t, `lost on reload: ${clip(reply, 100)}`);
      }
      // The same holds for what a background job reported later (a build's outcome, a redesign's result).
      for (const e of sse.filter((x) => x.ev.type === "reply" && typeof x.ev.text === "string" && x.ev.text.trim()).slice(-8)) {
        if (!stored.has(e.ev.text.trim())) bad("report-not-stored", e.t, `lost on reload: ${clip(e.ev.text, 100)}`, "warn");
      }
    }
  }
  return out.sort((a, b) => a.t - b.t);
};

/** One line per finding, for a terminal. */
export const formatFindings = (findings) =>
  findings.length ? findings.map((f) => `${f.level === "warn" ? "?" : "✗"} ${f.rule} — ${f.detail}`).join("\n") : "✓ no flow rule broken";

// ── design drafts ────────────────────────────────────────────────────────────────────────────────
/** Problems in one design draft as stored: something a preview pane could not show or navigate. */
export const designProblems = (d) => {
  const out = [];
  const screens = Array.isArray(d?.screens) ? d.screens : [];
  if (!screens.length) return ["no screens"];
  const ids = screens.map((s) => s?.id);
  if (ids.some((id) => typeof id !== "string" || !id)) out.push("a screen has no id");
  if (new Set(ids).size !== ids.length) out.push("two screens share an id");
  for (const s of screens) if (!s?.doc || !s.doc.root) out.push(`screen "${s?.id}" has nothing to draw`);
  if (!ids.includes(d.start)) out.push(`start "${d.start}" is not a screen`);
  for (const [action, target] of Object.entries(d.transitions || {}))
    if (!ids.includes(target)) out.push(`"${action}" leads to "${target}", which is not a screen`);
  if (Array.isArray(d.changed)) for (const id of d.changed) if (!ids.includes(id)) out.push(`changed lists "${id}", which is not a screen`);
  return out;
};

/** What an edit did to a draft's screens, by id: { same, changed, added, removed }. */
export const designDiff = (before, after) => {
  const key = (s) => JSON.stringify(s);
  const a = new Map((before || []).map((s) => [s.id, key(s)])),
    b = new Map((after || []).map((s) => [s.id, key(s)]));
  return {
    same: [...b.keys()].filter((id) => a.has(id) && a.get(id) === b.get(id)),
    changed: [...b.keys()].filter((id) => a.has(id) && a.get(id) !== b.get(id)),
    added: [...b.keys()].filter((id) => !a.has(id)),
    removed: [...a.keys()].filter((id) => !b.has(id)),
  };
};

/** How much of the old source is still there after a change: the share of its lines found in the new one (0–1). */
export const keptRatio = (oldSrc, newSrc) => {
  const lines = (t) =>
    String(t || "")
      .split("\n")
      .map((l) => l.trim())
      .filter((l) => l.length > 3);
  const old = lines(oldSrc);
  if (!old.length) return 0;
  const now = new Map();
  for (const l of lines(newSrc)) now.set(l, (now.get(l) || 0) + 1);
  let kept = 0;
  for (const l of old) {
    const n = now.get(l) || 0;
    if (n > 0) {
      kept++;
      now.set(l, n - 1);
    }
  }
  return kept / old.length;
};
