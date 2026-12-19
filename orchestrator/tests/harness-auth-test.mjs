// The playthrough harness (tools/playthrough/playthrough.mjs) is the owner's device for a throwaway instance: it installs
// its key as the paired device, signs in, and signs owner actions. This checks those pieces (tools/playthrough/flow-trace.mjs)
// against a real orchestrator with sign-in ON — the harness itself needs Docker and paid model calls.
import "./test-env.mjs"; // FIRST: throwaway folders + the write guard
import { generateKeyPairSync, createPrivateKey, sign as rawSign } from "node:crypto";
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const DIR = mkdtempSync(join(tmpdir(), "pai-harness-"));
for (const k of Object.keys(process.env)) if (k.startsWith("PAI_")) delete process.env[k];
Object.assign(process.env, {
  PAI_DATA_DIR: join(DIR, "data"),
  PAI_KEY_DIR: join(DIR, "keys"),
  PAI_WEB_APPS_DIR: join(DIR, "web", "apps"),
  PAI_NO_SERVICES: "1",
});
mkdirSync(join(DIR, "data", "registry"), { recursive: true });
mkdirSync(join(DIR, "web", "apps"), { recursive: true });
const { publicKey, privateKey } = generateKeyPairSync("ed25519", {
  publicKeyEncoding: { type: "spki", format: "pem" },
  privateKeyEncoding: { type: "pkcs8", format: "pem" },
});
// What the harness does at boot: its key is the paired device.
writeFileSync(join(DIR, "data", "registry", "device.pub"), publicKey);

const { createFlowTrace, deviceSigner, openSession } = await import("../../tools/playthrough/flow-trace.mjs");
const { createOrchestrator } = await import("../server.mjs");
const o = createOrchestrator({ useAgent: false });
await new Promise((r) => o.server.listen(0, "127.0.0.1", r));
const base = `http://127.0.0.1:${o.server.address().port}`;
let pass = 0,
  fail = 0;
const ok = (c, m, extra = "") => {
  console.log(`${c ? "ok  " : "FAIL"}  ${m}${c || !extra ? "" : "  — " + extra}`);
  c ? pass++ : fail++;
};
try {
  const health = await (await fetch(base + "/health")).json();
  ok(
    health.ok && health.paired && health.auth,
    "the instance is paired with the harness's key and asks for sign-in",
    JSON.stringify(health),
  );
  ok((await fetch(base + "/building")).status === 401, "without a session the harness's first call would be refused");

  const sign = deviceSigner(privateKey);
  const auth = { token: "" };
  const flow = createFlowTrace(base, { headers: () => (auth.token ? { authorization: `Bearer ${auth.token}` } : {}) });
  let refused = false;
  await flow.follow().catch(() => (refused = true));
  ok(refused, "the event stream refuses a recorder that has not signed in (it used to be read as an empty stream)");
  auth.token = await openSession(base, sign);
  ok(typeof auth.token === "string" && auth.token.length > 20, "signing in gives a session token");
  const building = await flow.api("/building");
  ok(Array.isArray(building.building), "with the token, the recorder's calls are answered", JSON.stringify(building).slice(0, 80));
  await flow.follow();
  o.broadcast({ type: "probe-event", n: 1 });
  ok(!!(await flow.waitEvent((ev) => ev.type === "probe-event", 5)), "…and it receives the event stream");
  await flow.snapshot();
  ok(
    flow.trace.some((e) => e.k === "state" && Array.isArray(e.apps)),
    "the end-of-run snapshot is read",
  );

  // Owner actions: a timed signature is accepted, the old bare one is not, and one signature works once.
  const del = (signature) => flow.api("/delete", { app_id: "no-such-app", signature });
  const good = await del(sign("delete:no-such-app"));
  ok(!/signature/i.test(String(good.error || "")), "a signed owner action passes the signature check", JSON.stringify(good).slice(0, 120));
  const bare = rawSign(null, Buffer.from("delete:no-such-app"), createPrivateKey(privateKey)).toString("base64");
  ok(/signature/i.test(String((await del(bare)).error || "")), "the old signature format (no time) is refused");
  const once = sign("delete:no-such-app");
  await del(once);
  ok(/signature/i.test(String((await del(once)).error || "")), "the same signature is not accepted twice");
  let wrongKey = "";
  const other = generateKeyPairSync("ed25519", {
    publicKeyEncoding: { type: "spki", format: "pem" },
    privateKeyEncoding: { type: "pkcs8", format: "pem" },
  });
  await openSession(base, deviceSigner(other.privateKey)).catch((e) => (wrongKey = String(e.message)));
  ok(/could not sign in/.test(wrongKey), "a key that is not paired cannot sign in", wrongKey);

  // Found by the playthrough: restoring an app and pinning it gave two tiles of the same app.
  {
    const { createShellLayout } = await import("../shell/layout.ts");
    const { ALL_GRANTS } = await import("../storage/entities.mjs");
    const E = o.entities;
    if (!E.workspaces().length)
      E.commit({
        actor: "owner",
        grants: ALL_GRANTS,
        ops: [{ kind: "create", type: "workspace", data: { name: "Home", kind: "home", panels: [] } }],
      });
    const layout = createShellLayout({
      db: o.db,
      entities: E,
      storedLang: () => "vi",
      syncLang: () => 0,
      LAYOUT_TYPES: new Set(["workspace", "shell"]),
      broadcast: () => {},
      tx: (k) => k,
    });
    const tiles = () =>
      E.workspaces()
        .flatMap((w) => w.data.panels || [])
        .filter((p) => p.source?.app === "weather");
    layout.addWidget({ tool: "add_widget", app: "weather", title: "Weather" });
    layout.addWidget({ tool: "add_widget", app: "weather", title: "Weather", size: "wide" });
    ok(
      tiles().length === 1 && tiles()[0].size === "wide",
      "adding an app's widget twice keeps one tile (and takes the new size)",
      JSON.stringify(tiles()),
    );
    const counters = () =>
      E.workspaces()
        .flatMap((w) => w.data.panels || [])
        .filter((p) => p.source?.type === "note").length;
    const had = counters();
    layout.addWidget({ tool: "add_widget", kind: "count", type: "note" });
    layout.addWidget({ tool: "add_widget", kind: "count", type: "note" });
    ok(counters() === had + 2, "data tiles are not merged: two counters can sit side by side");
  }
} catch (e) {
  ok(
    false,
    "exception",
    String((e && e.stack) || e)
      .split("\n")
      .slice(0, 2)
      .join(" "),
  );
} finally {
  o.server.close();
  o.server.closeAllConnections?.();
  rmSync(DIR, { recursive: true, force: true });
}
console.log(`${pass}/${pass + fail} checks passed`);
process.exit(fail ? 1 : 0);
