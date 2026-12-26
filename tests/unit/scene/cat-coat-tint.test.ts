import { Color } from 'three';
import { describe, expect, it } from 'vitest';
import { bakedMaterial, tintedMaterial } from '../../../src/scene/materials';
import { Texture } from 'three';

describe('cat coat tint', () => {
  const baked = bakedMaterial(new Texture(), new Texture(), 0);
  it('masks the tint to the coat for the cat only', () => {
    expect(tintedMaterial(baked, new Color(), true).fragmentShader).toContain('smoothstep(0.6, 0.78');
    expect(tintedMaterial(baked, new Color()).fragmentShader).toContain('c * uTint');
  });
});
