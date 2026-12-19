> **Replaced on 2026-12-19 by [`docs/capabilities.md`](../capabilities.md) ("What an app can be granted"), written from the code.** This page was
> first written 2026-11-16 and is kept as it was: parts of it are out of date (file names, limits, what is built).

# `files` capability — host-mediated blob storage

Apps store binary/large content (images, exports, caches) that doesn't fit the
small `scratch`/`storage` KV or the structured `data` entity store. Backed by R2;
the app NEVER touches R2 or a key — it asks, the orchestrator does the op. Mirrors
`net`/`ai` (host-mediated, async, string-at-the-boundary).

## The two spaces

| Space | Bucket key | Who can touch it | Lifecycle |
|---|---|---|---|
| **Private** | `apps/<id>/<key>` | only that app | **nuked when the app is deleted** |
| **Shared** | `shared/<type>/<path>` | apps the owner granted the type | belongs to the TYPE, outlives apps |

The private prefix is derived by the host from the **caller's identity** (the
signed registry row), never from the app — so an app literally cannot name another
app's folder. 90% of apps only ever use their own private space and need no grant.

A key beginning `shared/<type>/` reaches a shared namespace tied to an entity
**type** (`photo`, `doc`, …). This is the blob side of the entity-type linkage
(docs/design/entity-layer.md): a Camera app writes `shared/photo/…`, a Gallery app reads
it, because they share the *type* — not because one derives from the other.

## Manifest

```toml
[capabilities.files]
daily_cap = 200            # ops/day (optional; default 1000)

[capabilities.files.shared] # OPTIONAL — omit for private-only apps
read  = ["photo"]           # may read  shared/photo/…
write = ["photo"]           # may write shared/photo/…
```

`files` is **sensitive**: a newly-gained grant needs owner approval
(`gainedSensitive`). Private access is implied by having the capability at all;
`shared` is the only thing the owner curates — and only when an app wants to reach
*outside* its own folder.

## WIT (pai:os@0.1.0 `files`)

`put/get/delete/list-keys` each return a request-id immediately; the result arrives
via `on-event` as `{"source":"files","id",...,"ok","content"?,"keys"?,"error"?}` —
same async shape as `net`. Content crosses as a **string** (text, or base64 the app
chose). Limits: key ≤ 1024 B, content ≤ 1 MiB/object.

## Enforcement (where each rule lives)

- **Isolation / grant / size / key-sanitising** — `orchestrator/storage/file.mjs` (`resolve`,
  `badKey`). Keys with `..`, control chars, a leading `/`, or a backslash are rejected.
- **Capability + daily cap** — `orchestrator/server.mjs` `handleFileOp` (reads the
  app's caps from the signed registry row; the app can't spoof its id).
- **Import whitelist + owner-sign** — derived from the one registry entry in
  `orchestrator/runtime/capabilities.mjs` (`allowedImports`, `gainedSensitive`).
- **Delete = nuke private** — `handleDelete` calls `file.nukeApp(id)`; shared untouched.
- **Pre-install fuzz** — host-test links `files` only when granted, so an app that
  imports it without the grant fails to instantiate (`missing_import`).

## Not yet

- A true total-storage **quota** (bytes): today only a per-object 1 MiB cap + a daily
  op cap. A bytes quota needs per-key size accounting; the bucket's own lifecycle
  rules are the stopgap.
- **Builder** doesn't emit `[capabilities.files]` yet — teach the view/card prompts
  when the first real file-using app is wanted.
- R2-side pruning of old private folders / shared orphans (declutter job territory).
