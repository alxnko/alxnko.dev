# Neko on the fan · current production contract

The figurine rests across the fan with a hooked tail, a hanging mitten and a
raised paw. Both front paws widen at the toes. The cream muzzle is a single
23 × 6 × 12.5 mm ellipsoid (radii). The sleeping arcs, nose and mouth stay
fixed on the head. Eye domes with catchlights scale open independently.

- Keep `desk_rig > cat_body > (cat_head, cat_tail)`. The head carries
  `cat_ear_l`, `cat_ear_r`, `cat_eye_l` and `cat_eye_r`.
- In glTF rig coordinates the body origin is [-0.487, 0.197, 0.25], neck
  [-0.46235, 0.22522, 0.28546], tail base [-0.55101, 0.219, 0.24366] and
  head forward [0.3492, 0.2054, 0.9143]. Preserve the feature frames,
  75° smoothing and axial lighting for head and tail.
- Each node has one baked primitive. The atlas stores light on 50% linear
  grey for the entire cat. The Blender `Resin` corner layer
  stores fixed pigments in `COLOR_0.rgb` and their coverage in alpha. Zero
  selects the coat. One preserves cream, peach, dark features and catchlights.
  Only paws and tail interpolate, over 19 mm along the swept centreline.
  Posters and runtime mix the same two linear pigments. A 4 mm spatial
  filter smooths the baked light across the shoulder and paw shells.
- The shader doubles the neutral sample and multiplies it by the selected
  linear pigment. Default and off use the scene jade token. Other colours
  keep the fill hue in OKLCH, constraining lightness and chroma to leave
  room for the lighting and the lighter paws.
- The headphones retain the 88-point oval shells and swept band. The foam
  now rolls out to a 38.4 mm vertical radius before compression. A single
  inset trim line separates the cap from the ivory housing. The apricot pads
  and inset paw prints pick up the gamepad and the mint desk accessories.

The following December 18 notes describe an earlier model. The current
geometry and material checks live in `tests/unit/scene/cat-figurine.test.ts`.

## Archive · Desk cat figurine v2 + polished props (2026-12-18 scene polish)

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
  `dn=nr=0.24`, 4D box smoothing radius 1). The bin origin is the per-selection
  radial/axial minimum, and the 4D smoothing is zero-padded: bins outside the grid
  contribute nothing, so radial-min/max, axial-min/max and opposite-normal boundary
  bins never wrap into each other. Yawing the part about the pivot therefore maps
  every texel into the same invariant field; no rest-pose azimuthal shadow can rotate
  with it. Local shape/crease variation and bottom contact remain through the
  radial/axial/normal dimensions and are averaged across angle only.
- `fan_blades` keeps the existing `radial_average()` around the fan hub (0.0015 m
  radius/facing bins).
- `bake-info.json` and `manifest.bake.movingLight` record the mode, axis, nodes,
  grid, and per-rig texel/bin counts plus before/after within-bin luminance spread.
  `spreadBefore` is the RMS luminance spread within a bin at rest; `spreadAfter` is a different metric (max RGB difference after a 0.7 rad yaw, not a smoothness measure). Release run: day head `0.23613` / `7.7e-6`; see `manifest.bake.movingLight.stats` for the rest. `bake.py`
  asserts non-empty masks. The smoothed bin field is read back with **quadrilinear
  interpolation** (a nearest-bin lookup left visible contour rings on the head: the
  banding seen on the forehead), so the result is continuous in the invariant
  coordinates. `spreadAfter` is now the measured yaw residual: every texel is rotated
  0.7 rad about the pivot axis and re-evaluated, the max difference must stay below
  `1e-4`.
- Unit guards: `tests/unit/scene/cat-figurine.test.ts` checks the manifest metadata;
  `scene/assembly/visual-metadata.ts::axialAverageLight` is a port of the **nearest-bin**
  version (per-selection `r0`/`z0` bin origin plus zero-padded, non-wrapping smoothing;
  it does not interpolate yet, so the experimental Sculta compositor would still show
  contour rings until it is updated) with synthetic
  boundary-bin (`r`/`z`/normal extremes, `smooth=1`) and origin-parity tests in
  `tests/unit/scene/visual-metadata.test.ts`.

## Props polish

- **Headphones** (QCY H3S, owner photos 4.jpg/6.jpg): wide swept rounded headband with a plush
  underside pad; per side one flat slider strut and one flat C-shaped yoke arm hugging the cup
  rim (the old crossing sleeves/metal sliders/hinge pins and polygonal yokes read as a zigzag);
  oval cups = rounded bowl shell + one outer plate (28-segment, smoother than the 24-segment original; the bullseye medallion and trim
  ring were removed because they made the cups read as stacked discs), set ~4 cm apart (was 1 cm,
  touching) with thick ring cushions (28x6). Cup smoothness matches the rest of the desk props and desk.glb stays under budget (243 KB; 28 segments is the most the byte budget allows, 32 gave 257 KB). Fixed a real band-path bug:
  the swept path was built from mirrored/reversed pieces and jumped across the opening, drawing two
  diagonal strips (the "X") inside the loop. `rest_pose()` now prefers well-supported convex-hull
  faces (COM margin >= 5% of the contact patch radius) so tiny off-axis hull slivers from
  rounded parts cannot win over the broad resting face; the COM is an unweighted vertex
  average (tessellation-biased approximation of the true volume centroid, documented in
  `rest_pose`) and the function asserts that at least one stable face exists. The
  headphones settle laid flat on the desk (up ≈ `(0, 0.986, -0.168)`, 4 hull vertices on
  the desk, 8.4 cm tall vs 14.4 cm for the old upright stack), with the slimmed trim ring
  flush so the cushions and band contact the desk. Guarded by
  `tests/unit/scene/headphones.test.ts`.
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
atlases, posters, `og.png`, check/publish) passes. Budget changes for the richer geometry:
`scene/bake.py` raises rest smart-project angle to 89.8° (and cat to 89°) so near-coplanar
faces share projections and UV seams split fewer vertices (desk_baked 20,285 → 17,495,
total 30,180 → 27,330 verts). `scene/optimize.ts` ships 16-bit UVs (1/65535 grid, the
widest KHR_mesh_quantization texcoord type; positions remain 14-bit). The earlier 9-bit
path collapsed 15,388/19,876 `desk_baked` and 3,183/4,258 `static` UV triangles; the
10-bit fallback still collapsed 13,640 `desk_baked`, 2,269 `static`, 196/300
`fan_blades`, 134/176 `kbd_accent` and 108/1,440 `cat_head` and lost 26.5%
`paddle_glyphs` area. At 16-bit all eight key nodes retain raw UV area within ±0.2%
and the added zero-area count is bounded by the raw sub-grid sliver count (a count
bound, not a triangle-by-triangle identity); nodes with no raw slivers add zero
collapse:
`cat_body` 0/2,042 zero (raw 0, slivers 0; area 99.9995%), `cat_head` 0/1,440 (0, 0;
100.0021%), `cat_tail` 0/218 (0, 0; 99.9975%), `desk_baked` 364/19,876 (raw 180,
slivers 652; 99.9975%), `static` 4/4,258 (0, 22; 99.9693%), `fan_blades` 32/300
(0, 62; 100.0787%), `kbd_accent` 0/176 (0, 0; 99.8524%), `paddle_glyphs` 0/204 (0, 0;
100.0036%). The GLB grows 242,348 → 254,856 B, still under the 256,000 B cap.
`manifest.stats.uv` records `rawZero`, `rawSlivers`, `rawArea`, `quantZero` and
`quantArea` per key primitive. `rawSlivers` is measured against the fixed shipped
16-bit grid, so lowering `UV_BITS` cannot inflate the allowance.
`tests/unit/scene/uv-fidelity.test.ts` requires the 16-bit grid, ±0.2% area error on
all eight nodes, `quantZero <= rawZero + rawSlivers`, and zero added collapse where
there are no sub-grid raw slivers; the grid/area/count assertions all reject the
10-bit baseline.

| Asset / stat | v1 smooth (2026-12-18 redesign) | v2 scene polish (release) |
| --- | ---: | ---: |
| `desk.<hash>.glb` bytes (budget 256,000) | 252,740 | 254,856 |
| Total unique-mesh tris (budget 40,000) | 29,160 | 30,534 |
| Total verts | 29,186 | 27,330 |
| Cat tris (body / head / tail) | 2,824 (1,650 / 936 / 238) | 3,700 (2,042 / 1,440 / 218) |
| Cat optimized verts (body / head / tail) | 1,133 / 711 / 193 | 1,687 / 1,155 / 165 |
| Atlas day 2048 / 1024 WebP | 171,196 / 75,638 | 171,954 / 74,112 |
| Atlas night 2048 / 1024 WebP | 426,264 / 122,844 | 436,996 / 115,038 |
| Poster day 1600 / 800 AVIF | 81,631 / 43,382 | 82,685 / 43,859 |
| Poster night 1600 / 800 AVIF | 71,247 / 34,001 | 71,958 / 34,389 |
| `og.png` | 679,504 | 682,164 |

## Sculta experiment

`scene/sculta/generate.ts` keeps all 265 source parts and 261 mapped parts; the cat
tail and fan-blade definitions were updated to the fuller tail controls and 4×4
cambered blade grid. `bash scene/sculta/run.sh` regenerates committed artifacts +
`scene/assembly/desk.spec.json`; strict eval remains 265/265 watertight and parity has
0 contract issues; production reference is now 254,856 B / 27,330 verts and assembled
Sculta is 119,876 B / 25,132 manifest tris / 14,206 verts (47.0% bytes, 82.3% tris,
52.0% verts). Max world-AABB delta 2.4 mm (`cat_body` lobe approximation), tail
2.2 mm, head 0.37 mm, `desk_baked` 0.37 mm, `static` 1.02 mm. Cat head/body remain
Sculta approximations (see `docs/experiments/sculta-parity.md`).

## Validation

- `python3 -m py_compile scene/*.py ...`
- `SCENE_PROFILE=release bash scene/run.sh` — build/bake/export/optimize/screens/
  posters/finalize/check/publish pass; OptiX RTX 5050, cycles+denoise 365.3 s (512
  samples, 4096 atlas), `_cat_check` verifies every shell.
- `bash scene/sculta/run.sh` — strict eval + parity + metadata regenerated (issues []).
- `bun run test` (521 tests / 39 files), `bun run lint` (0 errors, 0 warnings, 1
  pre-existing hint), `bun run build`, `bun run budget` (desk.glb 248.9 KB, lazy 3D
  169.4/170.0 KB), `bunx playwright test tests/e2e/cat.spec.ts --workers=1` (17 passed,
  1 intentional mobile skip).
- Visual review: `docs/audit-assets/2026-12-18-scene-polish-v2/` refreshed after the
  16-bit UV/rest-pose re-bake (`compare-clay-cat.jpg`, `compare-clay-props.jpg`,
  baked day/night closeups from the new release posters, refreshed live-GPU desktop/
  mobile rest/extreme app shots).

## Limitations / notes

- Dark features are darkened neutral albedo multiplied by the runtime cat tint, so
  eyes/nose/mouth/inner ear/tail tip read as deep green/charcoal in the tinted theme
  (not pure black) and stay dark in `rgb off` (own cat colour).
- `face="sleep"` is the default detailed face; `--cat-face smooth` omits the nose,
  mouth, eye/lash and eyelid reliefs (muzzle pads/ears remain) for the faceless variant.
- Axisymmetric averaging is exact only for yaw about the vertical pivot (`constrainGaze`
  allows ±40° yaw, +6°/-14° elevation pitch). Runtime pitch and the meow's up to 14°
  tilt/roll about the gaze axis change the axial-height/normal bins, so they leave a
  bounded shading residual (local baked light shifts instead of a static-pose shadow
  band rotating with the part).
- Sculta remains a geometry/contract approximation: its cat uses primitive lobes,
  simple inner-ear/horn forms and no baked atlas; parity deltas are measured in the
  committed parity report.
