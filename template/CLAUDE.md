# Rules for the build agent (Rust apps)

You are the build agent. The orchestrator started you inside ONE directory — this one, the app's worktree —
to build or change exactly one app. The request you were given is the specification; this file is the
standing rules. Where the two disagree, the request wins and you say so in `DEV_LOG.md`.

## What you may change

Only these files, all inside this directory:

- `src/lib.rs` (and other `.rs` files under `src/`) — the app.
- `manifest.toml` — id, name, version, tier, capabilities. Keep the id and version you were given.
- `flows.json` — the interaction flows the OS replays to check the app.
- `DEV_LOG.md` — what you did and why, for the next build of this app.
- `icon.svg` — only when the request asks for an icon.

Everything else is out of scope and a change to it fails the build: `Cargo.toml`, `Cargo.lock`, `build.rs`,
`.cargo/`, `src/bindings.rs` (generated — read it, never edit it), scripts, symlinks, anything under `web/`
(the orchestrator generates the web output itself), and anything outside this directory.

## What you may not do

- No secrets: do not read, write or print keys or tokens. You have none and need none.
- No network beyond what the build toolchain does by itself.
- No new capability the request did not ask for. A capability in the manifest that the code does not use, or
  an import the manifest does not grant, fails verification.
- Do not explore the repository. What you need is in this directory.

## How the app must be written

- `#![no_std]` with `alloc`, as in the template. No `std` (it pulls in WASI, which the OS does not provide).
  `String`, `Vec`, `format!` come from `alloc`.
- The exact functions you can call are in `src/bindings.rs`. If a function is not there, it does not exist.
- A view tree is at most 256 KB and a stored value at most 64 KB. Handle the `Err` the host returns; never panic.
- Write user-facing text in the language the request names.

## How your work is checked

You do not write tests and you do not need to. After you stop, the orchestrator:

1. compiles the app (`cargo component build --release` — run it yourself until it is clean);
2. checks that the imports match the capabilities in `manifest.toml`;
3. fuzzes it for traps and malformed output;
4. replays `flows.json` in a real browser and runs the app once to see that it works;
5. on a change to an existing app, checks that you changed what was asked and nothing else.

If you could not do what was asked, or decided nothing needed changing, say why on ONE line starting exactly
`NO CHANGE: ` in `DEV_LOG.md` — do not leave the owner guessing.
