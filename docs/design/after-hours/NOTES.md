# After Hours

## Framing

The low thumbnail held both screens but put the laptop through the ears. The high diagonal freed the cat but cut the far end of the ultrawide. The intermediate view uses the fan, the two cups and the leading edge of the keyboard as a foreground arc. The window is a picture plane so a free-look move won't reveal a literal location. The upper left is reserved for identity. The phone steps further around the fan, keeping the cat against the ridge and a working laptop prompt at right.

Use these glTF Y-up coordinates in metres relative to desk_rig. Add the current desk height to both Y values. Select the camera before first paint. Keep the landscape wide view available separately.

| Node | Position | Target | Horizontal / vertical FOV | Design viewport |
| --- | --- | --- | --- | --- |
| cam_desk | .405, .800, 1.420 | −.076, .223, −.020 | 51° / 33.1997° | 1440 × 900 |
| cam_portrait | .065, .657, 1.025 | −.507, .211, .055 | 31° / 62.0° | 390 × 844 |

Use portrait below aspect .78 and preserve the manifest horizontal FOV (31°). Read the manifest FOV and target explicitly. Blender exports a single render aspect for all embedded cameras. In render_posters.py switch the portrait pass and metadata to cam_portrait and render at the actual phone aspect. A centre crop of the former 4:5 poster loses the headphones. Retain the existing focused screen corners and UV mapping. Skip the opening laptop flight on first visit.

## Overlay

Use a transparent header at top left. At 1440 × 900 its origin is 64 × 48, with a 320 px maximum width. At 390 × 844 use 24 × 40 plus safe-area insets. Set the name, role and location in the site's sans stack and actions in JetBrains Mono. Keep the shell's existing monospace and symbol grid. This is a layout specification for the runtime owner.

```html
<header class="signature">
  <h1><svg aria-hidden="true" viewBox="0 0 16 16" width="32" height="32">
    <path fill="currentColor" d="M3 2Q3 1 4 2L7 4H10L13 2Q14 1 14 3V8Q14 12 9 12H7Q3 12 3 8Z"/>
    <path fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round"
      d="M10 11Q15 11 14 13Q13 15 9 14H4Q1 14 1 11Q1 9 2 9"/>
  </svg>alxnko</h1>
  <p>Alex Neko · Tech lead<br>Kyrgyzstan</p>
  <nav aria-label="Quick access">
    <button type="button" data-open="laptop">Terminal</button>
    <button type="button" aria-expanded="false" aria-controls="contacts">Contacts</button>
  </nav>
</header>
```

```css
.signature { position:absolute; inset:5.33svh auto auto 4.44vw; width:min(320px,86vw);
  color:#fff7e7; text-shadow:0 1px 4px #101b30; }
.signature h1 { display:flex; align-items:center; gap:10px; margin:0;
  font:650 40px/1.05 system-ui; letter-spacing:-.06em }
.signature p { margin:10px 0 16px; font:500 16px/1.4 system-ui }
.signature nav { display:flex; gap:10px }
.signature button { min-height:44px; padding-inline:16px; color:#fff7e7;
  background:#152135; border:1px solid #8996a9; border-radius:7px;
  font:500 14px/1.2 "JetBrains Mono",monospace }
.signature button:first-child { color:#152135; background:#fff7e7 }
.signature button:focus-visible { outline:3px solid currentColor; outline-offset:3px }
[data-theme="light"] .signature { color:#152135; text-shadow:none }
@media (max-aspect-ratio: 78/100) {
  .signature { inset:calc(40px + env(safe-area-inset-top)) auto auto
    calc(24px + env(safe-area-inset-left)) }
  .signature h1 { font-size:36px }
}
```

Keep Contacts an immediate disclosure of the existing real anchors, independent of camera state. Place the live prompt in a full-width bottom inset above the keyboard on phone. Keep the header out of focused shell views, with a visible Back button. The two ear peaks and return stroke can be used alone at 16 px. Keep signal green on the prompt and key accents. Avoid tinting body copy when RGB changes.

## Model and motion

The cat uses 3,800 triangles. A single radial loft shapes the spine and tucked haunch, with the articulated tail root nestled inside the last cuts. The cheek and muzzle share one surface. The lower paw turns forward over the bezel. The tail's open hook echoes the mark. Rig-space pivots in glTF order are body (−.487,.197,.25), neck (−.45039,.22881,.27183), tail (−.56897,.175,.2737). Forward is (.4369,.241,.8666). Body, head and tail remain rigid with identity rest rotations. Head and tail retain axisymmetric light averaging.

Use one shared action for the cat button and meow command. Freeze automatic gaze at its current pose. At 80 ms flick the higher ear outward 9°, at 150 ms recover through −2°, settle at 215 ms. From 110 to 360 ms ease the head toward the pointer by up to 12° with 4° chin lift and 5° roll, hold to 650 ms, return by 1080 ms. Swing the hook out 6° about the front axis at 470 ms, recover past zero by 1.5° at 840 ms and rest at 1260 ms. Clamp the combined gaze to the existing limits. Under reduced motion or lite, show the matching closed-eye terminal expression once without moving the camera or stealing input.

The ear is a separate closed shell within cat_head. For an independent flick, identify its connected component in decoded head space at mount, save the rest vertices and rotate only that component about its base. The three existing rigid nodes alone cannot produce an isolated ear flick. Add a keyboard-accessible button aligned to the cat bounds. No new hit mesh or animation tracks are exported.

## Lighting and materials

The night key is a 3250 K soft point at Blender (−.24,−.54,1.42). The cool rectangular transom at (−.18,.292,1.51) grazes the top edges. The existing side opening supplies blue fill. Day uses a five-degree sun and a broad front-right bounce. The distant peaks are original, painted into the back wall atlas in display space. The side window and its UVs remain intact. Keep the monitor wall glow subdued where it overlaps the view.

Warm ash laminate #c8a988, steel-grey stand #969b9e, ink pad #20252f and grey keys #292d36 separate the working planes. The off-palette cat uses #37b77d with #91ebbc edge. Coordinated RGB still uses the existing green tint #14995a. Headphone plastic is #9a968f with softer #77716a pads. The driver insert is matte, without an individual weave texture.

## Preview and handoff

All preview artifacts live under `/var/tmp/alxnko-afterhours/astra/`. The two initial desktop projections are `low.png` and `high.png`, with phone counterparts `phone.png` and `diagonal.png`. Early clay studies are `cat.png`, `hp.png`, `desk.png` and `mobile.png`. The final headphone yaw is +178°. The crown rests toward the viewer, so the unobstructed arch frames the wood between the cups. The cushions lean 15° and rest on their lowest edges. The revised clay details are `hip.png` and `arch.png`. The baked laptop and monitor omit the former rank row. Final baked previews are `scene-night.png`, `scene-day.png`, `phone-night.png`, `phone-day.png`, `value.png` and the native-size crop `detail.png`.

The isolated preview used Blender at 1024 and eight bake samples with the repository poster shader, screen images and default RGB. The optimized preview GLB was 251,244 bytes (245.4 KiB), 28,802 triangles including hit geometry. At WebP quality 74 the preview day and night atlases were 69,468 and 55,842 bytes. Recheck the release packing and 2048 sizes separately. On this machine Blender needed /usr/bin first in PATH and PYTHONHOME=/usr with --python-use-system-env to find the system math module. No tracked public assets were published.

Update the exact neck, tail, gaze, per-part counts (1404 / 1750 / 646), total and AABB pins in tests/unit/scene/cat-figurine.test.ts. The headphone centre moves to (−.217,.194) in glTF XZ, within the existing footprint selection. Recheck contact and span after quantization. Refresh the camera list, poster metadata, assembly references, UV statistics and visual snapshots. The four original screen corners and monitor curvature are unchanged.

Runtime integration, production bakes, browser captures, release budgets, the full animated gaze sweep and automated checks remain with the coordinator. The previews omit the proposed DOM overlay. The measured desk, laptop, monitor, keyboard, mouse, fan, server and slides retain much of their existing construction. Changes to the supporting set concentrate on finish, the window, cable sag, grille spacing and spending fewer triangles on small occluded parts. The wall view has no parallax. No external power lead stretches between the moving and fixed groups. Both motor leads move with the tray.
