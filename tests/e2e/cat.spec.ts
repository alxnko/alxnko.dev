// Cat visibility regression: diagnostic solid colours isolate geometry/transform/occlusion
// from the baked atlas and tint, so a missing head cannot hide behind theme or RGB changes.
import { expect, test, type Page } from '@playwright/test';
import { guard } from './helpers';
import { catPixels, expectCatValid, headInView, installCatDiagnostics, landed } from './cat-helpers';

const qAngle = (a: number[], b: number[]) =>
  2 * Math.acos(Math.min(1, Math.abs(a[0] * b[0] + a[1] * b[1] + a[2] * b[2] + a[3] * b[3])));

async function openCat(page: Page) {
  await page.goto('/?3d&test');
  await expect(page.locator('body')).toHaveAttribute('data-mode', 'scene', { timeout: 30_000 });
  await page.waitForTimeout(800);
}

test.describe('cat visibility regression', () => {
  test.setTimeout(90_000);

  test('head, body and tail stay visible across states, themes and RGB', async ({ page }) => {
    const g = await guard(page);
    await openCat(page);
    await expectCatValid(page);
    await installCatDiagnostics(page);

    const rest = await catPixels(page);
    expect(rest.body, 'body at rest').toBeGreaterThan(50);
    expect(rest.head, 'head at rest').toBeGreaterThan(10);
    expect(rest.tail, 'tail at rest').toBeGreaterThan(5);

    // idle -> notice -> watch (activity)
    await page.evaluate(() => (window as any).__scene.world().activity());
    await page.waitForTimeout(150);
    expect((await catPixels(page)).head, 'notice').toBeGreaterThan(0);
    await expectCatValid(page);
    await page.waitForTimeout(650);
    expect((await catPixels(page)).head, 'watch').toBeGreaterThan(0);
    await expectCatValid(page);

    // meow tilt at its peak
    await page.evaluate(() => (window as any).__scene.world().meow());
    await page.waitForTimeout(420);
    const meow = await catPixels(page);
    expect(meow.head, 'meow tilt').toBeGreaterThan(0);
    expect(meow.body, 'body during meow').toBeGreaterThan(0);
    await expectCatValid(page);

    // stare at the camera
    await page.evaluate(() => (window as any).__scene.world().stare());
    await page.waitForTimeout(850);
    expect((await catPixels(page)).head, 'stare').toBeGreaterThan(0);
    await expectCatValid(page);

    // day / night
    for (const theme of ['dark', 'light'] as const) {
      await page.evaluate(async (t) => { await (window as any).__scene.world().setTheme(t); }, theme);
      await page.waitForTimeout(700);
      expect((await catPixels(page)).head, `theme ${theme}`).toBeGreaterThan(0);
      await expectCatValid(page);
    }

    // RGB on / off: shared tint changes, geometry still renders all parts
    await page.evaluate(() => (window as any).__scene.world().setRgb('purple', 'purple'));
    await page.waitForTimeout(350);
    const on = await expectCatValid(page);
    await page.evaluate(() => (window as any).__scene.world().setRgb('off', 'purple'));
    await page.waitForTimeout(350);
    const off = await expectCatValid(page);
    expect(off.tint).not.toEqual(on.tint);
    expect((await catPixels(page)).head, 'rgb off').toBeGreaterThan(0);
    await page.evaluate(() => (window as any).__scene.world().setRgb('green', 'green'));
    await page.waitForTimeout(350);
    expect((await catPixels(page)).head, 'rgb on again').toBeGreaterThan(0);
    await expectCatValid(page);
    g.check();
  });

  test('rapid pointer, clicks and meow keep the head attached', async ({ page, isMobile }) => {
    test.skip(isMobile, 'mouse pointer stress; touch is covered by the state and orbit checks');
    const g = await guard(page);
    await openCat(page);
    await installCatDiagnostics(page);
    for (let i = 0; i < 24; i++) {
      await page.mouse.move(80 + (i % 2) * 300, 380 + (i % 3) * 40);
      await page.evaluate((i) => {
        const w = (window as any).__scene.world();
        w.meow();
        if (i % 4 === 0) w.stare(); else w.activity();
      }, i);
      if (i % 6 === 0) await page.mouse.click(160, 430);
      await page.waitForTimeout(35);
    }
    await page.waitForTimeout(320);
    const p = await catPixels(page);
    expect(p.head, 'head after rapid input').toBeGreaterThan(0);
    expect(p.body, 'body after rapid input').toBeGreaterThan(0);
    await expectCatValid(page);
    g.check();
  });

  test('background tab restore with clock skew keeps a valid visible head', async ({ page }) => {
    const g = await guard(page);
    await openCat(page);
    await installCatDiagnostics(page);
    expect((await catPixels(page)).head).toBeGreaterThan(0);

    await page.evaluate(() => {
      Object.defineProperty(document, 'visibilityState', { configurable: true, get: () => 'hidden' });
      document.dispatchEvent(new Event('visibilitychange'));
    });
    await page.waitForTimeout(400);
    await page.evaluate(() => {
      Object.defineProperty(document, 'visibilityState', { configurable: true, get: () => 'visible' });
      const now = performance.now.bind(performance);
      // Simulate the tab-restore race where onVis reads a clock ahead of the next rAF timestamp.
      (performance as any).now = () => now() + 750;
      document.dispatchEvent(new Event('visibilitychange'));
      (performance as any).now = now;
    });
    await page.waitForTimeout(300);
    const p = await catPixels(page);
    expect(p.head, 'head after tab restore').toBeGreaterThan(0);
    expect(p.body, 'body after tab restore').toBeGreaterThan(0);
    await expectCatValid(page);
    await page.mouse.move(700, 420);
    await page.evaluate(() => (window as any).__scene.world().activity());
    await page.waitForTimeout(500);
    expect((await catPixels(page)).head, 'head after restore activity').toBeGreaterThan(0);
    await expectCatValid(page);
    g.check();
  });

  test('invalid cat transforms recover to the authored resting pose', async ({ page }) => {
    const g = await guard(page);
    await openCat(page);
    await installCatDiagnostics(page);
    expect((await catPixels(page)).head).toBeGreaterThan(0);
    await page.evaluate(() => {
      const s = (window as any).__scene;
      for (const n of ['cat_body', 'cat_head', 'cat_tail']) {
        const o = s.scene.getObjectByName(n);
        o.position.x = NaN;
        o.quaternion.set(NaN, 0, 0, 1);
        o.scale.y = NaN;
      }
      s.invalidate();
    });
    await page.waitForTimeout(350);
    await expectCatValid(page);
    const p = await catPixels(page);
    expect(p.head, 'recovered head').toBeGreaterThan(0);
    expect(p.body, 'recovered body').toBeGreaterThan(0);
    expect(p.tail, 'recovered tail').toBeGreaterThan(0);
    g.check();
  });

  test('reduced motion keeps the authored pose and visible head', async ({ page }) => {
    await page.emulateMedia({ reducedMotion: 'reduce' });
    const g = await guard(page);
    await openCat(page);
    await installCatDiagnostics(page);
    const before = await expectCatValid(page);
    expect((await catPixels(page)).head, 'reduced-motion rest').toBeGreaterThan(0);
    await page.evaluate(() => {
      const w = (window as any).__scene.world();
      w.activity(); w.meow(); w.stare();
    });
    await page.waitForTimeout(450);
    const after = await expectCatValid(page);
    expect((await catPixels(page)).head, 'reduced-motion after activity').toBeGreaterThan(0);
    expect(qAngle(before.cat_head.quat, after.cat_head.quat)).toBeLessThan(1e-3);
    g.check();
  });

  test('head stays visible across cameras, orbits and zoom', async ({ page }) => {
    const g = await guard(page);
    await openCat(page);
    await installCatDiagnostics(page);
    for (const l of ['wide', 'desk'] as const) {
      await page.evaluate((l) => (window as any).__scene.world().fly(l), l);
      await landed(page, l);
      await page.waitForTimeout(300);
      const p = await catPixels(page);
      expect(p.head, `head at ${l}`).toBeGreaterThan(0);
      expect(p.body, `body at ${l}`).toBeGreaterThan(0);
      await expectCatValid(page);
    }
    for (const l of ['laptop', 'monitor'] as const) {
      await page.evaluate((l) => (window as any).__scene.world().fly(l), l);
      await landed(page, l);
      await catPixels(page);
      await expectCatValid(page);
    }
    await page.evaluate(() => (window as any).__scene.world().fly('desk'));
    await landed(page, 'desk');
    await page.waitForTimeout(300);

    const views = [
      [-0.96, 0, 1], [0.96, 0, 1], [0, 0.52, 1], [0, -0.61, 1],
      [0, 0, 0.35], [0, 0, 1.9], [0.96, 0.52, 0.35], [-0.96, -0.61, 0.35],
    ];
    for (const [yaw, pitch, dolly] of views) {
      await page.evaluate(({ yaw, pitch, dolly }) => {
        const s = (window as any).__scene;
        s.world().setFreeLook(false);
        s.orbit.yaw.snap(yaw); s.orbit.pitch.snap(pitch); s.orbit.dolly.snap(dolly);
        s.invalidate();
      }, { yaw, pitch, dolly });
      await page.waitForTimeout(220);
      const p = await catPixels(page);
      if (headInView(p)) expect(p.head, `orbit ${yaw},${pitch},${dolly}`).toBeGreaterThan(0);
      await expectCatValid(page);
    }

    // wheel zoom toward the cat keeps the head on screen and attached
    await page.evaluate(() => {
      const s = (window as any).__scene;
      s.orbit.yaw.snap(0); s.orbit.pitch.snap(0); s.orbit.dolly.snap(1);
      s.invalidate();
    });
    await page.waitForTimeout(220);
    const catPoint = await page.evaluate(() => {
      const s = (window as any).__scene;
      const V = s.camera.position.constructor;
      const mesh = s.scene.getObjectByName('cat_head__geo');
      const bb = mesh.geometry.boundingBox;
      const c = new V((bb.min.x + bb.max.x) / 2, (bb.min.y + bb.max.y) / 2, (bb.min.z + bb.max.z) / 2)
        .applyMatrix4(mesh.matrixWorld).project(s.camera);
      const r = s.renderer.domElement.getBoundingClientRect();
      return { x: r.left + (c.x + 1) * r.width / 2, y: r.top + (1 - c.y) * r.height / 2 };
    });
    await page.mouse.move(catPoint.x, catPoint.y);
    await page.mouse.wheel(0, -260);
    await page.waitForTimeout(450);
    const zoomed = await catPixels(page);
    expect(zoomed.head, 'head after zoom').toBeGreaterThan(0);
    await expectCatValid(page);
    g.check();
  });

  test('WebGL context loss falls back and re-entering restores a visible head', async ({ page }) => {
    const g = await guard(page);
    await openCat(page);
    await installCatDiagnostics(page);
    expect((await catPixels(page)).head).toBeGreaterThan(0);
    await page.evaluate(() => {
      (window as any).__scene.renderer.getContext().getExtension('WEBGL_lose_context')!.loseContext();
    });
    await expect(page.locator('body')).toHaveAttribute('data-mode', 'page', { timeout: 5000 });
    await expect(page.locator('#enter3d')).toBeVisible();
    await page.locator('#enter3d').click();
    await expect(page.locator('body')).toHaveAttribute('data-mode', 'scene', { timeout: 30_000 });
    await page.waitForTimeout(900);
    await installCatDiagnostics(page);
    const p = await catPixels(page);
    expect(p.head, 'head after context retry').toBeGreaterThan(0);
    expect(p.body, 'body after context retry').toBeGreaterThan(0);
    await expectCatValid(page);
    g.check();
  });
});
