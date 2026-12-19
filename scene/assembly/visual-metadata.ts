// Blender-free visual-metadata prototype for the Sculta experiment.
// bun scene/assembly/visual-metadata.ts --raw desk-raw.glb --spec desk.spec.json --out visual-metadata.json
//
// Provides the compositor-facing pieces that geometry alone cannot carry yet:
//  - per-part weighted lightmap atlas allocation prototype (surface area x build.py `uvw` weight,
//    deterministic shelf packing into the Lightbaker experiment 4096x3580 atlas; production
//    bake.py uses square 4096x4096 masters, finalize.py ships 2048x2048/1024x1024; NOT a unwrap),
//  - radial fan-blade averaging and shadow-decal content math ported from scene/bake.py,
//  - self-describing metadata + exact remaining gaps for the day/night atlas compositor.
import { readFileSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { NodeIO } from '@gltf-transform/core';
import { ALL_EXTENSIONS } from '@gltf-transform/extensions';
import { dequantize } from '@gltf-transform/functions';
import { MeshoptDecoder } from 'meshoptimizer';
import { Matrix4, Vector3 } from 'three';
import { worldMatrices, type Spec } from './lib';

// Experiment/Lightbaker atlas dimensions; production bake.py masters are square 4096x4096
// and finalize.py downsizes them to 2048x2048 and 1024x1024.
export const ATLAS = { width: 4096, height: 3580, marginPx: 2, targetCoverage: 0.4 } as const;

export const BLADE_REFS = {
  step: 0.0015,
  faceRule: 'dot(normal, fanAxis) > 0.5 -> front(2), < -0.5 -> back(0), else rim(1)',
  note: 'radial_average() in scene/bake.py: average light over equal-radius bins per facing; no pass arrays exist in this geometry-only experiment',
} as const;

export const AXIAL_REFS = {
  mode: 'axisymmetric-average',
  nodes: ['cat_head', 'cat_tail'],
  axis: [0, 0, 1],
  grid: { dr: 0.003, dz: 0.003, dn: 0.24, nr: 0.24, smooth: 1 },
  note: 'scene/bake.py::axial_average() (nearest-bin variant; bake.py now interpolates) averages baked light/AO over rotation-invariant (radius, axial, normal axial/radial) bins for yawing cat head/tail; 4D box smoothing is zero-padded (no bin wrap) and no static-pose shadow band rotates with the part',
} as const;

export const DECAL_REFS = {
  strength: 1.0,
  rampWidth: 0.15,
  blurRadius: 3,
  extendDownBelowZ: 0.004,
  extendDownSourceZ: [0.006, 0.03],
  encoding: 'srgb(power(1 - dark, 1 / 2.2))',
  denominator: { shadow_floor: 'room light', shadow_wall: 'legcol-stripped wall light' },
  fade: {
    center: [-0.25, -0.15, 0.95],
    axes: [2.0, 1.6, 1.3],
    f0: { day: 0.62, night: 0.42 },
    f1: { day: 1.05, night: 0.98 },
  },
} as const;

const R = Math.PI / 180;

function clamp01(x: number): number {
  return Math.min(1, Math.max(0, x));
}

export function smoothstep(e0: number, e1: number, x: number): number {
  const t = clamp01((x - e0) / (e1 - e0));
  return t * t * (3 - 2 * t);
}

/**
 * Exact port of scene/bake.py::radial_average. `light` is channel-major or interleaved?
 * Flattened as [sample0_ch0..chN, sample1_ch0..chN] (channels = 1 or 3, matching the bake's
 * (H, W, C) array). Positions/normals are 3 floats per sample; sel is 1 byte per sample.
 */
export function radialAverageLight(
  light: Float32Array,
  channels: number,
  pos: Float32Array,
  nrm: Float32Array,
  sel: Uint8Array,
  hub: number[],
  axis: number[],
  step = BLADE_REFS.step,
): Float32Array {
  const n = sel.length;
  const out = new Float32Array(light);
  const ax = axis.slice();
  const al = Math.hypot(ax[0], ax[1], ax[2]) || 1;
  ax[0] /= al; ax[1] /= al; ax[2] /= al;
  const sums = new Map<string, Float64Array>();
  const cnts = new Map<string, number>();
  const keys: string[] = new Array(n);
  for (let i = 0; i < n; i++) {
    if (!sel[i]) continue;
    const px = pos[i * 3] - hub[0];
    const py = pos[i * 3 + 1] - hub[1];
    const pz = pos[i * 3 + 2] - hub[2];
    const along = px * ax[0] + py * ax[1] + pz * ax[2];
    const dx = px - along * ax[0], dy = py - along * ax[1], dz = pz - along * ax[2];
    const rad = Math.hypot(dx, dy, dz);
    const f = nrm[i * 3] * ax[0] + nrm[i * 3 + 1] * ax[1] + nrm[i * 3 + 2] * ax[2];
    const face = f > 0.5 ? 2 : f < -0.5 ? 0 : 1;
    const key = `${Math.floor(rad / step)}:${face}`;
    keys[i] = key;
    let s = sums.get(key);
    if (!s) { s = new Float64Array(channels); sums.set(key, s); }
    for (let c = 0; c < channels; c++) s[c] += light[i * channels + c];
    cnts.set(key, (cnts.get(key) ?? 0) + 1);
  }
  for (let i = 0; i < n; i++) {
    if (!sel[i]) continue;
    const key = keys[i];
    const s = sums.get(key)!;
    const cnt = cnts.get(key)!;
    for (let c = 0; c < channels; c++) out[i * channels + c] = s[c] / Math.max(cnt, 1);
  }
  return out;
}

/**
 * Port of the NEAREST-BIN version of scene/bake.py::axial_average (bake.py now interpolates the bin field; this experimental port does not yet): rotation-invariant light/AO for a part rotating
 * about an axis through `pivot`. Samples are binned by (radius, axial coord, normal axial
 * component, normal radial component), relative to the per-selection radial/axial minima as
 * in bake.py, and averaged over those invariant bins with a zero-padded 4D box smoothing
 * radius (neighbour bins outside the grid contribute nothing, matching Python np.pad).
 * Yawing the part cannot carry a static light/shadow band.
 */
export function axialAverageLight(
  light: Float32Array,
  channels: number,
  pos: Float32Array,
  nrm: Float32Array,
  sel: Uint8Array,
  pivot: number[],
  axis: number[],
  dr = 0.003,
  dz = 0.003,
  dn = 0.24,
  smooth = 1,
  nrDim = dn,
): Float32Array {
  const n = sel.length;
  const out = new Float32Array(light);
  const ax = axis.slice();
  const al = Math.hypot(ax[0], ax[1], ax[2]) || 1;
  ax[0] /= al; ax[1] /= al; ax[2] /= al;
  const nbN = Math.round(2 / dn);
  const nbR = Math.round(2 / nrDim);
  const invDn = 1 / dn;
  const invNr = 1 / nrDim;
  const radial = new Float64Array(n);
  const axial = new Float64Array(n);
  const nAxial = new Float64Array(n);
  const nRadial = new Float64Array(n);
  const selected: number[] = [];
  let r0 = Infinity, z0 = Infinity;
  for (let i = 0; i < n; i++) {
    if (!sel[i]) continue;
    const px = pos[i * 3] - pivot[0], py = pos[i * 3 + 1] - pivot[1], pz = pos[i * 3 + 2] - pivot[2];
    const z = px * ax[0] + py * ax[1] + pz * ax[2];
    const rx = px - z * ax[0], ry = py - z * ax[1], rz = pz - z * ax[2];
    const r = Math.hypot(rx, ry, rz);
    const invR = r > 1e-9 ? 1 / r : 0;
    const nx = nrm[i * 3], ny = nrm[i * 3 + 1], nz0 = nrm[i * 3 + 2];
    const nz = nx * ax[0] + ny * ax[1] + nz0 * ax[2];
    const nr = (nx * rx + ny * ry + nz0 * rz) * invR;
    radial[i] = r;
    axial[i] = z;
    nAxial[i] = nz;
    nRadial[i] = nr;
    selected.push(i);
    if (r < r0) r0 = r;
    if (z < z0) z0 = z;
  }
  if (!selected.length) return out;
  const bins = new Map<string, { sums: Float64Array; cnt: number }>();
  const idx4: [number, number, number, number][] = new Array(n);
  for (const i of selected) {
    const ri = Math.floor((radial[i] - r0) / dr);
    const zi = Math.floor((axial[i] - z0) / dz);
    const nzi = Math.min(nbN, Math.max(0, Math.floor((nAxial[i] + 1) * invDn)));
    const nri = Math.min(nbR, Math.max(0, Math.floor((nRadial[i] + 1) * invNr)));
    const key = `${ri},${zi},${nzi},${nri}`;
    idx4[i] = [ri, zi, nzi, nri];
    let b = bins.get(key);
    if (!b) { b = { sums: new Float64Array(channels), cnt: 0 }; bins.set(key, b); }
    b.cnt++;
    for (let c = 0; c < channels; c++) b.sums[c] += light[i * channels + c];
  }
  const fetch = (key: string) => bins.get(key);
  for (const i of selected) {
    const [ri, zi, nzi, nri] = idx4[i];
    const acc = new Float64Array(channels);
    let cnt = 0;
    for (let di = -smooth; di <= smooth; di++) for (let dj = -smooth; dj <= smooth; dj++)
      for (let dk = -smooth; dk <= smooth; dk++) for (let dl = -smooth; dl <= smooth; dl++) {
        if (ri + di < 0 || zi + dj < 0 || nzi + dk < 0 || nzi + dk > nbN || nri + dl < 0 || nri + dl > nbR) continue;
        const b = fetch(`${ri + di},${zi + dj},${nzi + dk},${nri + dl}`);
        if (!b) continue;
        cnt += b.cnt;
        for (let c = 0; c < channels; c++) acc[c] += b.sums[c];
      }
    if (!cnt) continue;
    for (let c = 0; c < channels; c++) out[i * channels + c] = acc[c] / cnt;
  }
  return out;
}

/** scene/bake.py::fade_at (Blender Z-up world coordinates). */
export function fadeAt(p: number[], rig: 'day' | 'night'): number {
  const F = DECAL_REFS.fade;
  const d = Math.sqrt(
    ((p[0] - F.center[0]) / F.axes[0]) ** 2 +
    ((p[1] - F.center[1]) / F.axes[1]) ** 2 +
    ((p[2] - F.center[2]) / F.axes[2]) ** 2,
  );
  return smoothstep(F.f0[rig], F.f1[rig], d);
}

export type DecalAxes = 'xy' | 'xz';
export type DecalRect = [number, number, number, number];

/** Per-sample border fade (1 inside, 0 on each fading border), scene/bake.py decal_values ramp. */
export function decalRamp(
  pos: Float32Array,
  rect: DecalRect,
  axes: DecalAxes,
  flags: number[],
  ramp = DECAL_REFS.rampWidth,
): Float32Array {
  const n = pos.length / 3;
  const out = new Float32Array(n);
  const [a0, a1, b0, b1] = rect;
  const ia = 0, ib = axes === 'xy' ? 1 : 2;
  for (let i = 0; i < n; i++) {
    const pa = pos[i * 3 + ia], pb = pos[i * 3 + ib];
    const dists = [pa - a0, a1 - pa, pb - b0, b1 - pb];
    let dist = Infinity;
    for (let k = 0; k < 4; k++) if (flags[k]) dist = Math.min(dist, dists[k]);
    out[i] = smoothstep(0, ramp, dist);
  }
  return out;
}

/** scene/bake.py::box_blur over valid samples only: toroidal convolution of value*valid and valid weights. */
export function boxBlurValid(
  img: Float32Array,
  valid: Uint8Array,
  width: number,
  height: number,
  r: number,
  channels = 1,
): Float32Array {
  const n = width * height;
  let a = new Float32Array(img.length);
  let w = new Float32Array(n);
  for (let i = 0; i < n; i++) {
    w[i] = valid[i] ? 1 : 0;
    for (let c = 0; c < channels; c++) a[i * channels + c] = img[i * channels + c] * w[i];
  }
  for (const axis of [0, 1] as const) {
    const nextA = new Float32Array(a.length);
    const nextW = new Float32Array(n);
    const sums = new Float64Array(channels);
    for (let y = 0; y < height; y++) {
      for (let x = 0; x < width; x++) {
        sums.fill(0);
        let ws = 0;
        for (let k = -r; k <= r; k++) {
          const yy = axis === 0 ? (y + k + height) % height : y;
          const xx = axis === 1 ? (x + k + width) % width : x;
          const idx = yy * width + xx;
          ws += w[idx];
          for (let c = 0; c < channels; c++) sums[c] += a[idx * channels + c];
        }
        const o = y * width + x;
        nextW[o] = ws;
        for (let c = 0; c < channels; c++) nextA[o * channels + c] = sums[c];
      }
    }
    a = nextA;
    w = nextW;
  }
  const out = new Float32Array(img.length);
  for (let i = 0; i < n; i++) {
    for (let c = 0; c < channels; c++) {
      out[i * channels + c] = valid[i] ? a[i * channels + c] / Math.max(w[i], 1e-6) : img[i * channels + c];
    }
  }
  return out;
}

/** scene/bake.py decal_values scalar path: ratio -> ramp/fade darkening -> sRGB display texel. */
export function decalRatio(litWith: number, litWithout: number, eps: number): number {
  return Math.min(1, Math.max(0, (litWith + eps) / (litWithout + eps)));
}

export function srgb(c: number): number {
  const x = clamp01(c);
  return x <= 0.0031308 ? x * 12.92 : 1.055 * Math.pow(x, 1 / 2.4) - 0.055;
}

export function decalContentValue(
  ratio: number,
  ramp: number,
  fade: number,
  strength = DECAL_REFS.strength,
): number {
  const dark = (1 - clamp01(ratio)) * strength * clamp01(ramp) * clamp01(fade);
  return srgb(Math.pow(clamp01(1 - dark), 1 / 2.2));
}

// Production build.py face `uvw` weights. Names follow the generator's part names;
// unmatched parts keep build.py's default 1.0.
const WEIGHT_RULES: [RegExp, number][] = [
  [/^desk_top$/, 2.0],
  [/^foot_/, 0.6], [/^levelers$/, 0.3], [/^lower_/, 0.6], [/^upper_/, 0.8],
  [/^collar_/, 0.4], [/^rail_/, 0.5], [/^crossbar$/, 0.4], [/^motor_/, 0.3], [/^tray_/, 0.3],
  [/^paddle$/, 1.2], [/^paddle_btns$/, 6.0], [/^plab_/, 6.0],
  [/^ls_pad_/, 0.6], [/^ls_/, 1.4],
  [/^lap_vent/, 5.0], [/^(lap_base|lid)$/, 2.0], [/^(lap_|touchpad|hinge|lid_panel)/, 1.4],
  [/^mon_panel$/, 2.0], [/^mon_back$/, 1.2], [/^mon_led$/, 0.2], [/^stand_neck$/, 1.0],
  [/^stand_base$/, 0.9], [/^stand_bracket$/, 0.8],
  [/^kbd_case$/, 1.3], [/^kbd_/, 1.1], [/^(knob_plate|knobs_small|knob_big)$/, 1.1],
  [/^pad$/, 1.4], [/^mouse_/, 1.2],
  [/^gp_body$/, 1.6], [/^gp_/, 1.2],
  [/^fan_blade_/, 0.9], [/^fan_/, 1.3],
  [/^cat_body$/, 2.2], [/^cat_rump$/, 2.2], [/^cat_chest$/, 2.2], [/^cat_paw_/, 2.2],
  [/^cat_head$/, 2.4], [/^cat_ear_/, 2.4], [/^cat_tail$/, 1.6],
  [/^hp_/, 1.1],
  [/^slide\d+_(fin|eye_|pfin_|tail)/, 2.0], [/^slide\d+_/, 0.9],
  [/^srv_(slots|slot\d+|bayh.*|power)$/, 4.0], [/^srv_/, 0.6],
  [/^floor$|^wall_/, 1.0], [/^rev_/, 0.12], [/^(wf_|ws)/, 0.4], [/^sill$/, 0.4],
  [/^radiator_fins$/, 0.35], [/^rad_pipe_/, 0.25], [/^skirt_/, 0.3], [/^socket$/, 0.4],
  [/^sock_h_/, 0.1], [/^conduit$/, 0.35], [/^clips$/, 0.2],
];

export function partLightmapWeight(name: string): number {
  for (const [re, w] of WEIGHT_RULES) if (re.test(name)) return w;
  return 1.0;
}

export type AtlasItem = { name: string; target: string; areaM2: number; weight: number; weightedArea: number };
export type AtlasRect = AtlasItem & { x: number; y: number; w: number; h: number; areaPx: number };

/** Deterministic shelf pack into [0,W]x[0,H]. One square block per source part (metadata prototype). */
export function packAtlas(items: AtlasItem[], width = ATLAS.width, height = ATLAS.height, margin = ATLAS.marginPx) {
  const totalWeighted = items.reduce((s, it) => s + it.weightedArea, 0);
  if (totalWeighted <= 0) throw new Error('packAtlas: no weighted area');
  let scale = Math.sqrt((ATLAS.targetCoverage * width * height) / totalWeighted);
  for (let attempt = 0; attempt < 200; attempt++) {
    const order = items
      .map((it, idx) => ({ it, idx, side: Math.sqrt(it.weightedArea) * scale }))
      .sort((a, b) => b.side - a.side || a.it.name.localeCompare(b.it.name));
    const placed: AtlasRect[] = [];
    let x = margin, y = margin, rowH = 0;
    let ok = true;
    for (const entry of order) {
      const side = entry.side;
      const w = Math.ceil(side), h = Math.ceil(side);
      if (x + w > width - margin) { x = margin; y += rowH; rowH = 0; }
      if (y + h > height - margin) { ok = false; break; }
      placed.push({
        ...entry.it,
        x, y, w, h,
        areaPx: w * h,
      });
      x += w + margin;
      rowH = Math.max(rowH, h);
    }
    if (ok) {
      placed.sort((a, b) => a.name.localeCompare(b.name));
      const used = placed.reduce((s, r) => s + r.areaPx, 0);
      return {
        width, height, marginPx: margin,
        scalePxPerSqrtM2: +scale.toFixed(4),
        coverage: +(used / (width * height)).toFixed(6),
        rects: placed,
      };
    }
    scale *= 0.97;
  }
  throw new Error('packAtlas: failed to fit');
}

export function meshArea(positions: ArrayLike<number>, indices: ArrayLike<number> | null, m: Matrix4): number {
  const a = new Vector3(), b = new Vector3(), c = new Vector3();
  const ab = new Vector3(), ac = new Vector3();
  const count = indices ? indices.length : positions.length / 3;
  let area = 0;
  for (let t = 0; t + 2 < count; t += 3) {
    const i0 = indices ? indices[t] : t + 0, i1 = indices ? indices[t + 1] : t + 1, i2 = indices ? indices[t + 2] : t + 2;
    a.set(positions[i0 * 3], positions[i0 * 3 + 1], positions[i0 * 3 + 2]).applyMatrix4(m);
    b.set(positions[i1 * 3], positions[i1 * 3 + 1], positions[i1 * 3 + 2]).applyMatrix4(m);
    c.set(positions[i2 * 3], positions[i2 * 3 + 1], positions[i2 * 3 + 2]).applyMatrix4(m);
    ab.subVectors(b, a); ac.subVectors(c, a);
    area += ab.cross(ac).length() * 0.5;
  }
  return area;
}

async function main() {
  const arg = (name: string) => {
    const i = process.argv.indexOf(`--${name}`);
    return i >= 0 ? process.argv[i + 1] : undefined;
  };
  const rawPath = arg('raw'), specPath = arg('spec'), outPath = arg('out');
  if (!rawPath || !specPath || !outPath) {
    throw new Error('usage: visual-metadata.ts --raw desk-raw.glb --spec desk.spec.json --out visual-metadata.json');
  }
  const spec = JSON.parse(readFileSync(specPath, 'utf8')) as Spec;
  const atlasTargets = new Set(
    Object.entries(spec.nodes).filter(([, n]) => n.kind === 'mesh' && n.uv === 'atlas').map(([n]) => n),
  );
  const partTarget = new Map<string, string>();
  for (const [target, parts] of Object.entries(spec.assembly.sourceMap)) {
    if (atlasTargets.has(target)) for (const p of parts) partTarget.set(p, target);
  }

  await MeshoptDecoder.ready;
  const io = new NodeIO().registerExtensions(ALL_EXTENSIONS).registerDependencies({ 'meshopt.decoder': MeshoptDecoder });
  const doc = await io.read(rawPath);
  await doc.transform(dequantize());
  const root = doc.getRoot();
  const parent = new Map<object, object>();
  for (const n of root.listNodes()) for (const c of n.listChildren()) parent.set(c, n);
  const world = (n: any): Matrix4 => {
    const m = new Matrix4().fromArray(n.getMatrix());
    const p = parent.get(n);
    return p ? world(p as any).clone().multiply(m) : m;
  };

  const items: AtlasItem[] = [];
  for (const n of root.listNodes()) {
    const name = n.getName();
    const target = partTarget.get(name);
    const mesh = n.getMesh();
    if (!target || !mesh) continue;
    const m = world(n);
    let area = 0;
    for (const prim of mesh.listPrimitives()) {
      const pa = prim.getAttribute('POSITION');
      if (!pa) continue;
      const ia = prim.getIndices();
      area += meshArea(pa.getArray()!, ia ? ia.getArray()! : null, m);
    }
    const weight = partLightmapWeight(name);
    items.push({
      name, target,
      areaM2: +area.toFixed(8),
      weight,
      weightedArea: +(area * weight).toFixed(8),
    });
  }
  items.sort((a, b) => a.name.localeCompare(b.name));
  const layout = packAtlas(items);

  const decalNode = (name: string) => {
    const ex = (spec.nodes[name]?.extras ?? {}) as Record<string, unknown>;
    return {
      rect: ex.decal_rect,
      axes: ex.decal_axes,
      ramp: ex.decal_ramp,
      strength: ex.shadow_decal,
      parent: spec.nodes[name]?.parent ?? null,
    };
  };
  const bladesNode = spec.nodes.fan_blades;
  const bladesWorld = worldMatrices(spec).get('fan_blades')!;
  const bladesHub = new Vector3(0, 0, 0).applyMatrix4(bladesWorld);
  const bladesAxis = new Vector3(0, 0, 1).transformDirection(bladesWorld);
  const r6 = (v: Vector3) => [+v.x.toFixed(6), +v.y.toFixed(6), +v.z.toFixed(6)];
  const meta = {
    version: 1,
    generator: 'scene/assembly/visual-metadata.ts',
    atlas: {
      width: layout.width, height: layout.height, marginPx: layout.marginPx,
      sizeBasis: 'Lightbaker experiment atlas 4096x3580; production bake.py uses square 4096 master and finalize.py ships 2048/1024',
      method: 'one square block per source part, weighted by surface area x build.py uvw weight, deterministic shelf pack',
      targetCoverage: ATLAS.targetCoverage,
      coverage: layout.coverage,
      scalePxPerSqrtM2: layout.scalePxPerSqrtM2,
      partCount: items.length,
      areaBasis: 'Sculta triangle area; closed room slabs include hidden back faces while production room planes are single-sided',
      totalAreaM2: +items.reduce((s, it) => s + it.areaM2, 0).toFixed(6),
      totalWeightedArea: +items.reduce((s, it) => s + it.weightedArea, 0).toFixed(6),
      exactGap: 'not a per-triangle LSCM/seam UV unwrap; rects are part-level allocation metadata, no UVs written to the GLB',
      rects: layout.rects.map((r) => ({
        name: r.name, target: r.target,
        weight: r.weight,
        areaM2: r.areaM2,
        rectPx: [r.x, r.y, r.w, r.h],
        rectUv: [+(r.x / layout.width).toFixed(6), +(r.y / layout.height).toFixed(6),
          +(r.w / layout.width).toFixed(6), +(r.h / layout.height).toFixed(6)],
      })),
    },
    rotatingCat: {
      ...AXIAL_REFS,
      exactGap: 'pass light/pos/normal arrays are not produced by the Sculta geometry stage; axialAverageLight() is ready and tested for the compositor',
    },
    blades: {
      node: 'fan_blades',
      parent: bladesNode?.parent ?? null,
      nodeTranslation: bladesNode?.translation ?? null,
      axisLocal: [0, 0, 1],
      worldHub: r6(bladesHub),
      worldAxis: r6(bladesAxis),
      ...BLADE_REFS,
      exactGap: 'pass light/pos/normal arrays are not produced by the Sculta geometry stage; radialAverageLight() is ready and tested for the compositor',
    },
    decals: {
      shadow_floor: decalNode('shadow_floor'),
      shadow_wall: decalNode('shadow_wall'),
      ...DECAL_REFS,
      windowFade: { day: +fadeAt([-1.52, -0.40, 1.45], 'day').toFixed(4), night: +fadeAt([-1.52, -0.40, 1.45], 'night').toFixed(4) },
      exactGap: 'no baked with/room/wall radiance passes, no per-texel decal content written to the production atlas format; ratio/ramp/blur/encode functions are tested',
    },
  };
  writeFileSync(resolve(outPath), JSON.stringify(meta, null, 2) + '\n');
  console.log(JSON.stringify({
    out: outPath,
    parts: items.length,
    coverage: layout.coverage,
    atlas: [layout.width, layout.height],
    totalWeightedArea: meta.atlas.totalWeightedArea,
  }, null, 1));
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) await main();
