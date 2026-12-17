# Lightbaker AO diagnosis and offline `.lbake` compositor — `exp/bake-compositor`

Branch `exp/bake-compositor` from `origin/main` `4cd0416` (production parity PR #34). This is an
experiment follow-up to [`lightbaker-production-parity.md`](lightbaker-production-parity.md).
Production `public/scene`, `scene/*` and runtime code are untouched; no runtime dependencies or paid
services were added. Blender/Cycles remains the production reference and no cutover is claimed.

Artifacts are under the gitignored
`experiments/artifacts/lightbaker-pipeline/production-parity/` directory (`report.json`,
`composite/compositor-report.json`, decoded bakes/PFMs, PNG/PPM/WebP outputs).

## 1. Environment and reproduction

Environment: Linux, NVIDIA GeForce RTX 5050 Laptop GPU (8 GiB, Vulkan), Blender 5.3.1
(OPTIX/CUDA + external `oidnDenoise` CUDA `RTLightmap`), Bun 1.4.5, Python 3.14.10, ImageMagick
7.1.2-37. Lightbaker is pinned to `780b4d644c02aeb826255c7354a7cc7ac6ac1759` (`0.1.0`,
revision 18). Paths come from environment variables; no host paths are committed.

```bash
export BLENDER_SYSTEM_PYTHON="${BLENDER_SYSTEM_PYTHON:?set to system Python prefix}"
export LIGHTBAKER_SRC="${LIGHTBAKER_SRC:?path to pinned Lightbaker checkout}"
export LIGHTBAKER_BIN="${LIGHTBAKER_BIN:-$LIGHTBAKER_SRC/target/release/lightbaker}"
git -C "$LIGHTBAKER_SRC" rev-parse HEAD   # 780b4d644c02aeb826255c7354a7cc7ac6ac1759

ART=experiments/artifacts/lightbaker-pipeline/production-parity

# AO diagnostic on the production room bake vs Cycles 128-sample room AO (day or night):
nice -n 19 ionice -c 3 bun scripts/experiments/lightbaker-pipeline/ao-parity.ts \
  --neutral "$ART/neutral.json" --manifest "$ART/lb/lb-manifest-day-room.json" \
  --bake "$ART/lb/baked-day-room/desk-day-room.lbake" \
  --cycles-ao "$ART/cycles/cycles-day-room-ao.pfm" \
  --label day-room-base --out "$ART/ao-parity-day-base.json"

# Offline .lbake -> production UV0 runtime-layout atlas prototype (day and night):
nice -n 19 ionice -c 3 bun scripts/experiments/lightbaker-pipeline/composite-atlas.ts \
  --neutral "$ART/neutral.json" --work-dir "$ART" \
  --out-dir "$ART/composite" --rigs day,night --size 2048 --dilate 48

# Checks
bunx vitest run tests/unit/lightbaker-pipeline.test.ts
python3 scripts/experiments/lightbaker-pipeline/test_export_neutral.py
bun run lint
```

The compositor run is bounded: 9.6 s wall time with `nice -n 19 ionice -c 3` for both rigs at
2048². The full 3 m 34 s production-parity bake run was not repeated; the AO diagnostic and
compositor above reuse its preserved production room/wall/full bakes and Cycles references.

## 2. AO parity investigation

### 2.1 Math check against Lightbaker and Cycles

In pinned Lightbaker (`crates/lightbaker/src/gpu/trace.wgsl::direct`), AO casts cosine-weighted
Hammersley rays from `at + lift` (`lift = n * LIFT`, `LIFT = 0.01 m` in
`crates/lightbaker/src/bake.rs`), accumulates `occ += 1 - k*k` with `k = h.t / aoReach`, and stores
`ao = clamp((1 - aoStrength * occ)^aoContrast, aoFloor)` (`bake.rs`). With the production settings
`aoStrength = 0.6`, `aoContrast = 1`, `aoFloor = 0`, `lib.ts::lbRawOcclusion` inverts this as
`1 - (1 - lbAo^(1/contrast)) / aoStrength`, which reproduces the raw unoccluded factor. The unit
test checks this round trip and the stored-light split.

Cycles reference AO is a 128-sample room AO bake (`aoSamples = 128`, matching production
`AO_SAMPLES`) stored as the raw factor `1 - occ`; production `scene/bake.py` multiplies light by
`1 - AO_K * (1 - ao)` with `AO_K = 0.6`, `AO_REACH = 0.10 m`. Comparing inverted Lightbaker AO with
Cycles AO is therefore a like-for-like raw-factor comparison; `aoStrength`/`aoContrast` are not the
cause.

The diagnostic splits 64×64 floor and back-wall world grids with `coveredAlongRay`: a sample is
"covered" when any casting geometry (other than the same node/material, ignoring decals and
non-casting meshes) lies along the surface normal within `aoReach = 0.1 m`. This is a geometric
proxy for hidden/occluded surface pixels, not part of the Lightbaker bake.

### 2.2 Measured result and root cause

Production day room bake vs Cycles 128-sample room AO (day; night is effectively identical
because AO is geometry-based):

| Surface / subset | n | LB raw mean | Cycles mean | MAE | Bias (LB − Cycles) | p95 | corr |
| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| floor / all | 4,096 | 0.971177 | 0.914281 | 0.057648 | +0.056897 | 0.358389 | 0.647 |
| floor / visible | 3,859 | 0.978665 | 0.957833 | 0.021328 | +0.020832 | 0.152603 | 0.930 |
| floor / covered | 237 | 0.849256 | 0.205124 | 0.649038 | +0.644132 | 0.952928 | −0.295 |
| floor / visible, LB valid | 3,840 | 0.980384 | 0.959782 | 0.020972 | +0.020602 | 0.149828 | 0.936 |
| wall / all | 4,096 | 0.991307 | 0.976443 | 0.015337 | +0.014864 | 0.092679 | 0.705 |
| wall / visible | 3,896 | 0.994308 | 0.986435 | 0.007878 | +0.007873 | 0.060829 | 0.900 |
| wall / covered | 200 | 0.932851 | 0.781807 | 0.160639 | +0.151043 | 0.486856 | 0.553 |

The covered pixels dominate the headline MAE: 237/4,096 floor pixels contribute ~0.0376 of the
0.0576 MAE, and 200/4,096 wall pixels contribute ~0.0078 of 0.0153. Of the 237 covered floor
pixels, 231 have Lightbaker validity other than centre (status counts on the floor grid:
`none 19, centre 3,846, offset 17, pushed 156, filled 58`); the examples are pushed/offset texels
under the desk/furniture where Lightbaker samples an unoccluded point (raw AO near 1.0) while
Cycles at the same world point reports strong occlusion (~0.1–0.3).

Bounded matched experiments on the same day room bake/artifacts:

| Experiment | floor visible MAE / bias / corr | wall visible MAE / bias / corr | floor all MAE | wall all MAE |
| --- | --- | --- | ---: | ---: |
| baseline 512² Cycles, `aoRays=128` | 0.021328 / +0.020832 / 0.930 | 0.007878 / +0.007873 / 0.900 | 0.057648 | 0.015337 |
| `aoRays=512` | 0.02137 / +0.02089 / 0.929 | 0.00787 / +0.00786 / 0.901 | 0.057690 | 0.015310 |
| `aoStrength=1.0` (raw factor still inverted) | 0.02130 / +0.02080 / 0.929 | 0.00793 / +0.00792 / 0.898 | 0.057610 | 0.015390 |
| Cycles 1024² reference | 0.01546 / +0.01539 / 0.965 | 0.00572 / +0.00572 / 0.945 | 0.057020 | 0.014470 |
| temp LB: remove distance falloff | 0.01464 / +0.01334 / 0.940 | 0.00616 / +0.00580 / 0.894 | 0.050534 | 0.013890 |
| temp LB: no falloff + 1 mm lift | 0.01021 / +0.00839 / 0.970 | 0.00346 / +0.00327 / 0.968 | 0.042991 | 0.007090 |
| temp LB: no falloff + 1 mm lift, Cycles 1024² | 0.00405 / +0.00295 / 0.993 | 0.00162 / +0.00112 / 0.991 | 0.041398 | 0.004750 |
| temp LB: above + `smooth0` | 0.01032 / +0.00861 / 0.970 | 0.00359 / +0.00339 / 0.966 | 0.043294 | 0.007190 |

Reading the evidence:

- **Not a strength/contrast mapping bug.** Inverting `aoStrength=0.6` is correct, and baking at
  `aoStrength=1.0` leaves the raw mismatch unchanged.
- **Not ray-shot noise.** Quadrupling Lightbaker AO rays from 128 to 512 changes MAE by <0.0001.
- **Resolution is secondary.** Moving the Cycles reference from 512² to 1024² reduces visible
  floor MAE from 0.0213 to 0.0155 and wall from 0.0079 to 0.0057, but leaves all-pixel floor MAE at
  0.0570 because the covered-pixel mismatch remains.
- **Algorithmic/ray-origin and validity handling dominate.** Removing the 1 cm lift (to 1 mm) and
  the Lightbaker distance falloff (temporary source patches, not committed) cuts visible error
  roughly in half or better, but still leaves covered-floor MAE 0.577–0.649 and all-floor MAE
  ~0.041–0.043. Even with that temporary patch, hidden floor pixels are dominated by
  push/fill/offset validity. The remaining visible bias is largely a ray-origin/falloff difference
  between Lightbaker contact AO and Cycles AO.

### 2.3 Calibration verdict and options

A visible-pixel occlusion-gain fit (`1 - gain * (1 - rawAO)`) gives floor gain 1.5375 → MAE
0.015149 (from 0.021328) and wall gain 1.6141 → MAE 0.00549 (from 0.007878); power fits are worse
or similar (floor 0.0248, wall 0.00833). No calibration is integrated: fitting only visible pixels
does not repair covered pixels, shifts the 95th-percentile tail, and would bake a Cycles-reference
bias into production. Options documented:

1. **Preferred production path:** keep Cycles AO for the reference/production bake (or compute AO
   outside Lightbaker). Lightbaker AO is not a Cycles replacement at current pin.
2. **Upstream Lightbaker change:** reduce `LIFT` toward ~1 mm, revisit the `1 - k²` falloff, and
   avoid pushing/filling AO for covered-but-valid surface texels, then re-check against 1024²
   Cycles AO and geometry warnings. This requires a Lightbaker checkout change/rebuild and a pin
   bump; it was not committed here.
3. **Post-calibration:** rejected as a production fix; it cannot fix covered texels and hides an
   algorithmic mismatch.

Temporary instrumentation sanity: the pinned checkout's `git status --porcelain` is clean at
`780b4d644c02aeb826255c7354a7cc7ac6ac1759`, and its release binary SHA-256 matched the saved
original binary (`c582b9fddfb67119767509f5e7f518209ac10dcc0abf69e177906b6ef0a25b3c`). No shared
install or committed source carries the experiments.

## 3. Offline `.lbake` → production-layout atlas prototype

`scripts/experiments/lightbaker-pipeline/composite-atlas.ts` decodes the Lightbaker full/room/wall
bakes, rasterises the neutral scene's production UV0 triangles directly at 2048² (or `--size`),
and applies the production compose order:

1. flat neutral material albedo (from `export-neutral.py`; not procedural textures) × Lightbaker
   light × exposure × stored AO factor;
2. Khronos PBR Neutral tone map and sRGB encode;
3. background colour with the production ellipsoidal `fade_mask` (glTF Y-up coordinates, per-face
   `room` attribute);
4. companion decal overlay resampled from `analyze-passes.ts`'s `decal-srgb.pfm`;
5. 48-ring dilation to match `scene/bake.py::compose`, PNG master, then production WebP quality
   schedules (`day: 2048 q82 step 4, 1024 q78 step 4`; `night: 2048 q99 step 1, 1024 q95 step 1`)
   with production budgets (2048 ≤ 450 KiB, 1024 ≤ 120 KiB).

The full/room/wall selection matches production: `underRig` receivers use the full bake; static
receivers use room light and room AO, switching light to the wall bake inside the production
`wall_zone` rectangle/plane; decals use the companion overlay. The compositor writes only
experiment artifacts under the gitignored artifacts directory.

### 3.1 Measured output vs committed production atlases

`composite/compositor-report.json` checks all true for day and night (`coverageNonEmpty`,
`rasterComplete`, `decalOverlayPresent`, `finiteLuminance`, `budget2048`, `budget1024`,
`selfLossyFinite`). Pixel comparison covers the 1,104,353 UV0-covered texels (coverage 0.2633;
decal overlay 46,749 texels; missing UV 0); production comparison is decoded committed WebP vs
this neutral master.

| Rig | Coverage / decal / missing UV | Our lum mean (p05 / p50 / p95) | Production lum mean | MAE | Bias | Lum corr | Self-lossy 2048 MAE / PSNR |
| --- | --- | --- | ---: | ---: | ---: | ---: | --- |
| day | 0.2633 / 46,749 / 0 | 0.356885 (0.000382 / 0.109976 / 0.915900) | 0.303623 | 0.070999 | +0.053058 | 0.854 | 0.003055 / 44.598 dB |
| night | 0.2633 / 46,749 / 0 | 0.161141 (0.000169 / 0.019931 / 0.809923) | 0.124850 | 0.047590 | +0.037087 | 0.854 | 0.001712 / 50.036 dB |

| Rig / size | Our WebP (q) | Production WebP (q) | Budget |
| --- | ---: | ---: | ---: |
| day / 2048 | 149,022 B (82) | 163,362 B (82) | 450 KiB |
| day / 1024 | 65,434 B (78) | 72,012 B (78) | 120 KiB |
| night / 2048 | 293,886 B (99) | 356,824 B (99) | 450 KiB |
| night / 1024 | 109,586 B (95) | 115,862 B (95) | 120 KiB |

All four outputs fit the production budgets. Smaller files are expected because this prototype has
flat neutral albedo instead of procedural wear/noise/edge detail; they are not evidence of visual
parity. The high vs-production error is expected from the neutral material contract, the remaining
Lightbaker AO gap (section 2), and the omitted lighting steps below.

### 3.2 Limitations and gaps

- Uses flat neutral albedo/emission from `export-neutral.py`, not production procedural
  wear/noise/edge shaders or full Cycles materials/shadows.
- Carries the Lightbaker AO mismatch from section 2; no AO calibration is applied.
- Companion decal ratio from `analyze-passes.ts` is computed from raw dual-bake light without
  multiplying the stored AO factor into the numerator/denominator (production `decal_values` does);
  the compositor overlays the existing companion PFM as-is.
- No `radial_average` for `fan_blades`, no production triangular `±1 LSB` dither, no 4096 master
  supersampling/resize (rasterised directly at 2048), and no `wall/room` light gradient textures
  beyond the flat neutral contract.
- Still no runtime integration or production asset changes; this is an offline experiment
  compositor, not the production `scene/bake.py` poster pipeline (which uses 4096/512 samples, 6
  bounces, and OIDN).
- The 48-ring dilation matches production `compose`, but decal overlay ordering/selection is an
  approximation of the full production UV0 atlas material pipeline.

## 4. Checks run

- `bunx vitest run tests/unit/lightbaker-pipeline.test.ts` — **17 passed** (includes AO raw
  inversion, light/AO split, ray coverage, tone-map/sRGB, fade/wall-zone and existing adapter
  tests).
- `python3 scripts/experiments/lightbaker-pipeline/test_export_neutral.py` — **ok**.
- `bun run lint` — **0 errors, 0 warnings** (one pre-existing hint in `src/term/lazy.ts:10`).
- `ao-parity.ts` run on production day and night room bakes; `composite-atlas.ts` run for both
  rigs at 2048² with 48-ring dilation; report checks all true.
- Full production-parity bake rerun skipped (bounded task; reused preserved artifacts from the
  existing parity run). Lightbaker checkout clean and binary matches original.

## 5. Changed files

- `scripts/experiments/lightbaker-pipeline/lib.ts` — shared AO/light split, surface-grid/ray
  coverage helpers, compositor tone-map/sRGB/fade/wall-zone helpers.
- `scripts/experiments/lightbaker-pipeline/production-parity.ts` — covered/visible AO split,
  non-vacuous `aoParitySplitRecorded` check, updated limitation note.
- `scripts/experiments/lightbaker-pipeline/ao-parity.ts` — bounded AO parity diagnostic and
  calibration fits.
- `scripts/experiments/lightbaker-pipeline/composite-atlas.ts` — offline `.lbake` → production
  UV0 runtime atlas prototype with WebP encoding/budget checks.
- `tests/unit/lightbaker-pipeline.test.ts` — helper and source-math tests.
- `docs/experiments/lightbaker-compositor.md` — this report; small cross-reference from
  `lightbaker-production-parity.md`.
