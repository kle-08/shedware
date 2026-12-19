// Two builds in parallel must both finish without blocking each other (separate
// target dirs from the pool), and the event loop must stay responsive.
import "./test-env.mjs"; // FIRST: throwaway folders + the write guard
import { ensureKeys } from "../security/keys.mjs";
import { openDb } from "../storage/db.mjs";
import { specFromRequest, specFromReport, mockBuilder } from "../build/builder.mjs";
import { process_ } from "../build/pipeline.mjs";
import { rmSync } from "node:fs";

ensureKeys();
const dbPath = "/tmp/pai-conc-test.db";
rmSync(dbPath, { force: true });
const db = openDb(dbPath);
const ctx = { db, specFromRequest, specFromReport, pending: new Map() };

// Heartbeat proves the event loop is not blocked during the builds.
let beats = 0;
const hb = setInterval(() => beats++, 100);

const r1 = db.enqueue("create_app", "App một");
const r2 = db.enqueue("create_app", "App hai");
const t0 = Date.now();
const [a, b] = await Promise.all([process_(ctx, db.getRequest(r1), mockBuilder), process_(ctx, db.getRequest(r2), mockBuilder)]);
const elapsed = Date.now() - t0;
clearInterval(hb);

const ok = a.status === "awaiting_approval" && b.status === "awaiting_approval" && a.spec.id !== b.spec.id && beats > 3;
console.log(`a=${a.spec.id} b=${b.spec.id} elapsed=${elapsed}ms heartbeats=${beats}`);
console.log(ok ? "ok   two parallel builds finished, loop stayed responsive" : "FAIL");
db._db.close();
rmSync(dbPath, { force: true });
process.exit(ok ? 0 : 1);
