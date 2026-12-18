# Dependency security refresh

Date: 2026-12-19 (+06); final registry/cooldown snapshot: 2026-12-18 20:51 UTC.
Branch: `chore/deps-security-refresh` (merged current `origin/main` `69a080d75eee3b8ebc8b0875a99586cf458ab1e6` before final gates).
Scope: root site (`package.json`, `bun.lock`, `astro.config.mjs`) and `video/` (`video/package.json`, `video/bun.lock`). No production deploy or CI workflow changes.

## Root site changes

| Package | Before | After | Resolution |
|---|---:|---:|---|
| `astro` | 7.3.3 | 7.4.7 | Direct exact pin; fixes GHSA-mh32-jxcr-mh9f (XSS via dynamic tag attribute injection, <=7.4.4) and GHSA-r3h5-4585-7x3w (image endpoint case-variant sibling read, >=5.14.3 <=7.4.6). 7.4.7 is the minimum patched release; 7.5.2 was eligible but adds more build tooling churn. |
| `vite` | 8.3.0 | 8.3.8 | Override. Fixes GHSA-p4f5-76q4-ffq7 (critical dev-server RCE, >=8.3.0 <8.3.7) and the <=8.3.2 advisories: GHSA-9jrq-w75r-8gcw, GHSA-rq7h-c2jc-7f22, GHSA-698v-4r3x-3vcv, GHSA-r825-w8mm-5pxw, GHSA-587h-7wmj-h5pm, GHSA-vfpm-58rq-9qcg. OSV also reports 8.3.7 clean; 8.3.7 and 8.3.8 use the same expanded preload helper. |
| `css-what` | 7.0.0 | 8.1.0 | Override. Fixes GHSA-4x64-245j-54h4, GHSA-2xp8-p559-r942 and GHSA-9j36-46c5-8qff (<8.1.0). `svgo@4.1.0` / `css-select@6.0.0` still declare `css-what@^7.0.0`; no fixed `svgo` release is available. SVGO smoke test passed with 8.1.0. |
| `rolldown` | 1.2.9 | 1.2.19 | Override to dedupe the intersection of `astro@7.4.7` (`^1.2.16`) and `vite@8.3.8` (`~1.2.18`); avoids a duplicate `rolldown@1.5.0`. |
| `@astrojs/check` | 0.9.10 | 0.9.12 | Direct range refresh for compatible Astro 7.4 / TypeScript 6 checking. |
| `typescript` | 6.0.3 | 6.0.3 | Unchanged; latest 6.x eligible and within `@astrojs/check` peer support. TypeScript 7 was not adopted. |
| `vitest` | 5.1.2 | 5.1.2 | Unchanged; latest eligible. |
| `happy-dom` | 21.0.4 | 21.0.4 | Unchanged; latest eligible. |

### Budget / preload-helper fix

The first refresh run failed the unchanged root budget: initial JS gzip was 31,072 B per the initial audit (local recheck on HEAD `1e6f251`: 31,078 B) against the 30,976 B (`30.25 KiB`) budget, 96–102 B over. Baseline `origin/main` was 30,947 B. The increase came from Vite 8.3.7+/8.3.8's generic generated `__vitePreload` helper (~1.7 KB raw / ~700 B gzip: CSS preload handling, nonce lookup, dedupe and `vite:preloadError` event dispatch).

Fix: `astro.config.mjs` adds a small `slim-preload-helper` Vite plugin that overrides Vite's internal `\0vite/preload-helper.js` virtual module with `export const __vitePreload = (baseModule) => Promise.resolve().then(baseModule);`. This site has only two dynamic imports (`src/term/lazy.ts` and `src/scene/index.ts`), both self-contained lazy chunks with no dependency preloads, and nothing listens for `vite:preloadError`; lazy loading behavior and error propagation are preserved. The budget script and its 30.25 KiB limit were not changed. `scripts/preload-guard.mjs` adds a post-order Vite `generateBundle` guard (runs after Vite injects dependency preload metadata): emitted chunks containing `__vite__mapDeps` (non-empty preload dependencies) fail the build, so a future dependency-bearing dynamic import cannot silently skip preloads/CSS while keeping the budget green. A real Vite build fixture with a dependency-bearing dynamic import is covered by `tests/unit/preload-guard.test.ts` and rejects as intended. If Vite changes the helper id, the larger helper returns and the budget gate catches it; restore Vite's full helper before adding dependency-bearing dynamic imports.

Final `bun run budget`: all 11 checks pass. Initial JS (gz) is **30,382 B** (27,971 B entry JS + 2,411 B inline scripts), budget 30,976 B, **594 B headroom**. Other budget checks unchanged: CSS 7.5 KB, fonts 55.7 KB, lazy 3D JS 169.4 KB, lazy text JS 3.7 KB, desk.glb 248.9 KB, atlas 1024 112.3 KB, atlas 2048 426.8 KB, poster 800 42.8 KB, poster 1600 80.7 KB, og.png 666.2 KB.

Root `bun audit`: **0 vulnerabilities (395 packages)**. OSV batch over all 419 locked package/version pairs: **0 hits**.

## Video changes

`video/package.json` upgrades the Remotion family from `4.0.527` to `4.0.550`, keeps Playwright at `^1.63.0` (locked 1.63.0), and React at `19.2.3`. The root blocker was the previous security override `zod: 4.6.7` conflicting with Remotion `4.0.527`'s exact `zod: 4.5.4` pin (`bunx remotion versions` exited 1). Remotion `4.0.540+` pins `zod: 4.6.7`; `4.0.550` is the latest stable 4.x eligible under the 72h cooldown (published 2026-12-14T13:46:17Z), so all Remotion packages were moved consistently instead of reverting the zod security fix.

| Package | Before | After | Reason |
|---|---:|---:|---|
| `remotion`, `@remotion/cli`, `@remotion/fonts`, `@remotion/media`, `@remotion/transitions`, `@remotion/eslint-config-flat` | 4.0.527 | 4.0.550 | Latest stable 4.x eligible at snapshot; `@remotion/media` and Studio packages now require `zod@4.6.7`, matching the security fix. All Remotion packages stay exact-pinned and aligned. |
| `cross-spawn` | 7.0.6 | 7.1.2 | Range update (`^7.0.3` / `^7.0.6`). Fixes GHSA-ghv9-86vm-4v8m (critical), GHSA-m6qr-m48x-3xhh, GHSA-w3gc-668g-rf8f (<7.1.1). |
| `ws` | 8.21.0 | 8.23.2 | Override required by `@remotion/renderer@4.0.550` exact pin `8.23.0`. Fixes GHSA-37g9-w4hg-h9qr (high, <8.23.0). 8.23.3/8.23.4 were inside the 72h cooldown at the snapshot. |
| `zod` | 4.5.4 | 4.6.7 | Override; now matches the exact pin of `@remotion/media@4.0.550` and the Studio packages. Fixes GHSA-mrhx-c7xc-m3w5 (high, <4.6.6). No Remotion version mismatch remains. |
| `semver` | 7.5.3 / 7.5.3 / 7.8.5 | 7.8.6 | Override; Remotion packages still pin exact 7.5.3. Fixes GHSA-rfgr-cjwv-66j6 (7.x <7.8.6). |
| `semver` (Babel) | 6.3.1 | 6.3.2 | Nested override for `@babel/core` and `@babel/helper-compilation-targets`. Fixes GHSA-rfgr-cjwv-66j6 (6.x <6.3.2). |
| `@eslint/plugin-kit` | 0.2.8 | 0.3.4 | Override; `eslint@9.19.0` declares `^0.2.5`, which has no fixed 0.2.x. Fixes GHSA-xffm-g5w8-qvg7. |
| `minimatch` | 9.0.9 | 11.0.13 | Nested override for `@typescript-eslint/typescript-estree`; no fixed 9.x exists. Fixes GHSA-g3hv-75wg-m249 and GHSA-c859-jr93-m5j4. 11.0.14+ was inside the 72h cooldown. |
| `brace-expansion` (under minimatch 11) | n/a | 5.1.4 | Override for `brace-expansion@^5.0.12`; default 5.1.6 was 34.9h old (<72h), 5.1.5 was 58h old. 5.1.4 is eligible and satisfies the range. |
| `@isaacs/nonrecursive-glob-match` | n/a | 1.1.0 | Override required to stay outside cooldown; default 1.1.9 was 15.4h old; 1.1.0 satisfies `^1.1.0`. |
| `fast-uri` | 3.1.8 | 3.1.9 | Range update (`^3.0.1`). Fixes GHSA-w74x-v6f9-j3xg, GHSA-xhq7-xmqj-769h, GHSA-wjr9-j795-jxcr, GHSA-333x-w4r6-6crp. |
| `source-map-js` | 1.2.1 | 1.3.0 | Range update (`^1.2.1`). Fixes GHSA-68fv-2mgg-jv7q (high, <1.2.2). |
| `terser` | 5.51.2 | 5.51.4 | Range update (`^5.31.1`). Fixes GHSA-6jpm-p5cq-9q44 (<5.51.3). |

The Remotion upgrade also refreshed its transitive toolchain in the lockfile (`@rspack/core` 2.3.0, `mediabunny` 1.66.0, `@remotion/sdk`, `@remotion/effects`, etc.). `minimatch@3.1.5` remains under `@eslint/config-array`, `@eslint/eslintrc` and `eslint`; OSV reports no advisory for that version and `bun audit` is clean. `lru-cache@6.0.0` and `yallist@4.0.0` dropped out with the `semver` refresh.

Final video lock checks: `remotion`, `@remotion/cli`, `@remotion/fonts`, `@remotion/media`, `@remotion/transitions` and `@remotion/eslint-config-flat` all at `4.0.550`; `zod@4.6.7`, `ws@8.23.2`, `semver@7.8.6` (Babel nested `6.3.2`), `@eslint/plugin-kit@0.3.4`, `minimatch@11.0.13`, `brace-expansion@5.1.4`, `@isaacs/nonrecursive-glob-match@1.1.0`, `playwright@1.63.0`, `react@19.2.3`, `react-dom@19.2.3`, `typescript@5.9.3`, `eslint@9.19.0`.

Video `bun audit`: **0 vulnerabilities (366 packages)**. OSV batch over all 383 locked package/version pairs: **0 hits**.

## Cooldown and registry eligibility

Root `bunfig.toml` sets `minimumReleaseAge = 259200` (72h) and `exact = true`. Root installs used Bun 1.4.5 and the root `bunfig.toml`; video has no local `bunfig.toml`, so video installs were run with `--minimum-release-age=259200` and the added lock entries were independently checked against registry publish times.

Publish times (UTC) for selected final versions; all were older than 72h at the 2026-12-18 20:51 UTC snapshot:

| Package@version | Published |
|---|---|
| `astro@7.4.7` | 2026-11-05T19:59:28Z |
| `@astrojs/check@0.9.12` | 2026-10-21T14:13:59Z |
| `vite@8.3.8` | 2026-11-11T02:49:46Z |
| `css-what@8.1.0` | 2026-12-02T01:40:01Z |
| `rolldown@1.2.19` | 2026-11-11T07:59:15Z |
| `remotion@4.0.550` | 2026-12-14T13:46:17Z |
| `ignore@7.0.18` (youngest added video lock entry) | 2026-12-15T07:56:06Z |
| `cross-spawn@7.1.2` | 2026-11-29T03:57:00Z |
| `ws@8.23.2` | 2026-12-09T20:45:29Z |
| `zod@4.6.7` | 2026-10-12T16:29:37Z |
| `semver@7.8.6` | 2026-11-02T17:05:43Z |
| `semver@6.3.2` | 2026-11-02T19:47:36Z |
| `@eslint/plugin-kit@0.3.4` | 2025-07-21T15:31:41Z |
| `minimatch@11.0.13` | 2026-12-12T22:12:50Z |
| `brace-expansion@5.1.4` | 2026-12-07T07:39:04Z |
| `@isaacs/nonrecursive-glob-match@1.1.0` | 2026-11-05T21:38:25Z |
| `fast-uri@3.1.9` | 2026-10-19T23:05:26Z |
| `source-map-js@1.3.0` | 2026-11-29T22:53:22Z |
| `terser@5.51.4` | 2026-11-20T18:14:23Z |

Programmatic lock diff check (`git show origin/main:<lock>` vs final lock, every added `name@version` looked up in the npm registry): root added 100 entries, video added 92 entries, **0 entries younger than 72h**. Youngest added versions were root `es-module-lexer@3.0.6` (111.5h) and video `ignore@7.0.18` (84.9h).

## Verification commands and results

All commands were prefixed with `rtk`; heavy commands ran with `nice -n 19 ionice -c 3` and at most two concurrent workers.

Root:
- `bun install --frozen-lockfile` — passed (Checked 318 installs across 420 packages, no changes).
- `bun run tokens:check` — passed.
- `bun run lint` — passed (Astro check + `tsc --noEmit`: 0 errors, 0 warnings, 1 pre-existing hint).
- `bun run test` — passed (42 test files, 563 tests, including the new preload-guard build tests after merging current `origin/main`).
- `bun run build` — passed (10 static pages, CSP header generated: 1063 chars, 12 hashes).
- `bun run budget` — **passed** (all 11 checks); exact initial JS gzip **30,382 B** vs unchanged budget **30,976 B** (594 B headroom). See "Budget / preload-helper fix" above.
- Targeted Playwright desktop E2E after the preload-helper override — **3 passed**: scene load with zero CSP violations, failed lazy text chunk recovery, and stalled lazy text chunk recovery.
- `bun pm ls` / lock checks — confirmed `astro@7.4.7`, `@astrojs/check@0.9.12`, `typescript@6.0.3`, `vitest@5.1.2`, `happy-dom@21.0.4`, `esbuild@0.28.2`, `three@0.186.0`, `vite@8.3.8`, `rolldown@1.2.19`, `css-what@8.1.0`.
- `bun audit` — 0 vulnerabilities (395 packages).
- OSV `/v1/querybatch` over 419 locked package/version pairs — 0 hits.
- SVGO smoke test (`optimize()` on inline SVG) — passed with `css-what@8.1.0`.

Video:
- `bun install --frozen-lockfile` — passed (Checked 349 installs across 384 packages, no changes).
- `bun run lint` (`tsc --noEmit`) — passed.
- `bunx remotion versions` — **passed, exit 0**: `On version: 4.0.550` for all installed Remotion packages, `Extra packages: - zod@4.6.7`, `All packages have the correct version.` No version mismatch.
- `bun audit` — 0 vulnerabilities (366 packages).
- OSV `/v1/querybatch` over 383 locked package/version pairs — 0 hits.
- `bun pm ls` — confirmed all top-level Remotion packages at `4.0.550`, `zod@4.6.7`, `playwright@1.63.0`, `react@19.2.3`, `react-dom@19.2.3`, `typescript@5.9.3`, `eslint@9.19.0`.
- Lock inspection — confirmed all final fixed versions above and no stale `4.0.527` entries; Remotion compositor package resolved at `4.0.550`.
- Safe runtime/CLI checks — imported `remotion`, `@remotion/bundler`, `@remotion/renderer`, `@remotion/media`, `@remotion/transitions`, `@remotion/fonts`, `zod`, `semver` successfully; `bunx playwright --version` returned `1.63.0`; `bunx eslint --version` returned `v9.19.0`.
- **Lightweight real Remotion smoke (placeholder media, git-ignored dirs):** generated black placeholder MP4s in `public/hook/{9x16,4x5}.mp4` and `public/footage/{9x16,4x5}/{desk,laptop,monitor,daynight,cat}.mp4`, ran `bunx remotion still story-9x16 /tmp/opencode/remotion-smoke.png --frame=10 --scale=0.25 --browser-executable=/home/alxnko/.cache/ms-playwright/chromium_headless_shell-1259/chrome-headless-shell-linux64/chrome-headless-shell --timeout=60000 --log=info` (bundled and rendered successfully; output 270×480 PNG) and `bunx remotion render story-9x16 /tmp/opencode/remotion-smoke.mp4 --frames=0-2 --scale=0.25 --codec h264 --browser-executable=... --timeout=60000 --log=info` (3 frames rendered and encoded to MP4 successfully; 1.7 kB file). All placeholder media and temporary dirs were removed afterward.
- Not run: full `bun run video`, `bun run capture`, `bun run hook`, `bun run render`, `bun run studio`, or Blender hook; these require real recording build/footage, GPU/Browser/Blender assets and were outside this dependency-only refresh. The smoke verifies real Remotion bundling, browser rendering, and compositor encoding.

## Residual risks and owner checks

1. **Root preload-helper override:** `astro.config.mjs` replaces Vite's internal `\0vite/preload-helper.js` virtual module to remove unused generic helper code and pass the unchanged budget. Current dynamic imports have no dependency preloads and no code consumes `vite:preloadError`. If Vite changes the internal module id, the helper returns and the budget gate should fail (it catches the ~700 B increase); if a future dynamic import gains preload dependencies, the post-order build guard fails; restore Vite's helper. No other budget or CSP changes were made.
2. **Remotion full pipeline unrun:** Remotion 4.0.550 aligned all packages and `bunx remotion versions` is clean. Real still/3-frame render smoke passed with placeholder media, but full capture/render/studio and Blender hook were not run because real footage/GPU/Blender assets are not present in this checkout.
3. **Override maintenance:** `video/package.json` overrides intentionally cross parent ranges for `@eslint/plugin-kit` (0.2.x -> 0.3.4), `minimatch` (9.x -> 11.0.13), `semver`, `ws`, and `zod`; root pins `css-what`, `vite`, and `rolldown`. `zod@4.6.7` now matches Remotion 4.0.550's exact pin; other pins should be revisited when upstream Astro/SVGO/Remotion releases relax their ranges.
4. **CI Bun version mismatch (observation only, workflow not touched because another builder owns CI tooling):** `.github/workflows/ci.yml` uses `oven-sh/setup-bun` with `bun-version: 1.4.2`, while local verification used Bun 1.4.5 and root `package.json` has no `packageManager` field. Frozen installs passed under 1.4.5; CI verification under 1.4.2 remains an owner/CI check.
5. No production deploy or merge to main was performed; this branch is prepared for review as a PR.
