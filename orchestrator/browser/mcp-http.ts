// A small MCP server over HTTP (the "streamable HTTP" transport, answered with plain JSON) that gives the
// browser agent its tools (browser/page-tools.ts) for one run, and nothing else.
//
// It listens on 127.0.0.1 at a port the system picks, only while the run lasts, and answers only a request that
// carries the run's token (32 random bytes, in an Authorization header). The token is written into the agent's
// own folder, in the MCP configuration the model CLI reads; it is never an argument, so no process list shows it.
// A program on this machine that finds the port still needs the token, and the token dies with the run.
import { randomBytes, timingSafeEqual } from "node:crypto";
import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import type { ToolResult } from "./page-tools.ts";

/** The MCP protocol versions this server speaks; it answers with the client's when it is one of them. */
export const PROTOCOL_VERSIONS = ["2025-06-18", "2025-03-26", "2024-11-05"];
const BODY_MAX = 1024 * 1024;

export type McpTools = {
  tools: { name: string; description: string; inputSchema: any }[];
  call: (name: string, args: any) => Promise<ToolResult>;
};

/**
 * The answer to one JSON-RPC message, or null for a notification (no id: nothing is sent back).
 * Exported for the tests: the protocol without the HTTP.
 */
export const answerRpc = async (msg: any, tools: McpTools, server = { name: "shedware-browser", version: "1" }): Promise<any> => {
  const id = msg && (typeof msg.id === "string" || typeof msg.id === "number") ? msg.id : null;
  const reply = (result: any) => ({ jsonrpc: "2.0", id, result });
  const error = (code: number, message: string) => ({ jsonrpc: "2.0", id, error: { code, message } });
  if (!msg || msg.jsonrpc !== "2.0" || typeof msg.method !== "string") return id === null ? null : error(-32600, "invalid request");
  if (id === null) return null; // notifications/initialized, notifications/cancelled: nothing to answer
  const p = msg.params && typeof msg.params === "object" ? msg.params : {};
  if (msg.method === "initialize") {
    const asked = String(p.protocolVersion || "");
    return reply({
      protocolVersion: PROTOCOL_VERSIONS.includes(asked) ? asked : PROTOCOL_VERSIONS[0],
      capabilities: { tools: { listChanged: false } },
      serverInfo: server,
    });
  }
  if (msg.method === "ping") return reply({});
  if (msg.method === "tools/list") return reply({ tools: tools.tools });
  if (msg.method === "tools/call") {
    const name = String(p.name || "");
    if (!tools.tools.some((t) => t.name === name)) return error(-32602, `unknown tool: ${name}`);
    // A tool that throws (the file store unreachable) answers as a failed tool, which the model can read.
    const r = await tools.call(name, p.arguments || {}).catch((e: any) => ({
      content: [{ type: "text" as const, text: `Error: ${String(e?.message || e).slice(0, 300)}` }],
      isError: true,
    }));
    return reply({ content: r.content, isError: !!r.isError });
  }
  return error(-32601, `method not found: ${msg.method}`);
};

const sameToken = (given: string, token: string) => {
  const a = Buffer.from(given),
    b = Buffer.from(token);
  return a.length === b.length && timingSafeEqual(a, b);
};

/** Start the server for one run. `close` ends it; a call still running is answered with an error. */
export const startMcpServer = async (tools: McpTools): Promise<{ url: string; token: string; close: () => void }> => {
  const token = randomBytes(32).toString("base64url");
  let open = true;
  const handle = async (req: IncomingMessage, res: ServerResponse) => {
    const send = (code: number, body?: any, headers: Record<string, string> = {}) => {
      res.writeHead(code, body === undefined ? headers : { "content-type": "application/json", ...headers });
      res.end(body === undefined ? undefined : JSON.stringify(body));
    };
    const auth = String(req.headers.authorization || "");
    if (!open || !auth.startsWith("Bearer ") || !sameToken(auth.slice(7), token)) return send(401, { error: "unauthorized" });
    // A page in a browser could reach 127.0.0.1 too; it cannot set this header without a preflight, which is not answered.
    if (req.headers.origin) return send(403, { error: "no browser pages" });
    if (new URL(String(req.url || "/"), "http://x").pathname !== "/mcp") return send(404, { error: "not found" });
    if (req.method === "DELETE") return send(200, {});
    if (req.method !== "POST") return send(405, undefined, { allow: "POST" });
    const chunks: Buffer[] = [];
    let size = 0;
    for await (const c of req) {
      size += (c as Buffer).length;
      if (size > BODY_MAX) return send(413, { error: "too large" });
      chunks.push(c as Buffer);
    }
    let msg: any;
    try {
      msg = JSON.parse(Buffer.concat(chunks).toString("utf8"));
    } catch {
      return send(400, { jsonrpc: "2.0", id: null, error: { code: -32700, message: "parse error" } });
    }
    const batch = Array.isArray(msg);
    const answers = (await Promise.all((batch ? msg : [msg]).map((m: any) => answerRpc(m, tools)))).filter((a) => a !== null);
    if (!answers.length) return send(202);
    return send(200, batch ? answers : answers[0]);
  };
  const server = createServer((req, res) => {
    handle(req, res).catch(() => {
      if (!res.headersSent) res.writeHead(500, { "content-type": "application/json" });
      res.end(JSON.stringify({ error: "server error" }));
    });
  });
  // Long calls (ask_owner waits for the owner) must not be cut by the server's own timeouts.
  server.requestTimeout = 0;
  server.headersTimeout = 60000;
  server.keepAliveTimeout = 5000;
  await new Promise<void>((ok, fail) => {
    server.once("error", fail);
    server.listen(0, "127.0.0.1", () => ok());
  });
  const port = (server.address() as any).port as number;
  return {
    url: `http://127.0.0.1:${port}/mcp`,
    token,
    close: () => {
      open = false;
      server.closeAllConnections?.();
      server.close();
    },
  };
};
