# audio-library (client)

A tiny end-to-end client for the `external-bucket` capability (docs/design/external-bucket.md). It is a CLIENT
over a bucket the owner registered (id `audio-library`). The app never holds creds or does SigV4: it names
keys, the OS signs server-side.

What it exercises (see `flows.json`):
- `bucket::list_keys("audio/")` → build the library.
- `bucket::get("meta/library.json")` → small control JSON (<=256 KB).
- a `video` media node with `bucket-key` → Range-streamed playback (bytes never cross WASM; a `<video>`
  element plays an audio-only `.m4a`).
- `bucket::put("meta/state.json", ...)` → write back the last-played track (declared write prefix).

## Build

    cargo component build --release          # → target/wasm32-wasip1/release/app.wasm

Then transpile with jco (as host-web/build.sh does for the other apps) to produce `apps/audio-library/`.

## Prerequisites (owner, one-time)

1. Put the R2 creds in the vault `~/.config/pai-os/secrets.json`:
   `{ "AUDIO_LIBRARY_R2_ACCESS_KEY": "<r2.accessKeyId>", "AUDIO_LIBRARY_R2_SECRET_KEY": "<r2.secretAccessKey>" }`
2. Device-sign-register the bucket (POST `/bucket/register`, signature over `register-bucket:<regHash>`):
   `{ "id":"audio-library", "accountId":"<cf acct>", "bucket":"<bucket>", "secretRefs":{ "accessKey":"AUDIO_LIBRARY_R2_ACCESS_KEY", "secretKey":"AUDIO_LIBRARY_R2_SECRET_KEY" } }`
3. Approve the app's `[capabilities.bucket]` at publish (sensitive → device-sign).
