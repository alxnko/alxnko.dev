// Runtime-lighting experiment: same as optimize.ts, but keeps vertex NORMAL
// (the lit prototype uses MeshStandardMaterial; the shipped unlit build strips normals).
// Usage: bun scene/optimize-lit.ts <in.glb> <out.glb>
import { Document, NodeIO, PropertyType } from '@gltf-transform/core';
import { ALL_EXTENSIONS, EXTMeshoptCompression, KHRMaterialsUnlit } from '@gltf-transform/extensions';
import { dedup, prune, quantize, reorder, weld } from '@gltf-transform/functions';
import { MeshoptDecoder, MeshoptEncoder } from 'meshoptimizer';

const [input, output] = process.argv.slice(2);
if (!input || !output) throw new Error('usage: optimize-lit.ts in.glb out.glb');

await MeshoptEncoder.ready;
await MeshoptDecoder.ready;
const io = new NodeIO()
  .registerExtensions(ALL_EXTENSIONS)
  .registerDependencies({ 'meshopt.encoder': MeshoptEncoder, 'meshopt.decoder': MeshoptDecoder });

const doc = await io.read(input);
const root = doc.getRoot();
const unlit = doc.createExtension(KHRMaterialsUnlit);

for (const node of root.listNodes().filter((n) => n.getMesh())) {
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
  for (const prim of mesh.listPrimitives()) {
    const old = prim.getMaterial();
    if (old) prim.setMaterial(mats.get(old.getName()) ?? old);
    for (const sem of prim.listSemantics()) {
      if (sem !== 'POSITION' && sem !== 'NORMAL' && sem !== 'TEXCOORD_0') prim.setAttribute(sem, null);
    }
  }
}
for (const m of root.listMaterials()) if (![...mats.values()].includes(m)) m.dispose();
for (const ext of root.listExtensionsUsed()) {
  if (ext.extensionName !== 'KHR_materials_unlit') ext.dispose();
}

await doc.transform(
  weld(),
  dedup({ propertyTypes: [PropertyType.ACCESSOR, PropertyType.MESH] }),
  prune({ keepLeaves: true, keepAttributes: true }),
  reorder({ encoder: MeshoptEncoder, target: 'size' }),
  quantize({ quantizePosition: 14, quantizeTexcoord: 12, quantizeNormal: 8 }),
);
doc.createExtension(EXTMeshoptCompression).setRequired(true).setEncoderOptions({
  method: EXTMeshoptCompression.EncoderMethod.QUANTIZE,
});
await io.write(output, doc);
console.log(JSON.stringify({ output, bytes: (await Bun.file(output).arrayBuffer()).byteLength }));
