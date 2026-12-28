// Minimal MCP (Model Context Protocol) stdio client — connects the OS to an MCP server (a local command /
// binary) so the connector cap can bridge a sandboxed app to it ("one bridge → many services"; an aggregator
// MCP like Zapier/Composio or a first-party one like GitHub all speak this). Newline-delimited JSON-RPC 2.0
// over stdio (the MCP stdio transport). No external dependency — the surface we need is tiny: initialize →
// tools/list → tools/call. HTTP/SSE transport can be added later behind the same interface. The OS owns the
// connection + the server's auth (env from the vault); the sandboxed app never sees it.
// The server is third-party code: it ALWAYS runs inside the MCP cage (mcp-cage.mjs) — private files, private
// network, no orchestrator env. There is no uncaged path; if the cage can't be built this throws.
import { spawn } from "node:child_process";
import { mcpCage } from "./mcp-cage.mjs";

const PROTOCOL_VERSION = "2025-06-18";

/**
 * @param {{command:string, args?:string[], env?:Object, home:string, read?:string[], timeoutMs?:number}} o
 *   home: the server's private writable directory; read: extra paths it may read (see mcp-cage.mjs)
 * @throws {Error} when the cage is unavailable or refuses the command
 */
export const createMcpClient = ({ command, args = [], env = {}, home, read = [], timeoutMs = 20000 } = {}) => {
  const caged = mcpCage({ command, args, env, home, read });
  const proc = spawn(caged.cmd, caged.args, {
    env: caged.env,
    stdio: ["pipe", "pipe", "pipe"],
    ...(caged.uid !== undefined ? { uid: caged.uid, gid: caged.gid } : {}), // as root: the cage's own user
  });
  const pending = new Map(); // id -> { resolve, reject, timer }
  let nextId = 1,
    buf = "",
    stderr = "",
    closed = false;

  const failAll = (err) => {
    for (const [, p] of pending) {
      clearTimeout(p.timer);
      p.reject(err);
    }
    pending.clear();
  };

  proc.stdout.on("data", (d) => {
    buf += d.toString();
    let nl;
    while ((nl = buf.indexOf("\n")) >= 0) {
      const line = buf.slice(0, nl);
      buf = buf.slice(nl + 1);
      if (!line.trim()) continue;
      let msg;
      try {
        msg = JSON.parse(line);
      } catch {
        continue;
      }
      if (msg.id != null && pending.has(msg.id)) {
        const p = pending.get(msg.id);
        pending.delete(msg.id);
        clearTimeout(p.timer);
        // fromServer: the server took the request and refused it (not a timeout, not a dead process)
        if (msg.error) p.reject(Object.assign(new Error(String(msg.error.message || "mcp error")), { fromServer: true }));
        else p.resolve(msg.result);
      }
      // server notifications / server→client requests: ignored for our read-call use.
    }
  });
  proc.stderr.on("data", (d) => {
    stderr = (stderr + d).slice(-4000);
  });
  proc.on("error", (e) => {
    closed = true;
    failAll(e);
  });
  proc.on("close", () => {
    closed = true;
    failAll(new Error("mcp server exited" + (stderr ? ": " + stderr.replace(/\s+/g, " ").slice(-200) : "")));
  });

  const request = (method, params) =>
    new Promise((resolve, reject) => {
      if (closed) return reject(new Error("mcp client closed"));
      const id = nextId++;
      const timer = setTimeout(() => {
        pending.delete(id);
        reject(new Error(`mcp ${method} timed out`));
      }, timeoutMs);
      pending.set(id, { resolve, reject, timer });
      try {
        proc.stdin.write(JSON.stringify({ jsonrpc: "2.0", id, method, params }) + "\n");
      } catch (e) {
        pending.delete(id);
        clearTimeout(timer);
        reject(e);
      }
    });
  const notify = (method, params) => {
    try {
      proc.stdin.write(JSON.stringify({ jsonrpc: "2.0", method, params }) + "\n");
    } catch {
      /* the server process is gone: the pending call times out */
    }
  };

  let ready = null;
  const ensureReady = () =>
    ready ||
    (ready = (async () => {
      await request("initialize", { protocolVersion: PROTOCOL_VERSION, capabilities: {}, clientInfo: { name: "pai-os", version: "0.1" } });
      notify("notifications/initialized", {});
    })());

  return {
    async listTools() {
      await ensureReady();
      const r = await request("tools/list", {});
      return (r && r.tools) || [];
    },
    async callTool(name, args = {}) {
      await ensureReady();
      return request("tools/call", { name, arguments: args });
    },
    close() {
      closed = true;
      failAll(new Error("mcp client closed"));
      try {
        proc.kill("SIGKILL");
      } catch {
        /* best effort: nothing to do if it is already gone */
      }
    },
  };
};
