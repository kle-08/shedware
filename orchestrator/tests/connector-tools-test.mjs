// Changing which tools a registered connector allows (issue #49). The list was fixed when the connector was
// registered; for a connector registered by hand the only way to change it was to edit the registry file.
// Now the master proposes a new list, the owner's device signs the record as it will be stored, and only the
// list changes.
// Run: node orchestrator/tests/connector-tools-test.mjs
import { TEST_REGISTRY } from "./test-env.mjs"; // FIRST: throwaway folders + the write guard
import { generateKeyPairSync, sign } from "node:crypto";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";

process.env.PAI_DEVICE_PUB = join(TEST_REGISTRY, "device.pub"); // before the modules read it
mkdirSync(TEST_REGISTRY, { recursive: true });
const { publicKey, privateKey } = generateKeyPairSync("ed25519");
writeFileSync(process.env.PAI_DEVICE_PUB, publicKey.export({ type: "spki", format: "pem" }));
let tick = 0;
const signMsg = (msg, key = privateKey) => {
  const ts = Date.now() + tick++; // each signature is accepted once: never the same time twice
  return `${ts}.${sign(null, Buffer.from(`${msg}\n${ts}`), key).toString("base64")}`;
};

const { createConnectors } = await import("../integrations/connectors.ts");
const { handleMcpConnectorOp } = await import("../integrations/connector-mcp.mjs");
const { normalizeToolList, regHash } = await import("../integrations/mcps.mjs");
const { promptFor, validatePlan } = await import("../master/master.mjs");

let pass = 0,
  fail = 0;
const ok = (c, m, detail = "") => {
  console.log((c ? "ok    " : "FAIL  ") + m + (c || !detail ? "" : `\n        ${detail}`));
  c ? pass++ : fail++;
};

// A connector registered by hand (a local MCP server) that allows only reading.
const MCP = join(TEST_REGISTRY, "mcp.json");
const rec = {
  id: "github",
  backend: "mcp",
  transport: "stdio",
  command: "none",
  args: ["--x"],
  env_refs: { T: "GH" },
  allow: { tools: ["list_*"] },
};
writeFileSync(MCP, JSON.stringify({ github: rec }));
const stored = () => JSON.parse(readFileSync(MCP, "utf8")).github;
const TOOLS = ["list_repos", "list_issues", "create_issue", "delete_repo"].map((name) => ({
  name,
  description: name,
  inputSchema: { type: "object" },
}));
let down = false;
const openMcp = () =>
  down
    ? { ok: false, error: "the server did not start" }
    : {
        ok: true,
        client: { listTools: async () => TOOLS, callTool: async (tool) => ({ content: [{ type: "text", text: tool }] }), close: () => {} },
      };
const said = [],
  logged = [];
const ctx = {};
const c = createConnectors({
  db: { latestVersion: () => null },
  entities: { commit: () => {} },
  ctx,
  broadcast: (m) => said.push(m),
  logActivity: (kind, text) => logged.push(text),
  tx: (k) => k,
  openMcp,
});
// A call as the OS makes it for an app, against the record as it is stored now.
const call = (tool) => handleMcpConnectorOp({ rec: stored(), op: { action: "call", tool, args: {} }, open: openMcp });

// ── the list of names ───────────────────────────────────────────────────────────────────────────────────
ok(
  JSON.stringify(normalizeToolList([" list_* ", "create_issue", "create_issue"]).tools) === '["list_*","create_issue"]',
  "names are trimmed and kept once",
);
ok(
  !normalizeToolList("create_issue").ok && !normalizeToolList(["a b"]).ok && !normalizeToolList(["*"]).ok && !normalizeToolList([7]).ok,
  "what is not a list of tool names is refused",
);
ok(!normalizeToolList(Array.from({ length: 61 }, (_, i) => "t" + i)).ok, "a list of more than 60 names is refused");

// ── before any change ───────────────────────────────────────────────────────────────────────────────────
const refused = await call("create_issue");
ok(!refused.ok && /not allowed by the connector registration/.test(refused.error), "a tool outside the list is refused", refused.error);

// ── the proposal ────────────────────────────────────────────────────────────────────────────────────────
const p = await c.proposeConnectorTools({ id: "github", tools: ["list_*", "create_issue", "close_issue"] });
ok(p.status === "connector_tools_proposal" && p.kind === "mcp-stdio", "a connector registered by hand gets a proposal too");
ok(
  JSON.stringify(p.before) === '["list_*"]' && JSON.stringify(p.added) === '["create_issue","close_issue"]' && !p.removed.length,
  "it says what is allowed now and what is added",
);
ok(JSON.stringify(p.unknown) === '["close_issue"]', "a name the server does not offer is pointed out", JSON.stringify(p.unknown));
ok(JSON.stringify(stored().allow.tools) === '["list_*"]', "a proposal alone changes nothing");
const listed = c.listConnectors().find((x) => x.id === "github");
ok(
  listed.tools.map((t) => t.name).join() === "list_repos,list_issues" && listed.locked.join() === "create_issue,delete_repo",
  "the master is given the allowed tools and, apart, the names the registration does not allow",
  JSON.stringify(listed),
);
ok(
  promptFor({ apps: [], openApp: null, message: "hi", recent: [], connectors: [listed] }).includes(
    "NOT allowed by its registration: create_issue, delete_repo",
  ),
  "its prompt says which tools are not allowed",
);
ok(
  ctx.connectorTools("", { connector: { name: "github" } })[0].tools.every((t) => t.name.startsWith("list_")),
  "a build is still shown only the allowed tools",
);
const narrower = await c.proposeConnectorTools({ id: "github", tools: ["list_repos"] });
ok(
  JSON.stringify(narrower.removed) === '["list_*"]' && JSON.stringify(narrower.added) === '["list_repos"]',
  "a narrower list says what is removed",
);
const every = await c.proposeConnectorTools({ id: "github", tools: [] });
ok(every.status === "connector_tools_proposal" && !every.tools.length && !every.added.length, "an empty list (every tool) can be proposed");
said.length = 0;
ok(
  (await c.proposeConnectorTools({ id: "github", tools: ["list_*"] })).status === "noop" && said.length === 1,
  "the list it already has is not proposed, and the owner is told",
);
ok((await c.proposeConnectorTools({ id: "nope", tools: ["a"] })).status === "noop", "a connector that is not registered gets no proposal");
ok((await c.proposeConnectorTools({ id: "github", tools: ["a b"] })).status === "noop", "a name that is not a tool name gets no proposal");
down = true;
const blind = await c.proposeConnectorTools({ id: "github", tools: ["list_*", "create_issue"] });
ok(blind.status === "connector_tools_proposal" && !blind.unknown.length, "when the server does not answer, the proposal is still made");
down = false;

// ── signing ─────────────────────────────────────────────────────────────────────────────────────────────
const TOOLS_NEW = ["list_*", "create_issue"];
const q = await c.proposeConnectorTools({ id: "github", tools: TOOLS_NEW });
const send = (tools, signature) => c.handleConnectorTools({ id: "github", tools, signature });
ok(
  !(await send(TOOLS_NEW, "")).ok && !(await send(TOOLS_NEW, signMsg("connector-tools:not-this-hash"))).ok,
  "without the device's signature over this record, nothing changes",
);
ok(
  !(await send(TOOLS_NEW, signMsg(`connector-tools:${q.hash}`, generateKeyPairSync("ed25519").privateKey))).ok,
  "another key's signature is refused",
);
ok(
  !(await send([...TOOLS_NEW, "delete_repo"], signMsg(`connector-tools:${q.hash}`))).ok,
  "the signature of one list does not pass another list",
);
ok(JSON.stringify(stored().allow.tools) === '["list_*"]', "after the refusals the list is as it was");
const done = await send(TOOLS_NEW, signMsg(`connector-tools:${q.hash}`));
ok(
  done.ok && JSON.stringify(stored().allow.tools) === JSON.stringify(TOOLS_NEW),
  "with the signature the list is stored",
  JSON.stringify(done),
);
const now = stored();
ok(
  now.command === "none" &&
    JSON.stringify(now.args) === '["--x"]' &&
    JSON.stringify(now.env_refs) === '{"T":"GH"}' &&
    now.transport === "stdio",
  "nothing else in the record changed",
);
ok(
  logged.some((x) => x === "connector.tools.changed"),
  "the change is in the activity log",
);
ok((await call("create_issue")).ok, "the tool that was added can now be called");
ok(!(await call("delete_repo")).ok, "a tool that was not added is still refused");
ok(
  ctx.connectorTools("", { connector: { name: "github" } })[0].tools.some((t) => t.name === "create_issue"),
  "a build is now shown the added tool, with no new listing",
);
// A record edited by hand between the card and the signature: the signed hash no longer matches.
const r = await c.proposeConnectorTools({ id: "github", tools: ["list_*"] });
writeFileSync(MCP, JSON.stringify({ github: { ...stored(), command: "other" } }));
ok(!(await send(["list_*"], signMsg(`connector-tools:${r.hash}`))).ok, "a record that changed after the card was shown is not signed for");
ok(r.hash !== regHash({ ...stored(), allow: { tools: ["list_*"] } }), "the signed hash covers the whole record");

// ── what the master may emit ────────────────────────────────────────────────────────────────────────────
const plan = validatePlan(
  {
    reply: "ok",
    actions: [
      { tool: "propose_connector_tools", id: "github", tools: [" create_issue ", 3, ""] },
      { tool: "propose_connector_tools", id: "github" },
      { tool: "propose_connector_tools", tools: ["x"] },
    ],
  },
  { apps: [], openApp: null },
);
ok(
  plan.actions.length === 1 && plan.actions[0].id === "github" && JSON.stringify(plan.actions[0].tools) === '["create_issue"]',
  "propose_connector_tools passes validation with an id and a list; without either it is dropped",
  JSON.stringify(plan.actions),
);

// ── what a failed call says (second review of #185) ──
{
  const failing = (error) => ({
    ok: true,
    client: {
      listTools: async () => TOOLS,
      callTool: async () => {
        throw error;
      },
      close: () => {},
    },
  });
  const op = { action: "call", tool: TOOLS[0].name, args: {} };
  const own = await handleMcpConnectorOp({
    rec: stored(),
    op,
    open: () => failing(Object.assign(new Error("Sheet1 has no header row"), { fromServer: true })),
  });
  ok(/Sheet1 has no header row/.test(own.error), "the server's own words reach the app as they are", own.error);
  const refused = new TypeError('Headers.append: "Bearer TOKEN-WITH-A-BREAK\n" is an invalid header value.');
  const broken = await handleMcpConnectorOp({ rec: stored(), op, open: () => failing(refused) });
  ok(!broken.ok && !broken.error.includes("TOKEN-WITH"), "a refused header is not quoted with the token in it", broken.error);
}

console.log(`\n${pass}/${pass + fail} passed`);
process.exit(fail ? 1 : 0);
