// Looking up an API's documentation and reading an app's code without the Claude CLI (issue #185, step 3). The network
// is a stand-in: a search service and a model with OpenAI's interface; a stand-in `claude` on the PATH must not start.
//   node orchestrator/tests/ask-web-test.mjs
import "./test-env.mjs";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fetchApiDocs, lookupApiDocs } from "../build/fix-prompts.ts";
import { paths } from "../config/paths.ts";
import { readAppCode, sourceGiven } from "../master/code-reader.ts";
import { researchWeb } from "../master/research.mjs";

let pass = 0,
  total = 0;
const ok = (c, m, extra = "") => {
  total++;
  if (c) pass++;
  console.log(`${c ? "ok   " : "FAIL "} ${m}${c || !extra ? "" : "  — " + String(extra).slice(0, 300)}`);
};
const base = mkdtempSync(join(tmpdir(), "pai-web-"));
const started = join(base, "claude-started");
mkdirSync(join(base, "bin"));
writeFileSync(join(base, "bin", "claude"), `#!/bin/sh\necho started >> ${started}\nexit 1\n`);
chmodSync(join(base, "bin", "claude"), 0o755);
process.env.PATH = `${join(base, "bin")}:${process.env.PATH}`;
const file = paths.keyDir("providers.json");
mkdirSync(dirname(file), { recursive: true });
writeFileSync(file, JSON.stringify({ os: { provider: "openai", model: "m", base_url: "http://model/v1", key_name: null } }));
const vault = (o) => writeFileSync(paths.keyDir("secrets.json"), JSON.stringify(o));

const searched = [];
const asked = [];
let found = [];
let says = "";
const real = globalThis.fetch;
globalThis.fetch = async (url, o) => {
  const body = JSON.parse(o.body);
  if (String(url).startsWith("https://api.tavily.com/")) {
    searched.push(body);
    return { json: async () => ({ results: found, answer: "" }) };
  }
  asked.push(body.messages.at(-1).content);
  const events = [{ choices: [{ delta: { content: says } }] }, { choices: [{ delta: {}, finish_reason: "stop" }] }];
  if (!body.stream) return { headers: new Headers(), json: async () => ({ choices: [{ message: { content: says } }] }) };
  return new Response(events.map((e) => `data: ${JSON.stringify(e)}\n\n`).join(""), { headers: { "content-type": "text/event-stream" } });
};

try {
  // ── an API's documentation ──
  vault({ TAVILY: "made-up" });
  found = [
    { title: "API", url: "https://docs.pay.example/api", content: "short", raw_content: "POST /v1/charges MARK-OF-THE-DOCS" },
    { title: "Blog", url: "https://blog.example", content: "a line", raw_content: "z".repeat(90_000) },
  ];
  says = "POST /v1/charges";
  const docs = await lookupApiDocs("an app for my secret diary that takes payments", ["api.pay.example"]);
  ok(
    docs === "POST /v1/charges" && /MARK-OF-THE-DOCS/.test(asked[0]),
    "the documentation is looked up, and read by the model from the pages found",
    docs,
  );
  ok(
    searched[0].include_raw_content === true && /api\.pay\.example/.test(searched[0].query) && !/diary/.test(searched[0].query),
    "the search is told the API's address, not what the owner asked for",
    searched[0].query,
  );
  ok(
    asked[0].length < 60_000 && /cannot search or open a page/.test(asked[0]),
    "a long page is cut, and the model knows that it cannot open more",
    asked[0].length,
  );
  says = "NO DOCS FOUND";
  ok(
    (await fetchApiDocs("api.pay.example", "401 token abc")) === "" && !/abc/.test(searched[1].query),
    "nothing found is nothing; the error's text is not searched for",
  );
  found = [];
  ok(
    (await fetchApiDocs("api.pay.example", "x")) === "" && asked.length === 2,
    "with no page found no model is asked to make something up",
  );
  vault({});
  ok(
    (await lookupApiDocs("x", ["api.pay.example"])) === "" && searched.length === 3,
    "without a search key the build goes on without documentation",
  );

  // ── web research, which shares the search ──
  vault({ TAVILY: "made-up" });
  found = [{ title: "News", url: "https://news.example/1", content: "It rains." }];
  says = "Trời mưa.";
  const web = await researchWeb({ query: "weather", lang: "vi" });
  ok(
    web.ok && web.summary === "Trời mưa." && web.sources[0].url === "https://news.example/1" && !("include_raw_content" in searched.at(-1)),
    "web research works as before",
    JSON.stringify(web),
  );
  vault({});
  const none = await researchWeb({ query: "weather", lang: "en" });
  ok(!none.ok && !/no-tavily-key/.test(none.error), "…and says in words that no search is set up", JSON.stringify(none));

  // ── an app's code ──
  const app = join(base, "app");
  mkdirSync(join(app, "src"), { recursive: true });
  mkdirSync(join(app, "web"));
  writeFileSync(join(app, "src", "app.js"), "const a = 1;\nconst late = () => a;\n");
  writeFileSync(join(app, "manifest.toml"), 'id = "x"\n');
  writeFileSync(join(app, "web", "app.js"), "COMPILED");
  writeFileSync(join(app, "DEV_LOG.md"), "notes");
  asked.length = 0;
  says = "src/app.js line 2: sk-ant-" + "a".repeat(30);
  const read = await readAppCode({ versionDir: app, appName: "X", question: "where is late?", ownerMessage: "it is slow", secrets: {} });
  ok(read.ok && read.files === 3 && /line 2/.test(read.findings), "an app's code is read", JSON.stringify(read));
  ok(
    /2\tconst late/.test(asked[0]) &&
      !/COMPILED/.test(asked[0]) &&
      asked[0].indexOf('content of "src/app.js"') < asked[0].indexOf('content of "DEV_LOG.md"'),
    "…from the source with its lines numbered, the code first, without the compiled bundle",
  );
  ok(!/sk-ant-aaaa/.test(read.findings), "what looks like a key is taken out of the answer", read.findings);
  writeFileSync(join(app, "src", "b.js"), "y\n".repeat(3000));
  const cut = sourceGiven(app, 1000);
  ok(
    cut.length < 3000 && /NOT given: .*manifest\.toml/.test(cut) && /the rest is left out/.test(cut),
    "of a source that is too long, what is left out is said",
    cut.slice(0, 300),
  );
  ok(!existsSync(started), "the claude program was not started once");
} catch (e) {
  ok(false, "exception", e.stack);
} finally {
  globalThis.fetch = real;
  rmSync(base, { recursive: true, force: true });
}
console.log(`\n${pass}/${total} passed`);
process.exit(pass === total ? 0 : 1);
