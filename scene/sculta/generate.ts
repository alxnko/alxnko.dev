// Canonical desk/room parametric geometry builder for the Sculta experiment.
//
// Reads the canonical scene spec (scene/assembly/desk.spec.json) and the design
// tokens, expands the full production component inventory (desk, laptop, stand,
// monitor, keyboard, pad/mouse/gamepad, fan, cat, headphones, slides, server,
// room/window/shadow overlays), and writes the Sculta-Pipe program
// scene/sculta/desk.sculta plus scene/sculta/desk.parts.json (source part -> target).
//
// Usage: bun scene/sculta/generate.ts
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..', '..');
const spec = JSON.parse(readFileSync(resolve(ROOT, 'scene/assembly/desk.spec.json'), 'utf8'));
const tokens = JSON.parse(readFileSync(resolve(ROOT, 'design/tokens.json'), 'utf8'));

const H = spec.dimensions.deskBase as number;
const SC = tokens.primitive.scene as Record<string, string>;
const G = tokens.primitive.graphite as Record<string, string>;

const num = (n: number): string => {
  if (!Number.isFinite(n)) throw new Error(`non-finite number ${n}`);
  if (Math.abs(n) < 5e-7) return '0';
  let s = n.toFixed(6);
  s = s.replace(/0+$/, '').replace(/\.$/, '');
  return s === '-0' ? '0' : s;
};
const v3 = (v: number[]): string => `(${v.map(num).join(', ')})`;
const rot = (x: number, y: number, z: number) => `rot(${num(x)}, ${num(y)}, ${num(z)})`;
const move = (x: number, y: number, z: number) => `move(${num(x)}, ${num(y)}, ${num(z)})`;
const scale = (x: number, y: number, z: number) => `scale(${num(x)}, ${num(y)}, ${num(z)})`;
const pipe = (prim: string, ...ops: string[]) => (ops.length ? `${prim} | ${ops.join(' | ')}` : prim);
const box = (w: number, d: number, h: number, at?: number[] | number[][]) => {
  if (!at) return `box(${num(w)}, ${num(d)}, ${num(h)})`;
  if (typeof (at as number[])[0] === 'number') return `box(${num(w)}, ${num(d)}, ${num(h)}, at=${v3(at as number[])})`;
  return `box(${num(w)}, ${num(d)}, ${num(h)}, at=[${(at as number[][]).map(v3).join(', ')}])`;
};
const cyl = (r: number, h: number, segs = 24, at?: number[] | number[][]) => {
  const base = `cyl(${num(r)}, ${num(h)}, segs=${segs})`;
  if (!at) return base;
  if (typeof (at as number[])[0] === 'number') return `${base} | ${move(...(at as [number, number, number]))}`;
  return `cyl(${num(r)}, ${num(h)}, segs=${segs}, at=[${(at as number[][]).map(v3).join(', ')}])`;
};
const sphere = (r: number, segs = 16, rings = 8) => `sphere(${num(r)}, segs=${segs}, rings=${rings})`;
const cone = (r0: number, r1: number, h: number, segs = 16) => `cone(${num(r0)}, ${num(r1)}, ${num(h)}, segs=${segs})`;
const torus = (R: number, r: number, segs = 32, rings = 8) => `torus(${num(R)}, ${num(r)}, segs=${segs}, rings=${rings})`;
const tube = (pts: number[][], r: number) => `tube([${pts.map(v3).join(', ')}], r=${num(r)})`;
const extrude2d = (pts: number[][], z0: number, z1: number, holes?: number[][][]) =>
  `extrude2d([${pts.map((p) => `(${num(p[0])}, ${num(p[1])})`).join(', ')}], ${num(z0)}, ${num(z1)}${holes?.length ? `, holes=[${holes.map((h) => `[${h.map((p) => `(${num(p[0])}, ${num(p[1])})`).join(', ')}]`).join(', ')}]` : ''})`;

type Mat = { color: string; rough?: number; metal?: number; emit?: string; emitStrength?: number; alpha?: number };
const hexToRgb = (h: string) => {
  h = h.replace('#', '');
  return [parseInt(h.slice(0, 2), 16) / 255, parseInt(h.slice(2, 4), 16) / 255, parseInt(h.slice(4, 6), 16) / 255];
};
const mats: Record<string, Mat> = {
  laminate: { color: SC.laminate, rough: 0.55 },
  steel: { color: SC.steel, rough: 0.35, metal: 0.6 },
  plastic: { color: G['850'], rough: 0.55 },
  plastic_mid: { color: G['750'], rough: 0.5 },
  plastic_light: { color: G['600'], rough: 0.45 },
  pad: { color: SC.pad, rough: 0.8 },
  key_dark: { color: SC.keyDark, rough: 0.5 },
  key_grey: { color: SC.keyGrey, rough: 0.5 },
  key_lime: { color: SC.keyLime, rough: 0.45 },
  kbd_case: { color: '#141416', rough: 0.55 },
  alu: { color: G['400'], rough: 0.35, metal: 0.5 },
  lstand: { color: '#131315', rough: 0.75 },
  rubber: { color: '#0a0a0b', rough: 0.9 },
  laptop: { color: '#121214', rough: 0.5 },
  laptop_lid: { color: '#151517', rough: 0.5 },
  laptop_key: { color: '#141416', rough: 0.55 },
  laptop_well: { color: '#060607', rough: 0.8 },
  touchpad: { color: '#19191c', rough: 0.45 },
  vent: { color: '#050506', rough: 0.8 },
  bezel: { color: '#0c0c0e', rough: 0.5 },
  mon_back: { color: '#161618', rough: 0.55 },
  stand: { color: SC.monitorStand, rough: 0.45, metal: 0.3 },
  stand_base: { color: '#131315', rough: 0.55 },
  fan: { color: '#3a3a3e', rough: 0.4 },
  fan_rim: { color: '#28282c', rough: 0.4 },
  fan_grille: { color: '#3c3c41', rough: 0.4 },
  fan_dark: { color: '#0b0b0c', rough: 0.45 },
  fan_back: { color: '#1c1c1f', rough: 0.55 },
  blade: { color: '#38383d', rough: 0.45 },
  gp: { color: '#19191c', rough: 0.7 },
  gp_ctl: { color: '#2b2b30', rough: 0.6 },
  gp_pad: { color: '#222226', rough: 0.5 },
  gp_well: { color: '#0c0c0d', rough: 0.7 },
  gp_bar: { color: '#2a3140', rough: 0.3 },
  hp: { color: '#8e8a83', rough: 0.6 },
  hp_soft: { color: '#7f7b75', rough: 0.8 },
  insole: { color: '#e3e9e6', rough: 0.9 },
  teeth: { color: '#f1f1ea', rough: 0.6 },
  shark_eye: { color: '#17191e', rough: 0.5 },
  shark_fin: { color: '#d7e59f', rough: 0.7 },
  shark_head: { color: '#8fc7c7', rough: 0.7 },
  shark_sole: { color: '#52bfa6', rough: 0.7 },
  cat: { color: SC.cat, rough: 0.6 },
  cat_tint: { color: SC.tintBase, rough: 0.6 },
  legend: { color: SC.legend, rough: 0.5 },
  legend_tint: { color: SC.tintBase, rough: 0.5 },
  server: { color: G['850'], rough: 0.55 },
  server_front: { color: G['800'], rough: 0.5 },
  socket_hole: { color: '#2a2a2a', rough: 0.8 },
  white: { color: G['100'], rough: 0.5 },
  pvc: { color: '#e4e2dc', rough: 0.5 },
  wall: { color: SC.wall, rough: 0.85 },
  floor: { color: SC.floor, rough: 0.65 },
  skirting: { color: '#33281f', rough: 0.65 },
  cable: { color: '#101011', rough: 0.7 },
  pbtn: { color: '#1e1e22', rough: 0.5 },
  pbtn_lime: { color: SC.keyLime, rough: 0.45 },
  screen: { color: '#dfe6ff', rough: 0.25, emit: '#dfe6ff', emitStrength: 0.8 },
  sky: { color: '#c9d6e3', rough: 0.8, emit: '#c9d6e3', emitStrength: 0.6 },
  ring_glow: { color: '#14995a', rough: 0.4, emit: '#14995a', emitStrength: 0.4 },
};

const matCode = (name: string): string => {
  const m = mats[name];
  if (!m) throw new Error(`unknown material ${name}`);
  const parts = [`color=${v3(hexToRgb(m.color))}`];
  if (m.rough !== undefined) parts.push(`roughness=${num(m.rough)}`);
  if (m.metal !== undefined) parts.push(`metallic=${num(m.metal)}`);
  if (m.emit) parts.push(`emissive=${v3(hexToRgb(m.emit))}`, `emissive_strength=${num(m.emitStrength ?? 1)}`);
  if (m.alpha !== undefined) parts.push(`alpha=${num(m.alpha)}`);
  return `mat("${name}", ${parts.join(', ')})`;
};

type Target =
  | 'static'
  | 'desk_baked'
  | 'kbd_accent'
  | 'paddle_glyphs'
  | 'cat_body'
  | 'cat_head'
  | 'cat_tail'
  | 'fan_blades'
  | 'ring'
  | 'fan_ring'
  | 'ignored';
const parts: { name: string; expr: string; target: Target; group: string }[] = [];
const runtimeTiles: Record<string, number[][]> = {};
const used = new Set<string>();
function part(name: string, geom: string, mat: string, target: Target) {
  if (used.has(name)) throw new Error(`duplicate part ${name}`);
  used.add(name);
  parts.push({ name, expr: `${geom} | ${matCode(mat)}`, target, group: target === 'ignored' ? 'ignored' : target });
}

// ------------------------------------------------------------------ shared geometry helpers
const R = Math.PI / 180;
const D = {
  TOP: [1.2, 0.6, 0.025],
  LEG_X: 0.52,
  FOOT: [0.065, 0.6, 0.032],
  LOWER_COL: [0.06, 0.045],
  LOWER_TOP: 0.68,
  UPPER_COL: [0.072, 0.056],
  UPPER_BOTTOM: 0.18,
  RAIL: [0.05, 0.3, 0.03],
  TRAY: [0.8, 0.12, 0.075],
  PADDLE: { x: 0.42, size: [0.13, 0.045, 0.022] },
  LAPTOP: { x: -0.35, y: 0.022, yaw: 27, base: [0.36, 0.265, 0.025], lid_t: 0.008, open_deg: 110, screen: [0.345, 0.216], bezel_side: 0.0075, bezel_top: 0.009, chin: 0.02, tilt: 11, front_z: 0.028 },
  LSTAND: { xs: 0.112, bar: [0.011, 0.004], pad: 0.0015, rail: [-0.126, 0.104] },
  MON: { x: 0.2, front_y: 0.17, yaw: -12, screen: [0.8, 0.335], radius: 1.5, bezel: 0.006, chin: 0.016, corner: 0.008, screen_bottom: 0.11, panel_t: 0.013, back: [0.54, 0.27, 0.038], ring_r: 0.09, ring_tube: 0.004 },
  STAND: { neck: [0.075, 0.03], base: [0.26, 0.18, 0.006], base_dy: 0 },
  KBD: { x: 0.12, front_from_edge: 0.055, yaw: 0, size: [0.4, 0.1375, 0.022], unit: 0.01905, pitch: 3, rest_on_pad: true },
  PAD: { x: 0.395, y: -0.12, size: [0.32, 0.3, 0.003], yaw: -4 },
  MOUSE: { x: 0.46, y: -0.13, yaw: -8, size: [0.105, 0.072, 0.07], tilt: 57 },
  GAMEPAD: { x: 0, y: 0.02, yaw: -5, width: 0.161 },
  FAN: { x: -0.487, y: -0.25, yaw: 6, r: 0.09, depth: 0.1, center_h: 0.106 },
  CAT: { head_w: 0.0717, head_yaw: 40, head_tilt: 6, y_shift: -0.015, phi_shift: -8, pivot: [0, 0, -0.008], head_lift: 0.005, face: process.env.CAT_FACE ?? 'sleep' },
  HEADPHONES: { x: -0.25, y: -0.198, yaw: -118, up: [0.6, 0.7, -0.2], band_r: 0.072, band_w: 0.036, band_t: 0.011, cup: [0.041, 0.05], shell: [0.03, 0.056], cushion: [0.005, 0.03] },
  SLIDES: { size: [0.11, 0.28], pair: [[0.2, -0.07, 9], [0.402, -0.03, -5]] },
  SERVER: { x: 0.84, y: 0.17, size: [0.45, 0.3, 0.18] },
  WALL_Y: 0.35,
  LEFT_X: -1.4,
  FLOOR: [4, 4],
  ROOM_H: 2.7,
  WINDOW: { y: -0.4, w: 0.9, h: 1.2, sill: 0.85, depth: 0.22 },
  SOCKET: { x: -0.67, z: 0.3 },
  CONDUIT_X: 0.66,
};

const monNeckY = () => D.MON.front_y + D.MON.panel_t + D.MON.back[2] - 0.002 + 0.012 + D.STAND.neck[1] / 2;
const laptopLift = () => D.LAPTOP.front_z + D.LAPTOP.base[1] / 2 * Math.sin(D.LAPTOP.tilt * R);
const swivelOps = (x: number, y: number, yaw: number) => [move(-x, -y, 0), rot(0, 0, yaw), move(x, y, 0)];
const rotatedBox = (w: number, d: number, h: number, center: number[], r: number[]) => pipe(box(w, d, h), rot(r[0], r[1], r[2]), move(center[0], center[1], center[2]));

// ------------------------------------------------------------------ desk + frame
const t = D.TOP[2];
part('desk_top', pipe(box(D.TOP[0], D.TOP[1], t), `bevel(vertical, 0.003, segs=2)`, move(0, 0, H - t / 2)), 'laminate', 'desk_baked');
for (const [sx, suf] of [[-1, 'm1'], [1, '1']] as const) {
  const x = sx * D.LEG_X;
  part(`foot_${suf}`, pipe(box(D.FOOT[0], D.FOOT[1], D.FOOT[2]), `bevel(vertical, 0.008, segs=2)`, move(x, 0, D.FOOT[2] / 2)), 'steel', 'static');
  part(`lower_${suf}`, pipe(box(D.LOWER_COL[0], D.LOWER_COL[1], D.LOWER_TOP - D.FOOT[2]), `bevel(vertical, 0.004, segs=1)`, move(x, 0, D.FOOT[2] + (D.LOWER_TOP - D.FOOT[2]) / 2)), 'steel', 'static');
  const topZ = H - t - D.RAIL[2];
  part(`upper_${suf}`, pipe(box(D.UPPER_COL[0], D.UPPER_COL[1], topZ - D.UPPER_BOTTOM), `bevel(vertical, 0.005, segs=2)`, move(x, 0, D.UPPER_BOTTOM + (topZ - D.UPPER_BOTTOM) / 2)), 'steel', 'desk_baked');
  part(`collar_${suf}`, pipe(box(D.UPPER_COL[0] + 0.006, D.UPPER_COL[1] + 0.006, 0.02), `bevel(vertical, 0.003, segs=1)`, move(x, 0, D.UPPER_BOTTOM + 0.01)), 'plastic', 'desk_baked');
  part(`rail_${suf}`, pipe(box(D.RAIL[0], D.RAIL[1], D.RAIL[2]), `bevel(vertical, 0.004, segs=1)`, move(x, 0, H - t - D.RAIL[2] / 2)), 'steel', 'desk_baked');
  part(`motor_${suf}`, pipe(box(0.09, 0.07, 0.05), `bevel(all, 0.006, segs=1)`, move(sx * (D.LEG_X - 0.07), 0.03, H - t - 0.03)), 'steel', 'desk_baked');
}
part('levelers', `cyl(0.012, 0.006, segs=6, at=[${[[-0.52, -0.27, 0.003], [-0.52, 0.27, 0.003], [0.52, -0.27, 0.003], [0.52, 0.27, 0.003]].map(v3).join(', ')}])`, 'plastic_mid', 'static');
part('crossbar', pipe(box(2 * D.LEG_X, 0.05, 0.03), `bevel(vertical, 0.004, segs=1)`, move(0, 0.03, H - t - 0.02)), 'steel', 'desk_baked');
const [tw, td, th] = D.TRAY;
const ty = D.TOP[1] / 2 - td / 2 - 0.02;
const tz = H - t - th;
part('tray_b', pipe(box(tw, td, 0.002), `bevel(vertical, 0.0008, segs=1)`, move(0, ty, tz)), 'steel', 'desk_baked');
part('tray_f', pipe(box(tw, 0.002, th), `bevel(vertical, 0.0008, segs=1)`, move(0, ty - td / 2, tz + th / 2)), 'steel', 'desk_baked');
part('tray_k', pipe(box(tw, 0.002, th * 0.7), `bevel(vertical, 0.0008, segs=1)`, move(0, ty + td / 2, tz + th * 0.35)), 'steel', 'desk_baked');

// paddle body + buttons + glyph geometry
const [pw, pd, ph] = D.PADDLE.size;
const padLoc = [D.PADDLE.x, -D.TOP[1] / 2 + pd / 2 - 0.012, H - t - 0.004 - ph / 2];
const paddleOps = [rot(-18, 0, 0), move(padLoc[0], padLoc[1], padLoc[2])];
part('paddle', pipe(box(pw, pd, ph), `bevel(vertical, 0.004, segs=2)`, ...paddleOps), 'plastic', 'desk_baked');
{
  const fy = -pd / 2;
  const xs = [-0.022, -0.004, 0.014, 0.032, 0.05];
  const labels = ['1', '2', '3', 'up', 'down'];
  type G = { w: number; d: number; h: number; x: number; y: number; z: number };
  const btnGroups: G[] = labels.map((lab, i) => ({ w: 0.0135, d: 0.003, h: 0.0125, x: xs[i], y: fy - 0.0012, z: 0 }));
  // combine identical buttons into one part
  const btnPos = btnGroups.map((g) => [g.x, g.y, g.z]);
  part('paddle_btns', pipe(box(0.0135, 0.003, 0.0125, btnPos), `bevel(vertical, 0.0012, segs=1)`, ...paddleOps), 'pbtn', 'desk_baked');
  labels.forEach((lab, i) => {
    const x = xs[i];
    const ly = fy - 0.0029;
    if (lab === 'up' || lab === 'down') {
      const s = lab === 'up' ? 0.0032 : -0.0032;
      const tri = [[x - 0.0034, -s * 0.8], [x + 0.0034, -s * 0.8], [x, s * 0.9]];
      const geom = pipe(extrude2d(tri, -0.0002, 0.0002), rot(90, 0, 0), move(0, ly, 0), ...paddleOps);
      part(`plab_${lab}`, geom, 'legend', 'paddle_glyphs');
    } else {
      const geom = pipe(`text3d(${JSON.stringify(lab)}, height=0.0085, depth=0.0002)`, rot(90, 0, 0), move(x, ly, 0), ...paddleOps);
      part(`plab_${lab}`, geom, 'legend', 'paddle_glyphs');
    }
  });
}

// ------------------------------------------------------------------ laptop stand
{
  const L = D.LAPTOP, St = D.LSTAND;
  const tAng = L.tilt * R;
  const hc = laptopLift();
  const hb = St.bar[0], tb = St.bar[1];
  const y0 = St.rail[0], y1 = St.rail[1];
  const MfOps = [rot(0, 0, L.yaw), move(L.x, L.y, H)];
  const topPt = (yp: number, dzp: number): [number, number] => [yp * Math.cos(tAng) - dzp * Math.sin(tAng), hc + yp * Math.sin(tAng) + dzp * Math.cos(tAng)];
  const bar = (name: string, x: number, a: [number, number], b: [number, number], h = hb, w = tb, mat = 'lstand', ext = 0) => {
    const dy = b[0] - a[0], dz = b[1] - a[1];
    const ln = Math.hypot(dy, dz) + 2 * ext;
    const ang = Math.atan2(dz, dy) / R;
    const cy = (a[0] + b[0]) / 2, cz = (a[1] + b[1]) / 2;
    part(name, pipe(box(w, ln, h), `bevel(vertical, 0.0012, segs=1)`, rot(ang, 0, 0), move(x, cy, cz), ...MfOps), mat, 'desk_baked');
  };
  const railC = -St.pad - hb / 2;
  for (const [sx, suf] of [[-1, 'm1'], [1, '1']] as const) {
    const xs = sx * St.xs;
    bar(`ls_top_${suf}`, xs, topPt(y0, railC), topPt(y1, railC));
    bar(`ls_pad_${suf}`, xs, topPt(y0 + 0.012, -St.pad / 2), topPt(y1 - 0.004, -St.pad / 2), St.pad, 0.012, 'rubber');
    const fz = 0.003 + hb / 2;
    bar(`ls_bot_${suf}`, xs, [y0 - 0.002, fz], [y1 + 0.004, fz]);
    const footPos = [y0 + 0.006, y1 - 0.004].map((yy) => [xs, yy, 0.0015]);
    part(`ls_feet_${suf}`, pipe(box(0.01, 0.016, 0.003, footPos), `bevel(vertical, 0.0008, segs=1)`, ...MfOps), 'rubber', 'desk_baked');
    const hf = topPt(y0 + 0.005, railC);
    bar(`ls_hinge_${suf}`, xs + sx * tb, [y0 + 0.004, fz], hf, 0.012, tb, 'lstand', 0.004);
    bar(`ls_lip_${suf}`, xs, topPt(-L.base[1] / 2 - 0.0035, railC - 0.002), topPt(-L.base[1] / 2 - 0.0035, 0.013), 0.0045, 0.02);
    bar(`ls_lipr_${suf}`, xs, topPt(-L.base[1] / 2 - 0.0008, -0.001), topPt(-L.base[1] / 2 - 0.0008, 0.0125), 0.0012, 0.017, 'rubber');
    const A0: [number, number] = [-0.03, fz], A1 = topPt(y1 - 0.01, railC);
    const B0: [number, number] = [y1 - 0.006, fz], B1 = topPt(-0.028, railC);
    bar(`ls_xa_${suf}`, xs + sx * tb, A0, A1, hb, tb, 'lstand', 0.004);
    bar(`ls_xb_${suf}`, xs - sx * tb, B0, B1, hb, tb, 'lstand', 0.004);
    // pivot bolts + contact bolts (cylinders through the frame)
    const d1 = [A1[0] - A0[0], A1[1] - A0[1]], d2 = [B1[0] - B0[0], B1[1] - B0[1]];
    const den = d1[0] * d2[1] - d1[1] * d2[0];
    const k = ((B0[0] - A0[0]) * d2[1] - (B0[1] - A0[1]) * d2[0]) / den;
    const X: [number, number] = [A0[0] + d1[0] * k, A0[1] + d1[1] * k];
    const bolts: { nm: string; p: [number, number] }[] = [{ nm: 'x', p: X }, { nm: 'a0', p: A0 }, { nm: 'a1', p: A1 }, { nm: 'b0', p: B0 }, { nm: 'b1', p: B1 }, { nm: 'hf', p: hf }];
    for (const b of bolts) {
      part(`ls_bolt_${b.nm}_${suf}`, pipe(`cyl(0.0032, ${num(3 * tb + 0.004)}, segs=8)`, rot(0, 90, 0), move(xs, b.p[0], b.p[1]), ...MfOps), 'lstand', 'desk_baked');
    }
  }
  for (const [nm, p] of [['rear', [y1 - 0.006, 0.003 + hb / 2]], ['front', topPt(y0 + 0.005, railC)]] as [string, [number, number]][]) {
    part(`ls_tube_${nm}`, pipe(`cyl(0.0045, ${num(2 * St.xs - tb)}, segs=12)`, rot(0, 90, 0), move(0, p[0], p[1]), ...MfOps), 'lstand', 'desk_baked');
  }
}

// ------------------------------------------------------------------ laptop
const LAP_PM = 0.0182;
const LAP_PN = 0.9 * LAP_PM;
const LAP_NGAP = 0.08 * LAP_PM;
const LAP_MAIN_U = 14.5;
const LAP_X0 = -(LAP_MAIN_U * LAP_PM + LAP_NGAP + 4 * LAP_PN) / 2;
const LAP_KEY_GAP = 0.0025;
const LAP_FROW = 0.8;
function laptopKeySlots(yBottom: number) {
  const pm = LAP_PM, pn = LAP_PN;
  const xn = LAP_X0 + LAP_MAIN_U * pm + LAP_NGAP;
  const main = [
    [1, 1, 1, 1, 5.0, 1, 1, 1.5, 1, 1],
    [2.0, ...Array(10).fill(1), 1.5, 1],
    [1.4, ...Array(11).fill(1), 2.1],
    [1.4, ...Array(12).fill(1), 1.1],
    [...Array(13).fill(1), 1.5],
  ];
  const out: [number, number, number, number][] = [];
  main.forEach((row, ri) => {
    const y = yBottom + ri * pm;
    let x = LAP_X0;
    for (const wu of row) {
      out.push([x + wu * pm / 2, y, wu * pm, pm]);
      x += wu * pm;
    }
  });
  for (let ri = 0; ri < 5; ri++) {
    const y = yBottom + ri * pm;
    const cols = ri >= 2 ? 4 : 3;
    for (let c = 0; c < cols; c++) out.push([xn + (c + 0.5) * pn, y, pn, pm]);
  }
  out.push([xn + 3.5 * pn, yBottom + 0.5 * pm, pn, 2 * pm]);
  const yf = yBottom + 4 * pm + ((1 + LAP_FROW) / 2) * pm;
  const gg = 0.2 * pm;
  const pf = (LAP_MAIN_U * pm - 2 * gg) / 16;
  let x = LAP_X0;
  for (let i = 0; i < 16; i++) {
    if (i === 5 || i === 9) x += gg;
    out.push([x + pf / 2, yf, pf, LAP_FROW * pm]);
    x += pf;
  }
  for (let i = 0; i < 4; i++) out.push([xn + (i + 0.5) * pn, yf, pn, LAP_FROW * pm]);
  return out;
}
{
  const L = D.LAPTOP;
  const bw = L.base[0], bd = L.base[1], bh = L.base[2];
  const hc = laptopLift();
  const baseOps = [rot(L.tilt, 0, 0), move(0, 0, hc), rot(0, 0, L.yaw), move(L.x, L.y, H)];
  const lidOps = [rot(-(L.open_deg - 90), 0, 0), move(0, bd / 2 - 0.007, bh + 0.0015), ...baseOps];
  part('lap_base', pipe(box(bw, bd, bh), `bevel(vertical, 0.004, segs=2)`, move(0, 0, bh / 2), ...baseOps), 'laptop', 'desk_baked');
  const top = bh;
  const kb_y0 = -0.017;
  const slots = laptopKeySlots(kb_y0 + LAP_PM / 2 + 0.001);
  {
    const xsL = slots.map((s) => s[0]), ysL = slots.map((s) => s[1]);
    const midX = (Math.min(...xsL) + Math.max(...xsL)) / 2;
    const midY = (Math.min(...ysL) + Math.max(...ysL)) / 2;
    runtimeTiles.laptop_kbd_glow = slots.map(([cx, cy, w, d]) => [
      +(cx - midX - w / 2).toFixed(6), +(-(cy - midY) - d / 2).toFixed(6),
      +(cx - midX + w / 2).toFixed(6), +(-(cy - midY) + d / 2).toFixed(6),
    ]);
  }
  const kb_y1 = Math.max(...slots.map((s) => s[1] + s[3] / 2)) + 0.001;
  const kw = LAP_MAIN_U * LAP_PM + LAP_NGAP + 4 * LAP_PN + 0.004;
  part('lap_well', pipe(box(kw, kb_y1 - kb_y0, 0.0006), move(0, (kb_y0 + kb_y1) / 2, top + 0.0002), ...baseOps), 'laptop_well', 'desk_baked');
  // group keycaps by exact (w,d) to keep the Sculta program compact
  const keyGroups = new Map<string, { w: number; d: number; pos: number[][] }>();
  for (const [cx, cy, w, d] of slots) {
    const ww = +(w - LAP_KEY_GAP).toFixed(6), dd = +(d - LAP_KEY_GAP).toFixed(6);
    const k = `${ww}_${dd}`;
    if (!keyGroups.has(k)) keyGroups.set(k, { w: ww, d: dd, pos: [] });
    keyGroups.get(k)!.pos.push([cx, cy, top + 0.0002 + 0.0008]);
  }
  let ki = 0;
  for (const g of keyGroups.values()) {
    part(`lap_keys_${ki++}`, pipe(box(g.w, g.d, 0.0016, g.pos), ...baseOps), 'laptop_key', 'desk_baked');
  }
  const gy0 = kb_y1 + 0.004, gy1 = bd / 2 - 0.016;
  part('lap_grille', pipe(box(kw, gy1 - gy0, 0.0005), move(0, (gy0 + gy1) / 2, top + 0.0001), ...baseOps), 'laptop_well', 'desk_baked');
  const ribPos = [0, 1, 2].map((i) => [0, gy0 + (i + 1) * (gy1 - gy0) / 4, top + 0.0005]);
  part('lap_grille_ribs', pipe(box(kw - 0.004, 0.0008, 0.0004, ribPos), ...baseOps), 'laptop', 'desk_baked');
  const mainCx = LAP_X0 + LAP_MAIN_U * LAP_PM / 2;
  part('touchpad', pipe(box(0.13, 0.084, 0.0005), move(mainCx, kb_y0 - 0.008 - 0.042, top + 0.0001), ...baseOps), 'touchpad', 'desk_baked');
  const rearVents = Array.from({ length: 9 }, (_, i) => [-0.12 + i * 0.03, bd / 2 + 0.0002, bh * 0.5]);
  part('lap_vents_rear', pipe(box(0.022, 0.0012, 0.009, rearVents), ...baseOps), 'vent', 'desk_baked');
  const sideVents: number[][] = [];
  for (const sx of [-1, 1]) for (let i = 0; i < 4; i++) sideVents.push([sx * (bw / 2 + 0.0002), 0.07 - i * 0.025, bh * 0.5]);
  part('lap_vents_side', pipe(box(0.0012, 0.02, 0.006, sideVents), ...baseOps), 'vent', 'desk_baked');
  const hy = bd / 2 - 0.007, hz = bh + 0.0015;
  part('hinge', pipe(`cyl(0.0058, 0.3, segs=12)`, rot(0, 90, 0), move(0, hy, hz), ...baseOps), 'laptop', 'desk_baked');
  const sw = L.screen[0], sh = L.screen[1];
  const lh = L.chin + sh + L.bezel_top;
  part('lid', pipe(box(bw, L.lid_t, lh), `bevel(vertical, 0.003, segs=2)`, move(0, 0, lh / 2), ...lidOps), 'bezel', 'desk_baked');
  const lidPanel = pipe(box(bw * 0.7, 0.0008, lh * 0.55), `bevel(vertical, 0.0006, segs=1)`, move(0, L.lid_t / 2 + 0.0003, lh * 0.55), ...lidOps);
  part('lid_panel', lidPanel, 'laptop_lid', 'desk_baked');
  const screenLaptop = pipe(box(sw, 0.0002, sh), move(0, -L.lid_t / 2 - 0.0005, L.chin + sh / 2), ...lidOps);
  part('screen_laptop', screenLaptop, 'screen', 'ignored');
}

// ------------------------------------------------------------------ monitor (1500R)
{
  const Mo = D.MON;
  const sw = Mo.screen[0], sh = Mo.screen[1];
  const Rr = Mo.radius;
  const cx = Mo.x, fy = Mo.front_y;
  const zb = H + Mo.screen_bottom;
  const zc = zb + sh / 2;
  const half = sw / 2 / Rr;
  const pw = sw + 2 * Mo.bezel;
  const ph = sh + Mo.bezel + Mo.chin;
  const pzc = zb - Mo.chin + ph / 2;
  const hz = zc - 0.012;
  const back_d = Mo.panel_t + Mo.back[2] - 0.002;
  const neck_y = monNeckY();
  const yaw = Mo.yaw;
  const swOps = swivelOps(cx, neck_y, yaw);
  const arcPlan = (width: number, r0: number, r1: number, n: number) => {
    // width is flat x span along the arc; bend uses theta = u / radius
    const pts: number[][] = [];
    const u0 = -width / 2, u1 = width / 2;
    for (let i = 0; i <= n; i++) {
      const u = u0 + (u1 - u0) * i / n;
      const th = u / Rr;
      pts.push([cx + r0 * Math.sin(th), fy - Rr + r0 * Math.cos(th)]);
    }
    for (let i = n; i >= 0; i--) {
      const u = u0 + (u1 - u0) * i / n;
      const th = u / Rr;
      pts.push([cx + r1 * Math.sin(th), fy - Rr + r1 * Math.cos(th)]);
    }
    return pts;
  };
  // panel: rounded plan slab; ours uses arc strips with rounded-ish ends
  part('mon_panel', pipe(extrude2d(arcPlan(pw, Rr, Rr + Mo.panel_t, 32), pzc - ph / 2, pzc + ph / 2), ...swOps), 'bezel', 'desk_baked');
  const bw = Mo.back[0], bh = Mo.back[1], bd = Mo.back[2];
  part('mon_back', pipe(extrude2d(arcPlan(bw, Rr + Mo.panel_t - 0.002, Rr + back_d, 20), hz - bh / 2, hz + bh / 2), ...swOps), 'mon_back', 'desk_baked');
  // power LED dot on the lower right bezel
  {
    const u = 0.36, th = u / Rr, r = Rr - 0.0004;
    const px = cx + r * Math.sin(th), py = fy - Rr + r * Math.cos(th);
    part('mon_led', pipe(box(0.003, 0.0015, 0.0015), move(px, py, zb - 0.008), ...swOps), 'white', 'desk_baked');
  }
  const back_y = fy - Rr + (Rr + back_d);
  const nw = D.STAND.neck[0], nd = D.STAND.neck[1];
  const top_z = hz + 0.05;
  part('stand_neck', pipe(box(nw, nd, top_z - H), `bevel(vertical, 0.006, segs=2)`, move(cx, neck_y, H + (top_z - H) / 2), ...swOps), 'stand', 'desk_baked');
  part('stand_bracket', pipe(box(0.085, 0.03, 0.1), `bevel(vertical, 0.006, segs=2)`, move(cx, back_y + 0.005, hz), ...swOps), 'stand', 'desk_baked');
  const [bw_, bd_, bt_] = D.STAND.base;
  part('stand_base', pipe(box(bw_, bd_, bt_), move(cx, fy + D.STAND.base_dy, H + bt_ / 2), ...swOps), 'stand_base', 'desk_baked');
  // ring: curved emitter following the monitor back (sweep around the cylindrical bend)
  const ringR = Mo.ring_r, ringT = Mo.ring_tube;
  const ringPath: number[][] = [];
  const ringCenterD = back_d + 0.0035;
  for (let i = 0; i < 56; i++) {
    const a = (2 * Math.PI * i) / 56;
    const u = ringR * Math.cos(a);
    const th = u / Rr;
    const rad = Rr + ringCenterD;
    ringPath.push([
      cx + rad * Math.sin(th),
      fy - Rr + rad * Math.cos(th),
      hz + ringR * Math.sin(a),
    ]);
  }
  const ringProf: number[][] = [];
  for (let j = 0; j < 6; j++) {
    const b = (2 * Math.PI * j) / 6;
    ringProf.push([ringT * Math.cos(b), ringT * Math.sin(b)]);
  }
  part('ring', pipe(`sweep([${ringProf.map((q) => `(${num(q[0])}, ${num(q[1])})`).join(', ')}], [${ringPath.map(v3).join(', ')}], closed=true)`, ...swOps), 'stand', 'ring');
  // source screen strip (ignored; assembler generates exact UV geometry from spec)
  const rr = Rr - 0.0006;
  const spts: number[][] = [];
  const n = 24;
  for (let i = 0; i <= n; i++) {
    const u = -sw / 2 + sw * i / n, th = u / Rr;
    spts.push([cx + rr * Math.sin(th), fy - Rr + rr * Math.cos(th)]);
  }
  for (let i = n; i >= 0; i--) {
    const u = -sw / 2 + sw * i / n, th = u / Rr;
    spts.push([cx + (rr + 0.0002) * Math.sin(th), fy - Rr + (rr + 0.0002) * Math.cos(th)]);
  }
  part('screen_monitor', pipe(extrude2d(spts, zb, zb + sh), ...swOps), 'screen', 'ignored');
  // wall glow source quad (ignored; generated exact from spec)
  const glowCx = ringWorldX(cx, neck_y, yaw, Mo, back_y, ringR);
  const wy = D.WALL_Y - 0.004;
  part('ring_glow', pipe(box(0.9, 0.0005, 0.9), move(glowCx, wy - 0.00025, hz), rot(0, 0, 0)), 'ring_glow', 'ignored');
}
function ringWorldX(cx: number, neckY: number, yaw: number, Mo: typeof D.MON, back_y: number, ringR: number) {
  // monitor-local ring center is on the neck axis in x; swivel rotates about (cx, neckY)
  return cx; // ring and glow share the swivel axis in x at this scale
}

// ------------------------------------------------------------------ keyboard
{
  const K = D.KBD;
  const kw = K.size[0], kd = K.size[1], kh = K.size[2];
  const u = K.unit;
  const border = 0.0095;
  const front = -D.TOP[1] / 2 + K.front_from_edge;
  const cy = front + kd / 2;
  const lift = kd / 2 * Math.sin(K.pitch * R) + 0.0005;
  const rollDeg = Math.atan2(D.PAD.size[2] + 0.0005, kw) / R;
  const kbdOps = [rot(K.pitch, 0, 0), move(kw / 2, 0, 0), rot(0, -rollDeg, 0), move(-kw / 2, 0, 0), move(K.x, cy, H + lift)];
  const kbdFlat = (geom: string) => pipe(geom, ...kbdOps);
  part('kbd_case', kbdFlat(pipe(box(kw, kd, kh), `bevel(vertical, 0.004, segs=2)`, move(0, 0, kh / 2))), 'kbd_case', 'desk_baked');
  const x0 = -20 * u / 2;
  const topRowY = kd / 2 - border - u / 2;
  const fgap = 0.004;
  const rowY = (ri: number) => topRowY - ri * u - (ri > 0 ? fgap : 0);
  const iy0 = rowY(5) - u / 2 - 0.0008, iy1 = topRowY + u / 2 + 0.0008;
  const ix0 = x0 - 0.0008, ix1 = -x0 + 0.0008;
  const rh = 0.0045;
  const rims: [string, number, number, number, number][] = [
    ['kbd_rim_f', -kw / 2, kw / 2, -kd / 2, iy0],
    ['kbd_rim_b', -kw / 2, kw / 2, iy1, kd / 2],
    ['kbd_rim_l', -kw / 2, ix0, iy0, iy1],
    ['kbd_rim_r', ix1, kw / 2, iy0, iy1],
  ];
  for (const [nm, a, b, c, d] of rims) {
    part(nm, kbdFlat(pipe(box(b - a, d - c, rh), `bevel(vertical, 0.0015, segs=1)`, move((a + b) / 2, (c + d) / 2, kh + rh / 2 - 0.001))), 'kbd_case', 'desk_baked');
  }
  const rowSpecs = [
    [[1, 'l'], 0.5, ...Array(4).fill([1, 'd']), 0.5, ...Array(4).fill([1, 'g']), 0.5, ...Array(4).fill([1, 'd']), 0.5, [1, 'g']],
    [...Array(13).fill([1, 'd']), [2, 'l'], [1, 'g'], [1, 'g'], [1, 'g'], [1, 'g'], [1, 'g']],
    [[1.5, 'g'], ...Array(12).fill([1, 'd']), [1.5, 'd'], [1, 'g'], [1, 'd'], [1, 'd'], [1, 'd']],
    [[1.75, 'g'], ...Array(11).fill([1, 'd']), [2.25, 'g'], [1, 'g'], [1, 'd'], [1, 'd'], [1, 'd']],
    [[2.25, 'g'], ...Array(10).fill([1, 'd']), [1.75, 'g'], [1, 'l'], [1, 'g'], [1, 'd'], [1, 'd'], [1, 'd']],
    [[1.25, 'g'], [1.25, 'g'], [1.25, 'g'], [6.25, 'l'], [1, 'g'], [1, 'g'], [1, 'g'], [1, 'l'], [1, 'l'], [1, 'l'], [2, 'd'], [1, 'd']],
  ];
  const rowProfile = [[0.0112, 9], [0.0108, 7], [0.0094, 3], [0.0088, 0], [0.0092, -4], [0.0094, -7]];
  const kbdGroups = new Map<string, { w: number; d: number; h: number; mat: string; target: Target; pos: number[][] }>();
  const kbdSlots: [number, number, number, number][] = [];
  const addKey = (cx: number, cy: number, w: number, d: number, h: number, col: string) => {
    kbdSlots.push([cx, cy, w, d]);
    const mat = col === 'l' ? 'key_lime' : col === 'g' ? 'key_grey' : 'key_dark';
    const target: Target = col === 'l' ? 'kbd_accent' : 'desk_baked';
    const ww = +(w - 0.0008).toFixed(6), dd = +(d - 0.0008).toFixed(6), hh = +h.toFixed(6);
    const key = `${mat}_${ww}_${dd}_${hh}`;
    if (!kbdGroups.has(key)) kbdGroups.set(key, { w: ww, d: dd, h: hh, mat, target, pos: [] });
    kbdGroups.get(key)!.pos.push([cx, cy, kh - 0.0005]);
  };
  rowSpecs.forEach((row, ri) => {
    const [h, tilt] = rowProfile[ri];
    let x = x0;
    let riIdx = 0;
    for (const item of row) {
      if (typeof item === 'number') { x += item * u; continue; }
      const [wu, col] = item as [number, string];
      addKey(x + (wu * u) / 2, rowY(ri), wu * u, u, h, col);
      x += wu * u;
      riIdx++;
    }
    void tilt;
  });
  for (const [ri, xu, col] of [[2, 19, 'g'], [4, 19, 'l']] as [number, number, string][]) {
    const h = (rowProfile[ri][0] + rowProfile[ri + 1][0]) / 2;
    addKey(x0 + (xu + 0.5) * u, (rowY(ri) + rowY(ri + 1)) / 2, u, 2 * u, h, col);
  }
  {
    const midY = (iy0 + iy1) / 2;
    runtimeTiles.kbd_glow = kbdSlots.map(([cx, cy, w, d]) => [
      +(cx - w / 2).toFixed(6), +(-(cy - midY) - d / 2).toFixed(6),
      +(cx + w / 2).toFixed(6), +(-(cy - midY) + d / 2).toFixed(6),
    ]);
  }
  // OEM-style keycap: chamfered skirt, tapered top shifted back, shallow dish; 8-vert rings
  // lifted from scene/build.py::bm_keycap, closed underneath so Sculta strict watertight holds.
  const keycapLoft = (w: number, d: number, h: number) => {
    const bw = w, bd = d;
    const tw = bw - 0.0046, td = bd - 0.0052;
    const ring = (rw: number, rd: number, c: number, yoff: number) => {
      const pts: [number, number][] = [
        [rw / 2, -rd / 2 + c], [rw / 2, rd / 2 - c], [rw / 2 - c, rd / 2], [-rw / 2 + c, rd / 2],
        [-rw / 2, rd / 2 - c], [-rw / 2, -rd / 2 + c], [-rw / 2 + c, -rd / 2], [rw / 2 - c, -rd / 2],
      ];
      return `[${pts.map(([x, y]) => `(${num(x)}, ${num(y + yoff)})`).join(', ')}]`;
    };
    const r0 = ring(bw, bd, 0.0012, 0);
    const r1 = ring(tw, td, 0.0016, 0.0008);
    const r2 = ring(tw - 0.003, td - 0.003, 0.0012, 0.0008);
    return `loft([(0, ${r0}), (${num(h)}, ${r1}), (${num(h - 0.0006)}, ${r2})])`;
  };
  let kg = 0;
  for (const g of kbdGroups.values()) {
    const base = keycapLoft(g.w, g.d, g.h);
    const geom = g.pos.length === 1
      ? pipe(base, move(g.pos[0][0], g.pos[0][1], g.pos[0][2]))
      : `union([${g.pos.map((p) => pipe(base, move(p[0], p[1], p[2]))).join(', ')}])`;
    part(`kbd_keys_${kg++}`, kbdFlat(geom), g.mat, g.target);
  }
  const knobX = x0 + 16 * u, span = 4 * u, kx = knobX + span / 2;
  part('knob_plate', kbdFlat(pipe(box(span - 0.001, u - 0.002, 0.004), `bevel(vertical, 0.0012, segs=1)`, move(kx, topRowY, kh + 0.002))), 'alu', 'desk_baked');
  const smallKnobs = [0, 1, 2].map((i) => [kx - span / 2 + 0.01 + i * 0.012, topRowY, kh + 0.007]);
  part('knobs_small', kbdFlat(pipe(box(0.004, 0.004, 0.006, smallKnobs), `bevel(vertical, 0.001, segs=1)`)), 'key_dark', 'desk_baked');
  part('knob_big', kbdFlat(pipe(`cyl(0.0085, 0.013, segs=18)`, move(kx + span / 2 - 0.012, topRowY, kh + 0.0095))), 'key_dark', 'desk_baked');
}

// ------------------------------------------------------------------ pad, mouse, gamepad
{
  const P = D.PAD;
  const [w, d, pt] = P.size;
  part('pad', pipe(box(w, d, pt), `bevel(vertical, 0.0015, segs=2)`, move(0, 0, pt / 2), rot(0, 0, P.yaw), move(P.x, P.y, H)), 'pad', 'desk_baked');
}
{
  const Mo = D.MOUSE;
  const L = Mo.size[0], W = Mo.size[1], Hm = Mo.size[2];
  const lean = Math.tan((90 - Mo.tilt) * R);
  const ops = [rot(0, 0, 90 + Mo.yaw), move(Mo.x, Mo.y, H + D.PAD.size[2])];
  // hemisphere-ish loft: flat base ellipse tapering to a domed top (matches the hemi shell)
  const ringsM: [number, number][] = [
    [0.0, 1.0], [0.012, 0.985], [0.025, 0.94], [0.04, 0.84], [0.052, 0.70], [0.061, 0.52], [0.067, 0.30], [0.07, 0.12],
  ];
  const mouseLoft = ringsM.map(([zz, k]) => {
    const pts: number[][] = [];
    for (let i = 0; i < 20; i++) {
      const a = (2 * Math.PI * i) / 20;
      pts.push([L / 2 * k * Math.cos(a), W / 2 * k * Math.sin(a)]);
    }
    return `(${num(zz)}, [${pts.map((q) => `(${num(q[0])}, ${num(q[1])})`).join(', ')}])`;
  });
  part('mouse_shell', pipe(`loft([${mouseLoft.join(', ')}])`, ...ops), 'plastic', 'desk_baked');
  part('mouse_base', pipe(`cyl(1, 0.005, segs=24)`, scale(L / 2 + 0.003, W / 2 + 0.004, 1), move(0, 0, 0.0025), ...ops), 'plastic_mid', 'desk_baked');
  part('mouse_wheel', pipe(`cyl(0.0075, 0.006, segs=14)`, rot(90, 0, 0), move(L * 0.16, -Hm * lean * 0.44, Hm * 0.8), ...ops), 'plastic_light', 'desk_baked');
}
{
  // DS4-inspired controller, matte black; flat extruded silhouette with beveled rim.
  const GP_HALF: [number, number][] = [
    [0.0, 0.031], [0.03, 0.032], [0.052, 0.031], [0.066, 0.028], [0.075, 0.02], [0.0795, 0.008],
    [0.0805, -0.008], [0.079, -0.025], [0.074, -0.042], [0.066, -0.056], [0.056, -0.064],
    [0.046, -0.065], [0.038, -0.058], [0.033, -0.043], [0.028, -0.03], [0.018, -0.023], [0.0, -0.021],
  ];
  const outline = [...GP_HALF, ...GP_HALF.slice(1, -1).reverse().map(([x, y]) => [-x, y] as [number, number])];
  const T = 0.03;
  const Gp = D.GAMEPAD;
  const ops = [rot(0, 0, Gp.yaw), move(Gp.x, Gp.y, H)];
  part('gp_body', pipe(extrude2d(outline, 0, T), `bevel(vertical, 0.006, segs=2)`, ...ops), 'gp', 'desk_baked');
  const add = (name: string, geom: string, mat: string) => part(name, pipe(geom, ...ops), mat, 'desk_baked');
  add('gp_touchpad', pipe(box(0.056, 0.03, 0.0026), `bevel(vertical, 0.002, segs=1)`, move(0, 0.013, T + 0.0001)), 'gp_pad');
  add('gp_touch_gap', box(0.0585, 0.0325, 0.0008, [0, 0.013, T - 0.0002]), 'gp_well');
  for (const sx of [-1, 1]) {
    add(`gp_opt${sx < 0 ? 'm1' : '1'}`, pipe(box(0.0035, 0.009, 0.003), `bevel(vertical, 0.001, segs=1)`, rot(0, 0, sx * -18), move(sx * 0.036, 0.021, T + 0.0009)), 'gp_ctl');
  }
  const dx = -0.052, dy = 0.004;
  add('gp_dpad_well', pipe(`cyl(0.0175, 0.0012, segs=16)`, move(dx, dy, T)), 'gp_well');
  const dpadPos = [[dx, dy + 0.0078, T + 0.0015], [dx + 0.0078, dy, T + 0.0015], [dx, dy - 0.0078, T + 0.0015], [dx - 0.0078, dy, T + 0.0015]];
  add('gp_dpad_v', pipe(box(0.0072, 0.0095, 0.0038, [dpadPos[0], dpadPos[2]]), `bevel(vertical, 0.001, segs=1)`), 'gp_ctl');
  add('gp_dpad_h', pipe(box(0.0095, 0.0072, 0.0038, [dpadPos[1], dpadPos[3]]), `bevel(vertical, 0.001, segs=1)`), 'gp_ctl');
  const bx = 0.052, by = 0.004;
  add('gp_btn_well', pipe(`cyl(0.0185, 0.0012, segs=16)`, move(bx, by, T)), 'gp_well');
  const btnPos = [[0, 0.0098], [0.0098, 0], [0, -0.0098], [-0.0098, 0]].map(([ox, oy]) => [bx + ox, by + oy, T + 0.0017]);
  add('gp_btns', pipe(`cyl(0.0048, 0.0042, segs=10, at=[${btnPos.map(v3).join(', ')}])`), 'gp_ctl');
  for (const sx of [-1, 1]) {
    const x = sx * 0.024, y = -0.018;
    const suf = sx < 0 ? 'm1' : '1';
    add(`gp_stick_well_${suf}`, pipe(`cyl(0.0135, 0.0012, segs=16)`, move(x, y, T)), 'gp_well');
    add(`gp_stick_stem_${suf}`, pipe(`cyl(0.0045, 0.009, segs=12)`, move(x, y, T + 0.0041)), 'gp_ctl');
    add(`gp_stick_cap_${suf}`, pipe(`cyl(0.0105, 0.0042, segs=16)`, move(x, y, T + 0.0103)), 'gp_ctl');
    add(`gp_stick_dish_${suf}`, pipe(`cyl(0.0082, 0.0012, segs=24)`, move(x, y, T + 0.0136)), 'gp_well');
  }
  for (const sx of [-1, 1]) {
    const suf = sx < 0 ? 'm1' : '1';
    add(`gp_l1_${suf}`, pipe(box(0.03, 0.008, 0.007), `bevel(vertical, 0.002, segs=1)`, move(sx * 0.052, 0.033, T - 0.0065)), 'gp_ctl');
    add(`gp_l2_${suf}`, pipe(box(0.026, 0.01, 0.01), `bevel(vertical, 0.002, segs=1)`, move(sx * 0.054, 0.031, T - 0.019)), 'gp_ctl');
  }
  add('gp_lightbar', pipe(box(0.052, 0.0022, 0.0035), `bevel(vertical, 0.0008, segs=1)`, move(0, 0.0318, T - 0.004)), 'gp_bar');
}

// ------------------------------------------------------------------ fan + cat
const fanOps = (x: number, y: number, z: number, yaw = D.FAN.yaw) => [rot(0, 0, yaw), move(x, y, z)];
const fanCenter = [D.FAN.x, D.FAN.y, H + D.FAN.center_h];
{
  const F = D.FAN;
  const r = F.r, dep = F.depth, fy = -dep / 2;
  const ops = fanOps(F.x, F.y, H + F.center_h);
  const fpart = (name: string, geom: string, mat: string, target: Target = 'desk_baked') => part(name, pipe(geom, ...ops), mat, target);
  fpart('fan_housing', pipe(`pipe(${num(r)}, ${num(r - 0.006)}, ${num(dep)}, segs=48)`, rot(90, 0, 0)), 'fan');
  fpart('fan_lip_back', pipe(torus(r - 0.003, 0.0035, 40, 4), rot(90, 0, 0), move(0, dep / 2, 0)), 'fan');
  fpart('fan_bezel', pipe(`pipe(${num(r + 0.0006)}, ${num(r - 0.0105)}, 0.004, segs=48)`, rot(90, 0, 0), move(0, fy - 0.0015, 0)), 'fan_rim');
  fpart('fan_rear', pipe(`cyl(${num(r - 0.006)}, 0.003, segs=24)`, rot(90, 0, 0), move(0, dep / 2 - 0.006, 0)), 'fan_back');
  for (const rr of [0.03, 0.055, 0.075]) {
    fpart(`fan_rgr_${String(rr).replace('.', '')}`, pipe(torus(rr, 0.0012, 16, 3), rot(90, 0, 0), move(0, dep / 2 - 0.008, 0)), 'fan_grille');
  }
  fpart('fan_motor', pipe(`cyl(0.026, 0.03, segs=12)`, rot(90, 0, 0), move(0, dep / 2 - 0.022, 0)), 'fan_back');
  const gy = fy + 0.003;
  for (let i = 0; i < 9; i++) {
    const rr = 0.035 + i * (0.0795 - 0.035) / 8;
    fpart(`fan_gr_${i}`, pipe(torus(rr, 0.0007, 32, 3), rot(90, 0, 0), move(0, gy, 0)), 'fan_grille');
  }
  for (let i = 0; i < 4; i++) {
    const a = (2 * Math.PI * i) / 4 + 45 * R;
    const mid = (0.024 + r - 0.008) / 2;
    fpart(`fan_spoke_${i}`, pipe(box(r - 0.032, 0.0018, 0.0018), rot(0, -a / R, 0), move(mid * Math.cos(a), gy, mid * Math.sin(a))), 'fan_grille');
  }
  fpart('fan_cap', pipe(`cyl(0.03, 0.011, segs=32)`, rot(90, 0, 0), move(0, fy + 0.0045, 0)), 'fan');
  const discFront = fy - 0.001 - 0.0014;
  fpart('fan_disc', pipe(`cyl(0.0245, 0.0016, segs=32)`, rot(90, 0, 0), move(0, discFront + 0.0008, 0)), 'fan_dark');
  fpart('fan_button', pipe(`cyl(0.0034, 0.0014, segs=12)`, rot(90, 0, 0), move(0, discFront - 0.0005, -0.0155)), 'fan_grille');
  // U bracket + base plate + pivots
  const bz = -F.center_h + 0.0035;
  const ax = r + 0.012;
  for (const sx of [-1, 1]) {
    const suf = sx < 0 ? 'm1' : '1';
    const armH = 0.012 - bz;
    fpart(`fan_arm_${suf}`, pipe(box(0.007, 0.028, armH), `bevel(vertical, 0.0015, segs=1)`, move(sx * ax, 0, bz + armH / 2)), 'fan');
    fpart(`fan_pivot_${suf}`, pipe(`cyl(0.012, 0.008, segs=20)`, rot(0, 90, 0), move(sx * (ax + 0.0065), 0, 0)), 'fan_rim');
    fpart(`fan_pin_${suf}`, pipe(`cyl(0.018, 0.007, segs=24)`, rot(0, 90, 0), move(sx * ax, 0, 0)), 'fan');
  }
  fpart('fan_bracket_bottom', box(2 * ax + 0.014, 0.028, 0.007, [0, 0, bz + 0.0035]), 'fan');
  const plate = pipe(
    box(2 * ax + 0.014, 0.078, 0.005),
    `bevel(vertical, 0.018, segs=2)`,
    move(0, 0, -F.center_h + 0.0025),
  );
  fpart('fan_plate', plate, 'fan_rim');
  // runtime ring: annular torus on the bezel face
  part('fan_ring', pipe(torus(r - 0.0052, 0.0026, 56, 4), scale(1, 1, 0.0011 / 0.0026), rot(90, 0, 0), move(0, fy - 0.0035, 0), ...ops), 'cat_tint', 'fan_ring');
  // blades: five twisted 4x3 grid sheets (same grid/twist as scene/build.py), pivoted at the hub
  const bladeOps = [move(0, -0.004, 0), ...ops];
  for (let bi = 0; bi < 5; bi++) {
    const a0 = (2 * Math.PI * bi) / 5;
    const rows: string[][] = [];
    for (let ri = 0; ri < 4; ri++) {
      const rn = ri / 3;
      const rad = 0.020 + ((0.074 - 0.020) * rn);
      const chord = 0.58 + 0.32 * rn;
      const row: string[] = [];
      for (let ci = 0; ci < 4; ci++) {
        const c = ci / 3 - 0.5;
        const a = a0 + c * chord;
        const camber = 0.0034 * (1.0 - 4.0 * c * c) * (0.55 + 0.45 * rn);
        const twist = c * 0.017 * (1.0 - 0.42 * rn) + camber * 0.65;
        // sheet() thickens symmetrically about the input surface; offset by half the 2.0 mm thickness
        // so the finished blade matches build.py's cambered extrusion toward +Y.
        row.push(v3([rad * Math.cos(a), twist + 0.0010, rad * Math.sin(a)]));
      }
      rows.push(row);
    }
    const grid = `[${rows.map((r) => `[${r.join(', ')}]`).join(', ')}]`;
    part(`fan_blade_${bi}`, pipe(`sheet(${grid}, t=0.0020)`, ...bladeOps), 'blade', 'fan_blades');
  }
}

// cat built in the fan/cat frame, following build_cat's smooth figurine (lofted rounded
// diamond head, rounded ears, overlapping lofted body lobes, swept paws/tail).
{
  const F = D.FAN, Ct = D.CAT;
  const rt = F.r + 0.001;
  const base = [F.x, F.y, H + F.center_h + rt];
  const fanYaw = F.yaw;
  const W = (p: number[]) => [
    base[0] + Math.cos(fanYaw * R) * p[0] - Math.sin(fanYaw * R) * p[1],
    base[1] + Math.sin(fanYaw * R) * p[0] + Math.cos(fanYaw * R) * p[1],
    base[2] + p[2],
  ];
  const A = (phi: number, y: number, h: number) => {
    const a = (phi + Ct.phi_shift) * R;
    const rr = rt + h - 0.0025;
    return [rr * Math.sin(a), y + Ct.y_shift, rr * Math.cos(a) - rt];
  };
  const signPow = (x: number, e: number) => (x ? Math.sign(x) * Math.abs(x) ** e : 0);
  const catmull = (pts: number[][], samples: number) => {
    const ext = [
      pts[0].map((v, i) => 2 * v - pts[1][i]),
      ...pts,
      pts[pts.length - 1].map((v, i) => 2 * v - pts[pts.length - 2][i]),
    ];
    const out: number[][] = [];
    for (let i = 1; i < ext.length - 2; i++) {
      const [p0, p1, p2, p3] = [ext[i - 1], ext[i], ext[i + 1], ext[i + 2]];
      for (let s = 0; s < samples; s++) {
        const t = s / samples, t2 = t * t, t3 = t2 * t;
        out.push(p0.map((_, k) => 0.5 * (
          2 * p1[k] + (-p0[k] + p2[k]) * t + (2 * p0[k] - 5 * p1[k] + 4 * p2[k] - p3[k]) * t2
          + (-p0[k] + 3 * p1[k] - 3 * p2[k] + p3[k]) * t3
        )));
      }
    }
    out.push(pts[pts.length - 1]);
    return out;
  };
  const circleProf = (r: number, n: number) =>
    Array.from({ length: n }, (_, i) => [r * Math.cos(2 * Math.PI * i / n), r * Math.sin(2 * Math.PI * i / n)]);
  const sweepStr = (prof: number[][], path: number[][], scaleEnd = 1) =>
    `sweep([${prof.map(v3).join(', ')}], [${path.map(v3).join(', ')}], scale_end=${num(scaleEnd)})`;
  const loftStr = (rings: [number, number[][]][]) =>
    `loft([${rings.map(([z, pts]) => `(${num(z)}, [${pts.map((p) => `(${num(p[0])}, ${num(p[1])})`).join(', ')}])`).join(', ')}])`;
  const fanOps = [rot(0, 0, fanYaw), move(base[0], base[1], base[2])];

  // body: 7 overlapping ellipsoid lobes along the fan arc (rounded chubby loaf)
  const Y0 = -0.004, hc = 0.027, phi0 = -63, phi1 = 38;
  const arcLen = (phi1 - phi0) * R * (rt + hc);
  const bodyParams = (u: number) => {
    const bell = Math.sin(Math.PI * u) ** 0.55;
    const ry = 0.042 * bell * (0.84 + 0.26 * u + 0.06 * Math.sin(Math.PI * u));
    const rzt = 0.031 * bell * (0.92 + 0.16 * u + 0.08 * Math.sin(Math.PI * u));
    const rzb = 0.026 * bell * (0.90 + 0.14 * Math.sin(Math.PI * u));
    return { phi: phi0 + (phi1 - phi0) * u, yc: Y0 - 0.0012 * (2 * u - 1), ry, rzt, rzb };
  };
  const lobe = (u: number, rScale = 1) => {
    const p = bodyParams(u);
    const hCenter = hc + 0.5 * (p.rzt - p.rzb);
    const rz = 0.5 * (p.rzt + p.rzb);
    const cp = A(p.phi, p.yc, hCenter);
    const rTang = (arcLen / 7) * 0.56 * rScale;
    return pipe(sphere(1, 14, 8), scale(rTang, p.ry, rz), rot(0, p.phi + Ct.phi_shift, 0),
                move(cp[0], cp[1], cp[2]), ...fanOps);
  };
  const lobes = Array.from({ length: 7 }, (_, i) => lobe((i + 0.5) / 7));
  part('cat_body', `union([${lobes.slice(1, 6).join(', ')}])`, 'cat', 'cat_body');
  // hind haunch tucked into the rump lobe (soft bump on the front flank, same affine frame)
  const hip = A(-38, Y0 - 0.018, 0.022);
  const haunch = pipe(sphere(1, 10, 6), scale(0.014, 0.0115, 0.012),
                      rot(0, -38 + Ct.phi_shift, 0), move(hip[0], hip[1], hip[2]), ...fanOps);
  part('cat_rump', `union([${lobes[0]}, ${haunch}])`, 'cat', 'cat_body');
  part('cat_chest', lobes[6], 'cat', 'cat_body');
  // front paws: 12-sided curved sweeps with wider rounded end caps, asymmetric
  for (const [i, [phi, drop, ybias]] of [[27.0, 0.0, 0.0], [13.0, -0.0025, -0.0015]].entries()) {
    const pts = [
      A(phi - 1.5, Y0 + 0.002, 0.036),
      A(phi + 0.3, Y0 - 0.026, 0.032),
      A(phi + 1.1, Y0 - 0.046, 0.016),
      A(phi + 1.8, Y0 - 0.055 + ybias * 0.5, 0.000 + drop * 0.5),
      A(phi + 2.2, Y0 - 0.058 + ybias, -0.010 + drop),
    ];
    const tip = pts[pts.length - 1];
    const pawTip = pipe(sphere(1, 10, 6), scale(0.0118, 0.0118, 0.0105),
                        move(tip[0], tip[1], tip[2]), ...fanOps);
    const leg = pipe(tube(pts, 0.0102), ...fanOps);
    part(`cat_paw_${i}`, `union([${leg}, ${pawTip}])`, 'cat', 'cat_body');
  }

  // head: smooth rounded-diamond loft + optional closed-eye ridges, matching build_cat pose
  const neck = A(21, Y0 - 0.002, 0.036);
  const hcHead = [0.016, 0, 0.024 + Ct.head_lift];
  const hs = Ct.head_w / 0.064;
  const hw = 0.5 * Ct.head_w, ht = (52 / 122) * Ct.head_w, ad = 0.021 * hs;
  const [px, pyz] = [2.2, 1.5];
  const headRings: [number, number[][]][] = [];
  const nHead = 13;
  for (let i = 0; i < nHead; i++) {
    const ux = -0.997 + 1.994 * i / (nHead - 1);
    const sr = Math.max(0, 1 - Math.abs(ux) ** px) ** (1 / px);
    const pts: number[][] = [];
    for (let j = 0; j < 20; j++) {
      const th = 2 * Math.PI * j / 20;
      const cy = signPow(Math.cos(th), 2 / pyz), sz = signPow(Math.sin(th), 2 / pyz);
      let yy = hw * sr * cy;
      const zz = ht * sr * sz;
      if (sz < 0) yy *= 1 + 0.05 * (-sz);
      pts.push([-zz, yy]);                     // pre-rot frame: local x=-up, y=left
    }
    headRings.push([ad * ux, pts]);             // local z=gaze
  }
  const headParts = [loftStr(headRings)];
  if (Ct.face === 'sleep') {
    for (const sgn of [1, -1]) {
      const eyePts: number[][] = [];
      for (const t of [-1, -0.5, 0, 0.5, 1]) {
        const yy = sgn * (0.0175 + 0.0062 * t);
        const zz = 0.0030 + 0.0030 * t * t;
        const term = (Math.abs(yy) / hw) ** pyz + (Math.abs(zz) / ht) ** pyz;
        const xx = ad * Math.max(0, 1 - term ** (px / pyz)) ** (1 / px) - 0.0005;
        eyePts.push([-zz, yy, xx]);            // same pre-rot frame as the loft
      }
      headParts.push(tube(eyePts, 0.00095));
    }
  } else if (Ct.face !== 'smooth') {
    throw new Error(`unknown cat face variant: ${Ct.face}`);
  }
  const headPose = [
    move(hcHead[0], hcHead[1], hcHead[2]),
    rot(0, -Ct.head_tilt, 0),
    rot(0, 0, -90 + Ct.head_yaw),
    move(neck[0], neck[1], neck[2]),
    ...fanOps,
  ];
  const headUnion = headParts.length > 1 ? `union([${headParts.join(', ')}])` : headParts[0];
  part('cat_head', pipe(headUnion, rot(0, 90, 0), ...headPose, 'smooth(75)'), 'cat', 'cat_head');

  // ears: rounded triangular lofts with thicker bases and rounded tips, tilted outward
  for (const sgn of [1, -1]) {
    const eb = [-0.004, sgn * 0.0150, 0.002];
    const et = [-0.006, sgn * 0.0295, 0.0380];
    const dx = et[0] - eb[0], dyOut = et[1] - eb[1], dz = et[2] - eb[2];
    const L = Math.hypot(dx, dyOut, dz);
    const tilt = Math.atan2(dyOut, dz) / R;
    const earRings: [number, number[][]][] = [];
    for (let k = 0; k < 7; k++) {
      const t = 0.86 * k / 6;
      const wx = 0.0050 * (1 - 0.30 * t);
      const wy = 0.0195 * (1 - 0.77 * t);
      earRings.push([L * t, circleProf(1, 12).map(([c, s]) => [c * wx, s * wy])]);
    }
    const rxc = 0.0050 * (1 - 0.30), ryc = 0.0195 * (1 - 0.77), rc = 0.5 * (rxc + ryc);
    for (const [off, sc] of [[0.58, 0.815], [0.88, 0.475], [0.99, 0.16]] as const) {
      earRings.push([L + rc * off, circleProf(1, 12).map(([c, s]) => [c * rxc * sc, s * ryc * sc])]);
    }
    const earGeom = pipe(loftStr(earRings), rot(-sgn * tilt, 0, 0),
                         move(eb[0], eb[1], eb[2]), ...headPose, 'smooth(75)');
    part(`cat_ear_${sgn < 0 ? 0 : 1}`, earGeom, 'cat', 'cat_head');
  }

  // tail: 14-sided curved taper wrapped around the hip and forward, with a rounded tip
  const tailCtrl = [
    A(-57.0, 0.0, 0.020), A(-65.0, -0.012, 0.018), A(-66.0, -0.030, 0.012),
    A(-59.0, -0.046, 0.007), A(-48.0, -0.054, 0.005), A(-36.0, -0.058, 0.006),
    A(-24.0, -0.058, 0.009), A(-15.0, -0.055, 0.013), A(-9.0, -0.050, 0.019),
  ];
  const tEnd = tailCtrl[tailCtrl.length - 1];
  const tailTip = pipe(sphere(1, 10, 6), scale(0.0066, 0.0066, 0.0066),
                       move(tEnd[0], tEnd[1], tEnd[2]), ...fanOps);
  const tailSweep = pipe(sweepStr(circleProf(0.0118, 12), tailCtrl, 0.55), ...fanOps);
  part('cat_tail', pipe(`union([${tailSweep}, ${tailTip}])`, 'smooth(75)'), 'cat', 'cat_tail');
}

// ------------------------------------------------------------------ headphones
{
  const Hp = D.HEADPHONES;
  const Rb = Hp.band_r, bw = Hp.band_w, bt = Hp.band_t;
  const ry = Hp.cup[0], rz = Hp.cup[1];
  const s0 = Hp.shell[0], s1 = Hp.shell[1];
  const c0 = Hp.cushion[0], c1 = Hp.cushion[1];
  const cz = -0.072;
  // worn-frame pieces, then laid sideways (band horizontal) and yawed onto the desk
  const local: { name: string; expr: string; mat: string; pts?: number[][] }[] = [];
  // band: elliptical arc tube (rx=Rb, rz=Rb) flattened in Y to the band width
  local.push({
    name: 'hp_band',
    mat: 'hp',
    expr: pipe(
      `arc_tube(center=(0, 0, 0), rx=${num(Rb)}, rz=${num(Rb)}, start=-14, end=194, r=${num(bt / 2)})`,
      scale(1, bw / bt, 1),
    ),
  });
  local.push({
    name: 'hp_pad',
    mat: 'hp_soft',
    expr: pipe(
      `arc_tube(center=(0, 0, 0), rx=${num(Rb - bt / 2 - 0.004)}, rz=${num(Rb - bt / 2 - 0.004)}, start=28, end=153, r=0.0045)`,
      scale(1, (bw - 0.006) / 0.009, 1),
    ),
  });
  for (const sx of [-1, 1]) {
    const suf = sx < 0 ? 'm1' : '1';
    // slider from band end to cup top
    const top = [sx * Rb * Math.cos(14 * R), 0, -Rb * Math.sin(14 * R)];
    const bot = [sx * (s0 + s1) / 2, 0, cz + rz * 0.55];
    const dy = bot[0] - top[0], dz = bot[2] - top[2];
    const len = Math.hypot(dy, dz) + 0.01;
    const ang = Math.atan2(dy, dz) / R;
    local.push({
      name: `hp_slider${sx < 0 ? 'm1' : '1'}`,
      mat: 'hp',
      expr: pipe(box(0.008, 0.02, len), `bevel(vertical, 0.003, segs=1)`, rot(0, -ang, 0), move((top[0] + bot[0]) / 2, 0, (top[2] + bot[2]) / 2)),
    });
    // shell + cushion: oval cylinders along X, translated to cup centre
    const shellT = s1 - s0;
    const cushT = c1 - c0;
    const shellGeom = pipe(`cyl(1, 1, segs=24)`, scale(rz, ry, shellT), rot(0, 90, 0), move(sx * (s0 + s1) / 2, 0, cz));
    local.push({ name: `hp_cup${suf}`, mat: 'hp', expr: shellGeom });
    const cushGeom = pipe(`cyl(1, 1, segs=24)`, scale(rz * 0.97, ry * 0.97, cushT), rot(0, 90, 0), move(sx * (c0 + c1) / 2, 0, cz));
    local.push({ name: `hp_cush${suf}`, mat: 'hp_soft', expr: cushGeom });
  }
  // rough union bbox of worn frame, rotated Rx(-90) then Rz(yaw), to centre on the desk
  const corners: number[][] = [];
  for (const x of [-Rb - 0.01, Rb + 0.01]) for (const y of [-bw / 2, bw / 2]) for (const z of [cz - rz, Rb + 0.01]) corners.push([x, y, z]);
  const rotPt = (p: number[], rx: number, rz_: number) => {
    const [x, y, z] = p;
    const y1 = y * Math.cos(rx * R) - z * Math.sin(rx * R);
    const z1 = y * Math.sin(rx * R) + z * Math.cos(rx * R);
    return [x * Math.cos(rz_ * R) - y1 * Math.sin(rz_ * R), x * Math.sin(rz_ * R) + y1 * Math.cos(rz_ * R), z1];
  };
  const rc = corners.map((p) => rotPt(p, -90, Hp.yaw));
  const minX = Math.min(...rc.map((p) => p[0])), maxX = Math.max(...rc.map((p) => p[0]));
  const minY = Math.min(...rc.map((p) => p[1])), maxY = Math.max(...rc.map((p) => p[1]));
  const minZ = Math.min(...rc.map((p) => p[2]));
  const dx = Hp.x - (minX + maxX) / 2, dy = Hp.y - (minY + maxY) / 2, dz = H - minZ;
  for (const p of local) {
    part(p.name, pipe(p.expr, rot(-90, 0, 0), rot(0, 0, Hp.yaw), move(dx, dy, dz)), p.mat, 'desk_baked');
  }
}

// ------------------------------------------------------------------ slides (foam shark slides under the desk)
{
  const [W, L] = D.SLIDES.size;
  const smooth = (t0: number) => { const v = Math.min(Math.max(t0, 0), 1); return v * v * (3 - 2 * v); };
  const halfWidth = (y: number) => {
    const tt = (y + L / 2) / L;
    const w = W / 2 * (1.0 - 0.16 * Math.exp(-Math.pow((tt - 0.62) / 0.16, 2)) - 0.08 * tt);
    return w * Math.sqrt(Math.max(0, 1 - (2 * y / L) ** 2));
  };
  const outline = (n = 22) => {
    const pts: number[][] = [];
    for (let i = 0; i < n; i++) {
      const a = (2 * Math.PI * i) / n;
      const y = -0.5 * L * Math.cos(a);
      const x = Math.abs(Math.sin(a)) > 1e-9 ? Math.sign(Math.sin(a)) * halfWidth(y) : 0;
      pts.push([x, y]);
    }
    return pts;
  };
  const soleH = 0.024;
  const head = (y: number) => {
    const y0 = -0.47 * L, y1 = 0.03 * L;
    const u = (y - y0) / (y1 - y0);
    const hz = 0.026 + (0.05 - 0.026) * Math.sin(0.5 * Math.PI * Math.min(1, u / 0.7));
    const lip = 0.012 * (1 - smooth((u - 0.1) / 0.18));
    return { w: 0.985 * halfWidth(y), hz, lip };
  };
  for (const [k, [x, y, yaw]] of D.SLIDES.pair.entries()) {
    const ops = [rot(0, 0, yaw), move(x, y, 0)];
    const pref = `slide${k}`;
    const spart = (nm: string, geom: string, mat: string) => part(`${pref}_${nm}`, pipe(geom, ...ops), mat, 'static');
    // sole: extruded rounded outline, slight vertical bevel
    spart('sole', pipe(extrude2d(outline(26), 0, soleH), `bevel(vertical, 0.008, segs=2)`), 'shark_sole');
    // head: ellipsoid loaf over the front half
    spart('head', pipe(sphere(1, 20, 10), scale(W / 2 * 0.96, L * 0.25, 0.026), move(0, -L * 0.22, soleH + 0.024)), 'shark_head');
    // darker mouth slit (thin wedge on the toe front side)
    spart('mouth', pipe(box(W * 0.72, 0.055, 0.006), `bevel(vertical, 0.002, segs=1)`, move(0, -L * 0.36, soleH + 0.006)), 'shark_eye');
    // dorsal fin: triangle in YZ extruded across X
    const finExpr = pipe(extrude2d([[-0.092, 0.070], [-0.062, 0.070], [-0.086, 0.090]], -0.009, 0.009), rot(90, 0, 0), rot(0, 0, 90));
    spart('fin', finExpr, 'shark_fin');
    // eyes: two small dark studs on the head flanks
    for (const [sx, suf] of [[-1, 'm1'], [1, '1']] as const) {
      spart(`eye_${suf}`, pipe(sphere(0.0065, 8, 4), move(sx * W * 0.45, -L * 0.31, soleH + 0.034)), 'shark_eye');
    }
    // pectoral fins: small swept wedges at the flanks
    for (const [sx, suf] of [[-1, 'm1'], [1, '1']] as const) {
      const pts = sx < 0
        ? [[-0.02, -0.012], [0.01, -0.01], [0.02, 0.012], [-0.01, 0.008]]
        : [[0.02, -0.012], [0.02, 0.012], [-0.01, 0.01], [-0.02, -0.01]];
      spart(`pfin_${suf}`, pipe(extrude2d(pts, 0, 0.006), rot(90, 0, 0), rot(0, 0, 90), move(sx * W * 0.44, -L * 0.24, soleH + 0.012)), 'shark_fin');
    }
    // forked tail at the heel
    spart('tail', pipe(extrude2d([[-0.009, 0], [0.009, 0], [0.015, 0.02], [0, 0.011], [-0.015, 0.02]], 0, 0.006), rot(90, 0, 0), rot(0, 0, 90), move(0, L * 0.35, soleH + 0.004)), 'shark_fin');
    // teeth: small white blobs along the front mouth edge
    const teethPos = [-0.03, -0.015, 0, 0.015, 0.03].map((x) => [x, -L * 0.435, soleH + 0.008]);
    spart('teeth', pipe(box(0.007, 0.006, 0.008, teethPos), `bevel(vertical, 0.001, segs=1)`), 'teeth');
  }
}

// ------------------------------------------------------------------ server
{
  const Sv = D.SERVER;
  const [w, d, h] = Sv.size;
  const ops = [move(Sv.x, Sv.y, 0)];
  const spart = (nm: string, geom: string, mat: string) => part(`srv_${nm}`, pipe(geom, ...ops), mat, 'static');
  const fy = -d / 2;
  spart('body', pipe(box(w, d, h), `bevel(vertical, 0.004, segs=2)`, move(0, 0, h / 2)), 'server');
  spart('front', pipe(box(w - 0.03, 0.004, h - 0.012), `bevel(vertical, 0.0015, segs=1)`, move(0, fy - 0.001, h / 2)), 'server_front');
  for (const sx of [-1, 1]) {
    spart(`ear_${sx < 0 ? 'm1' : '1'}`, pipe(box(0.018, 0.006, h - 0.004), `bevel(vertical, 0.0015, segs=1)`, move(sx * (w / 2 - 0.006), fy - 0.002, h / 2)), 'server');
  }
  for (let i = 0; i < 2; i++) {
    spart(`bay_${i}`, pipe(box(0.15, 0.003, 0.045), `bevel(vertical, 0.001, segs=1)`, move(-0.1, fy - 0.004, 0.13 - i * 0.055)), 'plastic_mid');
    spart(`bayh_${i}`, box(0.03, 0.004, 0.006, [-0.04, fy - 0.0058, 0.13 - i * 0.055]), 'plastic_light');
  }
  const slotPos = Array.from({ length: 9 }, (_, i) => [0.1, fy - 0.0032, 0.145 - i * 0.012]);
  spart('slots', box(0.16, 0.0012, 0.004, slotPos), 'vent');
  spart('power', pipe(`cyl(0.005, 0.004, segs=12)`, rot(90, 0, 0), move(0.19, fy - 0.004, 0.03)), 'plastic_light');
}

// ------------------------------------------------------------------ room (static) + window
{
  const W0 = D.LEFT_X, W1 = W0 + D.FLOOR[0];
  const Y0 = D.WALL_Y - D.FLOOR[1], Y1 = D.WALL_Y;
  const Hh = D.ROOM_H;
  const Wn = D.WINDOW;
  const wy0 = Wn.y - Wn.w / 2, wy1 = Wn.y + Wn.w / 2;
  const wz0 = Wn.sill, wz1 = Wn.sill + Wn.h;
  const thick = 0.001;
  // floor slab (top face at z=0)
  part('floor', pipe(box(D.FLOOR[0], D.FLOOR[1], thick), move((W0 + W1) / 2, (Y0 + Y1) / 2, -thick / 2)), 'floor', 'static');
  // back wall slab (front face at y=WALL_Y)
  part('wall_back', pipe(box(D.FLOOR[0], thick, Hh), move((W0 + W1) / 2, Y1 + thick / 2, Hh / 2)), 'wall', 'static');
  // left wall with window opening (extruded YZ polygon with hole)
  const extrudeYZ = (ptsYZ: number[][], x0: number, x1: number, holesYZ?: number[][][]) =>
    pipe(extrude2d(ptsYZ, x0, x1, holesYZ), rot(90, 0, 0), rot(0, 0, 90));
  {
    const outer = [[Y0, 0], [Y1, 0], [Y1, Hh], [Y0, Hh]];
    const hole = [[wy0, wz0], [wy0, wz1], [wy1, wz1], [wy1, wz0]];
    part('wall_left', extrudeYZ(outer, W0 - thick, W0, [hole]), 'wall', 'static');
  }
  // reveals around the opening (4 sides: left/right/top/bottom)
  // simpler explicit reveal slabs
  part('rev_l', pipe(box(Wn.depth, 0.001, wz1 - wz0), move((W0 + W0 - Wn.depth) / 2, wy0 - 0.0005, (wz0 + wz1) / 2)), 'wall', 'static');
  part('rev_r', pipe(box(Wn.depth, 0.001, wz1 - wz0), move((W0 + W0 - Wn.depth) / 2, wy1 + 0.0005, (wz0 + wz1) / 2)), 'wall', 'static');
  part('rev_t', pipe(box(Wn.depth, wy1 - wy0, 0.001), move((W0 + W0 - Wn.depth) / 2, Wn.y, wz1 + 0.0005)), 'wall', 'static');
  // window frame + sashes (pvc)
  const fx = W0 - Wn.depth * 0.6;
  const ft = 0.06, fd = 0.07, st = 0.045, sd = 0.06, sx_ = 0.008;
  const ym = Wn.y + 0.05, mw = 0.07;
  const pvcBox = (nm: string, x0: number, x1: number, y0: number, y1: number, z0: number, z1: number) => {
    part(nm, pipe(box(x1 - x0, y1 - y0, z1 - z0), `bevel(vertical, 0.003, segs=1)`, move((x0 + x1) / 2, (y0 + y1) / 2, (z0 + z1) / 2)), 'pvc', 'static');
  };
  const fxr0 = fx - fd / 2, fxr1 = fx + fd / 2;
  pvcBox('wf_b', fxr0, fxr1, wy0, wy1, wz0, wz0 + ft);
  pvcBox('wf_t', fxr0, fxr1, wy0, wy1, wz1 - ft, wz1);
  pvcBox('wf_l', fxr0, fxr1, wy0, wy0 + ft, wz0, wz1);
  pvcBox('wf_r', fxr0, fxr1, wy1 - ft, wy1, wz0, wz1);
  pvcBox('wf_m', fxr0, fxr1 + 0.004, ym - mw / 2, ym + mw / 2, wz0, wz1);
  const sxr0 = fx - sd / 2 + sx_, sxr1 = fx + sd / 2 + sx_;
  const za = wz0 + ft - 0.004, zb = wz1 - ft + 0.004;
  for (const [side, ya, yb] of [
    ['l', wy0 + ft - 0.004, ym - mw / 2 + 0.004],
    ['r', ym + mw / 2 - 0.004, wy1 - ft + 0.004],
  ] as [string, number, number][]) {
    pvcBox(`ws${side}_b`, sxr0, sxr1, ya, yb, za, za + st);
    pvcBox(`ws${side}_t`, sxr0, sxr1, ya, yb, zb - st, zb);
    pvcBox(`ws${side}_l`, sxr0, sxr1, ya, ya + st, za, zb);
    pvcBox(`ws${side}_r`, sxr0, sxr1, yb - st, yb, za, zb);
  }
  pvcBox('ws_bar', sxr0 + 0.006, sxr1 - 0.006, wy0 + ft - 0.004, ym - mw / 2 + 0.004, wz0 + 0.42 - 0.02, wz0 + 0.42 + 0.02);
  const sillX0 = fx - fd / 2, sillX1 = W0 + 0.04;
  part('sill', pipe(box(sillX1 - sillX0, Wn.w + 0.1, 0.028), `bevel(vertical, 0.003, segs=1)`, move((sillX0 + sillX1) / 2, Wn.y, wz0 - 0.014)), 'pvc', 'static');
  // window sky source (ignored; assembler generates exact UV quad)
  part('window_sky', pipe(box(0.0005, Wn.w, Wn.h), move(fx - 0.04, Wn.y, (wz0 + wz1) / 2)), 'sky', 'ignored');
  // radiator under the window
  const rx = W0 + 0.055;
  const radPos = Array.from({ length: 10 }, (_, i) => [rx, Wn.y - 0.34 + i * 0.075, 0.4]);
  part('radiator_fins', pipe(box(0.07, 0.05, 0.5, radPos), `bevel(vertical, 0.01, segs=1)`), 'white', 'static');
  part('rad_pipe_low', pipe(`cyl(0.012, 0.76, segs=10)`, rot(90, 0, 0), move(rx, Wn.y, 0.18)), 'white', 'static');
  part('rad_pipe_high', pipe(`cyl(0.012, 0.76, segs=10)`, rot(90, 0, 0), move(rx, Wn.y, 0.62)), 'white', 'static');
  // skirting
  part('skirt_b', pipe(box(D.FLOOR[0], 0.016, 0.07), `bevel(vertical, 0.003, segs=1)`, move((W0 + W1) / 2, Y1 - 0.008, 0.035)), 'skirting', 'static');
  part('skirt_l', pipe(box(0.016, D.FLOOR[1], 0.07), `bevel(vertical, 0.003, segs=1)`, move(W0 + 0.008, (Y0 + Y1) / 2, 0.035)), 'skirting', 'static');
  // socket under the desk left end + conduit on the right
  part('socket', pipe(box(0.08, 0.009, 0.08), `bevel(vertical, 0.004, segs=2)`, move(D.SOCKET.x, Y1 - 0.0045, D.SOCKET.z)), 'white', 'static');
  for (const [dx, suf] of [[-0.01, 'm1'], [0.01, '1']] as const) {
    part(`sock_h_${suf}`, pipe(`cyl(0.0022, 0.004, segs=8)`, rot(90, 0, 0), move(D.SOCKET.x + dx, Y1 - 0.0095, D.SOCKET.z)), 'socket_hole', 'static');
  }
  part('conduit', pipe(`cyl(0.013, ${num(Hh)}, segs=10)`, move(D.CONDUIT_X, Y1 - 0.02, Hh / 2)), 'cable', 'static');
  const clipPos = [0.5, 1.2, 1.9].map((zz) => [D.CONDUIT_X, Y1 - 0.016, zz]);
  part('clips', pipe(box(0.034, 0.03, 0.016, clipPos), `bevel(vertical, 0.003, segs=1)`), 'plastic', 'static');
}

// ------------------------------------------------------------------ emit Sculta program + part map
const names = parts.map((p) => p.name);
const outDir = resolve(ROOT, 'scene/sculta');
mkdirSync(outDir, { recursive: true });
const header = [
  '# alxnko.dev desk + room scene — Sculta-Pipe parametric geometry (experiment; not production)',
  '#',
  '# GENERATED by scene/sculta/generate.ts from scene/assembly/desk.spec.json + design/tokens.json.',
  '# Do not edit by hand: edit the generator, then run `bun scene/sculta/generate.ts`.',
  '# Units: metres, Z-up Blender/Sculta frame (origin floor under desk top centre).',
  '# All parts are authored in world space; the assembler maps them into the contract nodes.',
  '',
  'units("m")',
  '',
].join('\n');
const body = parts.map((p) => `${p.name} = ${p.expr}`).join('\n');
const groups = [`group("desk_rig", [${names.map((n) => JSON.stringify(n)).join(', ')}])`].join('\n');
writeFileSync(resolve(outDir, 'desk.sculta'), `${header}${body}\n\n${groups}\n`);

const byTarget: Record<string, string[]> = {};
for (const p of parts) (byTarget[p.target] ??= []).push(p.name);
const ignored = byTarget.ignored ?? [];
delete byTarget.ignored;
const partsJson = { sourceMap: byTarget, ignored, runtimeTiles };
writeFileSync(resolve(outDir, 'desk.parts.json'), JSON.stringify(partsJson, null, 2) + '\n');
console.log(JSON.stringify({ parts: parts.length, targets: Object.fromEntries(Object.entries(byTarget).map(([k, v]) => [k, v.length])), tiles: { kbd_glow: runtimeTiles.kbd_glow?.length, laptop_kbd_glow: runtimeTiles.laptop_kbd_glow?.length }, sculta: 'scene/sculta/desk.sculta', partsJson: 'scene/sculta/desk.parts.json' }, null, 1));
