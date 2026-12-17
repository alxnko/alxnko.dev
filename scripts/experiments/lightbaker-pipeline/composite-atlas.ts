// Offline .lbake -> production-layout runtime atlas prototype (experiment only).
// Resamples Lightbaker full/room/wall bakes onto the production UV0 atlas layout, applies the
// production compose (flat neutral albedo * Lightbaker light * stored AO factor * exposure,
// Khronos PBR Neutral, sRGB, ellipsoidal background fade, companion decal overlay, dilation)
// and encodes 2048/1024 sRGB WebP with the finalize.py quality/budget rules.
// Usage:
//   bun scripts/experiments/lightbaker-pipeline/composite-atlas.ts \
//     --neutral <neutral.json> --work-dir <production-parity dir> --out-dir <dir> \
//     [--rigs day,night] [--size 2048] [--dilate 48] [--encode on]
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { basename, dirname, join, resolve } from 'node:path';
import {
  decodeBake, errorStats, fadeMaskGltf, lbTexelLight, lbUvAtBary, neutralTonemap, parseHexSrgb, readLbscene,
  readPfm, sampleArray, sha256File, srgbEncode, wallZoneGltf, writePpm, type DecodedBake, type Rgb, type Vec3,
} from './lib.ts';

const flags: Record<string, string> = {};
{
  const args = process.argv.slice(2);
  for (let i = 0; i < args.length; i++) {
    if (!args[i]!.startsWith('--')) continue;
    const k = args[i]!.slice(2), next = args[i + 1];
    if (next && !next.startsWith('--')) { flags[k] = next; i++; } else flags[k] = 'true';
  }
}
for (const req of ['neutral', 'work-dir']) if (!flags[req]) throw new Error(`--${req} is required`);
const scriptDir = resolve(new URL('.', import.meta.url).pathname);
const repoRoot = resolve(scriptDir, '../../..');
const neutralPath = resolve(flags.neutral!);
const workDir = resolve(flags['work-dir']!);
const outDir = resolve(flags['out-dir'] ?? join(workDir, 'composite'));
const rigs = (flags.rigs ?? 'day,night').split(',').map((s) => s.trim()).filter(Boolean);
const SIZE = Number(flags.size ?? 2048);
const DILATE = Math.round(Number(flags.dilate ?? 48));
const ENCODE = (flags.encode ?? 'on') !== 'off';
const productionManifestPath = resolve(flags['production-manifest'] ?? join(repoRoot, 'public/scene/manifest.json'));
const neutral = JSON.parse(readFileSync(neutralPath, 'utf8'));
mkdirSync(outDir, { recursive: true });

const variantDirs: Record<string, string> = { full: '', room: '-room', wall: '-wall' };
function bakePathFor(manifestPath: string) {
  const manifest = JSON.parse(readFileSync(manifestPath, 'utf8'));
  const scenePath = manifest.scene as string;
  const sceneFile = basename(scenePath);
  const lbDir = dirname(scenePath);
  const variant = manifest.variant ?? sceneFile.replace(/^desk-[a-z]+-?/, '').replace(/\.lbscene$/, '');
  return {
    manifest, scenePath,
    bakePath: join(lbDir, `baked-${manifest.rig}-${variant}`, sceneFile.replace(/\.lbscene$/, '.lbake')),
  };
}

interface TriDesc {
  nodeName: string; kind: string; material: string;
  p: number[]; uv: number[]; normal: Vec3; albedo: Rgb; room: number; underRig: boolean;
  isDecal: boolean;
  miFull: number; miRoom: number; miWall: number; triIndex: number; triWall: number;
  wallZoneEligible: boolean;
  u0: number; v0: number; u1: number; v1: number; u2: number; v2: number;
  denom: number;
}

function faceNormalFromPos(p: number[], b: number): Vec3 {
  const e1: Vec3 = [p[b + 3]! - p[b]!, p[b + 4]! - p[b + 1]!, p[b + 5]! - p[b + 2]!];
  const e2: Vec3 = [p[b + 6]! - p[b]!, p[b + 7]! - p[b + 1]!, p[b + 8]! - p[b + 2]!];
  const n: Vec3 = [e1[1] * e2[2] - e1[2] * e2[1], e1[2] * e2[0] - e1[0] * e2[2], e1[0] * e2[1] - e1[1] * e2[0]];
  const l = Math.hypot(n[0], n[1], n[2]) || 1;
  return [n[0] / l, n[1] / l, n[2] / l];
}

function dilate(img: Float32Array, valid: Uint8Array, W: number, H: number, rings: number) {
  if (rings <= 0) return;
  let cur = valid.slice();
  for (let ring = 0; ring < rings; ring++) {
    const next = cur.slice();
    let grew = 0;
    for (let y = 0; y < H; y++) {
      for (let x = 0; x < W; x++) {
        const i = y * W + x;
        if (cur[i]) continue;
        const n = [x > 0 ? i - 1 : -1, x + 1 < W ? i + 1 : -1, y > 0 ? i - W : -1, y + 1 < H ? i + W : -1];
        let cnt = 0, r = 0, g = 0, b = 0;
        for (const j of n) {
          if (j! < 0 || !cur[j!]) continue;
          cnt++; r += img[j! * 3]!; g += img[j! * 3 + 1]!; b += img[j! * 3 + 2]!;
        }
        if (!cnt) continue;
        img[i * 3] = r / cnt; img[i * 3 + 1] = g / cnt; img[i * 3 + 2] = b / cnt;
        next[i] = 1; grew++;
      }
    }
    cur = next;
    if (!grew) break;
  }
}

function encodeWebp(src: string, dst: string, size: number, q0: number, limit: number, step: number) {
  let q = q0;
  while (true) {
    const res = spawnSync('magick', [
      src, '-filter', 'Lanczos', '-resize', `${size}x${size}`, '-strip', '-quality', String(q),
      '-define', 'webp:method=6', '-define', 'webp:use-sharp-yuv=true', dst,
    ], { encoding: 'utf8' });
    if (res.status !== 0) throw new Error(`magick webp failed: ${res.stderr}`);
    const n = readFileSync(dst).byteLength;
    if (n <= limit) return { quality: q, bytes: n };
    if (q <= 40) throw new Error(`budget miss: ${dst} ${n} > ${limit} at q${q}`);
    q -= step;
  }
}

function decodeImageRaw(path: string, size: number): Uint8Array {
  const res = spawnSync('magick', [path, '-resize', `${size}x${size}!`, '-depth', '8', 'rgb:-'], { maxBuffer: 64 * 1024 * 1024 });
  if (res.status !== 0) throw new Error(`magick decode failed for ${path}: ${res.stderr?.toString()}`);
  const out = new Uint8Array(res.stdout!);
  if (out.length !== size * size * 3) throw new Error(`unexpected decoded size ${out.length} for ${path}`);
  return out;
}

const productionManifest = existsSync(productionManifestPath) ? JSON.parse(readFileSync(productionManifestPath, 'utf8')) : null;
const shadowWallNode = neutral.nodes.find((n: any) => n.name === 'shadow_wall');
const wallDecal = shadowWallNode?.decal;
const wallRect: number[] = wallDecal?.rectGltf ?? wallDecal?.rect ?? [-1.4, 1.5, -0.5, 1.95];
const swPos: number[] = shadowWallNode?.primitives?.[0]?.positions ?? [];
let wallZ = -0.3325;
if (swPos.length) {
  let sum = 0;
  for (let i = 2; i < swPos.length; i += 3) sum += swPos[i]!;
  wallZ = sum / (swPos.length / 3);
}

const report: any = {
  version: 1,
  prototype: 'Lightbaker .lbake -> production UV0 runtime atlas (neutral flat materials)',
  neutral: neutralPath, neutralSha256: sha256File(neutralPath),
  size: SIZE, dilateRings: DILATE,
  rigs: {},
  limitations: [
    'Uses flat neutral material albedo from export-neutral.py, not production procedural wear/noise/edge shaders.',
    'Lightbaker AO is the baked BC5 green channel (aoStrength=0.6), so the known AO parity gap carries into the composite.',
    'No fan_blades radial_average, no production dither, no 4096 master supersampling (rasterized directly at --size).',
    'Decal overlay resamples the companion decal-srgb PFM; no wall-light/room-light gradient textures beyond flat neutral.',
    'No production public/scene assets are modified; outputs are experiment artifacts only.',
  ],
};

for (const rig of rigs) {
  const rigCfg = neutral.rigs[rig];
  const salt = rigCfg.sun.irradiance as Rgb;
  const sunDir = rigCfg.sun.direction as Vec3;
  const exposure = Number(rigCfg.exposure ?? neutral.passes.exposure[rig] ?? 1);
  const bg = parseHexSrgb(neutral.passes.bg[rig]);
  const variants: Record<string, { manifest: any; dec: DecodedBake; scene: any; manifestPath: string }> = {};
  for (const v of ['full', 'room', 'wall'] as const) {
    const manifestPath = join(workDir, 'lb', `lb-manifest-${rig}${variantDirs[v]}.json`);
    const info = bakePathFor(manifestPath);
    variants[v] = {
      manifest: info.manifest, manifestPath, dec: await decodeBake(info.bakePath),
      scene: readLbscene(info.scenePath),
    };
  }
  const sdfRadius = variants.full.dec.header.atlas.sdfRadius ?? 3;
  const passesPath = join(workDir, `passes-${rig}`, 'passes.json');
  const passes = existsSync(passesPath) ? JSON.parse(readFileSync(passesPath, 'utf8')) : null;
  const decalPfmPath = passes?.decal?.file ?? join(workDir, `passes-${rig}`, 'decal-srgb.pfm');
  const decalPfm = existsSync(decalPfmPath) ? readPfm(decalPfmPath) : null;

  // mesh lookup helpers per variant
  const meshLookup = (manifest: any, nodeName: string, material: string) =>
    manifest.meshes.findIndex((m: any) => m.node === nodeName && m.material === material);

  const tris: TriDesc[] = [];
  for (const node of neutral.nodes) {
    if (!node.receiver) continue;
    for (const prim of node.primitives) {
      if (!prim.uv0) continue;
      const albedo: Rgb = (neutral.materials[prim.material]?.albedo ?? [0, 0, 0]) as Rgb;
      const miFull = meshLookup(variants.full.manifest, node.name, prim.material);
      const miRoom = meshLookup(variants.room.manifest, node.name, prim.material);
      const miWall = meshLookup(variants.wall.manifest, node.name, prim.material);
      if (miFull < 0 || miRoom < 0 || miWall < 0) continue;
      // wall manifest strips legcol faces; build kept-triangle index map
      const wallTriMap: number[] = [];
      let kept = 0;
      for (let t = 0; t < prim.triangleCount; t++) {
        const stripped = prim.legcol && prim.legcol[t]! > 0.5;
        wallTriMap.push(stripped ? -1 : kept++);
      }
      const p = prim.positions, uv = prim.uv0;
      for (let t = 0; t < prim.triangleCount; t++) {
        const ub = t * 6;
        const u0 = uv[ub]!, v0 = uv[ub + 1]!, u1 = uv[ub + 2]!, v1 = uv[ub + 3]!, u2 = uv[ub + 4]!, v2 = uv[ub + 5]!;
        const denom = (v1 - v2) * (u0 - u2) + (u2 - u1) * (v0 - v2);
        if (Math.abs(denom) < 1e-12) continue;
        const b = t * 9;
        tris.push({
          nodeName: node.name, kind: node.kind, material: prim.material,
          p: [p[b]!, p[b + 1]!, p[b + 2]!, p[b + 3]!, p[b + 4]!, p[b + 5]!, p[b + 6]!, p[b + 7]!, p[b + 8]!],
          uv: [u0, v0, u1, v1, u2, v2], normal: faceNormalFromPos(p, b),
          albedo, room: prim.room[t] ?? 1, underRig: !!node.underRig,
          isDecal: node.kind === 'decal' || !!node.decal,
          miFull, miRoom, miWall, triIndex: t, triWall: wallTriMap[t]!,
          wallZoneEligible: node.name === 'static',
          u0, v0, u1, v1, u2, v2, denom,
        });
      }
    }
  }

  const N = SIZE * SIZE;
  const img = new Float32Array(N * 3);
  for (let i = 0; i < N; i++) { img[i * 3] = bg[0]; img[i * 3 + 1] = bg[1]; img[i * 3 + 2] = bg[2]; }
  const covered = new Uint8Array(N);
  let coveredTexels = 0, decalTexels = 0, missingUv = 0;

  for (const tri of tris) {
    const minU = Math.min(tri.u0, tri.u1, tri.u2), maxU = Math.max(tri.u0, tri.u1, tri.u2);
    const minV = Math.min(tri.v0, tri.v1, tri.v2), maxV = Math.max(tri.v0, tri.v1, tri.v2);
    const x0 = Math.max(0, Math.floor(minU * SIZE - 0.5)), x1 = Math.min(SIZE - 1, Math.ceil(maxU * SIZE - 0.5));
    const y0 = Math.max(0, Math.floor(minV * SIZE - 0.5)), y1 = Math.min(SIZE - 1, Math.ceil(maxV * SIZE - 0.5));
    if (x1 < x0 || y1 < y0) continue;
    const { u0, v0, u1, v1, u2, v2, denom, p, normal, albedo } = tri;
    for (let py = y0; py <= y1; py++) {
      const v = (py + 0.5) / SIZE;
      for (let px = x0; px <= x1; px++) {
        const u = (px + 0.5) / SIZE;
        let l0 = ((v1 - v2) * (u - u2) + (u2 - u1) * (v - v2)) / denom;
        let l1 = ((v2 - v0) * (u - u2) + (u0 - u2) * (v - v2)) / denom;
        let l2 = 1 - l0 - l1;
        if (l0 < -1e-4 || l1 < -1e-4 || l2 < -1e-4) continue;
        l0 = Math.max(0, l0); l1 = Math.max(0, l1); l2 = Math.max(0, l2);
        const s = l0 + l1 + l2 || 1;
        l0 /= s; l1 /= s; l2 /= s;
        const idx = py * SIZE + px;
        const bary: Vec3 = [l0, l1, l2];
        if (tri.isDecal) {
          if (!decalPfm) { missingUv++; continue; }
          const uvFull = lbUvAtBary(variants.full.dec, variants.full.scene, tri.miFull, tri.triIndex, bary);
          if (!uvFull) { missingUv++; continue; }
          for (let c = 0; c < 3; c++) img[idx * 3 + c] = sampleArray(decalPfm.data, decalPfm.w, decalPfm.h, 3, c, uvFull[0], uvFull[1]);
          covered[idx] = 1; coveredTexels++; decalTexels++;
          continue;
        }
        const world: Vec3 = [
          p[0]! * l0 + p[3]! * l1 + p[6]! * l2,
          p[1]! * l0 + p[4]! * l1 + p[7]! * l2,
          p[2]! * l0 + p[5]! * l1 + p[8]! * l2,
        ];
        let light: Rgb, ao: number;
        if (tri.underRig) {
          const uv = lbUvAtBary(variants.full.dec, variants.full.scene, tri.miFull, tri.triIndex, bary);
          if (!uv) { missingUv++; continue; }
          const r = lbTexelLight(variants.full.dec, uv[0], uv[1], normal, sunDir, salt, sdfRadius);
          light = r.light; ao = r.ao;
        } else {
          const uvRoom = lbUvAtBary(variants.room.dec, variants.room.scene, tri.miRoom, tri.triIndex, bary);
          if (!uvRoom) { missingUv++; continue; }
          const r = lbTexelLight(variants.room.dec, uvRoom[0], uvRoom[1], normal, sunDir, salt, sdfRadius);
          light = r.light; ao = r.ao;
          if (tri.wallZoneEligible && tri.triWall >= 0 && wallZoneGltf(world, wallRect, wallZ)) {
            const uvWall = lbUvAtBary(variants.wall.dec, variants.wall.scene, tri.miWall, tri.triWall, bary);
            if (uvWall) light = lbTexelLight(variants.wall.dec, uvWall[0], uvWall[1], normal, sunDir, salt, sdfRadius).light;
          }
        }
        const lin: Rgb = [
          albedo[0] * light[0] * exposure * ao,
          albedo[1] * light[1] * exposure * ao,
          albedo[2] * light[2] * exposure * ao,
        ];
        const disp = neutralTonemap(lin);
        const outDisp: Rgb = [srgbEncode(disp[0]), srgbEncode(disp[1]), srgbEncode(disp[2])];
        const m = fadeMaskGltf(world, neutral.passes.fade, rig, tri.room);
        for (let c = 0; c < 3; c++) img[idx * 3 + c] = outDisp[c]! * (1 - m) + bg[c]! * m;
        covered[idx] = 1; coveredTexels++;
      }
    }
  }

  dilate(img, covered, SIZE, SIZE, DILATE);

  // 8-bit output (round; production adds +-1 LSB triangular dither, omitted in this prototype)
  const rgb8 = new Uint8Array(N * 3);
  for (let i = 0; i < N * 3; i++) rgb8[i] = Math.round(Math.max(0, Math.min(1, img[i]!)) * 255);
  const ppmPath = join(outDir, `atlas-${rig}-${SIZE}.ppm`);
  const pngPath = join(outDir, `atlas-${rig}-${SIZE}.png`);
  writePpm(ppmPath, rgb8, SIZE, SIZE);
  {
    const res = spawnSync('magick', [ppmPath, '-define', 'png:compression-level=9', pngPath], { encoding: 'utf8' });
    if (res.status !== 0) throw new Error(`magick png failed: ${res.stderr}`);
  }

  // luminance stats over covered texels
  const lum = (r: number, g: number, b: number) => 0.2126 * r + 0.7152 * g + 0.0722 * b;
  const lums: number[] = [];
  for (let i = 0; i < N; i++) {
    if (!covered[i]) continue;
    lums.push(lum(img[i * 3]!, img[i * 3 + 1]!, img[i * 3 + 2]!));
  }
  lums.sort((a, b) => a - b);
  const q = (arr: number[], p: number) => arr[Math.min(arr.length - 1, Math.floor((arr.length - 1) * p))] ?? 0;
  const mean = lums.reduce((s, v) => s + v, 0) / Math.max(1, lums.length);

  // WebP encodes matching scene/finalize.py budgets and quality schedule
  const BUDGET: Record<string, number> = { '2048': 450 * 1024, '1024': 120 * 1024 };
  const schedule = rig === 'night' ? [[2048, 99, 1], [1024, 95, 1]] : [[2048, 82, 4], [1024, 78, 4]];
  const encoded: any = {};
  if (ENCODE) {
    for (const [size, q0, step] of schedule as [number, number, number][]) {
      const dst = join(outDir, `atlas-${rig}-${size}.webp`);
      const enc = encodeWebp(pngPath, dst, size, q0, BUDGET[String(size)]!, step);
      encoded[String(size)] = {
        file: dst, bytes: enc.bytes, quality: enc.quality, sha256: sha256File(dst),
        production: productionManifest?.files?.atlas?.[rig]?.[String(size)] ?? null,
        productionBytes: productionManifest?.stats?.bytes?.[productionManifest?.files?.atlas?.[rig]?.[String(size)]] ?? null,
        productionQuality: productionManifest?.stats?.quality?.[`atlas-${rig}-${size}`] ?? null,
      };
    }
  }

  // visual/metric comparison vs committed production atlas and self lossy encoding
  const comparison: any = { coverage: Number((coveredTexels / N).toFixed(5)), coverageTexels: coveredTexels, decalTexels, missingUv };
  const checks: Record<string, boolean> = {
    coverageNonEmpty: coveredTexels > 0 && coveredTexels < N,
    rasterComplete: missingUv === 0,
    decalOverlayPresent: decalTexels > 0,
    finiteLuminance: Number.isFinite(mean) && lums.length > 0,
  };
  const productionAtlasName = productionManifest?.files?.atlas?.[rig]?.[String(SIZE)];
  if (productionAtlasName && existsSync(resolve(repoRoot, 'public/scene', productionAtlasName))) {
    const prod = decodeImageRaw(resolve(repoRoot, 'public/scene', productionAtlasName), SIZE);
    const our = decodeImageRaw(pngPath, SIZE);
    const a: Rgb[] = [], b: Rgb[] = [];
    let prodLum = 0, ourLum = 0, n = 0;
    for (let i = 0; i < N; i++) {
      if (!covered[i]) continue;
      a.push([our[i * 3]! / 255, our[i * 3 + 1]! / 255, our[i * 3 + 2]! / 255]);
      b.push([prod[i * 3]! / 255, prod[i * 3 + 1]! / 255, prod[i * 3 + 2]! / 255]);
      ourLum += lum(our[i * 3]! / 255, our[i * 3 + 1]! / 255, our[i * 3 + 2]! / 255);
      prodLum += lum(prod[i * 3]! / 255, prod[i * 3 + 1]! / 255, prod[i * 3 + 2]! / 255);
      n++;
    }
    comparison.vsProduction = {
      atlas: productionAtlasName,
      pixels: n,
      ourLumMean: Number((ourLum / Math.max(1, n)).toFixed(6)),
      productionLumMean: Number((prodLum / Math.max(1, n)).toFixed(6)),
      error: errorStats(a, b),
      note: 'production atlas has procedural wear/noise/edge materials and a full Cycles bake; this is a neutral-material Lightbaker composite',
    };
  }
  if (encoded['2048'] && ENCODE) {
    const master = decodeImageRaw(pngPath, SIZE);
    const lossy = decodeImageRaw(encoded['2048'].file, SIZE);
    let sae = 0, sse = 0, cnt = 0;
    for (let i = 0; i < N; i++) {
      if (!covered[i]) continue;
      for (let c = 0; c < 3; c++) {
        const d = master[i * 3 + c]! - lossy[i * 3 + c]!;
        sae += Math.abs(d); sse += d * d; cnt++;
      }
    }
    comparison.selfLossy2048 = {
      mae: Number((sae / (cnt * 255)).toFixed(6)),
      psnrDb: Number((10 * Math.log10((255 * 255) / Math.max(1e-9, sse / cnt))).toFixed(3)),
    };
  }

  if (ENCODE) {
    checks.budget2048 = !!encoded['2048'] && encoded['2048'].bytes <= BUDGET['2048']!;
    checks.budget1024 = !!encoded['1024'] && encoded['1024'].bytes <= BUDGET['1024']!;
    checks.selfLossyFinite = Number.isFinite(comparison.selfLossy2048?.mae) && comparison.selfLossy2048.mae >= 0;
  }
  report.rigs[rig] = {
    exposure, bg: neutral.passes.bg[rig],
    checks,
    bakes: Object.fromEntries(Object.entries(variants).map(([v, x]) => [v, {
      manifest: x.manifestPath, bakeBytes: x.dec.bytes, bakeSha256: x.dec.sha256,
      atlas: [x.dec.width, x.dec.height],
    }])),
    luminanceCovered: {
      n: lums.length, mean: Number(mean.toFixed(6)),
      p05: Number(q(lums, 0.05).toFixed(6)), p50: Number(q(lums, 0.5).toFixed(6)), p95: Number(q(lums, 0.95).toFixed(6)),
    },
    master: { ppm: ppmPath, png: pngPath, pngBytes: readFileSync(pngPath).byteLength, sha256: sha256File(pngPath) },
    encoded, comparison,
  };
  console.log(`[composite] ${rig}: ${coveredTexels}/${N} covered, lum mean=${mean.toFixed(4)} p50=${q(lums, 0.5).toFixed(4)}` +
    (encoded['2048'] ? `; 2048 webp ${encoded['2048'].bytes} B q${encoded['2048'].quality}` : '') +
    (comparison.vsProduction ? `; vs prod corr=${comparison.vsProduction.error.corr.toFixed(3)} lum ${comparison.vsProduction.ourLumMean.toFixed(3)}/${comparison.vsProduction.productionLumMean.toFixed(3)}` : ''));
}

const reportPath = join(outDir, 'compositor-report.json');
writeFileSync(reportPath, JSON.stringify(report, null, 2) + '\n');
console.log(`[composite] report -> ${reportPath}`);
