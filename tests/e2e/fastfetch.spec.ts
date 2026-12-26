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
      // CI's default sans is wider than most: the page must not scroll sideways with it either
      expect(await page.evaluate(() => {
        document.documentElement.style.setProperty('--font-sans', "'DejaVu Sans', Verdana, sans-serif");
        return document.documentElement.scrollWidth - innerWidth;
      })).toBeLessThanOrEqual(0);
      // Ordinary user output must still wrap.
      await run(page, `echo ${'word '.repeat(50)}`);
      await expect.poll(() => page.locator('#term-lines .ln').last().evaluate(el => (el as HTMLElement).offsetHeight)).toBeGreaterThan(30);
      await run(page, 'catsay hi');
      await expect(page.locator('#term-lines .ln').last().locator('[aria-hidden]')).toBeVisible();
    });
  }
}

// The terminal is read at the laptop view in 3D and on the flat page: never under 12px on screen,
// after a fastfetch too. Its art+facts rows are sized to keep the mark whole (test above) and are
// not measured here.
for (const width of [320, 390, 768, 960, 1024, 1440]) {
  for (const query of ['lite', '3d&test']) {
    test(`terminal text is at least 12px ${width} wide, ${query}`, async ({ page }) => {
      await page.setViewportSize({ width, height: width < 960 ? 780 : 900 });
      await page.addInitScript(() => localStorage.setItem('alxnko:booted', '1'));
      await page.goto(`/?${query}`);
      if (query !== 'lite') {
        await expect(page.locator('body')).toHaveAttribute('data-scene', 'ready', { timeout: 30_000 });
        await page.locator('#sig-terminal').click();
        await expect.poll(() => page.evaluate(() => { const s = (window as any).__scene; return s.dest() === 'laptop' && s.flight.value === 1; }), { timeout: 15_000 }).toBe(true);
      }
      await promptReady(page);
      await run(page, 'fastfetch');
      await promptReady(page);
      await page.waitForTimeout(500);
      const smallest = await page.evaluate(() => {
        const term = document.getElementById('term')!;
        const scale = term.getBoundingClientRect().width / term.offsetWidth;
        const sizes = [...document.querySelectorAll<HTMLElement>('#term, #term-lines .ln:not(:has(> [aria-hidden] + *)), #term-input')].map(el => parseFloat(getComputedStyle(el).fontSize) * scale);
        return Math.min(...sizes);
      });
      expect(smallest).toBeGreaterThanOrEqual(12 - .01);
    });
  }
}
