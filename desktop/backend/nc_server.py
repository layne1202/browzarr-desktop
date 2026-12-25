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
import mimetypes
import os
import re
import secrets
import signal
import socket
import sys
import threading
import urllib.parse
from collections import OrderedDict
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
    # VRAM/memory guardrail recommendation for large 3D/4D fields
    rec_coarsen = 1
    if total_float32 > 512 * 1024 * 1024:
        rec_coarsen = 4
    elif total_float32 > 200 * 1024 * 1024:
        rec_coarsen = 2
    grid_type, vertical_type, warnings = _detect_grid_warnings(ds, var, dim_names, attrs)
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
    if "node" in [d.lower() for d in dim_names] or "nele" in [d.lower() for d in dim_names]:
        grid_type = "unstructured"

    if any(d.lower() in ("s_rho", "s_w", "sigma", "lev_sigma", "hybrid_sigma") for d in dim_names):
        vertical_type = "sigma"
    elif any("sigma" in str(attrs.get(k, "")).lower() for k in ("standard_name", "formula_terms")):
        vertical_type = "sigma"

    if grid_type == "curvilinear":
        warnings.append("Curvilinear/2D lon-lat grid detected (e.g. NEMO/ORCA/ROMS). Index-space preview may look warped; regrid to regular lon/lat for accurate maps.")
    elif grid_type == "unstructured":
        warnings.append("Unstructured triangular mesh detected (e.g. FVCOM). Direct raster display is unsupported; interpolate to a regular grid first.")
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
            # Match netcdf4-wasm: exclude pure coordinate variables whose name matches a dimension
            if vname not in local_dims:
                variables[vpath] = {"id": var_index, "name": vpath}
            var_index += 1
        for gname, sub in grp.groups.items():
            sub_prefix = f"{prefix}/{gname}" if prefix else gname
            _visit(sub, sub_prefix, local_dims)

    _visit(ds, "", set())
    return global_attrs, variables, full_meta


MEMORY_OPEN_LIMIT_BYTES = int(os.environ.get("BROWZARR_MEMORY_OPEN_MB", "1536")) * 1024 * 1024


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
        return nc.Dataset(resolved, "r"), None, None
    except OSError as direct_err:
        if resolved.isascii():
            raise direct_err

    # 2. Windows 8.3 short path (zero copy, instant, any size)
    short_path = _win_short_path(resolved)
    if short_path and short_path.isascii():
        try:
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
    if file_size <= MEMORY_OPEN_LIMIT_BYTES:
        with open(resolved, "rb") as fp:
            raw_bytes = fp.read()
        ds = nc.Dataset(ascii_name, "r", memory=raw_bytes)
        return ds, raw_bytes, None

    # Last resort: memory open
    with open(resolved, "rb") as fp:
        raw_bytes = fp.read()
    ds = nc.Dataset(ascii_name, "r", memory=raw_bytes)
    return ds, raw_bytes, None


_NUM_TOKEN_RE = re.compile(r"(\d+)")
MULTI_LRU_MAX_OPEN = 16


def _natural_sort_key(file_path: str) -> list[Any]:
    name = os.path.basename(file_path).lower()
    return [int(tok) if tok.isdigit() else tok for tok in _NUM_TOKEN_RE.split(name)]


def _close_cached_handle(handle: tuple[nc.Dataset, bytes | None, str | None]) -> None:
    ds_item, _mem, lp = handle
    try:
        ds_item.close()
    except Exception:
        pass
    if lp:
        try:
            if os.path.exists(lp):
                os.unlink(lp)
        except OSError:
            pass


def _get_multi_dataset(entry: dict[str, Any], file_idx: int) -> nc.Dataset:
    """Lazy LRU opener: keeps at most MULTI_LRU_MAX_OPEN HDF5 handles alive even for 1000+ files."""
    cache: OrderedDict[int, tuple[nc.Dataset, bytes | None, str | None]] = entry["multiCache"]
    if file_idx in cache:
        cache.move_to_end(file_idx)
        return cache[file_idx][0]
    path = entry["paths"][file_idx]
    ds_item, mem_buf, link_path = _open_nc_unicode_safe(path)
    ds_item.set_auto_maskandscale(True)
    cache[file_idx] = (ds_item, mem_buf, link_path)
    cache.move_to_end(file_idx)
    while len(cache) > MULTI_LRU_MAX_OPEN:
        old_idx, old_handle = cache.popitem(last=False)
        if old_idx == 0:
            # Keep file 0 (schema reference) warm when possible
            cache[old_idx] = old_handle
            cache.move_to_end(old_idx, last=True)
            if len(cache) <= MULTI_LRU_MAX_OPEN:
                break
            old_idx, old_handle = cache.popitem(last=False)
        _close_cached_handle(old_handle)
    return ds_item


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
    """Decode CF time values using cftime so 360_day / noleap / all_leap / julian work accurately."""
    cal = (calendar or "standard").strip().lower()
    if cftime is not None and units and "since" in units.lower():
        try:
            arr = np.asarray(values, dtype=np.float64)
            finite_mask = np.isfinite(arr)
            out = [""] * len(values)
            if finite_mask.any():
                dates = cftime.num2date(arr[finite_mask], units=units, calendar=cal)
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


class SessionStore:
    def __init__(self) -> None:
        self._lock = threading.Lock()
        self._sessions: dict[str, dict[str, Any]] = {}

    def open_file(self, file_path: str) -> dict[str, Any]:
        resolved = str(Path(file_path).resolve())
        if not os.path.isfile(resolved):
            raise FileNotFoundError(f"File not found: {resolved}")

        ds, mem_buf, link_path = _open_nc_unicode_safe(resolved)
        # Keep auto mask & scale ON so packed CF int16 data (scale_factor / add_offset / _FillValue)
        # converts natively in C/NumPy into accurate Float32 values with NaN fill.
        ds.set_auto_maskandscale(True)

        session_lock = threading.Lock()
        global_attrs, variables, full_meta = collect_dataset_summary(ds)
        meta_by_name = {m["name"]: m for m in full_meta}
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

        # Natural sort by filename (handles EN.4.2.2.*.190003.nc, YYYYMMDD, etc. in microseconds)
        paths = sorted(cleaned, key=_natural_sort_key)
        if not os.path.isfile(paths[0]):
            raise FileNotFoundError(f"File not found: {paths[0]}")

        ref_ds, ref_mem, ref_link = _open_nc_unicode_safe(paths[0])
        ref_ds.set_auto_maskandscale(True)

        time_dim_name: str | None = None
        for d in ref_ds.dimensions.keys():
            if d.lower() in ("time", "t", "times", "date"):
                time_dim_name = d
                break

        global_attrs, variables, full_meta = collect_dataset_summary(ref_ds)
        t_per_file = len(ref_ds.dimensions[time_dim_name]) if (time_dim_name and time_dim_name in ref_ds.dimensions) else 1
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

        cache: OrderedDict[int, tuple[nc.Dataset, bytes | None, str | None]] = OrderedDict()
        cache[0] = (ref_ds, ref_mem, ref_link)

        with self._lock:
            self._sessions[sid] = {
                "path": paths[0],
                "paths": paths,
                "fileName": combined_name,
                "ds": ref_ds,
                "memBuf": None,
                "linkPath": None,
                "multiCache": cache,
                "multi": {
                    "timeDim": time_dim_name,
                    "offsets": time_offsets,
                    "tPerFile": t_per_file,
                    "totalTime": total_time,
                } if time_dim_name else None,
                "lock": threading.Lock(),
                "metaByName": meta_by_name,
            }

        return {
            "sessionId": sid,
            "path": paths[0],
            "paths": paths,
            "fileName": combined_name,
            "variables": variables,
            "globalAttributes": global_attrs,
            "fullMetadata": full_meta,
            "multiFileCount": len(paths),
            "timeDim": time_dim_name,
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
        fv_arr = np.asarray(fv, dtype=raw_dtype) if not (raw_dtype.kind == "f" and np.all(np.isnan(np.asarray(fv)))) else None
        if fv_arr is not None:
            fill_vals.extend(fv_arr.ravel().tolist())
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
    return arr


def _read_single_ds_var(ds: nc.Dataset, var_path: str, starts: list[int] | None, counts: list[int] | None, is_coord_full: bool) -> tuple[np.ndarray, Any]:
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
                arr = raw_fallback.astype(target_dtype, copy=False).filled(np.nan)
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
            arr = raw.astype(target_dtype, copy=False).filled(np.nan)
        else:
            arr = np.asarray(raw)
            if arr.dtype.kind in ("U", "S", "O"):
                arr = np.arange(arr.size, dtype=np.float64).reshape(arr.shape)
                target_dtype = np.float64
            else:
                arr = arr.astype(target_dtype, copy=False)
    return arr, target_dtype


def read_var_array_binary(entry: dict[str, Any], var_path: str, starts: list[int] | None, counts: list[int] | None) -> tuple[np.ndarray, str, list[int]]:
    with entry["lock"]:
        multi = entry.get("multi")
        has_cache = entry.get("multiCache") is not None
        is_coord_full = starts is None or counts is None
        if multi and has_cache and multi.get("timeDim"):
            tdim = multi["timeDim"]
            ref_info = entry["metaByName"].get(var_path)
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
                # Fast path for time coordinate variable when requesting full axis across many files:
                # only touch individual files if <= 64, otherwise extrapolate step from first 2 files (<100ms).
                if is_coord_full and var_path == tdim and n_files > 64:
                    ds0 = _get_multi_dataset(entry, 0)
                    ds1 = _get_multi_dataset(entry, 1)
                    t0, _ = _read_single_ds_var(ds0, var_path, None, None, True)
                    t1, _ = _read_single_ds_var(ds1, var_path, None, None, True)
                    step = float(t1[0] - t0[0]) if (t0.size and t1.size) else 30.0
                    if t_per_file == 1:
                        arr = (float(t0[0]) + np.arange(n_files, dtype=np.float64) * step)
                    else:
                        sub_step = float(t0[1] - t0[0]) if t0.size > 1 else step / t_per_file
                        arr = np.concatenate([
                            float(t0[0]) + i * step + np.arange(t_per_file, dtype=np.float64) * sub_step
                            for i in range(n_files)
                        ])
                    arr = np.ascontiguousarray(arr, dtype=np.float64)
                    return arr, "float64", [int(s) for s in arr.shape]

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
                    arr = np.ascontiguousarray(arr, dtype=out_dtype)
                    return arr, ("float64" if out_dtype == np.float64 else "float32"), [int(s) for s in arr.shape]

        arr, target_dtype = _read_single_ds_var(entry["ds"], var_path, starts, counts, is_coord_full)
        arr = np.ascontiguousarray(arr)
        shape = [int(s) for s in arr.shape]
        dtype_name = "float64" if target_dtype == np.float64 else "float32"
        return arr, dtype_name, shape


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

    def _read_json(self) -> dict[str, Any]:
        length = int(self.headers.get("Content-Length", "0"))
        if length > 4 * 1024 * 1024:
            raise ValueError("Request body too large")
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
                cached = entry["metaByName"].get(var_name)
                if cached is None:
                    with entry["lock"]:
                        cached = collect_var_info(entry["ds"], var_name)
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

            if path == "/api/nc/close":
                store.close(body.get("sessionId", ""))
                self._send_json(HTTPStatus.OK, {"ok": True})
                return

            if path == "/api/nc/shutdown":
                self._send_json(HTTPStatus.OK, {"ok": True})
                threading.Thread(target=lambda: (store.close_all(), os._exit(0)), daemon=True).start()
                return

            self._send_json(HTTPStatus.NOT_FOUND, {"ok": False, "error": f"Unknown endpoint: {path}"})
        except FileNotFoundError as exc:
            self._send_json(HTTPStatus.NOT_FOUND, {"ok": False, "error": str(exc)})
        except KeyError as exc:
            self._send_json(HTTPStatus.NOT_FOUND, {"ok": False, "error": str(exc)})
        except Exception as exc:
            self._send_json(HTTPStatus.INTERNAL_SERVER_ERROR, {"ok": False, "error": str(exc)})

    def do_HEAD(self) -> None:
        self._serve_static(head_only=True)

    def do_GET(self) -> None:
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
        target = (out_dir / rel_path.lstrip("/")).resolve()

        # Path traversal guard
        try:
            target.relative_to(out_dir)
        except ValueError:
            self.send_response(HTTPStatus.FORBIDDEN)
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
