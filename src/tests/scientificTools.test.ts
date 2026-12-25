import { describe, expect, it } from "vitest";
import {
  applyUnitConversion,
  createCustomConversion,
  suggestConversionsForUnit,
  UNIT_PRESETS,
  withSeawaterDensity,
} from "@/lib/unitConversion";
import { adviseColormap, isCvdSafeColormap } from "@/lib/colormapAdvisor";
import {
  computeProfileDerivedMetrics,
  seawaterDensityEOS80,
  sigmaTheta,
} from "@/lib/seawater";
import { generatePythonPlotScript } from "@/lib/pythonScriptExport";
import {
  parseWorkspaceProject,
  serializeWorkspaceProject,
} from "@/lib/workspaceProject";
import { decodeCFTime } from "@/lib/oceanAnalytics";

describe("unitConversion", () => {
  it("converts Kelvin to Celsius accurately", () => {
    const k2c = UNIT_PRESETS.find((u) => u.id === "K_to_C")!;
    expect(applyUnitConversion(273.15, k2c)).toBeCloseTo(0, 5);
    expect(applyUnitConversion(300.15, k2c)).toBeCloseTo(27, 5);
  });

  it("suggests K->C for kelvin temperature units", () => {
    const list = suggestConversionsForUnit("kelvin", "temperature");
    expect(list.some((x) => x.id === "K_to_C")).toBe(true);
  });

  it("adjusts molar->mass conversion when seawater density changes", () => {
    const base = UNIT_PRESETS.find((u) => u.id === "molm3_to_umolkg")!;
    const denser = withSeawaterDensity(base, 1027);
    expect(denser.scale).toBeLessThan(base.scale);
  });

  it("supports custom linear conversion", () => {
    const c = createCustomConversion(2, -10, "foo");
    expect(applyUnitConversion(15, c)).toBe(20);
  });
});

describe("colormapAdvisor", () => {
  it("recommends balance for anomaly/diff variables", () => {
    expect(adviseColormap("sst_anom")?.colormap).toBe("balance");
  });

  it("recommends thermal + K_to_C for Kelvin temperature", () => {
    const adv = adviseColormap("temperature", "kelvin");
    expect(adv?.colormap).toBe("thermal");
    expect(adv?.suggestUnitConvId).toBe("K_to_C");
  });

  it("marks viridis and cmocean palettes as CVD-safe", () => {
    expect(isCvdSafeColormap("viridis")).toBe(true);
    expect(isCvdSafeColormap("thermal")).toBe(true);
    expect(isCvdSafeColormap("rainbow")).toBe(false);
  });
});

describe("seawater EOS-80", () => {
  it("matches UNESCO standard reference rho(35, 5°C, 0) ≈ 1027.675 kg/m³", () => {
    expect(seawaterDensityEOS80(35, 5)).toBeCloseTo(1027.675, 2);
    expect(sigmaTheta(35, 5)).toBeCloseTo(27.675, 2);
  });

  it("computes MLD, thermocline depth, and trapezoidal column integral", () => {
    const depths = [0, 10, 20, 40, 60, 100, 200];
    const temps = [25, 25, 24.9, 24.2, 18.0, 12.0, 8.0];
    const sal = [35, 35, 35, 35.1, 35.2, 35.0, 34.8];
    const m = computeProfileDerivedMetrics(depths, temps, sal, "degC", "temp");
    expect(m.mldByTemp).toBeGreaterThan(20);
    expect(m.mldByTemp).toBeLessThan(40);
    expect(m.mldByDensity).not.toBeNull();
    expect(m.thermoclineDepth).toBeCloseTo(50, 0);
    expect(m.columnIntegral).toBeGreaterThan(1000);
  });
});

describe("CF calendars, Python export & .bzproj", () => {
  it("decodes 360_day and noleap calendars accurately", () => {
    const d360 = decodeCFTime([0, 30, 360], "days since 2000-01-01", "360_day");
    expect(d360?.map((d) => d.label)).toEqual(["2000-01", "2000-02", "2001-01"]);
    const dnl = decodeCFTime([0, 365], "days since 2000-01-01", "noleap");
    expect(dnl?.map((d) => d.label)).toEqual(["2000-01", "2001-01"]);
  });

  it("generates reproducible Python script with unit conversion & bbox", () => {
    const py = generatePythonPlotScript({
      filePath: "E:/Data/test.nc",
      variable: "temperature",
      originalUnit: "kelvin",
      convertedUnit: "°C",
      convScale: 1,
      convOffset: -273.15,
      colormap: "thermal",
      centralLon: -150,
      bbox: [105, 180, 0, 50],
      gridStepDeg: 10,
    });
    expect(py).toContain("import cmocean");
    expect(py).toContain("cmocean.cm.thermal");
    expect(py).toContain("ax.set_extent([105, 180, 0, 50]");
    expect(py).toContain("-273.15");
  });

  it("round-trips .bzproj workspace project JSON cleanly", () => {
    const raw = serializeWorkspaceProject({
      filePaths: ["E:/Data/GLOBAL_DO_20240115_0p5deg_v1.nc"],
      variable: "OXY",
      plotType: "volume",
      centralLon: -150,
      colormapName: "Spectral",
      flipColormap: false,
      valueRange: [0, 1],
      cScale: 1,
      cOffset: 0,
      nanColor: "#d8dce2",
      nanTransparency: 0,
      selectedBasinId: 0,
      temporalMode: "raw",
      depthInterpMode: "pchip",
      showCrossSection: true,
      crossSectionAxis: "y",
      sliceXPos: 0.5,
      sliceYPos: 0.7,
      sliceZPos: 0.5,
      transectPoints: [],
      showIsoSurface: false,
      isoThreshold: 0.5,
    });
    const parsed = parseWorkspaceProject(raw);
    expect(parsed.format).toBe("browzarr-project");
    expect(parsed.variable).toBe("OXY");
    expect(parsed.sliceYPos).toBe(0.7);
  });
});
