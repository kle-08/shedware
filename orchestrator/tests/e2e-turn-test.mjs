// PAID (two real master calls, about $0.10). An isolated orchestrator, the real model, the MOCK builder: a talk-only
// turn, then a build request through handleSay → dispatch → build flow → the approval wait. Run by hand after
// touching master/turn.ts, master/dispatch.ts or build/flow.ts:  node orchestrator/tests/e2e-turn-test.mjs
import "./test-env.mjs"; // FIRST: throwaway folders + the write guard
import { mkdtempSync, mkdirSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
const DIR = mkdtempSync(join(tmpdir(), "pai-e2e-"));
for (const k of Object.keys(process.env)) if (k.startsWith("PAI_")) delete process.env[k];
Object.assign(process.env, {
  PAI_DATA_DIR: join(DIR, "data"),
  PAI_KEY_DIR: join(DIR, "keys"),
  PAI_WEB_APPS_DIR: join(DIR, "web-apps"),
  PAI_NO_SERVICES: "1",
});
mkdirSync(join(DIR, "data", "registry"), { recursive: true });
mkdirSync(join(DIR, "web-apps"), { recursive: true });
const { createOrchestrator } = await import("../server.mjs");
const o = createOrchestrator({ useAgent: false });
await new Promise((r) => o.server.listen(0, "127.0.0.1", r));
const base = `http://127.0.0.1:${o.server.address().port}`;
const post = async (p, b) =>
  (await fetch(base + p, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(b) })).json();
const get = async (p) => (await fetch(base + p)).json();
let pass = 0,
  total = 0;
const ok = (c, m) => {
  total++;
  if (c) pass++;
  console.log(`${c ? "ok  " : "FAIL"}  ${m}`);
};
try {
  const a = await post("/say", { text: "xin chào, mày là gì vậy?" });
  ok(a && typeof a.reply === "string" && a.reply.length > 5, `a talk-only turn answers: ${JSON.stringify(a).slice(0, 160)}`);
  const b = await post("/say", { text: "tạo cho tao một app ghi chú đơn giản tên là Sổ Tay, làm luôn đi không cần hỏi lại" });
  console.log("      plan:", JSON.stringify(b).slice(0, 300));
  const started = JSON.stringify(b).includes("create_app") || JSON.stringify(b).includes("design_app");
  ok(started, "a build request is dispatched (create_app or design_app)");
  for (let i = 0; i < 90; i++) {
    const s = await get("/builds");
    if (!(s.builds || []).length) break;
    await new Promise((r) => setTimeout(r, 2000));
  }
  const reg = await get("/registry");
  const apps = reg.apps || reg.items || reg || [];
  console.log("      registry:", JSON.stringify(reg).slice(0, 200));
  const hist = await get("/shell/history");
  const lines = (hist.items || hist.utterances || []).map((u) => (u.data ? u.data.text : u.text)).filter(Boolean);
  console.log("      chat tail:", JSON.stringify(lines.slice(-3)).slice(0, 400));
  const act = await get("/activity");
  console.log("      activity:", JSON.stringify((act.items || []).slice(0, 5).map((x) => `[${x.kind}] ${x.text}`)).slice(0, 500));
  ok(JSON.stringify(reg).length > 20 || lines.length >= 3, "the build ran to an outcome that reached the chat / registry");
} finally {
  o.server.close();
  o.server.closeAllConnections?.();
  try {
    rmSync(DIR, { recursive: true, force: true });
  } catch {}
}
console.log(`${pass}/${total}`);
process.exit(pass === total ? 0 : 1);
