// Host-side R2 (Cloudflare, S3-compatible) client — AWS SigV4 signed, no SDK.
// Credentials live ONLY in the VM vault (~/.config/pai-os/secrets.json .r2) and
// are read here at call time; they never enter a request body, a log, or chat.
// Used by the backup job (and later the file/blob capability).
import { settings } from "../config/settings.ts";
import { paths } from "../config/paths.ts";
import { createHash, createHmac, randomBytes } from "node:crypto";
import { readFileSync, writeFileSync, existsSync, mkdirSync, rmSync, statSync, readdirSync, unlinkSync, createReadStream } from "node:fs";
import { Readable } from "node:stream";
import { join, dirname } from "node:path";
import { homedir } from "node:os";

const CFG = paths.keyDir("secrets.json");

/** Blob store config. Returns the vault R2 config when present, ELSE a LOCAL-FS fallback
 *  {local:true, dir} so the OS runs with no Cloudflare account (OSS one-command install). Every op below
 *  branches on cfg.local → the same interface, backed by disk. Callers are unchanged (they still gate on
 *  a null cfg — which now only happens if the vault file is unreadable AND the fallback dir can't be used,
 *  which it always can). PAI_BLOB_DIR overrides the local dir; PAI_FORCE_R2=1 disables the fallback. */
export const loadR2 = () => {
  if (existsSync(CFG)) {
    try {
      const r = JSON.parse(readFileSync(CFG, "utf8")).r2;
      if (r && r.endpoint && r.access_key_id && r.secret_access_key && r.bucket) return r;
    } catch {
      /* not there or not valid JSON: keep the default */
    }
  }
  if (settings.raw("PAI_FORCE_R2")) return null; // opt-out: require real R2 (no silent local fallback)
  return { local: true, dir: settings.raw("PAI_BLOB_DIR") || paths.keyDir("blobs") };
};

/** Which store a config is: the same bucket or folder gives the same text, whatever its keys. "" for no store. */
export const storeId = (cfg) =>
  !cfg
    ? ""
    : cfg.local
      ? `local:${cfg.dir}`
      : `r2:${createHash("sha256").update(`${cfg.endpoint}/${cfg.bucket}`).digest("hex").slice(0, 16)}`;

// ── Local-FS blob backend (fallback when no R2 is configured) ───────────────────────────────────────
// Mirrors the R2 op surface over a directory: key "a/b/c" → <dir>/a/b/c. A sidecar "<path>.ctype" holds
// the stored content-type (so head/getStream serve the right media type, like R2 echoes it). Keys are
// sanitized (no "..", no absolute) so an app-supplied key can never escape the blob dir.
const safeSegs = (key) =>
  String(key || "")
    .split("/")
    .filter((s) => s && s !== "." && s !== "..");
const blobPath = (cfg, key) => join(cfg.dir, ...safeSegs(key));
const readCType = (p) => {
  try {
    return existsSync(p + ".ctype") ? readFileSync(p + ".ctype", "utf8") : "";
  } catch {
    return "";
  }
};
const ensureDir = (p) => mkdirSync(dirname(p), { recursive: true });

const localPut = (cfg, key, body, contentType) => {
  const p = blobPath(cfg, key);
  ensureDir(p);
  const buf = Buffer.isBuffer(body) ? body : Buffer.from(String(body ?? ""));
  writeFileSync(p, buf);
  if (contentType) writeFileSync(p + ".ctype", String(contentType));
  else if (existsSync(p + ".ctype"))
    try {
      unlinkSync(p + ".ctype");
    } catch {
      /* best effort: nothing to do if it is already gone */
    }
  return { status: 200, ok: true, etag: sha256(buf) };
};
const localGet = (cfg, key) => {
  const p = blobPath(cfg, key);
  if (!existsSync(p)) return { status: 404, ok: false, body: "" };
  const buf = readFileSync(p);
  return { status: 200, ok: true, body: buf.toString("utf8"), etag: sha256(buf) };
};
const localGetBytes = (cfg, key) => {
  const p = blobPath(cfg, key);
  if (!existsSync(p)) return { status: 404, ok: false, bytes: Buffer.alloc(0) };
  return { status: 200, ok: true, bytes: readFileSync(p), contentType: readCType(p), contentRange: "" };
};
const localDel = (cfg, key) => {
  const p = blobPath(cfg, key);
  try {
    if (existsSync(p)) unlinkSync(p);
    if (existsSync(p + ".ctype")) unlinkSync(p + ".ctype");
  } catch {
    /* best effort: nothing to do if it is already gone */
  }
  return { status: 204, ok: true };
};
const localHead = (cfg, key) => {
  const p = blobPath(cfg, key);
  if (!existsSync(p)) return { status: 404, ok: false, size: 0, contentType: "" };
  return { status: 200, ok: true, size: statSync(p).size, contentType: readCType(p) };
};
const localGetRange = (cfg, key, start, end) => {
  const p = blobPath(cfg, key);
  if (!existsSync(p)) return { status: 404, ok: false, bytes: Buffer.alloc(0) };
  const total = statSync(p).size;
  const s = Math.max(0, start),
    e = Math.min(end, total - 1);
  const buf = readFileSync(p).subarray(s, e + 1);
  return { status: 206, ok: true, bytes: buf, contentRange: `bytes ${s}-${e}/${total}`, contentType: readCType(p) };
};
const parseRange = (header, total) => {
  const m = /bytes=(\d*)-(\d*)/.exec(String(header || ""));
  if (!m) return null;
  let s = m[1] === "" ? 0 : Number(m[1]);
  let e = m[2] === "" ? total - 1 : Number(m[2]);
  if (m[1] === "" && m[2] !== "") {
    s = Math.max(0, total - Number(m[2]));
    e = total - 1;
  } // suffix range
  s = Math.max(0, s);
  e = Math.min(e, total - 1);
  return e >= s ? { s, e } : null;
};
const localGetStream = (cfg, key, rangeHeader) => {
  const p = blobPath(cfg, key);
  if (!existsSync(p)) return { status: 404, ok: false, body: null, size: 0, contentType: "", contentRange: "" };
  const total = statSync(p).size;
  const ct = readCType(p);
  const r = rangeHeader ? parseRange(rangeHeader, total) : null;
  if (r) {
    return {
      status: 206,
      ok: true,
      body: Readable.toWeb(createReadStream(p, { start: r.s, end: r.e })),
      size: r.e - r.s + 1,
      contentType: ct,
      contentRange: `bytes ${r.s}-${r.e}/${total}`,
    };
  }
  return { status: 200, ok: true, body: Readable.toWeb(createReadStream(p)), size: total, contentType: ct, contentRange: "" };
};
const escapeXml = (s) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
const localList = (cfg, prefix) => {
  const base = cfg.dir;
  const out = [];
  const walk = (abs, rel) => {
    let ents = [];
    try {
      ents = readdirSync(abs, { withFileTypes: true });
    } catch {
      return;
    }
    const names = new Set(ents.map((e) => e.name));
    for (const ent of ents) {
      if (ent.name.endsWith(".ctype") && names.has(ent.name.slice(0, -6))) continue; // a sidecar is not an object
      const childRel = rel ? `${rel}/${ent.name}` : ent.name;
      const childAbs = join(abs, ent.name);
      if (ent.isDirectory()) {
        if (ent.name === ".mpu") continue;
        walk(childAbs, childRel);
      } else if (childRel.startsWith(prefix)) {
        let size = 0,
          mtime = null;
        try {
          const st = statSync(childAbs);
          size = st.size;
          mtime = st.mtime.toISOString();
        } catch {
          /* missing or unreadable: keep the default */
        }
        out.push({ key: childRel, size, mtime });
      }
    }
  };
  if (existsSync(base)) walk(base, "");
  const xml =
    `<?xml version="1.0" encoding="UTF-8"?><ListBucketResult>` +
    // Shaped like R2's answer: the key, its last-modified time and its size (apps sort and show these).
    out
      .map(
        (o) =>
          `<Contents><Key>${escapeXml(o.key)}</Key>${o.mtime ? `<LastModified>${o.mtime}</LastModified>` : ""}<Size>${o.size}</Size></Contents>`,
      )
      .join("") +
    `</ListBucketResult>`;
  return { status: 200, ok: true, body: xml };
};
const mpuDir = (cfg, uploadId) => join(cfg.dir, ".mpu", uploadId);
const localCreateMultipart = (cfg, key, contentType) => {
  const uploadId = randomBytes(12).toString("hex");
  const d = mpuDir(cfg, uploadId);
  mkdirSync(d, { recursive: true });
  writeFileSync(join(d, "meta.json"), JSON.stringify({ key, contentType: contentType || "" }));
  return { ok: true, status: 200, uploadId };
};
const localUploadPart = (cfg, key, uploadId, partNumber, bytes) => {
  const d = mpuDir(cfg, uploadId);
  if (!existsSync(d)) return { ok: false, status: 404, etag: "" };
  const buf = Buffer.isBuffer(bytes) ? bytes : Buffer.from(bytes);
  writeFileSync(join(d, `part-${partNumber}`), buf);
  return { ok: true, status: 200, etag: sha256(buf) };
};
const localCompleteMultipart = (cfg, key, uploadId, parts) => {
  const d = mpuDir(cfg, uploadId);
  if (!existsSync(d)) return { ok: false, status: 404, body: "" };
  let ct = "";
  try {
    ct = JSON.parse(readFileSync(join(d, "meta.json"), "utf8")).contentType || "";
  } catch {
    /* not there or not valid JSON: keep the default */
  }
  const ordered = [...parts].sort((a, b) => a.PartNumber - b.PartNumber);
  const chunks = [];
  for (const prt of ordered) {
    const pp = join(d, `part-${prt.PartNumber}`);
    if (!existsSync(pp)) return { ok: false, status: 400, body: `missing part ${prt.PartNumber}` };
    chunks.push(readFileSync(pp));
  }
  localPut(cfg, key, Buffer.concat(chunks), ct);
  try {
    rmSync(d, { recursive: true, force: true });
  } catch {
    /* best effort: nothing to do if it is already gone */
  }
  return { ok: true, status: 200, body: "<CompleteMultipartUploadResult/>" };
};
const localAbortMultipart = (cfg, key, uploadId) => {
  try {
    rmSync(mpuDir(cfg, uploadId), { recursive: true, force: true });
  } catch {
    /* best effort: nothing to do if it is already gone */
  }
  return { ok: true, status: 204 };
};

const sha256 = (b) => createHash("sha256").update(b).digest("hex");
const hmac = (key, s) => createHmac("sha256", key).update(s).digest();
const encPath = (key) =>
  key
    .split("/")
    .map((s) => encodeURIComponent(s))
    .join("/");

/** Signed request to R2 (path-style). Returns { status, ok, body, etag } — or, with
 * `raw`, { status, ok, bytes } (a Buffer) for binary objects. `contentType`, when set, is
 * a SIGNED header (so R2 stores the object's media type → the media endpoint serves it back). */
const call = async (
  cfg,
  method,
  key,
  { body = "", query = "", raw = false, range = null, rangeHeader = null, contentType = null, stream = false } = {},
) => {
  const url = new URL(cfg.endpoint);
  const host = url.host;
  const region = "auto";
  const service = "s3";
  const amzdate = new Date()
    .toISOString()
    .replace(/[-:]/g, "")
    .replace(/\.\d{3}/, "");
  const datestamp = amzdate.slice(0, 8);
  const payloadHash = sha256(body);
  // Empty key = a bucket-level request (e.g. ListObjectsV2): canonicalUri is /<bucket>.
  const canonicalUri = "/" + cfg.bucket + (key ? "/" + encPath(key) : "");
  // SigV4 requires canonical headers sorted by name. content-type is only signed when sent.
  const hdrs = [
    ["host", host],
    ["x-amz-content-sha256", payloadHash],
    ["x-amz-date", amzdate],
  ];
  if (contentType) hdrs.push(["content-type", contentType]);
  hdrs.sort((a, b) => (a[0] < b[0] ? -1 : 1));
  const canonicalHeaders = hdrs.map(([k, v]) => `${k}:${v}\n`).join("");
  const signedHeaders = hdrs.map(([k]) => k).join(";");
  const canonicalRequest = `${method}\n${canonicalUri}\n${query}\n${canonicalHeaders}\n${signedHeaders}\n${payloadHash}`;
  const scope = `${datestamp}/${region}/${service}/aws4_request`;
  const toSign = `AWS4-HMAC-SHA256\n${amzdate}\n${scope}\n${sha256(canonicalRequest)}`;
  const kDate = hmac("AWS4" + cfg.secret_access_key, datestamp);
  const kRegion = hmac(kDate, region);
  const kService = hmac(kRegion, service);
  const kSigning = hmac(kService, "aws4_request");
  const signature = createHmac("sha256", kSigning).update(toSign).digest("hex");
  const authorization = `AWS4-HMAC-SHA256 Credential=${cfg.access_key_id}/${scope}, SignedHeaders=${signedHeaders}, Signature=${signature}`;
  const target = `${url.origin}${canonicalUri}${query ? "?" + query : ""}`;
  const headers = { "x-amz-date": amzdate, "x-amz-content-sha256": payloadHash, authorization };
  if (contentType) headers["content-type"] = contentType;
  // Range is NOT part of signedHeaders (S3/R2 accept it unsigned) — enables partial reads for streaming.
  if (range) headers["range"] = `bytes=${range}`;
  if (rangeHeader) headers["range"] = rangeHeader; // pass a browser Range header straight through
  const res = await fetch(target, {
    method,
    headers,
    body: method === "PUT" || method === "POST" ? body : undefined,
  });
  // Return the raw Response (unconsumed body) so the caller can STREAM it — no buffering in VM RAM.
  if (stream) {
    return {
      status: res.status,
      ok: res.ok,
      body: res.body,
      size: Number(res.headers.get("content-length")) || 0,
      contentType: res.headers.get("content-type") || "",
      contentRange: res.headers.get("content-range") || "",
    };
  }
  if (method === "HEAD") {
    return {
      status: res.status,
      ok: res.ok,
      size: Number(res.headers.get("content-length")) || 0,
      contentType: res.headers.get("content-type") || "",
    };
  }
  if (raw) {
    const bytes = Buffer.from(await res.arrayBuffer());
    return {
      status: res.status,
      ok: res.ok,
      bytes,
      contentRange: res.headers.get("content-range") || "",
      contentType: res.headers.get("content-type") || "",
    };
  }
  const text = await res.text();
  return { status: res.status, ok: res.ok, body: text, etag: (res.headers.get("etag") || "").replace(/"/g, "") };
};

export const put = (cfg, key, body, contentType = null) =>
  cfg?.local ? localPut(cfg, key, body, contentType) : call(cfg, "PUT", key, { body, contentType });
export const get = (cfg, key) => (cfg?.local ? localGet(cfg, key) : call(cfg, "GET", key));
export const getBytes = (cfg, key) => (cfg?.local ? localGetBytes(cfg, key) : call(cfg, "GET", key, { raw: true }));
export const del = (cfg, key) => (cfg?.local ? localDel(cfg, key) : call(cfg, "DELETE", key));
/** HEAD an object → { status, ok, size, contentType }. For Range serving (need total size). */
export const head = (cfg, key) => (cfg?.local ? localHead(cfg, key) : call(cfg, "HEAD", key));
/** GET bytes `start`-`end` inclusive → { status(206), ok, bytes, contentRange, contentType }. */
export const getRange = (cfg, key, start, end) =>
  cfg?.local ? localGetRange(cfg, key, start, end) : call(cfg, "GET", key, { raw: true, range: `${start}-${end}` });
/** Streaming GET: forwards the browser's raw Range header to R2 and returns the UNBUFFERED body
 *  (a web ReadableStream) → { status, ok, body, size, contentType, contentRange }. */
export const getStream = (cfg, key, rangeHeader = null) =>
  cfg?.local ? localGetStream(cfg, key, rangeHeader) : call(cfg, "GET", key, { stream: true, rangeHeader });
/** ListObjectsV2 under `prefix`; body is XML (<Key>…</Key> entries). */
export const list = (cfg, prefix) =>
  cfg?.local ? localList(cfg, prefix) : call(cfg, "GET", "", { query: `list-type=2&prefix=${encodeURIComponent(prefix)}` });

// ── S3-compatible multipart upload (for large media streamed in parts) ──────
const firstTag = (xml, tag) => {
  const m = String(xml).match(new RegExp(`<${tag}>([^<]+)</${tag}>`));
  return m ? m[1] : "";
};
/** Begin a multipart upload → { ok, uploadId }. contentType is stored on the final object. */
export const createMultipart = async (cfg, key, contentType = null) => {
  if (cfg?.local) return localCreateMultipart(cfg, key, contentType);
  const r = await call(cfg, "POST", key, { query: "uploads=", contentType });
  return { ok: r.ok, status: r.status, uploadId: firstTag(r.body, "UploadId") };
};
/** Upload one part (1-indexed) → { ok, etag }. Parts must be ≥5MiB except the last. */
export const uploadPart = async (cfg, key, uploadId, partNumber, bytes) => {
  if (cfg?.local) return localUploadPart(cfg, key, uploadId, partNumber, bytes);
  const r = await call(cfg, "PUT", key, { body: bytes, query: `partNumber=${partNumber}&uploadId=${encodeURIComponent(uploadId)}` });
  return { ok: r.ok, status: r.status, etag: r.etag };
};
/** Finalize → stitches `parts` ([{PartNumber, ETag}] ascending) into one object. */
export const completeMultipart = async (cfg, key, uploadId, parts) => {
  if (cfg?.local) return localCompleteMultipart(cfg, key, uploadId, parts);
  const xml = `<CompleteMultipartUpload>${parts
    .map((p) => `<Part><PartNumber>${p.PartNumber}</PartNumber><ETag>"${p.ETag}"</ETag></Part>`)
    .join("")}</CompleteMultipartUpload>`;
  const r = await call(cfg, "POST", key, { body: xml, query: `uploadId=${encodeURIComponent(uploadId)}` });
  // S3 can return 200 with an <Error> body, so confirm the success element is present.
  return { ok: r.ok && /<CompleteMultipartUploadResult/.test(r.body || ""), status: r.status, body: r.body };
};
/** Discard an in-progress multipart upload (frees the staged parts). */
export const abortMultipart = async (cfg, key, uploadId) => {
  if (cfg?.local) return localAbortMultipart(cfg, key, uploadId);
  const r = await call(cfg, "DELETE", key, { query: `uploadId=${encodeURIComponent(uploadId)}` });
  return { ok: r.ok, status: r.status };
};
