> **Replaced on 2026-12-19 by [`docs/capabilities.md`](../capabilities.md) ("What an app can be granted"), written from the code.** This page was
> first written 2026-11-28 and is kept as it was: parts of it are out of date (file names, limits, what is built).

# Capability: `connector` — OS-mediated access to the owner's authorized external services

## Goal
Let a sandboxed WASM app use the owner's real external services (Gmail first; later Calendar/Drive/others)
WITHOUT ever holding the OAuth token or seeing credentials — the orchestrator (trusted) injects the token
and makes the HTTPS call server-side. This is the same shape as the external-bucket cap, generalized from
"one R2 bucket" to "any owner-registered service API". First service to prove end-to-end: **Gmail**.

## Model — mirror the `bucket` cap exactly
Study `orchestrator/integrations/bucket-client.mjs`, `orchestrator/integrations/bucket-registry.mjs`, and `server.mjs` `handleBucketOp` + the bucket
register endpoint, and follow that structure. The ONLY real new wrinkle vs bucket is OAuth token refresh
(R2 keys are static; OAuth access tokens expire ~1h and must be refreshed with a refresh token).

- App declares `[capabilities.connector] name="<registered connector id>"` (+ optional `allow` = method/path
  prefixes it may call). SENSITIVE → owner device-sign at publish (same as bucket). `gainedSensitive` applies.
- New `pai:os/connector` WIT interface (ASYNC, like net/bucket): `request(...)` returns a request-id; the
  result arrives via `on_event {source:"connector", id, status, body|error}`.
- The OS resolves the connector id → a registry entry (base URL + token vault-refs + allow rules), obtains a
  VALID access token (refreshing if expired), and does `fetch(baseUrl + path, { method, headers:{Authorization:
  "Bearer <token>"}, body })`. The app never receives the token. Body caps like bucket (get/put <=256KB).

## Files (all NEW or small edits — mirror the bucket cap's files)
- **NEW `orchestrator/integrations/connector-client.mjs`** — the HTTP client: `callService(cfg, {method, path, query, body,
  contentType})` → `{status, body}`. Injects `Authorization: Bearer <accessToken>`. Handles OAuth2 refresh:
  if the stored access token is expired/4xx-unauthorized, POST to `cfg.auth.tokenUri` with
  `grant_type=refresh_token, refresh_token, client_id, client_secret` → new access token (+ expiry); persist
  the refreshed token back to the vault via the resolver. Keep it provider-generic (OAuth2 refresh is standard).
- **NEW `orchestrator/integrations/connector-registry.mjs`** — registry (`registry/connectors.json`) + vault resolve, mirroring
  `buckets.mjs`. A connector entry:
  ```json
  { "id": "gmail", "service": "gmail", "base_url": "https://gmail.googleapis.com/gmail/v1/users/me/",
    "auth": { "type": "oauth2", "token_uri": "https://oauth2.googleapis.com/token",
              "secret_refs": { "access_token": "GMAIL_ACCESS_TOKEN", "refresh_token": "GMAIL_REFRESH_TOKEN",
                               "client_id": "GMAIL_CLIENT_ID", "client_secret": "GMAIL_CLIENT_SECRET" } },
    "allow": { "methods": ["GET"], "paths": ["messages", "threads", "labels"] }, "sensitive": true }
  ```
  `secret_refs` are vault key NAMES (resolved at call time; creds never in the registry). Functions:
  `normalizeReg/getConnectorReg/regHash/saveConnectorReg/resolveConnectorCfg/pathAllowed/methodAllowed` —
  mirror the bucket ones. The refreshed access token is written back through the vault (not the registry).
- **EDIT `orchestrator/runtime/capabilities.mjs`** — add `{ name:"connector", import:"pai:os/connector@0.1.0",
  sensitive:true, granted:(c)=>!!c.connector }`; `parseManifestCaps`: `[capabilities.connector] name="..."`
  (+ optional `allow`). It's sensitive → `gainedSensitive` forces owner approval on grant (already wired).
- **EDIT `orchestrator/server.mjs`** — `handleConnectorOp({app_id, connector, method, path, query, body})`:
  verify the app is granted this connector id, enforce the registry `allow` (method + path prefix) AND the
  app's own declared `allow` (intersection — never wider), apply a per-app daily cap (reuse the net/ai usage
  counter pattern), resolve cfg, `callService`, return `{ok, status, body|error}` (cap body size). Post the
  result so the client delivers `connector-result` → `on_event`. Also an owner-signed `POST /connector/register`
  (device-sign), mirroring `/bucket/register`. The access-token refresh persists via the vault, never exposed.
- **EDIT `orchestrator/runtime/app-imports.mjs`** — add the `pai:os/connector` import block: `request(...)` posts
  `{type:"connector-op", id, connector, method, path, query, body}` and returns the request-id (mirror the
  bucket block). If any method name is multi-word, expose BOTH the hyphen and camelCase spellings (jco gotcha).
- **EDIT `host-web/js/sdk.js` + `host-web/js/sandbox.js` + `orchestrator/runtime/app-runtime.mjs`** — bridge
  `connector-op` → shell → orchestrator → `connector-result` → `on_event {source:"connector", id, status,
   body, error}` (mirror the bucket-op / bucket-result plumbing exactly). BUMP `host-web/sw.js` CACHE version.
- **EDIT `orchestrator/build/builder.mjs` + `master.mjs`** — awareness: an app that reads/acts on the owner's email/
  calendar/drive is a `create_app` with `[capabilities.connector] name="<id>"`; the OS mediates + holds the
  token. Do NOT tell the user to paste credentials.

## WIT (`contracts/wit/world.wit`)
```
interface connector {
  /// Make an authorized request to a registered external service. `path` is relative to the service's base
  /// URL; `query` is a raw query string (may be ""). `body` is "" for GET. Returns a request-id; the result
  /// arrives via on_event {source:"connector", id, status, body|error}.
  request: func(connector: string, method: string, path: string, query: string, body: string) -> result<string, string>;
}
```
Add it to the world imports (gated by the cap, like net/bucket).

## Gmail specifics (the proof target)
- base URL `https://gmail.googleapis.com/gmail/v1/users/me/`; e.g. `GET messages?q=is:unread` → id list, then
  `GET messages/<id>?format=metadata` for headers. Scope the registry `allow` to read-only (`methods:["GET"]`,
  `paths:["messages","threads","labels"]`) for the first cut.
- OAuth2: a Google access token (~1h) + refresh token + client id/secret, token_uri
  `https://oauth2.googleapis.com/token`. The agent builds + tests the REFRESH flow with MOCKS; the REAL
  Gmail token is dev-bootstrapped into the vault by the owner LATER (do not need real creds to build/test).

## Tests — `orchestrator/tests/connector-test.mjs` (mirror bucket-test.mjs)
- OAuth refresh: a stubbed token endpoint; assert an expired access token triggers a refresh, the new token is
  used + persisted, and a 401 on first try triggers one refresh+retry (not an infinite loop).
- Allowlist enforcement: a method/path OUTSIDE the registry `allow` (or the app's declared `allow`) is rejected
  BEFORE any network call; intersection is never wider than either side.
- Daily cap: over-cap request rejected.
- No real network: all HTTP mocked (like playtest/bucket tests); assert the real fetch is never hit.
- Token never leaks: the access/refresh token must NOT appear in any value returned to the app or in logs
  (assertNotIn — the Octopus secrets-never-echoed habit).
Keep every existing suite green; run with node 22 + ~/.cargo/bin on PATH.

## Security / constraints (same discipline as bucket + player)
- SENSITIVE cap → owner device-sign on grant; the OS holds the token (vault-only), app never sees it; the
  read-mask already hides the vault from the build agent.
- Enforce the registry allow (method+path) AND the app's declared allow — intersection, never wider. Daily cap.
- CORE change (WIT + capabilities + server + sdk). Build in an ISOLATED worktree; do NOT edit the live tree.
  The build agent must stay in its worktree (bwrap). Do NOT loosen any signing/permission/capability gate.
- Mirror the bucket cap's code structure closely — it is the proven template; this is its generalization.

---

## MCP backend — transports and registration (current state)

A connector id can resolve to an MCP server (`registry/mcp.json`). Two transports:

| transport | what runs | how it is registered | isolation |
|---|---|---|---|
| `http` | nothing on this machine — the OS makes HTTPS calls to the provider's MCP endpoint (`mcp-http-client.mjs`) | **in the product**: the master emits `propose_connector`, the shell shows a card (host, allowed tools, secret NAME), the owner device-signs `register-mcp:<regHash>` → `POST /connector/register` | https + public host only, no redirects, bounded size/time |
| `stdio` | a local command (third-party code) | by hand in `registry/mcp.json` — never proposed by the master | the MCP cage (`mcp-cage.mjs`): private files, private network, minimal env; refused without bwrap + pasta |

http record: `{ id, transport:"http", url, auth?: {type:"bearer", secret} | {type:"header", header, secret}, allow:{tools:[…]} }`.
`secret` is a vault key NAME. After registration the shell shows the secrets form for missing names (`/secret/set`
accepts names a registered connector declares); once the secret is present the OS lists the server's tools, caches
them (`registry/mcp-tools.json`) and reports in chat.

The cached tool list is given to the master (what each connector offers, whether it is ready) and — for the
connectors a build request names or the app already uses — to the build agent, with argument schemas.

The cache holds every tool the server offers. A build is shown only those the registration allows; the master
is also given the NAMES of the others, so it can propose allowing one.

**Changing the allowed tools.** The master emits `propose_connector_tools {id, tools}` with the complete new
list. The OS lists the server's tools, and the shell shows a card: the list now, the list after, what is added
and removed, and any name the server does not offer. The owner's device signs
`connector-tools:<regHash of the record with the new list>` → `POST /connector/tools {id, tools, signature}`.
Only `allow.tools` is written, so this also serves a `stdio` connector registered by hand: its command, arguments
and secret names cannot change this way, and a record edited after the card was shown no longer matches the
signature.

Endpoints: `POST /connector/tools {id, tools, signature}`, `POST /connector/register {record, signature}`, `POST /connector/remove {id, signature}` (signs
`remove-connector:<id>`; no shell UI yet), `GET /connector/list` (no secrets).
