import { expect, type Page } from '@playwright/test';

/** Solid diagnostic colours for the three cat meshes (red-ish, green-ish, yellow-ish). */
export async function installCatDiagnostics(page: Page) {
  await page.evaluate(() => {
    const s = (window as any).__scene;
    const meshes = ['cat_body__geo', 'cat_head__geo', 'cat_tail__geo'].map((n) => s.scene.getObjectByName(n));
    const oldMats = meshes.map((m: any) => m.material);
    const cols = [[0, 1, 0.25], [1, 0, 0.5], [1, 0.8, 0]];
    const mats = meshes.map((m: any, i: number) => new m.material.constructor({
      uniforms: {},
      vertexShader: m.material.vertexShader,
      fragmentShader: `void main(){gl_FragColor=vec4(${cols[i][0]},${cols[i][1]},${cols[i][2]},1.0);}`,
    }));
    meshes.forEach((m: any, i: number) => (m.material = mats[i]));
    const allMeshes: any[] = [];
    s.scene.traverse((o: any) => { if (o.isMesh) allMeshes.push(o); });
    (window as any).__catDiag = { s, meshes, oldMats, allMeshes };
  });
}

export interface CatPixels {
  head: number;
  body: number;
  tail: number;
  ndc: { minX: number; maxX: number; minY: number; maxY: number };
}

/** Render only the cat with diagnostic colours and count pixels per part (no full-page screenshot). */
export async function catPixels(page: Page): Promise<CatPixels> {
  return page.evaluate(() => {
    const { s, meshes, allMeshes } = (window as any).__catDiag;
    const vis = allMeshes.map((m: any) => m.visible);
    const cat = new Set(meshes);
    allMeshes.forEach((m: any) => { if (!cat.has(m)) m.visible = false; });
    s.camera.updateMatrixWorld();
    s.scene.updateMatrixWorld(true);
    s.renderer.setScissorTest(false);
    s.renderer.render(s.scene, s.camera);
    const gl = s.renderer.getContext();
    const w = gl.drawingBufferWidth, h = gl.drawingBufferHeight;
    const buf = new Uint8Array(w * h * 4);
    gl.readPixels(0, 0, w, h, gl.RGBA, gl.UNSIGNED_BYTE, buf);
    let head = 0, body = 0, tail = 0;
    for (let i = 0; i < buf.length; i += 4) {
      const r = buf[i], g = buf[i + 1], b = buf[i + 2], a = buf[i + 3];
      if (a < 10) continue;
      if (r > 150 && g < 80 && b > 80) head++;
      else if (g > 150 && r < 80 && b < 150) body++;
      else if (r > 150 && g > 120 && b < 80) tail++;
    }
    const V = s.camera.position.constructor;
    const mesh = s.scene.getObjectByName('cat_head__geo');
    if (!mesh.geometry.boundingBox) mesh.geometry.computeBoundingBox();
    const bb = mesh.geometry.boundingBox;
    const xs: number[] = [], ys: number[] = [];
    for (const x of [bb.min.x, bb.max.x]) for (const y of [bb.min.y, bb.max.y]) for (const z of [bb.min.z, bb.max.z]) {
      const v = new V(x, y, z).applyMatrix4(mesh.matrixWorld).project(s.camera);
      xs.push(v.x); ys.push(v.y);
    }
    const ndc = { minX: Math.min(...xs), maxX: Math.max(...xs), minY: Math.min(...ys), maxY: Math.max(...ys) };
    allMeshes.forEach((m: any, i: number) => { m.visible = vis[i]; });
    return { head, body, tail, ndc };
  });
}

export interface CatTransform {
  finite: boolean;
  unit: boolean;
  visible: boolean;
  worldFinite: boolean;
  norm: number;
  quat: number[];
  parent: string | null;
}

export interface CatPose {
  position: [number, number, number];
  quaternion: [number, number, number, number];
  scale: [number, number, number];
  parent: string | null;
}

/** Authored local TRS and parent names for the three cat nodes. */
export async function catPose(page: Page): Promise<Record<'cat_body' | 'cat_head' | 'cat_tail', CatPose>> {
  return page.evaluate(() => {
    const s = (window as any).__scene;
    const out: any = {};
    for (const name of ['cat_body', 'cat_head', 'cat_tail']) {
      const o = s.scene.getObjectByName(name);
      out[name] = {
        position: [o.position.x, o.position.y, o.position.z],
        quaternion: [o.quaternion.x, o.quaternion.y, o.quaternion.z, o.quaternion.w],
        scale: [o.scale.x, o.scale.y, o.scale.z],
        parent: o.parent?.name ?? null,
      };
    }
    return out;
  });
}

/** Pixels changed in a normal-material full-scene render when one cat mesh is hidden. */
export async function normalRenderContribution(page: Page, name: string): Promise<number> {
  return page.evaluate((name) => {
    const s = (window as any).__scene;
    const gl = s.renderer.getContext();
    const w = gl.drawingBufferWidth, h = gl.drawingBufferHeight;
    const mesh = s.scene.getObjectByName(name);
    const grab = () => {
      s.scene.updateMatrixWorld(true);
      s.camera.updateMatrixWorld();
      s.renderer.render(s.scene, s.camera);
      const b = new Uint8Array(w * h * 4);
      gl.readPixels(0, 0, w, h, gl.RGBA, gl.UNSIGNED_BYTE, b);
      return b;
    };
    const before = grab();
    const vis = mesh.visible;
    mesh.visible = false;
    const after = grab();
    mesh.visible = vis;
    s.renderer.render(s.scene, s.camera);
    let changed = 0;
    for (let i = 0; i < before.length; i += 4) {
      const d = Math.abs(before[i] - after[i]) + Math.abs(before[i + 1] - after[i + 1])
        + Math.abs(before[i + 2] - after[i + 2]) + Math.abs(before[i + 3] - after[i + 3]);
      if (d > 12) changed++;
    }
    return changed;
  }, name);
}

/** Reads cat transforms and material sharing after the runtime's own frame. */
export async function catState(page: Page): Promise<Record<'cat_body' | 'cat_head' | 'cat_tail', CatTransform> & {
  sharedMaterial: boolean;
  materialVisible: boolean;
  tint: number[] | null;
}> {
  return page.evaluate(() => {
    const s = (window as any).__scene;
    s.scene.updateMatrixWorld(true);
    const out: any = {};
    for (const name of ['cat_body', 'cat_head', 'cat_tail']) {
      const o = s.scene.getObjectByName(name);
      const mesh = s.scene.getObjectByName(`${name}__geo`);
      const q = o.quaternion;
      const norm = Math.hypot(q.x, q.y, q.z, q.w);
      out[name] = {
        finite: [o.position.x, o.position.y, o.position.z, o.scale.x, o.scale.y, o.scale.z, q.x, q.y, q.z, q.w].every(Number.isFinite),
        unit: Number.isFinite(norm) && Math.abs(norm - 1) <= 1e-3,
        visible: o.visible && mesh.visible,
        worldFinite: mesh.matrixWorld.elements.every(Number.isFinite),
        norm,
        quat: [q.x, q.y, q.z, q.w],
        parent: o.parent?.name ?? null,
      };
    }
    const oldMats = ((window as any).__catDiag?.oldMats ?? ['cat_body__geo', 'cat_head__geo', 'cat_tail__geo'].map((n) => s.scene.getObjectByName(n).material));
    const mat = oldMats[0];
    const tint = mat?.uniforms?.uTint?.value;
    out.sharedMaterial = oldMats.every((m: any) => m === mat);
    out.materialVisible = oldMats.every((m: any) => m && !m.transparent && m.visible !== false);
    out.tint = tint && typeof tint.toArray === 'function' ? tint.toArray().map((v: number) => +v.toFixed(4)) : null;
    return out;
  });
}

export async function expectCatValid(page: Page) {
  const s = await catState(page);
  for (const name of ['cat_body', 'cat_head', 'cat_tail'] as const) {
    expect(s[name].finite, `${name} finite transform`).toBe(true);
    expect(s[name].unit, `${name} normalized quaternion`).toBe(true);
    expect(s[name].worldFinite, `${name} finite world matrix`).toBe(true);
    expect(s[name].visible, `${name} visible`).toBe(true);
    expect(s[name].parent, `${name} parent`).toBe(name === 'cat_body' ? 'desk_rig' : 'cat_body');
  }
  expect(s.sharedMaterial, 'cat parts share one material').toBe(true);
  expect(s.materialVisible, 'cat material is opaque and visible').toBe(true);
  return s;
}

export const headInView = (p: CatPixels) =>
  p.ndc.maxX > -1 && p.ndc.minX < 1 && p.ndc.maxY > -1 && p.ndc.minY < 1;

export const landed = (page: Page, l: string) =>
  expect.poll(() => page.evaluate((l) => {
    const s = (window as any).__scene;
    return s.dest() === l && s.flight.value === 1;
  }, l), { timeout: 15_000 }).toBe(true);
