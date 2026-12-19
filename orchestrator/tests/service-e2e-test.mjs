// The service tier, end to end, for real (paid: one master turn and one build by the real agent; needs rootless
// podman). A throwaway orchestrator on temp folders: the owner asks for a small backend service, the master
// starts the build, the build waits for approval, the owner signs it, the container starts, and a request
// through the OS's proxy reaches it. Then everything this test made is removed from podman.
// Nothing of the owner's is touched: temp data, keys and apps folders (test-env.mjs), a service name of its own.
// Run: node orchestrator/tests/service-e2e-test.mjs
import "./test-env.mjs"; // FIRST: throwaway folders + the write guard
import { generateKeyPairSync } from "node:crypto";
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { spawnSync } from "node:child_process";

let pass = 0,
  fail = 0;
const ok = (c, m, extra = "") => {
  console.log(`${c ? "ok  " : "FAIL"}  ${m}${c || !extra ? "" : "  — " + extra}`);
  c ? pass++ : fail++;
};
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const podman = (...a) => spawnSync("podman", a, { encoding: "utf8" });

if (podman("--version").status !== 0) {
  console.log("skip  rootless podman is not available here");
  process.exit(0);
}
process.env.PAI_AUTH = "off"; // no sessions: this test is the owner; approvals are still device-signed
process.env.PAI_NO_SERVICES = "1"; // never resume anyone's services from this orchestrator
process.env.PAI_FIRST_LANG = "en"; // a test box is always in English

const ID = `svc-e2e-${process.pid}`;
const { paths } = await import("../config/paths.ts");
mkdirSync(paths.registry(), { recursive: true });
const { publicKey, privateKey } = generateKeyPairSync("ed25519", {
  publicKeyEncoding: { type: "spki", format: "pem" },
  privateKeyEncoding: { type: "pkcs8", format: "pem" },
});
writeFileSync(paths.registry("device.pub"), publicKey); // this test's key is the paired device
const { deviceSigner } = await import("../../tools/playthrough/flow-trace.mjs");
const sign = deviceSigner(privateKey);
const { createOrchestrator } = await import("../server.mjs");
const o = createOrchestrator({ useAgent: true });
await new Promise((r) => o.server.listen(0, "127.0.0.1", r));
const base = `http://127.0.0.1:${o.server.address().port}`;
const api = async (path, body) =>
  (
    await fetch(base + path, body ? { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) } : {})
  ).json();

try {
  const said = await api("/say", {
    text: `Build me a small backend service named "${ID}" (use exactly that name). It answers GET /count?text=... with JSON {"words": <the number of words in text>}. Nothing else — no settings, no secrets, no data.`,
  });
  const tools = (said.actions || []).map((a) => a.tool);
  ok(tools.includes("create_service"), "the master starts a service build for the request", JSON.stringify(tools));

  // The build runs in the background and ends as an approval waiting for the owner.
  let pend = null;
  for (let i = 0; i < 180 && !pend; i++) {
    await sleep(5000);
    pend = ((await api("/pending")).pending || []).find((p) => p.kind === "service" && p.name === ID) || null;
    if (!pend && i > 10 && !((await api("/builds")).builds || []).length) break;
  }
  ok(!!pend, "the build ends waiting for the owner's approval, with its envelope");
  if (pend) {
    const env = pend.envelope || {};
    ok(
      Array.isArray(env.secrets) && !env.secrets.length && !env.data,
      "the envelope asks for nothing it was not asked for",
      JSON.stringify(env),
    );
    const forged = await api("/approvals", {
      request_id: pend.request_id,
      decision: "approve",
      signature: sign(`${pend.request_id}:wrong:approve`),
    });
    ok(!forged.ok, "a signature over something else does not start it");
    const r = await api("/approvals", {
      request_id: pend.request_id,
      decision: "approve",
      signature: sign(`${pend.request_id}:${pend.bundleHash}:approve`),
    });
    ok(r.ok, "the owner's signature starts it", r.error || "");
    let st = null;
    for (let i = 0; i < 30; i++) {
      st = await api(`/service/status?id=${encodeURIComponent(ID)}`);
      if (st && st.running) break;
      await sleep(2000);
    }
    ok(!!(st && st.running), "its container is running", JSON.stringify(st).slice(0, 160));
    // Through the OS's proxy, like an app or the shell would.
    let answer = null;
    for (let i = 0; i < 15 && !answer; i++) {
      try {
        const res = await fetch(`${base}/svc/${ID}/count?text=${encodeURIComponent("one two three four")}`);
        if (res.ok) answer = await res.json();
      } catch {
        /* still starting */
      }
      if (!answer) await sleep(2000);
    }
    ok(answer && Number(answer.words) === 4, "a request through /svc/ reaches it and gets the right answer", JSON.stringify(answer));
    const inspect = podman("inspect", `pai-svc-${ID}`, "--format", "{{json .HostConfig.PortBindings}} {{.HostConfig.NetworkMode}}");
    ok(
      /127\.0\.0\.1/.test(inspect.stdout) && !/0\.0\.0\.0/.test(inspect.stdout),
      "it listens on this machine only",
      inspect.stdout.trim().slice(0, 160),
    );
    const stop = await api("/service/stop", { id: ID });
    ok(stop.ok !== false, "it stops on request", JSON.stringify(stop).slice(0, 120));
  }
} catch (e) {
  ok(false, "exception", String((e && e.stack) || e).slice(0, 300));
} finally {
  // Everything this test made in podman: the container, its data volume, its images.
  podman("rm", "-f", `pai-svc-${ID}`);
  podman("volume", "rm", "-f", `pai-svc-${ID}-data`);
  const imgs = podman("images", "--format", "{{.Repository}}:{{.Tag}}")
    .stdout.split("\n")
    .filter((l) => l.startsWith(`localhost/pai-${ID}:`));
  for (const im of imgs) podman("rmi", "-f", im);
  const left = podman("ps", "-a", "--format", "{{.Names}}")
    .stdout.split("\n")
    .filter((n) => n.includes(ID));
  console.log(`(cleaned up: ${imgs.length} image(s); ${left.length} container(s) left)`);
  o.server.close();
  o.server.closeAllConnections?.();
}
console.log(`\n${pass}/${pass + fail} checks passed`);
process.exit(fail ? 1 : 0);
