// Is a model set up at all (llm/model-status.ts), and what the owner is told when it is not (issue #141). The
// `claude` program is a stand-in in a folder that is the whole PATH: no model is called and no sign-in is read.
//   node orchestrator/tests/model-status-test.mjs
import "./test-env.mjs";
import { chmodSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { paths } from "../config/paths.ts";
import { modelStatus } from "../llm/model-status.ts";
import { planActions } from "../master/master.mjs";

let pass = 0,
  total = 0;
const ok = (c, m, extra = "") => {
  total++;
  if (c) pass++;
  console.log(`${c ? "ok   " : "FAIL "} ${m}${c || !extra ? "" : "  — " + extra}`);
};
const said = (s) => (s.ready ? "ready" : s.reason);

const bin = mkdtempSync(join(tmpdir(), "pai-fake-cli-"));
process.env.PATH = bin;
for (const k of ["PAI_LLM_PROVIDER", "PAI_LLM_BASE_URL", "PAI_LLM_KEY_NAME", "PAI_ANTHROPIC_KEY", "PAI_OPENAI_KEY"]) delete process.env[k];
mkdirSync(paths.keyDir(), { recursive: true });
/** `claude auth status` prints `status`; any other call answers as the real CLI does with no sign-in. */
const cli = (status) => {
  const file = join(bin, "claude");
  const pad = "x".repeat(400); // the reason is in the middle of a long line
  writeFileSync(
    file,
    `#!/bin/sh
if [ "$1" = auth ]; then echo '${status}'; exit 1; fi
echo '{"type":"result","is_error":true,"result":"Not logged in · Please run /login","pad":"${pad}"}'; exit 1
`,
  );
  chmodSync(file, 0o755);
};
const vault = (o) => writeFileSync(join(paths.keyDir(), "secrets.json"), JSON.stringify(o), { mode: 0o600 });

try {
  ok(said(await modelStatus()) === "cli-missing", "no claude program on the machine");
  const missing = await planActions({ message: "hi", lang: "en" });
  ok(missing.model?.reason === "cli-missing" && /not installed/.test(missing.reply), "a message is answered with that", missing.reply);

  cli('{"loggedIn": false, "authMethod": "none"}');
  ok(said(await modelStatus()) === "signed-out", "a CLI with no sign-in");
  const out = await planActions({ message: "hi", lang: "en" });
  ok(
    out.model?.reason === "signed-out" && /claude auth login/.test(out.reply) && !out.actions.length,
    "a message says to sign in",
    out.reply,
  );
  ok(/chưa đăng nhập/.test((await planActions({ message: "hi", lang: "vi" })).reply), "in the owner's language");

  cli('{"loggedIn": true, "authMethod": "claude.ai"}');
  ok(said(await modelStatus()) === "ready", "a CLI that is signed in");
  const expired = await planActions({ message: "hi", lang: "en" });
  ok(
    !expired.model && /sign in again/i.test(expired.reply),
    "a call refused for its sign-in still says so, from the CLI's result",
    expired.reply,
  );
  cli("error: unknown command");
  ok(said(await modelStatus()) === "ready", "an answer that cannot be read raises no alarm");
  const [a, b] = await Promise.all([modelStatus(), modelStatus()]);
  ok(a === b, "shells that ask at once share one answer");

  vault({});
  process.env.PAI_LLM_PROVIDER = "anthropic";
  ok(said(await modelStatus()) === "no-key", "the Anthropic API with no key");
  const noKey = await planActions({ message: "hi", lang: "en" });
  ok(noKey.model?.reason === "no-key" && /Settings → Keys/.test(noKey.reply), "a message says where the key goes", noKey.reply);
  vault({ ANTHROPIC: "not-a-real-key" });
  ok(said(await modelStatus()) === "ready", "…and with one");
  process.env.PAI_LLM_PROVIDER = "openai";
  ok(said(await modelStatus()) === "no-key", "OpenAI with no key");
  process.env.PAI_LLM_BASE_URL = "http://127.0.0.1:11434/v1";
  ok(said(await modelStatus()) === "ready", "a local server needs none");
  process.env.PAI_LLM_PROVIDER = "nobody";
  ok(said(await modelStatus()) === "unknown-provider", "a provider the OS does not have");
} finally {
  rmSync(bin, { recursive: true, force: true });
}
console.log(`\n${pass}/${total} passed`);
process.exit(pass === total ? 0 : 1);
