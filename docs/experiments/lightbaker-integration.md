# Lightbaker integration spike — adapters, passes, decals and Cycles parity — `exp/lightbaker-pipeline`

Branch `exp/lightbaker-pipeline` from `origin/main` `0c81af6`. Scope: build reproducible adapters between
the production scene definitions and Lightbaker / Cycles, exercise the previously identified integration
gaps (area lights, emission metadata, weighted UVs, denoising, shadow decals, intermediate passes), and
measure a matched prototype. No production asset, `public/scene`, `scene/*` or flag changes; Blender stays
the production reference.

**Scope of the numbers:** the matched Lightbaker-vs-Cycles parity metrics are for the deterministic
**prototype** scene only. The production run demonstrates that export, adapter conversion and Lightbaker
bake work on production-derived geometry; it is not a production visual-parity or weighting-parity result.
Weighted UVs / fixed islands are not preserved by Lightbaker 0.1.0 (see limitations).

Prior evidence read first (from branches `exp/light-bakers` and `exp/sculta-lightbaker`, not on `main`):
`docs/experiments/light-bakers.md` and `docs/experiments/sculta-lightbaker.md`.

Host: Linux, NVIDIA GeForce RTX 5050 Laptop GPU (8 GiB, driver 620.85.02, Vulkan 1.4.357), Blender 5.3.1
(Cycles/OPTIX + external `oidnDenoise`), Bun 1.4.5, ImageMagick 7. Lightbaker is the pinned experimental
checkout `780b4d644c02aeb826255c7354a7cc7ac6ac1759` (`0.1.0`, revision 18). Its checkout and binary are
supplied per host through `LIGHTBAKER_SRC` / `LIGHTBAKER_BIN`; no Lightbaker code or large outputs are
vendored/committed.

## TL;DR

- **The neutral-scene path works end to end on production-derived data.** `export-neutral.py` extracts
  geometry, per-face material/room/group/uvw metadata, explicit shader albedo/emission and both rigs from
  `scene/build.py`'s `desk.blend`. The adapter converts the same contract to Lightbaker `.lbscene` and to
  a Cycles reference job. Production Lightbaker bakes (re-run after the fixes below): **day 36.4 s /
  2355 MiB**, **night 36.7 s / 2397 MiB**, atlas `4096×3580`, 2,484 charts, 50.0% valid coverage, raw
  `.lbake` 4.81 MB / 7.42 MB.
- **Matched prototype parity is close but not equal.** Day prototype at matched inputs/settings (32,768
  world-space grid pixels on floor+wall): linear RGB **MAE 0.0525, RMSE 0.1095, bias −0.0398, relative
  MAE 5.01%, luminance MAE 0.0542, luminance p95 0.3353, correlation 0.9709**. Differences come from
  Lightbaker's area/point-light conversion, SDF-derived sun shadow, and OIDN vs `giFilter` denoising.
- **Same-GPU determinism is confirmed for Lightbaker.** Two clean runs per prototype variant are
  byte-identical; warm-cache runs reuse all tiles and reproduce the same hashes. Cycles GPU runs are not
  byte-identical (max abs diff 0.0034–0.0041, MAE ~6–8e-5), consistent with production's known GPU
  1-LSB caveat.
- **Gaps handled as companion logic, not Lightbaker features:** intermediate `color/pos/nrm/flag` passes
  are rasterised by the adapter into Lightbaker's chart atlas; shadow decals use a dual-bake (full +
  room) ratio with production box blur/ramp/fade in glTF coordinates. Prototype companion passes match
  Cycles exactly (`color/nrm/flag` MAE 0, `pos` MAE 3e-6 float precision), raw AO differs (MAE 0.0090,
  corr 0.877; 64 Cycles AO samples vs production 128), and the raw decal dual-bake ratio has MAE 0.0121
  (corr 0.968, means 0.636 vs 0.638). That ratio is **not** the post-processed companion decal texture
  and there is no Cycles decal reference.
- **Not a drop-in replacement.** Lightbaker 0.1.0 still has no UV input/weighted layout, no native
  area/point lights, no colour/position/flag/normal/decal outputs, no OIDN, no runtime atlas composite
  or WebP encoding. Production decal specifics (`legcol` wall denominator, wall `extend_down`, radial
  blade average) and procedural albedo/wear remain unimplemented in the companion path.

## 1. What was built

All experiment code is under [`scripts/experiments/lightbaker-pipeline/`](../../scripts/experiments/lightbaker-pipeline/):

| File | Role |
| --- | --- |
| [`export-neutral.py`](../../scripts/experiments/lightbaker-pipeline/export-neutral.py) | Blender extractor: opens `desk.blend`, walks visible contract meshes, converts world triangles to canonical glTF Y-up, records per-face material/room/group/`uvw` weights, UV0 presence, decal rect/ramp, material albedo/emission with explicit shader-type parsing (emission-only shaders get `albedo [0,0,0]`), and both rigs resolved through `common.apply_rig()`: sun, uniform world, native area/point lights (position, normal, size, power, colour), and per-material emission radiance. Also records `bake.py` pass settings and converts the ellipsoidal fade `center`/`axes` from Blender Z-up to glTF Y-up (`coordinateSystem: "gltf-y-up"`). |
| [`adapter.ts`](../../scripts/experiments/lightbaker-pipeline/adapter.ts) | `lb` subcommand writes `.lbscene` + `lb-manifest-<rig>[-room].json`: splits meshes by material, applies per-material albedo/emission, `casts:false` for moving parts (`fan_blades`, `cat_head`, `cat_tail`), `room` variant mirrors `hide_rig_from_rays`, converts sun/sky directly, converts **area lights to front-facing emissive quads** with radiance `power/(width·height·π)`, and converts **point lights to a small 6-face emissive cube** with cross-product-verified outward winding (same face order as `build-prototype.ts::box`, or `--point-mode omit`) because `.lbscene` has only sun/sky/downward lamps. The manifest records UV/weighted-UV losses and scene hashes for downstream tools. `cycles` subcommand writes a reference job for `cycles-reference.py`. Layout/bake knobs are CLI/env-configurable (`--bounces`, `--gi-filter`, `--sun-samples`, `--ao-rays`, `--atlas-width`, `--texels-per-meter`, `--tile-size`, `--chart-angle`, `--padding`, etc.). |
| [`build-prototype.ts`](../../scripts/experiments/lightbaker-pipeline/build-prototype.ts) | Deterministic 20-triangle prototype neutral scene: floor, back wall, floor shadow-decal quad, under-rig caster box, emissive screen panel, native area light and native point light. Uses glTF Y-up fade coordinates. No Blender needed to generate it. |
| [`cycles-reference.py`](../../scripts/experiments/lightbaker-pipeline/cycles-reference.py) | Blender/Cycles reference driven by the same neutral JSON: rebuilds canonical geometry in Blender Z-up, materials with flat albedo and one-sided emission (front emission, opaque black back to match Lightbaker's front-only emitter/back-hit stop), world, and **native** `SUN`/`AREA`/`POINT` lights with the production power/colour/size; bakes configurable passes (`diffuse`, `direct`, `indirect`, `ao`, `color`, `pos`, `flag`, `nrm`) into shared UV0, runs external `oidnDenoise -f RTLightmap` for light passes when denoising is on, and emits PFM + JSON. `pos`/`nrm` are converted to canonical glTF coordinates so they match the neutral contract. For `room`, hides non-screen rig geometry from rays but bakes static receivers + **both** decals (including `shadow_wall`) to match `bake.py` `passes["room"] = room_objs + decals`. Records Cycles AO sample count. |
| [`analyze-passes.ts`](../../scripts/experiments/lightbaker-pipeline/analyze-passes.ts) | Decodes `.lbake` into native passes (`validity`, `sun-sdf`, `ao`, `indirect`, derived `sun-visibility`) and **companion passes** (`color`, `pos` production-encoded, `nrm`, `flag` coverage/room/group) rasterised from geometry into Lightbaker's chart atlas. `ao` converts the BC5 green channel (which already includes Lightbaker's `aoStrength`) to a Cycles-compatible raw AO factor. With `--decal --room-bake ...` it computes the production-style decal ratio (eps = 3% median room light, 3-texel mask box blur, border ramp, elliptic fade in glTF Y-up, `srgb(pow(1-dark, 1/2.2))`) on decal charts. |
| [`compare.ts`](../../scripts/experiments/lightbaker-pipeline/compare.ts) | Orchestrates prototype (or `--neutral`) runs: adapter for both engines, two clean Lightbaker bakes for same-GPU determinism, optional warm-cache check, Cycles reference + second run, pass/decal analysis, matched world-space floor/wall grid pixel/colour/luminance metrics, companion-pass comparisons, raw decal dual-bake ratio comparison, runtime/RSS/asset sizes, validation checks and `report.json`. Requires `LIGHTBAKER_SRC`/`LIGHTBAKER_BIN` and passes `BLENDER_SYSTEM_PYTHON` from the environment when set. |
| [`lib.ts`](../../scripts/experiments/lightbaker-pipeline/lib.ts) | Shared `.lbscene`/`.lbake` decoding, standard bottom-up little/big-endian PFM I/O (in-memory buffers kept top-down), atlas/texture sampling, radiance reconstruction (`albedo/π·(sunIrr·NdotL·shadowSDF + indirect)`), Lightbaker AO strength inversion, outward point-cube geometry helper, chart rasterisation and metric helpers. |
| [`measure.py`](../../scripts/experiments/lightbaker-pipeline/measure.py) | Wrapper that logs a child command and reports wall time and peak child RSS (`ru_maxrss`). |
| [`test_export_neutral.py`](../../scripts/experiments/lightbaker-pipeline/test_export_neutral.py) | Blender-free check of explicit emission/principled shader parsing in `export-neutral.py` (unit test extracts `material_entry`). Focused vitest checks for winding, PFM endian/orientation, AO inversion and prototype fade coordinates live in `tests/unit/lightbaker-pipeline.test.ts`. |

The adapter also preserves production quirks rather than silently “fixing” them: `apply_rig()` writes
both `screen_laptop` and `screen_monitor` because they share the `screen` material, so both end at the
laptop strength (0.3 day / 1.5 night). The neutral extractor records what the scene actually evaluates to.
Emission-only materials are recorded with zero diffuse albedo and their shader emission radiance; the
production §4 numbers below were regenerated after this fix and after fixing point-cube winding.

## 2. Reproduce

Prerequisites / environment checks (all commands run from the repository root; large outputs go under
`experiments/artifacts/`, which is gitignored):

- Blender (5.3.1 used here) with **numpy available inside Blender**. On this host embedded Blender Python
  otherwise picks a uv shim and fails `No module named 'math'`, so point `BLENDER_SYSTEM_PYTHON` at the
  system Python prefix (same workaround as `scene/cache.py`); pass it explicitly via the environment, never a hardcoded host path.
- A Lightbaker checkout at the pinned revision, configured through `LIGHTBAKER_SRC` (binary
  `LIGHTBAKER_BIN` defaults to `$LIGHTBAKER_SRC/target/release/lightbaker`; set it explicitly if built
  elsewhere).
- Bun, Python 3, ImageMagick `magick`, and `oidnDenoise` on `PATH`.

```bash
# version/prerequisite checks
blender --version | head -1
BLENDER_SYSTEM_PYTHON="${BLENDER_SYSTEM_PYTHON:?set to system Python prefix}" \
  blender -b --factory-startup --python-expr \
  "import bpy, numpy; print(bpy.app.version_string, numpy.__version__)"
command -v bun python3 magick oidnDenoise
export LIGHTBAKER_SRC="${LIGHTBAKER_SRC:?path to pinned Lightbaker checkout}"
export LIGHTBAKER_BIN="${LIGHTBAKER_BIN:-$LIGHTBAKER_SRC/target/release/lightbaker}"
test -x "$LIGHTBAKER_BIN"
git -C "$LIGHTBAKER_SRC" rev-parse HEAD   # expected pinned 780b4d644c02aeb826255c7354a7cc7ac6ac1759
```

```bash
# 1. Production neutral contract from the untouched scene scripts
export BLENDER_SYSTEM_PYTHON="${BLENDER_SYSTEM_PYTHON:?set to system Python prefix}"
W=experiments/artifacts/lightbaker-pipeline/production
WORK_BLEND="${WORK_BLEND:-$(mktemp -d)}"
mkdir -p "$W" "$WORK_BLEND"
ALXNKO_SCENE_WORK="$WORK_BLEND" blender -b --factory-startup -P scene/build.py -- \
  --out "$WORK_BLEND/desk.blend"
blender -b --factory-startup \
  -P scripts/experiments/lightbaker-pipeline/export-neutral.py -- \
  --in "$WORK_BLEND/desk.blend" --out "$W/neutral.json"

# 2. Production Lightbaker day/night (includes area/point -> emissive conversion)
for rig in day night; do
  bun scripts/experiments/lightbaker-pipeline/adapter.ts lb \
    --neutral "$W/neutral.json" --rig "$rig" --out-dir "$W"
  python3 scripts/experiments/lightbaker-pipeline/measure.py "$W/$rig-run.log" -- \
    "$LIGHTBAKER_BIN" "$W/desk-$rig.lbscene" --out "$W/baked-$rig"
  bun scripts/experiments/lightbaker-pipeline/analyze-passes.ts \
    --neutral "$W/neutral.json" --rig "$rig" \
    --manifest "$W/lb-manifest-$rig.json" \
    --bake "$W/baked-$rig/desk-$rig.lbake" --out-dir "$W/passes-$rig" \
    --passes validity,sun-sdf,ao,indirect,sun-visibility
done

# 3. Full matched prototype comparison (Lightbaker determinism + Cycles reference + passes + decals + metrics)
bun scripts/experiments/lightbaker-pipeline/compare.ts \
  --work-dir experiments/artifacts/lightbaker-pipeline/prototype --warm-cache

# 4. Manual Cycles reference job (same neutral JSON; e.g. prototype day/full)
bun scripts/experiments/lightbaker-pipeline/adapter.ts cycles \
  --neutral experiments/artifacts/lightbaker-pipeline/prototype/neutral.json \
  --rig day --out-dir experiments/artifacts/lightbaker-pipeline/cycles-manual \
  --samples 64 --bounces 2 --resolution 512 --denoise on --device GPU \
  --passes diffuse,ao,color,pos,flag,nrm,indirect,direct
blender -b --factory-startup \
  -P scripts/experiments/lightbaker-pipeline/cycles-reference.py -- \
  --job experiments/artifacts/lightbaker-pipeline/cycles-manual/cycles-day.json

# focused checks
bunx vitest run tests/unit/lightbaker-pipeline.test.ts
python3 scripts/experiments/lightbaker-pipeline/test_export_neutral.py
```

`compare.ts` writes the machine-readable `report.json` under the work dir. It records `checks` in the
report: Lightbaker same-GPU byte determinism, stable GPU adapter string, finite error metrics, decal
chart identity, decal fade coordinates in glTF Y-up, emission-only material black albedo, and
companion-pass match. The script does not fail on known Cycles-GPU nondeterminism; it reports it
explicitly instead.

## 3. Matched prototype evidence

[`build-prototype.ts`] scene: 20 triangles total, 6 receiver triangles (floor + wall + decal) with
explicit UV0 atlas rects; under-rig caster box, emissive screen panel, native area light (60 W,
0.7×0.45 m), native point light (3 W). Lightbaker settings: `texelsPerMeter=160, tileSize=4,
chartAngleDeg=66, padding=2, atlasWidth=512, indirectDownscale=2, sunSamples=16, aoRays=64, aoStrength=0.6,
giRays=256, giBounces=2, giFilter=2`. Cycles settings: 512², 64 samples (including AO), 2 diffuse
bounces, OPTIX GPU, OIDN `RTLightmap` CUDA, same geometry/materials/emission, native area/point lights.

### Runtime, memory, determinism and asset sizes

| Measurement | Lightbaker full | Lightbaker room | Cycles full | Cycles room |
| --- | ---: | ---: | ---: | ---: |
| Clean run 1 / run 2 wall | 0.96 s / 0.46 s | 0.46 s / 0.46 s | 11.77 s / 10.27 s | 10.15 s / 12.25 s |
| Peak child RSS (run 1) | 353.6 MiB | 353.9 MiB | 1095.3 MiB | 1121.1 MiB |
| Warm-cache run (cold → warm) | 0.50 s → 0.26 s | 0.47 s → 0.27 s | n/a | n/a |
| Warm-cache hash matches clean | yes | yes | n/a | n/a |
| Clean-run determinism | byte-identical (`e7853411…`) | byte-identical (`50542562…`) | not byte-identical, max Δ 0.00345, MAE 6.17e-5 | not byte-identical, max Δ 0.00408, MAE 7.88e-5 |
| GPU/device | NVIDIA RTX 5050 (Vulkan) | same | OPTIX | OPTIX |
| Scene bytes | 3,712 | 3,716 | neutral JSON 14,036 B | same |
| Bake bytes | 195,045 | 179,803 | 512² float RGB PFM per pass (3,145,744 B each) | same |

Clean-run timings include cold GPU/shader startup noise; both runs of each variant are byte-identical.
Room is the rig-hidden variant used for decal ratio; both variants share atlas layout (charts identical).

### Matched radiance errors (32,768 grid pixels = 128×128 floor + 128×128 wall)

Lightbaker radiance: `albedo/π · (sunIrradiance · max(N·sunDir,0) · shadowFromSDF + indirect)` (no contact
AO applied to either side). Cycles reference: baked `DIFFUSE` direct+indirect PFM; because Cycles' bake
light pass excludes the receiver's own albedo (production composes `color × light`), the comparison
multiplies the Cycles light pass by the same albedo. Both are raw linear radiance before tone mapping.

| Metric | Aggregate floor+wall | Floor | Wall |
| --- | ---: | ---: | ---: |
| Pixels | 32,768 | 16,384 | 16,384 |
| MAE (linear RGB) | 0.052481 | 0.042325 | 0.062636 |
| RMSE | 0.109517 | 0.101492 | 0.116994 |
| Mean bias | −0.039767 | −0.024978 | −0.054556 |
| p95 abs error (luminance) | 0.335327 | 0.099975 | 0.371560 |
| Relative MAE / luminance rel. MAE | 0.050096 / 0.051731 | 0.040291 / 0.041570 | 0.059956 / 0.061950 |
| Luminance MAE / RMSE | 0.054194 / 0.112177 | 0.043669 / 0.103519 | 0.064719 / 0.120213 |
| Luminance correlation | 0.970857 | 0.965097 | 0.975454 |
| Chroma MAE | 0.018120 | 0.033788 | 0.002453 |

Error is predominantly negative bias (Lightbaker slightly dimmer), consistent with area/point light
conversion (emissive panel/cube vs native Cycles lights) plus SDF-reconstructed sun visibility and
different denoisers; point-cube faces are now all outward-wound, so the cube emits its full face area.
It is not a pixel-exact parity result. The test intentionally exercises both light conversions.

### Intermediate pass and companion-pass parity

Prototype pass stats (valid texels 229,427 / 411,648 = 55.73%; charts 3):
`sun-sdf` mean 0.8249, `sun-visibility` mean 0.8250, `ao` raw AO factor mean 0.9835 (BC5 green includes
`aoStrength=0.6`; companion pass reports `1 - (1 - lbAo)/0.6`), `indirect` luminance mean 3.785
(RGB mean `[3.889, 3.768, 3.653]`). Native Lightbaker chunks are limited to `sun-sdf`, `ao`, `indirect`,
`skyVisibility`, charts/triangleCharts/validity; `color/pos/nrm/flag` are companion rasterisations.

Sampled at the same surface points against Cycles passes:

| Pass | Lightbaker source | Cycles reference | MAE | RMSE | Bias | Correlation |
| --- | --- | --- | ---: | ---: | ---: | ---: |
| `color` | companion flat material albedo | baked `DIFFUSE COLOR` | 0 | 0 | 0 | 1 |
| `pos` | companion canonical encoded position | baked `EMIT` canonical encoded position | 3e-6 | 9e-6 | 0 | 1 |
| `nrm` | companion canonical face normal | baked `EMIT` canonical encoded normal | 0 | 0 | 0 | 1 |
| `flag` | companion `(1, room, group)` | baked `EMIT` attributes | 0 | 0 | 0 | 1 |
| `ao` | BC5 green inverted to raw AO factor | Cycles `AO` bake (reach 0.10, **64 samples** vs production `AO_SAMPLES=128`) | 0.0090 | 0.0405 | 0.0090 | 0.877 |

`color` is flat albedo only: production's procedural floor/wood, noise and edge-wear shaders are not
baked by Lightbaker. AO difference includes both Lightbaker's cosine-weighted occlusion model and the
sample-count difference (64 Cycles vs 128 production vs 64 Lightbaker AO rays).

### Shadow decal dual-bake (prototype)

`compare.ts` runs full and room variants and `analyze-passes.ts --decal`. The room variant disables
casting/bounce/emission of non-screen rig geometry, mirroring `scene/bake.py::hide_rig_from_rays`;
screens stay emitters. Both Lightbaker bakes have identical charts (`chartsIdentical: true`). Fade
`center`/`axes` are stored/consumed in glTF Y-up (`coordinateSystem: "gltf-y-up"`, center
`[-0.25, 0.95, 0.15]`, axes `[2.0, 1.3, 1.6]`). On 23,362 decal atlas texels: raw ratio mean 0.6496
(p05 0.0283, p50 0.9183, p95 0.9850), `eps=0.0867`, companion production-style sRGB decal texture max
darkening 0.6442 / mean 0.1418.

On a 9,216-pixel decal grid, compare the **raw** dual-bake ratio (mean full/room radiance or light,
without eps/blur/ramp/fade) against Cycles full/room ratio: means 0.6362 vs 0.6385, MAE 0.01206,
RMSE 0.05925, p95 0.01709, correlation 0.9680. This is labeled `kind: "raw-dual-bake-ratio"` and is
**not** the post-processed companion decal texture; Cycles has no post-processed decal reference. The
companion implements ratio, epsilon, mask box blur, border ramp and elliptic fade; it does **not**
implement production's `legcol` wall pass, wall `extend_down`, or multiple-decal wall-zone logic (see
gaps).

## 4. Production scene integration evidence

`export-neutral.py` on `scene/desk.blend`: 21 visible contract nodes (10 receivers = 8 baked nodes + 2
decal quads), 25,882 triangles, 66 materials, neutral JSON 2,981,791 B (SHA-256 `e20fac67…`). UV0 exists
only on `screen_laptop`, `screen_monitor`, `paddle_glyphs` in the pre-bake `.blend`; baked receivers rely
on production `bake.py` unwrap/weights (`uvw` ranges recorded, e.g. `desk_baked` 0.2–6.0 mean 1.33,
`static` 0.1–4.0 mean 0.92, `paddle_glyphs` 6.0). Day rig: sun irradiance `[4.2, 3.635, 3.172]` (disc
radius 0.6°), uniform sky `[0.318, 0.354, 0.394]`, `fill_day` area 2.2×1.4 m / 90 W; screens resolved to
`0.221,0.237,0.300` (shared material ends at laptop strength 0.3). Night rig: near-black sky, `street`
area 0.81×1.08 m / 15 W, `practical` point 0.5 W, screens `1.107,1.187,1.500`, LEDs 6× strength.
Emission-only materials now export `albedo [0,0,0]` with shader emission (e.g. `sky`, `screen`, LEDs).

This production evidence was **regenerated after the fixes**: emission-only black albedo, outward-wound
point cube (night), and glTF fade coordinates. Timing/RSS below were measured on these regenerated
scenes and bakes. It demonstrates export/adapter/bake execution and asset stats on production-derived
data; production parity/weighting remains unmeasured (prototype-only scope).

| Production Lightbaker result | Day | Night |
| --- | ---: | ---: |
| `.lbscene` bytes / SHA-256 | 944,756 / `ea5f8e5f…` | 945,540 / `d8622923…` |
| `.lbake` bytes / SHA-256 | 4,810,446 / `5a00e2b4…` | 7,420,325 / `91b02831…` |
| Wall time / peak RSS | 36.42 s / 2355.3 MiB | 36.67 s / 2396.6 MiB |
| Triangles / charts / atlas | 25,884 / 2,484 / 4096×3580 | 25,896 / 2,484 / 4096×3580 |
| Valid texels / coverage | 7,339,216 / 50.05% | 7,335,912 / 50.03% |
| Sun SDF mean / raw AO factor mean / indirect lum mean | 0.2185 / 0.9362 / 2.4008 | 0.3365 / 0.9349 / 0.1348 |
| Validity none/centre/offset/pushed/filled | 7,324,464 / 6,958,244 / 13,629 / 226,703 / 140,640 | 7,327,768 / 6,945,753 / 13,926 / 229,451 / 146,782 |

Production warnings from the Lightbaker log: 1 chart without a texel, 116 charts all inside solids,
`vent` 36% of 4,816 texels inside solids (hidden/overlapping geometry) — geometry cleanup remains a
prerequisite. Raw `.lbake` sizes (4.81/7.42 MB) are not comparable to the committed display WebP atlases
(day 2048 163,362 B, night 2048 356,824 B); there is no `.lbake`→WebP compositor in this spike.
The production `room` variant scene builds too, but only the prototype ran the full decal dual-bake
metrics.

## 5. Exact limitations and reproduction notes

Read from Lightbaker `780b4d64` source (paths relative to `LIGHTBAKER_SRC`):

1. **Weighted UVs / UV0 are impossible in `0.1.0`.** `crates/lightbaker/src/scene.rs` deserialises
   `SceneHeader` with `#[serde(deny_unknown_fields)]`; materials/meshes have no UV fields, and
   `.lbscene` mesh payload is only f32 xyz triangle soup (`Scene::read`). `crates/lightbaker/src/layout.rs`
   builds charts from triangle adjacency, face-normal `chartAngleDeg`, world-space `texelsPerMeter` and
   `padding`. `manifest.uvLimits` records this loss; reproduction is any `.lbscene` round-trip (no UV0 or
   `uvw` reaches the baker). Splitting by material improved material fidelity but cannot preserve
   production's fixed islands/weights.
2. **No native area or point lights.** The scene format has only `sun`, `sky`, and optional downward
   strip `lamps` (see `docs/FORMAT.md`; `scene.rs` has no area/point structs). The adapter's emissive
   area quad/cube conversion works and is measured above, but an emissive panel itself casts shadows and
   is subject to Lightbaker's `insideShare`/inside-solid heuristic when close to walls; Cycles native
   lights do not occlude. The prototype initially placed the screen 5 cm from the wall and Lightbaker
   flagged the wall behind it inside-solid; moving the screen to 0.45 m fixed the artifact. Production
   rig parity needs art-direction or emitters/lamps decisions.
3. **No native intermediate passes.** `.lbake` chunks are `direct` (BC5: SDF red, AO green), `indirect`
   (RGB9E5), `charts`, `triangleCharts`, `validity`, `skyVisibility`, optional `volume`/`lamps`
   (`output.rs`, `js/src/bake.ts`). Lightbaker does not bake `color`, `pos`, `flag` or `nrm`; companion
   rasterisation supplies them from scene geometry at prototype parity, but lacks procedural materials
   and does not write a runtime glTF/atlas. Also no native fade/neutral-tonemap/sRGB/dither composite.
   Lightbaker's AO chunk stores `(1 - aoStrength * occ)^aoContrast` (default 0.6); `analyze-passes.ts`
   inverts it to a raw AO factor for comparison, and the Cycles reference records its own AO sample count
   (64 in the prototype comparison vs production 128).
4. **No native shadow decals.** Dual-bake companion works for a floor decal on the prototype. Production
   decals still need: the third `wall` light pass excluding `legcol` (`scene/bake.py::decal_values`), wall
   `extend_down`, multi-decal group handling/wall-zone selection, radial fan-blade averaging, and final
   atlas packing. The raw dual-bake ratio metric is explicitly not the post-processed companion texture
   and has no Cycles decal reference. Lightbaker's layout/cache behavior across full/room was verified
   identical on the prototype (`chartsIdentical: true`) but not production `room` (not baked here).
5. **No OIDN / equivalent denoiser.** `bake.giFilter` is a CPU spatial filter over the half-resolution
   indirect atlas (`filter.rs::smooth`) only; direct/AO are not denoised. Cycles production path uses
   external `oidnDenoise -f RTLightmap` on all light passes. The comparison uses `giFilter=2` vs OIDN
   `RTLightmap` (plus 64 Cycles samples; AO uses 64 samples) and cannot separate denoiser error from
   transport differences.
6. **Material model.** `.lbscene` materials are flat per-mesh `albedo`, `emission`, `receives`, `casts`,
   `opacity`; no textures, PBR, vertex colours, procedural noise/edge wear, transparent window/wall
   sky or screen textures. Adapter splits production meshes by material slot; emission/backface behavior
   is front-only with opaque back hits (Cycles reference matches with opaque black back; production
   `hide_rig_from_rays` one-sided transparent screens cannot be expressed in the room variant).
   Emission-only source materials export `albedo [0,0,0]` rather than grey fallback.
7. **Format/runtime/CSP.** `.lbake` is raw KTX2 BC5 + RGB9E5, not the runtime's sRGB 8-bit WebP atlas;
   the existing `exp/ktx2` CSP/Trusted-Types and bundle-budget concerns remain. Experiment PFM I/O is
   standard bottom-up little/big-endian on disk (Cycles/Blender convention) with top-down in-memory
   buffers; no runtime change was made.
8. **Host/determinism policy.** Vulkan compute GPU required; no CPU/software test in this run. Lightbaker
   same-GPU byte determinism is confirmed; Cycles GPU is not byte-identical; CI needs a pinned GPU runner
   or pre-baked artifacts. `compare.ts` requires `LIGHTBAKER_SRC`/`LIGHTBAKER_BIN` and forwards
   `BLENDER_SYSTEM_PYTHON` from the environment; no host-specific paths are built into the scripts.

## 6. Recommended next steps

1. **Keep Cycles/Blender as production reference.** Land the neutral-scene export/adapter contract as the
   staging interface rather than changing `scene/bake.py` or `public/scene`.
2. **Build the offline `.lbake` → runtime atlas compositor** using the companion `color/pos/flag/nrm`
   passes + Lightbaker `direct/indirect`, with exposure, neutral tonemap, fade, dither, WebP/AVIF
   encoding, and a poster/atlas pixel-diff gate against committed Cycles masters.
3. **Finish production decal/visibility companions:** `legcol` wall pass, `extend_down`, multi-decal
   packing, radial blade average, room-hidden pass; run full/room on production geometry and validate
   decal channels and cache/reuse.
4. **Resolve layout/UV economics:** tuned per-scene chart layout plus either a converter to production
   UV0/WebP or a runtime chart-affine path; measure vertex-split/GLB budget and CSP impact.
5. **Close material/rig metadata gaps at the source:** emit albedo/emission/area/point/emitter visibility
   from the assembler/spec (including shared screen material semantics) instead of approximating from
   `base_hex`; keep procedural wear/albedo in a companion baker.
6. **Denoise/AO decision:** either accept `giFilter` quality only after poster-diff/noise metrics, or add
   a post-composite OIDN stage on the composed diffuse radiance; compare against production 512-sample
   OIDN passes and production 128-sample AO at multiple scenes.
7. **CI policy:** pin Lightbaker commit/binary and GPU adapter, keep same-GPU determinism checks in the
   validation script, and decide how GPU-less PRs consume pre-baked Lightbaker artifacts.
