// The answers of the last chat turns, kept for a shell whose request was cut (http/say-results.ts), and the two
// routes that use it, on a throwaway orchestrator.   node orchestrator/tests/say-results-test.mjs
import "./test-env.mjs"; // FIRST: throwaway folders + the write guard

let pass = 0,
  fail = 0;
const ok = (c, m, extra = "") => {
  console.log(`${c ? "ok  " : "FAIL"}  ${m}${c || !extra ? "" : "  — " + extra}`);
  c ? pass++ : fail++;
};
const { createSayResults } = await import("../http/say-results.ts");

let clock = 1000;
const s = createSayResults({ ttlMs: 500, max: 3, now: () => clock });
ok(s.get("aaaaaaaa1").status === "unknown", "a turn nobody started is not known");
const rid = s.begin("turn-0001");
ok(rid === "turn-0001" && s.get(rid).status === "pending", "a turn that started is pending");
s.finish(rid, { reply: "hello" });
const got = s.get(rid);
ok(got.status === "done" && got.result.reply === "hello", "when it ended, its answer is handed back", JSON.stringify(got));
ok(s.get(rid).status === "done", "…as often as it is asked for");
clock += 501;
ok(s.get(rid).status === "unknown", "after a few minutes the answer is gone");
ok(
  s.begin(undefined) === "" && s.begin("short") === "" && s.begin("has space in it!") === "" && s.begin({}) === "",
  "what is not an id starts nothing",
);
s.finish("", { reply: "x" });
ok(s.get("").status === "unknown", "a turn without an id keeps nothing");
const thrown = s.begin("turn-0002");
s.drop(thrown);
ok(s.get(thrown).status === "unknown", "a turn that threw is not waited for");
for (const id of ["turn-000a", "turn-000b", "turn-000c", "turn-000d"]) s.finish(s.begin(id), { n: id });
ok(s.get("turn-000a").status === "unknown" && s.get("turn-000d").status === "done", "only the last few turns are remembered");
// A turn still running is not thrown out for its age: its answer has not been given yet.
const slow = s.begin("turn-slow1");
clock += 5000;
ok(s.get(slow).status === "pending", "a turn still running stays pending however long it takes");

// ── a turn whose answer is kept ──
const { keepingAnswer } = await import("../http/say-results.ts");
const kept = createSayResults();
let release;
const turn = keepingAnswer(
  kept,
  (body) =>
    new Promise((res, rej) => {
      release = () => (body.text === "boom" ? rej(new Error("the model fell over")) : res({ reply: "you said " + body.text }));
    }),
);
const running = turn({ text: "hi", rid: "kept-turn-1" });
ok(kept.get("kept-turn-1").status === "pending", "while a turn runs, asking for its answer says it is pending");
release();
const answered = await running;
const again = kept.get("kept-turn-1");
ok(
  answered.reply === "you said hi" && again.status === "done" && again.result === answered,
  "the turn answers as before, and the same answer can be asked for again",
  JSON.stringify(again),
);
const failing = turn({ text: "boom", rid: "kept-turn-2" });
release();
const threw = await failing.then(
  () => null,
  (e) => e,
);
ok(
  threw && /fell over/.test(threw.message) && kept.get("kept-turn-2").status === "unknown",
  "a turn that throws still throws, and is not waited for",
);
const noId = turn({ text: "plain" });
release();
ok((await noId).reply === "you said plain", "a turn sent without an id is answered as before");

// ── the route a shell asks at (no turn is run here: a turn calls a model) ──
// This orchestrator gets a key folder, a registry and a database of its own. The files of the fast set share
// theirs, and one that writes keys while another reads them fails the other (issue #60): this test must not
// add to that.
{
  const { mkdirSync } = await import("node:fs");
  const { dirname, join } = await import("node:path");
  const own = join(dirname(process.env.PAI_KEY_DIR), "say-results-test");
  for (const [k, d] of Object.entries({ PAI_KEY_DIR: "keys", PAI_REGISTRY_DIR: "registry", PAI_WORKSPACE_DIR: "workspace" })) {
    process.env[k] = join(own, d);
    mkdirSync(process.env[k], { recursive: true });
  }
  process.env.PAI_DB = join(own, "test.db");
}
const { createOrchestrator } = await import("../server.mjs");
process.env.PAI_AUTH = "off";
const o = createOrchestrator({ useAgent: false });
await new Promise((r) => o.server.listen(0, "127.0.0.1", r));
const port = o.server.address().port;
const unknown = await (
  await fetch(`http://127.0.0.1:${port}/say/result`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ rid: "route-turn-1" }),
  })
).json();
ok(unknown.ok === true && unknown.status === "unknown", "POST /say/result: a turn that was never sent is unknown", JSON.stringify(unknown));
o.server.close();
o.server.closeAllConnections?.();

console.log(`\n${pass}/${pass + fail} checks passed`);
process.exit(fail ? 1 : 0);
