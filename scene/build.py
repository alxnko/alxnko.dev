"""Procedurally model the owner's desk (spec §6.1, §6.2, §10).

blender -b --factory-startup -P scene/build.py -- --out /var/tmp/alxnko-scene/desk.blend [--preview]

Node names follow the spec §6.2 contract exactly. Geometry is stylised-real:
chamfered boxes, shading bevels (Bevel node), baked edge wear (AO 'inside').
"""
from __future__ import annotations

import math
import random
import sys
from pathlib import Path

sys.dont_write_bytecode = True  # no __pycache__ in the repo
sys.path.insert(0, str(Path(__file__).resolve().parent))

import bmesh  # noqa: E402
import bpy  # noqa: E402
from mathutils import Matrix, Vector  # noqa: E402

import common as C  # noqa: E402
import dims as D  # noqa: E402

RNG = random.Random(20260923)
R = math.radians

# ------------------------------------------------------------------ palette
LAMINATE = "#f5f2e9"
STEEL = "#25303a"
WALL = "#f8f7f2"
FLOOR = C.SC["floor"]
PAD = "#293340"
KEY_IVORY = "#efdfc5"
KEY_MINT = "#86c8bc"
KEY_LIME = C.SC["keyLime"]     # the accent caps' own colour: runtime `rgb off` (baked neutral, R86)
# Recolourable parts (`rgb`, R86): the accent keycaps and paddle legends bake with a
# NEUTRAL grey albedo (light only, no colour bleed onto neighbours); the runtime multiplies the
# baked texel by tint / TINT_BASE (linear), day and night alike.
TINT_BASE = C.SC["tintBase"]
TINT_EDGE = C.SC["tintEdge"]
STAND_GREY = "#303a46"
GREEN = C.PRIM["green"]

PARTS_STATIC: list = []
PARTS_RIG: list = []


def tag(ob, weight=1.0, room=False):
    """Per-face atlas weight (texel density) and room flag (edge fade)."""
    me = ob.data
    rv = float(room) if not isinstance(room, bool) else (1.0 if room else 0.0)   # edge-fade weight
    for nm, val in (("uvw", float(weight)), ("room", rv)):
        a = me.attributes.get(nm) or me.attributes.new(nm, "FLOAT", "FACE")
        a.data.foreach_set("value", [val] * len(me.polygons))
    return ob


def S(ob, weight=1.0, room=False):
    PARTS_STATIC.append(tag(ob, weight, room))
    return ob


def Rg(ob, weight=1.0):
    PARTS_RIG.append(tag(ob, weight))
    return ob


def xform(ob, M):
    ob.matrix_world = M @ ob.matrix_world
    return ob


def M_at(loc, yaw=0.0, pitch=0.0, roll=0.0):
    return Matrix.Translation(Vector(loc)) @ C.euler((pitch, roll, yaw))


# ------------------------------------------------------------------ materials

def build_materials():
    m = {}
    m["laminate"] = C.mat("laminate", LAMINATE, edge=0.10, edge_hex=C.mix_hex(LAMINATE, "#8f8a7e", 0.6),
                          bevel=0.0025, noise=0.015)
    m["laminate_edge"] = C.mat("laminate_edge", C.mix_hex(LAMINATE, "#b9b3a4", 0.55), edge=0.12,
                               edge_hex=C.mix_hex(LAMINATE, "#7d786c", 0.5), bevel=0.0025)
    m["steel"] = C.mat("steel", STEEL, edge=0.35, edge_hex=C.G["500"], bevel=0.003)
    m["felt"] = C.mat("felt", "#79c6b2", rough=.9, noise=.045, bevel=0)
    m["cream"] = C.mat("cream", "#fff0cb", rough=.72, bevel=0)
    m["pad"] = C.mat("pad", PAD, edge=0.25, edge_hex=C.G["600"], bevel=0.0015, noise=0.04)
    m["key_ivory"] = C.mat("key_ivory", KEY_IVORY, edge=.12, edge_hex="#fff6e3", bevel=0.0008)
    m["key_mint"] = C.mat("key_mint", KEY_MINT, edge=0.35, edge_hex=C.G["300"], bevel=0.0008)
    m["key_lime"] = C.mat("key_tint", TINT_BASE, edge=0.3, edge_hex=TINT_EDGE, bevel=0.0008)
    m["kbd_case"] = C.mat("kbd_case", "#202932", edge=0.5, edge_hex=C.G["600"], bevel=0.002)
    m["alu"] = C.mat("alu", C.G["400"], edge=0.3, edge_hex=C.G["200"], bevel=0.0008)
    # laptop stand: matte black powder-coated steel, rubber pads/feet
    m["lstand"] = C.mat("lstand", "#131315", rough=0.75, edge=0.4, edge_hex="#4a4a50", bevel=0.001)
    m["rubber"] = C.mat("rubber", "#0a0a0b", rough=0.9, bevel=0.0)
    m["laptop"] = C.mat("laptop", "#4d6176", edge=0.45, edge_hex=C.G["600"], bevel=0.002)
    m["laptop_lid"] = C.mat("laptop_lid", "#151517", edge=0.4, edge_hex=C.G["600"], bevel=0.002)
    m["laptop_key"] = C.mat("laptop_key", "#202932", edge=0.4, edge_hex=C.G["600"], bevel=0.0005)
    m["laptop_well"] = C.mat("laptop_well", "#060607", bevel=0.0)
    m["touchpad"] = C.mat("touchpad", "#19191c", edge=0.3, edge_hex=C.G["600"], bevel=0.0005)
    m["vent"] = C.mat("vent", "#050506", bevel=0.0)
    m["bezel"] = C.mat("bezel", "#0c0c0e", edge=0.35, edge_hex=C.G["600"], bevel=0.0015)
    m["mon_back"] = C.mat("mon_back", "#161618", edge=0.35, edge_hex=C.G["600"], bevel=0.004)
    m["stand"] = C.mat("stand", STAND_GREY, edge=0.25, edge_hex=C.G["200"], bevel=0.003)
    m["stand_base"] = C.mat("stand_base", "#131315", rough=0.55, bevel=0.0)   # flat black: no wear lines, no bevel
    m["plastic"] = C.mat("plastic", "#2d3038", edge=0.4, edge_hex=C.G["600"], bevel=0.002)
    m["plastic_mid"] = C.mat("plastic_mid", C.G["750"], edge=0.35, edge_hex=C.G["500"], bevel=0.0015)
    m["plastic_light"] = C.mat("plastic_light", C.G["600"], edge=0.3, edge_hex=C.G["400"], bevel=0.001)
    m["label"] = C.mat("label", C.G["700"], bevel=0.0)
    # Ivory shroud with a mint return and pale grille.
    m["fan"] = C.mat("fan", "#ffedce", rough=.53, edge=.18, edge_hex="#e1e3dc", bevel=0.003)
    m["fan_rim"] = C.mat("fan_rim", "#67bfae", rough=.49, edge=.24, edge_hex="#aab4b1", bevel=0.0015)
    m["fan_grille"] = C.mat("fan_grille", "#accec1", edge=0.35, edge_hex="#d3e4db", bevel=0.0)
    m["fan_dark"] = C.mat("fan_dark", "#0b0b0c", bevel=0.0)
    m["fan_back"] = C.mat("fan_back", "#1c1c1f", bevel=0.0)
    m["blade"] = C.mat("blade", "#437477", edge=0.3, edge_hex=C.G["500"], bevel=0.001)
    # Apricot shell with graphite controls.
    m["gp"] = C.mat("gp", "#f2c6a4", rough=0.7, edge=0.5, edge_hex="#4a4a50", bevel=0.0025)
    m["gp_ctl"] = C.mat("gp_ctl", "#2b2b30", rough=0.6, edge=0.45, edge_hex="#55555c", bevel=0.001)
    m["gp_pad"] = C.mat("gp_pad", "#222226", rough=0.5, edge=0.35, edge_hex="#45454b", bevel=0.001)
    m["gp_well"] = C.mat("gp_well", "#0c0c0d", bevel=0.0)
    m["gp_bar"] = C.mat("gp_bar", "#2a3140", rough=0.3, edge=0.2, edge_hex="#4a5570", bevel=0.0)
    m["cable"] = C.mat("cable", "#101011", edge=0.0, bevel=0.0)
    m["metal_tip"] = C.mat("metal_tip", C.G["300"], bevel=0.0)
    m["shadow"] = C.mat("shadow", "#ffffff", rough=1.0, bevel=0.0)
    # QCY H3S ivory shells and apricot cushions.
    m["hp"] = C.mat("hp", "#fff1d4", rough=.48, edge=.08, edge_hex="#ddd2c3", bevel=.0005)
    m["hp_soft"] = C.mat("hp_soft", "#f18c70", rough=.86, edge=.06, edge_hex="#ffd4b4", bevel=.0004)
    m["hp_metal"] = C.mat("hp_metal", "#cd835d", rough=0.38, metal=0.45, edge=0.25, edge_hex="#d6d2ca", bevel=0.0012)
    m["hp_dark"] = C.mat("hp_dark", "#343436", rough=0.85, edge=0.0, bevel=0.0008)
    m["insole"] = C.mat("insole", "#e3e9e6", rough=0.9, bevel=0.002)
    m["teeth"] = C.mat("teeth", "#f1f1ea", rough=0.6, bevel=0.0)
    m["shark_eye"] = C.mat("shark_eye", "#17191e", rough=0.5, bevel=0.0)
    m["shark_fin"] = C.mat("shark_fin", "#d7e59f", rough=0.7, bevel=0.0)   # pale yellow-green, as the head top
    # Material colours also drive the per-corner resin colours in the unlit GLB.
    for key, colour in CAT_COLOURS.items():
        m[key] = C.mat(key, colour, rough=.44, bevel=0)
    m["server"] = C.mat("server", C.G["850"], edge=0.4, edge_hex=C.G["500"], bevel=0.003)
    m["server_front"] = C.mat("server_front", C.G["800"], edge=0.35, edge_hex=C.G["500"], bevel=0.002)
    m["legend"] = C.mat("legend", C.G["300"], bevel=0.0)
    m["legend_hi"] = C.mat("legend_hi", "#f2f2f4", bevel=0.0)
    m["legend_tint"] = C.mat("legend_tint", TINT_BASE, bevel=0.0)   # paddle legends: runtime tint
    m["pbtn"] = C.mat("pbtn", "#1e1e22", edge=0.4, edge_hex=C.G["500"], bevel=0.0008)
    m["white"] = C.mat("white", C.G["100"], edge=0.1, edge_hex="#ffffff", bevel=0.002)
    m["pvc"] = C.mat("pvc", "#e4e2dc", edge=0.1, edge_hex="#ffffff", bevel=0.003)
    m["wall"] = C.mat("wall", WALL, bevel=0.0, noise=0.02)
    m["skirting"] = C.mat("skirting", C.mix_hex(FLOOR, "#1a120c", 0.45), edge=0.2,
                          edge_hex=C.mix_hex(FLOOR, "#ffffff", 0.1), bevel=0.002)
    m["floor"] = floor_material()
    m["socket_hole"] = C.mat("socket_hole", "#2a2a2a", bevel=0.0)
    # runtime-only (not baked)
    m["screen"] = C.emission_mat("screen", "#dfe6ff", 1.0)
    m["led"] = C.emission_mat("led", "#dfe6ff", 1.0)
    m["led_green"] = C.emission_mat("led_green", GREEN, 1.0)
    m["led_amber"] = C.emission_mat("led_amber", C.PRIM["amber"], 1.0)
    m["ring"] = C.mat("ring", "#1b1b1d", bevel=0.0)
    m["glow"] = C.emission_mat("glow", GREEN, 0.0)
    m["fan_ring"] = C.emission_mat("fan_ring_rt", GREEN, 1.0)
    m["backlight"] = C.emission_mat("backlight", GREEN, 1.0)
    m["sky"] = C.emission_mat("sky", "#c9d6e3", 1.0)
    m["hit"] = C.emission_mat("hit", "#ff00ff", 0.0)
    return m


def floor_material():
    """Desaturated wood planks, running front-to-back like the photos."""
    mm = bpy.data.materials.new("floor")
    nt, bsdf, _ = C._principled(mm)
    tc = nt.nodes.new("ShaderNodeTexCoord")
    mp = nt.nodes.new("ShaderNodeMapping")
    mp.inputs["Rotation"].default_value = (0, 0, R(90))
    nt.links.new(tc.outputs["Object"], mp.inputs["Vector"])
    br = nt.nodes.new("ShaderNodeTexBrick")
    br.offset = 0.37
    br.offset_frequency = 1
    br.inputs["Scale"].default_value = 1.0
    br.inputs["Brick Width"].default_value = 1.35
    br.inputs["Row Height"].default_value = 0.135
    br.inputs["Mortar Size"].default_value = 0.0018
    br.inputs["Mortar Smooth"].default_value = 0.2
    br.inputs["Bias"].default_value = 0.0
    br.inputs["Color1"].default_value = C.hex_lin(C.mix_hex(FLOOR, "#2e241c", 0.18))
    br.inputs["Color2"].default_value = C.hex_lin(C.mix_hex(FLOOR, "#8a7563", 0.22))
    br.inputs["Mortar"].default_value = C.hex_lin(C.mix_hex(FLOOR, "#120d09", 0.6))
    nt.links.new(mp.outputs["Vector"], br.inputs["Vector"])
    wave = nt.nodes.new("ShaderNodeTexWave")
    wave.wave_type = "BANDS"
    wave.bands_direction = "X"
    wave.inputs["Scale"].default_value = 3.0
    wave.inputs["Distortion"].default_value = 6.0
    wave.inputs["Detail"].default_value = 2.0
    nt.links.new(mp.outputs["Vector"], wave.inputs["Vector"])
    mr = nt.nodes.new("ShaderNodeMapRange")
    mr.inputs["To Min"].default_value = 0.9
    mr.inputs["To Max"].default_value = 1.06
    nt.links.new(wave.outputs["Fac"], mr.inputs["Value"])
    mul = nt.nodes.new("ShaderNodeMix")
    mul.data_type = "RGBA"
    mul.blend_type = "MULTIPLY"
    mul.inputs["Factor"].default_value = 1.0
    nt.links.new(br.outputs["Color"], mul.inputs["A"])
    nt.links.new(mr.outputs["Result"], mul.inputs["B"])
    nt.links.new(mul.outputs["Result"], bsdf.inputs["Base Color"])
    bsdf.inputs["Roughness"].default_value = 0.5
    mm["base_hex"] = FLOOR
    return mm


# ------------------------------------------------------------------ helpers

def rounded_rect(w, h, r, seg=3):
    pts = []
    for cx, cz, a0 in ((w / 2 - r, h / 2 - r, 0), (-w / 2 + r, h / 2 - r, 90),
                       (-w / 2 + r, -h / 2 + r, 180), (w / 2 - r, -h / 2 + r, 270)):
        for i in range(seg + 1):
            a = R(a0 + 90 * i / seg)
            pts.append((cx + r * math.cos(a), cz + r * math.sin(a)))
    return pts


def slab_xz(outline, y0, y1):
    """Extrude a 2D outline in the XZ plane from y0 to y1 (front face at y0)."""
    bm = bmesh.new()
    front = [bm.verts.new((x, y0, z)) for x, z in outline]
    back = [bm.verts.new((x, y1, z)) for x, z in outline]
    bm.faces.new(front)
    bm.faces.new(list(reversed(back)))
    n = len(outline)
    for i in range(n):
        bm.faces.new((front[i], front[(i + 1) % n], back[(i + 1) % n], back[i]))
    bmesh.ops.recalc_face_normals(bm, faces=bm.faces)
    return bm


def bisect_x(bm, x0, x1, step):
    x = x0 + step
    while x < x1 - 1e-6:
        geom = list(bm.verts) + list(bm.edges) + list(bm.faces)
        bmesh.ops.bisect_plane(bm, geom=geom, plane_co=(x, 0, 0), plane_no=(1, 0, 0))
        x += step


def bend(bm, cx, front_y, radius):
    """Wrap flat monitor space (x=u along the arc, y=d behind the screen plane)
    onto a cylinder of `radius` whose axis is in front of the screen (1500R)."""
    cyc = front_y - radius
    for v in bm.verts:
        u, d, z = v.co
        th = u / radius
        r = radius + d
        v.co = Vector((cx + r * math.sin(th), cyc + r * math.cos(th), z))


def bm_tube(r_out, r_in, depth, segs=40):
    bm = bmesh.new()
    rings = []
    for r, y in ((r_out, -depth / 2), (r_out, depth / 2), (r_in, depth / 2), (r_in, -depth / 2)):
        rings.append([bm.verts.new((r * math.cos(2 * math.pi * i / segs), y,
                                    r * math.sin(2 * math.pi * i / segs))) for i in range(segs)])
    for k in range(4):
        a, b = rings[k], rings[(k + 1) % 4]
        for i in range(segs):
            bm.faces.new((a[i], a[(i + 1) % segs], b[(i + 1) % segs], b[i]))
    bmesh.ops.recalc_face_normals(bm, faces=bm.faces)
    return bm


def obj_from_bm(name, bm, mat_):
    mats = list(mat_) if isinstance(mat_, (list, tuple)) else ([mat_] if mat_ else [])
    return C.new_obj(name, bm, None, mats)


def faces_material(ob, fn):
    """Set material_index per face via fn(face_center, normal) -> index."""
    me = ob.data
    for p in me.polygons:
        p.material_index = fn(p.center, p.normal)


def plane(name, corners, mat_, uvs=None):
    bm = bmesh.new()
    vs = [bm.verts.new(c) for c in corners]
    f = bm.faces.new(vs)
    if uvs:
        uvl = bm.loops.layers.uv.new("UVMap")
        for loop, uv in zip(f.loops, uvs):
            loop[uvl].uv = uv
    return obj_from_bm(name, bm, mat_)


def hemi(rx, ry, rz, segs=18, rings=7):
    """Upper half-ellipsoid with a flat (removed) bottom."""
    bm = bmesh.new()
    rows = []
    for j in range(rings):
        phi = (math.pi / 2) * j / rings
        rows.append([bm.verts.new((rx * math.cos(phi) * math.cos(2 * math.pi * i / segs),
                                   ry * math.cos(phi) * math.sin(2 * math.pi * i / segs),
                                   rz * math.sin(phi))) for i in range(segs)])
    top = bm.verts.new((0, 0, rz))
    for j in range(rings - 1):
        for i in range(segs):
            a, b = rows[j][i], rows[j][(i + 1) % segs]
            bm.faces.new((a, b, rows[j + 1][(i + 1) % segs], rows[j + 1][i]))
    for i in range(segs):
        bm.faces.new((rows[-1][i], rows[-1][(i + 1) % segs], top))
    bmesh.ops.recalc_face_normals(bm, faces=bm.faces)
    return bm


def ellipsoid(rx, ry, rz, segs=12, rings=8):
    bm = bmesh.new()
    bmesh.ops.create_uvsphere(bm, u_segments=segs, v_segments=rings, radius=1.0)
    bmesh.ops.scale(bm, vec=(rx, ry, rz), verts=bm.verts)
    return bm


# ------------------------------------------------------------------ desk + frame

def skin(rings, loop=False):
    """Loft equal-size sections, optionally joining the last profile to the first."""
    bm = bmesh.new()
    rows = _cat_add_loft(bm, rings, Vector)
    if loop:
        for i in range(len(rows[0])):
            bm.faces.new((rows[-1][i-1],rows[-1][i],rows[0][i],rows[0][i-1]))
    else:
        bm.faces.new(rows[0])
        bm.faces.new(rows[-1])
    bmesh.ops.recalc_face_normals(bm,faces=bm.faces)
    return bm


def shell(name,size,loc,mat,radius,roll,segments=4):
    """Plan fillet independent of the smaller rolled edge, flat bearing underneath."""
    w,d,h = size
    section = [(roll,0),(.29*roll,.29*roll),(0,roll),(0,h-roll),
               (.29*roll,h-.29*roll),(roll,h)]
    ob = obj_from_bm(name,skin([[(x,y,z-h/2) for x,y in
        rounded_rect(w-2*k,d-2*k,max(.0001,radius-k),segments)] for k,z in section]),mat)
    ob.matrix_world = Matrix.Translation(loc)
    ob["smooth_angle"] = 56
    return ob


def build_desk(m):
    H = D.DESK_H
    w, d, t = D.TOP
    top = shell("desk_top",(w,d,t),(0,0,H-t/2),m["laminate"],.017,.004,8)
    top.data.materials.append(m["laminate_edge"])
    faces_material(top, lambda c, n: 0 if n.z > 0.7 else 1)
    Rg(top, 2.0)

    fz = D.FOOT[2]
    for sx in (-1, 1):
        x = sx * D.LEG_X
        foot = shell("foot",D.FOOT,(x,0,fz/2+.004),m["steel"],.022,.005)
        for v in foot.data.vertices:
            v.co.z -= .013*max(0,v.co.z/fz+.5)*(abs(v.co.y)/.30)**2
        S(foot, 0.6)
        for sy in (-1, 1):
            S(C.cyl(f"leveler{sx}{sy}", 0.012, 0.006, (x, sy * 0.27, 0.003), segs=6,
                    mat_=m["plastic_mid"]), 0.3)
        lc = D.LOWER_COL
        low = S(shell("inner",(*lc,D.LOWER_TOP-fz),(x,0,(fz+D.LOWER_TOP)/2),
                      m["plastic"],.008,.0015),.65)
        # static inner column: its wall shadow is carried by the (rising) wall decal, see bake.py
        a = low.data.attributes.new("legcol", "FLOAT", "FACE")
        a.data.foreach_set("value", [1.0] * len(low.data.polygons))
        uc = D.UPPER_COL
        top_z = H - t - D.RAIL[2]
        Rg(shell("sleeve",(*uc,top_z-D.UPPER_BOTTOM),(x,0,(D.UPPER_BOTTOM+top_z)/2),
                 m["steel"],.009,.002),.8)
        Rg(shell("wiper",(uc[0]+.006,uc[1]+.006,.014),(x,0,D.UPPER_BOTTOM+.006),
                 m["rubber"],.011,.002),.6)
        Rg(C.box(f"rail{sx}", D.RAIL, (x, 0, H - t - D.RAIL[2] / 2), bevel=0.004,
                 mat_=m["steel"]), 0.5)
    Rg(C.box("crossbar", (2 * D.LEG_X, 0.05, 0.03), (0, 0.03, H - t - 0.02), bevel=0.004,
             mat_=m["steel"]), 0.4)
    # motor housings at each leg top
    for sx in (-1, 1):
        Rg(C.box(f"motor{sx}", (0.09, 0.07, 0.05), (sx * (D.LEG_X - 0.07), 0.03, H - t - 0.03),
                 bevel=0.006, mat_=m["steel"]), 0.3)
    # Both ends ride the lift. Leave slack between each motor and the tray.
    section = [(.003 * math.cos(i*math.tau/6), .003 * math.sin(i*math.tau/6)) for i in range(6)]
    for side in (-1,1):
        path = [(side*.45,.054,H-.058),(side*.435,.085,H-.099),
                (side*.397,.13,H-.119),(side*.367,.175,H-.108),(side*.34,.20,H-.076)]
        Rg(C.sweep("motor_lead", C.catmull(path,2), section, m["cable"]), .48)
    # cable tray under the rear edge
    tw, td, th = D.TRAY
    ty = d / 2 - td / 2 - 0.02
    tz = H - t - th
    for nm, size, loc in (("tray_b", (tw, td, 0.002), (0, ty, tz)),
                          ("tray_f", (tw, 0.002, th), (0, ty - td / 2, tz + th / 2)),
                          ("tray_k", (tw, 0.002, th * 0.7), (0, ty + td / 2, tz + th * 0.35))):
        Rg(C.box(nm, size, loc, bevel=0.0008, mat_=m["steel"]), 0.3)


def build_paddle(m):
    H = D.DESK_H
    pw, pd, ph = D.PADDLE["size"]
    t = D.TOP[2]
    loc = Vector((D.PADDLE["x"], -D.TOP[1] / 2 + pd / 2 - 0.012, H - t - 0.004 - ph / 2))
    M = Matrix.Translation(loc) @ C.euler((-18, 0, 0))
    parts = [shell("paddle",(pw,pd,ph),(0,0,0),m["plastic"],.009,.003)]
    fy = -pd/2
    parts.append(C.box("readout",(.026,.002,.013),(-.046,fy,0),bevel=.0009,mat_=m["fan_dark"]))
    xs = [-0.022, -0.004, 0.014, 0.032, 0.050]
    labels = ["1", "2", "3", "up", "down"]
    glyphs = []
    for x, lab in zip(xs, labels):
        btn = shell("pbtn_"+lab,(.014,.0125,.003),(x,fy-.0012,0),m["pbtn"],.003,.0008,3)
        btn.data.transform(C.euler((90,0,0)))
        parts.append(btn)
        ly = fy - 0.0029
        if lab in ("up", "down"):
            s = 0.0032 if lab == "up" else -0.0032
            bm = bmesh.new()
            vs = [bm.verts.new(v) for v in ((x - 0.0034, ly, -s * 0.8), (x + 0.0034, ly, -s * 0.8),
                                            (x, ly, s * 0.9))]
            f = bm.faces.new(vs)
            r = bmesh.ops.extrude_face_region(bm, geom=[f])
            bmesh.ops.translate(bm, vec=(0, 0.0004, 0),
                                verts=[e for e in r["geom"] if isinstance(e, bmesh.types.BMVert)])
            bmesh.ops.recalc_face_normals(bm, faces=bm.faces)
            glyphs.append(obj_from_bm(f"plab_{lab}", bm, m["legend_tint"]))
        else:
            glyphs.append(C.text_mesh(f"plab_{lab}", lab, 0.0085, (x, ly, 0), rot=(90, 0, 0),
                                      extrude=0.0002, mat_=m["legend_tint"]))
    for p in parts:
        xform(p, M)
        Rg(p, 6.0 if p.name.startswith("pbtn") else 1.2)
    # the legends are their own baked node (runtime tint, R86)
    for p in glyphs:
        xform(p, M)
        tag(p, 6.0)
    legends = C.join(glyphs, "paddle_glyphs")
    led = C.box("led_paddle", (0.004, 0.002, 0.004), (-0.042, fy - 0.001, 0.0), bevel=0.0005,
                mat_=m["led"])
    xform(led, M)
    # invisible tap targets, one per button (left to right 1 2 3 up down), a bit larger
    # than the cap (1.6 cm wide < 1.8 cm pitch, 1.5 cm deep, 1.6 cm tall); origin = centre
    hits = []
    for x, lab in zip(xs, labels):
        hb = C.box(f"hit_paddle_{lab}", (0.016, 0.015, 0.016), (0, 0, 0), bevel=0.0, mat_=m["hit"])
        hb.matrix_world = M @ Matrix.Translation((x, fy - 0.0045, 0))
        hits.append(hb)
    return led, hits, legends


# ------------------------------------------------------------------ laptop

def laptop_floor():
    """Frame on the desk under the laptop (yawed, not tilted): the stand lives here."""
    L = D.LAPTOP
    return M_at((L["x"], L["y"], D.DESK_H), yaw=L["yaw"])


def laptop_lift():
    """Height of the laptop's bottom-centre above the desk on the stand."""
    L = D.LAPTOP
    return L["front_z"] + L["base"][1] / 2 * math.sin(R(L["tilt"]))


def laptop_matrix():
    """Laptop base frame: origin = bottom centre, deck tilted up towards the back."""
    L = D.LAPTOP
    return laptop_floor() @ Matrix.Translation((0, 0, laptop_lift())) @ C.euler((L["tilt"], 0, 0))


def build_laptop_stand(m):
    """Black foldable steel laptop stand (photo ref-new/1): per side a flat-bar frame
    seen from the side as a scissor - bottom rail on the desk, top rail under the
    laptop (tilted with it), hinged together at the front, two crossed bars in an X
    holding the rear up; a front stop/lip the laptop rests against, silicone strips on
    the top rails, rubber feet, a round cross tube at the rear and at the front."""
    L, St = D.LAPTOP, D.LSTAND
    t = R(L["tilt"])
    hc = laptop_lift()
    hb, tb = St["bar"]
    y0, y1 = St["rail"]
    Mf = laptop_floor()
    parts = []

    def top_pt(yp, dzp):
        """Tilted-frame point (y', z') -> floor frame (y, z)."""
        return Vector((yp * math.cos(t) - dzp * math.sin(t), hc + yp * math.sin(t) + dzp * math.cos(t)))

    def bar(name, x, a, b, h=hb, w=tb, ext=0.0, mat_=None):
        d = b - a
        ln = d.length + 2 * ext
        ang = math.degrees(math.atan2(d.y, d.x))
        c = (a + b) / 2
        bar = shell(name,(ln,h,w),(x,c.x,c.y),mat_ or m["lstand"],
                    min(h*.45,ln*.35),min(.0007,w*.24,h*.22),1)
        bar.matrix_world = bar.matrix_world @ C.euler((ang,0,0)) @ C.euler((90,0,90))
        return bar

    rail_c = -St["pad"] - hb / 2                       # top rail centre below the laptop bottom
    for sx in (-1, 1):
        xs = sx * St["xs"]
        # top rail (tilted) + silicone strip on it
        a, b = top_pt(y0, rail_c), top_pt(y1, rail_c)
        parts.append(bar(f"ls_top{sx}", xs, a, b))
        pa, pb = top_pt(y0 + 0.012, -St["pad"] / 2), top_pt(y1 - 0.004, -St["pad"] / 2)
        parts.append(bar(f"ls_pad{sx}", xs, pa, pb, h=St["pad"], w=0.012, mat_=m["rubber"]))
        # bottom rail on the desk, rubber feet at both ends
        fz = 0.003 + hb / 2
        ba, bb = Vector((y0 - 0.002, fz)), Vector((y1 + 0.004, fz))
        parts.append(bar(f"ls_bot{sx}", xs, ba, bb))
        for yy in (y0 + 0.006, y1 - 0.004):
            parts.append(C.box(f"ls_foot{sx}{yy:.3f}", (0.010, 0.016, 0.003), (xs, yy, 0.0015), bevel=0,
                               mat_=m["rubber"]))
        # front hinge link: top rail front end down to the bottom rail front end
        hf = top_pt(y0 + 0.005, rail_c)
        parts.append(bar(f"ls_hinge{sx}", xs + sx * tb, Vector((y0 + 0.004, fz)), hf, h=0.012, ext=0.004))
        # front stop: an upturned lip in front of the laptop's front face, rubber faced
        lp0, lp1 = top_pt(-L["base"][1] / 2 - 0.0035, rail_c - 0.002), top_pt(-L["base"][1] / 2 - 0.0035, 0.013)
        parts.append(bar(f"ls_lip{sx}", xs, lp0, lp1, h=0.0045, w=0.02))
        lr0, lr1 = top_pt(-L["base"][1] / 2 - 0.0008, -0.001), top_pt(-L["base"][1] / 2 - 0.0008, 0.0125)
        parts.append(bar(f"ls_lipr{sx}", xs, lr0, lr1, h=0.0012, w=0.017, mat_=m["rubber"]))
        # scissor: two crossed bars (outer one front-bottom -> rear-top, inner one rear-bottom -> front-top)
        A0, A1 = Vector((-0.030, fz)), top_pt(y1 - 0.010, rail_c)
        B0, B1 = Vector((y1 - 0.006, fz)), top_pt(-0.028, rail_c)
        parts.append(bar(f"ls_xa{sx}", xs + sx * tb, A0, A1, ext=0.004))
        parts.append(bar(f"ls_xb{sx}", xs - sx * tb, B0, B1, ext=0.004))
        # crossing point of the two bars -> pivot bolt through all three layers
        d1, d2 = A1 - A0, B1 - B0
        den = d1.x * d2.y - d1.y * d2.x
        k = ((B0.x - A0.x) * d2.y - (B0.y - A0.y) * d2.x) / den
        X = A0 + d1 * k
        for nm, p in (("x", X), ("a0", A0), ("a1", A1), ("b0", B0), ("b1", B1), ("hf", hf)):
            parts.append(C.cyl(f"ls_bolt{nm}{sx}", 0.0032, 3 * tb + 0.004, (xs, p.x, p.y), rot=(0, 90, 0), segs=14,
                               mat_=m["plastic_light"]))
    # cross tubes tying the two side frames together (rear on the bottom rails, front at the hinge)
    for nm, p in (("rear", Vector((y1 - 0.006, 0.003 + hb / 2))), ("front", top_pt(y0 + 0.005, rail_c))):
        parts.append(C.cyl(f"ls_tube_{nm}", 0.0045, 2 * St["xs"] - tb, (0, p.x, p.y), rot=(0, 90, 0), segs=8,
                           mat_=m["lstand"]))
    for p in parts:
        xform(p, Mf)
        Rg(p, 1.4 if "pad" not in p.name else 0.6)


# laptop keyboard (photo 3d-table-references/new/keyboard.jpg, Acer Nitro V16): all keys full
# chiclets on one pitch; main block 14.5u, numpad 4 x 0.9u packed right after it (the right
# arrow sits in the numpad's first column, under "1"); a short (0.8u) top row of 16 keys over
# the main block (Esc, F1-F4 | F5-F8 | F9-F12, PrtSc Ins Del) + 4 media/power keys over the numpad
LAP_PM = 0.0182                                         # main pitch
LAP_PN = 0.9 * LAP_PM                                   # numpad pitch
LAP_NGAP = 0.08 * LAP_PM                                # main block -> numpad
LAP_MAIN_U = 14.5
LAP_X0 = -(LAP_MAIN_U * LAP_PM + LAP_NGAP + 4 * LAP_PN) / 2
LAP_KEY_GAP = 0.0025                                    # cap-to-cap gap
LAP_FROW = 0.8                                          # top-row key height (u)


def laptop_key_slots(y_bottom):
    """(cx, cy, w, d) per laptop key slot, laptop-local (slots tile each row; the cap is the
    slot minus LAP_KEY_GAP). y_bottom = centre of the bottom row. Rows bottom -> top."""
    pm, pn = LAP_PM, LAP_PN
    xn = LAP_X0 + LAP_MAIN_U * pm + LAP_NGAP            # numpad block left edge
    main = [
        [1, 1, 1, 1, 5.0, 1, 1, 1.5, 1, 1],            # Ctrl Fn Win Alt Space AltGr Menu Copilot < v
        [2.0] + [1] * 10 + [1.5, 1],                    # LShift Z../ RShift ^ (above v)
        [1.4] + [1] * 11 + [2.1],                       # Caps A..' Enter
        [1.4] + [1] * 12 + [1.1],                       # Tab Q..] \
        [1] * 13 + [1.5],                               # ` 1..= Backspace
    ]
    out = []
    for ri, row in enumerate(main):
        assert abs(sum(row) - LAP_MAIN_U) < 1e-9, (ri, sum(row))
        y = y_bottom + ri * pm
        x = LAP_X0
        for wu in row:
            out.append((x + wu * pm / 2, y, wu * pm, pm))
            x += wu * pm
    # numpad (cols 0-3): row 0: > 0 . [Enter]; 1: 1 2 3 [Enter]; 2: 4 5 6 +; 3: 7 8 9 -; 4: N NumLk / *
    for ri in range(5):
        y = y_bottom + ri * pm
        for c in range(4 if ri >= 2 else 3):
            out.append((xn + (c + 0.5) * pn, y, pn, pm))
    out.append((xn + 3.5 * pn, y_bottom + 0.5 * pm, pn, 2 * pm))     # Enter, 2 rows tall
    # top row: 0.8u tall, 16 keys over the main block with two group gaps, 4 over the numpad
    yf = y_bottom + 4 * pm + (1 + LAP_FROW) / 2 * pm
    gg = 0.2 * pm
    pf = (LAP_MAIN_U * pm - 2 * gg) / 16
    x = LAP_X0
    for i in range(16):
        if i in (5, 9):                                 # after F4, after F8
            x += gg
        out.append((x + pf / 2, yf, pf, LAP_FROW * pm))
        x += pf
    for i in range(4):
        out.append((xn + (i + 0.5) * pn, yf, pn, LAP_FROW * pm))
    return out


def bm_chiclet(bm, w, d, h, off, r=0.0011, sides=False):
    """Low scissor switches with a rolled shoulder above the luminous gasket."""
    ox,oy,oz = off
    rows = [[bm.verts.new((ox+x,oy+y,oz+z)) for x,y in rounded_rect(w-k,d-k,r,2)]
            for z,k in [(h*.65,.0001),(h,.00095)]]
    for a,b in zip(rows,rows[1:]):
        for i in range(len(a)):
            bm.faces.new((a[i-1],a[i],b[i],b[i-1]))
    bm.faces.new(rows[-1])


def glow_tiles(name, slots, z, mat_):
    """One flat rect per key slot at height z (the slots tile the key block, so the
    rects only show through the gaps between caps)."""
    bm = bmesh.new()
    uvl = bm.loops.layers.uv.new("UVMap")
    for cx, cy, w, d in slots:
        vs = [bm.verts.new((cx + sx * w / 2, cy + sy * d / 2, z)) for sx, sy in ((-1, -1), (1, -1), (1, 1), (-1, 1))]
        f = bm.faces.new(vs)
        for loop, uv in zip(f.loops, ((0, 0), (1, 0), (1, 1), (0, 1))):
            loop[uvl].uv = uv
    bmesh.ops.remove_doubles(bm, verts=bm.verts, dist=1e-6)
    return obj_from_bm(name, bm, mat_)


def build_laptop(m):
    L = D.LAPTOP
    bw, bd, bh = L["base"]
    M = laptop_matrix()
    parts = []
    base = shell("lap_base",(bw,bd,bh),(0,0,bh/2),m["laptop"],.009,.002)
    for v in base.data.vertices:
        k = max(0,-v.co.z/bh*2)
        v.co.x *= 1-.022*k
        v.co.y += .009*k*max(0,-v.co.y*2/bd)
    parts.append(base)
    parts.append(shell("undertray",(bw-.009,bd-.012,.006),(0,.003,.0031),m["laptop_lid"],.01,.001))
    # palm-rest wear reference (texture space for the material)
    ref = bpy.data.objects.new("laptop_ref", None)
    bpy.context.scene.collection.objects.link(ref)
    ref.matrix_world = M
    palm_wear(m["laptop"], ref)
    top = bh
    # 16" gaming-laptop deck (photo 3d-table-references/new/keyboard.jpg): full-height chiclet
    # keys recessed in a black well, main block + packed numpad, short top row, a speaker /
    # vent grille strip above it and a wide touchpad centred under the main block
    kb_y0 = -0.017
    slots = laptop_key_slots(kb_y0 + LAP_PM / 2 + 0.001)
    kb_y1 = max(c[1] + c[3] / 2 for c in slots) + 0.001
    kw = LAP_MAIN_U * LAP_PM + LAP_NGAP + 4 * LAP_PN + 0.004
    parts.append(C.box("lap_well", (kw, kb_y1 - kb_y0, 0.0006),
                       (0, (kb_y0 + kb_y1) / 2, top + 0.0002), bevel=0.0, mat_=m["laptop_well"]))
    kbm = bmesh.new()
    for cx, cy, w, d in slots:
        bm_chiclet(kbm, w - LAP_KEY_GAP, d - LAP_KEY_GAP, 0.0016, (cx, cy, top + 0.0002))
    parts.append(obj_from_bm("lap_keys", kbm, m["laptop_key"]))
    # speaker / vent grille strip along the top edge of the deck, above the top row
    gy0, gy1 = kb_y1 + 0.004, bd / 2 - 0.016
    parts.append(C.box("lap_grille", (kw, gy1 - gy0, 0.0005), (0, (gy0 + gy1) / 2, top + 0.0001),
                       bevel=0.0, mat_=m["laptop_well"]))
    for i in range(3):
        yy = gy0 + (i + 1) * (gy1 - gy0) / 4
        parts.append(C.box(f"lap_grille_rib{i}", (kw - 0.004, 0.0008, 0.0004), (0, yy, top + 0.0005),
                           bevel=0.0, mat_=m["laptop"]))
    # runtime backlight: one rect per key slot (the slots tile the rows), 0.9 mm above the
    # well, inside the key bodies: the key tops hide it, it shows only in the gaps between keys
    zg = top + 0.0011
    kglow = glow_tiles("laptop_kbd_glow", slots, zg, m["backlight"])
    kglow.matrix_world = M
    xs_ = [c[0] for c in slots]
    ys_ = [c[1] for c in slots]
    C.set_origin(kglow, M @ Vector(((min(xs_) + max(xs_)) / 2, (min(ys_) + max(ys_)) / 2, zg)))
    main_cx = LAP_X0 + LAP_MAIN_U * LAP_PM / 2
    parts.append(shell("touchpad",(.130,.084,.0005),(main_cx,kb_y0-.05,top+.0001),
                       m["touchpad"],.007,.0002))
    paw_print("palm_paw",m["felt"],lambda x,y: M @ Vector((.131+.044*x,-.073+.044*y,top+.0003)))
    # rear vents and hinge bar
    for i in range(9):
        x = -0.12 + i * 0.03
        parts.append(C.box(f"vent{i}", (0.022, 0.0012, 0.009), (x, bd / 2 + 0.0002, bh * 0.5),
                           bevel=0.0, mat_=m["vent"]))
    for sx in (-1, 1):
        for i in range(4):
            parts.append(C.box(f"svent{sx}{i}", (0.0012, 0.02, 0.006),
                               (sx * (bw / 2 + 0.0002), 0.07 - i * 0.025, bh * 0.5), bevel=0.0,
                               mat_=m["vent"]))
    hy, hz = bd / 2 - 0.007, bh + 0.0015
    for side in (-1,1):
        for x,length,r,material in [(.122,.071,.007,"laptop_lid"),(.084,.006,.006,"alu")]:
            parts.append(C.cyl("clutch",r,length,(side*x,hy,hz),rot=(0,90,0),segs=24,
                               bevel=.0008,mat_=m[material]))
    parts.append(shell("power_strip",(.044,.003,.001),(.10,-.127,top),m["alu"],.0014,.0003))
    # lid
    lw, lt = bw, L["lid_t"]
    sw, sh = L["screen"]
    lh = L["chin"] + sh + L["bezel_top"]
    tilt = -(L["open_deg"] - 90.0)
    Mlid = Matrix.Translation((0, hy, hz)) @ C.euler((tilt, 0, 0))
    lid = shell("lid",(lw,lh,lt),(0,0,lh/2),m["bezel"],.009,.0015)
    lid.data.transform(C.euler((90,0,0)))
    lid.data.materials.append(m["laptop_lid"])
    faces_material(lid, lambda c, n: 0 if n.y < -0.7 else 1)
    xform(lid, Mlid)
    parts.append(lid)
    # a subtle raised panel on the lid back (no logo)
    back_panel = C.box("lid_panel", (lw * 0.7, 0.0008, lh * 0.55), (0, lt / 2 + 0.0003, lh * 0.55),
                       bevel=0.0006, mat_=m["laptop_lid"])
    xform(back_panel, Mlid)
    parts.append(back_panel)
    for p in parts:
        xform(p, M)
        Rg(p, 2.0 if p.name in ("lap_base", "lid") else 5.0 if "vent" in p.name else 1.4)

    # runtime: the screen quad (UV 0..1, stored glTF (0,0) = bottom-left) and hit box
    y_s = -lt / 2 - 0.0005
    zc = L["chin"] + sh / 2
    corners = [(-sw / 2, 0, -sh / 2), (sw / 2, 0, -sh / 2), (sw / 2, 0, sh / 2), (-sw / 2, 0, sh / 2)]
    # Blender UV (0,0) = bottom-left of the image; the exporter flips v, so glTF stores
    # the standard (0,0) = top-left (runtime: CanvasTexture flipY=false)
    scr = plane("screen_laptop", corners, m["screen"], uvs=[(0, 0), (1, 0), (1, 1), (0, 1)])
    scr.matrix_world = M @ Mlid @ Matrix.Translation((0, y_s, zc))
    hit = C.box("hit_laptop", (lw + 0.01, 0.03, lh + 0.01), (0, 0, lh / 2), bevel=0.0,
                mat_=m["hit"])
    hit.matrix_world = M @ Mlid @ hit.matrix_world
    return scr, hit, kglow


def palm_wear(material, ref):
    """Lighten two soft palm patches + keep the edge wear (spec §10)."""
    nt = material.node_tree
    bsdf = next(n for n in nt.nodes if n.type == "BSDF_PRINCIPLED")
    src = bsdf.inputs["Base Color"].links[0].from_socket if bsdf.inputs["Base Color"].is_linked else None
    tc = nt.nodes.new("ShaderNodeTexCoord")
    tc.object = ref
    acc = None
    for px in (-0.125, 0.07):
        sub = nt.nodes.new("ShaderNodeVectorMath")
        sub.operation = "SUBTRACT"
        sub.inputs[1].default_value = (px, -0.085, 0.025)
        nt.links.new(tc.outputs["Object"], sub.inputs[0])
        sc = nt.nodes.new("ShaderNodeVectorMath")
        sc.operation = "MULTIPLY"
        sc.inputs[1].default_value = (1.0, 1.5, 12.0)
        nt.links.new(sub.outputs[0], sc.inputs[0])
        ln = nt.nodes.new("ShaderNodeVectorMath")
        ln.operation = "LENGTH"
        nt.links.new(sc.outputs[0], ln.inputs[0])
        mr = nt.nodes.new("ShaderNodeMapRange")
        mr.inputs["From Min"].default_value = 0.0
        mr.inputs["From Max"].default_value = 0.065
        mr.inputs["To Min"].default_value = 0.22
        mr.inputs["To Max"].default_value = 0.0
        nt.links.new(ln.outputs["Value"], mr.inputs["Value"])
        if acc is None:
            acc = mr.outputs["Result"]
        else:
            mx = nt.nodes.new("ShaderNodeMath")
            mx.operation = "MAXIMUM"
            nt.links.new(acc, mx.inputs[0])
            nt.links.new(mr.outputs["Result"], mx.inputs[1])
            acc = mx.outputs[0]
    mix = nt.nodes.new("ShaderNodeMix")
    mix.data_type = "RGBA"
    if src is not None:
        nt.links.new(src, mix.inputs["A"])
    else:
        mix.inputs["A"].default_value = bsdf.inputs["Base Color"].default_value
    mix.inputs["B"].default_value = C.hex_lin(C.G["600"])
    nt.links.new(acc, mix.inputs["Factor"])
    nt.links.new(mix.outputs["Result"], bsdf.inputs["Base Color"])


# ------------------------------------------------------------------ monitor

def mon_geom():
    Mo = D.MON
    sw, sh = Mo["screen"]
    zb = D.DESK_H + Mo["screen_bottom"]
    return dict(cx=Mo["x"], fy=Mo["front_y"], R=Mo["radius"], sw=sw, sh=sh, zb=zb, zc=zb + sh / 2,
                pw=sw + 2 * Mo["bezel"], ph=sh + Mo["bezel"] + Mo["chin"],
                pzc=zb - Mo["chin"] + (sh + Mo["bezel"] + Mo["chin"]) / 2)


def mon_swivel():
    return C.swivel(D.MON["x"], D.mon_neck_y(), D.MON["yaw"])


def build_monitor(m):
    Mo = D.MON
    g = mon_geom()
    cx, fy, Rr = g["cx"], g["fy"], g["R"]
    n0 = len(PARTS_RIG)
    # A slim chin and a radiused return continuously wrapped around the display.
    bm = skin([[(x,y,z+g["pzc"]) for x,z in rounded_rect(g["pw"]-k,g["ph"]-k,.009-k/2,5)]
               for y,k in [(0,.003),(.0015,0),(.009,0),(.012,.003),(.013,.007)]])
    bisect_x(bm,-g["pw"]/2,g["pw"]/2,.018)
    bend(bm, cx, fy, Rr)
    panel = obj_from_bm("mon_panel", bm, m["bezel"])
    panel.data.materials.append(m["mon_back"])
    faces_material(panel, lambda c, n: 0 if n.y < -0.5 else 1)
    Rg(panel, 2.0)
    # back housing (the bulge that carries the ring and the stand mount)
    bw, bh, bd = Mo["back"]
    hz = g["zc"] - 0.012
    bmh = skin([[(x,Mo["panel_t"]-.002+y,z+hz) for x,z in rounded_rect(w,h,r,5)]
                for y,w,h,r in [(0,bw,bh,.039),(.009,bw-.015,bh-.008,.044),
                                (.028,.435,.237,.055),(bd,.359,.218,.067)]])
    bisect_x(bmh,-bw/2,bw/2,.032)
    bend(bmh, cx, fy, Rr)
    Rg(obj_from_bm("mon_back", bmh, m["mon_back"]), 1.2)
    back_d = Mo["panel_t"] + bd - 0.002
    # power LED dot bottom-right of the bezel (baked, neutral white)
    dot = C.bm_box((0.003, 0.001, 0.0015))
    u = 0.36
    bmesh.ops.translate(dot, vec=(u, -0.0004, g["zb"] - 0.008), verts=dot.verts)
    bend(dot, cx, fy, Rr)
    Rg(obj_from_bm("mon_led", dot, m["white"]), 0.2)
    # stand: bracket + neck + oval base
    back_y = fy - Rr + (Rr + back_d)
    S_ = D.STAND
    nw, nd = S_["neck"]
    neck_y = back_y + 0.012 + nd / 2
    assert abs(neck_y - D.mon_neck_y()) < 1e-9
    top_z = hz + 0.05
    base_z = D.DESK_H                                   # the base plate stands on the desk
    neck = skin([[(cx+x,neck_y+y,z) for x,y in rounded_rect(w,nd,.009,4)]
                 for z,w in [(base_z,.092),(base_z+.034,.079),(hz-.08,.059),(top_z,nw)]])
    Rg(obj_from_bm("stand_neck",neck,m["stand"]),1.1)
    Rg(C.cyl("tilt_joint",.037,.086,(cx,back_y+.013,hz),rot=(0,90,0),segs=28,
             bevel=.002,mat_=m["plastic"]),1)
    bw_,bd_,bt_ = S_["base"]
    plate = shell("stand_base",(bw_,bd_,bt_),(cx,fy,base_z+bt_/2),m["stand_base"],.018,.0018)
    for v in plate.data.vertices:
        v.co.x *= 1-.20*(v.co.y/bd_+.5)
        v.co.y += .018*max(0,1-abs(v.co.x)/.1)
    Rg(plate,1.2)

    # ring (runtime emissive) around the stand mount, following the curved back
    ring_bm = bmesh.new()
    Rring, rt = Mo["ring_r"], Mo["ring_tube"]
    major, minor = 56, 6
    rows = []
    for i in range(major):
        a = 2 * math.pi * i / major
        row = []
        for j in range(minor):
            b = 2 * math.pi * j / minor
            rr = Rring + rt * math.cos(b)
            row.append(ring_bm.verts.new((rr * math.cos(a), back_d + 0.0035 + rt * math.sin(b),
                                          hz + rr * math.sin(a))))
        rows.append(row)
    for i in range(major):
        for j in range(minor):
            ring_bm.faces.new((rows[i][j], rows[(i + 1) % major][j], rows[(i + 1) % major][(j + 1) % minor],
                               rows[i][(j + 1) % minor]))
    bend(ring_bm, cx, fy, Rr)
    bmesh.ops.recalc_face_normals(ring_bm, faces=ring_bm.faces)
    ring = obj_from_bm("ring", ring_bm, m["ring"])
    ring_center = Vector((cx, fy - Rr + (Rr + back_d + 0.0035), hz))
    C.set_origin(ring, ring_center)

    # screen strip (runtime): 48 columns on the arc, UV 0..1
    sbm = bmesh.new()
    uvl = sbm.loops.layers.uv.new("UVMap")
    cols = 48
    cyc = fy - Rr
    r_s = Rr - 0.0006
    vs = []
    for i in range(cols + 1):
        uu = -g["sw"] / 2 + g["sw"] * i / cols
        th = uu / Rr
        x, y = cx + r_s * math.sin(th), cyc + r_s * math.cos(th)
        vs.append((sbm.verts.new((x, y, g["zb"])), sbm.verts.new((x, y, g["zb"] + g["sh"]))))
    for i in range(cols):
        (b0, t0), (b1, t1) = vs[i], vs[i + 1]
        f = sbm.faces.new((b0, b1, t1, t0))
        u0, u1 = i / cols, (i + 1) / cols
        for loop, uv in zip(f.loops, ((u0, 0), (u1, 0), (u1, 1), (u0, 1))):
            loop[uvl].uv = uv
    screen = obj_from_bm("screen_monitor", sbm, m["screen"])
    C.set_origin(screen, (cx, cyc + r_s, g["zc"]))
    hit = C.box("hit_monitor", (g["pw"] + 0.02, 0.12, g["ph"] + 0.02), (cx, fy - 0.03, g["pzc"]),
                bevel=0.0, mat_=m["hit"])
    C.set_origin(hit, (cx, fy - 0.03, g["pzc"]))
    # swivel the whole monitor (panel, housing, stand, ring, screen, hit box) about the neck
    Sw = mon_swivel()
    for ob in PARTS_RIG[n0:] + [ring, screen, hit]:
        xform(ob, Sw)
    # glow quad on the wall behind the ring (runtime additive), UV 0..1: stays on the wall,
    # centred straight behind the swivelled ring
    gs = 0.9
    wy = D.WALL_Y - 0.004
    cx = ring.matrix_world.translation.x
    glow = plane("ring_glow", [(cx - gs / 2, wy, hz - gs / 2), (cx + gs / 2, wy, hz - gs / 2),
                               (cx + gs / 2, wy, hz + gs / 2), (cx - gs / 2, wy, hz + gs / 2)],
                 m["glow"], uvs=[(0, 1), (1, 1), (1, 0), (0, 0)])
    C.set_origin(glow, (cx, wy, hz))
    return screen, hit, ring, glow


def bm_oval(rx, ry, t, segs):
    bm = C.bm_cyl(1.0, t, segs)
    bmesh.ops.scale(bm, vec=(rx, ry, 1), verts=bm.verts)
    rim = [e for e in bm.edges if len(e.link_faces) == 2 and
           abs(e.link_faces[0].normal.dot(e.link_faces[1].normal)) < 0.5]
    bmesh.ops.bevel(bm, geom=rim, offset=0.004, segments=2, profile=0.5, affect="EDGES",
                    clamp_overlap=True)
    zmin = min(v.co.z for v in bm.verts)
    bmesh.ops.delete(bm, geom=[f for f in bm.faces if all(abs(v.co.z - zmin) < 1e-6 for v in f.verts)],
                     context="FACES_ONLY")
    return bm


# ------------------------------------------------------------------ keyboard

# 96% / "1800 compact" board as photographed (ref IMG_..._130902): 20u wide.
# Each entry: (x in u from the left, width u, colour) with colour d dark, g grey, l lime.
# Rows top (F row) -> bottom. The numpad '+' and Enter are 2 rows tall (KBD_TALL).
def _row(*items, x=0.0):
    out = []
    for it in items:
        if isinstance(it, (int, float)):                 # gap
            x += it
            continue
        w, c = it
        out.append((x, w, c))
        x += w
    return out


KBD_ROWS = [
    _row((1, "l"), 0.5, *[(1, "d")] * 4, 0.5, *[(1, "g")] * 4, 0.5, *[(1, "d")] * 4, 0.5, (1, "g")),
    _row(*[(1, "d")] * 13, (2, "l"), (1, "g"), (1, "g"), (1, "g"), (1, "g"), (1, "g")),
    _row((1.5, "g"), *[(1, "d")] * 12, (1.5, "d"), (1, "g"), (1, "d"), (1, "d"), (1, "d")),
    _row((1.75, "g"), *[(1, "d")] * 11, (2.25, "g"), (1, "g"), (1, "d"), (1, "d"), (1, "d")),
    _row((2.25, "g"), *[(1, "d")] * 10, (1.75, "g"), (1, "l"), (1, "g"), (1, "d"), (1, "d"), (1, "d")),
    _row((1.25, "g"), (1.25, "g"), (1.25, "g"), (6.25, "l"), (1, "g"), (1, "g"), (1, "g"),
         (1, "l"), (1, "l"), (1, "l"), (2, "d"), (1, "d")),
]
KBD_TALL = [(2, 19, "g"), (4, 19, "l")]                 # (top row, x u, colour): numpad + and Enter
# OEM-like sculpt per row: cap height above the plate (m) and top-face angle (deg, >0 = back higher)
KBD_PROFILE = {0: (0.0112, 9.0), 1: (0.0108, 7.0), 2: (0.0094, 3.0), 3: (0.0088, 0.0), 4: (0.0092, -4.0),
               5: (0.0094, -7.0)}


def bm_keycap(w, d, h, tilt, gap=0.0008):
    """Row-specific rake and a broad concave finger well with a rolled shoulder."""
    bm = bmesh.new()
    rings = []
    for inset,z,r,offset in [(0,0,.0015,0),(.00165,h-.0013,.002,.0007),
                              (.00225,h-.00025,.0019,.0008),(.0031,h,.0015,.0008)]:
        rings.append([(x,y+offset,z+y*math.tan(R(tilt))) for x,y in
                      rounded_rect(w-gap-2*inset,d-gap-2*inset,r,2)])
    rows = _cat_add_loft(bm,rings,Vector)
    well = [bm.verts.new((x*.62,y*.52,h-.00068+y*.52*math.tan(R(tilt)))) for x,y,_ in rings[-1]]
    for i in range(len(well)):
        bm.faces.new((rows[-1][i-1],rows[-1][i],well[i],well[i-1]))
    # fan around a centre vertex: triangulating the 12-gon left 0.2 mm slivers that collapse in the atlas
    centre = bm.verts.new(sum((v.co for v in well), Vector()) / len(well))
    for i in range(len(well)):
        bm.faces.new((well[i-1], well[i], centre))
    return bm


def build_keyboard(m):
    K = D.KBD
    kw, kd, kh = K["size"]
    u = K["unit"]
    border = 0.0095
    front = -D.TOP[1] / 2 + K["front_from_edge"]
    cy = front + kd / 2
    lift = kd / 2 * math.sin(R(K["pitch"])) + 0.0005
    M = M_at((K["x"], cy, D.DESK_H + lift), yaw=K["yaw"])
    if K.get("rest_on_pad"):
        # numpad end on the pad: roll up by the pad thickness about the case's left bottom edge
        roll = math.degrees(math.atan2(D.PAD["size"][2] + 0.0005, kw))
        M = M @ Matrix.Translation((-kw / 2, 0, 0)) @ C.euler((0, -roll, 0)) @ Matrix.Translation((kw / 2, 0, 0))
    M = M @ C.euler((K["pitch"], 0, 0))
    parts = [shell("kbd_case",(kw,kd,kh-.004),(0,0,(kh-.004)/2),m["kbd_case"],.011,.003),
             shell("keyboard_plate",(kw-.001,kd-.001,.005),(0,0,kh-.0025),m["plastic"],.009,.001)]
    x0 = -20 * u / 2
    top_row_y = kd / 2 - border - u / 2
    fgap = 0.004                                        # F row stands a little apart

    def row_y(ri):
        return top_row_y - ri * u - (fgap if ri > 0 else 0.0)

    # raised rim around the plate (the photos' thick frame): hides the backlight edges
    iy0, iy1 = row_y(5) - u / 2 - 0.0008, top_row_y + u / 2 + 0.0008
    ix0, ix1 = x0 - 0.0008, -x0 + 0.0008
    rh = 0.0045
    for nm, (a, b, c, d_) in (("kbd_rim_f", (-kw / 2, kw / 2, -kd / 2, iy0)), ("kbd_rim_b", (-kw / 2, kw / 2, iy1, kd / 2)),
                              ("kbd_rim_l", (-kw / 2, ix0, iy0, iy1)), ("kbd_rim_r", (ix1, kw / 2, iy0, iy1))):
        parts.append(C.box(nm, (b - a, d_ - c, rh), ((a + b) / 2, (c + d_) / 2, kh + rh / 2 - 0.001), bevel=0.0015,
                           mat_=m["kbd_case"], drop_bottom=True))
    colours = {"d": m["key_ivory"], "g": m["key_mint"], "l": m["key_lime"]}
    accent = []   # the lime caps: their own baked node `kbd_accent` (runtime tint, R86)
    slots = []
    n = 0
    for ri, row in enumerate(KBD_ROWS):
        h, tilt = KBD_PROFILE[ri]
        for xu, wu, col in row:
            bm = bm_keycap(wu * u, u, h + RNG.uniform(-0.0002, 0.0002), tilt)
            cx, cyy = x0 + (xu + wu / 2) * u, row_y(ri)
            bmesh.ops.translate(bm, vec=(cx, cyy, kh - 0.0005), verts=bm.verts)
            (accent if col == "l" else parts).append(obj_from_bm(f"cap{ri}_{n}", bm, colours[col]))
            slots.append((cx, cyy, wu * u, u))
            n += 1
    for ri, xu, col in KBD_TALL:
        h = (KBD_PROFILE[ri][0] + KBD_PROFILE[ri + 1][0]) / 2
        bm = bm_keycap(u, 2 * u, h, 0.0)
        cx, cyy = x0 + (xu + 0.5) * u, (row_y(ri) + row_y(ri + 1)) / 2
        bmesh.ops.translate(bm, vec=(cx, cyy, kh - 0.0005), verts=bm.verts)
        (accent if col == "l" else parts).append(obj_from_bm(f"capt{ri}", bm, colours[col]))
        slots.append((cx, cyy, u, 2 * u))
    # control panel over the numpad columns of the F row: alu plate, 3 small knobs + a big one
    knob_x = x0 + 16 * u
    span = 4 * u
    kx = knob_x + span / 2
    parts.append(C.box("knob_plate", (span - 0.001, u - 0.002, 0.004), (kx, top_row_y, kh + 0.002),
                       bevel=0.0012, mat_=m["alu"]))
    for i in range(3):
        parts.append(C.cyl(f"knob_s{i}", 0.0042, 0.006, (kx - span / 2 + 0.010 + i * 0.012, top_row_y,
                                                          kh + 0.007), segs=12, mat_=m["key_ivory"],
                           bevel=0.0006))
    parts.append(C.cyl("knob_big", 0.0085, 0.013, (kx + span / 2 - 0.012, top_row_y, kh + 0.0095),
                       segs=32, mat_=m["key_ivory"], bevel=0.001))
    parts.append(C.torus("encoder_trim",.0086,.0008,(kx+span/2-.012,top_row_y,kh+.007),
                         major=32,minor=5,mat_=m["alu"]))
    for p in parts:
        xform(p, M)
        Rg(p, 1.3 if p.name == "kbd_case" else 1.1)
    for p in accent:
        xform(p, M)
        tag(p, 1.1)
    kbd_accent = C.join(accent, "kbd_accent")
    led = C.box("led_kbd", (0.003, 0.003, 0.0015), (knob_x + 0.0035, top_row_y - u / 2 + 0.0035, kh + 0.0045),
                bevel=0.0004, mat_=m["led_green"])
    xform(led, M)
    # runtime backlight: one rect per key slot 1.2 mm above the plate, under the cap tops;
    # the slots tile the key block (none under the F-row gaps / knob panel), the rim hides the edges
    zg = kh + 0.0012
    glow = glow_tiles("kbd_glow", slots, zg, m["backlight"])
    glow.matrix_world = M
    C.set_origin(glow, M @ Vector((0.0, (iy0 + iy1) / 2, zg)))
    return led, M, glow, kbd_accent


# ------------------------------------------------------------------ pad, mouse, gamepad

def paw_print(name, mat, xf):
    """One soft triangular pad and four toes, in a unit square."""
    bm = bmesh.new()
    for x,y,w,h,tilt in [(0,-.15,.31,.225,0),(-.36,.09,.1,.14,30),(-.135,.295,.11,.15,12),
                         (.135,.295,.11,.15,-12),(.36,.09,.1,.14,-30)]:
        ca,sa = math.cos(R(tilt)),math.sin(R(tilt))
        rim = []
        for i in range(24):
            a = math.tau*i/24
            u,v = w*math.cos(a),h*math.sin(a)
            if tilt==0:
                u *= 1-.21*math.sin(a)
                v += .036*math.cos(3*a+math.pi/2)
            rim.append(bm.verts.new(xf(x+ca*u-sa*v,y+sa*u+ca*v)))
        bm.faces.new(rim)
    Rg(obj_from_bm(name,bm,mat),3.2)


def build_pad(m):
    P = D.PAD
    w, d, t = P["size"]
    place = M_at((P["x"],P["y"],D.DESK_H),yaw=P["yaw"])
    Rg(xform(shell("pad",(w,d,t),(0,0,t/2),m["felt"],.042,.001,7),place),1.4)
    paw_print("felt_paw",m["cream"],lambda x,y: place @ Vector((.108+.078*x,-.098+.078*y,t+.00018)))
    piping = skin([[(x,y,z) for x,y in rounded_rect(w-k,d-k,.042-k/2,8)]
                   for z,k in [(.001,.0005),(.003,.001),(.0036,.003),(.003,.006),(.001,.006)]],True)
    Rg(xform(obj_from_bm("binding",piping,m["cream"]),place),1.5)


def build_mouse(m):
    mo = D.MOUSE
    place = M_at((mo["x"],mo["y"],D.DESK_H+D.PAD["size"][2]),mo["yaw"])
    # Cross-sections from the wide thumb landing to the canted wheel ridge.
    profile = [(0,-4,0,37,52),(4,-4,0,39,54),(8,-3,1,38,53),(13,0,1,33,52),
               (21,6,1,25,51),(33,8,2,22,49),(49,6,5,19,43),
               (60,2,7,15,36),(68,-2,8,10,29),(71,-3,7,6,21),(72,-3,7,2,13)]
    rows = [[((x+w*u-.23*w*v)*.001,(y+d*v)*.001,z*.001) for u,v in
             (_superellipse(math.tau*i/36,2.36) for i in range(36))] for z,x,y,w,d in profile]
    for name,sections,mat in [("shoe",rows[:2],"rubber"),("grip",rows[1:],"plastic")]:
        ob = obj_from_bm(name,skin(sections),m[mat])
        ob["smooth_angle"]=65
        Rg(xform(ob,place),2.4)
    for name,rad,w,mat in [("wheel",.009,.007,"rubber"),("axle",.006,.008,"alu")]:
        Rg(xform(C.cyl(name,rad,w,(.002,.028,.066),rot=(0,58,0),segs=24,
                        bevel=.0007,mat_=m[mat]),place),2)
    for y in (-.007,.009):
        Rg(xform(C.box("thumb_switch",(.004,.013,.005),(-.016,y,.044),
                       rot=(0,-16,0),bevel=.0018,segs=3,mat_=m["plastic_light"]),place),2)


GP_HALF = [  # right half of the top-view outline (x right, y back), DS4-like, ~0.16 m wide
    (0.0, 0.031), (0.030, 0.032), (0.052, 0.031), (0.066, 0.028), (0.075, 0.020), (0.0795, 0.008),
    (0.0805, -0.008), (0.079, -0.025), (0.074, -0.042), (0.066, -0.056), (0.056, -0.064),
    (0.046, -0.065), (0.038, -0.058), (0.033, -0.043), (0.028, -0.030), (0.018, -0.023),
    (0.0, -0.021),
]
GP_T = 0.030                  # shell thickness before the grips droop


def gp_droop(bm):
    """Handles angle down/back: shear verts down in front of the body (towards the
    viewer), more towards the tips, so the pad rests on the grip ends + the back."""
    for v in bm.verts:
        x, y, z = v.co
        k = max(0.0, -0.012 - y)
        spread = min(1.0, abs(x) / 0.035)
        v.co.z = z - (0.34 * k + 2.2 * k * k) * (0.35 + 0.65 * spread)


def build_gamepad(m):
    """Controller inspired by the DS4 silhouette (no logos, no brand text): wide
    body with two handles angled down/back, flat touchpad centre top, symmetric
    sticks lower centre, D-pad upper left, four plain face buttons upper right,
    share/options pills beside the touchpad, shoulder buttons + a dim light bar
    strip on the back top edge. Matte black, bevelled and smoothly shaded."""
    Gp = D.GAMEPAD
    outline = GP_HALF + [(-x, y) for x, y in reversed(GP_HALF[1:-1])]
    edge = C.catmull(outline[-1:]+outline+outline[:2],2)[2:-3]
    bm = skin([[((x-math.copysign(.052,x))*k+math.copysign(.052,x) if y<-.028 else x*(.6+.4*k),
                 y*(.48+.52*k),z) for x,y in edge]
               for z,k in [(0,.69),(.004,.86),(.011,.98),(.018,1),(.025,.96),(.029,.89),(.030,.81)]])
    # cut the big caps so the droop bends them smoothly
    for yc in (-0.004, -0.026, -0.052):
        geom = list(bm.verts) + list(bm.edges) + list(bm.faces)
        bmesh.ops.bisect_plane(bm, geom=geom, plane_co=(0, yc, 0), plane_no=(0, 1, 0))
    for xc in (-0.04, 0.04):
        geom = list(bm.verts) + list(bm.edges) + list(bm.faces)
        bmesh.ops.bisect_plane(bm, geom=geom, plane_co=(xc, 0, 0), plane_no=(1, 0, 0))
    shell = [("gp_body", bm, m["gp"])]

    T = GP_T
    ctl = []                                                  # (name, bm, mat)

    def add_cyl(name, r, h, x, y, z, mat_, segs=16, bevel=0.0):
        c = C.bm_cyl(r, h, segs)
        if bevel > 0:
            rim_ = [e for e in c.edges if len(e.link_faces) == 2 and
                    abs(e.link_faces[0].normal.dot(e.link_faces[1].normal)) < 0.5]
            bmesh.ops.bevel(c, geom=rim_, offset=bevel, segments=1, profile=0.5, affect="EDGES",
                            clamp_overlap=True)
        bmesh.ops.translate(c, vec=(x, y, z + h / 2), verts=c.verts)
        ctl.append((name, c, mat_))

    def add_box(name, size, x, y, z, mat_, bevel=0.0, rot=0.0, segs=1):
        c = C.bm_box(size, bevel=bevel, segs=segs)
        if rot:
            bmesh.ops.rotate(c, cent=(0, 0, 0), matrix=C.euler((0, 0, rot)).to_3x3(), verts=c.verts)
        bmesh.ops.translate(c, vec=(x, y, z + size[2] / 2), verts=c.verts)
        ctl.append((name, c, mat_))

    # touchpad: flat rounded rectangle, slightly proud, with a hairline gap around it
    pad = C.bm_box((0.056, 0.030, 0.0026), bevel=0.003, segs=2, top_only=True, drop_bottom=True)
    bmesh.ops.translate(pad, vec=(0, 0.013, T - 0.0006), verts=pad.verts)
    ctl.append(("gp_touchpad", pad, m["gp_pad"]))
    add_box("gp_touch_gap", (0.0585, 0.0325, 0.0008), 0, 0.013, T - 0.0002, m["gp_well"])
    # share / options pills beside the touchpad
    for sx in (-1, 1):
        add_box(f"gp_opt{sx}", (0.0035, 0.009, 0.003), sx * 0.036, 0.021, T - 0.0006, m["gp_ctl"],
                bevel=0.0012, rot=sx * -18.0)
    # D-pad (upper left): shallow round well + four separate arrows + centre cap
    dx, dy = -0.052, 0.004
    add_cyl("gp_dpad_well", 0.0175, 0.0012, dx, dy, T - 0.0006, m["gp_well"], segs=12)
    for i, (ox, oy) in enumerate(((0, 1), (1, 0), (0, -1), (-1, 0))):
        w, d = (0.0072, 0.0095) if ox == 0 else (0.0095, 0.0072)
        add_box(f"gp_dpad{i}", (w, d, 0.0038), dx + ox * 0.0078, dy + oy * 0.0078, T - 0.0004, m["gp_ctl"],
                bevel=0.0014)
    add_cyl("gp_dpad_hub", 0.0038, 0.0040, dx, dy, T - 0.0004, m["gp_ctl"], segs=12, bevel=0.0010)
    # four face buttons (upper right), plain round with a tiny dark index mark
    bx, by = 0.052, 0.004
    add_cyl("gp_btn_well", 0.0185, 0.0012, bx, by, T - 0.0006, m["gp_well"], segs=12)
    for i, (ox, oy) in enumerate(((0, 1), (1, 0), (0, -1), (-1, 0))):
        bxp, byp = bx + ox * 0.0098, by + oy * 0.0098
        add_cyl(f"gp_btn{i}", 0.0048, 0.0042, bxp, byp, T - 0.0004, m["gp_ctl"],
                segs=16, bevel=0.0012)
        add_cyl(f"gp_btni{i}", 0.0014, 0.0005, bxp, byp, T + 0.0037, m["gp_pad"], segs=8)
    # analog sticks: symmetric, lower centre, each in a round well with a dished cap
    for sx in (-1, 1):
        x, y = sx * 0.024, -0.018
        add_cyl(f"gp_stick_well{sx}", 0.0135, 0.0012, x, y, T - 0.0006, m["gp_well"], segs=12)
        add_cyl(f"gp_stick_stem{sx}", 0.0045, 0.009, x, y, T - 0.0004, m["gp_ctl"], segs=12)
        add_cyl(f"gp_stick_cap{sx}", 0.0105, 0.0042, x, y, T + 0.0082, m["gp_ctl"], segs=12, bevel=0.0014)
        rim_ = C.bm_cyl(0.0082, 0.0012, 14)
        bmesh.ops.translate(rim_, vec=(x, y, T + 0.0130), verts=rim_.verts)
        ctl.append((f"gp_stick_dish{sx}", rim_, m["gp_well"]))
    # shoulders: L1/R1 on the back edge, L2/R2 triggers under/behind them
    for sx in (-1, 1):
        add_box(f"gp_l1{sx}", (0.030, 0.0085, 0.007), sx * 0.052, 0.033, T - 0.010, m["gp_ctl"], bevel=0.0030)
        add_box(f"gp_l2{sx}", (0.026, 0.010, 0.0105), sx * 0.054, 0.031, T - 0.024,
                m["gp_ctl"], bevel=0.0034)
    # light bar: thin strip across the back top edge (baked, dim)
    add_box("gp_lightbar", (0.052, 0.0022, 0.0035), 0, 0.0318, T - 0.0065, m["gp_bar"], bevel=0.0008)

    Mw = M_at((Gp["x"], Gp["y"], D.DESK_H), yaw=Gp["yaw"])
    objs = []
    allbm = shell + ctl
    for name, b_, _ in allbm:
        gp_droop(b_)
    zmin = min(v.co.z for _, b_, _ in allbm for v in b_.verts)
    for name, b_, mat_ in allbm:
        bmesh.ops.translate(b_, vec=(0, 0, -zmin), verts=b_.verts)
        ob = obj_from_bm(name, b_, mat_)
        if name == "gp_body":
            ob["smooth_angle"] = 55.0
        xform(ob, Mw)
        Rg(ob, 1.6 if name == "gp_body" else 1.2)
        objs.append(ob)
    return objs


# ------------------------------------------------------------------ fan + cat

FAN_DISPLAY = (0.024, 0.012)   # w, h of the readout quad (2:1, the 256x128 canvas)


def fan_matrix():
    F = D.FAN
    return M_at((F["x"], F["y"], D.DESK_H + F["center_h"]), yaw=F["yaw"])


def bm_annulus_torus(R, dr, dy, y, major=56, minor=8):
    """Torus with an elliptical tube (radial half-width dr, axial half-depth dy),
    axis = Blender Y, centred at (0, y, 0): a flat glowing band around a bezel."""
    bm = bmesh.new()
    rows = []
    for i in range(major):
        a = 2 * math.pi * i / major
        row = []
        for j in range(minor):
            b = 2 * math.pi * j / minor
            rr = R + dr * math.cos(b)
            row.append(bm.verts.new((rr * math.cos(a), y + dy * math.sin(b), rr * math.sin(a))))
        rows.append(row)
    for i in range(major):
        for j in range(minor):
            bm.faces.new((rows[i][j], rows[(i + 1) % major][j], rows[(i + 1) % major][(j + 1) % minor],
                          rows[i][(j + 1) % minor]))
    bmesh.ops.recalc_face_normals(bm, faces=bm.faces)
    return bm


def build_fan(m):
    """Round desk fan in a U bracket (photos): graphite housing, a flat front bezel
    that carries the RGB ring (runtime `fan_ring`), a fine concentric front grille,
    a hub with a small digital readout (runtime `fan_display`), rear grille, and
    a wide flat U bracket that sits straight on the desk with round pivot knobs."""
    F = D.FAN
    r, dep = F["r"], F["depth"]
    M = fan_matrix()
    fy = -dep / 2                                    # front plane (fan-local, -Y faces the viewer)
    def drum(profile):
        return skin([[(rr*math.cos(a),y,rr*math.sin(a)) for a in
                      (math.tau*i/80 for i in range(80))] for y,rr in profile],True)

    parts = [obj_from_bm("fan_drum",drum([(-.05,.084),(-.049,.088),(-.046,.09),
             (.037,.09),(.046,.088),(.05,.084),(.05,.08),(.045,.078),(-.049,.078)]),m["fan"]),
             obj_from_bm("fan_bezel",drum([(-.054,.078),(-.054,.087),(-.052,.090),
             (-.048,.09),(-.047,.079),(-.05,.076)]),m["fan_rim"])]
    parts.append(C.cyl("motor",.026,.080,(0,0,0),rot=(90,0,0),segs=32,mat_=m["fan_back"]))
    for i in range(48):
        a = math.tau*i/48
        ca,sa = math.cos(a),math.sin(a)
        parts.append(C.box("rear_vane",(.062,.004,.0015),(.053*ca,.043,.053*sa),
                           rot=(0,-math.degrees(a),0),mat_=m["fan_grille"]))
        parts.append(C.box("index",(.0035 if i%4 else .005,.001,.0016),
                           (.080*ca,-.0543,.080*sa),rot=(0,-math.degrees(a),0),mat_=m["alu"]))
        if i%6==0:
            parts.append(C.box("spoke",(.054,.003,.002),(.053*ca,-.046,.053*sa),
                               rot=(0,-math.degrees(a),0),mat_=m["fan_grille"]))
    for i in range(8):
        parts.append(C.torus("guard",.034+i*.006,.00085,(0,-.048,0),
                             rot=(90,0,0),major=56,minor=4,mat_=m["fan_grille"]))
    # hub (photos): graphite rim around a round dark glass disc carrying the "100" readout,
    # a small round button below the digits
    parts.append(C.cyl("fan_cap", 0.030, 0.011, (0, fy + 0.0045, 0), rot=(90, 0, 0), segs=32,
                       mat_=m["fan"], bevel=0.0025))
    dw, dh = FAN_DISPLAY
    disc_front = fy - 0.001 - 0.0014                 # cap front (fy - 0.001) + 1.4 mm disc
    parts.append(C.cyl("fan_disc", 0.0245, 0.0016, (0, disc_front + 0.0008, 0), rot=(90, 0, 0), segs=32,
                       mat_=m["fan_dark"]))
    parts.append(C.cyl("fan_button", 0.0034, 0.0014, (0, disc_front - 0.0005, -0.0155), rot=(90, 0, 0),
                       segs=12, mat_=m["fan_grille"], bevel=0.0004))
    # U bracket: wide flat band from the pivots straight down, round corners, flat on the desk
    bz = -F["center_h"] + 0.0035
    ax = r + 0.012
    path = [(-ax, 0, 0.012), (-ax, 0, bz + 0.045), (-ax + 0.004, 0, bz + 0.016), (-ax + 0.016, 0, bz + 0.003),
            (-ax + 0.034, 0, bz), (ax - 0.034, 0, bz), (ax - 0.016, 0, bz + 0.003), (ax - 0.004, 0, bz + 0.016),
            (ax, 0, bz + 0.045), (ax, 0, 0.012)]
    parts.append(C.sweep("fan_bracket",C.catmull(path,4),rounded_rect(.026,.007,.002,3),m["fan"]))
    z0 = -F["center_h"]
    foot = skin([[(x,y,z0+z) for x,y in rounded_rect(w,d,r,6)] for w,d,r,z in
                 [(.219,.091,.023,0),(.221,.093,.024,.002),(.219,.091,.023,.006),
                  (.184,.057,.012,.006),(.182,.055,.011,.003),(.184,.057,.012,0)]],True)
    parts.append(obj_from_bm("loop_foot",foot,m["fan_rim"]))
    for sx in (-1, 1):
        parts.append(C.cyl(f"fan_arm{sx}", 0.018, 0.007, (sx * ax, 0, 0), rot=(0, 90, 0), segs=24,
                           mat_=m["fan"], bevel=0.0015))
        parts.append(C.cyl(f"fan_pivot{sx}", 0.012, 0.008, (sx * (ax + 0.0065), 0, 0), rot=(0, 90, 0),
                           segs=20, mat_=m["fan_rim"], bevel=0.002))
    for p in parts:
        xform(p, M)
        Rg(p, 2.3)

    # runtime: RGB ring on the bezel face (tinted like the monitor ring) + speed readout
    ring = obj_from_bm("fan_ring", bm_annulus_torus(r - 0.0052, 0.0026, 0.0011, fy - 0.0045, major=80, minor=6), m["fan_ring"])
    ring.matrix_world = M
    C.set_origin(ring, M @ Vector((0, fy - 0.0035, 0)))
    y_d = disc_front - 0.0004                        # 0.4 mm in front of the round display disc
    corners = [(-dw / 2, 0, -dh / 2), (dw / 2, 0, -dh / 2), (dw / 2, 0, dh / 2), (-dw / 2, 0, dh / 2)]
    disp = plane("fan_display", corners, m["screen"], uvs=[(0, 0), (1, 0), (1, 1), (0, 1)])
    disp.matrix_world = M @ Matrix.Translation((0, y_d, 0.003))

    # blades: separate node, pivot at hub, spin axis = local Blender Y (= glTF local Z)
    bm = bmesh.new()
    for bi in range(7):
        a0 = 2 * math.pi * bi / 7
        grid = []
        for ri in range(8):
            rn = ri / 7
            rad = 0.020 + (0.074 - 0.020) * rn
            chord = .38 + .36 * math.sin(rn*2.25)
            row = []
            for ci in range(6):
                c = ci / 5 - 0.5
                a = a0 + c * chord + .51*rn**1.5
                # cambered, twisted airfoil-like blade with a smooth pitched surface
                camber = 0.0034 * (1.0 - 4.0 * c * c) * (0.55 + 0.45 * rn)
                twist = c * 0.017 * (1.0 - 0.42 * rn) + camber * 0.65
                row.append(bm.verts.new(((rad-.019*rn**4*c*c)*math.cos(a),twist,(rad-.019*rn**4*c*c)*math.sin(a))))
            grid.append(row)
        faces = []
        for ri in range(7):
            for ci in range(5):
                faces.append(bm.faces.new((grid[ri][ci], grid[ri][ci + 1], grid[ri + 1][ci + 1], grid[ri + 1][ci])))
        res = bmesh.ops.extrude_face_region(bm, geom=faces)
        bmesh.ops.translate(bm, vec=(0, 0.0020, 0),
                            verts=[e for e in res["geom"] if isinstance(e, bmesh.types.BMVert)])
    bmesh.ops.recalc_face_normals(bm, faces=bm.faces)
    blades = obj_from_bm("fan_blades", bm, m["blade"])
    blades.matrix_world = M @ Matrix.Translation((0, -0.004, 0))
    tag(blades, 0.9)
    return blades, ring, disp


def _signed_pow(x, e):
    return math.copysign(abs(x) ** e, x) if x else 0.0


def _superellipse(theta, p):
    """Point on |x|^p + |y|^p = 1 (p=2 ellipse; p<2 rounded diamond; p>2 fuller loaf)."""
    return _signed_pow(math.cos(theta), 2.0 / p), _signed_pow(math.sin(theta), 2.0 / p)


def _cat_add_loft(bm, rings, xf, pole_start=None, pole_end=None, mat_index=0):
    """Closed loft of equally sized rings, optionally capped by fan poles."""
    rv = [[bm.verts.new(xf(p)) for p in ring] for ring in rings]
    n = len(rv[0])
    def face(vs):
        f = bm.faces.new(vs)
        f.material_index = mat_index
        return f
    for a, b in zip(rv, rv[1:]):
        for j in range(n):
            face((a[j], a[(j + 1) % n], b[(j + 1) % n], b[j]))
    if pole_start is not None:
        pv = bm.verts.new(xf(pole_start))
        for j in range(n):
            face((rv[0][(j + 1) % n], rv[0][j], pv))
    if pole_end is not None:
        pv = bm.verts.new(xf(pole_end))
        for j in range(n):
            face((rv[-1][j], rv[-1][(j + 1) % n], pv))
    return rv


def ribbon_uv(ob, start, count, sides, weight, seam):
    """Lay a regular loft out by arc length. Hide the sole seam underneath.
    Leave poles, end caps and hidden closing faces to the automatic unwrap."""
    me = ob.data
    if "fixuv" not in me.attributes:
        me.attributes.new("fixuv", "FLOAT", "FACE")
        me.attributes.new("uvfix", "FLOAT2", "CORNER")
    mask, coords = me.attributes["fixuv"], me.attributes["uvfix"]
    def point(i,j):
        return me.vertices[start+i*sides+j].co
    length = [0.]
    for i in range(1,count):
        dist = sum((point(i,j)-point(i-1,j)).length for j in range(sides))/sides
        length.append(length[-1]+weight*dist)
    mid = count//2
    pitch = weight*sum((point(mid,j)-point(mid,j-1)).length for j in range(sides))/sides
    for poly in me.polygons:
        if len(poly.vertices)!=4 or not all(start<=v<start+count*sides for v in poly.vertices):
            continue
        indices = [divmod(v-start,sides) for v in poly.vertices]
        columns = [(j-seam)%sides for _,j in indices]
        if max(i for i,j in indices)-min(i for i,j in indices)>1:
            continue
        mask.data[poly.index].value = 1
        for li,(i,_),col in zip(poly.loop_indices,indices,columns):
            if col==0 and sides-1 in columns:
                col=sides
            coords.data[li].vector = (col*pitch,length[i])


def _cat_tube(bm, pts, radii, sides, xf, cap_start=True, round_start=False, round_end=True,
              mat_index=0, end_mat_index=None, end_from=1.0, flat=1.0):
    """Smooth swept tube through local points with elliptical (side, up) radii and
    hemispherical rounded ends (no sharp tip cone)."""
    pts = [Vector(p) for p in pts]
    tang = []
    for i in range(len(pts)):
        if i == 0:
            d = pts[1] - pts[0]
        elif i == len(pts) - 1:
            d = pts[-1] - pts[-2]
        else:
            d = (pts[i + 1] - pts[i]).normalized() + (pts[i] - pts[i - 1]).normalized()
        tang.append(d.normalized())
    frames, prev = [], None
    for d in tang:
        if prev is None:
            ref = Vector((1, 0, 0)) if abs(d.x) < 0.85 else Vector((0, 1, 0))
            u = (ref - d * ref.dot(d)).normalized()
        else:
            u = prev - d * prev.dot(d)
            u = u.normalized() if u.length > 1e-7 else prev
        v = d.cross(u).normalized()
        frames.append((u, v))
        prev = u
    desc = []
    if round_start:
        r1, r2 = radii[0]
        rav = 0.5 * (r1 + r2)
        df, (uf, vf) = tang[0], frames[0]
        steps = 8 if sides>=20 else 3
        for j in range(steps-1,0,-1):
            a = math.pi*j/(2*steps)
            desc.append((pts[0]-df*(rav*math.sin(a)),uf,vf,r1*math.cos(a),r2*math.cos(a)))
    for i, p in enumerate(pts):
        u, v = frames[i]
        desc.append((p, u, v, radii[i][0], radii[i][1]))
    r1, r2 = radii[-1]
    rav = 0.5 * (r1 + r2)
    dl, (ul, vl) = tang[-1], frames[-1]
    if round_end:
        steps = 8 if sides>=20 else 3
        for j in range(1,steps):
            a = math.pi*j/(2*steps)
            desc.append((pts[-1]+dl*(rav*math.sin(a)),ul,vl,r1*math.cos(a),r2*math.cos(a)))
    rv = []
    for c, u, v, rr1, rr2 in desc:
        rv.append([bm.verts.new(xf(c + u * (rr1 * math.cos(2 * math.pi * k / sides))
                                  + v * (rr2 * math.sin(2 * math.pi * k / sides)))) for k in range(sides)])
    n_desc = len(desc)
    def mi(band):
        frac = (band + 1) / max(1, n_desc - 1)
        return end_mat_index if (end_mat_index is not None and frac >= end_from) else mat_index
    for band, (a, b) in enumerate(zip(rv, rv[1:])):
        m_ = mi(band)
        for k in range(sides):
            f = bm.faces.new((a[k], a[(k + 1) % sides], b[(k + 1) % sides], b[k]))
            f.material_index = m_
    if round_start:
        df, (uf, vf) = tang[0], frames[0]
        pv = bm.verts.new(xf(pts[0] - df * (0.5 * (radii[0][0] + radii[0][1]))))
        for k in range(sides):
            f = bm.faces.new((rv[0][(k + 1) % sides], rv[0][k], pv))
            f.material_index = mat_index
    elif cap_start:
        f = bm.faces.new(list(reversed(rv[0])))
        f.material_index = mat_index
    if round_end:
        pv = bm.verts.new(xf(pts[-1] + dl * rav))
        for k in range(sides):
            f = bm.faces.new((rv[-1][k], rv[-1][(k + 1) % sides], pv))
            f.material_index = mat_index if end_mat_index is None else end_mat_index
    else:
        f = bm.faces.new(rv[-1])
        f.material_index = mat_index if end_mat_index is None else end_mat_index
    return rv


def _cat_ellipsoid(bm, center, radii, xf, basis=None, mat_index=0, segs=12, rings=6):
    """Closed smooth ellipsoid shell; basis is an optional tuple of source-space axes."""
    rx, ry, rz = radii
    c = Vector(center)
    axes = basis or (Vector((1, 0, 0)), Vector((0, 1, 0)), Vector((0, 0, 1)))
    def P(x, y, z):
        return xf(c + axes[0] * x + axes[1] * y + axes[2] * z)
    rv = []
    for j in range(1, rings):
        lat = -math.pi / 2 + math.pi * j / rings
        cl, sl = math.cos(lat), math.sin(lat)
        rv.append([bm.verts.new(P(rx * cl * math.cos(2 * math.pi * k / segs),
                                  ry * cl * math.sin(2 * math.pi * k / segs), rz * sl)) for k in range(segs)])
    pv0 = bm.verts.new(P(0, 0, -rz))
    pv1 = bm.verts.new(P(0, 0, rz))
    def face(vs):
        f = bm.faces.new(vs)
        f.material_index = mat_index
        return f
    for a, b in zip(rv, rv[1:]):
        for k in range(segs):
            face((a[k], a[(k + 1) % segs], b[(k + 1) % segs], b[k]))
    for k in range(segs):
        face((rv[0][(k + 1) % segs], rv[0][k], pv0))
        face((rv[-1][k], rv[-1][(k + 1) % segs], pv1))


def _catmull_radii(ctrl_pts, ctrl_radii, samples=2):
    pts = C.catmull(ctrl_pts, samples)
    rs = []
    for i in range(len(ctrl_radii) - 1):
        for s in range(samples):
            t = s / samples
            rs.append((ctrl_radii[i][0] + (ctrl_radii[i + 1][0] - ctrl_radii[i][0]) * t,
                       ctrl_radii[i][1] + (ctrl_radii[i + 1][1] - ctrl_radii[i][1]) * t))
    rs.append(ctrl_radii[-1])
    assert len(pts) == len(rs), (len(pts), len(rs))
    return pts, rs


def _cat_check(ob, label):
    """Log and guard the cat shells: every shell closed manifold, outward normals, tri count + AABB."""
    bm = bmesh.new()
    bm.from_mesh(ob.data)
    nonman = sum(1 for e in bm.edges if not e.is_manifold)
    boundary = sum(1 for e in bm.edges if e.is_boundary)
    tris = sum(len(f.verts) - 2 for f in bm.faces)
    vol = bm.calc_volume(signed=True)
    # every disconnected shell must itself be closed and outward-wound
    bm.faces.ensure_lookup_table()
    seen = set()
    shells = 0
    min_shell_vol = 1e9
    for f0 in bm.faces:
        if f0.index in seen:
            continue
        stack = [f0]
        seen.add(f0.index)
        comp = []
        while stack:
            f = stack.pop()
            comp.append(f)
            for e in f.edges:
                for g in e.link_faces:
                    if g.index not in seen:
                        seen.add(g.index)
                        stack.append(g)
        shells += 1
        cv = 0.0
        for f in comp:
            vs = [v.co.copy() for v in f.verts]
            v0 = vs[0]
            for i in range(1, len(vs) - 1):
                cv += v0.dot(vs[i].cross(vs[i + 1])) / 6.0
        assert cv > 0, f"{label}: shell {shells} inward/degenerate ({cv})"
        min_shell_vol = min(min_shell_vol, cv)
    pts = [v.co.copy() for v in bm.verts]
    lo = [min(p[i] for p in pts) for i in range(3)]
    hi = [max(p[i] for p in pts) for i in range(3)]
    print(f"[cat] {label}: tris={tris} verts={len(bm.verts)} shells={shells} "
          f"shells_ok={nonman == 0 and boundary == 0} min_shell_vol={min_shell_vol * 1e6:.2f}cm3 "
          f"volume={vol * 1e6:.1f}cm3 aabb={[round(x, 4) for x in lo]}..{[round(x, 4) for x in hi]}")
    assert nonman == 0 and boundary == 0, f"{label}: open/non-manifold edges ({nonman}/{boundary})"
    assert vol > 0, f"{label}: inward or degenerate normals (signed volume {vol})"
    bm.free()
    return tris


CAT_COLOURS = {"cat": C.SC["cat"], "cat_dark": "#272331", "cat_inner": "#ffa78c",
               "cat_tip": "#a6a6a6", "cat_cream": "#fff1d8"}


def build_cat(m, face=None):
    """Fan-local millimetres. A flattened saddle, two different wrists and a hooked tail."""
    f, spec = D.FAN, D.CAT
    base = Vector((f["x"], f["y"], D.DESK_H + f["center_h"] + f["r"] + .001))
    fan = C.euler((0, 0, f["yaw"])).to_3x3()
    def world(p):
        return base + fan @ (Vector(p) * .001)

    wraps = []
    socks = {}
    def finish(bm, name, pivot, weight):
        bmesh.ops.recalc_face_normals(bm, faces=bm.faces)
        ob = obj_from_bm(name, bm, [m[k] for k in CAT_COLOURS])
        # Alpha is fixed-pigment coverage. Store the same coverage on both
        # sides of a cuff edge, independent of UV seams and the atlas filter.
        paint = ob.data.color_attributes.new(name="Resin", type="FLOAT_COLOR", domain="CORNER")
        colours = [C.hex_lin(c) for c in CAT_COLOURS.values()]
        for face in ob.data.polygons:
            for loop in face.loop_indices:
                v = ob.data.loops[loop].vertex_index
                if v in socks:
                    paint.data[loop].color = (*colours[4][:3], socks[v])
                else:
                    paint.data[loop].color = (*colours[face.material_index][:3], float(face.material_index != 0))
        socks.clear()
        smooth(ob, 75)
        # Smart Project scales the cat selection separately from the metre-wide room.
        # Restore comparable density before packing the two sets of islands together.
        tag(ob, weight * .072)
        for start,count,sides in wraps:
            ribbon_uv(ob,start,count,sides,weight*.072,3*sides//4)
        wraps.clear()
        C.set_origin(ob, world(pivot))
        _cat_check(ob, name)
        return ob

    def oval(n, power=2):
        return [_superellipse(math.tau*i/n, power) for i in range(n)]

    def sweep(bm, path, widths, sides=24, tip=4, fraction=.72):
        pts = C.catmull(path,4)
        radii = C.catmull([(w,d,0) for w,d in widths],4)
        start = len(bm.verts)
        rows = _cat_tube(bm,pts,[(r.x,r.y) for r in radii],sides,world,
                  round_start=True,end_mat_index=tip,end_from=.5+(fraction-.5)*len(pts)/(len(pts)+14))
        wraps.append((start,len(rows),sides))
        # Feather the cuff over the actual length of the sweep, not projected pixels.
        lengths = [0.]
        for a,b in zip(pts,pts[1:]):
            lengths.append(lengths[-1]+(b-a).length)
        cap = (len(rows)-len(pts))//2
        for i,distance in enumerate(lengths):
            t = min(1,max(0,.5+(distance-fraction*lengths[-1])/19))
            for j in range(sides):
                socks[start+(cap+i)*sides+j] = t*t*(3-2*t)

    def form(bm, profile, xf, sides, power, index=0):
        rows = C.catmull(profile, 3)
        rings = [[(w*u,y+d*v,z) for u,v in oval(sides,power)] for z,y,w,d in rows]
        _cat_add_loft(bm,rings,xf,(0,rows[0].y,rows[0].x-1),
                      (0,rows[-1].y,rows[-1].x+1),index)

    body = bmesh.new()
    # Contact follows the drum crown, widening towards the raised haunch.
    form(body,[(-18,0,32,22),(-8,4,62,42),(12,7,80,52),(34,9,76,51),
               (54,11,53,36),(62,10,23,16)],lambda p: world((p[0]-28,p[1],p[2]-.002*p[0]**2)),40,2.32)
    sweep(body,[(-61,26,16),(-86,31,0),(-95,28,-28)],[(23,22),(20,19),(17,16)])
    sweep(body,[(-52,-12,22),(-60,-35,5),(-62,-58,-15)],[(18,17),(21,20),(17,16)],fraction=.58)
    _cat_ellipsoid(body,(16,-33,9),(38,21,26),world,mat_index=4,segs=24,rings=12)
    sweep(body,[(-4,-27,14),(-13,-55,-3),(-17,-66,-24),(-17,-71,-38)],
          [(22,21),(18,17),(17,16),(18,17)],fraction=.59)
    sweep(body,[(55,-13,9),(77,-36,-6),(88,-57,0),(83,-76,15)],
          [(22,21),(19,18),(17,17),(20,19)],fraction=.56)
    # Pinch the forward surface of the mittens into three toes.
    for v in body.verts:
        q = fan.transposed() @ (v.co-base)*1000
        for x,y,z in [(-17,-71,-38),(83,-76,15)]:
            if q.y<y-5 and abs(q.x-x)<14 and abs(q.z-z)<16:
                dent = math.exp(-((abs(q.x-x)-5)/1.8)**2-((q.z-z)/9)**2)
                v.co += fan @ Vector((0,.002*dent,0))
    body = finish(body,"cat_body",(0,0,0),4.7)

    center = Vector(spec["center"])
    rot = C.euler((-spec["chin"],9,spec["yaw"])).to_3x3()
    def skull(p):
        return world(center+rot @ Vector(p))

    features = []
    def feature(mesh,name,pivot):
        ob = finish(mesh,name,center+rot @ Vector(pivot),7.6)
        basis = (fan @ rot).to_4x4()
        ob.data.transform(basis.transposed())
        ob.matrix_world = ob.matrix_world @ basis
        features.append(ob)

    head = bmesh.new()
    form(head,[(-39,-5,20,17),(-37,-5,40,29),(-30,-4,55,39),(-14,-1,63,46),
               (2,1,62,47),(22,3,54,43),(38,5,39,30),(44,5,16,13)],skull,48,2.32)
    _cat_ellipsoid(head,(0,-44,-12),(23,6,12.5),skull,mat_index=4,segs=32,rings=14)
    form(head,[(-10,-49,1.6,1.1),(-8,-49,4,2.4),(-6,-49,4.5,2.7),
               (-5,-49,3,2)],skull,16,2.25,1)
    for side,label in [(-1,"l"),(1,"r")]:
        ear = bmesh.new()
        shift = (fan @ rot).transposed() @ Vector(spec["ear_l_shift"]) if side < 0 else Vector()
        def at(x,y,z):
            return (side*x+shift.x,y+.21*(x-39)+shift.y,z+2*side+shift.z)
        outline = [(17,24),(24,38),(42,55),(48,57),(53,53),(56,36),(55,13),(44,9),(28,13)]
        rim = C.catmull(outline[-1:]+outline+outline[:2],3)[3:-4]
        sections = [(.48,18),(.85,12),(1,6),(1.04,-3),(.97,-11),(.85,-15),
                    (.75,-15.5),(.66,-14),(.51,-10),(.27,-8)]
        rings = [[at(39+(x-39)*k,y,31+(z-31)*k) for x,z in rim] for k,y in sections]
        _cat_add_loft(ear,rings,skull,at(39,21,31),at(39,-8,31))
        for i,f in enumerate(ear.faces):
            if i//len(rim) in (7,8,10):
                f.material_index=2
        feature(ear,"cat_ear_"+label,at(38,0,23))
        eye = bmesh.new()
        pivot = (side*22,-44.7,-1)
        _cat_ellipsoid(eye,pivot,(6.5,4.3,7.5),skull,mat_index=1,segs=24,rings=12)
        _cat_ellipsoid(eye,(side*22-1.4,-48.55,1.65),(1.65,1,1.65),skull,mat_index=4,segs=12,rings=7)
        feature(eye,"cat_eye_"+label,pivot)
        for path,r in [([(side*14,-45.4,1),(side*22,-44.6,-1.5),(side*30,-42.3,1)],1.75),
                       ([(0,-49.8,-10),(side*4,-49.8,-13),(side*9,-49.1,-11)],1.08)]:
            pts = C.catmull(path,4)
            _cat_tube(head,pts,[(r,r)]*len(pts),9,skull,round_start=True,mat_index=1)
    head = finish(head,"cat_head",center+rot @ Vector(spec["neck"]),7.6)
    tail = bmesh.new()
    path = [(-63,13,22),(-91,2,16),(-110,-17,-11),(-113,-37,-41),
            (-98,-59,-65),(-75,-69,-65),(-61,-72,-52)]
    sweep(tail,path,[(19,18),(21,20),(20,20),(18,17),(15,14),(12,12),(9,9)],28,4,.78)
    tail = finish(tail,"cat_tail",path[0],4.7)
    return body,head,tail,fan @ (rot @ Vector((0,-1,0))),features


def build_headphones(m):
    """Millimetres in the resting frame. The crown opens towards the seated viewer."""
    h = D.HEADPHONES
    pose = M_at((h["x"], h["y"], D.DESK_H), h["yaw"])
    total = 0

    def surface(name, rings, finish, xf=Vector, loop=False, weight=5.4, trim=()):
        nonlocal total
        bm = bmesh.new()
        rows = _cat_add_loft(bm, rings, lambda p: pose @ (xf(p)*.001))
        if loop:
            for i in range(len(rows[0])):
                bm.faces.new((rows[-1][i-1], rows[-1][i], rows[0][i], rows[0][i-1]))
        else:
            for row in (rows[0], rows[-1]):
                bm.faces.new(row)
        bmesh.ops.recalc_face_normals(bm, faces=bm.faces)
        total += sum(len(f.verts)-2 for f in bm.faces)
        materials = [m[finish]]
        if trim:
            materials.append(m["hp_soft"] if finish=="hp" else m["hp"])
            for i,f in enumerate(bm.faces):
                if i//len(rings[0]) in trim:
                    f.material_index = 1
        ob = Rg(obj_from_bm(name, bm, materials), weight)
        ob["smooth_angle"] = 58
        if name in {"shell","cushion","spring","head_pad","fork"}:
            ribbon_uv(ob,0,len(rings),len(rings[0]),weight,3*len(rings[0])//4)

    # Variable camber lifts the middle off the table. The ends have a flat bearing.
    def bow(t, u, v):
        a = R(t)
        c = math.cos(a)
        return (math.sin(a)*(72+u+.8*c*c), 22+c*(73+u), 15+6*c*c+v*(1-.065*c*c))

    sweep = sorted({s*t for s in (-1,1) for t in [*range(0,76,2),*range(76,91)]})
    surface("spring", [[bow(t,u,v) for u,v in rounded_rect(7,30,2.3,4)]
                       for t in sweep], "hp")
    surface("mould_line", [[bow(t,u,v) for u,v in ((3.36,-.45),(3.65,-.4),(3.65,.4),(3.36,.45))]
                           for t in sweep], "hp_soft", weight=2)
    pad = []
    for t in sorted({s*a for s in (-1,1) for a in [*range(0,35,2),36,38,40,41,42,42.6,43]}):
        k = math.sqrt(1-max(0,(abs(t)-34.4)/8.77)**2)
        pad.append([bow(t, -2.7-5.3*k+6*k*u, (10+3.4*k)*v)
                    for u,v in (_superellipse(math.tau*j/24, 2.65) for j in range(24))])
    surface("head_pad", pad, "hp_soft")

    for side in (-1,1):
        # Cup axis points outwards and down. Each pad is slightly flattened
        # against the table, with the driver set back from the rolled opening.
        tilt = C.euler((0,11,5)).to_3x3()
        def cup(p):
            x,y,z = tilt @ Vector(p)
            return Vector((side*(39+x), -49+y, z))
        def turn(profile, n=None):
            # Equal angular steps on circular parts. Cluster around the long-axis
            # ends of the oval, where the local radius of curvature is smallest.
            angles = [math.tau*j/(n or 88) for j in range(n or 88)]
            if n is None:
                angles = [a-.055*math.sin(2*a) for a in angles]
            return [[(x,ry*math.cos(a),rz*math.sin(a)) for a in angles] for x,ry,rz in profile]

        # Machine the joint and flush cap directly into the shell. Independent
        # capped trim solids used to cross the shell and occlude its lightmap.
        casing = turn([(-3,43,33),(-2.7,44.8,34.8),(-1.6,46,36),(.2,46.5,36.5),
                       (1.4,46.5,36.5),(4,46.5,36.5),(9,46,36),(14,44.8,35.4),
                       (18,43,34.4),(21,41,33.2),(24,38,31.6),(26,35,30),(27.4,32,28.7),
                       (28.3,29,27.8),(28.5,27.6,27.4),(28.6,26.8,26.8),
                       (29.4,26.5,26.5),(29.9,26,26),(30,24,24)])
        foam = turn([(-3,42,32),(-3.6,44.2,34.2),(-5.4,45.8,35.8),(-6.6,46.55,36.55),
                     (-8,47,37),(-12,48,38),(-17,48.4,38.4),(-21,47.6,37.6),
                     (-25,46,36),(-28.5,43.5,33.5),(-30.4,41,31),
                     (-31.3,38,28),(-31,35,25),(-29.6,32,22),(-27,29.7,19.7),
                     (-24,28.2,18.2),(-20,27.5,17.5),(-15,27.6,17.6),(-3,30,20)])
        lift = -min(cup(p).z for ring in casing for p in ring)
        def mounted(p):
            v = cup(p)
            v.z += lift
            return v
        def compressed(p):
            v = mounted(p)
            # Relax the underside of the foam into a short contact patch.
            v.z -= 3.5 * max(0,1-v.z/18)**2
            if v.z < 3:
                v.z = max(0,v.z+1)**2/5.3333
            return v
        surface("shell", casing, "hp", mounted, trim=(14,))
        surface("cushion", foam, "hp_soft", compressed, True)
        surface("driver", turn([(-18,29,19),(-16,29,19)],40), "hp_dark", mounted)

        # The badge sits on the flat cap, clear of the offset swivel.
        paw_print("cup_paw",m["hp_soft"],lambda x,y: pose @ (mounted((30.18,-10+17*x,17*y*side))*.001))

        def pivot(p):
            return mounted((p[0],p[1]+9,p[2]+3))
        surface("trunnion", turn([(29,9,9),(35,9,9),(36.5,8.5,8.5),(37,7.4,7.4)],36),
                "hp_metal", pivot)
        surface("hub", turn([(36.7,6,6),(37.4,5.6,5.6)],32), "hp", pivot)

        def track(y0,y1,x,w,t,r):
            return [[(side*(x+u),y,15+v) for u,v in rounded_rect(t,w,r,3)]
                    for y in (y0,y1)]
        surface("extension",track(24,1,72,24,5,1.5),"hp_metal")
        surface("guide",track(19,6,74.5,2.4,.45,.2),"hp_dark")
        surface("cuff",track(24,20,72,30,7.6,2),"hp")
        # Transport the blade's wide axis along its climb onto the swivel.
        anchor = pivot((33.5,0,0))
        rail = C.catmull([(side*72,6,15),(side*73,0,16),(side*75,-8,22),
                          (side*77,-17,31),(side*77,-26,anchor.z-3),anchor],4)
        blade = []
        for i,c in enumerate(rail):
            tangent = rail[min(i+1,len(rail)-1)]-rail[max(0,i-1)]
            up = Vector((1,0,0)).cross(tangent).normalized()
            blade.append([c+Vector((side*u,0,0))+up*v for u,v in rounded_rect(5,16,1.65,3)])
        surface("fork",blade,"hp")
        if side == 1:
            for name,x,y,w,d,finish in (("usb",4,-46.9,9,3.2,"hp_dark"),
                                         ("power",12,-46.8,7,3,"hp_metal"),
                                         ("rocker",18,-44.8,12,3,"hp_metal")):
                surface(name,[[(x+u,b,v-4) for u,v in rounded_rect(d,w,1.35,4)]
                              for b in (y,y+6)],finish,mounted)
    print("[headphones] tris", total)


def shark_material(name, ref):
    """sharkslides gradient: blue toe / top -> pale yellow-green -> teal heel (baked albedo),
    along the slide's own axis (`ref` empty: origin mid-sole, -Y = toe)."""
    mm = bpy.data.materials.new(name)
    nt, bsdf, _ = C._principled(mm)
    bsdf.inputs["Roughness"].default_value = 0.7
    tc = nt.nodes.new("ShaderNodeTexCoord")
    tc.object = ref
    sep = nt.nodes.new("ShaderNodeSeparateXYZ")
    nt.links.new(tc.outputs["Object"], sep.inputs[0])
    L = D.SLIDES["size"][1]
    # t: 0 at the toe, 1 at the heel, pushed on (towards the pale middle) higher up the head
    mad = nt.nodes.new("ShaderNodeMath"); mad.operation = "MULTIPLY_ADD"
    mad.inputs[1].default_value = 1.0 / L
    mad.inputs[2].default_value = 0.5
    nt.links.new(sep.outputs["Y"], mad.inputs[0])
    up = nt.nodes.new("ShaderNodeMath"); up.operation = "MULTIPLY_ADD"
    up.inputs[1].default_value = 2.4
    nt.links.new(sep.outputs["Z"], up.inputs[0])
    nt.links.new(mad.outputs[0], up.inputs[2])
    ramp = nt.nodes.new("ShaderNodeValToRGB")
    cr = ramp.color_ramp
    cr.elements[0].position, cr.elements[0].color = 0.10, C.hex_lin("#7aa7e6")
    cr.elements[1].position, cr.elements[1].color = 0.92, C.hex_lin("#29ab9e")
    e = cr.elements.new(0.24); e.color = C.hex_lin("#93b6e2")
    e = cr.elements.new(0.40); e.color = C.hex_lin("#dde8a2")
    e = cr.elements.new(0.60); e.color = C.hex_lin("#c3e3a4")
    e = cr.elements.new(0.80); e.color = C.hex_lin("#52bfa6")
    nt.links.new(up.outputs[0], ramp.inputs["Fac"])
    nt.links.new(ramp.outputs["Color"], bsdf.inputs["Base Color"])
    return mm


def slide_half_width(W, L, y):
    """Half-width of the sole outline at y (toe at -L/2): rounder, wider toe, narrower waist."""
    t = (y + L / 2) / L                              # 0 toe .. 1 heel
    w = W / 2 * (1.0 - 0.16 * math.exp(-((t - 0.62) / 0.16) ** 2) - 0.08 * t)
    return w * max(0.0,1-abs(2*y/L)**2.7)**.43


def slide_outline(W, L, n=22):
    pts = []
    for i in range(n):
        a = 2 * math.pi * i / n
        y = -0.5 * L * math.cos(a)
        pts.append((math.copysign(slide_half_width(W, L, y), math.sin(a)) if abs(math.sin(a)) > 1e-9 else 0.0, y))
    return pts


def bm_prism(outline, z0, z1):
    """Closed prism over a 2D (x, y) outline, z0..z1 (consistent outward normals)."""
    bm = bmesh.new()
    lo = [bm.verts.new((x, y, z0)) for x, y in outline]
    hi = [bm.verts.new((x, y, z1)) for x, y in outline]
    bm.faces.new(lo)
    bm.faces.new(hi)
    n = len(outline)
    for i in range(n):
        bm.faces.new((lo[i], lo[(i + 1) % n], hi[(i + 1) % n], hi[i]))
    bmesh.ops.recalc_face_normals(bm, faces=bm.faces)
    return bm


SLIDE_SOLE_H = 0.024        # foam sole (top = insole)
# pass 11 (owner: "they are more cute in real life"): a puffy, rounded, chubby head - rounder
# sections (p 2.2), more of them, smooth shaded - a big smile round the toe
SLIDE_HEAD = dict(y0=-0.47, y1=.065, top=.059, toe=.026, jaw=.014, p=2.58, n=18, arc=24)


def slide_head_shape(W, L, y):
    """(half-width, height above the sole, lip z) of the head section at y."""
    Hd = SLIDE_HEAD
    y0, y1 = Hd["y0"] * L, Hd["y1"] * L
    u = (y - y0) / (y1 - y0)                          # 0 toe .. 1 back edge of the head
    hz = Hd["toe"] + (Hd["top"] - Hd["toe"]) * math.sin(0.5 * math.pi * min(1.0, u / 0.7))
    lip = Hd["jaw"] * (1.0 - smooth01((u - 0.10) / 0.18))  # the mouth: head raised off the sole at the toe
    return slide_half_width(W, L, y) * 0.985, hz, lip


def smooth01(t):
    t = min(max(t, 0.0), 1.0)
    return t * t * (3 - 2 * t)


def build_slides(m):
    """sharkslides (photos sharks/1-4), real size (~28 x 11 cm, EU 42-43): a foam sole, a low
    closed shark head lofted over the front half (flat-topped superellipse sections, lowest at
    the toe) whose front lip stands off the sole - the mouth, with a row of white teeth above
    and below - eyes on the flanks, a short thick rounded dorsal fin, side pectoral fins near
    the front, an open heel with a pale insole and a small forked tail at the heel."""
    W, L = D.SLIDES["size"]
    Hd = SLIDE_HEAD
    h = SLIDE_SOLE_H
    helpers = C.coll("helpers")
    out = []
    for k, (x, y, yaw) in enumerate(D.SLIDES["pair"]):
        M = M_at((x, y, 0.0), yaw=yaw)
        ref = bpy.data.objects.new(f"slide_ref{k}", None)
        helpers.objects.link(ref)
        ref.matrix_world = M
        body = shark_material(f"shark{k}", ref)
        parts = []
        # sole: thick soft foam - a rounded rim (lofted rings), bottom dropped, the top inset is
        # the insole (pale)
        bm = bmesh.new()
        outline = slide_outline(W, L, 44)
        rings_ = [[bm.verts.new((px * k, py * (1 - (1 - k) * 0.5), z)) for px, py in outline]
                  for z, k in ((0.0, 0.95), (0.006, 0.995), (h - 0.008, 1.0), (h - 0.002, 0.975), (h, 0.935))]
        n = len(outline)
        for ra, rb in zip(rings_, rings_[1:]):
            for i in range(n):
                bm.faces.new((ra[i], ra[(i + 1) % n], rb[(i + 1) % n], rb[i]))
        bm.faces.new(rings_[-1])
        bmesh.ops.recalc_face_normals(bm, faces=bm.faces)
        sole = obj_from_bm(f"slide_sole{k}", bm, body)
        sole.data.materials.append(m["insole"])
        faces_material(sole, lambda c, nn: 1 if nn.z > 0.9 else 0)
        smooth(sole, 50.0)
        parts.append(sole)
        # head: lofted superellipse sections from the toe to the back edge of the strap
        bm = bmesh.new()
        ys = [L * (Hd["y0"] + (Hd["y1"] - Hd["y0"]) * i / (Hd["n"] - 1)) for i in range(Hd["n"])]
        rings = []
        for yy in ys:
            w, hz, lip = slide_head_shape(W, L, yy)
            ring = []
            for j in range(Hd["arc"] + 1):
                th = math.pi * j / Hd["arc"]
                c, s_ = math.cos(th), math.sin(th)
                ex = abs(c) ** (2.0 / Hd["p"]) * math.copysign(1.0, c)
                ez = s_ ** (2.0 / Hd["p"])
                # Roll the snout forward and sweep the foot opening towards the heel.
                reach = smooth01((yy/L+.39)/.4)
                ring.append(bm.verts.new((w*ex,yy+(.022*reach-.006)*ez,h-.002+lip+(hz-lip)*ez)))
            rings.append(ring)
        for ra, rb in zip(rings, rings[1:]):
            for j in range(Hd["arc"]):
                bm.faces.new((ra[j], rb[j], rb[j + 1], ra[j + 1]))
        bm.faces.new(rings[0])
        # Return the cuff inside the slipper, leaving the foot opening hollow.
        inner = [[bm.verts.new((v.co.x*.88,v.co.y-.004,v.co.z-.006)) for v in row]
                 for row in rings[-6:]]
        for a,b in zip(inner,inner[1:]+[rings[-1]]):
            for i in range(Hd["arc"]):
                bm.faces.new((a[i],a[i+1],b[i+1],b[i])).material_index=1
        bmesh.ops.recalc_face_normals(bm,faces=bm.faces)
        hd = obj_from_bm(f"slide_head{k}", bm, body)
        hd.data.materials.append(m["insole"])
        smooth(hd, 50.0)
        parts.append(hd)
        # teeth: white wedges along the mouth, where the head's lip stands off the sole - the
        # upper row hangs from the lip, the lower row stands on the sole's edge
        mouth = []
        for i in range(60):
            yy = L * (Hd["y0"] + 0.30 * i / 59)
            w, hz, lip = slide_head_shape(W, L, yy)
            if lip > 0.55 * Hd["jaw"]:
                mouth.append((w, yy))
        pts, acc, last = [], 0.0, None
        ymax = mouth[-1][1]
        for sx in (-1, 1):                                 # along one flank, round the front, the other
            for w, yy in (reversed(mouth) if sx < 0 else mouth):
                pts.append((sx * w, yy))
        pts = [p_ for i, p_ in enumerate(pts) if i == 0 or p_ != pts[i - 1]]
        L_arc = sum(math.dist(p0, p1) for p0, p1 in zip(pts, pts[1:]))
        nt_ = 6
        for j in range(nt_):
            d = (j + 0.5) / nt_ * L_arc
            for p0, p1 in zip(pts, pts[1:]):
                seg = math.dist(p0, p1)
                if d <= seg:
                    q = (p0[0] + (p1[0] - p0[0]) * d / seg, p0[1] + (p1[1] - p0[1]) * d / seg)
                    ang = math.atan2(p1[0] - p0[0], -(p1[1] - p0[1]))
                    break
                d -= seg
            lip = slide_head_shape(W, L, q[1])[2]
            for zc, flip in ((h - 0.002 + lip - 0.0035, -1), (h + 0.0025, 1)):
                tb = C.bm_cyl(0.0052, 0.0058, 5, r2=0.0017, caps=False)   # small, soft, blunt
                if flip < 0:
                    bmesh.ops.rotate(tb, cent=(0, 0, 0), matrix=Matrix.Rotation(math.pi, 3, "X"), verts=tb.verts)
                C._xf(tb, (q[0] * 0.93, q[1] + 0.002, zc), (0, 0, math.degrees(ang)))
                to = obj_from_bm(f"slide_tooth{k}{j}{flip}", tb, m["teeth"])
                smooth(to, 80.0)
                parts.append(to)
        # eyes: small dark studs on the head's flanks, facing out
        ey = L * (Hd["y0"] + 0.10)
        w, hz, lip = slide_head_shape(W, L, ey)
        ez = 0.55
        ex = w * (1.0 - ez ** Hd["p"]) ** (1.0 / Hd["p"])
        for sx in (-1, 1):
            eb = hemi(0.0066, 0.0066, 0.0038, segs=8, rings=3)
            bmesh.ops.rotate(eb, cent=(0, 0, 0), matrix=Matrix.Rotation(R(90), 3, "Y") if sx > 0
                             else Matrix.Rotation(R(-90), 3, "Y"), verts=eb.verts)
            bmesh.ops.rotate(eb, cent=(0, 0, 0), matrix=Matrix.Rotation(R(sx * 42), 3, "Z"), verts=eb.verts)
            bmesh.ops.translate(eb, vec=(sx * (ex - 0.0012), ey, h + lip + (hz - lip) * ez), verts=eb.verts)
            eo = obj_from_bm(f"slide_eye{k}{sx}", eb, m["shark_eye"])
            smooth(eo, 80.0)
            parts.append(eo)
        # dorsal fin: a short, thick, rounded cone on the head, leaning back (closed mesh)
        fy = L * (Hd["y0"] + 0.28)
        w, hz, lip = slide_head_shape(W, L, fy)
        fin = bmesh.new()
        segs, fh = 8, 0.018      # short and stubby
        frings = []
        for i, (t, rx, ry) in enumerate(((0.0, 0.0095, 0.016), (0.45, 0.0090, 0.0145), (0.78, 0.0072, 0.0105),
                                        (0.95, 0.0045, 0.0062))):
            zz = -0.006 + (fh + 0.006) * t
            lean = 0.006 * t * t
            frings.append([fin.verts.new((rx * math.cos(2 * math.pi * q / segs), lean + ry * math.sin(2 * math.pi * q / segs), zz))
                           for q in range(segs)])
        for ra, rb in zip(frings, frings[1:]):
            for q in range(segs):
                fin.faces.new((ra[q], ra[(q + 1) % segs], rb[(q + 1) % segs], rb[q]))
        tipv = fin.verts.new((0, 0.0062, fh))
        for q in range(segs):
            fin.faces.new((frings[-1][q], frings[-1][(q + 1) % segs], tipv))
        fin.faces.new(list(reversed(frings[0])))
        bmesh.ops.recalc_face_normals(fin, faces=fin.faces)
        bmesh.ops.translate(fin, vec=(0, fy, h - 0.002 + hz), verts=fin.verts)
        fo = obj_from_bm(f"slide_fin{k}", fin, m["shark_fin"])
        smooth(fo, 60.0)
        parts.append(fo)
        # pectoral fins: thick swept-back wedges sticking out of the head's sides near the front
        py0 = L * (Hd["y0"] + 0.30)
        for sx in (-1, 1):
            wy = slide_half_width(W, L, py0)
            lobe = [(0.0, -0.011)] + [(0.013 * math.sin(R(t)) + 0.004, 0.004 - 0.012 * math.cos(R(t)) + 0.008 * t / 180)
                                      for t in range(30, 181, 30)] + [(0.0, 0.012)]
            if sx < 0:
                lobe = [(-px, py) for px, py in reversed(lobe)]
            pf = bm_prism(lobe, 0.0, 0.007)
            bmesh.ops.translate(pf, vec=(sx * (wy - 0.005), py0, h + 0.002), verts=pf.verts)
            po = obj_from_bm(f"slide_pfin{k}{sx}", pf, body)
            smooth(po, 60.0)
            parts.append(po)
        # forked tail at the heel
        tail = bm_prism([(-0.009, 0.0), (0.009, 0.0), (0.015, 0.020), (0.0, 0.011), (-0.015, 0.020)], 0.004, 0.019)
        bmesh.ops.translate(tail, vec=(0, L * 0.47, 0.0), verts=tail.verts)
        parts.append(obj_from_bm(f"slide_tail{k}", tail, body))
        for p in parts:
            xform(p, M)
            S(p, 2.0 if "fin" in p.name or "tail" in p.name or "eye" in p.name else 0.9, room=True)
        out += parts
    return out



def build_wiring(m):
    h = D.DESK_H
    brick = shell("power_adapter",(.087,.164,.035),(-.546,.177,h+.0175),m["laptop_lid"],.009,.004)
    Rg(brick,1.2)
    for y in (.115,.239):
        Rg(C.box("adapter_band",(.088,.009,.036),(-.546,y,h+.018),bevel=.003,mat_=m["rubber"]),1)
    def cord(name,points,r):
        profile = [(r*math.cos(i*math.pi/4),r*math.sin(i*math.pi/4)) for i in range(8)]
        Rg(C.sweep(name,C.catmull(points,5),profile,m["cable"]),1.25)
    port = laptop_matrix() @ Vector((-.18,.04,.012))
    Rg(xform(C.box("dc_plug",(.024,.012,.011),(-.19,.04,.012),bevel=.002,
                   mat_=m["rubber"]),laptop_matrix()),2)
    cord("dc", [(-.546,.096,h+.016),(-.562,.045,h+.006),(-.593,.034,h+.008),
                (-.603,.052,h+.046),port+Vector((-.036,-.019,0)),port],.0032)
    cord("mains",[(-.546,.258,h+.018),(-.539,.298,h+.027),(-.512,.318,h-.028),
                  (-.468,.296,h-.099),(-.38,.21,h-.071)],.004)
    # the charging lead's USB-A end, seated in the laptop's right side
    lap = laptop_matrix()
    for name,x,size,mat in [("usb_a_tip",.1825,(.008,.012,.0045),"metal_tip"),
                            ("usb_a",.198,(.024,.016,.0082),"rubber")]:
        Rg(xform(C.box(name,size,(x,.03,.012),bevel=.0018,segs=2,mat_=m[mat]),lap),2.4)
    cord("usb",[lap@Vector((.208,.03,.012)),lap@Vector((.228,.026,.01)),(-.126,.116,h+.012),
                (-.098,.062,h+.003),(-.089,.007,h+.003),(-.111,-.041,h+.003),
                (-.133,-.108,h+.003),(-.116,-.183,h+.003),(-.097,-.246,h+.003),
                (-.117,-.271,h+.003),(-.137,-.272,h+.003)],.0023)
    for x,w,mat in [(-.146,.019,"rubber"),(-.159,.008,"metal_tip")]:
        Rg(C.box("usb_c",(w,.011,.0055),(x,-.272,h+.003),bevel=.0018,segs=2,mat_=m[mat]),2.4)
    cord("display_lead",[(.208,.23,h+.225),(.155,.275,h+.135),(.126,.299,h+.029),
                         (.09,.313,h-.057),(.058,.24,h-.084)],.004)


def build_chair(m):
    # Rolled aside, leaving both approach paths to the screens clear.
    frame = M_at((.94,-.59,0),55)
    def attach(ob):
        return S(xform(ob,frame),.47,room=True)
    def tube(points,w,d,mat):
        attach(C.sweep("chair_rail",C.catmull(points,4),rounded_rect(w,d,.005,2),m[mat]))
    attach(shell("seat",(.48,.47,.083),(0,0,.464),m["pad"],.092,.034,6))
    attach(shell("pan",(.46,.45,.047),(0,0,.415),m["plastic_light"],.08,.018))
    for side in (-1,1):
        x = side*.25
        tube([(side*.19,-.20,.416),(x,-.196,.54),(x,-.162,.646),
              (x,.126,.656),(x,.159,.63),(side*.20,.127,.432)],.039,.026,"plastic_light")
    def curve(x,z):
        return -.197-.18*(z-.5)+.92*x*x+.038*math.sin((z-.50)*9)
    rows = []
    for j in range(19):
        z = .45+.64*j/18
        w = .22-.035*math.sin(j*math.pi/18)
        rows.append([(x,curve(x,z)+.006*((i+j)%2),z) for i in range(13)
                     for x in [w*(i/6-1)]])
    bm = bmesh.new()
    verts = [[bm.verts.new(pt) for pt in row] for row in rows]
    for a,b in zip(verts,verts[1:]):
        for i in range(12):
            bm.faces.new((a[i],b[i],b[i+1],a[i+1]))
    bmesh.ops.solidify(bm,geom=list(bm.faces),thickness=.012)
    attach(obj_from_bm("quilt",bm,m["pad"]))
    for i in (0,-1):
        tube([row[i] for row in rows[::3]],.031,.033,"plastic_light")
        tube(rows[i][::3],.031,.033,"plastic_light")
    for r,h,z,mat in [(.045,.26,.217,"steel"),(.026,.16,.345,"alu")]:
        attach(C.cyl("gas_lift",r,h,(0,0,z),segs=20,mat_=m[mat]))
    for i in range(5):
        a = i*72
        M = M_at((0,0,0),a)
        attach(xform(C.sweep("spoke",[(0,0,.14),(.15,0,.119),(.283,0,.079),(.29,0,.056)],
                             rounded_rect(.035,.026,.008,1),m["alu"]),M))
        for y in (-.014,.014):
            attach(xform(C.cyl("caster",.034,.023,(.29,y,.034),rot=(90,0,0),segs=16,
                               bevel=.003,mat_=m["rubber"]),M))


def build_server(m):
    Sv = D.SERVER
    w, d, h = Sv["size"]
    M = M_at((Sv["x"], Sv["y"], 0))
    parts = [shell("srv_body",(w,d,h),(0,0,h/2),m["server"],.013,.005)]
    fy = -d/2
    fascia = shell("srv_front",(w-.026,h-.009,.008),(0,fy,h/2),m["server_front"],.009,.002)
    fascia.data.transform(C.euler((90,0,0)))
    parts.append(fascia)
    for i in range(15):
        parts.append(C.box("intake",(.002,.003,.098),(.022+i*.011,fy-.004,.096),
                           rot=(0,9,0),mat_=m["vent"]))
    for sx in (-1, 1):
        parts.append(C.box(f"srv_ear{sx}", (0.018, 0.006, h - 0.004), (sx * (w / 2 - 0.006), fy - 0.002, h / 2),
                           bevel=0.0015, mat_=m["server"]))
    for i in range(2):
        parts.append(C.box(f"srv_bay{i}", (0.15, 0.003, 0.045), (-0.1, fy - 0.004, 0.13 - i * 0.055),
                           bevel=0.001, mat_=m["plastic_mid"]))
        parts.append(C.box(f"srv_bayh{i}", (0.03, 0.004, 0.006), (-0.04, fy - 0.0058, 0.13 - i * 0.055),
                           bevel=0.001, mat_=m["plastic_light"]))
    parts.append(C.cyl("srv_power", 0.005, 0.004, (0.19, fy - 0.004, 0.03), rot=(90, 0, 0), segs=12,
                       mat_=m["plastic_light"]))
    for p in parts:
        xform(p, M)
        S(p, 4.0 if any(k in p.name for k in ("slot", "bayh", "power")) else 0.6, room=True)
    leds = []
    for i in range(6):
        led = C.box(f"led_srv_{i}", (0.004, 0.002, 0.004), (0.03 + i * 0.012, fy - 0.004, 0.03), bevel=0.0005,
                    mat_=m["led_amber"] if i in (0, 3) else m["led"])
        xform(led, M)
        leds.append(led)
    return leds


def grid_plane(name, us, vs, to3, mat_, du, dv, holes=()):
    """Axis-aligned plane split at the given cuts, as ONE connected mesh with a continuous
    UV layout (pass 8). Per-cell texel weights used to give every cell its own atlas island
    at its own density: the bake / denoise then differed per island and showed as lines
    and brightness steps along the cuts. Now u -> U(u), v -> V(v) are piecewise-linear
    (density du[i] per u-interval, dv[j] per v-interval: more texels near the desk), stored
    in the `uvfix` corner attribute; bake.py lays the island out from it instead of
    smart-projecting, so the whole wall / floor is one seamless island."""
    def cum(cuts, dens):
        out = [0.0]
        for i in range(len(cuts) - 1):
            out.append(out[-1] + (cuts[i + 1] - cuts[i]) * dens[i])
        return out
    U, V = cum(us, du), cum(vs, dv)
    bm = bmesh.new()
    grid = [[bm.verts.new(to3(u, v)) for v in vs] for u in us]
    faces = []
    for i in range(len(us) - 1):
        for j in range(len(vs) - 1):
            if (i, j) in holes:
                continue
            bm.faces.new((grid[i][j], grid[i + 1][j], grid[i + 1][j + 1], grid[i][j + 1]))
            nv = len(vs)
            faces.append({i * nv + j: (U[i], V[j]), (i + 1) * nv + j: (U[i + 1], V[j]),
                          (i + 1) * nv + j + 1: (U[i + 1], V[j + 1]), i * nv + j + 1: (U[i], V[j + 1])})
    ob = obj_from_bm(name, bm, mat_)
    me = ob.data
    a = me.attributes.new("uvfix", "FLOAT2", "CORNER")
    lv = {}
    for fi, uvs in enumerate(faces):
        for vi, uv in uvs.items():
            lv[(fi, vi)] = uv
    for poly in me.polygons:
        for li in poly.loop_indices:
            a.data[li].vector = lv[(poly.index, me.loops[li].vertex_index)]
    fx = me.attributes.new("fixuv", "FLOAT", "FACE")
    fx.data.foreach_set("value", [1.0] * len(me.polygons))
    S(ob, 1.0, room=True)
    return ob


# desk shadow decals (runtime multiply, white = no change). The room (`static`) is baked
# without the rig's shadows; these quads carry the darkening the rig casts at preset 1, so the
# floor one can be scaled/faded and the wall one rides up with the desk.
# pass 9: the wall quad stands just in front of the skirting (1.75 cm off the wall), so it
# also covers the skirting's face and top: no unshadowed strip at the wall / floor join. It
# reaches 0.5 m BELOW the floor (hidden under it at preset 1): raised, the desk's wall shadow
# moves up by dh and that hidden strip (the shadow continued straight down) slides into view,
# so the leg shadow still reaches the floor. The floor quad ends under the skirting. `ramp`
# (a0, a1, b0, b1): which borders fade to white; no fade where the two quads meet (floor back
# edge, wall bottom edge), and every fading border lies where the desk casts nothing.
SHADOW_FLOOR = dict(x=(D.LEFT_X + 0.016, 1.50), y=(-0.95, D.WALL_Y - 0.004), z=0.0015, ramp=(1, 1, 1, 0))
SHADOW_WALL = dict(x=(D.LEFT_X + 0.0005, 1.50), z=(-0.50, 1.95), y=D.WALL_Y - 0.0175, ramp=(1, 1, 0, 1))


def build_shadow_decals(m):
    F, Wl = SHADOW_FLOOR, SHADOW_WALL
    (x0, x1), (y0, y1), z = F["x"], F["y"], F["z"]
    fl = plane("shadow_floor", [(x0, y0, z), (x1, y0, z), (x1, y1, z), (x0, y1, z)], m["shadow"])
    fl["decal_rect"] = [x0, x1, y0, y1]
    fl["decal_axes"] = "xy"
    fl["decal_ramp"] = list(F["ramp"])
    (x0, x1), (z0, z1), y = Wl["x"], Wl["z"], Wl["y"]
    wl = plane("shadow_wall", [(x0, y, z0), (x1, y, z0), (x1, y, z1), (x0, y, z1)], m["shadow"])
    wl["decal_rect"] = [x0, x1, z0, z1]
    wl["decal_axes"] = "xz"
    wl["decal_ramp"] = list(Wl["ramp"])
    for ob, grp in ((fl, 0.5), (wl, 0.75)):
        C.set_origin(ob, tuple(sum((ob.matrix_world @ v.co for v in ob.data.vertices), Vector()) / 4))
        tag(ob, 0.24, room=True)
        ob["bake"] = True
        ob["shadow_decal"] = grp
        # invisible to every ray: they must not occlude or bounce light in the bake
        for a in ("visible_diffuse", "visible_glossy", "visible_transmission", "visible_volume_scatter",
                  "visible_shadow"):
            setattr(ob, a, False)
    return fl, wl


def build_room(m):
    W0, W1 = D.LEFT_X, D.LEFT_X + D.FLOOR[0]
    Y0, Y1 = D.WALL_Y - D.FLOOR[1], D.WALL_Y
    Hh = D.ROOM_H
    # big surfaces are split so the texels go where the camera looks (the far
    # parts fade into the page background anyway)
    # densest under / behind the desk (contact shadows of the feet, the desk's wall shadow)
    grid_plane("floor", (W0, -1.0, -0.75, 0.75, 1.55, W1), (Y0, -1.35, -0.55, Y1), lambda u, v: (u, v, 0.0),
               m["floor"], du=(0.14, 0.30, 0.45, 0.30, 0.14), dv=(0.14, 0.30, 0.45))
    grid_plane("wall_back", (W0, -0.95, -0.75, 0.75, 1.35, W1), (0.0, 1.1, 1.9, Hh), lambda u, v: (u, Y1, v),
               m["wall"], du=(0.16, 0.36, 0.42, 0.36, 0.20), dv=(0.42, 0.36, 0.22))
    Wn = D.WINDOW
    wy0, wy1 = Wn["y"] - Wn["w"] / 2, Wn["y"] + Wn["w"] / 2
    wz0, wz1 = Wn["sill"], Wn["sill"] + Wn["h"]
    x = W0
    # left wall: one mesh around the window opening (the hole is cell (2, 1))
    grid_plane("wall_left", (Y0, wy0 - 0.6, wy0, wy1, Y1), (0.0, wz0, wz1, Hh), lambda u, v: (x, u, v),
               m["wall"], du=(0.12, 0.20, 0.20, 0.20), dv=(0.20, 0.20, 0.18), holes={(2, 1)})
    dep = Wn["depth"]
    # reveals of the opening
    # reveals face into the opening (point order sets the normal)
    for nm, pts in (("rev_l", [(x, wy0, wz0), (x, wy0, wz1), (x - dep, wy0, wz1), (x - dep, wy0, wz0)]),
                    ("rev_r", [(x, wy1, wz0), (x - dep, wy1, wz0), (x - dep, wy1, wz1), (x, wy1, wz1)]),
                    ("rev_t", [(x, wy0, wz1), (x, wy1, wz1), (x - dep, wy1, wz1), (x - dep, wy0, wz1)])):
        S(plane(nm, list(reversed(pts)), m["wall"]), 0.12, room=True)
    # window (pass 8): a closed low-poly PVC window in the reveal - a continuous outer frame
    # on all four sides, two sashes with their own frames meeting at a full-height mullion
    # (head to sill frame), a transom bar spanning the left sash from its frame to the
    # mullion, and a sill board under the frame with a small overhang into the room. Every
    # member overlaps its neighbours (closed joints). room=0.5: the edge fade is halved on
    # the window so the frame keeps reading against the wall when seen up close.
    fx = x - dep * 0.45
    ft, fd = 0.06, 0.07                                  # outer frame: face width, depth (along x)
    st, sd, sx_ = 0.045, 0.06, 0.008                     # sash frame: width, depth, offset into the room
    ym = Wn["y"] + 0.05                                  # mullion centre
    mw = 0.07
    parts = []

    def bx(nm, xr, yr, zr, bevel=0):
        (x0, x1), (y0, y1), (z0, z1) = xr, yr, zr
        parts.append(C.box(nm, (x1 - x0, y1 - y0, z1 - z0), ((x0 + x1) / 2, (y0 + y1) / 2, (z0 + z1) / 2),
                           bevel=bevel, mat_=m["pvc"]))

    fxr = (fx - fd / 2, fx + fd / 2)
    bx("wf_b", fxr, (wy0, wy1), (wz0, wz0 + ft))
    bx("wf_t", fxr, (wy0, wy1), (wz1 - ft, wz1))
    bx("wf_l", fxr, (wy0, wy0 + ft), (wz0, wz1))
    bx("wf_r", fxr, (wy1 - ft, wy1), (wz0, wz1))
    bx("wf_m", (fx - fd / 2, fx + fd / 2 + 0.004), (ym - mw / 2, ym + mw / 2), (wz0, wz1))
    sxr = (fx - sd / 2 + sx_, fx + sd / 2 + sx_)
    za, zb = wz0 + ft - 0.004, wz1 - ft + 0.004
    for side, (ya, yb) in (("l", (wy0 + ft - 0.004, ym - mw / 2 + 0.004)), ("r", (ym + mw / 2 - 0.004, wy1 - ft + 0.004))):
        bx(f"ws{side}_b", sxr, (ya, yb), (za, za + st))
        bx(f"ws{side}_t", sxr, (ya, yb), (zb - st, zb))
        bx(f"ws{side}_l", sxr, (ya, ya + st), (za, zb))
        bx(f"ws{side}_r", sxr, (yb - st, yb), (za, zb))
    bx("ws_bar", (sxr[0] + 0.006, sxr[1] - 0.006), (wy0 + ft - 0.004, ym - mw / 2 + 0.004),
       (wz0 + 0.42 - 0.02, wz0 + 0.42 + 0.02))
    # sill board: under the frame (top flush with the frame bottom), 4 cm overhang into the room
    parts.append(C.box("sill", (x + 0.04 - (fx - fd / 2), Wn["w"] + 0.10, 0.028),
                       ((x + 0.04 + fx - fd / 2) / 2, Wn["y"], wz0 - 0.014), bevel=0.003, mat_=m["pvc"]))
    for i in range(23):
        parts.append(C.box("blind",(.046,Wn["w"]-.072,.003),
                           (x-.023,Wn["y"],wz1-.074-i*.045),rot=(0,22,0),
                           bevel=.0008,mat_=m["white"]))
    for y in (wy0+.12,wy1-.12):
        parts.append(C.cyl("ladder_cord",.002,1.052,(x-.003,y,wz0+.61),segs=8,mat_=m["white"]))
    for p in parts:
        S(p,.48,room=.25)
    sky = plane("window_sky", [(fx - 0.04, wy0, wz0), (fx - 0.04, wy1, wz0), (fx - 0.04, wy1, wz1),
                               (fx - 0.04, wy0, wz1)], m["sky"], uvs=[(0, 1), (1, 1), (1, 0), (0, 0)])
    sky.visible_shadow = False
    C.set_origin(sky, (fx - 0.04, Wn["y"], (wz0 + wz1) / 2))
    # radiator under the window
    rx = x + 0.055
    for i in range(10):
        yy = Wn["y"]-.36+i*.08
        for dx in (-.018,.018):
            S(shell("radiator",(.039,.066,.50),(rx+dx,yy,.40),m["white"],.014,.009,1),
              .34,room=.65)
    for zz in (0.18, 0.62):
        S(C.cyl(f"radp{zz}", 0.012, 0.76, (rx, Wn["y"], zz), rot=(90, 0, 0), segs=10, mat_=m["white"]), 0.25,
          room=True)
    # skirting
    S(C.box("skirt_b", (D.FLOOR[0], 0.016, 0.07), ((W0 + W1) / 2, Y1 - 0.008, 0.035), bevel=0.003,
            mat_=m["skirting"]), 0.3, room=True)
    S(C.box("skirt_l", (0.016, D.FLOOR[1], 0.07), (W0 + 0.008, (Y0 + Y1) / 2, 0.035), bevel=0.003,
            mat_=m["skirting"]), 0.3, room=True)
    # wall socket under the desk's left end, black conduit up the wall on the right
    S(C.box("socket", (0.08, 0.009, 0.08), (D.SOCKET["x"], Y1 - 0.0045, D.SOCKET["z"]), bevel=0.004, segs=2,
            mat_=m["white"]), 0.4, room=True)
    for dx in (-0.01, 0.01):
        S(C.cyl(f"sock_h{dx}", 0.0022, 0.004, (D.SOCKET["x"] + dx, Y1 - 0.0095, D.SOCKET["z"]), rot=(90, 0, 0),
                segs=8, mat_=m["socket_hole"]), 0.1, room=True)
    sleeve = [(D.CONDUIT_X+.024*math.sin(z*3),Y1-.023,z) for z in (0,.35,.6,.9,1.3,1.8,2.3,Hh)]
    S(C.sweep("conduit",C.catmull(sleeve,4),rounded_rect(.025,.025,.012,2),m["cable"]),.33,room=True)
    for zz in (0.5, 1.2, 1.9):
        S(C.box(f"clip{zz}", (0.034, 0.03, 0.016), (D.CONDUIT_X+.024*math.sin(zz*3), Y1 - 0.016, zz), bevel=0.003,
                mat_=m["plastic"]), 0.2, room=True)
    return sky


# ------------------------------------------------------------------ lights + cameras

def build_rigs():
    day = C.coll("rig_day")
    night = C.coll("rig_night")
    # day: sun through the window, sky, soft fill from the front-right
    sun = bpy.data.lights.new("sun", "SUN")
    sun.energy = 3.1
    sun.angle = math.radians(9)
    sun.color = C.kelvin(5600)
    so = bpy.data.objects.new("sun", sun)
    day.objects.link(so)
    d = Vector((0.88, 0.24, -0.46)).normalized()
    so.rotation_euler = Vector((0, 0, -1)).rotation_difference(d).to_euler()
    fill = bpy.data.lights.new("fill_day", "AREA")
    fill.shape = "RECTANGLE"
    fill.size, fill.size_y = 2.2, 1.4
    fill.energy = 58.0
    fill.color = C.kelvin(6200)
    fo = bpy.data.objects.new("fill_day", fill)
    day.objects.link(fo)
    fo.location = (1.1, -1.9, 2.1)
    fo.rotation_euler = (Vector((0.05, 0.0, 0.85)) - fo.location).to_track_quat("-Z", "Y").to_euler()
    wd = bpy.data.worlds.new("world_day")
    _world(wd, "#e0ebfa", .46)
    # Daylight scattered through the slats, just inside the left reveal.
    key = bpy.data.lights.new("window_key", "AREA")
    key.shape = "RECTANGLE"
    key.size, key.size_y = .63, .74
    key.energy = 18
    key.color = C.kelvin(5900)
    window = bpy.data.objects.new("window_key", key)
    day.objects.link(window)
    window.location = (D.LEFT_X+.07, D.WINDOW["y"]-.15, 1.61)
    window.rotation_euler = (Vector((.08,-.06,.79))-window.location).to_track_quat("-Z","Y").to_euler()
    # Off-camera desk lamp, window fill and a narrow reflection along the rear edges.
    wn = bpy.data.worlds.new("world_night")
    _world(wn, "#5a6e96", 0.40)
    lamp = bpy.data.lights.new("practical", "POINT")
    lamp.energy = 2.9
    lamp.shadow_soft_size = 0.16
    lamp.color = C.kelvin(3250)
    lo = bpy.data.objects.new("practical", lamp)
    night.objects.link(lo)
    lo.location = (-.24, -.54, 1.42)
    rim = bpy.data.lights.new("transom", "AREA")
    rim.shape = "RECTANGLE"
    rim.size, rim.size_y = 1.7, .7
    rim.energy = 4.4
    rim.color = C.hex_lin("#91bfff")[:3]
    strip = bpy.data.objects.new("transom", rim)
    night.objects.link(strip)
    strip.location = (-.18, .14, 1.78)
    strip.rotation_euler = (Vector((0,-.23,.8))-strip.location).to_track_quat("-Z","Y").to_euler()
    for name,loc,watts,radius,color in [
            # Warm reflected pool under the white top, away from the blue window.
            ("oak_return",(.06,-.14,.43),2.7,.42,"#ffbd82"),
            ("keys",(.09,-.16,.797),.075,.125,"#68edb0"),
            ("fan_light",(-.48,-.317,.868),.043,.082,"#62dcaa"),
            ("window_bounce",(-1.21,-.32,1.44),8,.41,"#c5ddff")]:
        light = bpy.data.lights.new(name,"POINT")
        light.energy = watts
        light.shadow_soft_size = radius
        light.color = C.hex_lin(color)[:3]
        bulb = bpy.data.objects.new(name,light)
        (day if name=="window_bounce" else night).objects.link(bulb)
        bulb.location = loc
    # cool street light through the window: motivated rim light for the left side
    street = bpy.data.lights.new("street", "AREA")
    street.shape = "RECTANGLE"
    street.size, street.size_y = D.WINDOW["w"] * 0.9, D.WINDOW["h"] * 0.9
    street.energy = 8.0
    street.color = C.hex_lin("#739feb")[:3]
    so2 = bpy.data.objects.new("street", street)
    night.objects.link(so2)
    so2.location = (D.LEFT_X - 0.12, D.WINDOW["y"], D.WINDOW["sill"] + D.WINDOW["h"] / 2)
    so2.rotation_euler = (Vector((0.4, -0.2, 0.75)) - so2.location).to_track_quat("-Z", "Y").to_euler()


def _world(w, hex_color, strength):
    w.use_fake_user = True
    try:
        w.use_nodes = True
    except Exception:  # noqa: BLE001
        pass
    nt = w.node_tree
    for n in list(nt.nodes):
        nt.nodes.remove(n)
    bg = nt.nodes.new("ShaderNodeBackground")
    bg.inputs["Color"].default_value = C.hex_lin(hex_color)
    bg.inputs["Strength"].default_value = strength
    out = nt.nodes.new("ShaderNodeOutputWorld")
    nt.links.new(bg.outputs["Background"], out.inputs["Surface"])


def camera(name, spec, parent=None):
    cd = bpy.data.cameras.new(name)
    cd.sensor_fit = "HORIZONTAL"
    cd.angle = math.radians(spec["hfov"])
    cd.clip_start = 0.02
    cd.clip_end = 30.0
    ob = bpy.data.objects.new(name, cd)
    C.coll("cams").objects.link(ob)
    loc = Vector(spec["loc"])
    ob.location = loc
    ob.rotation_euler = (Vector(spec["target"]) - loc).to_track_quat("-Z", "Y").to_euler()
    ob["target"] = list(spec["target"])
    ob["hfov"] = spec["hfov"]
    ob["aspect"] = spec["aspect"]
    if parent is not None:
        C.parent_keep(ob, parent)
    return ob


# ------------------------------------------------------------------ main

def main():
    a = C.args()
    out = Path(a.get("out", str(C.WORK / "desk.blend")))
    C.reset()
    m = build_materials()
    runtime = C.coll("runtime")
    bake_static = C.coll("bake_static")
    bake_rig = C.coll("bake_rig")
    helpers = C.coll("helpers")

    rig = bpy.data.objects.new("desk_rig", None)
    rig.empty_display_type = "PLAIN_AXES"
    rig.location = (0, 0, D.DESK_H)
    bake_rig.objects.link(rig)

    build_desk(m)
    led_paddle, hit_paddle, paddle_glyphs = build_paddle(m)
    scr_l, hit_l, lap_glow = build_laptop(m)
    build_laptop_stand(m)
    scr_m, hit_m, ring, glow = build_monitor(m)
    led_kbd, _kbd_M, kbd_glow, kbd_accent = build_keyboard(m)
    build_pad(m)
    build_mouse(m)
    build_gamepad(m)
    blades, fan_ring, fan_disp = build_fan(m)
    cat_face = a.get("cat-face", a.get("cat_face", D.CAT.get("face", "sleep")))
    cat_body, cat_head, cat_tail, head_fwd, features = build_cat(m, face=cat_face)
    leds_srv = build_server(m)
    build_headphones(m)
    build_slides(m)
    build_chair(m)
    build_wiring(m)
    sky = build_room(m)
    shadow_floor, shadow_wall = build_shadow_decals(m)

    # Preserve each part's crease angle before joining the baked groups.
    for ob in PARTS_STATIC + PARTS_RIG:
        smooth(ob, ob.get("smooth_angle", 38.0))
        if ob.name in {"desk_top", "stand_neck", "stand_bracket"}:
            weighted_normals(ob)

    # merge the baked groups
    static = C.join(PARTS_STATIC, "static")
    C.set_origin(static, (0, 0, 0))
    C.link(static, bake_static)
    desk_baked = C.join(PARTS_RIG, "desk_baked")
    C.set_origin(desk_baked, (0, 0, D.DESK_H))
    C.link(desk_baked, bake_rig)
    C.parent_keep(desk_baked, rig)
    # the runtime-tinted baked parts (R86): own nodes under the rig, same atlas
    for ob in (kbd_accent, paddle_glyphs):
        C.set_origin(ob, (0, 0, D.DESK_H))
        C.link(ob, bake_rig)
        C.parent_keep(ob, rig)

    for ob in [scr_l, scr_m, hit_l, hit_m, ring, glow, led_paddle, led_kbd, blades, cat_body,
               fan_ring, fan_disp, kbd_glow, lap_glow] + hit_paddle:
        C.link(ob, runtime)
        C.parent_keep(ob, rig)
    for ob in (cat_head, cat_tail):
        C.link(ob, runtime)
        C.parent_keep(ob, cat_body)
    for ob in features:
        C.link(ob, runtime)
        C.parent_keep(ob, cat_head)
        ob["bake"] = True
    for ob in [sky, shadow_floor] + leds_srv:
        C.link(ob, runtime)
    C.link(shadow_wall, runtime)
    C.parent_keep(shadow_wall, rig)
    ref = bpy.data.objects.get("laptop_ref")
    if ref:
        C.link(ref, helpers)

    # bake membership + runtime-only flags
    for ob in (static, desk_baked, kbd_accent, paddle_glyphs, blades, cat_body, cat_head, cat_tail):
        ob["bake"] = True
    # not in the bake (no occlusion, no light): runtime-only emissive overlays
    for ob in [sky, glow, hit_l, hit_m, fan_ring, fan_disp, kbd_glow, lap_glow] + hit_paddle:
        ob.hide_render = True
    for ob in (fan_ring, fan_disp, kbd_glow, lap_glow):
        ob["runtime_overlay"] = True
    for ob in [hit_l, hit_m] + hit_paddle:
        ob.display_type = "WIRE"
        ob["hit"] = True
    blades["pivot_at"] = "hub"
    blades["spin_axis_gltf_local"] = "Z"
    cat_head["pivot_at"] = "neck"
    cat_tail["pivot_at"] = "tail_base"
    rig["pivot_at"] = "desk_top"
    cat_head["forward"] = list(head_fwd)

    for ob in (kbd_accent, paddle_glyphs, blades, ring, scr_m):
        smooth(ob)
    build_rigs()
    camera("cam_desk", D.CAM_DESK, parent=rig)
    if "debugcams" in a:
        dbg = C.coll("helpers")
        cx, cy, cz = D.FAN["x"], D.FAN["y"], D.DESK_H + D.FAN["center_h"] + D.FAN["r"] + 0.075
        for nm, spec in (("dbg_cat", dict(loc=(cx + 0.12, cy - 0.55, cz + 0.08), target=(cx, cy, cz), hfov=30, aspect=1.6)),
                         ("dbg_cat3q", dict(loc=(cx + 0.42, cy - 0.40, cz + 0.10), target=(cx, cy, cz), hfov=30, aspect=1.6)),
                         ("dbg_catside", dict(loc=(cx + 0.58, cy + 0.02, cz + 0.02), target=(cx, cy, cz), hfov=30, aspect=1.6)),
                         ("dbg_lapkbd", dict(loc=tuple(laptop_matrix() @ Vector((0, 0.035, 0.50))),
                                             target=tuple(laptop_matrix() @ Vector((0, 0.035, 0.025))), hfov=42, aspect=1.6)),
                         ("dbg_top", dict(loc=(0.0, -0.02, 9.0), target=(0.0, 0.0, 0.74), hfov=11.5, aspect=1.6)),
                         ("dbg_low", dict(loc=(-0.30, -0.85, 0.90), target=(-0.20, 0.10, 0.92), hfov=62, aspect=1.6)),
                         ("dbg_kbd", dict(loc=(0.45, -0.75, 1.05), target=(0.25, -0.05, 0.76), hfov=45, aspect=1.6)),
                         ("dbg_back", dict(loc=(0.78, 0.33, 1.2), target=(0.2, 0.26, 1.0), hfov=60, aspect=1.6)),
                         ("dbg_gp", dict(loc=(0.04, -0.28, 1.02), target=(-0.005, 0.07, 0.765), hfov=34, aspect=1.6)),
                         ("dbg_fan", dict(loc=(-0.34, -0.70, 0.98), target=(-0.52, -0.235, 0.88), hfov=30, aspect=1.6)),
                         ("dbg_paddle", dict(loc=(0.40, -0.72, 0.80), target=(0.42, -0.30, 0.70), hfov=14, aspect=1.6))):
            c = camera(nm, spec)
            C.link(c, dbg)
    camera("cam_wide", D.CAM_WIDE)
    sc = bpy.context.scene
    sc.camera = bpy.data.objects["cam_desk"]
    C.apply_rig("night")

    tris = sum(sum(len(p.vertices) - 2 for p in o.data.polygons) for o in bpy.data.objects
               if o.type == "MESH" and not o.get("hit"))
    print(f"[build] objects={len(bpy.data.objects)} tris={tris}")
    out.parent.mkdir(parents=True, exist_ok=True)
    bpy.ops.wm.save_as_mainfile(filepath=str(out), compress=False)
    print("[build] saved", out)

    if "preview" in a:
        preview(a.get("preview_samples", "48"), a.get("cams", "cam_desk,cam_wide").split(","),
                a.get("rigs", "night,day").split(","))


def smooth(ob, angle=38.0):
    ob["smooth_angle"] = angle
    me = ob.data
    me.shade_smooth()
    try:
        me.set_sharp_from_angle(angle=math.radians(angle))
    except AttributeError:  # older API
        pass


def weighted_normals(ob):
    """Keep broad hero planes flat without changing their hard crease flags."""
    bpy.ops.object.select_all(action="DESELECT")
    ob.select_set(True)
    bpy.context.view_layer.objects.active = ob
    mod = ob.modifiers.new("broad_plane_normals", "WEIGHTED_NORMAL")
    mod.mode = "FACE_AREA"
    # Metre-scale stand bevels need a tighter area threshold than Blender's default.
    mod.weight = 100
    mod.thresh = 0.0001
    mod.keep_sharp = True
    bpy.ops.object.modifier_apply(modifier=mod.name)


def preview(samples, cams=("cam_desk", "cam_wide"), rigs=("night", "day")):
    sc = bpy.context.scene
    dev = C.setup_gpu(sc)
    C.render_settings(int(samples), 1200, 750, denoise=True)
    sc.render.film_transparent = False
    for ob in bpy.data.objects:
        if ob.get("runtime_overlay"):
            ob.hide_render = False
        if ob.get("shadow_decal"):
            ob.hide_render = True       # the preview keeps the full-scene shadows
    for rig_name in rigs:
        C.apply_rig(rig_name)
        sc.view_settings.exposure = .58 if rig_name == "day" else 1.2
        for cam in cams:
            sc.camera = bpy.data.objects[cam]
            sc.render.filepath = str(C.WORK / f"preview-{cam}-{rig_name}.png")
            bpy.ops.render.render(write_still=True)
            print("[preview]", dev, sc.render.filepath)


if __name__ == "__main__":
    main()
