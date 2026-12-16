// Decode and summarize Lightbaker day/night `.lbake` outputs and the committed Blender atlases.
// Requires a lightbaker checkout (JSON package + binary) via LIGHTBAKER_SRC; default is the
// clone used by exp/light-bakers: /tmp/opencode/bakers-src/lightbaker.
//
// Usage: bun scripts/experiments/sculta-lightbaker/analyze-bake.ts <work-dir> <report.json> [assets-dir]
//   <work-dir> holds desk-{day,night}.lbscene and baked/desk-{day,night}.lbake (CLI --out baked).
// Writes optional decoded diagnostics into <work-dir>/diagnostics/ and prints a compact summary.
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { zstdDecompressSync } from 'node:zlib';

const [workDir, reportPath, assetsDir = 'public/scene'] = process.argv.slice(2);
if (!workDir || !reportPath) throw new Error('usage: analyze-bake.ts <work-dir> <report.json> [assets-dir]');
const lbSrc = process.env.LIGHTBAKER_SRC ?? '/tmp/opencode/bakers-src/lightbaker';
const lb = await import(pathToFileURL(join(lbSrc, 'js/src/index.ts')).href);

const { readBake, readKtx2, decodeBC5, rgb9e5, BAKER_REVISION } = lb as any;
const pct = (sorted: Float64Array, p: number) => sorted[Math.min(sorted.length - 1, Math.max(0, Math.floor((sorted.length - 1) * p)))]!;
function stats(values: Float64Array) {
  if (!values.length) return null;
  const s = values.slice().sort();
  let sum = 0;
  for (const v of s) sum += v;
  return { n: s.length, mean: +(sum / s.length).toFixed(5), min: +s[0]!.toFixed(5), p05: +pct(s, 0.05).toFixed(5), p50: +pct(s, 0.5).toFixed(5), p95: +pct(s, 0.95).toFixed(5), max: +s[s.length - 1]!.toFixed(5) };
}
function sampleStats(values: number[]) {
  const s = values.slice().sort((a, b) => a - b);
  let sum = 0;
  for (const v of s) sum += v;
  return { n: s.length, mean: +(sum / s.length).toFixed(5), p05: +s[Math.floor((s.length - 1) * 0.05)]!.toFixed(5), p50: +s[Math.floor((s.length - 1) * 0.5)]!.toFixed(5), p95: +s[Math.floor((s.length - 1) * 0.95)]!.toFixed(5) };
}

function readLbscene(path: string) {
  const b = readFileSync(path);
  if (b.toString('latin1', 0, 4) !== 'LBSC') throw new Error(`not a scene: ${path}`);
  const len = b.readUInt32LE(8);
  const header = JSON.parse(b.toString('utf8', 12, 12 + len));
  let at = ((12 + len + 3) & ~3);
  const positions: Float32Array[] = [];
  for (const m of header.meshes) {
    const n = m.triangles * 9 * 4;
    positions.push(new Float32Array(b.buffer.slice(b.byteOffset + at, b.byteOffset + at + n)));
    at = ((at + n + 3) & ~3);
  }
  return { header, positions };
}

// Estimate the welded vertices a glTF TEXCOORD_0 export would need per receiver mesh:
// one vertex per unique (chart, world position). Lightbaker's chart affine map gives a
// chart the same UV at the same world point, while vertices on a chart seam must split.
function uvVertexEstimate(scene: any, bake: any) {
  const q = (v: number) => Math.round(v * 1e4);
  const meshes: any[] = [];
  let first = 0;
  for (let mi = 0; mi < scene.header.meshes.length; mi++) {
    const info = scene.header.meshes[mi];
    const material = scene.header.materials[info.material];
    const pos: Float32Array = scene.positions[mi];
    const tris = pos.length / 9;
    if (!material.receives) { first += tris; continue; }
    const rawPos = new Set<string>(), uvPos = new Set<string>(), chartSet = new Set<number>();
    let mapped = 0;
    for (let t = 0; t < tris; t++) {
      const chart = bake.triangleCharts[first + t]!;
      if (chart === 0xffffffff) continue;
      mapped++; chartSet.add(chart);
      for (let k = 0; k < 3; k++) {
        const p = `${q(pos[t * 9 + k * 3]!)}:${q(pos[t * 9 + k * 3 + 1]!)}:${q(pos[t * 9 + k * 3 + 2]!)}`;
        rawPos.add(p); uvPos.add(`${chart}:${p}`);
      }
    }
    meshes.push({ name: info.name, triangles: tris, mapped, charts: chartSet.size, weldedVertsBeforeUV: rawPos.size, weldedVertsWithLightmapUV: uvPos.size, uvSplitVertsAdded: uvPos.size - rawPos.size });
    first += tris;
  }
  return {
    meshes,
    totals: {
      triangles: meshes.reduce((n, m) => n + m.triangles, 0),
      charts: meshes.reduce((n, m) => n + m.charts, 0),
      weldedVertsBeforeUV: meshes.reduce((n, m) => n + m.weldedVertsBeforeUV, 0),
      weldedVertsWithLightmapUV: meshes.reduce((n, m) => n + m.weldedVertsWithLightmapUV, 0),
      uvSplitVertsAdded: meshes.reduce((n, m) => n + m.uvSplitVertsAdded, 0),
    },
  };
}

async function analyze(name: string) {
  const path = join(workDir, 'baked', `desk-${name}.lbake`);
  const bytes = readFileSync(path);
  const bake = await readBake(bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength));
  if (!bake) throw new Error(`not a bake: ${path}`);
  const scene = readLbscene(join(workDir, `desk-${name}.lbscene`));
  const direct = readKtx2(bake.direct, (b: Uint8Array) => zstdDecompressSync(b) as Uint8Array);
  const indirect = readKtx2(bake.indirect, (b: Uint8Array) => zstdDecompressSync(b) as Uint8Array);
  const { width: aw, height: ah } = direct;
  const { indirectWidth: iw, indirectHeight: ih } = bake.header.atlas;
  const bc = decodeBC5(direct.data, direct.width, direct.height);
  const words = new DataView(indirect.data.buffer, indirect.data.byteOffset, indirect.data.length);
  const validity: Uint8Array = bake.validity;
  if (validity.length !== aw * ah) throw new Error('validity size mismatch');
  const hist = [0, 0, 0, 0, 0, 0];
  let valid = 0;
  for (let i = 0; i < validity.length; i++) { hist[validity[i]!] = (hist[validity[i]!] ?? 0) + 1; if (validity[i]! > 0) valid++; }
  const ao: number[] = [], sdf: number[] = [];
  let sdfEdge = 0, aoOne = 0;
  for (let i = 0; i < aw * ah; i++) {
    if (!validity[i]) continue;
    const r = bc[i * 2]! / 255, g = bc[i * 2 + 1]! / 255;
    sdf.push(r); ao.push(g);
    if (r > 0.02 && r < 0.98) sdfEdge++;
    if (g > 0.995) aoOne++;
  }
  const gi = new Float64Array(iw * ih * 3);
  let giMax = 0, giNonZero = 0;
  let giSum = [0, 0, 0];
  for (let i = 0; i < iw * ih; i++) {
    const c = rgb9e5(words.getUint32(i * 4, true));
    for (let k = 0; k < 3; k++) { gi[i * 3 + k] = c[k]!; giSum[k] += c[k]!; giMax = Math.max(giMax, c[k]!); if (c[k]! > 0) giNonZero++; }
  }
  // Only count indirect texels that cover at least one valid direct texel (2x downscale).
  const validIndirect = new Set<number>();
  const ds = Math.max(1, Math.round(aw / iw));
  for (let y = 0; y < ah; y++) for (let x = 0; x < aw; x++) if (validity[y * aw + x]) validIndirect.add(Math.floor(y / ds) * iw + Math.floor(x / ds));
  for (let k = 0; k < 3; k++) giSum[k] = 0;
  let n = 0;
  for (const idx of validIndirect) { for (let k = 0; k < 3; k++) giSum[k] += gi[idx * 3 + k]!; n++; }
  const min = [Infinity, Infinity, Infinity], max = [-Infinity, -Infinity, -Infinity];
  const giMeans: number[] = [];
  for (const idx of validIndirect) for (let k = 0; k < 3; k++) {
    const v = gi[idx * 3 + k]!;
    min[k] = Math.min(min[k]!, v); max[k] = Math.max(max[k]!, v);
  }
  const lums: number[] = [];
  for (const idx of validIndirect) lums.push(0.2126 * gi[idx * 3]! + 0.7152 * gi[idx * 3 + 1]! + 0.0722 * gi[idx * 3 + 2]!);
  const unmapped = Array.from(bake.triangleCharts as Uint32Array).filter((c) => c === 0xffffffff).length;
  const triCount = bake.triangleCharts.length;
  const header = bake.header;
  return {
    file: path,
    fileBytes: bytes.byteLength,
    sha256: (await import('node:crypto')).createHash('sha256').update(bytes).digest('hex'),
    sceneBlake3: header.scene,
    revision: header.revision,
    baker: header.baker,
    skyIrradiance: header.skyIrradiance,
    atlas: { ...header.atlas, totalTexels: aw * ah, validTexels: valid, coverage: +(valid / (aw * ah)).toFixed(5), indirectTexels: iw * ih, validIndirectTexels: validIndirect.size, indirectCoverage: +(validIndirect.size / (iw * ih)).toFixed(5) },
    validity: {
      counts: { none: hist[0], centre: hist[1], offset: hist[2], pushed: hist[3], filled: hist[4], volume: hist[5] },
      sharesOfValid: { centre: +(hist[1]! / valid).toFixed(4), offset: +(hist[2]! / valid).toFixed(4), pushed: +(hist[3]! / valid).toFixed(4), filled: +(hist[4]! / valid).toFixed(4) },
    },
    triangles: { total: triCount, unmapped, mapped: triCount - unmapped },
    direct: {
      sdf: sampleStats(sdf),
      sdfEdgeTexels: sdfEdge,
      sdfEdgeShare: +(sdfEdge / valid).toFixed(4),
      ao: sampleStats(ao),
      aoExactOneShare: +(aoOne / valid).toFixed(4),
    },
    indirect: {
      validTexels: validIndirect.size,
      meanRgb: giSum.map((v) => +(v / Math.max(1, n)).toFixed(4)),
      minRgb: min.map((v) => +v.toFixed(4)),
      maxRgb: max.map((v) => +v.toFixed(4)),
      maxAnyChannel: +giMax.toFixed(4),
      luminance: sampleStats(Float64Array.from(lums)),
    },
    directSize: [direct.width, direct.height],
    indirectSize: [indirect.width, indirect.height],
    uvVertexEstimate: uvVertexEstimate(scene, bake),
  };
}

const report: any = { lightbaker: { src: lbSrc, bakerRevision: BAKER_REVISION }, day: await analyze('day'), night: await analyze('night') };

// Compare against the committed production Blender WebP atlases (decoded bounds only; no maps).
const manifest = JSON.parse(readFileSync(join(assetsDir, 'manifest.json'), 'utf8'));
const { execFileSync } = await import('node:child_process');
try {
  report.blenderAtlases = {};
  for (const rig of ['day', 'night'] as const) {
    report.blenderAtlases[rig] = {};
    for (const size of ['2048', '1024'] as const) {
      const file = manifest.files.atlas[rig][size];
      const path = join(assetsDir, file);
      const bytes = readFileSync(path);
      // Decode RGB8 through ImageMagick (PIL is not guaranteed in CI).
      const raw = execFileSync('magick', [path, '-depth', '8', 'rgb:-'], { maxBuffer: 64 * 1024 * 1024 });
      const dims = execFileSync('magick', ['identify', '-format', '%w %h', path], { encoding: 'utf8' }).trim().split(' ').map(Number);
      const [w, h] = dims as [number, number];
      let nonblack = 0; const lum: number[] = [];
      const sums = [0, 0, 0];
      const lin = (v: number) => (v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4);
      for (let i = 0; i < w * h; i++) {
        const r = raw[i * 3]!, g = raw[i * 3 + 1]!, b = raw[i * 3 + 2]!;
        if (r || g || b) {
          nonblack++;
          const lr = lin(r / 255), lg = lin(g / 255), lb2 = lin(b / 255);
          sums[0] += lr; sums[1] += lg; sums[2] += lb2;
          lum.push(0.2126 * lr + 0.7152 * lg + 0.0722 * lb2);
        }
      }
      lum.sort((a, b) => a - b);
      report.blenderAtlases[rig][size] = {
        file, bytes: bytes.byteLength, width: w, height: h, nonBlackShare: +(nonblack / (w * h)).toFixed(4),
        meanLinearRgb: sums.map((v) => +(v / nonblack).toFixed(4)),
        linearLuminanceP05P50P95: [0.05, 0.5, 0.95].map((p) => +lum[Math.floor((lum.length - 1) * p)]!.toFixed(5)),
        maxLinear: +lum[lum.length - 1]!.toFixed(5),
      };
    }
  }
} catch (e) {
  report.blenderAtlasesError = String(e);
}

writeFileSync(reportPath, JSON.stringify(report, null, 2) + '\n');
console.log(JSON.stringify(report, null, 2));
