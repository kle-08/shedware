# The JavaScript app runtime

An app written in JavaScript runs inside a small JS engine (QuickJS, compiled to WebAssembly). The app's source is
handed to the engine as text; the engine gives it the `pai:os` interfaces the app was granted and nothing else — no
DOM, no network, no timers.

Until 2026-12-16 a JavaScript app was instead compiled together with a 12 MB engine of its own (`jco componentize`,
StarlingMonkey) and needed a WASI shim from every runner. That way is gone from the code (the numbers that decided
it are below). A version of an app stored in that form can still be installed again: going back to it, or restoring
it from the trash, packages the source kept beside it (`refreshOldJsBundle` in `package-app.ts`).

| File | What it is |
| --- | --- |
| `bridge.mjs` | The runtime: starts the engine, limits it (64 MB, 10 s per call), and connects the app's `import … from 'pai:os/<name>@0.1.0'` to the host's functions. The source of `app-loader.js`. |
| `prelude.guest.js` | Runs inside the engine before the app: `TextEncoder`/`TextDecoder`, a `console` that writes to the app's log, timer functions that never fire, and the part of `Intl` an app's screen needs. |
| `build-loader.mjs` | Regenerates `app-loader.js` and `quickjs.wasm` from `bridge.mjs`, `prelude.guest.js` and the pinned engine packages. `--check` tells whether they are up to date (a test runs it). |
| `app-loader.js` | Generated. The runtime bundled into one file, with a marker where an app's source goes. |
| `quickjs.wasm` | The engine, copied from `@jitl/quickjs-wasmfile-release-sync` (QuickJS, MIT). Its licence notices are in the header of `app-loader.js` and in `THIRD-PARTY-NOTICES.md` at the root. |
| `package-app.ts` | Packages one app: its source into a copy of the loader, the engine beside it. Also the checks that need no run (does it parse, what does it import). |

A packaged app is two files in the bundle's `web/` folder, `app.js` and `quickjs.wasm`, about 0.6 MB together. It
keeps the contract every runner already used: `instantiate(getCoreModule, imports)` returning `{ init, onEvent }`.
So the shell, the schedule worker and the playtest worker load it with no change.

## Measured (2026-12-15, one machine, headless Chrome)

Home tiles are the same small widget written three ways; memory is what the browser's processes take on top of an
empty home screen (341 MB).

| | App with its own engine (old) | This runtime | Rust app |
| --- | --- | --- | --- |
| Size of one widget | 12.7 MB | 0.59 MB | 0.19 MB |
| Memory, one home tile | 120 MB | 33 MB | 24 MB |
| Memory, six home tiles | 625 MB | 89 MB | 66 MB |
| Home screen drawn, six tiles | 1.7 s | 0.71 s | 0.66 s |
| A 1,721-line app: time to open | 0.38 s | 0.20 s | |
| …a press answered (median of 60) | 8.5 ms | 4.1 ms | |

Building the same widget with the same model took 1 min 58 s and 8,657 output tokens in JavaScript, 2 min 37 s and
14,298 in Rust (one run each). Not measured on a phone.

## Engine and licence

QuickJS and `quickjs-emscripten` are MIT-licensed. The versions are pinned in `orchestrator/package.json`
(devDependencies: they are needed only to regenerate the two files above, not to run or build an app).

The engine is an interpreter of standard JavaScript and nothing more: no DOM, no `fetch`, no `URL`, no `crypto`.
`prelude.guest.js` adds what an app may fairly expect:

- `TextEncoder`, `TextDecoder` (UTF-8), `structuredClone` (JSON values), `queueMicrotask`, and a `console`.
- `setTimeout`/`setInterval` exist so that calling one is not an error, but never fire: the app only runs when the
  OS calls it. Periodic work uses the OS timer tick.
- `Intl.NumberFormat` (decimal, currency, percent, compact) and `Intl.DateTimeFormat` (the usual date and time
  fields, `dateStyle`/`timeStyle`, local time or UTC), with `toLocaleString`, `toLocaleDateString` and
  `toLocaleTimeString` built on them. Month and weekday names are English and Vietnamese (the OS's two languages);
  another locale gets its own separators and field order, with English names. A test holds 35 common calls to
  exactly what Node's `Intl` prints. Anything else of `Intl` (`RelativeTimeFormat`, `PluralRules`, `Collator`…) is
  absent, so using it throws instead of printing something wrong.
