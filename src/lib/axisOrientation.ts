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
