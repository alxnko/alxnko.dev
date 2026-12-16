# Sculta assembly + optimization experiment: alxnko.dev desk scene

Experiment branch `exp/sculta-assembly`, worktree `.worktrees/exp/sculta-assembly`
(base `origin/main` `f7d62fa`). Builds on the Sculta prototype from `exp/sculta-model`
(prototype source copied into [scene/sculta/](../../scene/sculta/) unchanged except output paths).
No production public assets or `scene/run.sh` were modified.

## TL;DR

- **The existing optimizer handles Sculta output well once it is mapped into the contract.** Raw Sculta prototype GLB is 284,676 B (5,922 tris, 8,574 stored verts, 55 mesh nodes, 27 PBR materials, no UV/cameras) -> existing `scene/optimize.ts` gives 74,084 B (5,922 tris, 3,533 welded verts, 3.84x smaller), before role mapping.
- **The 1.80 MB raw failure is the `load_scene()` round trip of production geometry, not Sculta geometry cost.** `load_scene()` re-exports 34,292 float32 vertices with generated NORMAL on all 34 nodes and TANGENT on all 17 UV nodes, no meshopt/quantization; that is 1,802,536 B (7.2x production). Breakdown and fixes below.
- **Versioned contract skeleton + proof assembler work.** [scene/assembly/desk.spec.json](../../scene/assembly/desk.spec.json) (specVersion 1) captures all 34 contract mesh nodes, `desk_rig`, hierarchy/TRS/pivots, `cam_wide`/`cam_desk`, 8 unlit role materials, runtime screen/glow/sky UV rules and texture references. [scene/assembly/assemble.ts](../../scene/assembly/assemble.ts) maps 52 Sculta proto parts into 9 contract nodes, generates 25 runtime/proxy contract nodes from the spec, and runs the existing `scene/optimize.ts`.
- **Assembled proof output:** `docs/experiments/sculta-assembly/desk.409c149b.glb` is **51,484 B / 6,156 tris (6,204 instanced; stats use unique mesh convention) / 3,652 verts / 34 mesh nodes / 8 role materials / 2 cameras / 71 total nodes** — same gLTF contract shape as production, no missing contract meshes, exact runtime screen/glow/sky UVs, exact pivots/cameras. Raw assembled 313,144 B -> optimized 51,484 B (6.08x).
- **Budget verdict:** optimized Sculta geometry is far under 250 KiB at prototype detail (51.5 KiB, no atlas UVs). At equivalent production detail (26,776 tris), extrapolation is **~230–270 KiB and borderline**: fits only if atlas UV seams keep stored vertex count around production density (~1.0–1.1 verts/tri, <=~30k verts). Per-face UV islands make the same 6.1k tris alone 166 KiB (17,926 verts); full detail would blow the budget.
- **Remaining blockers are the external bake/companion stage:** day/night atlas + procedural materials + AO/lighting, atlas UVs on 10 baked/shadow nodes, shadow decal UV/content, and missing geometry props (room/static, gamepad, etc.). Assembler preserves `TEXCOORD_0` if supplied; the prototype supplies none.
- **Tests:** [tests/unit/scene/assembly.test.ts](../../tests/unit/scene/assembly.test.ts) 7 tests pass; full `bun run test` = 31 files / 443 tests pass.

## 1. Raw vs optimized evidence

All sizes measured from committed artifacts (or reproduced from production/Sculta scratch). `tris`/`verts` follow `scene/optimize.ts`/`gltf-transform` summary convention (sum over unique meshes; glTF node reuse of shared meshes can add instance tris).

| Artifact | Bytes | Tris | Verts | Nodes / mesh nodes / meshes | Materials / cameras | Notes |
| --- | ---: | ---: | ---: | --- | --- | --- |
| Production `public/scene/desk.98d1b91b.glb` | 249,508 | 26,776 | 27,654 | 71 / 34 / 30 | 8 unlit / 2 | meshopt + quantized; POSITION 165,924 B, TEXCOORD_0 107,512 B, NORMAL 318 B (106 verts) |
| Sculta proto raw `proto-desk.glb` | 284,676 | 5,922 | 8,574 | 56 / 55 / 38 | 27 PBR / 0 | float32 POSITION+NORMAL 102,888 B each; indices 35,532 B; JSON 43,368 B; no UV/cameras; 1.45 verts/tri |
| Proto through existing `scene/optimize.ts` | 74,084 | 5,922 | 3,533 | 111 / 55 / 38 | 27 unlit-renamed / 0 | welded/quantized/meshopt; no UV; normals only on 3 LIT nodes; 3.84x smaller than raw proto |
| Assembled raw (contract + Sculta + spec generators) | 313,144 | 6,204 | 8,976 | 37 / 34 / 34 | 8 PBR / 2 | Blender-export-shaped input to `optimize.ts` |
| **Assembled optimized `desk.409c149b.glb`** | **51,484** | **6,156** (6,204 instanced) | **3,652** | **71 / 34 / 30** | **8 unlit / 2** | 6.08x smaller than raw; exact runtime UVs; 10 atlas UV nodes missing; same extensions as production |
| `load_scene(decoded production)` round trip | 1,802,536 | 26,336 | 34,292 | 69 / 34 / 24 | 8 PBR / 0 | 7.22x production; no meshopt/quantization/unlit; 0 cameras |

### Why `load_scene()` output is 1.80 MB

The round-trip GLB has 1,770,816 B decoded accessor data + 31,720 B JSON/container. Attribute breakdown:

| Attribute | Round-trip bytes | Round-trip verts | Production bytes / verts | Cause |
| --- | ---: | ---: | ---: | --- |
| POSITION | 411,504 | 34,292 | 165,924 / 27,654 | float32 VEC3 vs 14-bit quantized VEC3 (6 B/vert) |
| NORMAL | 411,504 | 34,292 | 318 / 106 | Sculta generates normals on all 34 nodes; runtime is unlit and reads normals only on 3 screen/fan-display nodes |
| TANGENT | 526,528 | 32,908 | 0 | generated on all 17 UV nodes; unused without normal maps/unlit PBR |
| TEXCOORD_0 | 263,264 | 32,908 | 107,512 / 26,878 | float32 VEC2 vs 12-bit quantized UV |
| indices | 158,016 | — | ~157,696 | 26,336 tris vs 26,776 (440 tris, 1.6%, not retained) |

Vertex duplication: stored vertices rise 27,654 -> 34,292 (**+24.0%**); UV-bearing vertices rise 26,878 -> 32,908 (**+22.4%**) because UV/normal seams are split for generated tangents/normals. Additionally the round trip loses `KHR_materials_unlit`, `EXT_meshopt_compression`, `KHR_mesh_quantization`, 2 cameras, and resets every non-`__geo` node TRS/pivot to identity. The file size is mostly uncompressed attributes (1.61 MB of the 1.80 MB), not Sculta modeling cost.

Raw proto itself is 284,676 B for only 5,922 tris because Sculta exports float32 POSITION+NORMAL for 8,574 stored vertices (per-part primitive vertices not welded), 38 meshes, 27 materials, and no compression. Existing `optimize.ts` welds those to 3,533 verts, strips normals except the 3 LIT nodes, quantizes and meshopts to 74,084 B. Mapping into the 34-node / 8-role contract drops it further to 51,484 B (assembler merges parts into contract nodes and removes 27-material bloat).

### Budget projection: fits 250 KiB only with UV-seam discipline

Synthetic UV experiments on the same prototype (scratch under `/tmp/opencode/sculta-assembly`):

| Variant | Optimized bytes | Verts | Notes |
| --- | ---: | ---: | --- |
| Prototype no UV | 51,484 | 3,652 | current proof; 10 atlas nodes missing UV |
| Planar continuous UV | 64,572 | 3,652 | +13,088 B (+25.4%), no extra splits |
| Per-face island UV | 166,044 | 17,926 | 2.91 verts/tri; simulates worst-case atlas seams |
| Production full detail | 249,508 | 27,654 | 9.0 B/stored vertex, 1.03 verts/tri |

Between the planar and split runs size scales at ~**7.1 B/stored vertex plus ~38.6 KB fixed overhead**. The 250 KiB budget (256,000 B) therefore corresponds to **<= ~30.5k stored vertices**. Production is at 27,654 verts (only ~10% headroom), so full 26,776-tri Sculta geometry fits ~230–250 KiB only if the companion unwrap/pack creates roughly production-like islands (about 1.0–1.1 stored verts/tri). Per-face islands at ~3 verts/tri (~80k verts) would be >600 KiB. Current 51 KiB covers 23% of production tris and partial props; fit at full parity is plausible but must be proven after UV/bake integration.

## 2. Contract spec format and proof assembler

### Spec: [scene/assembly/desk.spec.json](../../scene/assembly/desk.spec.json)

Extracted from production assets by [scene/assembly/extract-spec.ts](../../scene/assembly/extract-spec.ts) (`public/scene/manifest.json` + `desk.98d1b91b.glb`, read-only). Format `specVersion: 1` contains:

- `dimensions`: units/axes, `deskBase` 0.74, presets `[0.74, 0.95, 1.12]`, range `[0.7, 1.2]`, step, fanAxis.
- `nodes`: 37 entries = 34 contract mesh nodes + `desk_rig` group + 2 camera nodes. Each stores `parent`, `kind`, exact production `translation`/`rotation`/`scale`, material role, expected attributes, `uv` kind (`atlas`/`screen`/`sky`/`flat`/`none`), and `boundsLocal` (contract-node-local extents from production skeleton).
- `cameras`: `cam_wide`, `cam_desk`: node, parent, perspective `yfov`/`znear`/`zfar`/`aspectRatio`, and TRS.
- `materials`: 8 roles — `baked`, `screen`, `ring`, `hit` (BLEND), `glow` (BLEND), `led`, `shadow`, `sky` — all unlit, mapped to texture roles (atlas / runtime canvas / runtime tint / invisible / procedural).
- `textures`: atlas UV set `TEXCOORD_0` + day/night 2048/1024 WebP refs, runtime screen descriptors (`screens.laptop` flat quad, `screens.monitor` curved strip R1.5), runtime texture notes.
- `runtimeGenerators`: per-node generator contract: 2 screens, fan display, ring glow, window sky, keyboard glow quads, shadow quads, hit boxes, LED proxies, glyph proxy.
- `assembly.sourceMap`: prototype part names -> 9 contract nodes (52 parts), `ignoredSourceParts` (`screen_laptop`, `screen_monitor`, `ring_glow` solid protos replaced by runtime geometry), coverage notes.
- `manifest`: production manifest template (runtime metadata, atlas/poster refs); assembler clones it and updates `version`, `files.glb`, `stats`.

### Assembler: [scene/assembly/assemble.ts](../../scene/assembly/assemble.ts)

`bun scene/assembly/assemble.ts --sculta proto-desk.glb --spec scene/assembly/desk.spec.json --out-dir <dir>`:

1. Reads Sculta GLB (+ dequantizes if needed), computes source world matrices and contract world matrices from spec.
2. For each mapped contract node: bakes source parts to world, transforms by `inverse(contractNodeWorld) * sourceNodeWorld` into contract-node local coords, merges into one mesh per contract node, transforms normals and copies `TEXCOORD_0` when source provides it.
3. For non-Sculta nodes: generates exact runtime geometry from spec/manifest math — laptop flat quad (4v/2t, screen UV v=0 top), monitor curved strip (98v/96t, radius 1.4994, arc 0.53333, matches manifest corners), fan display, ring glow, window sky (YZ plane), keyboard glow footprints, shadow quads, hit boxes from local bounds; LEDs and paddle glyphs use bounds proxies.
4. Writes a raw Blender-export-shaped GLB (mesh attached to contract node, 8 role materials, cameras, TRS), then spawns the **existing** `scene/optimize.ts` (welds, dedups, strips non-screen normals, quantizes 14/12/8, meshopt, moves geometry to `<name>__geo`).
5. Writes content-hashed `desk.<sha8>.glb`, `manifest.json` (same shape as production manifest; atlas refs preserved from spec) and `assembly-report.json`.

### Coverage of the proof output

- **Preserved:** all 37 contract nodes, exact hierarchy/pivots/TRS (`desk_rig` y=0.74, cat body/head/tail chain, fan hub, screens, all hits/LEDs), `cam_wide`/`cam_desk` cameras + perspective params, 8 unlit role materials with BLEND only on `hit`/`glow`, meshopt/quantization extensions supported by `scripts/slim-gltf.mjs`, exact runtime UVs on all 7 runtime UV nodes (`screen_laptop`, `screen_monitor`, `fan_display`, `ring_glow`, `window_sky`, `kbd_glow`, `laptop_kbd_glow`).
- **Mapped from Sculta (52/55 parts, 9 nodes):** `static` (lower legs/feet only), `desk_baked`, `kbd_accent`, `cat_body`, `cat_head` (incl. ears), `cat_tail`, `fan_blades`, `ring`, `fan_ring`. No source parts unmapped or missing; mapped geometry world bounds match proto.
- **Generated exact runtime geometry (16 nodes):** `screen_laptop`, `screen_monitor`, `fan_display`, `ring_glow`, `window_sky`, `kbd_glow`, `laptop_kbd_glow`, `shadow_floor`/`shadow_wall` (geometry only, atlas UV missing), `hit_laptop`, `hit_monitor`, 5 `hit_paddle_*` boxes (exact skeleton bounds).
- **Proxies (9 nodes):** 8 `led_*` extent boxes and `paddle_glyphs` extent box (glyph shape missing); keyboard glow is one footprint quad instead of 99/103 per-key tiles.
- **Missing atlas UV (`missingAtlasUV`, 10):** `static`, `desk_baked`, `kbd_accent`, `paddle_glyphs`, `fan_blades`, `cat_body`, `cat_head`, `cat_tail`, `shadow_floor`, `shadow_wall`. No runtime UV/mesh missing.
- **Manifest:** `manifest.json` parses with `src/scene/manifest.ts`; references production atlas files (`atlas-day/night-*.webp`) as texture refs only; glb is `desk.409c149b.glb`.

## 3. Still impossible without external bake/companion

| Feature | Status in this path | Blocker / workaround |
| --- | --- | --- |
| Day/night atlas + procedural materials (brick/wave, laminate, wear, AO, lighting, exposure/denoise) | **Not reproduced** | Sculta `mat()` only scalar PBR/emissive; no shader graph, no path tracer. Keep Blender/Cycles as bake companion (or build a baker, 4–8+ weeks, high visual risk). |
| Atlas UVs on baked/shadow nodes | **Missing on 10 nodes** | Prototype calls no `unwrap()`; assembler preserves source `TEXCOORD_0` if present, but grouped/fixed-island atlas packing must come from companion (`bake.py` or custom packer). Needs splat/UV seam control to keep stored verts <=~30k. |
| Shadow decals (`shadow_floor`, `shadow_wall`) | Geometry quads generated; **atlas UV rect + baked multiply decal missing** | Need bake decal pass + UV rect; runtime sun-shift/scale metadata preserved via manifest template. |
| Procedural/live textures | Runtime screens/sky/glow geometry+UVs are generated; window sky shader unchanged | No GPU/CPU texture bake in Sculta; live screens/glow are runtime shaders/CanvasTextures so safe. |
| Geometry parity | Prototype 6.1k tris vs 26.8k production | Missing `static` room/floor/window frame/radiator/server body; `desk_baked` gamepad/props; detailed bevels/weighted details; LEDs/keyboard glow/paddle glyph shapes approximated. |
| Cameras, pivots, hierarchy, roles, runtime UVs, meshopt budget | **Solved by spec + assembler + existing optimizer** | No runtime `src/scene` changes needed; contract checks/tests pass. |
| Screens' normals / LIT set | Preserved via existing `optimize.ts` LIT list | Assembler includes normals on `screen_laptop`/`screen_monitor`/`fan_display`; optimizer keeps only those. |

## 4. Integration plan + estimate

Lowest visual risk is still hybrid: Sculta owns geometry/hierarchy/contract assembly; Blender/Cycles stays the offline UV/bake/texture companion. The proof already replaces the export+optimize contract glue; remaining work:

1. **Geometry parity port (5–8 dev-days):** finish room/static, server, gamepad, missing props, bevel/detail geometry in Sculta (or keep some in Blender); update `assembly.sourceMap`/spec coverage; verify `boundsLocal` and node pivots. Tri count target 26–27k.
2. **Companion UV + bake integration (3–5 dev-days):** run existing `scene/bake.py` or a small companion on assembled geometry to produce `TEXCOORD_0` on the 10 atlas nodes, day/night 4096 master -> 2048/1024 WebPs, shadow decal UV rects, neutral-grey tinted albedo regions; validate stored vertex count <=~30k and 250 KiB GLB budget. If mask/Bake pipeline cannot accept our raw GLB, export via a Blender import step first (still cheaper than full rewrite).
3. **Wire assembler into staging pipeline (2–3 dev-days total, ~1–2 remaining):** add `extract-spec` + `assemble` + existing `optimize.ts` in a staging work dir; feed hashed GLB/atlas outputs into existing `finalize.py`/manifest generation or adopt assembly manifest; keep public assets untouched until gates pass. Add spec version bump + contract test to CI.
4. **Parity validation and budget tuning (3–5 dev-days):** extend `tests/unit/scene/assembly.test.ts` guards (already covers current proof); pixel-diff posters day/night vs current hashed assets, Playwright scene/e2e tests, budget check, iterate geometry/UV seams. Rollback remains current Blender outputs.

**Total: ~13–21 dev-days** (consistent with the `sculta-model` estimate; contract/optimization uncertainty is now retired by this proof, with residual risk in bake/UV parity and visual geometry detail). Replacing Blender/Cycles entirely is still not recommended (4–8+ weeks, high visual risk).

## 5. Reproduce and verify

```bash
bun install --frozen-lockfile
# optional rebuild prototype (needs Sculta 0.4.8-dev); committed proto is already here
bash scene/sculta/run.sh   # writes proto-desk.glb + previews under docs/experiments/sculta-assembly

bun scene/assembly/extract-spec.ts public/scene/manifest.json public/scene/desk.98d1b91b.glb scene/assembly/desk.spec.json
bun scene/assembly/assemble.ts --sculta docs/experiments/sculta-assembly/proto-desk.glb --spec scene/assembly/desk.spec.json --out-dir docs/experiments/sculta-assembly
bun scene/assembly/measure.ts docs/experiments/sculta-assembly/desk.409c149b.glb public/scene/desk.98d1b91b.glb
bunx vitest run tests/unit/scene/assembly.test.ts
bun run test   # 31 files / 443 tests pass
```

Files:

- Spec + tools: [scene/assembly/desk.spec.json](../../scene/assembly/desk.spec.json), [lib.ts](../../scene/assembly/lib.ts), [extract-spec.ts](../../scene/assembly/extract-spec.ts), [assemble.ts](../../scene/assembly/assemble.ts), [measure.ts](../../scene/assembly/measure.ts)
- Prototype copy: [scene/sculta/desk.sculta](../../scene/sculta/desk.sculta), [run.sh](../../scene/sculta/run.sh), [README.md](../../scene/sculta/README.md)
- Artifacts: [proto-desk.glb](sculta-assembly/proto-desk.glb), [desk.409c149b.glb](sculta-assembly/desk.409c149b.glb), [manifest.json](sculta-assembly/manifest.json), [assembly-report.json](sculta-assembly/assembly-report.json)
- Tests: [tests/unit/scene/assembly.test.ts](../../tests/unit/scene/assembly.test.ts)
- Scratch measurements (not committed): `/tmp/opencode/sculta-assembly/{rt-prod.glb,proto-opt.glb,proto-uv-planar.glb,proto-uv-split.glb,measure-*.json}`
