# host-test

Native test host for pai:os apps (Rust + wasmtime, component model).

## CLI

```
host-test run  <bundle> [--events <file>] [--timeout-ms 1000] [--memory-mb 64]
host-test fuzz <bundle> [--n 200] [--seed 1337] [--timeout-ms 1000] [--memory-mb 64]
```

A `<bundle>` is a directory with `manifest.toml` + `app.wasm`. The events file
is a JSON array of event objects delivered to `on-event`. Both commands print a
JSON report to stdout and exit non-zero if the app misbehaved (the host itself
never crashes).

## What it enforces

- **Capability linking** — only the interfaces granted by the manifest are
  linked. `ui`, `view` and `log` are always available; every other interface of
  `contracts/wit/world.wit` is gated by its capability. A component importing an
  ungranted pai:os interface fails to instantiate.
- **Sealed WASI** — std-based apps get the WASI substrate with no ambient
  authority (no preopened dirs, empty env, no stdio). Real authority stays in
  the pai:os interfaces.
- **Time bound** — epoch interruption stops a runaway app near the timeout
  (default 1 s budget).
- **Memory** — `StoreLimits` caps linear memory and sets `memories = 1`
  (audit F3), plus table/instance caps.
- **Boundary sizes** — `ui.render` trees > 256 KiB and over-quota storage are
  rejected with an error to the app, never a host crash (audit F2).
- **Schema** — every `ui.render` tree is validated against
  `contracts/schema/cards.schema.json`, and every `view.present` document against
  `contracts/schema/view.schema.json`. Both are compiled in: rebuild after a change
  to a schema.

## Tests

`cargo test --release` runs `tests/acceptance.rs` against the fixtures under
`fixtures/`. Build the fixture bundles first:

```
bash fixtures/assemble.sh
```

`make host-test` (from the repo root) does both.
