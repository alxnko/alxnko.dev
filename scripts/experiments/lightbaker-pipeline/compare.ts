// End-to-end Lightbaker vs Cycles reference comparison on one neutral scene/prototype.
// Runs the adapter for both engines, clean Lightbaker bakes twice (same-GPU determinism + runtime/RSS),
// Cycles reference (native lights, OIDN RTLightmap, optional passes), companion pass/decal decoding,
// and matched world-space grid pixel/colour/luminance error metrics.
//
// Usage:
//   bun scripts/experiments/lightbaker-pipeline/compare.ts --work-dir experiments/artifacts/lightbaker-pipeline/proto
//   bun scripts/experiments/lightbaker-pipeline/compare.ts --work-dir <dir> --neutral <neutral.json> \
//     --rig day --cycles auto|always|never --decals on|off [--warm-cache]
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, writeFileSync, copyFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import {
  LB_BIN, LB_SRC, clamp01, decodeBake, errorStats, faceNormal, lbRawOcclusion, lbTexelRadiance, lbUvAtBary,
  neutralTriAttributes, rasterCharts, readLbscene, readPfm, requireLightbakerBin, requireLightbakerSrc,
  sampleArray, sampleCyclesPfm, sha256File, writePfm, writePpm,
  type Rgb, type Vec3,
} from './lib.ts';

const argList = process.argv.slice(2);
const flags: Record<string, string> = {};
for (let i = 0; i < argList.length; i++) {
  if (argList[i]!.startsWith('--')) {
    const k = argList[i]!.slice(2);
    const n = argList[i + 1];
    if (n && !n.startsWith('--')) { flags[k] = n; i++; } else flags[k] = 'true';
  }
}
const scriptDir = resolve(new URL('.', import.meta.url).pathname);
const workDir = resolve(flags['work-dir'] ?? 'experiments/artifacts/lightbaker-pipeline/proto');
mkdirSync(workDir, { recursive: true });
const lbBin = requireLightbakerBin();
requireLightbakerSrc();
const blenderEnv = process.env.BLENDER_SYSTEM_PYTHON ? { BLENDER_SYSTEM_PYTHON: process.env.BLENDER_SYSTEM_PYTHON } : undefined;
const rigName = flags.rig ?? 'day';
const cyclesMode = flags.cycles ?? 'auto';
const decalsOn = (flags.decals ?? 'on') !== 'off';

function runChecked(cmd: string[], logPath?: string, env?: Record<string, string>, allowFail = false) {
  const res = spawnSync(cmd[0]!, cmd.slice(1), {
    cwd: resolve(scriptDir, '../../..'),
    env: { ...process.env, ...env },
    maxBuffer: 128 * 1024 * 1024,
    encoding: 'utf8',
  });
  if (logPath) mkdirSync(resolve(logPath, '..'), { recursive: true });
  if (logPath) writeFileSync(logPath, (res.stdout ?? '') + (res.stderr ?? ''));
  if (res.status !== 0 && !allowFail) {
    throw new Error(`command failed (${res.status}): ${cmd.join(' ')}\n${(res.stderr ?? '').slice(-2000)}`);
  }
  return { stdout: res.stdout ?? '', stderr: res.stderr ?? '', status: res.status ?? 1 };
}

function measure(cmd: string[], logPath: string, env?: Record<string, string>, allowFail = false) {
  const res = spawnSync('python3', [join(scriptDir, 'measure.py'), logPath, '--', ...cmd], {
    cwd: resolve(scriptDir, '../../..'),
    env: { ...process.env, ...env },
    maxBuffer: 64 * 1024 * 1024,
    encoding: 'utf8',
  });
  if (res.status !== 0 && !allowFail) {
    const log = existsSync(logPath) ? readFileSync(logPath, 'utf8') : '';
    throw new Error(`measure failed (${res.status}): ${cmd.join(' ')}\n${log.slice(-2000)}`);
  }
  const lines = (res.stdout ?? '').trim().split('\n').filter(Boolean);
  const last = lines[lines.length - 1] ?? '{}';
  return JSON.parse(last) as any;
}

// ------------------------------------------------------------------ neutral scene
let neutralPath = flags.neutral ? resolve(flags.neutral) : '';
if (!neutralPath) {
  neutralPath = join(workDir, 'neutral.json');
  runChecked(['bun', join(scriptDir, 'build-prototype.ts'), neutralPath], join(workDir, 'logs/build-prototype.log'));
}
let neutral = JSON.parse(readFileSync(neutralPath, 'utf8'));
const isProto = !!neutral.prototype;
const lbOpts = isProto ? {
  tpm: 160, tile: 4, angle: 66, pad: 2, atlas: 512, sun: 16, ao: 64, gi: 256, bounces: 2, giFilter: 2,
} : {
  tpm: 352, tile: 6, angle: 66, pad: 2, atlas: 4096, sun: 16, ao: 128, gi: 768, bounces: 3, giFilter: 2,
};
if (flags['lb-texels-per-meter']) lbOpts.tpm = Number(flags['lb-texels-per-meter']);
if (flags['lb-atlas-width']) lbOpts.atlas = Number(flags['lb-atlas-width']);
if (flags['lb-bounces']) lbOpts.bounces = Number(flags['lb-bounces']);
if (flags['lb-gi-rays']) lbOpts.gi = Number(flags['lb-gi-rays']);
if (flags['lb-gi-filter']) lbOpts.giFilter = Number(flags['lb-gi-filter']);
if (flags['lb-sun-samples']) lbOpts.sun = Number(flags['lb-sun-samples']);
if (flags['lb-ao-rays']) lbOpts.ao = Number(flags['lb-ao-rays']);
if (flags['lb-tile-size']) lbOpts.tile = Number(flags['lb-tile-size']);
if (flags['lb-chart-angle']) lbOpts.angle = Number(flags['lb-chart-angle']);
if (flags['lb-padding']) lbOpts.pad = Number(flags['lb-padding']);

const receiverNodes = neutral.nodes.filter((n: any) => n.receiver);
const allReceiversHaveUv0 = receiverNodes.length > 0 && receiverNodes.every((n: any) => n.uv0 && n.primitives.every((p: any) => p.uv0 !== undefined));
let runCycles = cyclesMode === 'always' || (cyclesMode === 'auto' && allReceiversHaveUv0);
if (cyclesMode === 'never') runCycles = false;
const variants = decalsOn ? ['full', 'room'] : ['full'];

const lbDir = join(workDir, 'lb');
const cyDir = join(workDir, 'cycles');
mkdirSync(join(workDir, 'logs'), { recursive: true });
mkdirSync(lbDir, { recursive: true });
if (runCycles) mkdirSync(cyDir, { recursive: true });

const config = {
  neutralPath, neutralSha256: sha256File(neutralPath), neutralBytes: readFileSync(neutralPath).byteLength,
  prototype: isProto, rig: rigName, variants, cyclesMode: runCycles ? 'on' : 'skipped',
  lightbaker: {
    binary: lbBin, src: LB_SRC, ...lbOpts,
  },
  cycles: runCycles ? {
    samples: Number(flags['cycles-samples'] ?? (isProto ? 64 : 32)),
    bounces: Number(flags['cycles-bounces'] ?? lbOpts.bounces),
    resolution: Number(flags['cycles-resolution'] ?? (isProto ? 512 : 512)),
    denoise: flags['cycles-denoise'] ?? 'on',
    device: flags['cycles-device'] ?? 'GPU',
    passes: (flags['cycles-passes'] ?? 'diffuse,ao,color,pos,flag,nrm,indirect,direct').split(','),
  } : null,
};

// ------------------------------------------------------------------ adapter + Lightbaker runs
const lbResults: Record<string, any> = {};
const manifests: Record<string, any> = {};
for (const variant of variants) {
  const extra = variant === 'room' ? ['--variant', 'room'] : [];
  runChecked([
    'bun', join(scriptDir, 'adapter.ts'), 'lb', '--neutral', neutralPath, '--rig', rigName, '--out-dir', lbDir,
    '--texels-per-meter', String(lbOpts.tpm), '--tile-size', String(lbOpts.tile), '--chart-angle', String(lbOpts.angle),
    '--padding', String(lbOpts.pad), '--atlas-width', String(lbOpts.atlas), '--sun-samples', String(lbOpts.sun),
    '--ao-rays', String(lbOpts.ao), '--gi-rays', String(lbOpts.gi), '--bounces', String(lbOpts.bounces),
    '--gi-filter', String(lbOpts.giFilter), ...extra,
  ], join(workDir, 'logs', `adapter-lb-${variant}.log`));
  const manifestPath = join(lbDir, `lb-manifest-${rigName}${variant === 'full' ? '' : '-' + variant}.json`);
  const manifest = JSON.parse(readFileSync(manifestPath, 'utf8'));
  manifest.manifestPath = manifestPath;
  manifests[variant] = manifest;
  const scenePath = manifest.scene;
  manifest.scenePath = scenePath;
  const runs: any[] = [];
  for (const runIdx of [1, 2]) {
    const outDir = join(lbDir, `baked-${variant}-run${runIdx}`);
    mkdirSync(outDir, { recursive: true });
    const logPath = join(lbDir, 'logs', `lb-${variant}-run${runIdx}.log`);
    const m = measure([lbBin, scenePath, '--out', outDir], logPath);
    const bakePath = join(outDir, `${scenePath.split('/').pop()!.replace(/\.lbscene$/, '')}.lbake`);
    const log = readFileSync(logPath, 'utf8');
    const gpuLine = log.split('\n').find((l) => l.startsWith('GPU:')) ?? '';
    const tilesLines = log.split('\n').filter((l) => l.includes('tiles baked'));
    runs.push({
      run: runIdx, seconds: m.seconds, peakRssKiB: m.peakRssKiB, peakRssMiB: m.peakRssMiB, exitCode: m.exitCode,
      log: logPath, bakePath, bakeBytes: readFileSync(bakePath).byteLength, bakeSha256: sha256File(bakePath),
      gpu: gpuLine, tilesBakedLog: tilesLines, logText: log,
    });
  }
  const deterministic = runs[0].bakeSha256 === runs[1].bakeSha256 && runs[0].gpu === runs[1].gpu;
  const entry: any = {
    variant, manifestPath, scenePath, sceneBytes: manifest.sceneBytes, sceneSha256: manifest.sceneSha256,
    runs: runs.map(({ logText, ...r }) => r),
    deterministicSameGpu: deterministic,
    gpu: runs[0].gpu,
  };
  if (flags['warm-cache']) {
    const cacheDir = join(lbDir, 'cache');
    const coldOut = join(lbDir, `baked-${variant}-cachecold`);
    const warmOut = join(lbDir, `baked-${variant}-warm`);
    mkdirSync(coldOut, { recursive: true }); mkdirSync(warmOut, { recursive: true });
    const coldLog = join(lbDir, 'logs', `lb-${variant}-cachecold.log`);
    const cold = measure([lbBin, scenePath, '--out', coldOut, '--cache', cacheDir], coldLog);
    const warmLog = join(lbDir, 'logs', `lb-${variant}-warm.log`);
    const warm = measure([lbBin, scenePath, '--out', warmOut, '--cache', cacheDir], warmLog);
    const warmBake = join(warmOut, `${scenePath.split('/').pop()!.replace(/\.lbscene$/, '')}.lbake`);
    entry.warmCache = {
      coldSeconds: cold.seconds, coldRssMiB: cold.peakRssMiB,
      warmSeconds: warm.seconds, warmRssMiB: warm.peakRssMiB,
      warmHashMatches: sha256File(warmBake) === runs[0].bakeSha256,
      warmLog: readFileSync(warmLog, 'utf8').trim().split('\n'),
    };
  }
  lbResults[variant] = entry;
}

// ------------------------------------------------------------------ Cycles reference
const cyclesResults: Record<string, any> = {};
if (runCycles) {
  for (const variant of variants) {
    const extra = variant === 'room' ? ['--variant', 'room'] : [];
    runChecked([
      'bun', join(scriptDir, 'adapter.ts'), 'cycles', '--neutral', neutralPath, '--rig', rigName, '--out-dir', cyDir,
      '--samples', String(config.cycles!.samples), '--bounces', String(config.cycles!.bounces),
      '--resolution', String(config.cycles!.resolution), '--denoise', String(config.cycles!.denoise),
      '--device', String(config.cycles!.device), '--passes', config.cycles!.passes.join(','), ...extra,
    ], join(workDir, 'logs', `adapter-cycles-${variant}.log`));
    const jobPath = join(cyDir, `cycles-${rigName}${variant === 'full' ? '' : '-' + variant}.json`);
    const blender = ['blender', '-b', '--factory-startup', '-P', join(scriptDir, 'cycles-reference.py'), '--', '--job', jobPath];
    const logPath = join(cyDir, 'logs', `cycles-${variant}-run1.log`);
    const m = measure(blender, logPath, blenderEnv);
    const resultPath = join(cyDir, `cycles-result-${rigName}-${variant}.json`);
    const result = JSON.parse(readFileSync(resultPath, 'utf8'));
    // second run for same-GPU determinism (same job into cycles-run2)
    if (flags['skip-cycles-run2']) {
      cyclesResults[variant] = {
        variant, jobPath, resultPath, result: { ...result, passes: result.passes },
        seconds: m.seconds, peakRssKiB: m.peakRssKiB, peakRssMiB: m.peakRssMiB, log: logPath,
        run2: null, deterministicSameGpu: { equal: null, skipped: true },
      };
      continue;
    }
    const job2 = JSON.parse(readFileSync(jobPath, 'utf8'));
    const out2 = join(cyDir, `run2-${variant}`);
    mkdirSync(out2, { recursive: true });
    job2.outputDir = out2;
    if (!isProto) job2.passes = ['diffuse'];
    const job2Path = join(cyDir, `cycles-${rigName}${variant === 'full' ? '' : '-' + variant}-run2.json`);
    writeFileSync(job2Path, JSON.stringify(job2, null, 2) + '\n');
    const m2 = measure(['blender', '-b', '--factory-startup', '-P', join(scriptDir, 'cycles-reference.py'), '--', '--job', job2Path],
      join(cyDir, 'logs', `cycles-${variant}-run2.log`), blenderEnv);
    const res2 = JSON.parse(readFileSync(join(out2, `cycles-result-${rigName}-${variant}.json`), 'utf8'));
    const diffPath1 = result.passes.diffuse?.file;
    const diffPath2 = res2.passes.diffuse?.file;
    let det: any = { equal: false };
    if (diffPath1 && diffPath2 && existsSync(diffPath1) && existsSync(diffPath2)) {
      const h1 = sha256File(diffPath1), h2 = sha256File(diffPath2);
      const p1 = readPfm(diffPath1), p2 = readPfm(diffPath2);
      let maxAbs = 0, sumAbs = 0;
      for (let i = 0; i < p1.data.length; i++) {
        const d = Math.abs(p1.data[i]! - p2.data[i]!);
        if (d > maxAbs) maxAbs = d; sumAbs += d;
      }
      det = {
        equal: h1 === h2, run1Sha256: h1, run2Sha256: h2,
        maxAbsDiff: Number(maxAbs.toExponential(4)), mae: Number((sumAbs / p1.data.length).toExponential(4)),
      };
    }
    cyclesResults[variant] = {
      variant, jobPath, resultPath, result: { ...result, passes: result.passes },
      seconds: m.seconds, peakRssKiB: m.peakRssKiB, peakRssMiB: m.peakRssMiB, log: logPath,
      run2: { seconds: m2.seconds, peakRssMiB: m2.peakRssMiB, log: join(cyDir, 'logs', `cycles-${variant}-run2.log`) },
      deterministicSameGpu: det,
    };
  }
}

// ------------------------------------------------------------------ pass extraction + decal
const passesArgs = [
  'bun', join(scriptDir, 'analyze-passes.ts'),
  '--neutral', neutralPath, '--rig', rigName,
  '--manifest', manifests.full.manifestPath, '--bake', lbResults.full.runs[0].bakePath,
  '--out-dir', join(workDir, 'passes'), '--passes', flags['passes'] ?? 'validity,sun-sdf,ao,indirect,sun-visibility,color,pos,nrm,flag',
];
if (decalsOn && manifests.room) {
  passesArgs.push('--decal', '--room-manifest', manifests.room.manifestPath, '--room-bake', lbResults.room.runs[0].bakePath);
}
runChecked(passesArgs, join(workDir, 'logs', 'analyze-passes.log'));
const passesJson = JSON.parse(readFileSync(join(workDir, 'passes', 'passes.json'), 'utf8'));

// ------------------------------------------------------------------ matched metrics
let errors: any = null;
if (runCycles && isProto && neutral.nodes.some((n: any) => n.name === 'floor') && neutral.nodes.some((n: any) => n.name === 'wall')) {
  const lbDec = await decodeBake(lbResults.full.runs[0].bakePath);
  const lbRoomDec = manifests.room ? await decodeBake(lbResults.room.runs[0].bakePath) : null;
  const lbScene = readLbscene(manifests.full.scenePath);
  const lbRoomScene = manifests.room ? readLbscene(manifests.room.scenePath) : null;
  const freshManifest = JSON.parse(readFileSync(manifests.full.manifestPath, 'utf8'));
  const cyFull = cyclesResults.full.result;
  const cyRoom = cyclesResults.room?.result;
  const cyDiffuse = readPfm(cyFull.passes.diffuse.file);
  const cyRoomDiffuse = cyRoom ? readPfm(cyRoom.passes.diffuse.file) : null;
  const rig = neutral.rigs[rigName];
  const sunDir = rig.sun.direction as Vec3;
  const sunIrr = rig.sun.irradiance as Rgb;
  const sdfRadius = lbDec.header.atlas.sdfRadius ?? 3;

  // map (node, material) -> scene mesh index
  const meshIndexFor = (nodeName: string, material: string) =>
    freshManifest.meshes.findIndex((m: any) => m.node === nodeName && m.material === material);
  const nodeByName = new Map<string, any>(neutral.nodes.map((n: any) => [n.name, n]));
  const primOf = (node: any, material: string) => node.primitives.find((p: any) => p.material === material);

  function samplePoint(nodeName: string, prim: any, tri: number, bary: Vec3) {
    const node = nodeByName.get(nodeName)!;
    const mi = meshIndexFor(nodeName, prim.material);
    if (mi < 0) return null;
    const normal = faceNormal(lbScene, mi, tri);
    const uvGltf = neutralTriAttributes(prim, tri, bary).uv!;
    const lbuv = lbUvAtBary(lbDec, lbScene, mi, tri, bary);
    if (!lbuv) return null;
    const info = freshManifest.meshes[mi];
    const albedo: Rgb = freshManifest.materials[info.materialIndex].albedo;
    const lb = lbTexelRadiance(lbDec, lbuv[0], lbuv[1], albedo, normal, sunDir, sunIrr, sdfRadius);
    // Cycles DIFFUSE bake returns light/π without the receiver albedo (production multiplies color * light).
    const cyLight = sampleCyclesPfm(cyDiffuse, uvGltf[0], uvGltf[1]);
    const cy: Rgb = [cyLight[0] * albedo[0], cyLight[1] * albedo[1], cyLight[2] * albedo[2]];
    return { lb, cy, normal, lbuv, uvGltf, albedo, mi, tri, bary, world: [
      prim.positions[tri * 9]! * bary[0] + prim.positions[tri * 9 + 3]! * bary[1] + prim.positions[tri * 9 + 6]! * bary[2],
      prim.positions[tri * 9 + 1]! * bary[0] + prim.positions[tri * 9 + 4]! * bary[1] + prim.positions[tri * 9 + 7]! * bary[2],
      prim.positions[tri * 9 + 2]! * bary[0] + prim.positions[tri * 9 + 5]! * bary[1] + prim.positions[tri * 9 + 8]! * bary[2],
    ] as Vec3 };
  }

  // sample a receiver quad on an axis-aligned plane via 2D barycentric search
  function sampleQuadSurface(nodeName: string, ia: 0 | 1 | 2, ib: 0 | 1 | 2, a0: number, a1: number, b0: number, b1: number, W: number, H: number) {
    const node = nodeByName.get(nodeName)!;
    const prim = node.primitives[0];
    const pos = prim.positions;
    const get2 = (tri: number, corner: number): [number, number] => {
      const base = tri * 9 + corner * 3;
      return [pos[base + ia], pos[base + ib]];
    };
    const triCount = prim.triangleCount;
    const lbMap = new Float32Array(W * H * 3);
    const cyMap = new Float32Array(W * H * 3);
    const lbArr: Rgb[] = [], cyArr: Rgb[] = [];
    const samplePts: any[] = [];
    for (let py = 0; py < H; py++) for (let px = 0; px < W; px++) {
      const a = a0 + (a1 - a0) * ((px + 0.5) / W);
      const b = b0 + (b1 - b0) * ((py + 0.5) / H);
      let found: { tri: number; bary: Vec3 } | null = null;
      for (let t = 0; t < triCount && !found; t++) {
        const A = get2(t, 0), B = get2(t, 1), C = get2(t, 2);
        const det = (B[1] - C[1]) * (A[0] - C[0]) + (C[0] - B[0]) * (A[1] - C[1]);
        if (Math.abs(det) < 1e-12) continue;
        const l0 = ((B[1] - C[1]) * (a - C[0]) + (C[0] - B[0]) * (b - C[1])) / det;
        const l1 = ((C[1] - A[1]) * (a - C[0]) + (A[0] - C[0]) * (b - C[1])) / det;
        const l2 = 1 - l0 - l1;
        if (l0 >= -1e-5 && l1 >= -1e-5 && l2 >= -1e-5) found = { tri: t, bary: [l0, l1, l2] };
      }
      if (!found) continue;
      const sp = samplePoint(nodeName, prim, found.tri, found.bary);
      if (!sp) continue;
      const idx = (py * W + px) * 3;
      lbMap[idx] = sp.lb[0]; lbMap[idx + 1] = sp.lb[1]; lbMap[idx + 2] = sp.lb[2];
      cyMap[idx] = sp.cy[0]; cyMap[idx + 1] = sp.cy[1]; cyMap[idx + 2] = sp.cy[2];
      lbArr.push(sp.lb); cyArr.push(sp.cy);
      samplePts.push({ x: px, y: py, ...sp });
    }
    return { W, H, lbMap, cyMap, lbArr, cyArr, samplePts };
  }

  const surfaceRes = 128;
  const floor = sampleQuadSurface('floor', 0, 2, -0.97, 0.97, -0.97, 0.97, surfaceRes, surfaceRes);
  const wall = sampleQuadSurface('wall', 0, 1, -0.97, 0.97, 0.03, 1.97, surfaceRes, surfaceRes);
  const surfaces = { floor, wall };
  const exposure = neutral.rigs[rigName].exposure ?? 1.1;
  const toDisplay = (v: Float32Array, w: number, h: number) => {
    const out = new Uint8Array(w * h * 3);
    for (let i = 0; i < w * h; i++) {
      for (let c = 0; c < 3; c++) {
        const disp = Math.pow(clamp01(1 - Math.exp(-exposure * v[i * 3 + c]!)), 1 / 2.2);
        out[i * 3 + c] = Math.round(disp * 255);
      }
    }
    return out;
  };
  const surfaceMetrics: Record<string, any> = {};
  for (const [name, s] of Object.entries(surfaces)) {
    writePfm(join(workDir, 'compare', `lb-${name}.pfm`), s.lbMap, s.W, s.H);
    writePfm(join(workDir, 'compare', `cycles-${name}.pfm`), s.cyMap, s.W, s.H);
    const lbPpm = join(workDir, 'compare', `lb-${name}.ppm`);
    const cyPpm = join(workDir, 'compare', `cycles-${name}.ppm`);
    writePpm(lbPpm, toDisplay(s.lbMap, s.W, s.H), s.W, s.H);
    writePpm(cyPpm, toDisplay(s.cyMap, s.W, s.H), s.W, s.H);
    // convert to PNG when ImageMagick is present
    spawnSync('magick', [lbPpm, join(workDir, 'compare', `lb-${name}.png`)], { encoding: 'utf8' });
    spawnSync('magick', [cyPpm, join(workDir, 'compare', `cycles-${name}.png`)], { encoding: 'utf8' });
    surfaceMetrics[name] = {
      pixels: s.lbArr.length, width: s.W, height: s.H,
      error: errorStats(s.lbArr, s.cyArr),
    };
  }
  const allLb = [...floor.lbArr, ...wall.lbArr];
  const allCy = [...floor.cyArr, ...wall.cyArr];
  const aggregate = errorStats(allLb, allCy);

  // companion/native pass comparisons on the same floor+wall pixel grids
  const comparePass = (lbPfmPath: string, cyPfmPath: string, cyclic: 'all' | 'comp') => {
    const lbPfm = readPfm(lbPfmPath), cyPfm = readPfm(cyPfmPath);
    const a: Rgb[] = [], b: Rgb[] = [];
    for (const s of Object.values(surfaces)) {
      for (const sp of s.samplePts as any[]) {
        if (sp.lbuv && sp.uvGltf) {
          const u = sp.lbuv[0], v = sp.lbuv[1];
          const lv: Rgb = [
            sampleArray(lbPfm.data, lbPfm.w, lbPfm.h, 3, 0, u, v),
            sampleArray(lbPfm.data, lbPfm.w, lbPfm.h, 3, 1, u, v),
            sampleArray(lbPfm.data, lbPfm.w, lbPfm.h, 3, 2, u, v),
          ];
          const cv = sampleCyclesPfm(cyPfm, sp.uvGltf[0], sp.uvGltf[1]);
          a.push(lv); b.push(cv);
        }
      }
    }
    return errorStats(a, b);
  };
  const passErrors: Record<string, any> = {};
  for (const pass of ['color', 'pos', 'nrm', 'flag', 'ao'] as const) {
    const lbPath = passesJson.passes[pass]?.file ?? (pass === 'ao' ? join(workDir, 'passes', 'ao.pfm') : null);
    const cyPath = cyFull.passes[pass]?.file;
    if (lbPath && cyPath && existsSync(lbPath) && existsSync(cyPath)) passErrors[pass] = comparePass(lbPath, cyPath, 'comp');
  }
  // LB AO comes from BC5 green (which includes aoStrength); convert to raw occlusion if analyze-passes output is absent.
  if (!passErrors.ao) {
    const aoData = new Float32Array(lbDec.width * lbDec.height * 3);
    const aoBake = freshManifest.settings?.bake ?? {};
    for (let i = 0; i < lbDec.width * lbDec.height; i++) {
      const g = lbDec.validity[i] ? lbRawOcclusion(lbDec.bc[i * 2 + 1]! / 255, aoBake) : 0;
      aoData[i * 3] = g; aoData[i * 3 + 1] = g; aoData[i * 3 + 2] = g;
    }
    writePfm(join(workDir, 'passes', 'ao-sampled.pfm'), aoData, lbDec.width, lbDec.height);
    if (cyFull.passes.ao?.file) passErrors.ao = comparePass(join(workDir, 'passes', 'ao-sampled.pfm'), cyFull.passes.ao.file, 'comp');
  }

  // decal dual-bake ratio comparison on the decal quad grid
  let decalRatio: any = null;
  if (decalsOn && lbRoomDec && lbRoomScene && cyRoomDiffuse) {
    const decalNode = neutral.nodes.find((n: any) => n.kind === 'decal');
    if (decalNode) {
      const node = decalNode;
      const prim = node.primitives[0];
      const rect = node.decal.rectGltf ?? node.decal.rect;
      const axes = node.decal.axesGltf ?? 'xz';
      const ia = axes === 'xz' ? 2 : 1; // b axis
      const a0 = rect[0], a1 = rect[1], b0 = rect[2], b1 = rect[3];
      const W = 96, H = 96;
      const pos = prim.positions;
      const get2 = (tri: number, corner: number): [number, number] => {
        const base = tri * 9 + corner * 3;
        return [pos[base + 0], pos[base + ia]];
      };
      const meshIdx = meshIndexFor(node.name, prim.material);
      const info = freshManifest.meshes[meshIdx];
      const albedo: Rgb = freshManifest.materials[info.materialIndex].albedo;
      const lbRatios: Rgb[] = [], cyRatios: Rgb[] = [];
      const lbFullL: Rgb[] = [], lbRoomL: Rgb[] = [];
      const cyFullL: Rgb[] = [], cyRoomL: Rgb[] = [];
      for (let py = 0; py < H; py++) for (let px = 0; px < W; px++) {
        const a = a0 + (a1 - a0) * ((px + 0.5) / W);
        const b = b0 + (b1 - b0) * ((py + 0.5) / H);
        let found: { tri: number; bary: Vec3 } | null = null;
        for (let t = 0; t < prim.triangleCount && !found; t++) {
          const A = get2(t, 0), B = get2(t, 1), C = get2(t, 2);
          const det = (B[1] - C[1]) * (A[0] - C[0]) + (C[0] - B[0]) * (A[1] - C[1]);
          if (Math.abs(det) < 1e-12) continue;
          const l0 = ((B[1] - C[1]) * (a - C[0]) + (C[0] - B[0]) * (b - C[1])) / det;
          const l1 = ((C[1] - A[1]) * (a - C[0]) + (A[0] - C[0]) * (b - C[1])) / det;
          const l2 = 1 - l0 - l1;
          if (l0 >= -1e-5 && l1 >= -1e-5 && l2 >= -1e-5) found = { tri: t, bary: [l0, l1, l2] };
        }
        if (!found) continue;
        const normal = faceNormal(lbScene, meshIdx, found.tri);
        const uvGltf = neutralTriAttributes(prim, found.tri, found.bary).uv!;
        const uvFull = lbUvAtBary(lbDec, lbScene, meshIdx, found.tri, found.bary);
        const uvRoom = lbUvAtBary(lbRoomDec!, lbRoomScene!, meshIdx, found.tri, found.bary);
        if (!uvFull || !uvRoom) continue;
        const lf = lbTexelRadiance(lbDec, uvFull[0], uvFull[1], albedo, normal, sunDir, sunIrr, sdfRadius);
        const lr = lbTexelRadiance(lbRoomDec!, uvRoom[0], uvRoom[1], albedo, normal, sunDir, sunIrr, sdfRadius);
        const cfL = sampleCyclesPfm(cyDiffuse, uvGltf[0], uvGltf[1]);
        const crL = sampleCyclesPfm(cyRoomDiffuse, uvGltf[0], uvGltf[1]);
        const cf: Rgb = [cfL[0] * albedo[0], cfL[1] * albedo[1], cfL[2] * albedo[2]];
        const cr: Rgb = [crL[0] * albedo[0], crL[1] * albedo[1], crL[2] * albedo[2]];
        const mean = (c: Rgb) => (c[0] + c[1] + c[2]) / 3;
        lbFullL.push(lf); lbRoomL.push(lr); cyFullL.push(cf); cyRoomL.push(cr);
        lbRatios.push([clamp01(mean(lf) / Math.max(1e-6, mean(lr))), 0, 0]);
        cyRatios.push([clamp01(mean(cf) / Math.max(1e-6, mean(cr))), 0, 0]);
      }
      decalRatio = {
        kind: 'raw-dual-bake-ratio',
        method: 'raw mean(LB full radiance)/mean(LB room radiance) vs mean(Cycles full light)/mean(Cycles room light) on the decal grid; no eps, 3-texel blur, border ramp or elliptic fade; not the companion decal texture (Cycles has no post-processed decal reference)',
        pixels: lbRatios.length,
        error: errorStats(lbRatios, cyRatios),
        lightbakerRatioStats: errorStats(lbRatios, lbRatios),
        cyclesRatioStats: errorStats(cyRatios, cyRatios),
        meanLbRatio: Number((lbRatios.reduce((s, v) => s + v[0]!, 0) / Math.max(1, lbRatios.length)).toFixed(5)),
        meanCyclesRatio: Number((cyRatios.reduce((s, v) => s + v[0]!, 0) / Math.max(1, cyRatios.length)).toFixed(5)),
        companionDecal: passesJson.decal,
      };
    }
  }

  errors = {
    method: 'world-space orthographic grid pixels; Lightbaker radiance = albedo/pi*(sunIrr*NdotL*SDF_shadow + indirect); Cycles = baked DIFFUSE direct+indirect PFM at same world points',
    surfaces: surfaceMetrics,
    aggregate,
    passErrors,
    decalRatio,
    limitations: [
      'Lightbaker sun visibility is reconstructed from the exported BC5 SDF; internal soft shadow fraction is not exported.',
      'Area/point lights are emissive panel/cube approximations in Lightbaker vs native Cycles lights.',
      'Cycles PFM values include OIDN RTLightmap; Lightbaker uses giFilter spatial smoothing on indirect only.',
      'Production semantic caveats: flat per-material albedo, no procedural wear/noise/edge textures, no AGX/post; raw linear radiance compared before tone mapping.',
      'Cycles AO uses the job sample count (64 in the prototype comparison) vs production AO_SAMPLES=128; Lightbaker AO was converted from BC5 green (1 - aoStrength*(1-raw)) to raw occlusion for comparison.',
      'decalRatio compares raw full/room dual-bake ratios before eps/blur/ramp/fade; it is not the post-processed companion decal output and Cycles has no decal reference.',
    ],
  };
}

// ------------------------------------------------------------------ report
const checks = {
  lightbakerSameGpuByteDeterministic: variants.every((v) => lbResults[v].deterministicSameGpu === true),
  lightbakerGpuAdapterStable: variants.every((v) => String(lbResults[v].gpu).startsWith('GPU:')),
  lightbakerGpuAdapter: lbResults.full?.gpu ?? null,
  cyclesSameGpuByteDeterministic: runCycles ? variants.map((v) => ({ variant: v, ...(cyclesResults[v]?.deterministicSameGpu ?? {}) })) : null,
  errorMetricsFinite: errors
    ? ['mae', 'rmse', 'lumMae', 'lumRmse', 'p95', 'lumP95'].every((k) => Number.isFinite(errors.aggregate[k]))
    : null,
  decalChartsIdentical: passesJson.decal ? passesJson.decal.chartsIdentical === true : null,
  decalFadeGltfCoordinates: neutral.passes?.fade?.coordinateSystem === 'gltf-y-up',
  emissionOnlyMaterialsBlack: Object.values(neutral.materials as Record<string, any>)
    .filter((m: any) => m.shaderType === 'emission' || m.name === 'screen')
    .every((m: any) => Array.isArray(m.albedo) && m.albedo.every((v: number) => v === 0)),
  companionPassesExact: errors?.passErrors
    ? ['color', 'pos', 'nrm', 'flag'].every((k) => !errors.passErrors[k] || (errors.passErrors[k].mae < 1e-4 && errors.passErrors[k].rmse < 1e-3))
    : null,
};
const report = {
  version: 1,
  checks,
  config,
  neutral: {
    path: neutralPath, bytes: readFileSync(neutralPath).byteLength, sha256: sha256File(neutralPath),
    nodes: neutral.nodes.length, receiverNodes: receiverNodes.length,
    triangles: neutral.nodes.reduce((n: number, node: any) => n + node.primitives.reduce((s: number, p: any) => s + p.triangleCount, 0), 0),
    receiverTriangles: receiverNodes.reduce((n: number, node: any) => n + node.primitives.reduce((s: number, p: any) => s + p.triangleCount, 0), 0),
    uv0Nodes: neutral.nodes.filter((n: any) => n.uv0).map((n: any) => n.name),
  },
  lightbaker: lbResults,
  cycles: cyclesResults,
  passes: passesJson,
  errors,
  artifacts: workDir,
};
writeFileSync(join(workDir, 'report.json'), JSON.stringify(report, null, 2) + '\n');

console.log(`[compare] report -> ${join(workDir, 'report.json')}`);
console.log(`[compare] checks: ${JSON.stringify(checks)}`);
for (const v of variants) {
  const r = lbResults[v];
  console.log(`[compare] LB ${v}: ${r.runs[0].seconds}s / ${r.runs[0].peakRssMiB} MiB, ${r.runs[0].bakeBytes} B, deterministic=${r.deterministicSameGpu}`);
  if (cyclesResults[v]) {
    const c = cyclesResults[v];
    console.log(`[compare] Cycles ${v}: ${c.seconds}s / ${c.peakRssMiB} MiB, device=${c.result.device}, deterministic=${c.deterministicSameGpu.equal}`);
  }
}
if (errors) {
  console.log(`[compare] matched aggregate error: MAE ${errors.aggregate.mae}, RMSE ${errors.aggregate.rmse}, lumMAE ${errors.aggregate.lumMae}, lumP95 ${errors.aggregate.lumP95}, corr ${errors.aggregate.corr}`);
  console.log(`[compare] floor MAE ${errors.surfaces.floor.error.mae}, wall MAE ${errors.surfaces.wall.error.mae}`);
  if (errors.decalRatio) console.log(`[compare] raw decal dual-bake ratio MAE ${errors.decalRatio.error.mae}, LB mean ${errors.decalRatio.meanLbRatio}, Cycles mean ${errors.decalRatio.meanCyclesRatio}`);
}
