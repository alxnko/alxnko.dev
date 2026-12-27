import { describe, expect, it } from 'vitest';
import { Float32BufferAttribute, BufferGeometry, Mesh, MeshBasicMaterial, Vector3 } from 'three';
import { findEar, MEOW_MS, meowPose } from '../../../src/scene/cat-meow';

describe('meow', () => {
  it('starts and ends at rest, ears before head before tail', () => {
    for (const t of [0, MEOW_MS, MEOW_MS + 100]) expect(meowPose(t)).toEqual({ ear: 0, head: 0, tail: 0 });
    expect(meowPose(80)).toEqual({ ear: 9, head: 0, tail: 0 });
    expect(meowPose(360)).toMatchObject({ head: 1 });
    expect(meowPose(470).tail).toBe(6);
  });
  it('turns one ear shell and leaves a one-piece head alone', () => {
    const tet = (x: number, y: number) => [[x, y, 0], [x + 0.1, y, 0], [x, y, 0.1], [x + 0.05, y + 0.1, 0.05]];
    const tris = (p: number[][]) => [0, 1, 2, 0, 1, 3, 1, 2, 3, 2, 0, 3].flatMap((i) => p[i]);
    const head = (...parts: number[][][]) => {
      const g = new BufferGeometry();
      g.setAttribute('position', new Float32BufferAttribute(parts.flatMap(tris), 3));
      return new Mesh(g, new MeshBasicMaterial());
    };
    expect(findEar(head(tet(0, 0)), new Vector3(0, 0, 1))).toBeNull();
    // a big skull and a smaller, higher ear
    const mesh = head(tet(0, 0), tet(0, 0).map(([x, y, z]) => [x + 0.02, y + 0.02, z]), tet(0.3, 1));
    const ear = findEar(mesh, new Vector3(0, 0, 1))!;
    const before = [...mesh.geometry.getAttribute('position').array];
    ear(9);
    const after = [...mesh.geometry.getAttribute('position').array];
    expect(after.slice(0, 72)).toEqual(before.slice(0, 72));
    expect(after.slice(72)).not.toEqual(before.slice(72));
    ear(0);
    mesh.geometry.getAttribute('position').array.forEach((v, i) => expect(v).toBeCloseTo(before[i], 6));
  });
});
