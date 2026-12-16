#!/usr/bin/env bash
# bun run scene: incremental desk pipeline (build -> bake -> export -> optimize -> screens ->
# posters -> finalize -> check). Stages are content-addressed under
# $ALXNKO_SCENE_WORK/cache; unchanged stages are skipped. Work files live on disk under
# $ALXNKO_SCENE_WORK (default /var/tmp/alxnko-scene), never in the RAM-backed /tmp.
# Profiles: SCENE_PROFILE=preview|review|release (default release = 4096 / 512 samples,
# current full settings). Flags/env: SCENE_FORCE=1 reruns everything, SCENE_NO_CACHE=1
# bypasses cache reads/writes. SCENE_KEEP is no longer used (work/cache files are kept).
# POSIX only (Linux/macOS). See docs/scene-cache.md.
set -euo pipefail
cd "$(dirname "$0")/.."
exec python3 scene/cache.py run "$@"
