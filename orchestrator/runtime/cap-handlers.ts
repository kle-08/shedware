// The host side of three capabilities an app may be granted: ai (ask a model), net (mediated HTTP) and file (blob storage). The caps come from the app's signed registry row. The app's ID comes from the caller: a scheduled run passes its own; over HTTP it is the `app_id` of the request body, which the API does not check against anything (docs/security-claims.md §7: the barrier there is that an app in the browser cannot make requests at all).
// Moved out of server.mjs verbatim (AUDIT.md Phase 3).
// The body is the original JavaScript with annotations only; request bodies are still `any` (types pending).
import { rowCaps } from "../lib/app-caps.ts";
import { storageFor } from "../lib/app-storage.ts";
import type { CoreDeps } from "../types/os.ts";
import { ask as aiAsk } from "../llm/ai.mjs";
import { fileOp } from "../storage/file.mjs";
import { get as netGet, post as netPost, request as netRequest, parseAppRequest } from "../integrations/net.mjs";
import { fail } from "../lib/fail.ts";

// What this module is given. The core dependencies are typed (types/os.ts); the rest are still `any`.
type Deps = Pick<CoreDeps, "db" | "tx"> & {
  NET_FETCH: any;
};

export const createCapHandlers = ({ db, tx, NET_FETCH }: Deps) => {
  // ai capability: an app asks, the host calls the provider (key stays on the VM).
  // Enforce the app's grant + daily call cap; never return a key.
  const handleAiAsk = async (body: any) => {
    const row = body.app_id ? db.latestVersion(body.app_id) : null;
    const caps = rowCaps(row);
    if (!caps.ai) return { ok: false, error: tx("err.cap.ai") };
    const day = new Date().toISOString().slice(0, 10);
    const cap = caps.ai.daily_cap || 50;
    if (db.aiUsageToday(body.app_id, day) >= cap) return fail("over_quota", tx("err.cap.daily", { cap }));
    const r = await aiAsk({ tier: caps.ai.tier || "fast", prompt: body.prompt });
    if (r.ok) db.aiBump(body.app_id, day);
    return r;
  };

  // Host-mediated HTTP GET. Caps + allowlist + daily cap are enforced here; the
  // key (if any) stays on the VM (net.mjs). The app never touches the network.
  const handleNetGet = async (body: any) => {
    const row = body.app_id ? db.latestVersion(body.app_id) : null;
    const caps = rowCaps(row);
    if (!caps.net) return { ok: false, error: tx("err.cap.net") };
    const day = new Date().toISOString().slice(0, 10);
    const cap = caps.net.daily_cap || 1000;
    if (db.netUsageToday(body.app_id, day) >= cap) return fail("over_quota", tx("err.cap.daily", { cap }));
    const r = await netGet({ url: body.url, hosts: caps.net.hosts || [], open: !!caps.net.open, fetchImpl: NET_FETCH });
    if (r.ok) db.netBump(body.app_id, day);
    return r;
  };
  // Write (POST/PUT/PATCH/DELETE) to an approved host — same net capability, allowlist, cap + vault key.
  const handleNetPost = async (body: any) => {
    const row = body.app_id ? db.latestVersion(body.app_id) : null;
    const caps = rowCaps(row);
    if (!caps.net) return { ok: false, error: tx("err.cap.net") };
    if (!caps.net.write) return { ok: false, error: tx("err.cap.netWrite") };
    if (body.unattended && !caps.net.background_write) return { ok: false, error: tx("err.cap.netBackground") };
    const day = new Date().toISOString().slice(0, 10);
    const cap = caps.net.daily_cap || 1000;
    if (db.netUsageToday(body.app_id, day) >= cap) return fail("over_quota", tx("err.cap.daily", { cap }));
    const r = await netPost({
      url: body.url,
      hosts: caps.net.hosts || [],
      open: !!caps.net.open,
      body: body.body,
      contentType: body.content_type,
      method: body.method,
      fetchImpl: NET_FETCH,
    });
    if (r.ok) db.netBump(body.app_id, day);
    return r;
  };

  // What an app sends with net::request: a method, its own headers and a body. Reading (GET) needs the net
  // grant; anything that WRITES needs `write = true` on it, which the owner approved separately — an app that
  // was only allowed to read a host cannot start sending to it.
  const handleNetRequest = async (body: any) => {
    const row = body.app_id ? db.latestVersion(body.app_id) : null;
    const caps = rowCaps(row);
    if (!caps.net) return { ok: false, error: tx("err.cap.net") };
    const req = parseAppRequest(body.req);
    if ("error" in req) return { ok: false, error: req.error };
    if (req.method !== "GET" && !caps.net.write) return { ok: false, error: tx("err.cap.netWrite") };
    // A run nobody is watching (a scheduled wake) may read, but sends only with its own owner-approved grant:
    // a booking app woken every hour must not book on its own (the prompt asked it not to; nothing enforced it).
    if (req.method !== "GET" && body.unattended && !caps.net.background_write) return { ok: false, error: tx("err.cap.netBackground") };
    const day = new Date().toISOString().slice(0, 10);
    const cap = caps.net.daily_cap || 1000;
    if (db.netUsageToday(body.app_id, day) >= cap) return fail("over_quota", tx("err.cap.daily", { cap }));
    // (net.mjs is untyped JavaScript: its options are inferred as all-required.)
    const r = await (netRequest as any)({
      method: req.method,
      url: req.url,
      headers: req.headers,
      body: req.body,
      hosts: caps.net.hosts || [],
      open: !!caps.net.open,
      fetchImpl: NET_FETCH,
    });
    if (r.ok) db.netBump(body.app_id, day);
    return r;
  };

  // Host-mediated blob storage on R2. The app's id (from the signed registry row)
  // picks its private namespace apps/<folder>/ (lib/app-storage.ts); shared grants come from the manifest.
  // Caps + daily cap are enforced here; the app never touches R2 (file.mjs).
  const handleFileOp = async (op: any, body: any) => {
    const row = body.app_id ? db.latestVersion(body.app_id) : null;
    const caps = rowCaps(row);
    const folder = storageFor(db, body);
    if (!caps.files || !folder) return { ok: false, error: tx("err.cap.files") };
    const day = new Date().toISOString().slice(0, 10);
    const cap = caps.files.daily_cap || 1000;
    if (db.fileUsageToday(body.app_id, day) >= cap) return fail("over_quota", tx("err.cap.daily", { cap }));
    const r = await fileOp(op, {
      folder,
      key: body.key,
      content: body.content,
      prefix: body.prefix,
      shared: caps.files.shared || { read: [], write: [] },
    });
    if (r.ok) db.fileBump(body.app_id, day);
    return r;
  };
  return { handleAiAsk, handleNetGet, handleNetPost, handleNetRequest, handleFileOp };
};
