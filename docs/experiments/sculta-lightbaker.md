# Sculta assembly + Lightbaker thin spike — `exp/sculta-lightbaker`

Branch `exp/sculta-lightbaker` from `origin/main` `0c81af6`. Scope: test the recommended hybrid
path — Sculta assembly GLB → Lightbaker day/night bake — on Linux headless, with no production
asset or `scene/run.sh` changes. Input is the assembled proof artifact from `exp/sculta-assembly`
`afcad68` (committed copy here: [`desk.409c149b.glb`](sculta-lightbaker/desk.409c149b.glb), SHA-256
`409c149b432cbef11ee397018d385f41878003fe41e90ef5ee0a8e1fc4d05928`, 51,484 B).

## TL;DR

- **The thin hybrid path runs end to end.** `export-lbscene.ts` turns the assembled GLB into
  Lightbaker `.lbscene` files; Lightbaker 0.1.0 (`780b4d64`, revision 18) bakes day/night on the
  RTX 5050 via Vulkan with no display. A clean pair took **3.4 s day + 3.6 s night, 7.21 s wall**;
  a warm-cache run took **1.28 s wall** for both rigs. Outputs were byte-identical across two
  clean runs and the warm-cache run (day `ade5defc…`, night `96a11833…`).
- **Those seconds are not a speedup over production.** The assembled proof has only **5,434**
  scene triangles / **5.285 m²** of receivers because `static` is just lower legs/feet (no room,
  floor, walls, window), versus the production Lightbaker reference at **25,526 triangles /
  48.84 m²**. Re-testing the production scenes on the same GPU/binary gave **47.2 s day + 41.3 s
  night, 89.3 s wall** (byte-identical to the earlier full run), not a 3.5 s bake.
- **Useful parts survive.** Lightbaker reproduces the contact-AO contract (same reach 0.10 m /
  strength 0.6 gives mean 0.910), SDF sun shadow edges, coloured emissive bounce and deterministic
  same-GPU output. `receives` / `casts` can express the animated-part no-cast rule per material.
- **It is not a replacement for `scene/bake.py`.** Missing room geometry, missing material/light
  metadata in the runtime GLB, no imported/weighted UVs (1,480 auto charts), no colour/pos/flag
  passes, no fade/tonemap/WebP composite, no shadow decals, no OIDN equivalent, and no CPU/software
  GPU path are hard blockers. KTX2 BC5 + RGB9E5 output also conflicts with the site's current
  WebP/TextureLoader + strict CSP/Trusted Types runtime path.
- **Recommendation:** keep the two experiments separate: continue geometry assembly in Sculta and
  keep Blender/Cycles as the production baker for now. Prototype Lightbaker only as a diffuse
  transport companion after geometry/room parity and material metadata exist, behind a poster
  parity gate. Next useful work is ~17–29 dev-days (~3.5–6 weeks), not a drop-in swap; see
  [Work estimate](#work-estimate).

## 1. Environment and host capability

- Host: Linux, NVIDIA GeForce RTX 5050 Laptop GPU, 8 GiB, driver `620.85.02`, Vulkan `1.4.357`;
  `vulkaninfo --summary` also lists AMD Radeon 760M RADV. wgpu selects
  `NVIDIA GeForce RTX 5050 Laptop GPU (Vulkan)`.
- Lightbaker checkout `/tmp/opencode/bakers-src/lightbaker` at
  `780b4d644c02aeb826255c7354a7cc7ac6ac1759`, MIT, `0.1.0`; prebuilt CLI
  `target/release/lightbaker` (SHA-256 `c582b9fd…`, 71.6 MB). Lightbaker's JS package
  (`js/src`) decodes `.lbake` outputs; no Lightbaker code is vendored in this repo.
- **No software/CPU fallback tested successfully.** `/usr/share/vulkan/icd.d` has only
  `nvidia_icd.json` and `radeon_icd.json`; no `libvulkan_lvp.so`/lavapipe ICD is installed.
  `WGPU_BACKEND=gl LIBGL_ALWAYS_SOFTWARE=1 lightbaker …` and an invalid `VK_ICD_FILENAMES` both fail
  with:

  ```text
  Error: no GPU device

  Caused by:
      Parent device is lost
  ```

  A CI runner without a working Vulkan adapter cannot bake. Same-GPU byte determinism is confirmed;
  cross-GPU/CPU determinism is not.

## 2. What the assembler gives Lightbaker

The proof GLB preserves the runtime contract (34 mesh nodes, 71 total nodes, 8 unlit role
materials, 2 cameras, no textures, no atlas `TEXCOORD_0` on the 10 atlas nodes). It does **not**
carry what `.lbscene` needs: linear albedo/emission per mesh, sun/sky, or material visibility.

[`export-lbscene.ts`](../../scripts/experiments/sculta-lightbaker/export-lbscene.ts) extracts the
8 baked physical receivers and 3 emitters, bakes world transforms into a triangle soup, and writes
`.lbscene` files using the same probe rig/albedos as `exp/light-bakers` so geometry is the main
difference from that run:

| Input group | Contract nodes | Triangles | Area | Notes |
| --- | --- | ---: | ---: | --- |
| Receivers | `static`, `desk_baked`, `kbd_accent`, `paddle_glyphs`, `fan_blades`, `cat_body`, `cat_head`, `cat_tail` | 4,760 | 5.2851 m² | all lack `TEXCOORD_0`; GLB has only role materials |
| Emitters | `screen_laptop`, `screen_monitor`, `ring` | 674 | 0.3562 m² | front-facing emission via material |
| **Lightbaker scene total** | 11 meshes | **5,434** | — | 1480 auto charts; 674 triangles unmapped (emitters) |

- `static` is only 48 triangles / 0.52 m² (the Sculta prototype has no room, floor, walls,
  window or server), versus the production desk's `static` room. `desk_baked` is 4,240 triangles /
  4.68 m². This is why bake time and bounce area are much smaller than production.
- **Material metadata is approximated in the exporter.** The GLB exposes only 8 role materials
  (`baked`, `screen`, `ring`, `hit`, `glow`, `led`, `shadow`, `sky`) with no physical colour.
  The spike hardcodes the same linear albedo table as `prepare-desk.ts` and approximate day/night
  emissions. A real integration must export albedo/emission/sun/sky per node/rig from the scene
  spec or authoring data.
- **Rig is a Lightbaker probe, not Blender parity.** It uses a sun + uniform blue sky for day and
  black sky + warm screen emission + green `ring` emission for night (the previous experiment's
  colored-emissive stress test). The live Blender rig uses Cycles sun + area fill + sky for day,
  and dim world + practical point + window/street area + screens/LEDs for night; `ring` is runtime
  glow, not a baked emitter. Lightbaker has no area/point lights in the scene format (only one
  sun and optional downward strip lamps), so Blender rig parity needs either emitters/lamps or a
  reduced-art-direction rig decision.
- **Moving parts no-cast is expressible.** `fan_blades`, `cat_head` and `cat_tail` use
  `receives: true, casts: false` to approximate `scene/bake.py::moving_no_cast()`; the exporter
  enables this. `ring` is included as an emitter for the colored-bounce test; `shadow_floor` and
  `shadow_wall` decal quads are omitted (they are not physical receivers).
- `.lbscene` is triangle soup with no hierarchy, normals, UVs or per-group visibility. Lightbaker
  derives flat charts and face normals itself.

## 3. Measured runs

Settings: `texelsPerMeter=352`, `tileSize=6`, `chartAngleDeg=66`, `padding=2`, `atlasWidth=4096`,
`indirectDownscale=2`, `giRays=768`, `giBounces=3`, `giReach=8`, `insideShare=0.25`, `giFilter=2`,
`sunSamples=16`, `aoRays=128`, `aoReach=0.10`, `aoStrength=0.6`, `aoFloor=0`, `aoContrast=1`,
`sdfRadius=3`. These match the prior `exp/light-bakers` full run.

| Run | Input | Day | Night | Wall (CLI, both scenes) | Notes |
| --- | --- | ---: | ---: | ---: | --- |
| Clean run 1 (cold) | assembly | 3.5 s | 3.9 s | 11.26 s | cold GPU/shader/process startup |
| Clean run 2 | assembly | 3.4 s | 3.6 s | **7.21 s** | no cache; representative clean wall |
| Clean, width 2048 | assembly (`ATLAS_WIDTH=2048`) | 3.6 s | 4.1 s | 7.93 s | atlas `2048×1184`, same valid texels |
| Cache cold | assembly | — | — | 8.04 s | writes tile cache |
| **Warm cache** | assembly | — | — | **1.28 s** | 0 of 4 tiles baked per rig; still writes full `.lbake` |
| Production re-test | production `desk-{day,night}.lbscene` | **47.2 s** | **41.3 s** | **89.3 s** | 25,526 tris, 48.84 m², 4096×3108; hashes match earlier full run |

Assembly clean-run output hashes and sizes (`baked/`):

| Rig | `.lbake` bytes | SHA-256 | Scene BLAKE3 |
| --- | ---: | --- | --- |
| day | 934,871 | `ade5defceee4b285ce171821bea0b96b9b5d4cf48e0c13791d46914ee926a233` | `b6a70cc4…` |
| night | 1,030,127 | `96a11833d72614a30258ec81ae04f239436e52b065a669b6007e0e53696a679a` | `bae1d0a0…` |

Two independent clean runs, plus the warm-cache run, produced byte-identical files. The production
re-test also reproduced the earlier `.lbake` bytes (`d02744a9…` day, `10dee311…` night), confirming
same-GPU determinism across runs; it took 47.2/41.3 s versus the earlier report's 58.8/58.6 s
under current host conditions.

CLI log for the representative assembly clean run (run 2):

```text
GPU: NVIDIA GeForce RTX 5050 Laptop GPU (Vulkan)
desk-day:
  5434 triangles, 1480 charts in 4 tiles, atlas 4096x764, BVH 3513 nodes (0.0 s)
  4 of 4 tiles to bake
  sun and occlusion: 695894 texels, 0.3 s
  charts baked: 1480, without a texel: 0, all inside solids: 108
  bounce 1: 178011 texels x 768 rays, 0.8 s
  bounce 2: 178011 texels x 768 rays, 0.8 s
  bounce 3: 178011 texels x 768 rays, 0.8 s
desk-night: (same geometry; 0.3 s sun/AO, 0.8/0.8/0.8 s bounces; 3.6 s total)
```

Output format: `direct` is zstd KTX2 BC5 (red = sun SDF, green = AO); `indirect` is zstd KTX2
RGB9E5 at half resolution; `charts`/`triangleCharts`/`validity`/`skyVisibility` are deflated. The
spike does not write a final sRGB atlas, PVN/PNG or glTF UVs.

## 4. Day/night bake evidence and atlas quality

Decoded measurements from [`analyze-bake.ts`](../../scripts/experiments/sculta-lightbaker/analyze-bake.ts)
on the final clean bake (`analysis.json`, 10,378 B; temp artifacts under `/tmp/opencode/sl-spike-final`):

| Metric | Day | Night |
| --- | ---: | ---: |
| Atlas size / total texels | 4096×764 / 3,129,344 | 4096×764 / 3,129,344 |
| Valid texels / coverage | 686,809 / **21.95%** | 686,809 / **21.95%** |
| Valid indirect texels (2048×382) | 182,410 / 23.32% | 182,410 / 23.32% |
| Charts / tiles | 1,480 / 4 | 1,480 / 4 |
| Validity: centre / offset / pushed / filled / volume | 562,492 / 6,506 / 99,034 / 18,777 / 0 | same |
| Validity shares of valid | 81.9% / 0.95% / **14.4%** / **2.7%** / 0 | same |
| Sun SDF mean (p05 / p50 / p95) | 0.325 (0 / 0 / 1) | 0.229 (0 / 0 / 1) |
| SDF edge texels (share of valid) | 29,397 (4.28%) | 29,162 (4.25%) |
| AO mean (p05 / p50 / p95) | 0.910 (0.624 / 0.996 / 1) | same (AO is sun-independent) |
| AO exactly 1 share | 50.85% | 50.85% |
| Indirect mean RGB (valid texels) | `[0.5747, 0.6367, 0.7431]` | `[0.3288, 0.3428, 0.2693]` |
| Indirect max RGB | `[1.8867, 1.8711, 1.9180]` | `[3.5469, 9.5938, 2.9844]` |
| Indirect luminance mean / p05 / p50 / p95 | 0.631 / 0.064 / 0.701 / 1.114 | 0.334 / 0.000 / 0.000 / 2.030 |

Findings:

- **Contact AO and soft sun shadow are real.** AO is identical between rigs and matches the
  `scene/bake.py` contact-AO intent (128 AO rays, 0.10 m reach, 0.6 strength); ~51% of valid texels
  are exactly unoccluded, median 0.996. Day SDF has a real sun-shadow edge field (4.28% edge
  texels); night still traces an SDF for the zero-intensity sun (4.25% edge texels, wasted but
  cheap).
- **Coloured emissive bounce works qualitatively.** Day indirect is sky-blue dominated; night
  indirect has warm screen contribution and a strong green peak (`G max 9.59`) from the `ring`
  emitter. The night rig's green ring is an experimental stress input, not what Blender's night
  atlas bakes.
- **Atlas packing is half-empty at the default width.** Because the scene spans the tile origin,
  it is cut into 4 tiles; with `atlasWidth=4096` their shelved row only occupies about 2,108 px
  (observed on the diagnostic image), leaving ~48.6% of width black. `ATLAS_WIDTH=2048` packs to
  **2048×1184** (2,424,832 texels, 28.32% valid; indirect 1024×592), cuts total atlas texels by
  **22.5%**, and slightly reduces `.lbake` size (920,849 / 1,013,601 B) at the same ~3.6/4.1 s
  bake time. Layout width must be tuned per scene; the 4096 default is sized for production.
- **Geometry quality shows up in validity.** 108 of 1,480 charts (7.3%) have every texel inside
  solids — the assembly has overlapping/proxy parts (e.g. the `paddle_glyphs` 12-triangle box
  proxy, intersecting Sculta solids). 14.4% of valid texels needed a pushed sample and 2.7% were
  filled from chart neighbours. Lightbaker reports zero charts without a texel, but these shares
  signal that prototype geometry is not yet clean for a production atlas.
- **Diagnostic previews** (not final composites; rows top-to-bottom = SDF red, AO green,
  tone-mapped indirect `1-exp(-exposure*L)` with exposure 0.8 day / 0.5 night):
  - Day: [`atlas-day-diagnostic.webp`](sculta-lightbaker/atlas-day-diagnostic.webp) (46,926 B)
  - Night: [`atlas-night-diagnostic.webp`](sculta-lightbaker/atlas-night-diagnostic.webp) (44,240 B)

### Comparison with existing Blender baked expectations

The shipped Blender atlases are **display-referred sRGB WebP composites** of 4096² Cycles masters
(512 samples, OIDN RTLightmap, color/pos/flag/nrm passes, AO-with/room, fade/tonemap/exposure/dither),
encoded to 2048² and 1024². Lightbaker's outputs are raw linear BC5 SDF/AO + RGB9E5 indirect;
their means are not directly comparable to Blender's sRGB output, but the contract/format gaps are:

| Expectation in `scene/bake.py` / committed assets | Committed Blender evidence | Lightbaker spike result |
| --- | --- | --- |
| Output file / size | day 2048 `atlas-day-2048.c4b11a0e.webp` **163,362 B**; night 2048 **356,824 B**; day 1024 72,012 B; night 1024 115,862 B (budgets 450 KB / 120 KB) | `.lbake` 934,871 B day / 1,030,127 B night (raw KTX2+charts, not display texture); no WebP composite |
| Dimensions / layout | 2048×2048 and 1024×1024 equal square display atlases; shared weighted smart-UV atlas | direct 4096×764 (or 2048×1184), indirect half-size; 1,480 auto charts, no weighted islands |
| Valid/display content | 2048 day 72.4% non-black, mean linear RGB `[0.2053, 0.1979, 0.1784]`, luma p05/p50/p95 `0.0002/0.0207/0.806`; night 69.2%, `[0.0429, 0.0478, 0.0615]`, luma `0.00004/0.00243/0.3004` (includes lossy WebP/dilation/fade) | 21.95% valid texels at 4096 (28.32% at 2048 width); AO/sun/indirect raw linear values only |
| Day/night look | Day sun + sky + area fill; night screens + dim ambient + practical/street lights; ring/LEDs are runtime; neutral tonemap, exposure 1.1 day / 3.0 night, fade to background, fixed-seed dither | Day sun/sky probe; night black sky + screens + green ring experimental emitter; no fill/area lights, no composite/fade/tonemap/dither |
| Movable parts | `fan_blades`, `cat_head`, `cat_tail` baked lit but no-cast; radial average for blades; blades/hidden room handled with dual room pass | per-material `casts:false` tested for the three nodes, but no radial blade average and no room-hidden second bake |
| Shadow decals | `shadow_floor`/`shadow_wall` baked as with-rig/without-rig ratios, blur, border fade, wall extension; runtime multiply | **not produced**; decal quads omitted; would need two bakes + custom ratio/edge compositor |
| UVs | per-face weights, fixed continuous islands, `uvw`/`fixuv`/`uvfix`, 8 px margin, 4096² master | ignores existing UVs; charts derived from triangle adjacency + chartAngle, padding 2; no per-face weights or fixed islands |
| Denoise | OIDN RTLightmap + CPU/GPU fallback | CPU spatial `giFilter=2` only; no OIDN |

The current `scene/bake.py` stays the visual reference. Even with the same AO contract, this spike
does not claim pixel parity: its assembly has no room/walls, its rig is approximate, and it has no
composite renderer to compare against posters.

## 5. Texture, UV and integration constraints

1. **No UVs consumed or written.** Lightbaker's layout uses world-space triangles only; it emits
   `charts` (affine world→atlas map per chart) and `triangleCharts` (per-triangle chart index).
   It does not read glTF `TEXCOORD_0`, per-face `uvw`, or preserve Blender smart-project islands.
   On this 4,760-receiver-triangle proof it made **1,480 charts** (~3.2 tris/chart). If converted
   to per-vertex glTF `TEXCOORD_0`, a quantised (0.1 mm) estimate gives **7,530** welded receiver
   vertices versus 2,858 before UV (`+4,672`, +163.5%; `desk_baked`: 2,566→6,901), because each
   chart seam splits vertices. That is a direct threat to the 250 KiB GLB budget once geometry
   reaches production detail, unless runtime samples chart affines directly or a weighted/fixed
   layout is authored separately.
2. **Runtime texture format.** `.lbake` direct is zstd KTX2 BC5; indirect is KTX2 RGB9E5. The site
   currently ships sRGB 8-bit WebP atlases loaded by three's `TextureLoader` with no tone mapping
   (`src/scene/materials.ts`). Raw Lightbaker textures need either:
   - an offline converter/compositor that reads charts/direct/indirect, combines colour/exposure/
     tonemap/fade/decals and writes existing WebP atlases (this converter is not built), or
   - a new runtime loader/shader for BC5+RGB9E5. The earlier `exp/ktx2` found stock
     `KTX2Loader` blocked by strict CSP/Trusted Types and JS/transfer budgets; RGB9E5/BC5 decoding
     adds more shader or JS/WASM cost and is not a drop-in change.
3. **No colour pass / no final composition.** Lightbaker does not bake material albedo or
   procedural floor/laminate wear; `scene/bake.py`'s `color`, `pos`, `flag`, `nrm`, room fade,
   shadow decals and OIDN outputs have no equivalent. A hybrid must keep Blender/procedural
   generation for those passes or add a companion baker/compositor.
4. **Material/visibility contract.** `.lbscene` materials are flat linear diffuse `albedo`,
   `emission`, `receives`, `casts`, `opacity`; no textures/PBR/normal maps/vertex colours. The
   current assembly GLB's 8 unlit role materials are insufficient; the assembler/spec must export
   physical material values per node and rig, plus explicit emitter/caster/receiver policy and
   moving-part flags. `casts:false` covers animated parts; room-hidden and wall-decal passes need
   multiple bakes/composition.
5. **Atlas width / packaging.** `atlasWidth` is global per scene and must be tuned to tile packing
   (`4096` wasted ~49% width on this proof; `2048` gives 2048×1184 and −22.5% texels). There is no
   final compression/colour-management/dither step; runtime atlas budgets (2048² ≤ 450 KB, 1024²
   ≤ 120 KB) and 8-bit display tolerance still need an encoder/normaliser.
6. **Host policy.** Bakes require a Vulkan compute adapter. There is no tested CPU software
   fallback; CI/PR validation would need a GPU runner or pre-baked artifacts. Same-GPU output is
   deterministic (confirmed byte-identical hashes), but determinism across GPU vendors/versions is
   unproven and would need a policy/pinning decision.

## 6. Gaps, blockers, work estimate

Exact blockers, in priority order:

1. **Geometry parity (blocking meaningful evaluation):** assembled proof has only 5,434 scene
   triangles / 5.285 m² receivers; missing `static` room (floor/walls/window/server), gamepad,
   chargers/cables, detailed props, plus proxy boxes for glyphs/LEDs. Without room geometry, bounce
   light, shadow patterns, timing, and atlas packing are not production-representative.
2. **No CPU/software GPU fallback and GPU-only deterministic claim:** no lavapipe/lvp installed;
   `WGPU_BACKEND=gl`/software GL fails `no GPU device`; only same-RTX-5050 byte determinism tested.
3. **Material/rig export missing from the assembler contract:** role materials only; exporter uses
   hardcoded approximate albedos/emissions and a probe rig that differs from Blender's
   sun/sky/area/practical/ring semantics.
4. **UV/variant contract unresolved:** Lightbaker auto-charts (1,480 charts; ≈+163% receiver
   vertices if exported as UV0) cannot reproduce weighted/fixed atlas islands; runtime currently
   assumes a single shared UV0 WebP atlas.
5. **Missing bake passes and decals:** no color/pos/flag/fade/tonemap/OIDN; shadow decals need
   dual-pass ratio + edge blur/extension; no room-hidden pass or radial blade average.
6. **Output format/CSP/budget:** raw BC5 KTX2 + RGB9E5 `.lbake` is not a runtime asset; no offline
   compositor/WebP encoder; KTX2Loader path previously failed strict CSP/Trusted Types and budget
   gates.

### Work estimate

Assuming the geometry parity work already estimated by `exp/sculta-assembly` is scheduled
separately, and we want Lightbaker as a **diffuse-transport companion** (keeping Blender/procedural
companion for colour/decals/final composite until parity is proven):

| Work item | Estimate |
| --- | ---: |
| Material/rig metadata in spec/assembler + production `.lbscene` exporter + staging pipeline invocation (extends this spike) | 2–3 dev-days |
| Offline `.lbake` → existing runtime atlas converter/compositor (decode BC5/RGB9E5+charts, feed color pass, exposure/tonemap/fade, output 2048/1024 WebP) or runtime chart/format path | 4–7 dev-days |
| Shadow decal dual-bake + ratio/edge compositor; room-hidden pass; moving blade radial average; visibility flags | 4–6 dev-days |
| Layout tuning (atlas widths, chart size, padding) + UV seam/budget validation on final geometry; poster pixel-diff gate + CI artifact/GPU policy | 4–7 dev-days |
| **Subtotal after this spike (excluding geometry parity)** | **14–23 dev-days (~3–5 weeks)** |
| Geometry parity (room/static, props, detail; inherited from `sculta-assembly` estimate) | 5–8 dev-days |
| **Total to a parity-gated hybrid** | **19–31 dev-days (~4–6 weeks)** |

Full replacement of `scene/bake.py` (also replacing Cycles procedural albedo/wear, OIDN quality,
all passes and material semantics) remains a 4–8+ week high-visual-risk effort per the earlier
evaluation; this spike does not improve that estimate. Recommended next step: finish geometry
parity first, then run the thin converter/poster-diff gate against current Blender masters before
committing to any Lightbaker production path.

## 7. Reproduce

Files:
- [`scripts/experiments/sculta-lightbaker/export-lbscene.ts`](../../scripts/experiments/sculta-lightbaker/export-lbscene.ts)
  — decodes the assembled GLB, writes `desk-{day,night}.lbscene` + `input-summary.json`.
- [`scripts/experiments/sculta-lightbaker/analyze-bake.ts`](../../scripts/experiments/sculta-lightbaker/analyze-bake.ts)
  — decodes `.lbake` stats, validity, chart/UV vertex estimate, and compares committed Blender atlas metrics.
- [`scripts/experiments/sculta-lightbaker/preview-atlas.ts`](../../scripts/experiments/sculta-lightbaker/preview-atlas.ts)
  — writes the stacked diagnostic WebPs.
- [`docs/experiments/sculta-lightbaker/desk.409c149b.glb`](sculta-lightbaker/desk.409c149b.glb) — copied input artifact.
- [`atlas-day-diagnostic.webp`](sculta-lightbaker/atlas-day-diagnostic.webp),
  [`atlas-night-diagnostic.webp`](sculta-lightbaker/atlas-night-diagnostic.webp).

Prerequisites: Bun, `@gltf-transform/*`/`meshoptimizer` (already in `package.json`), ImageMagick
`magick`, and a Lightbaker checkout with a built `target/release/lightbaker` (default
`LIGHTBAKER_SRC=/tmp/opencode/bakers-src/lightbaker`).

```bash
# from repo root on exp/sculta-lightbaker
W=/tmp/opencode/sl-spike
mkdir -p "$W"
bun scripts/experiments/sculta-lightbaker/export-lbscene.ts \
  docs/experiments/sculta-lightbaker/desk.409c149b.glb "$W"

BIN="${LIGHTBAKER_SRC:-/tmp/opencode/bakers-src/lightbaker}/target/release/lightbaker"
"$BIN" "$W/desk-day.lbscene" "$W/desk-night.lbscene" --out "$W/baked" --cache "$W/cache"
"$BIN" "$W/desk-day.lbscene" "$W/desk-night.lbscene" --out "$W/baked" --cache "$W/cache" # warm cache: 0 tiles

bun scripts/experiments/sculta-lightbaker/analyze-bake.ts "$W" "$W/analysis.json"
bun scripts/experiments/sculta-lightbaker/preview-atlas.ts "$W" docs/experiments/sculta-lightbaker

# layout variant
mkdir -p /tmp/opencode/sl-2048
ATLAS_WIDTH=2048 bun scripts/experiments/sculta-lightbaker/export-lbscene.ts \
  docs/experiments/sculta-lightbaker/desk.409c149b.glb /tmp/opencode/sl-2048
"$BIN" /tmp/opencode/sl-2048/desk-day.lbscene /tmp/opencode/sl-2048/desk-night.lbscene \
  --out /tmp/opencode/sl-2048/baked
bun scripts/experiments/sculta-lightbaker/analyze-bake.ts /tmp/opencode/sl-2048 /tmp/opencode/sl-2048/analysis.json
```

The analysis script reads committed `public/scene/manifest.json` + WebP atlases for comparison,
so no production assets are modified. Temp outputs used for this report:
`/tmp/opencode/sl-spike-final` (representative clean/warm runs and `analysis.json`),
`/tmp/opencode/sl-2048-final` (2048-width variant), `/tmp/opencode/sl-prod-retest` (production
re-test), `/tmp/opencode/bakers-src/lightbaker` (pinned Lightbaker checkout/binary).
