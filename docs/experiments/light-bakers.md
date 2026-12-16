# Offline lightmap-baker evaluation — `exp/light-bakers`

Branch `exp/light-bakers` from `origin/main` `f7d62fa`. Scope: test Blender-free lightmap-baking engines against the `scene/bake.py` contract on the committed desk asset, headless on Linux. No binaries are committed; experiment outputs live under `/tmp/opencode/bakers-*`.

Host: CachyOS Linux, 12 CPU threads, 30 GiB RAM, NVIDIA RTX 5050 Laptop 8 GiB (`620.85.02`, Vulkan 1.4.357), Rust 1.98.1, Node 26.13.1, Bun 1.4.5. Headless browser: Playwright Chromium 1259 (Chrome for Testing 160.0.8195.19). Blender 5.3.1 was not usable in this environment (`scene/run.sh` blocked per `lighting-polish.md`) and was not used.

Representative asset: [`public/scene/desk.98d1b91b.glb`](../../public/scene/desk.98d1b91b.glb), decoded with `@gltf-transform` (`dequantize`, meshopt decoder) into `/tmp/opencode/bakers-*/desk-decoded.glb`. Baked meshes in the experiment: 8 nodes, 25,526 triangles, 48.84 m² (`static`, `desk_baked`, `kbd_accent`, `paddle_glyphs`, `fan_blades`, `cat_body`, `cat_head`, `cat_tail`). The runtime GLB is untextured and has no normals on baked meshes, so the experiments supplied approximate material colours and computed face/vertex normals where required. Emitters added for the day/night test: `screen_laptop`, `screen_monitor` (warm white) and `ring` (green).

Headless browser probe (`scripts/experiments/light-bakers/probe-browser.mjs`): WebGPU needs a secure context (localhost HTTP is trusted; `about:blank` gave `gpu:false`). With `--headless=new --no-sandbox --enable-unsafe-webgpu --enable-features=Vulkan,WebGPU --use-vulkan=swiftshader --enable-unsafe-swiftshader --ignore-gpu-blocklist`, Chromium reported WebGPU adapter `google/swiftshader`, WebGL2 SwiftShader and `EXT_color_buffer_float=true`. With `--enable-features=WebGPU --use-angle=vulkan --ignore-gpu-blocklist --disable-vulkan-surface --enable-gpu-rasterization`, WebGL2 was `ANGLE (NVIDIA ... RTX 5050, Vulkan)` with `EXT_color_buffer_float=true`, while the WebGPU adapter remained SwiftShader. `--use-vulkan=native` gave `navigator.gpu` but `adapter:null`. Node has no native WebGPU (`navigator.gpu` undefined).

## Verdict

| Rank | Candidate | Headless result | Main limitation | Verdict |
|---|---|---|---|---|
| 1 | **Lightbaker** (`jer-nc/lightbaker`) | Native CLI, GPU compute, 4096-wide atlas, day/night, coloured-emissive bounce, AO, SDF shadows, 58.8 s/rig | Experimental, no CPU fallback, missing separate passes/weighted UVs/OIDN/shadow decals | **Only serious integration candidate.** Prototype, not drop-in |
| 2 | **three-lightmap-baker** (`Ibrahim-3d/three-lightmap-baker`) | Browser WebGL2, auto xatlas UV2, direct+indirect+AO+denoise, 4096² in 13.1 s bake (2 spp) | Browser-only (no Node/headless by design), three `<0.186` peer, v1.1 dev constructor bug, no OIDN/decals/passes | Best fallback/reference if a Playwright/Chromium bake step is acceptable |
| 3 | **luma.gl `LightmapBaker`** | WebGPU package; direct-light accumulation worked headless in SwiftShader at 4096²/4 samples (7.4 s bake) | Only low-level single-bounce accumulation; 2048-chart atlas cap breaks desk; example GI uses ANARI outside package | Not recommended for this pipeline |
| 4 | **three.js `LightMapper`** | r187 WebGPURenderer bake at 4096²/4 constant samples (3.37 s); WebGL2 fallback works at 512² | Not in repo's three r186; does not trace GI; caller must supply irradiance | Reference / future WebGPU utility, not an end-to-end baker |
| 5 | **diharaw/lightmap-baking** | 2019 interactive OpenGL sample | Hardcoded OBJ, GLFW/ImGui window, submodules absent; CMake configure fails | Reference only |
| — | **Godot LightmapGI / xatlas** | Notes only | Engine/editor workflow; xatlas is a UV atlas library, not a baker | Useful architecture reference |

**No candidate can replace [`scene/bake.py`](../../scene/bake.py) end-to-end today.** Lightbaker is the best base for replacing the light-transport core, but parity requires custom glue and new code for the Cycles contract passes, weighted UVs, denoise, and movable-desk shadow decals.

## 1. Lightbaker — `https://github.com/jer-nc/lightbaker`

- Commit `780b4d644c02aeb826255c7354a7cc7ac6ac1759` (2026-12-16), `0.1.0`, MIT, Rust/wgpu 30; explicitly experimental (formats/API may change).
- Build: `cargo build --release -p lightbaker-cli --locked` — fresh build 1m19s; binary `target/release/lightbaker`, 75,033,528 B.
- Headless device: `NVIDIA GeForce RTX 5050 Laptop GPU (Vulkan)` via wgpu; no display required.
- Input/output: `.lbscene` neutral scene (triangles, material albedo/emission, sun, sky, optional lamps/volume) → `.lbake` (`LBAK` v1): `direct` KTX2 BC5 (red = sun SDF visibility, green = AO), `indirect` KTX2 RGB9E5 (sky + bounces, downscaled 2×), `charts`/`triangleCharts`, `validity`, `skyVisibility`; optional volume/lamps. No PNG/master image output.

### Experiment

[`scripts/experiments/light-bakers/prepare-desk.ts`](../../scripts/experiments/light-bakers/prepare-desk.ts) produced `desk-{day,night}.lbscene` from the committed GLB. Day: sun `[5.0, 4.4, 3.7]` from `[-0.78, 0.92, 0.32]` + blue sky; screens/ring emit weakly. Night: black sun/sky; laptop/monitor screens emit warm white; ring emits green `[0, 11, 1.4]`; albedos approximate the site tokens (green cat, dark fan, neutral room/desk).

Settings: `giRays=768`, `giBounces=3`, `giReach=8`, `insideShare=0.25`, `giFilter=2`; `sunSamples=16`, `aoRays=128`, `aoReach=0.10`, `aoStrength=0.6`, `aoFloor=0`, `aoContrast=1`, `sdfRadius=3`; `atlasWidth=4096`, `indirectDownscale=2`.

| Run | Layout settings | Atlas | Charts / coverage | Time | Output size | Peak RSS |
|---|---|---|---|---:|---|---:|
| Draft | tp 96, tile 16, angle 40°, pad 4 | 2048×1356 | 4397 charts; 18.1 % | day 7.9 s, night 8.2 s (wall 19.8 s for both) | 1.3 MB / 1.6 MB | 716.3 MiB |
| **Full** | tp 352, tile 6, angle 66°, pad 2 | **4096×3108** (12.73 M texels; 47.1 % valid coverage) | **2450 charts**; 5,999,969 covered texels | **day 58.8 s, night 58.6 s; wall 118.8 s both** | **3.4 MB / 5.9 MB** | **1967.3 MiB** |
| Full, warm cache | same | same | 0 of 4 tiles rebaked | 9.9 s + 9.6 s (wall 21.6 s) | hash-unchanged | 962.5 MiB |

Full run details: 25,526 triangles, BVH 17,265 nodes, 4 tiles; indirect atlas 2048×1554 (1,505,671 texels); 2 charts got no texel, 109 texels sampled from inside solids; validity histogram (none/centre/offset/pushed/filled) = `6,730,399 / 5,658,611 / 10,533 / 211,218 / 119,607`. Tightening layout from default (angle 40°, pad 4, tile 16) to angle 66°/pad 2/tile 6 cut charts from 4397 to 2450 and materially improved atlas use.

Evidence:
- **Coloured emissive bounce works.** Decoded night `indirect` shows the green ring and green spill alongside warm screen light (night indirect max 12.719; day 3.102); day atlas shows sun/blue sky + SDF/AO. Absolute values are dominated by the green ring's deliberately high emission. No full camera renderer was wired; sanity was by decoded atlas maps and validity/sample logs.
- **AO/contact and soft shadows are real controls** (`ao*`, `sunSamples` + `sdfRadius`); our 0.10 m reach, 0.6 strength matches the current contact-AO intent.
- **Determinism:** two independent draft runs were byte-identical for both rigs (`.lbake` SHA-256 equal). Full-run header excludes timing, but only one full clean run was made. This is same-GPU determinism; it is **not CPU deterministic output**.
- **No-GPU attempt failed:** `WGPU_BACKEND=gl LIBGL_ALWAYS_SOFTWARE=1 lightbaker desk-day.lbscene --out ...` → `Error: no GPU device / Caused by: Parent device is lost`. No Vulkan lavapipe ICD was installed (`/usr/share/vulkan/icd.d` has NVIDIA + RADV only). A CPU-only Linux host is not supported without a tested software-Vulkan setup.
- Caveat: its incremental/cached rerun still spent ~10 s/rig with 0 tiles baked; cache benefit is unproven for this tiny two-rig scene.

Reproduce (binary from clone):
```sh
TILE_SIZE=6 PADDING=2 CHART_ANGLE=66 GI_RAYS=768 BOUNCES=3 AO_RAYS=128 SUN_SAMPLES=16 \
  bun scripts/experiments/light-bakers/prepare-desk.ts /tmp/opencode/bakers-work/full 352 4096
/tmp/opencode/bakers-src/lightbaker/target/release/lightbaker \
  /tmp/opencode/bakers-work/full/desk-day.lbscene \
  /tmp/opencode/bakers-work/full/desk-night.lbscene \
  --out /tmp/opencode/bakers-work/full/baked --cache /tmp/opencode/bakers-work/full/cache
```

### Contract gaps

- **Separate passes:** emits direct/SDF+AO and indirect only. No albedo/colour pass, world-position pass, coverage/room/group flag pass, fade-window mask, neutral tone-map or sRGB master PNG. Its direct BC5 is a shadow-field + AO representation, not the current sRGB composite; runtime or a converter must compose those.
- **Weighted atlas UVs:** uniform `texelsPerMeter` only; one chart per connected/charted surface with `chartAngleDeg`/`padding` controls. Does not read the existing UV layout or per-face `uvw` weights; our desk layout needed tuning and still has 2450 charts vs the Blender-weighted atlas. Small pieces get tiny charts; no fixed-island continuous layout for wear seams.
- **OIDN:** uses CPU chart-aware `giFilter` only. No OIDN/RTLightmap denoise.
- **Movable-desk shadow decals:** no multiply-decal output. Could be approximated with two bakes (with/without rig) and a custom ratio/fade compositor, plus separate scenes for moving parts; not implemented.
- **Material model:** per-mesh uniform `albedo`, solid `emission`, `receives`, `casts`, `opacity`. No material textures/PBR/vertex colours, no runtime tint division, no transparent window sky, no emissive-map screens. Shaded screen emissive must be supplied as solid emitters; runtime overlays remain outside.
- **Day/night:** two scenes/bakes work and are deterministic separately, but there is no combined rig/exposure/tint runtime format; exposure/tone map/colour grade are left to the consumer.
- **Headless builds:** native CLI is good on GPU hosts; requires a Vulkan compute adapter.

## 2. three-lightmap-baker — `https://github.com/Ibrahim-3d/three-lightmap-baker`

- Commit `a25b71b6eb2c6cfe15f08588961257aa8b68ee46` (2026-10-20), repo version 1.1.0 (npm only has 1.0.0), MIT. Browser-only WebGL2 (`THREE.WebGLRenderer`, `EXT_color_buffer_float`); docs explicitly exclude Node/headless baking and WebGPURenderer. Peer `three >=0.185.1 <0.186.0`; worktree has three 0.186.0 (not tested on 0.186.0; build used workspace three 0.185.1).
- Build: `pnpm install --frozen-lockfile` (71 s, registry retry warnings) + `pnpm run build:package` succeeded (Vite 8 + tsc; `dist/package/index.js` 425.66 kB). xatlas-three WASM worker is packaged in the bundle.
- Capabilities from README/API: automatic UV2 via xatlas, path-traced direct+indirect GI, bounces 0–4, AO, bilateral/dilation refinement, solid-colour emissive transport, probes, 16–4096 resolution, supersampling, deterministic seed-like output on repeat; not OIDN.

### Experiment

Vite-built browser harness loaded `desk-decoded.glb` through three `GLTFLoader`: 8 baked meshes, 24,756 tris, 74,268 verts; materials replaced with `MeshStandardMaterial` approximations; one directional sun + ambient; preflight returned `[]`. **v1.1 dev bug found:** documented constructor `new LightmapBaker({ renderer, resolution, ... })` misclassifies that object as a renderer adapter (because it has a `.renderer` property) and silently drops all options, using defaults 1024/96/5/1. Workaround used: two-argument `new LightmapBaker(renderer, opts)`.

| Environment | Settings | Result |
|---|---|---|
| NVIDIA ANGLE Vulkan WebGL2 (hardware, headless Chromium) | 4096², 2 frames × 1 cast = 2 spp, 2 bounces, denoise on | **bake 13.07 s** (uv unwrap 9.90 s, geometry 0.64 s, bake 2.52 s); wall 28.95 s incl. PNG export; **PNG 4096×4096, 28.3 MiB**, mean 0.519, max 1.0 |
| NVIDIA ANGLE Vulkan WebGL2, repeated | 1024², 4×2 = 8 spp, 2 bounces | PNG SHA-256 identical across two runs (`3c2211ee...8ac`) — deterministic on this host/settings |
| SwiftShader WebGL2 (no hardware GPU) | 1024², 1×1 = 1 spp, 1 bounce | **wall 22.7 s** (uv unwrap 13.5 s, bake 0.79 s); works, slow |
| SwiftShader WebGL2 | 64², 1×1, 1 bounce | rejected in 1.7 s: `BakeError: [baker:unwrap] Atlas padding cannot fit at this resolution; increase resolution or split the group` |
| NVIDIA ANGLE Vulkan | 512² | failed after 121.8 s: padding warnings 2.55–3.90 px below required 6 px, then `BakeError: [baker:unwrap] Atlas worker timed out` |

The 4096 preview shows a lit atlas with the green cat, neutral room/desk shading, directional shadows and AO/contact tone. The atlas is visibly fragmented into many small charts (auto UV2 splits many triangles into separate charts); at 4096 this is usable but wasteful. 2 spp is a smoke test, not final lighting quality; `denoise` here is the package's dilation/bilateral refinement, not OIDN. Auto-unwrap is CPU-heavy (~10 s at 4096, ~13.5 s in SwiftShader run) and retries on padding at lower resolutions.

Not viable changes needed for our contract: no Node/CLI path; no separate colour/position/flag passes; no shadow decals; no weighted per-face UV control (only per-mesh density/resolution); three 0.185/0.186 peer mismatch; v1.1 constructor bug; exports trigger browser downloads (Playwright download capture works); no OIDN; still worth tracking as the best browser-based fallback.

Reproduce: scratch Vite harness under `/tmp/opencode/bakers-src/three-lightmap-baker/experiment.ts` with:
```sh
pnpm exec vite build --config vite.experiment.config.js
CHROME=/home/alxnko/.cache/ms-playwright/chromium-1259/chrome-linux64/chrome \
  BROWSER_GPU=hw-webgl node scripts/experiments/light-bakers/run-browser-experiment.mjs \
  /tmp/opencode/bakers-tlb-dist /tmp/opencode/bakers-work/tlb-4096 4096 2 casts=1 bounces=1
```
(`run-browser-experiment.mjs` also captures the browser-triggered PNG download.)

## 3. @luma.gl lightmap baker (luma.gl 10.0.6)

- MIT; tested `@luma.gl/engine@10.0.6`, `@luma.gl/core@10.0.6`, `@luma.gl/shaders@10.0.6`; `@luma.gl/webgpu` has no 10.0.6 release (latest 9.4.2); WebGPU device is in `@luma.gl/core/webgpu`. `@luma.gl/anari@10.0.6` exists, but the full GI/tiling bake app is in luma.gl examples, not the published engine package.
- Node 26.13.1 has `navigator.gpu === undefined`; the device requires `navigator.gpu` in a secure context. Headless Chromium with SwiftShader WebGPU flags gave a working `google / cpu, featureLevel=core` WebGPU device; hardware ANGLE Vulkan gave WebGL2 but WebGPU adapter was SwiftShader under tested flags.
- **Atlas failure on desk asset:** `createLightmapAtlas` (one planar chart per triangle, max 2048 charts) asserts on our 24,580-triangle set at `lightmap-atlas.js:151` (`charts.length <= 2048`) for every tested size/density (512@32, 1024@64, 2048@96, 4096@128, 4096@192). It also asserts on 176 degenerate triangles at `lightmap-atlas.js:75` unless filtered. This is a structural blocker for auto-atlasing the desk.
- **Concrete run using the existing Blender atlas UVs** (`desk-luma.bin`, 24,580 non-degenerate tris, 73,740 verts): `LightmapBaker` + `createPBRLightmapModel`, `uvSet=0`, formats `rgba16float`; direct ambient + directional sun only (no shadow maps, no GI/ANARI, no emission). 4096×4096, 4 samples: **bake 7.40 s, total 9.47 s, wall 9.79 s** on SwiftShader WebGPU; coverage 4,334,124 texels (existing atlas footprint ~25.8%); max 5.1602, mean `[2.032, 1.888, 1.785]`, zero NaNs. Memory from baker source: 2 × `rgba32float` + 3 × `rgba16float` targets = 56 B/px = 896 MiB at 4096², plus 256 MiB CPU float readback buffer and a 128 MiB result copy before framebuffers/driver overhead.
- `LightmapBaker` itself is low-level: single-bounce direct/environment accumulation, chart-safe dilation requires caller-supplied chart mask, shadows need caller-owned shadow maps; the luma docs say multi-bounce GI/automatic environment integration are outside this implementation. Example `indirect-lightmap.ts` in the repo imports `@luma.gl/anari` and is not part of the npm package API.

Verdict: not worth integrating as a standalone pipeline; only plausible if the project standardises on WebGPU/luma and builds its own scene/atlas/GI/denoise layer.

## 4. three.js LightMapper (three 0.187.0)

- Repo pins `three@^0.186.0` (installed 0.186.0); **no `examples/jsm/lighting/LightMapper.js` in r186** (only `ProgressiveLightMap.js`/`ProgressiveLightMapGPU.js`). npm `three@0.187.0` adds `LightMapper` + `unwrapUVs`, MIT; docs say WebGPURenderer only and caller supplies the irradiance node.
- Headless experiment with three@0.187.0, `WebGPURenderer`, existing desk UVs as `uv1`, 24,580 tris, 4096², 4 samples, constant irradiance function `vec3(0.85, 0.67, 0.52)` (no GI trace):
  - WebGPU backend on headless Chromium/SwiftShader: **bake 3.37 s, total 5.31 s, wall 5.68 s**; readback `Uint16Array` half floats; max 0.8511, mean `[0.263, 0.207, 0.161]`, zero NaNs. Note `resolve` writes alpha=1 everywhere, so readback alpha/coverage field is not usable in our quick stats.
  - `WebGPURenderer({ forceWebGL: true })` WebGL2 fallback: 512², 2 samples works (`backend=WebGLBackend`, bake 235 ms, wall 666 ms). This is still `WebGPURenderer`, not plain `WebGLRenderer`; repo r186 has no LightMapper, so using it requires a three 0.187 upgrade.
- It does not trace GI itself: the irradiance function must come from LightProbeGrid/VXGI/RayTracedRadiosity (r187 package has VXGI/LightProbeGrid code but not a ready complete light-transport bake). No separate colour/position/flag passes, no OIDN, no decals, no Node WebGPU (`navigator.gpu` absent).

Verdict: useful accumulation primitive for a future WebGPU runtime; not a baker replacement.

## 5. Embree lightmap-baking reference (`diharaw/lightmap-baking`)

- Commit `c6f27d8a78883e6f3d2bcab2d27a0511f7488d1c` (2019-12-17), MIT; desktop OpenGL 4 sample using `dwSampleFramework` + Embree + xatlas + OIDN + dwThreadPool. Not a library/CLI: `src/main.cpp` hardcodes `dw::Mesh::load("mesh/GI_Test_Scene.obj")`, opens a GLFW/ImGui window, and traces on GUI button.
- Submodules are empty; configure fails:
```text
CMake Error at CMakeLists.txt:15 (add_subdirectory):
  The source directory
    /tmp/opencode/bakers-src/lightmap-baking/external/dwSampleFramework
  does not contain a CMakeLists.txt file.
CMake Error at CMakeLists.txt:22 (include_directories):
  include_directories given empty-string as include directory.
```
- Not viable for the pipeline; reference only for CPU path tracing + dilation architecture (system also has `libembree4`, OIDN 2.5.1).

## References: Godot LightmapGI and xatlas

- **xatlas** (MIT): CPU UV atlas generator/chart packer, used by Godot and by three-lightmap-baker; no ray tracing or lightmap composition. It solves only the UV2/charting problem; our Lightbaker layout showed why a real chart packer matters (4397 → 2450 charts changed atlas fit).
- **Godot LightmapGI** (MIT engine): editor-integrated GPU lightmapper with UV2 import unwrap (xatlas), quality presets, bounces, directional lightmaps/specular, shadowmask modes, dynamic/static light bake modes, probes and JNLM denoiser with optional external OIDN. It is not a standalone headless CLI library and was not tested here. Its shadowmask/probe separation is a useful reference for our missing decal/flag contract, but adopting it would mean adopting Godot's editor/rendering ecosystem.

## Capability matrix

| Need | Lightbaker | three-lightmap-baker | luma.gl | three LightMapper |
|---|---|---|---|---|
| Multi-node triangle scene | Yes (`.lbscene` mesh array; 8-node desk) | Yes (three meshes; auto xatlas UV2) | Yes, but caller builds geometry/atlas | Yes, caller builds `uv1` |
| Day/night lighting | Two scenes/bakes; sun+sky, black night | Caller bakes twice; no combined rig | Caller lighting/environment; example app separate | Caller supplies irradiance function |
| Indirect GI | 3 bounces, 768 rays, RGB9E5; verified | 2 bounces verified; up to 4 | Not in `LightmapBaker` (example uses ANARI) | No tracer included |
| Coloured emissives | Solid front-face emission; green ring/warm screens bounced | Solid emissive colour supported; green albedo/emission not separately tested | Material/PBR lighting; no emission in our test | Via supplied irradiance/lights |
| AO / contact | Separate AO channel, reach/strength controls | AO layer + refinement, reach/distance controls | PBR AO module exists; not enabled in test | Caller via lights/irradiance |
| 4096 atlas | 4096×3108 full run | 4096² full run | 4096² existing-UV run only | 4096² constant-function run |
| Movable-desk shadow decals | Missing; possible with dual-bake custom work | Missing | Missing | Missing |
| Separate colour/pos/flag passes | Missing | Missing (internal layers exist) | Missing | Missing |
| Weighted atlas UVs | No; uniform texels/m; 2450 charts | xatlas + per-mesh density; no per-face weight | Per-triangle atlas; cap 2048 charts fails desk | Caller supplies uv1 |
| OIDN / denoise | CPU spatial `giFilter` only | Bilateral/dilation refinement only | None in baker | None |
| Deterministic CPU output | No; GPU only; same-GPU bit-identical draft | Browser-only; repeat PNG bit-identical on this host | WebGPU SwiftShader only; no CPU backend tested | WebGPU run only; no CPU path |
| Headless Linux | Native CLI, GPU Vulkan; software GL failed | Chromium headless; SwiftShader works (1024 1 spp 22.7 s) | Chromium headless; SwiftShader WebGPU works | Chromium headless; SwiftShader WebGPU works |
| License | MIT | MIT | MIT | MIT |

## What remains missing vs [`scene/bake.py`](../../scene/bake.py)

1. **Pass contract:** `light-{day,night}` (denoised diffuse), `color` (albedo incl. baked edge wear), `pos` (world position) and `flag` (coverage, room, group) into one shared UV0 atlas, plus fade mask and Khronos-neutral/tonemap/sRGB composition. None of the candidates emits this contract.
2. **Weighted UV layout:** `scene/bake.py` reads per-face `uvw` weights, fixed continuous islands for thin parts, 8 px margin, 4096² pack; all candidates use either their own uniform-density charters or caller UVs. Lightbaker/three-lightmap-baker would need a custom UV/chart step or the old weighted atlas imported as a custom layout.
3. **OIDN:** no candidate includes OIDN RTLightmap; Lightbaker's CPU filter reduces noise differently; three-lightmap-baker has its own refinement.
4. **Shadow decals:** `shadow_floor`/`shadow_wall` multiply decals (ratio of with-rig/without-rig light, border fade to white, wall extension below floor, runtime sun shift/scale) are absent; Lightbaker would need two bakes plus a custom ratio/edge-fade builder.
5. **Runtime material semantics:** mesh-level albedo/emission only; no textured unlit atlas, no transparent window sky, no runtime tint division/tint overlay, no screen emissive textures, no moving-part visibility rules (`fan_blades`, `cat_head`, `cat_tail`) or separate screen light-only pass; day/night exposure/tint is consumer-side.
6. **Determinism and host policy:** no candidate offers deterministic CPU light transport. Lightbaker is GPU-Vulkan-only; browser candidates depend on Chromium/WebGL/WebGPU; a CI host without a GPU needs SwiftShader (slow) or lavapipe (not tested).

## Work estimate if we adopt Lightbaker

- **Thin integration spike (desk day/night, custom scene exporter, preview/comparison):** 3–5 days. Export triangles/materials/emitters/lights from the Sculta+custom assembler to `.lbscene`; run the CLI; add a converter to a runtime-sampling format (BC5 SDF/AO + RGB9E5 indirect, or bake into current sRGB atlas) and compare against current posters.
- **Parity layer for the full bake.py contract:** 3–5 person-weeks additional. Custom colour/position/flag passes and fade/tonemap composition; weighted UV/chart strategy; dual-bake decal ratio + border fade; OIDN hook; day/night/tint runtime path; deterministic CI rules and GPU/software-host handling. Keep Blender or custom raster code for colour/position/flag if not reimplemented, which makes it a hybrid rather than a clean replacement.
- **End-to-end replacement of `scene/bake.py`:** not available off the shelf; only a ~4–6-week integration project with visual parity and host/determinism risks, or a narrower hybrid spike (~1–2 weeks) that replaces only diffuse light transport and keeps Blender for the remaining passes. If no-GPU CI is a hard requirement, none of the tested candidates satisfies it deterministically.

## Reproduction artifacts

Committed helpers:
- [`scripts/experiments/light-bakers/prepare-desk.ts`](../../scripts/experiments/light-bakers/prepare-desk.ts) — decodes the committed desk GLB, writes `desk-decoded.glb`, `desk-luma.bin` (LMA2: position, face normal, atlas UV), and `desk-{day,night}.lbscene`. Env overrides: `TILE_SIZE`, `PADDING`, `CHART_ANGLE`, `GI_RAYS`, `BOUNCES`, `AO_RAYS`, `SUN_SAMPLES`.
- [`scripts/experiments/light-bakers/probe-browser.mjs`](../../scripts/experiments/light-bakers/probe-browser.mjs) — checks WebGPU/WebGL2/EXT_color_buffer_float under headless Chromium flag sets.
- [`scripts/experiments/light-bakers/run-browser-experiment.mjs`](../../scripts/experiments/light-bakers/run-browser-experiment.mjs) — static server + Playwright runner (`BROWSER_GPU=swiftshader|hw-webgl`, `CHROME=...`), saves logs/result/downloads.

Experimental scratch outputs (not committed): `/tmp/opencode/bakers-work/{draft,full,luma-1024,luma-4096,three-512,three-4096,three-webgl-512,tlb-1024,tlb-4096,tlb-swiftshader-1024}` and `/tmp/opencode/bakers-src/{lightbaker,three-lightmap-baker,lightmap-baking}`.
