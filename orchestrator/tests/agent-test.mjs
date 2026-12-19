// Smoke test for the REAL app-builder (claude -p). Builds a counter app from a
// free-text request and checks it passes verify + fuzz. Slow (agent + cargo).
import "./test-env.mjs"; // FIRST: throwaway folders + the write guard
import { ensureKeys } from "../security/keys.mjs";
import { openDb } from "../storage/db.mjs";
import { specFromRequest, specFromReport, agentBuilder } from "../build/builder.mjs";
import { process_ } from "../build/pipeline.mjs";
import { rmSync } from "node:fs";

ensureKeys();
const dbPath = "/tmp/pai-agent-test.db";
rmSync(dbPath, { force: true });
const db = openDb(dbPath);
const ctx = { db, specFromRequest, specFromReport, pending: new Map() };

const id = db.enqueue("create_app", "App đếm số: một thẻ hiện số hiện tại, nút + để tăng, nút − để giảm, lưu lại số khi mở lại");
console.log("running real agent builder (claude -p)… có thể mất vài phút");
const res = await process_(ctx, db.getRequest(id), agentBuilder);
console.log("STATUS:", res.status);
console.log("APP ID:", res.spec?.id);
console.log("CAPS:", JSON.stringify(res.caps || {}));
if (res.error) console.log("ERROR:", res.error);
db._db.close();
process.exit(res.status === "awaiting_approval" || res.status === "published" ? 0 : 1);
