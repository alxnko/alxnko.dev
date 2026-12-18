// Extract the versioned scene contract skeleton from the production scene assets.
// bun scene/assembly/extract-spec.ts public/scene/manifest.json public/scene/desk.98d1b91b.glb scene/assembly/desk.spec.json
// Reads the hashed production GLB only to measure contract-node local bounds and
// TRS/hierarchy; it writes no production files.
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { NodeIO } from '@gltf-transform/core';
import { ALL_EXTENSIONS } from '@gltf-transform/extensions';
import { dequantize } from '@gltf-transform/functions';
import { MeshoptDecoder } from 'meshoptimizer';
import { Matrix4, Vector3 } from 'three';
import type { Spec, SpecNode, Vec3 } from './lib';

const [manifestPath, glbPath, outPath] = process.argv.slice(2);
if (!manifestPath || !glbPath || !outPath) throw new Error('usage: extract-spec.ts manifest.json desk.glb out.spec.json');

const manifest = JSON.parse(readFileSync(manifestPath, 'utf8'));
const repoRoot = resolve(import.meta.dir, '..', '..');
const partsPath = resolve(repoRoot, 'scene/sculta/desk.parts.json');
if (!existsSync(partsPath)) throw new Error(`missing parts map: ${partsPath}`);
const partsMap = JSON.parse(readFileSync(partsPath, 'utf8')) as {
  sourceMap: Record<string, string[]>;
  ignored: string[];
  runtimeTiles?: Record<string, number[][]>;
};
const buf = readFileSync(glbPath);
const jsonLen = buf.readUInt32LE(12);
const gltf = JSON.parse(buf.subarray(20, 20 + jsonLen).toString('utf8'));

await MeshoptDecoder.ready;
const io = new NodeIO().registerExtensions(ALL_EXTENSIONS).registerDependencies({ 'meshopt.decoder': MeshoptDecoder });
const doc = await io.read(glbPath);
await doc.transform(dequantize());
const root = doc.getRoot();
const docNodes = new Map(root.listNodes().map((n) => [n.getName(), n]));

function boundsLocal(name: string) {
  const geo = docNodes.get(`${name}__geo`);
  const mesh = geo?.getMesh();
  if (!geo || !mesh) return undefined;
  const m = new Matrix4().fromArray(geo.getMatrix());
  const min: Vec3 = [Infinity, Infinity, Infinity];
  const max: Vec3 = [-Infinity, -Infinity, -Infinity];
  const p = new Vector3();
  for (const prim of mesh.listPrimitives()) {
    const attr = prim.getAttribute('POSITION');
    if (!attr) continue;
    const arr = attr.getArray()!;
    const elem = attr.getElementSize();
    for (let i = 0; i < arr.length; i += elem) {
      p.set(arr[i], arr[i + 1], arr[i + 2]).applyMatrix4(m);
      min[0] = Math.min(min[0], p.x); min[1] = Math.min(min[1], p.y); min[2] = Math.min(min[2], p.z);
      max[0] = Math.max(max[0], p.x); max[1] = Math.max(max[1], p.y); max[2] = Math.max(max[2], p.z);
    }
  }
  const r = (v: number) => +v.toFixed(5);
  return { min: min.map(r) as Vec3, max: max.map(r) as Vec3 };
}

// Contract nodes are the named glTF nodes; geometry lives in `<name>__geo` after optimize.ts.
const parent = new Map<number, number>();
gltf.nodes.forEach((n: any, i: number) => (n.children ?? []).forEach((c: number) => parent.set(c, i)));
const contractIdx = gltf.nodes.map((n: any, i: number) => ({ n, i })).filter(({ n }: any) => !n.name.endsWith('__geo'));

const UV_KIND: Record<string, string> = {
  screen_laptop: 'screen', screen_monitor: 'screen', fan_display: 'screen',
  ring_glow: 'sky', window_sky: 'sky',
  kbd_glow: 'flat', laptop_kbd_glow: 'flat',
};
const nodes: Record<string, SpecNode> = {};
const cameras: Record<string, Record<string, unknown>> = {};

for (const { n, i } of contractIdx as { n: any; i: number }[]) {
  const name: string = n.name;
  const parentNode = parent.has(i) ? gltf.nodes[parent.get(i)!] : null;
  const parentName = parentNode && !parentNode.name.endsWith('__geo') ? parentNode.name : null;
  const geo = gltf.nodes.find((x: any) => x.name === `${name}__geo` && x.mesh !== undefined);
  const prim = geo ? gltf.meshes[geo.mesh].primitives[0] : undefined;
  const role: string | undefined = prim ? gltf.materials[prim.material]?.name : undefined;
  const attrs: string[] = prim ? Object.keys(prim.attributes) : [];
  const kind: SpecNode['kind'] = n.camera !== undefined ? 'camera' : prim ? 'mesh' : 'group';
  const uv = kind === 'mesh'
    ? (UV_KIND[name] ?? (role === 'baked' || role === 'shadow' ? 'atlas' : 'none'))
    : undefined;
  const node: SpecNode = { parent: parentName, kind };
  if (n.translation) node.translation = n.translation;
  if (n.rotation) node.rotation = n.rotation;
  if (n.scale) node.scale = n.scale;
  if (kind === 'mesh') {
    node.material = role;
    node.attributes = attrs;
    node.uv = uv as SpecNode['uv'];
    const b = boundsLocal(name);
    if (b) node.boundsLocal = b;
  }
  if (n.extras) {
    node.extras = n.extras;
  }
  if (kind === 'camera') {
    const cam = gltf.cameras[n.camera];
    const cname: string = cam.name ?? name;
    node.camera = cname;
    cameras[cname] = {
      node: name,
      parent: parentName,
      type: cam.type,
      perspective: cam.perspective,
      ...(n.translation ? { translation: n.translation } : {}),
      ...(n.rotation ? { rotation: n.rotation } : {}),
      ...(n.scale ? { scale: n.scale } : {}),
    };
  }
  nodes[name] = node;
}

const TEXTURE_ROLE: Record<string, string> = {
  baked: 'atlas', shadow: 'atlas', screen: 'runtime-canvas', ring: 'runtime-tint',
  glow: 'runtime-tint', led: 'runtime-tint', hit: 'none (invisible raycast proxy)', sky: 'procedural-sky',
};
const materials: Spec['materials'] = {};
for (const m of gltf.materials ?? []) {
  materials[m.name] = {
    unlit: !!m.extensions?.KHR_materials_unlit,
    alphaMode: m.alphaMode ?? 'OPAQUE',
    textureRole: TEXTURE_ROLE[m.name] ?? 'unknown',
  };
}

const sourceMap: Record<string, string[]> = {};
for (const [target, names] of Object.entries(partsMap.sourceMap)) {
  if (target === 'ignored') continue;
  sourceMap[target] = names;
}

const ignoredSourceParts: string[] = partsMap.ignored ?? [];

const runtimeGenerators: Record<string, Record<string, unknown>> = {
  screen_laptop: { shape: 'quad', from: 'screenLaptop', uvMapping: 'screen' },
  screen_monitor: { shape: 'curvedStrip', from: 'screenMonitor', segments: 48, uvMapping: 'screen' },
  fan_display: { shape: 'quad', plane: 'XY', uvMapping: 'screen' },
  ring_glow: { shape: 'quad', plane: 'XY', uvMapping: 'sky' },
  window_sky: { shape: 'quad', plane: 'YZ', uvMapping: 'sky' },
  kbd_glow: { shape: 'tiles', axis: 'XZ', uvMapping: 'flat', tiles: partsMap.runtimeTiles?.kbd_glow ?? [] },
  laptop_kbd_glow: { shape: 'tiles', axis: 'XZ', uvMapping: 'flat', tiles: partsMap.runtimeTiles?.laptop_kbd_glow ?? [] },
  shadow_floor: { shape: 'quad', plane: 'XZ', uvMapping: 'none', note: 'atlas UV rect comes from bake; omitted here' },
  shadow_wall: { shape: 'quad', plane: 'XY', uvMapping: 'none', note: 'atlas UV rect comes from bake; omitted here' },
};
for (const name of Object.keys(nodes)) {
  if (!nodes[name] || nodes[name].kind !== 'mesh') continue;
  if (sourceMap[name as keyof typeof sourceMap] || runtimeGenerators[name]) continue;
  if (name.startsWith('hit_')) runtimeGenerators[name] = { shape: 'box', proxy: false };
  else if (name.startsWith('led_')) runtimeGenerators[name] = { shape: 'box', proxy: true, note: 'box proxy for LED extents' };
  else throw new Error(`no source or generator for contract mesh node ${name}`);
}

const spec: Spec & Record<string, unknown> = {
  specVersion: 1,
  name: 'alxnko.dev desk scene contract skeleton',
  generatedFrom: {
    manifest: 'public/scene/manifest.json',
    glb: `public/scene/${manifest.files.glb}`,
    manifestVersion: manifest.version,
  },
  dimensions: {
    units: 'm',
    axes: manifest.axes,
    deskBase: manifest.deskBase,
    presets: manifest.presets,
    range: manifest.range,
    step: manifest.step,
    fanAxis: manifest.fanAxis,
  },
  materials,
  nodes,
  cameras,
  textures: {
    atlas: {
      uvSet: 'TEXCOORD_0',
      encoding: manifest.axes.uvAtlas,
      files: manifest.files.atlas,
    },
    screens: manifest.screens,
    runtime: {
      screen: 'CanvasTexture per manifest.screens; flipY=false; standard glTF UVs (v=0 top)',
      sky: 'procedural window shader; UV v=0 bottom-left in room view',
      skyNode: 'window_sky / ring_glow: stored (0,0)=bottom-left; vUv.y=up',
      ring: 'emissive runtime tint (no texture)',
      glow: 'additive runtime tint; ring_glow uses UV radial glow; keyboard glows flat UV',
      led: 'emissive runtime tint',
      hit: 'invisible raycast proxy',
      shadow: 'multiply decal sampled from day/night atlas',
    },
  },
  runtimeGenerators,
  assembly: {
    sourceMap,
    ignoredSourceParts,
    coverageNotes: {
      static: 'room/floor/walls/window recess+frame/sill/radiator/skirting/socket/conduit, lower legs/feet/levelers, server body/front/ears/bays/slots/power and slides are modelled; atlas UVs missing',
      desk_baked: 'desk frame/tray/paddle+buttons, laptop lid/deck/keys/vent/grille, laptop stand, 1500R monitor+stand, 96% keyboard+knobs+rim, pad/mouse, DS4-style gamepad, fan body/grille/bracket, headphones are modelled; atlas UVs missing',
      kbd_accent: 'accent keycaps modelled per slot; atlas UVs missing',
      cat_body: 'sculpted superellipse loaf with waist/shoulder shaping, bent front limbs with wider paws and three rounded toe lobes each, haunch + tucked hind paw/toes, chest bib + ruff lobes modelled from build_cat; atlas UVs missing',
      cat_head: 'rounded-diamond lofted head, wider dished rounded-triangle ears with inner lining, muzzle pads/chin, dark nose/mouth and closed sleeping eye/lash reliefs modelled from build_cat; atlas UVs missing',
      cat_tail: 'fuller 9-control 10-sided tapered tail sweep with rounded tip and darker tip accent modelled from build_cat; atlas UVs missing',
      fan_blades: 'five swept blade petals around hub; atlas UVs missing',
      ring: 'curved 1500R ring torus; role ring needs no texture',
      fan_ring: 'annular emitter ring on bezel; role ring needs no texture',
      shadows: 'quads generated from production spec local bounds; atlas UV regions and baked decal content missing',
      paddle_glyphs: 'extruded text/triangle glyphs modelled from paddle layout; atlas UVs missing',
    },
  },
  manifest,
};

writeFileSync(outPath, JSON.stringify(spec, null, 2) + '\n');
console.log(JSON.stringify({
  out: outPath,
  specVersion: spec.specVersion,
  nodes: Object.keys(nodes).length,
  meshNodes: Object.values(nodes).filter((n) => n.kind === 'mesh').length,
  cameras: Object.keys(cameras),
  materials: Object.keys(materials),
  sourceTargets: Object.keys(sourceMap).length,
  sourceParts: Object.values(sourceMap).flat().length,
  generators: Object.keys(runtimeGenerators).length,
}, null, 1));
