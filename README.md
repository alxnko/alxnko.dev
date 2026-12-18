# alxnko.dev

Personal site of **Alex Neko** (`alxnko`): tech lead, Kyrgyzstan, #1 committer in Kyrgyzstan.
A terminal first. On capable devices it becomes an interactive 3D model of the real desk,
with the live terminal and contacts on its screens.

- **URL:** <https://alxnko.dev>
- **Stack:** Astro (static), vanilla TypeScript, three.js as a lazily loaded chunk, and a
  Blender 5.3.1 headless pipeline that bakes the desk into a meshopt glb with day/night
  lightmaps. Hosted on Cloudflare Pages.

## How it works

- **Page first.** The terminal (`src/term`) and contacts work with no 3D and no network.
  Try `help`, `fastfetch`, `ls monitor`, `desk up`, `meow`.
- **3D when it fits.** A tiny head script decides before first paint (WebGL2, enough cores
  and memory, no data saver; `?3d` forces it on, `?lite` off). The desk (`src/scene`) pins
  the live DOM screens onto the 3D laptop and monitor every frame. The canvas above them
  keeps transparent windows, so desk objects correctly cover the screens.
- **Budgets and security.** `bun run budget` enforces the size limits (JS, CSS, fonts, glb, atlases, posters, og.png). The build writes a strict hash-based CSP into `dist/_headers`. There
  is no inline code without a hash, and no third-party origins.

## Short links

- `/gh` → [GitHub](https://github.com/alxnko)
- `/tg` → [Telegram](https://t.me/ALXNK0)
- `/in`, `/li` → [LinkedIn](https://linkedin.com/in/alxnko)
- `/ig` → [Instagram](https://instagram.com/alxnko)
- `/mail` → [Email](mailto:contact@alxnko.dev)

## Development

```bash
bun install
bun run dev          # local dev server
bun run lint         # astro check + tsc
bun run test         # unit tests (vitest)
bun run build        # static build + CSP headers
bun run budget       # size budgets against dist/
bun run e2e          # Playwright (desktop + mobile) against dist/ with the real headers
```

`scripts/serve-dist.ts` serves `dist/` with `_headers` applied. It reads them once at
startup, so restart it after every build.

CI keeps the required `verify` check as the final aggregate gate over a static job, two
Playwright shards that share one verified offline build artifact, and a report merge and
inventory-validation job. See [docs/ci.md](docs/ci.md) for the artifact flow, validation
rules and local measurements.

## The 3D desk

```bash
bun run scene                    # full release pipeline (4096 px atlas, 512 samples)
SCENE_PROFILE=preview bun run scene   # fast incremental preview (1024 px, 64 samples)
bun run test:scene-cache         # fast stub-command cache tests (no Blender)
```

- **Requirements:** Linux/macOS, Blender 5.3.1 (OptiX/CUDA when available), ImageMagick 7,
  avifenc and oidnDenoise.
- **Outputs:** the pipeline writes `public/scene/*` (glb, atlases, manifest) plus the
  posters and `public/og.png`. Work files and the content-addressed stage cache live under
  `/var/tmp/alxnko-scene` (`ALXNKO_SCENE_WORK`); unchanged stages are skipped with
  `[cache] <stage> hit|miss` log lines.
- **Profiles and flags:** `SCENE_PROFILE=preview|review|release` (default `release`),
  `SCENE_FORCE=1` to rerun every stage, `SCENE_NO_CACHE=1` to bypass the cache. Final
  `public/scene` files are published only after the check stage passes.
- **Docs:** the design spec, the plan, and a log of every decision are in `docs/superpowers/`.
  Cache layout, invalidation, profiles and cleanup are documented in
  [`docs/scene-cache.md`](docs/scene-cache.md).

## Deploy

Cloudflare Pages project `alxnko-dev` (not Git-connected). Deploy the built `main`:

```bash
bun run build && bun run budget
bunx wrangler pages deploy dist --project-name alxnko-dev --branch main
```
