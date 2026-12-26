import { readFileSync } from 'node:fs';
import { expect, it } from 'vitest';

it('preview-shots only calls hooks the scene still exposes under ?test', () => {
  const hook = readFileSync('src/scene/index.ts', 'utf8').match(/\(window as any\)\.__scene = \{(.*)\};/)![1];
  const used = [...readFileSync('scripts/preview-shots.mjs', 'utf8').matchAll(/__scene\??\.(\w+)/g)].map((m) => m[1]);
  expect(used.length).toBeGreaterThan(0);
  for (const name of new Set(used)) expect(hook, name).toMatch(new RegExp(`\\b${name}\\b`));
});
