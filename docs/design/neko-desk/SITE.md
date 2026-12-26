# Neko’s Desk · interface specification

Open on the working desk with Neko asleep. The laptop runs the shell and the monitor holds contacts. Keep the first frame still. Two labelled keys provide the same actions as tapping the screens. Keep one terminal store, one input and one transcript across every view.

## Identity

Use a 32 × 32 inline SVG mark. Fill the silhouette jade. Draw the sleeping eyes and mouth with 1.8 px round ink strokes. Use the same path at 32 and 180 px. Drop the mouth and increase eye strokes to 2.4 at 16 px. Leave the favicon background transparent.

```html
<svg viewBox="0 0 32 32" aria-hidden="true">
  <path fill="#46b48e" d="M3 16 4 6Q4 2 7 4L13 8Q16 7 19 8L25 4Q28 2 28 6L29 16C32 31 0 31 3 16Z"/>
  <path fill="none" stroke="#142d29" stroke-width="1.8" stroke-linecap="round"
    d="M8 16q2 2 4 0m8 0q2 2 4 0m-11 4q1 2 3 0q2 2 3 0"/>
</svg>
```

Pair the 32 px mark with **alxnko.dev** in 21/24 px system sans, weight 650, tracking −.04em. Keep the domain readable as text. Use “Neko’s Desk · alxnko.dev” for the document title. For the 1200 × 630 social card use a day render cropped around the fan, laptop and cups. Set the mark and domain at (56,48), 42 px. Keep the face at least 130 px wide. Use approved profile data for descriptions. Omit rankings, labels over objects and browser controls.

## Surface and type

```css
:root {
  --paper:#f4f1e9; --face:#fffcf5; --ink:#202d32; --muted:#526063;
  --edge:#c0bdb2; --lip:#aba99e; --action:#195f4d; --on-action:#fffef6;
  --focus:#056953; --terminal:#121c23; --phosphor:#9be2bb;
  --sans:system-ui,sans-serif; --mono:"JetBrains Mono",ui-monospace,monospace;
  --gutter:clamp(16px,3.2vw,56px); --ease:cubic-bezier(.22,.8,.2,1);
}
[data-theme="night"] {
  --paper:#141d29; --face:#253343; --ink:#f3f2ea; --muted:#becbd4;
  --edge:#536273; --lip:#0d1520; --action:#96d9b5; --on-action:#102821;
  --focus:#b1ecc9;
}
.key {
  display:inline-flex; align-items:center; justify-content:center; gap:8px;
  min-block-size:44px; min-inline-size:44px; padding:0 15px;
  font:600 15px/20px var(--sans); color:var(--ink); background:var(--face);
  border:1px solid var(--edge); border-radius:10px; box-shadow:0 3px var(--lip);
  transition:transform 90ms var(--ease),box-shadow 90ms var(--ease);
}
.key:active {transform:translateY(2px);box-shadow:0 1px var(--lip)}
:focus-visible {outline:3px solid var(--focus);outline-offset:4px}
```

Use a single 2 px inset highlight for hover on fine pointers. Terminal uses action/on-action. Use one continuous 2 px outline icon family at 20 px. Body copy is 16/24, secondary labels 14/20. Keep contrast independent of user RGB. Use a contrasting solid backing wherever controls cross the scene.

## Page and spatial navigation

- DOM order is skip link, header with home and settings, main with scene and named navigation, active surface, then status. The canvas has a short description and no tab stop. Keep real buttons for all actions and anchors for destinations. Stack controls above the still poster before loading WebGL.
- At 1024 px and up, fill 100dvh with cam_desk. Place the header at the safe top plus 24 px and inset both ends by the gutter. Leave the wall between mark and settings clear. Put Terminal and Contacts 10 px apart at bottom centre, 28 px above the safe edge. Use a separate bottom-right pair of 44 px viewfinder and return keys labelled “Wide view” and “Reset camera”. Change Wide view to “Desk view” when active. Hide Reset at rest. Provide “Back to desk” in the header during focus.
- At 640–1023 px, reduce top and bottom insets to 18 px. Keep the same action order. Move Wide view beside Settings when the controls would collide. Select cam_portrait for aspect ratios below .8. Reframe on resize without resetting focus, zoom or history.
- Below 640 px use cam_portrait in portrait, centred on the face and fan. Use 16 px gutters, a 28 px mark and 18 px name. Keep both actions in an equal-width grid above the bottom safe inset plus 20 px. Use the header for camera and settings. Under 380 px put camera actions in Settings. In short landscape use the desktop camera and a 48 px header. Allow overflow and scrolling at enlarged type.
- Drag empty space to orbit, pinch to zoom and support existing free-look keys. Keep ordinary wheel and one-finger document scrolling outside the scene. Cancel a click after 6 px travel. A fresh input takes control from the current camera transform. Escape closes the topmost surface, then returns to the desk and restores focus. Neko has a real button and the `meow` command; the fan and lift are terminal commands (`fan`, `desk`), with no Settings controls.

## Working screens

**Contacts** focuses the monitor. Display the approved profile and contact links in the existing monitor bounds. Use a 20/26 heading, five 48 px rows with service, destination and a trailing external arrow. Use a separate copy button for email with a polite “Copied” or selectable text fallback. Preserve actual hrefs, link order and profile facts. At narrow widths use a full-width sheet with 16 px side padding and a visible Back key. Render a single accessible list.

**Terminal** focuses the laptop. Align the live DOM to the screen UV corners. Use a 14/21 mono transcript on desktop, 16/24 on touch, with 16 px inset, pale text on terminal ink, a jade prompt and a persistent submit key. Use a labelled form, labelled text input and scrollable log. Announce completed output once. Preserve selection and scroll position on return. If the display would render below 14 px, switch to a flat terminal filling the available visual viewport with the prompt above the software keyboard. Never autofocus on initial load.

Show a single line of suggestions above an empty prompt. “About” runs `whoami`, “Say meow” runs `meow`, “Help” runs `help`. Show the command on hover and focus. During typing use registry completion with Arrow keys, Tab and Escape. Enter executes the input. Preserve shell history and allow Tab to leave when completion is closed. Keep suggestions in a horizontally scrollable row on small screens. Use the existing command dispatcher for every action.

## States and motion

Settings opens a labelled native dialog, width min(352px, 100vw − 32px), padding 20 px, radius 16 px. On phones align to the bottom and account for safe areas. Use labelled radio groups for System/Day/Night and scene quality, a switch for sound, and the existing RGB choices. There is no in-app reduced-motion switch: the system setting is followed. Show the current state in text. Retain existing persistence and system preference behaviour. Dialog focus returns to its trigger.

Lite mode keeps the same mark, still render, contacts, terminal and settings. Replace camera actions with “Enable 3D”. On load leave the poster and both primary actions usable. After 800 ms show “Loading desk…” in a polite status region. On failure show “3D unavailable” with Retry and Stay in Lite. Keep session state on retries. Provide HTML contacts without JavaScript.

Crossfade the matching poster in 160 ms once the first frame is ready. Travel to a screen in 480 ms, return in 380 ms. Use the shared ease. Wake Neko on tap or meow with a 100 ms wink, 60 ms delayed ear and 280 ms head turn. Follow with the tail 120 ms later. Settle once. Respect reduced motion by snapping to the final pose, omitting presses and camera travel. Stop rendering and blinking the cursor when idle or hidden.
