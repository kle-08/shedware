// Tests for the connector cap's core (docs/design/connector.md): OAuth refresh-on-401 (once, no loop), allow
// enforcement, registry normalize/hash, and that tokens never leak into a returned value. All HTTP is MOCKED
// (no real network — like bucket/playtest tests). Run: node orchestrator/tests/connector-test.mjs
import "./test-env.mjs"; // FIRST: throwaway folders + the write guard
import { callService, refreshAccessToken } from "../integrations/connector-client.mjs";
import { normalizeReg, regHash, methodAllowed, pathAllowed } from "../integrations/connector-registry.mjs";

let pass = 0,
  fail = 0;
const ok = (n, c, x = "") => {
  c ? pass++ : fail++;
  console.log(`${c ? "✓" : "✗ FAIL"}  ${n}${c ? "" : "  " + x}`);
};

const TOKEN_URI = "https://oauth2.example/token";
const BASE = "https://api.example/v1/";
const OLD = "OLD_ACCESS",
  NEW = "NEW_ACCESS",
  REFRESH = "REFRESH_SECRET",
  CID = "CID",
  CSEC = "CSEC";

// Scriptable fetch mock. `svc` decides the service response given the bearer token; `refreshReturns` controls
// the token endpoint. Records every call so we can assert counts + that the real network is never touched.
let realFetchHit = false;
const realFetch = globalThis.fetch;
const installMock = ({ svc, refreshStatus = 200, refreshBody = { access_token: NEW, expires_in: 3600 } }) => {
  const calls = { token: 0, svc: 0, bearers: [] };
  globalThis.fetch = async (url, opts = {}) => {
    const u = String(url);
    if (u === TOKEN_URI) {
      calls.token++;
      return { status: refreshStatus, ok: refreshStatus >= 200 && refreshStatus < 300, text: async () => JSON.stringify(refreshBody) };
    }
    if (u.startsWith(BASE)) {
      calls.svc++;
      const bearer = (opts.headers?.authorization || "").replace("Bearer ", "");
      calls.bearers.push(bearer);
      const res = svc(bearer);
      return { status: res.status, ok: res.status >= 200 && res.status < 300, text: async () => res.body || "" };
    }
    realFetchHit = true; // anything else = a real-network escape
    return { status: 0, ok: false, text: async () => "" };
  };
  return calls;
};
const cfg = (accessToken) => {
  let persisted = null;
  return {
    c: {
      baseUrl: BASE,
      accessToken,
      refresh: { tokenUri: TOKEN_URI, refreshToken: REFRESH, clientId: CID, clientSecret: CSEC },
      onToken: (t) => {
        persisted = t;
      },
    },
    get persisted() {
      return persisted;
    },
  };
};

try {
  // 1) A 401 triggers exactly ONE refresh + retry with the new token, which succeeds.
  {
    const calls = installMock({ svc: (b) => (b === OLD ? { status: 401, body: "expired" } : { status: 200, body: "DATA" }) });
    const h = cfg(OLD);
    const r = await callService(h.c, { method: "GET", path: "messages", query: "q=unread" });
    ok("401 → refresh + retry succeeds", r.ok && r.status === 200 && r.body === "DATA", JSON.stringify(r));
    ok("refresh called exactly once", calls.token === 1, "token=" + calls.token);
    ok("retry used the NEW token", calls.bearers.includes(NEW));
    ok("refreshed token persisted via onToken", h.persisted === NEW);
  }

  // 2) If the service STILL 401s after refresh, stop — one refresh, one retry, no loop.
  {
    const calls = installMock({ svc: () => ({ status: 401, body: "nope" }) });
    const r = await callService(cfg(OLD).c, { path: "messages" });
    ok("persistent 401 → returns 401, no loop", !r.ok && r.status === 401);
    ok("no infinite loop (1 refresh, 2 service calls)", calls.token === 1 && calls.svc === 2, `token=${calls.token} svc=${calls.svc}`);
  }

  // 3) No access token yet → refresh first, then call.
  {
    const calls = installMock({ svc: (b) => (b === NEW ? { status: 200, body: "OK" } : { status: 401, body: "" }) });
    const r = await callService(cfg(null).c, { path: "labels" });
    ok("no access token → refresh first then succeed", r.ok && r.body === "OK" && calls.token === 1);
  }

  // 4) allow enforcement helpers (server uses these for registry ∩ app intersection).
  ok("methodAllowed: GET in [GET]", methodAllowed({ methods: ["GET"] }, "get") === true);
  ok("methodAllowed: POST not in [GET]", methodAllowed({ methods: ["GET"] }, "POST") === false);
  ok("pathAllowed: prefix match", pathAllowed({ paths: ["messages"] }, "messages/123") === true);
  ok("pathAllowed: out-of-list rejected", pathAllowed({ paths: ["messages"] }, "labels") === false);
  // S6: what fetch would resolve to another path must not pass the check
  const A = { paths: ["gmail/v1/users/me/messages"] };
  ok("S6: ../ out of the allowed path is refused", pathAllowed(A, "gmail/v1/users/me/messages/../settings/forwarding") === false);
  ok(
    "S6: encoded dot segments and slashes are refused",
    pathAllowed(A, "gmail/v1/users/me/messages/%2e%2e/settings") === false &&
      pathAllowed(A, "gmail/v1/users/me/messages%2F..%2Fsettings") === false,
  );
  ok(
    "S6: a look-alike sibling is refused (segment boundary)",
    pathAllowed(A, "gmail/v1/users/me/messages-export") === false && pathAllowed({ paths: ["messages"] }, "messagesX") === false,
  );
  ok(
    "S6: a backslash, a query, a fragment, an absolute URL are refused",
    ["a\\b", "messages?x=1", "messages#f", "https://evil.example/x"].every((p) => pathAllowed({ paths: [] }, p) === false),
  );
  ok(
    "S6: an unrestricted connector still refuses dot segments",
    pathAllowed({ paths: [] }, "v1/../admin") === false && pathAllowed({ paths: [] }, "v1/users") === true,
  );
  ok(
    "S6: a normal sub-path and a trailing slash still pass",
    pathAllowed(A, "gmail/v1/users/me/messages/123/attachments/9") === true && pathAllowed(A, "/gmail/v1/users/me/messages/") === true,
  );
  ok("empty allow = unrestricted", methodAllowed({ methods: [] }, "DELETE") === true && pathAllowed({ paths: [] }, "anything") === true);

  // 5) Tokens never leak into a returned value (refresh failure path, generic error).
  {
    installMock({ svc: () => ({ status: 401, body: "" }), refreshStatus: 400, refreshBody: { error: "bad" } });
    const r = await callService(cfg(OLD).c, { path: "messages" });
    const blob = JSON.stringify(r);
    ok(
      "failed call never echoes the tokens",
      !blob.includes(REFRESH) && !blob.includes(OLD) && !blob.includes(NEW) && !blob.includes(CSEC),
      blob,
    );
  }
  {
    const rf = await (async () => {
      installMock({ refreshStatus: 400, refreshBody: { error: "x" } });
      return refreshAccessToken({ tokenUri: TOKEN_URI, refreshToken: REFRESH, clientId: CID, clientSecret: CSEC });
    })();
    ok("refreshAccessToken failure withholds the token", !rf.ok && !JSON.stringify(rf).includes(REFRESH));
  }

  // 6) registry normalize + hash.
  {
    const bad = normalizeReg({ id: "gmail", base_url: "https://x/", auth: { secret_refs: { access_token: "A" } } });
    ok("normalize rejects incomplete secret_refs", !bad.ok);
    const good = normalizeReg({
      id: "gmail",
      base_url: "https://gmail.googleapis.com/gmail/v1/users/me",
      auth: { token_uri: TOKEN_URI, secret_refs: { access_token: "GA", refresh_token: "GR", client_id: "GC", client_secret: "GS" } },
      allow: { methods: ["get"], paths: ["messages"] },
    });
    ok(
      "normalize accepts a complete record, sensitive + trailing slash + methods upper",
      good.ok && good.rec.sensitive === true && good.rec.base_url.endsWith("/") && good.rec.allow.methods[0] === "GET",
    );
    ok(
      "normalize rejects non-https base_url",
      !normalizeReg({
        id: "x",
        base_url: "http://insecure/",
        auth: { secret_refs: { access_token: "a", refresh_token: "b", client_id: "c", client_secret: "d" } },
      }).ok,
    );
    ok(
      "regHash stable + contains no creds (only refs)",
      typeof regHash(good.rec) === "string" && !JSON.stringify(good.rec).includes(REFRESH),
    );
  }

  ok("the real network was never touched", realFetchHit === false);
} catch (e) {
  ok(
    "exception",
    false,
    String((e && e.stack) || e)
      .split("\n")
      .slice(0, 3)
      .join(" | "),
  );
} finally {
  globalThis.fetch = realFetch;
}

console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
