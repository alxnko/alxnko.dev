// Decode a Lightbaker .lbake into separate intermediate passes and run companion pass/decal logic
// that the Lightbaker 0.1.0 API does not provide natively:
//   native: validity, sun-sdf, ao, indirect, sun-visibility (derived from SDF like the gallery)
//   companion: color, pos, nrm, flag (rasterised into Lightbaker's chart atlas from scene geometry)
//   decal: dual-bake (full + room -> rig-free) ratio with production blur/ramp/fade, when --room-bake
//
// Usage:
//   bun analyze-passes.ts --neutral <json> --rig day|night --manifest <lb-manifest.json>
//     --bake <path.lbake> --out-dir <dir> [--passes sun-sdf,ao,indirect,validity,color,pos,nrm,flag]
//     [--room-manifest <json> --room-bake <path.lbake> --decal]
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import {
  clamp01, decodeBake, faceNormal, lbRawOcclusion, lbTexelRadiance, neutralTriAttributes, rasterCharts,
  readLbscene, sampleArray, writePfm, writePpm, type Rgb, type Vec3,
} from './lib.ts';

const args = process.argv.slice(2);
const flags: Record<string, string> = {};
for (let i = 0; i < args.length; i++) {
  if (args[i]!.startsWith('--')) {
    const k = args[i]!.slice(2);
    const next = args[i + 1];
    if (next && !next.startsWith('--')) { flags[k] = next; i++; } else flags[k] = 'true';
  }
}
if (!flags.neutral || !flags.rig || !flags.manifest || !flags.bake || !flags['out-dir']) {
  throw new Error('usage: analyze-passes.ts --neutral <json> --rig day|night --manifest <json> --bake <lbake> --out-dir <dir>');
}
const neutral = JSON.parse(readFileSync(resolve(flags.neutral), 'utf8'));
const rigName = flags.rig;
const rig = neutral.rigs[rigName];
const manifest = JSON.parse(readFileSync(resolve(flags.manifest), 'utf8'));
const outDir = resolve(flags['out-dir']);
mkdirSync(outDir, { recursive: true });
const bakePath = resolve(flags.bake);
const dec = await decodeBake(bakePath);
const scene = readLbscene(manifest.scene);
const requested = (flags.passes ?? 'validity,sun-sdf,ao,indirect,sun-visibility,color,pos,nrm,flag').split(',').map((s) => s.trim()).filter(Boolean);
const W = dec.width, H = dec.height;
const N = W * H;

const statsOf = (values: number[]) => {
  if (!values.length) return null;
  const s = values.slice().sort((a, b) => a - b);
  const sum = s.reduce((a, b) => a + b, 0);
  const q = (p: number) => Number(s[Math.min(s.length - 1, Math.floor((s.length - 1) * p))]!.toFixed(5));
  return { n: s.length, mean: Number((sum / s.length).toFixed(6)), min: q(0), p05: q(0.05), p50: q(0.5), p95: q(0.95), max: q(1) };
};

const passInfo: Record<string, any> = {};
const validTexels: number[] = [];
for (let i = 0; i < N; i++) if (dec.validity[i]) validTexels.push(i);
const hist = [0, 0, 0, 0, 0, 0];
for (let i = 0; i < N; i++) hist[dec.validity[i]!] = (hist[dec.validity[i]!] ?? 0) + 1;

function writeMaskPass(name: string, fn: (i: number, x: number, y: number) => Rgb) {
  const data = new Float32Array(N * 3);
  const ch: number[][] = [[], [], []];
  let lumSum = 0;
  for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) {
    const i = y * W + x;
    const c = fn(i, x, y);
    data[i * 3] = c[0]; data[i * 3 + 1] = c[1]; data[i * 3 + 2] = c[2];
    if (dec.validity[i]) { ch[0]!.push(c[0]); ch[1]!.push(c[1]); ch[2]!.push(c[2]); lumSum += 0.2126 * c[0] + 0.7152 * c[1] + 0.0722 * c[2]; }
  }
  const p = join(outDir, `${name}.pfm`);
  writePfm(p, data, W, H);
  passInfo[name] = {
    file: p, width: W, height: H, native: ['validity', 'sun-sdf', 'ao', 'indirect', 'sun-visibility'].includes(name),
    channels: [statsOf(ch[0]!), statsOf(ch[1]!), statsOf(ch[2]!)],
    luminanceMeanValid: validTexels.length ? Number((lumSum / validTexels.length).toFixed(6)) : null,
  };
}

if (requested.includes('validity')) {
  const data = new Uint8Array(N * 3);
  for (let i = 0; i < N; i++) {
    const v = dec.validity[i]!;
    const g = v === 0 ? 0 : v === 1 ? 60 : v === 2 ? 110 : v === 3 ? 170 : v === 4 ? 230 : 255;
    data[i * 3] = i % W === 0 ? 40 : g; data[i * 3 + 1] = g; data[i * 3 + 2] = v === 0 ? 0 : g;
  }
  const p = join(outDir, 'validity.ppm');
  writePpm(p, data, W, H);
  passInfo['validity'] = {
    file: p, width: W, height: H, native: true,
    counts: { none: hist[0], centre: hist[1], offset: hist[2], pushed: hist[3], filled: hist[4], volume: hist[5] },
    validTexels: validTexels.length, coverage: Number((validTexels.length / N).toFixed(5)),
  };
}
if (requested.includes('sun-sdf')) writeMaskPass('sun-sdf', (i) => {
  const r = dec.validity[i] ? dec.bc[i * 2]! / 255 : 0;
  return [r, r, r];
});
if (requested.includes('ao')) writeMaskPass('ao', (i) => {
  // BC5 green already includes Lightbaker's aoStrength (0.6); compare raw occlusion.
  const bake = manifest.settings?.bake ?? {};
  const g = dec.validity[i] ? lbRawOcclusion(dec.bc[i * 2 + 1]! / 255, bake) : 0;
  return [g, g, g];
});
if (passInfo.ao) {
  passInfo.ao.lightbakerChannel = 'BC5 green includes aoStrength/aoContrast/aoFloor; pass stores Cycles-compatible raw AO factor 1 - (1 - lbAo^(1/aoContrast)) / aoStrength';
  passInfo.ao.lightbakerBake = manifest.settings?.bake ?? null;
}
if (requested.includes('indirect')) writeMaskPass('indirect', (i, x, y) => {
  const u = (x + 0.5) / W, v = (y + 0.5) / H;
  if (!dec.validity[i]) return [0, 0, 0];
  return [
    sampleArray(dec.indirect, dec.indirectWidth, dec.indirectHeight, 3, 0, u, v),
    sampleArray(dec.indirect, dec.indirectWidth, dec.indirectHeight, 3, 1, u, v),
    sampleArray(dec.indirect, dec.indirectWidth, dec.indirectHeight, 3, 2, u, v),
  ];
});
if (requested.includes('sun-visibility')) writeMaskPass('sun-visibility', (i) => {
  if (!dec.validity[i]) return [0, 0, 0];
  const sdf = dec.bc[i * 2]! / 255;
  const sr = dec.header.atlas.sdfRadius ?? 3;
  const vis = clamp01((sdf - 0.5) * 2 * sr + 0.5);
  return [vis, vis, vis];
});

const companionPasses = requested.filter((p) => ['color', 'pos', 'nrm', 'flag'].includes(p));
const rasterSummary: any = {};
if (companionPasses.length) {
  const hits = rasterCharts(dec, scene, manifest);
  const posOff = neutral.passes.pos.offset, posScale = neutral.passes.pos.scale;
  const passNames = ['color', 'pos', 'nrm', 'flag'];
  const buffers: Record<string, Float32Array> = {};
  for (const n of passNames) buffers[n] = new Float32Array(N * 3);
  const cols: Record<string, number[][]> = Object.fromEntries(passNames.map((n) => [n, [[], [], []]]));
  const lums: Record<string, number> = {};
  for (const h of hits) {
    const info = manifest.meshes[h.mesh];
    const mat = manifest.materials[info.materialIndex];
    const albedo: Rgb = mat?.albedo ?? [0, 0, 0];
    const attrs = {
      room: info.room?.[h.tri] ?? 0, group: info.group?.[h.tri] ?? 0,
    };
    const vals: Record<string, Rgb> = {
      color: albedo,
      pos: [(h.world[0] + posOff) / posScale, (h.world[1] + posOff) / posScale, (h.world[2] + posOff) / posScale],
      nrm: [h.normal[0] * 0.5 + 0.5, h.normal[1] * 0.5 + 0.5, h.normal[2] * 0.5 + 0.5],
      flag: [1, attrs.room, attrs.group],
    };
    for (const n of passNames) {
      const v = vals[n]!;
      const idx = (h.y * W + h.x) * 3;
      buffers[n]![idx] = v[0]; buffers[n]![idx + 1] = v[1]; buffers[n]![idx + 2] = v[2];
      cols[n]![0]!.push(v[0]); cols[n]![1]!.push(v[1]); cols[n]![2]!.push(v[2]);
      if (n === 'color') lums[n] = (lums[n] ?? 0) + 0.2126 * v[0] + 0.7152 * v[1] + 0.0722 * v[2];
    }
  }
  rasterSummary.hitTexels = hits.length;
  for (const n of companionPasses) {
    const p = join(outDir, `${n}.pfm`);
    writePfm(p, buffers[n]!, W, H);
    passInfo[n] = {
      file: p, width: W, height: H, native: false,
      channels: [statsOf(cols[n]![0]!), statsOf(cols[n]![1]!), statsOf(cols[n]![2]!)],
      note: n === 'color' ? 'flat material albedo; production procedural wear/noise/edge textures not baked by Lightbaker' : undefined,
    };
  }
  rasterSummary.rasterHits = hits.length;
}

// ------------------------------------------------------------------ decal dual-bake companion
let decalSummary: any = null;
if (flags.decal && flags['room-bake'] && flags['room-manifest']) {
  const roomManifest = JSON.parse(readFileSync(resolve(flags['room-manifest']), 'utf8'));
  const roomDec = await decodeBake(resolve(flags['room-bake']));
  const roomScene = readLbscene(roomManifest.scene);
  const chartsSame = dec.charts.length === roomDec.charts.length &&
    dec.charts.every((v, i) => Math.abs(v - roomDec.charts[i]!) < 1e-6) &&
    dec.triangleCharts.length === roomDec.triangleCharts.length &&
    dec.triangleCharts.every((v, i) => v === roomDec.triangleCharts[i]);
  const sunDir = rig.sun.direction as Vec3;
  const sunIrr = rig.sun.irradiance as Rgb;
  const sr = dec.header.atlas.sdfRadius ?? 3;
  const decalMeshes = new Set<number>();
  for (let i = 0; i < manifest.meshes.length; i++) if (manifest.meshes[i].kind === 'decal') decalMeshes.add(i);
  const hits = rasterCharts(dec, scene, manifest).filter((h) => decalMeshes.has(h.mesh));
  const rooms: number[] = [];
  for (const h of hits) {
    const uv = chartUv(dec, scene, h.mesh, h.tri, h.bary);
    const uvR = chartUv(roomDec, roomScene, h.mesh, h.tri, h.bary);
    if (!uv || !uvR) continue;
    const info = manifest.meshes[h.mesh];
    const mat = manifest.materials[info.materialIndex];
    const albedo: Rgb = mat?.albedo ?? [1, 1, 1];
    const lw = lbTexelRadiance(dec, uv[0], uv[1], albedo, h.normal, sunDir, sunIrr, sr);
    const lr = lbTexelRadiance(roomDec, uvR[0], uvR[1], albedo, h.normal, sunDir, sunIrr, sr);
    const mw = (lw[0] + lw[1] + lw[2]) / 3, mr = (lr[0] + lr[1] + lr[2]) / 3;
    rooms.push(mr);
  }
  const sortedRooms = rooms.slice().sort((a, b) => a - b);
  const medianRoom = sortedRooms[Math.floor(sortedRooms.length / 2)] ?? 0;
  const eps = 0.03 * medianRoom;
  // raw ratio map at atlas resolution
  const ratioAtlas = new Float32Array(N).fill(NaN);
  const maskAtlas = new Uint8Array(N);
  const rawVals: { x: number; y: number; ratio: number; world: Vec3 }[] = [];
  for (let k = 0; k < hits.length; k++) {
    const h = hits[k]!;
    const uv = chartUv(dec, scene, h.mesh, h.tri, h.bary);
    const uvR = chartUv(roomDec, roomScene, h.mesh, h.tri, h.bary);
    if (!uv || !uvR) continue;
    const info = manifest.meshes[h.mesh];
    const mat = manifest.materials[info.materialIndex];
    const albedo: Rgb = mat?.albedo ?? [1, 1, 1];
    const lw = lbTexelRadiance(dec, uv[0], uv[1], albedo, h.normal, sunDir, sunIrr, sr);
    const lr = lbTexelRadiance(roomDec, uvR[0], uvR[1], albedo, h.normal, sunDir, sunIrr, sr);
    const mw = (lw[0] + lw[1] + lw[2]) / 3, mr = (lr[0] + lr[1] + lr[2]) / 3;
    const r = clamp01((mw + eps) / (mr + eps));
    ratioAtlas[h.y * W + h.x] = r;
    maskAtlas[h.y * W + h.x] = 1;
    rawVals.push({ x: h.x, y: h.y, ratio: r, world: h.world });
  }
  // box blur radius 3 over the decal mask (production box_blur(sel))
  const blurred = boxBlurMasked(ratioAtlas, maskAtlas, W, H, 3);
  const decalCfg = neutral.passes.decal;
  const fadeCfg = neutral.passes.fade;
  if (fadeCfg.coordinateSystem !== 'gltf-y-up') {
    throw new Error(`neutral passes.fade.coordinateSystem must be gltf-y-up, got ${fadeCfg.coordinateSystem}`);
  }
  const decalOut = new Float32Array(N * 3);
  const srgb = (c: number) => (c <= 0.0031308 ? c * 12.92 : 1.055 * Math.pow(c, 1 / 2.4) - 0.055);
  const smoothstep = (a: number, b: number, x: number) => { const t = clamp01((x - a) / (b - a)); return t * t * (3 - 2 * t); };
  let maxDark = 0, sumDark = 0, nDec = 0;
  const decalNodes = new Map<string, any>();
  for (const node of neutral.nodes) if (node.kind === 'decal') decalNodes.set(node.name, node);
  // blend ratio by decal node (prototype has one decal; production floor+wall two)
  for (const h of hits) {
    const info = manifest.meshes[h.mesh];
    const node = decalNodes.get(info.node);
    if (!node) continue;
    const idx = (h.y * W + h.x) * 3;
    const blurredR = blurred[h.y * W + h.x];
    if (Number.isNaN(blurredR)) continue;
    const d = node.decal;
    const rect = d.rectGltf ?? d.rect;
    const axes = d.axesGltf ?? (d.axes === 'xy' ? 'xz' : 'xy');
    const pa = h.world[0];
    const pb = axes === 'xz' ? h.world[2] : h.world[1];
    const bounds = [pa - rect[0], rect[1] - pa, pb - rect[2], rect[3] - pb];
    let dist = Infinity;
    for (let k = 0; k < 4; k++) if (d.ramp[k]) dist = Math.min(dist, bounds[k]!);
    const ramp = smoothstep(0, decalCfg.ramp, dist);
    // production fade_mask(pos, ones, rig) = smoothstep(f0,f1, ellipse)
    const c = fadeCfg.center, ax = fadeCfg.axes;
    const el = Math.hypot((h.world[0] - c[0]) / ax[0], (h.world[1] - c[1]) / ax[1], (h.world[2] - c[2]) / ax[2]);
    const fade = 1 - smoothstep(fadeCfg.f0[rigName], fadeCfg.f1[rigName], el);
    const dark = (1 - blurredR) * decalCfg.strength * ramp * fade;
    const out = Math.pow(clamp01(1 - dark), 1 / 2.2);
    const enc = srgb(out);
    decalOut[idx] = enc; decalOut[idx + 1] = enc; decalOut[idx + 2] = enc;
    maxDark = Math.max(maxDark, dark); sumDark += dark; nDec++;
  }
  const p = join(outDir, 'decal-srgb.pfm');
  writePfm(p, decalOut, W, H);
  decalSummary = {
    file: p, native: false, chartsIdentical: chartsSame, decalTexels: nDec,
    fadeCoordinateSystem: fadeCfg.coordinateSystem,
    eps: Number(eps.toFixed(6)), medianRoom: Number(medianRoom.toFixed(6)),
    rawRatio: statsOf(rawVals.map((v) => v.ratio)),
    maxDarkening: Number(maxDark.toFixed(5)), meanDarkening: nDec ? Number((sumDark / nDec).toFixed(5)) : 0,
    note: 'Lightbaker has no decal output: companion dual-bake ratio with production box blur/ramp/fade. Simplified single-decal contribution, no runtime decal texture packing.',
  };
}

function chartUv(dec: any, scene: any, meshIndex: number, triIndex: number, bary: Vec3): [number, number] | null {
  let first = 0;
  for (let i = 0; i < meshIndex; i++) first += scene.header.meshes[i].triangles;
  const chart = dec.triangleCharts[first + triIndex];
  if (chart === 0xffffffff || chart === undefined) return null;
  const p = scene.positions[meshIndex]!;
  const b = triIndex * 9;
  const px = p[b]! * bary[0] + p[b + 3]! * bary[1] + p[b + 6]! * bary[2];
  const py = p[b + 1]! * bary[0] + p[b + 4]! * bary[1] + p[b + 7]! * bary[2];
  const pz = p[b + 2]! * bary[0] + p[b + 5]! * bary[1] + p[b + 8]! * bary[2];
  const r = chart * 8;
  const ax = dec.charts[r]! * px + dec.charts[r + 1]! * py + dec.charts[r + 2]! * pz + dec.charts[r + 3]!;
  const ay = dec.charts[r + 4]! * px + dec.charts[r + 5]! * py + dec.charts[r + 6]! * pz + dec.charts[r + 7]!;
  return [ax / dec.width, ay / dec.height];
}

function boxBlurMasked(img: Float32Array, mask: Uint8Array, w: number, h: number, r: number): Float32Array {
  const sep = (src: Float32Array, axis: 0 | 1) => {
    const out = new Float32Array(w * h).fill(NaN);
    for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
      const i = y * w + x;
      if (!mask[i]) continue;
      let sum = 0, n = 0;
      for (let k = -r; k <= r; k++) {
        const xx = axis === 0 ? x + k : x, yy = axis === 1 ? y + k : y;
        if (xx < 0 || xx >= w || yy < 0 || yy >= h) continue;
        const j = yy * w + xx;
        if (!mask[j] || Number.isNaN(src[j]!)) continue;
        sum += src[j]!; n++;
      }
      if (n) out[i] = sum / n;
    }
    return out;
  };
  return sep(sep(img, 0), 1);
}

const result = {
  version: 1,
  rig: rigName,
  variant: manifest.variant,
  bake: { path: bakePath, bytes: dec.bytes, sha256: dec.sha256, revision: dec.revision, atlas: dec.header.atlas },
  scene: { path: manifest.scene, bytes: manifest.sceneBytes, sha256: manifest.sceneSha256 },
  validity: { counts: { none: hist[0], centre: hist[1], offset: hist[2], pushed: hist[3], filled: hist[4], volume: hist[5] }, validTexels: validTexels.length, coverage: Number((validTexels.length / N).toFixed(5)) },
  passes: passInfo,
  raster: rasterSummary,
  decal: decalSummary,
  lightPanels: manifest.lightPanels,
  uvLimits: manifest.uvLimits,
  nativePasses: ['sun-sdf', 'ao', 'indirect', 'skyVisibility', 'charts', 'triangleCharts', 'validity'],
  companionPasses: ['color', 'pos', 'nrm', 'flag', 'decal'],
  limitations: [
    'Lightbaker outputs only direct (BC5: SDF+AO) and indirect (RGB9E5); there are no colour/position/flag/normal passes in .lbake.',
    'Shadow decals require two bakes (full and rig-hidden) plus a custom ratio/blur/ramp/fade compositor; not emitted by the CLI.',
    'OIDN RTLightmap denoising is not available; giFilter is a CPU spatial filter on indirect only.',
    'Weighted UVs / existing UV0 are ignored; charts come from world-space triangle adjacency.',
  ],
};
const resultPath = join(outDir, 'passes.json');
writeFileSync(resultPath, JSON.stringify(result, null, 2) + '\n');
console.log(`[passes] ${rigName}/${manifest.variant}: ${validTexels.length}/${N} valid texels, passes ${Object.keys(passInfo).join(',')}${decalSummary ? ', decal' : ''} -> ${resultPath}`);
