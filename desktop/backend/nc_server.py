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
import secrets
import signal
import socket
import sys
import threading
import urllib.parse
from http import HTTPStatus
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from typing import Any

import netCDF4 as nc
import numpy as np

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
        dims_meta.append({
            "name": dname,
            "len": int(dlen),
            "id": coord_id,
            "units": units,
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
    # Remove _FillValue/missing_value auto-confusion only in attributes? Keep them for display.
    return {
        "name": var_path,
        "dtype": dtype,
        "dtype_base": dtype,
        "shape": shape,
        "dims": dims_meta,
        "dimensions": dim_names,
        "size": int(size),
        "totalSize": int(size * itemsize),
        "attributes": attrs,
        "chunked": is_chunked,
        "chunks": chunks,
    }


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


def _cleanup_entry_resources(entry: dict[str, Any]) -> None:
    try:
        entry["ds"].close()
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
                "fileName": os.path.basename(resolved),
                "ds": ds,
                "memBuf": mem_buf,
                "linkPath": link_path,
                "lock": session_lock,
                "metaByName": meta_by_name,
            }

        return {
            "sessionId": sid,
            "path": resolved,
            "fileName": os.path.basename(resolved),
            "variables": variables,
            "globalAttributes": global_attrs,
            "fullMetadata": full_meta,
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


def read_var_array_binary(entry: dict[str, Any], var_path: str, starts: list[int] | None, counts: list[int] | None) -> tuple[np.ndarray, str, list[int]]:
    with entry["lock"]:
        ds: nc.Dataset = entry["ds"]
        _, var = resolve_group_and_var(ds, var_path)
        slices = (
            slice(None)
            if (starts is None or counts is None)
            else tuple(slice(int(s), int(s) + int(c)) for s, c in zip(starts, counts))
        )
        is_coord_full = starts is None or counts is None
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
            prev_mask = True
            prev_scale = True
            try:
                var.set_auto_maskandscale(False)
                raw = np.asarray(var[slices])
                arr = _fast_mask_and_scale(var, raw, target_dtype)
            except Exception:
                var.set_auto_maskandscale(prev_mask and prev_scale)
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

        arr = np.ascontiguousarray(arr)
        shape = [int(s) for s in arr.shape]
        dtype_name = "float64" if target_dtype == np.float64 else "float32"
        return arr, dtype_name, shape


class FastTCPServer(ThreadingHTTPServer):
    allow_reuse_address = True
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
