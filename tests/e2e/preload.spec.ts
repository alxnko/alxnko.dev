import { expect, test, type Page } from '@playwright/test';
import { readFileSync } from 'node:fs';

// The head gate decides 3D and injects the glb + atlas preloads only then (src/layouts/Base.astro).
const f = JSON.parse(readFileSync('public/scene/manifest.json', 'utf8')).files;
const glb = `/scene/${f.glb}`;
const atlases = ['day', 'night'].flatMap((t) => ['2048', '1024'].map((s) => `/scene/${f.atlas[t][s]}`));

/** Every glb/atlas request (CDP), plus the console's "preloaded but not used" warnings. */
async function watch(page: Page) {
  const cdp = await page.context().newCDPSession(page);
  await cdp.send('Network.enable');
  const reqs: { path: string; initiator: string }[] = [];
  const order: string[] = []; // every request, in order
  cdp.on('Network.requestWillBeSent', (e) => {
    const path = new URL(e.request.url).pathname;
    order.push(path);
    if (path === glb || atlases.includes(path)) reqs.push({ path, initiator: e.initiator.type });
  });
  const warns: string[] = [];
  page.on('console', (m) => /preloaded using link preload but not used/.test(m.text()) && warns.push(m.text()));
  return { reqs, warns, order };
}

test.describe('conditional scene preload', () => {
  test.setTimeout(60_000);

  test('3D on: glb + one atlas are requested once, early, by the injected link, and used', async ({ page, isMobile }) => {
    test.skip(isMobile, 'which atlas is preloaded is covered by the media queries; desktop is the 2048 case');
    const w = await watch(page);
    await page.goto('/');
    await expect(page.locator('body')).toHaveAttribute('data-scene', 'ready', { timeout: 30_000 });
    expect(await page.locator('head link[rel=preload][as=fetch]').getAttribute('href')).toBe(glb);
    const g = w.reqs.filter((r) => r.path === glb);
    expect(g).toHaveLength(1);
    // early: before the scene chunk and before the manifest the loader fetches (a loader fetch would come after both)
    const at = (re: RegExp) => w.order.findIndex((p) => re.test(p));
    expect(at(/\.glb$/)).toBeLessThan(at(/\/scene\.[^/]+\.js$/));
    expect(at(/\.glb$/)).toBeLessThan(at(/manifest\.json$/));
    const a = w.reqs.filter((r) => atlases.includes(r.path));
    expect(a.filter((r) => r.initiator === 'script')).toHaveLength(1); // the one atlas the media queries pick (the other theme's loads later, from the loader)
    expect(at(/atlas-.*\.webp$/)).toBeLessThan(at(/manifest\.json$/));
    expect(new Set(a.map((r) => r.path)).size).toBe(a.length); // none requested twice
    await page.waitForTimeout(3500); // the "not used" warning fires ~3 s after load
    expect(w.warns).toEqual([]);
  });

  test('stale baked names: the loader falls back on the manifest and the desk still boots', async ({ page }) => {
    // the page's preload names the old glb; the manifest now names another file (a deploy between page and manifest)
    const fresh = 'desk.00000000.glb';
    await page.route('**/scene/manifest.json', async (r) => {
      const m = JSON.parse(readFileSync('public/scene/manifest.json', 'utf8'));
      m.files.glb = fresh;
      await r.fulfill({ json: m });
    });
    await page.route(`**/scene/${fresh}`, (r) => r.fulfill({ body: readFileSync(`public${glb}`), contentType: 'model/gltf-binary' }));
    await page.goto('/');
    await expect(page.locator('body')).toHaveAttribute('data-scene', 'ready', { timeout: 30_000 });
  });

  test('a page older than the scene files reloads once, then stays on the flat page', async ({ page }) => {
    await page.route('**/scene/manifest.json', async (r) => {
      await r.fulfill({ json: { ...JSON.parse(readFileSync('public/scene/manifest.json', 'utf8')), contract: 3 } });
    });
    let loads = 0;
    page.on('load', () => loads++);
    await page.goto('/');
    await expect.poll(() => loads).toBe(2);
    await page.waitForTimeout(1500);
    expect(loads).toBe(2);
    await expect(page.locator('body')).not.toHaveAttribute('data-scene', 'ready');
  });

  const lowEnd: [string, string, (p: Page) => Promise<void>][] = [
    ['?lite', '/?lite', async () => {}],
    ['saveData', '/', (p) => p.addInitScript(() => Object.defineProperty(navigator, 'connection', { value: { saveData: true } }))],
    ['2 cores', '/', (p) => p.addInitScript(() => Object.defineProperty(navigator, 'hardwareConcurrency', { value: 2 }))],
  ];
  for (const [name, url, setup] of lowEnd) {
    test(`3D off (${name}): no preload link, glb and atlas never requested`, async ({ page }) => {
      const w = await watch(page);
      await setup(page);
      await page.goto(url);
      await page.waitForTimeout(2500);
      await expect(page.locator('head link[rel=preload][as=fetch], head link[rel=preload][as=image]')).toHaveCount(0);
      expect(w.reqs).toEqual([]);
    });
  }
});
