import { describe, expect, it } from 'vitest';
import { assertNoPreloadDeps, slimPreloadHelper } from '../../scripts/preload-guard.mjs';

describe('slim preload helper guard', () => {
  it('accepts chunks with no dependency preload metadata', () => {
    expect(() =>
      assertNoPreloadDeps({
        'entry.js': { type: 'chunk', code: 'const p = __vitePreload(() => import("./lazy.js"), []);' },
        'asset.css': { type: 'asset', source: '__vite__mapDeps' },
      }),
    ).not.toThrow();
  });

  it('fails the build when a chunk needs __vite__mapDeps preloads', () => {
    expect(() =>
      assertNoPreloadDeps({
        'entry.js': { type: 'chunk', code: '__vitePreload(() => import("./scene.js"), __vite__mapDeps([0,1]))' },
      }),
    ).toThrow(/slim __vitePreload cannot handle dependency preloads in entry\.js/);
  });

  it('exposes the guard as a Vite generateBundle hook', () => {
    const plugin = slimPreloadHelper();
    expect(plugin.name).toBe('slim-preload-helper');
    const errors: string[] = [];
    const ctx = { error: (message: string) => errors.push(message) };
    (plugin.generateBundle as (this: unknown, options: unknown, bundle: unknown) => void).call(ctx, {}, {
      'bad.js': { type: 'chunk', code: '__vite__mapDeps([0])' },
    });
    expect(errors.join('\n')).toContain('restore Vite\'s full helper');
  });
});
