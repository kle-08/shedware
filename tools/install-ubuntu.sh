#!/bin/bash
# Install Shedware on Ubuntu 24.04 (tested on a fresh 4 CPU / 8 GB VM). Two halves:
#
#   sudo tools/install-ubuntu.sh system     packages, Node 22, Chrome, the AppArmor profiles      (root, ~2 min)
#   tools/install-ubuntu.sh user            Rust, the test host, node modules, a self-check       (the user the OS
#                                           runs as — never root; ~10 min, most of it compiling)
#   sudo tools/install-ubuntu.sh apparmor   only the AppArmor profiles (bwrap, pasta)
#   tools/install-ubuntu.sh check           only the self-check
#
# Needs 4 GB of memory or more (compiling the test host peaks near 1.8 GB). See docs/install-ubuntu.md.
set -euo pipefail
REPO="$(cd "$(dirname "$0")/.." && pwd)"
step() { echo "=== $*"; }
need_root() { [ "$(id -u)" = 0 ] || { echo "run this half with sudo" >&2; exit 1; }; }
not_root() { [ "$(id -u)" != 0 ] || { echo "run this half as the user the OS runs as, not root" >&2; exit 1; }; }

apparmor() {
  need_root
  if [ "$(cat /proc/sys/kernel/apparmor_restrict_unprivileged_userns 2>/dev/null || echo 0)" != 1 ]; then
    echo "this kernel does not restrict user namespaces: no profile needed"
    return 0
  fi
  step "AppArmor profiles for bwrap and pasta"
  install -m 644 "$REPO/tools/apparmor/bwrap" /etc/apparmor.d/bwrap
  install -m 644 "$REPO/tools/apparmor/pasta" /etc/apparmor.d/pasta
  apparmor_parser -r /etc/apparmor.d/bwrap /etc/apparmor.d/pasta
}

system() {
  need_root
  export DEBIAN_FRONTEND=noninteractive
  step "packages"
  apt-get update -qq
  apt-get install -y -qq --no-install-recommends \
    bubblewrap passt podman build-essential pkg-config curl git ca-certificates python3 unzip ffmpeg
  if ! command -v node >/dev/null || [ "$(node -p 'process.versions.node.split(".")[0]')" -lt 22 ]; then
    step "Node 22"
    curl -fsSL https://deb.nodesource.com/setup_22.x | bash - >/dev/null
    apt-get install -y -qq nodejs
  fi
  if ! command -v google-chrome >/dev/null; then
    step "Chrome (renders exports and checks every app that is built)"
    curl -fsSL -o /tmp/chrome.deb https://dl.google.com/linux/direct/google-chrome-stable_current_amd64.deb
    apt-get install -y -qq /tmp/chrome.deb
    rm -f /tmp/chrome.deb
  fi
  step "jco and the Claude Code CLI"
  npm install -g --silent @bytecodealliance/jco @anthropic-ai/claude-code
  # Compiling needs memory: give a small machine swap rather than a killed compiler.
  if [ "$(awk '/MemTotal/ {print int($2/1024)}' /proc/meminfo)" -lt 6000 ] && ! swapon --show --noheadings | grep -q .; then
    step "2 GB of swap"
    fallocate -l 2G /swapfile && chmod 600 /swapfile && mkswap /swapfile >/dev/null && swapon /swapfile
    grep -q '^/swapfile ' /etc/fstab || echo "/swapfile none swap sw 0 0" >> /etc/fstab
  fi
  apparmor
  step "done. Next, as the user the OS runs as:  tools/install-ubuntu.sh user"
}

check() {
  not_root
  # shellcheck disable=SC1091
  [ -f "$HOME/.cargo/env" ] && . "$HOME/.cargo/env"
  step "self-check"
  local bad=0
  for c in node bwrap pasta podman google-chrome jco claude cargo wasm-tools ffmpeg; do
    command -v "$c" >/dev/null || { echo "MISSING  $c"; bad=1; }
  done
  cargo component --version >/dev/null 2>&1 || { echo "MISSING  cargo-component"; bad=1; }
  [ -x "$REPO/host-test/target/release/host-test" ] || { echo "MISSING  host-test (not compiled)"; bad=1; }
  local problem
  problem="$(cd "$REPO/orchestrator" && node --input-type=module -e \
    'import { cageProblem } from "./build/sandbox.mjs"; process.stdout.write(cageProblem() || "")' 2>/dev/null)"
  if [ -n "$problem" ]; then echo "CAGE     $problem"; bad=1; else echo "ok       a cage with the network off starts"; fi
  if (cd "$REPO/orchestrator" && node --input-type=module -e \
    'import { mcpCageReady } from "./integrations/mcp-cage.mjs"; const r = mcpCageReady(); if (!r.ok) { console.log("MCP CAGE " + r.missing.join(", ")); process.exit(1); }' 2>/dev/null); then
    echo "ok       the cage for local MCP servers starts"
  else bad=1; fi
  [ "$bad" = 0 ] && echo "ok       everything the OS needs is here" || { echo "not ready: see the lines above"; return 1; }
}

user() {
  not_root
  if ! command -v cargo >/dev/null && [ ! -f "$HOME/.cargo/env" ]; then
    step "Rust"
    curl --proto '=https' --tlsv1.2 -sSf https://sh.rustup.rs | sh -s -- -y --profile minimal >/dev/null
  fi
  # shellcheck disable=SC1091
  . "$HOME/.cargo/env"
  rustup target add wasm32-wasip1 >/dev/null
  if ! cargo component --version >/dev/null 2>&1 || ! command -v wasm-tools >/dev/null; then
    step "cargo-component and wasm-tools"
    curl -L --proto '=https' --tlsv1.2 -sSf \
      https://raw.githubusercontent.com/cargo-bins/cargo-binstall/main/install-from-binstall-release.sh | bash >/dev/null
    cargo binstall -y cargo-component wasm-tools >/dev/null
  fi
  step "the test host (compiles wasmtime: several minutes)"
  (cd "$REPO/host-test" && cargo build --release 2>&1 | tail -1)
  step "node modules"
  (cd "$REPO/orchestrator" && npm install --silent)
  (cd "$REPO/tools" && npm install --silent)
  (cd "$REPO/host-web/e2e" && PLAYWRIGHT_SKIP_BROWSER_DOWNLOAD=1 npm install --silent)
  step "a first app build, so that the owner's first one does not start by downloading crates"
  (cd "$REPO/template/empty-app" && cargo component build --release 2>&1 | tail -1 && cargo clean >/dev/null 2>&1) || echo "(skipped)"
  step "the crates of every Rust template (an app is compiled in a cage with no network)"
  for t in "$REPO"/template/*/; do [ -f "$t/Cargo.toml" ] && (cd "$t" && cargo fetch >/dev/null 2>&1) || true; done
  check
  cat <<MSG

Next:
  claude            sign in once (/login), then /exit
  cd $REPO && AGENT=1 node orchestrator/run.mjs      the OS, on 127.0.0.1:8790
  cd $REPO/host-web && node serve.mjs                the shell, on localhost:8787
To keep both running (started with the machine, started again when one dies):  tools/install-service.sh install
A phone needs HTTPS: see docs/install-ubuntu.md.
MSG
}

case "${1:-}" in
  system) system ;;
  user) user ;;
  apparmor) apparmor ;;
  check) check ;;
  *) sed -n '2,10p' "$0" | sed 's/^# \{0,1\}//'; exit 1 ;;
esac
