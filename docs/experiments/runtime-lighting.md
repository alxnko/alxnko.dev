# Runtime lighting evaluation (branch `exp/runtime-lighting`)

Date: 2026-12-16. Hardware: NVIDIA GeForce RTX 5050 Laptop GPU, Chromium 1259 (ANGLE/GL),
1440×900 DPR 1 desktop and Pixel 7 emulation DPR 2.625 with CDP CPU throttling 4×.
All numbers are single-machine samples unless noted; software-WebGL numbers are from
Chromium SwiftShader (Vulkan).

## Recommendation

**Keep the baked day/night atlas as the default and ship the hybrid color/filtering fixes.**
The hybrid change costs no bytes or draw calls, fits every budget, and removes the sharpest
quantization plateaus (day wall `dx==0` pixels 81% → 30%). Full runtime PBR is buildable and
measurably faster on a discrete GPU in isolation, but on this codebase it:

- exceeds the lazy 3D JS budget (168.6 → 172.0 KB gz; budget 170 KB) and the initial JS budget
  (30.2 → 30.3 KB gz; budget 30.25 KB) once the head preload is switched to PBR assets;
- grows the GLB by 98 KB because lit shading needs vertex normals (249,508 → 347,788 B, over
  the 250 KB GLB budget);
- **increases first-frame bytes** (desktop 415 → 519 KB, mobile 323 → 434 KB) and mobile total
  network bytes (+24 KB) because a single PBR albedo+ORM set is not cheaper than one themed
  atlas at first paint, and the lit GLB is larger; only the idle warm of the second atlas is
  avoided;
- hurts software/low-end rendering badly (SwiftShader scene-ready 1.7 → 4.0 s; direct render
  mean 0.365 → 0.835 ms, about 2.3×);
- looks flatter than the bake in its current form (harder single directional shadow, no
  bounce/contact AO, no normal map, no area lights).

Revisit PBR only with a narrower plan: keep normals out of the GLB (runtime/faceted normals or
a smaller normal encoding), raise or trim the lazy JS budget, add soft area lights/AO, and
regenerate albedo/ORM as part of the checked-in Blender pipeline. If the goal is smoothness at
minimal cost, hybrid is the clear win.

## Baseline

Build/serve: `bun run build`, `bun scripts/serve-dist.ts 4331`, `docs` capture scripts in
`scripts/experiments/runtime-lighting/`.

| Metric | Desktop | Mobile (Pixel 7, 4× CPU throttle) |
|---|---|---|
| JS initial (gzip) | 30.2 KB (budget 30.25) | same |
| JS lazy 3D (gzip) | 168.6 KB (budget 170) | same |
| GLB `desk.98d1b91b.glb` | 249,508 B | same |
| Atlas day 2048 / 1024 | 165,770 / 73,496 B | 1024 used |
| Atlas night 2048 / 1024 | 274,098 / 109,936 B | 1024 used |
| Scene payload, first theme | 415,278 B (GLB+day 2048) | 323,004 B (GLB+day 1024) |
| Scene payload incl. idle warm | 689,376 B | 432,940 B |
| All requests before capture close | 1,627,078 B | 1,342,597 B |
| Scene ready (sample) | 1,029 ms | 1,843 ms |
| Direct `renderer.render` + `gl.finish` | mean 0.21 ms, p50 0.10, p95 0.70 | mean 0.91 ms, p50 0.10, p95 4.80 |
| Main pass draw calls / triangles | 30 / 27,400 | 30 / 27,400 |
| Programs / textures | 9 / 4 | — |
| Console/page errors | 0 | 0 |

Baseline screenshots: `assets/runtime-lighting/baseline/{desk,wide}-{light,dark}.webp`
(mobile in `assets/runtime-lighting/baseline-mobile/`, metrics JSON alongside).

## How the scene uses the atlas

- `public/scene/manifest.json`: `files.atlas.{day,night}.{2048,1024}` and `files.glb`.
- `src/scene/index.ts`: loads the active theme atlas (`loadAtlas`, `LinearFilter`,
  `generateMipmaps = false`, sRGB, anisotropy 4) plus the other atlas in idle time (`warm`).
  All baked surfaces (`static`, `desk_baked`, `fan_blades`) share `bakedMaterial`
  (`materials.ts`), sampling day/night and mixing by `uMix` in linear space.
- Tinted parts (`kbd_accent`, `paddle_glyphs`, `cat_body/head/tail`) reuse the same atlas
  uniforms through `tintedMaterial`'s `uTint` multiplier (neutral-grey bake × rgb tint/base).
- Shadow decals (`shadow_floor`, `shadow_wall`) use `shadowMaterial`: multiply blending
  (`DstColorFactor, ZeroFactor`) of the same atlas, with day/night mixing and desk-height
  motion/fade.
- Renderer: `WebGLRenderer({ antialias: devicePixelRatio < 2, alpha: true })`,
  `outputColorSpace = SRGBColorSpace`, **no tone mapping** (`NoToneMapping`), DPR capped at
  2 desktop / 1.5 mobile, adaptive DPR scale while animating, CPU-WebGL pixel budgets.
- Procedural shaders outside the atlas: window sky gradient, additive ring glow and keyboard
  backlights, screen glass fresnel/sheen, transparent DOM screen windows.

### Smoothness findings

- Atlas files are display-referred 8-bit sRGB WebP (day q82, night q96). The Blender master
  gets a fixed-seed ±1 LSB dither in `scene/bake.py`, but lossy WebP re-encoding compresses
  those gradients; the night wall/floor and day wall still show contour bands / blotchy
  gradients when zoomed (`baseline/{night,day}-wall-zoom.webp`, `night-floor-zoom.webp`).
- Runtime `bakedMaterial` previously applied a ±1 LSB monochrome triangular dither only when
  `uMix > 0` (night only). Day surfaces were undithered, and the sky shader had no dither.
- `generateMipmaps = false` with `LinearFilter` means the configured anisotropy had no effect
  and minified surfaces (desk at wide/desk views) could shimmer/alias rather than filter
  smoothly.
- No CSS gradients exist in scene mode; the banding is in the WebGL atlas/shaders, not CSS.
  The renderer outputs straight to an 8-bit sRGB canvas, so final quantization is the last
  step; linear mixing and sRGB conversion cannot recover dither lost in WebP.

## Prototype A: runtime PBR (`?pbr`)

Implementation on this branch (flagged; shipped path still uses the atlas):

- `scene/bake-lit.py`: bakes atlas albedo (`DIFFUSE COLOR`, display-encoded) and an ORM map
  (R=1, G=roughness from each material's Principled input, B=0) from the unwrapped model.
  No lighting passes. Production-quality albedo/ORM would need higher samples and a normal map.
- `scene/optimize-lit.ts`: same meshopt/quantized GLB as shipped, but keeps vertex normals.
- `public/scene/`: prototype assets
  - `desk-lit.db0b6205.glb` 347,788 B
  - `albedo-2048.9c2d2812.webp` 148,568 B, `albedo-1024.e16433d3.webp` 63,392 B
  - `orm-1024.3cd456bb.webp` 22,946 B
- `src/scene/index.ts` (`?pbr`): loads the lit GLB + albedo + ORM instead of atlases; uses
  `MeshStandardMaterial` (albedo map, roughnessMap, constant metalness 0), with the same
  static dither injected into `MeshStandardMaterial`; `renderer.toneMapping = NeutralToneMapping`
  and exposure 0.92/1.0 day/night; PMREM `RoomEnvironment` (`scene.environmentIntensity`
  0.45→0.09); `HemisphereLight` + shadow-casting `DirectionalLight` (PCF, 2048 desktop /
  1024 mobile shadow map, `shadowMap.autoUpdate = false`, updates on theme/desk height) +
  point fill/screen and ring lights; tinted parts use per-material `color`; fan ghost trails
  use transparent StandardMaterial; shadow decals are hidden. Day/night transitions tween
  the mix (no second atlas fetch).
- `src/scene/manifest.ts` parses optional `files.pbr`; `src/lib/poster.ts` + `Base.astro`
  preload the PBR assets when `?pbr` is present.

Note: the branch HEAD keeps the PBR prototype code in the same lazy bundle, so even the
default (no `?pbr`) build now fails the lazy-3D-JS budget (172.0 KB gz) and the head preload
switch fails the initial-JS budget (30.3 KB gz). The hybrid-only numbers below were measured
on the intermediate build before PBR integration; shipping the recommendation means dropping
the PBR code and preload branch.

Measurements:

| Metric | Desktop | Mobile (4× throttle) |
|---|---|---|
| Scene payload | 519,302 B (lit GLB + albedo 2048 + ORM) | 434,126 B (lit GLB + albedo 1024 + ORM) |
| Total requests captured | 1,471,668 B (−155,410 vs baseline) | 1,366,573 B (+23,976 vs baseline) |
| Scene ready (sample, preload switched) | 892 ms | 2,058 ms (vs 1,843) |
| Direct render (120 frames) | mean 0.32 ms, p50 0.20, p95 1.10 | mean 1.38 ms, p50 0.30, p95 5.40 |
| Main pass draw calls / triangles | 28 / 27,396 | 28 / 27,396 |
| Shadow update forced (desk view) | ~9 extra calls / 52,546 tris; mean 0.24–0.33 ms | not separately timed |
| SwiftShader scene ready | 4,039 ms (vs 1,711) | — |
| SwiftShader direct render mean | 0.835 ms (vs 0.365) | — |
| Lazy 3D JS (gzip) | 172.0 KB (FAIL >170) | same |
| Initial JS (gzip) | 30.3 KB (FAIL >30.25) | same |
| Console/page errors | 0 | 0 |

A separate 3×240-frame GPU timing run (`assets/runtime-lighting/timing.json`) gave
hybrid median 0.10 ms/p95 0.5–1.6 ms and PBR median 0.10–0.20 ms/p95 0.7–2.3 ms per
synchronous render at the desk; forced shadow updates averaged 0.24–0.33 ms. Frame costs on
the discrete GPU are small and noisy; the software-WebGL and byte/startup costs are the
decisive risks.

Screenshots: `assets/runtime-lighting/pbr/{desk,wide}-{light,dark}.webp` and mobile under
`assets/runtime-lighting/pbr-mobile/`.

Limitations / blockers for PBR:

- No normal map (shading relies on kept vertex normals; GLB grows 98 KB). No SSAO/bloom; no
  rect/area lights or baked light probes; roughness only from a coarse 1024 ORM map.
- Harder, more directional shadows and missing contact occlusion make day/night look less
  like the bake; night fill/ring intensities needed tuning and still do not match the baked
  bounce/contact shading.
- Both existing byte budgets fail as noted; `bun run budget` exits non-zero on this branch.
- Head preload switch adds initial inline JS; a production rollout needs budget rework.
- Software-WebGL startup/render regress noticeably (including shader compile/shadow pass on
  SwiftShader).

## Prototype B: hybrid (shipped in this branch, no flag)

Changes in `src/scene/materials.ts` and `src/scene/index.ts`:

- Static display-space triangular dither (~±1.5 LSB) on **both** themes in `bakedMaterial`,
  and the same dither on `skyMaterial`; removed the night-only gate.
- Atlas textures now use trilinear mipmaps (`LinearMipmapLinearFilter`, default
  `generateMipmaps = true`) so the existing anisotropy 4 setting actually filters minified
  surfaces smoothly.

Measurements:

| Metric | Desktop | Mobile |
|---|---|---|
| Scene payload / requests (hybrid-only build) | unchanged (1,627,347 B total; +269 B raw scene JS) | unchanged |
| Lazy 3D JS / initial JS (hybrid-only build) | 168.6 KB / 30.2 KB (both within budget) | same |
| Scene ready (sample) | 694 ms | — |
| Direct render (120 frames) | mean 0.45 ms, p50 0.10, p95 2.60 | — |
| Draw calls / triangles | 30 / 27,400 | 30 / 27,400 |
| Console/page errors | 0 | 0 |

Wall-region smoothness proxy (1440×900 desk capture, flat pixels with zero horizontal/
vertical luminance difference in a smooth wall patch; lower is smoother):

| Capture | `dx==0` fraction | `dy==0` fraction | unique rounded luma |
|---|---|---|---|
| Baseline day | 0.812 | 0.704 | 98 |
| Hybrid day | 0.302 | 0.268 | 106 |
| Baseline night | 0.326 | 0.368 | 129 |
| Hybrid night | 0.260 | 0.307 | 133 |

Screenshots and zoom crops: `assets/runtime-lighting/hybrid-dither-mips/`
(`desk-{light,dark}.webp`, `wide-{light,dark}.webp`, `*wall-zoom.webp`, `*floor-zoom.webp`).
Visual change is intentionally subtle; it hides 8-bit output quantization but cannot undo
contours already destroyed by lossy WebP. If more smoothing is wanted, the next cheapest
steps are raising day WebP quality (budget has ~280 KB headroom on 2048 day) or regenerating
masters with stronger source dither; stronger runtime dither (2–3 LSB) is possible but needs
a visual grain check.

## Reproduce

```sh
# build + serve
bun install --frozen-lockfile
bun run build
bun scripts/serve-dist.ts 4331

# capture (set CHROMIUM_PATH if Playwright's bundled revision is absent)
CHROMIUM_PATH=/path/to/chrome bun scripts/experiments/runtime-lighting/capture.ts docs/experiments/assets/runtime-lighting/baseline
CHROMIUM_PATH=... bun scripts/experiments/runtime-lighting/capture-mobile.ts docs/experiments/assets/runtime-lighting/baseline-mobile
CHROMIUM_PATH=... bun scripts/experiments/runtime-lighting/capture.ts docs/experiments/assets/runtime-lighting/pbr 'http://127.0.0.1:4331/?3d&test&pbr'
CHROMIUM_PATH=... bun scripts/experiments/runtime-lighting/sw.ts docs/experiments/assets/runtime-lighting/swiftshader
```

Prototype lighting assets were generated with Blender 5.3 (the installed build picked up the
uv Python 3.14 stdlib; run with `PYTHONPATH=/usr/lib/python3.14:/usr/lib/python3.14/lib-dynload:/usr/lib/python3.14/site-packages`
and `--python-use-system-env`). `scene/build.py` → `desk.blend`; the unwrap/saved
`desk_uv.blend` comes from `scene/bake.py`'s pre-bake save; then `scene/bake-lit.py`,
`scene/export.py`, and `scene/optimize-lit.ts` produce the prototype assets above.
The full `scene/run.sh` bake was not rerun for this branch (512-sample production bake is
separate from the prototype).

## Unverified / risks

- Physical mobile GPU behavior, real network latency, and battery impact were not measured.
- PBR timing samples have run-to-run noise; use the relative software-WebGL regression and
  byte/budget facts as the decision drivers.
- Prototype albedo was baked at 64 samples (not the 512-sample production setting) and has no
  normal map; it is sufficient for evaluation, not a production asset.
- Full Playwright e2e suite was not run here because the installed Playwright revision does
  not match the cached Chromium binary; the custom browser captures ran with 0 console/page
  errors, and targeted unit tests cover manifest parsing.
