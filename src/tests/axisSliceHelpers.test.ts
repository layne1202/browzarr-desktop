import { describe, expect, it } from "vitest";
import {
  buildCompanionSliceRequest,
  resolveRegionSliceIndices,
  zIndexToDisplayFrac,
} from "@/lib/axisOrientation";

describe("resolveRegionSliceIndices", () => {
  it("maps 3D (depth, lat, lon) zIdx=0 to depthIdx instead of timeIdx", () => {
    const out = resolveRegionSliceIndices({
      dimNames: ["depth", "lat", "lon"],
      dimUnits: ["m", "degrees_north", "degrees_east"],
      zIdx: 0,
      dataShape: [102, 180, 360],
      animProg: 0.5,
    });
    expect(out.depthIdx).toBe(51);
    expect(out.timeIdx).toBe(0);
  });

  it("maps 3D (time, lat, lon) zIdx=0 to timeIdx", () => {
    const out = resolveRegionSliceIndices({
      dimNames: ["time", "lat", "lon"],
      dimUnits: ["months since 1900-01-01", "degrees_north", "degrees_east"],
      zIdx: 0,
      dataShape: [12, 180, 360],
      animProg: 1,
    });
    expect(out.timeIdx).toBe(11);
    expect(out.depthIdx).toBe(0);
  });

  it("preserves collapsed 4D time step from ndSlices while scrubbing depth", () => {
    const out = resolveRegionSliceIndices({
      dimNames: ["time", "depth", "lat", "lon"],
      dimUnits: ["days since 1950-01-01", "m", "degrees_north", "degrees_east"],
      zIdx: 1,
      dataShape: [42, 173, 360],
      animProg: 0.25,
      ndSlices: { 0: [7, 8] },
      fullShape: [12, 42, 173, 360],
    });
    expect(out.timeIdx).toBe(7);
    expect(out.depthIdx).toBe(10);
  });
});

describe("buildCompanionSliceRequest", () => {
  it("handles 3D [depth, lat, lon] meridional slice", () => {
    const req = buildCompanionSliceRequest({
      axis: "x",
      targetShape: [30, 180, 360],
      activeShape: [30, 180, 360],
      sliceIndex: 90,
      dimNames: ["depth", "lat", "lon"],
    });
    expect(req).toEqual({
      starts: [0, 0, 90],
      counts: [30, 180, 1],
      rows: 30,
      cols: 180,
    });
  });

  it("handles 4D [time, depth, lat, lon] zonal slice using active ndSlices time step", () => {
    const req = buildCompanionSliceRequest({
      axis: "y",
      targetShape: [12, 42, 173, 360],
      activeShape: [42, 173, 360],
      sliceIndex: 55,
      dimNames: ["time", "depth", "lat", "lon"],
      ndSlices: { 0: [5, 6] },
    });
    expect(req).toEqual({
      starts: [5, 0, 55, 0],
      counts: [1, 42, 1, 360],
      rows: 42,
      cols: 360,
    });
  });

  it("rejects mismatched spatial shape cleanly", () => {
    const req = buildCompanionSliceRequest({
      axis: "x",
      targetShape: [20, 90, 180],
      activeShape: [42, 173, 360],
      sliceIndex: 10,
      dimNames: ["depth", "lat", "lon"],
    });
    expect(req).toBeNull();
  });
});

describe("zIndexToDisplayFrac", () => {
  const depths = [0, 10, 50, 200, 1000, 5000];

  it("matches linear physical depth fraction", () => {
    expect(zIndexToDisplayFrac(0, depths, "linear", 0, 5000, 0, Math.log10(5000))).toBeCloseTo(0, 6);
    expect(zIndexToDisplayFrac(4, depths, "linear", 0, 5000, 0, Math.log10(5000))).toBeCloseTo(0.2, 6);
    expect(zIndexToDisplayFrac(5, depths, "linear", 0, 5000, 0, Math.log10(5000))).toBeCloseTo(1, 6);
  });

  it("clamps safely in log mode using pow(10, zLogMin) instead of raw zLogMin", () => {
    const zLogMin = Math.log10(1); // 0
    const zLogMax = Math.log10(5000);
    const f0 = zIndexToDisplayFrac(0, depths, "log", 0, 5000, zLogMin, zLogMax);
    const f1 = zIndexToDisplayFrac(1, depths, "log", 0, 5000, zLogMin, zLogMax);
    expect(Number.isFinite(f0)).toBe(true);
    expect(f0).toBeCloseTo(0, 6);
    expect(f1).toBeCloseTo(Math.log10(10) / zLogMax, 5);
  });
});
