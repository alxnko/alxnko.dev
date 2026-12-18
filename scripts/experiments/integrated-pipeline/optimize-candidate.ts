// Experiment runtime optimizer: same meshopt + quantized path as scene/optimize.ts, with a
// configurable texcoord bit depth (default 9) so the Sculta UV atlas candidate stays inside the
// 250 KiB runtime GLB budget. Production scene/optimize.ts (10-bit) is untouched.
// Usage: bun scripts/experiments/integrated-pipeline/optimize-candidate.ts \
//   in.glb out.glb [check.glb] [--tex-bits 9]
import { writeFileSync } from 'node:fs';
import { Document, NodeIO, PropertyType, type Node } from '@gltf-transform/core';
import { ALL_EXTENSIONS, EXTMeshoptCompression, KHRMaterialsUnlit } from '@gltf-transform/extensions';
import { dedup, dequantize, prune, quantize, reorder, weld } from '@gltf-transform/functions';
import { MeshoptDecoder, MeshoptEncoder } from 'meshoptimizer';

const argv = process.argv.slice(2);
let texBits = Number(process.env.CANDIDATE_TEX_BITS ?? 9);
const positional: string[] = [];
for (let i = 0; i < argv.length; i++) {
  if (argv[i] === '--tex-bits') { texBits = Number(argv[++i]); continue; }
  positional.push(argv[i]!);
}
const [input, output, check] = positional;
if (!input || !output) throw new Error('usage: optimize-candidate.ts in.glb out.glb [check.glb] [--tex-bits 9]');
if (!Number.isInteger(texBits) || texBits < 8 || texBits > 16) throw new Error(`invalid --tex-bits ${texBits}`);

const LIT = new Set(['screen_laptop', 'screen_monitor', 'fan_display']);
await MeshoptEncoder.ready;
await MeshoptDecoder.ready;
const io = new NodeIO().registerExtensions(ALL_EXTENSIONS).registerDependencies({ 'meshopt.encoder': MeshoptEncoder, 'meshopt.decoder': MeshoptDecoder });
const doc = await io.read(input);
const root = doc.getRoot();
const unlit = doc.createExtension(KHRMaterialsUnlit);

const named: Node[] = root.listNodes().filter((n) => n.getMesh());
for (const node of named) {
  const geo = doc.createNode(`${node.getName()}__geo`).setMesh(node.getMesh());
  node.setMesh(null).addChild(geo);
}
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
    if (!LIT.has(owner)) prim.setAttribute('NORMAL', null);
    for (const sem of prim.listSemantics()) {
      if (sem !== 'POSITION' && sem !== 'NORMAL' && sem !== 'TEXCOORD_0') prim.setAttribute(sem, null);
    }
  }
}
for (const m of root.listMaterials()) if (![...mats.values()].includes(m)) m.dispose();
for (const ext of root.listExtensionsUsed()) if (ext.extensionName !== 'KHR_materials_unlit') ext.dispose();

await doc.transform(
  weld(),
  dedup({ propertyTypes: [PropertyType.ACCESSOR, PropertyType.MESH] }),
  prune({ keepLeaves: true, keepAttributes: true }),
  reorder({ encoder: MeshoptEncoder, target: 'size' }),
  quantize({ quantizePosition: 14, quantizeTexcoord: texBits, quantizeNormal: 8 }),
);
doc.createExtension(EXTMeshoptCompression).setRequired(true).setEncoderOptions({ method: EXTMeshoptCompression.EncoderMethod.QUANTIZE });
await io.write(output, doc);

let tris = 0, verts = 0;
for (const mesh of root.listMeshes()) {
  for (const prim of mesh.listPrimitives()) {
    const idx = prim.getIndices();
    tris += (idx ? idx.getCount() : prim.getAttribute('POSITION')!.getCount()) / 3;
    verts += prim.getAttribute('POSITION')!.getCount();
  }
}
const bytes = Bun.file(output).size;
const stats = { glb: output, bytes, kb: +(bytes / 1024).toFixed(1), tris, verts, meshes: root.listMeshes().length, quantizeTexcoord: texBits };
console.log(JSON.stringify(stats));
writeFileSync(output.replace(/[^/]+$/, 'glb-stats.json'), JSON.stringify(stats, null, 1));

if (check) {
  const dec = await io.read(output);
  await dec.transform(dequantize());
  for (const ext of dec.getRoot().listExtensionsUsed()) {
    if (ext.extensionName === 'EXT_meshopt_compression' || ext.extensionName === 'KHR_mesh_quantization') ext.dispose();
  }
  await io.write(check, dec);
}
