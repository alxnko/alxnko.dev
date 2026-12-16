# Sculta authoring companions — experiment report

Date: 2026-12-16. Host: Linux x86_64, 12 logical cores, CPU-only. Binaries built from source with
`cargo build --release --locked`; temp artifacts in `/tmp/opencode/companions-work`.

Repos tested (shallow clones in `/tmp/opencode`):

| Tool | Repo | Commit | Binary (release) | Build time |
|---|---|---|---:|---:|
| Sculta | `/home/alxnko/src/sculta` (and `wrong-nebula/forma`, which now serves the same Sculta repo) | `bdf8553` (`sculta 0.4.8-dev`) | installed `/home/alxnko/.local/bin/sculta` | prebuilt |
| Hullyeah | `wrong-nebula/hullyeah` | `da43dee` | 1,541,824 B | 22.5 s |
| Jolteon | `wrong-nebula/jolteon` | `211fdc4` | 1,942,120 B | 30.0 s |
| BoneDry | `wrong-nebula/bonedry` | `d9e3474` | 2,595,952 B | 40.7 s |

`wrong-nebula/forma` currently resolves to `bdf8553`, identical to `wrong-nebula/sculta` (`refs/heads/main`).
There is no separate `forma` binary in this stack any more; Sculta is the modeling engine.

## Test inputs

```bash
# Runtime GLB is meshopt + KHR_mesh_quantization compressed and has no embedded atlas or non-screen normals.
bunx @gltf-transform/cli copy public/scene/desk.98d1b91b.glb /tmp/opencode/companions-work/desk-uncompressed.glb
# copy decoded meshopt only: 249,508 B -> 511,400 B (still KHR_mesh_quantization, 34 render meshes, 30 mesh defs, 8 materials, 0 textures)
bunx @gltf-transform/cli dequantize desk-uncompressed.glb desk-float.glb   # 729,676 B, FLOAT positions

# Small Sculta-generated two-part asset used for the end-to-end check (desk-like table, 2 materials):
sculta eval --strict --scene --out simple.glb --render sculta-simple.png simple.sculta
```

The current desk GLB contract (from `scene/export.py` / `manifest.json`): 34 named mesh nodes,
8 unlit role materials (`baked`, `screen`, `ring`, `hit`, `glow`, `led`, `shadow`, `sky`), no
embedded images, no normals except screens (export strips them because runtime is unlit).
Atlas textures are external WebP files loaded and tinted by Three.js at runtime.

## Capability matrix vs alxnko.dev needs

| Need in alxnko.dev pipeline | Sculta 0.4.8 | Hullyeah 0.4 | Jolteon 0.1 | BoneDry |
|---|---|---|---|---|
| Procedural model from `build.py` | Core modeling kernel; no per-face `uvw`/`room` scalar attrs, no shadow-decal/camera metadata beyond `group`/pivots/`decal_anchor` | Conditioning only | No | Rigging only |
| UV atlas packing | Per-part `unwrap()` LSCM + MaxRects; no cross-scene weighted pack | **Yes, one mesh asset:** `uv_pack()` ARAP relax + OBB/MaxRects, preserves node parts; single uniform density, no per-face weights | No | No |
| Baked lightmap (day/night direct+indirect) | No | **No.** `bake_maps()` only transfers Normal + AO + ORM + Albedo | No. Renders images only; Blender `.blend` path uses temporary ≤512² bakes for procedural material inputs | No |
| Multi-node / multi-pass scene bake (with/without rig, room pass, shadow decal ratio, position/flag emit) | No | No | No | No |
| 4096² bake on Linux | No | **No: CPU clamps to 1024²**; 4096² requires `--features gpu` Metal (Apple only) | No | No |
| Path-traced + realtime render to PNG | Built-in clay studio rasterizer only (not poster quality) | 4-view clay/zebra diagnostic PNG only | **Yes:** `realtime`, `fast`, `pt` CPU; PNG + EXR; deterministic CPU | 8/12-frame contact-sheet PNG only |
| Camera / tone mapping / lighting control | `--camera JSON` single frame; flat studio preview | No custom camera | glTF camera import, explicit `camera/frame`, env/HDR/area/sun/point lights, AgX/ACES/PBR-neutral/standard, exposure, seed | No |
| Deterministic lighting/tone mapping | Deterministic rasterizer | Deterministic | **Yes on CPU:** repeated runs produced identical file MD5 and render hash; `seed=42` default in `render(...)` | Deterministic |
| Rigging / animation export to glTF | No | No | No animation support | **Yes:** rigid part joint node tracks, skinned mesh (`JOINTS_0`/`WEIGHTS_0`/skins), clips to `.glb` |
| Runtime mesh optimize (meshopt + quantize) | GLB export only | `decimate`, `lod`, `quantize` GLB export; **does not preserve meshopt from input** | No | No; re-export drops meshopt/quantization (desk 1.07 MB vs 0.25 MB) |

## Concrete test results

### 1. Hullyeah on the desk GLB

```bash
H=/tmp/opencode/hullyeah/target/release/hullyeah
$H eval --in desk-uncompressed.glb --strict --json \
  -e 'asset = load("desk-uncompressed.glb") | uv_pack(angle=45, margin=0.01)' --glb desk-uv.glb
$H eval --in desk-uncompressed.glb --strict \
  -e 'asset = load("desk-uncompressed.glb") | uv_pack(angle=45, margin=0.01) | bake_maps(res=512, samples=16, ao="sdf")' \
  --glb desk-bake512-sdf.glb --normal-map desk-512-normal.png --ao-map desk-512-ao.png --orm-map desk-512-orm.png --albedo-map desk-512-albedo.png
```

| Test | Wall | Output | Result |
|---|---:|---|---|
| `inspect` desk | ~31 ms | JSON | 34 parts, 27,686 V / 26,824 F, 8 materials; WT=open, 2,653 components |
| `uv_pack` desk | 0.72 s | `desk-uv.glb` 2,023,168 B | charts=3406, **coverage 87.8%**, overlap=0, **texel_cv=0.00465** (uniform, no weighting), eval 627 ms |
| `bake_maps` 512 sdf, 16 spp | 0.90 s eval / 1.00 s wall | GLB 2,367,828 B; ORM 321,542 B; AO 342,193 B; albedo 7,942 B; normal 15,579 B | texels=228,882, mean_ao=0.64, **avg_nrm_delta=0.0°**, albedo/ORM yes |
| `bake_maps` 512 raytrace, 32 spp | 1.31 s eval / 1.39 s wall | GLB 2,349,180 B; ORM 302,883 B | mean_ao=0.56 |
| `bake_maps` 1024 sdf, 16 spp | 1.13 s eval / 1.23 s wall | GLB 3,124,688 B; ORM 1,007,965 B | texels=922,648, mean_ao=0.64 |
| `bake_maps` request `res=4096` (simple asset) | 0.24 s | `simple-orm4096.png` 1,024×1,024 | **silently clamped to 1024² on CPU/Linux** |
| Studio PNG desk | ~31 ms eval | 760×560, 60,185 B | diagnostic clay render only |

Baked output GLB has 34 nodes / 34 meshes, but collapses to one `asset_baked_pbr` material plus an
unused `collision_hull` material with 3 embedded PNG images (base color, ORM, normal). It has no
direct/indirect light, no day/night pair, no exposure/tone map, no fade mask, no shadow-decal ratio
bake, no room-vs-rig visibility passes, no radial fan averaging, and no edge-wear/albedo color
passes. `avg_nrm_delta=0.0°` because high and low meshes are identical. `bake.rs` confirms AO-only
(Fast SDF or cosine-hemisphere raytrace) plus material/normal/albedo transfer; no light primitives
or lighting bake path exists.

### 2. Jolteon CPU renders

All timings via Python `time.monotonic` around the CLI; PNG sizes are on disk.

| Asset | Mode / res / spp | Wall | PNG size | Strict oracle | Notes |
|---|---|---:|---:|---|---|
| `desk-uncompressed.glb` (untextured, normals stripped) | pt 512×320 @ 8 | 1.31–1.71 s | 412,241 B | PASS | deterministic: repeated MD5 identical |
| same | pt 800×500 @ 8 | 4.57 s | 955,580 B | PASS | |
| same | pt 1600×1000 @ 16 | 31.72 s | 3,323,344 B | **FAIL** `NOISE_OK: noise_p95=0.559 > 0.100` | written anyway; default AgX, untextured grey ~RGB 165 |
| same | realtime 512×320 / 800×500 / 1600×1000 | 0.21 / 0.48 / 0.54 s | 254 KB–2.46 MB | **FAIL** `VAR_OK` 133k–1.3M NaN/Inf pixels | `EXP_OK` black 72% |
| same | fast 512×320 / 1600×1000 | 0.45 / 0.79 s | none | **crash (rc -6)** | panic `min > max, or either was NaN` |
| `simple.glb` (Sculta 2-part, normals + PBR factors) | realtime 1600×1000 | 0.20–0.46 s | 3,789,693 B | PASS | repeated MD5 identical |
| same | fast 1600×1000 | 0.72 s | 1,726,797 B | PASS | |
| same | pt 1600×1000 @ 16 | 1.52 s | 1,739,999 B | PASS | |
| `desk-bake512-sdf.glb` (Hullyeah-baked, normals + 3 embedded PNGs) | realtime 1600×1000 | 0.38 s | 3,912,893 B | `VIS_OK` fails on tiny/occluded LED/hit objects; image written | all 3 engines now work |
| same | fast 1600×1000 | 0.85 s | 2,125,962 B | same VIS_OK only | |
| same | pt 800×500 @ 8 | 0.94 s | 456,813 B | same VIS_OK only | |
| same | pt 1600×1000 @ 16 | 3.73 s | 1,682,408 B | same VIS_OK only | |
| `simple-baked.glb` (Sculta → Hullyeah UV+bake) | realtime 1600×1000 | 0.34 s | 3,802,094 B | PASS | end-to-end mini pipeline works |

Findings:
- Jolteon is fast and deterministic on CPU once the asset has normals and embedded textures.
- `realtime`/`fast` cannot handle the production desk GLB as exported (non-screen normals stripped):
  512×320 and up gives NaN pixels / crash. Regenerating normals or rendering an Hullyeah-baked GLB
  fixes it.
- `pt` on the untextured production GLB is ~9× slower (31.7 s vs 3.7 s at 1600×1000/16 spp) and fails
  the strict noise gate at 16 spp. More spp/denoise tuning would be needed for a poster.
- Default strict oracle treats every non-hull GLB object as a "hero"; multi-node desk scenes with
  tiny/occluded LED/hit meshes fail `VIS_OK` even though the image is rendered. Need `--no-strict`
  or a named-hero script.
- Jolteon imports a glTF camera (first camera node becomes active), supports unlit + alpha blend +
  emissive textures, explicit `camera(pos,target,fov)`, `tone="standard"`, env/lights, PNG and EXR.
  It can be driven to reproduce unlit texel posters, but camera/tone/overlay parity was not built
  or validated in this experiment. No bake-to-UV-texture API exists in Jolteon.

### 3. Sculta built-in renderer

`sculta render --scene --size 1600 --out sculta-1600.png simple.sculta`: 0.02 s, 1600×1600 quad
contact sheet, 90,138 B, RSS ~23 MB, flat studio clay look (avg RGB ~215). Useful for cheap previews,
not a replacement for lit/textured 1600×1000 day/night posters. Sculta has LSCM `unwrap()` per part
and `vcolor()` vertex colors, but no image-texture lightmap bake.

### 4. BoneDry rigging / animation

```bash
B=/tmp/opencode/bonedry/target/release/bonedry
$B eval --in simple.glb --strict -e '
  rig = load() | rig_from_parts(root="top", name="desk_simple")
    | joint("j_leg", parent="top", child="leg", type="hinge", anchor=(0,0,0), axis=(0,0,1))
  clip = rig | animate(name="swing", duration=2.0, fps=30, loop=true)
    | actuate("j_leg", from=0, to=90, ease="smoothstep", cyclic=true)
    | lint(swept_collision=false, ldlj=false)' \
  --out bonedry-simple.glb --out bonedry-simple.png
```

| Test | Result |
|---|---|
| 2-part Sculta GLB rig + clip | 0.19 s, 14,028 B `.glb`, 3 nodes, 0 skins, 1 animation (`swing`, 61 frames) |
| `desk-uncompressed.glb` | **fails import:** `error: POSITION accessor must be FLOAT (5126)` (no `KHR_mesh_quantization` support) |
| `desk-float.glb` (dequantized) rig desk + fan spin | 34 links, 1 joint, 1,066,344 B `.glb`, 35 nodes, 34 meshes, 0 skins, 1 animation, 68 channels; lint `LOOP_CLOSURE` error + seam warnings on fan part; 4.3× larger than current optimized desk GLB (249,508 B) |
| `examples/biped_walk.bd` skinned biped | 138,244 B `.glb`, 18 nodes, 1 skin with 16 joints, 1 animation, 32 channels; confirms skinned glTF export works |

For alxnko.dev, animation is already tiny deterministic Three.js node TRS (fan_blades rotation,
cat head/tail, desk_rig y). BoneDry is not needed for that, adds an unoptimized 1 MB re-export, and
needs dequantization first. It could be useful only if the cat gets a real skinned/cloth rig authored
offline.

## Gap vs `scene/bake.py` and `scene/render_posters.py`

`scene/bake.py` (4096², 512 samples, Cycles + OIDN RTLightmap) produces one shared UV0 atlas with:
- per-face `uvw` weighted smart-project unwrap, thin-island widening, weighted pack;
- day/night DIFFUSE direct+indirect passes, 3 visibility variants each (with rig, room without rig,
  wall) + 128-spp contact AO (0.10 m reach, k=0.6) + separate day/night AO;
- color/albedo pass including baked edge wear; pos/normal/flag EMIT passes;
- radial fan-blade light averaging (rotation-invariant), moving-part no-cast shadow handling;
- denoise, dilate, neutral tone map × per-rig exposure (1.1 day / 3.0 night), ellipsoidal fade,
  shadow-decal ratio (`lit-with-rig / lit-without-rig`) with blur and wall-column extension;
- display-referred sRGB PNG output.

No companion implements any of the lighting/visibility/decal/tonemap passes. Hullyeah covers only
UV pack + PBR AO/ORM/albedo/normal transfer at ≤1024 on Linux CPU. Jolteon renders pixels but cannot
bake maps. Therefore a **custom baker is required** for a Blender-free `bake.py` replacement; it is
the main missing component and cannot be avoided by wiring existing companions together.

Posters (`scene/render_posters.py`) are unlit emits from the baked atlas + runtime overlays; Jolteon
can potentially replace that part once the atlas is embedded/passed as textures and the exact
`cam_desk` camera, `tone="standard"`, exposure, transparent/alpha overlays and day/night backgrounds
are matched. The production GLB's stripped normals currently break realtime/fast; the migration
would have to export normals or run all engines in `pt` (or post-normalize via gltf-transform).

## Recommendation

**Best available Blender-free toolchain (if no Blender in build):**
1. **Sculta** for procedural geometry + named node export (needs migration of `build.py`, including a
   replacement for per-face `uvw`/`room`/shadow-decal/camera metadata that Sculta does not carry).
2. **Hullyeah** for whole-asset UV packing (`uv_pack`) and optional AO/ORM/decimate/LOD. Do not treat
   its `bake_maps` as a lightmap baker: it cannot bake day/night lighting or 4096² on Linux.
3. **Custom lightmap/atlas baker** (new code) reproducing `bake.py` passes, UV weighting, day/night
   atlases, decals, denoise/tone/fade. Must build per-face weights/room flags itself or via material/
   custom attributes carried in the asset.
4. **Jolteon CPU** for check renders and posters/EXR once textures/normals and exact camera/standard
   tone are validated; realtime/fast only with normals present. Built-in strict oracle needs
   `--no-strict` or a script that names actual heroes for multi-node scenes.
5. **Existing `@gltf-transform` + meshoptimizer `scene/optimize.ts`** remains required for runtime
   GLB (meshopt + quantization); companions export larger uncompressed GLBs. Hullyeah's quantize/LOD
   can feed it, but does not replace meshopt.
6. **Skip BoneDry** unless a skinned/cloth cat rig is added later; current node animations stay in
   Three.js.

**Practical route (lower risk now):** keep Blender for `bake.py` + `render_posters.py` while moving
modeling to Sculta / conditioning to Hullyeah / checks to Jolteon; only remove Blender after the
custom baker (and poster parity in Jolteon) is implemented and visually diffed. Companion tools are
not drop-in replacements for the Blender bake/render pipeline today.

Rough non-binding estimates for the full Blender-free path (based on the 34 KB `bake.py` and 15 KB
`render_posters.py` scope, not a benchmark run): custom baker implementation + parity pass ~2–4
engineer-days; Jolteon poster/camera/overlay parity ~0.5–1 day; Sculta build migration and metadata
carrier for UV weights/room/decal flags is separate work from this experiment. Risks: lightmap
quality/denoise parity without Cycles/OIDN, 4096² CPU bake performance, per-face UV weighting loss
with Hullyeah's uniform packer, deep-color/alpha differences in Jolteon, and having to re-add
normals for realtime/fast.

## Reproduce key artifacts

Artifacts live in `/tmp/opencode/companions-work` (not committed): `desk-uncompressed.glb`,
`desk-float.glb`, `desk-uv.glb`, `desk-bake512-sdf.glb`, `desk-bake1024-sdf.glb`,
`hullyeah-desk-studio.png`, `desk-pt8-800.png`, `desk-pt16-1600.png`, `d-rt-800.png`,
`simple.glb`, `simple-baked.glb`, `bonedry-simple.glb`, `bonedry-desk.glb`, `biped.glb`,
`sculta-simple.png`, `sculta-1600.png`.

Key commands:

```bash
# uncompressed desk
bunx @gltf-transform/cli copy public/scene/desk.98d1b91b.glb desk-uncompressed.glb
bunx @gltf-transform/cli dequantize desk-uncompressed.glb desk-float.glb

# Hullyeah UV/bake
H=/tmp/opencode/hullyeah/target/release/hullyeah
$H eval --in desk-uncompressed.glb --strict --json \
  -e 'asset = load("desk-uncompressed.glb") | uv_pack(angle=45, margin=0.01)' --glb desk-uv.glb
$H eval --in desk-uncompressed.glb --strict \
  -e 'asset = load("desk-uncompressed.glb") | uv_pack(angle=45, margin=0.01) | bake_maps(res=1024, samples=16, ao="sdf")' \
  --glb desk-bake1024-sdf.glb --orm-map desk-1024-orm.png

# Jolteon renders
J=/tmp/opencode/jolteon/target/release/jolteon
$J render desk-uncompressed.glb --mode pt --res 800x500 --spp 8 --out desk-pt8-800.png
$J render desk-bake512-sdf.glb --mode realtime --res 1600x1000 --no-strict --out hbaked-rt-1600.png
```
