// Wire the connector cap to the MCP backend: turn a sandboxed app's connector op into an MCP tool call, with
// the OS enforcing WHICH tool (registry allow ∩ app allow) and validating the args against the tool's own
// inputSchema (Octopus pattern — reject bad args at the OS, before forwarding). The OS owns the MCP connection
// + the server's auth (env from vault); the app never sees creds. (The capability layer checks that the app
// was GRANTED this connector id before calling in here.)
import Ajv2020 from "ajv/dist/2020.js";
import addFormats from "ajv-formats";
import { createMcpClient } from "./mcp-client.mjs";
import { createMcpHttpClient } from "./mcp-http-client.mjs";
import { resolveMcpCfg, toolAllowed } from "./mcps.mjs";
import { messageOf } from "../lib/request-failure.ts";

const ajv = new Ajv2020({ allErrors: true, strict: false });
addFormats(ajv);

/** Validate an app's tool arguments against the tool's inputSchema. A missing/uncompilable schema → allow
 *  (never block on OUR inability to compile); only a schema that compiles AND fails blocks. */
export const validateArgs = (inputSchema, args) => {
  if (!inputSchema || typeof inputSchema !== "object") return { ok: true };
  let validate;
  try {
    validate = ajv.compile(inputSchema);
  } catch {
    return { ok: true };
  }
  if (validate(args ?? {})) return { ok: true };
  return { ok: false, error: "arguments do not match the tool schema: " + ajv.errorsText(validate.errors).slice(0, 200) };
};

/** Open an MCP client for a registered server (env from vault). Returns {ok, client} or {ok:false,error}. */
export const openMcpClient = (rec) => {
  const r = resolveMcpCfg(rec);
  if (!r.ok) return { ok: false, error: r.error };
  try {
    return { ok: true, client: r.cfg.transport === "http" ? createMcpHttpClient(r.cfg) : createMcpClient(r.cfg) };
  } catch (e) {
    return { ok: false, error: String((e && e.message) || e) };
  } // cage unavailable / refused → never run uncaged
};

/**
 * Handle an app's MCP-connector op. op = { action:"list" } | { action:"call", tool, args }.
 * Enforces tool ∈ registry.allow ∩ appAllow, and args ∈ tool.inputSchema. `open` is injectable for tests.
 * `maySend(tool)`: a trial run (integrations/connectors.ts) asks before a call that passed every check is sent; one
 * that may not be is answered `unsent`. `stage` says how far a failed op came: the server could not be used ("open": not
 * reached, timed out, not signed in), the OS refused it (none), or the server did ("call").
 * @returns {Promise<{ok:boolean, tools?:Array, result?:any, error?:string, unsent?:boolean, stage?:string}>}
 */
export const handleMcpConnectorOp = async ({ rec, appAllow = null, op, open = openMcpClient, maySend = null }) => {
  const oc = open(rec);
  if (!oc.ok) return { ok: false, error: oc.error, stage: "open" };
  const client = oc.client;
  let stage = "open";
  try {
    const tools = await client.listTools();
    stage = "call";
    const allowed = (name) => toolAllowed(rec.allow, name) && (!appAllow || toolAllowed(appAllow, name));
    if (op.action === "list") {
      return {
        ok: true,
        tools: tools.filter((t) => allowed(t.name)).map((t) => ({ name: t.name, description: t.description, inputSchema: t.inputSchema })),
      };
    }
    if (op.action === "call") {
      const tool = String(op.tool || "");
      if (!toolAllowed(rec.allow, tool)) return { ok: false, error: `tool "${tool}" is not allowed by the connector registration` };
      if (appAllow && !toolAllowed(appAllow, tool)) return { ok: false, error: `tool "${tool}" is outside the app's declared allow` };
      const def = tools.find((t) => t.name === tool);
      if (!def) return { ok: false, error: `tool "${tool}" not found on the MCP server` };
      const v = validateArgs(def.inputSchema, op.args);
      if (!v.ok) return { ok: false, error: v.error };
      if (maySend && !maySend(def)) return { ok: true, result: null, unsent: true };
      return { ok: true, result: await client.callTool(tool, op.args || {}) };
    }
    // An app written for an HTTP connector sends {"method","path"}: say what this kind of connector takes, so
    // the message the app shows (and a repair reads) names the fault.
    return {
      ok: false,
      error:
        `unknown connector action${op.action ? ` "${String(op.action).slice(0, 40)}"` : ""}: "${rec.id}" is an MCP server, ` +
        `its op is {"action":"call","tool":"<tool name>","args":{...}}` +
        (op.method || op.path ? `, not an HTTP request ({"method","path"})` : ""),
    };
  } catch (e) {
    return {
      ok: false,
      error: "mcp call failed: " + (e?.fromServer ? String(e.message || e) : messageOf(e)).slice(0, 160),
      stage: e?.fromServer ? stage : "open",
    };
  } finally {
    client.close();
  }
};
