// Tests the minimal MCP stdio client against a mock server (mcp-mock-server.mjs): handshake + tools/list +
// tools/call + tool error + closed-client behaviour. Run: node orchestrator/tests/mcp-client-test.mjs
import "./test-env.mjs"; // FIRST: throwaway folders + the write guard
import { createMcpClient } from "../integrations/mcp-client.mjs";
import { join, dirname } from "node:path";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { fileURLToPath } from "node:url";

const HERE = join(dirname(fileURLToPath(import.meta.url)), ".."); // the orchestrator folder
let pass = 0,
  fail = 0;
const ok = (n, c, x = "") => {
  c ? pass++ : fail++;
  console.log(`${c ? "✓" : "✗ FAIL"}  ${n}${c ? "" : "  " + x}`);
};

const HOME = mkdtempSync(join(tmpdir(), "pai-mcp-home-"));
const mock = () =>
  createMcpClient({
    command: process.execPath,
    args: [join(HERE, "tests", "mcp-mock-server.mjs")],
    home: HOME,
    read: [HERE],
    timeoutMs: 8000,
  });

try {
  const c = mock();
  const tools = await c.listTools();
  ok(
    "initialize + tools/list returns the server's tools",
    Array.isArray(tools) && tools.length === 1 && tools[0].name === "echo",
    JSON.stringify(tools),
  );

  const r = await c.callTool("echo", { text: "hi" });
  ok("tools/call returns the tool result", JSON.stringify(r).includes("echo:hi"), JSON.stringify(r));

  let threw = false;
  try {
    await c.callTool("does-not-exist", {});
  } catch {
    threw = true;
  }
  ok("an unknown tool rejects (server error surfaced)", threw);

  // a second call reuses the SAME initialized session (no re-handshake needed)
  const r2 = await c.callTool("echo", { text: "again" });
  ok("session is reused across calls", JSON.stringify(r2).includes("echo:again"));

  c.close();
  let threw2 = false;
  try {
    await c.listTools();
  } catch {
    threw2 = true;
  }
  ok("a closed client rejects further calls", threw2);

  // a bad command fails cleanly (no hang)
  const bad = createMcpClient({
    command: process.execPath,
    args: [join(HERE, "no-such-file-xyz.mjs")],
    home: HOME,
    read: [HERE],
    timeoutMs: 5000,
  });
  let threw3 = false;
  try {
    await bad.listTools();
  } catch {
    threw3 = true;
  }
  ok("a server that exits immediately → clean rejection (no hang)", threw3);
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
