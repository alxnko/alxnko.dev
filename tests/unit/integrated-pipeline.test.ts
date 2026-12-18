import { spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { Document, NodeIO } from '@gltf-transform/core';
import { ALL_EXTENSIONS } from '@gltf-transform/extensions';
import { hexLin, mixHexLin, proceduralAlbedo, proceduralFloorAlbedo } from '../../scripts/experiments/lightbaker-pipeline/composite-atlas.ts';
import {
  EXPECTED_COMPOSITOR_CHECKS, EXPECTED_NEUTRAL, EXPECTED_UV_PACK, POSTER, assemblyContractErrors,
  bakeIdentityErrors, candidateManifestBake, compositorChecksErrors, compositorProceduralErrors,
  flatGlowAlpha, glbGeometryStats, isLegcolSourcePart, isPathContained, neutralContractErrors,
  parseBakeWarnings, skyGradient, sourcePartRoom, uvPackContractErrors,
} from '../../scripts/experiments/integrated-pipeline/contracts.ts';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '../..');

describe('integrated candidate procedural helpers', () => {
  it('floor brick/wave albedo is deterministic, finite and spatially varying', () => {
    const a = proceduralFloorAlbedo([0.2, 0, -0.4]);
    const b = proceduralFloorAlbedo([0.2, 0, -0.4]);
    const c = proceduralFloorAlbedo([0.7, 0, -1.3]);
    expect(a).toEqual(b);
    expect(c).not.toEqual(a);
    for (const v of [...a, ...c]) {
      expect(Number.isFinite(v)).toBe(true);
      expect(v).toBeGreaterThan(0);
      expect(v).toBeLessThan(1); // linear before exposure
    }
    // Brick rows/planks should produce a visible but not extreme range.
    expect(Math.max(...a) - Math.min(...a)).toBeGreaterThan(0);
  });

  it('applies material noise only to the documented procedural materials', () => {
    const base: [number, number, number] = [0.2, 0.15, 0.1];
    expect(proceduralAlbedo('steel', [0.3, 0.2, 0.1], base)).toBe(base);
    const wall = proceduralAlbedo('wall', [0.3, 0.2, 0.1], base);
    expect(wall).not.toEqual(base);
    for (let i = 0; i < 3; i++) expect(wall[i]).toBeCloseTo(base[i], 0);
    expect(proceduralAlbedo('wall', [0.3, 0.2, 0.1], base)).toEqual(wall);
    expect(proceduralAlbedo('wall', [0.8, 0.2, 0.1], base)).not.toEqual(wall);
  });

  it('linear colour conversion matches the sRGB transfer curve', () => {
    expect(hexLin('#ffffff')).toEqual([1, 1, 1]);
    expect(hexLin('#000000')).toEqual([0, 0, 0]);
    expect(hexLin('#808080')[0]).toBeCloseTo(0.21586, 4);
    expect(mixHexLin('#000000', '#ffffff', 0)[0]).toBe(0);
    expect(mixHexLin('#000000', '#ffffff', 1)[0]).toBe(1);
  });
});

describe('weighted LSCM atlas pack CLI', () => {
  it('packs mapped parts into disjoint weighted rects and strips unused UVs', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'integrated-uv-pack-'));
    const raw = join(dir, 'raw.glb');
    const specPath = join(dir, 'spec.json');
    const outGlb = join(dir, 'packed.glb');
    const reportPath = join(dir, 'report.json');

    const doc = new Document();
    const buffer = doc.createBuffer();
    const material = doc.createMaterial('mat');
    const posAcc = (arr: number[]) => doc.createAccessor().setType('VEC3').setArray(new Float32Array(arr)).setBuffer(buffer);
    const uvAcc = (arr: number[]) => doc.createAccessor().setType('VEC2').setArray(new Float32Array(arr)).setBuffer(buffer);
    const idxAcc = (arr: number[]) => doc.createAccessor().setType('SCALAR').setArray(new Uint32Array(arr)).setBuffer(buffer);
    const addQuad = (name: string, x: number, z: number) => {
      const mesh = doc.createMesh(name);
      const prim = doc.createPrimitive()
        .setAttribute('POSITION', posAcc([x, 0, z, x + 1, 0, z, x + 1, 0, z + 1, x, 0, z + 1]))
        .setAttribute('TEXCOORD_0', uvAcc([0, 0, 1, 0, 1, 1, 0, 1]))
        .setIndices(idxAcc([0, 1, 2, 0, 2, 3]))
        .setMaterial(material);
      mesh.addPrimitive(prim);
      doc.createScene().addChild(doc.createNode(name).setMesh(mesh));
    };
    addQuad('desk_top', 0, 0);
    addQuad('floor', 2, 0);
    addQuad('unused', 4, 0);
    await new NodeIO().registerExtensions(ALL_EXTENSIONS).write(raw, doc);

    writeFileSync(specPath, JSON.stringify({
      nodes: {
        static: { kind: 'mesh', uv: 'atlas' },
        shadow_floor: { kind: 'mesh', uv: 'atlas', boundsLocal: { min: [-1, 0, -1], max: [1, 0, 1] } },
        shadow_wall: { kind: 'mesh', uv: 'atlas', boundsLocal: { min: [-1, -1, 0], max: [1, 1, 0] } },
      },
      assembly: { sourceMap: { static: ['desk_top', 'floor'] }, ignoredSourceParts: [] },
    }));
    const script = resolve(ROOT, 'scripts/experiments/integrated-pipeline/unwrap-pack.ts');
    const res = spawnSync('bun', [script, '--raw', raw, '--spec', specPath, '--out-glb', outGlb, '--report', reportPath, '--size', '1024', '--margin', '2'], {
      cwd: ROOT, encoding: 'utf8',
    });
    expect(res.status, res.stderr).toBe(0);
    const report = JSON.parse(readFileSync(reportPath, 'utf8'));
    expect(report.checks).toEqual({ allAtlasPartsUnwrapped: true, rectsDisjoint: true, uvFiniteInRange: true, nonEmptyCoverage: true });
    expect(report.parts.map((p: any) => p.name).sort()).toEqual(['desk_top', 'floor', 'shadow_floor', 'shadow_wall']);
    expect(report.parts.find((p: any) => p.name === 'desk_top').weight).toBe(2);
    expect(report.decals.shadow_floor.rectUv).toHaveLength(4);

    const out = await new NodeIO().registerExtensions(ALL_EXTENSIONS).read(outGlb);
    const outRoot = out.getRoot();
    const byName = new Map(outRoot.listNodes().map((n) => [n.getName(), n]));
    const unusedPrim = byName.get('unused')!.getMesh()!.listPrimitives()[0]!;
    expect(unusedPrim.getAttribute('TEXCOORD_0')).toBeNull();
    for (const name of ['desk_top', 'floor']) {
      const uv = byName.get(name)!.getMesh()!.listPrimitives()[0]!.getAttribute('TEXCOORD_0')!.getArray()!;
      expect(Math.min(...uv)).toBeGreaterThanOrEqual(0);
      expect(Math.max(...uv)).toBeLessThanOrEqual(1);
    }
  }, 30000);
});


const TINY_NEUTRAL_EXPECTED = { ...EXPECTED_NEUTRAL, totalTriangles: 23, materialCount: 1 };

function makeTinyNeutral() {
  const prim = (tri: number, room: number[], extra: Record<string, any> = {}) => ({
    material: 'mat',
    positions: Array(tri * 9).fill(0),
    normals: Array(tri * 3).fill(1),
    uvw: Array(tri).fill(1),
    room,
    group: Array(tri).fill(0),
    uv0: Array(tri * 6).fill(0),
    triangleCount: tri,
    ...extra,
  });
  const nodes: any[] = [];
  for (const name of EXPECTED_NEUTRAL.receiverNames) {
    if (name === 'static') {
      nodes.push({
        name, receiver: true, uv0: true, legcolFaces: 1,
        primitives: [prim(3, [0, 0.5, 1], { legcol: [1, 0, 0] })],
      });
    } else if (name.startsWith('shadow_')) {
      nodes.push({ name, receiver: true, uv0: true, primitives: [prim(1, [1])] });
    } else {
      nodes.push({ name, receiver: true, uv0: true, primitives: [prim(1, [0])] });
    }
  }
  for (const name of EXPECTED_NEUTRAL.auxNames) {
    const hasUv = name === 'screen_laptop' || name === 'screen_monitor';
    const p: any = prim(1, [0]);
    if (!hasUv) delete p.uv0;
    nodes.push({ name, receiver: false, uv0: hasUv, primitives: [p] });
  }
  return { materials: { mat: {} }, nodes };
}

function makeValidUvReport() {
  const names = ['shadow_floor', 'shadow_wall', ...Array.from({ length: 259 }, (_, i) => `part_${i}`)];
  return {
    checks: Object.fromEntries(EXPECTED_UV_PACK.checks.map((k) => [k, true])),
    geometry: {
      mappedParts: EXPECTED_UV_PACK.mappedParts,
      mappedTris: EXPECTED_UV_PACK.mappedTris,
      degenerateUvTriangles: EXPECTED_UV_PACK.degenerateUvTriangles,
      outOfRangeCorners: EXPECTED_UV_PACK.outOfRangeCorners,
    },
    atlas: {
      partCount: EXPECTED_UV_PACK.mappedParts,
      decalCount: EXPECTED_UV_PACK.decals,
      nonOverlappingRectPairs: true,
    },
    parts: names.map((name) => ({ name })),
    decals: { shadow_floor: {}, shadow_wall: {} },
  };
}

function makeValidCompositorReport() {
  const rig = {
    checks: Object.fromEntries(EXPECTED_COMPOSITOR_CHECKS.map((k) => [k, true])),
    comparison: { coverageTexels: 100, missingUv: 0, decalTexels: 1, radialAveragedTexels: 246 },
  };
  return { proceduralMaterials: true, radialBlades: true, rigs: { day: rig, night: structuredClone(rig) } };
}

describe('integrated pipeline contracts and guards', () => {
  it('maps production room weights and lower-only legcol by source part', () => {
    expect(sourcePartRoom('static', 'wf_b')).toBe(0.5);
    expect(sourcePartRoom('static', 'wsr_t')).toBe(0.5);
    expect(sourcePartRoom('static', 'sill')).toBe(0.5);
    expect(sourcePartRoom('static', 'foot_1')).toBe(0);
    expect(sourcePartRoom('static', 'lower_m1')).toBe(0);
    expect(sourcePartRoom('static', 'levelers')).toBe(0);
    expect(sourcePartRoom('static', 'floor')).toBe(1);
    expect(sourcePartRoom('static', 'srv_body')).toBe(1);
    expect(sourcePartRoom('cat_body', 'wf_b')).toBe(0);
    expect(isLegcolSourcePart('static', 'lower_1', 'steel')).toBe(true);
    expect(isLegcolSourcePart('static', 'lower_m1', 'steel')).toBe(true);
    expect(isLegcolSourcePart('static', 'foot_1', 'steel')).toBe(false);
    expect(isLegcolSourcePart('static', 'upper_1', 'steel')).toBe(false);
    expect(isLegcolSourcePart('static', 'lower_1', 'plastic')).toBe(false);
    expect(isLegcolSourcePart('desk_baked', 'lower_1', 'steel')).toBe(false);
  });

  it('validates neutral per-face arrays, room distribution and legcol', () => {
    const neutral = makeTinyNeutral();
    expect(neutralContractErrors(neutral, TINY_NEUTRAL_EXPECTED)).toEqual([]);

    const badNormals = structuredClone(neutral);
    badNormals.nodes[0].primitives[0].normals.push(1);
    expect(neutralContractErrors(badNormals, TINY_NEUTRAL_EXPECTED).some((e) => e.includes('normals'))).toBe(true);

    const badUvw = structuredClone(neutral);
    badUvw.nodes[0].primitives[0].uvw = [];
    expect(neutralContractErrors(badUvw, TINY_NEUTRAL_EXPECTED).some((e) => e.includes('uvw'))).toBe(true);

    const badAuxGroup = structuredClone(neutral);
    const ring = badAuxGroup.nodes.find((n: any) => n.name === 'ring');
    ring.primitives[0].group.push(1);
    expect(neutralContractErrors(badAuxGroup, TINY_NEUTRAL_EXPECTED).some((e) => e.includes('group'))).toBe(true);

    const badRooms = structuredClone(neutral);
    badRooms.nodes[0].primitives[0].room = [1, 1, 1];
    expect(neutralContractErrors(badRooms, TINY_NEUTRAL_EXPECTED).filter((e) => e.includes('room')).length).toBe(2);

    const badLegcolLen = structuredClone(neutral);
    badLegcolLen.nodes[0].primitives[0].legcol = [1, 0];
    expect(neutralContractErrors(badLegcolLen, TINY_NEUTRAL_EXPECTED).some((e) => e.includes('legcol'))).toBe(true);

    const badLegcolCount = structuredClone(neutral);
    badLegcolCount.nodes[0].legcolFaces = 99;
    expect(neutralContractErrors(badLegcolCount, TINY_NEUTRAL_EXPECTED).some((e) => e.includes('legcolFaces'))).toBe(true);

    const noLegcol = structuredClone(neutral);
    delete noLegcol.nodes[0].primitives[0].legcol;
    noLegcol.nodes[0].legcolFaces = 0;
    expect(neutralContractErrors(noLegcol, TINY_NEUTRAL_EXPECTED).some((e) => e.includes('legcol'))).toBe(true);
  });

  it('rejects vacuous UV, compositor and assembly reports', () => {
    const uv = makeValidUvReport();
    expect(uvPackContractErrors(uv)).toEqual([]);
    expect(uvPackContractErrors({ ...uv, checks: {} }).length).toBeGreaterThan(0);
    expect(uvPackContractErrors({ ...uv, geometry: { ...uv.geometry, degenerateUvTriangles: 6 } }).length).toBeGreaterThan(0);
    expect(uvPackContractErrors({ ...uv, geometry: { ...uv.geometry, mappedParts: 258 } }).length).toBeGreaterThan(0);
    expect(uvPackContractErrors({ ...uv, parts: uv.parts.slice(0, -1) }).length).toBeGreaterThan(0);
    expect(uvPackContractErrors({ ...uv, decals: { shadow_floor: {} } }).length).toBeGreaterThan(0);

    const comp = makeValidCompositorReport();
    expect(compositorChecksErrors(comp)).toEqual([]);
    expect(compositorProceduralErrors(comp)).toEqual([]);
    const noRadial = structuredClone(comp);
    noRadial.rigs.day.comparison.radialAveragedTexels = 0;
    expect(compositorProceduralErrors(noRadial).length).toBeGreaterThan(0);
    const missingCheck = structuredClone(comp);
    delete missingCheck.rigs.night.checks.finiteLuminance;
    expect(compositorChecksErrors(missingCheck).length).toBeGreaterThan(0);
    expect(compositorProceduralErrors({ ...comp, proceduralMaterials: false }).length).toBeGreaterThan(0);

    const asm = {
      sourceParts: { missingFromInput: [], unmappedInInput: [] },
      geometry: { missingAtlasUV: [], missingRuntimeUV: [], missingMesh: [], mappedFromSculta: Array(10).fill('n') },
    };
    expect(assemblyContractErrors(asm)).toEqual([]);
    expect(assemblyContractErrors({ sourceParts: {}, geometry: asm.geometry }).length).toBeGreaterThan(0);
    expect(assemblyContractErrors({ ...asm, sourceParts: { ...asm.sourceParts, missingFromInput: ['floor'] } }).length).toBeGreaterThan(0);
    expect(assemblyContractErrors({ ...asm, geometry: { ...asm.geometry, missingAtlasUV: ['static'] } }).length).toBeGreaterThan(0);
    expect(assemblyContractErrors({ ...asm, geometry: { ...asm.geometry, missingRuntimeUV: ['window_sky'] } }).length).toBeGreaterThan(0);
  });

  it('parses bake warnings and guards bake identity, paths and packaging settings', () => {
    const log = 'charts baked: 3\n  warning: vent: 37% of its 4806 texels lie inside solids\n' +
      '  warning: key_tint: 35% of its 3097 texels lie inside solids\nbounce 1: ok\n';
    expect(parseBakeWarnings(log)).toHaveLength(2);
    expect(parseBakeWarnings(log)[1]).toContain('key_tint: 35%');

    const manifest = { neutralSha256: 'n', sceneSha256: 's', rig: 'day', variant: 'full' };
    const id = { neutralSha256: 'n', sceneSha256: 's', rig: 'day', variant: 'full', bakeSha256: 'b' };
    expect(bakeIdentityErrors(id, manifest, 'b')).toEqual([]);
    expect(bakeIdentityErrors({ ...id, neutralSha256: 'old' }, manifest, 'b')).toContain('bake neutral hash mismatch');
    expect(bakeIdentityErrors({ ...id, sceneSha256: 'old' }, manifest, 'b')).toContain('bake scene hash mismatch');
    expect(bakeIdentityErrors(id, manifest, 'other')).toContain('bake file hash mismatch');

    expect(isPathContained('/a/art', '/a/art/work')).toBe(true);
    expect(isPathContained('/a/art', '/a/art-evil/work')).toBe(false);
    expect(isPathContained('/a/art', '/a/art')).toBe(false);
    expect(isPathContained('/a/art', '/a/art/../outside')).toBe(false);

    const bake = candidateManifestBake({ samples: 512, size: 4096, exposure: { day: 1.1 }, fade: { center: [0, 0, 0] } });
    expect(bake.samples).toBe(16);
    expect(bake.size).toBe(4096);
    expect(bake.lightbaker).toMatchObject({ atlasWidth: 4096, sunSamples: 16, aoRays: 128, giRays: 768, bounces: 3 });
    expect(bake.experiment.compositor).toContain('24 rings at 2048');

    expect(glbGeometryStats({
      accessors: [{ count: 3 }, { count: 12 }],
      meshes: [{ primitives: [{ attributes: { POSITION: 0 }, indices: 1 }] }],
    })).toEqual({ tris: 4, verts: 3 });

    const packageScript = resolve(ROOT, 'scripts/experiments/integrated-pipeline/package-candidate.ts');
    const missing = spawnSync('bun', [packageScript, '--glb', 'x', '--atlas-dir', 'y', '--poster-dir', 'z',
      '--base-manifest', 'm', '--out-dir', 'o', '--report', 'r'], { cwd: ROOT, encoding: 'utf8' });
    expect(missing.status).not.toBe(0);
    expect(missing.stderr).toContain('--glb-stats is required');
  });

  it('checks poster sky orientation and flat edge-fade glow helper', () => {
    expect(POSTER.skyFlipY).toBe(true);
    expect(skyGradient('day')).toEqual({ bottom: '#dfe8ef', top: '#a9bfd3' });
    expect(skyGradient('night')).toEqual({ bottom: '#101726', top: '#05070c' });
    expect(flatGlowAlpha(0.5, 0.5)).toBe(1);
    expect(flatGlowAlpha(0, 0.5)).toBe(0);
    expect(flatGlowAlpha(0.04, 0.5)).toBeCloseTo(0.5, 6);
    expect(flatGlowAlpha(0.02, 0.5)).toBeLessThan(flatGlowAlpha(0.05, 0.5));
    expect(flatGlowAlpha(0.5, 0.97)).toBeLessThan(1);
  });
});


describe('weighted LSCM atlas pack contract guards', () => {
  it('fails when a mapped source part is missing from the raw GLB', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'integrated-uv-pack-missing-'));
    const raw = join(dir, 'raw.glb');
    const specPath = join(dir, 'spec.json');
    const outGlb = join(dir, 'packed.glb');
    const reportPath = join(dir, 'report.json');
    const doc = new Document();
    const buffer = doc.createBuffer();
    const material = doc.createMaterial('mat');
    const posAcc = (arr: number[]) => doc.createAccessor().setType('VEC3').setArray(new Float32Array(arr)).setBuffer(buffer);
    const uvAcc = (arr: number[]) => doc.createAccessor().setType('VEC2').setArray(new Float32Array(arr)).setBuffer(buffer);
    const idxAcc = (arr: number[]) => doc.createAccessor().setType('SCALAR').setArray(new Uint32Array(arr)).setBuffer(buffer);
    const mesh = doc.createMesh('desk_top');
    const prim = doc.createPrimitive()
      .setAttribute('POSITION', posAcc([0, 0, 0, 1, 0, 0, 1, 0, 1, 0, 0, 1]))
      .setAttribute('TEXCOORD_0', uvAcc([0, 0, 1, 0, 1, 1, 0, 1]))
      .setIndices(idxAcc([0, 1, 2, 0, 2, 3]))
      .setMaterial(material);
    mesh.addPrimitive(prim);
    doc.createScene().addChild(doc.createNode('desk_top').setMesh(mesh));
    await new NodeIO().registerExtensions(ALL_EXTENSIONS).write(raw, doc);
    writeFileSync(specPath, JSON.stringify({
      nodes: {
        static: { kind: 'mesh', uv: 'atlas' },
        shadow_floor: { kind: 'mesh', uv: 'atlas', boundsLocal: { min: [-1, 0, -1], max: [1, 0, 1] } },
        shadow_wall: { kind: 'mesh', uv: 'atlas', boundsLocal: { min: [-1, -1, 0], max: [1, 1, 0] } },
      },
      assembly: { sourceMap: { static: ['desk_top', 'floor'] }, ignoredSourceParts: [] },
    }));
    const script = resolve(ROOT, 'scripts/experiments/integrated-pipeline/unwrap-pack.ts');
    const res = spawnSync('bun', [script, '--raw', raw, '--spec', specPath, '--out-glb', outGlb, '--report', reportPath,
      '--size', '1024', '--margin', '2'], { cwd: ROOT, encoding: 'utf8' });
    expect(res.status).not.toBe(0);
    expect(res.stderr).toContain('missing from raw GLB');
  }, 30000);
});
