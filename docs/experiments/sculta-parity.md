# Sculta desk + room geometry parity — `exp/sculta-geometry`

Branch `exp/sculta-geometry` from `origin/main` (`0c81af6`). Production reference:
`public/scene/manifest.json` version `c58033e8`, `public/scene/desk.c58033e8.glb`
(249,032 B, 26,776 unique-mesh tris, 27,654 verts). No production asset,
`scene/build.py` or `scene/run.sh` was changed; production assets are read-only
reference inputs. No Blender-free cutover is claimed.

## TL;DR

- **Full desk + room parametric coverage is now authored in Sculta.** The canonical
  spec (`scene/assembly/desk.spec.json`) + `design/tokens.json` drive
  `scene/sculta/generate.ts`, which emits 265 named Sculta parts (`desk.sculta`
  + `desk.parts.json`). 261 parts map into 10 contract targets; 4 preview-only
  parts are ignored because the assembler generates exact runtime geometry from
  the spec. The room, window frame/sashes/sill, radiator, skirting, socket,
  conduit, server, gamepad, headphones, slides, laptop stand, monitor, keyboard,
  fan details and cat are all present.
- **Contract shape matches production exactly.** Assembled optimized GLB:
  **100,396 B, 19,732 unique-mesh tris (manifest stats; 19,780 instanced sum),
  11,504 verts, 71 nodes / 37 contract nodes / 34 mesh nodes / 30 meshes,
  8 unlit role materials, 2 cameras, 26/26 node extras preserved**.
  Versus production: **40.3% GLB bytes, 73.7% triangles, 41.7% node-sum verts**.
- **Validation passes:** strict Sculta eval `ok=true` (committed
  `sculta-eval-summary.json`), 265/265 parts watertight, `NM=0`, `B=0`;
  parity report has **0 contract issues**, matching per-node material bindings
  and cameras, **max world AABB delta 5.15 mm** (fan-blade twist approximation;
  `desk_baked` 0.4 mm, `static` 1.0 mm, generated runtime nodes exact); all 7
  runtime UV nodes have `TEXCOORD_0`, including exact 99/103 keyboard-backlight
  tile quads (`kbd_glow` 198 tris, `laptop_kbd_glow` 206 tris) with 0 mm bounds
  delta; 3 lit nodes keep `NORMAL`; 447 unit tests pass including 11 new
  assembly/parity guards.
- **Headless visual comparison committed:** `compare-cam-desk.png` and
  `compare-cam-wide.png` (production vs assembled, neutral clay, identical glTF
  cameras, hidden hit/shadow proxies). Geometry silhouettes and placement read
  as the same scene; the remaining differences are detail fidelity, not missing
  components (see gaps).
- **Remaining blockers are the same external bake/UV stage:** atlas `TEXCOORD_0`
  on 10 baked/shadow nodes, day/night atlas + procedural materials + AO/shadow
  decal content, and higher-fidelity sculpted sub-details. Blender stays the
  production reference.

## Reproduce

```bash
# full pipeline: generate -> strict Sculta GLB -> spec refresh -> assemble/optimize -> parity -> renders
bash scene/sculta/run.sh
# equivalent package script
bun run scene:sculta-parity

# tests
bun run test                                            # 31 files / 447 tests
bunx vitest run tests/unit/scene/assembly.test.ts       # 11 parity guards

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
```

`SCULTA_WORK` overrides scratch output (`${TMPDIR:-/tmp}/sculta-parity`),
`SCULTA_BIN` overrides `sculta` from `PATH` (tested with 0.4.8-dev), and
`SCULTA_SKIP_RENDER=1` skips the Playwright Chromium clay comparison.

### Committed experiment artifacts (`docs/experiments/sculta-parity/`)

| File | Bytes | Role |
| --- | ---: | --- |
| `desk.66a53a5d.glb` | 100,396 | assembled + existing `scene/optimize.ts` output (meshopt + quantised) |
| `manifest.json` | 17,727 | cloned production manifest with experiment GLB hash/stats/atlas refs |
| `assembly-report.json` | 8,367 | source-part accounting, generated/proxy breakdown, UV coverage |
| `parity-report.json` | 62,765 | production-vs-sculta per-node tris/verts/AABB/TRS/attrs/materials/extras + camera report |
| `sculta-eval-summary.json` | 727 | committed deterministic summary of strict Sculta eval (265/265 watertight, 0 NM/boundary) |
| `sculta-preview.png` | 75,647 | Sculta software preview of the source geometry |
| `compare-cam-desk.png` | 203,130 | headless clay production-vs-Sculta from `cam_desk` |
| `compare-cam-wide.png` | 182,452 | headless clay production-vs-Sculta from `cam_wide` |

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
| 96% keyboard case, rim, 99 keycaps (accent keys separate), knob plate, 3 small + 1 big knob | `desk_baked`, `kbd_accent` | `kbd_case`, `kbd_rim_*`, `kbd_keys_*`, `knob_plate`, `knobs_small`, `knob_big`; 6 `kbd_accent` groups | Layout ported from `KBD_ROWS`; caps are simplified bevel boxes (accent tri count 160 vs 304) |
| Pad, mouse shell/base/wheel, DS4-style gamepad (body, touchpad/gap, options, d-pad, face buttons, wells, sticks/caps/dishes, L1/L2, lightbar) | `desk_baked` | `pad`, `mouse_shell` (lofted hemisphere), `mouse_base`, `mouse_wheel`, `gp_*` (17 parts) | Major geometry now present; mouse/gamepad use primitives/lofts instead of custom bmesh |
| Fan housing, rear lip, bezel, rear disc/grille rings, motor, 9 front grille rings, 4 spokes, cap/disc/button, hub, U bracket/base plate/arms/pivots, 5 blades, ring, display | `desk_baked`, `fan_blades`, `fan_ring`, generated `fan_display` | `fan_housing`, `fan_lip_back`, `fan_bezel`, `fan_rear`, `fan_rgr_*`, `fan_motor`, `fan_gr_*`, `fan_spoke_*`, `fan_cap`, `fan_disc`, `fan_button`, `fan_arm_*`, `fan_bracket_bottom`, `fan_plate`, `fan_blade_0..4`, `fan_ring` | Bracket uses box approximation of swept U; blades are flat swept petals (no per-vertex twist; 5.15 mm AABB delta), ring exact 448 tris |
| Cat loaf body, rump/chest/paws, head, 2 ears, wrapped tail | `cat_body`, `cat_head`, `cat_tail` | `cat_body`, `cat_rump`, `cat_chest`, `cat_paw_0/1`, `cat_head`, `cat_ear_0/1`, `cat_tail` | Loaf/paws approximated with ellipsoids/tubes from `build_cat` arc; tri count higher (640 vs 294) and 3.9–4.7 mm AABB |
| QCY H3S headphones (band, pad, sliders, shells, cushions) | `desk_baked` | `hp_band`, `hp_pad`, `hp_slider*`, `hp_cup*`, `hp_cush*` | Arc tube + oval cylinders laid sideways; simpler than hull rest-pose mesh |
| Two shark slides (sole, head, mouth, eyes, dorsal/pectoral fins, tail, teeth) | `static` | `slide0_*`, `slide1_*` (14 parts) | Simplified primitives; extents match ~0.11 × 0.28 m, no superellipse loft/teeth rows |
| Server body/front/ears/bays/handles/slots/power | `static` | `srv_body`, `srv_front`, `srv_ear_*`, `srv_bay*`, `srv_bayh*`, `srv_slots`, `srv_power` | Major geometry present; LEDs generated from spec |
| Room floor/back wall/left wall with window opening/reveals/PVC outer frame + 2 sashes + mullion + transom/sill/radiator fins+pipes/skirting/socket/socket holes/conduit/clips | `static` | `floor`, `wall_back`, `wall_left`, `rev_l/r/t`, `wf_*`, `ws*`, `sill`, `radiator_fins`, `rad_pipe_*`, `skirt_*`, `socket`, `sock_h_*`, `conduit`, `clips` | Full major room; walls/floor are 1 mm closed slabs instead of single planes |
| Window sky, runtime screens, ring glow, fan display, keyboard backlights, hit proxies, LEDs, shadow decals | generated by assembler from spec | ignored previews `window_sky`, `screen_laptop`, `screen_monitor`, `ring_glow`; runtime generated `kbd_glow` / `laptop_kbd_glow` tiles (99/103), hits (7), LEDs (8), shadows (2), sky/glow/screens | Runtime geometry exact for screens/sky/glow/tiles/hits/led extents; shadow UV and LED bevel detail gaps |

### Per-contract-node measured table

Source: `docs/experiments/sculta-parity/parity-report.json` (decoded world AABB
vs production; tris/verts per contract node; last column source part count).

| Node | Prod tris | Sculta tris | Prod verts → Sculta | Max AABB Δ (mm) | Source parts | Notes |
| --- | ---: | ---: | ---: | ---: | ---: | --- |
| `static` | 4,258 | 3,332 | 4,882 → 1,826 | 1.02 | 66 | room, server, feet/lower legs, slides |
| `desk_baked` | 19,330 | 13,100 | 19,687 → 7,240 | 0.37 | 168 | all rig props; detail simplified |
| `kbd_accent` | 304 | 160 | 320 → 96 | 0.71 | 6 | grouped accent caps |
| `paddle_glyphs` | 204 | 280 | 288 → 188 | 1.39 | 5 | text3d/triangle extrudes |
| `cat_body` | 294 | 640 | 331 → 330 | 3.88 | 5 | ellipsoid loaf approximation |
| `cat_head` | 64 | 112 | 82 → 62 | 1.94 | 3 | head + ears |
| `cat_tail` | 82 | 164 | 94 → 84 | 4.73 | 1 | tube path |
| `fan_blades` | 220 | 180 | 264 → 100 | 5.15 | 5 | no blade twist |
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
| `led_kbd` | 44 | 12 | 24 → 8 | 0.00 | gen | plain box from bounds (no bevel) |
| `led_paddle` | 44 | 12 | 24 → 8 | 0.01 | gen | plain box from bounds |
| `led_srv_0..5` | 44 each | 12 each | 24 → 8 | 0.00 | gen | plain box from bounds |

## 2. Measured sizes and feasibility

| Artifact | Bytes | Tris | Verts | Nodes (total / mesh) | Materials / cameras |
| --- | ---: | ---: | ---: | ---: | --- |
| Production `public/scene/desk.c58033e8.glb` | 249,032 | 26,776 unique | 27,654 | 71 / 34 | 8 unlit / 2 |
| Sculta raw source GLB (`$SCULTA_WORK/desk-raw.glb`) | 910,364 | 19,780 assembled raw (19,320 source-eval parts) | 27,146 raw | 266 / 265 | 27 PBR preview / 0 |
| **Assembled optimized `desk.66a53a5d.glb`** | **100,396** | **19,732 unique** (19,780 node-sum) | **11,504** unique (11,536 node-sum) | **71 / 34** (30 meshes) | **8 unlit / 2** |
| Ratios vs production | 0.403× | 0.737× | 0.417× node-sum | exact | exact |

- Raw assembled -> optimized: **910,364 → 100,396 B (9.07×)**, same `scene/optimize.ts`
  path as production (weld, dedup, quantise 14/12/8, meshopt).
- Budget: 100,396 B / 19,732 tris leaves ~155 KiB and ~20k tris headroom under
  the 250 KiB / 40k tri production caps before atlas UVs. Full production vertex
  density (~1.03 verts/tri) plus quantised UVs should stay within budget, but
  this is a projection: atlas UV seam splitting + actual bake must be measured
  after the companion UV/pack stage, as in `exp/sculta-assembly` (~230–270 KiB
  projected at full detail). Current 100 KB is not a finished production asset.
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
material on every mesh, and invisible hit/shadow proxies hidden. They show the
same room desk composition, props and placement; visible remaining differences
are sculpt detail (cat loaf faceting, headphones/slides/gamepad primitive
simplification, mouse profile, blender-specific bevels), not missing geometry.
`sculta-preview.png` is the direct Sculta software preview of the source scene.

## 4. Unresolved gaps and risks

1. **Atlas UV + day/night bake are not solved.** The 10 baked/shadow nodes lack
   atlas `TEXCOORD_0` and there is no day/night atlas, AO, procedural material,
   tint-neutral bake region or shadow decal texel content in this experiment.
   The experiment manifest still points at production atlas filenames; this GLB
   is a geometry/contract proof, not a drop-in runtime asset.
2. **Shadow decals are geometry only.** `shadow_floor`/`shadow_wall` quads match
   production bounds and node extras exactly but have no atlas UVs or decal
   ramp content; `shadow_floor` runtime sun shift/scale still depends on the
   production manifest notes / baked atlas.
3. **Approximation gaps in source geometry.** `fan_blades` is a flat 5-petal
   sweep (5.15 mm AABB delta, no twist); cat body/head/tail use ellipsoids and
   tubes (higher tri counts, ~2–5 mm deltas); keyboard keycaps and accent caps
   are boxes (no sculpted dish/OEM profile); mouse/gamepad/headphones/slides use
   primitives/lofts rather than the exact `bmesh` vertex edits/rest-pose hull;
   LEDs are 12-tri boxes instead of 44-tri bevel boxes. Nothing is missing at
   the major component level, but pixel parity is not achieved.
4. **Lighting metadata is preserved only as contract/extras**, not physical
   material export. Source materials are flat PBR placeholders used for preview;
   assembled role materials are unlit placeholders per contract. Please continue
   using Blender/Cycles or the companion bake pipeline until atlas UV and bake
   parity is measured.
5. **No Blender-free cutover.** Production `public/scene/*`, `scene/build.py`,
   `scene/run.sh` and runtime code remain the shipped path. This branch adds
   experiment tooling (`scene/sculta/`, `scene/assembly/`, parity test and docs)
   only. Risk remains in atlas UV packing vertex inflation and visual lightmap
   parity if this path is promoted later.
