// A service's page is answered from the API's address (/svc/<id>/). It must not be the API's ORIGIN to the
// browser: a page that is could open an API route in a frame or a popup by way of a redirect on another site
// (which hides where the request came from), and read the answer with the owner's session. This starts a
// throwaway orchestrator with one paired device and a session, a stand-in service whose page tries exactly
// that, and drives Chrome.   Needs Chrome.   node tests/service-page-origin-test.mjs
import "./test-env.mjs";
import { generateKeyPairSync, sign } from "node:crypto";
import { mkdirSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import { join } from "node:path";

let pass = 0,
  fail = 0;
const ok = (c, m, extra = "") => {
  console.log(`${c ? "ok  " : "FAIL"}  ${m}${c || !extra ? "" : "  — " + extra}`);
  c ? pass++ : fail++;
};

process.env.PAI_NO_SERVICES = "1";
process.env.PAI_FIRST_LANG = "en";
delete process.env.PAI_AUTH; // the session check is what is being tested

// The stand-in service: its page, and a redirect on its own port (reached as "localhost": another site).
let API = "";
const PAGE = `<!doctype html><meta name="referrer" content="no-referrer"><title>svc</title>
<button id="b">open</button><pre id="out"></pre>
<script>
const UPPORT = location.search.slice(1);
const via = (p) => 'http://localhost:' + UPPORT + '/r?to=' + encodeURIComponent(p);
const report = (k, v) => { document.getElementById('out').textContent += k + '=' + v + '\\n'; };
report('ran', 'yes');
const f = document.createElement('iframe');
f.src = via('/shell/history');
f.onload = () => { try { report('iframe', 'READ ' + f.contentDocument.body.innerText.slice(0, 200)); } catch (e) { report('iframe', 'refused'); } };
document.body.appendChild(f);
document.getElementById('b').onclick = () => {
  const w = window.open(via('/vault'));
  let n = 0;
  const t = setInterval(() => {
    n++;
    try { if (w.document.body && w.document.body.innerText && w.location.host) { clearInterval(t); report('popup', 'READ ' + w.document.body.innerText.slice(0, 200)); } } catch (e) { clearInterval(t); report('popup', 'refused'); }
    if (n > 20) { clearInterval(t); report('popup', 'nothing'); }
  }, 100);
};
fetch('/shell/history').then(r => r.text()).then(t => report('fetch', 'ANSWER ' + t.slice(0, 120))).catch(() => report('fetch', 'refused'));
try { navigator.serviceWorker.register('/svc/evil/sw.js', { scope: '/' }).then(() => report('worker', 'REGISTERED'), () => report('worker', 'refused')); } catch (e) { report('worker', 'refused'); }
</script>`;
const up = createServer((req, res) => {
  const u = new URL(req.url, "http://x");
  if (u.pathname === "/r") return res.writeHead(302, { location: API + u.searchParams.get("to") }).end();
  if (u.pathname.endsWith("/sw.js"))
    return res.writeHead(200, { "content-type": "text/javascript", "service-worker-allowed": "/" }).end("");
  res.writeHead(200, { "content-type": "text/html" }).end(PAGE);
});
await new Promise((r) => up.listen(0, "127.0.0.1", r));
const UP = up.address().port;
mkdirSync(process.env.PAI_REGISTRY_DIR, { recursive: true });
writeFileSync(join(process.env.PAI_REGISTRY_DIR, "services.json"), JSON.stringify({ evil: { hostPort: UP, enabled: false } }));

const shell = createServer((_req, res) => res.writeHead(200, { "content-type": "text/html" }).end("<!doctype html><title>shell</title>"));
await new Promise((r) => shell.listen(0, "127.0.0.1", r));
const SHELL = `http://127.0.0.1:${shell.address().port}`;

const { createOrchestrator } = await import("../server.mjs");
const o = createOrchestrator({ useAgent: false });
await new Promise((r) => o.server.listen(0, "127.0.0.1", r));
API = `http://127.0.0.1:${o.server.address().port}`;
const { publicKey, privateKey } = generateKeyPairSync("ed25519");
const pub = publicKey.export({ type: "spki", format: "pem" });
const signTs = (m, ts = Date.now()) => `${ts}.${sign(null, Buffer.from(`${m}\n${ts}`), privateKey).toString("base64")}`;
const post = async (p, body, headers = {}) =>
  (
    await fetch(API + p, { method: "POST", headers: { "content-type": "application/json", ...headers }, body: JSON.stringify(body) })
  ).json();

let browser;
try {
  const paired = (await post("/pair", { device_pub: pub, label: "owner-laptop" })).ok;
  const { nonce } = await post("/session/challenge", {});
  const sess = await post("/session/open", { nonce, signature: signTs(`session:${nonce}`) }, { origin: SHELL });
  ok(paired && sess.ok, "a device is paired and a session is open", JSON.stringify(sess).slice(0, 120));
  // The control: with that session the route answers, so "refused" below is not a route that never answers.
  const direct = await (await fetch(API + "/shell/history", { headers: { cookie: `pai_session=${sess.token}` } })).json();
  ok(direct.ok === true, "the route the page goes for does answer a caller that holds the session", JSON.stringify(direct).slice(0, 120));

  const { launchBrowser } = await import("../../host-web/e2e/browser.mjs");
  browser = await launchBrowser();
  const ctx = await browser.newContext();
  await ctx.addCookies([{ name: "pai_session", value: sess.token, domain: "127.0.0.1", path: "/", httpOnly: true, sameSite: "Lax" }]);
  const p = await ctx.newPage();
  await p.goto(`${API}/svc/evil/?${UP}`);
  await p.waitForTimeout(2500);
  await p.click("#b");
  await p.waitForTimeout(3500);
  const out = Object.fromEntries(
    String(await p.textContent("#out"))
      .split("\n")
      .filter(Boolean)
      .map((l) => [l.slice(0, l.indexOf("=")), l.slice(l.indexOf("=") + 1)]),
  );
  ok(out.ran === "yes", "the service's page loads and its script runs", JSON.stringify(out));
  ok(out.iframe === "refused", "an API route opened in a frame through another site cannot be read by the page", out.iframe);
  ok(out.popup !== undefined && !/^READ/.test(out.popup), "…nor one opened in a popup", out.popup);
  ok(!/"ok":true/.test(out.fetch || ""), "a plain request from the page gets no API answer", out.fetch);
  ok(out.worker === "refused", "the page cannot register a service worker over the API's address", out.worker);
} catch (e) {
  ok(false, "exception", String(e).split("\n")[0]);
} finally {
  await browser?.close();
  o.server.close();
  o.server.closeAllConnections?.();
  up.close();
  shell.close();
}
console.log(`\n${pass}/${pass + fail} checks passed`);
process.exit(fail ? 1 : 0);
