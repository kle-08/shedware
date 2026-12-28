// MCP client over HTTP (the "Streamable HTTP" transport): the connector backend for a REMOTE MCP server the
// provider hosts. No third-party code runs on this machine — the OS only makes HTTPS calls — so this is the
// transport that is safe to share between installs. Same surface as the stdio client (mcp-client.mjs):
// listTools / callTool / close.
//
// Wire: every JSON-RPC message is a POST to ONE endpoint. The server answers a request either with a JSON
// body or with an SSE stream that carries the response; a notification gets 202. A session id returned by
// `initialize` (Mcp-Session-Id) is echoed on later calls.
// Guards: https only, PUBLIC host only (same SSRF rule as the net cap), redirects are NOT followed (a
// redirect could carry the auth header to another host), bounded response size and time.
import { isPublicHost } from "./net.mjs";

const PROTOCOL_VERSION = "2025-06-18";
const RES_MAX = 2 * 1024 * 1024;

/** Pull the JSON-RPC message with `id` out of an SSE body (events separated by blank lines, `data:` lines). */
export const sseMessage = (text, id) => {
  for (const ev of String(text).split(/\r?\n\r?\n/)) {
    const data = ev
      .split(/\r?\n/)
      .filter((l) => l.startsWith("data:"))
      .map((l) => l.slice(5).replace(/^ /, ""))
      .join("\n");
    if (!data) continue;
    let msg;
    try {
      msg = JSON.parse(data);
    } catch {
      continue;
    }
    if (msg && msg.id === id) return msg;
  }
  return null;
};

/**
 * @param {Object} o
 * @param {string} o.url the server's MCP endpoint (https, public host)
 * @param {Object<string,string>} [o.headers] auth headers (vault-resolved by the caller)
 * @param {number} [o.timeoutMs]
 * @param {function} [o.fetchImpl] injectable for tests
 * @throws {Error} when the url is not an https url on a public host
 */
export const createMcpHttpClient = ({ url, headers = {}, timeoutMs = 20000, fetchImpl = fetch } = {}) => {
  let u;
  try {
    u = new URL(String(url));
  } catch {
    throw new Error("mcp http: bad url");
  }
  if (u.protocol !== "https:") throw new Error("mcp http: only https is allowed");
  if (!isPublicHost(u.hostname)) throw new Error(`mcp http: host not allowed (private/localhost): ${u.hostname}`);
  let nextId = 1,
    session = null,
    closed = false,
    ready = null;

  const post = async (message) => {
    if (closed) throw new Error("mcp client closed");
    const res = await fetchImpl(u.toString(), {
      method: "POST",
      redirect: "error",
      signal: AbortSignal.timeout(timeoutMs),
      headers: {
        "content-type": "application/json",
        accept: "application/json, text/event-stream",
        "user-agent": "pai-os/0.1",
        ...(ready ? { "mcp-protocol-version": PROTOCOL_VERSION } : {}),
        ...(session ? { "mcp-session-id": session } : {}),
        ...headers,
      },
      body: JSON.stringify(message),
    });
    const sid = res.headers.get("mcp-session-id");
    if (sid) session = sid;
    if (message.id == null) return null; // a notification: nothing to read
    if (res.status === 401 || res.status === 403) throw new Error(`mcp server refused the credentials (HTTP ${res.status})`);
    if (!res.ok) throw new Error(`mcp server answered HTTP ${res.status}`);
    const text = await res.text();
    if (text.length > RES_MAX) throw new Error("mcp response too large");
    const msg = String(res.headers.get("content-type") || "").includes("text/event-stream")
      ? sseMessage(text, message.id)
      : (() => {
          try {
            return JSON.parse(text);
          } catch {
            return null;
          }
        })();
    if (!msg) throw new Error("mcp server sent no response for the request");
    // fromServer: the server took the request and refused it (not a timeout, not an HTTP error)
    if (msg.error) throw Object.assign(new Error(String(msg.error.message || "mcp error")), { fromServer: true });
    return msg.result;
  };
  const request = (method, params) => post({ jsonrpc: "2.0", id: nextId++, method, params });

  const ensureReady = () =>
    ready ||
    (ready = (async () => {
      await request("initialize", { protocolVersion: PROTOCOL_VERSION, capabilities: {}, clientInfo: { name: "pai-os", version: "0.1" } });
      await post({ jsonrpc: "2.0", method: "notifications/initialized", params: {} }).catch(() => {});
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
      if (closed) return;
      const sid = session;
      closed = true;
      // Best effort: tell the server the session is over. Never awaited, never throws.
      if (sid)
        Promise.resolve()
          .then(() =>
            fetchImpl(u.toString(), {
              method: "DELETE",
              redirect: "error",
              signal: AbortSignal.timeout(5000),
              headers: { "mcp-session-id": sid, ...headers },
            }),
          )
          .catch(() => {});
    },
  };
};
