# Install on an Ubuntu VM

Shedware runs on one always-on machine that you own. This page installs it directly on Ubuntu 24.04, without
Docker. It was written from a real install on a fresh 4 CPU / 8 GB cloud VM (2026-12-15). For Docker, see
`docker/README.md`.

## What you need

- Ubuntu 24.04, x86-64, **4 GB of memory or more** (8 GB is comfortable). Compiling the test host peaks near
  1.8 GB, and a build runs two model processes and a headless browser at once. 1–2 GB machines do not work.
- About 6 GB of disk for the toolchains.
- A Claude sign-in, or another model backend: the variables are listed in `.env.example` and explained in
  `docker/README.md` ("Model backend"); they apply from source too. Using the OS costs model usage either way.
- An ordinary user to run the OS as. **Never run it as root.**

## Install

```bash
git clone <this repository> personal-ai-os && cd personal-ai-os
sudo tools/install-ubuntu.sh system    # packages, Node 22, Chrome, AppArmor profiles: about 2 minutes
tools/install-ubuntu.sh user           # Rust, the test host, node modules, a self-check: about 10 minutes
claude                                 # sign in once: /login, then /exit
```

The second command ends with a self-check. It must say `everything the OS needs is here`.

## Start

```bash
AGENT=1 node orchestrator/run.mjs      # the OS, on 127.0.0.1:8790
cd host-web && node serve.mjs          # the shell, on localhost:8787
```

Both listen on the machine itself only. Nothing is reachable from the internet.

To keep them running without a terminal (started with the machine, started again when one dies or stops
answering), install them as services of your user: `tools/install-service.sh install`, see `docs/keep-running.md`.

## Open it from your phone or laptop

The shell needs HTTPS anywhere but `localhost` (the browser only offers its cryptography there, and pairing a
device depends on it). The intended way is a private network. With Tailscale:

```bash
sudo tailscale up
sudo tailscale serve --bg --https=443 http://127.0.0.1:8787
sudo tailscale serve --bg --https=8790 http://127.0.0.1:8790
```

Then start the orchestrator with the shell's address allowed, and open that address on a device in your
tailnet:

```bash
PAI_ALLOWED_ORIGINS=https://<machine>.<tailnet>.ts.net AGENT=1 node orchestrator/run.mjs
```

Under the services, that setting goes in the settings file instead (`docs/keep-running.md`).

The first device to open the shell becomes the owner's device.
Every later device needs a pairing code: a device that is already paired shows it after the owner confirms
there (Settings → Devices), and the orchestrator prints it in its log (`journalctl --user -u pai-os-orchestrator`
under the services). Until that first device is paired the API is open to whoever reaches the port: open the
shell yourself before you make it reachable.

## Why the install touches AppArmor

Every program Shedware does not trust (the agent that writes an app, scripts that process your files, a local
MCP server) runs in a cage made with `bwrap`, and the OS refuses to run them without one. A cage needs a user
namespace. Ubuntu 23.10 and later deny user namespaces to any program that has no AppArmor profile allowing
it, and they ship no such profile for `bwrap` or `pasta`. On a fresh Ubuntu 24.04 no cage starts and no app
can be built.

`tools/install-ubuntu.sh apparmor` installs two small profiles (`tools/apparmor/`) that allow exactly those
two programs to create a user namespace. The restriction stays on for everything else. Know what this means:
any program on the machine that can run `bwrap` can then get a user namespace through it. On a machine
dedicated to Shedware that is the same position every other Linux distribution is in by default. If you would
rather not change AppArmor on the host, use the Docker image.

When a cage cannot start, the orchestrator says why on its first lines (`[cage] …`), and
`tools/install-ubuntu.sh check` prints the same.

## Other distributions

Not tested. You need: Node 22, `bwrap`, `passt` (for `pasta`), `podman`, a C toolchain, `ffmpeg`, Google Chrome or
Chromium as `google-chrome`, Rust with the `wasm32-wasip1` target, `cargo-component`, `wasm-tools`, `jco`, and
the model CLI. Then `tools/install-ubuntu.sh user` does the rest and checks it.
