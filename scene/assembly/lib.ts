// Shared helpers for the Sculta assembly experiment: contract TRS matrices from
// the JSON scene spec, and the prototype part -> contract node mapping.
import { Matrix4, Quaternion, Vector3 } from 'three';

export type Vec3 = [number, number, number];
export type Vec4 = [number, number, number, number];

export interface SpecNode {
  parent: string | null;
  kind: 'group' | 'mesh' | 'camera';
  translation?: Vec3;
  rotation?: Vec4;
  scale?: Vec3;
  material?: string;
  attributes?: string[];
  uv?: 'atlas' | 'screen' | 'sky' | 'flat' | 'none';
  camera?: string;
  boundsLocal?: { min: Vec3; max: Vec3 };
  extras?: Record<string, unknown>;
}

export interface Spec {
  specVersion: number;
  dimensions: Record<string, unknown> & { deskBase: number };
  materials: Record<string, { unlit: boolean; alphaMode: string; textureRole: string }>;
  nodes: Record<string, SpecNode>;
  cameras: Record<string, Record<string, unknown>>;
  textures: Record<string, unknown>;
  runtimeGenerators: Record<string, Record<string, unknown>>;
  assembly: {
    sourceMap: Record<string, string[]>;
    ignoredSourceParts: string[];
    coverageNotes?: Record<string, string>;
  };
  manifest: Record<string, any>;
}

export function localMatrix(n: { translation?: number[]; rotation?: number[]; scale?: number[] }): Matrix4 {
  const t = n.translation ?? [0, 0, 0];
  const r = n.rotation ?? [0, 0, 0, 1];
  const s = n.scale ?? [1, 1, 1];
  return new Matrix4().compose(new Vector3(t[0], t[1], t[2]), new Quaternion(r[0], r[1], r[2], r[3]), new Vector3(s[0], s[1], s[2]));
}

export function worldMatrices(spec: Spec): Map<string, Matrix4> {
  const out = new Map<string, Matrix4>();
  const visit = (name: string): Matrix4 => {
    const cached = out.get(name);
    if (cached) return cached;
    const node = spec.nodes[name];
    if (!node) throw new Error(`spec: unknown node ${name}`);
    const m = localMatrix(node);
    if (node.parent) m.premultiply(visit(node.parent));
    out.set(name, m);
    return m;
  };
  for (const name of Object.keys(spec.nodes)) visit(name);
  return out;
}
