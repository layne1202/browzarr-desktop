import { describe, expect, it } from "vitest";
import {
  DEFAULT_CENTRAL_LON,
  computeVolumeLonShift,
  screenFracToLon,
  shiftedColToRawCol,
} from "@/data/geo/projectionPresets";

describe("DEFAULT_CENTRAL_LON", () => {
  it("defaults to 160°W (-160) so the Pacific Ocean stays intact", () => {
    expect(DEFAULT_CENTRAL_LON).toBe(-160);
  });
});

describe("computeVolumeLonShift", () => {
  it("shifts [-180, 180] data to center 160°W (-160) at screen u=0.5", () => {
    const shift = computeVolumeLonShift({
      lonMinDeg: -180,
      lonMaxDeg: 180,
      is360Deg: false,
      centralLon: -160,
    });
    expect(shift).toBeCloseTo(200 / 360, 6);
    // Screen center (u=0.5) should sample raw u = fract(0.5 + shift) = 20/360 -> -160°
    const rawCenterU = ((0.5 + shift) % 1 + 1) % 1;
    const rawLon = -180 + rawCenterU * 360;
    expect(rawLon).toBeCloseTo(-160, 4);
    // Screen left edge (u=0) should sample +20°E
    const leftLon = -180 + shift * 360;
    expect(leftLon).toBeCloseTo(20, 4);
  });

  it("shifts [0, 360] data to center 160°W (200°E) at screen u=0.5", () => {
    const shift = computeVolumeLonShift({
      lonMinDeg: 0,
      lonMaxDeg: 360,
      is360Deg: true,
      centralLon: -160,
    });
    expect(shift).toBeCloseTo(20 / 360, 6);
    const rawCenterU = ((0.5 + shift) % 1 + 1) % 1;
    expect(rawCenterU * 360).toBeCloseTo(200, 4);
  });

  it("returns 0 for regional non-global grids", () => {
    const shift = computeVolumeLonShift({
      lonMinDeg: 105,
      lonMaxDeg: 125,
      is360Deg: false,
      centralLon: -160,
    });
    expect(shift).toBe(0);
  });
});

describe("shiftedColToRawCol & screenFracToLon", () => {
  it("maps center column of 360-col [-180..180] grid at 160°W to raw col 20", () => {
    const shift = 200 / 360;
    expect(shiftedColToRawCol(180, 360, shift)).toBe(20);
    expect(shiftedColToRawCol(0, 360, shift)).toBe(200);
    expect(screenFracToLon(0.5, -160)).toBeCloseTo(-160, 6);
    expect(screenFracToLon(0, -160)).toBeCloseTo(20, 6);
    expect(screenFracToLon(1, -160)).toBeCloseTo(20, 6);
  });
});
