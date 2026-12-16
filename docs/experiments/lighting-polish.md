> Note: comparison PNGs from this experiment are not committed (6.9 MB); the report keeps the measured numbers and reproduction commands.

# Lighting polish experiment — `exp/lighting-polish`

Branch: `exp/lighting-polish` (from `origin/main` at `8b6bc3f`). Scope: smooth gradients and day/night lighting on the 3D desk without changing scene architecture or committed assets.

## Result

**Keep:** one shared, static display-space triangular dither applied to the baked atlas material in both themes, and to the procedural sky and glass sheen shaders.

**Reject:** atlas mipmaps + anisotropy 8 (no measurable still-image gain, large software-GL render cost). **Blocked:** poster/atlas re-encode changes; the checked-out Blender 5.3.1 installation cannot run the scene scripts in this environment, so masters cannot be regenerated reproducibly.

Changed source: `src/scene/materials.ts` only (+16/−8 lines). No bundle, markup, CSS, manifest, or asset bytes changed. Budget still passes.

## Pipeline inspection

- Every baked surface is unlit: one shared sRGB 8-bit atlas per theme (`public/scene/atlas-{day,night}-{1024,2048}.webp`) sampled in `bakedMaterial`, with day/night `mix` in linear light then `#include <colorspace_fragment>`.
- `bakedMaterial` previously applied a static triangular dither **only when `uMix > 0`** (night), with amplitude scaled by `uMix`. In daylight (`uMix = 0`) no dither ran, so smooth wall/floor/shadow gradients were quantised directly to 8 bits. During a theme cross-fade the dither amplitude ramped with the mix.
- `tintedMaterial` and `ghostMaterial` clone `bakedMaterial`'s fragment shader, so they inherit any baked-material dither automatically.
- `skyMaterial` (procedural day/night gradient) and `screenMaterial` (fresnel / sheen gradient) had no output dither.
- `glowMaterial` is additive over the dithered baked pass; its final 8-bit addition inherits dither from the destination, so no source-side dither was needed there.
- `shadowMaterial` is a multiply decal drawn over the dithered baked pass; measured shadow gradients improved with the destination dither alone.
- Atlas bake (`scene/bake.py:save_png`) already adds fixed-seed triangular dither before PNG quantisation. Offline posters (`scene/render_posters.py`) are rendered from the atlas and encoded by `scene/finalize.py` as AVIF q60 / WebP q80; the atlas encoders use day q82/78 and night q96/94.
- No CSS gradients exist in `src/`; CSS lighting effects are `text-shadow` / `drop-shadow` halos and a light-theme backdrop blur. No CSS change was made.
- Texture settings baseline: atlas `LinearFilter`, `generateMipmaps = false`, anisotropy capped at 4. Mobile picks the 1024 atlas and caps DPR at 1.5; desktop caps at 2.

## Root cause evidence (baseline)

Measured on Chromium 153 via Playwright/Noble Linux, 1440×900 DPR 1 (ANGLE SwiftShader Vulkan software renderer), with the intro settled and no console/page errors.

Metrics on smooth regions of the PNG screenshot:
- `eq`: fraction of adjacent pixel pairs that are exactly identical (higher = more flat banding).
- `mean/p95/max run`: length in pixels of identical-colour horizontal runs.
- `lapStd`: standard deviation of the 4-neighbour Laplacian (higher = local dither/grain; near zero = posterised).

| View / region | eq | mean run | p95 run | max run | lapStd |
|---|---:|---:|---:|---:|---:|
| Day desk wall, baseline | 0.739 | 3.80 | 19 | 71 | 0.592 |
| Day desk wall, after | 0.403 | 1.67 | 4 | 15 | 2.503 |
| Day desk shadow, baseline | 0.586 | 2.40 | 10 | 67 | 17.430 |
| Day desk shadow, after | 0.336 | 1.50 | 4 | 15 | 17.573 |
| Day desk glow/wall, baseline | 0.876 | 7.91 | 34 | 84 | 0.447 |
| Day desk glow/wall, after | 0.469 | 1.88 | 5 | 15 | 2.526 |
| Day wide wall, baseline | 0.792 | 4.75 | 17 | 79 | 0.550 |
| Day wide wall, after | 0.440 | 1.78 | 5 | 15 | 2.506 |
| Day wide floor, baseline | 0.345 | 1.52 | 3 | 31 | 11.280 |
| Day wide floor, after | 0.207 | 1.26 | 3 | 9 | 11.517 |
| Night desk wall, baseline | 0.381 | 1.61 | 4 | 15 | 2.525 |
| Night desk wall, after | 0.381 | 1.61 | 4 | 15 | 2.525 |
| Night wide wall, baseline | 0.299 | 1.42 | 3 | 16 | 2.534 |
| Night wide wall, after | 0.298 | 1.42 | 3 | 16 | 2.534 |

Night was already dithered and is unchanged (pixel diff MAE 0.004 on desk dark; remaining changed pixels are dynamic LEDs/clock text). Day gradients now have the same plateau-breaking level as night.

Full-frame baseline→after diff:
- Desktop desk light: MAE 0.223, p99 1; dark: MAE 0.004, p99 0.
- Desktop wide light: MAE 0.295, p99 1; dark: MAE 0.025, p99 1.
- Mobile (412×915 CSS, DPR 2.625 capped to 1.5, 1082×2402 screenshot): light desk MAE 0.264, p99 1; light wide MAE 0.265, p99 1; dark frames MAE 0.009–0.024.
- Browser runs reported `ERRORS []` (no pageerrors, console errors, or CSP violations).

Offline poster check before changes: decoded night/day posters also showed flat gradients (e.g. poster-day wall `max run 71`, `p95 19`, poster-night wall `max run 29`, `p95 12`) because the poster is rendered before the runtime shader dither and then encoded at q60/q80. This remains a follow-up dependency (see below).

## Changes kept

`src/scene/materials.ts`:
- factored the existing static triangular dither into a shared GLSL helper `ditherRgb` (±1 8-bit LSB peak, two interleaved-noise terms, no time uniform);
- applied it after `#include <colorspace_fragment>` in `bakedMaterial` for both themes instead of only `uMix > 0`;
- applied the same helper to `skyMaterial` and `screenMaterial`.

`tintedMaterial` and `ghostMaterial` still replace the source lines and therefore inherit the dither. `glowMaterial`, `emissiveMaterial`, `windowMaterial`, and `shadowMaterial` are deliberately untouched.

## Performance measurement

Playwright + Chromium 153 + SwiftShader (software WebGL). Two measurements per build:
1. `gl.readPixels(1×1)`-forced full-resolution render afterwards (median of 5-frame batches), and
2. requestAnimationFrame intervals during a 60-step pointer drag at the desk (`softwareGL` adaptive resolution active).

| Measurement | Baseline | After shared dither |
|---|---:|---:|
| desk dark, ms/frame (median) | 100.00 | 99.14 |
| desk light, ms/frame (median) | 98.12 | 102.90 |
| wide light, ms/frame (median) | 28.86 | 30.18 |
| wide dark, ms/frame (median) | 87.50 | 80.86 |
| drag rAF frames | 211 | 194 |
| drag rAF mean / p95, ms | 26.6 / 50.0 | 25.8 / 50.0 |

Within run-to-run noise on this software renderer; no measurable cost attributable to the dither. Hardware GPU timings were not available in this environment.

## Rejected experiment: atlas mipmaps + anisotropy 8

Tried `LinearMipmapLinearFilter`, `generateMipmaps = true`, anisotropy 8 on the atlas textures.

- Still-image diff under identical camera/theme: desktop MAE 0.033–0.039, p99 1; mobile MAE 0.010–0.019, p99 0. No gradient/plateau improvement; only subtle anti-aliasing of already-small details and edge differences. (Differences >5 LSB were dynamic cat/LED/clock pixels.)
- SwiftShader full-resolution bench regressed roughly 2×:

| Measurement | No mipmaps (baseline) | Mipmaps + aniso 8 |
|---|---:|---:|
| desk dark, ms/frame | 93.06 | 206.74 |
| desk light, ms/frame | 93.30 | 202.04 |
| wide light, ms/frame | 28.10 | 53.04 |
| wide dark, ms/frame | 88.50 | 175.72 |
| drag rAF mean / p95, ms | 24.3 / 49.9 | 41.9 / 66.7 |

The atlas is already high-quality texture content viewed mostly magnified; the memory/upload/filter cost is not justified by a measurable visual change. Reverted `src/scene/index.ts` to the baseline texture settings.

## Blocked follow-up: poster and atlas re-encode

`bun run scene` could not run in this environment: Blender 5.3.1 fails at startup with missing stdlib imports (`ModuleNotFoundError: No module named 'math'`, `_posixsubprocess`). Therefore source PNG masters cannot be regenerated and no poster/atlas assets were changed. Current committed encoding has large budget headroom:

- atlas day 2048: 165,770 B at q82 (budget 460,800 B); day 1024: 73,496 B at q78 (budget 122,880 B)
- atlas night 2048: 274,098 B at q96 (budget 460,800 B); night 1024: 109,936 B at q94 (budget 122,880 B)
- posters (AVIF q60 / WebP q80): day 1600 43,341 B / 64,762 B; day 800 23,422 B / 34,222 B; night 1600 36,713 B / 56,838 B; night 800 17,266 B / 25,624 B (AVIF budgets 92,160 B / 46,080 B)

Next step when a working scene toolchain is available: regenerate masters, measure raising poster AVIF q60 (and day atlas q82/78) while keeping existing budgets and verifying dither/gradient plateau metrics plus file sizes; enable render dither in the poster master if absent. Rejected for now because it is not reproducible and cannot be validated against untouched masters.

## Screenshots

All captured at Chromium 153, intro settled, no console errors.

- Baseline day desk: [`lighting-polish/baseline-desktop-desk-light.png`](lighting-polish/baseline-desktop-desk-light.png)
- After day desk: [`lighting-polish/after-desktop-desk-light.png`](lighting-polish/after-desktop-desk-light.png)
- Baseline night desk: [`lighting-polish/baseline-desktop-desk-dark.png`](lighting-polish/baseline-desktop-desk-dark.png)
- After night desk: [`lighting-polish/after-desktop-desk-dark.png`](lighting-polish/after-desktop-desk-dark.png)
- Baseline day wide: [`lighting-polish/baseline-desktop-wide-light.png`](lighting-polish/baseline-desktop-wide-light.png)
- After day wide: [`lighting-polish/after-desktop-wide-light.png`](lighting-polish/after-desktop-wide-light.png)
- Baseline mobile day desk: [`lighting-polish/baseline-mobile-desk-light.png`](lighting-polish/baseline-mobile-desk-light.png)
- After mobile day desk: [`lighting-polish/after-mobile-desk-light.png`](lighting-polish/after-mobile-desk-light.png)
- Contrast-boosted day wall comparison (left baseline / right after): [`lighting-polish/wall-light-contrast-comparison.png`](lighting-polish/wall-light-contrast-comparison.png)

## Verification

- `bun run lint`: pass; 0 errors, 0 warnings, 1 existing hint (`src/term/lazy.ts`).
- `bun run build`: pass.
- `bun run budget`: pass — initial JS 30.2 KB / 30.3 KB, lazy 3D JS 168.6 KB / 170.0 KB, CSS 7.2 KB / 10 KB, fonts 55.7 KB / 60 KB, GLB 243.7 KB / 250 KB, atlases and poster AVIF budgets pass.
- `bun run test`: 435/436 pass. One pre-existing machine-timing flake in `tests/unit/term/edge.test.ts` (`a full 256-char line of operators parses and runs quickly`, limit 200 ms; failed at 352 ms on baseline and 1233 ms on final under this loaded host). Unrelated to the scene shader change.
- Browser screenshot runs: desktop 1440×900 DPR 1 and mobile 412×915 DPR 2.625 (cap 1.5) for day/night desk/wide; no page/console errors. Full Playwright e2e suite was not run (cached browser revision does not match the repo's `playwright-core` expectation).
- Day/night transition logic was not changed; dither is now constant through the cross-fade instead of scaling with `uMix`.
