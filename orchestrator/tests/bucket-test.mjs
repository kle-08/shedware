// Tests for the external-bucket S3/R2 client (bucket.mjs). Everything offline + deterministic:
//  - SigV4 against the documented AWS "get-vanilla" test vector (same vector the audio-library
//    AwsV4SignerTest uses) → proves the signing math end to end;
//  - get/list/put against a MOCKED fetch that records method/url/headers → asserts path-style URL,
//    signed headers, ListObjectsV2 query/XML parse, PUT payload hash. NEVER touches a real bucket.
// Run: node orchestrator/tests/bucket-test.mjs
import "./test-env.mjs"; // FIRST: throwaway folders + the write guard
import { authorization, encodePath, encode, EMPTY_SHA256, get, put, list, head, parseListXml } from "../integrations/bucket-client.mjs";
import { createHash } from "node:crypto";
import { mkdtempSync, writeFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const results = [];
const check = (n, c, x = "") => {
  results.push(!!c);
  console.log(`${c ? "ok  " : "FAIL"}  ${n}${x ? "  — " + x : ""}`);
};
const sha256Hex = (b) => createHash("sha256").update(b).digest("hex");

// A mock fetch that records the call and returns a canned response.
const mockFetch = (calls, resp) => async (url, opts) => {
  calls.push({ url, opts });
  const r = typeof resp === "function" ? resp(url, opts) : resp;
  return {
    ok: r.status >= 200 && r.status < 300,
    status: r.status,
    headers: { get: (h) => (r.headers || {})[h.toLowerCase()] ?? null },
    text: async () => r.body || "",
    arrayBuffer: async () => Buffer.from(r.bytes || r.body || ""),
  };
};

const CFG = { host: "acct123.r2.cloudflarestorage.com", bucket: "my-bucket", accessKey: "AK", secretKey: "SK" };

try {
  // ---- SigV4 vectors (AWS get-vanilla) ----
  const auth = authorization({
    method: "GET",
    canonicalUri: "/",
    canonicalQuery: "",
    signedHeaders: { host: "example.amazonaws.com", "x-amz-date": "20150830T123600Z" },
    payloadHash: EMPTY_SHA256,
    accessKey: "AKIDEXAMPLE",
    secretKey: "wJalrXUtnFEMI/K7MDENG+bPxRfiCYEXAMPLEKEY",
    region: "us-east-1",
    service: "service",
    amzDate: "20150830T123600Z",
  });
  check(
    "SigV4 get-vanilla matches AWS vector",
    auth ===
      "AWS4-HMAC-SHA256 Credential=AKIDEXAMPLE/20150830/us-east-1/service/aws4_request, SignedHeaders=host;x-amz-date, Signature=5fa00fa31553b73ebf1942676e86291e8372ff2a2260956d9b8aae1d763fbf31",
    auth,
  );
  check("EMPTY_SHA256 is the known constant", EMPTY_SHA256 === "e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855");
  check("encodePath preserves slashes, escapes spaces", encodePath("audio/youtube/ab cd.m4a") === "audio/youtube/ab%20cd.m4a");
  check(
    "encodePath leaves nested path clean",
    encodePath("audio/audiobook/dong-kinh-doan-khanh/01.m4a") === "audio/audiobook/dong-kinh-doan-khanh/01.m4a",
  );
  check("encode (query) escapes slash too", encode("audio/") === "audio%2F");

  // ---- GET ----
  let calls = [];
  let r = await get({ cfg: CFG, key: "audio/youtube/aB3dEf6Gh7I.m4a", fetchImpl: mockFetch(calls, { status: 200, body: "HELLO" }) });
  check("GET ok + body", r.ok && r.body === "HELLO");
  check(
    "GET path-style URL",
    calls[0].url === "https://acct123.r2.cloudflarestorage.com/my-bucket/audio/youtube/aB3dEf6Gh7I.m4a",
    calls[0].url,
  );
  check("GET method GET", calls[0].opts.method === "GET");
  check(
    "GET signed headers present",
    !!calls[0].opts.headers["x-amz-date"] &&
      !!calls[0].opts.headers["x-amz-content-sha256"] &&
      /^AWS4-HMAC-SHA256 /.test(calls[0].opts.headers.authorization),
  );
  check("GET empty-payload hash on read", calls[0].opts.headers["x-amz-content-sha256"] === EMPTY_SHA256);

  // ---- GET with Range ----
  calls = [];
  r = await get({
    cfg: CFG,
    key: "audio/x.m4a",
    range: "bytes=0-1023",
    raw: true,
    fetchImpl: mockFetch(calls, { status: 206, bytes: "0123456789", headers: { "content-range": "bytes 0-1023/5000" } }),
  });
  check(
    "GET range forwards range header (unsigned)",
    calls[0].opts.headers.range === "bytes=0-1023" && !/range/i.test(calls[0].opts.headers.authorization),
  );
  check("GET range returns bytes", Buffer.isBuffer(r.bytes) && r.status === 206);

  // ---- PUT ----
  calls = [];
  const bodyStr = JSON.stringify({ a: 1 });
  r = await put({
    cfg: CFG,
    key: ".meta/youtube/state.json",
    body: bodyStr,
    contentType: "application/json",
    fetchImpl: mockFetch(calls, { status: 200 }),
  });
  check("PUT ok", r.ok);
  check("PUT method + url", calls[0].opts.method === "PUT" && calls[0].url.endsWith("/my-bucket/.meta/youtube/state.json"));
  check("PUT signs sha256 of body", calls[0].opts.headers["x-amz-content-sha256"] === sha256Hex(Buffer.from(bodyStr)));
  check("PUT sends content-type (unsigned)", calls[0].opts.headers["content-type"] === "application/json");
  check("PUT body passed through", calls[0].opts.body.toString() === bodyStr);

  // ---- LIST (ListObjectsV2) ----
  const listXml = `<?xml version="1.0"?><ListBucketResult>
    <Contents><Key>audio/youtube/aaa.m4a</Key><LastModified>2024-01-02T03:04:05.000Z</LastModified><ETag>&quot;9b2cf535f27731c974343645a3985328&quot;</ETag><Size>4096</Size></Contents>
    <Contents><Key>audio/youtube/b&amp;b.m4a</Key><LastModified>2024-01-02T03:04:06.000Z</LastModified></Contents>
  </ListBucketResult>`;
  calls = [];
  r = await list({ cfg: CFG, prefix: "audio/youtube/", fetchImpl: mockFetch(calls, { status: 200, body: listXml }) });
  check("LIST ok + 2 keys", r.ok && r.keys.length === 2);
  check("LIST key order + XML unescape", r.keys[0].key === "audio/youtube/aaa.m4a" && r.keys[1].key === "audio/youtube/b&b.m4a");
  check("LIST last-modified parsed", r.keys[0].lastModified === "2024-01-02T03:04:05.000Z");
  // …and it reaches the app. The app-facing result kept only the key strings until 2026-12-14, so an app that
  // sorts its library by date had no date at all (the owner's audio-library "newest first" did nothing).
  const { listResult } = await import("../integrations/bucket.ts");
  const app = listResult("audio/youtube/", r.keys);
  check(
    "LIST result for the app: keys stay strings, items carry the dates",
    app.keys[0] === "audio/youtube/aaa.m4a" &&
      app.items[0].key === "audio/youtube/aaa.m4a" &&
      app.items[0].lastModified === "2024-01-02T03:04:05.000Z" &&
      app.items[0].size === 4096 &&
      app.items[0].etag === "9b2cf535f27731c974343645a3985328" &&
      app.items[1].size === null &&
      app.items.length === app.keys.length,
    JSON.stringify(app.items[0]),
  );
  check(
    "LIST query is list-type=2 + encoded prefix",
    calls[0].url.includes("list-type=2") && calls[0].url.includes("max-keys=1000") && calls[0].url.includes("prefix=audio%2Fyoutube%2F"),
    calls[0].url,
  );
  check("LIST canonical uri is bucket-level (no key)", /\/my-bucket\?/.test(calls[0].url));

  // ---- HEAD ----
  calls = [];
  const h = await head({
    cfg: CFG,
    key: "audio/x.m4a",
    fetchImpl: mockFetch(calls, { status: 200, headers: { "content-length": "5000", "content-type": "audio/mp4" } }),
  });
  check("HEAD returns size + content-type", h.ok && h.size === 5000 && h.contentType === "audio/mp4");

  // ---- parseListXml edge: empty ----
  check("parseListXml empty → []", parseListXml("<ListBucketResult></ListBucketResult>").length === 0);

  // ---- slice 2: registration + vault resolve ----
  const vault = mkdtempSync(join(tmpdir(), "pai-bucket-vault-"));
  process.env.PAI_KEY_DIR = vault;
  writeFileSync(
    join(vault, "secrets.json"),
    JSON.stringify({ OFFLINE_AUDIO_R2_ACCESS_KEY: "AKID", OFFLINE_AUDIO_R2_SECRET_KEY: "SEKRET" }),
  );
  const regPath = join(vault, "buckets.json");
  const { loadBuckets, getBucketReg, regHash, normalizeReg, saveBucketReg, resolveBucketCfg } =
    await import("../integrations/bucket-registry.mjs");

  const norm = normalizeReg({
    id: "audio-library",
    accountId: "acct123",
    bucket: "oa-bucket",
    secretRefs: { accessKey: "OFFLINE_AUDIO_R2_ACCESS_KEY", secretKey: "OFFLINE_AUDIO_R2_SECRET_KEY" },
  });
  check("normalizeReg ok + derives endpoint", norm.ok && norm.rec.endpoint === "acct123.r2.cloudflarestorage.com");
  check("normalizeReg requires id/accountId/bucket", !normalizeReg({ id: "x" }).ok);
  check("normalizeReg requires secretRefs", !normalizeReg({ id: "x", accountId: "a", bucket: "b" }).ok);

  const h1 = regHash(norm.rec);
  const h2 = regHash({ ...norm.rec });
  check("regHash is deterministic", h1 === h2 && /^[0-9a-f]{64}$/.test(h1));

  saveBucketReg(regPath, norm.rec);
  check("save+load roundtrip", loadBuckets(regPath)["audio-library"].bucket === "oa-bucket");
  check("getBucketReg by id", getBucketReg(regPath, "audio-library").endpoint === "acct123.r2.cloudflarestorage.com");
  check(
    "registry stores secretRefs, NOT creds",
    !JSON.stringify(loadBuckets(regPath)).includes("SEKRET") && !JSON.stringify(loadBuckets(regPath)).includes("AKID"),
  );

  const resolved = resolveBucketCfg(getBucketReg(regPath, "audio-library"));
  check(
    "resolveBucketCfg reads vault at call time",
    resolved.ok && resolved.cfg.accessKey === "AKID" && resolved.cfg.secretKey === "SEKRET",
  );
  check(
    "resolveBucketCfg host+bucket from record",
    resolved.cfg.host === "acct123.r2.cloudflarestorage.com" && resolved.cfg.bucket === "oa-bucket",
  );
  const missing = resolveBucketCfg({ endpoint: "x", bucket: "y", secretRefs: { accessKey: "NOPE", secretKey: "NOPE2" } });
  check("resolveBucketCfg missing secret → err (no throw)", !missing.ok && /credentials missing/.test(missing.error));
  check("resolveBucketCfg unregistered → err", !resolveBucketCfg(null).ok);

  rmSync(vault, { recursive: true, force: true });

  // ---- slice 3: capabilities parse + allowedImports + sensitive ----
  const { parseManifestCaps, allowedImports, gainedSensitive } = await import("../runtime/capabilities.mjs");
  const toml = `[capabilities.bucket]
name = "audio-library"
read = ["audio/", ".meta/"]
write = [".meta/youtube/state.json"]
`;
  const caps = parseManifestCaps(toml);
  check("parse [capabilities.bucket] name", caps.bucket && caps.bucket.name === "audio-library");
  check(
    "parse bucket read/write prefixes",
    caps.bucket.read.length === 2 && caps.bucket.read[0] === "audio/" && caps.bucket.write[0] === ".meta/youtube/state.json",
  );
  const capsNameOnly = parseManifestCaps(`[capabilities.bucket]\nname = "audio-library"\n`);
  check("name-only → empty prefix lists (whole bucket)", capsNameOnly.bucket.read.length === 0 && capsNameOnly.bucket.write.length === 0);
  check("no [capabilities.bucket] → no bucket cap", parseManifestCaps(`[capabilities.net]\nhosts=["x.com"]\n`).bucket === undefined);

  check("bucket import allowed only when declared", allowedImports(caps).has("pai:os/bucket@0.1.0"));
  check("bucket import rejected without declaration", !allowedImports({}).has("pai:os/bucket@0.1.0"));
  check("bucket is SENSITIVE (owner-sign on gain)", gainedSensitive({}, caps) === true);
  check("no new sensitive gain when unchanged", gainedSensitive(caps, caps) === false);

  // ---- slice 4: prefix enforcement (read/write narrowing) ----
  const { prefixAllowed } = await import("../integrations/bucket-registry.mjs");
  check("no prefix list → whole bucket allowed", prefixAllowed([], "anything/here") && prefixAllowed(undefined, "x"));
  check("key under declared prefix allowed", prefixAllowed(["audio/", ".meta/"], "audio/youtube/x.m4a"));
  check("exact-match write key allowed", prefixAllowed([".meta/youtube/state.json"], ".meta/youtube/state.json"));
  check("key outside declared prefix rejected", !prefixAllowed(["audio/"], ".meta/secret.json"));
  check("write outside declared write prefix rejected", !prefixAllowed([".meta/youtube/state.json"], "audio/evil.m4a"));

  // ---- slice 4: owner-signed register path (regHash is what the device signs) ----
  const rh = regHash(norm.rec);
  check("register signs register-bucket:<regHash> (hash stable + hex)", typeof rh === "string" && /^[0-9a-f]{64}$/.test(rh));
} catch (e) {
  check("exception", false, String(e).split("\n")[0]);
}

const passed = results.filter(Boolean).length;
console.log(`\n${passed}/${results.length} checks passed`);
process.exit(passed === results.length ? 0 : 1);
