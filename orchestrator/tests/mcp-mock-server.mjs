// Tiny MCP stdio server — a TEST FIXTURE for mcp-client-test.mjs (not used in production). Implements the
// slice the client needs: initialize + tools/list + tools/call(echo). Newline-delimited JSON-RPC 2.0 on stdio.
let buf = "";
const send = (obj) => process.stdout.write(JSON.stringify(obj) + "\n");
const reply = (id, result) => send({ jsonrpc: "2.0", id, result });
const replyErr = (id, message) => send({ jsonrpc: "2.0", id, error: { code: -32601, message } });

process.stdin.on("data", (d) => {
  buf += d.toString();
  let nl;
  while ((nl = buf.indexOf("\n")) >= 0) {
    const line = buf.slice(0, nl);
    buf = buf.slice(nl + 1);
    if (!line.trim()) continue;
    let m;
    try {
      m = JSON.parse(line);
    } catch {
      continue;
    }
    if (m.method === "initialize")
      reply(m.id, { protocolVersion: "2025-06-18", capabilities: { tools: {} }, serverInfo: { name: "mock", version: "1" } });
    else if (m.method === "notifications/initialized") {
      /* notification: no reply */
    } else if (m.method === "tools/list")
      reply(m.id, {
        tools: [{ name: "echo", description: "echo back text", inputSchema: { type: "object", properties: { text: { type: "string" } } } }],
      });
    else if (m.method === "tools/call") {
      if (m.params?.name === "echo") reply(m.id, { content: [{ type: "text", text: "echo:" + (m.params?.arguments?.text ?? "") }] });
      else replyErr(m.id, "unknown tool: " + (m.params?.name || ""));
    } else if (m.id != null) replyErr(m.id, "unknown method: " + m.method);
  }
});
