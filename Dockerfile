# Shedware — single image: orchestrator (8790) + PWA (8787) + the Rust→WASM build toolchain.
# `docker compose up` boots the whole OS; the only required config is ONE model backend (.env.example).
#
# NOTE on size: this image can't be "small" the usual way — the RUNTIME *is* a build environment (it
# compiles Rust→WASM for every app it builds), so rustup + cargo-component + wasm-tools + jco + chromium
# must stay in the final image (a classic build/runtime multi-stage split doesn't apply). The slimming
# here is: the build agents for other models than Claude are opt-in (opencode, ~0.3GB; aider, ~0.9GB),
# package caches are purged in-layer, and the base is -slim.
#
# Build the (larger) image WITH the build agent for OpenAI, Ollama, the Anthropic API…:
#   docker build --network=host --build-arg INSTALL_OPENCODE=true -t pai-os:local .
FROM node:22-bookworm-slim

# opencode is needed to BUILD apps with a model that is not reached through Claude Code (docs/models.md). The
# version is the one the OS was tried with (build/build-agents.mjs OPENCODE_VERSION). aider: Rust apps only.
ARG INSTALL_OPENCODE=false
ARG INSTALL_AIDER=false

# ── Runtime OS deps: bubblewrap (the build CAGE — the one security invariant), chromium (PDF/export +
#    screenshot render; the code calls `google-chrome`), git/curl/ca-certificates (toolchain fetch + cargo
#    git deps), ffmpeg (scales the pictures an image model made for an app, and a photo before the master is
#    shown it: without it a sprite sheet cannot be kept at all — docs/graphics.md). Caches purged in the same layer. ──
RUN apt-get update && apt-get install -y --no-install-recommends \
      bubblewrap chromium ca-certificates curl git ffmpeg \
 && ln -sf /usr/bin/chromium /usr/bin/google-chrome \
 && rm -rf /var/lib/apt/lists/*

# ── Rust + the wasm target + cargo-component/wasm-tools (prebuilt via binstall = no source compile, so no
#    C toolchain needed). --profile minimal keeps rustup lean (no docs/rust-src). ──
ENV RUSTUP_HOME=/usr/local/rustup \
    CARGO_HOME=/usr/local/cargo \
    PATH=/usr/local/cargo/bin:/usr/local/bin:$PATH
RUN curl --proto '=https' --tlsv1.2 -sSf https://sh.rustup.rs | sh -s -- -y --profile minimal \
 && rustup target add wasm32-wasip1 \
 && curl -L --proto '=https' --tlsv1.2 -sSf https://raw.githubusercontent.com/cargo-bins/cargo-binstall/main/install-from-binstall-release.sh | bash \
 && cargo binstall -y cargo-component wasm-tools \
 && rm -rf /usr/local/cargo/registry/cache "$HOME/.cargo/registry/cache"

# ── jco (WASM component → ES module transpile); npm cache purged in-layer ──
RUN npm install -g @bytecodealliance/jco && npm cache clean --force

# ── Claude Code CLI: the DEFAULT build agent + OS-brain backend. The image advertises the Claude backend
# (CLAUDE_CODE_OAUTH_TOKEN / a mounted ~/.claude), so the `claude` binary MUST be present or the master and
# all app builds fail with "claude: not found". Kept before `COPY . /app` so it stays cached across edits. ──
RUN npm install -g @anthropic-ai/claude-code && npm cache clean --force

# ── opencode (optional: writes the apps with any provider's model) ──
RUN if [ "$INSTALL_OPENCODE" = "true" ]; then \
      npm install -g @opencode/cli@2.6.7 && npm cache clean --force ; \
    else echo "opencode NOT installed (default; build with --build-arg INSTALL_OPENCODE=true for other models than Claude's)"; fi

# ── aider (optional: the model-agnostic build agent for non-Claude users) — pulls python; only when asked ──
RUN if [ "$INSTALL_AIDER" = "true" ]; then \
      apt-get update && apt-get install -y --no-install-recommends python3 python3-venv pipx \
   && PIPX_HOME=/opt/pipx PIPX_BIN_DIR=/usr/local/bin pipx install aider-chat \
   && rm -rf /var/lib/apt/lists/* /root/.cache/pip ; \
    else echo "aider NOT installed (default; build with --build-arg INSTALL_AIDER=true for OpenAI/Ollama builds)"; fi

# ── The browser's own user. The OS runs as root here, and Chrome refuses to start as root with its sandbox on:
# the OS starts it as this ordinary user (orchestrator/browser/browser.ts browserUser). It has no home, no
# shell and nothing of its own but the browser's folders. ──
# Its numbers are fixed: its profile is in the data volume, and must still be its own after the image is rebuilt.
RUN groupadd --system --gid 800 pai-browser \
 && useradd --system --uid 800 --gid 800 --no-create-home --shell /usr/sbin/nologin pai-browser

WORKDIR /app

# The slow layers come BEFORE `COPY . /app`, each fed only the files it depends on, so an edit to the
# orchestrator or the shell does not recompile wasmtime (minutes on every core) or reinstall node modules.
# Both cargo steps run under `nice` so a rebuild leaves the machine it runs on usable.

# ── C toolchain + host-test. Two things need a C linker here: (1) host-test, the wasmtime fuzz/schema
# harness run on EVERY app bundle (without it the fuzz gate gets "no report" and every build fails), and
# (2) Rust/canvas APP builds (cargo-component → cc for build scripts). The slim base ships no cc, and a
# host-built host-test won't run (host glibc 2.43 vs this base's 2.36), so compile host-test here against
# this image's glibc. KEEP build-essential (do NOT purge) — a canvas/game app build needs cc at runtime
# too; purging it was why "Sky Hopper" failed with "linker `cc` not found". host-test reads the WIT and
# the view/cards schemas from contracts/ at compile time. ──
COPY host-test /app/host-test
COPY contracts /app/contracts
RUN apt-get update && apt-get install -y --no-install-recommends build-essential \
 && cd /app/host-test && nice -n 19 cargo build --release \
 # Keep the binary only. The rest of target/ (intermediate objects of wasmtime and its dependencies) was
 # 1.5 GB of the image and nothing reads it: the orchestrator runs target/release/host-test.
 && mv target/release/host-test /tmp/host-test && rm -rf target && mkdir -p target/release \
 && mv /tmp/host-test target/release/host-test \
 && rm -rf "${CARGO_HOME:-/usr/local/cargo}/registry/cache" /var/lib/apt/lists/*

# Warm the cargo registry (wit-bindgen + OS WIT deps) so the FIRST real app build isn't a cold fetch, and
# validate the toolchain in-image. Clean the per-project target after (the reusable warmth is CARGO_HOME).
COPY template /app/template
RUN cd /app/template/empty-app && nice -n 19 cargo component build --release \
 && cargo clean || echo "template warm build skipped"
# …and the crates of EVERY Rust template: the OS compiles an app in a cage with no network, so what a template
# needs must already be in the cargo home. (The OS fetches them itself before a build when they are missing,
# but an image that works with no network at all is better.)
RUN for t in /app/template/*/; do [ -f "$t/Cargo.toml" ] && (cd "$t" && cargo fetch) || true; done

COPY orchestrator/package.json orchestrator/package-lock.json /app/orchestrator/
COPY tools/package.json tools/package-lock.json /app/tools/
RUN cd /app/orchestrator && npm install --omit=dev && npm cache clean --force \
 && cd /app/tools && (npm install --omit=dev && npm cache clean --force || true)

# ── Playwright: the e2e harness (flow-run.mjs / shot.mjs) drives real clicks + screenshots for the build's
# flow-gate, functional probe, and app rendering. It launches channel:"chrome" — google-chrome is already in
# the image, so SKIP Playwright's own browser download (saves ~300MB); only the node module is needed. ──
RUN cd /app && PLAYWRIGHT_SKIP_BROWSER_DOWNLOAD=1 npm install playwright && npm cache clean --force

# ── python3 (+ its standard library): the scripts that process the owner's files run in a network-off cage and
# are told they may use python3 (orchestrator/storage/file-edit.mjs). Without it every such script failed in
# the image ("python3: not found" — the freelance playthrough). A layer of its own, late, so adding it does not
# rebuild the Rust toolchain or host-test. ──
RUN apt-get update && apt-get install -y --no-install-recommends python3 && rm -rf /var/lib/apt/lists/*

# Everything else. .dockerignore keeps node_modules and target out of the context, so this copy lays the
# sources over the layers above without touching what they built.
COPY . /app

# Persistent state on volumes (docker-compose.yml): HOME=/data holds the vault (~/.config/pai-os: owner
# keys + secrets + blob fallback) and Claude creds (~/.claude); PAI_DB is the SQLite file; the app registry
# is a separate volume. Nothing persistent lives in the image layer.
ENV HOME=/data \
    PAI_DB=/data/orchestrator.db \
    AGENT=1 \
    HOST=0.0.0.0 \
    PORT=8790

EXPOSE 8790 8787
RUN chmod +x /app/docker/entrypoint.sh
ENTRYPOINT ["/app/docker/entrypoint.sh"]
