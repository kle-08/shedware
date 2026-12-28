// Deterministic tests for build control (docs/build-control.md): the ledger, cancel, amend (live vs
// queued), the commit point, and the live-mode stream reader. No agent, no network.
import "./test-env.mjs"; // FIRST: throwaway folders + the write guard
import {
  createBuildControl,
  currentBuild,
  throwIfCancelled,
  commitPoint,
  beginAttempt,
  openAmendWindow,
  isCancelled,
} from "../build/build-control.mjs";
import { amendmentPrompt } from "../prompts/build/rounds.ts";
import { BUILD_AGENTS } from "../build/build-agents.mjs";
import { validatePlan } from "../master/master.mjs";
import { resumableSession } from "../build/builder.mjs";
import { storeSession } from "../build/agent-runner.ts";
import { REPO } from "../config/paths.ts";
import { existsSync, mkdtempSync, mkdirSync, writeFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

let pass = 0,
  fail = 0;
const ok = (n, c, x = "") => {
  c ? pass++ : fail++;
  console.log(`${c ? "✓" : "✗ FAIL"}  ${n}${c ? "" : "  → " + x}`);
};
const thrown = (fn) => {
  try {
    fn();
    return null;
  } catch (e) {
    return e;
  }
};
/** A stand-in for the live agent a real spawn registers on the record. */
const fakeAgent = (accept = true) => {
  const a = {
    sent: [],
    killed: 0,
    send: (prompt, raw) => {
      if (!accept) return false;
      a.sent.push({ prompt, raw });
      return true;
    },
    kill: () => {
      a.killed++;
    },
  };
  return a;
};

// ── Ledger + scope ──────────────────────────────────────────────────────────────────────────────
{
  const bc = createBuildControl();
  ok(
    "L1 outside a build: no record, helpers are no-ops",
    currentBuild() === null && thrown(throwIfCancelled) === null && thrown(() => commitPoint("1")) === null,
  );
  const b = bc.begin({ id: "notes", kind: "app", name: "Ghi chú", text: "x" });
  const seen = await bc.run(b, async () => {
    await new Promise((r) => setTimeout(r, 5));
    return currentBuild();
  });
  ok("L2 the record follows the build across awaits", seen === b);
  ok(
    "L3 list shows it; a second build is separate",
    bc.list().length === 1 && bc.list()[0].id === "notes" && bc.list()[0].phase === "starting",
  );
  const s = bc.begin({ id: "notes", kind: "service" });
  ok(
    "L4 an app and a service with the same id don't collide (app wins a bare lookup)",
    bc.list().length === 2 && bc.find("notes") === b && bc.find("notes", "service") === s,
  );
  bc.end(b);
  bc.end(s);
  ok("L5 end removes it", bc.list().length === 0 && bc.find("notes") === null);
  const old = bc.begin({ id: "a" });
  const fresh = bc.begin({ id: "a" });
  bc.end(old);
  ok("L6 ending a stale record doesn't drop its successor", bc.find("a") === fresh);
}

// ── Cancel ──────────────────────────────────────────────────────────────────────────────────────
{
  const bc = createBuildControl();
  ok("C1 cancel with nothing running → none", bc.cancel("ghost").status === "none" && bc.cancel("ghost").ok === false);
  const b = bc.begin({ id: "app1" });
  b.agent = fakeAgent();
  b.queued.push("later");
  const agent = b.agent;
  const r = bc.cancel("app1");
  ok(
    "C2 cancel marks it, kills the live agent, drops queued follow-ups",
    r.ok && r.status === "cancelled" && r.published === null && b.cancelled && agent.killed === 1 && b.queued.length === 0,
  );
  ok("C3 cancel twice is harmless (no second kill)", bc.cancel("app1").ok && agent.killed === 1);
  const e = await bc.run(b, async () => thrown(throwIfCancelled));
  ok("C4 the pipeline checkpoint throws a cancel error", isCancelled(e) && !isCancelled(new Error("x")) && !isCancelled(null));
  ok(
    "C5 the commit point refuses a cancelled build (nothing gets installed)",
    isCancelled(await bc.run(b, async () => thrown(() => commitPoint("0.1.1")))) && b.published.length === 0,
  );
  ok("C6 a new attempt can't start on a cancelled build", isCancelled(await bc.run(b, async () => thrown(beginAttempt))));
  ok("C7 amending a cancelled build is refused", bc.amend("app1", "more").status === "cancelled");

  const c = bc.begin({ id: "app2" });
  await bc.run(c, async () => commitPoint("0.1.4"));
  ok("C8 past the commit point the build is 'installed'", c.phase === "installed" && c.published[0] === "0.1.4");
  ok("C9 cancelling after install reports the installed version (caller offers a revert)", bc.cancel("app2").published === "0.1.4");
}

// ── Amend ───────────────────────────────────────────────────────────────────────────────────────
{
  const bc = createBuildControl();
  ok("A1 amend with nothing running → none", bc.amend("ghost", "x").status === "none");
  const b = bc.begin({ id: "app" });
  ok("A2 empty text is refused", bc.amend("app", "   ").ok === false);
  ok("A3 before the agent is up: queued", bc.amend("app", "first").status === "queued" && b.queued[0] === "first");
  b.queued.length = 0;

  const notes = [];
  const agent = fakeAgent();
  b.agent = agent;
  ok("A4 agent up but the amend window is closed (a repair round): queued", bc.amend("app", "x").status === "queued");
  b.queued.length = 0;
  const close = await bc.run(b, async () => openAmendWindow((t) => notes.push(t)));
  ok("A5 the ledger says it is amendable while the window is open", bc.list()[0].amendable === true);
  const r = bc.amend("app", "  dời nút lên trên  ");
  ok(
    "A6 window open + live agent: injected, the request copy is updated, the agent gets the wrapped prompt",
    r.status === "injected" &&
      b.amendments[0] === "dời nút lên trên" &&
      notes[0] === "dời nút lên trên" &&
      agent.sent.length === 1 &&
      agent.sent[0].raw === "dời nút lên trên" &&
      agent.sent[0].prompt === amendmentPrompt("dời nút lên trên"),
  );
  ok(
    "A7 the wrapped prompt adds to the request instead of replacing it",
    /ADDITIONAL REQUEST/.test(agent.sent[0].prompt) && /does not replace/.test(agent.sent[0].prompt),
  );
  close();
  ok(
    "A8 window closed again: back to queued",
    bc.amend("app", "sau").status === "queued" && bc.list()[0].amendable === false && b.queued[0] === "sau",
  );

  const c = bc.begin({ id: "app3" });
  c.agent = fakeAgent(false);
  await bc.run(c, async () => openAmendWindow());
  ok(
    "A9 an agent that can no longer take input (stdin closed): queued, not lost",
    bc.amend("app3", "y").status === "queued" && c.queued[0] === "y" && c.amendments.length === 0,
  );
}

// ── Live-mode adapter: args + stream reader ─────────────────────────────────────────────────────
{
  const live = BUILD_AGENTS.claude.live;
  const a = live.args({ model: "sonnet", tools: "Read,Edit" });
  ok(
    "V1 live args: stream-json both ways + replay, prompt NOT in argv",
    a.includes("--input-format") &&
      a[a.indexOf("--input-format") + 1] === "stream-json" &&
      a.includes("--replay-user-messages") &&
      a[0] === "-p" &&
      a[1].startsWith("--"),
  );
  ok(
    "V2 live args keep the model, tool list and permission mode",
    a[a.indexOf("--model") + 1] === "sonnet" &&
      a[a.indexOf("--allowedTools") + 1] === "Read,Edit" &&
      a[a.indexOf("--permission-mode") + 1] === "acceptEdits",
  );
  const u = JSON.parse(live.user('say "hi"\nnow'));
  ok(
    "V3 a user message is one JSON line",
    u.type === "user" && u.message.role === "user" && u.message.content === 'say "hi"\nnow' && !live.user("a\nb").includes("\n"),
  );
  ok(
    "V4 a replayed user message = delivered",
    live.read(JSON.stringify({ type: "user", isReplay: true, message: { content: "x" } }))?.echo === true,
  );
  ok(
    "V5 a tool result (user event, not a replay) is NOT a delivery",
    live.read(JSON.stringify({ type: "user", message: { content: [{ type: "tool_result" }] } })) === null,
  );
  ok(
    "V6 success result → done ok",
    JSON.stringify(live.read(JSON.stringify({ type: "result", subtype: "success", is_error: false }))) ===
      JSON.stringify({ done: true, ok: true }),
  );
  ok(
    "V7 error result → done not ok",
    live.read(JSON.stringify({ type: "result", subtype: "error_max_turns" })).ok === false &&
      live.read(JSON.stringify({ type: "result", subtype: "success", is_error: true })).ok === false,
  );
  ok(
    "V8 junk / other events → null",
    live.read("not json") === null && live.read("") === null && live.read(JSON.stringify({ type: "assistant" })) === null,
  );
  ok("V9 aider has no live mode (falls back to one-shot)", BUILD_AGENTS.aider.live === undefined);
}

// ── Master plan validation ──────────────────────────────────────────────────────────────────────
{
  const ctx = { apps: [{ id: "doc-sach" }], openApp: null, services: [{ id: "tts" }] };
  const v = validatePlan(
    {
      reply: "ok",
      actions: [
        { tool: "cancel_build", id: "doc-sach" },
        { tool: "amend_build", id: "service tts", text: " thêm nút " },
        { tool: "amend_build", id: "doc-sach" },
        { tool: "cancel_build" },
      ],
    },
    ctx,
  );
  ok("M1 cancel_build passes with an id", v.actions[0]?.tool === "cancel_build" && v.actions[0].id === "doc-sach");
  ok(
    "M2 amend_build keeps the text and strips the 'service ' label from the id",
    v.actions[1]?.tool === "amend_build" && v.actions[1].id === "tts" && v.actions[1].text === "thêm nút",
  );
  ok("M3 amend without text / cancel without id are dropped", v.actions.length === 2);
}

// ── Session resume: which saved conversation a modify may continue ──────────────────────────────
{
  // Under the registry this orchestrator was told to use, asked for at each call (issue #51: it was always the source
  // tree's, so a build in staging left its sessions in the checkout).
  const root = mkdtempSync(join(tmpdir(), "pai-sess-"));
  const registryWas = process.env.PAI_REGISTRY_DIR;
  process.env.PAI_REGISTRY_DIR = root;
  const dir = join(root, ".sessions", "notes");
  mkdirSync(dir, { recursive: true });
  const sid = "410b8343-fed2-487f-a644-9451836d22e4";
  const meta = (m) =>
    writeFileSync(join(dir, "meta.json"), JSON.stringify({ id: sid, version: "0.1.4", runtime: "js", at: Date.now(), ...m }));
  meta({});
  ok("R1 no transcript file → nothing to resume", resumableSession("notes", "0.1.4", "js") === null);
  writeFileSync(join(dir, "session.jsonl"), "{}\n");
  const r = resumableSession("notes", "0.1.4", "js");
  ok("R2 same version + runtime, recent → resumable", !!r && r.id === sid && r.version === "0.1.4" && r.file.endsWith("session.jsonl"));
  ok("R3 another version was published since → fresh agent", resumableSession("notes", "0.1.5", "js") === null);
  ok("R4 runtime differs → fresh agent", resumableSession("notes", "0.1.4", "rust") === null);
  ok("R5 unknown app → null (no throw)", resumableSession("ghost", "0.1.0", "js") === null);
  meta({ at: Date.now() - 3 * 60 * 60 * 1000 });
  ok("R6 too old (outside the cache window) → fresh agent", resumableSession("notes", "0.1.4", "js") === null);
  meta({ id: "../../etc/passwd" });
  ok("R7 a malformed session id is never passed to the CLI", resumableSession("notes", "0.1.4", "js") === null);
  meta({});
  process.env.PAI_AGENT_RESUME = "off";
  ok("R8 PAI_AGENT_RESUME=off disables it", resumableSession("notes", "0.1.4", "js") === null);
  delete process.env.PAI_AGENT_RESUME;
  {
    const said = join(root, "said.jsonl");
    writeFileSync(said, "{}\n");
    storeSession({ id: "kept-here", version: "0.0.1", runtime: "js" }, { id: sid, file: said });
    const kept = join(root, ".sessions", "kept-here", "session.jsonl");
    ok(
      "R11 a build's session is written under the registry in use, not the source tree's",
      existsSync(kept) && !existsSync(join(REPO, "orchestrator", "registry", ".sessions", "kept-here")),
    );
    ok("R12 …and is found there", resumableSession("kept-here", "0.0.1", "js")?.file === kept);
  }
  if (registryWas === undefined) delete process.env.PAI_REGISTRY_DIR;
  else process.env.PAI_REGISTRY_DIR = registryWas;
  const live = BUILD_AGENTS.claude.live;
  const a = live.args({ model: "sonnet", tools: "Read", resume: sid });
  ok(
    "R9 live args carry --resume only when asked",
    a[a.indexOf("--resume") + 1] === sid && !live.args({ model: "sonnet", tools: "Read" }).includes("--resume"),
  );
  ok(
    "R10 the session id is read off a stream event",
    live.sessionId(JSON.stringify({ type: "system", session_id: sid })) === sid &&
      live.sessionId("junk") === null &&
      live.sessionId(JSON.stringify({ type: "assistant" })) === null,
  );
  rmSync(root, { recursive: true, force: true });
}

console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
