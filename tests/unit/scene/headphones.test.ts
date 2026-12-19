// Headphone rest-pose guard for the shipped production GLB (CI never runs Blender):
// the headphones are merged into desk_baked, so inspect the geometry inside their
// desk footprint and require a low, wide, desk-contacting laid-down silhouette rather
// than an upright cup stack.
import { beforeAll, describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { NodeIO, type Node } from '@gltf-transform/core';
import { ALL_EXTENSIONS } from '@gltf-transform/extensions';
import { dequantize } from '@gltf-transform/functions';
import { MeshoptDecoder } from 'meshoptimizer';
import { Matrix4, Vector3 } from 'three';

const sceneDir = fileURLToPath(new URL('../../../public/scene/', import.meta.url));
const manifest = JSON.parse(readFileSync(sceneDir + 'manifest.json', 'utf8'));
const glbPath = sceneDir + manifest.files.glb;

let doc: Awaited<ReturnType<NodeIO['read']>>;
beforeAll(async () => {
  await MeshoptDecoder.ready;
  const io = new NodeIO().registerExtensions(ALL_EXTENSIONS).registerDependencies({ 'meshopt.decoder': MeshoptDecoder });
  doc = await io.read(glbPath);
  await doc.transform(dequantize());
});

describe('headphone rest pose', () => {
  it('lies flat on its cushions/headband with a low wide footprint on the desk', () => {
    const nodes = new Map(doc.getRoot().listNodes().map((n) => [n.getName(), n]));
    const parent = new Map<Node, Node>();
    for (const n of nodes.values()) for (const c of n.listChildren()) parent.set(c, n);
    const local = (n: Node) => new Matrix4().fromArray(n.getMatrix());
    const world = (n: Node): Matrix4 => {
      const m = local(n);
      const p = parent.get(n);
      return p ? world(p).clone().multiply(m) : m;
    };
    const geo = nodes.get('desk_baked__geo')!;
    const m = world(geo);
    const pts: Vector3[] = [];
    // glTF Y-up footprint around the headphones at (-0.25, desk, 0.198).
    for (const prim of geo.getMesh()!.listPrimitives()) {
      const arr = prim.getAttribute('POSITION')!.getArray()!;
      for (let i = 0; i < arr.length; i += 3) {
        const v = new Vector3(arr[i], arr[i + 1], arr[i + 2]).applyMatrix4(m);
        if (v.x > -0.36 && v.x < -0.12 && v.z > 0.095 && v.z < 0.30) pts.push(v);
      }
    }
    expect(pts.length).toBeGreaterThan(200);
    const desk = manifest.deskBase;
    const xs = pts.map((p) => p.x), ys = pts.map((p) => p.y), zs = pts.map((p) => p.z);
    const minY = Math.min(...ys), maxY = Math.max(...ys);
    const height = maxY - desk;
    const xSpan = Math.max(...xs) - Math.min(...xs);
    const zSpan = Math.max(...zs) - Math.min(...zs);
    // rests on the desk without floating or sinking through it
    expect(minY).toBeGreaterThanOrEqual(desk - 0.002);
    expect(minY).toBeLessThanOrEqual(desk + 0.002);
    expect(pts.filter((p) => Math.abs(p.y - desk) < 0.002).length).toBeGreaterThanOrEqual(12);
    // laid-down silhouette: ~8.4 cm tall vs ~20 cm footprint; an upright cup stack is ~14.4 cm tall
    expect(height).toBeGreaterThan(0.05);
    expect(height).toBeLessThanOrEqual(0.11);
    expect(Math.max(xSpan, zSpan)).toBeGreaterThanOrEqual(1.5 * height);
  });
});
