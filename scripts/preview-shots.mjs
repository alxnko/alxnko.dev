// Screenshots / video of the desk, with proof of whether real 3D was captured.
//   bun scripts/preview-shots.mjs <baseURL> <outDir>           stills (3D + ?lite, 2 sizes, 2 themes)
//   bun scripts/preview-shots.mjs <baseURL> <outDir> --record  video + request bytes + frame times
// Exits 1 if any 3D capture is not proven (ready state, canvas, GLB + atlas fetched) or lite loads 3D.
import { chromium } from '@playwright/test';
import { mkdirSync, rmSync } from 'node:fs';

const [base, out, mode] = process.argv.slice(2);
if (!base || !out) throw new Error('usage: preview-shots.mjs <baseURL> <outDir> [--record]');
mkdirSync(out, { recursive: true });

const SIZES = {
  desktop: { viewport: { width: 1440, height: 900 }, deviceScaleFactor: 2 },
  phone: { viewport: { width: 390, height: 844 }, deviceScaleFactor: 2, isMobile: true, hasTouch: true },
};
const browser = await chromium.launch({
  channel: 'chromium', // new headless: it can use the GPU, the headless shell cannot
  args: ['--use-gl=angle', '--use-angle=gl', '--enable-gpu', '--ignore-gpu-blocklist'],
});
let failed = false;

async function open(size, theme, query, extra = {}) {
  const ctx = await browser.newContext({ ...SIZES[size], colorScheme: theme, ...extra });
  const page = await ctx.newPage();
  const net = { count: 0, bytes: 0, glb: 0, atlas: 0, errors: [] };
  const cdp = await ctx.newCDPSession(page);
  await cdp.send('Network.enable');
  cdp.on('Network.loadingFinished', (e) => { net.count++; net.bytes += e.encodedDataLength; });
  page.on('response', (r) => {
    if (!r.ok()) return;
    if (/\/scene\/desk\.[^/]+\.glb/.test(r.url())) net.glb++;
    if (/\/scene\/atlas-[^/]+\.webp/.test(r.url())) net.atlas++;
  });
  page.on('pageerror', (e) => net.errors.push(e.message));
  await page.goto(new URL(query, base).href, { waitUntil: 'load' });
  return { ctx, page, net };
}

async function settle(page, is3d) {
  if (is3d) {
    await page.waitForFunction(() => document.body.dataset.scene === 'ready', null, { timeout: 30_000 }).catch(() => {});
    await page.waitForFunction(() => window.__scene && !['held', 'reveal', 'flight'].includes(window.__scene.intro()), null, { timeout: 30_000 }).catch(() => {});
  }
  await page.waitForLoadState('networkidle').catch(() => {});
  await page.evaluate(() => document.fonts.ready);
  await page.waitForTimeout(is3d ? 6000 : 2000); // boot log typing, camera springs
}

const proofOf = (page) => page.evaluate(() => {
  const c = document.querySelector('canvas.stage-canvas');
  const gl = window.__scene?.renderer.getContext();
  const dbg = gl?.getExtension('WEBGL_debug_renderer_info');
  return {
    scene: document.body.dataset.scene ?? null, mode: document.body.dataset.mode ?? null,
    theme: document.documentElement.dataset.theme ?? null,
    canvas: c ? `${c.width}x${c.height}` : null,
    intro: window.__scene?.intro() ?? null,
    renderer: gl ? gl.getParameter(dbg ? dbg.UNMASKED_RENDERER_WEBGL : gl.RENDERER) : null,
  };
});

/** CSS-pixel bbox of the cat, and of the headphones (merged into desk_baked: picked by position,
 *  dims.HEADPHONES in glTF space). */
const boxes = (page) => page.evaluate(() => {
  const { scene, camera } = window.__scene;
  const v = camera.position.clone();
  const w = innerWidth, h = innerHeight;
  const box = (name, keep) => {
    let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
    scene.getObjectByName(name).traverse((m) => {
      if (!m.isMesh) return;
      const p = m.geometry.getAttribute('position');
      for (let i = 0; i < p.count; i++) {
        v.fromBufferAttribute(p, i).applyMatrix4(m.matrixWorld);
        if (keep && !keep(v)) continue;
        v.project(camera);
        const x = (v.x + 1) / 2 * w, y = (1 - v.y) / 2 * h;
        x0 = Math.min(x0, x); y0 = Math.min(y0, y); x1 = Math.max(x1, x); y1 = Math.max(y1, y);
      }
    });
    if (x0 > x1) return null;
    const pad = 0.25 * Math.max(x1 - x0, y1 - y0);
    const x = Math.max(0, x0 - pad), y = Math.max(0, y0 - pad);
    const width = Math.min(w, x1 + pad) - x, height = Math.min(h, y1 + pad) - y;
    return width > 1 && height > 1 ? { x, y, width, height } : null;
  };
  const top = scene.getObjectByName('desk_rig').position.y;
  return {
    cat: box('cat_body'),
    headphones: box('desk_baked', (p) => Math.hypot(p.x + 0.25, p.z - 0.198) < 0.1 && p.y > top + 0.004 && p.y < top + 0.14),
  };
});

async function stills() {
  for (const size of Object.keys(SIZES)) for (const theme of ['dark', 'light']) for (const kind of ['3d', 'lite']) {
    const id = `${size}-${theme}-${kind}`;
    const { ctx, page, net } = await open(size, theme, kind === '3d' ? '/?3d&test' : '/?lite&test');
    await settle(page, kind === '3d');
    const p = await proofOf(page);
    await page.screenshot({ path: `${out}/${id}.png`, scale: 'css' });
    const proven = kind === '3d'
      ? p.scene === 'ready' && p.mode === 'scene' && !!p.canvas && !!p.renderer && net.glb > 0 && net.atlas > 0
      : !p.canvas && !net.glb && !net.atlas;
    failed ||= !proven;
    console.log(`${id}: ${proven ? (kind === '3d' ? 'REAL-3D' : 'LITE (no canvas, no glb/atlas)') : 'NOT PROVEN'} ${JSON.stringify({ ...p, glb: net.glb, atlas: net.atlas, requests: net.count, bytes: net.bytes, errors: net.errors })}`);
    if (kind === '3d' && proven) {
      for (const [name, clip] of Object.entries(await boxes(page))) {
        if (clip) await page.screenshot({ path: `${out}/${size}-${theme}-closeup-${name}.png`, clip });
        else console.log(`${id}: closeup ${name} NOT CAPTURED (off screen)`);
      }
    }
    await ctx.close();
  }
}

/** Orbit, zoom, fly to the laptop, type a command, return to the desk. */
async function journey(page, size) {
  const { width, height } = SIZES[size].viewport;
  await page.mouse.move(width * 0.08, height * 0.75);
  await page.mouse.down();
  await page.mouse.move(width * 0.3, height * 0.7, { steps: 40 });
  await page.mouse.up();
  await page.mouse.wheel(0, -300);
  await page.waitForTimeout(1200);
  await page.locator('#nav [data-landmark="laptop"]').click();
  await page.waitForTimeout(1500);
  await page.locator('#term-input').focus();
  await page.keyboard.type('help', { delay: 90 });
  await page.keyboard.press('Enter');
  await page.waitForTimeout(2000);
  await page.locator('#nav [data-landmark="desk"]').click();
  await page.waitForTimeout(2000);
}

async function record() {
  for (const size of Object.keys(SIZES)) {
    // two passes: recording costs frames, so times are sampled without it
    for (const video of [false, true]) {
      const tmp = `${out}/.video`;
      const { ctx, page, net } = await open(size, 'dark', '/?3d&test',
        video ? { recordVideo: { dir: tmp, size: SIZES[size].viewport } } : {});
      await settle(page, true);
      const p = await proofOf(page);
      const load = { requests: net.count, bytes: net.bytes };
      const proven = p.scene === 'ready' && !!p.canvas && net.glb > 0 && net.atlas > 0;
      failed ||= !proven;
      await page.evaluate(() => {
        window.__ft = [];
        let last = performance.now();
        const tick = (t) => { window.__ft.push(t - last); last = t; requestAnimationFrame(tick); };
        requestAnimationFrame(tick);
      });
      await journey(page, size);
      const ft = (await page.evaluate(() => window.__ft)).slice(1).sort((a, b) => a - b);
      const pct = (q) => ft[Math.floor((ft.length - 1) * q)].toFixed(1);
      const handle = page.video();
      await ctx.close();
      if (video) {
        await handle.saveAs(`${out}/${size}-journey.webm`);
        rmSync(tmp, { recursive: true, force: true });
        console.log(`${size}: video ${out}/${size}-journey.webm ${proven ? 'REAL-3D' : 'NOT PROVEN'}`);
      } else {
        console.log(`${size}: ${proven ? 'REAL-3D' : 'NOT PROVEN'} load requests=${load.requests} bytes=${load.bytes} | after journey requests=${net.count} bytes=${net.bytes} | rAF ms p50=${pct(0.5)} p95=${pct(0.95)} n=${ft.length} | renderer=${p.renderer} errors=${JSON.stringify(net.errors)}`);
      }
    }
  }
}

await (mode === '--record' ? record() : stills());
await browser.close();
process.exit(failed ? 1 : 0);
