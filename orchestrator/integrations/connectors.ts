// Connectors (docs/design/connector.md): external services an app reaches only through the OS. Registration is owner-signed; each call is checked against the app's declared connector capability.
// Moved out of server.mjs verbatim (AUDIT.md Phase 3).
import { rowCaps } from "../lib/app-caps.ts";
import { okAppId } from "../lib/app-id.ts";
import type { CoreDeps } from "../types/os.ts";
import { writeJsonAtomic } from "../lib/json-file.ts";
import { isPaired, verifyDevice } from "../security/devices.ts";
import { log } from "../lib/log.ts";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { request as httpRequest } from "node:http";
import { connectorGrants } from "../runtime/capabilities.mjs";
import { paths } from "../config/paths.ts";
import { handleMcpConnectorOp } from "./connector-mcp.mjs";
import { callName, shapeOf, type ConnectorTrial } from "./connector-trial.ts";
import { callService as connectorCallService } from "./connector-client.mjs";
import {
  methodAllowed as connMethodAllowed,
  pathAllowed as connPathAllowed,
  getConnectorReg,
  resolveConnectorCfg,
} from "./connector-registry.mjs";
import { ALL_GRANTS } from "../storage/entities.mjs";
import { verifyWith } from "../security/keys.mjs";
import { readJsonOr } from "../lib/json-file.ts";
import {
  getMcpReg,
  loadMcps,
  recHost as mcpHost,
  missingSecrets as mcpMissingSecrets,
  regHash as mcpRegHash,
  secretNames as mcpSecretNames,
  normalizeReg as normalizeMcpReg,
  normalizeToolList,
  removeMcpReg,
  saveMcpReg,
  toolAllowed,
} from "./mcps.mjs";
import { listServices } from "../runtime/services.mjs";

// What this module is given. The core dependencies are typed (types/os.ts); the rest are still `any`.
type Deps = Pick<CoreDeps, "db" | "entities" | "broadcast" | "logActivity" | "tx"> & {
  ctx: any;
  /** How an MCP connection is opened. A test passes its own. */
  openMcp?: any;
};

/** The paired device's public key: owner-only routes are signed by it. */
const DEVICE_PUB = paths.state("PAI_DEVICE_PUB", "device.pub");

export const createConnectors = ({ db, entities, ctx, broadcast, logActivity, tx, openMcp }: Deps) => {
  // connector (docs/design/connector.md): OS-mediated external service. Resolve the app's declared connector cap,
  // match the requested id, route to the registered backend (MCP first, then OAuth-HTTP), enforcing the app's
  // allow (intersected server-side with the registry allow). Creds/token stay in the vault; the app never sees
  // them. Dev-bootstrap the registry (registry/mcp.json or connectors.json) + vault secrets; an owner-signed
  // /connector/register is a small follow-up.
  const MCP_REGISTRY = paths.registry("mcp.json");
  const CONNECTORS_REGISTRY = paths.registry("connectors.json");
  /** What the app the shell serves now asks for (a preview, during a build); null when there is none. */
  const previewCaps = (appId: string) => (okAppId(appId) && readJsonOr(paths.webApps(appId, "manifest.json"), null)?.capabilities) || null;
  const appConnectorCap = (appId: any, name: any, asked: any = null) => {
    const row = appId ? db.latestVersion(appId) : null;
    let caps = {};
    try {
      caps = asked || rowCaps(row);
    } catch {
      /* not there or not valid JSON: keep the default */
    }
    const grants = connectorGrants(caps);
    if (!grants.length) return { error: tx("err.cap.connector") };
    const cap = grants.find((g) => g.name === name);
    if (!cap) return { error: tx("err.connector.only", { list: grants.map((g) => `"${g.name}"`).join(", ") }) };
    return { cap };
  };
  // ── Connector registration from inside the product (docs/design/connector.md) ─────────────────────────
  // Only the HTTP transport (a remote MCP server): no code runs on this machine, so the owner's signature
  // over the record (host + auth secret NAME + allowed tools) is the whole gate. A stdio connector runs a
  // local command and stays a deliberate, hands-on registration (registry file), never proposed here.
  const MCP_TOOLS_CACHE = paths.registry("mcp-tools.json");
  const loadToolsCache = () => readJsonOr(MCP_TOOLS_CACHE, {}) || {};
  const cachedTools = (id: any) => loadToolsCache()[id]?.tools || [];
  /**
   * List a connector's tools (a real call) and cache them so the master + build agents know what it offers.
   * The cache holds every tool the server offers, also those the registration does not allow: `listedTools`
   * leaves those out for a build, and the master is told their names so it can propose allowing one.
   */
  const probeConnector = async (id: any) => {
    const rec = getMcpReg(MCP_REGISTRY, id);
    if (!rec) return { ok: false, error: tx("err.connector.unregistered") };
    const r = await handleMcpConnectorOp({
      rec: { ...rec, allow: { ...rec.allow, tools: [] } },
      op: { action: "list" },
      ...(openMcp ? { open: openMcp } : {}),
    });
    if (!r.ok) return { ok: false, error: r.error };
    const tools = (r.tools || [])
      .slice(0, 80)
      .map((t) => ({ name: String(t.name), description: String(t.description || "").slice(0, 300), inputSchema: t.inputSchema || null }));
    const all = loadToolsCache();
    all[id] = { ts: new Date().toISOString(), tools };
    try {
      writeJsonAtomic(MCP_TOOLS_CACHE, all);
    } catch (e) {
      log.warn("integrations/connectors", "writeFileSync failed", e);
    }
    return { ok: true, tools: tools.filter((t) => toolAllowed(rec.allow, t.name)), offered: tools.map((t) => t.name) };
  };
  /** The tools of an MCP connector as the OS last listed them, without those its registration does not allow. */
  const listedTools = (rec: any) => cachedTools(rec.id).filter((t: any) => toolAllowed(rec.allow, t.name));
  /** Every connector an app could name: MCP records + OAuth-HTTP records + services exposing one. No secrets. */
  const listConnectors = () => [
    ...Object.values(loadMcps(MCP_REGISTRY)).map((rec: any) => ({
      id: rec.id,
      kind: rec.transport === "http" ? "mcp-http" : "mcp-stdio",
      host: mcpHost(rec) || null,
      allow: rec.allow?.tools || [],
      secrets: mcpSecretNames(rec),
      missing: mcpMissingSecrets(rec),
      tools: listedTools(rec).map((t: any) => ({ name: t.name, description: t.description })),
      // Offered by the server, not allowed by the registration: names only.
      locked: cachedTools(rec.id)
        .filter((t: any) => !toolAllowed(rec.allow, t.name))
        .map((t: any) => t.name),
    })),
    ...(() => {
      try {
        return Object.values(JSON.parse(readFileSync(CONNECTORS_REGISTRY, "utf8")) || {});
      } catch {
        return [];
      }
    })().map((c: any) => ({
      id: c.id,
      kind: "http-api",
      host: (() => {
        try {
          return new URL(c.base_url).hostname;
        } catch {
          return null;
        }
      })(),
      allow: c.allow?.paths || [],
      secrets: [],
      missing: [],
      tools: [],
    })),
    ...listServices()
      .filter((x) => x.connector)
      .map((x) => ({ id: x.connector, kind: "service", host: null, allow: [], secrets: [], missing: [], tools: [], service: x.id })),
  ];
  /** The connector ids an app's request text or current caps refer to → tool lists for the build agent. */
  const connectorToolsFor = (text: any, caps: any) => {
    const hay = String(text || "").toLowerCase();
    return (Object.values(loadMcps(MCP_REGISTRY)) as any[])
      .filter(
        (rec) =>
          connectorGrants(caps).some((g) => g.name === rec.id) ||
          new RegExp(`(^|[^a-z0-9-])${rec.id.replace(/[^a-z0-9-]/g, "")}([^a-z0-9-]|$)`).test(hay),
      )
      .map((rec) => ({ id: rec.id, tools: listedTools(rec) }))
      .filter((c) => c.tools.length);
  };
  ctx.connectorTools = connectorToolsFor;
  /**
   * What each of these connector ids is, for a build whose manifest holds one the agent was not shown
   * (build/connector-check.ts). An MCP server comes with its tools; when the OS has no list of them yet (a
   * connector registered by hand is never listed at registration), they are listed now, with a real call.
   */
  const connectorInfo = async (names: string[]) => {
    const out: any[] = [];
    for (const id of names) {
      const rec = getMcpReg(MCP_REGISTRY, id);
      if (rec) {
        let tools = listedTools(rec);
        let error = "";
        if (!tools.length) {
          const r: any = await probeConnector(id).catch((e) => ({ ok: false, error: String(e?.message || e) }));
          if (r.ok) tools = listedTools(rec);
          else error = String(r.error || "").slice(0, 160);
        }
        out.push({ id, kind: "mcp", tools, ...(error ? { error } : {}) });
        continue;
      }
      const other = listConnectors().find((c) => c.id === id);
      out.push(
        other
          ? { id, kind: other.kind === "service" ? "service" : "http", tools: [] }
          : { id, kind: "none", tools: [], known: listConnectors().map((c) => c.id) },
      );
    }
    return out;
  };
  ctx.connectorInfo = connectorInfo;
  // The master proposes; nothing is stored until the owner signs the exact record shown on the card.
  const proposeConnector = (action: any) => {
    const norm: any = normalizeMcpReg({
      id: action.id,
      transport: "http",
      url: action.url,
      ...(action.auth ? { auth: action.auth } : {}),
      allow: { tools: action.tools || [] },
    });
    if (!norm.ok) {
      broadcast({ type: "reply", text: tx("connector.propose.failed", { error: norm.error }) });
      return { tool: "propose_connector", status: "noop", error: norm.error };
    }
    const clash = listConnectors().find((c) => c.id === norm.rec.id && c.kind !== "mcp-http");
    if (clash) {
      broadcast({ type: "reply", text: tx("connector.propose.clash", { id: norm.rec.id, kind: clash.kind }) });
      return { tool: "propose_connector", status: "noop", error: "id in use" };
    }
    return {
      tool: "propose_connector",
      status: "connector_proposal",
      record: norm.rec,
      hash: mcpRegHash(norm.rec),
      host: mcpHost(norm.rec),
      secrets: mcpSecretNames(norm.rec),
      replaces: !!getMcpReg(MCP_REGISTRY, norm.rec.id),
    };
  };
  /** After a connector is usable: list its tools once and tell the owner in chat. */
  const reportConnector = async (id: any) => {
    const r: any = await probeConnector(id);
    const text = r.ok
      ? tx("connector.ready", {
          id,
          n: r.tools.length,
          tools: r.tools.length
            ? " (" +
              r.tools
                .slice(0, 8)
                .map((t: any) => t.name)
                .join(", ") +
              (r.tools.length > 8 ? ", …" : "") +
              ")"
            : "",
        })
      : tx("connector.unreachable", { id, error: r.error });
    logActivity(
      "connector",
      r.ok ? `Connector ${id}: ${r.tools.length} tool` : tx("connector.error.log", { id, error: String(r.error).slice(0, 120) }),
    );
    try {
      entities.commit({
        actor: "master",
        grants: ALL_GRANTS,
        ops: [{ kind: "create", type: "utterance", data: { role: "os", text, actions: [] } }],
      });
    } catch (e) {
      log.warn("integrations/connectors", "entities.commit failed", e);
    }
    broadcast({ type: "reply", text });
    return r;
  };
  const handleConnectorRegister = async (body: any) => {
    if (!isPaired()) return { ok: false, error: "no paired device" };
    const norm: any = normalizeMcpReg(body.record);
    if (!norm.ok) return { ok: false, error: norm.error };
    if (norm.rec.transport !== "http") return { ok: false, error: tx("err.connector.httpOnly") };
    if (listConnectors().some((c) => c.id === norm.rec.id && c.kind !== "mcp-http"))
      return { ok: false, error: tx("err.connector.nameUsed") };
    if (!verifyDevice(`register-mcp:${mcpRegHash(norm.rec)}`, body.signature)) return { ok: false, error: "bad device signature" };
    saveMcpReg(MCP_REGISTRY, norm.rec);
    logActivity("connector", tx("connector.registered", { id: norm.rec.id, host: mcpHost(norm.rec) }));
    const missing = mcpMissingSecrets(norm.rec);
    if (missing.length) broadcast({ type: "job-result", result: { status: "need_secrets", connector: norm.rec.id, names: missing } });
    else reportConnector(norm.rec.id).catch(() => {});
    return { ok: true, id: norm.rec.id, missing };
  };
  // ── Changing which tools a registered connector allows ────────────────────────────────────────────────
  // Only the allow list changes: the command, the address and the secret names stay as registered, so this
  // also serves a connector registered by hand. The device signs the hash of the whole record as it will be
  // stored; a record that changed in between no longer matches.
  const withTools = (rec: any, tools: string[]) => ({ ...rec, allow: { ...rec.allow, tools } });
  const proposeConnectorTools = async (action: any) => {
    const id = String(action.id || "");
    const refuse = (text: string, error: string) => {
      broadcast({ type: "reply", text });
      return { tool: "propose_connector_tools", status: "noop", error };
    };
    const rec = getMcpReg(MCP_REGISTRY, id);
    if (!rec) return refuse(tx("connector.tools.unknown", { id }), "not a registered MCP connector");
    const norm: any = normalizeToolList(action.tools);
    if (!norm.ok) return refuse(tx("connector.tools.failed", { id, error: norm.error }), norm.error);
    const before: string[] = (rec.allow?.tools || []).map(String);
    if (before.length === norm.tools.length && before.every((x) => norm.tools.includes(x)))
      return refuse(tx("connector.tools.same", { id }), "no change");
    // Ask the server what it offers, so the card can say which of the names it does not have.
    const probe: any = await probeConnector(id).catch(() => ({ ok: false }));
    return {
      tool: "propose_connector_tools",
      status: "connector_tools_proposal",
      id,
      kind: rec.transport === "http" ? "mcp-http" : "mcp-stdio",
      before,
      tools: norm.tools,
      added: before.length ? norm.tools.filter((x: string) => !before.includes(x)) : [],
      removed: norm.tools.length ? before.filter((x) => !norm.tools.includes(x)) : [],
      unknown: probe.ok ? norm.tools.filter((x: string) => !x.endsWith("*") && !probe.offered.includes(x)) : [],
      hash: mcpRegHash(withTools(rec, norm.tools)),
    };
  };
  const handleConnectorTools = async (body: any) => {
    if (!isPaired()) return { ok: false, error: "no paired device" };
    const id = String(body.id || "");
    const rec = getMcpReg(MCP_REGISTRY, id);
    if (!rec) return { ok: false, error: tx("err.connector.unregistered") };
    const norm: any = normalizeToolList(body.tools);
    if (!norm.ok) return { ok: false, error: norm.error };
    const next = withTools(rec, norm.tools);
    if (!verifyDevice(`connector-tools:${mcpRegHash(next)}`, body.signature)) return { ok: false, error: "bad device signature" };
    saveMcpReg(MCP_REGISTRY, next);
    logActivity("connector", tx("connector.tools.changed", { id, list: norm.tools.join(", ") || tx("connector.tools.all") }));
    return { ok: true, id, tools: norm.tools };
  };
  const handleConnectorRemove = async (body: any) => {
    if (!isPaired()) return { ok: false, error: "no paired device" };
    const id = String(body.id || "");
    const rec = getMcpReg(MCP_REGISTRY, id);
    if (!rec) return { ok: false, error: tx("err.connector.unregistered") };
    if (!verifyDevice(`remove-connector:${id}`, body.signature)) return { ok: false, error: "bad device signature" };
    removeMcpReg(MCP_REGISTRY, id);
    const all = loadToolsCache();
    delete all[id];
    try {
      writeJsonAtomic(MCP_TOOLS_CACHE, all);
    } catch (e) {
      log.warn("integrations/connectors", "writeFileSync failed", e);
    }
    logActivity("connector", tx("connector.removed", { id }));
    return { ok: true, id };
  };
  /**
   * Route one op to the backend of a connector and enforce what it allows. `maySend` (a trial run only) is asked
   * before a call that passed every check is sent. `stage`: see handleMcpConnectorOp.
   */
  const callConnector = async (
    cap: any,
    name: string,
    op: Record<string, any>,
    maySend: ((call: { tool?: any; method?: string }) => boolean) | null = null,
  ): Promise<{ ok: boolean; result?: any; error?: string; tools?: any; unsent?: boolean; stage?: string }> => {
    const mcpRec = getMcpReg(MCP_REGISTRY, name);
    if (mcpRec) {
      return handleMcpConnectorOp({
        rec: mcpRec,
        appAllow: cap.allow,
        op,
        ...(openMcp ? { open: openMcp } : {}),
        ...(maySend ? { maySend: (tool: any) => maySend({ tool }) } : {}),
      } as any);
    }
    const unsent = { ok: true, result: null, unsent: true };
    // An answer with a status is the service's own; without one it was never reached.
    const answered = (r: any) => ({
      ok: r.ok,
      result: { status: r.status, body: r.body },
      error: r.error,
      stage: r.status ? "call" : "open",
    });
    const httpRec = getConnectorReg(CONNECTORS_REGISTRY, name);
    if (httpRec) {
      const resolved = resolveConnectorCfg(httpRec);
      if (!resolved.ok) return { ok: false, error: resolved.error, stage: "open" };
      const method = String(op.method || "GET"),
        path = String(op.path || "");
      if (!connMethodAllowed(httpRec.allow, method) || !connPathAllowed(httpRec.allow, path))
        return { ok: false, error: tx("err.connector.notAllowed") };
      if (maySend && !maySend({ method })) return unsent;
      // Return the HTTP payload under `result` (NOT `body`) — the client bridge (sandbox.js → on_event)
      // forwards only `result`/`error`, same shape as the MCP path. `result` carries {status, body} so the
      // app can branch on the HTTP status and parse the body itself. A non-2xx is still ok:false.
      return answered(
        await (connectorCallService as any)(resolved.cfg, { method, path, query: op.query, body: op.body, contentType: op.content_type }),
      );
    }
    // A connector can also be one of the OS's OWN services: an approved service that declared
    // [connector] name="<id>" is reachable by apps holding that connector cap, through the same
    // op shape + result shape as an HTTP connector. Local only (127.0.0.1:hostPort), no token.
    const svc = listServices().find((x) => x.enabled && x.connector === name);
    if (svc) {
      const method = String(op.method || "GET").toUpperCase(),
        path = String(op.path || "");
      if (!["GET", "POST", "PUT", "PATCH", "DELETE"].includes(method)) return { ok: false, error: tx("err.method.invalid") };
      if (maySend && !maySend({ method })) return unsent;
      return answered(await callLocalService(svc.hostPort, { method, path, query: op.query, body: op.body, contentType: op.content_type }));
    }
    // "open": the owner removed it, which no edit of the app can mend
    return { ok: false, error: tx("err.connector.unregistered.named", { name }), stage: "open" };
  };
  const opOf = (body: any): Record<string, any> | null => {
    try {
      const op = JSON.parse(body.op || "{}");
      return op && typeof op === "object" ? op : null;
    } catch {
      return null;
    }
  };
  const handleConnectorOp = async (body: any) => {
    const name = String(body.connector || "");
    const ac: any = appConnectorCap(String(body.app_id || ""), name);
    if (ac.error) return { ok: false, error: ac.error };
    const op = opOf(body);
    if (!op) return { ok: false, error: tx("err.connector.opJson") };
    const r = await callConnector(ac.cap, name, op);
    if (getMcpReg(MCP_REGISTRY, name)) return r.ok ? { ok: true, result: r.result ?? null, tools: r.tools } : { ok: false, error: r.error };
    return r.result === undefined ? { ok: r.ok, error: r.error } : { ok: r.ok, result: r.result, error: r.error };
  };
  /**
   * The same op, from the trial run of an app (host-web/e2e/probe-guard.mjs) and not from the owner. Everything that
   * can refuse it is asked, so a wrong call fails here as it would on the owner's screen. It is SENT only when it
   * just reads (a GET, or a tool its server marks `readOnlyHint`) and the owner has approved the app with this
   * connector. `trial` is what the build and the owner are told (integrations/connector-trial.ts); the rest is the
   * app's answer.
   */
  const handleConnectorTry = async (body: any): Promise<{ ok: boolean; result?: any; error?: string; trial: ConnectorTrial }> => {
    const name = String(body.connector || "");
    const appId = String(body.app_id || "");
    const op = opOf(body);
    const trial = { connector: /^[\w.-]{1,64}$/.test(name) ? name : "…", what: callName(op || {}) };
    const refused = (error: string | undefined) => ({
      ok: false,
      error,
      trial: { ...trial, outcome: "failed" as const, refused: true, reason: String(error || "").slice(0, 300) },
    });
    // The service's own words may quote the owner's data: the app gets them, the build is told only that it failed.
    const failed = (r: any, reason: string) => ({
      ok: r.ok,
      result: r.result,
      error: r.error,
      trial: { ...trial, outcome: "failed" as const, heard: true, reason },
    });
    // A new app has no registry row before its approval: what its manifest asks for is what the owner will be asked.
    const approved = !!db.latestVersion(appId);
    // The preview of a change may ask for less than the installed version was granted: it must do with that.
    const asked = previewCaps(appId);
    const ac: any = appConnectorCap(appId, name, approved ? null : asked || {});
    const own: any = approved && asked ? appConnectorCap(appId, name, asked) : ac;
    if (ac.error || own.error) return refused(ac.error || own.error);
    if (!op) return refused(tx("err.connector.opJson"));
    if (op.action === "call" && !toolAllowed(own.cap.allow, String(op.tool || "")))
      return refused(`tool "${String(op.tool || "").slice(0, 80)}" is outside the app's declared allow`);
    const r = await callConnector(
      ac.cap,
      name,
      op,
      ({ tool, method }) => approved && (tool ? tool.annotations?.readOnlyHint === true : String(method).toUpperCase() === "GET"),
    );
    // An error, which an app has to handle anyway: an empty answer is one no service gives, and apps fail on it.
    if (r.unsent) return { ok: false, result: null, error: tx("trial.notSent"), trial: { ...trial, outcome: "unsent" } };
    if (r.ok && op.action === "list") return { ok: true, result: null, trial: { ...trial, outcome: "none" } };
    const status = Number(r.result?.status) || 0;
    // Not reached, not signed in, over a limit, or down: the app is not at fault, and an edit would not help.
    if (!r.ok && (r.stage === "open" || [401, 403, 408, 429].includes(status) || status >= 500))
      return { ok: false, result: r.result, error: r.error, trial: { ...trial, outcome: "unavailable", heard: true } };
    if (!r.ok && r.stage === "call") return failed(r, status ? tx("trial.status", { status }) : tx("trial.toolError"));
    if (!r.ok) return refused(r.error);
    if (r.result?.isError === true) return failed(r, tx("trial.toolError"));
    return {
      ok: true,
      result: r.result ?? null,
      trial: { ...trial, outcome: "read", heard: true, shape: shapeOf(r.result).slice(0, 900) },
    };
  };
  // One bounded HTTP call to a service container (text response ≤ 1 MiB, ≤ 110s).
  const callLocalService = (hostPort: any, { method, path, query = "", body = "", contentType }: any) =>
    new Promise<any>((resolve) => {
      const q = query ? (String(query).startsWith("?") ? query : "?" + query) : "";
      const payload = body && method !== "GET" ? Buffer.from(typeof body === "string" ? body : JSON.stringify(body)) : null;
      const req = httpRequest(
        {
          host: "127.0.0.1",
          port: hostPort,
          method,
          path: "/" + String(path).replace(/^\/+/, "") + q,
          timeout: 110000,
          headers: payload ? { "content-type": contentType || "application/json", "content-length": payload.length } : {},
        },
        (res) => {
          const chunks: any[] = [];
          let size = 0;
          res.on("data", (c) => {
            size += c.length;
            if (size <= 1 << 20) chunks.push(c);
          });
          res.on("end", () => {
            const st = res.statusCode || 0;
            resolve({
              ok: st >= 200 && st < 300,
              status: st,
              body: Buffer.concat(chunks).toString("utf8"),
              ...(st >= 200 && st < 300 ? {} : { error: tx("err.service.http", { status: st }) }),
            });
          });
        },
      );
      req.on("timeout", () => req.destroy(new Error("timeout")));
      req.on("error", (e) =>
        resolve({ ok: false, status: 0, error: tx("err.service.unreachable", { error: String(e.message || e).slice(0, 80) }) }),
      );
      req.end(payload || undefined);
    });
  return {
    MCP_REGISTRY,
    CONNECTORS_REGISTRY,
    listConnectors,
    connectorInfo,
    proposeConnector,
    proposeConnectorTools,
    reportConnector,
    handleConnectorRegister,
    handleConnectorTools,
    handleConnectorRemove,
    handleConnectorOp,
    handleConnectorTry,
  };
};
