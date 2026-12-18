# Cat head visibility investigation and guards

## Context

A review screenshot showed the cat body, paws and tail while the head looked absent.
The shipped GLB already carries all three meshes and the runtime renders the head at the
desk view, so this note records the diagnostic harness, what reproduced, and the guards
added so a bad frame cannot silently remove the head.

## Findings

- The GLB has the authored hierarchy `desk_rig > cat_body > (cat_head, cat_tail)` and
  `cat_body` / `cat_head` / `cat_tail` are 294 / 64 / 82 triangles. Their node origins match
  the manifest `bodyOrigin`, `neckPivot` and `tailPivot`; all rest transforms are finite and
  normalized. Head bounds overlap the body top by ~19 mm and ears stay 35 mm above the body
  across every constrained gaze + tilt combination.
- The head is not culled, clipped, mis-materialed or occluded in headless Chromium
  (SwiftShader): diagnostic solid-colour renders show head pixels at rest and through
  notice/watch/stare, meow tilt, rapid pointer/clicks, day/night, RGB on/off, desktop/mobile,
  normal camera/orbit/zoom limits, reduced motion and context-loss retry. The exact user
  screenshot was not reproduced in this headless environment.
- Runtime failure modes were found and confirmed with targeted diagnostics:
  - `dt` had an upper clamp only. A tab-restore timestamp race (`onVis` reading
    `performance.now()` ahead of the next rAF timestamp) passes a negative `dt` to
    `Quaternion.slerp`, extrapolating the head away from its target.
  - An invalid head transform was never recovered. A NaN quaternion stays NaN through
    `slerp(restQ)` forever, leaving the body/tail rendered while the head matrix disappears.
  - Interaction tilt rotated around fixed world X instead of the cat's diagonal gaze axis,
    and gaze + tilt were constrained separately so their composition could exceed the
    intended head range.
  - Head damping used `dt * rate`, making the turn speed depend on frame rate.
  - `scene/check.py` required `cat_body` but not `cat_head` / `cat_tail`.

## Fixes

- `src/scene/anim.ts`: added clamped `frameDt`, time-independent `damp`, finite/unit
  transform predicates, `quatAngle`, `clampQuat`, exported `CAT_GAZE` / `CAT_TILT` /
  `CAT_HEAD_MAX`, and a finite fallback for invalid gaze targets.
- `src/scene/index.ts`: clamps `dt` to `[0, 0.1]` (and ignores non-finite timestamps),
  validates `cat_body` / `cat_head` / `cat_tail` every frame and restores the authored rest
  pose on invalid transforms, applies tilt around the actual constrained gaze direction,
  clamps the combined final head rotation, and uses exponential damping for head turn and
  fan speed. Reduced-motion pose and render-on-demand behaviour are unchanged.
- `scene/check.py`: requires `cat_body`, `cat_head` and `cat_tail`; asserts the cat
  hierarchy after GLB re-import.
- `tests/unit/scene/anim.test.ts` + `tests/unit/scene/cat.test.ts`: dt/damping/quaternion
  guards, GLB hierarchy, pivots, finite/normalized transforms, geometry/bounds/spheres, and
  head/tail contact + penetration invariants over the full constrained animation range.
- `tests/e2e/cat-helpers.ts` + `tests/e2e/cat.spec.ts`: diagnostic solid-colour cat mask
  harness and visual regressions across desktop/mobile, states, themes, RGB, rapid input,
  tab restore with clock skew, invalid-transform recovery, reduced motion, cameras/orbits/
  zoom, and WebGL context-loss retry.

## Verification

- `bunx vitest run` — 495 tests passed (35 files).
- `bun run lint` — 0 errors, 1 pre-existing hint in `src/term/lazy.ts`.
- `bun run build` and `bun run budget` — passed; lazy 3D JS 169.3 / 170.0 KB.
- `bunx playwright test tests/e2e/cat.spec.ts --workers=2` — 13 passed, 1 intentional
  desktop-only skip (rapid mouse stress on mobile).
- `bunx playwright test --workers=2` — 273 passed, 25 skipped (298 total) across desktop
  and mobile projects.
- `python3 -m py_compile scene/check.py` — syntax OK. Blender is installed in this
  environment but its startup Python path is broken (same issue recorded in
  `docs/experiments/night-gradients.md`), so the full Blender re-import check was not run.

## Residual risk

- Headless SwiftShader does not certify a live GPU/browser or the user's exact screenshot;
  run the cat regression suite in the live GPU acceptance pass.
- Cat geometry/assets were intentionally not redesigned in this branch.
