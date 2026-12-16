#!/usr/bin/env python3
"""Blender-free unit check for export-neutral.py material_entry shader-type parsing."""
from __future__ import annotations

import ast
import sys
from pathlib import Path
from types import SimpleNamespace

ROOT = Path(__file__).resolve().parents[3]
SRC = ROOT / "scripts/experiments/lightbaker-pipeline/export-neutral.py"


def load_material_entry():
    tree = ast.parse(SRC.read_text())
    fn = next(n for n in tree.body if isinstance(n, ast.FunctionDef) and n.name == "material_entry")
    ns = {"lin_hex": lambda h: [0.5, 0.5, 0.5], "NOISE_COLOR": "#808080"}
    exec(compile(ast.Module(body=[fn], type_ignores=[]), str(SRC), "exec"), ns)
    return ns["material_entry"]


def sock(v):
    return SimpleNamespace(default_value=v, links=[])


def node(kind, inputs):
    return SimpleNamespace(type=kind, inputs=inputs, is_active_output=True)


def decal_links(src):
    return SimpleNamespace(links=[SimpleNamespace(from_node=src)] if src else [])


class FakeMaterial(dict):
    def __init__(self, name, source, base_hex=None):
        super().__init__()
        if base_hex:
            self["base_hex"] = base_hex
        self.name = name
        self.use_nodes = True
        out = SimpleNamespace(type="OUTPUT_MATERIAL", is_active_output=True, inputs={"Surface": decal_links(source)})
        self.node_tree = SimpleNamespace(nodes=[source, out] if source else [out])


def mat(name, source, base_hex=None):
    return FakeMaterial(name, source, base_hex)


def main():
    material_entry = load_material_entry()

    em = node("EMISSION", {"Color": sock((0.0, 1.0, 0.223228)), "Strength": sock(6.0)})
    entry = material_entry(mat("led_green", em))
    assert entry["shaderType"] == "emission", entry
    assert entry["albedo"] == [0.0, 0.0, 0.0], entry
    assert entry["emission"] == [0.0, 6.0, 1.339368], entry
    assert entry["baseHex"] is None, entry

    bsdf = node("BSDF_PRINCIPLED", {
        "Base Color": sock((0.2, 0.3, 0.4)),
        "Emission Color": sock((0.0, 0.0, 0.0)),
        "Emission Strength": sock(0.0),
    })
    entry = material_entry(mat("mat", bsdf, base_hex="#123456"))
    assert entry["shaderType"] == "principled", entry
    assert entry["albedo"] == [0.5, 0.5, 0.5], entry
    assert entry["baseHex"] == "#123456", entry

    fallback = material_entry(mat("orphan", None))
    assert fallback["shaderType"] == "fallback", fallback
    assert fallback["albedo"] == [0.5, 0.5, 0.5], fallback
    print("test_export_neutral: ok")


if __name__ == "__main__":
    sys.exit(main())
