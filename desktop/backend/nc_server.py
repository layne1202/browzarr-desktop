#!/usr/bin/env python3
"""
Browzarr Desktop native NetCDF4 / HDF5 backend server.
Serves both Browzarr's static UI (`out/`) and high-speed native NetCDF slicing
endpoints on a single localhost origin (127.0.0.1) with zero CORS overhead.
"""

from __future__ import annotations

import argparse
import atexit
import ctypes
import json
import math
import mimetypes
import os
import re
import secrets
import signal
import socket
import sys
import threading
import time as _time
import urllib.parse
from collections import Counter, OrderedDict
from datetime import datetime
from http import HTTPStatus
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from typing import Any

import netCDF4 as nc
import numpy as np
try:
    import cftime  # type: ignore
except Exception:
    cftime = None  # type: ignore

# Ensure correct MIME types on Windows (registry often lacks .wasm / .mjs / .webp)
EXTRA_MIME = {
    ".html": "text/html; charset=utf-8",
    ".js": "application/javascript; charset=utf-8",
    ".mjs": "application/javascript; charset=utf-8",
    ".css": "text/css; charset=utf-8",
    ".json": "application/json; charset=utf-8",
    ".wasm": "application/wasm",
    ".svg": "image/svg+xml",
    ".png": "image/png",
    ".jpg": "image/jpeg",
    ".jpeg": "image/jpeg",
    ".webp": "image/webp",
    ".ico": "image/x-icon",
    ".woff2": "font/woff2",
    ".glsl": "text/plain; charset=utf-8",
    ".txt": "text/plain; charset=utf-8",
}

DTYPE_MAP = {
    "int8": "int8",
    "uint8": "uint8",
    "int16": "int16",
    "uint16": "uint16",
    "int32": "int32",
    "uint32": "uint32",
    "int64": "int64",
    "uint64": "uint64",
    "float32": "float32",
    "float64": "float64",
    "str": "string",
    "bytes": "string",
}

TYPE_SIZE_FALLBACK = {
    "int8": 1,
    "uint8": 1,
    "int16": 2,
    "uint16": 2,
    "int32": 4,
    "uint32": 4,
    "int64": 8,
    "uint64": 8,
    "float32": 4,
    "float64": 8,
}


def serialize_attr_value(val: Any) -> Any:
    """Match netcdf4-wasm attribute encoding: strings stay str, numbers become lists."""
    if isinstance(val, (str, bytes)):
        return val.decode("utf-8", errors="replace") if isinstance(val, bytes) else val
    if isinstance(val, np.ndarray):
        if val.dtype.kind in ("U", "S", "O"):
            if val.size == 1:
                item = val.item()
                return item.decode("utf-8", errors="replace") if isinstance(item, bytes) else str(item)
            return [
                x.decode("utf-8", errors="replace") if isinstance(x, bytes) else str(x)
                for x in val.ravel().tolist()
            ]
        arr = val.ravel()
        out = []
        for x in arr.tolist():
            if isinstance(x, float) and (np.isnan(x) or np.isinf(x)):
                out.append(None)
            else:
                out.append(x)
        return out
    if isinstance(val, (np.generic,)):
        py = val.item()
        if isinstance(py, float) and (np.isnan(py) or np.isinf(py)):
            return [None]
        return [py]
    if isinstance(val, (int, float, bool)):
        if isinstance(val, float) and (np.isnan(val) or np.isinf(val)):
            return [None]
        return [val]
    return str(val)


def read_attrs(nc_obj: Any) -> dict[str, Any]:
    attrs: dict[str, Any] = {}
    for name in nc_obj.ncattrs():
        try:
            attrs[name] = serialize_attr_value(nc_obj.getncattr(name))
        except Exception:
            attrs[name] = ""
    return attrs


def resolve_group_and_var(ds: nc.Dataset, var_path: str) -> tuple[nc.Dataset, nc.Variable]:
    parts = [p for p in var_path.split("/") if p]
    if not parts:
        raise KeyError("Empty variable name")
    grp = ds
    for g in parts[:-1]:
        grp = grp.groups[g]
    return grp, grp.variables[parts[-1]]


def collect_var_info(ds: nc.Dataset, var_path: str) -> dict[str, Any]:
    grp, var = resolve_group_and_var(ds, var_path)
    shape = [int(s) for s in var.shape]
    dim_names = list(var.dimensions)
    dims_meta: list[dict[str, Any]] = []
    size = 1
    for dname, dlen in zip(dim_names, shape):
        size *= dlen
        units = None
        coord_id: str | None = None
        # Search upward for coordinate variable matching dim name
        cur: nc.Dataset | None = grp
        while cur is not None:
            if dname in cur.variables:
                # Build relative/full path for coordinate variable
                gpath = cur.path.strip("/")
                coord_id = f"{gpath}/{dname}" if gpath else dname
                coord_var = cur.variables[dname]
                if "units" in coord_var.ncattrs():
                    u = serialize_attr_value(coord_var.getncattr("units"))
                    units = u if isinstance(u, str) else str(u)
                break
            cur = cur.parent
        is_unlimited = False
        cur_dim: nc.Dataset | None = grp
        while cur_dim is not None:
            if dname in cur_dim.dimensions:
                is_unlimited = bool(cur_dim.dimensions[dname].isunlimited())
                break
            cur_dim = cur_dim.parent
        calendar = None
        if coord_id:
            try:
                _, cvar = resolve_group_and_var(ds, coord_id)
                if "calendar" in cvar.ncattrs():
                    cal = serialize_attr_value(cvar.getncattr("calendar"))
                    calendar = cal if isinstance(cal, str) else str(cal)
            except Exception:
                pass
        dims_meta.append({
            "name": dname,
            "len": int(dlen),
            "id": coord_id,
            "units": units,
            "calendar": calendar,
            "unlimited": is_unlimited,
        })

    raw_dtype = "str" if var.dtype is str else str(var.dtype)
    dtype = DTYPE_MAP.get(raw_dtype, raw_dtype)
    chunk_info = var.chunking()
    if isinstance(chunk_info, (list, tuple)) and len(chunk_info) == len(shape):
        is_chunked = True
        chunks = [int(c) for c in chunk_info]
    else:
        is_chunked = False
        chunks = shape

    itemsize = int(getattr(var.dtype, "itemsize", TYPE_SIZE_FALLBACK.get(dtype, 4)))
    attrs = read_attrs(var)
    total_float32 = int(size * 4)
    # VRAM/memory guardrail recommendation for large 2D/3D/4D fields
    rec_coarsen = 1
    if total_float32 > 512 * 1024 * 1024:
        rec_coarsen = 4
    elif total_float32 > 200 * 1024 * 1024:
        rec_coarsen = 2
    grid_type, vertical_type, warnings = _detect_grid_warnings(ds, var, dim_names, attrs)
    if len(shape) == 2 and total_float32 > 512 * 1024 * 1024:
        warnings.append(f"Very large 2D raster ({shape[0]}x{shape[1]}, ~{total_float32 // (1024*1024)} MB). Enable coarsening ({rec_coarsen}x) to avoid out-of-memory issues.")
    return {
        "name": var_path,
        "dtype": dtype,
        "dtype_base": dtype,
        "shape": shape,
        "dims": dims_meta,
        "dimensions": dim_names,
        "size": int(size),
        "totalSize": int(size * itemsize),
        "estimatedFloat32Bytes": total_float32,
        "recommendedCoarsen": rec_coarsen,
        "gridType": grid_type,
        "verticalType": vertical_type,
        "warnings": warnings,
        "attributes": attrs,
        "chunked": is_chunked,
        "chunks": chunks,
    }


def _detect_grid_warnings(ds: nc.Dataset, var: nc.Variable, dim_names: list[str], attrs: dict[str, Any]) -> tuple[str, str, list[str]]:
    """Detect curvilinear/unstructured grids and sigma vertical coords so UI can advise accurately."""
    warnings: list[str] = []
    grid_type = "regular"
    vertical_type = "standard"

    coord_attr = str(attrs.get("coordinates", "") or "")
    coord_tokens = [t.strip() for t in coord_attr.replace(",", " ").split() if t.strip()]
    for name in list(ds.variables.keys())[:200]:
        low = name.lower()
        if low in ("nav_lon", "nav_lat", "tlon", "tlat", "ulon", "ulat", "xlon", "xlat", "lon_rho", "lat_rho"):
            v = ds.variables[name]
            if len(v.dimensions) >= 2:
                grid_type = "curvilinear"
                break
    if grid_type == "regular":
        for tok in coord_tokens:
            if tok in ds.variables and len(ds.variables[tok].dimensions) >= 2:
                grid_type = "curvilinear"
                break
    low_dims = [d.lower() for d in dim_names]
    if "node" in low_dims or "nele" in low_dims:
        grid_type = "unstructured"
    elif "n_prof" in low_dims and ("n_levels" in low_dims or "n_level" in low_dims):
        grid_type = "profile_table"

    if any(d.lower() in ("s_rho", "s_w", "sigma", "lev_sigma", "hybrid_sigma") for d in dim_names):
        vertical_type = "sigma"
    elif any("sigma" in str(attrs.get(k, "")).lower() for k in ("standard_name", "formula_terms")):
        vertical_type = "sigma"

    if grid_type == "curvilinear":
        warnings.append("Curvilinear/2D lon-lat grid detected (e.g. NEMO/ORCA/ROMS). Index-space preview may look warped; regrid to regular lon/lat for accurate maps.")
    elif grid_type == "unstructured":
        warnings.append("Unstructured triangular mesh detected (e.g. FVCOM). Direct raster display is unsupported; interpolate to a regular grid first.")
    elif grid_type == "profile_table":
        warnings.append("Non-gridded profile/CTD table (N_PROF x N_LEVELS) detected (e.g. GTSPP/Argo/OSD). Values are indexed by station/level rather than regular lon/lat map coordinates.")
    if vertical_type == "sigma":
        warnings.append("Terrain-following sigma vertical coordinate detected. Depth labels reflect sigma levels rather than geometric meters.")
    return grid_type, vertical_type, warnings


def collect_dataset_summary(ds: nc.Dataset) -> tuple[dict[str, Any], dict[str, Any], list[dict[str, Any]]]:
    global_attrs = read_attrs(ds)
    variables: dict[str, Any] = {}
    full_meta: list[dict[str, Any]] = []
    var_index = 0

    def _visit(grp: nc.Dataset, prefix: str, ancestor_dims: set[str]) -> None:
        nonlocal var_index
        local_dims = ancestor_dims | set(grp.dimensions.keys())
        for vname in grp.variables.keys():
            vpath = f"{prefix}/{vname}" if prefix else vname
            try:
                info = collect_var_info(ds, vpath)
            except Exception:
                continue
            full_meta.append(info)
            # Match netcdf4-wasm: exclude pure coordinate variables & 0D scalar metadata (e.g. crs, profile counts)
            if vname not in local_dims and len(info.get("shape", [])) >= 1:
                variables[vpath] = {"id": var_index, "name": vpath}
            var_index += 1
        for gname, sub in grp.groups.items():
            sub_prefix = f"{prefix}/{gname}" if prefix else gname
            _visit(sub, sub_prefix, local_dims)

    _visit(ds, "", set())
    return global_attrs, variables, full_meta


MEMORY_OPEN_LIMIT_BYTES = int(os.environ.get("BROWZARR_MEMORY_OPEN_MB", "1536")) * 1024 * 1024
MAX_SLICE_BYTES = 512 * 1024 * 1024
# Global re-entrant lock protecting non-thread-safe libnetcdf/libhdf5 across concurrent HTTP sessions.
# Lock order invariant: always acquire entry["lock"] BEFORE NC_GLOBAL_LOCK (never reverse).
NC_GLOBAL_LOCK = threading.RLock()


def _finite_or_none(val: Any, ndigits: int | None = None) -> float | None:
    try:
        fv = float(val)
    except Exception:
        return None
    if not math.isfinite(fv):
        return None
    return round(fv, ndigits) if ndigits is not None else fv


def _validate_slice_bounds(
    info: dict[str, Any] | None,
    starts: list[int] | None,
    counts: list[int] | None,
    is_coord_full: bool,
) -> tuple[list[int] | None, list[int] | None]:
    if info is None:
        return starts, counts
    shape = [int(s) for s in info.get("shape", [])]
    if starts is None and counts is None:
        total = 1
        for s in shape:
            total *= max(1, s)
        elem_bytes = 8 if is_coord_full else 4
        if total * elem_bytes > MAX_SLICE_BYTES:
            raise ValueError(
                f"Requested full slice (~{total * elem_bytes // (1024 * 1024)} MB) exceeds {MAX_SLICE_BYTES // (1024 * 1024)} MB limit"
            )
        return None, None
    if not isinstance(starts, (list, tuple)) or not isinstance(counts, (list, tuple)):
        raise ValueError("starts and counts must both be arrays")
    if len(starts) != len(counts) or len(starts) != len(shape):
        raise ValueError(f"starts/counts rank mismatch (expected {len(shape)})")
    clean_s: list[int] = []
    clean_c: list[int] = []
    total = 1
    for ax, (raw_s, raw_c) in enumerate(zip(starts, counts)):
        if isinstance(raw_s, bool) or isinstance(raw_c, bool):
            raise ValueError("starts/counts must contain integers")
        try:
            si = int(raw_s)
            ci = int(raw_c)
        except Exception as exc:
            raise ValueError("starts/counts must contain integers") from exc
        if si < 0 or ci < 0 or si + ci > shape[ax]:
            raise ValueError(f"Slice out of bounds on axis {ax}: start={si}, count={ci}, len={shape[ax]}")
        clean_s.append(si)
        clean_c.append(ci)
        total *= max(1, ci)
    if total * 4 > MAX_SLICE_BYTES:
        raise ValueError(
            f"Requested slice (~{total * 4 // (1024 * 1024)} MB) exceeds {MAX_SLICE_BYTES // (1024 * 1024)} MB limit"
        )
    return clean_s, clean_c


def _win_short_path(path: str) -> str | None:
    if os.name != "nt":
        return None
    try:
        buf_len = 1024
        buf = ctypes.create_unicode_buffer(buf_len)
        needed = ctypes.windll.kernel32.GetShortPathNameW(path, buf, buf_len)
        if needed >= buf_len:
            buf = ctypes.create_unicode_buffer(needed + 1)
            needed = ctypes.windll.kernel32.GetShortPathNameW(path, buf, needed + 1)
        if needed > 0 and buf.value:
            return buf.value
    except Exception:
        pass
    return None


def _open_nc_unicode_safe(resolved: str) -> tuple[nc.Dataset, bytes | None, str | None]:
    """
    Open a NetCDF file safely on Windows even when the path contains Chinese/non-ASCII
    characters (netCDF-C / HDF5 on Windows often fails with Errno 22 on ANSI fopen).
    Returns (dataset, memory_buffer_ref, temp_hardlink_path).
    """
    # 1. Direct open (fastest for ASCII paths and POSIX systems)
    try:
        with NC_GLOBAL_LOCK:
            return nc.Dataset(resolved, "r"), None, None
    except OSError as direct_err:
        if resolved.isascii():
            raise direct_err

    # 2. Windows 8.3 short path (zero copy, instant, any size)
    short_path = _win_short_path(resolved)
    if short_path and short_path.isascii():
        try:
            with NC_GLOBAL_LOCK:
                return nc.Dataset(short_path, "r"), None, None
        except OSError:
            pass

    file_size = os.path.getsize(resolved)
    ascii_name = os.path.basename(resolved).encode("ascii", "ignore").decode("ascii").strip() or "dataset.nc"
    if not ascii_name.lower().endswith((".nc", ".nc3", ".nc4", ".netcdf")):
        ascii_name = "dataset.nc"

    # 3. Same-drive NTFS hardlink (zero bytes copied, <1 ms, zero extra RAM even for GB files)
    drive = os.path.splitdrive(resolved)[0]
    if os.name == "nt" and drive and drive.isascii():
        link_dir = os.path.join(drive + os.sep, ".browzarr_tmp_links")
        link_path = os.path.join(link_dir, f"{secrets.token_hex(12)}_{ascii_name}")
        try:
            os.makedirs(link_dir, exist_ok=True)
            os.link(resolved, link_path)
            with NC_GLOBAL_LOCK:
                ds = nc.Dataset(link_path, "r")
            return ds, None, link_path
        except Exception:
            try:
                if os.path.exists(link_path):
                    os.unlink(link_path)
                if os.path.isdir(link_dir) and not os.listdir(link_dir):
                    os.rmdir(link_dir)
            except OSError:
                pass

    # 4. Unicode-safe Python binary read -> HDF5 in-memory open (fallback for exFAT/network drives)
    if file_size > MEMORY_OPEN_LIMIT_BYTES:
        raise MemoryError(
            f"File on non-ASCII/network path ({file_size // (1024 * 1024)} MB) exceeds "
            f"{MEMORY_OPEN_LIMIT_BYTES // (1024 * 1024)} MB in-memory open limit. "
            "Move or rename the file to an ASCII path or increase BROWZARR_MEMORY_OPEN_MB."
        )
    with open(resolved, "rb") as fp:
        raw_bytes = fp.read()
    with NC_GLOBAL_LOCK:
        ds = nc.Dataset(ascii_name, "r", memory=raw_bytes)
    return ds, raw_bytes, None


_NUM_TOKEN_RE = re.compile(r"(\d+)")
MULTI_LRU_MAX_OPEN = 16
BIN_SLICE_CACHE_MAX_BYTES = 512 * 1024 * 1024
BIN_SLICE_MAX_ENTRY_BYTES = 128 * 1024 * 1024


def _bin_cache_get(entry: dict[str, Any], key: tuple[Any, ...]) -> tuple[np.ndarray, str, list[int]] | None:
    cache: OrderedDict[tuple[Any, ...], tuple[np.ndarray, str, list[int], int]] | None = entry.get("binSliceCache")
    if not cache or key not in cache:
        return None
    cache.move_to_end(key)
    arr, dtype_name, shape, _nbytes = cache[key]
    return arr, dtype_name, shape


def _bin_cache_put(entry: dict[str, Any], key: tuple[Any, ...], arr: np.ndarray, dtype_name: str, shape: list[int]) -> None:
    nbytes = int(arr.nbytes)
    if arr.size <= 1 or nbytes <= 0 or nbytes > BIN_SLICE_MAX_ENTRY_BYTES:
        return
    cache: OrderedDict[tuple[Any, ...], tuple[np.ndarray, str, list[int], int]] | None = entry.get("binSliceCache")
    if cache is None:
        cache = OrderedDict()
        entry["binSliceCache"] = cache
        entry["binSliceCacheBytes"] = 0
    if key in cache:
        _, _, _, old_bytes = cache.pop(key)
        entry["binSliceCacheBytes"] = max(0, int(entry.get("binSliceCacheBytes", 0)) - old_bytes)
    cache[key] = (arr, dtype_name, shape, nbytes)
    cache.move_to_end(key)
    total = int(entry.get("binSliceCacheBytes", 0)) + nbytes
    while total > BIN_SLICE_CACHE_MAX_BYTES and cache:
        _, (_, _, _, evicted_bytes) = cache.popitem(last=False)
        total = max(0, total - evicted_bytes)
    entry["binSliceCacheBytes"] = total


def _natural_sort_key(file_path: str) -> list[Any]:
    name = os.path.basename(file_path).lower()
    return [int(tok) if tok.isdigit() else tok for tok in _NUM_TOKEN_RE.split(name)]


def _close_cached_handle(handle: tuple[nc.Dataset, bytes | None, str | None]) -> None:
    ds_item, _mem, lp = handle
    with NC_GLOBAL_LOCK:
        try:
            ds_item.close()
        except Exception:
            pass
    if lp:
        try:
            if os.path.exists(lp):
                os.unlink(lp)
            parent = os.path.dirname(lp)
            if os.path.isdir(parent) and not os.listdir(parent):
                os.rmdir(parent)
        except OSError:
            pass


def _detect_unique_inodes(paths: list[str]) -> bool:
    """
    Detect virtual/network filesystems (e.g. WinFsp/SSHFS Z:/X:, some exFAT/SMB mounts)
    where os.stat().st_ino is 0 or shared across distinct files. libhdf5 keys open file
    handles by (dev, ino) and will silently alias distinct files if multiple are kept open.
    """
    sample = paths[:min(4, len(paths))]
    seen: set[tuple[int, int]] = set()
    for p in sample:
        try:
            st = os.stat(p)
            if st.st_ino == 0:
                return False
            key = (int(st.st_dev), int(st.st_ino))
            if key in seen:
                return False
            seen.add(key)
        except OSError:
            return False
    return True


def _get_multi_dataset(entry: dict[str, Any], file_idx: int) -> nc.Dataset:
    """
    Lazy LRU opener for multi-file sessions.
    - Local filesystems with unique inodes: keeps up to MULTI_LRU_MAX_OPEN (16) HDF5 handles open.
    - Network/virtual filesystems with st_ino==0 or shared inodes (e.g. WinFsp/SSHFS Z:):
      strictly closes all existing handles BEFORE opening the next file (max_open = 1),
      completely preventing libhdf5 inode aliasing while keeping RAM minimal.
    """
    cache: OrderedDict[int, tuple[nc.Dataset, bytes | None, str | None]] = entry["multiCache"]
    if file_idx in cache:
        cache.move_to_end(file_idx)
        return cache[file_idx][0]

    with NC_GLOBAL_LOCK:
        unique_inodes = entry.get("uniqueInodes", True)
        if not unique_inodes:
            # Must close ALL currently open handles on this volume BEFORE opening the next path
            for old_idx in list(cache.keys()):
                _close_cached_handle(cache.pop(old_idx))
            entry["ds"] = None
            path = entry["paths"][file_idx]
            ds_item, mem_buf, link_path = _open_nc_unicode_safe(path)
            ds_item.set_auto_maskandscale(True)
            cache[file_idx] = (ds_item, mem_buf, link_path)
            entry["ds"] = ds_item
            return ds_item

        path = entry["paths"][file_idx]
        ds_item, mem_buf, link_path = _open_nc_unicode_safe(path)
        ds_item.set_auto_maskandscale(True)
        cache[file_idx] = (ds_item, mem_buf, link_path)
        cache.move_to_end(file_idx)
        while len(cache) > MULTI_LRU_MAX_OPEN:
            old_idx, old_handle = cache.popitem(last=False)
            if old_idx == 0:
                # Keep file 0 (schema reference) warm when inodes are unique
                cache[old_idx] = old_handle
                cache.move_to_end(old_idx, last=True)
                if len(cache) <= MULTI_LRU_MAX_OPEN:
                    break
                old_idx, old_handle = cache.popitem(last=False)
            _close_cached_handle(old_handle)
        return ds_item


def _get_entry_dataset(entry: dict[str, Any], file_idx: int = 0) -> nc.Dataset:
    if entry.get("multiCache") is not None:
        return _get_multi_dataset(entry, file_idx)
    return entry["ds"]


def _get_cached_coord_1d(entry: dict[str, Any], coord_name: str, fallback_len: int) -> np.ndarray:
    ccache: dict[str, np.ndarray] = entry.setdefault("coordCache", {})
    if coord_name in ccache:
        return ccache[coord_name]
    ds0 = _get_entry_dataset(entry, 0)
    if coord_name in ds0.variables:
        arr, _ = _read_single_ds_var(ds0, coord_name, None, None, True)
        arr = np.asarray(arr, dtype=np.float64).ravel()
    else:
        arr = np.arange(fallback_len, dtype=np.float64)
    ccache[coord_name] = arr
    return arr


def _cleanup_entry_resources(entry: dict[str, Any]) -> None:
    cache = entry.get("multiCache")
    if cache is not None:
        for handle in list(cache.values()):
            _close_cached_handle(handle)
        cache.clear()
        entry["ds"] = None
    else:
        ds = entry.get("ds")
        if ds is not None:
            with NC_GLOBAL_LOCK:
                try:
                    ds.close()
                except Exception:
                    pass
    entry["memBuf"] = None
    link_path = entry.get("linkPath")
    if link_path:
        try:
            if os.path.exists(link_path):
                os.unlink(link_path)
            parent = os.path.dirname(link_path)
            if os.path.isdir(parent) and not os.listdir(parent):
                os.rmdir(parent)
        except OSError:
            pass
        entry["linkPath"] = None


def _decode_time_values(values: list[float], units: str, calendar: str | None) -> list[str]:
    """Decode CF time values including months/years since, 'days since year YYYY-MM-DD',
    MATLAB datenum epoch 'days since 0000-1-1', and packed YYYYMM/YYYYMMDD coordinates."""
    if not values:
        return []
    u_raw = (units or "").strip()
    u_norm = re.sub(r"\bsince\s+year\s+", "since ", u_raw, flags=re.IGNORECASE)
    cal = (calendar or "standard").strip().lower() or "standard"
    arr = np.asarray(values, dtype=np.float64)
    finite_mask = np.isfinite(arr)
    out = [""] * len(values)

    # 1) Packed YYYYMM or YYYYMMDD with empty / unitless units (e.g. IAPv4_Temp time=194001.0, River coastal-stns)
    if (not u_norm or u_norm.lower() in ("unitless", "none", "1")) and finite_mask.any():
        fin = arr[finite_mask]
        if np.all(fin == np.floor(fin)):
            if np.all((fin >= 180001) & (fin <= 219912) & ((fin % 100) >= 1) & ((fin % 100) <= 12)):
                for i, ok in enumerate(finite_mask.tolist()):
                    if ok:
                        iv = int(arr[i])
                        out[i] = f"{iv // 100:04d}-{iv % 100:02d}-15"
                return out
            if np.all((fin >= 18000101) & (fin <= 21991231)):
                for i, ok in enumerate(finite_mask.tolist()):
                    if ok:
                        iv = int(arr[i])
                        y, rem = divmod(iv, 10000)
                        mo, d = divmod(rem, 100)
                        if 1 <= mo <= 12 and 1 <= d <= 31:
                            out[i] = f"{y:04d}-{mo:02d}-{d:02d}"
                        else:
                            out[i] = str(iv)
                return out

    # 1b) Climatological month-of-year (e.g. MEGAN DSW.nc units='Month of year', values 1..12)
    if re.search(r"month\s+of\s+year", u_norm, flags=re.IGNORECASE) and finite_mask.any():
        m_names = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"]
        for i, ok in enumerate(finite_mask.tolist()):
            if ok:
                mi = int(round(arr[i]))
                out[i] = m_names[(mi - 1) % 12] if 1 <= mi <= 12 else str(arr[i])
        return out

    # Normalize non-standard calendar & short epoch strings (e.g. TRENBERTH cal='360', CEDA 'days since 2-1-1 0')
    if cal == "360":
        cal = "360_day"
    u_norm = re.sub(r"\bsince\s+(\d{1,3})-(\d{1,2})-(\d{1,2})\s+0\s*$", lambda m: f"since {int(m.group(1)):04d}-{int(m.group(2)):02d}-{int(m.group(3)):02d} 00:00:00", u_norm, flags=re.IGNORECASE)
    u_norm = re.sub(r"\bsince\s+(\d{1,3})-(\d{1,2})-(\d{1,2})\b", lambda m: f"since {int(m.group(1)):04d}-{int(m.group(2)):02d}-{int(m.group(3)):02d}", u_norm, flags=re.IGNORECASE)

    # 2) Calendar-exact "months since YYYY-MM-DD" & "years since YYYY-MM-DD" (JMA-MLR, WOA23, TRENBERTH)
    m_my = re.match(
        r"^\s*(months?|years?)\s+since\s+(\d{1,4})-(\d{1,2})-(\d{1,2})",
        u_norm,
        flags=re.IGNORECASE,
    )
    if m_my and finite_mask.any():
        mult = 12 if m_my.group(1).lower().startswith("year") else 1
        by, bm, bd = int(m_my.group(2)), int(m_my.group(3)), int(m_my.group(4))
        base_m = by * 12 + (bm - 1)
        day = max(1, min(28, bd))
        for i, ok in enumerate(finite_mask.tolist()):
            if ok:
                total = base_m + int(math.floor(arr[i] * mult))
                y, mo0 = divmod(total, 12)
                out[i] = f"{y:04d}-{mo0 + 1:02d}-{day:02d}"
        return out

    # 3) MATLAB datenum epoch "days since 0000-1-1" (BOA_Argo)
    m_zero = re.match(r"^\s*days?\s+since\s+0{1,4}-0?1-0?1\b", u_norm, flags=re.IGNORECASE)
    if m_zero and finite_mask.any():
        from datetime import timedelta
        epoch = datetime(1, 1, 1)
        any_ok = False
        for i, ok in enumerate(finite_mask.tolist()):
            if ok:
                try:
                    dt = epoch + timedelta(days=float(arr[i]) - 366.0)
                    out[i] = f"{dt.year:04d}-{dt.month:02d}-{dt.day:02d}"
                    any_ok = True
                except (OverflowError, ValueError):
                    out[i] = ""
        if any_ok:
            return out

    # 4) Standard cftime decode
    if cftime is not None and u_norm and "since" in u_norm.lower():
        try:
            if finite_mask.any():
                dates = cftime.num2date(arr[finite_mask], units=u_norm, calendar=cal)
                idx = 0
                for i, ok in enumerate(finite_mask.tolist()):
                    if ok:
                        d = dates[idx]
                        out[i] = f"{d.year:04d}-{d.month:02d}-{d.day:02d}"
                        idx += 1
            return out
        except Exception:
            pass
    return [str(v) for v in values]


_DATE_PATTERNS = [
    # YYYYMMDD (skip production timestamps prefixed by P/p like P20201106)
    (re.compile(r"(?<![pPvV\d])((?:18|19|20|21)\d{2})(0[1-9]|1[0-2])(0[1-9]|[12]\d|3[01])(?!\d)"), "day"),
    # YYYY-MM-DD or YYYY_MM_DD
    (re.compile(r"(?<!\d)((?:18|19|20|21)\d{2})[-_](0[1-9]|1[0-2])[-_](0[1-9]|[12]\d|3[01])(?!\d)"), "day"),
    # year_YYYY_month_MM (e.g. IAPv4_Temp_monthly_1_6000m_year_1940_month_01.nc)
    (re.compile(r"year[-_]?((?:18|19|20|21)\d{2})[-_]?month[-_]?(0[1-9]|1[0-2]|[1-9])(?!\d)", re.IGNORECASE), "month"),
    # yYYYY_mMM (e.g. dt_global_allsat_eke_y1993_m01.nc)
    (re.compile(r"(?<![a-zA-Z\d])y((?:18|19|20|21)\d{2})[-_]?m(0[1-9]|1[0-2]|[1-9])(?!\d)", re.IGNORECASE), "month"),
    # YYYY-MM or YYYY_MM (two-digit month)
    (re.compile(r"(?<!\d)((?:18|19|20|21)\d{2})[-_](0[1-9]|1[0-2])(?!\d)"), "month"),
    # YYYY_M (single-digit month, e.g. WOD_CAS_T_S_1940_1.nc, avoiding year ranges like 1993_2018)
    (re.compile(r"(?<!\d)((?:18|19|20|21)\d{2})[-_]([1-9])(?=[_\-.]|$)"), "month"),
    # YYYYMM (e.g. EN.4.2.2.f.analysis.c14.190001.nc)
    (re.compile(r"(?<![pPvV\d])((?:18|19|20|21)\d{2})(0[1-9]|1[0-2])(?!\d)"), "month"),
    # Standalone 4-digit year fallback (e.g. IOCAS_pCO2_180x360x12_1992.nc, JMA_co2map_1990_v2024.nc)
    (re.compile(r"(?<![pPvV\d])((?:18|19|20|21)\d{2})(?=[_\-.]|$)"), "year"),
]


def _extract_date_and_pattern(file_path: str) -> tuple[tuple[int, int, int] | None, str]:
    date_tuple, pattern_key, _prec = _extract_date_detail(file_path)
    return date_tuple, pattern_key


def _extract_date_detail(file_path: str) -> tuple[tuple[int, int, int] | None, str, str]:
    name = os.path.basename(file_path)
    for pat, precision in _DATE_PATTERNS:
        m = pat.search(name)
        if m:
            y = int(m.group(1))
            mo = int(m.group(2)) if m.lastindex and m.lastindex >= 2 else 1
            d = int(m.group(3)) if m.lastindex and m.lastindex >= 3 else 15
            pattern_key = name[: m.start()] + "<DATE>" + name[m.end() :]
            return (y, mo, d), pattern_key, precision
    return None, name, "none"


def _detect_single_file_time(ds: nc.Dataset, file_path: str, full_meta: list[dict[str, Any]]) -> dict[str, Any] | None:
    """Detect timestamp for a single NetCDF file from its time variable (if length 1 and valid)
    or cleanly from its filename (covers 0-time satellite files & broken-units files)."""
    time_names = {"time", "valid_time", "t", "date_time", "juld", "tmnth", "t_mnth", "times", "time_counter"}
    # Skip filename date fallback when the file already has a multi-step time axis (avoids matching product years like SOCATv2025)
    for m in full_meta:
        nm = str(m.get("name") or "").lower()
        if nm in time_names and m.get("shape") and int(m["shape"][0]) > 1:
            return None
    for m in full_meta:
        nm = str(m.get("name") or "").lower()
        if nm in time_names and m.get("shape") and m["shape"][0] == 1:
            try:
                _, tv = resolve_group_and_var(ds, m["name"])
                raw = np.asarray(tv[:1], dtype=np.float64).ravel()
                attrs = m.get("attributes") or {}
                u_val = attrs.get("units", "")
                if isinstance(u_val, list):
                    u_val = u_val[0] if u_val else ""
                cal_val = attrs.get("calendar", "standard")
                if isinstance(cal_val, list):
                    cal_val = cal_val[0] if cal_val else "standard"
                dec = _decode_time_values(raw.tolist(), str(u_val), str(cal_val))
                if dec and len(dec[0]) >= 7 and dec[0][:4].isdigit():
                    parts = dec[0].split("-")
                    y, mo = int(parts[0]), int(parts[1])
                    d = int(parts[2]) if len(parts) >= 3 else 15
                    return {
                        "label": dec[0][:10],
                        "source": "time_var",
                        "year": y,
                        "month": mo,
                        "day": d,
                        "precision": "day",
                    }
            except Exception:
                pass
    dt, _pk, prec = _extract_date_detail(file_path)
    if dt is not None:
        y, mo, d = dt
        if prec == "year":
            lbl = f"{y:04d}"
        elif prec == "month":
            lbl = f"{y:04d}-{mo:02d}"
        else:
            lbl = f"{y:04d}-{mo:02d}-{d:02d}"
        return {
            "label": lbl,
            "source": "filename",
            "year": y,
            "month": mo,
            "day": d,
            "precision": prec,
        }
    return None


def _group_consistent_multi_files(paths: list[str]) -> tuple[list[str], list[str], list[tuple[int, int, int] | None]]:
    """
    Keep only files matching the dominant series filename pattern (e.g. keep all 1,512
    EN.4.2.2.f.analysis.c14.<DATE>.nc files while cleanly skipping derived summary files
    such as en4_monthly_sss_anom_1990_2020clim.nc sitting in the same folder).
    """
    if len(paths) <= 2:
        dates = [_extract_date_and_pattern(p)[0] for p in paths]
        return paths, [], dates

    parsed = [_extract_date_and_pattern(p) for p in paths]
    dated_keys = [k for d, k in parsed if d is not None]
    if not dated_keys:
        return paths, [], [None] * len(paths)

    top_key, top_count = Counter(dated_keys).most_common(1)[0]
    if top_count >= 2 and top_count < len(paths):
        kept_paths: list[str] = []
        kept_dates: list[tuple[int, int, int] | None] = []
        skipped: list[str] = []
        for p, (d, k) in zip(paths, parsed):
            if d is not None and k == top_key:
                kept_paths.append(p)
                kept_dates.append(d)
            else:
                skipped.append(os.path.basename(p))
        return kept_paths, skipped, kept_dates

    return paths, [], [d for d, _ in parsed]


def _dates_to_cf_nums(dates: list[tuple[int, int, int]], units: str, calendar: str | None) -> list[float] | None:
    if not units or "since" not in units.lower():
        return None
    cal = (calendar or "standard").strip() or "standard"
    if cftime is not None:
        try:
            objs = [cftime.datetime(y, mo, d, calendar=cal) for (y, mo, d) in dates]
            nums = cftime.date2num(objs, units, calendar=cal)
            return [float(x) for x in np.asarray(nums).ravel().tolist()]
        except Exception:
            pass
    # Fallback for standard Gregorian "days since YYYY-MM-DD"
    m = re.search(r"days\s+since\s+(\d{4})-(\d{1,2})-(\d{1,2})", units, re.IGNORECASE)
    if m:
        try:
            epoch = datetime(int(m.group(1)), int(m.group(2)), int(m.group(3)))
            return [float((datetime(y, mo, d) - epoch).days) for (y, mo, d) in dates]
        except Exception:
            pass
    return None


def _norm_cdf(z: float) -> float:
    return 0.5 * (1.0 + math.erf(z / math.sqrt(2.0)))


def _approx_two_tailed_p(t_abs: float, df: int) -> float:
    if not math.isfinite(t_abs) or df <= 0:
        return 1.0
    if df >= 30:
        return max(0.0, min(1.0, 2.0 * (1.0 - _norm_cdf(t_abs))))
    # Cornish-Fisher / Hill approximation good for df >= 3
    x = t_abs * (1.0 - 1.0 / (4.0 * df)) / math.sqrt(1.0 + (t_abs * t_abs) / (2.0 * df))
    return max(0.0, min(1.0, 2.0 * (1.0 - _norm_cdf(x))))


def _t_crit_95(df: int) -> float:
    # Accurate two-tailed alpha=0.05 Student-t critical value lookup / approximation
    table = {
        1: 12.706, 2: 4.303, 3: 3.182, 4: 2.776, 5: 2.571,
        6: 2.447, 7: 2.365, 8: 2.306, 9: 2.262, 10: 2.228,
        12: 2.179, 15: 2.131, 20: 2.086, 25: 2.060, 30: 2.042,
        40: 2.021, 60: 2.000, 120: 1.980,
    }
    if df in table:
        return table[df]
    if df > 120:
        return 1.960
    keys = sorted(table.keys())
    for a, b in zip(keys, keys[1:]):
        if a <= df <= b:
            return table[a] + (table[b] - table[a]) * (df - a) / (b - a)
    return 1.960


def _decode_single_year_month(val: float, units: str, calendar: str | None) -> tuple[int, int, int] | None:
    if not units or "since" not in units.lower() or not math.isfinite(val):
        return None
    cal = (calendar or "standard").strip() or "standard"
    if cftime is not None:
        try:
            dt = cftime.num2date(val, units, calendar=cal)
            return int(dt.year), int(dt.month), int(dt.day)
        except Exception:
            pass
    return None


def _get_session_time_records(entry: dict[str, Any]) -> list[dict[str, Any]]:
    """
    Returns exact per-step records [{fileIdx, localT, year, month, day, label, fracYear, cfNum}]
    in O(1) when filenames carry dates (zero drift, zero SSHFS lag even for 1,512 files!).
    """
    cached = entry.get("timeRecords")
    if cached is not None:
        return cached

    multi = entry.get("multi")
    if not multi:
        return []
    tdim = multi.get("timeDim")
    if not tdim:
        return []
    t_per_file = int(multi.get("tPerFile", 1))
    dates: list[tuple[int, int, int] | None] = multi.get("fileDates") or []
    t_units = str(multi.get("timeUnits") or "")
    t_cal = multi.get("timeCalendar")
    paths = entry["paths"]

    records: list[dict[str, Any]] = []
    if len(dates) == len(paths) and all(d is not None for d in dates) and t_per_file == 1:
        typed_dates = [d for d in dates if d is not None]
        cf_nums = _dates_to_cf_nums(typed_dates, t_units, t_cal)
        for idx, (y, mo, day) in enumerate(typed_dates):
            cfv = cf_nums[idx] if (cf_nums is not None and idx < len(cf_nums)) else float(idx)
            records.append({
                "fileIdx": idx,
                "localT": 0,
                "year": y,
                "month": mo,
                "day": day,
                "label": f"{y:04d}-{mo:02d}" if (day == 1 or day == 15) else f"{y:04d}-{mo:02d}-{day:02d}",
                "fracYear": y + (mo - 0.5) / 12.0,
                "cfNum": cfv,
            })
    else:
        # Fallback: inspect first/last or up to 120 files' time values
        total_files = len(paths)
        if total_files <= 120:
            for idx in range(total_files):
                ds_i = _get_multi_dataset(entry, idx)
                vals, _ = _read_single_ds_var(ds_i, tdim, None, None, True)
                for lt, raw_v in enumerate(np.asarray(vals).ravel().tolist()):
                    fv = float(raw_v)
                    parsed = _decode_single_year_month(fv, t_units, t_cal)
                    if parsed:
                        y, mo, day = parsed
                        lbl = f"{y:04d}-{mo:02d}"
                        fy = y + (mo - 0.5) / 12.0
                    else:
                        y, mo, day = 0, ((lt % 12) + 1), 15
                        lbl = f"#{idx * t_per_file + lt + 1}"
                        fy = float(idx * t_per_file + lt) / 12.0
                    records.append({
                        "fileIdx": idx,
                        "localT": lt,
                        "year": y,
                        "month": mo,
                        "day": day,
                        "label": lbl,
                        "fracYear": fy,
                        "cfNum": fv,
                    })
        else:
            for idx in range(total_files):
                d = dates[idx] if idx < len(dates) else None
                for lt in range(t_per_file):
                    if d:
                        y, mo, day = d
                        lbl = f"{y:04d}-{mo:02d}"
                        fy = y + (mo - 0.5) / 12.0
                    else:
                        y, mo, day = 0, ((idx * t_per_file + lt) % 12) + 1, 15
                        lbl = f"#{idx * t_per_file + lt + 1}"
                        fy = float(idx * t_per_file + lt) / 12.0
                    records.append({
                        "fileIdx": idx,
                        "localT": lt,
                        "year": y,
                        "month": mo,
                        "day": day,
                        "label": lbl,
                        "fracYear": fy,
                        "cfNum": float(idx * t_per_file + lt),
                    })

    entry["timeRecords"] = records
    return records


def compute_point_timeseries(
    entry: dict[str, Any],
    var_name: str,
    lat_idx: int,
    lon_idx: int,
    depth_idx: int | None = None,
    year_start: int | None = None,
    year_end: int | None = None,
    stride: int = 1,
) -> dict[str, Any]:
    t0_wall = _time.perf_counter()
    stride = max(1, int(stride))
    cache_key = (var_name, int(lat_idx), int(lon_idx), int(depth_idx) if depth_idx is not None else -1, year_start, year_end, stride)
    with entry["lock"]:
        ts_cache: OrderedDict[Any, dict[str, Any]] = entry.setdefault("tsCache", OrderedDict())
        if cache_key in ts_cache:
            ts_cache.move_to_end(cache_key)
            return ts_cache[cache_key]

        info = entry["metaByName"].get(var_name)
        if info is None:
            raise KeyError(f"Unknown variable: {var_name}")
        dims: list[str] = info["dimensions"]
        shape: list[int] = info["shape"]
        multi = entry.get("multi")
        tdim = multi.get("timeDim") if multi else None
        if not tdim or tdim not in dims:
            raise ValueError(f"Variable {var_name} has no merged time dimension")

        lat_ax = next((i for i, d in enumerate(dims) if d.lower() in ("lat", "latitude", "y", "nav_lat")), -1)
        lon_ax = next((i for i, d in enumerate(dims) if d.lower() in ("lon", "longitude", "x", "nav_lon")), -1)
        dep_ax = next((i for i, d in enumerate(dims) if d.lower() in ("depth", "dep", "lev", "level", "z", "plev", "pressure")), -1)
        t_ax = dims.index(tdim)

        if lat_ax < 0 or lon_ax < 0:
            raise ValueError(f"Could not detect lat/lon axes for {var_name}: {dims}")
        li = max(0, min(shape[lat_ax] - 1, int(lat_idx)))
        lo = max(0, min(shape[lon_ax] - 1, int(lon_idx)))
        di = max(0, min(shape[dep_ax] - 1, int(depth_idx or 0))) if dep_ax >= 0 else None

        records = _get_session_time_records(entry)
        selected = [
            r for r in records
            if (year_start is None or r["year"] == 0 or r["year"] >= year_start)
            and (year_end is None or r["year"] == 0 or r["year"] <= year_end)
        ]
        selected = selected[::stride]
        if not selected:
            raise ValueError("No timesteps match the selected year range")

        out_labels: list[str] = []
        out_years: list[float] = []
        out_values: list[float | None] = []
        valid_x: list[float] = []
        valid_y: list[float] = []

        # Read strictly 1 scalar per timestep (minimal HDF5/network I/O)
        for r in selected:
            ds_i = _get_multi_dataset(entry, r["fileIdx"])
            starts = [0] * len(dims)
            counts = [1] * len(dims)
            starts[t_ax] = r["localT"]
            starts[lat_ax] = li
            starts[lon_ax] = lo
            if dep_ax >= 0 and di is not None:
                starts[dep_ax] = di
            arr, _ = _read_single_ds_var(ds_i, var_name, starts, counts, False)
            v = float(np.asarray(arr).ravel()[0]) if arr.size else float("nan")
            out_labels.append(r["label"])
            out_years.append(float(r["fracYear"]))
            if math.isfinite(v):
                out_values.append(round(v, 5))
                valid_x.append(float(r["fracYear"]))
                valid_y.append(v)
            else:
                out_values.append(None)

        trend_info = None
        if len(valid_x) >= 4:
            xa = np.asarray(valid_x, dtype=np.float64)
            ya = np.asarray(valid_y, dtype=np.float64)
            xm = float(xa.mean())
            ym = float(ya.mean())
            dx = xa - xm
            dy = ya - ym
            sxx = float(np.dot(dx, dx))
            if sxx > 1e-12:
                slope = float(np.dot(dx, dy) / sxx)
                intercept = ym - slope * xm
                resid = ya - (intercept + slope * xa)
                sse = float(np.dot(resid, resid))
                sst = float(np.dot(dy, dy))
                r2 = max(0.0, min(1.0, 1.0 - sse / sst)) if sst > 1e-12 else 0.0
                df = len(xa) - 2
                se = math.sqrt((sse / df) / sxx) if (df > 0 and sxx > 0) else 0.0
                t_stat = abs(slope / se) if se > 1e-15 else 0.0
                p_val = _approx_two_tailed_p(t_stat, df)
                trend_info = {
                    "slopePerYear": slope,
                    "slopePerDecade": slope * 10.0,
                    "intercept": intercept,
                    "r2": r2,
                    "pValue": p_val,
                    "n": len(xa),
                }

        # Lookup actual coordinate values from cached 1D coords (zero extra SSHFS open on Z:)
        lat_arr = _get_cached_coord_1d(entry, dims[lat_ax], shape[lat_ax])
        lon_arr = _get_cached_coord_1d(entry, dims[lon_ax], shape[lon_ax])
        lat_v = _finite_or_none(lat_arr[li]) if li < lat_arr.size else float(li)
        lon_v = _finite_or_none(lon_arr[lo]) if lo < lon_arr.size else float(lo)
        if dep_ax >= 0 and di is not None:
            dep_arr = _get_cached_coord_1d(entry, dims[dep_ax], shape[dep_ax])
            dep_v = _finite_or_none(dep_arr[di]) if di < dep_arr.size else float(di)
            dep_meta = entry["metaByName"].get(dims[dep_ax], {})
            dep_u = str(dep_meta.get("attributes", {}).get("units", ""))
        else:
            dep_v = None
            dep_u = ""
        var_u = str(info.get("attributes", {}).get("units", ""))

        res = {
            "variable": var_name,
            "lat": lat_v,
            "lon": lon_v,
            "latIdx": li,
            "lonIdx": lo,
            "depth": dep_v,
            "depthIdx": di,
            "depthUnit": dep_u,
            "unit": var_u,
            "labels": out_labels,
            "xValues": out_years,
            "values": out_values,
            "validCount": len(valid_x),
            "sampledCount": len(selected),
            "totalCount": len(records),
            "trend": trend_info,
            "elapsedMs": round((_time.perf_counter() - t0_wall) * 1000.0, 1),
        }
        ts_cache[cache_key] = res
        while len(ts_cache) > 64:
            ts_cache.popitem(last=False)
        return res


def compute_point_profile(
    entry: dict[str, Any],
    var_name: str,
    lat_idx: int,
    lon_idx: int,
    time_idx: int = 0,
) -> dict[str, Any]:
    """
    Extract a single grid-cell vertical depth profile (depth[0..D-1], value[0..D-1])
    at a chosen timestep. Opens strictly 1 file on multi-file merged datasets and caches
    results (LRU 64) for instant depth/time inspection.
    """
    t0_wall = _time.perf_counter()
    cache_key = (var_name, int(lat_idx), int(lon_idx), int(time_idx))
    with entry["lock"]:
        prof_cache: OrderedDict[Any, dict[str, Any]] = entry.setdefault("profileCache", OrderedDict())
        if cache_key in prof_cache:
            prof_cache.move_to_end(cache_key)
            return prof_cache[cache_key]

        info = entry["metaByName"].get(var_name)
        if info is None:
            raise KeyError(f"Unknown variable: {var_name}")
        dims: list[str] = info["dimensions"]
        shape: list[int] = info["shape"]

        lat_ax = next((i for i, d in enumerate(dims) if d.lower() in ("lat", "latitude", "y", "nav_lat")), -1)
        lon_ax = next((i for i, d in enumerate(dims) if d.lower() in ("lon", "longitude", "x", "nav_lon")), -1)
        dep_ax = next((i for i, d in enumerate(dims) if d.lower() in ("depth", "dep", "lev", "level", "z", "plev", "pressure")), -1)
        t_ax = next((i for i, d in enumerate(dims) if d.lower() in ("time", "t", "times", "date")), -1)

        if dep_ax < 0:
            raise ValueError(f"Variable {var_name} has no depth dimension: {dims}")
        if lat_ax < 0 or lon_ax < 0:
            raise ValueError(f"Could not detect lat/lon axes for {var_name}: {dims}")

        li = max(0, min(shape[lat_ax] - 1, int(lat_idx)))
        lo = max(0, min(shape[lon_ax] - 1, int(lon_idx)))
        n_dep = int(shape[dep_ax])

        multi = entry.get("multi")
        tdim = multi.get("timeDim") if multi else None
        t_label = f"#{int(time_idx) + 1}"
        clamped_t = 0

        if multi and tdim and tdim in dims:
            records = _get_session_time_records(entry)
            if not records:
                raise ValueError("No time records available for multi-file dataset")
            clamped_t = max(0, min(len(records) - 1, int(time_idx)))
            rec = records[clamped_t]
            t_label = rec["label"]
            ds_i = _get_multi_dataset(entry, rec["fileIdx"])
            starts = [0] * len(dims)
            counts = [1] * len(dims)
            starts[lat_ax] = li
            starts[lon_ax] = lo
            starts[dep_ax] = 0
            counts[dep_ax] = n_dep
            if t_ax >= 0:
                starts[t_ax] = rec["localT"]
            arr, _ = _read_single_ds_var(ds_i, var_name, starts, counts, False)
        else:
            ds0 = _get_entry_dataset(entry, 0)
            starts = [0] * len(dims)
            counts = [1] * len(dims)
            starts[lat_ax] = li
            starts[lon_ax] = lo
            starts[dep_ax] = 0
            counts[dep_ax] = n_dep
            if t_ax >= 0:
                clamped_t = max(0, min(shape[t_ax] - 1, int(time_idx)))
                starts[t_ax] = clamped_t
                t_arr = _get_cached_coord_1d(entry, dims[t_ax], shape[t_ax])
                t_meta = entry["metaByName"].get(dims[t_ax], {})
                t_units = str(t_meta.get("attributes", {}).get("units", ""))
                t_cal = t_meta.get("attributes", {}).get("calendar")
                if clamped_t < t_arr.size:
                    parsed = _decode_single_year_month(float(t_arr[clamped_t]), t_units, str(t_cal) if t_cal else None)
                    t_label = f"{parsed[0]:04d}-{parsed[1]:02d}" if parsed else f"{float(t_arr[clamped_t]):g}"
            arr, _ = _read_single_ds_var(ds0, var_name, starts, counts, False)

        vals_np = np.asarray(arr, dtype=np.float64).ravel()
        dep_arr = _get_cached_coord_1d(entry, dims[dep_ax], n_dep)
        lat_arr = _get_cached_coord_1d(entry, dims[lat_ax], shape[lat_ax])
        lon_arr = _get_cached_coord_1d(entry, dims[lon_ax], shape[lon_ax])

        depths_out: list[float | None] = []
        values_out: list[float | None] = []
        valid_vals: list[float] = []
        for k in range(n_dep):
            dv = float(dep_arr[k]) if k < dep_arr.size else float(k)
            depths_out.append(_finite_or_none(dv, 3))
            vv = float(vals_np[k]) if k < vals_np.size else float("nan")
            if math.isfinite(vv):
                rv = round(vv, 5)
                values_out.append(rv)
                valid_vals.append(vv)
            else:
                values_out.append(None)

        dep_meta = entry["metaByName"].get(dims[dep_ax], {})
        dep_u = str(dep_meta.get("attributes", {}).get("units", ""))
        var_u = str(info.get("attributes", {}).get("units", ""))

        surface_val = valid_vals[0] if valid_vals else None
        bottom_val = valid_vals[-1] if valid_vals else None
        res = {
            "variable": var_name,
            "lat": _finite_or_none(lat_arr[li]) if li < lat_arr.size else float(li),
            "lon": _finite_or_none(lon_arr[lo]) if lo < lon_arr.size else float(lo),
            "latIdx": li,
            "lonIdx": lo,
            "timeIdx": clamped_t,
            "timeLabel": t_label,
            "depthUnit": dep_u,
            "unit": var_u,
            "depths": depths_out,
            "values": values_out,
            "validCount": len(valid_vals),
            "totalCount": n_dep,
            "min": round(min(valid_vals), 5) if valid_vals else None,
            "max": round(max(valid_vals), 5) if valid_vals else None,
            "mean": round(sum(valid_vals) / len(valid_vals), 5) if valid_vals else None,
            "surfaceVal": round(surface_val, 5) if surface_val is not None else None,
            "bottomVal": round(bottom_val, 5) if bottom_val is not None else None,
            "elapsedMs": round((_time.perf_counter() - t0_wall) * 1000.0, 1),
        }
        prof_cache[cache_key] = res
        while len(prof_cache) > 64:
            prof_cache.popitem(last=False)
        return res


from collections import OrderedDict


_TEMPORAL_JOBS_LOCK = threading.Lock()
_TEMPORAL_JOBS: "OrderedDict[str, dict[str, Any]]" = OrderedDict()
_TEMPORAL_JOB_MAX = 16


def _prune_temporal_jobs_locked() -> None:
    now = _time.perf_counter()
    dead = [
        jid for jid, j in _TEMPORAL_JOBS.items()
        if j.get("status") != "running" and (now - j.get("updatedAt", now)) > 300.0
    ]
    for jid in dead:
        _TEMPORAL_JOBS.pop(jid, None)
    while len(_TEMPORAL_JOBS) > _TEMPORAL_JOB_MAX:
        first_id = next(iter(_TEMPORAL_JOBS))
        if _TEMPORAL_JOBS[first_id].get("status") == "running":
            break
        _TEMPORAL_JOBS.pop(first_id, None)


def _cache_get(cache: "OrderedDict[Any, Any]", key: Any) -> Any:
    val = cache.get(key)
    if val is not None:
        cache.move_to_end(key)
    return val


def _cache_put(cache: "OrderedDict[Any, Any]", key: Any, val: Any, max_items: int) -> None:
    cache[key] = val
    cache.move_to_end(key)
    while len(cache) > max_items:
        cache.popitem(last=False)


class _TemporalCancelledError(RuntimeError):
    pass


def compute_temporal_field(
    entry: dict[str, Any],
    var_name: str,
    mode: str,
    depth_idx: int | None = None,
    target_month: int | None = None,
    target_time_idx: int | None = None,
    year_start: int | None = None,
    year_end: int | None = None,
    stride: int = 1,
    progress_cb: Any = None,
    cancel_check: Any = None,
) -> tuple[np.ndarray, np.ndarray | None, dict[str, Any]]:
    """
    Constant-RAM streaming temporal statistics across arbitrary multi-file NetCDF datasets
    (e.g. 774 GLOBAL_DO files / 49 GB or 1,512 EN4 files / 45 GB) for one depth layer at a time.
    Uses centered OLS accumulators (full float64 precision), per-session result/climatology LRU
    caches (instant repeat queries & anomaly month switching), progress callbacks, and cancellation.
    """
    t0_wall = _time.perf_counter()
    stride = max(1, int(stride))
    mode = mode.lower().strip()
    season_months = {
        "djf": {12, 1, 2},
        "mam": {3, 4, 5},
        "jja": {6, 7, 8},
        "son": {9, 10, 11},
    }

    with entry["lock"]:
        info = entry["metaByName"].get(var_name)
        if info is None:
            raise KeyError(f"Unknown variable: {var_name}")
        dims: list[str] = info["dimensions"]
        shape: list[int] = info["shape"]
        multi = entry.get("multi")
        tdim = multi.get("timeDim") if multi else None
        if not tdim or tdim not in dims:
            raise ValueError(f"Variable {var_name} has no merged time dimension")

        lat_ax = next((i for i, d in enumerate(dims) if d.lower() in ("lat", "latitude", "y", "nav_lat")), -1)
        lon_ax = next((i for i, d in enumerate(dims) if d.lower() in ("lon", "longitude", "x", "nav_lon")), -1)
        dep_ax = next((i for i, d in enumerate(dims) if d.lower() in ("depth", "dep", "lev", "level", "z", "plev", "pressure")), -1)
        t_ax = dims.index(tdim)

        ny = shape[lat_ax] if lat_ax >= 0 else 1
        nx = shape[lon_ax] if lon_ax >= 0 else 1
        di = max(0, min(shape[dep_ax] - 1, int(depth_idx or 0))) if dep_ax >= 0 else None

        records = _get_session_time_records(entry)
        if not records:
            raise ValueError("No time records available for temporal computation")
        base_records = [
            r for r in records
            if (year_start is None or r["year"] == 0 or r["year"] >= year_start)
            and (year_end is None or r["year"] == 0 or r["year"] <= year_end)
        ]

        # Determine target month for anomaly mode
        anomaly_rec = None
        if mode == "anomaly":
            tidx = max(0, min(len(records) - 1, int(target_time_idx or 0)))
            anomaly_rec = records[tidx]
            target_month = anomaly_rec["month"]

        if mode in season_months:
            wanted = season_months[mode]
            selected = [r for r in base_records if r["month"] in wanted][::stride]
        elif mode in ("climatology", "anomaly"):
            if target_month is not None and 1 <= int(target_month) <= 12:
                tm = int(target_month)
                selected = [r for r in base_records if r["month"] == tm][::stride]
            else:
                selected = base_records[::stride]
        else:
            selected = base_records[::stride]

        if not selected:
            raise ValueError("No timesteps match the selected mode / year range")

        temporal_cache: "OrderedDict[Any, Any]" = entry.setdefault("temporalCache", OrderedDict())
        clim_cache: "OrderedDict[Any, Any]" = entry.setdefault("climCache", OrderedDict())
        norm_month = int(target_month) if (target_month is not None and 1 <= int(target_month) <= 12) else None
        norm_tidx = int(target_time_idx or 0) if mode == "anomaly" else None
        result_key = (var_name, mode, di, norm_month, norm_tidx, year_start, year_end, stride)
        cached_res = _cache_get(temporal_cache, result_key)
        if cached_res is not None:
            c_arr, c_sig, c_meta = cached_res
            hit_meta = dict(c_meta)
            hit_meta["cached"] = True
            hit_meta["elapsedMs"] = round((_time.perf_counter() - t0_wall) * 1000.0, 1)
            if progress_cb:
                progress_cb(len(selected), len(selected), "cache hit", True)
            return c_arr, c_sig, hit_meta

        def read_2d(rec: dict[str, Any]) -> np.ndarray:
            ds_i = _get_multi_dataset(entry, rec["fileIdx"])
            starts = [0] * len(dims)
            counts = list(shape)
            starts[t_ax] = rec["localT"]
            counts[t_ax] = 1
            if dep_ax >= 0 and di is not None:
                starts[dep_ax] = di
                counts[dep_ax] = 1
            arr, _ = _read_single_ds_var(ds_i, var_name, starts, counts, False)
            arr2d = np.squeeze(arr)
            if arr2d.ndim == 2:
                if lat_ax >= 0 and lon_ax >= 0 and lat_ax > lon_ax:
                    arr2d = arr2d.T
            else:
                if arr2d.size != ny * nx:
                    raise ValueError(f"Cannot reshape temporal slice of size {arr2d.size} into ({ny}, {nx})")
                arr2d = arr2d.reshape(ny, nx)
            return arr2d

        total_steps = len(selected)
        sig_mask: np.ndarray | None = None
        sig_pct: float | None = None

        if mode == "trend":
            n_acc = np.zeros((ny, nx), dtype=np.int32)
            sx = np.zeros((ny, nx), dtype=np.float64)
            sxx = np.zeros((ny, nx), dtype=np.float64)
            sy = np.zeros((ny, nx), dtype=np.float64)
            sxy = np.zeros((ny, nx), dtype=np.float64)
            syy = np.zeros((ny, nx), dtype=np.float64)
            # Center time coordinate at x0 to avoid catastrophic cancellation in Sxx = sum(x^2) - (sum x)^2 / n
            x0 = float(selected[0]["fracYear"])

            for step_i, r in enumerate(selected, 1):
                if cancel_check and cancel_check():
                    raise _TemporalCancelledError("Cancelled by user")
                sl = np.asarray(read_2d(r), dtype=np.float64)
                fin = np.isfinite(sl)
                dx = float(r["fracYear"]) - x0
                n_acc[fin] += 1
                v = sl[fin]
                sx[fin] += dx
                sxx[fin] += dx * dx
                sy[fin] += v
                sxy[fin] += dx * v
                syy[fin] += v * v
                if progress_cb:
                    progress_cb(step_i, total_steps, str(r.get("label", "")), False)

            out = np.full((ny, nx), np.nan, dtype=np.float32)
            sig_mask = np.zeros((ny, nx), dtype=np.uint8)
            valid = n_acc >= 6
            if np.any(valid):
                nf = n_acc[valid].astype(np.float64)
                sxx_c = sxx[valid] - (sx[valid] * sx[valid]) / nf
                sxy_c = sxy[valid] - (sx[valid] * sy[valid]) / nf
                syy_c = syy[valid] - (sy[valid] * sy[valid]) / nf
                good = sxx_c > 1e-12
                slope = np.zeros_like(nf)
                slope[good] = sxy_c[good] / sxx_c[good]
                # Exact residual variance & two-tailed Student-t significance (p < 0.05)
                sse = np.maximum(0.0, syy_c - slope * sxy_c)
                df = np.maximum(1.0, nf - 2.0)
                se = np.sqrt((sse / df) / np.maximum(sxx_c, 1e-12))
                t_abs = np.where(se > 1e-15, np.abs(slope / np.maximum(se, 1e-15)), 0.0)
                sig_local = np.zeros(nf.shape, dtype=np.uint8)
                df_int = df.astype(np.int32)
                for k_df in np.unique(df_int):
                    crit = _t_crit_95(int(k_df))
                    mask_df = (df_int == k_df) & good & (t_abs >= crit)
                    sig_local[mask_df] = 1
                vals_out = np.full_like(nf, np.nan, dtype=np.float64)
                vals_out[good] = slope[good] * 10.0  # per decade!
                out[valid] = vals_out.astype(np.float32)
                sig_mask[valid] = sig_local
                fin_count = int(np.sum(np.isfinite(out)))
                sig_pct = float(np.sum(sig_mask == 1) / fin_count * 100.0) if fin_count else 0.0
            label_zh = "多文件线性趋势 (/10yr)"
            label_en = "Multi-file Trend (/10yr)"
        else:
            clim_key = (var_name, di, norm_month if mode in ("climatology", "anomaly") else mode, year_start, year_end, stride)
            mean_arr = _cache_get(clim_cache, clim_key) if mode in ("climatology", "anomaly") else None
            cached_cur_sl: np.ndarray | None = None
            used_clim_cache = mean_arr is not None
            if mean_arr is None:
                sum_acc = np.zeros((ny, nx), dtype=np.float64)
                cnt_acc = np.zeros((ny, nx), dtype=np.int32)
                target_file = anomaly_rec["fileIdx"] if anomaly_rec is not None else -1
                target_lt = anomaly_rec["localT"] if anomaly_rec is not None else -1
                for step_i, r in enumerate(selected, 1):
                    if cancel_check and cancel_check():
                        raise _TemporalCancelledError("Cancelled by user")
                    sl_raw = read_2d(r)
                    if anomaly_rec is not None and r["fileIdx"] == target_file and r["localT"] == target_lt:
                        cached_cur_sl = np.asarray(sl_raw, dtype=np.float32)
                    sl = np.asarray(sl_raw, dtype=np.float64)
                    fin = np.isfinite(sl)
                    sum_acc[fin] += sl[fin]
                    cnt_acc[fin] += 1
                    if progress_cb:
                        progress_cb(step_i, total_steps, str(r.get("label", "")), False)
                mean_arr = np.full((ny, nx), np.nan, dtype=np.float32)
                ok = cnt_acc > 0
                mean_arr[ok] = (sum_acc[ok] / cnt_acc[ok]).astype(np.float32)
                if mode in ("climatology", "anomaly"):
                    _cache_put(clim_cache, clim_key, mean_arr, 24)
            elif progress_cb:
                progress_cb(total_steps, total_steps, "climatology cache", True)

            if mode == "anomaly" and anomaly_rec is not None:
                if cancel_check and cancel_check():
                    raise _TemporalCancelledError("Cancelled by user")
                cur_sl = cached_cur_sl if cached_cur_sl is not None else np.asarray(read_2d(anomaly_rec), dtype=np.float32)
                out = (cur_sl - mean_arr).astype(np.float32)
                label_zh = f"{anomaly_rec['label']} 距平"
                label_en = f"{anomaly_rec['label']} Anomaly"
            elif mode == "climatology":
                out = mean_arr
                mlbl = f"{int(target_month)}月" if (target_month is not None and 1 <= int(target_month) <= 12) else "全期"
                label_zh = f"{mlbl}气候态"
                label_en = f"Climatology ({mlbl})"
            elif mode in season_months:
                out = mean_arr
                label_zh = f"{mode.upper()} 季节平均"
                label_en = f"{mode.upper()} Seasonal Mean"
            else:
                out = mean_arr
                label_zh = "多年平均"
                label_en = "Annual Mean"
            _used_cache = used_clim_cache

        finite = out[np.isfinite(out)]
        min_v = _finite_or_none(np.nanmin(finite)) if finite.size else 0.0
        max_v = _finite_or_none(np.nanmax(finite)) if finite.size else 1.0
        if dep_ax >= 0 and di is not None:
            dep_arr = _get_cached_coord_1d(entry, dims[dep_ax], shape[dep_ax])
            dep_v = _finite_or_none(dep_arr[di]) if di < dep_arr.size else None
        else:
            dep_v = None

        meta = {
            "mode": mode,
            "shape": [int(ny), int(nx)],
            "minVal": min_v if min_v is not None else 0.0,
            "maxVal": max_v if max_v is not None else 1.0,
            "sigPct": _finite_or_none(sig_pct, 2) if sig_pct is not None else None,
            "sampledCount": len(selected),
            "yearStart": int(selected[0]["year"]) if selected[0]["year"] else None,
            "yearEnd": int(selected[-1]["year"]) if selected[-1]["year"] else None,
            "depth": dep_v,
            "depthIdx": di,
            "labelZh": label_zh,
            "labelEn": label_en,
            "cached": False if mode == "trend" else bool(_used_cache),
            "elapsedMs": round((_time.perf_counter() - t0_wall) * 1000.0, 1),
        }
        out_c = np.ascontiguousarray(out, dtype=np.float32)
        sig_c = np.ascontiguousarray(sig_mask, dtype=np.uint8) if sig_mask is not None else None
        _cache_put(temporal_cache, result_key, (out_c, sig_c, meta), 16)
        return out_c, sig_c, meta


def _start_temporal_job(entry: dict[str, Any], body: dict[str, Any]) -> dict[str, Any]:
    job_id = secrets.token_hex(12)
    params = (
        str(body["variable"]),
        str(body.get("mode", "annual")),
        int(body["depthIdx"]) if body.get("depthIdx") is not None else None,
        int(body["targetMonth"]) if body.get("targetMonth") is not None else None,
        int(body["targetTimeIdx"]) if body.get("targetTimeIdx") is not None else None,
        int(body["yearStart"]) if body.get("yearStart") is not None else None,
        int(body["yearEnd"]) if body.get("yearEnd") is not None else None,
        int(body.get("stride", 1)),
    )
    job: dict[str, Any] = {
        "jobId": job_id,
        "status": "running",
        "done": 0,
        "total": 0,
        "pct": 0,
        "currentLabel": "",
        "elapsedMs": 0.0,
        "etaMs": None,
        "cached": False,
        "cancel": False,
        "error": None,
        "result": None,
        "startedAt": _time.perf_counter(),
        "updatedAt": _time.perf_counter(),
    }
    with _TEMPORAL_JOBS_LOCK:
        _prune_temporal_jobs_locked()
        _TEMPORAL_JOBS[job_id] = job

    def progress_cb(done: int, total: int, label: str, cached: bool) -> None:
        now = _time.perf_counter()
        elapsed = (now - job["startedAt"]) * 1000.0
        pct = int(round((done / max(1, total)) * 100))
        eta = None
        if not cached and done > 0 and total > done:
            eta = round((elapsed / done) * (total - done), 0)
        with _TEMPORAL_JOBS_LOCK:
            job["done"] = int(done)
            job["total"] = int(total)
            job["pct"] = max(0, min(100, pct))
            job["currentLabel"] = label
            job["elapsedMs"] = round(elapsed, 1)
            job["etaMs"] = eta
            job["cached"] = bool(cached)
            job["updatedAt"] = now

    def cancel_check() -> bool:
        with _TEMPORAL_JOBS_LOCK:
            return bool(job["cancel"])

    def worker() -> None:
        try:
            arr, sig_mask, meta = compute_temporal_field(
                entry,
                *params,
                progress_cb=progress_cb,
                cancel_check=cancel_check,
            )
            now = _time.perf_counter()
            with _TEMPORAL_JOBS_LOCK:
                job["result"] = (arr, sig_mask, meta)
                job["status"] = "done"
                job["pct"] = 100
                job["done"] = job["total"] or int(meta.get("sampledCount", 1))
                job["total"] = job["total"] or job["done"]
                job["elapsedMs"] = round((now - job["startedAt"]) * 1000.0, 1)
                job["etaMs"] = 0
                job["cached"] = bool(meta.get("cached", False))
                job["updatedAt"] = now
        except _TemporalCancelledError:
            with _TEMPORAL_JOBS_LOCK:
                job["status"] = "cancelled"
                job["updatedAt"] = _time.perf_counter()
        except Exception as exc:
            with _TEMPORAL_JOBS_LOCK:
                job["status"] = "error"
                job["error"] = str(exc)
                job["updatedAt"] = _time.perf_counter()

    threading.Thread(target=worker, daemon=True).start()
    return {"jobId": job_id}


class SessionStore:
    def __init__(self) -> None:
        self._lock = threading.Lock()
        self._sessions: dict[str, dict[str, Any]] = {}

    def open_file(self, file_path: str) -> dict[str, Any]:
        resolved = str(Path(file_path).resolve())
        if not os.path.isfile(resolved):
            raise FileNotFoundError(f"File not found: {resolved}")

        ds, mem_buf, link_path = _open_nc_unicode_safe(resolved)
        try:
            with NC_GLOBAL_LOCK:
                # Keep auto mask & scale ON so packed CF int16 data (scale_factor / add_offset / _FillValue)
                # converts natively in C/NumPy into accurate Float32 values with NaN fill.
                ds.set_auto_maskandscale(True)
                global_attrs, variables, full_meta = collect_dataset_summary(ds)
                meta_by_name = {m["name"]: m for m in full_meta}
                detected_time = _detect_single_file_time(ds, resolved, full_meta)
                lon_wrap = _detect_lon_wrap_perm(ds)
        except Exception:
            _close_cached_handle((ds, mem_buf, link_path))
            raise
        session_lock = threading.Lock()
        sid = secrets.token_hex(16)

        with self._lock:
            self._sessions[sid] = {
                "path": resolved,
                "paths": [resolved],
                "fileName": os.path.basename(resolved),
                "ds": ds,
                "memBuf": mem_buf,
                "linkPath": link_path,
                "multi": None,
                "lonWrap": lon_wrap,
                "lock": session_lock,
                "metaByName": meta_by_name,
            }

        return {
            "sessionId": sid,
            "path": resolved,
            "paths": [resolved],
            "fileName": os.path.basename(resolved),
            "variables": variables,
            "globalAttributes": global_attrs,
            "fullMetadata": full_meta,
            "detectedTime": detected_time,
        }

    def open_multi(self, file_paths: list[str]) -> dict[str, Any]:
        """
        Ultra-fast lazy virtual concatenation along time (~100x faster than eager opening).
        1. Natural filename sort (zero disk/network I/O per file).
        2. Opens ONLY paths[0] to inspect schema/dims/variables/attributes.
        3. Slices lazily via an LRU handle cache (max 16 open HDF5 handles at once).
        """
        cleaned = [os.path.abspath(p) for p in file_paths if isinstance(p, str) and p.strip()]
        if len(cleaned) == 1:
            return self.open_file(cleaned[0])
        if not cleaned:
            raise ValueError("No files provided")

        # Natural sort by filename (handles EN.4.2.2.*.190003.nc, GLOBAL_DO_19600115_0p5deg_v1.nc, etc.)
        sorted_paths = sorted(cleaned, key=_natural_sort_key)
        paths, skipped_files, file_dates = _group_consistent_multi_files(sorted_paths)
        if not paths:
            raise ValueError("No consistent NetCDF files found")
        if len(paths) == 1:
            single = self.open_file(paths[0])
            single["skippedFiles"] = skipped_files
            return single
        if not os.path.isfile(paths[0]):
            raise FileNotFoundError(f"File not found: {paths[0]}")

        ref_ds, ref_mem, ref_link = _open_nc_unicode_safe(paths[0])
        try:
            with NC_GLOBAL_LOCK:
                ref_ds.set_auto_maskandscale(True)

                time_dim_name: str | None = None
                for d in ref_ds.dimensions.keys():
                    if d.lower() in ("time", "t", "times", "date"):
                        time_dim_name = d
                        break

                time_units = ""
                time_cal: str | None = None
                if time_dim_name and time_dim_name in ref_ds.variables:
                    tv = ref_ds.variables[time_dim_name]
                    time_units = str(getattr(tv, "units", "") or "")
                    c_attr = getattr(tv, "calendar", None)
                    time_cal = str(c_attr) if c_attr else None

                global_attrs, variables, full_meta = collect_dataset_summary(ref_ds)
                lon_wrap = _detect_lon_wrap_perm(ref_ds)
                t_per_file = len(ref_ds.dimensions[time_dim_name]) if (time_dim_name and time_dim_name in ref_ds.dimensions) else 1
                if time_dim_name and t_per_file <= 0:
                    raise ValueError(f"Reference file has empty time dimension '{time_dim_name}'")
                time_offsets = [i * t_per_file for i in range(len(paths) + 1)]
                total_time = len(paths) * t_per_file

                if time_dim_name:
                    for m in full_meta:
                        if time_dim_name in m["dimensions"]:
                            ax = m["dimensions"].index(time_dim_name)
                            m["shape"][ax] = int(total_time)
                            m["dims"][ax]["len"] = int(total_time)
                            sz = 1
                            for s in m["shape"]:
                                sz *= int(s)
                            m["size"] = int(sz)
                            m["estimatedFloat32Bytes"] = int(sz * 4)
                            if sz * 4 > 512 * 1024 * 1024:
                                m["recommendedCoarsen"] = 4
                            elif sz * 4 > 200 * 1024 * 1024:
                                m["recommendedCoarsen"] = 2

                meta_by_name = {m["name"]: m for m in full_meta}
                global_attrs["_multi_file_count"] = len(paths)
                combined_name = f"{os.path.basename(paths[0])} (+{len(paths) - 1} files)"
                sid = secrets.token_hex(16)

                # Detect virtual/network mounts (e.g. WinFsp/SSHFS Z:) where st_ino==0 causes HDF5 aliasing
                unique_inodes = _detect_unique_inodes(paths)

                # Pre-cache 1D non-time coordinates (lat, lon, depth, etc.) from paths[0] while open
                coord_cache: dict[str, np.ndarray] = {}
                for m in full_meta:
                    vname = m["name"]
                    if len(m["shape"]) == 1 and vname != time_dim_name and vname in ref_ds.variables:
                        try:
                            c_arr, _ = _read_single_ds_var(ref_ds, vname, None, None, True)
                            c_1d = np.asarray(c_arr, dtype=np.float64).ravel()
                            if lon_wrap is not None and m["dimensions"] == [lon_wrap[0]] and c_1d.size == len(lon_wrap[1]):
                                c_1d = np.take(c_1d, lon_wrap[1])
                            coord_cache[vname] = c_1d
                        except Exception:
                            pass
        except Exception:
            _close_cached_handle((ref_ds, ref_mem, ref_link))
            raise

        cache: OrderedDict[int, tuple[nc.Dataset, bytes | None, str | None]] = OrderedDict()
        cache[0] = (ref_ds, ref_mem, ref_link)

        entry_obj: dict[str, Any] = {
            "path": paths[0],
            "paths": paths,
            "fileName": combined_name,
            "ds": ref_ds,
            "memBuf": None,
            "linkPath": None,
            "multiCache": cache,
            "uniqueInodes": unique_inodes,
            "coordCache": coord_cache,
            "lonWrap": lon_wrap,
            "multi": {
                "timeDim": time_dim_name,
                "offsets": time_offsets,
                "tPerFile": t_per_file,
                "totalTime": total_time,
                "fileDates": file_dates,
                "timeUnits": time_units,
                "timeCalendar": time_cal,
                "skippedFiles": skipped_files,
            } if time_dim_name else None,
            "lock": threading.Lock(),
            "metaByName": meta_by_name,
        }

        # Precompute exact filename-derived calendar metadata in <2ms for instant UI range pickers
        valid_years = sorted({d[0] for d in file_dates if d is not None})
        year_min = int(valid_years[0]) if valid_years else None
        year_max = int(valid_years[-1]) if valid_years else None
        date_start = f"{file_dates[0][0]:04d}-{file_dates[0][1]:02d}" if (file_dates and file_dates[0]) else None
        date_end = f"{file_dates[-1][0]:04d}-{file_dates[-1][1]:02d}" if (file_dates and file_dates[-1]) else None

        with self._lock:
            self._sessions[sid] = entry_obj

        return {
            "sessionId": sid,
            "path": paths[0],
            "paths": paths,
            "fileName": combined_name,
            "variables": variables,
            "globalAttributes": global_attrs,
            "fullMetadata": full_meta,
            "multiFileCount": len(paths),
            "skippedFiles": skipped_files,
            "timeDim": time_dim_name,
            "dateStart": date_start,
            "dateEnd": date_end,
            "yearMin": year_min,
            "yearMax": year_max,
            "tPerFile": t_per_file,
        }

    def get(self, sid: str) -> dict[str, Any]:
        with self._lock:
            entry = self._sessions.get(sid)
        if entry is None:
            raise KeyError(f"Invalid or closed session: {sid}")
        return entry

    def close(self, sid: str) -> None:
        with self._lock:
            entry = self._sessions.pop(sid, None)
        if entry is not None:
            with entry["lock"]:
                _cleanup_entry_resources(entry)

    def close_all(self) -> None:
        with self._lock:
            entries = list(self._sessions.values())
            self._sessions.clear()
        for entry in entries:
            with entry["lock"]:
                _cleanup_entry_resources(entry)


def _to_scalar_float(val: Any) -> float | None:
    try:
        arr = np.asarray(val)
        if arr.size != 1:
            return None
        f = float(arr.item())
        return f if np.isfinite(f) else None
    except Exception:
        return None


def _fast_mask_and_scale(var: nc.Variable, raw: np.ndarray, target_dtype: Any) -> np.ndarray:
    """
    Fused unmasked NumPy mask+scale fast path.
    Avoids netCDF4's intermediate boolean mask + float64 upcast on packed int16/int8/int32
    variables (~4x less peak RAM and ~3x-5x faster slicing) while matching auto_maskandscale(True).
    """
    ncattrs = set(var.ncattrs())
    raw_dtype = raw.dtype
    scale_val = _to_scalar_float(var.getncattr("scale_factor")) if "scale_factor" in ncattrs else None
    offset_val = _to_scalar_float(var.getncattr("add_offset")) if "add_offset" in ncattrs else None

    # Build mask on the compact raw dtype BEFORE casting to float32
    bad: np.ndarray | None = None

    def _add_bad(cond: np.ndarray) -> None:
        nonlocal bad
        if bad is None:
            bad = cond
        else:
            np.logical_or(bad, cond, out=bad)

    fill_vals: list[Any] = []
    if "_FillValue" in ncattrs:
        fv = var.getncattr("_FillValue")
        try:
            fv_raw = np.asarray(fv)
            if not (fv_raw.dtype.kind == "f" and np.all(np.isnan(fv_raw))):
                fv_arr = fv_raw.astype(raw_dtype)
                fill_vals.extend(fv_arr.ravel().tolist())
        except Exception:
            pass
    if "missing_value" in ncattrs:
        mv = var.getncattr("missing_value")
        try:
            mv_arr = np.asarray(mv, dtype=raw_dtype)
            for x in mv_arr.ravel().tolist():
                if not (isinstance(x, float) and np.isnan(x)):
                    fill_vals.append(x)
        except Exception:
            pass

    for fv_item in fill_vals:
        _add_bad(raw == np.asarray(fv_item, dtype=raw_dtype).item())

    # Apply valid_min / valid_max / valid_range matching netCDF4's auto_mask semantics (raw space)
    if "valid_range" in ncattrs:
        try:
            vr = np.asarray(var.getncattr("valid_range")).ravel()
            if vr.size == 2:
                vmin, vmax = np.asarray(vr[0], dtype=raw_dtype).item(), np.asarray(vr[1], dtype=raw_dtype).item()
                if vmin <= vmax:
                    _add_bad((raw < vmin) | (raw > vmax))
        except Exception:
            pass
    else:
        if "valid_min" in ncattrs:
            try:
                vmin = np.asarray(var.getncattr("valid_min"), dtype=raw_dtype).item()
                _add_bad(raw < vmin)
            except Exception:
                pass
        if "valid_max" in ncattrs:
            try:
                vmax = np.asarray(var.getncattr("valid_max"), dtype=raw_dtype).item()
                _add_bad(raw > vmax)
            except Exception:
                pass

    need_scale = scale_val is not None or offset_val is not None
    need_copy = need_scale or (bad is not None) or (raw.dtype != target_dtype)
    arr = raw.astype(target_dtype, copy=need_copy)

    if scale_val is not None and scale_val != 1.0:
        arr *= target_dtype(scale_val)
    if offset_val is not None and offset_val != 0.0:
        arr += target_dtype(offset_val)
    if bad is not None:
        arr[bad] = np.nan

    # Guard undocumented float sentinels even when a dataset declares a different primary
    # _FillValue/missing_value (e.g. HadISST SST -1000 sea-ice flag alongside _FillValue=-1e30,
    # IFREMER MLD 1e+9 alongside missing_value=-9999, MPI_SOM-FFN 1e+20). Every check uses
    # strict coexistence range guards so valid high-magnitude fields (e.g. OHC ~1e21-1e23 J) stay intact.
    has_explicit_fill = ("_FillValue" in ncattrs) or ("missing_value" in ncattrs)
    if arr.dtype.kind == "f" and arr.size >= 16:
        # Always catch the unmistakable default NetCDF fill value (9.96921e36)
        nc_def = np.isclose(arr, 9.969209968386869e36, rtol=1e-5, atol=0.0)
        if np.any(nc_def):
            arr[nc_def] = np.nan
        huge = np.abs(arr) >= 9.99e19
        if np.any(huge):
            moderate = np.isfinite(arr) & (~huge) & (np.abs(arr) < 1e12)
            if np.any(moderate):
                arr[huge] = np.nan
        # Classic IFREMER / LPO 1e+9 / -1e+9 mask when moderate physical data coexist
        for big_s in (1e9, -1e9):
            bm = arr == big_s
            if np.any(bm):
                normal = np.isfinite(arr) & (~bm) & (np.abs(arr) < 1e6)
                if np.any(normal):
                    arr[bm] = np.nan
        # HadISST sea-ice sentinel: -1000.0 in SST/Celsius temperature fields only
        m1000 = arr == -1000.0
        if np.any(m1000):
            v_name = str(getattr(var, "name", "") or "").lower()
            v_units = str(getattr(var, "units", "") or "").lower()
            is_temp = bool(re.search(r"(^|_)(sst|tos|temp|temperature)($|_)", v_name)) or v_units in ("c", "degc", "degree_c", "degree_celsius", "degrees_c", "celsius", "°c")
            if is_temp:
                other = np.isfinite(arr) & (~m1000)
                if np.any(other):
                    o_min = float(np.nanmin(arr[other]))
                    o_max = float(np.nanmax(arr[other]))
                    if o_min >= -10.0 and o_max <= 60.0:
                        arr[m1000] = np.nan
        if not has_explicit_fill:
            # Exact classic negative/positive sentinels only when _FillValue/missing_value are absent
            for sentinel in (-9999.0, -9999.9, -99999.0, 99999.0):
                s_mask = arr == sentinel
                if np.any(s_mask):
                    normal = np.isfinite(arr) & (~s_mask) & (np.abs(arr) < 5000.0)
                    if np.any(normal):
                        arr[s_mask] = np.nan
    return arr


def _read_single_ds_var(ds: nc.Dataset, var_path: str, starts: list[int] | None, counts: list[int] | None, is_coord_full: bool) -> tuple[np.ndarray, Any]:
    with NC_GLOBAL_LOCK:
        _, var = resolve_group_and_var(ds, var_path)
        slices = (
            slice(None)
            if (starts is None or counts is None)
            else tuple(slice(int(s), int(s) + int(c)) for s, c in zip(starts, counts))
        )
        var_dtype = np.dtype(var.dtype) if getattr(var.dtype, "kind", None) is not None else None
        can_fast = (
            var_dtype is not None
            and var_dtype.kind in ("i", "u", "f")
            and var_dtype.itemsize <= 8
            and (var_dtype.kind != "u" or var_dtype.itemsize <= 4)
            and (var_dtype.kind != "i" or var_dtype.itemsize <= 4)
        )
        if can_fast:
            target_dtype = np.float64 if (is_coord_full and var_dtype == np.float64) else np.float32
            try:
                var.set_auto_maskandscale(False)
                raw = np.asarray(var[slices])
                arr = _fast_mask_and_scale(var, raw, target_dtype)
            except Exception:
                var.set_auto_maskandscale(True)
                raw_fallback = var[slices]
                if np.ma.isMaskedArray(raw_fallback):
                    mask_fb = np.ma.getmaskarray(raw_fallback)
                    arr = np.asarray(raw_fallback.data, dtype=target_dtype).copy()
                    arr[mask_fb] = np.nan
                else:
                    arr = np.asarray(raw_fallback, dtype=target_dtype)
            finally:
                try:
                    var.set_auto_maskandscale(True)
                except Exception:
                    pass
        else:
            raw = var[slices]
            target_dtype = np.float64 if (is_coord_full and np.asarray(raw).dtype == np.float64) else np.float32
            if np.ma.isMaskedArray(raw):
                mask_fb = np.ma.getmaskarray(raw)
                arr = np.asarray(raw.data, dtype=target_dtype).copy()
                arr[mask_fb] = np.nan
            else:
                arr = np.asarray(raw)
                if arr.dtype.kind in ("U", "S", "O"):
                    arr = np.arange(arr.size, dtype=np.float64).reshape(arr.shape)
                    target_dtype = np.float64
                else:
                    arr = arr.astype(target_dtype, copy=False)
        return arr, target_dtype


def _apply_lon_wrap(entry: dict[str, Any], var_path: str, arr: np.ndarray) -> np.ndarray:
    lon_wrap = entry.get("lonWrap")
    if lon_wrap is None:
        return arr
    lw_dim, lw_perm = lon_wrap
    info_m = entry["metaByName"].get(var_path)
    if info_m and lw_dim in info_m["dimensions"]:
        lw_ax = info_m["dimensions"].index(lw_dim)
        if lw_ax < arr.ndim and arr.shape[lw_ax] == len(lw_perm):
            return np.take(arr, lw_perm, axis=lw_ax)
    return arr


def read_var_array_binary(entry: dict[str, Any], var_path: str, starts: list[int] | None, counts: list[int] | None) -> tuple[np.ndarray, str, list[int]]:
    with entry["lock"]:
        ref_info = entry["metaByName"].get(var_path)
        is_coord_full = starts is None or counts is None
        starts, counts = _validate_slice_bounds(ref_info, starts, counts, is_coord_full)
        multi = entry.get("multi")
        has_cache = entry.get("multiCache") is not None
        if multi and has_cache and multi.get("timeDim"):
            tdim = multi["timeDim"]
            if ref_info and tdim in ref_info["dimensions"]:
                ax = ref_info["dimensions"].index(tdim)
                offsets = multi["offsets"]
                t_per_file = multi.get("tPerFile", 1)
                total_t = multi["totalTime"]
                n_files = len(entry["paths"])
                t_start = 0 if is_coord_full else int(starts[ax])  # type: ignore[index]
                t_end = total_t if is_coord_full else min(total_t, t_start + int(counts[ax]))  # type: ignore[index]
                # O(1) index jump directly to overlapping file range instead of scanning all files!
                i_lo = max(0, min(n_files - 1, t_start // max(1, t_per_file)))
                i_hi = max(i_lo, min(n_files - 1, max(0, t_end - 1) // max(1, t_per_file)))
                # Exact filename-derived time coordinate whenever all files carry valid dates
                # (zero 31-day drift, <2ms even for 12 or 1,512 files on slow SSHFS Z: mounts!)
                if is_coord_full and var_path == tdim and t_per_file == 1:
                    recs = _get_session_time_records(entry)
                    dates_list = multi.get("fileDates") or []
                    if len(recs) == total_t and len(dates_list) == n_files and all(d is not None for d in dates_list):
                        arr = np.asarray([r["cfNum"] for r in recs], dtype=np.float64)
                        return np.ascontiguousarray(arr, dtype=np.float64), "float64", [int(s) for s in arr.shape]
                    if n_files > 64:
                        ds0 = _get_multi_dataset(entry, 0)
                        t0, _ = _read_single_ds_var(ds0, var_path, None, None, True)
                        ds1 = _get_multi_dataset(entry, 1)
                        t1, _ = _read_single_ds_var(ds1, var_path, None, None, True)
                        if t0.size:
                            step = float(t1[0] - t0[0]) if t1.size else 30.0
                            arr = float(t0[0]) + np.arange(total_t, dtype=np.float64) * (step / max(1, t_per_file))
                            return np.ascontiguousarray(arr, dtype=np.float64), "float64", [int(s) for s in arr.shape]

                # Check RAM binary slice LRU cache first (0 disk/SSHFS IO on loop/repeat frames)
                slice_key = (
                    var_path,
                    None if starts is None else tuple(int(v) for v in starts),
                    None if counts is None else tuple(int(v) for v in counts),
                )
                hit = _bin_cache_get(entry, slice_key)
                if hit is not None:
                    return hit

                chunks = []
                out_dtype: Any = np.float32
                for i in range(i_lo, i_hi + 1):
                    f0, f1 = offsets[i], offsets[i + 1]
                    ov0, ov1 = max(t_start, f0), min(t_end, f1)
                    if ov1 <= ov0:
                        continue
                    ds_i = _get_multi_dataset(entry, i)
                    local_s = list(starts) if starts is not None else [0] * len(ref_info["shape"])
                    local_c = list(counts) if counts is not None else list(ref_info["shape"])
                    local_s[ax] = ov0 - f0
                    local_c[ax] = ov1 - ov0
                    part, dt = _read_single_ds_var(ds_i, var_path, local_s, local_c, is_coord_full)
                    chunks.append(part)
                    out_dtype = dt
                if chunks:
                    arr = np.concatenate(chunks, axis=ax) if len(chunks) > 1 else chunks[0]
                    arr = _apply_lon_wrap(entry, var_path, arr)
                    arr = np.ascontiguousarray(arr, dtype=out_dtype)
                    dtype_name = "float64" if out_dtype == np.float64 else "float32"
                    shape = [int(s) for s in arr.shape]
                    _bin_cache_put(entry, slice_key, arr, dtype_name, shape)
                    return arr, dtype_name, shape

        # Fast cached return for non-time 1D coordinates on multi-file sessions (already lonWrap-sorted)
        if is_coord_full and entry.get("coordCache") and var_path in entry["coordCache"]:
            arr = np.ascontiguousarray(entry["coordCache"][var_path], dtype=np.float64)
            return arr, "float64", [int(s) for s in arr.shape]

        arr, target_dtype = _read_single_ds_var(_get_entry_dataset(entry, 0), var_path, starts, counts, is_coord_full)
        arr = _apply_lon_wrap(entry, var_path, arr)
        arr = np.ascontiguousarray(arr)
        shape = [int(s) for s in arr.shape]
        dtype_name = "float64" if target_dtype == np.float64 else "float32"
        return arr, dtype_name, shape


def _detect_lon_wrap_perm(ds: nc.Dataset) -> tuple[str, np.ndarray] | None:
    """Detect non-monotonic longitude coordinate crossing ±180° (e.g. [0.5..179.5, -179.5..-0.5])
    and return (dim_name, argsort_perm) to restore clean monotonic [-180..180] order."""
    for dname in ds.dimensions.keys():
        if dname.lower() not in ("lon", "longitude", "long", "xlon"):
            continue
        if dname not in ds.variables:
            continue
        v = ds.variables[dname]
        if v.ndim != 1 or len(v) < 20:
            continue
        try:
            vals = np.asarray(v[:], dtype=np.float64)
            if not np.all(np.isfinite(vals)):
                continue
            diffs = np.diff(vals)
            # Trigger strictly on a wrap jump crossing ±180°
            if np.any(diffs < -180.0) and float(vals.min()) >= -185.0 and float(vals.max()) <= 185.0:
                wrapped = ((vals + 180.0) % 360.0) - 180.0
                perm = np.argsort(wrapped, kind="stable")
                return dname, perm
        except Exception:
            continue
    return None


def _find_profile_axes(dims: list[str]) -> tuple[int, int]:
    low = [d.lower() for d in dims]
    prof_ax = next((i for i, d in enumerate(low) if d in ("n_prof", "n_stations", "station", "profile", "n_casts")), -1)
    lev_ax = next((i for i, d in enumerate(low) if d in ("n_levels", "n_level", "n_samples", "depth", "z", "pres", "lev")), -1)
    return prof_ax, lev_ax


def _find_1d_coord_var(ds: nc.Dataset, prof_dim: str, candidates: tuple[str, ...]) -> str | None:
    low_map = {k.lower(): k for k in ds.variables.keys()}
    for c in candidates:
        vn = low_map.get(c.lower())
        if vn is not None:
            v = ds.variables[vn]
            if v.ndim == 1 and prof_dim in v.dimensions:
                return vn
    return None


def _find_depth_matrix_var(ds: nc.Dataset, prof_dim: str, lev_dim: str, var_name: str) -> str | None:
    low_map = {k.lower(): k for k in ds.variables.keys()}
    prefer_adj = var_name.upper().endswith("_ADJUSTED")
    cands = (
        ("pres_adjusted", "pres", "deph_corrected", "deph", "depth_adjusted", "depth", "pressure")
        if prefer_adj
        else ("pres", "pres_adjusted", "deph_corrected", "deph", "depth", "pressure")
    )
    for c in cands:
        vn = low_map.get(c)
        if vn is not None:
            v = ds.variables[vn]
            if prof_dim in v.dimensions and lev_dim in v.dimensions and v.ndim == 2:
                return vn
    # Fallback 1D level array
    if lev_dim in ds.variables and ds.variables[lev_dim].ndim == 1:
        return lev_dim
    return None


def _read_profile_row(ds: nc.Dataset, vname: str, prof_ax: int, lev_ax: int, pi: int) -> np.ndarray:
    v = ds.variables[vname]
    if v.ndim == 1:
        arr, _ = _read_single_ds_var(ds, vname, None, None, False)
        return np.asarray(arr, dtype=np.float32).ravel()
    sl = [0, 0]
    counts = [1, 1]
    sl[prof_ax] = pi
    counts[prof_ax] = 1
    sl[lev_ax] = 0
    counts[lev_ax] = v.shape[lev_ax]
    arr, _ = _read_single_ds_var(ds, vname, sl, counts, False)
    return np.asarray(arr, dtype=np.float32).ravel()


def _read_char_label(ds: nc.Dataset, vname: str | None, pi: int) -> str:
    if not vname or vname not in ds.variables:
        return ""
    try:
        v = ds.variables[vname]
        raw = v[pi]
        if hasattr(raw, "tobytes"):
            return raw.tobytes().decode("utf-8", errors="ignore").replace("\x00", "").strip()
        if isinstance(raw, (np.ndarray, list, tuple)):
            return "".join(
                (x.decode("utf-8", errors="ignore") if isinstance(x, (bytes, np.bytes_)) else str(x))
                for x in np.asarray(raw).ravel().tolist()
            ).strip()
        return str(raw).strip()
    except Exception:
        return ""


def _read_profile_var_stats(ds: nc.Dataset, var_name: str, prof_ax: int, lev_ax: int, n_prof: int, n_lev: int, sample_indices: np.ndarray) -> tuple[list[float | None], float | None, float | None, float | None, float | None]:
    v = ds.variables[var_name]
    # Fast batch read when profile count is moderate (<= 2000)
    surf_vals: list[float | None] = []
    all_fin_chunks: list[np.ndarray] = []
    if n_prof <= 2000 and len(sample_indices) == n_prof:
        arr, _ = _read_single_ds_var(ds, var_name, None, None, False)
        mat = arr if prof_ax == 0 else arr.T
        for row in mat:
            fin_idx = np.flatnonzero(np.isfinite(row))
            surf_vals.append(round(float(row[fin_idx[0]]), 4) if fin_idx.size else None)
        fin = mat[np.isfinite(mat)]
        if fin.size:
            all_fin_chunks.append(fin)
    else:
        for pi in sample_indices.tolist():
            row = _read_profile_row(ds, var_name, prof_ax, lev_ax, int(pi))
            fin = row[np.isfinite(row)]
            surf_vals.append(round(float(fin[0]), 4) if fin.size else None)
            if fin.size:
                all_fin_chunks.append(fin)
    if all_fin_chunks:
        cat = np.concatenate(all_fin_chunks)
        return (
            surf_vals,
            round(float(np.min(cat)), 4),
            round(float(np.percentile(cat, 2)), 4),
            round(float(np.percentile(cat, 98)), 4),
            round(float(np.max(cat)), 4),
        )
    return surf_vals, None, None, None, None


def query_profile_table(entry: dict[str, Any], body: dict[str, Any]) -> dict[str, Any]:
    """Adaptive query engine for Argo / BGC-Argo (DOXY_ADJUSTED) / EN4 / GTSPP profile_table files."""
    action = str(body.get("action", "summary")).lower()
    req_var = str(body.get("variable", "")).strip()

    with entry["lock"], NC_GLOBAL_LOCK:
        ds = _get_entry_dataset(entry, 0)
        # List selectable profile variables (numeric 2D on N_PROF x N_LEVELS, skip QC/ERROR/dPRES/PRES coords)
        profile_vars: list[dict[str, Any]] = []
        chosen_info = None
        for vn, var in ds.variables.items():
            if var.ndim != 2 or var.dtype is str or not isinstance(var.dtype, np.dtype) or not np.issubdtype(var.dtype, np.number):
                continue
            p_ax, l_ax = _find_profile_axes(list(var.dimensions))
            if p_ax < 0 or l_ax < 0:
                continue
            up = vn.upper()
            if up.endswith(("_QC", "_ERROR", "_DPRES", "_FLAG")):
                continue
            if up in ("PRES", "PRES_ADJUSTED", "DEPH", "DEPH_CORRECTED", "DEPTH", "DEPTH_ADJUSTED", "PRESSURE"):
                continue
            entry_info = {
                "name": vn,
                "units": str(getattr(var, "units", "") or ""),
                "longName": str(getattr(var, "long_name", "") or vn),
                "shape": [int(s) for s in var.shape],
                "dimensions": list(var.dimensions),
                "profAx": p_ax,
                "levAx": l_ax,
            }
            profile_vars.append(entry_info)
            if vn == req_var:
                chosen_info = entry_info

        if not profile_vars:
            raise ValueError("No plottable profile variables found in dataset")
        if chosen_info is None:
            # Prefer DOXY_ADJUSTED > TEMP_ADJUSTED > PSAL_ADJUSTED > first
            for pref in ("DOXY_ADJUSTED", "TEMP_ADJUSTED", "PSAL_ADJUSTED", "DOXY", "TEMP", "PSAL"):
                hit = next((x for x in profile_vars if x["name"].upper() == pref), None)
                if hit:
                    chosen_info = hit
                    break
            if chosen_info is None:
                chosen_info = profile_vars[0]

        var_name = chosen_info["name"]
        prof_ax = chosen_info["profAx"]
        lev_ax = chosen_info["levAx"]
        prof_dim = chosen_info["dimensions"][prof_ax]
        lev_dim = chosen_info["dimensions"][lev_ax]
        n_prof = int(chosen_info["shape"][prof_ax])
        n_lev = int(chosen_info["shape"][lev_ax])

        lon_var = _find_1d_coord_var(ds, prof_dim, ("LONGITUDE", "LON", "XLON"))
        lat_var = _find_1d_coord_var(ds, prof_dim, ("LATITUDE", "LAT", "XLAT"))
        time_var = _find_1d_coord_var(ds, prof_dim, ("JULD", "JULD_LOCATION", "TIME", "DATE_TIME"))
        cyc_var = _find_1d_coord_var(ds, prof_dim, ("CYCLE_NUMBER", "STATION_ID"))
        plat_var = next((k for k in ds.variables if k.lower() in ("platform_number", "wmo_inst_type") and prof_dim in ds.variables[k].dimensions), None)
        depth_var = _find_depth_matrix_var(ds, prof_dim, lev_dim, var_name)
        depth_unit = str(getattr(ds.variables[depth_var], "units", "") or "dbar") if depth_var else "index"

        lons = np.asarray(_read_single_ds_var(ds, lon_var, None, None, True)[0], dtype=np.float64).ravel() if lon_var else np.full(n_prof, np.nan)
        lats = np.asarray(_read_single_ds_var(ds, lat_var, None, None, True)[0], dtype=np.float64).ravel() if lat_var else np.full(n_prof, np.nan)
        cycs = np.asarray(_read_single_ds_var(ds, cyc_var, None, None, True)[0], dtype=np.float64).ravel() if cyc_var else None

        time_labels: list[str] = []
        if time_var:
            tv = ds.variables[time_var]
            t_raw = np.asarray(_read_single_ds_var(ds, time_var, None, None, True)[0], dtype=np.float64).ravel()
            t_units = str(getattr(tv, "units", "") or "")
            t_cal = str(getattr(tv, "calendar", "") or "standard")
            # Decode only sampled stations if huge
            if n_prof <= 2000:
                time_labels = _decode_time_values(t_raw.tolist(), t_units, t_cal)
            else:
                time_labels = [""] * n_prof
        else:
            time_labels = [f"#{i + 1}" for i in range(n_prof)]

        def build_profile_curve(pi: int) -> dict[str, Any]:
            pi = max(0, min(n_prof - 1, int(pi)))
            vals = _read_profile_row(ds, var_name, prof_ax, lev_ax, pi)
            if depth_var:
                dv = ds.variables[depth_var]
                if dv.ndim == 2:
                    d_p_ax, d_l_ax = _find_profile_axes(list(dv.dimensions))
                    if d_p_ax >= 0 and d_l_ax >= 0:
                        depths = _read_profile_row(ds, depth_var, d_p_ax, d_l_ax, pi)
                    else:
                        depths = np.arange(n_lev, dtype=np.float32)
                else:
                    depths = np.asarray(_read_single_ds_var(ds, depth_var, None, None, False)[0], dtype=np.float32).ravel()
            else:
                depths = np.arange(n_lev, dtype=np.float32)

            pts_d: list[float] = []
            pts_v: list[float] = []
            for dd, vv in zip(depths.tolist(), vals.tolist()):
                if math.isfinite(dd) and math.isfinite(vv):
                    pts_d.append(round(float(dd), 3))
                    pts_v.append(round(float(vv), 5))
            # Sort shallow -> deep
            order = sorted(range(len(pts_d)), key=lambda i: pts_d[i])
            pts_d = [pts_d[i] for i in order]
            pts_v = [pts_v[i] for i in order]

            date_str = time_labels[pi] if pi < len(time_labels) and time_labels[pi] else ""
            if not date_str and time_var:
                tv = ds.variables[time_var]
                t_raw_item = _read_single_ds_var(ds, time_var, [pi], [1], True)[0].ravel()
                if t_raw_item.size:
                    t_val = float(t_raw_item[0])
                    dec = _decode_time_values([t_val], str(getattr(tv, "units", "") or ""), str(getattr(tv, "calendar", "") or "standard"))
                    date_str = dec[0] if dec else ""

            return {
                "profIdx": pi,
                "lon": round(float(lons[pi]), 4) if pi < lons.size and math.isfinite(lons[pi]) else None,
                "lat": round(float(lats[pi]), 4) if pi < lats.size and math.isfinite(lats[pi]) else None,
                "date": date_str,
                "cycle": int(cycs[pi]) if cycs is not None and pi < cycs.size and math.isfinite(cycs[pi]) else pi + 1,
                "platform": _read_char_label(ds, plat_var, pi),
                "depths": pts_d,
                "values": pts_v,
                "min": round(min(pts_v), 4) if pts_v else None,
                "max": round(max(pts_v), 4) if pts_v else None,
                "mean": round(sum(pts_v) / len(pts_v), 4) if pts_v else None,
                "count": len(pts_v),
            }

        if action == "profile":
            pi = int(body.get("profIdx", 0))
            return {
                "variable": var_name,
                "units": chosen_info["units"],
                "depthVar": depth_var,
                "depthUnit": depth_unit,
                "profile": build_profile_curve(pi),
            }

        if action == "section":
            sort_by = str(body.get("sortBy", "index")).lower()
            max_p = 160
            max_z = 80
            idx_all = np.arange(n_prof)
            if sort_by == "lat" and lat_var:
                valid = np.isfinite(lats)
                order = np.argsort(np.where(valid, lats, 1e9))
                idx_all = order[valid[order]]
            elif sort_by == "lon" and lon_var:
                valid = np.isfinite(lons)
                order = np.argsort(np.where(valid, lons, 1e9))
                idx_all = order[valid[order]]
            if idx_all.size > max_p:
                pick_pos = np.linspace(0, idx_all.size - 1, max_p).round().astype(int)
                idx_all = idx_all[pick_pos]

            # Build common pressure grid from sampled stations
            d_samples = []
            for pi in idx_all[: min(24, idx_all.size)].tolist():
                if depth_var and ds.variables[depth_var].ndim == 2:
                    d_p_ax, d_l_ax = _find_profile_axes(list(ds.variables[depth_var].dimensions))
                    if d_p_ax < 0 or d_l_ax < 0:
                        continue
                    dr = _read_profile_row(ds, depth_var, d_p_ax, d_l_ax, int(pi))
                    d_fin = dr[np.isfinite(dr)]
                    if d_fin.size:
                        d_samples.append((float(d_fin.min()), float(d_fin.max())))
            if d_samples:
                z_min = min(x[0] for x in d_samples)
                z_max = max(x[1] for x in d_samples)
                if z_max <= z_min:
                    z_max = z_min + 1.0
            else:
                z_min, z_max = 0.0, float(max(1, n_lev - 1))
            z_grid = np.linspace(z_min, z_max, max_z)
            grid_vals: list[list[float | None]] = []
            x_labels: list[str] = []
            x_indices: list[int] = []
            all_vals: list[float] = []
            for pi in idx_all.tolist():
                pc = build_profile_curve(int(pi))
                x_indices.append(int(pi))
                if sort_by == "lat" and pc["lat"] is not None:
                    x_labels.append(f"{pc['lat']:.1f}°")
                elif sort_by == "lon" and pc["lon"] is not None:
                    x_labels.append(f"{pc['lon']:.1f}°")
                else:
                    x_labels.append(pc["date"][:10] if pc["date"] else f"#{int(pi)+1}")
                if len(pc["depths"]) >= 2:
                    interp = np.interp(z_grid, pc["depths"], pc["values"], left=np.nan, right=np.nan)
                    row_out = [None if not math.isfinite(float(x)) else round(float(x), 3) for x in interp.tolist()]
                    all_vals.extend(float(x) for x in interp.tolist() if math.isfinite(float(x)))
                else:
                    row_out = [None] * max_z
                grid_vals.append(row_out)
            v_min = round(min(all_vals), 3) if all_vals else 0.0
            v_max = round(max(all_vals), 3) if all_vals else 1.0
            return {
                "variable": var_name,
                "units": chosen_info["units"],
                "depthUnit": depth_unit,
                "sortBy": sort_by,
                "zGrid": [round(float(z), 2) for z in z_grid.tolist()],
                "xLabels": x_labels,
                "xIndices": x_indices,
                "grid": grid_vals,  # [nStation][nDepth]
                "minVal": v_min,
                "maxVal": v_max,
            }

        # Default: summary
        max_stations = 1200
        if n_prof <= max_stations:
            s_idx = np.arange(n_prof, dtype=np.int32)
        else:
            s_idx = np.linspace(0, n_prof - 1, max_stations).round().astype(np.int32)

        surf_vals, v_min, v_p2, v_p98, v_max = _read_profile_var_stats(ds, var_name, prof_ax, lev_ax, n_prof, n_lev, s_idx)

        stations: list[dict[str, Any]] = []
        for k, pi in enumerate(s_idx.tolist()):
            lo = float(lons[pi]) if pi < lons.size and math.isfinite(lons[pi]) else None
            la = float(lats[pi]) if pi < lats.size and math.isfinite(lats[pi]) else None
            if lo is None or la is None:
                continue
            stations.append({
                "idx": int(pi),
                "lon": round(lo, 4),
                "lat": round(la, 4),
                "val": surf_vals[k],
                "date": (time_labels[pi][:10] if pi < len(time_labels) else ""),
                "cycle": int(cycs[pi]) if cycs is not None and pi < cycs.size and math.isfinite(cycs[pi]) else int(pi) + 1,
            })

        init_idx = int(body.get("profIdx", 0))
        if stations and init_idx == 0 and stations[0]["val"] is None:
            first_valid = next((s["idx"] for s in stations if s["val"] is not None), 0)
            init_idx = first_valid

        return {
            "variable": var_name,
            "units": chosen_info["units"],
            "longName": chosen_info["longName"],
            "depthVar": depth_var,
            "depthUnit": depth_unit,
            "nProf": n_prof,
            "nLevels": n_lev,
            "downsampled": n_prof > max_stations,
            "variables": profile_vars,
            "stations": stations,
            "stats": {"min": v_min, "p2": v_p2, "p98": v_p98, "max": v_max},
            "initialProfile": build_profile_curve(init_idx),
        }


class FastTCPServer(ThreadingHTTPServer):
    allow_reuse_address = False
    daemon_threads = True

    def __init__(self, server_address: tuple[str, int], handler_class: Any, out_dir: Path, token: str, store: SessionStore) -> None:
        self.out_dir = out_dir.resolve()
        self.token = token
        self.store = store
        super().__init__(server_address, handler_class)

    def get_request(self) -> tuple[socket.socket, Any]:
        sock, addr = super().get_request()
        try:
            sock.setsockopt(socket.IPPROTO_TCP, socket.TCP_NODELAY, 1)
        except OSError:
            pass
        return sock, addr

    def handle_error(self, request: Any, client_address: Any) -> None:
        exc = sys.exc_info()[1]
        if isinstance(exc, (BrokenPipeError, ConnectionResetError, ConnectionAbortedError)):
            return
        super().handle_error(request, client_address)


def _normalize_lon_mask(lons: np.ndarray, lon_min: float, lon_max: float) -> np.ndarray:
    """Boolean mask on 1D longitudes supporting both -180..180 and 0..360 and antimeridian wrap (lon_min > lon_max)."""
    def _wrap180(a: np.ndarray) -> np.ndarray:
        return ((a + 180.0) % 360.0) - 180.0
    l180 = _wrap180(np.asarray(lons, dtype=np.float64))
    lo = float(((lon_min + 180.0) % 360.0) - 180.0)
    hi = float(((lon_max + 180.0) % 360.0) - 180.0)
    if abs(lon_max - lon_min) >= 359.5:
        return np.ones(l180.shape, dtype=bool)
    if lo <= hi:
        return (l180 >= lo) & (l180 <= hi)
    return (l180 >= lo) | (l180 <= hi)


def inspect_multi_files(file_paths: list[str]) -> dict[str, Any]:
    """Fast pre-merge metadata preview: file count, variable intersection, time span, missing months, grid consistency."""
    resolved = sorted([os.path.abspath(p) for p in file_paths if isinstance(p, str) and p.strip()], key=_natural_sort_key)
    resolved = [p for p in resolved if os.path.isfile(p)]
    if not resolved:
        raise ValueError("No readable NetCDF files found")
    kept, skipped, dates = _group_consistent_multi_files(resolved)
    missing_months: list[str] = []
    valid_dates = [d for d in dates if d is not None]
    time_start = None
    time_end = None
    if valid_dates:
        ym_sorted = sorted({(y, m) for (y, m, _d) in valid_dates})
        time_start = f"{ym_sorted[0][0]:04d}-{ym_sorted[0][1]:02d}"
        time_end = f"{ym_sorted[-1][0]:04d}-{ym_sorted[-1][1]:02d}"
        if len(ym_sorted) >= 2:
            ym_set = set(ym_sorted)
            y0, m0 = ym_sorted[0]
            y1, m1 = ym_sorted[-1]
            span_months = (y1 - y0) * 12 + (m1 - m0)
            if 0 < span_months <= 2400:
                cur_y, cur_m = y0, m0
                while (cur_y, cur_m) <= (y1, m1) and len(missing_months) < 100:
                    if (cur_y, cur_m) not in ym_set:
                        missing_months.append(f"{cur_y:04d}-{cur_m:02d}")
                    cur_m += 1
                    if cur_m > 12:
                        cur_m = 1
                        cur_y += 1

    # Check header consistency on first, middle, and last kept file
    probe_indices = sorted({0, len(kept) // 2, len(kept) - 1})
    common_vars: set[str] | None = None
    grid_shapes: list[dict[str, list[int]]] = []
    grid_consistent = True
    warnings: list[str] = []
    first_meta: dict[str, Any] = {}
    for idx in probe_indices:
        handle = _open_nc_unicode_safe(kept[idx])
        try:
            ds = handle[0]
            with NC_GLOBAL_LOCK:
                vars_now: dict[str, list[int]] = {}
                for vname, vobj in ds.variables.items():
                    if len(vobj.dimensions) >= 2:
                        vars_now[vname] = [int(s) for s in vobj.shape]
                if common_vars is None:
                    common_vars = set(vars_now.keys())
                    first_meta = vars_now
                else:
                    common_vars &= set(vars_now.keys())
                    for k in list(common_vars):
                        # Allow differing length only on time dimension (index 0)
                        s0 = first_meta.get(k, [])
                        s1 = vars_now.get(k, [])
                        if len(s0) != len(s1) or s0[1:] != s1[1:]:
                            grid_consistent = False
                grid_shapes.append(vars_now)
        finally:
            _close_cached_handle(handle)
    if skipped:
        warnings.append(f"Auto-skipped {len(skipped)} file(s) with different naming pattern")
    if not grid_consistent:
        warnings.append("Detected differing spatial grid shapes across sampled files")
    if missing_months:
        warnings.append(f"Detected {len(missing_months)} missing month(s) in sequence")

    sample_var = sorted(common_vars)[0] if common_vars else None
    return {
        "totalInput": len(resolved),
        "keptCount": len(kept),
        "skippedFiles": skipped[:20],
        "keptPaths": kept,
        "timeStart": time_start,
        "timeEnd": time_end,
        "missingMonths": missing_months,
        "missingCount": len(missing_months),
        "commonVars": sorted(common_vars)[:60] if common_vars else [],
        "sampleShape": first_meta.get(sample_var) if sample_var else None,
        "gridConsistent": grid_consistent,
        "warnings": warnings,
    }


def _find_spatial_axes(entry: dict[str, Any], var_name: str) -> tuple[int, int, int | None, int | None, np.ndarray, np.ndarray, list[str]]:
    info = entry["metaByName"].get(var_name)
    if not info:
        raise KeyError(f"Variable not found: {var_name}")
    dims = info["dimensions"]
    lat_ax = -1
    lon_ax = -1
    time_ax: int | None = None
    depth_ax: int | None = None
    for i, d in enumerate(dims):
        dl = d.lower()
        if dl in ("lat", "latitude", "y", "nav_lat"):
            lat_ax = i
        elif dl in ("lon", "longitude", "x", "nav_lon"):
            lon_ax = i
        elif dl.startswith("time") or dl in ("t",):
            time_ax = i
        elif dl in ("depth", "dep", "lev", "level", "z", "plev", "pressure"):
            depth_ax = i
    if lat_ax < 0 or lon_ax < 0:
        if len(dims) >= 2:
            lat_ax = len(dims) - 2
            lon_ax = len(dims) - 1
        else:
            raise ValueError(f"Variable {var_name} does not have 2D spatial axes")
    lats = _get_cached_coord_1d(entry, dims[lat_ax], info["shape"][lat_ax])
    lons = _get_cached_coord_1d(entry, dims[lon_ax], info["shape"][lon_ax])
    return lat_ax, lon_ax, time_ax, depth_ax, np.asarray(lats, dtype=np.float64), np.asarray(lons, dtype=np.float64), dims


def compute_region_stats(entry: dict[str, Any], body: dict[str, Any]) -> dict[str, Any]:
    var_name = str(body["variable"])
    lat_min = float(body.get("latMin", -90.0))
    lat_max = float(body.get("latMax", 90.0))
    lon_min = float(body.get("lonMin", -180.0))
    lon_max = float(body.get("lonMax", 180.0))
    if lat_min > lat_max:
        lat_min, lat_max = lat_max, lat_min
    depth_idx = int(body["depthIdx"]) if body.get("depthIdx") is not None else 0
    time_idx = int(body["timeIdx"]) if body.get("timeIdx") is not None else 0

    info = entry["metaByName"].get(var_name)
    if not info:
        raise KeyError(f"Variable not found: {var_name}")
    lat_ax, lon_ax, time_ax, depth_ax, lats, lons, dims = _find_spatial_axes(entry, var_name)
    shape = info["shape"]
    lat_mask = (lats >= lat_min) & (lats <= lat_max)
    lon_mask = _normalize_lon_mask(lons, lon_min, lon_max)
    lat_indices = np.nonzero(lat_mask)[0]
    lon_indices = np.nonzero(lon_mask)[0]
    if lat_indices.size == 0 or lon_indices.size == 0:
        raise ValueError("Selected bounding box contains no grid points")

    # Read 2D active slice for instantaneous summary stats
    starts = [0] * len(shape)
    counts = [1] * len(shape)
    starts[lat_ax] = 0
    counts[lat_ax] = shape[lat_ax]
    starts[lon_ax] = 0
    counts[lon_ax] = shape[lon_ax]
    if depth_ax is not None:
        starts[depth_ax] = max(0, min(shape[depth_ax] - 1, depth_idx))
    if time_ax is not None:
        starts[time_ax] = max(0, min(shape[time_ax] - 1, time_idx))
    arr, _, _ = read_var_array_binary(entry, var_name, starts, counts)
    arr2d = np.squeeze(arr)
    if arr2d.ndim != 2:
        raise ValueError(f"Expected 2D slice, got shape {arr.shape}")
    if lat_ax > lon_ax:
        arr2d = arr2d.T
    sub = np.asarray(arr2d[np.ix_(lat_indices, lon_indices)], dtype=np.float64)
    w_lat = np.maximum(0.0, np.cos(np.deg2rad(lats[lat_indices])))
    w2d = np.broadcast_to(w_lat[:, None], sub.shape)
    fin = np.isfinite(sub)
    valid_count = int(fin.sum())
    if valid_count == 0:
        return {
            "variable": var_name,
            "latMin": lat_min, "latMax": lat_max, "lonMin": lon_min, "lonMax": lon_max,
            "validCount": 0, "totalCount": int(sub.size),
            "mean": None, "std": None, "min": None, "max": None,
            "seriesLabels": [], "seriesValues": [], "seasonalCycle": None, "trendPerDecade": None, "pValue": None,
        }
    fv = sub[fin]
    fw = w2d[fin]
    wsum = float(fw.sum())
    wmean = float((fv * fw).sum() / wsum) if wsum > 0 else float(fv.mean())
    wvar = float(((fv - wmean) ** 2 * fw).sum() / wsum) if wsum > 0 else float(fv.var())
    wstd = math.sqrt(max(0.0, wvar))

    # Optional time series & trend across up to 120 evenly sampled steps
    labels: list[str] = []
    series_vals: list[float | None] = []
    seasonal: list[float | None] | None = None
    trend_dec: float | None = None
    p_val: float | None = None
    if time_ax is not None and shape[time_ax] >= 2:
        nt = shape[time_ax]
        max_steps = int(body.get("maxSteps", 120))
        stride = max(1, math.ceil(nt / max(12, max_steps)))
        t_indices = list(range(0, nt, stride))
        recs = _get_session_time_records(entry)
        months_seen: list[int] = []
        frac_years: list[float] = []
        for ti in t_indices:
            st = list(starts)
            st[time_ax] = ti
            a_t, _, _ = read_var_array_binary(entry, var_name, st, counts)
            a2 = np.squeeze(a_t)
            if lat_ax > lon_ax and a2.ndim == 2:
                a2 = a2.T
            sb = np.asarray(a2[np.ix_(lat_indices, lon_indices)], dtype=np.float64)
            fn = np.isfinite(sb)
            if fn.any():
                wf = w2d[fn]
                ws = float(wf.sum())
                mv = float((sb[fn] * wf).sum() / ws) if ws > 0 else float(sb[fn].mean())
                series_vals.append(_finite_or_none(mv, 6))
            else:
                series_vals.append(None)
            if ti < len(recs):
                labels.append(str(recs[ti].get("label", ti)))
                months_seen.append(int(recs[ti].get("month", (ti % 12) + 1)))
                frac_years.append(float(recs[ti].get("fracYear", ti / 12.0)))
            else:
                labels.append(f"t={ti}")
                months_seen.append((ti % 12) + 1)
                frac_years.append(ti / 12.0)

        # Seasonal cycle (12 months)
        if len(series_vals) >= 12:
            msums = [0.0] * 12
            mcnts = [0] * 12
            for m, v in zip(months_seen, series_vals):
                if v is not None and 1 <= m <= 12:
                    msums[m - 1] += v
                    mcnts[m - 1] += 1
            seasonal = [_finite_or_none(msums[i] / mcnts[i], 6) if mcnts[i] > 0 else None for i in range(12)]

        # OLS linear trend per decade
        pts = [(x, y) for x, y in zip(frac_years, series_vals) if y is not None and math.isfinite(x)]
        if len(pts) >= 4:
            xs = np.asarray([p[0] for p in pts], dtype=np.float64)
            ys = np.asarray([p[1] for p in pts], dtype=np.float64)
            mx, my = float(xs.mean()), float(ys.mean())
            sxx = float(((xs - mx) ** 2).sum())
            if sxx > 1e-12:
                sxy = float(((xs - mx) * (ys - my)).sum())
                slope = sxy / sxx
                trend_dec = _finite_or_none(slope * 10.0, 6)
                sse = float(((ys - (my + slope * (xs - mx))) ** 2).sum())
                df = len(pts) - 2
                se = math.sqrt(max(0.0, sse) / max(1, df) / sxx)
                if se > 1e-12:
                    p_val = _finite_or_none(_approx_two_tailed_p(abs(slope) / se, df), 6)

    unit_val = str(info.get("attributes", {}).get("units", "") or "")
    return {
        "variable": var_name,
        "unit": unit_val,
        "latMin": lat_min, "latMax": lat_max, "lonMin": lon_min, "lonMax": lon_max,
        "validCount": valid_count,
        "totalCount": int(sub.size),
        "gridRows": int(lat_indices.size),
        "gridCols": int(lon_indices.size),
        "mean": _finite_or_none(wmean, 6),
        "std": _finite_or_none(wstd, 6),
        "min": _finite_or_none(float(fv.min()), 6),
        "max": _finite_or_none(float(fv.max()), 6),
        "seriesLabels": labels,
        "seriesValues": series_vals,
        "seasonalCycle": seasonal,
        "trendPerDecade": trend_dec,
        "pValue": p_val,
    }


def _validate_safe_nc_path(raw_path: str, must_exist: bool = True) -> str:
    if not isinstance(raw_path, str) or not raw_path.strip():
        raise ValueError("Missing file path")
    if "\x00" in raw_path:
        raise ValueError("Invalid null byte in path")
    if raw_path.startswith(("\\\\.\\", "\\\\?\\GLOBALROOT")):
        raise ValueError("Device paths are not allowed")
    resolved = os.path.abspath(raw_path)
    base = os.path.basename(resolved).split(".")[0].upper()
    if os.name == "nt" and base in {"CON", "PRN", "AUX", "NUL", "COM1", "COM2", "COM3", "COM4", "LPT1", "LPT2", "LPT3"}:
        raise ValueError("Reserved device name is not allowed")
    if must_exist and not os.path.isfile(resolved):
        raise FileNotFoundError(f"File not found: {os.path.basename(resolved)}")
    return resolved


def crop_export_netcdf(entry: dict[str, Any], body: dict[str, Any]) -> dict[str, Any]:
    """Crop variable to lat/lon box (and optional single depth/time or full range) and write a valid CF-1.8 NetCDF4 file."""
    var_name = str(body["variable"])
    out_path = str(body.get("outPath", "")).strip()
    resolved_out = _validate_safe_nc_path(out_path, must_exist=False)
    if not resolved_out.lower().endswith((".nc", ".nc4", ".netcdf")):
        raise ValueError("Output file must have a .nc, .nc4, or .netcdf extension")
    if os.path.islink(resolved_out):
        raise ValueError("Refusing to overwrite a symbolic link")
    if os.name == "nt":
        low_out = resolved_out.lower()
        for blocked in (os.environ.get("WINDIR", "C:\\Windows").lower(), "c:\\program files"):
            if blocked and low_out.startswith(blocked):
                raise ValueError("Refusing to write inside system directory")
    parent = os.path.dirname(resolved_out)
    if not os.path.isdir(parent):
        raise ValueError(f"Output directory does not exist: {os.path.basename(parent)}")

    lat_min = float(body.get("latMin", -90.0))
    lat_max = float(body.get("latMax", 90.0))
    lon_min = float(body.get("lonMin", -180.0))
    lon_max = float(body.get("lonMax", 180.0))
    if lat_min > lat_max:
        lat_min, lat_max = lat_max, lat_min

    info = entry["metaByName"].get(var_name)
    if not info:
        raise KeyError(f"Variable not found: {var_name}")
    lat_ax, lon_ax, time_ax, depth_ax, lats, lons, dims = _find_spatial_axes(entry, var_name)
    shape = info["shape"]
    lat_indices = np.nonzero((lats >= lat_min) & (lats <= lat_max))[0]
    lon_indices = np.nonzero(_normalize_lon_mask(lons, lon_min, lon_max))[0]
    if lat_indices.size == 0 or lon_indices.size == 0:
        raise ValueError("Selected bounding box contains no grid points")

    starts = [0] * len(shape)
    counts = list(shape)
    if body.get("timeIdx") is not None and time_ax is not None:
        starts[time_ax] = max(0, min(shape[time_ax] - 1, int(body["timeIdx"])))
        counts[time_ax] = 1
    if body.get("depthIdx") is not None and depth_ax is not None:
        starts[depth_ax] = max(0, min(shape[depth_ax] - 1, int(body["depthIdx"])))
        counts[depth_ax] = 1

    # Read full lat/lon range so antimeridian wrapping works cleanly via np.take
    arr, _, _ = read_var_array_binary(entry, var_name, starts, counts)
    arr = np.take(arr, lat_indices, axis=lat_ax)
    arr = np.take(arr, lon_indices, axis=lon_ax)

    out_var_name = re.sub(r"[^a-zA-Z0-9_]", "_", os.path.basename(var_name)) or "data"
    with NC_GLOBAL_LOCK:
        with nc.Dataset(resolved_out, "w", format="NETCDF4") as dst:
            dst.Conventions = "CF-1.8"
            dst.title = f"Pelagic cropped subset of {var_name}"
            dst.history = f"Cropped lat [{lat_min}, {lat_max}], lon [{lon_min}, {lon_max}] by Pelagic"
            for i, dname in enumerate(dims):
                safe_d = re.sub(r"[^a-zA-Z0-9_]", "_", dname) or f"dim{i}"
                dst.createDimension(safe_d, int(arr.shape[i]))
                cvar = dst.createVariable(safe_d, "f8", (safe_d,))
                if i == lat_ax:
                    cvar[:] = lats[lat_indices]
                    cvar.units = "degrees_north"
                elif i == lon_ax:
                    cvar[:] = lons[lon_indices]
                    cvar.units = "degrees_east"
                else:
                    if i == time_ax and entry.get("multi") is not None:
                        try:
                            coord_arr, _, _ = read_var_array_binary(entry, dname, None, None)
                            coord_full = np.asarray(coord_arr, dtype=np.float64).ravel()
                        except Exception:
                            recs = _get_session_time_records(entry)
                            if len(recs) == shape[i]:
                                coord_full = np.asarray([float(r.get("cfNum", idx)) for idx, r in enumerate(recs)], dtype=np.float64)
                            else:
                                coord_full = np.arange(shape[i], dtype=np.float64)
                    else:
                        coord_full = _get_cached_coord_1d(entry, dname, shape[i])
                    if coord_full.size != shape[i]:
                        coord_full = np.arange(shape[i], dtype=np.float64)
                    cvar[:] = np.asarray(coord_full[starts[i] : starts[i] + counts[i]], dtype=np.float64)
                    dmeta = info["dims"][i] if i < len(info["dims"]) else {}
                    if dmeta.get("units"):
                        cvar.units = str(dmeta["units"])
                    if dmeta.get("calendar"):
                        cvar.calendar = str(dmeta["calendar"])
            safe_dims = tuple(re.sub(r"[^a-zA-Z0-9_]", "_", d) or f"dim{i}" for i, d in enumerate(dims))
            vout = dst.createVariable(out_var_name, "f4", safe_dims, zlib=True, complevel=2, fill_value=np.float32(np.nan))
            vout[:] = np.asarray(arr, dtype=np.float32)
            attrs = info.get("attributes", {})
            for k in ("long_name", "standard_name", "units", "comment"):
                if k in attrs and attrs[k] is not None:
                    vout.setncattr(k, str(attrs[k]))

    return {
        "outPath": resolved_out,
        "bytesWritten": int(os.path.getsize(resolved_out)),
        "shape": [int(s) for s in arr.shape],
    }


class BrowzarrHandler(BaseHTTPRequestHandler):
    protocol_version = "HTTP/1.1"

    def log_message(self, format: str, *args: Any) -> None:
        # Suppress noisy per-request logging
        return

    def _send_json(self, status: int, obj: Any) -> None:
        data = json.dumps(obj, ensure_ascii=False, allow_nan=False).encode("utf-8")
        try:
            self.send_response(status)
            self.send_header("Content-Type", "application/json; charset=utf-8")
            self.send_header("Content-Length", str(len(data)))
            self.send_header("Cache-Control", "no-store")
            self.end_headers()
            self.wfile.write(data)
        except (BrokenPipeError, ConnectionResetError, ConnectionAbortedError):
            self.close_connection = True

    def _check_host(self) -> bool:
        host = (self.headers.get("Host") or "").strip().lower()
        if host and not (host.startswith(("127.0.0.1:", "localhost:", "[::1]:")) or host in ("127.0.0.1", "localhost", "[::1]")):
            self._send_json(HTTPStatus.FORBIDDEN, {"ok": False, "error": "Invalid Host header"})
            return False
        origin = (self.headers.get("Origin") or "").strip().lower()
        if origin and origin != "null":
            try:
                po = urllib.parse.urlparse(origin)
                if po.scheme not in ("http", "https") or (po.hostname or "").lower() not in ("127.0.0.1", "localhost", "::1"):
                    self._send_json(HTTPStatus.FORBIDDEN, {"ok": False, "error": "Invalid Origin header"})
                    return False
            except Exception:
                self._send_json(HTTPStatus.FORBIDDEN, {"ok": False, "error": "Invalid Origin header"})
                return False
        return True

    def _read_json(self) -> dict[str, Any]:
        raw_len = self.headers.get("Content-Length", "0")
        try:
            length = int(raw_len)
        except ValueError as exc:
            raise ValueError("Invalid Content-Length header") from exc
        if length < 0 or length > 4 * 1024 * 1024:
            raise ValueError("Request body size out of allowed range")
        raw = self.rfile.read(length) if length > 0 else b"{}"
        return json.loads(raw.decode("utf-8"))

    def _check_token(self) -> bool:
        expected = self.server.token  # type: ignore[attr-defined]
        provided = self.headers.get("X-Browzarr-Token", "")
        if not provided or not secrets.compare_digest(provided, expected):
            self._send_json(HTTPStatus.FORBIDDEN, {"ok": False, "error": "Forbidden"})
            return False
        return True

    def do_POST(self) -> None:
        if not self._check_host():
            return
        parsed = urllib.parse.urlparse(self.path)
        path = parsed.path

        if not path.startswith("/api/nc/"):
            self._send_json(HTTPStatus.NOT_FOUND, {"ok": False, "error": "Not found"})
            return

        if not self._check_token():
            return

        store: SessionStore = self.server.store  # type: ignore[attr-defined]
        try:
            body = self._read_json()

            if path == "/api/nc/open":
                file_path = body.get("path", "")
                if not isinstance(file_path, str) or not file_path.strip():
                    self._send_json(HTTPStatus.BAD_REQUEST, {"ok": False, "error": "Missing path"})
                    return
                res = store.open_file(file_path)
                self._send_json(HTTPStatus.OK, {"ok": True, **res})
                return

            if path == "/api/nc/open_multi":
                paths = body.get("paths", [])
                if not isinstance(paths, list) or not paths:
                    self._send_json(HTTPStatus.BAD_REQUEST, {"ok": False, "error": "Missing paths list"})
                    return
                res = store.open_multi(paths)
                self._send_json(HTTPStatus.OK, {"ok": True, **res})
                return

            if path == "/api/nc/inspect_multi":
                paths = body.get("paths", [])
                if not isinstance(paths, list) or not paths:
                    self._send_json(HTTPStatus.BAD_REQUEST, {"ok": False, "error": "Missing paths list"})
                    return
                res = inspect_multi_files(paths)
                self._send_json(HTTPStatus.OK, {"ok": True, **res})
                return

            if path == "/api/nc/region_stats":
                entry = store.get(body["sessionId"])
                res = compute_region_stats(entry, body)
                self._send_json(HTTPStatus.OK, {"ok": True, **res})
                return

            if path == "/api/nc/crop_export":
                entry = store.get(body["sessionId"])
                res = crop_export_netcdf(entry, body)
                self._send_json(HTTPStatus.OK, {"ok": True, **res})
                return

            if path == "/api/nc/decode_time":
                vals = body.get("values", [])
                units = str(body.get("units", ""))
                cal = body.get("calendar")
                labels = _decode_time_values(vals, units, str(cal) if cal else None)
                self._send_json(HTTPStatus.OK, {"ok": True, "labels": labels})
                return

            if path == "/api/nc/grid_slice":
                entry = store.get(body["sessionId"])
                var_name = body["variable"]
                starts = body.get("starts")
                counts = body.get("counts")
                arr, _, shape = read_var_array_binary(entry, var_name, starts, counts)
                arr2d = np.squeeze(arr)
                if arr2d.ndim == 1:
                    arr2d = arr2d[None, :]
                elif arr2d.ndim == 0:
                    arr2d = arr2d.reshape(1, 1)
                elif arr2d.ndim > 2:
                    arr2d = arr2d.reshape(-1, arr2d.shape[-1])
                rows, cols = int(arr2d.shape[0]), int(arr2d.shape[1])
                r0 = max(0, int(body.get("rowStart", 0)))
                c0 = max(0, int(body.get("colStart", 0)))
                rc = min(rows - r0, max(1, int(body.get("rowCount", 50))))
                cc = min(cols - c0, max(1, int(body.get("colCount", 25))))
                page = arr2d[r0 : r0 + rc, c0 : c0 + cc]
                vals_out = [
                    [None if (not np.isfinite(float(x))) else round(float(x), 6) for x in row]
                    for row in page.tolist()
                ]
                finite = arr2d[np.isfinite(arr2d)]
                stats = {
                    "rows": rows,
                    "cols": cols,
                    "nanCount": int(arr2d.size - finite.size),
                    "min": float(finite.min()) if finite.size else None,
                    "max": float(finite.max()) if finite.size else None,
                    "mean": float(finite.mean()) if finite.size else None,
                }
                self._send_json(HTTPStatus.OK, {"ok": True, "values": vals_out, "rowStart": r0, "colStart": c0, "stats": stats})
                return

            if path == "/api/nc/varinfo":
                entry = store.get(body["sessionId"])
                var_name = body["variable"]
                with entry["lock"]:
                    cached = entry["metaByName"].get(var_name)
                    if cached is None:
                        with NC_GLOBAL_LOCK:
                            cached = collect_var_info(_get_entry_dataset(entry, 0), var_name)
                        entry["metaByName"][var_name] = cached
                self._send_json(HTTPStatus.OK, {"ok": True, "info": cached})
                return

            if path == "/api/nc/slice":
                entry = store.get(body["sessionId"])
                var_name = body["variable"]
                starts = body.get("starts")
                counts = body.get("counts")
                arr, dtype, shape = read_var_array_binary(entry, var_name, starts, counts)
                mv = memoryview(arr).cast("B")
                self.send_response(HTTPStatus.OK)
                self.send_header("Content-Type", "application/octet-stream")
                self.send_header("Content-Length", str(len(mv)))
                self.send_header("Cache-Control", "no-store")
                self.send_header("X-Dtype", dtype)
                self.send_header("X-Shape", json.dumps(shape))
                self.end_headers()
                # Stream via zero-copy memoryview slices to avoid allocating a duplicate 64 MB bytes object
                step = 8 * 1024 * 1024
                try:
                    if len(mv) <= step:
                        self.wfile.write(mv)
                    else:
                        for off in range(0, len(mv), step):
                            self.wfile.write(mv[off : off + step])
                except (BrokenPipeError, ConnectionResetError, ConnectionAbortedError):
                    self.close_connection = True
                return

            if path == "/api/nc/point_timeseries":
                entry = store.get(body["sessionId"])
                res = compute_point_timeseries(
                    entry,
                    str(body["variable"]),
                    int(body.get("latIdx", 0)),
                    int(body.get("lonIdx", 0)),
                    int(body["depthIdx"]) if body.get("depthIdx") is not None else None,
                    int(body["yearStart"]) if body.get("yearStart") is not None else None,
                    int(body["yearEnd"]) if body.get("yearEnd") is not None else None,
                    int(body.get("stride", 1)),
                )
                self._send_json(HTTPStatus.OK, {"ok": True, **res})
                return

            if path == "/api/nc/point_profile":
                entry = store.get(body["sessionId"])
                res = compute_point_profile(
                    entry,
                    str(body["variable"]),
                    int(body.get("latIdx", 0)),
                    int(body.get("lonIdx", 0)),
                    int(body.get("timeIdx", 0)),
                )
                self._send_json(HTTPStatus.OK, {"ok": True, **res})
                return

            if path == "/api/nc/temporal_field_start":
                entry = store.get(body["sessionId"])
                res = _start_temporal_job(entry, body)
                self._send_json(HTTPStatus.OK, {"ok": True, **res})
                return

            if path == "/api/nc/temporal_field_status":
                jid = str(body.get("jobId", ""))
                with _TEMPORAL_JOBS_LOCK:
                    job = _TEMPORAL_JOBS.get(jid)
                    if job is None:
                        self._send_json(HTTPStatus.NOT_FOUND, {"ok": False, "error": "Job not found"})
                        return
                    snap = {
                        "ok": True,
                        "status": job["status"],
                        "done": job["done"],
                        "total": job["total"],
                        "pct": job["pct"],
                        "currentLabel": job["currentLabel"],
                        "elapsedMs": job["elapsedMs"],
                        "etaMs": job["etaMs"],
                        "cached": job["cached"],
                        "error": job["error"],
                    }
                self._send_json(HTTPStatus.OK, snap)
                return

            if path == "/api/nc/temporal_field_cancel":
                jid = str(body.get("jobId", ""))
                with _TEMPORAL_JOBS_LOCK:
                    job = _TEMPORAL_JOBS.get(jid)
                    if job is not None and job["status"] == "running":
                        job["cancel"] = True
                self._send_json(HTTPStatus.OK, {"ok": True})
                return

            if path == "/api/nc/temporal_field_result":
                jid = str(body.get("jobId", ""))
                with _TEMPORAL_JOBS_LOCK:
                    job = _TEMPORAL_JOBS.get(jid)
                    if job is None or job.get("status") != "done" or job.get("result") is None:
                        self._send_json(HTTPStatus.NOT_FOUND, {"ok": False, "error": "Result not ready"})
                        return
                    arr, sig_mask, meta = job["result"]
                    _TEMPORAL_JOBS.pop(jid, None)
                data_bytes = memoryview(arr).cast("B")
                sig_bytes = memoryview(sig_mask).cast("B") if sig_mask is not None else b""
                total_len = len(data_bytes) + len(sig_bytes)
                meta_out = dict(meta)
                meta_out["sigBytes"] = len(sig_bytes)
                self.send_response(HTTPStatus.OK)
                self.send_header("Content-Type", "application/octet-stream")
                self.send_header("Content-Length", str(total_len))
                self.send_header("Cache-Control", "no-store")
                self.send_header("X-Meta", json.dumps(meta_out, ensure_ascii=True, allow_nan=False))
                self.end_headers()
                step = 8 * 1024 * 1024
                try:
                    for buf in (data_bytes, sig_bytes):
                        if not buf:
                            continue
                        if len(buf) <= step:
                            self.wfile.write(buf)
                        else:
                            for off in range(0, len(buf), step):
                                self.wfile.write(buf[off : off + step])
                except (BrokenPipeError, ConnectionResetError, ConnectionAbortedError):
                    self.close_connection = True
                return

            if path == "/api/nc/temporal_field":
                entry = store.get(body["sessionId"])
                arr, sig_mask, meta = compute_temporal_field(
                    entry,
                    str(body["variable"]),
                    str(body.get("mode", "annual")),
                    int(body["depthIdx"]) if body.get("depthIdx") is not None else None,
                    int(body["targetMonth"]) if body.get("targetMonth") is not None else None,
                    int(body["targetTimeIdx"]) if body.get("targetTimeIdx") is not None else None,
                    int(body["yearStart"]) if body.get("yearStart") is not None else None,
                    int(body["yearEnd"]) if body.get("yearEnd") is not None else None,
                    int(body.get("stride", 1)),
                )
                data_bytes = memoryview(arr).cast("B")
                sig_bytes = memoryview(sig_mask).cast("B") if sig_mask is not None else b""
                total_len = len(data_bytes) + len(sig_bytes)
                meta_out = dict(meta)
                meta_out["sigBytes"] = len(sig_bytes)
                self.send_response(HTTPStatus.OK)
                self.send_header("Content-Type", "application/octet-stream")
                self.send_header("Content-Length", str(total_len))
                self.send_header("Cache-Control", "no-store")
                self.send_header("X-Meta", json.dumps(meta_out, ensure_ascii=True, allow_nan=False))
                self.end_headers()
                step = 8 * 1024 * 1024
                try:
                    for buf in (data_bytes, sig_bytes):
                        if not buf:
                            continue
                        if len(buf) <= step:
                            self.wfile.write(buf)
                        else:
                            for off in range(0, len(buf), step):
                                self.wfile.write(buf[off : off + step])
                except (BrokenPipeError, ConnectionResetError, ConnectionAbortedError):
                    self.close_connection = True
                return

            if path == "/api/nc/profile_table":
                entry = store.get(body["sessionId"])
                res = query_profile_table(entry, body)
                self._send_json(HTTPStatus.OK, {"ok": True, **res})
                return

            if path == "/api/nc/close":
                store.close(body.get("sessionId", ""))
                self._send_json(HTTPStatus.OK, {"ok": True})
                return

            if path == "/api/nc/shutdown":
                self._send_json(HTTPStatus.OK, {"ok": True})
                try:
                    self.wfile.flush()
                except Exception:
                    pass
                srv = self.server

                def _graceful_stop() -> None:
                    _time.sleep(0.05)
                    store.close_all()
                    try:
                        srv.shutdown()
                    except Exception:
                        pass

                threading.Thread(target=_graceful_stop, daemon=True).start()
                return

            self._send_json(HTTPStatus.NOT_FOUND, {"ok": False, "error": f"Unknown endpoint: {path}"})
        except ValueError as exc:
            self._send_json(HTTPStatus.BAD_REQUEST, {"ok": False, "error": str(exc)})
        except FileNotFoundError as exc:
            self._send_json(HTTPStatus.NOT_FOUND, {"ok": False, "error": str(exc)})
        except KeyError as exc:
            self._send_json(HTTPStatus.NOT_FOUND, {"ok": False, "error": str(exc)})
        except Exception as exc:
            sys.stderr.write(f"[nc_server] internal error on {path}: {exc}\n")
            self._send_json(HTTPStatus.INTERNAL_SERVER_ERROR, {"ok": False, "error": "Internal server error"})

    def do_HEAD(self) -> None:
        if not self._check_host():
            return
        self._serve_static(head_only=True)

    def do_GET(self) -> None:
        if not self._check_host():
            return
        parsed = urllib.parse.urlparse(self.path)
        if parsed.path == "/__health":
            self._send_json(HTTPStatus.OK, {"ok": True, "engine": "native-netcdf4", "netcdf4": nc.__version__})
            return
        if parsed.path == "/versions.json":
            self._send_json(HTTPStatus.NOT_FOUND, {})
            return
        self._serve_static(head_only=False)

    def _serve_static(self, head_only: bool) -> None:
        out_dir: Path = self.server.out_dir  # type: ignore[attr-defined]
        parsed = urllib.parse.urlparse(self.path)
        rel_path = urllib.parse.unquote(parsed.path)
        is_html_entry = rel_path in ("/", "/index.html")
        if rel_path.endswith("/"):
            rel_path += "index.html"

        # Path traversal & null-byte guard
        try:
            target = (out_dir / rel_path.lstrip("/")).resolve()
            target.relative_to(out_dir)
        except ValueError:
            status = HTTPStatus.BAD_REQUEST if "\x00" in rel_path else HTTPStatus.FORBIDDEN
            self.send_response(status)
            self.send_header("Content-Length", "0")
            self.end_headers()
            return

        fallback = False
        if not target.is_file():
            target = out_dir / "index.html"
            fallback = True
            if not target.is_file():
                self.send_response(HTTPStatus.NOT_FOUND)
                self.send_header("Content-Length", "0")
                self.end_headers()
                return

        ext = target.suffix.lower()
        content_type = "text/html; charset=utf-8" if fallback else EXTRA_MIME.get(ext, mimetypes.guess_type(str(target))[0] or "application/octet-stream")
        if fallback or is_html_entry or ext == ".html":
            cache_ctrl = "no-cache"
        elif parsed.path.startswith("/_next/static/") or parsed.path == "/netcdf4-wasm.wasm":
            cache_ctrl = "public, max-age=31536000, immutable"
        else:
            cache_ctrl = "public, max-age=3600"

        size = target.stat().st_size
        self.send_response(HTTPStatus.OK)
        self.send_header("Content-Type", content_type)
        self.send_header("Content-Length", str(size))
        self.send_header("Cache-Control", cache_ctrl)
        if is_html_entry:
            self.send_header("Set-Cookie", "hideSplash=true; Path=/; Max-Age=31536000; SameSite=Lax")
        self.end_headers()
        if not head_only:
            try:
                with open(target, "rb") as f:
                    while True:
                        chunk = f.read(1024 * 1024)
                        if not chunk:
                            break
                        self.wfile.write(chunk)
            except (BrokenPipeError, ConnectionResetError, ConnectionAbortedError):
                self.close_connection = True


def main() -> None:
    parser = argparse.ArgumentParser()
    parser.add_argument("--out-dir", required=True)
    parser.add_argument("--port", type=int, default=0)
    parser.add_argument("--token", required=True)
    args = parser.parse_args()

    out_dir = Path(args.out_dir).resolve()
    if not out_dir.is_dir():
        print(f"ERROR=out_dir not found: {out_dir}", flush=True)
        sys.exit(1)

    store = SessionStore()
    atexit.register(store.close_all)
    try:
        server = FastTCPServer(("127.0.0.1", args.port), BrowzarrHandler, out_dir, args.token, store)
    except OSError:
        # Preferred fixed port is already occupied; fall back cleanly to an ephemeral port
        server = FastTCPServer(("127.0.0.1", 0), BrowzarrHandler, out_dir, args.token, store)
    port = server.server_address[1]
    print(f"READY port={port}", flush=True)

    def _handle_sig(_sig: int, _frame: Any) -> None:
        store.close_all()
        threading.Thread(target=server.shutdown, daemon=True).start()

    signal.signal(signal.SIGINT, _handle_sig)
    signal.signal(signal.SIGTERM, _handle_sig)

    try:
        server.serve_forever()
    finally:
        store.close_all()


if __name__ == "__main__":
    main()
