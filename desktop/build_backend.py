#!/usr/bin/env python3
"""
Build standalone native NetCDF backend binary (`nc_server.exe` on Windows, `nc_server` on macOS/Linux)
using PyInstaller so end users do NOT need Python, Anaconda, netCDF4, or numpy installed.

Usage:
  python desktop/build_backend.py
"""
from __future__ import annotations

import os
import shutil
import subprocess
import sys
from pathlib import Path

HERE = Path(__file__).resolve().parent
ENTRY = HERE / "backend" / "nc_server.py"
WORK_DIR = Path(os.environ.get("PYI_WORK_DIR", str(HERE / "_pyi_build")))
DIST_DIR = HERE / "backend" / "bin"


def main() -> None:
    if not ENTRY.is_file():
        raise SystemExit(f"Entry script not found: {ENTRY}")

    DIST_DIR.mkdir(parents=True, exist_ok=True)
    WORK_DIR.mkdir(parents=True, exist_ok=True)

    cmd = [
        sys.executable, "-m", "PyInstaller",
        "--noconfirm",
        "--clean",
        "--onefile",
        "--console",
        "--name", "nc_server",
        "--distpath", str(DIST_DIR),
        "--workpath", str(WORK_DIR / "work"),
        "--specpath", str(WORK_DIR),
        "--collect-all", "netCDF4",
        "--collect-all", "cftime",
        "--hidden-import", "netCDF4._netCDF4",
        "--hidden-import", "cftime._cftime",
        "--exclude-module", "matplotlib",
        "--exclude-module", "scipy",
        "--exclude-module", "pandas",
        "--exclude-module", "tkinter",
        "--exclude-module", "PyQt5",
        "--exclude-module", "PyQt6",
        "--exclude-module", "IPython",
        str(ENTRY),
    ]
    print("Running:", " ".join(cmd), flush=True)
    rc = subprocess.call(cmd)
    if rc != 0:
        raise SystemExit(rc)

    exe_name = "nc_server.exe" if os.name == "nt" else "nc_server"
    out_bin = DIST_DIR / exe_name
    if not out_bin.is_file():
        raise SystemExit(f"Expected binary not produced: {out_bin}")
    size_mb = out_bin.stat().st_size / (1024 * 1024)
    print(f"OK: {out_bin} ({size_mb:.1f} MB)", flush=True)

    # Clean intermediate PyInstaller build folder
    try:
        shutil.rmtree(WORK_DIR)
    except OSError:
        pass


if __name__ == "__main__":
    main()
