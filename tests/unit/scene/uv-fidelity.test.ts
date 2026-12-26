// UV fidelity guards for the shipped production GLB: 16-bit UV quantization (the old
// 10-bit grid collapsed >50% of desk/static UV triangles), and raw-vs-quantised UV
// area/collapse stats recorded by scene/optimize.ts. CI never runs Blender: raw stats
// come from manifest.stats.uv.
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

const KEY_NODES = ['cat_body', 'cat_head', 'cat_tail', 'cat_ear_l', 'cat_ear_r', 'cat_eye_l', 'cat_eye_r', 'desk_baked', 'static', 'fan_blades', 'kbd_accent', 'paddle_glyphs'];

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
  it('ships 16-bit UVs (1/65535 grid), not the collapsed 10-bit grid', () => {
    for (const name of KEY_NODES) {
      const { minStep } = liveUv(name);
      // 16-bit quantize => ~1/65535 step (float32 rounds adjacent steps to 1/65536 in
      // places); 10-bit => 1/1024 (0.0009765625).
      // small nodes may have no two adjacent grid values, so a 2-step gap is allowed. This bounds fidelity
      // against the 10-bit grid only (a 15-bit grid would also pass); 16 bits is asserted via manifest uv.bits below.
      expect(minStep, `${name} UV grid step`).toBeLessThanOrEqual(2 / 65535 + 1e-7);
      expect(minStep, `${name} UV grid step`).toBeGreaterThanOrEqual(1 / 65536 - 1e-8);
    }
  });

  it('records raw and quantised UV metrics in manifest.stats.uv', () => {
    const uv = manifest.stats.uv;
    expect(uv.bits).toBe(16);
    expect(Object.keys(uv.nodes).sort()).toEqual([...KEY_NODES].sort());
    for (const name of KEY_NODES) {
      const recorded = uv.nodes[name];
      const live = liveUv(name);
      expect(recorded.tris, `${name} tris`).toBe(live.tris);
      expect(recorded.quantZero, `${name} quantised zero-area tris`).toBe(live.zero);
      expect(Math.abs(recorded.quantArea - live.area), `${name} quantised UV area`).toBeLessThan(1e-7);
      expect(recorded.rawArea, `${name} raw UV area`).toBeGreaterThan(0);
      expect(recorded.rawZero, `${name} raw degenerate tris`).toBeGreaterThanOrEqual(0);
      expect(recorded.rawSlivers, `${name} raw sub-grid sliver tris`).toBeGreaterThanOrEqual(0);
    }
  });

  it('keeps raw UV area and bounds quantisation collapse within the 16-bit budget', () => {
    const uv = manifest.stats.uv.nodes;
    // Every key node keeps raw UV area within +-0.4% (16-bit measured 99.74-100.08%; the tiny islands of fan_blades/kbd_accent'
    // (~6e-5 uv area; paddle_glyphs is 2.7e-4 uv^2 total, so 0.3% there is under 1e-6 uv^2 absolute) shift by ~0.05% with atlas layout; 10-bit lost 15-26% on
    // kbd_accent/paddle_glyphs and 3.6% on fan_blades, so the guard still rejects it).
    for (const name of KEY_NODES) {
      const n = uv[name];
      expect(Math.abs(n.quantArea / n.rawArea - 1), `${name} UV area error`).toBeLessThanOrEqual(0.004);
    }
    // A raw triangle can only collapse if it is already thinner than one quantisation
    // grid step (rawSlivers, excluding exact rawZero): those are genuine sub-grid UV
    // slivers in desk_baked/static/fan_blades. Nodes without them (cat and glyph nodes)
    // must add zero collapsed triangles; the rest may lose at most their raw sliver count.
    for (const name of KEY_NODES) {
      const n = uv[name];
      expect(n.quantZero, `${name} zero-UV-area triangles`).toBeLessThanOrEqual(n.rawZero + n.rawSlivers);
    }
    for (const name of ['cat_body', 'cat_head', 'cat_tail', 'cat_ear_l', 'cat_ear_r', 'cat_eye_l', 'cat_eye_r', 'kbd_accent', 'paddle_glyphs']) {
      expect(uv[name].rawSlivers, `${name} has no sub-grid raw slivers`).toBe(0);
      expect(uv[name].quantZero, `${name} added collapsed UV triangles`).toBe(0);
    }
    expect(uv.cat_tail.rawZero).toBe(0);
    expect(uv.desk_baked.rawZero).toBeGreaterThan(0);
  });
});
