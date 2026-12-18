import { spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { Document, NodeIO } from '@gltf-transform/core';
import { ALL_EXTENSIONS } from '@gltf-transform/extensions';
import { hexLin, mixHexLin, proceduralAlbedo, proceduralFloorAlbedo } from '../../scripts/experiments/lightbaker-pipeline/composite-atlas.ts';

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
