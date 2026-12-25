/**
 * Scientific map projection presets verified to work with Browzarr's bundled proj4.
 * All global projections default to central meridian -150° (150°W, Pacific-centered).
 */

export const DEFAULT_CENTRAL_LON = -150;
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
  { lon: -150, labelZh: "150°W", labelEn: "150°W" },
  { lon: 180, labelZh: "180°", labelEn: "180°" },
  { lon: 150, labelZh: "150°E", labelEn: "150°E" },
  { lon: 0, labelZh: "0°", labelEn: "0°" },
  { lon: -60, labelZh: "60°W", labelEn: "60°W" },
];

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
