// Host side of the `net` capability: the orchestrator makes the HTTP request on the app's/service's
// behalf. The caller NEVER touches the network. Rules (same for GET and write methods):
//  - https only;
//  - the URL host must be in the owner-approved allowlist ([capabilities.net] hosts=[...]); a host
//    matches itself or any subdomain;
//  - an optional per-host API key is read from the VM vault and injected as a Bearer header — it
//    never appears in the caller's request or response;
//  - request body (POST/PUT/PATCH) and response are size-capped; the request is time-bounded.
//  - bodies are TEXT by default. A caller that moves bytes (a service uploading audio) sends
//    `bodyBase64` and/or asks for `binaryResponse` (→ `body_base64`); a caller with a bigger budget
//    (the service net socket) passes `limits`. A cut-off response is flagged `truncated`, never silent.
// GET reads; POST/PUT/PATCH/DELETE write to an approved host (e.g. submit to an API, hit a webhook).
// The key stays on the VM (mirrors ai.mjs). `fetchImpl` is injectable for tests.
// WEBSOCKET (`wsExchange`): some providers only speak wss. Same rules (wss only, public host, its own
// owner-approved allowlist, vault key injected), but as ONE bounded exchange — connect, send the
// caller's frames, collect the replies until a stop marker / remote close / limit — never an open pipe.
import { messageOf } from "../lib/request-failure.ts";
import { readVaultSecret } from "../security/vault.ts";
import { lookup as dnsLookup } from "node:dns";
import { request as httpsRequest } from "node:https";
import { brotliDecompressSync, gunzipSync, inflateSync } from "node:zlib";
import { paths } from "../config/paths.ts";
import { readFileSync, existsSync } from "node:fs";
import { join } from "node:path";
import { homedir } from "node:os";

const CFG = paths.keyDir();
const BODY_MAX = 262144; // 256 KiB response cap
const REQ_MAX = 262144; // 256 KiB request-body cap
const TIMEOUT_MS = 10000;
const WRITE_METHODS = new Set(["POST", "PUT", "PATCH", "DELETE"]);

/** Read a per-host key from the local vault — never leaves this process. */
const loadSecret = (name) => readVaultSecret(name) || null;

const hostAllowed = (host, allow) => allow.some((h) => host === h || host.endsWith("." + h));

// SSRF guard — every address a request goes to must be PUBLIC: never this machine, the local network, the
// owner's tailnet (100.64.0.0/10), cloud metadata, or a reserved range. Three places, so that none can be
// stepped around:
//   isPublicHost      the host name or literal address in the URL;
//   safeLookup        every address the name RESOLVES to, at connect time — and the connection goes to the
//                     address that was checked, so a name that answers "public" once and "private" the next
//                     time (DNS rebinding) gains nothing;
//   request()         every redirect hop, re-checked like the first URL (it used to follow redirects blindly).

const v4num = (ip) => ip.split(".").reduce((n, x) => n * 256 + Number(x), 0);
const V4_BLOCKED = [
  ["0.0.0.0", 8], // this network
  ["10.0.0.0", 8], // private
  ["100.64.0.0", 10], // carrier-grade NAT — and Tailscale's tailnet
  ["127.0.0.0", 8], // loopback
  ["169.254.0.0", 16], // link-local, cloud metadata
  ["172.16.0.0", 12], // private
  ["192.0.0.0", 24], // IETF protocol assignments
  ["192.0.2.0", 24], // documentation
  ["192.88.99.0", 24], // 6to4 relay
  ["192.168.0.0", 16], // private
  ["198.18.0.0", 15], // benchmarking
  ["198.51.100.0", 24], // documentation
  ["203.0.113.0", 24], // documentation
  ["224.0.0.0", 4], // multicast
  ["240.0.0.0", 4], // reserved, broadcast
].map(([base, bits]) => [v4num(base), bits]);
const v4Public = (ip) => {
  const n = v4num(ip);
  return !V4_BLOCKED.some(([base, bits]) => Math.floor(n / 2 ** (32 - bits)) === Math.floor(base / 2 ** (32 - bits)));
};
/** Expand an IPv6 address to its eight 16-bit groups (an embedded IPv4 tail included), or null. */
const v6groups = (ip) => {
  let s = ip.toLowerCase().split("%")[0];
  const tail = s.match(/(\d{1,3}(?:\.\d{1,3}){3})$/);
  if (tail) {
    const n = v4num(tail[1]);
    s = s.slice(0, -tail[1].length) + `${(n >>> 16).toString(16)}:${(n & 0xffff).toString(16)}`;
  }
  const [head, rest] = s.includes("::") ? s.split("::") : [s, null];
  const h = head ? head.split(":") : [];
  const r = rest ? rest.split(":") : [];
  if (rest === null && h.length !== 8) return null;
  const fill = rest === null ? [] : Array(8 - h.length - r.length).fill("0");
  const g = [...h, ...fill, ...r].map((x) => parseInt(x || "0", 16));
  return g.length === 8 && g.every((x) => Number.isInteger(x) && x >= 0 && x <= 0xffff) ? g : null;
};
const v6Public = (ip) => {
  const g = v6groups(ip);
  if (!g) return false;
  if (g.every((x) => x === 0)) return false; // ::
  if (g.slice(0, 7).every((x) => x === 0) && g[7] === 1) return false; // ::1
  const asV4 = (hi, lo) => `${hi >>> 8}.${hi & 255}.${lo >>> 8}.${lo & 255}`;
  if (g.slice(0, 5).every((x) => x === 0) && g[5] === 0xffff) return v4Public(asV4(g[6], g[7])); // ::ffff:a.b.c.d
  if (g.slice(0, 6).every((x) => x === 0)) return v4Public(asV4(g[6], g[7])); // ::a.b.c.d
  if (g[0] === 0x64 && g[1] === 0xff9b) return v4Public(asV4(g[6], g[7])); // NAT64
  if (g[0] === 0x2002) return v4Public(asV4(g[1], g[2])); // 6to4
  if ((g[0] & 0xfe00) === 0xfc00) return false; // unique local (fc00::/7)
  if ((g[0] & 0xffc0) === 0xfe80) return false; // link-local
  if ((g[0] & 0xff00) === 0xff00) return false; // multicast
  if (g[0] === 0x2001 && g[1] === 0x0db8) return false; // documentation
  return true;
};
/** Is this a public IP address (v4 or v6)? A name is not an address: false. */
export const isPublicAddress = (ip) => {
  const s = String(ip || "").replace(/^\[|\]$/g, "");
  if (/^\d{1,3}(?:\.\d{1,3}){3}$/.test(s)) return s.split(".").every((x) => Number(x) <= 255) && v4Public(s);
  if (s.includes(":")) return v6Public(s);
  return false;
};

/** The host part of a URL: may a request go there? A literal address must be public; a name must not be a
 *  local one (its addresses are checked when it is resolved — safeLookup). */
export const isPublicHost = (host) => {
  const h = String(host || "")
    .toLowerCase()
    .replace(/^\[|\]$/g, "")
    .replace(/\.$/, "");
  if (!h || h === "localhost" || h.endsWith(".localhost") || h.endsWith(".local") || h.endsWith(".internal")) return false;
  if (/^[\d.]+$/.test(h) || h.includes(":")) return isPublicAddress(h);
  return true;
};

/**
 * A `lookup` for net/tls connections: resolves the name, refuses if ANY of its addresses is not public, and hands
 * the checked addresses to the connection (which then connects to one of them — no second resolution).
 * @param {(host: string, opts: object, cb: Function) => void} [resolver] dns.lookup, replaceable in tests
 */
export const safeLookup =
  (resolver = dnsLookup) =>
  (hostname, options, cb) => {
    const opts = typeof options === "function" ? {} : options || {};
    const done = typeof options === "function" ? options : cb;
    resolver(hostname, { ...opts, all: true, verbatim: true }, (err, addrs) => {
      if (err) return done(err);
      const list = (Array.isArray(addrs) ? addrs : [{ address: addrs, family: 4 }]).filter((a) => a && a.address);
      const bad = list.find((a) => !isPublicAddress(a.address));
      if (!list.length || bad)
        return done(Object.assign(new Error(`host not allowed: ${hostname} resolves to a private address`), { code: "EPRIVATE" }));
      if (opts.all) return done(null, list);
      done(null, list[0].address, list[0].family);
    });
  };

const ENCODED = /^(gzip|x-gzip|deflate|br)$/i;
/**
 * fetch-like GET/POST over https whose connection goes only to a checked public address (safeLookup). No
 * redirects: request() follows them itself, checking each hop. Returns {status, headers, text(), arrayBuffer()}.
 */
export const pinnedFetch = (
  url,
  { method = "GET", headers = {}, body, signal, maxBytes = 8 * BODY_MAX, requestImpl = httpsRequest } = {},
) =>
  new Promise((resolveP, rejectP) => {
    const req = requestImpl(
      url,
      { method, headers: { "accept-encoding": "gzip, deflate, br", ...headers }, lookup: safeLookup(), signal },
      (res) => {
        const parts = [];
        let n = 0;
        res.on("data", (d) => {
          n += d.length;
          if (n > maxBytes) {
            res.destroy();
            return rejectP(new Error(`response too large (> ${maxBytes} bytes)`));
          }
          parts.push(d);
        });
        res.on("error", rejectP);
        res.on("end", () => {
          let buf = Buffer.concat(parts);
          const enc = String(res.headers["content-encoding"] || "").trim();
          try {
            if (ENCODED.test(enc)) {
              const opt = { maxOutputLength: maxBytes };
              buf = /br/i.test(enc) ? brotliDecompressSync(buf, opt) : /deflate/i.test(enc) ? inflateSync(buf, opt) : gunzipSync(buf, opt);
            }
          } catch (e) {
            return rejectP(new Error(`could not decode the response (${enc}): ${String((e && e.message) || e).slice(0, 80)}`));
          }
          resolveP({
            status: res.statusCode,
            headers: { get: (k) => res.headers[String(k).toLowerCase()] ?? null },
            text: async () => buf.toString("utf8"),
            arrayBuffer: async () => buf.buffer.slice(buf.byteOffset, buf.byteOffset + buf.length),
          });
        });
      },
    );
    req.on("error", rejectP);
    // The body in ONE call: Node then sends a Content-Length. write() followed by end() sent every POST chunked,
    // with no length, from 2026-12-13 on — and a service that wants a length answers 411 or drops the body.
    if (body != null) req.end(body);
    else req.end();
  });

const MAX_REDIRECTS = 5;

// Response headers an app may read: what the body alone does not say (its type, the next page, how long to
// wait, whether it changed). A fixed list of names, looked up one by one — never a cookie, never anything that
// authenticates, never a header the app did not need. Until 2026-12-14 an app saw only the status and the body,
// so an API that pages through `Link` gave it the first page only.
export const APP_RESPONSE_HEADERS = [
  "content-type",
  // not content-length: it counts the bytes before decompression, not the body the app gets
  "content-language",
  "etag",
  "last-modified",
  "cache-control",
  "expires",
  "date",
  "link",
  "retry-after",
  "x-ratelimit-limit",
  "x-ratelimit-remaining",
  "x-ratelimit-reset",
  "x-ratelimit-used",
  "x-rate-limit-limit",
  "x-rate-limit-remaining",
  "x-rate-limit-reset",
  "ratelimit-limit",
  "ratelimit-remaining",
  "ratelimit-reset",
  "ratelimit-policy",
  "x-total-count",
  "x-total-pages",
  "x-page",
  "x-per-page",
  "x-next-page",
];
/** The response headers an app may read, from any fetch-like response (names lower-cased; absent ones left out). */
export const appHeaders = (res) => {
  const out = {};
  const get = res && res.headers && typeof res.headers.get === "function" ? (k) => res.headers.get(k) : null;
  if (!get) return out;
  for (const k of APP_RESPONSE_HEADERS) {
    const v = get(k);
    if (v != null && v !== "") out[k] = String(Array.isArray(v) ? v.join(", ") : v).slice(0, 2048);
  }
  return out;
};

/**
 * One host-mediated HTTP request against the app's/service's granted allowlist.
 * @param {{method?:string, url:string, hosts?:string[], headers?:Object, body?:any, contentType?:string, fetchImpl?:function}} a
 * @returns {Promise<{ok:boolean, status?:number, body?:string, error?:string}>}
 */
// Auth styles per provider. Most APIs take the key as a Bearer header (vault key `net:<host>`). Some take it as
// a QUERY PARAM instead — map those host -> { param, secret } here. Either way the key stays on the VM and the
// app never sees it (it calls net::get; the OS injects auth). Add a line per new query-param API provider.
const QUERY_PARAM_AUTH = {
  "gnews.io": { param: "apikey", secret: "GNEWS_API_KEY" },
  "newsdata.io": { param: "apikey", secret: "NEWSDATA_API_KEY" },
};
// Providers that take the key in a CUSTOM HEADER (not Bearer). `secrets` = vault names tried in order.
const HEADER_AUTH = {
  "api.elevenlabs.io": { header: "xi-api-key", secrets: ["net:api.elevenlabs.io", "ELEVENLABS_API_KEY"] },
  "api.anthropic.com": { header: "x-api-key", secrets: ["net:api.anthropic.com"] },
};
/** Vault key names that would authenticate `host` (names only) — lets a caller report "no key set". */
export const authSecretNames = (host) => {
  const h = String(host || "").toLowerCase();
  if (QUERY_PARAM_AUTH[h]) return [QUERY_PARAM_AUTH[h].secret];
  if (HEADER_AUTH[h]) return HEADER_AUTH[h].secrets;
  return [`net:${h}`];
};
export const hasAuthSecret = (host) => authSecretNames(host).some((n) => !!loadSecret(n));
/** The vault names of each known provider's key that mean the same key: the first one set is used. */
export const providerKeySpellings = () => Object.values(HEADER_AUTH).map((a) => a.secrets);
/** Vault key name for a KNOWN key-requiring provider host, else null. */
export const providerKeyName = (host) => {
  const h = String(host || "").toLowerCase();
  return QUERY_PARAM_AUTH[h] || HEADER_AUTH[h] ? authSecretNames(h)[0] : null;
};
/** Of `hosts`, the KNOWN key-requiring providers with no key in the vault → [{host, secret}] (names only). */
export const missingProviderKeys = (hosts = []) =>
  hosts
    .map((h) => String(h).toLowerCase())
    .filter((h) => (QUERY_PARAM_AUTH[h] || HEADER_AUTH[h]) && !hasAuthSecret(h))
    .map((h) => ({ host: h, secret: authSecretNames(h)[0] }));

/** Add the host's vault key to an outgoing request (query param / provider header / Bearer). The key
 *  is optional, read from the vault only, and never returned to the caller. Mutates `u` / `headers`. */
const injectAuth = (u, headers) => {
  const qp = QUERY_PARAM_AUTH[u.hostname];
  const ha = HEADER_AUTH[u.hostname];
  if (qp) {
    const k = loadSecret(qp.secret);
    if (k && !u.searchParams.has(qp.param)) u.searchParams.set(qp.param, k);
  } else if (ha) {
    const k = ha.secrets.map(loadSecret).find(Boolean);
    if (k) headers[ha.header] = k;
  } else {
    const key = loadSecret(`net:${u.hostname}`);
    if (key) headers["authorization"] = `Bearer ${key}`;
  }
};

// Headers a caller may never set: hop and framing headers belong to the host, auth comes from the vault
// only, and a cookie has no place on a mediated request.
const OWN_HEADER =
  /^(host|connection|upgrade|content-length|transfer-encoding|te|trailer|authorization|proxy-.*|cookie|set-cookie|sec-.*|origin|referer|user-agent)$/i;

/** Validate caller-supplied request headers → {headers} (names lower-cased) or {error}. */
export const callerHeaders = (raw, host, { own = OWN_HEADER, lower = true } = {}) => {
  const out = {};
  if (raw == null) return { headers: out };
  if (typeof raw !== "object" || Array.isArray(raw)) return { error: "headers must be an object" };
  const names = Object.keys(raw);
  if (names.length > 32) return { error: "too many headers" };
  const provider = HEADER_AUTH[host]?.header;
  for (const n of names) {
    const v = raw[n];
    if (!/^[A-Za-z0-9!#$%&'*+.^_`|~-]{1,64}$/.test(n)) return { error: `bad header name: ${String(n).slice(0, 40)}` };
    if (own.test(n) || (provider && n.toLowerCase() === provider)) return { error: `header not allowed: ${n}` };
    if (typeof v !== "string" || v.length > 4096 || /[\r\n\0]/.test(v)) return { error: `bad header value: ${n}` };
    out[lower ? n.toLowerCase() : n] = v;
  }
  return { headers: out };
};

/**
 * What an APP sends through `net::request` (contracts/wit/world.wit): a JSON object
 * {method?, url, headers?, body?}. Returned normalised, or {error}. The headers are checked again where
 * the request is made (`request` below); this only settles the shape.
 * @param {unknown} reqJson
 * @returns {{method:string, url:string, headers:Object|undefined, body:string|undefined}|{error:string}}
 */
export const parseAppRequest = (reqJson) => {
  let r;
  try {
    r = typeof reqJson === "string" ? JSON.parse(reqJson) : reqJson;
  } catch {
    return { error: "the request is not valid JSON" };
  }
  if (!r || typeof r !== "object" || Array.isArray(r)) return { error: "the request must be a JSON object" };
  const method = String(r.method || "GET").toUpperCase();
  if (method !== "GET" && !WRITE_METHODS.has(method)) return { error: `method not allowed: ${method.slice(0, 20)}` };
  if (typeof r.url !== "string" || !r.url || r.url.length > 2048) return { error: "url must be a string of at most 2048 characters" };
  if (r.body != null && typeof r.body !== "string") return { error: "body must be a string (serialise JSON yourself)" };
  if (method === "GET" && r.body) return { error: "a GET carries no body" };
  return { method, url: r.url, headers: r.headers ?? undefined, body: r.body ?? undefined };
};

export const request = async ({
  method = "GET",
  url,
  hosts = [],
  headers: extraHeaders,
  body,
  bodyBase64,
  binaryResponse = false,
  contentType,
  fetchImpl = pinnedFetch,
  open = false,
  limits = {},
}) => {
  const reqMax = Number(limits.req) || REQ_MAX,
    resMax = Number(limits.res) || BODY_MAX,
    timeoutMs = Number(limits.timeoutMs) || TIMEOUT_MS;
  const m = String(method || "GET").toUpperCase();
  if (m !== "GET" && !WRITE_METHODS.has(m)) return { ok: false, error: `method not allowed: ${m}` };
  let u;
  try {
    u = new URL(String(url));
  } catch {
    return { ok: false, error: "bad url" };
  }
  if (u.protocol !== "https:") return { ok: false, error: "only https is allowed" };
  // SSRF guard first (applies even with open=true). Then: open apps reach any PUBLIC host; others only their
  // owner-approved allowlist.
  if (!isPublicHost(u.hostname)) return { ok: false, error: `host not allowed (private/localhost): ${u.hostname}` };
  if (!open && !hostAllowed(u.hostname, hosts)) return { ok: false, error: `host not in allowlist: ${u.hostname}` };

  // The caller's own headers (an API version, an Accept, an idempotency key): checked, then the vault key on
  // top — a caller can neither set nor displace the authentication. Built per hop: a redirect to another host
  // gets THAT host's key (if any), never the first host's.
  const ch = callerHeaders(extraHeaders, u.hostname);
  if (ch.error) return { ok: false, error: ch.error };
  const callerType = ch.headers["content-type"];
  delete ch.headers["content-type"];
  const headersFor = (target) => {
    const h = { "user-agent": "pai-os/0.1", accept: "application/json, text/*;q=0.9, */*;q=0.1", ...ch.headers };
    injectAuth(target, h);
    return h;
  };
  const headers = {};

  let payload;
  if (WRITE_METHODS.has(m) && typeof bodyBase64 === "string") {
    if (!/^[A-Za-z0-9+/]*={0,2}$/.test(bodyBase64)) return { ok: false, error: "body_base64 is not valid base64" };
    payload = Buffer.from(bodyBase64, "base64"); // exact bytes (audio/images) — a string body can't carry them
    if (payload.length > reqMax) return { ok: false, error: `request body too large (> ${reqMax} bytes)` };
    headers["content-type"] = contentType || callerType || "application/octet-stream";
  } else if (WRITE_METHODS.has(m) && body != null) {
    payload = typeof body === "string" ? body : JSON.stringify(body);
    if (payload.length > reqMax) return { ok: false, error: `request body too large (> ${reqMax} bytes)` };
    headers["content-type"] = contentType || callerType || "application/json";
  }

  try {
    const signal = AbortSignal.timeout(timeoutMs);
    let target = u,
      method = m,
      sendBody = payload,
      r = null;
    for (let hop = 0; ; hop++) {
      // The key first: a provider that takes it as a query parameter (newsdata, gnews) gets it written INTO
      // the URL by headersFor — reading the URL before that sent every such request without its key.
      const hopHeaders = headersFor(target);
      r = await fetchImpl(target.toString(), {
        method,
        headers: { ...hopHeaders, ...(sendBody != null ? { "content-type": headers["content-type"] } : {}) },
        body: sendBody,
        redirect: "manual",
        signal,
      });
      const loc = r.status >= 300 && r.status < 400 && r.headers && typeof r.headers.get === "function" ? r.headers.get("location") : null;
      if (!loc) break;
      if (hop >= MAX_REDIRECTS) return { ok: false, error: `too many redirects (> ${MAX_REDIRECTS})` };
      // Every hop is checked like the first URL: https, a public host, in the allowlist.
      let next;
      try {
        next = new URL(loc, target);
      } catch {
        return { ok: false, error: "bad redirect location" };
      }
      if (next.protocol !== "https:") return { ok: false, error: "redirect to a non-https url refused" };
      if (!isPublicHost(next.hostname))
        return { ok: false, error: `redirect to a host that is not allowed (private/localhost): ${next.hostname}` };
      if (!open && !hostAllowed(next.hostname, hosts))
        return { ok: false, error: `redirect to a host not in the allowlist: ${next.hostname}` };
      // 303, and 301/302 after a write, become a GET without a body (what browsers do); 307/308 keep both.
      if (r.status === 303 || ((r.status === 301 || r.status === 302) && method !== "GET")) {
        method = "GET";
        sendBody = undefined;
      }
      target = next;
    }
    if (binaryResponse && typeof r.arrayBuffer === "function") {
      const buf = Buffer.from(await r.arrayBuffer());
      const cut = buf.length > resMax;
      return {
        ok: true,
        status: r.status,
        body_base64: (cut ? buf.subarray(0, resMax) : buf).toString("base64"),
        bytes: buf.length,
        headers: appHeaders(r),
        ...(cut ? { truncated: true } : {}),
      };
    }
    const full = await r.text();
    const cut = full.length > resMax;
    return {
      ok: true,
      status: r.status,
      headers: appHeaders(r),
      body: cut ? full.slice(0, resMax) : full,
      ...(cut ? { truncated: true } : {}),
    };
  } catch (e) {
    return { ok: false, error: String((e && e.message) || e) };
  }
};

/** GET a URL (read). `hosts` = the granted allowlist. */
export const get = (opts) => request({ ...opts, method: "GET" });

/** Write to an approved host (POST default; PUT/PATCH/DELETE via opts.method). `body` is a string or
 *  a JSON-serialisable value; `contentType` defaults to application/json. */
export const post = (opts) =>
  request({ ...opts, method: WRITE_METHODS.has(String(opts.method || "").toUpperCase()) ? opts.method : "POST" });

// ── WebSocket exchange ──────────────────────────────────────────────────────────────────────────
const WS_TIMEOUT_MS = 60000;
const WS_SEND_MAX = 1 << 20; // 1 MiB of frames out
const WS_RECV_MAX = 8 << 20; // 8 MiB of frames back
const WS_MAX_FRAMES = 50000;
// Handshake headers from the caller (a service) go through the same check as request headers, with the
// handshake's own list: a provider that only speaks to "a browser" needs Origin and User-Agent set.
const WS_OWN_HEADER = /^(host|connection|upgrade|content-length|transfer-encoding|te|trailer|authorization|proxy-.*|sec-websocket-.*)$/i;
const wsHeaders = (raw, host) => callerHeaders(raw, host, { own: WS_OWN_HEADER, lower: false });

/**
 * One bounded WebSocket exchange with an approved host: connect, send `send` in order, collect what
 * comes back, stop at the first TEXT frame containing `until` (if given), the remote close, the time
 * limit or the size limit. Frames are `{text}` or `{base64}` both ways.
 * @param {{url:string, hosts?:string[], headers?:Object, protocols?:string[], send?:Array<{text?:string, base64?:string}>, until?:string, limits?:{req?:number,res?:number,timeoutMs?:number}, wsOpen?:function}} a
 * @returns {Promise<{ok:boolean, frames?:Array, bytes?:number, ended?:"until"|"close"|"timeout"|"limit", close_code?:number, truncated?:boolean, error?:string}>}
 */
export const wsExchange = async (opts) => {
  // The real WebSocket resolves the name itself, so its addresses are checked first (a name that resolves to a
  // private address is refused). A fake socket (tests) connects nowhere: nothing to resolve.
  if (!opts.wsOpen) {
    let host = "";
    try {
      host = new URL(String(opts.url)).hostname;
    } catch {
      /* the exchange below reports the bad url */
    }
    if (host && !/^[\d.]+$/.test(host) && !host.includes(":")) {
      const err = await new Promise((done) => safeLookup()(host, {}, (e) => done(e)));
      if (err) return { ok: false, error: String(err.message || err) };
    }
  }
  return wsExchangeOnce(opts);
};

const wsExchangeOnce = ({ url, hosts = [], headers, protocols, send = [], until, limits = {}, wsOpen = (u, o) => new WebSocket(u, o) }) =>
  new Promise((resolve) => {
    const sendMax = Number(limits.req) || WS_SEND_MAX,
      recvMax = Number(limits.res) || WS_RECV_MAX,
      timeoutMs = Number(limits.timeoutMs) || WS_TIMEOUT_MS;
    const fail = (error) => resolve({ ok: false, error });
    let u;
    try {
      u = new URL(String(url));
    } catch {
      return fail("bad url");
    }
    if (u.protocol !== "wss:") return fail("only wss is allowed");
    if (!isPublicHost(u.hostname)) return fail(`host not allowed (private/localhost): ${u.hostname}`);
    if (!hostAllowed(u.hostname, hosts)) return fail(`host not in websocket allowlist: ${u.hostname}`);
    const h = wsHeaders(headers, u.hostname);
    if (h.error) return fail(h.error);
    if (until != null && (typeof until !== "string" || !until || until.length > 256)) return fail("until must be a short non-empty string");
    if (!Array.isArray(send) || send.length > 1000) return fail("send must be a list of frames");
    const out = [];
    let outBytes = 0;
    for (const f of send) {
      const isText = f && typeof f.text === "string",
        isBin = f && typeof f.base64 === "string";
      if (isText === isBin) return fail("each frame needs exactly one of text / base64");
      if (isBin && !/^[A-Za-z0-9+/]*={0,2}$/.test(f.base64)) return fail("frame base64 is not valid base64");
      const data = isText ? f.text : Buffer.from(f.base64, "base64");
      outBytes += isText ? Buffer.byteLength(data) : data.length;
      out.push(data);
    }
    if (outBytes > sendMax) return fail(`frames too large (> ${sendMax} bytes)`);
    const protos = Array.isArray(protocols)
      ? protocols.filter((p) => typeof p === "string" && /^[A-Za-z0-9._-]{1,64}$/.test(p)).slice(0, 8)
      : [];
    const hdrs = { ...h.headers };
    injectAuth(u, hdrs);

    let ws;
    try {
      ws = wsOpen(u.toString(), { headers: hdrs, ...(protos.length ? { protocols: protos } : {}) });
    } catch (e) {
      return fail(messageOf(e)); // (a refused header is quoted with the key in it)
    }
    try {
      ws.binaryType = "arraybuffer";
    } catch {
      /* a fake may not care */
    }
    const frames = [];
    let bytes = 0,
      opened = false,
      done = false,
      problem = "";
    const finish = (ended, extra = {}) => {
      if (done) return;
      done = true;
      clearTimeout(timer);
      try {
        ws.close();
      } catch {
        /* already closed */
      }
      if (!opened)
        return fail(problem || (ended === "timeout" ? "websocket connect timed out" : "websocket connect failed (handshake refused)"));
      resolve({ ok: true, frames, bytes, ended, ...(ended === "limit" || ended === "timeout" ? { truncated: true } : {}), ...extra });
    };
    const timer = setTimeout(() => finish("timeout"), timeoutMs);
    ws.addEventListener("open", () => {
      opened = true;
      try {
        for (const d of out) ws.send(d);
      } catch (e) {
        problem = String((e && e.message) || e);
        finish("close");
      }
    });
    ws.addEventListener("message", (ev) => {
      if (done) return;
      const text = typeof ev.data === "string";
      const buf = text ? null : Buffer.from(ev.data);
      const n = text ? Buffer.byteLength(ev.data) : buf.length;
      if (bytes + n > recvMax || frames.length >= WS_MAX_FRAMES) return finish("limit");
      bytes += n;
      frames.push(text ? { text: ev.data } : { base64: buf.toString("base64") });
      if (text && until && ev.data.includes(until)) finish("until");
    });
    ws.addEventListener("error", (ev) => {
      problem = String((ev && (ev.message || ev.error?.message)) || "") || problem;
    });
    ws.addEventListener("close", (ev) => finish("close", { close_code: Number(ev && ev.code) || 0 }));
  });
