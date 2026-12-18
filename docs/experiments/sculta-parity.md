# Sculta desk + room geometry parity

Updated for the 2026-12-18 scene polish v2 slice (2026-12-19 review-fix re-bake).
Production reference: `public/scene/manifest.json` version `88aea249`,
`public/scene/desk.88aea249.glb` (254,856 B, 30,534 unique-mesh tris,
27,330 verts; 16-bit UVs). Production assets are read-only reference inputs to the
experiment; no Blender-free cutover is claimed.

## TL;DR

- **Full desk + room parametric coverage is authored in Sculta.** `scene/sculta/generate.ts`
  emits 265 named parts (`scene/sculta/desk.sculta` + `desk.parts.json`); 261 map into
  10 contract targets and 4 preview-only parts are ignored because the assembler
  generates exact runtime geometry from `scene/assembly/desk.spec.json` (refreshed from
  production). Room, window, radiator, skirting, socket, conduit, server, gamepad,
  headphones, slides, laptop stand, monitor, keyboard, fan details and cat are present.
- **Contract shape matches production exactly.** Assembled optimized GLB:
  **119,876 B, 25,132 unique GLB tris (manifest; node-sum 25,180), 14,206 unique GLB
  verts, 71 nodes / 37 contract nodes / 34 mesh nodes / 30 meshes, 8 unlit role
  materials, 2 cameras, 26/26 node extras preserved**. Versus production:
  **47.0% GLB bytes, 82.3% triangles (node-sum), 52.0% verts**.
- **Cat tail and fan blades mirror the v2 geometry changes.** Cat body remains 7
  overlapping oriented ellipsoid loaf lobes + hind haunch, swept front paws, lofted
  rounded-diamond head + ear lofts and 12-sided tapered wrapped tail (updated to the
  v2 fuller 9-control path and 0.55 tip taper); fan blades use the updated 4×4
  cambered/twisted sheet grid (`t=0.0020`). Cat tris: body 1,998 (prod 2,042), head
  1,196 (prod 1,440), tail 370 (prod 218); max AABB deltas: body 2.40 mm (worst),
  tail 2.21 mm, head 0.37 mm. Sculta cat stays within the 2,500–5,000 tri target.
- **Validation passes:** strict Sculta eval `ok=true` (committed
  `sculta-eval-summary.json`), 265/265 parts watertight, `NM=0`, `B=0`, 13,218 source
  verts / 24,464 source tris; parity report has **0 contract issues**, matching
  per-node material bindings and cameras, all 7 runtime UV nodes keep `TEXCOORD_0`
  (99/103 keyboard backlight tiles exact), 3 lit nodes keep `NORMAL`, LEDs match
  production topology/bounds.
- **Visual-metadata prototype:** `scene/assembly/visual-metadata.ts` writes committed
  `visual-metadata.json` with a deterministic weighted per-part lightmap allocation
  (259 parts, Lightbaker experiment 4096×3580 atlas, coverage 0.400779, total area
  87.7594 m², weighted 84.7173 m², scale 263.1271 px/√m²), plus tested ports of
  `scene/bake.py` radial blade averaging, the new rotation-invariant cat
  `axial_average()` (`rotatingCat` descriptor) and shadow-decal content math.
  Exact gaps remain recorded in the artifact.
- **Headless visual comparison committed:** `compare-cam-desk.png` and
  `compare-cam-wide.png` (production vs assembled, neutral clay, identical glTF
  cameras, hidden hit/shadow proxies), regenerated for this geometry slice.
- **Remaining blockers are the same external bake/UV stage:** atlas `TEXCOORD_0` on
  10 baked/shadow nodes, day/night atlas + procedural materials + AO/shadow decal
  content, and exact production cat bmesh topology (including dark detail albedos).
  Blender stays the production reference.

## Reproduce

```bash
# full pipeline: generate -> strict Sculta GLB -> spec refresh -> assemble/optimize -> parity -> renders
SCULTA_WORK=/var/tmp/sculta-parity bash scene/sculta/run.sh
# or: bun run scene:sculta-parity

bun run test
bun run lint
```

Run `scene/run.sh` (release profile) before this experiment when production geometry
changes; `scene/sculta/run.sh` reads the shipped production GLB and manifest as
read-only inputs. `SCULTA_WORK` overrides scratch output, `SCULTA_BIN` overrides
`sculta` from `PATH`, and `SCULTA_SKIP_RENDER=1` skips the Playwright Chromium clay
comparison. Cat face variant can be regenerated with
`CAT_FACE=smooth bun scene/sculta/generate.ts` (default `sleep`).

### Committed experiment artifacts (`docs/experiments/sculta-parity/`)

| File | Bytes | Role |
| --- | ---: | --- |
| `desk.69468622.glb` | 119,876 | assembled + `scene/optimize.ts` output (meshopt + quantised 16-bit UV) |
| `manifest.json` | 18,871 | cloned production manifest with experiment GLB hash/stats/atlas refs |
| `assembly-report.json` | 8,709 | source-part accounting, generated/proxy breakdown, UV coverage |
| `parity-report.json` | 62,685 | production-vs-sculta per-node tris/verts/AABB/TRS/attrs/materials/extras + cameras |
| `visual-metadata.json` | 88,618 | weighted per-part atlas allocation, blade/cat/decal descriptors + exact gaps |
| `sculta-eval-summary.json` | 727 | deterministic summary of strict Sculta eval (265/265 watertight) |
| `sculta-preview.png` | 76,112 | Sculta software preview of the source geometry |
| `compare-cam-desk.png` | 216,092 | headless clay production-vs-Sculta from `cam_desk` |
| `compare-cam-wide.png` | 185,732 | headless clay production-vs-Sculta from `cam_wide` |

## 1. Component coverage and per-node parity

Production source of truth: `scene/build.py` and `docs/cat-figurine.md`.

| Production area | Contract target(s) | Sculta source coverage |
| --- | --- | --- |
| Sculpted cat loaf/bib/haunch, bent paws + toes, dished ears, muzzle/nose/eyes/mouth, fuller tail | `cat_body`, `cat_head`, `cat_tail` | `cat_body`, `cat_rump`, `cat_chest`, `cat_paw_0/1`, `cat_head`, `cat_ear_0/1`, `cat_tail` (lobed ellipsoid body, swept/tube paws, head loft + eye tubes, ear lofts, updated sweep tail) |
| Desk/frame/tray/paddle/laptop/stand/monitor/keyboard/mouse/gamepad/fan/headphones/slides/server/room | `static`, `desk_baked`, `kbd_accent`, `paddle_glyphs`, `fan_blades`, `ring`, `fan_ring` | Same source parts as prior slices; updated cambered fan blades, keyboard caps, and smooth props differ in topology from richer production parts |
| Runtime screens, glow, sky, display, keyboard backlights, hits, LEDs, shadow decals | assembler generators/proxies + ignored preview parts | Exact runtime UV geometry for screens/sky/glow/tiles/hits; LEDs 44-tri beveled boxes; atlas UV/decal content gaps remain |

Source: `docs/experiments/sculta-parity/parity-report.json` (decoded world AABB vs
production; selected rows).

| Node | Prod tris | Sculta tris | Prod verts → Sculta | Max AABB Δ (mm) | Notes |
| --- | ---: | ---: | ---: | ---: | --- |
| `static` | 4,258 | 3,332 | 4,439 → 1,826 | 1.02 | room, server, feet/lower legs, slides |
| `desk_baked` | 19,876 | 15,284 | 17,495 → 8,332 | 0.37 | all rig props; keycaps sculpted |
| `kbd_accent` | 176 | 352 | 128 → 192 | 0.80 | sculpted accent keycaps |
| `paddle_glyphs` | 204 | 280 | 282 → 188 | 1.39 | text3d/triangle extrudes |
| `cat_body` | 2,042 | 1,998 | 1,687 → 1,011 | 2.40 | lobed loaf + paws (worst delta) |
| `cat_head` | 1,440 | 1,196 | 1,155 → 604 | 0.37 | rounded-diamond head + ears + eye tubes |
| `cat_tail` | 218 | 370 | 165 → 187 | 2.21 | fuller 9-control sweep + rounded tip |
| `fan_blades` | 300 | 300 | 273 → 160 | 0.09 | 4×4 cambered sheet grid |
| `ring` | 672 | 672 | 336 → 336 | 0.48 | closed sweep exact tris |
| `fan_ring` | 448 | 448 | 224 → 224 | 0.00 | elliptical torus exact tris |
| `screen_laptop` / `screen_monitor` / `fan_display` / `ring_glow` / `window_sky` | 2 / 96 / 2 / 2 / 2 | exact | exact | 0.00 | generated UV geometry exact |
| `kbd_glow` / `laptop_kbd_glow` | 198 / 206 | 198 / 206 | 396/412 exact | 0.00 | 99 / 103 tiles exact |
| `hit_*` / `led_*` | 12 / 44 | exact | exact | 0.00 | proxy boxes / beveled LED boxes |

## 2. Measured sizes and feasibility

| Artifact | Bytes | Tris | Verts | Nodes (total / mesh) | Materials / cameras |
| --- | ---: | ---: | ---: | ---: | --- |
| Production `public/scene/desk.88aea249.glb` | 254,856 | 30,534 manifest (node-sum 30,582) | 27,330 manifest (node-sum 27,362) | 71 / 34 | 8 unlit / 2 |
| Sculta raw source GLB (`$SCULTA_WORK/desk-raw.glb`) | 1,079,560 | 25,180 assembled node-sum (24,464 source-eval) | 14,238 node-sum (13,218 source-eval) | 266 / 265 | 27 PBR preview / 0 |
| **Assembled optimized `desk.69468622.glb`** | **119,876** | **25,132 unique GLB tris (manifest; node-sum 25,180)** | **14,206 raw / 14,238 node-sum** | **71 / 34** (30 meshes) | **8 unlit / 2** |
| Ratios vs production | 0.470× | 0.823× | 0.520× | exact | exact |

- Raw assembled -> optimized: **1,079,560 → 119,876 B (9.0×)**, same
  `scene/optimize.ts` path as production (weld, dedup, quantise 14/16/8, meshopt).
- Strict source eval: 265/265 watertight, 0 NM/boundary/degenerate/NaN, 13,218 verts /
  24,464 tris; 4 bevel-width clamp warnings (`lid_panel`, `gp_body`, both slide soles)
  are recorded in `sculta-eval-summary.json`.
- Budget: 119,876 B / 25,132 unique tris leaves ~130 KiB and ~15k tris headroom under
  the 250 KiB / 40k tri production caps before atlas UVs.
- Node contract: 37 contract nodes + 34 `<name>__geo` children = 71; `desk_rig` y=0.74;
  cat hierarchy/pivots/extras; cameras `cam_wide`/`cam_desk`; 8 unlit role materials
  (`hit`/`glow` BLEND); 26/26 production node extras preserved.
- Attributes: `NORMAL` only on `fan_display`, `screen_laptop`, `screen_monitor`;
  `TEXCOORD_0` present on all 7 runtime UV nodes; 10 atlas nodes are missing
  `TEXCOORD_0` (same intentional geometry-only gap): `cat_body`, `cat_head`,
  `cat_tail`, `desk_baked`, `fan_blades`, `kbd_accent`, `paddle_glyphs`,
  `shadow_floor`, `shadow_wall`, `static`.

## 3. Visual comparison and metadata

`compare-cam-desk.png` and `compare-cam-wide.png` are rendered by
`scene/assembly/render-compare.ts` with Playwright Chromium (SwiftShader), Three
GLTFLoader + MeshoptDecoder, identical glTF cameras, neutral clay material and hidden
hit/shadow proxies. They show Sculta's geometric approximation versus the richer
production props/cat; the production clay/baked comparison set is under
`docs/audit-assets/2026-12-18-scene-polish-v2/` and documented in
`docs/cat-figurine.md`.

`visual-metadata.json` records weighted atlas allocation (259 parts, coverage
0.400779, total area 87.7594 m², weighted area 84.7173 m², scale 263.1271 px/√m²,
259 non-overlapping rects), blade radial-averaging descriptors (world hub/axis, step
0.0015), rotating-cat axial averaging descriptor (`cat_head`/`cat_tail`, axis +Z,
grid 0.003 / 0.24, smooth 1), and shadow-decal math descriptors (ramp 0.15, blur 3,
fade constants, outer sRGB encoding), with exact gaps noted: no per-triangle
LSCM/seam UV unwrap, no pass light/pos/normal arrays, and no decal image output.
