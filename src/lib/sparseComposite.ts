/**
 * Smart analysis & display helpers for sparse gridded observation datasets
 * (e.g. SOCATv2025 ship-track fCO2 where 95/660 months are empty and typical
 * months cover only 0.4–3%, while the all-time composite covers 50.6%).
 */

import { useAnalysisStore } from "@/stores/AnalysisStore";
import { useGlobalStore } from "@/stores/GlobalStore";
import { usePlotStore } from "@/stores/PlotStore";
import { ArrayToTexture, createDataTexture } from "@/gpu/textures/TextureMakers";
import { GetCurrentArray } from "@/lib/helpers";
import { safeInvalidate } from "@/lib/safeInvalidate";

export interface SparseCoverageAnalysis {
  isSparse: boolean;
  nz: number;
  ny: number;
  nx: number;
  sliceTotal: number;
  validCounts: number[];
  peakIdx: number;
  firstValidIdx: number;
  emptyCount: number;
  medianValidPct: number;
  everValidCount: number;
  everValidPct: number;
  rawMin: number;
  rawMax: number;
  p2: number;
  p98: number;
  hasExtremeOutliers: boolean;
}

export function analyzeSparseCoverage(
  arr: ArrayLike<number>,
  shape: ArrayLike<number>,
  forceSparseHint = false
): SparseCoverageAnalysis | null {
  const rank = shape.length;
  if (rank < 2 || !arr || arr.length === 0) return null;
  const ny = Number(shape[rank - 2]) || 1;
  const nx = Number(shape[rank - 1]) || 1;
  const sliceTotal = ny * nx;
  if (sliceTotal <= 0) return null;
  const nz = Math.max(1, Math.floor(arr.length / sliceTotal));

  const validCounts = new Array<number>(nz).fill(0);
  const everSeen = new Uint8Array(sliceTotal);

  let rawMin = Infinity;
  let rawMax = -Infinity;
  let emptyCount = 0;
  let firstValidIdx = -1;
  let peakIdx = 0;
  let peakVal = -1;

  // Stride sample capped at ~120k valid values using a finite counter (avoids column aliasing)
  const totalElems = nz * sliceTotal;
  const sampleStride = Math.max(1, Math.floor(totalElems / 120000));
  const samples: number[] = [];
  let finiteSeen = 0;

  for (let t = 0; t < nz; t++) {
    const off = t * sliceTotal;
    let cnt = 0;
    for (let i = 0; i < sliceTotal; i++) {
      const idx = off + i;
      const v = arr[idx];
      if (Number.isFinite(v)) {
        cnt++;
        everSeen[i] = 1;
        if (v < rawMin) rawMin = v;
        if (v > rawMax) rawMax = v;
        if (finiteSeen % sampleStride === 0 && samples.length < 120000) samples.push(v);
        finiteSeen++;
      }
    }
    validCounts[t] = cnt;
    if (cnt === 0) {
      emptyCount++;
    } else if (firstValidIdx < 0) {
      firstValidIdx = t;
    }
    if (cnt > peakVal) {
      peakVal = cnt;
      peakIdx = t;
    }
  }

  let everValidCount = 0;
  for (let i = 0; i < sliceTotal; i++) everValidCount += everSeen[i];
  const everValidPct = (everValidCount / sliceTotal) * 100;

  const nonEmptyPct = validCounts
    .filter((c) => c > 0)
    .map((c) => (c / sliceTotal) * 100)
    .sort((a, b) => a - b);
  const medianValidPct =
    nonEmptyPct.length > 0 ? nonEmptyPct[Math.floor(nonEmptyPct.length / 2)] : 0;

  let p2 = rawMin;
  let p98 = rawMax;
  let hasExtremeOutliers = false;
  if (samples.length >= 20) {
    samples.sort((a, b) => a - b);
    p2 = samples[Math.floor((samples.length - 1) * 0.02)];
    p98 = samples[Math.floor((samples.length - 1) * 0.98)];
    const robustSpan = Math.max(1e-6, p98 - p2);
    hasExtremeOutliers = Number.isFinite(rawMin) && Number.isFinite(rawMax) && rawMax - rawMin > robustSpan * 2.5;
  }

  const isSparse =
    everValidCount > 0 &&
    (forceSparseHint ||
      (nonEmptyPct.length > 0 && medianValidPct < 8.0) ||
      (validCounts[0] === 0 && emptyCount > 0 && everValidPct < 85));

  return {
    isSparse,
    nz,
    ny,
    nx,
    sliceTotal,
    validCounts,
    peakIdx: peakVal > 0 ? peakIdx : 0,
    firstValidIdx: firstValidIdx >= 0 ? firstValidIdx : 0,
    emptyCount,
    medianValidPct,
    everValidCount,
    everValidPct,
    rawMin: Number.isFinite(rawMin) ? rawMin : 0,
    rawMax: Number.isFinite(rawMax) ? rawMax : 1,
    p2: Number.isFinite(p2) ? p2 : 0,
    p98: Number.isFinite(p98) ? p98 : 1,
    hasExtremeOutliers,
  };
}

export function computeSparseComposite(
  arr: ArrayLike<number>,
  shape: ArrayLike<number>
): { data: Float32Array; ny: number; nx: number; validCount: number; min: number; max: number; p2: number; p98: number } {
  const rank = shape.length;
  const ny = Number(shape[rank - 2]) || 1;
  const nx = Number(shape[rank - 1]) || 1;
  const sliceTotal = ny * nx;
  const nz = Math.max(1, Math.floor(arr.length / sliceTotal));

  const sum = new Float64Array(sliceTotal);
  const cnt = new Int32Array(sliceTotal);
  for (let t = 0; t < nz; t++) {
    const off = t * sliceTotal;
    for (let i = 0; i < sliceTotal; i++) {
      const v = arr[off + i];
      if (Number.isFinite(v)) {
        sum[i] += v;
        cnt[i]++;
      }
    }
  }

  const out = new Float32Array(sliceTotal);
  const finVals: number[] = [];
  let min = Infinity;
  let max = -Infinity;
  for (let i = 0; i < sliceTotal; i++) {
    if (cnt[i] > 0) {
      const m = sum[i] / cnt[i];
      out[i] = m;
      finVals.push(m);
      if (m < min) min = m;
      if (m > max) max = m;
    } else {
      out[i] = NaN;
    }
  }
  finVals.sort((a, b) => a - b);
  const p2 = finVals.length ? finVals[Math.floor((finVals.length - 1) * 0.02)] : 0;
  const p98 = finVals.length ? finVals[Math.floor((finVals.length - 1) * 0.98)] : 1;
  return {
    data: out,
    ny,
    nx,
    validCount: finVals.length,
    min: Number.isFinite(min) ? min : 0,
    max: Number.isFinite(max) ? max : 1,
    p2,
    p98,
  };
}

let _savedSliceShape: number[] | null = null;
let _savedSliceScales: { minVal: number; maxVal: number }[] | null = null;
let _savedSliceAnimProg = 0;

/**
 * Consume & clear any saved pre-composite slice state (used by Reset and variable switches
 * so `analysisMode` / `[1, ny, nx]` shape never leak onto subsequent variables or resets).
 */
export function consumeSavedSparseSlice(): {
  shape: number[] | null;
  scales: { minVal: number; maxVal: number }[] | null;
  animProg: number;
} {
  const out = {
    shape: _savedSliceShape,
    scales: _savedSliceScales,
    animProg: _savedSliceAnimProg,
  };
  _savedSliceShape = null;
  _savedSliceScales = null;
  _savedSliceAnimProg = 0;
  return out;
}

/**
 * Switch smoothly between single-month raw sparse view and all-time composite mean view
 * (zero extra disk IO, keeps exact hover values, lets FlatMap & Sphere both shine!).
 */
export async function setSparseViewModeAsync(mode: "slice" | "composite") {
  const gs = useGlobalStore.getState();
  const ps = usePlotStore.getState();
  if (mode === "composite") {
    if (ps.sparseViewMode === "composite" || gs.bivariate) return;
    const rawArr = GetCurrentArray();
    if (!rawArr || rawArr.length === 0 || gs.dataShape.length < 3) return;
    const comp = computeSparseComposite(rawArr, gs.dataShape);
    if (comp.validCount === 0) return;
    _savedSliceShape = [...gs.dataShape];
    _savedSliceScales = gs.valueScales.map((s) => ({ ...s }));
    _savedSliceAnimProg = ps.animProg;
    // Build composite 3D depth-1 texture BEFORE committing store updates so React never
    // renders an intermediate frame with new `dataShape: [1, ny, nx]` and old textures.
    const compTex = ArrayToTexture(
      { data: comp.data, shape: [1, comp.ny, comp.nx] },
      { minVal: comp.p2, maxVal: comp.p98 }
    );
    usePlotStore.setState({ sparseViewMode: "composite", animate: false, animProg: 0 });
    useAnalysisStore.setState({
      analysisMode: true,
      analysisArray: comp.data,
      analysisDim: null,
      analysisInfo: { operation: "Mean", kernelOp: undefined } as any,
    });
    useGlobalStore.setState({
      isFlat: false,
      dataShape: [1, comp.ny, comp.nx],
      valueScales: [{ minVal: comp.p2, maxVal: comp.p98 }],
    });
    if (compTex) {
      useGlobalStore.getState().setMainTextures(compTex);
    }
    safeInvalidate();
  } else {
    if (ps.sparseViewMode === "slice") return;
    const saved = consumeSavedSparseSlice();
    const restoredShape = saved.shape ?? gs.dataShape;
    const restoredScales = saved.scales ?? gs.valueScales;
    const restoredAnim = saved.animProg;
    const isEffectivelyFlat = restoredShape.length === 2 || (restoredShape.length === 3 && restoredShape.includes(1));
    usePlotStore.setState({
      sparseViewMode: "slice",
      animProg: restoredAnim,
      temporalMode: "raw",
      temporalSigMask: null,
      origFieldMeta: null,
    });
    useAnalysisStore.setState({
      analysisMode: false,
      analysisArray: new Uint8Array(1),
      analysisDim: null,
    });
    useGlobalStore.setState({
      isFlat: isEffectivelyFlat,
      dataShape: restoredShape,
      valueScales: restoredScales,
    });
    createDataTexture();
    safeInvalidate();
  }
}

export function findAdjacentValidSlice(validCounts: number[], curIdx: number, dir: -1 | 1): number | null {
  const n = validCounts.length;
  for (let i = curIdx + dir; i >= 0 && i < n; i += dir) {
    if (validCounts[i] > 0) return i;
  }
  return null;
}
