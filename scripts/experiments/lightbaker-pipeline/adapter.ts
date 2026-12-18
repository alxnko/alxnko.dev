// Neutral-scene adapter: feeds the same production-derived scene contract to Lightbaker (.lbscene)
// and to the Cycles reference job. Neither production assets nor scene/ scripts are modified.
//
// Usage:
//   bun scripts/experiments/lightbaker-pipeline/adapter.ts lb \
//     --neutral <neutral.json> --rig day|night --out-dir <dir> [--variant full|room]
//     [--texels-per-meter 352] [--tile-size 6] [--chart-angle 66] [--padding 2]
//     [--atlas-width 4096] [--indirect-downscale 2] [--sun-samples 16] [--ao-rays 128]
//     [--ao-reach 0.10] [--ao-strength 0.6] [--ao-lift <m>] [--ao-falloff <exp>]
//     [--ao-validity moved|surface] [--sdf-radius 3] [--gi-rays 768]
//     [--bounces 3] [--gi-reach 8] [--inside-share 0.25] [--gi-filter 2]
//     [--point-mode emissive-cube|omit] [--area-radiance-scale 1]
//   bun scripts/experiments/lightbaker-pipeline/adapter.ts cycles \
//     --neutral <neutral.json> --rig day|night --out-dir <dir> [--variant full|room]
//     [--samples 64] [--ao-samples 64] [--device GPU|CPU] [--denoise on|off] [--passes diffuse,ao,color,pos,flag,nrm]
//   options can also come from LB_* env vars (e.g. LB_BOUNCES=1).
import { createHash } from 'node:crypto';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { basename, join, resolve as resolvePath } from 'node:path';
import { pointCubeFaces } from './lib.ts';

type Vec3 = [number, number, number];
type Rgb = [number, number, number];

interface Prim {
  material: string;
  positions: number[];
  uv0?: number[];
  normals: number[];
  uvw: number[];
  room: number[];
  group: number[];
  legcol?: number[];
  triangleCount: number;
}
interface NeutralNode {
  name: string;
  kind: 'receiver' | 'decal' | 'aux';
  receiver: boolean;
  casts: boolean;
  underRig: boolean;
  movingNoCast: boolean;
  parent: string | null;
  primitives: Prim[];
  uv0: boolean;
  decal?: { group: number; axes: string; rect: number[]; ramp: number[] };
  uvwWeights?: { min: number; max: number; mean: number; faces: number };
}
interface MaterialDef { name: string; albedo: Rgb; baseHex: string | null; emission: Rgb }
interface LightDef {
  name: string; kind: 'sun' | 'area' | 'point';
  direction?: Vec3; radiusDeg?: number; irradiance?: Rgb;
  position?: Vec3; normal?: Vec3; width?: number; height?: number;
  energy?: number; color?: Rgb; radius?: number; shape?: string;
}
interface Neutral {
  version: number;
  source: Record<string, unknown>;
  coordinateSystem: string;
  units: string;
  materials: Record<string, MaterialDef>;
  nodes: NeutralNode[];
  rigs: Record<string, {
    sun: { direction: Vec3; radiusDeg: number; irradiance: Rgb };
    sky: { zenith: Rgb; horizon: Rgb; ground: Rgb };
    skyUniform: Rgb;
    lights: LightDef[];
    materialEmission: Record<string, Rgb>;
    exposure: number;
  }>;
  passes: Record<string, any>;
  prototype?: boolean;
}

const args = process.argv.slice(2);
const cmd = args[0];
const flags: Record<string, string> = {};
for (let i = 1; i < args.length; i++) {
  if (args[i]!.startsWith('--')) {
    const key = args[i]!.slice(2);
    const next = args[i + 1];
    flags[key] = next && !next.startsWith('--') ? next : 'true';
    if (next && !next.startsWith('--')) i++;
  }
}
const arg = (k: string, env: string | undefined, d: number) =>
  Number(flags[k] ?? (env ? process.env[env] : undefined) ?? d);
const argStr = (k: string, d: string) => flags[k] ?? d;
if (!cmd || !['lb', 'cycles'].includes(cmd) || !flags.neutral || !flags.rig || !flags['out-dir']) {
  throw new Error('usage: adapter.ts lb|cycles --neutral <json> --rig day|night --out-dir <dir> [options]');
}

const neutralPath = resolvePath(flags.neutral!);
const neutral = JSON.parse(readFileSync(neutralPath, 'utf8')) as Neutral;
const rigName = flags.rig!;
const rig = neutral.rigs[rigName];
if (!rig) throw new Error(`neutral scene has no rig ${rigName}`);
const variant = argStr('variant', 'full');
if (variant !== 'full' && variant !== 'room' && variant !== 'wall') throw new Error(`unknown variant ${variant}`);
const outDir = resolvePath(flags['out-dir']!);
const neutralSha = createHash('sha256').update(readFileSync(neutralPath)).digest('hex');
const round = (v: number, n = 6) => Number(v.toFixed(n));
const lerp3 = (a: Vec3, b: Vec3, t: number): Vec3 => [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t, a[2] + (b[2] - a[2]) * t];
const add3 = (a: Vec3, b: Vec3): Vec3 => [a[0] + b[0], a[1] + b[1], a[2] + b[2]];
const sub3 = (a: Vec3, b: Vec3): Vec3 => [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
const mul3 = (a: Vec3, s: number): Vec3 => [a[0] * s, a[1] * s, a[2] * s];
const dot3 = (a: Vec3, b: Vec3) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
const cross3 = (a: Vec3, b: Vec3): Vec3 => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
const norm3 = (a: Vec3): Vec3 => { const l = Math.hypot(...a) || 1; return [a[0] / l, a[1] / l, a[2] / l]; };

function tangentFrame(n: Vec3): [Vec3, Vec3] {
  const ref: Vec3 = Math.abs(n[1]) > 0.9 ? [1, 0, 0] : [0, 1, 0];
  const a = norm3(cross3(ref, n));
  const b = norm3(cross3(n, a));
  return [a, b];
}

interface ResolvedMaterial { name: string; albedo: Rgb; emission: Rgb; receives: boolean; casts: boolean; opacity: number }
interface ResolvedMesh {
  name: string; node: string; material: string; kind: NeutralNode['kind'];
  positions: Float32Array; triangles: number;
  uvw: number[]; room: number[]; group: number[]; legcol?: number[];
}
interface ResolvedLightPanel { name: string; sourceLight: string; kind: 'area' | 'point-cube'; emission: Rgb; center: Vec3; triangles: number }

function resolveScene() {
  const materials: ResolvedMaterial[] = [];
  const matIndex = new Map<string, number>();
  const meshes: ResolvedMesh[] = [];
  const panels: ResolvedLightPanel[] = [];
  const skipped: { name: string; reason: string }[] = [];

  const addMaterial = (m: ResolvedMaterial) => {
    const key = `${m.name}|${m.albedo.join(',')}|${m.emission.join(',')}|${m.receives}|${m.casts}|${m.opacity}`;
    if (matIndex.has(key)) return matIndex.get(key)!;
    const idx = materials.length;
    materials.push(m);
    matIndex.set(key, idx);
    return idx;
  };

  for (const node of neutral.nodes) {
    // Room/wall variants mirror bake.py hide_rig_from_rays: rig meshes stop casting/bouncing;
    // screens keep emitting; non-rig screens/LEDs and the room stay visible. The wall pass
    // additionally strips `legcol` faces (scene/bake.py::strip_faces(me, "legcol")).
    const hiddenInRoom = variant !== 'full' && node.underRig && !node.name.startsWith('screen_');
    const casts = hiddenInRoom ? false : node.casts;
    const receives = node.receiver;
    for (const prim of node.primitives) {
      const baseMat = neutral.materials[prim.material] ?? { name: prim.material, albedo: [0.5, 0.5, 0.5] as Rgb, baseHex: null, emission: [0, 0, 0] as Rgb };
      // In the room pass, hidden rig meshes stop emitting too (production hide_rig_from_rays
      // disables all ray visibility flags on non-screen rig objects).
      const rigEmission = receives || hiddenInRoom ? ([0, 0, 0] as Rgb) : (rig.materialEmission[prim.material] ?? baseMat.emission);
      const mat = addMaterial({
        name: prim.material,
        albedo: baseMat.albedo,
        emission: rigEmission,
        receives,
        casts,
        opacity: 1,
      });
      const name = node.primitives.length > 1 ? `${node.name}::${prim.material}` : node.name;
      let positions = prim.positions;
      let uvw = prim.uvw, room = prim.room, group = prim.group;
      let triangles = prim.triangleCount;
      if (variant === 'wall' && prim.legcol) {
        const kept = prim.legcol.map((v, t) => (v > 0.5 ? -1 : t)).filter((t) => t >= 0);
        if (kept.length !== prim.triangleCount) {
          const p9: number[] = [];
          for (const t of kept) p9.push(...prim.positions.slice(t * 9, t * 9 + 9));
          positions = p9;
          uvw = kept.map((t) => prim.uvw[t]!);
          room = kept.map((t) => prim.room[t]!);
          group = kept.map((t) => prim.group[t]!);
          triangles = kept.length;
        }
      }
      if (triangles > 0) {
        meshes.push({
          name, node: node.name, material: prim.material, kind: node.kind,
          positions: new Float32Array(positions),
          triangles,
          uvw, room, group,
        });
        (meshes[meshes.length - 1] as any).materialIndex = mat;
      }
    }
  }

  // Native Lightbaker lights: sun + sky; area/point converted to emissive geometry because the
  // Lightbaker scene schema has no area or point light (only one sun, sky, and downward strip lamps).
  for (const l of rig.lights) {
    if (l.kind === 'area') {
      const n = norm3(l.normal!);
      const [a, b] = tangentFrame(n);
      const w = l.width!, h = l.height!;
      const p = l.position!;
      const hw = w / 2, hh = h / 2;
      const c = [
        add3(p, add3(mul3(a, -hw), mul3(b, -hh))),
        add3(p, add3(mul3(a, hw), mul3(b, -hh))),
        add3(p, add3(mul3(a, hw), mul3(b, hh))),
        add3(p, add3(mul3(a, -hw), mul3(b, hh))),
      ];
      const scale = arg('area-radiance-scale', 'LB_AREA_RADIANCE_SCALE', 1);
      // Lambertian emitter total power P over area A: radiance L = P / (A * pi).
      const radiance = mul3(l.color! as Vec3, (l.energy! / (w * h * Math.PI)) * scale);
      const positions = new Float32Array([
        ...c[0]!, ...c[1]!, ...c[2]!,
        ...c[0]!, ...c[2]!, ...c[3]!,
      ]);
      const matName = `__light_${l.name}`;
      const mat = addMaterial({ name: matName, albedo: [0, 0, 0], emission: radiance, receives: false, casts: true, opacity: 1 });
      meshes.push({
        name: matName, node: matName, material: matName, kind: 'aux',
        positions, triangles: 2, uvw: [1, 1], room: [0, 0], group: [0, 0],
      });
      (meshes[meshes.length - 1] as any).materialIndex = mat;
      panels.push({ name: matName, sourceLight: l.name, kind: 'area', emission: radiance, center: p, triangles: 2 });
    } else if (l.kind === 'point') {
      const mode = argStr('point-mode', 'emissive-cube');
      if (mode === 'omit') {
        skipped.push({ name: l.name, reason: 'point light omitted (Lightbaker has no point light; --point-mode omit)' });
        continue;
      }
      if (mode !== 'emissive-cube') throw new Error(`unknown point-mode ${mode}`);
      const half = arg('point-half-size', 'LB_POINT_HALF_SIZE', 0.03);
      const s = half;
      const p = l.position!;
      // Outward-facing winding (cross-product verified; same face order as build-prototype.ts box).
      const faces = pointCubeFaces(p, s);
      const pos: number[] = [];
      for (const f of faces) {
        pos.push(...f[0]!, ...f[1]!, ...f[2]!, ...f[0]!, ...f[2]!, ...f[3]!);
      }
      const area = 6 * (2 * s) ** 2;
      const radiance = mul3(l.color! as Vec3, l.energy! / (area * Math.PI));
      const matName = `__point_${l.name}`;
      const mat = addMaterial({ name: matName, albedo: [0, 0, 0], emission: radiance, receives: false, casts: true, opacity: 1 });
      meshes.push({
        name: matName, node: matName, material: matName, kind: 'aux',
        positions: new Float32Array(pos), triangles: 12, uvw: new Array(12).fill(1), room: new Array(12).fill(0), group: new Array(12).fill(0),
      });
      (meshes[meshes.length - 1] as any).materialIndex = mat;
      panels.push({ name: matName, sourceLight: l.name, kind: 'point-cube', emission: radiance, center: p, triangles: 12 });
    }
  }

  return { materials, meshes, panels, skipped };
}

if (cmd === 'lb') {
  const resolved = resolveScene();
  const lm = {
    texelsPerMeter: arg('texels-per-meter', 'LB_TEXELS_PER_METER', 352),
    tileSize: arg('tile-size', 'LB_TILE_SIZE', 6),
    chartAngleDeg: arg('chart-angle', 'LB_CHART_ANGLE', 66),
    padding: Math.round(arg('padding', 'LB_PADDING', 2)),
    atlasWidth: Math.round(arg('atlas-width', 'LB_ATLAS_WIDTH', 4096)),
    indirectDownscale: Math.round(arg('indirect-downscale', 'LB_INDIRECT_DOWNSCALE', 2)),
  };
  const bake: Record<string, unknown> = {
    sunSamples: Math.round(arg('sun-samples', 'LB_SUN_SAMPLES', 16)),
    aoRays: Math.round(arg('ao-rays', 'LB_AO_RAYS', 128)),
    aoReach: arg('ao-reach', 'LB_AO_REACH', 0.1),
    aoStrength: arg('ao-strength', 'LB_AO_STRENGTH', 0.6),
    aoFloor: arg('ao-floor', 'LB_AO_FLOOR', 0.0),
    aoContrast: arg('ao-contrast', 'LB_AO_CONTRAST', 1),
    sdfRadius: arg('sdf-radius', 'LB_SDF_RADIUS', 3),
    giRays: Math.round(arg('gi-rays', 'LB_GI_RAYS', 768)),
    giBounces: Math.round(arg('bounces', 'LB_BOUNCES', 3)),
    giReach: arg('gi-reach', 'LB_GI_REACH', 8),
    insideShare: arg('inside-share', 'LB_INSIDE_SHARE', 0.25),
    giFilter: Math.round(arg('gi-filter', 'LB_GI_FILTER', 2)),
  };
  // Optional AO semantics fields: emitted only when requested so default scenes stay compatible
  // with the pinned upstream schema (deny_unknown_fields).
  if (flags['ao-lift'] !== undefined || process.env.LB_AO_LIFT !== undefined) {
    bake.aoLift = arg('ao-lift', 'LB_AO_LIFT', 0.01);
  }
  if (flags['ao-falloff'] !== undefined || process.env.LB_AO_FALLOFF !== undefined) {
    bake.aoFalloff = arg('ao-falloff', 'LB_AO_FALLOFF', 2);
  }
  const aoValidity = flags['ao-validity'] ?? process.env.LB_AO_VALIDITY;
  if (aoValidity !== undefined) {
    if (aoValidity !== 'moved' && aoValidity !== 'surface') throw new Error(`unknown ao-validity ${aoValidity}`);
    bake.aoValidity = aoValidity;
  }
  const header = {
    sun: { direction: rig.sun.direction, radiusDeg: rig.sun.radiusDeg, irradiance: rig.sun.irradiance },
    sky: rig.sky,
    materials: resolved.materials.map((m) => ({
      name: m.name, albedo: m.albedo, emission: m.emission, receives: m.receives, casts: m.casts, opacity: m.opacity,
    })),
    meshes: resolved.meshes.map((m) => ({
      name: m.name, material: (m as any).materialIndex, triangles: m.triangles,
    })),
    lightmap: lm,
    bake,
    user: {
      experiment: 'alxnko.dev lightbaker-pipeline',
      neutralSha256: neutralSha,
      rig: rigName,
      variant,
      source: neutral.source,
      lights: resolved.panels,
      unsupportedLights: resolved.skipped,
      // Lightbaker ignores these: recorded here to prove the contract gap.
      uvContract: { uv0Ignored: true, weightedUvsIgnored: true, note: 'charts are generated from triangle adjacency' },
    },
  };
  const align4 = (n: number) => (n + 3) & ~3;
  const head = new TextEncoder().encode(JSON.stringify(header));
  let size = align4(12 + head.length);
  for (const m of resolved.meshes) size = align4(size + m.positions.byteLength);
  const out = new Uint8Array(size);
  const dv = new DataView(out.buffer);
  out.set([0x4c, 0x42, 0x53, 0x43]);
  dv.setUint32(4, 1, true);
  dv.setUint32(8, head.length, true);
  out.set(head, 12);
  let at = align4(12 + head.length);
  for (const m of resolved.meshes) {
    const bytes = new Uint8Array(m.positions.buffer, m.positions.byteOffset, m.positions.byteLength);
    out.set(bytes, at);
    at = align4(at + bytes.byteLength);
  }
  mkdirSync(outDir, { recursive: true });
  const scenePath = join(outDir, `desk-${rigName}${variant === 'full' ? '' : '-' + variant}.lbscene`);

  writeFileSync(scenePath, out);

  // Manifest consumed by analyze-passes.ts / decals.ts: per-mesh triangle attributes in scene order.
  const manifest = {
    version: 1,
    neutral: neutralPath,
    neutralSha256: neutralSha,
    rig: rigName,
    variant,
    scene: scenePath,
    sceneBytes: out.byteLength,
    sceneSha256: createHash('sha256').update(out).digest('hex'),
    settings: { lightmap: lm, bake },
    materials: resolved.materials,
    meshes: resolved.meshes.map((m, i) => ({
      index: i, name: m.name, node: m.node, material: m.material, kind: m.kind,
      triangles: m.triangles, materialIndex: (m as any).materialIndex,
      uvw: m.uvw, room: m.room, group: m.group,
    })),
    lightPanels: resolved.panels,
    skipped: resolved.skipped,
    uvLimits: {
      uv0Consumed: false,
      weightedUvsConsumed: false,
      nodesWithUv0: neutral.nodes.filter((n) => n.uv0).map((n) => n.name),
      nodesWithWeightedUv: neutral.nodes.filter((n) => n.uvwWeights).map((n) => ({ name: n.name, ...n.uvwWeights })),
      reproduction: 'Lightbaker scene.rs has no UV input field (deny_unknown_fields) and layout.rs charts from triangle adjacency + world-space texelsPerMeter; scene position array has only xyz.',
    },
  };
  const manifestPath = join(outDir, `lb-manifest-${rigName}${variant === 'full' ? '' : '-' + variant}.json`);
  writeFileSync(manifestPath, JSON.stringify(manifest, null, 2) + '\n');
  console.log(`[adapter] ${rigName}/${variant}: ${resolved.meshes.length} meshes, ${resolved.meshes.reduce((n, m) => n + m.triangles, 0)} tris, ${resolved.materials.length} materials -> ${scenePath} (${out.byteLength} B)`);
  console.log(`[adapter] light panels: ${resolved.panels.map((p) => `${p.name}(${p.kind})`).join(', ') || 'none'}; skipped: ${resolved.skipped.map((s) => s.name).join(', ') || 'none'}`);
} else {
  // Cycles reference job. Cycles keeps native area/point lights (real production power/size/colour)
  // so mismatches against the Lightbaker emissive-panel conversion are measured, not hidden.
  const resolved = resolveScene();
  const passes = argStr('passes', 'diffuse').split(',').map((s) => s.trim()).filter(Boolean);
  const job = {
    version: 1,
    neutral: neutralPath,
    neutralSha256: neutralSha,
    outputDir: outDir,
    rig: rigName,
    variant,
    samples: Math.round(arg('samples', 'CYCLES_SAMPLES', 64)),
    aoSamples: Math.round(arg('ao-samples', 'CYCLES_AO_SAMPLES', arg('samples', 'CYCLES_SAMPLES', 64))),
    device: argStr('device', process.env.CYCLES_DEVICE ?? 'GPU'),
    denoise: argStr('denoise', 'on'),
    denoiser: argStr('denoiser', 'RTLightmap'),
    passes,
    resolution: Math.round(arg('resolution', 'CYCLES_RESOLUTION', 512)),
    bounces: Math.round(arg('bounces', 'CYCLES_BOUNCES', 4)),
    ao: { reach: arg('ao-reach', undefined, neutral.passes.ao.reach), strength: arg('ao-strength', undefined, neutral.passes.ao.strength) },
    movingNoCast: neutral.passes.moving ?? [],
    materialEmission: rig.materialEmission,
    materialAlbedo: Object.fromEntries(Object.entries(neutral.materials).map(([k, v]) => [k, v.albedo])),
    // room/wall hide_rig_from_rays hides non-screen rig geometry from rays and stops casting; it stays
    // present only for receiver baking (desk surface itself is a receiver in rig space).
    hideRigFromRays: variant !== 'full',
    stripLegcol: variant === 'wall',
    lightPanels: resolved.panels,
    skippedLights: resolved.skipped,
  };
  mkdirSync(outDir, { recursive: true });
  const jobPath = join(outDir, `cycles-${rigName}${variant === 'full' ? '' : '-' + variant}.json`);
  writeFileSync(jobPath, JSON.stringify(job, null, 2) + '\n');
  console.log(`[adapter] cycles job ${rigName}/${variant}: samples=${job.samples} device=${job.device} denoise=${job.denoise} passes=${passes.join(',')} -> ${jobPath}`);
}
