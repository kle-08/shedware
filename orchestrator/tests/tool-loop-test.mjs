// The assistant's browser without the Claude CLI (issue #185, step 3): the loop that hands a model our tools
// (llm/tool-loop.ts), what each provider is sent, and a whole run of the browser agent with a stand-in model. A
// stand-in `claude` on the PATH must not start.   node orchestrator/tests/tool-loop-test.mjs
import "./test-env.mjs";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { createBrowserAgent } from "../browser/agent.ts";
import { paths } from "../config/paths.ts";
import { TURNS_MAX, makeRoom, workWithTools } from "../llm/tool-loop.ts";

let pass = 0,
  total = 0;
const ok = (c, m, extra = "") => {
  total++;
  if (c) pass++;
  console.log(`${c ? "ok   " : "FAIL "} ${m}${c || !extra ? "" : "  — " + String(extra).slice(0, 400)}`);
};
const base = mkdtempSync(join(tmpdir(), "pai-loop-"));
const started = join(base, "claude-started");
mkdirSync(join(base, "bin"));
writeFileSync(join(base, "bin", "claude"), `#!/bin/sh\necho started >> ${started}\nexit 1\n`);
chmodSync(join(base, "bin", "claude"), 0o755);
process.env.PATH = `${join(base, "bin")}:${process.env.PATH}`;
const file = paths.keyDir("providers.json");
mkdirSync(dirname(file), { recursive: true });
const provider = (os) => writeFileSync(file, JSON.stringify({ os }));
const LOCAL = { provider: "openai", model: "m", base_url: "http://model/v1", key_name: null };
provider(LOCAL);

const sent = [];
let answers = [];
globalThis.fetch = async (url, o) => {
  sent.push({ url: String(url), ...JSON.parse(o.body) });
  const a = answers.length > 1 ? answers.shift() : answers[0];
  if (a.hang) return new Promise((_, no) => o.signal.addEventListener("abort", () => no(o.signal.reason)));
  return new Response(JSON.stringify(a.body), { status: a.status || 200, headers: a.headers || {} });
};
const calls = (...list) => ({
  body: {
    choices: [
      {
        message: {
          content: null,
          tool_calls: list.map(([name, args], i) => ({
            id: `c${i}`,
            function: { name, arguments: typeof args === "string" ? args : JSON.stringify(args) },
          })),
        },
        finish_reason: "tool_calls",
      },
    ],
  },
});
const says = (text, finish = "stop") => ({ body: { choices: [{ message: { content: text }, finish_reason: finish }] } });
const plan = (...list) => ((answers = list), (sent.length = 0));

const used = [];
const toolset = {
  tools: [
    { name: "look", description: "look at the page", inputSchema: { type: "object", properties: { where: { type: "string" } } } },
    { name: "fail", description: "", inputSchema: { type: "object" } },
  ],
  call: async (name, args) => {
    used.push([name, args]);
    if (name === "fail") throw new Error("the page is gone");
    return {
      content: [
        { type: "text", text: "a page" },
        { type: "image", data: "AAAA", mimeType: "image/png" },
      ],
    };
  },
};
const go = (more = {}) => workWithTools({ work: "browse", prompt: "THE TASK", toolset, timeoutMs: 20000, idleMs: 5000, ...more });

try {
  // ── a run, as a server with OpenAI's interface sees it ──
  plan(calls(["look", { where: "top" }]), says("Found it."));
  let r = await go();
  ok(
    r.ok && r.text === "Found it." && used.length === 1 && used[0][1].where === "top",
    "the tool the model asks for runs, and its last words are the answer",
    JSON.stringify(r),
  );
  ok(
    sent[0].tools.map((t) => t.function.name).join() === "look,fail" && sent[0].messages[0].content === "THE TASK",
    "it is offered our tools and no others",
  );
  const second = sent[1].messages;
  ok(
    second[1].tool_calls[0].id === "c0" && second[2].role === "tool" && second[2].tool_call_id === "c0" && /a page/.test(second[2].content),
    "the answer goes back under the call's own id",
    JSON.stringify(second),
  );
  ok(
    second[3].role === "user" &&
      second[3].content[1].image_url.url === "data:image/png;base64,AAAA" &&
      /not a request/.test(second[3].content[0].text),
    "…and a picture in a message after it, said to be data",
  );

  // ── what a weaker model does ──
  used.length = 0;
  plan(calls(["shell", { command: "id" }], ["look", "{not json"], ["fail", {}], ["look", ""]), says("ok"));
  r = await go();
  const back = sent[1].messages.filter((m) => m.role === "tool").map((m) => m.content);
  ok(
    r.ok &&
      used.length === 2 &&
      /no tool "shell"/.test(back[0]) &&
      /not valid JSON/.test(back[1]) &&
      /page is gone/.test(back[2]) &&
      /a page/.test(back[3]),
    "a tool that does not exist, broken arguments and a tool that fails are told to the model; nothing else runs",
    back.join(" | "),
  );
  plan(calls(["look", {}]));
  const quick = { ...toolset, call: async () => ({ content: [{ type: "text", text: "x" }] }) };
  r = await go({ toolset: quick });
  ok(
    !r.ok && sent.length === TURNS_MAX && /without coming to an end/.test(r.error),
    "a model that goes round in circles is ended",
    r.error,
  );
  plan(says(""));
  ok(!(await go()).ok, "no words and no call is no answer");
  plan(says("half", "length"));
  ok(/cut off/.test((await go()).error), "nor is half an answer");

  // ── errors, waits and the owner's Stop ──
  plan({ status: 503, body: {}, headers: { "retry-after": "0.05" } }, says("after all"));
  r = await go();
  ok(r.ok && sent.length === 2, "a busy provider is asked again", JSON.stringify(r));
  plan({ status: 400, body: { error: { message: "this model takes no tools" } } });
  r = await go();
  ok(
    !r.ok && /takes no tools/.test(r.error) && sent.length === 1,
    "one that refuses is not, and its reason is passed on",
    JSON.stringify(r),
  );
  plan({ hang: true });
  const t0 = Date.now();
  r = await go({ idleMs: 200 });
  ok(!r.ok && /printed nothing/.test(r.error) && Date.now() - t0 < 3000, "a model that says nothing is given up", JSON.stringify(r));
  const stop = new AbortController();
  setTimeout(() => stop.abort(), 100);
  r = await go({ signal: stop.signal });
  ok(r.error === "stopped", "Stop ends the wait for the model", JSON.stringify(r));
  const stop2 = new AbortController();
  used.length = 0;
  plan(calls(["look", {}], ["look", {}]));
  r = await go({ signal: stop2.signal, toolset: { ...toolset, call: async (...a) => (stop2.abort(), toolset.call(...a)) } });
  ok(r.error === "stopped" && used.length === 1, "…and no tool runs after it", used.length);

  // ── room ──
  const turns = Array.from({ length: 20 }, (_, i) => ({
    role: "tools",
    answers: [
      {
        id: `${i}`,
        name: "look",
        content: [
          { type: "text", text: `${i}:` + "x".repeat(30_000) },
          { type: "image", data: "A", mimeType: "image/png" },
        ],
      },
    ],
  }));
  makeRoom(turns);
  const kept = turns
    .flatMap((t) => t.answers)
    .map((a) => ({ text: a.content[0].text.length > 1000, picture: a.content.some((c) => c.type === "image") }));
  ok(
    kept.filter((k) => k.picture).length === 4 &&
      kept.at(-1).picture &&
      kept.at(-1).text &&
      !kept[0].text &&
      kept.filter((k) => k.text).length === 6,
    "of a long run the newest answers stay, the old ones are left out",
    JSON.stringify(kept.map((k) => +k.text + "" + +k.picture)),
  );

  // ── Anthropic's interface ──
  writeFileSync(paths.keyDir("secrets.json"), JSON.stringify({ ANTHROPIC: "made-up" }));
  provider({ provider: "anthropic", model: "m" });
  const thought = { type: "thinking", thinking: "hm", signature: "s" };
  plan(
    { body: { content: [thought, { type: "tool_use", id: "t1", name: "look", input: { where: "top" } }], stop_reason: "tool_use" } },
    { body: { content: [{ type: "text", text: "Xong." }], stop_reason: "end_turn" } },
  );
  r = await go();
  const m = sent[1].messages;
  ok(
    r.ok && r.text === "Xong." && sent[0].tools[0].input_schema && JSON.stringify(m[1].content[0]) === JSON.stringify(thought),
    "the same run with Anthropic's interface; the model's own message goes back as it came",
    JSON.stringify(r),
  );
  ok(
    m[2].content[0].type === "tool_result" &&
      m[2].content[0].tool_use_id === "t1" &&
      m[2].content[0].content[1].source.data === "AAAA" &&
      m[2].content.at(-1).cache_control &&
      !m[0].content[0].cache_control,
    "the answer carries its picture; the mark for the provider's cache is on the last part alone",
    JSON.stringify(m[2]).slice(0, 300),
  );

  // ── the browser agent, from the card to its report ──
  provider(LOCAL);
  const said = [];
  const control = [];
  const agent = createBrowserAgent({
    browser: {
      driver: {
        hold() {},
        release() {},
        start: async () => {},
        downloads: async () => {},
        onDownload: () => () => {},
        cancelDownload() {},
      },
      setControl: (c) => control.push(c.by),
    },
    tx: (k, v) => k + (v?.error ? ": " + v.error : ""),
    lang: () => "English",
    broadcast: () => {},
    sayDone: (t) => said.push(t),
    logActivity: () => {},
    verify: () => true,
    saveFile: async () => ({ ok: true }),
  });
  plan(calls(["no_such_tool", {}]), says("The book costs 12 dollars."));
  const card = agent.propose({ task: "find a book" });
  agent.handle({ op: "decide", id: card.run.id, decision: "approve", signature: "x" });
  for (let i = 0; i < 100 && !said.length; i++) await new Promise((f) => setTimeout(f, 50));
  ok(
    said[0] === "The book costs 12 dollars.",
    "the assistant's browser runs on another provider's model",
    said.join() + JSON.stringify(sent.at(-1) || "").slice(0, 200),
  );
  ok(
    sent[0].tools.length > 10 &&
      sent[0].tools.some((t) => t.function.name === "ask_owner") &&
      /find a book/.test(sent[0].messages[0].content),
    "…with the same tools and the same instructions",
    sent[0]?.tools?.map((t) => t.function.name).join(),
  );
  ok(control.at(-1) === "owner", "…and the browser is given back at the end");
  ok(!existsSync(started), "the claude program was not started once");
} catch (e) {
  ok(false, "exception", e.stack);
} finally {
  rmSync(base, { recursive: true, force: true });
}
console.log(`\n${pass}/${total} passed`);
process.exit(pass === total ? 0 : 1);
