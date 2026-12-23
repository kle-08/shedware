// A build is told about the connectors its manifest holds (build/connector-check.ts). An app made from a
// design called a connector that is an MCP server with HTTP requests: the agent was shown nothing about it
// (the OS had no list of its tools), every build check passed, and the first call was refused with
// "unknown connector action".
// Run: node orchestrator/tests/connector-check-test.mjs
import { TEST_REGISTRY } from "./test-env.mjs"; // FIRST: throwaway folders + the write guard
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { connectorsNotShown } from "../build/connector-check.ts";
import { attachConnectors } from "../build/pipeline.mjs";
import { createConnectors } from "../integrations/connectors.ts";
import { handleMcpConnectorOp } from "../integrations/connector-mcp.mjs";
import { connectorFix } from "../prompts/build/blocks.ts";
import { parseManifestCaps } from "../runtime/capabilities.mjs";

let pass = 0,
  fail = 0;
const ok = (c, m, detail = "") => {
  console.log((c ? "ok    " : "FAIL  ") + m + (c || !detail ? "" : `\n        ${detail}`));
  c ? pass++ : fail++;
};

// A connector registered by hand (a local MCP server): the OS has never listed its tools.
mkdirSync(TEST_REGISTRY, { recursive: true });
const rec = {
  id: "github",
  backend: "mcp",
  transport: "stdio",
  command: "none",
  args: [],
  env: {},
  allow: { tools: ["list_*", "create_issue"] },
};
writeFileSync(join(TEST_REGISTRY, "mcp.json"), JSON.stringify({ github: rec }));
const TOOLS = [
  { name: "list_repos", description: "List the repositories", inputSchema: { type: "object", properties: { page: { type: "number" } } } },
  {
    name: "create_issue",
    description: "Open an issue",
    inputSchema: { type: "object", required: ["title"], properties: { title: { type: "string" } } },
  },
  { name: "delete_repo", description: "Not allowed by the registration", inputSchema: { type: "object" } },
];
let opened = 0,
  down = false;
const openMcp = () => {
  opened++;
  return down
    ? { ok: false, error: "the server did not start" }
    : {
        ok: true,
        client: { listTools: async () => TOOLS, callTool: async (tool) => ({ content: [{ type: "text", text: tool }] }), close: () => {} },
      };
};
const ctx = {};
createConnectors({
  db: { latestVersion: () => null },
  entities: { commit: () => {} },
  ctx,
  broadcast: () => {},
  logActivity: () => {},
  tx: (k) => k,
  openMcp,
});

const caps = parseManifestCaps(
  'id = "x"\nversion = "0.1.0"\ntier = "view"\n\n[capabilities]\nstorage = "own"\n\n[capabilities.connector]\nname = "github"\n',
);
const DESIGN = "A form to open a GitHub issue: pick a repo, a title, labels."; // names the service, as a mock does

// ── what the agent is shown at first ─────────────────────────────────────────────────────────────────────
const spec = attachConnectors(ctx, { id: "x" }, DESIGN, null);
ok(spec.connectorTools.length === 0, "with no list of its tools, a connector the request names is not in the agent's first prompt");
ok(
  typeof spec.connectorInfo === "function" && !JSON.stringify(spec).includes("connectorInfo"),
  "the build is given the lookup, and it is not part of the stored spec",
);
ok(
  connectorsNotShown(caps, spec.connectorTools).join() === "github",
  "the manifest holds a connector the agent was not shown: it is found",
);
ok(connectorsNotShown(caps, [{ id: "github", tools: TOOLS }]).length === 0, "one that was in the prompt is not");
ok(connectorsNotShown(caps, [], new Set(["github"])).length === 0, "one already looked up in this build is not asked about again");
ok(
  connectorsNotShown(parseManifestCaps('id = "x"\n[capabilities]\nstorage = "own"\n'), []).length === 0,
  "an app with no connector: nothing to look up",
);

// ── the lookup, and what the agent is sent back with ─────────────────────────────────────────────────────
down = true;
const failed = await spec.connectorInfo(["github"]);
const failedText = connectorFix(failed, "src/app.js");
ok(
  failed[0].kind === "mcp" && failed[0].tools.length === 0 && /did not start/.test(failed[0].error),
  "a server that cannot be listed is still known to be an MCP server",
  JSON.stringify(failed),
);
ok(/"action":"call"/.test(failedText) && /could not list/.test(failedText), "…and the agent is told the form of its calls");
down = false;
const info = await spec.connectorInfo(["github", "notion"]);
const gh = info.find((c) => c.id === "github");
ok(
  gh.kind === "mcp" && gh.tools.map((t) => t.name).join() === "list_repos,create_issue",
  "tools the OS has no list of are listed now, without those the registration does not allow",
  JSON.stringify(gh.tools.map((t) => t.name)),
);
ok(
  existsSync(join(TEST_REGISTRY, "mcp-tools.json")) && /list_repos/.test(readFileSync(join(TEST_REGISTRY, "mcp-tools.json"), "utf8")),
  "…and kept",
);
const before = opened;
await spec.connectorInfo(["github"]);
ok(opened === before, "a second lookup reads the kept list: no second call to the server");
ok(
  attachConnectors(ctx, { id: "x" }, DESIGN, null).connectorTools[0]?.id === "github",
  "the next build of a request that names it has the tools in its first prompt",
);
ok(
  attachConnectors(ctx, { id: "x" }, "", caps).connectorTools[0]?.id === "github",
  "so has a repair of an app that holds it (no request text)",
);
const none = info.find((c) => c.id === "notion");
ok(none.kind === "none" && none.known.join() === "github", "an id that is not registered is reported with the ids that are");
const text = connectorFix(info, "src/app.js");
ok(
  /"github" is an MCP server/.test(text) && /"action":"call"/.test(text) && /"method","path"/.test(text),
  "the agent is told the connector is an MCP server, the form of its op, and that an HTTP request is refused",
);
ok(
  /list_repos/.test(text) && /create_issue/.test(text) && /"title"/.test(text) && !/delete_repo/.test(text),
  "…with the tools it may call and their arguments",
);
ok(
  /"notion" is NOT a connector registered/.test(text) && /src\/app\.js/.test(text),
  "…and which id is not registered, naming the file to go through",
);
ok(connectorFix([{ id: "gmail", kind: "http", tools: [] }], "src/app.js") === "", "an HTTP connector needs no correction: nothing is sent");

// ── the refusal itself ───────────────────────────────────────────────────────────────────────────────────
const refused = await handleMcpConnectorOp({ rec, op: { method: "GET", path: "user/repos" }, open: openMcp });
ok(
  refused.ok === false &&
    /unknown connector action/.test(refused.error) &&
    /"action":"call"/.test(refused.error) &&
    /not an HTTP request/.test(refused.error),
  "an HTTP request sent to an MCP connector is refused with the form it takes",
  refused.error,
);
const called = await handleMcpConnectorOp({ rec, op: { action: "call", tool: "list_repos", args: {} }, open: openMcp });
ok(called.ok === true, "a call in the right form still goes through", called.error);

// ── in the build itself ──────────────────────────────────────────────────────────────────────────────────
// The agent's first pass writes a manifest that holds the connector. The build must send it back with the
// tools BEFORE it builds anything. The round is played here; it ends the build by removing the manifest.
{
  const { buildVerify } = await import("../build/pipeline.mjs");
  const { specFromRequest } = await import("../build/spec.ts");
  const { rmSync, appendFileSync } = await import("node:fs");
  writeFileSync(join(TEST_REGISTRY, "mcp-tools.json"), "{}"); // as at first: the OS has no list
  const build = async (attach) => {
    const s = specFromRequest({ kind: "create_app", text: DESIGN, name: "issue form", surface: "view" }, undefined);
    if (attach) attachConnectors(ctx, s, DESIGN, null);
    const sent = [];
    const r = await buildVerify(
      s,
      async (_spec, worktree) => appendFileSync(join(worktree, "manifest.toml"), '\n[capabilities.connector]\nname = "github"\n'),
      {
        reprompt: async (worktree, text) => {
          sent.push(text);
          rmSync(join(worktree, "manifest.toml"));
        },
      },
    );
    return { r, sent, s };
  };
  const { r, sent, s } = await build(true);
  ok(
    sent.length === 1 && /"github" is an MCP server/.test(sent[0]) && /list_repos/.test(sent[0]) && r.ok === false,
    "a build whose manifest holds a connector the agent was not shown sends the agent back with its tools, before building",
    `${sent.length} sent; ${String(sent[0]).slice(0, 120)} | ${r.error}`,
  );
  ok(
    s.connectorTools.some((c) => c.id === "github"),
    "…and the connector then counts as shown",
  );
}

console.log(`\n${pass}/${pass + fail} checks passed`);
process.exit(fail ? 1 : 0);
