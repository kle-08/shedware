#!/usr/bin/env bash
# Transpiles app bundles (app.wasm) into browser-runnable ES modules under
# apps/<id>/ using jco, and writes apps/registry.json for the shell.
#
# App logic stays WASM; the JS here is trusted toolchain output (jco), never
# LLM-written (spec §6). Run after host-test/fixtures/assemble.sh.
set -euo pipefail
cd "$(dirname "$0")"

BUNDLES=../host-test/fixtures/bundles
APPS=apps
mkdir -p "$APPS"

# id:wasm-core-name pairs to publish to the web host.
IDS=(good-app)

REG="$APPS/registry.json"
echo "[" > "$REG"
first=1
for id in "${IDS[@]}"; do
  bundle="$BUNDLES/$id"
  [ -f "$bundle/app.wasm" ] || { echo "missing $bundle/app.wasm; run fixtures/assemble.sh first"; exit 1; }
  out="$APPS/$id"
  rm -rf "$out"; mkdir -p "$out"
  jco transpile "$bundle/app.wasm" --instantiation async --name app -o "$out" >/dev/null
  # Carry the manifest fields the shell needs (id, name, version, capabilities).
  node ../tools/manifest-to-json.mjs "$bundle/manifest.toml" > "$out/manifest.json"
  [ $first -eq 1 ] || echo "," >> "$REG"
  first=0
  printf '  %s' "$(cat "$out/manifest.json")" >> "$REG"
  echo "published $id -> $out"
done
# A clone of good-app whose manifest withholds `storage`. Since good-app imports
# pai:os/storage, launching it must fail — demonstrating capability enforcement
# in the browser host (parallel to host-test's native check).
if [ -d "$APPS/good-app" ]; then
  rm -rf "$APPS/good-app-nostore"
  cp -r "$APPS/good-app" "$APPS/good-app-nostore"
  node -e '
    const fs=require("fs");
    const m=JSON.parse(fs.readFileSync("'"$APPS"'/good-app-nostore/manifest.json","utf8"));
    m.id="good-app-nostore"; m.name={en:"Good app (no storage)",vi:"App tốt (thiếu storage)"};
    m.capabilities.storage=false;
    fs.writeFileSync("'"$APPS"'/good-app-nostore/manifest.json",JSON.stringify(m));
    process.stdout.write(","+JSON.stringify(m));
  ' >> "$REG"
  echo "published good-app-nostore (capability-denied demo)"
fi

echo "" >> "$REG"
echo "]" >> "$REG"
echo "wrote $REG"

# Sign the dev apps with the agent key so the device's signature check applies
# uniformly (orchestrator-published apps are already signed).
node ../orchestrator/sign-web-app.mjs "$APPS" good-app
[ -d "$APPS/good-app-nostore" ] && node ../orchestrator/sign-web-app.mjs "$APPS" good-app-nostore

# Flappy (tier "canvas" demo), built from template/flappy.
( cd ../template/flappy && cargo component build --release >/dev/null 2>&1 )
FLAPPY=../template/flappy/target/wasm32-wasip1/release/app.wasm
if [ -f "$FLAPPY" ]; then
  rm -rf "$APPS/flappy"; mkdir -p "$APPS/flappy"
  jco transpile "$FLAPPY" --instantiation async --name app -o "$APPS/flappy" >/dev/null
  cat > "$APPS/flappy/manifest.json" <<'J'
{"id":"flappy","name":{"en":"Flappy","vi":"Flappy"},"version":"0.1.0","tier":"cards","capabilities":{"storage":"own","notify":false,"canvas":true}}
J
  node ../orchestrator/sign-web-app.mjs "$APPS" flappy
  echo "published flappy (canvas demo)"
fi

# Rebuild the registry from everything in apps/ (incl. flappy).
node -e "import('../orchestrator/pipeline.mjs').then(m=>m.regenWebRegistry())"
