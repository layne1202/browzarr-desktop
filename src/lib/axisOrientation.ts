/**
 * Standard scientific world-axis layout for 3D Volume rendering (matching Z-up triad):
 * - Depth-varying data (Rx(-90°)): X = lon (left→right), Y = lat (front→back), Z = depth (vertical, shallow top → deep bottom)
 * - Time-varying data (unrotated): X = lon (left→right), Y = time (front→back), Z = lat (vertical, south bottom → north top)
 */

const DEPTH_NAME_RE = /^(depth|depth_std|depth_level|std_depth|dep|dep_\w+|lev|level|z|zlev|plev|pres|pressure|altitude|alt|sigma|eta|s_rho)$/i;
const DEPTH_UNIT_RE = /^(m|meters?|metres?|km|dbar|decibar|hpa|pa|mbar)$/i;
const TIME_NAME_RE = /^(time|valid_time|ref_time|date_time|time_counter|time_centered|tmnth|t_mnth|times|juld|t|date|datetime|year|month|day|hour|mon)$/i;

export type VolumeAxisLayout = "depth" | "time";

export function detectVolumeAxisLayout(dimName?: string, dimUnit?: string): VolumeAxisLayout {
  const n = (dimName ?? "").trim();
  const u = (dimUnit ?? "").trim();
  if (DEPTH_NAME_RE.test(n) || DEPTH_UNIT_RE.test(u)) return "depth";
  if (TIME_NAME_RE.test(n) || u.toLowerCase().includes("since")) return "time";
  return "time";
}

/**
 * True when depth array increases from shallow (index 0) to deep (last index),
 * meaning we should flip Z inside volume sampling so shallowest layer sits at +Z (top after Rx(-90°)).
 */
export function shouldFlipDepthZ(
  layout: VolumeAxisLayout,
  zArray?: ArrayLike<number>
): boolean {
  if (layout !== "depth") return false;
  if (!zArray || zArray.length < 2) return true;
  const first = Number(zArray[0]);
  const last = Number(zArray[zArray.length - 1]);
  if (!Number.isFinite(first) || !Number.isFinite(last)) return true;
  return first < last;
}

const LON_NAME_RE = /^(lon|longitude|x|long|nav_lon|xc|xlon)$/i;
const LAT_NAME_RE = /^(lat|latitude|y|nav_lat|yc|ylat)$/i;
const LON_UNIT_RE = /^degrees?[_\s-]*(e|east)$/i;
const LAT_UNIT_RE = /^degrees?[_\s-]*(n|north)$/i;

/**
 * Automatically map non-standard dimension orders like (lon, lat) or (lon, lat, time)
 * to Browzarr's { x, y, z } axisMapping so longitude is always horizontal (X) and
 * latitude is always vertical (Y).
 */
export function detectGeographicAxisMapping(
  dimNames: string[],
  dimUnits?: (string | null | undefined)[]
): { x: number; y: number; z: number } {
  const rank = dimNames.length;
  if (rank < 2) return { x: -1, y: -1, z: -1 };

  let lonIdx = -1;
  let latIdx = -1;

  for (let i = 0; i < rank; i++) {
    const n = (dimNames[i] ?? "").trim();
    const u = (dimUnits?.[i] ?? "").trim();
    if (lonIdx < 0 && (LON_NAME_RE.test(n) || LON_UNIT_RE.test(u))) {
      lonIdx = i;
    } else if (latIdx < 0 && (LAT_NAME_RE.test(n) || LAT_UNIT_RE.test(u))) {
      latIdx = i;
    }
  }

  // Only override when both lon & lat are clearly detected and NOT already in standard last-two [lat, lon] order
  if (lonIdx < 0 || latIdx < 0 || lonIdx === latIdx) {
    return { x: -1, y: -1, z: -1 };
  }
  if (latIdx === rank - 2 && lonIdx === rank - 1) {
    return { x: -1, y: -1, z: -1 };
  }

  const remaining = Array.from({ length: rank }, (_, i) => i).filter(
    (i) => i !== lonIdx && i !== latIdx
  );
  const zIdx = remaining.length > 0 ? remaining[0] : -1;
  return { x: lonIdx, y: latIdx, z: zIdx };
}

export type SeriesKind = "timeseries" | "profile" | "none";

export interface SeriesAxisCapability {
  layout: VolumeAxisLayout;
  seriesKind: SeriesKind;
  zLength: number;
  /** File-level length of any time dimension in variable metadata (null if none declared) */
  timeDimLength: number | null;
  /** True when the variable has a declared time dimension with length <= 1 */
  isSingleTimestep: boolean;
  /** True ONLY when active 3D axis is time AND has >= 2 steps */
  canPlotTimeSeries: boolean;
  /** True ONLY when active 3D axis is depth/vertical AND has >= 2 levels */
  canPlotDepthProfile: boolean;
  /** True when extracting a 1D curve along the active 3rd axis is meaningful */
  canPlotAny1DSeries: boolean;
  /** True when annual mean over time is valid (time axis with >= 2 steps) */
  canComputeAnnualMean: boolean;
  /** True when monthly climatology / anomaly / seasonal means are valid (time axis with >= 12 steps) */
  canComputeClimatology: boolean;
  /** True when linear temporal trend is meaningful (time axis with >= 6 steps) */
  canComputeTrend: boolean;
}

/**
 * Universally inspects the active dataset slice and (optional) NetCDF/Zarr variable metadata
 * to decide whether Time Series, Depth Profile, Climatology, or Trend plotting is scientifically valid.
 *
 * Examples:
 * - GLOBAL_DO (time=1, depth=176, lat=545, lon=720) -> seriesKind='profile', canPlotTimeSeries=false, isSingleTimestep=true
 * - fCO2 (time=516, lat=180, lon=360) -> seriesKind='timeseries', canPlotTimeSeries=true, canComputeTrend=true
 * - Snapshot (time=1, lat=180, lon=360) or 2D (lat=180, lon=360) -> seriesKind='none', canPlotAny1DSeries=false
 * - Short 3-month (time=3, lat=180, lon=360) -> seriesKind='timeseries', canComputeClimatology=false, canComputeTrend=false
 */
export function getSeriesAxisCapability(params: {
  dataShape: ArrayLike<number>;
  isFlat: boolean;
  zDimName?: string;
  zDimUnit?: string;
  /** Optional raw z-axis index inside dataShape (defaults to 0 when rank >= 3) */
  zAxisIdx?: number;
  /** Optional full variable metadata array (`useGlobalStore.getState().zMeta`) */
  zMeta?: any;
  /** Active variable name for matching inside zMeta */
  variable?: string | null;
}): SeriesAxisCapability {
  const { dataShape, isFlat, zDimName, zDimUnit, zAxisIdx = 0, zMeta, variable } = params;
  const rank = dataShape.length;
  const has3D = !isFlat && rank >= 3;
  const zLenRaw = has3D ? Number(dataShape[zAxisIdx >= 0 && zAxisIdx < rank ? zAxisIdx : 0] ?? 0) : 1;
  const zLength = Number.isFinite(zLenRaw) && zLenRaw > 0 ? Math.floor(zLenRaw) : 1;
  const layout = detectVolumeAxisLayout(zDimName, zDimUnit);

  // Inspect full file/variable dimensions to detect a degenerate 4D time dimension (e.g. time = 1)
  let timeDimLength: number | null = null;
  if (Array.isArray(zMeta) && variable) {
    const entry = zMeta.find((m: any) => m?.name === variable);
    if (entry && Array.isArray(entry.dims)) {
      const tDim = entry.dims.find(
        (d: any) =>
          TIME_NAME_RE.test(String(d?.name ?? "").trim()) ||
          String(d?.units ?? "").toLowerCase().includes("since")
      );
      if (tDim && Number.isFinite(Number(tDim.len))) {
        timeDimLength = Number(tDim.len);
      }
    }
  }
  if (timeDimLength === null && layout === "time" && has3D) {
    timeDimLength = zLength;
  }

  const isSingleTimestep = timeDimLength !== null && timeDimLength <= 1;
  const canPlotTimeSeries = has3D && layout === "time" && zLength >= 2;
  const canPlotDepthProfile = has3D && layout === "depth" && zLength >= 2;
  const canPlotAny1DSeries = canPlotTimeSeries || canPlotDepthProfile;
  const seriesKind: SeriesKind = canPlotTimeSeries
    ? "timeseries"
    : canPlotDepthProfile
      ? "profile"
      : "none";

  return {
    layout,
    seriesKind,
    zLength,
    timeDimLength,
    isSingleTimestep,
    canPlotTimeSeries,
    canPlotDepthProfile,
    canPlotAny1DSeries,
    canComputeAnnualMean: canPlotTimeSeries && zLength >= 2,
    canComputeClimatology: canPlotTimeSeries && zLength >= 12,
    canComputeTrend: canPlotTimeSeries && zLength >= 6,
  };
}

/**
 * Resolves true NetCDF `{ depthIdx, timeIdx }` for region statistics / cropping across
 * 2D, 3D (time,lat,lon), 3D (depth,lat,lon), and 4D (time,depth,lat,lon) variables.
 */
export function resolveRegionSliceIndices(params: {
  dimNames: string[];
  dimUnits?: (string | null | undefined)[];
  zIdx: number;
  dataShape: ArrayLike<number>;
  animProg: number;
  axisMapping?: { x?: number; y?: number; z?: number };
  ndSlices?: Record<number, number | [number, number] | null | undefined> | null;
  fullShape?: number[];
}): { depthIdx: number; timeIdx: number } {
  const { dimNames, dimUnits, zIdx, dataShape, animProg, axisMapping, ndSlices, fullShape } = params;
  const rank = fullShape?.length || dimNames.length;
  const zLen = dataShape.length >= 3 ? Number(dataShape[0] ?? 1) : 1;
  const curZ = zLen > 1 ? Math.max(0, Math.min(zLen - 1, Math.round(animProg * (zLen - 1)))) : 0;

  let depthIdx = 0;
  let timeIdx = 0;

  if (dataShape.length >= 3 && zIdx >= 0 && zIdx < dimNames.length) {
    const layout = detectVolumeAxisLayout(dimNames[zIdx], dimUnits?.[zIdx] ?? undefined);
    if (layout === "depth") depthIdx = curZ;
    else timeIdx = curZ;
  }

  // Fill any collapsed 4th+ dimension from ndSlices (e.g. active time step on a 4D (time, depth, lat, lon) cube)
  if (rank >= 4 && ndSlices) {
    const mapped = [axisMapping?.x ?? -1, axisMapping?.y ?? -1, axisMapping?.z ?? -1];
    const active = mapped.map((v) => (Number.isInteger(v) && v >= 0 && v < rank ? v : -1));
    const free = Array.from({ length: rank }, (_, i) => rank - 1 - i).filter((i) => !active.includes(i));
    for (let i = 0; i < active.length; i++) {
      if (active[i] < 0) active[i] = free.shift() ?? -1;
    }
    for (let d = 0; d < rank; d++) {
      if (active.includes(d)) continue;
      const sl = ndSlices[d];
      const val = Array.isArray(sl) ? sl[0] : typeof sl === "number" ? sl : 0;
      const maxLen = fullShape?.[d] ?? Infinity;
      const safe = Number.isFinite(val) ? Math.max(0, Math.min(Math.max(0, maxLen - 1), Math.floor(Number(val)))) : 0;
      const layout = detectVolumeAxisLayout(dimNames[d], dimUnits?.[d] ?? undefined);
      if (layout === "depth" && d !== zIdx) depthIdx = safe;
      else if (layout === "time" && d !== zIdx) timeIdx = safe;
    }
  }

  return { depthIdx, timeIdx };
}

/**
 * Builds an exact NetCDF hyperslab request for companion T/S variables when overlaying σ₀ or MLD
 * onto a vertical cross-section (supports 3D [depth,lat,lon] and 4D [time,depth,lat,lon] shapes).
 */
export function buildCompanionSliceRequest(params: {
  axis: "x" | "y";
  targetShape: number[] | undefined;
  activeShape: ArrayLike<number>;
  sliceIndex: number;
  dimNames: string[];
  dimUnits?: (string | null | undefined)[];
  ndSlices?: Record<number, number | [number, number] | null | undefined> | null;
  axisMapping?: { x?: number; y?: number; z?: number };
}): { starts: number[]; counts: number[]; rows: number; cols: number } | null {
  const { axis, targetShape, activeShape, sliceIndex, dimNames, dimUnits, ndSlices, axisMapping } = params;
  if (!Array.isArray(targetShape) || targetShape.length < 3 || activeShape.length < 3) return null;
  const nz = Number(activeShape[0]);
  const ny = Number(activeShape[1]);
  const nx = Number(activeShape[2]);
  if (!Number.isFinite(nz) || !Number.isFinite(ny) || !Number.isFinite(nx) || nz < 2 || ny < 1 || nx < 1) {
    return null;
  }

  const rank = targetShape.length;
  // Resolve [zDim, yDim, xDim] indices in targetShape
  const mapped = [axisMapping?.z ?? -1, axisMapping?.y ?? -1, axisMapping?.x ?? -1];
  const active = mapped.map((v) => (Number.isInteger(v) && v >= 0 && v < rank ? v : -1));
  const free = Array.from({ length: rank }, (_, i) => rank - 1 - i).filter((i) => !active.includes(i));
  for (let i = 2; i >= 0; i--) {
    if (active[i] < 0) active[i] = free.shift() ?? -1;
  }
  const [dZ, dY, dX] = active;
  if (dZ < 0 || dY < 0 || dX < 0) return null;
  if (targetShape[dZ] !== nz || targetShape[dY] !== ny || targetShape[dX] !== nx) {
    return null;
  }

  const starts = new Array<number>(rank).fill(0);
  const counts = new Array<number>(rank).fill(1);
  // Set collapsed extra dims (e.g. time on 4D [time, depth, lat, lon]) from ndSlices
  for (let d = 0; d < rank; d++) {
    if (d === dZ || d === dY || d === dX) continue;
    const sl = ndSlices?.[d];
    const idx = Array.isArray(sl) ? sl[0] : typeof sl === "number" ? sl : 0;
    starts[d] = Number.isFinite(idx) ? Math.max(0, Math.min(targetShape[d] - 1, Math.floor(Number(idx)))) : 0;
    counts[d] = 1;
    // Keep non-collapsed check clean
    void dimNames[d];
    void dimUnits?.[d];
  }

  counts[dZ] = nz;
  counts[dY] = ny;
  counts[dX] = nx;

  if (axis === "x") {
    starts[dX] = Math.max(0, Math.min(nx - 1, Math.round(sliceIndex)));
    counts[dX] = 1;
  } else {
    starts[dY] = Math.max(0, Math.min(ny - 1, Math.round(sliceIndex)));
    counts[dY] = 1;
  }

  return {
    starts,
    counts,
    rows: nz,
    cols: axis === "x" ? ny : nx,
  };
}

/**
 * Exact inverse of vertical depth-fraction mapping: converts a floating row index inside `zArr`
 * to a normalized display fraction in [0, 1] matching index / linear / log depth modes.
 */
export function zIndexToDisplayFrac(
  rowIdx: number,
  zArr: ArrayLike<number>,
  mode: "index" | "linear" | "log",
  zMin: number,
  zMax: number,
  zLogMin: number,
  zLogMax: number
): number {
  const n = zArr.length;
  if (n <= 1) return 0;
  const clamped = Math.max(0, Math.min(n - 1, rowIdx));
  if (mode === "index") return clamped / (n - 1);
  const lo = Math.floor(clamped);
  const hi = Math.min(n - 1, lo + 1);
  const t = clamped - lo;
  const zVal = Number(zArr[lo]) + (Number(zArr[hi]) - Number(zArr[lo])) * t;
  if (!Number.isFinite(zVal)) return clamped / (n - 1);
  if (mode === "log") {
    const floorVal = Math.pow(10, zLogMin);
    const lv = Math.log10(Math.max(zVal, floorVal));
    const span = zLogMax - zLogMin;
    return span > 0 ? Math.max(0, Math.min(1, (lv - zLogMin) / span)) : 0;
  }
  const span = zMax - zMin;
  return span > 0 ? Math.max(0, Math.min(1, (zVal - zMin) / span)) : 0;
}
