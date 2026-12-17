#!/usr/bin/env bash
# Build the Sculta desk+room geometry experiment and validate it against production.
# Writes only experiment outputs under docs/experiments/sculta-parity (default) and
# scratch files under $SCULTA_WORK; production public/scene assets are read-only.
#
# Usage: bash scene/sculta/run.sh [out-dir]
set -euo pipefail
cd "$(dirname "$0")/../.."

OUT=${1:-docs/experiments/sculta-parity}
WORK=${SCULTA_WORK:-${TMPDIR:-/tmp}/sculta-parity}
SCULTA=${SCULTA_BIN:-sculta}
if ! command -v "$SCULTA" >/dev/null 2>&1; then
  echo "sculta executable not found: $SCULTA (add sculta to PATH or set SCULTA_BIN)" >&2
  exit 1
fi
mkdir -p "$OUT" "$WORK"

# 1. canonical scene spec -> deterministic Sculta-Pipe program + part map
bun scene/sculta/generate.ts

# 2. strict Sculta evaluation/export (all parts watertight) + preview render
"$SCULTA" eval --strict --scene --json --size 900 \
  --out "$WORK/desk-raw.glb" \
  --render "$OUT/sculta-preview.png" \
  --draw "$WORK/desk-blueprint.svg" \
  scene/sculta/desk.sculta > "$WORK/sculta-eval.json"
bun scene/sculta/eval-summary.ts "$WORK/sculta-eval.json" "$OUT/sculta-eval-summary.json"

# 3. refresh the versioned contract skeleton from the current production manifest/GLB
PROD_GLB=$(bun -e "console.log(JSON.parse(await Bun.file('public/scene/manifest.json').text()).files.glb)")
bun scene/assembly/extract-spec.ts public/scene/manifest.json "public/scene/$PROD_GLB" \
  scene/assembly/desk.spec.json > "$WORK/extract-spec.json"

# 4. assemble contract nodes + runtime UV proxies, run existing optimize.ts
rm -f "$OUT"/desk.*.glb
bun scene/assembly/assemble.ts --sculta "$WORK/desk-raw.glb" \
  --spec scene/assembly/desk.spec.json --out-dir "$OUT"

# 5. parity report vs the production GLB/manifest
bun scene/assembly/parity.ts "public/scene/$PROD_GLB" public/scene/manifest.json \
  "$OUT" "$OUT/parity-report.json"

# 5b. compositor-facing visual metadata prototype (weighted atlas allocation + blade/decal refs)
bun scene/assembly/visual-metadata.ts --raw "$WORK/desk-raw.glb" \
  --spec scene/assembly/desk.spec.json --out "$OUT/visual-metadata.json"

# 6. optional headless clay comparison renders (Playwright Chromium software GL)
ASM_GLB=$(bun -e "console.log(JSON.parse(await Bun.file('$OUT/manifest.json').text()).files.glb)")
if [ "${SCULTA_SKIP_RENDER:-0}" != "1" ]; then
  bun scene/assembly/render-compare.ts "public/scene/$PROD_GLB" "$OUT/$ASM_GLB" "$OUT"
fi

echo "sculta-parity outputs: $OUT"
ls -l "$OUT"
