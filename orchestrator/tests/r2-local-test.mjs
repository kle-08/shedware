// Tests for the local-FS blob fallback (r2.mjs) — the backend an OSS install uses with no Cloudflare.
// Exercises the full op surface against a temp dir: put/get/getBytes/head/getRange/getStream round-trip,
// content-type sidecar, list (XML <Key> compat), multipart stitch, delete, and key-traversal safety.
import "./test-env.mjs"; // FIRST: throwaway folders + the write guard
import { mkdtempSync, rmSync, existsSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Readable } from "node:stream";
import {
  put,
  get,
  getBytes,
  del,
  head,
  getRange,
  getStream,
  list,
  createMultipart,
  uploadPart,
  completeMultipart,
} from "../storage/r2.mjs";

let pass = 0,
  fail = 0;
const ok = (n, c, x = "") => {
  c ? pass++ : fail++;
  console.log(`${c ? "✓" : "✗ FAIL"}  ${n}${c ? "" : "  → " + x}`);
};
const readWeb = async (webStream) => {
  const chunks = [];
  for await (const c of Readable.fromWeb(webStream)) chunks.push(c);
  return Buffer.concat(chunks);
};

const dir = mkdtempSync(join(tmpdir(), "pai-blob-"));
const cfg = { local: true, dir };
// NOTE: loadR2()'s fallback SELECTION isn't unit-tested here — it reads the real vault
// (~/.config/pai-os/secrets.json), so on a dev machine with R2 configured it returns the live config,
// and asserting against it would be machine-dependent AND could print real creds. The selection is a
// one-line branch (covered by reading the code); below tests the local BACKEND directly via cfg.local.
try {
  // ── round-trip: put → get/getBytes/head ──
  const pr = put(cfg, "uploads/a.txt", "hello world", "text/plain");
  ok("P1 put ok", pr.ok && pr.status === 200);
  ok("P2 get text", get(cfg, "uploads/a.txt").body === "hello world");
  const gb = getBytes(cfg, "uploads/a.txt");
  ok("P3 getBytes + content-type sidecar", gb.ok && gb.bytes.toString() === "hello world" && gb.contentType === "text/plain");
  const h = head(cfg, "uploads/a.txt");
  ok("P4 head size+type", h.ok && h.size === 11 && h.contentType === "text/plain");
  ok("P5 missing key → 404 (not throw)", getBytes(cfg, "nope/x").status === 404 && head(cfg, "nope/x").status === 404);

  // ── range + stream (the media path) ──
  put(cfg, "apps/x/clip.bin", Buffer.from("0123456789"), "application/octet-stream");
  const rr = getRange(cfg, "apps/x/clip.bin", 2, 5);
  ok("R1 getRange inclusive slice", rr.status === 206 && rr.bytes.toString() === "2345" && rr.contentRange === "bytes 2-5/10");
  const sFull = getStream(cfg, "apps/x/clip.bin", null);
  ok("S1 getStream full → 200 + web body + size", sFull.status === 200 && sFull.size === 10 && !!sFull.body);
  ok("S2 getStream full bytes", (await readWeb(sFull.body)).toString() === "0123456789");
  const sRange = getStream(cfg, "apps/x/clip.bin", "bytes=3-6");
  ok("S3 getStream range → 206 + content-range", sRange.status === 206 && sRange.size === 4 && sRange.contentRange === "bytes 3-6/10");
  ok("S4 getStream range bytes", (await readWeb(sRange.body)).toString() === "3456");
  ok("S5 getStream suffix range (bytes=-3)", getStream(cfg, "apps/x/clip.bin", "bytes=-3").contentRange === "bytes 7-9/10");

  // ── list: XML with <Key> entries (file.mjs/purge.mjs parse this) ──
  const lx = list(cfg, "uploads/");
  const keys = [...String(lx.body).matchAll(/<Key>([^<]+)<\/Key>/g)].map((m) => m[1]);
  ok("LS1 list returns XML <Key> under prefix", keys.includes("uploads/a.txt") && !keys.includes("apps/x/clip.bin"));
  ok("LS2 list excludes .ctype sidecars", !keys.some((k) => k.endsWith(".ctype")));
  // …and says what R2 says about each object: an app sorts and shows these (2026-12-14).
  const { parseListXml } = await import("../integrations/bucket-client.mjs");
  const objs = parseListXml(lx.body);
  const a = objs.find((o) => o.key === "uploads/a.txt");
  ok(
    "LS3 each listed object has its size and an ISO last-modified time",
    !!a && a.size === 11 && /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}/.test(a.lastModified || ""),
    JSON.stringify(a),
  );

  // ── multipart stitch ──
  const mp = await createMultipart(cfg, "apps/x/big.bin", "application/octet-stream");
  ok("M1 createMultipart → uploadId", mp.ok && !!mp.uploadId);
  const e1 = await uploadPart(cfg, "apps/x/big.bin", mp.uploadId, 1, Buffer.from("AAA"));
  const e2 = await uploadPart(cfg, "apps/x/big.bin", mp.uploadId, 2, Buffer.from("BBB"));
  const cm = await completeMultipart(cfg, "apps/x/big.bin", mp.uploadId, [
    { PartNumber: 2, ETag: e2.etag },
    { PartNumber: 1, ETag: e1.etag },
  ]);
  ok("M2 completeMultipart ok", cm.ok);
  ok("M3 parts stitched in PartNumber order", getBytes(cfg, "apps/x/big.bin").bytes.toString() === "AAABBB");
  ok("M4 .mpu temp dir cleaned", !existsSync(join(dir, ".mpu", mp.uploadId)));

  // ── delete ──
  del(cfg, "uploads/a.txt");
  ok("D1 delete removes object + sidecar", head(cfg, "uploads/a.txt").status === 404 && !existsSync(join(dir, "uploads", "a.txt.ctype")));

  // ── key traversal safety: "../escape" must stay inside dir ──
  put(cfg, "../escape.txt", "nope");
  ok("T1 traversal key cannot escape blob dir", !existsSync(join(dir, "..", "escape.txt")));
} catch (e) {
  ok(
    "exception",
    false,
    String((e && e.stack) || e)
      .split("\n")
      .slice(0, 3)
      .join(" | "),
  );
} finally {
  rmSync(dir, { recursive: true, force: true });
}

console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
