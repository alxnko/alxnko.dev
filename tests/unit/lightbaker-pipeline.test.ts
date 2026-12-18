import { describe, expect, it } from 'vitest';
import { chmodSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import {
  companionPassErrorsMatch, coveredAlongRay, decalDenominator, decalRampFlags, errorStatsFinite, extendDownRatios,
  fadeMaskGltf, lbGeometryWarningsMatch, lbRawOcclusion, lbTexelLight, lbTexelRadiance, metricsErrorsFinite,
  neutralTonemap, parseHexSrgb, parseLbLog, pointCubeFaces, readLbscene, readPfm, sampleCyclesPfm, srgbEncode,
  wallZoneGltf, writePfm, writePpm,
} from '../../scripts/experiments/lightbaker-pipeline/lib.ts';
import { auditDecalMask, sampleDecalMasked } from '../../scripts/experiments/lightbaker-pipeline/composite-atlas.ts';

function adapterNeutralFixture() {
  const tri = (base: number, z = 0) => [base, 0, z, base + 1, 0, z, base, 1, z];
  return {
    version: 1,
    source: {},
    coordinateSystem: 'gltf-y-up',
    units: 'meters',
    materials: {
      matA: { name: 'matA', albedo: [0.2, 0.3, 0.4], baseHex: null, emission: [0, 0, 0] },
      matB: { name: 'matB', albedo: [0.5, 0.6, 0.7], baseHex: null, emission: [0, 0, 0] },
    },
    nodes: [{
      name: 'static', kind: 'receiver', receiver: true, casts: true, underRig: false,
      movingNoCast: false, parent: null, uv0: false,
      primitives: [
        {
          material: 'matA', positions: [...tri(0), ...tri(2)], normals: [0, 0, 1],
          uvw: [1, 2], room: [0, 1], group: [0, 2], legcol: [0, 1], triangleCount: 2,
        },
        {
          material: 'matB', positions: tri(4, 1), normals: [0, 0, 1],
          uvw: [1], room: [0], group: [0], legcol: [1], triangleCount: 1,
        },
      ],
    }],
    rigs: {
      day: {
        sun: { direction: [0, 1, 0], radiusDeg: 1, irradiance: [1, 1, 1] },
        sky: { zenith: [0, 0, 0], horizon: [0, 0, 0], ground: [0, 0, 0] },
        skyUniform: [0, 0, 0], lights: [], materialEmission: {}, exposure: 1,
      },
    },
    passes: { ao: { reach: 0.1, strength: 0.5 }, moving: [] },
  };
}

function errorStatsFixture(mae = 0.005) {
  return {
    n: 4096, mae, rmse: 0.01, bias: 0, p95: 0.01, max: 0.1, relMae: 0.01,
    lumMae: 0.001, lumRmse: 0.002, lumBias: 0, lumP95: 0.002, lumRelMae: 0.002,
    corr: 0.9, chromaMae: 0.001,
  };
}

function metricsFixture() {
  const surface = () => ({
    error: errorStatsFixture(), aoError: errorStatsFixture(),
    companionPassErrors: {
      color: errorStatsFixture(), pos: errorStatsFixture(), nrm: errorStatsFixture(), flag: errorStatsFixture(),
    },
  });
  return {
    surfaces: { floor: surface(), wall: surface() },
    decals: { shadow_floor: { error: errorStatsFixture() }, shadow_wall: { error: errorStatsFixture() } },
  };
}

describe('Lightbaker pipeline helpers', () => {
  it('generates outward-wound point-cube faces', () => {
    const center: [number, number, number] = [0.3, 1.1, -0.4];
    const half = 0.03;
    const faces = pointCubeFaces(center, half);
    expect(faces).toHaveLength(6);
    const seen = new Set<string>();
    for (const f of faces) {
      const tri = (a: [number, number, number], b: [number, number, number], c: [number, number, number]) => {
        const e1 = [b[0] - a[0], b[1] - a[1], b[2] - a[2]];
        const e2 = [c[0] - a[0], c[1] - a[1], c[2] - a[2]];
        return [e1[1]! * e2[2]! - e1[2]! * e2[1]!, e1[2]! * e2[0]! - e1[0]! * e2[2]!, e1[0]! * e2[1]! - e1[1]! * e2[0]!];
      };
      const n1 = tri(f[0], f[1], f[2]);
      const n2 = tri(f[0], f[2], f[3]);
      n1.forEach((v, i) => expect(v).toBeCloseTo(n2[i]!, 12));
      const centroid = [0, 1, 2].map((axis) => (f[0]![axis]! + f[1]![axis]! + f[2]![axis]! + f[3]![axis]!) / 4 - center[axis]!) as [number, number, number];
      const dot = n1[0]! * centroid[0]! + n1[1]! * centroid[1]! + n1[2]! * centroid[2]!;
      expect(dot).toBeGreaterThan(0);
      const axis = n1.map((v) => Math.sign(v)).join(',');
      seen.add(axis);
    }
    expect(seen.size).toBe(6);
  });

  it('writes standard bottom-up little-endian PFM and reads internally top-down', () => {
    const dir = mkdtempSync(join(tmpdir(), 'lb-pfm-'));
    try {
      const topDown = new Float32Array([
        1, 2, 3, 4, 5, 6, // top row
        7, 8, 9, 10, 11, 12, // bottom row
      ]);
      const path = join(dir, 'test.pfm');
      writePfm(path, topDown, 2, 2);
      const raw = readFileSync(path);
      expect(raw.toString('ascii', 0, raw.indexOf(0x0a))).toBe('PF');
      // Standard PFM row 0 is the bottom row; body is little-endian floats.
      const bodyStart = raw.length - 2 * 2 * 3 * 4;
      const dv = new DataView(raw.buffer, raw.byteOffset + bodyStart, raw.length - bodyStart);
      expect([0, 1, 2].map((i) => dv.getFloat32(i * 4, true))).toEqual([7, 8, 9]);
      const back = readPfm(path);
      expect(back.w).toBe(2);
      expect(back.h).toBe(2);
      expect(Array.from(back.data)).toEqual(Array.from(topDown));
      // glTF v=0 samples the top row (top-down array orientation).
      expect(sampleCyclesPfm(back, 0.5, 0.25)).toEqual([2.5, 3.5, 4.5]);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('reads big-endian PFM by byte-swapping and flipping rows', () => {
    const dir = mkdtempSync(join(tmpdir(), 'lb-pfm-be-'));
    try {
      const path = join(dir, 'be.pfm');
      // File is bottom-up: file row 0 = bottom input row [7,8,9,10,11,12], row 1 = top [1..6].
      const fileRows = [[7, 8, 9, 10, 11, 12], [1, 2, 3, 4, 5, 6]];
      const body = Buffer.alloc(2 * 2 * 3 * 4);
      let at = 0;
      for (const row of fileRows) for (const v of row) { body.writeFloatBE(v, at); at += 4; }
      writeFileSync(path, Buffer.concat([Buffer.from('PF\n2 2\n1.0\n', 'ascii'), body]));
      const img = readPfm(path);
      expect(Array.from(img.data)).toEqual([1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12]);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('inverts Lightbaker aoStrength to raw unoccluded AO', () => {
    for (const lit of [0, 0.25, 0.5, 1]) {
      const lbAo = 1 - 0.6 * (1 - lit);
      expect(lbRawOcclusion(lbAo, { aoStrength: 0.6, aoContrast: 1, aoFloor: 0 })).toBeCloseTo(lit, 6);
    }
    // lbAo 0.9617 at aoStrength 0.6 -> 1 - (1 - 0.9617)/0.6 = 0.93617
    expect(lbRawOcclusion(0.9617, { aoStrength: 0.6 })).toBeCloseTo(0.93617, 5);
  });

  it('extends wall decal ratios below the floor from the profile above it', () => {
    const samples = [
      { world: [0.0, 0.01, -0.33] as [number, number, number], ratio: 0.4 },
      { world: [0.2, 0.02, -0.33] as [number, number, number], ratio: 0.8 },
      { world: [0.0, -0.2, -0.33] as [number, number, number], ratio: 1.0 },
      { world: [0.2, -0.2, -0.33] as [number, number, number], ratio: 1.0 },
    ];
    extendDownRatios(samples, 0.004, [0.006, 0.03]);
    expect(samples[0]!.ratio).toBeCloseTo(0.4, 6);
    expect(samples[2]!.ratio).toBeCloseTo(0.4, 6);
    expect(samples[3]!.ratio).toBeCloseTo(0.8, 6);
    // No source/destination bands leaves values untouched.
    const untouched = [{ world: [0, 0.5, -0.33] as [number, number, number], ratio: 0.3 }];
    extendDownRatios(untouched, 0.004, [0.006, 0.03]);
    expect(untouched[0]!.ratio).toBe(0.3);
  });

  it('keeps prototype fade in glTF Y-up coordinates', () => {
    const dir = mkdtempSync(join(tmpdir(), 'lb-proto-'));
    try {
      const out = join(dir, 'neutral.json');
      const script = resolve('scripts/experiments/lightbaker-pipeline/build-prototype.ts');
      const res = spawnSync('bun', [script, out], { encoding: 'utf8' });
      expect(res.status, res.stderr).toBe(0);
      const neutral = JSON.parse(readFileSync(out, 'utf8'));
      expect(neutral.passes.fade.coordinateSystem).toBe('gltf-y-up');
      // Blender (-0.25,-0.15,0.95) -> glTF (-0.25, 0.95, 0.15); axes (2,1.6,1.3) -> (2,1.3,1.6).
      expect(neutral.passes.fade.center).toEqual([-0.25, 0.95, 0.15]);
      expect(neutral.passes.fade.axes).toEqual([2, 1.3, 1.6]);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('strips wall legcol triangles and keeps materialIndex on the surviving mesh', () => {
    const dir = mkdtempSync(join(tmpdir(), 'lb-adapter-'));
    try {
      const neutralPath = join(dir, 'neutral.json');
      writeFileSync(neutralPath, JSON.stringify(adapterNeutralFixture()));
      const adapter = resolve('scripts/experiments/lightbaker-pipeline/adapter.ts');
      const outDir = join(dir, 'out');
      let res = spawnSync('bun', [adapter, 'lb', '--neutral', neutralPath, '--rig', 'day', '--out-dir', outDir, '--variant', 'wall'], { encoding: 'utf8' });
      expect(res.status, res.stderr).toBe(0);
      const manifest = JSON.parse(readFileSync(join(outDir, 'lb-manifest-day-wall.json'), 'utf8'));
      expect(manifest.meshes).toHaveLength(1);
      const mesh = manifest.meshes[0];
      expect(mesh.node).toBe('static');
      expect(mesh.material).toBe('matA');
      expect(mesh.triangles).toBe(1);
      expect(mesh.uvw).toEqual([1]);
      expect(mesh.room).toEqual([0]);
      expect(mesh.group).toEqual([0]);
      expect(manifest.materials[mesh.materialIndex].name).toBe('matA');
      const scene = readLbscene(manifest.scene);
      expect(scene.header.meshes).toHaveLength(1);
      expect(scene.header.meshes[0].triangles).toBe(1);
      expect(scene.header.meshes[0].material).toBe(mesh.materialIndex);
      expect(Array.from(scene.positions[0]!)).toEqual([0, 0, 0, 1, 0, 0, 0, 1, 0]);

      res = spawnSync('bun', [adapter, 'lb', '--neutral', neutralPath, '--rig', 'day', '--out-dir', outDir], { encoding: 'utf8' });
      expect(res.status, res.stderr).toBe(0);
      const full = JSON.parse(readFileSync(join(outDir, 'lb-manifest-day.json'), 'utf8'));
      expect(full.meshes).toHaveLength(2);
      expect(full.meshes.reduce((sum: number, m: any) => sum + m.triangles, 0)).toBe(3);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('records separate Cycles aoSamples and wall strip settings in the job', () => {
    const dir = mkdtempSync(join(tmpdir(), 'lb-adapter-cy-'));
    try {
      const neutralPath = join(dir, 'neutral.json');
      writeFileSync(neutralPath, JSON.stringify(adapterNeutralFixture()));
      const adapter = resolve('scripts/experiments/lightbaker-pipeline/adapter.ts');
      const outDir = join(dir, 'out');
      const res = spawnSync('bun', [adapter, 'cycles', '--neutral', neutralPath, '--rig', 'day', '--out-dir', outDir,
        '--variant', 'wall', '--samples', '32', '--ao-samples', '128', '--passes', 'diffuse,ao'], { encoding: 'utf8' });
      expect(res.status, res.stderr).toBe(0);
      const job = JSON.parse(readFileSync(join(outDir, 'cycles-day-wall.json'), 'utf8'));
      expect(job.samples).toBe(32);
      expect(job.aoSamples).toBe(128);
      expect(job.variant).toBe('wall');
      expect(job.hideRigFromRays).toBe(true);
      expect(job.stripLegcol).toBe(true);
      expect(job.passes).toEqual(['diffuse', 'ao']);
      expect(job.ao).toEqual({ reach: 0.1, strength: 0.5 });
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('emits optional AO semantics fields only when requested', () => {
    const dir = mkdtempSync(join(tmpdir(), 'lb-adapter-ao-'));
    try {
      const neutralPath = join(dir, 'neutral.json');
      writeFileSync(neutralPath, JSON.stringify(adapterNeutralFixture()));
      const adapter = resolve('scripts/experiments/lightbaker-pipeline/adapter.ts');
      const outDir = join(dir, 'out');
      const base = [adapter, 'lb', '--neutral', neutralPath, '--rig', 'day', '--out-dir', outDir];
      let res = spawnSync('bun', base, { encoding: 'utf8' });
      expect(res.status, res.stderr).toBe(0);
      let manifest = JSON.parse(readFileSync(join(outDir, 'lb-manifest-day.json'), 'utf8'));
      let scene = readLbscene(manifest.scene);
      expect(manifest.settings.bake).not.toHaveProperty('aoLift');
      expect(manifest.settings.bake).not.toHaveProperty('aoFalloff');
      expect(manifest.settings.bake).not.toHaveProperty('aoValidity');
      expect(scene.header.bake).not.toHaveProperty('aoLift');

      res = spawnSync('bun', [...base, '--ao-lift', '0.001', '--ao-falloff', '0', '--ao-validity', 'surface'], { encoding: 'utf8' });
      expect(res.status, res.stderr).toBe(0);
      manifest = JSON.parse(readFileSync(join(outDir, 'lb-manifest-day.json'), 'utf8'));
      scene = readLbscene(manifest.scene);
      for (const bake of [manifest.settings.bake, scene.header.bake]) {
        expect(bake.aoLift).toBe(0.001);
        expect(bake.aoFalloff).toBe(0);
        expect(bake.aoValidity).toBe('surface');
      }

      res = spawnSync('bun', [...base, '--ao-validity', 'bad'], { encoding: 'utf8' });
      expect(res.status).not.toBe(0);
      expect(res.stderr).toContain('unknown ao-validity');
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('selects room/wall decal denominators and flips floor ramp flags for glTF mapping', () => {
    expect(decalDenominator('xz', 0.8, 0.2)).toBe(0.8);
    expect(decalDenominator('xy', 0.8, 0.2)).toBe(0.2);
    expect(decalRampFlags('xy', 'xz', [1, 1, 1, 0])).toEqual([1, 1, 0, 1]);
    expect(decalRampFlags('xz', 'xy', [1, 1, 0, 1])).toEqual([1, 1, 0, 1]);
    expect(decalRampFlags('xy', 'xy', [1, 0, 1, 0])).toEqual([1, 0, 1, 0]);
  });

  it('interpolates and clamps extendDownRatios across source bands', () => {
    const interp = [
      { world: [0.0, 0.01, -0.33] as [number, number, number], ratio: 0.2 },
      { world: [0.2, 0.01, -0.33] as [number, number, number], ratio: 0.6 },
      { world: [0.1, -0.1, -0.33] as [number, number, number], ratio: 1.0 },
    ];
    extendDownRatios(interp, 0.004, [0.006, 0.03], 0.004);
    expect(interp[2]!.ratio).toBeCloseTo(0.4, 6);

    const clamped = [
      { world: [-0.1, -0.1, -0.33] as [number, number, number], ratio: 1.0 },
      { world: [0.0, 0.01, -0.33] as [number, number, number], ratio: 0.2 },
      { world: [0.2, 0.01, -0.33] as [number, number, number], ratio: 0.6 },
      { world: [0.3, -0.1, -0.33] as [number, number, number], ratio: 1.0 },
    ];
    extendDownRatios(clamped, 0.004, [0.006, 0.03], 0.004);
    expect(clamped[0]!.ratio).toBeCloseTo(0.2, 6);
    expect(clamped[3]!.ratio).toBeCloseTo(0.6, 6);
  });

  it('leaves extendDownRatios untouched for empty samples or missing source/destination bands', () => {
    expect(() => extendDownRatios([], 0.004, [0.006, 0.03])).not.toThrow();
    const noSrc = [{ world: [-0.1, -0.1, -0.33] as [number, number, number], ratio: 0.5 }];
    extendDownRatios(noSrc, 0.004, [0.006, 0.03]);
    expect(noSrc[0]!.ratio).toBe(0.5);
    const noDst = [{ world: [0.0, 0.01, -0.33] as [number, number, number], ratio: 0.5 }];
    extendDownRatios(noDst, 0.004, [0.006, 0.03]);
    expect(noDst[0]!.ratio).toBe(0.5);
  });

  it('rejects missing or malformed production Lightbaker geometry warnings', () => {
    const log = (inside: number, vent: number, warning = true) => [
      'GPU: test adapter',
      '  25884 triangles, 2484 charts in 4 tiles, atlas 4096x3580, BVH 16943 nodes (0.0 s)',
      `  charts baked: 2484, without a texel: 1, all inside solids: ${inside}`,
      warning ? `  warning: vent: ${vent}% of its 4816 texels lie inside solids (hidden or overlapping faces, or faces turned inside out)` : '',
      '  4 of 4 tiles baked, 33.0 s -> out.lbake',
    ].join('\n');
    expect(lbGeometryWarningsMatch(parseLbLog(log(116, 36)), 'full')).toBe(true);
    expect(lbGeometryWarningsMatch(parseLbLog(log(33, 35)), 'room')).toBe(true);
    expect(lbGeometryWarningsMatch(parseLbLog(log(33, 34)), 'wall')).toBe(true);
    expect(lbGeometryWarningsMatch(parseLbLog(log(116, 36, false)), 'full')).toBe(false);
    expect(lbGeometryWarningsMatch(parseLbLog(log(33, 36)), 'full')).toBe(false);
    expect(lbGeometryWarningsMatch(parseLbLog(log(116, 35)), 'full')).toBe(false);
    const malformed = log(116, 36).replace(
      'warning: vent: 36% of its 4816 texels lie inside solids (hidden or overlapping faces, or faces turned inside out)',
      'warning: vent: 36% inside solids',
    );
    expect(lbGeometryWarningsMatch(parseLbLog(malformed), 'full')).toBe(false);
  });

  it('requires non-empty finite metric and companion error stats', () => {
    const m = metricsFixture();
    expect(errorStatsFinite(errorStatsFixture())).toBe(true);
    expect(metricsErrorsFinite(m)).toBe(true);
    expect(companionPassErrorsMatch(m)).toBe(true);
    expect(metricsErrorsFinite(null)).toBe(false);
    expect(companionPassErrorsMatch({ surfaces: {} })).toBe(false);

    const nanCompanion = metricsFixture();
    nanCompanion.surfaces.wall.companionPassErrors.nrm.mae = NaN;
    expect(errorStatsFinite(nanCompanion.surfaces.wall.companionPassErrors.nrm)).toBe(false);
    expect(metricsErrorsFinite(nanCompanion)).toBe(false);
    expect(companionPassErrorsMatch(nanCompanion)).toBe(false);

    const empty = metricsFixture();
    empty.surfaces.floor.companionPassErrors.pos.n = 0;
    expect(metricsErrorsFinite(empty)).toBe(false);
    expect(companionPassErrorsMatch(empty)).toBe(false);

    const missing = metricsFixture();
    delete (missing.surfaces.floor.companionPassErrors as any).flag;
    expect(metricsErrorsFinite(missing)).toBe(false);
    expect(companionPassErrorsMatch(missing)).toBe(false);

    const overTol = metricsFixture();
    overTol.surfaces.floor.companionPassErrors.color.mae = 0.02;
    expect(metricsErrorsFinite(overTol)).toBe(true);
    expect(companionPassErrorsMatch(overTol)).toBe(false);
  });

  it('matches scene/bake.py PBR-neutral tone map and sRGB curves', () => {
    const cases: [number[], number[]][] = [
      [[0, 0, 0], [0, 0, 0]],
      [[0.5, 0.5, 0.5], [0.46, 0.46, 0.46]],
      [[1, 1, 1], [0.86909091, 0.86909091, 0.86909091]],
      [[0.02, 0.1, 0.3], [0.0025, 0.0825, 0.2825]],
      [[0.2, 0.8, 1.5], [0.16349041, 0.52129024, 0.93872339]],
      [[2.0, 0.05, 0.01], [0.96083295, 0.14554533, 0.12882148]],
    ];
    for (const [input, expected] of cases) {
      const out = neutralTonemap(input as [number, number, number]);
      for (let i = 0; i < 3; i++) expect(out[i]!).toBeCloseTo(expected[i]!, 6);
    }
    expect(srgbEncode(0)).toBe(0);
    expect(srgbEncode(0.5)).toBeCloseTo(0.73535693, 6);
    expect(srgbEncode(1)).toBeCloseTo(1, 5);
    expect(parseHexSrgb('#e9e8e4')).toEqual([233 / 255, 232 / 255, 228 / 255]);
  });

  it('evaluates production fade mask and wall_zone in glTF coordinates', () => {
    const fade = {
      center: [-0.25, 0.95, 0.15], axes: [2.0, 1.3, 1.6],
      f0: { day: 0.62, night: 0.42 }, f1: { day: 1.05, night: 0.98 },
    };
    expect(fadeMaskGltf([-0.25, 0.95, 0.15], fade, 'day', 1)).toBe(0);
    expect(fadeMaskGltf([-0.25, 0.95, 0.15], fade, 'day', 0)).toBe(0);
    expect(fadeMaskGltf([10, 10, 10], fade, 'day', 1)).toBe(1);
    expect(fadeMaskGltf([10, 10, 10], fade, 'day', 0.5)).toBe(0.5);
    // Wall zone: back wall at z = -0.35, decal plane z = -0.3325, rect [-1.4, 1.5, -0.5, 1.95].
    const rect = [-1.4, 1.5, -0.5, 1.95];
    expect(wallZoneGltf([0, 0.5, -0.35], rect, -0.3325)).toBe(true);
    expect(wallZoneGltf([0, 0.5, 0], rect, -0.3325)).toBe(false);
    expect(wallZoneGltf([0, 2.0, -0.35], rect, -0.3325)).toBe(false);
    expect(wallZoneGltf([-1.5, 0.5, -0.35], rect, -0.3325)).toBe(false);
  });

  it('detects covered surfaces for casting geometry only, within max distance', () => {
    const quad = [-1, 0.01, -1, 2, 0.01, -1, -1, 0.01, 2];
    const scene = {
      nodes: [
        { name: 'static', kind: 'receiver', casts: true, primitives: [{ material: 'floor', positions: [0, 0, 0, 0, 0, 0, 0, 0, 0], triangleCount: 1 }] },
        { name: 'cover', kind: 'receiver', casts: true, primitives: [{ material: 'top', positions: quad, triangleCount: 1 }] },
        { name: 'decal', kind: 'decal', casts: false, primitives: [{ material: 'decal', positions: quad, triangleCount: 1 }] },
        { name: 'nocast', kind: 'aux', casts: false, primitives: [{ material: 'nocast', positions: quad, triangleCount: 1 }] },
      ],
    };
    expect(coveredAlongRay(scene, 'static', 'floor', [0, 0, 0], [0, 1, 0], 0.1)).toBe(true);
    expect(coveredAlongRay(scene, 'static', 'floor', [1.5, 0, 1.5], [0, 1, 0], 0.1)).toBe(false);
    expect(coveredAlongRay(scene, 'static', 'floor', [0, 0, 0], [0, 1, 0], 0.005)).toBe(false);
    // Same node/material is excluded; only the decal/nocast geometry remains above it.
    const decalOnly = { nodes: [scene.nodes[0], scene.nodes[2], scene.nodes[3]] };
    expect(coveredAlongRay(decalOnly, 'static', 'floor', [0, 0, 0], [0, 1, 0], 0.1)).toBe(false);
  });

  it('splits Lightbaker light and stored AO without changing radiance', () => {
    const dec = {
      width: 1, height: 1, indirectWidth: 1, indirectHeight: 1,
      bc: new Uint8Array([255, 102]), indirect: new Float32Array([0.2, 0.4, 0.6]),
    } as any;
    const normal: [number, number, number] = [0, 1, 0];
    const sunDir: [number, number, number] = [0, 1, 0];
    const sunIrr: [number, number, number] = [1, 1, 1];
    const { light, ao } = lbTexelLight(dec, 0.5, 0.5, normal, sunDir, sunIrr, 3);
    expect(ao).toBeCloseTo(102 / 255, 6);
    expect(light[0]).toBeCloseTo((1 + 0.2) / Math.PI, 6);
    expect(light[1]).toBeCloseTo((1 + 0.4) / Math.PI, 6);
    expect(light[2]).toBeCloseTo((1 + 0.6) / Math.PI, 6);
    const albedo: [number, number, number] = [0.5, 0.25, 1];
    const rad = lbTexelRadiance(dec, 0.5, 0.5, albedo, normal, sunDir, sunIrr, 3);
    for (let c = 0; c < 3; c++) expect(rad[c]!).toBeCloseTo(light[c]! * albedo[c]!, 6);
  });

  it('treats masked decal zero texels as sentinels and falls back to white', () => {
    const pfm = {
      w: 2, h: 2,
      data: new Float32Array([
        0, 0, 0, 0, 0, 0, // invalid row: unwritten zero sentinel
        0.5, 0.5, 0.5, 1, 1, 1, // valid row
      ]),
    };
    const mask = new Uint8Array([0, 0, 1, 1]);
    expect(auditDecalMask(pfm, mask)).toEqual({
      validTexels: 2, invalidZeroTexels: 2, maskMismatch: 0, validZeroTexels: 0,
    });
    const allInvalid = sampleDecalMasked(pfm, mask, 0.25, 0.25);
    expect(allInvalid.fallback).toBe(true);
    expect(allInvalid.rgb).toEqual([1, 1, 1]);
    expect(allInvalid.invalidWeight).toBeCloseTo(1, 6);

    // 50/50 bilinear mix: two invalid taps dropped, valid 0.5 and 1.0 renormalise to 0.75.
    const mixed = sampleDecalMasked(pfm, mask, 0.5, 0.5);
    expect(mixed.fallback).toBe(false);
    expect(mixed.rgb[0]).toBeCloseTo(0.75, 6);
    expect(mixed.invalidWeight).toBeCloseTo(0.5, 6);
    expect(mixed.validWeight).toBeCloseTo(0.5, 6);

    const badMask = mask.slice(); badMask[0] = 1;
    expect(auditDecalMask(pfm, badMask).validZeroTexels).toBe(1);
  });

  it('composites unique UV0 coverage counts and masks invalid decal sentinels end-to-end', () => {
    const dir = mkdtempSync(join(tmpdir(), 'lb-composite-'));
    try {
      const fakeLb = join(dir, 'lightbaker');
      mkdirSync(join(fakeLb, 'js/src'), { recursive: true });
      writeFileSync(join(fakeLb, 'js/src/index.ts'), [
        'export async function readBake(buf: ArrayBuffer) {',
        "  const j = JSON.parse(Buffer.from(buf).toString('utf8'));",
        '  return {',
        '    header: j.header,',
        '    direct: { width: j.width, height: j.height, data: Uint8Array.from(j.bc) },',
        '    indirect: { width: j.indirectWidth, height: j.indirectHeight, data: new Uint8Array(j.indirectWidth * j.indirectHeight * 4) },',
        '    charts: Float32Array.from(j.charts), triangleCharts: Uint32Array.from(j.triangleCharts),',
        '    validity: Uint8Array.from(j.validity),',
        '  };',
        '}',
        'export function readKtx2(data: any, _cb: any) { return data; }',
        'export function decodeBC5(data: Uint8Array) { return data; }',
        'export function rgb9e5(_w: number) { return [0, 0, 0]; }',
      ].join('\n'));

      const work = join(dir, 'work');
      const lbDir = join(work, 'lb');
      const passes = join(work, 'passes-day');
      const out = join(work, 'composite');
      mkdirSync(lbDir, { recursive: true });
      mkdirSync(passes, { recursive: true });
      mkdirSync(join(dir, 'bin'), { recursive: true });
      const magick = join(dir, 'bin/magick');
      writeFileSync(magick, '#!/bin/sh\nfor last in "$@"; do :; done\nprintf "fake" > "$last"\n');
      chmodSync(magick, 0o755);

      const triWorld = [0, 0, 0, 0, 0, 1, 1, 0, 0];
      const positions = [...triWorld, ...triWorld];
      const uvStatic = [0, 0, 0.5, 0, 0, 0.5];
      const uvDecal = [0.5, 0, 0.5, 0.5, 1, 0];
      const makePrim = (uv: number[]) => ({
        material: 'mat', positions, uv0: [...uv, ...uv], room: [0, 0], legcol: [0, 0], triangleCount: 2,
      });
      const neutral = {
        version: 1,
        materials: { mat: { albedo: [0.5, 0.5, 0.5] } },
        nodes: [
          { name: 'static', kind: 'receiver', receiver: true, underRig: false, primitives: [makePrim(uvStatic)] },
          { name: 'shadow_floor', kind: 'decal', receiver: true, underRig: false, primitives: [makePrim(uvDecal)] },
        ],
        rigs: { day: { sun: { irradiance: [1, 1, 1], direction: [0, 1, 0] }, exposure: 1 } },
        passes: {
          bg: { day: '#000000' },
          fade: { center: [0, 0, 0], axes: [100, 100, 100], f0: { day: 10 }, f1: { day: 20 } },
          exposure: { day: 1 },
        },
      };
      const neutralPath = join(dir, 'neutral.json');
      writeFileSync(neutralPath, JSON.stringify(neutral));

      const writeScene = (path: string) => {
        const header = { meshes: [{ triangles: 2, material: 'mat' }, { triangles: 2, material: 'mat' }] };
        const hb = Buffer.from(JSON.stringify(header));
        const at = (12 + hb.length + 3) & ~3;
        const body = Buffer.alloc(at + 2 * positions.length * 4);
        body.write('LBSC', 0, 'latin1');
        body.writeUInt32LE(hb.length, 8);
        hb.copy(body, 12);
        for (let m = 0; m < 2; m++) {
          const f = new Float32Array(positions);
          Buffer.from(f.buffer, f.byteOffset, f.byteLength).copy(body, at + m * positions.length * 4);
        }
        writeFileSync(path, body);
      };
      const bake = {
        header: { revision: 18, atlas: { width: 4, height: 4, sdfRadius: 3 } },
        width: 4, height: 4, indirectWidth: 2, indirectHeight: 2,
        bc: new Array(4 * 4 * 2).fill(255),
        charts: [
          4, 0, 0, 0, 0, 4, 0, 0, // static: world x,y -> atlas
          4, 0, 0, 0, 0, 0, 4, 0, // decal: world x,z -> atlas
        ],
        triangleCharts: [0, 0, 1, 1],
        validity: new Array(16).fill(1),
      };
      const meshes = [
        { node: 'static', material: 'mat', kind: 'receiver' },
        { node: 'shadow_floor', material: 'mat', kind: 'decal' },
      ];
      for (const variant of ['full', 'room', 'wall'] as const) {
        const scenePath = join(lbDir, variant === 'full' ? 'desk-day.lbscene' : `desk-day-${variant}.lbscene`);
        writeScene(scenePath);
        const bakeDir = join(lbDir, `baked-day-${variant}`);
        mkdirSync(bakeDir, { recursive: true });
        writeFileSync(join(bakeDir, scenePath.split('/').pop()!.replace(/\.lbscene$/, '.lbake')), JSON.stringify(bake));
        writeFileSync(join(lbDir, `lb-manifest-day${variant === 'full' ? '' : `-${variant}`}.json`),
          JSON.stringify({ rig: 'day', variant, scene: scenePath, meshes }));
      }

      // 4x4 companion decal: top half is unwritten zero sentinel (mask 0), bottom half valid 0.75.
      const decalData = new Float32Array(4 * 4 * 3);
      const maskPixels = new Uint8Array(4 * 4 * 3);
      for (let y = 0; y < 4; y++) for (let x = 0; x < 4; x++) {
        const i = y * 4 + x;
        if (y >= 2) {
          decalData[i * 3] = 0.75; decalData[i * 3 + 1] = 0.75; decalData[i * 3 + 2] = 0.75;
          maskPixels[i * 3] = 255; maskPixels[i * 3 + 1] = 255; maskPixels[i * 3 + 2] = 255;
        }
      }
      writePfm(join(passes, 'decal-srgb.pfm'), decalData, 4, 4);
      writePpm(join(passes, 'decal-mask.ppm'), maskPixels, 4, 4);

      const script = resolve('scripts/experiments/lightbaker-pipeline/composite-atlas.ts');
      const res = spawnSync('bun', [
        script, '--neutral', neutralPath, '--work-dir', work, '--out-dir', out, '--rigs', 'day',
        '--size', '8', '--encode', 'off', '--production-manifest', join(dir, 'missing-manifest.json'),
      ], {
        encoding: 'utf8',
        env: { ...process.env, LIGHTBAKER_SRC: fakeLb, PATH: `${join(dir, 'bin')}:${process.env.PATH}` },
      });
      expect(res.status, res.stderr).toBe(0);
      const report = JSON.parse(readFileSync(join(out, 'compositor-report.json'), 'utf8'));
      const rig = report.rigs.day;
      expect(rig.checks.decalIslandsNeverSampleInvalidZero).toBe(true);
      expect(rig.checks.decalMaskConsistent).toBe(true);
      // Duplicate UV0 triangles must not inflate coverage or decal counters beyond unique texels.
      expect(rig.comparison.coverageTexels).toBe(rig.luminanceCovered.n);
      expect(rig.comparison.decalTexels).toBeGreaterThan(0);
      expect(rig.comparison.decalMask.invalidSampleWeight).toBeGreaterThan(0);
      expect(rig.comparison.decalMask.fallbackTexels).toBeGreaterThan(0);
      expect(rig.comparison.decalMask.minSampledValue).toBeGreaterThan(0);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
