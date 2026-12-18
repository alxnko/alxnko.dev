// End-to-end Blender-free integrated candidate pipeline:
// canonical Sculta scene (+ per-part LSCM unwrap) -> weighted UV atlas pack -> runtime GLB
// -> neutral contract -> patched Lightbaker bakes -> offline procedural/radial/decal compositor
// -> Three/Playwright posters -> packaged isolated runtime + manifest -> validation/comparison.
// Usage:
//   bash scripts/experiments/integrated-pipeline/setup-lightbaker.sh   # once per host
//   bun scripts/experiments/integrated-pipeline/run.ts [--skip-bake] [--size 2048]
// Large outputs stay under experiments/artifacts/integrated-candidate/ (gitignored).
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { copyFileSync, existsSync, mkdirSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { join, relative, resolve } from 'node:path';
import {
  assemblyContractErrors, bakeIdentityErrors, isPathContained, parseBakeWarnings,
} from './contracts';

const flags: Record<string, string> = {};
{
  const args = process.argv.slice(2);
  for (let i = 0; i < args.length; i++) {
    if (!args[i]!.startsWith('--')) continue;
    const k = args[i]!.slice(2), next = args[i + 1];
    if (next && !next.startsWith('--')) { flags[k] = next; i++; } else flags[k] = 'true';
  }
}
const repoRoot = resolve(import.meta.dir, '../../..');
const artRoot = resolve(repoRoot, 'experiments/artifacts/integrated-candidate');
const workDir = resolve(flags['work-dir'] ?? join(artRoot, 'work'));
const runtimeDir = resolve(flags['runtime-dir'] ?? join(artRoot, 'runtime'));
const SKIP_BAKE = flags['skip-bake'] === 'true' || flags['skip-bake'] === '1';
const SIZE = Number(flags.size ?? 2048);
const LB_SRC = process.env.LIGHTBAKER_SRC ?? join(artRoot, 'lightbaker-src');
const LB_BIN = process.env.LIGHTBAKER_BIN ?? join(artRoot, 'lightbaker-patched/target/release/lightbaker');
const env = { ...process.env, LIGHTBAKER_SRC: LB_SRC, LIGHTBAKER_BIN: LB_BIN };
if (!isPathContained(artRoot, workDir)) throw new Error(`refusing work-dir outside artifacts (${artRoot}): ${workDir}`);
if (!isPathContained(artRoot, runtimeDir)) throw new Error(`refusing runtime-dir outside artifacts (${artRoot}): ${runtimeDir}`);
mkdirSync(workDir, { recursive: true });

const timings: Record<string, number> = {};
const bakeMeasure: Record<string, any> = {};
const bakeWarnings: Record<string, string[]> = {};
const fileSha256 = (p: string) => createHash('sha256').update(readFileSync(p)).digest('hex');
const toolVersions: Record<string, string> = {};
function recordVersions() {
  const run = (cmd: string[]) => {
    const r = spawnSync(cmd[0]!, cmd.slice(1), { encoding: 'utf8', env });
    return ((r.stdout ?? '') + (r.stderr ?? '')).trim().split('\n')[0] ?? '';
  };
  toolVersions.bun = run(['bun', '--version']);
  toolVersions.sculta = run(['sculta', '--version']);
  toolVersions.python3 = run(['python3', '--version']);
  toolVersions.magick = run(['magick', '-version']);
  toolVersions.avifenc = run(['avifenc', '--version']);
  toolVersions.rustc = run(['rustc', '--version']);
  toolVersions.cargo = run(['cargo', '--version']);
  toolVersions.git = run(['git', '--version']);
}
function sh(cmd: string[], opts: { log?: string; allowFail?: boolean; envExtra?: Record<string, string> } = {}) {
  const t0 = performance.now();
  const r = spawnSync(cmd[0]!, cmd.slice(1), {
    cwd: repoRoot, env: { ...env, ...opts.envExtra }, encoding: 'utf8', maxBuffer: 256 * 1024 * 1024,
  });
  const seconds = +((performance.now() - t0) / 1000).toFixed(2);
  if (opts.log) { mkdirSync(resolve(repoRoot, opts.log, '..'), { recursive: true }); writeFileSync(resolve(repoRoot, opts.log), (r.stdout ?? '') + (r.stderr ?? '')); }
  if (r.status !== 0 && !opts.allowFail) {
    throw new Error(`command failed (${r.status}): ${cmd.join(' ')}\n${(r.stdout ?? '').slice(-1500)}\n${(r.stderr ?? '').slice(-1500)}`);
  }
  return { ...r, seconds };
}

if (!existsSync(LB_BIN)) throw new Error(`missing patched Lightbaker binary ${LB_BIN}; run bash scripts/experiments/integrated-pipeline/setup-lightbaker.sh`);
if (!existsSync(join(LB_SRC, 'js/src/index.ts'))) throw new Error(`missing pinned Lightbaker source ${LB_SRC}; run setup-lightbaker.sh`);
recordVersions();

// 1. Canonical Sculta program -> temporary program with per-part LSCM unwrap (canonical file untouched).
{
  const srcPath = resolve(repoRoot, 'scene/sculta/desk.sculta');
  const lines = readFileSync(srcPath, 'utf8').split('\n');
  const out = lines.map((line) => {
    if (!line || line.startsWith('#') || line.startsWith('group(') || !line.includes(' = ')) return line;
    return `${line} | unwrap(angle=45, margin=0.01)`;
  });
  writeFileSync(join(workDir, 'desk-unwrap.sculta'), out.join('\n') + '\n');
}
// 2. Strict Sculta evaluation/export (with real per-part LSCM UV0).
{
  const r = sh(['sculta', 'eval', '--strict', '--scene', '--json', '--out', join(workDir, 'desk-uv-raw.glb'), join(workDir, 'desk-unwrap.sculta')]);
  writeFileSync(join(workDir, 'sculta-eval-uv.json'), r.stdout);
  timings.scultaEval = r.seconds;
  sh(['bun', 'scene/sculta/eval-summary.ts', join(workDir, 'sculta-eval-uv.json'), join(workDir, 'sculta-eval-summary.json')]);
}
// 3. Weighted atlas pack (surface area x build.py uvw weight) over real LSCM charts.
sh(['bun', 'scripts/experiments/integrated-pipeline/unwrap-pack.ts',
  '--raw', join(workDir, 'desk-uv-raw.glb'), '--spec', resolve(repoRoot, 'scene/assembly/desk.spec.json'),
  '--out-glb', join(workDir, 'desk-weighted-uv-raw.glb'), '--report', join(workDir, 'uv-pack-report.json')]);
// 4. Work spec copy with decal atlas rectangles (canonical spec untouched).
{
  const spec = JSON.parse(readFileSync(resolve(repoRoot, 'scene/assembly/desk.spec.json'), 'utf8'));
  const uvReport = JSON.parse(readFileSync(join(workDir, 'uv-pack-report.json'), 'utf8'));
  for (const [name, d] of Object.entries(uvReport.decals as Record<string, any>)) {
    const [u, v, w, h] = d.rectUv;
    spec.nodes[name].extras = { ...(spec.nodes[name].extras ?? {}), atlas_uv_rect: { u, v, w, h } };
  }
  writeFileSync(join(workDir, 'desk.spec.work.json'), JSON.stringify(spec, null, 1) + '\n');
}
// 5. Assemble contract geometry; keep the raw (unoptimized) assembled GLB, then exercise the
//    experimental optimizer directly (9-bit UV quantisation to fit the 250 KiB runtime budget).
{
  const asmDir = join(workDir, 'assembly');
  rmSync(asmDir, { recursive: true, force: true });
  mkdirSync(asmDir, { recursive: true });
  sh(['bun', 'scene/assembly/assemble.ts', '--sculta', join(workDir, 'desk-weighted-uv-raw.glb'),
    '--spec', join(workDir, 'desk.spec.work.json'), '--out-dir', asmDir, '--raw-out', join(asmDir, 'assembled-raw.glb')]);
  const asmErrors = assemblyContractErrors(JSON.parse(readFileSync(join(asmDir, 'assembly-report.json'), 'utf8')));
  if (asmErrors.length) throw new Error(`assembly contract failed: ${asmErrors.join('; ')}`);
  const optDir = join(workDir, 'optimized');
  rmSync(optDir, { recursive: true, force: true });
  mkdirSync(optDir, { recursive: true });
  sh(['bun', 'scripts/experiments/integrated-pipeline/optimize-candidate.ts',
    join(asmDir, 'assembled-raw.glb'), join(optDir, 'desk.glb'), join(optDir, 'desk-check.glb'), '--tex-bits', '9']);
}
// 6. Neutral contract (Sculta geometry + packed UVs + production rigs/materials reference).
sh(['bun', 'scripts/experiments/integrated-pipeline/export-neutral-sculta.ts',
  '--raw', join(workDir, 'desk-weighted-uv-raw.glb'), '--spec', join(workDir, 'desk.spec.work.json'),
  '--lighting', resolve(repoRoot, 'scripts/experiments/integrated-pipeline/lighting-reference.json'),
  '--out', join(workDir, 'neutral.json')]);

// 7. Lightbaker full/room/wall for day and night with AO surface-semantics settings + companion analysis.
const lbDir = join(workDir, 'lb');
mkdirSync(join(lbDir, 'logs'), { recursive: true });
const variants = ['full', 'room', 'wall'] as const;
for (const rig of ['day', 'night'] as const) {
  for (const variant of variants) {
    const suffix = variant === 'full' ? '' : `-${variant}`;
    const sceneFile = `desk-${rig}${suffix}.lbscene`;
    const adapterArgs = ['bun', 'scripts/experiments/lightbaker-pipeline/adapter.ts', 'lb',
      '--neutral', join(workDir, 'neutral.json'), '--rig', rig, '--out-dir', lbDir,
      '--texels-per-meter', '352', '--tile-size', '6', '--chart-angle', '66', '--padding', '2',
      '--atlas-width', '4096', '--sun-samples', '16', '--ao-rays', '128', '--gi-rays', '768',
      '--bounces', '3', '--gi-filter', '2', '--ao-lift', '0.001', '--ao-falloff', '0', '--ao-validity', 'surface'];
    if (variant !== 'full') adapterArgs.push('--variant', variant);
    sh(adapterArgs, { log: relative(repoRoot, join(lbDir, 'logs', `adapter-${rig}-${variant}.log`)) });
    const bakeDir = join(lbDir, `baked-${rig}-${variant}`);
    const bakeFile = join(bakeDir, `desk-${rig}${suffix}.lbake`);
    const manifestPath = join(lbDir, `lb-manifest-${rig}${suffix}.json`);
    const identityPath = join(lbDir, 'logs', `bake-identity-${rig}-${variant}.json`);
    const measureLog = join(lbDir, 'logs', `bake-${rig}-${variant}.measure.log`);
    if (SKIP_BAKE) {
      if (!existsSync(bakeFile)) throw new Error(`--skip-bake requested but missing ${bakeFile}`);
      if (!existsSync(identityPath)) throw new Error(`--skip-bake missing bake identity ${identityPath}; rerun without --skip-bake`);
      const manifest = JSON.parse(readFileSync(manifestPath, 'utf8'));
      const identity = JSON.parse(readFileSync(identityPath, 'utf8'));
      const errors = bakeIdentityErrors(identity, manifest, fileSha256(bakeFile));
      if (errors.length) {
        throw new Error(`--skip-bake rejected stale bake ${bakeFile} for ${rig}/${variant}: ${errors.join('; ')}; rerun without --skip-bake`);
      }
      const savedMeas = join(lbDir, 'logs', `bake-${rig}-${variant}.stdout`);
      if (existsSync(savedMeas)) {
        try {
          const lines = readFileSync(savedMeas, 'utf8').trim().split('\n').filter(Boolean);
          const m = JSON.parse(lines[lines.length - 1] ?? '{}');
          bakeMeasure[`${rig}-${variant}`] = m;
          if (Number.isFinite(m.seconds)) timings[`bake-${rig}-${variant}`] = Number(m.seconds);
        } catch { /* stale/non-JSON log: leave timing absent */ }
      }
      if (existsSync(measureLog)) bakeWarnings[`${rig}-${variant}`] = parseBakeWarnings(readFileSync(measureLog, 'utf8'));
      continue;
    }
    mkdirSync(bakeDir, { recursive: true });
    const m = sh(['python3', 'scripts/experiments/lightbaker-pipeline/measure.py', measureLog, '--',
      'nice', '-n', '19', 'ionice', '-c', '3', LB_BIN, join(lbDir, sceneFile), '--out', bakeDir]);
    const lines = m.stdout.trim().split('\n').filter(Boolean);
    bakeMeasure[`${rig}-${variant}`] = JSON.parse(lines[lines.length - 1] ?? '{}');
    mkdirSync(join(lbDir, 'logs'), { recursive: true });
    writeFileSync(join(lbDir, 'logs', `bake-${rig}-${variant}.stdout`), m.stdout + m.stderr);
    timings[`bake-${rig}-${variant}`] = m.seconds;
    if (!existsSync(bakeFile)) throw new Error(`Lightbaker bake missing after success: ${bakeFile}`);
    const manifest = JSON.parse(readFileSync(manifestPath, 'utf8'));
    writeFileSync(identityPath, JSON.stringify({
      neutralSha256: manifest.neutralSha256, sceneSha256: manifest.sceneSha256,
      rig, variant, bakeSha256: fileSha256(bakeFile),
    }, null, 2) + '\n');
    if (existsSync(measureLog)) bakeWarnings[`${rig}-${variant}`] = parseBakeWarnings(readFileSync(measureLog, 'utf8'));
  }
  sh(['bun', 'scripts/experiments/lightbaker-pipeline/analyze-passes.ts',
    '--neutral', join(workDir, 'neutral.json'), '--rig', rig,
    '--manifest', join(lbDir, `lb-manifest-${rig}.json`), '--bake', join(lbDir, `baked-${rig}-full`, `desk-${rig}.lbake`),
    '--out-dir', join(workDir, `passes-${rig}`),
    '--passes', 'validity,sun-sdf,ao,indirect,sun-visibility,color,pos,nrm,flag',
    '--decal', '--room-manifest', join(lbDir, `lb-manifest-${rig}-room.json`),
    '--room-bake', join(lbDir, `baked-${rig}-room`, `desk-${rig}-room.lbake`),
    '--wall-manifest', join(lbDir, `lb-manifest-${rig}-wall.json`),
    '--wall-bake', join(lbDir, `baked-${rig}-wall`, `desk-${rig}-wall.lbake`)],
    { log: relative(repoRoot, join(workDir, 'logs', `analyze-${rig}.log`)) });
}
// 8. Offline compositor: flat/procedural materials, patched Lightbaker AO, radial blade average, decals.
{
  const compositeDir = join(workDir, 'composite');
  rmSync(compositeDir, { recursive: true, force: true });
  const r = sh(['bun', 'scripts/experiments/lightbaker-pipeline/composite-atlas.ts',
    '--neutral', join(workDir, 'neutral.json'), '--work-dir', workDir, '--out-dir', compositeDir,
    '--rigs', 'day,night', '--size', String(SIZE), '--dilate', '48',
    '--procedural', 'on', '--radial', 'on', '--atlas-compare', 'off']);
  timings.composite = r.seconds;
  writeFileSync(join(workDir, 'logs', 'composite.log'), r.stdout + r.stderr);
}
// 9. Blender-free posters (Three.js + Playwright Chromium SwiftShader).
{
  const posterDir = join(workDir, 'posters');
  rmSync(posterDir, { recursive: true, force: true });
  const r = sh(['bun', 'scripts/experiments/integrated-pipeline/render-posters.ts',
    '--glb', join(workDir, 'optimized/desk.glb'), '--atlas-dir', join(workDir, 'composite'),
    '--manifest', resolve(repoRoot, 'public/scene/manifest.json'), '--out-dir', posterDir]);
  timings.posters = r.seconds;
  writeFileSync(join(workDir, 'logs', 'posters.log'), r.stdout + r.stderr);
}
// 10. Package isolated runtime tree + manifest.
{
  rmSync(runtimeDir, { recursive: true, force: true });
  sh(['bun', 'scripts/experiments/integrated-pipeline/package-candidate.ts',
    '--glb', join(workDir, 'optimized/desk.glb'), '--glb-stats', join(workDir, 'optimized/glb-stats.json'),
    '--atlas-dir', join(workDir, 'composite'), '--compositor-report', join(workDir, 'composite/compositor-report.json'),
    '--poster-dir', join(workDir, 'posters'), '--base-manifest', resolve(repoRoot, 'public/scene/manifest.json'),
    '--out-dir', runtimeDir, '--report', join(workDir, 'package-report.json')]);
}
// 11. Validate + compare against production committed posters/atlases.
{
  const r = sh(['bun', 'scripts/experiments/integrated-pipeline/validate-candidate.ts',
    '--runtime', runtimeDir, '--composite', join(workDir, 'composite'),
    '--uv-report', join(workDir, 'uv-pack-report.json'), '--neutral', join(workDir, 'neutral.json'),
    '--report', join(workDir, 'validation-report.json')]);
  timings.validate = r.seconds;
  writeFileSync(join(workDir, 'logs', 'validate.log'), r.stdout + r.stderr);
}

const sha = (p: string) => createHash('sha256').update(readFileSync(p)).digest('hex');
const validation = JSON.parse(readFileSync(join(workDir, 'validation-report.json'), 'utf8'));
const summary = {
  version: 1,
  generatedBy: 'scripts/experiments/integrated-pipeline/run.ts',
  toolVersions,
  pin: {
    lightbakerCommit: spawnSync('git', ['-C', LB_SRC, 'rev-parse', 'HEAD'], { encoding: 'utf8' }).stdout.trim(),
    lightbakerBinarySha256: sha(LB_BIN),
    aoPatchSha256: sha(resolve(repoRoot, 'scripts/experiments/lightbaker-pipeline/patches/ao-semantics.patch')),
    lightingReferenceSha256: sha(resolve(repoRoot, 'scripts/experiments/integrated-pipeline/lighting-reference.json')),
  },
  timingsSeconds: timings,
  bakeMeasure,
  bakeWarnings,
  checks: validation.checks,
  glb: validation.glb,
  uv: validation.uv,
  comparisons: validation.comparisons,
  compositor: {
    proceduralMaterials: validation.compositor?.proceduralMaterials,
    radialBlades: validation.compositor?.radialBlades,
    rigs: validation.compositor?.rigs,
  },
  skippedBake: SKIP_BAKE,
  outputs: {
    runtime: relative(repoRoot, runtimeDir),
    work: relative(repoRoot, workDir),
  },
};
writeFileSync(join(workDir, 'pipeline-report.json'), JSON.stringify(summary, null, 2) + '\n');
console.log(JSON.stringify({
  runtime: relative(repoRoot, runtimeDir),
  report: relative(repoRoot, join(workDir, 'pipeline-report.json')),
  checks: validation.checks,
  glb: validation.glb,
  posterErrors: Object.fromEntries(Object.entries(validation.comparisons.posters).map(([rig, p]: any) => [rig, { mae: p.error.mae, rmse: p.error.rmse, corr: p.error.corr, lumMae: p.error.lumMae }])),
  timingsSeconds: timings,
}, null, 1));
