// Blender-free unlit posters from the experimental candidate GLB + compositor atlases.
// Headless Chromium (SwiftShader) + Three.js, same approach as scene/assembly/render-compare.ts.
// Usage:
//   bun scripts/experiments/integrated-pipeline/render-posters.ts \
//     --glb <runtime desk.glb> --atlas-dir <composite dir> --manifest public/scene/manifest.json --out-dir <posters dir>
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { buildSync } from 'esbuild';
import { chromium } from 'playwright';
import { POSTER, skyGradient } from './contracts.ts';

const flags: Record<string, string> = {};
{
  const args = process.argv.slice(2);
  for (let i = 0; i < args.length; i++) {
    if (!args[i]!.startsWith('--')) continue;
    const k = args[i]!.slice(2), next = args[i + 1];
    if (next && !next.startsWith('--')) { flags[k] = next; i++; } else flags[k] = 'true';
  }
}
for (const req of ['glb', 'atlas-dir', 'manifest', 'out-dir']) if (!flags[req]) throw new Error(`--${req} is required`);
const glbPath = resolve(flags.glb!);
const atlasDir = resolve(flags['atlas-dir']!);
const manifestPath = resolve(flags.manifest!);
const outDir = resolve(flags['out-dir']!);
const repoRoot = resolve(import.meta.dir, '../../..');
mkdirSync(outDir, { recursive: true });
const manifest = JSON.parse(readFileSync(manifestPath, 'utf8'));
const tokens = JSON.parse(readFileSync(join(repoRoot, 'design/tokens.json'), 'utf8'));
const rgbPresets = JSON.parse(readFileSync(join(repoRoot, 'design/rgb.json'), 'utf8'));

const browserSrc = `
import * as THREE from 'three';
import { GLTFLoader } from 'three/examples/jsm/loaders/GLTFLoader.js';
import { MeshoptDecoder } from 'three/examples/jsm/libs/meshopt_decoder.module.js';

const W0 = 1600, H0 = 1000;
const canvas = document.getElementById('c');
const renderer = new THREE.WebGLRenderer({ canvas, antialias: true, preserveDrawingBuffer: true });
renderer.setPixelRatio(1);
renderer.outputColorSpace = THREE.SRGBColorSpace;
renderer.toneMapping = THREE.NoToneMapping;
renderer.autoClear = true;

const TINTED = new Set(['kbd_accent', 'cat_body', 'cat_head', 'cat_tail', 'paddle_glyphs']);
const LIT = new Set(['screen_laptop', 'screen_monitor', 'fan_display']);
const TINT_TARGET = { kbd_accent: 'tint', cat_body: 'tint', cat_head: 'tint', cat_tail: 'tint', paddle_glyphs: 'fill' };

function srgbToLin(c) { return c <= 0.04045 ? c / 12.92 : Math.pow((c + 0.055) / 1.055, 2.4); }
function hexLin(hex) {
  const h = hex.replace('#','');
  return [0,2,4].map((i) => srgbToLin(parseInt(h.slice(i,i+2),16)/255));
}

async function makeAtlasTexture(path) {
  const tex = await new THREE.TextureLoader().loadAsync(path);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.flipY = false;
  tex.minFilter = THREE.LinearFilter;
  tex.magFilter = THREE.LinearFilter;
  tex.generateMipmaps = false;
  return tex;
}

function makeScreenTexture(kind, rig) {
  const c = document.createElement('canvas');
  c.width = 512; c.height = 320;
  const g = c.getContext('2d');
  g.fillStyle = rig === 'night' ? '#0b0e14' : '#10131a';
  g.fillRect(0, 0, c.width, c.height);
  g.fillStyle = rig === 'night' ? '#b8c7e6' : '#dbe4f7';
  g.font = '22px monospace';
  g.fillText('alxnko@desk ~ $ fastfetch', 22, 40);
  g.fillStyle = '#9fb0d0';
  g.font = '18px monospace';
  if (kind === 'monitor') {
    g.fillText('alxnko  ·  tech lead  ·  kyrgyzstan', 22, 86);
    g.fillText('github  x  telegram  email', 22, 118);
    g.fillStyle = '#39c76f';
    g.fillText('contact: /gh /in /tg /mail', 22, 160);
    g.fillStyle = '#9fb0d0';
    g.fillText('role: portfolio terminal / desk scene', 22, 200);
  } else {
    const rows = ['OS: Arch Linux', 'Shell: zsh', 'Editor: helix', 'Scene: alxnko.dev', 'GPU: RTX 5050'];
    rows.forEach((r, i) => g.fillText(r, 22, 82 + i * 30));
    g.fillStyle = '#58d88a';
    g.fillText('$ ', 22, 270);
  }
  const tex = new THREE.CanvasTexture(c);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.flipY = false;
  tex.minFilter = THREE.LinearFilter;
  return tex;
}

function makeSkyTexture(sky, flipY) {
  const c = document.createElement('canvas'); c.width = 32; c.height = 128;
  const g = c.getContext('2d');
  const grad = g.createLinearGradient(0, 128, 0, 0);
  grad.addColorStop(0, sky.bottom); grad.addColorStop(1, sky.top);
  g.fillStyle = grad; g.fillRect(0, 0, 32, 128);
  const tex = new THREE.CanvasTexture(c);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.flipY = flipY;
  return tex;
}

function makeGlowTexture() {
  const c = document.createElement('canvas'); c.width = 128; c.height = 128;
  const g = c.getContext('2d');
  const grad = g.createRadialGradient(64, 64, 0, 64, 64, 64);
  grad.addColorStop(0, 'rgba(255,255,255,1)');
  grad.addColorStop(0.45, 'rgba(255,255,255,0.35)');
  grad.addColorStop(1, 'rgba(255,255,255,0)');
  g.fillStyle = grad; g.fillRect(0, 0, 128, 128);
  const tex = new THREE.CanvasTexture(c);
  tex.colorSpace = THREE.SRGBColorSpace;
  return tex;
}

function ownerOf(o) {
  let name = o.name || '';
  if (name.endsWith('__geo')) name = name.slice(0, -5);
  if (name) return name;
  let p = o.parent;
  while (p) { if (p.name && !p.name.endsWith('__geo')) return p.name; p = p.parent; }
  return '';
}

async function main() {
  const [gltf, manifest, cfg] = await Promise.all([
    new GLTFLoader().setMeshoptDecoder(MeshoptDecoder).loadAsync('/scene.glb'),
    fetch('/manifest.json').then((r) => r.json()),
    fetch('/config.json').then((r) => r.json()),
  ]);
  gltf.scene.updateMatrixWorld(true);
  const [atlasDay, atlasNight] = await Promise.all([makeAtlasTexture('/atlas-day.png'), makeAtlasTexture('/atlas-night.png')]);
  const atlases = { day: atlasDay, night: atlasNight };
  const skyTex = { day: makeSkyTexture(cfg.sky.day, cfg.poster.skyFlipY), night: makeSkyTexture(cfg.sky.night, cfg.poster.skyFlipY) };
  const backlightMat = (rig) => new THREE.ShaderMaterial({
    uniforms: { uColor: { value: new THREE.Color(0x2fd47a) }, uIntensity: { value: cfg.poster.backlight[rig] } },
    vertexShader: 'varying vec2 vUv; void main() { vUv = uv; gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0); }',
    fragmentShader: 'uniform vec3 uColor; uniform float uIntensity; varying vec2 vUv;' +
      'void main() {' +
      'vec2 e = min(vUv, 1.0 - vUv);' +
      'float edge = min(e.x, e.y);' +
      'float t = clamp(edge / ' + cfg.poster.glowEdge.toFixed(3) + ', 0.0, 1.0);' +
      'float a = t * t * (3.0 - 2.0 * t) * uIntensity;' +
      'gl_FragColor = vec4(uColor * a, a);' +
      '#include <colorspace_fragment>' +
      '}',
    transparent: true, depthWrite: false, blending: THREE.AdditiveBlending, side: THREE.DoubleSide,
  });
  const screenTex = {
    day: { laptop: makeScreenTexture('laptop', 'day'), monitor: makeScreenTexture('monitor', 'day'), fan: makeScreenTexture('laptop', 'day') },
    night: { laptop: makeScreenTexture('laptop', 'night'), monitor: makeScreenTexture('monitor', 'night'), fan: makeScreenTexture('laptop', 'night') },
  };
  const glowTex = makeGlowTexture();

  const orig = new Map();
  gltf.scene.traverse((o) => { if (o.isMesh) orig.set(o, { mat: o.material, owner: ownerOf(o) }); });

  function prepMaterial(o, rig) {
    const info = orig.get(o);
    if (!info) return o.material;
    const { owner, mat } = info;
    const role = mat && mat.name ? mat.name : '';
    if (owner.startsWith('hit_')) { o.visible = false; return mat; }
    const atlas = atlases[rig];
    if (owner.startsWith('shadow_')) {
      return new THREE.MeshBasicMaterial({ map: atlas, transparent: true, blending: THREE.MultiplyBlending, premultipliedAlpha: true, depthWrite: false, side: THREE.DoubleSide });
    }
    if (TINTED.has(owner)) {
      const m = new THREE.MeshBasicMaterial({ map: atlas, side: THREE.DoubleSide });
      const targetHex = TINT_TARGET[owner] === 'fill' ? cfg.rgb.green.fill : cfg.rgb.green.tint;
      const baseHex = manifest.nodes && manifest.nodes.tint ? manifest.nodes.tint.base : '#bcbcbc';
      const t = hexLin(targetHex), b = hexLin(baseHex);
      m.color.setRGB(t[0] / b[0], t[1] / b[1], t[2] / b[2]);
      return m;
    }
    if (LIT.has(owner)) {
      const tex = owner === 'screen_laptop' ? screenTex[rig].laptop : owner === 'screen_monitor' ? screenTex[rig].monitor : screenTex[rig].fan;
      return new THREE.MeshBasicMaterial({ map: tex, side: THREE.DoubleSide });
    }
    if (owner === 'window_sky') return new THREE.MeshBasicMaterial({ map: skyTex[rig], side: THREE.DoubleSide });
    if (owner === 'ring_glow') {
      const m = new THREE.MeshBasicMaterial({ map: glowTex, color: 0x14995a, transparent: true, opacity: rig === 'night' ? 0.40 : 0.22, blending: THREE.AdditiveBlending, depthWrite: false, side: THREE.DoubleSide });
      return m;
    }
    if (owner === 'kbd_glow' || owner === 'laptop_kbd_glow') {
      return backlightMat(rig);
    }
    if (owner === 'fan_ring' || owner === 'ring') {
      return new THREE.MeshBasicMaterial({ color: owner === 'fan_ring' ? 0x14995a : 0x1b1b1d, side: THREE.DoubleSide });
    }
    if (owner === 'fan_display') return new THREE.MeshBasicMaterial({ map: screenTex[rig].fan, side: THREE.DoubleSide });
    if (owner.startsWith('led_')) {
      const color = owner === 'led_kbd' ? 0x8cff9f : owner === 'led_srv_0' || owner === 'led_srv_3' ? 0xff9a4d : 0xdfe6ff;
      return new THREE.MeshBasicMaterial({ color, side: THREE.DoubleSide });
    }
    if (role === 'shadow') {
      return new THREE.MeshBasicMaterial({ map: atlas, transparent: true, blending: THREE.MultiplyBlending, premultipliedAlpha: true, depthWrite: false, side: THREE.DoubleSide });
    }
    if (role === 'baked' || role === 'hit') {
      return new THREE.MeshBasicMaterial({ map: atlas, side: THREE.DoubleSide });
    }
    return new THREE.MeshBasicMaterial({ map: atlas, side: THREE.DoubleSide });
  }

  function applyRig(rig) {
    gltf.scene.traverse((o) => {
      if (!o.isMesh) return;
      o.material = prepMaterial(o, rig);
      o.visible = true;
      const info = orig.get(o);
      if (info && info.owner.startsWith('hit_')) o.visible = false;
    });
  }

  function findCamera(name) {
    let cam = null;
    gltf.scene.traverse((o) => {
      if (o.name === name) {
        if (o.isCamera) cam = o;
        else { const c = o.children.find((x) => x.isCamera); if (c) cam = c; }
      }
    });
    if (!cam && gltf.cameras) cam = gltf.cameras.find((c) => c.name === name);
    if (!cam) throw new Error('camera not found: ' + name);
    gltf.scene.updateMatrixWorld(true);
    const pos = new THREE.Vector3(), quat = new THREE.Quaternion(), scale = new THREE.Vector3();
    cam.matrixWorld.decompose(pos, quat, scale);
    return { pos, quat, near: cam.near || 0.02, far: cam.far || 30, fov: cam.fov };
  }
  const camDesk = findCamera('cam_desk');

  window.__renderPoster = (rig, w, h, portrait) => {
    canvas.width = w; canvas.height = h;
    renderer.setSize(w, h, false);
    renderer.setClearColor(new THREE.Color(manifest.bake.bg[rig]), 1);
    applyRig(rig);
    const cam = new THREE.PerspectiveCamera(portrait ? cfg.portraitYfov : camDesk.fov, w / h, camDesk.near, camDesk.far);
    cam.position.copy(camDesk.pos); cam.quaternion.copy(camDesk.quat);
    cam.updateMatrixWorld(true); cam.updateProjectionMatrix();
    renderer.clear();
    renderer.render(gltf.scene, cam);
    return canvas.toDataURL('image/png');
  };
  window.__ready = true;
}
main().catch((e) => { window.__error = String(e && e.stack || e); });
`;

const bundle = buildSync({
  stdin: { contents: browserSrc, resolveDir: repoRoot, loader: 'ts' },
  bundle: true, format: 'iife', platform: 'browser', target: 'es2022', write: false,
}).outputFiles[0].text;

const glbBytes = readFileSync(glbPath);
const atlasFiles: Record<string, Buffer> = {};
for (const rig of ['day', 'night']) atlasFiles[`atlas-${rig}.png`] = readFileSync(join(atlasDir, `atlas-${rig}-2048.png`));
const manifestBytes = Buffer.from(JSON.stringify(manifest));
const portraitYfov = manifest.posters?.portrait?.yfovDeg ?? 60.4745;
const config = {
  rgb: rgbPresets,
  portraitYfov,
  sky: { day: skyGradient('day'), night: skyGradient('night') },
  poster: { glowEdge: POSTER.glowEdge, backlight: POSTER.backlight, skyFlipY: POSTER.skyFlipY },
};

const server = Bun.serve({
  port: 0,
  fetch(req) {
    const u = new URL(req.url);
    if (u.pathname === '/scene.glb') return new Response(glbBytes, { headers: { 'content-type': 'model/gltf-binary' } });
    if (u.pathname === '/manifest.json') return new Response(manifestBytes, { headers: { 'content-type': 'application/json' } });
    if (u.pathname === '/config.json') return new Response(JSON.stringify(config), { headers: { 'content-type': 'application/json' } });
    if (u.pathname === '/bundle.js') return new Response(bundle, { headers: { 'content-type': 'application/javascript' } });
    const key = u.pathname.startsWith('/atlas-') ? u.pathname.slice(1) : '';
    if (atlasFiles[key]) return new Response(atlasFiles[key], { headers: { 'content-type': 'image/png' } });
    return new Response('<!doctype html><html><body style="margin:0;background:#000"><canvas id="c" width="1600" height="1000"></canvas><script src="/bundle.js"></script></body></html>', { headers: { 'content-type': 'text/html' } });
  },
});

const browser = await chromium.launch({ args: ['--use-gl=angle', '--use-angle=swiftshader', '--enable-unsafe-swiftshader', '--no-sandbox'] });
try {
  const page = await browser.newPage({ viewport: { width: 1600, height: 1000 }, deviceScaleFactor: 1 });
  const errors: string[] = [];
  page.on('pageerror', (e) => errors.push(String(e)));
  await page.goto(`http://127.0.0.1:${server.port}/`);
  await page.waitForFunction('window.__ready === true || window.__error', null, { timeout: 120000 });
  const err = await page.evaluate(() => (window as any).__error ?? null);
  if (err) throw new Error(`poster browser failed: ${err}`);
  for (const rig of ['day', 'night']) {
    for (const [suffix, w, h, portrait] of [['', 1600, 1000, false], ['-portrait', 800, 1000, true]] as const) {
      const dataUrl = await page.evaluate(([r, ww, hh, pp]) => (window as any).__renderPoster(r, ww, hh, pp), [rig, w, h, portrait] as const);
      const out = join(outDir, `poster-${rig}${suffix}.png`);
      writeFileSync(out, Buffer.from(String(dataUrl).split(',')[1]!, 'base64'));
      console.log(out);
    }
  }
  if (errors.length) console.error('page errors:', errors);
} finally {
  await browser.close();
  server.stop(true);
}
