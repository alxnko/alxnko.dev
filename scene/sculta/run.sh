#!/usr/bin/env bash
# Build the Sculta-Pipe experiment prototype: multi-part GLB, preview PNG and SVG.
# Usage: bash scene/sculta/run.sh [output-dir]
set -euo pipefail
cd "$(dirname "$0")/../.."
OUT=${1:-docs/experiments/sculta-assembly}
SCULTA=${SCULTA_BIN:-/home/alxnko/.local/bin/sculta}
mkdir -p "$OUT"
"$SCULTA" eval --strict --scene --size 800 \
  --out "$OUT/proto-desk.glb" \
  --render "$OUT/proto-quad.png" \
  --draw "$OUT/proto-blueprint.svg" \
  scene/sculta/desk.sculta
