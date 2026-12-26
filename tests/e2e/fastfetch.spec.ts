import { expect, test } from '@playwright/test';
import { promptReady, run } from './helpers';
import { CAT_MARK } from '../../src/content/mark';

// The black boot console is retired (SITE.md: the first frame is the still desk), so the mark is
// checked where the terminal is read: the flat page. Same property: the art never wraps or splits.
for (const [width, height] of [[320, 780], [360, 780], [390, 844], [844, 390]]) {
  for (const cached of [false, true]) {
    test(`autologin mark stays whole ${width}×${height} ${cached ? 'cached' : 'first'} boot`, async ({ page }) => {
      await page.setViewportSize({ width, height });
      if (cached) await page.addInitScript(() => localStorage.setItem('alxnko:booted', '1'));
      await page.goto('/?lite');
      await promptReady(page);
      await page.evaluate(() => document.fonts.ready);
      const geometry = await page.evaluate(() => {
        const rows = [...document.querySelectorAll<HTMLElement>('#term-lines .ln')].filter(el => el.querySelector('[aria-hidden="true"]'));
        return {
          art: [...document.querySelectorAll<HTMLElement>('#term-lines [aria-hidden="true"]')].map(el => el.textContent ?? '').filter(t => /[█▀▄]/.test(t)),
          rows: rows.map(el => el.offsetHeight / parseFloat(getComputedStyle(el).lineHeight)),
          wide: document.documentElement.scrollWidth - innerWidth,
        };
      });
      expect(geometry.art.map(row => row.trimEnd())).toEqual(CAT_MARK);
      for (const lines of geometry.rows) expect(lines).toBeCloseTo(1, 1);
      expect(geometry.wide).toBeLessThanOrEqual(0);
      // Ordinary user output must still wrap.
      await run(page, `echo ${'word '.repeat(50)}`);
      await expect.poll(() => page.locator('#term-lines .ln').last().evaluate(el => (el as HTMLElement).offsetHeight)).toBeGreaterThan(30);
      await run(page, 'catsay hi');
      await expect(page.locator('#term-lines .ln').last().locator('[aria-hidden]')).toBeVisible();
    });
  }
}
