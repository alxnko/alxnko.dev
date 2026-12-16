# Sculta migration experiment: alxnko.dev desk scene

Experiment branch: `exp/sculta-model` (worktree `.worktrees/exp/sculta-model`).
Sculta: `/home/alxnko/.local/bin/sculta` `0.4.8-dev`.

## TL;DR

- **Sculta can model the desk geometry and export a named multi-part GLB quickly.** The prototype (`scene/sculta/desk.sculta`) models 55 named parts covering desk/frame/tray, laptop, curved 1500R monitor, keyboard, pad/mouse, fan and cat silhouette. Strict eval passes in 29 ms internal / 39 ms wall median (5 runs) and writes a 284,676 B GLB + PNG + SVG. 6,120 tris / 3,542 verts / 56 nodes / 27 materials, no UVs/cameras/lights/bake.
- **The existing production GLB contract does not survive a Sculta `load()`/`load_scene()` round trip.** `load()` merges everything into one non-watertight part. `load_scene()` preserves 34 part names/hierarchy and TEXCOORD_0 on the 17 UV-bearing nodes, but drops the 2 cameras, clears node TRS/pivots on all 35 non-geometry nodes, drops `KHR_materials_unlit`/alpha modes, drops meshopt/quantization and grows 249.5 KB -> 1.80 MB (7.2×). Existing textures via TEXCOORD_0 (baseColor/emissive) survive; normal/ORM maps and extra UV sets are dropped.
- **Biggest production blockers are baking/texturing, not boxes.** Day/night lightmaps + AO + procedural textures + per-group atlas packing + screen UVs have no Sculta equivalent; Sculta's `unwrap()` exists but cannot reproduce the existing weighted, grouped, fixed-island atlas. Cameras are also dropped.
- **Recommended path: hybrid, not a pure rewrite.** Author geometry/hierarchy in Sculta (or keep Blender authoring); keep headless Blender/Cycles only as the companion UV-unwrap + lightmap/AO baker and procedural-texture generator; add a small custom GLB post-process for runtime screen UVs, cameras, pivots and meshopt/size. Runtime code and manifest contract stay unchanged. Estimate: ~13–21 dev-days with visual regression risk concentrated in geometry fidelity and re-bake parity. Replacing Cycles/baking too is a 4–8+ week high-risk project.

## 1. Production GLB contract vs Sculta round trip

Artifacts and commands (work files under `/tmp/opencode/sculta-model`):

```bash
bunx @gltf-transform/cli copy public/scene/desk.98d1b91b.glb /tmp/opencode/sculta-model/desk-raw.glb
/home/alxnko/.local/bin/sculta inspect --json /tmp/opencode/sculta-model/desk-raw.glb
# load_scene round trip
cat > /tmp/opencode/sculta-model/roundtrip2.sculta <<'EOF'
load_scene("/tmp/opencode/sculta-model/desk-raw.glb")
EOF
/home/alxnko/.local/bin/sculta eval --no-strict --json --scene \
  --out /tmp/opencode/sculta-model/rt-scene.glb \
  /tmp/opencode/sculta-model/roundtrip2.sculta
```

### Production asset facts

| Metric | Production `public/scene/desk.98d1b91b.glb` |
| --- | --- |
| Size | 249,508 B (meshopt + KHR_mesh_quantization) |
| Nodes | 71: 34 contract mesh nodes + 34 `<name>__geo` geometry children + `desk_rig` + 2 cameras |
| glTF meshes / triangles / verts | 30 meshes, 26,776 tris, 27,654 verts (manifest `stats`) |
| Materials | 8 role placeholders: `baked`, `screen`, `ring`, `hit`, `glow`, `led`, `shadow`, `sky`; all `KHR_materials_unlit`; `hit`/`glow` BLEND; no embedded textures (day/night atlas + screen canvases are runtime) |
| Attributes | 17 contract nodes with `TEXCOORD_0` (14 baked UV0-only + 3 `NORMAL`+UV0: `fan_display`, `screen_laptop`, `screen_monitor`); 17 nodes POSITION-only (hits, ring, LEDs, etc.) |
| Cameras | 2 (`cam_wide`, `cam_desk`) |
| Lights / skins / animations / morphs / textures | none in this asset |

Decoded copy (`desk-raw.glb`): 511,400 B. `sculta inspect --json` took 123.2 ms and reports:
`F=26648 V=15241 WT=BAD NM=121 B=2608 components=514 size=[4.22,4.00,3.20]` (it is a merged render mesh of multiple shells/open strips, not a strict solid); features found 16 planes, 32 cylinders.

### `load()` vs `load_scene()` results

| Property | `load()` | `load_scene()` |
| --- | --- | --- |
| Result | 1 part `desk`, 26,648 faces / 15,241 verts; `ok=false` warnings: invalid solid (`NM=121 B=2608`) + 514 overlapping shells | 34 parts named after `<name>__geo`; strict eval warnings for open strips/hit boxes/merged shells |
| Exported GLB | 1 node / 1 mesh / 8 materials, 1,796,544 B (7.2× prod) | 69 nodes / 34 mesh nodes / 24 unique meshes deduped by Sculta / 8 materials, 1,802,536 B (7.2× prod) |
| Node names / hierarchy | merged into `desk` | preserved: all 69 non-camera nodes and parenting, including contract parents + `__geo` children |
| World geometry placement | preserved (world bbox matches) | preserved (geometry baked to world coords) |
| Node TRS / pivots | lost | **lost on all 35 non-`__geo` nodes** (every contract node and `desk_rig` identity; only 10 `__geo` leaves keep TRS for shared-mesh dedup) |
| UVs | `TEXCOORD_0` kept for 17 nodes that had it; 17 remain UV-less | same; output adds `NORMAL` on all 34 mesh nodes and `TANGENT` on 17 UV nodes |
| Materials | 8 names kept, but factors reset to white PBR `metallic=1`, `roughness=1`; `KHR_materials_unlit`, alpha modes lost | same |
| Cameras | 2 dropped | 2 dropped |
| Extensions | `KHR_materials_unlit`, `EXT_meshopt_compression`, `KHR_mesh_quantization` dropped | same; no extensions emitted |

### Synthetic texture / UV / normal-map check

Made a 1-triangle GLB with four embedded PNGs (`base`, `emis`, `nrm`, `orm`), baseColor/emissive/normal/metallicRoughness textures and `TEXCOORD_0` + `TEXCOORD_1`, then ran `load_scene` + scene export:

- Survives: `base` and `emis` images/textures byte-identical (`images:2`, `textures:2`), material `baseColorTexture` + `emissiveTexture`; `TEXCOORD_0` kept.
- Dropped: normal map, metallicRoughness/ORM map (2 images/textures removed), `TEXCOORD_1`; warning: `"GLB features not kept on import: normal maps, extra UV sets TEXCOORD_1+"`.
- Regenerated: `NORMAL`, `TANGENT`; `baseColorFactor` set to `[1,1,1,1]`.

### What this means for the runtime contract

Runtime (`src/scene/index.ts`) looks up nodes by name, replaces all role materials by name (`static`, `desk_baked`, `fan_blades`, screens, ring, LEDs, shadows, overlays, hits) and animates:
`desk_rig.position.y`, `fan_blades` local Z spin, `cat_head` neck pivot, `cat_tail` pivot, and reads `cam_wide`/`cam_desk` camera nodes.

So for a Sculta-exported asset to be runtime-compatible, it must keep: exact node names/hierarchy, pivots/TRS (`desk_rig` y=0.74, fan hub, cat neck/tail, decal/screen transforms), `TEXCOORD_0` matching the atlas/screen/glow layouts, and cameras `cam_wide`/`cam_desk`. A raw `load_scene` round trip loses the last three (`cameras`, pivots, unlit materials) and bloats size.

## 2. Sculta-Pipe prototype

Files:

- [scene/sculta/desk.sculta](../../scene/sculta/desk.sculta) — procedural scene from `scene/dims.py` measurements
- [scene/sculta/run.sh](../../scene/sculta/run.sh) — builds GLB + PNG + SVG
- [scene/sculta/README.md](../../scene/sculta/README.md) — usage + known limits
- Generated artifacts in `docs/experiments/sculta-model/`: `proto-desk.glb`, `proto-quad.png`, `proto-blueprint.svg`

Run:

```bash
bash scene/sculta/run.sh
# => sculta eval --strict --scene --size 800 \
#    --out docs/experiments/sculta-model/proto-desk.glb \
#    --render docs/experiments/sculta-model/proto-quad.png \
#    --draw docs/experiments/sculta-model/proto-blueprint.svg \
#    scene/sculta/desk.sculta
```

Modeled parts (55 named): `desk_top`, feet/lower/upper columns/collars/rails/crossbar/motor housings/tray plates, paddle, laptop base/well/keys/touchpad/hinge/lid/screen, 1500R monitor panel/back/screen/stand neck+bracket+base/ring/glow, keyboard case/keys/accent caps, pad, mouse, fan housing/bezel/rear/motor/cap/disc/blades/grille/ring/arms/plate, cat body/head/ears/tail. The curved monitor is built with `extrude2d` crescents (inside/outside radii around the R=1.5 m arc), not tessellated boxes.

Evidence:

| Metric | Prototype |
| --- | --- |
| strict eval | `ok=true`, all 55 parts `watertight=true`, `NM=0` |
| geometry | 2,895 polygons -> 6,120 tris, 3,542 verts (22.9% of production 26,776 tris) |
| GLB | 56 nodes (55 mesh nodes + `desk_rig`), 38 unique meshes, 27 materials, 284,676 B |
| GLB attributes | `POSITION` + `NORMAL` only (no `TEXCOORD_0`; no `unwrap()` was called) |
| eval time | 29.1 ms internal; wall median 39.3 ms across 5 runs including GLB+PNG+SVG writes; GLB-only wall median 26.4 ms |
| PNG / SVG | 92,657 B PNG (800 px quad), 857,120 B 3-view SVG |
| lint | runs; `clean=false` due expected solid-overlap contact pairs (stacked authored parts intersect rather than being single manifold unions) |

Prototype limits: flat PBR/emissive placeholder materials; no atlas/UV/bake/AO/shadow decals; screens are thin emissive solids (not UV0 runtime quads); static pivots only; no room/`static`, server, gamepad, headphones, slides, window sky, or detailed bevels/weighted normals.

Screenshot: `docs/experiments/sculta-model/proto-quad.png` (absolute path `/home/alxnko/Projects/code/meow/alxnko.dev/.worktrees/exp/sculta-model/docs/experiments/sculta-model/proto-quad.png`).

## 3. Migration gap by feature

| Feature | Current production | Sculta capability (tested/docs) | Verdict | Effort / workaround |
| --- | --- | --- | --- | --- |
| Procedural shader textures (floor brick+wave, laminate noise/edge wear, palm wear, material AO/bevel shading) | Blender node graphs in `build.py`/`common.py` (`common.py` helpers + `floor_material`, `palm_wear`); baked into atlas | `mat()` supports scalar PBR factors + emissive only; no shader nodes, no procedural texture generation; `load()` only copies existing baseColor/emissive image bytes | **Blocked natively; companion tool required** | Keep Blender/Cycles or an offline texture generator as companion; custom reimplementation expensive (~2–4 weeks for parity) |
| Per-group atlas UV packing | `bake.py`: smart project (66°), per-face `uvw` texel weights, `grp` groups (static/floor/wall/rig/blades/decals), continuous fixed islands (`fixuv`/`uvfix`), `MIN_TEXELS=3/1024` widen, pack margin 0.0045, 4096 master | `unwrap(angle=45, margin=0.01)` works natively (tested: writes `TEXCOORD_0` + `TANGENT`), pure-Rust LSCM + MaxRects. No per-face weights/groups/fixed UV islands/custom UV loop authoring. | **Partially native for generic UVs; blocked for exact production atlas** | Custom companion UV/pack step (reuse Blender `bake.py` unwrap or custom packer): ~3–5 dev-days integration |
| Day/night lightmap baking + AO | Cycles 4096 px master, 512 samples, 2 rigs (day/night), 128-sample contact AO, 128-sample AO passes, OIDN denoise, edge fade + exposure + wall/room/leg decal composition; WebP 2048/1024 | No path tracer/bake; `render()` is a flat software studio preview only; no `.blend` import (`.blend` export only via Blender bridge) | **Blocker; companion tool required** | Keep headless Blender/Cycles; replacing baker is ~4–8+ weeks and high visual risk |
| Shadow decals (`shadow_floor`, `shadow_wall`) | Baked white=no-op ratio texels in atlas; runtime multiply shader; floor moves/scales with desk height | Geometry/names can be authored natively (thin solids); bake data + exact atlas UV region require companion | **Geometry native; data companion** | Reuse existing bake decal pass + UV post-process (~0.5–1 d) |
| Screen UVs (`screen_laptop` flat 0..1; `screen_monitor` curved strip u along arc, glTF v top-left) | Authored per-loop UVs in `build.py`; runtime samples CanvasTexture with `flipY=false`, DOM-pinned windows, fresnel glass | No API to assign arbitrary UVs; `unwrap()` gives LSCM atlas UVs, not 0..1 screen maps; open single-sided screen meshes are rejected by strict watertight checks (need thin solids or `--no-strict`) | **Blocker for pure Sculta authoring; workaround via custom post-process** | Custom GLB post-process injects/replaces 4 runtime meshes with exact UV0; or keep screen meshes authored externally (~0.5–1 d) |
| Runtime-tinted materials (`kbd_accent`, `paddle_glyphs`, `cat_body/head/tail`) | Baked neutral-grey albedo; runtime multiplies by `tint / tintBase`; node names drive `tintedMaterial` | Separate named parts/nodes are natural in Sculta; flat color values in prototype must become neutral-grey bake; names preserved | **Node contract native; albedo bake companion** | Separate parts + atlas bake; runtime unchanged; ~0.5 d formatting plus bake parity |
| Rig / cat pose animation | Runtime animates 4 pivots: `desk_rig.position.y`, `fan_blades` local Z spin, `cat_head` neck pivot, `cat_tail` pivot; no GLTF animation/clips used | No skins/keyframes needed; hierarchy + static pivots authorable via `group(path, pivot=(...))`; `load_scene()` clears all non-`__geo` TRS/pivots, so import/export route breaks runtime motion | **Native if authored with group pivots; blocked through round trip** | Re-author pivots explicitly; validate manifest pivot values (desk_rig y=0.74, fan hub, neck/tail); ~1–2 d checks |
| Cameras from Blender (`cam_wide`, `cam_desk`) | 2 perspective cameras in GLB; runtime `camPose()` traverses GLB camera nodes | Sculta drops cameras on import and does not export cameras | **Companion/custom post-process** | Inject camera nodes from `dims.py`/manifest after export, or patch runtime to read manifest `cameras`; ~0.5 d |
| Meshopt / quantization / unlit / size budget | `optimize.ts`: weld, dedup, reorder, quantize 14/12/8, `EXT_meshopt_compression` required, `KHR_materials_unlit`, child `<name>__geo`; 250 KB budget | Sculta exports uncompressed float32 PBR (284.7 KB already for 6.1k tris vs 249.5 KB production 26.8k tris); no meshopt/quantization/unlit extension | **Custom/companion optimization stage required** | Adapt existing `optimize.ts` to Sculta output while preserving node/pivot contract + budgets; ~1–2 d, test budget at full 26.8k tris |
| Geometry / modeling itself | `build.py` 2,305 lines: bevels, weighted normals, sweeps, cat tubes, room, props | Boxes, cylinders, extruded 2D polygons, loft, sweep, tube, CSG, bevel, strict watertightness all native and fast | **Native** | Core mechanics already prototyped (~1 d for 55 parts); full parity/detail port estimated 5–8 dev-days |

## 4. Recommendation

**Do not do a pure last-one-out Sculta rewrite.** The scene's value is mostly its baked look (procedural materials + day/night lighting/AO + atlas UV layout + runtime screen/glow/tint layers), which Sculta deliberately leaves to companions (`docs/reference/language-and-formats.md`).

Recommended path, lowest visual risk:

1. **Sculta owns procedural geometry + hierarchy** (`scene/sculta/desk.sculta` ported to full scene or kept beside existing Blender build for comparison). Use `group(path, pivot=(x,y,z))` for `desk_rig`, fan hub, cat neck/tail, screens, decals.
2. **Keep headless Blender/Cycles only as offline companion** for smart UV unwrap/weighted packing, procedural materials, day/night 4096/512 bake + AO + denoise + edge fade, and poster/check renders. Metal/steel/laminate geometry port does not need Blender authoring.
3. **Small custom GLB post-process** before `finalize.py`: inject exact runtime UV0 quads/strips (`screen_laptop`, `screen_monitor`, `ring_glow`, `kbd_glow`, `laptop_kbd_glow`, `window_sky`, shadows), inject `cam_wide`/`cam_desk` cameras, preserve pivots/names, apply neutral-grey tinted-atlas UVs, then run adapted `optimize.ts` (meshopt+quantize+unlit, `<name>__geo` layout) and enforce the 250 KB budget / 40k tris cap.
4. **Gate parity** with existing `scene/check.py`, `scene/finalize.py` budgets, manifest validation and pixel-compare posters against the current hashed assets; runtime `src/scene` should need no contract changes.

Rough effort (one developer familiar with the repo):

- Geometry port and detailed fidelity (desk/laptop/monitor/room/server/props/cat): **5–8 dev-days**
- Companion UV/atlas/bake integration + tinted/neutral bake regions: **3–5 dev-days**
- Custom post-process (screens/cameras/shadows/pivots) + adapted optimize/budget: **2–3 dev-days**
- Validation, poster pixel-diff/visual iteration, budget fixes: **3–5 dev-days**
- Total: **13–21 dev-days (~3–4 weeks)**, dominated by geometry fidelity and re-bake/atlas parity.

Main risks / unresolved items:

- Geometry regression: prototype has 6.1k tris vs 26.8k production; laptop stand, fan grille, headphones/slides/gamepad, room/static, and beveled edge wear still need porting or keeping in Blender.
- Re-baking after geometry re-authoring can shift lightmap look; keep old Blender pipeline as reference/rollback until pixel-diff passes.
- `load_scene()` is not a viable migration path because it zeroes pivots/TRS and unlit materials; rebuild geometry in Sculta or author a dedicated converter that preserves node contract.
- Full Blender-free migration additionally needs a replacement procedural texture generator and lightmap/AO baker; that is **not recommended in the first migration** (estimated 4–8+ weeks, high risk).

## Evidence paths

- Production manifest: `public/scene/manifest.json`
- Prototype script: `scene/sculta/desk.sculta`
- Prototype runner: `scene/sculta/run.sh`
- Prototype preview: `docs/experiments/sculta-model/proto-quad.png`
- Blueprint SVG: `docs/experiments/sculta-model/proto-blueprint.svg`
- Prototype GLB: `docs/experiments/sculta-model/proto-desk.glb`
- Experiment scratch outputs (not committed): `/tmp/opencode/sculta-model/` (`desk-raw.glb`, `rt-scene.glb`, `rt-load.glb`, `tex2*.glb`, `inspect-raw.json`, `proto.json`, `timed.*`)
