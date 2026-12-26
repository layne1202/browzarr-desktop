/**
 * Scientific map projection presets verified to work with Browzarr's bundled proj4.
 * All global projections default to central meridian 160°W (-160°, Pacific-centered).
 */

export const DEFAULT_CENTRAL_LON = -160;
export const DEFAULT_NATIVE_CRS = "+proj=longlat +datum=WGS84 +no_defs";

export type ProjectionCategory = "global" | "polar";

export interface ProjectionPreset {
  id: string;
  nameZh: string;
  nameEn: string;
  descZh: string;
  descEn: string;
  category: ProjectionCategory;
  /** Whether the projection rotates cleanly around +lon_0 */
  supportsCentralLon: boolean;
  /** Whether the projection is defined across the entire globe or a polar cap */
  polarHemisphere?: "north" | "south";
  /** Optional latitude clamp for computing safe bounding box (e.g. Mercator ±85°) */
  latClamp?: [number, number];
  /** Build a proj4 string centered at centralLon (degrees, -180..180) */
  buildProj: (centralLon: number) => string;
}

export const QUICK_CENTRAL_LONS: { lon: number; labelZh: string; labelEn: string }[] = [
  { lon: -160, labelZh: "160°W", labelEn: "160°W" },
  { lon: 180, labelZh: "180°", labelEn: "180°" },
  { lon: 130, labelZh: "130°E", labelEn: "130°E" },
  { lon: 160, labelZh: "160°E", labelEn: "160°E" },
  { lon: 0, labelZh: "0°", labelEn: "0°" },
];

/**
 * Returns fractional texture UV shift in [0, 1) so that a global lon grid
 * with native center `nativeCenterDeg` (0 for [-180,180], 180 for [0,360])
 * displays `centralLon` at the horizontal center (u = 0.5).
 * Sampling uses `u_tex = fract(u_screen + shift)`.
 * Returns 0 when the dataset does not span ~360°.
 */
export function computeVolumeLonShift(params: {
  lonMinDeg: number;
  lonMaxDeg: number;
  is360Deg: boolean;
  centralLon: number;
}): number {
  const { lonMinDeg, lonMaxDeg, is360Deg, centralLon } = params;
  if (!Number.isFinite(lonMinDeg) || !Number.isFinite(lonMaxDeg) || !Number.isFinite(centralLon)) {
    return 0;
  }
  const span = Math.abs(lonMaxDeg - lonMinDeg);
  if (!is360Deg && span < 350) return 0;
  const nativeCenterDeg = (lonMinDeg + lonMaxDeg) * 0.5;
  const raw = (centralLon - nativeCenterDeg) / 360;
  return ((raw % 1) + 1) % 1;
}

/**
 * Maps a screen-space column index [0..nx-1] (shifted by `lonShift`) back to its
 * raw storage column index [0..nx-1] matching GPU `fract(u + lonShift)`.
 */
export function shiftedColToRawCol(col: number, nx: number, lonShift: number): number {
  if (nx <= 1 || !lonShift) return Math.max(0, Math.min(nx - 1, col));
  const shiftCols = Math.round(lonShift * nx);
  return ((col + shiftCols) % nx + nx) % nx;
}

/**
 * Formats a longitude shifted to display screen fraction `frac` in [0, 1]
 * centered at `centralLon`.
 */
export function screenFracToLon(frac: number, centralLon: number): number {
  const raw = centralLon - 180 + frac * 360;
  return (((raw + 180) % 360) + 360) % 360 - 180;
}

export const PROJECTION_PRESETS: ProjectionPreset[] = [
  {
    id: "robin",
    nameZh: "罗宾森",
    nameEn: "Robinson",
    descZh: "附图同款 · IPCC/CMIP 常用折中世界地图",
    descEn: "Matches attached figure · IPCC/CMIP favorite",
    category: "global",
    supportsCentralLon: true,
    buildProj: (lon0) => `+proj=robin +lon_0=${lon0} +datum=WGS84 +units=m +no_defs`,
  },
  {
    id: "eqearth",
    nameZh: "等积地球",
    nameEn: "Equal Earth",
    descZh: "Nature/Science 推荐 · 新一代等面积世界图",
    descEn: "Modern equal-area standard (Nature/Science)",
    category: "global",
    supportsCentralLon: true,
    buildProj: (lon0) => `+proj=eqearth +lon_0=${lon0} +datum=WGS84 +units=m +no_defs`,
  },
  {
    id: "moll",
    nameZh: "摩尔威德",
    nameEn: "Mollweide",
    descZh: "经典椭圆等面积投影 · 全球通量/预算常用",
    descEn: "Classic elliptical equal-area projection",
    category: "global",
    supportsCentralLon: true,
    buildProj: (lon0) => `+proj=moll +lon_0=${lon0} +datum=WGS84 +units=m +no_defs`,
  },
  {
    id: "eqc",
    nameZh: "等距圆柱",
    nameEn: "Plate Carrée",
    descZh: "矩形经纬网（可平移中心经线至 150°W）",
    descEn: "Equirectangular shifted to central meridian",
    category: "global",
    supportsCentralLon: true,
    buildProj: (lon0) => `+proj=eqc +lon_0=${lon0} +datum=WGS84 +units=m +no_defs`,
  },
  {
    id: "merc",
    nameZh: "墨卡托",
    nameEn: "Mercator",
    descZh: "等角圆柱投影（裁剪至 ±85°）",
    descEn: "Conformal cylindrical (clipped to ±85°)",
    category: "global",
    supportsCentralLon: true,
    latClamp: [-85, 85],
    buildProj: (lon0) => `+proj=merc +lon_0=${lon0} +datum=WGS84 +units=m +no_defs`,
  },
  {
    id: "mill",
    nameZh: "米勒圆柱",
    nameEn: "Miller",
    descZh: "抑制高纬放大的折中圆柱投影",
    descEn: "Compromise cylindrical with tamer polar stretch",
    category: "global",
    supportsCentralLon: true,
    buildProj: (lon0) => `+proj=mill +lon_0=${lon0} +datum=WGS84 +units=m +no_defs`,
  },
  {
    id: "sinu",
    nameZh: "正弦等积",
    nameEn: "Sinusoidal",
    descZh: "等面积伪圆柱 · 卫星遥感/MODIS 常用",
    descEn: "Equal-area pseudocylindrical (MODIS)",
    category: "global",
    supportsCentralLon: true,
    buildProj: (lon0) => `+proj=sinu +lon_0=${lon0} +datum=WGS84 +units=m +no_defs`,
  },
  {
    id: "cea",
    nameZh: "圆柱等积",
    nameEn: "Equal-Area Cyl.",
    descZh: "Behrmann 等面积（标准纬线 30°）",
    descEn: "Behrmann cylindrical equal-area (lat_ts=30°)",
    category: "global",
    supportsCentralLon: true,
    buildProj: (lon0) => `+proj=cea +lon_0=${lon0} +lat_ts=30 +datum=WGS84 +units=m +no_defs`,
  },
  {
    id: "vandg",
    nameZh: "范德格林顿",
    nameEn: "Van der Grinten",
    descZh: "圆形全球折中投影",
    descEn: "Circular compromise world projection",
    category: "global",
    supportsCentralLon: true,
    latClamp: [-85, 85],
    buildProj: (lon0) => `+proj=vandg +lon_0=${lon0} +datum=WGS84 +units=m +no_defs`,
  },
  {
    id: "laea_np",
    nameZh: "北极 LAEA",
    nameEn: "Arctic LAEA",
    descZh: "兰伯特方位等面积 · 北冰洋/北半球",
    descEn: "Lambert azimuthal equal-area (North Pole)",
    category: "polar",
    supportsCentralLon: true,
    polarHemisphere: "north",
    buildProj: (lon0) => `+proj=laea +lat_0=90 +lon_0=${lon0} +datum=WGS84 +units=m +no_defs`,
  },
  {
    id: "laea_sp",
    nameZh: "南极 LAEA",
    nameEn: "Antarctic LAEA",
    descZh: "兰伯特方位等面积 · 南大洋/南极",
    descEn: "Lambert azimuthal equal-area (South Pole)",
    category: "polar",
    supportsCentralLon: true,
    polarHemisphere: "south",
    buildProj: (lon0) => `+proj=laea +lat_0=-90 +lon_0=${lon0} +datum=WGS84 +units=m +no_defs`,
  },
  {
    id: "stere_np",
    nameZh: "北极立体",
    nameEn: "Arctic Stereogr.",
    descZh: "极地等角立体 · EPSG:3413 海冰同系",
    descEn: "Polar stereographic (EPSG:3413 style)",
    category: "polar",
    supportsCentralLon: true,
    polarHemisphere: "north",
    buildProj: (lon0) => `+proj=stere +lat_0=90 +lat_ts=70 +lon_0=${lon0} +datum=WGS84 +units=m +no_defs`,
  },
  {
    id: "stere_sp",
    nameZh: "南极立体",
    nameEn: "Antarctic Stereogr.",
    descZh: "极地等角立体 · EPSG:3031 南极同系",
    descEn: "Polar stereographic (EPSG:3031 style)",
    category: "polar",
    supportsCentralLon: true,
    polarHemisphere: "south",
    buildProj: (lon0) => `+proj=stere +lat_0=-90 +lat_ts=-70 +lon_0=${lon0} +datum=WGS84 +units=m +no_defs`,
  },
];

export function normalizeLon180(lon: number): number {
  if (!Number.isFinite(lon)) return DEFAULT_CENTRAL_LON;
  let v = ((lon + 180) % 360 + 360) % 360 - 180;
  if (v === -180 && lon > 0) v = 180;
  return v;
}

export function formatLonLabel(lon: number): string {
  const n = normalizeLon180(lon);
  if (Math.abs(n) < 0.01) return "0°";
  if (Math.abs(Math.abs(n) - 180) < 0.01) return "180°";
  const str = Number.isInteger(n) ? String(Math.abs(n)) : Math.abs(n).toFixed(1);
  return n > 0 ? `${str}°E` : `${str}°W`;
}

export function parseCentralLon(projStr?: string): number | null {
  if (!projStr) return null;
  const m = projStr.match(/\+lon_0=([+-]?\d+(?:\.\d+)?)/);
  if (!m) return null;
  const val = parseFloat(m[1]);
  return Number.isFinite(val) ? normalizeLon180(val) : null;
}

export function detectPresetId(projStr?: string): string | null {
  if (!projStr) return null;
  const projMatch = projStr.match(/\+proj=([a-z0-9_]+)/i);
  if (!projMatch) return null;
  const p = projMatch[1].toLowerCase();
  if (p === "laea" || p === "stere") {
    const latMatch = projStr.match(/\+lat_0=([+-]?\d+(?:\.\d+)?)/);
    const lat0 = latMatch ? parseFloat(latMatch[1]) : 0;
    if (lat0 > 45) return `${p}_np`;
    if (lat0 < -45) return `${p}_sp`;
    return null;
  }
  return PROJECTION_PRESETS.some((x) => x.id === p) ? p : null;
}

export function lonToSphereDir(lonDeg: number): [number, number, number] {
  // Matches CountryBorders.tsx Spherize([-lon, lat]) & commonHelpers.ts giveMaskUV
  const rad = (-lonDeg * Math.PI) / 180;
  return [Math.cos(rad), 0, Math.sin(rad)];
}

export function lonLatToSphereDir(lonDeg: number, latDeg: number): [number, number, number] {
  const lonRad = (-lonDeg * Math.PI) / 180;
  const latRad = (Math.max(-88.5, Math.min(88.5, latDeg)) * Math.PI) / 180;
  const cosLat = Math.cos(latRad);
  return [cosLat * Math.cos(lonRad), Math.sin(latRad), cosLat * Math.sin(lonRad)];
}

export interface SphereFocusTarget {
  isGlobal: boolean;
  isPolar: boolean;
  centerLon: number;
  centerLat: number;
  /** Great-circle half-angle (radians) enclosing the geographic footprint */
  angularRadiusRad: number;
  /** Recommended unit-sphere camera distance multiplier relative to full-globe distance */
  perspDist: number;
  /** Recommended orthographic zoom multiplier relative to full-globe zoom */
  orthoZoomMult: number;
  /** Starting longitude sweep angle (degrees) for reveal animation */
  revealSweepDeg: number;
  /** Suggested reveal animation duration (ms) */
  revealDurationMs: number;
}

/**
 * Automatically computes optimal 3D Sphere camera focus (center lon/lat, framing distance,
 * and orbital reveal sweep) for ANY dataset — global, regional, antimeridian-crossing
 * (e.g. 150°E..240°E), or polar cap (Arctic/Antarctic) — falling back cleanly to
 * (defaultCentralLon, 0°) on full-globe or non-geographic datasets.
 */
export function computeSphereFocus(params: {
  borderCompatible: boolean;
  lonExtent: [number, number];
  latExtent: [number, number];
  defaultCentralLon?: number;
  fullGlobeDist: number;
  fovDeg?: number;
}): SphereFocusTarget {
  const {
    borderCompatible,
    lonExtent,
    latExtent,
    defaultCentralLon = DEFAULT_CENTRAL_LON,
    fullGlobeDist,
    fovDeg = 50,
  } = params;

  const fallback: SphereFocusTarget = {
    isGlobal: true,
    isPolar: false,
    centerLon: normalizeLon180(defaultCentralLon),
    centerLat: 0,
    angularRadiusRad: Math.PI / 2,
    perspDist: fullGlobeDist,
    orthoZoomMult: 1,
    revealSweepDeg: 165,
    revealDurationMs: 2600,
  };

  if (!borderCompatible) return fallback;
  const lo0 = Number(lonExtent[0]);
  const lo1 = Number(lonExtent[1]);
  const la0 = Number(latExtent[0]);
  const la1 = Number(latExtent[1]);
  if (![lo0, lo1, la0, la1].every(Number.isFinite)) return fallback;

  const latMin = Math.max(-90, Math.min(la0, la1));
  const latMax = Math.min(90, Math.max(la0, la1));
  const latSpan = latMax - latMin;

  // Preserve original unwrapped longitude span so antimeridian-crossing data (e.g. 150..240 -> 165°W)
  // never averages blindly to Africa (15°E).
  const rawLonMin = Math.min(lo0, lo1);
  const rawLonMax = Math.max(lo0, lo1);
  let lonSpan = rawLonMax - rawLonMin;
  let centerLonRaw = (rawLonMin + rawLonMax) * 0.5;
  if (lonSpan > 360) {
    lonSpan = 360;
    centerLonRaw = defaultCentralLon;
  }

  // Full global dataset: honor preferred central meridian (160°E) and full-globe reveal
  if (lonSpan >= 330 && latSpan >= 140) {
    return fallback;
  }

  // Polar cap (full longitude ring but narrow high-latitude band, e.g. Arctic 65..89°N)
  const isFullRing = lonSpan >= 330;
  const rawCenterLat = (latMin + latMax) * 0.5;
  const isPolar = Math.abs(rawCenterLat) >= 62 && (isFullRing || latMax >= 80 || latMin <= -80);

  const centerLon = isFullRing
    ? normalizeLon180(defaultCentralLon)
    : normalizeLon180(centerLonRaw);
  // Clamp slightly off exact ±90° pole to prevent OrbitControls (up = +Y) gimbal lock
  const centerLat = Math.max(-82, Math.min(82, rawCenterLat));

  const cDir = lonLatToSphereDir(centerLon, centerLat);
  let maxAngle = 0;
  const sampleLons = isFullRing
    ? [centerLon, normalizeLon180(centerLon + 90), normalizeLon180(centerLon - 90), normalizeLon180(centerLon + 180)]
    : [rawLonMin, centerLonRaw, rawLonMax];
  const sampleLats = [latMin, rawCenterLat, latMax];
  for (const slon of sampleLons) {
    for (const slat of sampleLats) {
      const pDir = lonLatToSphereDir(slon, slat);
      const dot = Math.max(-1, Math.min(1, cDir[0] * pDir[0] + cDir[1] * pDir[1] + cDir[2] * pDir[2]));
      const ang = Math.acos(dot);
      if (ang > maxAngle) maxAngle = ang;
    }
  }

  // Large basin / hemispheric dataset: keep comfortable globe framing with gentle center shift
  if (maxAngle >= 1.25) {
    return {
      isGlobal: false,
      isPolar,
      centerLon,
      centerLat,
      angularRadiusRad: maxAngle,
      perspDist: fullGlobeDist,
      orthoZoomMult: 1,
      revealSweepDeg: 135,
      revealDurationMs: 2400,
    };
  }

  // Regional dataset: center smoothly on the region while keeping the full globe
  // comfortably framed between Colorbar and bottom playback bar (never clipped).
  // Only zoom in gently for small local bays (< ~28° radius).
  const tanHalfFov = Math.tan((fovDeg * 0.5 * Math.PI) / 180);
  const sinTheta = Math.sin(Math.max(0.08, maxAngle));
  const rawDist = 1.0 + sinTheta / (0.60 * tanHalfFov);
  const perspDist = maxAngle < 0.35
    ? Math.max(fullGlobeDist * 0.72, Math.min(fullGlobeDist, rawDist))
    : fullGlobeDist;
  const orthoZoomMult = maxAngle < 0.35
    ? Math.max(1.0, Math.min(1.45, 0.45 / Math.max(0.22, sinTheta)))
    : 1.0;

  return {
    isGlobal: false,
    isPolar,
    centerLon,
    centerLat,
    angularRadiusRad: maxAngle,
    perspDist,
    orthoZoomMult,
    revealSweepDeg: isPolar ? 70 : 88,
    revealDurationMs: 2200,
  };
}
