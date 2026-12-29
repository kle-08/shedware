// A build run with another provider's model, in the real cage, with stand-ins for `opencode` and for the provider
// (issue #185, step 4): the key stays out of the cage, and a long silent answer is not taken for a hung program.
// Needs bwrap: local set.   node orchestrator/tests/opencode-caged-test.mjs
import "./test-env.mjs"; // FIRST: throwaway folders + the write guard
import { chmodSync, copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { runAgentPrompt } from "../build/agent-runner.ts";
import { buildServiceApp } from "../build/service-build.mjs";
import { paths } from "../config/paths.ts";

let pass = 0,
  total = 0;
const ok = (c, m, extra = "") => {
  total++;
  if (c) pass++;
  console.log(`${c ? "ok   " : "FAIL "} ${m}${c || !extra ? "" : "  — " + String(extra).slice(0, 400)}`);
};
let mode = "slow";
const keys = [];
const server = createServer(async (req, res) => {
  for await (const _ of req);
  keys.push(req.headers.authorization);
  if (mode === "refuse") {
    res.writeHead(401);
    return res.end('{"error":{"message":"no such key"}}');
  }
  for (let i = 0; i < 10; i++) {
    if (mode === "slow" || i === 0) res.write("word ");
    await new Promise((f) => setTimeout(f, 400));
  }
  res.end();
});
await new Promise((done) => server.listen(0, "127.0.0.1", done));
mkdirSync(paths.keyDir(), { recursive: true });
writeFileSync(paths.keyDir("secrets.json"), JSON.stringify({ ROUTER: "REAL-KEY" }));
writeFileSync(
  paths.keyDir("providers.json"),
  JSON.stringify({
    os: { provider: "openai", model: "vendor/big", base_url: `http://127.0.0.1:${server.address().port}/v1`, key_name: "ROUTER" },
  }),
);
const PATH0 = process.env.PATH;
const run = async ({ installed = true, tmp, prompt = "BUILD THIS" } = {}) => {
  const dir = mkdtempSync(join(tmpdir(), "pai-opencode-"));
  mkdirSync(join(dir, ".bin"));
  if (installed) {
    copyFileSync(join(dirname(fileURLToPath(import.meta.url)), "fixtures", "fake-opencode.mjs"), join(dir, ".bin", "opencode"));
    chmodSync(join(dir, ".bin", "opencode"), 0o755);
  }
  // Without the stand-in only the system's folders: one that is really installed here must not be found.
  process.env.PATH = installed ? `${join(dir, ".bin")}:${PATH0}` : "/usr/bin:/bin";
  const TMP0 = process.env.TMPDIR;
  if (tmp) process.env.TMPDIR = tmp;
  const phases = [];
  let error = "";
  writeFileSync(join(dir, "CLAUDE.md"), "THE REFERENCE OF THIS APP");
  await runAgentPrompt(dir, prompt, (p) => phases.push(p.phase), undefined, "Read,Write,Bash(node:*)").catch((e) => (error = e.message));
  if (TMP0 === undefined) delete process.env.TMPDIR;
  else process.env.TMPDIR = TMP0;
  const saw = existsSync(join(dir, "saw.json")) ? JSON.parse(readFileSync(join(dir, "saw.json"), "utf8")) : null;
  rmSync(dir, { recursive: true, force: true });
  process.env.PATH = PATH0;
  return { phases, error, saw };
};

try {
  process.env.PAI_AGENT_IDLE_MS = "2000";
  process.env.XDG_CONFIG_HOME = "/somewhere/of/the/owner";
  process.env.HTTPS_PROXY = "http://proxy.example:1";
  process.env.CLAUDE_CODE_OAUTH_TOKEN = process.env.ANTHROPIC_API_KEY = "OTHER-KEY";
  let r = await run();
  ok(
    !r.error && r.phases.join() === "editing app.js",
    "a run ends well: four seconds of an answer, a limit of two on silence",
    JSON.stringify([r.error, r.phases]),
  );
  ok(r.saw?.reference === "THE REFERENCE OF THIS APP", "the app's API reference is in the program's own instructions");
  ok(r.saw?.prompt === "BUILD THIS" && !JSON.stringify(r.saw.argv).includes("BUILD"), "the prompt goes in on stdin");
  ok(
    keys[0] === "Bearer REAL-KEY" && !/REAL-KEY|OTHER-KEY/.test(JSON.stringify(r.saw)),
    "the provider gets the owner's key; nothing in the cage holds it, nor the sign-in of another",
  );
  ok(
    r.saw.env.XDG_CONFIG_HOME.startsWith(r.saw.env.HOME) && /127\.0\.0\.1/.test(r.saw.env.NO_PROXY),
    "its files are in a home of its own, and a proxy for the web is not used for the door",
  );
  r = await run({ tmp: join(paths.keyDir(), "secrets.json", "no-folder") });
  ok(/no-folder/.test(r.error) && !r.saw, "without a home for its configuration it is not started", r.error);
  mode = "silent";
  r = await run();
  ok(/printed nothing/.test(r.error), "a model that goes silent is still ended", r.error);
  mode = "slow";
  // A command the agent left running (second review). The limit on silence is 2 s here, so it is waited for 1 s.
  r = await run({ prompt: "BUILD THIS AND LEAVE A COMMAND RUNNING" });
  ok(
    !r.error && r.phases.join() === "editing app.js,editing fixed.js",
    "when the command ends, the agent goes on and its work is waited for",
    JSON.stringify(r),
  );
  r = await run({ prompt: "BUILD THIS AND LEAVE A COMMAND RUNNING, THEN FAIL" });
  ok(/key revoked/.test(r.error), "a run that fails after such a wait is a failed run", r.error);
  const t0 = Date.now();
  r = await run({ prompt: "BUILD THIS AND LEAVE A COMMAND RUNNING THAT NEVER ENDS" });
  ok(
    !r.error && Date.now() - t0 > 900 && Date.now() - t0 < 12000,
    "a command that never ends is not waited for longer than the wait: the run ends with the agent's work, not as silent",
    JSON.stringify([r.error, Date.now() - t0]),
  );
  mode = "refuse";
  const bin = mkdtempSync(join(tmpdir(), "pai-opencode-bin-"));
  copyFileSync(join(dirname(fileURLToPath(import.meta.url)), "fixtures", "fake-opencode.mjs"), join(bin, "opencode"));
  chmodSync(join(bin, "opencode"), 0o755);
  process.env.PATH = `${bin}:${PATH0}`;
  const service = await buildServiceApp({ id: "test-service", text: "a service" });
  process.env.PATH = PATH0;
  rmSync(bin, { recursive: true, force: true });
  ok(
    !service.ok && /the builder did not finish/.test(service.error),
    "a service whose agent failed and wrote nothing is not checked as if it were built: the reason is the agent's",
    JSON.stringify(service),
  );
  r = await run();
  ok(/no such key/.test(r.error), "the provider's reason reaches the owner", r.error);
  r = await run({ installed: false });
  ok(/opencode is not installed/.test(r.error), "a missing program is said to be missing", r.error);
} catch (e) {
  ok(false, "exception", e.stack);
}
server.closeAllConnections();
server.close();
console.log(`\n${pass}/${total} passed`);
process.exit(pass === total ? 0 : 1);
