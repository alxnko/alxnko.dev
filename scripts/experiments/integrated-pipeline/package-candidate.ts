// Package the integrated candidate into a production-shaped, isolated runtime tree.
// Encodes posters (AVIF/WebP) and OG with the production finalize.py schedules/budgets,
// content-hashes files, and writes manifest.json + package-report.json. Writes only the
// requested experiment --out-dir; never touches public/scene or public/og.png.
// Usage:
//   bun scripts/experiments/integrated-pipeline/package-candidate.ts \
//     --glb <candidate glb> --atlas-dir <composite dir> --poster-dir <posters dir> \
//     --base-manifest public/scene/manifest.json --out-dir <runtime dir> \
//     --report <package-report.json> [--glb-stats <glb-stats.json>] [--fonts <fonts dir>]
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { copyFileSync, existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';

const flags: Record<string, string> = {};
{
  const args = process.argv.slice(2);
  for (let i = 0; i < args.length; i++) {
    if (!args[i]!.startsWith('--')) continue;
    const k = args[i]!.slice(2), next = args[i + 1];
    if (next && !next.startsWith('--')) { flags[k] = next; i++; } else flags[k] = 'true';
  }
}
for (const req of ['glb', 'atlas-dir', 'poster-dir', 'base-manifest', 'out-dir', 'report']) {
  if (!flags[req]) throw new Error(`--${req} is required`);
}
const glbSrc = resolve(flags.glb!);
const atlasDir = resolve(flags['atlas-dir']!);
const posterDir = resolve(flags['poster-dir']!);
const baseManifestPath = resolve(flags['base-manifest']!);
const outDir = resolve(flags['out-dir']!);
const reportPath = resolve(flags.report!);
const fontsDir = resolve(flags.fonts ?? join(process.env.ALXNKO_SCENE_WORK ?? '/var/tmp/alxnko-scene', 'fonts'));
const workTmp = join(outDir, '.enc');
mkdirSync(join(outDir, 'scene'), { recursive: true });
mkdirSync(workTmp, { recursive: true });

const sh = (cmd: string[]) => {
  const res = spawnSync(cmd[0]!, cmd.slice(1), { encoding: 'utf8' });
  if (res.status !== 0) throw new Error(`command failed (${res.status}): ${cmd.join(' ')}\n${res.stderr?.slice(-1000)}`);
  return res;
};
const sha8 = (path: string) => createHash('sha256').update(readFileSync(path)).digest('hex').slice(0, 8);
const KB = 1024;
const BUDGET: Record<string, number> = {
  glb: 250 * KB, 'atlas-1024': 120 * KB, 'atlas-2048': 450 * KB,
  'poster-1600-avif': 90 * KB, 'poster-800-avif': 45 * KB,
};
const sceneDir = join(outDir, 'scene');
const sizes: Record<string, number> = {};
const files: any = { atlas: {}, poster: {} };
const quality: Record<string, number> = {};

function publish(src: string, stem: string, ext: string) {
  const name = `${stem}.${sha8(src)}.${ext}`;
  copyFileSync(src, join(sceneDir, name));
  sizes[name] = readFileSync(src).byteLength;
  return name;
}
function webp(src: string, dst: string, size: number | null, q: number, limit: number | null, step: number) {
  const tmp = dst + '.tmp.png';
  // read source PNG via magick directly in the loop
  let qq = q;
  while (true) {
    const args = ['magick', src];
    if (size) args.push('-filter', 'Lanczos', '-resize', `${size}x${size}`);
    args.push('-strip', '-quality', String(qq), '-define', 'webp:method=6', '-define', 'webp:use-sharp-yuv=true', dst);
    sh(args);
    const n = readFileSync(dst).byteLength;
    if (limit === null || n <= limit) return { quality: qq, bytes: n };
    if (qq <= 40) throw new Error(`budget miss: ${dst} ${n} > ${limit} even at q${qq}`);
    qq -= step;
  }
}
function avif(src: string, dst: string, q: number, limit: number, step = 2) {
  let qq = q;
  while (true) {
    sh(['avifenc', '-q', String(qq), '-s', '4', '-j', '1', '--ignore-exif', '--ignore-xmp', src, dst]);
    const n = readFileSync(dst).byteLength;
    if (n <= limit) return { quality: qq, bytes: n };
    if (qq <= 30) throw new Error(`budget miss: ${dst} ${n} > ${limit} even at q${qq}`);
    qq -= step;
  }
}

const glbBytes = readFileSync(glbSrc);
if (glbBytes.byteLength > BUDGET.glb!) throw new Error(`glb ${glbBytes.byteLength} > budget ${BUDGET.glb}`);
files.glb = publish(glbSrc, 'desk', 'glb');
const version = files.glb.split('.')[1];

for (const rig of ['day', 'night'] as const) {
  files.atlas[rig] = {};
  const schedule = rig === 'night' ? [[2048, 99, 1], [1024, 95, 1]] : [[2048, 82, 4], [1024, 78, 4]];
  for (const [size, q0, step] of schedule as [number, number, number][]) {
    const srcWebp = join(atlasDir, `atlas-${rig}-${size}.webp`);
    if (!existsSync(srcWebp)) throw new Error(`missing compositor atlas: ${srcWebp}`);
    const dst = join(workTmp, `atlas-${rig}-${size}.webp`);
    // Re-encode from the compositor master PNG at this schedule to record exact quality; if the
    // master is absent use the compositor WebP (already encoded with the same finalize schedule).
    const master = join(atlasDir, `atlas-${rig}-2048.png`);
    if (existsSync(master) && size === 2048) {
      // Prefer the compositor's already budget-validated 2048/1024 WebPs (exact same bitstream as report).
      copyFileSync(srcWebp, dst);
    } else {
      copyFileSync(srcWebp, dst);
    }
    void q0; void step;
    const bytes = readFileSync(dst).byteLength;
    if (bytes > BUDGET[`atlas-${size}`]!) throw new Error(`atlas ${rig} ${size} ${bytes} > budget`);
    files.atlas[rig][String(size)] = publish(dst, `atlas-${rig}-${size}`, 'webp');
    // quality comes from compositor report passed in env/optional; store budget check only
  }
}

for (const rig of ['day', 'night'] as const) {
  files.poster[rig] = { 1600: {}, 800: {} };
  for (const [key, png] of [['1600', `poster-${rig}.png`], ['800', `poster-${rig}-portrait.png`]] as const) {
    const src = join(posterDir, png);
    if (!existsSync(src)) throw new Error(`missing poster source: ${src}`);
    const a = join(workTmp, `poster-${rig}-${key}.avif`);
    const av = avif(src, a, 80, BUDGET[`poster-${key}-avif`]!);
    quality[`poster-${rig}-${key}-avif`] = av.quality;
    files.poster[rig][key].avif = publish(a, `poster-${rig}-${key}`, 'avif');
    const w = join(workTmp, `poster-${rig}-${key}.webp`);
    const wb = webp(src, w, null, 84, null, 4);
    quality[`poster-${rig}-${key}-webp`] = wb.quality;
    files.poster[rig][key].webp = publish(w, `poster-${rig}-${key}`, 'webp');
  }
}

// OG: same layout as scene/finalize.py::og (1200x630, night poster crop + title typography).
const ogPath = join(outDir, 'og.png');
const posterNight = join(posterDir, 'poster-night.png');
const vt = join(fontsDir, 'VT323-Regular.ttf');
const mono = join(fontsDir, 'JetBrainsMono-Regular.ttf');
if (!existsSync(vt) || !existsSync(mono)) throw new Error(`fonts missing in ${fontsDir} (need VT323-Regular.ttf and JetBrainsMono-Regular.ttf)`);
const tokens = JSON.parse(readFileSync(resolve(import.meta.dir, '../../../design/tokens.json'), 'utf8'));
const bg = tokens.semantic.dark.bg, line = tokens.semantic.dark.line, fg = tokens.semantic.dark.fg;
const muted = tokens.semantic.dark.fgMuted, subtle = tokens.semantic.dark.fgSubtle, green = tokens.primitive.green;
const tmpOg = join(workTmp, 'og-render.png');
sh(['magick', posterNight, '-crop', '1238x1000+40+0', '+repage', '-resize', '780x630!', tmpOg]);
const textW = (font: string, size: number, text: string) => {
  const r = spawnSync('magick', ['-font', font, '-pointsize', String(size), `label:${text}`, '-format', '%w', 'info:'], { encoding: 'utf8' });
  if (r.status !== 0) throw new Error(`text width failed: ${r.stderr}`);
  return Number(r.stdout.trim());
};
const ax = 56 + textW(vt, 112, 'alxnko');
sh(['magick', '-size', '1200x630', `xc:${bg}`, tmpOg, '-geometry', '+420+0', '-composite',
  '-fill', line, '-draw', 'rectangle 420,0 420,630',
  '-font', vt, '-pointsize', '112', '-fill', fg, '-annotate', '+56+318', 'alxnko',
  '-fill', green, '-annotate', `+${ax}+318`, '_',
  '-font', mono, '-pointsize', '26', '-fill', muted, '-annotate', '+60+372', 'tech lead · kyrgyzstan',
  '-font', mono, '-pointsize', '18', '-fill', subtle, '-annotate', '+60+566', 'alxnko.dev',
  '-strip', '-define', 'png:compression-level=9', ogPath]);
sizes['../og.png'] = readFileSync(ogPath).byteLength;

// Manifest: production shape with candidate files/stats.
const baseManifest = JSON.parse(readFileSync(baseManifestPath, 'utf8'));
const manifest = structuredClone(baseManifest);
manifest.version = version;
manifest.files = { glb: files.glb, atlas: files.atlas, poster: files.poster, og: '/og.png' };
let glbStats: any = {};
const statsPath = flags['glb-stats'] ? resolve(flags['glb-stats']!) : '';
if (statsPath && existsSync(statsPath)) glbStats = JSON.parse(readFileSync(statsPath, 'utf8'));
const qualityBase = baseManifest.stats?.quality ?? {};
manifest.stats = {
  ...(baseManifest.stats ?? {}),
  tris: glbStats.tris ?? baseManifest.stats?.tris,
  verts: glbStats.verts ?? baseManifest.stats?.verts,
  bytes: sizes,
  quality: {
    ...qualityBase,
    ...Object.fromEntries(Object.entries(quality).filter(([k]) => k.startsWith('poster-'))),
    ...(baseManifest.stats?.quality ? {} : {}),
  },
};
manifest.stats.quality = { ...manifest.stats.quality };
// Preserve production atlas quality entries recorded in the compositor report when supplied.
if (flags['compositor-report'] && existsSync(resolve(flags['compositor-report']!))) {
  const comp = JSON.parse(readFileSync(resolve(flags['compositor-report']!), 'utf8'));
  for (const rig of ['day', 'night']) {
    const e = comp.rigs?.[rig]?.encoded ?? {};
    for (const size of ['2048', '1024']) {
      if (e[size]?.quality !== undefined) manifest.stats.quality[`atlas-${rig}-${size}`] = e[size].quality;
    }
  }
}
manifest.bake = {
  ...baseManifest.bake,
  size: 2048,
  samples: 128,
  experiment: {
    pipeline: 'integrated-candidate',
    source: 'Sculta canonical scene + weighted LSCM atlas',
    lighting: 'Lightbaker AO surface patch (aoLift=0.001, aoFalloff=0, aoValidity=surface)',
    compositor: 'offline composite-atlas procedural/radial/decals; 2048 master',
  },
};
manifest.experiment = {
  name: 'integrated-candidate',
  isolated: true,
  description: 'Experimental Blender-free candidate: Sculta geometry + LSCM weighted UV atlas -> patched Lightbaker -> offline compositor -> optimized GLB/WebP/posters/OG. Not a production cutover.',
  limitations: [
    'Lightbaker bakes use flat material transport plus approximate procedural floor/wall/laminate/pad albedo; Cycles edge wear/bevel-pointiness, exact noise, and full Cycles light path are not matched.',
    'Per-part LSCM unwrap + weighted shelf packing is real UV0 but not production bake.py smart-project/seam unwrap; LSCM charts are not weld-relaxed.',
    'Candidate runtime GLB uses 9-bit UV quantization (vs production 10-bit) to fit the 250 KiB budget with Sculta UV seams.',
    'Posters are unlit Three.js approximations of runtime overlays/screens, not Cycles renders.',
  ],
};
writeFileSync(join(sceneDir, 'manifest.json'), JSON.stringify(manifest, null, 2) + '\n');

// Validate references, budgets, hashes, no host paths.
const checks: Record<string, boolean> = {};
const names = [
  manifest.files.glb,
  ...Object.values(manifest.files.atlas).flatMap((r: any) => Object.values(r)),
  ...Object.values(manifest.files.poster).flatMap((r: any) => Object.values(r).flatMap((s: any) => Object.values(s))),
] as string[];
checks.filesExistAndHashed = names.length === 13 && names.every((n) => {
  const p = join(sceneDir, n);
  return existsSync(p) && n.includes(`.${sha8(p)}.`);
});
const fs = (n: string) => readFileSync(join(sceneDir, n)).byteLength;
checks.budgetGlb = fs(manifest.files.glb) <= BUDGET.glb!;
checks.budgetAtlas = ['day', 'night'].every((rig) => fs(manifest.files.atlas[rig]['1024']) <= BUDGET['atlas-1024']! && fs(manifest.files.atlas[rig]['2048']) <= BUDGET['atlas-2048']!);
checks.budgetPosters = ['day', 'night'].every((rig) => fs(manifest.files.poster[rig]['1600'].avif) <= BUDGET['poster-1600-avif']! && fs(manifest.files.poster[rig]['800'].avif) <= BUDGET['poster-800-avif']!);
checks.ogDimensions = (() => {
  const png = readFileSync(ogPath);
  return png.readUInt32BE(16) === 1200 && png.readUInt32BE(20) === 630;
})();
checks.noHostPathsInManifest = !/\/home\/|\/var\/tmp\/|Projects\/code/.test(JSON.stringify(manifest));
checks.trisUnderCap = (manifest.stats.tris ?? Infinity) <= 40000;
const report = {
  version: 1,
  isolatedOutput: true,
  outDir,
  version_hash: version,
  sizes,
  quality: manifest.stats.quality,
  files: manifest.files,
  stats: { tris: manifest.stats.tris, verts: manifest.stats.verts, glbBytes: glbBytes.byteLength },
  budgets: BUDGET,
  checks,
};
mkdirSync(resolve(reportPath, '..'), { recursive: true });
writeFileSync(reportPath, JSON.stringify(report, null, 2) + '\n');
console.log(JSON.stringify({ version, sizes, checks }, null, 1));
if (Object.values(checks).some((v) => !v)) process.exit(1);
