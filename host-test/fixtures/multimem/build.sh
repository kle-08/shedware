#!/usr/bin/env bash
# Assembles the multi-memory core module into a pai:os `app` component.
set -euo pipefail
cd "$(dirname "$0")"
WIT=../../../contracts/wit

wasm-tools parse multimem_core.wat -o multimem_core.wasm
wasm-tools component embed "$WIT" --world app multimem_core.wasm -o multimem_embed.wasm
wasm-tools component new multimem_embed.wasm -o multimem.wasm
echo "built multimem.wasm"
