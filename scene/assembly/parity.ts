// Parity measurement: production scene GLB vs assembled Sculta experiment GLB.
// bun scene/assembly/parity.ts public/scene/desk.<hash>.glb public/scene/manifest.json <assembled-dir> <out.json>
//
// Reads both GLBs (decoded/dequantized), verifies the contract skeleton, compares
// per-node triangle/vertex counts and world AABBs, and writes a coverage report.
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { NodeIO } from '@gltf-transform/core';
import { ALL_EXTENSIONS } from '@gltf-transform/extensions';
import { dequantize } from '@gltf-transform/functions';
import { MeshoptDecoder } from 'meshoptimizer';
import { Matrix4, Vector3 } from 'three';

const [prodGlbPath, prodManifestPath, assembledDir, outPath] = process.argv.slice(2);
if (!prodGlbPath || !prodManifestPath || !assembledDir || !outPath) {
  throw new Error('usage: parity.ts prod.glb prod-manifest.json assembled-dir out.json');
}
const prodManifest = JSON.parse(readFileSync(prodManifestPath, 'utf8'));
const asmManifest = JSON.parse(readFileSync(join(assembledDir, 'manifest.json'), 'utf8'));
const asmReport = JSON.parse(readFileSync(join(assembledDir, 'assembly-report.json'), 'utf8'));
const partsMap = existsSync('scene/sculta/desk.parts.json') ? JSON.parse(readFileSync('scene/sculta/desk.parts.json', 'utf8')) : { sourceMap: {}, ignored: [], runtimeTiles: {} };
const asmGlbPath = join(assembledDir, asmReport.output.glb);
const raw = readFileSync(asmGlbPath);
const jsonLen = raw.readUInt32LE(12);
const asmJson = JSON.parse(raw.subarray(20, 20 + jsonLen).toString('utf8'));
const prodRaw = readFileSync(prodGlbPath);
const prodJson = JSON.parse(prodRaw.subarray(20, 20 + prodRaw.readUInt32LE(12)).toString('utf8'));

await MeshoptDecoder.ready;
const io = new NodeIO().registerExtensions(ALL_EXTENSIONS).registerDependencies({ 'meshopt.decoder': MeshoptDecoder });

type NodeInfo = {
  tris: number;
  verts: number;
  vertsPerTri: number;
  min: [number, number, number];
  max: [number, number, number];
  attrs: string[];
  parent: string | null;
  translation?: number[];
  rotation?: number[];
  scale?: number[];
};

async function readScene(path: string) {
  const doc = await io.read(path);
  await doc.transform(dequantize());
  const root = doc.getRoot();
  const nodes: Record<string, NodeInfo> = {};
  const parentOf = new Map<any, any>();
  for (const node of root.listNodes()) for (const c of node.listChildren()) parentOf.set(c, node);
  const byName = new Map<string, any>();
  for (const node of root.listNodes()) byName.set(node.getName(), node);
  for (const geo of root.listNodes()) {
    const gname = geo.getName();
    if (!gname.endsWith('__geo')) continue;
    const mesh = geo.getMesh();
    if (!mesh) continue;
    const ownerName = gname.replace(/__geo$/, '');
    const owner = byName.get(ownerName);
    const parent = owner ? (parentOf.get(owner)?.getName() ?? null) : null;
    const world = new Matrix4();
    const chain = [];
    let cur: any = geo;
    while (cur) { chain.unshift(cur); cur = parentOf.get(cur); }
    world.identity();
    for (const n of chain) world.multiply(new Matrix4().fromArray(n.getMatrix()));
    const min: [number, number, number] = [Infinity, Infinity, Infinity];
    const max: [number, number, number] = [-Infinity, -Infinity, -Infinity];
    let tris = 0, verts = 0;
    const attrs = new Set<string>();
    for (const prim of mesh.listPrimitives()) {
      const pa = prim.getAttribute('POSITION')!;
      const arr = pa.getArray()!;
      verts += pa.getCount();
      const ia = prim.getIndices();
      tris += (ia ? ia.getCount() : pa.getCount()) / 3;
      for (const sem of prim.listSemantics()) attrs.add(sem);
      for (let i = 0; i < arr.length; i += 3) {
        const v = new Vector3(arr[i], arr[i + 1], arr[i + 2]).applyMatrix4(world);
        min[0] = Math.min(min[0], v.x); min[1] = Math.min(min[1], v.y); min[2] = Math.min(min[2], v.z);
        max[0] = Math.max(max[0], v.x); max[1] = Math.max(max[1], v.y); max[2] = Math.max(max[2], v.z);
      }
    }
    const info: NodeInfo = { tris, verts, vertsPerTri: +(verts / tris).toFixed(2), min, max, attrs: [...attrs].sort(), parent };
    const t = owner.getTranslation(), r = owner.getRotation(), sc = owner.getScale();
    if (t.some((x) => x !== 0)) info.translation = t;
    if (r.some((x, i) => Math.abs(x - [0, 0, 0, 1][i]) > 1e-6)) info.rotation = r;
    if (sc.some((x) => x !== 1)) info.scale = sc;
    nodes[ownerName] = info;
  }
  // containers: nodes without mesh/camera (and not __geo) are contract groups; camera nodes too
  const hierarchy: Record<string, string | null> = {};
  for (const node of root.listNodes()) {
    const n = node.getName();
    if (n.endsWith('__geo')) continue;
    hierarchy[n] = parentOf.get(node)?.getName() ?? null;
  }
  const cameras = root.listCameras().map((c) => ({
    name: c.getName(), type: c.getType(), yfov: c.getYFov(), znear: c.getZNear(), zfar: c.getZFar(), aspect: c.getAspectRatio(),
  }));
  const materials = root.listMaterials().map((m) => ({ name: m.getName(), alpha: m.getAlphaMode(), unlit: !!m.getExtension('KHR_materials_unlit') }));
  const rootExtras: Record<string, unknown> = {};
  for (const node of root.listNodes()) {
    const ex = node.getExtras() as Record<string, unknown> | undefined;
    if (ex && Object.keys(ex).length) rootExtras[node.getName()] = ex;
  }
  return { doc, nodes, hierarchy, cameras, materials, extras: rootExtras, extensionsUsed: root.listExtensionsUsed().map((e) => e.extensionName) };
}

const prod = await readScene(prodGlbPath);
const asm = await readScene(asmGlbPath);

const round = (n: number) => +n.toFixed(5);
const diffVec = (a: number[], b: number[]) => a.map((x, i) => round(b[i] - x));
const maxAbs = (v: number[]) => Math.max(...v.map(Math.abs));

const perNode: Record<string, any> = {};
const issues: string[] = [];
const prodNames = Object.keys(prod.nodes).sort();
const asmNames = Object.keys(asm.nodes).sort();
for (const n of prodNames) {
  const p = prod.nodes[n], a = asm.nodes[n];
  if (!a) { issues.push(`missing mesh node ${n}`); continue; }
  const dBounds = { min: diffVec(p.min, a.min), max: diffVec(p.max, a.max) };
  const maxDelta = Math.max(maxAbs(dBounds.min), maxAbs(dBounds.max));
  const pTranslation = p.translation ?? [0, 0, 0], aTranslation = a.translation ?? [0, 0, 0];
  const pRotation = p.rotation ?? [0, 0, 0, 1], aRotation = a.rotation ?? [0, 0, 0, 1];
  const pScale = p.scale ?? [1, 1, 1], aScale = a.scale ?? [1, 1, 1];
  const trsDelta = Math.max(maxAbs(diffVec(pTranslation, aTranslation)), maxAbs(diffVec(pRotation, aRotation)), maxAbs(diffVec(pScale, aScale)));
  perNode[n] = {
    hit: true,
    production: { tris: p.tris, verts: p.verts, attrs: p.attrs, bounds: { min: p.min.map(round), max: p.max.map(round) } },
    sculta: { tris: a.tris, verts: a.verts, attrs: a.attrs, bounds: { min: a.min.map(round), max: a.max.map(round) } },
    delta: {
      tris: a.tris - p.tris,
      trisPct: +(100 * (a.tris / p.tris)).toFixed(1),
      verts: a.verts - p.verts,
      bounds: dBounds,
      maxBoundsDelta: round(maxDelta),
      maxTrsDelta: round(trsDelta),
      parent: a.parent === p.parent ? null : { production: p.parent, sculta: a.parent },
      attrs: JSON.stringify(a.attrs) === JSON.stringify(p.attrs) ? null : { production: p.attrs, sculta: a.attrs },
      extrasNew: Object.keys(a).filter((k) => k === 'extra'),
    },
  };
  if (a.parent !== p.parent) issues.push(`${n}: parent ${a.parent} != ${p.parent}`);
  if (maxAbs(diffVec(pRotation, aRotation)) > 1e-5 || maxAbs(diffVec(pTranslation, aTranslation)) > 1e-5 || maxAbs(diffVec(pScale, aScale)) > 1e-5) {
    issues.push(`${n}: node TRS differs`);
  }
}
for (const n of asmNames) if (!prod.nodes[n]) issues.push(`extra mesh node ${n}`);
for (const n of Object.keys(prod.hierarchy)) if (!(n in asm.hierarchy)) issues.push(`missing contract node ${n}`);
for (const n of Object.keys(asm.hierarchy)) if (!(n in prod.hierarchy)) issues.push(`extra contract node ${n}`);
for (const n of Object.keys(prod.hierarchy)) {
  if (asm.hierarchy[n] !== prod.hierarchy[n]) issues.push(`hierarchy ${n}: ${asm.hierarchy[n]} != ${prod.hierarchy[n]}`);
}

const sum = (o: Record<string, NodeInfo>) => Object.values(o).reduce((acc, n) => ({ tris: acc.tris + n.tris, verts: acc.verts + n.verts }), { tris: 0, verts: 0 });
const prodTotals = sum(prod.nodes), asmTotals = sum(asm.nodes);
const geometry = {
  production: {
    bytes: prodRaw.byteLength, tris: prodTotals.tris, verts: prodTotals.verts,
    meshNodes: Object.keys(prod.nodes).length, contractNodes: Object.keys(prod.hierarchy).length,
    materials: prod.materials.length, cameras: prod.cameras.length, extensionsUsed: prod.extensionsUsed,
    manifestStats: prodManifest.stats?.tris,
  },
  sculta: {
    bytes: raw.byteLength, rawBytes: asmReport.output.rawBytes, tris: asmTotals.tris, verts: asmTotals.verts,
    meshNodes: Object.keys(asm.nodes).length, contractNodes: Object.keys(asm.hierarchy).length,
    materials: asm.materials.length, cameras: asm.cameras.length, extensionsUsed: asm.extensionsUsed,
    manifestStats: asmManifest.stats?.tris,
    sourceParts: asmReport.sourceParts.mapped.length,
    generatedNodes: asmReport.geometry.generated.length,
    proxies: asmReport.geometry.proxies.length,
  },
  ratios: {
    bytes: +(raw.byteLength / prodRaw.byteLength).toFixed(3),
    tris: +(asmTotals.tris / prodTotals.tris).toFixed(3),
    verts: +(asmTotals.verts / prodTotals.verts).toFixed(3),
  },
  missingAtlasUV: asmReport.geometry.missingAtlasUV,
  missingRuntimeUV: asmReport.geometry.missingRuntimeUV,
  missingMesh: asmReport.geometry.missingMesh,
  runtimeUV: asmReport.geometry.runtimeUV,
};
const attrMismatches: Record<string, { production: string[]; sculta: string[] }> = {};
for (const n of prodNames) {
  const p = prod.nodes[n], a = asm.nodes[n];
  if (!a) continue;
  if (JSON.stringify(p.attrs) !== JSON.stringify(a.attrs)) attrMismatches[n] = { production: p.attrs, sculta: a.attrs };
}
for (const [name, info] of Object.entries(perNode) as [string, any][]) {
  info.sourceParts = (partsMap.sourceMap as Record<string, string[]>)[name] ?? [];
}
const maxBoundsDelta = Math.max(...Object.values(perNode).map((n: any) => n.delta.maxBoundsDelta));
const extrasPreserved = Object.keys(prod.extras).filter((k) => JSON.stringify(prod.extras[k]) === JSON.stringify(asm.extras[k]));
const extrasMissing = Object.keys(prod.extras).filter((k) => k !== 'desk_rig' && !(k in asm.extras));
const report = {
  production: { glb: prodGlbPath, manifest: prodManifestPath, version: prodManifest.version },
  assembled: { dir: assembledDir, glb: asmReport.output.glb, version: asmManifest.version },
  totals: geometry,
  contract: {
    hierarchyMatches: issues.filter((i) => i.startsWith('hierarchy')).length === 0 && issues.filter((i) => i.includes('contract node')).length === 0,
    cameras: { production: prod.cameras, sculta: asm.cameras },
    materials: { production: prod.materials, sculta: asm.materials },
    extensionsUsed: prod.extensionsUsed,
    extrasPreserved: extrasPreserved.length,
    extrasTotal: Object.keys(prod.extras).length,
    extrasMissing,
    issues,
  },
  maxBoundsDelta: round(maxBoundsDelta),
  attrMismatches,
  inventory: {
    sourceMap: partsMap.sourceMap,
    ignored: partsMap.ignored,
    runtimeTiles: Object.fromEntries(Object.entries(partsMap.runtimeTiles ?? {}).map(([k, v]) => [k, (v as number[][]).length])),
  },
  perNode,
};
writeFileSync(outPath, JSON.stringify(report, null, 2) + '\n');
console.log(JSON.stringify({
  out: outPath,
  production: geometry.production,
  sculta: geometry.sculta,
  ratios: geometry.ratios,
  missingAtlasUV: geometry.missingAtlasUV.length,
  maxBoundsDelta: round(maxBoundsDelta),
  issues,
  extrasPreserved: `${extrasPreserved.length}/${Object.keys(prod.extras).length}`,
}, null, 1));
