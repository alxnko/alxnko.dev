# Desk cat figurine v2 + polished props (2026-12-18 scene polish)

The desk cat was rebuilt again from the first smooth "balloon" pass into a sculpted,
recognizable matte figurine, and the other visible desk props were brought up to the
same finish. Lighting for the yawing head and tail is now baked rotation-invariantly so
rest-pose scene shadows cannot rotate with them.

## Cat geometry (v2)

Production geometry lives in `scene/build.py::build_cat`; dimensions remain in
`scene/dims.py::CAT`. The Sculta experiment mirrors the main forms in
`scene/sculta/generate.ts`.

| Part | v1 smooth figurine | v2 sculpted polish |
| --- | --- | --- |
| Body | 1 × 22×24 loaf, 2 plain tube paws, 1 small tube hind leg, 1 tube tail | 17×20 superellipse loaf with waist/shoulder shaping (22 closed shells): 2 bent 5-control front limbs with wider paws + 3 rounded toe lobes and dark toe-seam grooves each; rounded haunch ellipsoid + tucked hind paw/toes; chest bib ellipsoid + 3 blunt ruff lobes; body volume 670.8 cm³ |
| Head | 10×18 rounded-diamond loft + 2 relief eye tubes | 10×16 rounded-diamond loft, 2 wider dished rounded-triangular ears with darker inner-ear lining, 2 muzzle pads + chin, dark rounded-triangle nose, dark `w` mouth line, closed sleeping dark lash arcs + same-material upper eyelid ridges (13 closed shells, 107.8 cm³) |
| Tail | 12-sided tapered sweep, 8 controls | 10-sided fuller 9-control sweep with rounded tip and darker last ~16% tip accent (1 closed shell, 49.9 cm³) |
| Detail albedo | one neutral material only | build-time neutral-grey `cat_dark` (#3b3b3b), `cat_inner` (#747474), `cat_tip` (#a6a6a6) baked into the same atlas; runtime still has one shared `baked` material per node and the existing `cat` tint multiply |
| Shading | smooth 75°, bevel 1.2 mm, AO edge wear | smooth 75°, bevel, edge wear; every shell checked closed/manifold/outward individually (not just the merged volume) |

`_cat_check` now splits the mesh into connected shells and requires each shell to be
closed, manifold and has positive signed volume, then checks the total. Current raw
shells: `cat_body` 2,042 tris / 1,065 verts, `cat_head` 1,440 tris / 746 verts,
`cat_tail` 218 tris / 111 verts — **3,700 tris total** (optimized GLB: body 1,687,
head 1,155, tail 165 verts; single primitive + `baked` material per node, all sharing
material index 0).

### Preserved contract

- Node names `cat_body`, `cat_head`, `cat_tail`; hierarchy
  `desk_rig > cat_body > (cat_head, cat_tail)`.
- Pivots/extras unchanged: `cat_body` origin `[-0.487, 0.197, 0.25]`, `cat_head`
  neck pivot `[-0.44671, 0.24489, 0.27785]`, `cat_tail` tail-base pivot
  `[-0.58323, 0.15185, 0.2752]`, `headForward = [0.7154, 0.1045, 0.6908]`,
  `pivot_at=neck|tail_base`, `forward`, `smooth_angle=75`, `bake=true`.
- One runtime `baked`/unlit material role per cat node with the shared neutral atlas
  albedo and the shared `catMat` tint; `manifest.nodes.tint.nodes` still includes the
  three cat nodes. Dark inner ear/nose/eyes/mouth/tip are neutral albedo darkening in
  the atlas, not extra runtime materials or draws.
- World AABBs (glTF Y-up): body `[-0.5994, 0.8836, 0.2283]..[-0.4257, 0.9935, 0.3388]`,
  head `[-0.4781, 0.9673, 0.2460]..[-0.4172, 1.0393, 0.3078]`,
  tail `[-0.5990, 0.8626, 0.2660]..[-0.5045, 0.9559, 0.3389]`.

## Moving-part lighting bake

`scene/bake.py` still excludes moving parts from casting (`moving_no_cast()`), but
that alone left the baked rest-pose light/contact AO sitting on `cat_head` and
`cat_tail`, so a static dark band rotated with them. The fix is an explicit
rotation-invariant bake:

- Distinct flag-pass group codes identify `cat_body` (0.30), `cat_head` (0.32),
  `cat_tail` (0.34) and `fan_blades` (0.90), away from room (0) and decal (0.5/0.75).
- After the AO-composited light map is loaded per rig, `axial_average()` replaces each
  `cat_head` / `cat_tail` texel with the mean light/AO of all texels in the same
  rotation-invariant bin: radial distance from the node's vertical pivot axis, axial
  height, normal axial component and normal radial component (`dr=dz=0.003 m`,
  `dn=nr=0.24`, 4D box smoothing radius 1). Yawing the part about the pivot therefore
  maps every texel into the same invariant field; no rest-pose azimuthal shadow can
  rotate with it. Local shape/crease variation and bottom contact remain through the
  radial/axial/normal dimensions and are averaged across angle only.
- `fan_blades` keeps the existing `radial_average()` around the fan hub (0.0015 m
  radius/facing bins).
- `bake-info.json` and `manifest.bake.movingLight` record the mode, axis, nodes,
  grid, and per-rig texel/bin counts plus before/after within-bin luminance spread.
  Release run (4096 atlas): day head spread `0.23592 → 3e-8`, tail `0.05653 → 2e-8`;
  night head `0.05761 → 1e-8`, tail `0.01726 → 0`. `bake.py` asserts non-empty masks and
  zero post-average spread.
- Unit guards: `tests/unit/scene/cat-figurine.test.ts` checks the manifest metadata;
  `scene/assembly/visual-metadata.ts::axialAverageLight` is a tested port with a
  synthetic yaw-invariance test in `tests/unit/scene/visual-metadata.test.ts`.

## Props polish

- **Headphones**: wide swept rounded headband with plush underside pad; slider
  sleeves, metal slider strips, hinge blocks/pins and C-shaped yokes with pivot bosses;
  layered oval cups (rounded bowl shell, outer plate, concentric medallion, trim ring);
  thick oval-ring cushions with inner baffles. 2,920 tris vs the old 1,392-tri smooth
  blob; 24-segment smooth silhouettes. `rest_pose()` now prefers well-supported convex-hull
  faces (COM margin >= 5% of the contact patch radius) so tiny off-axis hull slivers from
  rounded parts cannot win over the broad resting face; the headphones settle laid flat on
  the desk (up ≈ `(0, 0.986, -0.168)`, 4 hull vertices on the desk, 8.4 cm tall vs 14.4 cm
  for the old upright stack), with the slimmed trim ring flush so the cushions and band
  contact the desk. Guarded by `tests/unit/scene/headphones.test.ts`.
- **Gamepad**: same DS4-style body, now 3,050 tris with smoother sticks/caps, welled
  D-pad with centre hub, 14-segment face buttons with index dots, 20-segment wells,
  bevelled shoulders and light bar; small over-beveled parts were simplified to free
  budget.
- **Mouse**: 22×8 smooth hemi shell, 20-segment base seam ring, smooth 20-segment
  scroll wheel with rubber tread ring, slim DPI pill.
- **Fan**: 48-segment housing/bezel, rolled rear lip, finely segmented front grille
  rings and spokes, smooth hub cap/disc/button, rounded-profile U bracket and chamfered
  rounded base plate; 4×4 cambered/twisted 5-blade rotor (replacing flat 3×2 sheets)
  still radial-averaged at bake.
- **Monitor/stand**: rounded chamfered stand base; smooth panel/back-housing bevels
  and ring kept; **laptop/laptop stand**: 20-segment hinge, smoother stand tubes/bolts,
  silicone pads/feet preserved; **keyboard**: chamfered case/rim/knobs kept, keycaps
  remain the tapered tilted 8-corner sculpted caps (their sub-millimetre inner dish
  ring was dropped to make GLB room for the richer cat/props); **desk/paddle/server/
  slides** were already smooth bevelled forms and keep their materials/details.

## Production pipeline and budgets (release profile)

`SCENE_PROFILE=release bash scene/run.sh` (OptiX Cycles 4096/512, OIDN CUDA, day/night
atlases, posters, `og.png`, check/publish) passes. Budget changes needed to fit the
richer geometry with no visible atlas shift: `scene/bake.py` raises rest smart-project
angle 66° → 85° and cat angle 88° → 89° (fewer UV seam splits) and `scene/optimize.ts`
quantises UVs to 9 bits (max ~4 texels at the 2048 runtime atlas, ~2 at 1024, with
extended bake margins); positions remain 14-bit.

| Asset / stat | v1 smooth (2026-12-18 redesign) | v2 scene polish (release) |
| --- | ---: | ---: |
| `desk.<hash>.glb` bytes (budget 256,000) | 252,740 | 254,316 |
| Total unique-mesh tris (budget 40,000) | 29,160 | 30,534 |
| Total verts | 29,186 | 30,180 |
| Cat tris (body / head / tail) | 2,824 (1,650 / 936 / 238) | 3,700 (2,042 / 1,440 / 218) |
| Cat optimized verts (body / head / tail) | 1,133 / 711 / 193 | 1,687 / 1,155 / 165 |
| Atlas day 2048 / 1024 WebP | 171,196 / 75,638 | 185,866 / 79,412 |
| Atlas night 2048 / 1024 WebP | 426,264 / 122,844 | 430,808 / 121,464 |
| Poster day 1600 / 800 AVIF | 81,631 / 43,382 | 82,721 / 43,554 |
| Poster night 1600 / 800 AVIF | 71,247 / 34,001 | 72,266 / 34,238 |
| `og.png` | 679,504 | 682,470 |

## Sculta experiment

`scene/sculta/generate.ts` keeps all 265 source parts and 261 mapped parts; the cat
tail and fan-blade definitions were updated to the fuller tail controls and 4×4
cambered blade grid. `bash scene/sculta/run.sh` regenerates committed artifacts +
`scene/assembly/desk.spec.json`; strict eval remains 265/265 watertight and parity has
0 contract issues; max world-AABB delta 2.4 mm (`cat_body` lobe approximation), tail
2.2 mm, head 0.37 mm, `desk_baked` 0.37 mm, `static` 1.02 mm. Cat head/body remain
Sculta approximations (see `docs/experiments/sculta-parity.md`).

## Validation

- `python3 -m py_compile scene/*.py ...`
- `SCENE_PROFILE=release bash scene/run.sh` — build/bake/export/optimize/screens/
  posters/finalize/check/publish pass; OptiX RTX 5050, cycles+denoise 362.7 s (512
  samples, 4096 atlas), `_cat_check` verifies every shell.
- `bash scene/sculta/run.sh` — strict eval + parity + metadata regenerated.
- `bun run test`, `bun run lint`, `bun run build`, `bun run budget`,
  `bunx playwright test tests/e2e/cat.spec.ts --workers=1`.
- Visual review: `docs/audit-assets/2026-12-18-scene-polish-v2/` (`compare-clay-cat.jpg`,
  `compare-clay-props.jpg`, before/after closeups, baked day/night including
  `after-baked-headphones-{day,night}.jpg`, desktop/mobile in-app rest/extreme shots).

## Limitations / notes

- Dark features are darkened neutral albedo multiplied by the runtime cat tint, so
  eyes/nose/mouth/inner ear/tail tip read as deep green/charcoal in the tinted theme
  (not pure black) and stay dark in `rgb off` (own cat colour).
- `face="sleep"` is the default detailed face; `--cat-face smooth` omits the nose,
  mouth, eye/lash and eyelid reliefs (muzzle pads/ears remain) for the faceless variant.
- Axisymmetric averaging is exact for yaw around the vertical pivot; small runtime
  head tilt about the gaze axis still rotates the local shading field by that small
  angle, matching a rigid baked figurine without any static-pose band.
- Sculta remains a geometry/contract approximation: its cat uses primitive lobes,
  simple inner-ear/horn forms and no baked atlas; parity deltas are measured in the
  committed parity report.
