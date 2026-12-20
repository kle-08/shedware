// A service container has no network and no credentials of its own. It reaches shared data, the outside world and the owner's bucket only through three unix sockets, each bound to exactly what the owner approved for that service.
// Moved out of server.mjs verbatim (AUDIT.md Phase 3).
import { withoutReservedTypes } from "../runtime/capabilities.mjs";
import type { createAppData } from "../data/app-data.ts";
import type { createBucketAccess } from "../integrations/bucket.ts";
import type { CoreDeps } from "../types/os.ts";
import { privateDir } from "../lib/secret-compare.ts";
import { log } from "../lib/log.ts";
import { chmodSync, existsSync, mkdirSync, unlinkSync } from "node:fs";
import { createServer } from "node:http";
import { join } from "node:path";
import { getBucketReg, resolveBucketCfg } from "../integrations/bucket-registry.mjs";
import { get as netGet, post as netPost, wsExchange } from "../integrations/net.mjs";
import { createBucketSocketServer } from "../runtime/service-bucket.mjs";

// What this module is given. The core dependencies are typed (types/os.ts); the rest are still `any`.
type Deps = Pick<CoreDeps, "logActivity" | "tx"> & {
  handleData: ReturnType<typeof createAppData>["handleData"];
  BUCKETS_REGISTRY: ReturnType<typeof createBucketAccess>["BUCKETS_REGISTRY"];
};

export const createServiceSockets = ({ logActivity, handleData, BUCKETS_REGISTRY, tx }: Deps) => {
  // Per-service data-API socket: a unix socket bound to THIS service's data grants. The socket
  // (mounted into only this container) IS the identity — reaching it proves the caller is this
  // service, so no token + no spoofing + no network. Services write USER data here (shared entity
  // layer) instead of siloing it in their private volume. See docs/design/service-data.md.
  // In the user's runtime folder when there is one. Otherwise under /tmp, where anyone could have made the
  // folder first: so the name carries the user id, and it must be ours and closed to others (privateDir).
  const SOCK_DIR = process.env.XDG_RUNTIME_DIR
    ? join(process.env.XDG_RUNTIME_DIR, "pai-svc")
    : join("/tmp", `pai-svc-${typeof process.getuid === "function" ? process.getuid() : "user"}`);
  const dataSockets = new Map(); // id -> { server, path, grants }
  const openDataSocket = (id: any, asked: any) => {
    // Never the owner's own types (memory, chat, files), whatever the approved envelope lists: an app's grants
    // are cleaned the same way (data/app-data.ts appGrants). An envelope stored before the build refused such
    // a list is cut down here.
    const grants = withoutReservedTypes(asked);
    privateDir(SOCK_DIR);
    const existing = dataSockets.get(id);
    if (existing) {
      existing.grants = grants;
      return existing.path;
    } // reuse; refresh grants
    const path = join(SOCK_DIR, `${id}.sock`);
    try {
      if (existsSync(path)) unlinkSync(path);
    } catch {
      /* best effort: nothing to do if it is already gone */
    }
    const srv = createServer((req: any, res) => {
      const reply = (code: any, obj: any) => {
        res.writeHead(code, { "content-type": "application/json" });
        res.end(JSON.stringify(obj));
      };
      if (req.method !== "POST" || !req.url.startsWith("/data/")) return reply(404, { ok: false, error: "not found" });
      const kind = req.url.slice("/data/".length).split("?")[0];
      const chunks: any[] = [];
      req.on("data", (c: any) => chunks.push(c));
      req.on("end", () => {
        let b = {};
        try {
          b = chunks.length ? JSON.parse(Buffer.concat(chunks).toString()) : {};
        } catch {
          return reply(400, { ok: false, error: "bad json" });
        }
        const cur = dataSockets.get(id);
        reply(200, handleData(kind, b, { actor: `service:${id}`, grants: (cur || { grants }).grants }));
      });
    });
    srv.on("error", () => {});
    srv.listen(path);
    try {
      chmodSync(path, 0o660);
    } catch (e) {
      log.warn("services/sockets", "chmodSync failed", e);
    }
    dataSockets.set(id, { server: srv, path, grants });
    return path;
  };
  const closeDataSocket = (id: any) => {
    const s = dataSockets.get(id);
    if (!s) return;
    try {
      s.server.close();
    } catch {
      /* best effort: nothing to do if it is already gone */
    }
    try {
      unlinkSync(s.path);
    } catch {
      /* best effort: nothing to do if it is already gone */
    }
    dataSockets.delete(id);
  };

  // Per-service MEDIATED net socket: with the container on an internal network (no raw egress), the
  // ONLY way out is this unix socket. The orchestrator makes the request (net.mjs enforces https +
  // the owner-approved host allowlist + injects any vault key), so "net: <host>" on the approval
  // card is TRULY enforced — the service can't reach anything not approved. Socket = identity.
  const netSockets = new Map(); // id -> { server, path, hosts, ws }
  const SVC_NET_LIMITS = { req: 64 << 20, res: 64 << 20, timeoutMs: 300000 };
  const SVC_NET_BODY_MAX = 96 << 20; // the JSON envelope around a 64 MiB base64 body
  const SVC_WS_LIMITS = { req: 1 << 20, res: 64 << 20, timeoutMs: 300000 };
  const openNetSocket = (id: any, hosts: any, ws = []) => {
    privateDir(SOCK_DIR);
    const existing = netSockets.get(id);
    if (existing) {
      existing.hosts = hosts;
      existing.ws = ws;
      return existing.path;
    }
    const path = join(SOCK_DIR, `${id}.net.sock`);
    try {
      if (existsSync(path)) unlinkSync(path);
    } catch {
      /* best effort: nothing to do if it is already gone */
    }
    const srv = createServer((req: any, res) => {
      const reply = (code: any, obj: any) => {
        res.writeHead(code, { "content-type": "application/json" });
        res.end(JSON.stringify(obj));
      };
      // /net/get → read; /net/post → write (POST/PUT/PATCH/DELETE) to an approved host.
      const isGet = req.url.startsWith("/net/get");
      const isPost = req.url.startsWith("/net/post");
      const isWs = req.url.startsWith("/net/ws");
      if (req.method !== "POST" || !(isGet || isPost || isWs)) return reply(404, { ok: false, error: "not found" });
      const chunks: any[] = [];
      let size = 0,
        over = false;
      req.on("data", (c: any) => {
        size += c.length;
        if (size > SVC_NET_BODY_MAX) {
          over = true;
          chunks.length = 0;
        } else chunks.push(c);
      });
      req.on("end", async () => {
        if (over) return reply(413, { ok: false, error: "request too large" });
        let b: Record<string, any> = {};
        try {
          b = chunks.length ? JSON.parse(Buffer.concat(chunks).toString()) : {};
        } catch {
          return reply(400, { ok: false, error: "bad json" });
        }
        if (isWs) {
          // One bounded WebSocket exchange with a host from the separately approved `ws` list.
          const r: any = await wsExchange({
            url: b.url,
            hosts: (netSockets.get(id) || { ws }).ws || [],
            headers: b.headers,
            protocols: b.protocols,
            send: Array.isArray(b.send) ? b.send : [],
            until: b.until,
            limits: SVC_WS_LIMITS,
          });
          const at = String(b.url).split("?")[0].slice(0, 80);
          logActivity(
            "service",
            r.ok
              ? `${id} ws ${at} (${r.ended}, ${r.frames.length} frame)`
              : tx("svc.net.wsBlocked", { id, error: String(r.error).slice(0, 60) }),
          );
          return reply(200, r);
        }
        const allow = (netSockets.get(id) || { hosts }).hosts || [];
        // A service moves real payloads (audio, files) and waits on slow APIs, so it gets a bigger
        // budget than an app's net cap, plus binary bodies both ways (body_base64 / binary:true).
        const common = { url: b.url, hosts: allow, binaryResponse: b.binary === true, limits: SVC_NET_LIMITS };
        const r: any = isPost
          ? await netPost({
              ...common,
              body: b.body,
              bodyBase64: typeof b.body_base64 === "string" ? b.body_base64 : undefined,
              contentType: b.content_type,
              method: b.method,
            })
          : await netGet(common);
        // Log host+path only: a query string can carry a signature (presigned storage URLs).
        const where = String(b.url).split("?")[0].slice(0, 80);
        logActivity(
          "service",
          r.ok
            ? `${id} net ${isPost ? b.method || "POST" : "GET"} ${where} (${r.status})`
            : tx("svc.net.blocked", { id, error: String(r.error).slice(0, 60) }),
        );
        reply(200, r);
      });
    });
    srv.on("error", () => {});
    srv.listen(path);
    try {
      chmodSync(path, 0o660);
    } catch (e) {
      log.warn("services/sockets", "chmodSync failed", e);
    }
    netSockets.set(id, { server: srv, path, hosts, ws });
    return path;
  };
  const closeNetSocket = (id: any) => {
    const s = netSockets.get(id);
    if (!s) return;
    try {
      s.server.close();
    } catch {
      /* best effort: nothing to do if it is already gone */
    }
    try {
      unlinkSync(s.path);
    } catch {
      /* best effort: nothing to do if it is already gone */
    }
    netSockets.delete(id);
  };

  // Per-service MEDIATED bucket socket: the service names keys in ONE owner-registered bucket; the
  // orchestrator enforces the approved read/write prefixes and signs with vault creds. The service
  // holds no storage key, so the prefix limit on the approval card is enforced here. Socket = identity.
  const bucketSockets = new Map(); // id -> { server, path, grant }
  const openBucketSocket = (id: any, grant: any) => {
    privateDir(SOCK_DIR);
    const existing = bucketSockets.get(id);
    if (existing) {
      existing.grant = grant;
      return existing.path;
    }
    const path = join(SOCK_DIR, `${id}.bucket.sock`);
    try {
      if (existsSync(path)) unlinkSync(path);
    } catch {
      /* best effort: nothing to do if it is already gone */
    }
    const srv = createBucketSocketServer({
      getGrant: () => (bucketSockets.get(id) || { grant }).grant,
      resolveCfg: (name) => resolveBucketCfg(getBucketReg(BUCKETS_REGISTRY, name)),
      maxBody: SVC_NET_BODY_MAX,
      onOp: (op, b: any, r: any) => {
        if (op === "put" || !r.ok)
          logActivity(
            "service",
            r.ok
              ? `${id} bucket put ${String(b.key).slice(0, 80)} (${r.bytes} bytes)`
              : tx("svc.bucket.denied", { id, op, error: String(r.error).slice(0, 60) }),
          );
      },
    });
    srv.on("error", () => {});
    srv.listen(path);
    try {
      chmodSync(path, 0o660);
    } catch (e) {
      log.warn("services/sockets", "chmodSync failed", e);
    }
    bucketSockets.set(id, { server: srv, path, grant });
    return path;
  };
  const closeBucketSocket = (id: any) => {
    const x = bucketSockets.get(id);
    if (!x) return;
    try {
      x.server.close();
    } catch {
      /* best effort: nothing to do if it is already gone */
    }
    try {
      unlinkSync(x.path);
    } catch {
      /* best effort: nothing to do if it is already gone */
    }
    bucketSockets.delete(id);
  };
  return { openDataSocket, closeDataSocket, openNetSocket, closeNetSocket, openBucketSocket, closeBucketSocket };
};
