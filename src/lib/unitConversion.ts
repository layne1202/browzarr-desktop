/**
 * Display-layer physical unit conversion (never mutates underlying NetCDF files).
 * Supports common oceanography & atmospheric conversions plus custom linear `a*x + b`.
 */

export interface UnitConversion {
  id: string;
  label: string;
  labelZh: string;
  fromHint: string;
  targetUnit: string;
  scale: number;
  offset: number;
  /** Optional reference seawater density (kg/m^3) for molar/mass conversions */
  densityRef?: number;
}

export const IDENTITY_CONVERSION: UnitConversion = {
  id: "none",
  label: "Original",
  labelZh: "原始单位",
  fromHint: "",
  targetUnit: "",
  scale: 1,
  offset: 0,
};

export const UNIT_PRESETS: UnitConversion[] = [
  { id: "K_to_C", label: "K → °C", labelZh: "K → °C（开尔文转摄氏度）", fromHint: "k|kelvin", targetUnit: "°C", scale: 1, offset: -273.15 },
  { id: "C_to_K", label: "°C → K", labelZh: "°C → K（摄氏度转开尔文）", fromHint: "c|degc|celsius|°c", targetUnit: "K", scale: 1, offset: 273.15 },
  { id: "C_to_F", label: "°C → °F", labelZh: "°C → °F", fromHint: "c|degc|celsius|°c", targetUnit: "°F", scale: 1.8, offset: 32 },
  { id: "Pa_to_hPa", label: "Pa → hPa", labelZh: "Pa → hPa（百帕）", fromHint: "pa", targetUnit: "hPa", scale: 0.01, offset: 0 },
  { id: "hPa_to_Pa", label: "hPa → Pa", labelZh: "hPa → Pa", fromHint: "hpa|mbar", targetUnit: "Pa", scale: 100, offset: 0 },
  { id: "Pa_to_dbar", label: "Pa → dbar", labelZh: "Pa → dbar（分巴）", fromHint: "pa", targetUnit: "dbar", scale: 1e-4, offset: 0 },
  { id: "ms_to_cms", label: "m/s → cm/s", labelZh: "m/s → cm/s（流速）", fromHint: "m/s|m s-1|m s^-1|ms-1", targetUnit: "cm s⁻¹", scale: 100, offset: 0 },
  { id: "cms_to_ms", label: "cm/s → m/s", labelZh: "cm/s → m/s", fromHint: "cm/s|cm s-1|cm s^-1", targetUnit: "m s⁻¹", scale: 0.01, offset: 0 },
  { id: "ms_to_kmh", label: "m/s → km/h", labelZh: "m/s → km/h（风速）", fromHint: "m/s|m s-1|m s^-1", targetUnit: "km h⁻¹", scale: 3.6, offset: 0 },
  { id: "molm3_to_umolkg", label: "mol/m³ → µmol/kg", labelZh: "mol/m³ → µmol/kg（按海水密度）", fromHint: "mol|mmol", targetUnit: "µmol kg⁻¹", scale: 1e6 / 1025, offset: 0, densityRef: 1025 },
  { id: "mmolm3_to_umolkg", label: "mmol/m³ → µmol/kg", labelZh: "mmol/m³ → µmol/kg（按海水密度）", fromHint: "mmol", targetUnit: "µmol kg⁻¹", scale: 1000 / 1025, offset: 0, densityRef: 1025 },
  { id: "umolkg_to_mll", label: "µmol/kg → mL/L (O₂)", labelZh: "µmol/kg → mL/L（溶解氧）", fromHint: "umol|µmol|oxy|do", targetUnit: "mL L⁻¹", scale: 0.022391 * 1.025, offset: 0, densityRef: 1025 },
  { id: "kgm2s_to_mmday", label: "kg m⁻² s⁻¹ → mm/day", labelZh: "kg m⁻² s⁻¹ → mm/day（降水/蒸发）", fromHint: "kg m-2 s-1|kg/m2/s|kg m^-2 s^-1", targetUnit: "mm day⁻¹", scale: 86400, offset: 0 },
  { id: "m_to_cm", label: "m → cm", labelZh: "m → cm（海表面高度）", fromHint: "m|meter|metre", targetUnit: "cm", scale: 100, offset: 0 },
  { id: "m_to_mm", label: "m → mm", labelZh: "m → mm", fromHint: "m|meter|metre", targetUnit: "mm", scale: 1000, offset: 0 },
  { id: "psu_to_gkg", label: "PSU → g/kg (approx)", labelZh: "PSU → g/kg（绝对盐度近似）", fromHint: "psu|1|pss", targetUnit: "g kg⁻¹", scale: 35.16504 / 35.0, offset: 0 },
];

export function isActiveConversion(conv?: UnitConversion | null): boolean {
  if (!conv || conv.id === "none") return false;
  return conv.scale !== 1 || conv.offset !== 0 || Boolean(conv.targetUnit);
}

export function applyUnitConversion(value: number, conv?: UnitConversion | null): number {
  if (!Number.isFinite(value)) return value;
  if (!conv || conv.id === "none") return value;
  return value * conv.scale + conv.offset;
}

export function formatConvertedUnit(originalUnit: string | undefined, conv?: UnitConversion | null): string {
  if (conv && conv.id !== "none" && conv.targetUnit) return conv.targetUnit;
  return originalUnit ?? "";
}

export function withSeawaterDensity(conv: UnitConversion, density: number): UnitConversion {
  if (!conv.densityRef || !Number.isFinite(density) || density <= 900 || density >= 1200) return conv;
  const ratio = conv.densityRef / density;
  return { ...conv, scale: conv.scale * ratio, densityRef: density };
}

export function suggestConversionsForUnit(rawUnit?: string, varName?: string): UnitConversion[] {
  const u = (rawUnit ?? "").toLowerCase().replace(/\s+/g, " ").trim();
  const vn = (varName ?? "").toLowerCase().trim();
  const out: UnitConversion[] = [];
  const add = (id: string) => {
    const p = UNIT_PRESETS.find((x) => x.id === id);
    if (p && !out.includes(p)) out.push(p);
  };

  if (u === "k" || u.includes("kelvin") || u === "degk" || (vn.includes("temp") && u === "k")) add("K_to_C");
  if (u.includes("degc") || u.includes("celsius") || u === "°c" || u === "c" || u.includes("degree_c")) {
    add("C_to_K");
    add("C_to_F");
  }
  if (u === "pa" || u === "pascals") { add("Pa_to_hPa"); add("Pa_to_dbar"); }
  if (u.includes("hpa") || u.includes("mbar") || u.includes("millibar")) add("hPa_to_Pa");
  if (u.includes("m/s") || u.includes("m s-1") || u.includes("m s^-1") || u === "ms-1") {
    add("ms_to_cms");
    add("ms_to_kmh");
  }
  if (u.includes("cm/s") || u.includes("cm s-1") || u.includes("cm s^-1")) add("cms_to_ms");
  if (u.includes("mmol") && (u.includes("m-3") || u.includes("m^-3") || u.includes("/m3"))) add("mmolm3_to_umolkg");
  else if (u.includes("mol") && (u.includes("m-3") || u.includes("m^-3") || u.includes("/m3"))) add("molm3_to_umolkg");
  if ((u.includes("umol") || u.includes("µmol") || u.includes("micromol")) && (vn.includes("oxy") || vn.includes("o2") || vn === "do" || vn === "o_an")) {
    add("umolkg_to_mll");
  }
  if (u.includes("kg") && u.includes("s-1") && (u.includes("m-2") || u.includes("m^-2"))) add("kgm2s_to_mmday");
  if (u === "m" || u === "meter" || u === "metre" || u === "meters") { add("m_to_cm"); add("m_to_mm"); }
  if (u.includes("psu") || u.includes("pss") || vn.includes("sal")) add("psu_to_gkg");
  return out;
}

export function createCustomConversion(scale: number, offset: number, targetUnit: string): UnitConversion {
  return {
    id: "custom",
    label: `×${scale}${offset >= 0 ? "+" : ""}${offset}`,
    labelZh: `自定义 (×${scale}${offset >= 0 ? "+" : ""}${offset})`,
    fromHint: "",
    targetUnit: targetUnit.trim(),
    scale: Number.isFinite(scale) ? scale : 1,
    offset: Number.isFinite(offset) ? offset : 0,
  };
}
