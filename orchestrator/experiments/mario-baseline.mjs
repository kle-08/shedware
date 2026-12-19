// One-shot baseline: have the real agent (Sonnet) write a Mario platformer,
// seeded from the Flappy canvas template, build+verify, and install it so we can
// screenshot it. No feedback loop yet — this is the "where do we start" probe.
import { ensureKeys } from "../security/keys.mjs";
import { openDb } from "../storage/db.mjs";
import { specFromRequest, specFromReport, agentBuilder } from "../build/builder.mjs";
import { buildSignPublish } from "../build/pipeline.mjs";
import { rmSync } from "node:fs";

ensureKeys();
rmSync("/tmp/pai-mario.db", { force: true });
const db = openDb("/tmp/pai-mario.db");
const ctx = { db, specFromRequest, specFromReport, pending: new Map() };

const MARIO =
  "Game Mario đi cảnh ngang: nhân vật chạy và nhảy, có trọng lực, va chạm với các bệ/gạch (không rơi xuyên), vài con goomba đi qua lại (giẫm lên thì diệt, chạm ngang thì chết), xu để ăn cộng điểm, camera cuộn ngang theo nhân vật, có cờ đích để thắng. Điều khiển: chạm nửa trái màn để đi trái, nửa phải để đi phải, chạm vùng phía trên để nhảy. Có màn thắng và thua, chạm để chơi lại.";

const spec = specFromRequest({ kind: "create_app", text: MARIO }, undefined);
console.log("spec.id:", spec.id, "| template:", spec.template, "| caps:", JSON.stringify(spec.capabilities));
console.log("đang cho Sonnet viết Mario (one-shot)…");
const t0 = Date.now();
const r = await buildSignPublish(ctx, spec, agentBuilder, "owner");
console.log("elapsed:", Math.round((Date.now() - t0) / 1000) + "s");
console.log("RESULT:", r.ok ? "built + installed" : "FAILED");
if (!r.ok) console.log("ERROR:", r.error);
else console.log("APP ID:", r.spec.id);
db._db.close();
process.exit(r.ok ? 0 : 1);
