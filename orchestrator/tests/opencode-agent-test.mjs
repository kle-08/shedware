// Building with another provider's model (issue #185, step 4), the parts that need no cage: which build agent goes
// with which provider, what `opencode` is told, and the door through which it reaches the model without holding the
// key (llm/model-door.ts). The run itself: opencode-caged-test (local set).
import "./test-env.mjs"; // FIRST: throwaway folders + the write guard
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import { dirname } from "node:path";
import {
  BUILD_AGENTS,
  OPENCODE_VERSION,
  buildAgentEnv,
  buildAgentModel,
  buildChoice,
  hardBuildModel,
  opencodePermissions,
  opencodeTools,
  selectBuildAgent,
} from "../build/build-agents.mjs";
import { buildServiceApp } from "../build/service-build.mjs";
import { paths } from "../config/paths.ts";
import { openModelDoor } from "../llm/model-door.ts";

let pass = 0,
  total = 0;
const ok = (c, m, extra = "") => {
  total++;
  if (c) pass++;
  console.log(`${c ? "ok   " : "FAIL "} ${m}${c || !extra ? "" : "  — " + String(extra).slice(0, 400)}`);
};
const vault = paths.keyDir("secrets.json");
mkdirSync(dirname(vault), { recursive: true });
const providers = (v) => writeFileSync(paths.keyDir("providers.json"), JSON.stringify(v));
const { opencode, claude } = BUILD_AGENTS;

// ── which agent ──
providers({});
ok(selectBuildAgent({}) === claude, "with nothing chosen the Claude CLI builds");
providers({ os: { provider: "openai", model: "vendor/big" } });
ok(
  selectBuildAgent({}) === opencode && buildAgentModel(opencode) === "vendor/big",
  "another provider chosen in one place: building follows",
);
ok(
  selectBuildAgent({ PAI_BUILD_AGENT: "claude" }) === claude && selectBuildAgent({ PAI_BUILD_AGENT: "constructor" }) === opencode,
  "PAI_BUILD_AGENT overrides it, a name it does not know changes nothing",
);
ok(hardBuildModel(opencode) === "vendor/big", "the last try of a failing build is not given the Claude CLI's name for a model");
providers({ os: { provider: "openai", model: "vendor/big" }, work: { "build-hard": { model: "vendor/bigger" } } });
ok(
  hardBuildModel(opencode) === "vendor/bigger" && buildChoice(true).model === "vendor/bigger",
  "…but a stronger one that is written down is used",
);
providers({ work: { build: { provider: "openai", base_url: "http://x/v1" } } });
ok(
  selectBuildAgent({}) === opencode && buildChoice(true).provider === "openai" && buildAgentModel(opencode) === "gpt-4o",
  "a line for building alone is enough; the last try stays with its provider",
  JSON.stringify(buildChoice(true)),
);

// ── the version ──
const repo = (f) => readFileSync(new URL(`../../${f}`, import.meta.url), "utf8");
ok(
  ["Dockerfile", "docs/models.md"].every((f) => repo(f).includes(`npm install -g @opencode/cli@${OPENCODE_VERSION}`)),
  "Docker and the documentation install the version this was tried with",
);

providers({
  os: { provider: "openai", model: "small", base_url: "http://home/v1" },
  work: { build: { provider: "anthropic", model: "strong" } },
});
ok(
  buildChoice(true).model === "strong" && hardBuildModel(opencode) === "strong",
  "the last try is never given to the default's model when another one builds",
  JSON.stringify(buildChoice(true)),
);

// ── what it is told ──
const allowed = (tools) =>
  opencodePermissions(tools)
    .filter((p) => p.effect === "allow")
    .map((p) => `${p.action}:${p.resource}`);
const js = allowed("Read,Edit,Bash(node:*)");
ok(
  opencodePermissions("Read")[0].action === "*" && opencodePermissions("Read")[0].effect === "deny",
  "everything is refused that is not named",
);
ok(
  js.includes("edit:*") && js.includes("shell:node *") && !js.some((a) => a.startsWith("write") || a === "shell:*"),
  "a change of an app may edit and run node: no whole new files, no other command",
  js.join(),
);
ok(
  opencodeTools("Read,Edit,Bash(node:*),Bash(cargo:*)").join() === "read,glob,grep,edit,shell",
  "…and the model is offered no tool to write whole files",
);
ok(
  allowed("Read,Bash(cargo:*),WebFetch,Bash(*)")
    .filter((a) => /shell|web/.test(a))
    .join() === "shell:cargo,shell:cargo *",
  "a tool it does not know is not allowed",
);
const files = opencode.files({
  door: { url: "http://127.0.0.1:1/v1", token: "run-token" },
  provider: "openai",
  model: "vendor/big",
  tools: "Read",
});
const config = JSON.parse(files[".config/opencode/opencode.json"]);
ok(
  config.providers.os.settings.apiKey === "run-token" && config.update === "disable" && config.model === "os/model",
  "its configuration names the door, not the provider",
);
writeFileSync(vault, JSON.stringify({ OPENAI: "REAL-KEY", ROUTER: "ROUTER-KEY" }));
ok(
  Object.keys(buildAgentEnv(opencode, "openai/gpt-4o", () => "REAL-KEY")).length === 0,
  "no key in its environment, whatever the model is called",
);
ok(
  opencode.stdin && !JSON.stringify(opencode.args({ prompt: "SECRET PLAN" })).includes("SECRET"),
  "the prompt is not in the list of processes",
);
const line = (o) => opencode.parseLine(JSON.stringify(o));
const used = (tool, input, status = "completed") => line({ type: "tool_use", part: { tool, state: { status, input } } });
ok(
  used("edit", { path: "src/app.js" })?.phase === "editing app.js" && used("shell", { command: "node  x.js" })?.phase === "run: node x.js",
  "its steps are shown as the owner reads them",
);
ok(
  used("shell", { command: "id" }, "error") === null &&
    line({ type: "text" }) === null &&
    opencode.parseLine("{oops") === null &&
    opencode.parseLine("null") === null,
  "a refused step and a line that is not one are not",
);
ok(
  line({ type: "background_wait", jobs: [{ id: "sh_1", kind: "shell" }] })?.done === true,
  "waiting for a command the agent left running is the end of its work",
);
ok(
  opencode.files({ door: { url: "u", token: "t" }, provider: "openai", model: "m", tools: "Read", reference: "THE REFERENCE" })[
    ".config/opencode/AGENTS.md"
  ] === "THE REFERENCE" &&
    !(".config/opencode/AGENTS.md" in opencode.files({ door: { url: "u", token: "t" }, provider: "openai", model: "m", tools: "Read" })),
  "the app's API reference is given as its own instructions",
);
ok(line({ type: "error", error: { type: "provider.auth", message: "bad key" } })?.result === "bad key", "an error is given as the reason");

// ── a program that is not there ──
const PATH0 = process.env.PATH;
process.env.PATH = "/nowhere";
const service = await buildServiceApp({ id: "test-service", text: "a service" });
process.env.PATH = PATH0;
ok(
  !service.ok && /opencode is not installed/.test(service.error),
  "a service is not made of the starter alone: the reason is given",
  JSON.stringify(service),
);

// ── the door ──
const seen = [];
let answer = (res) => res.end("{}");
const server = createServer(async (req, res) => {
  let body = "";
  for await (const c of req) body += c;
  seen.push({ url: req.url, key: req.headers.authorization || req.headers["x-api-key"], body: JSON.parse(body) });
  req.on("close", () => {});
  res.on("close", () => (seen.at(-1).closed = true));
  answer(res);
});
await new Promise((done) => server.listen(0, "127.0.0.1", done));
const base = `http://127.0.0.1:${server.address().port}/api/v1`;
let beats = 0;
const door = await openModelDoor(
  { provider: "openai", model: "vendor/big", base_url: base, key_name: "ROUTER" },
  { tools: ["read", "edit"], onActivity: () => beats++ },
);
const ask = (o = {}) =>
  fetch(o.url || `${door.url}/chat/completions`, {
    method: o.method || "POST",
    headers: { authorization: `Bearer ${o.token ?? door.token}`, ...o.headers },
    ...(o.method === "GET" ? {} : { body: o.body ?? JSON.stringify({ model: "model", messages: ["hi"] }) }),
    signal: o.signal,
  });
let r = await ask();
ok(
  r.ok &&
    seen[0].url === "/api/v1/chat/completions" &&
    seen[0].key === "Bearer ROUTER-KEY" &&
    seen[0].body.model === "vendor/big" &&
    seen[0].body.messages[0] === "hi",
  "a request is passed on with the owner's key and the chosen model",
  JSON.stringify(seen[0]),
);
seen.length = 0;
const tool = (name) => ({ type: "function", function: { name } });
await ask({
  body: JSON.stringify({
    messages: [],
    tools: [tool("read"), tool("write"), { type: "web_search" }, { type: "router:web_search", name: "read", function: { name: "read" } }],
    stream: true,
    max_completion_tokens: 99999,
    models: ["dear/model"],
    plugins: [{ id: "web" }],
    mcp_servers: [{}],
  }),
});
ok(
  Object.keys(seen[0].body).sort().join() === "messages,model,stream,tools" &&
    seen[0].body.tools.length === 1 &&
    seen[0].body.tools[0].function.name === "read",
  "a tool this build was not given is not offered to the model, and nothing else a provider would do is asked of it",
  JSON.stringify(seen[0].body),
);
seen.length = 0;
const refused = [];
for (const o of [
  { token: "wrong" },
  { token: "" },
  { headers: { origin: "http://page.example" } },
  { url: `${door.url}/models` },
  { url: `${door.url}/files` },
  { method: "GET" },
  { body: "not json" },
  { body: "null" },
])
  refused.push((await ask(o)).status);
ok(
  refused.join() === "401,401,403,404,404,404,400,400" && !seen.length,
  "without the token, from a web page, or for anything but a conversation: nothing is passed on",
  refused.join(),
);
answer = (res) => {
  res.writeHead(429, { "content-type": "application/json", "retry-after": "7" });
  res.end('{"error":{"message":"slow down"}}');
};
r = await ask();
beats = 0;
await new Promise((f) => setTimeout(f, 1200));
ok(beats >= 1, "the wait a provider asks for is not silence", beats);
ok(r.status === 429 && r.headers.get("retry-after") === "7" && /slow down/.test(await r.text()), "a refusal comes back as it was given");
answer = (res) => {
  res.writeHead(302, { location: "http://127.0.0.1:1/elsewhere" });
  res.end();
};
ok((await ask()).status === 502, "a redirect is not followed: the key goes to one address");
answer = async (res) => {
  res.writeHead(200, { "content-type": "text/event-stream" });
  for (let i = 0; i < 5; i++) {
    res.write(`data: ${i}\n\n`);
    await new Promise((f) => setTimeout(f, 30));
  }
  res.end();
};
beats = 0;
r = await ask();
ok(
  (await r.text()).split("data:").length === 6 && r.headers.get("content-type") === "text/event-stream" && beats >= 5,
  "an answer comes through as it is written, and each piece is a sign of life",
  beats,
);
answer = (res) => {
  res.writeHead(200, { "content-type": "text/event-stream" });
  res.write("data: 1\n\n");
};
const left = await ask();
seen.length = 1;
const reading = left.text().then(
  () => "whole",
  () => "cut",
);
door.close();
const end = await reading;
for (let i = 0; i < 40 && !seen[0].closed; i++) await new Promise((f) => setTimeout(f, 25));
ok(end === "cut" && seen[0].closed, "when the run is over the answer is cut off, at the provider too", end);
ok(
  await ask().then(
    () => false,
    () => true,
  ),
  "…and the door is gone",
);
// That API has one address: the request is caught before it leaves.
writeFileSync(vault, JSON.stringify({ ANTHROPIC: "ANT-KEY" }));
const other = await openModelDoor({ provider: "anthropic" }, { tools: ["read"] });
const realFetch = globalThis.fetch;
let sent = null;
globalThis.fetch = async (url, init) => {
  if (!String(url).startsWith("https://api.anthropic.com/")) return realFetch(url, init);
  sent = { key: init.headers["x-api-key"], body: JSON.parse(init.body) };
  return new Response("{}");
};
await fetch(`${other.url}/messages`, {
  method: "POST",
  headers: { "x-api-key": other.token },
  body: JSON.stringify({
    messages: [],
    tools: [
      { name: "read", input_schema: {} },
      { type: "web_fetch_1", name: "read" },
    ],
    max_tokens: 128000,
  }),
});
globalThis.fetch = realFetch;
other.close();
writeFileSync(vault, "{}");
ok(
  sent?.key === "ANT-KEY" && sent.body.tools.length === 1 && !sent.body.tools[0].type && sent.body.max_tokens === 32000,
  "the same for the Messages API, which must be told a length",
  JSON.stringify(sent),
);
// The length of an answer is passed on when the model's size is written down (second review).
{
  writeFileSync(vault, JSON.stringify({ ROUTER: "ROUTER-KEY" }));
  const lengths = [];
  const upstream = createServer(async (req, res) => {
    let body = "";
    for await (const c of req) body += c;
    lengths.push(JSON.parse(body).max_completion_tokens);
    res.end("{}");
  });
  await new Promise((done) => upstream.listen(0, "127.0.0.1", done));
  const to = { provider: "openai", model: "m", base_url: `http://127.0.0.1:${upstream.address().port}/v1`, key_name: "ROUTER" };
  for (const choice of [to, { ...to, context: 32000 }]) {
    const d = await openModelDoor(choice, { tools: [] });
    await fetch(`${d.url}/chat/completions`, {
      method: "POST",
      headers: { authorization: `Bearer ${d.token}` },
      body: JSON.stringify({ messages: [], max_completion_tokens: 64000 }),
    });
    d.close();
  }
  upstream.closeAllConnections();
  upstream.close();
  writeFileSync(vault, "{}");
  ok(
    lengths[0] === undefined && lengths[1] === 32000,
    "the length the program asks for is passed on (capped) when the model's size is known",
    JSON.stringify(lengths),
  );
}
const none = await openModelDoor({ provider: "anthropic" });
ok(
  !none.ok && /key/.test(none.error) && !(await openModelDoor({ provider: "claude-cli" })).ok,
  "no key, or a provider without an API: no door, and the reason",
);
server.closeAllConnections();
await new Promise((done) => server.close(done));
const deaf = await openModelDoor({ provider: "openai", base_url: base, key_name: null });
r = await fetch(`${deaf.url}/chat/completions`, { method: "POST", headers: { authorization: `Bearer ${deaf.token}` }, body: "{}" });
ok(r.status === 502 && /could not reach 127\.0\.0\.1:\d+ \(ECONNREFUSED\)/.test(await r.text()), "a server that is not running is named");
deaf.close();

console.log(`\n${pass}/${total} passed`);
process.exit(pass === total ? 0 : 1);
