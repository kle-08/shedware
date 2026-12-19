// Thorough verify of the service data-API over a per-service unix socket (Part B). Stands up a temp
// entities DB + a data-socket bound to service "svc1" (grants: task only) — mirroring server.mjs
// openDataSocket — then runs a CONTAINER that POSTs through the mounted socket. Proves: a service
// writes USER data to the shared entity layer; it CANNOT exceed its grants; and it CANNOT impersonate
// another identity (socket = identity, body.app_id ignored). Needs rootless podman.
import { openDb } from "./storage/db.mjs";
import { makeEntities, ALL_GRANTS } from "./storage/entities.mjs";
import { createServer } from "node:http";
import { spawn } from "node:child_process";
import { mkdtempSync, writeFileSync, rmSync, mkdirSync, unlinkSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const results = [];
const check = (n, c, e = "") => {
  results.push(!!c);
  console.log(`${c ? "ok  " : "FAIL"}  ${n}${e ? "  — " + e : ""}`);
};
const sh = (cmd, args, timeout = 90000) =>
  new Promise((res) => {
    const p = spawn(cmd, args, { stdio: ["ignore", "pipe", "pipe"] });
    let o = "",
      e = "";
    p.stdout.on("data", (d) => (o += d));
    p.stderr.on("data", (d) => (e += d));
    const t = setTimeout(() => p.kill("SIGKILL"), timeout);
    p.on("close", (c) => (clearTimeout(t), res({ code: c, out: o, err: e })));
  });

const dbPath = join(tmpdir(), `pai-svcdata-${process.pid}.db`);
const db = openDb(dbPath);
const E = makeEntities(db._db);
const sockDir = mkdtempSync(join(tmpdir(), "pai-svcsock-"));
const sockPath = join(sockDir, "svc1.sock");
const clientDir = mkdtempSync(join(tmpdir(), "pai-svccli-"));
const clientJs = join(clientDir, "client.js");

// data-socket bound to svc1's grants (task only) — mirrors server.mjs openDataSocket exactly.
const GRANTS = { read: ["task"], write: ["task"], subscribe: [] };
const srv = createServer((req, res) => {
  const kind = req.url.slice("/data/".length).split("?")[0];
  const ch = [];
  req.on("data", (c) => ch.push(c));
  req.on("end", () => {
    let b = {};
    try {
      b = ch.length ? JSON.parse(Buffer.concat(ch).toString()) : {};
    } catch {
      /* not there or not valid JSON: keep the default */
    }
    // identity + grants come from the SOCKET (svc1), NOT body.app_id.
    const r =
      kind === "commit"
        ? E.commit({ actor: "service:svc1", grants: GRANTS, ops: b.ops })
        : kind === "query"
          ? E.query({ filter: b.filter, grants: GRANTS })
          : { ok: false };
    res.writeHead(200, { "content-type": "application/json" });
    res.end(JSON.stringify(r));
  });
});

try {
  E.seedCoreTypes();
  E.registerType({ name: "task", json_schema: { type: "object", required: ["title"] } });
  E.registerType({ name: "secret", json_schema: { type: "object" } });
  srv.listen(sockPath);
  await new Promise((r) => setTimeout(r, 200));

  writeFileSync(
    clientJs,
    `
const http=require("http");
const post=(p,body)=>new Promise(res=>{const d=JSON.stringify(body);const r=http.request({socketPath:"/run/pai/data.sock",path:p,method:"POST",headers:{"content-type":"application/json","content-length":Buffer.byteLength(d)}},x=>{let b="";x.on("data",c=>b+=c);x.on("end",()=>res(b))});r.on("error",e=>res('{"err":"'+e.message+'"}'));r.write(d);r.end();});
(async()=>{
  console.log("C1="+await post("/data/commit",{ops:[{kind:"create",type:"task",data:{title:"buy milk"}}]}));
  console.log("C2="+await post("/data/commit",{ops:[{kind:"create",type:"secret",data:{x:1}}]}));
  console.log("C3="+await post("/data/commit",{app_id:"admin",ops:[{kind:"create",type:"task",data:{title:"via-spoof"}}]}));
})();`,
  );

  const r = await sh("podman", [
    "run",
    "--rm",
    "-v",
    `${sockPath}:/run/pai/data.sock`,
    "-v",
    `${clientJs}:/client.js:ro`,
    "docker.io/library/node:20-alpine",
    "node",
    "/client.js",
  ]);
  const out = r.out;
  check(
    "service created a task (shared entity layer)",
    /C1=\{"ok":true/.test(out) || /C1=.*"ok":true/.test(out),
    out.split("\n").find((l) => l.startsWith("C1=")) || r.err.slice(-120),
  );
  check(
    "ungranted type REJECTED (grant enforced)",
    /C2=.*(no write grant|ok":false)/.test(out),
    out.split("\n").find((l) => l.startsWith("C2=")) || "",
  );

  // Host-side truth: tasks exist with provenance service:svc1 (NOT app:admin); no secret leaked.
  const tasks = E.query({ filter: { type: "task" }, grants: ALL_GRANTS }).items || [];
  check("tasks persisted in OS entity layer", tasks.length === 2, `count=${tasks.length}`);
  check(
    "provenance is service:svc1 (impersonation ignored)",
    tasks.every((t) => t.provenance.created_by === "service:svc1"),
    tasks.map((t) => t.provenance.created_by).join(","),
  );
  const secrets = E.query({ filter: { type: "secret" }, grants: ALL_GRANTS }).items || [];
  check("no ungranted 'secret' entity created", secrets.length === 0, `count=${secrets.length}`);
} finally {
  try {
    srv.close();
  } catch {
    /* best effort: nothing to do if it is already gone */
  }
  try {
    unlinkSync(sockPath);
  } catch {
    /* best effort: nothing to do if it is already gone */
  }
  rmSync(sockDir, { recursive: true, force: true });
  rmSync(clientDir, { recursive: true, force: true });
  rmSync(dbPath, { force: true });
  rmSync(dbPath + "-wal", { force: true });
  rmSync(dbPath + "-shm", { force: true });
}
const p = results.filter(Boolean).length;
console.log(`\n${p}/${results.length} checks passed`);
process.exit(p === results.length ? 0 : 1);
