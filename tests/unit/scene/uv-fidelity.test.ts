// UV fidelity guards for the shipped production GLB: 10-bit UV quantization restored after
// 9-bit collapsed UV triangles, and raw-vs-quantised UV area/collapse stats recorded by
// scene/optimize.ts. CI never runs Blender: raw stats come from manifest.stats.uv.
import { beforeAll, describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { NodeIO } from '@gltf-transform/core';
import { ALL_EXTENSIONS } from '@gltf-transform/extensions';
import { dequantize } from '@gltf-transform/functions';
import { MeshoptDecoder } from 'meshoptimizer';

const sceneDir = fileURLToPath(new URL('../../../public/scene/', import.meta.url));
const manifest = JSON.parse(readFileSync(sceneDir + 'manifest.json', 'utf8'));
const glbPath = sceneDir + manifest.files.glb;

const KEY_NODES = ['cat_body', 'cat_head', 'cat_tail', 'desk_baked', 'static', 'fan_blades', 'kbd_accent', 'paddle_glyphs'];

let doc: Awaited<ReturnType<NodeIO['read']>>;
beforeAll(async () => {
  await MeshoptDecoder.ready;
  const io = new NodeIO().registerExtensions(ALL_EXTENSIONS).registerDependencies({ 'meshopt.decoder': MeshoptDecoder });
  doc = await io.read(glbPath);
  await doc.transform(dequantize());
});

function liveUv(name: string) {
  const node = doc.getRoot().listNodes().find((n) => n.getName() === `${name}__geo`);
  expect(node, `${name}__geo node`).toBeTruthy();
  const mesh = node!.getMesh()!;
  const values = new Set<number>();
  let tris = 0;
  let zero = 0;
  let area = 0;
  for (const prim of mesh.listPrimitives()) {
    const uv = prim.getAttribute('TEXCOORD_0');
    expect(uv, `${name} TEXCOORD_0`).toBeTruthy();
    const idx = prim.getIndices();
    const ia = idx ? idx.getArray()! : null;
    const ua = uv!.getArray()!;
    const tCount = idx ? idx.getCount() / 3 : uv!.getCount() / 3;
    for (let i = 0; i < ua.length; i++) values.add(ua[i]);
    for (let t = 0; t < tCount; t++) {
      const a = ia ? ia[t * 3] : t * 3, b = ia ? ia[t * 3 + 1] : t * 3 + 1, c = ia ? ia[t * 3 + 2] : t * 3 + 2;
      const ax = ua[a * 2], ay = ua[a * 2 + 1], bx = ua[b * 2], by = ua[b * 2 + 1], cx = ua[c * 2], cy = ua[c * 2 + 1];
      const ar = Math.abs((bx - ax) * (cy - ay) - (cx - ax) * (by - ay)) / 2;
      if (ar === 0) zero++;
      area += ar;
      tris++;
    }
  }
  const sorted = [...values].sort((a, b) => a - b);
  let minStep = Infinity;
  for (let i = 1; i < sorted.length; i++) {
    const d = sorted[i] - sorted[i - 1];
    if (d > 0) minStep = Math.min(minStep, d);
  }
  return { tris, zero, area, minStep };
}

describe('production UV quantisation fidelity', () => {
  it('ships 10-bit UVs (1/1024 grid), not the collapsed 9-bit grid', () => {
    for (const name of KEY_NODES) {
      const { minStep } = liveUv(name);
      // 10-bit quantize => exact 1/1024 step; 9-bit => 1/512 (0.001953125).
      expect(minStep, `${name} UV grid step`).toBeCloseTo(1 / 1024, 6);
    }
  });

  it('records raw and quantised UV metrics in manifest.stats.uv', () => {
    const uv = manifest.stats.uv;
    expect(uv.bits).toBe(10);
    expect(Object.keys(uv.nodes).sort()).toEqual([...KEY_NODES].sort());
    for (const name of KEY_NODES) {
      const recorded = uv.nodes[name];
      const live = liveUv(name);
      expect(recorded.tris, `${name} tris`).toBe(live.tris);
      expect(recorded.quantZero, `${name} quantised zero-area tris`).toBe(live.zero);
      expect(Math.abs(recorded.quantArea - live.area), `${name} quantised UV area`).toBeLessThan(1e-7);
      expect(recorded.rawArea, `${name} raw UV area`).toBeGreaterThan(0);
      expect(recorded.rawZero, `${name} raw degenerate tris`).toBeGreaterThanOrEqual(0);
    }
  });

  it('keeps raw UV area and bounds quantisation collapse within the 10-bit budget', () => {
    const uv = manifest.stats.uv.nodes;
    // Key large surfaces keep >=95% of their raw UV area (10-bit measured 97.1-100%).
    for (const name of ['cat_body', 'cat_head', 'cat_tail', 'desk_baked', 'static']) {
      const n = uv[name];
      expect(n.quantArea, `${name} UV area loss`).toBeGreaterThanOrEqual(n.rawArea * 0.95);
    }
    // Raw degenerate UV triangles (e.g. desk_baked's pre-existing 180) are accounted for
    // via rawZero; collapse added by quantisation stays under the verified 10-bit envelope
    // (the earlier 9-bit path measured 15388/19876 desk_baked and 3183/4258 static).
    const collapseCaps: Record<string, number> = {
      cat_body: 0.01,
      cat_head: 0.12,
      cat_tail: 0.001,
      desk_baked: 0.72,
      static: 0.60,
    };
    for (const [name, frac] of Object.entries(collapseCaps)) {
      const n = uv[name];
      expect(n.quantZero, `${name} zero-UV-area triangles`).toBeLessThanOrEqual(n.rawZero + Math.floor(n.tris * frac));
    }
    expect(uv.cat_tail.rawZero).toBe(0);
    expect(uv.desk_baked.rawZero).toBeGreaterThan(0);
  });
});
