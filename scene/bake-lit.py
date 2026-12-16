"""Experiment: bake runtime-PBR albedo + ORM maps from the unwrapped desk.

Reuses scene/bake.py's unwrap result (desk_uv.blend) and bake helpers. Unlike the
shipped pipeline, this bakes no lighting: albedo is display-encoded colour and
ORM stores roughness in G (metallic is 0 everywhere, AO is left neutral).

blender -b --factory-startup --python-use-system-env -P scene/bake-lit.py -- \
  --in $WORK/desk_uv.blend --out $WORK [--size 2048]
"""
from __future__ import annotations

import sys
from pathlib import Path

sys.dont_write_bytecode = True
sys.path.insert(0, str(Path(__file__).resolve().parent))

import bpy  # noqa: E402
import numpy as np  # noqa: E402

import common as C  # noqa: E402
import bake as B  # noqa: E402

A = C.args()
SIZE = int(A.get("size", "2048"))
OUT = Path(A.get("out", str(C.WORK)))
OUT.mkdir(parents=True, exist_ok=True)
B.SIZE = SIZE


def main():
    bpy.ops.wm.open_mainfile(filepath=A.get("in", str(C.WORK / "desk_uv.blend")))
    sc = bpy.context.scene
    sc.render.engine = "CYCLES"
    sc.cycles.device = "CPU"
    sc.cycles.samples = 64
    sc.cycles.use_denoising = False
    sc.cycles.max_bounces = 0
    objs = B.bake_objects()
    print("[lit] objects:", len(objs), "size:", SIZE)

    img = B.target_image("lit_target")
    B.point_nodes(objs, img)

    # albedo: DIFFUSE COLOR (same pass the light bake uses for `color`)
    B.run_bake(objs, "DIFFUSE", {"COLOR"})
    color = B.pixels(img)
    albedo = B.srgb(np.clip(color, 0, 1))

    # coverage from the flag pass (geometry only)
    fm = B.emit_mat("__flag", B.flag_socket)
    n = fm.node_tree.nodes.get("__bake") or fm.node_tree.nodes.new("ShaderNodeTexImage")
    n.name = "__bake"; n.image = img; fm.node_tree.nodes.active = n
    saved = B.swap_materials(objs, fm)
    sc.cycles.samples = 4
    B.run_bake(objs, "EMIT", set(), margin=0)
    B.restore_materials(objs, saved)
    flag = B.pixels(img)
    cov = flag[..., 0] > 0.5
    albedo = B.dilate(albedo, cov, 48)
    B.save_png(OUT / f"albedo-{SIZE}.png", albedo)

    # roughness: each material's Principled roughness as a temporary emission
    mats = {s.material for o in objs for s in o.material_slots if s.material}
    restore = []
    for m in mats:
        nt = m.node_tree
        if not nt:
            continue
        bsdf = next((x for x in nt.nodes if x.type == "BSDF_PRINCIPLED"), None)
        out = next((x for x in nt.nodes if x.type == "OUTPUT_MATERIAL" and x.is_active_output), None)
        if not bsdf or not out or not out.inputs["Surface"].links:
            continue
        rough = float(bsdf.inputs["Roughness"].default_value)
        link = out.inputs["Surface"].links[0]
        src = link.from_socket
        em = nt.nodes.new("ShaderNodeEmission")
        em.inputs["Color"].default_value = (rough, rough, rough, 1.0)
        em.inputs["Strength"].default_value = 1.0
        nt.links.new(em.outputs["Emission"], out.inputs["Surface"])
        restore.append((nt, out, src, em))
    img2 = B.target_image("lit_rough")
    B.point_nodes(objs, img2)
    sc.cycles.samples = 4
    B.run_bake(objs, "EMIT", set())
    rough = B.pixels(img2)[..., 0]
    for nt, out, src, em in restore:
        nt.links.new(src, out.inputs["Surface"])
        nt.nodes.remove(em)
    rough = B.dilate(rough[..., None], cov, 48)[..., 0]
    orm = np.ones((SIZE, SIZE, 3), dtype=np.float32)
    orm[..., 1] = np.clip(rough, 0.0, 1.0)
    orm[..., 2] = 0.0
    B.save_png(OUT / f"orm-{SIZE}.png", orm)
    print(f"[lit] wrote {OUT}/albedo-{SIZE}.png and orm-{SIZE}.png")


if __name__ == "__main__":
    main()
