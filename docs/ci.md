# CI workflow

`.github/workflows/ci.yml` runs on pull requests and pushes to `main` with read-only
`contents` permission, SHA-pinned actions and a branch/ref concurrency group. The required
check name stays `verify`: it is now the final aggregate job, not the job that runs the
gates itself.

## Jobs and artifact flow

| Job | Purpose | Timeout |
| --- | --- | --- |
| `static` | Checkout, Bun setup/cache, `bun install --frozen-lockfile`, `tokens:check`, `lint`, `test`, `build`, `budget`; copy the built `dist/` to `ci-artifacts/dist`; write `build-info.json` (checked-out git SHA, directory SHA-256, file count) and `inventory.json`; upload `web-dist-${{ github.sha }}` | 10 min |
| `e2e` (matrix `shard: [1, 2]`) | Download and verify `web-dist-${{ github.sha }}` against the checked-out HEAD, install dependencies and Playwright OS dependencies, restore the Chromium headless-shell cache keyed by Playwright version, run `playwright test --shard=N/2 --workers=2 --add-reporter=blob`, upload `e2e-blob-N`, and upload `test-results/` as `playwright-failure-shard-N` on failure | 15 min |
| `e2e-report` | Runs after `static` succeeded even if a shard failed (`always() && needs.static.result == 'success'`); download the verified build artifact and shard blobs, verify the exact shard set (`shard-1.zip`, `shard-2.zip`), run `playwright merge-reports --reporter=list,json`, validate the merged report against the expected inventory | 5 min |
| `verify` | Final required gate (`if: always()`); fails unless `static`, `e2e` and `e2e-report` all have result `success` | 3 min |

The `e2e` matrix uses `fail-fast: false`, so a failed shard does not cancel the other shard.
Shards never rebuild: each downloads the shared `ci-artifacts/` artifact, moves the verified
`dist/` into place, and runs `scripts/ci-inventory.ts verify-build --dist dist --info
ci-artifacts/build-info.json --git-sha "$(git rev-parse HEAD)"` before starting Playwright.
`include-hidden-files: true` matches the directory hash, which includes every file in
`dist/`, including the hidden `.well-known/` directory (`_headers`/`_redirects` are regular files that are also included). Build and blob uploads set `overwrite: true`
so rerunning a workflow attempt does not collide with artifact names.

The Playwright browser cache stores `~/.cache/ms-playwright` under
`playwright-shell-${{ runner.os }}-${{ steps.pw-ver.outputs.version }}`. OS dependencies are
installed on every shard (`playwright install-deps chromium`), and the browser itself is
installed only on a cache miss (`playwright install chromium --only-shell`). The tests run
headless with the default Chromium device projects, so the headless shell is sufficient; no
test launches headed Chromium.

## Verification tooling

`scripts/ci-inventory.ts` (tested by `tests/unit/ci-inventory.test.ts` and
`tests/unit/ci-workflow.test.ts` through `bun run test`) provides:

- `write`: runs `bunx playwright test --list --reporter=json` from the config in the checkout
  and writes a deterministic inventory with sorted test identities (`project:specId`), files,
  projects, titles, expected statuses and skip counts.
- `validate`: compares a merged Playwright JSON report against the inventory. It rejects
  missing, extra or duplicate test identities, identity/title/file/project mismatches, result
  count mismatches, failed/flaky tests when execution is expected, unexpected skips, bad
  skip declarations, report errors and stats drift.
- `build-info` / `verify-build`: writes and verifies the artifact stamp (git SHA, directory
  SHA-256 over relative paths and file bytes, file count).
- `verify-shards`: requires exactly `shard-1.zip` through `shard-N.zip` in the blob
  directory and rejects missing or unexpected zip files.
- `verdict`: requires the env results of `static`, `e2e` and `e2e-report` to all be
  `success`; `skipped`, `failure`, `cancelled`, `neutral`, empty/missing or unknown results
  fail. This keeps the aggregate check from passing when a child is missing or skipped.

One nuance from the current suite: `playwright test --list` cannot evaluate conditional
`test.skip()` calls whose condition uses project fixtures. Those tests appear as expected
`passed` in the inventory but are skipped at runtime. `scripts/ci-inventory.ts` pins the 25
reviewed runtime-skip identities (`ALLOWED_RUNTIME_SKIPS`, `project:specId`) and requires
both an allowlisted identity and a non-empty Playwright `skip`/`fixme` annotation; any new
or unannotated runtime skip fails CI and must be added deliberately with an intentional test
change. The inventory also rejects `test.fail()` / expected failures outright, so a failing
test cannot be declared expected by the same commit that introduced it. All other
identities, counts, results and stats must match exactly.

Action pins used by the workflow:

- `actions/checkout@11d5960a326750d5838078e36cf38b85af677262` (`v4.4.0`)
- `oven-sh/setup-bun@0c5077e51419868618aeaa5fe8019c62421857d6` (`v2.2.0`)
- `actions/cache@55cc8345863c7cc4c66a329aec7e433d2d1c52a9` (`v6`)
- `actions/upload-artifact@ea165f8d65b6e75b540449e92b4886f43607fa02` (`v4.6.2`)
- `actions/download-artifact@d3f86a106a0bac45b974a628896c90dbdf5c8093` (`v4.3.0`)

The workflow contains no `continue-on-error`, no `|| true` and no partial-build upload.

## Local measurements (2026-12-19)

Measured on the Linux development host in this worktree, Bun 1.4.5, Vitest 5.1.2, Playwright
1.65.1, warm `node_modules`/bun/Playwright caches, commands run with `nice -n 19 ionice -c 3`
and Playwright capped at `--workers=2`. These are local observations, not hosted-runner
claims.

| Step | Result | Local elapsed |
| --- | --- | --- |
| `bun run tokens:check` | pass | 0.022 s |
| `bun run lint` (`astro check && tsc --noEmit`) | pass, 0 errors, 1 pre-existing hint | 4.8 s |
| `bun run test` | pass, 41 files, 560 tests | 1.34 s |
| `bun run build` | pass, CSP headers written | 0.73 s |
| `bun run budget` | pass, all budgets | 0.042 s |
| `scripts/ci-inventory.ts build-info` | 57 files, full artifact hash | 0.032 s |
| `scripts/ci-inventory.ts write` | `--list --reporter=json`: 302 tests, 11 files, desktop 151 / mobile 151 | 0.374 s |
| E2E shard 1/2 (`CI=1`, unique `E2E_PORT=4331`, 2 workers) | 151 tests: 145 passed, 6 skipped | 3 m 44.8 s |
| E2E shard 2/2 (`CI=1`, unique `E2E_PORT=4332`, 2 workers) | 151 tests: 132 passed, 19 skipped | 2 m 59.7 s |
| `playwright merge-reports --reporter=list,json` | 302 tests: 277 passed, 25 skipped, 0 failed/flaky | 0.40 s |
| `scripts/ci-inventory.ts validate` | inventory validation ok: expected=302 actual=302 results=302 passed=277 skipped=25 failed=0 files=11 | 0.019 s |

Both shards ran sequentially on this host from the locally built `dist/`; their combined
execution time was about 6 m 44 s. Hosted runner wall time, cache restore/save time, apt
`install-deps`, cold headless-shell download, artifact upload/download overhead and GitHub
queueing were not measured because no hosted run was made for this branch, and they are not
estimated here. The Playwright browser download was not repeated locally; the existing
Playwright 1.65.1 cache was used. Two shards were chosen as the starting point; a third shard
would add another runner setup and artifact handoff without local evidence that the marginal
wall-time gain is worth it. Revisit the shard count if hosted timings show one shard is much
slower than the other or if the cache/artifact overhead dominates.

Local reproduction pattern (scratch files stay under `/tmp/opencode/alxnko-ci-shard-e2e`):

```bash
SCRATCH=/tmp/opencode/alxnko-ci-shard-e2e
rm -rf "$SCRATCH" && mkdir -p "$SCRATCH/ci-artifacts"
cp -R dist "$SCRATCH/ci-artifacts/dist"
bun scripts/ci-inventory.ts build-info \
  --dist "$SCRATCH/ci-artifacts/dist" --git-sha "$(git rev-parse HEAD)" \
  --out "$SCRATCH/ci-artifacts/build-info.json"
bun scripts/ci-inventory.ts write --out "$SCRATCH/ci-artifacts/inventory.json"

CI=1 E2E_PORT=4331 \
  PLAYWRIGHT_BLOB_OUTPUT_DIR="$SCRATCH/blob-reports/shard-1" \
  PLAYWRIGHT_BLOB_OUTPUT_NAME=shard-1.zip \
  bunx playwright test --shard=1/2 --workers=2 --add-reporter=blob
CI=1 E2E_PORT=4332 \
  PLAYWRIGHT_BLOB_OUTPUT_DIR="$SCRATCH/blob-reports/shard-2" \
  PLAYWRIGHT_BLOB_OUTPUT_NAME=shard-2.zip \
  bunx playwright test --shard=2/2 --workers=2 --add-reporter=blob

mkdir -p "$SCRATCH/blob-flat"
cp "$SCRATCH"/blob-reports/shard-*/*.zip "$SCRATCH/blob-flat/"
bun scripts/ci-inventory.ts verify-shards --dir "$SCRATCH/blob-flat" --shards 2
PLAYWRIGHT_JSON_OUTPUT_FILE="$SCRATCH/ci-artifacts/merged-report.json" \
  bunx playwright merge-reports --reporter=list,json "$SCRATCH/blob-flat"
bun scripts/ci-inventory.ts validate \
  --inventory "$SCRATCH/ci-artifacts/inventory.json" \
  --report "$SCRATCH/ci-artifacts/merged-report.json"
```
