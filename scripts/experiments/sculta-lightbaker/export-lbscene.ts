// Thin Sculta-assembly -> Lightbaker spike: extract world-space triangle soup from the
// assembled contract GLB and write day/night Lightbaker `.lbscene` files + input summary.
//
// Usage: bun scripts/experiments/sculta-lightbaker/export-lbscene.ts <input.glb> <out-dir>
// Env overrides: TEXELS_PER_METER, TILE_SIZE, PADDING, CHART_ANGLE, ATLAS_WIDTH,
// GI_RAYS, BOUNCES, AO_RAYS, SUN_SAMPLES (defaults = the exp/light-bakers full run).
import { createHash } from 'node:crypto';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { basename, join } from 'node:path';
import { Document, NodeIO, type Node as GNode, type Primitive } from '@gltf-transform/core';
import { ALL_EXTENSIONS } from '@gltf-transform/extensions';
import { dequantize } from '@gltf-transform/functions';
import { MeshoptDecoder } from 'meshoptimizer';

const [input, outDir] = process.argv.slice(2);
if (!input || !outDir) throw new Error('usage: export-lbscene.ts <input.glb> <out-dir>');

// Contract baked receivers (same set as scene/bake.py bake_objects) and emitters used by the
// day/night rigs. shadow_floor/shadow_wall are atlas decals, not physical receivers: omitted.
const BAKED = ['static', 'desk_baked', 'kbd_accent', 'paddle_glyphs', 'fan_blades', 'cat_body', 'cat_head', 'cat_tail'];
const EMITTERS = ['screen_laptop', 'screen_monitor', 'ring'];
// Animated parts: bake their lit surface, but keep them out of shadows/bounces (scene/bake.py
// moving_no_cast). Lightbaker exposes this as material `casts: false` with `receives: true`.
const NO_CAST = new Set(['fan_blades', 'cat_head', 'cat_tail']);
const envNum = (k: string, d: number) => Number(process.env[k] ?? d);

// Approximate linear albedo per contract node (the runtime GLB is untextured/unlit). These
// match exp/light-bakers prepare-desk.ts so the two Lightbaker runs differ only by input geometry.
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

await MeshoptDecoder.ready;
const io = new NodeIO().registerExtensions(ALL_EXTENSIONS).registerDependencies({ 'meshopt.decoder': MeshoptDecoder });
const doc = await io.read(input);
if (doc.getRoot().listExtensionsUsed().some((e) => e.extensionName === 'KHR_mesh_quantization')) {
  await doc.transform(dequantize());
}
mkdirSync(outDir, { recursive: true });

type MeshEntry = { name: string; positions: Float32Array; prims: number; materialRole: string | null; hasUV: boolean };
const root = doc.getRoot();

function findNode(name: string): GNode | undefined {
  return root.listNodes().find((n) => n.getName() === name);
}

function meshData(name: string): MeshEntry {
  const node = findNode(name);
  if (!node) throw new Error(`missing node ${name}`);
  const geo = node.listChildren().find((c) => c.getMesh());
  const mesh = geo?.getMesh() ?? node.getMesh();
  if (!mesh) throw new Error(`node ${name} has no mesh`);
  const m = geo?.getWorldMatrix() ?? node.getWorldMatrix();
  const out: number[] = [];
  let materialRole: string | null = null;
  let hasUV = false;
  for (const prim of mesh.listPrimitives()) {
    materialRole = prim.getMaterial()?.getName() ?? materialRole;
    hasUV = hasUV || !!prim.getAttribute('TEXCOORD_0');
    const pos = prim.getAttribute('POSITION')!;
    const p = pos.getArray()!;
    const idx = prim.getIndices()!;
    for (const i of idx.getArray()!) {
      const x = p[i * 3]!, y = p[i * 3 + 1]!, z = p[i * 3 + 2]!;
      out.push(
        m[0]! * x + m[4]! * y + m[8]! * z + m[12]!,
        m[1]! * x + m[5]! * y + m[9]! * z + m[13]!,
        m[2]! * x + m[6]! * y + m[10]! * z + m[14]!,
      );
    }
  }
  return { name, positions: new Float32Array(out), prims: mesh.listPrimitives().length, materialRole, hasUV };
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

function bounds(tris: Float32Array) {
  const min = [Infinity, Infinity, Infinity], max = [-Infinity, -Infinity, -Infinity];
  for (let i = 0; i < tris.length; i += 3) {
    for (let k = 0; k < 3; k++) {
      min[k] = Math.min(min[k]!, tris[i + k]!);
      max[k] = Math.max(max[k]!, tris[i + k]!);
    }
  }
  return { min: min.map((v) => +v.toFixed(4)), max: max.map((v) => +v.toFixed(4)) };
}

const meshes = BAKED.map(meshData);
const emitters = EMITTERS.map(meshData);
const all = [...meshes, ...emitters];

// LBSC v1 writer (same layout as lightbaker's js/src/scene.ts): magic, version, header length,
// JSON header, then each mesh's non-indexed f32 xyz triangle list on a 4-byte boundary.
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
    ...BAKED.map((n) => mat(n, ALBEDO[n]!, black, true, !NO_CAST.has(n))),
    mat('screen_laptop', black, lapEm, false, true),
    mat('screen_monitor', black, sceneEm, false, true),
    mat('ring', black, ringEm, false, true),
  ];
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
      texelsPerMeter: envNum('TEXELS_PER_METER', 352),
      tileSize: envNum('TILE_SIZE', 6),
      chartAngleDeg: envNum('CHART_ANGLE', 66),
      padding: envNum('PADDING', 2),
      atlasWidth: envNum('ATLAS_WIDTH', 4096),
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
    user: { experiment: 'alxnko.dev sculta-lightbaker', rig: night ? 'night' : 'day', source: basename(input), sourceSha256: sha256 },
  };
  return writeScene(header, all.map((m) => m.positions));
}

const inputBytes = readFileSync(input);
const sha256 = createHash('sha256').update(inputBytes).digest('hex');

let bakedArea = 0;
for (const m of meshes) bakedArea += area(m.positions);
let emitterArea = 0;
for (const m of emitters) emitterArea += area(m.positions);
const summary = {
  input: input,
  inputSha256: sha256,
  inputBytes: inputBytes.byteLength,
  nodes: all.map((m) => ({
    name: m.name,
    receiver: BAKED.includes(m.name),
    role: m.materialRole,
    primitives: m.prims,
    triangles: m.positions.length / 9,
    areaM2: +area(m.positions).toFixed(4),
    bounds: bounds(m.positions),
    hasUV: m.hasUV,
  })),
  receivers: { nodes: meshes.length, triangles: meshes.reduce((n, m) => n + m.positions.length / 9, 0), areaM2: +bakedArea.toFixed(4) },
  emitters: { nodes: emitters.length, triangles: emitters.reduce((n, m) => n + m.positions.length / 9, 0), areaM2: +emitterArea.toFixed(4) },
  allContractMeshNodes: root.listNodes().filter((n) => !n.getName().endsWith('__geo') && (n.getMesh() || n.listChildren().some((c) => c.getMesh()))).length,
  materialsInGLB: root.listMaterials().map((m) => m.getName()),
  textureCount: root.listTextures().length,
  cameraCount: root.listCameras().length,
  lightmap: { texelsPerMeter: envNum('TEXELS_PER_METER', 352), tileSize: envNum('TILE_SIZE', 6), chartAngleDeg: envNum('CHART_ANGLE', 66), padding: envNum('PADDING', 2), atlasWidth: envNum('ATLAS_WIDTH', 4096), indirectDownscale: 2 },
};
writeFileSync(join(outDir, 'input-summary.json'), JSON.stringify(summary, null, 2) + '\n');
for (const m of meshes) console.log(`${m.name}: ${m.positions.length / 9} tris, ${area(m.positions).toFixed(2)} m2, role=${m.materialRole}, uv=${m.hasUV}`);
for (const m of emitters) console.log(`${m.name} (emitter): ${m.positions.length / 9} tris, ${area(m.positions).toFixed(2)} m2, role=${m.materialRole}`);
console.log(`receivers ${summary.receivers.triangles} tris / ${summary.receivers.areaM2} m2; emitters ${summary.emitters.triangles} tris / ${summary.emitters.areaM2} m2`);
for (const night of [false, true]) {
  const name = night ? 'night' : 'day';
  const path = join(outDir, `desk-${name}.lbscene`);
  writeFileSync(path, build(night));
  console.log(`wrote ${path} (${readFileSync(path).byteLength} B)`);
}
