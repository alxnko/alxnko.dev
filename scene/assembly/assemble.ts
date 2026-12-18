// Proof scene assembler for the Sculta assembly experiment.
// bun scene/assembly/assemble.ts --sculta <proto.glb> --spec scene/assembly/desk.spec.json --out-dir <dir>
//
// Builds a Blender-export-shaped raw GLB from Sculta geometry + the versioned scene
// spec (contract node hierarchy/TRS, cameras, 8 role materials, runtime screen/glow
// UV geometry, proxy geometry for uncovered runtime nodes), then runs the existing
// scene/optimize.ts on it and writes a hashed runtime GLB + manifest + report.
import { createHash } from 'node:crypto';
import { copyFileSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import { tmpdir } from 'node:os';
import { basename, join, resolve } from 'node:path';
import { Document, NodeIO, type Material, type Node as GNode, type Primitive } from '@gltf-transform/core';
import { ALL_EXTENSIONS } from '@gltf-transform/extensions';
import { dequantize } from '@gltf-transform/functions';
import { MeshoptDecoder } from 'meshoptimizer';
import { Matrix3, Matrix4, Vector3 } from 'three';
import { worldMatrices, type Spec, type SpecNode } from './lib';

function arg(name: string): string | undefined {
  const i = process.argv.indexOf(`--${name}`);
  return i >= 0 ? process.argv[i + 1] : undefined;
}
const scultaPath = arg('sculta');
const specPath = arg('spec');
const outDir = arg('out-dir');
if (!scultaPath || !specPath || !outDir) {
  throw new Error('usage: assemble.ts --sculta proto.glb --spec desk.spec.json --out-dir dir');
}

const spec = JSON.parse(readFileSync(specPath, 'utf8')) as Spec;
if (spec.specVersion !== 1) throw new Error(`unsupported specVersion ${spec.specVersion}`);
// Production LED bevels: led_kbd 0.4 mm, led_paddle / led_srv_* 0.5 mm (scene/build.py).
const LED_BEVEL: Record<string, number> = { led_kbd: 0.0004, led_paddle: 0.0005 };
const ledBevel = (target: string) => LED_BEVEL[target] ?? 0.0005;
const outAbs = resolve(outDir);
const repoRoot = resolve(import.meta.dir, '..', '..');

await MeshoptDecoder.ready;
const io = new NodeIO().registerExtensions(ALL_EXTENSIONS).registerDependencies({ 'meshopt.decoder': MeshoptDecoder });

// ---------- read Sculta geometry ----------
const src = await io.read(scultaPath);
if (src.getRoot().listExtensionsUsed().some((e) => e.extensionName === 'KHR_mesh_quantization')) {
  await src.transform(dequantize());
}
const srcRoot = src.getRoot();
const srcByName = new Map(srcRoot.listNodes().map((n) => [n.getName(), n]));
const srcParent = new Map<GNode, GNode>();
for (const n of srcRoot.listNodes()) for (const c of n.listChildren()) srcParent.set(c, n);
const srcWorld = (n: GNode): Matrix4 => {
  const m = new Matrix4().fromArray(n.getMatrix());
  const parent = srcParent.get(n);
  return parent ? m.premultiply(srcWorld(parent)) : m;
};

// ---------- build raw contract document ----------
const doc = new Document();
const root = doc.getRoot();
const buffer = doc.createBuffer();
const scene = doc.createScene('Scene');

const mats = new Map<string, Material>();
for (const [name, m] of Object.entries(spec.materials)) {
  const mat = doc.createMaterial(name).setBaseColorFactor([1, 1, 1, 1]).setMetallicFactor(0).setRoughnessFactor(1);
  if (m.alphaMode === 'BLEND') mat.setAlphaMode('BLEND');
  mats.set(name, mat);
}

const nodes = new Map<string, GNode>();
for (const name of Object.keys(spec.nodes)) nodes.set(name, doc.createNode(name));
for (const [name, ns] of Object.entries(spec.nodes)) {
  const n = nodes.get(name)!;
  if (ns.extras) {
    // Work-spec-only experiment annotation (decal atlas rect) must not leak into runtime extras.
    const extras = { ...ns.extras };
    delete (extras as any).atlas_uv_rect;
    if (Object.keys(extras).length) n.setExtras(extras);
  }
  if (ns.translation) n.setTranslation(ns.translation);
  if (ns.rotation) n.setRotation(ns.rotation);
  if (ns.scale) n.setScale(ns.scale);
  if (ns.kind === 'camera') {
    const cname = ns.camera ?? name;
    const cd = spec.cameras[cname] as any;
    const p = cd?.perspective ?? {};
    const cam = doc
      .createCamera(cname)
      .setType('perspective')
      .setYFov(p.yfov ?? 0.6)
      .setZNear(p.znear ?? 0.02)
      .setZFar(p.zfar ?? 30)
      .setAspectRatio(p.aspectRatio ?? 1.6);
    n.setCamera(cam);
  }
  if (ns.parent) nodes.get(ns.parent)!.addChild(n);
  else scene.addChild(n);
}

function accessor(arr: ArrayLike<number>, type: 'SCALAR' | 'VEC2' | 'VEC3', asInt = false) {
  return doc
    .createAccessor()
    .setType(type)
    .setArray(asInt ? new Uint32Array(arr) : new Float32Array(arr))
    .setBuffer(buffer);
}

type Built = { attrs: string[]; kind: 'source' | 'generated' | 'proxy'; verts: number; tris: number };
const built: Record<string, Built> = {};

function makePrimitive(target: string, attrs: Record<string, { arr: number[]; type: 'SCALAR' | 'VEC2' | 'VEC3' }>, indices: number[], matName: string): Primitive {
  const prim = doc.createPrimitive();
  for (const [sem, a] of Object.entries(attrs)) prim.setAttribute(sem, accessor(a.arr, a.type));
  prim.setIndices(accessor(indices, 'SCALAR', true));
  prim.setMaterial(mats.get(matName) ?? mats.get('baked')!);
  return prim;
}

function boxGeometry(min: [number, number, number], max: [number, number, number]) {
  const [x0, y0, z0] = min;
  const [x1, y1, z1] = max;
  const pos = [
    x0, y0, z0, x1, y0, z0, x1, y1, z0, x0, y1, z0,
    x0, y0, z1, x1, y0, z1, x1, y1, z1, x0, y1, z1,
  ];
  const idx = [
    4, 5, 6, 4, 6, 7, // +Z
    1, 0, 3, 1, 3, 2, // -Z
    0, 4, 7, 0, 7, 3, // -X
    5, 1, 2, 5, 2, 6, // +X
    7, 6, 2, 7, 2, 3, // +Y
    0, 1, 5, 0, 5, 4, // -Y
  ];
  return { pos, idx };
}

// Chamfered box: 24 verts / 44 tris, matching Blender's box bevel (1 segment) used for the
// production LEDs. Three verts per corner sit on the three adjacent face planes.
export function beveledBoxGeometry(min: [number, number, number], max: [number, number, number], r: number) {
  const ctr = [0, 1, 2].map((k) => (min[k] + max[k]) / 2);
  const lo = [...min];
  const hi = [...max];
  const pos: number[] = [];
  const vid = (sx: number, sy: number, sz: number, face: number) => {
    const cIdx = (sx > 0 ? 1 : 0) * 4 + (sy > 0 ? 1 : 0) * 2 + (sz > 0 ? 1 : 0);
    return cIdx * 3 + face;
  };
  for (const sx of [-1, 1]) for (const sy of [-1, 1]) for (const sz of [-1, 1]) {
    // face 0 = X-face vertex, 1 = Y-face, 2 = Z-face
    pos.push(sx > 0 ? hi[0] : lo[0], sy > 0 ? hi[1] - r : lo[1] + r, sz > 0 ? hi[2] - r : lo[2] + r);
    pos.push(sx > 0 ? hi[0] - r : lo[0] + r, sy > 0 ? hi[1] : lo[1], sz > 0 ? hi[2] - r : lo[2] + r);
    pos.push(sx > 0 ? hi[0] - r : lo[0] + r, sy > 0 ? hi[1] - r : lo[1] + r, sz > 0 ? hi[2] : lo[2]);
  }
  const idx: number[] = [];
  const tri = (a: number, b: number, c: number) => {
    const p = (i: number) => [pos[i * 3], pos[i * 3 + 1], pos[i * 3 + 2]];
    const [pa, pb, pc] = [p(a), p(b), p(c)];
    const u = [0, 1, 2].map((k) => pb[k] - pa[k]);
    const v = [0, 1, 2].map((k) => pc[k] - pa[k]);
    const nrm = [u[1] * v[2] - u[2] * v[1], u[2] * v[0] - u[0] * v[2], u[0] * v[1] - u[1] * v[0]];
    const cen = [0, 1, 2].map((k) => (pa[k] + pb[k] + pc[k]) / 3 - ctr[k]);
    if (nrm[0] * cen[0] + nrm[1] * cen[1] + nrm[2] * cen[2] < 0) idx.push(a, c, b);
    else idx.push(a, b, c);
  };
  const quad = (a: number, b: number, c: number, d: number) => { tri(a, b, c); tri(a, c, d); };
  // 6 inset face quads
  for (const s of [-1, 1]) {
    const s3 = s as -1 | 1;
    quad(vid(s3, -1, -1, 0), vid(s3, 1, -1, 0), vid(s3, 1, 1, 0), vid(s3, -1, 1, 0)); // X faces
    quad(vid(-1, s3, -1, 1), vid(-1, s3, 1, 1), vid(1, s3, 1, 1), vid(1, s3, -1, 1)); // Y faces
    quad(vid(-1, -1, s3, 2), vid(1, -1, s3, 2), vid(1, 1, s3, 2), vid(-1, 1, s3, 2)); // Z faces
  }
  // 12 edge bevel quads
  for (const a of [-1, 1]) for (const b of [-1, 1]) {
    quad(vid(-1, a, b, 1), vid(1, a, b, 1), vid(1, a, b, 2), vid(-1, a, b, 2)); // edges along X
    quad(vid(a, -1, b, 0), vid(a, 1, b, 0), vid(a, 1, b, 2), vid(a, -1, b, 2)); // edges along Y
    quad(vid(a, b, -1, 0), vid(a, b, 1, 0), vid(a, b, 1, 1), vid(a, b, -1, 1)); // edges along Z
  }
  // 8 corner triangles
  for (const sx of [-1, 1]) for (const sy of [-1, 1]) for (const sz of [-1, 1]) {
    tri(vid(sx, sy, sz, 0), vid(sx, sy, sz, 1), vid(sx, sy, sz, 2));
  }
  return { pos, idx };
}

const targetWorld = worldMatrices(spec);

for (const [target, ns] of Object.entries(spec.nodes)) {
  if (ns.kind !== 'mesh') continue;
  const gnode = nodes.get(target)!;
  const parts = spec.assembly.sourceMap[target];

  if (parts) {
    // Merge Sculta world geometry of the mapped source parts into the contract node's local frame.
    const invTarget = targetWorld.get(target)!.clone().invert();
    const pos: number[] = [];
    const norm: number[] = [];
    const uv: number[] = [];
    const idx: number[] = [];
    let hasNormal = true;
    let hasUv = true;
    let count = 0;
    let any = false;
    for (const part of parts) {
      const sn = srcByName.get(part);
      const mesh = sn?.getMesh();
      if (!sn || !mesh) continue;
      const m = invTarget.clone().multiply(srcWorld(sn));
      const nm = new Matrix3().getNormalMatrix(m);
      for (const prim of mesh.listPrimitives()) {
        const pa = prim.getAttribute('POSITION');
        if (!pa) continue;
        any = true;
        const parr = pa.getArray()!;
        const pelem = pa.getElementSize();
        const na = prim.getAttribute('NORMAL');
        if (!na) hasNormal = false;
        const ua = prim.getAttribute('TEXCOORD_0');
        if (!ua) hasUv = false;
        const va = new Vector3();
        const vn = new Vector3();
        for (let i = 0; i < parr.length; i += pelem) {
          va.set(parr[i], parr[i + 1], parr[i + 2]).applyMatrix4(m);
          pos.push(va.x, va.y, va.z);
          if (na) {
            const n = na.getArray()!;
            vn.set(n[i], n[i + 1], n[i + 2]).applyMatrix3(nm).normalize();
            norm.push(vn.x, vn.y, vn.z);
          }
          if (ua) {
            const u = ua.getArray()!;
            const uelem = ua.getElementSize();
            const j = (i / pelem) * uelem;
            uv.push(u[j], u[j + 1]);
          }
        }
        const ia = prim.getIndices();
        const vcount = pa.getCount();
        if (ia) for (const x of ia.getArray()!) idx.push(count + x);
        else for (let i = 0; i < vcount; i++) idx.push(count + i);
        count += vcount;
      }
    }
    if (!any) continue;
    const attrs: Record<string, { arr: number[]; type: 'SCALAR' | 'VEC2' | 'VEC3' }> = {
      POSITION: { arr: pos, type: 'VEC3' },
    };
    if (hasNormal) attrs.NORMAL = { arr: norm, type: 'VEC3' };
    if (hasUv) attrs.TEXCOORD_0 = { arr: uv, type: 'VEC2' };
    const prim = makePrimitive(target, attrs, idx, ns.material!);
    gnode.setMesh(doc.createMesh(target).addPrimitive(prim));
    built[target] = { attrs: Object.keys(attrs), kind: 'source', verts: count, tris: idx.length / 3 };
    continue;
  }

  const gen = spec.runtimeGenerators[target] as any;
  if (!gen) continue;
  const uvMap = gen.uvMapping as string | undefined;
  const wantNormal = !!ns.attributes?.includes('NORMAL');
  const b = ns.boundsLocal!;
  let pos: number[] = [];
  let norm: number[] = [];
  let uv: number[] = [];
  let idx: number[] = [];
  let attrs: Record<string, { arr: number[]; type: 'SCALAR' | 'VEC2' | 'VEC3' }> = {};

  if (gen.shape === 'curvedStrip') {
    const sm = (spec.textures.screens as any).monitor;
    const w: number = sm.w;
    const h: number = sm.h;
    const r: number = sm.radiusMesh;
    const arc: number = sm.arcRad;
    const c: number[] = sm.curvatureCenterLocal;
    const segs: number = gen.segments ?? 48;
    for (let i = 0; i <= segs; i++) {
      const theta = -arc / 2 + (arc * i) / segs;
      const x = r * Math.sin(theta);
      const z = c[2] - r * Math.cos(theta);
      // bottom (v=1), top (v=0): standard glTF screen UVs
      pos.push(x, -h / 2, z, x, h / 2, z);
      norm.push(-Math.sin(theta), 0, Math.cos(theta), -Math.sin(theta), 0, Math.cos(theta));
      uv.push(i / segs, 1, i / segs, 0);
    }
    for (let i = 0; i < segs; i++) {
      const bi = 2 * i, ti = 2 * i + 1, bj = 2 * (i + 1), tj = 2 * (i + 1) + 1;
      idx.push(bi, bj, tj, bi, tj, ti);
    }
    attrs = { POSITION: { arr: pos, type: 'VEC3' } };
    if (wantNormal) attrs.NORMAL = { arr: norm, type: 'VEC3' };
    attrs.TEXCOORD_0 = { arr: uv, type: 'VEC2' };
  } else if (gen.shape === 'quad') {
    if (gen.from === 'screenLaptop') {
      const c = (spec.textures.screens as any).laptop.cornersLocal;
      pos = [...c.bl, ...c.br, ...c.tr, ...c.tl];
      uv = [0, 1, 1, 1, 1, 0, 0, 0];
      norm = [0, 0, 1, 0, 0, 1, 0, 0, 1, 0, 0, 1];
      idx = [0, 1, 2, 0, 2, 3];
    } else if (gen.plane === 'XY') {
      const z = (b.min[2] + b.max[2]) / 2;
      pos = [b.min[0], b.min[1], z, b.max[0], b.min[1], z, b.max[0], b.max[1], z, b.min[0], b.max[1], z];
      uv = uvMap === 'screen' ? [0, 1, 1, 1, 1, 0, 0, 0] : [0, 0, 1, 0, 1, 1, 0, 1];
      norm = [0, 0, 1, 0, 0, 1, 0, 0, 1, 0, 0, 1];
      idx = [0, 1, 2, 0, 2, 3];
    } else if (gen.plane === 'YZ') {
      const x = (b.min[0] + b.max[0]) / 2;
      // sky UV: (0,0) is bottom-left as seen from the room (v up)
      pos = [x, b.min[1], b.max[2], x, b.min[1], b.min[2], x, b.max[1], b.min[2], x, b.max[1], b.max[2]];
      uv = [0, 0, 1, 0, 1, 1, 0, 1];
      norm = [1, 0, 0, 1, 0, 0, 1, 0, 0, 1, 0, 0];
      idx = [0, 1, 2, 0, 2, 3];
    } else {
      // XZ horizontal quad, +Y facing
      const y = (b.min[1] + b.max[1]) / 2;
      pos = [b.min[0], y, b.max[2], b.max[0], y, b.max[2], b.max[0], y, b.min[2], b.min[0], y, b.min[2]];
      uv = [0, 0, 1, 0, 1, 1, 0, 1];
      norm = [0, 1, 0, 0, 1, 0, 0, 1, 0, 0, 1, 0];
      idx = [0, 1, 2, 0, 2, 3];
    }
    // Optional experiment atlas rect for generated atlas quads (shadow decals). The rect lives in
    // the work spec copy only; production spec has no atlas_uv_rect extras.
    const atlasRect = ns.extras?.atlas_uv_rect as { u?: number; v?: number; w?: number; h?: number } | undefined;
    if (uvMap === 'none' && atlasRect && atlasRect.u !== undefined && atlasRect.v !== undefined) {
      const mapped: number[] = [];
      for (let i = 0; i < uv.length; i += 2) {
        mapped.push(atlasRect.u + uv[i]! * (atlasRect.w ?? 0), atlasRect.v + uv[i + 1]! * (atlasRect.h ?? 0));
      }
      uv = mapped;
      attrs = { POSITION: { arr: pos, type: 'VEC3' } };
      if (wantNormal) attrs.NORMAL = { arr: norm, type: 'VEC3' };
      attrs.TEXCOORD_0 = { arr: uv, type: 'VEC2' };
    } else {
      attrs = { POSITION: { arr: pos, type: 'VEC3' } };
      if (wantNormal) attrs.NORMAL = { arr: norm, type: 'VEC3' };
      if (uvMap && uvMap !== 'none') attrs.TEXCOORD_0 = { arr: uv, type: 'VEC2' };
    }
  } else if (gen.shape === 'tiles') {
    const tiles: number[][] = gen.tiles ?? [];
    for (const [x0, z0, x1, z1] of tiles) {
      const base = pos.length / 3;
      pos.push(x0, 0, z0, x0, 0, z1, x1, 0, z1, x1, 0, z0);
      if (wantNormal) norm.push(0, 1, 0, 0, 1, 0, 0, 1, 0, 0, 1, 0);
      uv.push(0, 0, 0, 1, 1, 1, 1, 0);
      idx.push(base, base + 1, base + 2, base, base + 2, base + 3);
    }
    attrs = { POSITION: { arr: pos, type: 'VEC3' } };
    if (wantNormal) attrs.NORMAL = { arr: norm, type: 'VEC3' };
    if (uvMap && uvMap !== 'none') attrs.TEXCOORD_0 = { arr: uv, type: 'VEC2' };
  } else if (gen.shape === 'box') {
    const bevel = target.startsWith('led_') ? ledBevel(target) : 0;
    const g = bevel > 0 ? beveledBoxGeometry(b.min, b.max, bevel) : boxGeometry(b.min, b.max);
    pos = g.pos;
    idx = g.idx;
    attrs = { POSITION: { arr: pos, type: 'VEC3' } };
  } else {
    throw new Error(`unknown generator shape ${gen.shape} for ${target}`);
  }

  const prim = makePrimitive(target, attrs, idx, ns.material!);
  gnode.setMesh(doc.createMesh(target).addPrimitive(prim));
  built[target] = {
    attrs: Object.keys(attrs),
    kind: gen.proxy ? 'proxy' : 'generated',
    verts: pos.length / 3,
    tris: idx.length / 3,
  };
}

// ---------- write raw, run existing optimize.ts ----------
const work = mkdtempSync(join(tmpdir(), 'sculta-assembly-'));
const rawPath = join(work, 'assembled-raw.glb');
const optPath = join(work, 'assembled-opt.glb');
const checkPath = join(work, 'assembled-check.glb');
await new NodeIO().write(rawPath, doc);
const rawOutArg = process.argv.indexOf('--raw-out');
if (rawOutArg >= 0 && process.argv[rawOutArg + 1]) {
  mkdirSync(resolve(outDir), { recursive: true });
  copyFileSync(rawPath, resolve(process.argv[rawOutArg + 1]!));
}

const opt = spawnSync(process.execPath, ['scene/optimize.ts', rawPath, optPath, checkPath], {
  cwd: repoRoot,
  encoding: 'utf8',
});
if (opt.status !== 0) {
  console.error(opt.stdout, opt.stderr);
  throw new Error(`scene/optimize.ts failed (${opt.status})`);
}
const stats = JSON.parse(readFileSync(join(work, 'glb-stats.json'), 'utf8'));
const finalBytes = readFileSync(optPath);
const hash = createHash('sha256').update(finalBytes).digest('hex').slice(0, 8);
const glbName = `desk.${hash}.glb`;
mkdirSync(outAbs, { recursive: true });
const finalGlb = join(outAbs, glbName);
copyFileSync(optPath, finalGlb);
const rawBytes = readFileSync(rawPath).byteLength;

// ---------- manifest + report ----------
const manifest = structuredClone(spec.manifest);
manifest.version = hash;
manifest.files.glb = glbName;
const statsBytes: Record<string, number> = {};
for (const [k, v] of Object.entries(spec.manifest.stats?.bytes ?? {})) {
  if (!/^desk\..*\.glb$/.test(k)) statsBytes[k] = v as number;
}
statsBytes[glbName] = finalBytes.byteLength;
manifest.stats = {
  ...(spec.manifest.stats ?? {}),
  tris: stats.tris,
  verts: stats.verts,
  bytes: statsBytes,
  ...(stats.uv ? { uv: stats.uv } : {}),
};
writeFileSync(join(outAbs, 'manifest.json'), JSON.stringify(manifest, null, 2) + '\n');

const srcParts = new Set<string>();
for (const n of srcRoot.listNodes()) if (n.getMesh()) srcParts.add(n.getName());
const mappedParts = new Set(Object.values(spec.assembly.sourceMap).flat());
const ignored = new Set(spec.assembly.ignoredSourceParts);
const sourceParts = {
  mapped: [...srcParts].filter((p) => mappedParts.has(p)),
  ignored: [...srcParts].filter((p) => ignored.has(p)),
  unmappedInInput: [...srcParts].filter((p) => !mappedParts.has(p) && !ignored.has(p)),
  missingFromInput: [...mappedParts].filter((p) => !srcParts.has(p)),
};

const atlasNodes = Object.entries(spec.nodes).filter(([, n]) => n.kind === 'mesh' && n.uv === 'atlas').map(([n]) => n);
const missingAtlasUV = atlasNodes.filter((n) => !built[n]?.attrs.includes('TEXCOORD_0'));
const runtimeUV = Object.entries(spec.nodes)
  .filter(([, n]) => n.kind === 'mesh' && (n.uv === 'screen' || n.uv === 'sky' || n.uv === 'flat'))
  .map(([n]) => n);
const missingRuntimeUV = runtimeUV.filter((n) => !built[n]?.attrs.includes('TEXCOORD_0'));

const report = {
  specVersion: spec.specVersion,
  sculta: basename(scultaPath),
  output: {
    glb: glbName,
    bytes: finalBytes.byteLength,
    rawBytes,
    rawVerts: Object.values(built).reduce((n, b) => n + b.verts, 0),
    rawTris: Object.values(built).reduce((n, b) => n + b.tris, 0),
    hash,
    manifest: 'manifest.json',
  },
  stats: { tris: stats.tris, verts: stats.verts, meshes: stats.meshes },
  contract: {
    nodes: Object.keys(spec.nodes).length,
    meshNodes: Object.values(spec.nodes).filter((n) => n.kind === 'mesh').length,
    cameras: Object.keys(spec.cameras),
    materials: Object.keys(spec.materials),
  },
  sourceParts,
  geometry: {
    mappedFromSculta: Object.keys(built).filter((n) => built[n].kind === 'source'),
    generated: Object.keys(built).filter((n) => built[n].kind === 'generated'),
    proxies: Object.keys(built).filter((n) => built[n].kind === 'proxy'),
    missingMesh: Object.entries(spec.nodes)
      .filter(([, n]) => n.kind === 'mesh')
      .map(([n]) => n)
      .filter((n) => !built[n]),
    runtimeUV: Object.fromEntries(runtimeUV.map((n) => [n, built[n]?.attrs.includes('TEXCOORD_0') ?? false])),
    missingRuntimeUV,
    missingAtlasUV,
  },
  coverageNotes: spec.assembly.coverageNotes ?? {},
};
writeFileSync(join(outAbs, 'assembly-report.json'), JSON.stringify(report, null, 2) + '\n');

rmSync(work, { recursive: true, force: true });
console.log(JSON.stringify({
  outDir: outAbs,
  glb: glbName,
  bytes: finalBytes.byteLength,
  rawBytes,
  tris: stats.tris,
  verts: stats.verts,
  mapped: report.geometry.mappedFromSculta.length,
  generated: report.geometry.generated.length,
  proxies: report.geometry.proxies.length,
  missingMesh: report.geometry.missingMesh.length,
  missingAtlasUV: missingAtlasUV.length,
}, null, 1));
