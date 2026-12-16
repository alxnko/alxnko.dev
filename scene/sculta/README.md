# Sculta prototype (experiment only)

`desk.sculta` recreates the main desk composition in Sculta-Pipe from the measurements in `scene/dims.py`: desk top, frame legs/feet/collar/rails/crossbar/motor housings/tray, laptop (base, deck, keys, touchpad, hinge, lid, screen), 1500R curved monitor (panel, curved back housing, curved screen, stand, ring/glow), 96% keyboard (case + keys + accent caps), pad, mouse, fan (housing, bezel, hub/display disc, blades, grille, ring, bracket), and cat silhouette (body, head, ears, tail). It is a geometry and node-contract probe, not a replacement for the baked production scene.

Run from the repository root:

```bash
bash scene/sculta/run.sh
# or:
/home/alxnko/.local/bin/sculta eval --strict --scene --size 800 \
  --out docs/experiments/sculta-assembly/proto-desk.glb \
  --render docs/experiments/sculta-assembly/proto-quad.png \
  --draw docs/experiments/sculta-assembly/proto-blueprint.svg \
  scene/sculta/desk.sculta
```

`run.sh` defaults `SCULTA_BIN` to `/home/alxnko/.local/bin/sculta`; override it if needed.

Known limits of the prototype:

- Materials are flat PBR/emissive factors; no procedural brick/wave/laminate shaders, no baked day/night atlas, no AO, no shadow decals.
- No `unwrap()` is called, so the prototype GLB has no `TEXCOORD_0`; production needs the atlas UV contract.
- Screens are thin emissive solids, not the runtime UV0 0..1 quads/strips; the screen colors are placeholders.
- Static geometry only: pivots/hierarchy are simplified (`desk_rig` contains all parts); runtime animation relies on pivots that must be authored with `group(..., pivot=...)`.
- No cameras, lights, room (`static`), server, gamepad, headphones, slides, or window sky.
