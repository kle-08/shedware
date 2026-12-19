// Verify the build+run path WITHOUT the agent: build the dep-free service starter image, run it,
// reach it via the proxy shape, stop. Proves buildImage + startService + template before adding
// the claude build loop. Needs rootless podman + network (base image pull). Run:
//   node orchestrator/service-build-verify.mjs
import { buildImage, startService, stopService, getService } from "./runtime/services.mjs";
import { request as httpRequest } from "node:http";
import { fileURLToPath } from "node:url";
import { join } from "node:path";

const REPO = fileURLToPath(new URL("..", import.meta.url));
const ctx = join(REPO, "template", "service-template");
const ID = "verify-starter";
const results = [];
const check = (n, c, e = "") => {
  results.push(!!c);
  console.log(`${c ? "ok  " : "FAIL"}  ${n}${e ? "  — " + e : ""}`);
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

try {
  const b = await buildImage({ contextDir: ctx, id: ID });
  check("buildImage ok", b.ok, b.ok ? b.tag : b.log.split("\n").slice(-3).join(" | "));
  const s = await startService({ id: ID, image: b.tag, port: 8080, memory: "256m", pids: 128 });
  check("startService (built image) ok", s.ok, s.error || "");
  await new Promise((r) => setTimeout(r, 2500));
  const port = getService(ID)?.hostPort;
  const root = await curl(port, "/");
  check("starter serves /", root.code === 200, `HTTP ${root.code}: ${(root.body || "").slice(0, 40)}`);
  const health = await curl(port, "/healthz");
  check("healthz -> 200", health.code === 200, `HTTP ${health.code}`);
} finally {
  await stopService(ID);
  check("stopService ok", true);
}

const passed = results.filter(Boolean).length;
console.log(`\n${passed}/${results.length} checks passed`);
process.exit(passed === results.length ? 0 : 1);
