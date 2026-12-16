# Night gradients experiment — `exp/night-gradients`

Branch: `exp/night-gradients` (historically based on `f7d62fa`; merged current `origin/main` at `a8adc73` before PR #31). Scope: dark-mode lighting banding, uneven glow and corner/shadow quantisation on the 3D desk.

## Result

**Kept:**
1. **Runtime white-noise dither** (`src/scene/materials.ts`): replaced the correlated interleaved-gradient noise (±1 LSB) with fixed-screen-space white-hash triangular dither at **±2.5 LSB peak** (`ditherRgb`, applied after colour-space conversion in baked/tinted/ghost/screen/sky shaders). It also covers day/night and mobile; no animation/time uniform, no CSP change, no bundle regression.
2. **Night atlas WebP quality raised to the budget ceiling** (`scene/finalize.py`): adaptive quality search picks **q99 for 2048** (356,824 B ≤ 460,800) and **q95 for 1024** (115,862 B ≤ 122,880). Daylight atlas encoding left unchanged.
3. **Poster dither before lossy encoding** (`scene/render_posters.py`): deterministic fixed-seed triangular dither at **±3 LSB** is applied to every rendered poster master (Blender's own 8-bit dither was erased by AVIF/WebP). Poster AVIF starts at q80 and steps down by 2 until under budget (day 800 lands at q78); poster WebP raised to q84. OG inherits the dithered night poster.
4. Assets regenerated with the working Blender 5.3.1 pipeline; GLB unchanged in content contract (regenerated hash, 243.2 KiB).

**Rejected / not changed:** lossless or 16-bit atlas encoding (over budget or no visible gain), AVIF atlas format (format/preload/budget churn for similar decoded metrics), removing master dither (mixed/no gain over WebP), day atlas quality increase (tiny decoded gain, large byte increase), bake exposure/tonemap/AO changes (noise source was downstream; would alter the calibrated look), shadow-decal blur/contact changes (not needed after dither/encoding; preserved existing look), extra glow/shadow shader dither (destination/baked dither already fixed measured plateaus; avoided additive-blend side effects). Raised-desk state was spot-checked at 1.12 m (no console/CSP errors).

## Blender environment diagnosis

`blender -b --factory-startup -P scene/bake.py` previously failed with `ModuleNotFoundError: No module named 'math'` / `'_posixsubprocess'`. Blender 5.3.1 embeds `/usr/lib/libpython3.14.so` and finds Python on `PATH`; `/home/alxnko/.local/bin/python3.14` (uv-managed, incomplete stdlib `lib-dynload` in this shell) was ahead of `/usr/bin/python3.14` in `PATH`.

Fix for commands/scripts without touching shell profiles:

```bash
PATH=/usr/bin:/bin:$PATH <command>
```

This makes Blender use `/usr/bin/python3.14` (`/usr/lib/python3.14/lib-dynload/math.cpython-314-x86_64-linux-gnu.so`). Full `bash scene/run.sh` then completed end to end on the RTX 5050 (OptiX, 4096² / 512 samples, ~16 min). `oidnDenoise`, `magick`, `avifenc`, `bun`, `/usr/bin/python3.14 + numpy/PIL` all worked.

## Stage-by-stage diagnostic

Evidence (all lossless PNG/JSON, not committed):
- `/tmp/opencode/night-gradients-evidence/stage-diagnostics.json`
- `/tmp/opencode/night-gradients-evidence/stages/` (full 16-bit/8-bit stage masters and downsampled/decoded atlases)
- `/tmp/opencode/night-gradients-evidence/stages/crops/{wall,glow,corner}/`
  - `stage0-linear-float16.png` (linear radiance clipped to 0..1, 16-bit)
  - `stage1-tonemapped-float16.png` (tone-mapped display-referred float16 master)
  - `stage2-master-undithered.png`, `stage2-master-dithered.png`
  - `stage3-downsample-2048.png`, `stage3-downsample-1024.png`
  - `stage4-webp-2048-decoded.png`, `stage4-webp-1024-decoded.png`
- Runtime/final regions: `/tmp/opencode/night-gradients-evidence/baseline-full/` and `/tmp/opencode/night-gradients-evidence/final/` (desktop 1440×900 DPR1 and mobile 412×915 CSS / DPR 2.625, canvas cap 1.5).

Atlas regions measured (4096 cache coordinates, same UVs for both rigs): wall `(50,1395)-(241,1555)`, glow `(35,1555)-(154,1734)`, corner `(147,1734)-(388,1837)`. Metrics: `eq` = adjacent pixels exactly equal (higher = flatter); `run_max` = longest identical-colour horizontal/vertical run (px); `lapStd` = local Laplacian std; PSNR against the 16-bit tone-mapped float reference.

### Wall (191×160 atlas texels)

| Stage | eq | run_max | lapStd | PSNR vs float ref |
|---|---:|---:|---:|---:|
| Stage 1 tone-mapped float16 (direct 8-bit rounding) | 0.339 | 26 | — | — |
| Stage 2 master undithered (4096) | 0.343 | 26 | 1.03 | 58.91 dB |
| Stage 2 master dithered (4096) | 0.233 | 11 | 2.09 | 54.14 dB |
| Stage 3 downsample 2048 PNG | 0.168 | 11 | 1.37 | 56.91 dB |
| Stage 3 downsample 1024 PNG | 0.069 | 9 | 1.20 | 58.28 dB |
| Stage 4 decoded WebP 2048 (q96 baseline) | 0.439 | 24 | 1.75 | 47.2 dB vs stage3; 48.77 vs ref |
| Stage 4 decoded WebP 1024 (q94 baseline) | 0.184 | 12 | 1.92 | 48.28 vs stage3; 47.50 vs ref |

### Glow and dark corner (same stages)

| Region / stage | eq | run_max | lapStd |
|---|---:|---:|---:|
| Glow: stage 1 direct 8-bit rounding | 0.406 | 179 | — |
| Glow: stage 2 master dithered | 0.265 | 23 | 2.16 |
| Glow: stage 3 downsample 2048 | 0.214 | 61 | 1.47 |
| Glow: stage 4 WebP 2048 decoded | 0.473 | 68 | 1.83 |
| Corner: stage 1 direct 8-bit rounding | 0.776 | 241 | — |
| Corner: stage 2 master dithered | 0.322 | 20 | 2.09 |
| Corner: stage 3 downsample 2048 | 0.460 | 38 | 1.24 |
| Corner: stage 4 WebP 2048 decoded | 0.791 | 60 | 0.98 |

Linear float wall radiance in the region: RGB mean `0.157, 0.200, 0.299`, luma p1/p50/p99 `0.109/0.187/0.352`; linear near-corner radiance median `0.0001` (mostly the fade-to-background), so the corner has very few 8-bit levels before dither. Stage 1's fractional 8-bit quantization error is 0.288 LSB RMS (continuous), confirming the tone-map itself is not the dominant banding source.

**Diagnosis:** 8-bit master dither (±1 LSB) is visibly broken by 2×/4× Lanczos downsampling and then largely smoothed away by lossy WebP, producing flat plateaus with 2–9 LSB steps (glow/corner especially). The old runtime dither was spatially correlated (diagonal IGN) and only ±1 LSB peak, too weak to hide the decoded envelope; it also left its own cross-hatch pattern in contrast-stretched crops. Fixing runtime dither gave the largest measured win; raising WebP quality marginally improved decoded PSNR/run lengths.

## Runtime dither experiment

Measured on desktop wide dark regions at full canvas resolution (1440×900; mobile canvas 618×1372 capped at 1.5 DPR). Variants:

| Runtime shader dither | wall eq / run_max | glow eq / run_max | corner eq / run_max | floor eq / run_max | mobile desk wall run_max |
|---|---:|---:|---:|---:|---:|
| Baseline: IGN ±1 LSB | 0.264 / 13 | 0.135 / 11 | 0.482 / 16 | 0.433 / 15 | 60 |
| IGN ±2 LSB | 0.218 / 7 | 0.088 / 4 | 0.345 / 7 | 0.309 / 7 | 27 |
| White hash ±2 LSB | 0.170 / 11 | 0.091 / 8 | 0.281 / 13 | 0.275 / 13 | 28 |
| White hash ±2.5 LSB (kept) | 0.139 / 7 | 0.076 / 8 | 0.232 / 10 | 0.226 / 10 | 18 |
| White hash ±3 LSB | 0.121 / 7 | 0.063 / 5 | 0.195 / 9 | 0.193 / 10 | 16 |
| Hash12 ±2.5 LSB | 0.136 / 12 | 0.071 / 6 | 0.225 / 14 | 0.216 / 16 | 18 |

(The table above was measured with the pre-optimised atlas; the final sin-hash white dither at ±2.5 gave the best balance on final assets: desktop wall run 15→7 wide / 15→9 desk, corner 16→10, glow 11→6, floor 15→10, mobile desk wall 60→22, mobile light 88→45. ±3 LSB reduced runs by a further 1–3 px but increased contrast-stretched grain; IGN ±2.5 showed a visible diagonal cross-hatch; Hash12 had longer runs in the actual screenshot.)

Selected code:
```glsl
vec3 ditherRgb(vec3 c) {
  vec2 p = floor(gl_FragCoord.xy);
  float a = fract(sin(dot(p, vec2(12.9898, 78.233))) * 43758.5453);
  float b = fract(sin(dot(p + vec2(17.0, 53.0), vec2(78.233, 12.9898))) * 43758.5453);
  return clamp(c + (a + b - 1.0) * 2.5 / 255.0, 0.0, 1.0);
}
```
Used by `bakedMaterial` (and inherited by `tintedMaterial`/`ghostMaterial`), `screenMaterial`, `skyMaterial`.

Final screenshot region metrics (baseline → final, full canvas res):

| View / region | eq | run_max | p95 run | lapStd |
|---|---:|---:|---:|---:|
| Desktop desk dark wall | 0.426 → 0.190 | 15 → 9 | 4 → 2 | 2.46 → 4.55 |
| Desktop desk dark glow | 0.155 → 0.087 | 11 → 6 | 2 → 2 | 2.69 → 4.43 |
| Desktop wide dark wall | 0.264 → 0.138 | 13 → 7 | 3 → 2 | 2.64 → 4.59 |
| Desktop wide dark glow | 0.135 → 0.074 | 11 → 6 | 2 → 2 | 2.71 → 4.46 |
| Desktop wide dark corner | 0.482 → 0.229 | 16 → 10 | 5 → 3 | 2.43 → 4.33 |
| Desktop wide dark floor | 0.433 → 0.220 | 15 → 10 | 5 → 3 | 5.38 → 6.33 |
| Desktop desk light wall | 0.407 → 0.191 | 15 → 10 | 4 → 2 | 2.46 → 4.42 |
| Desktop wide light wall | 0.413 → 0.202 | 15 → 9 | 4 → 2 | 2.51 → 4.55 |
| Mobile desk dark wall | 0.532 → 0.390 | 60 → 22 | 5 → 4 | 1.35 → 1.73 |
| Mobile wide dark wall | 0.469 → 0.342 | 40 → 28 | 5 → 3 | 1.42 → 1.78 |
| Mobile desk light wall | 0.702 → 0.478 | 88 → 45 | 10 → 5 | 1.41 → 1.78 |
| Mobile wide light wall | 0.586 → 0.411 | 42 → 26 | 7 → 4 | 1.59 → 1.91 |

Region PSNR baseline→final (dither change; MAE ~1–1.3 code values, p99 ≤4): desk dark wall 43.99 dB, wide dark wall 43.83, glow 45.34–45.86, corner 46.55, floor 46.46. Full-frame PSNR 44.8–49.7 dB across desktop/mobile day/night. No page/console/CSP errors in screenshot runs.

## Atlas encoding experiments

Using the fresh baseline 4096 night master, decoded WebP against float reference:
- Baseline q96/94: 2048 277,840 B; 1024 107,066 B.
- **Kept q99/95:** 2048 356,824 B (PSNR 48.83 wall, corner run 60→56, lap 0.98→1.14); 1024 115,862 B (wall PSNR 47.56, corner run 33→25, lap 1.27→1.50). Adaptive `webp(..., step=1)` guarantees budgets.
- Lossless WebP: 2048 876,846 B, 1024 373,560 B — **over budgets**. ImageMagick/libwebp near-lossless defines were ignored/not exposed; lossless only.
- 16-bit master resize (`f16`) vs 8-bit undithered vs dithered at same q: wall PSNR differed by only ~0.1–0.3 dB; **not worth** changing bake PNG format/precision. Undithered master gave similar decoded metrics (q99 wall eq 0.409/run 20 vs 0.421/16); **kept** existing master dither to avoid poster-regeneration side effects.
- AVIF atlas q80/90/95 kept similar byte/quality tradeoff (2048: 155/228/370 KB; 1024: 75/109/167 KB) and would require format switch in manifest/loader/preload/tests; **rejected**.
- Selective wall-island lossless split requires second atlas/material/draw call and UV rework for ~1.5% atlas area; not justified given runtime dither + q99 result; **rejected**.
- Day atlas q82/78 vs q94/98: 2048 PSNR 46.3 → 48.7 dB for 163 KB → 419 KB; no visual plateau change; **kept existing day encoding**.

## Poster / OG experiments

Baseline decoded night 1600 wall: eq 0.905, run_max 100, lapStd 1.68 at 36,409 B AVIF q60 (master was dithered, codec erased it). Raising AVIF to q78/q80 alone only moved eq to 0.885/0.877, run_max ~90. Adding deterministic ±3 LSB triangular dither to the poster master before encoding:
- night 1600 AVIF q80: 72,364 B, eq 0.804, run_max 64, p95 14; WebP q84 66,414 B.
- night 800 AVIF q80: 34,812 B, eq 0.739, run_max 52, p95 11.
- day 1600 AVIF q80: 84,273 B, eq 0.755, run_max 37, p95 11 (baseline eq 0.869/run_max 66).
- day 800 AVIF q78 (adaptive from 80): 41,911 B, eq 0.832, run_max 43 (baseline 0.894/60).
- WebP fallback is weaker: ±3 LSB at q92 gives night wall eq 0.848 / run 76; ±4 LSB at q92 gives eq 0.636 / run 37 but sizes grow to 109–135 KB. AVIF q88+ with ±3 LSB jumps to 175–233 KB, over the 90/45 KB budgets; AVIF q80/q78 with WebP q84 is the safe winner.
- OG wall region: eq 0.483 → 0.205, run_max 28 → 10, lapStd 1.41 → 3.22; `/og.png` grows 526,104 → 681,114 B (crawler-facing lossless PNG, never loaded by the page; `scripts/budget.ts` now caps it at 700 KB).

## Chosen source changes

- `src/scene/materials.ts`: white-noise triangular dither ±2.5 LSB (sin hash, fixed screen space); comment updated.
- `scene/finalize.py`: per-rig adaptive WebP start/step (night 2048 q99/1024 q95 step 1; day unchanged q82/78 step 4); poster AVIF starts q80 step 2, WebP q84.
- `scene/render_posters.py`: numpy triangular dither ±3 LSB after each render, saved lossless PNG before finalize.
- Regenerated `public/scene/*` + `public/og.png` + `manifest.json` from the working Blender 5.3.1 pipeline (fresh hashed filenames; old stale files removed).

## Evidence paths

- Stage crops / masters: `/tmp/opencode/night-gradients-evidence/stages/crops/` and `/tmp/opencode/night-gradients-evidence/stages/`
- Stage metrics JSON: `/tmp/opencode/night-gradients-evidence/stage-diagnostics.json`
- Baseline fresh screenshots (before): `/tmp/opencode/night-gradients-evidence/baseline-full/`
- Final screenshots (after): `/tmp/opencode/night-gradients-evidence/final/`
- Raised-desk state sanity (`1.12 m`): `/tmp/opencode/night-gradients-evidence/final-desk-height/`
- Poster/atlas encoding trials: `/tmp/opencode/night-gradients-evidence/enc-tests/`, `atlas-tests/`, `day-atlas-tests/`
- Decoded final assets: `/tmp/opencode/night-gradients-evidence/new-assets/`

## Risks / limits

- Full Playwright e2e suite: 260 passed, 24 skipped (run with E2E_PORT=4337 because a stale external serve-dist process held the default port); CSP/console checks clean. Targeted screenshot runs (desktop/mobile, day/night, desk/wide) reported no console/page/CSP errors.
- Verification: `bun run lint` pass (0 errors, 0 warnings, 1 pre-existing hint); `bun run test:scene-cache` pass (25 entries) after merging #28; `bun run test` 436/436 pass (earlier known `edge.test` timing flake passed on isolated rerun); `bun run build` pass; `bun run budget` pass (initial JS 30.2/30.3 KiB, CSS 7.2/10 KiB, fonts 55.7/60 KiB, lazy 3D JS 168.5/170 KiB, lazy text 3.7/6 KiB, GLB 243.2/250 KiB, atlas-1024 113.1/120 KiB, atlas-2048 348.5/450 KiB, poster-800 40.9/45 KiB, poster-1600 82.3/90 KiB, og.png 665.2/700 KiB).
- Dither is static screen-space noise; its hash uses `sin` and relies on highp fragment precision (WebGL2 normally provides it). On mediump-only hardware the exact noise pattern may differ, so visual distribution is not guaranteed identical there; no timing/frame dependence.
- Poster AVIF quality trade-off is tuned to current masters; adaptive loop steps down by 2 if a future bake exceeds budgets, so day 800 already sits at q78 (41.9/45 KiB).
- `og.png` grew to 681 KB and is capped at 700 KB in `scripts/budget.ts`; if OG bandwidth matters, generating OG from an independently dithered/resized master or adding a PNG palette/optimizer would be a small follow-up.
- Blender 5.3.1 regeneration changed UV packing/content hashes versus the old committed 5.2 assets (visual layout equivalent; baseline/final screenshots above are both from the regenerated 5.3.1 assets, so comparisons are apples-to-apples). README requirements now state Blender 5.3.1; where uv Python precedes `/usr/bin` in `PATH`, prefix scene commands with `PATH=/usr/bin:/bin:$PATH`. Evidence under `/tmp/opencode/night-gradients-evidence/` is local scratch, not committed; the tables/method in this report are the durable record.
