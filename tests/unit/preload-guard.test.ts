import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { build } from 'vite';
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

  it('exposes the guard as a post-order Vite generateBundle hook', () => {
    const plugin = slimPreloadHelper();
    expect(plugin.name).toBe('slim-preload-helper');
    const hook = plugin.generateBundle as {
      order: string;
      handler(this: unknown, options: unknown, bundle: unknown): void;
    };
    expect(hook.order).toBe('post');
    const errors: string[] = [];
    const ctx = { error: (message: string) => errors.push(message) };
    hook.handler.call(ctx, {}, {
      'bad.js': { type: 'chunk', code: '__vite__mapDeps([0])' },
    });
    expect(errors.join('\n')).toContain('restore Vite\'s full helper');
  });

  it('fails a real Vite build when a dynamic import has dependency preloads (CSS)', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'preload-guard-'));
    try {
      mkdirSync(join(dir, 'src'), { recursive: true });
      writeFileSync(
        join(dir, 'index.html'),
        '<!doctype html><script type="module" src="/src/entry.js"></script>\n',
      );
      writeFileSync(join(dir, 'src/lazy.css'), 'body { color: red; }\n');
      writeFileSync(join(dir, 'src/lazy.js'), 'import "./lazy.css"; export const lazy = 1;\n');
      writeFileSync(join(dir, 'src/entry.js'), 'window.load = () => import("./lazy.js");\n');
      await expect(
        build({
          root: dir,
          configFile: false,
          logLevel: 'silent',
          plugins: [slimPreloadHelper()],
          build: { outDir: join(dir, 'dist'), emptyOutDir: true },
        }),
      ).rejects.toThrow(/slim __vitePreload cannot handle dependency preloads/);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
