// Shared helpers for the Lightbaker integration experiment: .lbscene/.lbake reading, PFM I/O,
// atlas sampling, rasterisation of companion passes, and deterministic metrics.
import { createHash } from 'node:crypto';
import { readFileSync, writeFileSync, mkdirSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { pathToFileURL } from 'node:url';
import { zstdDecompressSync } from 'node:zlib';

export type Vec3 = [number, number, number];
export type Rgb = [number, number, number];

export const LB_SRC = process.env.LIGHTBAKER_SRC ?? '';
export const LB_BIN = process.env.LIGHTBAKER_BIN ?? (LB_SRC ? join(LB_SRC, 'target/release/lightbaker') : '');

export function requireLightbakerSrc() {
  if (!LB_SRC) throw new Error('LIGHTBAKER_SRC is required (path to the pinned Lightbaker checkout)');
  return LB_SRC;
}

export function requireLightbakerBin() {
  if (!LB_BIN) throw new Error('LIGHTBAKER_BIN or LIGHTBAKER_SRC is required (path to the Lightbaker binary)');
  return LB_BIN;
}

export async function loadLightbaker() {
  const src = requireLightbakerSrc();
  const mod = await import(pathToFileURL(join(src, 'js/src/index.ts')).href);
  return mod as any;
}

export function sha256File(path: string) {
  return createHash('sha256').update(readFileSync(path)).digest('hex');
}

export function readLbscene(path: string) {
  const b = readFileSync(path);
  if (b.toString('latin1', 0, 4) !== 'LBSC') throw new Error(`not a lightbaker scene: ${path}`);
  const len = b.readUInt32LE(8);
  const header = JSON.parse(b.toString('utf8', 12, 12 + len));
  let at = (12 + len + 3) & ~3;
  const positions: Float32Array[] = [];
  for (const m of header.meshes) {
    const n = m.triangles * 9 * 4;
    const copy = new Uint8Array(b.buffer, b.byteOffset + at, n).slice();
    positions.push(new Float32Array(copy.buffer));
    at = (at + n + 3) & ~3;
  }
  return { header, positions, bytes: b.byteLength, sha256: createHash('sha256').update(b).digest('hex') };
}

export interface DecodedBake {
  header: any;
  revision: number;
  width: number;
  height: number;
  indirectWidth: number;
  indirectHeight: number;
  /** BC5 decoded pairs: [sdf, ao] per atlas texel (0..255), row-major y=0 top */
  bc: Uint8Array;
  /** RGB9E5 decoded linear irradiance, row-major, 3 floats per indirect texel */
  indirect: Float32Array;
  charts: Float32Array;
  triangleCharts: Uint32Array;
  validity: Uint8Array;
  skyVisibility: Uint8Array | null;
  bytes: number;
  sha256: string;
}

export async function decodeBake(path: string): Promise<DecodedBake> {
  const lb = await loadLightbaker();
  const raw = readFileSync(path);
  const buf = raw.buffer.slice(raw.byteOffset, raw.byteOffset + raw.byteLength);
  const bake = await lb.readBake(buf);
  if (!bake) throw new Error(`not a lightbaker bake: ${path}`);
  const direct = lb.readKtx2(bake.direct, (b: Uint8Array) => zstdDecompressSync(b) as Uint8Array);
  const indirect = lb.readKtx2(bake.indirect, (b: Uint8Array) => zstdDecompressSync(b) as Uint8Array);
  const bc: Uint8Array = lb.decodeBC5(direct.data, direct.width, direct.height);
  const words = new DataView(indirect.data.buffer, indirect.data.byteOffset, indirect.data.length);
  const gi = new Float32Array(indirect.width * indirect.height * 3);
  for (let i = 0; i < indirect.width * indirect.height; i++) {
    const c = lb.rgb9e5(words.getUint32(i * 4, true));
    gi[i * 3] = c[0]; gi[i * 3 + 1] = c[1]; gi[i * 3 + 2] = c[2];
  }
  return {
    header: bake.header,
    revision: bake.header.revision ?? 0,
    width: direct.width,
    height: direct.height,
    indirectWidth: indirect.width,
    indirectHeight: indirect.height,
    bc,
    indirect: gi,
    charts: bake.charts,
    triangleCharts: bake.triangleCharts,
    validity: bake.validity ?? new Uint8Array(direct.width * direct.height),
    skyVisibility: bake.skyVisibility ?? null,
    bytes: raw.byteLength,
    sha256: createHash('sha256').update(raw).digest('hex'),
  };
}

// ------------------------------------------------------------------ PFM

// PFM files are standard bottom-up (row 0 = bottom) with -1.0 meaning little-endian.
// In-memory buffers in this experiment are top-down (row 0 = top, matching Lightbaker charts);
// writePfm flips rows into the file and readPfm flips them back so callers stay top-down.
export function writePfm(path: string, data: Float32Array, w: number, h: number, channels = 3) {
  if (channels !== 3) throw new Error(`PFM writer only supports RGB, got ${channels} channels`);
  mkdirSync(dirname(path), { recursive: true });
  const header = Buffer.from(`PF\n${w} ${h}\n-1.0\n`, 'ascii');
  const n = w * h * 3;
  const row = w * 3;
  const flipped = new Float32Array(n);
  for (let y = 0; y < h; y++) {
    flipped.set(data.subarray((h - 1 - y) * row, (h - y) * row), y * row);
  }
  if (new Uint8Array(new Uint16Array([1]).buffer)[0] !== 1) {
    const u32 = new Uint32Array(flipped.buffer);
    for (let i = 0; i < u32.length; i++) u32[i] = ((u32[i]! & 0xff) << 24) | ((u32[i]! & 0xff00) << 8) | ((u32[i]! >>> 8) & 0xff00) | (u32[i]! >>> 24);
  }
  const body = Buffer.from(flipped.buffer, flipped.byteOffset, flipped.byteLength);
  writeFileSync(path, Buffer.concat([header, body]));
}

export function readPfm(path: string) {
  const b = readFileSync(path);
  let start = 0;
  const readLine = () => {
    const nl = b.indexOf(0x0a, start);
    if (nl < 0) throw new Error(`truncated PFM header: ${path}`);
    const s = b.toString('ascii', start, nl);
    start = nl + 1;
    return s.trim();
  };
  if (readLine() !== 'PF') throw new Error(`not PF: ${path}`);
  const [w, h] = readLine().split(/\s+/).map(Number);
  const scale = Number(readLine());
  if (!w || !h || !Number.isFinite(scale)) throw new Error(`bad PFM header: ${path}`);
  const n = w * h * 3;
  if (b.byteLength - start < n * 4) throw new Error(`truncated PFM body: ${path}`);
  const dv = new DataView(b.buffer, b.byteOffset + start, n * 4);
  const little = scale < 0;
  const factor = Math.abs(scale);
  const data = new Float32Array(n);
  const row = w * 3;
  // File rows are bottom-up; map file row fy to top-down row h - 1 - fy.
  for (let fy = 0; fy < h; fy++) {
    const dst = (h - 1 - fy) * row;
    const src = fy * row;
    for (let i = 0; i < row; i++) data[dst + i] = dv.getFloat32((src + i) * 4, little) * factor;
  }
  return { w, h, data };
}

export function writePpm(path: string, rgb: Uint8Array, w: number, h: number) {
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, Buffer.concat([Buffer.from(`P6\n${w} ${h}\n255\n`, 'ascii'), Buffer.from(rgb.buffer, rgb.byteOffset, rgb.byteLength)]));
}

/** Reads the binary P6 8-bit PPM files written by writePpm. */
export function readPpm(path: string) {
  const b = readFileSync(path);
  let pos = 0;
  const token = () => {
    while (pos < b.length) {
      const c = b[pos]!;
      if (c === 0x23) { while (pos < b.length && b[pos] !== 0x0a) pos++; }
      else if (c === 0x20 || c === 0x09 || c === 0x0a || c === 0x0d) pos++;
      else break;
    }
    const start = pos;
    while (pos < b.length) {
      const c = b[pos]!;
      if (c === 0x20 || c === 0x09 || c === 0x0a || c === 0x0d || c === 0x23) break;
      pos++;
    }
    return b.toString('ascii', start, pos);
  };
  if (token() !== 'P6') throw new Error(`not P6 PPM: ${path}`);
  const w = Number(token()), h = Number(token()), max = Number(token());
  if (!w || !h || max !== 255) throw new Error(`bad PPM header: ${path}`);
  if (pos >= b.length || !(b[pos] === 0x20 || b[pos] === 0x09 || b[pos] === 0x0a || b[pos] === 0x0d)) {
    throw new Error(`bad PPM header terminator: ${path}`);
  }
  pos++;
  const n = w * h * 3;
  if (b.byteLength - pos < n) throw new Error(`truncated PPM body: ${path}`);
  return { w, h, data: new Uint8Array(b.buffer, b.byteOffset + pos, n).slice() };
}

// ------------------------------------------------------------------ sampling

export function sampleArray(data: ArrayLike<number>, w: number, h: number, stride: number, channel: number, u: number, v: number): number {
  const x = u * w - 0.5;
  const y = v * h - 0.5;
  const x0 = Math.floor(x), y0 = Math.floor(y);
  const fx = x - x0, fy = y - y0;
  const clamp = (i: number, n: number) => Math.max(0, Math.min(n - 1, i));
  const at = (xx: number, yy: number) => data[(clamp(yy, h) * w + clamp(xx, w)) * stride + channel]!;
  const a = at(x0, y0) * (1 - fx) + at(x0 + 1, y0) * fx;
  const b = at(x0, y0 + 1) * (1 - fx) + at(x0 + 1, y0 + 1) * fx;
  return a * (1 - fy) + b * fy;
}

/** Sample a Cycles PFM at glTF UV (u right, v down). readPfm normalises rows to top-down. */
export function sampleCyclesPfm(pfm: { w: number; h: number; data: Float32Array }, u: number, vGltf: number, out: Vec3 = [0, 0, 0]): Vec3 {
  out[0] = sampleArray(pfm.data, pfm.w, pfm.h, 3, 0, u, vGltf);
  out[1] = sampleArray(pfm.data, pfm.w, pfm.h, 3, 1, u, vGltf);
  out[2] = sampleArray(pfm.data, pfm.w, pfm.h, 3, 2, u, vGltf);
  return out;
}

/**
 * Lightbaker stores (1 - aoStrength * occ)^aoContrast clamped to aoFloor (bake.rs), where occ is
 * cosine-weighted occlusion. Cycles AO bakes the unoccluded factor (1 - occ); invert Lightbaker
 * to that raw visibility: 1 - (1 - lbAo^(1/contrast)) / aoStrength.
 */
export function lbRawOcclusion(lbAo: number, bake: { aoStrength?: number; aoContrast?: number; aoFloor?: number }): number {
  const strength = bake.aoStrength ?? 1;
  const contrast = bake.aoContrast ?? 1;
  if (!(strength > 0) || !(contrast > 0)) throw new Error('aoStrength/aoContrast must be positive');
  const lit = Math.pow(clamp01(lbAo), 1 / contrast);
  return clamp01(1 - (1 - lit) / strength);
}

/** Outward-wound cube faces as 4-corner quads, matching build-prototype.ts box(). */
export function pointCubeFaces(center: Vec3, half: number): [Vec3, Vec3, Vec3, Vec3][] {
  const p = (v: Vec3): Vec3 => [center[0] + v[0] * half, center[1] + v[1] * half, center[2] + v[2] * half];
  // Corner order verified by cross product: each face normal points away from center.
  const faces: [Vec3, Vec3, Vec3, Vec3][] = [
    [[-1, 1, 1], [1, 1, 1], [1, 1, -1], [-1, 1, -1]], // +Y
    [[-1, -1, -1], [1, -1, -1], [1, -1, 1], [-1, -1, 1]], // -Y
    [[1, -1, -1], [1, 1, -1], [1, 1, 1], [1, -1, 1]], // +X
    [[-1, 1, -1], [-1, -1, -1], [-1, -1, 1], [-1, 1, 1]], // -X
    [[-1, 1, 1], [-1, -1, 1], [1, -1, 1], [1, 1, 1]], // +Z
    [[-1, -1, -1], [-1, 1, -1], [1, 1, -1], [1, -1, -1]], // -Z
  ];
  return faces.map((f) => f.map(p) as [Vec3, Vec3, Vec3, Vec3]);
}

/** Lightbaker irradiance / pi (no albedo), matching Cycles DIFFUSE radiance, plus stored AO factor. */
export function lbTexelLight(
  dec: DecodedBake, u: number, v: number, normal: Vec3,
  sunDir: Vec3, sunIrr: Rgb, sdfRadius: number,
): { light: Rgb; ao: number } {
  const sdf = sampleArray(dec.bc, dec.width, dec.height, 2, 0, u, v) / 255;
  const ao = sampleArray(dec.bc, dec.width, dec.height, 2, 1, u, v) / 255;
  const shadow = Math.max(0, Math.min(1, (sdf - 0.5) * 2 * sdfRadius + 0.5));
  const gi: Rgb = [0, 0, 0];
  for (let c = 0; c < 3; c++) gi[c] = sampleArray(dec.indirect, dec.indirectWidth, dec.indirectHeight, 3, c, u, v);
  const ndl = Math.max(0, normal[0] * sunDir[0] + normal[1] * sunDir[1] + normal[2] * sunDir[2]);
  const light: Rgb = [0, 0, 0];
  for (let c = 0; c < 3; c++) light[c] = (sunIrr[c] * ndl * shadow + gi[c]) / Math.PI;
  return { light, ao };
}

export function lbTexelRadiance(
  dec: DecodedBake, u: number, v: number, albedo: Rgb, normal: Vec3,
  sunDir: Vec3, sunIrr: Rgb, sdfRadius: number,
): Rgb {
  const { light } = lbTexelLight(dec, u, v, normal, sunDir, sunIrr, sdfRadius);
  return [albedo[0] * light[0], albedo[1] * light[1], albedo[2] * light[2]];
}

export function lbUvAtBary(dec: DecodedBake, scene: { header: any; positions: Float32Array[] }, meshIndex: number, triIndex: number, bary: Vec3): [number, number] | null {
  let first = 0;
  for (let i = 0; i < meshIndex; i++) first += scene.header.meshes[i].triangles;
  const chart = dec.triangleCharts[first + triIndex];
  if (chart === 0xffffffff || chart === undefined) return null;
  const p = scene.positions[meshIndex]!;
  const base = triIndex * 9;
  const px = p[base]! * bary[0] + p[base + 3]! * bary[1] + p[base + 6]! * bary[2];
  const py = p[base + 1]! * bary[0] + p[base + 4]! * bary[1] + p[base + 7]! * bary[2];
  const pz = p[base + 2]! * bary[0] + p[base + 5]! * bary[1] + p[base + 8]! * bary[2];
  const r = chart * 8;
  const ax = dec.charts[r]! * px + dec.charts[r + 1]! * py + dec.charts[r + 2]! * pz + dec.charts[r + 3]!;
  const ay = dec.charts[r + 4]! * px + dec.charts[r + 5]! * py + dec.charts[r + 6]! * pz + dec.charts[r + 7]!;
  return [ax / dec.width, ay / dec.height];
}

export function faceNormal(scene: { positions: Float32Array[] }, meshIndex: number, triIndex: number): Vec3 {
  const p = scene.positions[meshIndex]!;
  const b = triIndex * 9;
  const e1: Vec3 = [p[b + 3]! - p[b]!, p[b + 4]! - p[b + 1]!, p[b + 5]! - p[b + 2]!];
  const e2: Vec3 = [p[b + 6]! - p[b]!, p[b + 7]! - p[b + 1]!, p[b + 8]! - p[b + 2]!];
  const n: Vec3 = [e1[1] * e2[2] - e1[2] * e2[1], e1[2] * e2[0] - e1[0] * e2[2], e1[0] * e2[1] - e1[1] * e2[0]];
  const l = Math.hypot(...n) || 1;
  return [n[0] / l, n[1] / l, n[2] / l];
}

export function baryPoint(scene: { positions: Float32Array[] }, meshIndex: number, triIndex: number, bary: Vec3): Vec3 {
  const p = scene.positions[meshIndex]!;
  const b = triIndex * 9;
  return [
    p[b]! * bary[0] + p[b + 3]! * bary[1] + p[b + 6]! * bary[2],
    p[b + 1]! * bary[0] + p[b + 4]! * bary[1] + p[b + 7]! * bary[2],
    p[b + 2]! * bary[0] + p[b + 5]! * bary[1] + p[b + 8]! * bary[2],
  ];
}

export function neutralTriAttributes(prim: any, triIndex: number, bary: Vec3) {
  let uv: [number, number] | null = null;
  if (prim.uv0) {
    const b = triIndex * 6;
    const t = prim.uv0;
    uv = [
      t[b]! * bary[0] + t[b + 2]! * bary[1] + t[b + 4]! * bary[2],
      t[b + 1]! * bary[0] + t[b + 3]! * bary[1] + t[b + 5]! * bary[2],
    ];
  }
  const room = prim.room[triIndex] ?? 0;
  const group = prim.group[triIndex] ?? 0;
  return { uv, room, group };
}

// ------------------------------------------------------------------ atlas rasterisation for companion passes

export interface RasterHit {
  x: number; y: number; mesh: number; tri: number; bary: Vec3; world: Vec3; normal: Vec3;
}

/** Rasterise every mapped receiver triangle into the Lightbaker chart atlas (top-left texel origin). */
export function sampleSurfaceGrid(
  neutralScene: any, nodeName: string, material: string, ia: 0 | 1 | 2, ib: 0 | 1 | 2,
  a0: number, a1: number, b0: number, b1: number, W: number, H: number,
  filterTri?: (tri: number) => boolean,
) {
  const node = neutralScene.nodes.find((n: any) => n.name === nodeName);
  if (!node) return null;
  const prim = node.primitives.find((p: any) => p.material === material);
  if (!prim) return null;
  const pos = prim.positions;
  const get2 = (tri: number, corner: number): [number, number] => {
    const base = tri * 9 + corner * 3;
    return [pos[base + ia]!, pos[base + ib]!];
  };
  const tris: number[] = [];
  for (let t = 0; t < prim.triangleCount; t++) if (!filterTri || filterTri(t)) tris.push(t);
  const out: { px: number; py: number; tri: number; bary: Vec3; uv: [number, number]; world: Vec3 }[] = [];
  for (let py = 0; py < H; py++) for (let px = 0; px < W; px++) {
    const a = a0 + (a1 - a0) * ((px + 0.5) / W);
    const b = b0 + (b1 - b0) * ((py + 0.5) / H);
    let found: { tri: number; bary: Vec3 } | null = null;
    for (const t of tris) {
      const A = get2(t, 0), B = get2(t, 1), C = get2(t, 2);
      const det = (B[1] - C[1]) * (A[0] - C[0]) + (C[0] - B[0]) * (A[1] - C[1]);
      if (Math.abs(det) < 1e-12) continue;
      const l0 = ((B[1] - C[1]) * (a - C[0]) + (C[0] - B[0]) * (b - C[1])) / det;
      const l1 = ((C[1] - A[1]) * (a - C[0]) + (A[0] - C[0]) * (b - C[1])) / det;
      const l2 = 1 - l0 - l1;
      if (l0 >= -1e-5 && l1 >= -1e-5 && l2 >= -1e-5) { found = { tri: t, bary: [l0, l1, l2] }; break; }
    }
    if (!found) continue;
    const uv = neutralTriAttributes(prim, found.tri, found.bary).uv;
    if (!uv) continue;
    const base = found.tri * 9;
    const p = prim.positions;
    const world: Vec3 = [
      p[base]! * found.bary[0] + p[base + 3]! * found.bary[1] + p[base + 6]! * found.bary[2],
      p[base + 1]! * found.bary[0] + p[base + 4]! * found.bary[1] + p[base + 7]! * found.bary[2],
      p[base + 2]! * found.bary[0] + p[base + 5]! * found.bary[1] + p[base + 8]! * found.bary[2],
    ];
    out.push({ px, py, tri: found.tri, bary: found.bary, uv, world });
  }
  return out;
}

/** True when a casting triangle (other than node/material) covers `point` within `maxDist` along `dir`. */
export function coveredAlongRay(
  neutralScene: any, nodeName: string, material: string, point: Vec3, dir: Vec3, maxDist: number,
): boolean {
  const ox = point[0] + dir[0] * 1e-4, oy = point[1] + dir[1] * 1e-4, oz = point[2] + dir[2] * 1e-4;
  for (const node of neutralScene.nodes) {
    if (node.casts === false || node.kind === 'decal') continue;
    for (const prim of node.primitives) {
      if (node.name === nodeName && prim.material === material) continue;
      const pos = prim.positions;
      for (let t = 0; t < prim.triangleCount; t++) {
        const b = t * 9;
        const x0 = pos[b]!, y0 = pos[b + 1]!, z0 = pos[b + 2]!;
        const e1x = pos[b + 3]! - x0, e1y = pos[b + 4]! - y0, e1z = pos[b + 5]! - z0;
        const e2x = pos[b + 6]! - x0, e2y = pos[b + 7]! - y0, e2z = pos[b + 8]! - z0;
        const px = dir[1] * e2z - dir[2] * e2y;
        const py = dir[2] * e2x - dir[0] * e2z;
        const pz = dir[0] * e2y - dir[1] * e2x;
        const det = e1x * px + e1y * py + e1z * pz;
        if (Math.abs(det) < 1e-12) continue;
        const inv = 1 / det;
        const sx = ox - x0, sy = oy - y0, sz = oz - z0;
        const u = (sx * px + sy * py + sz * pz) * inv;
        if (u < 0 || u > 1) continue;
        const qx = sy * e1z - sz * e1y;
        const qy = sz * e1x - sx * e1z;
        const qz = sx * e1y - sy * e1x;
        const v = (dir[0] * qx + dir[1] * qy + dir[2] * qz) * inv;
        if (v < 0 || u + v > 1) continue;
        const tt = (e2x * qx + e2y * qy + e2z * qz) * inv;
        if (tt > 1e-4 && tt <= maxDist) return true;
      }
    }
  }
  return false;
}

export function rasterCharts(dec: DecodedBake, scene: { header: any; positions: Float32Array[] }, manifest: any): RasterHit[] {
  const hits: RasterHit[] = [];
  let first = 0;
  for (let mi = 0; mi < scene.header.meshes.length; mi++) {
    const tris = scene.header.meshes[mi].triangles;
    const info = manifest.meshes[mi];
    if (!info) { first += tris; continue; }
    const pos = scene.positions[mi]!;
    for (let t = 0; t < tris; t++) {
      const chart = dec.triangleCharts[first + t];
      if (chart === 0xffffffff || chart === undefined) continue;
      const r = chart * 8;
      const pts: [number, number][] = [];
      for (let k = 0; k < 3; k++) {
        const b = t * 9 + k * 3;
        const px = pos[b]!, py = pos[b + 1]!, pz = pos[b + 2]!;
        pts.push([
          dec.charts[r]! * px + dec.charts[r + 1]! * py + dec.charts[r + 2]! * pz + dec.charts[r + 3]!,
          dec.charts[r + 4]! * px + dec.charts[r + 5]! * py + dec.charts[r + 6]! * pz + dec.charts[r + 7]!,
        ]);
      }
      const [a, b, c] = pts as [[number, number], [number, number], [number, number]];
      const det = (b[1] - c[1]) * (a[0] - c[0]) + (c[0] - b[0]) * (a[1] - c[1]);
      if (Math.abs(det) < 1e-9) continue;
      const xmin = Math.max(0, Math.floor(Math.min(a[0], b[0], c[0])));
      const xmax = Math.min(dec.width - 1, Math.ceil(Math.max(a[0], b[0], c[0])));
      const ymin = Math.max(0, Math.floor(Math.min(a[1], b[1], c[1])));
      const ymax = Math.min(dec.height - 1, Math.ceil(Math.max(a[1], b[1], c[1])));
      const n = faceNormal(scene, mi, t);
      for (let y = ymin; y <= ymax; y++) {
        for (let x = xmin; x <= xmax; x++) {
          const px = x + 0.5, py = y + 0.5;
          const l0 = ((b[1] - c[1]) * (px - c[0]) + (c[0] - b[0]) * (py - c[1])) / det;
          const l1 = ((c[1] - a[1]) * (px - c[0]) + (a[0] - c[0]) * (py - c[1])) / det;
          const l2 = 1 - l0 - l1;
          if (l0 < -1e-6 || l1 < -1e-6 || l2 < -1e-6) continue;
          const bary: Vec3 = [l0, l1, l2];
          // skip padding/empty texels
          if (!dec.validity[y * dec.width + x]) continue;
          hits.push({ x, y, mesh: mi, tri: t, bary, world: baryPoint(scene, mi, t, bary), normal: n });
        }
      }
    }
    first += tris;
  }
  return hits;
}

// ------------------------------------------------------------------ metrics

export interface ErrorStats {
  n: number;
  mae: number;
  rmse: number;
  bias: number;
  p95: number;
  max: number;
  relMae: number;
  lumMae: number;
  lumRmse: number;
  lumBias: number;
  lumP95: number;
  lumRelMae: number;
  corr: number;
  chromaMae: number;
}

export function errorStats(a: Rgb[], b: Rgb[]): ErrorStats {
  const n = a.length;
  let sae = 0, sse = 0, sbias = 0, slumAbs = 0, slumSq = 0, slumBias = 0, sRef = 0, sChroma = 0;
  const errors: number[] = [], lumErrors: number[] = [];
  const lumA: number[] = [], lumB: number[] = [];
  const lum = (c: Rgb) => 0.2126 * c[0] + 0.7152 * c[1] + 0.0722 * c[2];
  for (let i = 0; i < n; i++) {
    const x = a[i]!, y = b[i]!;
    const la = lum(x), lb = lum(y);
    lumA.push(la); lumB.push(lb); sRef += lb;
    for (let c = 0; c < 3; c++) {
      const d = x[c]! - y[c]!;
      sae += Math.abs(d); sse += d * d; sbias += d;
    }
    const de = la - lb;
    slumAbs += Math.abs(de); slumSq += de * de; slumBias += de;
    errors.push(Math.abs(la - lb));
    lumErrors.push(Math.abs(la - lb));
    lumA[lumA.length - 1] = la;
    // chroma (normalized RGB difference) guard near-black
    const ma = Math.max(1e-4, la), mb = Math.max(1e-4, lb);
    for (let c = 0; c < 3; c++) sChroma += Math.abs(x[c]! / ma - y[c]! / mb) / 3;
  }
  errors.sort((u, v) => u - v);
  const p95 = errors[Math.min(n - 1, Math.floor(n * 0.95))] ?? 0;
  const meanA = lumA.reduce((s, v) => s + v, 0) / n, meanB = lumB.reduce((s, v) => s + v, 0) / n;
  let cov = 0, va = 0, vb = 0;
  for (let i = 0; i < n; i++) {
    const da = lumA[i]! - meanA, db = lumB[i]! - meanB;
    cov += da * db; va += da * da; vb += db * db;
  }
  const corr = va > 0 && vb > 0 ? cov / Math.sqrt(va * vb) : 0;
  const q = (v: number) => Number(v.toFixed(6));
  return {
    n,
    mae: q(sae / (n * 3)), rmse: q(Math.sqrt(sse / (n * 3))), bias: q(sbias / (n * 3)), p95: q(p95),
    max: q(errors[n - 1] ?? 0),
    relMae: q(sae / (3 * Math.max(1e-6, sRef))),
    lumMae: q(slumAbs / n), lumRmse: q(Math.sqrt(slumSq / n)), lumBias: q(slumBias / n),
    lumP95: q(p95), lumRelMae: q(slumAbs / Math.max(1e-6, sRef)),
    corr: Number(corr.toFixed(6)), chromaMae: q(sChroma / n),
  };
}

export function clamp01(v: number) { return Math.max(0, Math.min(1, v)); }

export interface DecalTexelSample { world: Vec3; ratio: number }

/**
 * scene/bake.py::extend_down: wall-decal texels below the floor (glTF y < extZ) repeat the
 * per-x profile of the ratio just above the floor (glTF y in [zSrc0, zSrc1)).
 */
export function extendDownRatios(samples: DecalTexelSample[], extZ: number, zSrc: [number, number], step = 0.004) {
  if (!samples.length) return;
  const src = samples.filter((s) => s.world[1] >= zSrc[0] && s.world[1] < zSrc[1]);
  const dst = samples.filter((s) => s.world[1] < extZ);
  if (!src.length || !dst.length) return;
  let x0 = Infinity, x1 = -Infinity;
  for (const s of samples) { x0 = Math.min(x0, s.world[0]); x1 = Math.max(x1, s.world[0]); }
  const nb = Math.floor((x1 - x0) / step) + 2;
  const sums = new Array<number>(nb).fill(0), cnts = new Array<number>(nb).fill(0);
  for (const s of src) {
    const b = Math.max(0, Math.min(nb - 1, Math.floor((s.world[0] - x0) / step)));
    sums[b]! += s.ratio; cnts[b]! += 1;
  }
  const have: number[] = [];
  for (let i = 0; i < nb; i++) if (cnts[i]! > 0) have.push(i);
  const prof = new Array<number>(nb).fill(0);
  if (have.length === 1) {
    const v = sums[have[0]!]! / cnts[have[0]!]!;
    prof.fill(v);
  } else {
    for (let i = 0; i < nb; i++) {
      if (cnts[i]! > 0) { prof[i] = sums[i]! / cnts[i]!; continue; }
      let lo = -1, hi = -1;
      for (const h of have) { if (h <= i) lo = h; else { hi = h; break; } }
      if (lo < 0) prof[i] = sums[hi]! / cnts[hi]!;
      else if (hi < 0) prof[i] = sums[lo]! / cnts[lo]!;
      else {
        const t = (i - lo) / (hi - lo);
        prof[i] = (sums[lo]! / cnts[lo]!) * (1 - t) + (sums[hi]! / cnts[hi]!) * t;
      }
    }
  }
  for (const s of dst) {
    const b = Math.max(0, Math.min(nb - 1, Math.floor((s.world[0] - x0) / step)));
    s.ratio = prof[b]!;
  }
}

// ------------------------------------------------------------------ compositor colour helpers

export function srgbEncode(c: number): number {
  const v = clamp01(c);
  return v <= 0.0031308 ? v * 12.92 : 1.055 * Math.pow(v, 1 / 2.4) - 0.055;
}

/** Khronos PBR Neutral tone map, port of scene/bake.py::neutral_tonemap. */
export function neutralTonemap(rgb: Rgb): Rgb {
  const x = Math.min(rgb[0], rgb[1], rgb[2]);
  const offset = x < 0.08 ? x - 6.25 * x * x : 0.04;
  const c: Rgb = [rgb[0] - offset, rgb[1] - offset, rgb[2] - offset];
  const peak = Math.max(c[0], c[1], c[2]);
  const start = 0.76, d = 1 - start;
  const newPeak = 1 - (d * d) / (peak + d - start);
  if (peak < start) return [clamp01(c[0]), clamp01(c[1]), clamp01(c[2])];
  const scale = newPeak / Math.max(peak, 1e-6);
  const g = 1 - 1 / (0.15 * (peak - newPeak) + 1);
  const out: Rgb = [0, 0, 0];
  for (let i = 0; i < 3; i++) out[i] = clamp01(c[i] * scale * (1 - g) + newPeak * g);
  return out;
}

export function smoothstep(a: number, b: number, x: number): number {
  const t = clamp01((x - a) / (b - a));
  return t * t * (3 - 2 * t);
}

export function parseHexSrgb(hex: string): Rgb {
  const h = hex.replace('#', '');
  if (h.length !== 6) throw new Error(`bad hex colour: ${hex}`);
  return [parseInt(h.slice(0, 2), 16) / 255, parseInt(h.slice(2, 4), 16) / 255, parseInt(h.slice(4, 6), 16) / 255];
}

/** scene/bake.py::fade_mask in neutral glTF coordinates (x, up y, depth z), weighted by room attr. */
export function fadeMaskGltf(
  pos: Vec3, fade: { center: number[]; axes: number[]; f0: Record<string, number>; f1: Record<string, number> },
  rig: string, room: number,
): number {
  let d2 = 0;
  for (let i = 0; i < 3; i++) d2 += ((pos[i]! - fade.center[i]!) / fade.axes[i]!) ** 2;
  return smoothstep(fade.f0[rig]!, fade.f1[rig]!, Math.sqrt(d2)) * room;
}

/** scene/bake.py::wall_zone for a static room texel (glTF coordinates); rectGltf is [x0,x1,y0,y1]. */
export function wallZoneGltf(pos: Vec3, rectGltf: number[], wallZ: number): boolean {
  return pos[2] < wallZ + 0.001 && pos[0] > rectGltf[0]! && pos[0] < rectGltf[1]! && pos[1] < rectGltf[3]!;
}

// ------------------------------------------------------------------ production parity checks

export type LbVariant = 'full' | 'room' | 'wall';

export interface LbLogSummary {
  gpu: string;
  triangles: number | null;
  charts: number | null;
  tiles: number | null;
  atlas: string | null;
  chartsWithoutTexels: number | null;
  chartsAllInsideSolids: number | null;
  tilesBaked: string | null;
  bakeSecondsLog: number | null;
  warnings: string[];
}

export function parseLbLog(log: string): LbLogSummary {
  const gpu = log.split('\n').find((l) => l.startsWith('GPU:')) ?? '';
  const head = log.match(/(\d+) triangles, (\d+) charts in (\d+) tiles, atlas (\d+)x(\d+)/);
  const charts = log.match(/charts baked: (\d+), without a texel: (\d+), all inside solids: (\d+)/);
  const tiles = log.match(/(\d+) of (\d+) tiles baked, ([\d.]+) s/);
  return {
    gpu,
    triangles: head ? Number(head[1]) : null,
    charts: head ? Number(head[2]) : null,
    tiles: head ? Number(head[3]) : null,
    atlas: head ? `${head[4]}x${head[5]}` : null,
    chartsWithoutTexels: charts ? Number(charts[2]) : null,
    chartsAllInsideSolids: charts ? Number(charts[3]) : null,
    tilesBaked: tiles ? `${tiles[1]}/${tiles[2]}` : null,
    bakeSecondsLog: tiles ? Number(tiles[3]) : null,
    warnings: log.split('\n').map((l) => l.trim()).filter((l) => l.startsWith('warning:')),
  };
}

export const LB_GEOMETRY_WARNING_EXPECTATIONS = {
  full: { chartsWithoutTexels: 1, chartsAllInsideSolids: 116, ventPercent: 36 },
  room: { chartsWithoutTexels: 1, chartsAllInsideSolids: 33, ventPercent: 35 },
  wall: { chartsWithoutTexels: 1, chartsAllInsideSolids: 33, ventPercent: 34 },
} as const;

/** Production geometry warning contract parsed from the pinned Lightbaker bake log. */
export function lbGeometryWarningsMatch(log: LbLogSummary, variant: LbVariant): boolean {
  const expected = LB_GEOMETRY_WARNING_EXPECTATIONS[variant];
  if (log.chartsWithoutTexels !== expected.chartsWithoutTexels) return false;
  if (log.chartsAllInsideSolids !== expected.chartsAllInsideSolids) return false;
  if (log.warnings.length !== 1) return false;
  const m = /^warning: vent: (\d+)% of its (\d+) texels lie inside solids \(hidden or overlapping faces, or faces turned inside out\)$/.exec(log.warnings[0]!);
  return !!m && Number(m[1]) === expected.ventPercent && Number(m[2]) > 0;
}

const ERROR_STAT_FIELDS = [
  'mae', 'rmse', 'bias', 'p95', 'max', 'relMae', 'lumMae', 'lumRmse', 'lumBias', 'lumP95', 'lumRelMae', 'corr', 'chromaMae',
] as const;

export function errorStatsFinite(e: any): boolean {
  if (!e || typeof e !== 'object') return false;
  if (!Number.isFinite(e.n) || e.n <= 0) return false;
  return ERROR_STAT_FIELDS.every((k) => Number.isFinite(e[k]));
}

const COMPANION_PASS_NAMES = ['color', 'pos', 'nrm', 'flag'] as const;

/** All stored metric errors exist, have samples, and their stats are finite. */
export function metricsErrorsFinite(m: any): boolean {
  if (!m?.surfaces?.floor || !m?.surfaces?.wall || !m?.decals?.shadow_floor || !m?.decals?.shadow_wall) return false;
  const errors = [
    m.surfaces.floor.error, m.surfaces.floor.aoError,
    m.surfaces.wall.error, m.surfaces.wall.aoError,
    m.decals.shadow_floor.error, m.decals.shadow_wall.error,
  ];
  for (const s of [m.surfaces.floor, m.surfaces.wall]) {
    for (const p of COMPANION_PASS_NAMES) errors.push(s.companionPassErrors?.[p]);
  }
  return errors.every(errorStatsFinite);
}

export function companionPassErrorsMatch(m: any): boolean {
  if (!m?.surfaces?.floor || !m?.surfaces?.wall) return false;
  for (const s of [m.surfaces.floor, m.surfaces.wall]) {
    for (const p of COMPANION_PASS_NAMES) {
      const e = s.companionPassErrors?.[p];
      if (!errorStatsFinite(e)) return false;
      // A few bilinear samples can cross internal atlas chart seams on multi-triangle receivers.
      const tol = p === 'pos' ? 5e-3 : 1e-2;
      if (e.mae > tol) return false;
    }
  }
  return true;
}

/** glTF x/z flip swaps the last two border ramp flags; all other mappings keep order. */
export function decalRampFlags(axesBlender: string, axesGltf: string, ramp: readonly number[]): number[] {
  return axesBlender === 'xy' && axesGltf === 'xz'
    ? [ramp[0]!, ramp[1]!, ramp[3]!, ramp[2]!]
    : ramp.slice();
}

/** Production decal denominator: floor (xz) uses room light, wall (xy) uses the wall pass. */
export function decalDenominator(axesGltf: string, roomMean: number, wallMean: number): number {
  return axesGltf === 'xy' ? wallMean : roomMean;
}
