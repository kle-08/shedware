# Device capabilities — what an app may ask of the owner's device

An app is WASM in an opaque frame: it cannot reach the browser's device APIs. Only the shell can, so each
device feature is a narrow request the app makes of the shell, gated by the app's manifest.

| what | app side | grant | who else asks the owner |
|---|---|---|---|
| copy text out | `copy` / `copy-from` on a view node (view-layer.md section 4) | none — the owner's tap is the grant | nobody |
| location | `location::request()` → `on_event {source:"location", id, ok, lat, lon, accuracy, error}` | `[capabilities.location]`, sensitive (owner signs) | the browser, once per origin |
| take a photo | `files::request-photo(prompt)` → the `files` upload event | `[capabilities.files]` (already sensitive) | the phone's own camera screen |

## Location

- Coarse by default: lat/lon rounded to 2 decimals (about 1 km), accuracy reported as at least 1000 m.
  `precise = true` under `[capabilities.location]` gives the device's own reading; gaining it later counts as
  a new sensitive grant (`gainedSensitive`).
- The shell asks the browser (`navigator.geolocation`), 15 s timeout, a fix up to 5 minutes old is reused.
- Refusals come back as `ok:false` with a reason: no grant, page not secure, owner refused, timeout, no fix.
- A phone must open the OS over https — the browser offers no location to a plain-http page.
- Headless runs never prompt: the shell answers a fixed place when the browser is automated
  (`navigator.webdriver`), the playtest harness answers `mocks.location` (default: the same place), and a
  scheduled run on the server answers `ok:false` (there is no device there).

## Photo

`request-photo` is the upload path with the device's camera requested (`<input type=file accept="image/*"
capture>` owned by the SDK, clicked inside the owner's tap). A phone opens its camera; a desktop browser has
no such path and shows an image picker. One photo per call; it is device-signed and stored exactly like an
upload, and the app sees only the resulting key.

## Not built

Microphone, notifications while the app is closed (needs server push + `schedule`), keeping the screen
awake, bluetooth, wifi, contacts.
