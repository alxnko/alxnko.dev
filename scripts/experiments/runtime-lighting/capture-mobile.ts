import { chromium, devices } from '@playwright/test';
import { writeFileSync, mkdirSync } from 'node:fs';

const outDir = process.argv[2] || '/tmp/opencode/runtime-lighting/baseline';
const url = process.argv[3] || 'http://127.0.0.1:4331/?3d&test';
mkdirSync(outDir, { recursive: true });

const browser = await chromium.launch({ executablePath: (process.env.CHROMIUM_PATH || chromium.executablePath()), headless: true, args: ['--use-gl=angle', '--use-angle=gl', '--enable-gpu', '--ignore-gpu-blocklist'] });
const ctx = await browser.newContext({ ...devices['Pixel 7'], deviceScaleFactor: 2.625 });
const page = await ctx.newPage();
const cdp = await ctx.newCDPSession(page);
await cdp.send('Emulation.setCPUThrottlingRate', { rate: 4 });
const errors: string[] = [];
page.on('pageerror', e => errors.push('pageerror: ' + e.message));
page.on('console', m => { if (m.type() === 'error') errors.push('console: ' + m.text()); });
page.on('response', async r => {
  if (r.status() >= 400) errors.push(`http ${r.status()} ${r.url()}`);
});
await page.goto(url);
await page.waitForSelector('body[data-mode="scene"]', { timeout: 30000 });
await page.waitForTimeout(1200);
await page.evaluate(() => {
  const s = (window as any).__scene;
  s.world().fly('desk');
});
await page.waitForTimeout(1200);
await page.evaluate(() => (window as any).__scene.world().fly('wide'));
await page.waitForTimeout(1200);

const info = await page.evaluate(async () => {
  const s = (window as any).__scene;
  const r = s.renderer;
  const gl = r.getContext();
  const dbg = gl.getExtension('WEBGL_debug_renderer_info');
  const renderer = gl.getParameter(dbg ? dbg.UNMASKED_RENDERER_WEBGL : gl.RENDERER);
  const scene = s.scene, camera = s.camera;
  const meshes: any[] = [];
  scene.traverse((o: any) => {
    if (!o.isMesh || !o.visible) return;
    const mats = Array.isArray(o.material) ? o.material : [o.material];
    meshes.push({
      name: o.parent?.name ? `${o.parent.name}/${o.name}` : o.name,
      tris: o.geometry.index ? o.geometry.index.count / 3 : o.geometry.attributes.position.count / 3,
      material: mats.map((m: any) => m.type + ':' + (m.name || '')),
      visible: o.visible,
    });
  });
  return {
    renderer, version: r.getContext().getParameter(gl.VERSION),
    canvas: { w: r.domElement.width, h: r.domElement.height },
    drawCalls: r.info.render.calls, triangles: r.info.render.triangles,
    memory: { geometries: r.info.memory.geometries, textures: r.info.memory.textures },
    frame: r.info.render.frame,
    programs: r.info.programs?.length ?? null,
    meshes,
  };
});

// direct frame timing: render N frames synchronously with gl.finish to isolate render cost
const timing = await page.evaluate(async () => {
  const s = (window as any).__scene;
  const r = s.renderer; const gl = r.getContext(); const scene = s.scene; const camera = s.camera;
  const times: number[] = [];
  // warmup
  for (let i = 0; i < 10; i++) { r.render(scene, camera); gl.finish(); }
  for (let i = 0; i < 120; i++) {
    const t0 = performance.now();
    r.render(scene, camera);
    gl.finish();
    times.push(performance.now() - t0);
  }
  times.sort((a, b) => a - b);
  const pct = (p: number) => times[Math.min(times.length - 1, Math.floor(times.length * p))];
  return {
    n: times.length,
    mean: times.reduce((a, b) => a + b, 0) / times.length,
    p50: pct(0.5), p95: pct(0.95), p99: pct(0.99), max: times[times.length - 1],
    callsPerRender: r.info.render.calls, trisPerRender: r.info.render.triangles,
  };
});

// 60fps-ish rAF while fan on for animation frame intervals
const raf = await page.evaluate(async () => {
  const s = (window as any).__scene;
  s.world().fly('desk');
  await new Promise(r => setTimeout(r, 1200));
  s.world().setFan(3);
  await new Promise(r => setTimeout(r, 300));
  const deltas: number[] = [];
  let last = performance.now();
  await new Promise<void>(resolve => {
    const tick = (now: number) => {
      deltas.push(now - last); last = now;
      if (deltas.length >= 120) resolve(); else requestAnimationFrame(tick);
    };
    requestAnimationFrame(tick);
  });
  const sorted = [...deltas].sort((a, b) => a - b);
  const pct = (p: number) => sorted[Math.min(sorted.length - 1, Math.floor(sorted.length * p))];
  return { mean: deltas.reduce((a, b) => a + b, 0) / deltas.length, p50: pct(0.5), p95: pct(0.95), max: sorted[sorted.length - 1], fps: 1000 / (deltas.reduce((a, b) => a + b, 0) / deltas.length) };
});

// screenshots at desk and wide, day + night
await page.evaluate(() => (window as any).__scene.world().setFan(0));
for (const theme of ['light', 'dark'] as const) {
  await page.evaluate(async (theme) => {
    const s = (window as any).__scene;
    document.documentElement.dataset.theme = theme;
    await s.world().setTheme(theme);
    s.world().fly('desk');
  }, theme);
  await page.waitForTimeout(1200);
  await page.screenshot({ path: `${outDir}/desk-${theme}.png` });
  await page.evaluate(() => (window as any).__scene.world().fly('wide'));
  await page.waitForTimeout(1200);
  await page.screenshot({ path: `${outDir}/wide-${theme}.png` });
}

// startup timing under fresh context (desktop and mobile CPU throttle)
const startup = await (async () => {
  const p2ctx = await browser.newContext({ ...devices['Pixel 7'], deviceScaleFactor: 2.625 });
  const p2 = await p2ctx.newPage();
  const cdp2 = await p2ctx.newCDPSession(p2);
  await cdp2.send('Emulation.setCPUThrottlingRate', { rate: 4 });
  const t0 = Date.now();
  const requests: any[] = [];
  p2.on('response', async r => {
    const h = r.headers();
    let size = 0;
    try { size = (await r.body()).length; } catch {}
    requests.push({ url: r.url().replace('http://127.0.0.1:4331', ''), status: r.status(), size, type: h['content-type'] });
  });
  await p2.goto(url, { waitUntil: 'domcontentloaded' });
  await p2.waitForSelector('body[data-mode="scene"]', { timeout: 30000 });
  const readyMs = Date.now() - t0;
  await p2.waitForTimeout(300);
  await p2.close();
  return { readyMs, requests };
})();

writeFileSync(`${outDir}/metrics.json`, JSON.stringify({ info, timing, raf, startup, errors }, null, 2));
console.log(JSON.stringify({ renderer: info.renderer, drawCalls: info.drawCalls, tris: info.triangles, timing, raf, startupReadyMs: startup.readyMs, errors }, null, 2));
await browser.close();
