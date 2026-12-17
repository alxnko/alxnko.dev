// AO parity diagnostic: compare a Lightbaker bake's raw AO against a Cycles AO PFM on the
// production floor/back-wall world grids, split by Lightbaker texel validity and an independent
// geometric coverage test, and report best 2-parameter calibrations.
// Usage:
//   bun scripts/experiments/lightbaker-pipeline/ao-parity.ts \
//     --neutral <neutral.json> --manifest <lb-manifest.json> --bake <bake.lbake> \
//     --cycles-ao <cycles-ao.pfm> [--out <ao-parity.json>] [--label <name>]
import { readFileSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';
import {
  coveredAlongRay, decodeBake, errorStats, lbRawOcclusion, lbUvAtBary, readLbscene, readPfm,
  sampleArray, sampleCyclesPfm, sampleSurfaceGrid, type Rgb, type Vec3,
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
for (const req of ['neutral', 'manifest', 'bake', 'cycles-ao']) {
  if (!flags[req]) throw new Error(`--${req} is required`);
}
const neutral = JSON.parse(readFileSync(resolve(flags.neutral!), 'utf8'));
const manifest = JSON.parse(readFileSync(resolve(flags.manifest!), 'utf8'));
const dec = await decodeBake(resolve(flags.bake!));
const scene = readLbscene(manifest.scene);
const cyAo = readPfm(resolve(flags['cycles-ao']!));
const W = 64, H = 64;
const aoReach = Number(manifest.settings?.bake?.aoReach ?? 0.1);

interface AoPixel {
  lb: number; cy: number; validity: number; covered: boolean; world: Vec3;
}
interface SurfaceResult {
  n: number; mae: number; rmse: number; bias: number; p95: number; corr: number;
  lbMean: number; cyMean: number;
  validityCounts: Record<string, number>; covered: number; lbInvalid: number;
  calibration: {
    linearRaw: { a: number; b: number; error: ReturnType<typeof errorStats> };
    occlusionGain: { gain: number; error: ReturnType<typeof errorStats> };
    occlusionPower: { gain: number; exponent: number; r2: number; error: ReturnType<typeof errorStats> };
  };
}

function summarize(pixels: AoPixel[]): SurfaceResult | null {
  if (!pixels.length) return null;
  const gray = (v: number[]): Rgb[] => v.map((x) => [x, x, x]);
  const lb = pixels.map((p) => p.lb), cy = pixels.map((p) => p.cy);
  const error = errorStats(gray(lb), gray(cy));
  const validityCounts: Record<string, number> = {};
  for (const p of pixels) validityCounts[String(p.validity)] = (validityCounts[String(p.validity)] ?? 0) + 1;
  // calibration fits on all pixels of this subset
  const n = pixels.length;
  const ml = lb.reduce((s, v) => s + v, 0) / n, mc = cy.reduce((s, v) => s + v, 0) / n;
  let cov = 0, vv = 0;
  for (let i = 0; i < n; i++) { cov += (lb[i]! - ml) * (cy[i]! - mc); vv += (lb[i]! - ml) ** 2; }
  const a = vv > 0 ? cov / vv : 0, b = mc - a * ml;
  const occLb = lb.map((v) => Math.max(0, 1 - v)), occCy = cy.map((v) => Math.max(0, 1 - v));
  let num = 0, den = 0;
  for (let i = 0; i < n; i++) { num += occLb[i]! * occCy[i]!; den += occLb[i]! * occLb[i]!; }
  const gain = den > 0 ? num / den : 0;
  // log-log power fit on epsilon-clamped occlusion
  const eps = 1e-4;
  let sx = 0, sy = 0, sxx = 0, sxy = 0, syy = 0;
  for (let i = 0; i < n; i++) {
    const x = Math.log(Math.max(eps, occLb[i]!)), y = Math.log(Math.max(eps, occCy[i]!));
    sx += x; sy += y; sxx += x * x; sxy += x * y; syy += y * y;
  }
  const dxx = n * sxx - sx * sx, dyy = n * syy - sy * sy, dxy = n * sxy - sx * sy;
  const exponent = dxx > 0 ? dxy / dxx : 0;
  const pGain = Math.exp((sy - exponent * sx) / n);
  const pR2 = dxx > 1e-12 && dyy > 1e-12 ? (dxy * dxy) / (dxx * dyy) : 0;
  const map = (fn: (i: number) => number) => errorStats(gray(pixels.map((_, i) => fn(i))), gray(cy));
  return {
    n, mae: error.mae, rmse: error.rmse, bias: error.bias, p95: error.p95, corr: error.corr,
    lbMean: Number(ml.toFixed(6)), cyMean: Number(mc.toFixed(6)),
    validityCounts, covered: pixels.filter((p) => p.covered).length,
    lbInvalid: pixels.filter((p) => p.validity !== 1).length,
    calibration: {
      linearRaw: { a: Number(a.toFixed(4)), b: Number(b.toFixed(4)), error: map((i) => Math.max(0, Math.min(1, a * lb[i]! + b))) },
      occlusionGain: { gain: Number(gain.toFixed(4)), error: map((i) => Math.max(0, Math.min(1, 1 - gain * (1 - lb[i]!)))) },
      occlusionPower: {
        gain: Number(pGain.toFixed(4)), exponent: Number(exponent.toFixed(4)), r2: Number(pR2.toFixed(4)),
        error: map((i) => Math.max(0, Math.min(1, 1 - pGain * Math.pow(Math.max(0, 1 - lb[i]!), exponent)))),
      },
    },
  };
}

function analyzeSurface(
  label: string, mat: string, ia: 0 | 1 | 2, ib: 0 | 1 | 2,
  a0: number, a1: number, b0: number, b1: number, normal: Vec3, filterTri?: (t: number) => boolean,
) {
  const grid = sampleSurfaceGrid(neutral, 'static', mat, ia, ib, a0, a1, b0, b1, W, H, filterTri) ?? [];
  const mi = manifest.meshes.findIndex((m: any) => m.node === 'static' && m.material === mat);
  if (mi < 0) throw new Error(`mesh static::${mat} not found in manifest`);
  const pixels: AoPixel[] = [];
  for (const s of grid) {
    const uv = lbUvAtBary(dec, scene, mi, s.tri, s.bary);
    if (!uv) continue;
    const ix = Math.min(dec.width - 1, Math.max(0, Math.floor(uv[0] * dec.width)));
    const iy = Math.min(dec.height - 1, Math.max(0, Math.floor(uv[1] * dec.height)));
    const stored = sampleArray(dec.bc, dec.width, dec.height, 2, 1, uv[0], uv[1]) / 255;
    const lb = lbRawOcclusion(stored, manifest.settings.bake);
    const cy = sampleCyclesPfm(cyAo, s.uv[0], s.uv[1])[0];
    const validity = dec.validity[iy * dec.width + ix]!;
    const covered = coveredAlongRay(neutral, 'static', mat, s.world, normal, aoReach);
    pixels.push({ lb, cy, validity, covered, world: s.world });
  }
  const visible = pixels.filter((p) => !p.covered);
  const hidden = pixels.filter((p) => p.covered);
  const visibleNotInvalid = pixels.filter((p) => !p.covered && p.validity === 1);
  const hiddenOrInvalid = pixels.filter((p) => p.covered || p.validity !== 1);
  const bins: any[] = [];
  for (const [lo, hi] of [[0, 0.2], [0.2, 0.5], [0.5, 0.8], [0.8, 0.95], [0.95, 1.01]]) {
    const sel = visible.filter((p) => p.cy >= lo && p.cy < hi);
    if (!sel.length) continue;
    bins.push({
      cyRange: [lo, hi], n: sel.length,
      lbMean: Number((sel.reduce((s, p) => s + p.lb, 0) / sel.length).toFixed(5)),
      cyMean: Number((sel.reduce((s, p) => s + p.cy, 0) / sel.length).toFixed(5)),
    });
  }
  // Post-hoc spatial quadrants of the same grids (diagnostic partition; no calibration is used for reported errors).
  const am = (a0 + a1) / 2, bm = (b0 + b1) / 2;
  const regionDefs: [string, [number, number], [number, number], (p: AoPixel) => boolean][] = [
    ['lowLow', [a0, am], [b0, bm], (p) => p.world[ia] < am && p.world[ib] < bm],
    ['lowHigh', [a0, am], [bm, b1], (p) => p.world[ia] < am && p.world[ib] >= bm],
    ['highLow', [am, a1], [b0, bm], (p) => p.world[ia] >= am && p.world[ib] < bm],
    ['highHigh', [am, a1], [bm, b1], (p) => p.world[ia] >= am && p.world[ib] >= bm],
  ];
  const regions: Record<string, any> = {};
  for (const [name, a, b, pred] of regionDefs) {
    const rp = pixels.filter(pred);
    regions[name] = {
      bounds: { a, b },
      all: summarize(rp),
      visible: summarize(rp.filter((p) => !p.covered)),
      hidden: summarize(rp.filter((p) => p.covered)),
    };
  }
  return {
    surface: label,
    axes: [ia, ib],
    all: summarize(pixels),
    visible: summarize(visible),
    visibleLbValid: summarize(visibleNotInvalid),
    hidden: summarize(hidden),
    hiddenOrLbInvalid: summarize(hiddenOrInvalid),
    hiddenOverlap: pixels.filter((p) => p.covered && p.validity !== 1).length,
    visibleBinsByCyclesAo: bins,
    regions,
  };
}

const nodeByName = new Map<string, any>(neutral.nodes.map((n: any) => [n.name, n]));
const wallPrim = nodeByName.get('static')!.primitives.find((p: any) => p.material === 'wall');
const result = {
  label: flags.label ?? null,
  manifest: resolve(flags.manifest!),
  bake: resolve(flags.bake!),
  bakeSha256: dec.sha256,
  bakeBytes: dec.bytes,
  cyclesAo: resolve(flags['cycles-ao']!),
  bakeSettings: manifest.settings?.bake ?? null,
  surfaces: {
    floor: analyzeSurface('floor', 'floor', 0, 2, -1.0, 1.15, -0.15, 0.75, [0, 1, 0]),
    wall: analyzeSurface('wall', 'wall', 0, 1, -1.0, 1.15, 0.15, 1.75, [0, 0, 1],
      (t: number) => [0, 1, 2].every((k) => Math.abs(wallPrim.positions[t * 9 + k * 3 + 2]! - (-0.35)) <= 1e-4)),
  },
};
if (flags.out) writeFileSync(resolve(flags.out), JSON.stringify(result, null, 2) + '\n');
for (const key of ['floor', 'wall'] as const) {
  const s = result.surfaces[key]!;
  for (const subset of ['all', 'visible', 'visibleLbValid', 'hidden'] as const) {
    const m = s[subset];
    if (!m) continue;
    console.log(`[ao-parity] ${key}/${subset}: n=${m.n} MAE=${m.mae} bias=${m.bias} p95=${m.p95} corr=${m.corr} lb=${m.lbMean} cy=${m.cyMean} covered=${m.covered} lbInvalid=${m.lbInvalid}`);
  }
  const v = s.visible;
  if (v) console.log(`[ao-parity] ${key}/visible calibration: gain=${v.calibration.occlusionGain.gain} (MAE ${v.calibration.occlusionGain.error.mae}) power=${v.calibration.occlusionPower.gain}*occ^${v.calibration.occlusionPower.exponent} R2=${v.calibration.occlusionPower.r2} (MAE ${v.calibration.occlusionPower.error.mae}) linear (MAE ${v.calibration.linearRaw.error.mae})`);
}
