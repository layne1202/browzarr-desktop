"""Comprehensive pytest regression suite for Pelagic's native NetCDF backend (nc_server.py)."""
from __future__ import annotations

import http.client
import json
import os
import sys
import threading
from pathlib import Path

import netCDF4 as nc
import numpy as np
import pytest

BACKEND_DIR = Path(__file__).resolve().parent.parent
if str(BACKEND_DIR) not in sys.path:
    sys.path.insert(0, str(BACKEND_DIR))

import nc_server  # noqa: E402


@pytest.fixture()
def server_ctx(tmp_path: Path):
    store = nc_server.SessionStore()
    token = "test-secret-token-123"
    srv = nc_server.FastTCPServer(("127.0.0.1", 0), nc_server.BrowzarrHandler, tmp_path, token, store)
    port = srv.server_address[1]
    t = threading.Thread(target=srv.serve_forever, daemon=True)
    t.start()
    try:
        yield {"port": port, "token": token, "store": store, "tmp": tmp_path}
    finally:
        store.close_all()
        srv.shutdown()
        srv.server_close()


def _post(port: int, token: str, path: str, payload: dict) -> tuple[int, dict, bytes]:
    conn = http.client.HTTPConnection("127.0.0.1", port, timeout=15)
    body = json.dumps(payload).encode("utf-8")
    conn.request(
        "POST",
        path,
        body=body,
        headers={
            "Content-Type": "application/json",
            "Content-Length": str(len(body)),
            "X-Browzarr-Token": token,
        },
    )
    resp = conn.getresponse()
    raw = resp.read()
    headers = dict(resp.getheaders())
    conn.close()
    return resp.status, headers, raw


def _make_2d_nc(path: Path) -> Path:
    with nc.Dataset(path, "w", format="NETCDF4") as ds:
        ds.createDimension("lat", 10)
        ds.createDimension("lon", 20)
        lat = ds.createVariable("lat", "f4", ("lat",))
        lon = ds.createVariable("lon", "f4", ("lon",))
        lat[:] = np.linspace(-45, 45, 10)
        lon[:] = np.linspace(-171, 171, 20)
        lat.units = "degrees_north"
        lon.units = "degrees_east"
        sst = ds.createVariable("sst", "f4", ("lat", "lon"), fill_value=np.float32(-9999.0))
        data = np.arange(200, dtype=np.float32).reshape(10, 20) * 0.1
        data[0, 0] = -9999.0
        sst[:] = data
        sst.units = "degC"
    return path


def test_2d_open_and_slice_and_bounds(server_ctx):
    p = _make_2d_nc(server_ctx["tmp"] / "test2d.nc")
    st, _, raw = _post(server_ctx["port"], server_ctx["token"], "/api/nc/open", {"path": str(p)})
    assert st == 200
    info = json.loads(raw)
    assert info["ok"] is True
    sid = info["sessionId"]

    st, hdrs, buf = _post(
        server_ctx["port"],
        server_ctx["token"],
        "/api/nc/slice",
        {"sessionId": sid, "variable": "sst", "starts": [0, 0], "counts": [10, 20]},
    )
    assert st == 200
    arr = np.frombuffer(buf, dtype=np.float32).reshape(10, 20)
    assert np.isnan(arr[0, 0])
    assert np.isclose(arr[0, 1], 0.1, atol=1e-4)

    # Out-of-bounds slice must return 400
    st, _, _ = _post(
        server_ctx["port"],
        server_ctx["token"],
        "/api/nc/slice",
        {"sessionId": sid, "variable": "sst", "starts": [0, 0], "counts": [99, 20]},
    )
    assert st == 400


def test_invalid_content_length_and_auth(server_ctx):
    # Missing token -> 403
    st, _, _ = _post(server_ctx["port"], "wrong", "/api/nc/open", {"path": "x"})
    assert st == 403

    # Invalid / negative Content-Length -> 400
    conn = http.client.HTTPConnection("127.0.0.1", server_ctx["port"], timeout=5)
    conn.putrequest("POST", "/api/nc/open")
    conn.putheader("X-Browzarr-Token", server_ctx["token"])
    conn.putheader("Content-Length", "-5")
    conn.endheaders()
    resp = conn.getresponse()
    resp.read()
    conn.close()
    assert resp.status == 400


def test_hadisst_ifremer_sentinels_and_ohc_preserved(server_ctx):
    p = server_ctx["tmp"] / "sentinels.nc"
    with nc.Dataset(p, "w", format="NETCDF4") as ds:
        ds.createDimension("lat", 4)
        ds.createDimension("lon", 4)
        lat = ds.createVariable("lat", "f4", ("lat",))
        lon = ds.createVariable("lon", "f4", ("lon",))
        lat[:] = [-30, -10, 10, 30]
        lon[:] = [0, 90, 180, 270]
        # HadISST-style -1000 sea-ice sentinel alongside explicit _FillValue=-1e30
        sst = ds.createVariable("sst", "f4", ("lat", "lon"), fill_value=np.float32(-1e30))
        arr_sst = np.full((4, 4), 20.0, dtype=np.float32)
        arr_sst[0, 0] = -1000.0
        arr_sst[0, 1] = -1e30
        sst[:] = arr_sst
        # IFREMER MLD-style 1e+9 alongside missing_value=-9999.0
        mld = ds.createVariable("mld", "f4", ("lat", "lon"))
        mld.setncattr("missing_value", np.float32(-9999.0))
        arr_mld = np.full((4, 4), 50.0, dtype=np.float32)
        arr_mld[1, 1] = 1e9
        arr_mld[1, 2] = -9999.0
        mld[:] = arr_mld
        # High-magnitude valid Ocean Heat Content (~2.5e22 J) MUST survive!
        ohc = ds.createVariable("ohc", "f8", ("lat", "lon"))
        ohc[:] = np.full((4, 4), 2.5e22, dtype=np.float64)

    st, _, raw = _post(server_ctx["port"], server_ctx["token"], "/api/nc/open", {"path": str(p)})
    assert st == 200
    sid = json.loads(raw)["sessionId"]

    _, _, b_sst = _post(server_ctx["port"], server_ctx["token"], "/api/nc/slice", {"sessionId": sid, "variable": "sst"})
    s = np.frombuffer(b_sst, dtype=np.float32).reshape(4, 4)
    assert np.isnan(s[0, 0]) and np.isnan(s[0, 1]) and np.isclose(s[2, 2], 20.0)

    _, _, b_mld = _post(server_ctx["port"], server_ctx["token"], "/api/nc/slice", {"sessionId": sid, "variable": "mld"})
    m = np.frombuffer(b_mld, dtype=np.float32).reshape(4, 4)
    assert np.isnan(m[1, 1]) and np.isnan(m[1, 2]) and np.isclose(m[2, 2], 50.0)

    _, hdr_ohc, b_ohc = _post(server_ctx["port"], server_ctx["token"], "/api/nc/slice", {"sessionId": sid, "variable": "ohc"})
    dt_ohc = np.float64 if hdr_ohc.get("X-Dtype") == "float64" else np.float32
    o = np.frombuffer(b_ohc, dtype=dt_ohc).reshape(4, 4)
    assert np.all(np.isfinite(o)) and np.isclose(o[0, 0], 2.5e22, rtol=1e-4)


def test_vlen_strings_and_4d_and_year0001(server_ctx):
    p = server_ctx["tmp"] / "complex4d.nc"
    with nc.Dataset(p, "w", format="NETCDF4") as ds:
        ds.createDimension("time", 3)
        ds.createDimension("depth", 2)
        ds.createDimension("lat", 4)
        ds.createDimension("lon", 5)
        t = ds.createVariable("time", "f8", ("time",))
        t.units = "days since 0001-01-01 00:00:00"
        t.calendar = "proleptic_gregorian"
        t[:] = [0.0, 31.0, 59.0]
        d = ds.createVariable("depth", "f4", ("depth",))
        d[:] = [5.0, 100.0]
        d.units = "m"
        lat = ds.createVariable("lat", "f4", ("lat",))
        lat[:] = [-20, 0, 20, 40]
        lon = ds.createVariable("lon", "f4", ("lon",))
        lon[:] = [0, 90, 180, 270, 350]
        v = ds.createVariable("thetao", "f4", ("time", "depth", "lat", "lon"))
        v[:] = np.ones((3, 2, 4, 5), dtype=np.float32) * 15.0
        # VLEN string variable must not crash open/summary
        sv = ds.createVariable("station_name", str, ("time",))
        sv[0] = "A"
        sv[1] = "B"
        sv[2] = "C"

    st, _, raw = _post(server_ctx["port"], server_ctx["token"], "/api/nc/open", {"path": str(p)})
    assert st == 200
    data = json.loads(raw)
    assert data["ok"] is True
    assert "thetao" in data["variables"]
    sid = data["sessionId"]
    st_v, _, raw_v = _post(server_ctx["port"], server_ctx["token"], "/api/nc/varinfo", {"sessionId": sid, "variable": "thetao"})
    assert st_v == 200
    assert json.loads(raw_v)["info"]["shape"] == [3, 2, 4, 5]

    st, _, raw_t = _post(
        server_ctx["port"],
        server_ctx["token"],
        "/api/nc/decode_time",
        {"values": [0.0, 31.0, 59.0], "units": "days since 0001-01-01 00:00:00", "calendar": "proleptic_gregorian"},
    )
    assert st == 200
    labels = json.loads(raw_t)["labels"]
    assert labels[0].startswith("0001-01")


def test_non_monotonic_lon_wrap_and_socat_sparse(server_ctx):
    p = server_ctx["tmp"] / "wrap_sparse.nc"
    with nc.Dataset(p, "w", format="NETCDF4") as ds:
        ds.createDimension("time", 2)
        ds.createDimension("lat", 4)
        ds.createDimension("lon", 6)
        lon = ds.createVariable("lon", "f4", ("lon",))
        lon[:] = [120, 150, 180, -150, -120, -90]  # dateline-wrapping unsorted in [-180,180]
        lat = ds.createVariable("lat", "f4", ("lat",))
        lat[:] = [-15, -5, 5, 15]
        t = ds.createVariable("time", "f8", ("time",))
        t.units = "days since 2020-01-01"
        t[:] = [0, 31]
        fco2 = ds.createVariable("fco2_ave_weighted", "f4", ("time", "lat", "lon"), fill_value=np.float32(np.nan))
        arr = np.full((2, 4, 6), np.nan, dtype=np.float32)
        arr[0, 1, 2] = 410.0
        arr[1, 2, 4] = 425.0
        fco2[:] = arr

    st, _, raw = _post(server_ctx["port"], server_ctx["token"], "/api/nc/open", {"path": str(p)})
    assert st == 200
    sid = json.loads(raw)["sessionId"]
    st, _, buf = _post(server_ctx["port"], server_ctx["token"], "/api/nc/slice", {"sessionId": sid, "variable": "fco2_ave_weighted"})
    assert st == 200
    arr = np.frombuffer(buf, dtype=np.float32).reshape(2, 4, 6)
    assert int(np.isfinite(arr).sum()) == 2


def test_slice_512mb_guard():
    fake_info = {"shape": [200, 1000, 1000], "dimensions": ["t", "y", "x"], "dtype": "float32"}
    with pytest.raises(ValueError):
        nc_server._validate_slice_bounds(fake_info, [0, 0, 0], [200, 1000, 1000], False)


def test_inspect_multi_region_stats_and_crop_export(server_ctx):
    tmp = server_ctx["tmp"]
    files = []
    # Create 2023-01, 2023-02, 2023-04 (missing 2023-03) + unrelated summary file
    for idx, ym in enumerate(["202301", "202302", "202304"]):
        fp = tmp / f"obs_sst_{ym}.nc"
        with nc.Dataset(fp, "w", format="NETCDF4") as ds:
            ds.createDimension("time", 1)
            ds.createDimension("lat", 10)
            ds.createDimension("lon", 12)
            t = ds.createVariable("time", "f8", ("time",))
            t.units = "days since 2023-01-01"
            t[:] = [idx * 31.0]
            lat = ds.createVariable("lat", "f4", ("lat",))
            lat[:] = np.linspace(-20, 25, 10)
            lat.units = "degrees_north"
            lon = ds.createVariable("lon", "f4", ("lon",))
            lon[:] = np.linspace(120, 230, 12)  # crosses dateline in 0..360 space
            lon.units = "degrees_east"
            v = ds.createVariable("sst", "f4", ("time", "lat", "lon"), fill_value=np.float32(np.nan))
            v[:] = np.full((1, 10, 12), 20.0 + idx * 2.0, dtype=np.float32)
            v.units = "degC"
        files.append(str(fp))
    extra = tmp / "summary_anom_mean.nc"
    _make_2d_nc(extra)
    files.append(str(extra))

    st, _, raw = _post(server_ctx["port"], server_ctx["token"], "/api/nc/inspect_multi", {"paths": files})
    assert st == 200
    insp = json.loads(raw)
    assert insp["keptCount"] == 3
    assert "summary_anom_mean.nc" in insp["skippedFiles"]
    assert "2023-03" in insp["missingMonths"]
    assert insp["gridConsistent"] is True

    # Open multi & test region_stats across antimeridian (170E to 150W)
    st, _, raw_m = _post(server_ctx["port"], server_ctx["token"], "/api/nc/open_multi", {"paths": insp["keptPaths"]})
    assert st == 200
    sid = json.loads(raw_m)["sessionId"]

    st, _, raw_rs = _post(
        server_ctx["port"],
        server_ctx["token"],
        "/api/nc/region_stats",
        {"sessionId": sid, "variable": "sst", "latMin": -10, "latMax": 10, "lonMin": 170, "lonMax": -150},
    )
    assert st == 200
    rs = json.loads(raw_rs)
    assert rs["ok"] is True
    assert rs["validCount"] > 0
    assert np.isclose(rs["mean"], 20.0, atol=1e-3)
    assert len(rs["seriesValues"]) == 3

    # Test crop_export writes valid CF-1.8 NetCDF4
    out_nc = tmp / "cropped_out.nc"
    st, _, raw_ce = _post(
        server_ctx["port"],
        server_ctx["token"],
        "/api/nc/crop_export",
        {
            "sessionId": sid,
            "variable": "sst",
            "latMin": -10,
            "latMax": 10,
            "lonMin": 170,
            "lonMax": -150,
            "outPath": str(out_nc),
        },
    )
    assert st == 200
    ce = json.loads(raw_ce)
    assert ce["bytesWritten"] > 0
    assert out_nc.exists()
    with nc.Dataset(out_nc, "r") as dst:
        assert dst.Conventions == "CF-1.8"
        assert "sst" in dst.variables
        assert dst.variables["sst"].shape[0] == 3
        assert np.all(np.isfinite(dst.variables["sst"][0, :, :]))


def test_finite_or_none_never_emits_nan():
    assert nc_server._finite_or_none(float("nan")) is None
    assert nc_server._finite_or_none(float("inf")) is None
    assert nc_server._finite_or_none(float("-inf")) is None
    assert nc_server._finite_or_none(1.2345678, 3) == 1.235


def test_security_origin_and_crop_export_guards(server_ctx):
    # Cross-origin browser request must be rejected with 403
    conn = http.client.HTTPConnection("127.0.0.1", server_ctx["port"], timeout=5)
    body = json.dumps({"path": "x"}).encode("utf-8")
    conn.request(
        "POST",
        "/api/nc/open",
        body=body,
        headers={
            "Content-Type": "application/json",
            "Content-Length": str(len(body)),
            "X-Browzarr-Token": server_ctx["token"],
            "Origin": "https://evil.example",
        },
    )
    resp = conn.getresponse()
    resp.read()
    conn.close()
    assert resp.status == 403

    # crop_export must refuse non-.nc extension & Windows device paths
    p = _make_2d_nc(server_ctx["tmp"] / "sec.nc")
    st, _, raw = _post(server_ctx["port"], server_ctx["token"], "/api/nc/open", {"path": str(p)})
    sid = json.loads(raw)["sessionId"]
    st_bad, _, _ = _post(
        server_ctx["port"],
        server_ctx["token"],
        "/api/nc/crop_export",
        {"sessionId": sid, "variable": "sst", "latMin": -10, "latMax": 10, "lonMin": -10, "lonMax": 10, "outPath": str(server_ctx["tmp"] / "evil.exe")},
    )
    assert st_bad == 400
    with pytest.raises(ValueError):
        nc_server._validate_safe_nc_path("\\\\.\\pipe\\test", must_exist=False)
    with pytest.raises(ValueError):
        nc_server._validate_safe_nc_path("C:\\tmp\\CON.nc", must_exist=False)


def test_temporal_field_centered_trend_cache_and_async_job(server_ctx):
    # Create 8 monthly single-step files (2020-01 .. 2020-08) with exact linear warming +0.5/yr (+5.0/decade)
    paths = []
    for m in range(1, 9):
        p = server_ctx["tmp"] / f"trend_2020{m:02d}.nc"
        ds = nc.Dataset(str(p), "w")
        ds.createDimension("time", 1)
        ds.createDimension("lat", 2)
        ds.createDimension("lon", 3)
        t = ds.createVariable("time", "f8", ("time",))
        t.units = f"months since 2020-{m:02d}-01"
        t[:] = [0.0]
        la = ds.createVariable("lat", "f4", ("lat",))
        la[:] = [-10.0, 10.0]
        lo = ds.createVariable("lon", "f4", ("lon",))
        lo[:] = [100.0, 120.0, 140.0]
        v = ds.createVariable("sst", "f4", ("time", "lat", "lon"))
        frac_yr = (m - 1) / 12.0
        v[:] = np.full((1, 2, 3), 20.0 + 0.5 * frac_yr, dtype=np.float32)
        ds.close()
        paths.append(str(p))

    st, _, raw = _post(server_ctx["port"], server_ctx["token"], "/api/nc/open_multi", {"paths": paths})
    assert st == 200
    sid = json.loads(raw)["sessionId"]

    # Async job start -> poll -> result
    st, _, raw = _post(
        server_ctx["port"],
        server_ctx["token"],
        "/api/nc/temporal_field_start",
        {"sessionId": sid, "variable": "sst", "mode": "trend"},
    )
    assert st == 200
    job_id = json.loads(raw)["jobId"]

    final_status = None
    for _ in range(50):
        st_p, _, raw_p = _post(
            server_ctx["port"],
            server_ctx["token"],
            "/api/nc/temporal_field_status",
            {"jobId": job_id},
        )
        assert st_p == 200
        info = json.loads(raw_p)
        if info["status"] == "done":
            final_status = info
            break
    assert final_status is not None
    assert final_status["pct"] == 100

    st_r, hdrs, raw_r = _post(
        server_ctx["port"],
        server_ctx["token"],
        "/api/nc/temporal_field_result",
        {"jobId": job_id},
    )
    assert st_r == 200
    meta = json.loads(hdrs["X-Meta"])
    assert meta["cached"] is False
    # Exact +0.5/yr -> +5.0/decade
    assert meta["minVal"] == pytest.approx(5.0, abs=0.05)

    # Repeat query should hit per-session LRU result cache instantaneously
    st_2, hdrs_2, _ = _post(
        server_ctx["port"],
        server_ctx["token"],
        "/api/nc/temporal_field",
        {"sessionId": sid, "variable": "sst", "mode": "trend"},
    )
    assert st_2 == 200
    meta_2 = json.loads(hdrs_2["X-Meta"])
    assert meta_2["cached"] is True

    # Anomaly reuses climatology cache on repeat target month
    st_a1, _, _ = _post(
        server_ctx["port"],
        server_ctx["token"],
        "/api/nc/temporal_field",
        {"sessionId": sid, "variable": "sst", "mode": "anomaly", "targetTimeIdx": 0},
    )
    assert st_a1 == 200
    st_a2, hdrs_a2, _ = _post(
        server_ctx["port"],
        server_ctx["token"],
        "/api/nc/temporal_field",
        {"sessionId": sid, "variable": "sst", "mode": "anomaly", "targetTimeIdx": 0},
    )
    assert st_a2 == 200
    assert json.loads(hdrs_a2["X-Meta"])["cached"] is True
