#!/usr/bin/env bash
set -euo pipefail
cd "$(dirname "$0")"
cargo build --target wasm32-unknown-unknown --release
wasm-bindgen \
  --target web \
  --out-dir ../../src/entities/swarmCorePkg \
  target/wasm32-unknown-unknown/release/swarm_core.wasm
{
  echo "rustc: $(rustc --version)"
  echo "wasm-bindgen: $(wasm-bindgen --version)"
} > ../../src/entities/swarmCorePkg/BUILT_FROM
cat ../../src/entities/swarmCorePkg/BUILT_FROM
ls -lh ../../src/entities/swarmCorePkg/
