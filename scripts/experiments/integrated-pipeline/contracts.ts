// Pure contracts and guards shared by the Blender-free integrated candidate pipeline and its tests.
import { isAbsolute, relative } from 'node:path';

export const EXPECTED_UV_PACK = {
  checks: ['allAtlasPartsUnwrapped', 'rectsDisjoint', 'uvFiniteInRange', 'nonEmptyCoverage'],
  mappedParts: 259,
  mappedTris: 23038,
  parts: 261,
  decals: 2,
  degenerateUvTriangles: 5,
  outOfRangeCorners: 0,
} as const;

export const EXPECTED_NEUTRAL = {
  nodes: 21,
  receivers: 10,
  receiverNames: [
    'static', 'desk_baked', 'kbd_accent', 'paddle_glyphs', 'fan_blades',
    'cat_body', 'cat_head', 'cat_tail', 'shadow_floor', 'shadow_wall',
  ],
  auxNames: [
    'screen_laptop', 'screen_monitor', 'ring', 'led_kbd', 'led_paddle',
    'led_srv_0', 'led_srv_1', 'led_srv_2', 'led_srv_3', 'led_srv_4', 'led_srv_5',
  ],
  totalTriangles: 23908,
  materialCount: 70,
} as const;

export const EXPECTED_COMPOSITOR_CHECKS = [
  'coverageNonEmpty', 'rasterComplete', 'decalOverlayPresent', 'decalMaskConsistent',
  'decalIslandsNeverSampleInvalidZero', 'finiteLuminance', 'budget2048', 'budget1024',
  'selfLossyFinite',
] as const;

export const LIGHTBAKER_BAKE_SETTINGS = {
  texelsPerMeter: 352,
  tileSize: 6,
  chartAngleDeg: 66,
  padding: 2,
  atlasWidth: 4096,
  sunSamples: 16,
  aoRays: 128,
  giRays: 768,
  bounces: 3,
  giFilter: 2,
  aoLift: 0.001,
  aoFalloff: 0,
  aoValidity: 'surface',
} as const;

export const POSTER = {
  glowEdge: 0.08,
  backlight: { day: 0.35, night: 0.55 },
  skyFlipY: true,
} as const;

/** Production build.py room fade weight for a mapped Sculta source part. */
export function sourcePartRoom(receiver: string, part: string): number {
  if (receiver !== 'static') return 0;
  // build.py build_room: window frame/sash/sill members carry room=0.5.
  if (/^(?:wf_|ws|sill$)/.test(part)) return 0.5;
  // build.py build_desk: feet, lower columns and levelers keep the default room=0.
  if (/^(?:foot_|lower_|levelers$)/.test(part)) return 0;
  return 1;
}

/** Production build.py: only lower_* static steel columns carry the legcol attribute. */
export function isLegcolSourcePart(receiver: string, part: string, material: string): boolean {
  return receiver === 'static' && /^lower_/.test(part) && material === 'steel';
}

export function isPathContained(parent: string, child: string): boolean {
  const rel = relative(parent, child);
  return rel !== '' && !rel.startsWith('..') && !isAbsolute(rel);
}

function isFiniteNumberArray(a: unknown): a is number[] {
  return Array.isArray(a) && a.every((v) => typeof v === 'number' && Number.isFinite(v));
}

export function neutralContractErrors(neutral: any, exp = EXPECTED_NEUTRAL): string[] {
  const errors: string[] = [];
  if (!neutral || typeof neutral !== 'object') return ['neutral: not an object'];
  const nodes = Array.isArray(neutral.nodes) ? neutral.nodes : [];
  if (nodes.length !== exp.nodes) errors.push(`nodes: ${nodes.length} != ${exp.nodes}`);
  const receivers = nodes.filter((n: any) => n?.receiver === true);
  if (receivers.length !== exp.receivers) errors.push(`receivers: ${receivers.length} != ${exp.receivers}`);
  const names = new Set<string>();
  for (const n of nodes) {
    if (typeof n?.name !== 'string' || !n.name) { errors.push('node nameless'); continue; }
    if (names.has(n.name)) errors.push(`${n.name}: duplicate node`);
    names.add(n.name);
  }
  for (const n of exp.receiverNames) if (!names.has(n)) errors.push(`missing receiver node ${n}`);
  for (const n of exp.auxNames) if (!names.has(n)) errors.push(`missing aux node ${n}`);
  if (Object.keys(neutral.materials ?? {}).length !== exp.materialCount) {
    errors.push(`materials: ${Object.keys(neutral.materials ?? {}).length} != ${exp.materialCount}`);
  }

  let totalTris = 0;
  const staticRooms = new Map<number, number>();
  let staticLegcolFaces = 0;
  let declaredLegcolFaces = 0;
  for (const node of nodes) {
    const prims = Array.isArray(node?.primitives) ? node.primitives : [];
    if (!prims.length) errors.push(`${node?.name}: no primitives`);
    for (const prim of prims) {
      const name = `${node?.name}/${prim?.material}`;
      const tri = prim?.triangleCount;
      if (!Number.isInteger(tri) || tri <= 0) { errors.push(`${name}: bad triangleCount ${tri}`); continue; }
      totalTris += tri;
      const checkArr = (key: string, len: number) => {
        const arr = prim?.[key];
        if (!isFiniteNumberArray(arr)) errors.push(`${name}.${key}: missing/non-finite array`);
        else if (arr.length !== len) errors.push(`${name}.${key}: length ${arr.length} != ${len}`);
      };
      checkArr('positions', tri * 9);
      checkArr('normals', tri * 3);
      checkArr('uvw', tri);
      checkArr('room', tri);
      checkArr('group', tri);
      if (prim?.legcol !== undefined) checkArr('legcol', tri);
      if (prim?.uv0 !== undefined) checkArr('uv0', tri * 6);
      if (node?.uv0 === true && prim?.uv0 === undefined) errors.push(`${name}: missing uv0 but node uv0=true`);
      if (node?.uv0 === false && prim?.uv0 !== undefined) errors.push(`${name}: uv0 present but node uv0=false`);
      if (isFiniteNumberArray(prim?.room)) {
        for (const r of prim.room) {
          if (![0, 0.5, 1].includes(r)) errors.push(`${name}.room: unexpected ${r}`);
        }
        if (node?.name === 'static') {
          for (const r of prim.room) staticRooms.set(r, (staticRooms.get(r) ?? 0) + 1);
        } else if (!['shadow_floor', 'shadow_wall'].includes(node?.name) && prim.room.some((r: number) => r !== 0)) {
          errors.push(`${name}.room: non-static receiver has non-zero room`);
        }
      }
      if (prim?.legcol !== undefined) {
        if (node?.name !== 'static') errors.push(`${name}.legcol: legcol outside static`);
        const ones = prim.legcol.filter((v: number) => v > 0.5).length;
        if (node?.name === 'static') staticLegcolFaces += ones;
        const zeros = prim.legcol.length - ones;
        if (ones > 0 && zeros > 0) {
          // valid mixed primitive; only count strict 0/1 values
        }
        if (prim.legcol.some((v: number) => v !== 0 && v !== 1)) errors.push(`${name}.legcol: non-binary values`);
      }
    }
    if (node?.name === 'static') {
      declaredLegcolFaces = Number(node.legcolFaces);
      if (!Number.isInteger(declaredLegcolFaces)) errors.push(`static.legcolFaces: missing/integer ${node?.legcolFaces}`);
    }
  }
  if (totalTris !== exp.totalTriangles) {
    errors.push(`total triangles: ${totalTris} != ${exp.totalTriangles}`);
  }
  for (const r of [0, 0.5, 1]) {
    if (!(staticRooms.get(r)! > 0)) errors.push(`static room distribution: missing room=${r} faces`);
  }
  if (staticLegcolFaces <= 0) errors.push('static legcol: no faces marked');
  if (declaredLegcolFaces !== staticLegcolFaces) {
    errors.push(`static legcolFaces: ${declaredLegcolFaces} != marked ${staticLegcolFaces}`);
  }
  return errors;
}

export function uvPackContractErrors(report: any): string[] {
  const errors: string[] = [];
  if (!report || typeof report !== 'object') return ['uv report missing'];
  const checks = report.checks;
  if (!checks || typeof checks !== 'object') errors.push('uv checks missing');
  else {
    for (const k of EXPECTED_UV_PACK.checks) {
      if (checks[k] !== true) errors.push(`uv checks.${k}: not true`);
    }
    if (Object.values(checks).some((v) => v !== true)) errors.push('uv checks: false value');
  }
  const geom = report.geometry ?? {};
  const expected: [string, unknown, unknown][] = [
    ['geometry.mappedParts', geom.mappedParts, EXPECTED_UV_PACK.mappedParts],
    ['geometry.mappedTris', geom.mappedTris, EXPECTED_UV_PACK.mappedTris],
    ['geometry.degenerateUvTriangles', geom.degenerateUvTriangles, EXPECTED_UV_PACK.degenerateUvTriangles],
    ['geometry.outOfRangeCorners', geom.outOfRangeCorners, EXPECTED_UV_PACK.outOfRangeCorners],
    ['atlas.partCount', report.atlas?.partCount, EXPECTED_UV_PACK.mappedParts],
    ['atlas.decalCount', report.atlas?.decalCount, EXPECTED_UV_PACK.decals],
    ['parts.length', Array.isArray(report.parts) ? report.parts.length : undefined, EXPECTED_UV_PACK.parts],
    ['atlas.nonOverlappingRectPairs', report.atlas?.nonOverlappingRectPairs, true],
  ];
  for (const [k, got, want] of expected) if (got !== want) errors.push(`${k}: ${got} != ${want}`);
  const decalKeys = Object.keys(report.decals ?? {}).sort();
  if (decalKeys.join(',') !== 'shadow_floor,shadow_wall') errors.push(`decals keys: ${decalKeys.join(',')}`);
  const partNames = Array.isArray(report.parts) ? report.parts.map((p: any) => p?.name) : [];
  if (new Set(partNames).size !== partNames.length) errors.push('parts: duplicate names');
  if (!partNames.includes('shadow_floor') || !partNames.includes('shadow_wall')) errors.push('parts: decals missing');
  return errors;
}

export function compositorChecksErrors(report: any): string[] {
  const errors: string[] = [];
  if (!report || typeof report !== 'object') return ['compositor report missing'];
  for (const rig of ['day', 'night']) {
    const r = report.rigs?.[rig];
    if (!r) { errors.push(`compositor rig ${rig} missing`); continue; }
    for (const k of EXPECTED_COMPOSITOR_CHECKS) {
      if (r.checks?.[k] !== true) errors.push(`compositor ${rig}.checks.${k}: not true`);
    }
    if (!(Number(r.comparison?.coverageTexels) > 0)) errors.push(`compositor ${rig}: no covered texels`);
    if (r.comparison?.missingUv !== 0) errors.push(`compositor ${rig}: missingUv=${r.comparison?.missingUv}`);
    if (!(Number(r.comparison?.decalTexels) > 0)) errors.push(`compositor ${rig}: decalTexels missing`);
  }
  return errors;
}

export function compositorProceduralErrors(report: any): string[] {
  const errors: string[] = [];
  if (!report || typeof report !== 'object') return ['compositor report missing'];
  if (report.proceduralMaterials !== true) errors.push('proceduralMaterials not true');
  if (report.radialBlades !== true) errors.push('radialBlades not true');
  for (const rig of ['day', 'night']) {
    const n = Number(report.rigs?.[rig]?.comparison?.radialAveragedTexels);
    if (!(Number.isFinite(n) && n > 0)) errors.push(`compositor ${rig}: radialAveragedTexels not > 0`);
  }
  return errors;
}

export function assemblyContractErrors(report: any): string[] {
  const errors: string[] = [];
  if (!report || typeof report !== 'object') return ['assembly report missing'];
  const checkEmpty = (path: string, value: any) => {
    if (!Array.isArray(value)) errors.push(`${path}: missing array`);
    else if (value.length !== 0) errors.push(`${path}: ${value.length} entries (${value.slice(0, 4).join(', ')})`);
  };
  checkEmpty('sourceParts.missingFromInput', report.sourceParts?.missingFromInput);
  checkEmpty('geometry.missingAtlasUV', report.geometry?.missingAtlasUV);
  checkEmpty('geometry.missingRuntimeUV', report.geometry?.missingRuntimeUV);
  checkEmpty('geometry.missingMesh', report.geometry?.missingMesh);
  if (!Array.isArray(report.geometry?.mappedFromSculta) || report.geometry.mappedFromSculta.length !== 10) {
    errors.push(`geometry.mappedFromSculta: expected 10 mapped targets`);
  }
  if (report.sourceParts?.unmappedInInput?.length) {
    errors.push(`sourceParts.unmappedInInput: ${report.sourceParts.unmappedInInput.length} entries`);
  }
  return errors;
}

export function glbGeometryStats(gltf: any): { tris: number; verts: number } {
  let tris = 0;
  let verts = 0;
  const accessors = gltf?.accessors ?? [];
  for (const mesh of gltf?.meshes ?? []) {
    for (const prim of mesh?.primitives ?? []) {
      const pos = accessors[prim?.attributes?.POSITION];
      if (!pos) continue;
      verts += Number(pos.count ?? 0);
      const idx = prim?.indices !== undefined ? accessors[prim.indices] : null;
      tris += Math.floor(Number(idx?.count ?? pos.count ?? 0) / 3);
    }
  }
  return { tris, verts };
}

export function parseBakeWarnings(log: string): string[] {
  return String(log).split('\n').map((l) => l.trim()).filter((l) => l.startsWith('warning:'));
}

export function bakeIdentityErrors(identity: any, manifest: any, bakeBytesSha256: string): string[] {
  const errors: string[] = [];
  if (!identity || typeof identity !== 'object') return ['bake identity sidecar missing'];
  if (identity.neutralSha256 !== manifest?.neutralSha256) errors.push('bake neutral hash mismatch');
  if (identity.sceneSha256 !== manifest?.sceneSha256) errors.push('bake scene hash mismatch');
  if (identity.rig !== manifest?.rig) errors.push('bake rig mismatch');
  if (identity.variant !== manifest?.variant) errors.push('bake variant mismatch');
  if (identity.bakeSha256 !== bakeBytesSha256) errors.push('bake file hash mismatch');
  return errors;
}

export function candidateManifestBake(baseBake: Record<string, any>): Record<string, any> {
  return {
    ...baseBake,
    // Legacy manifest fields mirror the actual Lightbaker atlas width / sunSamples, not Cycles.
    size: LIGHTBAKER_BAKE_SETTINGS.atlasWidth,
    samples: LIGHTBAKER_BAKE_SETTINGS.sunSamples,
    lightbaker: {
      ...LIGHTBAKER_BAKE_SETTINGS,
      atlas: '4096x7728 full/room, 4096x7732 wall (variant-dependent)',
      runtimeMaster: 2048,
      note: 'size/samples mirror Lightbaker atlasWidth/sunSamples; AO rays=128, GI rays=768',
    },
    experiment: {
      pipeline: 'integrated-candidate',
      source: 'Sculta canonical scene + weighted LSCM atlas',
      lighting: 'Lightbaker AO surface patch (aoLift=0.001, aoFalloff=0, aoValidity=surface)',
      compositor: 'offline composite-atlas procedural/radial/decals; 2048 master; dilation 48 rings at 4096 scale = 24 rings at 2048',
    },
  };
}

export function skyGradient(rig: 'day' | 'night'): { bottom: string; top: string } {
  return rig === 'day' ? { bottom: '#dfe8ef', top: '#a9bfd3' } : { bottom: '#101726', top: '#05070c' };
}

/** Runtime glowMaterial uShape=0: flat additive backlight, soft only near UV edges. */
export function flatGlowAlpha(u: number, v: number, edge = POSTER.glowEdge): number {
  const e = Math.min(u, 1 - u, v, 1 - v);
  const t = Math.max(0, Math.min(1, e / edge));
  return t * t * (3 - 2 * t);
}
