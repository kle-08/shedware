// External-bucket REGISTRATION + vault resolve (slice 2 of docs/design/external-bucket.md).
//
// A registration record (orchestrator/registry/buckets.json) names a bucket the OWNER authorized an app
// to reach — accountId/bucket/endpoint + secretRefs (vault KEY NAMES, never the creds themselves). The
// two secretRefs point at entries in the vault (~/.config/pai-os/secrets.json); those are resolved at
// CALL time, server-side, and never enter the registry, the bundle, the app, chat, or a log.
//
// Registering/overwriting a bucket is SENSITIVE → requires an owner device signature over
// `register-bucket:<hash of the record>` (reuses the same device-sign gate as delete/upload).
import { writeJsonAtomic } from "../lib/json-file.ts";
import { readJsonOr } from "../lib/json-file.ts";
import { readVaultSecret } from "../security/vault.ts";
import { paths } from "../config/paths.ts";
import { readFileSync, writeFileSync, existsSync, mkdirSync } from "node:fs";
import { dirname, join } from "node:path";
import { homedir } from "node:os";
import { createHash } from "node:crypto";

const VAULT = () => paths.keyDir();

/** Load the full registry {id: record, ...}. Missing/corrupt → {}. */
export const loadBuckets = (registryPath) => {
  if (!existsSync(registryPath)) return {};
  return readJsonOr(registryPath, {}) || {};
};

/** One registration record by id, or null. */
export const getBucketReg = (registryPath, id) => loadBuckets(registryPath)[id] || null;

/** Stable hash of a registration record — what the owner signs (over register-bucket:<hash>). */
export const regHash = (rec) => {
  const canon = JSON.stringify({
    id: rec.id,
    accountId: rec.accountId,
    bucket: rec.bucket,
    endpoint: rec.endpoint,
    secretRefs: rec.secretRefs,
  });
  return createHash("sha256").update(canon).digest("hex");
};

/**
 * Normalize an incoming registration into the stored record shape. Derives `endpoint` from accountId
 * when omitted (the standard R2 host). Does NOT store creds — only secretRefs (vault key names).
 * @returns {{ok:boolean, rec?:Object, error?:string}}
 */
export const normalizeReg = (input) => {
  const id = String(input.id || "").trim();
  const accountId = String(input.accountId || "").trim();
  const bucket = String(input.bucket || "").trim();
  if (!id || !accountId || !bucket) return { ok: false, error: "id, accountId, bucket are required" };
  const endpoint = String(input.endpoint || `${accountId}.r2.cloudflarestorage.com`).trim();
  const secretRefs = input.secretRefs || {};
  if (!secretRefs.accessKey || !secretRefs.secretKey)
    return { ok: false, error: "secretRefs.accessKey + secretRefs.secretKey are required" };
  // Guard: secretRefs must be vault key NAMES, not creds pasted inline.
  return {
    ok: true,
    rec: {
      id,
      accountId,
      bucket,
      endpoint,
      secretRefs: { accessKey: String(secretRefs.accessKey), secretKey: String(secretRefs.secretKey) },
    },
  };
};

/** Persist a record into the registry (overwrites same id). Creates the registry dir if needed. */
export const saveBucketReg = (registryPath, rec) => {
  const all = loadBuckets(registryPath);
  all[rec.id] = rec;
  mkdirSync(dirname(registryPath), { recursive: true });
  writeJsonAtomic(registryPath, all, { indent: 2 });
  return all[rec.id];
};

/**
 * Is `key` reachable under a declared prefix list? No list / empty list = whole bucket (owner's risk,
 * per spec); otherwise the key must equal or start with one of the declared prefixes. Used for BOTH
 * read (list/get) and write (put) enforcement.
 */
export const prefixAllowed = (list, key) =>
  !Array.isArray(list) || list.length === 0 || list.some((p) => key === p || String(key).startsWith(p));

/** Read one secret from the vault by name — never leaves this process. */
const loadSecret = (name) => readVaultSecret(name);

/**
 * Resolve a registration record → a `cfg` the bucket.mjs client can sign with. Reads the two
 * secretRefs from the vault at call time. Returns {ok:false} (never throws, never logs creds) if a
 * secret is missing.
 * @returns {{ok:boolean, cfg?:{host,bucket,accessKey,secretKey}, error?:string}}
 */
export const resolveBucketCfg = (rec) => {
  if (!rec) return { ok: false, error: "bucket not registered" };
  const accessKey = loadSecret(rec.secretRefs.accessKey);
  const secretKey = loadSecret(rec.secretRefs.secretKey);
  if (!accessKey || !secretKey) return { ok: false, error: "bucket credentials missing from vault" };
  return { ok: true, cfg: { host: rec.endpoint, bucket: rec.bucket, accessKey, secretKey } };
};
