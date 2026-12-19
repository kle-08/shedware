// Connector REGISTRATION + vault resolve (docs/design/connector.md) — the generalization of buckets.mjs from "one
// R2 bucket" to "any owner-authorized external service API". A record (orchestrator/registry/connectors.json)
// names a service an app may reach: base_url + an OAuth2 auth block whose secret_refs are vault KEY NAMES
// (never the tokens). Secrets resolve at CALL time, server-side, and never enter the registry, bundle, app,
// chat, or a log. Registering is SENSITIVE → owner device-signature over `register-connector:<regHash>`.
import { writeJsonAtomic } from "../lib/json-file.ts";
import { updateVault } from "../security/vault.ts";
import { log } from "../lib/log.ts";
import { readJsonOr } from "../lib/json-file.ts";
import { readVaultSecret } from "../security/vault.ts";
import { paths } from "../config/paths.ts";
import { readFileSync, writeFileSync, existsSync, mkdirSync } from "node:fs";
import { dirname, join } from "node:path";
import { homedir } from "node:os";
import { createHash } from "node:crypto";

const VAULT = () => paths.keyDir();
const secretsPath = () => join(VAULT(), "secrets.json");

export const loadConnectors = (registryPath) => {
  if (!existsSync(registryPath)) return {};
  return readJsonOr(registryPath, {}) || {};
};
export const getConnectorReg = (registryPath, id) => loadConnectors(registryPath)[id] || null;

/** Stable hash of a record — what the owner signs (over register-connector:<hash>). Only refs, never creds. */
export const regHash = (rec) =>
  createHash("sha256")
    .update(
      JSON.stringify({
        id: rec.id,
        service: rec.service,
        base_url: rec.base_url,
        auth: { type: rec.auth?.type, token_uri: rec.auth?.token_uri, secret_refs: rec.auth?.secret_refs },
        allow: rec.allow,
      }),
    )
    .digest("hex");

/** Normalize an incoming registration into the stored record. Stores only secret_refs (vault key names). */
export const normalizeReg = (input) => {
  const id = String(input.id || "").trim();
  const service = String(input.service || id).trim();
  let base_url = String(input.base_url || "").trim();
  if (!id || !base_url) return { ok: false, error: "id and base_url are required" };
  if (!/^https:\/\//i.test(base_url)) return { ok: false, error: "base_url must be https://" };
  if (!base_url.endsWith("/")) base_url += "/";
  const auth = input.auth || {};
  if ((auth.type || "oauth2") !== "oauth2") return { ok: false, error: 'only auth.type "oauth2" is supported' };
  const sr = auth.secret_refs || {};
  for (const k of ["access_token", "refresh_token", "client_id", "client_secret"]) {
    if (!sr[k]) return { ok: false, error: `auth.secret_refs.${k} (a vault key NAME) is required` };
  }
  const allow = {
    methods:
      Array.isArray(input.allow?.methods) && input.allow.methods.length ? input.allow.methods.map((m) => String(m).toUpperCase()) : ["GET"],
    paths: Array.isArray(input.allow?.paths) ? input.allow.paths.map(String) : [],
  };
  return {
    ok: true,
    rec: {
      id,
      service,
      base_url,
      auth: {
        type: "oauth2",
        token_uri: String(auth.token_uri || "").trim(),
        secret_refs: {
          access_token: String(sr.access_token),
          refresh_token: String(sr.refresh_token),
          client_id: String(sr.client_id),
          client_secret: String(sr.client_secret),
        },
      },
      allow,
      sensitive: true,
    },
  };
};

export const saveConnectorReg = (registryPath, rec) => {
  const all = loadConnectors(registryPath);
  all[rec.id] = rec;
  mkdirSync(dirname(registryPath), { recursive: true });
  writeJsonAtomic(registryPath, all, { indent: 2 });
  return all[rec.id];
};

// allow enforcement — an empty list means "unrestricted for that dimension" (owner's risk). The server
// checks BOTH the registry allow AND the app's declared allow (intersection — never wider than either).
export const methodAllowed = (allow, method) =>
  !allow || !Array.isArray(allow.methods) || allow.methods.length === 0 || allow.methods.includes(String(method).toUpperCase());
/**
 * A path an app may put after a connector's base URL: plain segments only. Refused: `.` and `..` segments
 * (also percent-encoded), an encoded slash or backslash, a backslash, an empty segment, a query or fragment
 * (the query travels separately), control characters, and an absolute URL. `fetch` would resolve these
 * against the base URL into a DIFFERENT path than the one that was checked (AUDIT.md S6).
 * @param {unknown} path
 * @returns {boolean}
 */
export const safeConnectorPath = (path) => {
  const p = String(path ?? "").replace(/^\/+/, "");
  if (p === "") return true;
  if (/[\\?#\u0000-\u001f\u007f]/.test(p) || /%(2e|2f|5c|00)/i.test(p) || /^[a-z][a-z0-9+.-]*:/i.test(p)) return false;
  return p.split("/").every((seg, i, all) => (seg !== "" || i === all.length - 1) && seg !== "." && seg !== "..");
};

/** Is `path` inside what the allow-list names? An entry covers itself and everything BELOW it (segment
 *  boundary: "messages" covers "messages/123", not "messages-archive"). An empty list means unrestricted —
 *  but never an unsafe path. */
export const pathAllowed = (allow, path) => {
  if (!safeConnectorPath(path)) return false;
  if (!allow || !Array.isArray(allow.paths) || allow.paths.length === 0) return true;
  const p = String(path ?? "").replace(/^\/+/, "");
  return allow.paths.some((entry) => {
    const e = String(entry).replace(/^\/+/, "").replace(/\/+$/, "");
    return p === e || p.startsWith(e + "/");
  });
};

const loadSecret = (name) => readVaultSecret(name);
const saveSecret = (name, value) => {
  // Through the one safe writer: never over an unreadable vault, atomically, mode 0600.
  try {
    updateVault((all) => {
      all[name] = value;
    });
  } catch (e) {
    log.warn("integrations/connector-registry", "the secret was NOT saved", e);
  }
};

/**
 * Resolve a record → a `cfg` the connector.mjs client can call with. Reads the OAuth secrets from the vault
 * at call time; returns an `onToken` that persists a REFRESHED access token back to the vault. The refresh
 * token + client creds never leave this process, and are never returned to the app. {ok:false} if missing.
 */
export const resolveConnectorCfg = (rec) => {
  if (!rec) return { ok: false, error: "connector not registered" };
  const sr = rec.auth.secret_refs;
  const accessToken = loadSecret(sr.access_token);
  const refreshToken = loadSecret(sr.refresh_token);
  const clientId = loadSecret(sr.client_id);
  const clientSecret = loadSecret(sr.client_secret);
  if (!refreshToken || !clientId || !clientSecret) return { ok: false, error: "connector credentials missing from vault" };
  return {
    ok: true,
    cfg: {
      baseUrl: rec.base_url,
      allow: rec.allow,
      accessToken,
      refresh: { tokenUri: rec.auth.token_uri, refreshToken, clientId, clientSecret },
      onToken: (tok) => saveSecret(sr.access_token, tok), // persist the refreshed access token (not the refresh token)
    },
  };
};
