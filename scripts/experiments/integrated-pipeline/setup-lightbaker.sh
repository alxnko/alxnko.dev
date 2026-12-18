#!/usr/bin/env bash
# Reproducible experiment-local Lightbaker copy + merged AO surface-semantics patch.
# Clones the pinned upstream checkout into an experiment artifacts directory (gitignored),
# applies scripts/experiments/lightbaker-pipeline/patches/ao-semantics.patch to a copy,
# and builds the patched release CLI with a bounded nice/ionice build.
# Usage: bash scripts/experiments/integrated-pipeline/setup-lightbaker.sh
set -euo pipefail
cd "$(dirname "$0")/../../.."

PIN=780b4d644c02aeb826255c7354a7cc7ac6ac1759
ART=${INTEGRATED_ARTIFACTS:-experiments/artifacts/integrated-candidate}
SRC="$ART/lightbaker-src"
PATCHED="$ART/lightbaker-patched"
PATCH="$PWD/scripts/experiments/lightbaker-pipeline/patches/ao-semantics.patch"
mkdir -p "$ART"

if [ ! -d "$SRC/.git" ]; then
  git clone --quiet https://github.com/jer-nc/lightbaker.git "$SRC"
fi
git -C "$SRC" fetch --quiet origin "$PIN" || true
git -C "$SRC" checkout --quiet "$PIN"
actual=$(git -C "$SRC" rev-parse HEAD)
if [ "$actual" != "$PIN" ]; then
  echo "Lightbaker pin mismatch: got $actual expected $PIN" >&2
  exit 1
fi
git -C "$SRC" apply --check "$PATCH"

rm -rf "$PATCHED"
cp -a "$SRC" "$PATCHED"
git -C "$PATCHED" apply "$PATCH"
nice -n 19 ionice -c 3 cargo build --release \
  --manifest-path "$PATCHED/Cargo.toml" -p lightbaker-cli
sha256sum "$PATCHED/target/release/lightbaker"
echo "patched Lightbaker ready: $PWD/$PATCHED/target/release/lightbaker"
