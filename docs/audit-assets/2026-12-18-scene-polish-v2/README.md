# 2026-12-18 scene polish v2 — visual review set

Clay close-ups: Cycles OptiX 24 samples, neutral clay material, 800×600 (laptop 800×533).
Before = `origin/main` c611d72; after = this branch plus the release bake.

- `compare-clay-cat.jpg` — before/after 3/4 and face clay close-ups.
- `compare-clay-props.jpg` — headphones, gamepad, fan, mouse before/after.
- `compare-baked-cat.jpg` + `after-baked-cat-{day,night}.jpg` — day/night baked cat
  close-ups (before from the committed v1 check render, after from the release check render).
- `compare-baked-headphones.jpg` — before/after baked headphones close-up; the fixed
  rest pose lies flat on the cushions/band (`after-baked-headphones-{day,night}.jpg`
  show the corrected day and night close-ups).
- `compare-app-cat-extremes.jpg` — cropped rest vs stare/meow extreme (head tilt + tail
  flick) from the hardware-GPU day/night app shots.
- `before-*.jpg` / `after-*.jpg` — individual clay views (cat front/3q/face/close,
  headphones, gamepad, mouse, fan, keyboard, laptop stand, monitor stand).
- `app-desktop-*.jpg` / `app-mobile-*.jpg` — live WebGL app at `/?3d&test`, day and
  night, cat at rest and at the stare/meow extreme (head tilt + tail flick), desktop
  1440×900 DPR1 and Pixel 7 412×915 DPR 1.5.
