// Service-tier MVP verify (needs rootless podman + network for the first pull). Starts a real
// service container via services.mjs, proves: direct container reachable, proxy shape works,
// isolation (no host-fs/secret in the container), resource caps applied, then stops.
// Run: node orchestrator/service-verify.mjs
import { startService, stopService, statusService, getService } from "./runtime/services.mjs";
import { spawn } from "node:child_process";
import { join } from "node:path";
import { userInfo } from "node:os";
import { paths } from "./config/paths.ts";
import { createServer, request as httpRequest } from "node:http";

const results = [];
const check = (name, cond, extra = "") => {
  results.push(!!cond);
  console.log(`${cond ? "ok  " : "FAIL"}  ${name}${extra ? "  — " + extra : ""}`);
};
const curl = (port, path = "/") =>
  new Promise((res) => {
    const r = httpRequest({ host: "127.0.0.1", port, path, method: "GET" }, (x) => {
      let b = "";
      x.on("data", (d) => (b += d));
      x.on("end", () => res({ code: x.statusCode, body: b }));
    });
    r.on("error", (e) => res({ code: 0, err: String(e) }));
    r.end();
  });
const sh = (cmd, args) =>
  new Promise((res) => {
    const p = spawn(cmd, args, { stdio: ["ignore", "pipe", "pipe"] });
    let o = "",
      e = "";
    p.stdout.on("data", (d) => (o += d));
    p.stderr.on("data", (d) => (e += d));
    p.on("close", (c) => res({ code: c, out: o, err: e }));
  });

const ID = "verify-sample";
// A throwaway proxy mirroring server.mjs proxyToService — proves the proxy shape end-to-end.
let proxy;
try {
  const started = await startService({ id: ID, image: "nginx:alpine", port: 80, memory: "128m", pids: 64 });
  check("startService ok", started.ok, started.error || "");
  const svc = getService(ID);
  check("hostPort allocated", !!svc?.hostPort, String(svc?.hostPort));

  await new Promise((r) => setTimeout(r, 2500)); // let nginx come up
  const direct = await curl(svc.hostPort);
  check("container reachable (direct hostPort)", direct.code === 200, `HTTP ${direct.code}`);

  // Proxy shape: /svc/<id>/ → forward to the container.
  proxy = createServer((req, rq) => {
    const path = req.url.replace(/^\/svc\/[^/]+/, "") || "/";
    const up = httpRequest(
      { host: "127.0.0.1", port: svc.hostPort, method: req.method, path, headers: { ...req.headers, host: `127.0.0.1:${svc.hostPort}` } },
      (r) => {
        rq.writeHead(r.statusCode, r.headers);
        r.pipe(rq);
      },
    );
    up.on("error", () => {
      rq.writeHead(502);
      rq.end("x");
    });
    req.pipe(up);
  });
  const pport = await new Promise((r) => proxy.listen(0, "127.0.0.1", () => r(proxy.address().port)));
  const viaProxy = await curl(pport, `/svc/${ID}/`);
  check("reachable via proxy /svc/<id>/", viaProxy.code === 200, `HTTP ${viaProxy.code}`);

  // Isolation: the container must NOT see the host fs / owner secrets.
  const sec = await sh("podman", ["exec", `pai-svc-${ID}`, "sh", "-c", `cat ${join(paths.keyDir(), "secrets.json")} 2>&1`]);
  check(
    "container can't read owner secret",
    // error-text-ok: the shell's own words inside the container (a verify script, not a decision of the OS)
    /No such file|not found|can't open/i.test(sec.out + sec.err),
    (sec.out + sec.err).split("\n")[0],
  );
  const home = await sh("podman", ["exec", `pai-svc-${ID}`, "ls", "-A", "/home"]);
  check("container /home has no owner data", !home.out.includes(userInfo().username), home.out.trim() || "(empty)");

  // Resource caps applied.
  const insp = await sh("podman", ["inspect", `pai-svc-${ID}`, "--format", "{{.HostConfig.Memory}}|{{.HostConfig.PidsLimit}}"]);
  check("resource caps applied", /134217728\|64/.test(insp.out.trim()), insp.out.trim());

  const st = await statusService(ID);
  check("status=running", st.running, st.status);
} finally {
  try {
    proxy?.close();
  } catch {
    /* best effort: nothing to do if it is already gone */
  }
  const stopped = await stopService(ID);
  check("stopService ok", stopped.ok);
}

const passed = results.filter(Boolean).length;
console.log(`\n${passed}/${results.length} checks passed`);
process.exit(passed === results.length ? 0 : 1);
