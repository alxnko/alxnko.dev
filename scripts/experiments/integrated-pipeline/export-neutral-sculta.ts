// Blender-free neutral scene contract from the canonical Sculta scene + assembly spec.
// Mirrors scripts/experiments/lightbaker-pipeline/export-neutral.py: world-space glTF Y-up
// triangles, per-face material/room/group/uvw/legcol metadata, packed UV0, flat albedo and the
// production day/night rig + bake pass settings (from lighting-reference.json).
// Usage:
//   bun scripts/experiments/integrated-pipeline/export-neutral-sculta.ts \
//     --raw desk-weighted-uv-raw.glb --spec work.spec.json \
//     --lighting scripts/experiments/integrated-pipeline/lighting-reference.json --out neutral.json
import { createHash } from 'node:crypto';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { NodeIO, type Node as GNode } from '@gltf-transform/core';
import { ALL_EXTENSIONS } from '@gltf-transform/extensions';
import { dequantize } from '@gltf-transform/functions';
import { MeshoptDecoder } from 'meshoptimizer';
import { Matrix3, Matrix4, Quaternion, Vector3 } from 'three';
import { partLightmapWeight } from '../../../scene/assembly/visual-metadata';
import { worldMatrices, type Spec } from '../../../scene/assembly/lib';
import { isLegcolSourcePart, neutralContractErrors, sourcePartRoom } from './contracts';

const flags: Record<string, string> = {};
{
  const args = process.argv.slice(2);
  for (let i = 0; i < args.length; i++) {
    if (!args[i]!.startsWith('--')) continue;
    const k = args[i]!.slice(2), next = args[i + 1];
    if (next && !next.startsWith('--')) { flags[k] = next; i++; } else flags[k] = 'true';
  }
}
for (const req of ['raw', 'spec', 'lighting', 'out']) if (!flags[req]) throw new Error(`--${req} is required`);
const rawPath = resolve(flags.raw!);
const specPath = resolve(flags.spec!);
const lightingPath = resolve(flags.lighting!);
const outPath = resolve(flags.out!);
const spec = JSON.parse(readFileSync(specPath, 'utf8')) as Spec & { textures: Record<string, any>; runtimeGenerators: Record<string, any> };
const ref = JSON.parse(readFileSync(lightingPath, 'utf8')) as { materials: Record<string, any>; rigs: any; passes: any };
const MOVING = new Set(['fan_blades', 'cat_head', 'cat_tail']);
const RECEIVERS = new Set(['static', 'desk_baked', 'kbd_accent', 'paddle_glyphs', 'fan_blades', 'cat_body', 'cat_head', 'cat_tail']);
const r6 = (x: number) => Math.round(x * 1e6) / 1e6;

await MeshoptDecoder.ready;
const io = new NodeIO().registerExtensions(ALL_EXTENSIONS).registerDependencies({ 'meshopt.decoder': MeshoptDecoder });
const doc = await io.read(rawPath);
await doc.transform(dequantize());
const root = doc.getRoot();
const parent = new Map<GNode, GNode>();
for (const n of root.listNodes()) for (const c of n.listChildren()) parent.set(c, n);
const worldOfRaw = (n: GNode): Matrix4 => {
  const m = new Matrix4().fromArray(n.getMatrix());
  const p = parent.get(n);
  return p ? worldOfRaw(p).clone().multiply(m) : m;
};
const rawByName = new Map(root.listNodes().filter((n) => n.getMesh()).map((n) => [n.getName(), n]));
const rawMaterials = new Map(root.listMaterials().map((m) => [m.getName(), m]));

// Raw material -> neutral material. Matched names use the production flat albedo contract;
// aliases cover the canonical Sculta material names (build.py uses key_tint / legend_tint).
const MAT_ALIAS: Record<string, string> = { key_lime: 'key_tint', legend: 'legend_tint' };
const neutralName = (raw: string) => MAT_ALIAS[raw] ?? raw;
const materials: Record<string, any> = structuredClone(ref.materials);
for (const [rawName, mat] of rawMaterials) {
  const name = neutralName(rawName);
  if (materials[name]) continue;
  const c = mat.getBaseColorFactor();
  materials[name] = {
    name, shaderType: 'principled',
    albedo: [r6(c[0]), r6(c[1]), r6(c[2])], baseHex: null, emission: [0, 0, 0],
    note: 'derived from canonical Sculta GLB baseColorFactor (linear)',
  };
}

function faceNormal(p: number[]): [number, number, number] {
  const e1 = [p[3]! - p[0]!, p[4]! - p[1]!, p[5]! - p[2]!];
  const e2 = [p[6]! - p[0]!, p[7]! - p[1]!, p[8]! - p[2]!];
  const n = [e1[1]! * e2[2]! - e1[2]! * e2[1]!, e1[2]! * e2[0]! - e1[0]! * e2[2]!, e1[0]! * e2[1]! - e1[1]! * e2[0]!];
  const l = Math.hypot(n[0]!, n[1]!, n[2]!) || 1;
  return [n[0]! / l, n[1]! / l, n[2]! / l];
}

function rawTriangles(nodeName: string) {
  const n = rawByName.get(nodeName);
  if (!n) throw new Error(`raw GLB missing mapped part ${nodeName}`);
  const mesh = n.getMesh()!;
  const w = worldOfRaw(n);
  const out: { material: string; positions: number[]; normals: number[]; uv0: number[]; uvw: number }[] = [];
  for (const prim of mesh.listPrimitives()) {
    const pa = prim.getAttribute('POSITION')!;
    const ia = prim.getIndices();
    const ua = prim.getAttribute('TEXCOORD_0');
    const p = pa.getArray()!;
    const uv = ua?.getArray();
    const mat = prim.getMaterial()?.getName() ?? 'default';
    const indices = ia ? ia.getArray()! : null;
    const count = indices ? indices.length : pa.getCount();
    const v = new Vector3();
    const entry = { material: mat, positions: [] as number[], normals: [] as number[], uv0: [] as number[], uvw: partLightmapWeight(nodeName) };
    for (let t = 0; t + 2 < count; t += 3) {
      const tri = [0, 1, 2].map((k) => (indices ? indices[t + k]! : t + k));
      for (const vi of tri) {
        v.set(p[vi * 3]!, p[vi * 3 + 1]!, p[vi * 3 + 2]!).applyMatrix4(w);
        entry.positions.push(r6(v.x), r6(v.y), r6(v.z));
        if (uv) entry.uv0.push(r6(uv[vi * 2]!), r6(uv[vi * 2 + 1]!));
      }
      const nrm = faceNormal(entry.positions.slice(entry.positions.length - 9));
      entry.normals.push(r6(nrm[0]), r6(nrm[1]), r6(nrm[2]));
    }
    out.push(entry);
  }
  return out;
}

const nodes: any[] = [];
const specWorld = worldMatrices(spec);
const movingSum = new Map<string, number>();

function addPrim(map: Map<string, any>, matName: string, tri: number[], meta: Record<string, any>) {
  const name = neutralName(matName);
  let p = map.get(name);
  if (!p) {
    p = { material: name, positions: [], normals: [], uv0: [], uvw: [], room: [], group: [], legcol: [] };
    map.set(name, p);
  }
  p.positions.push(...tri.slice(0, 9));
  p.normals.push(...tri.slice(9, 12));
  if (tri.length >= 18) p.uv0.push(...tri.slice(12, 18));
  p.uvw.push(meta.uvw);
  p.room.push(meta.room);
  p.group.push(meta.group);
  if (meta.legcol !== undefined) p.legcol.push(meta.legcol);
  p.triangleCount = (p.triangleCount ?? 0) + 1;
}

for (const name of RECEIVERS) {
  const node = spec.nodes[name];
  if (!node) throw new Error(`spec missing receiver ${name}`);
  const map = new Map<string, any>();
  const parts = spec.assembly.sourceMap[name] ?? [];
  if (!parts.length) throw new Error(`no source parts mapped to ${name}`);
  let legcolFaces = 0;
  for (const part of parts) {
    for (const prim of rawTriangles(part)) {
      const p = prim.positions;
      for (let t = 0; t + 8 < p.length; t += 9) {
        const ti = t / 9;
        const tri = [
          ...p.slice(t, t + 9),
          ...prim.normals.slice(ti * 3, ti * 3 + 3),
          ...prim.uv0.slice(ti * 6, ti * 6 + 6),
        ];
        const legcol = isLegcolSourcePart(name, part, prim.material) ? 1 : 0;
        if (legcol) legcolFaces++;
        addPrim(map, prim.material, tri, {
          uvw: prim.uvw,
          room: sourcePartRoom(name, part),
          group: name === 'fan_blades' ? 0.9 : name === 'static' ? 0 : 1,
          legcol,
        });
      }
    }
  }
  const prims = [...map.values()].sort((a, b) => a.material.localeCompare(b.material)).map((p) => {
    if (!p.legcol.some((v: number) => v > 0)) p.legcol = null;
    if (!p.uv0.length) p.uv0 = null;
    if (!p.legcol) delete p.legcol;
    if (!p.uv0) delete p.uv0;
    return p;
  });
  const uvwVals = prims.flatMap((p) => p.uvw);
  nodes.push({
    name, kind: 'receiver', receiver: true,
    casts: !MOVING.has(name), underRig: name !== 'static', movingNoCast: MOVING.has(name),
    parent: spec.nodes[name].parent ?? null,
    primitives: prims,
    uv0: prims.every((p) => !!p.uv0),
    uvwWeights: {
      min: Math.min(...uvwVals), max: Math.max(...uvwVals),
      mean: r6(uvwVals.reduce((s, v) => s + v, 0) / uvwVals.length), faces: uvwVals.length,
    },
    ...(name === 'static' ? { legcolFaces } : {}),
  });
  movingSum.set(name, prims.reduce((s, p) => s + p.triangleCount, 0));
}

// Generated shadow decal quads (same geometry as scene/assembly/assemble.ts quad branch).
for (const name of ['shadow_floor', 'shadow_wall']) {
  const node = spec.nodes[name];
  const gen = spec.runtimeGenerators[name];
  const b = node.boundsLocal!;
  const extras = (node.extras ?? {}) as any;
  const rect = extras.atlas_uv_rect as { u: number; v: number; w: number; h: number } | undefined;
  if (!rect) throw new Error(`spec missing extras.atlas_uv_rect for ${name} (prepare work spec first)`);
  const w = specWorld.get(name)!;
  const plane = gen.plane;
  let local: number[][], param: number[][];
  if (plane === 'XZ') {
    const y = (b.min[1] + b.max[1]) / 2;
    local = [[b.min[0], y, b.max[2]], [b.max[0], y, b.max[2]], [b.max[0], y, b.min[2]], [b.min[0], y, b.min[2]]];
    param = [[0, 0], [1, 0], [1, 1], [0, 1]];
  } else if (plane === 'XY') {
    const z = (b.min[2] + b.max[2]) / 2;
    local = [[b.min[0], b.min[1], z], [b.max[0], b.min[1], z], [b.max[0], b.max[1], z], [b.min[0], b.max[1], z]];
    param = [[0, 0], [1, 0], [1, 1], [0, 1]];
  } else {
    throw new Error(`unsupported decal plane ${plane} for ${name}`);
  }
  const pos = local.map((p) => new Vector3(p[0], p[1], p[2]).applyMatrix4(w));
  const uv = param.map(([u, v]) => [rect.u + u! * rect.w, rect.v + v! * rect.h]);
  const idx = [0, 1, 2, 0, 2, 3];
  const prim = { material: 'shadow', positions: [] as number[], normals: [] as number[], uv0: [] as number[], uvw: [] as number[], room: [] as number[], group: [] as number[], triangleCount: 2 };
  for (const t of idx) {
    prim.positions.push(r6(pos[t]!.x), r6(pos[t]!.y), r6(pos[t]!.z));
    prim.uv0.push(r6(uv[t]![0]!), r6(uv[t]![1]!));
  }
  for (let t = 0; t < 2; t++) {
    const p9 = prim.positions.slice(t * 9, t * 9 + 9);
    const n = faceNormal(p9);
    prim.normals.push(r6(n[0]), r6(n[1]), r6(n[2]));
    prim.uvw.push(0.24);
    prim.room.push(1);
    prim.group.push(Number(extras.shadow_decal));
  }
  const axes = String(extras.decal_axes);
  const drect = (extras.decal_rect as number[]).map(r6);
  const axesGltf = axes === 'xy' ? 'xz' : 'xy';
  const rectGltf = axes === 'xy' ? [drect[0], drect[1], -drect[3], -drect[2]] : [...drect];
  nodes.push({
    name, kind: 'decal', receiver: true, casts: false, underRig: name === 'shadow_wall', movingNoCast: false,
    parent: node.parent ?? null,
    primitives: [prim],
    uv0: true,
    decal: {
      group: Number(extras.shadow_decal), axes, rect: drect,
      axesGltf, rectGltf: rectGltf.map(r6), ramp: (extras.decal_ramp as number[]).map(r6),
    },
  });
}

// Aux emitters/occluders mirrored from the production neutral contract: screens, ring, LEDs.
function auxNode(name: string, matName: string, positions: number[], uv0: number[] | null, indices: number[], underRig: boolean) {
  const prim: any = {
    material: matName, positions: [], normals: [], uvw: [], room: [], group: [],
    triangleCount: indices.length / 3,
  };
  if (uv0) prim.uv0 = [];
  for (let t = 0; t < indices.length; t += 3) {
    const tri = [indices[t]!, indices[t + 1]!, indices[t + 2]!];
    for (const vi of tri) {
      prim.positions.push(r6(positions[vi * 3]!), r6(positions[vi * 3 + 1]!), r6(positions[vi * 3 + 2]!));
      if (uv0) prim.uv0.push(r6(uv0[vi * 2]!), r6(uv0[vi * 2 + 1]!));
    }
    const n = faceNormal(prim.positions.slice(prim.positions.length - 9));
    prim.normals.push(r6(n[0]), r6(n[1]), r6(n[2]));
    prim.uvw.push(1); prim.room.push(0); prim.group.push(underRig ? 1 : 0);
  }
  nodes.push({
    name, kind: 'aux', receiver: false, casts: true, underRig, movingNoCast: false,
    parent: spec.nodes[name]?.parent ?? null, primitives: [prim], uv0: !!uv0,
  });
}

{
  const w = specWorld.get('screen_laptop')!;
  const c = spec.textures.screens.laptop.cornersLocal;
  const local = [c.bl, c.br, c.tr, c.tl];
  const pos: number[] = [];
  for (const p of local) {
    const v = new Vector3(p[0], p[1], p[2]).applyMatrix4(w);
    pos.push(v.x, v.y, v.z);
  }
  auxNode('screen_laptop', 'screen', pos, [0, 1, 1, 1, 1, 0, 0, 0], [0, 1, 2, 0, 2, 3], true);
}
{
  const w = specWorld.get('screen_monitor')!;
  const sm = spec.textures.screens.monitor;
  const segs = spec.runtimeGenerators.screen_monitor?.segments ?? 48;
  const r = sm.radiusMesh, h = sm.h, arc = sm.arcRad, c = sm.curvatureCenterLocal;
  const pos: number[] = [], uv: number[] = [], idx: number[] = [];
  for (let i = 0; i <= segs; i++) {
    const theta = -arc / 2 + (arc * i) / segs;
    const x = r * Math.sin(theta), z = c[2] - r * Math.cos(theta);
    for (const yy of [-h / 2, h / 2]) {
      const v = new Vector3(x, yy, z).applyMatrix4(w);
      pos.push(v.x, v.y, v.z);
    }
    uv.push(i / segs, 1, i / segs, 0);
  }
  for (let i = 0; i < segs; i++) {
    const bi = 2 * i, ti = 2 * i + 1, bj = 2 * (i + 1), tj = 2 * (i + 1) + 1;
    idx.push(bi, bj, tj, bi, tj, ti);
  }
  auxNode('screen_monitor', 'screen', pos, uv, idx, true);
}
for (const name of ['ring']) {
  const parts = spec.assembly.sourceMap[name] ?? [];
  if (!parts.length) continue;
  const map = new Map<string, any>();
  for (const part of parts) {
    for (const prim of rawTriangles(part)) {
      const p = prim.positions;
      for (let t = 0; t + 8 < p.length; t += 9) {
        const ti = t / 9;
        const tri = [...p.slice(t, t + 9), ...prim.normals.slice(ti * 3, ti * 3 + 3)];
        addPrim(map, 'ring', tri, { uvw: 1, room: 0, group: 1 });
      }
    }
  }
  const prims = [...map.values()].map((p) => { delete p.legcol; delete p.uv0; return p; });
  nodes.push({
    name, kind: 'aux', receiver: false, casts: true, underRig: true, movingNoCast: false,
    parent: spec.nodes[name]?.parent ?? null, primitives: prims, uv0: false,
  });
}
// Compact LED boxes (area matches the production small emitters; beveled 44-tri boxes are runtime-only detail).
for (const [name, ns] of Object.entries(spec.nodes)) {
  if (!name.startsWith('led_') || ns.kind !== 'mesh' || !ns.boundsLocal) continue;
  const b = ns.boundsLocal;
  const [x0, y0, z0] = b.min, [x1, y1, z1] = b.max;
  const local = [
    [x0, y0, z0], [x1, y0, z0], [x1, y1, z0], [x0, y1, z0],
    [x0, y0, z1], [x1, y0, z1], [x1, y1, z1], [x0, y1, z1],
  ];
  const idx = [
    4, 5, 6, 4, 6, 7, 1, 0, 3, 1, 3, 2, 0, 4, 7, 0, 7, 3,
    5, 1, 2, 5, 2, 6, 7, 6, 2, 7, 2, 3, 0, 1, 5, 0, 5, 4,
  ];
  const w = specWorld.get(name)!;
  const pos: number[] = [];
  for (const p of local) {
    const v = new Vector3(p[0], p[1], p[2]).applyMatrix4(w);
    pos.push(v.x, v.y, v.z);
  }
  const mat = name === 'led_kbd' ? 'led_green'
    : name === 'led_srv_0' || name === 'led_srv_3' ? 'led_amber' : 'led';
  auxNode(name, mat, pos, null, idx, name !== 'led_srv_0' && !name.startsWith('led_srv_'));
}

const bladesW = specWorld.get('fan_blades')!;
const bladesHub = new Vector3(0, 0, 0).applyMatrix4(bladesW);
const bladesAxis = new Vector3(0, 0, 1).transformDirection(bladesW);
const payload = {
  version: 1,
  blades: {
    node: 'fan_blades', parent: spec.nodes.fan_blades?.parent ?? null,
    axisLocal: [0, 0, 1],
    worldHub: [r6(bladesHub.x), r6(bladesHub.y), r6(bladesHub.z)],
    worldAxis: [r6(bladesAxis.x), r6(bladesAxis.y), r6(bladesAxis.z)],
    step: 0.0015,
  },
  source: {
    raw: rawPath, rawSha256: createHash('sha256').update(readFileSync(rawPath)).digest('hex'),
    extractor: 'scripts/experiments/integrated-pipeline/export-neutral-sculta.ts',
    lightingReference: lightingPath,
    generator: 'Sculta canonical desk.sculta + scene/assembly/desk.spec.json',
  },
  coordinateSystem: 'gltf-y-up', units: 'meters',
  materials, nodes, skipped: [],
  rigs: ref.rigs,
  passes: ref.passes,
};
{
  const errors = neutralContractErrors(payload);
  if (errors.length) throw new Error(`neutral contract invalid: ${errors.join('; ')}`);
}
mkdirSync(dirname(outPath), { recursive: true });
writeFileSync(outPath, JSON.stringify(payload, null, 1) + '\n');
const totalTris = nodes.reduce((s, n) => s + n.primitives.reduce((a: number, p: any) => a + p.triangleCount, 0), 0);
console.log(JSON.stringify({
  out: outPath, bytes: readFileSync(outPath).byteLength, nodes: nodes.length,
  receivers: nodes.filter((n) => n.receiver).length,
  triangles: totalTris,
  receiverTris: Object.fromEntries(movingSum),
  legcolFaces: nodes.find((n) => n.name === 'static')?.legcolFaces ?? 0,
  materials: Object.keys(materials).length,
}, null, 1));
