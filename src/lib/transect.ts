/**
 * Pure scientific math helpers for:
 * - Great-circle A→B arbitrary ocean/atmosphere transects (SLERP + Haversine)
 * - Bilinear vertical-section sampling across depth/pressure levels
 * - Marching Squares 2D contour line extraction with nice rounded levels
 */

const DEG2RAD = Math.PI / 180;
const RAD2DEG = 180 / Math.PI;
const EARTH_RADIUS_KM = 6371.0088;

export interface GeoPoint {
  lon: number;
  lat: number;
}

export interface TransectSamplePoint extends GeoPoint {
  distKm: number;
}

export function haversineKm(a: GeoPoint, b: GeoPoint): number {
  const lat1 = a.lat * DEG2RAD;
  const lat2 = b.lat * DEG2RAD;
  const dLat = (b.lat - a.lat) * DEG2RAD;
  const dLon = (b.lon - a.lon) * DEG2RAD;
  const h =
    Math.sin(dLat / 2) ** 2 +
    Math.cos(lat1) * Math.cos(lat2) * Math.sin(dLon / 2) ** 2;
  return 2 * EARTH_RADIUS_KM * Math.asin(Math.min(1, Math.sqrt(h)));
}

function toCartesian(p: GeoPoint): [number, number, number] {
  const lat = p.lat * DEG2RAD;
  const lon = p.lon * DEG2RAD;
  const cosLat = Math.cos(lat);
  return [cosLat * Math.cos(lon), cosLat * Math.sin(lon), Math.sin(lat)];
}

/** Generate N evenly spaced great-circle points between A and B. */
export function buildGreatCirclePath(
  a: GeoPoint,
  b: GeoPoint,
  steps = 120
): TransectSamplePoint[] {
  const n = Math.max(2, Math.round(steps));
  const totalDist = haversineKm(a, b);
  const v1 = toCartesian(a);
  const v2 = toCartesian(b);
  const dot = Math.max(-1, Math.min(1, v1[0] * v2[0] + v1[1] * v2[1] + v1[2] * v2[2]));
  const omega = Math.acos(dot);
  const sinOmega = Math.sin(omega);

  const out: TransectSamplePoint[] = new Array(n);
  for (let i = 0; i < n; i++) {
    const t = i / (n - 1);
    let x: number, y: number, z: number;
    if (sinOmega < 1e-6) {
      x = v1[0] * (1 - t) + v2[0] * t;
      y = v1[1] * (1 - t) + v2[1] * t;
      z = v1[2] * (1 - t) + v2[2] * t;
    } else {
      const k1 = Math.sin((1 - t) * omega) / sinOmega;
      const k2 = Math.sin(t * omega) / sinOmega;
      x = v1[0] * k1 + v2[0] * k2;
      y = v1[1] * k1 + v2[1] * k2;
      z = v1[2] * k1 + v2[2] * k2;
    }
    const norm = Math.hypot(x, y, z) || 1;
    const lat = Math.asin(Math.max(-1, Math.min(1, z / norm))) * RAD2DEG;
    const lon = Math.atan2(y / norm, x / norm) * RAD2DEG;
    out[i] = { lon, lat, distKm: totalDist * t };
  }
  return out;
}

function fractionalCoordIndex(arr: ArrayLike<number>, value: number, wrap360 = false): number | null {
  const n = arr.length;
  if (n === 0) return null;
  if (n === 1) return 0;
  const first = arr[0];
  const last = arr[n - 1];
  const asc = first <= last;
  const loBound = asc ? first : last;
  const hiBound = asc ? last : first;
  const span = hiBound - loBound;
  const dx = span / Math.max(n - 1, 1);

  // Detect antimeridian-wrapping arrays (e.g. [0.5..179.5, -179.5..-0.5]) where binary search fails
  if (wrap360 && n >= 20 && first >= 0 && last < 0) {
    let bestIdx = 0;
    let bestDist = Infinity;
    for (let i = 0; i < n; i++) {
      const d = Math.abs((((value - arr[i] + 540) % 360) + 360) % 360 - 180);
      if (d < bestDist) {
        bestDist = d;
        bestIdx = i;
      }
    }
    return bestIdx;
  }

  let v = value;
  if (wrap360 && span >= 350) {
    const base = loBound - dx * 0.5;
    v = (((v - base) % 360) + 360) % 360 + base;
    if (v < loBound) v = loBound;
    if (v > hiBound) v = hiBound;
  } else if (v < loBound || v > hiBound) {
    return null;
  }

  let lo = 0;
  let hi = n - 1;
  while (hi - lo > 1) {
    const mid = (lo + hi) >> 1;
    const mv = arr[mid];
    if (asc ? mv < v : mv > v) lo = mid;
    else hi = mid;
  }
  const a = arr[lo];
  const b = arr[hi];
  const denom = b - a;
  return Math.abs(denom) < 1e-12 ? lo : lo + (v - a) / denom;
}

function bilinearSample(
  raw: ArrayLike<number>,
  offset: number,
  nx: number,
  ny: number,
  fx: number,
  fy: number,
  scaleFactor: number
): number {
  const x0 = Math.max(0, Math.min(nx - 1, Math.floor(fx)));
  const y0 = Math.max(0, Math.min(ny - 1, Math.floor(fy)));
  const x1 = Math.min(nx - 1, x0 + 1);
  const y1 = Math.min(ny - 1, y0 + 1);
  const tx = Math.max(0, Math.min(1, fx - x0));
  const ty = Math.max(0, Math.min(1, fy - y0));

  const v00 = raw[offset + y0 * nx + x0];
  const v10 = raw[offset + y0 * nx + x1];
  const v01 = raw[offset + y1 * nx + x0];
  const v11 = raw[offset + y1 * nx + x1];

  // Weighted average over finite corners so coastal edges remain sharp
  const corners: [number, number][] = [
    [v00, (1 - tx) * (1 - ty)],
    [v10, tx * (1 - ty)],
    [v01, (1 - tx) * ty],
    [v11, tx * ty],
  ];
  let sum = 0;
  let wSum = 0;
  for (const [val, w] of corners) {
    if (Number.isFinite(val)) {
      sum += val * w;
      wSum += w;
    }
  }
  if (wSum < 0.25) return NaN;
  return (sum / wSum) * scaleFactor;
}

/**
 * Sample a 3D [nz, ny, nx] array along a great-circle path.
 * Returns Float32Array of shape [nz, path.length] in physical units.
 */
export function sampleTransect3D(
  raw: ArrayLike<number>,
  nz: number,
  ny: number,
  nx: number,
  xArray: ArrayLike<number>,
  yArray: ArrayLike<number>,
  path: TransectSamplePoint[],
  scaleFactor = 1,
  is360Deg = false
): Float32Array {
  const cols = path.length;
  const out = new Float32Array(nz * cols);
  out.fill(NaN);
  const planeSize = nx * ny;
  const xSpan = xArray.length > 1 ? Math.abs(xArray[xArray.length - 1] - xArray[0]) : 0;
  const wraps = is360Deg || xSpan >= 350;

  for (let c = 0; c < cols; c++) {
    const fx = fractionalCoordIndex(xArray, path[c].lon, wraps);
    const fy = fractionalCoordIndex(yArray, path[c].lat, false);
    if (fx === null || fy === null) continue;
    for (let z = 0; z < nz; z++) {
      out[z * cols + c] = bilinearSample(raw, z * planeSize, nx, ny, fx, fy, scaleFactor);
    }
  }
  return out;
}

/** Compute clean rounded contour levels between minV and maxV. */
export function niceContourLevels(minV: number, maxV: number, targetCount = 7): number[] {
  return computeSmartContourLevels(minV, maxV, targetCount).levels;
}

export interface SmartContourResult {
  levels: number[];
  step: number;
  suggestedSteps: number[];
}

/** Pick a clean 1-2-2.5-5-10 * 10^k nice interval for a given data span. */
export function computeNiceStep(span: number, targetCount: number): number {
  if (!Number.isFinite(span) || span <= 0) return 0;
  const rawStep = span / Math.max(2, targetCount);
  const mag = Math.pow(10, Math.floor(Math.log10(rawStep)));
  const norm = rawStep / mag;
  const mult = norm <= 1 ? 1 : norm <= 2 ? 2 : norm <= 2.5 ? 2.5 : norm <= 5 ? 5 : 10;
  return Number((mult * mag).toPrecision(6));
}

/** Adaptive contour level generator anchored cleanly at 0 when spanning negative & positive values. */
export function computeSmartContourLevels(
  minV: number,
  maxV: number,
  targetCount = 8,
  customStep?: number
): SmartContourResult {
  const span = maxV - minV;
  if (!Number.isFinite(span) || span <= 0) {
    return { levels: [], step: 0, suggestedSteps: [] };
  }
  const sCoarse = computeNiceStep(span, 5);
  const sMed = computeNiceStep(span, 8);
  const sFine = computeNiceStep(span, 14);
  const suggestedSteps = Array.from(new Set([sFine, sMed, sCoarse].filter((x) => x > 0)));

  const step =
    customStep !== undefined && Number.isFinite(customStep) && customStep > 0
      ? customStep
      : computeNiceStep(span, targetCount);
  if (step <= 0) return { levels: [], step: 0, suggestedSteps };

  // Hard cap at 40 lines so typing a tiny custom step (e.g. 0.001 on 0..400) never freezes canvas
  const maxLines = 40;
  const effectiveStep = span / step > maxLines ? computeNiceStep(span, maxLines) : step;
  const firstIdx = Math.ceil((minV + effectiveStep * 0.02) / effectiveStep);
  const lastIdx = Math.floor((maxV - effectiveStep * 0.02) / effectiveStep);
  const levels: number[] = [];
  for (let k = firstIdx; k <= lastIdx; k++) {
    const val = k * effectiveStep;
    levels.push(Math.abs(val) < effectiveStep * 1e-9 ? 0 : Number(val.toPrecision(7)));
    if (levels.length >= maxLines) break;
  }
  return { levels, step: effectiveStep, suggestedSteps };
}

/** Parse comma/space-separated custom contour level list safely. */
export function parseCustomContourValues(input: string): number[] {
  const tokens = input.split(/[,;\s]+/).map((t) => t.trim()).filter(Boolean);
  const vals: number[] = [];
  for (const tok of tokens) {
    const n = Number(tok);
    if (Number.isFinite(n)) vals.push(n);
  }
  return Array.from(new Set(vals)).sort((a, b) => a - b).slice(0, 40);
}

/** Format contour numeric label with precision matched to the interval step. */
export function formatContourLabel(level: number, step: number): string {
  if (Math.abs(level) < Math.max(1e-12, step * 1e-7)) return "0";
  if (step <= 0) {
    return Number.isInteger(level) ? String(level) : String(Number(level.toPrecision(4)));
  }
  const dec = Math.max(0, Math.min(4, Math.ceil(-Math.log10(step) + 1e-9)));
  const fixed = level.toFixed(dec);
  return dec > 0 ? fixed.replace(/\.?0+$/, "") : fixed;
}

export interface ContourSegment {
  x0: number;
  y0: number;
  x1: number;
  y1: number;
}

export interface ContourLevelLines {
  level: number;
  segments: ContourSegment[];
}

/**
 * Marching Squares isoline extractor on a 2D grid.
 * Output coordinates are normalized to grid cell space: x in [0, cols-1], y in [0, rows-1].
 */
export function computeContours(
  values: ArrayLike<number>,
  rows: number,
  cols: number,
  levels: number[]
): ContourLevelLines[] {
  if (rows < 2 || cols < 2 || levels.length === 0) return [];
  const results: ContourLevelLines[] = [];

  for (const level of levels) {
    const segments: ContourSegment[] = [];
    const interp = (v1: number, v2: number) => {
      const d = v2 - v1;
      return Math.abs(d) < 1e-12 ? 0.5 : Math.max(0, Math.min(1, (level - v1) / d));
    };

    for (let r = 0; r < rows - 1; r++) {
      const rOff = r * cols;
      const r1Off = (r + 1) * cols;
      for (let c = 0; c < cols - 1; c++) {
        const a = values[rOff + c];       // top-left
        const b = values[rOff + c + 1];   // top-right
        const d = values[r1Off + c + 1];  // bottom-right
        const e = values[r1Off + c];      // bottom-left
        if (!Number.isFinite(a) || !Number.isFinite(b) || !Number.isFinite(d) || !Number.isFinite(e)) continue;

        let mask = 0;
        if (a >= level) mask |= 8;
        if (b >= level) mask |= 4;
        if (d >= level) mask |= 2;
        if (e >= level) mask |= 1;
        if (mask === 0 || mask === 15) continue;

        const top = () => ({ x: c + interp(a, b), y: r });
        const right = () => ({ x: c + 1, y: r + interp(b, d) });
        const bottom = () => ({ x: c + interp(e, d), y: r + 1 });
        const left = () => ({ x: c, y: r + interp(a, e) });

        const push = (p0: { x: number; y: number }, p1: { x: number; y: number }) =>
          segments.push({ x0: p0.x, y0: p0.y, x1: p1.x, y1: p1.y });

        switch (mask) {
          case 1: case 14: push(left(), bottom()); break;
          case 2: case 13: push(bottom(), right()); break;
          case 3: case 12: push(left(), right()); break;
          case 4: case 11: push(top(), right()); break;
          case 6: case 9: push(top(), bottom()); break;
          case 7: case 8: push(left(), top()); break;
          case 5:
            push(left(), top());
            push(bottom(), right());
            break;
          case 10:
            push(left(), bottom());
            push(top(), right());
            break;
        }
      }
    }
    if (segments.length > 0) results.push({ level, segments });
  }
  return results;
}

/** Fast quantile computation on finite values (strided sampling for very large arrays). */
export function computePercentiles(
  raw: ArrayLike<number>,
  pLow = 0.02,
  pHigh = 0.98,
  maxSamples = 120000
): [number, number] | null {
  const n = raw.length;
  if (!n) return null;
  const stride = Math.max(1, Math.ceil(n / maxSamples));
  const samples: number[] = [];
  for (let i = 0; i < n; i += stride) {
    const v = raw[i];
    if (Number.isFinite(v)) samples.push(v);
  }
  if (samples.length < 2) return null;
  samples.sort((a, b) => a - b);
  const loIdx = Math.max(0, Math.min(samples.length - 1, Math.floor(pLow * (samples.length - 1))));
  const hiIdx = Math.max(loIdx + 1, Math.min(samples.length - 1, Math.ceil(pHigh * (samples.length - 1))));
  if (samples[hiIdx] <= samples[loIdx]) return null;
  return [samples[loIdx], samples[hiIdx]];
}

/**
 * Monotone harmonic-mean slope (Fritsch-Carlson / Brodlie PCHIP guarantee: zero overshoot).
 * Matches our GPU TSL shader `pchipSlope` identically.
 */
function pchipSlope1D(dPrev: number, dCurr: number): number {
  if (dPrev * dCurr <= 0) return 0;
  const denom = dPrev + dCurr;
  if (Math.abs(denom) < 1e-12) return 0;
  return (2 * dPrev * dCurr) / denom;
}

/**
 * NaN-safe 1D PCHIP evaluation on a vertical profile segment [v0, v1] with neighbors vm1, vp2.
 * Guaranteed zero overshoot and zero spurious negative dissolved oxygen.
 */
export function evalPchip1D(
  vm1: number,
  v0: number,
  v1: number,
  vp2: number,
  t: number
): number {
  const f0 = Number.isFinite(v0);
  const f1 = Number.isFinite(v1);
  if (!f0 && !f1) return NaN;
  if (!f0) return t >= 0.5 ? v1 : NaN;
  if (!f1) return t <= 0.5 ? v0 : NaN;
  const mPrev = Number.isFinite(vm1) ? vm1 : v0;
  const mNext = Number.isFinite(vp2) ? vp2 : v1;
  const dPrev = v0 - mPrev;
  const dCurr = v1 - v0;
  const dNext = mNext - v1;
  const m0 = pchipSlope1D(dPrev, dCurr);
  const m1 = pchipSlope1D(dCurr, dNext);
  const t2 = t * t;
  const t3 = t2 * t;
  const h00 = 2 * t3 - 3 * t2 + 1;
  const h10 = t3 - 2 * t2 + t;
  const h01 = -2 * t3 + 3 * t2;
  const h11 = t3 - t2;
  const val = h00 * v0 + h10 * m0 + h01 * v1 + h11 * m1;
  const lo = Math.min(v0, v1);
  const hi = Math.max(v0, v1);
  return Math.max(lo, Math.min(hi, val));
}
