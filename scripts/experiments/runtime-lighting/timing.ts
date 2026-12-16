import { chromium } from '@playwright/test';
import { writeFileSync } from 'node:fs';
const out = process.argv[2];
const browser = await chromium.launch({ executablePath: (process.env.CHROMIUM_PATH || chromium.executablePath()), headless: true, args: ['--use-gl=angle', '--use-angle=gl', '--enable-gpu', '--ignore-gpu-blocklist'] });
const result: any = {};
for (const [name, url] of [
  ['hybrid', 'http://127.0.0.1:4331/?3d&test'],
  ['pbr', 'http://127.0.0.1:4331/?3d&test&pbr'],
] as const) {
  const page = await browser.newPage({ viewport: { width: 1440, height: 900 }, deviceScaleFactor: 1 });
  await page.goto(url);
  await page.waitForSelector('body[data-mode="scene"]', { timeout: 30000 });
  await page.waitForTimeout(800);
  await page.evaluate(() => (window as any).__scene.world().fly('desk'));
  await page.waitForTimeout(800);
  result[name] = await page.evaluate(async (name) => {
    const s = (window as any).__scene;
    const r = s.renderer, gl = r.getContext(), scene = s.scene, camera = s.camera;
    const run = (n: number, shadows: boolean) => {
      const times: number[] = [];
      for (let i = 0; i < 10; i++) { if (shadows) r.shadowMap.needsUpdate = true; r.render(scene, camera); gl.finish(); }
      for (let i = 0; i < n; i++) {
        if (shadows) r.shadowMap.needsUpdate = true;
        const t = performance.now(); r.render(scene, camera); gl.finish(); times.push(performance.now() - t);
      }
      times.sort((a, b) => a - b);
      return { mean: +(times.reduce((a, b) => a + b, 0) / n).toFixed(3), p50: +times[Math.floor(n * 0.5)].toFixed(3), p95: +times[Math.floor(n * 0.95)].toFixed(3) };
    };
    const normal = [0, 1, 2].map(() => run(240, false));
    const forced = name === 'pbr' ? [0, 1, 2].map(() => run(240, true)) : null;
    return { calls: r.info.render.calls, tris: r.info.render.triangles, normal, forced };
  }, name);
  console.log(name, JSON.stringify(result[name]));
  await page.close();
}
writeFileSync(out, JSON.stringify(result, null, 2));
await browser.close();
