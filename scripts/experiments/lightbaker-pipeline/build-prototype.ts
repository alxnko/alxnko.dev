// Deterministic prototype neutral scene (no Blender needed): floor, back wall, shadow-decal quad,
// an under-rig caster box, an emissive screen panel, a native area light and a native point light.
// Uses the same neutral schema as export-neutral.py, so the same adapter feeds Lightbaker and the
// Cycles reference. World-space metres, glTF Y-up, UV0 in glTF convention.
//
// Usage: bun scripts/experiments/lightbaker-pipeline/build-prototype.ts <out.json>
import { writeFileSync } from 'node:fs';

const out = process.argv[2];
if (!out) throw new Error('usage: build-prototype.ts <out.json>');

type V = [number, number, number];
const norm = (v: V): V => { const l = Math.hypot(...v) || 1; return [v[0] / l, v[1] / l, v[2] / l]; };
const cross = (a: V, b: V): V => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];

interface Prim {
  material: string;
  positions: number[];
  uv0?: number[];
  normals: number[];
  uvw: number[];
  room: number[];
  group: number[];
  triangleCount: number;
}

function triPrim(material: string, tris: { p: [V, V, V]; uv?: [number, number][]; room?: number; group?: number; uvw?: number }[],
  withUv: boolean, room = 0, group = 0, uvw = 1): Prim {
  const positions: number[] = [];
  const uv0: number[] = [];
  const normals: number[] = [];
  const out: Prim = { material, positions, normals, uvw: [], room: [], group: [], triangleCount: tris.length };
  if (withUv) out.uv0 = uv0;
  for (const t of tris) {
    const n = norm(cross([t.p[1][0] - t.p[0][0], t.p[1][1] - t.p[0][1], t.p[1][2] - t.p[0][2]],
      [t.p[2][0] - t.p[0][0], t.p[2][1] - t.p[0][1], t.p[2][2] - t.p[0][2]]));
    for (let i = 0; i < 3; i++) positions.push(...t.p[i]!.map((v) => Number(v.toFixed(6))));
    if (withUv) for (let i = 0; i < 3; i++) uv0.push(...(t.uv?.[i] ?? [0, 0]).map((v) => Number(v.toFixed(6))));
    normals.push(...n.map((v) => Number(v.toFixed(5))));
    out.uvw.push(t.uvw ?? uvw);
    out.room.push(t.room ?? room);
    out.group.push(t.group ?? group);
  }
  return out;
}

// Quad corners in counter-clockwise order seen from the normal side; split 0-1-2 / 0-2-3.
function quad(corners: [V, V, V, V], uvRect: [number, number, number, number], material: string, withUv: boolean, group = 0): Prim {
  const [x0, y0, x1, y1] = uvRect;
  const uv: [number, number][] = [[x0, y0], [x1, y0], [x1, y1], [x0, y1]];
  return triPrim(material, [
    { p: [corners[0], corners[1], corners[2]], uv: [uv[0]!, uv[1]!, uv[2]!] },
    { p: [corners[0], corners[2], corners[3]], uv: [uv[0]!, uv[2]!, uv[3]!] },
  ], withUv, 0, group);
}

function quadUV(corners: [V, V, V, V], uvRect: [number, number, number, number]) {
  const [x0, y0, x1, y1] = uvRect;
  return [[x0, y0], [x1, y0], [x1, y1], [x0, y1]] as [number, number][];
}

function box(center: V, size: V, material: string): Prim {
  const [cx, cy, cz] = center;
  const [sx, sy, sz] = size;
  const x0 = cx - sx / 2, x1 = cx + sx / 2, y0 = cy - sy / 2, y1 = cy + sy / 2, z0 = cz - sz / 2, z1 = cz + sz / 2;
  // outward-facing winding (verified by cross product)
  const faces: [V, V, V, V][] = [
    [[x0, y1, z1], [x1, y1, z1], [x1, y1, z0], [x0, y1, z0]], // +Y
    [[x0, y0, z0], [x1, y0, z0], [x1, y0, z1], [x0, y0, z1]], // -Y
    [[x1, y0, z0], [x1, y1, z0], [x1, y1, z1], [x1, y0, z1]], // +X
    [[x0, y1, z0], [x0, y0, z0], [x0, y0, z1], [x0, y1, z1]], // -X
    [[x0, y1, z1], [x0, y0, z1], [x1, y0, z1], [x1, y1, z1]], // +Z
    [[x0, y0, z0], [x0, y1, z0], [x1, y1, z0], [x1, y0, z0]], // -Z
  ];
  const tris = faces.flatMap((f) => [
    { p: [f[0], f[1], f[2]] as [V, V, V] },
    { p: [f[0], f[2], f[3]] as [V, V, V] },
  ]);
  return triPrim(material, tris, false, 0, 0);
}

// Receiver UV rectangles in one shared Cycles atlas [0,1]^2.
const UV_FLOOR: [number, number, number, number] = [0.02, 0.02, 0.48, 0.48];
const UV_WALL: [number, number, number, number] = [0.52, 0.02, 0.98, 0.48];
const UV_DECAL: [number, number, number, number] = [0.02, 0.52, 0.48, 0.98];

const floorPrim = quad(
  [[-1, 0, -1], [-1, 0, 1], [1, 0, 1], [1, 0, -1]] as [V, V, V, V],
  UV_FLOOR, 'floor', true, 0,
);
const wallPrim = quad(
  [[-1, 0, -1], [1, 0, -1], [1, 2, -1], [-1, 2, -1]] as [V, V, V, V],
  UV_WALL, 'wall', true, 0,
);
const decalPrim = quad(
  [[-0.2, 0.002, -0.7], [-0.2, 0.002, 0.2], [0.8, 0.002, 0.2], [0.8, 0.002, -0.7]] as [V, V, V, V],
  UV_DECAL, 'shadow', true, 0.5,
);
const screenPrim = quad(
  [[-0.75, 0.75, -0.55], [0.25, 0.75, -0.55], [0.25, 1.35, -0.55], [-0.75, 1.35, -0.55]] as [V, V, V, V],
  [0, 0, 1, 1], 'screen', false, 0,
);

const material = (name: string, albedo: number[], hex: string | null = null) => ({ name, albedo, baseHex: hex, emission: [0, 0, 0] });

const neutral = {
  version: 1,
  prototype: true,
  source: { generator: 'scripts/experiments/lightbaker-pipeline/build-prototype.ts' },
  coordinateSystem: 'gltf-y-up',
  units: 'meters',
  materials: {
    floor: material('floor', [0.55, 0.5, 0.44]),
    wall: material('wall', [0.78, 0.76, 0.7]),
    shadow: material('shadow', [1, 1, 1]),
    screen: material('screen', [0, 0, 0]),
    occluder: material('occluder', [0.35, 0.35, 0.35]),
  },
  nodes: [
    {
      name: 'floor', kind: 'receiver', receiver: true, casts: true, underRig: false, movingNoCast: false,
      parent: null, uv0: true, primitives: [floorPrim], uvwWeights: { min: 1, max: 1, mean: 1, faces: 2 },
    },
    {
      name: 'wall', kind: 'receiver', receiver: true, casts: true, underRig: false, movingNoCast: false,
      parent: null, uv0: true, primitives: [wallPrim], uvwWeights: { min: 1, max: 1, mean: 1, faces: 2 },
    },
    {
      name: 'shadow_floor', kind: 'decal', receiver: true, casts: false, underRig: false, movingNoCast: false,
      parent: null, uv0: true, primitives: [decalPrim],
      decal: { group: 0.5, axes: 'floor', rect: [-0.2, 0.8, -0.7, 0.2], axesGltf: 'xz', rectGltf: [-0.2, 0.8, -0.7, 0.2], ramp: [1, 1, 1, 1] },
    },
    {
      name: 'rig_box', kind: 'aux', receiver: false, casts: true, underRig: true, movingNoCast: false,
      parent: null, uv0: false, primitives: [box([0.28, 0.24, -0.35], [0.42, 0.48, 0.38], 'occluder')],
    },
    {
      name: 'screen_panel', kind: 'aux', receiver: false, casts: true, underRig: true, movingNoCast: false,
      parent: null, uv0: false, primitives: [screenPrim],
    },
  ],
  rigs: {
    day: {
      sun: { direction: norm([0.55, 0.7, 0.45]) as V, radiusDeg: 0.6, irradiance: [3.2, 3.0, 2.7] },
      sky: {
        zenith: [0.18, 0.22, 0.3], horizon: [0.18, 0.22, 0.3], ground: [0.18, 0.22, 0.3],
      },
      skyUniform: [0.18, 0.22, 0.3],
      lights: [
        {
          name: 'fill_area', kind: 'area', position: [0.85, 1.55, -0.1],
          normal: norm([-0.55, -1.0, 0.15]) as V, width: 0.7, height: 0.45,
          energy: 60, color: [1.0, 0.95, 0.88], shape: 'RECTANGLE',
        },
        {
          name: 'practical_point', kind: 'point', position: [0.75, 1.05, 0.35],
          energy: 3.0, color: [1.0, 0.85, 0.7], radius: 0.05,
        },
      ],
      materialEmission: { screen: [2.2, 2.0, 1.7] },
      exposure: 1.1,
    },
    night: {
      sun: { direction: [0, 1, 0], radiusDeg: 0.5, irradiance: [0, 0, 0] },
      sky: { zenith: [0, 0, 0], horizon: [0, 0, 0], ground: [0, 0, 0] },
      skyUniform: [0, 0, 0],
      lights: [
        { name: 'fill_area', kind: 'area', position: [0.55, 1.1, 0.25], normal: norm([-0.35, -1.0, -0.1]) as V, width: 0.5, height: 0.3, energy: 6, color: [0.55, 0.65, 1.0] },
        { name: 'practical_point', kind: 'point', position: [0.75, 1.05, 0.35], energy: 0.5, color: [1.0, 0.85, 0.7], radius: 0.05 },
      ],
      materialEmission: { screen: [1.5, 1.4, 1.2] },
      exposure: 3.0,
    },
  },
  passes: {
    exposure: { day: 1.1, night: 3.0 },
    bg: { day: '#e9e8e4', night: '#0a0a0b' },
    ao: { samples: 128, reach: 0.1, strength: 0.6 },
    fade: { center: [-0.25, 0.95, 0.15], axes: [2, 1.3, 1.6], coordinateSystem: 'gltf-y-up', f0: { day: 0.62, night: 0.42 }, f1: { day: 1.05, night: 0.98 } },
    decal: { strength: 1.0, ramp: 0.15, extZ: 0.004 },
    denoise: { production: 'oidnDenoise -f RTLightmap', device: 'cuda' },
    groups: { static: 0, floor: 0.5, wall: 0.75, rig: 1.0 },
    moving: [],
    pos: { offset: 4.0, scale: 8.0 },
    uvRects: { floor: UV_FLOOR, wall: UV_WALL, shadow_floor: UV_DECAL },
  },
};

writeFileSync(out, JSON.stringify(neutral, null, 2) + '\n');
console.log(`[prototype] wrote ${out} (${JSON.stringify(neutral).length} B)`);
