/**
 * Semantic colormap recommendations for oceanography & atmospheric variables,
 * plus colorblind-safe (CVD-safe) classification.
 */

export interface ColormapAdvice {
  colormap: string;
  reasonZh: string;
  reasonEn: string;
  suggestLog?: boolean;
  suggestDiverging?: boolean;
  suggestUnitConvId?: string;
}

/** Curated set of perceptually uniform or colorblind-safe colormaps */
export const CVD_SAFE_COLORMAPS = new Set([
  "viridis", "plasma", "inferno", "magma", "cividis", "turbo",
  "thermal", "haline", "solar", "ice", "gray", "oxy", "deep", "dense", "algae", "matter", "amp", "tempo", "speed", "turbid",
  "balance", "delta", "curl", "tarn",
  "rdbu", "rdylbu", "puor", "brbg", "piyg", "prgn", "coolwarm", "bwr",
  "blues", "greens", "oranges", "purples", "greys", "ylgnbu", "gnbu", "pubu", "ylorrd", "ylorbr",
]);

export function isCvdSafeColormap(name?: string): boolean {
  if (!name) return false;
  return CVD_SAFE_COLORMAPS.has(name.trim().toLowerCase());
}

export function adviseColormap(varName?: string, units?: string, longName?: string): ColormapAdvice | null {
  const txt = `${varName ?? ""} ${longName ?? ""}`.toLowerCase();
  const u = (units ?? "").toLowerCase();

  // Anomalies, biases, differences, trends -> diverging balance
  if (/(anom|bias|diff|err|error|residual|trend|slope|delta|flux|omega|vvel|\bw\b|curl|vort)/i.test(txt)) {
    return {
      colormap: "balance",
      reasonZh: "检测到距平/差值/趋势或双向物理量，推荐使用发散色标 balance（零值居中）",
      reasonEn: "Anomaly/diff/flux detected — diverging 'balance' colormap centers zero cleanly.",
      suggestDiverging: true,
    };
  }
  // Chlorophyll / phytoplankton -> algae + log
  if (/(chl|chlor|phyto|poc|biomass|cdom)/i.test(txt)) {
    return {
      colormap: "algae",
      reasonZh: "检测到叶绿素/浮游生物量，推荐 algae 色标并启用对数拉伸",
      reasonEn: "Chlorophyll/biomass detected — 'algae' with log scaling is standard.",
      suggestLog: true,
    };
  }
  // Dissolved oxygen
  if (/(^|[^a-z])(oxy|o2|do|o_an|dissolved.?oxygen|aou)([^a-z]|$)/i.test(txt)) {
    return {
      colormap: "oxy",
      reasonZh: "检测到溶解氧变量，推荐海洋学专属色标 oxy（高亮低氧区 OMZ）",
      reasonEn: "Dissolved oxygen detected — 'oxy' highlights oxygen minimum zones.",
    };
  }
  // Salinity
  if (/(sal|so|sss|psal|salt)/i.test(txt)) {
    return {
      colormap: "haline",
      reasonZh: "检测到盐度变量，推荐海洋学感知均匀色标 haline",
      reasonEn: "Salinity detected — perceptually uniform 'haline' is recommended.",
    };
  }
  // Temperature / SST
  if (/(temp|sst|thetao|tos|air.?t|t2m|\bt\b)/i.test(txt)) {
    const isKelvin = u === "k" || u.includes("kelvin");
    return {
      colormap: "thermal",
      reasonZh: isKelvin
        ? "检测到温度（单位 K），推荐 thermal 色标并建议换算为 °C"
        : "检测到温度变量，推荐海洋学感知均匀色标 thermal",
      reasonEn: isKelvin
        ? "Temperature in Kelvin — 'thermal' colormap + K→°C display conversion recommended."
        : "Temperature detected — perceptually uniform 'thermal' is recommended.",
      suggestUnitConvId: isKelvin ? "K_to_C" : undefined,
    };
  }
  // Bathymetry / depth / topography
  if (/(bathy|topo|elev|bottom_depth|z_b)/i.test(txt)) {
    return {
      colormap: "deep",
      reasonZh: "检测到水深/地形变量，推荐 deep 色标",
      reasonEn: "Bathymetry/depth detected — 'deep' colormap recommended.",
    };
  }
  // Current / wind speed
  if (/(speed|wspd|vel_mag|mag|ke\b|eke)/i.test(txt)) {
    return {
      colormap: "speed",
      reasonZh: "检测到流速/风速幅值，推荐 speed 色标",
      reasonEn: "Speed/magnitude detected — 'speed' colormap recommended.",
    };
  }
  // Sea ice
  if (/(sic|ice|siconc|sit)/i.test(txt)) {
    return {
      colormap: "ice",
      reasonZh: "检测到海冰变量，推荐 ice 色标",
      reasonEn: "Sea ice detected — 'ice' colormap recommended.",
    };
  }
  // Density / sigma
  if (/(rho|dens|sigma|pdens)/i.test(txt)) {
    return {
      colormap: "dense",
      reasonZh: "检测到海水密度/位密，推荐 dense 色标",
      reasonEn: "Seawater density detected — 'dense' colormap recommended.",
    };
  }
  // CO2 / pCO2 / fCO2 / pH / carbon
  if (/(fco2|pco2|dic|talk|alk|co2|carbon)/i.test(txt)) {
    return {
      colormap: "Spectral",
      reasonZh: "检测到碳循环/fCO₂ 变量，推荐 Spectral 色标突出高低值带",
      reasonEn: "Carbon/fCO₂ variable detected — 'Spectral' highlights zonal gradients.",
    };
  }
  // Precipitation
  if (/(precip|rain|pr\b|tp\b)/i.test(txt)) {
    return {
      colormap: "tempo",
      reasonZh: "检测到降水变量，推荐 tempo 色标",
      reasonEn: "Precipitation detected — 'tempo' colormap recommended.",
    };
  }
  // Pressure / SSH / SLA
  if (/(sla|ssh|zos|adt|msl|slp|pres)/i.test(txt)) {
    return {
      colormap: "balance",
      reasonZh: "检测到海表高度/气压异常，推荐使用零值居中的 balance 色标",
      reasonEn: "Sea level/pressure detected — diverging 'balance' colormap recommended.",
      suggestDiverging: true,
    };
  }
  return null;
}
