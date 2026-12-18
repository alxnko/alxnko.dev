# Cat figurine geometry redesign (2026-12-18)

The desk cat was rebuilt from faceted low-poly bmesh pieces into a smooth matte desk
figurine while keeping the recognizable Meowerse silhouette: a chubby loaf on the fan
top with a larger raised rounded-diamond head, thicker rounded triangular ears, front
paws draping over the bezel, a tucked hind haunch, and the wrapped forward tail.

## Geometry changes

Production geometry lives in `scene/build.py::build_cat` and shares constants from
`scene/dims.py::CAT`; the Sculta experiment mirrors it in `scene/sculta/generate.ts`.

| Part | Before | After |
| --- | --- | --- |
| Body | 8 arc sections × 9-vertex arch, flat bottom, angular dorsal groove, flat cap fans; 3 sphere/6-gon tubes | 22 arc sections × 24-vertex superellipse (p=2.25) shell, closed rounded rump/chest poles, chubby shoulders and soft settled belly following the fan arc |
| Front paws | 2 × 6-sided faceted tubes with pointed cone tips | 2 × 12-sided Catmull-swept smooth limbs (4 control points, rounded hemispherical wider paw ends), slightly different lengths/y offsets for natural asymmetry |
| Hind leg | 6-sided faceted tube | 12-sided soft rounded haunch/foot tucked into the flank |
| Head | 8-sided octagonal diamond + 8-sided face/back rings + nose, faceted | 10 × 18 smooth superellipse loft along the gaze axis (p=1.5 rounded-diamond profile, px=2.2), fuller cheeks, +12% width/height and raised 5 mm while keeping the old neck pivot fixed |
| Ears | 2 × right-triangle 4-vertex prisms | 2 × 10-sided rounded triangular lofts with thicker embedded bases, slanted outward and hemispherical rounded tips |
| Face | None | Variant B default: two subtle closed-eyelid relief arcs (6-sided rounded tubes, same material); `--cat-face smooth` omits them for a faceless head |
| Tail | 6-sided faceted tube with cone tip | 12-sided continuous curved tapered tube (8 controls) with rounded hemispherical tip, wrapped around the hip and forward along the front edge |
| Shading / material | Flat shading, roughness 0.4, bevel 0, edge wear 0.25 | Smooth shading (75° auto-smooth angle), matte figurine roughness 0.60, 1.2 mm shading bevel, softer edge wear 0.18; still one shared baked-neutral `cat` material (runtime `rgb` tint unchanged) |

`build_cat` runs `_cat_check()` on every cat mesh and fails the build if any edge is
open/non-manifold or the signed volume is non-positive (outward normals). Current raw
shells: `cat_body` 1,650 tris / 833 verts (601.8 cm³), `cat_head` 936 tris / 478 verts
(108.8 cm³, default sleep face), `cat_tail` 238 tris / 121 verts (34.9 cm³) — **2,824
tris total** (2,608 with `smooth` face). All production cat meshes are closed shells;
dry clay renders are in `docs/audit-assets/2026-12-18-cat-redesign/`.

### Preserved contract

- Node names `cat_body`, `cat_head`, `cat_tail`; hierarchy
  `desk_rig > cat_body > (cat_head, cat_tail)`.
- Pivots/extras unchanged: `cat_head` origin at the neck `[-0.44671, 0.24489, 0.27785]`,
  `cat_tail` origin at the tail base `[-0.58323, 0.15185, 0.2752]`, body origin
  `[-0.487, 0.197, 0.25]`, `headForward = [0.7154, 0.1045, 0.6908]`, extras
  `pivot_at=neck|tail_base`, `forward`, `smooth_angle=75`, `bake=true`.
- One `baked` unlit atlas material role per node, shared neutral albedo, shared runtime
  `catMat` tint (`manifest.nodes.tint` keeps `cat_body`, `cat_head`, `cat_tail`).
  Runtime UV0 atlas islands are preserved; no new runtime dependencies or rig.
- Head AABB grows from the old 61 mm height to ~71 mm including ears, with head top at
  world Y ≈ 1.039 m (raised >5 mm). Body/head/tail world AABBs (glTF Y-up):
  body `[-0.600, 0.884, 0.229]..[-0.427, 0.993, 0.337]`,
  head `[-0.479, 0.968, 0.245]..[-0.417, 1.039, 0.308]`,
  tail `[-0.595, 0.868, 0.267]..[-0.505, 0.949, 0.334]`.

## Face variants

Review preference was variant B: subtle closed sleeping eyes rather than a faceless
head (A) or interactive/open eyes requiring material/rig complexity. Variant B is the
default. Both variants use the same neutral tinted material and geometry-only relief:

- `blender -b --factory-startup -P scene/build.py -- --out <blend> --cat-face smooth`
  builds the faceless variant.
- `CAT_FACE=smooth bun scene/sculta/generate.ts` regenerates the Sculta experiment
  without eye arcs (default is `sleep`).

Comparison renders: `docs/audit-assets/2026-12-18-cat-redesign/face-variants.jpg`
(rows: front and 3/4; left: sleep default, right: smooth) and `face-sleep.jpg` /
`face-smooth.jpg`.

## Production pipeline and budgets

Regenerated with the full release profile (`SCENE_PROFILE=release bash scene/run.sh`,
OptiX Cycles 4096 / 512 samples, day + night atlases, posters, `og.png`, check/publish).
To fit the new smooth vertex count inside the existing 250 KiB GLB cap without relaxing
budgets, `scene/optimize.ts` now quantizes UVs to 10 bits (positions remain 14 bits;
max UV step 4 texels on the 4096 master), and `scene/bake.py` smart-projects the smooth
cat at 88° instead of 66° to reduce UV seam vertex splits. Existing meshopt/unlit roles
and draw-call count are unchanged.

| Asset / stat | Before | After |
| --- | ---: | ---: |
| `desk.<hash>.glb` bytes (budget 256,000) | 249,032 | 252,740 |
| Total unique-mesh tris (budget 40,000) | 26,776 | 29,160 |
| Total verts | 27,654 | 29,186 |
| Cat tris (body / head / tail) | 440 (294 / 64 / 82) | 2,824 (1,650 / 936 / 238) |
| Atlas day 2048 / 1024 WebP | 163,362 / 72,012 | 171,196 / 75,638 |
| Atlas night 2048 / 1024 WebP | 356,824 / 115,862 | 426,264 / 122,844 |
| Poster day 1600 / 800 AVIF | 84,273 / 41,911 | 81,631 / 43,382 |
| Poster night 1600 / 800 AVIF | 72,364 / 34,812 | 71,247 / 34,001 |
| `og.png` | 681,114 | 679,504 |

## Sculta experiment

`scene/sculta/generate.ts` now emits smooth cat geometry matching the new pose:
7 overlapping oriented ellipsoid loaf lobes + hind haunch, 12-sided swept/tube front
paws with rounded end caps, lofted rounded-diamond head with optional eye arcs, rounded
triangular ear lofts, and a 12-sided tapered tail sweep with rounded tip. Part names,
counts (265 parts / 261 mapped), node mapping, hierarchy, extras and runtime UV proxies
are preserved. `bash scene/sculta/run.sh` regenerated all committed artifacts and
`scene/assembly/desk.spec.json`; strict Sculta eval is watertight 265/265 and parity has
0 contract issues with max world AABB delta 3.80 mm (`cat_body` ellipsoid approximation;
head 0.77 mm, tail 0.95 mm). Sculta cat tris: body 1,998, head 1,196, tail 376 (within
the 2,500–5,000 experiment target; see `docs/experiments/sculta-parity.md`).

## Validation

- `bun run test` (includes new `tests/unit/scene/cat-figurine.test.ts` guarding GLB
  hierarchy/pivots/extras, single-primitive baked material sharing, tint contract,
  tris, budgets and world AABBs; plus existing scene/Sculta/budget guards).
- `SCENE_PROFILE=release bash scene/run.sh` — build/bake/export/optimize/screens/posters/
  finalize/check/publish all passed; `_cat_check` verified closed manifold shells and
  outward normals.
- `bash scene/sculta/run.sh` — strict eval 265/265 watertight, parity contract clean,
  visual-metadata regenerated.
- `bun run lint` / build/CSP/budget gates (see final commit evidence in PR/worker report).

## Limitations / residual review

- Eyes are same-material geometric relief; they read as subtle eyelid lines under the
  baked light/AO, not dark separate-material eyes, by design (keeps one neutral tinted
  cat material and no rig/material split).
- Head/ears are intentionally larger and rounder than the old faceted mark; the diamond
  inspiration is a soft superellipse outline rather than hard facets.
- Sculta remains a geometry/contract experiment approximation (no atlas UV/bake); its
  cat is smoother but higher-tri than production and uses primitive approximations.
- Lower-precision UV quantization and cat UV seam reduction were budget tradeoffs; a
  visual check of the final day/night posters and in-app scene on desktop/mobile is
  still the acceptance step for any seam/shift concern.
