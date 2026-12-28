// Which model does which kind of work (llm/models.ts, issue #185): one setting, and every kind follows it. Pure: no
// model is called.   node orchestrator/tests/models-test.mjs
import "./test-env.mjs";
import { mkdirSync, rmSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";
import { paths } from "../config/paths.ts";
import { hardBuildModel, BUILD_AGENTS, buildAgentModel } from "../build/build-agents.mjs";
import { providerName } from "../llm/ai.mjs";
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

// ── the last try of a failing build ──
process.env.PAI_BUILD_MODEL = "openai/some-model";
ok(
  hardBuildModel(BUILD_AGENTS.aider) === "openai/some-model",
  "another build agent is not handed the Claude CLI's name for a stronger model",
);
delete process.env.PAI_BUILD_MODEL;

console.log(`\n${pass}/${total} passed`);
process.exit(pass === total ? 0 : 1);
