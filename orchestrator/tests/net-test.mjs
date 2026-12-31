// Tests for the net capability (GET + the new POST/write path). A mock fetch records the call so we
// assert method/body/headers + the safety gates (https-only, allowlist, caps) WITHOUT real network.
// Run: node orchestrator/tests/net-test.mjs
import "./test-env.mjs"; // FIRST: throwaway folders + the write guard
import { mkdtempSync, writeFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

// Point the vault at a temp dir BEFORE importing net.mjs (CFG is captured at import).
const vault = mkdtempSync(join(tmpdir(), "pai-net-vault-"));
process.env.PAI_KEY_DIR = vault;
writeFileSync(
  join(vault, "secrets.json"),
  JSON.stringify({
    "net:api.example.com": "SECRET_KEY",
    "net:api.elevenlabs.io": "XI_KEY",
    NEWSDATA_API_KEY: "ND_KEY",
    "net:torn.example.com": "TORN-SECRET\nPART",
  }),
);
const { get, post, request, wsExchange } = await import("../integrations/net.mjs");

const results = [];
const check = (n, c, x = "") => {
  results.push(!!c);
  console.log(`${c ? "ok  " : "FAIL"}  ${n}${x ? "  — " + x : ""}`);
};

let calls = [];
const mockFetch = async (url, opts) => {
  calls.push({ url, opts });
  return { status: 200, text: async () => "RESP_BODY" };
};
const reset = () => (calls = []);

let r;
try {
  const HOSTS = ["api.example.com"];

  // A provider that takes its key as a query parameter: the key must be IN the URL that is sent. The redirect
  // rewrite (S24) read the URL before the key was added, and every newsdata call went out without it.
  reset();
  r = await get({ url: "https://newsdata.io/api/1/latest?q=tech", hosts: ["newsdata.io"], fetchImpl: mockFetch });
  check(
    "a query-parameter key is in the URL that is sent",
    r.ok && new URL(calls[0]?.url).searchParams.get("apikey") === "ND_KEY" && new URL(calls[0]?.url).searchParams.get("q") === "tech",
    calls[0]?.url?.replace(/apikey=[^&]*/, "apikey=…"),
  );
  check("…and never in a header", !Object.values(calls[0]?.opts.headers || {}).includes("ND_KEY"));

  // The app reads the response headers that matter (type, paging, rate limits), and never a cookie.
  {
    const withHeaders = async (url, opts) => {
      calls.push({ url, opts });
      const h = {
        "content-type": "application/json",
        link: '<https://api.example.com/x?page=2>; rel="next"',
        "x-ratelimit-remaining": "42",
        "set-cookie": "session=secret",
        "x-internal-secret": "no",
      };
      return { status: 200, headers: { get: (k) => h[k] ?? null }, text: async () => "[]" };
    };
    reset();
    const rh = await get({ url: "https://api.example.com/x", hosts: ["api.example.com"], fetchImpl: withHeaders });
    check(
      "an app gets the useful response headers (type, next page, rate limit)",
      rh.ok &&
        rh.headers["content-type"] === "application/json" &&
        /rel="next"/.test(rh.headers.link) &&
        rh.headers["x-ratelimit-remaining"] === "42",
      JSON.stringify(rh.headers),
    );
    check("…and never a cookie or an unlisted header", !("set-cookie" in rh.headers) && !("x-internal-secret" in rh.headers));
  }

  // A request body goes out in one piece, so that it carries a Content-Length (not chunked).
  {
    const { pinnedFetch } = await import("../integrations/net.mjs");
    const seen = { write: 0, end: [] };
    const fakeRequest = (_url, _opts, _onRes) => ({
      on: () => {},
      write: () => seen.write++,
      end: (b) => seen.end.push(b),
    });
    pinnedFetch("https://api.example.com/x", { method: "POST", body: '{"a":1}', requestImpl: fakeRequest }).catch(() => {});
    check("a request body is sent in one piece (Content-Length, not chunked)", seen.write === 0 && seen.end[0] === '{"a":1}');
    pinnedFetch("https://api.example.com/x", { requestImpl: fakeRequest }).catch(() => {});
    check("a request with no body ends with none", seen.end.length === 2 && seen.end[1] === undefined);
  }

  // GET
  reset();
  r = await get({ url: "https://api.example.com/x", hosts: HOSTS, fetchImpl: mockFetch });
  check("GET allowed → ok + body", r.ok && r.status === 200 && r.body === "RESP_BODY");
  check("GET used method GET", calls[0]?.opts.method === "GET");

  // Safety gates (fetch must NOT be called)
  reset();
  r = await get({ url: "http://api.example.com/x", hosts: HOSTS, fetchImpl: mockFetch });
  check("non-https rejected, fetch not called", !r.ok && /https/.test(r.error) && calls.length === 0);
  reset();
  r = await post({ url: "https://evil.com/x", hosts: HOSTS, body: { a: 1 }, fetchImpl: mockFetch });
  check("host not in allowlist rejected", !r.ok && /allowlist/.test(r.error) && calls.length === 0);
  reset();
  r = await get({ url: "https://sub.api.example.com/x", hosts: HOSTS, fetchImpl: mockFetch });
  check("subdomain of allowed host → ok", r.ok);

  // POST
  reset();
  r = await post({ url: "https://api.example.com/create", hosts: HOSTS, body: { name: "An" }, fetchImpl: mockFetch });
  check("POST allowed → ok", r.ok);
  check("POST used method POST", calls[0]?.opts.method === "POST");
  check("POST serialized JSON body", calls[0]?.opts.body === '{"name":"An"}');
  check("POST set content-type", calls[0]?.opts.headers["content-type"] === "application/json");
  check("POST injected vault key as Bearer", calls[0]?.opts.headers["authorization"] === "Bearer SECRET_KEY");

  // String body + custom content type
  reset();
  r = await post({
    url: "https://api.example.com/x",
    hosts: HOSTS,
    body: "a=1&b=2",
    contentType: "application/x-www-form-urlencoded",
    fetchImpl: mockFetch,
  });
  check(
    "POST raw string body kept as-is",
    calls[0]?.opts.body === "a=1&b=2" && calls[0]?.opts.headers["content-type"] === "application/x-www-form-urlencoded",
  );

  // Other write methods
  reset();
  r = await post({ url: "https://api.example.com/x", hosts: HOSTS, method: "PUT", body: "{}", fetchImpl: mockFetch });
  check("PUT allowed", r.ok && calls[0]?.opts.method === "PUT");
  reset();
  r = await request({ method: "TRACE", url: "https://api.example.com/x", hosts: HOSTS, fetchImpl: mockFetch });
  check("disallowed method (TRACE) rejected", !r.ok && /method/.test(r.error) && calls.length === 0);

  // Body-size cap
  reset();
  r = await post({ url: "https://api.example.com/x", hosts: HOSTS, body: "x".repeat(300000), fetchImpl: mockFetch });
  check("oversized request body rejected", !r.ok && /too large/.test(r.error) && calls.length === 0);

  // Response cap
  reset();
  const big = async () => ({ status: 200, text: async () => "y".repeat(300000) });
  r = await get({ url: "https://api.example.com/x", hosts: HOSTS, fetchImpl: big });
  check("response capped to 256KiB", r.ok && r.body.length === 262144);
  check("a cut-off response is flagged truncated", r.truncated === true);

  // Header-auth providers (not Bearer)
  reset();
  r = await post({ url: "https://api.elevenlabs.io/v1/x", hosts: ["api.elevenlabs.io"], body: {}, fetchImpl: mockFetch });
  check(
    "header-auth host gets its own header, no Bearer",
    calls[0]?.opts.headers["xi-api-key"] === "XI_KEY" && !calls[0]?.opts.headers["authorization"],
  );

  // Binary request body
  reset();
  const bytes = Buffer.from([0xff, 0xfb, 0x00, 0x80, 0x0d, 0x0a, 0xfe]);
  r = await post({
    url: "https://api.example.com/up",
    hosts: HOSTS,
    method: "PUT",
    bodyBase64: bytes.toString("base64"),
    contentType: "audio/mpeg",
    fetchImpl: mockFetch,
  });
  check(
    "body_base64 sent as the exact bytes",
    r.ok &&
      Buffer.isBuffer(calls[0]?.opts.body) &&
      calls[0].opts.body.equals(bytes) &&
      calls[0].opts.headers["content-type"] === "audio/mpeg",
  );
  reset();
  r = await post({ url: "https://api.example.com/up", hosts: HOSTS, bodyBase64: "not base64!!", fetchImpl: mockFetch });
  check("bad base64 rejected, fetch not called", !r.ok && calls.length === 0);

  // Binary response
  const binFetch = async () => ({
    status: 200,
    arrayBuffer: async () => bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.length),
    text: async () => "x",
  });
  r = await get({ url: "https://api.example.com/a.mp3", hosts: HOSTS, binaryResponse: true, fetchImpl: binFetch });
  check(
    "binaryResponse returns the exact bytes as base64",
    r.ok && Buffer.from(r.body_base64, "base64").equals(bytes) && r.bytes === bytes.length,
  );

  // Per-caller limits (service socket budget)
  reset();
  r = await post({
    url: "https://api.example.com/x",
    hosts: HOSTS,
    body: "x".repeat(300000),
    limits: { req: 1 << 20 },
    fetchImpl: mockFetch,
  });
  check("a larger request limit lets a bigger body through", r.ok && calls.length === 1);
  r = await get({ url: "https://api.example.com/x", hosts: HOSTS, limits: { res: 1 << 20 }, fetchImpl: big });
  check("a larger response limit returns it whole", r.ok && r.body.length === 300000 && !r.truncated);

  // ── WebSocket exchange (fake socket: records the handshake, replays scripted frames) ──
  let opened = [];
  const fakeWs =
    (script, { refuse = false } = {}) =>
    (url, opts) => {
      const on = {},
        sent = [];
      const fire = (t, ev = {}) => (on[t] || []).forEach((f) => f(ev));
      const sock = {
        sent,
        closed: false,
        addEventListener: (t, f) => (on[t] = [...(on[t] || []), f]),
        send: (d) => sent.push(d),
        close: () => {
          sock.closed = true;
        },
      };
      opened.push({ url, opts, sock });
      setTimeout(() => {
        if (refuse) {
          fire("error", { message: "Unexpected server response: 403" });
          return fire("close", { code: 1006 });
        }
        fire("open");
        for (const f of script) {
          if (f === "CLOSE") return fire("close", { code: 1000 });
          fire("message", { data: f });
        }
      }, 0);
      return sock;
    };
  const WS = ["speech.example.com"];
  const audio = Buffer.from([0x00, 0x02, 0xff, 0xfb, 0x90]);
  const ab = audio.buffer.slice(audio.byteOffset, audio.byteOffset + audio.length);

  opened = [];
  r = await wsExchange({
    url: "wss://speech.example.com/v1?t=1",
    hosts: WS,
    headers: { Origin: "chrome-extension://x", "User-Agent": "UA" },
    send: [{ text: "cfg" }, { base64: audio.toString("base64") }],
    until: "Path:turn.end",
    wsOpen: fakeWs(["Path:turn.start", ab, "Path:turn.end", "late"]),
  });
  check(
    "ws: frames come back in order, text and binary",
    r.ok && r.frames.length === 3 && r.frames[0].text === "Path:turn.start" && Buffer.from(r.frames[1].base64, "base64").equals(audio),
  );
  check("ws: stops at the until marker and closes the socket", r.ended === "until" && !r.truncated && opened[0].sock.closed);
  check(
    "ws: caller frames sent in order, binary as bytes",
    opened[0].sock.sent[0] === "cfg" && Buffer.isBuffer(opened[0].sock.sent[1]) && opened[0].sock.sent[1].equals(audio),
  );
  check(
    "ws: caller handshake headers passed through",
    opened[0].opts.headers.Origin === "chrome-extension://x" && opened[0].opts.headers["User-Agent"] === "UA",
  );

  opened = [];
  r = await wsExchange({ url: "wss://speech.example.com/v1", hosts: WS, send: [], until: "END", wsOpen: fakeWs(["a", "CLOSE"]) });
  check(
    "ws: remote close before the marker is reported as close",
    r.ok && r.ended === "close" && r.frames.length === 1 && r.close_code === 1000,
  );

  opened = [];
  r = await wsExchange({ url: "wss://evil.com/v1", hosts: WS, wsOpen: fakeWs([]) });
  check("ws: host outside the ws allowlist refused, no connection", !r.ok && /allowlist/.test(r.error) && opened.length === 0);
  r = await wsExchange({ url: "ws://speech.example.com/v1", hosts: WS, wsOpen: fakeWs([]) });
  check("ws: plain ws:// refused", !r.ok && /wss/.test(r.error) && opened.length === 0);
  r = await wsExchange({ url: "wss://127.0.0.1/v1", hosts: ["127.0.0.1"], wsOpen: fakeWs([]) });
  check("ws: private host refused even if listed", !r.ok && /private/.test(r.error) && opened.length === 0);
  r = await wsExchange({ url: "wss://speech.example.com/v1", hosts: WS, headers: { Authorization: "Bearer x" }, wsOpen: fakeWs([]) });
  check("ws: caller cannot set Authorization", !r.ok && /not allowed/.test(r.error) && opened.length === 0);
  r = await wsExchange({ url: "wss://speech.example.com/v1", hosts: WS, headers: { "Sec-WebSocket-Key": "x" }, wsOpen: fakeWs([]) });
  check("ws: caller cannot set handshake headers", !r.ok && opened.length === 0);
  r = await wsExchange({ url: "wss://speech.example.com/v1", hosts: WS, headers: { Origin: "a\r\nX-Evil: 1" }, wsOpen: fakeWs([]) });
  check("ws: header injection refused", !r.ok && /bad header value/.test(r.error) && opened.length === 0);
  r = await wsExchange({ url: "wss://speech.example.com/v1", hosts: WS, send: [{ text: "a", base64: "YQ==" }], wsOpen: fakeWs([]) });
  check("ws: a frame must be text or base64, not both", !r.ok && opened.length === 0);

  opened = [];
  r = await wsExchange({ url: "wss://api.example.com/v1", hosts: HOSTS, wsOpen: fakeWs(["CLOSE"]) });
  check("ws: vault key injected by the host", r.ok && opened[0].opts.headers.authorization === "Bearer SECRET_KEY");
  opened = [];
  r = await wsExchange({
    url: "wss://api.elevenlabs.io/v1",
    hosts: ["api.elevenlabs.io"],
    headers: { "xi-api-key": "mine" },
    wsOpen: fakeWs([]),
  });
  check("ws: caller cannot set the provider key header", !r.ok && opened.length === 0);

  opened = [];
  r = await wsExchange({ url: "wss://speech.example.com/v1", hosts: WS, limits: { res: 4 }, wsOpen: fakeWs(["ab", "cdef", "x"]) });
  check(
    "ws: receive limit ends the exchange, flagged truncated",
    r.ok && r.ended === "limit" && r.truncated === true && r.frames.length === 1,
  );
  r = await wsExchange({ url: "wss://speech.example.com/v1", hosts: WS, limits: { req: 2 }, send: [{ text: "abc" }], wsOpen: fakeWs([]) });
  check("ws: oversized send refused", !r.ok && /too large/.test(r.error));
  r = await wsExchange({ url: "wss://speech.example.com/v1", hosts: WS, limits: { timeoutMs: 30 }, until: "END", wsOpen: fakeWs(["a"]) });
  check("ws: silence past the time limit ends as timeout", r.ok && r.ended === "timeout" && r.truncated === true);
  r = await wsExchange({ url: "wss://speech.example.com/v1", hosts: WS, wsOpen: fakeWs([], { refuse: true }) });
  check("ws: refused handshake is ok:false with the reason", !r.ok && /403/.test(r.error), r.error);

  // The real WebSocket refuses the header, and quotes it (issue #198).
  r = await wsExchange({ url: "wss://torn.example.com/v1", hosts: ["torn.example.com"], wsOpen: (u, o) => new WebSocket(u, o) });
  check("ws: a key stored with a line break is not handed to the service", !r.ok && !/SECRET|PART/.test(r.error), r.error);

  // ── the app's own headers, and net::request (method + headers + body) ──
  const { parseAppRequest } = await import("../integrations/net.mjs");
  reset();
  r = await request({
    method: "POST",
    url: "https://api.example.com/orders",
    hosts: HOSTS,
    headers: { "Example-Version": "v2", "Content-Type": "application/vnd.api+json" },
    body: '{"a":1}',
    fetchImpl: mockFetch,
  });
  const sent = calls[0]?.opts.headers || {};
  check(
    "caller headers are sent, the body type is the caller's, and the vault key is still added",
    r.ok &&
      sent["example-version"] === "v2" &&
      sent["content-type"] === "application/vnd.api+json" &&
      sent.authorization === "Bearer SECRET_KEY",
    JSON.stringify(Object.keys(sent)),
  );
  for (const bad of ["Authorization", "authorization", "Cookie", "Host", "Content-Length", "User-Agent", "Proxy-Authorization"]) {
    reset();
    r = await request({ url: "https://api.example.com/x", hosts: HOSTS, headers: { [bad]: "x" }, fetchImpl: mockFetch });
    check(`a caller cannot set ${bad}`, !r.ok && /not allowed/.test(r.error) && calls.length === 0, r.error);
  }
  reset();
  r = await request({
    url: "https://api.elevenlabs.io/v1/x",
    hosts: ["api.elevenlabs.io"],
    headers: { "xi-api-key": "mine" },
    fetchImpl: mockFetch,
  });
  check("…nor the provider's own key header", !r.ok && calls.length === 0, r.error);
  r = await request({ url: "https://api.example.com/x", hosts: HOSTS, headers: { "X-A": "line\r\nInjected: 1" }, fetchImpl: mockFetch });
  check("a header value with a line break is refused", !r.ok && /bad header value/.test(r.error), r.error);

  check("request JSON: method defaults to GET", parseAppRequest('{"url":"https://a.b/c"}').method === "GET");
  check(
    "request JSON: unknown method refused",
    /method not allowed/.test(parseAppRequest('{"method":"TRACE","url":"https://a.b"}').error || ""),
  );
  check("request JSON: a GET with a body refused", /no body/.test(parseAppRequest('{"url":"https://a.b","body":"x"}').error || ""));
  check(
    "request JSON: a non-string body refused",
    /must be a string/.test(parseAppRequest('{"method":"POST","url":"https://a.b","body":{"a":1}}').error || ""),
  );
  check("request JSON: not JSON refused", !!parseAppRequest("{nope").error);

  // The grant: reading a host is not sending to it.
  const { createCapHandlers } = await import("../runtime/cap-handlers.ts");
  let bumps = 0;
  const handlersFor = (net) =>
    createCapHandlers({
      db: { latestVersion: () => ({ caps: JSON.stringify({ net }) }), netUsageToday: () => 0, netBump: () => bumps++ },
      tx: (k) => k,
      NET_FETCH: mockFetch,
    });
  const post1 = JSON.stringify({ method: "POST", url: "https://api.example.com/orders", headers: { "Example-Version": "v2" }, body: "{}" });
  const get1 = JSON.stringify({ url: "https://api.example.com/orders/1", headers: { "Example-Version": "v2" } });
  const readOnly = handlersFor({ hosts: HOSTS });
  reset();
  r = await readOnly.handleNetRequest({ app_id: "a", req: post1 });
  check(
    "an app without write = true cannot POST (nothing is sent)",
    !r.ok && r.error === "err.cap.netWrite" && calls.length === 0,
    r.error,
  );
  r = await readOnly.handleNetPost({ app_id: "a", url: "https://api.example.com/orders", body: "{}" });
  check("…nor through the older post path", !r.ok && r.error === "err.cap.netWrite" && calls.length === 0, r.error);
  r = await readOnly.handleNetRequest({ app_id: "a", req: get1 });
  check(
    "…but it can GET with its own headers",
    r.ok && calls[0]?.opts.method === "GET" && calls[0].opts.headers["example-version"] === "v2",
  );
  const writer = handlersFor({ hosts: HOSTS, write: true });
  reset();
  bumps = 0;
  r = await writer.handleNetRequest({ app_id: "a", req: post1 });
  check(
    "an app with write = true can POST to its approved host, and the call is counted",
    r.ok && calls[0]?.opts.method === "POST" && calls[0].opts.body === "{}" && bumps === 1,
    r.error,
  );
  // A scheduled run (nobody watching) reads, but sends only with its own grant.
  reset();
  r = await writer.handleNetRequest({ app_id: "a", req: post1, unattended: true });
  check(
    "a background run of an app that may send cannot send without background_write",
    !r.ok && r.error === "err.cap.netBackground" && calls.length === 0,
    r.error,
  );
  r = await writer.handleNetPost({ app_id: "a", url: "https://api.example.com/orders", body: "{}", unattended: true });
  check("…nor through the older post path", !r.ok && r.error === "err.cap.netBackground" && calls.length === 0, r.error);
  r = await writer.handleNetRequest({ app_id: "a", req: get1, unattended: true });
  check("…while it still reads", r.ok && calls[0]?.opts.method === "GET");
  reset();
  r = await handlersFor({ hosts: HOSTS, write: true, background_write: true }).handleNetRequest({
    app_id: "a",
    req: post1,
    unattended: true,
  });
  check("with background_write granted, a background run can send", r.ok && calls[0]?.opts.method === "POST", r.error);
  reset();
  r = await writer.handleNetRequest({
    app_id: "a",
    req: JSON.stringify({ method: "POST", url: "https://evil.example.org/x", body: "{}" }),
  });
  check("…but not to a host outside its allowlist", !r.ok && /allowlist/.test(r.error) && calls.length === 0, r.error);

  // ── private addresses: in the URL, behind a name, and behind a redirect ──
  const { isPublicAddress, isPublicHost, safeLookup, pinnedFetch } = await import("../integrations/net.mjs");
  const priv = [
    "127.0.0.1",
    "10.1.2.3",
    "172.20.0.1",
    "192.168.1.1",
    "169.254.169.254",
    "100.101.102.103",
    "0.0.0.0",
    "224.0.0.1",
    "::1",
    "::",
    "fd00::1",
    "fe80::1",
    "::ffff:127.0.0.1",
    "::ffff:10.0.0.1",
    "64:ff9b::a00:1",
    "2002:a00:1::1",
  ];
  const pub = ["1.1.1.1", "8.8.8.8", "93.184.216.34", "2606:4700:4700::1111", "::ffff:8.8.8.8"];
  check(
    "every private, local or reserved address is refused (tailnet 100.64/10, mapped and NAT64 forms included)",
    priv.every((a) => !isPublicAddress(a)),
    priv.filter(isPublicAddress).join(","),
  );
  check("public addresses pass", pub.every(isPublicAddress), pub.filter((a) => !isPublicAddress(a)).join(","));
  check(
    "a local name is refused in the URL",
    ["localhost", "box.local", "x.localhost", "metadata.google.internal", "[::1]", "127.0.0.1"].every((h) => !isPublicHost(h)),
  );
  const resolving = (addrs) => (h, o, cb) =>
    cb(
      null,
      addrs.map((a) => ({ address: a, family: a.includes(":") ? 6 : 4 })),
    );
  const lookupWith = (addrs) =>
    new Promise((done) => safeLookup(resolving(addrs))("api.example.com", { all: true }, (e, list) => done({ e, list })));
  let lk = await lookupWith(["93.184.216.34"]);
  check("a name that resolves to public addresses is connected to them", !lk.e && lk.list[0].address === "93.184.216.34");
  lk = await lookupWith(["93.184.216.34", "127.0.0.1"]);
  check("a name with ANY private address among its answers is refused (DNS rebinding)", lk.e && lk.e.code === "EPRIVATE");
  lk = await lookupWith(["100.88.1.2"]);
  check("…a tailnet address too", lk.e && lk.e.code === "EPRIVATE");
  let pinned = null;
  try {
    await pinnedFetch("https://localhost:9/");
  } catch (e) {
    pinned = e;
  }
  check(
    "the real connection uses that check: a name resolving to this machine is refused before connecting",
    pinned && /private address/.test(String(pinned.message)),
    String(pinned && pinned.message),
  );

  // Redirects: every hop is checked like the first URL; a key never follows to another host.
  const hopFetch = (chain) => {
    const seen = [];
    const f = async (url, opts) => {
      seen.push({ url, method: opts.method, auth: opts.headers.authorization || null, body: opts.body ?? null });
      const next = chain[seen.length - 1];
      return next
        ? { status: next.status || 302, headers: { get: (k) => (k === "location" ? next.to : null) }, text: async () => "" }
        : { status: 200, headers: { get: () => null }, text: async () => "FINAL" };
    };
    f.seen = seen;
    return f;
  };
  let hf = hopFetch([{ to: "https://127.0.0.1/admin" }]);
  r = await request({ url: "https://api.example.com/x", hosts: HOSTS, fetchImpl: hf });
  check("a redirect to this machine is refused", !r.ok && /redirect/.test(r.error) && hf.seen.length === 1, r.error);
  hf = hopFetch([{ to: "https://evil.example.org/" }]);
  r = await request({ url: "https://api.example.com/x", hosts: HOSTS, fetchImpl: hf });
  check("a redirect outside the allowlist is refused", !r.ok && /allowlist/.test(r.error) && hf.seen.length === 1, r.error);
  hf = hopFetch([{ to: "http://api.example.com/plain" }]);
  r = await request({ url: "https://api.example.com/x", hosts: HOSTS, fetchImpl: hf });
  check("a redirect to plain http is refused", !r.ok && /https/.test(r.error));
  hf = hopFetch([{ to: "https://cdn.api.example.com/file" }]);
  r = await request({ url: "https://api.example.com/x", hosts: HOSTS, fetchImpl: hf });
  check(
    "an allowed redirect is followed, and the first host's key does not go with it",
    r.ok && r.body === "FINAL" && hf.seen[0].auth === "Bearer SECRET_KEY" && hf.seen[1].auth === null,
    JSON.stringify(hf.seen.map((x) => x.auth)),
  );
  hf = hopFetch([{ status: 303, to: "/done" }]);
  r = await request({ method: "POST", url: "https://api.example.com/orders", hosts: HOSTS, body: "{}", fetchImpl: hf });
  check("a 303 after a POST becomes a GET without the body", r.ok && hf.seen[1].method === "GET" && hf.seen[1].body === null);
  hf = hopFetch(Array.from({ length: 9 }, (_, i) => ({ to: `/r${i}` })));
  r = await request({ url: "https://api.example.com/x", hosts: HOSTS, fetchImpl: hf });
  check("redirects stop after five", !r.ok && /too many redirects/.test(r.error));
} catch (e) {
  check("exception", false, String(e).split("\n")[0]);
} finally {
  rmSync(vault, { recursive: true, force: true });
}

const passed = results.filter(Boolean).length;
console.log(`\n${passed}/${results.length} checks passed`);
process.exit(passed === results.length ? 0 : 1);
