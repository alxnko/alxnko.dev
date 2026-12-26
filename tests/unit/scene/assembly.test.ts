// Contract, geometry and parity guards for the Sculta desk+room experiment
// (docs/experiments/sculta-parity + scene/sculta + scene/assembly).
// Reuses the runtime manifest parser, the slim-loader extension allowlist and the
// same node/material/UV invariants checked for public/scene/desk.<hash>.glb.
import { beforeAll, describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { NodeIO } from '@gltf-transform/core';
import { ALL_EXTENSIONS } from '@gltf-transform/extensions';
import { dequantize } from '@gltf-transform/functions';
import { MeshoptDecoder } from 'meshoptimizer';
import { Matrix4, Vector3 } from 'three';
import { parseManifest } from '../../../src/scene/manifest';
import { SUPPORTED_EXTENSIONS } from '../../../scripts/slim-gltf.mjs';
import type { Spec } from '../../../scene/assembly/lib';
import { compareCameras, compareMaterialBindings } from '../../../scene/assembly/parity';

const expDir = fileURLToPath(new URL('../../../docs/experiments/sculta-parity/', import.meta.url));
const spec = JSON.parse(readFileSync(fileURLToPath(new URL('../../../scene/assembly/desk.spec.json', import.meta.url)), 'utf8')) as Spec;
const partsMap = JSON.parse(
  readFileSync(fileURLToPath(new URL('../../../scene/sculta/desk.parts.json', import.meta.url)), 'utf8'),
) as { sourceMap: Record<string, string[]>; ignored: string[]; runtimeTiles: Record<string, number[][]> };
const report = JSON.parse(readFileSync(expDir + 'assembly-report.json', 'utf8'));
const parity = JSON.parse(readFileSync(expDir + 'parity-report.json', 'utf8'));
const evalSummary = JSON.parse(readFileSync(expDir + 'sculta-eval-summary.json', 'utf8'));
const manifest = JSON.parse(readFileSync(expDir + 'manifest.json', 'utf8'));
// The experiment is not production: it stays pinned to the manifest it was written against (commit 48f0fdd).
const prodManifest = JSON.parse(readFileSync(fileURLToPath(new URL('../../fixtures/sculta-parity-manifest.48f0fdd.json', import.meta.url)), 'utf8'));
const glbPath = expDir + manifest.files.glb;
const glb = readFileSync(glbPath);

function glbJson(buf: Buffer) {
  expect(buf.readUInt32LE(0)).toBe(0x46546c67);
  const len = buf.readUInt32LE(12);
  return JSON.parse(buf.subarray(20, 20 + len).toString('utf8'));
}
const json = glbJson(glb);
const byName = new Map<string, any>(json.nodes.map((n: any) => [n.name, n]));
const parentName = (name: string) => {
  for (const n of json.nodes) if ((n.children ?? []).some((i: number) => json.nodes[i].name === name)) return n.name;
  return null;
};

describe('Sculta desk+room contract spec', () => {
  it('is a versioned contract skeleton with dimensions, hierarchy, cameras, roles and extras', () => {
    expect(spec.specVersion).toBe(1);
    expect(spec.dimensions.deskBase).toBe(0.74);
    expect(spec.dimensions.presets).toEqual([0.74, 0.95, 1.12]);
    expect(spec.dimensions.range).toEqual([0.7, 1.2]);
    expect(spec.dimensions.fanAxis).toEqual([0, 0, 1]);
    expect(Object.keys(spec.nodes)).toHaveLength(37);
    expect(Object.values(spec.nodes).filter((n) => n.kind === 'mesh')).toHaveLength(34);
    expect(Object.keys(spec.cameras).sort()).toEqual(['cam_desk', 'cam_wide']);
    expect(Object.keys(spec.materials).sort()).toEqual(['baked', 'glow', 'hit', 'led', 'ring', 'screen', 'shadow', 'sky']);
    expect(spec.materials.baked.unlit).toBe(true);
    expect(spec.materials.hit.alphaMode).toBe('BLEND');
    expect(spec.materials.glow.alphaMode).toBe('BLEND');
    expect(spec.nodes.cat_head.parent).toBe('cat_body');
    expect(spec.nodes.cat_tail.parent).toBe('cat_body');
    expect(spec.nodes.cat_body.parent).toBe('desk_rig');
    expect(spec.nodes.fan_blades.parent).toBe('desk_rig');
    expect(spec.nodes.window_sky.parent).toBeNull();
    expect(spec.nodes.shadow_floor.parent).toBeNull();
    expect(spec.nodes.shadow_wall.parent).toBe('desk_rig');
    expect(spec.textures.atlas.uvSet).toBe('TEXCOORD_0');
    expect((spec.textures.atlas as any).files).toEqual(prodManifest.files.atlas);
    // lighting / bake metadata survives as node extras (production production contract)
    expect(spec.nodes.shadow_wall.extras?.decal_rect).toBeTruthy();
    expect(spec.nodes.shadow_wall.extras?.shadow_decal).toBe(0.75);
    expect(spec.nodes.static.extras?.bake).toBe(true);
    expect(spec.nodes.cat_head.extras?.pivot_at).toBe('neck');
    expect(spec.nodes.desk_rig.extras?.pivot_at).toBe('desk_top');
    expect(report.specVersion).toBe(1);
  });

  it('maps every generated Sculta part exactly once and covers every mesh node', () => {
    const scultaSrc = readFileSync(fileURLToPath(new URL('../../../scene/sculta/desk.sculta', import.meta.url)), 'utf8');
    const partNames = [...scultaSrc.matchAll(/^([a-zA-Z_][a-zA-Z0-9_]*) = /gm)].map((m) => m[1]);
    expect(partNames).toHaveLength(265);
    const mapped = Object.values(partsMap.sourceMap).flat();
    expect(mapped).toHaveLength(261);
    expect(partsMap.ignored.sort()).toEqual(['ring_glow', 'screen_laptop', 'screen_monitor', 'window_sky'].sort());
    expect([...mapped, ...partsMap.ignored].sort()).toEqual([...partNames].sort());
    const sourceTargets = Object.keys(partsMap.sourceMap);
    const generators = Object.keys(spec.runtimeGenerators);
    const meshNodes = Object.keys(spec.nodes).filter((n) => spec.nodes[n].kind === 'mesh');
    expect([...sourceTargets, ...generators].sort()).toEqual([...meshNodes].sort());
    expect(sourceTargets.filter((n) => n in spec.runtimeGenerators)).toEqual([]);
    expect(Object.keys(spec.runtimeGenerators.kbd_glow as any)).toContain('tiles');
    expect((spec.runtimeGenerators.kbd_glow as any).tiles).toHaveLength(99);
    expect((spec.runtimeGenerators.laptop_kbd_glow as any).tiles).toHaveLength(103);
    expect(Object.keys(spec.runtimeGenerators.shadow_floor as any)).toContain('shape');
    expect(report.sourceParts.unmappedInInput).toEqual([]);
    expect(report.sourceParts.missingFromInput).toEqual([]);
    expect(report.sourceParts.mapped).toHaveLength(261);
    expect(report.sourceParts.ignored).toHaveLength(4);
    expect(evalSummary.ok).toBe(true);
    expect(evalSummary.booleanApproximate).toBe(false);
    expect(evalSummary.parts).toBe(265);
    expect(evalSummary.watertight).toBe(265);
    expect(evalSummary.consistentWinding).toBe(265);
    expect(evalSummary.nonManifoldEdges).toBe(0);
    expect(evalSummary.nonManifoldVerts).toBe(0);
    expect(evalSummary.boundaryEdges).toBe(0);
    expect(evalSummary.degenerateFaces).toBe(0);
    expect(evalSummary.nanVerts).toBe(0);
  });

  it('keeps committed reports deterministic and free of scratch paths', () => {
    expect(report.optimizeLog).toBeUndefined();
    for (const text of [JSON.stringify(report), JSON.stringify(parity)]) {
      expect(text).not.toMatch(/\/tmp|sculta-assembly-|\/home\/alxnko/);
    }
  });
});

describe('assembled Sculta runtime GLB/manifest', () => {
  it('emits a parseable manifest with stable hashed files, meshopt/unlit and budget', () => {
    const m = parseManifest(manifest);
    expect(m.deskBase).toBe(0.74);
    expect(m.files.glb).toMatch(/^desk\.[0-9a-f]{8}\.glb$/);
    expect(m.files.glb).toBe(`desk.${manifest.version}.glb`);
    expect(m.files.glb).toBe(manifest.files.glb);
    expect(m.files.glb).toBe(report.output.glb);
    expect(manifest.version).toBe(report.output.hash);
    expect(m.files.atlas).toEqual(spec.manifest.files.atlas);
    expect(json.extensionsUsed).toContain('EXT_meshopt_compression');
    expect(json.extensionsUsed).toContain('KHR_materials_unlit');
    expect(json.extensionsRequired).toContain('EXT_meshopt_compression');
    for (const e of json.extensionsUsed) expect(SUPPORTED_EXTENSIONS).toContain(e);
    expect(glb.byteLength).toBeLessThanOrEqual(700 * 1024);
    expect(glb.byteLength).toBeGreaterThan(90_000);
    expect(glb.byteLength).toBe(report.output.bytes);
    expect(report.stats.tris).toBeGreaterThan(19_000);
    expect(report.stats.tris).toBeLessThanOrEqual(150_000);
    expect(report.stats.verts).toBeGreaterThan(11_000);
    expect(manifest.stats.tris).toBe(report.stats.tris);
    expect(manifest.stats.verts).toBe(report.stats.verts);
    expect(report.output.rawBytes).toBeGreaterThan(850_000);
    expect(report.output.rawTris).toBeGreaterThan(19_000);
  });

  it('keeps all 37 contract nodes + 34 __geo meshes, hierarchy, pivots, transforms, extras and cameras', () => {
    expect(json.nodes).toHaveLength(71);
    for (const [name, ns] of Object.entries(spec.nodes)) {
      const n = byName.get(name);
      expect(n, name).toBeTruthy();
      expect(parentName(name), `${name} parent`).toBe(ns.parent);
      for (const key of ['translation', 'rotation', 'scale'] as const) {
        const want = (ns as any)[key];
        if (!want) expect(n[key], `${name} ${key}`).toBeUndefined();
        else expect(n[key], `${name} ${key}`).toEqual(want);
      }
      if (ns.extras) expect(n.extras, `${name} extras`).toEqual(ns.extras);
      if (ns.kind === 'mesh') expect(byName.get(`${name}__geo`)?.mesh, `${name}__geo`).toBeTypeOf('number');
      else if (ns.kind === 'group') expect(n.mesh, `${name} group`).toBeUndefined();
      else expect(n.camera, `${name} camera`).toBeTypeOf('number');
    }
    expect(json.nodes.filter((n: any) => n.name.endsWith('__geo'))).toHaveLength(34);
    expect(byName.get('desk_rig').translation[1]).toBeCloseTo(0.74, 5);
    expect(json.cameras).toHaveLength(2);
    for (const [name, cd] of Object.entries(spec.cameras) as [string, any][]) {
      const cam = json.cameras[byName.get(name).camera];
      expect(cam.name).toBe(name);
      expect(cam.type).toBe('perspective');
      expect(cam.perspective.yfov).toBeCloseTo(cd.perspective.yfov, 5);
      expect(cam.perspective.aspectRatio).toBeCloseTo(cd.perspective.aspectRatio, 5);
      expect(cam.perspective.znear).toBeCloseTo(cd.perspective.znear, 5);
      expect(cam.perspective.zfar).toBeCloseTo(cd.perspective.zfar, 5);
    }
    expect(json.nodes.find((n: any) => n.name === 'shadow_wall').extras.decal_rect).toEqual(
      spec.nodes.shadow_wall.extras?.decal_rect,
    );
    expect(json.nodes.find((n: any) => n.name === 'cat_head').extras.forward).toEqual(spec.nodes.cat_head.extras?.forward);
  });

  it('uses the 8 unlit role materials with BLEND only on hit/glow', () => {
    expect(json.materials.map((m: any) => m.name).sort()).toEqual(['baked', 'glow', 'hit', 'led', 'ring', 'screen', 'shadow', 'sky']);
    for (const m of json.materials) {
      expect(m.extensions?.KHR_materials_unlit, m.name).toBeDefined();
      expect(m.alphaMode ?? 'OPAQUE', m.name).toBe(['hit', 'glow'].includes(m.name) ? 'BLEND' : 'OPAQUE');
    }
    expect(json.materials.find((m: any) => m.name === 'hit').alphaMode).toBe('BLEND');
    expect(json.materials.find((m: any) => m.name === 'glow').alphaMode).toBe('BLEND');
  });

  let doc: Awaited<ReturnType<NodeIO['read']>>;
  beforeAll(async () => {
    await MeshoptDecoder.ready;
    const io = new NodeIO().registerExtensions(ALL_EXTENSIONS).registerDependencies({ 'meshopt.decoder': MeshoptDecoder });
    doc = await io.read(glbPath);
    await doc.transform(dequantize());
  });

  it('strips normals except screens and reports all missing atlas UVs', () => {
    const root = doc.getRoot();
    const attrs: Record<string, string[]> = {};
    for (const n of root.listNodes()) {
      const mesh = n.getMesh();
      if (!mesh) continue;
      attrs[n.getName()] = [...new Set(mesh.listPrimitives().flatMap((p) => p.listSemantics()))].sort();
    }
    expect(Object.keys(attrs).sort()).toEqual(
      Object.keys(spec.nodes).filter((n) => spec.nodes[n].kind === 'mesh').map((n) => `${n}__geo`).sort(),
    );
    const withNormal = Object.entries(attrs).filter(([, a]) => a.includes('NORMAL')).map(([n]) => n).sort();
    expect(withNormal).toEqual(['fan_display__geo', 'screen_laptop__geo', 'screen_monitor__geo']);
    const withUV = Object.entries(attrs).filter(([, a]) => a.includes('TEXCOORD_0')).map(([n]) => n.replace(/__geo$/, '')).sort();
    expect(withUV).toEqual([
      'fan_display', 'kbd_glow', 'laptop_kbd_glow', 'ring_glow', 'screen_laptop', 'screen_monitor', 'window_sky',
    ].sort());
    const atlasNodes = Object.keys(spec.nodes).filter((n) => spec.nodes[n].kind === 'mesh' && spec.nodes[n].uv === 'atlas').sort();
    expect(report.geometry.missingAtlasUV.slice().sort()).toEqual(atlasNodes);
    expect(report.geometry.missingRuntimeUV).toEqual([]);
    expect(report.geometry.missingMesh).toEqual([]);
    expect(report.output.glb).toBe(manifest.files.glb);
    expect(manifest.stats.tris).toBe(report.stats.tris);
    expect(manifest.stats.verts).toBe(report.stats.verts);
    expect(report.stats.tris).toBeGreaterThan(19_000);
  });

  it('keeps runtime screen/glow/sky/backlight UV geometry exact', async () => {
    const root = doc.getRoot();
    const geo = (name: string) => root.listNodes().find((n) => n.getName() === `${name}__geo`)!;
    const read = (name: string) => {
      const g = geo(name);
      const m = new Matrix4().fromArray(g.getMatrix());
      const prim = g.getMesh()!.listPrimitives()[0];
      const pa = prim.getAttribute('POSITION')!;
      const ua = prim.getAttribute('TEXCOORD_0');
      const pos: Vector3[] = [];
      const uv: number[][] = [];
      const arr = pa.getArray()!;
      for (let i = 0; i < arr.length; i += 3) pos.push(new Vector3(arr[i], arr[i + 1], arr[i + 2]).applyMatrix4(m));
      if (ua) {
        const u = ua.getArray()!;
        for (let i = 0; i < u.length; i += 2) uv.push([u[i], u[i + 1]]);
      }
      return { pos, uv, ua, prim };
    };

    const laptop = read('screen_laptop');
    expect(laptop.pos).toHaveLength(4);
    expect(laptop.prim.getIndices()!.getCount() / 3).toBe(2);
    const lc = (spec.textures.screens as any).laptop.cornersLocal;
    const lMin = [Math.min(...laptop.pos.map((p) => p.x)), Math.min(...laptop.pos.map((p) => p.y)), 0];
    const lMax = [Math.max(...laptop.pos.map((p) => p.x)), Math.max(...laptop.pos.map((p) => p.y)), 0];
    expect(lMin[0]).toBeCloseTo(lc.bl[0], 4);
    expect(lMax[0]).toBeCloseTo(lc.br[0], 4);
    expect(lMin[1]).toBeCloseTo(lc.bl[1], 4);
    expect(lMax[1]).toBeCloseTo(lc.tr[1], 4);
    expect(new Set(laptop.uv.map((u) => u.join(',')))).toEqual(new Set(['0,1', '1,1', '1,0', '0,0']));
    // screen UV v=0 is top in glTF (visible image top-left)
    for (const [i, p] of laptop.pos.entries()) expect(laptop.uv[i][1] === 0 ? p.y > 0 : p.y < 0).toBe(true);

    const monitor = read('screen_monitor');
    expect(monitor.pos).toHaveLength(98);
    expect(monitor.prim.getIndices()!.getCount() / 3).toBe(96);
    const sm = (spec.textures.screens as any).monitor;
    const mx = monitor.pos.map((p) => p.x), my = monitor.pos.map((p) => p.y), mz = monitor.pos.map((p) => p.z);
    expect(Math.max(...mx)).toBeCloseTo(sm.cornersLocal.br[0], 3);
    expect(Math.min(...mx)).toBeCloseTo(sm.cornersLocal.bl[0], 3);
    expect(Math.max(...my)).toBeCloseTo(sm.cornersLocal.tr[1], 3);
    expect(Math.min(...my)).toBeCloseTo(sm.cornersLocal.bl[1], 3);
    expect(Math.max(...mz)).toBeCloseTo(sm.cornersLocal.bl[2], 3);
    expect(Math.min(...mz)).toBeCloseTo(0, 2);
    const mu = monitor.uv;
    expect(Math.min(...mu.map((u) => u[0]))).toBeCloseTo(0, 4);
    expect(Math.max(...mu.map((u) => u[0]))).toBeCloseTo(1, 4);
    expect(Math.min(...mu.map((u) => u[1]))).toBeCloseTo(0, 4);
    expect(Math.max(...mu.map((u) => u[1]))).toBeCloseTo(1, 4);
    for (const [i, p] of monitor.pos.entries()) expect(mu[i][1] === 0 ? p.y > 0 : p.y < 0).toBe(true);

    const fan = read('fan_display');
    expect(fan.pos).toHaveLength(4);
    expect(new Set(fan.uv.map((u) => u.join(',')))).toEqual(new Set(['0,1', '1,1', '1,0', '0,0']));
    const ringGlow = read('ring_glow');
    expect(ringGlow.pos).toHaveLength(4);
    expect(Math.max(...ringGlow.pos.map((p) => Math.abs(p.x)))).toBeCloseTo(0.45, 4);
    expect(new Set(ringGlow.uv.map((u) => u.join(',')))).toEqual(new Set(['0,0', '1,0', '1,1', '0,1']));
    const sky = read('window_sky');
    expect(sky.pos).toHaveLength(4);
    expect(Math.min(...sky.pos.map((p) => p.x))).toBeCloseTo(0, 4);
    expect(Math.max(...sky.pos.map((p) => p.y))).toBeCloseTo(0.6, 3);
    expect(new Set(sky.uv.map((u) => u.join(',')))).toEqual(new Set(['0,0', '1,0', '1,1', '0,1']));

    const kbd = read('kbd_glow');
    expect(kbd.pos).toHaveLength(99 * 4);
    expect(kbd.prim.getIndices()!.getCount() / 3).toBe(99 * 2);
    expect(new Set(kbd.uv.map((u) => u.join(',')))).toEqual(new Set(['0,0', '0,1', '1,1', '1,0']));
    const lapGlow = read('laptop_kbd_glow');
    expect(lapGlow.pos).toHaveLength(103 * 4);
    expect(lapGlow.prim.getIndices()!.getCount() / 3).toBe(103 * 2);
    // local XZ plane quads, no normals
    expect(Math.max(...kbd.pos.map((p) => Math.abs(p.y)))).toBe(0);
    expect(Math.max(...lapGlow.pos.map((p) => Math.abs(p.y)))).toBe(0);
  });

  it('matches the production contract closely in the parity report', () => {
    expect(parity.contract.issues).toEqual([]);
    expect(parity.contract.hierarchyMatches).toBe(true);
    expect(parity.contract.camerasMatch).toBe(true);
    expect(parity.contract.materialBindingsMatch).toBe(true);
    expect(parity.contract.cameras.sculta.map((c: any) => c.name).sort()).toEqual(['cam_desk', 'cam_wide']);
    expect(parity.contract.cameras.sculta).toEqual(parity.contract.cameras.production);
    for (const [name, cd] of Object.entries(spec.cameras) as [string, any][]) {
      const pc = parity.contract.cameras.production.find((c: any) => c.name === name);
      expect(pc, name).toBeTruthy();
      expect(pc.node).toBe(cd.node);
      expect(pc.type).toBe('perspective');
      expect(pc.yfov).toBeCloseTo(cd.perspective.yfov, 5);
      expect(pc.znear).toBeCloseTo(cd.perspective.znear, 5);
      expect(pc.zfar).toBeCloseTo(cd.perspective.zfar, 5);
      expect(pc.aspect).toBeCloseTo(cd.perspective.aspectRatio, 5);
    }
    expect(parity.contract.materials.sculta.map((m: any) => m.name).sort()).toEqual(
      ['baked', 'glow', 'hit', 'led', 'ring', 'screen', 'shadow', 'sky'].sort(),
    );
    for (const [name, ns] of Object.entries(spec.nodes)) {
      if (ns.kind !== 'mesh') continue;
      const pn = parity.perNode[name];
      expect(ns.material, name).toBeTruthy();
      expect(pn, name).toBeTruthy();
      expect(pn.production.materials, `${name} production materials`).toEqual([ns.material]);
      expect(pn.sculta.materials, `${name} sculta materials`).toEqual([ns.material]);
      expect(pn.delta.material, `${name} material delta`).toBeNull();
    }
    expect(parity.contract.extrasPreserved).toBe(parity.contract.extrasTotal);
    expect(parity.contract.extrasMissing).toEqual([]);
    expect(parity.contract.extrasExtra).toEqual([]);
    expect(parity.contract.extrasMismatch).toEqual([]);
    expect(parity.maxBoundsDelta).toBeLessThan(0.01);
    expect(parity.totals.sculta.bytes).toBe(glb.byteLength);
    expect(parity.totals.sculta.manifestStats).toBe(manifest.stats.tris);
    expect(parity.totals.production.manifestStats).toBe(prodManifest.stats.tris);
    expect(parity.production.version).toBe(prodManifest.version);
    expect(parity.totals.sculta.sourceParts).toBe(261);
    expect(parity.totals.sculta.generatedNodes).toBe(16);
    expect(parity.totals.sculta.proxies).toBe(8);
    expect(parity.totals.missingAtlasUV.slice().sort()).toEqual(
      ['cat_body', 'cat_head', 'cat_tail', 'desk_baked', 'fan_blades', 'kbd_accent', 'paddle_glyphs', 'shadow_floor', 'shadow_wall', 'static'].sort(),
    );
    expect(parity.totals.missingRuntimeUV).toEqual([]);
    expect(Object.keys(parity.attrMismatches).sort()).toEqual(parity.totals.missingAtlasUV.slice().sort());
    expect(parity.inventory.runtimeTiles).toEqual({ kbd_glow: 99, laptop_kbd_glow: 103 });
    expect(parity.perNode.kbd_glow.delta.maxBoundsDelta).toBe(0);
    expect(parity.perNode.laptop_kbd_glow.delta.maxBoundsDelta).toBe(0);
    expect(parity.perNode.desk_baked.delta.maxBoundsDelta).toBeLessThan(0.001);
    expect(parity.perNode.static.delta.maxBoundsDelta).toBeLessThan(0.002);
    expect(parity.perNode.ring.delta.maxBoundsDelta).toBeLessThan(0.001);
    expect(parity.perNode.fan_ring.delta.maxBoundsDelta).toBeLessThan(0.001);
  });

  it('matches production keycap footprint and per-target LED bevel bounds', () => {
    const accent = parity.perNode.kbd_accent;
    // The 0.8 mm keycap gap is applied once: X/Z footprint bounds match production exactly.
    for (const axis of [0, 2]) {
      expect(Math.abs(accent.sculta.bounds.min[axis] - accent.production.bounds.min[axis])).toBeLessThan(2e-5);
      expect(Math.abs(accent.sculta.bounds.max[axis] - accent.production.bounds.max[axis])).toBeLessThan(2e-5);
    }
    expect(Math.abs(accent.sculta.bounds.min[1] - accent.production.bounds.min[1])).toBeLessThan(2e-5);
    for (const name of ['led_kbd', 'led_paddle', ...[0, 1, 2, 3, 4, 5].map((i) => `led_srv_${i}`)]) {
      expect(parity.perNode[name].delta.maxBoundsDelta, name).toBeLessThan(1e-5);
    }
  });
});

describe('Sculta parity drift detection', () => {
  const camera = {
    name: 'cam_desk',
    node: 'cam_desk',
    type: 'perspective',
    yfov: 0.5671746187683135,
    znear: 0.019999999552965164,
    zfar: 30,
    aspect: 1.6,
  };

  it('flags camera parameter, binding and presence drift', () => {
    expect(compareCameras([camera], [camera])).toEqual([]);
    for (const [field, value] of [['yfov', 0.6], ['znear', 0.03], ['zfar', 40], ['aspect', 1.5]] as const) {
      const issues = compareCameras([camera], [{ ...camera, [field]: value }]);
      expect(issues).toHaveLength(1);
      expect(issues[0]).toContain('camera cam_desk');
      expect(issues[0]).toContain(field);
    }
    expect(compareCameras([camera], [{ ...camera, type: 'orthographic' }])[0]).toContain('type');
    expect(compareCameras([camera], [{ ...camera, node: 'other' }])[0]).toContain('node');
    expect(compareCameras([camera], [])[0]).toContain('missing camera cam_desk');
    expect(compareCameras([], [camera])[0]).toContain('extra camera cam_desk');
  });

  it('flags per-node material binding drift', () => {
    const prod = { desk_baked: ['baked'], screen_laptop: ['screen'] };
    const same = { desk_baked: ['baked'], screen_laptop: ['screen'] };
    expect(compareMaterialBindings(prod, same)).toEqual([]);
    const swapped = compareMaterialBindings(prod, { desk_baked: ['hit'], screen_laptop: ['screen'] });
    expect(swapped).toHaveLength(1);
    expect(swapped[0]).toContain('desk_baked');
    expect(swapped[0]).toContain('materials');
    const extraMaterial = compareMaterialBindings(prod, { desk_baked: ['baked', 'hit'], screen_laptop: ['screen'] });
    expect(extraMaterial).toHaveLength(1);
    expect(extraMaterial[0]).toContain('desk_baked');
  });
});
