import { describe, expect, it } from 'vitest';
import { parseManifest } from '../../../src/scene/manifest';

const base = {
  version: '1', deskBase: 0.74, presets: [0.74, 0.9, 1.12], range: [0.7, 1.2],
  files: { glb: 'desk.glb', atlas: { day: { 2048: 'd2.webp', 1024: 'd1.webp' }, night: { 2048: 'n2.webp', 1024: 'n1.webp' } } },
};

describe('parseManifest', () => {
  it('reads the day floor-shadow slide when baked', () => {
    const m = parseManifest({ ...base, nodes: { shadow_floor: { runtime: { sunShiftPerMetre: [1.56, 0, -0.76] } } } });
    expect(m.sunShift).toEqual([1.56, 0, -0.76]);
  });

  it('leaves it out for older builds or bad values', () => {
    expect(parseManifest(base).sunShift).toBeUndefined();
    expect(parseManifest({ ...base, nodes: { shadow_floor: { runtime: { sunShiftPerMetre: [1, 'x', 0] } } } }).sunShift).toBeUndefined();
  });

  it("reads the cat's resting gaze when baked", () => {
    const m = parseManifest({ ...base, nodes: { cat_body: { headForward: [0.7154, 0.1045, 0.6908] } } });
    expect(m.headForward).toEqual([0.7154, 0.1045, 0.6908]);
    expect(parseManifest({ ...base, nodes: { cat_body: { headForward: [0, 0, 0] } } }).headForward).toBeUndefined();
  });

  it('rejects a manifest missing required fields', () => {
    expect(() => parseManifest({ ...base, deskBase: 'x' })).toThrow();
  });

  it('reads optional runtime-PBR assets and ignores malformed ones', () => {
    const pbr = { glb: 'desk-lit.glb', albedo: { 2048: 'a2.webp', 1024: 'a1.webp' }, orm: 'orm.webp' };
    expect(parseManifest({ ...base, files: { ...base.files, pbr } }).files.pbr).toEqual(pbr);
    expect(parseManifest({ ...base, files: { ...base.files, pbr: { glb: 'x.glb' } } }).files.pbr).toBeUndefined();
  });
});
