// The head moves inside HEAD_LIMITS (clampHead) and the left ear flicks: at no pose may an ear sink
// into the body, or the head sink into the fan drum it rests on. CI never runs Blender.
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { NodeIO } from '@gltf-transform/core';
import { ALL_EXTENSIONS } from '@gltf-transform/extensions';
import { dequantize } from '@gltf-transform/functions';
import { MeshoptDecoder } from 'meshoptimizer';
import { Box3, Matrix4, Quaternion, Ray, Triangle, Vector3 } from 'three';
import { beforeAll, describe, expect, it } from 'vitest';
import manifest from '../../../public/scene/manifest.json';
import { clampHead, earTurn, HEAD_LIMITS } from '../../../src/scene/cat-meow';

const DEG = Math.PI / 180;
const SKIN = 0.0005; // contact closer than this is a touch, not clipping
type Solid = { tris: Vector3[]; box: Box3 }; // triangle soup of one closed shell

const depthOver = (p: Vector3, s: Solid): boolean => {
  if (!s.box.containsPoint(p)) return false;
  const ray = new Ray(p, new Vector3(0.5377, 0.6123, 0.5793).normalize()), hit = new Vector3();
  let n = 0;
  for (let t = 0; t < s.tris.length; t += 3) if (ray.intersectTriangle(s.tris[t], s.tris[t + 1], s.tris[t + 2], false, hit)) n++;
  if (n % 2 === 0) return false;
  const tri = new Triangle();
  for (let t = 0; t < s.tris.length; t += 3) {
    tri.set(s.tris[t], s.tris[t + 1], s.tris[t + 2]).closestPointToPoint(p, hit);
    if (hit.distanceTo(p) <= SKIN) return false;
  }
  return true;
};

let soup: (name: string) => Vector3[];
let origin: (name: string) => Vector3;

beforeAll(async () => {
  await MeshoptDecoder.ready;
  const io = new NodeIO().registerExtensions(ALL_EXTENSIONS).registerDependencies({ 'meshopt.decoder': MeshoptDecoder });
  const doc = await io.read(fileURLToPath(new URL(`../../../public/scene/${manifest.files.glb}`, import.meta.url)));
  await doc.transform(dequantize());
  const node = (n: string) => doc.getRoot().listNodes().find((x) => x.getName() === n)!;
  soup = (name) => {
    const geo = node(name + '__geo'), m = new Matrix4().fromArray(geo.getWorldMatrix());
    return geo.getMesh()!.listPrimitives().flatMap((prim) => {
      const at = prim.getAttribute('POSITION')!.getArray()!;
      return [...prim.getIndices()!.getArray()!].map((i) => new Vector3(at[i * 3], at[i * 3 + 1], at[i * 3 + 2]).applyMatrix4(m));
    });
  };
  origin = (name) => new Vector3().setFromMatrixPosition(new Matrix4().fromArray(node(name).getWorldMatrix()));
});

const unique = (pts: Vector3[]) => [...new Map(pts.map((p) => [p.toArray().join(), p])).values()];

/** Connected shells of a mesh lying wholly inside `within`. */
const shells = (tris: Vector3[], within: Box3): Solid[] => {
  const ids = new Map<string, number>();
  const vid = tris.map((p) => {
    const k = p.toArray().map((v) => Math.round(v * 1e5)).join();
    return ids.get(k) ?? ids.set(k, ids.size).get(k)!;
  });
  const parent = [...Array(ids.size).keys()];
  const root = (i: number): number => (parent[i] === i ? i : (parent[i] = root(parent[i])));
  for (let t = 0; t < tris.length; t += 3) {
    parent[root(vid[t])] = root(vid[t + 1]);
    parent[root(vid[t + 1])] = root(vid[t + 2]);
  }
  const out = new Map<number, Vector3[]>();
  for (let t = 0; t < tris.length; t += 3) {
    const r = root(vid[t]);
    (out.get(r) ?? out.set(r, []).get(r)!).push(tris[t], tris[t + 1], tris[t + 2]);
  }
  return [...out.values()].map((s) => ({ tris: s, box: new Box3().setFromPoints(s) })).filter((s) => within.containsBox(s.box));
};

/** Every extreme and middle of yaw/pitch/roll, through the runtime clamp itself. */
function poses(): Quaternion[] {
  const up = new Vector3(0, 1, 0);
  const forward = new Vector3(...(manifest.nodes.cat_body.headForward as [number, number, number])).normalize();
  const z = forward.clone().addScaledVector(up, -forward.dot(up)).normalize();
  const x = new Vector3().crossVectors(up, z);
  const rest = new Quaternion();
  const steps = [-1, -0.5, 0, 0.5, 1];
  return steps.flatMap((yaw) => steps.flatMap((pitch) => steps.map((roll) => {
    const want = new Quaternion().setFromAxisAngle(up, yaw * HEAD_LIMITS.yaw)
      .multiply(new Quaternion().setFromAxisAngle(x, pitch * HEAD_LIMITS.pitch))
      .multiply(new Quaternion().setFromAxisAngle(z, roll * HEAD_LIMITS.roll));
    return clampHead(rest, want, forward, up);
  })));
}

describe('cat clearance across the runtime head clamp', () => {
  it('keeps both ears out of the body, ear flick included', () => {
    const body = soup('cat_body'), solid = { tris: body, box: new Box3().setFromPoints(body) };
    const pivot = origin('cat_head');
    for (const [name, flicks] of [['cat_ear_l', [-2, 0, 8]], ['cat_ear_r', [0]]] as const) {
      const base = origin(name), pts = unique(soup(name));
      let worst = 0;
      for (const flick of flicks) {
        const fq = new Quaternion().setFromAxisAngle(new Vector3(0, 0, 1), earTurn(flick));
        const flicked = pts.map((p) => p.clone().sub(base).applyQuaternion(fq).add(base).sub(pivot));
        for (const q of poses()) worst = Math.max(worst, flicked.filter((p) => depthOver(p.clone().applyQuaternion(q).add(pivot), solid)).length);
      }
      expect(worst, `${name} vertices inside the body`).toBe(0);
    }
  }, 120_000);

  it('keeps the head and ears out of the fan drum and its rings', () => {
    // the drum, bezel and LED ring: the large closed shells around the fan
    const fan = new Box3(new Vector3(-0.62, 0.73, 0.18), new Vector3(-0.36, 0.95, 0.33));
    const solids = ['desk_baked', 'fan_ring'].flatMap((n) => shells(soup(n), fan)).filter((s) => s.tris.length >= 900 * 3);
    expect(solids.length).toBeGreaterThanOrEqual(3);
    const pivot = origin('cat_head');
    const pts = ['cat_head', 'cat_ear_l', 'cat_ear_r'].flatMap((n) => unique(soup(n))).map((p) => p.sub(pivot));
    const near = new Box3().copy(solids[0].box);
    for (const s of solids) near.union(s.box);
    let worst = 0;
    for (const q of poses()) {
      const moved = pts.map((p) => p.clone().applyQuaternion(q).add(pivot)).filter((p) => near.containsPoint(p));
      worst = Math.max(worst, moved.filter((p) => solids.some((s) => depthOver(p, s))).length);
    }
    expect(worst, 'cat head vertices inside the fan').toBe(0);
  }, 120_000);
});
