#!/usr/bin/env bash
# Shedware container entrypoint: ensure persistent dirs, warn if no model backend, then run the PWA + the
# orchestrator together. The container's lifecycle follows the orchestrator (the OS brain).
set -euo pipefail

mkdir -p "$HOME" "$HOME/.config/pai-os" "$HOME/.config/pai-os/blobs"
chmod 700 "$HOME/.config/pai-os" 2>/dev/null || true

# A model backend is the ONE thing the owner must provide (an AI OS needs a model). Boot either way, but
# say so loudly — otherwise "nothing happens" when you talk to it looks like a bug, not missing config.
if [ -z "${CLAUDE_CODE_OAUTH_TOKEN:-}" ] \
   && [ -z "${ANTHROPIC_API_KEY:-}" ] && [ -z "${PAI_ANTHROPIC_KEY:-}" ] \
   && [ -z "${PAI_OPENAI_KEY:-}" ] && [ -z "${OPENAI_API_KEY:-}" ] \
   && [ ! -f "$HOME/.claude/.credentials.json" ]; then
  echo "========================================================================" >&2
  echo "WARNING: no model backend configured — the OS will boot but can't plan or" >&2
  echo "build until you set ONE of (see .env.example):" >&2
  echo "  CLAUDE_CODE_OAUTH_TOKEN   (your Claude subscription, headless)" >&2
  echo "  PAI_LLM_PROVIDER=openai + PAI_OPENAI_KEY" >&2
  echo "  PAI_LLM_PROVIDER=anthropic + PAI_ANTHROPIC_KEY" >&2
  echo "  or mount a logged-in ~/.claude into /data/.claude" >&2
  echo "========================================================================" >&2
fi

# PWA (static shell) in the background; orchestrator (API + build pipeline) in the foreground.
( cd /app/host-web && HOST=0.0.0.0 node serve.mjs 8787 ) &  # inside the container the published port needs every interface
WEB_PID=$!
trap 'kill "$WEB_PID" 2>/dev/null || true' EXIT

exec node /app/orchestrator/run.mjs
