// MCP connector REGISTRATION + vault resolve (docs/design/connector.md, MCP backend). A record (registry/mcp.json)
// names an MCP server the OWNER authorized: how to launch it (stdio command/args), which env vars it needs
// (env_refs → vault KEY NAMES, never the secrets), and which tools an app may call (allow). STRICT parse
// (Octopus registry-conformance pattern): unknown fields rejected, required fields enforced, nothing silently
// defaulted. Registering is SENSITIVE → owner device-signature over `register-mcp:<regHash>`.
// Two transports:
//   - "http": a REMOTE MCP server at an https url (the provider hosts it). No code runs here, so this is the
//     kind that can be registered from inside the product and shared. Fields: url + optional auth
//     ({type:"bearer", secret} → "Authorization: Bearer <vault value>", or {type:"header", header, secret}).
//   - "stdio": a LOCAL command (third-party code on this machine) — see below.
// The stdio server runs in the MCP cage (mcp-cage.mjs): it sees no host files except its runtime and the paths
// listed in `read` (e.g. the directory of a server script the owner wrote), and gets a private home.
import { writeJsonAtomic } from "../lib/json-file.ts";
import { readJsonOr } from "../lib/json-file.ts";
import { readVaultSecret } from "../security/vault.ts";
import { paths } from "../config/paths.ts";
import { readFileSync, writeFileSync, existsSync, mkdirSync } from "node:fs";
import { dirname, join } from "node:path";
import { homedir } from "node:os";
import { createHash } from "node:crypto";
import { fileURLToPath } from "node:url";
import { isPublicHost } from "./net.mjs";

const MCP_HOMES = paths.state("PAI_MCP_HOMES", ".mcp-home");

const VAULT = () => paths.keyDir();
const secretsPath = () => join(VAULT(), "secrets.json");

export const loadMcps = (registryPath) => {
  if (!existsSync(registryPath)) return {};
  return readJsonOr(registryPath, {}) || {};
};
export const getMcpReg = (registryPath, id) => loadMcps(registryPath)[id] || null;

export const regHash = (rec) =>
  createHash("sha256")
    .update(
      JSON.stringify(
        rec.transport === "http"
          ? { id: rec.id, backend: rec.backend, transport: "http", url: rec.url, auth: rec.auth || null, allow: rec.allow }
          : {
              id: rec.id,
              backend: rec.backend,
              transport: rec.transport,
              command: rec.command,
              args: rec.args,
              env_refs: rec.env_refs,
              allow: rec.allow,
              ...(rec.read && rec.read.length ? { read: rec.read } : {}),
            },
      ),
    )
    .digest("hex");

const ALLOWED_KEYS = new Set(["id", "backend", "transport", "command", "args", "env_refs", "allow", "read", "sensitive"]);
const HTTP_KEYS = new Set(["id", "backend", "transport", "url", "auth", "allow", "sensitive"]);
const ID_RE = /^[a-z0-9][a-z0-9-]{0,39}$/;
const SECRET_RE = /^[A-Za-z][A-Za-z0-9_]{1,63}$/;
const HEADER_RE = /^[A-Za-z][A-Za-z0-9-]{0,63}$/;
// Headers the OS sets itself; an auth header may not replace them.
const OWN_HEADERS = new Set([
  "host",
  "content-type",
  "content-length",
  "accept",
  "connection",
  "mcp-session-id",
  "mcp-protocol-version",
  "user-agent",
]);

/** Strict normalize of an http-transport record. */
const normalizeHttp = (input) => {
  for (const k of Object.keys(input))
    if (!HTTP_KEYS.has(k)) return { ok: false, error: `unknown field "${k}" for an http connector (strict registry — no unknown keys)` };
  const id = String(input.id || "").trim();
  if (!ID_RE.test(id)) return { ok: false, error: "id must be lowercase letters/digits/dashes (max 40)" };
  let u;
  try {
    u = new URL(String(input.url || ""));
  } catch {
    return { ok: false, error: "url is required (the server's MCP endpoint)" };
  }
  if (u.protocol !== "https:") return { ok: false, error: "url must be https" };
  if (u.username || u.password) return { ok: false, error: "url must not carry credentials" };
  if (!isPublicHost(u.hostname)) return { ok: false, error: `url host is not a public host: ${u.hostname}` };
  let auth = null;
  if (input.auth != null) {
    const a = input.auth;
    if (typeof a !== "object" || Array.isArray(a)) return { ok: false, error: "auth must be an object" };
    for (const k of Object.keys(a)) if (!["type", "header", "secret"].includes(k)) return { ok: false, error: `unknown auth field "${k}"` };
    if (!SECRET_RE.test(String(a.secret || ""))) return { ok: false, error: "auth.secret must be a vault key NAME (letters, digits, _)" };
    if (a.type === "bearer") auth = { type: "bearer", secret: String(a.secret) };
    else if (a.type === "header") {
      const h = String(a.header || "");
      if (!HEADER_RE.test(h) || OWN_HEADERS.has(h.toLowerCase())) return { ok: false, error: "auth.header is not a usable header name" };
      auth = { type: "header", header: h, secret: String(a.secret) };
    } else return { ok: false, error: 'auth.type must be "bearer" or "header"' };
  }
  if (input.allow != null && (typeof input.allow !== "object" || Array.isArray(input.allow)))
    return { ok: false, error: "allow must be an object" };
  if (input.allow?.tools != null && !Array.isArray(input.allow.tools)) return { ok: false, error: "allow.tools must be an array" };
  return {
    ok: true,
    rec: {
      id,
      backend: "mcp",
      transport: "http",
      url: u.toString(),
      ...(auth ? { auth } : {}),
      allow: { tools: Array.isArray(input.allow?.tools) ? input.allow.tools.map(String) : [] },
      sensitive: true,
    },
  };
};
/** Strict normalize: reject unknown fields, require id/command, never default a critical field silently. */
export const normalizeReg = (input) => {
  if (!input || typeof input !== "object") return { ok: false, error: "record must be an object" };
  if (input.transport === "http") return normalizeHttp(input);
  for (const k of Object.keys(input))
    if (!ALLOWED_KEYS.has(k)) return { ok: false, error: `unknown field "${k}" (strict registry — no unknown keys)` };
  const id = String(input.id || "").trim();
  if (!id) return { ok: false, error: "id is required" };
  if ((input.backend ?? "mcp") !== "mcp") return { ok: false, error: 'backend must be "mcp"' };
  if ((input.transport ?? "stdio") !== "stdio") return { ok: false, error: 'transport must be "stdio" or "http"' };
  const command = String(input.command || "").trim();
  if (!command) return { ok: false, error: "command is required (the MCP server to launch)" };
  if (input.args != null && !Array.isArray(input.args)) return { ok: false, error: "args must be an array" };
  if (input.env_refs != null && (typeof input.env_refs !== "object" || Array.isArray(input.env_refs)))
    return { ok: false, error: "env_refs must be an object of {ENV_NAME: vaultKeyName}" };
  if (input.allow != null && (typeof input.allow !== "object" || Array.isArray(input.allow)))
    return { ok: false, error: "allow must be an object" };
  if (input.allow?.tools != null && !Array.isArray(input.allow.tools)) return { ok: false, error: "allow.tools must be an array" };
  if (input.read != null && (!Array.isArray(input.read) || input.read.some((p) => typeof p !== "string" || !p.startsWith("/"))))
    return { ok: false, error: "read must be an array of absolute paths" };
  return {
    ok: true,
    rec: {
      id,
      backend: "mcp",
      transport: "stdio",
      command,
      args: Array.isArray(input.args) ? input.args.map(String) : [],
      env_refs: input.env_refs ? Object.fromEntries(Object.entries(input.env_refs).map(([k, v]) => [String(k), String(v)])) : {},
      allow: { tools: Array.isArray(input.allow?.tools) ? input.allow.tools.map(String) : [] },
      ...(Array.isArray(input.read) && input.read.length ? { read: input.read.map(String) } : {}),
      sensitive: true,
    },
  };
};

/** Vault key NAMES a record needs (never values). */
export const secretNames = (rec) =>
  !rec ? [] : rec.transport === "http" ? (rec.auth ? [rec.auth.secret] : []) : Object.values(rec.env_refs || {});
/** Names from `secretNames` that are not in the vault yet. */
export const missingSecrets = (rec) => secretNames(rec).filter((n) => loadSecret(n) == null);
/** The host an http record talks to ("" for stdio). */
export const recHost = (rec) => {
  try {
    return rec && rec.transport === "http" ? new URL(rec.url).hostname : "";
  } catch {
    return "";
  }
};

export const removeMcpReg = (registryPath, id) => {
  const all = loadMcps(registryPath);
  if (!all[id]) return false;
  delete all[id];
  writeJsonAtomic(registryPath, all, { indent: 2 });
  return true;
};

export const saveMcpReg = (registryPath, rec) => {
  const all = loadMcps(registryPath);
  all[rec.id] = rec;
  mkdirSync(dirname(registryPath), { recursive: true });
  writeJsonAtomic(registryPath, all, { indent: 2 });
  return all[rec.id];
};

const TOOL_NAME_RE = /^[A-Za-z0-9_.:/-]{1,80}\*?$/;
/** A list of allowed tools as someone sent it → trimmed names (or prefix globs), each once. [] means every tool. */
export const normalizeToolList = (input) => {
  if (!Array.isArray(input)) return { ok: false, error: "tools must be an array" };
  if (input.length > 60) return { ok: false, error: "at most 60 tools" };
  const tools = [];
  for (const x of input) {
    const name = typeof x === "string" ? x.trim() : "";
    if (!TOOL_NAME_RE.test(name)) return { ok: false, error: `not a tool name: ${JSON.stringify(x).slice(0, 60)}` };
    if (!tools.includes(name)) tools.push(name);
  }
  return { ok: true, tools };
};

/** Tool allow — exact name or a trailing-* glob ("search_*"). Empty/absent list = all tools (owner's risk). */
export const toolAllowed = (allow, tool) => {
  const list = allow?.tools;
  if (!Array.isArray(list) || list.length === 0) return true;
  return list.some((p) => p === tool || (p.endsWith("*") && String(tool).startsWith(p.slice(0, -1))));
};

function loadSecret(name) {
  return readVaultSecret(name);
}

/** rec → {command, args, env} for the MCP client. env resolved from vault refs at call time (never stored). */
export const resolveMcpCfg = (rec) => {
  if (!rec) return { ok: false, error: "mcp connector not registered" };
  if (rec.transport === "http") {
    const headers = {};
    if (rec.auth) {
      const v = loadSecret(rec.auth.secret);
      if (v == null) return { ok: false, error: "mcp connector credentials missing from vault" };
      if (rec.auth.type === "bearer") headers.authorization = `Bearer ${v}`;
      else headers[rec.auth.header] = String(v);
    }
    return { ok: true, cfg: { transport: "http", url: rec.url, headers } };
  }
  const env = {};
  for (const [envName, ref] of Object.entries(rec.env_refs || {})) {
    const v = loadSecret(ref);
    if (v == null) return { ok: false, error: "mcp connector credentials missing from vault" };
    env[envName] = v;
  }
  return {
    ok: true,
    cfg: {
      command: rec.command,
      args: rec.args || [],
      env,
      read: rec.read || [],
      home: join(MCP_HOMES, String(rec.id).replace(/[^a-zA-Z0-9_-]/g, "_")),
    },
  };
};
