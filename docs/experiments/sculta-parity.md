# Sculta desk + room geometry parity — `exp/sculta-visual-parity`

Branch `exp/sculta-visual-parity` from `origin/main` (`4cd0416`, after PR #34).
Production reference: `public/scene/manifest.json` version `c58033e8`,
`public/scene/desk.c58033e8.glb` (249,032 B, 26,776 unique-mesh tris, 27,654
verts). No production asset, `scene/build.py` or `scene/run.sh` was changed;
production assets are read-only reference inputs. No Blender-free cutover is
claimed.

## TL;DR

- **Full desk + room parametric coverage is authored in Sculta.** The canonical
  spec (`scene/assembly/desk.spec.json`) + `design/tokens.json` drive
  `scene/sculta/generate.ts`, which emits 265 named Sculta parts (`desk.sculta`
  + `desk.parts.json`). 261 parts map into 10 contract targets; 4 preview-only
  parts are ignored because the assembler generates exact runtime geometry from
  the spec. The room, window frame/sashes/sill, radiator, skirting, socket,
  conduit, server, gamepad, headphones, slides, laptop stand, monitor, keyboard,
  fan details and cat are all present.
- **Contract shape matches production exactly.** Assembled optimized GLB:
  **107,548 B, 21,976 unique GLB tris (manifest stats; node-sum 22,024), 12,626
  unique GLB verts (node-sum 12,658), 71 nodes / 37 contract nodes / 34 mesh
  nodes / 30 meshes, 8 unlit role materials, 2 cameras, 26/26 node extras
  preserved**. Versus production: **43.2% GLB bytes, 82.1% triangles (parity
  node-sum), 45.7% verts**.
- **Geometry fidelity slice improved:** twisted 4×3 fan blade sheets (exact 44
  tris/blade, AABB delta **5.15 → 0.03 mm**), sculpted OEM-style keyboard
  keycaps (accent 160 → 352 tris vs 304, X/Z footprint exact, 0.80 mm residual
  top-tilt/Y delta), tuned low-poly cat
  body/head/tail (body 640 → 336 tris vs 294, AABB 3.88 → 0.03 mm; head 112 → 60
  vs 64, AABB 0.23 mm; tail swept along the exact `build_cat` path, 164 → 92 vs
  82, AABB 4.73 → 2.32 mm), and 44-tri/24-vert beveled LED boxes for all 8
  `led_*` nodes (0.4 mm bevel on `led_kbd`, 0.5 mm on `led_paddle`/`led_srv_*`;
  previously 12-tri boxes). Overall max world AABB delta **5.15 → 2.32 mm**
  (remaining worst: `cat_tail`).
- **Validation passes:** strict Sculta eval `ok=true` (committed
  `sculta-eval-summary.json`), 265/265 parts watertight, `NM=0`, `B=0`;
  parity report has **0 contract issues**, matching per-node material bindings
  and cameras, all 7 runtime UV nodes keep `TEXCOORD_0` (99/103 keyboard
  backlight tiles exact), 3 lit nodes keep `NORMAL`, LEDs match production
  topology/bounds.
- **New visual-metadata prototype:** `scene/assembly/visual-metadata.ts` writes
  committed `visual-metadata.json` with a deterministic weighted per-part
  lightmap atlas allocation (259 parts, Lightbaker experiment 4096×3580 atlas,
  coverage 0.4008; production `bake.py` masters are square 4096×4096 and
  `finalize.py` ships 2048×2048/1024×1024), plus tested ports of `scene/bake.py`
  radial blade averaging (world hub/axis) and shadow-decal content math (ratio,
  ramp, weighted-mask toroidal box blur, fade, outer piecewise sRGB encoding)
  with exact remaining gaps recorded in the artifact.
- **Headless visual comparison committed:** `compare-cam-desk.png` and
  `compare-cam-wide.png` (production vs assembled, neutral clay, identical glTF
  cameras, hidden hit/shadow proxies), regenerated for this geometry slice.
- **Remaining blockers are the same external bake/UV stage:** atlas
  `TEXCOORD_0` on 10 baked/shadow nodes, day/night atlas + procedural materials
  + AO/shadow decal content, and higher-fidelity sculpted sub-details. Blender
  stays the production reference.

## Reproduce

```bash
# full pipeline: generate -> strict Sculta GLB -> spec refresh -> assemble/optimize -> parity -> renders
bash scene/sculta/run.sh
# equivalent package script
bun run scene:sculta-parity

# tests
bun run test                                            # full unit suite
bunx vitest run tests/unit/scene/assembly.test.ts \
  tests/unit/scene/visual-metadata.test.ts              # parity guards + metadata math
bun run lint

# single steps if needed
SCULTA=${SCULTA_BIN:-sculta}
WORK=${SCULTA_WORK:-${TMPDIR:-/tmp}/sculta-parity}
mkdir -p "$WORK"
bun scene/sculta/generate.ts
"$SCULTA" eval --strict --scene --json --size 900 \
  --out "$WORK/desk-raw.glb" \
  --render docs/experiments/sculta-parity/sculta-preview.png \
  --draw "$WORK/desk-blueprint.svg" scene/sculta/desk.sculta > "$WORK/sculta-eval.json"
bun scene/sculta/eval-summary.ts "$WORK/sculta-eval.json" \
  docs/experiments/sculta-parity/sculta-eval-summary.json
bun scene/assembly/extract-spec.ts public/scene/manifest.json \
  public/scene/desk.c58033e8.glb scene/assembly/desk.spec.json
bun scene/assembly/assemble.ts --sculta "$WORK/desk-raw.glb" \
  --spec scene/assembly/desk.spec.json --out-dir docs/experiments/sculta-parity
bun scene/assembly/parity.ts public/scene/desk.c58033e8.glb \
  public/scene/manifest.json docs/experiments/sculta-parity \
  docs/experiments/sculta-parity/parity-report.json
bun scene/assembly/visual-metadata.ts --raw "$WORK/desk-raw.glb" \
  --spec scene/assembly/desk.spec.json \
  --out docs/experiments/sculta-parity/visual-metadata.json
```

`SCULTA_WORK` overrides scratch output (`${TMPDIR:-/tmp}/sculta-parity`),
`SCULTA_BIN` overrides `sculta` from `PATH` (tested with 0.4.8-dev), and
`SCULTA_SKIP_RENDER=1` skips the Playwright Chromium clay comparison.

### Committed experiment artifacts (`docs/experiments/sculta-parity/`)

| File | Bytes | Role |
| --- | ---: | --- |
| `desk.fadec438.glb` | 107,548 | assembled + existing `scene/optimize.ts` output (meshopt + quantised) |
| `manifest.json` | 17,727 | cloned production manifest with experiment GLB hash/stats/atlas refs |
| `assembly-report.json` | 8,367 | source-part accounting, generated/proxy breakdown, UV coverage |
| `parity-report.json` | 62,650 | production-vs-sculta per-node tris/verts/AABB/TRS/attrs/materials/extras + camera report |
| `visual-metadata.json` | 87,914 | weighted per-part atlas allocation metadata, blade/decal compositor params + exact gaps |
| `sculta-eval-summary.json` | 727 | committed deterministic summary of strict Sculta eval (265/265 watertight, 0 NM/boundary) |
| `sculta-preview.png` | 75,847 | Sculta software preview of the source geometry |
| `compare-cam-desk.png` | 205,487 | headless clay production-vs-Sculta from `cam_desk` |
| `compare-cam-wide.png` | 182,795 | headless clay production-vs-Sculta from `cam_wide` |

## 1. Inventory: production components/nodes vs Sculta builder coverage

Production source of truth: `scene/build.py` (desk, paddle, laptop, stand,
monitor, keyboard, pad, mouse, gamepad, fan, cat, headphones, slides, server,
room, decal, rig builders) and `public/scene/desk.c58033e8.glb`.

### Component-group coverage (what the parametric builder now models)

| Production area (`build.py`) | Contract target(s) | Sculta source parts in builder | Coverage / known approximation |
| --- | --- | --- | --- |
| Desk top, upper columns, collars, side rails, crossbar, motor housings, cable tray, feet, lower columns, levelers | `desk_baked` (`upper_*`, `rail_*`, etc.), `static` (`foot_*`, `lower_*`, `levelers`) | `desk_top`, `upper_*`, `collar_*`, `rail_*`, `motor_*`, `crossbar`, `tray_*`, `foot_*`, `lower_*`, `levelers` | Full major solids; bevels simplified to selected edges |
| Paddle keys/body/buttons/legends | `desk_baked`, `paddle_glyphs` | `paddle`, `paddle_btns`, `plab_1/2/3/up/down` | Text/triangle glyph geometry mapped; atlas UV gap |
| Laptop deck, keyboard well, 99-key deck + numpad + top row, grille/ribs, touchpad, rear/side vents, hinge, lid, lid panel, screen | `desk_baked`, ignored preview `screen_laptop` | `lap_base`, `lap_well`, `lap_keys_*` (grouped exact sizes), `lap_grille`, `lap_grille_ribs`, `touchpad`, `lap_vents_*`, `hinge`, `lid`, `lid_panel` | Layout/dimensions ported from `laptop_key_slots`; keycaps are bevelled boxes (no sculpted dish/taper) |
| Foldable laptop stand (rails, rubber strips/feet, hinges, lips, crossed scissor bars, bolts, front/rear tubes) | `desk_baked` | `ls_top_*`, `ls_pad_*`, `ls_bot_*`, `ls_feet_*`, `ls_hinge_*`, `ls_lip*`, `ls_xa/xb_*`, `ls_bolt_*`, `ls_tube_*` | Geometry previously missing; now modelled from `build_laptop_stand` formulas |
| 1500R ultrawide panel, back housing, stand neck/bracket/base, power LED, curved ring, glow, screen strip | `desk_baked`, `ring`, ignored previews `screen_monitor`/`ring_glow` | `mon_panel`, `mon_back`, `mon_led`, `stand_neck`, `stand_bracket`, `stand_base`, `ring` (closed 56×6 sweep), `screen_monitor`, `ring_glow` | Curved arc slabs; rounded panel corners/taper approximated; ring tris exact 672 |
| 96% keyboard case, rim, 99 keycaps (accent keys separate), knob plate, 3 small + 1 big knob | `desk_baked`, `kbd_accent` | `kbd_case`, `kbd_rim_*`, `kbd_keys_*`, `knob_plate`, `knobs_small`, `knob_big`; 6 `kbd_accent` groups | Layout ported from `KBD_ROWS`; keycaps now sculpted OEM loft (chamfered skirt, tapered/rear-shifted top, dish; 0.8 mm gap applied once, accent 352 vs 304 tris, X/Z footprint exact, 0.80 mm Y max delta); per-row top tilt omitted and closed underside adds 6 tris/cap |
| Pad, mouse shell/base/wheel, DS4-style gamepad (body, touchpad/gap, options, d-pad, face buttons, wells, sticks/caps/dishes, L1/L2, lightbar) | `desk_baked` | `pad`, `mouse_shell` (lofted hemisphere), `mouse_base`, `mouse_wheel`, `gp_*` (17 parts) | Major geometry now present; mouse/gamepad use primitives/lofts instead of custom bmesh |
| Fan housing, rear lip, bezel, rear disc/grille rings, motor, 9 front grille rings, 4 spokes, cap/disc/button, hub, U bracket/base plate/arms/pivots, 5 blades, ring, display | `desk_baked`, `fan_blades`, `fan_ring`, generated `fan_display` | `fan_housing`, `fan_lip_back`, `fan_bezel`, `fan_rear`, `fan_rgr_*`, `fan_motor`, `fan_gr_*`, `fan_spoke_*`, `fan_cap`, `fan_disc`, `fan_button`, `fan_arm_*`, `fan_bracket_bottom`, `fan_plate`, `fan_blade_0..4`, `fan_ring` | Bracket uses box approximation of swept U; blades now exact 4×3 twisted `sheet` grid from `build_fan` (44 tris each, 220 tris, AABB 0.03 mm); ring exact 448 tris |
| Cat loaf body, rump/chest/paws, head, 2 ears, wrapped tail | `cat_body`, `cat_head`, `cat_tail` | `cat_body`, `cat_rump`, `cat_chest`, `cat_paw_0/1`, `cat_head`, `cat_ear_0/1`, `cat_tail` | Lower-poly ellipsoid loaf/paws tuned to `build_cat` bounds (336 vs 294 tris, AABB 0.03 mm), octagonal head + 4-gon ears (60 vs 64 tris, AABB 0.23 mm), tail swept along exact `build_cat` arc path with 6-gon profile/tip (92 vs 82 tris, AABB 2.32 mm); still not the exact loft/spine-groove/bmesh topology |
| QCY H3S headphones (band, pad, sliders, shells, cushions) | `desk_baked` | `hp_band`, `hp_pad`, `hp_slider*`, `hp_cup*`, `hp_cush*` | Arc tube + oval cylinders laid sideways; simpler than hull rest-pose mesh |
| Two shark slides (sole, head, mouth, eyes, dorsal/pectoral fins, tail, teeth) | `static` | `slide0_*`, `slide1_*` (14 parts) | Simplified primitives; extents match ~0.11 × 0.28 m, no superellipse loft/teeth rows |
| Server body/front/ears/bays/handles/slots/power | `static` | `srv_body`, `srv_front`, `srv_ear_*`, `srv_bay*`, `srv_bayh*`, `srv_slots`, `srv_power` | Major geometry present; LEDs generated from spec |
| Room floor/back wall/left wall with window opening/reveals/PVC outer frame + 2 sashes + mullion + transom/sill/radiator fins+pipes/skirting/socket/socket holes/conduit/clips | `static` | `floor`, `wall_back`, `wall_left`, `rev_l/r/t`, `wf_*`, `ws*`, `sill`, `radiator_fins`, `rad_pipe_*`, `skirt_*`, `socket`, `sock_h_*`, `conduit`, `clips` | Full major room; walls/floor are 1 mm closed slabs instead of single planes |
| Window sky, runtime screens, ring glow, fan display, keyboard backlights, hit proxies, LEDs, shadow decals | generated by assembler from spec | ignored previews `window_sky`, `screen_laptop`, `screen_monitor`, `ring_glow`; runtime generated `kbd_glow` / `laptop_kbd_glow` tiles (99/103), hits (7), LEDs (8), shadows (2), sky/glow/screens | Runtime geometry exact for screens/sky/glow/tiles/hits; LEDs now 44-tri/24-vert beveled boxes (0.00 mm bounds delta); shadow UV and decal content gaps remain (see visual metadata) |

### Per-contract-node measured table

Source: `docs/experiments/sculta-parity/parity-report.json` (decoded world AABB
vs production; tris/verts per contract node; last column source part count).

| Node | Prod tris | Sculta tris | Prod verts → Sculta | Max AABB Δ (mm) | Source parts | Notes |
| --- | ---: | ---: | ---: | ---: | ---: | --- |
| `static` | 4,258 | 3,332 | 4,882 → 1,826 | 1.02 | 66 | room, server, feet/lower legs, slides |
| `desk_baked` | 19,330 | 15,284 | 19,687 → 8,332 | 0.37 | 168 | all rig props; keycaps now sculpted |
| `kbd_accent` | 304 | 352 | 320 → 192 | 0.80 | 6 | sculpted accent caps (closed loft; X/Z bounds exact) |
| `paddle_glyphs` | 204 | 280 | 288 → 188 | 1.39 | 5 | text3d/triangle extrudes |
| `cat_body` | 294 | 336 | 331 → 178 | 0.03 | 5 | tuned low-poly ellipsoid loaf |
| `cat_head` | 64 | 60 | 82 → 36 | 0.23 | 3 | octagonal head + ears |
| `cat_tail` | 82 | 92 | 94 → 48 | 2.32 | 1 | exact path, swept 6-gon profile |
| `fan_blades` | 220 | 220 | 264 → 120 | 0.03 | 5 | exact twisted 4×3 sheet grid |
| `ring` | 672 | 672 | 336 → 336 | 0.49 | 1 | closed sweep exact tris |
| `fan_ring` | 448 | 448 | 224 → 224 | 0.00 | 1 | elliptical torus exact tris |
| `screen_laptop` | 2 | 2 | 4 → 4 | 0.00 | gen | exact corners/UV |
| `screen_monitor` | 96 | 96 | 98 → 98 | 0.00 | gen | exact 48-seg curved strip/UV |
| `fan_display` | 2 | 2 | 4 → 4 | 0.00 | gen | exact quad/UV |
| `ring_glow` | 2 | 2 | 4 → 4 | 0.00 | gen | exact quad/UV |
| `window_sky` | 2 | 2 | 4 → 4 | 0.00 | gen | exact quad/UV |
| `kbd_glow` | 198 | 198 | 396 → 396 | 0.00 | gen tiles | 99 tile quads, exact bounds |
| `laptop_kbd_glow` | 206 | 206 | 412 → 412 | 0.00 | gen tiles | 103 tile quads, exact bounds |
| `shadow_floor` | 2 | 2 | 4 → 4 | 0.00 | gen | geometry only; no atlas UV |
| `shadow_wall` | 2 | 2 | 4 → 4 | 0.00 | gen | geometry only; no atlas UV |
| `hit_laptop` | 12 | 12 | 8 → 8 | 0.00 | gen | exact proxy box |
| `hit_monitor` | 12 | 12 | 8 → 8 | 0.00 | gen | exact proxy box |
| `hit_paddle_1/2/3/up/down` | 12 each | 12 each | 8 each | 0.00 | gen | exact proxy boxes |
| `led_kbd` | 44 | 44 | 24 → 24 | 0.00 | gen | beveled box (0.4 mm, matching `build.py`) from bounds |
| `led_paddle` | 44 | 44 | 24 → 24 | 0.00 | gen | beveled box (0.5 mm, matching `build.py`) from bounds |
| `led_srv_0..5` | 44 each | 44 each | 24 → 24 | 0.00 | gen | beveled box (0.5 mm, matching `build.py`) from bounds |

## 2. Measured sizes and feasibility

| Artifact | Bytes | Tris | Verts | Nodes (total / mesh) | Materials / cameras |
| --- | ---: | ---: | ---: | ---: | --- |
| Production `public/scene/desk.c58033e8.glb` | 249,032 | 26,776 unique | 27,654 | 71 / 34 | 8 unlit / 2 |
| Sculta raw source GLB (`$SCULTA_WORK/desk-raw.glb`) | 987,808 | 22,024 assembled raw node-sum (21,308 source-eval parts) | 29,314 raw node-sum | 266 / 265 | 27 PBR preview / 0 |
| **Assembled optimized `desk.fadec438.glb`** | **107,548** | **21,976 unique GLB tris (manifest; node-sum 22,024)** | **12,626 unique GLB verts (node-sum 12,658)** | **71 / 34** (30 meshes) | **8 unlit / 2** |
| Ratios vs production | 0.432× | 0.821× | 0.457× | exact | exact |

- Raw assembled -> optimized: **987,808 → 107,548 B (9.18×)**, same `scene/optimize.ts`
  path as production (weld, dedup, quantise 14/12/8, meshopt).
- Strict source eval: 265/265 watertight, 0 NM/boundary/degenerate/NaN, 11,638
  verts / 21,308 tris; 4 pre-existing bevel-width clamp warnings (`lid_panel`,
  `gp_body`, both slide soles) are recorded in `sculta-eval-summary.json`.
- Budget: 107,548 B / 21,976 unique tris leaves ~142 KiB and ~18k tris headroom under
  the 250 KiB / 40k tri production caps before atlas UVs. Full production vertex
  density (~1.03 verts/tri) plus quantised UVs should stay within budget, but
  this is a projection: atlas UV seam splitting + actual bake must be measured
  after the companion UV/pack stage, as in `exp/sculta-assembly` (~230–270 KiB
  projected at full detail). Current 108 KB is not a finished production asset.
- Node contract: 37 contract nodes + 34 `<name>__geo` children = 71; `desk_rig`
  y=0.74; cat hierarchy/pivots; cameras `cam_wide`/`cam_desk`; 8 unlit role
  materials (`hit`/`glow` BLEND); 26/26 production node extras preserved
  (`bake`, `pivot_at`, `forward`, `smooth_angle`, `runtime_overlay`, `decal_*`,
  `shadow_decal`, `pivot_at: desk_top`, etc.).
- Attributes: `NORMAL` only on `fan_display`, `screen_laptop`, `screen_monitor`;
  `TEXCOORD_0` present on all 7 runtime UV nodes (`ring_glow`, `window_sky`,
  `kbd_glow`, `laptop_kbd_glow`, `screen_laptop`, `screen_monitor`,
  `fan_display`); `ring`/`fan_ring`/hits/LEDs are POSITION-only. 10 atlas nodes
  are missing `TEXCOORD_0` (listed below) — same intentional gap as
  `exp/sculta-assembly`, because no atlas unwrap/bake exists yet.
- Missing atlas UV nodes (10): `cat_body`, `cat_head`, `cat_tail`, `desk_baked`,
  `fan_blades`, `kbd_accent`, `paddle_glyphs`, `shadow_floor`, `shadow_wall`,
  `static`.

## 3. Visual comparison

`compare-cam-desk.png` and `compare-cam-wide.png` are rendered by
`scene/assembly/render-compare.ts` with Playwright Chromium (SwiftShader software
WebGL), Three GLTFLoader + MeshoptDecoder, identical glTF cameras, neutral clay
material on every mesh, and invisible hit/shadow proxies hidden. They were
regenerated for this slice and show the same room desk composition, props and
placement; visible remaining differences are sculpt detail (headphones/slides/
gamepad primitive simplification, mouse profile, cat tail profile, blender-
specific bevels), not missing geometry. `sculta-preview.png` is the direct
Sculta software preview of the source scene.

## 3b. Visual-metadata prototype (`visual-metadata.json`)

`scene/assembly/visual-metadata.ts` produces deterministic compositor-facing
metadata from the raw Sculta GLB + contract spec; `scene/sculta/run.sh` runs it
after parity. It is a tested prototype, not a completed atlas/bake stage:

- **Weighted atlas allocation:** 259 atlas source parts, one block per part,
  weighted by Sculta triangle area × `build.py` face `uvw` weights (`desk_top`
  2.0, keys 1.1, cat head 2.4, blades 0.9, `stand_bracket` 0.8, server
  `srv_slots`/`srv_bayh_*`/`srv_power` 4.0, other `srv_*` 0.6, room walls/floors
  1.0, etc.), deterministically shelf-packed into the Lightbaker experiment
  4096×3580 atlas with 2 px margin (production `bake.py` uses a square 4096×4096
  master; `finalize.py` ships 2048×2048/1024×1024). Result: coverage **0.4008**
  (target 0.4), total area 87.768 m² (closed room slabs include hidden back
  faces), weighted area 84.739 m², scale 263.0928 px/√m², 259 non-overlapping
  `rectPx` + `rectUv` entries sorted by part name.
  **Exact gap:** part-level allocation metadata only; it is not a per-triangle
  LSCM/seam UV unwrap and writes no `TEXCOORD_0` into the GLB.
- **Blade radial averaging:** `radialAverageLight()` is an exact TypeScript port
  of `scene/bake.py::radial_average`: equal-radius bins (`step=0.0015`),
  front/back/rim classification at `dot(normal, axis)` ±0.5, per-channel means
  over selected samples (multi-channel light supported), non-selected samples
  untouched. Metadata records the `fan_blades` parent (`desk_rig`), world hub
  `[-0.486582, 0.846, 0.253978]` and world axis `[0.104528, 0, 0.994522]`
  derived via `worldMatrices(spec)` from node translation + `desk_rig` parent
  yaw (matching `bake.py` `M.translation` / `M.to_3x3 @ local Y`), plus local
  +Z spin axis, step and face rule. **Exact gap:** no pass light/pos/normal
  arrays exist in the geometry-only experiment, so no averaged light is emitted.
- **Shadow-decal content math:** `decalRatio`, `decalRamp`, `boxBlurValid`,
  `decalContentValue`, `fadeAt` port production ratio clamp/eps, border ramp
  (union of enabled borders, width 0.15), two-pass toroidal `box_blur`
  (radius 3) that convolves `value×valid` and the valid weights over both axes
  before dividing (so an invalid hole does not merely zero its weight), fade
  constants (day/night), `strength=1`, and display encoding
  `srgb(power(1 - dark, 1/2.2))` with piecewise sRGB (`<=0.0031308` linear,
  else `1.055*x^(1/2.4)-0.055`); ratio 0.5 encodes to 0.8702076. Both decal
  descriptors are recorded from spec extras with their actual spec parents
  (`shadow_floor` xy ramp `(1,1,1,0)` strength 0.5, parent null; `shadow_wall`
  xz ramp `(1,1,0,1)` strength 0.75, parent `desk_rig`), plus window-center fade
  day 0.2449 / night 0.6548.
  **Exact gap:** `extend_down` wall column fill, `legcol` wall denominator
  passes, per-texel atlas decal islands, dilate, and actual image output are not
  produced (no with/room/wall radiance passes or compositor bake).
- Tests in `tests/unit/scene/visual-metadata.test.ts` cover radial binning/face
  thresholds, ramp flags/axes, weighted-mask blur with an invalid hole (0.125),
  ratio/ramp/fade/outer-sRGB math (0.8702076), weight mapping (`stand_bracket`
  0.8, `srv_bayh_*`/`srv_power` 4.0), deterministic non-overlap packing, and
  committed JSON schema/world-hub-axis/parent/path-free checks.
  `tests/unit/scene/assembly.test.ts` additionally guards the keycap footprint
  and per-target LED bevel bounds against production.

## 4. Unresolved gaps and risks

1. **Atlas UV + day/night bake are still not solved.** The 10 baked/shadow
   nodes lack atlas `TEXCOORD_0` and there is no day/night atlas, AO, procedural
   material, tint-neutral bake region or shadow decal texel content in this
   experiment. `visual-metadata.json` now carries weighted part-level atlas
   allocation metadata and tested blade/decal math, but not real per-triangle
   seam UVs or a compositor bake. The experiment manifest still points at
   production atlas filenames; this GLB is a geometry/contract proof, not a
   drop-in runtime asset.
2. **Shadow decals are geometry + parameters only.** `shadow_floor`/`shadow_wall`
   quads match production bounds and node extras exactly; decal content math,
   rects/axes/ramp/fade are recorded/tested, but no atlas UVs or actual decal
   textures are produced; `shadow_floor` runtime sun shift/scale still depends
   on production manifest notes / baked atlas.
3. **Remaining geometry approximations.** Worst AABB delta is now `cat_tail`
   2.32 mm (swept 6-gon profile cannot match the exact elliptical ring radii);
   cat body/head are tuned lower-poly ellipsoid/octagon approximations rather
   than the exact 9-vertex spine-grooved loaf and diamond bmesh; keyboard caps
   omit per-row top tilt and close the underside (352 vs 304 accent tris);
   mouse/gamepad/headphones/slides still use primitives/lofts instead of exact
   `bmesh` edits/rest-pose hull/superellipse teeth rows. Fan blades and LEDs
   now match production topology/bounds closely.
4. **Lighting metadata is preserved as contract/extras + prototype metadata**,
   not physical material export. Source materials are flat PBR placeholders used
   for preview; assembled role materials are unlit placeholders per contract.
   Please continue using Blender/Cycles or the companion bake pipeline until
   atlas UV and bake parity is measured.
5. **No Blender-free cutover.** Production `public/scene/*`, `scene/build.py`,
   `scene/run.sh` and runtime code remain the shipped path. This branch adds
   experiment tooling (`scene/sculta/`, `scene/assembly/`, parity/visual-meta
   tests and docs) only. Risk remains in atlas UV packing vertex inflation and
   visual lightmap parity if this path is promoted later.
