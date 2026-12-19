// Tests for the MCP-over-HTTP connector path: the client (against a fake fetch — no network), the strict
// http registry record, vault resolve, the connector op handler, and what the build agent / master are told.
// Run with node 22.
import "./test-env.mjs"; // FIRST: throwaway folders + the write guard
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const vault = mkdtempSync(join(tmpdir(), "pai-mcp-vault-"));
process.env.PAI_KEY_DIR = vault; // before the modules read it
writeFileSync(join(vault, "secrets.json"), JSON.stringify({ NOTION_TOKEN: "tok-abc", X_KEY: "key-xyz" }));

const { createMcpHttpClient, sseMessage } = await import("../integrations/mcp-http-client.mjs");
const { normalizeReg, regHash, resolveMcpCfg, secretNames, missingSecrets, recHost } = await import("../integrations/mcps.mjs");
const { handleMcpConnectorOp } = await import("../integrations/connector-mcp.mjs");
const { connectorBlock, jsAuthoringPrompt } = await import("../build/builder.mjs");
const { promptFor, validatePlan } = await import("../master/master.mjs");

let pass = 0,
  fail = 0;
const ok = (n, c, x = "") => {
  c ? pass++ : fail++;
  console.log(`${c ? "✓" : "✗ FAIL"}  ${n}${c ? "" : "  → " + x}`);
};

// A fake remote MCP server. mode "json" answers with a JSON body, "sse" with an event stream.
const fakeServer = (mode = "json") => {
  const seen = [];
  const TOOLS = [
    {
      name: "search_pages",
      description: "search",
      inputSchema: { type: "object", properties: { q: { type: "string" } }, required: ["q"] },
    },
    { name: "delete_page", description: "delete", inputSchema: { type: "object" } },
  ];
  const fetchImpl = async (url, init) => {
    const headers = Object.fromEntries(Object.entries(init.headers || {}).map(([k, v]) => [k.toLowerCase(), v]));
    seen.push({ url, method: init.method, headers, redirect: init.redirect, body: init.body ? JSON.parse(init.body) : null });
    const res = (status, body, ct, extra = {}) => ({
      ok: status >= 200 && status < 300,
      status,
      headers: { get: (k) => ({ "content-type": ct, ...extra })[k.toLowerCase()] || null },
      text: async () => body,
    });
    if (init.method === "DELETE") return res(200, "", "text/plain");
    if (headers.authorization !== "Bearer tok-abc") return res(401, "no", "text/plain");
    const m = JSON.parse(init.body);
    if (m.id == null) return res(202, "", "text/plain");
    let result, error;
    if (m.method === "initialize")
      result = { protocolVersion: "2025-06-18", capabilities: { tools: {} }, serverInfo: { name: "fake", version: "1" } };
    else if (m.method === "tools/list") result = { tools: TOOLS };
    else if (m.method === "tools/call") {
      if (m.params.name === "search_pages") result = { content: [{ type: "text", text: "found:" + m.params.arguments.q }] };
      else error = { code: -1, message: "nope" };
    }
    const msg = JSON.stringify({ jsonrpc: "2.0", id: m.id, ...(error ? { error } : { result }) });
    const extra = m.method === "initialize" ? { "mcp-session-id": "sess-1" } : {};
    return mode === "sse"
      ? res(
          200,
          `event: message\ndata: ${JSON.stringify({ jsonrpc: "2.0", method: "notifications/progress", params: {} })}\n\nevent: message\ndata: ${msg}\n\n`,
          "text/event-stream",
          extra,
        )
      : res(200, msg, "application/json", extra);
  };
  return { fetchImpl, seen };
};
const auth = { authorization: "Bearer tok-abc" };

try {
  // ── client ──
  for (const mode of ["json", "sse"]) {
    const s = fakeServer(mode);
    const c = createMcpHttpClient({ url: "https://mcp.example.com/mcp", headers: auth, fetchImpl: s.fetchImpl });
    const tools = await c.listTools();
    ok(`[${mode}] initialize + tools/list`, tools.length === 2 && tools[0].name === "search_pages");
    const r = await c.callTool("search_pages", { q: "hi" });
    ok(`[${mode}] tools/call returns the result`, JSON.stringify(r).includes("found:hi"));
    let threw = "";
    try {
      await c.callTool("delete_page", {});
    } catch (e) {
      threw = e.message;
    }
    ok(`[${mode}] a tool error is surfaced`, threw === "nope", threw);
    const calls = s.seen.filter((x) => x.method === "POST");
    ok(
      `[${mode}] session id + protocol version echoed after initialize`,
      calls[0].headers["mcp-session-id"] === undefined &&
        calls.slice(2).every((x) => x.headers["mcp-session-id"] === "sess-1" && x.headers["mcp-protocol-version"]),
    );
    ok(
      `[${mode}] redirects are never followed`,
      s.seen.every((x) => x.redirect === "error"),
    );
    ok(
      `[${mode}] accepts both JSON and SSE`,
      calls[0].headers.accept.includes("application/json") && calls[0].headers.accept.includes("text/event-stream"),
    );
    c.close();
    let closedErr = false;
    try {
      await c.listTools();
    } catch {
      closedErr = true;
    }
    ok(`[${mode}] a closed client rejects`, closedErr);
  }
  const bad = fakeServer();
  let e401 = "";
  try {
    await createMcpHttpClient({ url: "https://mcp.example.com/mcp", headers: {}, fetchImpl: bad.fetchImpl }).listTools();
  } catch (e) {
    e401 = e.message;
  }
  ok("wrong/missing credentials → a clear error", /refused the credentials/.test(e401), e401);
  const refuse = (url) => {
    try {
      createMcpHttpClient({ url });
      return false;
    } catch {
      return true;
    }
  };
  ok("http:// is refused", refuse("http://mcp.example.com/mcp"));
  ok(
    "localhost / private hosts are refused",
    refuse("https://localhost/mcp") &&
      refuse("https://127.0.0.1/mcp") &&
      refuse("https://192.168.1.5/mcp") &&
      refuse("https://169.254.169.254/mcp"),
  );
  ok(
    "sseMessage picks the message with the matching id",
    sseMessage('data: {"id":1,"result":1}\n\ndata: {"id":2,"result":2}\n\n', 2).result === 2 && sseMessage("data: junk\n\n", 1) === null,
  );

  // ── registry record ──
  const good = normalizeReg({
    id: "notion",
    transport: "http",
    url: "https://mcp.example.com/mcp",
    auth: { type: "bearer", secret: "NOTION_TOKEN" },
    allow: { tools: ["search_*"] },
  });
  ok(
    "http record normalizes",
    good.ok && good.rec.transport === "http" && good.rec.sensitive === true && recHost(good.rec) === "mcp.example.com",
  );
  ok("http record rejects stdio fields", !normalizeReg({ id: "x", transport: "http", url: "https://a.example.com/", command: "npx" }).ok);
  ok(
    "http record rejects http/private/credentialed urls",
    !normalizeReg({ id: "x", transport: "http", url: "http://a.example.com/" }).ok &&
      !normalizeReg({ id: "x", transport: "http", url: "https://10.0.0.1/" }).ok &&
      !normalizeReg({ id: "x", transport: "http", url: "https://u:p@a.example.com/" }).ok,
  );
  ok(
    "auth.secret must be a NAME, not a value with odd chars",
    !normalizeReg({ id: "x", transport: "http", url: "https://a.example.com/", auth: { type: "bearer", secret: "sk-abc.def/ghi" } }).ok,
  );
  ok(
    "auth header may not replace an OS header",
    !normalizeReg({ id: "x", transport: "http", url: "https://a.example.com/", auth: { type: "header", header: "Host", secret: "X_KEY" } })
      .ok,
  );
  ok("bad ids are rejected", !normalizeReg({ id: "No Tion", transport: "http", url: "https://a.example.com/" }).ok);
  ok(
    "the signed hash covers url, auth and allow",
    (() => {
      const h = (o) =>
        regHash(
          normalizeReg({
            id: "notion",
            transport: "http",
            url: "https://mcp.example.com/mcp",
            auth: { type: "bearer", secret: "NOTION_TOKEN" },
            allow: { tools: ["search_*"] },
            ...o,
          }).rec,
        );
      const base = h({});
      return (
        base !== h({ url: "https://evil.example.com/mcp" }) &&
        base !== h({ auth: { type: "bearer", secret: "X_KEY" } }) &&
        base !== h({ allow: { tools: [] } }) &&
        base === h({})
      );
    })(),
  );
  ok(
    "secret names / missing",
    secretNames(good.rec)[0] === "NOTION_TOKEN" &&
      missingSecrets(good.rec).length === 0 &&
      missingSecrets(
        normalizeReg({ id: "x", transport: "http", url: "https://a.example.com/", auth: { type: "bearer", secret: "NOPE_TOKEN" } }).rec,
      )[0] === "NOPE_TOKEN",
  );
  const cfg = resolveMcpCfg(good.rec);
  ok(
    "resolve → bearer header from the vault",
    cfg.ok && cfg.cfg.transport === "http" && cfg.cfg.headers.authorization === "Bearer tok-abc",
  );
  const hdr = resolveMcpCfg(
    normalizeReg({
      id: "x",
      transport: "http",
      url: "https://a.example.com/",
      auth: { type: "header", header: "X-Api-Key", secret: "X_KEY" },
    }).rec,
  );
  ok("resolve → custom header from the vault", hdr.ok && hdr.cfg.headers["X-Api-Key"] === "key-xyz");
  ok(
    "resolve fails when the secret is missing (no leak)",
    resolveMcpCfg(
      normalizeReg({ id: "x", transport: "http", url: "https://a.example.com/", auth: { type: "bearer", secret: "NOPE_TOKEN" } }).rec,
    ).ok === false,
  );
  ok("stdio records still normalize the old way", normalizeReg({ id: "gh", command: "npx", args: ["-y", "s"] }).rec.transport === "stdio");

  // ── connector op over http (allow ∩ app allow, schema validation) ──
  const s = fakeServer();
  const open = (rec) => {
    const r = resolveMcpCfg(rec);
    return { ok: true, client: createMcpHttpClient({ ...r.cfg, fetchImpl: s.fetchImpl }) };
  };
  const list = await handleMcpConnectorOp({ rec: good.rec, op: { action: "list" }, open });
  ok("list shows only allowed tools", list.ok && list.tools.length === 1 && list.tools[0].name === "search_pages");
  const call = await handleMcpConnectorOp({ rec: good.rec, op: { action: "call", tool: "search_pages", args: { q: "x" } }, open });
  ok("an allowed tool call goes through", call.ok && JSON.stringify(call.result).includes("found:x"));
  ok(
    "a tool outside the registration is blocked",
    (await handleMcpConnectorOp({ rec: good.rec, op: { action: "call", tool: "delete_page", args: {} }, open })).ok === false,
  );
  ok(
    "args are validated against the tool schema",
    (await handleMcpConnectorOp({ rec: good.rec, op: { action: "call", tool: "search_pages", args: {} }, open })).ok === false,
  );

  // ── what the agents are told ──
  const block = connectorBlock([{ id: "notion", tools: list.tools }]);
  ok(
    "build agent gets tool names + schemas for the connector",
    block.includes(`connector "notion"`) && block.includes("search_pages") && block.includes(`"required":["q"]`),
  );
  ok("no connector tools → no block", connectorBlock([]) === "" && connectorBlock([{ id: "x", tools: [] }]) === "");
  const spec = {
    id: "x",
    title: "X",
    version: "0.1.0",
    runtime: "js",
    view: true,
    brief: "app tìm trang notion",
    changeText: "",
    isModify: false,
    connectorTools: [{ id: "notion", tools: list.tools }],
  };
  ok("the block is in the JS build prompt", jsAuthoringPrompt(spec).includes("REGISTERED CONNECTOR TOOLS"));
  const mp = promptFor({
    apps: [],
    openApp: null,
    message: "hi",
    recent: [],
    connectors: [{ id: "notion", kind: "mcp-http", host: "mcp.example.com", missing: ["NOTION_TOKEN"], tools: [] }],
  });
  ok(
    "master sees registered connectors and readiness",
    mp.includes(`"notion" [mcp-http → mcp.example.com] NOT READY — missing secret(s): NOTION_TOKEN`),
  );
  const plan = validatePlan(
    {
      reply: "ok",
      actions: [
        {
          tool: "propose_connector",
          id: "Notion",
          url: "https://mcp.example.com/mcp",
          auth: { type: "bearer", secret: "NOTION_TOKEN" },
          tools: ["search_*"],
        },
        { tool: "propose_connector", id: "x", url: "http://insecure.example.com/mcp" },
      ],
    },
    { apps: [], openApp: null },
  );
  ok(
    "propose_connector passes validation (id lowercased), insecure url dropped",
    plan.actions.length === 1 && plan.actions[0].id === "notion" && plan.actions[0].auth.secret === "NOTION_TOKEN",
  );
} finally {
  rmSync(vault, { recursive: true, force: true });
}

console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
