import { chromium } from '@playwright/test';
import { writeFileSync, mkdirSync } from 'node:fs';

const outDir = process.argv[2];
mkdirSync(outDir, { recursive: true });
const browser = await chromium.launch({
  executablePath: (process.env.CHROMIUM_PATH || chromium.executablePath()),
  headless: true,
  args: ['--use-gl=angle', '--use-angle=swiftshader', '--enable-unsafe-swiftshader', '--ignore-gpu-blocklist'],
});
const results: any = {};
for (const [name, url] of [
  ['baseline', 'http://127.0.0.1:4331/?3d&test'],
  ['pbr', 'http://127.0.0.1:4331/?3d&test&pbr'],
] as const) {
  const page = await browser.newPage({ viewport: { width: 1440, height: 900 }, deviceScaleFactor: 1 });
  const errors: string[] = [];
  page.on('pageerror', e => errors.push(e.message));
  page.on('console', m => { if (m.type() === 'error') errors.push(m.text()); });
  const t0 = Date.now();
  await page.goto(url);
  await page.waitForSelector('body[data-mode="scene"]', { timeout: 60000 });
  const readyMs = Date.now() - t0;
  await page.waitForTimeout(500);
  const res = await page.evaluate(async () => {
    const s = (window as any).__scene;
    const r = s.renderer, gl = r.getContext(), scene = s.scene, camera = s.camera;
    const dbg = gl.getExtension('WEBGL_debug_renderer_info');
    const renderer = gl.getParameter(dbg ? dbg.UNMASKED_RENDERER_WEBGL : gl.RENDERER);
    const info = { renderer, canvas: [r.domElement.width, r.domElement.height], calls: r.info.render.calls };
    const times: number[] = [];
    for (let i = 0; i < 5; i++) { r.render(scene, camera); gl.finish(); }
    for (let i = 0; i < 20; i++) {
      const t = performance.now(); r.render(scene, camera); gl.finish(); times.push(performance.now() - t);
    }
    times.sort((a, b) => a - b);
    const forced: number[] = [];
    if (new URLSearchParams(location.search).has('pbr')) {
      for (let i = 0; i < 10; i++) {
        r.shadowMap.needsUpdate = true;
        const t = performance.now(); r.render(scene, camera); gl.finish(); forced.push(performance.now() - t);
      }
      forced.sort((a, b) => a - b);
    }
    return {
      info,
      mean: times.reduce((a, b) => a + b, 0) / times.length,
      p50: times[10], p95: times[18], max: times[19],
      forcedShadowMean: forced.length ? forced.reduce((a, b) => a + b, 0) / forced.length : null,
    };
  });
  results[name] = { readyMs, ...res, errors };
  console.log(name, JSON.stringify(results[name]));
  await page.close();
}
writeFileSync(`${outDir}/metrics.json`, JSON.stringify(results, null, 2));
await browser.close();
