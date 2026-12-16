// Summarize strict Sculta eval JSON into deterministic committed evidence.
// bun scene/sculta/eval-summary.ts <sculta-eval.json> <out.json>
import { readFileSync, writeFileSync } from 'node:fs';

const [input, output] = process.argv.slice(2);
if (!input || !output) throw new Error('usage: eval-summary.ts sculta-eval.json out.json');

type Part = {
  watertight: boolean;
  consistent_winding: boolean;
  non_manifold_edges: number;
  non_manifold_verts: number;
  boundary_edges: number;
  degenerate_faces: number;
  nan_verts: number;
  verts: number;
  tris: number;
};

const raw = JSON.parse(readFileSync(input, 'utf8'));
const parts = Object.values(raw.parts ?? {}) as Part[];
if (!raw.ok || raw.boolean_approximate) throw new Error('strict Sculta eval failed or used boolean approximation');
if (parts.length === 0) throw new Error('no parts in Sculta eval output');

const sum = (key: keyof Part) => parts.reduce((n, p) => n + (p[key] as number), 0);
const summary = {
  command: 'sculta eval --strict --scene --json --size 900 scene/sculta/desk.sculta',
  ok: raw.ok,
  booleanApproximate: raw.boolean_approximate,
  parts: parts.length,
  watertight: parts.filter((p) => p.watertight).length,
  consistentWinding: parts.filter((p) => p.consistent_winding).length,
  nonManifoldEdges: sum('non_manifold_edges'),
  nonManifoldVerts: sum('non_manifold_verts'),
  boundaryEdges: sum('boundary_edges'),
  degenerateFaces: sum('degenerate_faces'),
  nanVerts: sum('nan_verts'),
  verts: sum('verts'),
  tris: sum('tris'),
  warnings: raw.warnings ?? [],
};
writeFileSync(output, JSON.stringify(summary, null, 2) + '\n');
console.log(JSON.stringify(summary, null, 1));
