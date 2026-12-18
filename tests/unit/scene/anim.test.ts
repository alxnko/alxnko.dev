import { describe, expect, it } from 'vitest';
import {
  CAT_GAZE, CAT_HEAD_MAX, catStep, clampQuat, constrainGaze, damp, finiteVec3, frameDt, frameInterval,
  nextFlickIn, quatAngle, Tween, unitQuat, type CatState,
} from '../../../src/scene/anim';

const idle: CatState = { mode: 'idle', since: 0, lastActivity: 0 };

describe('cat state machine', () => {
  it('idle → notice on activity → watch after 400 ms → idle 4 s after last activity', () => {
    let s = catStep(idle, 1000, { activity: true });
    expect(s.mode).toBe('notice');
    s = catStep(s, 1300);
    expect(s.mode).toBe('notice');
    s = catStep(s, 1400);
    expect(s.mode).toBe('watch');
    s = catStep(s, 3000, { activity: true });
    s = catStep(s, 6999);
    expect(s.mode).toBe('watch');
    s = catStep(s, 7000);
    expect(s.mode).toBe('idle');
  });
  it('stays idle without activity', () => expect(catStep(idle, 99999).mode).toBe('idle'));
  it('stare overrides any mode for 3 s then returns to idle', () => {
    let s = catStep({ mode: 'watch', since: 0, lastActivity: 0 }, 100, { stare: true });
    expect(s.mode).toBe('stare');
    s = catStep(s, 3000, { activity: true });
    expect(s.mode).toBe('stare');
    s = catStep(s, 3100);
    expect(s.mode).toBe('idle');
  });
});

describe('timing helpers', () => {
  it('flick interval is 15–40 s', () => {
    expect(nextFlickIn(() => 0)).toBe(15);
    expect(nextFlickIn(() => 0.999999)).toBeCloseTo(40, 3);
  });
  it('tween eases from a to b and clamps', () => {
    const t = new Tween(0.74, 1.12, 1000, 1500);
    expect(t.value(0)).toBeCloseTo(0.74);
    expect(t.value(1750)).toBeCloseTo(0.93);
    expect(t.value(99999)).toBeCloseTo(1.12);
    expect(t.done(2500)).toBe(true);
  });
  it('render policy', () => {
    expect(frameInterval({ animating: true, hidden: false, reducedMotion: false, idleMs: 0 })).toBe(0);
    expect(frameInterval({ animating: false, hidden: false, reducedMotion: false, idleMs: 5000 })).toBe(50);
    expect(frameInterval({ animating: false, hidden: false, reducedMotion: false, idleMs: 61000 })).toBe(125);
    expect(frameInterval({ animating: false, hidden: false, reducedMotion: true, idleMs: 0 })).toBeNull();
    expect(frameInterval({ animating: true, hidden: true, reducedMotion: false, idleMs: 0 })).toBeNull();
    // a spinning fan keeps a steady frame rate however long the page has been idle
    expect(frameInterval({ animating: false, hidden: false, reducedMotion: false, idleMs: 61000, spinning: true })).toBe(33);
    expect(frameInterval({ animating: false, hidden: true, reducedMotion: false, idleMs: 0, spinning: true })).toBeNull();
  });
});

describe('constrainGaze', () => {
  const D = Math.PI / 180;
  const lim = { yaw: 50 * D, up: 12 * D, down: 20 * D };
  const el = (v: number[]) => Math.asin(v[1]) / D;
  const az = (v: number[]) => Math.atan2(v[0], v[2]) / D;
  it('passes a target inside the range through', () => {
    const v = constrainGaze([0, 0, 1], [0.2, 0.05, 1], [0, 1, 0], lim);
    expect(az(v)).toBeCloseTo(Math.atan2(0.2, 1) / D, 1);
  });
  it('never looks steeply up (head would go into the body)', () => {
    const v = constrainGaze([0, 0, 1], [0, 1, 0.01], [0, 1, 0], lim);
    expect(el(v)).toBeLessThanOrEqual(12.01);
  });
  it('clamps sideways and downward', () => {
    expect(Math.abs(az(constrainGaze([0, 0, 1], [1, 0, -0.5], [0, 1, 0], lim)))).toBeLessThanOrEqual(50.01);
    expect(el(constrainGaze([0, 0, 1], [0, -1, 0.1], [0, 1, 0], lim))).toBeGreaterThanOrEqual(-20.01);
  });
  it('limits are relative to a tilted rest pose', () => {
    const rest = [0, Math.sin(10 * D), Math.cos(10 * D)] as [number, number, number];
    expect(el(constrainGaze(rest, [0, 1, 0.01], [0, 1, 0], lim))).toBeCloseTo(22, 0);
  });
  it('falls back to a finite unit direction for zero or non-finite targets', () => {
    for (const want of [[0, 0, 0], [NaN, 0, 1], [Infinity, 1, 0]]) {
      const v = constrainGaze([0, 0, 1], want as [number, number, number], [0, 1, 0], lim);
      expect(v.every(Number.isFinite)).toBe(true);
      expect(Math.hypot(...v)).toBeCloseTo(1, 6);
    }
  });
});

describe('cat runtime guards', () => {
  const q = (angle: number, axis: [number, number, number] = [0, 1, 0]) => {
    const s = Math.sin(angle / 2), l = Math.hypot(...axis);
    return { x: (axis[0] / l) * s, y: (axis[1] / l) * s, z: (axis[2] / l) * s, w: Math.cos(angle / 2) };
  };

  it('clamps frame dt on both sides and rejects non-finite timestamps', () => {
    expect(frameDt(1100, 1000)).toBeCloseTo(0.1, 6);
    expect(frameDt(1500, 1000)).toBeCloseTo(0.1, 6); // upper bound
    expect(frameDt(900, 1000)).toBe(0); // tab restore / clock skew
    expect(frameDt(NaN, 1000)).toBe(0);
    expect(frameDt(Infinity, 1000)).toBe(0);
    expect(frameDt(1016, 1000)).toBeCloseTo(0.016, 6);
  });

  it('damps independently of frame rate', () => {
    expect(damp(6, 0)).toBe(0);
    expect(damp(6, 0.1)).toBeCloseTo(1 - Math.exp(-0.6), 6);
    expect(1 - damp(6, 0.1)).toBeCloseTo((1 - damp(6, 0.05)) ** 2, 6);
    expect(damp(6, -0.1)).toBe(0);
    expect(damp(NaN, 0.1)).toBe(0);
  });

  it('validates finite vectors and normalized quaternions', () => {
    expect(finiteVec3({ x: 0, y: 1, z: 2 })).toBe(true);
    expect(finiteVec3({ x: 0, y: NaN, z: 2 })).toBe(false);
    expect(unitQuat(q(0.7))).toBe(true);
    expect(unitQuat({ x: 0, y: 0, z: 0, w: 1 })).toBe(true);
    expect(unitQuat({ x: 0, y: 0, z: 0, w: 0 })).toBe(false);
    expect(unitQuat({ x: 0, y: 2, z: 0, w: 0 })).toBe(false);
    expect(unitQuat({ x: NaN, y: 0, z: 0, w: 1 })).toBe(false);
  });

  it('clamps combined head rotations to the limit without changing direction', () => {
    const rest = q(0);
    const want = q(1.2);
    const clamped = clampQuat(rest, want, CAT_HEAD_MAX);
    expect(clamped.every(Number.isFinite)).toBe(true);
    expect(Math.hypot(...clamped)).toBeCloseTo(1, 6);
    const cq = { x: clamped[0], y: clamped[1], z: clamped[2], w: clamped[3] };
    expect(quatAngle(rest, cq)).toBeLessThanOrEqual(CAT_HEAD_MAX + 1e-6);
    expect(quatAngle(rest, cq)).toBeCloseTo(CAT_HEAD_MAX, 5);
    // The clamped rotation stays on the want rotation's axis, not just within the angle bound.
    const axis = (v: number[]) => {
      const l = Math.hypot(v[0], v[1], v[2]);
      return [v[0] / l, v[1] / l, v[2] / l];
    };
    const ca = axis(clamped), wa = axis([want.x, want.y, want.z]);
    expect(ca[0] * wa[0] + ca[1] * wa[1] + ca[2] * wa[2]).toBeCloseTo(1, 6);
    // an in-range target is untouched (up to sign), and bad input falls back to rest
    const inside = q(0.3);
    const pass = clampQuat(rest, inside, CAT_HEAD_MAX);
    expect(quatAngle(rest, { x: pass[0], y: pass[1], z: pass[2], w: pass[3] })).toBeCloseTo(0.3, 6);
    expect(clampQuat(rest, { x: NaN, y: 0, z: 0, w: 1 }, CAT_HEAD_MAX)).toEqual([0, 0, 0, 1]);
    // Non-finite or negative limits clamp to zero (rest), never return an unbounded want.
    for (const bad of [NaN, Infinity, -1]) {
      const z = clampQuat(rest, want, bad);
      expect(z.every(Number.isFinite)).toBe(true);
      expect(quatAngle(rest, { x: z[0], y: z[1], z: z[2], w: z[3] })).toBeLessThanOrEqual(1e-6);
    }
  });

  it('keeps gaze limits small enough for the combined limit', () => {
    expect(CAT_GAZE.yaw).toBeGreaterThan(0);
    expect(CAT_HEAD_MAX).toBeGreaterThan(CAT_GAZE.yaw);
    expect(CAT_HEAD_MAX).toBeLessThan(Math.PI / 3);
  });
});
