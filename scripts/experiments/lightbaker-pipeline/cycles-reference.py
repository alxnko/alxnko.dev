"""Cycles reference baker driven by the same neutral scene contract as the Lightbaker adapter.

Run inside Blender (with system Python so Blender finds its stdlib):

  BLENDER_SYSTEM_PYTHON="${BLENDER_SYSTEM_PYTHON:?set to system Python prefix}" \
    blender -b --factory-startup \
    -P scripts/experiments/lightbaker-pipeline/cycles-reference.py -- \
    --job "$WORK/cycles-day.json"

It rebuilds geometry, materials, sun/world, native Cycles AREA/POINT lights, bakes the requested
passes (DIFFUSE direct+indirect, AO, COLOR, EMIT pos/flag/nrm) into a shared UV0 atlas, optionally
denoises light passes with `oidnDenoise -f RTLightmap` (the production denoiser), and writes PFM
outputs + cycles-result.json. It does not write production assets.
"""
from __future__ import annotations

import json
import math
import shutil
import subprocess
import sys
import time
from pathlib import Path

sys.dont_write_bytecode = True

import bpy  # noqa: E402
import numpy as np  # noqa: E402
from mathutils import Vector  # noqa: E402

A = {}
if "--" in sys.argv:
    argv = sys.argv[sys.argv.index("--") + 1:]
    i = 0
    while i < len(argv):
        k = argv[i].lstrip("-")
        if i + 1 < len(argv) and not argv[i + 1].startswith("--"):
            A[k] = argv[i + 1]
            i += 2
        else:
            A[k] = "1"
            i += 1

JOB_PATH = Path(A["job"])
job = json.loads(JOB_PATH.read_text())
NEUTRAL = json.loads(Path(job["neutral"]).read_text())
OUT = Path(job["outputDir"])
OUT.mkdir(parents=True, exist_ok=True)
RIG = job["rig"]
VARIANT = job.get("variant", "full")
RES = int(job.get("resolution", 512))
SAMPLES = int(job.get("samples", 64))
AO_SAMPLES = int(job.get("aoSamples", SAMPLES))
PASSES = list(job.get("passes", ["diffuse"]))
DENOISE = str(job.get("denoise", "on")).lower() in ("on", "true", "1", "yes")
DENOISER = str(job.get("denoiser", "RTLightmap"))
DEVICE_REQ = str(job.get("device", "GPU")).upper()
BOUNCES = int(job.get("bounces", 4))
POS_OFF = float(NEUTRAL["passes"]["pos"]["offset"])
POS_SCALE = float(NEUTRAL["passes"]["pos"]["scale"])
rig = NEUTRAL["rigs"][RIG]


def to_bl(v):
    return Vector((float(v[0]), -float(v[2]), float(v[1])))


def to_bl_dir(v):
    return Vector((float(v[0]), -float(v[2]), float(v[1])))


def setup_gpu(scene):
    scene.render.engine = "CYCLES"
    if DEVICE_REQ == "CPU":
        scene.cycles.device = "CPU"
        return "CPU"
    try:
        cp = bpy.context.preferences.addons["cycles"].preferences
    except KeyError:
        scene.cycles.device = "CPU"
        return "CPU"
    for kind in ("OPTIX", "CUDA"):
        try:
            cp.compute_device_type = kind
            cp.get_devices()
            devs = [d for d in cp.devices if d.type == kind]
            if devs:
                for d in cp.devices:
                    d.use = d.type == kind
                scene.cycles.device = "GPU"
                return kind
        except Exception:  # noqa: BLE001
            continue
    scene.cycles.device = "CPU"
    return "CPU"


def new_material(name, albedo, emission):
    m = bpy.data.materials.new(name)
    m.use_nodes = True
    nt = m.node_tree
    for n in list(nt.nodes):
        nt.nodes.remove(n)
    out = nt.nodes.new("ShaderNodeOutputMaterial")
    if max(emission) > 0:
        em = nt.nodes.new("ShaderNodeEmission")
        em.inputs["Color"].default_value = (emission[0], emission[1], emission[2], 1.0)
        em.inputs["Strength"].default_value = 1.0
        # Lightbaker emits from front faces only and treats back hits as opaque non-emitters
        # (gather skips back hits, shadow rays stop). Match: front emission, opaque black back.
        geo = nt.nodes.new("ShaderNodeNewGeometry")
        back = nt.nodes.new("ShaderNodeBsdfDiffuse")
        back.inputs["Color"].default_value = (0.0, 0.0, 0.0, 1.0)
        mix = nt.nodes.new("ShaderNodeMixShader")
        nt.links.new(geo.outputs["Backfacing"], mix.inputs[0])
        nt.links.new(em.outputs[0], mix.inputs[1])
        nt.links.new(back.outputs[0], mix.inputs[2])
        nt.links.new(mix.outputs[0], out.inputs["Surface"])
    else:
        bsdf = nt.nodes.new("ShaderNodeBsdfPrincipled")
        bsdf.inputs["Base Color"].default_value = (albedo[0], albedo[1], albedo[2], 1.0)
        bsdf.inputs["Roughness"].default_value = 1.0
        bsdf.inputs["Metallic"].default_value = 0.0
        for spec in ("Specular IOR Level", "Specular"):
            if spec in bsdf.inputs:
                bsdf.inputs[spec].default_value = 0.0
        nt.links.new(bsdf.outputs[0], out.inputs["Surface"])
    return m


def emit_socket(nt, kind):
    if kind == "pos":
        geo = nt.nodes.new("ShaderNodeNewGeometry")
        sep = nt.nodes.new("ShaderNodeSeparateXYZ")
        nt.links.new(geo.outputs["Position"], sep.inputs[0])
        comb = nt.nodes.new("ShaderNodeCombineXYZ")
        nt.links.new(sep.outputs["X"], comb.inputs["X"])
        nt.links.new(sep.outputs["Z"], comb.inputs["Y"])
        neg = nt.nodes.new("ShaderNodeMath")
        neg.operation = "MULTIPLY"
        neg.inputs[1].default_value = -1.0
        nt.links.new(sep.outputs["Y"], neg.inputs[0])
        nt.links.new(neg.outputs[0], comb.inputs["Z"])
        add = nt.nodes.new("ShaderNodeVectorMath")
        add.operation = "ADD"
        add.inputs[1].default_value = (POS_OFF, POS_OFF, POS_OFF)
        nt.links.new(comb.outputs[0], add.inputs[0])
        sc = nt.nodes.new("ShaderNodeVectorMath")
        sc.operation = "SCALE"
        sc.inputs["Scale"].default_value = 1.0 / POS_SCALE
        nt.links.new(add.outputs[0], sc.inputs[0])
        return sc.outputs[0]
    if kind == "flag":
        at = nt.nodes.new("ShaderNodeAttribute")
        at.attribute_type = "GEOMETRY"
        at.attribute_name = "room"
        comb = nt.nodes.new("ShaderNodeCombineXYZ")
        comb.inputs["X"].default_value = 1.0
        nt.links.new(at.outputs["Fac"], comb.inputs["Y"])
        gp = nt.nodes.new("ShaderNodeAttribute")
        gp.attribute_type = "GEOMETRY"
        gp.attribute_name = "grp"
        nt.links.new(gp.outputs["Fac"], comb.inputs["Z"])
        return comb.outputs[0]
    if kind == "nrm":
        geo = nt.nodes.new("ShaderNodeNewGeometry")
        sep = nt.nodes.new("ShaderNodeSeparateXYZ")
        nt.links.new(geo.outputs["Normal"], sep.inputs[0])
        comb = nt.nodes.new("ShaderNodeCombineXYZ")
        nt.links.new(sep.outputs["X"], comb.inputs["X"])
        nt.links.new(sep.outputs["Z"], comb.inputs["Y"])
        neg = nt.nodes.new("ShaderNodeMath")
        neg.operation = "MULTIPLY"
        neg.inputs[1].default_value = -1.0
        nt.links.new(sep.outputs["Y"], neg.inputs[0])
        nt.links.new(neg.outputs[0], comb.inputs["Z"])
        mul = nt.nodes.new("ShaderNodeVectorMath")
        mul.operation = "MULTIPLY_ADD"
        mul.inputs[1].default_value = (0.5, 0.5, 0.5)
        mul.inputs[2].default_value = (0.5, 0.5, 0.5)
        nt.links.new(comb.outputs[0], mul.inputs[0])
        return mul.outputs[0]
    raise ValueError(kind)


def make_emit_material(kind):
    m = bpy.data.materials.new("__emit_" + kind)
    m.use_nodes = True
    nt = m.node_tree
    for n in list(nt.nodes):
        nt.nodes.remove(n)
    out = nt.nodes.new("ShaderNodeOutputMaterial")
    em = nt.nodes.new("ShaderNodeEmission")
    em.inputs["Strength"].default_value = 1.0
    nt.links.new(emit_socket(nt, kind), em.inputs["Color"])
    nt.links.new(em.outputs[0], out.inputs["Surface"])
    return m


def write_pfm(path, rgb):
    h, w, _ = rgb.shape
    with open(path, "wb") as f:
        f.write(f"PF\n{w} {h}\n-1.0\n".encode())
        f.write(np.ascontiguousarray(rgb, dtype="<f4").tobytes())


def read_pfm(path):
    with open(path, "rb") as f:
        assert f.readline().strip() == b"PF"
        w, h = map(int, f.readline().split())
        scale = float(f.readline())
        data = np.frombuffer(f.read(), dtype="<f4" if scale < 0 else ">f4")
    return data.reshape(h, w, 3).copy()


def read_pixels(img):
    a = np.empty(RES * RES * 4, dtype=np.float32)
    img.pixels.foreach_get(a)
    return a.reshape(RES, RES, 4)[:, :, :3].copy()


# ------------------------------------------------------------------ build scene
bpy.ops.wm.read_factory_settings(use_empty=True)
sc = bpy.context.scene
device = setup_gpu(sc)
sc.cycles.samples = SAMPLES
sc.cycles.seed = 7
sc.cycles.use_animated_seed = False
sc.cycles.use_denoising = False
sc.cycles.max_bounces = max(0, BOUNCES)
sc.cycles.diffuse_bounces = max(0, BOUNCES)
sc.cycles.glossy_bounces = 0
sc.cycles.transmission_bounces = 0
sc.render.engine = "CYCLES"

# world
sky = rig["skyUniform"]
sky_max = max(sky) if max(sky) > 0 else 0.0
world = bpy.data.worlds.new("neutral_world")
world.use_nodes = True
bg = world.node_tree.nodes["Background"]
if sky_max > 0:
    bg.inputs["Color"].default_value = (sky[0] / sky_max, sky[1] / sky_max, sky[2] / sky_max, 1.0)
    bg.inputs["Strength"].default_value = sky_max
else:
    bg.inputs["Color"].default_value = (0, 0, 0, 1)
    bg.inputs["Strength"].default_value = 0.0
world.light_settings.distance = float(job.get("ao", {}).get("reach", 0.1))
sc.world = world

# lights (native Cycles semantics: sun, area, point)
sun = rig["sun"]
sun_max = max(sun["irradiance"])
if sun_max > 0:
    ld = bpy.data.lights.new("sun", "SUN")
    ld.energy = sun_max
    ld.color = [sun["irradiance"][0] / sun_max, sun["irradiance"][1] / sun_max, sun["irradiance"][2] / sun_max]
    ld.angle = math.radians(2.0 * float(sun["radiusDeg"]))
    lo = bpy.data.objects.new("sun", ld)
    sc.collection.objects.link(lo)
    to_sun = to_bl_dir(sun["direction"]).normalized()
    lo.rotation_euler = to_sun.to_track_quat("Z", "Y").to_euler()
for l in rig.get("lights", []):
    if l["kind"] == "area":
        ld = bpy.data.lights.new(l["name"], "AREA")
        ld.shape = "RECTANGLE"
        ld.size = float(l["width"])
        ld.size_y = float(l["height"])
        ld.energy = float(l["energy"])
        ld.color = [float(c) for c in l["color"]]
        lo = bpy.data.objects.new(l["name"], ld)
        sc.collection.objects.link(lo)
        lo.location = to_bl(l["position"])
        lo.rotation_euler = to_bl_dir(l["normal"]).normalized().to_track_quat("-Z", "Y").to_euler()
    elif l["kind"] == "point":
        ld = bpy.data.lights.new(l["name"], "POINT")
        ld.energy = float(l["energy"])
        ld.color = [float(c) for c in l["color"]]
        ld.shadow_soft_size = float(l.get("radius", 0.25))
        lo = bpy.data.objects.new(l["name"], ld)
        sc.collection.objects.link(lo)
        lo.location = to_bl(l["position"])

# materials: one Blender material per (material name, albedo, emission, receives)
mat_cache = {}
mat_albedo = job["materialAlbedo"]
mat_emission = job["materialEmission"]
receiver_objs = []
all_objs = []
receiver_target_names = []
for node in NEUTRAL["nodes"]:
    is_decal = node["kind"] == "decal" or "decal" in node
    # hide_rig_from_rays hides every non-screen rig object from rays; decals already do not cast.
    hidden_from_rays = VARIANT != "full" and node["underRig"] and not node["name"].startswith("screen_")
    # bake.py passes["room"/"wall"] = room_objs + decals (static receivers plus shadow_floor/shadow_wall).
    # shadow_wall is parented under desk_rig, so decal targets must stay bake targets in room/wall.
    is_receiver_target = node["receiver"] and (VARIANT == "full" or not node["underRig"] or is_decal)
    if is_receiver_target:
        receiver_target_names.append(node["name"])
    verts = []
    faces = []
    face_mat_names = []
    face_room = []
    face_grp = []
    uvs = []
    nodes_objs = []
    for prim in node["primitives"]:
        mat_name = prim["material"]
        base_albedo = mat_albedo.get(mat_name, [0.5, 0.5, 0.5])
        emission = [0.0, 0.0, 0.0] if node["receiver"] or hidden_from_rays else mat_emission.get(mat_name, [0.0, 0.0, 0.0])
        key = (mat_name, tuple(base_albedo), tuple(emission), node["receiver"])
        if key not in mat_cache:
            mat_cache[key] = new_material(f"{mat_name}_{len(mat_cache)}", base_albedo, emission)
        # non-indexed triangles
        pos = prim["positions"]
        n_tris = prim["triangleCount"]
        legcol = prim.get("legcol") if VARIANT == "wall" else None
        for t in range(n_tris):
            if legcol and legcol[t] > 0.5:
                continue
            base = t * 9
            v0 = to_bl(pos[base:base + 3])
            v1 = to_bl(pos[base + 3:base + 6])
            v2 = to_bl(pos[base + 6:base + 9])
            vi = len(verts)
            verts.extend([tuple(v0), tuple(v1), tuple(v2)])
            faces.append((vi, vi + 1, vi + 2))
            face_mat_names.append(key)
            face_room.append(prim["room"][t])
            face_grp.append(prim["group"][t])
            if "uv0" in prim and prim["uv0"] is not None:
                # neutral stores glTF UV (v down); Blender loops use v up
                u0 = prim["uv0"][t * 6:t * 6 + 2]
                u1 = prim["uv0"][t * 6 + 2:t * 6 + 4]
                u2 = prim["uv0"][t * 6 + 4:t * 6 + 6]
                uvs.append((u0[0], 1.0 - u0[1]))
                uvs.append((u1[0], 1.0 - u1[1]))
                uvs.append((u2[0], 1.0 - u2[1]))
            else:
                uvs.extend([(0.0, 0.0)] * 3)
    me = bpy.data.meshes.new(node["name"])
    me.from_pydata(verts, [], faces)
    me.update()
    # material slots + face indices
    slot_index = {}
    for key in face_mat_names:
        if key not in slot_index:
            slot_index[key] = len(me.materials)
            me.materials.append(mat_cache[key])
    for p in me.polygons:
        p.material_index = slot_index[face_mat_names[p.index]]
        p.use_smooth = False
    uv_layer = me.uv_layers.new(name="UVMap")
    for loop in me.loops:
        vi = loop.vertex_index
        uv_layer.data[loop.index].uv = uvs[vi]
    # face attributes for EMIT flag pass
    for nm, vals in (("room", face_room), ("grp", face_grp)):
        a = me.attributes.get(nm) or me.attributes.new(nm, "FLOAT", "FACE")
        a.data.foreach_set("value", vals)
    ob = bpy.data.objects.new(node["name"], me)
    sc.collection.objects.link(ob)
    if hidden_from_rays or (not node.get("casts", True)) or node.get("movingNoCast"):
        # Shadow decals, moving no-cast parts and room-hidden rig objects stop affecting rays,
        # while receiver targets (including shadow_wall) still bake themselves.
        for attr in ("visible_diffuse", "visible_glossy", "visible_transmission", "visible_volume_scatter", "visible_shadow"):
            try:
                setattr(ob, attr, False)
            except Exception:  # noqa: BLE001
                pass
    if hidden_from_rays and not is_receiver_target:
        ob.hide_render = True
    all_objs.append(ob)
    if is_receiver_target:
        receiver_objs.append((ob, node))

if not receiver_objs:
    raise RuntimeError("no receiver objects for this job")

# shared float bake target
img = bpy.data.images.new("bake_target", RES, RES, alpha=False, float_buffer=True)
bake_node = None


def point_materials():
    global bake_node
    for m in {s.material for ob, _ in receiver_objs for s in ob.material_slots if s.material}:
        nt = m.node_tree
        n = nt.nodes.get("__bake")
        if n is None:
            n = nt.nodes.new("ShaderNodeTexImage")
            n.name = "__bake"
        n.image = img
        nt.nodes.active = n


point_materials()


def clear_image():
    arr = np.zeros(RES * RES * 4, dtype=np.float32)
    arr[3::4] = 1.0
    img.pixels.foreach_set(arr)


def bake_into(kind, pass_filter, margin=0):
    """Bake every receiver object sequentially into the shared image (production run_bake style)."""
    ctx = bpy.context
    clear_image()
    t0 = time.perf_counter()
    for i, (ob, _node) in enumerate(receiver_objs):
        for o in ctx.view_layer.objects:
            try:
                o.select_set(False)
            except Exception:  # noqa: BLE001
                pass
        ob.select_set(True)
        ctx.view_layer.objects.active = ob
        bpy.ops.object.bake(type=kind, pass_filter=pass_filter, margin=margin, margin_type="EXTEND",
                            use_clear=i == 0, target="IMAGE_TEXTURES")
    return time.perf_counter() - t0


def save_pfm(path, rgb):
    write_pfm(path, rgb)


def denoise_file(raw_path, out_path, timing):
    t0 = time.perf_counter()
    dev = "cuda"
    last_err = ""
    for attempt in (dev, "cpu"):
        cmd = ["oidnDenoise", "-d", attempt, "-f", DENOISER, "--hdr", str(raw_path), "-o", str(out_path)]
        proc = subprocess.run(cmd, capture_output=True)
        if proc.returncode == 0:
            timing.append({"oidn": attempt, "seconds": round(time.perf_counter() - t0, 3)})
            return attempt
        last_err = proc.stderr.decode(errors="replace")[-400:]
    raise RuntimeError(f"oidnDenoise failed: {last_err}")


results = {"passes": {}, "device": device, "samples": SAMPLES, "aoSamples": AO_SAMPLES, "bounces": BOUNCES,
           "resolution": RES, "denoise": DENOISE, "denoiser": DENOISER, "variant": VARIANT,
           "rig": RIG, "job": str(JOB_PATH), "receiverTargets": receiver_target_names}
times = []

for token in PASSES:
    if token in ("diffuse", "direct", "indirect"):
        sc.cycles.samples = SAMPLES
        pass_filter = {"diffuse": {"DIRECT", "INDIRECT"}, "direct": {"DIRECT"}, "indirect": {"INDIRECT"}}[token]
        secs = bake_into("DIFFUSE", pass_filter)
        raw = read_pixels(img)
        raw_path = OUT / f"cycles-{RIG}-{VARIANT}-{token}-raw.pfm"
        save_pfm(raw_path, raw)
        final_path = OUT / f"cycles-{RIG}-{VARIANT}-{token}.pfm"
        dt = []
        if DENOISE:
            used = denoise_file(raw_path, final_path, dt)
            results["passes"][token] = {"file": str(final_path), "raw": str(raw_path), "seconds": round(secs, 4), "denoise": used, "denoiseTimes": dt}
        else:
            shutil.copyfile(raw_path, final_path)
            results["passes"][token] = {"file": str(final_path), "raw": str(raw_path), "seconds": round(secs, 4), "denoise": "off"}
        times.append(secs)
    elif token == "ao":
        sc.cycles.samples = AO_SAMPLES
        world.light_settings.distance = float(job.get("ao", {}).get("reach", 0.1))
        secs = bake_into("AO", set())
        raw = read_pixels(img)
        path = OUT / f"cycles-{RIG}-{VARIANT}-ao.pfm"
        save_pfm(path, raw)
        results["passes"][token] = {"file": str(path), "seconds": round(secs, 4), "samples": AO_SAMPLES}
        times.append(secs)
    elif token == "color":
        sc.cycles.samples = SAMPLES
        secs = bake_into("DIFFUSE", {"COLOR"})
        raw = read_pixels(img)
        path = OUT / f"cycles-{RIG}-{VARIANT}-color.pfm"
        save_pfm(path, raw)
        results["passes"][token] = {"file": str(path), "seconds": round(secs, 4), "samples": SAMPLES}
        times.append(secs)
    elif token in ("pos", "flag", "nrm"):
        sc.cycles.samples = SAMPLES
        em_mat = make_emit_material(token)
        saved = {}
        for ob, _ in receiver_objs:
            saved[ob.name] = [s.material for s in ob.material_slots]
            for s in ob.material_slots:
                s.material = em_mat
        point_materials()
        secs = bake_into("EMIT", set(), margin=8 if token in ("pos", "nrm") else 0)
        raw = read_pixels(img)
        path = OUT / f"cycles-{RIG}-{VARIANT}-{token}.pfm"
        save_pfm(path, raw)
        results["passes"][token] = {"file": str(path), "seconds": round(secs, 4), "samples": SAMPLES}
        times.append(secs)
        for ob, _ in receiver_objs:
            for s, m in zip(ob.material_slots, saved[ob.name]):
                s.material = m
        point_materials()
    else:
        raise ValueError(f"unknown pass token {token}")

results["seconds"] = {"total": round(sum(times), 4), "bake": round(sum(times), 4)}
result_name = f"cycles-result-{RIG}-{VARIANT}.json"
(OUT / result_name).write_text(json.dumps(results, indent=2) + "\n")
print(f"[cycles] {RIG}/{VARIANT} device={device} res={RES} samples={SAMPLES} passes={PASSES} "
      f"bake={sum(times):.2f}s -> {OUT}")
print(f"[cycles] result: {OUT / result_name}")
