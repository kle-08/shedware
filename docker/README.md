# Running PAI-OS with Docker

One image runs the whole OS: the orchestrator (brain + build pipeline), the PWA, and the full Rust→WASM
build toolchain (Rust, cargo-component, wasm-tools, jco), plus the build cage (bwrap), the render engine
(chromium). No host toolchain setup. (The non-Claude build agent, aider, is opt-in — see below.)

## Quick start

```bash
cp .env.example .env
# edit .env — set ONE model backend (see below)
docker compose up        # add -d to run detached
```

> The compose file builds on the **host network** (`build.network: host`) because some Docker bridge
> networks break the Rust-toolchain download during the image build. If you build the image by hand, use
> `docker build --network=host -t pai-os:local .`. The build pulls Rust + Chromium and is ~3.1 GB
> (the runtime *is* a build environment, so the Rust→WASM toolchain can't be stripped out).

Then open **http://127.0.0.1:8787**.

The only thing you must provide is a model backend — an AI OS needs a model. Everything else defaults to
zero-setup: SQLite on disk, and a local-filesystem blob store (no Cloudflare/R2 needed).

## Choosing a model backend (pick one in `.env`)

| Option | What it is | Cost |
|---|---|---|
| `CLAUDE_CODE_OAUTH_TOKEN` | Your Claude subscription, headless. Run `claude setup-token` on a logged-in machine, paste the token. Covers brain **and** builds. | Billed to your sub (has rate caps) |
| `PAI_LLM_PROVIDER=openai` + `PAI_OPENAI_KEY` | OpenAI or any OpenAI-compatible endpoint (Ollama, LM Studio, OpenRouter, Groq, LiteLLM) | Pay-per-use (or free for local Ollama) |
| `PAI_LLM_PROVIDER=anthropic` + `PAI_ANTHROPIC_KEY` | Anthropic API | Pay-per-use |

For any **non-Claude** backend, app builds need aider (the model-agnostic coding agent) instead of Claude
Code. aider is **opt-in** to keep the image ~0.9 GB smaller — rebuild with it included:

```bash
docker build --network=host --build-arg INSTALL_AIDER=true -t pai-os:local .
```

then set `PAI_BUILD_AGENT=aider` + `PAI_BUILD_MODEL=...` in `.env` (see `.env.example`). The default image
(Claude backend) does not need it.

Local Ollama on the host: `PAI_LLM_BASE_URL=http://host.docker.internal:11434/v1` (no key needed).

## Security: read before exposing it

Every route of the API needs a session from a **paired device**. The first browser that loads the shell
becomes the owner's device; any later device needs a pairing code, shown on a paired device after the owner
confirms there (Settings → Devices) and printed in the container's log. Until that first pairing the API is
open to whoever reaches the port, so open the shell yourself before you let anything else reach it. What is
and is not enforced, row by row: `docs/security-claims.md`.

The compose file binds both ports to `127.0.0.1`, so nothing is exposed by default.

- **On your own machine:** works as it is at `http://127.0.0.1:8787`.
- **From your phone or another device:** put it on a private network. The shell needs HTTPS anywhere but
  `localhost`. With Tailscale on the host, serve BOTH ports (8787 and 8790) over HTTPS and set
  `PAI_ALLOWED_ORIGINS` to the shell's address: the commands are in `docs/install-ubuntu.md`.
- **On a machine others can reach:** never bind to `0.0.0.0`.

The container runs the OS as root, with seccomp and AppArmor unconfined and two added capabilities (see Notes).
From source, the OS runs as an ordinary user.

## What does not work in the image

- **The service tier** (containers the OS builds and runs for an app): the image has no `podman`. Asking for
  a service is answered with "no container runtime". To use services, run the OS from source.
- **Local (stdio) MCP connectors**: see Notes.
- The compile of a Rust app runs in the cage with the network off since 2026-12-18; that has not been run in
  the image yet.

## Persistence

Three named volumes hold the state:

- `pai-data` → `/data`: owner signing keys and the vault (`~/.config/pai-os/secrets.json`), the local blob
  store, the model CLI's sign-in (`~/.claude`), and the SQLite database.
- `pai-registry` → the registry: every version of every app, designs, the device keys.
- `pai-web-apps` → the installed apps as the shell serves them. (Added 2026-12-19: before, they lived in the
  container itself, and `docker compose down` followed by `up` left the registry saying apps were installed
  with nothing to serve. Found by reading the code; not yet tried with a real container.)

Back these up to keep your apps and data. `docker compose down` keeps them; `down -v` deletes them. Deleted
apps kept for restore (the trash) are not on a volume.

## Notes

- **bwrap in a container** needs user namespaces: the compose file sets `seccomp:unconfined`,
  `apparmor:unconfined`, and `cap_add: SYS_ADMIN, NET_ADMIN` (NET_ADMIN lets the cage cut the network for file scripts and PDF export). Some hosts additionally require `privileged: true` —
  add it if builds fail with a bwrap/namespace error.
- **Local (stdio) MCP connectors do not run in the container.** Their cage uses `pasta` for a private
  network, and pasta cannot start inside Docker's default container (it mounts its own `/proc`, which Docker's
  masked `/proc` forbids). The OS refuses them with a clear message, never runs them unconfined. HTTP MCP
  connectors and everything else work. To use a local MCP server, run the OS directly on the machine.
- **First app build** is a little slower while cargo fetches crates into the volume; later builds are warm.
- **Require real R2** instead of the local blob store: set `PAI_FORCE_R2=1` and put R2 creds in the vault.
