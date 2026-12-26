// Cat asset contract + animation contact guards (CI never runs Blender): hierarchy,
// pivots, finite bounds/spheres and head/tail contact across the runtime pose limits.
import { beforeAll, describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { NodeIO, type Node } from '@gltf-transform/core';
import { ALL_EXTENSIONS } from '@gltf-transform/extensions';
import { dequantize } from '@gltf-transform/functions';
import { MeshoptDecoder } from 'meshoptimizer';
import { Matrix4, Quaternion, Ray, Vector3 } from 'three';
import manifest from '../../../public/scene/manifest.json';
import { CAT_GAZE, CAT_HEAD_MAX, clampQuat, constrainGaze, quatAngle, unitQuat } from '../../../src/scene/anim';

const dir = fileURLToPath(new URL('../../../public/scene/', import.meta.url));
const D = Math.PI / 180;
const features = ['cat_ear_l', 'cat_ear_r', 'cat_eye_l', 'cat_eye_r'] as const;
const names = ['cat_body', 'cat_head', 'cat_tail', ...features] as const;
type Part = (typeof names)[number];

let doc: Awaited<ReturnType<NodeIO['read']>>;
let node: (name: string) => Node;

const localMatrix = (n: Node) => new Matrix4().compose(
  new Vector3(...n.getTranslation()), new Quaternion(...n.getRotation()), new Vector3(...n.getScale()),
);
const worldMatrix = (name: string) => {
  const chain: Node[] = [];
  for (let n: Node | null = node(name); n; n = n.getParentNode()) chain.unshift(n);
  const m = new Matrix4();
  for (const n of chain) m.multiply(localMatrix(n));
  return m;
};
const origin = (name: string) => new Vector3().setFromMatrixPosition(worldMatrix(name));
const vertices = (name: string) => {
  const prim = node(name).getMesh()!.listPrimitives()[0];
  const arr = prim.getAttribute('POSITION')!.getArray()!;
  const world = worldMatrix(name);
  const out: Vector3[] = [];
  for (let i = 0; i < arr.length; i += 3) {
    out.push(new Vector3(arr[i], arr[i + 1], arr[i + 2]).applyMatrix4(world));
  }
  return out;
};
const aabb = (pts: Vector3[]) => {
  const min = new Vector3(Infinity, Infinity, Infinity), max = new Vector3(-Infinity, -Infinity, -Infinity);
  for (const p of pts) { min.min(p); max.max(p); }
  return { min, max, size: max.clone().sub(min), center: min.clone().add(max).multiplyScalar(0.5) };
};
const finiteMatrix = (m: Matrix4) => m.elements.every(Number.isFinite);

beforeAll(async () => {
  await MeshoptDecoder.ready;
  const io = new NodeIO().registerExtensions(ALL_EXTENSIONS).registerDependencies({ 'meshopt.decoder': MeshoptDecoder });
  doc = await io.read(dir + manifest.files.glb);
  await doc.transform(dequantize());
  node = (name: string) => doc.getRoot().listNodes().find((n) => n.getName() === name)!;
});

describe('cat GLB geometry and hierarchy', () => {
  it('keeps the authored hierarchy: desk_rig > cat_body > (cat_head, cat_tail)', () => {
    expect(node('cat_body').getParentNode()?.getName()).toBe('desk_rig');
    expect(node('cat_head').getParentNode()?.getName()).toBe('cat_body');
    expect(node('cat_tail').getParentNode()?.getName()).toBe('cat_body');
    for (const part of features) expect(node(part).getParentNode()?.getName(), part).toBe('cat_head');
    for (const part of names) {
      expect(node(`${part}__geo`).getParentNode()?.getName(), `${part}__geo parent`).toBe(part);
      expect(node(`${part}__geo`).getMesh(), `${part}__geo mesh`).toBeTruthy();
    }
  });

  it('matches the manifest pivots and has finite, normalized rest transforms', () => {
    const rigInv = worldMatrix('desk_rig').invert();
    const rel = (name: string) => origin(name).applyMatrix4(rigInv).toArray();
    const close = (got: number[], want: number[], label: string) => got.forEach((v, i) => expect(v, `${label}[${i}]`).toBeCloseTo(want[i], 4));
    close(rel('cat_body'), manifest.nodes.cat_body.bodyOrigin, 'bodyOrigin');
    close(rel('cat_head'), manifest.nodes.cat_body.neckPivot, 'neckPivot');
    close(rel('cat_tail'), manifest.nodes.cat_body.tailPivot, 'tailPivot');
    const fwd = manifest.nodes.cat_body.headForward;
    expect(fwd.every(Number.isFinite)).toBe(true);
    expect(Math.hypot(...fwd)).toBeCloseTo(1, 2);
    for (const part of names) {
      for (const name of [part, `${part}__geo`]) {
        const n = node(name);
        expect(n.getTranslation().every(Number.isFinite), `${name} translation`).toBe(true);
        expect(n.getScale().every(Number.isFinite), `${name} scale`).toBe(true);
        const r = n.getRotation();
        expect(unitQuat({ x: r[0], y: r[1], z: r[2], w: r[3] }), `${name} rotation`).toBe(true);
        expect(finiteMatrix(worldMatrix(name)), `${name} world matrix`).toBe(true);
      }
    }
  });

  it('has non-empty finite geometry with valid bounds and spheres', () => {
    const all = { min: new Vector3(Infinity, Infinity, Infinity), max: new Vector3(-Infinity, -Infinity, -Infinity) };
    let tris = 0;
    for (const part of names) {
      const mesh = node(`${part}__geo`).getMesh()!;
      const prim = mesh.listPrimitives()[0];
      const idx = prim.getIndices()!.getArray()!;
      expect(idx.length, `${part} indices`).toBeGreaterThan(0);
      expect(idx.length % 3, `${part} triangles`).toBe(0);
      expect(idx.every((i: number) => Number.isInteger(i) && i >= 0 && i < prim.getAttribute('POSITION')!.getCount())).toBe(true);
      tris += idx.length / 3;
      const bb = aabb(vertices(`${part}__geo`));
      for (const axis of ['x', 'y', 'z'] as const) {
        expect(Number.isFinite(bb.min[axis]) && Number.isFinite(bb.max[axis]), `${part} ${axis}`).toBe(true);
        expect(bb.size[axis], `${part} ${axis} extent`).toBeGreaterThan(part.startsWith('cat_eye') ? 0.008 : 0.01); // eyes are ~1 cm domes
        expect(bb.size[axis], `${part} ${axis} extent`).toBeLessThan(0.4);
      }
      // Bounding sphere covers every vertex and stays finite.
      const radius = Math.max(...vertices(`${part}__geo`).map((p) => p.distanceTo(bb.center)));
      expect(Number.isFinite(radius) && radius > (part.startsWith('cat_eye') ? 0.006 : 0.01), `${part} sphere`).toBe(true);
      for (const p of vertices(`${part}__geo`)) expect(p.distanceTo(bb.center)).toBeLessThanOrEqual(radius + 1e-6);
      all.min.min(bb.min); all.max.max(bb.max);
    }
    expect(tris).toBeGreaterThanOrEqual(2000); // smooth figurine redesign, not the old faceted 440
    expect(tris).toBeLessThanOrEqual(16_000); // seven-node figurine (15416); scene budget is in cat-figurine
    expect(all.max.clone().sub(all.min).length()).toBeLessThan(0.5);
  });
});

describe('cat animation contact and penetration', () => {
  it('keeps head attached, ears above the body and rotation bounded across gaze + tilt limits', () => {
    const body = aabb(vertices('cat_body__geo'));
    const restHead = vertices('cat_head__geo');
    const pivot = origin('cat_head');
    const local = restHead.map((p) => p.clone().sub(pivot));
    const ears = ['cat_ear_l__geo', 'cat_ear_r__geo'].flatMap((n) => vertices(n)).map((p) => p.sub(pivot));
    // the head shares volume with the body (cheek on paw, neck in the shoulders): count how much
    const bodyPrim = node('cat_body__geo').getMesh()!.listPrimitives()[0];
    const bv = vertices('cat_body__geo'), bi = bodyPrim.getIndices()!.getArray()!;
    const dir = new Vector3(0.5377, 0.6123, 0.5793).normalize(), hit = new Vector3();
    const inBody = (p: Vector3) => {
      const ray = new Ray(p, dir);
      let n = 0;
      for (let t = 0; t < bi.length; t += 3) if (ray.intersectTriangle(bv[bi[t]], bv[bi[t + 1]], bv[bi[t + 2]], false, hit)) n++;
      return n % 2 === 1;
    };
    const rf = new Vector3(...manifest.nodes.cat_body.headForward).normalize();
    const up = new Vector3(0, 1, 0);
    const restEl = Math.asin(rf.y);
    const f = new Vector3(rf.x, 0, rf.z).normalize();
    const r = new Vector3().crossVectors(f, up).normalize();
    let minEar = Infinity, minOverlap = Infinity, minHeadY = Infinity, minBuried = 1, maxBuried = 0;
    for (let yaw = -40; yaw <= 40; yaw += 5) {
      for (let el = -14; el <= 6; el += 2) {
        for (let tilt = -14; tilt <= 14; tilt += 2) {
          const e = (restEl + el * D), a = yaw * D, c = Math.cos(e);
          const target = new Vector3()
            .addScaledVector(f, c * Math.cos(a))
            .addScaledVector(r, c * Math.sin(a))
            .addScaledVector(up, Math.sin(e));
          const g = constrainGaze(rf.toArray() as [number, number, number], target.toArray() as [number, number, number], up.toArray() as [number, number, number], CAT_GAZE);
          const gv = new Vector3(...g);
          const delta = new Quaternion().setFromUnitVectors(rf, gv);
          let want = delta.clone();
          if (tilt) want = new Quaternion().setFromAxisAngle(gv, tilt * D).multiply(want);
          const cq = clampQuat({ x: 0, y: 0, z: 0, w: 1 }, { x: want.x, y: want.y, z: want.z, w: want.w }, CAT_HEAD_MAX);
          const q = new Quaternion(cq[0], cq[1], cq[2], cq[3]);
          expect(unitQuat(q), 'unit quaternion').toBe(true);
          expect(quatAngle({ x: 0, y: 0, z: 0, w: 1 }, q)).toBeLessThanOrEqual(CAT_HEAD_MAX + 1e-6);
          const rotated = local.map((p) => p.clone().applyQuaternion(q).add(pivot));
          const hb = aabb(rotated);
          const overlap = Math.min(hb.max.y, body.max.y) - Math.max(hb.min.y, body.min.y);
          minOverlap = Math.min(minOverlap, overlap);
          minEar = Math.min(minEar, aabb(ears.map((p) => p.clone().applyQuaternion(q).add(pivot))).max.y - body.max.y);
          minHeadY = Math.min(minHeadY, hb.center.y - body.center.y);
          if (yaw % 20 === 0 && el % 6 === 0 && tilt % 14 === 0) { // ray casts: a coarse grid with all extremes
            const share = rotated.filter(inBody).length / rotated.length;
            minBuried = Math.min(minBuried, share);
            maxBuried = Math.max(maxBuried, share);
          }
        }
      }
    }
    // Attached (shares volume with the body), ears clearly above the body, and the resting head
    // is not swallowed: centre above the body centre, most of its surface outside the body.
    expect(minOverlap).toBeGreaterThan(0.002);
    expect(minEar).toBeGreaterThan(0.002);
    expect(minHeadY).toBeGreaterThan(0);
    expect(minBuried).toBeGreaterThan(0.05);
    expect(maxBuried).toBeLessThan(0.25);
  }, 60_000);

  it('keeps the tail flick attached to the body and rotation finite', () => {
    const body = aabb(vertices('cat_body__geo'));
    const tail = vertices('cat_tail__geo');
    const pivot = origin('cat_tail');
    const local = tail.map((p) => p.clone().sub(pivot));
    const up = new Vector3(0, 1, 0);
    let minOverlap = Infinity;
    for (let ft = 0; ft <= 1; ft += 0.05) {
      const angle = -Math.abs(Math.sin(ft * Math.PI * 3)) * (1 - ft) * 28 * D;
      const q = new Quaternion().setFromAxisAngle(up, angle);
      expect(unitQuat(q)).toBe(true);
      const tb = aabb(local.map((p) => p.clone().applyQuaternion(q).add(pivot)));
      const overlap = Math.min(tb.max.y, body.max.y) - Math.max(tb.min.y, body.min.y);
      minOverlap = Math.min(minOverlap, overlap);
    }
    expect(minOverlap).toBeGreaterThan(0.002);
  });
});
