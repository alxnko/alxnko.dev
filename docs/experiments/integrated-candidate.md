# Integrated Blender-free candidate pipeline — `exp/integrated-candidate`

Branch `exp/integrated-candidate` from `origin/main` `385c08a` (smooth cat redesign + Sculta
parity + Lightbaker AO patch + offline compositor). Scope: assemble the existing isolated
experiments into one reproducible Blender-free candidate and measure it against the committed
production Cycles assets. Production `public/scene/*`, `scene/*` production defaults, and
`src/` runtime code are untouched; no runtime dependency was added and no production cutover is
claimed. Large outputs live only under the gitignored
`experiments/artifacts/integrated-candidate/` directory.

## TL;DR

- **One command builds the candidate without Blender.** Canonical
  `scene/sculta/desk.sculta` -> per-part Sculta LSCM unwrap -> weighted UV atlas pack ->
  contract assembly + runtime GLB optimization -> neutral scene contract -> patched Lightbaker
  bakes (`full`, `room`, `wall` × day/night, AO surface semantics) -> offline compositor
  (procedural albedo layers, AO, decals, radial fan-blade average, neutral tone map, fade,
  dilation, WebP) -> Three.js/Playwright posters -> isolated hashed runtime tree + manifest ->
  validation/comparison. Every validation check passes.
- **Runtime outputs fit every production budget** (`public/scene` budgets copied by
  `finalize.py`): candidate GLB **248,220 B** (`desk.84206140.glb`, 25,058 tris, 33,330
  verts, 0.9821× production bytes), atlases **day 47,180 B / 18,376 B**, **night 75,744 B /
  26,190 B** (2048/1024 WebP), posters 70,170 / 40,325 B day AVIF and 61,655 / 29,533 B night
  AVIF, OG 380,128 B.
- **Poster comparison against committed production posters** (1600×1000 WebP, stride-4
  subsample 100,000 pixels): day **MAE 0.05903, RMSE 0.117692, lum MAE 0.060535, corr
  0.9409**; night **MAE 0.035555, RMSE 0.095628, lum MAE 0.03649, corr 0.8588**. This is a
  visual approximation, not pixel parity; differences are dominated by the simplified runtime
  screen/overlay rendering in posters, approximate procedural materials, cat geometry and
  remaining AO/lighting differences.
- **Still experimental and not a cutover**: Lightbaker 0.1.0 still ignores UV0/weighted UVs, so
  the runtime atlas layout is independent of Lightbaker's chart atlas (mapped per pixel through
  world geometry); the UV unwrap is per-part LSCM (not production seam-smart unwrap); the GLB
  uses **9-bit** UV quantisation instead of production 10-bit to fit the 250 KiB budget with
  LSCM vertex seams; procedural materials are approximations; poster screens/overlays are
  simplified; no Cycles reference rebake was run in this slice.

## 1. What is wired together

| Stage | Script / input | Output |
| --- | --- | --- |
| Canonical geometry | `scene/sculta/desk.sculta` (read-only) + `scene/assembly/desk.spec.json` | work program `desk-unwrap.sculta` with `unwrap(angle=45, margin=0.01)` appended per part |
| Strict Sculta export | `sculta eval --strict --scene --json` | `work/desk-uv-raw.glb` (2.1 MB), per-part LSCM UV0, `work/sculta-eval-summary.json` |
| Weighted UV atlas | [`unwrap-pack.ts`](../../scripts/experiments/integrated-pipeline/unwrap-pack.ts) (+ `scene/assembly/visual-metadata.ts` weights/packer) | `work/desk-weighted-uv-raw.glb`, `work/uv-pack-report.json`; 259 source parts + 2 decal quads packed into 4096² |
| Contract assembly | [`assemble.ts`](../../scene/assembly/assemble.ts) (`--raw-out` plus optional `extras.atlas_uv_rect` for generated decal quads; work-spec-only) | raw contract GLB, `work/assembly/assembly-report.json` |
| Runtime optimization | [`optimize-candidate.ts`](../../scripts/experiments/integrated-pipeline/optimize-candidate.ts) (same meshopt/quantise path as `scene/optimize.ts`, 9-bit UV) | `work/optimized/desk.glb` (248,220 B) + `glb-stats.json` |
| Neutral contract | [`export-neutral-sculta.ts`](../../scripts/experiments/integrated-pipeline/export-neutral-sculta.ts) + committed [`lighting-reference.json`](../../scripts/experiments/integrated-pipeline/lighting-reference.json) | `work/neutral.json` (21 nodes, 10 receivers, 23,908 tris, 70 materials; per-face array contract, static room 0/0.5/1 distribution and lower-only legcol; production rigs/flat material reference) |
| Lightbaker bakes | [`adapter.ts`](../../scripts/experiments/lightbaker-pipeline/adapter.ts) + patched binary from [`setup-lightbaker.sh`](../../scripts/experiments/integrated-pipeline/setup-lightbaker.sh) + [`ao-semantics.patch`](../../scripts/experiments/lightbaker-pipeline/patches/ao-semantics.patch) | `work/lb/desk-{day,night}{,-room,-wall}.lbscene` + `baked-*/*.lbake`, manifests, measure logs |
| Companion passes / decals | [`analyze-passes.ts`](../../scripts/experiments/lightbaker-pipeline/analyze-passes.ts) | `work/passes-{day,night}/passes.json`, `decal-srgb.pfm`, `decal-mask.ppm` |
| Offline compositor | [`composite-atlas.ts`](../../scripts/experiments/lightbaker-pipeline/composite-atlas.ts) with `--procedural on --radial on --atlas-compare off` | `work/composite/atlas-{day,night}-{2048,1024}.webp` + PPM/PNG masters, `compositor-report.json` |
| Posters | [`render-posters.ts`](../../scripts/experiments/integrated-pipeline/render-posters.ts) (Three.js + Playwright Chromium SwiftShader, unlit atlas materials) | `work/posters/poster-{day,night}[-portrait].png` |
| Package isolated runtime | [`package-candidate.ts`](../../scripts/experiments/integrated-pipeline/package-candidate.ts) | `runtime/scene/*`, `runtime/og.png`, hashed names + `manifest.json` (`desk.84206140`) |
| Validation / comparison | [`validate-candidate.ts`](../../scripts/experiments/integrated-pipeline/validate-candidate.ts) | `work/validation-report.json`, `work/pipeline-report.json` |

The runner is [`run.ts`](../../scripts/experiments/integrated-pipeline/run.ts). It writes only
under `experiments/artifacts/integrated-candidate/` and enforces path containment for both
`--work-dir` and `--runtime-dir` before creating or clearing anything. It does not edit `public/scene`, `public/og.png`, `src/`,
`scene/build.py`, `scene/bake.py`, `scene/finalize.py` or `scene/optimize.ts`.

## 2. Environment, pins and reproduction

Host used: Linux x86_64, NVIDIA GeForce RTX 5050 Laptop GPU (8 GiB, Vulkan), no Blender run in
this slice. Tool versions recorded by the runner:

- Bun `1.4.5`; Sculta `0.4.8-dev`; Python `3.14.10`; ImageMagick `7.1.2-38 Q16-HDRI`;
  `avifenc 1.4.2`; rustc/cargo `1.98.1`; Playwright Chromium via existing dev dependency.
- Lightbaker pinned revision `780b4d644c02aeb826255c7354a7cc7ac6ac1759` (upstream
  `jer-nc/lightbaker`, `0.1.0`). Experiment copy applies `ao-semantics.patch`
  (SHA-256 `8c666df16c7d5763799d71310ecb90024b74a42e1f1f622b157642488486b681`);
  patched release binary SHA-256
  `41ecd0ceefb6d4758f40fd1890e7e9f001a721142425a46be9cbdb7268bb5113`.
- `lighting-reference.json` SHA-256
  `4a538ef902e9d928998df41d3b6360da5cae7c1d882b68b6a458252601019a78` (extracted production
  day/night rigs, flat material definitions and bake pass settings from the preserved
  `export-neutral.py` output; geometry omitted).

```bash
# 1. Clone pinned upstream checkout into artifacts, patch a copy, build (bounded).
bash scripts/experiments/integrated-pipeline/setup-lightbaker.sh
# optional explicit env:
#   LIGHTBAKER_SRC=.../lightbaker-src LIGHTBAKER_BIN=.../lightbaker-patched/target/release/lightbaker \
#   ALXNKO_SCENE_WORK=/path/to/work-root bash scripts/experiments/integrated-pipeline/run.ts

# 2. Full end-to-end Blender-free candidate (~5.8 min on this host; recorded stages sum 349.6 s; 6 Lightbaker bakes).
bun scripts/experiments/integrated-pipeline/run.ts

# Reuse completed bakes / iterate compositor + posters + packaging (~35 s; guarded by bake/neutral/scene hashes):
bun scripts/experiments/integrated-pipeline/run.ts --skip-bake

# Outputs (all gitignored):
#   experiments/artifacts/integrated-candidate/runtime/scene/{desk.*.glb,atlas-*.webp,poster-*.{avif,webp},manifest.json}
#   experiments/artifacts/integrated-candidate/runtime/og.png
#   experiments/artifacts/integrated-candidate/work/{uv-pack-report,neutral,pipeline-report,validation-report}.json
#   experiments/artifacts/integrated-candidate/work/composite/*, work/posters/*, work/lb/*

# Focused checks:
bunx vitest run tests/unit/lightbaker-pipeline.test.ts tests/unit/integrated-pipeline.test.ts
bunx vitest run tests/unit
python3 scripts/experiments/lightbaker-pipeline/test_export_neutral.py
bun run lint
```

Poster packaging reads the production font set from `$ALXNKO_SCENE_WORK/fonts`
(default `/var/tmp/alxnko-scene/fonts`; faces `VT323-Regular.ttf` and
`JetBrainsMono-Regular.ttf` produced by the existing screens stage). Pass `--fonts` to
`package-candidate.ts` or set `ALXNKO_SCENE_WORK` if the fonts live elsewhere.

## 3. Measured candidate slice

### 3.1 UV atlas and runtime GLB

`unwrap-pack.ts` packs each Sculta source part's real per-part LSCM chart (from the strict
Sculta program) into a disjoint rect sized by surface area × production `build.py` `uvw`
weight, plus the two shadow-decal quads (`weight = 0.24`). It also strips UVs from non-atlas
parts so unused rings stay UV-free.

| UV pack report | Value |
| --- | ---: |
| Atlas | 4096 × 4096, margin 2 px |
| Packed parts + decals | 259 source parts + 2 decal quads |
| Atlas rect coverage / reported scale | 0.40066 / 277.23 px/√m² |
| Mapped triangles / vertices | 23,038 / 33,213 |
| Degenerate UV triangles / out-of-range corners | 5 / 0 |
| UV bounds | u 0.000488–0.999512, v 0.000488–0.528312 |
| Weighted density range (px/√(weighted m²)) | 277.257–471.405 (small-rect ceil rounding) |
| Status | experimental non-final UV0 atlas; LSCM per part, no cross-part seam welding/relaxation |

Assembly contract result: 10 source mapped targets, 16 generated nodes, 8 proxies, no missing
mesh/UVs/parts (`missingFromInput: []`, `missingAtlasUV: []`, `missingRuntimeUV: []`,
`missingMesh: []`); the runner fails on any non-empty list. Runtime GLB after the experimental
optimizer:

| GLB | Candidate | Production reference |
| --- | ---: | ---: |
| Bytes | 248,220 | 252,740 (`desk.457c905d.glb`) |
| Triangles (manifest) | 25,058 | 29,160 |
| Vertices | 33,330 | 29,186 |
| UV quantisation | 9-bit (experimental) | 10-bit |
| Extensions | `EXT_meshopt_compression`, `KHR_materials_unlit` | same |

Parity against production (intermediate assembled GLB with the same geometry; `parity.ts`
report): hierarchy, cameras, material bindings and all 26/26 node extras match (0 extra/missing/
mismatch issues); worst AABB delta is 3.8 mm on `cat_body` (source geometry, same as
`sculta-parity.md`); no attribute mismatches. The intermediate 10-bit-UV GLB is
256,988 B (over the 250 KiB budget by 988 B); the 9-bit experimental optimizer produces the
248,220 B candidate.

### 3.2 Lightbaker bakes (patched AO surface semantics)

Each bake uses production-scale experiment settings: `texelsPerMeter=352, tileSize=6,
chartAngleDeg=66, padding=2, atlasWidth=4096, sunSamples=16, aoRays=128, giRays=768, bounces=3,
giFilter=2`, adapter `--ao-lift 0.001 --ao-falloff 0 --ao-validity surface`. Each variant is one
clean run in this slice (prototype/repeat determinism was established in prior Lightbaker docs;
no repeat bake was run here). GPU: NVIDIA GeForce RTX 5050 Laptop GPU (Vulkan).

| Rig / variant | Wall s | Peak RSS MiB | Scene B | Bake B | Tris | Charts | Atlas | Charts no texel / inside solids |
| --- | ---: | ---: | ---: | ---: | ---: | ---: | --- | ---: |
| day / full | 60.88 | 3546.2 | 873,808 | 5,685,846 | 23,910 | 3,303 | 4096×7728 | 0 / 380 |
| day / room | 49.43 | 3799.1 | 874,532 | 4,853,591 | 23,910 | 3,303 | 4096×7728 | 0 / 42 |
| day / wall | 37.86 | 3719.5 | 872,512 | 4,721,974 | 23,854 | 3,287 | 4096×7732 | 0 / 43 |
| night / full | 62.92 | 3753.2 | 874,592 | 8,557,429 | 23,922 | 3,303 | 4096×7728 | 0 / 380 |
| night / room | 48.72 | 3495.7 | 875,312 | 7,797,144 | 23,922 | 3,303 | 4096×7728 | 0 / 42 |
| night / wall | 52.70 | 3615.8 | 873,296 | 7,671,165 | 23,866 | 3,287 | 4096×7732 | 0 / 43 |

Lightbaker warnings parsed from each bake log into the report: full has `vent: 37%` and
`key_tint: 35%` inside solids; room and wall have `vent: 37%` inside solids. Scene/bake SHA-256
prefixes: day full `76152fb1`/`897a0d27`, day room `528c7e9a`/`66a95cb2`, day wall
`7cc55c31`/`b90c3b2f`, night full `1b95045a`/`bd796545`, night room `f44f7222`/`0d76f501`,
night wall `011bf622`/`fb79ae1a`.

### 3.3 Compositor output

`composite-atlas.ts --size 2048 --dilate 48 --procedural on --radial on --atlas-compare off`
rasterises the candidate UV0 triangles, samples the patched Lightbaker full/room/wall bakes
through world-space geometry, applies flat + approximate procedural albedo, the stored AO
factor, production exposure/tone-map/fade, masked companion decals, radial fan-blade averaging
(246 covered fan blade texels per rig), and dilation scaled from the 4096 master width to the
raster size (`--dilate 48` at 4096 = 24 effective rings at 2048), then encodes WebP with the
production quality schedules.

| Metric | Day | Night |
| --- | ---: | ---: |
| Unique covered texels / coverage | 1,048,270 / 0.24993 | 1,048,270 / 0.24993 |
| Decal texels | 50,548 | 50,548 |
| Decal mask mismatches / valid zero texels | 0 / 0 | 0 / 0 |
| Invalid decal tap weight excluded / fallback texels | 242.322516 / 20 | same method |
| Radial-averaged fan texels | 246 | 246 |
| Covered luminance mean (p05 / p50 / p95) | 0.756418 (0.004488 / 0.909505 / 0.915849) | 0.100882 (0.003654 / 0.039499 / 0.682353) |
| Self-lossy 2048 MAE / PSNR | 0.00197 / 46.415 dB | 0.001591 / 50.803 dB |
| 2048 WebP bytes / quality | 47,180 / q82 | 75,744 / q99 |
| 1024 WebP bytes / quality | 18,376 / q78 | 26,190 / q95 |

All compositor checks pass (`coverageNonEmpty`, `rasterComplete`, `decalOverlayPresent`,
`decalMaskConsistent`, `decalIslandsNeverSampleInvalidZero`, `finiteLuminance`, `budget2048`,
`budget1024`, `selfLossyFinite`). Atlas pixel-index comparison against production is explicitly
skipped because the candidate uses its own weighted Sculta UV layout.

### 3.4 Runtime package and poster comparison

`package-candidate.ts` (which requires `--glb-stats`) wrote an isolated production-shaped tree
under `experiments/artifacts/integrated-candidate/runtime/` with hashed GLB/atlas/poster names
and `manifest.json` (`version: 84206140`). All 13 referenced files exist and match the SHA-256
hash in their names; budgets all pass; OG is 1200×630; manifest contains no host paths.
Validation also checks that manifest tris/verts match the GLB accessors (25,058 / 33,330) and
that `manifest.bake` records the actual Lightbaker settings (atlas width 4096, sun samples 16,
AO rays 128, GI rays 768, bounces 3, etc.).

| Output | Candidate | Production | Budget |
| --- | ---: | ---: | ---: |
| GLB | 248,220 B | 252,740 B | ≤ 250 KiB |
| Day atlas 2048 / 1024 | 47,180 / 18,376 B | 171,196 / 75,638 B | ≤ 450 / 120 KiB |
| Night atlas 2048 / 1024 | 75,744 / 26,190 B | 426,264 / 122,844 B | ≤ 450 / 120 KiB |
| Day poster 1600 AVIF / WebP | 70,170 / 70,752 B | 81,631 / 74,340 B | ≤ 90 KiB AVIF |
| Day poster 800 AVIF | 40,325 B | — | ≤ 45 KiB |
| Night poster 1600 AVIF / WebP | 61,655 / 58,520 B | 71,247 / 65,826 B | ≤ 90 KiB AVIF |
| Night poster 800 AVIF | 29,533 B | — | ≤ 45 KiB |
| OG PNG | 380,128 B | 679,504 B | 1200×630 |

Poster RGB error vs production committed posters (1600×1000 WebP decoded to RGB; stride-4
grid, 100,000 pixels; 0–1 display units):

| Poster | MAE | RMSE | Bias | p95 | Lum MAE | Lum corr | Chroma MAE |
| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| day | 0.05903 | 0.11769 | −0.01952 | 0.22517 | 0.06054 | 0.94093 | 0.18542 |
| night | 0.03556 | 0.09563 | −0.00869 | 0.12589 | 0.03649 | 0.85878 | 0.31033 |

Candidate atlases are much smaller than production (flat/approximate materials instead of
procedural edge wear/noise, and different UV layout); this is not visual parity evidence on its
own. Posters are rendered from the candidate atlas with unlit Three.js materials and simplified
runtime screens/overlays, so poster error mixes material/lighting differences with intentional
placeholder screen content.

## 4. Validation and checks run

- `bun scripts/experiments/integrated-pipeline/run.ts` (full and `--skip-bake`): all
  validation checks true (`filesExistHashed`, `budgetGlb`, `budgetAtlases`, `budgetPosters`,
  `og1200x630`, `manifestNoHostPaths`, `glbNodeContract`, `glbMeshopt`, `glbUnlit`,
  `glbDeskRigY`, `glbAtlasUvNodes`, `trisCap`, `manifestStatsMatchGlb`, `uvPackChecks`,
  `neutralGeometry`, `compositorChecks`, `compositorProcedural`, `productionComparisonPresent`,
  `noHostPathsInCommittedFiles`, `noPrivateKeyMaterial`).
- `bunx vitest run tests/unit/lightbaker-pipeline.test.ts tests/unit/integrated-pipeline.test.ts`:
  30 passed (includes weighted pack CLI disjoint-rect/UV-range/strip-unused-UV/missing-source
  tests, procedural helpers, neutral array/room/legcol contract, non-vacuous UV/compositor/
  assembly validation, packaging/bake settings and poster orientation/glow guards).
- `bunx vitest run tests/unit`: 37 files / 509 tests passed.
- `python3 scripts/experiments/lightbaker-pipeline/test_export_neutral.py`: ok.
- `bun run lint`: 0 errors, 0 warnings, 1 pre-existing hint in `src/term/lazy.ts:10`.
- `git diff --check`: clean.
- Not run / skipped: no Cycles/Blender reference rebake; no repeat Lightbaker determinism
  bakes; no repeat full `run.ts` bake after the final run; no production `npm run scene` / build
  cache cutover test; no visual review of portrait posters beyond generated files.

## 5. Limitations and remaining gaps

1. **Unwrap is real but not production seam-smart.** Sculta's per-part LSCM (`unwrap(angle=45,
   margin=0.01)`) gives valid non-overlapping UV charts, but no cross-part seam welding,
   optimal seam selection, texel-weight relaxation, or production `bake.py::unwrap` thin-island
   widening. Five degenerate UV triangles remain (validated as the exact expected count, not a
   tolerance range) and chart utilisation leaves 0.25 of atlas texels covered (vs rect
   allocation 0.40). The runtime atlas layout is separate from
   Lightbaker's internal chart layout; the compositor bridges them per texel via world-space
   barycentric lookup.
2. **Runtime GLB uses 9-bit UV quantisation.** Sculta geometry + LSCM seams inflate vertices to
   33,330 (1.14× production), so production's 10-bit UV quantisation exceeded the 250 KiB
   budget by 988 B (intermediate 256,988 B); 9-bit fits (248,220 B) but may shift UVs by up to 4 texels at 2048.
   Reducing seam-vertex splits is the right fix; 10-bit is a cutover gate.
3. **Lightbaker is not UV/material-parity complete.** 0.1.0 ignores UV0/weighted UVs and has
   no native area/point lights (converted to emissive quads/cubes), no colour/pos/normal/flag
   native passes (companion rasterisation), no OIDN, and geometry warnings
   (`0` charts without texels, `380` full / `42` room / `43` wall charts inside solids; full
   `vent` 37% and `key_tint` 35%, room/wall `vent` 37%). Sculta's closed thin slabs and merged
   source parts generate 3,303/3,287 charts and a 4096×7728/4096×7732 Lightbaker atlas vs
   production 2,484 charts / 4096×3580, consuming more bake memory (~3.5–4.0 GiB peak RSS). The AO surface patch is experiment-local (not upstreamed/pinned in production);
   residual covered-texel AO bias documented in `lightbaker-ao-fix.md` remains and was not
   re-measured here.
4. **Procedural material parity is approximate.** The compositor implements an approximate
   floor brick/wave-grain shader and wall/laminate/pad value-noise over flat production-neutral
   albedo; it does not implement Cycles edge wear/bevel cavity, exact Blender noise/colour
   management, `laminate_edge`, `shark` shader/vertex colour, or full material roughness.
   Lightbaker transport still differs from Cycles (emissive conversions, SDF sun visibility,
   no OIDN), and no Cycles reference bake was rerun for this candidate.
5. **Decals are companion approximations.** Floor uses room denominator, wall uses
   `legcol`-stripped wall denominator and `extend_down`; raw dual-bake ratio is computed without
   multiplying AO into the ratio (matching the existing companion path). There is no runtime
   post-processed decal texture packing; decal mask sentinels are handled safely.
6. **Posters are Three.js approximations, not Cycles.** Screens are placeholder canvas text,
   ring/glow/LED materials are simplified, window sky uses a canvas gradient with glTF v=0
   bottom orientation, and both keyboard backlights use the runtime flat edge-fade shader
   instead of sampling the atlas. Poster output does not reproduce production's exact runtime
   screen content or Cycles shading. Night poster correlation is lower (0.859) partly because
   screen/overlay content and dark gradients differ.
7. **Wall variant `legcol` subset differs.** Sculta's static `lower_*` steel columns contribute
   56 faces marked `legcol` (production neutral has 88; foot parts are not marked after the
   `lower_`-only mapping fix); the wall bake strips them, so the wall transport geometry is not
   identical face-for-face.
8. **Fonts and environment.** OG typography uses the existing production font cache under
   `ALXNKO_SCENE_WORK/fonts`; a fresh checkout must provide those fonts or pass `--fonts`.
   Sculta binary (`0.4.8-dev`) and Lightbaker build are host prerequisites; no binaries are
   committed.

## 6. Criteria before a production cutover

Do not switch `public/scene` or runtime loading to this pipeline until all are evidenced:

1. **UV/GLB gate:** real seam-optimised weighted unwrap with 0 degenerate UV triangles and
   density accounting; final GLB fits ≤ 250 KiB with production 10-bit UV quantisation and
   0 contract parity issues (including extras); no unused/overlapping UV rects.
2. **Lighting parity gate:** AO surface semantics patch upstreamed and pinned (or a documented
   production replacement); full day/night/full/room/wall Lightbaker-vs-Cycles parity rerun
   including 128-sample Cycles AO, covered/visible bias, determinism repeats and geometry
   warnings resolved/accepted; color/pos/normal/flag/pos/flag passes verified on the final
   geometry.
3. **Material/decal parity gate:** production procedural wear/noise/edge/laminate_edge/shaders,
   proper decal denominator/AO semantics and wall-zone/radial/atlas packing validated against
   a Cycles reference bake; accepted poster/atlas diff thresholds (proposed starting gate:
   day/night poster lum MAE ≤ 0.03 and corr ≥ 0.97, with review of screen/overlay differences).
4. **Runtime/asset gate:** poster renderer matches runtime screens/overlays (or posters are
   rendered from the real runtime), all size budgets pass at production quality schedules,
   `public/scene` unchanged during experiments, production `scene/run.sh` cache invalidation
   and rollback path tested, and the full `bun run scene` asset contract checks remain green.
5. **Operational gate:** pinned Lightbaker checkout/build reproducibility documented per host
   (no host paths committed), CI can reproduce without Blender or the decision records a
   temporary Blender fallback until `bake.py`/`render_posters.py` replacement is complete.
