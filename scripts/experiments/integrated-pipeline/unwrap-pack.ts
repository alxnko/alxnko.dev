// Blender-free weighted lightmap atlas for the Sculta scene experiment.
// Takes a Sculta scene GLB whose parts were LSCM-unwrapped per part (`unwrap(...)` in Sculta-Pipe),
// packs each part's real UV chart into a disjoint weighted atlas rect (area x build.py uvw weight),
// and writes the packed GLB plus a validation report.
// Usage:
//   bun scripts/experiments/integrated-pipeline/unwrap-pack.ts \
//     --raw desk-uv-raw.glb --spec scene/assembly/desk.spec.json \
//     --out-glb desk-weighted-uv-raw.glb --report uv-pack-report.json [--size 4096] [--margin 2]
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { NodeIO, type Node as GNode } from '@gltf-transform/core';
import { ALL_EXTENSIONS } from '@gltf-transform/extensions';
import { dequantize } from '@gltf-transform/functions';
import { MeshoptDecoder } from 'meshoptimizer';
import { Matrix4 } from 'three';
import { meshArea, packAtlas, partLightmapWeight, type AtlasItem } from '../../../scene/assembly/visual-metadata';
import type { Spec as AssemblySpec } from '../../../scene/assembly/lib';

const flags: Record<string, string> = {};
{
  const args = process.argv.slice(2);
  for (let i = 0; i < args.length; i++) {
    if (!args[i]!.startsWith('--')) continue;
    const k = args[i]!.slice(2), next = args[i + 1];
    if (next && !next.startsWith('--')) { flags[k] = next; i++; } else flags[k] = 'true';
  }
}
for (const req of ['raw', 'spec', 'out-glb', 'report']) {
  if (!flags[req]) throw new Error(`--${req} is required`);
}
const rawPath = resolve(flags.raw!);
const specPath = resolve(flags.spec!);
const outGlb = resolve(flags['out-glb']!);
const reportPath = resolve(flags.report!);
const SIZE = Math.round(Number(flags.size ?? 4096));
const MARGIN = Math.round(Number(flags.margin ?? 2));
if (SIZE < 512) throw new Error(`atlas size too small: ${SIZE}`);
if (MARGIN < 0 || MARGIN * 2 >= SIZE) throw new Error(`invalid margin ${MARGIN}`);

const spec = JSON.parse(readFileSync(specPath, 'utf8')) as AssemblySpec;
const atlasTargets = new Set(
  Object.entries(spec.nodes).filter(([, n]) => n.kind === 'mesh' && n.uv === 'atlas').map(([n]) => n),
);
const partTarget = new Map<string, string>();
for (const [target, parts] of Object.entries(spec.assembly.sourceMap)) {
  if (!atlasTargets.has(target)) continue;
  for (const p of parts) {
    if (partTarget.has(p)) throw new Error(`source part ${p} mapped to multiple atlas targets`);
    partTarget.set(p, target);
  }
}
const expectedSourceParts = new Set(partTarget.keys());
if (!expectedSourceParts.size) throw new Error('spec maps no source parts to atlas nodes');

await MeshoptDecoder.ready;
const io = new NodeIO().registerExtensions(ALL_EXTENSIONS).registerDependencies({ 'meshopt.decoder': MeshoptDecoder });
const doc = await io.read(rawPath);
await doc.transform(dequantize());
const root = doc.getRoot();
const parent = new Map<GNode, GNode>();
for (const n of root.listNodes()) for (const c of n.listChildren()) parent.set(c, n);
const world = (n: GNode): Matrix4 => {
  const m = new Matrix4().fromArray(n.getMatrix());
  const p = parent.get(n);
  return p ? world(p).clone().multiply(m) : m;
};

const items: AtlasItem[] = [];
const nodes: GNode[] = [];
const foundSourceParts = new Set<string>();
const missingUv: string[] = [];
for (const n of root.listNodes()) {
  const name = n.getName();
  const mesh = n.getMesh();
  if (!mesh) continue;
  const target = partTarget.get(name);
  if (!target) {
    // Non-atlas parts (ring etc.) must not carry unused UVs into the runtime GLB.
    for (const prim of mesh.listPrimitives()) prim.setAttribute('TEXCOORD_0', null);
    continue;
  }
  foundSourceParts.add(name);
  nodes.push(n);
  const m = world(n);
  let area = 0;
  let hasUv = true;
  for (const prim of mesh.listPrimitives()) {
    const pa = prim.getAttribute('POSITION');
    if (!pa) continue;
    const ia = prim.getIndices();
    area += meshArea(pa.getArray()!, ia ? ia.getArray()! : null, m);
    if (!prim.getAttribute('TEXCOORD_0')) hasUv = false;
  }
  if (!hasUv) { missingUv.push(name); continue; }
  const weight = partLightmapWeight(name);
  items.push({
    name, target,
    areaM2: +area.toFixed(8),
    weight,
    weightedArea: +(area * weight).toFixed(8),
  });
}
const missingSourceParts = [...expectedSourceParts].filter((p) => !foundSourceParts.has(p));
if (missingSourceParts.length) {
  throw new Error(`atlas source parts missing from raw GLB (${missingSourceParts.length}): ${missingSourceParts.slice(0, 8).join(', ')}`);
}
if (nodes.length !== expectedSourceParts.size) {
  throw new Error(`atlas source parts count mismatch: found ${nodes.length}, expected ${expectedSourceParts.size}`);
}
if (missingUv.length) throw new Error(`atlas source parts missing LSCM UV0 (${missingUv.length}): ${missingUv.slice(0, 8).join(', ')}`);
if (items.length !== expectedSourceParts.size) throw new Error(`no atlas source parts found (expected ${expectedSourceParts.size})`);

// Shadow decal quads are generated by the assembler (not Sculta source parts), but still own a
// disjoint UV rect in the shared atlas. Match production neutral's decal face weight (0.24).
const decalNames = ['shadow_floor', 'shadow_wall'];
for (const name of decalNames) {
  const node = spec.nodes[name];
  const b = node?.boundsLocal;
  if (!b) throw new Error(`spec missing decal bounds: ${name}`);
  const area = (b.max[0] - b.min[0]) * (b.max[1] - b.min[1]) + (b.max[0] - b.min[0]) * (b.max[2] - b.min[2]) +
    (b.max[1] - b.min[1]) * (b.max[2] - b.min[2]);
  // Only one plane is non-zero for each decal quad; use its real surface area.
  const dx = b.max[0] - b.min[0], dy = b.max[1] - b.min[1], dz = b.max[2] - b.min[2];
  const planeArea = [dx * dy, dx * dz, dy * dz].sort((a, b2) => b2 - a)[0]!;
  void area;
  const weight = 0.24;
  items.push({ name, target: name, areaM2: +planeArea.toFixed(8), weight, weightedArea: +(planeArea * weight).toFixed(8) });
}

const layout = packAtlas(items, SIZE, SIZE, MARGIN);
// Rects are disjoint by construction (row shelf pack); guard explicitly so a future change fails loudly.
const rects = layout.rects;
for (let i = 0; i < rects.length; i++) {
  const a = rects[i]!;
  if (a.x < 0 || a.y < 0 || a.x + a.w > SIZE || a.y + a.h > SIZE) throw new Error(`rect out of bounds: ${a.name}`);
  for (let j = i + 1; j < rects.length; j++) {
    const b = rects[j]!;
    const overlap = a.x < b.x + b.w && b.x < a.x + a.w && a.y < b.y + b.h && b.y < a.y + a.h;
    if (overlap) throw new Error(`atlas rect overlap: ${a.name} / ${b.name}`);
  }
}
const rectByName = new Map(rects.map((r) => [r.name, r]));
// Rect boundaries already include the global shelf margin; use the whole rect so tiny parts fit.
let mappedTris = 0;
let mappedVerts = 0;
let degenerate = 0;
let outOfRange = 0;
let minU = Infinity, maxU = -Infinity, minV = Infinity, maxV = -Infinity;
const density: { name: string; target: string; weight: number; pxPerSqrtWeightedArea: number }[] = [];

for (const n of nodes) {
  const name = n.getName();
  const rect = rectByName.get(name);
  if (!rect) throw new Error(`no atlas rect for ${name}`);
  const mesh = n.getMesh()!;
  // Per-part normalization: Sculta's per-part LSCM output lives in its own [0,1]^2 chart pack.
  let uMin = Infinity, uMax = -Infinity, vMin = Infinity, vMax = -Infinity;
  for (const prim of mesh.listPrimitives()) {
    const ua = prim.getAttribute('TEXCOORD_0');
    if (!ua) continue;
    const arr = ua.getArray()!;
    const el = ua.getElementSize();
    for (let i = 0; i < arr.length; i += el) {
      const u = arr[i]!, v = arr[i + 1]!;
      if (!Number.isFinite(u) || !Number.isFinite(v)) throw new Error(`non-finite UV in ${name}`);
      uMin = Math.min(uMin, u); uMax = Math.max(uMax, u);
      vMin = Math.min(vMin, v); vMax = Math.max(vMax, v);
    }
  }
  const du = uMax - uMin, dv = vMax - vMin;
  if (!(du > 0) || !(dv > 0)) throw new Error(`degenerate UV bounds in ${name}: ${du}, ${dv}`);
  const x0 = rect.x, y0 = rect.y;
  const w = rect.w, h = rect.h;
  // Uniform scale preserves the LSCM chart's aspect (non-overlap/conformality) inside the weighted rect.
  const s = Math.min(w / du, h / dv);
  const ox = x0 + (w - du * s) / 2, oy = y0 + (h - dv * s) / 2;
  for (const prim of mesh.listPrimitives()) {
    const ua = prim.getAttribute('TEXCOORD_0')!;
    const arr = ua.getArray()!;
    const el = ua.getElementSize();
    const next = new Float32Array(arr.length);
    for (let i = 0; i < arr.length; i += el) {
      const u = (arr[i]! - uMin) * s + ox;
      const v = (arr[i + 1]! - vMin) * s + oy;
      next[i] = u / SIZE;
      next[i + 1] = v / SIZE;
      minU = Math.min(minU, next[i]!); maxU = Math.max(maxU, next[i]!);
      minV = Math.min(minV, next[i + 1]!); maxV = Math.max(maxV, next[i + 1]!);
      if (next[i]! < 0 || next[i]! > 1 || next[i + 1]! < 0 || next[i + 1]! > 1) outOfRange++;
    }
    ua.setArray(next);
    mappedVerts += ua.getCount();
    const ia = prim.getIndices();
    const idx = ia ? ia.getArray()! : null;
    const count = idx ? idx.length : ua.getCount();
    mappedTris += count / 3;
    for (let t = 0; t + 2 < count; t += 3) {
      const i0 = idx ? idx[t]! : t, i1 = idx ? idx[t + 1]! : t + 1, i2 = idx ? idx[t + 2]! : t + 2;
      const area = 0.5 * Math.abs(
        (next[i1 * el]! - next[i0 * el]!) * (next[i2 * el + 1]! - next[i0 * el + 1]!) -
        (next[i2 * el]! - next[i0 * el]!) * (next[i1 * el + 1]! - next[i0 * el + 1]!),
      );
      if (area < 1e-12) degenerate++;
    }
  }
  density.push({
    name, target: rect.target, weight: rect.weight,
    pxPerSqrtWeightedArea: +Math.sqrt((rect.w * rect.h) / Math.max(rect.weightedArea, 1e-12)).toFixed(3),
  });
}

mkdirSync(dirname(outGlb), { recursive: true });
await io.write(outGlb, doc);
const fileBytes = readFileSync(outGlb).byteLength;
const report = {
  version: 1,
  method: 'Sculta per-part LSCM unwrap + weighted shelf atlas pack (area x build.py uvw weight)',
  status: 'experimental non-final UV0 atlas; LSCM per part, no cross-part seam welding or texel-density relaxation',
  raw: rawPath,
  spec: specPath,
  outGlb,
  glbBytes: fileBytes,
  atlas: {
    width: SIZE, height: SIZE, marginPx: MARGIN,
    coverage: layout.coverage,
    scalePxPerSqrtM2: layout.scalePxPerSqrtM2,
    partCount: nodes.length,
    decalCount: decalNames.length,
    totalAreaM2: +items.reduce((s, it) => s + it.areaM2, 0).toFixed(6),
    totalWeightedArea: +items.reduce((s, it) => s + it.weightedArea, 0).toFixed(6),
    nonOverlappingRectPairs: true,
  },
  geometry: {
    mappedParts: nodes.length,
    expectedMappedParts: expectedSourceParts.size,
    missingSourceParts,
    mappedTris, mappedVerts, degenerateUvTriangles: degenerate, outOfRangeCorners: outOfRange,
    uvBounds: [+minU.toFixed(6), +minV.toFixed(6), +maxU.toFixed(6), +maxV.toFixed(6)],
  },
  densityRange: {
    min: Math.min(...density.map((d) => d.pxPerSqrtWeightedArea)),
    max: Math.max(...density.map((d) => d.pxPerSqrtWeightedArea)),
  },
  decals: Object.fromEntries(rects.filter((r) => decalNames.includes(r.name)).map((r) => [r.name, {
    rectPx: [r.x, r.y, r.w, r.h],
    rectUv: [+(r.x / SIZE).toFixed(6), +(r.y / SIZE).toFixed(6), +(r.w / SIZE).toFixed(6), +(r.h / SIZE).toFixed(6)],
    weight: r.weight,
  }])),
  parts: rects.map((r) => ({
    name: r.name, target: r.target, weight: r.weight,
    areaM2: r.areaM2, weightedArea: r.weightedArea,
    rectPx: [r.x, r.y, r.w, r.h],
    rectUv: [+(r.x / SIZE).toFixed(6), +(r.y / SIZE).toFixed(6), +(r.w / SIZE).toFixed(6), +(r.h / SIZE).toFixed(6)],
    pxPerSqrtWeightedArea: density.find((d) => d.name === r.name)?.pxPerSqrtWeightedArea ??
      +Math.sqrt((r.w * r.h) / Math.max(r.weightedArea, 1e-12)).toFixed(3),
  })),
  checks: {
    allAtlasPartsUnwrapped: missingUv.length === 0 && missingSourceParts.length === 0 && nodes.length === expectedSourceParts.size,
    rectsDisjoint: true,
    uvFiniteInRange: outOfRange === 0 && Number.isFinite(minU),
    nonEmptyCoverage: layout.coverage > 0.05 && layout.coverage < 0.95,
  },
};
mkdirSync(dirname(reportPath), { recursive: true });
writeFileSync(reportPath, JSON.stringify(report, null, 2) + '\n');
console.log(JSON.stringify({
  out: outGlb, bytes: fileBytes, parts: items.length, tris: mappedTris,
  coverage: layout.coverage, uvBounds: report.geometry.uvBounds,
  degenerate, outOfRange, checks: report.checks,
}, null, 1));
if (Object.values(report.checks).some((v) => !v)) process.exit(1);
