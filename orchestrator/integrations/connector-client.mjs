import { safeConnectorPath } from "./connector-registry.mjs";
// OAuth2 HTTP client for the connector cap (docs/design/connector.md). Injects the owner's bearer token into a call
// to a registered service; on a 401 (expired token) it refreshes the access token ONCE and retries — never
// in a loop. The access/refresh tokens are never logged and never put in a value returned to the app (errors
// are generic). Allow-enforcement lives in the server (registry allow ∩ app allow) BEFORE this is called.
const FETCH_TIMEOUT_MS = 15000;

const withTimeout = async (fn) => {
  const ctrl = new AbortController();
  const t = setTimeout(() => ctrl.abort(), FETCH_TIMEOUT_MS);
  try {
    return await fn(ctrl.signal);
  } finally {
    clearTimeout(t);
  }
};

/** Exchange a refresh token for a fresh access token (standard OAuth2). Never returns/logs the refresh token. */
export const refreshAccessToken = async ({ tokenUri, refreshToken, clientId, clientSecret }) => {
  if (!tokenUri || !refreshToken) return { ok: false, error: "missing token_uri/refresh_token" };
  try {
    const form = new URLSearchParams({
      grant_type: "refresh_token",
      refresh_token: refreshToken,
      client_id: clientId,
      client_secret: clientSecret,
    });
    const r = await withTimeout((signal) =>
      fetch(tokenUri, { method: "POST", headers: { "content-type": "application/x-www-form-urlencoded" }, body: form.toString(), signal }),
    );
    if (!r.ok) return { ok: false, error: `token refresh failed (${r.status})` };
    let j;
    try {
      j = JSON.parse(await r.text());
    } catch {
      return { ok: false, error: "token refresh: bad response" };
    }
    if (!j.access_token) return { ok: false, error: "token refresh: no access_token" };
    return { ok: true, accessToken: j.access_token, expiresIn: j.expires_in };
  } catch {
    return { ok: false, error: "token refresh error" };
  }
};

/**
 * Make an authorized request to a service. cfg = {baseUrl, accessToken, refresh:{tokenUri,refreshToken,
 * clientId,clientSecret}, onToken}. req = {method, path, query, body, contentType}.
 * @returns {Promise<{ok:boolean, status:number, body?:string, error?:string}>}
 */
export const callService = async (cfg, { method = "GET", path = "", query = "", body = "", contentType } = {}) => {
  // Last line of defence, whatever the caller checked: never hand fetch a path it would resolve elsewhere.
  if (!safeConnectorPath(path)) return { ok: false, status: 0, error: "unsafe path" };
  const url = cfg.baseUrl + String(path).replace(/^\/+/, "") + (query ? (query.startsWith("?") ? query : "?" + query) : "");
  const m = String(method).toUpperCase();
  const doFetch = (token) =>
    withTimeout((signal) => {
      const headers = { authorization: "Bearer " + token };
      const opts = { method: m, headers, signal };
      if (body && m !== "GET" && m !== "HEAD") {
        opts.body = body;
        headers["content-type"] = contentType || "application/json";
      }
      return fetch(url, opts);
    });
  const refresh = async () => {
    const rf = await refreshAccessToken(cfg.refresh || {});
    if (!rf.ok) return null;
    cfg.onToken && cfg.onToken(rf.accessToken);
    return rf.accessToken;
  };
  try {
    let token = cfg.accessToken;
    if (!token) {
      token = await refresh();
      if (!token) return { ok: false, status: 401, error: "could not obtain access token" };
    }
    let r = await doFetch(token);
    if (r.status === 401 && cfg.refresh) {
      // expired → refresh ONCE and retry (never loop)
      const t2 = await refresh();
      if (!t2) return { ok: false, status: 401, error: "token refresh failed" };
      r = await doFetch(t2);
    }
    return { ok: r.status >= 200 && r.status < 300, status: r.status, body: await r.text() };
  } catch {
    return { ok: false, status: 0, error: "request error" };
  }
};
