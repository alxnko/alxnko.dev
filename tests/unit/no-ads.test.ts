import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';

// AdSense was declined (owner, 2026-11-26) and removed. The site shows no ads; guard against it creeping back in
// (the privacy copy says so on the sibling sites too).
const root = (p: string) => new URL(`../../${p}`, import.meta.url);

describe('no advertising', () => {
  it('ships no ads.txt', () => {
    expect(existsSync(root('public/ads.txt'))).toBe(false);
  });
  it('the layout has no AdSense meta tag or ad script', () => {
    const base = readFileSync(root('src/layouts/Base.astro'), 'utf8');
    expect(base).not.toMatch(/adsbygoogle|googlesyndication|google-adsense-account|pub-6264955766359992/);
  });
  // Meowsenger promo removed (owner, 2026-12-24). public/_redirects keeps the /chat shortlink.
  it('no source carries the meowsenger promo', () => {
    const hits = readdirSync(root('src'), { recursive: true, withFileTypes: true })
      .filter((f) => f.isFile() && /meowsenger|data-promo/i.test(readFileSync(`${f.parentPath}/${f.name}`, 'utf8')))
      .map((f) => f.name);
    expect(hits).toEqual([]);
  });
});
