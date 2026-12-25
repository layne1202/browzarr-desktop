/**
 * Physical oceanography calculations (UNESCO EOS-80 seawater density, sigma-theta,
 * T-S diagram helpers, Mixed Layer Depth, thermocline depth, and vertical column integral).
 */

/**
 * UNESCO 1983 (EOS-80 / Fofonoff & Millard) one-atmosphere seawater density rho(S, T, 0) in kg/m^3.
 * @param S Practical salinity (PSU), typical 0..42
 * @param T Temperature in °C (IPTS-68 approx; within <0.003 kg/m^3 of ITS-90)
 */
export function seawaterDensityEOS80(S: number, T: number): number {
  if (!Number.isFinite(S) || !Number.isFinite(T) || S < 0) return NaN;
  const t2 = T * T;
  const t3 = t2 * T;
  const t4 = t3 * T;
  const t5 = t4 * T;

  // Pure water density rho_w (SMOW)
  const rhoW =
    999.842594 +
    6.793952e-2 * T -
    9.09529e-3 * t2 +
    1.001685e-4 * t3 -
    1.120083e-6 * t4 +
    6.536332e-9 * t5;

  const A =
    8.24493e-1 -
    4.0899e-3 * T +
    7.6438e-5 * t2 -
    8.2467e-7 * t3 +
    5.3875e-9 * t4;

  const B = -5.72466e-3 + 1.0227e-4 * T - 1.6546e-6 * t2;
  const C = 4.8314e-4;

  return rhoW + A * S + B * S * Math.sqrt(S) + C * S * S;
}

/** Surface-referenced potential density anomaly sigma_theta = rho(S, T, 0) - 1000 (kg/m^3). */
export function sigmaTheta(S: number, T: number): number {
  const rho = seawaterDensityEOS80(S, T);
  return Number.isFinite(rho) ? rho - 1000 : NaN;
}

/** Normalize temperature to °C if unit looks like Kelvin. */
export function normalizeTempToC(val: number, unit?: string): number {
  if (!Number.isFinite(val)) return NaN;
  const u = (unit ?? "").trim().toLowerCase();
  if (u === "k" || u.includes("kelvin") || u === "degk") return val - 273.15;
  return val;
}

export interface DerivedOceanMetrics {
  mldByTemp: number | null;       // MLD (ΔT = 0.2 °C criterion)
  mldByDensity: number | null;    // MLD (Δσ_θ = 0.03 kg/m³ criterion)
  thermoclineDepth: number | null;// depth of max |dT/dz|
  maxDTDz: number | null;         // °C / m
  columnIntegral: number | null;  // trapezoidal integral ∫ X(z) dz
  surfaceVal: number | null;
  deepVal: number | null;
}

/**
 * Compute mixed layer depth (MLD), thermocline depth, and trapezoidal vertical column integral
 * from a 1D depth profile sorted shallow -> deep.
 */
export function computeProfileDerivedMetrics(
  depths: ArrayLike<number>,
  values: ArrayLike<number>,
  salValues?: ArrayLike<number> | null,
  valueUnit?: string,
  kind: "temp" | "generic" = "generic"
): DerivedOceanMetrics {
  const n = Math.min(depths.length, values.length);
  const pts: { z: number; v: number; s: number }[] = [];
  for (let i = 0; i < n; i++) {
    const z = Number(depths[i]);
    const v = Number(values[i]);
    if (!Number.isFinite(z) || !Number.isFinite(v)) continue;
    const s = salValues && i < salValues.length ? Number(salValues[i]) : NaN;
    pts.push({ z, v, s });
  }
  pts.sort((a, b) => a.z - b.z);

  if (pts.length < 2) {
    return {
      mldByTemp: null, mldByDensity: null, thermoclineDepth: null,
      maxDTDz: null, columnIntegral: null,
      surfaceVal: pts[0]?.v ?? null, deepVal: pts[0]?.v ?? null,
    };
  }

  // Trapezoidal column integral ∫ X(z) dz
  let integral = 0;
  for (let i = 1; i < pts.length; i++) {
    const dz = pts[i].z - pts[i - 1].z;
    if (dz > 0) integral += 0.5 * (pts[i].v + pts[i - 1].v) * dz;
  }

  // Reference level near 10 m (de Boyer Montégut et al. 2004 standard)
  let ref = pts[0];
  let bestDist = Math.abs(pts[0].z - 10);
  for (const p of pts) {
    if (p.z <= 15) {
      const d = Math.abs(p.z - 10);
      if (d < bestDist) { ref = p; bestDist = d; }
    }
  }

  let mldByTemp: number | null = null;
  let mldByDensity: number | null = null;
  let thermoclineDepth: number | null = null;
  let maxDTDz = 0;

  if (kind === "temp") {
    const refT = normalizeTempToC(ref.v, valueUnit);
    for (let i = 1; i < pts.length; i++) {
      if (pts[i].z <= ref.z) continue;
      const tCur = normalizeTempToC(pts[i].v, valueUnit);
      const tPrev = normalizeTempToC(pts[i - 1].v, valueUnit);
      const dz = pts[i].z - pts[i - 1].z;
      if (dz > 0) {
        const grad = Math.abs((tCur - tPrev) / dz);
        if (pts[i].z >= 10 && pts[i].z <= 1500 && grad > maxDTDz) {
          maxDTDz = grad;
          thermoclineDepth = 0.5 * (pts[i].z + pts[i - 1].z);
        }
      }
      if (mldByTemp === null && Math.abs(tCur - refT) >= 0.2) {
        const prevDiff = Math.abs(tPrev - refT);
        const curDiff = Math.abs(tCur - refT);
        const frac = curDiff > prevDiff ? (0.2 - prevDiff) / (curDiff - prevDiff) : 0;
        mldByTemp = pts[i - 1].z + Math.max(0, Math.min(1, frac)) * dz;
      }
    }

    if (Number.isFinite(ref.s)) {
      const refSig = sigmaTheta(ref.s, refT);
      for (let i = 1; i < pts.length; i++) {
        if (pts[i].z <= ref.z || !Number.isFinite(pts[i].s)) continue;
        const curSig = sigmaTheta(pts[i].s, normalizeTempToC(pts[i].v, valueUnit));
        const prevSig = Number.isFinite(pts[i - 1].s)
          ? sigmaTheta(pts[i - 1].s, normalizeTempToC(pts[i - 1].v, valueUnit))
          : refSig;
        if (Number.isFinite(curSig) && curSig - refSig >= 0.03) {
          const dz = pts[i].z - pts[i - 1].z;
          const frac = curSig > prevSig ? (refSig + 0.03 - prevSig) / (curSig - prevSig) : 0;
          mldByDensity = pts[i - 1].z + Math.max(0, Math.min(1, frac)) * dz;
          break;
        }
      }
    }
  }

  return {
    mldByTemp,
    mldByDensity,
    thermoclineDepth,
    maxDTDz: maxDTDz > 0 ? maxDTDz : null,
    columnIntegral: integral,
    surfaceVal: pts[0].v,
    deepVal: pts[pts.length - 1].v,
  };
}

export interface TSPoint {
  s: number;
  t: number; // °C
  z: number; // depth
  sig: number;
}

/** Downsample matching T & S arrays into clean (S, T, depth, sigma_theta) scatter points. */
export function buildTSPoints(
  tArr: ArrayLike<number>,
  sArr: ArrayLike<number>,
  shape: number[],
  zArr: ArrayLike<number> | undefined,
  tUnit?: string,
  maxPoints = 6000
): TSPoint[] {
  const n = Math.min(tArr.length, sArr.length);
  if (n === 0) return [];
  const stride = Math.max(1, Math.floor(n / maxPoints));
  const sliceLen = shape.length >= 3 ? shape[1] * shape[2] : n;
  const pts: TSPoint[] = [];
  for (let i = 0; i < n; i += stride) {
    const rawT = Number(tArr[i]);
    const S = Number(sArr[i]);
    if (!Number.isFinite(rawT) || !Number.isFinite(S)) continue;
    const T = normalizeTempToC(rawT, tUnit);
    if (T < -3 || T > 45 || S < 0 || S > 45) continue;
    const zIdx = sliceLen > 0 ? Math.floor(i / sliceLen) : 0;
    const z = zArr && zIdx < zArr.length ? Number(zArr[zIdx]) : zIdx;
    const sig = sigmaTheta(S, T);
    if (!Number.isFinite(sig)) continue;
    pts.push({ s: S, t: T, z: Number.isFinite(z) ? z : 0, sig });
  }
  return pts;
}
