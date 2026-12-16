// Bounded production parity run: Lightbaker full/room/wall vs matched Cycles reference from the
// same regenerated neutral scene (production UV0 unwrap + decal/legcol metadata).
// Usage:
//   bun scripts/experiments/lightbaker-pipeline/production-parity.ts \
//     --work-dir experiments/artifacts/lightbaker-pipeline/production-parity \
//     --neutral <neutral.json> [--rigs day,night] [--cycles on|off]
import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import {
  LB_BIN, LB_SRC, clamp01, decodeBake, errorStats, faceNormal, lbRawOcclusion, lbTexelRadiance,
  lbUvAtBary, neutralTriAttributes, readLbscene, readPfm, requireLightbakerBin, requireLightbakerSrc,
  sampleArray, sampleCyclesPfm, sha256File, writePfm, writePpm, type Rgb, type Vec3,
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
const repoRoot = resolve(scriptDir, '../../..');
const workDir = resolve(flags['work-dir'] ?? 'experiments/artifacts/lightbaker-pipeline/production-parity');
mkdirSync(workDir, { recursive: true });
if (!flags.neutral) throw new Error('--neutral <neutral.json> is required');
const neutralPath = resolve(flags.neutral);
const lbBin = requireLightbakerBin();
requireLightbakerSrc();
const blenderEnv = process.env.BLENDER_SYSTEM_PYTHON ? { BLENDER_SYSTEM_PYTHON: process.env.BLENDER_SYSTEM_PYTHON } : undefined;
const rigs = (flags.rigs ?? 'day,night').split(',').map((s) => s.trim()).filter(Boolean);
const runCycles = (flags.cycles ?? 'on') !== 'off';
const strict = flags.strict === 'true' || flags.strict === '1';
const lbOpts = {
  tpm: Number(flags['lb-texels-per-meter'] ?? 352),
  tile: Number(flags['lb-tile-size'] ?? 6),
  angle: Number(flags['lb-chart-angle'] ?? 66),
  pad: Number(flags['lb-padding'] ?? 2),
  atlas: Number(flags['lb-atlas-width'] ?? 4096),
  sun: Number(flags['lb-sun-samples'] ?? 16),
  ao: Number(flags['lb-ao-rays'] ?? 128),
  gi: Number(flags['lb-gi-rays'] ?? 768),
  bounces: Number(flags['lb-bounces'] ?? 3),
  giFilter: Number(flags['lb-gi-filter'] ?? 2),
};
const cyOpts = {
  samples: Number(flags['cycles-samples'] ?? 32),
  aoSamples: Number(flags['cycles-ao-samples'] ?? 128),
  bounces: Number(flags['cycles-bounces'] ?? 3),
  resolution: Number(flags['cycles-resolution'] ?? 512),
  denoise: flags['cycles-denoise'] ?? 'on',
  device: flags['cycles-device'] ?? 'GPU',
};
const neutral = JSON.parse(readFileSync(neutralPath, 'utf8'));
const variants = ['full', 'room', 'wall'] as const;
type Variant = typeof variants[number];

function runChecked(cmd: string[], logPath?: string, env?: Record<string, string>, allowFail = false) {
  const res = spawnSync(cmd[0]!, cmd.slice(1), {
    cwd: repoRoot, env: { ...process.env, ...env }, maxBuffer: 256 * 1024 * 1024, encoding: 'utf8',
  });
  if (logPath) { mkdirSync(resolve(logPath, '..'), { recursive: true }); writeFileSync(logPath, (res.stdout ?? '') + (res.stderr ?? '')); }
  if (res.status !== 0 && !allowFail) {
    throw new Error(`command failed (${res.status}): ${cmd.join(' ')}\n${(res.stderr ?? '').slice(-3000)}`);
  }
  return { stdout: res.stdout ?? '', stderr: res.stderr ?? '', status: res.status ?? 1 };
}

function measure(cmd: string[], logPath: string, env?: Record<string, string>) {
  mkdirSync(resolve(logPath, '..'), { recursive: true });
  const res = spawnSync('python3', [join(scriptDir, 'measure.py'), logPath, '--', ...cmd], {
    cwd: repoRoot, env: { ...process.env, ...env }, maxBuffer: 64 * 1024 * 1024, encoding: 'utf8',
  });
  const log = existsSync(logPath) ? readFileSync(logPath, 'utf8') : '';
  if (res.status !== 0) throw new Error(`measure failed (${res.status}): ${cmd.join(' ')}\n${log.slice(-2000)}`);
  const lines = (res.stdout ?? '').trim().split('\n').filter(Boolean);
  const last = lines[lines.length - 1] ?? '{}';
  return { ...JSON.parse(last), logText: log };
}

function variantSuffix(v: Variant) { return v === 'full' ? '' : `-${v}`; }

function parseLbLog(log: string) {
  const gpu = log.split('\n').find((l) => l.startsWith('GPU:')) ?? '';
  const head = log.match(/(\d+) triangles, (\d+) charts in (\d+) tiles, atlas (\d+)x(\d+)/);
  const charts = log.match(/charts baked: (\d+), without a texel: (\d+), all inside solids: (\d+)/);
  const tiles = log.match(/(\d+) of (\d+) tiles baked, ([\d.]+) s/);
  return {
    gpu,
    triangles: head ? Number(head[1]) : null,
    charts: head ? Number(head[2]) : null,
    tiles: head ? Number(head[3]) : null,
    atlas: head ? `${head[4]}x${head[5]}` : null,
    chartsWithoutTexels: charts ? Number(charts[2]) : null,
    chartsAllInsideSolids: charts ? Number(charts[3]) : null,
    tilesBaked: tiles ? `${tiles[1]}/${tiles[2]}` : null,
    bakeSecondsLog: tiles ? Number(tiles[3]) : null,
    warnings: log.split('\n').map((l) => l.trim()).filter((l) => l.startsWith('warning:')),
  };
}

const config = {
  neutralPath, neutralSha256: sha256File(neutralPath), neutralBytes: readFileSync(neutralPath).byteLength,
  rigs, lightbaker: { binary: lbBin, src: LB_SRC, ...lbOpts },
  cycles: runCycles ? { ...cyOpts } : null,
};

const lbDir = join(workDir, 'lb');
const cyDir = join(workDir, 'cycles');
mkdirSync(lbDir, { recursive: true });
if (runCycles) mkdirSync(cyDir, { recursive: true });

const rigRuns: Record<string, any> = {};
for (const rig of rigs) {
  const entry: any = { rig, variants: {}, analyze: null };
  for (const variant of variants) {
    const extra = variant === 'full' ? [] : ['--variant', variant];
    runChecked([
      'bun', join(scriptDir, 'adapter.ts'), 'lb', '--neutral', neutralPath, '--rig', rig, '--out-dir', lbDir,
      '--texels-per-meter', String(lbOpts.tpm), '--tile-size', String(lbOpts.tile),
      '--chart-angle', String(lbOpts.angle), '--padding', String(lbOpts.pad),
      '--atlas-width', String(lbOpts.atlas), '--sun-samples', String(lbOpts.sun),
      '--ao-rays', String(lbOpts.ao), '--gi-rays', String(lbOpts.gi),
      '--bounces', String(lbOpts.bounces), '--gi-filter', String(lbOpts.giFilter), ...extra,
    ], join(workDir, 'logs', `adapter-lb-${rig}-${variant}.log`));
    const manifestPath = join(lbDir, `lb-manifest-${rig}${variantSuffix(variant)}.json`);
    const manifest = JSON.parse(readFileSync(manifestPath, 'utf8'));
    const scenePath = manifest.scene;
    const outDir = join(lbDir, `baked-${rig}-${variant}`);
    mkdirSync(outDir, { recursive: true });
    const logPath = join(lbDir, 'logs', `lb-${rig}-${variant}.log`);
    const m = measure([lbBin, scenePath, '--out', outDir], logPath);
    const bakePath = join(outDir, `${scenePath.split('/').pop()!.replace(/\.lbscene$/, '')}.lbake`);
    if (!existsSync(bakePath)) throw new Error(`missing Lightbaker bake: ${bakePath}\n${m.logText.slice(-1500)}`);
    const logParsed = parseLbLog(m.logText);
    entry.variants[variant] = {
      manifestPath, manifest, scenePath, sceneBytes: manifest.sceneBytes, sceneSha256: manifest.sceneSha256,
      bakePath, bakeBytes: readFileSync(bakePath).byteLength, bakeSha256: sha256File(bakePath),
      seconds: m.seconds, peakRssMiB: m.peakRssMiB, exitCode: m.exitCode, logPath, log: logParsed,
      sceneTris: manifest.meshes.reduce((s: number, x: any) => s + x.triangles, 0),
      lightPanels: manifest.lightPanels, skipped: manifest.skipped,
      uvLimits: manifest.uvLimits,
    };
  }

  if (runCycles) {
    const cyclesVariants: Record<string, any> = {};
    for (const variant of variants) {
      const extra = variant === 'full' ? [] : ['--variant', variant];
      const passes = variant === 'room' ? 'diffuse,ao,color,pos,flag,nrm' : 'diffuse';
      runChecked([
        'bun', join(scriptDir, 'adapter.ts'), 'cycles', '--neutral', neutralPath, '--rig', rig,
        '--out-dir', cyDir, '--samples', String(cyOpts.samples), '--ao-samples', String(cyOpts.aoSamples),
        '--bounces', String(cyOpts.bounces), '--resolution', String(cyOpts.resolution),
        '--denoise', cyOpts.denoise, '--device', cyOpts.device, '--passes', passes, ...extra,
      ], join(workDir, 'logs', `adapter-cycles-${rig}-${variant}.log`));
      const jobPath = join(cyDir, `cycles-${rig}${variantSuffix(variant)}.json`);
      const logPath = join(cyDir, 'logs', `cycles-${rig}-${variant}.log`);
      const m = measure(['blender', '-b', '--factory-startup', '-P', join(scriptDir, 'cycles-reference.py'), '--', '--job', jobPath],
        logPath, blenderEnv);
      const resultPath = join(cyDir, `cycles-result-${rig}-${variant}.json`);
      if (!existsSync(resultPath)) throw new Error(`missing Cycles result: ${resultPath}\n${m.logText.slice(-2000)}`);
      const result = JSON.parse(readFileSync(resultPath, 'utf8'));
      const passFiles: Record<string, any> = {};
      for (const [name, info] of Object.entries(result.passes as Record<string, any>)) {
        const file = info.file;
        passFiles[name] = { ...info, bytes: existsSync(file) ? readFileSync(file).byteLength : null, sha256: existsSync(file) ? sha256File(file) : null };
      }
      cyclesVariants[variant] = {
        jobPath, resultPath, logPath, seconds: m.seconds, peakRssMiB: m.peakRssMiB,
        exitCode: m.exitCode, result: { ...result, passes: passFiles },
      };
    }
    entry.cycles = cyclesVariants;
  }

  const passesArgs = [
    'bun', join(scriptDir, 'analyze-passes.ts'), '--neutral', neutralPath, '--rig', rig,
    '--manifest', entry.variants.full.manifestPath, '--bake', entry.variants.full.bakePath,
    '--out-dir', join(workDir, `passes-${rig}`),
    '--passes', 'validity,sun-sdf,ao,indirect,sun-visibility,color,pos,nrm,flag',
    '--decal', '--room-manifest', entry.variants.room.manifestPath, '--room-bake', entry.variants.room.bakePath,
    '--wall-manifest', entry.variants.wall.manifestPath, '--wall-bake', entry.variants.wall.bakePath,
  ];
  runChecked(passesArgs, join(workDir, 'logs', `analyze-${rig}.log`));
  entry.analyze = JSON.parse(readFileSync(join(workDir, `passes-${rig}`, 'passes.json'), 'utf8'));
  // Avoid duplicating huge manifest/log objects in report.json.
  for (const v of variants) {
    delete entry.variants[v].manifest;
    delete entry.variants[v].logPath;
  }
  rigRuns[rig] = entry;
}

// ------------------------------------------------------------------ UV coverage
function uvStats() {
  let triangles = 0, trianglesWithUv = 0, uvArea = 0, outOfRange = 0, degenerate = 0;
  const nodes: Record<string, any> = {};
  for (const node of neutral.nodes) {
    if (!node.receiver) continue;
    let nTris = 0, nUvTris = 0, nArea = 0, nOut = 0, nDeg = 0;
    for (const prim of node.primitives) {
      nTris += prim.triangleCount;
      if (!prim.uv0) continue;
      nUvTris += prim.triangleCount;
      for (let t = 0; t < prim.triangleCount; t++) {
        const b = t * 6;
        const u0 = prim.uv0[b]!, v0 = prim.uv0[b + 1]!, u1 = prim.uv0[b + 2]!, v1 = prim.uv0[b + 3]!, u2 = prim.uv0[b + 4]!, v2 = prim.uv0[b + 5]!;
        if ([u0, v0, u1, v1, u2, v2].some((x) => x < 0 || x > 1 || !Number.isFinite(x))) nOut++;
        const area = 0.5 * Math.abs((u1 - u0) * (v2 - v0) - (u2 - u0) * (v1 - v0));
        if (area < 1e-12) nDeg++;
        nArea += area;
      }
    }
    nodes[node.name] = {
      triangles: nTris, trianglesWithUv: nUvTris, uvArea: Number(nArea.toFixed(6)),
      outOfRangeCorners: nOut, degenerateTriangles: nDeg, uv0: !!node.uv0,
    };
    triangles += nTris; trianglesWithUv += nUvTris; uvArea += nArea; outOfRange += nOut; degenerate += nDeg;
  }
  return {
    receiverNodes: Object.keys(nodes).length,
    receiverNodesWithUv0: Object.values(nodes).filter((n: any) => n.uv0).length,
    receiverTriangles: triangles, receiverTrianglesWithUv0: trianglesWithUv,
    uvAreaSum: Number(uvArea.toFixed(6)), outOfRangeCorners: outOfRange, degenerateTriangles: degenerate,
    nodes,
  };
}
const uvCoverage = uvStats();

// ------------------------------------------------------------------ metrics
function sampleSurfaceGrid(
  neutralScene: any, nodeName: string, material: string, ia: 0 | 1 | 2, ib: 0 | 1 | 2,
  a0: number, a1: number, b0: number, b1: number, W: number, H: number,
  filterTri?: (tri: number) => boolean,
) {
  const node = neutralScene.nodes.find((n: any) => n.name === nodeName);
  if (!node) return null;
  const prim = node.primitives.find((p: any) => p.material === material);
  if (!prim) return null;
  const pos = prim.positions;
  const get2 = (tri: number, corner: number): [number, number] => {
    const base = tri * 9 + corner * 3;
    return [pos[base + ia]!, pos[base + ib]!];
  };
  const tris: number[] = [];
  for (let t = 0; t < prim.triangleCount; t++) if (!filterTri || filterTri(t)) tris.push(t);
  const out: { px: number; py: number; tri: number; bary: Vec3; uv: [number, number]; world: Vec3 }[] = [];
  for (let py = 0; py < H; py++) for (let px = 0; px < W; px++) {
    const a = a0 + (a1 - a0) * ((px + 0.5) / W);
    const b = b0 + (b1 - b0) * ((py + 0.5) / H);
    let found: { tri: number; bary: Vec3 } | null = null;
    for (const t of tris) {
      const A = get2(t, 0), B = get2(t, 1), C = get2(t, 2);
      const det = (B[1] - C[1]) * (A[0] - C[0]) + (C[0] - B[0]) * (A[1] - C[1]);
      if (Math.abs(det) < 1e-12) continue;
      const l0 = ((B[1] - C[1]) * (a - C[0]) + (C[0] - B[0]) * (b - C[1])) / det;
      const l1 = ((C[1] - A[1]) * (a - C[0]) + (A[0] - C[0]) * (b - C[1])) / det;
      const l2 = 1 - l0 - l1;
      if (l0 >= -1e-5 && l1 >= -1e-5 && l2 >= -1e-5) { found = { tri: t, bary: [l0, l1, l2] }; break; }
    }
    if (!found) continue;
    const uv = neutralTriAttributes(prim, found.tri, found.bary).uv;
    if (!uv) continue;
    const base = found.tri * 9;
    const p = prim.positions;
    const world: Vec3 = [
      p[base]! * found.bary[0] + p[base + 3]! * found.bary[1] + p[base + 6]! * found.bary[2],
      p[base + 1]! * found.bary[0] + p[base + 4]! * found.bary[1] + p[base + 7]! * found.bary[2],
      p[base + 2]! * found.bary[0] + p[base + 5]! * found.bary[1] + p[base + 8]! * found.bary[2],
    ];
    out.push({ px, py, tri: found.tri, bary: found.bary, uv, world });
  }
  return out;
}

async function metricsForRig(rig: string, run: any) {
  if (!runCycles) return null;
  const outDir = join(workDir, 'compare', rig);
  mkdirSync(outDir, { recursive: true });
  const lbManifests: Record<Variant, any> = { full: null, room: null, wall: null };
  const lbFiles: Record<Variant, string> = { full: '', room: '', wall: '' };
  for (const v of variants) {
    const r = run.variants[v];
    // manifest was stripped from report copy; reload from disk.
    lbManifests[v] = JSON.parse(readFileSync(join(lbDir, `lb-manifest-${rig}${variantSuffix(v)}.json`), 'utf8'));
    lbFiles[v] = join(lbDir, `baked-${rig}-${v}`, `${lbManifests[v].scene.split('/').pop()!.replace(/\.lbscene$/, '')}.lbake`);
  }
  const lbDec = { full: await decodeBake(lbFiles.full), room: await decodeBake(lbFiles.room), wall: await decodeBake(lbFiles.wall) };
  const lbScene = {
    full: readLbscene(lbManifests.full.scene), room: readLbscene(lbManifests.room.scene), wall: readLbscene(lbManifests.wall.scene),
  };
  const cy = run.cycles;
  const cyPfm = {
    fullDiffuse: readPfm(cy.full.result.passes.diffuse.file),
    roomDiffuse: readPfm(cy.room.result.passes.diffuse.file),
    wallDiffuse: readPfm(cy.wall.result.passes.diffuse.file),
    roomAo: readPfm(cy.room.result.passes.ao.file),
    passes: Object.fromEntries(['color', 'pos', 'nrm', 'flag'].map((p) => [p, readPfm(cy.room.result.passes[p].file)])),
  } as any;
  const passesJson = run.analyze;
  const passPfm: Record<string, any> = {};
  for (const p of ['color', 'pos', 'nrm', 'flag']) {
    const f = passesJson.passes[p]?.file;
    if (f && existsSync(f)) passPfm[p] = readPfm(f);
  }
  const rigCfg = neutral.rigs[rig];
  const sunDir = rigCfg.sun.direction as Vec3;
  const sunIrr = rigCfg.sun.irradiance as Rgb;
  const sdfRadius = lbDec.full.header.atlas.sdfRadius ?? 3;
  const meshInfo = (manifest: any, nodeName: string, material: string) =>
    manifest.meshes.find((m: any) => m.node === nodeName && m.material === material);
  const meshIndex = (manifest: any, nodeName: string, material: string) =>
    manifest.meshes.findIndex((m: any) => m.node === nodeName && m.material === material);
  const albedoOf = (manifest: any, info: any): Rgb => manifest.materials[info.materialIndex].albedo;
  const nodeByName = new Map<string, any>(neutral.nodes.map((n: any) => [n.name, n]));

  function sampleSurface(nodeName: string, material: string, ia: 0 | 1 | 2, ib: 0 | 1 | 2,
    a0: number, a1: number, b0: number, b1: number, W: number, H: number, filterTri?: (tri: number) => boolean) {
    const grid = sampleSurfaceGrid(neutral, nodeName, material, ia, ib, a0, a1, b0, b1, W, H, filterTri);
    if (!grid) return null;
    const miFull = meshIndex(lbManifests.full, nodeName, material);
    const miRoom = meshIndex(lbManifests.room, nodeName, material);
    const infoFull = meshInfo(lbManifests.full, nodeName, material);
    const infoRoom = meshInfo(lbManifests.room, nodeName, material);
    const albedo = albedoOf(lbManifests.full, infoFull);
    const albedoRoom = albedoOf(lbManifests.room, infoRoom);
    const lbArr: Rgb[] = [], cyArr: Rgb[] = [];
    const aoLb: Rgb[] = [], aoCy: Rgb[] = [];
    const compLb: Record<string, Rgb[]> = { color: [], pos: [], nrm: [], flag: [] };
    const compCy: Record<string, Rgb[]> = { color: [], pos: [], nrm: [], flag: [] };
    const lbMap = new Float32Array(W * H * 3), cyMap = new Float32Array(W * H * 3);
    for (const s of grid) {
      const normal = faceNormal(lbScene.room, miRoom, s.tri);
      const uvFull = lbUvAtBary(lbDec.full, lbScene.full, miFull, s.tri, s.bary);
      const uvRoom = lbUvAtBary(lbDec.room, lbScene.room, miRoom, s.tri, s.bary);
      if (!uvFull || !uvRoom) continue;
      const l = lbTexelRadiance(lbDec.room, uvRoom[0], uvRoom[1], albedoRoom, normal, sunDir, sunIrr, sdfRadius);
      const cyL = sampleCyclesPfm(cyPfm.roomDiffuse, s.uv[0], s.uv[1]);
      const c: Rgb = [cyL[0] * albedo[0], cyL[1] * albedo[1], cyL[2] * albedo[2]];
      lbArr.push(l); cyArr.push(c);
      const idx = (s.py * W + s.px) * 3;
      lbMap[idx] = l[0]; lbMap[idx + 1] = l[1]; lbMap[idx + 2] = l[2];
      cyMap[idx] = c[0]; cyMap[idx + 1] = c[1]; cyMap[idx + 2] = c[2];
      const lbAoVal = lbRawOcclusion(sampleArray(lbDec.room.bc, lbDec.room.width, lbDec.room.height, 2, 1, uvRoom[0], uvRoom[1]) / 255, lbManifests.room.settings.bake);
      const cyAoVal = sampleCyclesPfm(cyPfm.roomAo, s.uv[0], s.uv[1])[0];
      aoLb.push([lbAoVal, lbAoVal, lbAoVal]); aoCy.push([cyAoVal, cyAoVal, cyAoVal]);
      for (const p of ['color', 'pos', 'nrm', 'flag'] as const) {
        if (!passPfm[p]) continue;
        const lv: Rgb = [
          sampleArray(passPfm[p].data, passPfm[p].w, passPfm[p].h, 3, 0, uvFull[0], uvFull[1]),
          sampleArray(passPfm[p].data, passPfm[p].w, passPfm[p].h, 3, 1, uvFull[0], uvFull[1]),
          sampleArray(passPfm[p].data, passPfm[p].w, passPfm[p].h, 3, 2, uvFull[0], uvFull[1]),
        ];
        compLb[p]!.push(lv); compCy[p]!.push(sampleCyclesPfm(cyPfm.passes[p], s.uv[0], s.uv[1]));
      }
    }
    writePfm(join(outDir, `lb-${nodeName}-${material}.pfm`), lbMap, W, H);
    writePfm(join(outDir, `cycles-${nodeName}-${material}.pfm`), cyMap, W, H);
    const toDisplay = (v: Float32Array) => {
      const rgb = new Uint8Array(W * H * 3);
      const exposure = rigCfg.exposure ?? 1.1;
      for (let i = 0; i < W * H; i++) for (let c = 0; c < 3; c++) {
        rgb[i * 3 + c] = Math.round(Math.pow(clamp01(1 - Math.exp(-exposure * v[i * 3 + c]!)), 1 / 2.2) * 255);
      }
      return rgb;
    };
    const lbPpm = join(outDir, `lb-${nodeName}-${material}.ppm`);
    const cyPpm = join(outDir, `cycles-${nodeName}-${material}.ppm`);
    writePpm(lbPpm, toDisplay(lbMap), W, H);
    writePpm(cyPpm, toDisplay(cyMap), W, H);
    spawnSync('magick', [lbPpm, join(outDir, `lb-${nodeName}-${material}.png`)], { encoding: 'utf8' });
    spawnSync('magick', [cyPpm, join(outDir, `cycles-${nodeName}-${material}.png`)], { encoding: 'utf8' });
    return {
      pixels: lbArr.length, width: W, height: H,
      error: errorStats(lbArr, cyArr),
      aoError: errorStats(aoLb, aoCy),
      companionPassErrors: Object.fromEntries(Object.keys(compLb).map((p) => [p, errorStats(compLb[p]!, compCy[p]!)])),
      means: {
        lbLum: Number((lbArr.reduce((s, c) => s + 0.2126 * c[0] + 0.7152 * c[1] + 0.0722 * c[2], 0) / Math.max(1, lbArr.length)).toFixed(6)),
        cyLum: Number((cyArr.reduce((s, c) => s + 0.2126 * c[0] + 0.7152 * c[1] + 0.0722 * c[2], 0) / Math.max(1, cyArr.length)).toFixed(6)),
      },
    };
  }

  const floor = sampleSurface('static', 'floor', 0, 2, -1.0, 1.15, -0.15, 0.75, 64, 64);
  const wall = sampleSurface('static', 'wall', 0, 1, -1.0, 1.15, 0.15, 1.75, 64, 64,
    (t) => {
      const prim = nodeByName.get('static')!.primitives.find((p: any) => p.material === 'wall');
      for (let k = 0; k < 3; k++) {
        if (Math.abs(prim.positions[t * 9 + k * 3 + 2]! - (-0.35)) > 1e-4) return false;
      }
      return true;
    });

  // raw dual-bake decal ratio on both production decals
  function sampleDecal(nodeName: string) {
    const node = nodeByName.get(nodeName);
    if (!node?.decal) return null;
    const prim = node.primitives[0];
    const d = node.decal;
    const rect = d.rectGltf ?? d.rect;
    const axes = d.axesGltf ?? (d.axes === 'xy' ? 'xz' : 'xy');
    const ib: 0 | 1 | 2 = axes === 'xz' ? 2 : 1;
    const W = 64, H = 64;
    const grid = sampleSurfaceGrid(neutral, nodeName, prim.material, 0, ib, rect[0], rect[1], rect[2], rect[3], W, H);
    const miFull = meshIndex(lbManifests.full, nodeName, prim.material);
    const miRoom = meshIndex(lbManifests.room, nodeName, prim.material);
    const infoFull = meshInfo(lbManifests.full, nodeName, prim.material);
    const infoRoom = meshInfo(lbManifests.room, nodeName, prim.material);
    const albedoFull = albedoOf(lbManifests.full, infoFull);
    const albedoRoom = albedoOf(lbManifests.room, infoRoom);
    const lbRatios: Rgb[] = [], cyRatios: Rgb[] = [];
    const lbFullL: Rgb[] = [], lbRoomL: Rgb[] = [], cyFullL: Rgb[] = [], cyRoomL: Rgb[] = [];
    const lbMap = new Float32Array(W * H * 3), cyMap = new Float32Array(W * H * 3);
    let missing = 0;
    for (const s of grid ?? []) {
      const normal = faceNormal(lbScene.full, miFull, s.tri);
      const uvFull = lbUvAtBary(lbDec.full, lbScene.full, miFull, s.tri, s.bary);
      const uvRoom = lbUvAtBary(lbDec.room, lbScene.room, miRoom, s.tri, s.bary);
      if (!uvFull || !uvRoom) { missing++; continue; }
      const lf = lbTexelRadiance(lbDec.full, uvFull[0], uvFull[1], albedoFull, normal, sunDir, sunIrr, sdfRadius);
      const lr = lbTexelRadiance(lbDec.room, uvRoom[0], uvRoom[1], albedoRoom, normal, sunDir, sunIrr, sdfRadius);
      const cfL = sampleCyclesPfm(cyPfm.fullDiffuse, s.uv[0], s.uv[1]);
      const crL = sampleCyclesPfm(cyPfm.roomDiffuse, s.uv[0], s.uv[1]);
      const cf: Rgb = [cfL[0] * albedoFull[0], cfL[1] * albedoFull[1], cfL[2] * albedoFull[2]];
      const cr: Rgb = [crL[0] * albedoRoom[0], crL[1] * albedoRoom[1], crL[2] * albedoRoom[2]];
      const mean = (c: Rgb) => (c[0] + c[1] + c[2]) / 3;
      const lbR = clamp01(mean(lf) / Math.max(1e-6, mean(lr)));
      const cyR = clamp01(mean(cf) / Math.max(1e-6, mean(cr)));
      lbRatios.push([lbR, 0, 0]); cyRatios.push([cyR, 0, 0]);
      lbFullL.push(lf); lbRoomL.push(lr); cyFullL.push(cf); cyRoomL.push(cr);
      const idx = (s.py * W + s.px) * 3;
      lbMap[idx] = lbR; lbMap[idx + 1] = lbR; lbMap[idx + 2] = lbR;
      cyMap[idx] = cyR; cyMap[idx + 1] = cyR; cyMap[idx + 2] = cyR;
    }
    writePfm(join(outDir, `${nodeName}-lb-ratio.pfm`), lbMap, W, H);
    writePfm(join(outDir, `${nodeName}-cycles-ratio.pfm`), cyMap, W, H);
    const meanOf = (arr: Rgb[], c: number) => Number((arr.reduce((s, v) => s + v[c]!, 0) / Math.max(1, arr.length)).toFixed(6));
    return {
      kind: 'raw-dual-bake-ratio',
      node: nodeName, axesGltf: axes, pixels: lbRatios.length, missing,
      error: errorStats(lbRatios, cyRatios),
      meanLbRatio: meanOf(lbRatios, 0), meanCyclesRatio: meanOf(cyRatios, 0),
      meanLbFullLum: Number(((lbFullL.reduce((s, v) => s + v[0] + v[1] + v[2], 0) / Math.max(1, lbFullL.length * 3))).toFixed(6)),
      meanLbRoomLum: Number(((lbRoomL.reduce((s, v) => s + v[0] + v[1] + v[2], 0) / Math.max(1, lbRoomL.length * 3))).toFixed(6)),
      meanCyclesFullLum: Number(((cyFullL.reduce((s, v) => s + v[0] + v[1] + v[2], 0) / Math.max(1, cyFullL.length * 3))).toFixed(6)),
      meanCyclesRoomLum: Number(((cyRoomL.reduce((s, v) => s + v[0] + v[1] + v[2], 0) / Math.max(1, cyRoomL.length * 3))).toFixed(6)),
      companion: passesJson.decal?.decals?.[nodeName] ?? null,
    };
  }
  const decals = {
    shadow_floor: sampleDecal('shadow_floor'),
    shadow_wall: sampleDecal('shadow_wall'),
  };

  const aggregateSources = [
    ...(floor ? [floor] : []), ...(wall ? [wall] : []),
  ];
  return {
    method: 'room-surface grids (static floor/back wall) and decal grids at matched world points; Lightbaker room radiance = albedo/pi*(sunIrr*NdotL*SDF+indirect), Cycles = baked DIFFUSE room PFM * albedo; raw decal ratio has no eps/blur/ramp/fade',
    surfaces: { floor, wall },
    decals,
    aggregateLum: {
      lbLum: Number((aggregateSources.reduce((s, x) => s + (x!.means.lbLum), 0) / Math.max(1, aggregateSources.length)).toFixed(6)),
      cyLum: Number((aggregateSources.reduce((s, x) => s + (x!.means.cyLum), 0) / Math.max(1, aggregateSources.length)).toFixed(6)),
    },
  };
}

const results: Record<string, any> = {};
for (const rig of rigs) {
  results[rig] = { lightbaker: rigRuns[rig], metrics: await metricsForRig(rig, rigRuns[rig]) };
}

// Aggregate companion pass errors across rigs/surfaces from stored sample pairs is not available
// after serialization; re-compute compactly from the per-surface error stats? Keep per-surface.

// ------------------------------------------------------------------ checks
const analyzeByRig = Object.fromEntries(rigs.map((r) => [r, rigRuns[r].analyze]));
const allReceiversHaveUv0 = neutral.nodes.filter((n: any) => n.receiver).every((n: any) => n.uv0 && n.primitives.every((p: any) => p.uv0 !== undefined));
const shadowWallNeutral = neutral.nodes.find((n: any) => n.name === 'shadow_wall');
const checks = {
  neutralAllReceiversHaveUv0: allReceiversHaveUv0,
  shadowWallIsReceiver: !!shadowWallNeutral?.receiver && shadowWallNeutral?.kind === 'decal',
  shadowWallInCyclesRoomTargets: runCycles
    ? rigs.every((r) => (rigRuns[r].cycles.room.result.receiverTargets ?? []).includes('shadow_wall')) : null,
  shadowWallInLightbakerRoomAnalyze: rigs.every((r) => {
    const d = analyzeByRig[r].decal?.decals?.shadow_wall;
    return !!d && d.texels > 0 && d.axesGltf === 'xy' && d.den === 'wall' && d.extendDown === true;
  }),
  decalChartsIdenticalFullRoom: rigs.every((r) => analyzeByRig[r].decal?.chartsIdentical === true),
  decalFadeGltfCoordinates: neutral.passes?.fade?.coordinateSystem === 'gltf-y-up',
  decalCompanionBothDecals: rigs.every((r) => {
    const d = analyzeByRig[r].decal?.decals;
    return !!d && d.shadow_floor?.texels > 0 && d.shadow_wall?.texels > 0;
  }),
  lightbakerValidityCoverage: rigs.every((r) => {
    const c = analyzeByRig[r].validity?.coverage;
    return Number.isFinite(c) && c > 0.2 && c < 0.95;
  }),
  lightbakerWarningsRecorded: rigs.every((r) => variants.every((v) => Array.isArray(rigRuns[r].variants[v].log.warnings))),
  lightbakerGpuAdapterStable: rigs.every((r) => variants.every((v) => String(rigRuns[r].variants[v].log.gpu).startsWith('GPU:'))),
  metricsFinite: rigs.every((r) => {
    const m = results[r].metrics;
    if (!m) return true;
    const errs = [m.surfaces.floor?.error, m.surfaces.wall?.error, m.surfaces.floor?.aoError, m.surfaces.wall?.aoError,
      m.decals.shadow_floor?.error, m.decals.shadow_wall?.error];
    return errs.every((e: any) => !e || ['mae', 'rmse', 'lumMae', 'lumP95'].every((k) => Number.isFinite(e[k])));
  }),
  companionPassesMatch: rigs.every((r) => {
    const m = results[r].metrics;
    if (!m) return true;
    for (const s of [m.surfaces.floor, m.surfaces.wall]) {
      if (!s) continue;
      for (const p of ['color', 'pos', 'nrm', 'flag'] as const) {
        const e = s.companionPassErrors[p];
        // Multi-triangle production receivers have internal atlas chart seams; a few bilinear
        // samples at the grid alignments can cross a seam, so allow a small aggregate tolerance.
        const tol = p === 'pos' ? 5e-3 : 1e-2;
        if (e.mae > tol) return false;
      }
    }
    return true;
  }),
};

// ------------------------------------------------------------------ reference production assets
let referenceAssets: any = null;
const publicManifest = join(repoRoot, 'public/scene/manifest.json');
if (existsSync(publicManifest)) {
  const pm = JSON.parse(readFileSync(publicManifest, 'utf8'));
  referenceAssets = {
    version: pm.version, bytes: pm.stats?.bytes ?? null, quality: pm.stats?.quality ?? null,
    bake: pm.bake ? { samples: pm.bake.samples, size: pm.bake.size, exposure: pm.bake.exposure } : null,
  };
}

const report = {
  version: 1,
  checks,
  config,
  neutral: {
    path: neutralPath, bytes: config.neutralBytes, sha256: config.neutralSha256,
    nodes: neutral.nodes.length, receivers: neutral.nodes.filter((n: any) => n.receiver).length,
    triangles: neutral.nodes.reduce((s: number, n: any) => s + n.primitives.reduce((a: number, p: any) => a + p.triangleCount, 0), 0),
    uvCoverage,
    receiverUv0Nodes: neutral.nodes.filter((n: any) => n.receiver && n.uv0).map((n: any) => n.name),
    legcolTriangles: neutral.nodes.reduce((s: number, n: any) => s + n.primitives.reduce((a: number, p: any) => a + (p.legcol ? p.legcol.filter((v: number) => v > 0.5).length : 0), 0), 0),
  },
  results,
  referenceAssets,
  limitations: [
    'Cycles reference uses flat neutral albedo/emission from export-neutral.py (no procedural wear/noise/edge textures) and Cycles scalar AO/DIFFUSE bakes, not the full scene/bake.py material graph. It is a matched-input reference, not the production poster atlas.',
    'Production scene/bake.py full bake is 4096/512 with 6 diffuse bounces and OIDN over 9 objects; this bounded run uses a neutral Cycles reference at the configured resolution/samples (512/32 diffuse, 128 AO, 3 bounces) to fit time.',
    'Lightbaker ignores UV0/weighted UVs and generates its own charts/atlas (4096x3580); decoded .lbake is raw BC5+RGB9E5, not the display-referred WebP atlas.',
    'Lightbaker area/point lights are emissive quads/cubes (light panels in manifests) vs native Cycles AREA/POINT lights.',
    'decal ratio metrics are raw full/room ratios before eps/blur/ramp/fade (no Cycles post-processed decal reference); companion decal output uses Lightbaker dual/triple-bake plus production-style two-decal floor/wall den, extend_down, blur, ramp and elliptic fade.',
    'Cycles AO is 128 samples (matching AO_SAMPLES) at the configured resolution; Lightbaker aoRays=128. Cycles AO model is not identical to Lightbaker cosine-weighted occlusion and its aoStrength inversion.',
    'Cycles reference variant full bakes all receivers (including static) while production passes["with"] targets rig_objs+decals; the room/wall variants match production room_objs+decals targets and wall legcol stripping; raw decal ratio uses the with/full and room/wall decal values.',
  ],
};
writeFileSync(join(workDir, 'report.json'), JSON.stringify(report, null, 2) + '\n');
console.log(`[production-parity] report -> ${join(workDir, 'report.json')}`);
console.log(`[production-parity] checks: ${JSON.stringify(checks)}`);
for (const rig of rigs) {
  const r = rigRuns[rig];
  for (const v of variants) {
    const x = r.variants[v];
    console.log(`[production-parity] LB ${rig}/${v}: ${x.seconds}s / ${x.peakRssMiB} MiB, ${x.bakeBytes} B, coverage=${r.analyze.validity.coverage}`);
    if (r.cycles) console.log(`[production-parity] Cycles ${rig}/${v}: ${r.cycles[v].seconds}s / ${r.cycles[v].peakRssMiB} MiB, device=${r.cycles[v].result.device}`);
  }
  const m = results[rig].metrics;
  if (m) {
    if (m.surfaces.floor) console.log(`[production-parity] ${rig} floor: MAE ${m.surfaces.floor.error.mae}, AO MAE ${m.surfaces.floor.aoError.mae}`);
    if (m.surfaces.wall) console.log(`[production-parity] ${rig} wall: MAE ${m.surfaces.wall.error.mae}, AO MAE ${m.surfaces.wall.aoError.mae}`);
    if (m.decals.shadow_floor) console.log(`[production-parity] ${rig} shadow_floor raw ratio: MAE ${m.decals.shadow_floor.error.mae}, LB ${m.decals.shadow_floor.meanLbRatio} vs Cycles ${m.decals.shadow_floor.meanCyclesRatio}`);
    if (m.decals.shadow_wall) console.log(`[production-parity] ${rig} shadow_wall raw ratio: MAE ${m.decals.shadow_wall.error.mae}, LB ${m.decals.shadow_wall.meanLbRatio} vs Cycles ${m.decals.shadow_wall.meanCyclesRatio}`);
  }
}
if (strict) {
  const bad = Object.entries(checks).filter(([, v]) => v === false).map(([k]) => k);
  if (bad.length) {
    console.error(`[production-parity] strict checks failed: ${bad.join(', ')}`);
    process.exit(1);
  }
}
