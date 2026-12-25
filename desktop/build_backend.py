#!/usr/bin/env python3
"""
Build standalone native NetCDF backend (`nc_server/nc_server.exe` on Windows,
`nc_server/nc_server` on macOS/Linux) using PyInstaller --onedir mode so:
  - End users do NOT need Python, Anaconda, netCDF4, or numpy installed.
  - Cold start drops from ~23s (--onefile extraction) to <0.6s (~40x faster).
  - Zero _MEI* temp extraction directories are ever written to C:/TEMP.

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

    # Clean previous artifacts (both legacy --onefile exe and prior --onedir folder)
    DIST_DIR.mkdir(parents=True, exist_ok=True)
    for stale in (DIST_DIR / "nc_server.exe", DIST_DIR / "nc_server"):
        try:
            if stale.is_dir():
                shutil.rmtree(stale)
            elif stale.is_file():
                stale.unlink()
        except OSError:
            pass
    WORK_DIR.mkdir(parents=True, exist_ok=True)

    cmd = [
        sys.executable, "-m", "PyInstaller",
        "--noconfirm",
        "--clean",
        "--onedir",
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
    out_dir = DIST_DIR / "nc_server"
    out_bin = out_dir / exe_name
    if not out_bin.is_file():
        raise SystemExit(f"Expected binary not produced: {out_bin}")

    total_bytes = sum(p.stat().st_size for p in out_dir.rglob("*") if p.is_file())
    size_mb = total_bytes / (1024 * 1024)
    print(f"OK (onedir): {out_bin} (bundle total {size_mb:.1f} MB)", flush=True)

    try:
        shutil.rmtree(WORK_DIR)
    except OSError:
        pass


if __name__ == "__main__":
    main()
