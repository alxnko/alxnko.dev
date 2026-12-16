// Extract the committed desk GLB into experiment inputs:
//   - desk-decoded.glb: dequantised, uncompressed copy for browser/WebGL bakers
//   - desk-{day,night}.lbscene: Lightbaker neutral scene (triangles + lights + materials)
//   - desk-luma.bin: non-indexed world-space triangles (LMA2: position, face normal, atlas UV) for luma.gl
//
// Usage: bun scripts/experiments/light-bakers/prepare-desk.ts <out-dir> [texels-per-metre] [atlas-width]
import { NodeIO } from '@gltf-transform/core';
import { ALL_EXTENSIONS } from '@gltf-transform/extensions';
import { dequantize } from '@gltf-transform/functions';
import { MeshoptDecoder } from 'meshoptimizer';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

const [outDir, tpArg, atlasArg] = process.argv.slice(2);
if (!outDir) throw new Error('usage: prepare-desk.ts <out-dir> [texels-per-metre] [atlas-width]');
mkdirSync(outDir, { recursive: true });
const texelsPerMeter = Number(tpArg ?? 128);
const atlasWidth = Number(atlasArg ?? 4096);
const envNum = (k: string, d: number) => Number(process.env[k] ?? d);
const SRC = 'public/scene/desk.98d1b91b.glb';

await MeshoptDecoder.ready;
const io = new NodeIO()
  .registerExtensions(ALL_EXTENSIONS)
  .registerDependencies({ 'meshopt.decoder': MeshoptDecoder });
const doc = await io.read(SRC);
await doc.transform(dequantize());
for (const ext of doc.getRoot().listExtensionsUsed()) {
  if (ext.extensionName === 'EXT_meshopt_compression' || ext.extensionName === 'KHR_mesh_quantization') ext.dispose();
}
await io.write(join(outDir, 'desk-decoded.glb'), doc);

const BAKED = ['static', 'desk_baked', 'kbd_accent', 'paddle_glyphs', 'fan_blades', 'cat_body', 'cat_head', 'cat_tail'];
const EMITTERS = ['screen_laptop', 'screen_monitor', 'ring'];

function meshData(name: string) {
  const node = doc.getRoot().listNodes().find((n) => n.getName() === name);
  if (!node) throw new Error(`missing node ${name}`);
  const geo = node.listChildren().find((c) => c.getMesh());
  const mesh = geo?.getMesh() ?? node.getMesh();
  if (!mesh) throw new Error(`node ${name} has no mesh`);
  const m = geo?.getWorldMatrix() ?? node.getWorldMatrix();
  const out: number[] = [];
  for (const prim of mesh.listPrimitives()) {
    const pos = prim.getAttribute('POSITION')!;
    const p = pos.getArray()!;
    const idx = prim.getIndices()!;
    const ix = idx.getArray()!;
    for (const i of ix) {
      const x = p[i * 3]!, y = p[i * 3 + 1]!, z = p[i * 3 + 2]!;
      out.push(
        m[0]! * x + m[4]! * y + m[8]! * z + m[12]!,
        m[1]! * x + m[5]! * y + m[9]! * z + m[13]!,
        m[2]! * x + m[6]! * y + m[10]! * z + m[14]!,
      );
    }
  }
  return new Float32Array(out);
}

function meshUVData(name: string) {
  const node = doc.getRoot().listNodes().find((n) => n.getName() === name);
  const geo = node?.listChildren().find((c) => c.getMesh());
  const mesh = geo?.getMesh() ?? node?.getMesh();
  if (!mesh) throw new Error(`node ${name} has no mesh`);
  const out: number[] = [];
  for (const prim of mesh.listPrimitives()) {
    const uv = prim.getAttribute('TEXCOORD_0');
    if (!uv) continue;
    const idx = prim.getIndices()!;
    for (const i of idx.getArray()) out.push(uv.getElement(i, [])[0]!, uv.getElement(i, [])[1]!);
  }
  return new Float32Array(out);
}

function area(tris: Float32Array) {
  let a = 0;
  for (let i = 0; i < tris.length; i += 9) {
    const ux = tris[i + 3]! - tris[i]!, uy = tris[i + 4]! - tris[i + 1]!, uz = tris[i + 5]! - tris[i + 2]!;
    const vx = tris[i + 6]! - tris[i]!, vy = tris[i + 7]! - tris[i + 1]!, vz = tris[i + 8]! - tris[i + 2]!;
    a += 0.5 * Math.hypot(uy * vz - uz * vy, uz * vx - ux * vz, ux * vy - uy * vx);
  }
  return a;
}

// Approximate linear albedo per exported node (the runtime GLB is untextured/unlit).
const ALBEDO: Record<string, [number, number, number]> = {
  static: [0.79, 0.78, 0.75],
  desk_baked: [0.29, 0.275, 0.24],
  kbd_accent: [0.5, 0.5, 0.5],
  paddle_glyphs: [0.5, 0.5, 0.5],
  fan_blades: [0.025, 0.025, 0.03],
  cat_body: [0.07, 0.3, 0.12],
  cat_head: [0.07, 0.3, 0.12],
  cat_tail: [0.07, 0.3, 0.12],
};

function writeScene(header: Record<string, unknown>, positions: Float32Array[]) {
  const align4 = (n: number) => (n + 3) & ~3;
  const head = new TextEncoder().encode(JSON.stringify(header));
  let size = align4(12 + head.length);
  for (const p of positions) size = align4(size + p.byteLength);
  const out = new Uint8Array(size);
  const dv = new DataView(out.buffer);
  out.set([0x4c, 0x42, 0x53, 0x43]);
  dv.setUint32(4, 1, true);
  dv.setUint32(8, head.length, true);
  out.set(head, 12);
  let at = align4(12 + head.length);
  for (const p of positions) {
    out.set(new Uint8Array(p.buffer, p.byteOffset, p.byteLength), at);
    at = align4(at + p.byteLength);
  }
  return out;
}

const meshes = BAKED.map((name) => ({ name, positions: meshData(name) }));
const emitters = EMITTERS.map((name) => ({ name, positions: meshData(name) }));
let bakedArea = 0;
for (const m of meshes) {
  m.positions = m.positions;
  bakedArea += area(m.positions);
  console.log(`${m.name}: ${m.positions.length / 9} tris, ${area(m.positions).toFixed(2)} m2`);
}
console.log(`baked area ${bakedArea.toFixed(2)} m2; decoded GLB -> ${join(outDir, 'desk-decoded.glb')}`);

// luma.gl canonical Geometry needs normals (the runtime GLB dropped them) and can use
// the committed Blender atlas UV0. Flatten baked meshes into non-degenerate world-space
// triangles: 24 floats/triangle (pos xyz, face normal xyz, uv) x 3 vertices.
{
  const luma: number[] = [];
  let kept = 0;
  for (const m of meshes) {
    const p = m.positions, uv = meshUVData(m.name);
    for (let i = 0, j = 0; i < p.length; i += 9, j += 6) {
      const ax = p[i + 3]! - p[i]!, ay = p[i + 4]! - p[i + 1]!, az = p[i + 5]! - p[i + 2]!;
      const bx = p[i + 6]! - p[i]!, by = p[i + 7]! - p[i + 1]!, bz = p[i + 8]! - p[i + 2]!;
      let nx = ay * bz - az * by, ny = az * bx - ax * bz, nz = ax * by - ay * bx;
      const len = Math.hypot(nx, ny, nz);
      if (!(len > 1e-12)) continue;
      nx /= len; ny /= len; nz /= len;
      for (let k = 0; k < 3; k++) luma.push(p[i + k * 3]!, p[i + k * 3 + 1]!, p[i + k * 3 + 2]!, nx, ny, nz, uv[j + k * 2]!, uv[j + k * 2 + 1]!);
      kept++;
    }
  }
  const buf = new ArrayBuffer(16 + luma.length * 4);
  const dv = new DataView(buf);
  dv.setUint32(0, 0x4c4d4132, true); // LMA2
  dv.setUint32(4, kept, true);
  new Float32Array(buf, 16).set(luma);
  writeFileSync(join(outDir, 'desk-luma.bin'), new Uint8Array(buf));
  console.log(`wrote ${join(outDir, 'desk-luma.bin')}: ${kept} non-degenerate tris with atlas UVs`);
}

function build(night: boolean) {
  const black: [number, number, number] = [0, 0, 0];
  const mat = (name: string, albedo: [number, number, number], emission: [number, number, number] = black, receives = true, casts = true) => ({
    name,
    albedo,
    emission,
    receives,
    casts,
  });
  const sceneEm = night ? ([3.6, 3.35, 2.9] as [number, number, number]) : ([0.55, 0.55, 0.5] as [number, number, number]);
  const lapEm = night ? ([2.3, 2.25, 2.0] as [number, number, number]) : ([0.45, 0.45, 0.42] as [number, number, number]);
  const ringEm = night ? ([0.0, 11.0, 1.4] as [number, number, number]) : ([0.0, 1.2, 0.15] as [number, number, number]);
  const materials = [
    ...BAKED.map((n) => mat(n, ALBEDO[n]!)),
    mat('screen_laptop', black, lapEm, false, true),
    mat('screen_monitor', black, sceneEm, false, true),
    mat('ring', black, ringEm, false, true),
  ];
  const all = [...meshes, ...emitters];
  const header = {
    sun: night
      ? { direction: [0, 1, 0], radiusDeg: 0.5, irradiance: black }
      : { direction: [-0.78, 0.92, 0.32], radiusDeg: 0.6, irradiance: [5.0, 4.4, 3.7] },
    sky: night
      ? { zenith: black, horizon: black, ground: black }
      : { zenith: [0.16, 0.27, 0.47], horizon: [0.43, 0.47, 0.53], ground: [0.13, 0.115, 0.1] },
    materials,
    meshes: all.map((m, i) => ({ name: m.name, material: i, triangles: m.positions.length / 9 })),
    lightmap: {
      texelsPerMeter,
      tileSize: envNum('TILE_SIZE', 16),
      chartAngleDeg: envNum('CHART_ANGLE', 40),
      padding: envNum('PADDING', 4),
      atlasWidth,
      indirectDownscale: 2,
    },
    bake: {
      sunSamples: envNum('SUN_SAMPLES', 16),
      aoRays: envNum('AO_RAYS', 128),
      aoReach: 0.1,
      aoStrength: 0.6,
      aoFloor: 0.0,
      aoContrast: 1,
      sdfRadius: 3,
      giRays: envNum('GI_RAYS', 768),
      giBounces: envNum('BOUNCES', 3),
      giReach: 8,
      insideShare: 0.25,
      giFilter: 2,
    },
    user: { experiment: 'alxnko.dev light-bakers', rig: night ? 'night' : 'day', source: SRC },
  };
  return writeScene(header, all.map((m) => m.positions));
}

for (const night of [false, true]) {
  const name = night ? 'night' : 'day';
  const path = join(outDir, `desk-${name}.lbscene`);
  writeFileSync(path, build(night));
  console.log(`wrote ${path}`);
}
