# Dependency security refresh

Date: 2026-12-19 (+06); registry/cooldown snapshot: 2026-12-18 20:17 UTC.
Branch: `chore/deps-security-refresh` (base `origin/main` `220ee7c041bdbe2fdf6955aaf3da5e688a6a576f`).
Scope: root site (`package.json`, `bun.lock`) and `video/` (`video/package.json`, `video/bun.lock`). No production deploy or CI workflow changes.

## Root site changes

| Package | Before | After | Resolution |
|---|---:|---:|---|
| `astro` | 7.3.3 | 7.4.7 | Direct exact pin; fixes GHSA-mh32-jxcr-mh9f (XSS via dynamic tag attribute injection, <=7.4.4) and GHSA-r3h5-4585-7x3w (image endpoint case-variant sibling read, >=5.14.3 <=7.4.6). 7.4.7 is the minimum patched release; 7.5.2 was eligible but adds more build tooling churn. |
| `vite` | 8.3.0 | 8.3.8 | Override. Fixes GHSA-p4f5-76q4-ffq7 (critical dev-server RCE, >=8.3.0 <8.3.7) and the <=8.3.2 advisories: GHSA-9jrq-w75r-8gcw, GHSA-rq7h-c2jc-7f22, GHSA-698v-4r3x-3vcv, GHSA-r825-w8mm-5pxw, GHSA-587h-7wmj-h5pm, GHSA-vfpm-58rq-9qcg. |
| `css-what` | 7.0.0 | 8.1.0 | Override. Fixes GHSA-4x64-245j-54h4, GHSA-2xp8-p559-r942 and GHSA-9j36-46c5-8qff (<8.1.0). `svgo@4.1.0` / `css-select@6.0.0` still declare `css-what@^7.0.0`; no fixed `svgo` release is available. SVGO smoke test passed with 8.1.0. |
| `rolldown` | 1.2.9 | 1.2.19 | Override to dedupe the intersection of `astro@7.4.7` (`^1.2.16`) and `vite@8.3.8` (`~1.2.18`); avoids a duplicate `rolldown@1.5.0`. |
| `@astrojs/check` | 0.9.10 | 0.9.12 | Direct range refresh for compatible Astro 7.4 / TypeScript 6 checking. |
| `typescript` | 6.0.3 | 6.0.3 | Unchanged; latest 6.x eligible and within `@astrojs/check` peer support. TypeScript 7 was not adopted. |
| `vitest` | 5.1.2 | 5.1.2 | Unchanged; latest eligible. |
| `happy-dom` | 21.0.4 | 21.0.4 | Unchanged; latest eligible. |

Root `bun audit`: **0 vulnerabilities (395 packages)**. OSV batch over all 419 locked package/version pairs: **0 hits**.

## Video changes

`video/package.json` keeps Remotion pinned at `4.0.527`, Playwright at `^1.63.0` (locked 1.63.0), and React at `19.2.3`. Required overrides and range updates:

| Package | Before | After | Reason |
|---|---:|---:|---|
| `cross-spawn` | 7.0.6 | 7.1.2 | Range update (`^7.0.3` / `^7.0.6`). Fixes GHSA-ghv9-86vm-4v8m (critical), GHSA-m6qr-m48x-3xhh, GHSA-w3gc-668g-rf8f (<7.1.1). |
| `ws` | 8.21.0 | 8.23.2 | Override required by `@remotion/renderer` exact pin. Fixes GHSA-37g9-w4hg-h9qr (high, <8.23.0). 8.23.3/8.23.4 were inside the 72h cooldown at the snapshot. |
| `zod` | 4.5.4 | 4.6.7 | Override required by `@remotion/media`, `@remotion/studio`, `@remotion/studio-protocol`, `@remotion/studio-server` exact pins. Fixes GHSA-mrhx-c7xc-m3w5 (high, <4.6.6). |
| `semver` | 7.5.3 / 7.5.3 / 7.8.5 | 7.8.6 | Override; Remotion packages pin exact 7.5.3. Fixes GHSA-rfgr-cjwv-66j6 (7.x <7.8.6). |
| `semver` (Babel) | 6.3.1 | 6.3.2 | Nested override for `@babel/core` and `@babel/helper-compilation-targets`. Fixes GHSA-rfgr-cjwv-66j6 (6.x <6.3.2). |
| `@eslint/plugin-kit` | 0.2.8 | 0.3.4 | Override; `eslint@9.19.0` declares `^0.2.5`, which has no fixed 0.2.x. Fixes GHSA-xffm-g5w8-qvg7. |
| `minimatch` | 9.0.9 | 11.0.13 | Nested override for `@typescript-eslint/typescript-estree`; no fixed 9.x exists. Fixes GHSA-g3hv-75wg-m249 and GHSA-c859-jr93-m5j4. 11.0.14+ was inside the 72h cooldown. |
| `brace-expansion` (under minimatch 11) | n/a | 5.1.4 | Override for `brace-expansion@^5.0.12`; default 5.1.6 was 34.9h old (<72h), 5.1.5 was 58h old. 5.1.4 is eligible and satisfies the range. |
| `@isaacs/nonrecursive-glob-match` | n/a | 1.1.0 | Override required to stay outside cooldown; default 1.1.9 was 15.4h old; 1.1.0 satisfies `^1.1.0`. |
| `fast-uri` | 3.1.8 | 3.1.9 | Range update (`^3.0.1`). Fixes GHSA-w74x-v6f9-j3xg, GHSA-xhq7-xmqj-769h, GHSA-wjr9-j795-jxcr, GHSA-333x-w4r6-6crp. |
| `source-map-js` | 1.2.1 | 1.3.0 | Range update (`^1.2.1`). Fixes GHSA-68fv-2mgg-jv7q (high, <1.2.2). |
| `terser` | 5.51.2 | 5.51.4 | Range update (`^5.31.1`). Fixes GHSA-6jpm-p5cq-9q44 (<5.51.3). |

`minimatch@3.1.5` remains under `@eslint/config-array`, `@eslint/eslintrc` and `eslint`; OSV reports no advisory for that version and `bun audit` is clean. `lru-cache@6.0.0` and `yallist@4.0.0` dropped out with the `semver` refresh.

Video `bun audit`: **0 vulnerabilities (376 packages)**. OSV batch over all 392 locked package/version pairs: **0 hits**.

## Cooldown and registry eligibility

Root `bunfig.toml` sets `minimumReleaseAge = 259200` (72h) and `exact = true`. Root installs used Bun 1.4.5 and the root `bunfig.toml`; video has no local `bunfig.toml`, so video installs were run with `--minimum-release-age=259200` and the added lock entries were independently checked against registry publish times.

Publish times (UTC) for the selected versions; all were older than 72h at the snapshot:

| Package@version | Published |
|---|---|
| `astro@7.4.7` | 2026-11-05T19:59:28Z |
| `@astrojs/check@0.9.12` | 2026-10-21T14:13:59Z |
| `vite@8.3.8` | 2026-11-11T02:49:46Z |
| `css-what@8.1.0` | 2026-12-02T01:40:01Z |
| `rolldown@1.2.19` | 2026-11-11T07:59:15Z |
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

Programmatic lock diff check (`git show origin/main:<lock>` vs current lock, every added `name@version` looked up in the npm registry): root added 100 entries, video added 14 entries, **0 entries younger than 72h**. Youngest added versions were root `es-module-lexer@3.0.6` (111.1h) and video `minimatch@11.0.13` (142.3h).

## Verification commands and results

All commands were prefixed with `rtk`; heavy commands ran with `nice -n 19 ionice -c 3` and at most two concurrent workers.

Root:
- `bun install --frozen-lockfile` — passed (Checked 318 installs across 420 packages, no changes).
- `bun run tokens:check` — passed.
- `bun run lint` — passed (Astro check + `tsc --noEmit`: 0 errors, 0 warnings, 1 pre-existing hint).
- `bun run test` — passed (39 test files, 521 tests).
- `bun run build` — passed (10 static pages, CSP header generated).
- `bun run budget` — **failed on `initial JS (gz) 30.3 KB` (budget `30.25 KB` = 30,976 B)**; all other 10 checks passed. Exact measured initial JS gzip with final lock: **31,072 B** (over by **96 B**). Baseline `origin/main` built in `/tmp/opencode/alxnko-base` measured 30,947 B (passed); the +125 B gzip increase comes from Vite 8.3.8's updated dynamic-import/preload helper. Budget was not changed; this needs an owner decision (approve a budget adjustment or authorize a separate source/helper size reduction).
- `bun pm ls` — confirmed `astro@7.4.7`, `@astrojs/check@0.9.12`, `typescript@6.0.3`, `vitest@5.1.2`, `happy-dom@21.0.4`, `esbuild@0.28.2`, `three@0.186.0`; lock grep confirmed `vite@8.3.8`, `rolldown@1.2.19`, `css-what@8.1.0`, `ws@8.23.2`, `semver@7.8.6`, `zod@4.6.7`.
- `bun audit` — 0 vulnerabilities (395 packages).
- OSV `/v1/querybatch` over lock entries — 0 hits.
- SVGO smoke test (`optimize()` on inline SVG) — passed with `css-what@8.1.0`.

Video:
- `bun install --frozen-lockfile` — passed (Checked 362 installs across 393 packages, no changes).
- `bun run lint` (`tsc --noEmit`) — passed.
- `bun audit` — 0 vulnerabilities (376 packages).
- OSV `/v1/querybatch` over lock entries — 0 hits.
- `bun pm ls` — confirmed Remotion packages at `4.0.527`, `playwright@1.63.0`, `react@19.2.3`, `react-dom@19.2.3`, `typescript@5.9.3`.
- Lock inspection — confirmed all fixed versions above and no stale vulnerable duplicates of `cross-spawn`, `ws`, `zod`, `semver`, `minimatch` 9.x, `fast-uri`, `source-map-js`, `terser`, or `@eslint/plugin-kit`.
- Safe runtime/CLI checks — imported `remotion`, `@remotion/bundler`, `@remotion/renderer`, `@remotion/media`, `@remotion/transitions`, `@remotion/fonts`, `zod`, `semver` successfully; `bunx playwright --version` returned `1.63.0`; `bunx eslint --version` returned `v9.19.0`.
- `bunx remotion versions` — command ran but exited 1 with an expected override notice: `zod: installed 4.6.7, required 4.5.4` (Remotion 4.0.527 pins zod 4.5.4). Runtime imports and TypeScript check passed; see residual risks.
- Not run: `bun run capture`, `bun run render`, `bun run studio`, Blender hook, or full video render; these need GPU/Browser/Blender assets and were outside this dependency-only refresh.

## Residual risks and owner checks

1. **Root budget blocker:** `bun run budget` fails by 96 B on initial JS gzip (31,072 B vs 30,976 B) after the Vite security update. CI runs this gate, so this branch cannot be considered merge-ready until the owner either approves the budget change or authorizes a follow-up bundle-size trim. No budget or source changes were made.
2. **Remotion zod pin mismatch:** Remotion 4.0.527 pins `zod@4.5.4`; the security override uses 4.6.7 and `bunx remotion versions` reports the mismatch. Imports and `tsc` pass, but full capture/render/studio were not run. Updating Remotion to a newer 4.0.x would move its pins, but also pulls major bundler (rspack) churn; deferred unless the owner requests it.
3. **Override maintenance:** `video/package.json` overrides intentionally cross parent ranges for `@eslint/plugin-kit` (0.2.x -> 0.3.4), `minimatch` (9.x -> 11.0.13), `semver`, `ws`, and `zod`; root pins `css-what`, `vite`, and `rolldown`. Revisit when upstream Astro/SVGO/Remotion releases relax those pins.
4. **CI Bun version mismatch (observation only, workflow not touched because another builder owns CI tooling):** `.github/workflows/ci.yml` uses `oven-sh/setup-bun` with `bun-version: 1.4.2`, while local verification used Bun 1.4.5 and root `package.json` has no `packageManager` field. Frozen installs passed under 1.4.5; CI verification under 1.4.2 remains an owner/CI check.
5. No production deploy, PR, or merge was performed.
