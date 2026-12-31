// The assistant's browser without the Claude CLI (issue #185, step 3): the loop that hands a model our tools
// (llm/tool-loop.ts), what each provider is sent, and a whole run of the browser agent with a stand-in model. A
// stand-in `claude` on the PATH must not start.   node orchestrator/tests/tool-loop-test.mjs
import "./test-env.mjs";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { createBrowserAgent } from "../browser/agent.ts";
import { paths } from "../config/paths.ts";
import { unreached } from "../llm/llm.mjs";
import { TURNS_MAX, fitFilePictures, makeRoom, workWithTools } from "../llm/tool-loop.ts";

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
  if (a.events) {
    const lines = a.events.map((e) => `data: ${typeof e === "string" ? e : JSON.stringify(e)}\n\n`);
    const drip = async function* () {
      for (const l of lines) {
        await new Promise((f) => setTimeout(f, a.every || 0));
        yield new TextEncoder().encode(l);
      }
    };
    return new Response(ReadableStream.from(drip()), { headers: { "content-type": "text/event-stream" } });
  }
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
  // ── a server that gives a call's arguments as an object (second review) ──
  used.length = 0;
  plan(
    {
      body: {
        choices: [
          {
            message: { content: null, tool_calls: [{ id: "c0", function: { name: "look", arguments: { where: "top" } } }] },
            finish_reason: "tool_calls",
          },
        ],
      },
    },
    says("ok"),
  );
  r = await go();
  ok(
    r.ok && used[0]?.[1]?.where === "top" && sent[1].messages[1].tool_calls[0].function.arguments === '{"where":"top"}',
    "arguments given as an object are taken, and go back as text",
    JSON.stringify([used, sent[1]?.messages?.[1]]),
  );
  plan(says(""));
  ok(!(await go()).ok, "no words and no call is no answer");
  // ── a task that ends without a word (issue #202) ──
  plan(calls(["look", {}]), says(""), says("The book costs 12 dollars."));
  r = await go();
  ok(
    r.ok && r.text === "The book costs 12 dollars." && sent.length === 3 && /without a word/.test(sent[2].messages.at(-1).content),
    "a model that ends without a word is asked once for its answer",
    JSON.stringify([r, sent.length]),
  );
  plan(calls(["look", {}]), says(""), calls(["look", {}]), says(""));
  r = await go();
  ok(
    !r.ok && /gave no answer/.test(r.error) && sent.length === 4,
    "…once: without a word again, it is no answer",
    JSON.stringify([r, sent.length]),
  );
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

  const slow = { ...toolset, call: () => new Promise((f) => setTimeout(() => f({ content: [] }), 3000).unref()) };
  const soon = async (more) => {
    plan(calls(["look", {}], ["look", {}]));
    const from = Date.now();
    const said = await go({ toolset: slow, ...more });
    return { ...said, ms: Date.now() - from };
  };
  const stop3 = new AbortController();
  setTimeout(() => stop3.abort(), 100);
  r = await soon({ signal: stop3.signal });
  ok(r.error === "stopped" && r.ms < 1500, "Stop does not wait for the tool that is running", JSON.stringify(r));
  r = await soon({ timeoutMs: 200 });
  ok(/timed out/.test(r.error) && r.ms < 1500, "nor does the end of the time", JSON.stringify(r));

  // ── what a strict server refuses (review of #191) ──
  const think = calls(["look", "{not json"]);
  think.body.choices[0].message.reasoning_content = "hm";
  plan(think, says("ok"));
  await go({ toolset: { ...toolset, call: async () => ({ content: [{ type: "text", text: "x\ud83d" }] }) } });
  ok(
    sent[1].messages[1].tool_calls[0].function.arguments === "{}" && sent[1].messages[1].reasoning_content === "hm",
    "broken arguments are not sent back; the model's thinking is",
    JSON.stringify(sent[1].messages[1]),
  );
  plan(calls(["look", {}]), says("ok"));
  await go({ toolset: { ...toolset, call: async () => ({ content: [{ type: "text", text: "x\ud83d" }] }) } });
  ok(sent[1].messages[2].content.isWellFormed(), "half an emoji is not sent");
  plan(says("much too long", "length"), says("short"));
  r = await go();
  ok(
    r.ok && r.text === "short" && /smaller parts/.test(sent[1].messages.at(-1).content),
    "a message cut for its length does not end the task",
    JSON.stringify(r),
  );
  plan(calls(["look", {}]), says("ok"));
  await go({ toolset: { ...toolset, call: async () => (provider({ ...LOCAL, base_url: "http://other/v1" }), { content: [] }) } });
  provider(LOCAL);
  ok(
    sent.length === 2 && sent.every((q) => q.url.startsWith("http://model/")),
    "a provider chosen meanwhile is not sent this conversation",
    sent.map((q) => q.url).join(),
  );

  // ── an answer as it is written ──
  const piece = (delta, finish = null) => ({ choices: [{ delta, finish_reason: finish }] });
  const call = (id, name, text, index = 0) =>
    piece({ tool_calls: [{ index, ...(id ? { id } : {}), function: { ...(name ? { name } : {}), arguments: text } }] });
  used.length = 0;
  plan(
    {
      every: 60,
      events: [
        piece({ reasoning_content: "h" }),
        piece({ reasoning_content: "m" }),
        call("a", "look", ""),
        call("", "", '{"where":'),
        call("", "", '"top"}'),
        call("b", "look", '{"where":"end"}'),
        piece({}, "tool_calls"),
        "[DONE]",
      ],
    },
    { events: [piece({ content: "Do" }), piece({ content: "ne" }), piece({}, "stop")] },
  );
  r = await go({ idleMs: 250 });
  ok(
    r.ok &&
      r.text === "Done" &&
      used.map((u) => u[1].where).join() === "top,end" &&
      sent[1].messages[1].reasoning_content === "hm" &&
      sent[0].stream === true,
    "a long answer is taken as it is written: only silence ends it",
    JSON.stringify([r, used]),
  );
  used.length = 0;
  plan(
    { events: [call("", "look", '{"where":"a"}'), call("", "look", '{"where":'), call("", "", '"b"}'), piece({}, "tool_calls")] },
    says("ok"),
  );
  await go();
  ok(used.map((u) => u[1].where).join() === "a,b", "two calls without ids and with one number are two", JSON.stringify(used));
  plan({ events: [piece({ content: "Do" })] }, says("whole"));
  r = await go();
  ok(r.ok && r.text === "whole" && sent.length === 2, "one that breaks off is asked for again", JSON.stringify(r));

  // ── a model with a smaller window ──
  const wide = { ...toolset, call: async () => ({ content: [{ type: "text", text: "y".repeat(50_000) }] }) };
  const refusal = { status: 400, body: { error: { message: "too many tokens" } } };
  plan(calls(["look", {}]), calls(["look", {}]), calls(["look", {}]), refusal, says("fits"));
  r = await go({ toolset: wide });
  ok(
    r.ok && r.text === "fits" && JSON.stringify(sent[4]).length < JSON.stringify(sent[3]).length - 40_000,
    "a refused request is sent once more with less",
    JSON.stringify(r) + sent.map((q) => JSON.stringify(q).length),
  );
  plan(calls(["look", {}]), calls(["look", {}]), calls(["look", {}]), refusal);
  r = await go({ toolset: wide });
  ok(!r.ok && /too many tokens/.test(r.error) && sent.length === 6, "…and then given up", sent.length);
  plan(calls(["look", {}], ["look", {}]), refusal, says("fits"));
  r = await go({ toolset: wide });
  ok(
    r.ok && sent.length === 3 && JSON.stringify(sent[2]).length < 60_000 && /Ask for less/.test(sent[2].messages.at(-1).content),
    "with nothing older to leave out the last answers are cut, and the model is told",
    JSON.stringify(r),
  );
  const inside = { events: [{ error: { code: 400, message: "too many tokens" } }] };
  const large = { status: 429, body: { error: { message: "request too large" } }, headers: { "retry-after": "0.01" } };
  const full = says("half", "length");
  for (const [name, list] of [
    ["an error inside the answer", [inside]],
    ["a request over the limit of a minute", [large, large, large, large]],
    ["a window that fills up while it answers", [full, full]],
  ]) {
    plan(calls(["look", {}]), ...(name.startsWith("a window") ? [calls(["look", {}]), calls(["look", {}])] : []), ...list, says("fits"));
    r = await go({ toolset: wide });
    ok(
      r.ok && r.text === "fits" && JSON.stringify(sent.at(-1)).length < JSON.stringify(sent.at(-2)).length - 5_000,
      `${name}: asked again with less`,
      JSON.stringify(r) + sent.map((q) => JSON.stringify(q).length),
    );
  }
  const down = Object.assign(new TypeError("fetch failed"), { cause: Object.assign(new AggregateError([]), { code: "ECONNREFUSED" }) });
  ok(unreached(down, "http://model/v1") === "could not reach model (ECONNREFUSED)", "a server that is not running is named");
  const deep = Array.from({ length: 60 }, () => [
    { role: "assistant", raw: { role: "assistant", content: null, reasoning_content: "z".repeat(5000), tool_calls: [] } },
    { role: "tools", answers: [{ id: "c", name: "look", content: [{ type: "text", text: "a page" }] }] },
  ]).flat();
  ok(
    !makeRoom(deep) && deep.every((t) => !t.answers || t.answers[0].content[0].text === "a page"),
    "a model's thinking does not take the room of the pages it read",
  );
  const junk = { content: [{ type: "image", data: Buffer.from("no picture").toString("base64"), mimeType: "image/png" }] };
  ok(
    (await fitFilePictures(junk)).isError &&
      (await fitFilePictures(junk, async () => ({ mime: "image/jpeg", bytes: Buffer.from("small") }))).content[0].mimeType === "image/jpeg",
    "a damaged picture out of a file is a failed tool, not the end of the run",
  );

  // ── room ──
  const picture = (size) => ({ type: "image", data: "A".repeat(size), mimeType: "image/png" });
  const count = (list) =>
    list
      .flatMap((t) => t.answers || [])
      .flatMap((a) => a.content)
      .filter((c) => c.type === "image").length;
  const answered = (...content) => ({ role: "tools", answers: content.map((c, i) => ({ id: `${i}`, name: "look", content: [c] })) });
  const unseen = [
    answered(...Array.from({ length: 8 }, () => picture(1))),
    { role: "assistant", raw: [] },
    answered(...Array.from({ length: 14 }, () => picture(1))),
  ];
  makeRoom(unseen);
  ok(count([unseen[2]]) === 14, "answers that the model has not seen yet are not left out", count([unseen[2]]));
  const heavy = [answered(picture(9e6), picture(9e6)), { role: "assistant", raw: [] }, answered(picture(9e6), picture(9e6), picture(9e6))];
  makeRoom(heavy);
  ok(
    count(heavy) === 2 && /by itself/.test(heavy[2].answers[2].content[0].text),
    "large pictures stay within what a request may hold, and the model is told",
    count(heavy),
  );
  const wrote = (raw) => [
    { role: "user", text: "t" },
    ...Array.from({ length: 40 }, () => [
      { role: "assistant", raw: structuredClone(raw) },
      answered({ type: "text", text: "Wrote" }),
    ]).flat(),
  ];
  const long = JSON.stringify({ name: "a.txt", content: "x".repeat(15_000) });
  for (const raw of [
    { role: "assistant", tool_calls: [{ id: "c", function: { name: "write_file", arguments: long } }] },
    [{ type: "tool_use", id: "c", name: "write_file", input: JSON.parse(long) }],
  ]) {
    const files = wrote(raw);
    makeRoom(files);
    const size = JSON.stringify(files).length;
    const first = files[1].raw.tool_calls ? JSON.parse(files[1].raw.tool_calls[0].function.arguments) : files[1].raw[0].input;
    ok(
      size < 260_000 && first.name === "a.txt" && JSON.stringify(files.at(-2).raw) === JSON.stringify(raw),
      "the files it wrote long ago are shortened, the last one is not",
      size,
    );
  }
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
    kept.filter((k) => k.picture).length === 5 &&
      kept.at(-1).picture &&
      kept.at(-1).text &&
      !kept[0].text &&
      kept.filter((k) => k.text).length === 5,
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

  plan(
    { body: { content: [{ type: "tool_use", id: "t1", name: "look", input: {} }], stop_reason: "tool_use" } },
    { body: { content: [{ type: "text", text: "ok" }], stop_reason: "end_turn" } },
  );
  await go({ toolset: { ...toolset, call: async () => ({ content: [{ type: "text", text: " \n" }] }) } });
  ok(sent[1].messages[2].content[0].content[0].text === "(nothing)", "an empty page is said to be one: that API refuses a blank text");

  plan(
    { body: { content: [{ type: "tool_use", id: "t1", name: "look", input: {} }], stop_reason: "tool_use" } },
    { body: { content: [], stop_reason: "end_turn" } },
    { body: { content: [{ type: "text", text: "Xong." }], stop_reason: "end_turn" } },
  );
  r = await go();
  ok(
    r.ok && r.text === "Xong." && sent[2].messages.length === 4 && /without a word/.test(sent[2].messages[3].content[0].text),
    "asked for its answer after it ended without a word, in that API's form too",
    JSON.stringify([r, sent[2]?.messages?.slice(2)]).slice(0, 400),
  );

  used.length = 0;
  const block = (index, content_block, ...deltas) => [
    { type: "content_block_start", index, content_block },
    ...deltas.map((delta) => ({ type: "content_block_delta", index, delta })),
    { type: "content_block_stop", index },
  ];
  plan(
    {
      events: [
        { type: "message_start", message: { content: [] } },
        { type: "ping" },
        ...block(
          0,
          { type: "thinking", thinking: "", signature: "" },
          { type: "thinking_delta", thinking: "hm" },
          { type: "signature_delta", signature: "s" },
        ),
        ...block(
          1,
          { type: "tool_use", id: "t1", name: "look", input: {} },
          { type: "input_json_delta", partial_json: "" },
          { type: "input_json_delta", partial_json: '{"where":' },
          { type: "input_json_delta", partial_json: '"top"}' },
        ),
        ...block(2, { type: "tool_use", id: "t2", name: "look", input: {} }, { type: "input_json_delta", partial_json: "{broken" }),
        { type: "message_delta", delta: { stop_reason: "tool_use" } },
        { type: "message_stop" },
      ],
    },
    {
      events: [
        ...block(0, { type: "text", text: "" }, { type: "text_delta", text: "Do" }, { type: "text_delta", text: "ne" }),
        { type: "message_delta", delta: { stop_reason: "end_turn" } },
        { type: "message_stop" },
      ],
    },
  );
  r = await go();
  const streamed = sent[1].messages[1].content;
  ok(
    r.ok &&
      r.text === "Done" &&
      used.length === 1 &&
      used[0][1].where === "top" &&
      JSON.stringify(streamed[0]) === JSON.stringify(thought) &&
      JSON.stringify(streamed[2].input) === "{}" &&
      /not valid JSON/.test(JSON.stringify(sent[1].messages[2])),
    "Anthropic's answer is put together from its events",
    JSON.stringify([r, streamed]),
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
