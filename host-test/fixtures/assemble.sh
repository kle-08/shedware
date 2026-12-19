#!/usr/bin/env bash
# Builds the fixture components and assembles them into bundle directories
# (manifest.toml + app.wasm) under fixtures/bundles/<name>/.
set -euo pipefail

cd "$(dirname "$0")"
FIX_DIR="$(pwd)"
WASM_DIR="$FIX_DIR/target/wasm32-wasip1/release"
OUT="$FIX_DIR/bundles"

cargo component build --release

declare -A WASM=(
  [good-app]=good_app.wasm
  [needs-storage]=needs_storage.wasm
  [infinite-loop]=infinite_loop.wasm
  [big-memory]=big_memory.wasm
  [big-tree]=big_tree.wasm
)

# multimem is a hand-written WAT component (see multimem/); built separately.
if [ -f "$FIX_DIR/multimem/build.sh" ]; then
  bash "$FIX_DIR/multimem/build.sh"
fi

rm -rf "$OUT"
for name in "${!WASM[@]}"; do
  mkdir -p "$OUT/$name"
  cp "$FIX_DIR/$name/manifest.toml" "$OUT/$name/manifest.toml"
  cp "$WASM_DIR/${WASM[$name]}" "$OUT/$name/app.wasm"
done

if [ -f "$FIX_DIR/multimem/multimem.wasm" ]; then
  mkdir -p "$OUT/multimem"
  cp "$FIX_DIR/multimem/manifest.toml" "$OUT/multimem/manifest.toml"
  cp "$FIX_DIR/multimem/multimem.wasm" "$OUT/multimem/app.wasm"
fi

echo "assembled bundles into $OUT:"
ls -1 "$OUT"
