# Lightbaker integration spike — adapters, passes, decals and Cycles parity — `exp/lightbaker-pipeline`

Branch `exp/lightbaker-pipeline` from `origin/main` `0c81af6`. Scope: build reproducible adapters between
the production scene definitions and Lightbaker / Cycles, exercise the previously identified integration
gaps (area lights, emission metadata, weighted UVs, denoising, shadow decals, intermediate passes), and
measure a matched prototype. No production asset, `public/scene`, `scene/*` or flag changes; Blender stays
the production reference.

Prior evidence read first (from branches `exp/light-bakers` and `exp/sculta-lightbaker`, not on `main`):
`docs/experiments/light-bakers.md` and `docs/experiments/sculta-lightbaker.md`.

Host: Linux, NVIDIA GeForce RTX 5050 Laptop GPU (8 GiB, driver 620.85.02, Vulkan 1.4.357), Blender 5.3.1
(Cycles/OPTIX + external `oidnDenoise`), Bun 1.4.5, ImageMagick 7. Lightbaker is the pinned experimental
checkout `780b4d644c02aeb826255c7354a7cc7ac6ac1759` (`0.1.0`, revision 18), built at
`/tmp/opencode/bakers-src/lightbaker/target/release/lightbaker`. No Lightbaker code or large outputs are
vendored/committed.

## TL;DR

- **The neutral-scene path works end to end on production-derived data.** `export-neutral.py` extracts
  geometry, per-face material/room/group/uvw metadata, emission and both rigs from `scene/build.py`'s
  `desk.blend`. The adapter converts the same contract to Lightbaker `.lbscene` and to a Cycles reference
  job. Production Lightbaker bakes: **day 52.4 s / 2406 MiB**, **night 50.8 s / 2348 MiB**, atlas
  `4096×3580`, 2,484 charts, 50.0% valid coverage, raw `.lbake` 4.81 MB / 7.28 MB.
- **Matched prototype parity is close but not equal.** Day prototype at matched inputs/settings (32,768
  world-space grid pixels on floor+wall): linear RGB **MAE 0.0559, RMSE 0.1111, bias −0.0449, relative
  MAE 5.34%, luminance MAE 0.0577, luminance p95 0.3378, correlation 0.9710**. Differences come from
  Lightbaker's area/point-light conversion, SDF-derived sun shadow, and OIDN vs `giFilter` denoising.
- **Same-GPU determinism is confirmed for Lightbaker.** Two clean runs per prototype variant are
  byte-identical; warm-cache runs reuse all tiles and reproduce the same hashes. Cycles GPU runs are not
  byte-identical (max abs diff 0.0034–0.0041, MAE ~5–8e-5), consistent with production's known GPU
  1-LSB caveat.
- **Gaps handled as companion logic, not Lightbaker features:** intermediate `color/pos/nrm/flag` passes
  are rasterised by the adapter into Lightbaker's chart atlas; shadow decals use a dual-bake (full +
  room) ratio with production box blur/ramp/fade. Prototype companion passes match Cycles exactly
  (`color/nrm/flag` MAE 0, `pos` MAE 3e-6 float precision), AO differs slightly (MAE 0.0122, corr 0.877),
  decal ratio MAE 0.0121 (corr 0.968, means 0.636 vs 0.638).
- **Not a drop-in replacement.** Lightbaker 0.1.0 still has no UV input/weighted layout, no native
  area/point lights, no colour/position/flag/normal/decal outputs, no OIDN, no runtime atlas composite
  or WebP encoding. Production decal specifics (`legcol` wall denominator, wall `extend_down`, radial
  blade average) and procedural albedo/wear remain unimplemented in the companion path.

## 1. What was built

All experiment code is under [`scripts/experiments/lightbaker-pipeline/`](../../scripts/experiments/lightbaker-pipeline/):

| File | Role |
| --- | --- |
| [`export-neutral.py`](../../scripts/experiments/lightbaker-pipeline/export-neutral.py) | Blender extractor: opens `desk.blend`, walks visible contract meshes, converts world triangles to canonical glTF Y-up, records per-face material/room/group/`uvw` weights, UV0 presence, decal rect/ramp, material `base_hex` albedo, and both rigs resolved through `common.apply_rig()`: sun, uniform world, native area/point lights (position, normal, size, power, colour), and per-material emission radiance. Also records `bake.py` pass settings. |
| [`adapter.ts`](../../scripts/experiments/lightbaker-pipeline/adapter.ts) | `lb` subcommand writes `.lbscene` + `lb-manifest-<rig>[-room].json`: splits meshes by material, applies per-material albedo/emission, `casts:false` for moving parts (`fan_blades`, `cat_head`, `cat_tail`), `room` variant mirrors `hide_rig_from_rays`, converts sun/sky directly, converts **area lights to front-facing emissive quads** with radiance `power/(width·height·π)`, and converts **point lights to a small 6-face emissive cube** (or `--point-mode omit`) because `.lbscene` has only sun/sky/downward lamps. The manifest records UV/weighted-UV losses and scene hashes for downstream tools. `cycles` subcommand writes a reference job for `cycles-reference.py`. Layout/bake knobs are CLI/env-configurable (`--bounces`, `--gi-filter`, `--sun-samples`, `--ao-rays`, `--atlas-width`, `--texels-per-meter`, `--tile-size`, `--chart-angle`, `--padding`, etc.). |
| [`build-prototype.ts`](../../scripts/experiments/lightbaker-pipeline/build-prototype.ts) | Deterministic 34-triangle prototype neutral scene: floor, back wall, floor shadow-decal quad, under-rig caster box, emissive screen panel, native area light and native point light. No Blender needed to generate it. |
| [`cycles-reference.py`](../../scripts/experiments/lightbaker-pipeline/cycles-reference.py) | Blender/Cycles reference driven by the same neutral JSON: rebuilds canonical geometry in Blender Z-up, materials with flat albedo and one-sided emission (front emission, opaque black back to match Lightbaker's front-only emitter/back-hit stop), world, and **native** `SUN`/`AREA`/`POINT` lights with the production power/colour/size; bakes configurable passes (`diffuse`, `direct`, `indirect`, `ao`, `color`, `pos`, `flag`, `nrm`) into shared UV0, runs external `oidnDenoise -f RTLightmap` for light passes when denoising is on, and emits PFM + JSON. `pos`/`nrm` are converted to canonical glTF coordinates so they match the neutral contract. |
| [`analyze-passes.ts`](../../scripts/experiments/lightbaker-pipeline/analyze-passes.ts) | Decodes `.lbake` into native passes (`validity`, `sun-sdf`, `ao`, `indirect`, derived `sun-visibility`) and **companion passes** (`color`, `pos` production-encoded, `nrm`, `flag` coverage/room/group) rasterised from geometry into Lightbaker's chart atlas. With `--decal --room-bake ...` it computes the production-style decal ratio (eps = 3% median room light, 3-texel mask box blur, border ramp, elliptic fade, `srgb(pow(1-dark, 1/2.2))`) on decal charts. |
| [`compare.ts`](../../scripts/experiments/lightbaker-pipeline/compare.ts) | Orchestrates prototype (or `--neutral`) runs: adapter for both engines, two clean Lightbaker bakes for same-GPU determinism, optional warm-cache check, Cycles reference + second run, pass/decal analysis, matched world-space floor/wall grid pixel/colour/luminance metrics, companion-pass comparisons, decal-ratio comparison, runtime/RSS/asset sizes, validation checks and `report.json`. |
| [`lib.ts`](../../scripts/experiments/lightbaker-pipeline/lib.ts) | Shared `.lbscene`/`.lbake` decoding, PFM I/O, atlas/texture sampling, radiance reconstruction (`albedo/π·(sunIrr·NdotL·shadowSDF + indirect)`), chart rasterisation and metric helpers. |
| [`measure.py`](../../scripts/experiments/lightbaker-pipeline/measure.py) | Wrapper that logs a child command and reports wall time and peak child RSS (`ru_maxrss`). |

The adapter also preserves production quirks rather than silently “fixing” them: `apply_rig()` writes
both `screen_laptop` and `screen_monitor` because they share the `screen` material, so both end at the
laptop strength (0.3 day / 1.5 night). The neutral extractor records what the scene actually evaluates to.

## 2. Reproduce

Prerequisites: `BLENDER_SYSTEM_PYTHON=/usr` on this host (embedded Blender Python otherwise picks a uv
shim and fails `No module named 'math'`; this is the same workaround as `scene/cache.py`), a Lightbaker
checkout at `LIGHTBAKER_SRC` (default `/tmp/opencode/bakers-src/lightbaker`, revision 18 binary at
`target/release/lightbaker`), Bun, Python 3, ImageMagick `magick`, and `oidnDenoise` on `PATH`. Commands
below run from the repository root. Large outputs go under `experiments/artifacts/` (gitignored).

```bash
# 1. Production neutral contract from the untouched scene scripts
W=experiments/artifacts/lightbaker-pipeline/production
mkdir -p "$W" /tmp/opencode/lb-pipeline/blend
ALXNKO_SCENE_WORK=/tmp/opencode/lb-pipeline/blend BLENDER_SYSTEM_PYTHON=/usr \
  blender -b --factory-startup -P scene/build.py -- --out /tmp/opencode/lb-pipeline/blend/desk.blend
BLENDER_SYSTEM_PYTHON=/usr blender -b --factory-startup \
  -P scripts/experiments/lightbaker-pipeline/export-neutral.py -- \
  --in /tmp/opencode/lb-pipeline/blend/desk.blend --out "$W/neutral.json"

# 2. Production Lightbaker day/night (includes area/point -> emissive conversion)
for rig in day night; do
  bun scripts/experiments/lightbaker-pipeline/adapter.ts lb \
    --neutral "$W/neutral.json" --rig "$rig" --out-dir "$W"
  python3 scripts/experiments/lightbaker-pipeline/measure.py "$W/$rig-run.log" -- \
    "${LIGHTBAKER_SRC:-/tmp/opencode/bakers-src/lightbaker}/target/release/lightbaker" \
    "$W/desk-$rig.lbscene" --out "$W/baked-$rig"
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
BLENDER_SYSTEM_PYTHON=/usr blender -b --factory-startup \
  -P scripts/experiments/lightbaker-pipeline/cycles-reference.py -- \
  --job experiments/artifacts/lightbaker-pipeline/cycles-manual/cycles-day.json
```

`compare.ts` writes the machine-readable `report.json` under the work dir. It records `checks` in the
report: Lightbaker same-GPU byte determinism, stable GPU adapter string, finite error metrics, decal
chart identity and companion-pass match. The script does not fail on known Cycles-GPU nondeterminism;
it reports it explicitly instead.

## 3. Matched prototype evidence

[`build-prototype.ts`] scene: 20 triangles total, 6 receiver triangles (floor + wall + decal) with
explicit UV0 atlas rects; under-rig caster box, emissive screen panel, native area light (60 W,
0.7×0.45 m), native point light (3 W). Lightbaker settings: `texelsPerMeter=160, tileSize=4,
chartAngleDeg=66, padding=2, atlasWidth=512, indirectDownscale=2, sunSamples=16, aoRays=64,
giRays=256, giBounces=2, giFilter=2`. Cycles settings: 512², 64 samples, 2 diffuse bounces, OPTIX GPU,
OIDN `RTLightmap` CUDA, same geometry/materials/emission, native area/point lights.

### Runtime, memory, determinism and asset sizes

| Measurement | Lightbaker full | Lightbaker room | Cycles full | Cycles room |
| --- | ---: | ---: | ---: | ---: |
| Clean run 1 / run 2 wall | 7.96 s* / 0.58 s | 0.52 s / 0.54 s | 22.35 s / 15.45 s | 16.62 s / 31.30 s |
| Peak child RSS (run 1) | 350.4 MiB | 351.8 MiB | 1058.6 MiB | 1071.3 MiB |
| Warm-cache run (cold → warm) | 0.61 s → 0.35 s | 0.85 s → 0.35 s | n/a | n/a |
| Warm-cache hash matches clean | yes | yes | n/a | n/a |
| Clean-run determinism | byte-identical (`0cd67fdd…`) | byte-identical (`9fb74799…`) | not byte-identical, max Δ 0.00344, MAE 5.2e-5 | not byte-identical, max Δ 0.00408, MAE 7.8e-5 |
| GPU/device | NVIDIA RTX 5050 (Vulkan) | same | OPTIX | OPTIX |
| Scene bytes | 3,712 | 3,716 | neutral JSON 13,998 B | same |
| Bake bytes | 194,637 | 179,219 | 512² float RGB PFM per pass (3,145,744 B each) | same |

\*Run 1 on the loaded host included cold GPU/shader startup and exceeded a second on this repeat; earlier
identical runs were 0.6–2.5 s. The meaningful clean result is run 2 (~0.5–0.6 s). Room is the rig-hidden
variant used for decal ratio; both variants share atlas layout (charts identical).

### Matched radiance errors (32,768 grid pixels = 128×128 floor + 128×128 wall)

Lightbaker radiance: `albedo/π · (sunIrradiance · max(N·sunDir,0) · shadowFromSDF + indirect)` (no contact
AO applied to either side). Cycles reference: baked `DIFFUSE` direct+indirect PFM; because Cycles' bake
light pass excludes the receiver's own albedo (production composes `color × light`), the comparison
multiplies the Cycles light pass by the same albedo. Both are raw linear radiance before tone mapping.

| Metric | Aggregate floor+wall | Floor | Wall |
| --- | ---: | ---: | ---: |
| Pixels | 32,768 | 16,384 | 16,384 |
| MAE (linear RGB) | 0.055893 | 0.047262 | 0.064523 |
| RMSE | 0.111069 | 0.103181 | 0.118432 |
| Mean bias | −0.044944 | −0.032476 | −0.057412 |
| p95 abs error (luminance) | 0.337751 | 0.107077 | 0.375104 |
| Relative MAE / luminance rel. MAE | 0.053353 / 0.055102 | 0.04499 / 0.046426 | 0.061762 / 0.063826 |
| Luminance MAE / RMSE | 0.057725 / 0.113750 | 0.04877 / 0.105218 | 0.066679 / 0.121686 |
| Luminance correlation | 0.971042 | 0.965208 | 0.975409 |
| Chroma MAE | 0.018287 | 0.033965 | 0.002609 |

Error is predominantly negative bias (Lightbaker slightly dimmer), consistent with area/point light
conversion (emissive panel/cube vs native Cycles lights) plus SDF-reconstructed sun visibility and
different denoisers; it is not a pixel-exact parity result. The test intentionally exercises both light
conversions.

### Intermediate pass and companion-pass parity

Prototype pass stats (valid texels 229,427 / 411,648 = 55.73%; charts 3):
`sun-sdf` mean 0.8249, `sun-visibility` mean 0.8250, `ao` mean 0.9901, `indirect` luminance mean 3.754
(RGB mean `[3.853, 3.737, 3.628]`). Native Lightbaker chunks are limited to `sun-sdf`, `ao`, `indirect`,
`skyVisibility`, charts/triangleCharts/validity; `color/pos/nrm/flag` are companion rasterisations.

Sampled at the same surface points against Cycles passes:

| Pass | Lightbaker source | Cycles reference | MAE | RMSE | Bias | Correlation |
| --- | --- | --- | ---: | ---: | ---: | ---: |
| `color` | companion flat material albedo | baked `DIFFUSE COLOR` | 0 | 0 | 0 | 1 |
| `pos` | companion canonical encoded position | baked `EMIT` canonical encoded position | 3e-6 | 9e-6 | 0 | 1 |
| `nrm` | companion canonical face normal | baked `EMIT` canonical encoded normal | 0 | 0 | 0 | 1 |
| `flag` | companion `(1, room, group)` | baked `EMIT` attributes | 0 | 0 | 0 | 1 |
| `ao` | BC5 green channel | Cycles `AO` bake (reach 0.10) | 0.0122 | 0.0520 | 0.0122 | 0.877 |

`color` is flat albedo only: production's procedural floor/wood, noise and edge-wear shaders are not
baked by Lightbaker.

### Shadow decal dual-bake (prototype)

`compare.ts` runs full and room variants and `analyze-passes.ts --decal`. The room variant disables
casting/bounce/emission of non-screen rig geometry, mirroring `scene/bake.py::hide_rig_from_rays`; screens
stay emitters. Both Lightbaker bakes have identical charts (`chartsIdentical: true`). On 23,362 decal
atlas texels: raw ratio mean 0.6495 (p05 0.0282, p50 0.9178, p95 0.9848), `eps=0.08617`, companion
production-style sRGB decal texture max darkening 0.234 / mean 0.0251. On a 9,216-pixel decal grid compared
with Cycles full/room ratio: means 0.6362 vs 0.6385, MAE 0.01209, RMSE 0.0592, p95 0.0172, correlation
0.9680. The companion implements ratio, epsilon, mask box blur, border ramp and elliptic fade; it does
**not** implement production's `legcol` wall pass, wall `extend_down`, or multiple-decal wall-zone logic
(see gaps).

## 4. Production scene integration evidence

`export-neutral.py` on `scene/desk.blend`: 21 visible contract nodes (10 receivers = 8 baked nodes + 2
decal quads), 25,882 triangles, 66 materials, neutral JSON 2,980,138 B (SHA-256 `d10b3c38…`). UV0 exists
only on `screen_laptop`, `screen_monitor`, `paddle_glyphs` in the pre-bake `.blend`; baked receivers rely
on production `bake.py` unwrap/weights (`uvw` ranges recorded, e.g. `desk_baked` 0.2–6.0 mean 1.33,
`static` 0.1–4.0 mean 0.92, `paddle_glyphs` 6.0). Day rig: sun irradiance `[4.2, 3.635, 3.172]` (disc radius 0.6°), uniform sky
`[0.318, 0.354, 0.394]`, `fill_day` area 2.2×1.4 m / 90 W; screens resolved to
`0.221,0.237,0.300` (shared material ends at laptop strength 0.3). Night rig: near-black sky, `street`
area 0.81×1.08 m / 15 W, `practical` point 0.5 W, screens `1.107,1.187,1.500`, LEDs 6× strength.

| Production Lightbaker result | Day | Night |
| --- | ---: | ---: |
| `.lbscene` bytes / SHA-256 | 944,840 / `3e59ae78…` | 945,624 / `5de999a0…` |
| `.lbake` bytes / SHA-256 | 4,810,446 / `82f7ef86…` | 7,282,109 / `910e3335…` |
| Wall time / peak RSS | 52.44 s / 2406.4 MiB | 50.83 s / 2348.2 MiB |
| Triangles / charts / atlas | 25,884 / 2,484 / 4096×3580 | 25,896 / 2,484 / 4096×3580 |
| Valid texels / coverage | 7,339,216 / 50.05% | 7,335,912 / 50.03% |
| Sun SDF mean / AO mean / indirect lum mean | 0.2185 / 0.9617 / 2.4008 | 0.3365 / 0.9610 / 0.1335 |
| Validity none/centre/offset/pushed/filled | 7,324,464 / 6,958,244 / 13,629 / 226,703 / 140,640 | 7,327,768 / 6,945,753 / 13,926 / 229,451 / 146,782 |

Production warnings from the Lightbaker log: 1 chart without a texel, 116 charts all inside solids,
`vent` 36% of 4,816 texels inside solids (hidden/overlapping geometry) — geometry cleanup remains a
prerequisite. Raw `.lbake` sizes (4.81/7.28 MB) are not comparable to the committed display WebP atlases
(day 2048 163,362 B, night 2048 356,824 B); there is no `.lbake`→WebP compositor in this spike.
The production `room` variant scene builds too, but only the prototype ran the full decal dual-bake metrics.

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
4. **No native shadow decals.** Dual-bake companion works for a floor decal on the prototype. Production
   decals still need: the third `wall` light pass excluding `legcol` (`scene/bake.py::decal_values`), wall
   `extend_down`, multi-decal group handling/wall-zone selection, radial fan-blade averaging, and final
   atlas packing. Lightbaker's layout/cache behavior across full/room was verified identical on the
   prototype (`chartsIdentical: true`) but not production `room` (not baked here).
5. **No OIDN / equivalent denoiser.** `bake.giFilter` is a CPU spatial filter over the half-resolution
   indirect atlas (`filter.rs::smooth`) only; direct/AO are not denoised. Cycles production path uses
   external `oidnDenoise -f RTLightmap` on all light passes. The comparison uses `giFilter=2` vs OIDN
   `RTLightmap` (plus 64 Cycles samples) and cannot separate denoiser error from transport differences.
6. **Material model.** `.lbscene` materials are flat per-mesh `albedo`, `emission`, `receives`, `casts`,
   `opacity`; no textures, PBR, vertex colours, procedural noise/edge wear, transparent window/wall
   sky or screen textures. Adapter splits production meshes by material slot; emission/backface behavior
   is front-only with opaque back hits (Cycles reference matches with opaque black back; production
   `hide_rig_from_rays` one-sided transparent screens cannot be expressed in the room variant).
7. **Format/runtime/CSP.** `.lbake` is raw KTX2 BC5 + RGB9E5, not the runtime's sRGB 8-bit WebP atlas;
   the existing `exp/ktx2` CSP/Trusted-Types and bundle-budget concerns remain. No runtime change was
   made.
8. **Host/determinism policy.** Vulkan compute GPU required; no CPU/software test in this run. Lightbaker
   same-GPU byte determinism is confirmed; Cycles GPU is not byte-identical; CI needs a pinned GPU runner
   or pre-baked artifacts.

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
6. **Denoise decision:** either accept `giFilter` quality only after poster-diff/noise metrics, or add a
   post-composite OIDN stage on the composed diffuse radiance; compare against production 512-sample
   OIDN passes at multiple scenes.
7. **CI policy:** pin Lightbaker commit/binary and GPU adapter, keep same-GPU determinism checks in the
   validation script, and decide how GPU-less PRs consume pre-baked Lightbaker artifacts.
