"""Extract a neutral (engine-independent) scene contract from the production Blender scene.

Run inside Blender after `scene/build.py` has produced desk.blend:

  WORK="${WORK:-$(mktemp -d)}"
  ALXNKO_SCENE_WORK="$WORK/blend" BLENDER_SYSTEM_PYTHON="${BLENDER_SYSTEM_PYTHON:?set to system Python prefix}" \
    blender -b --factory-startup -P scene/build.py -- --out "$WORK/blend/desk.blend"
  BLENDER_SYSTEM_PYTHON="${BLENDER_SYSTEM_PYTHON:?}" blender -b --factory-startup \
    -P scripts/experiments/lightbaker-pipeline/export-neutral.py -- \
    --in "$WORK/blend/desk.blend" --out "$WORK/neutral.json"

The JSON keeps production geometry (world-space triangles in glTF Y-up coordinates), per-face
material / room / group / uvw metadata, existing UV0 where present, material albedo, and both
day/night rigs (sun, world, area/point lights, emission values resolved through common.apply_rig)
plus the bake pass settings from scene/bake.py. It does not modify the .blend or public assets.
"""
from __future__ import annotations

import hashlib
import json
import math
import sys
from pathlib import Path

sys.dont_write_bytecode = True

import bpy  # noqa: E402
from mathutils import Vector  # noqa: E402

HERE = Path(__file__).resolve()
ROOT = HERE.parents[3]
SCENE_DIR = ROOT / "scene"
sys.path.insert(0, str(SCENE_DIR))

import common as C  # noqa: E402
import bake as B  # noqa: E402

A = C.args()
BAKED = ["static", "desk_baked", "kbd_accent", "paddle_glyphs", "fan_blades", "cat_body", "cat_head", "cat_tail"]
MOVING = {"fan_blades", "cat_head", "cat_tail"}
NOISE_COLOR = "#808080"


def lin_hex(h: str) -> list[float]:
    return [round(float(v), 6) for v in C.hex_lin(h)[:3]]


def g(v) -> list[float]:
    """Blender Z-up vector -> canonical glTF Y-up (same rotation as scene/common.to_gltf)."""
    return [float(v[0]), float(v[2]), float(-v[1])]


def material_entry(m) -> dict:
    # Parse the active output shader explicitly: emission-only materials have no diffuse albedo.
    base = None
    emitted = None
    shader_type = None
    base_hex = str(m["base_hex"]) if m.get("base_hex") else None
    nt = m.node_tree if m.use_nodes and m.node_tree else None
    src = None
    if nt is not None:
        out = next((n for n in nt.nodes if n.type == "OUTPUT_MATERIAL" and n.is_active_output), None)
        if out is not None and out.inputs["Surface"].links:
            src = out.inputs["Surface"].links[0].from_node
    if src is not None and src.type == "EMISSION":
        shader_type = "emission"
        c = [float(v) for v in src.inputs["Color"].default_value[:3]]
        s = float(src.inputs["Strength"].default_value)
        emitted = [round(v * s, 6) for v in c]
        base = [0.0, 0.0, 0.0]
        base_hex = None
    elif src is not None and src.type == "BSDF_PRINCIPLED":
        shader_type = "principled"
        bsdf = src
        link = bsdf.inputs["Base Color"].links
        if base_hex:
            base = lin_hex(base_hex)
        elif link:
            base = [float(v) for v in link[0].from_socket.default_value[:3]] if hasattr(link[0].from_socket, "default_value") else None
        else:
            base = [float(v) for v in bsdf.inputs["Base Color"].default_value[:3]]
        em_col = bsdf.inputs.get("Emission Color")
        em_str = bsdf.inputs.get("Emission Strength")
        if em_col is not None and em_str is not None:
            c = [float(v) for v in em_col.default_value[:3]]
            s = float(em_str.default_value)
            if s > 0 and max(c) > 0:
                emitted = [round(v * s, 6) for v in c]
    elif base_hex:
        shader_type = "principled"
        base = lin_hex(base_hex)
    if base is None:
        base = lin_hex(NOISE_COLOR)
    return {
        "name": m.name,
        "shaderType": shader_type or "fallback",
        "albedo": [round(v, 6) for v in base],
        "baseHex": base_hex,
        "emission": emitted or [0.0, 0.0, 0.0],
    }


def resolve_rig(rig: str) -> dict:
    C.apply_rig(rig)
    bpy.context.view_layer.update()
    sc = bpy.context.scene
    w = sc.world
    bg = next(n for n in w.node_tree.nodes if n.type == "BACKGROUND")
    wcol = [float(v) for v in bg.inputs["Color"].default_value[:3]]
    wstr = float(bg.inputs["Strength"].default_value)
    radiance = [round(v * wstr, 6) for v in wcol]
    lights = []
    coll = bpy.data.collections.get("rig_" + rig)
    if coll is None:
        raise RuntimeError(f"missing rig collection rig_{rig}")
    for ob in coll.objects:
        if ob.type != "LIGHT":
            continue
        l = ob.data
        col = [float(v) for v in l.color[:3]]
        mat3 = ob.matrix_world.to_3x3()
        if l.type == "SUN":
            to_sun = (mat3 @ Vector((0, 0, 1))).normalized()
            lights.append({
                "name": ob.name,
                "kind": "sun",
                "direction": [round(v, 6) for v in g(to_sun)],
                "radiusDeg": round(math.degrees(float(l.angle)) / 2.0, 5),
                "irradiance": [round(v * float(l.energy), 6) for v in col],
                "color": [round(v, 6) for v in col],
                "energy": float(l.energy),
            })
        elif l.type == "AREA":
            normal = (mat3 @ Vector((0, 0, -1))).normalized()
            lights.append({
                "name": ob.name,
                "kind": "area",
                "position": [round(v, 6) for v in g(ob.matrix_world.translation)],
                "normal": [round(v, 6) for v in g(normal)],
                "width": float(l.size),
                "height": float(l.size_y),
                "energy": float(l.energy),
                "color": [round(v, 6) for v in col],
                "shape": str(l.shape),
            })
        elif l.type == "POINT":
            lights.append({
                "name": ob.name,
                "kind": "point",
                "position": [round(v, 6) for v in g(ob.matrix_world.translation)],
                "energy": float(l.energy),
                "color": [round(v, 6) for v in col],
                "radius": float(l.shadow_soft_size),
            })
    # emission values per material after apply_rig (rig-specific screen/LED strengths)
    emissions = {}
    for m in bpy.data.materials:
        if not m.use_nodes or not m.node_tree:
            continue
        emitted = None
        for n in m.node_tree.nodes:
            if n.type == "EMISSION":
                c = [float(v) for v in n.inputs["Color"].default_value[:3]]
                s = float(n.inputs["Strength"].default_value)
                emitted = [round(v * s, 6) for v in c]
                break
            if n.type == "BSDF_PRINCIPLED":
                ec = n.inputs.get("Emission Color")
                es = n.inputs.get("Emission Strength")
                if ec is not None and es is not None:
                    c = [float(v) for v in ec.default_value[:3]]
                    s = float(es.default_value)
                    if s > 0 and max(c) > 0:
                        emitted = [round(v * s, 6) for v in c]
        if emitted is not None:
            emissions[m.name] = emitted
    sunRaw = next((l for l in lights if l["kind"] == "sun"), {
        "direction": [0, 1, 0], "radiusDeg": 0.5, "irradiance": [0, 0, 0],
    })
    sun = {
        "direction": sunRaw["direction"],
        "radiusDeg": sunRaw["radiusDeg"],
        "irradiance": sunRaw["irradiance"],
    }
    return {
        "sun": sun,
        "sky": {"zenith": radiance, "horizon": radiance, "ground": radiance},
        "skyUniform": radiance,
        "lights": [l for l in lights if l["kind"] != "sun"],
        "materialEmission": emissions,
        "exposure": float(B.EXPOSURE[rig]),
    }


def main() -> None:
    inp = Path(A.get("in", str(C.WORK / "desk.blend")))
    out = Path(A.get("out", str(C.WORK / "neutral.json")))
    bpy.ops.wm.open_mainfile(filepath=str(inp))
    bpy.context.view_layer.update()
    if "unwrap" in A:
        # Regenerate the production UV0 atlas unwrap in memory (scene/bake.py::unwrap) so the
        # Cycles reference can bake into matched non-overlapping UVs without writing a .blend.
        B.unwrap(B.bake_objects())
        bpy.context.view_layer.update()

    # collect material definitions before apply_rig mutates emission strengths
    material_names = set()
    for ob in bpy.data.objects:
        if ob.type != "MESH":
            continue
        for slot in ob.material_slots:
            if slot.material:
                material_names.add(slot.material.name)
    materials = {name: material_entry(bpy.data.materials[name]) for name in sorted(material_names)}

    nodes = []
    skipped = []
    for ob in sorted(bpy.data.objects, key=lambda o: o.name):
        if ob.type != "MESH":
            continue
        if ob.hide_render or ob.get("hit") or ob.get("runtime_overlay"):
            skipped.append({"name": ob.name, "reason": "hidden/runtime-only"})
            continue
        is_decal = bool(ob.get("shadow_decal"))
        is_baked = bool(ob.get("bake"))
        if not is_baked and ob.name not in ("ring", "screen_laptop", "screen_monitor") and not any(
                str(n).startswith("led_") for n in [ob.name]):
            # keep only visible contract meshes that affect the bake or act as emitters/occluders
            if not ob.material_slots or not any(
                    s.material and (materials.get(s.material.name, {}).get("emission", [0, 0, 0]) != [0, 0, 0]
                                    or s.material.name.startswith("led"))
                    for s in ob.material_slots):
                skipped.append({"name": ob.name, "reason": "not in bake/reference contract"})
                continue
        me = ob.data
        mw = ob.matrix_world
        mat3 = mw.to_3x3()
        uv_layer = me.uv_layers.active
        attrs = {}
        for nm in ("room", "grp", "uvw", "legcol"):
            a = me.attributes.get(nm)
            attrs[nm] = a
        prims: dict[str, dict] = {}
        for poly in me.polygons:
            mat = ob.material_slots[poly.material_index].material if ob.material_slots else None
            mat_name = mat.name if mat else "default"
            p = prims.setdefault(mat_name, {
                "material": mat_name,
                "positions": [],
                "uv0": [] if uv_layer else None,
                "normals": [],
                "uvw": [],
                "room": [],
                "group": [],
                "legcol": [] if attrs.get("legcol") else None,
                "triangleCount": 0,
            })
            loops = list(poly.loop_indices)
            verts = [ob.matrix_world @ me.vertices[me.loops[li].vertex_index].co for li in loops]
            uvs = []
            if uv_layer:
                for li in loops:
                    uv = uv_layer.data[li].uv
                    uvs.append([round(float(uv[0]), 6), round(float(1.0 - uv[1]), 6)])  # glTF v
            # fan triangulation preserving per-corner UV
            for k in range(1, len(loops) - 1):
                tri_idx = (0, k, k + 1)
                for j in tri_idx:
                    p["positions"].extend(round(float(x), 6) for x in g(verts[j]))
                    if uv_layer:
                        p["uv0"].extend(uvs[j])
                if uv_layer is None:
                    p["uv0"] = None
                n = (mat3 @ poly.normal).normalized()
                p["normals"].extend(round(float(x), 5) for x in g(n))
                p["uvw"].append(round(float(attrs["uvw"].data[poly.index].value), 5) if attrs["uvw"] else 1.0)
                p["room"].append(round(float(attrs["room"].data[poly.index].value), 5) if attrs["room"] else 0.0)
                grp_attr = attrs["grp"]
                if grp_attr:
                    grp = round(float(grp_attr.data[poly.index].value), 5)
                elif is_decal:
                    grp = round(float(ob["shadow_decal"]), 5)
                elif ob.name == "fan_blades":
                    grp = 0.9
                else:
                    under_rig = False
                    par = ob
                    while par is not None:
                        if par.name == "desk_rig":
                            under_rig = True
                            break
                        par = par.parent
                    grp = 1.0 if under_rig else 0.0
                p["group"].append(grp)
                if attrs.get("legcol"):
                    p["legcol"].append(round(float(attrs["legcol"].data[poly.index].value), 5))
                p["triangleCount"] += 1
        under_rig = False
        par = ob
        while par is not None:
            if par.name == "desk_rig":
                under_rig = True
                break
            par = par.parent
        prim_list = []
        for mat_name in sorted(prims):
            p = prims[mat_name]
            if p["triangleCount"] == 0:
                continue
            # strip null uv0 before serialising
            entry = {k: v for k, v in p.items() if not (k in ("uv0", "legcol") and v is None)}
            prim_list.append(entry)
        node = {
            "name": ob.name,
            "kind": "decal" if is_decal else ("receiver" if is_baked else "aux"),
            "receiver": is_baked,
            "casts": (not is_decal) and ob.name not in MOVING,
            "underRig": under_rig,
            "movingNoCast": ob.name in MOVING,
            "parent": ob.parent.name if ob.parent else None,
            "primitives": prim_list,
            "uv0": bool(uv_layer),
        }
        if is_decal:
            axes = str(ob["decal_axes"])
            rect = [float(v) for v in ob["decal_rect"]]
            if axes == "xy":  # Blender x,y -> glTF x,z = x,-y
                axes_gltf, rect_gltf = "xz", [rect[0], rect[1], -rect[3], -rect[2]]
            elif axes == "xz":  # Blender x,z -> glTF x,y
                axes_gltf, rect_gltf = "xy", list(rect)
            else:
                axes_gltf, rect_gltf = axes, list(rect)
            node["decal"] = {
                "group": float(ob["shadow_decal"]),
                "axes": axes,
                "rect": rect,
                "axesGltf": axes_gltf,
                "rectGltf": rect_gltf,
                "ramp": [float(v) for v in ob["decal_ramp"]],
            }
        # weighted UV / fixed-island metadata (when present)
        if attrs["uvw"]:
            vals = []
            for p in prim_list:
                vals.extend(p["uvw"])
            node["uvwWeights"] = {
                "min": min(vals), "max": max(vals), "mean": round(sum(vals) / len(vals), 4), "faces": len(vals),
            }
        nodes.append(node)

    rigs = {rig: resolve_rig(rig) for rig in ("day", "night")}
    payload = {
        "version": 1,
        "source": {
            "blend": inp.name,
            "blendSha256": hashlib.sha256(inp.read_bytes()).hexdigest(),
            "extractor": "scripts/experiments/lightbaker-pipeline/export-neutral.py",
        },
        "coordinateSystem": "gltf-y-up",
        "units": "meters",
        "materials": materials,
        "nodes": nodes,
        "skipped": skipped,
        "rigs": rigs,
        "passes": {
            "exposure": {k: float(v) for k, v in B.EXPOSURE.items()},
            "bg": dict(B.BG),
            "ao": {"samples": B.AO_SAMPLES, "reach": B.AO_DIST, "strength": B.AO_K},
            "fade": {
                # FADE lives in Blender Z-up; neutral world positions are glTF Y-up.
                "center": [round(v, 6) for v in g(B.FADE["center"])],
                "axes": [float(B.FADE["axes"][0]), float(B.FADE["axes"][2]), float(B.FADE["axes"][1])],
                "coordinateSystem": "gltf-y-up",
                "f0": dict(B.FADE["f0"]), "f1": dict(B.FADE["f1"]),
            },
            "decal": {"strength": B.DECAL_STRENGTH, "ramp": B.DECAL_RAMP, "extZ": B.EXT_Z},
            "denoise": {"production": "oidnDenoise -f RTLightmap", "device": B.OIDN_DEVICE},
            "groups": dict(B.GRP),
            "moving": list(B.MOVING),
            "pos": {"offset": B.POS_OFF, "scale": B.POS_SCALE},
        },
    }
    out.parent.mkdir(parents=True, exist_ok=True)
    out.write_text(json.dumps(payload, separators=(",", ":")) + "\n")
    total_tris = sum(t["triangleCount"] for n in nodes for t in n["primitives"])
    recv = [n for n in nodes if n["receiver"]]
    print(f"[neutral] {len(nodes)} nodes ({len(recv)} receivers), {total_tris} triangles, "
          f"{len(materials)} materials -> {out} ({out.stat().st_size} B)")
    for rig in ("day", "night"):
        r = rigs[rig]
        print(f"[neutral] {rig}: sun {r['sun']['irradiance']} radius {r['sun']['radiusDeg']} deg, "
              f"sky {r['skyUniform']}, lights {[l['name'] + ':' + l['kind'] for l in r['lights']]}, "
              f"emissive materials {sorted(r['materialEmission'])}")


if __name__ == "__main__":
    main()
