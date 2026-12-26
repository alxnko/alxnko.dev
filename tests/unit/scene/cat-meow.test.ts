import { Euler, Quaternion, Vector3 } from 'three';
import { describe, expect, it } from 'vitest';
import { catTint, linear, PRESETS } from '../../../src/lib/rgb';
import tokens from '../../../design/tokens.json';
import { clampHead, earTurn, EYE_ASLEEP, eyeScale, HEAD_LIMITS } from '../../../src/scene/cat-meow';

const DEG = Math.PI / 180;

describe('cat blink, ear and head clamp', () => {
  it('maps openness to the eye scale and keeps it in range', () => {
    expect(eyeScale(0)).toBe(EYE_ASLEEP);
    expect(eyeScale(1)).toBe(1);
    expect(eyeScale(3)).toBe(1);
    expect(eyeScale(NaN)).toBe(EYE_ASLEEP);
  });
  it('limits the ear to ±8 degrees', () => {
    expect(earTurn(9)).toBeCloseTo(8 * DEG);
    expect(earTurn(-30)).toBeCloseTo(-8 * DEG);
    expect(earTurn(NaN)).toBe(0);
  });
  it('leaves the baked coat alone by default and recolours it against the jade', () => {
    expect(catTint('green', 'green', tokens.primitive.scene.cat)).toEqual([1, 1, 1]);
    expect(catTint('off', 'pink', tokens.primitive.scene.cat)).toEqual([1, 1, 1]);
    const jade = linear(tokens.primitive.scene.cat), pink = linear(PRESETS.pink.tint);
    catTint('pink', 'pink', tokens.primitive.scene.cat).forEach((v, i) => expect(v * jade[i]).toBeCloseTo(pink[i]));
  });
  it('clamps each head axis in the frame of the gaze', () => {
    const up = new Vector3(0, 1, 0), fwd = new Vector3(0.35, 0.2, 0.91).normalize();
    const z = new Vector3(fwd.x, 0, fwd.z).normalize(), x = new Vector3().crossVectors(up, z);
    const rest = new Quaternion();
    for (const [axis, max] of [[up, HEAD_LIMITS.yaw], [x, HEAD_LIMITS.pitch], [z, HEAD_LIMITS.roll]] as const) {
      for (const sign of [1, -1]) {
        const q = clampHead(rest, new Quaternion().setFromAxisAngle(axis, sign * 60 * DEG), fwd, up);
        expect(rest.angleTo(q)).toBeCloseTo(max, 5);
      }
    }
    const inside = new Quaternion().setFromEuler(new Euler(0.05, 0.1, 0.02));
    expect(clampHead(rest, inside.clone(), fwd, up).angleTo(inside)).toBeLessThan(1e-6);
  });
});
