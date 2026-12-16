# Scene asset cache and quality profiles

The desk pipeline (`scene/run.sh`, implemented by `scene/cache.py`) is incremental and
content-addressed. Every stage runs in an isolated copy of its work directory under
`ALXNKO_SCENE_WORK` (default `/var/tmp/alxnko-scene`). A successful stage is published to
`$ALXNKO_SCENE_WORK/cache/entries/<key>/` with a temporary directory and an atomic rename;
a failed stage leaves its previous cache entry, its previous top-level mirror files, and
`public/scene` untouched. Stages that succeeded earlier in the same failed run may already
have updated their top-level mirror files, so the top-level work tree can be a mix of old
and new intermediates. It is Linux/macOS only (POSIX `flock`).

## Usage

```bash
bun run scene                              # release profile, current full settings
SCENE_PROFILE=preview bun run scene        # fast preview profile
SCENE_PROFILE=review bun run scene         # middle quality profile
SCENE_FORCE=1 bun run scene                # ignore cache hits, run and replace entries
SCENE_NO_CACHE=1 bun run scene             # bypass cache reads/writes (ephemeral run)
bun run test:scene-cache                   # fast stub-stage tests, no Blender
```

The stub tests cover cache hits/misses, profile/env overrides, `--force`/`--no-cache`,
concurrent lock waiting, stale temp cleanup after a killed run, input-mutation re-checks,
publish hits and stale cleanup, path/stage-name/symlink rejection, `mirror:false`
directory outputs, `finalize.py` argument parsing, and the `run.sh` wrapper smoke.

Flags work too: `scene/run.sh --profile preview`, `--force`, `--no-cache`.
`SCENE_KEEP` from the old shell pipeline has been removed: the cached pipeline always keeps
work files under `$ALXNKO_SCENE_WORK` and no longer deletes `$WORK/bake`, `$WORK/enc`, or
`$WORK/tmp` at the end. `scene/bake.py --reuse` still exists for manual invocations that
keep a `$WORK/bake` directory, but the pipeline does not use it; pipeline reuse comes from
the stage cache.

Each stage logs `[cache] <stage> hit <key-prefix>` or
`[cache] <stage> miss <key-prefix> (<reason>)`. `publish` logs `[cache] publish hit` when
`public/scene` and `public/og.png` already match the validated staging tree.

## Quality profiles

Profiles change quality settings only; geometry, node names, behavior, output filenames and
dimensions stay the same. `release` is the default and preserves the previous full settings.

| Profile | Bake atlas | Bake samples | Device | Poster samples | Check samples |
| --- | ---: | ---: | --- | ---: | ---: |
| `preview` | 1024 | 64 | GPU | 16 | 4 |
| `review` | 2048 | 128 | GPU | 32 | 8 |
| `release` | 4096 | 512 | GPU | 64 | 16 |

Environment overrides still apply on top of the profile: `SCENE_BAKE_SIZE`,
`SCENE_BAKE_SAMPLES`, `SCENE_DEVICE=GPU|CPU`. The profile name is part of every cache key,
so preview/review/release entries never collide even if their numeric settings happen to
match. Poster rendering stays CPU-backed and outputs the same 1600x1000 / 800x1000 images.

## Stage graph and invalidation

The pipeline is a DAG:

- `build` → `bake` → `export` → `optimize`
- `screens` (independent of the 3D geometry)
- `bake` + `screens` → `posters`
- `optimize` + `bake` + `posters` + `export` + `screens` fonts → `finalize`
- `optimize` desk-check glb + `finalize` 2048 atlas + `screens` textures → `check`
- `check` passes → `publish` writes `public/scene/*`, `public/og.png`, and
  `public/scene/manifest.json`

A stage cache key is the SHA-256 of canonical JSON containing:

- cache schema, stage name, quality profile, and stage settings (for example bake size,
  samples, device; poster/check settings);
- SHA-256 of every declared script/input file for that stage (for example `build.py`,
  `common.py`, `dims.py`, design tokens, screens font sources, `finalize.py`);
- SHA-256 of each declared upstream artifact (selected files or directory contents);
- tool fingerprints obtained from the stage's tools (`blender --version`, `bun --version`,
  `python3 --version`, `magick -version`, `avifenc --version`, fontTools/brotli): the
  version line plus a SHA-256 of the resolved executable; tools without a usable version
  flag record the executable hash alone (for example `oidnDenoise`), and missing tools are
  recorded as `missing:<name>`;
- declared stage custom `env` values plus the stage command template.

Changing an input invalidates that stage and only the stages whose declared upstream
artifact hashes actually change. For example, editing `screen.txt`/`mark.ts` invalidates
`screens`, `posters`, `finalize`, `check`, and publish; geometry stages stay hits. Corrupt or missing
cache artifacts are detected by validating the entry manifest (`entry.json`) and re-hashing
every output file; symlinked entries/artifacts are rejected as a miss. They are treated as
a miss and rebuilt atomically. A failed rebuild keeps the old good entry and old top-level
work files for that stage. Declared inputs, upstream artifact hashes and tool fingerprints
are re-checked after a stage exits; if any changed during the run, its output is discarded
and not mirrored, cached or published.

`build` and `bake` produce intermediate `.blend` files (`desk.blend`, `desk_uv.blend`).
Those are cached like any other stage output and mirrored to `$ALXNKO_SCENE_WORK` after a
successful stage, so the old layout remains available. Stages never write into the cache or
mirror directly: partial files stay in the stage sandbox and are discarded on failure.
`scene/screens.py` disables font timestamp recalculation (`recalcTimestamp=False`) so
forced rebuilds keep byte-identical converted fonts. Pipeline-level reuse of build, bake
and atlas outputs is handled by the stage cache.

## Cache layout

```text
$ALXNKO_SCENE_WORK/
  cache.lock                         # flock serializes concurrent scene runs
  cache/
    index.json                       # readable summary: key -> stage/profile/time/outputs
    entries/
      <full-sha256-key>/
        entry.json                   # key, settings, input/upstream/tool hashes, outputs
        files/<relative artifact paths>
    tmp/                             # deterministic stage sandboxes + unique entry staging
  logs/<stage>.log                   # latest stage stdout/stderr
  desk.blend, desk_uv.blend, ...     # atomic top-level mirror for compatibility
  atlas-day-<size>.png, ...          # mirrored stage outputs
```

`index.json` and each `entry.json` are plain formatted JSON. The cache never lives in the
repository. A process-wide file lock (`cache.lock`) plus unique temporary directories for
entry staging make concurrent runs safe; a second run waits for the lock. Stage sandboxes
reuse deterministic paths under the lock so Blender's embedded `.blend` path (and therefore
its content hash) stays stable across forced rebuilds.

A killed or crashed run can leave temporary sandboxes, entry/old staging directories,
ephemeral `scene-run-*` directories, atomic-copy `.*.tmp-*` files, or an `.index-*.tmp` file
behind. After acquiring `cache.lock`, the next run removes those stale leftovers (including
any `work-*`, `entry-*`, `old-*`, and `scene-run-*` directories) before it starts stages.
Logs are kept as the latest per-stage log.

## Publishing and failure atomicity

`finalize` only writes a staged tree (`scene/*` and `og.png`) into its sandbox and cache
entry. `check` runs after `finalize` against the staged atlas and `desk-check.glb`; only
after `check` succeeds does `publish` update the repository:

1. copy immutable content-hashed files to `public/scene` via temp file + atomic rename;
2. update `public/og.png` atomically;
3. replace `public/scene/manifest.json` atomically last;
4. remove stale hashed files only after the new manifest is in place.

If any stage (including `check`) fails, `public/scene` and `public/og.png` keep the last
known-good publication. Partially written sandbox files are deleted, and no cache entry is
published for the failed key. A crash between the `public/og.png` rename and the
`manifest.json` rename can leave the new `og.png` next to the old manifest until the next
successful publish; `og.png` has a fixed filename, so this residual window is not
eliminated by ordering.

## Manual cleanup for stale entries

Entries accumulate for old inputs, old profiles and stale cache manifests; there is no
automatic garbage collector. Remove individual entries by key from `index.json`:

```bash
rm -rf "$ALXNKO_SCENE_WORK/cache/entries/<key>"
```

or clear the whole cache (the next run rebuilds from scratch):

```bash
rm -rf "$ALXNKO_SCENE_WORK/cache"
```

`index.json` is rebuilt from remaining entries on the next successful cache publish;
deleting an entry that is still needed simply causes a miss and rebuild. Top-level mirror
files can be removed too; they are restored from cache on the next run. Do not delete
`cache/tmp` while a run is active.

## Limitations

- **GPU nondeterminism:** Cycles GPU reductions can change a few atlas bytes by 1 LSB
  between runs, producing a new artifact hash and invalidating downstream cache entries
  after a forced rebuild. The look is identical. Use `SCENE_DEVICE=CPU` when bit-exact
  repeatability is required.
- **Cache is local and unpruned:** large bake/atlas outputs stay under `ALXNKO_SCENE_WORK`;
  disk usage grows with distinct inputs/profiles until manually cleaned.
- **Tool fingerprints are host-local:** a changed Blender/tool version or executable
  invalidates the stages that use it. Missing tools are recorded as `missing:<name>` in the
  key and fail when the stage runs.
- **Profiles are separate keys:** preview and release do not share quality-dependent bake,
  poster, check or finalize entries even when an upstream artifact is identical.
- **Publish is transactional by ordering, not a filesystem directory swap:** old hashed
  files stay referenced by the old manifest until the new manifest rename; stale cleanup
  happens after the new manifest. A crash mid-publish can leave extra unreferenced new
  files, or a new `public/og.png` with the old manifest, until the next successful publish.
- **`node_modules` follows the lockfile:** stages hash `package.json`/`bun.lock` and the
  screen font files they read, not the whole installed tree; after a lockfile change,
  reinstall so `node_modules` matches the lockfile before relying on cache keys.
- **Platform:** Linux/macOS only. The cache lock uses POSIX `fcntl.flock`; Windows is not
  supported.
