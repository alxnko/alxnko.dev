import { expect, test } from '@playwright/test';
import { promptReady, run } from './helpers';
import { CAT_MARK } from '../../src/content/mark';

for (const [width, height] of [[320, 780], [360, 780], [390, 844], [844, 390]]) {
  for (const cached of [false, true]) {
    test(`autologin mark stays whole ${width}×${height} ${cached ? 'cached' : 'first'} boot`, async ({ page }, testInfo) => {
      await page.setViewportSize({ width, height });
      await page.addInitScript((cached) => {
        (window as any).__holdIntro = true;
        if (cached) localStorage.setItem('alxnko:booted', '1');
      }, cached);
      // Keep the initial loading view stable while measuring the production terminal.
      await page.route('**/scene/manifest.json', () => new Promise(() => {}));
      await page.goto('/?3d&test');
      await expect(page.locator('html')).toHaveAttribute('data-console-font', 'ready');
      await promptReady(page);
      await page.evaluate(() => document.fonts.ready);
      const geometry = await page.evaluate(() => {
        const term = document.getElementById('term')!;
        const screen = document.getElementById('term-screen')!;
        const visible = screen.getBoundingClientRect();
        const art = [...document.querySelectorAll<HTMLElement>('#term-lines [aria-hidden="true"]')]
          .filter(el => /[█▀▄]/.test(el.textContent ?? ''));
        const rows = [...document.querySelectorAll<HTMLElement>('#term-lines .ln')].filter(el => el.querySelector('[aria-hidden="true"]'));
        const scale = term.getBoundingClientRect().width / term.clientWidth;
        return {
          font: getComputedStyle(term).fontSize, lineHeight: getComputedStyle(term).lineHeight,
          art: art.map(el => el.textContent), heights: rows.map(el => el.getBoundingClientRect().height / scale),
          rowFonts: rows.map(el => parseFloat(getComputedStyle(el).fontSize)),
          rowLineHeights: rows.map(el => parseFloat(getComputedStyle(el).lineHeight)),
          inputFont: getComputedStyle(document.getElementById('term-input')!).fontSize,
          visible: art.every(el => { const r = el.getBoundingClientRect(); return r.top >= visible.top - 1 && r.bottom <= visible.bottom + 1; }),
          effectiveFont: parseFloat(getComputedStyle(term).fontSize) * scale,
        };
      });
      await testInfo.attach('geometry', { body: JSON.stringify(geometry, null, 2), contentType: 'application/json' });
      await page.screenshot({ path: testInfo.outputPath('initial.png') });
      expect(geometry.font).toBe('24px');
      expect(geometry.lineHeight).toBe('30px');
      expect(geometry.effectiveFont).toBeGreaterThanOrEqual(12 - .01);
      // First wide boot intentionally uses full fastfetch; cached boots use compact.
      const compact = cached || width < 600;
      expect(geometry.heights).toHaveLength(compact ? 12 : 17);
      expect(geometry.art.map(row => row?.trimEnd())).toEqual(CAT_MARK);
      expect(geometry.inputFont).toBe('24px');
      for (let i = 0; i < geometry.heights.length; i++) {
        expect(geometry.heights[i]).toBeCloseTo(geometry.rowLineHeights[i], 1);
        expect(geometry.rowLineHeights[i]).toBeCloseTo(geometry.rowFonts[i] * 1.25, 1);
      }
      expect(new Set(geometry.rowFonts).size).toBe(1);
      expect(geometry.visible).toBe(true);
      // CI's default sans is wider than most: the page must not scroll sideways with it either
      expect(await page.evaluate(() => {
        document.documentElement.style.setProperty('--font-sans', "'DejaVu Sans', Verdana, sans-serif");
        return document.documentElement.scrollWidth - innerWidth;
      })).toBeLessThanOrEqual(0);
      // Ordinary user output must still wrap.
      await run(page, `echo ${'word '.repeat(50)}`);
      await expect.poll(() => page.locator('#term-lines .ln').last().evaluate(el => (el as HTMLElement).offsetHeight)).toBeGreaterThan(30);
      await expect(page.locator('#term-lines .ln').last()).toHaveCSS('font-size', '24px');
      await run(page, 'catsay hi');
      await expect(page.locator('#term-lines .ln').last().locator('[aria-hidden]')).toBeVisible();
      await expect(page.locator('#term-lines .ln').last()).toHaveCSS('font-size', '24px');
    });
  }
}
