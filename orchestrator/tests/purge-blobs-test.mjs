// What a wipe removes from the file store (storage/purge.mjs): uploads, app and shared files, and the previews
// of uploaded images — a preview is a small copy of the image, so it must not outlive it. Backups stay.
// Runs on the throwaway local store.   node orchestrator/tests/purge-blobs-test.mjs
import "./test-env.mjs"; // FIRST: throwaway folders + the write guard
import { tmpdir } from "node:os";
import { loadR2, put, getBytes } from "../storage/r2.mjs";
import { WIPED_PREFIXES, wipeBlobs } from "../storage/purge.mjs";
import { thumbKey } from "../files/thumbs.ts";

let pass = 0,
  total = 0;
const ok = (c, m, extra = "") => {
  total++;
  if (c) pass++;
  console.log(`${c ? "ok  " : "FAIL"}  ${m}${c || !extra ? "" : "  — " + extra}`);
};

const cfg = loadR2();
if (!cfg?.local || !String(cfg.dir).startsWith(tmpdir())) {
  console.log(`FAIL  this test only runs on a throwaway local store, got ${JSON.stringify(cfg?.dir || cfg?.bucket || null)}`);
  process.exit(1);
}
const has = async (k) => (await getBytes(cfg, k)).ok;
const keys = [
  "uploads/ent_A",
  thumbKey("uploads/ent_A"),
  thumbKey("uploads/ent_A.v2"),
  "apps/notes/cover.b64",
  "shared/photo/x",
  "backups/pai-1.json",
];
for (const k of keys) await put(cfg, k, Buffer.from("x"));
ok((await Promise.all(keys.map(has))).every(Boolean), "the files are in the store");
ok(WIPED_PREFIXES.includes(thumbKey("")), "previews are on the list of what a wipe removes", WIPED_PREFIXES.join(", "));
const { files: n } = await wipeBlobs();
ok(n === 5, "a wipe removes uploads, app files, shared files and previews", `removed ${n}`);
ok(!(await has(thumbKey("uploads/ent_A"))) && !(await has(thumbKey("uploads/ent_A.v2"))), "no preview of a wiped image is left");
ok(await has("backups/pai-1.json"), "backups are kept");

console.log(`\n${pass}/${total} checks passed`);
process.exit(pass === total ? 0 : 1);
