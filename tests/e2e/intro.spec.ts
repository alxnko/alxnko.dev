import { expect, test } from '@playwright/test';
import { guard, promptReady, run } from './helpers';

// The first frame is the still desk with both keys (SITE.md): no console intro, no autofocus.
test('a delayed scene shows the still desk and both keys, then says it is loading', async ({ page }) => {
  let release!: () => void;
  const held = new Promise<void>(r => release = r);
  await page.route('**/scene/manifest.json', async route => { await held; await route.continue(); });
  await page.goto('/?3d&test');
  await expect(page.locator('.poster img')).toBeVisible();
  await expect(page.locator('#sig-terminal')).toBeVisible();
  await expect(page.locator('#sig-contacts')).toBeVisible();
  await expect(page.locator('#term-input')).not.toBeFocused();
  await expect(page.locator('#load')).toHaveText('Loading desk…');
  // both primary actions work before the desk is up
  await page.locator('#sig-contacts').click();
  await expect(page.locator('#contacts a').first()).toBeVisible();
  await page.locator('#sig-terminal').click();
  await expect(page.locator('#contacts')).toBeHidden();
  await expect(page.locator('#term-input')).toBeFocused();
  await expect(page.locator('#term')).toHaveCSS('opacity', '1');
  await page.keyboard.press('Escape');
  await expect(page.locator('#term')).toHaveCSS('opacity', '0');
  release();
  await expect(page.locator('body')).toHaveAttribute('data-scene', 'ready', { timeout: 30000 });
  await expect(page.locator('#load')).toHaveText('');
  await expect(page.locator('.poster')).toBeHidden();
});

test('typing while the desk loads lands in the one terminal and survives the mount', async ({ page }) => {
  let release!: () => void;
  const held = new Promise<void>(r => release = r);
  await page.route('**/scene/manifest.json', async route => { await held; await route.continue(); });
  await page.addInitScript(() => localStorage.setItem('alxnko:booted', '1'));
  await page.goto('/?3d&test');
  await page.keyboard.type('echo early-owner');
  await page.keyboard.press('Enter');
  await expect(page.locator('#term-lines')).toContainText('early-owner');
  await page.evaluate(() => { (window as any).__input = document.getElementById('term-input'); });
  release();
  await expect(page.locator('body')).toHaveAttribute('data-scene', 'ready');
  await expect(page.locator('#term-lines')).toContainText('early-owner');
  expect(await page.evaluate(() => (window as any).__input === document.getElementById('term-input'))).toBe(true);
});

test('a failed load offers Retry and Stay in Lite, and keeps the session', async ({ page }) => {
  await page.route('**/scene/manifest.json', route => route.abort());
  await page.goto('/?3d&test');
  await expect(page.locator('#load-error')).toBeVisible();
  await run(page, 'echo kept-across-retry');
  await page.locator('#load-retry').click();
  await expect(page.locator('#load-error')).toBeVisible();
  await expect(page.locator('#term-lines')).toContainText('kept-across-retry');
  await page.unroute('**/scene/manifest.json');
  await page.locator('#load-retry').click();
  await expect(page.locator('body')).toHaveAttribute('data-scene', 'ready', { timeout: 30000 });
  await expect(page.locator('#load-error')).toBeHidden();
  await expect(page.locator('#term-lines')).toContainText('kept-across-retry');
});

// input under test arrives; a held intro is still active, so it must be cancelled the same way.
test('reduced motion reveals the normal desk without reveal or flight time', async ({ page }) => {
  await page.emulateMedia({ reducedMotion: 'reduce' });
  await page.goto('/?3d&test');
  await expect(page.locator('body')).toHaveAttribute('data-scene', 'ready');
  expect(parseFloat(await page.locator('.stage-canvas').evaluate(e => getComputedStyle(e).transitionDuration))).toBeLessThanOrEqual(.00001);
  expect(await page.evaluate(() => (window as any).__scene.camera.up.toArray())).toEqual([0, 1, 0]);
});

test('a failed scene returns the working lite terminal and contacts', async ({ page }) => {
  await page.route('**/scene/manifest.json', route => route.abort());
  await page.goto('/?3d');
  await expect(page.locator('body')).toHaveAttribute('data-mode', 'page');
  await expect(page.locator('html')).not.toHaveAttribute('data-boot', '3d');
  await expect(page.locator('#term')).toBeVisible();
  await expect(page.locator('#contacts')).toBeVisible();
  await run(page, 'echo fallback-works');
  await expect(page.locator('#term-lines')).toContainText('fallback-works');
  await expect(page.locator('canvas.stage-canvas')).toHaveCount(0);
});

test('context loss disposes the scene and preserves a usable lite terminal', async ({ page }) => {
  await page.goto('/?3d&test');
  await expect(page.locator('body')).toHaveAttribute('data-scene', 'ready');
  await page.evaluate(() => (window as any).__scene.renderer.getContext().getExtension('WEBGL_lose_context').loseContext());
  await expect(page.locator('body')).toHaveAttribute('data-mode', 'page');
  await expect(page.locator('canvas.stage-canvas')).toHaveCount(0);
  await run(page, 'echo context-fallback');
  await expect(page.locator('#term-lines')).toContainText('context-fallback');
});

test('scene disposal restores prior overlay dimensions and CSS priorities', async ({ page }) => {
  let release!: () => void;
  const held = new Promise<void>(r => release = r);
  await page.route('**/scene/manifest.json', async route => { await held; await route.continue(); });
  await page.goto('/?3d&test');
  await page.evaluate(() => {
    document.getElementById('term')!.style.setProperty('--screen-w', '700px', 'important');
    document.getElementById('contacts')!.style.setProperty('--contacts-h', '500px');
    document.getElementById('mon-info')!.style.setProperty('--info-w', '400px', 'important');
  });
  release();
  await expect(page.locator('body')).toHaveAttribute('data-scene', 'ready');
  await page.evaluate(() => (window as any).__scene.renderer.getContext().getExtension('WEBGL_lose_context').loseContext());
  await expect(page.locator('body')).toHaveAttribute('data-mode', 'page');
  const styles = () => page.evaluate(() => ['term', 'contacts', 'mon-info'].map((id, i) => {
    const style = document.getElementById(id)!.style, prefix = ['screen', 'contacts', 'info'][i];
    return ['w', 'h'].map(axis => [style.getPropertyValue(`--${prefix}-${axis}`), style.getPropertyPriority(`--${prefix}-${axis}`)]);
  }));
  const expected = [[['700px', 'important'], ['', '']], [['', ''], ['500px', '']], [['400px', 'important'], ['', '']]];
  expect(await styles()).toEqual(expected);
  await page.evaluate(() => { dispatchEvent(new Event('pagehide')); dispatchEvent(new Event('pagehide')); });
  expect(await styles()).toEqual(expected);
});

test('context loss completes a moving typed desk command and releases queued input', async ({ page }) => {
  await page.addInitScript(() => localStorage.setItem('alxnko:booted', '1'));
  await page.goto('/?3d&test');
  await expect(page.locator('body')).toHaveAttribute('data-scene', 'ready');
  await promptReady(page);
  const height = () => page.evaluate(() => (window as any).__scene.scene.getObjectByName('desk_rig').position.y as number);
  const base = await height();
  await run(page, 'desk 3');
  await expect(page.locator('#term-form')).toHaveAttribute('data-busy', 'true');
  await page.waitForFunction(base => {
    const scene = (window as any).__scene, h = scene.scene.getObjectByName('desk_rig').position.y;
    if (h <= base + .001) return false;
    if (document.getElementById('term-form')!.dataset.busy !== 'true' || h >= base + 1.12 - .74) throw new Error('desk must still be moving when context is lost');
    scene.renderer.getContext().getExtension('WEBGL_lose_context').loseContext();
    return true;
  }, base);
  await expect(page.locator('body')).toHaveAttribute('data-mode', 'page');
  await run(page, 'echo fallback-queue');
  await expect(page.locator('#term-form')).toHaveAttribute('data-busy', 'false');
  await expect(page.locator('#term-lines .ln').filter({ hasText: /^fallback-queue$/ })).toHaveCount(1);
  await expect(page.locator('#term-lines .ln').filter({ hasText: /^desk: 112 cm$/ })).toHaveCount(1);
  const stopped = await height();
  await page.waitForTimeout(1700);
  expect(await height()).toBe(stopped);
  await page.evaluate(() => { dispatchEvent(new Event('pagehide')); dispatchEvent(new Event('pagehide')); });
  await expect(page.locator('#term-lines .ln').filter({ hasText: /^desk: 112 cm$/ })).toHaveCount(1);
  await page.locator('#enter3d').click();
  await expect(page.locator('body')).toHaveAttribute('data-scene', 'ready');
  expect(await height()).toBeCloseTo(base + 1.12 - .74, 4);
  await run(page, 'desk 1');
  await expect(page.locator('#term-form')).toHaveAttribute('data-busy', 'false');
  expect(await height()).toBeCloseTo(base, 4);
});

test('the visible-time watchdog releases a stalled late mount', async ({ page }) => {
  test.setTimeout(45000);
  let release!: () => void;
  const held = new Promise<void>(r => release = r);
  await page.route('**/scene/manifest.json', async route => { await held; await route.continue(); });
  await page.goto('/?3d&test');
  await expect(page.locator('html')).toHaveAttribute('data-boot', '3d');
  await expect(page.locator('html')).not.toHaveAttribute('data-boot', '3d', { timeout: 17000 });
  await expect(page.locator('#contacts')).toBeVisible();
  release();
  await page.waitForTimeout(1200);
  await expect(page.locator('body')).toHaveAttribute('data-mode', 'page');
  await expect(page.locator('canvas.stage-canvas')).toHaveCount(0);
  await run(page, 'echo late-fallback');
  await expect(page.locator('#term-lines')).toContainText('late-fallback');
});

test('no JavaScript keeps the accessible lite baseline', async ({ browser }) => {
  const context = await browser.newContext({ javaScriptEnabled: false });
  const page = await context.newPage();
  await page.goto('/?3d');
  await expect(page.locator('#term')).toBeVisible();
  await expect(page.locator('#contacts')).toBeVisible();
  await expect(page.locator('html')).not.toHaveAttribute('data-boot', '3d');
  await expect(page.locator('#term-input')).toBeHidden();
  await context.close();
});

test('production CSP remains clean through intro and normal flights', async ({ page }) => {
  const g = await guard(page);
  await page.goto('/?3d&test');
  await expect(page.locator('body')).toHaveAttribute('data-scene', 'ready');
  await page.waitForTimeout(1000);
  await page.locator('#nav [data-landmark="laptop"]').click();
  await page.waitForTimeout(1200);
  g.check();
});

test('blocked first-paint bootstrap preserves the usable lite baseline', async ({ page }) => {
  await page.route('**/?3d&test', async route => {
    const response = await route.fetch();
    const body = (await response.text()).replace(/<script(?![^>]*\bsrc=)[^>]*>[\s\S]*?<\/script>/g, '');
    await route.fulfill({ response, body });
  });
  await page.goto('/?3d&test');
  await page.waitForTimeout(2400);
  await expect(page.locator('html')).not.toHaveAttribute('data-boot', '3d');
  await expect(page.locator('body')).toHaveAttribute('data-mode', 'page');
  await expect(page.locator('#term')).toBeVisible();
  await expect(page.locator('#contacts')).toBeVisible();
  await run(page, 'echo blocked-bootstrap');
  await expect(page.locator('#term-lines')).toContainText('blocked-bootstrap');
});

test('an entry module arriving after fallback cannot take over the lite page', async ({ page }) => {
  test.setTimeout(45000);
  let release!: () => void;
  const held = new Promise<void>(r => release = r);
  await page.route('**/_astro/Base*.js', async route => { await held; await route.continue(); });
  await page.goto('/?3d&test', { waitUntil: 'commit' });
  await expect(page.locator('html')).toHaveAttribute('data-boot', '3d');
  await expect(page.locator('html')).not.toHaveAttribute('data-boot', '3d', { timeout: 17000 });
  await expect(page.locator('#contacts')).toBeVisible();
  release();
  await page.waitForLoadState('load');
  await page.waitForTimeout(2000);
  await expect(page.locator('body')).toHaveAttribute('data-mode', 'page');
  await expect(page.locator('canvas.stage-canvas')).toHaveCount(0);
  await run(page, 'echo late-entry');
  await expect(page.locator('#term-lines')).toContainText('late-entry');
});

for (const reducedMotion of ['no-preference', 'reduce'] as const) test(`settings changed during loading reach every lighting uniform before ${reducedMotion} reveal`, async ({ page }) => {
  await page.emulateMedia({ reducedMotion, colorScheme: 'dark' });
  let release!: () => void;
  const held = new Promise<void>(r => release = r);
  await page.route('**/scene/manifest.json', async route => { await held; await route.continue(); });
  await page.goto('/?3d&test');
  await run(page, 'theme light'); await run(page, 'rgb off');
  release();
  await expect(page.locator('body')).toHaveAttribute('data-scene', 'ready');
  const mixes = await page.evaluate(() => {
    const values: number[] = [];
    (window as any).__scene.scene.traverse((node: any) => {
      const mat = node.material;
      if (mat?.uniforms?.uMix) values.push(mat.uniforms.uMix.value);
    });
    return values;
  });
  const glow = await page.evaluate(() => {
    const values: number[] = [];
    (window as any).__scene.scene.traverse((node: any) => {
      if (/^(ring_glow|kbd_glow|laptop_kbd_glow)/.test(node.name) && node.material?.uniforms?.uIntensity) values.push(node.material.uniforms.uIntensity.value);
    });
    return values;
  });
  expect(glow.length).toBeGreaterThan(0);
  expect(glow.every(v => v === 0)).toBe(true);
  expect(mixes.length).toBeGreaterThan(2);
  expect(mixes.every(v => v === 0)).toBe(true);
});


test('preferences changed during the final GPU wait remain covered until the current atlas renders', async ({ page }) => {
  await page.addInitScript(() => {
    localStorage.setItem('alxnko:booted', '1'); localStorage.setItem('alxnko:theme', 'dark');
    const state = (window as any).__finalFence = { count: 0, release: false };
    const proto = WebGL2RenderingContext.prototype;
    const fence = proto.fenceSync, status = proto.getSyncParameter;
    let held: WebGLSync | null = null;
    proto.fenceSync = function(condition, flags) {
      const sync = fence.call(this, condition, flags);
      if (++state.count === 3) held = sync;
      return sync;
    };
    proto.getSyncParameter = function(sync, parameter) {
      if (sync === held && parameter === this.SYNC_STATUS && !state.release) return this.UNSIGNALED;
      return status.call(this, sync, parameter);
    };
  });
  let release!: () => void;
  const held = new Promise<void>(r => release = r);
  await page.route('**/scene/atlas-day-*.webp', async route => { await held; await route.continue(); });
  await page.goto('/?3d&test');
  await page.waitForFunction(() => (window as any).__finalFence.count === 3);
  await expect(page.locator('body')).toHaveAttribute('data-mode', 'page');
  await run(page, 'theme light'); await run(page, 'rgb off');
  await expect(page.locator('html')).toHaveAttribute('data-theme', 'light');
  await page.evaluate(() => { (window as any).__finalFence.release = true; });
  // The first final fence completes, but the selected day atlas is still unavailable.
  await page.waitForTimeout(250);
  await expect(page.locator('body')).toHaveAttribute('data-mode', 'page');
  await expect(page.locator('body')).toHaveAttribute('data-scene', 'loading');
  release();
  await expect(page.locator('body')).toHaveAttribute('data-scene', 'ready');
  const result = await page.evaluate(() => {
    const mixes: number[] = [], glow: number[] = [];
    (window as any).__scene.scene.traverse((node: any) => {
      if (node.material?.uniforms?.uMix) mixes.push(node.material.uniforms.uMix.value);
      if (/^(ring_glow|kbd_glow|laptop_kbd_glow)/.test(node.name) && node.material?.uniforms?.uIntensity) glow.push(node.material.uniforms.uIntensity.value);
    });
    return { count: (window as any).__finalFence.count, mixes, glow };
  });
  expect(result.count).toBeGreaterThanOrEqual(4);
  expect(result.mixes.length).toBeGreaterThan(2); expect(result.mixes.every(v => v === 0)).toBe(true);
  expect(result.glow.length).toBeGreaterThan(0); expect(result.glow.every(v => v === 0)).toBe(true);
});

for (const failure of ['missing', 'unsignaled'] as const) test(`a ${failure} GPU fence keeps the working lite fallback`, async ({ page }) => {
  await page.addInitScript(failure => {
    const proto = WebGL2RenderingContext.prototype;
    if (failure === 'missing') proto.fenceSync = () => null;
    else {
      const status = proto.getSyncParameter;
      proto.getSyncParameter = function(sync, parameter) {
        return parameter === this.SYNC_STATUS ? this.UNSIGNALED : status.call(this, sync, parameter);
      };
    }
  }, failure);
  await page.goto('/?3d&test');
  await expect(page.locator('html')).not.toHaveAttribute('data-boot', '3d', { timeout: 10000 });
  await expect(page.locator('body')).toHaveAttribute('data-mode', 'page');
  await expect(page.locator('canvas.stage-canvas')).toHaveCount(0);
  await expect(page.locator('#contacts')).toBeVisible();
  await run(page, 'echo gpu-fallback');
  await expect(page.locator('#term-lines')).toContainText('gpu-fallback');
});

for (const reducedMotion of ['no-preference', 'reduce'] as const) test(`first visit opens on the desk, and the cat button meows by keyboard (${reducedMotion})`, async ({ page }) => {
  await page.emulateMedia({ reducedMotion });
  await page.goto('/?3d&test');
  await expect(page.locator('body')).toHaveAttribute('data-scene', 'ready', { timeout: 30_000 });
  await promptReady(page);
  await page.evaluate(() => { (document.activeElement as HTMLElement | null)?.blur(); (window as any).__scene.world().fly('desk'); });
  const cat = page.getByRole('button', { name: 'meow at the cat' });
  await cat.focus();
  await page.keyboard.press('Enter');
  await expect(page.locator('#term-lines')).toContainText(reducedMotion === 'reduce' ? /=-\.\.-=\s+meow/ : /=\^\.\.\^=\s+meow/);
});
