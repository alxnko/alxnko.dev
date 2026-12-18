// Validate and compare the isolated integrated candidate against committed production assets.
// Usage:
//   bun scripts/experiments/integrated-pipeline/validate-candidate.ts \
//     --runtime <runtime dir> --composite <work/composite> --uv-report <uv-pack-report.json> \
//     --neutral <work/neutral.json> --report <validation-report.json> [--production-manifest public/scene/manifest.json]
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { errorStats, type Rgb } from '../lightbaker-pipeline/lib.ts';
import {
  compositorChecksErrors, compositorProceduralErrors, glbGeometryStats,
  neutralContractErrors, uvPackContractErrors,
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
for (const req of ['runtime', 'composite', 'uv-report', 'neutral', 'report']) if (!flags[req]) throw new Error(`--${req} is required`);
const runtimeDir = resolve(flags.runtime!);
const compositeDir = resolve(flags.composite!);
const repoRoot = resolve(import.meta.dir, '../../..');
const prodManifestPath = resolve(flags['production-manifest'] ?? join(repoRoot, 'public/scene/manifest.json'));
const prodManifest = JSON.parse(readFileSync(prodManifestPath, 'utf8'));
const prodDir = resolve(prodManifestPath, '..');
const manifest = JSON.parse(readFileSync(join(runtimeDir, 'scene/manifest.json'), 'utf8'));
const sceneDir = join(runtimeDir, 'scene');
const sha8 = (p: string) => createHash('sha256').update(readFileSync(p)).digest('hex').slice(0, 8);
const KB = 1024;
const BUDGET: Record<string, number> = { glb: 250 * KB, 'atlas-1024': 120 * KB, 'atlas-2048': 450 * KB, 'poster-1600-avif': 90 * KB, 'poster-800-avif': 45 * KB };

const checks: Record<string, boolean> = {};
const files = manifest.files;
const names = [files.glb, ...Object.values(files.atlas).flatMap((r: any) => Object.values(r)),
  ...Object.values(files.poster).flatMap((r: any) => Object.values(r).flatMap((s: any) => Object.values(s)))] as string[];
checks.filesExistHashed = names.length === 13 && names.every((n) => existsSync(join(sceneDir, n)) && n.includes(`.${sha8(join(sceneDir, n))}.`));
const sz = (p: string) => statSync(p).size;
checks.budgetGlb = sz(join(sceneDir, files.glb)) <= BUDGET.glb!;
checks.budgetAtlases = ['day', 'night'].every((rig) => sz(join(sceneDir, files.atlas[rig]['1024'])) <= BUDGET['atlas-1024']! && sz(join(sceneDir, files.atlas[rig]['2048'])) <= BUDGET['atlas-2048']!);
checks.budgetPosters = ['day', 'night'].every((rig) => sz(join(sceneDir, files.poster[rig]['1600'].avif)) <= BUDGET['poster-1600-avif']! && sz(join(sceneDir, files.poster[rig]['800'].avif)) <= BUDGET['poster-800-avif']!);
const ogPng = readFileSync(join(runtimeDir, 'og.png'));
checks.og1200x630 = ogPng.readUInt32BE(16) === 1200 && ogPng.readUInt32BE(20) === 630;
checks.manifestNoHostPaths = !/\/home\/|\/var\/tmp\/|Projects\/code/.test(JSON.stringify(manifest));

// GLB contract check (same node list / extensions as tests/unit/scene-assets.test.ts).
const glbRaw = readFileSync(join(sceneDir, files.glb));
const gltf = JSON.parse(glbRaw.subarray(20, 20 + glbRaw.readUInt32LE(12)).toString('utf8'));
const NODES = [
  'static', 'desk_rig', 'desk_baked', 'screen_laptop', 'screen_monitor', 'fan_blades',
  'cat_body', 'cat_head', 'cat_tail', 'ring', 'ring_glow', 'led_paddle', 'led_kbd',
  'led_srv_0', 'led_srv_1', 'led_srv_2', 'led_srv_3', 'led_srv_4', 'led_srv_5',
  'window_sky', 'hit_laptop', 'hit_monitor', 'cam_wide', 'cam_desk',
  'fan_ring', 'fan_display', 'kbd_glow', 'laptop_kbd_glow',
  'hit_paddle_1', 'hit_paddle_2', 'hit_paddle_3', 'hit_paddle_up', 'hit_paddle_down',
  'kbd_accent', 'paddle_glyphs',
];
const glbNames = new Set(gltf.nodes.map((n: any) => n.name));
checks.glbNodeContract = NODES.every((n) => glbNames.has(n));
checks.glbMeshopt = (gltf.extensionsRequired ?? []).includes('EXT_meshopt_compression');
checks.glbUnlit = (gltf.extensionsUsed ?? []).includes('KHR_materials_unlit');
const rig = gltf.nodes.find((n: any) => n.name === 'desk_rig');
checks.glbDeskRigY = !!rig && Math.abs((rig.translation?.[1] ?? 0) - 0.74) < 1e-4;
const atlasNodes = ['static', 'desk_baked', 'kbd_accent', 'paddle_glyphs', 'fan_blades', 'cat_body', 'cat_head', 'cat_tail', 'shadow_floor', 'shadow_wall'];
const geoNode = (name: string) => gltf.nodes.find((n: any) => n.name === `${name}__geo`);
checks.glbAtlasUvNodes = atlasNodes.every((n) => {
  const g = geoNode(n);
  const p = g?.mesh !== undefined ? gltf.meshes[g.mesh].primitives[0] : null;
  return !!p && p.attributes.TEXCOORD_0 !== undefined;
});
checks.trisCap = (manifest.stats?.tris ?? Infinity) <= 40000;
const glbStats = glbGeometryStats(gltf);
checks.manifestStatsMatchGlb = glbStats.tris === manifest.stats?.tris && glbStats.verts === manifest.stats?.verts &&
  manifest.stats?.bytes?.[files.glb] === glbRaw.byteLength;

// UV atlas report + neutral summary.
const uvReport = JSON.parse(readFileSync(resolve(flags['uv-report']!), 'utf8'));
const neutral = JSON.parse(readFileSync(resolve(flags.neutral!), 'utf8'));
checks.uvPackChecks = uvPackContractErrors(uvReport).length === 0;
checks.neutralGeometry = neutralContractErrors(neutral).length === 0;

// Compositor report checks and production-vs-candidate atlas/poster comparison.
const compReportPath = join(compositeDir, 'compositor-report.json');
const compReport = existsSync(compReportPath) ? JSON.parse(readFileSync(compReportPath, 'utf8')) : null;
checks.compositorChecks = !!compReport && compositorChecksErrors(compReport).length === 0;
checks.compositorProcedural = !!compReport && compositorProceduralErrors(compReport).length === 0;

function decodeRgb(path: string, w: number, h: number): Uint8Array {
  const res = spawnSync('magick', [path, '-resize', `${w}x${h}!`, '-depth', '8', 'rgb:-'], { maxBuffer: 64 * 1024 * 1024 });
  if (res.status !== 0) throw new Error(`magick decode failed: ${path}\n${res.stderr?.toString().slice(-500)}`);
  if (res.stdout.length !== w * h * 3) throw new Error(`unexpected decode size ${res.stdout.length} for ${path}`);
  return new Uint8Array(res.stdout);
}
function compareImages(a: Uint8Array, b: Uint8Array, w: number, h: number, stride = 4) {
  const A: Rgb[] = [], B: Rgb[] = [];
  for (let y = 0; y < h; y += stride) for (let x = 0; x < w; x += stride) {
    const i = (y * w + x) * 3;
    A.push([a[i]! / 255, a[i + 1]! / 255, a[i + 2]! / 255]);
    B.push([b[i]! / 255, b[i + 1]! / 255, b[i + 2]! / 255]);
  }
  return errorStats(A, B);
}
const comparisons: any = { atlases: {}, posters: {}, sizes: {} };
for (const rig of ['day', 'night']) {
  comparisons.atlases[rig] = {
    production: prodManifest.files.atlas[rig]['2048'],
    ourBytes: sz(join(sceneDir, files.atlas[rig]['2048'])),
    productionBytes: sz(join(prodDir, prodManifest.files.atlas[rig]['2048'])),
    note: 'pixel comparison omitted: candidate weighted Sculta UV layout differs from production UV0 layout; poster comparison is layout-independent',
  };
  const candP = join(sceneDir, files.poster[rig]['1600'].webp);
  const prodP = join(prodDir, prodManifest.files.poster[rig]['1600'].webp);
  if (existsSync(candP) && existsSync(prodP)) {
    comparisons.posters[rig] = {
      production: prodManifest.files.poster[rig]['1600'].webp,
      ourBytes: sz(candP), productionBytes: sz(prodP),
      error: compareImages(decodeRgb(prodP, 1600, 1000), decodeRgb(candP, 1600, 1000), 1600, 1000, 4),
    };
  }
  comparisons.sizes[rig] = {
    atlas2048: { candidate: sz(join(sceneDir, files.atlas[rig]['2048'])), production: sz(join(prodDir, prodManifest.files.atlas[rig]['2048'])) },
    atlas1024: { candidate: sz(join(sceneDir, files.atlas[rig]['1024'])), production: sz(join(prodDir, prodManifest.files.atlas[rig]['1024'])) },
    poster1600Webp: { candidate: sz(join(sceneDir, files.poster[rig]['1600'].webp)), production: sz(join(prodDir, prodManifest.files.poster[rig]['1600'].webp)) },
    poster1600Avif: { candidate: sz(join(sceneDir, files.poster[rig]['1600'].avif)), production: sz(join(prodDir, prodManifest.files.poster[rig]['1600'].avif)) },
  };
}
comparisons.sizes.glb = { candidate: sz(join(sceneDir, files.glb)), production: sz(join(prodDir, prodManifest.files.glb)), ratio: Number((sz(join(sceneDir, files.glb)) / sz(join(prodDir, prodManifest.files.glb))).toFixed(4)) };
comparisons.sizes.og = { candidate: sz(join(runtimeDir, 'og.png')), production: sz(join(prodDir, '..', 'og.png')) };
checks.productionComparisonPresent = !!(comparisons.posters.day && comparisons.posters.night && comparisons.atlases.day && comparisons.atlases.night);

// Secrecy/host-path scan over the committed experiment scripts/docs (artifacts excluded).
const committedCandidates = [
  ...['unwrap-pack.ts', 'export-neutral-sculta.ts', 'render-posters.ts', 'package-candidate.ts', 'validate-candidate.ts', 'run.ts', 'setup-lightbaker.sh']
    .map((f) => join(repoRoot, 'scripts/experiments/integrated-pipeline', f)).filter(existsSync),
  join(repoRoot, 'docs/experiments/integrated-candidate.md'),
  join(repoRoot, 'docs/experiments/integrated-candidate-report.json'),
  join(repoRoot, 'docs/experiments/pipeline-integration.md'),
].filter(existsSync);
const hostLeaks = committedCandidates.filter((p) => /\/home\/alxnko|\/tmp\/opencode/.test(readFileSync(p, 'utf8')));
checks.noHostPathsInCommittedFiles = hostLeaks.length === 0;
checks.noPrivateKeyMaterial = committedCandidates.every((p) => !/-----BEGIN (?:OPENSSH|RSA|EC|PGP) PRIVATE KEY-----/.test(readFileSync(p, 'utf8')));

const report = {
  version: 1,
  runtimeDir,
  manifestVersion: manifest.version,
  checks,
  glb: { bytes: sz(join(sceneDir, files.glb)), tris: manifest.stats.tris, verts: manifest.stats.verts },
  uv: {
    parts: uvReport.geometry.mappedParts, tris: uvReport.geometry.mappedTris,
    coverage: uvReport.atlas.coverage, degenerateUvTriangles: uvReport.geometry.degenerateUvTriangles,
    densityRange: uvReport.densityRange, method: uvReport.method, status: uvReport.status,
  },
  compositor: compReport ? {
    proceduralMaterials: compReport.proceduralMaterials,
    radialBlades: compReport.radialBlades,
    rigs: Object.fromEntries(['day', 'night'].map((rig) => [rig, {
      checks: compReport.rigs[rig]?.checks,
      luminanceCovered: compReport.rigs[rig]?.luminanceCovered,
      comparison: compReport.rigs[rig]?.comparison,
    }])),
  } : null,
  comparisons,
  hostLeaks,
};
mkdirSync(resolve(flags.report!, '..'), { recursive: true });
writeFileSync(resolve(flags.report!), JSON.stringify(report, null, 2) + '\n');
console.log(JSON.stringify({ checks, glb: report.glb, comparisonAvailability: checks.productionComparisonPresent }, null, 1));
if (Object.values(checks).some((v) => !v)) process.exit(1);
