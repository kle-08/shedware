// Deterministic tests for the pluggable completion layer (llm.mjs). Tests ONLY what fails SILENTLY or
// must stay stable: provider RESOLUTION (env/default), the empty-prompt + unknown-provider guards (so a
// bad config fails loudly with a clear error instead of hanging a spawn), and that the DEFAULT is
// claude-cli (the previous behaviour — nothing changes until the owner configures a provider). The actual
// transport (spawn claude / fetch openai|anthropic) is runtime, exercised by running the OS, not here.
import "./test-env.mjs"; // FIRST: throwaway folders + the write guard
import { resolveOsProvider, complete, usageLine } from "../llm/llm.mjs";

let pass = 0,
  fail = 0;
const ok = (n, c, x = "") => {
  c ? pass++ : fail++;
  console.log(`${c ? "✓" : "✗ FAIL"}  ${n}${c ? "" : "  → " + x}`);
};

// ── Resolution: default is claude-cli (status quo); env override wins; os-config shape passes through ──
ok("R1 default (no env, no cfg key) → claude-cli", resolveOsProvider({}).provider === "claude-cli");
{
  const r = resolveOsProvider({
    PAI_LLM_PROVIDER: "openai",
    PAI_LLM_MODEL: "gpt-4o",
    PAI_LLM_BASE_URL: "http://localhost:11434/v1",
    PAI_LLM_KEY_NAME: "OPENAI",
  });
  ok("R2 env PAI_LLM_PROVIDER overrides", r.provider === "openai");
  ok(
    "R3 env carries model/base_url/key_name",
    r.model === "gpt-4o" && r.base_url === "http://localhost:11434/v1" && r.key_name === "OPENAI",
  );
}
ok(
  "R4 env provider with no model → model undefined (not empty string)",
  resolveOsProvider({ PAI_LLM_PROVIDER: "anthropic" }).model === undefined,
);

// ── Guards: fail LOUDLY + fast, never spawn/fetch on bad input ──
ok("G1 empty prompt → error (no spawn)", (await complete({ prompt: "" })).error === "empty prompt");
ok("G2 whitespace prompt → error", (await complete({ prompt: "   " })).ok === false);
{
  const r = await complete({ prompt: "hi", provider: "nonesuch" });
  ok("G3 unknown provider → clear error (not a hang)", r.ok === false && /unknown LLM provider/.test(r.error));
}

// ── Usage line: what was sent, split by how it was billed ──
{
  const line = usageLine("cli:sonnet", {
    total_cost_usd: 0.0089,
    usage: { input_tokens: 2, cache_creation_input_tokens: 1482, cache_read_input_tokens: 18580, output_tokens: 111 },
  });
  ok(
    "U1 the line shows fresh / cache-write / cache-read separately",
    line === "[usage] cli:sonnet cost=$0.0089 in=20064 (fresh=2 write=1482 read=18580) out=111",
    line,
  );
  ok("U2 older parsers still find cost, in and out", /cost=\$([\d.]+) in=(\d+)(?: \([^)]*\))? out=(\d+)/.test(line));
  ok("U3 no cost reported → no line", usageLine("x", { usage: {} }) === "" && usageLine("x", null) === "");
}

// AUDIT.md B4: a CLI shorthand is not a model id for an API provider.
{
  const { effectiveModel } = await import("../llm/llm.mjs");
  ok(
    "M1 claude-cli keeps the caller's shorthand",
    effectiveModel("claude-cli", undefined, "opus") === "opus" && effectiveModel("claude-cli", undefined, undefined) === "sonnet",
  );
  ok("M2 an API provider with a configured model uses it", effectiveModel("anthropic", "claude-x", "sonnet") === "claude-x");
  ok(
    "M3 an API provider with no configured model does not get the CLI shorthand (its own default applies)",
    effectiveModel("anthropic", undefined, "sonnet") === undefined && effectiveModel("openai", undefined, "opus[1m]") === undefined,
  );
  ok("M4 a real model id from the caller still passes", effectiveModel("openai", undefined, "gpt-4o-mini") === "gpt-4o-mini");
}

// A picture shown with the prompt travels INSIDE the message: no tool, no file (files/shown-pictures.ts).
{
  const { usableImages, cliPictureInput, cliStreamResult, claudeCliArgs, anthropicContent, openAiContent } = await import("../llm/llm.mjs");
  const png = { mime: "image/png", data: "QUJD" };
  ok(
    "P1 only known picture types with data are carried",
    usableImages([png, { mime: "image/svg+xml", data: "QQ==" }, { mime: "image/png", data: "" }, null, { mime: "text/html", data: "QQ==" }])
      .length === 1 && usableImages(undefined).length === 0,
  );
  const line = JSON.parse(cliPictureInput("what is this?", [png]));
  ok(
    "P2 the CLI is given one message: the picture, then the text",
    line.type === "user" &&
      line.message.content.length === 2 &&
      line.message.content[0].type === "image" &&
      line.message.content[0].source.media_type === "image/png" &&
      line.message.content[0].source.data === "QUJD" &&
      line.message.content[1].text === "what is this?",
  );
  const plain = claudeCliArgs("sonnet", "sys", {});
  const stream = claudeCliArgs("sonnet", "sys", {}, true);
  const after = (args, flag) => args[args.indexOf(flag) + 1];
  ok("P3 a plain call is unchanged", after(plain, "--output-format") === "json" && !plain.includes("--input-format"));
  ok(
    "P4 a call with a picture reads and writes JSON lines, and still has NO tool",
    after(stream, "--input-format") === "stream-json" &&
      after(stream, "--output-format") === "stream-json" &&
      after(stream, "--tools") === "",
  );
  const out = [
    '{"type":"system","subtype":"init"}',
    '{"type":"assistant"}',
    '{"type":"result","result":"Red blue","total_cost_usd":0.01}',
    "",
  ].join("\n");
  ok("P5 the answer is the stream's result event", cliStreamResult(out)?.result === "Red blue");
  ok(
    "P6 a stream that ended without one gives nothing",
    cliStreamResult('{"type":"assistant"}\nnot json') === null && cliStreamResult("") === null,
  );
  ok(
    "P7 the API providers get the picture in the message, and plain text when there is none",
    anthropicContent("q", [png])[0].source.data === "QUJD" &&
      anthropicContent("q", []) === "q" &&
      openAiContent("q", [png])[0].image_url.url === "data:image/png;base64,QUJD" &&
      openAiContent("q", []) === "q",
  );
}

console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
