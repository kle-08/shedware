// Verify the DETERMINISTIC service-security guarantees with REAL podman containers:
//  1. egress deny-default   — a service on the internal network has NO raw internet.
//  2. inbound still works    — the orchestrator can still reach it (proven in service-verify).
//  3. secrets mediated       — only env explicitly injected is present inside the container.
//  4. envelope parsing       — parseEnvelope reads data/secrets/net from service.toml (pure).
// Run: node orchestrator/service-security-verify.mjs   (needs rootless podman + nginx:alpine)
import { spawn } from "node:child_process";
import { mkdtempSync, writeFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  startService,
  stopService,
  statusService,
  ensureNetwork,
  podmanReady,
  SVC_NETWORK,
  SERVICE_CATALOG,
  catalogEntry,
} from "./runtime/services.mjs";
import { parseEnvelope } from "./build/service-build.mjs";

let pass = 0,
  fail = 0;
const ok = (n, c, x = "") => {
  c ? pass++ : fail++;
  console.log(`${c ? "✓" : "✗ FAIL"}  ${n}${c ? "" : "  " + x}`);
};
const podman = (args, ms = 30000) =>
  new Promise((res) => {
    const p = spawn("podman", args, { stdio: ["ignore", "pipe", "pipe"] });
    let out = "",
      err = "";
    p.stdout.on("data", (d) => (out += d));
    p.stderr.on("data", (d) => (err += d));
    const t = setTimeout(() => p.kill("SIGKILL"), ms);
    p.on("close", (code) => (clearTimeout(t), res({ ok: code === 0, out: out.trim(), err: err.trim() })));
    p.on("error", (e) => (clearTimeout(t), res({ ok: false, err: String(e) })));
  });

// 4) parseEnvelope — pure, no podman.
const d = mkdtempSync(join(tmpdir(), "pai-env-"));
writeFileSync(
  join(d, "service.toml"),
  [
    "port = 8080",
    "[capabilities.data]",
    'read = ["note"]',
    'write = ["note","task"]',
    "[capabilities.secrets]",
    'env = ["BANK_API_KEY"]',
    "[capabilities.net]",
    'hosts = ["api.bank.com"]',
  ].join("\n"),
);
const env = parseEnvelope(d);
rmSync(d, { recursive: true, force: true });
ok("parseEnvelope data.read", JSON.stringify(env.data?.read) === '["note"]', JSON.stringify(env.data));
ok("parseEnvelope data.write", JSON.stringify(env.data?.write) === '["note","task"]');
ok("parseEnvelope secrets", JSON.stringify(env.secrets) === '["BANK_API_KEY"]', JSON.stringify(env.secrets));
ok("parseEnvelope net hosts", JSON.stringify(env.net) === '["api.bank.com"]', JSON.stringify(env.net));
const empty = (() => {
  const x = mkdtempSync(join(tmpdir(), "pai-env2-"));
  writeFileSync(join(x, "service.toml"), "port = 8080\n");
  const e = parseEnvelope(x);
  rmSync(x, { recursive: true, force: true });
  return e;
})();
ok("parseEnvelope empty → no grants", empty.data === null && empty.secrets.length === 0 && empty.net.length === 0);

const ID = "sec-verify";
const run = async () => {
  if (!(await podmanReady())) {
    console.log("\n(podman not available — skipping live container checks)");
    return;
  }
  ok("ensureNetwork creates internal net", await ensureNetwork());
  // Start a service WITH a secret injected (as launchApprovedService would), on the internal net.
  const s = await startService({
    id: ID,
    image: "nginx:alpine",
    port: 80,
    memory: "128m",
    pids: 64,
    env: { PAI_GRANTED_SECRET: "s3cr3t" },
  });
  ok("startService ok (internal net)", s.ok, s.error || "");
  await new Promise((r) => setTimeout(r, 1500));
  try {
    const st = await statusService(ID);
    ok("service running", st.running, st.status);
    ok(
      "on internal network",
      (await podman(["inspect", `pai-svc-${ID}`, "--format", "{{json .NetworkSettings.Networks}}"])).out.includes(SVC_NETWORK),
    );
    // 1) egress: from INSIDE the container, the internet must be unreachable.
    const eg = await podman(["exec", `pai-svc-${ID}`, "sh", "-c", "wget -T4 -qO- http://1.1.1.1 >/dev/null 2>&1 && echo YES || echo NO"]);
    ok("egress BLOCKED (no raw internet)", eg.out.trim().endsWith("NO"), eg.out + eg.err);
    // 3) secrets: the granted one is present; a non-granted name is absent.
    const sec = await podman(["exec", `pai-svc-${ID}`, "printenv", "PAI_GRANTED_SECRET"]);
    ok("granted secret injected", sec.ok && sec.out.trim() === "s3cr3t", sec.out);
    const nos = await podman(["exec", `pai-svc-${ID}`, "printenv", "PAI_OTHER_SECRET"]);
    ok("non-granted secret ABSENT", !nos.ok || !nos.out.trim(), nos.out);
  } finally {
    const stopped = await stopService(ID);
    ok("stopService ok (robust teardown)", stopped.ok);
  }

  // Level 1 backing store (Redis): stand up the catalog image + reach it container-to-container.
  ok("catalog has redis", !!catalogEntry("redis"));
  const RID = "redis-bk";
  const redis = SERVICE_CATALOG.redis;
  const rs = await startService({ id: RID, image: redis.image, port: redis.port, dataPath: redis.dataPath, memory: "128m" });
  ok("catalog redis starts", rs.ok, rs.error || "");
  await new Promise((r) => setTimeout(r, 2500));
  try {
    const st = await statusService(RID);
    ok("redis running", st.running, st.status);
    // Another container on the internal net reaches redis BY NAME (pai-svc-<id>) — the backing-store pattern.
    const ping = await podman(["run", "--rm", "--network", SVC_NETWORK, redis.image, "redis-cli", "-h", `pai-svc-${RID}`, "ping"], 60000);
    ok("reachable container-to-container (redis PING→PONG)", /PONG/i.test(ping.out), ping.out + ping.err);
    // …but redis itself still can't reach the internet.
    const eg = await podman(
      ["exec", `pai-svc-${RID}`, "sh", "-c", "wget -T4 -qO- http://1.1.1.1 >/dev/null 2>&1 && echo YES || echo NO"],
      20000,
    );
    ok("backing store has no egress", eg.out.trim().endsWith("NO"), eg.out);
  } finally {
    await stopService(RID);
  }
};

await run();
console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
