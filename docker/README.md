# Running Shedware with Docker

One image runs the whole OS: the orchestrator (brain + build pipeline), the PWA, and the full Rust→WASM
build toolchain (Rust, cargo-component, wasm-tools, jco), plus the build cage (bwrap), the render engine
(chromium). No host toolchain setup. (opencode, which writes the apps with another backend than Claude, is opt-in — see below.)

## Quick start

```bash
cp .env.example .env
# edit .env — set ONE model backend (see below)
docker compose up        # add -d to run detached
```

> The compose file builds on the **host network** (`build.network: host`) because some Docker bridge
> networks break the Rust-toolchain download during the image build. If you build the image by hand, use
> `docker build --network=host -t pai-os:local .`. The build pulls Rust + Chromium and is about 4.7 GB (measured 2026-12-19)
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

For any **other** backend (an OpenAI-compatible server, the Anthropic API), apps are written by opencode instead of
Claude Code. It is **opt-in** to keep the image ~0.3 GB smaller — set `INSTALL_OPENCODE: "true"` in
`docker-compose.yml`, or rebuild with it included:

```bash
docker build --network=host --build-arg INSTALL_OPENCODE=true -t pai-os:local .
```

Nothing else is to be set: builds use the backend chosen above ([docs/models.md](../docs/models.md)). The default
image (Claude backend) does not need it.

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
From source, the OS runs as an ordinary user. The browser is the exception: the OS starts it as an ordinary
user of its own (`pai-browser`), with Chrome's sandbox on.

## What does not work in the image

- **The service tier** (containers the OS builds and runs for an app): the image has no `podman`. Asking for
  a service is answered with "no container runtime". To use services, run the OS from source.
- **Local (stdio) MCP connectors**: see Notes.
- **Downloads in the assistant's browser**: a browser task cannot fetch a file from a site, and is not told
  why ([docs/browser.md](../docs/browser.md)).

## Checking an image

No test of the repository runs inside the image. After a change to the `Dockerfile`, the compose file, or to
what the OS needs from the machine (a program, a file made at build time), build the image and run:

```bash
node tools/docker-check.mjs pai-os:local
```

It starts a container of its own with the compose file's options, and checks that a cage starts and hides the
key folder, that the OS compiles the Rust template with no network, that the starter apps were installed, and
that both browsers start as an ordinary user with the sandbox on. It needs no model.

## Persistence

Four named volumes hold the state:

- `pai-data` → `/data`: owner signing keys and the vault (`~/.config/pai-os/secrets.json`), the local blob
  store, the model CLI's sign-in (`~/.claude`), and the SQLite database.
- `pai-registry` → the registry: every version of every app, designs, the device keys.
- `pai-web-apps` → the installed apps as the shell serves them.
- `pai-trash` → deleted apps, kept a month so they can be restored.

Back these up to keep your apps and data. `docker compose down` keeps them; `down -v` deletes them.
(Tried on 2026-12-19 with a container taken down and up again: files in the first three were kept. Before
that day installed apps and the trash lived in the container itself and did not survive it.)

## Notes

- **bwrap in a container** needs user namespaces: the compose file sets `seccomp:unconfined`,
  `apparmor:unconfined`, and `cap_add: SYS_ADMIN, NET_ADMIN` (NET_ADMIN lets the cage cut the network for file scripts and PDF export). Some hosts additionally require `privileged: true` —
  add it if builds fail with a bwrap/namespace error.
- **Local (stdio) MCP connectors do not run in the container.** Their cage uses `pasta` for a private
  network, and pasta cannot start inside Docker's default container (it mounts its own `/proc`, which Docker's
  masked `/proc` forbids). The OS refuses them with a clear message, never runs them unconfined. HTTP MCP
  connectors and everything else work. To use a local MCP server, run the OS directly on the machine.
- **The browser** runs as the user `pai-browser`, because Chrome refuses root with its sandbox on (until
  2026-12-31 it was started as root, and the Browser window and the assistant's browser only said "The browser
  has closed."). Its profile is in `/data/.config/pai-os-browser`, that user's: `/data` and `/data/.config` must let other
  users pass (mode 755 or 711), which matters when `/data` is a folder of the machine and not a named volume. With `docker run`, also pass
  `--shm-size 1gb`, as the compose file does: Chrome needs more shared memory than Docker's 64 MB for a heavy
  page.
- **First app build** is a little slower while cargo fetches crates into the volume; later builds are warm.
- **Require real R2** instead of the local blob store: set `PAI_FORCE_R2=1` and put R2 creds in the vault.
