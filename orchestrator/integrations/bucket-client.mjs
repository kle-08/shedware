// Host-side external-bucket S3/R2 client — AWS SigV4 signed, no SDK. Mirrors the audio-library
// Android client (AwsV4Signer + R2Client) EXACTLY so the OS and that client speak the same protocol:
// path-style `https://<accountId>.r2.cloudflarestorage.com/<bucket>/<key>`, region "auto", service "s3",
// signed headers host + x-amz-content-sha256 + x-amz-date + Authorization.
//
// Unlike r2.mjs (which signs the OWNER's single backup bucket from the vault `.r2` entry), this module
// takes an explicit `cfg` {endpoint, host, bucket, accessKey, secretKey} resolved per-call from a
// REGISTERED external bucket + its vault secrets — so one orchestrator can mediate several buckets.
// Credentials never enter a log, a request body, the registry, the bundle, or the app.
import { createHash, createHmac } from "node:crypto";

export const EMPTY_SHA256 = "e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855";
const ALGORITHM = "AWS4-HMAC-SHA256";

const sha256Hex = (bytes) => createHash("sha256").update(bytes).digest("hex");
const hmac = (key, data) => createHmac("sha256", key).update(data).digest();
const hmacHex = (key, data) => createHmac("sha256", key).update(data).digest("hex");

/** AWS-canonical percent-encode of ONE segment: everything except the unreserved set A-Za-z0-9-_.~ */
const encodeSegment = (segment) => {
  let out = "";
  for (const byte of Buffer.from(String(segment), "utf8")) {
    const ch = String.fromCharCode(byte);
    if (/[A-Za-z0-9\-_.~]/.test(ch)) out += ch;
    else out += "%" + byte.toString(16).toUpperCase().padStart(2, "0");
  }
  return out;
};

/** Percent-encode a path, preserving '/' between segments (matches AwsV4Signer.encodePath). */
export const encodePath = (path) => String(path).split("/").map(encodeSegment).join("/");
/** Percent-encode a single value, encoding '/' too — for query-string values (AwsV4Signer.encode). */
export const encode = (value) => encodeSegment(value);

/** amz date `YYYYMMDDTHHMMSSZ` from a Date (default now). */
const amzDateOf = (d = new Date()) =>
  d
    .toISOString()
    .replace(/[-:]/g, "")
    .replace(/\.\d{3}/, "");

/**
 * Build the Authorization header value — pure SigV4 math, unit-testable against AWS vectors.
 * @param {{method:string, canonicalUri:string, canonicalQuery:string, signedHeaders:Object,
 *   payloadHash:string, accessKey:string, secretKey:string, region:string, service:string, amzDate:string}} a
 * @returns {string}
 */
export const authorization = ({
  method,
  canonicalUri,
  canonicalQuery,
  signedHeaders,
  payloadHash,
  accessKey,
  secretKey,
  region,
  service,
  amzDate,
}) => {
  const names = Object.keys(signedHeaders)
    .map((n) => n.toLowerCase())
    .sort();
  const canonicalHeaders = names
    .map((n) => {
      const entry = Object.entries(signedHeaders).find(([k]) => k.toLowerCase() === n);
      return `${n}:${String(entry[1]).trim()}\n`;
    })
    .join("");
  const signedHeaderList = names.join(";");
  const canonicalRequest = [method, canonicalUri, canonicalQuery, canonicalHeaders, signedHeaderList, payloadHash].join("\n");
  const dateStamp = amzDate.slice(0, 8);
  const scope = `${dateStamp}/${region}/${service}/aws4_request`;
  const stringToSign = [ALGORITHM, amzDate, scope, sha256Hex(Buffer.from(canonicalRequest, "utf8"))].join("\n");
  const kDate = hmac("AWS4" + secretKey, dateStamp);
  const kRegion = hmac(kDate, region);
  const kService = hmac(kRegion, service);
  const kSigning = hmac(kService, "aws4_request");
  const signature = hmacHex(kSigning, stringToSign);
  return `${ALGORITHM} Credential=${accessKey}/${scope}, SignedHeaders=${signedHeaderList}, Signature=${signature}`;
};

/** Normalize a registration/vault-resolved cfg into {host, bucket, accessKey, secretKey}. */
const normCfg = (cfg) => {
  const host = cfg.host || cfg.endpoint || "";
  return { host, bucket: cfg.bucket, accessKey: cfg.accessKey, secretKey: cfg.secretKey };
};

/**
 * One signed request to an external bucket (path-style). `fetchImpl` is injectable for tests.
 * @returns {Promise<Response>} the raw fetch Response (callers read body/headers as needed).
 */
const signedFetch = async (
  cfg0,
  { method, key = "", query = "", body = null, payloadHash, range = null, contentType = null, fetchImpl = fetch },
) => {
  const cfg = normCfg(cfg0);
  const amzDate = amzDateOf();
  // Empty key = a bucket-level request (ListObjectsV2): canonicalUri is /<bucket>.
  const canonicalUri = "/" + encode(cfg.bucket) + (key ? "/" + encodePath(key) : "");
  const hash = payloadHash || (body != null ? sha256Hex(body) : EMPTY_SHA256);
  const signedHeaders = { host: cfg.host, "x-amz-content-sha256": hash, "x-amz-date": amzDate };
  const auth = authorization({
    method,
    canonicalUri,
    canonicalQuery: query,
    signedHeaders,
    payloadHash: hash,
    accessKey: cfg.accessKey,
    secretKey: cfg.secretKey,
    region: "auto",
    service: "s3",
    amzDate,
  });
  const target = `https://${cfg.host}${canonicalUri}${query ? "?" + query : ""}`;
  const headers = { "x-amz-content-sha256": hash, "x-amz-date": amzDate, authorization: auth };
  // content-type + range are NOT part of signedHeaders (S3/R2 accept them unsigned) — content-type on PUT,
  // range for partial reads / streaming.
  if (contentType) headers["content-type"] = contentType;
  if (range) headers["range"] = range;
  return fetchImpl(target, { method, headers, body: method === "PUT" || method === "POST" ? body : undefined });
};

/** GET an object. `range` = e.g. "bytes=0-1023" for a partial read. Returns {ok,status,body,bytes,headers}. */
export const get = async ({ cfg, key, range = null, raw = false, fetchImpl = fetch }) => {
  const res = await signedFetch(cfg, { method: "GET", key, range, fetchImpl });
  if (raw) {
    const bytes = Buffer.from(await res.arrayBuffer());
    return { ok: res.ok, status: res.status, bytes, headers: res.headers };
  }
  const bodyText = await res.text();
  return { ok: res.ok, status: res.status, body: bodyText, headers: res.headers };
};

/**
 * GET an object for STREAMING — returns the raw fetch Response so the caller can PIPE `res.body`
 * to a client WITHOUT buffering the whole object in memory (used by the Range-passthrough media
 * endpoint). `range` is forwarded unsigned (S3/R2 accept it). The caller must read/drain the body.
 * @returns {Promise<Response>}
 */
export const getStream = ({ cfg, key, range = null, fetchImpl = fetch }) => signedFetch(cfg, { method: "GET", key, range, fetchImpl });

/** HEAD an object → {ok,status,size,contentType}. Needed by the streaming endpoint for total size. */
export const head = async ({ cfg, key, fetchImpl = fetch }) => {
  const res = await signedFetch(cfg, { method: "HEAD", key, fetchImpl });
  return {
    ok: res.ok,
    status: res.status,
    size: Number(res.headers.get("content-length")) || 0,
    contentType: res.headers.get("content-type") || "",
  };
};

/** PUT an object. `body` is a string or Buffer; signs x-amz-content-sha256 = sha256(body). */
export const put = async ({ cfg, key, body, contentType = "application/octet-stream", fetchImpl = fetch }) => {
  const buf = Buffer.isBuffer(body) ? body : Buffer.from(String(body ?? ""), "utf8");
  const payloadHash = sha256Hex(buf);
  // content-type is sent but NOT signed (mirrors the Android client, which signs only host/date/sha256).
  const res = await signedFetch(cfg, { method: "PUT", key, body: buf, payloadHash, contentType, fetchImpl });
  return { ok: res.ok, status: res.status };
};

/** ListObjectsV2 under `prefix` → {ok,status,keys:[{key,lastModified}], raw}. Parses the XML <Contents>. */
export const list = async ({ cfg, prefix = "", maxKeys = 1000, fetchImpl = fetch }) => {
  const query = `list-type=2&max-keys=${maxKeys}&prefix=${encode(prefix)}`;
  const res = await signedFetch(cfg, { method: "GET", key: "", query, fetchImpl });
  const xml = await res.text();
  if (!res.ok) return { ok: false, status: res.status, keys: [], raw: xml };
  return { ok: true, status: res.status, keys: parseListXml(xml), raw: xml };
};

const unescapeXml = (s) =>
  s
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&quot;/g, '"')
    .replace(/&apos;/g, "'")
    .replace(/&amp;/g, "&"); // last: "&amp;lt;" is the text "&lt;"

/** Parse a ListObjectsV2 XML body into [{key, lastModified, size, etag}] (what S3/R2 say about each object). */
export const parseListXml = (xml) => {
  const out = [];
  const contents = String(xml).matchAll(/<Contents>([\s\S]*?)<\/Contents>/g);
  for (const m of contents) {
    const block = m[1];
    const keyM = block.match(/<Key>([\s\S]*?)<\/Key>/);
    if (!keyM) continue;
    const lmM = block.match(/<LastModified>([\s\S]*?)<\/LastModified>/);
    const sizeM = block.match(/<Size>(\d+)<\/Size>/);
    const etagM = block.match(/<ETag>([\s\S]*?)<\/ETag>/);
    out.push({
      key: unescapeXml(keyM[1]),
      lastModified: lmM ? lmM[1] : null,
      size: sizeM ? Number(sizeM[1]) : null,
      etag: etagM ? unescapeXml(etagM[1]).replace(/^"|"$/g, "") : null,
    });
  }
  return out;
};
