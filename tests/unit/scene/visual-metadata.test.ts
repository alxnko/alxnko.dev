// Tests for the Sculta visual-metadata prototype: weighted atlas allocation, radial blade
// averaging and shadow-decal content math ported from scene/bake.py.
import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { Vector3 } from 'three';
import { worldMatrices, type Spec } from '../../../scene/assembly/lib';
import {
  boxBlurValid,
  decalContentValue,
  decalRamp,
  decalRatio,
  fadeAt,
  packAtlas,
  partLightmapWeight,
  axialAverageLight,
  radialAverageLight,
  smoothstep,
  srgb,
} from '../../../scene/assembly/visual-metadata';

const expDir = fileURLToPath(new URL('../../../docs/experiments/sculta-parity/', import.meta.url));
const spec = JSON.parse(readFileSync(fileURLToPath(new URL('../../../scene/assembly/desk.spec.json', import.meta.url)), 'utf8')) as Spec;
const meta = JSON.parse(readFileSync(expDir + 'visual-metadata.json', 'utf8'));

describe('radial fan-blade averaging (scene/bake.py::radial_average port)', () => {
  it('averages selected samples per (radius bin, facing) and leaves other samples untouched', () => {
    // hub at origin, axis +Z; all four samples at radius 0.03 from the axis.
    const pos = new Float32Array([
      0.03, 0, 0,
      0, 0.03, 0.01, // same radius (projected off-axis), front
      0.03, 0, 0, // back
      0.03, 0, 0, // rim
      0.05, 0, 0, // unselected
    ]);
    const nrm = new Float32Array([
      0, 0, 1,
      0, 0, 1,
      0, 0, -1,
      1, 0, 0,
      0, 0, 1,
    ]);
    const sel = new Uint8Array([1, 1, 1, 1, 0]);
    const light = new Float32Array([
      0.2, 0.1, 0.3,
      0.8, 0.5, 0.7,
      0.4, 0.2, 0.6,
      0.9, 0.8, 0.7,
      3.0, 2.0, 1.0,
    ]);
    const out = radialAverageLight(light, 3, pos, nrm, sel, [0, 0, 0], [0, 0, 1], 0.0015);
    // front pair averaged
    for (const i of [0, 1]) {
      expect(out[i * 3]).toBeCloseTo(0.5, 6);
      expect(out[i * 3 + 1]).toBeCloseTo(0.3, 6);
      expect(out[i * 3 + 2]).toBeCloseTo(0.5, 6);
    }
    // back/rim singleton bins unchanged
    expect([...out.slice(6, 9)].map((x) => +x.toFixed(6))).toEqual([0.4, 0.2, 0.6]);
    expect([...out.slice(9, 12)].map((x) => +x.toFixed(6))).toEqual([0.9, 0.8, 0.7]);
    // unselected untouched; input not mutated
    expect([...out.slice(12, 15)].map((x) => +x.toFixed(6))).toEqual([3, 2, 1]);
    expect(light[0]).toBeCloseTo(0.2, 6);
  });

  it('uses floor(radius / step) bins and face thresholds at +-0.5', () => {
    const pos = new Float32Array([0.0301, 0, 0, 0.0314, 0, 0, 0.033, 0, 0]);
    const nrm = new Float32Array([0, 0, 0.5, 0, 0, 0.4, 0, 0, -0.5]);
    const sel = new Uint8Array([1, 1, 1]);
    const light = new Float32Array([1, 3, 5]);
    const out = radialAverageLight(light, 1, pos, nrm, sel, [0, 0, 0], [0, 0, 1], 0.0015);
    // 0.030 and 0.0314 are both bin 20; 0.033 is bin 22; 0.5 dot is rim (not front), -0.5 is rim (not back)
    expect(out[0]).toBeCloseTo(2, 6);
    expect(out[1]).toBeCloseTo(2, 6);
    expect(out[2]).toBeCloseTo(5, 6);
  });
});

describe('rotating cat part axial averaging (scene/bake.py axial_average port)', () => {
  it('averages light within rotation-invariant (r, z, normal) bins and leaves other bins/points untouched', () => {
    const R = 0.03, Z = 0.02;
    const pos = new Float32Array([
      R, 0, Z, // 0 deg, outward radial normal -> r bin 3, z bin 0, (nz=0,nr=1)
      0, R, Z + 0.10, // 90 deg, different axial height -> separate singleton
      -R, 0, Z, // 180 deg, outward radial normal (-1,0,0) -> same invariant bin as sample 0
      0, -R, Z, // unselected sample in the same bin range
    ]);
    const nrm = new Float32Array([1, 0, 0, 0, 1, 0, -1, 0, 0, 0, -1, 0]);
    const sel = new Uint8Array([1, 1, 1, 0]);
    const light = new Float32Array([0.2, 0.2, 0.2, 0.8, 0.8, 0.8, 0.6, 0.6, 0.6, 0.9, 0.9, 0.9]);
    const out = axialAverageLight(light, 3, pos, nrm, sel, [0, 0, 0], [0, 0, 1], 0.01, 0.03, 0.3, 0);
    // 0 and 180 deg share every invariant coordinate and average to their common mean
    expect(out[0]).toBeCloseTo(0.4, 5);
    expect(out[6]).toBeCloseTo(0.4, 5);
    // the raised 90 deg sample stays in its own height bin
    expect(out[3]).toBeCloseTo(0.8, 5);
    expect(out[9]).toBeCloseTo(0.9, 5); // unselected untouched
  });

  it('bins relative to the per-selection radial/axial minima like bake.py', () => {
    // Two samples whose absolute z/dz floors differ (3 vs 4) but which share bin 0 after
    // subtracting the selection's minimum axial coordinate, as scene/bake.py does.
    const pos = new Float32Array([
      0.03, 0, 0.039,
      0.03, 0, 0.041,
    ]);
    const nrm = new Float32Array([1, 0, 0, 1, 0, 0]);
    const sel = new Uint8Array([1, 1]);
    const light = new Float32Array([0.2, 0.2, 0.2, 0.6, 0.6, 0.6]);
    const out = axialAverageLight(light, 3, pos, nrm, sel, [0, 0, 0], [0, 0, 1], 0.01, 0.01, 0.3, 0);
    expect(out[0]).toBeCloseTo(0.4, 6);
    expect(out[3]).toBeCloseTo(0.4, 6);
  });

  it('bins radial distance relative to the per-selection radial minimum (nonzero r0)', () => {
    // Absolute r/dr floors are 3 and 4, but subtracting the selection's r0=0.038 puts both
    // samples in radial bin 0; same z and normals -> they share one averaged bin.
    const pos = new Float32Array([
      0.038, 0, 0.01,
      0.040, 0, 0.01,
    ]);
    const nrm = new Float32Array([1, 0, 0, 1, 0, 0]);
    const sel = new Uint8Array([1, 1]);
    const light = new Float32Array([0.2, 0.2, 0.2, 0.6, 0.6, 0.6]);
    const out = axialAverageLight(light, 3, pos, nrm, sel, [0, 0, 0], [0, 0, 1], 0.01, 0.01, 0.3, 0);
    expect(out[0]).toBeCloseTo(0.4, 6);
    expect(out[3]).toBeCloseTo(0.4, 6);
  });

  it('does not wrap axial, normal or radial boundary bins when smoothing with radius 1', () => {
    // Axial min/max bins far apart: no wrap from the top of the grid into the bottom.
    const pos = new Float32Array([0.03, 0, 0, 0.03, 0, 1]);
    const nrm = new Float32Array([1, 0, 0, 1, 0, 0]);
    const sel = new Uint8Array([1, 1]);
    const light = new Float32Array([0.2, 0.2, 0.2, 0.8, 0.8, 0.8]);
    const out = axialAverageLight(light, 3, pos, nrm, sel, [0, 0, 0], [0, 0, 1], 0.01, 0.01, 0.3, 1);
    expect(out[0]).toBeCloseTo(0.2, 6);
    expect(out[3]).toBeCloseTo(0.8, 6);

    // Normal radial extremes (+1 / -1): bins 8 and 0 must not mix across the grid seam.
    const posN = new Float32Array([0.03, 0, 0.01, 0.03, 0, 0.01]);
    const nrmN = new Float32Array([1, 0, 0, -1, 0, 0]);
    const lightN = new Float32Array([0.25, 0.25, 0.25, 0.75, 0.75, 0.75]);
    const outN = axialAverageLight(lightN, 3, posN, nrmN, sel, [0, 0, 0], [0, 0, 1], 0.01, 0.01, 0.24, 1);
    expect(outN[0]).toBeCloseTo(0.25, 6);
    expect(outN[3]).toBeCloseTo(0.75, 6);

    // Radial bins 0 and 2 (dr=.01 relative to r0=.03) with bin 1 empty: smoothing radius 1
    // must not wrap the radial seam and mix bin 0 with bin 2.
    const posR = new Float32Array([0.03, 0, 0.01, 0.051, 0, 0.01]);
    const nrmR = new Float32Array([1, 0, 0, 1, 0, 0]);
    const lightR = new Float32Array([0.2, 0.2, 0.2, 0.8, 0.8, 0.8]);
    const outR = axialAverageLight(lightR, 3, posR, nrmR, sel, [0, 0, 0], [0, 0, 1], 0.01, 0.01, 0.3, 1);
    expect(outR[0]).toBeCloseTo(0.2, 6);
    expect(outR[3]).toBeCloseTo(0.8, 6);
  });

  it('smooth=1 averages count-weighted neighbours and clips at the axial lower bound', () => {
    // z0=.01, dz=.01: values .01/.021/.032 land in bins 0/1/2 without boundary rounding
    const pos = new Float32Array([
      0.03, 0, 0.01,
      0.03, 0, 0.01,
      0.03, 0, 0.021,
      0.03, 0, 0.032,
    ]);
    const nrm = new Float32Array([1, 0, 0, 1, 0, 0, 1, 0, 0, 1, 0, 0]);
    const sel = new Uint8Array([1, 1, 1, 1]);
    const light = new Float32Array([
      0.2, 0.2, 0.2,
      0.2, 0.2, 0.2,
      0.8, 0.8, 0.8,
      0.9, 0.9, 0.9,
    ]);
    const out = axialAverageLight(light, 3, pos, nrm, sel, [0, 0, 0], [0, 0, 1], 0.01, 0.01, 0.24, 1);
    // z0 sees only bins 0 and 1 (bin -1 clipped): (0.2 + 0.2 + 0.8) / 3
    expect(out[0]).toBeCloseTo(0.4, 6);
    expect(out[3]).toBeCloseTo(0.4, 6);
    // z1 sees bins 0, 1 and 2: (0.2 + 0.2 + 0.8 + 0.9) / 4
    expect(out[6]).toBeCloseTo(0.525, 6);
    // z2 sees bins 1 and 2: (0.8 + 0.9) / 2
    expect(out[9]).toBeCloseTo(0.85, 6);
  });

  it('makes lighting identical under yaw rotation and preserves mean of the bin', () => {
    const n = 12;
    const pos = new Float32Array(n * 3), nrm = new Float32Array(n * 3), sel = new Uint8Array(n);
    const light = new Float32Array(n * 3);
    for (let i = 0; i < n; i++) {
      const a = (2 * Math.PI * i) / n;
      pos.set([0.03 * Math.cos(a), 0.03 * Math.sin(a), 0.01], i * 3);
      nrm.set([Math.cos(a), Math.sin(a), 0], i * 3);
      sel[i] = 1;
      light.set([0.1 + i * 0.05, 0.2 + i * 0.02, 0.3], i * 3);
    }
    const out = axialAverageLight(light, 3, pos, nrm, sel, [0, 0, 0], [0, 0, 1], 0.02, 0.02, 0.3, 0);
    const mean = light.filter((_, i) => i % 3 === 0).reduce((a, b) => a + b, 0) / n;
    for (let i = 0; i < n; i++) {
      expect(out[i * 3]).toBeCloseTo(mean, 5);
      expect(out[i * 3 + 1]).toBeCloseTo((0.2 + 0.02 * (n - 1) / 2), 5);
    }
    // yaw the whole part and its normals: same invariant output
    const rot = (arr: Float32Array) => {
      const o = new Float32Array(arr);
      for (let i = 0; i < n; i++) {
        const x = arr[i * 3], y = arr[i * 3 + 1], c = Math.cos(1.1), s = Math.sin(1.1);
        o[i * 3] = c * x - s * y; o[i * 3 + 1] = s * x + c * y;
      }
      return o;
    };
    const out2 = axialAverageLight(light, 3, rot(pos), rot(nrm), sel, [0, 0, 0], [0, 0, 1], 0.02, 0.02, 0.3, 0);
    for (let i = 0; i < n * 3; i++) expect(out2[i]).toBeCloseTo(out[i], 6);
  });
});

describe('shadow-decal content helpers (scene/bake.py decal_values port)', () => {
  it('smoothstep and fadeAt match production FADE constants', () => {
    expect(smoothstep(0, 1, -1)).toBe(0);
    expect(smoothstep(0, 1, 0.5)).toBeCloseTo(0.5, 9);
    expect(smoothstep(0, 1, 2)).toBe(1);
    expect(fadeAt([-0.25, -0.15, 0.95], 'day')).toBe(0);
    expect(fadeAt([10, 10, 10], 'night')).toBe(1);
    expect(fadeAt([-1.52, -0.4, 1.45], 'day')).toBeCloseTo(0.2449, 3);
    expect(fadeAt([-1.52, -0.4, 1.45], 'night')).toBeCloseTo(0.6548, 3);
  });

  it('ramps only fading borders and respects decal axis selection', () => {
    const pos = new Float32Array([
      0, 0.5, 0, // floor x=a0 border -> fade
      0.5, 0.5, 0, // interior
      0.5, 1.0, 0, // b1 border, flag 3 is off -> no fade
      0.05, 0.5, 0.5,
    ]);
    const floor = decalRamp(pos, [0, 1, 0, 1], 'xy', [1, 1, 1, 0], 0.15);
    expect(floor[0]).toBe(0);
    expect(floor[1]).toBe(1);
    expect(floor[2]).toBe(1);
    expect(floor[3]).toBeCloseTo(smoothstep(0, 0.15, 0.05), 6);
    // wall uses x/z; y variation is ignored
    const wall = decalRamp(new Float32Array([0.5, 99, 0.5]), [0, 1, 0, 1], 'xz', [1, 1, 1, 1], 0.15);
    expect(wall[0]).toBe(1);
  });

  it('blurs over valid samples only and preserves invalid values', () => {
    const img = new Float32Array([0, 0, 0, 0, 3, 0, 0, 0, 0]);
    const all = new Uint8Array(9).fill(1);
    const out = boxBlurValid(img, all, 3, 3, 1, 1);
    expect(out[4]).toBeCloseTo(3 / 9, 6);
    expect(out[0]).toBeCloseTo(3 / 9, 6);
    const valid = new Uint8Array([1, 1, 1, 1, 0, 1, 1, 1, 1]);
    const out2 = boxBlurValid(img, valid, 3, 3, 1, 1);
    expect(out2[4]).toBe(3); // invalid sample keeps its own value
    // valid neighbours exclude the center invalid sample -> 0 around
    expect(out2[0]).toBeCloseTo(0, 6);
    // convolution uses convolved weights: one nonzero valid neighbor beside the invalid hole
    // spreads to all valid texels over 8 valid weights (toroidal 3x3), matching bake.py
    const holeImg = new Float32Array([0, 1, 0, 0, 3, 0, 0, 0, 0]);
    const holeValid = new Uint8Array([1, 1, 1, 1, 0, 1, 1, 1, 1]);
    const holeOut = boxBlurValid(holeImg, holeValid, 3, 3, 1, 1);
    expect(holeOut[1]).toBeCloseTo(0.125, 6);
    expect(holeOut[4]).toBe(3);
  });

  it('computes decal ratio, darkening and display encoding', () => {
    expect(decalRatio(0.5, 1, 0)).toBeCloseTo(0.5, 6);
    expect(decalRatio(2, 1, 0)).toBe(1);
    expect(decalRatio(0, 1, 0)).toBe(0);
    expect(srgb(0)).toBe(0);
    expect(srgb(0.0031308)).toBeCloseTo(0.04045, 4);
    expect(decalContentValue(1, 1, 1)).toBeCloseTo(1, 12);
    expect(decalContentValue(0, 1, 1)).toBe(0);
    expect(decalContentValue(0.5, 1, 1)).toBeCloseTo(0.8702076, 6);
    expect(decalContentValue(0.5, 1, 1)).toBeCloseTo(srgb(Math.pow(0.5, 1 / 2.2)), 9);
    expect(decalContentValue(0, 0, 1)).toBeCloseTo(1, 12);
    expect(decalContentValue(0, 1, 0)).toBeCloseTo(1, 12);
  });
});

describe('weighted lightmap atlas allocation prototype', () => {
  it('maps production build.py uvw weights by part name', () => {
    expect(partLightmapWeight('desk_top')).toBe(2.0);
    expect(partLightmapWeight('paddle_btns')).toBe(6.0);
    expect(partLightmapWeight('cat_head')).toBe(2.4);
    expect(partLightmapWeight('cat_tail')).toBe(1.6);
    expect(partLightmapWeight('fan_blade_0')).toBe(0.9);
    expect(partLightmapWeight('fan_blade_3')).toBe(0.9);
    expect(partLightmapWeight('fan_housing')).toBe(1.3);
    expect(partLightmapWeight('srv_slots')).toBe(4.0);
    expect(partLightmapWeight('srv_bayh_0')).toBe(4.0);
    expect(partLightmapWeight('srv_bayh_1')).toBe(4.0);
    expect(partLightmapWeight('srv_power')).toBe(4.0);
    expect(partLightmapWeight('srv_bay_0')).toBe(0.6);
    expect(partLightmapWeight('srv_body')).toBe(0.6);
    expect(partLightmapWeight('stand_bracket')).toBe(0.8);
    expect(partLightmapWeight('stand_base')).toBe(0.9);
    expect(partLightmapWeight('slide0_fin')).toBe(2.0);
    expect(partLightmapWeight('slide0_sole')).toBe(0.9);
    expect(partLightmapWeight('conduit')).toBe(0.35);
    expect(partLightmapWeight('unknown_part')).toBe(1.0);
  });

  it('packs deterministically without overlap and preserves weighted proportions', () => {
    const items = [
      { name: 'a', target: 't', areaM2: 0.01, weight: 1, weightedArea: 0.01 },
      { name: 'b', target: 't', areaM2: 0.01, weight: 4, weightedArea: 0.04 },
      { name: 'c', target: 't', areaM2: 0.005, weight: 2, weightedArea: 0.01 },
    ];
    const p1 = packAtlas(items, 512, 512, 2);
    const p2 = packAtlas(items, 512, 512, 2);
    expect(p1).toEqual(p2);
    expect(p1.rects).toHaveLength(3);
    expect(p1.coverage).toBeGreaterThan(0.1);
    expect(p1.coverage).toBeLessThan(0.8);
    for (const r of p1.rects) {
      expect(r.x).toBeGreaterThanOrEqual(2);
      expect(r.y).toBeGreaterThanOrEqual(2);
      expect(r.x + r.w).toBeLessThanOrEqual(512 - 2 + 1);
      expect(r.y + r.h).toBeLessThanOrEqual(512 - 2 + 1);
    }
    for (let i = 0; i < p1.rects.length; i++) {
      for (let j = i + 1; j < p1.rects.length; j++) {
        const a = p1.rects[i], b = p1.rects[j];
        const overlap = a.x < b.x + b.w && b.x < a.x + a.w && a.y < b.y + b.h && b.y < a.y + a.h;
        expect(overlap).toBe(false);
      }
    }
    const byName = Object.fromEntries(p1.rects.map((r) => [r.name, r]));
    expect(byName.b.w * byName.b.h).toBeGreaterThan(byName.a.w * byName.a.h);
  });

  it('committed visual-metadata.json is deterministic, complete and path-free', () => {
    expect(meta.version).toBe(1);
    expect(meta.atlas.width).toBe(4096);
    expect(meta.atlas.height).toBe(3580);
    expect(meta.atlas.rects).toHaveLength(meta.atlas.partCount);
    expect(meta.atlas.partCount).toBe(259);
    const atlasTargets = Object.entries(spec.nodes).filter(([, n]) => n.kind === 'mesh' && n.uv === 'atlas').map(([n]) => n);
    const expectedParts = atlasTargets
      .filter((t) => spec.assembly.sourceMap[t])
      .flatMap((t) => spec.assembly.sourceMap[t])
      .sort();
    expect(meta.atlas.rects.map((r: any) => r.name).sort()).toEqual(expectedParts);
    const seen = new Set<string>();
    const rects = meta.atlas.rects as { name: string; rectPx: number[] }[];
    for (const r of rects) {
      expect(seen.has(r.name)).toBe(false);
      seen.add(r.name);
      const [x, y, w, h] = r.rectPx;
      expect(w).toBeGreaterThan(0);
      expect(h).toBeGreaterThan(0);
      expect(x).toBeGreaterThanOrEqual(2);
      expect(y).toBeGreaterThanOrEqual(2);
      expect(x + w).toBeLessThanOrEqual(4096 - 2 + 1);
      expect(y + h).toBeLessThanOrEqual(3580 - 2 + 1);
    }
    for (let i = 0; i < rects.length; i++) {
      const [ax, ay, aw, ah] = rects[i].rectPx;
      for (let j = i + 1; j < rects.length; j++) {
        const [bx, by, bw, bh] = rects[j].rectPx;
        expect(ax < bx + bw && bx < ax + aw && ay < by + bh && by < ay + ah).toBe(false);
      }
    }
    expect(meta.atlas.coverage).toBeGreaterThan(0.2);
    expect(meta.atlas.coverage).toBeLessThan(0.6);
    expect(meta.rotatingCat.mode).toBe('axisymmetric-average');
    expect(meta.rotatingCat.nodes).toEqual(['cat_head', 'cat_tail']);
    expect(meta.rotatingCat.axis).toEqual([0, 0, 1]);
    expect(meta.rotatingCat.grid).toEqual({ dr: 0.003, dz: 0.003, dn: 0.24, nr: 0.24, smooth: 1 });
    expect(meta.blades.axisLocal).toEqual([0, 0, 1]);
    expect(meta.blades.parent).toBe('desk_rig');
    expect(meta.blades.step).toBe(0.0015);
    const bladeWorld = worldMatrices(spec).get('fan_blades')!;
    const hub = new Vector3(0, 0, 0).applyMatrix4(bladeWorld);
    const axis = new Vector3(0, 0, 1).transformDirection(bladeWorld);
    for (const [i, v] of [hub.x, hub.y, hub.z].entries()) expect(meta.blades.worldHub[i]).toBeCloseTo(v, 6);
    for (const [i, v] of [axis.x, axis.y, axis.z].entries()) expect(meta.blades.worldAxis[i]).toBeCloseTo(v, 6);
    expect(meta.atlas.sizeBasis).toContain('4096x3580');
    expect(meta.atlas.sizeBasis).toContain('4096');
    expect(meta.decals.shadow_floor.axes).toBe('xy');
    expect(meta.decals.shadow_floor.parent).toBeNull();
    expect(meta.decals.shadow_wall.axes).toBe('xz');
    expect(meta.decals.shadow_wall.parent).toBe('desk_rig');
    expect(meta.decals.shadow_floor.parent_map).toBeUndefined();
    expect(meta.decals.shadow_wall.parent_map).toBeUndefined();
    expect(meta.decals.windowFade.day).toBeGreaterThan(0);
    expect(meta.decals.windowFade.night).toBeGreaterThan(meta.decals.windowFade.day);
    const text = JSON.stringify(meta);
    expect(text).not.toMatch(/\/tmp|sculta-assembly-|\/home\/alxnko/);
  });
});
