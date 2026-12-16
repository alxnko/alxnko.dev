import { describe, expect, it } from 'vitest';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { extendDownRatios, lbRawOcclusion, pointCubeFaces, readPfm, sampleCyclesPfm, writePfm } from '../../scripts/experiments/lightbaker-pipeline/lib.ts';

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
});
