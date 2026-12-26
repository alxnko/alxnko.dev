// Enforces spec §7.4 byte budgets on the built site (gzip level 9, like the CDN).
import { readFileSync, readdirSync, existsSync, statSync } from 'node:fs';
import { join, dirname, resolve } from 'node:path';
import { gzipSync } from 'node:zlib';

const DIST = resolve(import.meta.dir, '../dist');
const gz = (p: string) => gzipSync(readFileSync(p), { level: 9 }).length;
const kb = (n: number) => (n / 1024).toFixed(1) + ' KB';

const html = readFileSync(join(DIST, 'index.html'), 'utf8');
const attr = (re: RegExp) => [...html.matchAll(re)].map((m) => m[1]);
const entryJs = attr(/<script[^>]+type="module"[^>]+src="([^"]+)"/g);
const css = attr(/<link[^>]+rel="stylesheet"[^>]+href="([^"]+)"/g);
const inlineJs = [...html.matchAll(/<script(?![^>]*\bsrc=)[^>]*>([\s\S]*?)<\/script>/g)].map((m) => m[1]).join('');
const inlineCss = [...html.matchAll(/<style[^>]*>([\s\S]*?)<\/style>/g)].map((m) => m[1]).join('');

/** Static import graph (dynamic import() is excluded: that's the lazy scene). */
function staticClosure(files: string[]): Set<string> {
  const seen = new Set<string>();
  const stack = files.map((f) => join(DIST, f));
  while (stack.length) {
    const f = stack.pop()!;
    if (seen.has(f) || !existsSync(f)) continue;
    seen.add(f);
    const src = readFileSync(f, 'utf8');
    for (const m of src.matchAll(/(?:import|export)\s*(?:[\w$*{}\s,]+?\s*from\s*)?["'](\.{1,2}\/[^"']+\.js)["']/g)) {
      stack.push(resolve(dirname(f), m[1]));
    }
  }
  return seen;
}

const initial = staticClosure(entryJs);
const initialJs = [...initial].reduce((n, f) => n + gz(f), 0) + gzipSync(inlineJs).length;
const cssBytes = css.reduce((n, f) => n + gz(join(DIST, f)), 0) + gzipSync(inlineCss).length;
const astroDir = join(DIST, '_astro');
const allJs = readdirSync(astroDir).filter((f) => f.endsWith('.js')).map((f) => join(astroDir, f));
// the lazy chunks: the 3D desk (scene.*.js and what only it imports), and the rest: the long
// terminal text loaded on first use (R75, R86)
const lazy = allJs.filter((f) => !initial.has(f));
const scene3d = new Set([...staticClosure(lazy.filter((f) => /\/scene\.[^/]+\.js$/.test(f)).map((f) => f.slice(DIST.length + 1)))].filter((f) => !initial.has(f)));
if (!scene3d.size) throw new Error('no scene.*.js chunk found');
const lazyJs = [...scene3d].reduce((n, f) => n + gz(f), 0);
const textJs = lazy.filter((f) => !scene3d.has(f)).reduce((n, f) => n + gz(f), 0);
const fonts = readdirSync(astroDir).filter((f) => f.endsWith('.woff2')).reduce((n, f) => n + statSync(join(astroDir, f)).size, 0);

const sceneDir = join(DIST, 'scene');
const sceneFiles = existsSync(sceneDir) ? readdirSync(sceneDir) : [];
const size = (re: RegExp) => Math.max(0, ...sceneFiles.filter((f) => re.test(f)).map((f) => statSync(join(sceneDir, f)).size));

const checks: [string, number, number][] = [
  // 30 KB -> 30.25 KB (owner-approved, perf/conditional-preload): the gate script now injects the glb/atlas
  // preloads only when it decides 3D is on, so saveData / <4 cores / ?lite visitors skip ~244 KB.
  // Initial JS went 30711 B -> 30955 B gz (+244 B); headroom 21 B.
  ['initial JS (gz)', initialJs, 30.25 * 1024],
  ['CSS (gz)', cssBytes, 10 * 1024],
  ['fonts (woff2 total)', fonts, 60 * 1024],
  ['lazy 3D JS (gz)', lazyJs, 170 * 1024],
  ['lazy text JS (gz)', textJs, 6 * 1024],
  // Owner 2026-12-27: the full smooth redesign may spend more on the 3D path (was 250 / 120 / 450 KiB).
  ['desk.glb', size(/^desk\..*\.glb$/), 700 * 1024],
  ['atlas 1024 (max)', size(/^atlas-.*-1024\..*\.webp$/), 400 * 1024],
  ['atlas 2048 (max)', size(/^atlas-.*-2048\..*\.webp$/), 1200 * 1024],
  ['poster 800 avif (max)', size(/^poster-.*-800\..*\.avif$/), 45 * 1024],
  ['poster 1600 avif (max)', size(/^poster-.*-1600\..*\.avif$/), 90 * 1024],
  // Social/crawler-facing lossless PNG only (never loaded by the page). Poster master dither
  // raised it 526,104 -> 681,114 B (665.2 KiB); 700 KiB caps against future drift.
  ['og.png', statSync(join(DIST, 'og.png')).size, 700 * 1024],
];

let fail = false;
for (const [name, val, max] of checks) {
  const ok = val <= max;
  if (!ok) fail = true;
  console.log(`${ok ? 'ok  ' : 'FAIL'} ${name.padEnd(24)} ${kb(val).padStart(10)}  (budget ${kb(max)})`);
}
if (fail) process.exit(1);
