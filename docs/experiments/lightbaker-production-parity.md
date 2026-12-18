# Lightbaker production room parity slice — `exp/production-bake-parity`

Branch `exp/production-bake-parity` from `origin/main` `cd5d839` (Lightbaker pipeline PR #33 and
Sculta geometry PR #32). Scope: run a bounded production-geometry parity slice with the fixed
Lightbaker pipeline against a matched Cycles reference built from the same regenerated neutral
input. Production `public/scene`, `scene/*` and runtime code are untouched; Blender/Cycles remains the
production reference. No Blender-free cutover is claimed.

This report covers production **full, room and wall** Lightbaker bakes for day and night, verifies
`shadow_wall` as a room/wall receiver, decal companions and fade coordinates, raw AO parity,
companion `color/pos/nrm/flag` passes, atlas/UV coverage/warnings and output sizes. Artifacts and the
machine-readable report are under the gitignored
`experiments/artifacts/lightbaker-pipeline/production-parity/` directory (`report.json`, `lb/`,
`cycles/`, `passes-{day,night}/`, `compare/`, `logs/`).

## TL;DR

- **Production neutral input now carries the production UV0 unwrap and `legcol` metadata.**
  `export-neutral.py --unwrap` runs the untouched `scene/bake.py::unwrap` in memory before
  extracting. Result: 21 nodes (10 receivers), 25,882 triangles, **all 10 receivers have UV0**,
  receiver triangle UV area sum `0.262783` (0 out-of-range corners, 164 degenerate triangles in
  `desk_baked`), 88 `legcol` faces in `static`. Neutral JSON is **4,312,435 B**, SHA-256
  `cf40706e4bfd265b1f93996b1a898f6ebb0b9b568582b1fbbe4aaeaeaafa659c`; two consecutive exports in
  the same environment were byte-identical.
- **All six production Lightbaker bakes complete.** Day/night × full/room/wall: atlas `4096×3580`
  (wall variant `4096×3556` after stripping 88 `legcol` faces), 2,484 charts (wall 2,468), validity
  coverage **50.05% day / 50.03% night**. Raw `.lbake` sizes: full day 4,810,430 B / night 7,420,349 B,
  room 4,181,656 / 6,833,507 B, wall 4,099,739 / 6,752,591 B.
  Warnings remain geometry-related: 1 chart without a texel, 116 full / 33 room / 33 wall charts all
  inside solids, `vent` 36% full / 35% room / 34% wall of its texels inside solids.
- **`shadow_wall` is verified as a receiver in both engines.** Neutral `shadow_wall` is `kind:"decal"`,
  `receiver:true`, `underRig:true`; Cycles room/wall/full `receiverTargets` include
  `shadow_wall`; Lightbaker room/wall manifests include its decal material as receiving; analysis
  finds 880,914 `shadow_wall` atlas texels (floor 462,771), and full/room chart layouts are identical.
- **Matched room-surface radiance is close at production geometry.** On 64×64 floor + 64×64 back-wall
  world grids (4,096 pixels each): day floor MAE `0.005456` (relative MAE 7.41%, corr `0.860`), day
  wall MAE `0.030162` (4.77%, corr `0.977`); night floor MAE `0.000432` (8.46%, corr `0.906`),
  night wall MAE `0.001219` (3.69%, corr `0.998`). Mean luminance agrees within ~2% (floor day
  `0.074931` LB vs `0.073616` Cycles; wall day `0.623088` vs `0.632146`; night floor `0.005470` vs
  `0.005112`; night wall `0.033166` vs `0.032994`). This is raw linear light before AO, fade or
  tonemap.
- **Raw AO is not at parity at production scale.** Lightbaker raw AO (BC5 green inverted with
  `aoStrength=0.6`) versus Cycles 128-sample room AO: floor MAE `0.057648`, bias `+0.056897` (LB
  less occluded), corr `0.647`; wall MAE `0.015337`, bias `+0.014864`, corr `0.705`. Values are
  nearly identical day/night because AO is geometry-based. This differs from the prototype AO result
  (MAE 0.0090, corr 0.877) and is an explicit remaining gap. Follow-up split: covered floor/wall
  pixels dominate the gap; visible MAE is `0.0213`/`0.0079`. See
  [`lightbaker-compositor.md`](lightbaker-compositor.md) for the AO diagnosis and options.
- **Decal companions now handle both production decals.** Floor uses the room denominator; wall uses
  the `legcol`-stripped wall denominator and `extend_down`. `fade.coordinateSystem` is
  `gltf-y-up`; per-decal eps, mask box blur, border ramp (with the floor decal's glTF x/z axis flip
  applied to ramp flags) and elliptic fade match production `.bake.py` layout. Companion
  `lostBorderMax` day floor `0.01661` / night floor `0.02515` agrees with production bake log
  `0.017` / `0.025`; wall `0.10029` / `0.08193` vs production log `0.095` / `0.061`.
- **Raw dual-bake decal ratios are close to Cycles.** Day floor MAE `0.008054`, mean ratio `0.895503`
  vs Cycles `0.909456`, corr `0.762`; day wall MAE `0.005253`, `0.891642` vs `0.889720`, corr `0.980`.
  Night floor MAE `0.013342`, `0.630547` vs `0.647941`, corr `0.877`; night wall MAE `0.010610`,
  `0.849186` vs `0.838553`, corr `0.969`.
- **Companion `color/pos/nrm/flag` passes match Cycles exactly on the wall grid** (`pos` MAE 6.6e-5;
  `color/nrm/flag` MAE 0) and to small sampling noise on the multi-triangle floor grid (`color`
  0.00037, `pos` 0.00268, `nrm/flag` 0.00339; p95 0; a few bilinear samples cross internal atlas
  chart seams). Strict checks all pass.

## 1. What changed (experiment scripts/tests only)

| File | Change |
| --- | --- |
| [`export-neutral.py`](../../scripts/experiments/lightbaker-pipeline/export-neutral.py) | Optional `--unwrap` runs production `bake.py::unwrap` in memory so receivers/decals get matched UV0 for the Cycles reference without writing a `.blend`. UV extraction unchanged; optional per-triangle `legcol` metadata is added when present. |
| [`adapter.ts`](../../scripts/experiments/lightbaker-pipeline/adapter.ts) | Adds `--variant wall` (room hidden rig plus stripping `legcol > 0.5` triangles), records `stripLegcol` in Cycles jobs, and exposes `--ao-samples` / `aoSamples` in Cycles jobs. |
| [`cycles-reference.py`](../../scripts/experiments/lightbaker-pipeline/cycles-reference.py) | Treats `room` and `wall` as rig-hidden variants; room/wall targets are static receivers + decals (including `shadow_wall`), `wall` strips `legcol` faces; supports separate `aoSamples` (128 in this run) and records `receiverTargets` in `cycles-result.json`. |
| [`analyze-passes.ts`](../../scripts/experiments/lightbaker-pipeline/analyze-passes.ts) | Production per-decal companion: optional `--wall-manifest`/`--wall-bake`; per-decal denominator (floor room, wall `legcol`-stripped wall), per-decal eps/median/blur, `extend_down` for wall, glTF-aligned floor ramp flags, per-decal stats including `lostBorderMax`; keeps the single-decal prototype behavior when no wall bake is given. |
| [`lib.ts`](../../scripts/experiments/lightbaker-pipeline/lib.ts) | Adds `extendDownRatios` (production `extend_down` profile extension) used by decal analysis. |
| [`production-parity.ts`](../../scripts/experiments/lightbaker-pipeline/production-parity.ts) | Bounded production orchestrator: Lightbaker full/room/wall + Cycles full/room/wall per rig, pass analysis, world-grid radiance/AO/companion/decal metrics, UV/atlas/warning parsing, output sizes, checks and `report.json`; `--strict` exits non-zero if any check fails. |
| [`tests/unit/lightbaker-pipeline.test.ts`](../../tests/unit/lightbaker-pipeline.test.ts) | Adds adapter/spawn and helper checks: wall `legcol` stripping and material index, separate Cycles `aoSamples`, wall/room decal denominator selection, glTF ramp flip, `extendDownRatios` interpolation/clamping/empty bands, warning contract and finite companion-pass/error stats (19 tests total in the file, including compositor mask/coverage checks). |

## 2. Environment and reproduce

Host: Linux, NVIDIA GeForce RTX 5050 Laptop GPU (8 GiB, driver 620.85.02, Vulkan), Blender 5.3.1
(OPTIX/CUDA + external `oidnDenoise` CUDA `RTLightmap`), Bun 1.4.5, Python 3.14.10, ImageMagick
7.1.2-37. Lightbaker is the pinned checkout `780b4d644c02aeb826255c7354a7cc7ac6ac1759` (`0.1.0`,
revision 18). Paths are supplied through environment variables; nothing host-specific is committed.

```bash
# Prerequisites: Blender with numpy via system Python, pinned Lightbaker checkout/binary, Bun,
# python3, magick, oidnDenoise on PATH.
export BLENDER_SYSTEM_PYTHON="${BLENDER_SYSTEM_PYTHON:?set to system Python prefix}"
export LIGHTBAKER_SRC="${LIGHTBAKER_SRC:?path to pinned Lightbaker checkout}"
export LIGHTBAKER_BIN="${LIGHTBAKER_BIN:-$LIGHTBAKER_SRC/target/release/lightbaker}"
git -C "$LIGHTBAKER_SRC" rev-parse HEAD   # 780b4d644c02aeb826255c7354a7cc7ac6ac1759

ART=experiments/artifacts/lightbaker-pipeline/production-parity
mkdir -p "$ART/blend" "$ART/work"

# 1. Regenerate production desk.blend and the fixed neutral contract with production UV0 + legcol.
nice -n 19 ionice -c 3 env ALXNKO_SCENE_WORK="$PWD/$ART/work" \
  blender -b --factory-startup -P scene/build.py -- --out "$PWD/$ART/blend/desk.blend"
nice -n 19 ionice -c 3 blender -b --factory-startup \
  -P scripts/experiments/lightbaker-pipeline/export-neutral.py -- \
  --in "$PWD/$ART/blend/desk.blend" --out "$PWD/$ART/neutral.json" --unwrap

# 2. Full bounded parity run (Lightbaker full/room/wall + Cycles full/room/wall, day and night).
#    Measured wall time here: ~3 m 50 s including all child bakes, analyses and metrics.
nice -n 19 ionice -c 3 bun scripts/experiments/lightbaker-pipeline/production-parity.ts \
  --work-dir "$PWD/$ART" --neutral "$PWD/$ART/neutral.json" --rigs day,night --strict

# Focused checks
bunx vitest run tests/unit/lightbaker-pipeline.test.ts
python3 scripts/experiments/lightbaker-pipeline/test_export_neutral.py
```

The orchestrator defaults: Lightbaker `texelsPerMeter=352, tileSize=6, chartAngleDeg=66, padding=2,
atlasWidth=4096, sunSamples=16, aoRays=128, giRays=768, bounces=3, giFilter=2`; Cycles
`resolution=512, samples=32, aoSamples=128, bounces=3, denoise=on, device=GPU` with OIDN
`RTLightmap`. Per-variant Lightbaker/Cycles jobs, logs, PFMs and pass analysis are kept under
`$ART` (gitignored); the report is `$ART/report.json` (118,154 B in this run).

## 3. Production neutral input

`export-neutral.py --unwrap` on the regenerated `desk.blend` extracts the same 21 visible contract
nodes (10 receivers: `cat_body`, `cat_head`, `cat_tail`, `desk_baked`, `fan_blades`, `kbd_accent`,
`paddle_glyphs`, `shadow_floor`, `shadow_wall`, `static`) and 25,882 triangles as before, plus:

| Field | Value |
| --- | ---: |
| Neutral JSON bytes / SHA-256 | 4,312,435 B / `cf40706e4bfd265b1f93996b1a898f6ebb0b9b568582b1fbbe4aaeaeaafa659c` |
| Receiver nodes with UV0 / receiver triangles with UV0 | 10 / 10, 24,760 / 24,760 |
| Receiver UV area sum (shoelace, fraction of atlas) | 0.262783 |
| UV corners out of `[0,1]` / zero-area triangles | 0 / 164 (all in `desk_baked`) |
| `legcol` faces (`static`, `steel` primitive) | 88 |

The neutral extractor records per-node UV bounds and existing `uvLimits` (`uv0Consumed:false`,
`weightedUvsConsumed:false` for Lightbaker). Lightbaker still ignores UV0/weighted UVs and generates
its own charts; the regenerated UV0 is used by the Cycles reference and for UV coverage validation.

## 4. Lightbaker production runs

Single clean runs per variant (no repeat in this slice; same-GPU byte determinism was established
on the prototype in `lightbaker-integration.md`). Wall = room with `legcol` faces stripped.

| Rig / variant | Wall s | Peak RSS MiB | Scene B | Bake B | Tris | Charts | Atlas | Validity coverage | Warnings |
| --- | ---: | ---: | ---: | ---: | ---: | ---: | --- | ---: | --- |
| day / full | 36.02 | 2376.6 | 944,756 | 4,810,430 | 25,884 | 2,484 | 4096×3580 | 50.05% | 1 no-texel, 116 inside-solids, vent 36% |
| day / room | 18.91 | 2327.2 | 945,476 | 4,181,656 | 25,884 | 2,484 | 4096×3580 | 50.05% | 1 no-texel, 33 inside-solids, vent 35% |
| day / wall | 19.11 | 2318.5 | 942,308 | 4,099,739 | 25,796 | 2,468 | 4096×3556 | 50.05% | 1 no-texel, 33 inside-solids, vent 34% |
| night / full | 35.37 | 2355.8 | 945,540 | 7,420,349 | 25,896 | 2,484 | 4096×3580 | 50.03% | 1 no-texel, 116 inside-solids, vent 36% |
| night / room | 21.02 | 2351.2 | 946,256 | 6,833,507 | 25,896 | 2,484 | 4096×3580 | 50.03% | 1 no-texel, 33 inside-solids, vent 35% |
| night / wall | 20.98 | 2258.9 | 943,088 | 6,752,591 | 25,808 | 2,468 | 4096×3556 | 50.03% | 1 no-texel, 33 inside-solids, vent 34% |

Bake SHA-256 prefixes: day full `323c8282`, room `bb47e6f7`, wall `33fbcf46`; night full `94c8df15`,
room `7f3dbb6e`, wall `ee9ca0d2`. Night scene adds the 12-triangle emissive point cube
(`practical`) and an area quad (`street`); day has `fill_day` area quad. Lightbaker validity counts:
day room `none 7,324,464 / centre 6,958,244 / offset 13,629 / pushed 226,703 / filled 140,640 /
volume 0` (`7,339,216` valid texels); night room `7,327,768 / 6,945,753 / 13,926 / 229,451 /
146,782 / 0` (`7,335,912` valid). Room/full charts are identical (`chartsIdentical: true`); the wall
variant has fewer charts and a shorter atlas because the 88 `legcol` faces are removed.

Production pass means (full bake analysis): day `sun-sdf` 0.218492, raw AO factor 0.936219,
indirect luminance 2.400845; night 0.336488, 0.934940, 0.134821. Native passes remain
`validity/sun-sdf/ao/indirect/sun-visibility`; `color/pos/nrm/flag` are companion rasterisations.
Raw `.lbake` sizes are not comparable to the committed WebP display atlases (day 2048
`atlas-day-2048.c4b11a0e.webp` 163,362 B; night 2048 `atlas-night-2048.0e0ab6dc.webp` 356,824 B);
a neutral-material offline `.lbake`→WebP compositor prototype is documented in
[`lightbaker-compositor.md`](lightbaker-compositor.md).

## 5. Cycles reference runs

Each Cycles job consumes the same neutral JSON and UV0, uses flat neutral albedo/emission, native
`SUN`/`AREA`/`POINT` lights, 3 diffuse bounces, 32 diffuse/color/pos/flag/nrm samples, 128 AO samples
(matching production `AO_SAMPLES=128`), 512² float PFM target, OIDN CUDA `RTLightmap`. `full`
targets all 10 receivers; `room` and `wall` target `static + shadow_floor + shadow_wall` (room/wall
semantics match production target sets); `wall` strips the 88 `legcol` faces.

| Rig / variant | Wall s | Peak RSS MiB | Device | Receiver targets | Passes |
| --- | ---: | ---: | --- | --- | --- |
| day / full | 7.00 | 1153.9 | OPTIX | all 10 including `shadow_wall` | diffuse |
| day / room | 8.04 | 1158.5 | OPTIX | `shadow_floor`, `shadow_wall`, `static` | diffuse, ao, color, pos, flag, nrm |
| day / wall | 2.71 | 1149.7 | OPTIX | `shadow_floor`, `shadow_wall`, `static` | diffuse |
| night / full | 7.18 | 1164.3 | OPTIX | all 10 including `shadow_wall` | diffuse |
| night / room | 8.00 | 1161.7 | OPTIX | `shadow_floor`, `shadow_wall`, `static` | diffuse, ao, color, pos, flag, nrm |
| night / wall | 3.03 | 1151.1 | OPTIX | `shadow_floor`, `shadow_wall`, `static` | diffuse |

Each 512² RGBA PFM is 3,145,744 B (per pass); OIDN denoise reports `cuda` for diffuse passes.
This is a matched-input reference, not a full production `scene/bake.py` 4096/512 bake (the prior
production run took ~643 s for the Cycles+denoise phases alone) and not a poster atlas.

## 6. Matched metrics

### 6.1 Raw room-surface radiance (Lightbaker room radiance vs Cycles room DIFFUSE × albedo)

Lightbaker radiance: `albedo/π · (sunIrradiance · max(N·sunDir,0) · SDF-shadow + indirect)`;
Cycles: baked room `DIFFUSE` PFM × same flat albedo. 64×64 world grid on `static` floor and 64×64 on
the `static` back wall (z = -0.35 m plane); 4,096 pixels each. No AO, fade or tonemap.

| Rig / surface | Pixels | LB mean lum | Cycles mean lum | MAE | RMSE | Bias | Lum MAE | Lum p95 | Rel. MAE | Lum corr | Chroma MAE |
| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| day floor | 4,096 | 0.074931 | 0.073616 | 0.005456 | 0.013093 | +0.001278 | 0.005595 | 0.025156 | 7.41% | 0.860 | 0.020129 |
| day wall | 4,096 | 0.623088 | 0.632146 | 0.030162 | 0.050796 | -0.008979 | 0.031056 | 0.109408 | 4.77% | 0.977 | 0.003965 |
| night floor | 4,096 | 0.005470 | 0.005112 | 0.000432 | 0.001074 | +0.000371 | 0.000417 | 0.002119 | 8.46% | 0.906 | 0.015275 |
| night wall | 4,096 | 0.033166 | 0.032994 | 0.001219 | 0.002063 | +0.000185 | 0.001110 | 0.003575 | 3.69% | 0.998 | 0.012632 |

Errors are consistent with area/point emissive conversion, SDF sun visibility and OIDN vs
`giFilter`; floor correlation is lower because dark floor values are near zero and the cyclic
shadow/indirect terms differ more relative to the mean.

### 6.2 Raw AO parity (Lightbaker room BC5 green inverted vs Cycles 128-sample room AO)

Lightbaker AO: raw factor from `lbRawOcclusion(bc5_green, aoStrength=0.6, contrast=1, floor=0)`;
Cycles AO: room AO pass (reach 0.10, 128 AO samples; `aoSamples=128`).

| Rig / surface | MAE | RMSE | Bias (LB − Cycles) | p95 | Lum corr |
| --- | ---: | ---: | ---: | ---: | ---: |
| day floor | 0.057648 | 0.177562 | +0.056897 | 0.358389 | 0.647 |
| day wall | 0.015337 | 0.065512 | +0.014864 | 0.092679 | 0.705 |
| night floor | 0.057661 | 0.177562 | +0.056910 | 0.358389 | 0.647 |
| night wall | 0.015358 | 0.065453 | +0.014885 | 0.092679 | 0.706 |

Lightbaker is systematically less occluded than Cycles on production geometry, especially the floor
under the desk/feet. The measured difference includes Lightbaker cosine-weighted occlusion vs
Cycles AO, the 512² Cycles atlas resolution, and hidden/overlapping geometry warnings; it is not
root-caused here and remains a blocker for AO parity.

### 6.3 Companion passes (`analyze-passes.ts` raster vs Cycles room EMIT/COLOR)

Sampled on the same floor/wall grids. Color is flat neutral albedo (no procedural wear/noise/edge
textures in either engine).

| Rig / surface | Pass | MAE | RMSE | p95 | Max |
| --- | --- | ---: | ---: | ---: | ---: |
| day/night floor | `color` | 0.000370 | 0.005331 | 0 | 0.074479 |
| day/night floor | `pos` | 0.002679 | 0.035789 | 0.000125 | 0.511723 |
| day/night floor | `nrm` | 0.003390 | 0.049109 | 0 | 0.857600 |
| day/night floor | `flag` | 0.003390 | 0.056706 | 0 | 0.927800 |
| day/night wall | `color` | 0 | 0 | 0 | 0 |
| day/night wall | `pos` | 0.000066 | 0.000233 | 0.000301 | 0.000864 |
| day/night wall | `nrm` | 0 | 0 | 0 | 0 |
| day/night wall | `flag` | 0 | 0 | 0 | 0 |

Wall values are exact within float encoding; the floor's nonzero tail is a sampling artefact where
a bilinear lookup at a few world-grid alignments crosses internal atlas chart seams, not a
systematic pass mismatch (p95 is 0; strict check tolerance: 0.01 color/nrm/flag, 0.005 pos).

### 6.4 Shadow-decal companion and raw dual-bake ratio

`shadow_wall` receiver checks: neutral `receiver:true`, `kind:"decal"`, `underRig:true`; Cycles
`receiverTargets` includes it in full, room and wall; Lightbaker manifests list its material as
receiving; analysis finds texels in both decals; full/room charts identical; fade coordinates are
`gltf-y-up`. Wall analysis uses the `wall` bake's `legcol`-stripped denominator and `extend_down`
from glTF y `[0.006, 0.03)` into `y < 0.004`. Floor ramp flags are flipped with the glTF x/z axis
mapping so the fade borders match production (`shadow_floor` `lostBorderMax` day 0.01661 / night
0.02515 vs production bake log 0.017 / 0.025).

Companion atlas stats (Lightbaker full/room/wall companion, production-style per-decal processing):

| Rig | Decal | Texels | Den | eps | Median room lum | Raw ratio mean (p05 / p50 / p95) | extend_down | Max darkening | Mean darkening | Lost border max |
| --- | --- | ---: | --- | ---: | ---: | --- | --- | ---: | ---: | ---: |
| day | `shadow_floor` | 462,771 | room | 0.029439 | 0.981300 | 0.909523 (0.71318 / 0.93998 / 0.99373) | no | 0.42075 | 0.05179 | 0.01661 |
| day | `shadow_wall` | 880,914 | wall | 0.030438 | 0.865198 | 0.848354 (0.31203 / 0.99244 / 1.0) | yes | 0.96154 | 0.10734 | 0.10029 |
| night | `shadow_floor` | 462,771 | room | 0.002162 | 0.072065 | 0.678282 (0.31773 / 0.69394 / 0.95560) | no | 0.27340 | 0.04777 | 0.02515 |
| night | `shadow_wall` | 880,914 | wall | 0.001205 | 0.028103 | 0.813405 (0.18667 / 0.97503 / 1.0) | yes | 0.95414 | 0.07741 | 0.08193 |

Raw dual-bake ratio on 64×64 decal grids (mean full radiance / mean room radiance; no eps, blur,
ramp or fade; not a post-processed decal reference):

| Rig | Decal | Pixels | LB mean ratio | Cycles mean ratio | MAE | RMSE | Bias | p95 | Rel. MAE | Corr |
| --- | --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| day | `shadow_floor` | 4,096 | 0.895503 | 0.909456 | 0.008054 | 0.041027 | -0.004651 | 0.016975 | 4.17% | 0.762 |
| day | `shadow_wall` | 4,096 | 0.891642 | 0.889720 | 0.005253 | 0.025991 | +0.000641 | 0.016454 | 2.78% | 0.980 |
| night | `shadow_floor` | 4,096 | 0.630547 | 0.647941 | 0.013342 | 0.061324 | -0.005798 | 0.023666 | 9.69% | 0.877 |
| night | `shadow_wall` | 4,096 | 0.849186 | 0.838553 | 0.010610 | 0.041629 | +0.003544 | 0.033203 | 5.95% | 0.969 |

## 7. Validation checks

`--strict` checks from `$ART/report.json` (all true):

| Check | Result |
| --- | --- |
| `neutralAllReceiversHaveUv0` | true |
| `shadowWallIsReceiver` | true |
| `shadowWallInCyclesRoomTargets` | true (`shadow_wall` in full, room and wall `receiverTargets`) |
| `shadowWallInLightbakerRoomAnalyze` | true (texels > 0, axes `xy`, den `wall`, extend_down) |
| `decalChartsIdenticalFullRoom` | true |
| `decalFadeGltfCoordinates` | true |
| `decalCompanionBothDecals` | true (`shadow_floor` and `shadow_wall`) |
| `lightbakerValidityCoverage` | true (0.20 < coverage < 0.95) |
| `lightbakerWarningsRecorded` | true (parsed warning contract: 1 no-texel, 116/33/33 inside-solids, vent 36/35/34% exact warning shape) |
| `lightbakerGpuAdapterStable` | true |
| `metricsFinite` | true (all metric and companion error stats `n > 0` and finite) |
| `companionPassesMatch` | true (non-empty finite companion error stats within tolerance) |

Focused tests pass: `tests/unit/lightbaker-pipeline.test.ts` 19/19;
`test_export_neutral.py` ok.

## 8. Limitations and remaining gaps

1. **Not full production poster/atlas parity.** The matched Cycles reference uses the flat neutral
   material/emission contract, not the full `scene/build.py` procedural floor/wood/wear/noise/edge
   shaders or production `compose()`/tonemap/fade atlas output. Production full bake uses 4096/512
   samples (previously ~643 s Cycles+denoise) and 6/4 bounces; this bounded run uses 512², 32 diffuse
   samples, 3 bounces and Cycles AO 128 samples. The comparisons are production-geometry transport,
   companion-pass, AO, decal-ratio and receiver checks, not pixel parity against committed atlases.
2. **Lightbaker still ignores UV0/weighted UVs.** `manifest.uvLimits` records `uv0Ignored` and
   `weightedUvsIgnored`; its charts/atlas remain world-space triangle-adjacency layout. The
   regenerated production UV0 only feeds the Cycles reference and coverage statistics.
3. **Rig emitters remain converted geometry.** Day `fill_day` area → emissive quad; night `practical`
   point → 6-face emissive cube and `street` area → emissive quad. Cycles uses native AREA/POINT
   lights. No unsupported lights were skipped for production.
4. **AO is not at parity.** Lightbaker raw AO is systematically higher (less occluded) than Cycles
   on production floor/wall (floor MAE 0.0576, bias +0.0569). Covered/hidden texels dominate the
   error; ray lift/falloff/inside-solid push also differ. See
   [`lightbaker-compositor.md`](lightbaker-compositor.md) and the follow-up
   [`lightbaker-ao-fix.md`](lightbaker-ao-fix.md) (experiment-local AO semantics patch lowers day
   room floor all-pixel MAE to 0.0076 and wall to 0.0038 at Cycles 1024²; no pin bump or cutover).
   Do not use Lightbaker AO as a Cycles replacement without resolving the remaining covered bias
   and layout issue.
5. **Decal companion is partial.** It implements two-decal floor/wall denominators (wall uses the
   `legcol`-stripped wall bake), per-decal eps/blur, wall `extend_down`, glTF-mapped border ramp,
   elliptic fade, strength and `srgb(pow(1-dark, 1/2.2))`. It does not implement production's
   `wall_zone` room-light selection, AO multiplication into the decal ratio, final atlas packing
   or runtime WebP encoding; `decal-srgb.pfm` is a companion intermediate. Production
   `radial_average` for `fan_blades` is a lighting-pass step, not part of the decal companion.
   There is no Cycles post-processed decal reference; raw ratio is the only decal reference metric.
6. **Atlas/pass format gap remains.** `.lbake` is raw KTX2 BC5 + RGB9E5; runtime needs sRGB WebP
   atlases. The offline neutral-material compositor prototype is in
   [`lightbaker-compositor.md`](lightbaker-compositor.md); it is not runtime integration. Same-GPU
   determinism was previously confirmed on the prototype but not repeated in this slice. Cycles GPU
   remains not byte-identical. Reproduction requires a pinned Lightbaker checkout, GPU/Blender and
   OIDN; no host paths are committed.
7. **Geometry warnings remain.** `vent` overlaps/inside solids (34–36%) and one chart without a
   texel persist on production geometry; geometry cleanup is still a prerequisite before a
   production cutover.

## 9. Recommended next steps

1. Decide the production AO path from [`lightbaker-compositor.md`](lightbaker-compositor.md):
   keep Cycles AO, or fix Lightbaker ray lift/falloff and covered-texel validity upstream before
   trusting AO parity.
2. Wire the companion decal path to the production `wall_zone` selection and AO-multiplied light,
   and add a Cycles post-processed decal reference for an apples-to-apples decal comparison.
   Production `radial_average` for `fan_blades` belongs to the lighting pass, not the decal
   companion.
3. Run the same metric script with a production-resolution Cycles reference job once time/GPU budget
   allows, and add poster diff gates to the offline compositor prototype against committed Cycles
   masters.
4. Keep Cycles/Blender as the production reference until decal/AO/material gaps and atlas compositing
   are closed; no production assets or runtime flags were changed here.
