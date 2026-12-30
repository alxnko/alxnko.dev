// Smooth cat figurine contract guards for the shipped production GLB + manifest.
// CI never runs Blender: these assertions verify the committed geometry, hierarchy,
// pivots, material sharing, runtime tint and byte budget without re-baking.
import { beforeAll, describe, expect, it } from 'vitest';
import { readFileSync, statSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { NodeIO, type Node } from '@gltf-transform/core';
import { ALL_EXTENSIONS } from '@gltf-transform/extensions';
import { dequantize } from '@gltf-transform/functions';
import { MeshoptDecoder } from 'meshoptimizer';
import { Matrix4, Vector3 } from 'three';
import tokens from '../../../design/tokens.json';

const sceneDir = fileURLToPath(new URL('../../../public/scene/', import.meta.url));
const manifest = JSON.parse(readFileSync(sceneDir + 'manifest.json', 'utf8'));
const glbPath = sceneDir + manifest.files.glb;
const glb = readFileSync(glbPath);
const jsonLen = glb.readUInt32LE(12);
const json = JSON.parse(glb.subarray(20, 20 + jsonLen).toString('utf8'));

// Neko's Desk: ears and eyes are their own nodes under the head so the runtime can flick and blink them.
const FEATURES = ['cat_ear_l', 'cat_ear_r', 'cat_eye_l', 'cat_eye_r'] as const;
const CAT = ['cat_body', 'cat_head', 'cat_tail', ...FEATURES] as const;
const nodeByName = new Map<string, any>(json.nodes.map((n: any) => [n.name, n]));
const parentOf = new Map<string, string | null>();
for (const n of json.nodes) for (const c of n.children ?? []) parentOf.set(json.nodes[c].name, n.name);

function meshInfo(name: string) {
  const geo = nodeByName.get(`${name}__geo`);
  const mesh = json.meshes[geo.mesh];
  let tris = 0;
  let verts = 0;
  for (const p of mesh.primitives) {
    tris += json.accessors[p.indices].count / 3;
    verts += json.accessors[p.attributes.POSITION].count;
  }
  const p = mesh.primitives[0];
  return {
    primitives: mesh.primitives.length,
    tris,
    verts,
    attrs: Object.keys(p.attributes).sort(),
    material: json.materials[p.material].name,
    materialIndex: p.material,
  };
}

describe('smooth cat figurine production contract', () => {
  it('keeps the cat hierarchy, pivots, extras and gaze contract unchanged', () => {
    for (const n of CAT) expect(nodeByName.has(n), n).toBe(true);
    expect(parentOf.get('cat_body')).toBe('desk_rig');
    expect(parentOf.get('cat_head')).toBe('cat_body');
    expect(parentOf.get('cat_tail')).toBe('cat_body');
    for (const n of FEATURES) expect(parentOf.get(n), n).toBe('cat_head');
    expect(json.nodes[nodeByName.get('cat_body').children[0]]).toBeDefined();
    const head = nodeByName.get('cat_head');
    const tail = nodeByName.get('cat_tail');
    expect(head.extras.pivot_at).toBe('neck');
    expect(tail.extras.pivot_at).toBe('tail_base');
    expect(head.extras.forward).toHaveLength(3);
    expect(Math.hypot(...head.extras.forward)).toBeCloseTo(1, 4);
    for (const n of CAT) expect(nodeByName.get(n).extras.smooth_angle).toBe(75);
    expect(manifest.nodes.cat_body.hierarchy).toBe('desk_rig > cat_body > (cat_head, cat_tail)');
    expect(manifest.nodes.cat_body.bodyOrigin).toEqual([-0.487, 0.197, 0.25]);
    expect(manifest.nodes.cat_body.neckPivot).toEqual([-0.46235, 0.22522, 0.28546]);
    expect(manifest.nodes.cat_body.tailPivot).toEqual([-0.55101, 0.219, 0.24366]);
    expect(manifest.nodes.cat_body.headForward).toEqual([0.3492, 0.2054, 0.9143]);
  });

  it('uses single-primitive baked meshes under one shared neutral material', () => {
    const infos = CAT.map((n) => ({ n, ...meshInfo(n) }));
    for (const info of infos) {
      expect(info.primitives, info.n).toBe(1);
      expect(info.material, info.n).toBe('baked');
      expect(info.attrs, info.n).toEqual(['COLOR_0', 'POSITION', 'TEXCOORD_0']);
    }
    expect(new Set(infos.map((i) => i.materialIndex)).size).toBe(1);
    expect(manifest.nodes.tint.nodes).toEqual(['kbd_accent', 'paddle_glyphs', 'cat_body', 'cat_head', 'cat_tail', 'cat_ear_l', 'cat_ear_r']); // eyes stay untinted
    expect(manifest.nodes.tint.base).toBe(tokens.primitive.scene.tintBase);
    expect(manifest.nodes.tint.own.cat).toBe(tokens.primitive.scene.cat);
  });

  it('pins the figurine triangle counts inside the scene triangle and GLB budgets', () => {
    const tris = Object.fromEntries(CAT.map((n) => [n, meshInfo(n).tris]));
    expect(tris).toEqual({ cat_body: 6608, cat_head: 4200, cat_tail: 2184, cat_ear_l: 540, cat_ear_r: 540, cat_eye_l: 672, cat_eye_r: 672 });
    expect(manifest.stats.tris).toBe(107446);
    expect(manifest.stats.tris).toBeLessThanOrEqual(150_000);
    expect(statSync(glbPath).size).toBeLessThanOrEqual(700 * 1024);
  });

  let doc: Awaited<ReturnType<NodeIO['read']>>;
  let world: Map<string, Matrix4>;
  beforeAll(async () => {
    await MeshoptDecoder.ready;
    const io = new NodeIO().registerExtensions(ALL_EXTENSIONS).registerDependencies({ 'meshopt.decoder': MeshoptDecoder });
    doc = await io.read(glbPath);
    await doc.transform(dequantize());
    const nodes = new Map(doc.getRoot().listNodes().map((n) => [n.getName(), n]));
    const parent = new Map<Node, Node>();
    for (const n of nodes.values()) for (const c of n.listChildren()) parent.set(c, n);
    const local = (n: Node) => new Matrix4().fromArray(n.getMatrix());
    const getWorld = (n: Node): Matrix4 => {
      const m = local(n);
      const p = parent.get(n);
      return p ? getWorld(p).clone().multiply(m) : m;
    };
    world = new Map([...nodes.keys()].map((name) => [name, getWorld(nodes.get(name)!)]));
  });

  it('feathers only the socks and tail, keeping eyes and face markings fixed', () => {
    for (const name of CAT) {
      const geo = doc.getRoot().listNodes().find((n) => n.getName() === `${name}__geo`)!;
      const prim = geo.getMesh()!.listPrimitives()[0];
      const paint = prim.getAttribute('COLOR_0')!;
      expect(paint.getType()).toBe('VEC4');
      const mask = new Set<number>();
      for (let i = 0; i < paint.getCount(); i++) mask.add(paint.getElement(i, [])[3]);
      if (name === 'cat_body' || name === 'cat_tail') {
        expect(mask.has(0) && mask.has(1), name).toBe(true);
        expect([...mask].filter(a => a > 0 && a < 1).length, name).toBeGreaterThan(1);
      } else {
        expect(mask, name).toEqual(new Set(name.startsWith('cat_eye') ? [1] : [0, 1]));
        const indices = prim.getIndices()!.getArray()!;
        const alpha = (i: number) => paint.getElement(indices[i], [])[3];
        for (let i = 0; i < indices.length; i += 3) {
          if (alpha(i) !== alpha(i + 1) || alpha(i) !== alpha(i + 2)) throw new Error(`${name}: mixed pigment at ${i}`);
        }
      }
    }
  });

  it('keeps the resting head, saddle body, ears and hooked tail world AABBs', () => {
    const bounds = (name: string) => {
      const geo = doc.getRoot().listNodes().find((n) => n.getName() === `${name}__geo`)!;
      const m = world.get(`${name}__geo`)!;
      const mesh = geo.getMesh()!;
      const v = new Vector3();
      const min = [Infinity, Infinity, Infinity];
      const max = [-Infinity, -Infinity, -Infinity];
      for (const prim of mesh.listPrimitives()) {
        const arr = prim.getAttribute('POSITION')!.getArray()!;
        for (let i = 0; i < arr.length; i += 3) {
          v.set(arr[i], arr[i + 1], arr[i + 2]).applyMatrix4(m);
          for (let k = 0; k < 3; k++) {
            min[k] = Math.min(min[k], v.getComponent(k));
            max[k] = Math.max(max[k], v.getComponent(k));
          }
        }
      }
      return { min, max };
    };
    const near = (got: number[], want: number[], tol = 0.002) => {
      for (let i = 0; i < 3; i++) expect(Math.abs(got[i] - want[i]), `${got} vs ${want}`).toBeLessThan(tol);
    };
    // glTF world Y-up: x = fan right, y = up, z = viewer/front.
    const body = bounds('cat_body');
    near(body.min, [-0.6004, 0.8815, 0.191]);
    near(body.max, [-0.3759, 1, 0.339]);
    const head = bounds('cat_head');
    near(head.min, [-0.5198, 0.9332, 0.2444]);
    near(head.max, [-0.3943, 1.0228, 0.3502]);
    expect(head.max[0] - head.min[0]).toBeGreaterThan(0.06);
    // The head rests low by design; the ears are what must break the body's skyline.
    for (const ear of ['cat_ear_l', 'cat_ear_r']) expect(bounds(ear).max[1], ear).toBeGreaterThan(body.max[1] + 0.01);
    const tail = bounds('cat_tail');
    near(tail.min, [-0.616, 0.856, 0.2248]);
    near(tail.max, [-0.5311, 0.977, 0.3385]);
  });

  it('keeps every cat shell closed manifold with outward normals', () => {
    const expectedShells: Record<string, number> = { cat_body: 6, cat_head: 7, cat_tail: 1, cat_ear_l: 1, cat_ear_r: 1, cat_eye_l: 2, cat_eye_r: 2 };
    for (const name of CAT) {
      const geo = doc.getRoot().listNodes().find((n) => n.getName() === `${name}__geo`)!;
      const prim = geo.getMesh()!.listPrimitives()[0];
      const arr = prim.getAttribute('POSITION')!.getArray()!;
      const idx = prim.getIndices()!.getArray()!;
      const ids = new Map<string, number>();
      const vid = new Int32Array(arr.length / 3);
      const uniq: number[][] = [];
      for (let i = 0; i < vid.length; i++) {
        const p = [arr[i * 3], arr[i * 3 + 1], arr[i * 3 + 2]];
        const k = p.map((v) => Math.round(v * 1e5)).join(',');
        let id = ids.get(k);
        if (id === undefined) { id = ids.size; ids.set(k, id); uniq.push(p); }
        vid[i] = id;
      }
      const tris: [number, number, number][] = [];
      const edgeCount = new Map<string, number>();
      const edgeTris = new Map<string, number[]>();
      for (let t = 0; t < idx.length; t += 3) {
        const tri: [number, number, number] = [vid[idx[t]], vid[idx[t + 1]], vid[idx[t + 2]]];
        tris.push(tri);
        for (const [u, v] of [[tri[0], tri[1]], [tri[1], tri[2]], [tri[2], tri[0]]]) {
          const e = u < v ? `${u},${v}` : `${v},${u}`;
          edgeCount.set(e, (edgeCount.get(e) ?? 0) + 1);
          const list = edgeTris.get(e) ?? [];
          list.push(tris.length - 1);
          edgeTris.set(e, list);
        }
      }
      expect([...edgeCount.values()].filter((n) => n !== 2), `${name} open/non-manifold edges`).toEqual([]);
      // connected components over shared edges, each closed and outward (positive signed volume)
      const seen = new Uint8Array(tris.length);
      const volumes: number[] = [];
      for (let start = 0; start < tris.length; start++) {
        if (seen[start]) continue;
        const stack = [start];
        seen[start] = 1;
        let vol = 0;
        while (stack.length) {
          const ti = stack.pop()!;
          const [a, b, c] = tris[ti];
          const [va, vb, vc] = [uniq[a], uniq[b], uniq[c]];
          vol += (va[0] * (vb[1] * vc[2] - vb[2] * vc[1])
                + va[1] * (vb[2] * vc[0] - vb[0] * vc[2])
                + va[2] * (vb[0] * vc[1] - vb[1] * vc[0])) / 6;
          const [a0, b0, c0] = [tris[ti][0], tris[ti][1], tris[ti][2]];
          for (const [u, v] of [[a0, b0], [b0, c0], [c0, a0]]) {
            const e = u < v ? `${u},${v}` : `${v},${u}`;
            for (const nb of edgeTris.get(e) ?? []) {
              if (!seen[nb]) { seen[nb] = 1; stack.push(nb); }
            }
          }
        }
        volumes.push(vol);
      }
      expect(volumes.length, `${name} shells`).toBe(expectedShells[name]);
      expect(Math.min(...volumes), `${name} min shell volume`).toBeGreaterThan(0);
    }
  });

  it('bakes yawing cat head/tail light and AO with the rotation-invariant axial average', () => {
    const ml = (manifest.bake as any).movingLight;
    expect(ml.mode).toBe('axisymmetric-average');
    expect(ml.axis).toBe('+Z');
    expect(ml.nodes).toEqual(['cat_head', 'cat_tail']);
    expect(ml.blades).toBe('radial-average');
    expect(ml.dr).toBe(0.003);
    expect(ml.dz).toBe(0.003);
    for (const rig of ['day', 'night'] as const) {
      for (const node of ml.nodes as string[]) {
        const st = ml.stats[rig][node];
        expect(st.texels, `${rig}/${node} texels`).toBeGreaterThan(1000);
        expect(st.bins, `${rig}/${node} bins`).toBeGreaterThan(200);
        expect(st.spreadBefore, `${rig}/${node} rest-pose spread`).toBeGreaterThan(0.005);
        expect(st.spreadAfter, `${rig}/${node} rotation-invariant residual`).toBeLessThan(1e-4);
      }
    }
  });
});
