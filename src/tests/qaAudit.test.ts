import { describe, expect, it } from "vitest";
import { computeSphereFocus, lonLatToSphereDir } from "@/data/geo/projectionPresets";
import { decodeCFTime } from "@/lib/oceanAnalytics";
import { parseTimeUnit } from "@/lib/helpers";
import { OCEAN_BASINS, applyBasinMaskToArray, getBasinMaskTexture } from "@/lib/oceanBasins";
import { detectVolumeAxisLayout } from "@/lib/axisOrientation";
import { analyzeSparseCoverage, computeSparseComposite, findAdjacentValidSlice } from "@/lib/sparseComposite";

describe("Smart Regional Sphere Focus (computeSphereFocus)", () => {
  const fullDist = 3.67;

  it("keeps global 160E default for full-globe datasets (e.g. GLOBAL_DO)", () => {
    const f = computeSphereFocus({
      borderCompatible: true,
      lonExtent: [-180, 179.5],
      latExtent: [-77.01, 89.9],
      defaultCentralLon: 160,
      fullGlobeDist: fullDist,
    });
    expect(f.isGlobal).toBe(true);
    expect(f.centerLon).toBe(160);
    expect(f.centerLat).toBe(0);
    expect(f.perspDist).toBe(fullDist);
  });

  it("focuses China Seas smoothly while keeping full globe unclipped", () => {
    const f = computeSphereFocus({
      borderCompatible: true,
      lonExtent: [105, 130],
      latExtent: [5, 42],
      fullGlobeDist: fullDist,
    });
    expect(f.isGlobal).toBe(false);
    expect(f.centerLon).toBeCloseTo(117.5, 1);
    expect(f.centerLat).toBeCloseTo(23.5, 1);
    expect(f.orthoZoomMult).toBe(1);
    expect(f.perspDist).toBe(fullDist);
  });

  it("focuses North Atlantic cleanly in Western Hemisphere without clipping", () => {
    const f = computeSphereFocus({
      borderCompatible: true,
      lonExtent: [-70, -10],
      latExtent: [20, 65],
      fullGlobeDist: fullDist,
    });
    expect(f.isGlobal).toBe(false);
    expect(f.centerLon).toBeCloseTo(-40, 1);
    expect(f.centerLat).toBeCloseTo(42.5, 1);
    expect(f.orthoZoomMult).toBe(1);
    expect(f.perspDist).toBe(fullDist);
  });

  it("handles antimeridian-crossing Tropical Pacific (150E..240E) without jumping to Africa", () => {
    const f = computeSphereFocus({
      borderCompatible: true,
      lonExtent: [150, 240],
      latExtent: [-15, 15],
      fullGlobeDist: fullDist,
    });
    expect(f.isGlobal).toBe(false);
    expect(f.centerLon).toBeCloseTo(-165, 1); // 195°E == 165°W!
    expect(f.centerLat).toBeCloseTo(0, 1);
  });

  it("detects Arctic polar cap and clamps away from gimbal-lock pole", () => {
    const f = computeSphereFocus({
      borderCompatible: true,
      lonExtent: [-180, 179],
      latExtent: [65, 89],
      defaultCentralLon: 160,
      fullGlobeDist: fullDist,
    });
    expect(f.isGlobal).toBe(false);
    expect(f.isPolar).toBe(true);
    expect(f.centerLat).toBeCloseTo(77, 1);
    expect(f.centerLat).toBeLessThanOrEqual(82);
  });

  it("falls back cleanly on non-geographic matrices", () => {
    const f = computeSphereFocus({
      borderCompatible: false,
      lonExtent: [0, 49],
      latExtent: [0, 49],
      defaultCentralLon: 160,
      fullGlobeDist: fullDist,
    });
    expect(f.isGlobal).toBe(true);
    expect(f.centerLon).toBe(160);
    expect(f.perspDist).toBe(fullDist);
  });

  it("produces normalized unit direction vectors from lonLatToSphereDir", () => {
    const [x, y, z] = lonLatToSphereDir(117.5, 23.5);
    expect(Math.hypot(x, y, z)).toBeCloseTo(1.0, 6);
  });
});

describe("CF Time Units (months since / years since)", () => {
  it("decodes WOA23-style 'months since 1965-01-01 00:00:00'", () => {
    const out = decodeCFTime([0, 12, 3894], "months since 1965-01-01 00:00:00");
    expect(out).not.toBeNull();
    expect(out![0].label).toBe("1965-01");
    expect(out![1].label).toBe("1966-01");
    expect(out![2].label).toBe("2289-07");
  });

  it("decodes 'years since 2000-01-01'", () => {
    const out = decodeCFTime([0, 24], "years since 2000-01-01");
    expect(out).not.toBeNull();
    expect(out![0].label).toBe("2000-01");
    expect(out![1].label).toBe("2024-01");
  });

  it("parses month/year scales in parseTimeUnit without returning NaN", () => {
    const [msM] = parseTimeUnit("months since 1965-01-01");
    const [msY] = parseTimeUnit("years since 2000-01-01");
    expect(msM).toBeGreaterThan(25 * 86400 * 1000);
    expect(msY).toBeGreaterThan(360 * 86400 * 1000);
  });

  it("decodes JMA months, MLAWind 'since year', and BOA_Argo '0000-1-1'", () => {
    expect(decodeCFTime([0, 1, 11], "months since 1990-01-15")?.map((d) => d.label)).toEqual([
      "1990-01",
      "1990-02",
      "1990-12",
    ]);
    expect(decodeCFTime([18277], "days since year 1900-01-01")?.[0]?.label).toBe("1950-01");
    expect(decodeCFTime([731961], "days since 0000-1-1")?.[0]?.label).toBe("2004-01");
    expect(parseTimeUnit("days since year 1900-01-01")[1]).toBe(Date.UTC(1900, 0, 1));
  });
});

describe("ocean basin mask & GPU texture", () => {
  it("keeps global basin focus at default 160°W (-160°)", () => {
    const global = OCEAN_BASINS.find((b) => b.id === 0);
    expect(global?.centerLon).toBe(-160);
  });

  it("builds a 360x180 NearestFilter R8 GPU basin mask texture encoding id*32", () => {
    const tex = getBasinMaskTexture();
    expect(tex.image.width).toBe(360);
    expect(tex.image.height).toBe(180);
    expect(tex.flipY).toBe(false);
    const data = tex.image.data as Uint8Array;
    const seen = new Set<number>();
    for (let i = 0; i < data.length; i++) seen.add(Math.round(data[i] / 32));
    for (const id of [0, 1, 2, 3, 4, 5, 6, 7]) expect(seen.has(id)).toBe(true);
  });

  it("masks 2D, 3D, and 4D arrays accurately including 0..360 lon and descending lat", () => {
    const lats = [35, -20];
    const lons = [190, 75]; // 190E (=170W Pacific), 75E (Indian Ocean)
    const shape4d = [2, 2, 2, 2]; // 4 slices x 2x2
    const src = new Float32Array(16).fill(42);
    const npac = applyBasinMaskToArray(src, shape4d, 2, lats, lons);
    for (let s = 0; s < 4; s++) {
      expect(npac[s * 4 + 0]).toBe(42);
      expect(Number.isNaN(npac[s * 4 + 1])).toBe(true);
      expect(Number.isNaN(npac[s * 4 + 2])).toBe(true);
      expect(Number.isNaN(npac[s * 4 + 3])).toBe(true);
    }
    const indian = applyBasinMaskToArray(src, shape4d, 4, lats, lons);
    for (let s = 0; s < 4; s++) {
      expect(Number.isNaN(indian[s * 4 + 0])).toBe(true);
      expect(Number.isNaN(indian[s * 4 + 1])).toBe(true);
      expect(Number.isNaN(indian[s * 4 + 2])).toBe(true);
      expect(indian[s * 4 + 3]).toBe(42);
    }
  });

  it("recognizes SOCAT tmnth time axis and detects non-standard vertical/time names", () => {
    expect(detectVolumeAxisLayout("tmnth", "days since 1970-01-01")).toBe("time");
    expect(detectVolumeAxisLayout("time_centered", "seconds since 1950-01-01")).toBe("time");
    expect(detectVolumeAxisLayout("t_mnth", "")).toBe("time");
  });

  it("analyzes sparse SOCAT-like coverage, skips empty t=0, and computes composite mean", () => {
    // 4 months x 10 x 10 (100 cells/slice): t=0 empty, t=1 has 1 cell, t=2 has 3 cells (peak), t=3 empty
    const arr = new Float32Array(400).fill(NaN);
    arr[100 + 5] = 300;
    arr[200 + 5] = 350;
    arr[200 + 12] = 400;
    arr[200 + 88] = 450;
    const info = analyzeSparseCoverage(arr, [4, 10, 10], true)!;
    expect(info.isSparse).toBe(true);
    expect(info.emptyCount).toBe(2);
    expect(info.firstValidIdx).toBe(1);
    expect(info.peakIdx).toBe(2);
    expect(info.everValidCount).toBe(3);
    expect(findAdjacentValidSlice(info.validCounts, 0, 1)).toBe(1);
    expect(findAdjacentValidSlice(info.validCounts, 2, -1)).toBe(1);
    expect(findAdjacentValidSlice(info.validCounts, 2, 1)).toBeNull();
    const comp = computeSparseComposite(arr, [4, 10, 10]);
    expect(comp.validCount).toBe(3);
    expect(comp.data[5]).toBeCloseTo(325, 3);
    expect(comp.data[12]).toBeCloseTo(400, 3);
    expect(Number.isNaN(comp.data[0])).toBe(true);
  });
});
