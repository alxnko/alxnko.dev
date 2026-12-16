# KTX2 atlases experiment (`exp/ktx2`)

**Recommendation: reject.** Stock `three` `KTX2Loader` is incompatible with the site's strict
CSP + Trusted Types (`trusted-types 'none'`, no `'unsafe-eval'`), adds ~285 KB gz of runtime
JS/WASM and breaks both existing JS budgets, and increases total visit transfer by 167%
(desktop) / 366% (mobile). It cuts atlas VRAM 75% desktop (BC7) / 87.5% mobile (ETC2) and keeps
visual parity acceptable (PSNR 40–43 dB, SSIM ~0.99 vs WebP), but that does not justify the
network, starter-code and CSP costs here.

Prototype lives behind the branch-local `?ktx2` query flag on this branch; default path is
unchanged WebP. `?ktx2` falls back to WebP if `KTX2Loader` fails (so strict CSP still boots 3D,
after wasting the failed downloads).

## Baseline (current WebP path)

- Four atlases in `public/scene`: `atlas-{day,night}-{2048,1024}.<sha8>.webp`; loaded via
  `TextureLoader` in `src/scene/index.ts` with `flipY=false`, `colorSpace=SRGBColorSpace`,
  `minFilter=LinearFilter`, `generateMipmaps=false`, `anisotropy=min(4,max)`. No mipmaps, so
  anisotropy has no effect.
- `big` desktop threshold (`!mobile && min(dpr,2)*width >= 1400 && memory>=8`) picks 2048;
  mobile/other picks 1024. Head gate preloads glb + matching atlas; the other theme's atlas is
  warmed in `requestIdleCallback` after ready.
- Budgets: `atlas-*-1024` ≤ 120 KB, `atlas-*-2048` ≤ 450 KB; lazy 3D JS ≤ 170 KB gz; initial JS ≤
  30.25 KB gz; lazy text JS ≤ 6 KB gz (`scripts/budget.ts`).
- Baseline atlas transfers (both themes in a visit): 439,868 B (429.6 KiB) desktop 2048;
  183,432 B (179.1 KiB) mobile 1024. Per theme: night 274,098 / day 165,770 desktop;
  night 109,936 / day 73,496 mobile.
- Measured WebGL texture allocations (WebGL2 shim; headless Chromium + ANGLE/NVIDIA RTX 5050):
  each 2048 RGBA8 atlas = 16,777,216 B; each 1024 = 4,194,304 B. Total texture memory also
  includes the live monitor CanvasTexture (2048×858 = 7,028,736 B desktop; 1024×429 = 1,757,184 B
  mobile), 256×128 fan readout (131,072 B) and 1×1 = 4 B:
  - desktop: 23,937,028 B with initial atlas, 40,714,244 B once both themes are loaded;
  - mobile: 6,082,564 B initial, 10,276,868 B both.

## Tooling and encoding

Official KTX-Software v4.4.2 (`ktx create`) was downloaded to `/tmp` (not committed, not a
runtime dependency); `@gltf-transform/cli@4.5.0` only shells to `ktx create` and was not needed.
Source PNGs were decoded from the shipped lossy WebP (no bake master available locally), so
exchange quality is a second-generation encode: results are a conservative parity bound, not
the ideal master-PNG encode.

Commands used for the shipped prototype (repeat per rig/size):

```sh
magick public/scene/atlas-day-2048.<hash>.webp -strip PNG24:atlas-day-2048.png
ktx create --format R8G8B8_SRGB --encode basis-lz --qlevel 192 --clevel 2 \
  --assign-tf srgb --assign-primaries bt709 --threads 12 \
  atlas-day-2048.png atlas-day-2048.<sha8>.ktx2
```

Published hashed KTX2 files: `atlas-{day,night}-{2048,1024}.<sha8>.ktx2` (ETC1S, qlevel 192,
non-mipmapped, sRGB/BT709 DFD). Manifest gains `files.atlasKtx2`; hash is first 8 hex of SHA-256.
`scene/finalize.py` is not wired for KTX2 encoding yet; prototype assets/manifest are committed
as generated.

Encoding matrix (bytes):

| Variant | day 2048 | night 2048 | day 1024 | night 1024 | Fits budgets? |
| --- | ---: | ---: | ---: | ---: | --- |
| WebP baseline (q82 day / q96 night) | 165,770 | 274,098 | 73,496 | 109,936 | yes |
| ETC1S q128 | 262,467 | 191,703 | 97,137 | 73,258 | yes |
| ETC1S q160 | 289,524 | 211,702 | 109,570 | 83,269 | yes |
| ETC1S q192 (prototype) | 306,724 | 223,066 | 119,636 | 91,189 | yes (1024 day 3,244 B margin) |
| ETC1S q224 | 317,972 | 231,313 | 127,339 | 95,355 | no (1024 day > 120 KB) |
| ETC1S q255 | 327,920 | 239,964 | 128,836 | 95,355 | no (1024 day > 120 KB) |
| ETC1S q128 + mips | 394,560 | 295,826 | 137,596 | 110,569 | no (1024 day > 120 KB) |
| UASTC q2 + zstd 18 | 1,477,925 | 1,155,979 | 526,516 | 426,226 | no (2.3–5× over) |
| UASTC q2 + zstd 18 + mips | 2,277,185 | 1,810,008 | 771,619 | 632,667 | no |
| UASTC q2 RDO10 + zstd 22 (day 2048) | 1,136,497 | — | — | — | no |
| AVIF q60 (alternative, transfer only) | 150,328 | 101,866 | 67,004 | 47,247 | yes |

AVIF q60 reduces atlas transfer ~43% (desktop both: 252,194 vs 439,868 B; mobile: 114,251 vs
183,432 B) with no GPU memory change; not loaded in this prototype, worth a separate transfer-
only experiment.

## Prototype behavior and measurements

Implementation (`?ktx2`):
- `src/scene/index.ts` dynamically imports `three/examples/jsm/loaders/KTX2Loader.js` only when
  flag + `manifest.files.atlasKtx2` exist; `detectSupport(renderer)`; `loader.init()` starts
  transcoder fetch alongside atlas. Vite emits `basis_transcoder` JS/WASM to `_astro/` (hashed,
  immutable) because `KTX2Loader` references them via `new URL(...)`; no public copy needed.
- Texture settings match WebP: flipY false, sRGB, LinearFilter (mipmapped variant uses
  LinearMipmapLinearFilter), no generated mipmaps, anisotropy ≤4.
- Preload gate serves KTX2 `as=fetch` when `?ktx2` is in the URL; `_headers` caches
  `/scene/*.ktx2` immutable.
- Failure fallback: first failed KTX2 load logs a warning and uses WebP for the rest of the
  mount. Dynamic import keeps the WebP path's static code identical when flag is off.

### Strict CSP and Trusted Types (hard blocker)

On the production build without relaxation, Chromium `?ktx2` fails before first atlas upload:

1. **Trusted Types blocks `new Worker(blobURL)`**: console error
   `This document requires 'TrustedScriptURL' assignment. The action has been blocked.`
   (`trusted-types 'none'` cannot create a trusted script URL policy). Before failing, the page
   fetches 866,877 B: KTX2 night atlas 223,066 + KTX2Loader chunk 58,949 + basis_transcoder.js
   57,529 + basis_transcoder.wasm 527,333. Prototype fallback then loads WebP night and warms
   WebP day; page still becomes 3D `ready`, but wasted bytes are unacceptable for adoption.
2. **Even if Trusted Types were relaxed**, `basis_transcoder.js` uses Emscripten embind
   `Function(...)` code generation: with CSP `CSP_TT=report` (TT report-only, `'unsafe-eval'`
   still absent), the worker fires `Evaluating a string as JavaScript violates ... script-src`
   and `WorkerPool` has no error handler, so the transcode promise hangs forever (scene stuck
   in loading; fallback cannot run unless a timeout is added).

Working runtime numbers below were therefore measured with a temporary experimental CSP that
adds `'unsafe-eval'` and disables Trusted Types; all other CSP directives were kept. Production
CSP was NOT changed in the repo.

### GPU memory and transfer (measured runtime)

| Metric | Desktop WebP | Desktop KTX2 ETC1S q192 | Mobile WebP | Mobile KTX2 ETC1S q192 |
| --- | ---: | ---: | ---: | ---: |
| Transcode format selected | RGBA8/sRGB | BC7 sRGB (`SRGB_BPTC_BC7`) | RGBA8/sRGB | ETC2 RGB sRGB (`SRGB8_ETC2`) |
| Atlas bytes per theme | 16,777,216 | 4,194,304 | 4,194,304 | 524,288 |
| Both-theme atlas bytes | 33,554,432 | 8,388,608 (-75%) | 8,388,608 | 1,048,576 (-87.5%) |
| Total texture memory initial theme | 23,937,028 | 11,354,116 (-52.6%) | 6,082,564 | 2,412,548 (-60.3%) |
| Total texture memory both themes | 40,714,244 | 15,548,420 (-61.8%) | 10,276,868 | 2,936,836 (-71.4%) |
| Atlas transfer both themes (raw) | 439,868 | 529,790 | 183,432 | 210,825 |
| Runtime JS/WASM extras (raw) | 0 | 643,811 | 0 | 643,811 |
| Total visit transfer (raw) | 439,868 | 1,173,601 (+167%) | 183,432 | 854,636 (+366%) |
| Total visit transfer (gzip level 9 est.) | 439.9 KB | ~814 KB | 183.4 KB | ~495 KB |
| Budget failures | none | initial JS, lazy text JS | none | initial JS, lazy text JS |

Runtime extras: `KTX2Loader` chunk 58,949 B raw / 24,019 B gz; `basis_transcoder.js` 57,529 B raw /
15,069 B gz; `basis_transcoder.wasm` 527,333 B raw / 245,417 B gz (284.5 KB gz total). Firefox
desktop selects `SRGB8_ETC2` (4 bpp, 2,097,152 B per 2048 atlas) rather than Chromium's BC7
(8 bpp), so GPU savings are larger there (~8× atlas VRAM); Chrome desktop picks BC7 because
`bptcSupported` outranks S3TC in `KTX2Loader` format priorities. On devices without the
required compressed format, `KTX2Loader` falls back to RGBA32 and the VRAM saving disappears.

### Startup, theme switch, frame time

- Final 5-run medians on loopback (relaxed CSP; fresh Chromium GPU contexts): scene ready
  desktop WebP 744 ms vs KTX2 717 ms; mobile WebP 705 ms vs KTX2 762 ms. Individual runs
  ranged 636–1261 ms on the shared machine; local loopback has no network penalty. Main-thread
  work for KTX2 is additional dynamic chunk + transcoder fetch/init + worker transcode; on
  real networks the +643.8 KB raw / +284.5 KB gz extras dominate (the saved atlas bytes are
  smaller than the extras on both breakpoints: desktop both-theme atlas delta +90 KB, mobile
  +28 KB, so KTX2 is net larger even before runtime code).
- Other theme atlas is still warmed via `requestIdleCallback`; warmed transcode/upload is
  deferred until the texture is first sampled, matching existing behavior.
- Frame pacing during camera flight: both 59.9 fps, rAF p50 16.7 ms / p95 16.8 ms desktop and
  mobile (GPU-capped 60 Hz). Synchronous render+`gl.finish()` p50 0.1 ms both; p95 noisy
  0.1–1.3 ms mobile, no measurable difference. Scene is on-demand rendered; real phone GPU
  performance was not measured.

### Visual parity (deterministic canvas captures, reduced motion, desk view)

Compared baseline and KTX2 in the same minute (noise floor from static re-render: PSNR ~52–59 dB,
MAE 0.001–0.004 levels, SSIM 0.9999). KTX2 q192 vs WebP:

| View | PSNR | MAE (0–255) | p95 abs diff | >2 levels | >5 levels | SSIM |
| --- | ---: | ---: | ---: | ---: | ---: | ---: |
| desktop night | 42.74 dB | 1.245 | 4 | 15.25% | 1.43% | 0.9949 |
| desktop day | 41.10 dB | 1.578 | 5 | 22.43% | 2.28% | 0.9924 |
| mobile night | 42.46 dB | 1.288 | 4 | 16.04% | 1.37% | 0.9952 |
| mobile day | 40.08 dB | 1.774 | 5 | 25.00% | 3.71% | 0.9927 |

Variant comparison (desktop day/mobile day PSNR, SSIM): q128 39.99/0.9914 and 38.95/0.9910;
q160 40.82/0.9921 and 39.83/0.9921; q192 40.92/0.9923 and 40.05/0.9926 (final cross-run table
above uses 41.10/40.08). q192 is the highest ETC1S level fitting the 1024 budget; q160 is a
safer-headroom alternative (1024 day 109,570 B, ~0.1–0.25 dB PSNR lower).
Mipmapped q128 lowered desk-view parity (desktop day PSNR 39.91 / SSIM 0.9907 vs 39.99/0.9914;
mobile day 38.64/0.9895 vs 38.95/0.9910), adds 33% atlas VRAM (desktop +1.40 MB per 2048 atlas,
mobile +0.17 MB per 1024 atlas), and breaks the 1024 budget (day 137,596 B). No mipmaps matches
baseline (which also has none). Source caveat: encoded from decoded lossy WebP, so part of the
measured error is WebP generation loss, not ETC1S alone.

### Compatibility checks

- **CSP / Trusted Types:** blocked as above (stock `KTX2Loader` needs `'unsafe-eval'` inside
  worker and `TrustedScriptURL`). Not adoptable without a custom non-eval, non-blob-worker
  loader or weakening the site security policy (rejected).
- **Slim glTF loader:** unaffected; atlases stay out-of-band in the manifest, `desk.glb` and its
  extensions (`EXT_meshopt_compression`, `KHR_mesh_quantization`, `KHR_materials_unlit`) are
  unchanged; unit guards pass. Embedding KTX2 in glb would need `KHR_texture_basisu` and weaken
  the slim-loader guard.
- **Cache headers:** `/scene/*.ktx2` immutable added; Vite-emitted `_astro/basis_transcoder.*`
  already covered by the immutable `/_astro/*` rule.
- **Service worker/precache:** none exists in this repo; nothing to update.
- **Browsers (relaxed experimental CSP):** Chromium 159 Linux + NVIDIA GPU works, selects
  BC7 + ETC2 mobile UA; Firefox 159 Linux works, selects ETC2_RGB sRGB (warns that `as=fetch`
  preload for KTX2 is ignored; startup lacks KTX2 preload there). WebKit 2388 could not launch
  locally: missing system libs (libicu74, libxml2); not tested.
- **Production build guard (`bun scripts/budget.ts`):** fails
  `initial JS (gz) 31,036 B > 30,976 B` (+60 B, from KTX2 preload selection in the head gate)
  and `lazy text JS (gz) 43,047 B > 6,144 B` (KTX2Loader chunk + emitted basis_transcoder JS).
  `lazy 3D JS 173,236 B ≤ 174,080 B` fits statically, but if the KTX2 chunks are attributed to
  lazy 3D JS the total is ~208 KB gz > 170 KB budget. KTX2 atlas budgets pass (119,636 ≤ 122,880
  and 306,724 ≤ 460,800 B). Note `src/scene/index.ts` WebP path itself is byte-identical except
  branch wiring; the initial JS overage is purely from adding KTX2 preload selection to the
  hash-budgeted head gate.
- **Unit/lint:** `bun run lint` (astro check + tsc) passes 0 errors/0 warnings; `bun run test`
  passes 30 files / 436 tests; `bun run build` succeeds with strict CSP and Trusted Types.

## Why reject, and what would change it

Blockers are additive and independent of image quality: (1) strict CSP + Trusted Types reject
stock `KTX2Loader`; (2) full-visit transfer gets worse on every breakpoint (runtime JS/WASM
~285 KB gz plus KTX2-atlas delta); (3) existing JS budgets fail (and any static import pushes
lazy 3D JS over 170 KB gz). GPU VRAM saving is real (25 MB desktop / 7.3 MB mobile for both
atlases, formats permitting), but the desk only holds two 2D atlases and currently hits 60 fps
on tested hardware. Revisit only if a low-end mobile VRAM/fill-rate target makes 4–16 MB of
texture memory blocking, and only with a no-eval/no-worker KTX2 path (or a CSP/TT-safe custom
decoder) plus explicit transfer/JS budget approval. AVIF q60 is the lower-risk transfer-only
follow-up: ~40% smaller atlases with existing `TextureLoader`, no CSP/TT change, no JS budget
cost, but no VRAM reduction.
