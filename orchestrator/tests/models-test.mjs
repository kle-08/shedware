// Which model does which kind of work (llm/models.ts, issue #185): one setting, and every kind follows it. Pure: no
// model is called.   node orchestrator/tests/models-test.mjs
import "./test-env.mjs";
import { mkdirSync, rmSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";
import { paths } from "../config/paths.ts";
import { hardBuildModel, BUILD_AGENTS, buildAgentModel } from "../build/build-agents.mjs";
import { ask as askAi, providerName } from "../llm/ai.mjs";
import { complete } from "../llm/llm.mjs";
import { modelStatus } from "../llm/model-status.ts";
import { choiceFor, cliModelFor } from "../llm/models.ts";

let pass = 0,
  total = 0;
const ok = (c, m, extra = "") => {
  total++;
  if (c) pass++;
  console.log(`${c ? "ok   " : "FAIL "} ${m}${c || !extra ? "" : "  — " + extra}`);
};
const file = paths.keyDir("providers.json");
mkdirSync(dirname(file), { recursive: true });
const written = (o) => (o ? writeFileSync(file, JSON.stringify(o)) : rmSync(file, { force: true }));
for (const k of Object.keys(process.env))
  if (/^PAI_(LLM_|BUILD_AGENT|BUILD_MODEL|(MASTER|AGENT|LIGHT|DOCS|RESEARCH)_MODEL)/.test(k)) delete process.env[k];
written(null);

// ── nothing set up: exactly the names each call had before there was one place for them ──
const BEFORE = {
  chat: "sonnet",
  edit: "sonnet",
  build: "sonnet",
  "build-hard": "opus",
  design: "sonnet",
  vision: "sonnet",
  browse: "sonnet",
  code: "sonnet",
  data: "sonnet",
  light: "haiku",
  docs: "sonnet",
  research: "sonnet",
  plain: "sonnet",
  "app-fast": "haiku",
  "app-smart": "sonnet",
};
const all = Object.keys(BEFORE);
const wrong = all.filter((k) => choiceFor(k).provider !== "claude-cli" || choiceFor(k).model !== BEFORE[k] || cliModelFor(k) !== BEFORE[k]);
ok(!wrong.length, "with nothing set up, each kind of work has the Claude model it always had", wrong.join());
process.env.PAI_MASTER_MODEL = "opus";
process.env.PAI_AGENT_MODEL = "haiku";
ok(
  choiceFor("chat").model === "opus" &&
    choiceFor("edit").model === "opus" &&
    choiceFor("vision").model === "haiku" &&
    choiceFor("research").model === "haiku" &&
    choiceFor("light").model === "haiku",
  "the two models chosen in Settings reach the work they are for, as before",
);
ok(buildAgentModel(BUILD_AGENTS.claude) === "haiku" && hardBuildModel(BUILD_AGENTS.claude) === "opus", "…and the build agent");
delete process.env.PAI_MASTER_MODEL;
delete process.env.PAI_AGENT_MODEL;

// ── one change, and everything follows ──
written({ os: { provider: "openai", model: "local-model", base_url: "http://127.0.0.1:11434/v1" } });
const left = all.filter((k) => choiceFor(k).provider !== "openai" || choiceFor(k).model !== "local-model" || !choiceFor(k).base_url);
ok(!left.length, "another default provider is the provider of every kind of work", left.join());
ok(providerName("fast") === "openai" && providerName("smart") === "openai", "…of the `ai` in apps too (it stayed on the Claude CLI)");
written(null);
process.env.PAI_LLM_PROVIDER = "anthropic";
ok(
  all.every((k) => choiceFor(k).provider === "anthropic" && choiceFor(k).model === undefined),
  "set in the environment as well; a name of the Claude CLI's is not sent to an API",
);
ok(providerName("fast") === "anthropic", "…and there the `ai` in apps follows too");
delete process.env.PAI_LLM_PROVIDER;

// ── one kind of its own ──
written({
  os: { provider: "openai", model: "big", base_url: "http://a/v1", key_name: "A" },
  work: { vision: { model: "sees" }, light: { provider: "anthropic", model: "small" } },
});
ok(
  choiceFor("vision").model === "sees" && choiceFor("vision").base_url === "http://a/v1" && choiceFor("vision").key_name === "A",
  "a kind may have a model of its own at the default provider",
);
const light = choiceFor("light");
ok(
  light.provider === "anthropic" && light.model === "small" && !light.base_url && !light.key_name,
  "…or a provider of its own, which gets neither the default's address nor its key",
  JSON.stringify(light),
);
ok(choiceFor("chat").model === "big", "the others stay on the default");
written({ work: { vision: { model: "opus" } } });
ok(
  choiceFor("vision").model === "opus" && cliModelFor("vision") === "opus" && choiceFor("design").model === "sonnet",
  "with the Claude CLI too",
);
written({ os: { provider: "claude-cli", model: "opus" } });
ok(
  choiceFor("plain").model === "opus" && choiceFor("chat").model === "sonnet",
  "a model written down for the CLI itself is a plain question's; the settings decide the rest, as before",
);
written({ tiers: { fast: { provider: "openai", model: "x" } }, default: "fast" });
ok(providerName("fast") === "openai" && providerName("smart") === "openai", "the owner's own lines for the `ai` in apps still hold");
writeFileSync(file, "{ not json");
ok(choiceFor("chat").provider === "claude-cli", "a file that cannot be read is no choice: the default holds");
written(null);
let threw = false;
try {
  choiceFor("nonsense");
} catch {
  threw = true;
}
ok(threw, "a kind of work that does not exist is an error, not a silent default");

// ── another server: neither the default's key nor its model goes there (review of #186) ──
{
  const router = { provider: "openai", model: "big", base_url: "https://router.example/v1", key_name: "ROUTER" };
  written({
    os: router,
    work: {
      light: { provider: "openai", model: "small", base_url: "http://other/v1" },
      docs: { base_url: "http://other/v1" },
      data: { model: "mid" },
    },
  });
  const light = choiceFor("light");
  ok(
    light.base_url === "http://other/v1" && light.model === "small" && light.key_name === null,
    "a line with an address of its own does not get the default's key",
    JSON.stringify(light),
  );
  ok(choiceFor("docs").model === undefined && choiceFor("docs").key_name === null, "…nor its model");
  ok(
    choiceFor("data").key_name === "ROUTER" && choiceFor("data").base_url === router.base_url,
    "a line with only a model stays with the default's server and key",
  );
  // What is really sent, with a stand-in for the network (and made-up keys in the test's own vault).
  const vault = paths.keyDir("secrets.json");
  writeFileSync(vault, JSON.stringify({ ROUTER: "router-key", OPENAI_API_KEY: "openai-key" }));
  const sent = [];
  const real = globalThis.fetch;
  globalThis.fetch = async (url, o) => {
    sent.push({ url: String(url), key: o.headers.authorization || "none", model: JSON.parse(o.body).model });
    return { json: async () => ({ choices: [{ message: { content: "x" } }] }) };
  };
  await complete({ work: "light", prompt: "x" });
  await complete({ work: "data", prompt: "x" });
  await complete({ prompt: "x", provider: "openai", model: "m", baseUrl: "http://third/v1", keyName: "NOT_THERE" });
  await complete({ prompt: "x", provider: "openai", model: "m" });
  written({ os: router, work: { vision: { provider: "openai", model: "gpt-x", key_name: "OPENAI_API_KEY" } } });
  await complete({ work: "vision", prompt: "x" });
  written({ os: { provider: "openai", model: "m", base_url: "http://local/v1", key_name: null } });
  await complete({ work: "chat", prompt: "x" });
  // The notice that no model is set up goes by the same rule as the call.
  written({ os: { provider: "openai", model: "m", key_name: "NOT_THERE" } });
  const missing = await modelStatus();
  written({ os: { provider: "openai", model: "m" } });
  const there = await modelStatus();
  globalThis.fetch = real;
  rmSync(vault, { force: true });
  ok(sent[0].url.startsWith("http://other/") && sent[0].key === "none", "no key is sent to the other server");
  ok(sent[1].key === "Bearer router-key" && sent[1].model === "mid", "the default's server gets its own key");
  ok(sent[2].key === "none", "a named key that is not in the vault is not replaced by OpenAI's");
  ok(sent[3].key === "Bearer openai-key", "OpenAI's own address still gets OpenAI's key");
  ok(
    sent[4].url.startsWith("https://api.openai.com/") && sent[4].key === "Bearer openai-key",
    "a line with OpenAI's key and no address goes to OpenAI, not to the default's router",
    sent[4].url,
  );
  ok(sent[5].key === "none", "a default that says it needs no key is sent none");
  ok(missing.ready === false && missing.reason === "no-key" && there.ready, "a named key that is missing is reported as missing");
  written({ os: { provider: "openai", model: "big" }, work: { light: { model: "opus" } } });
  ok(choiceFor("light").model === "big", "a line written for the Claude CLI falls back to the new default's model");
}
// ── a file written by hand (second review) ──
written({ work: { light: { base_url: "http://127.0.0.1:11434/v1", model: "llama3" } } });
ok(
  choiceFor("light").provider === "openai" &&
    choiceFor("light").model === "llama3" &&
    choiceFor("light").base_url === "http://127.0.0.1:11434/v1",
  "an address with no provider, beside the Claude CLI, is a server of its own: its model is not handed to claude",
  JSON.stringify(choiceFor("light")),
);
process.env.PAI_AGENT_MODEL = "claude-sonnet-4-5";
written({
  os: { provider: "anthropic" },
  work: { data: { provider: "openai", base_url: "http://o/v1" }, code: { provider: "anthropic" } },
});
ok(
  choiceFor("data").model === undefined && choiceFor("code").model === "claude-sonnet-4-5",
  "a whole Claude model id from a setting goes to Anthropic's API, not to another server",
  JSON.stringify(choiceFor("data")),
);
delete process.env.PAI_AGENT_MODEL;
{
  // ── a key name that is empty, and the tiers of the `ai` in apps (second review) ──
  const router = { provider: "openai", model: "big", base_url: "https://router.example/v1", key_name: "ROUTER" };
  const vault = paths.keyDir("secrets.json");
  const sent = [];
  const realFetch = globalThis.fetch;
  globalThis.fetch = async (url, o) => {
    sent.push({ url: String(url), key: o.headers.authorization || "none" });
    return new Response(JSON.stringify({ choices: [{ message: { content: "ok" } }] }), { headers: { "content-type": "application/json" } });
  };
  mkdirSync(dirname(vault), { recursive: true });
  writeFileSync(vault, JSON.stringify({ ROUTER: "router-key", OPENAI: "openai-key" }));
  written({ os: router, work: { light: { model: "m", key_name: "" }, data: { model: "m", key_name: false } } });
  await complete({ work: "light", prompt: "x" });
  await complete({ work: "data", prompt: "x" });
  ok(
    sent.every((s) => s.url.startsWith("https://router.example/") && s.key === "none"),
    "an empty key name is no key, not OpenAI's",
    JSON.stringify(sent),
  );
  sent.length = 0;
  written({
    os: router,
    tiers: {
      fast: { provider: "openai", model: "x", base_url: "http://other/v1" },
      smart: { provider: "openai", model: "y", base_url: router.base_url },
    },
  });
  await askAi({ tier: "fast", prompt: "x" });
  await askAi({ tier: "smart", prompt: "x" });
  ok(
    sent[0].key === "none" && sent[1].key === "Bearer router-key",
    "a tier on another server is not sent OpenAI's key; one on the default's gets the default's",
    JSON.stringify(sent),
  );
  sent.length = 0;
  written({
    os: router,
    work: { "app-fast": { model: "z", key_name: null } },
    tiers: { smart: { provider: "openai", model: "y", base_url: router.base_url + "/", key_name: "" } },
  });
  await askAi({ tier: "fast", prompt: "x" });
  await askAi({ tier: "smart", prompt: "x" });
  written({
    tiers: {
      fast: { provider: "openai", model: "gpt", base_url: "https://api.openai.com/v1" },
      smart: { provider: "openai", model: "y", base_url: router.base_url + "/" },
    },
    os: router,
  });
  await askAi({ tier: "fast", prompt: "x" });
  await askAi({ tier: "smart", prompt: "x" });
  written({ os: { ...router, key_name: "" } });
  await complete({ work: "light", prompt: "x" });
  written({ os: { ...router, key_name: "" }, tiers: { fast: { provider: "openai", model: "x", base_url: router.base_url } } });
  await askAi({ tier: "fast", prompt: "x" });
  globalThis.fetch = realFetch;
  rmSync(vault, { force: true });
  ok(
    sent[0].key === "none" && sent[1].key === "none",
    "a tier that says it needs no key is sent none, on the default's server too",
    JSON.stringify(sent),
  );
  ok(
    sent[2].key === "Bearer openai-key" && sent[3].key === "Bearer router-key",
    "OpenAI's own address written out still gets OpenAI's key; a stroke at the end is the same server",
    JSON.stringify(sent),
  );
  ok(sent[4].key === "none", "an empty key name on the default's line is no key either", JSON.stringify(sent[4]));
  ok(sent[5].key === "none", "…nor for a tier on that server", JSON.stringify(sent[5]));
}
written(null);

// ── the last try of a failing build ──
process.env.PAI_BUILD_MODEL = "openai/some-model";
ok(
  hardBuildModel(BUILD_AGENTS.aider) === "openai/some-model",
  "another build agent is not handed the Claude CLI's name for a stronger model",
);
process.env.PAI_AGENT_MODEL_HARD = "openai/bigger";
ok(hardBuildModel(BUILD_AGENTS.aider) === "openai/bigger", "…but a stronger model the owner has set for it is used");
delete process.env.PAI_AGENT_MODEL_HARD;
delete process.env.PAI_BUILD_MODEL;

console.log(`\n${pass}/${total} passed`);
process.exit(pass === total ? 0 : 1);
