// raw Blender glb -> runtime glb (meshopt + quantised) and a decoded copy for the
// Blender re-import check.  bun scene/optimize.ts <in.glb> <out.glb> [check.glb]
//
// Every named mesh node keeps its transform (pivots are part of the contract);
// its geometry moves into a child `<name>__geo`, because quantisation folds a
// dequantisation scale/offset into the transform of the node that owns the mesh.
import { Document, NodeIO, PropertyType, type Node } from '@gltf-transform/core';
import { ALL_EXTENSIONS, EXTMeshoptCompression, KHRMaterialsUnlit } from '@gltf-transform/extensions';
import { dedup, dequantize, prune, quantize, reorder, weld } from '@gltf-transform/functions';
import { MeshoptDecoder, MeshoptEncoder } from 'meshoptimizer';

const [input, output, check] = process.argv.slice(2);
if (!input || !output) throw new Error('usage: optimize.ts in.glb out.glb [check.glb]');


const LIT = new Set(['screen_laptop', 'screen_monitor', 'fan_display']);
// Fixed to the shipped 16-bit grid: lowering UV_BITS must not enlarge the raw-sliver
// allowance and let quantisation collapse triangles silently.
const SHIPPED_UV_BITS = 16;
const UV_BITS = SHIPPED_UV_BITS;
const SLIVER_GRID = 1 / (2 ** SHIPPED_UV_BITS - 1);
const UV_KEY_NODES = ['cat_body', 'cat_head', 'cat_tail', 'cat_ear_l', 'cat_ear_r', 'cat_eye_l', 'cat_eye_r', 'desk_baked', 'static', 'fan_blades', 'kbd_accent', 'paddle_glyphs'];

type UvNodeStats = { tris: number; zero: number; area: number; slivers?: number };
// Raw slivers are positive-area triangles whose minimum altitude is <= one shipped
// 16-bit UV grid step: only those can legitimately land on zero area when snapped, so
// the guard bounds quantised collapse by their count instead of a per-node tolerance.
function uvStats(doc: Awaited<ReturnType<NodeIO['read']>>, keyNodes: Set<string>, countSlivers = false): Record<string, UvNodeStats> {
  const out: Record<string, UvNodeStats> = {};
  for (const node of doc.getRoot().listNodes()) {
    const mesh = node.getMesh();
    if (!mesh) continue;
    const name = node.getName().replace(/__geo$/, '');
    if (!keyNodes.has(name)) continue;
    let tris = 0, zero = 0, area = 0, slivers = 0;
    for (const prim of mesh.listPrimitives()) {
      const uv = prim.getAttribute('TEXCOORD_0');
      if (!uv) continue;
      const idx = prim.getIndices();
      const ia = idx ? idx.getArray()! : null;
      const ua = uv.getArray()!;
      const tCount = idx ? idx.getCount() / 3 : uv.getCount() / 3;
      for (let t = 0; t < tCount; t++) {
        const a = ia ? ia[t * 3] : t * 3, b = ia ? ia[t * 3 + 1] : t * 3 + 1, c = ia ? ia[t * 3 + 2] : t * 3 + 2;
        const ax = ua[a * 2], ay = ua[a * 2 + 1], bx = ua[b * 2], by = ua[b * 2 + 1], cx = ua[c * 2], cy = ua[c * 2 + 1];
        const ar = Math.abs((bx - ax) * (cy - ay) - (cx - ax) * (by - ay)) / 2;
        if (ar === 0) zero++;
        else if (countSlivers) {
          const maxEdge = Math.max(Math.hypot(bx - ax, by - ay), Math.hypot(cx - bx, cy - by), Math.hypot(ax - cx, ay - cy));
          if (maxEdge > 0 && (2 * ar) / maxEdge <= SLIVER_GRID) slivers++;
        }
        area += ar;
        tris++;
      }
    }
    if (!tris) continue;
    out[name] = { tris, zero, area: +area.toFixed(8), ...(countSlivers ? { slivers } : {}) };
  }
  return out;
}

await MeshoptEncoder.ready;
await MeshoptDecoder.ready;
const io = new NodeIO()
  .registerExtensions(ALL_EXTENSIONS)
  .registerDependencies({ 'meshopt.encoder': MeshoptEncoder, 'meshopt.decoder': MeshoptDecoder });

const doc = await io.read(input);
const uvKeys = new Set(UV_KEY_NODES);
const rawUv = uvStats(doc, uvKeys, true);
const root = doc.getRoot();
const unlit = doc.createExtension(KHRMaterialsUnlit);

// 1) geometry into child nodes, so named nodes keep their authored TRS
const named: Node[] = root.listNodes().filter((n) => n.getMesh());
for (const node of named) {
  const geo = doc.createNode(`${node.getName()}__geo`).setMesh(node.getMesh());
  node.setMesh(null).addChild(geo);
}

// 2) one unlit material per role; no normals but the screens' (nothing else is lit)
const mats = new Map<string, ReturnType<Document['createMaterial']>>();
for (const m of root.listMaterials()) {
  const name = m.getName();
  const fresh = doc.createMaterial(name).setBaseColorFactor([1, 1, 1, 1]).setExtension('KHR_materials_unlit', unlit.createUnlit());
  if (name === 'glow' || name === 'hit') fresh.setAlphaMode('BLEND');
  mats.set(name, fresh);
}
for (const node of root.listNodes()) {
  const mesh = node.getMesh();
  if (!mesh) continue;
  const owner = node.getName().replace(/__geo$/, '');
  for (const prim of mesh.listPrimitives()) {
    const old = prim.getMaterial();
    if (old) prim.setMaterial(mats.get(old.getName()) ?? old);
    // every surface is unlit: only the screens' glass shader reads normals (fresnel)
    if (!LIT.has(owner)) prim.setAttribute('NORMAL', null);
    for (const sem of prim.listSemantics()) {
      if (sem !== 'POSITION' && sem !== 'NORMAL' && sem !== 'COLOR_0' && sem !== 'TEXCOORD_0') prim.setAttribute(sem, null);
    }
  }
}
for (const m of root.listMaterials()) if (![...mats.values()].includes(m)) m.dispose();
for (const ext of root.listExtensionsUsed()) {
  if (ext.extensionName !== 'KHR_materials_unlit') ext.dispose();
}

await doc.transform(
  weld(),
  // keep role materials distinct (they are identical white unlit placeholders)
  dedup({ propertyTypes: [PropertyType.ACCESSOR, PropertyType.MESH] }),
  // materials carry no textures: keep TEXCOORD_0 / NORMAL explicitly
  prune({ keepLeaves: true, keepAttributes: true }),
  reorder({ encoder: MeshoptEncoder, target: 'size' }),
  // 16-bit UVs (1/65535 grid): largest KHR_mesh_quantization texcoord width, fits the
  // 250 KiB GLB while retaining raw UV area within 0.2% on all key nodes and adding no
  // collapse where raw UV triangles are not sub-grid slivers. 10-bit collapsed >50% of
  // desk_baked/static UV triangles. Positions stay 14-bit.
  quantize({ quantizePosition: 14, quantizeTexcoord: UV_BITS, quantizeNormal: 8 }),
);
doc.createExtension(EXTMeshoptCompression).setRequired(true).setEncoderOptions({
  method: EXTMeshoptCompression.EncoderMethod.QUANTIZE,
});
await io.write(output, doc);

// stats
let tris = 0;
let verts = 0;
for (const mesh of root.listMeshes()) {
  for (const prim of mesh.listPrimitives()) {
    const idx = prim.getIndices();
    tris += (idx ? idx.getCount() : prim.getAttribute('POSITION')!.getCount()) / 3;
    verts += prim.getAttribute('POSITION')!.getCount();
  }
}
const bytes = (await Bun.file(output).arrayBuffer()).byteLength;
// decoded copy (no meshopt, no quantisation) for the Blender re-import check; also the
// source of the shipped quantised-UV fidelity report (raw vs quantised, per key node)
const dec = await io.read(output);
await dec.transform(dequantize());
const quantUv = uvStats(dec, uvKeys);
const uvNodes: Record<string, Record<string, number>> = {};
for (const name of UV_KEY_NODES) {
  const r = rawUv[name], q = quantUv[name];
  if (!r || !q) continue;
  uvNodes[name] = { tris: q.tris, rawZero: r.zero, rawSlivers: r.slivers ?? 0, rawArea: r.area, quantZero: q.zero, quantArea: q.area };
}
const stats = { glb: output, bytes, kb: +(bytes / 1024).toFixed(1), tris, verts, meshes: root.listMeshes().length,
  uv: { bits: UV_BITS, nodes: uvNodes } };
console.log(JSON.stringify(stats));
await Bun.write(output.replace(/[^/]+$/, 'glb-stats.json'), JSON.stringify(stats, null, 1));

if (check) {
  for (const ext of dec.getRoot().listExtensionsUsed()) {
    if (ext.extensionName === 'EXT_meshopt_compression' || ext.extensionName === 'KHR_mesh_quantization') ext.dispose();
  }
  await io.write(check, dec);
}
