// Measure GLBs for the Sculta assembly experiment. Decodes meshopt/quantisation
// via gltf-transform and reports geometry + attribute byte breakdown.
// bun scene/assembly/measure.ts <in.glb> [...]
import { NodeIO } from '@gltf-transform/core';
import { ALL_EXTENSIONS } from '@gltf-transform/extensions';
import { MeshoptDecoder } from 'meshoptimizer';

await MeshoptDecoder.ready;
const io = new NodeIO().registerExtensions(ALL_EXTENSIONS).registerDependencies({ 'meshopt.decoder': MeshoptDecoder });

const COMPONENTS: Record<string, number> = { SCALAR: 1, VEC2: 2, VEC3: 3, VEC4: 4, MAT2: 4, MAT3: 9, MAT4: 16 };
const BYTES: Record<number, number> = { 5120: 1, 5121: 1, 5122: 2, 5123: 2, 5125: 4, 5126: 4 };

for (const path of process.argv.slice(2)) {
  const doc = await io.read(path);
  const root = doc.getRoot();
  const raw = await Bun.file(path).bytes();
  const jsonLen = new DataView(raw.buffer, raw.byteOffset).getUint32(12, true);
  const gltf = JSON.parse(new TextDecoder().decode(raw.subarray(20, 20 + jsonLen)));

  let tris = 0;
  let verts = 0;
  const attrBytes: Record<string, number> = {};
  const attrVerts: Record<string, number> = {};
  for (const mesh of root.listMeshes()) {
    for (const prim of mesh.listPrimitives()) {
      const idx = prim.getIndices();
      const pos = prim.getAttribute('POSITION')!;
      tris += (idx ? idx.getCount() : pos.getCount()) / 3;
      verts += pos.getCount();
      for (const sem of prim.listSemantics()) {
        const a = prim.getAttribute(sem)!;
        const acc = a.getArray()!;
        const elem = a.getElementSize();
        const components = acc.length / (elem || 1) / Math.max(1, a.getCount());
        const bytes = (BYTES[a.getComponentType()] ?? 4) * (COMPONENTS[a.getType()] ?? elem ?? 1) * a.getCount();
        attrBytes[sem] = (attrBytes[sem] ?? 0) + bytes;
        attrVerts[sem] = (attrVerts[sem] ?? 0) + a.getCount();
      }
    }
  }
  const attrsByNode: Record<string, string[]> = {};
  for (const n of root.listNodes()) {
    const mesh = n.getMesh();
    if (!mesh) continue;
    attrsByNode[n.getName()] = [...new Set(mesh.listPrimitives().flatMap((p) => p.listSemantics()))];
  }
  const out = {
    file: path,
    bytes: raw.length,
    decodedBytes: root.listAccessors().reduce((n, a) => n + (a.getArray()?.byteLength ?? 0), 0),
    nodes: root.listNodes().length,
    meshNodes: root.listNodes().filter((n) => n.getMesh()).length,
    meshes: root.listMeshes().length,
    primitives: root.listMeshes().reduce((n, m) => n + m.listPrimitives().length, 0),
    tris,
    verts,
    vertsPerTri: +(verts / tris).toFixed(2),
    attrBytes,
    attrVerts,
    materials: root.listMaterials().map((m) => m.getName()),
    cameras: root.listCameras().map((c) => c.getName()),
    extensionsUsed: root.listExtensionsUsed().map((e) => e.extensionName),
    accessors: root.listAccessors().length,
    buffers: (gltf.buffers ?? []).map((b: any) => b.byteLength),
    nodeAttrs: attrsByNode,
  };
  console.log(JSON.stringify(out, null, 1));
}
