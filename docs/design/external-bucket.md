> **Design note, first written 2026-11-26. Kept as it was written; it is not a description of the code today.**
> Built. One statement here is wrong today and matters: an app that names no `write` list may write NOTHING (the note says the whole bucket). Reading with no `read` list is still the whole bucket.
> What is true now: the reference pages listed in [`docs/README.md`](../README.md).

# Capability: `external-bucket` — OS-mediated access to an owner's own S3/R2 bucket

## Goal
Let a sandboxed WASM app READ, STREAM, and WRITE objects in **an owner's own cloud bucket** (e.g. the
`audio-library` Cloudflare R2 bucket) **without the app ever holding creds or doing SigV4** — because a
`#![no_std]` WASM app in an opaque-origin iframe cannot do SigV4, cannot make raw HTTPS with custom
`Authorization`/`x-amz-*` headers, and cannot stream multi-MB media through the view tree.

The **orchestrator (trusted VM code, already online)** does all S3 work; the app only names keys. This is
the single bridge that lets an "audio-library" style client live in the OS while its download pipeline
stays outside (home script or, later, a service-tier container) writing to the same bucket.

## Non-goals
- NOT the download/transcode pipeline (yt-dlp/ffmpeg) — that stays a VM-side job / service-tier container.
- NOT a container, NOT an egress proxy — this is **entirely OS-side**. The orchestrator is trusted and
  already has internet, so OS→R2 just works; no per-container egress machinery is involved.
- NOT a general "any bucket" free-for-all — an app reaches only a bucket the **owner registered** and the
  app **declared** in its manifest.

## Security model (per owner's stance: "my bucket, my risk")
- **Creds live ONLY in the vault** (`~/.config/pai-os/secrets.json`), loaded by the orchestrator at call
  time, used for SigV4 **server-side**. They never enter the bundle, the registry, the app, or any log.
  The app literally cannot read them (same guarantee as every other secret).
- **OS responsibility is exactly two things:** (1) creds don't leak (vault + SigV4 is OS-only); (2) only a
  registered bucket + a declaring, owner-approved app can touch it. **That's it.**
- **Within that, misuse of the owner's own bucket is the owner's risk** — the OS does NOT police which
  prefixes/objects get overwritten. Prefix narrowing is OPTIONAL (an app MAY declare `read`/`write`
  prefixes to limit itself), default = the whole bucket. Do not over-engineer per-object policy.
- **Registering a bucket is SENSITIVE → owner device-sign** (reuses `gainedSensitive`/the approval gate).
  An app declaring `[capabilities.bucket]` is likewise a sensitive capability → owner approves at publish.
- Do NOT loosen any existing signing/capability code. This adds a capability; it must not weaken the gate.

## R2/S3 protocol (verified against the audio-library client — match it exactly)
- Endpoint, **path-style**: `https://<accountId>.r2.cloudflarestorage.com/<bucket>/<key>`
- Signing: **AWS SigV4**, `AWS4-HMAC-SHA256`, **region `auto`**, **service `s3`**. Signed headers:
  `host`, `x-amz-content-sha256`, `x-amz-date`, `Authorization`.
- Ops needed:
  - **GET** object (small body, OR a **Range** request for streaming media).
  - **PUT** object (`x-amz-content-sha256` = sha256 of body, a `content-type`).
  - **LIST**: ListObjectsV2 — query `list-type=2&max-keys=1000&prefix=<enc>`, parse the XML `<Key>` +
    `<LastModified>`.
- `x-amz-content-sha256` for an empty-payload GET/LIST is the well-known `EMPTY_SHA256`
  (`e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855`).

## Owner bucket registration (one-time, device-signed)
A registration record (stored in `orchestrator/registry/buckets.json` — NOT the creds):
```json
{ "id": "audio-library",
  "accountId": "<cloudflare account id>",
  "bucket": "<bucket name>",
  "endpoint": "<accountId>.r2.cloudflarestorage.com",
  "secretRefs": { "accessKey": "AUDIO_LIBRARY_R2_ACCESS_KEY", "secretKey": "AUDIO_LIBRARY_R2_SECRET_KEY" } }
```
The two `secretRefs` point at vault entries in `~/.config/pai-os/secrets.json`:
```json
{ "AUDIO_LIBRARY_R2_ACCESS_KEY": "<r2.accessKeyId>", "AUDIO_LIBRARY_R2_SECRET_KEY": "<r2.secretAccessKey>" }
```
(The four values an S3-compatible client is configured with: account id, bucket, access key id and
secret access key.) Registering/overwriting a bucket requires an owner device signature.

## App capability declaration (manifest.toml)
```toml
[capabilities.bucket]
name = "audio-library"          # must match a registered bucket id
read  = ["audio/", ".meta/"]    # OPTIONAL prefix narrowing; omit = whole bucket
write = ["meta/state.json", "meta/config.decision.json", ".meta/ingest/requests.json"]
```
`name` is required; `read`/`write` optional (default = full bucket, owner's risk). This is a SENSITIVE
capability (owner approves at publish, like `net`/`schedule`).

## App-facing API
### New WIT interface `pai:os/bucket` (add to contracts/wit, regenerate bindings)
Async request/result, same shape as `net`/`ai`/`files` (returns a request-id; result via `on_event`):
```
get(key: string) -> string              // request-id; result {source:"bucket", op:"get", key, ok, body, error}
list(prefix: string) -> string          // request-id; result {source:"bucket", op:"list", prefix, keys:[...], items:[{key, lastModified}], error}
                                        // keys: plain strings; items: the same keys with their last-modified time (ISO 8601 string)
put(key: string, content: string, content-type: string) -> string   // result {op:"put", key, ok, error}
```
- `get`/`put` are for **small objects** (JSON/text/markdown): the `.meta/**` control files, `state.json`,
  `config.decision.json`, `catalog`, `preferences.md`. Body passes through WASM → **cap at 256 KB**
  (reject larger with an err; large media must use the media node below, never `get`).
- `list` returns keys (optionally with last-modified) so the app can build the library from `audio/**`.

### Large media = a media node with `bucket-key` (NO bytes through WASM)
Extend the existing media-key machinery (host-web/js/sdk.js) so `img`/`video` accept a `bucket-key`:
```json
{"t":"video","a":{"bucket-key":"audio/aB3dEf6Gh7I.m4a","controls":"true"}}
{"t":"img","a":{"bucket-key":"audio/aB3dEf6Gh7I.webp"}}
```
The shell resolves `bucket-key` to an **OS-minted streaming URL on the OS media origin** (so it passes the
app iframe CSP — a raw R2 URL would be a different origin and be blocked). Audio plays through a `<video>`
element (there is no `<audio>` tag in the allowlist; a video element plays an audio-only `.m4a` fine).

## OS-side implementation
1. **`orchestrator/integrations/bucket-client.mjs`** — a general external-bucket S3 client: SigV4 (region `auto`, service `s3`,
   path-style) + `get({cfg,key,range?})`, `put({cfg,key,body,contentType})`, `list({cfg,prefix})`. `cfg`
   carries endpoint/bucket + the resolved access/secret keys. Mirrors the audio-library `AwsV4Signer`
   + `R2Client` logic. (Factor shared SigV4 out of the existing `r2.mjs` if practical.)
2. **Registration + vault**: load/save `buckets.json`; resolve `secretRefs` → vault at call time; an
   owner-signed `register_bucket` path.
3. **`capabilities.mjs`**: parse `[capabilities.bucket]` (name + optional read/write); add `bucket` to
   `allowedImports` (the `pai:os/bucket` import is allowed iff declared); mark it **sensitive**
   (`gainedSensitive`).
4. **Mediation handler** `handleBucketOp(app, {op,key,prefix,content,contentType})`: look up the app's
   declared bucket + the registration; enforce declared read/write prefixes if present; SigV4 via
   `bucket.mjs`; return body/keys/ok. Caps: get/put body ≤ 256 KB.
5. **Streaming endpoint** `GET /bucket/<appId>/<bucketId>/media?key=...`: the OS SigV4-GETs the object and
   **passes Range through** (forward the client's `Range` header to R2, stream the 206 response back with
   `Accept-Ranges`/`Content-Range`/`Content-Type`) so `<video>` can seek. This is the one piece that must
   stream (do NOT buffer whole tracks in memory).
6. **Bridge**: `host-web/js/sandbox.js` forwards a `bucket-op` message → `handleBucketOp`; `sdk.js` adds the
   `pai:os/bucket` import (get/list/put → post message → `file-result`-style correlation) and the
   `bucket-key` → streaming-URL resolver for media nodes.
7. **Master/builder awareness**: add `bucket` to the capability list in builder prompts + the master tool
   doc so a client app can declare it (e.g. "an app that plays my audio-library library").

## Size/limits
- `get`/`put` object ≤ 256 KB (through WASM). Media (any size) ONLY via `bucket-key` streaming.
- `list` ≤ 1000 keys/page (ListObjectsV2 default); add continuation later if needed.

## A concrete mapping (an audio library)
- **Register** bucket id `audio-library` with its endpoint, bucket name and the names of its two vault secrets.
- The client app declares `[capabilities.bucket] name="audio-library"`, `read=["audio/","meta/"]`, `write=["meta/state.json"]`.
- Library: `list("audio/")` builds the catalog; cover pictures through `img bucket-key`.
- Control: `get("meta/library.json")`, `put("meta/state.json", …)`.
- Playback: a media node with `bucket-key`, streamed by Range.

## Testing (NEVER touch the owner's real bucket or real creds — mock everything)
- **SigV4 unit tests** against known AWS SigV4 test vectors (canonical request + string-to-sign + signature)
  — deterministic, offline.
- **get/list/put** against a **mocked fetch** (or a local fake-S3 served by the test) returning canned
  bodies/XML; assert correct method, path-style URL, signed headers, prefix enforcement, 256 KB cap.
- **Streaming**: a local HTTP fixture that honors `Range` → assert the endpoint forwards Range and relays
  206 + `Content-Range` without buffering the whole body.
- **Capability**: `[capabilities.bucket]` parses; the `pai:os/bucket` import is rejected unless declared;
  registering a bucket requires an owner signature; a write outside a declared `write` prefix (when
  declared) is rejected.
- Keep every existing suite green (test / entity / sched / playtest / app-repo / service-*).

## Build order (incremental — not expected to land in one shot)
1. `bucket.mjs` (SigV4 + get/put/list) + SigV4 unit tests (mock fetch). ← start here, pure + offline
2. `buckets.json` registration + vault resolve + owner-signed register path.
3. `capabilities.mjs` parse + allowedImports + sensitive; builder/master awareness.
4. WIT `pai:os/bucket` + sdk.js import + sandbox.js bridge + `handleBucketOp` (get/list/put round-trip).
5. Streaming endpoint (Range passthrough) + `bucket-key` media resolver in sdk.js.
6. A tiny audio-library client app (list + get JSON + stream one track) as an end-to-end smoke.
