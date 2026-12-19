// Range-passthrough streaming test for the external-bucket media endpoint. A LOCAL HTTP fixture stands
// in for R2 and honors Range → we assert getStream forwards the client's Range header to the upstream,
// relays the 206 + Content-Range, and that the body streams (we read it incrementally, never buffering
// the whole object up front). Fully offline + deterministic. Run: node orchestrator/tests/bucket-stream-test.mjs
import "./test-env.mjs"; // FIRST: throwaway folders + the write guard
import { createServer } from "node:http";
import { getStream } from "../integrations/bucket-client.mjs";

const results = [];
const check = (n, c, x = "") => {
  results.push(!!c);
  console.log(`${c ? "ok  " : "FAIL"}  ${n}${x ? "  — " + x : ""}`);
};

// A 100 KB fake object. The fixture honors `Range: bytes=a-b` with a 206 + Content-Range, else 200.
const TOTAL = 100 * 1024;
const OBJECT = Buffer.alloc(TOTAL, 0);
for (let i = 0; i < TOTAL; i++) OBJECT[i] = i % 251;

let lastRange = null;
const fixture = createServer((req, res) => {
  lastRange = req.headers.range || null;
  const m = lastRange && String(lastRange).match(/bytes=(\d+)-(\d*)/);
  if (m) {
    const start = Number(m[1]);
    const end = m[2] ? Number(m[2]) : TOTAL - 1;
    const slice = OBJECT.subarray(start, end + 1);
    res.writeHead(206, {
      "content-type": "audio/mp4",
      "content-length": String(slice.length),
      "content-range": `bytes ${start}-${end}/${TOTAL}`,
      "accept-ranges": "bytes",
    });
    res.end(slice);
  } else {
    res.writeHead(200, { "content-type": "audio/mp4", "content-length": String(TOTAL), "accept-ranges": "bytes" });
    res.end(OBJECT);
  }
});

await new Promise((r) => fixture.listen(0, "127.0.0.1", r));
const port = fixture.address().port;

try {
  // A fetchImpl that rewrites the signed R2 URL to our local fixture (so the SigV4 path is exercised but
  // the request lands on the fixture). The cfg host is irrelevant to the fixture; creds are dummy.
  const fetchImpl = (url, opts) => fetch(`http://127.0.0.1:${port}/obj`, opts);
  const cfg = { host: "acct.r2.cloudflarestorage.com", bucket: "b", accessKey: "AK", secretKey: "SK" };

  // --- Range request: forwards Range, relays 206 + Content-Range, streams incrementally ---
  const res = await getStream({ cfg, key: "audio/track.m4a", range: "bytes=1024-3071", fetchImpl });
  check("upstream Range forwarded verbatim", lastRange === "bytes=1024-3071", lastRange);
  check("relays 206", res.status === 206);
  check("relays Content-Range", res.headers.get("content-range") === `bytes 1024-3071/${TOTAL}`);
  check("relays Content-Type", res.headers.get("content-type") === "audio/mp4");

  // Stream the body incrementally via the reader (what the route's pipe loop does) — prove we can read
  // chunk-by-chunk without materializing the whole object before the first chunk.
  const reader = res.body.getReader();
  let received = 0,
    chunks = 0,
    firstChunkByte = null;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    if (firstChunkByte === null && value.length) firstChunkByte = value[0];
    received += value.length;
    chunks++;
  }
  check("streamed exactly the requested slice length", received === 3071 - 1024 + 1, String(received));
  check("first streamed byte matches offset 1024", firstChunkByte === OBJECT[1024]);

  // --- Full GET (no range) still works ---
  lastRange = null;
  const full = await getStream({ cfg, key: "audio/x.m4a", range: null, fetchImpl });
  check("no range → no Range header sent", lastRange === null);
  check("full GET → 200", full.status === 200);
  const buf = Buffer.from(await full.arrayBuffer());
  check("full body length", buf.length === TOTAL);
} catch (e) {
  check("exception", false, String(e).split("\n")[0]);
} finally {
  fixture.close();
}

const passed = results.filter(Boolean).length;
console.log(`\n${passed}/${results.length} checks passed`);
process.exit(passed === results.length ? 0 : 1);
