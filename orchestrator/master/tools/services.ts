// Master tools — Backend services, connectors, context packs.
// Each tool: the line(s) the model reads in the prompt, and the check its emitted action must pass.
// Moved here unchanged from master.mjs (AUDIT.md step 2.2).
import type { Action, ToolDef, Validate } from "./types.ts";

const createService: Validate = (a, _ctx) => {
  const actions: Action[] = [];
  if (typeof a.text === "string" && a.text.trim())
    actions.push({
      tool: "create_service",
      text: a.text.trim(),
      name: typeof a.name === "string" && a.name.trim() ? a.name.trim() : undefined,
    });
  return actions;
};

const addBackingService: Validate = (a, _ctx) => {
  const actions: Action[] = [];
  if (typeof a.kind === "string" && a.kind.trim())
    actions.push({
      tool: "add_backing_service",
      kind: a.kind.trim(),
      name: typeof a.name === "string" && a.name.trim() ? a.name.trim() : undefined,
    });
  return actions;
};

const stopService: Validate = (a, _ctx) => {
  const actions: Action[] = [];
  if (typeof a.id === "string" && a.id) actions.push({ tool: "stop_service", id: a.id });
  return actions;
};

const modifyService: Validate = (a, { knownSvc }) => {
  const actions: Action[] = [];
  if (knownSvc.has(a.id) && typeof a.text === "string" && a.text.trim())
    actions.push({ tool: "modify_service", id: a.id, text: a.text.trim() });
  return actions;
};

const setServiceConfig: Validate = (a, { knownSvc }) => {
  const actions: Action[] = [];
  const env: Record<string, string> = {};
  if (a.env && typeof a.env === "object" && !Array.isArray(a.env))
    for (const [k, v] of Object.entries(a.env))
      if (/^[A-Z][A-Z0-9_]{0,63}$/.test(k) && ["string", "number", "boolean"].includes(typeof v)) env[k] = String(v);
  if (knownSvc.has(a.id) && Object.keys(env).length) actions.push({ tool: "set_service_config", id: a.id, env });
  return actions;
};

const startServiceOrAskSecrets: Validate = (a, { knownSvc }) => {
  const actions: Action[] = [];
  if (knownSvc.has(a.id)) actions.push({ tool: a.tool, id: a.id });
  return actions;
};

const proposeConnector: Validate = (a, _ctx) => {
  const actions: Action[] = [];
  const id = typeof a.id === "string" ? a.id.trim().toLowerCase() : "";
  const url = typeof a.url === "string" ? a.url.trim() : "";
  const auth =
    a.auth &&
    typeof a.auth === "object" &&
    !Array.isArray(a.auth) &&
    (a.auth.type === "bearer" || a.auth.type === "header") &&
    typeof a.auth.secret === "string"
      ? { type: a.auth.type, ...(a.auth.type === "header" ? { header: String(a.auth.header || "") } : {}), secret: a.auth.secret.trim() }
      : undefined;
  const tools = Array.isArray(a.tools)
    ? a.tools
        .filter((t) => typeof t === "string" && t.trim())
        .map((t) => t.trim())
        .slice(0, 60)
    : [];
  if (/^[a-z0-9][a-z0-9-]{0,39}$/.test(id) && /^https:\/\//.test(url))
    actions.push({ tool: "propose_connector", id, url, ...(auth ? { auth } : {}), tools });
  return actions;
};

// Shape only: whether the connector exists is checked when the proposal is made.
const proposeConnectorTools: Validate = (a, _ctx) => {
  const id = typeof a.id === "string" ? a.id.trim() : "";
  const tools = Array.isArray(a.tools)
    ? a.tools
        .filter((t) => typeof t === "string" && t.trim())
        .map((t) => t.trim())
        .slice(0, 60)
    : null;
  return id && id.length <= 40 && tools ? [{ tool: "propose_connector_tools", id, tools }] : [];
};

// i18n-ok-begin: English text for the model. The Vietnamese in it is example owner phrases and sample
// names, never text shown to the user.
// A context pack is drafted FOR one installed app: the app must exist (the open app when none is named) and
// the pack must say something. (This tool had no validator at all until 2026-12-12 — AUDIT.md B1 — so every
// such action was dropped while the reply still claimed a pack had been drafted.)
const proposeContext: Validate = (a, { openApp, known }) => {
  const id =
    typeof a.app_id === "string" && (a.app_id === openApp || known.has(a.app_id)) ? a.app_id : !a.app_id && openApp ? openApp : null;
  const pack = typeof a.pack === "string" ? a.pack.trim().slice(0, 8000) : "";
  return id && pack ? [{ tool: "propose_context", app_id: id, pack }] : [];
};

export const servicesTools: ToolDef[] = [
  {
    name: "create_service",
    group: "services",
    doc: () => [
      `  {"tool":"create_service","name":"<short>","text":"<full description of the BACKEND SERVER to build: API, server-side logic, DB needs>"}  // custom server in a container on the VM`,
    ],
    validate: createService,
  },
  {
    name: "add_backing_service",
    group: "services",
    doc: () => [
      `  {"tool":"add_backing_service","kind":"redis|postgres","name":"<short, optional>"}  // stand up a trusted prebuilt store (Redis/Postgres) as a backing DB for a service`,
    ],
    validate: addBackingService,
  },
  {
    name: "stop_service",
    group: "services",
    doc: () => [`  {"tool":"stop_service","id":"<service id>"}   // stop a running service`],
    validate: stopService,
  },
  {
    name: "modify_service",
    group: "services",
    doc: () => [
      `  {"tool":"modify_service","id":"<a service id from SERVICES>","text":"<the change to its CODE, in the owner's words + what you diagnosed>"}  // an agent edits the service's existing source, rebuilds, and swaps it in (the running version stays up until the new one boots). Slow (minutes).`,
    ],
    validate: modifyService,
  },
  {
    name: "set_service_config",
    group: "services",
    doc: () => [
      `  {"tool":"set_service_config","id":"<service id>","env":{"<SETTING_NAME>":"<value>"}}  // change NON-SECRET settings the service declared (see its "settings" in SERVICES) and restart it. Instant, no rebuild. Never put a key/password here.`,
    ],
    validate: setServiceConfig,
  },
  {
    name: "ask_secrets",
    group: "services",
    doc: () => [
      `  {"tool":"ask_secrets","id":"<service id>"}   // show the owner a secure FORM for the secrets/API keys that service is missing — they type the values on their device, straight into the vault (never through chat), and the service restarts by itself`,
    ],
    validate: startServiceOrAskSecrets,
  },
  {
    name: "start_service",
    group: "services",
    doc: () => [
      `  {"tool":"start_service","id":"<service id>"}   // (re)start an already-approved service, e.g. after the owner added a secret, then report whether it is ready`,
    ],
    validate: startServiceOrAskSecrets,
  },
  {
    name: "propose_connector",
    group: "services",
    doc: () => [
      `  {"tool":"propose_connector","id":"<short lowercase id, e.g. notion>","url":"<the https URL of a REMOTE MCP server's endpoint>","auth":{"type":"bearer","secret":"<VAULT KEY NAME to hold the token, e.g. NOTION_TOKEN>"},"tools":["<optional allow-list of tool names or prefix globs like search_*; omit = all>"]}  // connect an EXTERNAL service through its hosted MCP server. Nothing runs on this machine. The owner sees a card (host, tools, secret name), signs it, then types the token into a secure form. Omit "auth" for a server that needs no key; use {"type":"header","header":"X-Api-Key","secret":"NAME"} when the key goes in a custom header.`,
    ],
    validate: proposeConnector,
  },
  {
    name: "propose_connector_tools",
    group: "services",
    doc: () => [
      `  {"tool":"propose_connector_tools","id":"<an MCP connector id from CONNECTORS>","tools":["<the COMPLETE list of tool names (or prefix globs like search_*) apps may call afterwards: the ones allowed now that should stay, plus the new ones>"]}  // change which tools a REGISTERED connector allows. The owner sees a card (what is added, what is removed) and signs it; nothing changes before that. Works for mcp-http and mcp-stdio connectors.`,
    ],
    validate: proposeConnectorTools,
  },
  {
    name: "propose_context",
    group: "services",
    doc: () => [
      `  {"tool":"propose_context","app_id":"<an installed app id>","pack":"<the context pack you DRAFT: durable facts/preferences the app needs to do its job well — e.g. for an email app: how the owner likes replies worded, their name/sign-off, recurring senders. Plain text, concise.>"}  // "bơm context / cho app X biết …" → DRAFT a context pack from what you know about the owner (memory/prefs). You do NOT store it: the owner sees your draft in an editable card, edits/trims, and approves — only then does the app get it (synchronously via context::get at runtime). Draft honestly from real facts; never invent. Only for apps that declare the "context" capability.`,
    ],
    validate: proposeContext,
  },
];
// i18n-ok-end
