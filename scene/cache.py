#!/usr/bin/env python3
"""Content-addressed, incremental stage cache for the desk asset pipeline.

The pipeline runs each stage in an isolated work directory derived from the
`ALXNKO_SCENE_WORK` volume. A stage is addressed by its name, profile,
settings, input/script hashes, upstream artifact hashes and tool versions.
Successful outputs are copied into `$ALXNKO_SCENE_WORK/cache/entries/<key>/`
and published there with an atomic rename. Failures never replace a previous
cache entry or a previously published `public/scene` artifact. Stages that
succeeded earlier in the same failed run may already have updated their
top-level work mirror files, so that mirror can be a mix of old and new
intermediates.

Usage:
    python3 scene/cache.py run [--profile preview|review|release]
                               [--force] [--no-cache]
                               [--spec FILE] [--root DIR] [--work DIR]

Environment equivalents: SCENE_PROFILE, SCENE_FORCE=1, SCENE_NO_CACHE=1,
SCENE_BAKE_SIZE, SCENE_BAKE_SAMPLES, SCENE_DEVICE.

POSIX platforms only (Linux/macOS): uses fcntl.flock.
"""
from __future__ import annotations

import argparse
import datetime
import fcntl
import hashlib
import json
import os
import re
import shutil
import subprocess
import sys
import tempfile
import uuid
from dataclasses import dataclass, field
from pathlib import Path, PurePosixPath
from typing import Any

REPO_ROOT = Path(__file__).resolve().parent.parent
CACHE_SCHEMA = 1
STALE_RE = re.compile(r"^(desk|atlas-.+|poster-.+)\.[0-9a-f]{8}\.(glb|webp|avif)$")
STAGE_NAME_RE = re.compile(r"^[A-Za-z0-9._-]+$")

DESK_PROFILES: dict[str, dict[str, Any]] = {
    "preview": {
        "bake_size": 1024,
        "bake_samples": 64,
        "device": "GPU",
        "poster_samples": 16,
        "check_samples": 4,
        "check_size": 2048,
    },
    "review": {
        "bake_size": 2048,
        "bake_samples": 128,
        "device": "GPU",
        "poster_samples": 32,
        "check_samples": 8,
        "check_size": 2048,
    },
    "release": {
        "bake_size": 4096,
        "bake_samples": 512,
        "device": "GPU",
        "poster_samples": 64,
        "check_samples": 16,
        "check_size": 2048,
    },
}


class PipelineError(RuntimeError):
    pass


class StageFailed(PipelineError):
    pass


@dataclass
class Output:
    path: str
    mirror: bool | str = True
    kind: str = "file"  # "file" or "dir" (directory output)


@dataclass
class Upstream:
    stage: str
    paths: list[str] = field(default_factory=list)


@dataclass
class Stage:
    name: str
    command: list[str]
    inputs: list[str] = field(default_factory=list)
    settings: dict[str, Any] = field(default_factory=dict)
    profile_settings: list[str] = field(default_factory=list)
    tools: dict[str, list[str]] = field(default_factory=dict)
    upstream: list[Upstream] = field(default_factory=list)
    outputs: list[Output] = field(default_factory=list)
    env: dict[str, str] = field(default_factory=dict)


@dataclass
class StageResult:
    dir: Path
    files: dict[str, str]          # relative artifact path -> sha256
    sizes: dict[str, int]
    meta: dict[str, Any]

    def file(self, rel: str) -> Path:
        return self.dir / "files" / rel


def truthy(value: str | None) -> bool:
    return str(value or "").strip().lower() in {"1", "true", "yes", "on"}


def sha256_file(path: Path) -> str:
    h = hashlib.sha256()
    with path.open("rb") as f:
        for chunk in iter(lambda: f.read(1024 * 1024), b""):
            h.update(chunk)
    return h.hexdigest()


def normalize_rel(value: str) -> str:
    raw = str(value)
    if not raw or "\x00" in raw or "\\" in raw:
        raise PipelineError(f"unsafe relative path: {value!r}")
    parts = raw.split("/")
    if raw.startswith("/") or any(part in ("", ".", "..") for part in parts):
        raise PipelineError(f"unsafe relative path: {value!r}")
    return PurePosixPath(*parts).as_posix()


def validate_stage_name(name: str) -> str:
    if not isinstance(name, str) or not STAGE_NAME_RE.fullmatch(name) or name in (".", ".."):
        raise PipelineError(f"unsafe stage name: {name!r}")
    return name


def resolved_within(path: Path, root: Path, *, must_exist: bool = False) -> bool:
    try:
        candidate = path.resolve(strict=must_exist)
        candidate.relative_to(root.resolve())
        return True
    except (OSError, ValueError):
        return False


def ensure_within(path: Path, root: Path, what: str, *, must_exist: bool = False) -> None:
    if not resolved_within(path, root, must_exist=must_exist):
        raise PipelineError(f"{what} escapes {root}: {path}")


def ensure_no_symlink(path: Path, root: Path, what: str) -> None:
    try:
        rel = path.relative_to(root)
    except ValueError as exc:
        raise PipelineError(f"{what} escapes {root}: {path}") from exc
    cur = root
    if cur.is_symlink():
        raise PipelineError(f"{what} is a symlink: {root}")
    for part in rel.parts:
        cur = cur / part
        if cur.is_symlink():
            raise PipelineError(f"{what} is a symlink: {path}")


def open_nofollow(path: Path, flags: int, mode: str, what: str):
    try:
        fd = os.open(path, flags | os.O_NOFOLLOW, 0o644)
    except OSError as exc:
        raise PipelineError(f"{what} cannot be opened safely: {path}: {exc}") from exc
    return os.fdopen(fd, mode)


def remove_path(path: Path) -> None:
    if path.is_symlink() or path.is_file():
        path.unlink(missing_ok=True)
    elif path.is_dir():
        shutil.rmtree(path, ignore_errors=True)


def is_atomic_tmp_name(name: str) -> bool:
    return name.startswith(".") and (".tmp-" in name or name.endswith(".tmp"))


def canonical_json(value: Any) -> str:
    return json.dumps(value, sort_keys=True, separators=(",", ":"), ensure_ascii=True)


def format_template(value: str, sandbox: Path) -> str:
    return str(value).replace("{work}", str(sandbox))


def tail_lines(text: str, count: int) -> str:
    lines = text.splitlines()
    return "\n".join(lines[-count:])


def emit_filtered_log(text: str) -> None:
    for line in text.splitlines():
        if line.startswith("[") or line.startswith("{"):
            if line.startswith("[posters] wrote"):
                continue
            print(line, flush=True)


def atomic_copy(src: Path, dst: Path) -> None:
    dst.parent.mkdir(parents=True, exist_ok=True)
    tmp = dst.with_name(f".{dst.name}.tmp-{uuid.uuid4().hex}")
    try:
        shutil.copy2(src, tmp)
        os.replace(tmp, dst)
    finally:
        if tmp.exists():
            tmp.unlink(missing_ok=True)


def same_file_bytes(a: Path, b: Path) -> bool:
    if not a.is_file() or not b.is_file():
        return False
    if a.stat().st_size != b.stat().st_size:
        return False
    return sha256_file(a) == sha256_file(b)


def load_spec_file(path: Path) -> dict[str, Any]:
    raw = json.loads(path.read_text())
    return normalize_spec(raw)


def normalize_spec(raw: dict[str, Any]) -> dict[str, Any]:
    stages: list[Stage] = []
    seen: set[str] = set()
    for item in raw.get("stages", []):
        name = validate_stage_name(item["name"])
        if name in seen:
            raise PipelineError(f"duplicate stage name: {name!r}")
        seen.add(name)
        outputs = []
        for out in item.get("outputs", []):
            if isinstance(out, str):
                normalize_rel(out)
                outputs.append(Output(out, True))
            elif isinstance(out, dict):
                normalize_rel(str(out["path"]))
                mirror = out.get("mirror", True)
                if isinstance(mirror, str):
                    normalize_rel(mirror)
                elif not isinstance(mirror, bool):
                    raise PipelineError(f"bad output mirror: {mirror!r}")
                kind = out.get("kind", "file")
                if kind not in ("file", "dir"):
                    raise PipelineError(f"bad output kind: {kind!r}")
                outputs.append(Output(out["path"], mirror, kind))
            else:
                raise PipelineError(f"bad output spec: {out!r}")
        upstream = []
        for dep in item.get("upstream", []):
            if isinstance(dep, str):
                upstream.append(Upstream(dep, []))
            else:
                paths = [str(p) for p in dep.get("paths", [])]
                for rel in paths:
                    normalize_rel(rel)
                upstream.append(Upstream(dep["stage"], paths))
        inputs = [str(x) for x in item.get("inputs", [])]
        for rel in inputs:
            normalize_rel(rel)
        stages.append(
            Stage(
                name=name,
                command=[str(x) for x in item["command"]],
                inputs=inputs,
                settings=dict(item.get("settings", {})),
                profile_settings=[str(x) for x in item.get("profile_settings", [])],
                tools={str(k): [str(x) for x in v] for k, v in item.get("tools", {}).items()},
                upstream=upstream,
                outputs=outputs,
                env={str(k): str(v) for k, v in item.get("env", {}).items()},
            )
        )
    publish = raw.get("publish")
    if isinstance(publish, dict):
        for key in ("scene_dir", "og", "public_scene", "public_og"):
            if publish.get(key):
                normalize_rel(str(publish[key]))
    return {
        "profiles": raw.get("profiles", {}),
        "default_profile": raw.get("default_profile", "release"),
        "stages": stages,
        "publish": publish,
    }


def resolve_desk_profile(name: str, env: dict[str, str]) -> dict[str, Any]:
    if name not in DESK_PROFILES:
        raise PipelineError(
            f"unknown SCENE_PROFILE {name!r} (expected one of: {', '.join(DESK_PROFILES)})"
        )
    cfg = dict(DESK_PROFILES[name])
    if env.get("SCENE_BAKE_SIZE"):
        cfgsize = int(env["SCENE_BAKE_SIZE"])
        if cfgsize <= 0:
            raise PipelineError("SCENE_BAKE_SIZE must be positive")
        cfg["bake_size"] = cfgsize
    if env.get("SCENE_BAKE_SAMPLES"):
        cfgsamp = int(env["SCENE_BAKE_SAMPLES"])
        if cfgsamp <= 0:
            raise PipelineError("SCENE_BAKE_SAMPLES must be positive")
        cfg["bake_samples"] = cfgsamp
    if env.get("SCENE_DEVICE"):
        dev = env["SCENE_DEVICE"].strip().upper()
        if dev not in {"GPU", "CPU"}:
            raise PipelineError("SCENE_DEVICE must be GPU or CPU")
        cfg["device"] = dev
    return cfg


def build_desk_pipeline(profile_name: str, cfg: dict[str, Any]) -> dict[str, Any]:
    size = cfg["bake_size"]
    samples = cfg["bake_samples"]
    device = cfg["device"]
    poster_samples = cfg["poster_samples"]
    check_samples = cfg["check_samples"]
    check_size = cfg["check_size"]

    blender = {"blender": ["blender", "--version"]}
    python = {"python3": ["python3", "--version"]}
    magick = {"magick": ["magick", "-version"]}
    fonttools = {
        "fonttools": [
            "python3",
            "-c",
            "import fontTools, brotli; print('fontTools', fontTools.version, 'brotli', getattr(brotli, '__version__', '?'))",
        ]
    }

    stages = [
        Stage(
            name="build",
            command=["blender", "-b", "--factory-startup", "-P", "scene/build.py", "--", "--out", "{work}/desk.blend"],
            inputs=["scene/build.py", "scene/common.py", "scene/dims.py", "design/tokens.json", "design/rgb.json"],
            tools={**blender},
            outputs=[Output("desk.blend")],
        ),
        Stage(
            name="bake",
            command=[
                "blender", "-b", "--factory-startup", "-P", "scene/bake.py", "--",
                "--in", "{work}/desk.blend", "--out", "{work}/desk_uv.blend",
                "--size", str(size), "--samples", str(samples), "--device", device,
            ],
            inputs=["scene/bake.py", "scene/common.py", "design/tokens.json", "design/rgb.json"],
            settings={"size": size, "samples": samples, "device": device, "oidn": "cuda"},
            tools={**blender, "oidnDenoise": ["oidnDenoise", "--version"]},
            upstream=[Upstream("build", ["desk.blend"])],
            outputs=[Output(f"atlas-day-{size}.png"), Output(f"atlas-night-{size}.png"), Output("desk_uv.blend"), Output("bake-info.json")],
        ),
        Stage(
            name="export",
            command=[
                "blender", "-b", "--factory-startup", "-P", "scene/export.py", "--",
                "--in", "{work}/desk_uv.blend", "--out", "{work}/desk-raw.glb",
            ],
            inputs=["scene/export.py", "scene/common.py", "scene/dims.py", "design/tokens.json", "design/rgb.json"],
            tools={**blender},
            upstream=[Upstream("bake", ["desk_uv.blend"])],
            outputs=[Output("desk-raw.glb"), Output("export-info.json")],
        ),
        Stage(
            name="optimize",
            command=["bun", "scene/optimize.ts", "{work}/desk-raw.glb", "{work}/desk-opt.glb", "{work}/desk-check.glb"],
            inputs=["scene/optimize.ts", "package.json", "bun.lock"],
            tools={"bun": ["bun", "--version"]},
            upstream=[Upstream("export", ["desk-raw.glb"])],
            outputs=[Output("desk-opt.glb"), Output("desk-check.glb"), Output("glb-stats.json")],
        ),
        Stage(
            name="screens",
            command=["python3", "scene/screens.py"],
            inputs=[
                "scene/screens.py",
                "design/tokens.json",
                "src/content/mark.ts",
                "node_modules/@fontsource/jetbrains-mono/files/jetbrains-mono-latin-400-normal.woff2",
                "node_modules/@fontsource/jetbrains-mono/files/jetbrains-mono-latin-700-normal.woff2",
                "node_modules/@fontsource/vt323/files/vt323-latin-400-normal.woff2",
            ],
            tools={**python, **magick, **fonttools},
            outputs=[
                Output("screen-laptop.png"), Output("screen-monitor.png"),
                Output("fan-display.png"), Output("fonts", kind="dir"),
            ],
        ),
        Stage(
            name="posters",
            command=[
                "blender", "-b", "--factory-startup", "-P", "scene/render_posters.py", "--",
                "--mode", "posters", "--size", str(size), "--samples", str(poster_samples), "--device", "CPU",
            ],
            inputs=["scene/render_posters.py", "scene/common.py", "design/tokens.json", "design/rgb.json"],
            settings={"mode": "posters", "size": size, "samples": poster_samples, "device": "CPU"},
            tools={**blender},
            upstream=[
                Upstream("bake", ["desk_uv.blend", "bake-info.json", f"atlas-day-{size}.png", f"atlas-night-{size}.png"]),
                Upstream("screens", ["screen-laptop.png", "screen-monitor.png", "fan-display.png"]),
            ],
            outputs=[
                Output("poster-day.png"), Output("poster-night.png"),
                Output("poster-day-portrait.png"), Output("poster-night-portrait.png"),
                Output("poster-portrait.json"),
            ],
        ),
        Stage(
            name="finalize",
            command=["python3", "scene/finalize.py", "--out", "{work}/out"],
            inputs=["scene/finalize.py", "design/tokens.json", "design/rgb.json", "public/favicon.svg"],
            tools={**python, **magick, "avifenc": ["avifenc", "--version"]},
            upstream=[
                Upstream("optimize", ["desk-opt.glb", "glb-stats.json"]),
                Upstream("bake", ["bake-info.json", f"atlas-day-{size}.png", f"atlas-night-{size}.png"]),
                Upstream("posters", [
                    "poster-day.png", "poster-night.png", "poster-day-portrait.png",
                    "poster-night-portrait.png", "poster-portrait.json",
                ]),
                Upstream("export", ["export-info.json"]),
                Upstream("screens", ["fonts"]),
            ],
            outputs=[
                Output("out/scene", False, kind="dir"),
                Output("out/og.png", False),
                Output(f"atlas-day-{check_size}.png"),
                Output(f"atlas-night-{check_size}.png"),
            ],
        ),
        Stage(
            name="check",
            command=[
                "blender", "-b", "--factory-startup", "-P", "scene/check.py", "--",
                "--glb", "{work}/desk-check.glb", "--size", str(check_size), "--samples", str(check_samples),
            ],
            inputs=["scene/check.py", "scene/render_posters.py", "scene/common.py", "design/tokens.json", "design/rgb.json"],
            settings={"size": check_size, "samples": check_samples, "device": "GPU"},
            tools={**blender},
            upstream=[
                Upstream("optimize", ["desk-check.glb"]),
                Upstream("finalize", [f"atlas-day-{check_size}.png", f"atlas-night-{check_size}.png"]),
                Upstream("screens", ["screen-laptop.png", "screen-monitor.png", "fan-display.png"]),
            ],
            outputs=[
                Output("check-glb-cam_desk-day.png"), Output("check-glb-cam_desk-night.png"),
                Output("check-glb-cam_wide-day.png"), Output("check-glb-cam_wide-night.png"),
            ],
        ),
    ]
    return {
        "profiles": DESK_PROFILES,
        "default_profile": "release",
        "stages": stages,
        "publish": {
            "stage": "finalize",
            "scene_dir": "out/scene",
            "og": "out/og.png",
            "public_scene": "public/scene",
            "public_og": "public/og.png",
        },
    }


def resolve_tool_version(name: str, argv: list[str], root: Path) -> str:
    version = ""
    try:
        cp = subprocess.run(argv, cwd=root, capture_output=True, text=True, timeout=30)
        text = (cp.stdout or "") + (cp.stderr or "")
        lines = [ln.strip() for ln in text.splitlines() if ln.strip()]
        if cp.returncode == 0 and lines:
            version = lines[0]
    except Exception:  # noqa: BLE001 - tool version is diagnostic/key input
        version = ""
    exe = shutil.which(argv[0]) if argv else None
    if exe:
        try:
            digest = sha256_file(Path(exe).resolve())
        except OSError:
            digest = "unreadable"
        suffix = f"exe-sha256:{digest}"
        return f"{version}; {suffix}" if version else suffix
    if version:
        return version
    return f"missing:{argv[0] if argv else name}"


class Pipeline:
    def __init__(
        self,
        root: Path,
        work: Path,
        profile_name: str,
        profile_cfg: dict[str, Any],
        stages: list[Stage],
        publish: dict[str, Any] | None,
        force: bool = False,
        no_cache: bool = False,
    ):
        self.root = root
        self.work = work
        self.profile_name = profile_name
        self.profile_cfg = profile_cfg
        self.stages = stages
        self.publish_cfg = publish
        self.force = force
        self.no_cache = no_cache
        self.cache_root = work / "cache"
        self.entries_dir = self.cache_root / "entries"
        self.cache_tmp = self.cache_root / "tmp"
        self.results: dict[str, StageResult] = {}
        self.ephemeral_root: Path | None = None
        seen: set[str] = set()
        for stage in stages:
            validate_stage_name(stage.name)
            if stage.name in seen:
                raise PipelineError(f"duplicate stage name: {stage.name!r}")
            seen.add(stage.name)

    def publish_destinations(self) -> tuple[Path | None, Path | None]:
        if not self.publish_cfg:
            return None, None
        cfg = self.publish_cfg
        public_scene = self.root / normalize_rel(cfg.get("public_scene", "public/scene"))
        public_og = self.root / normalize_rel(cfg["public_og"]) if cfg.get("public_og") else None
        return public_scene, public_og

    def validate_layout(self) -> None:
        ensure_no_symlink(self.work, self.work, "work root")
        for path, what in (
            (self.work / "logs", "logs directory"),
            (self.work / "tmp", "work tmp directory"),
            (self.cache_root, "cache directory"),
            (self.entries_dir, "cache entries directory"),
            (self.cache_tmp, "cache tmp directory"),
            (self.work / "cache.lock", "cache lock"),
            (self.cache_root / "index.json", "cache index"),
        ):
            ensure_no_symlink(path, self.work, what)
        for stage in self.stages:
            ensure_no_symlink(self.work / "logs" / f"{stage.name}.log", self.work, "stage log")
        if self.publish_cfg:
            ensure_no_symlink(self.root / "public", self.root, "public directory")
            public_scene, public_og = self.publish_destinations()
            assert public_scene is not None
            for path, what in (
                (public_scene, "public scene destination"),
                (public_og, "public og destination"),
            ):
                if path is None:
                    continue
                ensure_no_symlink(path, self.root, what)
                ensure_within(path, self.root, what)

    def run(self) -> int:
        self.validate_layout()
        self.work.mkdir(parents=True, exist_ok=True)
        (self.work / "logs").mkdir(parents=True, exist_ok=True)
        self.entries_dir.mkdir(parents=True, exist_ok=True)
        self.cache_tmp.mkdir(parents=True, exist_ok=True)
        lock_path = self.work / "cache.lock"
        with open_nofollow(lock_path, os.O_RDWR | os.O_CREAT, "r+", "cache lock") as lockf:
            try:
                fcntl.flock(lockf.fileno(), fcntl.LOCK_EX | fcntl.LOCK_NB)
            except BlockingIOError:
                print("[cache] waiting for another scene run (lock)", flush=True)
                fcntl.flock(lockf.fileno(), fcntl.LOCK_EX)
            self.validate_layout()
            self.cleanup_stale_temps()
            if self.no_cache:
                parent = self.work / "tmp" if (self.work / "tmp").is_dir() else self.work
                self.ephemeral_root = Path(tempfile.mkdtemp(prefix="scene-run-", dir=str(parent)))
            try:
                for stage in self.stages:
                    result = self.process_stage(stage)
                    self.results[stage.name] = result
                    self.mirror_stage(stage, result)
                if self.publish_cfg:
                    self.publish()
                return 0
            finally:
                if self.ephemeral_root:
                    remove_path(self.ephemeral_root)

    def cleanup_stale_temps(self) -> None:
        # Runs under the lock: any temp dirs/files left here belong to dead runs.
        if self.cache_tmp.is_dir():
            for child in list(self.cache_tmp.iterdir()):
                remove_path(child)
        if self.cache_root.is_dir():
            for child in list(self.cache_root.iterdir()):
                if child.is_file() and child.name.startswith(".index-") and child.name.endswith(".tmp"):
                    child.unlink(missing_ok=True)
        for parent in (self.work, self.work / "tmp"):
            if parent.is_dir():
                for child in list(parent.iterdir()):
                    if child.name.startswith("scene-run-"):
                        remove_path(child)
        for dirpath, dirnames, filenames in os.walk(self.work, topdown=True, followlinks=False):
            dp = Path(dirpath)
            if dp == self.work:
                dirnames[:] = [d for d in dirnames if d != "cache"]
            for name in filenames:
                if is_atomic_tmp_name(name):
                    (dp / name).unlink(missing_ok=True)
        if self.publish_cfg:
            public_dirs = {self.root / "public"}
            for key in ("public_scene",):
                if self.publish_cfg.get(key):
                    public_dirs.add(self.root / normalize_rel(str(self.publish_cfg[key])))
            for directory in public_dirs:
                if not directory.is_symlink() and directory.is_dir():
                    for child in list(directory.iterdir()):
                        if child.is_file() and is_atomic_tmp_name(child.name):
                            child.unlink(missing_ok=True)

    def stage_settings(self, stage: Stage) -> dict[str, Any]:
        settings = dict(stage.settings)
        for key in stage.profile_settings:
            if key not in self.profile_cfg:
                raise PipelineError(f"profile {self.profile_name!r} has no setting {key!r}")
            settings[key] = self.profile_cfg[key]
        return settings

    def stage_key(self, stage: Stage) -> tuple[str, dict[str, Any]]:
        settings = self.stage_settings(stage)
        inputs: dict[str, str] = {}
        for rel in stage.inputs:
            norm = normalize_rel(rel)
            path = self.root / norm
            if not path.exists():
                raise PipelineError(f"stage {stage.name}: missing input {rel}")
            if not resolved_within(path, self.root, must_exist=True):
                raise PipelineError(f"stage {stage.name}: input escapes root {rel}")
            if not path.is_file():
                raise PipelineError(f"stage {stage.name}: missing input {rel}")
            inputs[norm] = sha256_file(path)
        upstream: dict[str, str] = {}
        for dep in stage.upstream:
            if dep.stage not in self.results:
                raise PipelineError(f"stage {stage.name}: upstream {dep.stage} has not run")
            dep_res = self.results[dep.stage]
            for rel in self.expand_upstream(dep_res, dep):
                artifact = dep_res.file(rel)
                if artifact.is_symlink():
                    raise PipelineError(f"stage {stage.name}: symlink upstream artifact {dep.stage}:{rel}")
                if not resolved_within(artifact, dep_res.dir, must_exist=True) or not artifact.is_file():
                    raise PipelineError(f"stage {stage.name}: missing upstream artifact {dep.stage}:{rel}")
                upstream[f"{dep.stage}:{rel}"] = sha256_file(artifact)
        tools = {name: resolve_tool_version(name, argv, self.root) for name, argv in stage.tools.items()}
        key_info = {
            "cache_schema": CACHE_SCHEMA,
            "stage": stage.name,
            "profile": self.profile_name,
            "settings": settings,
            "env": dict(sorted(stage.env.items())),
            "inputs": inputs,
            "upstream": upstream,
            "tools": tools,
            "command": stage.command,
        }
        digest = hashlib.sha256(canonical_json(key_info).encode()).hexdigest()
        return digest, key_info

    def expand_upstream(self, dep_res: StageResult, dep: Upstream) -> list[str]:
        if not dep.paths:
            return sorted(dep_res.files)
        matched: set[str] = set()
        for raw in dep.paths:
            rel = normalize_rel(raw)
            if rel in dep_res.files:
                matched.add(rel)
                continue
            # A directory output (e.g. `fonts`) matches every file under it.
            prefix = rel.rstrip("/") + "/"
            prefix_hits = [p for p in dep_res.files if p.startswith(prefix)]
            if prefix_hits:
                matched.update(prefix_hits)
                continue
            raise PipelineError(f"upstream {dep.stage} has no artifact {rel!r}")
        return sorted(matched)

    def load_cache_entry(self, stage: Stage, key: str) -> tuple[StageResult | None, str]:
        entry_dir = self.entries_dir / key
        if entry_dir.is_symlink():
            return None, "symlink entry"
        meta_path = entry_dir / "entry.json"
        if not entry_dir.is_dir() or meta_path.is_symlink() or not meta_path.is_file():
            return None, "missing"
        if not resolved_within(entry_dir, self.entries_dir, must_exist=True):
            return None, "entry escapes cache"
        try:
            meta = json.loads(meta_path.read_text())
        except Exception as exc:  # noqa: BLE001
            return None, f"corrupt manifest: {type(exc).__name__}"
        if not isinstance(meta, dict) or meta.get("key") != key or meta.get("stage") != stage.name:
            return None, "corrupt manifest"
        outputs = meta.get("outputs")
        if not isinstance(outputs, list):
            return None, "corrupt manifest"
        files: dict[str, str] = {}
        sizes: dict[str, int] = {}
        for item in outputs:
            if not isinstance(item, dict):
                return None, "corrupt manifest"
            try:
                rel = normalize_rel(item["path"])
            except Exception:  # noqa: BLE001
                return None, "corrupt artifact path"
            if rel in files:
                return None, f"duplicate artifact {rel}"
            expected_sha = item.get("sha256")
            expected_size = item.get("size")
            path = entry_dir / "files" / rel
            if not isinstance(expected_sha, str) or not isinstance(expected_size, int):
                return None, "corrupt manifest"
            try:
                ensure_no_symlink(path, entry_dir, "cache artifact")
            except PipelineError:
                return None, f"symlink artifact {rel}"
            if not resolved_within(path, entry_dir, must_exist=False):
                return None, f"artifact escapes entry {rel}"
            if not path.is_file():
                return None, f"missing artifact {rel}"
            if not resolved_within(path, entry_dir, must_exist=True):
                return None, f"artifact escapes entry {rel}"
            if path.stat().st_size != expected_size:
                return None, f"size mismatch {rel}"
            actual = sha256_file(path)
            if actual != expected_sha:
                return None, f"hash mismatch {rel}"
            files[rel] = actual
            sizes[rel] = expected_size

        declared: list[tuple[str, str]] = [
            (normalize_rel(out.path), out.kind) for out in stage.outputs
        ]
        for out_rel, kind in declared:
            if kind == "dir":
                prefix = out_rel + "/"
                if not any(rel.startswith(prefix) for rel in files):
                    return None, f"missing declared directory output {out_rel}"
            elif out_rel not in files:
                return None, f"missing declared output {out_rel}"
        for rel in files:
            if not any(
                (kind == "file" and rel == out_rel)
                or (kind == "dir" and rel.startswith(out_rel + "/"))
                for out_rel, kind in declared
            ):
                return None, f"undeclared artifact {rel}"

        for child in entry_dir.iterdir():
            if child.name not in ("entry.json", "files"):
                return None, f"unexpected entry item {child.name}"
        entry_files = entry_dir / "files"
        if entry_files.is_symlink():
            return None, "symlink artifact files"
        if entry_files.exists() and not entry_files.is_dir():
            return None, "corrupt artifact files"
        if entry_files.is_dir():
            for dirpath, dirnames, filenames in os.walk(entry_files, topdown=True, followlinks=False):
                dp = Path(dirpath)
                for name in dirnames:
                    p = dp / name
                    if p.is_symlink():
                        return None, f"symlink artifact {p.relative_to(entry_files).as_posix()}"
                for name in filenames:
                    p = dp / name
                    rel = p.relative_to(entry_files).as_posix()
                    if p.is_symlink():
                        return None, f"symlink artifact {rel}"
                    if rel not in files:
                        return None, f"unlisted artifact {rel}"
        return StageResult(entry_dir, files, sizes, meta), ""

    def process_stage(self, stage: Stage) -> StageResult:
        key, key_info = self.stage_key(stage)
        short = key[:12]
        if not self.no_cache and not self.force:
            entry, reason = self.load_cache_entry(stage, key)
            if entry is not None:
                print(f"[cache] {stage.name} hit {short}", flush=True)
                return entry
            miss_reason = reason
        elif self.no_cache:
            if self.force:
                miss_reason = "forced, no-cache"
            else:
                miss_reason = "no-cache"
        else:
            miss_reason = "forced"
        print(f"[cache] {stage.name} miss {short} ({miss_reason})", flush=True)
        return self.execute_stage(stage, key, key_info)

    def execute_stage(self, stage: Stage, key: str, key_info: dict[str, Any]) -> StageResult:
        # Deterministic sandbox path under the global run lock: Blender embeds the
        # .blend file path, so reusing this directory keeps build/bake bytes stable
        # across forced rebuilds; publish paths still use unique temp directories.
        sandbox = self.cache_tmp / f"work-{stage.name}"
        remove_path(sandbox)
        sandbox.mkdir(parents=True, exist_ok=True)
        log_path = self.work / "logs" / f"{stage.name}.log"
        try:
            (sandbox / "tmp").mkdir(parents=True, exist_ok=True)
            settings = self.stage_settings(stage)
            # Seed only the declared upstream artifacts. Everything written by a
            # stage lands in this sandbox and is published atomically afterward.
            for dep in stage.upstream:
                dep_res = self.results[dep.stage]
                for rel in self.expand_upstream(dep_res, dep):
                    dst = sandbox / rel
                    dst.parent.mkdir(parents=True, exist_ok=True)
                    shutil.copy2(dep_res.file(rel), dst)
            env = os.environ.copy()
            env.update({
                "ALXNKO_SCENE_WORK": str(sandbox),
                "TMPDIR": str(sandbox / "tmp"),
                "SCENE_PROFILE": self.profile_name,
            })
            if stage.command and Path(stage.command[0]).name == "blender" and not env.get("BLENDER_SYSTEM_PYTHON"):
                # On some hosts PATH has a non-system python3.14 (e.g. a uv shim), which
                # embedded Blender Python otherwise picks up as its stdlib root. Prefer
                # /usr only when this really is /usr/bin/blender and it has system Python.
                resolved = shutil.which(stage.command[0])
                if resolved and Path(resolved).resolve() == Path("/usr/bin/blender"):
                    if any(p.is_dir() and (p / "os.py").is_file() for p in Path("/usr/lib").glob("python3.*")):
                        env["BLENDER_SYSTEM_PYTHON"] = "/usr"
            for k, v in settings.items():
                env[f"SCENE_SETTING_{str(k).upper()}"] = str(v)
            for k, v in stage.env.items():
                env[k] = format_template(v, sandbox)
            cmd = [format_template(arg, sandbox) for arg in stage.command]
            ensure_no_symlink(log_path, self.work, "stage log")
            with open_nofollow(
                log_path, os.O_WRONLY | os.O_CREAT | os.O_TRUNC, "w", "stage log"
            ) as logf:
                try:
                    proc = subprocess.run(cmd, cwd=self.root, env=env, stdout=logf, stderr=subprocess.STDOUT)
                except OSError as exc:
                    logf.write(f"{type(exc).__name__}: {exc}\n")
                    proc = None
            log_text = log_path.read_text(errors="replace")
            if proc is None or proc.returncode != 0:
                print(tail_lines(log_text, 40))
                if proc is None:
                    raise StageFailed(f"{stage.name} failed to start (log: {log_path})")
                raise StageFailed(f"{stage.name} failed (log: {log_path})")
            if "Traceback (most recent call last)" in log_text:
                print(tail_lines(log_text, 30))
                raise StageFailed(f"{stage.name} raised (log: {log_path})")
            emit_filtered_log(log_text)
            files, mirror_map, sizes = self.collect_outputs(stage, sandbox)
            recheck_key, recheck_info = self.stage_key(stage)
            if recheck_key != key or canonical_json(recheck_info) != canonical_json(key_info):
                raise PipelineError(
                    f"{stage.name}: inputs, tools, or upstream changed during run; output not published"
                )
            if self.no_cache:
                assert self.ephemeral_root is not None
                result_dir = self.ephemeral_root / stage.name
                (result_dir / "files").mkdir(parents=True, exist_ok=True)
                shas: dict[str, str] = {}
                for rel, src in files.items():
                    dst = result_dir / "files" / rel
                    dst.parent.mkdir(parents=True, exist_ok=True)
                    shutil.copy2(src, dst)
                    shas[rel] = sha256_file(dst)
                meta = {
                    "schema": CACHE_SCHEMA,
                    "stage": stage.name,
                    "key": key,
                    "profile": self.profile_name,
                    "created_at": now_iso(),
                    "settings": settings,
                    "outputs": [
                        {"path": rel, "sha256": digest, "size": sizes[rel]}
                        for rel, digest in sorted(shas.items())
                    ],
                }
                return StageResult(result_dir, shas, sizes, meta)
            return self.publish_cache_entry(stage, key, key_info, sandbox, files, sizes, mirror_map)
        finally:
            remove_path(sandbox)

    def collect_outputs(self, stage: Stage, sandbox: Path) -> tuple[dict[str, Path], dict[str, str | None], dict[str, int]]:
        files: dict[str, Path] = {}
        mirror_map: dict[str, str | None] = {}
        sizes: dict[str, int] = {}
        for out in stage.outputs:
            rel = normalize_rel(out.path)
            src = sandbox / rel
            if src.is_symlink():
                raise StageFailed(f"{stage.name} output is a symlink: {rel}")
            if not src.exists():
                raise StageFailed(f"{stage.name} finished without declared output {rel}")
            if src.is_dir():
                expanded: list[Path] = []
                for path in sorted(src.rglob("*")):
                    if path.is_symlink():
                        raise StageFailed(f"{stage.name} output contains a symlink: {path.relative_to(sandbox).as_posix()}")
                    if path.is_file():
                        if not resolved_within(path, sandbox, must_exist=True):
                            raise StageFailed(f"{stage.name} output escapes sandbox: {path.relative_to(sandbox).as_posix()}")
                        expanded.append(path)
                if not expanded:
                    raise StageFailed(f"{stage.name} produced empty output directory {rel}")
                for path in expanded:
                    file_rel = path.relative_to(sandbox).as_posix()
                    files[file_rel] = path
                    sizes[file_rel] = path.stat().st_size
                    if out.mirror is False:
                        mirror_map[file_rel] = None
                    elif out.mirror is True:
                        mirror_map[file_rel] = file_rel
                    else:
                        base = normalize_rel(str(out.mirror))
                        inner = path.relative_to(src).as_posix()
                        mirror_map[file_rel] = (PurePosixPath(base) / inner).as_posix()
            elif src.is_file():
                if not resolved_within(src, sandbox, must_exist=True):
                    raise StageFailed(f"{stage.name} output escapes sandbox: {rel}")
                files[rel] = src
                sizes[rel] = src.stat().st_size
                if out.mirror is False:
                    mirror_map[rel] = None
                elif out.mirror is True:
                    mirror_map[rel] = rel
                else:
                    mirror_map[rel] = normalize_rel(str(out.mirror))
            else:
                raise StageFailed(f"{stage.name} output is not a file or directory: {rel}")
        return files, mirror_map, sizes

    def publish_cache_entry(
        self,
        stage: Stage,
        key: str,
        key_info: dict[str, Any],
        sandbox: Path,
        files: dict[str, Path],
        sizes: dict[str, int],
        mirror_map: dict[str, str | None],
    ) -> StageResult:
        tmp_entry = Path(tempfile.mkdtemp(prefix=f"entry-{stage.name}-", dir=str(self.cache_tmp)))
        try:
            (tmp_entry / "files").mkdir(parents=True, exist_ok=True)
            outputs_meta: list[dict[str, Any]] = []
            shas: dict[str, str] = {}
            for rel in sorted(files):
                src = files[rel]
                dst = tmp_entry / "files" / rel
                dst.parent.mkdir(parents=True, exist_ok=True)
                shutil.copy2(src, dst)
                digest = sha256_file(dst)
                shas[rel] = digest
                outputs_meta.append({"path": rel, "sha256": digest, "size": dst.stat().st_size})
            meta = {
                "schema": CACHE_SCHEMA,
                "stage": stage.name,
                "key": key,
                "profile": self.profile_name,
                "created_at": now_iso(),
                "settings": key_info.get("settings", {}),
                "inputs": key_info.get("inputs", {}),
                "upstream": key_info.get("upstream", {}),
                "tools": key_info.get("tools", {}),
                "command": key_info.get("command", []),
                "outputs": outputs_meta,
            }
            (tmp_entry / "entry.json").write_text(json.dumps(meta, indent=2, sort_keys=True) + "\n")
            final = self.entries_dir / key
            trash = None
            if final.exists() or final.is_symlink():
                trash = self.cache_tmp / f"old-{key[:12]}-{uuid.uuid4().hex}"
                os.replace(final, trash)
            try:
                os.replace(tmp_entry, final)
            except Exception:
                if trash is not None and not final.exists():
                    os.replace(trash, final)
                raise
            if trash is not None:
                remove_path(trash)
            self.update_index()
            result_sizes = {item["path"]: item["size"] for item in outputs_meta}
            result = StageResult(final, shas, result_sizes, meta)
            result.mirror_map = mirror_map  # type: ignore[attr-defined]
            return result
        finally:
            if tmp_entry.exists() or tmp_entry.is_symlink():
                remove_path(tmp_entry)

    def update_index(self) -> None:
        entries: dict[str, Any] = {}
        if self.entries_dir.is_dir():
            for d in sorted(self.entries_dir.iterdir()):
                if d.is_symlink() or not d.is_dir():
                    continue
                mp = d / "entry.json"
                if mp.is_symlink() or not mp.is_file():
                    continue
                try:
                    meta = json.loads(mp.read_text())
                except Exception:  # noqa: BLE001
                    continue
                if not isinstance(meta, dict):
                    continue
                entries[str(meta.get("key", d.name))] = {
                    "stage": meta.get("stage"),
                    "profile": meta.get("profile"),
                    "created_at": meta.get("created_at"),
                    "outputs": meta.get("outputs", []),
                }
        index = {"schema": CACHE_SCHEMA, "entries": entries}
        index_path = self.cache_root / "index.json"
        ensure_no_symlink(index_path, self.work, "cache index")
        tmp = index_path.with_name(f".index-{uuid.uuid4().hex}.tmp")
        with open_nofollow(
            tmp, os.O_WRONLY | os.O_CREAT | os.O_EXCL, "w", "cache index temp"
        ) as tmpf:
            tmpf.write(json.dumps(index, indent=2, sort_keys=True) + "\n")
        os.replace(tmp, index_path)

    def mirror_stage(self, stage: Stage, result: StageResult) -> None:
        mirror_map: dict[str, str | None] = getattr(result, "mirror_map", None)
        if mirror_map is None:
            # Cache hits / no-cache results: recompute from the stage's output specs.
            mirror_map = {}
            for out in stage.outputs:
                rel = normalize_rel(out.path)
                if out.mirror is False:
                    for p in [r for r in result.files if r == rel or r.startswith(rel.rstrip("/") + "/")]:
                        mirror_map[p] = None
                elif out.mirror is True:
                    for p in [r for r in result.files if r == rel or r.startswith(rel.rstrip("/") + "/")]:
                        mirror_map[p] = p
                else:
                    base = normalize_rel(str(out.mirror))
                    for p in [r for r in result.files if r == rel or r.startswith(rel.rstrip("/") + "/")]:
                        if p == rel:
                            mirror_map[p] = base
                        else:
                            mirror_map[p] = (PurePosixPath(base) / PurePosixPath(p).relative_to(rel)).as_posix()
        for rel, dest_rel in mirror_map.items():
            if dest_rel is None or rel not in result.files:
                continue
            dest = self.work / dest_rel
            ensure_no_symlink(dest, self.work, "mirror destination")
            ensure_within(dest, self.work, "mirror destination")
            src = result.file(rel)
            if same_file_bytes(dest, src):
                continue
            atomic_copy(src, dest)

    def publish(self) -> None:
        assert self.publish_cfg is not None
        cfg = self.publish_cfg
        stage_name = cfg["stage"]
        if stage_name not in self.results:
            raise PipelineError(f"publish source stage {stage_name!r} did not run")
        res = self.results[stage_name]
        scene_rel = normalize_rel(cfg.get("scene_dir", "scene"))
        prefix = scene_rel.rstrip("/") + "/"
        staged: dict[str, Path] = {}
        for rel in sorted(res.files):
            if not rel.startswith(prefix):
                continue
            src = res.file(rel)
            ensure_no_symlink(src, res.dir, "publish source")
            if src.is_symlink() or not src.is_file():
                raise PipelineError(f"publish source missing: {rel}")
            if not resolved_within(src, res.dir, must_exist=True):
                raise PipelineError(f"publish source escapes staging: {rel}")
            staged[rel[len(prefix):]] = src
        if "manifest.json" not in staged:
            raise PipelineError("finalize staging has no manifest.json")
        public_scene, public_og = self.publish_destinations()
        assert public_scene is not None
        ensure_no_symlink(public_scene, self.root, "public scene destination")
        ensure_within(public_scene, self.root, "public scene destination")
        if public_scene.exists() and not public_scene.is_dir():
            raise PipelineError(f"public scene destination is not a directory: {public_scene}")
        public_scene.mkdir(parents=True, exist_ok=True)
        ensure_no_symlink(public_scene, self.root, "public scene destination")
        ensure_within(public_scene, self.root, "public scene destination", must_exist=True)

        og_rel = normalize_rel(str(cfg["og"])) if cfg.get("og") else None
        og_src = None
        if og_rel is not None:
            if og_rel not in res.files:
                raise PipelineError(f"publish og missing: {og_rel}")
            og_src = res.file(og_rel)
            ensure_no_symlink(og_src, res.dir, "publish og")
            if og_src.is_symlink() or not og_src.is_file():
                raise PipelineError(f"publish og missing: {og_rel}")
            if not resolved_within(og_src, res.dir, must_exist=True):
                raise PipelineError(f"publish og escapes staging: {og_rel}")
        if public_og is not None:
            ensure_no_symlink(public_og, self.root, "public og destination")
            ensure_within(public_og, self.root, "public og destination")

        for rel in staged:
            dst = public_scene / rel
            ensure_no_symlink(dst, self.root, "public scene file")
            ensure_within(dst, public_scene, "public scene file")

        stale = [
            f for f in sorted(public_scene.iterdir())
            if f.is_file() and f.name not in staged and STALE_RE.match(f.name)
        ]
        unchanged = not stale and all(same_file_bytes(public_scene / rel, src) for rel, src in staged.items())
        if og_src is not None and public_og is not None:
            unchanged = unchanged and same_file_bytes(public_og, og_src)
        if unchanged:
            print("[cache] publish hit", flush=True)
            return

        # Immutable content-hashed files first; og + manifest last. The old
        # manifest keeps referencing old files until every new asset is ready.
        for rel, src in sorted(staged.items()):
            if rel == "manifest.json":
                continue
            dst = public_scene / rel
            ensure_no_symlink(dst, self.root, "public scene file")
            ensure_within(dst, public_scene, "public scene file")
            if same_file_bytes(dst, src):
                continue
            atomic_copy(src, dst)
        if og_src is not None and public_og is not None:
            ensure_no_symlink(public_og, self.root, "public og destination")
            ensure_within(public_og, self.root, "public og destination")
            if not same_file_bytes(public_og, og_src):
                atomic_copy(og_src, public_og)
        manifest_dst = public_scene / "manifest.json"
        ensure_no_symlink(manifest_dst, self.root, "public scene manifest")
        ensure_within(manifest_dst, public_scene, "public scene manifest")
        atomic_copy(staged["manifest.json"], manifest_dst)
        for f in stale:
            f.unlink(missing_ok=True)
            print(f"[publish] removed stale {f.name}", flush=True)
        print(f"[publish] published {public_scene} + {public_og}", flush=True)


def now_iso() -> str:
    return datetime.datetime.now(datetime.timezone.utc).replace(microsecond=0).isoformat()


def parse_args(argv: list[str]) -> argparse.Namespace:
    parser = argparse.ArgumentParser(description="Content-addressed desk asset pipeline")
    sub = parser.add_subparsers(dest="command_name", required=True)
    runp = sub.add_parser("run", help="run or reuse pipeline stages")
    runp.add_argument("--profile", default=None)
    runp.add_argument("--force", action="store_true")
    runp.add_argument("--no-cache", action="store_true")
    runp.add_argument("--spec", default=None, help="JSON stage spec (testing/stubs)")
    runp.add_argument("--root", default=None)
    runp.add_argument("--work", default=None)
    return parser.parse_args(argv)


def main(argv: list[str] | None = None) -> int:
    args = parse_args(sys.argv[1:] if argv is None else argv)
    env = os.environ
    try:
        root = Path(os.path.abspath(args.root)) if args.root else REPO_ROOT
        raw_work = args.work or env.get("ALXNKO_SCENE_WORK", "/var/tmp/alxnko-scene")
        work = Path(os.path.abspath(raw_work))
        profile_name = args.profile or env.get("SCENE_PROFILE")
        if args.spec:
            raw = load_spec_file(Path(args.spec))
            profiles = raw["profiles"]
            default_profile = raw.get("default_profile", "release")
            profile_name = profile_name or default_profile
            if profiles:
                if profile_name not in profiles:
                    raise PipelineError(f"unknown profile {profile_name!r}")
                profile_cfg = dict(profiles[profile_name])
                # Built-in quality env overrides apply when those keys exist.
                if "bake_size" in profile_cfg and env.get("SCENE_BAKE_SIZE"):
                    profile_cfg["bake_size"] = int(env["SCENE_BAKE_SIZE"])
                if "bake_samples" in profile_cfg and env.get("SCENE_BAKE_SAMPLES"):
                    profile_cfg["bake_samples"] = int(env["SCENE_BAKE_SAMPLES"])
                if "device" in profile_cfg and env.get("SCENE_DEVICE"):
                    profile_cfg["device"] = env["SCENE_DEVICE"].strip().upper()
            else:
                profile_cfg = {}
            stages = raw["stages"]
            publish = raw.get("publish")
        else:
            profile_name = profile_name or "release"
            profile_cfg = resolve_desk_profile(profile_name, env)
            raw = build_desk_pipeline(profile_name, profile_cfg)
            stages = raw["stages"]
            publish = raw.get("publish")
        force = args.force or truthy(env.get("SCENE_FORCE"))
        no_cache = args.no_cache or truthy(env.get("SCENE_NO_CACHE"))
        pipe = Pipeline(
            root=root, work=work, profile_name=profile_name, profile_cfg=profile_cfg,
            stages=stages, publish=publish, force=force, no_cache=no_cache,
        )
        return pipe.run()
    except (PipelineError, ValueError) as exc:
        print(f"!! {exc}", file=sys.stderr)
        return 1


if __name__ == "__main__":
    raise SystemExit(main())
