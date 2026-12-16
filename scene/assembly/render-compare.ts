// Headless clay comparison renders: production GLB vs assembled Sculta GLB.
// bun scene/assembly/render-compare.ts <production.glb> <assembled.glb> <out-dir>
//
// Bundles Three + GLTFLoader with esbuild, serves both GLBs locally, renders each
// camera (cam_desk, cam_wide) side by side in headless Chromium (SwiftShader) and
// writes PNGs. Geometry-only comparison: all materials become neutral clay and
// invisible hit proxies are hidden.
import { readFileSync, writeFileSync, mkdirSync } from 'node:fs';
import { resolve, join } from 'node:path';
import { buildSync } from 'esbuild';
import { chromium } from 'playwright';

const [prodArg, asmArg, outArg] = process.argv.slice(2);
if (!prodArg || !asmArg || !outArg) throw new Error('usage: render-compare.ts prod.glb sculta.glb out-dir');
const prodPath = resolve(prodArg), asmPath = resolve(asmArg), outDir = resolve(outArg);
mkdirSync(outDir, { recursive: true });

const browserSrc = `
import * as THREE from 'three';
import { GLTFLoader } from 'three/examples/jsm/loaders/GLTFLoader.js';
import { MeshoptDecoder } from 'three/examples/jsm/libs/meshopt_decoder.module.js';

const W = 800, H = 500;
const canvas = document.getElementById('c');
const renderer = new THREE.WebGLRenderer({ canvas, antialias: true, preserveDrawingBuffer: true });
renderer.setPixelRatio(1);
renderer.setSize(W * 2, H, false);
renderer.outputColorSpace = THREE.SRGBColorSpace;
renderer.setScissorTest(true);

function cameraFrom(gltf, name) {
  let cam = null;
  gltf.scene.traverse((o) => {
    if (o.name === name) {
      if (o.isCamera) cam = o;
      else {
        const c = o.children.find((x) => x.isCamera);
        if (c) cam = c;
      }
    }
  });
  if (!cam) cam = gltf.cameras && gltf.cameras.find((c) => c.name === name);
  if (!cam) throw new Error('camera not found: ' + name);
  gltf.scene.updateMatrixWorld(true);
  const pos = new THREE.Vector3(), quat = new THREE.Quaternion(), scale = new THREE.Vector3();
  cam.matrixWorld.decompose(pos, quat, scale);
  const c = new THREE.PerspectiveCamera(cam.isPerspectiveCamera ? cam.fov : 45, W / H, cam.near || 0.02, cam.far || 30);
  c.position.copy(pos); c.quaternion.copy(quat);
  c.updateMatrixWorld(true);
  return c;
}

function prep(gltf, label) {
  const clay = new THREE.MeshStandardMaterial({ color: 0xb9bcc2, roughness: 0.82, metalness: 0.0, side: THREE.DoubleSide });
  gltf.scene.traverse((o) => {
    if (o.name && (o.name.startsWith('hit_') || o.name.startsWith('shadow_'))) o.visible = false;
    if (o.isMesh) o.material = clay;
  });
  const lights = new THREE.Group();
  const hemi = new THREE.HemisphereLight(0xffffff, 0x6b7078, 1.15);
  const key = new THREE.DirectionalLight(0xffffff, 2.3); key.position.set(2.5, 4.0, 3.5);
  const fill = new THREE.DirectionalLight(0xffffff, 0.8); fill.position.set(-3.0, 2.5, 2.0);
  lights.add(hemi, key, fill);
  gltf.scene.add(lights);
  return gltf;
}

async function main() {
  const loader = new GLTFLoader();
  loader.setMeshoptDecoder(MeshoptDecoder);
  const [prod, sculta] = await Promise.all([
    loader.loadAsync('/prod.glb'),
    loader.loadAsync('/sculta.glb'),
  ]);
  prep(prod, 'production'); prep(sculta, 'sculta');
  window.__render = (camName) => {
    renderer.setScissorTest(true);
    const camP = cameraFrom(prod, camName);
    const camS = cameraFrom(sculta, camName);
    const bg = new THREE.Color('#e9eaec');
    renderer.setClearColor(bg, 1);
    renderer.clear();
    renderer.setViewport(0, 0, W, H);
    renderer.setScissor(0, 0, W, H);
    renderer.render(prod.scene, camP);
    renderer.setViewport(W, 0, W, H);
    renderer.setScissor(W, 0, W, H);
    renderer.render(sculta.scene, camS);
    renderer.setViewport(0, 0, W * 2, H);
    renderer.setScissor(0, 0, W * 2, H);
    renderer.setScissorTest(false);
    const out = document.createElement('canvas');
    out.width = W * 2; out.height = H + 36;
    const g = out.getContext('2d');
    g.fillStyle = '#141518'; g.fillRect(0, 0, W * 2, 36);
    g.drawImage(canvas, 0, 36);
    g.fillStyle = '#f2f3f5'; g.font = '600 16px system-ui, sans-serif'; g.textBaseline = 'middle';
    g.fillText('Production reference  |  ' + camName, 14, 18);
    g.fillText('Sculta assembled  |  ' + camName, W + 14, 18);
    return out.toDataURL('image/png');
  };
  window.__ready = true;
}
main().catch((e) => { window.__error = String(e && e.stack || e); });
`;

const bundle = buildSync({
  stdin: { contents: browserSrc, resolveDir: resolve(import.meta.dir, '..', '..'), loader: 'ts' },
  bundle: true,
  format: 'iife',
  platform: 'browser',
  target: 'es2022',
  write: false,
}).outputFiles[0].text;

const server = Bun.serve({
  port: 0,
  fetch(req) {
    const u = new URL(req.url);
    if (u.pathname === '/prod.glb') return new Response(readFileSync(prodPath), { headers: { 'content-type': 'model/gltf-binary' } });
    if (u.pathname === '/sculta.glb') return new Response(readFileSync(asmPath), { headers: { 'content-type': 'model/gltf-binary' } });
    if (u.pathname === '/bundle.js') return new Response(bundle, { headers: { 'content-type': 'application/javascript' } });
    return new Response('<!doctype html><html><body style="margin:0;background:#141518"><canvas id="c" width="1600" height="500"></canvas><script src="/bundle.js"></script></body></html>', { headers: { 'content-type': 'text/html' } });
  },
});

const port = server.port;
const browser = await chromium.launch({ args: ['--use-gl=angle', '--use-angle=swiftshader', '--enable-unsafe-swiftshader', '--no-sandbox'] });
try {
  const page = await browser.newPage({ viewport: { width: 1600, height: 540 }, deviceScaleFactor: 1 });
  const errors: string[] = [];
  page.on('pageerror', (e) => errors.push(String(e)));
  await page.goto(`http://127.0.0.1:${port}/`);
  await page.waitForFunction('window.__ready === true || window.__error', null, { timeout: 90000 });
  const err = await page.evaluate(() => (window as any).__error ?? null);
  if (err) throw new Error(`browser render failed: ${err}`);
  for (const cam of ['cam_desk', 'cam_wide']) {
    const dataUrl = await page.evaluate((c) => (window as any).__render(c), cam);
    const base64 = String(dataUrl).split(',')[1];
    const out = join(outDir, `compare-${cam.replace('_', '-')}.png`);
    writeFileSync(out, Buffer.from(base64, 'base64'));
    console.log(out);
  }
  if (errors.length) console.error('page errors:', errors);
} finally {
  await browser.close();
  server.stop(true);
}
