# Cat head visibility investigation and guards

## Context

A review screenshot showed the cat body, paws and tail while the head looked absent.
The shipped GLB already carries all three meshes and the runtime renders the head at the
desk view, so this note records the diagnostic harness, what reproduced, and the guards
added so a bad frame cannot silently remove the head.

## Findings

- The GLB has the authored hierarchy `desk_rig > cat_body > (cat_head, cat_tail)` and
  `cat_body` / `cat_head` / `cat_tail` are 2,824 triangles total after the smooth-figurine redesign (body 1,650 / head 936 / tail 238). Their node origins match
  the manifest `bodyOrigin`, `neckPivot` and `tailPivot`; all rest transforms are finite and
  normalized. Head bounds overlap the body top by ~18.5 mm at rest and by at least ~16.9 mm
  across every constrained gaze + tilt combination; ears stay at least ~35.4 mm above the
  body (~36 mm at rest) across that range.
- The head is not culled, clipped or occluded in headless Chromium (SwiftShader):
  diagnostic solid-colour renders show head pixels at rest and through notice/watch/stare,
  meow tilt, rapid pointer/clicks, day/night, RGB on/off, desktop/mobile, normal
  camera/orbit/zoom limits, reduced motion and context-loss retry. The diagnostic harness
  replaces cat materials with solid colours and hides all non-cat meshes, so it isolates
  geometry, transforms, frustum culling and self-occlusion; it cannot prove the shipped
  material or full-scene occlusion. A normal-material full-scene pixel-difference check
  (hiding the head/body in turn) confirms head and body actually render into the shipped
  scene. The exact user screenshot was not reproduced in this headless environment.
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
  - `scene/check.py` required `cat_body` but not `cat_head` / `cat_tail`, and its
    `*__geo` normalization aliased part nodes to child meshes, making hierarchy assertions
    compare the wrong objects.
  - The runtime cat guard only checked the three cat nodes' local transforms; wrong parents
    or a non-finite `desk_rig` / parent transform could still leave world matrices non-finite
    and dereferencing `head.parent` could throw.

## Fixes

- `src/scene/anim.ts`: added clamped `frameDt`, time-independent `damp`, finite/unit
  transform predicates, `quatAngle`, `clampQuat` (non-finite/negative limits clamp to zero
  instead of returning an unbounded target), exported `CAT_GAZE` / `CAT_TILT` /
  `CAT_HEAD_MAX`, and a finite fallback for invalid gaze targets.
- `src/scene/index.ts`: clamps `dt` to `[0, 0.1]` (and ignores non-finite timestamps),
  validates and repairs the cat parent chain (`scene > gltf.scene > desk_rig > cat_body >
  cat_head/cat_tail`) and their local/world transforms at build and every frame, restores
  the authored rest pose on invalid transforms (preserving the current desk height for
  `desk_rig`), guards expensive time bounds and parent dereferences via the known `body`
  parent, applies tilt around the actual constrained gaze direction, clamps the combined
  final head rotation, and uses exponential damping for head turn and fan speed. Removed
  the unreachable `webglcontextrestored` handler: context loss intentionally falls back to
  the page and re-entry builds a fresh scene (covered by the retry test). Reduced-motion
  pose and render-on-demand behaviour are unchanged.
- `scene/check.py`: requires exact `cat_body`, `cat_head`, `cat_tail` nodes and their
  `*__geo` mesh children; asserts the cat node hierarchy and mesh parentage separately
  after GLB re-import.
- `tests/unit/scene/anim.test.ts` + `tests/unit/scene/cat.test.ts`: dt/damping/quaternion
  guards (including clamped rotation direction and invalid angle limits), GLB hierarchy,
  pivots, finite/normalized transforms, geometry/bounds/spheres, and head/tail contact +
  penetration invariants over the full constrained animation range.
- `tests/e2e/cat-helpers.ts` + `tests/e2e/cat.spec.ts`: diagnostic solid-colour cat mask
  harness, normal-material full-scene contribution check, rest-TRS equality after recovery,
  head-only field corruption, wrong-parent and non-finite `desk_rig` recovery, and visual
  regressions across desktop/mobile, states, themes, RGB, rapid input, tab restore with
  clock skew, invalid-transform recovery, reduced motion, cameras/orbits/zoom, and WebGL
  context-loss retry.

## Verification

- `bun run test` on merged `origin/main` — 499 tests passed (36 files), including redesigned cat assets.
- `bun run lint` — 0 errors, 1 pre-existing hint in `src/term/lazy.ts`.
- `bun run build` and `bun run budget` — passed; lazy 3D JS 169.4 / 170.0 KB.
- `bunx playwright test tests/e2e/cat.spec.ts --workers=2` — 16 passed, 1 intentional
  desktop-only skip (rapid mouse stress on mobile); the desktop rapid-pointer test timed
  out under two-worker SwiftShader contention and passed on a solo rerun
  (`--workers=1 --project=desktop -g "rapid pointer"`, 1.0 min). 9 tests × desktop/mobile.
- `python3 -m py_compile scene/check.py` — syntax OK. Blender 5.3.1 re-import hierarchy
  assertions ran against the decoded `desk-check.glb` with `PATH=/usr/bin:/bin:$PATH`
  (rendering stubbed; startup Python path note in `docs/experiments/night-gradients.md`);
  the full render check was not rerun. Full non-cat e2e suite from the initial branch run
  was not rerun after this fix commit.

## Residual risk

- Headless SwiftShader does not certify a live GPU/browser or the user's exact screenshot;
  run the cat regression suite in the live GPU acceptance pass.
- Runtime fixes were rebased onto the smooth redesigned cat assets (PR #40); the geometry redesign itself is separate.
