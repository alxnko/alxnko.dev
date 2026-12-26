// The cat's meow reaction (docs/design/after-hours/NOTES.md, "Model and motion"): an ear flick,
// an ease toward the pointer and a tail swing, on one clock. Runs only while it moves.
import { Euler, Float32BufferAttribute, Matrix4, Mesh, type Object3D, Quaternion, Vector3 } from 'three';

export const MEOW_MS = 1260;
type Keys = readonly (readonly [number, number])[];
const EAR: Keys = [[0, 0], [80, 9], [150, -2], [215, 0]]; // degrees, outward
const HEAD: Keys = [[110, 0], [360, 1], [650, 1], [1080, 0]]; // share of the turn
const TAIL: Keys = [[215, 0], [470, 6], [840, -1.5], [1260, 0]]; // degrees, outward

function at(keys: Keys, t: number): number {
  if (t <= keys[0][0]) return keys[0][1];
  for (let i = 1; i < keys.length; i++) {
    const [t1, v1] = keys[i];
    if (t > t1) continue;
    const [t0, v0] = keys[i - 1];
    const k = (t - t0) / (t1 - t0);
    return v0 + (v1 - v0) * k * k * (3 - 2 * k);
  }
  return keys[keys.length - 1][1];
}
const DEG = Math.PI / 180;
const EAR_MAX = 8;
export const EYE_ASLEEP = 0.025;
/** Eye node scale.y for an openness of 0 (asleep) .. 1 (awake). */
export const eyeScale = (open: number) => EYE_ASLEEP + (1 - EYE_ASLEEP) * (open >= 0 ? Math.min(1, open) : 0);
/** Ear node turn about its local Z, radians, within the authored ±8 degrees. */
export const earTurn = (deg: number) => (Number.isFinite(deg) ? Math.max(-EAR_MAX, Math.min(EAR_MAX, deg)) : 0) * DEG;

/** Head limits from rest, so the cheek stays on the paw. */
export const HEAD_LIMITS = { yaw: 18 * DEG, pitch: 7 * DEG, roll: 6 * DEG };
/** `want` with its turn away from `rest` clamped per axis, in the frame of `forward` and `up`
 *  (both in the head's parent frame). Writes into `want`. */
export function clampHead(rest: Quaternion, want: Quaternion, forward: Vector3, up: Vector3): Quaternion {
  const y = up.clone().normalize();
  const z = forward.clone().addScaledVector(y, -forward.dot(y)).normalize();
  const basis = new Quaternion().setFromRotationMatrix(new Matrix4().makeBasis(new Vector3().crossVectors(y, z), y, z));
  const back = basis.clone().invert();
  const delta = back.clone().multiply(want).multiply(rest.clone().invert()).multiply(basis);
  const e = new Euler().setFromQuaternion(delta, 'YXZ');
  const lim = (v: number, m: number) => Math.max(-m, Math.min(m, v));
  e.set(lim(e.x, HEAD_LIMITS.pitch), lim(e.y, HEAD_LIMITS.yaw), lim(e.z, HEAD_LIMITS.roll), 'YXZ');
  want.copy(basis).multiply(delta.setFromEuler(e)).multiply(back).multiply(rest);
  return Number.isFinite(want.x + want.y + want.z + want.w) ? want : want.copy(rest);
}
export const meowPose = (ms: number) => ({ ear: at(EAR, ms), head: at(HEAD, ms), tail: at(TAIL, ms) });

/** The ears are closed shells of their own inside the head mesh: the highest of the small
 *  connected parts is turned about its base. Returns null when the head is one piece (an older
 *  model), and the reaction then simply has no ear. */
export function findEar(head: Object3D, forward: Vector3): ((deg: number) => void) | null {
  head.updateWorldMatrix(true, true);
  const toHead = head.matrixWorld.clone().invert();
  let best: { mesh: Mesh; ids: number[]; pts: Vector3[]; top: number } | null = null;
  let parts = 0, total = 0;
  const found: { mesh: Mesh; ids: number[]; pts: Vector3[]; top: number }[] = [];
  head.traverse((c) => {
    const mesh = c as Mesh;
    const pos = mesh.isMesh ? mesh.geometry.getAttribute('position') : null;
    if (!pos) return;
    const m = toHead.clone().multiply(mesh.matrixWorld);
    const pts = Array.from({ length: pos.count }, (_, i) => new Vector3().fromBufferAttribute(pos, i).applyMatrix4(m));
    // weld by position: normals and UV seams split vertices of one surface
    const first = new Map<string, number>();
    const parent = pts.map((p, i) => {
      const k = `${p.x.toFixed(4)},${p.y.toFixed(4)},${p.z.toFixed(4)}`;
      const j = first.get(k);
      if (j === undefined) first.set(k, i);
      return j ?? i;
    });
    const root = (i: number): number => { while (parent[i] !== i) i = parent[i] = parent[parent[i]]; return i; };
    const index = mesh.geometry.index;
    const n = index ? index.count : pos.count;
    for (let i = 0; i + 2 < n; i += 3) {
      const [a, b, d] = [0, 1, 2].map((k) => root(index ? index.getX(i + k) : i + k));
      parent[b] = a;
      parent[root(d)] = a;
    }
    const groups = new Map<number, number[]>();
    pts.forEach((_, i) => { const r = root(i); (groups.get(r) ?? groups.set(r, []).get(r)!).push(i); });
    for (const ids of groups.values()) {
      parts++;
      total += ids.length;
      found.push({ mesh, ids, pts: ids.map((i) => pts[i]), top: Math.max(...ids.map((i) => pts[i].y)) });
    }
  });
  if (parts < 2) return null;
  for (const f of found) if (f.ids.length < total * 0.4 && (!best || f.top > best.top)) best = f;
  if (!best) return null;
  const { mesh, ids, pts, top } = best;
  const low = Math.min(...pts.map((p) => p.y));
  const basePts = pts.filter((p) => p.y <= low + (top - low) * 0.15);
  const base = basePts.reduce((s, p) => s.add(p), new Vector3()).divideScalar(basePts.length);
  const tip = pts.reduce((a, p) => (p.y > a.y ? p : a));
  const axis = forward.clone().normalize();
  // outward: the sign that carries the tip away from the head's middle
  const side = new Vector3().crossVectors(axis, tip.clone().sub(base)).dot(new Vector3(base.x, 0, base.z)) >= 0 ? 1 : -1;
  // floats, so a turned tip cannot overflow a quantised attribute
  const src = mesh.geometry.getAttribute('position');
  const pos = new Float32BufferAttribute(src.count * 3, 3);
  for (let i = 0; i < src.count; i++) pos.setXYZ(i, src.getX(i), src.getY(i), src.getZ(i));
  mesh.geometry.setAttribute('position', pos);
  const back = toHead.clone().multiply(mesh.matrixWorld).invert();
  const v = new Vector3();
  return (deg) => {
    ids.forEach((id, i) => {
      v.copy(pts[i]).sub(base).applyAxisAngle(axis, (side * deg * Math.PI) / 180).add(base).applyMatrix4(back);
      pos.setXYZ(id, v.x, v.y, v.z);
    });
    pos.needsUpdate = true;
  };
}
