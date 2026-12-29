// The owner's choice of provider (issue #185, step 5): what is saved and signed, where a key may go, what comes back
// with the provider that was there before, and what "Try it" finds out. Stand-in servers, no real provider.
import "./test-env.mjs"; // FIRST: throwaway folders + the write guard
import { createHash, generateKeyPairSync, sign } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import { dirname } from "node:path";
import { createModelSettings } from "../config/model-settings.ts";
import { paths } from "../config/paths.ts";
import { workWithTools } from "../llm/tool-loop.ts";
import { BUILD_AGENTS } from "../build/build-agents.mjs";
import { choiceFor } from "../llm/models.ts";
import { baseProblem, createProviderSetting, modelKeyNames, wantedProvider } from "../llm/provider-setting.ts";
import { pairDevice } from "../security/devices.ts";

let pass = 0,
  total = 0;
const ok = (c, m, extra = "") => {
  total++;
  if (c) pass++;
  console.log(`${c ? "ok   " : "FAIL "} ${m}${c || !extra ? "" : "  — " + String(extra).slice(0, 500)}`);
};
const file = paths.keyDir("providers.json");
const vault = paths.keyDir("secrets.json");
mkdirSync(dirname(vault), { recursive: true });
const write = (p, v) => writeFileSync(p, JSON.stringify(v));
const read = (p) => JSON.parse(readFileSync(p, "utf8"));
const logged = [];
const set = createProviderSetting({ logActivity: (_, text) => logged.push(text), tx: (k) => k });
const { publicKey, privateKey } = generateKeyPairSync("ed25519");
const sha = (s) => createHash("sha256").update(s).digest("hex");
const signed = (message) => {
  const ts = Date.now();
  return `${ts}.${sign(null, Buffer.from(`${message}\n${ts}`), privateKey).toString("base64")}`;
};
const save = (body) => {
  const c = set.handleCheckProvider(body);
  return set.handleSetProvider({ ...body, signature: signed(`model-provider:${c.place}:${body.key ? sha(body.key) : ""}`) });
};

// ── addresses ──
ok(
  [
    "https://openrouter.ai/api/v1",
    "http://127.0.0.1:11434/v1",
    "http://ollama:11434/v1",
    "http://192.168.1.9/v1",
    "http://100.100.1.1/v1",
    "http://[::1]:80/v1",
  ].every((b) => !baseProblem(b)),
  "an address on the web with https, and a server at home, may be used",
);
ok(
  [
    "http://api.example.com/v1",
    "http://172.32.0.1/v1",
    "http://169.254.169.254/v1",
    "http://10.example.com/v1",
    "http://127.0.0.1.example.com/v1",
  ].every((b) => baseProblem(b) === "plain"),
  "a key does not cross the internet unencrypted",
  [
    "http://api.example.com/v1",
    "http://172.32.0.1/v1",
    "http://169.254.169.254/v1",
    "http://10.example.com/v1",
    "http://127.0.0.1.example.com/v1",
  ].map(baseProblem),
);
ok(
  ["ftp://x/v1", "nonsense", "https://u:p@x.com/v1", "https://x.com/v1?key=1"].every((b) => baseProblem(b) === "format"),
  "what is no plain address is refused",
);
const other = { provider: "openai", baseUrl: "https://router.example/api/v1/chat/completions/", model: "vendor/big" };
ok(
  wantedProvider(other).os.base_url === "https://router.example/api/v1" &&
    wantedProvider({ ...other, baseUrl: "https://api.openai.com/v1/" }).os.base_url === undefined,
  "an address copied with too much on it is put right",
);
ok(
  !wantedProvider({ ...other, model: "" }).ok &&
    !wantedProvider({ ...other, context: "12" }).ok &&
    wantedProvider({ ...other, context: "32k" }).error === "err.provider.context" &&
    wantedProvider({ ...other, context: "" }).ok &&
    wantedProvider({ ...other, context: 32000 }).os.context === 32000 &&
    !wantedProvider({ ...other, key: "a b" }).ok &&
    !wantedProvider({ provider: "x" }).ok,
  "a missing model, a wrong size, a broken key, an unknown provider",
);

const NAME = `MODEL_KEY.router.example.${sha("https://router.example/api/v1").slice(0, 8)}`;

// ── saving ──
write(vault, { OPENAI: "OPENAI-SECRET", GMAIL: "MAIL-SECRET" });
ok(set.handleSetProvider(other).error === "no paired device" && !existsSync(file), "nothing is changed without a device");
pairDevice({ pub: publicKey.export({ type: "spki", format: "pem" }) });
ok(
  set.handleSetProvider({ ...other, signature: "0.AAAA" }).error === "bad device signature" && !existsSync(file),
  "…nor without its signature",
);
ok(
  set.handleSetProvider({ ...other, key: "NEW", signature: signed("model-provider:openai https://router.example/api/v1:") }).error ===
    "bad device signature",
  "…nor with one for something else",
);
let r = save({ ...other, key_name: "GMAIL" });
ok(
  r.ok &&
    choiceFor("chat").model === "vendor/big" &&
    choiceFor("build").base_url === "https://router.example/api/v1" &&
    r.now.keySet === false,
  "one choice, and chat and builds follow",
  JSON.stringify(r),
);
ok(
  read(file).os.key_name === null && !/SECRET|GMAIL/.test(JSON.stringify(r)),
  "no other key of the vault can be sent there, nor OpenAI's own",
  readFileSync(file, "utf8"),
);
r = save({ ...other, key: "ROUTER-KEY" });
ok(
  read(vault)[NAME] === "ROUTER-KEY" &&
    read(file).os.key_name === NAME &&
    r.now.keySet &&
    !JSON.stringify([r, logged, read(file)]).includes("ROUTER-KEY"),
  "a key is kept in the vault, under the name of its server",
);
ok(
  (statSync(file).mode & 0o777) === 0o600 && modelKeyNames().join() === NAME,
  "the file is the owner's alone, and the key is on their list",
);
r = set.handleSetProvider({ ...other, model: "vendor/small", sees: "vendor/eyes", context: "32000" });
ok(r.ok && read(file).os.key_name === NAME, "another model of the same server needs no signature, and keeps the key", JSON.stringify(r));
ok(
  choiceFor("chat").context === 32000 &&
    choiceFor("chat").sees === undefined &&
    choiceFor("chat", { pictures: true }).model === "vendor/eyes" &&
    choiceFor("vision").model === "vendor/eyes" &&
    choiceFor("vision").context === undefined &&
    choiceFor("build").model === "vendor/small",
  "what is shown a picture goes to the model that sees",
);
const conf = (context) =>
  JSON.parse(
    BUILD_AGENTS.opencode.files({ door: { url: "u", token: "t" }, provider: "openai", model: "m", context, tools: "Read" })[
      ".config/opencode/opencode.json"
    ],
  ).providers.os.models.model;
ok(
  conf(32000).limit.context === 32000 && conf(32000).limit.output === 8000 && conf().limit === undefined,
  "the program that builds is told how much the model holds",
);

// ── there and back ──
write(file, {
  ...read(file),
  work: { design: { model: "vendor/design" }, research: { provider: "anthropic", model: "a" } },
  tiers: { fast: { provider: "claude-cli" } },
});
r = save({ provider: "claude-cli" });
ok(
  r.ok && choiceFor("chat").provider === "claude-cli" && read(file).work.design === undefined && read(file).work.research.model === "a",
  "back to Claude: a line with a model of the other provider steps aside, one that names its provider stays",
  readFileSync(file, "utf8"),
);
ok(
  r.own.join() === "research,ai fast" &&
    r.places.find((p) => p.baseUrl)?.model === "vendor/small" &&
    r.places.find((p) => p.baseUrl).keySet,
  "the picker still knows the other server, and which lines do not follow",
  JSON.stringify(r),
);
r = save({ ...other, model: "vendor/small" });
ok(choiceFor("design").model === "vendor/design" && read(file).os.key_name === NAME, "there again: its lines and its key come back");
save({ provider: "anthropic", key: "ANT-KEY" });
ok(read(vault).ANTHROPIC === "ANT-KEY" && choiceFor("chat").provider === "anthropic", "a key for Anthropic goes under its usual name");
write(vault, { anthropic: "OLD", ANTHROPIC: "OLDER" });
save({ provider: "anthropic", key: "ANT-NEW" });
ok(read(vault).anthropic === "ANT-NEW", "with two spellings in the vault, the one that is read is the one that is replaced");
save({ ...other, key: "KEY-A" });
save({ ...other, baseUrl: "https://router.example/tenant-b/v1", key: "KEY-B" });
ok(
  Object.values(read(vault)).includes("KEY-A") &&
    Object.values(read(vault)).includes("KEY-B") &&
    wantedProvider({ ...other, baseUrl: "https://router.example/tenant-c/v1" }).os.key_name === null,
  "two addresses on one host do not share a key",
);

// ── lines of the provider before, and lines that say everything themselves (second review) ──
write(file, {
  os: { provider: "anthropic" },
  work: {
    build: { provider: "anthropic", model: "strong" },
    design: { model: "pretty" },
    code: { provider: "anthropic" },
    data: { provider: "openai", model: "o3" },
  },
});
write(vault, { ANTHROPIC: "K", OPENAI: "OPENAI-SECRET" });
r = save({ ...other, key: "KEY-A" });
const data = choiceFor("data");
ok(
  choiceFor("build").provider === "anthropic" &&
    choiceFor("build").model === "strong" &&
    choiceFor("design").model === "vendor/big" &&
    choiceFor("code").model === "vendor/big",
  "a line that names its provider and model stays; one that left its model to the default steps aside",
  readFileSync(file, "utf8"),
);
ok(
  data.base_url === "https://api.openai.com/v1" && data.model === "o3" && data.key_name === "OPENAI",
  "a line that means OpenAI itself is not taken for the new server's",
  JSON.stringify(data),
);
r = save({ provider: "anthropic" });
ok(
  choiceFor("build").model === "strong" &&
    choiceFor("design").model === "pretty" &&
    choiceFor("code").provider === "anthropic" &&
    choiceFor("data").base_url === "https://api.openai.com/v1",
  "back again: what stepped aside comes back, the rest is as it was",
  readFileSync(file, "utf8"),
);
// There and back over the provider a line names: it is still there (it was kept with the provider passed through).
write(file, { work: { data: { provider: "anthropic", model: "s" }, code: { provider: "openai", model: "o3" } } });
save({ provider: "anthropic" });
save({ provider: "claude-cli" });
save({ provider: "openai", model: "gpt", key: "OPENAI-KEY-2" });
save({ ...other, key: "KEY-A" });
save({ provider: "claude-cli" });
ok(
  choiceFor("data").provider === "anthropic" &&
    choiceFor("data").model === "s" &&
    choiceFor("code").provider === "openai" &&
    choiceFor("code").model === "o3" &&
    choiceFor("code").base_url === "https://api.openai.com/v1" &&
    choiceFor("chat").provider === "claude-cli",
  "passing through the provider a line names does not take the line away",
  readFileSync(file, "utf8"),
);

// ── a file written by hand ──
write(file, { os: { provider: "openai", model: "a", base_url: "https://router.example/api/v1/", key_name: "MY_ROUTER" } });
write(vault, { MY_ROUTER: "HAND-KEY", WORK_OPENAI: "WORK-KEY" });
r = set.handleSetProvider({ ...other, baseUrl: set.handleGetProvider().now.baseUrl, model: "b" });
ok(
  r.ok && r.now.keySet && read(file).os.key_name === "MY_ROUTER" && choiceFor("chat").model === "b",
  "an address with a stroke too many is the same server: no signature, and its key stays",
  JSON.stringify(r),
);
write(file, { os: { provider: "openai", model: "a", key_name: "WORK_OPENAI" } });
r = set.handleSetProvider({ provider: "openai", model: "b" });
ok(r.now.keySet && read(file).os.key_name === "WORK_OPENAI", "the key named for OpenAI itself stays too", JSON.stringify(r));
write(file, {
  os: { provider: "openai", model: "a", base_url: "https://router.example/api/v1" },
  work: { build: { provider: "openai", model: "vendor/coder" } },
});
r = save({ provider: "openai", model: "gpt" });
ok(
  choiceFor("build").model === "gpt" && !r.own.length,
  "a line that belongs to the server before does not go to the new one",
  readFileSync(file, "utf8"),
);
write(file, {});
process.env.PAI_LLM_PROVIDER = "openai";
process.env.PAI_LLM_BASE_URL = "https://router.example/api/v1";
process.env.PAI_LLM_KEY_NAME = "MY_ROUTER";
ok(wantedProvider(other).os.key_name === "MY_ROUTER", "what the environment sets is tried with its own key");
delete process.env.PAI_LLM_KEY_NAME;
ok(!("key_name" in wantedProvider(other).os), "…also when it names none, and OpenAI's is the one sent");
delete process.env.PAI_LLM_BASE_URL;
delete process.env.PAI_LLM_PROVIDER;
writeFileSync(file, "{ broken");
ok(
  save(other).error === "err.provider.file" && readFileSync(file, "utf8") === "{ broken",
  "a file that cannot be read is not written over",
);
write(file, {});
process.env.PAI_LLM_PROVIDER = "openai";
ok(save(other).error === "err.provider.fixed" && set.handleGetProvider().fixed, "what the environment sets is not changed from here");
delete process.env.PAI_LLM_PROVIDER;

// ── what follows it ──
write(vault, { OPENAI: "K" });
write(file, { os: { provider: "openai" } });
ok(
  createModelSettings({ logActivity: () => {}, tx: (k) => k }).handleGetModels().answers === "gpt-4o",
  "with no model named, the one that then answers is shown",
);
write(file, { os: { provider: "openai", model: "tiny", context: 8000 } });
const page = "x".repeat(38000);
const sizes = [];
const small = await workWithTools({
  work: "browse",
  prompt: "go",
  toolset: { tools: [{ name: "look", description: "", inputSchema: {} }], call: async () => ({ content: [{ type: "text", text: page }] }) },
  timeoutMs: 5000,
  idleMs: 5000,
  ask: async ({ turns }) => {
    if (turns.length === 1)
      return {
        ok: true,
        raw: { role: "assistant", content: null, tool_calls: [] },
        text: "",
        calls: [{ id: "1", name: "look", args: {} }],
      };
    sizes.push(turns.at(-1).answers[0].content[0].text.length);
    return sizes.at(-1) > 16000 ? { ok: false, error: "400: too long", refused: true } : { ok: true, raw: {}, text: "done", calls: [] };
  },
});
ok(small.ok && sizes.length === 2, "a page too long for a small model is cut to what it holds", JSON.stringify([small, sizes]));
write(file, {});

// ── Claude's two models, one of them named in the environment ──
{
  const { settings } = await import("../config/settings.ts");
  const models = createModelSettings({ logActivity: () => {}, tx: (k) => k });
  settings.set("PAI_MASTER_MODEL", "fable");
  const kept = models.handleSetModels({ master: "fable", builder: "opus" });
  ok(
    kept.ok && settings.str("PAI_MASTER_MODEL") === "fable" && settings.str("PAI_AGENT_MODEL") === "opus",
    "a name that is none of the three stays when the other is changed",
    JSON.stringify(kept),
  );
  ok(
    !models.handleSetModels({ master: "nonsense", builder: "opus" }).ok && !models.handleSetModels({ master: "", builder: "opus" }).ok,
    "…and no other name is taken",
  );
  settings.set("PAI_MASTER_MODEL", "sonnet");
}

// ── trying it ──
let kind = "able";
const asked = [];
const server = createServer(async (req, res) => {
  let body = "";
  for await (const c of req) body += c;
  const j = body ? JSON.parse(body) : {};
  asked.push({ url: req.url, key: req.headers.authorization, model: j.model });
  const send = (code, o) => (res.writeHead(code, { "content-type": "application/json" }), res.end(JSON.stringify(o)));
  if (kind === "locked") return send(401, { error: { message: `bad key ${String(req.headers.authorization).slice(7)}` } });
  if (req.url.endsWith("/models")) return send(200, { data: [{ id: "one" }, { id: "two words" }, { id: 3 }, { id: "two" }] });
  const say = (message) => send(200, { choices: [{ message, finish_reason: "stop" }] });
  if (j.tools) {
    if (kind === "busy") return send(429, { error: { message: "slow down" } });
    if (j.model === "eyes-without-hands") return send(400, { error: { message: "tools are not supported" } });
    if (kind === "plain") return send(400, { error: { message: "tools are not supported" } });
    return say({ content: null, tool_calls: [{ id: "1", type: "function", function: { name: "note", arguments: '{"word":"blue"}' } }] });
  }
  if (JSON.stringify(j.messages).includes("image_url"))
    return kind === "plain" ? send(400, { error: { message: "no images" } }) : say({ content: "Red." });
  return say({ content: "ready" });
});
await new Promise((done) => server.listen(0, "127.0.0.1", done));
const near = { provider: "openai", baseUrl: `http://127.0.0.1:${server.address().port}/v1`, model: "m", sees: "eyes" };
const before = [readFileSync(file, "utf8"), readFileSync(vault, "utf8")].join();
let t = await set.handleTryProvider({ ...near, key: "TYPED-KEY" });
ok(
  t.answers && t.tools.able && t.pictures.able && t.models.join() === "one,two" && t.builder.name === "opencode",
  "a model that can do it all, and the server's list",
  JSON.stringify(t),
);
ok(
  asked.every((a) => a.key === "Bearer TYPED-KEY") && asked.some((a) => a.model === "eyes"),
  "the key that is typed is used, and the model for pictures is asked about pictures",
);
ok([readFileSync(file, "utf8"), readFileSync(vault, "utf8")].join() === before, "trying changes nothing");
asked.length = 0;
kind = "plain";
t = await set.handleTryProvider(near);
ok(
  t.answers && t.tools.able === false && t.pictures.able === false && asked.every((a) => !a.key),
  "a model without tools or eyes still answers; no key of another provider is sent to it",
  JSON.stringify([t, asked]),
);
kind = "able";
asked.length = 0;
t = await set.handleTryProvider({ ...near, sees: "eyes-without-hands" });
ok(
  t.tools.able &&
    t.seesTools?.able === false &&
    (await set.handleTryProvider({ ...near, sees: "eyes" })).seesTools.able &&
    !("seesTools" in (await set.handleTryProvider({ ...near, sees: "" }))),
  "the model for pictures is asked whether it can call tools: it does the assistant's browser",
  JSON.stringify(t),
);
kind = "busy";
t = await set.handleTryProvider(near);
ok(
  t.answers && t.tools.able === null && /slow down/.test(t.tools.why) && t.pictures.able,
  "a server that is busy is not a model that cannot",
  JSON.stringify(t),
);
kind = "locked";
t = await set.handleTryProvider({ ...near, key: "TYPED-KEY" });
ok(
  !t.answers && /bad key/.test(t.error) && !t.error.includes("TYPED-KEY"),
  "a wrong key: the server's reason, without the key",
  JSON.stringify(t),
);
server.closeAllConnections();
await new Promise((done) => server.close(done));
const t0 = Date.now();
t = await set.handleTryProvider(near);
ok(
  !t.answers && /could not reach|ECONNREFUSED|fetch failed/i.test(t.error) && Date.now() - t0 < 3000,
  "a server that is not there is said so at once",
  JSON.stringify([t, Date.now() - t0]),
);

console.log(`\n${pass}/${total} passed`);
process.exit(pass === total ? 0 : 1);
