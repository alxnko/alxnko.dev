# Sculta desk + room geometry parity

Updated for the smooth cat figurine slice on `feat/cat-redesign`.
Production reference: `public/scene/manifest.json` version `457c905d`,
`public/scene/desk.457c905d.glb` (252,740 B, 29,160 unique-mesh tris,
29,186 verts). Production assets are reference inputs to the experiment;
no Blender-free cutover is claimed.

## TL;DR

- **Full desk + room parametric coverage is authored in Sculta.** The canonical
  spec (`scene/assembly/desk.spec.json`) + `design/tokens.json` drive
  `scene/sculta/generate.ts`, which emits 265 named Sculta parts (`desk.sculta`
  + `desk.parts.json`). 261 parts map into 10 contract targets; 4 preview-only
  parts are ignored because the assembler generates exact runtime geometry from
  the spec. The room, window frame/sashes/sill, radiator, skirting, socket,
  conduit, server, gamepad, headphones, slides, laptop stand, monitor, keyboard,
  fan details and smooth cat are all present.
- **Contract shape matches production exactly.** Assembled optimized GLB:
  **119,580 B, 25,058 unique GLB tris (manifest stats; node-sum 25,106), 14,169
  unique GLB verts, 71 nodes / 37 contract nodes / 34 mesh nodes / 30 meshes,
  8 unlit role materials, 2 cameras, 26/26 node extras preserved**. Versus
  production: **47.3% GLB bytes, 86.0% triangles (parity node-sum), 48.6% verts**.
- **Smooth cat slice mirrored in Sculta.** Cat body uses 7 overlapping oriented
  ellipsoid loaf lobes + hind haunch, 12-sided swept/tube front paws with wider
  rounded end caps, lofted rounded-diamond head with optional closed sleeping-eye
  relief, rounded triangular ear lofts, and a 12-sided tapered wrapped tail sweep
  with rounded tip. Cat tris: body 1,998 (prod 1,650), head 1,196 (prod 936),
  tail 376 (prod 238); worst cat AABB delta 3.80 mm (`cat_body` lobe silhouette),
  head 0.77 mm, tail 0.95 mm. Sculta cat stays within the 2,500–5,000 tri target.
- **Validation passes:** strict Sculta eval `ok=true` (committed
  `sculta-eval-summary.json`), 265/265 parts watertight, `NM=0`, `B=0`,
  13,181 source verts / 24,390 source tris; parity report has **0 contract
  issues**, matching per-node material bindings and cameras, all 7 runtime UV
  nodes keep `TEXCOORD_0` (99/103 keyboard backlight tiles exact), 3 lit nodes
  keep `NORMAL`, LEDs match production topology/bounds.
- **Visual-metadata prototype:** `scene/assembly/visual-metadata.ts` writes
  committed `visual-metadata.json` with a deterministic weighted per-part
  lightmap atlas allocation (259 parts, Lightbaker experiment 4096×3580 atlas,
  coverage 0.400758, scale 263.1308 px/√m²; production `bake.py` masters are
  square 4096×4096 and `finalize.py` ships 2048×2048/1024×1024), plus tested
  ports of `scene/bake.py` radial blade averaging and shadow-decal content math.
  Exact gaps remain recorded in the artifact.
- **Headless visual comparison committed:** `compare-cam-desk.png` and
  `compare-cam-wide.png` (production vs assembled, neutral clay, identical glTF
  cameras, hidden hit/shadow proxies), regenerated for this geometry slice.
- **Remaining blockers are the same external bake/UV stage:** atlas
  `TEXCOORD_0` on 10 baked/shadow nodes, day/night atlas + procedural materials
  + AO/shadow decal content, and exact cat bmesh topology. Blender stays the
  production reference.

## Reproduce

```bash
# full pipeline: generate -> strict Sculta GLB -> spec refresh -> assemble/optimize -> parity -> renders
SCULTA_WORK=/var/tmp/sculta-parity bash scene/sculta/run.sh
# or: bun run scene:sculta-parity

# tests
bun run test
bun run lint
```

Run `scene/run.sh` (release profile) before this experiment when production
geometry changes; `scene/sculta/run.sh` reads the shipped production GLB and
manifest as read-only inputs. `SCULTA_WORK` overrides scratch output,
`SCULTA_BIN` overrides `sculta` from `PATH` (tested with 0.4.8-dev), and
`SCULTA_SKIP_RENDER=1` skips the Playwright Chromium clay comparison. Cat face
variant can be regenerated with `CAT_FACE=smooth bun scene/sculta/generate.ts`
(default `sleep`).

### Committed experiment artifacts (`docs/experiments/sculta-parity/`)

| File | Bytes | Role |
| --- | ---: | --- |
| `desk.f9f2015f.glb` | 119,580 | assembled + `scene/optimize.ts` output (meshopt + quantised) |
| `manifest.json` | 17,727 | cloned production manifest with experiment GLB hash/stats/atlas refs |
| `assembly-report.json` | 8,532 | source-part accounting, generated/proxy breakdown, UV coverage |
| `parity-report.json` | 62,680 | production-vs-sculta per-node tris/verts/AABB/TRS/attrs/materials/extras + camera report |
| `visual-metadata.json` | 87,921 | weighted per-part atlas allocation metadata, blade/decal compositor params + exact gaps |
| `sculta-eval-summary.json` | 727 | deterministic summary of strict Sculta eval (265/265 watertight, 0 NM/boundary) |
| `sculta-preview.png` | 76,061 | Sculta software preview of the source geometry |
| `compare-cam-desk.png` | 214,123 | headless clay production-vs-Sculta from `cam_desk` |
| `compare-cam-wide.png` | 184,520 | headless clay production-vs-Sculta from `cam_wide` |

## 1. Component coverage and per-node parity

Production source of truth: `scene/build.py` and the smooth cat design notes in
`docs/cat-figurine.md`.

| Production area | Contract target(s) | Sculta source coverage |
| --- | --- | --- |
| Smooth cat loaf, rump/chest, paws, rounded triangular ears, closed-eye relief, wrapped tail | `cat_body`, `cat_head`, `cat_tail` | `cat_body`, `cat_rump`, `cat_chest`, `cat_paw_0/1`, `cat_head`, `cat_ear_0/1`, `cat_tail` (lobed ellipsoid body, swept/tube paws, head loft + eye tubes, ear lofts, tapered sweep tail) |
| Desk/frame/tray/paddle/laptop/stand/monitor/keyboard/mouse/gamepad/fan/headphones/slides/server/room | `static`, `desk_baked`, `kbd_accent`, `paddle_glyphs`, `fan_blades`, `ring`, `fan_ring` | Same 250+ source parts as prior slices; keyboard caps, fan blades and LEDs remain the closest topology matches |
| Runtime screens, glow, sky, display, keyboard backlights, hits, LEDs, shadow decals | assembler generators/proxies + ignored preview parts | Exact runtime UV geometry for screens/sky/glow/tiles/hits; LEDs 44-tri beveled boxes; atlas UV/decal content gaps remain |

Source: `docs/experiments/sculta-parity/parity-report.json` (decoded world AABB
vs production; tris/verts per contract node; selected rows).

| Node | Prod tris | Sculta tris | Prod verts → Sculta | Max AABB Δ (mm) | Notes |
| --- | ---: | ---: | ---: | ---: | --- |
| `static` | 4,258 | 3,332 | 4,882 → 1,826 | 1.02 | room, server, feet/lower legs, slides |
| `desk_baked` | 19,330 | 15,284 | 19,687 → 8,332 | 0.37 | all rig props; keycaps sculpted |
| `kbd_accent` | 304 | 352 | 320 → 192 | 0.80 | sculpted accent keycaps |
| `paddle_glyphs` | 204 | 280 | 290 → 188 | 1.39 | text3d/triangle extrudes |
| `cat_body` | 1,650 | 1,998 | 1,133 → 1,011 | 3.80 | lobed loaf + paws (worst delta) |
| `cat_head` | 936 | 1,196 | 711 → 604 | 0.77 | rounded-diamond head + ears + eyes |
| `cat_tail` | 238 | 376 | 193 → 190 | 0.95 | 12-sided sweep + rounded tip |
| `fan_blades` | 220 | 220 | 264 → 120 | 0.03 | exact twisted 4×3 sheet grid |
| `ring` | 672 | 672 | 336 → 336 | 0.48 | closed sweep exact tris |
| `fan_ring` | 448 | 448 | 224 → 224 | 0.00 | elliptical torus exact tris |
| `screen_laptop` / `screen_monitor` / `fan_display` / `ring_glow` / `window_sky` | 2 / 96 / 2 / 2 / 2 | exact | exact | 0.00 | generated UV geometry exact |
| `kbd_glow` / `laptop_kbd_glow` | 198 / 206 | 198 / 206 | 396/412 exact | 0.00 | 99 / 103 tiles exact |
| `hit_*` / `led_*` | 12 / 44 | exact | exact | 0.00 | proxy boxes / beveled LED boxes |

## 2. Measured sizes and feasibility

| Artifact | Bytes | Tris | Verts | Nodes (total / mesh) | Materials / cameras |
| --- | ---: | ---: | ---: | ---: | --- |
| Production `public/scene/desk.457c905d.glb` | 252,740 | 29,160 unique (parity node-sum 29,208) | 29,186 | 71 / 34 | 8 unlit / 2 |
| Sculta raw source GLB (`$SCULTA_WORK/desk-raw.glb`) | 1,077,284 | 25,106 assembled node-sum (24,390 source-eval) | 14,201 node-sum (13,181 source-eval) | 266 / 265 | 27 PBR preview / 0 |
| **Assembled optimized `desk.f9f2015f.glb`** | **119,580** | **25,058 unique GLB tris (manifest; node-sum 25,106)** | **14,169 unique (node-sum 14,201)** | **71 / 34** (30 meshes) | **8 unlit / 2** |
| Ratios vs production | 0.473× | 0.860× | 0.486× | exact | exact |

- Raw assembled -> optimized: **1,077,284 → 119,580 B (9.01×)**, same
  `scene/optimize.ts` path as production (weld, dedup, quantise 14/10/8, meshopt).
- Strict source eval: 265/265 watertight, 0 NM/boundary/degenerate/NaN, 13,181
  verts / 24,390 tris; 4 pre-existing bevel-width clamp warnings (`lid_panel`,
  `gp_body`, both slide soles) are recorded in `sculta-eval-summary.json`.
- Budget: 119,580 B / 25,058 unique tris leaves ~130 KiB and ~15k tris headroom
  under the 250 KiB / 40k tri production caps before atlas UVs. Atlas UV/bake
  parity for Sculta is still a projection, not shipped.
- Node contract: 37 contract nodes + 34 `<name>__geo` children = 71; `desk_rig`
  y=0.74; cat hierarchy/pivots/extras; cameras `cam_wide`/`cam_desk`; 8 unlit
  role materials (`hit`/`glow` BLEND); 26/26 production node extras preserved.
- Attributes: `NORMAL` only on `fan_display`, `screen_laptop`, `screen_monitor`;
  `TEXCOORD_0` present on all 7 runtime UV nodes; 10 atlas nodes are missing
  `TEXCOORD_0` (same intentional gap as the geometry-only experiment):
  `cat_body`, `cat_head`, `cat_tail`, `desk_baked`, `fan_blades`, `kbd_accent`,
  `paddle_glyphs`, `shadow_floor`, `shadow_wall`, `static`.

## 3. Visual comparison and metadata

`compare-cam-desk.png` and `compare-cam-wide.png` are rendered by
`scene/assembly/render-compare.ts` with Playwright Chromium (SwiftShader),
Three GLTFLoader + MeshoptDecoder, identical glTF cameras, neutral clay material
and hidden hit/shadow proxies. They show the smooth cat silhouette, larger head
and rounded ears/loops matching placement; remaining visible differences are
Sculta's lobed body approximation, primitive props and absence of atlas lighting.
The production clay/face-variant comparison set is in
`docs/audit-assets/2026-12-18-cat-redesign/` and documented in
`docs/cat-figurine.md`.

`visual-metadata.json` records weighted atlas allocation (259 parts, coverage
0.400758, total area 87.7575 m², weighted area 84.7149 m², scale 263.1308
px/√m², 259 non-overlapping rects), blade radial-averaging descriptors (world
hub/axis, step 0.0015) and shadow-decal math descriptors (ramp 0.15, blur 3,
fade constants, outer sRGB encoding), with exact gaps noted: no per-triangle
LSCM/seam UV unwrap, no pass light/pos/normal arrays, and no decal image output.

## 4. Unresolved gaps and risks

1. **Atlas UV + day/night bake are not part of Sculta.** Ten baked/shadow nodes
   lack atlas `TEXCOORD_0`; visual metadata is allocation/spec metadata only.
2. **Shadow decals are geometry + parameters only**; runtime sun shift/scale and
   decal content still come from production baked assets.
3. **Remaining geometry approximations.** Worst AABB delta is `cat_body` 3.80 mm
   (overlapping ellipsoid lobe loaf vs the production loft); head 0.77 mm and
   tail 0.95 mm; keyboard caps omit per-row tilt and close the underside; mouse,
   gamepad, headphones and slides use primitives/lofts.
4. **Materials are preview placeholders in Sculta**; production remains Blender/
   Cycles baked with unlit role materials.
5. **No Blender-free cutover.** Production `public/scene/*`, `scene/build.py`
   and `scene/run.sh` remain the shipped path; risk remains in atlas UV packing
   vertex inflation and lightmap parity if Sculta is promoted later.
