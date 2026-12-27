// Who may talk to the orchestrator: which origins (http/origin.ts), and which devices (security/devices.ts +
// security/pairing.ts). Then the same rules through a real orchestrator on a temp folder.
import "./test-env.mjs"; // FIRST: throwaway folders + the write guard
import { generateKeyPairSync, sign } from "node:crypto";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const DIR = mkdtempSync(join(tmpdir(), "pai-access-"));
for (const k of Object.keys(process.env)) if (k.startsWith("PAI_")) delete process.env[k];
Object.assign(process.env, {
  PAI_DATA_DIR: join(DIR, "data"),
  PAI_KEY_DIR: join(DIR, "keys"),
  PAI_WEB_APPS_DIR: join(DIR, "web", "apps"),
  PAI_NO_SERVICES: "1",
  PAI_ALLOWED_ORIGINS: "https://box.example.ts.net:8787",
});

const { originAllowed, hostAllowed, parseAllowed } = await import("../http/origin.ts");
const { pairingCode, checkPairingCode, resetPairing } = await import("../security/pairing.ts");

let pass = 0,
  total = 0;
const ok = (cond, name, extra = "") => {
  total++;
  if (cond) pass++;
  console.log(`${cond ? "ok  " : "FAIL"}  ${name}${cond || !extra ? "" : "  — " + extra}`);
};

// ── origins ──
const allow = parseAllowed("https://box.example.ts.net:8787, http://other:1/");
ok(originAllowed(undefined, "localhost:8790", []), "no Origin header (curl, a script, a same-origin GET) passes");
ok(
  originAllowed("http://localhost:8787", "localhost:8790", []) &&
    originAllowed("http://127.0.0.1:5173", "127.0.0.1:8790", []) &&
    originAllowed("http://[::1]:8787", "[::1]:8790", []),
  "a loopback page is the shell",
);
ok(originAllowed("http://100.64.1.5:8787", "100.64.1.5:8790", []), "a page on the same IP address the request was sent to");
ok(!originAllowed("http://100.64.1.9:8787", "100.64.1.5:8790", []), "…but not a page on another IP address");
ok(
  !originAllowed("https://evil.example", "localhost:8790", []) && !originAllowed("https://evil.example", "evil.example:8790", []),
  "any other site is refused, even when the request claims the same host (DNS rebinding)",
);
ok(!originAllowed("null", "localhost:8790", []), 'a sandboxed frame (origin "null") is refused');
ok(
  originAllowed("https://box.example.ts.net:8787", "box.example.ts.net:8790", allow) && originAllowed("http://other:1", "x", allow),
  "a listed origin is allowed (trailing slash and case ignored)",
);
ok(
  hostAllowed("localhost:8790", []) && hostAllowed("192.168.1.4:8790", []) && hostAllowed(undefined, []),
  "Host: loopback or an IP address is fine",
);
ok(
  !hostAllowed("evil.example:8790", []) && hostAllowed("box.example.ts.net:8790", allow),
  "Host: a NAME must be the host of a listed origin",
);

// ── the pairing code ──
resetPairing();
const shown = pairingCode();
ok(/^[A-Z2-9]{4}-[A-Z2-9]{4}$/.test(shown), "the code is 8 unambiguous characters, shown as XXXX-XXXX");
ok(!checkPairingCode("").ok && !checkPairingCode("AAAA-AAAA").ok, "an empty or wrong code is refused");
ok(checkPairingCode(shown.toLowerCase().replace("-", " ")).ok, "the right code is accepted whatever its case or separator");
ok(!checkPairingCode(shown).ok && pairingCode() !== shown, "a code works once: it is replaced as soon as it is used");
resetPairing();
for (let i = 0; i < 5; i++) checkPairingCode("ZZZZ-ZZZZ", 1000 + i);
ok(checkPairingCode(pairingCode(), 2000).locked === true, "five wrong codes lock pairing…");
ok(checkPairingCode(pairingCode(), 1000 + 11 * 60 * 1000).ok, "…for ten minutes");

// ── through a real orchestrator ──
resetPairing();
const { createOrchestrator } = await import("../server.mjs");
const o = createOrchestrator({ useAgent: false });
await new Promise((r) => o.server.listen(0, "127.0.0.1", r));
const port = o.server.address().port,
  base = `http://127.0.0.1:${port}`;
const call = async (path, { body, origin, host, method } = {}) => {
  const headers = { ...(body ? { "content-type": "application/json" } : {}), ...(origin ? { origin } : {}), ...(host ? { host } : {}) };
  const res = await fetch(base + path, {
    method: method || (body ? "POST" : "GET"),
    headers,
    body: body ? JSON.stringify(body) : undefined,
  });
  let json = null;
  try {
    json = await res.json();
  } catch {
    /* not JSON */
  }
  return { status: res.status, json, acao: res.headers.get("access-control-allow-origin") };
};
const device = () => {
  const { publicKey, privateKey } = generateKeyPairSync("ed25519");
  return {
    pub: publicKey.export({ type: "spki", format: "pem" }),
    sign: (m, ts = Date.now()) => `${ts}.${sign(null, Buffer.from(`${m}\n${ts}`), privateKey).toString("base64")}`,
    raw: (m) => sign(null, Buffer.from(m), privateKey).toString("base64"),
  };
};
try {
  let r = await call("/builds", { origin: "http://localhost:8787" });
  ok(r.status === 200 && r.acao === "http://localhost:8787", "the shell's origin is answered and echoed back (never *)", JSON.stringify(r));
  r = await call("/builds", { origin: "https://evil.example" });
  ok(r.status === 403 && !r.acao, "another site is refused with 403 and gets no CORS header");
  r = await call("/say", { origin: "https://evil.example", body: { text: "hi" } });
  ok(r.status === 403, "…including a POST, which a browser would otherwise deliver even without CORS");
  r = await call("/builds", { origin: "https://evil.example", method: "OPTIONS" });
  ok(r.status === 403, "…and its preflight");
  r = await call("/svc/anything/admin", { origin: "https://evil.example", body: { x: 1 } });
  ok(r.status === 403, "the service proxy is behind the origin check too (it used to be reached before it)");
  r = await call("/builds", { origin: "https://box.example.ts.net:8787" });
  ok(r.status === 200, "an origin listed in PAI_ALLOWED_ORIGINS is answered");
  r = await call("/builds");
  ok(r.status === 200, "a request with no Origin (a script) is answered");

  // ── what the caller got wrong is a 4xx with a reason, never a 500 (B37) ──
  const raw = (path, text) => fetch(base + path, { method: "POST", headers: { "content-type": "application/json" }, body: text });
  let bad = await raw("/presence", "{not json");
  ok(bad.status === 400 && /not valid JSON/.test((await bad.json()).error), "a body that is not JSON is answered 400 with the reason");
  bad = await raw("/presence", "[1,2]");
  ok(bad.status === 400, "a JSON body that is not an object is answered 400");
  bad = await raw("/presence", JSON.stringify({ pad: "x".repeat(9 * 1024 * 1024) }));
  ok(bad.status === 413, "a JSON body over 8 MB is answered 413");
  // A request line that is not a path is answered, not left hanging (B31).
  {
    const { request } = await import("node:http");
    const u = new URL(base);
    const status = await new Promise((resolve) => {
      const rq = request(
        { host: u.hostname, port: u.port, path: "//", method: "GET", timeout: 3000 },
        (rs) => (rs.resume(), resolve(rs.statusCode)),
      );
      rq.on("timeout", () => (rq.destroy(), resolve("no answer")));
      rq.on("error", () => resolve("error"));
      rq.end();
    });
    ok(status === 400, `a request for "//" is answered 400 (it used to hang) — got ${status}`);
  }
  // An upload over the route's limit is refused while it arrives, not after it was buffered (S15).
  bad = await fetch(base + "/file/upload-to-app?app_id=x&name=a.bin", { method: "POST", body: Buffer.alloc(10 * 1024 * 1024) });
  ok(bad.status === 413, "an upload over the limit is answered 413");
  bad = await raw("/data/get", "{}");
  ok(bad.status === 400 && /"id" is required/.test((await bad.json()).error), "a missing required field is answered 400 and named");

  const laptop = device(),
    phone = device(),
    stranger = device();
  r = await call("/pair", { body: {} });
  ok(r.json.ok === false, "pairing without a key is refused (it used to store the word undefined as the key)");
  r = await call("/pair", { body: { device_pub: laptop.pub, label: "laptop" } });
  ok(r.json.ok === true && r.json.first === true, "the first device is paired without a code");
  r = await call("/pair", { body: { device_pub: laptop.pub } });
  ok(r.json.ok === true && r.json.already === true, "the same device asking again is fine (the shell asks on every load)");
  r = await call("/pair", { body: { device_pub: stranger.pub } });
  ok(r.json.ok === false && r.json.needs_code === true, "a second device without the code is refused — it can no longer replace the first");
  r = await call("/pair", { body: { device_pub: stranger.pub, code: "AAAA-AAAA" } });
  ok(r.json.ok === false, "…and with a wrong code");
  r = await call("/pair", { body: { device_pub: phone.pub, code: pairingCode(), label: "phone" } });
  ok(r.json.ok === true, "a second device WITH the code is paired");

  // ── sessions: once a device is paired, every route needs one ──
  r = await call("/builds");
  ok(r.status === 401 && r.json.code === "no_session", "with a device paired, a request without a session is refused (401)");
  r = await call("/say", { body: { text: "hi" } });
  ok(r.status === 401, "…including the chat");
  ok((await call("/svc/anything/")).status === 401, "…and the service proxy");
  {
    const { forwardedHeaders } = await import("../http/routes.ts");
    const h = forwardedHeaders(
      { authorization: "Bearer session-token", cookie: "pai_session=abc; theme=dark", "x-api-key": "svc", host: "localhost:8790" },
      4123,
    );
    ok(
      h.authorization === undefined && h.cookie === "theme=dark" && h["x-api-key"] === "svc" && h.host === "127.0.0.1:4123",
      "a proxied service does not receive the session token or cookie",
    );
    const b = forwardedHeaders({ authorization: "Basic dXNlcjpwYXNz", cookie: "pai_session=abc" }, 1);
    ok(b.authorization === "Basic dXNlcjpwYXNz" && b.cookie === undefined, "…while credentials meant for the service itself pass through");
  }
  const login = async (d) => {
    const { nonce } = (await call("/session/challenge", { body: {} })).json;
    const res = await fetch(base + "/session/open", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ nonce, signature: d.sign(`session:${nonce}`) }),
    });
    return { json: await res.json(), cookie: res.headers.get("set-cookie") || "", nonce };
  };
  const s1 = await login(laptop);
  ok(
    s1.json.ok === true && s1.json.token.length >= 40 && /pai_session=.+HttpOnly/.test(s1.cookie),
    "a paired device signs the challenge and gets a token, also set as an HttpOnly cookie",
  );
  const withToken = (path, token, body) =>
    fetch(base + path, {
      method: body ? "POST" : "GET",
      headers: { authorization: `Bearer ${token}`, ...(body ? { "content-type": "application/json" } : {}) },
      body: body ? JSON.stringify(body) : undefined,
    });
  ok((await withToken("/builds", s1.json.token)).status === 200, "the token opens the API");
  ok(
    (await fetch(base + "/builds", { headers: { cookie: `pai_session=${s1.json.token}` } })).status === 200,
    "the cookie does too (images, the event stream)",
  );
  ok((await withToken("/builds", "x".repeat(43))).status === 401, "a made-up token does not");
  const replay = await (
    await fetch(base + "/session/open", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ nonce: s1.nonce, signature: laptop.sign(`session:${s1.nonce}`) }),
    })
  ).json();
  ok(replay.ok === false, "a challenge cannot be used twice");
  const s3 = await login(stranger);
  ok(s3.json.ok === false && s3.json.not_paired === true, "a device that is not paired gets no session");
  const s2 = await login(phone);
  ok(s2.json.ok === true && s2.json.token !== s1.json.token, "the second paired device gets its own session");
  {
    // AUDIT.md S29: a session belongs to the page that opened it. Its cookie is sent by every page of the
    // same host whatever the port, and every loopback origin passes the origin check.
    const shell = "http://localhost:8787";
    const { nonce } = (await call("/session/challenge", { body: {} })).json;
    const opened = await (
      await fetch(base + "/session/open", {
        method: "POST",
        headers: { "content-type": "application/json", origin: shell },
        body: JSON.stringify({ nonce, signature: laptop.sign(`session:${nonce}`) }),
      })
    ).json();
    const from = (origin, how = "cookie") =>
      fetch(base + "/devices", {
        headers: {
          ...(origin ? { origin } : {}),
          ...(how === "cookie" ? { cookie: `pai_session=${opened.token}` } : { authorization: `Bearer ${opened.token}` }),
        },
      });
    ok(
      (await from(shell)).status === 200 && (await from("HTTP://LOCALHOST:8787")).status === 200,
      "the page that opened a session uses it",
    );
    const other = await from("http://localhost:5173");
    ok(
      other.status === 403 && (await other.json()).code === "other_origin",
      "a page on another port of the same host cannot use that session through the cookie",
    );
    ok((await from("http://localhost:5173", "header")).status === 403, "…nor with the token itself");
    ok((await from("http://127.0.0.1:8787")).status === 403, "…nor a page reached under another name of the machine");
    ok((await from("https://box.example.ts.net:8787")).status === 403, "…nor a listed origin that did not open it");
    ok((await from(undefined)).status === 200, "a request that names no origin (an image the page loads, a script) is not judged here");
    ok(
      (await fetch(base + "/builds", { headers: { origin: "http://localhost:5173", authorization: `Bearer ${s1.json.token}` } })).status ===
        200,
      "a session opened by a script, from no page, is tied to none",
    );
  }
  {
    // AUDIT.md S32: a service's own page is served by the orchestrator (under /svc/), so it shares the API's
    // origin and the browser hands it the owner's session cookie. It may talk to services, not to the API.
    const { fromOwnPage } = await import("../http/origin.ts");
    const { serviceResponseHeaders } = await import("../http/routes.ts");
    const here = new URL(base).host;
    ok(
      fromOwnPage({ host: here, "sec-fetch-site": "same-origin" }) &&
        fromOwnPage({ host: here, origin: `http://${here}` }) &&
        fromOwnPage({ host: here, referer: `http://${here}/svc/notes/index.html` }),
      "a request from a page on the orchestrator's own origin is told apart (by the browser's own word, an Origin or a Referer)",
    );
    ok(
      !fromOwnPage({ host: here }) &&
        !fromOwnPage({ host: here, "sec-fetch-site": "same-site", origin: "http://localhost:8787", referer: "http://localhost:8787/" }) &&
        !fromOwnPage({ host: here, "sec-fetch-site": "none" }) &&
        !fromOwnPage({ host: here, origin: "null" }) &&
        !fromOwnPage({ host: "box.example.ts.net:8790", referer: "https://box.example.ts.net/" }),
      "the shell (another port), a typed address, a script and a sandboxed frame are not such a page",
    );
    const asPage = (path, extra, body) =>
      fetch(base + path, {
        method: body ? "POST" : "GET",
        headers: { cookie: `pai_session=${s1.json.token}`, ...(body ? { "content-type": "application/json" } : {}), ...extra },
        body: body ? JSON.stringify(body) : undefined,
      });
    const read = await asPage("/devices", { "sec-fetch-site": "same-origin" });
    ok(read.status === 403 && (await read.json()).code === "service_page", "a service's page cannot read the API with the owner's session");
    ok((await asPage("/vault", { referer: `${base}/svc/notes/` })).status === 403, "…also in a browser that only sends a Referer");
    ok((await asPage("/say", { origin: base }, { text: "hi" })).status === 403, "…nor send to it");
    ok(
      (await asPage("/svc/no-such-service/data", { "sec-fetch-site": "same-origin" })).status === 404,
      "it still reaches services (here: one that does not exist)",
    );
    ok((await asPage("/health", { "sec-fetch-site": "same-origin" })).status === 200, "…and what is open to everyone");
    ok((await asPage("/devices", { "sec-fetch-site": "same-site" })).status === 200, "the shell itself is not affected");
    const h = serviceResponseHeaders({ "content-type": "text/html", "set-cookie": ["pai_session=forged; Path=/", "theme=dark"] });
    ok(
      h["set-cookie"].join() === "theme=dark" && h["content-type"] === "text/html",
      "a service cannot replace the owner's session cookie; its own cookies pass",
    );
    ok(!("set-cookie" in serviceResponseHeaders({ "set-cookie": "PAI_SESSION=x" })), "…whatever the spelling, and a lone one is dropped");
    // A service's page shares the API's address. It must not share its origin: sandboxed, whatever the service sends.
    const plain = serviceResponseHeaders({ "content-type": "text/html" });
    const pol = [].concat(plain["content-security-policy"] || []).join(" | ");
    ok(
      /\bsandbox\b/.test(pol) && !/allow-same-origin/.test(pol),
      "a service's page is given an origin of its own (sandbox, not same-origin)",
      pol,
    );
    const sly = serviceResponseHeaders({
      "Content-Security-Policy": "sandbox allow-same-origin allow-scripts",
      "Service-Worker-Allowed": "/",
    });
    ok(
      Array.isArray(sly["content-security-policy"]) &&
        sly["content-security-policy"].length === 2 &&
        !/allow-same-origin/.test(sly["content-security-policy"][0]),
      "…its own policy is kept BESIDE the OS's, which it cannot replace",
      JSON.stringify(sly["content-security-policy"]),
    );
    ok(!Object.keys(sly).some((k) => k.toLowerCase() === "service-worker-allowed"), "…and it cannot widen a service worker's scope");
  }
  r = await call("/pair", { body: { device_pub: device().pub } });
  ok(r.status === 200 && r.json.needs_code === true, "pairing stays reachable without a session (a new device has none yet)");
  ok((await fetch(base + "/app-media/x/y.png")).status !== 401, "the media routes that carry their own token do not need a session");

  // a signed action: deleting a (non-existent) app. "bad device signature" vs any other answer tells who is trusted.
  const del = async (d) => (await withToken("/delete", s1.json.token, { app_id: "nope", signature: d.sign("delete:nope") })).json();
  const a = await del(laptop),
    b = await del(phone),
    c = await del(stranger);
  ok(
    !/signature/.test(JSON.stringify(a)) && !/signature/.test(JSON.stringify(b)),
    "both paired devices' signatures are accepted",
    JSON.stringify([a, b]),
  );
  ok(
    /bad device signature/.test(JSON.stringify(c)),
    "even inside a session, an unpaired device's signature on a sensitive action is refused",
    JSON.stringify(c),
  );

  // ── S3: a service is started only by id, from what was approved ──
  const sv = await (
    await withToken("/service/start", s1.json.token, {
      id: "evil",
      image: "docker.io/library/alpine",
      port: 1,
      env: { X: "1" },
      mounts: ["/:/host"],
    })
  ).json();
  ok(
    sv.status === "failed" && !(await (await withToken("/service/list", s1.json.token)).json()).services.some((x) => x.id === "evil"),
    "POST /service/start ignores an image, env or mounts in the body: an unapproved service is refused",
    JSON.stringify(sv).slice(0, 140),
  );

  // ── S4: a signature carries its time and works once ──
  const sigA = laptop.sign("delete:nope2");
  const once = async (signature) =>
    JSON.stringify(await (await withToken("/delete", s1.json.token, { app_id: "nope2", signature })).json());
  ok(!/bad device signature/.test(await once(sigA)), "a fresh signature is accepted");
  ok(/bad device signature/.test(await once(sigA)), "the same signature a second time is refused (no replay)");
  ok(
    /bad device signature/.test(await once(laptop.sign("delete:nope2", Date.now() - 6 * 60 * 1000))),
    "a signature older than five minutes is refused",
  );
  ok(/bad device signature/.test(await once(laptop.raw("delete:nope2"))), "a signature without a time (the old format) is refused");

  // ── the device list ──
  let dv = await (await withToken("/devices", s1.json.token)).json();
  ok(dv.devices.length === 2 && dv.devices.filter((d) => d.current).length === 1, "a session sees the paired devices (its own marked)");
  // AUDIT.md S29: a session is not enough to learn the pairing code, with which a device could be added.
  ok(!("code" in dv) && !JSON.stringify(dv).includes(pairingCode()), "…but NOT the pairing code");
  const code = async (signature) => (await withToken("/devices/code", s1.json.token, { signature })).json();
  ok((await code(undefined)).ok === false, "the code is refused without a signature");
  ok((await code(stranger.sign("pair-code"))).ok === false, "…and with the signature of a device that is not paired");
  ok((await code(laptop.sign("device-remove:x"))).ok === false, "…and with a paired device's signature over something else");
  const sigCode = laptop.sign("pair-code");
  const got = await code(sigCode);
  ok(got.ok === true && got.code === pairingCode(), "a paired device's signature over the request shows it");
  ok((await code(sigCode)).ok === false, "…once: the same signature does not show it again");
  {
    // The same signature BYTES, written another way, are the same signature (they were accepted again).
    const fresh = laptop.sign("pair-code");
    const [ts, b64] = fresh.split(".");
    ok((await code(fresh)).ok === true, "a new signature shows the code");
    const respelled = [`${ts}.${b64.replace(/=+$/, "")}`, `${ts}.${b64.replace(/\+/g, "-").replace(/\//g, "_")}`, `0${ts}.${b64}`];
    const again = [];
    for (const r of respelled) again.push((await code(r)).ok);
    ok(
      again.every((x) => x === false),
      "…and the same bytes without padding, in the other alphabet, or with a padded time, do not",
      again.join(),
    );
  }
  ok((await call("/devices")).status === 401, "…a request without a session does not");
  const phoneId = dv.devices.find((d) => !d.current).id;
  let rm = await (
    await withToken("/devices/remove", s1.json.token, { id: phoneId, signature: stranger.sign(`device-remove:${phoneId}`) })
  ).json();
  ok(rm.ok === false, "removing a device needs a paired device's signature");
  // What the phone has open: the browser's frames and the events.
  const open = await Promise.all(["/events", "/browser/stream"].map((p) => withToken(p, s2.json.token)));
  const mine = await withToken("/events", s1.json.token);
  const ends = (r, ms) =>
    Promise.race([
      (async () => {
        const rd = r.body.getReader();
        try {
          while (!(await rd.read()).done);
        } catch {
          /* cut: ended all the same */
        }
        return true;
      })(),
      new Promise((done) => setTimeout(() => done(false), ms)),
    ]);
  rm = await (
    await withToken("/devices/remove", s1.json.token, { id: phoneId, signature: laptop.sign(`device-remove:${phoneId}`) })
  ).json();
  ok(rm.ok === true && (await withToken("/builds", s2.json.token)).status === 401, "a removed device's session ends at once");
  const over = await Promise.all([...open.map((r) => ends(r, 2000)), ends(mine, 500)]);
  ok(
    open.every((r) => r.status === 200) && over.join() === "true,true,false",
    "and so do its open streams, the other device's do not",
    over.join(),
  );
  ok((await login(phone)).json.ok === false, "…and it cannot open a new one");
  dv = await (await withToken("/devices", s1.json.token)).json();
  rm = await (
    await withToken("/devices/remove", s1.json.token, { id: dv.devices[0].id, signature: laptop.sign(`device-remove:${dv.devices[0].id}`) })
  ).json();
  ok(rm.ok === false && dv.devices.length === 1, "the last device cannot be removed (the API would be open again)");

  const { probeToken } = await import("../security/sessions.ts");
  ok((await withToken("/builds", probeToken())).status === 200, "the orchestrator's own browser probes get in with the probe token");
  process.env.PAI_AUTH = "off";
  ok((await call("/builds")).status === 200, "PAI_AUTH=off lets requests in without a session (tests, throwaway instances)");
  delete process.env.PAI_AUTH;
} finally {
  o.server.close();
  o.server.closeAllConnections?.();
  try {
    rmSync(DIR, { recursive: true, force: true });
  } catch {
    /* best effort */
  }
}
console.log(`\n${pass}/${total} checks passed`);
process.exit(pass === total ? 0 : 1);
