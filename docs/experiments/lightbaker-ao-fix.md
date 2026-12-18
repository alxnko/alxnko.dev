# Lightbaker AO semantics fix — `exp/lightbaker-ao-fix`

Branch `exp/lightbaker-ao-fix` from `origin/main` `65a4189`. Follow-up to
[`lightbaker-compositor.md`](lightbaker-compositor.md) and
[`lightbaker-production-parity.md`](lightbaker-production-parity.md). Scope: make the Lightbaker
AO semantics experiment reproducible as an upstream-compatible patch, measure it on the preserved
production room bake vs Cycles 128/1024 AO, and document residual limits. Production `public/scene`,
`scene/*`, and runtime code are untouched; no production cutover, no new runtime dependencies, no
paid services. Blender/Cycles remains the production reference.

Artifacts are under the gitignored
`experiments/artifacts/lightbaker-pipeline/production-parity/ao-fix/` (`ao-*.json`, `lb-settings/`,
`lb-baked/`, `logs/`). No binaries or host paths are committed.

## 1. Environment and patch

Environment: Linux, NVIDIA GeForce RTX 5050 Laptop GPU (8 GiB, Vulkan), Blender 5.3.1, Bun 1.4.5,
Python 3.14.10, rustc/cargo 1.98.1. Lightbaker is pinned to
`780b4d644c02aeb826255c7354a7cc7ac6ac1759` (`0.1.0`, revision 18).

The patch is
[`scripts/experiments/lightbaker-pipeline/patches/ao-semantics.patch`](../../scripts/experiments/lightbaker-pipeline/patches/ao-semantics.patch)
(8 files, +235/−34). It adds optional, backward-compatible `bake` settings:

- `aoLift` (default `0.01` m): AO ray lift off the surface, independent of the existing lighting
  ray lift. `0` is allowed; `trace.wgsl` still rejects hits at `t <= 1e-4`.
- `aoFalloff` (default `2.0`): AO hit weight is `1 - k^aoFalloff` with `k = t / aoReach`;
  `0` means constant weight `1.0` (no distance falloff).
- `aoValidity` (`moved` default, or `surface`):
  - `moved` preserves the pinned behavior exactly: AO uses the lighting offset/pushed sample and
    inside-solid AO is filled from neighbours.
  - `surface` traces AO from the original covered texel centre for every covered texel, keeps its
    own AO even when lighting marks it inside a solid, and outputs AO for covered fallback texels
    that have no lighting sample. Lighting, sun SDF, bounce gather, and the `validity` chunk keep
    their existing moved/filled semantics.

The patch also records the AO settings in the bake log, validates finite non-negative values,
updates Lightbaker's TypeScript scene types/docs, and adds library tests for default semantics,
rejected negative/non-finite `aoLift`/`aoFalloff`, and surface AO surviving the volume fallback
path (volume lighting is applied while covered-texel AO stays baked). Existing scenes without the
new fields parse as `moved` / `2.0` / `0.01`. Adapter scenes omit `volume`, so the measured room
results below are unaffected by the volume fallback branch.

Exact patch/rebuild commands (shared checkout stays clean; patch a copy):

```bash
export LIGHTBAKER_SRC="${LIGHTBAKER_SRC:?path to pinned Lightbaker checkout}"
export LB_WORK="${LB_WORK:?path to experiment-local Lightbaker copy}"
PATCH="$PWD/scripts/experiments/lightbaker-pipeline/patches/ao-semantics.patch"

git -C "$LIGHTBAKER_SRC" rev-parse HEAD  # 780b4d644c02aeb826255c7354a7cc7ac6ac1759
git -C "$LIGHTBAKER_SRC" status --porcelain  # must be empty
git -C "$LIGHTBAKER_SRC" apply --check "$PATCH"

rm -rf "$LB_WORK"
cp -a "$LIGHTBAKER_SRC" "$LB_WORK"
git -C "$LB_WORK" apply "$PATCH"
nice -n 19 ionice -c 3 cargo build --release --manifest-path "$LB_WORK/Cargo.toml" -p lightbaker-cli
nice -n 19 ionice -c 3 cargo test --release --manifest-path "$LB_WORK/Cargo.toml" -p lightbaker --lib
export LIGHTBAKER_BIN="$LB_WORK/target/release/lightbaker"
```

The shared checkout was verified clean at the pinned HEAD after all runs, and its release binary
SHA-256 still matches the saved original
(`c582b9fddfb67119767509f5e7f518209ac10dcc0abf69e177906b6ef0a25b3c`). The local copy's library tests
pass (7/7, including the default-semantics, validation, and surface+volume fallback tests).

## 2. Reproduction on the preserved production room bake

Adapter flags `--ao-lift`, `--ao-falloff`, and `--ao-validity` (or `LB_AO_*`) emit the optional
fields only when requested, so default scenes remain valid for the pinned upstream binary.

```bash
# Preserved neutral/Cycles inputs live in the sibling exp/bake-compositor worktree artifacts
# (gitignored there, not committed here). Copy what this reproduction reads into this worktree;
# set SRC_ART explicitly if the worktrees are not siblings.
SRC_ART="${SRC_ART:-../bake-compositor/experiments/artifacts/lightbaker-pipeline/production-parity}"
ART=experiments/artifacts/lightbaker-pipeline/production-parity
FIX="$ART/ao-fix"
mkdir -p "$ART/cycles" "$ART/ao-exp/cycles-ao1024" "$ART/lb/baked-day-room"
cp "$SRC_ART/neutral.json" "$ART/neutral.json"
cp "$SRC_ART/cycles/cycles-day-room-ao.pfm" "$ART/cycles/cycles-day-room-ao.pfm"
cp "$SRC_ART/ao-exp/cycles-ao1024/cycles-day-room-ao.pfm" "$ART/ao-exp/cycles-ao1024/cycles-day-room-ao.pfm"
cp "$SRC_ART/lb/desk-day-room.lbscene" "$ART/lb/desk-day-room.lbscene"
cp "$SRC_ART/lb/baked-day-room/desk-day-room.lbake" "$ART/lb/baked-day-room/desk-day-room.lbake"

# Winning configuration: surface validity, constant hit weight, 1 mm AO lift.
bun scripts/experiments/lightbaker-pipeline/adapter.ts lb \
  --neutral "$ART/neutral.json" --rig day --variant room \
  --out-dir "$FIX/lb-settings/surface_nf_lift1mm" \
  --ao-lift 0.001 --ao-falloff 0 --ao-validity surface
nice -n 19 ionice -c 3 "$LIGHTBAKER_BIN" \
  "$FIX/lb-settings/surface_nf_lift1mm/desk-day-room.lbscene" \
  --out "$FIX/lb-baked/surface_nf_lift1mm"

# Compare against the preserved Cycles 128-sample room AO (512^2) and 1024^2 AO references.
LIGHTBAKER_SRC="$LIGHTBAKER_SRC" nice -n 19 ionice -c 3 \
  bun scripts/experiments/lightbaker-pipeline/ao-parity.ts \
  --neutral "$ART/neutral.json" \
  --manifest "$FIX/lb-settings/surface_nf_lift1mm/lb-manifest-day-room.json" \
  --bake "$FIX/lb-baked/surface_nf_lift1mm/desk-day-room.lbake" \
  --cycles-ao "$ART/cycles/cycles-day-room-ao.pfm" \
  --label surface_nf_lift1mm_128 --out "$FIX/ao-surface_nf_lift1mm_128.json"
# Use "$ART/ao-exp/cycles-ao1024/cycles-day-room-ao.pfm" for the 1024^2 reference.
```

`LIGHTBAKER_SRC` is used read-only by the JS bake decoder; `LIGHTBAKER_BIN` is the patched copy.

## 3. Measurements

Production day room bake, 64×64 floor and back-wall world grids (4,096 pixels each). `visible` and
`hidden` use the existing `coveredAlongRay` geometric proxy (`aoReach = 0.1 m`). `all` is every
pixel. Lower MAE/bias magnitude and higher correlation are better.

### 3.1 Cycles 128-sample reference (512²)

| Variant | Floor all MAE | Floor visible MAE / bias / corr | Floor covered MAE / bias / corr | Wall all MAE | Wall visible MAE / bias / corr | Wall covered MAE / bias / corr |
| --- | ---: | --- | --- | ---: | --- | --- |
| Baseline pinned | 0.057648 | 0.021328 / +0.020832 / 0.930 | 0.649038 / +0.644132 / −0.295 | 0.015337 | 0.007878 / +0.007873 / 0.900 | 0.160639 / +0.151043 / 0.553 |
| Moved + no falloff + 1 mm lift | 0.044395 | 0.010149 / +0.008566 / 0.972 | 0.602017 / +0.588449 / −0.196 | 0.011599 | 0.003457 / +0.003270 / 0.968 | 0.170209 / −0.170033 / 0.952 |
| Surface validity only (default lift/falloff) | 0.027068 | 0.021408 / +0.020563 / 0.922 | 0.119241 / −0.102195 / 0.498 | 0.015903 | 0.007878 / +0.007873 / 0.900 | 0.172233 / −0.122802 / 0.847 |
| **Winning: surface + no falloff + 1 mm lift** | **0.018279** | **0.010099 / +0.008465 / 0.972** | **0.151472 / −0.149678 / 0.704** | **0.006860** | **0.003457 / +0.003270 / 0.968** | **0.073169 / −0.072992 / 0.984** |

### 3.2 Cycles 1024² reference

| Variant | Floor all MAE | Floor visible MAE / bias / corr | Floor covered MAE / bias / corr | Wall all MAE | Wall visible MAE / bias / corr | Wall covered MAE / bias / corr |
| --- | ---: | --- | --- | ---: | --- | --- |
| Baseline pinned | 0.057020 | 0.015464 / +0.015394 / 0.965 | 0.733671 / +0.733606 / −0.366 | 0.014466 | 0.005724 / +0.005723 / 0.945 | 0.184770 / +0.178786 / 0.499 |
| **Winning: surface + no falloff + 1 mm lift** | **0.007599** | **0.003937 / +0.003027 / 0.994** | **0.067227 / −0.060204 / 0.775** | **0.003750** | **0.001620 / +0.001119 / 0.991** | **0.045250 / −0.045250 / 0.993** |

Winning p95 values at 1024²: floor all `0.039820`, visible `0.020574`, covered `0.213113`; wall
all `0.016041`, visible `0.010498`, covered `0.151161`.

Reading:

- **Covered mismatch is dominated by AO validity, not falloff/lift.** `surface` alone cuts floor
  covered MAE from `0.649` to `0.119` at 128 samples; wall covered MAE is `0.1606` → `0.1722` at
  128 with the default lift/falloff (mean error was already small, but the distribution improves),
  and with the winning settings it is `0.0732` at 128 and `0.0453` at 1024. The 19 floor covered
  pixels that previously had `validity = none` and default AO `1.0` now keep their own strongly
  occluded AO (covered floor MAE over those 19 pixels drops from ~`0.99` to `0.005` at 1024²).
- **No falloff + 1 mm lift fixes the remaining visible bias.** Visible floor MAE drops from
  `0.0213` to `0.0101` at 128 (`0.0155` to `0.0039` at 1024); wall visible from `0.0079` to
  `0.0035` at 128 (`0.0057` to `0.0016` at 1024).
- **Lift sensitivity is flat and not fitted to one grid.** At the Cycles 128-sample reference,
  floor/wall all-pixel MAE across lifts: `0.1 mm` `0.01784 / 0.00614`, `0.25 mm`
  `0.01792 / 0.00628`, `0.5 mm` `0.01808 / 0.00645`, **`1 mm` `0.01828 / 0.00686`**, `2 mm`
  `0.01882 / 0.00763`. `1 mm` is kept as the conservative choice above the trace's `1e-4` hit floor
  and matches the prior diagnosis.

### 3.3 Post-hoc quadrant consistency breakdown (1024²)

`ao-parity.ts` splits the same 64×64 floor/wall world grids used in 3.2 at their midpoints and
reports the quadrants under `regions` as a post-hoc diagnostic. No region or pixel was withheld:
these quadrants partition the same pixels and 1024² Cycles reference summarized in 3.2, so this is
not a held-out validation. No per-region calibration is used for the reported errors; per-quadrant
fits in the artifact are diagnostic only. Every quadrant improves or is unchanged (the `lowHigh` wall
quadrant has zero AO variation, so MAE is `0` both before and after).

| Surface / quadrant | n | All MAE before → after | Visible n / MAE before → after | Covered n / MAE before → after |
| --- | ---: | --- | --- | --- |
| floor / low-low | 1024 | 0.059021 → 0.008864 | 960 / 0.010449 → 0.002472 | 64 / 0.787600 → 0.104750 |
| floor / low-high | 1024 | 0.000857 → 0.000419 | 1024 / 0.000857 → 0.000419 | 0 / — |
| floor / high-low | 1024 | 0.167323 → 0.020693 | 851 / 0.056246 → 0.014055 | 173 / 0.713721 → 0.053346 |
| floor / high-high | 1024 | 0.000880 → 0.000419 | 1024 / 0.000880 → 0.000419 | 0 / — |
| wall / low-low | 1024 | 0.008015 → 0.001877 | 966 / 0.001813 → 0.000910 | 58 / 0.111316 → 0.017976 |
| wall / low-high | 1024 | 0 → 0 | 1018 / 0 → 0 | 6 / 0 → 0 |
| wall / high-low | 1024 | 0.026641 → 0.006801 | 928 / 0.012967 → 0.003138 | 96 / 0.158821 → 0.042213 |
| wall / high-high | 1024 | 0.023209 → 0.006323 | 984 / 0.008653 → 0.002561 | 40 / 0.381272 → 0.098873 |

## 4. Determinism and compatibility

- **Default compatibility:** the patched binary baked the unchanged pinned production room scene
  (`lb/desk-day-room.lbscene`) to SHA-256
  `bb47e6f7bb3b042ccceb0bcf762b2b1f8db57d83c072840ec71acaee5e70b07a`, byte-identical to the
  preserved production room bake (`lb/baked-day-room/desk-day-room.lbake`) and to a repeat run.
- **Winning determinism:** two independent patched bakes of the `surface_nf_lift1mm` scene both
  produced SHA-256 `0666e5b1798d56bcd78ecc0490ee30761991dc104ea35da3dc9283f3818b99b6`.
- **Checks run:** `bunx vitest run tests/unit/lightbaker-pipeline.test.ts` (20 passed),
  `python3 scripts/experiments/lightbaker-pipeline/test_export_neutral.py` (ok), `bun run lint`
  (0 errors, 0 warnings, 1 pre-existing hint in `src/term/lazy.ts:10`), Lightbaker copy
  `cargo test --release -p lightbaker --lib` (7 passed).

## 5. Residual limits and next steps

- **Residual covered bias remains.** At 1024², hidden floor MAE is `0.0672` with bias `−0.0602`
  (Lightbaker more occluded than Cycles) and correlation `0.775`; hidden wall MAE is `0.0453` with
  bias `−0.0453` and correlation `0.993`. Remaining floor error is concentrated in pushed/filled
  texels inside solids (`pushed` 156 pixels MAE `0.077`, `filled` 42 pixels MAE `0.072` at 1024²).
  Cycles AO at those points is less occluded than Lightbaker's centre-ray AO; further matching
  likely needs a deliberate ray-origin/back-face rule for inside-solid texels, not a global gain.
- **Visible residual bias is small but nonzero** (`+0.0030` floor, `+0.0011` wall at 1024²),
  consistent with Lightbaker cosine-weighted AO vs Cycles AO plus 512²/1024² reference sampling.
- **Surface+volume fallback is unit-tested only.** Adapter scenes omit `volume`; the patched library
  test checks preserved surface AO and volume lighting on a fallback texel, but no production-parity
  bake with a volume was measured.
- **Bounded validation only.** Measurements reuse the preserved day room bake, neutral scene, and
  Cycles room AO references on 64×64 floor/wall grids; no full production 4096/512 bake, night
  rerun, wall-variant AO reference, or runtime atlas cutover was performed. AO is geometry-based, so
  night behavior should match, but it was not re-measured here.
- **No production change.** The patch is experiment-local and not applied to the shared checkout or
  committed as a binary. Before a production cutover, upstream the patch/pin bump, rerun the full
  day/night room/wall/full production parity slice, and compare the offline compositor with the new
  AO settings. Until then keep Cycles AO as the production reference.
