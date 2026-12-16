#!/usr/bin/env python3
"""Run a command with a log file and report wall time / peak child RSS as JSON.

Usage: python3 measure.py <log-path> -- <command...>
"""
from __future__ import annotations

import json
import resource
import subprocess
import sys
import time
from pathlib import Path

if "--" not in sys.argv or len(sys.argv) < 4:
    raise SystemExit("usage: measure.py <log-path> -- <command...>")
leader = sys.argv.index("--")
log_path = Path(sys.argv[1])
cmd = sys.argv[leader + 1:]
log_path.parent.mkdir(parents=True, exist_ok=True)
t0 = time.perf_counter()
with log_path.open("wb") as log:
    proc = subprocess.run(cmd, stdout=log, stderr=subprocess.STDOUT)
wall = time.perf_counter() - t0
ru = resource.getrusage(resource.RUSAGE_CHILDREN)
print(json.dumps({
    "command": cmd,
    "exitCode": proc.returncode,
    "seconds": round(wall, 4),
    "peakRssKiB": int(ru.ru_maxrss),
    "peakRssMiB": round(ru.ru_maxrss / 1024.0, 2),
    "log": str(log_path),
}))
sys.exit(proc.returncode)
