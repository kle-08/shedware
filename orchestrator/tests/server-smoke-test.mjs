// Starts an orchestrator on a temp data folder and calls every route that is safe to call blind (all GETs,
// and the POSTs that neither build nor call a model) with an empty body. For each it records the HTTP status,
// the `ok` flag and the keys of the answer, and compares with server-smoke.snapshot.json.
//
// This is the regression net for splitting server.mjs: a handler that lost an import or a dependency in a
// move answers 500 (or differently) here. `--update` rewrites the snapshot — only when a change is intended.
import "./test-env.mjs"; // FIRST: throwaway folders + the write guard
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync, rmSync, existsSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const HERE = join(dirname(fileURLToPath(import.meta.url)), ".."); // the orchestrator folder
const SNAP = join(HERE, "server-smoke.snapshot.json");
const DIR = mkdtempSync(join(tmpdir(), "pai-smoke-"));
for (const k of Object.keys(process.env)) if (k.startsWith("PAI_")) delete process.env[k];
Object.assign(process.env, {
  PAI_DATA_DIR: join(DIR, "data"),
  PAI_KEY_DIR: join(DIR, "keys"),
  PAI_WEB_APPS_DIR: join(DIR, "web-apps"),
  PAI_NO_SERVICES: "1",
  PAI_NET_MOCK: "1",
});

const GET = [
  "/skins",
  "/push/state",
  "/tasks",
  "/notifications",
  "/pending",
  "/service/list",
  "/vault",
  "/data/catalog",
  "/designs",
  "/shell/state",
  "/shell/history",
  "/settings/models",
  "/settings/provider",
  "/memory",
  "/connector/list",
  "/activity",
  "/building",
  "/builds",
  "/improve/candidates",
  "/improve/declutter",
  "/registry",
  "/app/versions",
  "/service/status?id=nope",
  "/service/state?id=nope",
  "/app-media/nope/x.png",
  "/no-such-route",
];
const POST = [
  "/upload",
  "/file/upload-to-app",
  "/file/upload-init",
  "/file/upload-part",
  "/file/upload-complete",
  "/file/upload-abort",
  "/app-media-url",
  "/file/delete",
  "/push/timing",
  "/tasks/decide",
  "/tasks/set",
  "/presence",
  "/notifications/read",
  "/notify/app",
  "/push/source",
  "/push/subscribe",
  "/push/unsubscribe",
  "/secret/delete",
  "/secret/set",
  "/approvals",
  "/data/query",
  "/data/get",
  "/data/commit",
  "/app/kv/get",
  "/app/kv/set",
  "/data/list",
  "/data/manage",
  "/design/save",
  "/design/get",
  "/design/delete",
  "/design/promote",
  "/shell/query",
  "/workspace",
  "/shell/commit",
  "/ai/ask",
  "/net/get",
  "/net/post",
  "/net/request",
  "/schedule/run",
  "/settings/models",
  "/settings/provider/set",
  "/settings/provider/check",
  "/settings/provider/try",
  "/memory",
  "/file/put",
  "/file/get",
  "/file/del",
  "/file/list",
  "/bucket/get",
  "/bucket/put",
  "/bucket/list",
  "/bucket-media-url",
  "/connector/register",
  "/connector/tools",
  "/connector/remove",
  "/bucket/register",
  "/connector/op",
  "/connector/try",
  "/context/get",
  "/context/approve",
  "/build/cancel",
  "/build/amend",
  "/usage/open",
  "/app/revert",
  "/reports",
  "/delete",
  "/purge",
  "/skin/apply",
  "/skin/delete",
  "/service/stop",
  "/push/test",
  "/backup/run",
];

// (the data folder is NOT created here: the orchestrator must cope with a folder that does not exist yet)
const { createOrchestrator } = await import("../server.mjs");
const o = createOrchestrator({ useAgent: false });
await new Promise((r) => o.server.listen(0, "127.0.0.1", r));
const base = `http://127.0.0.1:${o.server.address().port}`;

const call = async (method, path) => {
  try {
    const res = await fetch(base + path, method === "POST" ? { method, headers: { "content-type": "application/json" }, body: "{}" } : {});
    const text = await res.text();
    let shape = "(not JSON)";
    try {
      const j = JSON.parse(text);
      shape = Array.isArray(j) ? "[array]" : `ok=${j.ok === undefined ? "-" : j.ok} keys=${Object.keys(j).sort().join(",")}`;
    } catch {}
    return `${res.status} ${shape}`;
  } catch (e) {
    return `NO ANSWER (${String(e.cause?.code || e.message).slice(0, 40)})`;
  }
};
const got = {};
for (const p of GET) got[`GET ${p}`] = await call("GET", p);
for (const p of POST) got[`POST ${p}`] = await call("POST", p);
o.server.close();
o.server.closeAllConnections?.();
try {
  rmSync(DIR, { recursive: true, force: true });
} catch {}

if (process.argv.includes("--update") || !existsSync(SNAP)) {
  writeFileSync(SNAP, JSON.stringify(got, null, 1) + "\n");
  console.log(`wrote ${Object.keys(got).length} routes to the snapshot`);
  process.exit(0);
}
const want = JSON.parse(readFileSync(SNAP, "utf8"));
let bad = 0;
for (const k of new Set([...Object.keys(want), ...Object.keys(got)]))
  if (want[k] !== got[k]) {
    bad++;
    console.log(`FAIL  ${k}\n        was: ${want[k]}\n        now: ${got[k]}`);
  }
console.log(`${bad ? "FAIL" : "ok  "}  ${Object.keys(got).length - bad}/${Object.keys(got).length} routes answer as in the snapshot`);
process.exit(bad ? 1 : 0);
