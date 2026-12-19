// End-to-end (mock server, 0 creds) test of the connector→MCP wiring: strict registry parse, allow
// enforcement (registry ∩ app), ajv arg-validation against the tool's inputSchema, and the actual tool call.
// Run: node orchestrator/tests/connector-mcp-test.mjs
import "./test-env.mjs"; // FIRST: throwaway folders + the write guard
import { normalizeReg, toolAllowed, resolveMcpCfg } from "../integrations/mcps.mjs";
import { handleMcpConnectorOp, validateArgs } from "../integrations/connector-mcp.mjs";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";

const HERE = join(dirname(fileURLToPath(import.meta.url)), ".."); // the orchestrator folder
let pass = 0,
  fail = 0;
const ok = (n, c, x = "") => {
  c ? pass++ : fail++;
  console.log(`${c ? "✓" : "✗ FAIL"}  ${n}${c ? "" : "  " + x}`);
};

// A record pointing at the mock MCP server (no env needed).
const recWith = (allow) =>
  normalizeReg({ id: "mock", command: process.execPath, args: [join(HERE, "tests", "mcp-mock-server.mjs")], read: [HERE], allow }).rec; // read: the cage hides host files otherwise

try {
  // 1) strict registry parse
  ok("normalize rejects unknown fields", !normalizeReg({ id: "x", command: "c", wat: 1 }).ok);
  ok("normalize requires command", !normalizeReg({ id: "x" }).ok);
  ok("normalize rejects non-mcp backend", !normalizeReg({ id: "x", command: "c", backend: "http" }).ok);
  ok(
    "normalize accepts a clean record (sensitive)",
    (() => {
      const r = normalizeReg({
        id: "gh",
        command: "npx",
        args: ["-y", "s"],
        env_refs: { TOKEN: "GH_TOK" },
        allow: { tools: ["search_*"] },
      });
      return r.ok && r.rec.sensitive === true && r.rec.env_refs.TOKEN === "GH_TOK";
    })(),
  );

  // 2) tool allow globbing
  ok("toolAllowed: exact", toolAllowed({ tools: ["echo"] }, "echo") === true);
  ok(
    "toolAllowed: glob",
    toolAllowed({ tools: ["search_*"] }, "search_repos") === true && toolAllowed({ tools: ["search_*"] }, "delete_repo") === false,
  );
  ok("toolAllowed: empty = all", toolAllowed({ tools: [] }, "anything") === true);

  // 3) ajv arg validation against the tool schema
  const schema = { type: "object", properties: { text: { type: "string" } }, required: ["text"] };
  ok("validateArgs passes good args", validateArgs(schema, { text: "hi" }).ok === true);
  ok("validateArgs rejects wrong type", validateArgs(schema, { text: 123 }).ok === false);
  ok("validateArgs allows when no schema", validateArgs(null, { anything: 1 }).ok === true);

  // 4) LIST through the full wiring (real mock server)
  let r = await handleMcpConnectorOp({ rec: recWith({ tools: [] }), op: { action: "list" } });
  ok("list surfaces the server's tools", r.ok && r.tools.some((t) => t.name === "echo"), JSON.stringify(r));

  // 5) CALL an allowed tool with valid args
  r = await handleMcpConnectorOp({ rec: recWith({ tools: ["echo"] }), op: { action: "call", tool: "echo", args: { text: "hi" } } });
  ok("call an allowed tool returns the result", r.ok && JSON.stringify(r.result).includes("echo:hi"), JSON.stringify(r));

  // 6) registry allow blocks a tool not in the list (and hides it from list)
  r = await handleMcpConnectorOp({ rec: recWith({ tools: ["get_*"] }), op: { action: "call", tool: "echo", args: { text: "x" } } });
  ok("registry allow blocks a disallowed tool", !r.ok && /not allowed/.test(r.error), JSON.stringify(r));
  r = await handleMcpConnectorOp({ rec: recWith({ tools: ["get_*"] }), op: { action: "list" } });
  ok("disallowed tool hidden from list", r.ok && !r.tools.some((t) => t.name === "echo"));

  // 7) app's declared allow narrows further (intersection, never wider)
  r = await handleMcpConnectorOp({
    rec: recWith({ tools: ["echo"] }),
    appAllow: { tools: ["other_*"] },
    op: { action: "call", tool: "echo", args: { text: "x" } },
  });
  ok("app allow narrows the registry allow", !r.ok && /app's declared allow/.test(r.error), JSON.stringify(r));

  // 8) bad args rejected at the OS (before the server runs the tool)
  r = await handleMcpConnectorOp({ rec: recWith({ tools: ["echo"] }), op: { action: "call", tool: "echo", args: { text: 999 } } });
  ok("bad args rejected by schema validation", !r.ok && /tool schema/.test(r.error), JSON.stringify(r));

  // 9) missing vault creds → clean failure (env_refs points at a key that isn't in the vault)
  const needsCreds = normalizeReg({
    id: "x",
    command: process.execPath,
    args: [join(HERE, "tests", "mcp-mock-server.mjs")],
    env_refs: { TOKEN: "DEFINITELY_MISSING_KEY_" + Date.now() },
  }).rec;
  ok("resolveMcpCfg fails on missing vault secret", resolveMcpCfg(needsCreds).ok === false);
  r = await handleMcpConnectorOp({ rec: needsCreds, op: { action: "list" } });
  ok("handler fails cleanly when creds missing (never leaks)", !r.ok && /credentials missing/.test(r.error));
} catch (e) {
  ok(
    "exception",
    false,
    String((e && e.stack) || e)
      .split("\n")
      .slice(0, 3)
      .join(" | "),
  );
}

console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
